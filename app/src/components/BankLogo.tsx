// app/src/components/BankLogo.tsx
import React, { useState } from 'react';
import {
  View,
  Text,
  Image,
  StyleSheet,
  StyleProp,
  ViewStyle,
  ImageStyle,
} from 'react-native';
import { useSettingsStore } from '../store/settingsStore';
import { getBankLogo } from '../constants/logoRegistry';
import {
  getInitials,
  inferPresetFromText,
  resolveAccountPreset,
  resolveAccountBrandColor,
} from '../constants/bankPresets';
import { Account } from '../types/database';

export {
  getInitials,
  inferPresetFromText,
  resolveAccountPreset,
  resolveAccountBrandColor,
};

export interface BankLogoProps {
  /** Size (width & height) in density points. Defaults to 36 */
  size?: number;
  /** Bank or Card preset identifier, e.g. 'SBI', 'HDFC', 'OneCard', 'Custom' */
  presetId?: string | null;
  /** Account or institution display name for initials fallback */
  name?: string | null;
  /** Explicit brand/custom color to tint the initials avatar fallback */
  brandColor?: string | null;
  /** Optional account entity: automatically extracts presetId, brandColor, and name */
  account?: Account | null;
  /** Optional outer container style override */
  style?: StyleProp<ViewStyle>;
  /** Optional inner Image style override */
  imageStyle?: StyleProp<ImageStyle>;
}

export const BankLogo: React.FC<BankLogoProps> = ({
  size = 36,
  presetId,
  name,
  brandColor,
  account,
  style,
  imageStyle,
}) => {
  const { colors } = useSettingsStore();
  const [hasImageError, setHasImageError] = useState(false);

  const effectivePreset =
    presetId ??
    resolveAccountPreset(account) ??
    inferPresetFromText(account?.name) ??
    inferPresetFromText(name);
  const effectiveName = name ?? account?.name;
  const effectiveBrandColor =
    brandColor ??
    resolveAccountBrandColor(account, effectivePreset, colors.primary);

  const logoSource = effectivePreset ? getBankLogo(effectivePreset) : null;
  const borderRadius = Math.max(4, Math.round(size * 0.28));

  if (logoSource && !hasImageError) {
    // Proportional padding: 4-6px for standard sizes (32-48), scaling down for tiny badges
    const padding = Math.max(2, Math.min(6, Math.round(size * 0.12)));

    return (
      <View
        style={[
          styles.container,
          {
            width: size,
            height: size,
            borderRadius,
            backgroundColor: colors.logoTileBackground || '#FFFFFF',
            padding,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.borderSubtle || '#E2E2E8',
          },
          style,
        ]}
      >
        <Image
          source={logoSource}
          style={[
            styles.logoImage,
            {
              width: '100%',
              height: '100%',
            },
            imageStyle,
          ]}
          resizeMode="contain"
          onError={() => setHasImageError(true)}
        />
      </View>
    );
  }

  // Fallback: Initials Avatar tinted with the brand/custom color
  const initials = getInitials(effectiveName, effectivePreset);
  const fontSize = Math.max(9, Math.round(size * (initials.length > 1 ? 0.36 : 0.42)));

  return (
    <View
      style={[
        styles.container,
        {
          width: size,
          height: size,
          borderRadius,
          backgroundColor: `${effectiveBrandColor}1E`,
          borderColor: `${effectiveBrandColor}45`,
          borderWidth: StyleSheet.hairlineWidth,
        },
        style,
      ]}
    >
      <Text
        style={[
          styles.initialsText,
          {
            color: effectiveBrandColor,
            fontSize,
            fontWeight: '700',
            letterSpacing: -0.2,
          },
        ]}
        numberOfLines={1}
      >
        {initials}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  logoImage: {
    width: '100%',
    height: '100%',
  },
  initialsText: {
    textAlign: 'center',
    includeFontPadding: false,
  },
});
