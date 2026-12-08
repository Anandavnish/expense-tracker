// web/src/components/BankLogo.tsx
import React, { useState } from 'react';
import {
  Landmark,
  Wallet,
  CreditCard,
  Globe,
  Gem,
  Rocket,
  Gift,
  Briefcase,
} from 'lucide-react';
import { getBankLogo } from '../constants/logoRegistry';
import {
  getInitials,
  inferPresetFromText,
  resolveAccountPreset,
  resolveAccountBrandColor,
} from '@shared/constants/bankPresets';
import type { Account } from '@shared/types/database';

export interface BankLogoProps {
  size?: number;
  presetId?: string | null;
  name?: string | null;
  brandColor?: string | null;
  account?: Account | null;
  className?: string;
}

const CUSTOM_ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  'business-outline': Landmark,
  'wallet-outline': Wallet,
  'card-outline': CreditCard,
  'globe-outline': Globe,
  'diamond-outline': Gem,
  'rocket-outline': Rocket,
  'gift-outline': Gift,
  'briefcase-outline': Briefcase,
};

export const BankLogo: React.FC<BankLogoProps> = ({
  size = 38,
  presetId,
  name,
  brandColor,
  account,
  className = '',
}) => {
  const [hasImageError, setHasImageError] = useState(false);

  const effectivePreset =
    presetId ??
    resolveAccountPreset(account) ??
    inferPresetFromText(account?.name) ??
    inferPresetFromText(name);

  const effectiveName = name ?? account?.name;
  const effectiveBrandColor =
    brandColor ?? resolveAccountBrandColor(account, effectivePreset, 'var(--accent)');

  const logoSrc = effectivePreset ? getBankLogo(effectivePreset) : null;
  const borderRadius = Math.max(6, Math.round(size * 0.28));

  if (logoSrc && !hasImageError) {
    const padding = Math.max(2, Math.min(6, Math.round(size * 0.12)));
    return (
      <div
        className={`inline-flex items-center justify-center shrink-0 overflow-hidden select-none ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius,
          padding,
          backgroundColor: 'var(--logo-tile-bg, #FFFFFF)',
          border: '1px solid var(--border-subtle, #E2E2E8)',
        }}
      >
        <img
          src={logoSrc}
          alt={effectiveName || effectivePreset || 'Bank logo'}
          className="w-full h-full object-contain"
          onError={() => setHasImageError(true)}
          draggable={false}
        />
      </div>
    );
  }

  const CustomIconComp =
    account?.custom_icon && CUSTOM_ICON_MAP[account.custom_icon]
      ? CUSTOM_ICON_MAP[account.custom_icon]
      : null;

  const isHex = effectiveBrandColor.startsWith('#');
  const bgStyle = isHex ? `${effectiveBrandColor}1F` : 'var(--accent-muted)';
  const borderStyle = isHex ? `${effectiveBrandColor}45` : 'var(--border)';

  const initials = getInitials(effectiveName, effectivePreset);
  const fontSize = Math.max(10, Math.round(size * (initials.length > 1 ? 0.36 : 0.42)));

  return (
    <div
      className={`inline-flex items-center justify-center shrink-0 overflow-hidden select-none ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius,
        backgroundColor: bgStyle,
        border: `1px solid ${borderStyle}`,
        color: effectiveBrandColor,
      }}
    >
      {CustomIconComp ? (
        <CustomIconComp
          style={{
            width: Math.round(size * 0.52),
            height: Math.round(size * 0.52),
            color: effectiveBrandColor,
          }}
        />
      ) : (
        <span
          className="font-bold tracking-tight leading-none"
          style={{ fontSize }}
        >
          {initials}
        </span>
      )}
    </div>
  );
};
