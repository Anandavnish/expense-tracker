// web/src/store/settingsStore.ts
import { create } from 'zustand';
import { supabase } from '../services/supabase';
import {
  THEME_STYLES,
  PRECISION_OBSIDIAN_DARK,
  PRECISION_OBSIDIAN_LIGHT,
  type ThemeColors,
} from '@shared/theme/tokens';
import {
  fetchProfilePreferencesSafe,
  patchProfilePreferencesSafe,
} from '@shared/utils/supabaseSync';
import type { UserPreferences } from '@shared/types/database';
import { getErrorMessage } from '../utils/errors';

export type ThemeMode = 'dark' | 'light' | 'system';
export type ThemeStyleId = 'precision_obsidian' | 'warm_executive' | 'swiss_minimal';

export interface ThemeStyleMeta {
  id: ThemeStyleId;
  name: string;
  description: string;
  accentHex: string;
  lightAccentHex: string;
  accentMuted: string;
  lightAccentMuted: string;
}

export const WEB_THEME_STYLES: ThemeStyleMeta[] = [
  {
    id: 'precision_obsidian',
    name: 'Precision Obsidian',
    description: 'Indigo brand • Crisp warm slate & obsidian',
    accentHex: THEME_STYLES.precision_obsidian.darkBrandHex,
    lightAccentHex: THEME_STYLES.precision_obsidian.lightBrandHex,
    accentMuted: THEME_STYLES.precision_obsidian.dark.primaryContainer,
    lightAccentMuted: THEME_STYLES.precision_obsidian.light.primaryContainer,
  },
  {
    id: 'warm_executive',
    name: 'Warm Executive',
    description: 'Copper brand • Warm parchment & umber',
    accentHex: THEME_STYLES.warm_executive.darkBrandHex,
    lightAccentHex: THEME_STYLES.warm_executive.lightBrandHex,
    accentMuted: THEME_STYLES.warm_executive.dark.primaryContainer,
    lightAccentMuted: THEME_STYLES.warm_executive.light.primaryContainer,
  },
  {
    id: 'swiss_minimal',
    name: 'Swiss Minimal',
    description: 'Monochrome ink • Financial colors only',
    accentHex: THEME_STYLES.swiss_minimal.darkBrandHex,
    lightAccentHex: THEME_STYLES.swiss_minimal.lightBrandHex,
    accentMuted: THEME_STYLES.swiss_minimal.dark.primaryContainer,
    lightAccentMuted: THEME_STYLES.swiss_minimal.light.primaryContainer,
  },
];

const THEME_MODE_KEY = '@web_finance_theme_mode';
const THEME_STYLE_KEY = '@web_finance_theme_style';
const SHOW_AI_KEY = '@web_finance_show_ai_overview';
const getGeminiKey = (userId?: string | null) =>
  userId ? `@gemini_byok_api_key_${userId}` : '@gemini_byok_api_key_anon';

