// app/src/utils/financeMath.ts
// Shared pure financial calculations (Net Worth, Historical Balances, Credit Card Cycle Dues, Month Lock)
// Zero React Native dependencies — imported by both Expo Mobile (`app/`) and Web (`web/`).
import type {
  Account,
  Borrow,
  BudgetSummary,
  Loan,
  LoanPayment,
  MonthlySnapshot,
  Transaction,
  TransactionType,
} from '../types/database';
import { calculateOutstanding, toPaise, fromPaise } from './loans';

export interface AccountCalibrationStatus {
  isCalibratedActive: boolean;
  ledgerBalance: number;
  calibratedBalance: number | null;
  effectiveBalance: number;
  signedDiff: number;
  unloggedAmount: number;
  hasUnloggedGap: boolean;
  neededDirection: 'outflow' | 'inflow' | null;
  neededLabel: string;
  recommendedTxType: 'expense' | 'income';
}

/**
 * Returns the latest user-calibrated balance when an active calibration exists,
 * otherwise falls back to the transaction-backed ledger balance (`current_balance`).
 */
export const getEffectiveAccountBalance = (acc: Account): number => {
  if (
    acc.calibrated_balance !== undefined &&
    acc.calibrated_balance !== null &&
    !isNaN(Number(acc.calibrated_balance))
  ) {
    return Number(acc.calibrated_balance);
  }
  return Number(acc.current_balance || 0);
};

/**
 * Computes paise-exact calibration status and remaining unlogged transaction gap.
 * Positive `signedDiff` (calibrated > ledger) means inflows need logging;
 * negative `signedDiff` (calibrated < ledger) means outflows/spend need logging.
 */
export const getAccountCalibrationStatus = (acc: Account): AccountCalibrationStatus => {
  const ledgerBalance = Number(acc.current_balance || 0);
  const hasValidCalibrated =
    acc.calibrated_balance !== undefined &&
    acc.calibrated_balance !== null &&
    !isNaN(Number(acc.calibrated_balance));
  const calibratedBalance = hasValidCalibrated ? Number(acc.calibrated_balance) : null;
  const effectiveBalance = hasValidCalibrated ? (calibratedBalance as number) : ledgerBalance;

  const diffPaise = hasValidCalibrated
    ? toPaise(calibratedBalance as number) - toPaise(ledgerBalance)
    : 0;
  const signedDiff = fromPaise(diffPaise);
  const unloggedAmount = Math.abs(signedDiff);
  const hasUnloggedGap = hasValidCalibrated && diffPaise !== 0;

  let neededDirection: 'outflow' | 'inflow' | null = null;
  if (hasUnloggedGap) {
    neededDirection = diffPaise < 0 ? 'outflow' : 'inflow';
  }

  let neededLabel = '';
  if (neededDirection === 'outflow') {
    neededLabel = acc.type === 'credit_card' ? 'Card Spend / Expense' : 'Expense / Outflow';
  } else if (neededDirection === 'inflow') {
    neededLabel = acc.type === 'credit_card' ? 'Payment / Refund' : 'Income / Inflow';
  }

  return {
    isCalibratedActive: hasValidCalibrated,
    ledgerBalance,
    calibratedBalance,
    effectiveBalance,
    signedDiff,
    unloggedAmount,
    hasUnloggedGap,
    neededDirection,
    neededLabel,
    recommendedTxType: neededDirection === 'inflow' ? 'income' : 'expense',
  };
};

/**
 * Projects the remaining unlogged calibration gap after applying a prospective transaction.
 */
export const projectCalibrationRemainingAfterTx = (params: {
  status: AccountCalibrationStatus;
  txType: TransactionType;
  amount: number;
  isPaidByFriend?: boolean;
}): {
  projectedSignedDiff: number;
  projectedRemaining: number;
  projectedDirection: 'outflow' | 'inflow' | null;
  willCloseGap: boolean;
} => {
  const { status, txType, amount, isPaidByFriend } = params;
  if (!status.hasUnloggedGap || status.calibratedBalance === null || isPaidByFriend || isNaN(amount) || amount <= 0) {
    return {
      projectedSignedDiff: status.signedDiff,
      projectedRemaining: status.unloggedAmount,
      projectedDirection: status.neededDirection,
      willCloseGap: false,
    };
  }

  let delta = 0;
  if (txType === 'income' || txType === 'borrow_taken' || txType === 'loan_repayment_received') {
    delta = amount;
  } else if (txType === 'expense' || txType === 'borrow_given' || txType === 'loan_repayment_sent') {
    delta = -amount;
  }

  const nextLedgerPaise = toPaise(status.ledgerBalance) + toPaise(delta);
  const nextDiffPaise = toPaise(status.calibratedBalance) - nextLedgerPaise;
  const projectedSignedDiff = fromPaise(nextDiffPaise);
  return {
    projectedSignedDiff,
    projectedRemaining: Math.abs(projectedSignedDiff),
    projectedDirection: nextDiffPaise === 0 ? null : nextDiffPaise < 0 ? 'outflow' : 'inflow',
    willCloseGap: nextDiffPaise === 0,
  };
};

export const getCurrentMonthString = (): string => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
};

export const formatMonthLabel = (
  monthStr: string,
  monthFormat: 'long' | 'short' = 'long'
): string => {
  try {
    const [yearStr, mStr] = monthStr.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(mStr, 10);
    if (!year || !month) return monthStr;
    const date = new Date(year, month - 1, 1);
    return date.toLocaleDateString('en-US', { month: monthFormat, year: 'numeric' });
  } catch {
    return monthStr;
  }
};

