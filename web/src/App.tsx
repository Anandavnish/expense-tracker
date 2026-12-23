// web/src/App.tsx
import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import { useSettingsStore } from './store/settingsStore';
import { useFinanceStore } from './store/financeStore';
import { useOfflineQueueStore } from './store/offlineQueueStore';
import { Layout } from './components/Layout';
import { AddTransactionModal } from './components/AddTransactionModal';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { AccountDetailPage } from './pages/AccountDetailPage';
import { BudgetsPage } from './pages/BudgetsPage';
import { BorrowsPage } from './pages/BorrowsPage';
import { SettingsPage } from './pages/SettingsPage';
import { ProfilePage } from './pages/ProfilePage';

export function App() {
  const { user, isLoading, initializeAuth } = useAuthStore();
  const { loadSettings } = useSettingsStore();
  const { loadCachedData, subscribeRealtime, unsubscribeRealtime, triggerCloudSync } =
    useFinanceStore();
  const { setOnline } = useOfflineQueueStore();
  const [addTxOpen, setAddTxOpen] = useState(false);
  const [addTxDefaultAccountId, setAddTxDefaultAccountId] = useState<string | undefined>(undefined);
  const [addTxDefaultMode, setAddTxDefaultMode] = useState<'transfer' | undefined>(undefined);

  const openAddTransaction = (defaultAccountId?: string, defaultMode?: 'transfer') => {
    setAddTxDefaultAccountId(defaultAccountId);
    setAddTxDefaultMode(defaultMode);
    setAddTxOpen(true);
  };

  useEffect(() => {
    initializeAuth();
    loadSettings();
  }, [initializeAuth, loadSettings]);

  // Network online/offline listeners for automatic queue flush
  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      const uid = useAuthStore.getState().user?.id;
      if (uid) {
        triggerCloudSync().catch(() => {});
        subscribeRealtime(uid);
      }
    };
    const handleOffline = () => {
      setOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    setOnline(navigator.onLine);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [setOnline, triggerCloudSync, subscribeRealtime]);

  // Load cached data, flush pending offline queue, fetch latest, and subscribe to Realtime
  useEffect(() => {
    if (user?.id) {
      loadCachedData(user.id);
      triggerCloudSync().catch(() => {});
      subscribeRealtime(user.id);
    } else {
      unsubscribeRealtime();
    }
    return () => {
      unsubscribeRealtime();
    };
  }, [user?.id, loadCachedData, triggerCloudSync, subscribeRealtime, unsubscribeRealtime]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--text-secondary)] text-sm">
        Loading Expense Tracker...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <Routes>
        <Route element={<Layout onOpenAddTransaction={openAddTransaction} />}>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/transactions" element={<TransactionsPage />} />
          <Route path="/accounts/:id" element={<AccountDetailPage />} />
          <Route path="/budgets" element={<BudgetsPage />} />
          <Route path="/borrows" element={<BorrowsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <AddTransactionModal
        isOpen={addTxOpen}
        defaultAccountId={addTxDefaultAccountId}
        defaultMode={addTxDefaultMode}
        onClose={() => {
          setAddTxOpen(false);
          setAddTxDefaultAccountId(undefined);
          setAddTxDefaultMode(undefined);
        }}
      />
    </BrowserRouter>
  );
}

export default App;