const resolveEffectiveTheme = (mode: ThemeMode): 'dark' | 'light' => {
  if (mode === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return mode;
};

export const resolveWebThemeColors = (
  styleId: ThemeStyleId,
  effective: 'dark' | 'light'
): ThemeColors => {
  const cfg = THEME_STYLES[styleId];
  if (cfg) {
    return effective === 'dark' ? cfg.dark : cfg.light;
  }
  return effective === 'dark' ? PRECISION_OBSIDIAN_DARK : PRECISION_OBSIDIAN_LIGHT;
};

const applyDomTheme = (effective: 'dark' | 'light', styleId: ThemeStyleId): ThemeColors => {
  const root = document.documentElement;
  root.classList.remove('dark', 'light');
  root.classList.add(effective);

  const colors = resolveWebThemeColors(styleId, effective);

  root.style.setProperty('--bg', colors.background);
  root.style.setProperty('--surface', colors.surface);
  root.style.setProperty('--surface-elevated', colors.surfaceVariant);
  root.style.setProperty('--surface-card', colors.surfaceElevated);
  root.style.setProperty('--border', colors.outline);
  root.style.setProperty('--border-subtle', colors.outlineVariant);

  root.style.setProperty('--text-primary', colors.textPrimary);
  root.style.setProperty('--text-secondary', colors.textSecondary);
  root.style.setProperty('--text-muted', colors.textMuted);

  root.style.setProperty('--accent', colors.primary);
  root.style.setProperty('--on-accent', colors.onPrimary);
  root.style.setProperty('--accent-muted', colors.primaryContainer);
  root.style.setProperty('--on-accent-muted', colors.onPrimaryContainer);

  root.style.setProperty('--income', colors.income);
  root.style.setProperty('--income-muted', colors.incomeMuted);
  root.style.setProperty('--expense', colors.expense);
  root.style.setProperty('--expense-muted', colors.expenseMuted);
  root.style.setProperty('--lent', colors.lent);
  root.style.setProperty('--lent-muted', colors.lentMuted);
  root.style.setProperty('--borrowed', colors.borrowed);
  root.style.setProperty('--borrowed-muted', colors.borrowedMuted);
  root.style.setProperty('--logo-tile-bg', colors.logoTileBackground || '#FFFFFF');

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', colors.background);
  }

  return colors;
};

interface SettingsState {
  themeMode: ThemeMode;
  effectiveTheme: 'dark' | 'light';
  themeStyle: ThemeStyleId;
  colors: ThemeColors;
  showAiOverview: boolean;
  geminiApiKey: string | null;
  hasGeminiApiKey: boolean;

  loadSettings: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  setThemeStyle: (style: ThemeStyleId) => void;
  setShowAiOverview: (show: boolean) => void;
  applySyncedPreferences: (prefs?: UserPreferences | null) => void;
  fetchGeminiApiKey: (userId: string) => Promise<void>;
  saveGeminiApiKey: (userId: string, apiKey: string) => Promise<{ success: boolean; error?: string }>;
  removeGeminiApiKey: (userId: string) => Promise<void>;
  resetForSignOut: () => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  themeMode: 'dark',
  effectiveTheme: 'dark',
  themeStyle: 'precision_obsidian',
  colors: PRECISION_OBSIDIAN_DARK,
  showAiOverview: true,
  geminiApiKey: null,
  hasGeminiApiKey: false,

  loadSettings: () => {
    const rawMode = localStorage.getItem(THEME_MODE_KEY) as ThemeMode | null;
    const mode: ThemeMode = rawMode && ['dark', 'light', 'system'].includes(rawMode) ? rawMode : 'dark';
    const rawStyle = localStorage.getItem(THEME_STYLE_KEY) as ThemeStyleId | null;
    const style: ThemeStyleId =
      rawStyle && ['precision_obsidian', 'warm_executive', 'swiss_minimal'].includes(rawStyle)
        ? rawStyle
        : 'precision_obsidian';
    const showAiRaw = localStorage.getItem(SHOW_AI_KEY);
    const showAiOverview = showAiRaw === null ? true : showAiRaw === 'true';
    const effectiveTheme = resolveEffectiveTheme(mode);
    const colors = applyDomTheme(effectiveTheme, style);
    set({ themeMode: mode, themeStyle: style, effectiveTheme, colors, showAiOverview });
  },

  setThemeMode: (mode) => {
    localStorage.setItem(THEME_MODE_KEY, mode);
    const effectiveTheme = resolveEffectiveTheme(mode);
    const colors = applyDomTheme(effectiveTheme, get().themeStyle);
    set({ themeMode: mode, effectiveTheme, colors });
    supabase.auth.getUser().then(({ data }) => {
      if (data.user?.id) {
        patchProfilePreferencesSafe(supabase, data.user.id, { theme_mode: mode }).catch(() => {});
      }
    }).catch(() => {});
  },

  setThemeStyle: (style) => {
    localStorage.setItem(THEME_STYLE_KEY, style);
    const colors = applyDomTheme(get().effectiveTheme, style);
    set({ themeStyle: style, colors });
    supabase.auth.getUser().then(({ data }) => {
      if (data.user?.id) {
        patchProfilePreferencesSafe(supabase, data.user.id, { theme_style: style }).catch(() => {});
      }
    }).catch(() => {});
  },

