import React, { useEffect, useMemo, useCallback } from 'react';
import { View, Text, StyleSheet, Platform, AppState, Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActivityIndicator } from 'react-native-paper';
import {
  NavigationContainer,
  DarkTheme,
  DefaultTheme,
  createNavigationContainerRef,
  CommonActions,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { isRunningInExpoGo } from 'expo';
import { useShareIntent } from 'expo-share-intent';
import { useAuthStore } from '../store/authStore';
import { useFinanceStore } from '../store/financeStore';
import { useOfflineQueueStore } from '../store/offlineQueueStore';
import { startNetworkMonitor, stopNetworkMonitor } from '../services/networkMonitor';
import { useSettingsStore, getGeminiStorageKey } from '../store/settingsStore';
import { useMerchantRulesStore } from '../store/merchantRulesStore';
import { AuthStack } from './AuthStack';
import { MainTabs } from './MainTabs';
import { BorrowsScreen } from '../screens/main/BorrowsScreen';
import { AddTransactionScreen } from '../screens/main/AddTransactionScreen';
import { AccountDetailScreen } from '../screens/main/AccountDetailScreen';
import { TransactionDetailScreen } from '../screens/main/TransactionDetailScreen';
import { ProfileScreen } from '../screens/main/ProfileScreen';
import { SettingsScreen } from '../screens/main/SettingsScreen';
import { extractTextFromImage } from '../services/ocrService';
import {
  parseTransaction,
  parseTransactionWithPipeline,
} from '../services/transactionParser';
import {
  checkForAppUpdate,
  AppReleaseInfo,
  CURRENT_APP_VERSION,
} from '../services/versionService';
import { UpdatePromptModal } from '../components/UpdatePromptModal';

// Lazily and conditionally load expo-notifications only outside Expo Go.
// Expo SDK 53+ throws a fatal error in Expo Go on Android if expo-notifications is evaluated
// because remote push functionality was removed from Expo Go.
let Notifications: typeof import('expo-notifications') | null = null;
if (!isRunningInExpoGo()) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    Notifications = require('expo-notifications');
    Notifications?.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
  } catch (err) {
    console.warn('[RootNavigator] expo-notifications unavailable in this runtime:', err);
  }
}

export const navigationRef = createNavigationContainerRef<any>();

const CONSUMED_SHARE_INTENT_KEY = '@consumed_share_intent_sig_v2';
const INTENT_DEDUPE_COOLDOWN_MS = 5000; // 5-second debounce against double events, NOT 24 hours!

const isShareIntentConsumed = async (sig: string): Promise<boolean> => {
  try {
    const raw = await AsyncStorage.getItem(CONSUMED_SHARE_INTENT_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed.sig === sig && Date.now() - (parsed.timestamp || 0) < INTENT_DEDUPE_COOLDOWN_MS) {
      return true;
    }
  } catch {}
  return false;
};

const markShareIntentConsumed = async (sig: string) => {
  try {
    await AsyncStorage.setItem(
      CONSUMED_SHARE_INTENT_KEY,
      JSON.stringify({ sig, timestamp: Date.now() })
    );
  } catch {}
};

const AppStack = createNativeStackNavigator();