export const parseBorrowDetails = (
  borrow: Borrow,
  transactions?: Transaction[]
): {
  type: 'lent' | 'borrowed';
  displayName: string;
} => {
  if (borrow.type) {
    return {
      type: borrow.type,
      displayName: borrow.person_name.replace(/^\[(BORROWED|LENT)\]\s*/i, '').trim(),
    };
  }
  if (borrow.person_name?.startsWith('[BORROWED]')) {
    return {
      type: 'borrowed',
      displayName: borrow.person_name.replace(/^\[BORROWED\]\s*/i, '').trim(),
    };
  }
  if (borrow.person_name?.startsWith('[LENT]')) {
    return {
      type: 'lent',
      displayName: borrow.person_name.replace(/^\[LENT\]\s*/i, '').trim(),
    };
  }
  if (borrow.linked_transaction_id && transactions) {
    const linkedTx = transactions.find((t) => t.id === borrow.linked_transaction_id);
    if (linkedTx) {
      return {
        type: linkedTx.type === 'borrow_taken' ? 'borrowed' : 'lent',
        displayName: borrow.person_name,
      };
    }
  }
  return {
    type: 'lent',
    displayName: borrow.person_name || 'Borrow',
  };
};

export interface SpendingExclusionFilter {
  excludedCategories?: string[] | null;
  excludedTxIds?: string[] | null;
}

export interface NetWorthFilterOptions {
  excludedAccountIds?: string[] | null;
  excludeLent?: boolean | null;
  excludeBorrowed?: boolean | null;
}

export const isNetWorthFilterActive = (filter?: NetWorthFilterOptions | null): boolean => {
  if (!filter) return false;
  return (
    Boolean(filter.excludedAccountIds && filter.excludedAccountIds.length > 0) ||
    Boolean(filter.excludeLent) ||
    Boolean(filter.excludeBorrowed)
  );
};

export const filterAccountsForNetWorth = <T extends { id: string }>(
  accounts: T[],
  filter?: NetWorthFilterOptions | null
): T[] => {
  const excludedIds = filter?.excludedAccountIds;
  if (!excludedIds || excludedIds.length === 0) return accounts;
  const excludedSet = new Set(excludedIds);
  return accounts.filter((a) => !excludedSet.has(a.id));
};

export const calculateNetWorth = (
  accounts: Account[],
  _borrows: Borrow[] = [],
  _transactions?: Transaction[],
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = [],
  netWorthFilter?: NetWorthFilterOptions | null
): number => {
  const includedAccounts = filterAccountsForNetWorth(accounts, netWorthFilter);

  const liquidTotal = includedAccounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + getEffectiveAccountBalance(a), 0);

  let lentPaise = 0;
  let borrowedPaise = 0;
  for (const loan of loans) {
    if (loan.type === 'lent' && netWorthFilter?.excludeLent) continue;
    if (loan.type === 'borrowed' && netWorthFilter?.excludeBorrowed) continue;
    const out = calculateOutstanding(loan, loanPayments);
    const outPaise = toPaise(out);
    if (loan.type === 'lent') lentPaise += outPaise;
    else borrowedPaise += outPaise;
  }

  const totalCreditDebt = includedAccounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, getEffectiveAccountBalance(a))), 0);

  return liquidTotal + fromPaise(lentPaise) - fromPaise(borrowedPaise) - totalCreditDebt;
};

export interface CreditCardCycleDues {
  totalDues: number;
  billedDues: number;
  unbilledDues: number;
  isSplitActive: boolean;
  billingCycleDay: number | null;
  paymentDueDay: number | null;
  statementDateStr: string | null;
  paymentDueDateStr: string | null;
  daysUntilDue: number | null;
  isOverdue: boolean;
}

export const getCreditCardCycleDates = (
  bDay: number,
  pDay: number | null | undefined,
  refDateStr?: string
) => {
  let now: Date;
  if (refDateStr && /^\d{4}-\d{2}-\d{2}$/.test(refDateStr)) {
    const [y, m, d] = refDateStr.split('-').map(Number);
    now = new Date(y, m - 1, d);
  } else if (refDateStr) {
    now = new Date(refDateStr);
  } else {
    now = new Date();
  }

  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const currentDay = now.getDate();
  const nowZero = new Date(currentYear, currentMonth, currentDay);

  const getClampedDate = (year: number, month: number, day: number) => {
    const maxDays = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(day, maxDays));
  };

  const formatDateIso = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const hasValidDueDay = pDay != null && !isNaN(Number(pDay)) && Number(pDay) >= 1 && Number(pDay) <= 31;
  const dueDayNum = hasValidDueDay ? Number(pDay) : null;

  let statementDate: Date;
  let paymentDueDate: Date;

  if (currentDay >= bDay) {
    statementDate = getClampedDate(currentYear, currentMonth, bDay);
    if (dueDayNum !== null) {
      const dueMonth = dueDayNum <= bDay ? currentMonth + 1 : currentMonth;
      paymentDueDate = getClampedDate(currentYear, dueMonth, dueDayNum);
    } else {
      paymentDueDate = new Date(statementDate.getFullYear(), statementDate.getMonth(), statementDate.getDate() + 20);
    }
  } else {
    statementDate = getClampedDate(currentYear, currentMonth - 1, bDay);
    if (dueDayNum !== null) {
      const dueMonth = dueDayNum <= bDay ? currentMonth : currentMonth - 1;
      paymentDueDate = getClampedDate(currentYear, dueMonth, dueDayNum);
    } else {
      paymentDueDate = new Date(statementDate.getFullYear(), statementDate.getMonth(), statementDate.getDate() + 20);
    }
  }

  const statementDateStr = formatDateIso(statementDate);
  const paymentDueDateStr = formatDateIso(paymentDueDate);
  const statementZero = new Date(statementDate.getFullYear(), statementDate.getMonth(), statementDate.getDate());
  const dueZero = new Date(paymentDueDate.getFullYear(), paymentDueDate.getMonth(), paymentDueDate.getDate());

  return {
    nowZero,
    statementDateStr,
    paymentDueDateStr,
    statementZero,
    dueZero,
  };
};

