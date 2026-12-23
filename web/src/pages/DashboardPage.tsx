// web/src/pages/DashboardPage.tsx
import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Plus,
  Sparkles,
  RefreshCw,
  Edit3,
  TrendingUp,
  TrendingDown,
  Minus,
  Info,
  X,
  ChevronRight,
  ArrowUpCircle,
  ArrowDownCircle,
  ArrowLeftRight,
  CreditCard,
  Wallet,
  BarChart3,
  Trash2,
  PieChart,
  Lock,
  SlidersHorizontal,
  Eye,
  EyeOff,
} from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { useAuthStore } from '../store/authStore';
import { useSettingsStore } from '../store/settingsStore';
import { useLayoutContext } from '../components/layoutContext';
import { BankLogo } from '../components/BankLogo';
import { MonthYearPicker } from '../components/MonthYearPicker';
import { MonthUnlockModal } from '../components/MonthUnlockModal';
import { CategoryDonutChart, type CategoryChartItem } from '../components/CategoryDonutChart';
import { MoneySourcesModal } from '../components/MoneySourcesModals';
import { ManageCategoriesModal } from '../components/ManageCategoriesModal';
import { getCategoryLucideIcon } from '../utils/categoryIcons';
import { formatCurrency } from '../utils/format';
import { getErrorMessage } from '../utils/errors';
import { getSpendingOverviewWithGeminiWeb } from '../services/geminiService';
import { getCategoryToken, DYNAMIC_CATEGORY_PALETTE } from '@shared/theme/tokens';
import { getAccountDisplay } from '@shared/constants/bankPresets';
import {
  getCurrentMonthString,
  formatMonthLabel,
  getHistoricalAccountBalances,
  getHistoricalBorrows,
  calculateHistoricalNetWorth,
  calculateNetWorth,
  calculateCreditCardCycleDues,
  calculateAggregateCreditCycleDues,
  parseBorrowDetails,
  isInternalTransferTx,
  isReservedTransferCategory,
  computeMonthSpendingBreakdown,
  isCategoryExcludedFromSpending,
  filterAccountsForNetWorth,
  isNetWorthFilterActive,
  calculateSnapshotNetWorth,
  type SpendingExclusionFilter,
  type NetWorthFilterOptions,
} from '@shared/utils/financeMath';
import { formatLocalDate, toPaise, fromPaise } from '@shared/utils/loans';
import { checkAiOverviewGate, buildSpendingOverviewSummary } from '@shared/utils/aiOverview';
import type { Account, AccountType } from '@shared/types/database';

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { onOpenAddTransaction } = useLayoutContext();
  const { user } = useAuthStore();
  const { showAiOverview, geminiApiKey, hasGeminiApiKey } = useSettingsStore();
  const {
    selectedMonth,
    setSelectedMonth,
    accounts,
    transactions,
    loans,
    loanPayments,
    monthlySnapshots,
    budgetSummaries,
    categories,
    aiOverviews,
    saveAiOverview,
    payCreditCardBill,
    setBudgetOptimistic,
    deleteBudgetOptimistic,
    isMonthLocked,
    excludedSpendingCategories,
    excludedSpendingTxIds,
    netWorthExcludedAccountIds,
    netWorthExcludeLent,
    netWorthExcludeBorrowed,
    setNetWorthFilter,
    resetNetWorthFilters,
  } = useFinanceStore();

  // Modals State
  const [sourcesModalOpen, setSourcesModalOpen] = useState(false);
  const [sourcesModalMode, setSourcesModalMode] = useState<'list' | 'add' | 'edit'>('list');
  const [sourcesEditAccount, setSourcesEditAccount] = useState<Account | null>(null);
  const [sourcesPresetType, setSourcesPresetType] = useState<AccountType>('bank');

  const [categoriesModalOpen, setCategoriesModalOpen] = useState(false);
  const [categoriesModalTab, setCategoriesModalTab] = useState<'expense' | 'income'>('expense');

  const [payCcCard, setPayCcCard] = useState<Account | null>(null);
  const [payFromId, setPayFromId] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [isPayingBill, setIsPayingBill] = useState(false);

  const [budgetEditOpen, setBudgetEditOpen] = useState(false);
  const [budgetInput, setBudgetInput] = useState('');

  const [showDeltaCallout, setShowDeltaCallout] = useState(false);
  const [highlightedCategory, setHighlightedCategory] = useState<string | null>(null);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [unlockModalOpen, setUnlockModalOpen] = useState(false);
  const [showExcludedSpending, setShowExcludedSpending] = useState(false);
  const [netWorthCustomizeOpen, setNetWorthCustomizeOpen] = useState(false);

  const currentMonthStr = getCurrentMonthString();
  const isPastMonth = selectedMonth < currentMonthStr;
  const isFutureMonth = selectedMonth > currentMonthStr;
  const isLocked = isMonthLocked(selectedMonth);
  const formattedMonthLabel = useMemo(() => formatMonthLabel(selectedMonth, 'long'), [selectedMonth]);

  const userFirstName = useMemo(() => {
    const meta = user?.user_metadata;
    if (meta?.given_name && typeof meta.given_name === 'string') return meta.given_name.trim();
    const full = meta?.full_name || meta?.name;
    if (full && typeof full === 'string') return full.trim().split(' ')[0];
    if (user?.email) {
      const raw = user.email.split('@')[0];
      return raw.charAt(0).toUpperCase() + raw.slice(1);
    }
    return 'there';
  }, [user]);

  const activeSnapshot = useMemo(() => {
    if (!isPastMonth) return null;
    return monthlySnapshots.find((s) => s.month === selectedMonth) || null;
  }, [isPastMonth, monthlySnapshots, selectedMonth]);

  // Effective Accounts (Historical / Snapshot / Live)
  const effectiveAccounts = useMemo(() => {
    if (isFutureMonth) {
      return accounts.map((acc) => ({ ...acc, current_balance: 0 }));
    }
    if (isPastMonth && activeSnapshot) {
      const snapMap = new Map(activeSnapshot.accounts_snapshot.map((a) => [a.id, a]));
      return accounts.map((acc) => {
        const snap = snapMap.get(acc.id);
        return snap ? { ...acc, current_balance: snap.current_balance } : { ...acc, current_balance: 0 };
      });
    }
    if (isPastMonth) {
      return getHistoricalAccountBalances(accounts, transactions, selectedMonth);
    }
    return accounts;
  }, [accounts, transactions, selectedMonth, isPastMonth, isFutureMonth, activeSnapshot]);

  const liquidAccounts = useMemo(
    () => effectiveAccounts.filter((a) => a.type === 'bank' || a.type === 'cash'),
    [effectiveAccounts]
  );
  const creditAccounts = useMemo(
    () => effectiveAccounts.filter((a) => a.type === 'credit_card'),
    [effectiveAccounts]
  );

  const liquidTotal = useMemo(
    () => liquidAccounts.reduce((sum, a) => sum + Number(a.current_balance || 0), 0),
    [liquidAccounts]
  );
  const totalCreditDebt = useMemo(
    () => creditAccounts.reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0),
    [creditAccounts]
  );

  // Effective Loans & Borrows
  const effectiveBorrows = useMemo(() => {
    if (isPastMonth && activeSnapshot) {
      return activeSnapshot.loans_snapshot.map((l) => ({
        id: l.id,
        user_id: activeSnapshot.user_id,
        person_name: l.person_name,
        amount: l.amount,
        type: l.type,
        status: 'pending' as const,
        date: l.date,
        linked_transaction_id: l.linked_transaction_id,
        created_at: activeSnapshot.created_at || l.date,
        updated_at: activeSnapshot.updated_at || l.date,
      }));
    }
    return getHistoricalBorrows([], transactions, selectedMonth, loans, loanPayments);
  }, [transactions, selectedMonth, loans, loanPayments, isPastMonth, activeSnapshot]);

  const { totalLent, totalBorrowed, pendingLentCount, pendingBorrowedCount, borrowPeoplePreview } = useMemo(() => {
    const lentPeople = new Set<string>();
    const borrowedPeople = new Set<string>();
    const byPerson = new Map<string, { name: string; type: 'lent' | 'borrowed'; amountPaise: number }>();
    let lentPaise = 0;
    let borrowedPaise = 0;

    effectiveBorrows.forEach((b) => {
      const { type, displayName } = parseBorrowDetails(b, transactions);
      const cleanName = (displayName || b.person_name || 'Friend').trim();
      const personKey = cleanName.toLowerCase();
      const amtPaise = toPaise(Number(b.amount || 0));
      if (type === 'borrowed') {
        borrowedPaise += amtPaise;
        borrowedPeople.add(personKey || b.id);
      } else {
        lentPaise += amtPaise;
        lentPeople.add(personKey || b.id);
      }
      const composite = `${personKey}__${type}`;
      const existing = byPerson.get(composite);
      if (existing) {
        existing.amountPaise += amtPaise;
      } else {
        byPerson.set(composite, { name: cleanName, type, amountPaise: amtPaise });
      }
    });

    const preview = Array.from(byPerson.values())
      .sort((a, b) => b.amountPaise - a.amountPaise)
      .slice(0, 4)
      .map((item) => ({
        name: item.name,
        type: item.type,
        amount: fromPaise(item.amountPaise),
      }));

    return {
      totalLent: fromPaise(lentPaise),
      totalBorrowed: fromPaise(borrowedPaise),
      pendingLentCount: lentPeople.size,
      pendingBorrowedCount: borrowedPeople.size,
      borrowPeoplePreview: preview,
    };
  }, [effectiveBorrows, transactions]);

  const netWorthFilter = useMemo<NetWorthFilterOptions>(
    () => ({
      excludedAccountIds: netWorthExcludedAccountIds,
      excludeLent: netWorthExcludeLent,
      excludeBorrowed: netWorthExcludeBorrowed,
    }),
    [netWorthExcludedAccountIds, netWorthExcludeLent, netWorthExcludeBorrowed]
  );

  const hasNetWorthFilter = useMemo(
    () => isNetWorthFilterActive(netWorthFilter),
    [netWorthFilter]
  );

  const netWorthExcludedCount = useMemo(() => {
    const accCount = accounts.filter((a) => netWorthExcludedAccountIds.includes(a.id)).length;
    return accCount + (netWorthExcludeLent ? 1 : 0) + (netWorthExcludeBorrowed ? 1 : 0);
  }, [accounts, netWorthExcludedAccountIds, netWorthExcludeLent, netWorthExcludeBorrowed]);

  const spendingFilter = useMemo<SpendingExclusionFilter>(
    () => ({
      excludedCategories: excludedSpendingCategories,
      excludedTxIds: excludedSpendingTxIds,
    }),
    [excludedSpendingCategories, excludedSpendingTxIds]
  );

  const netWorthAccounts = useMemo(
    () => filterAccountsForNetWorth(effectiveAccounts, netWorthFilter),
    [effectiveAccounts, netWorthFilter]
  );

  const netWorthLiquidTotal = useMemo(
    () =>
      netWorthAccounts
        .filter((a) => a.type === 'bank' || a.type === 'cash')
        .reduce((sum, a) => sum + Number(a.current_balance || 0), 0),
    [netWorthAccounts]
  );

  const netWorthCreditAccounts = useMemo(
    () => netWorthAccounts.filter((a) => a.type === 'credit_card'),
    [netWorthAccounts]
  );

  const netWorthCreditLimit = useMemo(
    () => netWorthCreditAccounts.reduce((sum, a) => sum + Number(a.credit_limit || 0), 0),
    [netWorthCreditAccounts]
  );

  const netWorthCreditDebt = useMemo(
    () =>
      netWorthCreditAccounts.reduce(
        (sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))),
        0
      ),
    [netWorthCreditAccounts]
  );

  const netWorthAvailCredit = Math.max(0, netWorthCreditLimit - netWorthCreditDebt);

  const netWorthCreditCycleDues = useMemo(() => {
    if (isFutureMonth) {
      return { totalDues: 0, billedDues: 0, unbilledDues: 0, nearestDueDays: null, hasBilledDues: false, isSplitActive: false, isOverdue: false };
    }
    let refDate: string | undefined;
    if (isPastMonth) {
      const [yStr, mStr] = selectedMonth.split('-');
      const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
      refDate = `${selectedMonth}-${String(lastDay).padStart(2, '0')}`;
    }
    return calculateAggregateCreditCycleDues(netWorthCreditAccounts, transactions, refDate);
  }, [netWorthCreditAccounts, transactions, isFutureMonth, isPastMonth, selectedMonth]);

  const netWorthLent = netWorthExcludeLent ? 0 : totalLent;
  const netWorthBorrowed = netWorthExcludeBorrowed ? 0 : totalBorrowed;
  const netWorthPendingLentCount = netWorthExcludeLent ? 0 : pendingLentCount;
  const netWorthPendingBorrowedCount = netWorthExcludeBorrowed ? 0 : pendingBorrowedCount;

  const fullNetWorth = useMemo(() => {
    if (isFutureMonth) return 0;
    if (isPastMonth && activeSnapshot) return calculateSnapshotNetWorth(activeSnapshot, netWorthFilter);
    if (isPastMonth) {
      return calculateHistoricalNetWorth(accounts, [], transactions, selectedMonth, loans, loanPayments, netWorthFilter);
    }
    return calculateNetWorth(accounts, [], transactions, loans, loanPayments, netWorthFilter);
  }, [accounts, transactions, selectedMonth, isPastMonth, isFutureMonth, loans, loanPayments, activeSnapshot, netWorthFilter]);

  const previousMonthStr = useMemo(() => {
    const [y, m] = selectedMonth.split('-').map(Number);
    if (!y || !m) return null;
    const d = new Date(y, m - 2, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }, [selectedMonth]);

  const netWorthDelta = useMemo(() => {
    if (isFutureMonth || !previousMonthStr) return null;
    const prevNetWorth = calculateHistoricalNetWorth(
      accounts,
      [],
      transactions,
      previousMonthStr,
      loans,
      loanPayments,
      netWorthFilter
    );
    if (prevNetWorth === 0 && fullNetWorth === 0) return null;
    const diff = fullNetWorth - prevNetWorth;
    let pct: number | null = null;
    if (prevNetWorth !== 0) {
      const rawPct = (diff / Math.abs(prevNetWorth)) * 100;
      pct = Math.abs(rawPct) >= 10 ? Math.round(rawPct) : Number(rawPct.toFixed(1));
    }
    return { diff, pct, prevNetWorth };
  }, [accounts, transactions, previousMonthStr, fullNetWorth, isFutureMonth, loans, loanPayments, netWorthFilter]);

  const spendingBreakdown = useMemo(
    () =>
      computeMonthSpendingBreakdown({
        transactions,
        categories,
        budgetSummaries,
        month: selectedMonth,
        filter: spendingFilter,
        includeExcluded: showExcludedSpending,
      }),
    [transactions, categories, budgetSummaries, selectedMonth, spendingFilter, showExcludedSpending]
  );

  const {
    categorySpendingMap,
    excludedTotal,
    excludedTxCount,
    excludedCategoryNames,
    includedExpenseTotal,
  } = spendingBreakdown;

  // Month Cashflow & Budget
  const { monthIncome, monthExpense } = useMemo(() => {
    const monthTx = transactions.filter((t) => (t.date || '').startsWith(selectedMonth));
    const inc = monthTx
      .filter((t) => t.type === 'income' && !isInternalTransferTx(t))
      .reduce((s, t) => s + Number(t.amount || 0), 0);
    return { monthIncome: inc, monthExpense: includedExpenseTotal };
  }, [transactions, selectedMonth, includedExpenseTotal]);

  const overallBudget = useMemo(
    () => budgetSummaries.find((b) => b.category === null && b.month === selectedMonth) || null,
    [budgetSummaries, selectedMonth]
  );

  const budgetLimit = overallBudget ? Number(overallBudget.monthly_limit) : 0;
  const budgetSpent = overallBudget ? Number(overallBudget.spent ?? monthExpense) : monthExpense;
  const budgetRemaining = budgetLimit > 0 ? Math.max(0, budgetLimit - budgetSpent) : 0;
  const budgetRatio = budgetLimit > 0 ? Math.min(budgetSpent / budgetLimit, 1) : 0;
  const budgetPct = budgetLimit > 0 ? Math.round((budgetSpent / budgetLimit) * 100) : 0;
  // Calm warm amber instead of glaring red when approaching or over budget
  const budgetColor =
    budgetRatio >= 1 ? 'var(--lent)' : budgetRatio > 0.8 ? 'var(--lent)' : 'var(--accent)';

  // AI Gating & Synced Content
  const aiGate = useMemo(
    () => checkAiOverviewGate(transactions, selectedMonth),
    [transactions, selectedMonth]
  );
  const syncedAiEntry = aiOverviews[selectedMonth] || null;

  const handleGenerateAi = async () => {
    if (aiGate.isGated) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const compactSummary = buildSpendingOverviewSummary({
        selectedMonth,
        formattedMonthLabel,
        monthTransactions: aiGate.monthTransactions,
        distinctCategoriesCount: aiGate.distinctCategoriesCount,
        isHistorical: isPastMonth,
        fullNetWorth,
        liquidTotal: netWorthLiquidTotal,
        totalLent: netWorthLent,
        pendingLentCount: netWorthPendingLentCount,
        totalBorrowed: netWorthBorrowed,
        pendingBorrowedCount: netWorthPendingBorrowedCount,
        totalCreditDebt: netWorthCreditDebt,
        creditCardBilledDue: netWorthCreditCycleDues.billedDues,
        creditCardUnbilledDue: netWorthCreditCycleDues.unbilledDues,
        totalCreditLimit: netWorthCreditLimit,
        totalAvailCredit: netWorthAvailCredit,
        budgetLimit,
        budgetSpent,
        spendingFilter,
      });

      const res = await getSpendingOverviewWithGeminiWeb(compactSummary, geminiApiKey);
      if (res.success && res.data) {
        await saveAiOverview(selectedMonth, res.data, new Date().toISOString());
      } else {
        setAiError(res.message || 'Could not generate AI overview.');
      }
    } catch (err: unknown) {
      setAiError(getErrorMessage(err, 'Could not generate AI overview.'));
    } finally {
      setAiLoading(false);
    }
  };

  // Spending by Category calculations (matching mobile DashboardScreen)
  const maxCategorySpend = useMemo(
    () => Math.max(1, ...Object.values(categorySpendingMap)),
    [categorySpendingMap]
  );

  const displayCategories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const addCat = (c?: string | null) => {
      if (!c) return;
      const clean = c.trim();
      if (!clean || isReservedTransferCategory(clean) || clean === 'Overall Budget') return;
      if (!showExcludedSpending && isCategoryExcludedFromSpending(clean, excludedSpendingCategories)) {
        return;
      }
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        list.push(clean);
      }
    };

    categories.forEach(addCat);
    Object.entries(categorySpendingMap).forEach(([cat, amt]) => {
      if (amt > 0) addCat(cat);
    });
    budgetSummaries.forEach((bs) => {
      if (bs.category) addCat(bs.category);
    });

    const nonZero: string[] = [];
    const zero: string[] = [];
    list.forEach((cat) => {
      if ((categorySpendingMap[cat] || 0) > 0) nonZero.push(cat);
      else zero.push(cat);
    });
    return [...nonZero, ...zero];
  }, [categories, categorySpendingMap, budgetSummaries, showExcludedSpending, excludedSpendingCategories]);

  const { categoryChartData, totalCategoryExpenses, categoryColorMap } = useMemo(() => {
    let total = 0;
    const items: CategoryChartItem[] = [];
    const usedColors = new Set<string>();
    const colorMap: Record<string, string> = {};

    displayCategories.forEach((cat) => {
      const amt = categorySpendingMap[cat] || 0;
      if (amt > 0 && !isReservedTransferCategory(cat)) {
        total += amt;
        let color = getCategoryToken(cat).color;
        if (usedColors.has(color.toLowerCase())) {
          const alternate = DYNAMIC_CATEGORY_PALETTE.find((c) => !usedColors.has(c.toLowerCase()));
          if (alternate) color = alternate;
        }
        usedColors.add(color.toLowerCase());
        colorMap[cat.toLowerCase()] = color;
        items.push({ category: cat, amount: amt, color });
      }
    });

    return {
      categoryChartData: items,
      totalCategoryExpenses: total,
      categoryColorMap: colorMap,
    };
  }, [displayCategories, categorySpendingMap]);

  const handleOpenPayBill = (card: Account) => {
    const dues = calculateCreditCardCycleDues(card, transactions);
    const suggested = dues.isSplitActive && dues.billedDues > 0 ? dues.billedDues : dues.totalDues;
    setPayCcCard(card);
    setPayAmount(suggested > 0 ? String(suggested) : '');
    const defaultSrc = liquidAccounts.find((a) => a.type === 'bank') || liquidAccounts[0];
    setPayFromId(defaultSrc?.id || '');
  };

  const handleConfirmPayBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !payCcCard || !payFromId || isPayingBill) return;
    setIsPayingBill(true);
    await payCreditCardBill(
      payCcCard.id,
      payFromId,
      Number(payAmount),
      user.id,
      formatLocalDate(new Date())
    );
    setIsPayingBill(false);
    setPayCcCard(null);
    setPayAmount('');
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !budgetInput) return;
    await setBudgetOptimistic({
      user_id: user.id,
      category: null,
      monthly_limit: Number(budgetInput),
      month: selectedMonth,
    });
    setBudgetEditOpen(false);
    setBudgetInput('');
  };

  return (
    <div className="space-y-5 pb-16">
      {/* 1. Header + Calendar Month/Year Picker + Log CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-widest text-[var(--text-muted)]">
            Welcome back, {userFirstName}
          </p>
          <h2 className="text-2xl font-extrabold tracking-tight text-[var(--text-primary)]">
            Dashboard
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <MonthYearPicker selectedMonth={selectedMonth} onChange={setSelectedMonth} />
          <button
            type="button"
            onClick={() => {
              if (isPastMonth && isLocked) {
                setUnlockModalOpen(true);
              } else {
                onOpenAddTransaction();
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-2xl text-xs font-semibold btn-primary shadow-sm hover:opacity-90 transition cursor-pointer"
          >
            {isPastMonth && isLocked ? <Lock className="w-3.5 h-3.5" /> : <Plus className="w-4 h-4" />}
            <span>{isPastMonth && isLocked ? 'Locked' : 'Log Transaction'}</span>
          </button>
        </div>
      </div>

      {/* 2. Top Overview Grid: Net Worth Hero + Monthly Budget & Debts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Total Net Worth Hero Card */}
        <div
          className="lg:col-span-7 card-surface rounded-2xl p-5 flex flex-col justify-between gap-4 relative overflow-hidden"
          style={{
            backgroundImage:
              'linear-gradient(135deg, color-mix(in srgb, var(--accent) 6%, var(--surface)) 0%, var(--surface) 60%)',
          }}
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Total Net Worth
                </span>
                {isPastMonth ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--accent-muted)] text-[var(--on-accent-muted)]">
                    CLOSING SNAPSHOT
                  </span>
                ) : null}
                {isFutureMonth ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--surface-elevated)] text-[var(--text-muted)]">
                    UPCOMING
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {netWorthCreditLimit > 0 && !isFutureMonth ? (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[11px] font-semibold text-[var(--text-secondary)]">
                    <CreditCard className="w-3 h-3 text-[var(--accent)]" />
                    <span className="tabular-nums">
                      Avail. Credit: {formatCurrency(netWorthAvailCredit)} of {formatCurrency(netWorthCreditLimit)}
                    </span>
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => setNetWorthCustomizeOpen(true)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition cursor-pointer ${
                    hasNetWorthFilter
                      ? 'bg-[var(--accent-muted)] border-[var(--accent)] text-[var(--on-accent-muted)]'
                      : 'bg-[var(--surface-elevated)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                  }`}
                  title="Customize which sources and debts count toward Total Net Worth"
                >
                  {hasNetWorthFilter ? (
                    <>
                      <EyeOff className="w-3 h-3" />
                      <span>{netWorthExcludedCount} hidden</span>
                    </>
                  ) : (
                    <>
                      <SlidersHorizontal className="w-3 h-3" />
                      <span>Customize</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Hero Amount + Delta Arrow */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <p className="text-3xl sm:text-4xl font-extrabold tracking-tight tabular-nums text-[var(--text-primary)]">
                {fullNetWorth < 0
                  ? `−₹${Math.abs(fullNetWorth).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                  : `₹${fullNetWorth.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </p>

              {netWorthDelta && !isFutureMonth ? (
                <button
                  type="button"
                  onClick={() => setShowDeltaCallout((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] hover:border-[var(--accent)] transition cursor-pointer"
                  title="Compare with previous month"
                >
                  {netWorthDelta.diff > 0 ? (
                    <TrendingUp className="w-4 h-4 text-[var(--income)]" />
                  ) : netWorthDelta.diff < 0 ? (
                    <TrendingDown className="w-4 h-4 text-[var(--expense)]" />
                  ) : (
                    <Minus className="w-4 h-4 text-[var(--text-muted)]" />
                  )}
                  <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                </button>
              ) : null}
            </div>

            {showDeltaCallout && netWorthDelta && previousMonthStr ? (
              <div className="p-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] flex items-start justify-between gap-2 text-xs">
                <div>
                  <p
                    className="font-bold tabular-nums"
                    style={{
                      color:
                        netWorthDelta.diff > 0
                          ? 'var(--income)'
                          : netWorthDelta.diff < 0
                          ? 'var(--expense)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {netWorthDelta.diff > 0 ? '+' : netWorthDelta.diff < 0 ? '−' : ''}
                    {formatCurrency(Math.abs(netWorthDelta.diff))}
                    {netWorthDelta.pct !== null
                      ? ` (${netWorthDelta.diff > 0 ? '+' : ''}${netWorthDelta.pct}%)`
                      : ''}
                  </p>
                  <p className="text-[var(--text-secondary)] mt-0.5">
                    Closing net worth was{' '}
                    <strong className="text-[var(--text-primary)]">
                      {formatCurrency(netWorthDelta.prevNetWorth)}
                    </strong>{' '}
                    at end of {formatMonthLabel(previousMonthStr, 'short')}.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeltaCallout(false)}
                  className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : null}
          </div>

          {/* 4 Filled Breakdown Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="rounded-xl bg-[var(--surface-elevated)]/75 border border-[var(--border-subtle)] px-3 py-2.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Cash &amp; Bank
              </span>
              <p className="text-sm font-bold tabular-nums text-[var(--text-primary)] mt-0.5">
                {formatCurrency(netWorthLiquidTotal)}
              </p>
            </div>

            <Link
              to="/borrows"
              className={`rounded-xl bg-[var(--lent-muted)] border border-[var(--lent)]/25 px-3 py-2.5 hover:border-[var(--lent)]/60 transition ${
                netWorthExcludeLent ? 'opacity-55' : ''
              }`}
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                <span>Lent{netWorthExcludeLent ? ' · Excl' : ''}</span>
                <ChevronRight className="w-3 h-3" />
              </span>
              <p
                className="text-sm font-bold tabular-nums mt-0.5"
                style={{ color: netWorthLent > 0 ? 'var(--income)' : 'var(--text-secondary)' }}
              >
                {netWorthLent > 0 ? `+${formatCurrency(netWorthLent)}` : '₹0'}
              </p>
            </Link>

            <Link
              to="/borrows"
              className={`rounded-xl bg-[var(--borrowed-muted)] border border-[var(--borrowed)]/25 px-3 py-2.5 hover:border-[var(--borrowed)]/60 transition ${
                netWorthExcludeBorrowed ? 'opacity-55' : ''
              }`}
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                <span>Borrowed{netWorthExcludeBorrowed ? ' · Excl' : ''}</span>
                <ChevronRight className="w-3 h-3" />
              </span>
              <p
                className="text-sm font-bold tabular-nums mt-0.5"
                style={{ color: netWorthBorrowed > 0 ? 'var(--lent)' : 'var(--text-secondary)' }}
              >
                {netWorthBorrowed > 0 ? `−${formatCurrency(netWorthBorrowed)}` : '₹0'}
              </p>
            </Link>

            <button
              type="button"
              onClick={() => {
                if (netWorthCreditAccounts.length > 0) navigate(`/accounts/${netWorthCreditAccounts[0].id}`);
                else if (creditAccounts.length > 0) navigate(`/accounts/${creditAccounts[0].id}`);
              }}
              className="rounded-xl bg-[var(--surface-elevated)]/75 border border-[var(--border-subtle)] px-3 py-2.5 text-left hover:border-[var(--accent)]/50 transition cursor-pointer"
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between">
                <span>Card Dues</span>
                {(netWorthCreditAccounts.length > 0 || creditAccounts.length > 0) ? (
                  <ChevronRight className="w-3 h-3" />
                ) : null}
              </span>
              <p
                className="text-sm font-bold tabular-nums mt-0.5"
                style={{
                  color:
                    netWorthCreditCycleDues.totalDues > 0 ? 'var(--lent)' : 'var(--text-secondary)',
                }}
              >
                {netWorthCreditAccounts.length > 0
                  ? netWorthCreditCycleDues.isSplitActive
                    ? `${formatCurrency(netWorthCreditCycleDues.billedDues)} + ${formatCurrency(netWorthCreditCycleDues.unbilledDues)}`
                    : formatCurrency(netWorthCreditCycleDues.totalDues)
                  : '₹0'}
              </p>
            </button>
          </div>
        </div>

        {/* Right Column: Cashflow + Monthly Budget */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          {/* Income & Expense Tinted Boxes */}
          <div className="grid grid-cols-2 gap-3">
            <div
              className="card-surface rounded-2xl p-4"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--income) 9%, var(--surface))',
                borderColor: 'color-mix(in srgb, var(--income) 26%, var(--border))',
              }}
            >
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1">
                <ArrowDownCircle className="w-3.5 h-3.5 text-[var(--income)]" />
                Income
              </span>
              <p className="text-xl font-extrabold tabular-nums mt-1 text-[var(--income)]">
                {formatCurrency(monthIncome)}
              </p>
              <span className="text-[11px] text-[var(--text-secondary)]">
                {formatMonthLabel(selectedMonth, 'short')}
              </span>
            </div>

            <div
              className="card-surface rounded-2xl p-4"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--expense) 9%, var(--surface))',
                borderColor: 'color-mix(in srgb, var(--expense) 26%, var(--border))',
              }}
            >
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1">
                <ArrowUpCircle className="w-3.5 h-3.5 text-[var(--expense)]" />
                Expense
              </span>
              <p className="text-xl font-extrabold tabular-nums mt-1 text-[var(--expense)]">
                {formatCurrency(monthExpense)}
              </p>
              <span className="text-[11px] text-[var(--text-secondary)]">
                {formatMonthLabel(selectedMonth, 'short')}
                {excludedTotal > 0 ? ` · Excl. ${formatCurrency(excludedTotal)}` : ''}
              </span>
            </div>
          </div>

          {/* Monthly Budget Card */}
          <div className="card-surface rounded-2xl p-4 flex-1 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                <PieChart className="w-3.5 h-3.5 text-[var(--accent)]" />
                Monthly Budget
              </span>

              {isPastMonth && isLocked ? (
                <button
                  type="button"
                  onClick={() => setUnlockModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <Lock className="w-3 h-3" />
                  <span>LOCKED</span>
                </button>
              ) : overallBudget && budgetLimit > 0 ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setBudgetInput(String(budgetLimit));
                      setBudgetEditOpen(true);
                    }}
                    className="p-1.5 rounded-lg bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
                    title="Edit monthly budget"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (user && overallBudget) {
                        deleteBudgetOptimistic(overallBudget.budget_id, null, selectedMonth, user.id);
                      }
                    }}
                    className="p-1.5 rounded-lg bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--text-muted)] cursor-pointer"
                    title="Delete monthly budget"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setBudgetInput('');
                    setBudgetEditOpen(true);
                  }}
                  className="px-2.5 py-1 rounded-lg text-xs font-semibold btn-soft-accent cursor-pointer"
                >
                  + Set
                </button>
              )}
            </div>

            {budgetLimit > 0 ? (
              <div className="space-y-2">
                <p className="text-sm font-bold text-[var(--text-primary)] tabular-nums">
                  {formatCurrency(budgetSpent)} spent of {formatCurrency(budgetLimit)}
                </p>
                <div className="h-2.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.round(budgetRatio * 100)}%`,
                      backgroundColor: budgetColor,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  {budgetSpent > budgetLimit ? (
                    <span className="font-semibold tabular-nums" style={{ color: 'var(--lent)' }}>
                      Over by {formatCurrency(budgetSpent - budgetLimit)}
                    </span>
                  ) : (
                    <span className="text-[var(--text-secondary)]">
                      Remaining:{' '}
                      <strong className="tabular-nums" style={{ color: 'var(--accent)' }}>
                        {formatCurrency(budgetRemaining)}
                      </strong>
                    </span>
                  )}
                  <span className="font-bold tabular-nums" style={{ color: budgetColor }}>
                    {budgetPct}%
                  </span>
                </div>
                {excludedTotal > 0 ? (
                  <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Excludes {formatCurrency(excludedTotal)} hidden spend
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-[var(--text-muted)] py-1">
                No monthly budget configured for {formatMonthLabel(selectedMonth, 'long')}.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* 3. AI Spending Overview (Synced across Phone & Web) */}
      {showAiOverview ? (
        <div className="card-surface rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {isPastMonth
                  ? `Historical summary for ${formattedMonthLabel}`
                  : 'Spending Overview'}
              </h3>
            </div>

            {!aiGate.isGated ? (
              <button
                type="button"
                onClick={handleGenerateAi}
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent transition cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${aiLoading ? 'animate-spin' : ''}`} />
                <span>
                  {aiLoading
                    ? 'Analyzing...'
                    : syncedAiEntry
                    ? 'Refresh'
                    : isPastMonth
                    ? 'Generate Historical Summary'
                    : 'Generate Insight'}
                </span>
              </button>
            ) : null}
          </div>

          {aiLoading ? (
            <div className="p-4 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] flex items-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>Analyzing your {formattedMonthLabel} spending with Gemini AI...</span>
            </div>
          ) : aiGate.isGated ? (
            <div className="p-4 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border-subtle)] flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center shrink-0">
                <BarChart3 className="w-4 h-4 text-[var(--text-secondary)]" />
              </div>
              <div>
                <p className="text-xs font-bold text-[var(--text-primary)]">
                  Log a few more transactions this month to unlock an overview
                </p>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  Requires at least 5 transactions across 2 distinct categories (Currently{' '}
                  {aiGate.txCount}/5 transactions • {aiGate.distinctCategoriesCount}/2 categories)
                </p>
              </div>
            </div>
          ) : syncedAiEntry ? (
            <div className="p-4 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border-subtle)] space-y-2.5">
              <p className="text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-line">
                {syncedAiEntry.text}
              </p>
              <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>
                  Synced • Generated{' '}
                  {new Date(syncedAiEntry.generatedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <span className="px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[10px] font-bold tracking-wider">
                  {isPastMonth ? 'CLOSED PERIOD' : 'BYOK GEMINI'}
                </span>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-[var(--surface-elevated)]/50 border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-[var(--text-secondary)]">
                {hasGeminiApiKey
                  ? `Get an on-demand, candid audit of your ${formattedMonthLabel} spending & balance sheet (synced with your phone).`
                  : 'Configure your Gemini API key in Settings to generate AI spending overviews.'}
              </p>
              {!hasGeminiApiKey ? (
                <Link
                  to="/settings"
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent"
                >
                  Set Up Key
                </Link>
              ) : null}
            </div>
          )}

          {aiError ? (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 dark:text-rose-400 text-xs">
              {aiError}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 4. Middle Grid: Money Sources (with Logos) + Debts & Borrows */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Money Sources Card */}
        <section className="lg:col-span-7 card-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Money Sources
            </h3>
            {!isPastMonth && !isFutureMonth ? (
              <div className="flex items-center gap-2">
                {accounts.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => onOpenAddTransaction(undefined, 'transfer')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent cursor-pointer"
                    title="Transfer money between sources"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" /> Transfer
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSourcesModalMode('list');
                    setSourcesEditAccount(null);
                    setSourcesModalOpen(true);
                  }}
                  className="p-2 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--accent)] hover:border-[var(--accent)] transition cursor-pointer"
                  title="Manage & reorder money sources"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourcesModalMode('add');
                    setSourcesEditAccount(null);
                    setSourcesPresetType('bank');
                    setSourcesModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add
                </button>
              </div>
            ) : null}
          </div>

          {/* Section A: Bank & Cash */}
          <div className="space-y-2">
            <div className="flex items-center justify-between pb-1.5 border-b border-[var(--border-subtle)]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Bank &amp; Cash
              </span>
              <span className="text-xs font-bold tabular-nums text-[var(--text-secondary)]">
                {formatCurrency(liquidTotal)}
              </span>
            </div>

            <div className="space-y-2">
              {liquidAccounts.map((acc) => {
                const { title, subtitle } = getAccountDisplay(acc);
                return (
                  <Link
                    key={acc.id}
                    to={`/accounts/${acc.id}`}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[var(--surface-elevated)]/45 border border-[var(--border-subtle)] hover:border-[var(--accent)]/50 hover:bg-[var(--surface-elevated)]/80 transition"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <BankLogo account={acc} name={title} size={38} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                          {title}
                        </p>
                        <p className="text-[11px] text-[var(--text-muted)]">{subtitle}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className="text-sm font-bold tabular-nums"
                        style={{
                          color:
                            Number(acc.current_balance) >= 0
                              ? 'var(--text-primary)'
                              : 'var(--expense)',
                        }}
                      >
                        ₹
                        {Number(acc.current_balance).toLocaleString('en-IN', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
                    </div>
                  </Link>
                );
              })}

              {liquidAccounts.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-3 text-center">
                  No bank or cash accounts added yet.
                </p>
              ) : null}
            </div>
          </div>

          {/* Section B: Credit Cards */}
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between pb-1.5 border-b border-[var(--border-subtle)]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Credit Cards
              </span>
              <span
                className="text-xs font-bold tabular-nums"
                style={{ color: totalCreditDebt > 0 ? 'var(--lent)' : 'var(--income)' }}
              >
                {totalCreditDebt > 0
                  ? `${formatCurrency(totalCreditDebt)} Due`
                  : 'All Paid Off'}
              </span>
            </div>

            {creditAccounts.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSourcesModalMode('add');
                  setSourcesEditAccount(null);
                  setSourcesPresetType('credit_card');
                  setSourcesModalOpen(true);
                }}
                className="w-full py-3 rounded-xl border border-dashed border-[var(--border)] text-xs font-semibold text-[var(--accent)] hover:bg-[var(--surface-elevated)]/40 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Add Credit Card
              </button>
            ) : (
              <div className="space-y-2.5">
                {creditAccounts.map((card) => {
                  const limit = Number(card.credit_limit || 0);
                  const spent = Math.abs(Math.min(0, Number(card.current_balance || 0)));
                  const available = Math.max(0, limit - spent);
                  const isOverspent = limit > 0 && spent > limit;
                  const usedRatio = limit > 0 ? Math.min(spent / limit, 1) : 0;
                  const barColor = isOverspent
                    ? 'var(--expense)'
                    : usedRatio > 0.8
                    ? 'var(--lent)'
                    : 'var(--accent)';
                  const { title } = getAccountDisplay(card);

                  let cardRefDate: string | undefined;
                  if (isPastMonth) {
                    const [yStr, mStr] = selectedMonth.split('-');
                    const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
                    cardRefDate = `${selectedMonth}-${String(lastDay).padStart(2, '0')}`;
                  }
                  const cardDues = calculateCreditCardCycleDues(card, transactions, cardRefDate);

                  return (
                    <div
                      key={card.id}
                      className="rounded-xl bg-[var(--surface-elevated)]/55 border border-[var(--border)] p-3.5 space-y-2.5"
                    >
                      <Link
                        to={`/accounts/${card.id}`}
                        className="flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <BankLogo account={card} name={title} size={38} />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                              {title}
                            </p>
                            <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              {isOverspent
                                ? `Overspent: ${formatCurrency(spent - limit)}`
                                : `Avail: ${formatCurrency(available)}`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 text-right">
                          {cardDues.isSplitActive ? (
                            <div>
                              <p className="text-xs font-bold tabular-nums">
                                <span style={{ color: cardDues.billedDues > 0 ? 'var(--lent)' : 'var(--income)' }}>
                                  {formatCurrency(cardDues.billedDues)}
                                </span>
                                <span className="text-[var(--text-muted)]"> + </span>
                                <span className="text-[var(--text-secondary)]">
                                  {formatCurrency(cardDues.unbilledDues)}
                                </span>
                              </p>
                              <p className="text-[9px] font-bold tracking-wider uppercase text-[var(--text-muted)]">
                                Billed + Unbilled
                              </p>
                            </div>
                          ) : (
                            <span
                              className="text-sm font-bold tabular-nums"
                              style={{
                                color: cardDues.totalDues > 0 || spent > 0 ? 'var(--lent)' : 'var(--income)',
                              }}
                            >
                              {cardDues.totalDues > 0 || spent > 0
                                ? `${formatCurrency(cardDues.totalDues > 0 ? cardDues.totalDues : spent)} Due`
                                : '₹0 Due'}
                            </span>
                          )}
                          <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
                        </div>
                      </Link>

                      <div className="h-1.5 rounded-full bg-[var(--surface)] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${Math.round(usedRatio * 100)}%`, backgroundColor: barColor }}
                        />
                      </div>

                      {!isPastMonth && !isFutureMonth && (spent > 0 || cardDues.totalDues > 0) ? (
                        <div className="flex justify-end pt-1 border-t border-[var(--border-subtle)]">
                          <button
                            type="button"
                            onClick={() => handleOpenPayBill(card)}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold btn-soft-accent cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>Pay Bill</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Debts & Borrows Summary Card */}
        <section className="lg:col-span-5 card-surface rounded-2xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ArrowLeftRight className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Debts &amp; Borrows
              </h3>
            </div>
            {!isFutureMonth ? (
              <Link
                to="/borrows"
                className="inline-flex items-center gap-0.5 text-xs font-bold text-[var(--accent)] hover:underline"
              >
                <span>Manage</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            ) : null}
          </div>

          {effectiveBorrows.length === 0 ? (
            <Link
              to="/borrows"
              className="flex-1 flex flex-col items-center justify-center text-center p-6 rounded-xl bg-[var(--surface-elevated)]/45 border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 transition gap-2"
            >
              <ArrowLeftRight className="w-6 h-6 text-[var(--text-muted)]" />
              <p className="text-xs text-[var(--text-secondary)]">
                {isFutureMonth
                  ? 'Upcoming month — no active debts or loans yet.'
                  : isPastMonth
                  ? `No active debts or loans recorded for ${formattedMonthLabel}.`
                  : 'No open debts or loans. Click to record or view history.'}
              </p>
            </Link>
          ) : (
            <div className="space-y-3 flex-1 flex flex-col">
              <div className="grid grid-cols-2 gap-3">
                <Link
                  to="/borrows"
                  className="rounded-xl p-3.5 bg-[var(--lent-muted)] border border-[var(--lent)]/30 hover:border-[var(--lent)]/60 transition flex flex-col justify-between gap-2"
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--lent)]">
                    <ArrowUpCircle className="w-3.5 h-3.5" />
                    <span>TO RECEIVE</span>
                  </div>
                  <div>
                    <p className="text-xl font-extrabold tabular-nums text-[var(--lent)]">
                      +{formatCurrency(totalLent)}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {pendingLentCount} {pendingLentCount === 1 ? 'person owes you' : 'people owe you'}
                    </p>
                  </div>
                </Link>

                <Link
                  to="/borrows"
                  className="rounded-xl p-3.5 bg-[var(--borrowed-muted)] border border-[var(--borrowed)]/30 hover:border-[var(--borrowed)]/60 transition flex flex-col justify-between gap-2"
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--borrowed)]">
                    <ArrowDownCircle className="w-3.5 h-3.5" />
                    <span>TO PAY</span>
                  </div>
                  <div>
                    <p className="text-xl font-extrabold tabular-nums text-[var(--borrowed)]">
                      −{formatCurrency(totalBorrowed)}
                    </p>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {pendingBorrowedCount} {pendingBorrowedCount === 1 ? 'person to repay' : 'people to repay'}
                    </p>
                  </div>
                </Link>
              </div>

              {borrowPeoplePreview.length > 0 ? (
                <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Active People
                  </p>
                  <div className="space-y-1.5">
                    {borrowPeoplePreview.map((person) => {
                      const isLent = person.type === 'lent';
                      return (
                        <Link
                          key={`${person.name}_${person.type}`}
                          to="/borrows"
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--surface-elevated)]/45 border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0"
                              style={{
                                backgroundColor: isLent ? 'var(--lent-muted)' : 'var(--borrowed-muted)',
                                color: isLent ? 'var(--lent)' : 'var(--borrowed)',
                              }}
                            >
                              {person.name.charAt(0).toUpperCase()}
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {person.name}
                              </p>
                              <p className="text-[10px] text-[var(--text-muted)]">
                                {isLent ? 'Owes you' : 'You owe'}
                              </p>
                            </div>
                          </div>
                          <span
                            className="text-xs font-bold tabular-nums shrink-0"
                            style={{ color: isLent ? 'var(--lent)' : 'var(--borrowed)' }}
                          >
                            {isLent ? '+' : '−'}
                            {formatCurrency(person.amount)}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>

      {/* 5. Bottom Section: Spending by Category with Circle Donut Chart (Same as APK) */}
      <section className="card-surface rounded-2xl p-5 space-y-5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Spending by Category
              </h3>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Breakdown for {formattedMonthLabel}
              </p>
            </div>
            {showExcludedSpending && excludedTotal > 0 ? (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--accent-muted)] text-[var(--on-accent-muted)]">
                Including all
              </span>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => {
              setCategoriesModalTab('expense');
              setCategoriesModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--accent)] hover:border-[var(--accent)] cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Manage</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Larger Circle Donut Chart on Left (Top on Small Screens) */}
          <div className="lg:col-span-6 flex items-center justify-center py-2">
            <CategoryDonutChart
              data={categoryChartData}
              totalAmount={totalCategoryExpenses}
              highlightedCategory={highlightedCategory}
              onSelectCategory={setHighlightedCategory}
            />
          </div>

          {/* Category Progress Rows on Right (Below on Small Screens) */}
          <div className="lg:col-span-6 space-y-2.5">
            {displayCategories.map((cat) => {
              const spent = categorySpendingMap[cat] || 0;
              const catBudget = budgetSummaries.find(
                (b) => b.category && b.category.toLowerCase() === cat.toLowerCase() && b.month === selectedMonth
              );
              const hasBudget = Boolean(catBudget && Number(catBudget.monthly_limit) > 0);
              const limit = hasBudget ? Number(catBudget!.monthly_limit) : 0;
              const ratio = hasBudget
                ? Math.min(spent / limit, 1)
                : maxCategorySpend > 0
                ? spent / maxCategorySpend
                : 0;
              const isOver = hasBudget && spent > limit;
              const chartColor = categoryColorMap[cat.toLowerCase()] || getCategoryToken(cat).color;
              const barColor = isOver
                ? 'var(--expense)'
                : hasBudget && ratio > 0.8
                ? 'var(--lent)'
                : spent > 0
                ? chartColor
                : 'var(--border)';

              const Icon = getCategoryLucideIcon(cat, 'expense');
              const spendPct =
                totalCategoryExpenses > 0 && spent > 0
                  ? Math.round((spent / totalCategoryExpenses) * 100)
                  : 0;
              const isZero = spent <= 0;
              const isHighlighted = highlightedCategory === cat;

              return (
                <div
                  key={cat}
                  onMouseEnter={() => {
                    if (!isZero) setHighlightedCategory(cat);
                  }}
                  onMouseLeave={() => {
                    if (highlightedCategory === cat) setHighlightedCategory(null);
                  }}
                  onClick={() => {
                    if (!isZero) setHighlightedCategory((prev) => (prev === cat ? null : cat));
                  }}
                  className={`p-2.5 rounded-xl transition ${!isZero ? 'cursor-pointer' : ''} ${
                    isHighlighted
                      ? 'bg-[var(--surface-elevated)] ring-1 ring-[var(--accent)]'
                      : 'bg-[var(--surface-elevated)]/35 hover:bg-[var(--surface-elevated)]/70'
                  } ${isZero ? 'opacity-50' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                        style={{ backgroundColor: `${chartColor}20`, color: chartColor }}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </span>
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {cat}
                      </span>
                      {showExcludedSpending &&
                      isCategoryExcludedFromSpending(cat, excludedSpendingCategories) ? (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] shrink-0">
                          Hidden
                        </span>
                      ) : null}
                      {!isZero && spendPct > 0 ? (
                        <span className="text-[11px] font-bold text-[var(--text-muted)] tabular-nums">
                          {spendPct}%
                        </span>
                      ) : null}
                    </div>

                    <div className="text-xs font-bold tabular-nums text-[var(--text-primary)] shrink-0">
                      {formatCurrency(spent)}
                      {hasBudget ? (
                        <span
                          className="font-normal ml-1"
                          style={{ color: isOver ? 'var(--expense)' : 'var(--text-muted)' }}
                        >
                          / {formatCurrency(limit)}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="h-1.5 rounded-full bg-[var(--surface)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.round(ratio * 100)}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {excludedTotal > 0 || excludedCategoryNames.length > 0 ? (
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--surface-elevated)]/70 border border-[var(--border-subtle)] text-xs">
            <div className="flex items-center gap-2 min-w-0 text-[var(--text-secondary)]">
              {showExcludedSpending ? (
                <Eye className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              ) : (
                <EyeOff className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              )}
              <span className="truncate">
                {showExcludedSpending ? (
                  <>
                    Showing all spending (includes{' '}
                    <strong className="text-[var(--text-primary)] tabular-nums">
                      {formatCurrency(excludedTotal)}
                    </strong>{' '}
                    excluded)
                  </>
                ) : (
                  <>
                    Excluded:{' '}
                    <strong className="text-[var(--text-primary)] tabular-nums">
                      {formatCurrency(excludedTotal)}
                    </strong>
                    {excludedCategoryNames.length > 0
                      ? ` (${excludedCategoryNames.join(', ')})`
                      : excludedTxCount > 0
                      ? ` (${excludedTxCount} tx)`
                      : ''}
                  </>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowExcludedSpending((prev) => !prev);
                setHighlightedCategory(null);
              }}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold btn-soft-accent shrink-0 cursor-pointer"
            >
              {showExcludedSpending ? 'Hide' : 'Show'}
            </button>
          </div>
        ) : null}
      </section>

      {/* Floating Circular "+" Button on Dashboard Page (matching APK) */}
      <button
        type="button"
        onClick={() => {
          if (isPastMonth && isLocked) {
            setUnlockModalOpen(true);
          } else {
            onOpenAddTransaction();
          }
        }}
        title={isPastMonth && isLocked ? 'Month Locked — Click to unlock' : 'Log Transaction'}
        aria-label={isPastMonth && isLocked ? 'Month Locked' : 'Log Transaction'}
        className={`fixed bottom-20 right-4 md:bottom-8 md:right-8 z-30 w-14 h-14 rounded-full shadow-xl flex items-center justify-center hover:scale-105 active:scale-95 transition cursor-pointer ${
          isPastMonth && isLocked
            ? 'bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-secondary)]'
            : 'btn-primary'
        }`}
      >
        {isPastMonth && isLocked ? <Lock className="w-5 h-5" /> : <Plus className="w-7 h-7" />}
      </button>

      {/* Month Lock / Unlock Modal */}
      <MonthUnlockModal
        isOpen={unlockModalOpen}
        month={selectedMonth}
        onClose={() => setUnlockModalOpen(false)}
      />

      {/* Money Sources Manage / Add / Edit Modal */}
      <MoneySourcesModal
        isOpen={sourcesModalOpen}
        initialMode={sourcesModalMode}
        initialEditAccount={sourcesEditAccount}
        initialPresetType={sourcesPresetType}
        onClose={() => setSourcesModalOpen(false)}
      />

      {/* Manage Categories Modal */}
      <ManageCategoriesModal
        isOpen={categoriesModalOpen}
        initialTab={categoriesModalTab}
        onClose={() => setCategoriesModalOpen(false)}
      />

      {/* Customize Net Worth Modal */}
      {netWorthCustomizeOpen ? (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
              <div>
                <h3 className="text-base font-bold text-[var(--text-primary)]">
                  Customize Total Net Worth
                </h3>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Choose which sources and debts count toward your Net Worth.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNetWorthCustomizeOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5 overflow-y-auto">
              <div className="rounded-xl bg-[var(--surface-elevated)]/70 border border-[var(--border-subtle)] px-3.5 py-2.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  Filtered Net Worth
                </span>
                <span className="text-base font-extrabold tabular-nums text-[var(--text-primary)]">
                  {fullNetWorth < 0
                    ? `−₹${Math.abs(fullNetWorth).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                    : `₹${fullNetWorth.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
                </span>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Money Sources
                </p>
                {effectiveAccounts.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">No accounts added yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {effectiveAccounts.map((acc) => {
                      const { title, subtitle } = getAccountDisplay(acc);
                      const included = !netWorthExcludedAccountIds.includes(acc.id);
                      return (
                        <label
                          key={acc.id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 cursor-pointer transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <BankLogo account={acc} name={title} size={30} />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {title}
                              </p>
                              <p className="text-[11px] text-[var(--text-muted)] truncate">
                                {subtitle} · {formatCurrency(Number(acc.current_balance || 0))}
                              </p>
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={included}
                            onChange={(e) => {
                              const nextIds = e.target.checked
                                ? netWorthExcludedAccountIds.filter((id) => id !== acc.id)
                                : Array.from(new Set([...netWorthExcludedAccountIds, acc.id]));
                              setNetWorthFilter({ excludedAccountIds: nextIds });
                            }}
                            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                          />
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Debts &amp; Borrows
                </p>
                <div className="space-y-1.5">
                  <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 cursor-pointer transition">
                    <div>
                      <p className="text-xs font-semibold text-[var(--text-primary)]">
                        Lent (To Receive)
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        +{formatCurrency(totalLent)} across {pendingLentCount}{' '}
                        {pendingLentCount === 1 ? 'person' : 'people'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={!netWorthExcludeLent}
                      onChange={(e) => setNetWorthFilter({ excludeLent: !e.target.checked })}
                      className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 cursor-pointer transition">
                    <div>
                      <p className="text-xs font-semibold text-[var(--text-primary)]">
                        Borrowed (To Pay)
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        −{formatCurrency(totalBorrowed)} across {pendingBorrowedCount}{' '}
                        {pendingBorrowedCount === 1 ? 'person' : 'people'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={!netWorthExcludeBorrowed}
                      onChange={(e) => setNetWorthFilter({ excludeBorrowed: !e.target.checked })}
                      className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]/40">
              <button
                type="button"
                disabled={!hasNetWorthFilter}
                onClick={() => resetNetWorthFilters()}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
              >
                Reset to All
              </button>
              <button
                type="button"
                onClick={() => setNetWorthCustomizeOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold btn-primary cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Quick Overall Budget Modal */}
      {budgetEditOpen ? (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveBudget}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-sm p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">
                Monthly Budget ({formatMonthLabel(selectedMonth, 'short')})
              </h3>
              <button
                type="button"
                onClick={() => setBudgetEditOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">
                Overall Monthly Limit (₹)
              </label>
              <input
                type="number"
                required
                min={1}
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                placeholder="e.g. 5000"
                className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm font-bold outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBudgetEditOpen(false)}
                className="px-4 py-2 rounded-xl text-xs border border-[var(--border)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold btn-primary cursor-pointer"
              >
                Save Limit
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Pay CC Bill Modal */}
      {payCcCard ? (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmPayBill}
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <BankLogo account={payCcCard} size={34} />
                <div>
                  <h3 className="text-base font-bold">Pay Credit Card Bill</h3>
                  <p className="text-xs text-[var(--text-muted)]">{payCcCard.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPayCcCard(null)}
                className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1.5">
                Pay From (Bank / Cash)
              </label>
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {liquidAccounts.map((acc) => {
                  const active = payFromId === acc.id;
                  const { title } = getAccountDisplay(acc);
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => setPayFromId(acc.id)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-left transition cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-muted)] border-[var(--accent)] text-[var(--on-accent-muted)]'
                          : 'bg-[var(--bg)] border-[var(--border)]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <BankLogo account={acc} name={title} size={24} />
                        <span className="text-xs font-semibold truncate">{title}</span>
                      </div>
                      <span className="text-xs font-bold tabular-nums">
                        {formatCurrency(acc.current_balance)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs text-[var(--text-secondary)]">Amount (₹)</label>
                <div className="flex items-center gap-1.5">
                  {(() => {
                    const dues = calculateCreditCardCycleDues(payCcCard, transactions);
                    const totalDue = Math.abs(Math.min(0, Number(payCcCard.current_balance || 0)));
                    return (
                      <>
                        {dues.isSplitActive && dues.billedDues > 0 ? (
                          <button
                            type="button"
                            onClick={() => setPayAmount(String(dues.billedDues))}
                            className="px-2 py-0.5 rounded-full text-[10px] font-semibold btn-soft-accent cursor-pointer"
                          >
                            Billed {formatCurrency(dues.billedDues)}
                          </button>
                        ) : null}
                        {totalDue > 0 ? (
                          <button
                            type="button"
                            onClick={() => setPayAmount(String(totalDue))}
                            className="px-2 py-0.5 rounded-full text-[10px] font-semibold btn-soft-accent cursor-pointer"
                          >
                            Full {formatCurrency(totalDue)}
                          </button>
                        ) : null}
                      </>
                    );
                  })()}
                </div>
              </div>
              <input
                type="number"
                step="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm font-bold tabular-nums outline-none focus:border-[var(--accent)]"
              />
            </div>

            {liquidAccounts.length === 0 ? (
              <p className="text-xs text-[var(--expense)]">
                Add a bank account or cash wallet first to pay a credit card bill.
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayCcCard(null)}
                className="px-4 py-2 rounded-xl text-xs border border-[var(--border)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPayingBill || !payFromId || liquidAccounts.length === 0}
                className="px-4 py-2 rounded-xl text-xs font-semibold btn-primary cursor-pointer disabled:opacity-50"
              >
                {isPayingBill ? 'Processing...' : 'Confirm Payment'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
};
