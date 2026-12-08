// web/src/pages/TransactionsPage.tsx
import React, { useMemo, useState } from 'react';
import { Search, Download, Trash2, Edit3, Printer, X, Plus } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { formatCurrency, exportTransactionsCsv } from '../utils/format';
import { BankLogo } from '../components/BankLogo';
import { MonthYearPicker } from '../components/MonthYearPicker';
import { MonthUnlockModal } from '../components/MonthUnlockModal';
import { useLayoutContext } from '../components/layoutContext';
import { getCategoryIconSpec } from '../utils/categoryIcons';
import { getAccountDisplay } from '@shared/constants/bankPresets';
import { formatMonthLabel } from '@shared/utils/financeMath';
import type { Transaction, TransactionType } from '@shared/types/database';

export const TransactionsPage: React.FC = () => {
  const { onOpenAddTransaction } = useLayoutContext();
  const {
    transactions,
    accounts,
    categories,
    selectedMonth,
    setSelectedMonth,
    updateTransactionOptimistic,
    deleteTransactionOptimistic,
    isMonthLocked,
    setInlineError,
  } = useFinanceStore();

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [monthOnly, setMonthOnly] = useState(false);

  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editType, setEditType] = useState<TransactionType>('expense');
  const [editError, setEditError] = useState<string | null>(null);
  const [unlockMonthTarget, setUnlockMonthTarget] = useState<string | null>(null);

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const monthLabel = useMemo(() => formatMonthLabel(selectedMonth, 'long'), [selectedMonth]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((t) => {
      if (monthOnly && !(t.date || '').startsWith(selectedMonth)) return false;
      if (typeFilter !== 'all' && t.type !== typeFilter) return false;
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
      if (accountFilter !== 'all' && t.account_id !== accountFilter) return false;
      if (q) {
        const acc = accountById.get(t.account_id || '');
        const accTitle = acc ? `${getAccountDisplay(acc).title} ${acc.name}` : '';
        const hay = `${t.note || ''} ${t.category} ${t.friend_name || ''} ${accTitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [transactions, monthOnly, selectedMonth, typeFilter, categoryFilter, accountFilter, search, accountById]);

  const openEdit = (tx: Transaction) => {
    const txMonth = (tx.date || '').slice(0, 7);
    if (txMonth && isMonthLocked(txMonth)) {
      setUnlockMonthTarget(txMonth);
      return;
    }
    setEditError(null);
    setEditingTx(tx);
    setEditAmount(String(tx.amount));
    setEditCategory(tx.category);
    setEditNote(tx.note || '');
    setEditDate(tx.date);
    setEditType(tx.type);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTx) return;
    const res = await updateTransactionOptimistic(editingTx.id, {
      amount: Number(editAmount),
      category: editCategory,
      note: editNote || null,
      date: editDate,
      type: editType,
    });
    if (!res.success) {
      setEditError(res.error || 'Could not update transaction.');
      return;
    }
    setEditError(null);
    setEditingTx(null);
  };

  const handleDeleteTx = async (tx: Transaction) => {
    const txMonth = (tx.date || '').slice(0, 7);
    if (txMonth && isMonthLocked(txMonth)) {
      setUnlockMonthTarget(txMonth);
      return;
    }
    const res = await deleteTransactionOptimistic(tx.id);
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
            onClick={() => exportTransactionsCsv(filtered, accounts)}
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
          {categories.map((c) => (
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
        {filtered.map((tx) => {
          const isPositive =
            tx.type === 'income' ||
            tx.type === 'borrow_taken' ||
            tx.type === 'loan_repayment_received';
          const spec = getCategoryIconSpec(tx.category);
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
                    <p className="text-sm font-semibold truncate">{tx.note || tx.category}</p>
                    {tx.id.startsWith('temp_') ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-500 font-semibold shrink-0">
                        Pending sync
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
                  style={{ color: isPositive ? 'var(--income)' : 'var(--expense)' }}
                >
                  {isPositive ? '+' : '-'}
                  {formatCurrency(tx.amount)}
                </span>
                <button
                  onClick={() => openEdit(tx)}
                  className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] text-[var(--text-secondary)] cursor-pointer transition"
                  title="Edit"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => handleDeleteTx(tx)}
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
      {editingTx ? (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Edit Transaction</h3>
              <button type="button" onClick={() => setEditingTx(null)} className="cursor-pointer p-1 rounded-lg hover:bg-[var(--surface-elevated)]">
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
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Note</label>
              <input
                type="text"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingTx(null)}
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
