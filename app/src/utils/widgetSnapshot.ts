// app/src/utils/widgetSnapshot.ts
// Pure widget snapshot builder & Indian Rupee compact formatter (Zero React Native dependencies).

import type { Account, BudgetSummary, Loan, LoanPayment, Transaction } from '../types/database';
import {
  calculateAggregateCreditCycleDues,
  calculateHistoricalNetWorth,
  calculateNetWorth,
  computeCashflowTotals,
  filterAccountsForNetWorth,
  getAccountCalibrationStatus,
  getCurrentMonthString,
  getEffectiveAccountBalance,
  isTxExcludedFromSpending,
  type NetWorthFilterOptions,
  type SpendingExclusionFilter,
} from './financeMath';
import { calculateOutstanding, fromPaise, toPaise } from './loans';

export interface WidgetSpendSlice {
  name: string;
  amount: number;
  amountText: string;
  pct: number;
  colorHex: string;
  isOther?: boolean;
}

export interface WidgetSnapshotPayload {
  version: number;
  isSignedIn: boolean;
  activeMonth: string;
  monthLabel: string;
  monthShort: string;
  accentHex: string;

  // 4x2 Ditto Total Net Worth fields
  netWorthText: string;
  netWorthCompactText: string;
  netWorthDeltaText: string;
  netWorthDeltaDir: 'up' | 'down' | 'neutral' | 'none';
  availCreditText: string;
  hasAvailCredit: boolean;

  // 4-Column Breakdown
  liquidText: string;
  liquidCompactText: string;
  lentText: string;
  hasLent: boolean;
  borrowedText: string;
  hasBorrowed: boolean;
  cardDuesText: string;
  hasCardDues: boolean;
  primaryCardId: string;

  // 2x2 Single Card fields & Budgets
  liquidAccountsCount: number;
  liquidSubtitleText: string;
  netWorthTrendBadgeText: string;
  monthSpendText: string;
  monthSpendCompactText: string;
  monthSpendSubtitleText: string;
  spendTopCategories: WidgetSpendSlice[];
  spendChartSlices: WidgetSpendSlice[];
  hasBudget: boolean;
  budgetPct: number;
  budgetStatus: 'normal' | 'warning' | 'over' | 'none';
  budgetPercentLabel: string;
  budgetPrimaryValueText: string;
  budgetProgressLabelText: string;
  budgetRemainingCompactText: string;
  budgetSummaryText: string;

  // Calibration unlogged status
  hasUnloggedGap: boolean;
  unloggedGapText: string;
  unloggedAccountsCount: number;

  updatedAt: number;
}