export const calculateCreditCardCycleDues = (
  card: Account,
  transactions: Transaction[],
  refDateStr?: string,
  fallbackMeta?: {
    billing_cycle_day?: number | null;
    payment_due_day?: number | null;
    current_statement_billed_due?: number | null;
    current_statement_date?: string | null;
  }
): CreditCardCycleDues => {
  const rawBDay = card.billing_cycle_day ?? fallbackMeta?.billing_cycle_day;
  const rawPDay = card.payment_due_day ?? fallbackMeta?.payment_due_day;
  const bDay = rawBDay != null && !isNaN(Number(rawBDay)) ? Number(rawBDay) : null;
  const pDay = rawPDay != null && !isNaN(Number(rawPDay)) ? Number(rawPDay) : null;

  const currentMonthFirstDay = `${getCurrentMonthString()}-01`;
  const isPastMonthSnapshot = Boolean(refDateStr && refDateStr < currentMonthFirstDay);
  const effectiveBal = isPastMonthSnapshot
    ? Number(card.current_balance || 0)
    : getEffectiveAccountBalance(card);
  const totalDues = Math.abs(Math.min(0, effectiveBal));

  if (isPastMonthSnapshot || !bDay || bDay < 1 || bDay > 31 || totalDues <= 0) {
    return {
      totalDues,
      billedDues: totalDues,
      unbilledDues: 0,
      isSplitActive: false,
      billingCycleDay: bDay || null,
      paymentDueDay: pDay || null,
      statementDateStr: null,
      paymentDueDateStr: null,
      daysUntilDue: null,
      isOverdue: false,
    };
  }

  const { nowZero, statementDateStr, paymentDueDateStr, statementZero, dueZero } =
    getCreditCardCycleDates(bDay, pDay, refDateStr);

  const isInCycleWindow = nowZero.getTime() >= statementZero.getTime() && nowZero.getTime() <= dueZero.getTime();
  const isPastDueDate = nowZero.getTime() > dueZero.getTime();
  const diffMs = dueZero.getTime() - nowZero.getTime();
  const daysUntilDue = Math.round(diffMs / (1000 * 60 * 60 * 24));

  const cardTx = transactions.filter((t) => t.account_id === card.id);
  let unbilledNetSpend = 0;

  const normalizeIso = (raw: string): string => {
    if (!raw) return '';
    const str = raw.trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    if (/^\d{4}\/\d{2}\/\d{2}$/.test(str)) return str.replace(/\//g, '-');
    if (/^\d{2}-\d{2}-\d{4}$/.test(str)) {
      const [d, m, y] = str.split('-');
      return `${y}-${m}-${d}`;
    }
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
      const [d, m, y] = str.split('/');
      return `${y}-${m}-${d}`;
    }
    return str;
  };

  cardTx.forEach((tx) => {
    const txDate = normalizeIso(tx.date || tx.created_at || '');
    const amt = Number(tx.amount || 0);
    if (txDate >= statementDateStr) {
      if (tx.type === 'expense' || tx.type === 'borrow_given' || tx.type === 'loan_repayment_sent') {
        unbilledNetSpend += amt;
      } else if (
        (tx.type === 'income' || tx.type === 'loan_repayment_received') &&
        !isInternalTransferTx(tx)
      ) {
        unbilledNetSpend -= amt;
      }
    }
  });
  unbilledNetSpend = Math.max(0, unbilledNetSpend);

  let billedDues: number;
  let unbilledDues: number;

  const rawBilledSnap =
    card.current_statement_billed_due !== undefined && card.current_statement_billed_due !== null
      ? card.current_statement_billed_due
      : fallbackMeta?.current_statement_billed_due;
  const snapCycleDate = card.current_statement_date ?? fallbackMeta?.current_statement_date;

  if (
    rawBilledSnap !== undefined &&
    rawBilledSnap !== null &&
    !isNaN(Number(rawBilledSnap)) &&
    snapCycleDate === statementDateStr
  ) {
    billedDues = Math.min(totalDues, Math.max(0, Number(rawBilledSnap)));
    unbilledDues = Math.max(0, totalDues - billedDues);
  } else {
    billedDues = Math.max(0, totalDues - unbilledNetSpend);
    unbilledDues = Math.max(0, totalDues - billedDues);
  }

  const isSplitActive = isInCycleWindow && billedDues > 0 && totalDues > 0;
  const isOverdue = isPastDueDate && billedDues > 0;

  return {
    totalDues,
    billedDues,
    unbilledDues,
    isSplitActive,
    billingCycleDay: bDay,
    paymentDueDay: pDay || null,
    statementDateStr,
    paymentDueDateStr,
    daysUntilDue,
    isOverdue,
  };
};

export const calculateAggregateCreditCycleDues = (
  creditAccounts: Account[],
  transactions: Transaction[],
  refDateStr?: string
) => {
  let totalDues = 0;
  let billedDues = 0;
  let unbilledDues = 0;
  let nearestDueDays: number | null = null;
  let hasBilledDues = false;
  let hasActiveSplit = false;
  let hasOverdue = false;

  creditAccounts.forEach((acc) => {
    const dues = calculateCreditCardCycleDues(acc, transactions, refDateStr);
    totalDues += dues.totalDues;
    billedDues += dues.billedDues;
    unbilledDues += dues.unbilledDues;
    if (dues.isSplitActive) hasActiveSplit = true;
    if (dues.isOverdue) hasOverdue = true;
    if (dues.billedDues > 0 && dues.daysUntilDue !== null) {
      hasBilledDues = true;
      if (nearestDueDays === null || dues.daysUntilDue < nearestDueDays) {
        nearestDueDays = dues.daysUntilDue;
      }
    }
  });

  return {
    totalDues,
    billedDues,
    unbilledDues,
    nearestDueDays,
    hasBilledDues,
    isSplitActive: hasActiveSplit,
    isOverdue: hasOverdue,
  };
};

