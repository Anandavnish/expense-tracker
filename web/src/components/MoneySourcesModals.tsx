// web/src/components/MoneySourcesModals.tsx
import React, { useState, useEffect } from 'react';
import {
  X,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Edit3,
  Trash2,
  Plus,
  Landmark,
  Banknote,
  CreditCard,
  CheckCircle2,
  Globe,
  Gem,
  Rocket,
  Gift,
  Briefcase,
  Wallet,
} from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { useAuthStore } from '../store/authStore';
import { BankLogo } from './BankLogo';
import { formatCurrency } from '../utils/format';
import { getErrorMessage } from '../utils/errors';
import { calculateCreditCardCycleDues } from '@shared/utils/financeMath';
import {
  BANK_PRESETS_DATA,
  CARD_ISSUERS_DATA,
  CUSTOM_PALETTE_COLORS,
  CUSTOM_ICON_IDS,
  parseAccountDetails,
  getAccountDisplay,
  buildFormattedAccountName,
} from '@shared/constants/bankPresets';
import type { Account, AccountType, BankPresetCode, CreditCardIssuerCode } from '@shared/types/database';

const CUSTOM_LUCIDE_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  'business-outline': Landmark,
  'wallet-outline': Wallet,
  'card-outline': CreditCard,
  'globe-outline': Globe,
  'diamond-outline': Gem,
  'rocket-outline': Rocket,
  'gift-outline': Gift,
  'briefcase-outline': Briefcase,
};

interface MoneySourcesModalProps {
  isOpen: boolean;
  initialMode?: 'list' | 'add' | 'edit';
  initialEditAccount?: Account | null;
  initialPresetType?: AccountType;
  onClose: () => void;
}

function computeInitialFormValues(
  mode: 'list' | 'add' | 'edit',
  initialEditAccount: Account | null,
  presetType: AccountType
) {
  const acc = mode === 'edit' ? initialEditAccount : null;
  if (acc) {
    const parsed = parseAccountDetails(acc);
    let balance = '';
    if (acc.type === 'credit_card') {
      const out = Math.abs(Math.min(0, Number(acc.current_balance || 0)));
      balance = out > 0 ? String(out) : '';
    } else {
      const bal = Number(acc.current_balance || 0);
      balance = bal !== 0 ? String(bal) : '';
    }
    return {
      view: 'form' as const,
      editingAccount: acc as Account | null,
      type: acc.type,
      name: parsed.customName || '',
      bankPreset: (acc.bank_preset || parsed.preset || (parsed.customName ? 'Custom' : 'SBI')) as BankPresetCode,
      cardIssuer: (acc.card_issuer || parsed.issuer || (parsed.customName ? 'Custom' : 'HDFC')) as CreditCardIssuerCode,
      customColor: acc.custom_color || CUSTOM_PALETTE_COLORS[0],
      customIcon:
        acc.custom_icon ||
        (acc.type === 'credit_card'
          ? 'card-outline'
          : acc.type === 'cash'
          ? 'wallet-outline'
          : 'business-outline'),
      balance,
      creditLimit: acc.credit_limit ? String(acc.credit_limit) : '',
      billingCycleDay: acc.billing_cycle_day ? String(acc.billing_cycle_day) : '',
      paymentDueDay: acc.payment_due_day ? String(acc.payment_due_day) : '',
      billedDue:
        acc.current_statement_billed_due !== undefined && acc.current_statement_billed_due !== null
          ? String(acc.current_statement_billed_due)
          : '',
    };
  }
  return {
    view: mode === 'add' ? ('form' as const) : ('list' as const),
    editingAccount: null as Account | null,
    type: presetType,
    name: '',
    bankPreset: 'SBI' as BankPresetCode,
    cardIssuer: 'HDFC' as CreditCardIssuerCode,
    customColor: CUSTOM_PALETTE_COLORS[0] as string,
    customIcon:
      presetType === 'credit_card'
        ? 'card-outline'
        : presetType === 'cash'
        ? 'wallet-outline'
        : 'business-outline',
    balance: '',
    creditLimit: '',
    billingCycleDay: '',
    paymentDueDay: '',
    billedDue: '',
  };
}

export const MoneySourcesModal: React.FC<MoneySourcesModalProps> = ({
  isOpen,
  initialMode = 'list',
  initialEditAccount = null,
  initialPresetType = 'bank',
  onClose,
}) => {
  if (!isOpen) return null;
  return (
    <MoneySourcesDialog
      key={`${initialMode}_${initialEditAccount?.id || ''}_${initialPresetType}`}
      initialMode={initialMode}
      initialEditAccount={initialEditAccount}
      initialPresetType={initialPresetType}
      onClose={onClose}
    />
  );
};

