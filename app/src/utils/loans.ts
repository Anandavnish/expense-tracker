import type { Loan, LoanPayment, LoanStatus, Transaction, Account, Borrow } from '../types/database';
import type { PersonLedger, PersonLedgerEntry } from './personLedger';

export const normalizePersonName = (name: string): string => {
  return name
    .replace(/^\[(BORROWED|LENT)\]\s*/i, '')
    .trim();
};

const AVATAR_COLORS = [
  '#6366F1', '#EC4899', '#10B981', '#F59E0B', '#3B82F6',
  '#8B5CF6', '#14B8A6', '#F97316', '#06B6D4', '#84CC16',
];

export const getAvatarColorForName = (name: string): string => {
  const clean = normalizePersonName(name).toLowerCase();
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = clean.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % AVATAR_COLORS.length;
  return AVATAR_COLORS[index] || '#6366F1';
};

export const getPersonNameFromTransaction = (
  tx: Transaction,
  _borrows: Borrow[] = []
): string | null => {
  if (tx.friend_name && tx.friend_name.trim()) {
    return normalizePersonName(tx.friend_name);
  }

  const note = (tx.note || '').trim();
  if (!note) return null;

  const lentMatch = note.match(/^Lent to\s+([^,]+)/i);
  if (lentMatch && lentMatch[1]) return normalizePersonName(lentMatch[1]);

  const borrowMatch = note.match(/^Borrowed from\s+([^,]+)/i);
  if (borrowMatch && borrowMatch[1]) return normalizePersonName(borrowMatch[1]);

  const repayReceivedMatch = note.match(/^Repayment received from\s+([^,]+)/i);
  if (repayReceivedMatch && repayReceivedMatch[1]) return normalizePersonName(repayReceivedMatch[1]);

  const repayPaidMatch = note.match(/^Repayment paid to\s+([^,]+)/i);
  if (repayPaidMatch && repayPaidMatch[1]) return normalizePersonName(repayPaidMatch[1]);

  return null;
};

/**
 * Converts a rupee amount to integer paise to eliminate floating-point errors.
 */
export const toPaise = (amount: number): number => {
  if (!amount || isNaN(amount)) return 0;
  return Math.round(amount * 100);
};

/**
 * Converts an integer paise amount back to standard rupee number.
 */
export const fromPaise = (paise: number): number => {
  return paise / 100;
};

/**
 * Formats a Date object into a local 'YYYY-MM-DD' string.
 */
export const formatLocalDate = (d: Date = new Date()): string => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Calculates the total amount paid toward a loan in rupees using integer paise math.
 */
export const totalPaid = (loan: Loan, payments: LoanPayment[] = []): number => {
  const relevant = payments.filter((p) => !p.loan_id || p.loan_id === loan.id);
  const paidPaise = relevant.reduce((sum, p) => sum + toPaise(p.amount), 0);
  return fromPaise(paidPaise);
};

/**
 * Calculates the outstanding balance for a loan:
 * outstanding = max(0, principal - sum(payments))
 * Computed in integer paise to avoid float errors.
 */
export const outstanding = (loan: Loan, payments: LoanPayment[] = []): number => {
  const principalPaise = toPaise(loan.principal);
  const relevant = payments.filter((p) => !p.loan_id || p.loan_id === loan.id);
  const paidPaise = relevant.reduce((sum, p) => sum + toPaise(p.amount), 0);
  const outPaise = Math.max(0, principalPaise - paidPaise);
  return fromPaise(outPaise);
};

export const calculateOutstanding = outstanding;

/**
 * Determines loan status: 'settled' if outstanding is 0, else 'pending'.
 */
export const status = (loan: Loan, payments: LoanPayment[] = []): LoanStatus => {
  return outstanding(loan, payments) === 0 ? 'settled' : 'pending';
};

export const getLoanStatus = status;

/**
 * Computes overdue days from a due_date string (YYYY-MM-DD).
 * Returns 0 if due_date is missing or in the future.
 */
