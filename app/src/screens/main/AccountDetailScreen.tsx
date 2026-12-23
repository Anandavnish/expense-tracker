import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  KeyboardAvoidingView,
  Platform,
  Alert,
  TextInput as RNTextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { ProgressBar, TextInput } from 'react-native-paper';
import { useAuthStore } from '../../store/authStore';
import {
  useFinanceStore,
  calculateCreditCardCycleDues,
  getHistoricalAccountBalances,
  getCurrentMonthString,
  getAccountCalibrationStatus,
} from '../../store/financeStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SPACING, TYPOGRAPHY, ThemeColors } from '../../theme/tokens';
import { TactileButton } from '../../components/TactileButton';
import { TransactionRow } from '../../components/TransactionRow';
import { KeyboardAwareScrollView } from '../../components/KeyboardAwareScrollView';
import { BankLogo } from '../../components/BankLogo';
import { EditIcon } from '../../components/EditButton';
import { useKeyboard } from '../../hooks/useKeyboard';
import { AccountType, BankPreset } from '../../types/database';

interface AccountDetailScreenProps {
  navigation?: any;
  route?: {
    params?: {
      accountId?: string;
      selectedMonth?: string;
    };
  };
}

const BANK_PRESETS: { name: BankPreset; code: string }[] = [
  { name: 'SBI', code: 'SBI' },
  { name: 'India Post', code: 'India Post' },
  { name: 'HDFC', code: 'HDFC' },
  { name: 'Canara', code: 'Canara' },
  { name: 'PNB', code: 'PNB' },
  { name: 'BOB', code: 'BOB' },
  { name: 'Fino', code: 'Fino' },
  { name: 'Slice', code: 'Slice' },
  { name: 'Custom', code: 'Custom' },
];

