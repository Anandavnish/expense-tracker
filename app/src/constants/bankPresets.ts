// app/src/constants/bankPresets.ts
// Shared Bank & Credit Card presets, brand colors, preset inference, and display formatting
// Zero React Native dependencies — imported by both Expo Mobile (`app/`) and Web (`web/`).
import type { Account, AccountType, BankPresetCode, CreditCardIssuerCode } from '../types/database';

export const BANK_BRAND_COLORS = {
  sbi: '#1B5E20',
  indiaPost: '#C62828',
  hdfc: '#0D47A1',
  canara: '#00838F',
  pnb: '#AD1457',
  bob: '#E65100',
  fino: '#8E163B',
  slice: '#7C3AED',
  custom: '#6366F1',
} as const;

export const CARD_BRAND_COLORS = {
  hdfc: '#0D47A1',
  sbiCard: '#1B5E20',
  icici: '#B71C1C',
  axis: '#880E4F',
  kotak: '#C2185B',
  slice: '#7C3AED',
  oneCard: '#2563EB',
  custom: '#059669',
} as const;

export const CUSTOM_PALETTE_COLORS = [
  '#3B82F6',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
  '#84CC16',
] as const;

export const CUSTOM_ICON_IDS = [
  'business-outline',
  'wallet-outline',
  'card-outline',
  'globe-outline',
  'diamond-outline',
  'rocket-outline',
  'gift-outline',
  'briefcase-outline',
] as const;

export type CustomIconId = (typeof CUSTOM_ICON_IDS)[number];

export interface BankPresetMeta {
  code: BankPresetCode;
  label: string;
  short: string;
  color: string;
}

export const BANK_PRESETS_DATA: BankPresetMeta[] = [
  { code: 'SBI', label: 'SBI', short: 'State Bank', color: BANK_BRAND_COLORS.sbi },
  { code: 'India Post', label: 'India Post', short: 'Post Office', color: BANK_BRAND_COLORS.indiaPost },
  { code: 'HDFC', label: 'HDFC', short: 'HDFC Bank', color: BANK_BRAND_COLORS.hdfc },
  { code: 'Canara', label: 'Canara', short: 'Canara Bank', color: BANK_BRAND_COLORS.canara },
  { code: 'PNB', label: 'PNB', short: 'Punjab National', color: BANK_BRAND_COLORS.pnb },
  { code: 'BOB', label: 'BOB', short: 'Bank of Baroda', color: BANK_BRAND_COLORS.bob },
  { code: 'Fino', label: 'Fino', short: 'Fino Bank', color: BANK_BRAND_COLORS.fino },
  { code: 'Slice', label: 'Slice', short: 'Slice Bank', color: BANK_BRAND_COLORS.slice },
  { code: 'Custom', label: '+ Custom', short: 'Other Bank', color: BANK_BRAND_COLORS.custom },
];

export interface CardIssuerMeta {
  code: CreditCardIssuerCode;
  label: string;
  short: string;
  color: string;
}

export const CARD_ISSUERS_DATA: CardIssuerMeta[] = [
  { code: 'HDFC', label: 'HDFC', short: 'HDFC Bank', color: CARD_BRAND_COLORS.hdfc },
  { code: 'SBI Card', label: 'SBI Card', short: 'SBI Cards', color: CARD_BRAND_COLORS.sbiCard },
  { code: 'ICICI', label: 'ICICI', short: 'ICICI Bank', color: CARD_BRAND_COLORS.icici },
  { code: 'Axis', label: 'Axis', short: 'Axis Bank', color: CARD_BRAND_COLORS.axis },
  { code: 'Kotak', label: 'Kotak', short: 'Kotak Mahindra', color: CARD_BRAND_COLORS.kotak },
  { code: 'Slice', label: 'Slice', short: 'Slice Card', color: CARD_BRAND_COLORS.slice },
  { code: 'OneCard', label: 'OneCard', short: 'OneCard', color: CARD_BRAND_COLORS.oneCard },
  { code: 'Custom', label: '+ Custom', short: 'Other Issuer', color: CARD_BRAND_COLORS.custom },
];

