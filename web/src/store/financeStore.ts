// web/src/store/financeStore.ts
import { create } from 'zustand';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../services/supabase';
import { useOfflineQueueStore, isNetworkError } from './offlineQueueStore';
import { useSettingsStore } from './settingsStore';
import { useMerchantRulesStore } from './merchantRulesStore';
import { formatLocalDate, calculateOutstanding } from '@shared/utils/loans';
import {
  getCreditCardCycleDates,
  getCurrentMonthString,
  DEFAULT_INCOME_CATEGORIES_LIST,
  mergeIncomeCategoriesWithDefaults,
  SELF_TRANSFER_CATEGORY,
  isInternalTransferTx,
  isReservedTransferCategory,
  findPairedInternalTransfer,
  isTxExcludedFromSpending,
  isTxManuallyExcludedFromSpending,
  type SpendingExclusionFilter,
} from '@shared/utils/financeMath';
import { sortTransactionsNewestFirst } from '@shared/utils/transactionSort';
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
  isSchemaColumnOrTableMissingError,
  markSchemaCapabilityMissing,
  type SyncedAiOverviewEntry,
} from '@shared/utils/supabaseSync';
import type {
  Account,
  Transaction,
  Borrow,
  Budget,
  BudgetSummary,
  Loan,
  LoanPayment,
  LoanType,
  MonthlySnapshot,
  UserPreferences,
} from '@shared/types/database';
import { getErrorMessage } from '../utils/errors';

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

const getCacheKey = (uid: string) => `@web_finance_cache_${uid}_v2`;
const getCategoriesKey = (uid: string) => `@web_finance_categories_${uid}_v2`;
const getDeletedCategoriesKey = (uid: string) => `@web_finance_deleted_categories_${uid}_v2`;
const getIncomeCategoriesKey = (uid: string) => `@web_finance_income_categories_${uid}_v1`;
const getDeletedIncomeCategoriesKey = (uid: string) => `@web_finance_deleted_income_categories_${uid}_v1`;
const getLegacyCategoriesKey = (uid: string) => `@web_finance_categories_${uid}_v1`;
const getLegacyDeletedCategoriesKey = (uid: string) => `@web_finance_deleted_categories_${uid}_v1`;
const getAccountOrderKey = (uid: string) => `@web_finance_account_order_${uid}_v1`;
const getAccountMetaKey = (uid: string) => `@web_finance_account_meta_${uid}_v1`;
const getAiOverviewKey = (uid: string) => `@web_finance_ai_overviews_${uid}_v1`;
const getPendingAiOverviewKey = (uid: string) => `@web_finance_pending_ai_overviews_${uid}_v1`;
const getTxTimeMetaKey = (uid: string) => `@web_tx_time_meta_${uid}_v1`;
const getSpendingNwPrefsKey = (uid: string) => `@web_finance_spending_nw_prefs_${uid}_v1`;

interface LocalSpendingAndNwPrefs {
  excludedSpendingCategories?: string[];
  excludedSpendingTxIds?: string[];
  netWorthExcludedAccountIds?: string[];
  netWorthExcludeLent?: boolean;
  netWorthExcludeBorrowed?: boolean;
}

