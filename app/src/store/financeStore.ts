// src/store/financeStore.ts
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../services/supabase';
import {
  Account,
  Transaction,
  TransactionType,
  Borrow,
  BorrowStatus,
  BorrowType,
  Budget,
  BudgetSummary,
  Loan,
  LoanPayment,
  LoanType,
  MonthlySnapshot,
  MonthlySnapshotAccount,
  MonthlySnapshotLoan,
} from '../types/database';
import { RealtimeChannel } from '@supabase/supabase-js';
import { useMerchantRulesStore } from './merchantRulesStore';
import { useOfflineQueueStore, isNetworkError } from './offlineQueueStore';
import { useSettingsStore } from './settingsStore';
import {
  formatLocalDate,
  toPaise,
  fromPaise,
  compareBorrowsVsLoansAudit,
} from '../utils/loans';
import { sortTransactionsNewestFirst } from '../utils/transactionSort';
import {
  insertAccountSafe,
  updateAccountSafe,
  insertTransactionSafe,
  updateTransactionSafe,
  fetchProfilePreferencesSafe,
  patchProfilePreferencesSafe,
  fetchAiOverviewsSafe,
  upsertAiOverviewSafe,
  mergeAccountMetadataPreferRemote,
  isSchemaCapabilityMissing,
  SyncedAiOverviewEntry,
} from '../utils/supabaseSync';
import {
  DEFAULT_INCOME_CATEGORIES_LIST,
  mergeIncomeCategoriesWithDefaults,
  SELF_TRANSFER_CATEGORY,
  isInternalTransferTx,
  isReservedTransferCategory,
  findPairedInternalTransfer,
  getEffectiveAccountBalance,
  getAccountCalibrationStatus,
  projectCalibrationRemainingAfterTx,
  recomputeBudgetSummariesWithFilters,
  isTxExcludedFromSpending,
  isTxManuallyExcludedFromSpending,
  calculateNetWorth as computeNetWorthShared,
  calculateHistoricalNetWorth as computeHistoricalNetWorthShared,
  type SpendingExclusionFilter,
  type NetWorthFilterOptions,
} from '../utils/financeMath';

export {
  getEffectiveAccountBalance,
  getAccountCalibrationStatus,
  projectCalibrationRemainingAfterTx,
};

export const getStorageKey = (userId?: string | null) => {
  return `@finance_store_cache_${userId || 'default'}_v3`;
};

export const getCategoriesKey = (userId?: string | null) => {
  return `@finance_categories_${userId || 'default'}_v1`;
};

export const getAccountOrderKey = (userId?: string | null) => {
  return `@finance_account_order_${userId || 'default'}_v1`;
};

export const getAccountMetaKey = (userId?: string | null) => {
  return `@account_metadata_${userId || 'default'}_v1`;
};

export interface AccountMetadata {
  billing_cycle_day?: number | null;
  payment_due_day?: number | null;
  current_statement_billed_due?: number | null;
  current_statement_date?: string | null;
  calibrated_balance?: number | null;
  calibrated_at?: string | null;
  bank_preset?: string | null;
  card_issuer?: string | null;
  custom_icon?: string | null;
  custom_color?: string | null;
}

const mergeAccountMetaMaps = (
  baseMap?: Record<string, AccountMetadata> | null,
  overrideMap?: Record<string, AccountMetadata> | null
): Record<string, AccountMetadata> => {
  const merged: Record<string, AccountMetadata> = {};
  const ids = new Set([
    ...Object.keys(baseMap || {}),
    ...Object.keys(overrideMap || {}),
  ]);
  for (const id of ids) {
    merged[id] = { ...(baseMap?.[id] || {}), ...(overrideMap?.[id] || {}) };
  }
  return merged;
};

const applyAccountMeta = (acc: Account, meta?: AccountMetadata | null): Account => {
  if (!meta) return acc;
  return {
    ...acc,
    billing_cycle_day: acc.billing_cycle_day ?? meta.billing_cycle_day ?? null,
    payment_due_day: acc.payment_due_day ?? meta.payment_due_day ?? null,
    current_statement_billed_due:
      acc.current_statement_billed_due ?? meta.current_statement_billed_due ?? null,
    current_statement_date: acc.current_statement_date ?? meta.current_statement_date ?? null,
    calibrated_balance:
      acc.calibrated_balance !== undefined ? acc.calibrated_balance : meta.calibrated_balance ?? null,
    calibrated_at:
      acc.calibrated_at !== undefined ? acc.calibrated_at : meta.calibrated_at ?? null,
    bank_preset: acc.bank_preset ?? meta.bank_preset ?? null,
    card_issuer: acc.card_issuer ?? meta.card_issuer ?? null,
    custom_icon: acc.custom_icon ?? meta.custom_icon ?? null,
    custom_color: acc.custom_color ?? meta.custom_color ?? null,
  };
};

const stripCompletedCalibrations = (
  accounts: Account[]
): { accounts: Account[]; clearedIds: string[] } => {
  const clearedIds: string[] = [];
  const nextAccounts = accounts.map((acc) => {
    if (
      acc.calibrated_balance !== undefined &&
      acc.calibrated_balance !== null &&
      !isNaN(Number(acc.calibrated_balance)) &&
      toPaise(Number(acc.calibrated_balance)) === toPaise(Number(acc.current_balance || 0))
    ) {
      clearedIds.push(acc.id);
      return { ...acc, calibrated_balance: null, calibrated_at: null };
    }
    return acc;
  });
  return { accounts: nextAccounts, clearedIds };
};

const recomputeSummarySpentExcludingTransfers = (
  summaries: BudgetSummary[],
  transactions: Transaction[],
  month: string,
  filter?: SpendingExclusionFilter | null
): BudgetSummary[] => {
  return recomputeBudgetSummariesWithFilters(summaries, transactions, month, filter);
};

const persistClearedCalibrations = (
  clearedIds: string[],
  accounts: Account[],
  fallbackUserId?: string | null
) => {
  if (clearedIds.length === 0) return;
  const clearPatch = { calibrated_balance: null, calibrated_at: null };
  for (const id of clearedIds) {
    const target = accounts.find((a) => a.id === id);
    const uid = target?.user_id || fallbackUserId;
    saveAccountMetadata(uid, id, clearPatch);
    if (uid && !id.startsWith('temp_acc_')) {
      if (!useOfflineQueueStore.getState().isOnline) {
        useOfflineQueueStore
          .getState()
          .enqueue({
            userId: uid,
            entity: 'account',
            action: 'update',
            targetId: id,
            payload: clearPatch,
          })
          .catch(() => {});
      } else {
        updateAccountSafe(supabase, id, clearPatch).catch(() => {});
        patchProfilePreferencesSafe(supabase, uid, {
          account_meta: { [id]: clearPatch },
        }).catch(() => {});
      }
    }
  }
};

// Module-level in-memory metadata cache to guarantee metadata is NEVER lost or stripped
// even across realtime database events, account clones, or optimistic mutations.
let inMemoryAccountMetadata: Record<string, AccountMetadata> = {};
const GLOBAL_ACCOUNT_META_KEY = '@account_metadata_global_v1';
const inProgressSettleBorrowIds = new Set<string>();

export const getInMemoryAccountMetadata = () => inMemoryAccountMetadata;

let inMemoryTransactionTimeMeta: Record<string, string> = {};
const getTxTimeMetaKey = (userId: string) => `@transaction_time_meta_${userId || 'default'}_v1`;

export const saveTransactionTimeMeta = async (
  userId: string,
  txId: string,
  time: string | null | undefined
) => {
  if (!time) return;
  try {
    inMemoryTransactionTimeMeta[txId] = time;
    const key = getTxTimeMetaKey(userId);
    const raw = await AsyncStorage.getItem(key);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    map[txId] = time;
    await AsyncStorage.setItem(key, JSON.stringify(map));
  } catch {
    // non-fatal
  }
};

export const loadTransactionTimeMeta = async (userId: string): Promise<Record<string, string>> => {
  try {
    const raw = await AsyncStorage.getItem(getTxTimeMetaKey(userId));
    const parsed: Record<string, string> = raw ? JSON.parse(raw) : {};
    inMemoryTransactionTimeMeta = { ...inMemoryTransactionTimeMeta, ...parsed };
  } catch {
    // non-fatal
  }
  return inMemoryTransactionTimeMeta;
};

export const saveAccountMetadata = async (
  userId: string | null | undefined,
  accountId: string,
  meta: AccountMetadata
) => {
  try {
    inMemoryAccountMetadata[accountId] = {
      ...(inMemoryAccountMetadata[accountId] || {}),
      ...meta,
    };
    // 1. Save to user-scoped key
    const key = getAccountMetaKey(userId);
    const existingRaw = await AsyncStorage.getItem(key);
    const map: Record<string, AccountMetadata> = existingRaw ? JSON.parse(existingRaw) : {};
    map[accountId] = {
      ...(map[accountId] || {}),
      ...meta,
    };
    await AsyncStorage.setItem(key, JSON.stringify(map));

    // 2. Also save to global fallback key
    const globalRaw = await AsyncStorage.getItem(GLOBAL_ACCOUNT_META_KEY);
    const globalMap: Record<string, AccountMetadata> = globalRaw ? JSON.parse(globalRaw) : {};
    globalMap[accountId] = {
      ...(globalMap[accountId] || {}),
      ...meta,
    };
    await AsyncStorage.setItem(GLOBAL_ACCOUNT_META_KEY, JSON.stringify(globalMap));
  } catch {}
};

export const loadAllAccountMetadata = async (
  userId: string | null | undefined
): Promise<Record<string, AccountMetadata>> => {
  try {
    const key = getAccountMetaKey(userId);
    const [raw, globalRaw] = await Promise.all([
      AsyncStorage.getItem(key),
      AsyncStorage.getItem(GLOBAL_ACCOUNT_META_KEY),
    ]);
    const parsed = raw ? JSON.parse(raw) : {};
    const parsedGlobal = globalRaw ? JSON.parse(globalRaw) : {};
    const merged = mergeAccountMetaMaps(parsedGlobal, parsed);
    inMemoryAccountMetadata = mergeAccountMetaMaps(inMemoryAccountMetadata, merged);
    return merged;
  } catch {
    return inMemoryAccountMetadata;
  }
};

export const removeAccountMetadata = async (
  userId: string | null | undefined,
  accountId: string
) => {
  try {
    delete inMemoryAccountMetadata[accountId];
    const key = getAccountMetaKey(userId);
    const existingRaw = await AsyncStorage.getItem(key);
    if (!existingRaw) return;
    const map: Record<string, AccountMetadata> = JSON.parse(existingRaw);
    delete map[accountId];
    await AsyncStorage.setItem(key, JSON.stringify(map));
  } catch {}
};

export const hydrateTransactions = (
  transactions: Transaction[],
  borrows: Borrow[] = [],
  loans: Loan[] = [],
  loanPayments: LoanPayment[] = []
): Transaction[] => {
  const loanMap = new Map<string, Loan>();
  (loans || []).forEach((l) => {
    if (l.linked_transaction_id) {
      loanMap.set(l.linked_transaction_id, l);
    }
  });

  const paymentMap = new Map<string, LoanPayment>();
  (loanPayments || []).forEach((p) => {
    if (p.linked_transaction_id) {
      paymentMap.set(p.linked_transaction_id, p);
    }
  });

  const hydrated = transactions.map((tx) => {
    const linkedLoan = loanMap.get(tx.id);
    const linkedPayment = paymentMap.get(tx.id);
    let friendName = tx.friend_name || null;
    let isPaidByFriend = Boolean(tx.paid_by_friend);
    const resolvedTime = tx.transaction_time ?? inMemoryTransactionTimeMeta[tx.id] ?? null;

    if (tx.type === 'expense' && linkedLoan && linkedLoan.type === 'borrowed') {
      isPaidByFriend = true;
      if (!friendName) {
        friendName = linkedLoan.person_name.trim();
      }
    } else if (tx.type === 'expense' && tx.note && /\[Paid by ([^\]]+)\]/i.test(tx.note)) {
      const match = tx.note.match(/\[Paid by ([^\]]+)\]/i);
      if (match && match[1]) {
        isPaidByFriend = true;
        if (!friendName) {
          friendName = match[1].trim();
        }
      }
    }

    if (isPaidByFriend) {
      return {
        ...tx,
        transaction_time: resolvedTime,
        paid_by_friend: true,
        friend_name: friendName || 'Friend',
      };
    }

    return resolvedTime !== tx.transaction_time
      ? { ...tx, transaction_time: resolvedTime }
      : tx;
  });
  return sortTransactionsNewestFirst(hydrated);
};

const persistFinanceCache = (
  state: {
    accounts: Account[];
    transactions: Transaction[];
    borrows: Borrow[];
    loans?: Loan[];
    loanPayments?: LoanPayment[];
    monthlySnapshots?: MonthlySnapshot[];
    budgets: Budget[];
    budgetSummaries: BudgetSummary[];
    currentUserId?: string | null;
  }
) => {
  if (!state.currentUserId) return;

  const key = getStorageKey(state.currentUserId);

  const filteredAccounts = state.accounts.filter((a) => a.user_id === state.currentUserId);
  const filteredTransactions = state.transactions.filter((t) => t.user_id === state.currentUserId);
  const filteredBorrows = state.borrows.filter((b) => b.user_id === state.currentUserId);
  const filteredLoans = (state.loans || []).filter((l) => l.user_id === state.currentUserId);
  const filteredLoanPayments = (state.loanPayments || []).filter((lp) => lp.user_id === state.currentUserId);
  const filteredSnapshots = (state.monthlySnapshots || []).filter((ms) => ms.user_id === state.currentUserId);
  const filteredBudgets = state.budgets.filter((bg) => bg.user_id === state.currentUserId);

  AsyncStorage.setItem(
    key,
    JSON.stringify({
      accounts: filteredAccounts,
      transactions: filteredTransactions,
      borrows: filteredBorrows,
      loans: filteredLoans,
      loanPayments: filteredLoanPayments,
      monthlySnapshots: filteredSnapshots,
      budgets: filteredBudgets,
      budgetSummaries: state.budgetSummaries,
    })
  ).catch(() => {});
};

const isGuestUser = (_userId?: string | null): boolean => false;

export const getDeletedCategoriesKey = (userId?: string | null) => {
  return `@finance_deleted_categories_${userId || 'default'}_v1`;
};

export const getIncomeCategoriesKey = (userId?: string | null) => {
  return `@finance_income_categories_${userId || 'default'}_v1`;
};

export const getDeletedIncomeCategoriesKey = (userId?: string | null) => {
  return `@finance_deleted_income_categories_${userId || 'default'}_v1`;
};

export const getSpendingAndNetWorthPrefsKey = (userId?: string | null) => {
  return `@finance_spending_nw_prefs_${userId || 'default'}_v1`;
};

interface LocalSpendingAndNetWorthPrefs {
  excludedSpendingCategories?: string[];
  excludedSpendingTxIds?: string[];
  netWorthExcludedAccountIds?: string[];
  netWorthExcludeLent?: boolean;
  netWorthExcludeBorrowed?: boolean;
}

const persistLocalSpendingAndNetWorthPrefs = (
  userId: string | null | undefined,
  prefs: LocalSpendingAndNetWorthPrefs
) => {
  AsyncStorage.setItem(getSpendingAndNetWorthPrefsKey(userId), JSON.stringify(prefs)).catch(() => {});
};

export const DEFAULT_STUDENT_CATEGORIES = [
  'Food',
  'Travel',
  'Hostel/Rent',
  'Recharge/Data',
  'Subscriptions',
  'Books/Stationery',
  'Shopping',
  'Entertainment',
  'Other',
];

