import React, { useState, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  Switch,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { TextInput } from 'react-native-paper';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useFinanceStore, getMonthLockStatus } from '../../store/financeStore';
import { useSettingsStore } from '../../store/settingsStore';
import { SPACING, TYPOGRAPHY, ThemeColors } from '../../theme/tokens';
import { TactileButton } from '../../components/TactileButton';
import { InlineError } from '../../components/InlineError';
import { KeyboardAwareScrollView } from '../../components/KeyboardAwareScrollView';
import { TransactionType } from '../../types/database';
import { MonthUnlockModal } from '../../components/MonthUnlockModal';
import { BankLogo } from '../../components/BankLogo';
import { EditButton } from '../../components/EditButton';
import {
  getCategoryIcon,
  getCategoryColor,
  DEFAULT_BORROW_CATEGORIES,
} from '../../utils/categoryIcons';
import {
  findPairedInternalTransfer,
  getInternalTransferDisplayInfo,
  isCreditCardPaymentTx,
  isInternalTransferTx,
  isSelfTransferTx,
  isCategoryExcludedFromSpending,
  isTxManuallyExcludedFromSpending,
  isTxExcludedFromSpending,
} from '../../utils/financeMath';
import {
  getPersonNameFromTransaction,
  normalizePersonName,
} from '../../utils/personLedger';
import { status as getLoanStatus, buildPersonLedgersFromLoans } from '../../utils/loans';

