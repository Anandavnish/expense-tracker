// web/src/pages/BudgetsPage.tsx
import React, { useMemo, useState } from 'react';
import { Plus, Trash2, PieChart, Lock, Unlock } from 'lucide-react';
import { useFinanceStore, getMonthLockStatus } from '../store/financeStore';
import { useAuthStore } from '../store/authStore';
import { formatCurrency } from '../utils/format';
import { MonthYearPicker } from '../components/MonthYearPicker';
import { MonthUnlockModal } from '../components/MonthUnlockModal';
import { getCategoryIconSpec } from '../utils/categoryIcons';
import { formatMonthLabel } from '@shared/utils/financeMath';

export const BudgetsPage: React.FC = () => {
  const { user } = useAuthStore();
  const {
    selectedMonth,
    setSelectedMonth,
    budgetSummaries,
    categories,
    setBudgetOptimistic,
    deleteBudgetOptimistic,
    isMonthLocked,
  } = useFinanceStore();

  const [category, setCategory] = useState<string>('__OVERALL__');
  const [limit, setLimit] = useState('');
  const [unlockModalOpen, setUnlockModalOpen] = useState(false);

  const monthLabel = useMemo(() => formatMonthLabel(selectedMonth, 'long'), [selectedMonth]);
  const isLocked = isMonthLocked(selectedMonth);
  const lockStatus = useMemo(() => getMonthLockStatus(selectedMonth), [selectedMonth]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !limit) return;
    if (isLocked) {
      setUnlockModalOpen(true);
      return;
    }
    await setBudgetOptimistic({
      user_id: user.id,
      category: category === '__OVERALL__' ? null : category,
      monthly_limit: Number(limit),
      month: selectedMonth,
    });
    setLimit('');
  };

  return (
    <div className="space-y-6 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold tracking-tight">Budgets — {monthLabel}</h2>
            {isLocked ? (
              <button
                type="button"
                onClick={() => setUnlockModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--accent)] cursor-pointer"
              >
                <Lock className="w-3 h-3" />
                <span>{lockStatus.isFullyClosed ? 'CLOSED' : 'LOCKED'}</span>
              </button>
            ) : null}
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Track monthly overall and category spending limits
          </p>
        </div>
        <MonthYearPicker selectedMonth={selectedMonth} onChange={setSelectedMonth} />
      </div>

      {/* Add/Update Budget or Locked Notice */}
      {isLocked ? (
        <div className="card-surface rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <span>
              {lockStatus.isFullyClosed
                ? `${monthLabel} is permanently closed. Historical budgets are view-only.`
                : `${monthLabel} is locked (view-only). Unlock temporarily to adjust budgets.`}
            </span>
          </div>
          {lockStatus.canUnlockWithPassword ? (
            <button
              type="button"
              onClick={() => setUnlockModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" /> Unlock Month
            </button>
          ) : null}
        </div>
      ) : (
        <form
          onSubmit={handleSave}
          className="card-surface rounded-2xl p-4 flex flex-wrap items-end gap-3"
        >
          <div className="flex-1 min-w-[180px]">
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Scope</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            >
              <option value="__OVERALL__">Overall Monthly Budget</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="w-40">
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Limit (₹)</label>
            <input
              type="number"
              required
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              placeholder="5000"
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <button
            type="submit"
            className="btn-primary flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Set Budget
          </button>
        </form>
      )}

      {/* Budget Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {budgetSummaries.map((b) => {
          const pct = Math.min(100, Math.max(0, b.spent_percentage));
          const over = b.spent > b.monthly_limit;
          const spec = b.category ? getCategoryIconSpec(b.category) : null;
          const CatIcon = spec ? spec.icon : PieChart;
          const iconColor = spec ? spec.color : 'var(--accent)';
          const barColor = over || b.spent_percentage >= 80 ? 'var(--lent)' : iconColor;

          return (
            <div key={b.budget_id} className="card-surface rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: spec ? `${spec.color}1F` : 'var(--accent-muted)',
                      color: spec ? spec.color : 'var(--on-accent-muted)',
                    }}
                  >
                    <CatIcon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm truncate">{b.category || 'Overall Monthly Budget'}</h3>
                    <p className="text-xs text-[var(--text-muted)]">
                      {formatCurrency(b.spent)} spent of {formatCurrency(b.monthly_limit)}
                    </p>
                  </div>
                </div>
                {!isLocked ? (
                  <button
                    onClick={() => deleteBudgetOptimistic(b.budget_id, b.category, b.month, b.user_id)}
                    className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer transition"
                    title="Delete budget"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                ) : null}
              </div>
              <div className="h-2.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: barColor,
                  }}
                />
              </div>
              <div className="flex justify-between items-center text-xs">
                <span
                  className={over ? 'font-semibold' : 'text-[var(--text-secondary)]'}
                  style={over ? { color: 'var(--lent)' } : undefined}
                >
                  {over
                    ? `Over by ${formatCurrency(b.spent - b.monthly_limit)}`
                    : `${formatCurrency(b.remaining)} remaining`}
                </span>
                <span
                  className="font-semibold tabular-nums"
                  style={{ color: over || b.spent_percentage >= 80 ? 'var(--lent)' : 'var(--text-secondary)' }}
                >
                  {b.spent_percentage}%
                </span>
              </div>
            </div>
          );
        })}
        {budgetSummaries.length === 0 ? (
          <div className="md:col-span-2 card-surface rounded-2xl p-8 text-center text-xs text-[var(--text-muted)]">
            No budgets configured for {monthLabel} yet.
          </div>
        ) : null}
      </div>

      <MonthUnlockModal
        isOpen={unlockModalOpen}
        month={selectedMonth}
        onClose={() => setUnlockModalOpen(false)}
      />
    </div>
  );
};
