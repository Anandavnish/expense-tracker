import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import type { WidgetSnapshotPayload } from '../../src/utils/widgetSnapshot';

export type WidgetKind =
  | 'net_worth'
  | 'cash'
  | 'net_worth_card'
  | 'spend'
  | 'budget';

interface WidgetBridgeNativeModule {
  updateSnapshot: (jsonPayload: string) => Promise<boolean>;
  clearSnapshot: () => Promise<boolean>;
  isPinSupported: () => Promise<boolean>;
  requestPinWidget: (widgetKind: string) => Promise<boolean>;
}

const nativeModule =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<WidgetBridgeNativeModule>('WidgetBridge')
    : null;

export const isWidgetBridgeAvailable = (): boolean => Boolean(nativeModule);

/**
 * Persists the serialized finance snapshot natively and refreshes all active home screen widgets.
 */
export async function updateWidgetSnapshot(payload: WidgetSnapshotPayload): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.updateSnapshot(JSON.stringify(payload));
  } catch {
    return false;
  }
}

/**
 * Clears cached widget figures (e.g. on sign-out) and resets active widgets to signed-out state.
 */
export async function clearWidgetSnapshot(): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.clearSnapshot();
  } catch {
    return false;
  }
}

/**
 * Checks whether the current Android launcher (e.g., Samsung One UI) supports 1-tap widget pinning.
 */
export async function isPinWidgetSupported(): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.isPinSupported();
  } catch {
    return false;
  }
}

/**
 * Prompts the Android / One UI launcher to pin either widget to the home screen.
 */
export async function requestPinWidget(kind: WidgetKind): Promise<boolean> {
  if (!nativeModule) return false;
  try {
    return await nativeModule.requestPinWidget(kind);
  } catch {
    return false;
  }
}