export const RootNavigator = () => {
  const { session, user, isGuest, isLoading, initializeAuth } = useAuthStore();
  const { loadSettings, accent, effectiveTheme, colors, hasGeminiApiKey } = useSettingsStore();
  const {
    loadCachedData,
    fetchInitialData,
    fetchLoans,
    subscribeRealtime,
    unsubscribeRealtime,
    triggerCloudSync,
  } = useFinanceStore();
  const { isOnline, isFlushing, queue } = useOfflineQueueStore();

  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({
    disabled: Platform.OS === 'web',
    resetOnBackground: false,
  });

  // App Release / APK Update State
  const [availableUpdate, setAvailableUpdate] = React.useState<AppReleaseInfo | null>(null);
  const [isUpdateMandatory, setIsUpdateMandatory] = React.useState(false);
  const [showUpdateModal, setShowUpdateModal] = React.useState(false);

  // Queue navigation if NavigationContainer is not yet mounted/ready
  const pendingNavRef = React.useRef<{ screen: string; params: any } | null>(null);
  const lastHandledIntentSignatureRef = React.useRef<string | null>(null);

  const navigateOrQueue = useCallback((screen: string, params: any) => {
    const doNavigate = () => {
      try {
        if (navigationRef.isReady()) {
          (navigationRef as any).navigate(screen, params);
          return true;
        }
      } catch (e) {
        console.warn('[navigateOrQueue] Navigation dispatch error:', e);
      }
      return false;
    };

    const expectedLeafRoute = params?.screen || screen;
    if (navigationRef.isReady()) {
      pendingNavRef.current = null;
      doNavigate();
      setTimeout(() => {
        if (navigationRef.isReady() && navigationRef.getCurrentRoute()?.name !== expectedLeafRoute) {
          doNavigate();
        }
      }, 100);
      setTimeout(() => {
        if (navigationRef.isReady() && navigationRef.getCurrentRoute()?.name !== expectedLeafRoute) {
          doNavigate();
        }
      }, 300);
    } else {
      pendingNavRef.current = { screen, params };
    }
  }, []);

  // Surface shared transactions: persists draft to AsyncStorage, always navigates/queues,
  // and posts an OS notification as fallback if backgrounded
  const surfaceSharedTransaction = useCallback(
    async (navParams: any, summaryTitle: string, summaryBody: string) => {
      // 1. ALWAYS persist the shared payload to AsyncStorage so it survives app standby or kill
      try {
        await AsyncStorage.setItem(
          '@pending_shared_transaction_draft_v1',
          JSON.stringify({
            navParams,
            summaryTitle,
            summaryBody,
            timestamp: Date.now(),
          })
        );
      } catch (e) {
        console.warn('[RootNavigator] Failed to cache shared draft:', e);
      }

      // 2. Dispatch navigation (only queues into pendingNavRef if container isn't ready)
      navigateOrQueue('AddTransaction', navParams);

      // 3. If currently backgrounded, also trigger OS notification so user can tap it from notifications tray
      const isBackgrounded = AppState.currentState !== 'active';
      if (isBackgrounded && Notifications) {
        try {
          await Notifications.scheduleNotificationAsync({
            content: {
              title: summaryTitle,
              body: summaryBody,
              data: {
                screen: 'AddTransaction',
                params: navParams,
              },
            },
            trigger: null,
          });
        } catch (e) {
          console.warn('[RootNavigator] Failed to schedule notification:', e);
        }
      }
    },
    [navigateOrQueue]
  );

  // Listen for app coming to foreground to immediately fulfill queued navigation
  useEffect(() => {
    const handleAppStateChange = (nextAppState: string) => {
      if (nextAppState === 'active') {
        if (pendingNavRef.current) {
          const { screen, params } = pendingNavRef.current;
          pendingNavRef.current = null;
          navigateOrQueue(screen, params);
        }
      }
    };

    const sub = AppState.addEventListener('change', handleAppStateChange);
    return () => {
      sub.remove();
    };
  }, [navigateOrQueue]);

  // Listen for user taps on the transaction notification to route cleanly from background
  useEffect(() => {
    if (!Notifications) return;
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response?.notification?.request?.content?.data;
      if (data?.screen === 'AddTransaction') {
        navigateOrQueue('AddTransaction', data.params);
      }
    });

    return () => {
      sub.remove();
    };
  }, [navigateOrQueue]);

  // Handle Android home screen widget deep links (`expensetracker://widget/*`)
  const handleWidgetDeepLink = useCallback(
    (rawUrl?: string | null) => {
      if (!rawUrl || !rawUrl.startsWith('expensetracker://widget')) return;
      let routeTarget: { screen: string; params: any } = {
        screen: 'MainTabs',
        params: { screen: 'Dashboard' },
      };

      const withoutScheme = rawUrl.replace(/^expensetracker:\/\/widget\/?/i, '');
      const [pathPart, queryPart] = withoutScheme.split('?');
      const path = (pathPart || '').toLowerCase();

      if (path === 'add') {
        routeTarget = {
          screen: 'AddTransaction',
          params: {
            prefillSource: 'manual',
            dispatchTimestamp: Date.now(),
          },
        };
      } else if (path === 'transactions') {
        routeTarget = {
          screen: 'MainTabs',
          params: { screen: 'Transactions' },
        };
      } else if (path === 'budgets') {
        routeTarget = {
          screen: 'MainTabs',
          params: { screen: 'Budgets' },
        };
      } else if (path === 'borrows') {
        routeTarget = {
          screen: 'Borrows',
          params: undefined,
        };
      } else if (path === 'card') {
        const queryParams = new URLSearchParams(queryPart || '');
        const queryCardId = queryParams.get('accountId');
        const accountsList = useFinanceStore.getState().accounts;
        const matchedCard =
          (queryCardId ? accountsList.find((a) => a.id === queryCardId) : undefined) ||
          accountsList.find((a) => a.type === 'credit_card');
        if (matchedCard) {
          routeTarget = {
            screen: 'AccountDetail',
            params: { accountId: matchedCard.id },
          };
        }
      } else if (path === 'dashboard' || path === '') {
        const sectionMatch = (queryPart || '').match(/(?:^|&)section=([^&]+)/i);
        const section = sectionMatch ? decodeURIComponent(sectionMatch[1]).toLowerCase() : '';
        if (section === 'spending_by_category') {
          routeTarget = {
            screen: 'MainTabs',
            params: {
              screen: 'Dashboard',
              params: {
                scrollToSection: 'spending_by_category',
                scrollToken: Date.now(),
              },
            },
          };
        }
      }

      if (session && navigationRef.isReady()) {
        navigateOrQueue(routeTarget.screen, routeTarget.params);
      } else {
        pendingNavRef.current = routeTarget;
      }
    },
    [session, navigateOrQueue]
  );

  useEffect(() => {
    if (Platform.OS === 'web') return;
    Linking.getInitialURL()
      .then((initialUrl) => {
        if (initialUrl) handleWidgetDeepLink(initialUrl);
      })
      .catch(() => {});

    const urlSub = Linking.addEventListener('url', ({ url }) => {
      handleWidgetDeepLink(url);
    });

    return () => {
      urlSub.remove();
    };
  }, [handleWidgetDeepLink]);

  useEffect(() => {
    if (session && pendingNavRef.current && navigationRef.isReady()) {
      const { screen, params } = pendingNavRef.current;
      pendingNavRef.current = null;
      navigateOrQueue(screen, params);
    }
  }, [session, navigateOrQueue]);

  // Check for app releases / APK updates on launch
  useEffect(() => {
    let isMounted = true;
    const checkUpdates = async () => {
      try {
        const result = await checkForAppUpdate();
        if (isMounted && result.hasUpdate && result.release) {
          setAvailableUpdate(result.release);
          setIsUpdateMandatory(result.isMandatory);
          setShowUpdateModal(true);
        }
      } catch {
        // Graceful error handling
      }
    };
    checkUpdates();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    initializeAuth();
    loadSettings();
  }, [initializeAuth, loadSettings]);

  useEffect(() => {
    if (user) {
      loadCachedData(user.id);
      if (!isGuest) {
        startNetworkMonitor({
          getUserId: () => useAuthStore.getState().user?.id,
          onNetworkRestored: async (uid) => {
            await triggerCloudSync();
            subscribeRealtime(uid);
          },
        });
        triggerCloudSync().catch(() => {});
        subscribeRealtime(user.id);
      }
    } else {
      stopNetworkMonitor();
      unsubscribeRealtime();
    }

    return () => {
      stopNetworkMonitor();
      unsubscribeRealtime();
    };
  }, [user, isGuest, loadCachedData, fetchInitialData, fetchLoans, subscribeRealtime, unsubscribeRealtime, triggerCloudSync]);

  const processSharedImage = useCallback(
    async (uri: string) => {
      let keyAvailable = hasGeminiApiKey;
      if (!keyAvailable && user?.id) {
        try {
          const localKey = await AsyncStorage.getItem(getGeminiStorageKey(user.id));
          if (localKey && localKey.trim()) {
            keyAvailable = true;
          }
        } catch {
          // ignore
        }
      }

      // Always immediately navigate to AddTransaction showing analyzing / loading state
      navigateOrQueue('AddTransaction', {
        imageUri: uri,
        prefillSource: 'screenshot',
        isAnalyzing: true,
        scanMessage: 'Reading receipt with on-device OCR...',
      });

      try {
        const { accounts, categories } = useFinanceStore.getState();
        const { rules, recordGeminiRule } = useMerchantRulesStore.getState();

        // 1. Run on-device OCR via expo-mlkit-ocr
        const ocrRes = await extractTextFromImage(uri);

        // 2. Run shared extraction & rule classification pipeline
        const parsed = await parseTransactionWithPipeline(
          {
            rawText: ocrRes.text,
            ocrBlocks: ocrRes.blocks,
            userAccounts: accounts,
            availableCategories: categories,
            learnedRules: rules,
          },
          {
            imageUri: uri,
            enableGeminiEscalation: keyAvailable,
            onTeachRule: (m, c, t) => recordGeminiRule(m, c, t),
          }
        );

        const parsedMerchant = parsed.merchant !== 'Unknown' ? parsed.merchant : undefined;

        // Smart Note Prefill: Income -> counterparty name or UPI ID, Expense -> merchant name
        let smartNote: string | undefined;
        if (parsed.suggestedType === 'income') {
          smartNote = parsedMerchant || (parsed.upiRef ? `UPI: ${parsed.upiRef}` : undefined);
        } else {
          smartNote = parsedMerchant;
        }

        const cleanSummary = parsed.isCategoryLearned
          ? `Matched rule: ${parsed.merchant} ➔ ${parsed.suggestedCategory}`
          : parsed.amount !== null && parsed.suggestedCategory && parsed.suggestedCategory !== 'Uncategorized'
          ? `Extracted ₹${parsed.amount} • ${parsed.suggestedCategory}`
          : parsed.amount !== null && parsed.merchant !== 'Unknown'
          ? `Extracted ₹${parsed.amount} for ${parsed.merchant}`
          : parsed.amount !== null
          ? `Extracted ₹${parsed.amount}`
          : 'Receipt scanned — review details and save';

        const navParams = {
          imageUri: uri,
          prefillRawText: ocrRes.text,
          prefillAmount: parsed.amount !== null ? parsed.amount : undefined,
          prefillNote: smartNote,
          parsedMerchant,
          prefillPersonName:
            parsed.suggestedType === 'borrow_given' || parsed.suggestedType === 'borrow_taken'
              ? parsedMerchant
              : undefined,
          prefillType: parsed.suggestedType,
          prefillCategory: parsed.suggestedCategory,
          prefillDate: parsed.date || undefined,
          prefillTime: parsed.time || undefined,
          accountId: parsed.matchedAccountId,
          prefillSource: 'screenshot',
          isAnalyzing: false,
          resolutionTier: parsed.resolutionTier,
          dispatchTimestamp: Date.now(),
          scanMessage: cleanSummary,
        };

        const title = parsed.amount !== null ? `Receipt Parsed: ₹${parsed.amount}` : 'Receipt Ready';
        const body = parsedMerchant
          ? `${parsedMerchant} (${parsed.suggestedCategory}) — Tap to review and save`
          : 'Receipt scanned — Tap to review and save';

        surfaceSharedTransaction(navParams, title, body);
      } catch {
        const errorParams = {
          imageUri: uri,
          isAnalyzing: false,
          scanError: "Couldn't read that screenshot — enter it manually",
        };
        pendingNavRef.current = { screen: 'AddTransaction', params: errorParams };
        navigateOrQueue('AddTransaction', errorParams);
      }
    },
    [hasGeminiApiKey, user, navigateOrQueue, surfaceSharedTransaction]
  );

  const processSharedText = useCallback(
    async (rawText: string) => {
      const { accounts, categories } = useFinanceStore.getState();
      const { rules, recordGeminiRule } = useMerchantRulesStore.getState();

      let keyAvailable = hasGeminiApiKey;
      if (!keyAvailable && user?.id) {
        try {
          const localKey = await AsyncStorage.getItem(getGeminiStorageKey(user.id));
          if (localKey && localKey.trim()) {
            keyAvailable = true;
          }
        } catch {
          // ignore
        }
      }

      // 1. Instant deterministic parsing & exact learned rule matching first (0ms, offline)
      const parsed = parseTransaction({
        rawText,
        userAccounts: accounts,
        availableCategories: categories,
        learnedRules: rules,
      });

      const parsedMerchant = parsed.merchant !== 'Unknown' ? parsed.merchant : undefined;

      let smartNote: string | undefined;
      if (parsed.suggestedType === 'income') {
        smartNote = parsedMerchant || (parsed.upiRef ? `UPI: ${parsed.upiRef}` : undefined);
      } else {
        smartNote = parsedMerchant || (rawText.length > 80 ? rawText.substring(0, 77) + '...' : rawText);
      }

      const navParams: any = {
        prefillRawText: rawText,
        prefillAmount: parsed.amount !== null ? parsed.amount : undefined,
        prefillNote: smartNote,
        parsedMerchant,
        prefillType: parsed.suggestedType,
        prefillCategory: parsed.suggestedCategory,
        prefillDate: parsed.date || undefined,
        prefillTime: parsed.time || undefined,
        accountId: parsed.matchedAccountId,
        prefillSource: 'sms',
        resolutionTier: 'tier1_local',
        dispatchTimestamp: Date.now(),
        scanMessage: parsed.isCategoryLearned
          ? `Matched rule: ${parsed.merchant} ➔ ${parsed.suggestedCategory}`
          : parsed.amount !== null && parsed.suggestedCategory && parsed.suggestedCategory !== 'Uncategorized'
          ? `Extracted ₹${parsed.amount} • ${parsed.suggestedCategory}`
          : parsed.amount !== null && parsed.merchant !== 'Unknown'
          ? `Extracted ₹${parsed.amount} for ${parsed.merchant}`
          : parsed.amount !== null
          ? `Extracted ₹${parsed.amount}`
          : 'Message received — review details and save',
      };

      const title = parsed.amount !== null ? `Expense Detected: ₹${parsed.amount}` : 'New Transaction Shared';
      const body = parsedMerchant
        ? `${parsedMerchant} (${parsed.suggestedCategory}) — Tap to review and save`
        : 'Receipt/SMS shared — Tap to review details and save';

      surfaceSharedTransaction(navParams, title, body);

      // 2. If Gemini escalation is needed (unrecognized merchant or low confidence amount),
      // refine in background without blocking the user
      if (keyAvailable && (parsed.needsGeminiAmount || parsed.needsGeminiMerchant)) {
        parseTransactionWithPipeline(
          {
            rawText,
            userAccounts: accounts,
            availableCategories: categories,
            learnedRules: rules,
          },
          {
            enableGeminiEscalation: true,
            onTeachRule: (m, c, t) => recordGeminiRule(m, c, t),
          }
        )
          .then((refined) => {
            if (navigationRef.isReady()) {
              const refinedMerchant = refined.merchant !== 'Unknown' ? refined.merchant : undefined;
              let refinedSmartNote: string | undefined;
              if (refined.suggestedType === 'income') {
                refinedSmartNote = refinedMerchant || (refined.upiRef ? `UPI: ${refined.upiRef}` : undefined);
              } else {
                refinedSmartNote = refinedMerchant;
              }

              navigationRef.dispatch(
                CommonActions.navigate({
                  name: 'AddTransaction',
                  params: {
                    prefillRawText: rawText,
                    prefillAmount: refined.amount !== null ? refined.amount : undefined,
                    prefillNote: refinedSmartNote,
                    parsedMerchant: refinedMerchant,
                    prefillType: refined.suggestedType,
                    prefillCategory: refined.suggestedCategory,
                    prefillDate: refined.date || undefined,
                    prefillTime: refined.time || undefined,
                    accountId: refined.matchedAccountId,
                    prefillSource: 'sms',
                    resolutionTier: refined.resolutionTier,
                    dispatchTimestamp: Date.now(),
                    scanMessage: refined.isCategoryLearned
                      ? `Matched rule: ${refined.merchant} ➔ ${refined.suggestedCategory}`
                      : `Extracted: ${refined.merchant} • ${refined.suggestedCategory}`,
                  },
                })
              );
            }
          })
          .catch(() => {});
      }
    },
    [hasGeminiApiKey, user, surfaceSharedTransaction]
  );

  // Handle incoming shared screenshot / receipt or SMS text from external apps
  useEffect(() => {
    if (!hasShareIntent || isLoading) return;
    if (!session && !isGuest) return;

    let isMounted = true;

    const handleIncomingIntent = async () => {
      if (shareIntent?.files && shareIntent.files.length > 0) {
        const file = shareIntent.files[0];
        const imagePath = file.path;

        if (imagePath) {
          const sig = `file:${imagePath}_${file.size || ''}`;
          if (lastHandledIntentSignatureRef.current === sig) {
            return;
          }

          const alreadyConsumed = await isShareIntentConsumed(sig);
          if (alreadyConsumed) {
            lastHandledIntentSignatureRef.current = sig;
            return;
          }

          if (!isMounted) return;
          lastHandledIntentSignatureRef.current = sig;
          await markShareIntentConsumed(sig);
          resetShareIntent();
          processSharedImage(imagePath);
        } else {
          resetShareIntent();
        }
      } else if (shareIntent?.text && shareIntent.text.trim()) {
        const textToProcess = shareIntent.text.trim();

        const sig = `text:${textToProcess}`;
        if (lastHandledIntentSignatureRef.current === sig) {
          return;
        }

        const alreadyConsumed = await isShareIntentConsumed(sig);
        if (alreadyConsumed) {
          lastHandledIntentSignatureRef.current = sig;
          return;
        }

        if (!isMounted) return;
        lastHandledIntentSignatureRef.current = sig;
        await markShareIntentConsumed(sig);
        resetShareIntent();
        processSharedText(textToProcess);
      }
    };

    handleIncomingIntent();

    return () => {
      isMounted = false;
    };
  }, [hasShareIntent, shareIntent, session, isGuest, isLoading, resetShareIntent, processSharedImage, processSharedText]);

  const appNavTheme = useMemo(() => {
    const baseNavTheme = effectiveTheme === 'light' ? DefaultTheme : DarkTheme;
    return {
      ...baseNavTheme,
      colors: {
        ...baseNavTheme.colors,
        background: colors.background,
        card: colors.surface,
        text: colors.textPrimary,
        border: colors.border,
        primary: accent.hex,
      },
    };
  }, [effectiveTheme, colors, accent.hex]);

  if (isLoading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={accent.hex} />
      </View>
    );
  }

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={appNavTheme}
      onReady={() => {
        if (pendingNavRef.current) {
          const { screen, params } = pendingNavRef.current;
          const expectedLeaf = params?.screen || screen;
          pendingNavRef.current = null;
          const attempt = (delay: number) => {
            setTimeout(() => {
              if (navigationRef.isReady()) {
                try {
                  (navigationRef as any).navigate(screen, params);
                } catch {
                  navigationRef.dispatch(CommonActions.navigate({ name: screen, params }));
                }
                setTimeout(() => {
                  if (navigationRef.isReady() && navigationRef.getCurrentRoute()?.name !== expectedLeaf) {
                    try {
                      (navigationRef as any).navigate(screen, params);
                    } catch {
                      navigationRef.dispatch(CommonActions.navigate({ name: screen, params }));
                    }
                  }
                }, 120);
              }
            }, delay);
          };
          attempt(60);
          attempt(200);
          attempt(450);
        }
      }}
    >
      {session ? (
        <AppStack.Navigator
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.background },
            animationDuration: 220,
          }}
        >
          <AppStack.Screen name="MainTabs" component={MainTabs} />
          <AppStack.Screen
            name="Profile"
            component={ProfileScreen}
            options={{ animation: 'slide_from_right' }}
          />
          <AppStack.Screen
            name="Settings"
            component={SettingsScreen}
            options={{ animation: 'slide_from_right' }}
          />
          <AppStack.Screen
            name="Borrows"
            component={BorrowsScreen}
            options={{ animation: 'slide_from_right' }}
          />
          <AppStack.Screen
            name="AddTransaction"
            component={AddTransactionScreen}
            options={{ animation: 'slide_from_bottom' }}
          />
          <AppStack.Screen
            name="AccountDetail"
            component={AccountDetailScreen}
            options={{ animation: 'slide_from_right' }}
          />
          <AppStack.Screen
            name="TransactionDetail"
            component={TransactionDetailScreen}
            options={{ animation: 'slide_from_right' }}
          />
        </AppStack.Navigator>
      ) : (
        <AuthStack />
      )}
      <UpdatePromptModal
        visible={showUpdateModal}
        release={availableUpdate}
        currentVersion={CURRENT_APP_VERSION}
        isMandatory={isUpdateMandatory}
        onDismiss={() => setShowUpdateModal(false)}
      />
      {session && !isGuest && (!isOnline || isFlushing || queue.length > 0) ? (
        <View
          pointerEvents="none"
          style={[
            styles.syncPill,
            {
              backgroundColor: !isOnline
                ? 'rgba(245, 158, 11, 0.92)'
                : isFlushing
                ? 'rgba(99, 102, 241, 0.92)'
                : 'rgba(16, 185, 129, 0.92)',
            },
          ]}
        >
          <Text style={styles.syncPillText}>
            {!isOnline
              ? queue.length > 0
                ? `Offline • ${queue.length} pending sync`
                : 'Offline mode • Saved locally'
              : isFlushing
              ? `Syncing ${queue.length} change${queue.length === 1 ? '' : 's'}...`
              : `${queue.length} pending sync`}
          </Text>
        </View>
      ) : null}
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  syncPill: {
    position: 'absolute',
    bottom: 72,
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    zIndex: 999,
  },
  syncPillText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
});