export const overdueDays = (
  dueDateStr: string | null | undefined,
  referenceDateStr?: string
): number => {
  if (!dueDateStr) return 0;
  const parts = dueDateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return 0;
  const [dy, dm, dd] = parts;
  const dueDate = new Date(dy, dm - 1, dd);

  let refDate: Date;
  if (referenceDateStr) {
    const refParts = referenceDateStr.split('-').map(Number);
    if (refParts.length !== 3 || refParts.some(isNaN)) {
      const now = new Date();
      refDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else {
      const [ry, rm, rd] = refParts;
      refDate = new Date(ry, rm - 1, rd);
    }
  } else {
    const now = new Date();
    refDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  const diffMs = refDate.getTime() - dueDate.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays : 0;
};

export const getOverdueDays = overdueDays;

/**
 * Checks whether a loan is currently overdue.
 */
export const isLoanOverdue = (
  loan: Loan,
  payments: LoanPayment[] = [],
  referenceDateStr?: string
): boolean => {
  if (status(loan, payments) === 'settled') return false;
  return overdueDays(loan.due_date, referenceDateStr) > 0;
};

export interface PersonLoanGroup {
  key: string;              // Trimmed lowercase person name
  personName: string;       // Canonical display name
  loans: Loan[];
  payments: LoanPayment[];
  totalPrincipal: number;
  totalPaid: number;
  totalOutstanding: number;
  lentOutstanding: number;
  borrowedOutstanding: number;
  netBalance: number;       // > 0: they owe you (lent - borrowed); < 0: you owe them
  status: LoanStatus;
  hasOverdue: boolean;
  overdueCount: number;
}

/**
 * Groups loans and payments by person (matching on trimmed lowercase name).
 * Performs all monetary aggregations in integer paise.
 */
export const groupByPerson = (
  loans: Loan[] = [],
  payments: LoanPayment[] = [],
  referenceDateStr?: string
): PersonLoanGroup[] => {
  // Map payments by loan_id for fast lookup
  const paymentsByLoan = new Map<string, LoanPayment[]>();
  payments.forEach((p) => {
    if (!p.loan_id) return;
    const existing = paymentsByLoan.get(p.loan_id) || [];
    existing.push(p);
    paymentsByLoan.set(p.loan_id, existing);
  });

  const groupMap = new Map<
    string,
    {
      personName: string;
      loans: Loan[];
      payments: LoanPayment[];
    }
  >();

  loans.forEach((loan) => {
    const rawName = loan.person_name || '';
    const trimmed = rawName.trim();
    const key = trimmed.toLowerCase();
    if (!key) return;

    if (!groupMap.has(key)) {
      groupMap.set(key, {
        personName: trimmed,
        loans: [],
        payments: [],
      });
    }

    const group = groupMap.get(key)!;
    group.loans.push(loan);

    const loanPmts = paymentsByLoan.get(loan.id) || [];
    loanPmts.forEach((p) => group.payments.push(p));
  });

  const result: PersonLoanGroup[] = [];

  groupMap.forEach((group, key) => {
    let totalPrincipalPaise = 0;
    let totalPaidPaise = 0;
    let lentOutstandingPaise = 0;
    let borrowedOutstandingPaise = 0;
    let overdueCount = 0;

    group.loans.forEach((loan) => {
      const pPaise = toPaise(loan.principal);
      totalPrincipalPaise += pPaise;

      const loanPmts = paymentsByLoan.get(loan.id) || [];
      const paidP = loanPmts.reduce((sum, p) => sum + toPaise(p.amount), 0);
      totalPaidPaise += paidP;

      const outPaise = Math.max(0, pPaise - paidP);
      if (loan.type === 'lent') {
        lentOutstandingPaise += outPaise;
      } else {
        borrowedOutstandingPaise += outPaise;
      }

      if (outPaise > 0 && overdueDays(loan.due_date, referenceDateStr) > 0) {
        overdueCount += 1;
      }
    });

    const totalOutstandingPaise = lentOutstandingPaise + borrowedOutstandingPaise;
    const netBalancePaise = lentOutstandingPaise - borrowedOutstandingPaise;

    result.push({
      key,
      personName: group.personName,
      loans: group.loans,
      payments: group.payments,
      totalPrincipal: fromPaise(totalPrincipalPaise),
      totalPaid: fromPaise(totalPaidPaise),
      totalOutstanding: fromPaise(totalOutstandingPaise),
      lentOutstanding: fromPaise(lentOutstandingPaise),
      borrowedOutstanding: fromPaise(borrowedOutstandingPaise),
      netBalance: fromPaise(netBalancePaise),
      status: totalOutstandingPaise === 0 ? 'settled' : 'pending',
      hasOverdue: overdueCount > 0,
      overdueCount,
    });
  });

  return result;
};

/**
 * Builds unified PersonLedger records directly from loans, loan_payments, transactions, and accounts.
 * Returns the exact same shape as buildPersonLedgers for BorrowsScreen and AddTransactionScreen.
 */
export const buildPersonLedgersFromLoans = (
  loans: Loan[] = [],
  payments: LoanPayment[] = [],
  transactions: Transaction[] = [],
  accounts: Account[] = []
): PersonLedger[] => {
  const accountMap = new Map<string, Account>();
  accounts.forEach((a) => accountMap.set(a.id, a));

  // Map payments by loan_id
  const paymentsByLoan = new Map<string, LoanPayment[]>();
  payments.forEach((p) => {
    if (!p.loan_id) return;
    const existing = paymentsByLoan.get(p.loan_id) || [];
    existing.push(p);
    paymentsByLoan.set(p.loan_id, existing);
  });

  const personMap = new Map<
    string,
    {
      canonicalName: string;
      pendingLentPaise: number;
      pendingBorrowedPaise: number;
      totalHistoricalLentPaise: number;
      totalHistoricalBorrowedPaise: number;
      totalRepaidToMePaise: number;
      totalRepaidByMePaise: number;
      pendingCount: number;
      settledCount: number;
      entries: PersonLedgerEntry[];
      dates: string[];
    }
  >();

  const getOrCreatePerson = (rawName: string) => {
    const canonical = normalizePersonName(rawName);
    const key = canonical.toLowerCase();
    if (!personMap.has(key)) {
      personMap.set(key, {
        canonicalName: canonical,
        pendingLentPaise: 0,
        pendingBorrowedPaise: 0,
        totalHistoricalLentPaise: 0,
        totalHistoricalBorrowedPaise: 0,
        totalRepaidToMePaise: 0,
        totalRepaidByMePaise: 0,
        pendingCount: 0,
        settledCount: 0,
        entries: [],
        dates: [],
      });
    }
    return personMap.get(key)!;
  };

  const processedTxIds = new Set<string>();

  // 1. Process all loans
  loans.forEach((loan) => {
    const personName = (loan.person_name || '').trim();
    if (!personName) return;

    const person = getOrCreatePerson(personName);
    const principalPaise = toPaise(loan.principal);
    const loanPmts = paymentsByLoan.get(loan.id) || [];
    const paidPaise = loanPmts.reduce((sum, p) => sum + toPaise(p.amount), 0);
    const outPaise = Math.max(0, principalPaise - paidPaise);

    const linkedTx = loan.linked_transaction_id
      ? transactions.find((t) => t.id === loan.linked_transaction_id)
      : null;

    if (linkedTx) {
      processedTxIds.add(linkedTx.id);
    }

    const effectiveDate = linkedTx?.date || loan.date || loan.created_at.substring(0, 10);
    const accountId = linkedTx?.account_id || null;
    const accountName = accountId ? accountMap.get(accountId)?.name || 'Account' : null;

    if (loan.type === 'lent') {
      person.totalHistoricalLentPaise += principalPaise;
      if (outPaise > 0) {
        person.pendingLentPaise += outPaise;
        person.pendingCount += 1;
      } else {
        person.settledCount += 1;
      }
    } else {
      person.totalHistoricalBorrowedPaise += principalPaise;
      if (outPaise > 0) {
        person.pendingBorrowedPaise += outPaise;
        person.pendingCount += 1;
      } else {
        person.settledCount += 1;
      }
    }

    person.dates.push(effectiveDate);

    person.entries.push({
      id: `loan_${loan.id}`,
      sourceType: 'borrow',
      borrowId: loan.id,
      transactionId: loan.linked_transaction_id,
      type: loan.type === 'lent' ? 'lent' : 'borrowed',
      amount: loan.principal,
      direction: loan.type === 'lent' ? '+' : '−',
      date: effectiveDate,
      note: linkedTx?.note || (loan.type === 'lent' ? `Lent to ${person.canonicalName}` : `Borrowed from ${person.canonicalName}`),
      accountId,
      accountName,
      status: outPaise === 0 ? 'settled' : 'pending',
      createdAt: loan.created_at,
    });

    // Also add payment entries belonging to this loan
    loanPmts.forEach((p) => {
      const pAmtPaise = toPaise(p.amount);
      const isLent = loan.type === 'lent';
      if (isLent) {
        person.totalRepaidToMePaise += pAmtPaise;
      } else {
        person.totalRepaidByMePaise += pAmtPaise;
      }

      const pTx = p.linked_transaction_id
        ? transactions.find((t) => t.id === p.linked_transaction_id)
        : null;

      if (pTx) {
        processedTxIds.add(pTx.id);
      }

      const pDate = pTx?.date || p.date || p.created_at.substring(0, 10);
      const pAccId = pTx?.account_id || null;
      const pAccName = pAccId ? accountMap.get(pAccId)?.name || 'Account' : null;

      person.dates.push(pDate);

      person.entries.push({
        id: `loan_payment_${p.id}`,
        sourceType: 'transaction',
        borrowId: loan.id,
        transactionId: p.linked_transaction_id,
        type: isLent ? 'repayment_received' : 'repayment_paid',
        amount: p.amount,
        direction: isLent ? '−' : '+',
        date: pDate,
        note: pTx?.note || (isLent ? `Repayment received from ${person.canonicalName}` : `Repayment paid to ${person.canonicalName}`),
        accountId: pAccId,
        accountName: pAccName,
        status: 'settled',
        createdAt: p.created_at,
      });
    });
  });

  // 2. Process transactions not already linked that represent standalone repayments or friend payments
  transactions.forEach((tx) => {
    if (processedTxIds.has(tx.id)) return;

    const personName = getPersonNameFromTransaction(tx, []);
    if (!personName) return;

    const person = getOrCreatePerson(personName);
    const amt = Number(tx.amount || 0);
    const amtPaise = toPaise(amt);
    const accountId = tx.account_id || null;
    const accountName = accountId ? accountMap.get(accountId)?.name || 'Account' : null;

    person.dates.push(tx.date);

    if (
      tx.category === 'Repayment' ||
      tx.type === 'loan_repayment_received' ||
      tx.type === 'loan_repayment_sent' ||
      (tx.note && /repayment/i.test(tx.note))
    ) {
      const isReceived =
        tx.type === 'loan_repayment_received' ||
        tx.type === 'income' ||
        /received/i.test(tx.note || '');

      if (isReceived) {
        person.totalRepaidToMePaise += amtPaise;
        person.entries.push({
          id: `tx_${tx.id}`,
          sourceType: 'transaction',
          transactionId: tx.id,
          type: 'repayment_received',
          amount: amt,
          direction: '−',
          date: tx.date,
          note: tx.note || `Repayment received from ${person.canonicalName}`,
          accountId,
          accountName,
          status: 'settled',
          createdAt: tx.created_at,
        });
      } else {
        person.totalRepaidByMePaise += amtPaise;
        person.entries.push({
          id: `tx_${tx.id}`,
          sourceType: 'transaction',
          transactionId: tx.id,
          type: 'repayment_paid',
          amount: amt,
          direction: '+',
          date: tx.date,
          note: tx.note || `Repayment paid to ${person.canonicalName}`,
          accountId,
          accountName,
          status: 'settled',
          createdAt: tx.created_at,
        });
      }
    } else if (tx.paid_by_friend) {
      person.totalHistoricalBorrowedPaise += amtPaise;
      person.entries.push({
        id: `tx_${tx.id}`,
        sourceType: 'transaction',
        transactionId: tx.id,
        type: 'paid_by_friend',
        amount: amt,
        direction: '−',
        date: tx.date,
        note: tx.note || `Paid by friend: ${person.canonicalName}`,
        accountId,
        accountName,
        status: 'pending',
        createdAt: tx.created_at,
      });
    }
  });

  const ledgers: PersonLedger[] = [];

  personMap.forEach((person) => {
    const pendingLent = fromPaise(person.pendingLentPaise);
    const pendingBorrowed = fromPaise(person.pendingBorrowedPaise);
    const netBalance = fromPaise(person.pendingLentPaise - person.pendingBorrowedPaise);
    const isSettled = person.pendingLentPaise + person.pendingBorrowedPaise === 0;

    // Sort entries by date descending, then created_at descending
    person.entries.sort((a, b) => {
      if (b.date !== a.date) return b.date.localeCompare(a.date);
      return b.createdAt.localeCompare(a.createdAt);
    });

    const lastActivityDate = person.dates.length > 0
      ? person.dates.sort().reverse()[0]
      : '';

    ledgers.push({
      personName: person.canonicalName,
      avatarColor: getAvatarColorForName(person.canonicalName),
      pendingLent,
      pendingBorrowed,
      totalHistoricalLent: fromPaise(person.totalHistoricalLentPaise),
      totalHistoricalBorrowed: fromPaise(person.totalHistoricalBorrowedPaise),
      totalRepaidToMe: fromPaise(person.totalRepaidToMePaise),
      totalRepaidByMe: fromPaise(person.totalRepaidByMePaise),
      netBalance,
      pendingCount: person.pendingCount,
      settledCount: person.settledCount,
      status: isSettled ? 'settled' : 'pending',
      lastActivityDate,
      entries: person.entries,
    });
  });

  // Sort ledgers: pending first, then by lastActivityDate descending
  return ledgers.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
    return b.lastActivityDate.localeCompare(a.lastActivityDate);
  });
};

