import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Modal,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
  Image,
  Keyboard,
  Switch,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { ProgressBar, TextInput } from 'react-native-paper';
import * as Haptics from 'expo-haptics';
import { useAuthStore } from '../../store/authStore';
import {
  useFinanceStore,
  parseBorrowDetails,
  calculateNetWorth,
  getCurrentMonthString,
  getHistoricalAccountBalances,
  getHistoricalBorrows,
  calculateHistoricalNetWorth,
  calculateCreditCardCycleDues,
  calculateAggregateCreditCycleDues,
  getMonthLockStatus,
  getEffectiveAccountBalance,
  getAccountCalibrationStatus,
} from '../../store/financeStore';
import { toPaise, fromPaise } from '../../utils/loans';
import { useSettingsStore } from '../../store/settingsStore';
import { useKeyboard } from '../../hooks/useKeyboard';
import { MonthUnlockModal } from '../../components/MonthUnlockModal';
import { getSpendingOverviewWithGemini, cleanAndCapOverviewText } from '../../services/geminiService';
import {
  SPACING,
  TYPOGRAPHY,
  ThemeColors,
  BANK_BRAND_COLORS,
  CARD_BRAND_COLORS,
  CUSTOM_PALETTE_COLORS,
  getCategoryToken,
  DYNAMIC_CATEGORY_PALETTE,
} from '../../theme/tokens';
import {
  getCategoryIcon,
  POPULAR_CATEGORY_TEMPLATES,
  POPULAR_INCOME_TEMPLATES,
} from '../../utils/categoryIcons';
import {
  isInternalTransferTx,
  isReservedTransferCategory,
  isCategoryExcludedFromSpending,
  isTxExcludedFromSpending,
  computeMonthSpendingBreakdown,
  filterAccountsForNetWorth,
  isNetWorthFilterActive,
  calculateSnapshotNetWorth,
  type SpendingExclusionFilter,
  type NetWorthFilterOptions,
} from '../../utils/financeMath';
import { TactileButton } from '../../components/TactileButton';
import { InlineError } from '../../components/InlineError';
import { YouTubeStyleDraggableList } from '../../components/YouTubeStyleDraggableList';
import { KeyboardAwareScrollView } from '../../components/KeyboardAwareScrollView';
import { BankLogo } from '../../components/BankLogo';
import { EditButton } from '../../components/EditButton';
import { CategoryDonutChart, CategoryChartItem } from '../../components/CategoryDonutChart';
import { AnimatedTrendArrow } from '../../components/AnimatedTrendArrow';
import { Account, AccountType, BankPresetCode, CreditCardIssuerCode } from '../../types/database';

interface DashboardScreenProps {
  navigation: any;
  route?: any;
}

interface BankPresetItem {
  code: BankPresetCode;
  label: string;
  short: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}

const BANK_PRESETS: BankPresetItem[] = [
  { code: 'SBI', label: 'SBI', short: 'State Bank', icon: 'business', color: BANK_BRAND_COLORS.sbi },
  { code: 'India Post', label: 'India Post', short: 'Post Office', icon: 'mail', color: BANK_BRAND_COLORS.indiaPost },
  { code: 'HDFC', label: 'HDFC', short: 'HDFC Bank', icon: 'shield-checkmark', color: BANK_BRAND_COLORS.hdfc },
  { code: 'Canara', label: 'Canara', short: 'Canara Bank', icon: 'triangle', color: BANK_BRAND_COLORS.canara },
  { code: 'PNB', label: 'PNB', short: 'Punjab National', icon: 'ribbon', color: BANK_BRAND_COLORS.pnb },
  { code: 'BOB', label: 'BOB', short: 'Bank of Baroda', icon: 'sunny', color: BANK_BRAND_COLORS.bob },
  { code: 'Fino', label: 'Fino', short: 'Fino Bank', icon: 'star', color: BANK_BRAND_COLORS.fino },
  { code: 'Slice', label: 'Slice', short: 'Slice Bank', icon: 'card', color: BANK_BRAND_COLORS.slice },
  { code: 'Custom', label: '+ Custom', short: 'Other Bank', icon: 'add-circle-outline', color: BANK_BRAND_COLORS.custom },
];

interface CardIssuerItem {
  code: CreditCardIssuerCode;
  label: string;
  short: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}

const CARD_ISSUERS: CardIssuerItem[] = [
  { code: 'HDFC', label: 'HDFC', short: 'HDFC Bank', icon: 'card', color: CARD_BRAND_COLORS.hdfc },
  { code: 'SBI Card', label: 'SBI Card', short: 'SBI Cards', icon: 'card', color: CARD_BRAND_COLORS.sbiCard },
  { code: 'ICICI', label: 'ICICI', short: 'ICICI Bank', icon: 'card', color: CARD_BRAND_COLORS.icici },
  { code: 'Axis', label: 'Axis', short: 'Axis Bank', icon: 'card', color: CARD_BRAND_COLORS.axis },
  { code: 'Kotak', label: 'Kotak', short: 'Kotak Mahindra', icon: 'card', color: CARD_BRAND_COLORS.kotak },
  { code: 'Slice', label: 'Slice', short: 'Slice Card', icon: 'card', color: CARD_BRAND_COLORS.slice },
  { code: 'OneCard', label: 'OneCard', short: 'OneCard', icon: 'card', color: CARD_BRAND_COLORS.oneCard },
  { code: 'Custom', label: '+ Custom', short: 'Other Issuer', icon: 'add-circle-outline', color: CARD_BRAND_COLORS.custom },
];

const CUSTOM_COLORS = CUSTOM_PALETTE_COLORS;

const CUSTOM_ICONS: (keyof typeof Ionicons.glyphMap)[] = [
  'business-outline',
  'wallet-outline',
  'card-outline',
  'globe-outline',
  'diamond-outline',
  'rocket-outline',
  'gift-outline',
  'briefcase-outline',
];

export const getCategoryIconProps = (
  category: string,
  type: 'expense' | 'income' = 'expense'
): { name: keyof typeof Ionicons.glyphMap; color: string } => {
  return {
    name: getCategoryIcon(category, type),
    color: getCategoryToken(category).color,
  };
};

/**
 * Renders AI Overview cleanly as natural flowing sentences/paragraphs without artificial subheadings
 */
const renderFormattedOverview = (text: string, styles: any, colors: any, _accent: any) => {
  const conciseText = cleanAndCapOverviewText(text, 55);
  const lines = conciseText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      // Strip any artificial section labels (e.g., "1. SNAPSHOT:", "PATTERN -", "FLAG:", "NEXT STEP:")
      return line.replace(/^(\d+\.?\s*)?(SNAPSHOT|PATTERN|FLAG|NEXT\s*STEP)\s*[:—–-]\s*/i, '').trim();
    })
    .filter(Boolean);

  return (
    <View style={{ gap: 8 }}>
      {lines.map((line, idx) => (
        <Text key={idx} style={[styles.aiOverviewParagraph, { color: colors.textPrimary }]}>
          {line}
        </Text>
      ))}
    </View>
  );
};