export const getHistoricalAccountBalances = (
  accounts: Account[],
  transactions: Transaction[],
  month: string
): Account[] => {
  const currentMonth = getCurrentMonthString();
  if (month > currentMonth) {
    return accounts.map((acc) => ({
      ...acc,
      current_balance: 0,
      calibrated_balance: null,
      calibrated_at: null,
    }));
  }
  if (month === currentMonth) {
    return accounts;
  }

  const [yearStr, monthStr] = month.split('-');
  const y = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10);
  const lastDay = new Date(y, m, 0).getDate();
  const lastDateStr = `${month}-${String(lastDay).padStart(2, '0')}`;

  const futureTransactions = transactions.filter((t) => {
    const txDate = (t.date || t.created_at || '').slice(0, 10);
    return txDate > lastDateStr;
  });

  const deltasByAccount: Record<string, number> = {};
  futureTransactions.forEach((tx) => {
    if (!tx.account_id) return;
    let delta = 0;
    if (
      tx.type === 'income' ||
      tx.type === 'borrow_taken' ||
      (tx.type as string) === 'loan_repayment_received'
    ) {
      delta = Number(tx.amount || 0);
    } else if (
      tx.type === 'expense' ||
      tx.type === 'borrow_given' ||
      (tx.type as string) === 'loan_repayment_sent'
    ) {
      delta = -Number(tx.amount || 0);
    }
    deltasByAccount[tx.account_id] = (deltasByAccount[tx.account_id] || 0) + delta;
  });

  return accounts.map((acc) => {
    if (acc.created_at && acc.created_at.slice(0, 7) > month) {
      return {
        ...acc,
        current_balance: 0,
        calibrated_balance: null,
        calibrated_at: null,
      };
    }
    const futureDelta = deltasByAccount[acc.id] || 0;
    const closingBalance = Number(acc.current_balance || 0) - futureDelta;
    return {
      ...acc,
      current_balance: closingBalance,
      calibrated_balance: null,
      calibrated_at: null,
    };
  });
};

export const getHistoricalBorrows = (
  _borrows: Borrow[],
  _transactions: Transaction[],
  month: string,
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = []
): Borrow[] => {
  const currentMonth = getCurrentMonthString();
  if (month > currentMonth) {
    return [];
  }

  if (loans && loans.length > 0) {
    const [yearStr, monthStr] = month.split('-');
    const y = parseInt(yearStr, 10);
    const m = parseInt(monthStr, 10);
    const lastDay = new Date(y, m, 0).getDate();
    const lastDateStr = `${month}-${String(lastDay).padStart(2, '0')}`;

    const paymentsList = loanPayments || [];
    const result: Borrow[] = [];

    for (const loan of loans) {
      const loanDate = (loan.date || loan.created_at || '').slice(0, 10);
      if (!loanDate || loanDate > lastDateStr) {
        continue;
      }

      const paymentsUpToMonthEnd = paymentsList.filter((p) => {
        if (p.loan_id !== loan.id) return false;
        const pDate = (p.date || p.created_at || '').slice(0, 10);
        return pDate <= lastDateStr;
      });

      const principalPaise = toPaise(loan.principal);
      const paidPaise = paymentsUpToMonthEnd.reduce((sum, p) => sum + toPaise(p.amount), 0);
      const remainingPaise = Math.max(0, principalPaise - paidPaise);

      if (remainingPaise > 0) {
        result.push({
          id: loan.id,
          user_id: loan.user_id,
          person_name: loan.person_name,
          amount: fromPaise(remainingPaise),
          type: loan.type,
          status: 'pending',
          date: loan.date,
          linked_transaction_id: loan.linked_transaction_id,
          created_at: loan.created_at,
          updated_at: loan.updated_at,
        });
      }
    }

    return result;
  }

  return [];
};

export const calculateHistoricalNetWorth = (
  accounts: Account[],
  _borrows?: Borrow[],
  transactions: Transaction[] = [],
  month: string = getCurrentMonthString(),
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = [],
  netWorthFilter?: NetWorthFilterOptions | null
): number => {
  const currentMonth = getCurrentMonthString();
  if (month > currentMonth) {
    return 0;
  }
  if (month === currentMonth) {
    return calculateNetWorth(accounts, [], transactions, loans, loanPayments, netWorthFilter);
  }

  const historicalAccounts = filterAccountsForNetWorth(
    getHistoricalAccountBalances(accounts, transactions, month),
    netWorthFilter
  );
  const activeLoans = getHistoricalBorrows([], transactions, month, loans, loanPayments);

  const liquidTotal = historicalAccounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);

  let lentPaise = 0;
  let borrowedPaise = 0;
  activeLoans.forEach((l) => {
    if (l.type === 'borrowed') {
      if (netWorthFilter?.excludeBorrowed) return;
      borrowedPaise += toPaise(Number(l.amount || 0));
    } else {
      if (netWorthFilter?.excludeLent) return;
      lentPaise += toPaise(Number(l.amount || 0));
    }
  });

  const totalCreditDebt = historicalAccounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

  return liquidTotal + fromPaise(lentPaise) - fromPaise(borrowedPaise) - totalCreditDebt;
};

