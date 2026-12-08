// app/src/utils/financeMath.ts
// Shared pure financial calculations (Net Worth, Historical Balances, Credit Card Cycle Dues, Month Lock)
// Zero React Native dependencies — imported by both Expo Mobile (`app/`) and Web (`web/`).
import type {
  Account,
  Borrow,
  Loan,
  LoanPayment,
  Transaction,
} from '../types/database';
import { calculateOutstanding, toPaise, fromPaise } from './loans';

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

export const calculateNetWorth = (
  accounts: Account[],
  _borrows: Borrow[] = [],
  _transactions?: Transaction[],
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = []
): number => {
  const liquidTotal = accounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);

  let lentPaise = 0;
  let borrowedPaise = 0;
  for (const loan of loans) {
    const out = calculateOutstanding(loan, loanPayments);
    const outPaise = toPaise(out);
    if (loan.type === 'lent') lentPaise += outPaise;
    else borrowedPaise += outPaise;
  }

  const totalCreditDebt = accounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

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
  const totalDues = Math.abs(Math.min(0, Number(card.current_balance || 0)));
  const rawBDay = card.billing_cycle_day ?? fallbackMeta?.billing_cycle_day;
  const rawPDay = card.payment_due_day ?? fallbackMeta?.payment_due_day;
  const bDay = rawBDay != null && !isNaN(Number(rawBDay)) ? Number(rawBDay) : null;
  const pDay = rawPDay != null && !isNaN(Number(rawPDay)) ? Number(rawPDay) : null;

  const currentMonthFirstDay = `${getCurrentMonthString()}-01`;
  const isPastMonthSnapshot = Boolean(refDateStr && refDateStr < currentMonthFirstDay);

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
        tx.category !== 'Credit Card Payment'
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
    return accounts.map((acc) => ({ ...acc, current_balance: 0 }));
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
      return { ...acc, current_balance: 0 };
    }
    const futureDelta = deltasByAccount[acc.id] || 0;
    const closingBalance = Number(acc.current_balance || 0) - futureDelta;
    return { ...acc, current_balance: closingBalance };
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
  loanPayments: LoanPayment[] = []
): number => {
  const currentMonth = getCurrentMonthString();
  if (month > currentMonth) {
    return 0;
  }
  if (month === currentMonth) {
    return calculateNetWorth(accounts, [], transactions, loans, loanPayments);
  }

  const historicalAccounts = getHistoricalAccountBalances(accounts, transactions, month);
  const activeLoans = getHistoricalBorrows([], transactions, month, loans, loanPayments);

  const liquidTotal = historicalAccounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);

  let lentPaise = 0;
  let borrowedPaise = 0;
  activeLoans.forEach((l) => {
    const amtPaise = toPaise(Number(l.amount || 0));
    if (l.type === 'borrowed') borrowedPaise += amtPaise;
    else lentPaise += amtPaise;
  });

  const totalCreditDebt = historicalAccounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

  return liquidTotal + fromPaise(lentPaise) - fromPaise(borrowedPaise) - totalCreditDebt;
};