export interface BuildWidgetSnapshotInput {
  isSignedIn: boolean;
  accounts: Account[];
  transactions: Transaction[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  budgetSummaries: BudgetSummary[];
  selectedMonth?: string;
  cachedCurrentMonthBudgetLimit?: number | null;
  accentHex?: string;
  currentMonthOverride?: string;
  spendingFilter?: SpendingExclusionFilter | null;
  netWorthFilter?: NetWorthFilterOptions | null;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const trimTrailingZeros = (numStr: string): string =>
  numStr.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1');

/**
 * Formats rupee amounts in exact Indian grouping without decimal clutter.
 */
export const formatExactINR = (value: number, forceSign?: '+' | '−'): string => {
  const safe = Number.isFinite(value) ? value : 0;
  const rounded = Math.round(safe);
  const absFormatted = Math.abs(rounded).toLocaleString('en-IN', {
    maximumFractionDigits: 0,
  });
  if (rounded === 0) return '₹0';
  if (forceSign) {
    return `${forceSign}₹${absFormatted}`;
  }
  return rounded < 0 ? `−₹${absFormatted}` : `₹${absFormatted}`;
};

/**
 * Formats rupee amounts preserving up to 1 decimal when fractional (e.g. ₹7,999.8 / ₹0.2).
 */
export const formatPreciseINR = (value: number): string => {
  const safe = Number.isFinite(value) ? value : 0;
  if (Math.abs(safe) < 0.05) return '₹0';
  const sign = safe < 0 ? '−' : '';
  const abs = Math.abs(safe);
  const rounded = Math.round(abs * 10) / 10;
  return `${sign}₹${rounded.toLocaleString('en-IN', { maximumFractionDigits: 1 })}`;
};

/**
 * Formats amounts cleanly for tight 2x2 Android home screen tiles using K / L / Cr suffixes.
 */
export const formatCompactINR = (value: number): string => {
  const safe = Number.isFinite(value) ? value : 0;
  if (Math.abs(safe) < 0.5) return '₹0';
  const sign = safe < 0 ? '−' : '';
  const abs = Math.abs(safe);

  if (abs < 1000) {
    return `${sign}₹${Math.round(abs)}`;
  }

  if (abs < 100000) {
    const k = abs / 1000;
    const roundedK = Number(k.toFixed(k >= 10 ? 1 : 1));
    if (roundedK >= 100) {
      return `${sign}₹1L`;
    }
    return `${sign}₹${trimTrailingZeros(roundedK.toFixed(1))}K`;
  }

  if (abs < 10000000) {
    const l = abs / 100000;
    const decimals = l >= 10 ? 1 : 2;
    const roundedL = Number(l.toFixed(decimals));
    if (roundedL >= 100) {
      return `${sign}₹1Cr`;
    }
    return `${sign}₹${trimTrailingZeros(roundedL.toFixed(decimals))}L`;
  }

  const cr = abs / 10000000;
  const decimals = cr >= 10 ? 1 : 2;
  return `${sign}₹${trimTrailingZeros(cr.toFixed(decimals))}Cr`;
};

const getPreviousMonthString = (monthStr: string): string | null => {
  const [yStr, mStr] = monthStr.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  if (!y || !m) return null;
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
};

const getMonthMeta = (monthStr: string): { label: string; short: string } => {
  const [yStr, mStr] = monthStr.split('-');
  const mIdx = (parseInt(mStr, 10) || 1) - 1;
  const short = SHORT_MONTHS[Math.max(0, Math.min(11, mIdx))] || 'Now';
  return {
    label: yStr ? `${short} ${yStr}` : short,
    short,
  };
};

export const buildEmptyWidgetSnapshot = (accentHex = '#6366F1'): WidgetSnapshotPayload => {
  const activeMonth = getCurrentMonthString();
  const meta = getMonthMeta(activeMonth);
  return {
    version: 1,
    isSignedIn: false,
    activeMonth,
    monthLabel: meta.label,
    monthShort: meta.short,
    accentHex,

    netWorthText: '₹0',
    netWorthCompactText: '₹0',
    netWorthDeltaText: '',
    netWorthDeltaDir: 'none',
    availCreditText: '',
    hasAvailCredit: false,

    liquidText: '₹0',
    liquidCompactText: '₹0',
    lentText: '₹0',
    hasLent: false,
    borrowedText: '₹0',
    hasBorrowed: false,
    cardDuesText: '₹0',
    hasCardDues: false,
    primaryCardId: '',

    liquidAccountsCount: 0,
    liquidSubtitleText: '0 sources',
    netWorthTrendBadgeText: '',
    monthSpendText: '₹0',
    monthSpendCompactText: '₹0',
    monthSpendSubtitleText: `${meta.short} expenses`,
    spendTopCategories: [],
    spendChartSlices: [],
    hasBudget: false,
    budgetPct: 0,
    budgetStatus: 'none',
    budgetPercentLabel: 'Set',
    budgetPrimaryValueText: 'Tap to set',
    budgetProgressLabelText: 'No monthly budget',
    budgetRemainingCompactText: 'Tap to set',
    budgetSummaryText: 'No budget',

    hasUnloggedGap: false,
    unloggedGapText: '',
    unloggedAccountsCount: 0,

    updatedAt: Date.now(),
  };
};

/**
 * Builds the live current-month widget payload honoring Balance Calibration,
 * excluding internal Credit Card Payment settlements from spend, and isolating
 * past-month dashboard exploration.
 */
export const buildWidgetSnapshotPayload = (
  input: BuildWidgetSnapshotInput
): WidgetSnapshotPayload => {
  const accentHex = input.accentHex || '#6366F1';
  if (!input.isSignedIn) {
    return buildEmptyWidgetSnapshot(accentHex);
  }

  const activeMonth = input.currentMonthOverride || getCurrentMonthString();
  const { label: monthLabel, short: monthShort } = getMonthMeta(activeMonth);
  const {
    accounts,
    transactions,
    loans,
    loanPayments,
    budgetSummaries,
    selectedMonth,
    spendingFilter,
    netWorthFilter,
  } = input;

  const includedAccounts = filterAccountsForNetWorth(accounts, netWorthFilter);

  // 1. Liquid Cash & Bank (using effective calibrated balance when active & included in Net Worth)
  const liquidAccounts = includedAccounts.filter((a) => a.type === 'bank' || a.type === 'cash');
  const liquidTotal = liquidAccounts.reduce((sum, a) => sum + getEffectiveAccountBalance(a), 0);

  // 2. Active Lent / Borrowed from Loans (respecting Net Worth inclusions)
  let lentPaise = 0;
  let borrowedPaise = 0;
  for (const loan of loans) {
    if (loan.type === 'lent' && netWorthFilter?.excludeLent) continue;
    if (loan.type === 'borrowed' && netWorthFilter?.excludeBorrowed) continue;
    const outstanding = calculateOutstanding(loan, loanPayments);
    const outPaise = toPaise(outstanding);
    if (loan.type === 'borrowed') borrowedPaise += outPaise;
    else lentPaise += outPaise;
  }
  const totalLent = fromPaise(lentPaise);
  const totalBorrowed = fromPaise(borrowedPaise);

  // 3. Credit Card debt & available credit limit (for included Net Worth cards)
  const creditAccounts = includedAccounts.filter((a) => a.type === 'credit_card');
  const totalCreditLimit = creditAccounts.reduce((sum, a) => sum + Number(a.credit_limit || 0), 0);
  const totalCreditDebt = creditAccounts.reduce(
    (sum, a) => sum + Math.abs(Math.min(0, getEffectiveAccountBalance(a))),
    0
  );
  const totalAvailCredit = Math.max(0, totalCreditLimit - totalCreditDebt);
  const creditCycleDues = calculateAggregateCreditCycleDues(creditAccounts, transactions);

  const hasCardDues =
    creditAccounts.length > 0 &&
    (creditCycleDues.billedDues > 0 || creditCycleDues.unbilledDues > 0 || creditCycleDues.totalDues > 0);

  const cardDuesText =
    creditAccounts.length > 0
      ? creditCycleDues.isSplitActive
        ? `${formatExactINR(creditCycleDues.billedDues)} + ${formatExactINR(creditCycleDues.unbilledDues)}`
        : formatExactINR(creditCycleDues.totalDues)
      : '₹0';

  // 4. Net Worth & Month-over-Month Delta (current running month)
  const fullNetWorth = calculateNetWorth(accounts, [], transactions, loans, loanPayments, netWorthFilter);
  const prevMonthStr = getPreviousMonthString(activeMonth);
  let netWorthDeltaText = '';
  let netWorthDeltaDir: WidgetSnapshotPayload['netWorthDeltaDir'] = 'none';

  if (prevMonthStr) {
    const prevNetWorth = calculateHistoricalNetWorth(
      accounts,
      [],
      transactions,
      prevMonthStr,
      loans,
      loanPayments,
      netWorthFilter
    );
    if (prevNetWorth !== 0 || fullNetWorth !== 0) {
      const diff = fullNetWorth - prevNetWorth;
      netWorthDeltaDir = diff > 0 ? 'up' : diff < 0 ? 'down' : 'neutral';
      const arrow = diff > 0 ? '↑' : diff < 0 ? '↓' : '•';
      const signedAmt =
        diff > 0
          ? `+${formatExactINR(diff)}`
          : diff < 0
          ? formatExactINR(diff)
          : '₹0';
      if (prevNetWorth !== 0) {
        const rawPct = (diff / Math.abs(prevNetWorth)) * 100;
        const pct = Math.abs(rawPct) >= 10 ? Math.round(rawPct) : Number(rawPct.toFixed(1));
        netWorthDeltaText = `${arrow} ${signedAmt} (${diff > 0 ? '+' : ''}${pct}%)`;
      } else {
        netWorthDeltaText = `${arrow} ${signedAmt}`;
      }
    }
  }

  // 5. Operating Monthly Spend & Budget (current calendar month only)
  const monthTxs = transactions.filter((t) => (t.date || '').startsWith(activeMonth));
  const { totalExpense: budgetSpent } = computeCashflowTotals(monthTxs, spendingFilter);

  // Top 3 expense categories + donut chart slices (excluding internal transfers & user exclusions)
  const categoryTotalsPaise = new Map<string, { label: string; paise: number }>();
  for (const tx of monthTxs) {
    if (tx.type !== 'expense' || isTxExcludedFromSpending(tx, spendingFilter)) continue;
    const rawCat = (tx.category || '').trim() || 'Other';
    const key = rawCat.toLowerCase();
    const txPaise = toPaise(Number(tx.amount || 0));
    if (txPaise <= 0) continue;
    const existing = categoryTotalsPaise.get(key);
    if (existing) {
      existing.paise += txPaise;
    } else {
      categoryTotalsPaise.set(key, { label: rawCat, paise: txPaise });
    }
  }

  const SLICE_PALETTE = ['#3B82F6', '#22D3EE', '#10B981'];
  const sortedCategories = Array.from(categoryTotalsPaise.values()).sort(
    (a, b) => b.paise - a.paise
  );
  const totalSpendPaise = sortedCategories.reduce((sum, item) => sum + item.paise, 0);

  const spendTopCategories: WidgetSpendSlice[] = sortedCategories.slice(0, 3).map((item, idx) => {
    const amt = fromPaise(item.paise);
    const pct = totalSpendPaise > 0 ? Math.max(1, Math.round((item.paise / totalSpendPaise) * 100)) : 0;
    return {
      name: item.label,
      amount: amt,
      amountText: formatCompactINR(amt),
      pct,
      colorHex: SLICE_PALETTE[idx] || '#94A3B8',
    };
  });

  const spendChartSlices: WidgetSpendSlice[] = [...spendTopCategories];
  if (sortedCategories.length > 3 && totalSpendPaise > 0) {
    const restPaise = sortedCategories.slice(3).reduce((sum, item) => sum + item.paise, 0);
    if (restPaise > 0) {
      const restAmt = fromPaise(restPaise);
      spendChartSlices.push({
        name: 'Others',
        amount: restAmt,
        amountText: formatCompactINR(restAmt),
        pct: Math.max(1, Math.round((restPaise / totalSpendPaise) * 100)),
        colorHex: '#94A3B8',
        isOther: true,
      });
    }
  }

  const overallBudget =
    budgetSummaries.find((b) => b.category === null) || budgetSummaries[0] || null;
  const resolvedLimitFromStore =
    !selectedMonth || selectedMonth === activeMonth
      ? overallBudget
        ? Number(overallBudget.monthly_limit || 0)
        : 0
      : null;

  const budgetLimit =
    resolvedLimitFromStore !== null
      ? resolvedLimitFromStore
      : Number(input.cachedCurrentMonthBudgetLimit || 0);

  const hasBudget = budgetLimit > 0;
  let budgetPct = 0;
  let budgetStatus: WidgetSnapshotPayload['budgetStatus'] = 'none';
  let budgetPercentLabel = 'Set';
  let budgetPrimaryValueText = 'Tap to set';
  let budgetProgressLabelText = 'No budget configured';
  let budgetRemainingCompactText = 'Tap to set';
  let budgetSummaryText = 'No budget';

  if (hasBudget) {
    const ratio = budgetSpent / budgetLimit;
    const rawPercent = Math.round(ratio * 100);
    budgetPct = Math.max(0, Math.min(100, rawPercent));
    budgetPercentLabel = `${rawPercent}%`;
    budgetSummaryText = `${formatCompactINR(budgetSpent)} / ${formatCompactINR(budgetLimit)}`;
    budgetProgressLabelText = `${formatPreciseINR(budgetSpent)} of ${formatPreciseINR(budgetLimit)}`;

    if (budgetSpent > budgetLimit) {
      budgetStatus = 'over';
      const overAmt = budgetSpent - budgetLimit;
      budgetPrimaryValueText = `${formatPreciseINR(overAmt)} over`;
      budgetRemainingCompactText = `${formatCompactINR(overAmt)} over`;
    } else {
      budgetStatus = ratio >= 0.8 ? 'warning' : 'normal';
      const remAmt = Math.max(0, budgetLimit - budgetSpent);
      budgetPrimaryValueText = `${formatPreciseINR(remAmt)} left`;
      budgetRemainingCompactText = `${formatCompactINR(remAmt)} left`;
    }
  }

  // 6. Unlogged Calibration Gap summary across accounts
  let unloggedGapPaise = 0;
  let unloggedAccountsCount = 0;
  for (const acc of accounts) {
    const status = getAccountCalibrationStatus(acc);
    if (status.hasUnloggedGap) {
      unloggedGapPaise += toPaise(status.unloggedAmount);
      unloggedAccountsCount += 1;
    }
  }
  const unloggedGapTotal = fromPaise(unloggedGapPaise);
  const hasUnloggedGap = unloggedGapTotal > 0;
  const unloggedGapLabel = hasUnloggedGap
    ? `₹${unloggedGapTotal.toLocaleString('en-IN', { maximumFractionDigits: 2 })} to log`
    : '';

  const liquidCount = liquidAccounts.length;
  const liquidSubtitleText = hasUnloggedGap
    ? unloggedGapLabel
    : `${liquidCount} active source${liquidCount === 1 ? '' : 's'}`;

  const netWorthTrendBadgeText =
    netWorthDeltaText || `${monthLabel}`;

  const monthSpendSubtitleText = `${monthShort} • Excl. card bills`;

  return {
    version: 1,
    isSignedIn: true,
    activeMonth,
    monthLabel,
    monthShort,
    accentHex,

    netWorthText: formatExactINR(fullNetWorth),
    netWorthCompactText: formatCompactINR(fullNetWorth),
    netWorthDeltaText,
    netWorthDeltaDir,
    availCreditText:
      totalCreditLimit > 0
        ? `Avail. Credit: ${formatExactINR(totalAvailCredit)} of ${formatExactINR(totalCreditLimit)}`
        : '',
    hasAvailCredit: totalCreditLimit > 0,

    liquidText: formatExactINR(liquidTotal),
    liquidCompactText: formatCompactINR(liquidTotal),
    lentText: totalLent > 0 ? formatExactINR(totalLent, '+') : '₹0',
    hasLent: totalLent > 0,
    borrowedText: totalBorrowed > 0 ? formatExactINR(-totalBorrowed) : '₹0',
    hasBorrowed: totalBorrowed > 0,
    cardDuesText,
    hasCardDues,
    primaryCardId: creditAccounts[0]?.id || '',

    liquidAccountsCount: liquidCount,
    liquidSubtitleText,
    netWorthTrendBadgeText,
    monthSpendText: formatPreciseINR(budgetSpent),
    monthSpendCompactText: formatCompactINR(budgetSpent),
    monthSpendSubtitleText,
    spendTopCategories,
    spendChartSlices,
    hasBudget,
    budgetPct,
    budgetStatus,
    budgetPercentLabel,
    budgetPrimaryValueText,
    budgetProgressLabelText,
    budgetRemainingCompactText,
    budgetSummaryText,

    hasUnloggedGap,
    unloggedGapText: unloggedGapLabel,
    unloggedAccountsCount,

    updatedAt: Date.now(),
  };
};