  setShowAiOverview: (show) => {
    localStorage.setItem(SHOW_AI_KEY, String(show));
    set({ showAiOverview: show });
    supabase.auth.getUser().then(({ data }) => {
      if (data.user?.id) {
        patchProfilePreferencesSafe(supabase, data.user.id, { show_ai_overview: show }).catch(() => {});
      }
    }).catch(() => {});
  },

  applySyncedPreferences: (prefs) => {
    if (!prefs || typeof prefs !== 'object') return;
    let nextMode = get().themeMode;
    let nextStyle = get().themeStyle;
    let changedTheme = false;

    if (prefs.theme_mode && ['dark', 'light', 'system'].includes(prefs.theme_mode) && prefs.theme_mode !== nextMode) {
      nextMode = prefs.theme_mode;
      localStorage.setItem(THEME_MODE_KEY, nextMode);
      changedTheme = true;
    }

    if (
      prefs.theme_style &&
      ['precision_obsidian', 'warm_executive', 'swiss_minimal'].includes(prefs.theme_style) &&
      prefs.theme_style !== nextStyle
    ) {
      nextStyle = prefs.theme_style as ThemeStyleId;
      localStorage.setItem(THEME_STYLE_KEY, nextStyle);
      changedTheme = true;
    }

    if (changedTheme) {
      const effectiveTheme = resolveEffectiveTheme(nextMode);
      const colors = applyDomTheme(effectiveTheme, nextStyle);
      set({ themeMode: nextMode, themeStyle: nextStyle, effectiveTheme, colors });
    }

    if (typeof prefs.show_ai_overview === 'boolean' && prefs.show_ai_overview !== get().showAiOverview) {
      localStorage.setItem(SHOW_AI_KEY, String(prefs.show_ai_overview));
      set({ showAiOverview: prefs.show_ai_overview });
    }
  },

  fetchGeminiApiKey: async (userId: string) => {
    const local = localStorage.getItem(getGeminiKey(userId));
    if (local) {
      set({ geminiApiKey: local, hasGeminiApiKey: true });
    }
    try {
      const [{ data }, prefs] = await Promise.all([
        supabase.from('profiles').select('gemini_api_key').eq('id', userId).maybeSingle(),
        fetchProfilePreferencesSafe(supabase, userId),
      ]);
      if (data?.gemini_api_key) {
        localStorage.setItem(getGeminiKey(userId), data.gemini_api_key);
        set({ geminiApiKey: data.gemini_api_key, hasGeminiApiKey: true });
      } else if (data && data.gemini_api_key === null) {
        localStorage.removeItem(getGeminiKey(userId));
        set({ geminiApiKey: null, hasGeminiApiKey: false });
      }
      if (prefs) {
        get().applySyncedPreferences(prefs);
      }
    } catch {
      // keep local cache if offline
    }
  },

  saveGeminiApiKey: async (userId: string, apiKey: string) => {
    const clean = apiKey.trim();
    localStorage.setItem(getGeminiKey(userId), clean);
    set({ geminiApiKey: clean, hasGeminiApiKey: Boolean(clean) });
    try {
      const { error } = await supabase
        .from('profiles')
        .upsert({ id: userId, gemini_api_key: clean, updated_at: new Date().toISOString() });
      if (error) return { success: false, error: error.message };
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Saved locally (offline)') };
    }
  },

  removeGeminiApiKey: async (userId: string) => {
    localStorage.removeItem(getGeminiKey(userId));
    set({ geminiApiKey: null, hasGeminiApiKey: false });
    try {
      await supabase
        .from('profiles')
        .update({ gemini_api_key: null, updated_at: new Date().toISOString() })
        .eq('id', userId);
    } catch {
      // ignore
    }
  },

  resetForSignOut: () => {
    set({ geminiApiKey: null, hasGeminiApiKey: false });
  },
}));