export const DashboardScreen: React.FC<DashboardScreenProps> = ({ navigation, route }) => {
  const insets = useSafeAreaInsets();
  const { user, isGuest } = useAuthStore();
  const { accent, colors, hasGeminiApiKey, showAiOverviewOnDashboard } = useSettingsStore();
  const styles = useMemo(() => getStyles(colors), [colors]);

  const mainScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const spendingByCategoryYRef = useRef<number | null>(null);
  const lastHandledScrollTokenRef = useRef<number | null>(null);
  const pendingScrollDeadlineRef = useRef<number>(0);
  const scrollTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearPendingScrollTimers = useCallback(() => {
    scrollTimersRef.current.forEach(clearTimeout);
    scrollTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearPendingScrollTimers();
  }, [clearPendingScrollTimers]);

  const scrollToSpendingByCategory = useCallback((animated: boolean = true) => {
    const targetY = spendingByCategoryYRef.current;
    if (targetY !== null && targetY >= 0) {
      mainScrollRef.current?.scrollTo({
        y: Math.max(0, targetY - 10),
        animated,
      });
    } else {
      mainScrollRef.current?.scrollToEnd({ animated });
    }
  }, []);

  const sourceModalScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const categoryModalScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const { keyboardHeight, isKeyboardVisible } = useKeyboard();

  const {
    accounts,
    transactions,
    loans,
    loanPayments,
    monthlySnapshots,
    budgetSummaries,
    selectedMonth,
    categories,
    incomeCategories,
    excludedSpendingCategories,
    excludedSpendingTxIds,
    netWorthExcludedAccountIds,
    netWorthExcludeLent,
    netWorthExcludeBorrowed,
    toggleCategorySpendingVisibility,
    setAccountIncludedInNetWorth,
    setNetWorthFilter,
    resetNetWorthFilters,
    setSelectedMonth,
    fetchInitialData,
    createAccountOptimistic,
    updateAccountOptimistic,
    deleteAccountOptimistic,
    reorderAccounts,
    payCreditCardBill,
    deleteBudgetOptimistic,
    addCategory,
    updateCategory,
    removeCategory,
    reorderCategories,
    resetCategoriesToDefault,
    addIncomeCategory,
    updateIncomeCategory,
    removeIncomeCategory,
    reorderIncomeCategories,
    resetIncomeCategoriesToDefault,
    inlineError,
    setInlineError,
    isMonthLocked,
    lockMonth,
    ensureMonthlySnapshot,
    getUnlockRemainingSeconds,
    aiOverviews,
    saveAiOverview,
  } = useFinanceStore();

  const [refreshing, setRefreshing] = useState(false);

  // Month lock & unlock state
  const [unlockModalVisible, setUnlockModalVisible] = useState(false);
  const [, setLockTick] = useState(0);

  // Ensure the dashboard always opens on the current active running month
  useEffect(() => {
    const cur = getCurrentMonthString();
    if (selectedMonth !== cur) {
      setSelectedMonth(cur, user?.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Monthly Budget Deletion State
  const [deleteBudgetModalVisible, setDeleteBudgetModalVisible] = useState(false);
  const [isDeletingBudget, setIsDeletingBudget] = useState(false);

  // AI Spending Overview State (On-demand with local cache)
  const [aiOverviewText, setAiOverviewText] = useState<string | null>(null);
  const [aiOverviewTimestamp, setAiOverviewTimestamp] = useState<string | null>(null);
  const [isGeneratingAiOverview, setIsGeneratingAiOverview] = useState(false);
  const [aiOverviewError, setAiOverviewError] = useState<string | null>(null);

  // Load cached AI spending overview whenever selectedMonth changes or cloud sync updates
  const syncedOverview = aiOverviews[selectedMonth];

  useEffect(() => {
    let isMounted = true;
    const loadCachedAiOverview = async () => {
      if (syncedOverview?.text) {
        setAiOverviewText(syncedOverview.text);
        setAiOverviewTimestamp(syncedOverview.generatedAt || null);
        return;
      }
      try {
        const cached = await AsyncStorage.getItem(`@finance_ai_overview_${selectedMonth}`);
        if (cached && isMounted) {
          const parsed = JSON.parse(cached);
          setAiOverviewText(parsed.text || null);
          setAiOverviewTimestamp(parsed.generatedAt || null);
        } else if (isMounted) {
          setAiOverviewText(null);
          setAiOverviewTimestamp(null);
        }
      } catch {
        if (isMounted) {
          setAiOverviewText(null);
          setAiOverviewTimestamp(null);
        }
      }
    };
    loadCachedAiOverview();
    return () => {
      isMounted = false;
    };
  }, [selectedMonth, syncedOverview]);

  const handleConfirmDeleteBudget = async () => {
    if (!user) return;
    setIsDeletingBudget(true);
    const overall = budgetSummaries.find(
      (b) => b.category === null && b.month === selectedMonth
    );
    if (overall) {
      await deleteBudgetOptimistic(overall.budget_id, null, selectedMonth, user.id);
    }
    setIsDeletingBudget(false);
    setDeleteBudgetModalVisible(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };

  // Manage Money Sources State
  const [sourcesManageVisible, setSourcesManageVisible] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<AccountType>('bank');
  const [editBankPreset, setEditBankPreset] = useState<BankPresetCode>('SBI');
  const [editCardIssuer, setEditCardIssuer] = useState<CreditCardIssuerCode>('HDFC');
  const [editCustomColor, setEditCustomColor] = useState<string>(CUSTOM_COLORS[0]);
  const [editCustomIcon, setEditCustomIcon] = useState<keyof typeof Ionicons.glyphMap>('business-outline');
  const [editBalance, setEditBalance] = useState('');
  const [editCreditLimit, setEditCreditLimit] = useState('');
  const [editBillingCycleDay, setEditBillingCycleDay] = useState('');
  const [editPaymentDueDay, setEditPaymentDueDay] = useState('');
  const [editCurrentStatementBilledDue, setEditCurrentStatementBilledDue] = useState('');
  const [editIncludeInNetWorth, setEditIncludeInNetWorth] = useState(true);
  const [isAddingNewSource, setIsAddingNewSource] = useState(false);
  const [isSavingSource, setIsSavingSource] = useState(false);
  const [showNetWorthDeltaCallout, setShowNetWorthDeltaCallout] = useState(false);
  const [netWorthCustomizeVisible, setNetWorthCustomizeVisible] = useState(false);
  const [showExcludedSpending, setShowExcludedSpending] = useState(false);
  const [deleteTargetAccount, setDeleteTargetAccount] = useState<Account | null>(null);
  const [isDeletingSource, setIsDeletingSource] = useState(false);

  // Auto-scroll handler to ensure focused inputs remain comfortably visible above keyboard and bottom bar
  const scrollToSourceInput = useCallback(
    (target: 'name' | 'limit' | 'billing' | 'due' | 'billedDue' | 'balance') => {
      const isCustom =
        (editType === 'bank' && editBankPreset === 'Custom') ||
        (editType === 'credit_card' && editCardIssuer === 'Custom');
      const customOffset = isCustom ? 105 : 0;
      let y = 0;

      if (editType === 'cash') {
        if (target === 'name') y = 40;
        else if (target === 'balance') y = 120;
      } else if (editType === 'bank') {
        if (target === 'name') y = 350 + customOffset;
        else if (target === 'balance') y = 440 + customOffset;
      } else if (editType === 'credit_card') {
        switch (target) {
          case 'name':
            y = 280 + customOffset;
            break;
          case 'limit':
            y = 360 + customOffset;
            break;
          case 'billing':
          case 'due':
            y = 450 + customOffset;
            break;
          case 'billedDue':
            y = 540 + customOffset;
            break;
          case 'balance':
            y = 640 + customOffset;
            break;
        }
      }

      setTimeout(() => {
        sourceModalScrollRef.current?.scrollTo({ y, animated: true });
      }, 120);
    },
    [editType, editBankPreset, editCardIssuer]
  );

  // Derived user details for clean dashboard header
  const userFirstName = useMemo(() => {
    if (isGuest) return 'Guest';
    const metadata = user?.user_metadata;
    if (metadata?.given_name && typeof metadata.given_name === 'string') {
      return metadata.given_name.trim();
    }
    const fullName = metadata?.full_name || metadata?.name;
    if (fullName && typeof fullName === 'string') {
      return fullName.trim().split(' ')[0];
    }
    if (user?.email) {
      const emailName = user.email.split('@')[0];
      return emailName.charAt(0).toUpperCase() + emailName.slice(1);
    }
    return 'User';
  }, [user, isGuest]);

  const userAvatarUrl = useMemo(() => {
    if (isGuest) return null;
    const metadata = user?.user_metadata;
    return (metadata?.avatar_url || metadata?.picture || null) as string | null;
  }, [user, isGuest]);

  // Pay Credit Card Bill State
  const [payBillModalVisible, setPayBillModalVisible] = useState(false);
  const [payingCard, setPayingCard] = useState<Account | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [paySourceAccountId, setPaySourceAccountId] = useState('');
  const [isPayingBill, setIsPayingBill] = useState(false);

  // Manage Categories State
  const [categoriesManageVisible, setCategoriesManageVisible] = useState(false);
  const [manageCategoryTab, setManageCategoryTab] = useState<'expense' | 'income'>('expense');
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const [categoryInputValue, setCategoryInputValue] = useState('');
  const [showAddCategoryInput, setShowAddCategoryInput] = useState(false);
  const [categoryDeleteTarget, setCategoryDeleteTarget] = useState<string | null>(null);

  // Auto-handle openManageCategories route param during render (React 19 prop-to-state pattern)
  const [prevOpenCategoriesParam, setPrevOpenCategoriesParam] = useState(route?.params?.openManageCategories);
  if (route?.params?.openManageCategories && route.params.openManageCategories !== prevOpenCategoriesParam) {
    setPrevOpenCategoriesParam(route.params.openManageCategories);
    setManageCategoryTab(route.params.openManageCategories === 'income' ? 'income' : 'expense');
    setCategoriesManageVisible(true);
  }

  // Deep-link scroll handler (e.g. Monthly Spend widget -> Dashboard "Spending by Category")
  useEffect(() => {
    if (route?.params?.scrollToSection !== 'spending_by_category') return;

    const token = Number(route?.params?.scrollToken || 1);
    if (lastHandledScrollTokenRef.current === token) return;
    lastHandledScrollTokenRef.current = token;

    const curMonth = getCurrentMonthString();
    if (useFinanceStore.getState().selectedMonth !== curMonth) {
      setSelectedMonth(curMonth, user?.id);
    }

    clearPendingScrollTimers();
    pendingScrollDeadlineRef.current = Date.now() + 2000;

    scrollTimersRef.current = [
      setTimeout(() => {
        if (Date.now() < pendingScrollDeadlineRef.current) {
          scrollToSpendingByCategory(true);
        }
      }, 140),
      setTimeout(() => {
        if (Date.now() < pendingScrollDeadlineRef.current) {
          scrollToSpendingByCategory(true);
        }
        navigation.setParams({
          scrollToSection: undefined,
          scrollToken: undefined,
        });
      }, 520),
    ];
  }, [
    route?.params?.scrollToSection,
    route?.params?.scrollToken,
    setSelectedMonth,
    user?.id,
    navigation,
    clearPendingScrollTimers,
    scrollToSpendingByCategory,
  ]);

  // Reorder Drag State (locks scroll while dragging)
  const [isSourcesDragging, setIsSourcesDragging] = useState(false);
  const [isCategoriesDragging, setIsCategoriesDragging] = useState(false);
  const [trendAnimationKey, setTrendAnimationKey] = useState(0);

  // Trigger animation on screen focus / app open
  useFocusEffect(
    useCallback(() => {
      setTrendAnimationKey((k) => k + 1);
    }, [])
  );

  const onRefresh = async () => {
    if (!user) return;
    setInlineError(null);
    setRefreshing(true);
    setTrendAnimationKey((k) => k + 1);
    await fetchInitialData(user.id);
    setRefreshing(false);
  };

  // Month navigation logic
  const handlePrevMonth = () => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10) - 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    const newMonth = `${year}-${String(month).padStart(2, '0')}`;
    setSelectedMonth(newMonth, user?.id);
  };

  const handleNextMonth = () => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10) + 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    const newMonth = `${year}-${String(month).padStart(2, '0')}`;
    setSelectedMonth(newMonth, user?.id);
  };

  const formattedMonthLabel = useMemo(() => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    const date = new Date(parseInt(yearStr, 10), parseInt(monthStr, 10) - 1, 1);
    return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }, [selectedMonth]);

  const currentMonthStr = useMemo(() => getCurrentMonthString(), []);
  const isPastMonth = selectedMonth < currentMonthStr;
  const isFutureMonth = selectedMonth > currentMonthStr;
  const isLocked = isPastMonth ? isMonthLocked(selectedMonth) : false;
  const unlockSecondsLeft = isPastMonth && !isLocked ? getUnlockRemainingSeconds(selectedMonth) : 0;

  // Real-time countdown timer for unlocked past months
  useEffect(() => {
    if (!isPastMonth || isLocked) {
      return;
    }
    const timer = setInterval(() => {
      const remaining = getUnlockRemainingSeconds(selectedMonth);
      if (remaining <= 0) {
        lockMonth(selectedMonth);
      } else {
        setLockTick((t) => t + 1);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [selectedMonth, isPastMonth, isLocked, getUnlockRemainingSeconds, lockMonth]);

  const handleToggleLock = () => {
    if (isLocked) {
      setUnlockModalVisible(true);
    } else {
      Alert.alert(
        'Lock Month?',
        `Re-lock ${formattedMonthLabel} now? No further transactions or edits can be made without entering the security code.`,
        [
          { text: 'Keep Unlocked', style: 'cancel' },
          {
            text: 'Lock Now',
            style: 'destructive',
            onPress: () => {
              lockMonth(selectedMonth);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            },
          },
        ]
      );
    }
  };

  const activeSnapshot = useMemo(() => {
    if (!isPastMonth || !isLocked) return null;
    return monthlySnapshots.find((s) => s.month === selectedMonth) || null;
  }, [isPastMonth, isLocked, monthlySnapshots, selectedMonth]);

  useEffect(() => {
    if (!isPastMonth || !isLocked) return;
    const lockStatus = getMonthLockStatus(selectedMonth);
    if (!activeSnapshot || (!activeSnapshot.is_finalized && lockStatus.isFullyClosed)) {
      ensureMonthlySnapshot(selectedMonth).catch(() => {});
    }
  }, [isPastMonth, isLocked, selectedMonth, activeSnapshot, ensureMonthlySnapshot]);

  // Calculations for Net Worth Formula (Frozen snapshot if locked past month, else historical/live):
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

  const spendingFilter = useMemo<SpendingExclusionFilter>(
    () => ({
      excludedCategories: excludedSpendingCategories,
      excludedTxIds: excludedSpendingTxIds,
    }),
    [excludedSpendingCategories, excludedSpendingTxIds]
  );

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

  // 1. Liquid Assets: SUM(all bank accounts + cash) for Money Sources card, plus Net Worth subset
  const liquidAccounts = effectiveAccounts.filter(
    (a) => a.type === 'bank' || a.type === 'cash'
  );
  const liquidTotal = liquidAccounts.reduce(
    (sum, a) => sum + getEffectiveAccountBalance(a),
    0
  );
  const netWorthAccounts = useMemo(
    () => filterAccountsForNetWorth(effectiveAccounts, netWorthFilter),
    [effectiveAccounts, netWorthFilter]
  );
  const netWorthLiquidTotal = useMemo(
    () =>
      netWorthAccounts
        .filter((a) => a.type === 'bank' || a.type === 'cash')
        .reduce((sum, a) => sum + getEffectiveAccountBalance(a), 0),
    [netWorthAccounts]
  );

  // 2. Lent & Borrowed (Frozen snapshot if locked past month, else getHistoricalBorrows)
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

  const lentPeople = new Set<string>();
  const borrowedPeople = new Set<string>();
  let totalLentPaise = 0;
  let totalBorrowedPaise = 0;

  effectiveBorrows.forEach((b) => {
    const { type, displayName } = parseBorrowDetails(b, transactions);
    const personKey = (displayName || b.person_name || '').trim().toLowerCase();
    const amtPaise = toPaise(Number(b.amount || 0));
    if (type === 'borrowed') {
      totalBorrowedPaise += amtPaise;
      borrowedPeople.add(personKey || b.id);
    } else {
      totalLentPaise += amtPaise;
      lentPeople.add(personKey || b.id);
    }
  });

  const totalLent = fromPaise(totalLentPaise);
  const totalBorrowed = fromPaise(totalBorrowedPaise);
  const netWorthLent = netWorthExcludeLent ? 0 : totalLent;
  const netWorthBorrowed = netWorthExcludeBorrowed ? 0 : totalBorrowed;
  const pendingLentCount = lentPeople.size;
  const pendingBorrowedCount = borrowedPeople.size;

  // 3. Credit Card Accounts calculations (full for Money Sources, filtered for Net Worth)
  const creditAccounts = useMemo(() => {
    return effectiveAccounts.filter((a) => a.type === 'credit_card');
  }, [effectiveAccounts]);
  const totalCreditLimit = creditAccounts.reduce(
    (sum, a) => sum + Number(a.credit_limit || 0),
    0
  );
  // Outstanding debt owed to credit cards (negative balance represents dues)
  const totalCreditDebt = creditAccounts.reduce(
    (sum, a) => sum + Math.abs(Math.min(0, getEffectiveAccountBalance(a))),
    0
  );

  const netWorthCreditAccounts = useMemo(
    () => netWorthAccounts.filter((a) => a.type === 'credit_card'),
    [netWorthAccounts]
  );
  const netWorthCreditLimit = netWorthCreditAccounts.reduce(
    (sum, a) => sum + Number(a.credit_limit || 0),
    0
  );
  const netWorthCreditDebt = netWorthCreditAccounts.reduce(
    (sum, a) => sum + Math.abs(Math.min(0, getEffectiveAccountBalance(a))),
    0
  );
  const netWorthAvailCredit = Math.max(0, netWorthCreditLimit - netWorthCreditDebt);

  // Credit card cycle dues split (Billed Dues + Unbilled Dues) for included Net Worth cards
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

  // Net Worth: Liquid (Bank + Cash) + Lent - Borrowed - Credit Card Dues (honoring user Net Worth selection)
  const fullNetWorth = useMemo(() => {
    if (isFutureMonth) {
      return 0;
    }
    if (isPastMonth && activeSnapshot) {
      return calculateSnapshotNetWorth(activeSnapshot, netWorthFilter);
    }
    if (isPastMonth) {
      return calculateHistoricalNetWorth(
        accounts,
        [],
        transactions,
        selectedMonth,
        loans,
        loanPayments,
        netWorthFilter
      );
    }
    return calculateNetWorth(accounts, [], transactions, loans, loanPayments, netWorthFilter);
  }, [accounts, transactions, selectedMonth, isPastMonth, isFutureMonth, loans, loanPayments, activeSnapshot, netWorthFilter]);

  const formattedNetWorth = fullNetWorth < 0
    ? `−₹${Math.abs(fullNetWorth).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
    : `₹${fullNetWorth.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

  // Previous month string (YYYY-MM) for Net Worth delta indicator
  const previousMonthStr = useMemo(() => {
    const [yStr, mStr] = selectedMonth.split('-');
    const y = parseInt(yStr, 10);
    const m = parseInt(mStr, 10);
    if (!y || !m) return null;
    let prevY = y;
    let prevM = m - 1;
    if (prevM === 0) {
      prevM = 12;
      prevY -= 1;
    }
    return `${prevY}-${String(prevM).padStart(2, '0')}`;
  }, [selectedMonth]);

  const previousMonthLabel = useMemo(() => {
    if (!previousMonthStr) return '';
    const [yStr, mStr] = previousMonthStr.split('-');
    const m = parseInt(mStr, 10);
    const date = new Date(parseInt(yStr, 10), m - 1, 1);
    return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }, [previousMonthStr]);

  // Net Worth delta comparing current/selected month closing against previous month's closing net worth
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
    return {
      diff,
      pct,
      prevNetWorth,
    };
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

  // Live monthly expenses excluding internal transfers, excluded categories & excluded transactions
  const totalActualOperatingExpenses = spendingBreakdown.includedExpenseTotal;
  const excludedSpendingTotal = spendingBreakdown.excludedTotal;
  const excludedSpendingCategoryNames = spendingBreakdown.excludedCategoryNames;
  const excludedSpendingTxCount = spendingBreakdown.excludedTxCount;

  // This Month's Budget
  const overallBudget =
    budgetSummaries.find((b) => b.category === null) || budgetSummaries[0] || null;

  const budgetSpent = totalActualOperatingExpenses;
  const budgetLimit = overallBudget ? Number(overallBudget.monthly_limit) : 0;
  const budgetRemaining = budgetLimit > 0 ? Math.max(0, budgetLimit - budgetSpent) : 0;
  const budgetPct = budgetLimit > 0
    ? Math.min(budgetSpent / budgetLimit, 1)
    : 0;

  const budgetColor =
    budgetPct >= 1 ? colors.warning : budgetPct > 0.8 ? colors.warning : accent.hex;

  // Category spending for selected month (respecting excluded categories & per-tx exclusions)
  const categorySpendingMap = spendingBreakdown.categorySpendingMap;

  // Max spend for category progress relative calculation
  const maxCategorySpend = useMemo(() => {
    const vals = Object.values(categorySpendingMap);
    return Math.max(1, ...vals);
  }, [categorySpendingMap]);

  // Dynamic display categories: hides excluded categories unless "Show Excluded" is toggled on,
  // preserves user/master order for active (>0) categories, and sequences ₹0 categories to bottom
  const displayCategories = useMemo(() => {
    const set = new Set<string>();
    const list: string[] = [];
    const addCat = (c?: string | null) => {
      if (!c) return;
      const clean = c.trim();
      if (!clean || isReservedTransferCategory(clean) || clean === 'Overall Budget') return;
      if (
        !showExcludedSpending &&
        isCategoryExcludedFromSpending(clean, excludedSpendingCategories)
      ) {
        return;
      }
      const lower = clean.toLowerCase();
      if (!set.has(lower)) {
        set.add(lower);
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
      if ((categorySpendingMap[cat] || 0) > 0) {
        nonZero.push(cat);
      } else {
        zero.push(cat);
      }
    });
    return [...nonZero, ...zero];
  }, [categories, categorySpendingMap, budgetSummaries, showExcludedSpending, excludedSpendingCategories]);

  // Data formatted specifically for the CategoryDonutChart (only categories with spend > 0)
  // Iterates displayCategories to strictly preserve the user-configured category ordering
  const { categoryChartData, totalCategoryExpenses } = useMemo(() => {
    let total = 0;
    const items: CategoryChartItem[] = [];
    const usedColors = new Set<string>();

    displayCategories.forEach((cat) => {
      const amt = categorySpendingMap[cat] || 0;
      if (amt > 0 && !isReservedTransferCategory(cat)) {
        total += amt;
        let color = getCategoryToken(cat).color;

        // If this color is already in use by another category in this chart, pick an unused fallback color
        if (usedColors.has(color.toLowerCase())) {
          const alternate = DYNAMIC_CATEGORY_PALETTE.find((c) => !usedColors.has(c.toLowerCase()));
          if (alternate) {
            color = alternate;
          }
        }
        usedColors.add(color.toLowerCase());

        items.push({
          category: cat,
          amount: amt,
          color,
        });
      }
    });
    return {
      categoryChartData: items,
      totalCategoryExpenses: total,
    };
  }, [displayCategories, categorySpendingMap]);

  // Map category name to its exact color in CategoryDonutChart
  const categoryColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    categoryChartData.forEach((item) => {
      map[item.category.toLowerCase()] = item.color;
    });
    return map;
  }, [categoryChartData]);

  // Monthly income per category for Manage Categories ("Received this month", excludes internal transfers)
  const incomeCategoryMap = useMemo(() => {
    const map: Record<string, number> = {};
    const canonicalByLower: Record<string, string> = {};

    incomeCategories
      .filter((cat) => !isReservedTransferCategory(cat))
      .forEach((cat) => {
        const clean = cat.trim();
        map[clean] = 0;
        canonicalByLower[clean.toLowerCase()] = clean;
      });

    transactions.forEach((tx) => {
      if (tx.type !== 'income' || isInternalTransferTx(tx) || !tx.date.startsWith(selectedMonth)) {
        return;
      }
      const amt = Number(tx.amount || 0);
      if (amt <= 0) return;
      const rawCat = (tx.category || 'Other').trim();
      const key = canonicalByLower[rawCat.toLowerCase()] || rawCat;
      map[key] = (map[key] || 0) + amt;
    });

    return map;
  }, [incomeCategories, transactions, selectedMonth]);

  // Month transactions and distinct categories for gating & overview
  const monthTransactions = useMemo(() => {
    return transactions.filter(
      (t) => t.date && t.date.startsWith(selectedMonth)
    );
  }, [transactions, selectedMonth]);

  const distinctCategoriesCount = useMemo(() => {
    const set = new Set<string>();
    monthTransactions.forEach((t) => {
      if (t.category && t.category.trim()) {
        set.add(t.category.trim());
      }
    });
    return set.size;
  }, [monthTransactions]);

  // Concrete trigger gate: At least 5 transactions AND at least 2 distinct categories
  const isAiOverviewGated = monthTransactions.length < 5 || distinctCategoriesCount < 2;

  const handleGenerateAiOverview = async () => {
    // 1. Concrete deterministic trigger gate BEFORE calling Gemini
    if (isAiOverviewGated) {
      return;
    }

    if (!hasGeminiApiKey) {
      Alert.alert(
        'Gemini Key Required',
        'Set up your free AI key in Settings to unlock AI spending summaries.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Go to Settings',
            onPress: () => navigation.navigate('Settings'),
          },
        ]
      );
      return;
    }

    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setIsGeneratingAiOverview(true);
      setAiOverviewError(null);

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

      // Top 5 categories with percentages
      const topCategories = Object.entries(categoryMap)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([cat, amt]) => ({
          category: cat,
          amount: amt,
          percentOfTotal: totalExpense > 0 ? Math.round((amt / totalExpense) * 100) : 0,
        }));

      const isHistorical = isPastMonth || isLocked;

      // Days remaining in month (only for active in-progress month)
      let daysRemainingInMonth: number | null = null;
      if (!isHistorical) {
        const today = new Date();
        const currentYear = today.getFullYear();
        const currentMonthNum = today.getMonth() + 1;
        const [selYear, selMonth] = selectedMonth.split('-').map(Number);
        if (selYear === currentYear && selMonth === currentMonthNum) {
          const daysInMonth = new Date(selYear, selMonth, 0).getDate();
          daysRemainingInMonth = Math.max(0, daysInMonth - today.getDate());
        }
      }

      // Check credit limit & debt across included Net Worth credit cards
      const totalDebtObligations = netWorthBorrowed + netWorthCreditDebt;
      const debtToLiquidityRatioPercent = netWorthLiquidTotal > 0
        ? Math.round((totalDebtObligations / netWorthLiquidTotal) * 100)
        : totalDebtObligations > 0 ? 999 : 0;

      // Construct compact summary with comprehensive financial health & balance sheet data
      const compactSummary: Record<string, any> = {
        month: formattedMonthLabel,
        currency: 'INR (₹)',
        currencySymbol: '₹',
        isHistorical,
        periodStatus: isHistorical
          ? `Historical closed and finalized period for ${formattedMonthLabel}`
          : `Active in-progress period for ${formattedMonthLabel}`,
        // Cashflow
        totalIncome,
        totalExpense,
        netSavings: totalIncome - totalExpense,
        transactionCount: monthTransactions.length,
        distinctCategoriesCount,
        topSpendingCategories: topCategories,
        // Balance Sheet & Solvency Health
        netWorth: fullNetWorth,
        liquidCashAndBank: netWorthLiquidTotal,
        receivablesLent: netWorthLent,
        pendingLentCount: netWorthExcludeLent ? 0 : pendingLentCount,
        liabilitiesBorrowed: netWorthBorrowed,
        pendingBorrowedCount: netWorthExcludeBorrowed ? 0 : pendingBorrowedCount,
        creditCardTotalDebt: netWorthCreditDebt,
        creditCardBilledDue: netWorthCreditCycleDues.billedDues,
        creditCardUnbilledDue: netWorthCreditCycleDues.unbilledDues,
        totalOutstandingDebts: totalDebtObligations,
        debtToLiquidityRatioPercent,
        ...(daysRemainingInMonth !== null ? { daysRemainingInMonth } : {}),
        ...(netWorthCreditLimit > 0
          ? {
              creditCardUtilizationPercent: Math.round((netWorthCreditDebt / netWorthCreditLimit) * 100),
              creditLimit: netWorthCreditLimit,
              availableCredit: netWorthAvailCredit,
            }
          : {}),
      };

      // STRICT: Omit budget-variance data entirely if no budget is set!
      if (budgetLimit > 0) {
        compactSummary.budgetLimit = budgetLimit;
        compactSummary.budgetSpent = budgetSpent;
        compactSummary.budgetRemaining = budgetLimit - budgetSpent;
        compactSummary.budgetPercentUsed = Math.round((budgetSpent / budgetLimit) * 100);
      }

      const res = await getSpendingOverviewWithGemini(compactSummary);
      setIsGeneratingAiOverview(false);

      if (res.success && res.data) {
        setAiOverviewText(res.data);
        const nowIso = new Date().toISOString();
        setAiOverviewTimestamp(nowIso);
        await saveAiOverview(selectedMonth, res.data, nowIso);
      } else {
        if (res.error === 'INSUFFICIENT_DATA') {
          setAiOverviewError(res.message || 'Log a few more transactions this month to unlock an overview');
        } else if (res.error === 'MISSING_KEY') {
          Alert.alert(
            'Gemini Key Required',
            'Set up your AI key in Settings to use this feature.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Go to Settings', onPress: () => navigation.navigate('Settings') },
            ]
          );
        } else if (res.error === 'INVALID_KEY') {
          Alert.alert(
            'Invalid API Key',
            res.message || 'Please check your Gemini key in Settings.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Go to Settings', onPress: () => navigation.navigate('Settings') },
            ]
          );
        } else if (res.error === 'RATE_LIMIT') {
          setAiOverviewError('Rate limit exceeded. Please wait a minute before trying again.');
        } else {
          setAiOverviewError(res.message || 'Failed to generate AI overview.');
        }
      }
    } catch (err: any) {
      setIsGeneratingAiOverview(false);
      setAiOverviewError(err?.message || 'Failed to generate AI overview.');
    }
  };

  // Helper to parse preset & custom name from an account
  const parseAccountDetails = (acc: Account) => {
    const raw = acc.name?.trim() || '';
    if (acc.type === 'bank') {
      if (raw.includes('•')) {
        const parts = raw.split('•').map((s) => s.trim());
        const match = BANK_PRESETS.find((p) => p.code.toLowerCase() === parts[0].toLowerCase());
        return {
          preset: match ? match.code : parts[0],
          customName: parts.slice(1).join(' • '),
        };
      }
      const directMatch = BANK_PRESETS.find((p) => p.code.toLowerCase() === raw.toLowerCase());
      if (directMatch) {
        return { preset: directMatch.code, customName: '' };
      }
      return { preset: acc.bank_preset || null, customName: raw };
    }
    if (acc.type === 'credit_card') {
      if (raw.includes('•')) {
        const parts = raw.split('•').map((s) => s.trim());
        const match = CARD_ISSUERS.find((i) => i.code.toLowerCase() === parts[0].toLowerCase());
        return {
          issuer: match ? match.code : parts[0],
          customName: parts.slice(1).join(' • '),
        };
      }
      const directMatch = CARD_ISSUERS.find((i) => i.code.toLowerCase() === raw.toLowerCase());
      if (directMatch) {
        return { issuer: directMatch.code, customName: '' };
      }
      return { issuer: acc.card_issuer || null, customName: raw };
    }
    return { preset: null, issuer: null, customName: raw };
  };

  // Account display formatting: Preset shortcut first, then source name (e.g. SBI • Salary A/c or just SBI)
  const getAccountDisplay = (acc: Account) => {
    const rawName = acc.name?.trim();

    if (acc.type === 'bank') {
      const parsed = parseAccountDetails(acc);
      const preset = acc.bank_preset && acc.bank_preset !== 'Custom' ? acc.bank_preset : parsed.preset;
      const subName = parsed.customName;
      if (preset && subName) {
        return { title: `${preset} • ${subName}`, subtitle: 'Bank Account' };
      } else if (preset) {
        return { title: preset, subtitle: 'Bank Account' };
      }
      return { title: rawName || 'Bank Account', subtitle: 'Bank Account' };
    }

    if (acc.type === 'credit_card') {
      const parsed = parseAccountDetails(acc);
      const issuer = acc.card_issuer && acc.card_issuer !== 'Custom' ? acc.card_issuer : parsed.issuer;
      const subName = parsed.customName;
      if (issuer && subName) {
        return { title: `${issuer} • ${subName}`, subtitle: 'Credit Card' };
      } else if (issuer) {
        return { title: issuer, subtitle: 'Credit Card' };
      }
      return { title: rawName || 'Credit Card', subtitle: 'Credit Card' };
    }

    // Cash
    return { title: rawName || 'Cash Wallet', subtitle: 'Cash Wallet' };
  };

  // Handle Save or Edit Source
  const handleOpenEditSource = (account?: Account) => {
    if (account) {
      setEditingAccount(account);
      const parsed = parseAccountDetails(account);
      setEditName(parsed.customName || account.name || '');
      setEditType(account.type);
      setEditBankPreset(((account.bank_preset || parsed.preset || (parsed.customName ? 'Custom' : 'SBI')) as BankPresetCode));
      setEditCardIssuer(((account.card_issuer || parsed.issuer || (parsed.customName ? 'Custom' : 'HDFC')) as CreditCardIssuerCode));
      setEditCustomColor(account.custom_color || CUSTOM_COLORS[0]);
      setEditCustomIcon(
        (account.custom_icon as any) ||
          (account.type === 'credit_card'
            ? 'card-outline'
            : account.type === 'cash'
            ? 'wallet-outline'
            : 'business-outline')
      );
      if (account.type === 'credit_card') {
        const outstanding = Math.abs(Math.min(0, Number(account.current_balance || 0)));
        setEditBalance(outstanding > 0 ? String(outstanding) : '');
      } else {
        const bal = Number(account.current_balance || 0);
        setEditBalance(bal !== 0 ? String(bal) : '');
      }
      setEditCreditLimit(account.credit_limit ? String(account.credit_limit) : '');
      setEditBillingCycleDay(account.billing_cycle_day ? String(account.billing_cycle_day) : '');
      setEditPaymentDueDay(account.payment_due_day ? String(account.payment_due_day) : '');
      setEditCurrentStatementBilledDue(
        account.current_statement_billed_due !== undefined && account.current_statement_billed_due !== null
          ? String(account.current_statement_billed_due)
          : ''
      );
      setEditIncludeInNetWorth(!netWorthExcludedAccountIds.includes(account.id));
      setIsAddingNewSource(false);
    } else {
      setEditingAccount(null);
      setEditName('');
      setEditType('bank');
      setEditBankPreset('SBI');
      setEditCardIssuer('HDFC');
      setEditCustomColor(CUSTOM_COLORS[0]);
      setEditCustomIcon('business-outline');
      setEditBalance('');
      setEditCreditLimit('');
      setEditBillingCycleDay('');
      setEditPaymentDueDay('');
      setEditCurrentStatementBilledDue('');
      setEditIncludeInNetWorth(true);
      setIsAddingNewSource(true);
    }
    setTimeout(() => {
      sourceModalScrollRef.current?.scrollTo({ y: 0, animated: false });
    }, 50);
  };

  const handleOpenPayBill = (card: Account) => {
    setPayingCard(card);
    const dues = calculateCreditCardCycleDues(card, transactions);
    const suggested = dues.isSplitActive && dues.billedDues > 0 ? dues.billedDues : dues.totalDues;
    setPayAmount(suggested > 0 ? String(suggested) : '');
    const defaultSource = liquidAccounts.find((a) => a.type === 'bank') || liquidAccounts[0];
    setPaySourceAccountId(defaultSource?.id || '');
    setPayBillModalVisible(true);
  };

  const handleConfirmPayBill = async () => {
    if (!user || !payingCard || !paySourceAccountId) return;
    const numAmount = parseFloat(payAmount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setInlineError('Please enter a valid bill payment amount');
      return;
    }
    setIsPayingBill(true);
    const res = await payCreditCardBill(
      payingCard.id,
      paySourceAccountId,
      numAmount,
      user.id
    );
    setIsPayingBill(false);
    if (res.success) {
      setPayBillModalVisible(false);
      setPayingCard(null);
    }
  };


  const handleSaveCategory = async () => {
    const trimmed = categoryInputValue.trim();
    if (!trimmed) return;

    if (manageCategoryTab === 'income') {
      if (editingCategory) {
        await updateIncomeCategory(editingCategory, trimmed);
      } else {
        addIncomeCategory(trimmed);
      }
    } else {
      if (editingCategory) {
        await updateCategory(editingCategory, trimmed);
      } else {
        addCategory(trimmed);
      }
    }

    setCategoryInputValue('');
    setEditingCategory(null);
    setShowAddCategoryInput(false);
  };

  const handleStartEditCategory = (cat: string) => {
    setEditingCategory(cat);
    setCategoryInputValue(cat);
    setShowAddCategoryInput(true);
  };

  const handleCancelCategoryInput = () => {
    setCategoryInputValue('');
    setEditingCategory(null);
    setShowAddCategoryInput(false);
  };

  const handleConfirmDeleteCategory = async () => {
    if (categoryDeleteTarget) {
      const target = categoryDeleteTarget;
      setCategoryDeleteTarget(null);
      if (manageCategoryTab === 'income') {
        await removeIncomeCategory(target);
      } else {
        await removeCategory(target);
      }
    }
  };

  const handleOpenDeleteAccount = (acc: Account) => {
    setDeleteTargetAccount(acc);
  };

  const handleConfirmDeleteAccount = async () => {
    if (!deleteTargetAccount) return;
    setIsDeletingSource(true);
    await deleteAccountOptimistic(deleteTargetAccount.id);
    setIsDeletingSource(false);
    setDeleteTargetAccount(null);
    if (editingAccount?.id === deleteTargetAccount.id) {
      setEditingAccount(null);
      setIsAddingNewSource(false);
    }
  };

  const handleSaveSource = async () => {
    if (!user || isSavingSource) return;
    Keyboard.dismiss();

    let finalName = editName.trim();
    if (editType === 'bank') {
      if (editBankPreset !== 'Custom') {
        finalName = editName.trim() && editName.trim().toLowerCase() !== editBankPreset.toLowerCase()
          ? `${editBankPreset} • ${editName.trim()}`
          : editBankPreset;
      } else {
        finalName = editName.trim() || 'Bank Account';
      }
    } else if (editType === 'credit_card') {
      if (editCardIssuer !== 'Custom') {
        finalName = editName.trim() && editName.trim().toLowerCase() !== editCardIssuer.toLowerCase()
          ? `${editCardIssuer} • ${editName.trim()}`
          : editCardIssuer;
      } else {
        finalName = editName.trim() || 'Credit Card';
      }
    } else {
      finalName = editName.trim() || 'Cash Wallet';
    }

    const rawVal = parseFloat(editBalance) || 0;
    const parsedBalance = editType === 'credit_card' ? -Math.abs(rawVal) : rawVal;
    const parsedLimit = editCreditLimit ? parseFloat(editCreditLimit) || null : null;
    const parsedBillingDay = editType === 'credit_card' && editBillingCycleDay
      ? Math.min(31, Math.max(1, parseInt(editBillingCycleDay, 10) || 1))
      : null;
    const parsedDueDay = editType === 'credit_card' && editPaymentDueDay
      ? Math.min(31, Math.max(1, parseInt(editPaymentDueDay, 10) || 1))
      : null;
    const parsedBilledDue = editType === 'credit_card' && editCurrentStatementBilledDue.trim()
      ? Math.max(0, parseFloat(editCurrentStatementBilledDue) || 0)
      : null;

    setIsSavingSource(true);
    try {
      if (isAddingNewSource) {
        const res = await createAccountOptimistic({
          user_id: user.id,
          name: finalName,
          type: editType,
          current_balance: parsedBalance,
          credit_limit: parsedLimit,
          billing_cycle_day: parsedBillingDay,
          payment_due_day: parsedDueDay,
          current_statement_billed_due: parsedBilledDue,
          bank_preset: editType === 'bank' ? editBankPreset : null,
          card_issuer: editType === 'credit_card' ? editCardIssuer : null,
          custom_color:
            (editType === 'bank' && editBankPreset === 'Custom') ||
            (editType === 'credit_card' && editCardIssuer === 'Custom')
              ? editCustomColor
              : null,
          custom_icon:
            (editType === 'bank' && editBankPreset === 'Custom') ||
            (editType === 'credit_card' && editCardIssuer === 'Custom')
              ? editCustomIcon
              : null,
        });

        if (!res.success && res.error) {
          Alert.alert('Save Failed', res.error);
        } else {
          if (res.account && !editIncludeInNetWorth) {
            setAccountIncludedInNetWorth(res.account.id, false);
          }
          setEditingAccount(null);
          setIsAddingNewSource(false);
        }
      } else if (editingAccount) {
        // Metadata-only update (balance is managed via Balance Calibration on Account Details)
        const res = await updateAccountOptimistic(editingAccount.id, {
          name: finalName,
          type: editType,
          credit_limit: parsedLimit,
          billing_cycle_day: parsedBillingDay,
          payment_due_day: parsedDueDay,
          current_statement_billed_due: parsedBilledDue,
          bank_preset: editType === 'bank' ? editBankPreset : null,
          card_issuer: editType === 'credit_card' ? editCardIssuer : null,
          custom_color:
            (editType === 'bank' && editBankPreset === 'Custom') ||
            (editType === 'credit_card' && editCardIssuer === 'Custom')
              ? editCustomColor
              : null,
          custom_icon:
            (editType === 'bank' && editBankPreset === 'Custom') ||
            (editType === 'credit_card' && editCardIssuer === 'Custom')
              ? editCustomIcon
              : null,
        });

        if (!res.success && res.error) {
          Alert.alert('Update Failed', res.error);
        } else {
          setAccountIncludedInNetWorth(editingAccount.id, editIncludeInNetWorth);
          setEditingAccount(null);
          setIsAddingNewSource(false);
        }
      }
    } finally {
      setIsSavingSource(false);
    }
  };

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top }]}>
      {/* 1. Top Bar */}
      <View style={styles.topBar}>
        <View>
          <Text style={styles.appGreeting}>Welcome back</Text>
        </View>

        <TouchableOpacity
          onPress={() => navigation.navigate('Profile')}
          style={[
            styles.profileHeaderPill,
            {
              backgroundColor: colors.surfaceLight,
              borderColor: colors.border,
            },
          ]}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          activeOpacity={0.7}
        >
          {userAvatarUrl ? (
            <Image source={{ uri: userAvatarUrl }} style={styles.profileHeaderAvatar} />
          ) : (
            <View style={[styles.profileHeaderFallbackAvatar, { backgroundColor: accent.hex + '22' }]}>
              <Ionicons name="person" size={13} color={accent.hex} />
            </View>
          )}
          <Text style={[styles.profileHeaderName, { color: colors.textPrimary }]} numberOfLines={1}>
            {userFirstName}
          </Text>
          <Ionicons name="chevron-forward" size={12} color={colors.textMuted} />
        </TouchableOpacity>
      </View>

      {/* 2. Fixed Month Selector (Capsule with transparent area around it) */}
      <View style={styles.monthSelectorContainer}>
        <View style={styles.monthSelectorCapsule}>
          <TouchableOpacity
            onPress={handlePrevMonth}
            style={styles.arrowBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="chevron-back" size={18} color={accent.hex} />
          </TouchableOpacity>

          <View style={styles.capsuleCenterRow}>
            <Text style={styles.monthLabelText}>{formattedMonthLabel}</Text>
            {isPastMonth && (
              <TouchableOpacity
                onPress={handleToggleLock}
                style={[
                  styles.capsuleLockBadge,
                  isLocked ? styles.capsuleLockBadgeLocked : styles.capsuleLockBadgeUnlocked,
                ]}
                hitSlop={{ top: 8, bottom: 8, left: 6, right: 8 }}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={isLocked ? 'lock-closed' : 'lock-open'}
                  size={12}
                  color={isLocked ? colors.textMuted : accent.hex}
                />
                {!isLocked && (
                  <Text style={[styles.capsuleLockTimerText, { color: accent.hex }]}>
                    {Math.max(1, Math.ceil(unlockSecondsLeft / 60))}m
                  </Text>
                )}
              </TouchableOpacity>
            )}
            {isFutureMonth && (
              <View style={[styles.capsuleLockBadge, styles.capsuleLockBadgeLocked]}>
                <Ionicons name="time-outline" size={12} color={colors.textMuted} />
                <Text style={[styles.capsuleLockTimerText, { color: colors.textMuted }]}>
                  UPCOMING
                </Text>
              </View>
            )}
          </View>

          <TouchableOpacity
            onPress={handleNextMonth}
            style={styles.arrowBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="chevron-forward" size={18} color={accent.hex} />
          </TouchableOpacity>
        </View>

        {selectedMonth !== currentMonthStr && (
          <TouchableOpacity
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              setSelectedMonth(currentMonthStr, user?.id);
            }}
            style={[
              styles.returnCurrentMonthBtn,
              { borderColor: accent.hex + '44', backgroundColor: colors.surface },
            ]}
            activeOpacity={0.7}
            hitSlop={{ top: 6, bottom: 6, left: 10, right: 10 }}
          >
            <Ionicons name="arrow-undo-outline" size={12} color={accent.hex} />
            <Text style={[styles.returnCurrentMonthText, { color: accent.hex }]}>
              Return to Current Month
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <InlineError message={inlineError} onDismiss={() => setInlineError(null)} />

      <View style={styles.scrollWrapper}>
        <LinearGradient
          colors={[colors.background, 'transparent']}
          style={styles.topFadeGradient}
          pointerEvents="none"
        />
        <ScrollView
          ref={mainScrollRef}
          onScrollBeginDrag={() => {
            pendingScrollDeadlineRef.current = 0;
          }}
          contentContainerStyle={[styles.scrollContent, { paddingBottom: 110 }]}
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          decelerationRate="normal"
          overScrollMode="never"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={accent.hex}
              colors={[accent.hex]}
            />
          }
        >
        {/* 3. TOTAL NET WORTH Card */}
        <View style={styles.netWorthCard}>
          <View style={styles.netWorthHeader}>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                  <Text style={styles.netWorthEyebrow}>Total Net Worth</Text>
                  {isPastMonth && (
                    <View style={styles.historicalSnapshotPill}>
                      <Text style={styles.historicalSnapshotText}>CLOSING SNAPSHOT</Text>
                    </View>
                  )}
                  {isFutureMonth && (
                    <View style={[styles.historicalSnapshotPill, { backgroundColor: colors.border }]}>
                      <Text style={[styles.historicalSnapshotText, { color: colors.textMuted }]}>UPCOMING</Text>
                    </View>
                  )}
                </View>
                <TouchableOpacity
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    setNetWorthCustomizeVisible(true);
                  }}
                  style={[
                    styles.netWorthCustomizeBtn,
                    {
                      backgroundColor: hasNetWorthFilter ? accent.hex + '16' : colors.surfaceLight,
                      borderColor: hasNetWorthFilter ? accent.hex + '55' : colors.border,
                      paddingHorizontal: hasNetWorthFilter ? 8 : 0,
                      width: hasNetWorthFilter ? undefined : 26,
                    },
                  ]}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  activeOpacity={0.75}
                  accessibilityLabel="Customize Net Worth sources"
                >
                  <Ionicons
                    name={hasNetWorthFilter ? 'eye-off-outline' : 'options-outline'}
                    size={13}
                    color={hasNetWorthFilter ? accent.hex : colors.textSecondary}
                  />
                  {netWorthExcludedCount > 0 && (
                    <Text style={[styles.netWorthCustomizeBtnText, { color: accent.hex }]}>
                      {netWorthExcludedCount} hidden
                    </Text>
                  )}
                </TouchableOpacity>
              </View>

              {/* Hero Amount with colored arrow and (i) details button */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                <Text
                  style={[
                    styles.netWorthHeroNumber,
                    TYPOGRAPHY.heroNumber,
                    { color: colors.textPrimary },
                  ]}
                >
                  {formattedNetWorth}
                </Text>
                {netWorthDelta && !isFutureMonth && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <AnimatedTrendArrow
                      direction={
                        netWorthDelta.diff > 0
                          ? 'up'
                          : netWorthDelta.diff < 0
                          ? 'down'
                          : 'neutral'
                      }
                      size={24}
                      color={
                        netWorthDelta.diff > 0
                          ? colors.income
                          : netWorthDelta.diff < 0
                          ? colors.alert
                          : colors.textMuted
                      }
                      triggerKey={trendAnimationKey}
                      onPress={() => {
                        setShowNetWorthDeltaCallout((prev) => !prev);
                      }}
                    />
                    <TouchableOpacity
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        setShowNetWorthDeltaCallout((prev) => !prev);
                      }}
                      hitSlop={{ top: 10, bottom: 10, left: 8, right: 8 }}
                      style={styles.netWorthInfoBtn}
                      activeOpacity={0.7}
                    >
                      <Ionicons
                        name={showNetWorthDeltaCallout ? 'close-circle' : 'information-circle-outline'}
                        size={17}
                        color={showNetWorthDeltaCallout ? colors.textPrimary : colors.textMuted}
                      />
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              {/* Refined floating micro-callout card revealing previous month closing and delta */}
              {showNetWorthDeltaCallout && netWorthDelta && !isFutureMonth && (
                <TouchableOpacity
                  activeOpacity={0.9}
                  onPress={() => setShowNetWorthDeltaCallout(false)}
                  style={[
                    styles.netWorthCalloutCard,
                    {
                      backgroundColor: colors.surfaceLight,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={styles.netWorthCalloutHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View
                        style={[
                          styles.netWorthCalloutDot,
                          {
                            backgroundColor:
                              netWorthDelta.diff > 0
                                ? colors.success
                                : netWorthDelta.diff < 0
                                ? colors.alert
                                : colors.textMuted,
                          },
                        ]}
                      />
                      <Text
                        style={[
                          styles.netWorthCalloutTitle,
                          TYPOGRAPHY.tabularText,
                          {
                            color:
                              netWorthDelta.diff > 0
                                ? colors.success
                                : netWorthDelta.diff < 0
                                ? colors.alert
                                : colors.textPrimary,
                          },
                        ]}
                      >
                        {netWorthDelta.diff > 0 ? '+' : netWorthDelta.diff < 0 ? '−' : ''}₹
                        {Math.abs(netWorthDelta.diff).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                        {netWorthDelta.pct !== null
                          ? ` (${netWorthDelta.diff > 0 ? '+' : ''}${netWorthDelta.pct}%)`
                          : ''}
                      </Text>
                    </View>
                    <Ionicons name="close" size={13} color={colors.textMuted} />
                  </View>
                  <Text style={[styles.netWorthCalloutBody, { color: colors.textSecondary }]}>
                    Closing net worth was{' '}
                    <Text style={{ fontWeight: '700', color: colors.textPrimary }}>
                      ₹{netWorthDelta.prevNetWorth.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                    </Text>{' '}
                    at end of {previousMonthLabel || 'last month'}. Tap to dismiss.
                  </Text>
                </TouchableOpacity>
              )}

              {netWorthCreditLimit > 0 && !isFutureMonth && (
                <View style={[styles.availCreditPill, { borderColor: colors.border, marginTop: 8 }]}>
                  <Ionicons name="card-outline" size={12} color={accent.hex} />
                  <Text style={styles.availCreditText}>
                    Avail. Credit: ₹{netWorthAvailCredit.toLocaleString('en-IN', { maximumFractionDigits: 0 })} of ₹{netWorthCreditLimit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                </View>
              )}
            </View>
          </View>

          <View style={styles.netWorthDivider} />

          {/* Net Worth Breakdown Row (Honoring Net Worth source selection) */}
          <View style={styles.breakdownRow}>
            <View style={styles.breakdownItem}>
              <Text style={styles.breakdownLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
                Cash & Bank
              </Text>
              <Text style={[styles.breakdownValue, TYPOGRAPHY.tabularText]} numberOfLines={1} adjustsFontSizeToFit>
                ₹{netWorthLiquidTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.breakdownItem, netWorthExcludeLent && { opacity: 0.45 }]}
              onPress={() => navigation.navigate('Borrows')}
              activeOpacity={0.7}
            >
              <View style={styles.breakdownLabelRow}>
                <Text style={styles.breakdownLabel} numberOfLines={1}>Lent</Text>
                <Ionicons name="chevron-forward" size={10} color={colors.textMuted} />
              </View>
              <Text
                style={[
                  styles.breakdownValue,
                  TYPOGRAPHY.tabularText,
                  { color: netWorthLent > 0 ? colors.success : colors.textSecondary },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {netWorthExcludeLent
                  ? 'Hidden'
                  : netWorthLent > 0
                  ? `+₹${netWorthLent.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                  : '₹0'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.breakdownItem, netWorthExcludeBorrowed && { opacity: 0.45 }]}
              onPress={() => navigation.navigate('Borrows')}
              activeOpacity={0.7}
            >
              <View style={styles.breakdownLabelRow}>
                <Text style={styles.breakdownLabel} numberOfLines={1}>Borrowed</Text>
                <Ionicons name="chevron-forward" size={10} color={colors.textMuted} />
              </View>
              <Text
                style={[
                  styles.breakdownValue,
                  TYPOGRAPHY.tabularText,
                  { color: netWorthBorrowed > 0 ? colors.warning : colors.textSecondary },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {netWorthExcludeBorrowed
                  ? 'Hidden'
                  : netWorthBorrowed > 0
                  ? `−₹${netWorthBorrowed.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                  : '₹0'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.breakdownItem}
              onPress={() => {
                if (netWorthCreditAccounts.length > 0) {
                  navigation.navigate('AccountDetail', {
                    accountId: netWorthCreditAccounts[0].id,
                    selectedMonth,
                  });
                } else if (creditAccounts.length > 0) {
                  navigation.navigate('AccountDetail', {
                    accountId: creditAccounts[0].id,
                    selectedMonth,
                  });
                }
              }}
              activeOpacity={0.7}
            >
              <View style={styles.breakdownLabelRow}>
                <Text style={styles.breakdownLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
                  Card Dues
                </Text>
                {(netWorthCreditAccounts.length > 0 || creditAccounts.length > 0) && (
                  <Ionicons name="chevron-forward" size={10} color={colors.textMuted} />
                )}
              </View>
              <Text
                style={[
                  styles.breakdownValue,
                  TYPOGRAPHY.tabularText,
                  {
                    color:
                      (netWorthCreditCycleDues.billedDues > 0 || netWorthCreditCycleDues.unbilledDues > 0 || netWorthCreditCycleDues.totalDues > 0)
                        ? colors.warning
                        : colors.textSecondary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {netWorthCreditAccounts.length > 0
                  ? netWorthCreditCycleDues.isSplitActive
                    ? `₹${netWorthCreditCycleDues.billedDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })} + ₹${netWorthCreditCycleDues.unbilledDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                    : `₹${netWorthCreditCycleDues.totalDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                  : '₹0'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 4. This Month's Budget Card */}
        <View style={styles.card}>
          <View style={styles.cardHeaderWithAction}>
            <Text style={styles.cardHeaderLabel}>Monthly Budget</Text>
            {isPastMonth && isLocked ? (
              <View style={styles.budgetLockedTag}>
                <Ionicons name="lock-closed" size={11} color={colors.textMuted} />
                <Text style={styles.budgetLockedTagText}>LOCKED</Text>
              </View>
            ) : budgetLimit > 0 ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <EditButton
                  size={26}
                  iconSize={13}
                  onPress={() =>
                    navigation.navigate('Budgets', {
                      editCategory: 'Overall Budget',
                      currentLimit: String(budgetLimit),
                    })
                  }
                />
                <TouchableOpacity
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                    setDeleteBudgetModalVisible(true);
                  }}
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 7,
                    backgroundColor: colors.surfaceLight,
                    borderColor: colors.border,
                    borderWidth: 1,
                    justifyContent: 'center',
                    alignItems: 'center',
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
                >
                  <Ionicons name="trash-outline" size={13} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                onPress={() =>
                  navigation.navigate('Budgets', {
                    editCategory: 'Overall Budget',
                    currentLimit: '',
                  })
                }
              >
                <Text style={[styles.cardHeaderAction, { color: accent.hex }]}>+ Set</Text>
              </TouchableOpacity>
            )}
          </View>

          {budgetLimit > 0 ? (
            <View style={styles.budgetContent}>
              <Text style={styles.budgetStatusLine}>
                ₹{budgetSpent.toLocaleString('en-IN')} spent of ₹
                {budgetLimit.toLocaleString('en-IN')}
              </Text>

              <ProgressBar
                progress={budgetPct}
                color={budgetColor}
                style={styles.budgetProgressBar}
              />

              <View style={styles.budgetMetaRow}>
                <Text style={styles.budgetRemainingLabel}>
                  Remaining:{' '}
                  <Text
                    style={[
                      TYPOGRAPHY.tabularText,
                      { color: budgetRemaining > 0 ? accent.hex : colors.warning },
                    ]}
                  >
                    ₹{budgetRemaining.toLocaleString('en-IN')}
                  </Text>
                </Text>
                <Text
                  style={[
                    styles.budgetPercentText,
                    TYPOGRAPHY.tabularText,
                    { color: budgetColor },
                  ]}
                >
                  {Math.round(budgetPct * 100)}%
                </Text>
              </View>
              {excludedSpendingTotal > 0 && (
                <Text style={[styles.excludedHintSubtext, { color: colors.textMuted }]}>
                  Excludes ₹{excludedSpendingTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })} hidden spend
                </Text>
              )}
            </View>
          ) : (
            <View style={styles.emptyCardContent}>
              <Text style={styles.emptyCardText}>No budget configured for this month.</Text>
            </View>
          )}
        </View>

        {/* AI Spending Overview Card */}
        {showAiOverviewOnDashboard && (
          <View style={styles.card}>
            <View style={styles.cardHeaderWithAction}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, paddingRight: 8 }}>
                <Ionicons
                  name={isPastMonth || isLocked ? 'time-outline' : 'sparkles'}
                  size={14}
                  color={accent.hex}
                />
                <Text style={styles.cardHeaderLabel} numberOfLines={1}>
                  {isPastMonth || isLocked
                    ? `Historical summary for ${formattedMonthLabel}`
                    : 'Spending Overview'}
                </Text>
              </View>
              {!isAiOverviewGated && aiOverviewText && (
                <TouchableOpacity
                  onPress={handleGenerateAiOverview}
                  disabled={isGeneratingAiOverview}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                >
                  {isGeneratingAiOverview ? (
                    <ActivityIndicator size="small" color={accent.hex} />
                  ) : (
                    <>
                      <Ionicons name="reload-outline" size={13} color={accent.hex} />
                      <Text style={[styles.cardHeaderAction, { color: accent.hex }]}>Refresh</Text>
                    </>
                  )}
                </TouchableOpacity>
              )}
            </View>

            {isGeneratingAiOverview ? (
              <View style={styles.aiOverviewLoadingBox}>
                <ActivityIndicator size="small" color={accent.hex} />
                <Text style={styles.aiOverviewLoadingText}>
                  {isPastMonth || isLocked
                    ? `Synthesizing historical summary for ${formattedMonthLabel}...`
                    : `Analyzing your ${formattedMonthLabel} spending with Gemini AI...`}
                </Text>
              </View>
            ) : isAiOverviewGated ? (
              /* Distinct, clearly-worded empty state (not an error) */
              <View style={styles.aiOverviewGatedBox}>
                <View style={[styles.aiOverviewGatedIconBadge, { backgroundColor: colors.surfaceVariant }]}>
                  <Ionicons name="bar-chart-outline" size={20} color={colors.textSecondary} />
                </View>
                <Text style={[styles.aiOverviewGatedTitle, { color: colors.textPrimary }]}>
                  Log a few more transactions this month to unlock an overview
                </Text>
                <Text style={[styles.aiOverviewGatedSub, { color: colors.textMuted }]}>
                  Requires at least 5 transactions across 2 distinct categories (Currently {monthTransactions.length}/5 transactions • {distinctCategoriesCount}/2 categories)
                </Text>
              </View>
            ) : aiOverviewText ? (
              <View style={styles.aiOverviewContentBox}>
                {renderFormattedOverview(aiOverviewText, styles, colors, accent)}
                {aiOverviewTimestamp && (
                  <View style={styles.aiOverviewMetaRow}>
                    <Text style={styles.aiOverviewMetaText}>
                      Cached • Generated{' '}
                      {new Date(aiOverviewTimestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </Text>
                    <View style={[styles.byokTag, { borderColor: colors.border }]}>
                      <Text style={styles.byokTagText}>
                        {isPastMonth || isLocked ? 'CLOSED PERIOD' : 'BYOK GEMINI'}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            ) : (
              <View style={styles.aiOverviewEmptyBox}>
                <Text style={styles.aiOverviewEmptyDesc}>
                  {isPastMonth || isLocked
                    ? `Generate an official historical synthesis of your closed ${formattedMonthLabel} ledger.`
                    : `Get an on-demand, plain-language summary of your spending patterns and top categories for ${formattedMonthLabel}.`}
                </Text>
                <TactileButton
                  onPress={handleGenerateAiOverview}
                  style={[
                    styles.aiGenerateBtn,
                    { backgroundColor: colors.surfaceVariant, borderColor: colors.border },
                  ]}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="sparkles" size={14} color={accent.hex} />
                    <Text style={[styles.aiGenerateBtnText, { color: colors.textPrimary }]}>
                      {isPastMonth || isLocked ? 'Generate Historical Summary' : 'Generate AI Overview'}
                    </Text>
                  </View>
                </TactileButton>
              </View>
            )}

            {aiOverviewError && !isAiOverviewGated && (
              <View style={styles.aiOverviewErrorBox}>
                <Ionicons name="alert-circle-outline" size={14} color={colors.alert} />
                <Text style={styles.aiOverviewErrorText}>{aiOverviewError}</Text>
              </View>
            )}
          </View>
        )}

        {/* 5. Money Sources Card */}
        <View style={styles.card}>
          <View style={styles.cardHeaderWithAction}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={styles.cardHeaderLabel}>Money Sources</Text>
              {isPastMonth && (
                <View style={styles.historicalSnapshotPill}>
                  <Text style={styles.historicalSnapshotText}>CLOSING SNAPSHOT</Text>
                </View>
              )}
              {isFutureMonth && (
                <View style={[styles.historicalSnapshotPill, { backgroundColor: colors.border }]}>
                  <Text style={[styles.historicalSnapshotText, { color: colors.textMuted }]}>UPCOMING</Text>
                </View>
              )}
            </View>
            {isPastMonth || isFutureMonth ? null : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {accounts.length >= 2 && (
                  <TouchableOpacity
                    onPress={() =>
                      navigation.navigate('AddTransaction', { prefillMode: 'transfer' })
                    }
                    style={[
                      styles.moneySourcesTransferBtn,
                      {
                        borderColor: accent.hex + '55',
                        backgroundColor: accent.hex + '14',
                      },
                    ]}
                    activeOpacity={0.7}
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  >
                    <Ionicons name="swap-horizontal" size={12} color={accent.hex} />
                    <Text style={[styles.moneySourcesTransferBtnText, { color: accent.hex }]}>
                      Transfer
                    </Text>
                  </TouchableOpacity>
                )}
                <EditButton
                  size={26}
                  iconSize={13}
                  onPress={() => setSourcesManageVisible(true)}
                />
              </View>
            )}
          </View>

          <View style={styles.sourcesList}>
            {/* Section A: Liquid Funds (Cash & Bank) */}
            <View style={styles.sourceSectionHeader}>
              <Text style={styles.sourceSectionTitle}>Bank & Cash</Text>
              <Text style={[styles.sourceSectionBadge, TYPOGRAPHY.tabularText]}>
                ₹{liquidTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </Text>
            </View>

            {effectiveAccounts
              .filter((a) => a.type !== 'credit_card')
              .map((acc) => {
                const { title, subtitle } = getAccountDisplay(acc);
                const effectiveBal =
                  isPastMonth || isFutureMonth
                    ? Number(acc.current_balance || 0)
                    : getEffectiveAccountBalance(acc);
                const calStatus =
                  !isPastMonth && !isFutureMonth ? getAccountCalibrationStatus(acc) : null;
                return (
                  <TouchableOpacity
                    key={acc.id}
                    style={styles.sourceRow}
                    onPress={() =>
                      navigation.navigate('AccountDetail', {
                        accountId: acc.id,
                        selectedMonth,
                      })
                    }
                    onLongPress={() => handleOpenEditSource(acc)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.sourceLeft}>
                      <BankLogo account={acc} name={title} size={36} />
                      <View style={{ flexShrink: 1 }}>
                        <Text style={styles.sourceName} numberOfLines={1}>{title}</Text>
                        <View style={styles.sourceSubMetaRow}>
                          {subtitle ? (
                            <Text style={styles.sourceSub} numberOfLines={1}>{subtitle}</Text>
                          ) : null}
                          {calStatus?.hasUnloggedGap && (
                            <View
                              style={[
                                styles.sourceCalibrationBadge,
                                {
                                  backgroundColor: colors.alertMuted,
                                  borderColor: colors.alert + '66',
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.sourceCalibrationBadgeText,
                                  { color: colors.alert },
                                ]}
                              >
                                ₹{calStatus.unloggedAmount.toLocaleString('en-IN', { maximumFractionDigits: 0 })} to log
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                    </View>
                    <View style={styles.sourceRightCol}>
                      <Text
                        style={[
                          styles.sourceAmount,
                          TYPOGRAPHY.tabularText,
                          {
                            color:
                              effectiveBal >= 0
                                ? colors.textPrimary
                                : colors.alert,
                          },
                        ]}
                      >
                        ₹
                        {effectiveBal.toLocaleString('en-IN', {
                          minimumFractionDigits: 2,
                        })}
                      </Text>
                      <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
                    </View>
                  </TouchableOpacity>
                );
              })}

            {/* Section B: Credit Cards (Credit Lines & Debt) */}
            <View style={[styles.sourceSectionHeader, { marginTop: SPACING.md }]}>
              <Text style={styles.sourceSectionTitle}>Credit Cards</Text>
              <Text
                style={[
                  styles.sourceSectionBadge,
                  TYPOGRAPHY.tabularText,
                  { color: totalCreditDebt > 0 ? colors.warning : colors.success },
                ]}
              >
                {totalCreditDebt > 0
                  ? `₹${totalCreditDebt.toLocaleString('en-IN')} Due`
                  : 'All Paid Off'}
              </Text>
            </View>

            {creditAccounts.length === 0 ? (
              <TouchableOpacity
                onPress={() => {
                  setEditingAccount(null);
                  setEditName('');
                  setEditType('credit_card');
                  setEditCardIssuer('HDFC');
                  setEditBalance('0');
                  setEditCreditLimit('25000');
                  setIsAddingNewSource(true);
                  setSourcesManageVisible(true);
                }}
                style={styles.addCreditCardBtn}
              >
                <Ionicons name="add-circle-outline" size={16} color={accent.hex} />
                <Text style={[styles.addCreditCardBtnText, { color: accent.hex }]}>
                  Add Credit Card
                </Text>
              </TouchableOpacity>
            ) : (
              creditAccounts.map((card) => {
                const limit = Number(card.credit_limit || 0);
                const effectiveCardBal =
                  isPastMonth || isFutureMonth
                    ? Number(card.current_balance || 0)
                    : getEffectiveAccountBalance(card);
                const calStatus =
                  !isPastMonth && !isFutureMonth ? getAccountCalibrationStatus(card) : null;
                const spent = Math.abs(Math.min(0, effectiveCardBal));
                const available = Math.max(0, limit - spent);
                const isOverspent = spent > limit;
                const usedRatio = limit > 0 ? Math.min(spent / limit, 1) : 0;
                const barColor = isOverspent ? colors.alert : usedRatio > 0.8 ? colors.warning : accent.hex;
                const { title } = getAccountDisplay(card);
                let cardRefDate: string | undefined;
                if (isPastMonth) {
                  const [yStr, mStr] = selectedMonth.split('-');
                  const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
                  cardRefDate = `${selectedMonth}-${String(lastDay).padStart(2, '0')}`;
                }
                const cardDues = calculateCreditCardCycleDues(card, transactions, cardRefDate);

                return (
                  <View key={card.id} style={styles.creditCardSourceContainer}>
                    <TouchableOpacity
                      style={styles.creditCardSourceRow}
                      onPress={() =>
                        navigation.navigate('AccountDetail', {
                          accountId: card.id,
                          selectedMonth,
                        })
                      }
                      onLongPress={() => handleOpenEditSource(card)}
                      activeOpacity={0.7}
                    >
                      <View style={styles.sourceRow}>
                        <View style={styles.sourceLeft}>
                          <BankLogo account={card} name={title} size={36} />
                          <View style={{ flexShrink: 1 }}>
                            <Text style={styles.sourceName} numberOfLines={1}>{title}</Text>
                            <View style={styles.sourceSubMetaRow}>
                              <Text style={styles.sourceSub} numberOfLines={1}>
                                {isOverspent
                                  ? `Overspent: ₹${(spent - limit).toLocaleString('en-IN')}`
                                  : `Avail: ₹${available.toLocaleString('en-IN')}`}
                              </Text>
                              {calStatus?.hasUnloggedGap && (
                                <View
                                  style={[
                                    styles.sourceCalibrationBadge,
                                    {
                                      backgroundColor: colors.alertMuted,
                                      borderColor: colors.alert + '66',
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.sourceCalibrationBadgeText,
                                      { color: colors.alert },
                                    ]}
                                  >
                                    ₹{calStatus.unloggedAmount.toLocaleString('en-IN', { maximumFractionDigits: 0 })} to log
                                  </Text>
                                </View>
                              )}
                            </View>
                          </View>
                        </View>
                        <View style={styles.sourceRightCol}>
                          <View style={{ alignItems: 'flex-end' }}>
                            {cardDues.isSplitActive ? (
                              <View style={{ alignItems: 'flex-end' }}>
                                <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
                                  <Text
                                    style={[
                                      styles.sourceAmount,
                                      TYPOGRAPHY.tabularText,
                                      {
                                        color: cardDues.billedDues > 0 ? colors.warning : colors.success,
                                        fontSize: 13,
                                      },
                                    ]}
                                  >
                                    ₹{cardDues.billedDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                  </Text>
                                  <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '700' }}> + </Text>
                                  <Text
                                    style={[
                                      styles.sourceAmount,
                                      TYPOGRAPHY.tabularText,
                                      {
                                        color: colors.textSecondary,
                                        fontSize: 13,
                                      },
                                    ]}
                                  >
                                    ₹{cardDues.unbilledDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                  </Text>
                                </View>
                                <Text style={{ fontSize: 9, color: colors.textMuted, fontWeight: '700', letterSpacing: 0.3, marginTop: 1 }}>
                                  BILLED + UNBILLED
                                </Text>
                              </View>
                            ) : (
                              <Text
                                style={[
                                  styles.sourceAmount,
                                  TYPOGRAPHY.tabularText,
                                  {
                                    color: (cardDues.totalDues > 0 || spent > 0)
                                      ? colors.warning
                                      : colors.success,
                                    fontSize: 14,
                                  },
                                ]}
                                numberOfLines={1}
                              >
                                {(cardDues.totalDues > 0 || spent > 0)
                                  ? `₹${(cardDues.totalDues > 0 ? cardDues.totalDues : spent).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Due`
                                  : '₹0 Due'}
                              </Text>
                            )}
                          </View>
                          <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
                        </View>
                      </View>
                      <ProgressBar
                        progress={usedRatio}
                        color={barColor}
                        style={styles.creditProgressBar}
                      />
                    </TouchableOpacity>

                    {/* Quick Action Pill Row */}
                    <View style={styles.cardActionsRow}>
                      {spent > 0 || cardDues.totalDues > 0 ? (
                        <TouchableOpacity
                          style={[styles.payBillActionPill, { borderColor: accent.hex }]}
                          onPress={() => handleOpenPayBill(card)}
                        >
                          <Ionicons name="wallet-outline" size={13} color={accent.hex} />
                          <Text style={[styles.payBillActionPillText, { color: accent.hex }]}>
                            Pay Bill
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}
          </View>
        </View>

        {/* Debts & Borrows Summary Card */}
        <View style={styles.card}>
          <View style={styles.cardHeaderWithAction}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Ionicons name="swap-horizontal" size={16} color={accent.hex} />
              <Text style={styles.cardHeaderLabel}>Debts & Borrows</Text>
              {isPastMonth && (
                <View style={styles.historicalSnapshotPill}>
                  <Text style={styles.historicalSnapshotText}>CLOSING SNAPSHOT</Text>
                </View>
              )}
              {isFutureMonth && (
                <View style={[styles.historicalSnapshotPill, { backgroundColor: colors.border }]}>
                  <Text style={[styles.historicalSnapshotText, { color: colors.textMuted }]}>UPCOMING</Text>
                </View>
              )}
            </View>
            {isFutureMonth ? null : (
              <TouchableOpacity
                onPress={() => navigation.navigate('Borrows')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
              >
                <Text style={[styles.cardHeaderAction, { color: accent.hex }]}>Manage</Text>
                <Ionicons name="chevron-forward" size={13} color={accent.hex} />
              </TouchableOpacity>
            )}
          </View>

          {effectiveBorrows.length === 0 ? (
            <TouchableOpacity
              style={styles.borrowEmptyRow}
              onPress={() => navigation.navigate('Borrows')}
              activeOpacity={0.7}
            >
              <Ionicons name="swap-horizontal-outline" size={18} color={colors.textMuted} />
              <Text style={styles.borrowEmptyText}>
                {isFutureMonth
                  ? 'Upcoming month — No active debts or loans recorded yet.'
                  : isPastMonth
                  ? `No active debts or loans were recorded for ${formattedMonthLabel}.`
                  : 'No open debts or loans. Tap to record or view history.'}
              </Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.borrowOverviewContent}>
              <View style={styles.borrowStatsRow}>
                <TouchableOpacity
                  style={[styles.borrowStatBox, { borderColor: `${colors.lent}33`, backgroundColor: `${colors.lent}0D` }]}
                  onPress={() => navigation.navigate('Borrows')}
                  activeOpacity={0.8}
                >
                  <View style={styles.borrowStatHeader}>
                    <Ionicons name="arrow-up-circle" size={14} color={colors.lent} />
                    <Text style={[styles.borrowStatBadgeText, { color: colors.lent }]}>TO RECEIVE</Text>
                  </View>
                  <Text style={[styles.borrowStatAmount, TYPOGRAPHY.tabularText, { color: colors.lent }]}>
                    +₹{totalLent.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                  <Text style={styles.borrowStatSub}>
                    {pendingLentCount} {pendingLentCount === 1 ? 'person owes you' : 'people owe you'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.borrowStatBox, { borderColor: `${colors.borrowed}33`, backgroundColor: `${colors.borrowed}0D` }]}
                  onPress={() => navigation.navigate('Borrows')}
                  activeOpacity={0.8}
                >
                  <View style={styles.borrowStatHeader}>
                    <Ionicons name="arrow-down-circle" size={14} color={colors.borrowed} />
                    <Text style={[styles.borrowStatBadgeText, { color: colors.borrowed }]}>TO PAY</Text>
                  </View>
                  <Text style={[styles.borrowStatAmount, TYPOGRAPHY.tabularText, { color: colors.borrowed }]}>
                    −₹{totalBorrowed.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                  <Text style={styles.borrowStatSub}>
                    {pendingBorrowedCount} {pendingBorrowedCount === 1 ? 'person to repay' : 'people to repay'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        {/* 6. Spending by Category Card */}
        <View
          style={styles.card}
          onLayout={(e) => {
            const nextY = e.nativeEvent.layout.y;
            spendingByCategoryYRef.current = nextY;
            if (Date.now() < pendingScrollDeadlineRef.current) {
              mainScrollRef.current?.scrollTo({
                y: Math.max(0, nextY - 10),
                animated: true,
              });
            }
          }}
        >
          <View style={styles.cardHeaderWithAction}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <Text style={styles.cardHeaderLabel}>Spending by Category</Text>
              {showExcludedSpending && excludedSpendingTotal > 0 && (
                <View style={[styles.showingExcludedPill, { backgroundColor: accent.hex + '1A', borderColor: accent.hex + '55' }]}>
                  <Text style={[styles.showingExcludedPillText, { color: accent.hex }]}>
                    INCLUDING ALL
                  </Text>
                </View>
              )}
            </View>
            <EditButton
              size={26}
              iconSize={13}
              onPress={() => {
                setManageCategoryTab('expense');
                setCategoriesManageVisible(true);
              }}
            />
          </View>

          <CategoryDonutChart
            data={categoryChartData}
            totalAmount={totalCategoryExpenses}
          />

          <View style={styles.categoriesList}>
            {displayCategories.map((cat) => {
              const spent = categorySpendingMap[cat] || 0;
              const catBudget = budgetSummaries.find((b) => b.category === cat);
              const hasBudget = !!catBudget && Number(catBudget.monthly_limit) > 0;
              const limit = hasBudget ? Number(catBudget.monthly_limit) : 0;
              const ratio = hasBudget
                ? Math.min(spent / limit, 1)
                : maxCategorySpend > 0
                ? spent / maxCategorySpend
                : 0;
              const isOver = hasBudget && spent > limit;
              const chartColor = categoryColorMap[cat.toLowerCase()] || getCategoryToken(cat).color;
              const barColor = isOver
                ? colors.alert
                : hasBudget && ratio > 0.8
                ? colors.warning
                : spent > 0
                ? chartColor
                : colors.border;

              const catIcon = getCategoryIconProps(cat);
              const iconColor = chartColor || catIcon.color;
              const spendPct =
                totalCategoryExpenses > 0 && spent > 0
                  ? Math.round((spent / totalCategoryExpenses) * 100)
                  : 0;
              const isZeroSpend = spent <= 0;

              return (
                <View
                  key={cat}
                  style={[styles.categorySpendRow, isZeroSpend && { opacity: 0.5 }]}
                >
                  <View style={styles.categorySpendHeader}>
                    <View style={styles.categorySpendLeft}>
                      <View style={[styles.categoryMiniIconBadge, { backgroundColor: iconColor + '15' }]}>
                        <Ionicons name={catIcon.name} size={14} color={iconColor} />
                      </View>
                      <Text style={styles.categorySpendName}>{cat}</Text>
                      {!isZeroSpend && spendPct > 0 && (
                        <Text style={{ fontSize: 11, fontWeight: '600', color: colors.textMuted, marginLeft: 6 }}>
                          {spendPct}%
                        </Text>
                      )}
                    </View>
                    <Text style={[styles.categorySpendAmount, TYPOGRAPHY.tabularText]}>
                      ₹{spent.toLocaleString('en-IN', { minimumFractionDigits: 0 })}
                      {hasBudget ? (
                        <Text style={{ fontSize: 11, color: isOver ? colors.alert : colors.textMuted }}>
                          {' '}/ ₹{limit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                        </Text>
                      ) : null}
                    </Text>
                  </View>
                  <ProgressBar
                    progress={ratio}
                    color={barColor}
                    style={styles.categoryProgressBar}
                  />
                </View>
              );
            })}
          </View>

          {excludedSpendingTotal > 0 && (
            <TouchableOpacity
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                setShowExcludedSpending((prev) => !prev);
              }}
              activeOpacity={0.75}
              style={[
                styles.excludedSummaryBanner,
                {
                  backgroundColor: showExcludedSpending ? accent.hex + '12' : colors.surfaceLight,
                  borderColor: showExcludedSpending ? accent.hex + '55' : colors.border,
                },
              ]}
            >
              <View style={styles.excludedSummaryLeft}>
                <Ionicons
                  name={showExcludedSpending ? 'eye-outline' : 'eye-off-outline'}
                  size={15}
                  color={showExcludedSpending ? accent.hex : colors.textSecondary}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.excludedSummaryTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                    {showExcludedSpending
                      ? `Showing ₹${excludedSpendingTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })} excluded spend`
                      : `Excluded: ₹${excludedSpendingTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
                  </Text>
                  <Text style={[styles.excludedSummarySub, { color: colors.textMuted }]} numberOfLines={1}>
                    {excludedSpendingCategoryNames.length > 0
                      ? excludedSpendingCategoryNames.join(', ')
                      : `${excludedSpendingTxCount} ${excludedSpendingTxCount === 1 ? 'item' : 'items'} hidden`}
                  </Text>
                </View>
              </View>
              <View
                style={[
                  styles.excludedSummaryActionPill,
                  {
                    backgroundColor: showExcludedSpending ? colors.surface : accent.hex + '1A',
                    borderColor: showExcludedSpending ? colors.border : accent.hex + '55',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.excludedSummaryActionText,
                    { color: showExcludedSpending ? colors.textSecondary : accent.hex },
                  ]}
                >
                  {showExcludedSpending ? 'Hide' : 'Show'}
                </Text>
              </View>
            </TouchableOpacity>
          )}
        </View>
        </ScrollView>
      </View>

      {/* 7. Floating Circular "+" Button */}
      <TouchableOpacity
        onPress={() => {
          if (isFutureMonth) {
            Alert.alert(
              'Upcoming Month',
              `${formattedMonthLabel} has not begun yet. Transactions cannot be logged in future months.`
            );
            return;
          }
          if (isPastMonth && isLocked) {
            setUnlockModalVisible(true);
          } else {
            navigation.navigate('AddTransaction', isPastMonth ? { initialMonth: selectedMonth } : undefined);
          }
        }}
        style={[
          styles.floatingAddBtn,
          {
            backgroundColor:
              isFutureMonth
                ? colors.surfaceLight
                : isPastMonth && isLocked
                ? colors.surfaceLight
                : accent.hex,
          },
          (isFutureMonth || (isPastMonth && isLocked)) && {
            borderColor: colors.border,
            borderWidth: 1,
          },
        ]}
        activeOpacity={0.7}
        hitSlop={{ top: 16, bottom: 16, left: 16, right: 16 }}
      >
        <Ionicons
          name={isFutureMonth ? 'time-outline' : isPastMonth && isLocked ? 'lock-closed' : 'add'}
          size={isFutureMonth || (isPastMonth && isLocked) ? 20 : 30}
          color={isFutureMonth || (isPastMonth && isLocked) ? colors.textMuted : colors.onPrimary}
        />
      </TouchableOpacity>



      {/* PAY CREDIT CARD BILL MODAL */}
      <Modal
        visible={payBillModalVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => {
          setPayBillModalVisible(false);
          setPayingCard(null);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'android' ? undefined : 'padding'}
          style={styles.modalBackdrop}
        >
          <View style={styles.payBillModalCard}>
            <View style={styles.modalHeaderRow}>
              <View>
                <Text style={styles.modalTitle}>Pay Card Bill</Text>
                <Text style={styles.modalSubTitle}>
                  {payingCard?.name || 'Credit Card'}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  setPayBillModalVisible(false);
                  setPayingCard(null);
                }}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {payingCard && (
              <ScrollView style={styles.modalEditForm}>
                <View style={styles.billDueSummaryBox}>
                  <Text style={styles.billDueLabel}>TOTAL OUTSTANDING DUE</Text>
                  <Text style={[styles.billDueAmount, TYPOGRAPHY.tabularText]}>
                    ₹{Math.abs(Math.min(0, Number(payingCard.current_balance || 0))).toLocaleString('en-IN')}
                  </Text>
                  <Text style={styles.billDueHelp}>
                    Paying this bill will reduce your credit card debt and deduct funds from your chosen bank/cash account.
                  </Text>
                </View>

                <Text style={styles.inputLabel}>AMOUNT TO PAY (₹)</Text>
                <TextInput
                  value={payAmount}
                  onChangeText={setPayAmount}
                  placeholder="0.00"
                  keyboardType="decimal-pad"
                  mode="outlined"
                  outlineColor={colors.border}
                  activeOutlineColor={accent.hex}
                  textColor={colors.textPrimary}
                  style={styles.modalInput}
                />

                <View style={styles.quickPayChipsRow}>
                  <TouchableOpacity
                    style={[styles.quickPayChip, { borderColor: accent.hex }]}
                    onPress={() => {
                      const spent = Math.abs(Math.min(0, Number(payingCard.current_balance || 0)));
                      setPayAmount(String(spent));
                    }}
                  >
                    <Text style={[styles.quickPayChipText, { color: accent.hex }]}>
                      Full Due (₹{Math.abs(Math.min(0, Number(payingCard.current_balance || 0))).toLocaleString('en-IN')})
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={[styles.inputLabel, { marginTop: SPACING.md }]}>PAY FROM (BANK / CASH)</Text>
                <View style={styles.paySourceList}>
                  {liquidAccounts.map((acc) => {
                    const isSelected = paySourceAccountId === acc.id;
                    return (
                      <TouchableOpacity
                        key={acc.id}
                        onPress={() => setPaySourceAccountId(acc.id)}
                        style={[
                          styles.paySourceItem,
                          isSelected && {
                            borderColor: accent.hex,
                            backgroundColor: colors.surfaceLight,
                          },
                        ]}
                      >
                        <View style={styles.paySourceItemLeft}>
                          <BankLogo
                            account={acc}
                            size={22}
                            style={{ marginRight: 8 }}
                          />
                          <Text
                            style={[
                              styles.paySourceName,
                              isSelected && { color: colors.textPrimary, fontWeight: '700' },
                            ]}
                          >
                            {acc.name}
                          </Text>
                        </View>
                        <Text style={[styles.paySourceBalance, TYPOGRAPHY.tabularText]}>
                          ₹{Number(acc.current_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={styles.modalActionButtons}>
                  <TouchableOpacity
                    onPress={() => {
                      setPayBillModalVisible(false);
                      setPayingCard(null);
                    }}
                    style={styles.cancelBtn}
                    disabled={isPayingBill}
                  >
                    <Text style={styles.cancelBtnText}>Cancel</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleConfirmPayBill}
                    disabled={isPayingBill}
                    style={[styles.saveSourceBtn, { backgroundColor: accent.hex }]}
                  >
                    <Text style={styles.saveSourceBtnText}>
                      {isPayingBill ? 'Processing...' : 'Confirm Payment'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* FULL-SCREEN MANAGE & ADD/EDIT MONEY SOURCES MODAL */}
      <Modal
        visible={sourcesManageVisible}
        animationType="slide"
        statusBarTranslucent
        presentationStyle="fullScreen"
        onRequestClose={() => {
          if (editingAccount || isAddingNewSource) {
            setEditingAccount(null);
            setIsAddingNewSource(false);
          } else {
            setSourcesManageVisible(false);
          }
        }}
      >
        <View
          style={[
            styles.fullScreenModal,
            { paddingTop: insets.top },
            (editingAccount || isAddingNewSource)
              ? { paddingBottom: 0 }
              : { paddingBottom: insets.bottom },
          ]}
        >
          {/* Modal Header */}
          <View style={styles.managerHeader}>
            <TouchableOpacity
              onPress={() => {
                Keyboard.dismiss();
                if (editingAccount || isAddingNewSource) {
                  setEditingAccount(null);
                  setIsAddingNewSource(false);
                } else {
                  setSourcesManageVisible(false);
                }
              }}
              style={styles.managerCloseBtn}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons
                name={editingAccount || isAddingNewSource ? 'arrow-back' : 'close'}
                size={20}
                color={colors.textPrimary}
              />
            </TouchableOpacity>

            <View style={styles.managerHeaderCenter}>
              <Text style={styles.managerTitle}>
                {isAddingNewSource
                  ? 'Add Money Source'
                  : editingAccount
                  ? 'Edit Money Source'
                  : 'Manage Money Sources'}
              </Text>
              <Text style={styles.managerSubtitle}>
                {editingAccount || isAddingNewSource
                  ? 'Configure details and starting balance'
                  : `${accounts.length} accounts • Tap ☰ to reorder`}
              </Text>
            </View>

            <View style={{ width: 36 }} />
          </View>

          {editingAccount || isAddingNewSource ? (
            /* ADD / EDIT VIEW */
            <KeyboardAvoidingView
              behavior={Platform.OS === 'ios' ? 'padding' : undefined}
              style={{
                flex: 1,
                paddingBottom: Platform.OS === 'android' && isKeyboardVisible ? keyboardHeight : 0,
              }}
            >
              <ScrollView
                ref={sourceModalScrollRef}
                style={styles.fullScreenModalScroll}
                contentContainerStyle={{
                  paddingBottom: SPACING.xl,
                }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
              >
                {/* 1. Account Type Selection (3 Fluid Types) */}
                <Text style={styles.inputSectionLabel}>SELECT SOURCE TYPE</Text>
                <View style={styles.typeSelectorGrid}>
                  <TouchableOpacity
                    onPress={() => setEditType('bank')}
                    style={[
                      styles.typeSelectorCard,
                      editType === 'bank' && { borderColor: accent.hex, backgroundColor: accent.hex + '15' },
                    ]}
                  >
                    <Ionicons
                      name="business-outline"
                      size={22}
                      color={editType === 'bank' ? accent.hex : colors.textSecondary}
                    />
                    <Text
                      style={[
                        styles.typeSelectorCardText,
                        editType === 'bank' && { color: accent.hex, fontWeight: '700' },
                      ]}
                    >
                      Bank Account
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => setEditType('cash')}
                    style={[
                      styles.typeSelectorCard,
                      editType === 'cash' && { borderColor: accent.hex, backgroundColor: accent.hex + '15' },
                    ]}
                  >
                    <Ionicons
                      name="cash-outline"
                      size={22}
                      color={editType === 'cash' ? accent.hex : colors.textSecondary}
                    />
                    <Text
                      style={[
                        styles.typeSelectorCardText,
                        editType === 'cash' && { color: accent.hex, fontWeight: '700' },
                      ]}
                    >
                      Cash Wallet
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => setEditType('credit_card')}
                    style={[
                      styles.typeSelectorCard,
                      editType === 'credit_card' && { borderColor: accent.hex, backgroundColor: accent.hex + '15' },
                    ]}
                  >
                    <Ionicons
                      name="card-outline"
                      size={22}
                      color={editType === 'credit_card' ? accent.hex : colors.textSecondary}
                    />
                    <Text
                      style={[
                        styles.typeSelectorCardText,
                        editType === 'credit_card' && { color: accent.hex, fontWeight: '700' },
                      ]}
                    >
                      Credit Card
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* 2. Bank Preset Grid (if Bank) */}
                {editType === 'bank' && (
                  <View style={styles.presetSectionBlock}>
                    <Text style={styles.inputSectionLabel}>SELECT BANK PRESET</Text>
                    <View style={styles.presetGrid}>
                      {BANK_PRESETS.map((preset) => {
                        const isSelected = editBankPreset === preset.code;
                        return (
                          <TouchableOpacity
                            key={preset.code}
                            onPress={() => setEditBankPreset(preset.code)}
                            style={[
                              styles.presetGridItem,
                              isSelected && { borderColor: accent.hex, backgroundColor: accent.hex + '12' },
                            ]}
                          >
                            <BankLogo
                              presetId={preset.code}
                              name={preset.label}
                              brandColor={preset.color}
                              size={36}
                            />
                            <View style={styles.presetInfoCol}>
                              <Text
                                style={[
                                  styles.presetItemTitle,
                                  isSelected && { color: colors.textPrimary, fontWeight: '700' },
                                ]}
                                numberOfLines={1}
                              >
                                {preset.label}
                              </Text>
                              <Text style={styles.presetItemSub} numberOfLines={1}>
                                {preset.short}
                              </Text>
                            </View>
                            {isSelected && (
                              <Ionicons name="checkmark-circle" size={16} color={accent.hex} />
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {editBankPreset === 'Custom' && (
                      <View style={styles.customPickerSection}>
                        <Text style={styles.inputSubLabel}>CHOOSE CUSTOM COLOR</Text>
                        <View style={styles.colorPaletteRow}>
                          {CUSTOM_COLORS.map((col) => (
                            <TouchableOpacity
                              key={col}
                              onPress={() => setEditCustomColor(col)}
                              style={[
                                styles.colorCircle,
                                { backgroundColor: col },
                                editCustomColor === col && styles.colorCircleActive,
                              ]}
                            />
                          ))}
                        </View>

                        <Text style={[styles.inputSubLabel, { marginTop: SPACING.sm }]}>CHOOSE CUSTOM ICON</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.iconScrollRow}>
                          {CUSTOM_ICONS.map((ic) => (
                            <TouchableOpacity
                              key={ic}
                              onPress={() => setEditCustomIcon(ic)}
                              style={[
                                styles.iconPickBtn,
                                editCustomIcon === ic && { borderColor: accent.hex, backgroundColor: accent.hex + '20' },
                              ]}
                            >
                              <Ionicons
                                name={ic}
                                size={20}
                                color={editCustomIcon === ic ? accent.hex : colors.textSecondary}
                              />
                            </TouchableOpacity>
                          ))}
                        </ScrollView>
                      </View>
                    )}
                  </View>
                )}

                {/* 3. Credit Card Issuer Grid (if Credit Card) */}
                {editType === 'credit_card' && (
                  <View style={styles.presetSectionBlock}>
                    <Text style={styles.inputSectionLabel}>SELECT CARD ISSUER</Text>
                    <View style={styles.presetGrid}>
                      {CARD_ISSUERS.map((issuer) => {
                        const isSelected = editCardIssuer === issuer.code;
                        return (
                          <TouchableOpacity
                            key={issuer.code}
                            onPress={() => setEditCardIssuer(issuer.code)}
                            style={[
                              styles.presetGridItem,
                              isSelected && { borderColor: accent.hex, backgroundColor: accent.hex + '12' },
                            ]}
                          >
                            <BankLogo
                              presetId={issuer.code}
                              name={issuer.label}
                              brandColor={issuer.color}
                              size={36}
                            />
                            <View style={styles.presetInfoCol}>
                              <Text
                                style={[
                                  styles.presetItemTitle,
                                  isSelected && { color: colors.textPrimary, fontWeight: '700' },
                                ]}
                                numberOfLines={1}
                              >
                                {issuer.label}
                              </Text>
                              <Text style={styles.presetItemSub} numberOfLines={1}>
                                {issuer.short}
                              </Text>
                            </View>
                            {isSelected && (
                              <Ionicons name="checkmark-circle" size={16} color={accent.hex} />
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {editCardIssuer === 'Custom' && (
                      <View style={styles.customPickerSection}>
                        <Text style={styles.inputSubLabel}>CHOOSE CUSTOM COLOR</Text>
                        <View style={styles.colorPaletteRow}>
                          {CUSTOM_COLORS.map((col) => (
                            <TouchableOpacity
                              key={col}
                              onPress={() => setEditCustomColor(col)}
                              style={[
                                styles.colorCircle,
                                { backgroundColor: col },
                                editCustomColor === col && styles.colorCircleActive,
                              ]}
                            />
                          ))}
                        </View>

                        <Text style={[styles.inputSubLabel, { marginTop: SPACING.sm }]}>CHOOSE CUSTOM ICON</Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.iconScrollRow}>
                          {CUSTOM_ICONS.map((ic) => (
                            <TouchableOpacity
                              key={ic}
                              onPress={() => setEditCustomIcon(ic)}
                              style={[
                                styles.iconPickBtn,
                                editCustomIcon === ic && { borderColor: accent.hex, backgroundColor: accent.hex + '20' },
                              ]}
                            >
                              <Ionicons
                                name={ic}
                                size={20}
                                color={editCustomIcon === ic ? accent.hex : colors.textSecondary}
                              />
                            </TouchableOpacity>
                          ))}
                        </ScrollView>
                      </View>
                    )}
                  </View>
                )}

                {/* 4. Common Inputs */}
                <Text style={styles.inputSectionLabel}>
                  {editType === 'bank'
                    ? 'ACCOUNT NAME / NICKNAME'
                    : editType === 'credit_card'
                    ? 'CARD NAME / NICKNAME'
                    : 'WALLET NAME'}
                </Text>
                <TextInput
                  value={editName}
                  onChangeText={setEditName}
                  onFocus={() => scrollToSourceInput('name')}
                  placeholder={
                    editType === 'bank'
                      ? 'e.g. Salary A/c or •••• 4821'
                      : editType === 'credit_card'
                      ? 'e.g. Millennia or •••• 1234'
                      : 'e.g. Physical Cash, Pocket Wallet'
                  }
                  mode="outlined"
                  outlineColor={colors.border}
                  activeOutlineColor={accent.hex}
                  textColor={colors.textPrimary}
                  theme={{ colors: { background: colors.surfaceLight } }}
                  style={styles.modalInput}
                />

                {editType === 'credit_card' && (
                  <>
                    <Text style={styles.inputSectionLabel}>TOTAL CREDIT LIMIT (₹)</Text>
                    <TextInput
                      value={editCreditLimit}
                      onChangeText={setEditCreditLimit}
                      onFocus={() => scrollToSourceInput('limit')}
                      placeholder="e.g. 50000"
                      keyboardType="decimal-pad"
                      mode="outlined"
                      outlineColor={colors.border}
                      activeOutlineColor={accent.hex}
                      textColor={colors.textPrimary}
                      theme={{ colors: { background: colors.surfaceLight } }}
                      style={styles.modalInput}
                    />

                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.inputSectionLabel}>BILLING DAY (1-31)</Text>
                        <TextInput
                          value={editBillingCycleDay}
                          onChangeText={setEditBillingCycleDay}
                          onFocus={() => scrollToSourceInput('billing')}
                          placeholder="e.g. 15"
                          keyboardType="number-pad"
                          mode="outlined"
                          outlineColor={colors.border}
                          activeOutlineColor={accent.hex}
                          textColor={colors.textPrimary}
                          theme={{ colors: { background: colors.surfaceLight } }}
                          style={styles.modalInput}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.inputSectionLabel}>DUE DAY (1-31)</Text>
                        <TextInput
                          value={editPaymentDueDay}
                          onChangeText={setEditPaymentDueDay}
                          onFocus={() => scrollToSourceInput('due')}
                          placeholder="e.g. 5"
                          keyboardType="number-pad"
                          mode="outlined"
                          outlineColor={colors.border}
                          activeOutlineColor={accent.hex}
                          textColor={colors.textPrimary}
                          theme={{ colors: { background: colors.surfaceLight } }}
                          style={styles.modalInput}
                        />
                      </View>
                    </View>

                    <View style={{ marginTop: SPACING.xs }}>
                      <Text style={styles.inputSectionLabel}>CURRENT STATEMENT BILLED DUE (₹) (OPTIONAL)</Text>
                      <TextInput
                        value={editCurrentStatementBilledDue}
                        onChangeText={setEditCurrentStatementBilledDue}
                        onFocus={() => scrollToSourceInput('billedDue')}
                        placeholder="e.g. 5000 (calculated from history if empty)"
                        keyboardType="decimal-pad"
                        mode="outlined"
                        outlineColor={colors.border}
                        activeOutlineColor={accent.hex}
                        textColor={colors.textPrimary}
                        theme={{ colors: { background: colors.surfaceLight } }}
                        style={styles.modalInput}
                      />
                      <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>
                        Leave blank to let the app calculate billed dues automatically from your past transactions before the billing date.
                      </Text>
                    </View>
                  </>
                )}

                {isAddingNewSource ? (
                  editType === 'credit_card' ? (
                    <>
                      <Text style={styles.inputSectionLabel}>STARTING OUTSTANDING DUE (₹)</Text>
                      <TextInput
                        value={editBalance}
                        onChangeText={setEditBalance}
                        onFocus={() => scrollToSourceInput('balance')}
                        placeholder="0.00"
                        keyboardType="decimal-pad"
                        mode="outlined"
                        outlineColor={colors.border}
                        activeOutlineColor={accent.hex}
                        textColor={colors.textPrimary}
                        theme={{ colors: { background: colors.surfaceLight } }}
                        style={styles.modalInput}
                      />

                      <View style={styles.creditCalcBox}>
                        <Text style={styles.creditCalcSub}>
                          Limit: ₹{(parseFloat(editCreditLimit) || 0).toLocaleString('en-IN')}  •  Due: ₹{(parseFloat(editBalance) || 0).toLocaleString('en-IN')}
                        </Text>
                        <Text style={[styles.creditCalcMain, { color: accent.hex }]}>
                          Available Credit: ₹{Math.max(0, (parseFloat(editCreditLimit) || 0) - (parseFloat(editBalance) || 0)).toLocaleString('en-IN')}
                        </Text>
                      </View>
                    </>
                  ) : (
                    <>
                      <Text style={styles.inputSectionLabel}>STARTING BALANCE (₹)</Text>
                      <TextInput
                        value={editBalance}
                        onChangeText={setEditBalance}
                        onFocus={() => scrollToSourceInput('balance')}
                        placeholder="0.00"
                        keyboardType="decimal-pad"
                        mode="outlined"
                        outlineColor={colors.border}
                        activeOutlineColor={accent.hex}
                        textColor={colors.textPrimary}
                        theme={{ colors: { background: colors.surfaceLight } }}
                        style={styles.modalInput}
                      />
                    </>
                  )
                ) : (
                  <View style={styles.editCalibrationHintBox}>
                    <Ionicons name="analytics-outline" size={15} color={accent.hex} />
                    <Text style={styles.editCalibrationHintText}>
                      Balance is managed via Balance Calibration on the Account Details page so unlogged transactions stay tracked.
                    </Text>
                  </View>
                )}

                <View style={[styles.netWorthSourceToggleRow, { borderColor: colors.border, backgroundColor: colors.surfaceLight }]}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={[styles.netWorthSourceToggleTitle, { color: colors.textPrimary }]}>
                      Include in Total Net Worth
                    </Text>
                    <Text style={[styles.netWorthSourceToggleSub, { color: colors.textMuted }]}>
                      Turn off to track this source without counting its balance in Total Net Worth
                    </Text>
                  </View>
                  <Switch
                    value={editIncludeInNetWorth}
                    onValueChange={(val) => {
                      Haptics.selectionAsync().catch(() => {});
                      setEditIncludeInNetWorth(val);
                    }}
                    trackColor={{ false: colors.border, true: accent.hex + '66' }}
                    thumbColor={editIncludeInNetWorth ? accent.hex : colors.textMuted}
                  />
                </View>
              </ScrollView>

              {/* Fixed Bottom Action Bar (Add/Edit) */}
              <View
                style={[
                  styles.fullScreenModalBottomBar,
                  {
                    paddingBottom: isKeyboardVisible ? SPACING.md : Math.max(insets.bottom, SPACING.md),
                  },
                ]}
              >
                <TouchableOpacity
                  onPress={() => {
                    Keyboard.dismiss();
                    setEditingAccount(null);
                    setIsAddingNewSource(false);
                  }}
                  disabled={isSavingSource}
                  style={[styles.modalCancelPillBtn, isSavingSource && { opacity: 0.5 }]}
                >
                  <Text style={styles.modalCancelPillBtnText}>Back</Text>
                </TouchableOpacity>

                <TactileButton
                  onPress={handleSaveSource}
                  disabled={isSavingSource}
                  style={[
                    styles.modalSavePillBtn,
                    { backgroundColor: accent.hex, opacity: isSavingSource ? 0.7 : 1 },
                  ]}
                >
                  {isSavingSource ? (
                    <ActivityIndicator size="small" color={colors.textInverse} />
                  ) : (
                    <Text style={styles.modalSavePillBtnText}>Save Money Source</Text>
                  )}
                </TactileButton>
              </View>
            </KeyboardAvoidingView>
          ) : (
            /* MANAGE & REORDER VIEW */
            <View style={{ flex: 1 }}>
              <ScrollView
                style={styles.managerScroll}
                contentContainerStyle={styles.managerScrollContent}
                showsVerticalScrollIndicator={false}
                scrollEnabled={!isSourcesDragging}
              >
                {accounts.length === 0 ? (
                  <View style={styles.emptySourcesContainer}>
                    <Ionicons name="wallet-outline" size={48} color={colors.textMuted} />
                    <Text style={styles.emptySourcesText}>No money sources found.</Text>
                  </View>
                ) : (
                  <YouTubeStyleDraggableList
                    data={accounts}
                    keyExtractor={(acc) => acc.id}
                    onReorder={reorderAccounts}
                    colors={colors}
                    accentColor={accent.hex}
                    itemHeight={72}
                    gap={8}
                    onDragBegin={() => setIsSourcesDragging(true)}
                    onDragEnd={() => setIsSourcesDragging(false)}
                    renderContent={(acc) => {
                      const { title } = getAccountDisplay(acc);
                      const effectiveBal = getEffectiveAccountBalance(acc);
                      const calStatus = getAccountCalibrationStatus(acc);
                      const creditDues =
                        acc.type === 'credit_card'
                          ? calculateCreditCardCycleDues(acc, transactions)
                          : null;

                      return (
                        <TouchableOpacity
                          style={styles.draggableContentRow}
                          onPress={() => handleOpenEditSource(acc)}
                          activeOpacity={0.7}
                        >
                          <BankLogo account={acc} name={title} size={36} />

                          <View style={styles.managerItemTextCol}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={styles.managerItemName} numberOfLines={1}>
                                {title}
                              </Text>
                              {calStatus.hasUnloggedGap && (
                                <View
                                  style={[
                                    styles.sourceCalibrationBadge,
                                    {
                                      backgroundColor: colors.alertMuted,
                                      borderColor: colors.alert + '66',
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.sourceCalibrationBadgeText,
                                      { color: colors.alert },
                                    ]}
                                  >
                                    ₹{calStatus.unloggedAmount.toLocaleString('en-IN', { maximumFractionDigits: 0 })} to log
                                  </Text>
                                </View>
                              )}
                            </View>
                            {creditDues?.isSplitActive ? (
                              <>
                                <View style={styles.managerItemMetaRow}>
                                  <Text style={styles.managerItemType}>Credit Card</Text>
                                </View>
                                <Text
                                  style={[
                                    styles.managerItemBalance,
                                    TYPOGRAPHY.tabularText,
                                    { color: colors.warning },
                                  ]}
                                  numberOfLines={1}
                                  adjustsFontSizeToFit
                                  minimumFontScale={0.85}
                                >
                                  {`₹${creditDues.billedDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })} + ₹${creditDues.unbilledDues.toLocaleString('en-IN', { maximumFractionDigits: 0 })} Due`}
                                </Text>
                              </>
                            ) : (
                              <View style={styles.managerItemMetaRow}>
                                <Text style={styles.managerItemType}>
                                  {acc.type === 'credit_card'
                                    ? 'Credit Card'
                                    : acc.type === 'cash'
                                    ? 'Cash'
                                    : 'Bank'}
                                </Text>
                                <Text style={styles.managerItemBullet}>•</Text>
                                <Text
                                  style={[
                                    styles.managerItemBalance,
                                    TYPOGRAPHY.tabularText,
                                    {
                                      color:
                                        acc.type === 'credit_card'
                                          ? colors.warning
                                          : effectiveBal >= 0
                                          ? colors.textPrimary
                                          : colors.alert,
                                    },
                                  ]}
                                  numberOfLines={1}
                                  adjustsFontSizeToFit
                                  minimumFontScale={0.85}
                                >
                                  {creditDues
                                    ? `₹${(creditDues.totalDues > 0 ? creditDues.totalDues : Math.abs(Math.min(0, effectiveBal))).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Due`
                                    : `₹${effectiveBal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`}
                                </Text>
                              </View>
                            )}
                          </View>
                        </TouchableOpacity>
                      );
                    }}
                    renderActions={(acc) => (
                      <View style={styles.managerItemActions}>
                        <EditButton
                          size={28}
                          iconSize={14}
                          onPress={() => handleOpenEditSource(acc)}
                        />

                        <TouchableOpacity
                          onPress={() => handleOpenDeleteAccount(acc)}
                          style={styles.managerCircleBtn}
                          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                        >
                          <Ionicons name="trash-outline" size={14} color={colors.textMuted} />
                        </TouchableOpacity>
                      </View>
                    )}
                  />
                )}
              </ScrollView>

              {/* Fixed Bottom Action Bar */}
              <View style={[styles.managerBottomBar, { paddingBottom: Math.max(insets.bottom, 20) }]}>
                <TactileButton
                  onPress={() => handleOpenEditSource()}
                  style={[styles.managerPrimaryAddBtn, { backgroundColor: accent.hex }]}
                >
                  <Ionicons name="add" size={20} color={colors.onPrimary} />
                  <Text style={styles.managerPrimaryAddBtnText}>Add New Money Source</Text>
                </TactileButton>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* DELETE ACCOUNT CONFIRMATION MODAL (WITH CALIBRATION SAFETY) */}
      <Modal
        visible={!!deleteTargetAccount}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => { if (!isDeletingSource) setDeleteTargetAccount(null); }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.deleteConfirmModalCard}>
            <View style={styles.deleteModalIconBadge}>
              <Ionicons name="trash-outline" size={28} color={colors.alert} />
            </View>

            <Text style={styles.modalTitle}>Delete Money Source?</Text>

            <Text style={styles.deleteModalExplanation}>
              Are you sure you want to delete <Text style={{ fontWeight: '700', color: colors.textPrimary }}>{deleteTargetAccount?.name}</Text>? Past transaction history linked to this source will be preserved.
            </Text>

            <View style={styles.deleteModalActionList}>
              <TactileButton
                onPress={handleConfirmDeleteAccount}
                disabled={isDeletingSource}
                style={[styles.modalPrimaryBtn, { backgroundColor: colors.alert, paddingVertical: 12 }]}
              >
                <Text style={styles.modalPrimaryBtnText}>
                  {isDeletingSource ? 'Deleting...' : 'Delete Money Source'}
                </Text>
              </TactileButton>

              <TouchableOpacity
                onPress={() => setDeleteTargetAccount(null)}
                disabled={isDeletingSource}
                style={styles.modalSecondaryBtn}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* FULL-SCREEN MANAGE CATEGORIES MODAL (MATCHING MONEY SOURCES LAYOUT) */}
      <Modal
        visible={categoriesManageVisible}
        animationType="slide"
        statusBarTranslucent
        presentationStyle="fullScreen"
        onRequestClose={() => {
          if (showAddCategoryInput) {
            handleCancelCategoryInput();
          } else {
            setCategoriesManageVisible(false);
          }
        }}
      >
        <View style={[styles.fullScreenModal, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          {/* Header */}
          <View style={styles.managerHeader}>
            <TouchableOpacity
              onPress={() => {
                if (showAddCategoryInput) {
                  handleCancelCategoryInput();
                } else {
                  setCategoriesManageVisible(false);
                }
              }}
              style={styles.managerCloseBtn}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons
                name={showAddCategoryInput ? 'arrow-back' : 'close'}
                size={20}
                color={colors.textPrimary}
              />
            </TouchableOpacity>

            <View style={styles.managerHeaderCenter}>
              <Text style={styles.managerTitle}>Manage Categories</Text>
              <Text
                style={styles.managerSubtitle}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {manageCategoryTab === 'income'
                  ? `${incomeCategories.length} income categories • Hold = to drag`
                  : `${categories.length} expense categories • Hold = to drag`}
              </Text>
            </View>

            {!showAddCategoryInput ? (
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  Alert.alert(
                    `Reset ${manageCategoryTab === 'income' ? 'Income' : 'Expense'} Categories?`,
                    `This will restore the default ${manageCategoryTab} category list and original order.`,
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Reset',
                        style: 'destructive',
                        onPress: () => {
                          if (manageCategoryTab === 'income') {
                            resetIncomeCategoriesToDefault();
                          } else {
                            resetCategoriesToDefault();
                          }
                        },
                      },
                    ]
                  );
                }}
                style={styles.managerCloseBtn}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityLabel="Reset categories to default"
              >
                <Ionicons name="refresh-outline" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            ) : (
              <View style={{ width: 36 }} />
            )}
          </View>

          {/* Expense / Income Segmented Switcher */}
          <View
            style={{
              flexDirection: 'row',
              marginHorizontal: SPACING.lg,
              marginTop: SPACING.sm,
              marginBottom: SPACING.xs,
              padding: 4,
              borderRadius: 10,
              backgroundColor: colors.surfaceLight,
              borderWidth: 1,
              borderColor: colors.border,
              gap: 4,
            }}
          >
            {(
              [
                { key: 'expense' as const, label: `Expense (${categories.length})` },
                { key: 'income' as const, label: `Income (${incomeCategories.length})` },
              ] as const
            ).map((tab) => {
              const active = manageCategoryTab === tab.key;
              return (
                <TouchableOpacity
                  key={tab.key}
                  onPress={() => {
                    if (manageCategoryTab !== tab.key) {
                      handleCancelCategoryInput();
                      setManageCategoryTab(tab.key);
                    }
                  }}
                  style={{
                    flex: 1,
                    paddingVertical: 8,
                    borderRadius: 8,
                    alignItems: 'center',
                    backgroundColor: active ? colors.surface : 'transparent',
                    borderWidth: active ? 1 : 0,
                    borderColor: active ? accent.hex : 'transparent',
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: active ? '700' : '600',
                      color: active ? accent.hex : colors.textSecondary,
                    }}
                  >
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={{ flex: 1 }}>
            <KeyboardAwareScrollView
              ref={categoryModalScrollRef}
              style={styles.managerScroll}
              contentContainerStyle={styles.managerScrollContent}
              extraScrollHeight={80}
              showsVerticalScrollIndicator={false}
              scrollEnabled={!isCategoriesDragging}
            >
              {/* Inline Add / Edit Category Input Form */}
              {showAddCategoryInput && (
                <View style={styles.categoryInputCard}>
                  <Text style={styles.categoryInputCardTitle}>
                    {editingCategory
                      ? `EDIT ${manageCategoryTab.toUpperCase()} CATEGORY: ${editingCategory.toUpperCase()}`
                      : `NEW ${manageCategoryTab.toUpperCase()} CATEGORY`}
                  </Text>
                  <View style={styles.categoryInputRow}>
                    <TextInput
                      value={categoryInputValue}
                      onChangeText={setCategoryInputValue}
                      placeholder={
                        manageCategoryTab === 'income'
                          ? 'e.g. Pocket Money, Stipend, Bonus'
                          : 'e.g. Books, Subscriptions'
                      }
                      placeholderTextColor={colors.textMuted}
                      mode="outlined"
                      outlineColor={colors.border}
                      activeOutlineColor={accent.hex}
                      textColor={colors.textPrimary}
                      theme={{ colors: { background: colors.surfaceLight } }}
                      style={styles.categoryInputField}
                      autoFocus
                    />
                  </View>
                  {/* Category Template Quick Pickers */}
                  <View style={styles.templatesSection}>
                    <Text style={styles.templatesHeaderLabel}>POPULAR TEMPLATES</Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.templatesRow}
                    >
                      {(manageCategoryTab === 'income'
                        ? POPULAR_INCOME_TEMPLATES
                        : POPULAR_CATEGORY_TEMPLATES
                      ).map((tmpl) => {
                        const activeList =
                          manageCategoryTab === 'income' ? incomeCategories : categories;
                        const isAdded = activeList.some((c) => c.toLowerCase() === tmpl.toLowerCase());
                        const isCurrent = categoryInputValue.trim().toLowerCase() === tmpl.toLowerCase();
                        return (
                          <TouchableOpacity
                            key={tmpl}
                            onPress={() => {
                              Haptics.selectionAsync().catch(() => {});
                              setCategoryInputValue(tmpl);
                            }}
                            style={[
                              styles.templateChip,
                              isCurrent && { borderColor: accent.hex, backgroundColor: accent.hex + '1A' },
                              isAdded && !isCurrent && { opacity: 0.6 },
                            ]}
                          >
                            <Ionicons
                              name={getCategoryIcon(tmpl, manageCategoryTab)}
                              size={12}
                              color={isCurrent ? accent.hex : colors.textSecondary}
                              style={{ marginRight: 4 }}
                            />
                            <Text
                              style={[
                                styles.templateChipText,
                                isCurrent && { color: accent.hex, fontWeight: '700' },
                              ]}
                            >
                              {tmpl} {isAdded ? '✓' : ''}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                  <View style={styles.categoryInputButtonsRow}>
                    <TouchableOpacity
                      onPress={handleCancelCategoryInput}
                      style={styles.categoryInputCancelBtn}
                    >
                      <Text style={styles.categoryInputCancelText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={handleSaveCategory}
                      style={[styles.categoryInputSaveBtn, { backgroundColor: accent.hex }]}
                    >
                      <Text style={styles.categoryInputSaveText}>
                        {editingCategory ? 'Save Changes' : 'Add Category'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {(manageCategoryTab === 'income' ? incomeCategories : categories).length === 0 ? (
                <View style={styles.emptySourcesContainer}>
                  <Ionicons name="pricetags-outline" size={48} color={colors.textMuted} />
                  <Text style={styles.emptySourcesText}>No categories found.</Text>
                </View>
              ) : (
                <YouTubeStyleDraggableList
                  data={manageCategoryTab === 'income' ? incomeCategories : categories}
                  keyExtractor={(cat) => `${manageCategoryTab}_${cat}`}
                  onReorder={manageCategoryTab === 'income' ? reorderIncomeCategories : reorderCategories}
                  colors={colors}
                  accentColor={accent.hex}
                  itemHeight={manageCategoryTab === 'expense' ? 78 : 66}
                  gap={8}
                  onDragBegin={() => setIsCategoriesDragging(true)}
                  onDragEnd={() => setIsCategoriesDragging(false)}
                  renderContent={(cat) => {
                    const amt =
                      manageCategoryTab === 'income'
                        ? incomeCategoryMap[cat] || 0
                        : categorySpendingMap[cat] || 0;
                    const catIcon = getCategoryIconProps(cat, manageCategoryTab);
                    const isHiddenFromChart =
                      manageCategoryTab === 'expense' &&
                      isCategoryExcludedFromSpending(cat, excludedSpendingCategories);

                    return (
                      <TouchableOpacity
                        style={[styles.draggableContentRow, isHiddenFromChart && { opacity: 0.65 }]}
                        onPress={() => handleStartEditCategory(cat)}
                        activeOpacity={0.7}
                      >
                        <View style={[styles.managerItemIconBadge, { backgroundColor: catIcon.color + '18' }]}>
                          <Ionicons name={catIcon.name} size={18} color={catIcon.color} />
                        </View>

                        <View style={styles.managerItemTextCol}>
                          <Text style={styles.managerItemName} numberOfLines={1} ellipsizeMode="tail">
                            {cat}
                          </Text>
                          <Text
                            style={[
                              styles.managerItemBalance,
                              TYPOGRAPHY.tabularText,
                              {
                                color:
                                  amt > 0
                                    ? manageCategoryTab === 'income'
                                      ? colors.income
                                      : accent.hex
                                    : colors.textMuted,
                              },
                            ]}
                            numberOfLines={1}
                            ellipsizeMode="tail"
                          >
                            ₹{amt.toLocaleString('en-IN', { maximumFractionDigits: 0 })}{' '}
                            <Text style={styles.managerItemType}>
                              {manageCategoryTab === 'income' ? 'received' : 'spent'}
                            </Text>
                          </Text>
                        </View>
                      </TouchableOpacity>
                    );
                  }}
                  renderActions={(cat) => {
                    const isHiddenFromChart =
                      manageCategoryTab === 'expense' &&
                      isCategoryExcludedFromSpending(cat, excludedSpendingCategories);
                    const isFallbackCategory =
                      cat.toLowerCase() === 'other' || cat.toLowerCase() === 'others';

                    if (manageCategoryTab === 'income') {
                      return (
                        <View style={styles.managerItemActions}>
                          <EditButton
                            size={28}
                            iconSize={14}
                            onPress={() => handleStartEditCategory(cat)}
                          />
                          {!isFallbackCategory && (
                            <TouchableOpacity
                              onPress={() => setCategoryDeleteTarget(cat)}
                              style={[styles.managerCircleBtn, styles.managerDeleteCircleBtn]}
                              hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                            >
                              <Ionicons name="trash-outline" size={14} color={colors.alert} />
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    }

                    return (
                      <View style={styles.categoryActionsStack}>
                        <View style={styles.categoryActionsTopRow}>
                          <EditButton
                            size={26}
                            iconSize={13}
                            onPress={() => handleStartEditCategory(cat)}
                          />
                          {!isFallbackCategory && (
                            <TouchableOpacity
                              onPress={() => setCategoryDeleteTarget(cat)}
                              style={[styles.categorySmallIconBtn, styles.managerDeleteCircleBtn]}
                              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                            >
                              <Ionicons name="trash-outline" size={13} color={colors.alert} />
                            </TouchableOpacity>
                          )}
                        </View>

                        <TouchableOpacity
                          onPress={() => {
                            Haptics.selectionAsync().catch(() => {});
                            toggleCategorySpendingVisibility(cat);
                          }}
                          style={[
                            styles.categoryChartPill,
                            {
                              backgroundColor: isHiddenFromChart ? accent.hex + '18' : colors.surfaceLight,
                              borderColor: isHiddenFromChart ? accent.hex + '66' : colors.border,
                            },
                          ]}
                          hitSlop={{ top: 4, bottom: 6, left: 6, right: 4 }}
                          accessibilityLabel={
                            isHiddenFromChart
                              ? `Show ${cat} in Spending chart`
                              : `Hide ${cat} from Spending chart`
                          }
                        >
                          <Ionicons
                            name={isHiddenFromChart ? 'eye-off-outline' : 'eye-outline'}
                            size={12}
                            color={isHiddenFromChart ? accent.hex : colors.textSecondary}
                          />
                          <Text
                            style={[
                              styles.categoryChartPillText,
                              { color: isHiddenFromChart ? accent.hex : colors.textSecondary },
                            ]}
                          >
                            {isHiddenFromChart ? 'Hidden' : 'In chart'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    );
                  }}
                />
              )}
            </KeyboardAwareScrollView>

            {/* Fixed Bottom Action Bar */}
            {!showAddCategoryInput && (
              <View style={[styles.managerBottomBar, { paddingBottom: Math.max(insets.bottom, 20) }]}>
                <TactileButton
                  onPress={() => {
                    setEditingCategory(null);
                    setCategoryInputValue('');
                    setShowAddCategoryInput(true);
                  }}
                  style={[styles.managerPrimaryAddBtn, { backgroundColor: accent.hex }]}
                >
                  <Ionicons name="add" size={20} color={colors.onPrimary} />
                  <Text style={styles.managerPrimaryAddBtnText}>Add New Category</Text>
                </TactileButton>
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* DELETE CATEGORY CONFIRMATION MODAL */}
      <Modal
        visible={!!categoryDeleteTarget}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setCategoryDeleteTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.deleteConfirmModalCard}>
            <View style={styles.deleteModalIconBadge}>
              <Ionicons name="trash-outline" size={28} color={colors.alert} />
            </View>

            <Text style={styles.modalTitle}>Delete Category?</Text>

            <Text style={styles.deleteModalExplanation}>
              Are you sure you want to remove <Text style={{ fontWeight: '700', color: colors.textPrimary }}>"{categoryDeleteTarget}"</Text>? All {manageCategoryTab} transactions in active months will be moved to "{(manageCategoryTab === 'income' ? incomeCategories : categories).find((c) => c.toLowerCase() === 'others') || 'Other'}" without deleting any transaction history. Past locked months remain preserved.
            </Text>

            <View style={styles.deleteModalActionList}>
              <TactileButton
                onPress={handleConfirmDeleteCategory}
                style={[styles.modalPrimaryBtn, { backgroundColor: colors.alert, paddingVertical: 12 }]}
              >
                <Text style={styles.modalPrimaryBtnText}>Delete Category</Text>
              </TactileButton>

              <TouchableOpacity
                onPress={() => setCategoryDeleteTarget(null)}
                style={styles.modalSecondaryBtn}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* DELETE MONTHLY BUDGET CONFIRMATION MODAL */}
      <Modal
        visible={deleteBudgetModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => { if (!isDeletingBudget) setDeleteBudgetModalVisible(false); }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.deleteConfirmModalCard}>
            <View style={styles.deleteModalIconBadge}>
              <Ionicons name="trash-outline" size={28} color={colors.alert} />
            </View>

            <Text style={styles.modalTitle}>Delete Monthly Budget?</Text>

            <Text style={styles.deleteModalExplanation}>
              Are you sure you want to clear your overall monthly budget for {selectedMonth}? The spending limit will be removed from your dashboard.
            </Text>

            <View style={styles.deleteModalActionList}>
              <TactileButton
                onPress={handleConfirmDeleteBudget}
                disabled={isDeletingBudget}
                style={[styles.modalPrimaryBtn, { backgroundColor: colors.alert, paddingVertical: 12 }]}
              >
                <Text style={styles.modalPrimaryBtnText}>
                  {isDeletingBudget ? 'Deleting...' : 'Delete Budget'}
                </Text>
              </TactileButton>

              <TouchableOpacity
                onPress={() => setDeleteBudgetModalVisible(false)}
                disabled={isDeletingBudget}
                style={styles.modalSecondaryBtn}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* MONTH UNLOCK VERIFICATION MODAL */}
      <MonthUnlockModal
        visible={unlockModalVisible}
        month={selectedMonth}
        onClose={() => setUnlockModalVisible(false)}
      />

      {/* CUSTOMIZE NET WORTH MODAL */}
      <Modal
        visible={netWorthCustomizeVisible}
        animationType="slide"
        statusBarTranslucent
        presentationStyle="fullScreen"
        onRequestClose={() => setNetWorthCustomizeVisible(false)}
      >
        <View style={[styles.fullScreenModal, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={styles.managerHeader}>
            <TouchableOpacity
              onPress={() => setNetWorthCustomizeVisible(false)}
              style={styles.managerCloseBtn}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            >
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </TouchableOpacity>

            <View style={styles.managerHeaderCenter}>
              <Text style={styles.managerTitle}>Customize Net Worth</Text>
              <Text style={styles.managerSubtitle}>
                Choose which Money Sources &amp; Loans count toward Total Net Worth
              </Text>
            </View>

            {hasNetWorthFilter ? (
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  resetNetWorthFilters();
                }}
                style={styles.managerCloseBtn}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityLabel="Include all in Net Worth"
              >
                <Ionicons name="refresh-outline" size={18} color={accent.hex} />
              </TouchableOpacity>
            ) : (
              <View style={{ width: 36 }} />
            )}
          </View>

          <ScrollView
            style={styles.managerScroll}
            contentContainerStyle={{ padding: SPACING.lg, paddingBottom: 110, gap: 14 }}
            showsVerticalScrollIndicator={false}
          >
            <View style={[styles.nwPreviewCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Text style={[styles.nwPreviewEyebrow, { color: colors.textMuted }]}>
                RESULTING NET WORTH ({formattedMonthLabel.toUpperCase()})
              </Text>
              <Text style={[styles.nwPreviewValue, TYPOGRAPHY.tabularText, { color: colors.textPrimary }]}>
                {formattedNetWorth}
              </Text>
              <Text style={[styles.nwPreviewSub, { color: colors.textSecondary }]}>
                All real balances stay intact in Money Sources &amp; Borrows.
              </Text>
            </View>

            <Text style={styles.inputSectionLabel}>MONEY SOURCES</Text>
            {effectiveAccounts.map((acc) => {
              const { title, subtitle } = getAccountDisplay(acc);
              const isIncluded = !netWorthExcludedAccountIds.includes(acc.id);
              const effectiveBal =
                isPastMonth || isFutureMonth
                  ? Number(acc.current_balance || 0)
                  : getEffectiveAccountBalance(acc);
              const displayAmt =
                acc.type === 'credit_card'
                  ? `₹${Math.abs(Math.min(0, effectiveBal)).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Due`
                  : `₹${effectiveBal.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

              return (
                <TouchableOpacity
                  key={acc.id}
                  activeOpacity={0.75}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setAccountIncludedInNetWorth(acc.id, !isIncluded);
                  }}
                  style={[
                    styles.nwToggleRow,
                    {
                      backgroundColor: colors.surface,
                      borderColor: isIncluded ? colors.border : colors.border,
                      opacity: isIncluded ? 1 : 0.65,
                    },
                  ]}
                >
                  <BankLogo account={acc} name={title} size={34} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.nwToggleTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                      {title}
                    </Text>
                    <Text style={[styles.nwToggleSub, TYPOGRAPHY.tabularText, { color: colors.textMuted }]} numberOfLines={1}>
                      {subtitle} • {displayAmt}
                    </Text>
                  </View>
                  <Switch
                    value={isIncluded}
                    onValueChange={(val) => {
                      Haptics.selectionAsync().catch(() => {});
                      setAccountIncludedInNetWorth(acc.id, val);
                    }}
                    trackColor={{ false: colors.border, true: accent.hex + '66' }}
                    thumbColor={isIncluded ? accent.hex : colors.textMuted}
                  />
                </TouchableOpacity>
              );
            })}

            <Text style={[styles.inputSectionLabel, { marginTop: 6 }]}>LOANS &amp; BORROWS</Text>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setNetWorthFilter({ excludeLent: !netWorthExcludeLent });
              }}
              style={[
                styles.nwToggleRow,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: netWorthExcludeLent ? 0.65 : 1,
                },
              ]}
            >
              <View style={[styles.nwLoanIconBadge, { backgroundColor: `${colors.success}18` }]}>
                <Ionicons name="arrow-up-circle" size={18} color={colors.success} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.nwToggleTitle, { color: colors.textPrimary }]}>
                  Lent (Receivable)
                </Text>
                <Text style={[styles.nwToggleSub, TYPOGRAPHY.tabularText, { color: colors.textMuted }]}>
                  +₹{totalLent.toLocaleString('en-IN', { maximumFractionDigits: 0 })} across {pendingLentCount} {pendingLentCount === 1 ? 'person' : 'people'}
                </Text>
              </View>
              <Switch
                value={!netWorthExcludeLent}
                onValueChange={(val) => {
                  Haptics.selectionAsync().catch(() => {});
                  setNetWorthFilter({ excludeLent: !val });
                }}
                trackColor={{ false: colors.border, true: accent.hex + '66' }}
                thumbColor={!netWorthExcludeLent ? accent.hex : colors.textMuted}
              />
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.75}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setNetWorthFilter({ excludeBorrowed: !netWorthExcludeBorrowed });
              }}
              style={[
                styles.nwToggleRow,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: netWorthExcludeBorrowed ? 0.65 : 1,
                },
              ]}
            >
              <View style={[styles.nwLoanIconBadge, { backgroundColor: `${colors.warning}18` }]}>
                <Ionicons name="arrow-down-circle" size={18} color={colors.warning} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.nwToggleTitle, { color: colors.textPrimary }]}>
                  Borrowed (Payable)
                </Text>
                <Text style={[styles.nwToggleSub, TYPOGRAPHY.tabularText, { color: colors.textMuted }]}>
                  −₹{totalBorrowed.toLocaleString('en-IN', { maximumFractionDigits: 0 })} across {pendingBorrowedCount} {pendingBorrowedCount === 1 ? 'person' : 'people'}
                </Text>
              </View>
              <Switch
                value={!netWorthExcludeBorrowed}
                onValueChange={(val) => {
                  Haptics.selectionAsync().catch(() => {});
                  setNetWorthFilter({ excludeBorrowed: !val });
                }}
                trackColor={{ false: colors.border, true: accent.hex + '66' }}
                thumbColor={!netWorthExcludeBorrowed ? accent.hex : colors.textMuted}
              />
            </TouchableOpacity>
          </ScrollView>

          <View style={[styles.managerBottomBar, { paddingBottom: Math.max(insets.bottom, 20), flexDirection: 'row', gap: 10 }]}>
            {hasNetWorthFilter && (
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  resetNetWorthFilters();
                }}
                style={[styles.modalCancelPillBtn, { flex: 0.45 }]}
              >
                <Text style={styles.modalCancelPillBtnText}>Include All</Text>
              </TouchableOpacity>
            )}
            <TactileButton
              onPress={() => setNetWorthCustomizeVisible(false)}
              style={[styles.managerPrimaryAddBtn, { flex: 1, backgroundColor: accent.hex }]}
            >
              <Text style={styles.managerPrimaryAddBtnText}>Done</Text>
            </TactileButton>
          </View>
        </View>
      </Modal>
    </View>
  );
};

function getStyles(colors: ThemeColors) {
  return StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xs,
    backgroundColor: colors.background,
  },
  appGreeting: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  appName: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  topRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  profileHeaderPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 4,
    paddingRight: 8,
    paddingVertical: 4,
    borderRadius: 20,
    borderWidth: 1,
  },
  profileHeaderAvatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  profileHeaderFallbackAvatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileHeaderName: {
    fontSize: 13,
    fontWeight: '700',
    maxWidth: 110,
  },
  avatarPill: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceLight,
  },
  avatarText: {
    fontSize: 13,
    fontWeight: '800',
  },
  settingsIconBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  monthSelectorContainer: {
    alignItems: 'center',
    paddingVertical: SPACING.xs,
    backgroundColor: 'transparent',
    zIndex: 20,
  },
  returnCurrentMonthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.15,
    shadowRadius: 2,
    elevation: 2,
  },
  returnCurrentMonthText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  monthSelectorCapsule: {
    width: 280,
    maxWidth: '85%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: SPACING.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 26,
    alignSelf: 'center',
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 5,
  },
  arrowBtn: {
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  monthLabelText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  capsuleCenterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  capsuleLockBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
  },
  capsuleLockBadgeLocked: {
    backgroundColor: colors.surfaceLight,
    borderColor: colors.border,
  },
  capsuleLockBadgeUnlocked: {
    backgroundColor: colors.surfaceLight,
    borderColor: colors.border,
  },
  capsuleLockTimerText: {
    fontSize: 10,
    fontWeight: '700',
  },
  budgetLockedTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  budgetLockedTagText: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  historicalSnapshotPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  historicalSnapshotText: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  scrollWrapper: {
    flex: 1,
    position: 'relative',
  },
  topFadeGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 24,
    zIndex: 10,
  },
  scrollContent: {
    padding: SPACING.lg,
  },
  netWorthCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  netWorthHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  netWorthEyebrow: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  netWorthHeroNumber: {
    fontSize: 32,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  netWorthInfoBtn: {
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  netWorthCalloutCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
    marginBottom: 4,
  },
  netWorthCalloutHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  netWorthCalloutDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  netWorthCalloutTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  netWorthCalloutBody: {
    fontSize: 11,
    lineHeight: 16,
  },
  netWorthDeltaBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
  },
  netWorthDeltaText: {
    fontSize: 11,
    fontWeight: '700',
  },
  quickAddPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    gap: 4,
  },
  quickAddPillText: {
    color: colors.textInverse,
    fontSize: 12,
    fontWeight: '700',
  },
  netWorthDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: SPACING.md,
  },
  breakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  breakdownItem: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  breakdownLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginBottom: 2,
  },
  breakdownLabel: {
    color: colors.textMuted,
    fontSize: 9.5,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  breakdownValue: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  cardHeaderLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: SPACING.xs,
  },
  cardHeaderWithAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
  },
  cardHeaderAction: {
    fontSize: 12,
    fontWeight: '700',
  },
  borrowEmptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: SPACING.sm,
  },
  borrowEmptyText: {
    color: colors.textSecondary,
    fontSize: 12,
    flex: 1,
  },
  borrowOverviewContent: {
    gap: SPACING.sm,
  },
  borrowStatsRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  borrowStatBox: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    padding: SPACING.sm,
  },
  borrowStatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 4,
  },
  borrowStatBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  borrowStatAmount: {
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 2,
  },
  borrowStatSub: {
    fontSize: 11,
    color: colors.textSecondary,
  },
  borrowMiniList: {
    gap: 6,
    marginTop: 4,
  },
  borrowMiniItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 6,
    backgroundColor: colors.surfaceVariant,
  },
  borrowMiniLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  borrowMiniBadge: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  borrowMiniName: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textPrimary,
    flex: 1,
  },
  borrowMiniAmount: {
    fontSize: 12,
    fontWeight: '700',
    marginLeft: 8,
  },
  aiOverviewLoadingBox: {
    paddingVertical: SPACING.lg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  aiOverviewLoadingText: {
    color: colors.textSecondary,
    fontSize: 12,
    textAlign: 'center',
  },
  aiOverviewContentBox: {
    gap: 10,
  },
  aiOverviewParagraph: {
    color: colors.textPrimary,
    fontSize: 13,
    lineHeight: 20,
    fontWeight: '500',
  },
  aiOverviewMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  aiOverviewMetaText: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '600',
  },
  byokTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  byokTagText: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  aiOverviewEmptyBox: {
    gap: 12,
  },
  aiOverviewEmptyDesc: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  aiGenerateBtn: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  aiGenerateBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  aiOverviewErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    padding: 8,
    borderRadius: 6,
    backgroundColor: colors.alertMuted,
    borderWidth: 1,
    borderColor: colors.alert,
  },
  aiOverviewErrorText: {
    color: colors.alert,
    fontSize: 11,
    flex: 1,
  },
  aiOverviewGatedBox: {
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.sm,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  aiOverviewGatedIconBadge: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  aiOverviewGatedTitle: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
    lineHeight: 18,
  },
  aiOverviewGatedSub: {
    fontSize: 11,
    fontWeight: '500',
    textAlign: 'center',
    lineHeight: 15,
  },
  aiSectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  aiSectionBody: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '500',
  },
  manageIconBtn: {
    width: 28,
    height: 28,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  budgetContent: {
    marginTop: SPACING.xs,
  },
  budgetStatusLine: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
    marginBottom: SPACING.xs,
  },
  budgetProgressBar: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.surfaceLight,
    marginVertical: SPACING.xs,
  },
  budgetMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: SPACING.xs,
  },
  budgetRemainingLabel: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  budgetPercentText: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyCardContent: {
    paddingVertical: SPACING.sm,
  },
  emptyCardText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  sourcesList: {
    gap: SPACING.md,
    marginTop: SPACING.xs,
  },
  sourceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sourceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    flexShrink: 1,
    marginRight: SPACING.sm,
  },
  sourceIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
  },
  sourceIconText: {
    fontSize: 16,
  },
  sourceName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  sourceSub: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '500',
  },
  sourceAmount: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  sourceRightCol: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  creditCardSourceRow: {
    gap: 6,
  },
  sourceSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
    paddingBottom: 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.border + '50',
  },
  sourceSectionTitle: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  sourceSectionBadge: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  creditCardSourceContainer: {
    backgroundColor: colors.surfaceLight + '30',
    borderRadius: 8,
    padding: SPACING.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cardActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
    paddingTop: SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border + '40',
  },
  payBillActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  payBillActionPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  moneySourcesTransferBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  moneySourcesTransferBtnText: {
    fontSize: 11,
    fontWeight: '700',
  },
  cardExpenseActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.surfaceLight,
  },
  cardExpenseActionPillText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  addCreditCardBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: SPACING.sm,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.border,
  },
  addCreditCardBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  availCreditPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
    alignSelf: 'flex-start',
    backgroundColor: colors.surfaceLight,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
  },
  availCreditText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  creditCalcBox: {
    backgroundColor: colors.surfaceLight,
    borderRadius: 8,
    padding: SPACING.sm,
    marginTop: SPACING.xs,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 2,
  },
  creditCalcSub: {
    color: colors.textMuted,
    fontSize: 11,
  },
  creditCalcMain: {
    fontSize: 13,
    fontWeight: '700',
  },
  payBillModalCard: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: SPACING.lg,
    maxHeight: '85%',
    width: '100%',
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalSubTitle: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  billDueSummaryBox: {
    backgroundColor: colors.alert + '15',
    borderWidth: 1,
    borderColor: colors.alert + '40',
    borderRadius: 8,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    gap: 4,
  },
  billDueLabel: {
    color: colors.alert,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  billDueAmount: {
    color: colors.alert,
    fontSize: 22,
    fontWeight: '800',
  },
  billDueHelp: {
    color: colors.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  quickPayChipsRow: {
    flexDirection: 'row',
    marginTop: 6,
    marginBottom: SPACING.xs,
  },
  quickPayChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: colors.surfaceLight,
  },
  quickPayChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  paySourceList: {
    gap: 8,
    marginBottom: SPACING.md,
  },
  paySourceItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: SPACING.sm,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  paySourceItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  paySourceName: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  paySourceBalance: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  creditProgressBar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceLight,
    marginTop: 4,
  },
  categoriesList: {
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  categorySpendRow: {
    gap: 2,
  },
  categorySpendHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  categorySpendName: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  categorySpendAmount: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  categoryProgressBar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceLight,
  },
  floatingAddBtn: {
    position: 'absolute',
    bottom: 24,
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 10,
    zIndex: 999,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 6,
  },
  floatingAddBtnText: {
    color: colors.textInverse,
    fontSize: 32,
    fontWeight: '600',
    lineHeight: 34,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.lg,
  },
  modalCard: {
    width: '100%',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: SPACING.lg,
  },
  modalTitle: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: SPACING.sm,
  },
  modalBodyText: {
    color: colors.textSecondary,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: SPACING.lg,
  },
  modalButtonRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACING.sm,
  },
  modalSecondaryBtn: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalSecondaryBtnText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  modalPrimaryBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: 6,
  },
  modalPrimaryBtnText: {
    color: colors.textInverse,
    fontSize: 13,
    fontWeight: '700',
  },
  manageSourcesModalCard: {
    width: '100%',
    maxHeight: '85%',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: SPACING.lg,
  },
  manageCategoriesModalCard: {
    width: '100%',
    maxHeight: '80%',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: SPACING.lg,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  modalCloseText: {
    color: colors.textSecondary,
    fontSize: 16,
    padding: SPACING.xs,
  },
  modalEditForm: {
    maxHeight: 450,
  },
  inputLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginTop: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  modalInput: {
    backgroundColor: colors.surfaceLight,
    marginBottom: SPACING.xs,
  },
  typeToggleRow: {
    flexDirection: 'row',
    gap: SPACING.xs,
    marginBottom: SPACING.xs,
  },
  typeToggleBtn: {
    flex: 1,
    paddingVertical: SPACING.sm,
    alignItems: 'center',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  typeToggleBtnText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  presetScroll: {
    flexDirection: 'row',
    marginBottom: SPACING.xs,
  },
  presetChip: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceLight,
    marginRight: SPACING.xs,
  },
  presetChipText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  modalActionButtons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACING.sm,
    marginTop: SPACING.lg,
  },
  cancelBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
  },
  cancelBtnText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  saveSourceBtn: {
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
    borderRadius: 6,
  },
  saveSourceBtnText: {
    color: colors.textInverse,
    fontSize: 13,
    fontWeight: '700',
  },
  sourcesListModal: {
    maxHeight: 350,
  },
  fullScreenModal: {
    flex: 1,
    backgroundColor: colors.background,
  },
  fullScreenModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  modalBackNavBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalHeaderTitleBlock: {
    flex: 1,
    marginHorizontal: SPACING.md,
  },
  fullScreenModalTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  fullScreenModalSubtitle: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  modalHeaderAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
  },
  modalHeaderAddText: {
    fontSize: 12,
    fontWeight: '700',
  },
  fullScreenModalScroll: {
    flex: 1,
    padding: SPACING.lg,
  },
  inputSectionLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginTop: SPACING.md,
    marginBottom: 6,
  },
  inputSubLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  typeSelectorGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: SPACING.md,
  },
  typeSelectorCard: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  typeSelectorCardText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  presetSectionBlock: {
    marginBottom: SPACING.sm,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetGridItem: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: 8,
  },
  presetIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetInfoCol: {
    flex: 1,
  },
  presetItemTitle: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  presetItemSub: {
    color: colors.textMuted,
    fontSize: 10,
  },
  customPickerSection: {
    backgroundColor: colors.surfaceLight,
    borderRadius: 10,
    padding: SPACING.md,
    marginTop: SPACING.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  colorPaletteRow: {
    flexDirection: 'row',
    gap: 10,
    flexWrap: 'wrap',
    marginTop: 4,
  },
  colorCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  colorCircleActive: {
    borderWidth: 3,
    borderColor: colors.textPrimary,
  },
  iconScrollRow: {
    flexDirection: 'row',
    paddingVertical: 4,
  },
  iconPickBtn: {
    width: 40,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  fullScreenModalBottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: SPACING.lg,
    paddingTop: 12,
    paddingBottom: 14,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  modalCancelPillBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceLight,
  },
  modalCancelPillBtnText: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: '700',
  },
  modalSavePillBtn: {
    flex: 2,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalSavePillBtnText: {
    color: colors.textInverse,
    fontSize: 14,
    fontWeight: '700',
  },
  managerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.background,
  },
  managerCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  managerHeaderCenter: {
    flex: 1,
    paddingHorizontal: SPACING.md,
  },
  managerTitle: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  managerSubtitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '500',
    marginTop: 2,
  },
  managerHeaderActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
  },
  managerHeaderActionText: {
    fontSize: 12,
    fontWeight: '700',
  },
  managerScroll: {
    flex: 1,
  },
  managerScrollContent: {
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    paddingBottom: 110,
  },
  managerItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: SPACING.md,
    backgroundColor: colors.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
    gap: 12,
  },
  managerItemIconBadge: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  draggableContentRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  managerItemContent: {
    flex: 1,
    justifyContent: 'center',
  },
  managerItemTextCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  managerItemName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 2,
  },
  managerItemMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  managerItemType: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '500',
  },
  managerItemBullet: {
    color: colors.textMuted,
    fontSize: 10,
  },
  managerItemBalance: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  managerItemActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  managerCircleBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  managerBtnDisabled: {
    opacity: 0.25,
    backgroundColor: 'transparent',
    borderColor: 'transparent',
  },
  managerDeleteCircleBtn: {
    backgroundColor: colors.alert + '14',
    borderColor: colors.alert + '35',
  },
  managerBottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: SPACING.lg,
    paddingTop: 12,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  managerPrimaryAddBtn: {
    height: 50,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  managerPrimaryAddBtnText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  categoryInputCard: {
    backgroundColor: colors.surface,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    gap: 10,
  },
  categoryInputCardTitle: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  categoryInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  categoryInputField: {
    flex: 1,
    backgroundColor: colors.surfaceLight,
    height: 42,
  },
  categoryInputButtonsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  categoryInputCancelBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  categoryInputCancelText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  categoryInputSaveBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 6,
  },
  categoryInputSaveText: {
    color: colors.textInverse,
    fontSize: 12,
    fontWeight: '700',
  },
  templatesSection: {
    marginVertical: 4,
  },
  templatesHeaderLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textMuted,
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  templatesRow: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 2,
  },
  templateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  templateChipText: {
    fontSize: 11,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  categorySpendLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  categoryMiniIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteConfirmModalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: SPACING.xl,
    alignItems: 'center',
    alignSelf: 'center',
  },
  deleteModalIconBadge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.alert + '15',
    borderWidth: 1,
    borderColor: colors.alert + '40',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.md,
  },
  deleteModalExplanation: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    marginVertical: SPACING.md,
  },
  deleteModalActionList: {
    width: '100%',
    gap: SPACING.sm,
  },
  forceDeleteSourceBtn: {
    paddingVertical: 12,
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.alert + '50',
    backgroundColor: colors.alert + '15',
  },
  forceDeleteSourceBtnText: {
    color: colors.alert,
    fontSize: 13,
    fontWeight: '700',
  },
  emptySourcesContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    gap: 12,
  },
  emptySourcesText: {
    color: colors.textMuted,
    fontSize: 14,
  },
  syncRequiredPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.warningMuted,
    borderColor: colors.warning,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  syncRequiredPillText: {
    color: colors.warning,
    fontSize: 11,
    fontWeight: '700',
  },
  syncSheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.md,
  },
  syncSheetHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  syncSheetDescription: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: SPACING.sm,
  },
  syncSheetEmptyText: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    paddingVertical: SPACING.xl,
  },
  syncItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceLight,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
  },
  syncItemInfoCol: {
    flex: 1,
    marginRight: SPACING.sm,
  },
  syncItemAccountName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 2,
  },
  syncItemDiffText: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 2,
  },
  syncItemDateText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  syncItemActionsCol: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  syncItemLogBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  syncItemLogBtnText: {
    color: colors.textInverse,
    fontSize: 12,
    fontWeight: '700',
  },
  syncItemDismissBtn: {
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  syncItemDismissBtnText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  modalAccountSubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    marginTop: 2,
  },
  calibrationInfoBox: {
    backgroundColor: colors.surfaceLight,
    padding: SPACING.md,
    borderRadius: 8,
    marginBottom: SPACING.sm,
  },
  calibrationInfoLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  calibrationCurrentBalance: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: '800',
  },
  diffPreviewBox: {
    backgroundColor: colors.surfaceLight,
    padding: SPACING.md,
    borderRadius: 8,
    marginVertical: SPACING.md,
  },
  diffPreviewLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  diffPreviewAmount: {
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 4,
  },
  diffHelpText: {
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  calibrationActionsCol: {
    gap: SPACING.sm,
    marginTop: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  managerSyncBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: colors.warningMuted,
    borderColor: colors.warning,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  managerSyncBadgeText: {
    color: colors.warning,
    fontSize: 10,
    fontWeight: '700',
  },
  sourceSubMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 1,
  },
  sourceCalibrationBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  sourceCalibrationBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  editCalibrationHintBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: SPACING.md,
    marginTop: SPACING.sm,
  },
  editCalibrationHintText: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
  },
  netWorthCustomizeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 26,
    borderRadius: 8,
    borderWidth: 1,
  },
  netWorthCustomizeBtnText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  excludedHintSubtext: {
    fontSize: 10.5,
    fontWeight: '600',
    marginTop: 6,
  },
  showingExcludedPill: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  showingExcludedPillText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  excludedSummaryBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: SPACING.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  excludedSummaryLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
    minWidth: 0,
  },
  excludedSummaryTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  excludedSummarySub: {
    fontSize: 11,
    marginTop: 1,
  },
  excludedSummaryActionPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  excludedSummaryActionText: {
    fontSize: 11,
    fontWeight: '700',
  },
  categoryActionsStack: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 5,
  },
  categoryActionsTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  categorySmallIconBtn: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryChartPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 8,
    height: 24,
    borderRadius: 999,
    borderWidth: 1,
  },
  categoryChartPillText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  netWorthSourceToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: SPACING.md,
  },
  netWorthSourceToggleTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  netWorthSourceToggleSub: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  nwPreviewCard: {
    borderWidth: 1,
    borderRadius: 12,
    padding: SPACING.md,
  },
  nwPreviewEyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  nwPreviewValue: {
    fontSize: 26,
    fontWeight: '800',
    marginTop: 4,
  },
  nwPreviewSub: {
    fontSize: 11,
    marginTop: 4,
  },
  nwToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  nwToggleTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  nwToggleSub: {
    fontSize: 11.5,
    marginTop: 2,
  },
  nwLoanIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
}
