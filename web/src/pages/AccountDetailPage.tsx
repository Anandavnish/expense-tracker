// web/src/pages/AccountDetailPage.tsx
import React, { useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Trash2, Edit3, Plus, CreditCard, ArrowLeftRight } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { formatCurrency } from '../utils/format';
import { BankLogo } from '../components/BankLogo';
import { MoneySourcesModal } from '../components/MoneySourcesModals';
import { MonthYearPicker } from '../components/MonthYearPicker';
import { useLayoutContext } from '../components/layoutContext';
import { getAccountDisplay, resolveAccountBrandColor } from '@shared/constants/bankPresets';
import {
  calculateCreditCardCycleDues,
  formatMonthLabel,
  getCurrentMonthString,
  getHistoricalAccountBalances,
} from '@shared/utils/financeMath';
import { getCategoryIconSpec } from '../utils/categoryIcons';

export const AccountDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { onOpenAddTransaction } = useLayoutContext();
  const {
    accounts,
    transactions,
    monthlySnapshots,
    selectedMonth,
    setSelectedMonth,
    deleteAccountOptimistic,
  } = useFinanceStore();

  const rawAccount = accounts.find((a) => a.id === id);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [showAllMonths, setShowAllMonths] = useState(false);

  const currentMonthStr = getCurrentMonthString();
  const isPastMonth = selectedMonth < currentMonthStr;
  const isFutureMonth = selectedMonth > currentMonthStr;

  const account = useMemo(() => {
    if (!rawAccount) return undefined;
    if (showAllMonths || selectedMonth === currentMonthStr) return rawAccount;
    if (isFutureMonth) return { ...rawAccount, current_balance: 0 };
    const snap = monthlySnapshots.find((s) => s.month === selectedMonth);
    if (snap) {
      const snapAcc = snap.accounts_snapshot.find((a) => a.id === rawAccount.id);
      return snapAcc
        ? { ...rawAccount, current_balance: snapAcc.current_balance }
        : { ...rawAccount, current_balance: 0 };
    }
    return (
      getHistoricalAccountBalances(accounts, transactions, selectedMonth).find(
        (a) => a.id === rawAccount.id
      ) || rawAccount
    );
  }, [
    rawAccount,
    showAllMonths,
    selectedMonth,
    currentMonthStr,
    isFutureMonth,
    monthlySnapshots,
    accounts,
    transactions,
  ]);

  const accountTx = useMemo(() => {
    if (!account) return [];
    return transactions.filter((t) => {
      if (t.account_id !== account.id) return false;
      if (showAllMonths) return true;
      return (t.date || '').startsWith(selectedMonth);
    });
  }, [account, transactions, showAllMonths, selectedMonth]);

  const ccDues = useMemo(() => {
    if (!account || account.type !== 'credit_card') return null;
    let refDate: string | undefined;
    if (!showAllMonths && isPastMonth) {
      const [yStr, mStr] = selectedMonth.split('-');
      const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
      refDate = `${selectedMonth}-${String(lastDay).padStart(2, '0')}`;
    }
    return calculateCreditCardCycleDues(account, transactions, refDate);
  }, [account, transactions, showAllMonths, isPastMonth, selectedMonth]);

  if (!account || !rawAccount) {
    return (
      <div className="card-surface rounded-2xl p-6 text-center space-y-3">
        <p className="text-sm text-[var(--text-muted)]">Account not found.</p>
        <button
          onClick={() => navigate('/')}
          className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
        >
          Go to Dashboard
        </button>
      </div>
    );
  }

  const display = getAccountDisplay(account);
  const brandColor = resolveAccountBrandColor(account);
  const isCreditCard = account.type === 'credit_card';
  const limit = Number(account.credit_limit || 0);
  const spent = isCreditCard ? Math.abs(Math.min(0, Number(account.current_balance || 0))) : 0;
  const utilPct = isCreditCard && limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0;

  const handleDelete = async () => {
    if (!window.confirm(`Delete "${display.title}" and its transactions?`)) return;
    await deleteAccountOptimistic(account.id);
    navigate('/');
  };

  return (
    <div className="space-y-6 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
          <button
            type="button"
            onClick={() => setShowAllMonths(false)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              !showAllMonths ? 'btn-primary' : 'text-[var(--text-secondary)]'
            }`}
          >
            {formatMonthLabel(selectedMonth, 'short')}
          </button>
          <button
            type="button"
            onClick={() => setShowAllMonths(true)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              showAllMonths ? 'btn-primary' : 'text-[var(--text-secondary)]'
            }`}
          >
            All History
          </button>
        </div>
        {!showAllMonths ? (
          <MonthYearPicker selectedMonth={selectedMonth} onChange={setSelectedMonth} />
        ) : null}
      </div>

      <div
        className="card-surface rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 border-l-4"
        style={{ borderLeftColor: brandColor }}
      >
        <div className="flex items-center gap-4 min-w-0">
          <BankLogo account={account} size={52} />
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {display.subtitle}
              {!showAllMonths && isPastMonth ? ' • Closing Snapshot' : ''}
            </p>
            <h2 className="text-2xl font-bold mt-0.5 truncate">{display.title}</h2>
            <p
              className="text-xl font-bold mt-1.5 tabular-nums"
              style={{ color: isCreditCard && spent > 0 ? 'var(--expense)' : 'var(--accent)' }}
            >
              {isCreditCard ? `${formatCurrency(spent)} due` : formatCurrency(account.current_balance)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onOpenAddTransaction(account.id)}
            className="btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {isCreditCard ? 'Log / Pay Bill' : 'Log Transaction'}
          </button>
          {accounts.length >= 2 && (
            <button
              onClick={() => onOpenAddTransaction(account.id, 'transfer')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold btn-soft-accent cursor-pointer transition"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" /> Transfer
            </button>
          )}
          <button
            onClick={() => setEditModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--surface-elevated)] border border-[var(--border)] hover:border-[var(--accent)] cursor-pointer transition"
          >
            <Edit3 className="w-3.5 h-3.5" /> Edit
          </button>
          <button
            onClick={handleDelete}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--expense-muted)] text-[var(--expense)] border border-[var(--expense)]/30 cursor-pointer transition"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        </div>
      </div>

      {isCreditCard && (
        <div className="card-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-sm font-bold">Credit Card Cycle &amp; Utilization</h3>
            </div>
            {limit > 0 && (
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                Limit {formatCurrency(limit)} ({utilPct}% used)
              </span>
            )}
          </div>

          {limit > 0 && (
            <div className="h-2.5 rounded-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${utilPct}%`,
                  backgroundColor: utilPct >= 75 ? 'var(--expense)' : 'var(--accent)',
                }}
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl p-3 bg-[var(--expense-muted)] border border-[var(--expense)]/20">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Billed Due</p>
              <p className="text-base font-bold tabular-nums mt-0.5 text-[var(--expense)]">
                {formatCurrency(ccDues?.billedDues || 0)}
              </p>
            </div>
            <div className="rounded-xl p-3 bg-[var(--lent-muted)] border border-[var(--lent)]/20">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Unbilled Spend</p>
              <p className="text-base font-bold tabular-nums mt-0.5 text-[var(--lent)]">
                {formatCurrency(ccDues?.unbilledDues || 0)}
              </p>
            </div>
            <div className="rounded-xl p-3 bg-[var(--income-muted)] border border-[var(--income)]/20">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Available Credit</p>
              <p className="text-base font-bold tabular-nums mt-0.5 text-[var(--income)]">
                {limit > 0 ? formatCurrency(Math.max(0, limit - spent)) : 'No Limit Set'}
              </p>
            </div>
          </div>

          {(account.billing_cycle_day || account.payment_due_day) && (
            <p className="text-xs text-[var(--text-muted)]">
              Statement Day: <span className="font-semibold text-[var(--text-secondary)]">{account.billing_cycle_day || '—'}</span>
              {' • '}
              Due Day: <span className="font-semibold text-[var(--text-secondary)]">{account.payment_due_day || '—'}</span>
            </p>
          )}
        </div>
      )}

      <div className="card-surface rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
        <div className="px-4 py-3.5 flex items-center justify-between bg-[var(--surface-elevated)]/40">
          <span className="font-semibold text-sm">
            {showAllMonths
              ? `All Account Transactions (${accountTx.length})`
              : `${formatMonthLabel(selectedMonth, 'long')} Transactions (${accountTx.length})`}
          </span>
        </div>
        {accountTx.map((tx) => {
          const isPositive = tx.type === 'income' || tx.type === 'borrow_taken' || tx.type === 'loan_repayment_received';
          const spec = getCategoryIconSpec(tx.category, tx.type);
          const CatIcon = spec.icon;
          return (
            <div key={tx.id} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--surface-elevated)]/30 transition">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: `${spec.color}1F`, color: spec.color }}
                >
                  <CatIcon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{tx.note || tx.category}</p>
                  <p className="text-xs text-[var(--text-muted)] truncate">
                    {tx.category} • {tx.date}
                    {tx.transaction_time ? ` ${tx.transaction_time.slice(0, 5)}` : ''}
                  </p>
                </div>
              </div>
              <span
                className="text-sm font-bold tabular-nums shrink-0"
                style={{ color: isPositive ? 'var(--income)' : 'var(--expense)' }}
              >
                {isPositive ? '+' : '-'}
                {formatCurrency(tx.amount)}
              </span>
            </div>
          );
        })}
        {accountTx.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">
            {showAllMonths
              ? 'No transactions for this account yet.'
              : `No transactions for this account in ${formatMonthLabel(selectedMonth, 'long')}.`}
          </div>
        ) : null}
      </div>

      <MoneySourcesModal
        isOpen={editModalOpen}
        initialMode="edit"
        initialEditAccount={rawAccount}
        onClose={() => setEditModalOpen(false)}
      />
    </div>
  );
};