const MoneySourcesDialog: React.FC<Omit<MoneySourcesModalProps, 'isOpen'>> = ({
  initialMode = 'list',
  initialEditAccount = null,
  initialPresetType = 'bank',
  onClose,
}) => {
  const { user } = useAuthStore();
  const {
    accounts,
    transactions,
    netWorthExcludedAccountIds,
    createAccountOptimistic,
    updateAccountOptimistic,
    deleteAccountOptimistic,
    reorderAccounts,
    setAccountIncludedInNetWorth,
  } = useFinanceStore();

  const initial = computeInitialFormValues(initialMode, initialEditAccount, initialPresetType);

  const [view, setView] = useState<'list' | 'form'>(initial.view);
  const [editingAccount, setEditingAccount] = useState<Account | null>(initial.editingAccount);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);

  // Form states matching mobile app DashboardScreen
  const [editType, setEditType] = useState<AccountType>(initial.type);
  const [editBankPreset, setEditBankPreset] = useState<BankPresetCode>(initial.bankPreset);
  const [editCardIssuer, setEditCardIssuer] = useState<CreditCardIssuerCode>(initial.cardIssuer);
  const [editCustomColor, setEditCustomColor] = useState<string>(initial.customColor);
  const [editCustomIcon, setEditCustomIcon] = useState<string>(initial.customIcon);
  const [editName, setEditName] = useState(initial.name);
  const [editBalance, setEditBalance] = useState(initial.balance);
  const [editCreditLimit, setEditCreditLimit] = useState(initial.creditLimit);
  const [editBillingCycleDay, setEditBillingCycleDay] = useState(initial.billingCycleDay);
  const [editPaymentDueDay, setEditPaymentDueDay] = useState(initial.paymentDueDay);
  const [editBilledDue, setEditBilledDue] = useState(initial.billedDue);
  const [editIncludeInNetWorth, setEditIncludeInNetWorth] = useState(() =>
    initial.editingAccount ? !netWorthExcludedAccountIds.includes(initial.editingAccount.id) : true
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const initForm = (acc?: Account | null, presetType: AccountType = 'bank') => {
    setFormError(null);
    const next = computeInitialFormValues(acc ? 'edit' : 'add', acc ?? null, presetType);
    setEditingAccount(next.editingAccount);
    setEditType(next.type);
    setEditName(next.name);
    setEditBankPreset(next.bankPreset);
    setEditCardIssuer(next.cardIssuer);
    setEditCustomColor(next.customColor);
    setEditCustomIcon(next.customIcon);
    setEditBalance(next.balance);
    setEditCreditLimit(next.creditLimit);
    setEditBillingCycleDay(next.billingCycleDay);
    setEditPaymentDueDay(next.paymentDueDay);
    setEditBilledDue(next.billedDue);
    setEditIncludeInNetWorth(
      next.editingAccount ? !netWorthExcludedAccountIds.includes(next.editingAccount.id) : true
    );
    setView('form');
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteTarget) setDeleteTarget(null);
        else if (view === 'form' && initialMode === 'list') {
          setView('list');
          setEditingAccount(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, view, initialMode, onClose]);

  const moveAccount = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= accounts.length) return;
    const copy = [...accounts];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    reorderAccounts(copy);
  };

  const activePreset = editType === 'bank' ? editBankPreset : editType === 'credit_card' ? editCardIssuer : '';
  const previewName = buildFormattedAccountName(editType, activePreset, editName);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || saving) return;
    setFormError(null);

    const finalName = buildFormattedAccountName(editType, activePreset, editName);
    const rawVal = parseFloat(editBalance) || 0;
    const parsedBalance = editType === 'credit_card' ? -Math.abs(rawVal) : rawVal;
    const parsedLimit = editType === 'credit_card' && editCreditLimit ? parseFloat(editCreditLimit) || null : null;
    const parsedBillingDay =
      editType === 'credit_card' && editBillingCycleDay
        ? Math.min(31, Math.max(1, parseInt(editBillingCycleDay, 10) || 1))
        : null;
    const parsedDueDay =
      editType === 'credit_card' && editPaymentDueDay
        ? Math.min(31, Math.max(1, parseInt(editPaymentDueDay, 10) || 1))
        : null;
    const parsedBilledDue =
      editType === 'credit_card' && editBilledDue.trim()
        ? Math.max(0, parseFloat(editBilledDue) || 0)
        : null;

    const isCustom =
      (editType === 'bank' && editBankPreset === 'Custom') ||
      (editType === 'credit_card' && editCardIssuer === 'Custom');

    const payload = {
      name: finalName,
      type: editType,
      current_balance: parsedBalance,
      credit_limit: parsedLimit,
      billing_cycle_day: parsedBillingDay,
      payment_due_day: parsedDueDay,
      current_statement_billed_due: parsedBilledDue,
      bank_preset: editType === 'bank' ? editBankPreset : null,
      card_issuer: editType === 'credit_card' ? editCardIssuer : null,
      custom_color: isCustom ? editCustomColor : null,
      custom_icon: isCustom ? editCustomIcon : null,
    };

    setSaving(true);
    try {
      if (editingAccount) {
        const res = await updateAccountOptimistic(editingAccount.id, payload);
        if (!res.success) {
          setFormError(res.error || 'Failed to update money source');
          setSaving(false);
          return;
        }
        setAccountIncludedInNetWorth(editingAccount.id, editIncludeInNetWorth);
      } else {
        const res = await createAccountOptimistic({
          user_id: user.id,
          ...payload,
        });
        if (!res.success) {
          setFormError(res.error || 'Failed to create money source');
          setSaving(false);
          return;
        }
        if (res.account && !editIncludeInNetWorth) {
          setAccountIncludedInNetWorth(res.account.id, false);
        }
      }
      setSaving(false);
      if (initialMode === 'list') {
        setView('list');
        setEditingAccount(null);
      } else {
        onClose();
      }
    } catch (err: unknown) {
      setFormError(getErrorMessage(err, 'Could not save account'));
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await deleteAccountOptimistic(deleteTarget.id);
    setDeleteTarget(null);
    if (editingAccount?.id === deleteTarget.id) {
      setView('list');
      setEditingAccount(null);
    }
  };

  const previewAccount: Account = {
    id: editingAccount?.id || 'preview',
    user_id: user?.id || '',
    name: previewName,
    type: editType,
    current_balance: Number(editBalance || 0),
    credit_limit: editCreditLimit ? Number(editCreditLimit) : null,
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
    created_at: '',
    updated_at: '',
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (view === 'form' && initialMode === 'list') {
                setView('list');
                setEditingAccount(null);
              } else {
                onClose();
              }
            }}
            className="w-9 h-9 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] flex items-center justify-center text-[var(--text-primary)] hover:opacity-80 cursor-pointer"
            aria-label={view === 'form' && initialMode === 'list' ? 'Back to list' : 'Close'}
          >
            {view === 'form' && initialMode === 'list' ? (
              <ArrowLeft className="w-4 h-4" />
            ) : (
              <X className="w-4 h-4" />
            )}
          </button>

          <div className="text-center flex-1 min-w-0">
            <h3 className="text-base font-bold text-[var(--text-primary)]">
              {view === 'form'
                ? editingAccount
                  ? 'Edit Money Source'
                  : 'Add Money Source'
                : 'Manage Money Sources'}
            </h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {view === 'form'
                ? 'Choose bank or card issuer preset and balance'
                : `${accounts.length} account${accounts.length === 1 ? '' : 's'} • Reorder, edit, or add`}
            </p>
          </div>

          <div className="w-9" />
        </div>

        {/* Body */}
        {view === 'list' ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
              {accounts.length === 0 ? (
                <div className="py-12 text-center text-sm text-[var(--text-muted)]">
                  No money sources found yet. Add your first bank account, wallet, or card below.
                </div>
              ) : (
                accounts.map((acc, idx) => {
                  const { title, subtitle } = getAccountDisplay(acc);
                  const dues = acc.type === 'credit_card' ? calculateCreditCardCycleDues(acc, transactions) : null;
                  return (
                    <div
                      key={acc.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border)] hover:border-[var(--accent)]/50 transition"
                    >
                      <button
                        type="button"
                        onClick={() => initForm(acc)}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <BankLogo account={acc} name={title} size={40} />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {title}
                          </p>
                          <p className="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
                            <span>{subtitle}</span>
                            <span>•</span>
                            <span
                              className="font-semibold tabular-nums"
                              style={{
                                color:
                                  acc.type === 'credit_card'
                                    ? 'var(--lent)'
                                    : Number(acc.current_balance) >= 0
                                    ? 'var(--text-primary)'
                                    : 'var(--expense)',
                              }}
                            >
                              {dues
                                ? dues.isSplitActive
                                  ? `${formatCurrency(dues.billedDues)} + ${formatCurrency(dues.unbilledDues)} Due`
                                  : `${formatCurrency(dues.totalDues)} Due`
                                : formatCurrency(acc.current_balance)}
                            </span>
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveAccount(idx, -1)}
                          disabled={idx === 0}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface)] disabled:opacity-25 cursor-pointer"
                          title="Move up"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveAccount(idx, 1)}
                          disabled={idx === accounts.length - 1}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface)] disabled:opacity-25 cursor-pointer"
                          title="Move down"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => initForm(acc)}
                          className="p-1.5 rounded-lg text-[var(--accent)] hover:bg-[var(--accent-muted)] cursor-pointer"
                          title="Edit"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(acc)}
                          className="p-1.5 rounded-lg text-[var(--expense)] hover:bg-[var(--expense-muted)] cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="p-4 border-t border-[var(--border)] bg-[var(--surface)] shrink-0">
              <button
                type="button"
                onClick={() => initForm(null, 'bank')}
                className="w-full py-3 rounded-xl font-semibold text-sm btn-primary flex items-center justify-center gap-2 cursor-pointer hover:opacity-95 transition"
              >
                <Plus className="w-4 h-4" />
                Add New Money Source
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSave} className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {formError ? (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs">
                  {formError}
                </div>
              ) : null}

              {/* 1. Source Type Selector */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-2">
                  Select Source Type
                </label>
                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      { id: 'bank', label: 'Bank Account', Icon: Landmark },
                      { id: 'cash', label: 'Cash Wallet', Icon: Banknote },
                      { id: 'credit_card', label: 'Credit Card', Icon: CreditCard },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = editType === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setEditType(id)}
                        className={`p-3 rounded-xl border flex flex-col items-center justify-center gap-1.5 text-xs font-semibold transition cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-muted)] text-[var(--on-accent-muted)] border-[var(--accent)]'
                            : 'bg-[var(--surface-elevated)]/50 text-[var(--text-secondary)] border-[var(--border)] hover:border-[var(--accent)]/50'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Bank Preset Grid */}
              {editType === 'bank' ? (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-2">
                    Select Bank Preset
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {BANK_PRESETS_DATA.map((preset) => {
                      const active = editBankPreset === preset.code;
                      return (
                        <button
                          key={preset.code}
                          type="button"
                          onClick={() => setEditBankPreset(preset.code)}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-muted)] border-[var(--accent)] text-[var(--on-accent-muted)]'
                              : 'bg-[var(--surface-elevated)]/40 border-[var(--border)] hover:border-[var(--accent)]/40'
                          }`}
                        >
                          <BankLogo
                            presetId={preset.code}
                            name={preset.label}
                            brandColor={preset.color}
                            size={34}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold truncate">{preset.label}</p>
                            <p className="text-[10px] text-[var(--text-muted)] truncate">{preset.short}</p>
                          </div>
                          {active ? <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* 3. Card Issuer Grid */}
              {editType === 'credit_card' ? (
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-2">
                    Select Card Issuer
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {CARD_ISSUERS_DATA.map((issuer) => {
                      const active = editCardIssuer === issuer.code;
                      return (
                        <button
                          key={issuer.code}
                          type="button"
                          onClick={() => setEditCardIssuer(issuer.code)}
                          className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-muted)] border-[var(--accent)] text-[var(--on-accent-muted)]'
                              : 'bg-[var(--surface-elevated)]/40 border-[var(--border)] hover:border-[var(--accent)]/40'
                          }`}
                        >
                          <BankLogo
                            presetId={issuer.code}
                            name={issuer.label}
                            brandColor={issuer.color}
                            size={34}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-bold truncate">{issuer.label}</p>
                            <p className="text-[10px] text-[var(--text-muted)] truncate">{issuer.short}</p>
                          </div>
                          {active ? <CheckCircle2 className="w-4 h-4 text-[var(--accent)] shrink-0" /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Custom Color & Icon Pickers */}
              {((editType === 'bank' && editBankPreset === 'Custom') ||
                (editType === 'credit_card' && editCardIssuer === 'Custom')) ? (
                <div className="p-3.5 rounded-xl bg-[var(--surface-elevated)]/50 border border-[var(--border)] space-y-3">
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                      Custom Color
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {CUSTOM_PALETTE_COLORS.map((col) => (
                        <button
                          key={col}
                          type="button"
                          onClick={() => setEditCustomColor(col)}
                          className={`w-7 h-7 rounded-full cursor-pointer transition ${
                            editCustomColor === col ? 'ring-2 ring-offset-2 ring-[var(--accent)] scale-110' : ''
                          }`}
                          style={{ backgroundColor: col }}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                      Custom Icon
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {CUSTOM_ICON_IDS.map((ic) => {
                        const IconComp = CUSTOM_LUCIDE_MAP[ic] || Landmark;
                        const active = editCustomIcon === ic;
                        return (
                          <button
                            key={ic}
                            type="button"
                            onClick={() => setEditCustomIcon(ic)}
                            className={`p-2 rounded-xl border cursor-pointer ${
                              active
                                ? 'bg-[var(--accent-muted)] border-[var(--accent)] text-[var(--on-accent-muted)]'
                                : 'bg-[var(--surface)] border-[var(--border)] text-[var(--text-secondary)]'
                            }`}
                          >
                            <IconComp className="w-4 h-4" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Live Display Preview */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border-subtle)]">
                <div className="flex items-center gap-3 min-w-0">
                  <BankLogo account={previewAccount} name={previewName} size={38} />
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-bold">
                      Preview on Dashboard &amp; Phone
                    </p>
                    <p className="text-sm font-bold text-[var(--text-primary)] truncate">{previewName}</p>
                  </div>
                </div>
              </div>

              {/* 4. Name / Nickname & Balance */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                    {editType === 'bank'
                      ? 'Account Nickname / Last 4 Digits'
                      : editType === 'credit_card'
                      ? 'Card Nickname / Last 4 Digits'
                      : 'Wallet Name'}
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder={
                      editType === 'bank'
                        ? 'e.g. 0186 or Salary A/c'
                        : editType === 'credit_card'
                        ? 'e.g. 0817 or Millennia'
                        : 'e.g. Cash Wallet'
                    }
                    className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                    {editType === 'credit_card'
                      ? editingAccount
                        ? 'Current Outstanding Due (₹)'
                        : 'Starting Outstanding Due (₹)'
                      : editingAccount
                      ? 'Current Balance (₹)'
                      : 'Starting Balance (₹)'}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={editBalance}
                    onChange={(e) => setEditBalance(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm font-semibold tabular-nums outline-none focus:border-[var(--accent)]"
                  />
                </div>
              </div>

              {/* Credit Card Extra Fields */}
              {editType === 'credit_card' ? (
                <div className="space-y-3.5 pt-1">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                        Total Credit Limit (₹)
                      </label>
                      <input
                        type="number"
                        value={editCreditLimit}
                        onChange={(e) => setEditCreditLimit(e.target.value)}
                        placeholder="e.g. 50000"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm tabular-nums outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                        Billing Day (1-31)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={editBillingCycleDay}
                        onChange={(e) => setEditBillingCycleDay(e.target.value)}
                        placeholder="e.g. 15"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm tabular-nums outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                        Due Day (1-31)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={editPaymentDueDay}
                        onChange={(e) => setEditPaymentDueDay(e.target.value)}
                        placeholder="e.g. 5"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm tabular-nums outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] mb-1">
                      Current Statement Billed Due (₹) (Optional)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={editBilledDue}
                      onChange={(e) => setEditBilledDue(e.target.value)}
                      placeholder="Auto-calculated from cycle transactions if blank"
                      className="w-full px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm tabular-nums outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--text-secondary)]">
                      Limit: {formatCurrency(parseFloat(editCreditLimit) || 0)} • Due:{' '}
                      {formatCurrency(parseFloat(editBalance) || 0)}
                    </span>
                    <span className="font-bold text-[var(--accent)] tabular-nums">
                      Available Credit:{' '}
                      {formatCurrency(
                        Math.max(0, (parseFloat(editCreditLimit) || 0) - (parseFloat(editBalance) || 0))
                      )}
                    </span>
                  </div>
                </div>
              ) : null}

              <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--surface-elevated)]/60 border border-[var(--border)] cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    Include in Total Net Worth
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Turn off to track this source without counting its balance in Total Net Worth
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={editIncludeInNetWorth}
                  onChange={(e) => setEditIncludeInNetWorth(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] shrink-0"
                />
              </label>
            </div>

            {/* Footer */}
            <div className="p-4 border-t border-[var(--border)] bg-[var(--surface)] flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (initialMode === 'list') {
                    setView('list');
                    setEditingAccount(null);
                  } else {
                    onClose();
                  }
                }}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                {initialMode === 'list' ? 'Back' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl text-xs font-semibold btn-primary hover:opacity-95 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save Money Source'}
              </button>
            </div>
          </form>
        )}

        {/* Delete Confirm Overlay */}
        {deleteTarget ? (
          <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4">
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-sm p-5 space-y-4 shadow-2xl">
              <h4 className="text-base font-bold text-[var(--text-primary)]">Delete Money Source?</h4>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                Are you sure you want to delete <strong>{deleteTarget.name}</strong>? Past transaction history linked to this source will be preserved.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 rounded-xl text-xs border border-[var(--border)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                >
                  Delete Source
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
