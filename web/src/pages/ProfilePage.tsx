// web/src/pages/ProfilePage.tsx
import React, { useState } from 'react';
import { LogOut, Lock } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useFinanceStore } from '../store/financeStore';
import { MobileAppCard } from '../components/MobileAppCard';

export const ProfilePage: React.FC = () => {
  const { user, setPassword, signOut } = useAuthStore();
  const { resetForSignOut } = useFinanceStore();

  const [newPassword, setNewPassword] = useState('');
  const [status, setStatus] = useState<string | null>(null);

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      setStatus('Password must be at least 6 characters.');
      return;
    }
    const res = await setPassword(newPassword);
    setStatus(res.success ? 'Password updated! You can now sign in with email & password too.' : res.error || 'Failed');
    if (res.success) setNewPassword('');
  };

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h2 className="text-xl font-bold">Profile</h2>
        <p className="text-xs text-[var(--text-secondary)]">Account details and authentication</p>
      </div>

      <div className="card-surface rounded-2xl p-5 space-y-2">
        <p className="text-xs text-[var(--text-muted)]">Signed in as</p>
        <p className="text-base font-bold">{user?.email}</p>
        <p className="text-xs text-[var(--text-muted)]">User ID: {user?.id}</p>
      </div>

      <form
        onSubmit={handleSetPassword}
        className="card-surface rounded-2xl p-5 space-y-3"
      >
        <h3 className="text-sm font-bold flex items-center gap-2">
          <Lock className="w-4 h-4 text-[var(--accent)]" /> Set / Update Password
        </h3>
        <p className="text-xs text-[var(--text-muted)]">
          If you signed up with Google, setting a password lets you also log in via email + password.
        </p>
        <div className="flex gap-2">
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password (min 6 chars)"
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-xs"
          />
          <button
            type="submit"
            className="btn-primary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
          >
            Update
          </button>
        </div>
        {status ? <p className="text-xs text-emerald-400">{status}</p> : null}
      </form>

      <MobileAppCard />

      <button
        onClick={async () => {
          resetForSignOut();
          await signOut();
        }}
        className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--expense-muted)] text-[var(--expense)] border border-[var(--expense)]/30 cursor-pointer"
      >
        <LogOut className="w-4 h-4" /> Sign Out
      </button>
    </div>
  );
};
