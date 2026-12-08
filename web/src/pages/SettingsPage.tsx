// web/src/pages/SettingsPage.tsx
import React, { useState } from 'react';
import { Trash2, Key, RefreshCw } from 'lucide-react';
import { useSettingsStore, WEB_THEME_STYLES, ThemeMode } from '../store/settingsStore';
import { useAuthStore } from '../store/authStore';
import { useMerchantRulesStore } from '../store/merchantRulesStore';
import { useFinanceStore } from '../store/financeStore';
import { MobileAppCard } from '../components/MobileAppCard';

export const SettingsPage: React.FC = () => {
  const { user } = useAuthStore();
  const {
    themeMode,
    effectiveTheme,
    themeStyle,
    showAiOverview,
    geminiApiKey,
    setThemeMode,
    setThemeStyle,
    setShowAiOverview,
    saveGeminiApiKey,
    removeGeminiApiKey,
  } = useSettingsStore();
  const { rules, deleteRule } = useMerchantRulesStore();
  const { triggerCloudSync, lastSyncedAt } = useFinanceStore();

  const [apiKeyDraft, setApiKeyDraft] = useState<string | null>(null);
  const [keyStatus, setKeyStatus] = useState<string | null>(null);
  const apiKeyInput = apiKeyDraft !== null ? apiKeyDraft : geminiApiKey || '';

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const res = await saveGeminiApiKey(user.id, apiKeyInput);
    setApiKeyDraft(null);
    setKeyStatus(res.success ? 'Saved and synced to your profile.' : res.error || 'Saved locally.');
  };

  return (
    <div className="space-y-6 max-w-3xl pb-8">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Settings</h2>
        <p className="text-xs text-[var(--text-secondary)]">
          Appearance, AI preferences, learned rules &amp; cloud sync (synced with Phone)
        </p>
      </div>

      {/* Theme */}
      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold">Theme &amp; Style</h3>
          <span className="text-[11px] text-[var(--text-muted)]">Synced across Phone &amp; Web</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['dark', 'light', 'system'] as ThemeMode[]).map((m) => (
            <button
              key={m}
              onClick={() => setThemeMode(m)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold capitalize border cursor-pointer transition ${
                themeMode === m
                  ? 'btn-primary border-transparent'
                  : 'bg-[var(--bg)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {WEB_THEME_STYLES.map((s) => {
            const dotColor = effectiveTheme === 'light' ? s.lightAccentHex : s.accentHex;
            const selected = themeStyle === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setThemeStyle(s.id)}
                className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-muted)] text-[var(--on-accent-muted)]'
                    : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--accent)]/60'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/15"
                    style={{ backgroundColor: dotColor }}
                  />
                  <span className="text-xs font-semibold">{s.name}</span>
                </div>
                <p
                  className={`text-[11px] mt-1 leading-snug ${
                    selected ? 'opacity-85' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {s.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Gemini BYOK */}
      <div className="card-surface rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Key className="w-4 h-4 text-[var(--accent)]" /> Gemini AI Key &amp; Overview (Synced with Phone)
          </h3>
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={showAiOverview}
              onChange={(e) => setShowAiOverview(e.target.checked)}
              className="rounded accent-[var(--accent)]"
            />
            Show AI Overview
          </label>
        </div>

        <form onSubmit={handleSaveKey} className="flex flex-wrap gap-2">
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => {
              setApiKeyDraft(e.target.value);
            }}
            placeholder="AIza..."
            className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            Save Key
          </button>
          {geminiApiKey && user ? (
            <button
              type="button"
              onClick={() => {
                removeGeminiApiKey(user.id);
                setApiKeyDraft(null);
                setKeyStatus('Removed API key.');
              }}
              className="px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--expense-muted)] text-[var(--expense)] border border-[var(--expense)]/30 cursor-pointer"
            >
              Remove
            </button>
          ) : null}
        </form>
        {keyStatus ? <p className="text-xs text-[var(--income)]">{keyStatus}</p> : null}
      </div>

      {/* Cloud Sync */}
      <div className="card-surface rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold">Cloud Sync</h3>
          <p className="text-xs text-[var(--text-muted)]">
            Last synced: {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Not yet'}
          </p>
        </div>
        <button
          onClick={() => triggerCloudSync()}
          className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--surface-elevated)] border border-[var(--border)] hover:border-[var(--accent)] cursor-pointer transition"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Sync Now
        </button>
      </div>

      {/* Learned Merchant Rules */}
      <div className="card-surface rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold">Learned Merchant Rules ({rules.length})</h3>
        <div className="divide-y divide-[var(--border)] max-h-64 overflow-y-auto">
          {rules.map((r) => (
            <div key={r.id || r.merchant_name} className="py-2 flex items-center justify-between text-xs">
              <div>
                <span className="font-semibold">{r.merchant_name}</span>
                <span className="text-[var(--text-muted)]"> → {r.category} ({r.transaction_type})</span>
              </div>
              {r.id && user ? (
                <button
                  onClick={() => deleteRule(user.id, r.id!)}
                  className="p-1 text-[var(--expense)] hover:bg-[var(--expense-muted)] rounded cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>
          ))}
          {rules.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] py-2">No learned rules yet.</p>
          ) : null}
        </div>
      </div>

      {/* Android Mobile App Link & Dynamic APK Download */}
      <MobileAppCard />
    </div>
  );
};
