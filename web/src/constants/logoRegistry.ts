// web/src/constants/logoRegistry.ts
// Static Vite asset map pointing directly to the shared PNG logos in app/assets/logos/
import { normalizePresetId } from '@shared/constants/bankPresets';

import sbiLogo from '@logos/sbi.png';
import ippbLogo from '@logos/ippb.png';
import hdfcLogo from '@logos/hdfc.png';
import canaraLogo from '@logos/canara.png';
import pnbLogo from '@logos/pnb.png';
import bobLogo from '@logos/bob.png';
import finoLogo from '@logos/fino.png';
import sbiCardLogo from '@logos/sbi_card.png';
import iciciLogo from '@logos/icici.png';
import axisLogo from '@logos/axis.png';
import kotakLogo from '@logos/kotak.png';
import sliceLogo from '@logos/slice.png';
import onecardLogo from '@logos/onecard.png';

export { normalizePresetId };

export const BANK_LOGOS: Record<string, string> = {
  SBI: sbiLogo,
  sbi: sbiLogo,
  'India Post': ippbLogo,
  'india post': ippbLogo,
  india_post: ippbLogo,
  IPPB: ippbLogo,
  ippb: ippbLogo,
  HDFC: hdfcLogo,
  hdfc: hdfcLogo,
  Canara: canaraLogo,
  canara: canaraLogo,
  PNB: pnbLogo,
  pnb: pnbLogo,
  BOB: bobLogo,
  bob: bobLogo,
  Fino: finoLogo,
  fino: finoLogo,
  'Fino Bank': finoLogo,
  'fino bank': finoLogo,
  'Fino Payments Bank': finoLogo,
  'fino payments bank': finoLogo,

  'SBI Card': sbiCardLogo,
  'sbi card': sbiCardLogo,
  sbi_card: sbiCardLogo,
  sbicard: sbiCardLogo,
  ICICI: iciciLogo,
  icici: iciciLogo,
  Axis: axisLogo,
  axis: axisLogo,
  Kotak: kotakLogo,
  kotak: kotakLogo,
  Slice: sliceLogo,
  slice: sliceLogo,
  OneCard: onecardLogo,
  onecard: onecardLogo,
  one_card: onecardLogo,
  'one card': onecardLogo,
};

export function getBankLogo(presetId?: string | null): string | null {
  if (!presetId) return null;
  const raw = presetId.trim();
  if (raw === 'Custom' || raw.toLowerCase() === 'custom') return null;

  if (BANK_LOGOS[raw]) return BANK_LOGOS[raw];
  const normalized = normalizePresetId(raw);
  if (BANK_LOGOS[normalized]) return BANK_LOGOS[normalized];
  const compact = normalized.replace(/\s+/g, '');
  if (BANK_LOGOS[compact]) return BANK_LOGOS[compact];

  return null;
}
