// app/src/utils/aiOverview.ts
// Shared AI Spending Overview prompt, deterministic gating, summary builder, and output sanitization.
// Zero React Native dependencies — imported by both Mobile (`app/`) and Web (`web/`).
import type { Transaction, TransactionType } from '../types/database';
import { isInternalTransferTx, isTxExcludedFromSpending, type SpendingExclusionFilter } from './financeMath';

export function normalizeSuggestedType(type?: string): TransactionType {
  if (!type) return 'expense';
  const lower = type.toLowerCase().trim();
  if (lower === 'income') return 'income';
  if (lower === 'lent' || lower === 'borrow_given') return 'borrow_given';
  if (lower === 'borrowed' || lower === 'borrow_taken') return 'borrow_taken';
  return 'expense';
}

export const SPENDING_OVERVIEW_SYSTEM_PROMPT = `You are a candid, direct personal financial health auditor for a personal finance app. You provide a realistic, grounded, and insightful evaluation of the user's financial condition (income, expenses, net worth, debts, liquid cash, and credit health) — never sugary, generic, or blindly celebratory praise.

STRICT RULES:
- CURRENCY: All transactions and amounts are in Indian Rupees (INR). ALWAYS format currency with the Indian Rupee symbol "₹" (e.g. ₹22,211, ₹2,929). NEVER use the dollar sign "$" or "USD".
- REALISTIC & BALANCED TONE:
  * Provide an honest, grounded check-up on their financial health and balance sheet.
  * If the user has high debt relative to liquid cash (debtToLiquidityRatioPercent > 50%), pending borrow obligations, negative net worth, or high credit card dues, call it out directly and pragmatically.
  * If cashflow is positive but debt overhang is high, do NOT praise the period as great without noting the debt liability pressure.
  * If financial health is genuinely solid (positive net worth, low/zero debt, healthy savings rate), acknowledge it factually without sugary hyperbole.
- FINANCIAL LOGIC & ACCURACY:
  * When totalIncome > totalExpense: Income exceeded expenses, resulting in positive net savings.
  * When totalExpense > totalIncome: Expenses exceeded income, resulting in an operating deficit.
  * Net Worth = Liquid Assets + Receivables (Lent) - Debts (Borrowed + Credit Card Dues).
  * Debt obligations include friend borrows (liabilitiesBorrowed) and credit card dues (creditCardBilledDue / creditCardTotalDebt).
  * Ensure mathematical consistency and never generate self-contradictory claims.
- GROUNDED IN DATA: Every claim must be directly derivable from the JSON provided. Never invent a number, merchant, date, or comparison that isn't explicitly present in the input.
- NO PRESCRIPTIVE ADVICE: Never recommend specific financial products, investments, stocks, loans, or insurance. You observe and evaluate financial standing and behavior only.
- If this period is marked as a historical/closed period, use past tense and frame as a finalized retrospective summary.
- If no budget is present in the data, do NOT comment on budget adherence, budget tracking, or "staying within budget".
- Do NOT output section headers, labels, bullets, numbered lists, or prefixes (do NOT write 'STATUS:', 'AUDIT:', 'SNAPSHOT:', or 'SUMMARY:').
- Write a crisp, direct 1-2 sentence financial summary (strictly 30-45 words total — never exceed 50 words) in plain language:
  1. Cashflow & Balance Sheet: Briefly state income vs spend, net worth ₹X, and any notable debt/credit card pressure.
  2. Top Spend & Takeaway: Mention the heaviest spending category and a brief, realistic bottom-line takeaway.`;

export function cleanAndCapOverviewText(rawText: string, maxWords: number = 50): string {
  const trimmed = rawText.trim().replace(/\$/g, '₹').replace(/\bUSD\b/g, 'INR');
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return trimmed;
  }

  const sentences = trimmed.match(/[^.!?]+[.!?]+/g) || [trimmed];
  let accumulated = '';
  for (const sentence of sentences) {
    const candidate = (accumulated + ' ' + sentence).trim();
    const count = candidate.split(/\s+/).filter(Boolean).length;
    if (count <= maxWords) {
      accumulated = candidate;
    } else {
      break;
    }
  }

  if (accumulated.trim().length > 0) {
    return accumulated.trim();
  }

  return words.slice(0, maxWords).join(' ') + '...';
}

export function checkAiOverviewGate(transactions: Transaction[], selectedMonth: string) {
  const monthTransactions = transactions.filter((t) => t.date && t.date.startsWith(selectedMonth));
  const distinctSet = new Set<string>();
  for (const t of monthTransactions) {
    if (t.category && t.category.trim()) {
      distinctSet.add(t.category.trim());
    }
  }
  return {
    monthTransactions,
    txCount: monthTransactions.length,
    distinctCategoriesCount: distinctSet.size,
    isGated: monthTransactions.length < 5 || distinctSet.size < 2,
  };
}