/**
 * Dev-only audit function: compares pending lent total, pending borrowed total,
 * and net worth computed from legacy borrows vs new loans/loan_payments tables,
 * and logs the comparison to the console.
 */
export const compareBorrowsVsLoansAudit = (
  borrows: Borrow[] = [],
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = [],
  accounts: Account[] = []
): {
  borrowsLent: number;
  loansLent: number;
  borrowsBorrowed: number;
  loansBorrowed: number;
  borrowsNetWorth: number;
  loansNetWorth: number;
} => {
  if (typeof __DEV__ !== 'undefined' && !__DEV__) {
    return {
      borrowsLent: 0,
      loansLent: 0,
      borrowsBorrowed: 0,
      loansBorrowed: 0,
      borrowsNetWorth: 0,
      loansNetWorth: 0,
    };
  }
  // Legacy borrows pending
  let borrowsLentPaise = 0;
  let borrowsBorrowedPaise = 0;
  borrows
    .filter((b) => b.status === 'pending')
    .forEach((b) => {
      const isBorrowed =
        b.type === 'borrowed' || (b.person_name && b.person_name.startsWith('[BORROWED]'));
      const amtP = toPaise(Number(b.amount || 0));
      if (isBorrowed) borrowsBorrowedPaise += amtP;
      else borrowsLentPaise += amtP;
    });

  // Loans pending
  let loansLentPaise = 0;
  let loansBorrowedPaise = 0;
  loans.forEach((l) => {
    const out = outstanding(l, loanPayments);
    const outP = toPaise(out);
    if (l.type === 'lent') loansLentPaise += outP;
    else loansBorrowedPaise += outP;
  });

  const liquidTotal = accounts
    .filter((a) => a.type === 'bank' || a.type === 'cash')
    .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);
  const creditDebt = accounts
    .filter((a) => a.type === 'credit_card')
    .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

  const borrowsLent = fromPaise(borrowsLentPaise);
  const borrowsBorrowed = fromPaise(borrowsBorrowedPaise);
  const loansLent = fromPaise(loansLentPaise);
  const loansBorrowed = fromPaise(loansBorrowedPaise);

  const borrowsNetWorth = liquidTotal + borrowsLent - borrowsBorrowed - creditDebt;
  const loansNetWorth = liquidTotal + loansLent - loansBorrowed - creditDebt;

  console.log('[DEV AUDIT] Borrows vs Loans Comparison:', {
    pendingLent: { borrows: borrowsLent, loans: loansLent, diff: loansLent - borrowsLent },
    pendingBorrowed: { borrows: borrowsBorrowed, loans: loansBorrowed, diff: loansBorrowed - borrowsBorrowed },
    netWorth: { borrows: borrowsNetWorth, loans: loansNetWorth, diff: loansNetWorth - borrowsNetWorth },
  });

  return {
    borrowsLent,
    loansLent,
    borrowsBorrowed,
    loansBorrowed,
    borrowsNetWorth,
    loansNetWorth,
  };
};