export const calculateSnapshotNetWorth = (
  snapshot: MonthlySnapshot,
  netWorthFilter?: NetWorthFilterOptions | null
): number => {
  if (!isNetWorthFilterActive(netWorthFilter)) {
    return Number(snapshot.net_worth || 0);
  }
  const excludedSet = new Set(netWorthFilter?.excludedAccountIds || []);
  const includedAccounts = (snapshot.accounts_snapshot || []).filter((a) => !excludedSet.has(a.id));

  const liquidTotal = includedAccounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);

  const totalCreditDebt = includedAccounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

  let lentPaise = 0;
  let borrowedPaise = 0;
  for (const loan of snapshot.loans_snapshot || []) {
    if (loan.type === 'borrowed') {
      if (netWorthFilter?.excludeBorrowed) continue;
      borrowedPaise += toPaise(Number(loan.amount || 0));
    } else {
      if (netWorthFilter?.excludeLent) continue;
      lentPaise += toPaise(Number(loan.amount || 0));
    }
  }

  return liquidTotal + fromPaise(lentPaise) - fromPaise(borrowedPaise) - totalCreditDebt;
};

export const CREDIT_CARD_PAYMENT_CATEGORY = 'Credit Card Payment';
export const SELF_TRANSFER_CATEGORY = 'Self Transfer';

export const isCreditCardPaymentTx = (
  tx: Pick<Transaction, 'category'> | null | undefined
): boolean => (tx?.category || '').trim().toLowerCase() === 'credit card payment';

export const isSelfTransferTx = (
  tx: Pick<Transaction, 'category'> | null | undefined
): boolean => (tx?.category || '').trim().toLowerCase() === 'self transfer';

export const isInternalTransferTx = (
  tx: Pick<Transaction, 'category'> | null | undefined
): boolean => isCreditCardPaymentTx(tx) || isSelfTransferTx(tx);

export const isReservedTransferCategory = (category?: string | null): boolean => {
  const lower = (category || '').trim().toLowerCase();
  return lower === 'credit card payment' || lower === 'self transfer';
};

export const DEFAULT_INCOME_CATEGORIES_LIST: string[] = [
  'Pocket Money',
  'Salary',
  'Freelance',
  'Investments',
  'Gift',
  'Refund',
  'Cashback',
  'Reward Redemption',
  'Other',
];

/**
 * Merges user-saved customizable income categories with defaults while
 * excluding non-income transfer/placeholder entries like Credit Card Payment.
 */
export const mergeIncomeCategoriesWithDefaults = (
  savedCategories?: string[] | null,
  deletedCategories?: string[] | null
): string[] => {
  const seen = new Set<string>();
  const merged: string[] = [];
  const deletedSet = new Set<string>(
    (deletedCategories || []).map((c) => (c || '').trim().toLowerCase())
  );

  const addCat = (c?: string | null) => {
    if (!c) return;
    const clean = c.trim();
    const lower = clean.toLowerCase();
    if (
      !clean ||
      lower === 'credit card payment' ||
      lower === 'self transfer' ||
      lower === 'overall budget' ||
      lower === 'uncategorized'
    ) {
      return;
    }
    if (deletedSet.has(lower)) return;
    if (!seen.has(lower)) {
      seen.add(lower);
      merged.push(clean);
    }
  };

  const hasUserSaved = Array.isArray(savedCategories) && savedCategories.length > 0;
  if (hasUserSaved) {
    savedCategories.forEach(addCat);
  }
  if (!hasUserSaved || merged.length === 0) {
    DEFAULT_INCOME_CATEGORIES_LIST.forEach(addCat);
  }

  if (!seen.has('other') && !seen.has('others')) {
    seen.add('other');
    merged.push('Other');
  }
  return merged;
};

export interface CreditCardPaymentPair {
  bankTx: Transaction;
  cardTx: Transaction;
}

export interface InternalTransferPair {
  fromTx: Transaction;
  toTx: Transaction;
  kind: 'cc_payment' | 'self_transfer';
}

export interface CollapsedTransactionEntry {
  transaction: Transaction;
  pairedTransaction?: Transaction;
}

const AUTO_CC_NOTE_RE = /^(?:Bill payment (?:to|from) .+|CC Bill Payment|Payment received)$/i;
const AUTO_SELF_TRANSFER_NOTE_RE = /^(?:Transfer (?:to|from) .+|Self Transfer|Transfer received)$/i;

export const isAutoGeneratedCardBillNote = (note?: string | null): boolean => {
  const clean = (note || '').trim();
  if (!clean) return true;
  return AUTO_CC_NOTE_RE.test(clean);
};

export const isAutoGeneratedTransferNote = (note?: string | null): boolean => {
  const clean = (note || '').trim();
  if (!clean) return true;
  return AUTO_CC_NOTE_RE.test(clean) || AUTO_SELF_TRANSFER_NOTE_RE.test(clean);
};

/**
 * Deterministically pairs outgoing 'expense' legs with their matching incoming 'income' legs
 * for both Credit Card Payments ('Credit Card Payment') and Self Transfers ('Self Transfer').
 * Credit Card Payments only pair with Credit Card Payments, and Self Transfers only pair with Self Transfers.
 */