export const mergeCategoriesWithDefaults = (
  savedCategories?: string[] | null,
  transactions?: Transaction[] | null,
  budgets?: Budget[] | null,
  extraCategories?: (string | null | undefined)[] | null,
  deletedCategories?: string[] | null
): string[] => {
  const categorySet = new Set<string>();
  const merged: string[] = [];

  const deletedSet = new Set<string>(
    (deletedCategories || []).map((c) => (c || '').toLowerCase().trim())
  );

  const addCat = (c?: string | null) => {
    if (!c) return;
    const clean = c.trim();
    if (
      !clean ||
      isReservedTransferCategory(clean) ||
      clean === 'Overall Budget' ||
      clean.toLowerCase() === 'uncategorized'
    ) {
      return;
    }
    const lower = clean.toLowerCase();
    if (deletedSet.has(lower)) {
      return;
    }
    if (!categorySet.has(lower)) {
      categorySet.add(lower);
      merged.push(clean);
    }
  };

  // 1. Saved custom categories in user's preferred order (Primary source of truth)
  const hasUserCustomCategories = savedCategories && Array.isArray(savedCategories);
  if (hasUserCustomCategories) {
    savedCategories.forEach(addCat);
  }

  // 2. Extra categories only if user has never saved any custom categories
  if (!hasUserCustomCategories && extraCategories && Array.isArray(extraCategories)) {
    extraCategories.forEach(addCat);
  }

  // 3. Default categories ONLY if user has never saved any custom categories or all saved were removed
  if (!hasUserCustomCategories || merged.length === 0) {
    DEFAULT_STUDENT_CATEGORIES.forEach(addCat);
  }

  // 4. Ensure a fallback category ('Other' or 'Others') is always present for transaction reassignment
  if (!categorySet.has('other') && !categorySet.has('others')) {
    categorySet.add('other');
    merged.push('Other');
  }

  return merged;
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
  borrows: Borrow[] = [],
  transactions?: Transaction[],
  loans?: Loan[],
  loanPayments?: LoanPayment[],
  netWorthFilter?: NetWorthFilterOptions | null
): number => {
  const effectiveLoans = loans ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loans : []);
  const effectivePayments = loanPayments ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loanPayments : []);
  return computeNetWorthShared(
    accounts,
    borrows,
    transactions,
    effectiveLoans,
    effectivePayments,
    netWorthFilter
  );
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
  refDateStr?: string
): CreditCardCycleDues => {
  const meta = inMemoryAccountMetadata[card.id];
  const rawBDay = card.billing_cycle_day ?? meta?.billing_cycle_day;
  const rawPDay = card.payment_due_day ?? meta?.payment_due_day;
  const bDay = rawBDay != null && !isNaN(Number(rawBDay)) ? Number(rawBDay) : null;
  const pDay = rawPDay != null && !isNaN(Number(rawPDay)) ? Number(rawPDay) : null;

  const currentMonthFirstDay = `${getCurrentMonthString()}-01`;
  const isPastMonthSnapshot = Boolean(refDateStr && refDateStr < currentMonthFirstDay);
  const effectiveBal = isPastMonthSnapshot
    ? Number(card.current_balance || 0)
    : getEffectiveAccountBalance(card);
  const totalDues = Math.abs(Math.min(0, effectiveBal));

  if (isPastMonthSnapshot) {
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

  if (!bDay || bDay < 1 || bDay > 31 || totalDues <= 0) {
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

  const {
    nowZero,
    statementDateStr,
    paymentDueDateStr,
    statementZero,
    dueZero,
  } = getCreditCardCycleDates(bDay, pDay, refDateStr);

  // Window checks
  const isInCycleWindow = nowZero.getTime() >= statementZero.getTime() && nowZero.getTime() <= dueZero.getTime();
  const isPastDueDate = nowZero.getTime() > dueZero.getTime();
  const diffMs = dueZero.getTime() - nowZero.getTime();
  const daysUntilDue = Math.round(diffMs / (1000 * 60 * 60 * 24));

  // Card transactions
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

    // Transactions on or after statementDateStr belong to the current unbilled cycle.
    // Refunds/cashback (non-bill-payment income) reduce unbilled spend first.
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

  // Capped Billed Amount determination & split calculation
  let billedDues: number;
  let unbilledDues: number;

  const rawBilledSnap =
    card.current_statement_billed_due !== undefined && card.current_statement_billed_due !== null
      ? card.current_statement_billed_due
      : meta?.current_statement_billed_due;
  const snapCycleDate = card.current_statement_date ?? meta?.current_statement_date;

  // Manual billed due override applies only to the cycle it was set for;
  // once a new billing date arrives, it auto-expires and rolls over to transaction-based calculation.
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

  // Active Split Condition:
  // Strictly active between Billing Date and Due Date (isInCycleWindow) while billedDues > 0.
  // Collapses back to a single total amount when paid off early (billedDues === 0) or once Due Date passes.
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
    if (dues.isSplitActive) {
      hasActiveSplit = true;
    }
    if (dues.isOverdue) {
      hasOverdue = true;
    }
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

export const getCurrentMonthString = (): string => {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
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
    // If account was created AFTER this month, it did not exist in this month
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
  borrows: Borrow[],
  transactions: Transaction[],
  month: string,
  loans?: Loan[],
  loanPayments?: LoanPayment[]
): Borrow[] => {
  const currentMonth = getCurrentMonthString();
  if (month > currentMonth) {
    return [];
  }

  const effectiveLoans =
    loans ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loans : undefined);
  const effectivePayments =
    loanPayments ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loanPayments : undefined);

  if (effectiveLoans && effectiveLoans.length > 0) {
    const [yearStr, monthStr] = month.split('-');
    const y = parseInt(yearStr, 10);
    const m = parseInt(monthStr, 10);
    const lastDay = new Date(y, m, 0).getDate();
    const lastDateStr = `${month}-${String(lastDay).padStart(2, '0')}`;

    const paymentsList = effectivePayments || [];
    const result: Borrow[] = [];

    for (const loan of effectiveLoans) {
      const loanDate = (loan.date || loan.created_at || '').slice(0, 10);
      if (!loanDate || loanDate > lastDateStr) {
        continue;
      }

      // Payments dated <= month end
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
  loans?: Loan[],
  loanPayments?: LoanPayment[],
  netWorthFilter?: NetWorthFilterOptions | null
): number => {
  const effectiveLoans = loans ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loans : []);
  const effectivePayments = loanPayments ?? (typeof useFinanceStore !== 'undefined' ? useFinanceStore.getState()?.loanPayments : []);
  return computeHistoricalNetWorthShared(
    accounts,
    _borrows,
    transactions,
    month,
    effectiveLoans,
    effectivePayments,
    netWorthFilter
  );
};

const sortAccountsByOrder = (accounts: Account[], orderIds: string[] | null): Account[] => {
  if (!orderIds || orderIds.length === 0) {
    const hasDisplayOrder = accounts.some((a) => typeof a.display_order === 'number');
    if (!hasDisplayOrder) return accounts;
    return [...accounts].sort((a, b) => {
      const da = typeof a.display_order === 'number' ? a.display_order : 9999;
      const db = typeof b.display_order === 'number' ? b.display_order : 9999;
      return da - db;
    });
  }
  const orderMap = new Map<string, number>();
  orderIds.forEach((id, idx) => orderMap.set(id, idx));
  return [...accounts].sort((a, b) => {
    const orderA = orderMap.has(a.id)
      ? (orderMap.get(a.id) as number)
      : typeof a.display_order === 'number'
      ? a.display_order
      : 9999;
    const orderB = orderMap.has(b.id)
      ? (orderMap.get(b.id) as number)
      : typeof b.display_order === 'number'
      ? b.display_order
      : 9999;
    return orderA - orderB;
  });
};

const deduplicateAccounts = (accounts: Account[]): Account[] => {
  const seen = new Set<string>();
  const res: Account[] = [];
  for (const acc of accounts) {
    if (!seen.has(acc.id)) {
      seen.add(acc.id);
      res.push(acc);
    }
  }
  return res;
};

export const deduplicateTransactions = (transactions: Transaction[]): Transaction[] => {
  const seen = new Set<string>();
  const res: Transaction[] = [];
  for (const tx of transactions) {
    if (tx && tx.id && !seen.has(tx.id)) {
      seen.add(tx.id);
      res.push(tx);
    }
  }
  return res;
};

interface FinanceState {
  accounts: Account[];
  transactions: Transaction[];
  borrows: Borrow[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  monthlySnapshots: MonthlySnapshot[];
  budgets: Budget[];
  budgetSummaries: BudgetSummary[];
  selectedMonth: string; // 'YYYY-MM'
  categories: string[];
  incomeCategories: string[];
  excludedSpendingCategories: string[];
  excludedSpendingTxIds: string[];
  netWorthExcludedAccountIds: string[];
  netWorthExcludeLent: boolean;
  netWorthExcludeBorrowed: boolean;
  currentUserId: string | null;
  isInitialLoading: boolean;
  inlineError: string | null;
  activeChannel: RealtimeChannel | null;
  lastSyncedAt: string | null;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'pending_sync' | 'error';

  // Actions
  setInlineError: (error: string | null) => void;
  setSelectedMonth: (month: string, userId?: string) => Promise<void>;
  loadCachedData: (userId?: string) => Promise<void>;
  fetchInitialData: (userId: string) => Promise<void>;
  subscribeRealtime: (userId: string) => void;
  unsubscribeRealtime: () => void;
  triggerCloudSync: () => Promise<{ success: boolean; error?: string }>;
  migrateLocalDataToCloud: (userId: string) => Promise<{ success: boolean; error?: string }>;
  clearAllLocalData: () => Promise<void>;
  resetForSignOut: () => void;

  // Category management
  addCategory: (category: string) => void;
  updateCategory: (
    oldCategory: string,
    newCategory: string
  ) => Promise<{ success: boolean; error?: string }>;
  reorderCategories: (categories: string[]) => void;
  resetCategoriesToDefault: () => void;
  removeCategory: (
    category: string
  ) => Promise<{ success: boolean; error?: string }>;

  // Income category management
  addIncomeCategory: (category: string) => void;
  updateIncomeCategory: (
    oldCategory: string,
    newCategory: string
  ) => Promise<{ success: boolean; error?: string }>;
  reorderIncomeCategories: (categories: string[]) => void;
  resetIncomeCategoriesToDefault: () => void;
  removeIncomeCategory: (
    category: string
  ) => Promise<{ success: boolean; error?: string }>;

  // Spending exclusion & Net Worth customization
  toggleCategorySpendingVisibility: (category: string) => void;
  setCategoryExcludedFromSpending: (category: string, excluded: boolean) => void;
  setAccountIncludedInNetWorth: (accountId: string, included: boolean) => void;
  setNetWorthFilter: (patch: {
    excludedAccountIds?: string[];
    excludeLent?: boolean;
    excludeBorrowed?: boolean;
  }) => void;
  resetNetWorthFilters: () => void;

  // Optimistic mutations
  addTransactionOptimistic: (
    txData: Omit<Transaction, 'id' | 'created_at'>
  ) => Promise<{ success: boolean; error?: string }>;

  updateTransactionOptimistic: (
    transactionId: string,
    updates: Partial<Omit<Transaction, 'id' | 'created_at' | 'user_id'>>
  ) => Promise<{ success: boolean; error?: string }>;

  deleteTransactionOptimistic: (
    transactionId: string
  ) => Promise<{ success: boolean; error?: string }>;

  toggleSettleBorrowOptimistic: (
    borrowId: string
  ) => Promise<{ success: boolean; error?: string }>;

  settleBorrowWithTransactionOptimistic: (params: {
    borrowId: string;
    depositAccountId?: string | null;
    date?: string;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;

  reopenBorrowOptimistic: (
    borrowId: string
  ) => Promise<{ success: boolean; error?: string }>;

  deleteBorrowOptimistic: (
    borrowId: string,
    deleteLinkedTx?: boolean
  ) => Promise<{ success: boolean; error?: string }>;

  addBorrowOptimistic: (
    borrowData: Omit<Borrow, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<{ success: boolean; error?: string }>;

  addBorrowWithTransactionOptimistic: (params: {
    user_id: string;
    person_name: string;
    amount: number;
    type: 'lent' | 'borrowed';
    date: string;
    account_id?: string | null;
    note?: string | null;
  }) => Promise<{ success: boolean; borrow?: Borrow; error?: string }>;

  updateBorrowWithTransactionOptimistic: (params: {
    borrowId: string;
    person_name: string;
    amount: number;
    type: BorrowType;
    date: string;
    account_id?: string | null;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;

  mergeBorrowsOptimistic: (
    personName: string,
    type: BorrowType
  ) => Promise<{ success: boolean; error?: string }>;

  netSettleBorrowsOptimistic: (
    personName: string
  ) => Promise<{ success: boolean; error?: string }>;

  settlePersonLedgerOptimistic: (params: {
    personName: string;
    amount: number;
    direction: 'received' | 'paid';
    depositAccountId?: string | null;
    date?: string;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;

  addPaidByFriendExpenseOptimistic: (params: {
    user_id: string;
    amount: number;
    category: string;
    friend_name: string;
    date: string;
    account_id?: string | null;
    note?: string | null;
    exclude_from_spending?: boolean;
  }) => Promise<{ success: boolean; error?: string }>;

  setBudgetOptimistic: (
    budgetData: Omit<Budget, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<{ success: boolean; error?: string }>;

  deleteBudgetOptimistic: (
    budgetId: string,
    category?: string | null,
    month?: string,
    userId?: string
  ) => Promise<{ success: boolean; error?: string }>;

  createAccountOptimistic: (
    accData: Omit<Account, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<{ success: boolean; error?: string; account?: Account }>;

  updateAccountOptimistic: (
    accountId: string,
    updates: Partial<Omit<Account, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
  ) => Promise<{ success: boolean; error?: string }>;

  calibrateAccountBalance: (
    accountId: string,
    latestRealBalance: number
  ) => Promise<{ success: boolean; autoCleared?: boolean; error?: string }>;

  clearAccountCalibration: (
    accountId: string
  ) => Promise<{ success: boolean; error?: string }>;

  deleteAccountOptimistic: (
    accountId: string
  ) => Promise<{ success: boolean; error?: string }>;

  reorderAccounts: (
    newAccounts: Account[]
  ) => Promise<void>;

  // Internal Account Transfers & Credit Card Bill Payment
  payCreditCardBill: (
    creditCardId: string,
    fromAccountId: string,
    amount: number,
    userId: string,
    date?: string,
    note?: string,
    transactionTime?: string | null
  ) => Promise<{ success: boolean; error?: string }>;
  transferBetweenAccounts: (params: {
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    userId: string;
    date?: string;
    note?: string;
    transactionTime?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;
  updateCreditCardPaymentPair: (params: {
    bankTxId: string;
    cardTxId: string;
    fromAccountId: string;
    creditCardId: string;
    amount: number;
    date: string;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;
  updateTransferPair: (params: {
    fromTxId: string;
    toTxId: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    date: string;
    note?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;
  deleteCreditCardPaymentPair: (
    bankTxId: string,
    cardTxId: string
  ) => Promise<{ success: boolean; error?: string }>;
  deleteTransferPair: (
    fromTxId: string,
    toTxId: string
  ) => Promise<{ success: boolean; error?: string }>;

  // Loans v2 Actions
  fetchLoans: () => Promise<void>;
  refreshLoansAndCoreData: () => Promise<void>;
  createLoan: (params: {
    person_name: string;
    type: LoanType;
    principal: number;
    date?: string;
    due_date?: string | null;
    account_id?: string | null;
  }) => Promise<{ success: boolean; data?: Loan; error?: string }>;
  settlePersonLoans: (params: {
    person_name: string;
    type: LoanType;
    amount: number;
    date?: string;
    account_id?: string | null;
  }) => Promise<{ success: boolean; data?: LoanPayment[]; error?: string }>;
  updateLoan: (params: {
    loan_id: string;
    person_name: string;
    principal: number;
    date: string;
    due_date?: string | null;
  }) => Promise<{ success: boolean; data?: Loan; error?: string }>;
  deleteLoan: (loan_id: string) => Promise<{ success: boolean; error?: string }>;

  // Month lock & unlock state
  unlockedMonths: Record<string, number>;
  aiOverviews: Record<string, SyncedAiOverviewEntry>;
  saveAiOverview: (month: string, text: string, generatedAt: string) => Promise<void>;
  unlockMonth: (month: string, durationMinutes?: number) => void;
  lockMonth: (month: string) => void;
  isMonthLocked: (month: string) => boolean;
  getUnlockRemainingSeconds: (month: string) => number;
  ensureMonthlySnapshot: (month: string) => Promise<MonthlySnapshot | null>;
}

export interface MonthLockStatus {
  isPast: boolean;
  isFullyClosed: boolean;
  canUnlockWithPassword: boolean;
  deadlineDate: Date | null;
  deadlineLabel: string | null;
}

/**
 * Calculates whether a month is past, permanently closed, or eligible for temporary password unlock.
 * Rule: Past months are locked. They can be unlocked with password only until the 4th day of the next month.
 * After day 4 of the next month, they are permanently closed and immutable.
 */
export const getMonthLockStatus = (month: string, refDate?: Date): MonthLockStatus => {
  const now = refDate || new Date();
  const currentMonth = getCurrentMonthString();
  if (month >= currentMonth) {
    return {
      isPast: false,
      isFullyClosed: false,
      canUnlockWithPassword: false,
      deadlineDate: null,
      deadlineLabel: null,
    };
  }

  const [yStr, mStr] = month.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const deadlineDate = new Date(nextY, nextM - 1, 4, 23, 59, 59, 999);
  const nextMonthName = new Date(nextY, nextM - 1, 1).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
  });
  const deadlineLabel = `4th ${nextMonthName}`;

  if (now.getTime() <= deadlineDate.getTime()) {
    return {
      isPast: true,
      isFullyClosed: false,
      canUnlockWithPassword: true,
      deadlineDate,
      deadlineLabel,
    };
  }

  return {
    isPast: true,
    isFullyClosed: true,
    canUnlockWithPassword: false,
    deadlineDate,
    deadlineLabel,
  };
};

export const useFinanceStore = create<FinanceState>((set, get) => ({
  accounts: [],
  transactions: [],
  borrows: [],
  loans: [],
  loanPayments: [],
  monthlySnapshots: [],
  budgets: [],
  budgetSummaries: [],
  selectedMonth: getCurrentMonthString(), // 'YYYY-MM'
  categories: DEFAULT_STUDENT_CATEGORIES,
  incomeCategories: [...DEFAULT_INCOME_CATEGORIES_LIST],
  excludedSpendingCategories: [],
  excludedSpendingTxIds: [],
  netWorthExcludedAccountIds: [],
  netWorthExcludeLent: false,
  netWorthExcludeBorrowed: false,
  currentUserId: null,
  isInitialLoading: true,
  inlineError: null,
  activeChannel: null,
  lastSyncedAt: null,
  syncStatus: 'idle',
  unlockedMonths: {},
  aiOverviews: {},

  saveAiOverview: async (month: string, text: string, generatedAt: string) => {
    const uid = get().currentUserId;
    set((state) => ({
      aiOverviews: {
        ...state.aiOverviews,
        [month]: { text, generatedAt },
      },
    }));
    await AsyncStorage.setItem(
      `@finance_ai_overview_${month}`,
      JSON.stringify({ month, text, generatedAt })
    ).catch(() => {});
    if (uid && !isGuestUser(uid)) {
      await upsertAiOverviewSafe(supabase, uid, month, text, generatedAt);
    }
  },

  unlockMonth: (month: string, durationMinutes = 30) => {
    const status = getMonthLockStatus(month);
    if (status.isFullyClosed) {
      return; // Fully closed past months cannot be unlocked
    }
    const expiry = Date.now() + durationMinutes * 60 * 1000;
    set((state) => ({
      unlockedMonths: {
        ...state.unlockedMonths,
        [month]: expiry,
      },
    }));
  },

  lockMonth: (month: string) => {
    set((state) => {
      const next = { ...state.unlockedMonths };
      delete next[month];
      return { unlockedMonths: next };
    });
    // Refresh the frozen snapshot immediately after locking a past month
    get().ensureMonthlySnapshot(month).catch(() => {});
  },

  isMonthLocked: (month: string) => {
    const status = getMonthLockStatus(month);
    if (!status.isPast) {
      return false; // Current and future months are never locked
    }
    if (status.isFullyClosed) {
      return true; // Past month is beyond 4-day grace period of next month: permanently closed
    }
    // Month is in past but within 4-day grace period of next month: can be unlocked with password
    const expiry = get().unlockedMonths[month];
    if (expiry && Date.now() < expiry) {
      return false; // Still within active unlocked window
    }
    return true; // Past month is locked by default until unlocked with password
  },

  getUnlockRemainingSeconds: (month: string) => {
    const expiry = get().unlockedMonths[month];
    if (!expiry) return 0;
    const diff = Math.floor((expiry - Date.now()) / 1000);
    return Math.max(0, diff);
  },

  setInlineError: (error: string | null) => set({ inlineError: error }),

  setSelectedMonth: async (month: string, userId?: string) => {
    set({ selectedMonth: month });
    if (!userId) return;

    try {
      const [budgetsRes, summaryRes] = await Promise.all([
        supabase
          .from('budgets')
          .select('*')
          .eq('user_id', userId)
          .eq('month', month),
        supabase
          .from('v_budget_summary')
          .select('*')
          .eq('user_id', userId)
          .eq('month', month),
      ]);

      let loadedBudgets = (budgetsRes.data as Budget[]) || [];
      let loadedSummaries = (summaryRes.data as BudgetSummary[]) || [];

      // Auto-carry budget limits into current/new month if empty
      if (loadedBudgets.length === 0 && month >= getCurrentMonthString()) {
        const [curY, curM] = month.split('-').map(Number);
        const prevMonthDate = new Date(curY, curM - 2, 1);
        const prevMonthStr = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;

        const { data: prevBudgets } = await supabase
          .from('budgets')
          .select('*')
          .eq('user_id', userId)
          .eq('month', prevMonthStr);

        if (prevBudgets && prevBudgets.length > 0) {
          const activeCategoriesSet = new Set(get().categories.map((c) => c.toLowerCase()));
          const validPrevBudgets = prevBudgets.filter(
            (pb) => !pb.category || activeCategoriesSet.has(pb.category.toLowerCase())
          );

          if (validPrevBudgets.length > 0) {
            const toInsert = validPrevBudgets.map((pb) => ({
              user_id: userId,
              category: pb.category,
              monthly_limit: pb.monthly_limit,
              month: month,
            }));

            const { data: inserted, error: insErr } = await supabase
              .from('budgets')
              .insert(toInsert)
              .select();

            if (!insErr && inserted) {
              loadedBudgets = inserted as Budget[];
              const { data: refSummary } = await supabase
                .from('v_budget_summary')
                .select('*')
                .eq('user_id', userId)
                .eq('month', month);
              if (refSummary) {
                loadedSummaries = refSummary as BudgetSummary[];
              }
            }
          }
        }
      }

      const currentState = get();
      const spendingFilter: SpendingExclusionFilter = {
        excludedCategories: currentState.excludedSpendingCategories,
        excludedTxIds: currentState.excludedSpendingTxIds,
      };
      set({
        budgets: loadedBudgets,
        budgetSummaries: recomputeSummarySpentExcludingTransfers(
          loadedSummaries,
          currentState.transactions,
          month,
          spendingFilter
        ),
      });
    } catch (err: any) {
      set({ inlineError: `Failed to load data for ${month}: ${err.message}` });
    }
  },

  loadCachedData: async (targetUserId?: string) => {
    try {
      const effectiveUserId = targetUserId || get().currentUserId;
      if (!effectiveUserId) {
        set({ isInitialLoading: false });
        return;
      }
      set({ currentUserId: effectiveUserId });
      useOfflineQueueStore.getState().loadQueue(effectiveUserId).catch(() => {});

      const [
        cached,
        cachedCats,
        cachedOrder,
        cachedDeleted,
        cachedIncomeCats,
        cachedDeletedIncome,
        cachedSpendingNwRaw,
      ] = await Promise.all([
        AsyncStorage.getItem(getStorageKey(effectiveUserId)),
        AsyncStorage.getItem(getCategoriesKey(effectiveUserId)),
        AsyncStorage.getItem(getAccountOrderKey(effectiveUserId)),
        AsyncStorage.getItem(getDeletedCategoriesKey(effectiveUserId)),
        AsyncStorage.getItem(getIncomeCategoriesKey(effectiveUserId)),
        AsyncStorage.getItem(getDeletedIncomeCategoriesKey(effectiveUserId)),
        AsyncStorage.getItem(getSpendingAndNetWorthPrefsKey(effectiveUserId)),
      ]);

      let localPrefs: LocalSpendingAndNetWorthPrefs = {};
      if (cachedSpendingNwRaw) {
        try {
          localPrefs = JSON.parse(cachedSpendingNwRaw) || {};
        } catch {}
      }
      const excludedSpendingCategories = Array.isArray(localPrefs.excludedSpendingCategories)
        ? localPrefs.excludedSpendingCategories
        : [];
      const excludedSpendingTxIds = Array.isArray(localPrefs.excludedSpendingTxIds)
        ? localPrefs.excludedSpendingTxIds
        : [];
      const netWorthExcludedAccountIds = Array.isArray(localPrefs.netWorthExcludedAccountIds)
        ? localPrefs.netWorthExcludedAccountIds
        : [];
      const netWorthExcludeLent = Boolean(localPrefs.netWorthExcludeLent);
      const netWorthExcludeBorrowed = Boolean(localPrefs.netWorthExcludeBorrowed);

      let parsedCustomCats: string[] | null = null;
      if (cachedCats) {
        try {
          const parsedCats = JSON.parse(cachedCats);
          if (Array.isArray(parsedCats)) {
            parsedCustomCats = parsedCats;
          }
        } catch {}
      }

      let parsedDeletedCats: string[] = [];
      if (cachedDeleted) {
        try {
          const parsed = JSON.parse(cachedDeleted);
          if (Array.isArray(parsed)) {
            parsedDeletedCats = parsed;
          }
        } catch {}
      }

      let parsedIncomeCats: string[] | null = null;
      if (cachedIncomeCats) {
        try {
          const parsed = JSON.parse(cachedIncomeCats);
          if (Array.isArray(parsed)) parsedIncomeCats = parsed;
        } catch {}
      }

      let parsedDeletedIncomeCats: string[] = [];
      if (cachedDeletedIncome) {
        try {
          const parsed = JSON.parse(cachedDeletedIncome);
          if (Array.isArray(parsed)) parsedDeletedIncomeCats = parsed;
        } catch {}
      }
      const incomeCategories = mergeIncomeCategoriesWithDefaults(parsedIncomeCats, parsedDeletedIncomeCats);

      let orderIds: string[] | null = null;
      if (cachedOrder) {
        try {
          orderIds = JSON.parse(cachedOrder);
        } catch {}
      }

      if (cached) {
        const parsed = JSON.parse(cached);

        const metaMap = await loadAllAccountMetadata(effectiveUserId);
        const rawAccounts = ((parsed.accounts || []) as Account[]).filter(
          (a) => a.user_id === effectiveUserId
        );
        const accountsWithMeta = rawAccounts.map((acc) => applyAccountMeta(acc, metaMap[acc.id]));
        const { accounts: reconciledCachedAccounts } = stripCompletedCalibrations(accountsWithMeta);
        const accounts = sortAccountsByOrder(deduplicateAccounts(reconciledCachedAccounts), orderIds);

        const rawTransactions = deduplicateTransactions(
          ((parsed.transactions || []) as Transaction[]).filter(
            (t) => t.user_id === effectiveUserId
          )
        );
        const borrows = ((parsed.borrows || []) as Borrow[]).filter(
          (b) => b.user_id === effectiveUserId
        );
        const loans = ((parsed.loans || []) as Loan[]).filter(
          (l) => l.user_id === effectiveUserId
        );
        const loanPayments = ((parsed.loanPayments || []) as LoanPayment[]).filter(
          (lp) => lp.user_id === effectiveUserId
        );
        const monthlySnapshots = ((parsed.monthlySnapshots || []) as MonthlySnapshot[]).filter(
          (ms) => ms.user_id === effectiveUserId
        );
        await loadTransactionTimeMeta(effectiveUserId);
        const transactions = hydrateTransactions(rawTransactions, borrows, loans, loanPayments);
        const budgets = ((parsed.budgets || []) as Budget[]).filter(
          (bg) => bg.user_id === effectiveUserId
        );

        const categories = mergeCategoriesWithDefaults(
          parsedCustomCats,
          rawTransactions,
          budgets,
          parsedCustomCats ? null : get().categories,
          parsedDeletedCats
        );

        set({
          accounts,
          transactions,
          borrows,
          loans,
          loanPayments,
          monthlySnapshots,
          budgets,
          budgetSummaries: recomputeSummarySpentExcludingTransfers(
            parsed.budgetSummaries || [],
            transactions,
            getCurrentMonthString(),
            {
              excludedCategories: excludedSpendingCategories,
              excludedTxIds: excludedSpendingTxIds,
            }
          ),
          categories,
          incomeCategories,
          excludedSpendingCategories,
          excludedSpendingTxIds,
          netWorthExcludedAccountIds,
          netWorthExcludeLent,
          netWorthExcludeBorrowed,
          selectedMonth: getCurrentMonthString(),
          isInitialLoading: false,
        });

        AsyncStorage.setItem(
          getCategoriesKey(effectiveUserId),
          JSON.stringify(categories)
        ).catch(() => {});
        AsyncStorage.setItem(
          getIncomeCategoriesKey(effectiveUserId),
          JSON.stringify(incomeCategories)
        ).catch(() => {});
      } else {
        const categories = mergeCategoriesWithDefaults(
          parsedCustomCats,
          [],
          [],
          parsedCustomCats ? null : get().categories,
          parsedDeletedCats
        );

        set({
          accounts: [],
          transactions: [],
          borrows: [],
          budgets: [],
          budgetSummaries: [],
          categories,
          incomeCategories,
          excludedSpendingCategories,
          excludedSpendingTxIds,
          netWorthExcludedAccountIds,
          netWorthExcludeLent,
          netWorthExcludeBorrowed,
          selectedMonth: getCurrentMonthString(),
          isInitialLoading: false,
        });

        AsyncStorage.setItem(
          getCategoriesKey(effectiveUserId),
          JSON.stringify(categories)
        ).catch(() => {});
        AsyncStorage.setItem(
          getIncomeCategoriesKey(effectiveUserId),
          JSON.stringify(incomeCategories)
        ).catch(() => {});
      }
    } catch {
      set({ isInitialLoading: false });
    }
  },

  addCategory: (category: string) => {
    const trimmed = category.trim();
    if (!trimmed || isReservedTransferCategory(trimmed)) return;
    const current = get().categories;
    if (current.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return;
    const updated = [...current, trimmed];
    set({ categories: updated });
    const userId = get().currentUserId;
    AsyncStorage.setItem(getCategoriesKey(userId), JSON.stringify(updated)).catch(() => {});
    // Unmark from deleted categories blacklist if previously deleted
    AsyncStorage.getItem(getDeletedCategoriesKey(userId)).then((stored) => {
      if (stored) {
        try {
          const list: string[] = JSON.parse(stored);
          const filtered = list.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
          AsyncStorage.setItem(getDeletedCategoriesKey(userId), JSON.stringify(filtered)).catch(() => {});
          if (userId && !isGuestUser(userId)) {
            patchProfilePreferencesSafe(supabase, userId, { categories: updated, deleted_categories: filtered }).catch(() => {});
          }
        } catch {}
      } else if (userId && !isGuestUser(userId)) {
        patchProfilePreferencesSafe(supabase, userId, { categories: updated }).catch(() => {});
      }
    }).catch(() => {});
  },

  updateCategory: async (oldCategory: string, newCategory: string) => {
    const trimmed = newCategory.trim();
    if (!trimmed || trimmed.toLowerCase() === oldCategory.toLowerCase()) return { success: true };
    if (isReservedTransferCategory(trimmed)) {
      return { success: false, error: `${trimmed} is a reserved transfer category` };
    }

    const state = get();
    const current = state.categories;
    const updatedCategories = current.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );

    // Update transactions in unlocked months
    const txsToUpdate: Transaction[] = [];
    const updatedTransactions = state.transactions.map((tx) => {
      if (tx.type === 'expense' && tx.category && tx.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const txMonth = (tx.date || '').substring(0, 7);
        const isLocked = state.isMonthLocked(txMonth);
        if (!isLocked) {
          txsToUpdate.push(tx);
          return { ...tx, category: trimmed };
        }
      }
      return tx;
    });

    // Update budgets in unlocked months
    const budgetsToUpdate: Budget[] = [];
    const updatedBudgets = state.budgets.map((b) => {
      if (b.category && b.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const bMonth = b.month || '';
        const isLocked = state.isMonthLocked(bMonth);
        if (!isLocked) {
          budgetsToUpdate.push(b);
          return { ...b, category: trimmed };
        }
      }
      return b;
    });

    const updatedSummaries = state.budgetSummaries.map((s) => {
      if (s.category && s.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const sMonth = s.month || '';
        const isLocked = state.isMonthLocked(sMonth);
        if (!isLocked) {
          return { ...s, category: trimmed };
        }
      }
      return s;
    });

    const updatedExcludedCategories = state.excludedSpendingCategories.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );

    set({
      categories: updatedCategories,
      excludedSpendingCategories: updatedExcludedCategories,
      transactions: updatedTransactions,
      budgets: updatedBudgets,
      budgetSummaries: recomputeSummarySpentExcludingTransfers(
        updatedSummaries,
        updatedTransactions,
        state.selectedMonth,
        {
          excludedCategories: updatedExcludedCategories,
          excludedTxIds: state.excludedSpendingTxIds,
        }
      ),
    });

    const userId = state.currentUserId;
    persistFinanceCache(get());
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: updatedExcludedCategories,
      excludedSpendingTxIds: get().excludedSpendingTxIds,
      netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
      netWorthExcludeLent: get().netWorthExcludeLent,
      netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
    });
    AsyncStorage.setItem(getCategoriesKey(userId), JSON.stringify(updatedCategories)).catch(() => {});
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        categories: updatedCategories,
        excluded_spending_categories: updatedExcludedCategories,
      }).catch(() => {});
    }

    // Remove oldCategory from deleted blacklist if it was there
    AsyncStorage.getItem(getDeletedCategoriesKey(userId)).then((stored) => {
      if (stored) {
        try {
          const list: string[] = JSON.parse(stored);
          const filtered = list.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
          AsyncStorage.setItem(getDeletedCategoriesKey(userId), JSON.stringify(filtered)).catch(() => {});
        } catch {}
      }
    }).catch(() => {});

    // Update learned merchant rules
    try {
      const rulesStore = useMerchantRulesStore.getState();
      const rulesToUpdate = rulesStore.rules.filter(
        (r) => r.category.toLowerCase() === oldCategory.toLowerCase()
      );
      for (const r of rulesToUpdate) {
        rulesStore.updateRuleCategory(r.merchant_name, trimmed).catch(() => {});
      }
    } catch {}

    if (isGuestUser(userId) || !userId) {
      return { success: true };
    }

    try {
      if (txsToUpdate.length > 0) {
        const txIds = txsToUpdate.map((t) => t.id);
        await supabase
          .from('transactions')
          .update({ category: trimmed })
          .in('id', txIds);
      }

      if (budgetsToUpdate.length > 0) {
        const budgetIds = budgetsToUpdate.map((b) => b.id);
        await supabase
          .from('budgets')
          .update({ category: trimmed })
          .in('id', budgetIds);
      }

      return { success: true };
    } catch (err: any) {
      console.warn('[updateCategory] Supabase sync error:', err.message);
      return { success: true };
    }
  },

  reorderCategories: (categories: string[]) => {
    set({ categories });
    const userId = get().currentUserId;
    AsyncStorage.setItem(getCategoriesKey(userId), JSON.stringify(categories)).catch(() => {});
    persistFinanceCache(get());
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, { categories }).catch(() => {});
    }
  },

  resetCategoriesToDefault: () => {
    const defaults = [...DEFAULT_STUDENT_CATEGORIES];
    const defaultSet = new Set(defaults.map((d) => d.toLowerCase()));
    const nextExcluded = get().excludedSpendingCategories.filter((c) =>
      defaultSet.has(c.trim().toLowerCase())
    );
    set((state) => ({
      categories: defaults,
      excludedSpendingCategories: nextExcluded,
      budgetSummaries: recomputeSummarySpentExcludingTransfers(
        state.budgetSummaries,
        state.transactions,
        state.selectedMonth,
        {
          excludedCategories: nextExcluded,
          excludedTxIds: state.excludedSpendingTxIds,
        }
      ),
    }));
    const userId = get().currentUserId;
    AsyncStorage.removeItem(getCategoriesKey(userId)).catch(() => {});
    AsyncStorage.removeItem(getDeletedCategoriesKey(userId)).catch(() => {});
    persistFinanceCache(get());
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: nextExcluded,
      excludedSpendingTxIds: get().excludedSpendingTxIds,
      netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
      netWorthExcludeLent: get().netWorthExcludeLent,
      netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
    });
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        categories: defaults,
        deleted_categories: [],
        excluded_spending_categories: nextExcluded,
      }).catch(() => {});
    }
  },

  removeCategory: async (category: string) => {
    const cleanTarget = category.trim();
    if (!cleanTarget) return { success: false, error: 'Category name is required' };

    // Prevent deleting the catch-all fallback category
    if (cleanTarget.toLowerCase() === 'other' || cleanTarget.toLowerCase() === 'others') {
      return { success: false, error: 'The fallback category cannot be deleted' };
    }

    const state = get();
    // Fallback category for reassignment (prefer existing 'Others' if user uses that, else 'Other')
    const existingFallback = state.categories.find(
      (c) => c.toLowerCase() === 'others' || c.toLowerCase() === 'other'
    );
    const fallbackCat = existingFallback || 'Other';

    // 1. Remove deleted category from categories list, ensure fallbackCat is present
    let updatedCategories = state.categories.filter(
      (c) => c.toLowerCase() !== cleanTarget.toLowerCase()
    );
    if (!updatedCategories.some((c) => c.toLowerCase() === fallbackCat.toLowerCase())) {
      updatedCategories.push(fallbackCat);
    }

    // 2. Identify transactions to reassign:
    // ONLY reassign transactions in unlocked / current / future months!
    // Transactions in past locked months ("past month means locked") MUST retain their category!
    const txsToUpdate: Transaction[] = [];
    const updatedTransactions = state.transactions.map((tx) => {
      if (tx.type === 'expense' && tx.category && tx.category.trim().toLowerCase() === cleanTarget.toLowerCase()) {
        const txMonth = (tx.date || '').substring(0, 7);
        const isLocked = state.isMonthLocked(txMonth);
        if (!isLocked) {
          txsToUpdate.push(tx);
          return {
            ...tx,
            category: fallbackCat,
          };
        }
      }
      return tx;
    });

    // 3. Clean up budgets for the deleted category in unlocked months
    const budgetsToDelete: Budget[] = [];
    const updatedBudgets = state.budgets.filter((b) => {
      if (b.category && b.category.trim().toLowerCase() === cleanTarget.toLowerCase()) {
        const bMonth = b.month || '';
        const isLocked = state.isMonthLocked(bMonth);
        if (!isLocked) {
          budgetsToDelete.push(b);
          return false;
        }
      }
      return true;
    });

    const updatedSummaries = state.budgetSummaries.filter((s) => {
      if (s.category && s.category.trim().toLowerCase() === cleanTarget.toLowerCase()) {
        const sMonth = s.month || '';
        const isLocked = state.isMonthLocked(sMonth);
        if (!isLocked) {
          return false;
        }
      }
      return true;
    });

    const updatedExcludedCategories = state.excludedSpendingCategories.filter(
      (c) => c.toLowerCase() !== cleanTarget.toLowerCase()
    );

    // 4. Update state optimistically
    set({
      categories: updatedCategories,
      excludedSpendingCategories: updatedExcludedCategories,
      transactions: updatedTransactions,
      budgets: updatedBudgets,
      budgetSummaries: recomputeSummarySpentExcludingTransfers(
        updatedSummaries,
        updatedTransactions,
        state.selectedMonth,
        {
          excludedCategories: updatedExcludedCategories,
          excludedTxIds: state.excludedSpendingTxIds,
        }
      ),
    });

    // 5. Persist to cache & storage
    const userId = state.currentUserId;
    persistFinanceCache(get());
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: updatedExcludedCategories,
      excludedSpendingTxIds: get().excludedSpendingTxIds,
      netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
      netWorthExcludeLent: get().netWorthExcludeLent,
      netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
    });
    AsyncStorage.setItem(getCategoriesKey(userId), JSON.stringify(updatedCategories)).catch(() => {});
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        categories: updatedCategories,
        excluded_spending_categories: updatedExcludedCategories,
      }).catch(() => {});
    }

    // Record in deleted categories blacklist
    AsyncStorage.getItem(getDeletedCategoriesKey(userId)).then((stored) => {
      const list: string[] = stored ? JSON.parse(stored) : [];
      if (!list.some((c) => c.toLowerCase() === cleanTarget.toLowerCase())) {
        list.push(cleanTarget.toLowerCase());
        AsyncStorage.setItem(getDeletedCategoriesKey(userId), JSON.stringify(list)).catch(() => {});
      }
      if (userId && !isGuestUser(userId)) {
        patchProfilePreferencesSafe(supabase, userId, { categories: updatedCategories, deleted_categories: list }).catch(() => {});
      }
    }).catch(() => {});

    // Update any learned merchant rules pointing to this category
    try {
      const rulesStore = useMerchantRulesStore.getState();
      const rulesToUpdate = rulesStore.rules.filter(
        (r) => r.category.toLowerCase() === cleanTarget.toLowerCase()
      );
      for (const r of rulesToUpdate) {
        rulesStore.updateRuleCategory(r.merchant_name, fallbackCat).catch(() => {});
      }
    } catch {}

    if (isGuestUser(userId) || !userId) {
      return { success: true };
    }

    // 6. Sync changes with Supabase
    try {
      if (txsToUpdate.length > 0) {
        const txIds = txsToUpdate.map((t) => t.id);
        await supabase
          .from('transactions')
          .update({ category: fallbackCat })
          .in('id', txIds);
      }

      if (budgetsToDelete.length > 0) {
        const budgetIds = budgetsToDelete.map((b) => b.id);
        await supabase
          .from('budgets')
          .delete()
          .in('id', budgetIds);
      }

      return { success: true };
    } catch (err: any) {
      console.warn('[removeCategory] Supabase sync error:', err.message);
      return { success: true };
    }
  },

  addIncomeCategory: (category: string) => {
    const trimmed = category.trim();
    if (!trimmed || isReservedTransferCategory(trimmed)) return;
    const current = get().incomeCategories;
    if (current.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return;
    const updated = [...current, trimmed];
    set({ incomeCategories: updated });
    const userId = get().currentUserId;
    AsyncStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(updated)).catch(() => {});
    AsyncStorage.getItem(getDeletedIncomeCategoriesKey(userId)).then((stored) => {
      if (stored) {
        try {
          const list: string[] = JSON.parse(stored);
          const filtered = list.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
          AsyncStorage.setItem(getDeletedIncomeCategoriesKey(userId), JSON.stringify(filtered)).catch(() => {});
          if (userId && !isGuestUser(userId)) {
            patchProfilePreferencesSafe(supabase, userId, {
              income_categories: updated,
              deleted_income_categories: filtered,
            }).catch(() => {});
          }
        } catch {}
      } else if (userId && !isGuestUser(userId)) {
        patchProfilePreferencesSafe(supabase, userId, { income_categories: updated }).catch(() => {});
      }
    }).catch(() => {});
  },

  updateIncomeCategory: async (oldCategory: string, newCategory: string) => {
    const trimmed = newCategory.trim();
    if (!trimmed || trimmed.toLowerCase() === oldCategory.toLowerCase()) return { success: true };
    if (isReservedTransferCategory(trimmed)) {
      return { success: false, error: `${trimmed} is a reserved transfer category` };
    }

    const state = get();
    const updatedCategories = state.incomeCategories.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );

    const txsToUpdate: Transaction[] = [];
    const updatedTransactions = state.transactions.map((tx) => {
      if (tx.type === 'income' && tx.category && tx.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const txMonth = (tx.date || '').substring(0, 7);
        if (!state.isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: trimmed };
        }
      }
      return tx;
    });

    set({
      incomeCategories: updatedCategories,
      transactions: updatedTransactions,
    });

    const userId = state.currentUserId;
    persistFinanceCache(get());
    AsyncStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(updatedCategories)).catch(() => {});
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, { income_categories: updatedCategories }).catch(() => {});
    }

    AsyncStorage.getItem(getDeletedIncomeCategoriesKey(userId)).then((stored) => {
      if (stored) {
        try {
          const list: string[] = JSON.parse(stored);
          const filtered = list.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
          AsyncStorage.setItem(getDeletedIncomeCategoriesKey(userId), JSON.stringify(filtered)).catch(() => {});
        } catch {}
      }
    }).catch(() => {});

    try {
      const rulesStore = useMerchantRulesStore.getState();
      const rulesToUpdate = rulesStore.rules.filter(
        (r) => r.transaction_type === 'income' && r.category.toLowerCase() === oldCategory.toLowerCase()
      );
      for (const r of rulesToUpdate) {
        rulesStore.updateRuleCategory(r.merchant_name, trimmed).catch(() => {});
      }
    } catch {}

    if (isGuestUser(userId) || !userId) return { success: true };

    try {
      if (txsToUpdate.length > 0) {
        await supabase
          .from('transactions')
          .update({ category: trimmed })
          .in('id', txsToUpdate.map((t) => t.id));
      }
      return { success: true };
    } catch (err: any) {
      console.warn('[updateIncomeCategory] Supabase sync error:', err.message);
      return { success: true };
    }
  },

  reorderIncomeCategories: (incomeCategories: string[]) => {
    set({ incomeCategories });
    const userId = get().currentUserId;
    AsyncStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(incomeCategories)).catch(() => {});
    persistFinanceCache(get());
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, { income_categories: incomeCategories }).catch(() => {});
    }
  },

  resetIncomeCategoriesToDefault: () => {
    const defaults = [...DEFAULT_INCOME_CATEGORIES_LIST];
    set({ incomeCategories: defaults });
    const userId = get().currentUserId;
    AsyncStorage.removeItem(getIncomeCategoriesKey(userId)).catch(() => {});
    AsyncStorage.removeItem(getDeletedIncomeCategoriesKey(userId)).catch(() => {});
    persistFinanceCache(get());
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        income_categories: defaults,
        deleted_income_categories: [],
      }).catch(() => {});
    }
  },

  toggleCategorySpendingVisibility: (category: string) => {
    const clean = category.trim();
    if (!clean || isReservedTransferCategory(clean)) return;
    const state = get();
    const exists = state.excludedSpendingCategories.some(
      (c) => c.trim().toLowerCase() === clean.toLowerCase()
    );
    const nextExcluded = exists
      ? state.excludedSpendingCategories.filter(
          (c) => c.trim().toLowerCase() !== clean.toLowerCase()
        )
      : [...state.excludedSpendingCategories, clean];

    set({
      excludedSpendingCategories: nextExcluded,
      budgetSummaries: recomputeSummarySpentExcludingTransfers(
        state.budgetSummaries,
        state.transactions,
        state.selectedMonth,
        {
          excludedCategories: nextExcluded,
          excludedTxIds: state.excludedSpendingTxIds,
        }
      ),
    });

    const userId = state.currentUserId;
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: nextExcluded,
      excludedSpendingTxIds: state.excludedSpendingTxIds,
      netWorthExcludedAccountIds: state.netWorthExcludedAccountIds,
      netWorthExcludeLent: state.netWorthExcludeLent,
      netWorthExcludeBorrowed: state.netWorthExcludeBorrowed,
    });
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        excluded_spending_categories: nextExcluded,
      }).catch(() => {});
    }
  },

  setCategoryExcludedFromSpending: (category: string, excluded: boolean) => {
    const clean = category.trim();
    if (!clean || isReservedTransferCategory(clean)) return;
    const state = get();
    const currentlyExcluded = state.excludedSpendingCategories.some(
      (c) => c.trim().toLowerCase() === clean.toLowerCase()
    );
    if (currentlyExcluded === excluded) return;
    get().toggleCategorySpendingVisibility(clean);
  },

  setAccountIncludedInNetWorth: (accountId: string, included: boolean) => {
    const state = get();
    const currentExcluded = state.netWorthExcludedAccountIds;
    const hasId = currentExcluded.includes(accountId);
    let nextExcluded = currentExcluded;
    if (included && hasId) {
      nextExcluded = currentExcluded.filter((id) => id !== accountId);
    } else if (!included && !hasId) {
      nextExcluded = [...currentExcluded, accountId];
    } else {
      return;
    }
    set({ netWorthExcludedAccountIds: nextExcluded });
    const userId = state.currentUserId;
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: state.excludedSpendingCategories,
      excludedSpendingTxIds: state.excludedSpendingTxIds,
      netWorthExcludedAccountIds: nextExcluded,
      netWorthExcludeLent: state.netWorthExcludeLent,
      netWorthExcludeBorrowed: state.netWorthExcludeBorrowed,
    });
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        net_worth_excluded_account_ids: nextExcluded,
      }).catch(() => {});
    }
  },

  setNetWorthFilter: (patch) => {
    const state = get();
    const nextExcludedAccountIds =
      patch.excludedAccountIds !== undefined
        ? patch.excludedAccountIds
        : state.netWorthExcludedAccountIds;
    const nextExcludeLent =
      patch.excludeLent !== undefined ? patch.excludeLent : state.netWorthExcludeLent;
    const nextExcludeBorrowed =
      patch.excludeBorrowed !== undefined ? patch.excludeBorrowed : state.netWorthExcludeBorrowed;

    set({
      netWorthExcludedAccountIds: nextExcludedAccountIds,
      netWorthExcludeLent: nextExcludeLent,
      netWorthExcludeBorrowed: nextExcludeBorrowed,
    });
    const userId = state.currentUserId;
    persistLocalSpendingAndNetWorthPrefs(userId, {
      excludedSpendingCategories: state.excludedSpendingCategories,
      excludedSpendingTxIds: state.excludedSpendingTxIds,
      netWorthExcludedAccountIds: nextExcludedAccountIds,
      netWorthExcludeLent: nextExcludeLent,
      netWorthExcludeBorrowed: nextExcludeBorrowed,
    });
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, {
        net_worth_excluded_account_ids: nextExcludedAccountIds,
        net_worth_exclude_lent: nextExcludeLent,
        net_worth_exclude_borrowed: nextExcludeBorrowed,
      }).catch(() => {});
    }
  },

  resetNetWorthFilters: () => {
    get().setNetWorthFilter({
      excludedAccountIds: [],
      excludeLent: false,
      excludeBorrowed: false,
    });
  },

  removeIncomeCategory: async (category: string) => {
    const cleanTarget = category.trim();
    if (!cleanTarget) return { success: false, error: 'Category name is required' };
    if (cleanTarget.toLowerCase() === 'other' || cleanTarget.toLowerCase() === 'others') {
      return { success: false, error: 'The fallback category cannot be deleted' };
    }

    const state = get();
    const existingFallback = state.incomeCategories.find(
      (c) => c.toLowerCase() === 'others' || c.toLowerCase() === 'other'
    );
    const fallbackCat = existingFallback || 'Other';

    const updatedCategories = state.incomeCategories.filter(
      (c) => c.toLowerCase() !== cleanTarget.toLowerCase()
    );
    if (!updatedCategories.some((c) => c.toLowerCase() === fallbackCat.toLowerCase())) {
      updatedCategories.push(fallbackCat);
    }

    const txsToUpdate: Transaction[] = [];
    const updatedTransactions = state.transactions.map((tx) => {
      if (tx.type === 'income' && tx.category && tx.category.trim().toLowerCase() === cleanTarget.toLowerCase()) {
        const txMonth = (tx.date || '').substring(0, 7);
        if (!state.isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: fallbackCat };
        }
      }
      return tx;
    });

    set({
      incomeCategories: updatedCategories,
      transactions: updatedTransactions,
    });

    const userId = state.currentUserId;
    persistFinanceCache(get());
    AsyncStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(updatedCategories)).catch(() => {});
    if (userId && !isGuestUser(userId)) {
      patchProfilePreferencesSafe(supabase, userId, { income_categories: updatedCategories }).catch(() => {});
    }

    AsyncStorage.getItem(getDeletedIncomeCategoriesKey(userId)).then((stored) => {
      const list: string[] = stored ? JSON.parse(stored) : [];
      if (!list.some((c) => c.toLowerCase() === cleanTarget.toLowerCase())) {
        list.push(cleanTarget.toLowerCase());
        AsyncStorage.setItem(getDeletedIncomeCategoriesKey(userId), JSON.stringify(list)).catch(() => {});
      }
      if (userId && !isGuestUser(userId)) {
        patchProfilePreferencesSafe(supabase, userId, {
          income_categories: updatedCategories,
          deleted_income_categories: list,
        }).catch(() => {});
      }
    }).catch(() => {});

    try {
      const rulesStore = useMerchantRulesStore.getState();
      const rulesToUpdate = rulesStore.rules.filter(
        (r) => r.transaction_type === 'income' && r.category.toLowerCase() === cleanTarget.toLowerCase()
      );
      for (const r of rulesToUpdate) {
        rulesStore.updateRuleCategory(r.merchant_name, fallbackCat).catch(() => {});
      }
    } catch {}

    if (isGuestUser(userId) || !userId) return { success: true };

    try {
      if (txsToUpdate.length > 0) {
        await supabase
          .from('transactions')
          .update({ category: fallbackCat })
          .in('id', txsToUpdate.map((t) => t.id));
      }
      return { success: true };
    } catch (err: any) {
      console.warn('[removeIncomeCategory] Supabase sync error:', err.message);
      return { success: true };
    }
  },

  fetchInitialData: async (userId: string) => {
    const month = getCurrentMonthString();
    set({ currentUserId: userId, selectedMonth: month });
    if (isGuestUser(userId)) {
      await get().loadCachedData(userId);
      set({ isInitialLoading: false, syncStatus: 'synced', lastSyncedAt: new Date().toISOString() });
      return;
    }

    try {

      const [
        accountsRes,
        txRes,
        borrowsRes,
        loansRes,
        paymentsRes,
        budgetsRes,
        summaryRes,
        snapshotsRes,
        cachedOrder,
        cachedCats,
        cachedDeleted,
        cachedIncomeCats,
        cachedDeletedIncome,
        cachedSpendingNwRaw,
        profilePrefs,
        remoteAiOverviews,
      ] = await Promise.all([
        supabase
          .from('accounts')
          .select('*')
          .eq('user_id', userId)
          .order('name', { ascending: true }),
        supabase
          .from('transactions')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(150),
        supabase
          .from('borrows')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: false }),
        supabase
          .from('loans')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('loan_payments')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('budgets')
          .select('*')
          .eq('user_id', userId)
          .eq('month', month),
        supabase
          .from('v_budget_summary')
          .select('*')
          .eq('user_id', userId)
          .eq('month', month),
        isSchemaCapabilityMissing(supabase, 'monthly_snapshots')
          ? Promise.resolve({ data: null, error: null })
          : supabase
              .from('monthly_snapshots')
              .select('*')
              .eq('user_id', userId)
              .order('month', { ascending: false }),
        AsyncStorage.getItem(getAccountOrderKey(userId)),
        AsyncStorage.getItem(getCategoriesKey(userId)),
        AsyncStorage.getItem(getDeletedCategoriesKey(userId)),
        AsyncStorage.getItem(getIncomeCategoriesKey(userId)),
        AsyncStorage.getItem(getDeletedIncomeCategoriesKey(userId)),
        AsyncStorage.getItem(getSpendingAndNetWorthPrefsKey(userId)),
        fetchProfilePreferencesSafe(supabase, userId),
        fetchAiOverviewsSafe(supabase, userId),
      ]);

      let localSpendingNwPrefs: LocalSpendingAndNetWorthPrefs = {};
      if (cachedSpendingNwRaw) {
        try {
          localSpendingNwPrefs = JSON.parse(cachedSpendingNwRaw) || {};
        } catch {}
      }
      const excludedSpendingCategories = Array.isArray(profilePrefs?.excluded_spending_categories)
        ? profilePrefs.excluded_spending_categories
        : Array.isArray(localSpendingNwPrefs.excludedSpendingCategories)
        ? localSpendingNwPrefs.excludedSpendingCategories
        : [];
      const excludedSpendingTxIds = Array.isArray(profilePrefs?.excluded_spending_tx_ids)
        ? profilePrefs.excluded_spending_tx_ids
        : Array.isArray(localSpendingNwPrefs.excludedSpendingTxIds)
        ? localSpendingNwPrefs.excludedSpendingTxIds
        : [];
      const netWorthExcludedAccountIds = Array.isArray(profilePrefs?.net_worth_excluded_account_ids)
        ? profilePrefs.net_worth_excluded_account_ids
        : Array.isArray(localSpendingNwPrefs.netWorthExcludedAccountIds)
        ? localSpendingNwPrefs.netWorthExcludedAccountIds
        : [];
      const netWorthExcludeLent =
        typeof profilePrefs?.net_worth_exclude_lent === 'boolean'
          ? profilePrefs.net_worth_exclude_lent
          : Boolean(localSpendingNwPrefs.netWorthExcludeLent);
      const netWorthExcludeBorrowed =
        typeof profilePrefs?.net_worth_exclude_borrowed === 'boolean'
          ? profilePrefs.net_worth_exclude_borrowed
          : Boolean(localSpendingNwPrefs.netWorthExcludeBorrowed);

      let orderIds: string[] | null = null;
      if (profilePrefs?.account_order && Array.isArray(profilePrefs.account_order)) {
        orderIds = profilePrefs.account_order;
      } else if (cachedOrder) {
        try {
          orderIds = JSON.parse(cachedOrder);
        } catch {}
      }

      let parsedCustomCats: string[] | null = null;
      if (profilePrefs?.categories && Array.isArray(profilePrefs.categories) && profilePrefs.categories.length > 0) {
        parsedCustomCats = profilePrefs.categories;
      } else if (cachedCats) {
        try {
          const parsed = JSON.parse(cachedCats);
          if (Array.isArray(parsed)) {
            parsedCustomCats = parsed;
          }
        } catch {}
      }

      let parsedDeletedCats: string[] = [];
      if (profilePrefs?.deleted_categories && Array.isArray(profilePrefs.deleted_categories)) {
        parsedDeletedCats = profilePrefs.deleted_categories;
      } else if (cachedDeleted) {
        try {
          const parsed = JSON.parse(cachedDeleted);
          if (Array.isArray(parsed)) {
            parsedDeletedCats = parsed;
          }
        } catch {}
      }

      let parsedIncomeCats: string[] | null = null;
      if (profilePrefs?.income_categories && Array.isArray(profilePrefs.income_categories) && profilePrefs.income_categories.length > 0) {
        parsedIncomeCats = profilePrefs.income_categories;
      } else if (cachedIncomeCats) {
        try {
          const parsed = JSON.parse(cachedIncomeCats);
          if (Array.isArray(parsed)) parsedIncomeCats = parsed;
        } catch {}
      }

      let parsedDeletedIncomeCats: string[] = [];
      if (profilePrefs?.deleted_income_categories && Array.isArray(profilePrefs.deleted_income_categories)) {
        parsedDeletedIncomeCats = profilePrefs.deleted_income_categories;
      } else if (cachedDeletedIncome) {
        try {
          const parsed = JSON.parse(cachedDeletedIncome);
          if (Array.isArray(parsed)) parsedDeletedIncomeCats = parsed;
        } catch {}
      }

      const localMetaMap = await loadAllAccountMetadata(userId);
      const remoteMetaMap = profilePrefs?.account_meta || {};
      const metaMap = mergeAccountMetaMaps(localMetaMap, remoteMetaMap);
      const rawAccounts = (accountsRes.data as Account[]) || [];
      const accountsWithMeta = rawAccounts.map((acc) => applyAccountMeta(acc, metaMap[acc.id]));
      const { accounts: reconciledAccounts, clearedIds: initialClearedIds } =
        stripCompletedCalibrations(accountsWithMeta);
      const accounts = sortAccountsByOrder(deduplicateAccounts(reconciledAccounts), orderIds);
      const rawTransactions = deduplicateTransactions((txRes.data as Transaction[]) || []);
      const borrows = (borrowsRes.data as Borrow[]) || [];
      const loans = (!loansRes.error && (loansRes.data as Loan[])) || [];
      const loanPayments = (!paymentsRes.error && (paymentsRes.data as LoanPayment[])) || [];
      await loadTransactionTimeMeta(userId);
      const excludedTxIdSet = new Set(excludedSpendingTxIds);
      const hydratedTransactions = hydrateTransactions(rawTransactions, borrows, loans, loanPayments);
      const transactions = hydratedTransactions.map((tx) =>
        tx.exclude_from_spending || excludedTxIdSet.has(tx.id)
          ? { ...tx, exclude_from_spending: true }
          : tx
      );
      let budgets = (budgetsRes.data as Budget[]) || [];
      let budgetSummaries = (summaryRes.data as BudgetSummary[]) || [];

      const categories = mergeCategoriesWithDefaults(
        parsedCustomCats,
        rawTransactions,
        budgets,
        parsedCustomCats ? null : get().categories,
        parsedDeletedCats
      );

      const incomeCategories = mergeIncomeCategoriesWithDefaults(
        parsedIncomeCats,
        parsedDeletedIncomeCats
      );

      // Auto-carry budget limits if current month budgets are empty
      if (budgets.length === 0 && month >= getCurrentMonthString()) {
        const [curY, curM] = month.split('-').map(Number);
        const prevMonthDate = new Date(curY, curM - 2, 1);
        const prevMonthStr = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;

        const { data: prevBudgets } = await supabase
          .from('budgets')
          .select('*')
          .eq('user_id', userId)
          .eq('month', prevMonthStr);

        if (prevBudgets && prevBudgets.length > 0) {
          const activeCategoriesSet = new Set(categories.map((c) => c.toLowerCase()));
          const validPrevBudgets = prevBudgets.filter(
            (pb) => !pb.category || activeCategoriesSet.has(pb.category.toLowerCase())
          );

          if (validPrevBudgets.length > 0) {
            const toInsert = validPrevBudgets.map((pb) => ({
              user_id: userId,
              category: pb.category,
              monthly_limit: pb.monthly_limit,
              month: month,
            }));

            const { data: inserted, error: insErr } = await supabase
              .from('budgets')
              .insert(toInsert)
              .select();

            if (!insErr && inserted) {
              budgets = inserted as Budget[];
              const { data: refSummary } = await supabase
                .from('v_budget_summary')
                .select('*')
                .eq('user_id', userId)
                .eq('month', month);
              if (refSummary) {
                budgetSummaries = refSummary as BudgetSummary[];
              }
            }
          }
        }
      }

      const monthlySnapshots =
        !snapshotsRes.error && snapshotsRes.data
          ? (snapshotsRes.data as MonthlySnapshot[])
          : get().monthlySnapshots || [];

      set({
        accounts,
        transactions,
        borrows,
        loans,
        loanPayments,
        monthlySnapshots,
        budgets,
        budgetSummaries: recomputeSummarySpentExcludingTransfers(
          budgetSummaries,
          transactions,
          month,
          {
            excludedCategories: excludedSpendingCategories,
            excludedTxIds: excludedSpendingTxIds,
          }
        ),
        categories,
        incomeCategories,
        excludedSpendingCategories,
        excludedSpendingTxIds,
        netWorthExcludedAccountIds,
        netWorthExcludeLent,
        netWorthExcludeBorrowed,
        aiOverviews: { ...get().aiOverviews, ...(remoteAiOverviews || {}) },
        isInitialLoading: false,
        syncStatus: 'synced',
        lastSyncedAt: new Date().toISOString(),
      });

      persistLocalSpendingAndNetWorthPrefs(userId, {
        excludedSpendingCategories,
        excludedSpendingTxIds,
        netWorthExcludedAccountIds,
        netWorthExcludeLent,
        netWorthExcludeBorrowed,
      });

      if (initialClearedIds.length > 0) {
        persistClearedCalibrations(initialClearedIds, accounts, userId);
      }

      if (profilePrefs) {
        useSettingsStore.getState().applySyncedPreferences(profilePrefs);
      }

      // Mirror remote AI overviews to per-month local AsyncStorage cache
      if (remoteAiOverviews) {
        for (const [m, entry] of Object.entries(remoteAiOverviews)) {
          AsyncStorage.setItem(
            `@finance_ai_overview_${m}`,
            JSON.stringify({ month: m, text: entry.text, generatedAt: entry.generatedAt })
          ).catch(() => {});
        }
      }

      AsyncStorage.setItem(
        getCategoriesKey(userId),
        JSON.stringify(categories)
      ).catch(() => {});
      AsyncStorage.setItem(
        getIncomeCategoriesKey(userId),
        JSON.stringify(incomeCategories)
      ).catch(() => {});
      AsyncStorage.setItem(
        getDeletedIncomeCategoriesKey(userId),
        JSON.stringify(parsedDeletedIncomeCats)
      ).catch(() => {});

      AsyncStorage.setItem(
        getStorageKey(userId),
        JSON.stringify({
          accounts,
          transactions,
          borrows,
          loans,
          loanPayments,
          monthlySnapshots,
          budgets,
          budgetSummaries,
        })
      ).catch(() => {});

      // Dev-only audit comparing legacy borrows vs new loans (runs under __DEV__ only, zero writes)
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        compareBorrowsVsLoansAudit(borrows, loans, loanPayments, accounts);
      }

      // Confirm fetchLoans is called on startup
      await get().fetchLoans();
    } catch (err: any) {
      set({
        isInitialLoading: false,
        syncStatus: 'error',
        inlineError: `Network error loading data: ${err.message || 'Check connection'}`,
      });
    }
  },

  subscribeRealtime: (userId: string) => {
    if (isGuestUser(userId)) return;
    try {
      supabase.removeAllChannels();
    } catch {}

    const channel = supabase
      .channel(`realtime_finance_${userId}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'accounts', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().accounts;
          if (payload.eventType === 'INSERT') {
            const newAcc = payload.new as Account;
            if (current.some((a) => a.id === newAcc.id)) return;

            // Check if there is an optimistic temp account matching name and type
            const tempMatch = current.find(
              (a) => a.id.startsWith('temp_acc_') && a.name === newAcc.name && a.type === newAcc.type
            );
            if (tempMatch) {
              set({
                accounts: deduplicateAccounts(
                  current.map((a) =>
                    a.id === tempMatch.id
                      ? {
                          ...tempMatch,
                          ...newAcc,
                          billing_cycle_day: tempMatch.billing_cycle_day ?? newAcc.billing_cycle_day ?? null,
                          payment_due_day: tempMatch.payment_due_day ?? newAcc.payment_due_day ?? null,
                          current_statement_billed_due:
                            tempMatch.current_statement_billed_due ?? newAcc.current_statement_billed_due ?? null,
                          calibrated_balance:
                            newAcc.calibrated_balance !== undefined
                              ? newAcc.calibrated_balance
                              : tempMatch.calibrated_balance ?? null,
                          calibrated_at:
                            newAcc.calibrated_at !== undefined
                              ? newAcc.calibrated_at
                              : tempMatch.calibrated_at ?? null,
                          bank_preset: tempMatch.bank_preset ?? newAcc.bank_preset ?? null,
                          card_issuer: tempMatch.card_issuer ?? newAcc.card_issuer ?? null,
                          custom_icon: tempMatch.custom_icon ?? newAcc.custom_icon ?? null,
                          custom_color: tempMatch.custom_color ?? newAcc.custom_color ?? null,
                        }
                      : a
                  )
                ),
              });
              persistFinanceCache(get());
            } else {
              set({ accounts: deduplicateAccounts([...current, newAcc]) });
              persistFinanceCache(get());
            }
          } else if (payload.eventType === 'UPDATE') {
            const updatedAcc = payload.new as Account;
            const meta = inMemoryAccountMetadata[updatedAcc.id] || {};
            set((state) => {
              const existingAcc = state.accounts.find((a) => a.id === updatedAcc.id);
              const mapped = state.accounts.map((a) => {
                if (a.id !== updatedAcc.id) return a;
                return mergeAccountMetadataPreferRemote(updatedAcc, meta, existingAcc ?? a);
              });
              const { accounts: reconciled } = stripCompletedCalibrations(mapped);
              return {
                accounts: deduplicateAccounts(reconciled),
              };
            });
            saveAccountMetadata(userId, updatedAcc.id, {
              ...(updatedAcc.billing_cycle_day !== undefined ? { billing_cycle_day: updatedAcc.billing_cycle_day } : {}),
              ...(updatedAcc.payment_due_day !== undefined ? { payment_due_day: updatedAcc.payment_due_day } : {}),
              ...(updatedAcc.current_statement_billed_due !== undefined ? { current_statement_billed_due: updatedAcc.current_statement_billed_due } : {}),
              ...(updatedAcc.current_statement_date !== undefined ? { current_statement_date: updatedAcc.current_statement_date } : {}),
              ...(updatedAcc.calibrated_balance !== undefined ? { calibrated_balance: updatedAcc.calibrated_balance } : {}),
              ...(updatedAcc.calibrated_at !== undefined ? { calibrated_at: updatedAcc.calibrated_at } : {}),
              ...(updatedAcc.bank_preset !== undefined ? { bank_preset: updatedAcc.bank_preset } : {}),
              ...(updatedAcc.card_issuer !== undefined ? { card_issuer: updatedAcc.card_issuer } : {}),
              ...(updatedAcc.custom_icon !== undefined ? { custom_icon: updatedAcc.custom_icon } : {}),
              ...(updatedAcc.custom_color !== undefined ? { custom_color: updatedAcc.custom_color } : {}),
            });
            persistFinanceCache(get());
          } else if (payload.eventType === 'DELETE') {
            const oldId = payload.old.id;
            set({ accounts: current.filter((a) => a.id !== oldId) });
            persistFinanceCache(get());
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${userId}` },
        async (payload) => {
          const current = get().transactions;
          if (payload.eventType === 'INSERT') {
            const rawNewTx = payload.new as Transaction;
            const exSet = new Set(get().excludedSpendingTxIds);
            const newTx: Transaction =
              rawNewTx.exclude_from_spending || exSet.has(rawNewTx.id)
                ? { ...rawNewTx, exclude_from_spending: true }
                : rawNewTx;
            const exists = current.some((t) => t.id === newTx.id);
            if (!exists) {
              const tempMatch = current.find(
                (t) =>
                  t.id.startsWith('temp_') &&
                  Number(t.amount) === Number(newTx.amount) &&
                  t.account_id === newTx.account_id &&
                  t.type === newTx.type &&
                  t.category === newTx.category
              );
              if (tempMatch) {
                set({
                  transactions: deduplicateTransactions(
                    current.map((t) => (t.id === tempMatch.id ? newTx : t))
                  ),
                });
              } else {
                set({ transactions: deduplicateTransactions([newTx, ...current]) });
              }
            }
          } else if (payload.eventType === 'UPDATE') {
            const rawUpdatedTx = payload.new as Transaction;
            const exSet = new Set(get().excludedSpendingTxIds);
            const updatedTx: Transaction =
              rawUpdatedTx.exclude_from_spending || exSet.has(rawUpdatedTx.id)
                ? { ...rawUpdatedTx, exclude_from_spending: true }
                : rawUpdatedTx;
            set({
              transactions: current.map((t) => (t.id === updatedTx.id ? updatedTx : t)),
            });
          } else if (payload.eventType === 'DELETE') {
            const oldId = payload.old.id;
            set({ transactions: current.filter((t) => t.id !== oldId) });
          }

          const month = get().selectedMonth;
          const { data } = await supabase
            .from('v_budget_summary')
            .select('*')
            .eq('user_id', userId)
            .eq('month', month);
          if (data) {
            const st = get();
            set({
              budgetSummaries: recomputeSummarySpentExcludingTransfers(
                data as BudgetSummary[],
                st.transactions,
                month,
                {
                  excludedCategories: st.excludedSpendingCategories,
                  excludedTxIds: st.excludedSpendingTxIds,
                }
              ),
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'borrows', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().borrows;
          if (payload.eventType === 'INSERT') {
            const newBorrow = payload.new as Borrow;
            if (!current.some((b) => b.id === newBorrow.id)) {
              set({ borrows: [newBorrow, ...current] });
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Borrow;
            set({
              borrows: current.map((b) => (b.id === updated.id ? updated : b)),
            });
          } else if (payload.eventType === 'DELETE') {
            const oldId = payload.old.id;
            set({ borrows: current.filter((b) => b.id !== oldId) });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'loans', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().loans || [];
          if (payload.eventType === 'INSERT') {
            const newLoan = payload.new as Loan;
            if (!current.some((l) => l.id === newLoan.id)) {
              set({ loans: [newLoan, ...current] });
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Loan;
            set({ loans: current.map((l) => (l.id === updated.id ? updated : l)) });
          } else if (payload.eventType === 'DELETE') {
            const oldId = payload.old.id;
            set({ loans: current.filter((l) => l.id !== oldId) });
          }
          persistFinanceCache(get());
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'loan_payments', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().loanPayments || [];
          if (payload.eventType === 'INSERT') {
            const newPayment = payload.new as LoanPayment;
            if (!current.some((lp) => lp.id === newPayment.id)) {
              set({ loanPayments: [newPayment, ...current] });
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as LoanPayment;
            set({ loanPayments: current.map((lp) => (lp.id === updated.id ? updated : lp)) });
          } else if (payload.eventType === 'DELETE') {
            const oldId = payload.old.id;
            set({ loanPayments: current.filter((lp) => lp.id !== oldId) });
          }
          persistFinanceCache(get());
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'budgets', filter: `user_id=eq.${userId}` },
        async (payload) => {
          const current = get().budgets;
          if (payload.eventType === 'INSERT') {
            set({ budgets: [...current, payload.new as Budget] });
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Budget;
            set({ budgets: current.map((b) => (b.id === updated.id ? updated : b)) });
          } else if (payload.eventType === 'DELETE') {
            set({ budgets: current.filter((b) => b.id !== payload.old.id) });
          }

          const month = get().selectedMonth;
          const { data } = await supabase
            .from('v_budget_summary')
            .select('*')
            .eq('user_id', userId)
            .eq('month', month);
          if (data) {
            const st = get();
            set({
              budgetSummaries: recomputeSummarySpentExcludingTransfers(
                data as BudgetSummary[],
                st.transactions,
                month,
                {
                  excludedCategories: st.excludedSpendingCategories,
                  excludedTxIds: st.excludedSpendingTxIds,
                }
              ),
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ai_overviews', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as any;
          if (payload.eventType === 'DELETE') {
            const oldMonth = (payload.old as any)?.month;
            if (oldMonth) {
              set((state) => {
                const next = { ...state.aiOverviews };
                delete next[oldMonth];
                return { aiOverviews: next };
              });
            }
            return;
          }
          if (row?.month && row?.content) {
            const entry = { text: row.content, generatedAt: row.generated_at || new Date().toISOString() };
            set((state) => ({
              aiOverviews: { ...state.aiOverviews, [row.month]: entry },
            }));
            AsyncStorage.setItem(
              `@finance_ai_overview_${row.month}`,
              JSON.stringify({ month: row.month, ...entry })
            ).catch(() => {});
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
        (payload) => {
          const prefs = (payload.new as any)?.preferences;
          if (!prefs || typeof prefs !== 'object') return;
          useSettingsStore.getState().applySyncedPreferences(prefs);
          if (Array.isArray(prefs.categories) && prefs.categories.length > 0) {
            set({ categories: prefs.categories });
            AsyncStorage.setItem(getCategoriesKey(userId), JSON.stringify(prefs.categories)).catch(() => {});
          }
          if (Array.isArray(prefs.deleted_income_categories)) {
            AsyncStorage.setItem(
              getDeletedIncomeCategoriesKey(userId),
              JSON.stringify(prefs.deleted_income_categories)
            ).catch(() => {});
          }
          if (Array.isArray(prefs.income_categories) && prefs.income_categories.length > 0) {
            const nextIncomeCats = mergeIncomeCategoriesWithDefaults(
              prefs.income_categories,
              Array.isArray(prefs.deleted_income_categories) ? prefs.deleted_income_categories : []
            );
            set({ incomeCategories: nextIncomeCats });
            AsyncStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(nextIncomeCats)).catch(() => {});
          }
          if (Array.isArray(prefs.account_order)) {
            AsyncStorage.setItem(getAccountOrderKey(userId), JSON.stringify(prefs.account_order)).catch(() => {});
            set((state) => ({
              accounts: sortAccountsByOrder(state.accounts, prefs.account_order),
            }));
          }
          if (prefs.account_meta && typeof prefs.account_meta === 'object') {
            for (const [accId, m] of Object.entries(prefs.account_meta)) {
              if (m && typeof m === 'object') {
                saveAccountMetadata(userId, accId, m as AccountMetadata);
              }
            }
            set((state) => {
              const mapped = state.accounts.map((acc) => {
                const m = prefs.account_meta[acc.id];
                if (!m) return acc;
                return { ...acc, ...m };
              });
              const { accounts: reconciled } = stripCompletedCalibrations(mapped);
              return { accounts: reconciled };
            });
          }
          if (
            Array.isArray(prefs.excluded_spending_categories) ||
            Array.isArray(prefs.excluded_spending_tx_ids) ||
            Array.isArray(prefs.net_worth_excluded_account_ids) ||
            typeof prefs.net_worth_exclude_lent === 'boolean' ||
            typeof prefs.net_worth_exclude_borrowed === 'boolean'
          ) {
            set((state) => {
              const nextExcludedCats = Array.isArray(prefs.excluded_spending_categories)
                ? prefs.excluded_spending_categories
                : state.excludedSpendingCategories;
              const nextExcludedTxIds = Array.isArray(prefs.excluded_spending_tx_ids)
                ? prefs.excluded_spending_tx_ids
                : state.excludedSpendingTxIds;
              const nextNwAccounts = Array.isArray(prefs.net_worth_excluded_account_ids)
                ? prefs.net_worth_excluded_account_ids
                : state.netWorthExcludedAccountIds;
              const nextNwLent =
                typeof prefs.net_worth_exclude_lent === 'boolean'
                  ? prefs.net_worth_exclude_lent
                  : state.netWorthExcludeLent;
              const nextNwBorrowed =
                typeof prefs.net_worth_exclude_borrowed === 'boolean'
                  ? prefs.net_worth_exclude_borrowed
                  : state.netWorthExcludeBorrowed;
              const exIdSet = new Set(nextExcludedTxIds);
              const nextTransactions = state.transactions.map((tx) => ({
                ...tx,
                exclude_from_spending: Boolean(tx.exclude_from_spending) || exIdSet.has(tx.id),
              }));
              persistLocalSpendingAndNetWorthPrefs(userId, {
                excludedSpendingCategories: nextExcludedCats,
                excludedSpendingTxIds: nextExcludedTxIds,
                netWorthExcludedAccountIds: nextNwAccounts,
                netWorthExcludeLent: nextNwLent,
                netWorthExcludeBorrowed: nextNwBorrowed,
              });
              return {
                excludedSpendingCategories: nextExcludedCats,
                excludedSpendingTxIds: nextExcludedTxIds,
                netWorthExcludedAccountIds: nextNwAccounts,
                netWorthExcludeLent: nextNwLent,
                netWorthExcludeBorrowed: nextNwBorrowed,
                transactions: nextTransactions,
                budgetSummaries: recomputeSummarySpentExcludingTransfers(
                  state.budgetSummaries,
                  nextTransactions,
                  state.selectedMonth,
                  {
                    excludedCategories: nextExcludedCats,
                    excludedTxIds: nextExcludedTxIds,
                  }
                ),
              };
            });
          }
          persistFinanceCache(get());
        }
      )
      .subscribe();

    set({ activeChannel: channel });
  },

  unsubscribeRealtime: () => {
    try {
      supabase.removeAllChannels();
    } catch {}
    set({ activeChannel: null });
  },

  addTransactionOptimistic: async (txData) => {
    const txMonth = (txData.date || '').slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Transactions cannot be added to past closed months.`
          : `Month ${txMonth} is locked. Please unlock the month with password before logging transactions.`,
      };
    }

    const tempId = `temp_${Date.now()}_${Math.random().toString(36).substring(7)}`;
    const optimisticTx: Transaction = {
      ...txData,
      id: tempId,
      transaction_time: txData.transaction_time ?? null,
      created_at: new Date().toISOString(),
    };
    if (txData.transaction_time) {
      saveTransactionTimeMeta(txData.user_id, tempId, txData.transaction_time);
    }

    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];
    const prevSummaries = [...get().budgetSummaries];

    const updatedAccounts = prevAccounts.map((acc) => {
      const meta = inMemoryAccountMetadata[acc.id];
      if (acc.id === txData.account_id) {
        let delta = 0;
        if (txData.type === 'income' || txData.type === 'borrow_taken') {
          delta = Number(txData.amount);
        } else if (txData.type === 'expense' || txData.type === 'borrow_given') {
          delta = -Number(txData.amount);
        }
        let nextBilled = acc.current_statement_billed_due ?? meta?.current_statement_billed_due ?? null;
        let nextStatementDate = acc.current_statement_date ?? meta?.current_statement_date ?? null;
        const bDay = acc.billing_cycle_day ?? meta?.billing_cycle_day;
        const pDay = acc.payment_due_day ?? meta?.payment_due_day;
        const currentStatementDate = bDay ? getCreditCardCycleDates(Number(bDay), pDay).statementDateStr : null;
        if (
          acc.type === 'credit_card' &&
          txData.type === 'income' &&
          txData.category === 'Credit Card Payment' &&
          nextBilled != null &&
          currentStatementDate &&
          nextStatementDate === currentStatementDate
        ) {
          nextBilled = Math.max(0, Number(nextBilled) - Number(txData.amount));
          saveAccountMetadata(acc.user_id, acc.id, {
            current_statement_billed_due: nextBilled,
            current_statement_date: nextStatementDate,
          });
        }
        return applyAccountMeta(
          {
            ...acc,
            current_balance: Number(acc.current_balance) + delta,
            current_statement_billed_due: nextBilled,
            current_statement_date: nextStatementDate,
          },
          meta
        );
      }
      return applyAccountMeta(acc, meta);
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    const state = get();
    const updatedTransactionsForNew = sortTransactionsNewestFirst([optimisticTx, ...prevTransactions]);
    const updatedSummaries = recomputeSummarySpentExcludingTransfers(
      prevSummaries,
      updatedTransactionsForNew,
      state.selectedMonth,
      {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: state.excludedSpendingTxIds,
      }
    );

    set({
      transactions: updatedTransactionsForNew,
      accounts: reconciledAccounts,
      budgetSummaries: updatedSummaries,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (txData.type === 'expense' && txData.category) {
      const cleanCat = txData.category.trim();
      if (
        cleanCat &&
        !isReservedTransferCategory(cleanCat) &&
        cleanCat.toLowerCase() !== 'uncategorized'
      ) {
        const currentCats = get().categories;
        if (!currentCats.some((c) => c.toLowerCase() === cleanCat.toLowerCase())) {
          get().addCategory(cleanCat);
        }
      }
    }

    if (isGuestUser(txData.user_id)) {
      return { success: true };
    }

    if (!useOfflineQueueStore.getState().isOnline) {
      await useOfflineQueueStore.getState().enqueue({
        userId: txData.user_id,
        entity: 'transaction',
        action: 'create',
        tempId,
        payload: { ...txData },
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, txData.user_id);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const { data, error } = await insertTransactionSafe(supabase, {
        user_id: txData.user_id,
        account_id: txData.account_id,
        type: txData.type,
        amount: txData.amount,
        category: txData.category,
        note: txData.note,
        date: txData.date,
        source: txData.source,
        transaction_time: txData.transaction_time,
        paid_by_friend: txData.paid_by_friend,
        friend_name: txData.friend_name,
        exclude_from_spending: txData.exclude_from_spending,
      });

      if (error) throw error;

      const rawRealTx = data as Transaction;
      const resolvedTime = rawRealTx.transaction_time ?? txData.transaction_time ?? null;
      if (resolvedTime) {
        saveTransactionTimeMeta(txData.user_id, rawRealTx.id, resolvedTime);
      }
      const isManuallyExcluded =
        Boolean(rawRealTx.exclude_from_spending) || txData.exclude_from_spending === true;
      const realTx: Transaction = {
        ...rawRealTx,
        transaction_time: resolvedTime,
        ...(isManuallyExcluded ? { exclude_from_spending: true } : {}),
      };
      if (isManuallyExcluded) {
        const curIds = get().excludedSpendingTxIds;
        if (!curIds.includes(realTx.id)) {
          const nextIds = [...curIds, realTx.id];
          set({ excludedSpendingTxIds: nextIds });
          persistLocalSpendingAndNetWorthPrefs(txData.user_id, {
            excludedSpendingCategories: get().excludedSpendingCategories,
            excludedSpendingTxIds: nextIds,
            netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
            netWorthExcludeLent: get().netWorthExcludeLent,
            netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
          });
          if (!isGuestUser(txData.user_id)) {
            patchProfilePreferencesSafe(supabase, txData.user_id, {
              excluded_spending_tx_ids: nextIds,
            }).catch(() => {});
          }
        }
      }
      set((state) => {
        const alreadyHasReal = state.transactions.some((t) => t.id === realTx.id);
        if (alreadyHasReal) {
          return {
            transactions: sortTransactionsNewestFirst(
              state.transactions.filter((t) => t.id !== tempId)
            ),
          };
        }
        return {
          transactions: sortTransactionsNewestFirst(
            deduplicateTransactions(
              state.transactions.map((t) => (t.id === tempId ? realTx : t))
            )
          ),
        };
      });

      persistClearedCalibrations(clearedIds, reconciledAccounts, txData.user_id);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: txData.user_id,
          entity: 'transaction',
          action: 'create',
          tempId,
          payload: { ...txData },
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, txData.user_id);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        transactions: prevTransactions,
        accounts: prevAccounts,
        budgetSummaries: prevSummaries,
        inlineError: `Could not save transaction: ${err.message || 'Network error'}. Changes rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  updateTransactionOptimistic: async (transactionId, updates) => {
    const prevTransactions = [...get().transactions];
    const oldTx = prevTransactions.find((t) => t.id === transactionId);
    if (!oldTx) return { success: false, error: 'Transaction not found' };

    const oldMonth = (oldTx.date || '').slice(0, 7);
    if (oldMonth && get().isMonthLocked(oldMonth)) {
      const lockStatus = getMonthLockStatus(oldMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${oldMonth} is permanently closed. Cannot edit historical records.`
          : `Month ${oldMonth} is locked. Please unlock the month with password first.`,
      };
    }

    if (updates.date) {
      const newMonth = updates.date.slice(0, 7);
      if (newMonth && get().isMonthLocked(newMonth)) {
        const lockStatus = getMonthLockStatus(newMonth);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Cannot move transaction to ${newMonth} because it is permanently closed.`
            : `Cannot move transaction to ${newMonth} because it is locked.`,
        };
      }
    }

    const newTx: Transaction = {
      ...oldTx,
      ...updates,
    };

    const prevAccounts = [...get().accounts];
    const prevSummaries = [...get().budgetSummaries];

    // Recompute account balances
    const updatedAccounts = prevAccounts.map((acc) => {
      let balance = Number(acc.current_balance);

      if (acc.id === oldTx.account_id) {
        if (oldTx.type === 'income' || oldTx.type === 'borrow_taken') {
          balance -= Number(oldTx.amount);
        } else if (oldTx.type === 'expense' || oldTx.type === 'borrow_given') {
          balance += Number(oldTx.amount);
        }
      }

      if (acc.id === newTx.account_id) {
        if (newTx.type === 'income' || newTx.type === 'borrow_taken') {
          balance += Number(newTx.amount);
        } else if (newTx.type === 'expense' || newTx.type === 'borrow_given') {
          balance -= Number(newTx.amount);
        }
      }

      return {
        ...acc,
        current_balance: balance,
      };
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    // Recompute budget summaries respecting exclusions
    const curState = get();
    let nextExcludedTxIds = curState.excludedSpendingTxIds;
    if ('exclude_from_spending' in updates) {
      if (updates.exclude_from_spending === true) {
        if (!nextExcludedTxIds.includes(transactionId)) {
          nextExcludedTxIds = [...nextExcludedTxIds, transactionId];
        }
      } else {
        nextExcludedTxIds = nextExcludedTxIds.filter((id) => id !== transactionId);
      }
    }
    const nextTransactionsList = prevTransactions.map((t) => (t.id === transactionId ? newTx : t));
    const updatedSummaries = recomputeSummarySpentExcludingTransfers(
      prevSummaries,
      nextTransactionsList,
      curState.selectedMonth,
      {
        excludedCategories: curState.excludedSpendingCategories,
        excludedTxIds: nextExcludedTxIds,
      }
    );

    const prevBorrows = [...get().borrows];
    const linkedBorrow = prevBorrows.find((b) => b.linked_transaction_id === transactionId);
    let updatedBorrows = prevBorrows;
    if (linkedBorrow) {
      updatedBorrows = prevBorrows.map((b) => {
        if (b.linked_transaction_id === transactionId) {
          return {
            ...b,
            amount: updates.amount !== undefined ? Number(updates.amount) : b.amount,
            date: updates.date || b.date,
            updated_at: new Date().toISOString(),
          };
        }
        return b;
      });
    }

    set({
      transactions: nextTransactionsList,
      accounts: reconciledAccounts,
      budgetSummaries: updatedSummaries,
      borrows: updatedBorrows,
      excludedSpendingTxIds: nextExcludedTxIds,
      inlineError: null,
    });
    persistFinanceCache(get());
    if ('exclude_from_spending' in updates) {
      persistLocalSpendingAndNetWorthPrefs(oldTx.user_id, {
        excludedSpendingCategories: curState.excludedSpendingCategories,
        excludedSpendingTxIds: nextExcludedTxIds,
        netWorthExcludedAccountIds: curState.netWorthExcludedAccountIds,
        netWorthExcludeLent: curState.netWorthExcludeLent,
        netWorthExcludeBorrowed: curState.netWorthExcludeBorrowed,
      });
      if (!isGuestUser(oldTx.user_id) && !transactionId.startsWith('temp_')) {
        patchProfilePreferencesSafe(supabase, oldTx.user_id, {
          excluded_spending_tx_ids: nextExcludedTxIds,
        }).catch(() => {});
      }
    }

    if (isGuestUser(oldTx.user_id)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldTx.user_id);
      return { success: true };
    }

    if (!useOfflineQueueStore.getState().isOnline || transactionId.startsWith('temp_')) {
      const validTxDbFields = [
        'account_id',
        'type',
        'amount',
        'category',
        'note',
        'date',
        'source',
        'transaction_time',
        'exclude_from_spending',
      ];
      const dbUpdates: Record<string, any> = {};
      for (const field of validTxDbFields) {
        if (field in updates) dbUpdates[field] = (updates as any)[field];
      }
      await useOfflineQueueStore.getState().enqueue({
        userId: oldTx.user_id,
        entity: 'transaction',
        action: 'update',
        targetId: transactionId,
        payload: dbUpdates,
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldTx.user_id);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const validTxDbFields = [
        'account_id',
        'type',
        'amount',
        'category',
        'note',
        'date',
        'source',
        'transaction_time',
        'exclude_from_spending',
      ];
      const dbUpdates: Record<string, any> = {};
      for (const field of validTxDbFields) {
        if (field in updates) {
          dbUpdates[field] = (updates as any)[field];
        }
      }

      const { data, error } = await updateTransactionSafe(supabase, transactionId, dbUpdates, {
        returnRow: true,
      });

      if (error) throw error;

      if (linkedBorrow && (updates.amount !== undefined || updates.date)) {
        const borrowDbUpdates: Record<string, any> = {
          updated_at: new Date().toISOString(),
        };
        if (updates.amount !== undefined) borrowDbUpdates.amount = Number(updates.amount);
        if (updates.date) borrowDbUpdates.date = updates.date;
        await supabase
          .from('borrows')
          .update(borrowDbUpdates)
          .eq('linked_transaction_id', transactionId);
      }

      if (data) {
        const returnedTx: Transaction = {
          ...(data as Transaction),
          paid_by_friend: newTx.paid_by_friend,
          friend_name: newTx.friend_name,
          exclude_from_spending:
            'exclude_from_spending' in updates
              ? Boolean(updates.exclude_from_spending)
              : Boolean((data as Transaction).exclude_from_spending) ||
                nextExcludedTxIds.includes(transactionId),
        };
        set((state) => ({
          transactions: state.transactions.map((t) => (t.id === transactionId ? returnedTx : t)),
        }));
        persistFinanceCache(get());
      }
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldTx.user_id);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        const validTxDbFields = [
          'account_id',
          'type',
          'amount',
          'category',
          'note',
          'date',
          'source',
          'transaction_time',
          'exclude_from_spending',
        ];
        const dbUpdates: Record<string, any> = {};
        for (const field of validTxDbFields) {
          if (field in updates) dbUpdates[field] = (updates as any)[field];
        }
        await useOfflineQueueStore.getState().enqueue({
          userId: oldTx.user_id,
          entity: 'transaction',
          action: 'update',
          targetId: transactionId,
          payload: dbUpdates,
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, oldTx.user_id);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        transactions: prevTransactions,
        accounts: prevAccounts,
        budgetSummaries: prevSummaries,
        borrows: prevBorrows,
        inlineError: `Could not update transaction: ${err.message || 'Network error'}. Changes rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  deleteTransactionOptimistic: async (transactionId) => {
    const prevTransactions = [...get().transactions];
    const targetTx = prevTransactions.find((t) => t.id === transactionId);
    if (!targetTx) return { success: false, error: 'Transaction not found' };

    const pairedSibling = findPairedInternalTransfer(targetTx, prevTransactions, get().accounts);
    if (pairedSibling) {
      const fromTx = targetTx.type === 'expense' ? targetTx : pairedSibling;
      const toTx = targetTx.type === 'income' ? targetTx : pairedSibling;
      return get().deleteTransferPair(fromTx.id, toTx.id);
    }

    const txMonth = (targetTx.date || '').slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Cannot delete historical records.`
          : `Month ${txMonth} is locked. Please unlock the month with password first.`,
      };
    }

    const prevAccounts = [...get().accounts];
    const prevSummaries = [...get().budgetSummaries];
    const prevBorrows = [...get().borrows];

    const isFriendPaidTx =
      Boolean(targetTx.paid_by_friend) ||
      Boolean(targetTx.note?.startsWith('[Paid by ')) ||
      prevBorrows.some(
        (b) =>
          b.linked_transaction_id === transactionId &&
          (b.type === 'borrowed' || b.person_name?.startsWith('[BORROWED]'))
      );
    const isBorrowTx =
      targetTx.type === 'borrow_given' ||
      targetTx.type === 'borrow_taken' ||
      prevBorrows.some((b) => b.linked_transaction_id === transactionId);

    // Revert account balance effect (only for transactions that actually altered account balances)
    const updatedAccounts = isFriendPaidTx
      ? prevAccounts
      : prevAccounts.map((acc) => {
          if (acc.id === targetTx.account_id) {
            let delta = 0;
            if (targetTx.type === 'income' || targetTx.type === 'borrow_taken') {
              delta = -Number(targetTx.amount);
            } else if (targetTx.type === 'expense' || targetTx.type === 'borrow_given') {
              delta = Number(targetTx.amount);
            }
            return {
              ...acc,
              current_balance: Number(acc.current_balance) + delta,
            };
          }
          return acc;
        });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    const curDelState = get();
    const nextTransactionsAfterDel = prevTransactions.filter((t) => t.id !== transactionId);
    const nextExcludedTxAfterDel = curDelState.excludedSpendingTxIds.filter((id) => id !== transactionId);
    const updatedSummaries = recomputeSummarySpentExcludingTransfers(
      prevSummaries,
      nextTransactionsAfterDel,
      curDelState.selectedMonth,
      {
        excludedCategories: curDelState.excludedSpendingCategories,
        excludedTxIds: nextExcludedTxAfterDel,
      }
    );

    const updatedBorrows = (isFriendPaidTx || isBorrowTx)
      ? prevBorrows.filter((b) => b.linked_transaction_id !== transactionId)
      : prevBorrows.map((b) =>
          b.linked_transaction_id === transactionId ? { ...b, linked_transaction_id: null } : b
        );

    set({
      transactions: nextTransactionsAfterDel,
      accounts: reconciledAccounts,
      budgetSummaries: updatedSummaries,
      borrows: updatedBorrows,
      excludedSpendingTxIds: nextExcludedTxAfterDel,
      inlineError: null,
    });
    persistFinanceCache(get());
    if (nextExcludedTxAfterDel.length !== curDelState.excludedSpendingTxIds.length) {
      persistLocalSpendingAndNetWorthPrefs(targetTx.user_id, {
        excludedSpendingCategories: curDelState.excludedSpendingCategories,
        excludedSpendingTxIds: nextExcludedTxAfterDel,
        netWorthExcludedAccountIds: curDelState.netWorthExcludedAccountIds,
        netWorthExcludeLent: curDelState.netWorthExcludeLent,
        netWorthExcludeBorrowed: curDelState.netWorthExcludeBorrowed,
      });
      if (!isGuestUser(targetTx.user_id) && !transactionId.startsWith('temp_')) {
        patchProfilePreferencesSafe(supabase, targetTx.user_id, {
          excluded_spending_tx_ids: nextExcludedTxAfterDel,
        }).catch(() => {});
      }
    }

    if (isGuestUser(targetTx.user_id)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, targetTx.user_id);
      return { success: true };
    }

    if (!useOfflineQueueStore.getState().isOnline || transactionId.startsWith('temp_')) {
      await useOfflineQueueStore.getState().enqueue({
        userId: targetTx.user_id,
        entity: 'transaction',
        action: 'delete',
        targetId: transactionId,
        payload: {},
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, targetTx.user_id);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      if (isFriendPaidTx || isBorrowTx) {
        await supabase.from('borrows').delete().eq('linked_transaction_id', transactionId);
      }
      const { error } = await supabase
        .from('transactions')
        .delete()
        .eq('id', transactionId);

      if (error) throw error;
      persistClearedCalibrations(clearedIds, reconciledAccounts, targetTx.user_id);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: targetTx.user_id,
          entity: 'transaction',
          action: 'delete',
          targetId: transactionId,
          payload: {},
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, targetTx.user_id);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        transactions: prevTransactions,
        accounts: prevAccounts,
        budgetSummaries: prevSummaries,
        borrows: prevBorrows,
        inlineError: `Could not delete transaction: ${err.message || 'Network error'}. Changes rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  toggleSettleBorrowOptimistic: async (borrowId: string) => {
    const prevBorrows = [...get().borrows];
    const targetBorrow = prevBorrows.find((b) => b.id === borrowId);
    if (!targetBorrow) return { success: false, error: 'Borrow entry not found' };

    const newStatus = targetBorrow.status === 'pending' ? 'settled' : 'pending';

    set({
      borrows: prevBorrows.map((b) => (b.id === borrowId ? { ...b, status: newStatus } : b)),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(targetBorrow.user_id)) {
      return { success: true };
    }

    try {
      const { error } = await supabase
        .from('borrows')
        .update({ status: newStatus, updated_at: new Date().toISOString() })
        .eq('id', borrowId);

      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        inlineError: `Failed to update borrow: ${err.message || 'Network error'}. Reverted.`,
      });
      return { success: false, error: err.message };
    }
  },

  addBorrowOptimistic: async (borrowData) => {
    const tempId = `temp_borrow_${Date.now()}`;
    const cleanName = borrowData.person_name.replace(/^\[(BORROWED|LENT)\]\s*/i, '').trim();
    const isBorrowed =
      borrowData.type === 'borrowed' ||
      borrowData.person_name.startsWith('[BORROWED]');
    const encodedPersonName = isBorrowed ? `[BORROWED] ${cleanName}` : `[LENT] ${cleanName}`;

    const optimisticBorrow: Borrow = {
      ...borrowData,
      person_name: encodedPersonName,
      type: isBorrowed ? 'borrowed' : 'lent',
      id: tempId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const prevBorrows = [...get().borrows];
    set({
      borrows: [optimisticBorrow, ...prevBorrows],
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(borrowData.user_id)) {
      return { success: true };
    }

    try {
      const { data, error } = await supabase
        .from('borrows')
        .insert({
          user_id: borrowData.user_id,
          person_name: encodedPersonName,
          amount: borrowData.amount,
          status: borrowData.status,
          linked_transaction_id: borrowData.linked_transaction_id,
          date: borrowData.date,
        })
        .select()
        .single();

      if (error) throw error;

      const savedBorrow = {
        ...(data as Borrow),
        type: isBorrowed ? ('borrowed' as const) : ('lent' as const),
      };

      set((state) => ({
        borrows: state.borrows.map((b) => (b.id === tempId ? savedBorrow : b)),
      }));

      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        inlineError: `Could not add borrow: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  settleBorrowWithTransactionOptimistic: async (params) => {
    if (inProgressSettleBorrowIds.has(params.borrowId)) {
      return { success: true };
    }
    inProgressSettleBorrowIds.add(params.borrowId);

    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const targetBorrow = prevBorrows.find((b) => b.id === params.borrowId);
    if (!targetBorrow) {
      inProgressSettleBorrowIds.delete(params.borrowId);
      return { success: false, error: 'Borrow entry not found' };
    }

    if (targetBorrow.status === 'settled') {
      inProgressSettleBorrowIds.delete(params.borrowId);
      return { success: true };
    }

    const { type, displayName } = parseBorrowDetails(targetBorrow, prevTransactions);
    const settleDate = params.date || new Date().toISOString().substring(0, 10);

    let optimisticTx: Transaction | null = null;
    let tempTxId: string | null = null;
    let updatedAccounts = prevAccounts;

    if (params.depositAccountId) {
      tempTxId = `temp_settle_tx_${Date.now()}`;
      // If Lent: money was returned to me -> income (credit to account)
      // If Borrowed: I repaid the debt -> expense (debit from account)
      const txType: TransactionType = type === 'lent' ? 'income' : 'expense';
      const txCategory = 'Repayment';
      const txNote =
        params.note?.trim() ||
        (type === 'lent'
          ? `Repayment received from ${displayName}`
          : `Repayment paid to ${displayName}`);

      optimisticTx = {
        id: tempTxId,
        user_id: targetBorrow.user_id,
        account_id: params.depositAccountId,
        type: txType,
        amount: targetBorrow.amount,
        category: txCategory,
        note: txNote,
        date: settleDate,
        friend_name: displayName,
        source: 'manual',
        created_at: new Date().toISOString(),
      };

      updatedAccounts = prevAccounts.map((acc) => {
        if (acc.id === params.depositAccountId) {
          const delta = txType === 'income' ? targetBorrow.amount : -targetBorrow.amount;
          return {
            ...acc,
            current_balance: Number(acc.current_balance) + delta,
          };
        }
        return acc;
      });
    }

    const updatedBorrows = prevBorrows.map((b) =>
      b.id === params.borrowId
        ? { ...b, status: 'settled' as BorrowStatus, updated_at: new Date().toISOString() }
        : b
    );

    set({
      borrows: updatedBorrows,
      transactions: optimisticTx ? [optimisticTx, ...prevTransactions] : prevTransactions,
      accounts: updatedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(targetBorrow.user_id)) {
      inProgressSettleBorrowIds.delete(params.borrowId);
      return { success: true };
    }

    try {
      let realTx: Transaction | null = null;
      if (params.depositAccountId && optimisticTx) {
        const { data: txData, error: txError } = await supabase
          .from('transactions')
          .insert({
            user_id: targetBorrow.user_id,
            account_id: params.depositAccountId,
            type: optimisticTx.type,
            amount: optimisticTx.amount,
            category: optimisticTx.category,
            note: optimisticTx.note,
            date: optimisticTx.date,
            source: 'manual',
          })
          .select()
          .single();

        if (txError) throw txError;
        realTx = {
          ...(txData as Transaction),
          friend_name: displayName,
        };
      }

      const { error: borrowError } = await supabase
        .from('borrows')
        .update({
          status: 'settled',
          updated_at: new Date().toISOString(),
        })
        .eq('id', params.borrowId);

      if (borrowError) throw borrowError;

      if (realTx && tempTxId) {
        set((state) => {
          const alreadyHasReal = state.transactions.some((t) => t.id === realTx!.id);
          if (alreadyHasReal) {
            return {
              transactions: state.transactions.filter((t) => t.id !== tempTxId),
            };
          }
          return {
            transactions: deduplicateTransactions(
              state.transactions.map((t) => (t.id === tempTxId ? realTx! : t))
            ),
          };
        });
      }

      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: `Failed to settle borrow: ${err.message || 'Network error'}. Reverted.`,
      });
      return { success: false, error: err.message };
    } finally {
      inProgressSettleBorrowIds.delete(params.borrowId);
    }
  },

  updateBorrowWithTransactionOptimistic: async (params) => {
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const targetBorrow = prevBorrows.find((b) => b.id === params.borrowId);
    if (!targetBorrow) return { success: false, error: 'Borrow entry not found' };

    const cleanName = params.person_name.replace(/^\[(BORROWED|LENT)\]\s*/i, '').trim();
    const encodedPersonName =
      params.type === 'borrowed' ? `[BORROWED] ${cleanName}` : `[LENT] ${cleanName}`;

    const numAmount = Number(params.amount);
    const nowIso = new Date().toISOString();

    const updatedBorrow: Borrow = {
      ...targetBorrow,
      person_name: encodedPersonName,
      amount: numAmount,
      type: params.type,
      date: params.date,
      updated_at: nowIso,
    };

    let updatedTransactions = prevTransactions;
    let updatedAccounts = prevAccounts;
    const linkedTx = targetBorrow.linked_transaction_id
      ? prevTransactions.find((t) => t.id === targetBorrow.linked_transaction_id)
      : null;

    if (linkedTx) {
      const newTxType: TransactionType = params.type === 'borrowed' ? 'borrow_taken' : 'borrow_given';
      const targetAccountId = params.account_id !== undefined ? params.account_id : linkedTx.account_id;
      const txNote =
        params.note !== undefined
          ? params.note?.trim() || null
          : params.type === 'borrowed'
          ? `Borrowed from ${cleanName}`
          : `Lent to ${cleanName}`;

      const updatedTx: Transaction = {
        ...linkedTx,
        amount: numAmount,
        date: params.date,
        type: newTxType,
        account_id: targetAccountId || null,
        note: txNote,
      };

      updatedTransactions = prevTransactions.map((t) => (t.id === linkedTx.id ? updatedTx : t));

      // Recompute account balances
      updatedAccounts = prevAccounts.map((acc) => {
        let bal = Number(acc.current_balance);
        if (acc.id === linkedTx.account_id) {
          const oldDelta = linkedTx.type === 'borrow_taken' ? Number(linkedTx.amount) : -Number(linkedTx.amount);
          bal -= oldDelta;
        }
        if (acc.id === targetAccountId) {
          const newDelta = newTxType === 'borrow_taken' ? numAmount : -numAmount;
          bal += newDelta;
        }
        return { ...acc, current_balance: bal };
      });
    }

    set({
      borrows: prevBorrows.map((b) => (b.id === params.borrowId ? updatedBorrow : b)),
      transactions: updatedTransactions,
      accounts: updatedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(targetBorrow.user_id)) {
      return { success: true };
    }

    try {
      const { error: bErr } = await supabase
        .from('borrows')
        .update({
          person_name: encodedPersonName,
          amount: numAmount,
          date: params.date,
          updated_at: nowIso,
        })
        .eq('id', params.borrowId);
      if (bErr) throw bErr;

      if (linkedTx) {
        const newTxType: TransactionType = params.type === 'borrowed' ? 'borrow_taken' : 'borrow_given';
        const targetAccountId = params.account_id !== undefined ? params.account_id : linkedTx.account_id;
        const txNote =
          params.note !== undefined
            ? params.note?.trim() || null
            : params.type === 'borrowed'
            ? `Borrowed from ${cleanName}`
            : `Lent to ${cleanName}`;

        const { error: tErr } = await supabase
          .from('transactions')
          .update({
            amount: numAmount,
            date: params.date,
            type: newTxType,
            account_id: targetAccountId || null,
            note: txNote,
          })
          .eq('id', linkedTx.id);
        if (tErr) throw tErr;
      }

      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: `Could not update borrow: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  mergeBorrowsOptimistic: async (personName, type) => {
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const matching = prevBorrows.filter((b) => {
      if (b.status !== 'pending') return false;
      const details = parseBorrowDetails(b, prevTransactions);
      return (
        details.displayName.toLowerCase().trim() === personName.toLowerCase().trim() &&
        details.type === type
      );
    });

    if (matching.length < 2) {
      return { success: false, error: 'Need at least 2 entries of same type to merge' };
    }

    const totalAmount = matching.reduce((sum, b) => sum + Number(b.amount || 0), 0);
    const primary = matching[0];
    const rest = matching.slice(1);
    const restIds = rest.map((b) => b.id);
    const nowIso = new Date().toISOString();

    const updatedBorrows = prevBorrows.map((b) => {
      if (b.id === primary.id) {
        return {
          ...b,
          amount: totalAmount,
          updated_at: nowIso,
        };
      }
      if (restIds.includes(b.id)) {
        return {
          ...b,
          status: 'settled' as BorrowStatus,
          updated_at: nowIso,
        };
      }
      return b;
    });

    set({ borrows: updatedBorrows });
    persistFinanceCache(get());

    if (isGuestUser(primary.user_id)) {
      return { success: true };
    }

    try {
      await supabase
        .from('borrows')
        .update({ amount: totalAmount, updated_at: nowIso })
        .eq('id', primary.id);

      await supabase
        .from('borrows')
        .update({ status: 'settled', updated_at: nowIso })
        .in('id', restIds);

      if (primary.linked_transaction_id) {
        await supabase
          .from('transactions')
          .update({ amount: totalAmount })
          .eq('id', primary.linked_transaction_id);

        set((state) => ({
          transactions: state.transactions.map((t) =>
            t.id === primary.linked_transaction_id ? { ...t, amount: totalAmount } : t
          ),
        }));
      }

      return { success: true };
    } catch (err: any) {
      set({ borrows: prevBorrows, inlineError: `Failed to merge: ${err.message}` });
      return { success: false, error: err.message };
    }
  },

  netSettleBorrowsOptimistic: async (personName) => {
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const lentEntries = prevBorrows.filter((b) => {
      if (b.status !== 'pending') return false;
      const details = parseBorrowDetails(b, prevTransactions);
      return (
        details.displayName.toLowerCase().trim() === personName.toLowerCase().trim() &&
        details.type === 'lent'
      );
    });
    const borrowedEntries = prevBorrows.filter((b) => {
      if (b.status !== 'pending') return false;
      const details = parseBorrowDetails(b, prevTransactions);
      return (
        details.displayName.toLowerCase().trim() === personName.toLowerCase().trim() &&
        details.type === 'borrowed'
      );
    });

    if (lentEntries.length === 0 || borrowedEntries.length === 0) {
      return { success: false, error: 'Need both Lent and Borrowed entries to net settle' };
    }

    const totalLent = lentEntries.reduce((sum, b) => sum + Number(b.amount || 0), 0);
    const totalBorrowed = borrowedEntries.reduce((sum, b) => sum + Number(b.amount || 0), 0);
    const nowIso = new Date().toISOString();

    let updatedBorrows = [...prevBorrows];
    let toSettleIds: string[] = [];
    let toUpdateId: string | null = null;
    let newAmount: number = 0;

    if (totalLent === totalBorrowed) {
      toSettleIds = [...lentEntries.map((b) => b.id), ...borrowedEntries.map((b) => b.id)];
      updatedBorrows = updatedBorrows.map((b) =>
        toSettleIds.includes(b.id) ? { ...b, status: 'settled' as BorrowStatus, updated_at: nowIso } : b
      );
    } else if (totalLent > totalBorrowed) {
      const netAmount = totalLent - totalBorrowed;
      const primaryLent = lentEntries[0];
      const otherLentIds = lentEntries.slice(1).map((b) => b.id);
      toSettleIds = [...borrowedEntries.map((b) => b.id), ...otherLentIds];
      toUpdateId = primaryLent.id;
      newAmount = netAmount;

      updatedBorrows = updatedBorrows.map((b) => {
        if (b.id === primaryLent.id) {
          return { ...b, amount: netAmount, updated_at: nowIso };
        }
        if (toSettleIds.includes(b.id)) {
          return { ...b, status: 'settled' as BorrowStatus, updated_at: nowIso };
        }
        return b;
      });
    } else {
      const netAmount = totalBorrowed - totalLent;
      const primaryBorrowed = borrowedEntries[0];
      const otherBorrowedIds = borrowedEntries.slice(1).map((b) => b.id);
      toSettleIds = [...lentEntries.map((b) => b.id), ...otherBorrowedIds];
      toUpdateId = primaryBorrowed.id;
      newAmount = netAmount;

      updatedBorrows = updatedBorrows.map((b) => {
        if (b.id === primaryBorrowed.id) {
          return { ...b, amount: netAmount, updated_at: nowIso };
        }
        if (toSettleIds.includes(b.id)) {
          return { ...b, status: 'settled' as BorrowStatus, updated_at: nowIso };
        }
        return b;
      });
    }

    set({ borrows: updatedBorrows });
    persistFinanceCache(get());

    if (isGuestUser(prevBorrows[0]?.user_id || '')) {
      return { success: true };
    }

    try {
      if (toSettleIds.length > 0) {
        await supabase
          .from('borrows')
          .update({ status: 'settled', updated_at: nowIso })
          .in('id', toSettleIds);
      }
      if (toUpdateId && newAmount > 0) {
        await supabase
          .from('borrows')
          .update({ amount: newAmount, updated_at: nowIso })
          .eq('id', toUpdateId);

        const primaryBorrow = prevBorrows.find((b) => b.id === toUpdateId);
        if (primaryBorrow?.linked_transaction_id) {
          await supabase
            .from('transactions')
            .update({ amount: newAmount })
            .eq('id', primaryBorrow.linked_transaction_id);

          set((state) => ({
            transactions: state.transactions.map((t) =>
              t.id === primaryBorrow.linked_transaction_id ? { ...t, amount: newAmount } : t
            ),
          }));
        }
      }
      return { success: true };
    } catch (err: any) {
      set({ borrows: prevBorrows, inlineError: `Failed to net settle: ${err.message}` });
      return { success: false, error: err.message };
    }
  },

  settlePersonLedgerOptimistic: async (params) => {
    const cleanName = params.personName.replace(/^\[(BORROWED|LENT)\]\s*/i, '').trim();
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const settleDate = params.date || new Date().toISOString().substring(0, 10);
    const settleAmt = Number(params.amount);
    if (isNaN(settleAmt) || settleAmt <= 0) {
      return { success: false, error: 'Invalid settlement amount' };
    }

    const nowIso = new Date().toISOString();
    let optimisticTx: Transaction | null = null;
    let tempTxId: string | null = null;
    let updatedAccounts = prevAccounts;

    const isReceived = params.direction === 'received';
    const txType: TransactionType = isReceived ? 'income' : 'expense';

    // 1. If an account is selected, create transaction and update balance
    if (params.depositAccountId) {
      tempTxId = `temp_settle_tx_${Date.now()}`;
      const defaultNote = isReceived
        ? `Repayment received from ${cleanName}`
        : `Repayment paid to ${cleanName}`;

      optimisticTx = {
        id: tempTxId,
        user_id: prevBorrows[0]?.user_id || prevTransactions[0]?.user_id || '',
        account_id: params.depositAccountId,
        type: txType,
        amount: settleAmt,
        category: 'Repayment',
        note: params.note?.trim() || defaultNote,
        date: settleDate,
        source: 'manual',
        paid_by_friend: false,
        friend_name: cleanName,
        created_at: nowIso,
      };

      updatedAccounts = prevAccounts.map((acc) => {
        if (acc.id === params.depositAccountId) {
          const delta = isReceived ? settleAmt : -settleAmt;
          return {
            ...acc,
            current_balance: Number(acc.current_balance) + delta,
          };
        }
        return acc;
      });
    }

    // 2. Adjust pending borrow entries for this person
    const targetType = isReceived ? 'lent' : 'borrowed';
    const matchingBorrows = prevBorrows
      .filter((b) => {
        if (b.status !== 'pending') return false;
        const details = parseBorrowDetails(b, prevTransactions);
        return (
          details.displayName.toLowerCase().trim() === cleanName.toLowerCase().trim() &&
          details.type === targetType
        );
      })
      .sort((a, b) => (a.date || a.created_at).localeCompare(b.date || b.created_at));

    let remainingToSettle = settleAmt;
    const toSettleIds: string[] = [];
    const toUpdateBorrows: { id: string; newAmount: number }[] = [];

    let updatedBorrows = prevBorrows.map((b) => ({ ...b }));

    for (const b of matchingBorrows) {
      if (remainingToSettle <= 0) break;
      const bAmt = Number(b.amount || 0);

      if (remainingToSettle >= bAmt) {
        toSettleIds.push(b.id);
        remainingToSettle -= bAmt;
        const idx = updatedBorrows.findIndex((item) => item.id === b.id);
        if (idx !== -1) {
          updatedBorrows[idx] = {
            ...updatedBorrows[idx],
            status: 'settled',
            updated_at: nowIso,
          };
        }
      } else {
        const newAmt = bAmt - remainingToSettle;
        toUpdateBorrows.push({ id: b.id, newAmount: newAmt });
        remainingToSettle = 0;
        const idx = updatedBorrows.findIndex((item) => item.id === b.id);
        if (idx !== -1) {
          updatedBorrows[idx] = {
            ...updatedBorrows[idx],
            amount: newAmt,
            updated_at: nowIso,
          };
        }
      }
    }

    set({
      borrows: updatedBorrows,
      transactions: optimisticTx ? [optimisticTx, ...prevTransactions] : prevTransactions,
      accounts: updatedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    const userId = prevBorrows[0]?.user_id || prevTransactions[0]?.user_id || '';
    if (isGuestUser(userId)) {
      return { success: true };
    }

    try {
      let realTx: Transaction | null = null;
      if (params.depositAccountId && optimisticTx) {
        const { data: txData, error: txError } = await supabase
          .from('transactions')
          .insert({
            user_id: userId,
            account_id: params.depositAccountId,
            type: optimisticTx.type,
            amount: optimisticTx.amount,
            category: optimisticTx.category,
            note: optimisticTx.note,
            date: optimisticTx.date,
            source: 'manual',
          })
          .select()
          .single();
        if (txError) throw txError;
        realTx = {
          ...(txData as Transaction),
          friend_name: cleanName,
        };
      }

      if (toSettleIds.length > 0) {
        const { error: bErr } = await supabase
          .from('borrows')
          .update({ status: 'settled', updated_at: nowIso })
          .in('id', toSettleIds);
        if (bErr) throw bErr;
      }

      for (const updateItem of toUpdateBorrows) {
        const { error: bErr } = await supabase
          .from('borrows')
          .update({ amount: updateItem.newAmount, updated_at: nowIso })
          .eq('id', updateItem.id);
        if (bErr) throw bErr;
      }

      if (realTx && tempTxId) {
        set((state) => ({
          transactions: state.transactions.map((t) => (t.id === tempTxId ? realTx! : t)),
        }));
      }

      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: `Could not settle person ledger: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  reopenBorrowOptimistic: async (borrowId) => {
    const prevBorrows = [...get().borrows];
    const targetBorrow = prevBorrows.find((b) => b.id === borrowId);
    if (!targetBorrow) return { success: false, error: 'Borrow entry not found' };

    set({
      borrows: prevBorrows.map((b) =>
        b.id === borrowId ? { ...b, status: 'pending' as BorrowStatus } : b
      ),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(targetBorrow.user_id)) {
      return { success: true };
    }

    try {
      const { error } = await supabase
        .from('borrows')
        .update({ status: 'pending', updated_at: new Date().toISOString() })
        .eq('id', borrowId);

      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        inlineError: `Could not reopen borrow: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  deleteBorrowOptimistic: async (borrowId, deleteLinkedTx = false) => {
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const targetBorrow = prevBorrows.find((b) => b.id === borrowId);
    if (!targetBorrow) return { success: false, error: 'Borrow not found' };

    let updatedTransactions = prevTransactions;
    let updatedAccounts = prevAccounts;

    if (deleteLinkedTx && targetBorrow.linked_transaction_id) {
      const linkedTx = prevTransactions.find((t) => t.id === targetBorrow.linked_transaction_id);
      if (linkedTx) {
        updatedTransactions = prevTransactions.filter((t) => t.id !== linkedTx.id);
        updatedAccounts = prevAccounts.map((acc) => {
          if (acc.id === linkedTx.account_id) {
            let delta = 0;
            if (linkedTx.type === 'income' || linkedTx.type === 'borrow_taken') {
              delta = -Number(linkedTx.amount);
            } else if (linkedTx.type === 'expense' || linkedTx.type === 'borrow_given') {
              delta = Number(linkedTx.amount);
            }
            return {
              ...acc,
              current_balance: Number(acc.current_balance) + delta,
            };
          }
          return acc;
        });
      }
    }

    set({
      borrows: prevBorrows.filter((b) => b.id !== borrowId),
      transactions: updatedTransactions,
      accounts: updatedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(targetBorrow.user_id)) {
      return { success: true };
    }

    try {
      if (deleteLinkedTx && targetBorrow.linked_transaction_id) {
        await supabase.from('transactions').delete().eq('id', targetBorrow.linked_transaction_id);
      }
      const { error } = await supabase.from('borrows').delete().eq('id', borrowId);
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: `Could not delete borrow: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  addBorrowWithTransactionOptimistic: async (params) => {
    const prevBorrows = [...get().borrows];
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const tempBorrowId = `temp_borrow_${Date.now()}`;
    const cleanName = params.person_name.replace(/^\[(BORROWED|LENT)\]\s*/i, '').trim();
    const encodedPersonName =
      params.type === 'borrowed' ? `[BORROWED] ${cleanName}` : `[LENT] ${cleanName}`;

    let optimisticTx: Transaction | null = null;
    let tempTxId: string | null = null;
    let updatedAccounts = prevAccounts;

    if (params.account_id) {
      tempTxId = `temp_tx_${Date.now()}`;
      const txType: TransactionType = params.type === 'borrowed' ? 'borrow_taken' : 'borrow_given';
      const txNote =
        params.note?.trim() ||
        (params.type === 'borrowed'
          ? `Borrowed from ${cleanName}`
          : `Lent to ${cleanName}`);

      optimisticTx = {
        id: tempTxId,
        user_id: params.user_id,
        account_id: params.account_id,
        type: txType,
        amount: params.amount,
        category: 'Personal Loan',
        note: txNote,
        date: params.date,
        friend_name: cleanName,
        source: 'manual',
        created_at: new Date().toISOString(),
      };

      updatedAccounts = prevAccounts.map((acc) => {
        if (acc.id === params.account_id) {
          const delta = txType === 'borrow_taken' ? params.amount : -params.amount;
          return {
            ...acc,
            current_balance: Number(acc.current_balance) + delta,
          };
        }
        return acc;
      });
    }

    const optimisticBorrow: Borrow = {
      id: tempBorrowId,
      user_id: params.user_id,
      person_name: encodedPersonName,
      amount: params.amount,
      status: 'pending',
      type: params.type,
      linked_transaction_id: tempTxId,
      date: params.date,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    set({
      borrows: [optimisticBorrow, ...prevBorrows],
      transactions: optimisticTx ? [optimisticTx, ...prevTransactions] : prevTransactions,
      accounts: updatedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(params.user_id)) {
      return { success: true, borrow: optimisticBorrow };
    }

    try {
      let realTxId: string | null = null;
      let realTx: Transaction | null = null;

      if (params.account_id && optimisticTx) {
        const { data: txData, error: txError } = await supabase
          .from('transactions')
          .insert({
            user_id: params.user_id,
            account_id: params.account_id,
            type: optimisticTx.type,
            amount: optimisticTx.amount,
            category: optimisticTx.category,
            note: optimisticTx.note,
            date: optimisticTx.date,
            source: 'manual',
          })
          .select()
          .single();

        if (txError) throw txError;
        realTx = {
          ...(txData as Transaction),
          friend_name: cleanName,
        };
        realTxId = realTx.id;
      }

      const { data: borrowData, error: borrowError } = await supabase
        .from('borrows')
        .insert({
          user_id: params.user_id,
          person_name: encodedPersonName,
          amount: params.amount,
          status: 'pending',
          linked_transaction_id: realTxId,
          date: params.date,
        })
        .select()
        .single();

      if (borrowError) throw borrowError;

      const savedBorrow: Borrow = {
        ...(borrowData as Borrow),
        type: params.type,
      };

      set((state) => ({
        borrows: state.borrows.map((b) => (b.id === tempBorrowId ? savedBorrow : b)),
        transactions:
          realTx && tempTxId
            ? state.transactions.map((t) => (t.id === tempTxId ? realTx! : t))
            : state.transactions,
      }));

      return { success: true, borrow: savedBorrow };
    } catch (err: any) {
      set({
        borrows: prevBorrows,
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: `Could not save borrow entry: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  addPaidByFriendExpenseOptimistic: async (params) => {
    const txMonth = (params.date || '').slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      const errMsg = lockStatus.isFullyClosed
        ? `${txMonth} is permanently closed. Past months cannot be modified.`
        : `${txMonth} is locked. Unlock it with your password before adding entries.`;
      set({ inlineError: errMsg });
      return { success: false, error: errMsg };
    }

    const prevTransactions = [...get().transactions];
    const prevLoans = [...get().loans];
    const prevSummaries = [...get().budgetSummaries];

    const tempTxId = `temp_tx_${Date.now()}`;
    const tempLoanId = `temp_loan_${Date.now()}`;
    const cleanFriendName = params.friend_name.trim();
    const nowIso = new Date().toISOString();

    const optimisticTx: Transaction = {
      id: tempTxId,
      user_id: params.user_id,
      account_id: null,
      type: 'expense',
      amount: Number(params.amount),
      category: params.category,
      note: params.note ? `[Paid by ${cleanFriendName}] ${params.note}` : `[Paid by ${cleanFriendName}]`,
      date: params.date,
      source: 'manual',
      paid_by_friend: true,
      friend_name: cleanFriendName,
      exclude_from_spending: params.exclude_from_spending === true,
      created_at: nowIso,
    };

    const optimisticLoan: Loan = {
      id: tempLoanId,
      user_id: params.user_id,
      person_name: cleanFriendName,
      type: 'borrowed',
      principal: Number(params.amount),
      date: params.date,
      due_date: null,
      linked_transaction_id: tempTxId,
      created_at: nowIso,
      updated_at: nowIso,
    };

    // Update budget summaries for this expense respecting exclusions
    const friendState = get();
    const updatedTransactionsFriend = [optimisticTx, ...prevTransactions];
    const updatedSummaries = recomputeSummarySpentExcludingTransfers(
      prevSummaries,
      updatedTransactionsFriend,
      friendState.selectedMonth,
      {
        excludedCategories: friendState.excludedSpendingCategories,
        excludedTxIds: friendState.excludedSpendingTxIds,
      }
    );

    set({
      transactions: updatedTransactionsFriend,
      loans: [optimisticLoan, ...prevLoans],
      budgetSummaries: updatedSummaries,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(params.user_id)) {
      return { success: true };
    }

    try {
      // 1. Insert expense transaction into Supabase (account_id: null so no user account is debited)
      const { data: txData, error: txError } = await insertTransactionSafe(supabase, {
        user_id: params.user_id,
        account_id: null,
        type: 'expense',
        amount: params.amount,
        category: params.category,
        note: params.note ? `[Paid by ${cleanFriendName}] ${params.note}` : `[Paid by ${cleanFriendName}]`,
        date: params.date,
        source: 'manual',
        paid_by_friend: true,
        friend_name: cleanFriendName,
        exclude_from_spending: params.exclude_from_spending === true,
      });

      if (txError) throw txError;
      const realTx: Transaction = {
        ...(txData as Transaction),
        paid_by_friend: true,
        friend_name: cleanFriendName,
        exclude_from_spending:
          Boolean((txData as Transaction).exclude_from_spending) || params.exclude_from_spending === true,
      };
      if (realTx.exclude_from_spending) {
        const curIds = get().excludedSpendingTxIds;
        if (!curIds.includes(realTx.id)) {
          const nextIds = [...curIds, realTx.id];
          set({ excludedSpendingTxIds: nextIds });
          persistLocalSpendingAndNetWorthPrefs(params.user_id, {
            excludedSpendingCategories: get().excludedSpendingCategories,
            excludedSpendingTxIds: nextIds,
            netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
            netWorthExcludeLent: get().netWorthExcludeLent,
            netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
          });
          patchProfilePreferencesSafe(supabase, params.user_id, {
            excluded_spending_tx_ids: nextIds,
          }).catch(() => {});
        }
      }

      // 2. Insert borrowed loan row linked to the expense transaction
      const { data: loanData, error: loanError } = await supabase
        .from('loans')
        .insert({
          user_id: params.user_id,
          person_name: cleanFriendName,
          type: 'borrowed',
          principal: params.amount,
          date: params.date,
          due_date: null,
          linked_transaction_id: realTx.id,
        })
        .select()
        .single();

      if (loanError) throw loanError;
      const realLoan = loanData as Loan;

      set((state) => ({
        transactions: state.transactions.map((t) => (t.id === tempTxId ? realTx : t)),
        loans: state.loans.map((l) => (l.id === tempLoanId ? realLoan : l)),
      }));
      persistFinanceCache(get());

      return { success: true };
    } catch (err: any) {
      set({
        transactions: prevTransactions,
        loans: prevLoans,
        budgetSummaries: prevSummaries,
        inlineError: `Could not save friend-paid expense: ${err.message || 'Network error'}. Changes rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  setBudgetOptimistic: async (budgetData) => {
    const prevBudgets = [...get().budgets];
    const prevSummaries = [...get().budgetSummaries];
    const allTx = get().transactions;
    const budgetState = get();
    const budgetFilter: SpendingExclusionFilter = {
      excludedCategories: budgetState.excludedSpendingCategories,
      excludedTxIds: budgetState.excludedSpendingTxIds,
    };

    // 1. Calculate optimistic spent for this category and month directly from local transactions (0ms)
    const txForMonth = allTx.filter(
      (t) => t.type === 'expense' && !isInternalTransferTx(t) && t.date.startsWith(budgetData.month)
    );
    const spent = txForMonth
      .filter((t) =>
        budgetData.category === null
          ? !isTxExcludedFromSpending(t, budgetFilter)
          : (t.category || '').trim().toLowerCase() === budgetData.category.trim().toLowerCase() &&
            !isTxManuallyExcludedFromSpending(t, budgetFilter.excludedTxIds)
      )
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);

    const remaining = budgetData.monthly_limit - spent;
    const spent_percentage = budgetData.monthly_limit > 0
      ? Math.round((spent / budgetData.monthly_limit) * 1000) / 10
      : 0;

    // 2. Optimistically update budgets list
    const existingBudgetIndex = prevBudgets.findIndex(
      (b) => b.category === budgetData.category && b.month === budgetData.month
    );
    const tempId = prevBudgets[existingBudgetIndex]?.id || `temp_budget_${Date.now()}`;
    const optimisticBudget: Budget = {
      ...budgetData,
      id: tempId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const updatedBudgets = existingBudgetIndex >= 0
      ? prevBudgets.map((b, idx) => (idx === existingBudgetIndex ? optimisticBudget : b))
      : [...prevBudgets, optimisticBudget];

    // 3. Optimistically update budgetSummaries list (SYNCHRONOUS UI UPDATE - 0ms)
    const existingSummaryIndex = prevSummaries.findIndex(
      (s) => s.category === budgetData.category && s.month === budgetData.month
    );
    const optimisticSummary: BudgetSummary = {
      budget_id: tempId,
      user_id: budgetData.user_id,
      category: budgetData.category ?? null,
      monthly_limit: budgetData.monthly_limit,
      month: budgetData.month,
      spent,
      remaining,
      spent_percentage,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const updatedSummaries = existingSummaryIndex >= 0
      ? prevSummaries.map((s, idx) => (idx === existingSummaryIndex ? optimisticSummary : s))
      : [...prevSummaries, optimisticSummary];

    // Apply state immediately so UI updates without ANY lag
    set({
      budgets: updatedBudgets,
      budgetSummaries: updatedSummaries,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(budgetData.user_id)) {
      return { success: true };
    }

    try {
      // Find existing budget record for this user, category, and month
      let query = supabase
        .from('budgets')
        .select('id')
        .eq('user_id', budgetData.user_id)
        .eq('month', budgetData.month);

      if (budgetData.category === null || budgetData.category === undefined) {
        query = query.is('category', null);
      } else {
        query = query.eq('category', budgetData.category);
      }

      const { data: existingRows, error: findError } = await query;
      if (findError) throw findError;

      let savedId = tempId;
      if (existingRows && existingRows.length > 0) {
        savedId = existingRows[0].id;
        const { error: updateError } = await supabase
          .from('budgets')
          .update({
            monthly_limit: budgetData.monthly_limit,
            updated_at: new Date().toISOString(),
          })
          .eq('id', savedId);

        if (updateError) throw updateError;
      } else {
        const { data: inserted, error: insertError } = await supabase
          .from('budgets')
          .insert({
            user_id: budgetData.user_id,
            category: budgetData.category ?? null,
            monthly_limit: budgetData.monthly_limit,
            month: budgetData.month,
          })
          .select()
          .single();

        if (insertError) throw insertError;
        if (inserted) savedId = inserted.id;
      }

      // Sync real ID from DB
      set({
        budgets: get().budgets.map((b) => (b.id === tempId ? { ...b, id: savedId } : b)),
        budgetSummaries: get().budgetSummaries.map((s) => (s.budget_id === tempId ? { ...s, budget_id: savedId } : s)),
      });

      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: budgetData.user_id,
          entity: 'budget',
          action: 'create',
          tempId,
          payload: { ...budgetData },
        });
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        budgets: prevBudgets,
        budgetSummaries: prevSummaries,
        inlineError: `Could not save budget: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  deleteBudgetOptimistic: async (budgetId, category, month, userId) => {
    const prevBudgets = [...get().budgets];
    const prevSummaries = [...get().budgetSummaries];

    // Find the target budget / summary to know its category, month, and user_id
    const targetBudget = prevBudgets.find((b) => b.id === budgetId);
    const targetSummary = prevSummaries.find((s) => s.budget_id === budgetId);
    const resolvedCat = category !== undefined ? category : targetBudget?.category ?? targetSummary?.category ?? null;
    const resolvedMonth = month || targetBudget?.month || targetSummary?.month || get().selectedMonth;
    const resolvedUserId = userId || targetBudget?.user_id || targetSummary?.user_id;

    // Optimistically remove from state
    set({
      budgets: prevBudgets.filter(
        (b) => b.id !== budgetId && !(b.category === resolvedCat && b.month === resolvedMonth)
      ),
      budgetSummaries: prevSummaries.filter(
        (s) => s.budget_id !== budgetId && !(s.category === resolvedCat && s.month === resolvedMonth)
      ),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(resolvedUserId)) {
      return { success: true };
    }

    try {
      let query = supabase.from('budgets').delete();
      if (!budgetId.startsWith('temp_budget_')) {
        query = query.eq('id', budgetId);
      } else if (resolvedUserId) {
        query = query.eq('user_id', resolvedUserId).eq('month', resolvedMonth);
        if (resolvedCat === null) {
          query = query.is('category', null);
        } else {
          query = query.eq('category', resolvedCat);
        }
      }

      const { error } = await query;
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err) && resolvedUserId) {
        await useOfflineQueueStore.getState().enqueue({
          userId: resolvedUserId,
          entity: 'budget',
          action: 'delete',
          targetId: budgetId,
          payload: { category: resolvedCat, month: resolvedMonth, userId: resolvedUserId },
        });
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        budgets: prevBudgets,
        budgetSummaries: prevSummaries,
        inlineError: `Could not delete budget: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  createAccountOptimistic: async (accData) => {
    // Prevent adding duplicate pending accounts if one with identical temp name & type is already in progress
    const alreadyPending = get().accounts.some(
      (a) =>
        a.id.startsWith('temp_acc_') &&
        a.name.trim().toLowerCase() === accData.name.trim().toLowerCase() &&
        a.type === accData.type
    );
    if (alreadyPending) {
      return { success: false, error: 'Account creation already in progress' };
    }

    const tempId = `temp_acc_${Date.now()}`;
    const optimisticAcc: Account = {
      ...accData,
      id: tempId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const prevAccounts = [...get().accounts];
    set({
      accounts: deduplicateAccounts([...prevAccounts, optimisticAcc]),
      inlineError: null,
    });
    persistFinanceCache(get());

    const createBilledDue = (accData as any).current_statement_billed_due;
    const createStatementDate =
      createBilledDue != null && accData.billing_cycle_day
        ? getCreditCardCycleDates(Number(accData.billing_cycle_day), accData.payment_due_day).statementDateStr
        : null;
    if (createStatementDate) {
      optimisticAcc.current_statement_date = createStatementDate;
    }

    const meta: AccountMetadata = {
      billing_cycle_day: accData.billing_cycle_day,
      payment_due_day: accData.payment_due_day,
      current_statement_billed_due: createBilledDue,
      current_statement_date: createStatementDate,
      calibrated_balance: accData.calibrated_balance ?? null,
      calibrated_at: accData.calibrated_at ?? null,
      bank_preset: accData.bank_preset,
      card_issuer: accData.card_issuer,
      custom_icon: accData.custom_icon,
      custom_color: accData.custom_color,
    };
    saveAccountMetadata(accData.user_id, tempId, meta);

    if (isGuestUser(accData.user_id)) {
      return { success: true, account: optimisticAcc };
    }

    if (!useOfflineQueueStore.getState().isOnline) {
      await useOfflineQueueStore.getState().enqueue({
        userId: accData.user_id,
        entity: 'account',
        action: 'create',
        tempId,
        payload: { ...accData, ...meta },
      });
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true, account: optimisticAcc };
    }

    try {
      const { data, error } = await insertAccountSafe(supabase, {
        user_id: accData.user_id,
        name: accData.name,
        type: accData.type,
        current_balance: accData.current_balance,
        credit_limit: accData.credit_limit,
        billing_cycle_day: accData.billing_cycle_day,
        payment_due_day: accData.payment_due_day,
        current_statement_billed_due: createBilledDue ?? null,
        current_statement_date: createStatementDate ?? null,
        calibrated_balance: accData.calibrated_balance ?? null,
        calibrated_at: accData.calibrated_at ?? null,
        bank_preset: accData.bank_preset ?? null,
        card_issuer: accData.card_issuer ?? null,
        custom_icon: accData.custom_icon ?? null,
        custom_color: accData.custom_color ?? null,
      });

      if (error) throw error;

      const realAcc = { ...optimisticAcc, ...(data as Account) };
      saveAccountMetadata(accData.user_id, realAcc.id, meta);
      patchProfilePreferencesSafe(supabase, accData.user_id, {
        account_meta: { [realAcc.id]: meta },
      }).catch(() => {});

      set((state) => {
        const alreadyHasReal = state.accounts.some((a) => a.id === realAcc.id);
        let updated: Account[];
        if (alreadyHasReal) {
          updated = state.accounts.filter((a) => a.id !== tempId);
        } else {
          updated = state.accounts.map((a) => (a.id === tempId ? realAcc : a));
        }
        return { accounts: deduplicateAccounts(updated) };
      });
      persistFinanceCache(get());

      return { success: true, account: realAcc };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: accData.user_id,
          entity: 'account',
          action: 'create',
          tempId,
          payload: { ...accData, ...meta },
        });
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true, account: optimisticAcc };
      }
      set({
        accounts: prevAccounts,
        inlineError: `Could not create account: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  updateAccountOptimistic: async (accountId, updates) => {
    const prevAccounts = [...get().accounts];
    const targetAcc = prevAccounts.find((a) => a.id === accountId);
    const enrichedUpdates: Partial<Account> = { ...updates };

    if ('current_statement_billed_due' in updates) {
      if (updates.current_statement_billed_due != null) {
        const effBDay = updates.billing_cycle_day ?? targetAcc?.billing_cycle_day;
        const effPDay = updates.payment_due_day ?? targetAcc?.payment_due_day;
        enrichedUpdates.current_statement_date = effBDay
          ? getCreditCardCycleDates(Number(effBDay), effPDay).statementDateStr
          : null;
      } else {
        enrichedUpdates.current_statement_date = null;
      }
    }

    set({
      accounts: deduplicateAccounts(
        prevAccounts.map((a) => (a.id === accountId ? { ...a, ...enrichedUpdates } : a))
      ),
      inlineError: null,
    });
    persistFinanceCache(get());

    const metaUpdates: AccountMetadata = {};
    if ('billing_cycle_day' in enrichedUpdates) metaUpdates.billing_cycle_day = enrichedUpdates.billing_cycle_day;
    if ('payment_due_day' in enrichedUpdates) metaUpdates.payment_due_day = enrichedUpdates.payment_due_day;
    if ('current_statement_billed_due' in enrichedUpdates) metaUpdates.current_statement_billed_due = enrichedUpdates.current_statement_billed_due;
    if ('current_statement_date' in enrichedUpdates) metaUpdates.current_statement_date = enrichedUpdates.current_statement_date;
    if ('calibrated_balance' in enrichedUpdates) metaUpdates.calibrated_balance = enrichedUpdates.calibrated_balance;
    if ('calibrated_at' in enrichedUpdates) metaUpdates.calibrated_at = enrichedUpdates.calibrated_at;
    if ('bank_preset' in enrichedUpdates) metaUpdates.bank_preset = enrichedUpdates.bank_preset;
    if ('card_issuer' in enrichedUpdates) metaUpdates.card_issuer = enrichedUpdates.card_issuer;
    if ('custom_icon' in enrichedUpdates) metaUpdates.custom_icon = enrichedUpdates.custom_icon;
    if ('custom_color' in enrichedUpdates) metaUpdates.custom_color = enrichedUpdates.custom_color;

    if (Object.keys(metaUpdates).length > 0) {
      saveAccountMetadata(targetAcc?.user_id || get().currentUserId, accountId, metaUpdates);
    }

    if (targetAcc && isGuestUser(targetAcc.user_id)) {
      return { success: true };
    }

    const uid = targetAcc?.user_id || get().currentUserId;
    if (uid && (!useOfflineQueueStore.getState().isOnline || accountId.startsWith('temp_acc_'))) {
      await useOfflineQueueStore.getState().enqueue({
        userId: uid,
        entity: 'account',
        action: 'update',
        targetId: accountId,
        payload: { ...enrichedUpdates },
      });
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const { error } = await updateAccountSafe(supabase, accountId, enrichedUpdates);
      if (error) throw error;

      if (uid && Object.keys(metaUpdates).length > 0) {
        patchProfilePreferencesSafe(supabase, uid, {
          account_meta: { [accountId]: metaUpdates },
        }).catch(() => {});
      }

      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err) && uid) {
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'update',
          targetId: accountId,
          payload: { ...enrichedUpdates },
        });
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        inlineError: `Could not update account: ${err.message || 'Network error'}`,
      });
      return { success: false, error: err.message };
    }
  },

  calibrateAccountBalance: async (accountId, latestRealBalance) => {
    const targetAcc = get().accounts.find((a) => a.id === accountId);
    if (!targetAcc) {
      return { success: false, error: 'Account not found' };
    }
    const parsedReal = Number(latestRealBalance);
    if (isNaN(parsedReal)) {
      return { success: false, error: 'Please enter a valid balance' };
    }
    const normalizedReal =
      targetAcc.type === 'credit_card' ? -Math.abs(parsedReal) : parsedReal;
    const ledgerBal = Number(targetAcc.current_balance || 0);
    if (toPaise(normalizedReal) === toPaise(ledgerBal)) {
      const res = await get().updateAccountOptimistic(accountId, {
        calibrated_balance: null,
        calibrated_at: null,
      });
      return { ...res, autoCleared: true };
    }
    const res = await get().updateAccountOptimistic(accountId, {
      calibrated_balance: normalizedReal,
      calibrated_at: new Date().toISOString(),
    });
    return { ...res, autoCleared: false };
  },

  clearAccountCalibration: async (accountId) => {
    return get().updateAccountOptimistic(accountId, {
      calibrated_balance: null,
      calibrated_at: null,
    });
  },

  deleteAccountOptimistic: async (accountId) => {
    const prevAccounts = [...get().accounts];
    const targetAcc = prevAccounts.find((a) => a.id === accountId);
    const prevExcludedAccounts = get().netWorthExcludedAccountIds;
    const nextExcludedAccounts = prevExcludedAccounts.filter((id) => id !== accountId);
    set({
      accounts: prevAccounts.filter((a) => a.id !== accountId),
      netWorthExcludedAccountIds: nextExcludedAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());
    const accOwnerUid = targetAcc?.user_id || get().currentUserId;
    if (accOwnerUid && nextExcludedAccounts.length !== prevExcludedAccounts.length) {
      persistLocalSpendingAndNetWorthPrefs(accOwnerUid, {
        excludedSpendingCategories: get().excludedSpendingCategories,
        excludedSpendingTxIds: get().excludedSpendingTxIds,
        netWorthExcludedAccountIds: nextExcludedAccounts,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      if (!isGuestUser(accOwnerUid)) {
        patchProfilePreferencesSafe(supabase, accOwnerUid, {
          net_worth_excluded_account_ids: nextExcludedAccounts,
        }).catch(() => {});
      }
    }

    removeAccountMetadata(targetAcc?.user_id || get().currentUserId, accountId);

    if (targetAcc && isGuestUser(targetAcc.user_id)) {
      return { success: true };
    }

    try {
      const { error } = await supabase.from('accounts').delete().eq('id', accountId);
      if (error) throw error;
      return { success: true };
    } catch (err: any) {
      const uid = targetAcc?.user_id || get().currentUserId;
      if (isNetworkError(err) && uid) {
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'delete',
          targetId: accountId,
          payload: {},
        });
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        inlineError: `Could not delete account: ${err.message || 'Network error'}`,
      });
      return { success: false, error: err.message };
    }
  },

  reorderAccounts: async (newAccounts: Account[]) => {
    const deduplicated = deduplicateAccounts(newAccounts).map((acc, idx) => ({
      ...acc,
      display_order: idx,
    }));
    set({ accounts: deduplicated });
    persistFinanceCache(get());
    const orderIds = deduplicated.map((a) => a.id);
    const uid = get().currentUserId;
    await AsyncStorage.setItem(getAccountOrderKey(uid), JSON.stringify(orderIds)).catch(() => {});
    if (uid && !isGuestUser(uid)) {
      patchProfilePreferencesSafe(supabase, uid, { account_order: orderIds }).catch(() => {});
      Promise.all(
        deduplicated
          .filter((a) => !a.id.startsWith('temp_acc_'))
          .map((a, idx) => updateAccountSafe(supabase, a.id, { display_order: idx }))
      ).catch(() => {});
    }
  },

  // Credit Card Bill Payment & Source-to-Source Transfers
  payCreditCardBill: async (
    creditCardId,
    fromAccountId,
    amount,
    userId,
    date,
    note,
    transactionTime
  ) => {
    const txDate = date || new Date().toISOString().substring(0, 10);
    const txMonth = txDate.slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Cannot log payments to closed months.`
          : `Month ${txMonth} is locked. Unlock it first before logging payments.`,
      };
    }

    if (fromAccountId === creditCardId) {
      return { success: false, error: 'Source and Credit Card accounts must be different' };
    }

    const prevAccounts = [...get().accounts];
    const prevTransactions = [...get().transactions];

    const card = prevAccounts.find((a) => a.id === creditCardId);
    const sourceAcc = prevAccounts.find((a) => a.id === fromAccountId);

    if (!card || !sourceAcc) {
      return { success: false, error: 'Credit Card or Payment Source account not found' };
    }

    const paymentAmount = Number(amount);
    if (isNaN(paymentAmount) || paymentAmount <= 0) {
      return { success: false, error: 'Please enter a valid payment amount' };
    }

    // 1. Optimistic updates
    const nowIso = new Date().toISOString();
    const stamp = Date.now();
    const tempBankTxId = `temp_pay_bank_${stamp}`;
    const tempCardTxId = `temp_pay_card_${stamp + 1}`;
    const cleanNote = note?.trim() || null;

    const bankTx: Transaction = {
      id: tempBankTxId,
      user_id: userId,
      account_id: fromAccountId,
      type: 'expense',
      amount: paymentAmount,
      category: 'Credit Card Payment',
      note: cleanNote || `Bill payment to ${card.name}`,
      date: txDate,
      transaction_time: transactionTime ?? null,
      source: 'manual',
      created_at: nowIso,
    };

    const cardTx: Transaction = {
      id: tempCardTxId,
      user_id: userId,
      account_id: creditCardId,
      type: 'income',
      amount: paymentAmount,
      category: 'Credit Card Payment',
      note: cleanNote || `Bill payment from ${sourceAcc.name}`,
      date: txDate,
      transaction_time: transactionTime ?? null,
      source: 'manual',
      created_at: nowIso,
    };

    if (transactionTime) {
      saveTransactionTimeMeta(userId, tempBankTxId, transactionTime);
      saveTransactionTimeMeta(userId, tempCardTxId, transactionTime);
    }

    const cardMeta = inMemoryAccountMetadata[creditCardId];
    const cardBDay = card.billing_cycle_day ?? cardMeta?.billing_cycle_day;
    const cardPDay = card.payment_due_day ?? cardMeta?.payment_due_day;
    const currentCycleDate = cardBDay ? getCreditCardCycleDates(Number(cardBDay), cardPDay).statementDateStr : null;
    const cardSnapDate = card.current_statement_date ?? cardMeta?.current_statement_date ?? null;
    const hasActiveManualSnap =
      card.current_statement_billed_due != null &&
      currentCycleDate != null &&
      cardSnapDate === currentCycleDate;

    const updatedAccounts = prevAccounts.map((a) => {
      if (a.id === fromAccountId) {
        return { ...a, current_balance: Number(a.current_balance) - paymentAmount };
      }
      if (a.id === creditCardId) {
        const nextBilled = hasActiveManualSnap
          ? Math.max(0, Number(a.current_statement_billed_due) - paymentAmount)
          : a.current_statement_billed_due;
        return {
          ...a,
          current_balance: Number(a.current_balance) + paymentAmount,
          current_statement_billed_due: nextBilled,
        };
      }
      return a;
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    if (hasActiveManualSnap) {
      saveAccountMetadata(userId, creditCardId, {
        current_statement_billed_due: Math.max(0, Number(card.current_statement_billed_due) - paymentAmount),
        current_statement_date: currentCycleDate,
      });
    }

    set({
      accounts: reconciledAccounts,
      transactions: sortTransactionsNewestFirst([bankTx, cardTx, ...prevTransactions]),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(userId)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
      return { success: true };
    }

    if (!useOfflineQueueStore.getState().isOnline) {
      await useOfflineQueueStore.getState().enqueue({
        userId,
        entity: 'cc_payment',
        action: 'create',
        tempId: tempBankTxId,
        payload: {
          userId,
          creditCardId,
          toAccountId: creditCardId,
          fromAccountId,
          amount: paymentAmount,
          date: txDate,
          note: cleanNote,
          fromNote: bankTx.note,
          toNote: cardTx.note,
          category: 'Credit Card Payment',
          transactionTime: transactionTime ?? null,
          tempFromTxId: tempBankTxId,
          tempToTxId: tempCardTxId,
        },
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const [bankRes, cardRes] = await Promise.all([
        insertTransactionSafe(supabase, {
          user_id: userId,
          account_id: fromAccountId,
          type: 'expense',
          amount: paymentAmount,
          category: 'Credit Card Payment',
          note: bankTx.note,
          date: txDate,
          source: 'manual',
          transaction_time: transactionTime ?? null,
        }),
        insertTransactionSafe(supabase, {
          user_id: userId,
          account_id: creditCardId,
          type: 'income',
          amount: paymentAmount,
          category: 'Credit Card Payment',
          note: cardTx.note,
          date: txDate,
          source: 'manual',
          transaction_time: transactionTime ?? null,
        }),
      ]);

      if (bankRes.error) throw bankRes.error;
      if (cardRes.error) throw cardRes.error;

      const insertedBankTx = {
        ...(bankRes.data as Transaction),
        transaction_time: (bankRes.data as Transaction).transaction_time ?? transactionTime ?? null,
      };
      const insertedCardTx = {
        ...(cardRes.data as Transaction),
        transaction_time: (cardRes.data as Transaction).transaction_time ?? transactionTime ?? null,
      };
      if (transactionTime) {
        saveTransactionTimeMeta(userId, insertedBankTx.id, transactionTime);
        saveTransactionTimeMeta(userId, insertedCardTx.id, transactionTime);
      }

      set((state) => ({
        transactions: sortTransactionsNewestFirst(
          deduplicateTransactions(
            state.transactions.map((t) => {
              if (t.id === tempBankTxId) return insertedBankTx;
              if (t.id === tempCardTxId) return insertedCardTx;
              return t;
            })
          )
        ),
      }));
      persistFinanceCache(get());
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);

      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId,
          entity: 'cc_payment',
          action: 'create',
          tempId: tempBankTxId,
          payload: {
            userId,
            creditCardId,
            toAccountId: creditCardId,
            fromAccountId,
            amount: paymentAmount,
            date: txDate,
            note: cleanNote,
            fromNote: bankTx.note,
            toNote: cardTx.note,
            category: 'Credit Card Payment',
            transactionTime: transactionTime ?? null,
            tempFromTxId: tempBankTxId,
            tempToTxId: tempCardTxId,
          },
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        transactions: prevTransactions,
        inlineError: `Could not process bill payment: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  transferBetweenAccounts: async ({
    fromAccountId,
    toAccountId,
    amount,
    userId,
    date,
    note,
    transactionTime,
  }) => {
    const txDate = date || new Date().toISOString().substring(0, 10);
    const txMonth = txDate.slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Transfers cannot be logged to closed months.`
          : `Month ${txMonth} is locked. Unlock it first before logging transfers.`,
      };
    }

    if (!fromAccountId || !toAccountId) {
      return { success: false, error: 'Please select both From and To accounts' };
    }
    if (fromAccountId === toAccountId) {
      return { success: false, error: 'Source and destination accounts must be different' };
    }

    const prevAccounts = [...get().accounts];
    const fromAcc = prevAccounts.find((a) => a.id === fromAccountId);
    const toAcc = prevAccounts.find((a) => a.id === toAccountId);
    if (!fromAcc || !toAcc) {
      return { success: false, error: 'Source or destination account not found' };
    }

    const transferAmount = Number(amount);
    if (isNaN(transferAmount) || transferAmount <= 0) {
      return { success: false, error: 'Please enter a valid transfer amount' };
    }

    // Transfers into a credit card behave identically to Credit Card Bill Payment
    if (toAcc.type === 'credit_card' && fromAcc.type !== 'credit_card') {
      return get().payCreditCardBill(
        toAccountId,
        fromAccountId,
        transferAmount,
        userId,
        txDate,
        note,
        transactionTime
      );
    }

    const prevTransactions = [...get().transactions];
    const nowIso = new Date().toISOString();
    const stamp = Date.now();
    const tempFromTxId = `temp_xfer_from_${stamp}`;
    const tempToTxId = `temp_xfer_to_${stamp + 1}`;
    const cleanNote = note?.trim() || null;

    const fromTx: Transaction = {
      id: tempFromTxId,
      user_id: userId,
      account_id: fromAccountId,
      type: 'expense',
      amount: transferAmount,
      category: SELF_TRANSFER_CATEGORY,
      note: cleanNote || `Transfer to ${toAcc.name}`,
      date: txDate,
      transaction_time: transactionTime ?? null,
      source: 'manual',
      created_at: nowIso,
    };

    const toTx: Transaction = {
      id: tempToTxId,
      user_id: userId,
      account_id: toAccountId,
      type: 'income',
      amount: transferAmount,
      category: SELF_TRANSFER_CATEGORY,
      note: cleanNote || `Transfer from ${fromAcc.name}`,
      date: txDate,
      transaction_time: transactionTime ?? null,
      source: 'manual',
      created_at: nowIso,
    };

    if (transactionTime) {
      saveTransactionTimeMeta(userId, tempFromTxId, transactionTime);
      saveTransactionTimeMeta(userId, tempToTxId, transactionTime);
    }

    const updatedAccounts = prevAccounts.map((a) => {
      if (a.id === fromAccountId) {
        return { ...a, current_balance: Number(a.current_balance) - transferAmount };
      }
      if (a.id === toAccountId) {
        return { ...a, current_balance: Number(a.current_balance) + transferAmount };
      }
      return a;
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    set({
      accounts: reconciledAccounts,
      transactions: sortTransactionsNewestFirst([fromTx, toTx, ...prevTransactions]),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(userId)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
      return { success: true };
    }

    if (!useOfflineQueueStore.getState().isOnline) {
      await useOfflineQueueStore.getState().enqueue({
        userId,
        entity: 'account_transfer',
        action: 'create',
        tempId: tempFromTxId,
        payload: {
          userId,
          fromAccountId,
          toAccountId,
          amount: transferAmount,
          date: txDate,
          note: cleanNote,
          fromNote: fromTx.note,
          toNote: toTx.note,
          category: SELF_TRANSFER_CATEGORY,
          transactionTime: transactionTime ?? null,
          tempFromTxId,
          tempToTxId,
        },
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const [fromRes, toRes] = await Promise.all([
        insertTransactionSafe(supabase, {
          user_id: userId,
          account_id: fromAccountId,
          type: 'expense',
          amount: transferAmount,
          category: SELF_TRANSFER_CATEGORY,
          note: fromTx.note,
          date: txDate,
          source: 'manual',
          transaction_time: transactionTime ?? null,
        }),
        insertTransactionSafe(supabase, {
          user_id: userId,
          account_id: toAccountId,
          type: 'income',
          amount: transferAmount,
          category: SELF_TRANSFER_CATEGORY,
          note: toTx.note,
          date: txDate,
          source: 'manual',
          transaction_time: transactionTime ?? null,
        }),
      ]);

      if (fromRes.error) throw fromRes.error;
      if (toRes.error) throw toRes.error;

      const insertedFromTx = {
        ...(fromRes.data as Transaction),
        transaction_time: (fromRes.data as Transaction).transaction_time ?? transactionTime ?? null,
      };
      const insertedToTx = {
        ...(toRes.data as Transaction),
        transaction_time: (toRes.data as Transaction).transaction_time ?? transactionTime ?? null,
      };
      if (transactionTime) {
        saveTransactionTimeMeta(userId, insertedFromTx.id, transactionTime);
        saveTransactionTimeMeta(userId, insertedToTx.id, transactionTime);
      }

      set((state) => ({
        transactions: sortTransactionsNewestFirst(
          deduplicateTransactions(
            state.transactions.map((t) => {
              if (t.id === tempFromTxId) return insertedFromTx;
              if (t.id === tempToTxId) return insertedToTx;
              return t;
            })
          )
        ),
      }));
      persistFinanceCache(get());
      persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId,
          entity: 'account_transfer',
          action: 'create',
          tempId: tempFromTxId,
          payload: {
            userId,
            fromAccountId,
            toAccountId,
            amount: transferAmount,
            date: txDate,
            note: cleanNote,
            fromNote: fromTx.note,
            toNote: toTx.note,
            category: SELF_TRANSFER_CATEGORY,
            transactionTime: transactionTime ?? null,
            tempFromTxId,
            tempToTxId,
          },
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, userId);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        transactions: prevTransactions,
        inlineError: `Could not complete transfer: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  updateTransferPair: async ({
    fromTxId,
    toTxId,
    fromAccountId,
    toAccountId,
    amount,
    date,
    note,
  }) => {
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];
    const oldFromTx = prevTransactions.find((t) => t.id === fromTxId);
    const oldToTx = prevTransactions.find((t) => t.id === toTxId);
    if (!oldFromTx || !oldToTx) {
      return { success: false, error: 'Linked transfer entries not found' };
    }

    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return { success: false, error: 'Please enter a valid transfer amount' };
    }
    if (fromAccountId === toAccountId) {
      return { success: false, error: 'Source and destination accounts must be different' };
    }

    const oldMonths = [(oldFromTx.date || '').slice(0, 7), (oldToTx.date || '').slice(0, 7)];
    const newMonth = (date || '').slice(0, 7);
    for (const m of [...oldMonths, newMonth]) {
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Month ${m} is permanently closed. Cannot edit historical records.`
            : `Month ${m} is locked. Unlock it first before editing.`,
        };
      }
    }

    const fromAcc = prevAccounts.find((a) => a.id === fromAccountId);
    const toAcc = prevAccounts.find((a) => a.id === toAccountId);
    if (!fromAcc || !toAcc) {
      return { success: false, error: 'Source or destination account not found' };
    }

    const nextCategory =
      toAcc.type === 'credit_card' && fromAcc.type !== 'credit_card'
        ? 'Credit Card Payment'
        : SELF_TRANSFER_CATEGORY;
    const isCardBill = nextCategory === 'Credit Card Payment';
    const cleanNote = note?.trim() || null;
    const fromNote =
      cleanNote || (isCardBill ? `Bill payment to ${toAcc.name}` : `Transfer to ${toAcc.name}`);
    const toNote =
      cleanNote || (isCardBill ? `Bill payment from ${fromAcc.name}` : `Transfer from ${fromAcc.name}`);

    const nextFromTx: Transaction = {
      ...oldFromTx,
      account_id: fromAccountId,
      amount: numAmount,
      category: nextCategory,
      date,
      note: fromNote,
    };
    const nextToTx: Transaction = {
      ...oldToTx,
      account_id: toAccountId,
      amount: numAmount,
      category: nextCategory,
      date,
      note: toNote,
    };

    const updatedAccounts = prevAccounts.map((acc) => {
      let balance = Number(acc.current_balance || 0);
      if (acc.id === oldFromTx.account_id) balance += Number(oldFromTx.amount || 0);
      if (acc.id === oldToTx.account_id) balance -= Number(oldToTx.amount || 0);
      if (acc.id === fromAccountId) balance -= numAmount;
      if (acc.id === toAccountId) balance += numAmount;
      return { ...acc, current_balance: balance };
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    set({
      accounts: reconciledAccounts,
      transactions: sortTransactionsNewestFirst(
        prevTransactions.map((t) => {
          if (t.id === fromTxId) return nextFromTx;
          if (t.id === toTxId) return nextToTx;
          return t;
        })
      ),
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(oldFromTx.user_id)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldFromTx.user_id);
      return { success: true };
    }

    const queuePayload = {
      fromTxId,
      toTxId,
      fromAccountId,
      toAccountId,
      creditCardId: toAccountId,
      amount: numAmount,
      category: nextCategory,
      date,
      note: cleanNote,
      fromNote,
      toNote,
    };

    if (
      !useOfflineQueueStore.getState().isOnline ||
      fromTxId.startsWith('temp_') ||
      toTxId.startsWith('temp_')
    ) {
      await useOfflineQueueStore.getState().enqueue({
        userId: oldFromTx.user_id,
        entity: 'account_transfer',
        action: 'update',
        targetId: fromTxId,
        payload: queuePayload,
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldFromTx.user_id);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    const fromUpdates = {
      account_id: fromAccountId,
      amount: numAmount,
      category: nextCategory,
      date,
      note: fromNote,
    };
    const toUpdates = {
      account_id: toAccountId,
      amount: numAmount,
      category: nextCategory,
      date,
      note: toNote,
    };

    try {
      const [resFrom, resTo] = await Promise.all([
        updateTransactionSafe(supabase, fromTxId, fromUpdates, { returnRow: true }),
        updateTransactionSafe(supabase, toTxId, toUpdates, { returnRow: true }),
      ]);
      if (resFrom.error) throw resFrom.error;
      if (resTo.error) throw resTo.error;

      set((state) => ({
        transactions: sortTransactionsNewestFirst(
          state.transactions.map((t) => {
            if (t.id === fromTxId && resFrom.data) return resFrom.data as Transaction;
            if (t.id === toTxId && resTo.data) return resTo.data as Transaction;
            return t;
          })
        ),
      }));
      persistFinanceCache(get());
      persistClearedCalibrations(clearedIds, reconciledAccounts, oldFromTx.user_id);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: oldFromTx.user_id,
          entity: 'account_transfer',
          action: 'update',
          targetId: fromTxId,
          payload: queuePayload,
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, oldFromTx.user_id);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        transactions: prevTransactions,
        inlineError: `Could not update transfer: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  updateCreditCardPaymentPair: async ({
    bankTxId,
    cardTxId,
    fromAccountId,
    creditCardId,
    amount,
    date,
    note,
  }) => {
    return get().updateTransferPair({
      fromTxId: bankTxId,
      toTxId: cardTxId,
      fromAccountId,
      toAccountId: creditCardId,
      amount,
      date,
      note,
    });
  },

  deleteTransferPair: async (fromTxId: string, toTxId: string) => {
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];
    const fromTx = prevTransactions.find((t) => t.id === fromTxId);
    const toTx = prevTransactions.find((t) => t.id === toTxId);
    if (!fromTx || !toTx) {
      return { success: false, error: 'Linked transfer entries not found' };
    }

    for (const tx of [fromTx, toTx]) {
      const m = (tx.date || '').slice(0, 7);
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Month ${m} is permanently closed. Cannot delete historical records.`
            : `Month ${m} is locked. Unlock it first before deleting.`,
        };
      }
    }

    const updatedAccounts = prevAccounts.map((acc) => {
      let balance = Number(acc.current_balance || 0);
      if (acc.id === fromTx.account_id) balance += Number(fromTx.amount || 0);
      if (acc.id === toTx.account_id) balance -= Number(toTx.amount || 0);
      return { ...acc, current_balance: balance };
    });
    const { accounts: reconciledAccounts, clearedIds } =
      stripCompletedCalibrations(updatedAccounts);

    set({
      transactions: prevTransactions.filter((t) => t.id !== fromTxId && t.id !== toTxId),
      accounts: reconciledAccounts,
      inlineError: null,
    });
    persistFinanceCache(get());

    if (isGuestUser(fromTx.user_id)) {
      persistClearedCalibrations(clearedIds, reconciledAccounts, fromTx.user_id);
      return { success: true };
    }

    if (
      !useOfflineQueueStore.getState().isOnline ||
      fromTxId.startsWith('temp_') ||
      toTxId.startsWith('temp_')
    ) {
      await useOfflineQueueStore.getState().enqueue({
        userId: fromTx.user_id,
        entity: 'account_transfer',
        action: 'delete',
        targetId: fromTxId,
        payload: { fromTxId, toTxId },
      });
      persistClearedCalibrations(clearedIds, reconciledAccounts, fromTx.user_id);
      set({ syncStatus: 'pending_sync', inlineError: null });
      return { success: true };
    }

    try {
      const { error } = await supabase
        .from('transactions')
        .delete()
        .in('id', [fromTxId, toTxId]);
      if (error) throw error;
      persistClearedCalibrations(clearedIds, reconciledAccounts, fromTx.user_id);
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: fromTx.user_id,
          entity: 'account_transfer',
          action: 'delete',
          targetId: fromTxId,
          payload: { fromTxId, toTxId },
        });
        persistClearedCalibrations(clearedIds, reconciledAccounts, fromTx.user_id);
        set({ syncStatus: 'pending_sync', inlineError: null });
        return { success: true };
      }
      set({
        accounts: prevAccounts,
        transactions: prevTransactions,
        inlineError: `Could not delete transfer: ${err.message || 'Network error'}. Rolled back.`,
      });
      return { success: false, error: err.message };
    }
  },

  deleteCreditCardPaymentPair: async (bankTxId: string, cardTxId: string) => {
    return get().deleteTransferPair(bankTxId, cardTxId);
  },

  triggerCloudSync: async () => {
    set({ syncStatus: 'syncing' });
    try {
      const isGuest =
        get().accounts.some((a) => a.user_id === 'guest_local_user') ||
        get().transactions.some((t) => t.user_id === 'guest_local_user');
      if (isGuest) {
        persistFinanceCache(get());
        const now = new Date().toISOString();
        set({ lastSyncedAt: now, syncStatus: 'synced' });
        return { success: true };
      }

      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData.session?.user?.id;
      if (!userId) {
        set({ syncStatus: 'error' });
        return { success: false, error: 'User is not authenticated' };
      }

      await useOfflineQueueStore.getState().flushQueue(userId, {
        onTempIdResolved: (entity, tempId, realRow) => {
          if (entity === 'account' && realRow?.id) {
            set((state) => ({
              accounts: deduplicateAccounts(
                state.accounts.map((a) => (a.id === tempId ? { ...a, ...realRow } : a))
              ),
              transactions: state.transactions.map((t) =>
                t.account_id === tempId ? { ...t, account_id: realRow.id } : t
              ),
            }));
          } else if (
            (entity === 'transaction' ||
              entity === 'account_transfer' ||
              entity === 'cc_payment') &&
            realRow?.id
          ) {
            set((state) => ({
              transactions: sortTransactionsNewestFirst(
                deduplicateTransactions(
                  state.transactions.map((t) => (t.id === tempId ? { ...t, ...realRow } : t))
                )
              ),
            }));
          }
        },
      });

      await get().fetchInitialData(userId);
      await get().fetchLoans();
      const remaining = useOfflineQueueStore
        .getState()
        .queue.filter((q) => q.userId === userId).length;
      const now = new Date().toISOString();
      set({ lastSyncedAt: now, syncStatus: remaining > 0 ? 'pending_sync' : 'synced' });
      return { success: true };
    } catch (err: any) {
      set({ syncStatus: 'error' });
      return { success: false, error: err.message || 'Sync failed' };
    }
  },

  migrateLocalDataToCloud: async (userId: string) => {
    set({ syncStatus: 'syncing' });
    try {
      const state = get();
      const localAccounts = state.accounts.map((a) => ({
        ...a,
        user_id: userId,
      }));
      const localTransactions = state.transactions.map((t) => ({
        ...t,
        user_id: userId,
      }));
      const localBorrows = state.borrows.map((b) => ({
        ...b,
        user_id: userId,
      }));
      const localBudgets = state.budgets.map((bg) => ({
        ...bg,
        user_id: userId,
      }));

      // 1. Upsert accounts
      if (localAccounts.length > 0) {
        const { error: accErr } = await supabase.from('accounts').upsert(
          localAccounts.map((a) => ({
            id: a.id,
            user_id: userId,
            name: a.name,
            type: a.type,
            current_balance: a.current_balance,
            credit_limit: a.credit_limit,
          }))
        );
        if (accErr) console.warn('[financeStore] Account migration warning:', accErr.message);
      }

      // 2. Upsert transactions
      if (localTransactions.length > 0) {
        const { error: txErr } = await supabase.from('transactions').upsert(
          localTransactions.map((t) => ({
            id: t.id,
            user_id: userId,
            account_id: t.account_id,
            type: t.type,
            amount: t.amount,
            category: t.category,
            note: t.note,
            date: t.date,
            source: t.source || 'manual',
          }))
        );
        if (txErr) console.warn('[financeStore] Transaction migration warning:', txErr.message);
      }

      // 3. Upsert borrows
      if (localBorrows.length > 0) {
        const { error: bErr } = await supabase.from('borrows').upsert(
          localBorrows.map((b) => ({
            id: b.id,
            user_id: userId,
            person_name: b.person_name,
            amount: b.amount,
            status: b.status,
            type: b.type,
            linked_transaction_id: b.linked_transaction_id,
            date: b.date,
          }))
        );
        if (bErr) console.warn('[financeStore] Borrow migration warning:', bErr.message);
      }

      // 4. Upsert budgets
      if (localBudgets.length > 0) {
        const { error: bgErr } = await supabase.from('budgets').upsert(
          localBudgets.map((bg) => ({
            id: bg.id,
            user_id: userId,
            category: bg.category,
            monthly_limit: bg.monthly_limit,
            month: bg.month,
          }))
        );
        if (bgErr) console.warn('[financeStore] Budget migration warning:', bgErr.message);
      }

      // Refresh full dataset from Supabase
      await get().fetchInitialData(userId);
      // Clean up the guest local cache now that it has been migrated to cloud
      await Promise.allSettled([
        AsyncStorage.removeItem(getStorageKey('guest_local_user')),
        AsyncStorage.removeItem(getCategoriesKey('guest_local_user')),
        AsyncStorage.removeItem(getAccountOrderKey('guest_local_user')),
      ]);
      set({ syncStatus: 'synced', lastSyncedAt: new Date().toISOString() });
      return { success: true };
    } catch (err: any) {
      set({ syncStatus: 'error' });
      return { success: false, error: err.message || 'Migration failed' };
    }
  },

  // Loans v2 Actions
  fetchLoans: async () => {
    await get().refreshLoansAndCoreData();
  },

  refreshLoansAndCoreData: async () => {
    const uid = get().currentUserId;
    if (!uid || isGuestUser(uid)) {
      return;
    }
    try {
      const [loansRes, paymentsRes, accountsRes, txRes] = await Promise.all([
        supabase
          .from('loans')
          .select('*')
          .eq('user_id', uid)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('loan_payments')
          .select('*')
          .eq('user_id', uid)
          .order('date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('accounts')
          .select('*')
          .eq('user_id', uid)
          .order('name', { ascending: true }),
        supabase
          .from('transactions')
          .select('*')
          .eq('user_id', uid)
          .order('date', { ascending: false })
          .limit(150),
      ]);

      const loans = !loansRes.error && loansRes.data ? (loansRes.data as Loan[]) : get().loans || [];
      const loanPayments = !paymentsRes.error && paymentsRes.data ? (paymentsRes.data as LoanPayment[]) : get().loanPayments || [];

      const currentAccounts = get().accounts || [];
      const metaMap = new Map(currentAccounts.map((a) => [a.id, a]));
      const rawRefreshedAccounts = accountsRes.data
        ? deduplicateAccounts(
            (accountsRes.data as Account[]).map((acc) =>
              applyAccountMeta(acc, metaMap.get(acc.id))
            )
          )
        : currentAccounts;
      const { accounts, clearedIds } = stripCompletedCalibrations(rawRefreshedAccounts);

      const rawTx = txRes.data ? deduplicateTransactions(txRes.data as Transaction[]) : get().transactions;
      const transactions = hydrateTransactions(rawTx, get().borrows, loans, loanPayments);

      set({
        loans,
        loanPayments,
        accounts,
        transactions,
      });
      persistFinanceCache(get());
      if (clearedIds.length > 0) {
        persistClearedCalibrations(clearedIds, accounts, uid);
      }
    } catch (err: any) {
      console.warn('[refreshLoansAndCoreData] Failed to refresh core data:', err?.message || err);
    }
  },

  createLoan: async (params: {
    person_name: string;
    type: LoanType;
    principal: number;
    date?: string;
    due_date?: string | null;
    account_id?: string | null;
  }) => {
    const uid = get().currentUserId;
    if (!uid) {
      return { success: false, error: 'User is not authenticated' };
    }

    const dateStr = params.date ? params.date.trim().slice(0, 10) : formatLocalDate(new Date());
    const loanMonth = dateStr.slice(0, 7);
    if (loanMonth && get().isMonthLocked(loanMonth)) {
      const lockStatus = getMonthLockStatus(loanMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${loanMonth} is permanently closed. Loans cannot be added to closed months.`
          : `${loanMonth} is locked. Unlock it with your password before adding loans.`,
      };
    }

    const dueDateStr = params.due_date ? params.due_date.trim().slice(0, 10) : null;
    const roundedPrincipal = Number(params.principal.toFixed(2));

    try {
      if (!useOfflineQueueStore.getState().isOnline) {
        throw new Error('Network request failed');
      }
      const { data, error } = await supabase.rpc('create_loan', {
        p_person_name: params.person_name.trim(),
        p_type: params.type,
        p_principal: roundedPrincipal,
        p_date: dateStr,
        p_due_date: dueDateStr,
        p_account_id: params.account_id || null,
      });

      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }

      await get().refreshLoansAndCoreData();
      return { success: true, data: data as Loan };
    } catch (err: any) {
      if (isNetworkError(err)) {
        const tempLoanId = `temp_loan_${Date.now()}`;
        const optimisticLoan: Loan = {
          id: tempLoanId,
          user_id: uid,
          person_name: params.person_name.trim(),
          type: params.type,
          principal: roundedPrincipal,
          date: dateStr,
          due_date: dueDateStr,
          linked_transaction_id: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        set((state) => ({
          loans: [optimisticLoan, ...state.loans],
          syncStatus: 'pending_sync',
        }));
        persistFinanceCache(get());
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'create',
          tempId: tempLoanId,
          payload: {
            person_name: params.person_name.trim(),
            type: params.type,
            principal: roundedPrincipal,
            date: dateStr,
            due_date: dueDateStr,
            account_id: params.account_id || null,
          },
        });
        return { success: true, data: optimisticLoan };
      }
      return { success: false, error: err?.message || 'Failed to create loan' };
    }
  },

  settlePersonLoans: async (params: {
    person_name: string;
    type: LoanType;
    amount: number;
    date?: string;
    account_id?: string | null;
  }) => {
    const uid = get().currentUserId;
    if (!uid) {
      return { success: false, error: 'User is not authenticated' };
    }

    const dateStr = params.date ? params.date.trim().slice(0, 10) : formatLocalDate(new Date());
    const settleMonth = dateStr.slice(0, 7);
    if (settleMonth && get().isMonthLocked(settleMonth)) {
      const lockStatus = getMonthLockStatus(settleMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${settleMonth} is permanently closed. Repayments cannot be backdated to closed months.`
          : `${settleMonth} is locked. Unlock it with your password before backdating repayments.`,
      };
    }

    const roundedAmount = Number(params.amount.toFixed(2));

    try {
      if (!useOfflineQueueStore.getState().isOnline) {
        throw new Error('Network request failed');
      }
      const { data, error } = await supabase.rpc('settle_person_loans', {
        p_person_name: params.person_name.trim(),
        p_type: params.type,
        p_amount: roundedAmount,
        p_date: dateStr,
        p_account_id: params.account_id || null,
      });

      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }

      await get().refreshLoansAndCoreData();
      return { success: true, data: (data as LoanPayment[]) || [] };
    } catch (err: any) {
      if (isNetworkError(err)) {
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan_settlement',
          action: 'create',
          payload: {
            person_name: params.person_name.trim(),
            type: params.type,
            amount: roundedAmount,
            date: dateStr,
            account_id: params.account_id || null,
          },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true, data: [] };
      }
      return { success: false, error: err?.message || 'Failed to settle loans' };
    }
  },

  updateLoan: async (params: {
    loan_id: string;
    person_name: string;
    principal: number;
    date: string;
    due_date?: string | null;
  }) => {
    const uid = get().currentUserId;
    if (!uid) {
      return { success: false, error: 'User is not authenticated' };
    }

    const existingLoan = get().loans.find((l) => l.id === params.loan_id);
    const oldMonth = existingLoan ? (existingLoan.date || existingLoan.created_at || '').slice(0, 7) : '';
    const dateStr = params.date ? params.date.trim().slice(0, 10) : formatLocalDate(new Date());
    const newMonth = dateStr.slice(0, 7);

    for (const m of [oldMonth, newMonth]) {
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `${m} is permanently closed. Loans in closed months cannot be edited.`
            : `${m} is locked. Unlock it with your password before editing this loan.`,
        };
      }
    }

    const dueDateStr = params.due_date ? params.due_date.trim().slice(0, 10) : null;
    const roundedPrincipal = Number(params.principal.toFixed(2));

    try {
      if (!useOfflineQueueStore.getState().isOnline || params.loan_id.startsWith('temp_loan_')) {
        throw new Error('Network request failed');
      }
      const { data, error } = await supabase.rpc('update_loan', {
        p_loan_id: params.loan_id,
        p_person_name: params.person_name.trim(),
        p_principal: roundedPrincipal,
        p_date: dateStr,
        p_due_date: dueDateStr,
      });

      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }

      await get().refreshLoansAndCoreData();
      return { success: true, data: data as Loan };
    } catch (err: any) {
      if (isNetworkError(err)) {
        set((state) => ({
          loans: state.loans.map((l) =>
            l.id === params.loan_id
              ? {
                  ...l,
                  person_name: params.person_name.trim(),
                  principal: roundedPrincipal,
                  date: dateStr,
                  due_date: dueDateStr,
                  updated_at: new Date().toISOString(),
                }
              : l
          ),
          syncStatus: 'pending_sync',
        }));
        persistFinanceCache(get());
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'update',
          targetId: params.loan_id,
          payload: {
            person_name: params.person_name.trim(),
            principal: roundedPrincipal,
            date: dateStr,
            due_date: dueDateStr,
          },
        });
        return { success: true };
      }
      return { success: false, error: err?.message || 'Failed to update loan' };
    }
  },

  deleteLoan: async (loan_id: string) => {
    const uid = get().currentUserId;
    if (!uid) {
      return { success: false, error: 'User is not authenticated' };
    }

    const existingLoan = get().loans.find((l) => l.id === loan_id);
    const loanMonth = existingLoan ? (existingLoan.date || existingLoan.created_at || '').slice(0, 7) : '';
    if (loanMonth && get().isMonthLocked(loanMonth)) {
      const lockStatus = getMonthLockStatus(loanMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${loanMonth} is permanently closed. Loans in closed months cannot be deleted.`
          : `${loanMonth} is locked. Unlock it with your password before deleting this loan.`,
      };
    }

    try {
      if (!useOfflineQueueStore.getState().isOnline || loan_id.startsWith('temp_loan_')) {
        throw new Error('Network request failed');
      }
      const { error } = await supabase.rpc('delete_loan', {
        p_loan_id: loan_id,
      });

      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }

      await get().refreshLoansAndCoreData();
      return { success: true };
    } catch (err: any) {
      if (isNetworkError(err)) {
        set((state) => ({
          loans: state.loans.filter((l) => l.id !== loan_id),
          syncStatus: 'pending_sync',
        }));
        persistFinanceCache(get());
        await useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'delete',
          targetId: loan_id,
          payload: {},
        });
        return { success: true };
      }
      return { success: false, error: err?.message || 'Failed to delete loan' };
    }
  },

  ensureMonthlySnapshot: async (month: string) => {
    const uid = get().currentUserId;
    if (!uid) return null;

    const currentMonth = getCurrentMonthString();
    if (month >= currentMonth) return null;

    const lockStatus = getMonthLockStatus(month);
    const existing = get().monthlySnapshots.find((s) => s.month === month);

    // Never overwrite a finalized snapshot or a locked snapshot unless it needs finalization
    if (existing?.is_finalized) {
      return existing;
    }
    if (existing && get().isMonthLocked(month) && !lockStatus.isFullyClosed) {
      return existing;
    }

    const { accounts, transactions, loans, loanPayments } = get();
    const historicalAccounts = getHistoricalAccountBalances(accounts, transactions, month);
    const activeLoans = getHistoricalBorrows([], transactions, month, loans, loanPayments);

    const liquidTotal = historicalAccounts
      .filter((a) => a.type === 'bank' || a.type === 'cash')
      .reduce((sum, a) => sum + Number(a.current_balance || 0), 0);

    const totalCreditDebt = historicalAccounts
      .filter((a) => a.type === 'credit_card')
      .reduce((sum, a) => sum + Math.abs(Math.min(0, Number(a.current_balance || 0))), 0);

    let lentPaise = 0;
    let borrowedPaise = 0;
    const loansSnapshot: MonthlySnapshotLoan[] = activeLoans.map((l) => {
      const amt = Number(l.amount || 0);
      if (l.type === 'borrowed') {
        borrowedPaise += toPaise(amt);
      } else {
        lentPaise += toPaise(amt);
      }
      return {
        id: l.id,
        person_name: l.person_name,
        type: l.type === 'borrowed' ? 'borrowed' : 'lent',
        amount: amt,
        date: l.date,
        linked_transaction_id: l.linked_transaction_id,
      };
    });

    const totalLent = fromPaise(lentPaise);
    const totalBorrowed = fromPaise(borrowedPaise);
    const netWorth = liquidTotal + totalLent - totalBorrowed - totalCreditDebt;

    const monthTxs = transactions.filter((t) => (t.date || '').startsWith(month));
    const totalIncome = monthTxs
      .filter((t) => t.type === 'income' && !isInternalTransferTx(t))
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);
    const totalExpense = monthTxs
      .filter((t) => t.type === 'expense' && !isInternalTransferTx(t))
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);

    const accountsSnapshot: MonthlySnapshotAccount[] = historicalAccounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      current_balance: Number(a.current_balance || 0),
      credit_limit: a.credit_limit ?? null,
    }));

    const snapshot: MonthlySnapshot = {
      id: existing?.id,
      user_id: uid,
      month,
      net_worth: Number(netWorth.toFixed(2)),
      liquid_total: Number(liquidTotal.toFixed(2)),
      total_lent: Number(totalLent.toFixed(2)),
      total_borrowed: Number(totalBorrowed.toFixed(2)),
      total_credit_debt: Number(totalCreditDebt.toFixed(2)),
      total_income: Number(totalIncome.toFixed(2)),
      total_expense: Number(totalExpense.toFixed(2)),
      accounts_snapshot: accountsSnapshot,
      loans_snapshot: loansSnapshot,
      is_finalized: lockStatus.isFullyClosed,
      updated_at: new Date().toISOString(),
    };

    const nextSnapshots = existing
      ? get().monthlySnapshots.map((s) => (s.month === month ? snapshot : s))
      : [snapshot, ...get().monthlySnapshots];

    set({ monthlySnapshots: nextSnapshots });
    persistFinanceCache(get());

    if (!isGuestUser(uid)) {
      try {
        const { data, error } = await supabase
          .from('monthly_snapshots')
          .upsert(
            {
              user_id: uid,
              month: snapshot.month,
              net_worth: snapshot.net_worth,
              liquid_total: snapshot.liquid_total,
              total_lent: snapshot.total_lent,
              total_borrowed: snapshot.total_borrowed,
              total_credit_debt: snapshot.total_credit_debt,
              total_income: snapshot.total_income,
              total_expense: snapshot.total_expense,
              accounts_snapshot: snapshot.accounts_snapshot,
              loans_snapshot: snapshot.loans_snapshot,
              is_finalized: snapshot.is_finalized,
            },
            { onConflict: 'user_id,month' }
          )
          .select()
          .single();

        if (!error && data) {
          const saved = data as MonthlySnapshot;
          set((state) => ({
            monthlySnapshots: state.monthlySnapshots.map((s) =>
              s.month === month ? saved : s
            ),
          }));
          persistFinanceCache(get());
          return saved;
        }
      } catch {
        // Non-blocking: local snapshot remains cached even if offline or migration pending
      }
    }

    return snapshot;
  },

  clearAllLocalData: async () => {
    const uid = get().currentUserId;
    set({
      accounts: [],
      transactions: [],
      borrows: [],
      loans: [],
      loanPayments: [],
      monthlySnapshots: [],
      budgets: [],
      budgetSummaries: [],
      excludedSpendingCategories: [],
      excludedSpendingTxIds: [],
      netWorthExcludedAccountIds: [],
      netWorthExcludeLent: false,
      netWorthExcludeBorrowed: false,
      lastSyncedAt: null,
      syncStatus: 'idle',
    });
    await Promise.allSettled([
      AsyncStorage.removeItem(getStorageKey(uid)),
      AsyncStorage.removeItem(getCategoriesKey(uid)),
      AsyncStorage.removeItem(getIncomeCategoriesKey(uid)),
      AsyncStorage.removeItem(getDeletedIncomeCategoriesKey(uid)),
      AsyncStorage.removeItem(getAccountOrderKey(uid)),
      AsyncStorage.removeItem(getAccountMetaKey(uid)),
      AsyncStorage.removeItem(getSpendingAndNetWorthPrefsKey(uid)),
    ]);
  },

  resetForSignOut: () => {
    const { activeChannel } = get();
    if (activeChannel) {
      try {
        supabase.removeChannel(activeChannel);
      } catch {}
    }
    set({
      accounts: [],
      transactions: [],
      borrows: [],
      loans: [],
      loanPayments: [],
      budgets: [],
      budgetSummaries: [],
      categories: DEFAULT_STUDENT_CATEGORIES,
      incomeCategories: [...DEFAULT_INCOME_CATEGORIES_LIST],
      excludedSpendingCategories: [],
      excludedSpendingTxIds: [],
      netWorthExcludedAccountIds: [],
      netWorthExcludeLent: false,
      netWorthExcludeBorrowed: false,
      selectedMonth: getCurrentMonthString(),
      currentUserId: null,
      activeChannel: null,
      lastSyncedAt: null,
      syncStatus: 'idle',
      inlineError: null,
      isInitialLoading: false,
    });
  },
}));