const loadLocalSpendingNwPrefs = (uid: string): LocalSpendingAndNwPrefs => {
  try {
    const raw = localStorage.getItem(getSpendingNwPrefsKey(uid));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const saveLocalSpendingNwPrefs = (uid: string | null | undefined, prefs: LocalSpendingAndNwPrefs) => {
  if (!uid) return;
  try {
    localStorage.setItem(getSpendingNwPrefsKey(uid), JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
};

const loadTxTimeMeta = (uid: string): Record<string, string> => {
  try {
    const raw = localStorage.getItem(getTxTimeMetaKey(uid));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const saveTxTimeMeta = (uid: string, txId: string, time: string | null | undefined) => {
  if (!uid || !txId || !time) return;
  try {
    const map = loadTxTimeMeta(uid);
    map[txId] = time;
    localStorage.setItem(getTxTimeMetaKey(uid), JSON.stringify(map));
  } catch {
    /* ignore */
  }
};

const formatPaidByFriendNote = (friendName: string, note?: string | null): string => {
  const cleanFriend = friendName.trim() || 'Friend';
  const prefix = `[Paid by ${cleanFriend}]`;
  const cleanNote = (note || '').trim();
  if (!cleanNote) return prefix;
  return /^\[Paid by /i.test(cleanNote) ? cleanNote : `${prefix} ${cleanNote}`;
};

const hydrateTransactionsWeb = (
  transactions: Transaction[],
  loans: Loan[] = [],
  uid?: string | null
): Transaction[] => {
  const loanMap = new Map<string, Loan>();
  for (const l of loans || []) {
    if (l.linked_transaction_id) {
      loanMap.set(l.linked_transaction_id, l);
    }
  }
  const timeMeta = uid ? loadTxTimeMeta(uid) : {};
  const hydrated = transactions.map((tx) => {
    const linkedLoan = loanMap.get(tx.id);
    const resolvedTime = tx.transaction_time ?? timeMeta[tx.id] ?? null;
    let friendName = tx.friend_name || null;
    let isPaidByFriend = Boolean(tx.paid_by_friend);

    if (tx.type === 'expense' && linkedLoan && linkedLoan.type === 'borrowed') {
      isPaidByFriend = true;
      if (!friendName) friendName = linkedLoan.person_name.trim();
    } else if (tx.type === 'expense' && tx.note && /\[Paid by ([^\]]+)\]/i.test(tx.note)) {
      const m = tx.note.match(/\[Paid by ([^\]]+)\]/i);
      if (m && m[1]) {
        isPaidByFriend = true;
        if (!friendName) friendName = m[1].trim();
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

let activeRealtimeUserId: string | null = null;
let realtimeUnsubscribeTimer: ReturnType<typeof setTimeout> | null = null;

type AccountMetaMap = Record<
  string,
  {
    bank_preset?: string | null;
    card_issuer?: string | null;
    custom_icon?: string | null;
    custom_color?: string | null;
    billing_cycle_day?: number | null;
    payment_due_day?: number | null;
    current_statement_billed_due?: number | null;
    current_statement_date?: string | null;
  }
>;

const loadLocalAccountMeta = (uid: string): AccountMetaMap => {
  try {
    const raw = localStorage.getItem(getAccountMetaKey(uid));
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const saveLocalAccountMeta = (uid: string, accountId: string, meta: AccountMetaMap[string]) => {
  try {
    const current = loadLocalAccountMeta(uid);
    current[accountId] = { ...(current[accountId] || {}), ...meta };
    localStorage.setItem(getAccountMetaKey(uid), JSON.stringify(current));
  } catch {
    /* ignore storage error */
  }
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
    const ia = orderMap.has(a.id)
      ? (orderMap.get(a.id) as number)
      : typeof a.display_order === 'number'
      ? a.display_order
      : 9999;
    const ib = orderMap.has(b.id)
      ? (orderMap.get(b.id) as number)
      : typeof b.display_order === 'number'
      ? b.display_order
      : 9999;
    return ia - ib;
  });
};

const mergeCategoriesClean = (
  saved: string[] | null,
  _transactions: Transaction[],
  _budgets: Budget[],
  deleted: string[]
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  const delSet = new Set(deleted.map((d) => d.trim().toLowerCase()));

  const add = (c?: string | null) => {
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
    if (delSet.has(lower)) return;
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  };

  // Match mobile mergeCategoriesWithDefaults:
  // 1. User's saved custom categories (primary source of truth)
  const hasUserCustomCategories = saved !== null && Array.isArray(saved);
  if (hasUserCustomCategories) {
    saved.forEach(add);
  }

  // 2. Default templates ONLY if user has never saved custom categories or all saved were removed
  if (!hasUserCustomCategories || out.length === 0) {
    DEFAULT_STUDENT_CATEGORIES.forEach(add);
  }

  // 3. Ensure fallback category ('Other' or 'Others') is always present
  if (!seen.has('other') && !seen.has('others')) {
    seen.add('other');
    out.push('Other');
  }
  return out;
};

export interface MonthLockStatus {
  isPast: boolean;
  isFullyClosed: boolean;
  canUnlockWithPassword: boolean;
  deadlineDate: Date | null;
  deadlineLabel: string | null;
}

/**
 * Same month-lock rule as the mobile app:
 * Past months are locked by default. Within the 4-day grace window of the next month,
 * they can be unlocked temporarily; after day 4, they are permanently closed.
 */
export const getMonthLockStatus = (month: string, refDate?: Date): MonthLockStatus => {
  const now = refDate || new Date();
  const currentMonth = getCurrentMonthString();
  if (!month || month >= currentMonth) {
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

export interface FinanceState {
  currentUserId: string | null;
  selectedMonth: string;
  accounts: Account[];
  transactions: Transaction[];
  borrows: Borrow[];
  loans: Loan[];
  loanPayments: LoanPayment[];
  budgets: Budget[];
  budgetSummaries: BudgetSummary[];
  monthlySnapshots: MonthlySnapshot[];
  categories: string[];
  incomeCategories: string[];
  excludedSpendingCategories: string[];
  excludedSpendingTxIds: string[];
  netWorthExcludedAccountIds: string[];
  netWorthExcludeLent: boolean;
  netWorthExcludeBorrowed: boolean;
  aiOverviews: Record<string, SyncedAiOverviewEntry>;
  unlockedMonths: Record<string, number>;
  isInitialLoading: boolean;
  inlineError: string | null;
  activeChannel: RealtimeChannel | null;
  lastSyncedAt: string | null;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'pending_sync' | 'error';

  setInlineError: (error: string | null) => void;
  setSelectedMonth: (month: string) => void;
  unlockMonth: (month: string, durationMinutes?: number) => void;
  lockMonth: (month: string) => void;
  isMonthLocked: (month: string) => boolean;
  getUnlockRemainingSeconds: (month: string) => number;
  loadCachedData: (userId: string) => void;
  fetchInitialData: (userId: string) => Promise<void>;
  subscribeRealtime: (userId: string) => void;
  unsubscribeRealtime: () => void;
  triggerCloudSync: () => Promise<{ success: boolean; error?: string }>;
  resetForSignOut: () => void;

  // Categories
  addCategory: (category: string) => void;
  updateCategory: (oldCategory: string, newCategory: string) => Promise<{ success: boolean; error?: string }>;
  removeCategory: (category: string) => Promise<{ success: boolean; error?: string }>;
  reorderCategories: (categories: string[]) => void;
  resetCategoriesToDefault: () => void;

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

  // Income Categories
  addIncomeCategory: (category: string) => void;
  updateIncomeCategory: (oldCategory: string, newCategory: string) => Promise<{ success: boolean; error?: string }>;
  removeIncomeCategory: (category: string) => Promise<{ success: boolean; error?: string }>;
  reorderIncomeCategories: (categories: string[]) => void;
  resetIncomeCategoriesToDefault: () => void;

  // AI Overviews
  saveAiOverview: (month: string, text: string, generatedAt: string) => Promise<void>;

  // Transactions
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

  // Accounts
  createAccountOptimistic: (
    accData: Omit<Account, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<{ success: boolean; error?: string; account?: Account }>;
  updateAccountOptimistic: (
    accountId: string,
    updates: Partial<Omit<Account, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
  ) => Promise<{ success: boolean; error?: string }>;
  deleteAccountOptimistic: (
    accountId: string
  ) => Promise<{ success: boolean; error?: string }>;
  reorderAccounts: (newAccounts: Account[]) => void;
  payCreditCardBill: (
    creditCardId: string,
    fromAccountId: string,
    amount: number,
    userId: string,
    date?: string,
    note?: string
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

  // Budgets
  setBudgetOptimistic: (
    budgetData: Omit<Budget, 'id' | 'created_at' | 'updated_at'>
  ) => Promise<{ success: boolean; error?: string }>;
  deleteBudgetOptimistic: (
    budgetId: string,
    category?: string | null,
    month?: string,
    userId?: string
  ) => Promise<{ success: boolean; error?: string }>;

  // Loans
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
  }) => Promise<{ success: boolean; error?: string }>;
  updateLoan: (params: {
    loan_id: string;
    person_name: string;
    principal: number;
    date: string;
    due_date?: string | null;
  }) => Promise<{ success: boolean; error?: string }>;
  deleteLoan: (loan_id: string) => Promise<{ success: boolean; error?: string }>;
}

const persistCache = (state: FinanceState) => {
  if (!state.currentUserId) return;
  try {
    localStorage.setItem(
      getCacheKey(state.currentUserId),
      JSON.stringify({
        accounts: state.accounts,
        transactions: state.transactions,
        borrows: state.borrows,
        loans: state.loans,
        loanPayments: state.loanPayments,
        budgets: state.budgets,
        budgetSummaries: state.budgetSummaries,
        monthlySnapshots: state.monthlySnapshots,
      })
    );
  } catch {
    // ignore storage errors
  }
};

const computeBudgetSummaries = (
  budgets: Budget[],
  transactions: Transaction[],
  month: string,
  filter?: SpendingExclusionFilter | null
): BudgetSummary[] => {
  const monthExpenses = transactions.filter(
    (t) =>
      t.type === 'expense' &&
      !isInternalTransferTx(t) &&
      (t.date || '').startsWith(month)
  );
  return budgets
    .filter((b) => b.month === month)
    .map((b) => {
      const spent = monthExpenses
        .filter((t) =>
          b.category === null
            ? !isTxExcludedFromSpending(t, filter)
            : t.category?.toLowerCase() === b.category.toLowerCase() &&
              !isTxManuallyExcludedFromSpending(t, filter?.excludedTxIds)
        )
        .reduce((sum, t) => sum + Number(t.amount || 0), 0);
      const limit = Number(b.monthly_limit || 0);
      return {
        budget_id: b.id,
        user_id: b.user_id,
        category: b.category,
        monthly_limit: limit,
        month: b.month,
        spent,
        remaining: limit - spent,
        spent_percentage: limit > 0 ? Math.round((spent / limit) * 100) : 0,
        created_at: b.created_at,
        updated_at: b.updated_at,
      };
    });
};

export const useFinanceStore = create<FinanceState>((set, get) => ({
  currentUserId: null,
  selectedMonth: getCurrentMonthString(),
  accounts: [],
  transactions: [],
  borrows: [],
  loans: [],
  loanPayments: [],
  budgets: [],
  budgetSummaries: [],
  monthlySnapshots: [],
  categories: DEFAULT_STUDENT_CATEGORIES,
  incomeCategories: [...DEFAULT_INCOME_CATEGORIES_LIST],
  excludedSpendingCategories: [],
  excludedSpendingTxIds: [],
  netWorthExcludedAccountIds: [],
  netWorthExcludeLent: false,
  netWorthExcludeBorrowed: false,
  aiOverviews: {},
  unlockedMonths: {},
  isInitialLoading: true,
  inlineError: null,
  activeChannel: null,
  lastSyncedAt: null,
  syncStatus: 'idle',

  setInlineError: (error) => set({ inlineError: error }),

  unlockMonth: (month, durationMinutes = 30) => {
    const status = getMonthLockStatus(month);
    if (status.isFullyClosed) return;
    const expiry = Date.now() + durationMinutes * 60 * 1000;
    set((state) => ({
      unlockedMonths: { ...state.unlockedMonths, [month]: expiry },
    }));
  },

  lockMonth: (month) => {
    set((state) => {
      const next = { ...state.unlockedMonths };
      delete next[month];
      return { unlockedMonths: next };
    });
  },

  isMonthLocked: (month) => {
    const status = getMonthLockStatus(month);
    if (!status.isPast) return false;
    if (status.isFullyClosed) return true;
    const expiry = get().unlockedMonths[month];
    return !(expiry && Date.now() < expiry);
  },

  getUnlockRemainingSeconds: (month) => {
    const expiry = get().unlockedMonths[month];
    if (!expiry) return 0;
    return Math.max(0, Math.floor((expiry - Date.now()) / 1000));
  },

  setSelectedMonth: (month) => {
    set((state) => ({
      selectedMonth: month,
      budgetSummaries: computeBudgetSummaries(state.budgets, state.transactions, month, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
    }));
  },

  loadCachedData: (userId) => {
    if (!userId) return;
    set({ currentUserId: userId });
    useOfflineQueueStore.getState().loadQueue(userId);

    try {
      // Remove legacy v1 category cache that could contain pre-parity scaffold defaults
      localStorage.removeItem(getLegacyCategoriesKey(userId));
      localStorage.removeItem(getLegacyDeletedCategoriesKey(userId));

      const rawCats = localStorage.getItem(getCategoriesKey(userId));
      const rawDelCats = localStorage.getItem(getDeletedCategoriesKey(userId));
      const savedCats: string[] | null = rawCats ? JSON.parse(rawCats) : null;
      const delCats: string[] = rawDelCats ? JSON.parse(rawDelCats) : [];
      const cats = mergeCategoriesClean(savedCats, [], [], delCats);
      const rawIncCats = localStorage.getItem(getIncomeCategoriesKey(userId));
      const rawDelIncCats = localStorage.getItem(getDeletedIncomeCategoriesKey(userId));
      const savedIncCats: string[] | null = rawIncCats ? JSON.parse(rawIncCats) : null;
      const delIncCats: string[] = rawDelIncCats ? JSON.parse(rawDelIncCats) : [];
      const incCats = mergeIncomeCategoriesWithDefaults(savedIncCats, delIncCats);
      const rawAi = localStorage.getItem(getAiOverviewKey(userId));
      const aiOverviews: Record<string, SyncedAiOverviewEntry> = rawAi ? JSON.parse(rawAi) : {};
      const localNwPrefs = loadLocalSpendingNwPrefs(userId);
      const excludedSpendingCategories = Array.isArray(localNwPrefs.excludedSpendingCategories)
        ? localNwPrefs.excludedSpendingCategories
        : [];
      const excludedSpendingTxIds = Array.isArray(localNwPrefs.excludedSpendingTxIds)
        ? localNwPrefs.excludedSpendingTxIds
        : [];
      const netWorthExcludedAccountIds = Array.isArray(localNwPrefs.netWorthExcludedAccountIds)
        ? localNwPrefs.netWorthExcludedAccountIds
        : [];
      const netWorthExcludeLent = Boolean(localNwPrefs.netWorthExcludeLent);
      const netWorthExcludeBorrowed = Boolean(localNwPrefs.netWorthExcludeBorrowed);
      const rawCache = localStorage.getItem(getCacheKey(userId));
      const metaMap = loadLocalAccountMeta(userId);
      const orderRaw = localStorage.getItem(getAccountOrderKey(userId));
      const orderIds: string[] | null = orderRaw ? JSON.parse(orderRaw) : null;

      if (rawCache) {
        const parsed = JSON.parse(rawCache);
        const month = get().selectedMonth;
        const budgets = parsed.budgets || [];
        const loans: Loan[] = parsed.loans || [];
        const exIdSet = new Set(excludedSpendingTxIds);
        const transactions = hydrateTransactionsWeb(parsed.transactions || [], loans, userId).map((t) =>
          t.exclude_from_spending || exIdSet.has(t.id) ? { ...t, exclude_from_spending: true } : t
        );
        const rawAccounts: Account[] = (parsed.accounts || []).map((a: Account) => ({
          ...a,
          ...(metaMap[a.id] || {}),
        }));
        const accounts = sortAccountsByOrder(rawAccounts, orderIds);
        set({
          accounts,
          transactions,
          borrows: parsed.borrows || [],
          loans,
          loanPayments: parsed.loanPayments || [],
          budgets,
          budgetSummaries: computeBudgetSummaries(budgets, transactions, month, {
            excludedCategories: excludedSpendingCategories,
            excludedTxIds: excludedSpendingTxIds,
          }),
          monthlySnapshots: Array.isArray(parsed.monthlySnapshots) ? parsed.monthlySnapshots : [],
          categories: cats,
          incomeCategories: incCats,
          excludedSpendingCategories,
          excludedSpendingTxIds,
          netWorthExcludedAccountIds,
          netWorthExcludeLent,
          netWorthExcludeBorrowed,
          aiOverviews,
          isInitialLoading: false,
        });
      } else {
        set({
          categories: cats,
          incomeCategories: incCats,
          excludedSpendingCategories,
          excludedSpendingTxIds,
          netWorthExcludedAccountIds,
          netWorthExcludeLent,
          netWorthExcludeBorrowed,
          aiOverviews,
          isInitialLoading: false,
        });
      }
    } catch {
      set({ isInitialLoading: false });
    }
  },

  fetchInitialData: async (userId) => {
    if (!userId) return;
    set({ currentUserId: userId });
    try {
      const [
        accRes,
        txRes,
        budRes,
        borRes,
        loanRes,
        payRes,
        snapRes,
        profilePrefs,
        remoteAiOverviews,
      ] = await Promise.all([
        supabase.from('accounts').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
        supabase.from('transactions').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(1000),
        supabase.from('budgets').select('*').eq('user_id', userId),
        supabase.from('borrows').select('*').eq('user_id', userId).order('date', { ascending: false }),
        isSchemaCapabilityMissing(supabase, 'loans')
          ? Promise.resolve({ data: null, error: null })
          : supabase.from('loans').select('*').eq('user_id', userId).order('date', { ascending: false }),
        isSchemaCapabilityMissing(supabase, 'loan_payments')
          ? Promise.resolve({ data: null, error: null })
          : supabase.from('loan_payments').select('*').eq('user_id', userId).order('date', { ascending: false }),
        isSchemaCapabilityMissing(supabase, 'monthly_snapshots')
          ? Promise.resolve({ data: null, error: null })
          : supabase.from('monthly_snapshots').select('*').eq('user_id', userId).order('month', { ascending: false }),
        fetchProfilePreferencesSafe(supabase, userId),
        fetchAiOverviewsSafe(supabase, userId),
      ]);

      if (accRes.error) throw accRes.error;
      if (txRes.error) throw txRes.error;
      if (loanRes.error && isSchemaColumnOrTableMissingError(loanRes.error)) {
        markSchemaCapabilityMissing(supabase, 'loans');
      }
      if (payRes.error && isSchemaColumnOrTableMissingError(payRes.error)) {
        markSchemaCapabilityMissing(supabase, 'loan_payments');
      }
      if (snapRes.error && isSchemaColumnOrTableMissingError(snapRes.error)) {
        markSchemaCapabilityMissing(supabase, 'monthly_snapshots');
      }

      if (profilePrefs) {
        useSettingsStore.getState().applySyncedPreferences(profilePrefs);
      }

      const localMeta = loadLocalAccountMeta(userId);
      const remoteMeta = profilePrefs?.account_meta || {};
      const mergedMeta = { ...localMeta, ...remoteMeta };

      const rawAccounts: Account[] = ((accRes.data as Account[]) || []).map((acc) => {
        const meta = mergedMeta[acc.id];
        if (!meta) return acc;
        return {
          ...acc,
          billing_cycle_day: acc.billing_cycle_day ?? meta.billing_cycle_day ?? null,
          payment_due_day: acc.payment_due_day ?? meta.payment_due_day ?? null,
          current_statement_billed_due: acc.current_statement_billed_due ?? meta.current_statement_billed_due ?? null,
          current_statement_date: acc.current_statement_date ?? meta.current_statement_date ?? null,
          bank_preset: acc.bank_preset ?? meta.bank_preset ?? null,
          card_issuer: acc.card_issuer ?? meta.card_issuer ?? null,
          custom_icon: acc.custom_icon ?? meta.custom_icon ?? null,
          custom_color: acc.custom_color ?? meta.custom_color ?? null,
        };
      });

      let orderIds: string[] | null = null;
      if (profilePrefs?.account_order && Array.isArray(profilePrefs.account_order)) {
        orderIds = profilePrefs.account_order;
        localStorage.setItem(getAccountOrderKey(userId), JSON.stringify(orderIds));
      } else {
        try {
          const orderRaw = localStorage.getItem(getAccountOrderKey(userId));
          if (orderRaw) orderIds = JSON.parse(orderRaw);
        } catch {
          /* ignore */
        }
      }

      const accounts = sortAccountsByOrder(rawAccounts, orderIds);
      const loans = (!loanRes.error && (loanRes.data as Loan[])) || [];
      const localNwPrefs = loadLocalSpendingNwPrefs(userId);
      const excludedSpendingCategories = Array.isArray(profilePrefs?.excluded_spending_categories)
        ? profilePrefs.excluded_spending_categories
        : Array.isArray(localNwPrefs.excludedSpendingCategories)
        ? localNwPrefs.excludedSpendingCategories
        : [];
      const excludedSpendingTxIds = Array.isArray(profilePrefs?.excluded_spending_tx_ids)
        ? profilePrefs.excluded_spending_tx_ids
        : Array.isArray(localNwPrefs.excludedSpendingTxIds)
        ? localNwPrefs.excludedSpendingTxIds
        : [];
      const netWorthExcludedAccountIds = Array.isArray(profilePrefs?.net_worth_excluded_account_ids)
        ? profilePrefs.net_worth_excluded_account_ids
        : Array.isArray(localNwPrefs.netWorthExcludedAccountIds)
        ? localNwPrefs.netWorthExcludedAccountIds
        : [];
      const netWorthExcludeLent =
        typeof profilePrefs?.net_worth_exclude_lent === 'boolean'
          ? profilePrefs.net_worth_exclude_lent
          : Boolean(localNwPrefs.netWorthExcludeLent);
      const netWorthExcludeBorrowed =
        typeof profilePrefs?.net_worth_exclude_borrowed === 'boolean'
          ? profilePrefs.net_worth_exclude_borrowed
          : Boolean(localNwPrefs.netWorthExcludeBorrowed);
      saveLocalSpendingNwPrefs(userId, {
        excludedSpendingCategories,
        excludedSpendingTxIds,
        netWorthExcludedAccountIds,
        netWorthExcludeLent,
        netWorthExcludeBorrowed,
      });

      const exIdSet = new Set(excludedSpendingTxIds);
      const transactions = hydrateTransactionsWeb((txRes.data as Transaction[]) || [], loans, userId).map((t) =>
        t.exclude_from_spending || exIdSet.has(t.id) ? { ...t, exclude_from_spending: true } : t
      );
      const budgets = (budRes.data as Budget[]) || [];
      const borrows = (borRes.data as Borrow[]) || [];
      const loanPayments = (!payRes.error && (payRes.data as LoanPayment[])) || [];
      const monthlySnapshots = (!snapRes.error && (snapRes.data as MonthlySnapshot[])) || [];
      const month = get().selectedMonth;

      let savedCats: string[] | null = null;
      if (profilePrefs?.categories && Array.isArray(profilePrefs.categories) && profilePrefs.categories.length > 0) {
        savedCats = profilePrefs.categories;
      } else {
        try {
          const raw = localStorage.getItem(getCategoriesKey(userId));
          if (raw) savedCats = JSON.parse(raw);
        } catch {
          /* ignore */
        }
      }

      let deletedCats: string[] = [];
      if (profilePrefs?.deleted_categories && Array.isArray(profilePrefs.deleted_categories)) {
        deletedCats = profilePrefs.deleted_categories;
      } else {
        try {
          const raw = localStorage.getItem(getDeletedCategoriesKey(userId));
          if (raw) deletedCats = JSON.parse(raw);
        } catch {
          /* ignore */
        }
      }

      const nextCats = mergeCategoriesClean(savedCats, transactions, budgets, deletedCats);
      localStorage.setItem(getCategoriesKey(userId), JSON.stringify(nextCats));
      localStorage.setItem(getDeletedCategoriesKey(userId), JSON.stringify(deletedCats));

      let savedIncCats: string[] | null = null;
      if (profilePrefs?.income_categories && Array.isArray(profilePrefs.income_categories) && profilePrefs.income_categories.length > 0) {
        savedIncCats = profilePrefs.income_categories;
      } else {
        try {
          const raw = localStorage.getItem(getIncomeCategoriesKey(userId));
          if (raw) savedIncCats = JSON.parse(raw);
        } catch {
          /* ignore */
        }
      }

      let deletedIncCats: string[] = [];
      if (profilePrefs?.deleted_income_categories && Array.isArray(profilePrefs.deleted_income_categories)) {
        deletedIncCats = profilePrefs.deleted_income_categories;
      } else {
        try {
          const raw = localStorage.getItem(getDeletedIncomeCategoriesKey(userId));
          if (raw) deletedIncCats = JSON.parse(raw);
        } catch {
          /* ignore */
        }
      }

      const nextIncCats = mergeIncomeCategoriesWithDefaults(savedIncCats, deletedIncCats);
      localStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(nextIncCats));
      localStorage.setItem(getDeletedIncomeCategoriesKey(userId), JSON.stringify(deletedIncCats));

      const mergedAiOverviews = { ...get().aiOverviews, ...(remoteAiOverviews || {}) };
      try {
        localStorage.setItem(getAiOverviewKey(userId), JSON.stringify(mergedAiOverviews));
      } catch {
        /* ignore */
      }

      const pendingCount = useOfflineQueueStore.getState().queue.filter((q) => q.userId === userId).length;

      set({
        accounts,
        transactions,
        budgets,
        budgetSummaries: computeBudgetSummaries(budgets, transactions, month, {
          excludedCategories: excludedSpendingCategories,
          excludedTxIds: excludedSpendingTxIds,
        }),
        borrows,
        loans,
        loanPayments,
        monthlySnapshots,
        categories: nextCats,
        incomeCategories: nextIncCats,
        excludedSpendingCategories,
        excludedSpendingTxIds,
        netWorthExcludedAccountIds,
        netWorthExcludeLent,
        netWorthExcludeBorrowed,
        aiOverviews: mergedAiOverviews,
        isInitialLoading: false,
        lastSyncedAt: new Date().toISOString(),
        syncStatus: pendingCount > 0 ? 'pending_sync' : 'synced',
      });
      persistCache(get());
    } catch (err: unknown) {
      set({ isInitialLoading: false, syncStatus: 'error' });
      if (!isNetworkError(err)) {
        set({ inlineError: getErrorMessage(err, 'Failed to load data') });
      }
    }
  },

  subscribeRealtime: (userId) => {
    if (!userId) return;
    if (realtimeUnsubscribeTimer) {
      clearTimeout(realtimeUnsubscribeTimer);
      realtimeUnsubscribeTimer = null;
    }
    const existingCh = get().activeChannel;
    if (activeRealtimeUserId === userId && existingCh) {
      return;
    }
    if (existingCh) {
      supabase.removeChannel(existingCh).catch(() => {});
    }
    activeRealtimeUserId = userId;

    const channel = supabase
      .channel(`web_realtime_${userId}_${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'accounts', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().accounts;
          const localMeta = loadLocalAccountMeta(userId);
          if (payload.eventType === 'INSERT') {
            const newAcc = payload.new as Account;
            if (current.some((a) => a.id === newAcc.id)) return;
            const tempMatch = current.find(
              (a) => a.id.startsWith('temp_acc_') && a.name === newAcc.name && a.type === newAcc.type
            );
            if (tempMatch) {
              set({
                accounts: current.map((a) =>
                  a.id === tempMatch.id
                    ? mergeAccountMetadataPreferRemote(newAcc, localMeta[newAcc.id], tempMatch)
                    : a
                ),
              });
            } else {
              set({
                accounts: [...current, mergeAccountMetadataPreferRemote(newAcc, localMeta[newAcc.id])],
              });
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Account;
            const existing = current.find((a) => a.id === updated.id);
            const merged = mergeAccountMetadataPreferRemote(updated, localMeta[updated.id], existing);
            saveLocalAccountMeta(userId, updated.id, {
              ...(merged.bank_preset !== undefined ? { bank_preset: merged.bank_preset } : {}),
              ...(merged.card_issuer !== undefined ? { card_issuer: merged.card_issuer } : {}),
              ...(merged.custom_icon !== undefined ? { custom_icon: merged.custom_icon } : {}),
              ...(merged.custom_color !== undefined ? { custom_color: merged.custom_color } : {}),
              ...(merged.billing_cycle_day !== undefined ? { billing_cycle_day: merged.billing_cycle_day } : {}),
              ...(merged.payment_due_day !== undefined ? { payment_due_day: merged.payment_due_day } : {}),
              ...(merged.current_statement_billed_due !== undefined
                ? { current_statement_billed_due: merged.current_statement_billed_due }
                : {}),
              ...(merged.current_statement_date !== undefined
                ? { current_statement_date: merged.current_statement_date }
                : {}),
            });
            set({
              accounts: current.map((a) => (a.id === updated.id ? merged : a)),
            });
          } else if (payload.eventType === 'DELETE') {
            set({ accounts: current.filter((a) => a.id !== payload.old.id) });
          }
          set({ lastSyncedAt: new Date().toISOString() });
          persistCache(get());
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'transactions', filter: `user_id=eq.${userId}` },
        (payload) => {
          const current = get().transactions;
          let next = current;
          if (payload.eventType === 'INSERT') {
            const newTx = payload.new as Transaction;
            if (!current.some((t) => t.id === newTx.id)) {
              const tempMatch = current.find(
                (t) =>
                  t.id.startsWith('temp_') &&
                  Number(t.amount) === Number(newTx.amount) &&
                  t.account_id === newTx.account_id &&
                  t.type === newTx.type &&
                  t.category === newTx.category
              );
              next = tempMatch
                ? hydrateTransactionsWeb(
                    current.map((t) =>
                      t.id === tempMatch.id
                        ? {
                            ...newTx,
                            transaction_time: newTx.transaction_time ?? tempMatch.transaction_time ?? null,
                          }
                        : t
                    ),
                    get().loans,
                    userId
                  )
                : hydrateTransactionsWeb([newTx, ...current], get().loans, userId);
            }
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as Transaction;
            next = hydrateTransactionsWeb(
              current.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)),
              get().loans,
              userId
            );
          } else if (payload.eventType === 'DELETE') {
            next = current.filter((t) => t.id !== payload.old.id);
          }
          set((state) => {
            const exIdSet = new Set(state.excludedSpendingTxIds);
            const normalizedNext = next.map((t) =>
              t.exclude_from_spending || exIdSet.has(t.id) ? { ...t, exclude_from_spending: true } : t
            );
            return {
              transactions: normalizedNext,
              budgetSummaries: computeBudgetSummaries(
                state.budgets,
                normalizedNext,
                state.selectedMonth,
                {
                  excludedCategories: state.excludedSpendingCategories,
                  excludedTxIds: state.excludedSpendingTxIds,
                }
              ),
              lastSyncedAt: new Date().toISOString(),
            };
          });
          persistCache(get());
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'budgets', filter: `user_id=eq.${userId}` },
        () => {
          get().fetchInitialData(userId).catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'loans', filter: `user_id=eq.${userId}` },
        () => {
          get().fetchInitialData(userId).catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'loan_payments', filter: `user_id=eq.${userId}` },
        () => {
          get().fetchInitialData(userId).catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ai_overviews', filter: `user_id=eq.${userId}` },
        (payload) => {
          const row = payload.new as { month?: string; content?: string; generated_at?: string } | null;
          if (payload.eventType === 'DELETE') {
            const oldMonth = (payload.old as { month?: string } | null)?.month;
            if (oldMonth) {
              set((state) => {
                const next = { ...state.aiOverviews };
                delete next[oldMonth];
                localStorage.setItem(getAiOverviewKey(userId), JSON.stringify(next));
                return { aiOverviews: next };
              });
            }
            return;
          }
          if (row?.month && row?.content) {
            const targetMonth = row.month;
            const targetContent = row.content;
            const targetGeneratedAt = row.generated_at || new Date().toISOString();
            set((state) => {
              const next = {
                ...state.aiOverviews,
                [targetMonth]: {
                  text: targetContent,
                  generatedAt: targetGeneratedAt,
                },
              };
              try {
                localStorage.setItem(getAiOverviewKey(userId), JSON.stringify(next));
              } catch {
                /* ignore */
              }
              return { aiOverviews: next, lastSyncedAt: new Date().toISOString() };
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${userId}` },
        (payload) => {
          const prefs = (payload.new as { preferences?: UserPreferences } | null)?.preferences;
          if (!prefs || typeof prefs !== 'object') return;
          useSettingsStore.getState().applySyncedPreferences(prefs);
          if (Array.isArray(prefs.deleted_categories)) {
            localStorage.setItem(getDeletedCategoriesKey(userId), JSON.stringify(prefs.deleted_categories));
          }
          if (Array.isArray(prefs.categories) && prefs.categories.length > 0) {
            let deletedCats: string[] = Array.isArray(prefs.deleted_categories) ? prefs.deleted_categories : [];
            if (!Array.isArray(prefs.deleted_categories)) {
              try {
                const raw = localStorage.getItem(getDeletedCategoriesKey(userId));
                if (raw) deletedCats = JSON.parse(raw);
              } catch {
                /* ignore */
              }
            }
            const nextCats = mergeCategoriesClean(prefs.categories, [], [], deletedCats);
            set({ categories: nextCats });
            localStorage.setItem(getCategoriesKey(userId), JSON.stringify(nextCats));
          }
          if (Array.isArray(prefs.deleted_income_categories)) {
            localStorage.setItem(getDeletedIncomeCategoriesKey(userId), JSON.stringify(prefs.deleted_income_categories));
          }
          if (Array.isArray(prefs.income_categories) && prefs.income_categories.length > 0) {
            let deletedIncCats: string[] = Array.isArray(prefs.deleted_income_categories) ? prefs.deleted_income_categories : [];
            if (!Array.isArray(prefs.deleted_income_categories)) {
              try {
                const raw = localStorage.getItem(getDeletedIncomeCategoriesKey(userId));
                if (raw) deletedIncCats = JSON.parse(raw);
              } catch {
                /* ignore */
              }
            }
            const nextIncCats = mergeIncomeCategoriesWithDefaults(prefs.income_categories, deletedIncCats);
            set({ incomeCategories: nextIncCats });
            localStorage.setItem(getIncomeCategoriesKey(userId), JSON.stringify(nextIncCats));
          }
          if (Array.isArray(prefs.account_order)) {
            const order = prefs.account_order;
            localStorage.setItem(getAccountOrderKey(userId), JSON.stringify(order));
            set((state) => ({
              accounts: sortAccountsByOrder(state.accounts, order),
            }));
          }
          if (prefs.account_meta && typeof prefs.account_meta === 'object') {
            const metaEntries = prefs.account_meta;
            for (const [accId, m] of Object.entries(metaEntries)) {
              if (m && typeof m === 'object') {
                saveLocalAccountMeta(userId, accId, m as AccountMetaMap[string]);
              }
            }
            set((state) => ({
              accounts: state.accounts.map((acc) => {
                const m = metaEntries[acc.id];
                if (!m) return acc;
                return { ...acc, ...m };
              }),
            }));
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
              saveLocalSpendingNwPrefs(userId, {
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
                budgetSummaries: computeBudgetSummaries(
                  state.budgets,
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
          persistCache(get());
        }
      )
      .subscribe();

    set({ activeChannel: channel });
  },

  unsubscribeRealtime: () => {
    if (realtimeUnsubscribeTimer) clearTimeout(realtimeUnsubscribeTimer);
    realtimeUnsubscribeTimer = setTimeout(() => {
      realtimeUnsubscribeTimer = null;
      activeRealtimeUserId = null;
      const ch = get().activeChannel;
      if (ch) {
        supabase.removeChannel(ch).catch(() => {});
      }
      set({ activeChannel: null });
    }, 150);
  },

  triggerCloudSync: async () => {
    const uid = get().currentUserId;
    if (!uid) return { success: false, error: 'Not signed in' };
    set({ syncStatus: 'syncing' });
    try {
      await useOfflineQueueStore.getState().flushQueue(uid, {
        onTempIdResolved: (entity, tempId, realRow) => {
          const realId = typeof realRow?.id === 'string' ? realRow.id : null;
          if (entity === 'account' && realId) {
            set((state) => ({
              accounts: state.accounts.map((a) =>
                a.id === tempId ? { ...a, ...(realRow as Partial<Account>) } : a
              ),
              transactions: state.transactions.map((t) =>
                t.account_id === tempId ? { ...t, account_id: realId } : t
              ),
            }));
          } else if (entity === 'transaction' && realId) {
            set((state) => ({
              transactions: sortTransactionsNewestFirst(
                state.transactions.map((t) =>
                  t.id === tempId ? { ...t, ...(realRow as Partial<Transaction>) } : t
                )
              ),
            }));
          }
        },
      });
      // Flush any locally generated AI overviews created while offline
      try {
        const rawPendingAi = localStorage.getItem(getPendingAiOverviewKey(uid));
        if (rawPendingAi) {
          const pendingMonths: string[] = JSON.parse(rawPendingAi);
          const remainingPending: string[] = [];
          for (const m of pendingMonths) {
            const entry = get().aiOverviews[m];
            if (entry?.text) {
              const ok = await upsertAiOverviewSafe(supabase, uid, m, entry.text, entry.generatedAt);
              if (!ok) remainingPending.push(m);
            }
          }
          if (remainingPending.length > 0) {
            localStorage.setItem(getPendingAiOverviewKey(uid), JSON.stringify(remainingPending));
          } else {
            localStorage.removeItem(getPendingAiOverviewKey(uid));
          }
        }
      } catch {
        /* ignore */
      }
      await get().fetchInitialData(uid);
      const remaining = useOfflineQueueStore.getState().queue.filter((q) => q.userId === uid).length;
      set({
        lastSyncedAt: new Date().toISOString(),
        syncStatus: remaining > 0 ? 'pending_sync' : 'synced',
      });
      return { success: true };
    } catch (err: unknown) {
      set({ syncStatus: 'error' });
      return { success: false, error: getErrorMessage(err, 'Sync failed') };
    }
  },

  resetForSignOut: () => {
    get().unsubscribeRealtime();
    set({
      currentUserId: null,
      accounts: [],
      transactions: [],
      borrows: [],
      loans: [],
      loanPayments: [],
      budgets: [],
      budgetSummaries: [],
      monthlySnapshots: [],
      categories: DEFAULT_STUDENT_CATEGORIES,
      incomeCategories: [...DEFAULT_INCOME_CATEGORIES_LIST],
      excludedSpendingCategories: [],
      excludedSpendingTxIds: [],
      netWorthExcludedAccountIds: [],
      netWorthExcludeLent: false,
      netWorthExcludeBorrowed: false,
      aiOverviews: {},
      isInitialLoading: false,
      inlineError: null,
      lastSyncedAt: null,
      syncStatus: 'idle',
    });
  },

  saveAiOverview: async (month, text, generatedAt) => {
    const uid = get().currentUserId;
    set((state) => {
      const next = {
        ...state.aiOverviews,
        [month]: { text, generatedAt },
      };
      if (uid) {
        try {
          localStorage.setItem(getAiOverviewKey(uid), JSON.stringify(next));
        } catch {
          /* ignore */
        }
      }
      return { aiOverviews: next };
    });
    if (uid) {
      if (!useOfflineQueueStore.getState().isOnline) {
        try {
          const raw = localStorage.getItem(getPendingAiOverviewKey(uid));
          const list: string[] = raw ? JSON.parse(raw) : [];
          if (!list.includes(month)) list.push(month);
          localStorage.setItem(getPendingAiOverviewKey(uid), JSON.stringify(list));
        } catch {
          /* ignore */
        }
        return;
      }
      const ok = await upsertAiOverviewSafe(supabase, uid, month, text, generatedAt);
      if (!ok) {
        try {
          const raw = localStorage.getItem(getPendingAiOverviewKey(uid));
          const list: string[] = raw ? JSON.parse(raw) : [];
          if (!list.includes(month)) list.push(month);
          localStorage.setItem(getPendingAiOverviewKey(uid), JSON.stringify(list));
        } catch {
          /* ignore */
        }
      }
    }
  },

  addCategory: (cat) => {
    const clean = cat.trim();
    if (!clean || isReservedTransferCategory(clean)) return;
    const uid = get().currentUserId;
    if (get().categories.some((c) => c.toLowerCase() === clean.toLowerCase())) return;
    const next = [...get().categories, clean];
    set({ categories: next });
    if (uid) {
      localStorage.setItem(getCategoriesKey(uid), JSON.stringify(next));
      try {
        const delRaw = localStorage.getItem(getDeletedCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        const filteredDel = delList.filter((d) => d.toLowerCase() !== clean.toLowerCase());
        localStorage.setItem(getDeletedCategoriesKey(uid), JSON.stringify(filteredDel));
        patchProfilePreferencesSafe(supabase, uid, { categories: next, deleted_categories: filteredDel }).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  },

  updateCategory: async (oldCategory, newCategory) => {
    const trimmed = newCategory.trim();
    if (!trimmed || trimmed.toLowerCase() === oldCategory.toLowerCase()) return { success: true };
    if (isReservedTransferCategory(trimmed)) {
      return { success: false, error: `${trimmed} is a reserved transfer category` };
    }
    const uid = get().currentUserId;
    const nextCats = get().categories.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );
    // Only update transactions & budgets in unlocked/current/future months (NEVER alter old/locked months!)
    const txsToUpdate: Transaction[] = [];
    const nextTx = get().transactions.map((tx) => {
      if (tx.type === 'expense' && tx.category && tx.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const txMonth = (tx.date || '').slice(0, 7);
        if (!get().isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: trimmed };
        }
      }
      return tx;
    });
    const budgetsToUpdate: Budget[] = [];
    const nextBudgets = get().budgets.map((b) => {
      if (b.category && b.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        if (!get().isMonthLocked(b.month || '')) {
          budgetsToUpdate.push(b);
          return { ...b, category: trimmed };
        }
      }
      return b;
    });
    const nextExcludedCats = get().excludedSpendingCategories.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );
    set((state) => ({
      categories: nextCats,
      excludedSpendingCategories: nextExcludedCats,
      transactions: nextTx,
      budgets: nextBudgets,
      budgetSummaries: computeBudgetSummaries(nextBudgets, nextTx, state.selectedMonth, {
        excludedCategories: nextExcludedCats,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
    }));
    persistCache(get());
    if (uid) {
      localStorage.setItem(getCategoriesKey(uid), JSON.stringify(nextCats));
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: nextExcludedCats,
        excludedSpendingTxIds: get().excludedSpendingTxIds,
        netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      try {
        const delRaw = localStorage.getItem(getDeletedCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        const filteredDel = delList.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
        localStorage.setItem(getDeletedCategoriesKey(uid), JSON.stringify(filteredDel));
        patchProfilePreferencesSafe(supabase, uid, {
          categories: nextCats,
          deleted_categories: filteredDel,
          excluded_spending_categories: nextExcludedCats,
        }).catch(() => {});
      } catch {
        patchProfilePreferencesSafe(supabase, uid, {
          categories: nextCats,
          excluded_spending_categories: nextExcludedCats,
        }).catch(() => {});
      }
      useMerchantRulesStore.getState().updateRuleCategory(oldCategory, trimmed).catch(() => {});
      try {
        if (txsToUpdate.length > 0) {
          await supabase.from('transactions').update({ category: trimmed }).in('id', txsToUpdate.map((t) => t.id));
        }
        if (budgetsToUpdate.length > 0) {
          await supabase.from('budgets').update({ category: trimmed }).in('id', budgetsToUpdate.map((b) => b.id));
        }
      } catch {
        /* ignore */
      }
    }
    return { success: true };
  },

  removeCategory: async (cat) => {
    const clean = cat.trim();
    if (!clean || clean.toLowerCase() === 'other' || clean.toLowerCase() === 'others') {
      return { success: false, error: 'Fallback category cannot be deleted' };
    }
    const uid = get().currentUserId;
    const fallbackCat =
      get().categories.find((c) => c.toLowerCase() === 'others' || c.toLowerCase() === 'other') || 'Other';

    const nextCats = get().categories.filter((c) => c.toLowerCase() !== clean.toLowerCase());
    if (!nextCats.some((c) => c.toLowerCase() === fallbackCat.toLowerCase())) {
      nextCats.push(fallbackCat);
    }

    // Only reassign transactions & budgets in unlocked/current/future months (NEVER reflect changes onto old/locked months!)
    const txsToUpdate: Transaction[] = [];
    const nextTx = get().transactions.map((tx) => {
      if (tx.type === 'expense' && tx.category && tx.category.trim().toLowerCase() === clean.toLowerCase()) {
        const txMonth = (tx.date || '').slice(0, 7);
        if (!get().isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: fallbackCat };
        }
      }
      return tx;
    });

    const budgetsToDelete: Budget[] = [];
    const nextBudgets = get().budgets.filter((b) => {
      if (b.category && b.category.trim().toLowerCase() === clean.toLowerCase()) {
        if (!get().isMonthLocked(b.month || '')) {
          budgetsToDelete.push(b);
          return false;
        }
      }
      return true;
    });

    const nextExcludedCats = get().excludedSpendingCategories.filter(
      (c) => c.toLowerCase() !== clean.toLowerCase()
    );
    set((state) => ({
      categories: nextCats,
      excludedSpendingCategories: nextExcludedCats,
      transactions: nextTx,
      budgets: nextBudgets,
      budgetSummaries: computeBudgetSummaries(nextBudgets, nextTx, state.selectedMonth, {
        excludedCategories: nextExcludedCats,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
    }));
    persistCache(get());

    if (uid) {
      localStorage.setItem(getCategoriesKey(uid), JSON.stringify(nextCats));
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: nextExcludedCats,
        excludedSpendingTxIds: get().excludedSpendingTxIds,
        netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      useMerchantRulesStore.getState().updateRuleCategory(clean, fallbackCat).catch(() => {});
      try {
        const delRaw = localStorage.getItem(getDeletedCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        if (!delList.some((d) => d.toLowerCase() === clean.toLowerCase())) {
          delList.push(clean.toLowerCase());
        }
        localStorage.setItem(getDeletedCategoriesKey(uid), JSON.stringify(delList));
        patchProfilePreferencesSafe(supabase, uid, {
          categories: nextCats,
          deleted_categories: delList,
          excluded_spending_categories: nextExcludedCats,
        }).catch(() => {});
        if (txsToUpdate.length > 0) {
          await supabase.from('transactions').update({ category: fallbackCat }).in('id', txsToUpdate.map((t) => t.id));
        }
        if (budgetsToDelete.length > 0) {
          await supabase.from('budgets').delete().in('id', budgetsToDelete.map((b) => b.id));
        }
      } catch {
        /* ignore */
      }
    }
    return { success: true };
  },

  reorderCategories: (categories) => {
    set({ categories });
    const uid = get().currentUserId;
    if (uid) {
      localStorage.setItem(getCategoriesKey(uid), JSON.stringify(categories));
      patchProfilePreferencesSafe(supabase, uid, { categories }).catch(() => {});
    }
  },

  resetCategoriesToDefault: () => {
    const defaults = [...DEFAULT_STUDENT_CATEGORIES];
    const defSet = new Set(defaults.map((d) => d.toLowerCase()));
    const nextExcludedCats = get().excludedSpendingCategories.filter((c) =>
      defSet.has(c.trim().toLowerCase())
    );
    set((state) => ({
      categories: defaults,
      excludedSpendingCategories: nextExcludedCats,
      budgetSummaries: computeBudgetSummaries(state.budgets, state.transactions, state.selectedMonth, {
        excludedCategories: nextExcludedCats,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
    }));
    const uid = get().currentUserId;
    if (uid) {
      localStorage.removeItem(getCategoriesKey(uid));
      localStorage.removeItem(getDeletedCategoriesKey(uid));
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: nextExcludedCats,
        excludedSpendingTxIds: get().excludedSpendingTxIds,
        netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      patchProfilePreferencesSafe(supabase, uid, {
        categories: defaults,
        deleted_categories: [],
        excluded_spending_categories: nextExcludedCats,
      }).catch(() => {});
    }
  },

  toggleCategorySpendingVisibility: (category) => {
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
      budgetSummaries: computeBudgetSummaries(state.budgets, state.transactions, state.selectedMonth, {
        excludedCategories: nextExcluded,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
    });

    const uid = state.currentUserId;
    if (uid) {
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: nextExcluded,
        excludedSpendingTxIds: state.excludedSpendingTxIds,
        netWorthExcludedAccountIds: state.netWorthExcludedAccountIds,
        netWorthExcludeLent: state.netWorthExcludeLent,
        netWorthExcludeBorrowed: state.netWorthExcludeBorrowed,
      });
      patchProfilePreferencesSafe(supabase, uid, {
        excluded_spending_categories: nextExcluded,
      }).catch(() => {});
    }
  },

  setCategoryExcludedFromSpending: (category, excluded) => {
    const clean = category.trim();
    if (!clean || isReservedTransferCategory(clean)) return;
    const currentlyExcluded = get().excludedSpendingCategories.some(
      (c) => c.trim().toLowerCase() === clean.toLowerCase()
    );
    if (currentlyExcluded === excluded) return;
    get().toggleCategorySpendingVisibility(clean);
  },

  setAccountIncludedInNetWorth: (accountId, included) => {
    const state = get();
    const hasId = state.netWorthExcludedAccountIds.includes(accountId);
    let nextExcluded = state.netWorthExcludedAccountIds;
    if (included && hasId) {
      nextExcluded = state.netWorthExcludedAccountIds.filter((id) => id !== accountId);
    } else if (!included && !hasId) {
      nextExcluded = [...state.netWorthExcludedAccountIds, accountId];
    } else {
      return;
    }
    set({ netWorthExcludedAccountIds: nextExcluded });
    const uid = state.currentUserId;
    if (uid) {
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: state.excludedSpendingCategories,
        excludedSpendingTxIds: state.excludedSpendingTxIds,
        netWorthExcludedAccountIds: nextExcluded,
        netWorthExcludeLent: state.netWorthExcludeLent,
        netWorthExcludeBorrowed: state.netWorthExcludeBorrowed,
      });
      patchProfilePreferencesSafe(supabase, uid, {
        net_worth_excluded_account_ids: nextExcluded,
      }).catch(() => {});
    }
  },

  setNetWorthFilter: (patch) => {
    const state = get();
    const nextExcludedAccounts =
      patch.excludedAccountIds !== undefined
        ? patch.excludedAccountIds
        : state.netWorthExcludedAccountIds;
    const nextExcludeLent =
      patch.excludeLent !== undefined ? patch.excludeLent : state.netWorthExcludeLent;
    const nextExcludeBorrowed =
      patch.excludeBorrowed !== undefined ? patch.excludeBorrowed : state.netWorthExcludeBorrowed;

    set({
      netWorthExcludedAccountIds: nextExcludedAccounts,
      netWorthExcludeLent: nextExcludeLent,
      netWorthExcludeBorrowed: nextExcludeBorrowed,
    });
    const uid = state.currentUserId;
    if (uid) {
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: state.excludedSpendingCategories,
        excludedSpendingTxIds: state.excludedSpendingTxIds,
        netWorthExcludedAccountIds: nextExcludedAccounts,
        netWorthExcludeLent: nextExcludeLent,
        netWorthExcludeBorrowed: nextExcludeBorrowed,
      });
      patchProfilePreferencesSafe(supabase, uid, {
        net_worth_excluded_account_ids: nextExcludedAccounts,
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

  addIncomeCategory: (cat) => {
    const clean = cat.trim();
    if (!clean || isReservedTransferCategory(clean)) return;
    const uid = get().currentUserId;
    if (get().incomeCategories.some((c) => c.toLowerCase() === clean.toLowerCase())) return;
    const next = [...get().incomeCategories, clean];
    set({ incomeCategories: next });
    if (uid) {
      localStorage.setItem(getIncomeCategoriesKey(uid), JSON.stringify(next));
      try {
        const delRaw = localStorage.getItem(getDeletedIncomeCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        const filteredDel = delList.filter((d) => d.toLowerCase() !== clean.toLowerCase());
        localStorage.setItem(getDeletedIncomeCategoriesKey(uid), JSON.stringify(filteredDel));
        patchProfilePreferencesSafe(supabase, uid, {
          income_categories: next,
          deleted_income_categories: filteredDel,
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    }
  },

  updateIncomeCategory: async (oldCategory, newCategory) => {
    const trimmed = newCategory.trim();
    if (!trimmed || trimmed.toLowerCase() === oldCategory.toLowerCase()) return { success: true };
    if (isReservedTransferCategory(trimmed)) {
      return { success: false, error: `${trimmed} is a reserved transfer category` };
    }
    const uid = get().currentUserId;
    const nextCats = get().incomeCategories.map((c) =>
      c.toLowerCase() === oldCategory.toLowerCase() ? trimmed : c
    );
    const txsToUpdate: Transaction[] = [];
    const nextTx = get().transactions.map((tx) => {
      if (tx.type === 'income' && tx.category && tx.category.trim().toLowerCase() === oldCategory.toLowerCase()) {
        const txMonth = (tx.date || '').slice(0, 7);
        if (!get().isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: trimmed };
        }
      }
      return tx;
    });
    set({ incomeCategories: nextCats, transactions: nextTx });
    persistCache(get());
    if (uid) {
      localStorage.setItem(getIncomeCategoriesKey(uid), JSON.stringify(nextCats));
      try {
        const delRaw = localStorage.getItem(getDeletedIncomeCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        const filteredDel = delList.filter((c) => c.toLowerCase() !== trimmed.toLowerCase());
        localStorage.setItem(getDeletedIncomeCategoriesKey(uid), JSON.stringify(filteredDel));
        patchProfilePreferencesSafe(supabase, uid, {
          income_categories: nextCats,
          deleted_income_categories: filteredDel,
        }).catch(() => {});
      } catch {
        patchProfilePreferencesSafe(supabase, uid, { income_categories: nextCats }).catch(() => {});
      }
      try {
        if (txsToUpdate.length > 0) {
          await supabase.from('transactions').update({ category: trimmed }).in('id', txsToUpdate.map((t) => t.id));
        }
      } catch {
        /* ignore */
      }
    }
    return { success: true };
  },

  removeIncomeCategory: async (cat) => {
    const clean = cat.trim();
    if (!clean || clean.toLowerCase() === 'other' || clean.toLowerCase() === 'others') {
      return { success: false, error: 'Fallback category cannot be deleted' };
    }
    const uid = get().currentUserId;
    const fallbackCat =
      get().incomeCategories.find((c) => c.toLowerCase() === 'others' || c.toLowerCase() === 'other') || 'Other';
    const nextCats = get().incomeCategories.filter((c) => c.toLowerCase() !== clean.toLowerCase());
    if (!nextCats.some((c) => c.toLowerCase() === fallbackCat.toLowerCase())) {
      nextCats.push(fallbackCat);
    }
    const txsToUpdate: Transaction[] = [];
    const nextTx = get().transactions.map((tx) => {
      if (tx.type === 'income' && tx.category && tx.category.trim().toLowerCase() === clean.toLowerCase()) {
        const txMonth = (tx.date || '').slice(0, 7);
        if (!get().isMonthLocked(txMonth)) {
          txsToUpdate.push(tx);
          return { ...tx, category: fallbackCat };
        }
      }
      return tx;
    });
    set({ incomeCategories: nextCats, transactions: nextTx });
    persistCache(get());
    if (uid) {
      localStorage.setItem(getIncomeCategoriesKey(uid), JSON.stringify(nextCats));
      try {
        const delRaw = localStorage.getItem(getDeletedIncomeCategoriesKey(uid));
        const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
        if (!delList.some((d) => d.toLowerCase() === clean.toLowerCase())) {
          delList.push(clean.toLowerCase());
        }
        localStorage.setItem(getDeletedIncomeCategoriesKey(uid), JSON.stringify(delList));
        patchProfilePreferencesSafe(supabase, uid, {
          income_categories: nextCats,
          deleted_income_categories: delList,
        }).catch(() => {});
        if (txsToUpdate.length > 0) {
          await supabase.from('transactions').update({ category: fallbackCat }).in('id', txsToUpdate.map((t) => t.id));
        }
      } catch {
        /* ignore */
      }
    }
    return { success: true };
  },

  reorderIncomeCategories: (incomeCategories) => {
    set({ incomeCategories });
    const uid = get().currentUserId;
    if (uid) {
      localStorage.setItem(getIncomeCategoriesKey(uid), JSON.stringify(incomeCategories));
      patchProfilePreferencesSafe(supabase, uid, { income_categories: incomeCategories }).catch(() => {});
    }
  },

  resetIncomeCategoriesToDefault: () => {
    const defaults = [...DEFAULT_INCOME_CATEGORIES_LIST];
    set({ incomeCategories: defaults });
    const uid = get().currentUserId;
    if (uid) {
      localStorage.removeItem(getIncomeCategoriesKey(uid));
      localStorage.removeItem(getDeletedIncomeCategoriesKey(uid));
      patchProfilePreferencesSafe(supabase, uid, {
        income_categories: defaults,
        deleted_income_categories: [],
      }).catch(() => {});
    }
  },

  addTransactionOptimistic: async (txData) => {
    const txMonth = (txData.date || '').slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Transactions cannot be added to past closed months.`
          : `Month ${txMonth} is locked. Unlock it first before logging transactions.`,
      };
    }

    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const isPaidByFriend = txData.type === 'expense' && txData.paid_by_friend === true;
    const cleanFriendName = isPaidByFriend ? (txData.friend_name || 'Friend').trim() || 'Friend' : null;
    const finalNote = isPaidByFriend && cleanFriendName
      ? formatPaidByFriendNote(cleanFriendName, txData.note)
      : txData.note ?? null;

    const optimisticTx: Transaction = {
      ...txData,
      account_id: isPaidByFriend ? null : txData.account_id,
      note: finalNote,
      paid_by_friend: isPaidByFriend || undefined,
      friend_name: cleanFriendName,
      id: tempId,
      created_at: new Date().toISOString(),
    };
    if (txData.transaction_time && txData.user_id) {
      saveTxTimeMeta(txData.user_id, tempId, txData.transaction_time);
    }

    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];

    const updatedAccounts = prevAccounts.map((acc) => {
      if (acc.id !== txData.account_id) return acc;
      const delta =
        txData.type === 'income' || txData.type === 'borrow_taken'
          ? Number(txData.amount)
          : txData.type === 'expense' || txData.type === 'borrow_given'
          ? -Number(txData.amount)
          : 0;
      return { ...acc, current_balance: Number(acc.current_balance) + delta };
    });

    const nextTransactions = sortTransactionsNewestFirst([optimisticTx, ...prevTransactions]);
    set((state) => ({
      transactions: nextTransactions,
      accounts: updatedAccounts,
      budgetSummaries: computeBudgetSummaries(state.budgets, nextTransactions, state.selectedMonth, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
      inlineError: null,
    }));
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline) {
      useOfflineQueueStore.getState().enqueue({
        userId: txData.user_id,
        entity: 'transaction',
        action: 'create',
        tempId,
        payload: {
          ...txData,
          account_id: isPaidByFriend ? null : txData.account_id,
          note: finalNote,
          ...(isPaidByFriend ? { paid_by_friend: true, friend_name: cleanFriendName } : {}),
        },
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const { data, error } = await insertTransactionSafe(supabase, {
        user_id: txData.user_id,
        account_id: isPaidByFriend ? null : txData.account_id ?? null,
        type: txData.type,
        amount: txData.amount,
        category: txData.category,
        note: finalNote,
        date: txData.date,
        source: txData.source || 'manual',
        transaction_time: txData.transaction_time ?? null,
        paid_by_friend: isPaidByFriend || undefined,
        friend_name: cleanFriendName,
        exclude_from_spending: txData.exclude_from_spending === true,
      });
      if (error) throw error;

      const rawRealTx = data as Transaction;
      const resolvedTime = rawRealTx.transaction_time ?? txData.transaction_time ?? null;
      if (resolvedTime) {
        saveTxTimeMeta(txData.user_id, rawRealTx.id, resolvedTime);
      }
      const isManuallyExcluded =
        Boolean(rawRealTx.exclude_from_spending) || txData.exclude_from_spending === true;
      if (isManuallyExcluded && txData.user_id) {
        const curIds = get().excludedSpendingTxIds;
        if (!curIds.includes(rawRealTx.id)) {
          const nextIds = [...curIds, rawRealTx.id];
          set({ excludedSpendingTxIds: nextIds });
          saveLocalSpendingNwPrefs(txData.user_id, {
            excludedSpendingCategories: get().excludedSpendingCategories,
            excludedSpendingTxIds: nextIds,
            netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
            netWorthExcludeLent: get().netWorthExcludeLent,
            netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
          });
          patchProfilePreferencesSafe(supabase, txData.user_id, {
            excluded_spending_tx_ids: nextIds,
          }).catch(() => {});
        }
      }

      if (isPaidByFriend && cleanFriendName && rawRealTx.id && !isSchemaCapabilityMissing(supabase, 'loans')) {
        await supabase
          .from('loans')
          .insert({
            user_id: txData.user_id,
            person_name: cleanFriendName,
            type: 'borrowed',
            principal: Number(txData.amount),
            date: txData.date,
            due_date: null,
            linked_transaction_id: rawRealTx.id,
          })
          .then(({ error: loanErr }) => {
            if (loanErr && isSchemaColumnOrTableMissingError(loanErr)) {
              markSchemaCapabilityMissing(supabase, 'loans');
            }
          }, () => {});
      }

      const realTx: Transaction = {
        ...rawRealTx,
        transaction_time: resolvedTime,
        ...(isPaidByFriend ? { paid_by_friend: true, friend_name: cleanFriendName } : {}),
        ...(isManuallyExcluded ? { exclude_from_spending: true } : {}),
      };
      set((state) => {
        const exists = state.transactions.some((t) => t.id === realTx.id);
        const mapped = exists
          ? state.transactions.filter((t) => t.id !== tempId)
          : state.transactions.map((t) => (t.id === tempId ? realTx : t));
        return {
          transactions: hydrateTransactionsWeb(mapped, state.loans, txData.user_id),
          syncStatus: 'synced',
          lastSyncedAt: new Date().toISOString(),
        };
      });
      persistCache(get());
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: txData.user_id,
          entity: 'transaction',
          action: 'create',
          tempId,
          payload: {
            ...txData,
            account_id: isPaidByFriend ? null : txData.account_id,
            note: finalNote,
            ...(isPaidByFriend ? { paid_by_friend: true, friend_name: cleanFriendName } : {}),
          },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to save transaction');
      set({
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: errMsg,
      });
      persistCache(get());
      return { success: false, error: errMsg };
    }
  },

  updateTransactionOptimistic: async (transactionId, updates) => {
    const prevTransactions = [...get().transactions];
    const oldTx = prevTransactions.find((t) => t.id === transactionId);
    if (!oldTx) return { success: false, error: 'Transaction not found' };

    const oldMonth = (oldTx.date || '').slice(0, 7);
    const newMonth = (updates.date || oldTx.date || '').slice(0, 7);
    for (const m of [oldMonth, newMonth]) {
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Month ${m} is permanently closed. Historical transactions cannot be edited.`
            : `Month ${m} is locked. Unlock it before editing transactions in this period.`,
        };
      }
    }

    const newTx: Transaction = { ...oldTx, ...updates };
    const nextTransactions = sortTransactionsNewestFirst(
      prevTransactions.map((t) => (t.id === transactionId ? newTx : t))
    );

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

    set((state) => ({
      transactions: nextTransactions,
      excludedSpendingTxIds: nextExcludedTxIds,
      budgetSummaries: computeBudgetSummaries(state.budgets, nextTransactions, state.selectedMonth, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: nextExcludedTxIds,
      }),
      inlineError: null,
    }));
    persistCache(get());
    if ('exclude_from_spending' in updates && oldTx.user_id) {
      saveLocalSpendingNwPrefs(oldTx.user_id, {
        excludedSpendingCategories: curState.excludedSpendingCategories,
        excludedSpendingTxIds: nextExcludedTxIds,
        netWorthExcludedAccountIds: curState.netWorthExcludedAccountIds,
        netWorthExcludeLent: curState.netWorthExcludeLent,
        netWorthExcludeBorrowed: curState.netWorthExcludeBorrowed,
      });
      if (!transactionId.startsWith('temp_')) {
        patchProfilePreferencesSafe(supabase, oldTx.user_id, {
          excluded_spending_tx_ids: nextExcludedTxIds,
        }).catch(() => {});
      }
    }

    const dbUpdates: Partial<Transaction> = {};
    if ('account_id' in updates) dbUpdates.account_id = updates.account_id;
    if ('type' in updates) dbUpdates.type = updates.type;
    if ('amount' in updates) dbUpdates.amount = updates.amount;
    if ('category' in updates) dbUpdates.category = updates.category;
    if ('note' in updates) dbUpdates.note = updates.note;
    if ('date' in updates) dbUpdates.date = updates.date;
    if ('source' in updates) dbUpdates.source = updates.source;
    if ('transaction_time' in updates) dbUpdates.transaction_time = updates.transaction_time;
    if ('exclude_from_spending' in updates) dbUpdates.exclude_from_spending = updates.exclude_from_spending;

    if (!useOfflineQueueStore.getState().isOnline || transactionId.startsWith('temp_')) {
      useOfflineQueueStore.getState().enqueue({
        userId: oldTx.user_id,
        entity: 'transaction',
        action: 'update',
        targetId: transactionId,
        payload: dbUpdates as Record<string, unknown>,
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const { error } = await updateTransactionSafe(supabase, transactionId, dbUpdates);
      if (error) throw error;
      if (updates.transaction_time && oldTx.user_id) {
        saveTxTimeMeta(oldTx.user_id, transactionId, updates.transaction_time);
      }
      await get().fetchInitialData(oldTx.user_id);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: oldTx.user_id,
          entity: 'transaction',
          action: 'update',
          targetId: transactionId,
          payload: dbUpdates as Record<string, unknown>,
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Update failed');
      set({ transactions: prevTransactions, inlineError: errMsg });
      persistCache(get());
      return { success: false, error: errMsg };
    }
  },

  deleteTransactionOptimistic: async (transactionId) => {
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];
    const targetTx = prevTransactions.find((t) => t.id === transactionId);
    if (!targetTx) return { success: false, error: 'Transaction not found' };

    const pairedSibling = findPairedInternalTransfer(targetTx, prevTransactions, prevAccounts);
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
          ? `Month ${txMonth} is permanently closed. Historical transactions cannot be deleted.`
          : `Month ${txMonth} is locked. Unlock it before deleting transactions.`,
      };
    }

    const updatedAccounts = prevAccounts.map((acc) => {
      if (acc.id !== targetTx.account_id) return acc;
      const delta =
        targetTx.type === 'income' || targetTx.type === 'borrow_taken'
          ? -Number(targetTx.amount)
          : targetTx.type === 'expense' || targetTx.type === 'borrow_given'
          ? Number(targetTx.amount)
          : 0;
      return { ...acc, current_balance: Number(acc.current_balance) + delta };
    });

    const nextTransactions = prevTransactions.filter((t) => t.id !== transactionId);
    const prevExcludedTxIds = get().excludedSpendingTxIds;
    const nextExcludedTxIds = prevExcludedTxIds.filter((id) => id !== transactionId);
    set((state) => ({
      transactions: nextTransactions,
      accounts: updatedAccounts,
      excludedSpendingTxIds: nextExcludedTxIds,
      budgetSummaries: computeBudgetSummaries(state.budgets, nextTransactions, state.selectedMonth, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: nextExcludedTxIds,
      }),
      inlineError: null,
    }));
    persistCache(get());
    if (nextExcludedTxIds.length !== prevExcludedTxIds.length && targetTx.user_id) {
      saveLocalSpendingNwPrefs(targetTx.user_id, {
        excludedSpendingCategories: get().excludedSpendingCategories,
        excludedSpendingTxIds: nextExcludedTxIds,
        netWorthExcludedAccountIds: get().netWorthExcludedAccountIds,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      if (!transactionId.startsWith('temp_')) {
        patchProfilePreferencesSafe(supabase, targetTx.user_id, {
          excluded_spending_tx_ids: nextExcludedTxIds,
        }).catch(() => {});
      }
    }

    if (!useOfflineQueueStore.getState().isOnline || transactionId.startsWith('temp_')) {
      useOfflineQueueStore.getState().enqueue({
        userId: targetTx.user_id,
        entity: 'transaction',
        action: 'delete',
        targetId: transactionId,
        payload: {},
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const { error } = await supabase.from('transactions').delete().eq('id', transactionId);
      if (error) throw error;
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: targetTx.user_id,
          entity: 'transaction',
          action: 'delete',
          targetId: transactionId,
          payload: {},
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Delete failed');
      set({
        transactions: prevTransactions,
        accounts: prevAccounts,
        inlineError: errMsg,
      });
      persistCache(get());
      return { success: false, error: errMsg };
    }
  },

  createAccountOptimistic: async (accData) => {
    const tempId = `temp_acc_${Date.now()}`;
    const createBilledDue = accData.current_statement_billed_due;
    const createStatementDate =
      createBilledDue != null && accData.billing_cycle_day
        ? getCreditCardCycleDates(Number(accData.billing_cycle_day), accData.payment_due_day).statementDateStr
        : null;

    const optimisticAcc: Account = {
      ...accData,
      current_statement_date: createStatementDate ?? accData.current_statement_date ?? null,
      id: tempId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const meta = {
      bank_preset: accData.bank_preset ?? null,
      card_issuer: accData.card_issuer ?? null,
      custom_icon: accData.custom_icon ?? null,
      custom_color: accData.custom_color ?? null,
      billing_cycle_day: accData.billing_cycle_day ?? null,
      payment_due_day: accData.payment_due_day ?? null,
      current_statement_billed_due: createBilledDue ?? null,
      current_statement_date: createStatementDate ?? null,
    };

    saveLocalAccountMeta(accData.user_id, tempId, meta);
    const prevAccounts = [...get().accounts];
    set({ accounts: [...prevAccounts, optimisticAcc], inlineError: null });
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline) {
      useOfflineQueueStore.getState().enqueue({
        userId: accData.user_id,
        entity: 'account',
        action: 'create',
        tempId,
        payload: { ...accData, ...meta },
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true, account: optimisticAcc };
    }

    try {
      const { data, error } = await insertAccountSafe(supabase, {
        user_id: accData.user_id,
        name: accData.name,
        type: accData.type,
        current_balance: accData.current_balance,
        credit_limit: accData.credit_limit ?? null,
        billing_cycle_day: accData.billing_cycle_day ?? null,
        payment_due_day: accData.payment_due_day ?? null,
        current_statement_billed_due: createBilledDue ?? null,
        current_statement_date: createStatementDate ?? null,
        bank_preset: accData.bank_preset ?? null,
        card_issuer: accData.card_issuer ?? null,
        custom_icon: accData.custom_icon ?? null,
        custom_color: accData.custom_color ?? null,
      });
      if (error) throw error;

      const realAcc: Account = { ...optimisticAcc, ...(data as Account) };
      saveLocalAccountMeta(accData.user_id, realAcc.id, meta);
      patchProfilePreferencesSafe(supabase, accData.user_id, {
        account_meta: { [realAcc.id]: meta },
      }).catch(() => {});

      set((state) => ({
        accounts: state.accounts.map((a) => (a.id === tempId ? realAcc : a)),
        lastSyncedAt: new Date().toISOString(),
      }));
      persistCache(get());
      return { success: true, account: realAcc };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: accData.user_id,
          entity: 'account',
          action: 'create',
          tempId,
          payload: { ...accData, ...meta },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true, account: optimisticAcc };
      }
      const errMsg = getErrorMessage(err, 'Failed to create account');
      set({ accounts: prevAccounts, inlineError: errMsg });
      persistCache(get());
      return { success: false, error: errMsg };
    }
  },

  updateAccountOptimistic: async (accountId, updates) => {
    const prevAccounts = [...get().accounts];
    const target = prevAccounts.find((a) => a.id === accountId);
    const enrichedUpdates: Partial<Account> = { ...updates };

    if ('current_statement_billed_due' in updates) {
      if (updates.current_statement_billed_due != null) {
        const effBDay = updates.billing_cycle_day ?? target?.billing_cycle_day;
        const effPDay = updates.payment_due_day ?? target?.payment_due_day;
        enrichedUpdates.current_statement_date = effBDay
          ? getCreditCardCycleDates(Number(effBDay), effPDay).statementDateStr
          : null;
      } else {
        enrichedUpdates.current_statement_date = null;
      }
    }

    const uid = target?.user_id || get().currentUserId;
    const metaUpdates: AccountMetaMap[string] = {};
    if ('bank_preset' in enrichedUpdates) metaUpdates.bank_preset = enrichedUpdates.bank_preset;
    if ('card_issuer' in enrichedUpdates) metaUpdates.card_issuer = enrichedUpdates.card_issuer;
    if ('custom_icon' in enrichedUpdates) metaUpdates.custom_icon = enrichedUpdates.custom_icon;
    if ('custom_color' in enrichedUpdates) metaUpdates.custom_color = enrichedUpdates.custom_color;
    if ('billing_cycle_day' in enrichedUpdates) metaUpdates.billing_cycle_day = enrichedUpdates.billing_cycle_day;
    if ('payment_due_day' in enrichedUpdates) metaUpdates.payment_due_day = enrichedUpdates.payment_due_day;
    if ('current_statement_billed_due' in enrichedUpdates) {
      metaUpdates.current_statement_billed_due = enrichedUpdates.current_statement_billed_due;
    }
    if ('current_statement_date' in enrichedUpdates) {
      metaUpdates.current_statement_date = enrichedUpdates.current_statement_date;
    }
    if (uid && Object.keys(metaUpdates).length > 0) {
      saveLocalAccountMeta(uid, accountId, metaUpdates);
    }

    set({
      accounts: prevAccounts.map((a) => (a.id === accountId ? { ...a, ...enrichedUpdates } : a)),
      inlineError: null,
    });
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline || accountId.startsWith('temp_acc_')) {
      if (uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'update',
          targetId: accountId,
          payload: { ...enrichedUpdates },
        });
        set({ syncStatus: 'pending_sync' });
      }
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
      set({ lastSyncedAt: new Date().toISOString() });
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err) && uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'update',
          targetId: accountId,
          payload: { ...enrichedUpdates },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to update account');
      set({ accounts: prevAccounts, inlineError: errMsg });
      return { success: false, error: errMsg };
    }
  },

  deleteAccountOptimistic: async (accountId) => {
    const prevAccounts = [...get().accounts];
    const target = prevAccounts.find((a) => a.id === accountId);
    const prevExcludedAccs = get().netWorthExcludedAccountIds;
    const nextExcludedAccs = prevExcludedAccs.filter((id) => id !== accountId);
    set({
      accounts: prevAccounts.filter((a) => a.id !== accountId),
      netWorthExcludedAccountIds: nextExcludedAccs,
      inlineError: null,
    });
    persistCache(get());
    const uid = target?.user_id || get().currentUserId;
    if (uid && nextExcludedAccs.length !== prevExcludedAccs.length) {
      saveLocalSpendingNwPrefs(uid, {
        excludedSpendingCategories: get().excludedSpendingCategories,
        excludedSpendingTxIds: get().excludedSpendingTxIds,
        netWorthExcludedAccountIds: nextExcludedAccs,
        netWorthExcludeLent: get().netWorthExcludeLent,
        netWorthExcludeBorrowed: get().netWorthExcludeBorrowed,
      });
      patchProfilePreferencesSafe(supabase, uid, {
        net_worth_excluded_account_ids: nextExcludedAccs,
      }).catch(() => {});
    }
    if (!useOfflineQueueStore.getState().isOnline || accountId.startsWith('temp_acc_')) {
      if (uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'delete',
          targetId: accountId,
          payload: {},
        });
        set({ syncStatus: 'pending_sync' });
      }
      return { success: true };
    }

    try {
      const { error } = await supabase.from('accounts').delete().eq('id', accountId);
      if (error) throw error;
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err) && uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'account',
          action: 'delete',
          targetId: accountId,
          payload: {},
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to delete account');
      set({ accounts: prevAccounts, inlineError: errMsg });
      return { success: false, error: errMsg };
    }
  },

  reorderAccounts: (newAccounts) => {
    const ordered = newAccounts.map((acc, idx) => ({ ...acc, display_order: idx }));
    set({ accounts: ordered });
    const uid = get().currentUserId;
    const orderIds = ordered.map((a) => a.id);
    if (uid) {
      localStorage.setItem(getAccountOrderKey(uid), JSON.stringify(orderIds));
      patchProfilePreferencesSafe(supabase, uid, { account_order: orderIds }).catch(() => {});
      if (useOfflineQueueStore.getState().isOnline) {
        Promise.all(
          ordered
            .filter((a) => !a.id.startsWith('temp_acc_'))
            .map((a, idx) => updateAccountSafe(supabase, a.id, { display_order: idx }))
        ).catch(() => {});
      }
    }
    persistCache(get());
  },

  payCreditCardBill: async (creditCardId, fromAccountId, amount, userId, date, note) => {
    const txDate = date || formatLocalDate(new Date());
    const paymentAmount = Number(amount);
    if (isNaN(paymentAmount) || paymentAmount <= 0) {
      return { success: false, error: 'Invalid payment amount' };
    }
    const prevAccounts = [...get().accounts];
    const prevTransactions = [...get().transactions];
    const card = prevAccounts.find((a) => a.id === creditCardId);
    const src = prevAccounts.find((a) => a.id === fromAccountId);
    if (!card || !src) return { success: false, error: 'Account not found' };

    const cardBDay = card.billing_cycle_day;
    const cardPDay = card.payment_due_day;
    const currentCycleDate = cardBDay
      ? getCreditCardCycleDates(Number(cardBDay), cardPDay).statementDateStr
      : null;
    const hasActiveManualSnap =
      card.current_statement_billed_due != null &&
      currentCycleDate != null &&
      card.current_statement_date === currentCycleDate;
    const nextBilledDue = hasActiveManualSnap
      ? Math.max(0, Number(card.current_statement_billed_due) - paymentAmount)
      : card.current_statement_billed_due;

    const tempBankTx: Transaction = {
      id: `temp_pay_bank_${Date.now()}`,
      user_id: userId,
      account_id: fromAccountId,
      type: 'expense',
      amount: paymentAmount,
      category: 'Credit Card Payment',
      note: note || `Bill payment to ${card.name}`,
      date: txDate,
      source: 'manual',
      created_at: new Date().toISOString(),
    };
    const tempCardTx: Transaction = {
      id: `temp_pay_card_${Date.now() + 1}`,
      user_id: userId,
      account_id: creditCardId,
      type: 'income',
      amount: paymentAmount,
      category: 'Credit Card Payment',
      note: note || `Bill payment from ${src.name}`,
      date: txDate,
      source: 'manual',
      created_at: new Date().toISOString(),
    };

    set({
      accounts: prevAccounts.map((a) => {
        if (a.id === fromAccountId) return { ...a, current_balance: Number(a.current_balance) - paymentAmount };
        if (a.id === creditCardId) {
          return {
            ...a,
            current_balance: Number(a.current_balance) + paymentAmount,
            ...(hasActiveManualSnap ? { current_statement_billed_due: nextBilledDue } : {}),
          };
        }
        return a;
      }),
      transactions: sortTransactionsNewestFirst([tempBankTx, tempCardTx, ...prevTransactions]),
    });
    if (hasActiveManualSnap) {
      saveLocalAccountMeta(userId, creditCardId, {
        current_statement_billed_due: nextBilledDue,
        current_statement_date: currentCycleDate,
      });
    }
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline) {
      useOfflineQueueStore.getState().enqueue({
        userId,
        entity: 'cc_payment',
        action: 'create',
        payload: { userId, creditCardId, fromAccountId, amount: paymentAmount, date: txDate, note },
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const [r1, r2] = await Promise.all([
        supabase.from('transactions').insert({
          user_id: userId,
          account_id: fromAccountId,
          type: 'expense',
          amount: paymentAmount,
          category: 'Credit Card Payment',
          note: tempBankTx.note,
          date: txDate,
          source: 'manual',
        }),
        supabase.from('transactions').insert({
          user_id: userId,
          account_id: creditCardId,
          type: 'income',
          amount: paymentAmount,
          category: 'Credit Card Payment',
          note: tempCardTx.note,
          date: txDate,
          source: 'manual',
        }),
      ]);
      if (r1.error) throw r1.error;
      if (r2.error) throw r2.error;
      await get().fetchInitialData(userId);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId,
          entity: 'cc_payment',
          action: 'create',
          payload: { userId, creditCardId, fromAccountId, amount: paymentAmount, date: txDate, note },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to pay credit card bill');
      set({ accounts: prevAccounts, transactions: prevTransactions, inlineError: errMsg });
      return { success: false, error: errMsg };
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
    const txDate = date || formatLocalDate(new Date());
    const txMonth = txDate.slice(0, 7);
    if (txMonth && get().isMonthLocked(txMonth)) {
      const lockStatus = getMonthLockStatus(txMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `Month ${txMonth} is permanently closed. Historical transfers cannot be added.`
          : `Month ${txMonth} is locked. Unlock it first before adding transfers.`,
      };
    }

    if (!fromAccountId || !toAccountId) {
      return { success: false, error: 'Please select both source and destination accounts' };
    }
    if (fromAccountId === toAccountId) {
      return { success: false, error: 'Source and destination accounts must be different' };
    }

    const transferAmount = Number(amount);
    if (isNaN(transferAmount) || transferAmount <= 0) {
      return { success: false, error: 'Invalid transfer amount' };
    }

    const prevAccounts = [...get().accounts];
    const fromAcc = prevAccounts.find((a) => a.id === fromAccountId);
    const toAcc = prevAccounts.find((a) => a.id === toAccountId);
    if (!fromAcc || !toAcc) return { success: false, error: 'Account not found' };

    if (toAcc.type === 'credit_card' && fromAcc.type !== 'credit_card') {
      return get().payCreditCardBill(
        toAccountId,
        fromAccountId,
        transferAmount,
        userId,
        txDate,
        note
      );
    }

    const prevTransactions = [...get().transactions];
    const cleanNote = note?.trim() || null;
    const nowIso = new Date().toISOString();
    const stamp = Date.now();
    const tempFromTxId = `temp_xfer_from_${stamp}`;
    const tempToTxId = `temp_xfer_to_${stamp + 1}`;

    const tempFromTx: Transaction = {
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
    const tempToTx: Transaction = {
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
      saveTxTimeMeta(userId, tempFromTxId, transactionTime);
      saveTxTimeMeta(userId, tempToTxId, transactionTime);
    }

    set({
      accounts: prevAccounts.map((a) => {
        if (a.id === fromAccountId) return { ...a, current_balance: Number(a.current_balance) - transferAmount };
        if (a.id === toAccountId) return { ...a, current_balance: Number(a.current_balance) + transferAmount };
        return a;
      }),
      transactions: sortTransactionsNewestFirst([tempFromTx, tempToTx, ...prevTransactions]),
      inlineError: null,
    });
    persistCache(get());

    const queuePayload: Record<string, unknown> = {
      userId,
      fromAccountId,
      toAccountId,
      amount: transferAmount,
      date: txDate,
      note: cleanNote,
      fromNote: tempFromTx.note,
      toNote: tempToTx.note,
      category: SELF_TRANSFER_CATEGORY,
      transactionTime: transactionTime ?? null,
      tempFromTxId,
      tempToTxId,
    };

    if (!useOfflineQueueStore.getState().isOnline) {
      useOfflineQueueStore.getState().enqueue({
        userId,
        entity: 'account_transfer',
        action: 'create',
        tempId: tempFromTxId,
        payload: queuePayload,
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const [r1, r2] = await Promise.all([
        insertTransactionSafe(supabase, {
          user_id: userId,
          account_id: fromAccountId,
          type: 'expense',
          amount: transferAmount,
          category: SELF_TRANSFER_CATEGORY,
          note: tempFromTx.note,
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
          note: tempToTx.note,
          date: txDate,
          source: 'manual',
          transaction_time: transactionTime ?? null,
        }),
      ]);
      if (r1.error) throw r1.error;
      if (r2.error) throw r2.error;
      await get().fetchInitialData(userId);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId,
          entity: 'account_transfer',
          action: 'create',
          tempId: tempFromTxId,
          payload: queuePayload,
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to transfer money');
      set({ accounts: prevAccounts, transactions: prevTransactions, inlineError: errMsg });
      persistCache(get());
      return { success: false, error: errMsg };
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
    if (!oldFromTx || !oldToTx) return { success: false, error: 'Linked transfer entries not found' };

    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) return { success: false, error: 'Please enter a valid amount' };
    if (fromAccountId === toAccountId) {
      return { success: false, error: 'Source and destination accounts must be different' };
    }

    for (const m of [(oldFromTx.date || '').slice(0, 7), (oldToTx.date || '').slice(0, 7), (date || '').slice(0, 7)]) {
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Month ${m} is permanently closed. Historical transactions cannot be edited.`
            : `Month ${m} is locked. Unlock it before editing transactions in this period.`,
        };
      }
    }

    const fromAcc = prevAccounts.find((a) => a.id === fromAccountId);
    const toAcc = prevAccounts.find((a) => a.id === toAccountId);
    if (!fromAcc || !toAcc) return { success: false, error: 'Source or destination account not found' };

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

    const updatedAccounts = prevAccounts.map((acc) => {
      let balance = Number(acc.current_balance || 0);
      if (acc.id === oldFromTx.account_id) balance += Number(oldFromTx.amount || 0);
      if (acc.id === oldToTx.account_id) balance -= Number(oldToTx.amount || 0);
      if (acc.id === fromAccountId) balance -= numAmount;
      if (acc.id === toAccountId) balance += numAmount;
      return { ...acc, current_balance: balance };
    });

    const nextTransactions = sortTransactionsNewestFirst(
      prevTransactions.map((t) => {
        if (t.id === fromTxId) {
          return { ...t, account_id: fromAccountId, amount: numAmount, category: nextCategory, date, note: fromNote };
        }
        if (t.id === toTxId) {
          return { ...t, account_id: toAccountId, amount: numAmount, category: nextCategory, date, note: toNote };
        }
        return t;
      })
    );

    set({ accounts: updatedAccounts, transactions: nextTransactions, inlineError: null });
    persistCache(get());

    const queuePayload: Record<string, unknown> = {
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

    if (!useOfflineQueueStore.getState().isOnline || fromTxId.startsWith('temp_') || toTxId.startsWith('temp_')) {
      useOfflineQueueStore.getState().enqueue({
        userId: oldFromTx.user_id,
        entity: 'account_transfer',
        action: 'update',
        targetId: fromTxId,
        payload: queuePayload,
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    const fromUpdates = { account_id: fromAccountId, amount: numAmount, category: nextCategory, date, note: fromNote };
    const toUpdates = { account_id: toAccountId, amount: numAmount, category: nextCategory, date, note: toNote };

    try {
      const [r1, r2] = await Promise.all([
        updateTransactionSafe(supabase, fromTxId, fromUpdates),
        updateTransactionSafe(supabase, toTxId, toUpdates),
      ]);
      if (r1.error) throw r1.error;
      if (r2.error) throw r2.error;
      await get().fetchInitialData(oldFromTx.user_id);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: oldFromTx.user_id,
          entity: 'account_transfer',
          action: 'update',
          targetId: fromTxId,
          payload: queuePayload,
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to update transfer');
      set({ accounts: prevAccounts, transactions: prevTransactions, inlineError: errMsg });
      persistCache(get());
      return { success: false, error: errMsg };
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

  deleteTransferPair: async (fromTxId, toTxId) => {
    const prevTransactions = [...get().transactions];
    const prevAccounts = [...get().accounts];
    const fromTx = prevTransactions.find((t) => t.id === fromTxId);
    const toTx = prevTransactions.find((t) => t.id === toTxId);
    if (!fromTx || !toTx) return { success: false, error: 'Linked transfer entries not found' };

    for (const tx of [fromTx, toTx]) {
      const m = (tx.date || '').slice(0, 7);
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `Month ${m} is permanently closed. Historical transactions cannot be deleted.`
            : `Month ${m} is locked. Unlock it before deleting transactions.`,
        };
      }
    }

    const updatedAccounts = prevAccounts.map((acc) => {
      let balance = Number(acc.current_balance || 0);
      if (acc.id === fromTx.account_id) balance += Number(fromTx.amount || 0);
      if (acc.id === toTx.account_id) balance -= Number(toTx.amount || 0);
      return { ...acc, current_balance: balance };
    });

    const nextTransactions = prevTransactions.filter((t) => t.id !== fromTxId && t.id !== toTxId);
    set({ transactions: nextTransactions, accounts: updatedAccounts, inlineError: null });
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline || fromTxId.startsWith('temp_') || toTxId.startsWith('temp_')) {
      useOfflineQueueStore.getState().enqueue({
        userId: fromTx.user_id,
        entity: 'account_transfer',
        action: 'delete',
        targetId: fromTxId,
        payload: { fromTxId, toTxId },
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      const { error } = await supabase.from('transactions').delete().in('id', [fromTxId, toTxId]);
      if (error) throw error;
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: fromTx.user_id,
          entity: 'account_transfer',
          action: 'delete',
          targetId: fromTxId,
          payload: { fromTxId, toTxId },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to delete transfer');
      set({ accounts: prevAccounts, transactions: prevTransactions, inlineError: errMsg });
      persistCache(get());
      return { success: false, error: errMsg };
    }
  },

  deleteCreditCardPaymentPair: async (bankTxId, cardTxId) => {
    return get().deleteTransferPair(bankTxId, cardTxId);
  },

  setBudgetOptimistic: async (budgetData) => {
    const bMonth = (budgetData.month || '').slice(0, 7);
    if (bMonth && get().isMonthLocked(bMonth)) {
      const lockStatus = getMonthLockStatus(bMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${bMonth} is permanently closed. Past budgets cannot be modified.`
          : `${bMonth} is locked. Unlock the month before modifying budgets.`,
      };
    }

    const tempId = `temp_budget_${Date.now()}`;
    const prevBudgets = [...get().budgets];
    const existingIdx = prevBudgets.findIndex(
      (b) => b.month === budgetData.month && (b.category ?? null) === (budgetData.category ?? null)
    );
    const optimistic: Budget = {
      ...budgetData,
      id: existingIdx >= 0 ? prevBudgets[existingIdx].id : tempId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const nextBudgets =
      existingIdx >= 0
        ? prevBudgets.map((b, i) => (i === existingIdx ? optimistic : b))
        : [...prevBudgets, optimistic];

    set((state) => ({
      budgets: nextBudgets,
      budgetSummaries: computeBudgetSummaries(nextBudgets, state.transactions, state.selectedMonth, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
      inlineError: null,
    }));
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline) {
      useOfflineQueueStore.getState().enqueue({
        userId: budgetData.user_id,
        entity: 'budget',
        action: 'create',
        tempId: optimistic.id,
        payload: { ...budgetData },
      });
      set({ syncStatus: 'pending_sync' });
      return { success: true };
    }

    try {
      let q = supabase
        .from('budgets')
        .select('id')
        .eq('user_id', budgetData.user_id)
        .eq('month', budgetData.month);
      q = budgetData.category == null ? q.is('category', null) : q.eq('category', budgetData.category);
      const { data: existing } = await q.maybeSingle();

      if (existing?.id) {
        const { error } = await supabase
          .from('budgets')
          .update({ monthly_limit: budgetData.monthly_limit, updated_at: new Date().toISOString() })
          .eq('id', existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('budgets').insert({
          user_id: budgetData.user_id,
          category: budgetData.category ?? null,
          monthly_limit: budgetData.monthly_limit,
          month: budgetData.month,
        });
        if (error) throw error;
      }
      await get().fetchInitialData(budgetData.user_id);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
          userId: budgetData.user_id,
          entity: 'budget',
          action: 'create',
          tempId: optimistic.id,
          payload: { ...budgetData },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to save budget');
      set({ budgets: prevBudgets, inlineError: errMsg });
      return { success: false, error: errMsg };
    }
  },

  deleteBudgetOptimistic: async (budgetId, category, month, userId) => {
    const prevBudgets = [...get().budgets];
    const targetBudget = prevBudgets.find((b) => b.id === budgetId);
    const resolvedMonth = month || targetBudget?.month || get().selectedMonth;
    if (resolvedMonth && get().isMonthLocked(resolvedMonth)) {
      const lockStatus = getMonthLockStatus(resolvedMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${resolvedMonth} is permanently closed. Past budgets cannot be deleted.`
          : `${resolvedMonth} is locked. Unlock the month before deleting budgets.`,
      };
    }
    const uid = userId || get().currentUserId;
    const nextBudgets = prevBudgets.filter((b) => b.id !== budgetId);
    set((state) => ({
      budgets: nextBudgets,
      budgetSummaries: computeBudgetSummaries(nextBudgets, state.transactions, state.selectedMonth, {
        excludedCategories: state.excludedSpendingCategories,
        excludedTxIds: state.excludedSpendingTxIds,
      }),
      inlineError: null,
    }));
    persistCache(get());

    if (!useOfflineQueueStore.getState().isOnline || budgetId.startsWith('temp_budget_')) {
      if (uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'budget',
          action: 'delete',
          targetId: budgetId,
          payload: { category, month: month || get().selectedMonth, userId: uid },
        });
        set({ syncStatus: 'pending_sync' });
      }
      return { success: true };
    }

    try {
      const { error } = await supabase.from('budgets').delete().eq('id', budgetId);
      if (error) throw error;
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err) && uid) {
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'budget',
          action: 'delete',
          targetId: budgetId,
          payload: { category, month: month || get().selectedMonth, userId: uid },
        });
        set({ syncStatus: 'pending_sync' });
        return { success: true };
      }
      const errMsg = getErrorMessage(err, 'Failed to delete budget');
      set({ budgets: prevBudgets, inlineError: errMsg });
      return { success: false, error: errMsg };
    }
  },

  createLoan: async (params) => {
    const uid = get().currentUserId;
    if (!uid) return { success: false, error: 'Not signed in' };
    const dateStr = params.date || formatLocalDate(new Date());
    const loanMonth = dateStr.slice(0, 7);
    if (loanMonth && get().isMonthLocked(loanMonth)) {
      const lockStatus = getMonthLockStatus(loanMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${loanMonth} is permanently closed. Loans cannot be added to closed months.`
          : `${loanMonth} is locked. Unlock it before adding loans.`,
      };
    }
    const dueDateStr = params.due_date || null;
    const roundedPrincipal = Number(params.principal.toFixed(2));

    try {
      if (!useOfflineQueueStore.getState().isOnline) throw new Error('Failed to fetch');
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
      await get().fetchInitialData(uid);
      return { success: true, data: data as Loan };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        const tempId = `temp_loan_${Date.now()}`;
        const optimisticLoan: Loan = {
          id: tempId,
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
        set((state) => ({ loans: [optimisticLoan, ...state.loans], syncStatus: 'pending_sync' }));
        persistCache(get());
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'create',
          tempId,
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
      return { success: false, error: getErrorMessage(err, 'Failed to create loan') };
    }
  },

  settlePersonLoans: async (params) => {
    const uid = get().currentUserId;
    if (!uid) return { success: false, error: 'Not signed in' };
    const dateStr = params.date || formatLocalDate(new Date());
    const settleMonth = dateStr.slice(0, 7);
    if (settleMonth && get().isMonthLocked(settleMonth)) {
      const lockStatus = getMonthLockStatus(settleMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${settleMonth} is permanently closed. Repayments cannot be backdated to closed months.`
          : `${settleMonth} is locked. Unlock it before backdating repayments.`,
      };
    }
    const roundedAmount = Number(params.amount.toFixed(2));

    try {
      if (!useOfflineQueueStore.getState().isOnline) throw new Error('Failed to fetch');
      const { error } = await supabase.rpc('settle_person_loans', {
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
      await get().fetchInitialData(uid);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        useOfflineQueueStore.getState().enqueue({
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
        return { success: true };
      }
      return { success: false, error: getErrorMessage(err, 'Failed to settle loans') };
    }
  },

  updateLoan: async (params) => {
    const uid = get().currentUserId;
    if (!uid) return { success: false, error: 'Not signed in' };
    const existingLoan = get().loans.find((l) => l.id === params.loan_id);
    const oldMonth = existingLoan ? (existingLoan.date || existingLoan.created_at || '').slice(0, 7) : '';
    const newMonth = (params.date || '').slice(0, 7);
    for (const m of [oldMonth, newMonth]) {
      if (m && get().isMonthLocked(m)) {
        const lockStatus = getMonthLockStatus(m);
        return {
          success: false,
          error: lockStatus.isFullyClosed
            ? `${m} is permanently closed. Loans in closed months cannot be edited.`
            : `${m} is locked. Unlock it before editing this loan.`,
        };
      }
    }
    try {
      if (!useOfflineQueueStore.getState().isOnline || params.loan_id.startsWith('temp_loan_')) {
        throw new Error('Failed to fetch');
      }
      const { error } = await supabase.rpc('update_loan', {
        p_loan_id: params.loan_id,
        p_person_name: params.person_name.trim(),
        p_principal: Number(params.principal.toFixed(2)),
        p_date: params.date,
        p_due_date: params.due_date || null,
      });
      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }
      await get().fetchInitialData(uid);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        set((state) => ({
          loans: state.loans.map((l) =>
            l.id === params.loan_id
              ? {
                  ...l,
                  person_name: params.person_name.trim(),
                  principal: Number(params.principal.toFixed(2)),
                  date: params.date,
                  due_date: params.due_date || null,
                }
              : l
          ),
          syncStatus: 'pending_sync',
        }));
        persistCache(get());
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'update',
          targetId: params.loan_id,
          payload: {
            person_name: params.person_name.trim(),
            principal: Number(params.principal.toFixed(2)),
            date: params.date,
            due_date: params.due_date || null,
          },
        });
        return { success: true };
      }
      return { success: false, error: getErrorMessage(err, 'Failed to update loan') };
    }
  },

  deleteLoan: async (loan_id) => {
    const uid = get().currentUserId;
    if (!uid) return { success: false, error: 'Not signed in' };
    const existingLoan = get().loans.find((l) => l.id === loan_id);
    const loanMonth = existingLoan ? (existingLoan.date || existingLoan.created_at || '').slice(0, 7) : '';
    if (loanMonth && get().isMonthLocked(loanMonth)) {
      const lockStatus = getMonthLockStatus(loanMonth);
      return {
        success: false,
        error: lockStatus.isFullyClosed
          ? `${loanMonth} is permanently closed. Loans in closed months cannot be deleted.`
          : `${loanMonth} is locked. Unlock it before deleting this loan.`,
      };
    }
    try {
      if (!useOfflineQueueStore.getState().isOnline || loan_id.startsWith('temp_loan_')) {
        throw new Error('Failed to fetch');
      }
      const { error } = await supabase.rpc('delete_loan', { p_loan_id: loan_id });
      if (error) {
        if (isNetworkError(error)) throw error;
        return { success: false, error: error.message };
      }
      await get().fetchInitialData(uid);
      return { success: true };
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        set((state) => ({
          loans: state.loans.filter((l) => l.id !== loan_id),
          syncStatus: 'pending_sync',
        }));
        persistCache(get());
        useOfflineQueueStore.getState().enqueue({
          userId: uid,
          entity: 'loan',
          action: 'delete',
          targetId: loan_id,
          payload: {},
        });
        return { success: true };
      }
      return { success: false, error: getErrorMessage(err, 'Failed to delete loan') };
    }
  },
}));

export { calculateOutstanding };