export const buildInternalTransferPairIndex = (
  transactions: Transaction[],
  accounts: Account[] = []
): {
  partnerByTxId: Map<string, Transaction>;
  pairs: InternalTransferPair[];
} => {
  const accountById = new Map<string, Account>();
  accounts.forEach((a) => accountById.set(a.id, a));

  const ccExpenseLegs: Transaction[] = [];
  const ccIncomeLegs: Transaction[] = [];
  const selfExpenseLegs: Transaction[] = [];
  const selfIncomeLegs: Transaction[] = [];

  for (const tx of transactions) {
    if (isCreditCardPaymentTx(tx)) {
      if (tx.type === 'expense') ccExpenseLegs.push(tx);
      else if (tx.type === 'income') ccIncomeLegs.push(tx);
    } else if (isSelfTransferTx(tx)) {
      if (tx.type === 'expense') selfExpenseLegs.push(tx);
      else if (tx.type === 'income') selfIncomeLegs.push(tx);
    }
  }

  const MAX_PAIR_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
  const partnerByTxId = new Map<string, Transaction>();
  const pairs: InternalTransferPair[] = [];

  const pairBucket = (
    expenseLegs: Transaction[],
    incomeLegs: Transaction[],
    kind: 'cc_payment' | 'self_transfer'
  ) => {
    type Candidate = {
      fromIdx: number;
      toIdx: number;
      score: number;
      timeDiffMs: number;
    };
    const candidates: Candidate[] = [];

    for (let i = 0; i < expenseLegs.length; i++) {
      const exp = expenseLegs[i];
      const expDate = (exp.date || '').slice(0, 10);
      const expPaise = toPaise(Number(exp.amount || 0));
      if (!expDate || expPaise <= 0) continue;

      const expAcc = exp.account_id ? accountById.get(exp.account_id) : undefined;
      const expTime = exp.created_at ? new Date(exp.created_at).getTime() : NaN;

      for (let j = 0; j < incomeLegs.length; j++) {
        const inc = incomeLegs[j];
        const incDate = (inc.date || '').slice(0, 10);
        if (expDate !== incDate) continue;
        if (toPaise(Number(inc.amount || 0)) !== expPaise) continue;
        if (exp.account_id && inc.account_id && exp.account_id === inc.account_id) continue;

        const incAcc = inc.account_id ? accountById.get(inc.account_id) : undefined;
        if (kind === 'cc_payment') {
          if (expAcc && expAcc.type === 'credit_card') continue;
          if (incAcc && incAcc.type !== 'credit_card') continue;
        }

        const incTime = inc.created_at ? new Date(inc.created_at).getTime() : NaN;
        const timeDiffMs =
          !isNaN(expTime) && !isNaN(incTime) ? Math.abs(expTime - incTime) : 0;

        const expNote = (exp.note || '').trim().toLowerCase();
        const incNote = (inc.note || '').trim().toLowerCase();
        const expAccName = (expAcc?.name || '').trim().toLowerCase();
        const incAccName = (incAcc?.name || '').trim().toLowerCase();

        const mentionsTarget = Boolean(incAccName && expNote.includes(incAccName));
        const mentionsSource = Boolean(expAccName && incNote.includes(expAccName));
        const sameCustomNote =
          Boolean(expNote) &&
          expNote === incNote &&
          !isAutoGeneratedTransferNote(expNote);
        const sameExplicitTxTime = Boolean(
          exp.transaction_time &&
            inc.transaction_time &&
            exp.transaction_time === inc.transaction_time
        );

        if (
          timeDiffMs > MAX_PAIR_WINDOW_MS &&
          !(mentionsTarget && mentionsSource) &&
          !sameCustomNote
        ) {
          continue;
        }

        let score = 0;
        if (kind === 'cc_payment') {
          if (incAcc?.type === 'credit_card') score += 20;
          if (expAcc && expAcc.type !== 'credit_card') score += 20;
        } else {
          if (expAcc && incAcc) score += 20;
        }
        if (mentionsTarget) score += 30;
        if (mentionsSource) score += 30;
        if (sameCustomNote) score += 25;
        if (sameExplicitTxTime) score += 15;
        // Prefer closer creation timestamps
        score -= Math.min(19, Math.floor(timeDiffMs / 1000));

        candidates.push({ fromIdx: i, toIdx: j, score, timeDiffMs });
      }
    }

    candidates.sort((a, b) => b.score - a.score || a.timeDiffMs - b.timeDiffMs);

    const usedFrom = new Set<number>();
    const usedTo = new Set<number>();

    for (const c of candidates) {
      if (usedFrom.has(c.fromIdx) || usedTo.has(c.toIdx)) continue;
      usedFrom.add(c.fromIdx);
      usedTo.add(c.toIdx);
      const fromTx = expenseLegs[c.fromIdx];
      const toTx = incomeLegs[c.toIdx];
      partnerByTxId.set(fromTx.id, toTx);
      partnerByTxId.set(toTx.id, fromTx);
      pairs.push({ fromTx, toTx, kind });
    }
  };

  pairBucket(ccExpenseLegs, ccIncomeLegs, 'cc_payment');
  pairBucket(selfExpenseLegs, selfIncomeLegs, 'self_transfer');

  return { partnerByTxId, pairs };
};

export const buildCreditCardPaymentPairIndex = (
  transactions: Transaction[],
  accounts: Account[] = []
): {
  partnerByTxId: Map<string, Transaction>;
  pairs: CreditCardPaymentPair[];
} => {
  const { partnerByTxId, pairs } = buildInternalTransferPairIndex(
    transactions.filter((t) => isCreditCardPaymentTx(t)),
    accounts
  );
  return {
    partnerByTxId,
    pairs: pairs.map((p) => ({ bankTx: p.fromTx, cardTx: p.toTx })),
  };
};

export const findPairedInternalTransfer = (
  tx: Transaction,
  transactions: Transaction[],
  accounts: Account[] = []
): Transaction | null => {
  if (!isInternalTransferTx(tx)) return null;
  const { partnerByTxId } = buildInternalTransferPairIndex(transactions, accounts);
  return partnerByTxId.get(tx.id) || null;
};