export const AccountDetailScreen: React.FC<AccountDetailScreenProps> = ({
  navigation,
  route,
}) => {
  const insets = useSafeAreaInsets();
  const { user } = useAuthStore();
  const { accent, colors } = useSettingsStore();
  const styles = useMemo(() => getStyles(colors), [colors]);
  const accountId = route?.params?.accountId;
  const { keyboardHeight, isKeyboardVisible } = useKeyboard();

  const {
    accounts,
    transactions,
    selectedMonth: storeSelectedMonth,
    updateAccountOptimistic,
    calibrateAccountBalance,
    clearAccountCalibration,
    deleteAccountOptimistic,
    payCreditCardBill,
  } = useFinanceStore();

  const activeMonth = route?.params?.selectedMonth || storeSelectedMonth || getCurrentMonthString();
  const currentMonthStr = getCurrentMonthString();
  const isPastMonth = activeMonth < currentMonthStr;

  const formattedMonthLabel = useMemo(() => {
    try {
      const [y, m] = activeMonth.split('-');
      const d = new Date(parseInt(y, 10), parseInt(m, 10) - 1, 1);
      return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    } catch {
      return activeMonth;
    }
  }, [activeMonth]);

  const account = useMemo(() => {
    if (isPastMonth) {
      const historicalAccounts = getHistoricalAccountBalances(accounts, transactions, activeMonth);
      return historicalAccounts.find((a) => a.id === accountId) || accounts.find((a) => a.id === accountId);
    }
    return accounts.find((a) => a.id === accountId);
  }, [accounts, transactions, accountId, isPastMonth, activeMonth]);

  const liquidAccounts = useMemo(
    () => accounts.filter((a) => a.type === 'bank' || a.type === 'cash'),
    [accounts]
  );

  // Filter transactions strictly for this account and strictly for the active month (both current and past months)
  const accountTransactions = useMemo(() => {
    return transactions
      .filter((t) => {
        if (t.account_id !== accountId) return false;
        const txDate = t.date || t.created_at || '';
        return txDate.startsWith(activeMonth);
      })
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [transactions, accountId, activeMonth]);

  // Transaction filter: 'all' | 'expense' | 'income'
  const [filterType, setFilterType] = useState<'all' | 'expense' | 'income'>('all');

  const filteredTransactions = useMemo(() => {
    if (filterType === 'all') return accountTransactions;
    return accountTransactions.filter((t) => t.type === filterType);
  }, [accountTransactions, filterType]);

  // Computed account stats
  const totalInflow = useMemo(() => {
    return accountTransactions
      .filter((t) => t.type === 'income' || t.type === 'borrow_taken' || t.type === 'loan_repayment_received')
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);
  }, [accountTransactions]);

  const totalOutflow = useMemo(() => {
    return accountTransactions
      .filter((t) => t.type === 'expense' || t.type === 'borrow_given' || t.type === 'loan_repayment_sent')
      .reduce((sum, t) => sum + Number(t.amount || 0), 0);
  }, [accountTransactions]);

  const cycleDues = useMemo(() => {
    if (!account || account.type !== 'credit_card') return null;
    let refDate: string | undefined;
    if (isPastMonth) {
      const [yStr, mStr] = activeMonth.split('-');
      const lastDay = new Date(parseInt(yStr, 10), parseInt(mStr, 10), 0).getDate();
      refDate = `${activeMonth}-${String(lastDay).padStart(2, '0')}`;
    }
    return calculateCreditCardCycleDues(account, transactions, refDate);
  }, [account, transactions, isPastMonth, activeMonth]);

  // Comprehensive Edit Modal state (Metadata-only; balance is handled via Calibration)
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<AccountType>('bank');
  const [editBankPreset, setEditBankPreset] = useState<BankPreset>('HDFC');
  const [editCreditLimit, setEditCreditLimit] = useState('');
  const [editBillingCycleDay, setEditBillingCycleDay] = useState('');
  const [editPaymentDueDay, setEditPaymentDueDay] = useState('');
  const [editCurrentStatementBilledDue, setEditCurrentStatementBilledDue] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Balance Calibration Modal state
  const [calibrateModalVisible, setCalibrateModalVisible] = useState(false);
  const [calibrateInput, setCalibrateInput] = useState('');
  const [calibrateCardMode, setCalibrateCardMode] = useState<'due' | 'available'>('due');
  const [calibrateError, setCalibrateError] = useState<string | null>(null);
  const [isCalibrating, setIsCalibrating] = useState(false);

  // Pay Bill Modal State
  const [payBillModalVisible, setPayBillModalVisible] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [paySourceAccountId, setPaySourceAccountId] = useState('');
  const [isPayingBill, setIsPayingBill] = useState(false);

  // Delete Confirmation Modal State (with Calibration Warning)
  const [deleteConfirmModalVisible, setDeleteConfirmModalVisible] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleOpenPayBill = () => {
    if (!account) return;
    if (isPastMonth) {
      Alert.alert(
        'Historical Snapshot',
        `Credit card bills cannot be settled from a past month view (${formattedMonthLabel}). Please switch to the running month to log bill payments.`
      );
      return;
    }
    const dues = calculateCreditCardCycleDues(account, transactions);
    const suggested = dues.isSplitActive && dues.billedDues > 0 ? dues.billedDues : dues.totalDues;
    setPayAmount(suggested > 0 ? String(suggested) : '');
    setPaySourceAccountId(liquidAccounts[0]?.id || '');
    setPayBillModalVisible(true);
  };

  const handleConfirmPayBill = async () => {
    if (!user || !account || !paySourceAccountId) return;
    if (isPastMonth) return;
    const numAmount = parseFloat(payAmount);
    if (isNaN(numAmount) || numAmount <= 0) return;
    setIsPayingBill(true);
    const res = await payCreditCardBill(
      account.id,
      paySourceAccountId,
      numAmount,
      user.id
    );
    setIsPayingBill(false);
    if (res.success) {
      setPayBillModalVisible(false);
    }
  };

  const openEditModal = () => {
    if (!account) return;
    if (isPastMonth) {
      Alert.alert(
        'Historical Snapshot',
        `Account settings cannot be edited for past months (${formattedMonthLabel}).`
      );
      return;
    }
    setEditName(account.name || '');
    setEditType(account.type);
    setEditBankPreset((account.bank_preset as BankPreset) || 'HDFC');
    setEditCreditLimit(account.credit_limit ? String(account.credit_limit) : '');
    setEditBillingCycleDay(account.billing_cycle_day ? String(account.billing_cycle_day) : '');
    setEditPaymentDueDay(account.payment_due_day ? String(account.payment_due_day) : '');
    setEditCurrentStatementBilledDue(
      account.current_statement_billed_due !== undefined && account.current_statement_billed_due !== null
        ? String(account.current_statement_billed_due)
        : ''
    );
    setEditModalVisible(true);
  };

  const openCalibrateModal = () => {
    if (!account) return;
    if (isPastMonth) {
      Alert.alert(
        'Historical Snapshot',
        `Balance calibration is only available in the active running month.`
      );
      return;
    }
    setCalibrateError(null);
    setCalibrateCardMode('due');
    setCalibrateInput('');
    setCalibrateModalVisible(true);
  };

  const parsedCalibrateTargetBalance = useMemo(() => {
    if (!account) return null;
    const trimmed = calibrateInput.trim();
    if (!trimmed) return null;
    const rawNum = parseFloat(trimmed);
    if (isNaN(rawNum) || rawNum < 0) return null;
    if (account.type === 'credit_card') {
      const limitVal = Number(account.credit_limit || 0);
      if (calibrateCardMode === 'available' && limitVal > 0) {
        const computedDue = Math.max(0, limitVal - rawNum);
        return -computedDue;
      }
      return -Math.abs(rawNum);
    }
    return rawNum;
  }, [account, calibrateInput, calibrateCardMode]);

  const calibrationModalPreview = useMemo(() => {
    if (!account || parsedCalibrateTargetBalance === null) return null;
    return getAccountCalibrationStatus({
      ...account,
      calibrated_balance: parsedCalibrateTargetBalance,
    });
  }, [account, parsedCalibrateTargetBalance]);

  const handleApplyCalibration = async () => {
    if (!account || isCalibrating) return;
    if (parsedCalibrateTargetBalance === null) {
      setCalibrateError('Please enter a valid non-negative amount');
      return;
    }
    setCalibrateError(null);
    setIsCalibrating(true);
    try {
      const res = await calibrateAccountBalance(account.id, parsedCalibrateTargetBalance);
      if (!res.success) {
        setCalibrateError(res.error || 'Could not apply calibration');
        return;
      }
      setCalibrateModalVisible(false);
    } finally {
      setIsCalibrating(false);
    }
  };

  const handleDismissCalibration = () => {
    if (!account) return;
    Alert.alert(
      'Dismiss Calibration?',
      'This will remove the latest balance calibration and return the displayed balance to the logged ledger total.',
      [
        { text: 'Keep Active', style: 'cancel' },
        {
          text: 'Dismiss',
          style: 'destructive',
          onPress: async () => {
            await clearAccountCalibration(account.id);
          },
        },
      ]
    );
  };

  const handleSaveAccountEdit = async () => {
    if (!user || !account || isSavingEdit) return;
    setIsSavingEdit(true);

    try {
      const fallbackName =
        editType === 'bank'
          ? editBankPreset ? `Bank (${editBankPreset})` : 'Bank'
          : editType === 'credit_card'
          ? 'Credit Card'
          : 'Cash';

      const finalName = editName.trim() || fallbackName;
      const parsedLimit = editCreditLimit ? parseFloat(editCreditLimit) || null : null;
      const parsedBillingDay =
        editType === 'credit_card' && editBillingCycleDay
          ? Math.min(31, Math.max(1, parseInt(editBillingCycleDay, 10))) || null
          : null;
      const parsedDueDay =
        editType === 'credit_card' && editPaymentDueDay
          ? Math.min(31, Math.max(1, parseInt(editPaymentDueDay, 10))) || null
          : null;
      const parsedBilledDue =
        editType === 'credit_card' && editCurrentStatementBilledDue.trim()
          ? Math.max(0, parseFloat(editCurrentStatementBilledDue) || 0)
          : null;

      // Metadata-only update (balance is managed via Balance Calibration)
      await updateAccountOptimistic(account.id, {
        name: finalName,
        type: editType,
        credit_limit: parsedLimit,
        bank_preset: editType === 'bank' ? editBankPreset : null,
        billing_cycle_day: parsedBillingDay,
        payment_due_day: parsedDueDay,
        current_statement_billed_due: parsedBilledDue,
      });

      setEditModalVisible(false);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleOpenDeleteConfirm = () => {
    setDeleteConfirmModalVisible(true);
  };

  const handleConfirmDelete = async () => {
    if (!account) return;
    setIsDeleting(true);
    await deleteAccountOptimistic(account.id);
    setIsDeleting(false);
    setDeleteConfirmModalVisible(false);
    setEditModalVisible(false);
    navigation?.goBack();
  };

  if (!account) {
    return (
      <View style={[styles.safeArea, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>ACCOUNT DETAILS</Text>
          <View style={{ width: 40 }} />
        </View>
        <View style={styles.notFoundContainer}>
          <Ionicons name="alert-circle-outline" size={48} color={colors.textMuted} />
          <Text style={styles.notFoundText}>Account not found or was removed.</Text>
          <TactileButton
            onPress={() => navigation.goBack()}
            style={[styles.primaryBtn, { backgroundColor: accent.hex }]}
          >
            <Text style={styles.primaryBtnText}>Go Back</Text>
          </TactileButton>
        </View>
      </View>
    );
  }

  const isCreditCard = account.type === 'credit_card';
  const calibration = !isPastMonth ? getAccountCalibrationStatus(account) : null;
  const effectiveBalance = calibration
    ? calibration.effectiveBalance
    : Number(account.current_balance || 0);
  const ledgerBalance = Number(account.current_balance || 0);

  // Credit card specific numbers
  const limit = Number(account.credit_limit || 0);
  const spent = Math.abs(Math.min(0, effectiveBalance));
  const availableCredit = Math.max(0, limit - spent);
  const isOverspent = spent > limit;
  const usedRatio = limit > 0 ? Math.min(spent / limit, 1) : 0;
  const barColor = isOverspent ? colors.alert : usedRatio > 0.8 ? colors.warning : accent.hex;

  const calibratedTimeLabel = (() => {
    if (!account.calibrated_at) return '';
    try {
      const d = new Date(account.calibrated_at);
      if (isNaN(d.getTime())) return '';
      return (
        d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) +
        ' • ' +
        d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      );
    } catch {
      return '';
    }
  })();

  const typeLabel =
    account.type === 'bank'
      ? account.bank_preset ? `Bank · ${account.bank_preset}` : 'Bank Account'
      : account.type === 'credit_card'
      ? 'Credit Card'
      : 'Cash Wallet';

  const displayTitle = account.name?.trim() || typeLabel;
  const displaySubtitle = account.name?.trim() ? typeLabel : null;

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top }]}>
      {/* 1. Header with Back Button */}
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backButton}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>ACCOUNT DETAILS</Text>
        <View style={{ width: 36 }} />
      </View>

      {isPastMonth && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: `${accent.hex}18`,
            borderColor: `${accent.hex}44`,
            borderWidth: 1,
            borderRadius: 8,
            marginHorizontal: SPACING.lg,
            marginBottom: SPACING.sm,
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 8,
          }}
        >
          <Ionicons name="time-outline" size={16} color={accent.hex} />
          <Text style={{ fontSize: 12, color: accent.hex, fontWeight: '700', flex: 1 }}>
            Viewing {formattedMonthLabel} Historical Snapshot • Only {formattedMonthLabel} transactions shown
          </Text>
        </View>
      )}

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 40 }]}
        showsVerticalScrollIndicator={false}
      >

        {/* 2. Account Hero Card */}
        <View style={styles.heroCard}>
          <View style={styles.heroTopRow}>
            <View style={styles.accountIdentity}>
              <BankLogo account={account} name={displayTitle} size={44} />
              <View>
                <Text style={styles.accountNameText}>{displayTitle}</Text>
                {displaySubtitle ? (
                  <View style={styles.accountBadgeRow}>
                    <View style={styles.typeBadge}>
                      <Text style={styles.typeBadgeText}>
                        {displaySubtitle.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                ) : null}
              </View>
            </View>
          </View>

          {/* Balance / Credit Metrics */}
          {isCreditCard ? (
            <View style={styles.creditCardDetailsBox}>
              <View style={styles.balanceHeaderRow}>
                <View>
                  <Text style={styles.balanceLabel}>AVAILABLE CREDIT (LEFT)</Text>
                  <Text style={[styles.heroBalanceText, TYPOGRAPHY.tabularText]}>
                    ₹{availableCredit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.balanceLabel}>USED / LIMIT</Text>
                  <Text style={[styles.creditLimitText, TYPOGRAPHY.tabularText]}>
                    ₹{spent.toLocaleString('en-IN', { maximumFractionDigits: 0 })} / ₹{limit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                </View>
              </View>

              {/* Progress Bar */}
              <View style={styles.progressContainer}>
                <ProgressBar
                  progress={usedRatio}
                  color={barColor}
                  style={styles.progressBar}
                />
                <View style={styles.progressSubRow}>
                  <Text style={styles.progressSubText}>
                    Left: ₹{availableCredit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                  </Text>
                  <Text style={[styles.progressSubText, { color: barColor }]}>
                    {isOverspent
                      ? 'Over Limit'
                      : `${Math.round(usedRatio * 100)}% used`}
                  </Text>
                </View>
              </View>

              {calibration?.hasUnloggedGap && (
                <Text style={styles.calibratedLedgerHint}>
                  Calibrated latest • Ledger due: ₹
                  {Math.abs(Math.min(0, ledgerBalance)).toLocaleString('en-IN', {
                    maximumFractionDigits: 2,
                  })}
                </Text>
              )}

              {cycleDues && (
                cycleDues.isSplitActive ? (
                  <View style={styles.cycleSplitContainer}>
                    <View style={styles.cycleSplitItem}>
                      <Text style={styles.cycleSplitLabel}>BILLED DUE</Text>
                      <Text style={[styles.cycleSplitVal, TYPOGRAPHY.tabularText, { color: colors.alert }]}>
                        ₹{cycleDues.billedDues.toLocaleString('en-IN')}
                      </Text>
                      <Text style={styles.cycleSplitSub}>
                        {cycleDues.daysUntilDue !== null
                          ? cycleDues.daysUntilDue === 0
                            ? account.payment_due_day ? 'Due Today' : 'Due Today (est.)'
                            : account.payment_due_day
                              ? `Due in ${cycleDues.daysUntilDue}d`
                              : `Due in ${cycleDues.daysUntilDue}d (est.)`
                          : account.payment_due_day
                            ? `Due Day ${account.payment_due_day}`
                            : 'Due date not set'}
                      </Text>
                    </View>

                    <View style={styles.cycleSplitDivider} />

                    <View style={styles.cycleSplitItem}>
                      <Text style={styles.cycleSplitLabel}>UNBILLED SPEND</Text>
                      <Text style={[styles.cycleSplitVal, TYPOGRAPHY.tabularText, { color: colors.warning }]}>
                        ₹{cycleDues.unbilledDues.toLocaleString('en-IN')}
                      </Text>
                      <Text style={styles.cycleSplitSub}>
                        {account.billing_cycle_day
                          ? `Bills on Day ${account.billing_cycle_day}`
                          : 'Cycle day not set'}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View style={styles.cycleSplitContainer}>
                    <View style={[styles.cycleSplitItem, { alignItems: 'center' }]}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={styles.cycleSplitLabel}>
                          TOTAL OUTSTANDING
                        </Text>
                      </View>
                      <Text style={[styles.cycleSplitVal, TYPOGRAPHY.tabularText, { color: colors.warning }]}>
                        ₹{cycleDues.totalDues.toLocaleString('en-IN')}
                      </Text>
                      <Text style={styles.cycleSplitSub}>
                        {account.billing_cycle_day
                          ? `Next bill date: Day ${account.billing_cycle_day}`
                          : 'Merged outside cycle window'}
                      </Text>
                    </View>
                  </View>
                )
              )}
            </View>
          ) : (
            <View style={styles.standardBalanceBox}>
              <Text style={styles.balanceLabel}>
                {calibration?.hasUnloggedGap ? 'LATEST CALIBRATED BALANCE' : 'CURRENT BALANCE'}
              </Text>
              <Text
                style={[
                  styles.heroBalanceText,
                  TYPOGRAPHY.tabularText,
                  {
                    color:
                      effectiveBalance >= 0
                        ? colors.textPrimary
                        : colors.alert,
                  },
                ]}
              >
                ₹
                {effectiveBalance.toLocaleString('en-IN', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </Text>
              {calibration?.hasUnloggedGap && (
                <Text style={styles.calibratedLedgerHint}>
                  Tracked ledger balance: ₹
                  {ledgerBalance.toLocaleString('en-IN', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </Text>
              )}
            </View>
          )}

          {/* Account Stats Row */}
          <View style={styles.statsRow}>
            <View style={styles.statItem}>
              <Text style={styles.statLabel}>TOTAL INFLOW</Text>
              <Text
                style={[
                  styles.statValue,
                  TYPOGRAPHY.tabularText,
                  { color: accent.hex },
                ]}
              >
                +₹{totalInflow.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </Text>
            </View>

            <View style={styles.statDivider} />

            <View style={styles.statItem}>
              <Text style={styles.statLabel}>TOTAL OUTFLOW</Text>
              <Text
                style={[
                  styles.statValue,
                  TYPOGRAPHY.tabularText,
                  { color: colors.textPrimary },
                ]}
              >
                −₹{totalOutflow.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </Text>
            </View>

            <View style={styles.statDivider} />

            <View style={styles.statItem}>
              <Text style={styles.statLabel}>TRANSACTIONS</Text>
              <Text style={[styles.statValue, TYPOGRAPHY.tabularText]}>
                {accountTransactions.length}
              </Text>
            </View>
          </View>
        </View>

        {/* Quick Actions Row */}
        {!isPastMonth && (
          <View style={styles.quickActionsContainer}>
            {isCreditCard && spent > 0 ? (
              <TouchableOpacity
                style={[
                  styles.quickActionButton,
                  { borderColor: accent.hex, backgroundColor: accent.hex + '15' },
                ]}
                onPress={handleOpenPayBill}
                activeOpacity={0.7}
              >
                <Ionicons name="wallet-outline" size={18} color={accent.hex} />
                <Text style={[styles.quickActionText, { color: accent.hex, fontWeight: '700' }]}>
                  Pay Card Bill
                </Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[styles.quickActionButton, { borderColor: accent.hex }]}
              onPress={() =>
                navigation.navigate('AddTransaction', { accountId: account.id })
              }
              activeOpacity={0.7}
            >
              <Ionicons name="add" size={18} color={accent.hex} />
              <Text style={[styles.quickActionText, { color: accent.hex, fontWeight: '700' }]}>
                {isCreditCard ? 'Log Expense' : 'Add Transaction'}
              </Text>
            </TouchableOpacity>

            {accounts.length >= 2 && (
              <TouchableOpacity
                style={[styles.quickActionButton, { borderColor: colors.border }]}
                onPress={() =>
                  navigation.navigate('AddTransaction', {
                    prefillMode: 'transfer',
                    ...(isCreditCard
                      ? { prefillToAccountId: account.id }
                      : { accountId: account.id }),
                  })
                }
                activeOpacity={0.7}
              >
                <Ionicons name="swap-horizontal-outline" size={18} color={accent.hex} />
                <Text style={[styles.quickActionText, { color: colors.textPrimary, fontWeight: '700' }]}>
                  Transfer
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Dedicated Balance Calibration Section & Relocated Edit Account Info */}
        {!isPastMonth && calibration && (
          <View style={styles.calibrationSectionContainer}>
            {calibration.hasUnloggedGap ? (
              <View
                style={[
                  styles.calibrationActiveCard,
                  {
                    backgroundColor: colors.alertMuted,
                    borderColor: colors.alert,
                  },
                ]}
              >
                <View style={styles.calibrationHeaderRow}>
                  <View style={styles.calibrationTitleRow}>
                    <Ionicons name="alert-circle" size={18} color={colors.alert} />
                    <Text style={[styles.calibrationEyebrow, { color: colors.alert }]}>
                      CALIBRATION • UNLOGGED GAP
                    </Text>
                  </View>
                  {calibratedTimeLabel ? (
                    <Text style={styles.calibrationTimestamp}>{calibratedTimeLabel}</Text>
                  ) : null}
                </View>

                <View style={styles.calibrationGapRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.calibrationGapAmount, TYPOGRAPHY.tabularText, { color: colors.alert }]}>
                      Need to log ₹
                      {calibration.unloggedAmount.toLocaleString('en-IN', {
                        maximumFractionDigits: 2,
                      })}
                    </Text>
                    <Text style={styles.calibrationMetaText}>
                      Latest:{' '}
                      {isCreditCard
                        ? `₹${Math.abs(Math.min(0, calibration.effectiveBalance)).toLocaleString('en-IN')} due`
                        : `₹${calibration.effectiveBalance.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`}{' '}
                      • Ledger:{' '}
                      {isCreditCard
                        ? `₹${Math.abs(Math.min(0, calibration.ledgerBalance)).toLocaleString('en-IN')} due`
                        : `₹${calibration.ledgerBalance.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.calibrationTypeBadge,
                      { backgroundColor: colors.surface, borderColor: colors.alert + '66' },
                    ]}
                  >
                    <Text style={[styles.calibrationTypeBadgeText, { color: colors.alert }]}>
                      {calibration.neededLabel}
                    </Text>
                  </View>
                </View>

                {/* Clicking red card CTA opens AddTransaction with ONLY accountId pre-selected */}
                <TouchableOpacity
                  onPress={() =>
                    navigation.navigate('AddTransaction', { accountId: account.id })
                  }
                  activeOpacity={0.8}
                  style={[styles.calibrationLogBtn, { backgroundColor: colors.alert }]}
                >
                  <Ionicons name="add-circle-outline" size={17} color="#FFFFFF" />
                  <Text style={styles.calibrationLogBtnText}>
                    Log {calibration.neededLabel} (₹
                    {calibration.unloggedAmount.toLocaleString('en-IN', {
                      maximumFractionDigits: 2,
                    })}{' '}
                    left)
                  </Text>
                </TouchableOpacity>

                <View style={styles.calibrationSecondaryActionsRow}>
                  <TouchableOpacity
                    onPress={openCalibrateModal}
                    style={[styles.calibrationSecondaryBtn, { borderColor: colors.alert + '50' }]}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="sync-outline" size={14} color={colors.alert} />
                    <Text style={[styles.calibrationSecondaryText, { color: colors.alert }]}>
                      Update Latest
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={handleDismissCalibration}
                    style={[styles.calibrationSecondaryBtn, { borderColor: colors.border }]}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="close-circle-outline" size={14} color={colors.textSecondary} />
                    <Text style={[styles.calibrationSecondaryText, { color: colors.textSecondary }]}>
                      Dismiss
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.calibrationIdleCard}>
                <View style={styles.calibrationIdleLeft}>
                  <View style={[styles.calibrationIconBadge, { backgroundColor: accent.hex + '15' }]}>
                    <Ionicons name="analytics-outline" size={18} color={accent.hex} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.calibrationIdleTitle}>Balance Calibration</Text>
                    <Text style={styles.calibrationIdleSub}>
                      Matches logged ledger • Update with latest bank/app info
                    </Text>
                  </View>
                </View>
                <TouchableOpacity
                  onPress={openCalibrateModal}
                  style={[
                    styles.calibrateTriggerBtn,
                    { borderColor: accent.hex, backgroundColor: accent.hex + '15' },
                  ]}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.calibrateTriggerBtnText, { color: accent.hex }]}>
                    Calibrate
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* Edit Account Info relocated directly underneath Calibration */}
            <TouchableOpacity
              style={styles.underCalibrationEditBtn}
              onPress={openEditModal}
              activeOpacity={0.7}
            >
              <View style={styles.underCalibrationEditLeft}>
                <EditIcon size={16} color={colors.textSecondary} />
                <View>
                  <Text style={styles.underCalibrationEditTitle}>Edit Account Info</Text>
                  <Text style={styles.underCalibrationEditSub}>
                    Name, type, preset, limits & cycle dates
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
        )}

        {/* 3. Section Header & Filter Chips */}
        <View style={styles.sectionHeaderContainer}>
          <View style={styles.sectionTitleWithCount}>
            <Text style={styles.sectionTitle}>
              {formattedMonthLabel.toUpperCase()} TRANSACTIONS
            </Text>
            <View style={styles.countBadge}>
              <Text style={styles.countBadgeText}>{filteredTransactions.length}</Text>
            </View>
          </View>

          <View style={styles.filterChipsRow}>
            {(['all', 'expense', 'income'] as const).map((filter) => {
              const isSelected = filterType === filter;
              return (
                <TouchableOpacity
                  key={filter}
                  onPress={() => setFilterType(filter)}
                  style={[
                    styles.filterChip,
                    isSelected && {
                      backgroundColor: accent.hex + '25',
                      borderColor: accent.hex,
                    },
                  ]}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Text
                    style={[
                      styles.filterChipText,
                      isSelected && { color: accent.hex, fontWeight: '700' },
                    ]}
                  >
                    {filter.charAt(0).toUpperCase() + filter.slice(1)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* 4. Transactions List (Only for this account) */}
        {filteredTransactions.length === 0 ? (
          <View style={styles.emptyContainer}>
            <View style={styles.emptyIconCircle}>
              <Ionicons name="receipt-outline" size={36} color={colors.textMuted} />
            </View>
            <Text style={styles.emptyTitle}>No Transactions Yet</Text>
            <Text style={styles.emptySubtitle}>
              {filterType === 'all'
                ? `No transactions recorded for ${formattedMonthLabel} using ${account.name}.`
                : `No ${filterType} records found for ${formattedMonthLabel} on this account.`}
            </Text>
            <TouchableOpacity
              onPress={() =>
                navigation.navigate('AddTransaction', { accountId: account.id })
              }
              style={[styles.emptyActionBtn, { backgroundColor: accent.hex }]}
              activeOpacity={0.8}
            >
              <Ionicons name="add" size={18} color={colors.textInverse} />
              <Text style={styles.emptyActionBtnText}>Record First Transaction</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.transactionsList}>
            {filteredTransactions.map((tx) => (
              <TransactionRow
                key={tx.id}
                transaction={tx}
                accountName={account.name}
              />
            ))}
          </View>
        )}

        {/* 5. Prominent Delete Account Button */}
        <View style={styles.deleteSection}>
          <TouchableOpacity
            style={styles.prominentDeleteBtn}
            onPress={handleOpenDeleteConfirm}
            activeOpacity={0.7}
          >
            <Ionicons name="trash-outline" size={18} color={colors.alert} />
            <Text style={styles.prominentDeleteBtnText}>Delete This Money Source</Text>
          </TouchableOpacity>
          <Text style={styles.deleteHintText}>
            Removing this source will preserve its associated transaction history.
          </Text>
        </View>
      </ScrollView>

      {/* Balance Calibration Modal (Separate from Edit Account Info) */}
      <Modal
        visible={calibrateModalVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => { if (!isCalibrating) setCalibrateModalVisible(false); }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[
            styles.modalOverlay,
            { paddingBottom: isKeyboardVisible ? Math.min(keyboardHeight * 0.75, 200) : 0 },
          ]}
        >
          <View style={styles.modalContainer}>
            <View style={styles.modalHeaderRow}>
              <View>
                <Text style={styles.modalTitle}>Calibrate Balance</Text>
                <Text style={styles.modalSubtitleText}>
                  {displayTitle} • Tracked in app:{' '}
                  {isCreditCard
                    ? `₹${Math.abs(Math.min(0, ledgerBalance)).toLocaleString('en-IN', {
                        maximumFractionDigits: 2,
                      })} due`
                    : `${ledgerBalance < 0 ? '-' : ''}₹${Math.abs(ledgerBalance).toLocaleString(
                        'en-IN',
                        { minimumFractionDigits: 2 }
                      )}`}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => { if (!isCalibrating) setCalibrateModalVisible(false); }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <KeyboardAwareScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 460 }} extraScrollHeight={40}>
              {isCreditCard && limit > 0 && (
                <>
                  <Text style={styles.inputLabel}>CALIBRATE USING</Text>
                  <View style={styles.typeToggleRow}>
                    <TouchableOpacity
                      onPress={() => {
                        if (calibrateCardMode !== 'due') {
                          const cur = parseFloat(calibrateInput);
                          if (!isNaN(cur) && cur >= 0) {
                            setCalibrateInput(String(Math.max(0, limit - cur)));
                          }
                          setCalibrateCardMode('due');
                        }
                      }}
                      style={[
                        styles.typeToggleBtn,
                        calibrateCardMode === 'due' && {
                          borderColor: accent.hex,
                          backgroundColor: colors.surfaceLight,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.typeToggleBtnText,
                          calibrateCardMode === 'due' && { color: accent.hex, fontWeight: '700' },
                        ]}
                      >
                        Outstanding Due
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      onPress={() => {
                        if (calibrateCardMode !== 'available') {
                          const cur = parseFloat(calibrateInput);
                          if (!isNaN(cur) && cur >= 0) {
                            setCalibrateInput(String(Math.max(0, limit - cur)));
                          }
                          setCalibrateCardMode('available');
                        }
                      }}
                      style={[
                        styles.typeToggleBtn,
                        calibrateCardMode === 'available' && {
                          borderColor: accent.hex,
                          backgroundColor: colors.surfaceLight,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.typeToggleBtnText,
                          calibrateCardMode === 'available' && { color: accent.hex, fontWeight: '700' },
                        ]}
                      >
                        Available Left
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}

              <Text style={styles.inputLabel}>
                {isCreditCard
                  ? calibrateCardMode === 'available'
                    ? 'WHAT IS YOUR CURRENT AVAILABLE CREDIT LEFT?'
                    : 'WHAT IS YOUR CURRENT OUTSTANDING DUE RIGHT NOW?'
                  : 'WHAT IS YOUR CURRENT BALANCE RIGHT NOW?'}
              </Text>

              <View style={styles.calibrateAmountBox}>
                <Text style={styles.calibrateCurrencyPrefix}>₹</Text>
                <RNTextInput
                  value={calibrateInput}
                  onChangeText={(txt) => {
                    setCalibrateError(null);
                    const cleaned = txt.replace(/[^0-9.]/g, '');
                    const firstDot = cleaned.indexOf('.');
                    const normalized =
                      firstDot === -1
                        ? cleaned
                        : cleaned.slice(0, firstDot + 1) +
                          cleaned.slice(firstDot + 1).replace(/\./g, '');
                    setCalibrateInput(normalized);
                  }}
                  placeholder="Enter current amount"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="decimal-pad"
                  style={[styles.calibrateAmountInput, TYPOGRAPHY.tabularText]}
                />
                {calibrateInput.length > 0 && (
                  <TouchableOpacity
                    onPress={() => {
                      setCalibrateError(null);
                      setCalibrateInput('');
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                  </TouchableOpacity>
                )}
              </View>

              {calibrateError ? (
                <Text style={[styles.calibrateErrorText, { color: colors.alert }]}>
                  {calibrateError}
                </Text>
              ) : null}

              {!calibrationModalPreview ? (
                <View
                  style={[
                    styles.calibratePreviewBox,
                    {
                      backgroundColor: colors.surfaceLight,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={styles.calibrateStepRow}>
                    <Ionicons name="calculator-outline" size={15} color={colors.textSecondary} />
                    <Text style={[styles.calibratePreviewTitle, { color: colors.textPrimary }]}>
                      Waiting for Current Balance
                    </Text>
                  </View>
                  <Text style={styles.calibratePreviewSub}>
                    {isCreditCard
                      ? `Enter your current ${
                          calibrateCardMode === 'available' ? 'available credit' : 'outstanding due'
                        } above — the app will calculate if you need to log a Card Expense or Payment.`
                      : 'Enter your current actual balance above — the app will calculate whether you need to log an Expense or Income.'}
                  </Text>
                </View>
              ) : (
                <View
                  style={[
                    styles.calibratePreviewBox,
                    {
                      backgroundColor: calibrationModalPreview.hasUnloggedGap
                        ? colors.alertMuted
                        : colors.successMuted,
                      borderColor: calibrationModalPreview.hasUnloggedGap
                        ? colors.alert + '66'
                        : colors.success + '66',
                    },
                  ]}
                >
                  {calibrationModalPreview.hasUnloggedGap ? (
                    (() => {
                      const gapFmt = calibrationModalPreview.unloggedAmount.toLocaleString('en-IN', {
                        maximumFractionDigits: 2,
                      });
                      const isOutflow = calibrationModalPreview.neededDirection === 'outflow';
                      const trackedFmt = isCreditCard
                        ? `₹${Math.abs(Math.min(0, calibrationModalPreview.ledgerBalance)).toLocaleString(
                            'en-IN',
                            { maximumFractionDigits: 2 }
                          )} due`
                        : `${calibrationModalPreview.ledgerBalance < 0 ? '-' : ''}₹${Math.abs(
                            calibrationModalPreview.ledgerBalance
                          ).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
                      const currentFmt = isCreditCard
                        ? `₹${Math.abs(
                            Math.min(0, calibrationModalPreview.effectiveBalance)
                          ).toLocaleString('en-IN', { maximumFractionDigits: 2 })} due`
                        : `₹${Math.abs(calibrationModalPreview.effectiveBalance).toLocaleString(
                            'en-IN',
                            { maximumFractionDigits: 2 }
                          )}`;
                      const diffDirectionWord = isCreditCard
                        ? isOutflow
                          ? 'more due'
                          : 'less due'
                        : isOutflow
                        ? 'less'
                        : 'more';
                      const actionVerb = isCreditCard
                        ? isOutflow
                          ? 'Card Expense'
                          : 'Payment / Refund'
                        : isOutflow
                        ? 'Expense'
                        : 'Income';

                      return (
                        <>
                          <Text style={styles.calibrateCalculationLine}>
                            Tracked {trackedFmt} → Current {currentFmt} = ₹{gapFmt}{' '}
                            {diffDirectionWord}
                          </Text>
                          <View style={styles.calibrateActionRow}>
                            <Ionicons
                              name={isOutflow ? 'arrow-up-circle' : 'arrow-down-circle'}
                              size={16}
                              color={colors.alert}
                            />
                            <Text style={[styles.calibratePreviewTitle, { color: colors.alert, flex: 1 }]}>
                              What to do: Log ₹{gapFmt} as {actionVerb}
                            </Text>
                          </View>
                          <Text style={styles.calibratePreviewSub}>
                            Your displayed balance updates immediately, and stays marked in red until you log transactions totaling ₹{gapFmt}.
                          </Text>
                        </>
                      );
                    })()
                  ) : (
                    <>
                      <View style={styles.calibrateStepRow}>
                        <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                        <Text style={[styles.calibratePreviewTitle, { color: colors.success }]}>
                          Matches Tracked Ledger (₹0 gap)
                        </Text>
                      </View>
                      <Text style={styles.calibratePreviewSub}>
                        Your logged transactions already match this balance — nothing extra to log.
                      </Text>
                    </>
                  )}
                </View>
              )}

              <View style={[styles.modalActionsCol, { marginTop: SPACING.md }]}>
                <TactileButton
                  onPress={handleApplyCalibration}
                  disabled={isCalibrating || parsedCalibrateTargetBalance === null}
                  style={[
                    styles.modalApplyBtn,
                    { backgroundColor: accent.hex },
                    parsedCalibrateTargetBalance === null && { opacity: 0.45 },
                  ]}
                >
                  <Text style={styles.modalApplyBtnText}>
                    {isCalibrating ? 'Applying...' : 'Apply Calibration'}
                  </Text>
                </TactileButton>

                {calibration?.hasUnloggedGap && (
                  <TouchableOpacity
                    onPress={async () => {
                      setIsCalibrating(true);
                      await clearAccountCalibration(account.id);
                      setIsCalibrating(false);
                      setCalibrateModalVisible(false);
                    }}
                    disabled={isCalibrating}
                    style={styles.modalSecondaryBtn}
                  >
                    <Text style={[styles.modalSecondaryBtnText, { color: colors.alert }]}>
                      Reset / Clear Calibration
                    </Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  onPress={() => setCalibrateModalVisible(false)}
                  disabled={isCalibrating}
                  style={styles.modalSecondaryBtn}
                >
                  <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </KeyboardAwareScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Edit Account Metadata Modal (No Balance) */}
      <Modal
        visible={editModalVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setEditModalVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[
            styles.modalOverlay,
            { paddingBottom: isKeyboardVisible ? Math.min(keyboardHeight * 0.75, 200) : 0 },
          ]}
        >
          <View style={styles.modalContainer}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>Edit Money Source</Text>
              <TouchableOpacity
                onPress={() => setEditModalVisible(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <KeyboardAwareScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 420 }} extraScrollHeight={40}>
              <Text style={styles.inputLabel}>SOURCE NAME</Text>
              <TextInput
                value={editName}
                onChangeText={setEditName}
                placeholder="e.g. Salary, Slice, Main Wallet"
                placeholderTextColor={colors.textMuted}
                mode="outlined"
                textColor={colors.textPrimary}
                outlineColor={colors.border}
                activeOutlineColor={accent.hex}
                theme={{ colors: { background: colors.surfaceLight } }}
                style={styles.modalInput}
              />

              <Text style={styles.inputLabel}>TYPE</Text>
              <View style={styles.typeToggleRow}>
                {(['bank', 'cash', 'credit_card'] as const).map((t) => (
                  <TouchableOpacity
                    key={t}
                    onPress={() => setEditType(t)}
                    style={[
                      styles.typeToggleBtn,
                      editType === t && { borderColor: accent.hex, backgroundColor: colors.surfaceLight },
                    ]}
                  >
                    <Text
                      style={[
                        styles.typeToggleBtnText,
                        editType === t && { color: accent.hex, fontWeight: '700' },
                      ]}
                    >
                      {t === 'credit_card' ? 'Credit Card' : t.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {editType === 'bank' && (
                <>
                  <Text style={styles.inputLabel}>BANK PRESET</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.presetScroll}>
                    {BANK_PRESETS.map((p) => (
                      <TouchableOpacity
                        key={p.name}
                        onPress={() => setEditBankPreset(p.name)}
                        style={[
                          styles.presetChip,
                          editBankPreset === p.name && {
                            borderColor: accent.hex,
                            backgroundColor: colors.surfaceLight,
                          },
                        ]}
                      >
                        <BankLogo
                          presetId={p.code}
                          name={p.name}
                          size={18}
                          style={{ marginRight: 6 }}
                        />
                        <Text
                          style={[
                            styles.presetChipText,
                            editBankPreset === p.name && { color: accent.hex, fontWeight: '700' },
                          ]}
                        >
                          {p.code}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </>
              )}

              {editType === 'credit_card' && (
                <>
                  <Text style={styles.inputLabel}>TOTAL CREDIT LIMIT (₹)</Text>
                  <TextInput
                    value={editCreditLimit}
                    onChangeText={setEditCreditLimit}
                    placeholder="e.g. 25000"
                    placeholderTextColor={colors.textMuted}
                    keyboardType="numeric"
                    mode="outlined"
                    textColor={colors.textPrimary}
                    outlineColor={colors.border}
                    activeOutlineColor={accent.hex}
                    theme={{ colors: { background: colors.surfaceLight } }}
                    style={styles.modalInput}
                  />

                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.inputLabel}>BILLING DAY (1-31)</Text>
                      <TextInput
                        value={editBillingCycleDay}
                        onChangeText={setEditBillingCycleDay}
                        placeholder="e.g. 15"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="numeric"
                        mode="outlined"
                        textColor={colors.textPrimary}
                        outlineColor={colors.border}
                        activeOutlineColor={accent.hex}
                        theme={{ colors: { background: colors.surfaceLight } }}
                        style={styles.modalInput}
                      />
                    </View>

                    <View style={{ flex: 1 }}>
                      <Text style={styles.inputLabel}>DUE DAY (1-31)</Text>
                      <TextInput
                        value={editPaymentDueDay}
                        onChangeText={setEditPaymentDueDay}
                        placeholder="e.g. 5"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="numeric"
                        mode="outlined"
                        textColor={colors.textPrimary}
                        outlineColor={colors.border}
                        activeOutlineColor={accent.hex}
                        theme={{ colors: { background: colors.surfaceLight } }}
                        style={styles.modalInput}
                      />
                    </View>
                  </View>

                  <View style={{ marginTop: 8 }}>
                    <Text style={styles.inputLabel}>CURRENT STATEMENT BILLED DUE (₹) (OPTIONAL)</Text>
                    <TextInput
                      value={editCurrentStatementBilledDue}
                      onChangeText={setEditCurrentStatementBilledDue}
                      placeholder="e.g. 5000 (calculated from history if empty)"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="decimal-pad"
                      mode="outlined"
                      textColor={colors.textPrimary}
                      outlineColor={colors.border}
                      activeOutlineColor={accent.hex}
                      theme={{ colors: { background: colors.surfaceLight } }}
                      style={styles.modalInput}
                    />
                    <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>
                      Leave blank to let the app calculate billed dues automatically from your past transactions before the billing date.
                    </Text>
                  </View>
                </>
              )}

              <View style={styles.editCalibrationNoteBox}>
                <Ionicons name="analytics-outline" size={15} color={accent.hex} />
                <Text style={styles.editCalibrationNoteText}>
                  Balances are kept in sync using Balance Calibration on the account page so unlogged transactions stay tracked.
                </Text>
              </View>

              <View style={styles.modalActionsCol}>
                <TactileButton
                  onPress={handleSaveAccountEdit}
                  disabled={isSavingEdit}
                  style={[styles.modalApplyBtn, { backgroundColor: accent.hex }]}
                >
                  <Text style={styles.modalApplyBtnText}>
                    {isSavingEdit ? 'Saving...' : 'Save Changes'}
                  </Text>
                </TactileButton>

                <TouchableOpacity
                  onPress={handleOpenDeleteConfirm}
                  disabled={isSavingEdit}
                  style={styles.deleteAccountBtn}
                >
                  <Ionicons name="trash-outline" size={15} color={colors.alert} />
                  <Text style={styles.deleteAccountBtnText}>Delete This Account</Text>
                </TouchableOpacity>
              </View>
            </KeyboardAwareScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Pay Credit Card Bill Modal */}
      <Modal
        visible={payBillModalVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setPayBillModalVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[
            styles.modalOverlay,
            { paddingBottom: isKeyboardVisible ? Math.min(keyboardHeight * 0.75, 200) : 0 },
          ]}
        >
          <View style={styles.modalContainer}>
            <View style={styles.modalHeaderRow}>
              <View>
                <Text style={styles.modalTitle}>Pay Card Bill</Text>
                <Text style={styles.modalSubtitleText}>{account?.name}</Text>
              </View>
              <TouchableOpacity
                onPress={() => setPayBillModalVisible(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <KeyboardAwareScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 420 }} extraScrollHeight={40}>
              <View style={styles.billDueSummaryBox}>
                <Text style={styles.billDueLabel}>TOTAL OUTSTANDING DUE</Text>
                <Text style={[styles.billDueAmount, TYPOGRAPHY.tabularText]}>
                  ₹{spent.toLocaleString('en-IN')}
                </Text>
                {cycleDues && (
                  <Text style={styles.billDueHelp}>
                    ₹{cycleDues.billedDues.toLocaleString('en-IN')} Billed Due • ₹{cycleDues.unbilledDues.toLocaleString('en-IN')} Unbilled Spend
                  </Text>
                )}
              </View>

              <Text style={styles.inputLabel}>AMOUNT TO PAY (₹)</Text>
              <TextInput
                value={payAmount}
                onChangeText={setPayAmount}
                placeholder="0.00"
                placeholderTextColor={colors.textMuted}
                keyboardType="decimal-pad"
                mode="outlined"
                textColor={colors.textPrimary}
                outlineColor={colors.border}
                activeOutlineColor={accent.hex}
                theme={{ colors: { background: colors.surfaceLight } }}
                style={styles.modalInput}
              />

              <View style={styles.quickPayChipsRow}>
                <TouchableOpacity
                  style={[styles.quickPayChip, { borderColor: accent.hex }]}
                  onPress={() => setPayAmount(String(spent))}
                >
                  <Text style={[styles.quickPayChipText, { color: accent.hex }]}>
                    Full Due (₹{spent.toLocaleString('en-IN')})
                  </Text>
                </TouchableOpacity>
                {cycleDues && cycleDues.billedDues > 0 && cycleDues.billedDues !== spent && (
                  <TouchableOpacity
                    style={[styles.quickPayChip, { borderColor: colors.alert }]}
                    onPress={() => setPayAmount(String(cycleDues.billedDues))}
                  >
                    <Text style={[styles.quickPayChipText, { color: colors.alert }]}>
                      Billed Due (₹{cycleDues.billedDues.toLocaleString('en-IN')})
                    </Text>
                  </TouchableOpacity>
                )}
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

              <View style={styles.modalActionsCol}>
                <TactileButton
                  onPress={handleConfirmPayBill}
                  disabled={isPayingBill}
                  style={[styles.modalApplyBtn, { backgroundColor: accent.hex }]}
                >
                  <Text style={styles.modalApplyBtnText}>
                    {isPayingBill ? 'Processing...' : 'Confirm Bill Payment'}
                  </Text>
                </TactileButton>

                <TouchableOpacity
                  onPress={() => setPayBillModalVisible(false)}
                  disabled={isPayingBill}
                  style={styles.modalSecondaryBtn}
                >
                  <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </KeyboardAwareScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Delete Confirmation Modal (with Calibration Warning) */}
      <Modal
        visible={deleteConfirmModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => { if (!isDeleting) setDeleteConfirmModalVisible(false); }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.deleteConfirmCard}>
            <View style={styles.deleteIconBadge}>
              <Ionicons name="trash-outline" size={28} color={colors.alert} />
            </View>

            <Text style={styles.deleteConfirmTitle}>Delete Money Source?</Text>

            <Text style={styles.deleteConfirmBody}>
              Delete <Text style={{ fontWeight: '700', color: colors.textPrimary }}>{account.name}</Text>? Associated transactions will be preserved.
            </Text>

            <View style={styles.deleteActionButtons}>
              <TactileButton
                onPress={handleConfirmDelete}
                disabled={isDeleting}
                style={[styles.modalApplyBtn, { backgroundColor: colors.alert }]}
              >
                <Text style={styles.modalApplyBtnText}>
                  {isDeleting ? 'Deleting...' : 'Delete Money Source'}
                </Text>
              </TactileButton>

              <TouchableOpacity
                onPress={() => setDeleteConfirmModalVisible(false)}
                disabled={isDeleting}
                style={styles.modalSecondaryBtn}
              >
                <Text style={styles.modalSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            </View>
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
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: SPACING.lg,
      paddingTop: SPACING.md,
      paddingBottom: SPACING.md,
      backgroundColor: 'transparent',
    },
    backButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    headerTitle: {
      color: colors.textPrimary,
      fontSize: 15,
      fontWeight: '800',
      letterSpacing: 0.5,
    },
    actionHeaderBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    headerRightActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    scrollContent: {
      padding: SPACING.lg,
      gap: SPACING.lg,
    },
    heroCard: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 16,
      padding: SPACING.lg,
      gap: SPACING.md,
    },
    heroTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    accountIdentity: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.md,
    },
    accountIconBadge: {
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    accountNameText: {
      color: colors.textPrimary,
      fontSize: 18,
      fontWeight: '800',
      marginBottom: 4,
    },
    accountBadgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    typeBadge: {
      backgroundColor: colors.surfaceLight,
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 6,
    },
    typeBadgeText: {
      color: colors.textMuted,
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.5,
    },
    standardBalanceBox: {
      paddingVertical: SPACING.sm,
    },
    creditCardDetailsBox: {
      gap: SPACING.sm,
      paddingVertical: SPACING.xs,
    },
    balanceHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
    },
    balanceLabel: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.8,
      marginBottom: 4,
    },
    heroBalanceText: {
      color: colors.textPrimary,
      fontSize: 28,
      fontWeight: '800',
    },
    creditLimitText: {
      color: colors.textMuted,
      fontSize: 18,
      fontWeight: '700',
    },
    progressContainer: {
      gap: 6,
      marginTop: 4,
    },
    progressBar: {
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.surfaceLight,
    },
    progressSubRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
    progressSubText: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '600',
    },
    cycleSplitContainer: {
      flexDirection: 'row',
      backgroundColor: colors.surfaceLight,
      borderRadius: 10,
      padding: SPACING.md,
      marginTop: SPACING.sm,
      alignItems: 'center',
    },
    cycleSplitItem: {
      flex: 1,
    },
    cycleSplitLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.6,
      color: colors.textMuted,
      marginBottom: 2,
    },
    cycleSplitVal: {
      fontSize: 16,
      fontWeight: '800',
    },
    cycleSplitSub: {
      fontSize: 11,
      color: colors.textSecondary,
      marginTop: 2,
    },
    cycleSplitDivider: {
      width: 1,
      height: '80%',
      backgroundColor: colors.border,
      marginHorizontal: SPACING.md,
    },
    statsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surfaceLight,
      borderRadius: 10,
      paddingVertical: SPACING.sm,
      paddingHorizontal: SPACING.md,
      marginTop: SPACING.xs,
    },
    statItem: {
      flex: 1,
      alignItems: 'center',
    },
    statDivider: {
      width: 1,
      height: 24,
      backgroundColor: colors.border,
    },
    statLabel: {
      color: colors.textMuted,
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 0.5,
      marginBottom: 2,
    },
    statValue: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    quickActionsContainer: {
      flexDirection: 'row',
      gap: SPACING.sm,
    },
    quickActionButton: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: SPACING.md,
    },
    quickActionText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '600',
    },
    sectionHeaderContainer: {
      gap: SPACING.sm,
      marginTop: SPACING.xs,
    },
    sectionTitleWithCount: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    sectionTitle: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.8,
    },
    countBadge: {
      backgroundColor: colors.surfaceLight,
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 10,
    },
    countBadgeText: {
      color: colors.textSecondary,
      fontSize: 11,
      fontWeight: '700',
    },
    filterChipsRow: {
      flexDirection: 'row',
      gap: 6,
    },
    filterChip: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    filterChipText: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '600',
    },
    transactionsList: {
      gap: SPACING.sm,
    },
    transactionCard: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: SPACING.md,
      paddingVertical: SPACING.sm,
    },
    txRowLine1: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 4,
    },
    txTitleText: {
      color: colors.textPrimary,
      fontSize: 15,
      fontWeight: '700',
      flex: 1,
      marginRight: SPACING.md,
    },
    txAmountText: {
      fontSize: 15,
      fontWeight: '700',
    },
    txRowLine2: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 4,
    },
    txCategoryTag: {
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.5,
    },
    txTagDivider: {
      color: colors.textMuted,
      marginHorizontal: 6,
      fontSize: 12,
    },
    txTypeTag: {
      color: colors.warning,
      fontSize: 11,
      fontWeight: '600',
      letterSpacing: 0.5,
    },
    txRowLine3: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    txDateText: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '500',
    },
    txNoteSnippet: {
      color: colors.textSecondary,
      fontSize: 11,
      fontStyle: 'italic',
      maxWidth: '50%',
    },
    emptyContainer: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 40,
      paddingHorizontal: SPACING.lg,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 14,
      gap: SPACING.sm,
    },
    emptyIconCircle: {
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: colors.surfaceLight,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 4,
    },
    emptyTitle: {
      color: colors.textPrimary,
      fontSize: 16,
      fontWeight: '700',
    },
    emptySubtitle: {
      color: colors.textMuted,
      fontSize: 13,
      textAlign: 'center',
      marginBottom: SPACING.sm,
    },
    emptyActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 20,
    },
    emptyActionBtnText: {
      color: colors.textInverse,
      fontSize: 13,
      fontWeight: '700',
    },
    notFoundContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: SPACING.xl,
      gap: SPACING.md,
    },
    notFoundText: {
      color: colors.textMuted,
      fontSize: 15,
    },
    primaryBtn: {
      paddingHorizontal: 20,
      paddingVertical: 10,
      borderRadius: 8,
    },
    primaryBtnText: {
      color: colors.textInverse,
      fontSize: 14,
      fontWeight: '700',
    },
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.75)',
      justifyContent: 'center',
      padding: SPACING.lg,
    },
    modalContainer: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: SPACING.lg,
    },
    modalHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: SPACING.sm,
    },
    modalTitle: {
      color: colors.textPrimary,
      fontSize: 14,
      fontWeight: '800',
      letterSpacing: 0.5,
    },
    modalHelperText: {
      color: colors.textMuted,
      fontSize: 12,
      lineHeight: 18,
      marginBottom: SPACING.md,
    },
    modalInput: {
      marginBottom: SPACING.md,
    },
    modalActionsCol: {
      gap: SPACING.sm,
    },
    modalApplyBtn: {
      paddingVertical: 12,
      borderRadius: 8,
      alignItems: 'center',
    },
    modalApplyBtnText: {
      color: colors.textInverse,
      fontSize: 13,
      fontWeight: '700',
    },
    modalSecondaryBtn: {
      paddingVertical: 10,
      alignItems: 'center',
    },
    modalSecondaryBtnText: {
      color: colors.textMuted,
      fontSize: 12,
      fontWeight: '600',
    },
    inputLabel: {
      color: colors.textMuted,
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.8,
      marginBottom: 6,
      marginTop: 8,
    },
    typeToggleRow: {
      flexDirection: 'row',
      gap: 8,
      marginBottom: SPACING.md,
    },
    typeToggleBtn: {
      flex: 1,
      paddingVertical: 10,
      alignItems: 'center',
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    typeToggleBtnText: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: '600',
    },
    presetScroll: {
      flexDirection: 'row',
      marginBottom: SPACING.md,
    },
    presetChip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceLight,
      marginRight: 8,
    },
    presetChipText: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: '600',
    },
    deleteAccountBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 10,
      marginTop: 4,
    },
    deleteAccountBtnText: {
      color: colors.alert,
      fontSize: 12,
      fontWeight: '700',
    },
    creditCalcBox: {
      backgroundColor: colors.surfaceLight,
      borderRadius: 8,
      padding: SPACING.sm,
      marginTop: SPACING.xs,
      marginBottom: SPACING.md,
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
    modalSubtitleText: {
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
      backgroundColor: colors.surfaceLight,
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
    deleteSection: {
      marginTop: SPACING.md,
      gap: 8,
      alignItems: 'center',
    },
    prominentDeleteBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      width: '100%',
      paddingVertical: 14,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.alert + '60',
      backgroundColor: colors.alert + '12',
    },
    prominentDeleteBtnText: {
      color: colors.alert,
      fontSize: 14,
      fontWeight: '700',
    },
    deleteHintText: {
      color: colors.textMuted,
      fontSize: 11,
      textAlign: 'center',
    },
    deleteConfirmCard: {
      backgroundColor: colors.surface,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 16,
      padding: SPACING.xl,
      alignItems: 'center',
      maxWidth: 380,
      alignSelf: 'center',
      width: '100%',
    },
    deleteIconBadge: {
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
    deleteConfirmTitle: {
      color: colors.textPrimary,
      fontSize: 18,
      fontWeight: '800',
      marginBottom: SPACING.sm,
      textAlign: 'center',
    },
    deleteConfirmBody: {
      color: colors.textSecondary,
      fontSize: 13,
      lineHeight: 20,
      textAlign: 'center',
      marginBottom: SPACING.lg,
    },
    deleteActionButtons: {
      width: '100%',
      gap: SPACING.sm,
    },
    deleteAnywayBtn: {
      paddingVertical: 12,
      alignItems: 'center',
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.alert + '50',
      backgroundColor: colors.alert + '15',
    },
    deleteAnywayBtnText: {
      color: colors.alert,
      fontSize: 13,
      fontWeight: '700',
    },
    calibratedLedgerHint: {
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: '600',
      marginTop: 4,
    },
    calibrationSectionContainer: {
      gap: SPACING.sm,
    },
    calibrationActiveCard: {
      borderWidth: 1,
      borderRadius: 14,
      padding: SPACING.md,
      gap: SPACING.sm,
    },
    calibrationHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    calibrationTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    calibrationEyebrow: {
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 0.7,
    },
    calibrationTimestamp: {
      fontSize: 10,
      color: colors.textMuted,
      fontWeight: '600',
    },
    calibrationGapRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    calibrationGapAmount: {
      fontSize: 20,
      fontWeight: '800',
    },
    calibrationMetaText: {
      color: colors.textSecondary,
      fontSize: 12,
      fontWeight: '500',
      marginTop: 2,
    },
    calibrationTypeBadge: {
      borderWidth: 1,
      borderRadius: 8,
      paddingHorizontal: 9,
      paddingVertical: 4,
    },
    calibrationTypeBadgeText: {
      fontSize: 11,
      fontWeight: '700',
    },
    calibrationLogBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      borderRadius: 10,
      paddingVertical: 11,
      paddingHorizontal: SPACING.md,
      marginTop: 2,
    },
    calibrationLogBtnText: {
      color: '#FFFFFF',
      fontSize: 13,
      fontWeight: '700',
    },
    calibrationSecondaryActionsRow: {
      flexDirection: 'row',
      gap: 8,
      marginTop: 2,
    },
    calibrationSecondaryBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 5,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      backgroundColor: colors.surface,
    },
    calibrationSecondaryText: {
      fontSize: 12,
      fontWeight: '600',
    },
    calibrationIdleCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: SPACING.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      padding: SPACING.md,
    },
    calibrationIdleLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACING.sm,
      flex: 1,
    },
    calibrationIconBadge: {
      width: 34,
      height: 34,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    calibrationIdleTitle: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    calibrationIdleSub: {
      color: colors.textMuted,
      fontSize: 11,
      marginTop: 1,
    },
    calibrateTriggerBtn: {
      borderWidth: 1,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 7,
    },
    calibrateTriggerBtnText: {
      fontSize: 12,
      fontWeight: '700',
    },
    underCalibrationEditBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingHorizontal: SPACING.md,
      paddingVertical: 11,
    },
    underCalibrationEditLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    underCalibrationEditTitle: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    underCalibrationEditSub: {
      color: colors.textMuted,
      fontSize: 11,
      marginTop: 1,
    },
    editCalibrationNoteBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.surfaceLight,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: SPACING.sm,
      marginBottom: SPACING.md,
    },
    editCalibrationNoteText: {
      color: colors.textSecondary,
      fontSize: 11,
      lineHeight: 16,
      flex: 1,
    },
    calibrateAmountBox: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.surfaceLight,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 14,
      height: 52,
      marginBottom: SPACING.sm,
      gap: 8,
    },
    calibrateCurrencyPrefix: {
      color: colors.textSecondary,
      fontSize: 20,
      fontWeight: '700',
    },
    calibrateAmountInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 20,
      fontWeight: '700',
      paddingVertical: 0,
    },
    calibrateErrorText: {
      fontSize: 12,
      fontWeight: '600',
      marginBottom: SPACING.sm,
    },
    calibratePreviewBox: {
      borderWidth: 1,
      borderRadius: 10,
      padding: SPACING.md,
      marginTop: SPACING.xs,
      gap: 6,
    },
    calibrateStepRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    calibrateActionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    calibrateCalculationLine: {
      color: colors.textPrimary,
      fontSize: 12,
      fontWeight: '700',
    },
    calibratePreviewTitle: {
      fontSize: 13,
      fontWeight: '800',
    },
    calibratePreviewSub: {
      color: colors.textSecondary,
      fontSize: 11,
      lineHeight: 16,
    },
  });
}