export function normalizePresetId(presetId?: string | null): string {
  if (!presetId) return '';
  return presetId
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function getInitials(name?: string | null, presetId?: string | null): string {
  const target = (name || presetId || '').trim();
  if (!target) return 'BK';

  const clean = target.replace(/^[+\-•\s]+/, '').trim();
  if (!clean) return 'BK';

  const parts = clean.split(/[\s•\-_/]+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0].charAt(0).toUpperCase();
    const second = parts[1].charAt(0).toUpperCase();
    if (/[A-Z0-9]/.test(first) && /[A-Z0-9]/.test(second)) {
      return `${first}${second}`;
    }
    if (/[A-Z0-9]/.test(first)) return first;
  }

  const word = parts[0] || '';
  const letters = word.replace(/[^A-Za-z0-9]/g, '');
  if (letters.length >= 2) {
    return letters.substring(0, 2).toUpperCase();
  }
  if (letters.length === 1) {
    return letters.toUpperCase();
  }
  return 'BK';
}

export function inferPresetFromText(text?: string | null): string | null {
  if (!text) return null;
  const clean = text.trim();
  if (!clean) return null;

  if (clean.includes('•')) {
    const parts = clean.split('•').map((s) => s.trim());
    for (const part of parts) {
      const match = inferPresetFromText(part);
      if (match) return match;
    }
  }

  const lower = clean.toLowerCase();

  if (lower.includes('sbi card') || lower.includes('sbicard')) return 'SBI Card';
  if (lower.includes('onecard') || lower.includes('one card')) return 'OneCard';
  if (lower.includes('india post') || lower.includes('ippb') || lower.includes('post office')) return 'India Post';
  if (lower.includes('bank of baroda') || lower.includes('bob')) return 'BOB';
  if (lower.includes('punjab national') || lower.includes('pnb')) return 'PNB';
  if (lower.includes('state bank') || lower.includes('sbi')) return 'SBI';

  if (lower.includes('hdfc')) return 'HDFC';
  if (lower.includes('icici')) return 'ICICI';
  if (lower.includes('axis')) return 'Axis';
  if (lower.includes('kotak')) return 'Kotak';
  if (lower.includes('canara')) return 'Canara';
  if (lower.includes('fino')) return 'Fino';
  if (lower.includes('slice')) return 'Slice';

  return null;
}

export function resolveAccountPreset(acc?: Account | null): string | null {
  if (!acc) return null;
  if (acc.type === 'bank') {
    if (acc.bank_preset && acc.bank_preset !== 'Custom') return acc.bank_preset;
  }
  if (acc.type === 'credit_card') {
    if (acc.card_issuer && acc.card_issuer !== 'Custom') return acc.card_issuer;
  }
  if (acc.name) {
    const inferred = inferPresetFromText(acc.name);
    if (inferred) return inferred;
  }
  return acc.bank_preset || acc.card_issuer || null;
}