export const findPairedCreditCardPayment = (
  tx: Transaction,
  transactions: Transaction[],
  accounts: Account[] = []
): Transaction | null => {
  if (!isCreditCardPaymentTx(tx)) return null;
  return findPairedInternalTransfer(tx, transactions, accounts);
};

/**
 * Collapses paired internal transfer rows ('Credit Card Payment' and 'Self Transfer') into single
 * entries for unified feeds. Always emits the outgoing leg as `transaction` with `pairedTransaction`
 * set to the incoming destination leg.
 */
export const collapseInternalTransferPairs = (
  transactions: Transaction[],
  accounts: Account[] = []
): CollapsedTransactionEntry[] => {
  const { partnerByTxId } = buildInternalTransferPairIndex(transactions, accounts);
  const emittedPairIds = new Set<string>();
  const result: CollapsedTransactionEntry[] = [];

  for (const tx of transactions) {
    const partner = partnerByTxId.get(tx.id);
    if (!partner) {
      result.push({ transaction: tx });
      continue;
    }

    if (emittedPairIds.has(tx.id) || emittedPairIds.has(partner.id)) {
      continue;
    }

    const fromTx = tx.type === 'expense' ? tx : partner;
    const toTx = tx.type === 'expense' ? partner : tx;
    emittedPairIds.add(fromTx.id);
    emittedPairIds.add(toTx.id);
    result.push({ transaction: fromTx, pairedTransaction: toTx });
  }

  return result;
};

export const collapseCreditCardPaymentPairs = collapseInternalTransferPairs;

export const getInternalTransferDisplayInfo = (
  tx: Transaction,
  pairedTx: Transaction | undefined,
  accounts: Account[]
): {
  title: string;
  routeLabel: string | null;
  fromAccount: Account | undefined;
  toAccount: Account | undefined;
  customNote: string | null;
  isCardBill: boolean;
} => {
  const isCardBill = isCreditCardPaymentTx(tx) || isCreditCardPaymentTx(pairedTx);
  const fromTx = tx.type === 'expense' ? tx : pairedTx;
  const toTx = tx.type === 'income' ? tx : pairedTx;
  const fromAccount = fromTx?.account_id ? accounts.find((a) => a.id === fromTx.account_id) : undefined;
  const toAccount = toTx?.account_id ? accounts.find((a) => a.id === toTx.account_id) : undefined;

  const candidateNote = [fromTx?.note, toTx?.note].find(
    (n) => n && n.trim().length > 0 && !isAutoGeneratedTransferNote(n)
  );
  const customNote = candidateNote ? candidateNote.trim() : null;

  const fromName = fromAccount?.name || null;
  const toName = toAccount?.name || null;
  const routeLabel =
    fromName && toName
      ? `${fromName} → ${toName}`
      : toName
      ? `To ${toName}`
      : fromName
      ? `From ${fromName}`
      : null;

  const title =
    customNote ||
    (isCardBill
      ? toName
        ? `Card Bill • ${toName}`
        : 'Credit Card Payment'
      : fromName && toName
      ? 'Self Transfer'
      : toName
      ? `Transfer to ${toName}`
      : fromName
      ? `Transfer from ${fromName}`
      : 'Self Transfer');

  return {
    title,
    routeLabel,
    fromAccount,
    toAccount,
    customNote,
    isCardBill,
  };
};

export const getCreditCardPaymentDisplayInfo = getInternalTransferDisplayInfo;

export const isCategoryExcludedFromSpending = (
  category?: string | null,
  excludedCategories?: string[] | null
): boolean => {
  if (!category || !excludedCategories || excludedCategories.length === 0) return false;
  const clean = category.trim().toLowerCase();
  if (!clean) return false;
  return excludedCategories.some((c) => c.trim().toLowerCase() === clean);
};

export const isTxManuallyExcludedFromSpending = (
  tx: Pick<Transaction, 'id' | 'exclude_from_spending'> | null | undefined,
  excludedTxIds?: string[] | null
): boolean => {
  if (!tx) return false;
  if (tx.exclude_from_spending === true) return true;
  if (tx.id && excludedTxIds && excludedTxIds.length > 0) {
    return excludedTxIds.includes(tx.id);
  }
  return false;
};

export const isTxExcludedFromSpending = (
  tx: Pick<Transaction, 'id' | 'category' | 'exclude_from_spending'> | null | undefined,
  filter?: SpendingExclusionFilter | null
): boolean => {
  if (!tx) return false;
  if (isInternalTransferTx(tx)) return true;
  if (isTxManuallyExcludedFromSpending(tx, filter?.excludedTxIds)) return true;
  if (isCategoryExcludedFromSpending(tx.category, filter?.excludedCategories)) return true;
  return false;
};

