// app/src/services/widgetSync.ts
// Reactive synchronizer that mirrors live finance & theme state to Android home screen widgets.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { useAuthStore } from '../store/authStore';
import { useFinanceStore } from '../store/financeStore';
import { useSettingsStore } from '../store/settingsStore';
import { getCurrentMonthString } from '../utils/financeMath';
import { buildWidgetSnapshotPayload } from '../utils/widgetSnapshot';
import { clearWidgetSnapshot, updateWidgetSnapshot } from '../../modules/widget-bridge';

const BUDGET_LIMIT_CACHE_PREFIX = '@widget_budget_limit_v1_';

let initialized = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastPayloadSignature: string | null = null;
let cachedBudgetLimitByUserMonth: Record<string, number> = {};

const getBudgetCacheStorageKey = (userId: string) => `${BUDGET_LIMIT_CACHE_PREFIX}${userId}`;

const loadPersistedBudgetLimit = async (userId: string, month: string): Promise<number | null> => {
  const memKey = `${userId}_${month}`;
  if (cachedBudgetLimitByUserMonth[memKey] !== undefined) {
    return cachedBudgetLimitByUserMonth[memKey];
  }
  try {
    const raw = await AsyncStorage.getItem(getBudgetCacheStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.month === month && typeof parsed.limit === 'number') {
      cachedBudgetLimitByUserMonth[memKey] = parsed.limit;
      return parsed.limit;
    }
  } catch {
    // ignore cache miss
  }
  return null;
};

const persistBudgetLimit = async (userId: string, month: string, limit: number) => {
  const memKey = `${userId}_${month}`;
  if (cachedBudgetLimitByUserMonth[memKey] === limit) return;
  cachedBudgetLimitByUserMonth[memKey] = limit;
  try {
    await AsyncStorage.setItem(
      getBudgetCacheStorageKey(userId),
      JSON.stringify({ month, limit })
    );
  } catch {
    // ignore storage errors
  }
};

/**
 * Computes and pushes the latest current-month finance snapshot to native Android widgets.
 */
export const syncWidgetsNow = async (force = false): Promise<boolean> => {
  if (Platform.OS !== 'android') return false;

  const auth = useAuthStore.getState();
  const finance = useFinanceStore.getState();
  const settings = useSettingsStore.getState();

  const isSignedIn = Boolean(auth.session || auth.isGuest);
  if (!isSignedIn) {
    if (lastPayloadSignature !== 'SIGNED_OUT' || force) {
      lastPayloadSignature = 'SIGNED_OUT';
      cachedBudgetLimitByUserMonth = {};
      return await clearWidgetSnapshot();
    }
    return false;
  }

  const userId = auth.user?.id || finance.currentUserId || 'anon';
  const activeMonth = getCurrentMonthString();

  // Keep current-month overall budget cached when user navigates Dashboard to historical months
  if (!finance.selectedMonth || finance.selectedMonth === activeMonth) {
    const overall =
      finance.budgetSummaries.find((b) => b.category === null) ||
      finance.budgetSummaries[0] ||
      null;
    const limitVal = overall ? Number(overall.monthly_limit || 0) : 0;
    await persistBudgetLimit(userId, activeMonth, limitVal);
  }

  const cachedLimit = await loadPersistedBudgetLimit(userId, activeMonth);

  const payload = buildWidgetSnapshotPayload({
    isSignedIn: true,
    accounts: finance.accounts,
    transactions: finance.transactions,
    loans: finance.loans,
    loanPayments: finance.loanPayments,
    budgetSummaries: finance.budgetSummaries,
    selectedMonth: finance.selectedMonth,
    cachedCurrentMonthBudgetLimit: cachedLimit,
    accentHex: settings.accent?.hex || settings.colors?.primary || '#6366F1',
    spendingFilter: {
      excludedCategories: finance.excludedSpendingCategories,
      excludedTxIds: finance.excludedSpendingTxIds,
    },
    netWorthFilter: {
      excludedAccountIds: finance.netWorthExcludedAccountIds,
      excludeLent: finance.netWorthExcludeLent,
      excludeBorrowed: finance.netWorthExcludeBorrowed,
    },
  });

  const { updatedAt: _omit, ...comparable } = payload;
  const sig = JSON.stringify(comparable);
  if (!force && sig === lastPayloadSignature) {
    return true;
  }
  lastPayloadSignature = sig;

  return await updateWidgetSnapshot(payload);
};

/**
 * Coalesces rapid store updates into a single smooth native widget refresh.
 */
export const scheduleWidgetSync = (delayMs = 250) => {
  if (Platform.OS !== 'android') return;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    syncWidgetsNow(false).catch(() => {});
  }, delayMs);
};

/**
 * Registers single-shot Zustand & AppState listeners to keep Android home screen widgets in sync.
 */
export const initWidgetAutoSync = () => {
  if (Platform.OS !== 'android' || initialized) {
    return () => {};
  }
  initialized = true;

  const unsubFinance = useFinanceStore.subscribe(() => {
    scheduleWidgetSync(250);
  });

  const unsubSettings = useSettingsStore.subscribe(() => {
    scheduleWidgetSync(150);
  });

  const unsubAuth = useAuthStore.subscribe((state) => {
    if (!state.session && !state.isGuest && !state.isLoading) {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      lastPayloadSignature = 'SIGNED_OUT';
      clearWidgetSnapshot().catch(() => {});
    } else if (state.session || state.isGuest) {
      scheduleWidgetSync(300);
    }
  });

  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (nextState === 'active') {
      scheduleWidgetSync(200);
    }
  });

  scheduleWidgetSync(400);

  return () => {
    initialized = false;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    unsubFinance();
    unsubSettings();
    unsubAuth();
    appStateSub.remove();
  };
};
