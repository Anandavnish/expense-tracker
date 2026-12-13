// web/src/components/AddTransactionModal.tsx
import React, { useEffect, useMemo, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { X, Sparkles, Upload, FileText } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { useAuthStore } from '../store/authStore';
import { useSettingsStore } from '../store/settingsStore';
import { useMerchantRulesStore } from '../store/merchantRulesStore';
import { parseTransaction } from '@shared/services/transactionParserCore';
import { formatLocalDate } from '@shared/utils/loans';
import { getAccountDisplay } from '@shared/constants/bankPresets';
import { parseReceiptWithGeminiVisionWeb } from '../services/geminiService';
import { BankLogo } from './BankLogo';
import { getCategoryIconSpec } from '../utils/categoryIcons';
import { getErrorMessage } from '../utils/errors';
import type { TransactionType } from '@shared/types/database';

const CREDIT_CARD_INCOME_CATEGORIES = [
  'Credit Card Payment',
  'Cashback',
  'Refund',
  'Reward Redemption',
  'Other',
];

interface Props {
  isOpen: boolean;
  defaultAccountId?: string;
  onClose: () => void;
}

export const AddTransactionModal: React.FC<Props> = ({ isOpen, defaultAccountId, onClose }) => {
  const { user } = useAuthStore();
  if (!isOpen || !user) return null;
  return <AddTransactionDialog user={user} defaultAccountId={defaultAccountId} onClose={onClose} />;
};

const AddTransactionDialog: React.FC<{
  user: User;
  defaultAccountId?: string;
  onClose: () => void;
}> = ({ user, defaultAccountId, onClose }) => {
  const {
    accounts,
    categories,
    incomeCategories,
    selectedMonth,
    addTransactionOptimistic,
    payCreditCardBill,
    addCategory,
    addIncomeCategory,
    createLoan,
  } = useFinanceStore();
  const { geminiApiKey, hasGeminiApiKey } = useSettingsStore();
  const { rules, recordManualRule } = useMerchantRulesStore();

  const [type, setType] = useState<TransactionType>('expense');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState(categories[0] || 'Food');
  const [customCategory, setCustomCategory] = useState('');
  const [accountId, setAccountId] = useState(() =>
    defaultAccountId && accounts.some((a) => a.id === defaultAccountId)
      ? defaultAccountId
      : accounts[0]?.id || ''
  );
  const [date, setDate] = useState(() => {
    const todayIso = formatLocalDate(new Date());
    const curMonth = todayIso.slice(0, 7);
    if (selectedMonth && selectedMonth < curMonth) {
      const [y, m] = selectedMonth.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      return `${selectedMonth}-${String(lastDay).padStart(2, '0')}`;
    }
    return todayIso;
  });
  const [time, setTime] = useState('');
  const [note, setNote] = useState('');
  const [paidByFriend, setPaidByFriend] = useState(false);
  const [friendName, setFriendName] = useState('');
  const [smsText, setSmsText] = useState('');
  const [parsingStatus, setParsingStatus] = useState<string | null>(null);
  const [billFromAccountId, setBillFromAccountId] = useState('');
  const [billToCardId, setBillToCardId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeAccountId =
    accountId && accounts.some((a) => a.id === accountId) ? accountId : accounts[0]?.id || '';

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId),
    [accounts, activeAccountId]
  );
  const liquidAccounts = useMemo(
    () => accounts.filter((a) => a.type !== 'credit_card'),
    [accounts]
  );
  const creditCardAccounts = useMemo(
    () => accounts.filter((a) => a.type === 'credit_card'),
    [accounts]
  );
  const isCardBillPaymentMode =
    (customCategory.trim() || category) === 'Credit Card Payment' &&
    (type === 'income' || type === 'expense');

  const availableCategories = useMemo(() => {
    if (type === 'income') {
      return activeAccount?.type === 'credit_card'
        ? CREDIT_CARD_INCOME_CATEGORIES
        : incomeCategories;
    }
    return categories;
  }, [type, activeAccount?.type, categories, incomeCategories]);

  const handleParseSms = () => {
    if (!smsText.trim()) return;
    const parsed = parseTransaction({
      rawText: smsText,
      userAccounts: accounts,
      availableCategories: categories,
      learnedRules: rules,
    });
    if (parsed.amount != null) setAmount(String(parsed.amount));
    if (parsed.suggestedType) setType(parsed.suggestedType);
    if (parsed.suggestedCategory && parsed.suggestedCategory !== 'Uncategorized') {
      setCategory(parsed.suggestedCategory);
    }
    if (parsed.merchant && parsed.merchant !== 'Unknown') setNote(parsed.merchant);
    if (parsed.matchedAccountId) setAccountId(parsed.matchedAccountId);
    if (parsed.date) setDate(parsed.date);
    if (parsed.time) setTime(parsed.time);
    setParsingStatus(
      parsed.amount != null
        ? `Extracted ₹${parsed.amount}${parsed.merchant !== 'Unknown' ? ` • ${parsed.merchant}` : ''}`
        : 'Parsed message text'
    );
  };

  const handleReceiptUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!hasGeminiApiKey || !geminiApiKey) {
      setError('Add your Gemini API key in Settings to scan receipt images on web.');
      return;
    }
    setParsingStatus('Scanning receipt with Gemini Vision...');
    setError(null);
    try {
      const res = await parseReceiptWithGeminiVisionWeb(geminiApiKey, file, categories);
      if (res.amount != null) setAmount(String(res.amount));
      if (res.type) setType(res.type);
      if (res.category) setCategory(res.category);
      if (res.merchant) setNote(res.merchant);
      if (res.date) setDate(res.date);
      setParsingStatus('Receipt scanned! Review and save.');
    } catch (err: unknown) {
      setParsingStatus(null);
      setError(getErrorMessage(err, 'Could not scan receipt'));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = Number(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setError('Please enter a valid positive amount.');
      return;
    }

    const finalCategory = customCategory.trim() || category || 'Other';
    if (finalCategory.toLowerCase() !== 'credit card payment' && customCategory.trim()) {
      if (type === 'expense') addCategory(customCategory.trim());
      else if (type === 'income') addIncomeCategory(customCategory.trim());
    }

    setSubmitting(true);
    setError(null);

    try {
      if (isCardBillPaymentMode) {
        const isCardAcc = activeAccount?.type === 'credit_card';
        const resolvedFromId = isCardAcc
          ? billFromAccountId || (liquidAccounts.length === 1 ? liquidAccounts[0].id : '')
          : activeAccountId;
        const resolvedCardId = isCardAcc
          ? activeAccountId
          : billToCardId || (creditCardAccounts.length === 1 ? creditCardAccounts[0].id : '');
        if (!resolvedFromId) {
          setError('Please select the paying Bank/Cash account.');
          setSubmitting(false);
          return;
        }
        if (!resolvedCardId) {
          setError('Please select the Credit Card being paid.');
          setSubmitting(false);
          return;
        }
        const res = await payCreditCardBill(
          resolvedCardId,
          resolvedFromId,
          numAmount,
          user.id,
          date,
          note.trim() || undefined
        );
        if (!res.success) {
          setError(res.error || 'Failed to save credit card bill payment');
          setSubmitting(false);
          return;
        }
      } else if (type === 'borrow_given' || type === 'borrow_taken') {
        const res = await createLoan({
          person_name: friendName.trim() || note.trim() || 'Friend',
          type: type === 'borrow_given' ? 'lent' : 'borrowed',
          principal: numAmount,
          date,
          account_id: activeAccountId || null,
        });
        if (!res.success) {
          setError(res.error || 'Failed to save loan');
          setSubmitting(false);
          return;
        }
      } else {
        const isFriendExpense = type === 'expense' && paidByFriend;
        const cleanFriendName = isFriendExpense ? friendName.trim() || 'Friend' : null;
        const res = await addTransactionOptimistic({
          user_id: user.id,
          account_id: isFriendExpense ? null : activeAccountId || null,
          type,
          amount: numAmount,
          category: finalCategory,
          note: note.trim() || null,
          date,
          transaction_time: time ? (time.length === 5 ? `${time}:00` : time) : null,
          source: smsText.trim() ? 'sms' : 'manual',
          ...(isFriendExpense
            ? { paid_by_friend: true, friend_name: cleanFriendName }
            : {}),
        });
        if (!res.success) {
          setError(res.error || 'Failed to save transaction');
          setSubmitting(false);
          return;
        }
        if (note.trim() && finalCategory) {
          recordManualRule(user.id, note.trim(), finalCategory, type).catch(() => {});
        }
      }
      setAmount('');
      setNote('');
      setSmsText('');
      setCustomCategory('');
      setPaidByFriend(false);
      setFriendName('');
      setTime('');
      setParsingStatus(null);
      setSubmitting(false);
      onClose();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Error saving transaction'));
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold tracking-tight">Log Transaction</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] cursor-pointer transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Smart SMS / Receipt Parser */}
        <div className="mb-4 p-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold flex items-center gap-1.5 text-[var(--text-secondary)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              Smart Paste (UPI / Bank SMS) or Receipt
            </span>
            <label className="text-xs text-[var(--accent)] font-semibold flex items-center gap-1 cursor-pointer hover:underline">
              <Upload className="w-3.5 h-3.5" />
              Scan Receipt
              <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
            </label>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={smsText}
              onChange={(e) => setSmsText(e.target.value)}
              placeholder="Paste UPI/bank SMS text here..."
              className="flex-1 text-xs px-3 py-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={handleParseSms}
              className="btn-primary px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1"
            >
              <FileText className="w-3.5 h-3.5" />
              Parse
            </button>
          </div>
          {parsingStatus ? <p className="text-[11px] font-medium text-[var(--income)]">{parsingStatus}</p> : null}
        </div>

        {error ? (
          <div className="mb-3 p-2.5 rounded-lg bg-[var(--expense-muted)] border border-[var(--expense)]/30 text-[var(--expense)] text-xs">
            {error}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Type Tabs */}
          <div className="grid grid-cols-4 gap-1.5 bg-[var(--bg)] p-1 rounded-xl border border-[var(--border)]">
            {(
              [
                { id: 'expense', label: 'Expense' },
                { id: 'income', label: 'Income' },
                { id: 'borrow_given', label: 'Lent' },
                { id: 'borrow_taken', label: 'Borrowed' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setType(t.id);
                  if (t.id === 'income') {
                    const incList =
                      activeAccount?.type === 'credit_card'
                        ? CREDIT_CARD_INCOME_CATEGORIES
                        : incomeCategories;
                    if (!incList.includes(category)) setCategory(incList[0] || 'Pocket Money');
                  } else if (t.id === 'expense' && !categories.includes(category)) {
                    setCategory(categories[0] || 'Food');
                  }
                }}
                className={`py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  type === t.id
                    ? 'btn-primary'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Amount (₹)</label>
              <input
                type="number"
                step="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-base font-bold outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Account</label>
              <select
                value={activeAccountId}
                onChange={(e) => setAccountId(e.target.value)}
                disabled={paidByFriend}
                className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)] disabled:opacity-50"
              >
                {accounts.length === 0 ? <option value="">No accounts</option> : null}
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {getAccountDisplay(acc).title} ({acc.type.replace('_', ' ')})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Visual Money Source pills matching Phone */}
          {accounts.length > 0 && !paidByFriend && (
            <div className="flex flex-wrap gap-1.5">
              {accounts.map((acc) => {
                const selected = acc.id === activeAccountId;
                const display = getAccountDisplay(acc);
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => setAccountId(acc.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-muted)] text-[var(--on-accent-muted)]'
                        : 'bg-[var(--bg)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60'
                    }`}
                  >
                    <BankLogo account={acc} size={18} />
                    <span>{display.title}</span>
                  </button>
                );
              })}
            </div>
          )}

          {type === 'expense' ? (
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={paidByFriend}
                onChange={(e) => setPaidByFriend(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              Paid by a friend (no account balance change)
            </label>
          ) : null}

          {paidByFriend || type === 'borrow_given' || type === 'borrow_taken' ? (
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Person / Friend Name</label>
              <input
                type="text"
                value={friendName}
                onChange={(e) => setFriendName(e.target.value)}
                placeholder="e.g. Rahul"
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
          ) : null}

          {type !== 'borrow_given' && type !== 'borrow_taken' ? (
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1.5">Category</label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {availableCategories.map((cat) => {
                  const selected = category === cat && !customCategory;
                  const spec = getCategoryIconSpec(cat, type);
                  const CatIcon = spec.icon;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setCategory(cat);
                        setCustomCategory('');
                      }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition cursor-pointer ${
                        selected
                          ? 'btn-primary border-transparent'
                          : 'bg-[var(--bg)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60'
                      }`}
                    >
                      <CatIcon className="w-3 h-3" style={!selected ? { color: spec.color } : undefined} />
                      <span>{cat}</span>
                    </button>
                  );
                })}
              </div>
              <input
                type="text"
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
                placeholder={
                  type === 'income'
                    ? 'Or add custom income category (e.g. Pocket Money)...'
                    : 'Or type a custom category...'
                }
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none focus:border-[var(--accent)]"
              />
              {isCardBillPaymentMode && (
                <div className="mt-2.5 p-3 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] space-y-2">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    {activeAccount?.type === 'credit_card'
                      ? 'Pay Card Bill From (Bank / Cash)'
                      : 'Credit Card Being Paid'}
                  </label>
                  <select
                    value={
                      activeAccount?.type === 'credit_card'
                        ? billFromAccountId || (liquidAccounts.length === 1 ? liquidAccounts[0].id : '')
                        : billToCardId || (creditCardAccounts.length === 1 ? creditCardAccounts[0].id : '')
                    }
                    onChange={(e) =>
                      activeAccount?.type === 'credit_card'
                        ? setBillFromAccountId(e.target.value)
                        : setBillToCardId(e.target.value)
                    }
                    className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none focus:border-[var(--accent)]"
                  >
                    <option value="">Select account...</option>
                    {(activeAccount?.type === 'credit_card' ? liquidAccounts : creditCardAccounts).map(
                      (acc) => (
                        <option key={acc.id} value={acc.id}>
                          {getAccountDisplay(acc).title}
                        </option>
                      )
                    )}
                  </select>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Saved as a single balanced card bill transfer — updates both balances without counting as Income or Spent.
                  </p>
                </div>
              )}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1">Time (optional)</label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Merchant / Note</label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Swiggy, Uber, Rent..."
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-primary w-full py-3 rounded-xl font-semibold text-sm disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'Saving...' : 'Save Transaction'}
          </button>
        </form>
      </div>
    </div>
  );
};