export const TransactionDetailScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const route = useRoute<any>();

  const { transactionId, initialMode } = route.params || {};

  const { accent, colors } = useSettingsStore();
  const styles = useMemo(() => getStyles(colors), [colors]);
  const transactions = useFinanceStore((s) => s.transactions);
  const transaction = useMemo(
    () => transactions.find((t) => t.id === transactionId),
    [transactions, transactionId]
  );
  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const incomeCategories = useFinanceStore((s) => s.incomeCategories);
  const excludedSpendingCategories = useFinanceStore((s) => s.excludedSpendingCategories);
  const excludedSpendingTxIds = useFinanceStore((s) => s.excludedSpendingTxIds);
  const loans = useFinanceStore((s) => s.loans);
  const loanPayments = useFinanceStore((s) => s.loanPayments);
  const updateTransactionOptimistic = useFinanceStore((s) => s.updateTransactionOptimistic);
  const deleteTransactionOptimistic = useFinanceStore((s) => s.deleteTransactionOptimistic);
  const updateTransferPair = useFinanceStore((s) => s.updateTransferPair);
  const deleteTransferPair = useFinanceStore((s) => s.deleteTransferPair);
  const isMonthLocked = useFinanceStore((s) => s.isMonthLocked);

  const txMonth = useMemo(
    () => (transaction ? transaction.date.substring(0, 7) : ''),
    [transaction]
  );
  const isLocked = useMemo(
    () => (txMonth ? isMonthLocked(txMonth) : false),
    [txMonth, isMonthLocked]
  );
  const [unlockModalVisible, setUnlockModalVisible] = useState(false);

  const formattedMonthLabel = useMemo(() => {
    if (!txMonth) return '';
    try {
      const [yearStr, monthStr] = txMonth.split('-');
      const d = new Date(parseInt(yearStr, 10), parseInt(monthStr, 10) - 1, 1);
      return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    } catch {
      return txMonth;
    }
  }, [txMonth]);

  const account = useMemo(
    () => accounts.find((a) => a.id === transaction?.account_id),
    [accounts, transaction?.account_id]
  );

  const pairedSibling = useMemo(
    () =>
      transaction
        ? findPairedInternalTransfer(transaction, transactions, accounts)
        : null,
    [transaction, transactions, accounts]
  );
  const isTransferPair = Boolean(
    transaction && pairedSibling && isInternalTransferTx(transaction)
  );
  const isCardBillPair = Boolean(
    transaction && pairedSibling && isCreditCardPaymentTx(transaction)
  );
  const isSelfTransferPair = Boolean(
    transaction && pairedSibling && isSelfTransferTx(transaction)
  );
  const bankLeg = useMemo(() => {
    if (!transaction || !isTransferPair || !pairedSibling) return null;
    return transaction.type === 'expense' ? transaction : pairedSibling;
  }, [transaction, isTransferPair, pairedSibling]);
  const cardLeg = useMemo(() => {
    if (!transaction || !isTransferPair || !pairedSibling) return null;
    return transaction.type === 'income' ? transaction : pairedSibling;
  }, [transaction, isTransferPair, pairedSibling]);
  const pairInfo = useMemo(() => {
    if (!bankLeg || !cardLeg) return null;
    return getInternalTransferDisplayInfo(bankLeg, cardLeg, accounts);
  }, [bankLeg, cardLeg, accounts]);

  const linkedBorrow = useMemo(() => {
    // 1. Check if linked to a loan
    const matchingLoan = (loans || []).find((l) => l.linked_transaction_id === transactionId);
    if (matchingLoan) {
      const loanStatus = getLoanStatus(matchingLoan, loanPayments);
      return {
        id: matchingLoan.id,
        user_id: matchingLoan.user_id,
        person_name: matchingLoan.person_name,
        amount: matchingLoan.principal,
        status: loanStatus,
        type: matchingLoan.type,
        linked_transaction_id: matchingLoan.linked_transaction_id,
        date: matchingLoan.date,
        created_at: matchingLoan.created_at,
        updated_at: matchingLoan.updated_at,
      };
    }

    // 2. Check if linked to a loan repayment
    const matchingPayment = (loanPayments || []).find((p) => p.linked_transaction_id === transactionId);
    if (matchingPayment) {
      const parentLoan = (loans || []).find((l) => l.id === matchingPayment.loan_id);
      return {
        id: matchingPayment.id,
        user_id: matchingPayment.user_id,
        person_name: parentLoan ? parentLoan.person_name : 'Person',
        amount: matchingPayment.amount,
        status: 'settled' as const,
        type: parentLoan ? (parentLoan.type === 'lent' ? 'borrowed' : 'lent') : 'lent',
        linked_transaction_id: matchingPayment.linked_transaction_id,
        date: matchingPayment.date,
        created_at: matchingPayment.created_at,
        updated_at: matchingPayment.created_at,
      };
    }

    // 3. Fallback: null if not linked to any loan or repayment
    return null;
  }, [loans, loanPayments, transactionId]);

  const personName = useMemo(() => {
    if (!transaction) return null;
    if (loans && loans.length > 0) {
      const matchingLoan = loans.find((l) => l.linked_transaction_id === transactionId);
      if (matchingLoan) return normalizePersonName(matchingLoan.person_name);
      const matchingPayment = (loanPayments || []).find((p) => p.linked_transaction_id === transactionId);
      if (matchingPayment) {
        const parentLoan = loans.find((l) => l.id === matchingPayment.loan_id);
        if (parentLoan) return normalizePersonName(parentLoan.person_name);
      }
    }
    return getPersonNameFromTransaction(transaction, []);
  }, [transaction, transactionId, loans, loanPayments]);

  const personLedger = useMemo(() => {
    if (!personName) return null;
    const ledgers = buildPersonLedgersFromLoans(loans || [], loanPayments || [], transactions, accounts);
    const key = normalizePersonName(personName).toLowerCase();
    return ledgers.find((pl) => pl.personName.toLowerCase() === key) || null;
  }, [personName, loans, loanPayments, transactions, accounts]);

  const isLinkedToLoanOrPayment = Boolean(linkedBorrow);

  // Screen State
  const [isEditing, setIsEditing] = useState(initialMode === 'edit' && !isLinkedToLoanOrPayment);
  const [deleteModalVisible, setDeleteModalVisible] = useState(initialMode === 'delete' && !isLinkedToLoanOrPayment);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const detailScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  // Edit Form State
  const [editAmount, setEditAmount] = useState(() => (transaction ? String(transaction.amount) : ''));
  const [editType, setEditType] = useState<TransactionType>(() => transaction?.type || 'expense');
  const [editAccountId, setEditAccountId] = useState(() => transaction?.account_id || '');
  const [editToCardId, setEditToCardId] = useState(() => cardLeg?.account_id || '');
  const [editCategory, setEditCategory] = useState(() => transaction?.category || '');
  const [editDate, setEditDate] = useState(() => transaction?.date || '');
  const [editNote, setEditNote] = useState(() =>
    isTransferPair ? pairInfo?.customNote || '' : transaction?.note || ''
  );
  const [editExcludeFromSpending, setEditExcludeFromSpending] = useState(() =>
    transaction ? isTxManuallyExcludedFromSpending(transaction, excludedSpendingTxIds) : false
  );

  const startEditing = () => {
    if (isLinkedToLoanOrPayment) return;
    if (transaction) {
      setEditAmount(String(transaction.amount));
      setEditType(transaction.type);
      setEditAccountId(isTransferPair && bankLeg ? bankLeg.account_id || '' : transaction.account_id || '');
      setEditToCardId(isTransferPair && cardLeg ? cardLeg.account_id || '' : '');
      setEditCategory(transaction.category);
      setEditDate(transaction.date);
      setEditNote(isTransferPair ? pairInfo?.customNote || '' : transaction.note || '');
      setEditExcludeFromSpending(
        isTxManuallyExcludedFromSpending(transaction, excludedSpendingTxIds)
      );
    }
    setIsEditing(true);
  };

  const getAvailableCategoriesForEdit = () => {
    if (editType === 'income') {
      if (transaction?.category && !incomeCategories.some((c) => c.toLowerCase() === transaction.category.toLowerCase())) {
        return [transaction.category, ...incomeCategories];
      }
      return incomeCategories;
    }
    if (editType === 'borrow_given' || editType === 'borrow_taken') return DEFAULT_BORROW_CATEGORIES;
    return categories;
  };

  const handleTypeSelect = (newType: TransactionType) => {
    setEditType(newType);
    let available: string[];
    if (newType === 'income') available = incomeCategories;
    else if (newType === 'borrow_given' || newType === 'borrow_taken') available = DEFAULT_BORROW_CATEGORIES;
    else available = categories;

    if (!available.includes(editCategory)) {
      setEditCategory(available[0] || 'Other');
    }
  };

  if (!transaction) {
    return (
      <View style={[styles.safeArea, { paddingTop: insets.top }]}>
        <View style={styles.topBar}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            activeOpacity={0.7}
          >
            <Ionicons name="arrow-back" size={22} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.topBarTitle}>TRANSACTION DETAILS</Text>
          <View style={{ width: 40 }} />
        </View>

        <View style={styles.emptyContainer}>
          <Ionicons name="alert-circle-outline" size={48} color={colors.textMuted} />
          <Text style={styles.emptyTitle}>Transaction Not Found</Text>
          <Text style={styles.emptySubtitle}>
            This transaction may have been deleted or does not exist.
          </Text>
          <TactileButton
            style={styles.emptyBackBtn}
            onPress={() => navigation.goBack()}
          >
            <Text style={styles.emptyBackBtnText}>Go Back</Text>
          </TactileButton>
        </View>
      </View>
    );
  }

  const isIncome = transaction.type === 'income';
  const isExpense = transaction.type === 'expense';
  const isBorrowTaken = transaction.type === 'borrow_taken';
  const isCardPaymentTx = isCreditCardPaymentTx(transaction);
  const isInternalTransfer = isInternalTransferTx(transaction);

  let amountPrefix = '';
  let amountColor: string = colors.textPrimary;

  if (isInternalTransfer) {
    amountPrefix = '⇄ ';
    amountColor = colors.textSecondary;
  } else if (isIncome || isBorrowTaken) {
    amountPrefix = '+';
    amountColor = accent.hex;
  } else if (isExpense) {
    amountPrefix = '−';
    amountColor = colors.alert;
  } else {
    amountPrefix = '−';
    amountColor = colors.warning;
  }

  const formattedAmount = Number(transaction.amount).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const categoryStyle = getCategoryColor(transaction.category, transaction.type, accent.hex);
  const categoryIcon = getCategoryIcon(transaction.category, transaction.type);

  // Formatted date string
  const formattedFullDate = (() => {
    try {
      const [year, month, day] = transaction.date.split('-').map(Number);
      const d = new Date(year, month - 1, day);
      return d.toLocaleDateString('en-US', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    } catch {
      return transaction.date;
    }
  })();

  const formattedTime = (() => {
    try {
      if (transaction.created_at) {
        const d = new Date(transaction.created_at);
        return d.toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
        });
      }
    } catch {}
    return null;
  })();

  // Handle Save Edits
  const handleSaveEdit = async () => {
    const numAmount = parseFloat(editAmount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setErrorMessage('Please enter a valid amount greater than 0');
      return;
    }
    if (!editAccountId && !transaction.paid_by_friend) {
      setErrorMessage(
        isTransferPair ? 'Please select the source From account' : 'Please select a payment account'
      );
      return;
    }
    if (isTransferPair && !editToCardId) {
      setErrorMessage('Please select the destination To account');
      return;
    }
    if (isTransferPair && editAccountId === editToCardId) {
      setErrorMessage('Source and destination accounts must be different');
      return;
    }
    if (!editCategory.trim() && !isTransferPair) {
      setErrorMessage('Please select a category');
      return;
    }
    if (!editDate.match(/^\d{4}-\d{2}-\d{2}$/)) {
      setErrorMessage('Please enter date in YYYY-MM-DD format');
      return;
    }

    const targetMonth = editDate.trim().substring(0, 7);
    if (isMonthLocked(targetMonth)) {
      const lockStatus = getMonthLockStatus(targetMonth);
      setErrorMessage(
        lockStatus.isFullyClosed
          ? `Month ${targetMonth} is permanently closed. Transactions cannot be moved to closed months.`
          : `Month ${targetMonth} is locked. Unlock the month with password before moving transactions to it.`
      );
      return;
    }

    setErrorMessage(null);
    setIsSaving(true);

    const res =
      isTransferPair && bankLeg && cardLeg
        ? await updateTransferPair({
            fromTxId: bankLeg.id,
            toTxId: cardLeg.id,
            fromAccountId: editAccountId,
            toAccountId: editToCardId,
            amount: numAmount,
            date: editDate.trim(),
            note: editNote.trim() || null,
          })
        : await updateTransactionOptimistic(transaction.id, {
            amount: numAmount,
            type: editType,
            account_id: editAccountId || transaction.account_id || (null as any),
            category: editCategory.trim(),
            date: editDate.trim(),
            note: editNote.trim() || null,
            exclude_from_spending: editType === 'expense' ? editExcludeFromSpending : false,
          });

    setIsSaving(false);

    if (res.success) {
      setIsEditing(false);
    } else {
      setErrorMessage(res.error || 'Failed to update transaction');
    }
  };

  // Handle Delete
  const handleDeleteConfirm = async () => {
    setIsDeleting(true);
    const res =
      isTransferPair && bankLeg && cardLeg
        ? await deleteTransferPair(bankLeg.id, cardLeg.id)
        : await deleteTransactionOptimistic(transaction.id);
    setIsDeleting(false);

    if (res.success) {
      setDeleteModalVisible(false);
      navigation.goBack();
    } else {
      setErrorMessage(res.error || 'Failed to delete transaction');
      setDeleteModalVisible(false);
    }
  };

  return (
    <View style={[styles.safeArea, { paddingTop: insets.top }]}>
      {/* Top Header */}
      <View style={styles.topBar}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => {
            if (isEditing) {
              setIsEditing(false);
            } else {
              navigation.goBack();
            }
          }}
          activeOpacity={0.7}
        >
          <Ionicons name="arrow-back" size={22} color={colors.textPrimary} />
        </TouchableOpacity>

        <Text style={styles.topBarTitle}>
          {isEditing ? 'EDIT TRANSACTION' : 'TRANSACTION DETAILS'}
        </Text>

        <View style={styles.topBarActions}>
          {!isEditing && (
            isLocked ? (
              <TouchableOpacity
                style={styles.lockedHeaderBadge}
                onPress={() => setUnlockModalVisible(true)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
              >
                <Ionicons name="lock-closed" size={13} color={colors.textMuted} />
                <Text style={styles.lockedHeaderBadgeText}>Locked</Text>
              </TouchableOpacity>
            ) : isLinkedToLoanOrPayment ? null : (
              <>
                <EditButton
                  size={32}
                  iconSize={15}
                  onPress={startEditing}
                  accessibilityLabel="Edit transaction"
                />

                <TouchableOpacity
                  style={styles.topActionIconBtn}
                  onPress={() => setDeleteModalVisible(true)}
                  activeOpacity={0.7}
                >
                  <Ionicons name="trash-outline" size={20} color={colors.alert} />
                </TouchableOpacity>
              </>
            )
          )}
        </View>
      </View>

      <InlineError message={errorMessage} onDismiss={() => setErrorMessage(null)} />

      <KeyboardAwareScrollView
        ref={detailScrollRef}
        extraScrollHeight={80}
        style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + SPACING.xl }]}
        showsVerticalScrollIndicator={false}
      >
        {!isEditing ? (
          // ================= VIEW MODE =================
          <>
            {/* Hero Card */}
            <View style={styles.heroCard}>
              <View style={[styles.heroIconContainer, { backgroundColor: categoryStyle.bg }]}>
                <Ionicons name={categoryIcon} size={36} color={categoryStyle.text} />
              </View>

              <Text style={[styles.heroAmount, TYPOGRAPHY.tabularText, { color: amountColor }]}>
                {amountPrefix}₹{formattedAmount}
              </Text>

              <View style={styles.heroTagsRow}>
                <View
                  style={[
                    styles.heroTypeBadge,
                    isInternalTransfer && { backgroundColor: `${accent.hex}22` },
                    !isInternalTransfer && isIncome && { backgroundColor: `${accent.hex}22` },
                    !isInternalTransfer && isExpense && { backgroundColor: colors.alertMuted },
                    (transaction.type === 'borrow_given' || transaction.type === 'borrow_taken') && {
                      backgroundColor: colors.warningMuted,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.heroTypeBadgeText,
                      isInternalTransfer && { color: accent.hex },
                      !isInternalTransfer && isIncome && { color: accent.hex },
                      !isInternalTransfer && isExpense && { color: colors.alert },
                      (transaction.type === 'borrow_given' || transaction.type === 'borrow_taken') && {
                        color: colors.warning,
                      },
                    ]}
                  >
                    {isCardPaymentTx
                      ? 'CARD BILL'
                      : isInternalTransfer
                      ? 'TRANSFER'
                      : transaction.type.replace('_', ' ').toUpperCase()}
                  </Text>
                </View>

                <View style={styles.heroCategoryBadge}>
                  <Text style={[styles.heroCategoryText, { color: categoryStyle.text }]}>
                    {transaction.category}
                  </Text>
                </View>

                {isExpense &&
                  !isInternalTransfer &&
                  isTxExcludedFromSpending(transaction, {
                    excludedCategories: excludedSpendingCategories,
                    excludedTxIds: excludedSpendingTxIds,
                  }) && (
                    <View
                      style={[
                        styles.heroCategoryBadge,
                        {
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          backgroundColor: colors.surfaceLight,
                        },
                      ]}
                    >
                      <Ionicons name="eye-off-outline" size={12} color={colors.textMuted} />
                      <Text style={[styles.heroCategoryText, { color: colors.textMuted }]}>
                        Excluded from chart
                      </Text>
                    </View>
                  )}
              </View>

              {isTransferPair && pairInfo ? (
                <Text style={styles.heroNoteTitle}>
                  {pairInfo.customNote ? `"${pairInfo.customNote}"` : pairInfo.routeLabel || pairInfo.title}
                </Text>
              ) : transaction.note ? (
                <Text style={styles.heroNoteTitle}>"{transaction.note}"</Text>
              ) : null}
            </View>

            {/* Quick Action Buttons (Edit & Delete) or Locked Notice Card */}
            {isLocked ? (
              <View style={styles.lockedNoticeCard}>
                <View style={styles.lockedNoticeIconBadge}>
                  <Ionicons name="lock-closed" size={20} color={colors.warning} />
                </View>
                <View style={styles.lockedNoticeContent}>
                  <Text style={styles.lockedNoticeTitle}>Month Locked (View Only)</Text>
                  <Text style={styles.lockedNoticeDesc}>
                    This entry belongs to {formattedMonthLabel} which is locked against modifications. Unlock this month to edit or delete it.
                  </Text>
                  <TouchableOpacity
                    style={[styles.unlockEntryBtn, { borderColor: accent.hex }]}
                    onPress={() => setUnlockModalVisible(true)}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="lock-open-outline" size={14} color={accent.hex} />
                    <Text style={[styles.unlockEntryBtnText, { color: accent.hex }]}>
                      Unlock {formattedMonthLabel}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : isLinkedToLoanOrPayment ? (
              <View style={[styles.linkedNoticeBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <Ionicons name="information-circle-outline" size={18} color={accent.hex} style={{ marginRight: 8 }} />
                <Text style={[styles.linkedNoticeText, { color: colors.textSecondary }]}>
                  Manage this from the Borrows tab
                </Text>
              </View>
            ) : null}

            {/* Structured Details Breakdown */}
            <View style={styles.sectionCard}>
              <Text style={styles.sectionHeaderTitle}>TRANSACTION INFORMATION</Text>

              {/* Payment Account / Linked Transfer */}
              {isTransferPair && pairInfo ? (
                <>
                  <View style={styles.infoRow}>
                    <View style={styles.infoLabelGroup}>
                      {pairInfo.fromAccount ? (
                        <BankLogo account={pairInfo.fromAccount} name={pairInfo.fromAccount.name} size={18} />
                      ) : (
                        <Ionicons name="wallet-outline" size={18} color={colors.textSecondary} />
                      )}
                      <Text style={styles.infoLabel}>{isCardBillPair ? 'Paid From' : 'Transferred From'}</Text>
                    </View>
                    <View style={styles.infoValueRight}>
                      <Text style={styles.infoValuePrimary}>{pairInfo.fromAccount?.name || 'Source Account'}</Text>
                      <View style={styles.accountTypeTag}>
                        <Text style={styles.accountTypeTagText}>
                          {pairInfo.fromAccount?.type ? pairInfo.fromAccount.type.toUpperCase() : 'SOURCE'}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.infoRow}>
                    <View style={styles.infoLabelGroup}>
                      {pairInfo.toAccount ? (
                        <BankLogo account={pairInfo.toAccount} name={pairInfo.toAccount.name} size={18} />
                      ) : (
                        <Ionicons name="card-outline" size={18} color={colors.textSecondary} />
                      )}
                      <Text style={styles.infoLabel}>{isCardBillPair ? 'To Credit Card' : 'Transferred To'}</Text>
                    </View>
                    <View style={styles.infoValueRight}>
                      <Text style={styles.infoValuePrimary}>{pairInfo.toAccount?.name || 'Destination Account'}</Text>
                      <View style={styles.accountTypeTag}>
                        <Text style={styles.accountTypeTagText}>
                          {pairInfo.toAccount?.type ? pairInfo.toAccount.type.replace('_', ' ').toUpperCase() : 'DESTINATION'}
                        </Text>
                      </View>
                    </View>
                  </View>
                </>
              ) : (
                <View style={styles.infoRow}>
                  <View style={styles.infoLabelGroup}>
                    {transaction.paid_by_friend ? (
                      <Ionicons name="people-outline" size={18} color={colors.warning} />
                    ) : account ? (
                      <BankLogo account={account} name={account.name} size={18} />
                    ) : (
                      <Ionicons name="wallet-outline" size={18} color={colors.textSecondary} />
                    )}
                    <Text style={styles.infoLabel}>Money Source</Text>
                  </View>
                  <View style={styles.infoValueRight}>
                    {transaction.paid_by_friend ? (
                      <>
                        <Text style={[styles.infoValuePrimary, { color: linkedBorrow?.status === 'settled' ? colors.income : colors.warning }]}>
                          Paid by {transaction.friend_name || 'Friend'}
                        </Text>
                        <View style={[styles.accountTypeTag, { backgroundColor: linkedBorrow?.status === 'settled' ? `${colors.income}20` : `${colors.warning}20` }]}>
                          <Text style={[styles.accountTypeTagText, { color: linkedBorrow?.status === 'settled' ? colors.income : colors.warning }]}>
                            {linkedBorrow?.status === 'settled' ? 'BORROWED DEBT (SETTLED)' : 'BORROWED DEBT (PENDING)'}
                          </Text>
                        </View>
                        {account ? (
                          <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>
                            Default Settlement: {account.name}
                          </Text>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <Text style={styles.infoValuePrimary}>{account?.name || 'Unknown Account'}</Text>
                        <View style={styles.accountTypeTag}>
                          <Text style={styles.accountTypeTagText}>
                            {account?.type ? account.type.toUpperCase() : 'ACCOUNT'}
                          </Text>
                        </View>
                      </>
                    )}
                  </View>
                </View>
              )}

              <View style={styles.divider} />

              {/* Category */}
              <View style={styles.infoRow}>
                <View style={styles.infoLabelGroup}>
                  <Ionicons name="pricetag-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Category</Text>
                </View>
                <Text style={styles.infoValuePrimary}>{transaction.category}</Text>
              </View>

              <View style={styles.divider} />

              {/* Date */}
              <View style={styles.infoRow}>
                <View style={styles.infoLabelGroup}>
                  <Ionicons name="calendar-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Date</Text>
                </View>
                <View style={styles.infoValueRight}>
                  <Text style={styles.infoValuePrimary}>{formattedFullDate}</Text>
                  <Text style={styles.infoValueSecondary}>{transaction.date}</Text>
                </View>
              </View>

              {formattedTime && (
                <>
                  <View style={styles.divider} />
                  <View style={styles.infoRow}>
                    <View style={styles.infoLabelGroup}>
                      <Ionicons name="time-outline" size={18} color={colors.textSecondary} />
                      <Text style={styles.infoLabel}>Logged Time</Text>
                    </View>
                    <Text style={styles.infoValuePrimary}>{formattedTime}</Text>
                  </View>
                </>
              )}

              <View style={styles.divider} />

              {/* Flow Direction */}
              <View style={styles.infoRow}>
                <View style={styles.infoLabelGroup}>
                  <Ionicons name="swap-vertical-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Flow Direction</Text>
                </View>
                <Text style={styles.infoValuePrimary}>
                  {isCardPaymentTx
                    ? 'Internal Card Bill Transfer (Excluded from Income/Spent)'
                    : isInternalTransfer
                    ? 'Self Transfer Between Sources (Excluded from Income/Spent)'
                    : isIncome
                    ? 'Inflow (Credited)'
                    : isExpense
                    ? 'Outflow (Deducted)'
                    : transaction.type === 'borrow_taken'
                    ? 'Borrow Inflow'
                    : 'Lent Outflow'}
                </Text>
              </View>

              <View style={styles.divider} />

              {/* Source */}
              <View style={styles.infoRow}>
                <View style={styles.infoLabelGroup}>
                  <Ionicons name="finger-print-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Input Source</Text>
                </View>
                <Text style={styles.infoValuePrimary}>
                  {transaction.source === 'screenshot' ? 'Screenshot OCR' : transaction.source === 'sms' ? 'SMS Detection' : 'Manual Entry'}
                </Text>
              </View>

              {/* Note / Remarks */}
              <View style={styles.divider} />
              <View style={styles.noteSection}>
                <View style={styles.infoLabelGroup}>
                  <Ionicons name="document-text-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.infoLabel}>Notes & Remarks</Text>
                </View>
                <Text style={styles.fullNoteText}>
                  {transaction.note ? transaction.note : 'No notes attached to this transaction.'}
                </Text>
              </View>

              {isExpense && !isInternalTransfer && (
                <>
                  <View style={styles.divider} />
                  <View style={styles.infoRow}>
                    <View style={[styles.infoLabelGroup, { flex: 1, paddingRight: 10 }]}>
                      <Ionicons name="pie-chart-outline" size={18} color={colors.textSecondary} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.infoLabel}>Spending Chart &amp; Budget</Text>
                        <Text style={styles.infoValueSecondary}>
                          {isCategoryExcludedFromSpending(transaction.category, excludedSpendingCategories)
                            ? `Hidden via category "${transaction.category}"`
                            : isTxManuallyExcludedFromSpending(transaction, excludedSpendingTxIds)
                            ? 'Excluded for this transaction'
                            : 'Included in Spending chart & budget'}
                        </Text>
                      </View>
                    </View>
                    {!isLocked &&
                      !isCategoryExcludedFromSpending(transaction.category, excludedSpendingCategories) && (
                        <Switch
                          value={isTxManuallyExcludedFromSpending(transaction, excludedSpendingTxIds)}
                          onValueChange={async (val) => {
                            const res = await updateTransactionOptimistic(transaction.id, {
                              exclude_from_spending: val,
                            });
                            if (!res.success && res.error) {
                              setErrorMessage(res.error);
                            }
                          }}
                          trackColor={{ false: colors.border, true: accent.hex + '66' }}
                          thumbColor={
                            isTxManuallyExcludedFromSpending(transaction, excludedSpendingTxIds)
                              ? accent.hex
                              : colors.textMuted
                          }
                        />
                      )}
                  </View>
                </>
              )}
            </View>

            {/* Person Transaction History & Net Ledger Card */}
            {personLedger ? (
              <View style={styles.sectionCard}>
                <View style={styles.ledgerCardHeader}>
                  <View
                    style={[
                      styles.ledgerAvatar,
                      { backgroundColor: `${personLedger.avatarColor}22` },
                    ]}
                  >
                    <Text
                      style={[styles.ledgerAvatarText, { color: personLedger.avatarColor }]}
                    >
                      {personLedger.personName.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <View style={styles.ledgerHeaderInfo}>
                    <Text style={styles.ledgerPersonName}>{personLedger.personName}</Text>
                    <Text style={styles.ledgerHeaderSub}>
                      {personLedger.status === 'settled'
                        ? 'All debts settled'
                        : personLedger.netBalance > 0
                        ? `${personLedger.personName} owes you`
                        : `You owe ${personLedger.personName}`}
                    </Text>
                  </View>

                  <View style={styles.ledgerHeaderBadgeCol}>
                    <View
                      style={[
                        styles.ledgerStatusPill,
                        {
                          backgroundColor:
                            personLedger.status === 'settled'
                              ? `${colors.income}1A`
                              : personLedger.netBalance > 0
                              ? `${colors.lent}1A`
                              : `${colors.borrowed}1A`,
                          borderColor:
                            personLedger.status === 'settled'
                              ? `${colors.income}44`
                              : personLedger.netBalance > 0
                              ? `${colors.lent}44`
                              : `${colors.borrowed}44`,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.ledgerStatusPillText,
                          {
                            color:
                              personLedger.status === 'settled'
                                ? colors.income
                                : personLedger.netBalance > 0
                                ? colors.lent
                                : colors.borrowed,
                          },
                        ]}
                      >
                        {personLedger.status === 'settled'
                          ? 'SETTLED'
                          : personLedger.netBalance > 0
                          ? 'OWED TO YOU'
                          : 'YOU OWE'}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.divider} />

                <View style={styles.ledgerSectionSubRow}>
                  <Text style={styles.sectionHeaderTitle}>
                    {personLedger.pendingCount > 0 ? 'ACTIVE LEDGER ENTRIES' : 'SETTLED HISTORY'}
                  </Text>
                  <Text style={styles.ledgerItemsCountText}>
                    {personLedger.entries.length} {personLedger.entries.length === 1 ? 'record' : 'records'}
                  </Text>
                </View>

                {/* Chronological list of all entries */}
                <View style={styles.ledgerEntriesList}>
                  {personLedger.entries.map((entry) => {
                    const isCurrent = entry.transactionId === transaction.id;
                    const isEntrySettled = entry.status === 'settled';
                    const isLent = entry.type === 'lent';
                    const isRepayRecv = entry.type === 'repayment_received';
                    const isRepayPaid = entry.type === 'repayment_paid';
                    const isFriend = entry.type === 'paid_by_friend';

                    let typeBadgeText = 'BORROWED';
                    let typeBadgeColor = colors.borrowed;
                    if (isLent) {
                      typeBadgeText = 'LENT';
                      typeBadgeColor = colors.lent;
                    } else if (isRepayRecv) {
                      typeBadgeText = 'REPAID TO YOU';
                      typeBadgeColor = colors.income;
                    } else if (isRepayPaid) {
                      typeBadgeText = 'REPAID BY YOU';
                      typeBadgeColor = colors.income;
                    } else if (isFriend) {
                      typeBadgeText = 'FRIEND EXPENSE';
                      typeBadgeColor = colors.warning;
                    }

                    return (
                      <View
                        key={entry.id}
                        style={[
                          styles.ledgerEntryRow,
                          isCurrent && [
                            styles.ledgerEntryRowCurrent,
                            { borderColor: accent.hex },
                          ],
                          isEntrySettled && { opacity: 0.55 },
                        ]}
                      >
                        <View style={styles.ledgerEntryLeft}>
                          <View style={styles.ledgerEntryTopLine}>
                            <View
                              style={[
                                styles.ledgerEntryTypeTag,
                                {
                                  backgroundColor: `${typeBadgeColor}1A`,
                                  borderColor: `${typeBadgeColor}44`,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.ledgerEntryTypeTagText,
                                  { color: typeBadgeColor },
                                ]}
                              >
                                {typeBadgeText}
                              </Text>
                            </View>

                            <View
                              style={[
                                styles.ledgerEntryTypeTag,
                                {
                                  backgroundColor: isEntrySettled ? `${colors.income}1A` : `${colors.warning}1A`,
                                  borderColor: isEntrySettled ? `${colors.income}33` : `${colors.warning}33`,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.ledgerEntryTypeTagText,
                                  { color: isEntrySettled ? colors.income : colors.warning },
                                ]}
                              >
                                {isEntrySettled ? 'SETTLED' : 'PENDING'}
                              </Text>
                            </View>

                            <Text style={styles.ledgerEntryDate}>{entry.date}</Text>

                            {isCurrent && (
                              <View
                                style={[
                                  styles.currentTxBadge,
                                  { backgroundColor: accent.hex },
                                ]}
                              >
                                <Text style={styles.currentTxBadgeText}>THIS ENTRY</Text>
                              </View>
                            )}
                          </View>

                          {entry.note ? (
                            <Text style={styles.ledgerEntryNote} numberOfLines={1}>
                              {entry.note}
                            </Text>
                          ) : null}

                          {entry.accountName && (
                            <Text style={styles.ledgerEntryAccount}>
                              Account: {entry.accountName}
                            </Text>
                          )}
                        </View>

                        <View style={styles.ledgerEntryRight}>
                          <Text
                            style={[
                              styles.ledgerEntryAmount,
                              TYPOGRAPHY.tabularText,
                              {
                                color:
                                  entry.direction === '+' ? colors.lent : colors.alert,
                              },
                            ]}
                          >
                            {entry.direction}₹
                            {entry.amount.toLocaleString('en-IN', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>

                {/* Net Summary Box */}
                <View style={styles.ledgerNetSummaryBox}>
                  <View style={styles.ledgerNetRow}>
                    <Text style={styles.ledgerNetLabel}>Total Lent / Given (+):</Text>
                    <Text style={[styles.ledgerNetVal, TYPOGRAPHY.tabularText, { color: colors.lent }]}>
                      +₹{personLedger.totalHistoricalLent.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </Text>
                  </View>

                  <View style={styles.ledgerNetRow}>
                    <Text style={styles.ledgerNetLabel}>Total Borrowed / Repaid (−):</Text>
                    <Text style={[styles.ledgerNetVal, TYPOGRAPHY.tabularText, { color: colors.alert }]}>
                      −₹{(personLedger.totalHistoricalBorrowed + personLedger.totalRepaidToMe).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </Text>
                  </View>

                  <View style={[styles.divider, { marginVertical: 6 }]} />

                  <View style={styles.ledgerNetRow}>
                    <Text style={styles.ledgerNetTotalLabel}>CURRENT NET BALANCE:</Text>
                    <Text
                      style={[
                        styles.ledgerNetTotalVal,
                        TYPOGRAPHY.tabularText,
                        {
                          color:
                            personLedger.netBalance > 0
                              ? colors.lent
                              : personLedger.netBalance < 0
                              ? colors.borrowed
                              : colors.income,
                        },
                      ]}
                    >
                      {personLedger.netBalance > 0 ? '+' : personLedger.netBalance < 0 ? '−' : ''}₹
                      {Math.abs(personLedger.netBalance).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </Text>
                  </View>
                </View>

                {/* Quick Link to Borrows Tab */}
                <TouchableOpacity
                  style={[styles.openBorrowsTabBtn, { borderColor: accent.hex }]}
                  onPress={() => navigation.navigate('MainTabs', { screen: 'Borrows' })}
                  activeOpacity={0.7}
                >
                  <Ionicons name="people-outline" size={15} color={accent.hex} style={{ marginRight: 6 }} />
                  <Text style={[styles.openBorrowsTabBtnText, { color: accent.hex }]}>
                    Open {personLedger.personName} in Borrows Tab
                  </Text>
                </TouchableOpacity>
              </View>
            ) : linkedBorrow ? (
              <View style={styles.sectionCard}>
                <Text style={styles.sectionHeaderTitle}>LINKED BORROW RECORD</Text>
                <View style={styles.infoRow}>
                  <View style={styles.infoLabelGroup}>
                    <Ionicons name="person-outline" size={18} color={colors.textSecondary} />
                    <Text style={styles.infoLabel}>Contact Person</Text>
                  </View>
                  <Text style={styles.infoValuePrimary}>{linkedBorrow.person_name}</Text>
                </View>
                <View style={styles.divider} />
                <View style={styles.infoRow}>
                  <View style={styles.infoLabelGroup}>
                    <Ionicons name="checkbox-outline" size={18} color={colors.textSecondary} />
                    <Text style={styles.infoLabel}>Status</Text>
                  </View>
                  <View
                    style={[
                      styles.borrowStatusBadge,
                      {
                        backgroundColor:
                          linkedBorrow.status === 'settled' ? `${accent.hex}22` : colors.warningMuted,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.borrowStatusBadgeText,
                        {
                          color:
                            linkedBorrow.status === 'settled' ? accent.hex : colors.warning,
                        },
                      ]}
                    >
                      {linkedBorrow.status.toUpperCase()}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Prominent Delete Button at Bottom (Only if not locked and not linked to loan) */}
            {!isLocked && !isLinkedToLoanOrPayment && (
              <TouchableOpacity
                style={styles.bottomDeleteBtn}
                onPress={() => setDeleteModalVisible(true)}
                activeOpacity={0.7}
              >
                <Ionicons name="trash-outline" size={18} color={colors.alert} />
                <Text style={styles.bottomDeleteBtnText}>Delete This Transaction</Text>
              </TouchableOpacity>
            )}
          </>
        ) : (
          // ================= EDIT MODE =================
          <View style={styles.editFormContainer}>
            {/* Amount Input */}
            <View style={styles.formField}>
              <Text style={styles.formFieldLabel}>AMOUNT (₹)</Text>
              <TextInput
                value={editAmount}
                onChangeText={setEditAmount}
                onFocus={() => {
                  setTimeout(() => {
                    detailScrollRef.current?.scrollTo({ y: 50, animated: true });
                  }, 150);
                }}
                keyboardType="decimal-pad"
                mode="outlined"
                outlineColor={colors.border}
                activeOutlineColor={accent.hex}
                textColor={colors.textPrimary}
                style={styles.formTextInput}
                placeholder="0.00"
              />
            </View>

            {!isTransferPair && (
              <>
                {/* Transaction Type Selector */}
                <View style={styles.formField}>
                  <Text style={styles.formFieldLabel}>TRANSACTION TYPE</Text>
                  <View style={styles.typeSelectorRow}>
                    {(
                      [
                        { type: 'expense' as TransactionType, label: 'Expense' },
                        { type: 'income' as TransactionType, label: 'Income' },
                        { type: 'borrow_given' as TransactionType, label: 'Lent' },
                        { type: 'borrow_taken' as TransactionType, label: 'Borrowed' },
                      ] as const
                    ).map((t) => {
                      const active = editType === t.type;
                      return (
                        <TouchableOpacity
                          key={t.type}
                          onPress={() => handleTypeSelect(t.type)}
                          style={[
                            styles.typePill,
                            active && {
                              borderColor: accent.hex,
                              backgroundColor: `${accent.hex}22`,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.typePillText,
                              active && { color: accent.hex, fontWeight: '700' },
                            ]}
                          >
                            {t.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              </>
            )}

            {/* Account Selector */}
            <View style={styles.formField}>
              <Text style={styles.formFieldLabel}>
                {isCardBillPair
                  ? 'PAY FROM (BANK / CASH)'
                  : isTransferPair
                  ? 'TRANSFERRED FROM'
                  : 'PAYMENT ACCOUNT'}
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                {(isCardBillPair ? accounts.filter((a) => a.type !== 'credit_card') : accounts).map((acc) => {
                  const active = editAccountId === acc.id;
                  return (
                    <TouchableOpacity
                      key={acc.id}
                      onPress={() => setEditAccountId(acc.id)}
                      style={[
                        styles.chipPill,
                        active && {
                          borderColor: accent.hex,
                          backgroundColor: `${accent.hex}22`,
                        },
                      ]}
                    >
                      <BankLogo account={acc} size={16} style={{ marginRight: 6 }} />
                      <Text
                        style={[
                          styles.chipPillText,
                          active && { color: accent.hex, fontWeight: '700' },
                        ]}
                      >
                        {acc.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {isTransferPair ? (
              <View style={styles.formField}>
                <Text style={styles.formFieldLabel}>
                  {isCardBillPair ? 'TO CREDIT CARD' : 'TRANSFERRED TO'}
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                  {(isCardBillPair
                    ? accounts.filter((a) => a.type === 'credit_card')
                    : accounts.filter((a) => a.id !== editAccountId)
                  ).map((acc) => {
                    const active = editToCardId === acc.id;
                    return (
                      <TouchableOpacity
                        key={acc.id}
                        onPress={() => setEditToCardId(acc.id)}
                        style={[
                          styles.chipPill,
                          active && {
                            borderColor: accent.hex,
                            backgroundColor: `${accent.hex}22`,
                          },
                        ]}
                      >
                        <BankLogo account={acc} size={16} style={{ marginRight: 6 }} />
                        <Text
                          style={[
                            styles.chipPillText,
                            active && { color: accent.hex, fontWeight: '700' },
                          ]}
                        >
                          {acc.name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            ) : (
              /* Category Selector */
              <View style={styles.formField}>
                <Text style={styles.formFieldLabel}>CATEGORY</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                  {getAvailableCategoriesForEdit().map((cat) => {
                    const active = editCategory === cat;
                    return (
                      <TouchableOpacity
                        key={cat}
                        onPress={() => setEditCategory(cat)}
                        style={[
                          styles.chipPill,
                          active && {
                            borderColor: accent.hex,
                            backgroundColor: `${accent.hex}22`,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipPillText,
                            active && { color: accent.hex, fontWeight: '700' },
                          ]}
                        >
                          {cat}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* Date Input */}
            <View style={styles.formField}>
              <Text style={styles.formFieldLabel}>DATE (YYYY-MM-DD)</Text>
              <TextInput
                value={editDate}
                onChangeText={setEditDate}
                onFocus={() => {
                  setTimeout(() => {
                    detailScrollRef.current?.scrollTo({ y: 350, animated: true });
                  }, 150);
                }}
                mode="outlined"
                outlineColor={colors.border}
                activeOutlineColor={accent.hex}
                textColor={colors.textPrimary}
                style={styles.formTextInput}
                placeholder="YYYY-MM-DD"
              />
            </View>

            {/* Note Input */}
            <View style={styles.formField}>
              <Text style={styles.formFieldLabel}>NOTE / DESCRIPTION</Text>
              <TextInput
                value={editNote}
                onChangeText={setEditNote}
                onFocus={() => {
                  setTimeout(() => {
                    detailScrollRef.current?.scrollToEnd({ animated: true });
                  }, 150);
                }}
                mode="outlined"
                outlineColor={colors.border}
                activeOutlineColor={accent.hex}
                textColor={colors.textPrimary}
                style={[styles.formTextInput, { minHeight: 70 }]}
                multiline
                numberOfLines={3}
                placeholder="Optional merchant or item note"
              />
            </View>

            {!isTransferPair && editType === 'expense' && (
              <View style={[styles.excludeToggleRow, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={[styles.excludeToggleTitle, { color: colors.textPrimary }]}>
                    Exclude from Spending Graph
                  </Text>
                  <Text style={[styles.excludeToggleSub, { color: colors.textMuted }]}>
                    {isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)
                      ? `"${editCategory}" is already hidden from charts & budget`
                      : 'Keep real account balance & Net Worth without skewing spending charts'}
                  </Text>
                </View>
                <Switch
                  value={
                    isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)
                      ? true
                      : editExcludeFromSpending
                  }
                  disabled={isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories)}
                  onValueChange={setEditExcludeFromSpending}
                  trackColor={{ false: colors.border, true: accent.hex + '66' }}
                  thumbColor={
                    isCategoryExcludedFromSpending(editCategory, excludedSpendingCategories) || editExcludeFromSpending
                      ? accent.hex
                      : colors.textMuted
                  }
                />
              </View>
            )}

            {/* Save & Cancel Buttons */}
            <View style={styles.formActionButtonsRow}>
              <TouchableOpacity
                style={styles.cancelButton}
                onPress={() => setIsEditing(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </TouchableOpacity>

              <TactileButton
                style={[styles.saveButton, { backgroundColor: accent.hex }]}
                onPress={handleSaveEdit}
                disabled={isSaving}
              >
                <Text style={styles.saveButtonText}>
                  {isSaving ? 'Saving...' : 'Save Changes'}
                </Text>
              </TactileButton>
            </View>
          </View>
        )}
      </KeyboardAwareScrollView>

      {/* Delete Confirmation Modal */}
      <Modal
        visible={deleteModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalAlertIcon}>
              <Ionicons name="trash-outline" size={32} color={colors.alert} />
            </View>

            <Text style={styles.modalTitle}>
              {isCardBillPair
                ? 'Delete Card Bill Payment?'
                : isSelfTransferPair
                ? 'Delete Transfer?'
                : 'Delete Transaction?'}
            </Text>
            <Text style={styles.modalMessage}>
              Are you sure you want to delete this{' '}
              {isCardBillPair
                ? 'credit card bill payment'
                : isSelfTransferPair
                ? 'money transfer'
                : 'transaction'}{' '}
              for{' '}
              <Text style={{ fontWeight: '700', color: colors.textPrimary }}>
                ₹{formattedAmount}
              </Text>
              ?{' '}
              {isTransferPair && pairInfo
                ? `This will remove both linked entries (${pairInfo.fromAccount?.name || 'Source'} and ${pairInfo.toAccount?.name || 'Destination'}) and reverse both balances.`
                : 'This action will reverse your account balance and recalculate your budgets.'}
            </Text>

            <View style={styles.modalActionsRow}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setDeleteModalVisible(false)}
                disabled={isDeleting}
              >
                <Text style={styles.modalCancelBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.modalDeleteConfirmBtn}
                onPress={handleDeleteConfirm}
                disabled={isDeleting}
              >
                <Text style={styles.modalDeleteConfirmBtnText}>
                  {isDeleting ? 'Deleting...' : 'Delete'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* MONTH UNLOCK MODAL */}
      <MonthUnlockModal
        visible={unlockModalVisible}
        month={txMonth}
        onClose={() => setUnlockModalVisible(false)}
        onUnlockSuccess={() => {
          startEditing();
        }}
      />
    </View>
  );
};

const getStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  backButton: {
    padding: SPACING.xs,
    borderRadius: 8,
  },
  topBarTitle: {
    color: colors.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  topBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  topActionIconBtn: {
    padding: SPACING.xs,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: SPACING.lg,
  },
  heroCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: SPACING.xl,
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  heroIconContainer: {
    width: 68,
    height: 68,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  heroAmount: {
    fontSize: 32,
    fontWeight: '800',
    marginBottom: SPACING.xs,
  },
  heroTagsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginBottom: SPACING.sm,
  },
  heroTypeBadge: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: 6,
  },
  heroTypeBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  heroCategoryBadge: {
    backgroundColor: colors.surfaceLight,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: 6,
  },
  heroCategoryText: {
    fontSize: 12,
    fontWeight: '700',
  },
  heroNoteTitle: {
    color: colors.textSecondary,
    fontSize: 14,
    fontStyle: 'italic',
    textAlign: 'center',
    marginTop: 4,
  },
  lockedHeaderBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
  },
  lockedHeaderBadgeText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  lockedNoticeCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: SPACING.md,
    marginBottom: SPACING.lg,
  },
  lockedNoticeIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.warning + '18',
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockedNoticeContent: {
    flex: 1,
  },
  lockedNoticeTitle: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 2,
  },
  lockedNoticeDesc: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: 10,
  },
  unlockEntryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
  },
  unlockEntryBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  linkedNoticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: SPACING.lg,
  },
  linkedNoticeText: {
    fontSize: 13,
    fontWeight: '600',
  },
  sectionCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  sectionHeaderTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: SPACING.md,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
  },
  infoLabelGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
  },
  infoLabel: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  infoValueRight: {
    alignItems: 'flex-end',
  },
  infoValuePrimary: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  infoValueSecondary: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  accountTypeTag: {
    backgroundColor: colors.surfaceLight,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginTop: 3,
  },
  accountTypeTagText: {
    color: colors.textSecondary,
    fontSize: 9,
    fontWeight: '700',
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: SPACING.sm,
  },
  noteSection: {
    paddingVertical: SPACING.xs,
  },
  fullNoteText: {
    color: colors.textPrimary,
    fontSize: 13,
    lineHeight: 19,
    marginTop: SPACING.xs,
    backgroundColor: colors.surfaceLight,
    padding: SPACING.md,
    borderRadius: 8,
  },
  borrowStatusBadge: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: 4,
  },
  borrowStatusBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  bottomDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.alertMuted,
    borderColor: colors.alert,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: SPACING.md,
    gap: SPACING.xs,
    marginTop: SPACING.xs,
  },
  bottomDeleteBtnText: {
    color: colors.alert,
    fontSize: 14,
    fontWeight: '700',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.xl,
  },
  emptyTitle: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: '700',
    marginTop: SPACING.md,
    marginBottom: SPACING.xs,
  },
  emptySubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    marginBottom: SPACING.xl,
  },
  emptyBackBtn: {
    backgroundColor: colors.surfaceLight,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: 8,
  },
  emptyBackBtnText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  // Edit Form Styles
  editFormContainer: {
    gap: SPACING.md,
  },
  formField: {
    marginBottom: SPACING.xs,
  },
  formFieldLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginBottom: SPACING.xs,
  },
  formTextInput: {
    backgroundColor: colors.surface,
  },
  typeSelectorRow: {
    flexDirection: 'row',
    gap: SPACING.xs,
  },
  typePill: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  typePillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  chipsRow: {
    flexDirection: 'row',
    gap: SPACING.xs,
    paddingVertical: 2,
  },
  chipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipPillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '500',
  },
  formActionButtonsRow: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.lg,
  },
  cancelButton: {
    flex: 1,
    backgroundColor: colors.surfaceLight,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: SPACING.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelButtonText: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: '700',
  },
  saveButton: {
    flex: 2,
    borderRadius: 10,
    paddingVertical: SPACING.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButtonText: {
    color: colors.textInverse,
    fontSize: 14,
    fontWeight: '800',
  },
  excludeToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  excludeToggleTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  excludeToggleSub: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  // Modal Styles
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.xl,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: SPACING.xl,
    width: '100%',
    maxWidth: 360,
    alignItems: 'center',
  },
  modalAlertIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.alertMuted,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  modalTitle: {
    color: colors.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: SPACING.xs,
  },
  modalMessage: {
    color: colors.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: SPACING.xl,
  },
  modalActionsRow: {
    flexDirection: 'row',
    gap: SPACING.md,
    width: '100%',
  },
  modalCancelBtn: {
    flex: 1,
    backgroundColor: colors.surfaceLight,
    borderRadius: 8,
    paddingVertical: SPACING.md,
    alignItems: 'center',
  },
  modalCancelBtnText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  modalDeleteConfirmBtn: {
    flex: 1,
    backgroundColor: colors.alert,
    borderRadius: 8,
    paddingVertical: SPACING.md,
    alignItems: 'center',
  },
  modalDeleteConfirmBtnText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: '800',
  },
  // Ledger Card Styles
  ledgerCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  ledgerAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ledgerAvatarText: {
    fontSize: 18,
    fontWeight: '800',
  },
  ledgerHeaderInfo: {
    flex: 1,
  },
  ledgerPersonName: {
    fontSize: 16,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  ledgerHeaderSub: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 2,
  },
  ledgerHeaderBadgeCol: {
    alignItems: 'flex-end',
  },
  ledgerStatusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  ledgerStatusPillText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  ledgerSectionSubRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  ledgerItemsCountText: {
    fontSize: 11,
    color: colors.textMuted,
  },
  ledgerEntriesList: {
    gap: 8,
    marginBottom: 12,
  },
  ledgerEntryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceLight,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  ledgerEntryRowCurrent: {
    borderWidth: 1.5,
  },
  ledgerEntryLeft: {
    flex: 1,
    paddingRight: 8,
  },
  ledgerEntryTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 3,
  },
  ledgerEntryTypeTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
  },
  ledgerEntryTypeTagText: {
    fontSize: 9,
    fontWeight: '800',
  },
  ledgerEntryDate: {
    fontSize: 11,
    color: colors.textMuted,
  },
  currentTxBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  currentTxBadgeText: {
    fontSize: 8,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  ledgerEntryNote: {
    fontSize: 12,
    color: colors.textPrimary,
    marginTop: 2,
  },
  ledgerEntryAccount: {
    fontSize: 10,
    color: colors.textSecondary,
    marginTop: 2,
  },
  ledgerEntryRight: {
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  ledgerEntryAmount: {
    fontSize: 14,
    fontWeight: '800',
  },
  ledgerNetSummaryBox: {
    backgroundColor: colors.surfaceLight,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 4,
    marginBottom: 12,
  },
  ledgerNetRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ledgerNetLabel: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  ledgerNetVal: {
    fontSize: 12,
    fontWeight: '700',
  },
  ledgerNetTotalLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  ledgerNetTotalVal: {
    fontSize: 15,
    fontWeight: '800',
  },
  openBorrowsTabBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
  },
  openBorrowsTabBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
