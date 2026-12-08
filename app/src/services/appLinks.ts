// src/services/appLinks.ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { GITHUB_REPO_OWNER, GITHUB_REPO_NAME } from './versionService';

const WEB_URL_CACHE_KEY = '@resolved_web_app_url_v1';

export const DEFAULT_WEB_APP_URL =
  process.env.EXPO_PUBLIC_WEB_APP_URL ||
  (Constants.expoConfig?.extra as { webAppUrl?: string } | undefined)?.webAppUrl ||
  `https://${GITHUB_REPO_OWNER.toLowerCase()}.github.io/${GITHUB_REPO_NAME}/`;

export const getCachedWebAppUrl = async (): Promise<string> => {
  try {
    const cached = await AsyncStorage.getItem(WEB_URL_CACHE_KEY);
    if (cached && cached.startsWith('http')) {
      return cached;
    }
  } catch {
    // ignore
  }
  return DEFAULT_WEB_APP_URL;
};

/**
 * Dynamically resolves the live web app URL from the GitHub repository's `homepage`
 * metadata (falls back to cached value or DEFAULT_WEB_APP_URL), so future domain updates
 * reflect automatically without needing an APK rebuild.
 */
export const resolveWebAppUrl = async (): Promise<string> => {
  if (process.env.EXPO_PUBLIC_WEB_APP_URL) {
    return process.env.EXPO_PUBLIC_WEB_APP_URL;
  }

  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`,
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          'Cache-Control': 'no-cache',
        },
      }
    );
    if (res.ok) {
      const data = await res.json();
      const homepage = typeof data?.homepage === 'string' ? data.homepage.trim() : '';
      if (homepage && /^https?:\/\//i.test(homepage)) {
        await AsyncStorage.setItem(WEB_URL_CACHE_KEY, homepage).catch(() => {});
        return homepage;
      }
    }
  } catch {
    // offline / rate-limited fallback
  }

  return getCachedWebAppUrl();
};
