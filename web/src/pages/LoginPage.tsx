// web/src/pages/LoginPage.tsx
import React, { useEffect, useState } from 'react';
import { Smartphone, Download, ExternalLink } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import {
  fetchLatestAndroidRelease,
  getCachedAndroidRelease,
  GITHUB_RELEASES_LATEST_URL,
  MOBILE_DEEP_LINK_URL,
  type LatestAndroidRelease,
} from '../services/appLinks';

export const LoginPage: React.FC = () => {
  const { signIn, signUp, signInWithGoogle, isLoading, error, clearError } = useAuthStore();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [androidRelease, setAndroidRelease] = useState<LatestAndroidRelease | null>(() =>
    getCachedAndroidRelease()
  );

  useEffect(() => {
    fetchLatestAndroidRelease(false).then(setAndroidRelease).catch(() => {});
  }, []);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearError();
    setInfoMessage(null);
    if (!email.trim() || !password) return;
    if (mode === 'login') {
      await signIn(email, password);
    } else {
      const { error: signUpErr } = await signUp(email, password);
      if (!signUpErr) {
        setInfoMessage('Account created! If email confirmation is enabled, check your inbox.');
      }
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] p-4">
      <div className="w-full max-w-md bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 md:p-8 shadow-2xl">
        <div className="mb-6">
          <span className="btn-soft-accent inline-block px-2.5 py-1 rounded-full text-[10px] font-bold tracking-widest uppercase mb-3">
            Finance Architecture
          </span>
          <h1 className="text-2xl font-bold">Welcome back</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            Sign in with the same Google or email credentials used on your phone.
          </p>
        </div>

        {error ? (
          <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs">
            {error}
          </div>
        ) : null}

        {infoMessage ? (
          <div className="mb-4 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs">
            {infoMessage}
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => {
            clearError();
            signInWithGoogle();
          }}
          disabled={isLoading}
          className="w-full py-3 px-4 rounded-xl bg-white text-zinc-900 border border-[var(--border)] font-semibold text-sm flex items-center justify-center gap-2.5 hover:bg-zinc-100 transition disabled:opacity-50 cursor-pointer"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.37 24 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.37 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
            />
          </svg>
          Continue with Google
        </button>

        <div className="my-5 flex items-center gap-3 text-xs text-[var(--text-muted)]">
          <div className="flex-1 h-px bg-[var(--border)]" />
          <span>or with email</span>
          <div className="flex-1 h-px bg-[var(--border)]" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <button
            type="submit"
            disabled={isLoading}
            className="btn-primary w-full py-3 rounded-xl font-semibold text-sm disabled:opacity-50 cursor-pointer"
          >
            {isLoading ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>
        </form>

        <div className="mt-5 text-center text-xs text-[var(--text-secondary)]">
          {mode === 'login' ? (
            <>
              Don&apos;t have an account?{' '}
              <button
                type="button"
                onClick={() => {
                  clearError();
                  setMode('signup');
                }}
                className="text-[var(--accent)] font-semibold hover:underline cursor-pointer"
              >
                Sign Up
              </button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => {
                  clearError();
                  setMode('login');
                }}
                className="text-[var(--accent)] font-semibold hover:underline cursor-pointer"
              >
                Sign In
              </button>
            </>
          )}
        </div>

        <div className="mt-6 pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
            <Smartphone className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              Android App{' '}
              {androidRelease?.version && androidRelease.version !== 'Latest'
                ? `(v${androidRelease.version})`
                : ''}
            </span>
          </span>
          <div className="flex items-center gap-3">
            <a
              href={androidRelease?.downloadUrl || GITHUB_RELEASES_LATEST_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
            >
              <Download className="w-3.5 h-3.5" />
              Download APK
            </a>
            <a
              href={MOBILE_DEEP_LINK_URL}
              className="inline-flex items-center gap-1 font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open App
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