export function buildSpendingOverviewSummary(params: {
  selectedMonth: string;
  formattedMonthLabel: string;
  monthTransactions: Transaction[];
  distinctCategoriesCount: number;
  isHistorical: boolean;
  fullNetWorth: number;
  liquidTotal: number;
  totalLent: number;
  pendingLentCount: number;
  totalBorrowed: number;
  pendingBorrowedCount: number;
  totalCreditDebt: number;
  creditCardBilledDue: number;
  creditCardUnbilledDue: number;
  totalCreditLimit: number;
  totalAvailCredit: number;
  budgetLimit: number;
  budgetSpent: number;
  spendingFilter?: SpendingExclusionFilter | null;
}): Record<string, any> {
  const {
    selectedMonth,
    formattedMonthLabel,
    monthTransactions,
    distinctCategoriesCount,
    isHistorical,
    fullNetWorth,
    liquidTotal,
    totalLent,
    pendingLentCount,
    totalBorrowed,
    pendingBorrowedCount,
    totalCreditDebt,
    creditCardBilledDue,
    creditCardUnbilledDue,
    totalCreditLimit,
    totalAvailCredit,
    budgetLimit,
    budgetSpent,
    spendingFilter,
  } = params;

  let totalIncome = 0;
  let totalExpense = 0;
  const categoryMap: Record<string, number> = {};

  monthTransactions.forEach((t) => {
    if (isInternalTransferTx(t)) return;
    const amt = Number(t.amount) || 0;
    if (t.type === 'income') {
      totalIncome += amt;
    } else if (t.type === 'expense') {
      if (isTxExcludedFromSpending(t, spendingFilter)) return;
      totalExpense += amt;
      categoryMap[t.category] = (categoryMap[t.category] || 0) + amt;
    }
  });

  const topCategories = Object.entries(categoryMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([cat, amt]) => ({
      category: cat,
      amount: amt,
      percentOfTotal: totalExpense > 0 ? Math.round((amt / totalExpense) * 100) : 0,
    }));

  let daysRemainingInMonth: number | null = null;
  if (!isHistorical) {
    const today = new Date();
    const [selYear, selMonth] = selectedMonth.split('-').map(Number);
    if (selYear === today.getFullYear() && selMonth === today.getMonth() + 1) {
      const daysInMonth = new Date(selYear, selMonth, 0).getDate();
      daysRemainingInMonth = Math.max(0, daysInMonth - today.getDate());
    }
  }

  const totalDebtObligations = totalBorrowed + totalCreditDebt;
  const debtToLiquidityRatioPercent =
    liquidTotal > 0
      ? Math.round((totalDebtObligations / liquidTotal) * 100)
      : totalDebtObligations > 0
      ? 999
      : 0;

  const compactSummary: Record<string, any> = {
    month: formattedMonthLabel,
    currency: 'INR (₹)',
    currencySymbol: '₹',
    isHistorical,
    periodStatus: isHistorical
      ? `Historical closed and finalized period for ${formattedMonthLabel}`
      : `Active in-progress period for ${formattedMonthLabel}`,
    totalIncome,
    totalExpense,
    netSavings: totalIncome - totalExpense,
    transactionCount: monthTransactions.length,
    distinctCategoriesCount,
    topSpendingCategories: topCategories,
    netWorth: fullNetWorth,
    liquidCashAndBank: liquidTotal,
    receivablesLent: totalLent,
    pendingLentCount,
    liabilitiesBorrowed: totalBorrowed,
    pendingBorrowedCount,
    creditCardTotalDebt: totalCreditDebt,
    creditCardBilledDue,
    creditCardUnbilledDue,
    totalOutstandingDebts: totalDebtObligations,
    debtToLiquidityRatioPercent,
    ...(daysRemainingInMonth !== null ? { daysRemainingInMonth } : {}),
    ...(totalCreditLimit > 0
      ? {
          creditCardUtilizationPercent: Math.round((totalCreditDebt / totalCreditLimit) * 100),
          creditLimit: totalCreditLimit,
          availableCredit: totalAvailCredit,
        }
      : {}),
  };

  if (budgetLimit > 0) {
    compactSummary.budgetLimit = budgetLimit;
    compactSummary.budgetSpent = budgetSpent;
    compactSummary.budgetRemaining = budgetLimit - budgetSpent;
    compactSummary.budgetPercentUsed = Math.round((budgetSpent / budgetLimit) * 100);
  }

  return compactSummary;
}
