// web/src/pages/TransactionsPage.tsx
import React, { useMemo, useState } from 'react';
import { Search, Download, Trash2, Edit3, Printer, X, Plus, ArrowLeftRight, EyeOff } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { formatCurrency, exportTransactionsCsv } from '../utils/format';
import { BankLogo } from '../components/BankLogo';
import { MonthYearPicker } from '../components/MonthYearPicker';
import { MonthUnlockModal } from '../components/MonthUnlockModal';
import { useLayoutContext } from '../components/layoutContext';
import { getCategoryIconSpec } from '../utils/categoryIcons';
import { getAccountDisplay } from '@shared/constants/bankPresets';
import {
  formatMonthLabel,
  collapseInternalTransferPairs,
  getInternalTransferDisplayInfo,
  isCreditCardPaymentTx,
  isInternalTransferTx,
  isCategoryExcludedFromSpending,
  isTxManuallyExcludedFromSpending,
  isTxExcludedFromSpending,
  type CollapsedTransactionEntry,
} from '@shared/utils/financeMath';
import type { TransactionType } from '@shared/types/database';

export const TransactionsPage: React.FC = () => {
  const { onOpenAddTransaction } = useLayoutContext();
  const {
    transactions,
    accounts,
    categories,
    incomeCategories,
    excludedSpendingCategories,
    excludedSpendingTxIds,
    selectedMonth,
    setSelectedMonth,
    updateTransactionOptimistic,
    deleteTransactionOptimistic,
    updateTransferPair,
    deleteTransferPair,
    isMonthLocked,
    setInlineError,
  } = useFinanceStore();

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [monthOnly, setMonthOnly] = useState(false);

  const [editingEntry, setEditingEntry] = useState<CollapsedTransactionEntry | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editType, setEditType] = useState<TransactionType>('expense');
  const [editExcludeFromSpending, setEditExcludeFromSpending] = useState(false);
  const [editFromAccId, setEditFromAccId] = useState('');
  const [editToCardId, setEditToCardId] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [unlockMonthTarget, setUnlockMonthTarget] = useState<string | null>(null);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const monthLabel = useMemo(() => formatMonthLabel(selectedMonth, 'long'), [selectedMonth]);

  const allFilterCategories = useMemo(() => {
    const set = new Set<string>([...categories, ...incomeCategories]);
    transactions.forEach((t) => {
      if (t.category) set.add(t.category);
    });
    return Array.from(set);
  }, [categories, incomeCategories, transactions]);

  const filtered = useMemo<CollapsedTransactionEntry[]>(() => {
    const q = search.trim().toLowerCase();
    const baseEntries: CollapsedTransactionEntry[] =
      accountFilter === 'all'
        ? collapseInternalTransferPairs(transactions, accounts)
        : transactions.map((transaction) => ({ transaction }));

    return baseEntries.filter((entry) => {
      const t = entry.transaction;
      const paired = entry.pairedTransaction;
      if (monthOnly && !(t.date || '').startsWith(selectedMonth)) return false;
      if (typeFilter === 'transfer') {
        if (!isInternalTransferTx(t)) return false;
      } else if (typeFilter !== 'all') {
        if ((typeFilter === 'income' || typeFilter === 'expense') && isInternalTransferTx(t)) {
          return false;
        }
        if (t.type !== typeFilter) return false;
      }
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
      if (accountFilter !== 'all' && t.account_id !== accountFilter) return false;
      if (q) {
        const acc = accountById.get(t.account_id || '');
        const pairedAcc = paired?.account_id ? accountById.get(paired.account_id) : undefined;
        const accTitle = [
          acc ? `${getAccountDisplay(acc).title} ${acc.name}` : '',
          pairedAcc ? `${getAccountDisplay(pairedAcc).title} ${pairedAcc.name}` : '',
        ].join(' ');
        const pairInfo = paired ? getInternalTransferDisplayInfo(t, paired, accounts) : null;
        const hay = `${t.note || ''} ${paired?.note || ''} ${pairInfo?.title || ''} ${pairInfo?.routeLabel || ''} ${t.category} ${t.friend_name || ''} ${accTitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [transactions, accounts, monthOnly, selectedMonth, typeFilter, categoryFilter, accountFilter, search, accountById]);

  const openEdit = (entry: CollapsedTransactionEntry) => {
    const tx = entry.transaction;
    const txMonth = (tx.date || '').slice(0, 7);
    if (txMonth && isMonthLocked(txMonth)) {
      setUnlockMonthTarget(txMonth);
      return;
    }
    setEditError(null);
    setEditingEntry(entry);
    setEditAmount(String(tx.amount));
    setEditCategory(tx.category);
    if (entry.pairedTransaction && isInternalTransferTx(tx)) {
      const fromLeg = tx.type === 'expense' ? tx : entry.pairedTransaction;
      const toLeg = tx.type === 'income' ? tx : entry.pairedTransaction;
      const pairInfo = getInternalTransferDisplayInfo(fromLeg, toLeg, accounts);
      setEditFromAccId(fromLeg.account_id || '');
      setEditToCardId(toLeg.account_id || '');
      setEditNote(pairInfo.customNote || '');
    } else {
      setEditFromAccId(tx.account_id || '');
      setEditToCardId('');
      setEditNote(tx.note || '');
    }
    setEditDate(tx.date);
    setEditType(tx.type);
    setEditExcludeFromSpending(isTxManuallyExcludedFromSpending(tx, excludedSpendingTxIds));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry) return;
    const tx = editingEntry.transaction;
    const paired = editingEntry.pairedTransaction;
    const isPairedTransfer = Boolean(paired && isInternalTransferTx(tx));

    const res =
      isPairedTransfer && paired
        ? await updateTransferPair({
            fromTxId: tx.type === 'expense' ? tx.id : paired.id,
            toTxId: tx.type === 'income' ? tx.id : paired.id,
            fromAccountId: editFromAccId,
            toAccountId: editToCardId,
            amount: Number(editAmount),
            date: editDate,
            note: editNote || null,
          })
        : await updateTransactionOptimistic(tx.id, {
            amount: Number(editAmount),
            category: editCategory,
            note: editNote || null,
            date: editDate,
            type: editType,
            exclude_from_spending: editType === 'expense' ? editExcludeFromSpending : false,
          });
    if (!res.success) {
      setEditError(res.error || 'Could not update transaction.');
      return;
    }
    setEditError(null);
    setEditingEntry(null);
  };

  const handleDeleteEntry = async (entry: CollapsedTransactionEntry) => {
    const tx = entry.transaction;
    const txMonth = (tx.date || '').slice(0, 7);
    if (txMonth && isMonthLocked(txMonth)) {
      setUnlockMonthTarget(txMonth);
      return;
    }
    const res =
      entry.pairedTransaction && isInternalTransferTx(tx)
        ? await deleteTransferPair(
            tx.type === 'expense' ? tx.id : entry.pairedTransaction.id,
            tx.type === 'income' ? tx.id : entry.pairedTransaction.id
          )
        : await deleteTransactionOptimistic(tx.id);
    if (!res.success && res.error) {
      setInlineError(res.error);
    }
  };

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Transactions</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Showing {filtered.length} of {transactions.length} entries
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {monthOnly && <MonthYearPicker selectedMonth={selectedMonth} onChange={setSelectedMonth} />}
          <button
            onClick={() => exportTransactionsCsv(filtered.map((e) => e.transaction), accounts)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] cursor-pointer transition"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
          <button
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--accent)] cursor-pointer transition"
          >
            <Printer className="w-3.5 h-3.5" /> Print
          </button>
          <button
            onClick={() => onOpenAddTransaction(undefined, 'transfer')}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold btn-soft-accent cursor-pointer transition"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" /> Transfer
          </button>
          <button
            onClick={() => onOpenAddTransaction()}
            className="btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> Log
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="card-surface rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search note, category, account..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none focus:border-[var(--accent)]"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none"
        >
          <option value="all">All Types</option>
          <option value="expense">Expense</option>
          <option value="income">Income</option>
          <option value="transfer">Transfers</option>
          <option value="borrow_given">Lent</option>
          <option value="borrow_taken">Borrowed</option>
          <option value="loan_repayment_received">Lent Returned</option>
          <option value="loan_repayment_sent">Borrow Repaid</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none"
        >
          <option value="all">All Categories</option>
          {allFilterCategories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={accountFilter}
          onChange={(e) => setAccountFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none"
        >
          <option value="all">All Accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {getAccountDisplay(a).title}
            </option>
          ))}
        </select>

        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] sm:col-span-2 lg:col-span-5 cursor-pointer">
          <input
            type="checkbox"
            checked={monthOnly}
            onChange={(e) => setMonthOnly(e.target.checked)}
            className="rounded accent-[var(--accent)]"
          />
          Filter to {monthLabel}
        </label>
      </div>

      {/* Transaction List */}
      <div className="card-surface rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
        {filtered.map((entry) => {
          const tx = entry.transaction;
          const paired = entry.pairedTransaction;
          const isInternalTransfer = isInternalTransferTx(tx);
          const isCardBill = isCreditCardPaymentTx(tx);
          const isCollapsedPair = Boolean(isInternalTransfer && paired);
          const pairInfo = isCollapsedPair
            ? getInternalTransferDisplayInfo(tx, paired, accounts)
            : null;
          const isPositive =
            tx.type === 'income' ||
            tx.type === 'borrow_taken' ||
            tx.type === 'loan_repayment_received';
          const spec = getCategoryIconSpec(tx.category, tx.type);
          const CatIcon = spec.icon;
          const account = tx.account_id ? accountById.get(tx.account_id) : undefined;
          const accDisplay = account ? getAccountDisplay(account) : null;

          return (
            <div
              key={tx.id}
              className="flex items-center justify-between px-4 py-3 hover:bg-[var(--surface-elevated)]/50 transition gap-3"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: `${spec.color}1F`, color: spec.color }}
                >
                  <CatIcon className="w-4 h-4" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold truncate">
                      {pairInfo ? pairInfo.title : tx.note || tx.category}
                    </p>
                    {isInternalTransfer ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--accent-muted)] text-[var(--accent)] font-bold shrink-0">
                        {isCardBill ? 'CARD BILL' : 'TRANSFER'}
                      </span>
                    ) : null}
                    {tx.id.startsWith('temp_') ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 font-semibold shrink-0">
                        Pending sync
                      </span>
                    ) : null}
                    {tx.type === 'expense' &&
                    !isInternalTransfer &&
                    isTxExcludedFromSpending(tx, {
                      excludedCategories: excludedSpendingCategories,
                      excludedTxIds: excludedSpendingTxIds,
                    }) ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-muted)] font-semibold shrink-0">
                        <EyeOff className="w-2.5 h-2.5" /> Excluded
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)] mt-0.5">
                    <span>{tx.category}</span>
                    <span>•</span>
                    <span>
                      {tx.date}
                      {tx.transaction_time ? ` ${tx.transaction_time.slice(0, 5)}` : ''}
                    </span>
                    <span>•</span>
                    {tx.paid_by_friend ? (
                      <span>Paid by {tx.friend_name || 'Friend'}</span>
                    ) : isCollapsedPair && pairInfo?.fromAccount && pairInfo?.toAccount ? (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-secondary)]">
                        <BankLogo account={pairInfo.fromAccount} size={14} />
                        <span>
                          {getAccountDisplay(pairInfo.fromAccount).title} →{' '}
                          {getAccountDisplay(pairInfo.toAccount).title}
                        </span>
                      </span>
                    ) : account && accDisplay ? (
                      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-secondary)]">
                        <BankLogo account={account} size={15} />
                        <span>{accDisplay.title}</span>
                      </span>
                    ) : (
                      <span>No Account</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <span
                  className="text-sm font-bold tabular-nums"
                  style={{
                    color: isInternalTransfer && (isCollapsedPair || isCardBill)
                      ? 'var(--text-secondary)'
                      : isPositive
                      ? 'var(--income)'
                      : 'var(--expense)',
                  }}
                >
                  {isInternalTransfer && (isCollapsedPair || isCardBill) ? '⇄ ' : isPositive ? '+' : '-'}
                  {formatCurrency(tx.amount)}
                </span>
                <button
                  onClick={() => openEdit(entry)}
                  className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] text-[var(--text-secondary)] cursor-pointer transition"
                  title="Edit"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => handleDeleteEntry(entry)}
                  className="p-1.5 rounded-lg hover:bg-[var(--expense-muted)] text-[var(--expense)] cursor-pointer transition"
                  title="Delete"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">
            No matching transactions found.
          </div>
        ) : null}
      </div>

      {/* Edit Modal */}
      {editingEntry ? (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">
                {editingEntry.pairedTransaction && isCreditCardPaymentTx(editingEntry.transaction)
                  ? 'Edit Card Bill Payment'
                  : editingEntry.pairedTransaction && isInternalTransferTx(editingEntry.transaction)
                  ? 'Edit Money Transfer'
                  : 'Edit Transaction'}
              </h3>
              <button type="button" onClick={() => setEditingEntry(null)} className="cursor-pointer p-1 rounded-lg hover:bg-[var(--surface-elevated)]">
                <X className="w-5 h-5" />
              </button>
            </div>
            {editError ? (
              <div className="p-2.5 rounded-xl bg-[var(--lent-muted)] border border-[var(--lent)]/30 text-[var(--lent)] text-xs">
                {editError}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">Amount</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">Date</label>
                <input
                  type="date"
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
            {editingEntry.pairedTransaction && isInternalTransferTx(editingEntry.transaction) ? (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {isCreditCardPaymentTx(editingEntry.transaction) ? 'Paid From' : 'From Account'}
                  </label>
                  <select
                    value={editFromAccId}
                    onChange={(e) => setEditFromAccId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                  >
                    {(isCreditCardPaymentTx(editingEntry.transaction)
                      ? accounts.filter((a) => a.type !== 'credit_card')
                      : accounts
                    ).map((a) => (
                      <option key={a.id} value={a.id}>
                        {getAccountDisplay(a).title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    {isCreditCardPaymentTx(editingEntry.transaction) ? 'To Credit Card' : 'To Account'}
                  </label>
                  <select
                    value={editToCardId}
                    onChange={(e) => setEditToCardId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                  >
                    {(isCreditCardPaymentTx(editingEntry.transaction)
                      ? accounts.filter((a) => a.type === 'credit_card')
                      : accounts.filter((a) => a.id !== editFromAccId)
                    ).map((a) => (
                      <option key={a.id} value={a.id}>
                        {getAccountDisplay(a).title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">Category</label>
                <input
                  type="text"
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                  list="edit-category-suggestions"
                  className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                />
                <datalist id="edit-category-suggestions">
                  {(editType === 'income' ? incomeCategories : categories).map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
            )}
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Note</label>
              <input
                type="text"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            {!(editingEntry.pairedTransaction && isInternalTransferTx(editingEntry.transaction)) &&
            editType === 'expense' ? (
              <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border)] cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    Exclude from Spending Graph &amp; Budget
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)
                      ? `"${editCategory}" is already hidden from charts & budget`
                      : 'Keeps real account balance & Net Worth intact'}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={
                    isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)
                      ? true
                      : editExcludeFromSpending
                  }
                  disabled={isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)}
                  onChange={(e) => setEditExcludeFromSpending(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] shrink-0"
                />
              </label>
            ) : null}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingEntry(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--border)] cursor-pointer hover:bg-[var(--surface-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <MonthUnlockModal
        isOpen={Boolean(unlockMonthTarget)}
        month={unlockMonthTarget || selectedMonth}
        onClose={() => setUnlockMonthTarget(null)}
      />
    </div>
  );
};
