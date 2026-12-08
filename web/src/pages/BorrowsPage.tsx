// web/src/pages/BorrowsPage.tsx
import React, { useMemo, useState } from 'react';
import { Plus, Check, Trash2 } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { calculateOutstanding, formatLocalDate } from '@shared/utils/loans';
import { formatCurrency } from '../utils/format';
import { BankLogo } from '../components/BankLogo';
import { getAccountDisplay } from '@shared/constants/bankPresets';
import type { LoanType } from '@shared/types/database';

export const BorrowsPage: React.FC = () => {
  const { loans, loanPayments, accounts, transactions, createLoan, settlePersonLoans, deleteLoan } = useFinanceStore();

  const [personName, setPersonName] = useState('');
  const [type, setType] = useState<LoanType>('lent');
  const [principal, setPrincipal] = useState('');
  const [accountId, setAccountId] = useState(accounts[0]?.id || '');
  const [dueDate, setDueDate] = useState('');

  const [settleTarget, setSettleTarget] = useState<{ person: string; type: LoanType; max: number } | null>(null);
  const [settleAmount, setSettleAmount] = useState('');
  const [settleAccountId, setSettleAccountId] = useState(accounts[0]?.id || '');

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const txById = useMemo(() => new Map(transactions.map((t) => [t.id, t])), [transactions]);

  const grouped = useMemo(() => {
    const map = new Map<
      string,
      { person: string; type: LoanType; outstanding: number; items: typeof loans }
    >();
    for (const loan of loans) {
      const out = calculateOutstanding(loan, loanPayments);
      if (out <= 0) continue;
      const key = `${loan.person_name.trim().toLowerCase()}__${loan.type}`;
      const existing = map.get(key) || {
        person: loan.person_name.trim(),
        type: loan.type,
        outstanding: 0,
        items: [],
      };
      existing.outstanding += out;
      existing.items.push(loan);
      map.set(key, existing);
    }
    return Array.from(map.values());
  }, [loans, loanPayments]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!personName.trim() || !principal) return;
    await createLoan({
      person_name: personName.trim(),
      type,
      principal: Number(principal),
      date: formatLocalDate(new Date()),
      due_date: dueDate || null,
      account_id: accountId || null,
    });
    setPersonName('');
    setPrincipal('');
    setDueDate('');
  };

  const handleSettle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settleTarget || !settleAmount) return;
    await settlePersonLoans({
      person_name: settleTarget.person,
      type: settleTarget.type,
      amount: Number(settleAmount),
      date: formatLocalDate(new Date()),
      account_id: settleAccountId || null,
    });
    setSettleTarget(null);
    setSettleAmount('');
  };

  return (
    <div className="space-y-6 pb-8">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Loans &amp; Borrows Ledger</h2>
        <p className="text-xs text-[var(--text-secondary)]">Track money lent to or borrowed from friends</p>
      </div>

      {/* Add Loan Form */}
      <form
        onSubmit={handleCreate}
        className="card-surface rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end"
      >
        <div className="lg:col-span-2">
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Person Name</label>
          <input
            type="text"
            required
            value={personName}
            onChange={(e) => setPersonName(e.target.value)}
            placeholder="e.g. Amit"
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Type</label>
          <select
            value={type}
            onChange={(e) => setType(e.target.value as LoanType)}
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
          >
            <option value="lent">Lent (You gave)</option>
            <option value="borrowed">Borrowed (You took)</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Amount (₹)</label>
          <input
            type="number"
            step="0.01"
            required
            value={principal}
            onChange={(e) => setPrincipal(e.target.value)}
            placeholder="1000"
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Account (optional)</label>
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
          >
            <option value="">No account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {getAccountDisplay(a).title}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Due Date (optional)</label>
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>
        <button
          type="submit"
          className="btn-primary flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
        >
          <Plus className="w-4 h-4" /> Add Loan
        </button>
      </form>

      {/* Active Person Ledgers */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {grouped.map((g) => {
          const isLent = g.type === 'lent';
          return (
            <div
              key={`${g.person}_${g.type}`}
              className="card-surface rounded-2xl p-4 space-y-3 border-t-2"
              style={{ borderTopColor: isLent ? 'var(--lent)' : 'var(--borrowed)' }}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold text-base">{g.person}</h3>
                  <span
                    className="text-xs font-semibold"
                    style={{ color: isLent ? 'var(--lent)' : 'var(--borrowed)' }}
                  >
                    {isLent ? 'Owes you' : 'You owe'} {formatCurrency(g.outstanding)}
                  </span>
                </div>
                <button
                  onClick={() => {
                    setSettleTarget({ person: g.person, type: g.type, max: g.outstanding });
                    setSettleAmount(String(g.outstanding));
                    setSettleAccountId(accounts[0]?.id || '');
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--income-muted)] text-[var(--income)] border border-[var(--income)]/30 cursor-pointer transition"
                >
                  <Check className="w-3.5 h-3.5" /> Settle
                </button>
              </div>
              <div className="divide-y divide-[var(--border)] text-xs">
                {g.items.map((l) => {
                  const linkedAccId = l.linked_transaction_id ? txById.get(l.linked_transaction_id)?.account_id : null;
                  const acc = linkedAccId ? accountById.get(linkedAccId) : undefined;
                  return (
                    <div key={l.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[var(--text-secondary)]">
                          {l.date} • {formatCurrency(l.principal)}
                        </span>
                        {acc ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[10px]">
                            <BankLogo account={acc} size={13} />
                            <span>{getAccountDisplay(acc).title}</span>
                          </span>
                        ) : null}
                      </div>
                      <button
                        onClick={() => deleteLoan(l.id)}
                        className="p-1 text-[var(--expense)] hover:bg-[var(--expense-muted)] rounded cursor-pointer transition"
                        title="Delete entry"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        {grouped.length === 0 ? (
          <div className="md:col-span-2 card-surface rounded-2xl p-8 text-center text-xs text-[var(--text-muted)]">
            All settled! No active loans or borrows.
          </div>
        ) : null}
      </div>

      {/* Settle Modal */}
      {settleTarget ? (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form
            onSubmit={handleSettle}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-bold">
              Settle with {settleTarget.person} ({settleTarget.type})
            </h3>
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">
                Settlement Amount (max {formatCurrency(settleTarget.max)})
              </label>
              <input
                type="number"
                step="0.01"
                required
                value={settleAmount}
                onChange={(e) => setSettleAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Account</label>
              <select
                value={settleAccountId}
                onChange={(e) => setSettleAccountId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              >
                <option value="">No account</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {getAccountDisplay(a).title}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettleTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--border)] cursor-pointer hover:bg-[var(--surface-elevated)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Confirm Settlement
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
