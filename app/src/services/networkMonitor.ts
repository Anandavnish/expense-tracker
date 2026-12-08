// src/services/networkMonitor.ts
import NetInfo, { NetInfoState } from '@react-native-community/netinfo';
import { AppState, AppStateStatus, Platform } from 'react-native';
import { useOfflineQueueStore } from '../store/offlineQueueStore';

let unsubscribeNetInfo: (() => void) | null = null;
let appStateSubscription: ReturnType<typeof AppState.addEventListener> | null = null;
let wasOffline = false;

export type SyncCallbacks = {
  getUserId: () => string | null | undefined;
  onNetworkRestored: (userId: string) => Promise<void> | void;
};

const evaluateOnline = (state: NetInfoState): boolean => {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  return Boolean(state.isConnected);
};

export const startNetworkMonitor = (callbacks: SyncCallbacks) => {
  stopNetworkMonitor();

  const handleState = async (isOnlineNow: boolean) => {
    const queueStore = useOfflineQueueStore.getState();
    const prevOnline = queueStore.isOnline;
    queueStore.setOnline(isOnlineNow);

    const userId = callbacks.getUserId();
    if (isOnlineNow && (!prevOnline || wasOffline) && userId && userId !== 'guest_local_user') {
      wasOffline = false;
      await callbacks.onNetworkRestored(userId);
    } else if (!isOnlineNow) {
      wasOffline = true;
    }
  };

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const onOnline = () => handleState(true);
    const onOffline = () => handleState(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    handleState(typeof navigator !== 'undefined' ? navigator.onLine : true);
    unsubscribeNetInfo = () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  } else {
    NetInfo.fetch().then((state) => {
      const online = evaluateOnline(state);
      useOfflineQueueStore.getState().setOnline(online);
      wasOffline = !online;
    }).catch(() => {});

    unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      handleState(evaluateOnline(state));
    });
  }

  appStateSubscription = AppState.addEventListener('change', async (nextState: AppStateStatus) => {
    if (nextState === 'active') {
      try {
        const net = await NetInfo.fetch();
        const online = evaluateOnline(net);
        useOfflineQueueStore.getState().setOnline(online);
        const userId = callbacks.getUserId();
        if (online && userId && userId !== 'guest_local_user') {
          await callbacks.onNetworkRestored(userId);
        }
      } catch {
        // ignore
      }
    }
  });
};

export const stopNetworkMonitor = () => {
  if (unsubscribeNetInfo) {
    unsubscribeNetInfo();
    unsubscribeNetInfo = null;
  }
  if (appStateSubscription) {
    appStateSubscription.remove();
    appStateSubscription = null;
  }
};