export function resolveAccountBrandColor(
  acc?: Account | null,
  presetId?: string | null,
  fallbackColor: string = '#6366F1'
): string {
  if (acc?.custom_color) return acc.custom_color;
  if (acc?.type === 'cash') return '#10B981';

  const effectivePreset = presetId || resolveAccountPreset(acc) || inferPresetFromText(acc?.name);
  if (effectivePreset) {
    const norm = normalizePresetId(effectivePreset).replace(/\s+/g, '');
    if (norm === 'sbi') return BANK_BRAND_COLORS.sbi;
    if (norm === 'indiapost' || norm === 'ippb') return BANK_BRAND_COLORS.indiaPost;
    if (norm === 'hdfc') return BANK_BRAND_COLORS.hdfc;
    if (norm === 'canara') return BANK_BRAND_COLORS.canara;
    if (norm === 'pnb') return BANK_BRAND_COLORS.pnb;
    if (norm === 'bob') return BANK_BRAND_COLORS.bob;
    if (norm === 'fino' || norm === 'finobank') return BANK_BRAND_COLORS.fino;

    if (norm === 'sbicard') return CARD_BRAND_COLORS.sbiCard;
    if (norm === 'icici') return CARD_BRAND_COLORS.icici;
    if (norm === 'axis') return CARD_BRAND_COLORS.axis;
    if (norm === 'kotak') return CARD_BRAND_COLORS.kotak;
    if (norm === 'slice') return CARD_BRAND_COLORS.slice;
    if (norm === 'onecard') return CARD_BRAND_COLORS.oneCard;
  }

  return fallbackColor;
}

export function parseAccountDetails(acc: Account): {
  preset?: string | null;
  issuer?: string | null;
  customName: string;
} {
  const raw = acc.name?.trim() || '';
  if (acc.type === 'bank') {
    if (raw.includes('•')) {
      const parts = raw.split('•').map((s) => s.trim());
      const match = BANK_PRESETS_DATA.find((p) => p.code.toLowerCase() === parts[0].toLowerCase());
      return {
        preset: match ? match.code : parts[0],
        customName: parts.slice(1).join(' • '),
      };
    }
    const directMatch = BANK_PRESETS_DATA.find((p) => p.code.toLowerCase() === raw.toLowerCase());
    if (directMatch) {
      return { preset: directMatch.code, customName: '' };
    }
    return { preset: acc.bank_preset || null, customName: raw };
  }
  if (acc.type === 'credit_card') {
    if (raw.includes('•')) {
      const parts = raw.split('•').map((s) => s.trim());
      const match = CARD_ISSUERS_DATA.find((i) => i.code.toLowerCase() === parts[0].toLowerCase());
      return {
        issuer: match ? match.code : parts[0],
        customName: parts.slice(1).join(' • '),
      };
    }
    const directMatch = CARD_ISSUERS_DATA.find((i) => i.code.toLowerCase() === raw.toLowerCase());
    if (directMatch) {
      return { issuer: directMatch.code, customName: '' };
    }
    return { issuer: acc.card_issuer || null, customName: raw };
  }
  return { preset: null, issuer: null, customName: raw };
}

export function getAccountDisplay(acc: Account): { title: string; subtitle: string } {
  const rawName = acc.name?.trim();

  if (acc.type === 'bank') {
    const parsed = parseAccountDetails(acc);
    const preset = acc.bank_preset && acc.bank_preset !== 'Custom' ? acc.bank_preset : parsed.preset;
    const subName = parsed.customName;
    if (preset && subName) {
      return { title: `${preset} • ${subName}`, subtitle: 'Bank Account' };
    }
    if (preset) {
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
    }
    if (issuer) {
      return { title: issuer, subtitle: 'Credit Card' };
    }
    return { title: rawName || 'Credit Card', subtitle: 'Credit Card' };
  }

  return { title: rawName || 'Cash Wallet', subtitle: 'Cash Wallet' };
}

export function buildFormattedAccountName(
  type: AccountType,
  presetOrIssuer: string = '',
  nickname: string = ''
): string {
  const nick = (nickname || '').trim();
  const preset = (presetOrIssuer || '').trim();
  if (type === 'bank') {
    if (preset && preset !== 'Custom') {
      return nick && nick.toLowerCase() !== preset.toLowerCase()
        ? `${preset} • ${nick}`
        : preset;
    }
    return nick || 'Bank Account';
  }
  if (type === 'credit_card') {
    if (preset && preset !== 'Custom') {
      return nick && nick.toLowerCase() !== preset.toLowerCase()
        ? `${preset} • ${nick}`
        : preset;
    }
    return nick || 'Credit Card';
  }
  return nick || 'Cash Wallet';
}
