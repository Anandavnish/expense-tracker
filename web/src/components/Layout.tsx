// web/src/components/Layout.tsx
import React, { useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Receipt,
  PieChart,
  Handshake,
  Settings,
  User,
  Plus,
  ArrowLeft,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { useOfflineQueueStore } from '../store/offlineQueueStore';
import { useAuthStore } from '../store/authStore';
import type { LayoutOutletContext } from './layoutContext';

interface LayoutProps {
  onOpenAddTransaction: (defaultAccountId?: string, defaultMode?: 'transfer') => void;
}

const SIDEBAR_COLLAPSED_KEY = '@web_sidebar_collapsed_v1';

const navItems = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transactions', label: 'Transactions', icon: Receipt },
  { to: '/budgets', label: 'Budgets', icon: PieChart },
  { to: '/borrows', label: 'Loans', icon: Handshake },
  { to: '/settings', label: 'Settings', icon: Settings },
  { to: '/profile', label: 'Profile', icon: User },
];

export const Layout: React.FC<LayoutProps> = ({ onOpenAddTransaction }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { syncStatus, triggerCloudSync, inlineError, setInlineError, lastSyncedAt } = useFinanceStore();
  const { isOnline, isFlushing, queue } = useOfflineQueueStore();
  const { user } = useAuthStore();

  // Default to collapsed slim rail ("collaps that left slide"), remembering user preference
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        /* ignore storage error */
      }
      return next;
    });
  };

  const pendingCount = queue.filter((q) => q.userId === user?.id).length;
  const isSynced =
    isOnline &&
    pendingCount === 0 &&
    !isFlushing &&
    syncStatus === 'synced';

  const isRootDashboard = location.pathname === '/';

  const handleBack = () => {
    const idx = (window.history.state && window.history.state.idx) || 0;
    if (idx > 0) {
      navigate(-1);
    } else {
      navigate('/');
    }
  };

  const userFirstName = useMemo(() => {
    const meta = user?.user_metadata;
    if (meta?.given_name && typeof meta.given_name === 'string') {
      return meta.given_name.trim();
    }
    const fullName = meta?.full_name || meta?.name;
    if (fullName && typeof fullName === 'string') {
      return fullName.trim().split(' ')[0];
    }
    if (user?.email) {
      const raw = user.email.split('@')[0];
      return raw.charAt(0).toUpperCase() + raw.slice(1);
    }
    return 'Profile';
  }, [user]);

  const userAvatarUrl = useMemo(() => {
    const meta = user?.user_metadata;
    return (meta?.avatar_url || meta?.picture || null) as string | null;
  }, [user]);

  const syncTooltip = lastSyncedAt
    ? `Last synced: ${new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — click to sync`
    : 'Click to sync';

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[var(--bg)] text-[var(--text-primary)]">
      {/* Collapsible Desktop Sidebar */}
      <aside
        className={`hidden md:flex md:flex-col border-r border-[var(--border)] bg-[var(--surface)] transition-all duration-200 shrink-0 sticky top-0 h-screen ${
          collapsed ? 'w-[72px] p-2.5 items-center' : 'w-60 p-4'
        }`}
      >
        {/* Brand + Collapse Toggle */}
        <div
          className={`flex items-center mb-5 ${
            collapsed ? 'flex-col gap-2.5 w-full' : 'justify-between px-1.5 py-2'
          }`}
        >
          <NavLink to="/" className="flex items-center gap-2.5 min-w-0">
            <img
              src={`${import.meta.env.BASE_URL}icon.svg`}
              alt="Expense Tracker"
              className="w-9 h-9 rounded-xl shrink-0 border border-[var(--border)]"
            />
            {!collapsed ? (
              <h1 className="text-sm font-bold tracking-tight truncate text-[var(--text-primary)]">
                Expense Tracker
              </h1>
            ) : null}
          </NavLink>

          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-2 rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)] transition cursor-pointer"
          >
            {collapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* Log Transaction CTA */}
        <button
          type="button"
          onClick={() => onOpenAddTransaction()}
          title="Log Transaction"
          className={`mb-5 flex items-center justify-center gap-2 rounded-xl font-semibold text-sm btn-primary shadow-sm transition hover:opacity-90 cursor-pointer ${
            collapsed ? 'w-11 h-11 p-0' : 'w-full py-2.5 px-4'
          }`}
        >
          <Plus className="w-4 h-4 shrink-0" />
          {!collapsed ? <span>Log Transaction</span> : null}
        </button>

        {/* Navigation Links */}
        <nav className="flex-1 space-y-1.5 w-full">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              title={collapsed ? label : undefined}
              className={({ isActive }) =>
                `flex items-center rounded-xl text-sm font-medium transition ${
                  collapsed ? 'justify-center w-11 h-11 mx-auto' : 'gap-3 px-3 py-2.5'
                } ${
                  isActive
                    ? 'bg-[var(--accent-muted)] text-[var(--on-accent-muted)] font-semibold border border-[var(--accent)]/25'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]'
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" />
              {!collapsed ? <span className="truncate">{label}</span> : null}
            </NavLink>
          ))}
        </nav>

        {/* User footer */}
        {!collapsed ? (
          <div className="pt-3 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)] px-2 truncate">
            {user?.email}
          </div>
        ) : null}
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 pb-20 md:pb-0">
        {/* Top Bar */}
        <header className="h-14 border-b border-[var(--border)] bg-[var(--surface)]/90 backdrop-blur px-4 md:px-6 flex items-center justify-between sticky top-0 z-30">
          <div className="flex items-center gap-2.5 min-w-0">
            {!isRootDashboard ? (
              <button
                type="button"
                onClick={handleBack}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-primary)] hover:border-[var(--accent)] transition cursor-pointer"
                aria-label="Go back"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>Back</span>
              </button>
            ) : (
              <div className="flex items-center gap-2 md:hidden">
                <img
                  src={`${import.meta.env.BASE_URL}icon.svg`}
                  alt="Expense Tracker"
                  className="w-7 h-7 rounded-lg border border-[var(--border)]"
                />
                <span className="font-bold text-sm">Expense Tracker</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            {/* Simple Green/Red Sync Status Pill */}
            <button
              type="button"
              onClick={() => triggerCloudSync()}
              title={syncTooltip}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition cursor-pointer ${
                isSynced
                  ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/12 border-rose-500/35 text-rose-600 dark:text-rose-400'
              }`}
            >
              {isFlushing || syncStatus === 'syncing' ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <span
                  className={`w-2 h-2 rounded-full ${
                    isSynced ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                />
              )}
              <span>{isSynced ? 'Synced' : 'Not Synced'}</span>
            </button>

            {/* Profile Pill (matching mobile top-right header pill) */}
            <button
              type="button"
              onClick={() => navigate('/profile')}
              className="inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] hover:border-[var(--accent)] transition cursor-pointer"
            >
              {userAvatarUrl ? (
                <img
                  src={userAvatarUrl}
                  alt={userFirstName}
                  className="w-6 h-6 rounded-full object-cover"
                />
              ) : (
                <span className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold bg-[var(--accent-muted)] text-[var(--on-accent-muted)]">
                  {userFirstName.charAt(0).toUpperCase()}
                </span>
              )}
              <span className="text-xs font-semibold text-[var(--text-primary)] max-w-[90px] truncate hidden sm:inline">
                {userFirstName}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </header>

        {inlineError ? (
          <div className="mx-4 md:mx-6 mt-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-500 dark:text-rose-400 text-xs flex items-center justify-between">
            <span>{inlineError}</span>
            <button
              type="button"
              onClick={() => setInlineError(null)}
              className="underline ml-3 cursor-pointer font-semibold"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <main className="flex-1 p-4 md:p-6 max-w-6xl w-full mx-auto">
          <Outlet context={{ onOpenAddTransaction } satisfies LayoutOutletContext} />
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 bg-[var(--surface)] border-t border-[var(--border)] flex justify-around py-2 z-30">
        {navItems.slice(0, 5).map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 text-[10px] font-medium px-2 py-1 ${
                isActive ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)]'
              }`
            }
          >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
};