export const computeMonthSpendingBreakdown = (params: {
  transactions: Transaction[];
  categories: string[];
  budgetSummaries?: BudgetSummary[];
  month: string;
  filter?: SpendingExclusionFilter | null;
  includeExcluded?: boolean;
}): {
  categorySpendingMap: Record<string, number>;
  excludedCategorySpendingMap: Record<string, number>;
  excludedTotal: number;
  excludedTxCount: number;
  excludedCategoryNames: string[];
  includedExpenseTotal: number;
  rawExpenseTotal: number;
} => {
  const {
    transactions,
    categories,
    budgetSummaries = [],
    month,
    filter,
    includeExcluded = false,
  } = params;

  const categorySpendingMap: Record<string, number> = {};
  const excludedCategorySpendingMap: Record<string, number> = {};
  const canonicalByLower: Record<string, string> = {};

  categories
    .filter((cat) => !isReservedTransferCategory(cat))
    .forEach((cat) => {
      const clean = cat.trim();
      if (!clean) return;
      categorySpendingMap[clean] = 0;
      canonicalByLower[clean.toLowerCase()] = clean;
    });

  const resolveKey = (rawCat: string) => {
    const clean = rawCat.trim() || 'Other';
    return canonicalByLower[clean.toLowerCase()] || clean;
  };

  const monthOperatingExpenses = transactions.filter(
    (tx) =>
      tx.type === 'expense' &&
      !isInternalTransferTx(tx) &&
      (tx.date || '').startsWith(month)
  );

  let rawExpensePaise = 0;
  let excludedPaise = 0;
  let excludedTxCount = 0;
  const excludedCategorySet = new Set<string>();
  const excludedCategoryNames: string[] = [];

  for (const tx of monthOperatingExpenses) {
    const amt = Number(tx.amount || 0);
    const amtPaise = toPaise(amt);
    if (amtPaise <= 0) continue;

    rawExpensePaise += amtPaise;
    const key = resolveKey(tx.category || 'Other');
    const excluded = isTxExcludedFromSpending(tx, filter);

    if (excluded) {
      excludedPaise += amtPaise;
      excludedTxCount += 1;
      excludedCategorySpendingMap[key] = (excludedCategorySpendingMap[key] || 0) + amt;
      const lowerKey = key.toLowerCase();
      if (!excludedCategorySet.has(lowerKey)) {
        excludedCategorySet.add(lowerKey);
        excludedCategoryNames.push(key);
      }
      if (!includeExcluded) {
        continue;
      }
    }

    categorySpendingMap[key] = (categorySpendingMap[key] || 0) + amt;
  }

  // Fallback for historical months whose transactions were outside the fetched window
  if (monthOperatingExpenses.length === 0 && budgetSummaries.length > 0) {
    budgetSummaries.forEach((bs) => {
      if (
        bs.category &&
        bs.month === month &&
        !isReservedTransferCategory(bs.category)
      ) {
        const key = resolveKey(bs.category);
        const spent = Number(bs.spent || 0);
        const isCatExcluded = isCategoryExcludedFromSpending(key, filter?.excludedCategories);
        if (isCatExcluded) {
          excludedPaise += toPaise(spent);
          excludedCategorySpendingMap[key] = spent;
          const lowerKey = key.toLowerCase();
          if (!excludedCategorySet.has(lowerKey) && spent > 0) {
            excludedCategorySet.add(lowerKey);
            excludedCategoryNames.push(key);
          }
          if (!includeExcluded) return;
        }
        categorySpendingMap[key] = spent;
      }
    });
  }

  const includedPaise = Math.max(0, rawExpensePaise - excludedPaise);

  return {
    categorySpendingMap,
    excludedCategorySpendingMap,
    excludedTotal: fromPaise(excludedPaise),
    excludedTxCount,
    excludedCategoryNames,
    includedExpenseTotal: fromPaise(includedPaise),
    rawExpenseTotal: fromPaise(rawExpensePaise),
  };
};

export const recomputeBudgetSummariesWithFilters = (
  summaries: BudgetSummary[],
  transactions: Transaction[],
  month: string,
  filter?: SpendingExclusionFilter | null
): BudgetSummary[] => {
  if (!summaries || summaries.length === 0) return summaries;
  const monthOperatingExpenses = (transactions || []).filter(
    (t) =>
      t.type === 'expense' &&
      !isInternalTransferTx(t) &&
      (t.date || '').startsWith(month)
  );
  if (monthOperatingExpenses.length === 0) return summaries;

  const overallSpent = fromPaise(
    monthOperatingExpenses
      .filter((t) => !isTxExcludedFromSpending(t, filter))
      .reduce((sum, t) => sum + toPaise(Number(t.amount || 0)), 0)
  );

  return summaries.map((bs) => {
    if (bs.month !== month) return bs;
    const limit = Number(bs.monthly_limit || 0);
    if (bs.category === null) {
      return {
        ...bs,
        spent: overallSpent,
        remaining: limit - overallSpent,
        spent_percentage: limit > 0 ? Math.round((overallSpent / limit) * 100) : 0,
      };
    }

    const catLower = bs.category.trim().toLowerCase();
    const catSpent = fromPaise(
      monthOperatingExpenses
        .filter(
          (t) =>
            (t.category || '').trim().toLowerCase() === catLower &&
            !isTxManuallyExcludedFromSpending(t, filter?.excludedTxIds)
        )
        .reduce((sum, t) => sum + toPaise(Number(t.amount || 0)), 0)
    );
    return {
      ...bs,
      spent: catSpent,
      remaining: limit - catSpent,
      spent_percentage: limit > 0 ? Math.round((catSpent / limit) * 100) : 0,
    };
  });
};

/**
 * Computes operating Income & Expense totals excluding internal transfers ('Credit Card Payment' & 'Self Transfer'),
 * and optionally excluding hidden categories / per-transaction exclusions for spending metrics.
 */
export const computeCashflowTotals = (
  transactions: Transaction[],
  filter?: SpendingExclusionFilter | null
) => {
  let totalIncome = 0;
  let totalExpense = 0;
  let totalLent = 0;
  let totalBorrowed = 0;

  for (const tx of transactions) {
    const amt = Number(tx.amount || 0);
    if (isInternalTransferTx(tx)) continue;
    if (tx.type === 'income') totalIncome += amt;
    else if (tx.type === 'expense') {
      if (!filter || !isTxExcludedFromSpending(tx, filter)) {
        totalExpense += amt;
      }
    } else if (tx.type === 'borrow_given') totalLent += amt;
    else if (tx.type === 'borrow_taken') totalBorrowed += amt;
  }

  return { totalIncome, totalExpense, totalLent, totalBorrowed };
};
