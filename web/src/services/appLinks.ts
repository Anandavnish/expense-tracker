// web/src/services/appLinks.ts
import { supabase } from './supabase';

export const GITHUB_REPO_OWNER = 'Anandavnish';
export const GITHUB_REPO_NAME = 'expense-tracker';
export const GITHUB_RELEASES_LATEST_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;
export const GITHUB_RELEASES_ALL_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases`;
export const MOBILE_DEEP_LINK_URL = 'expensetracker://';

const RELEASE_CACHE_KEY = '@web_latest_android_release_v1';

export interface LatestAndroidRelease {
  version: string;
  title: string;
  downloadUrl: string;
  releasePageUrl: string;
  releaseNotes: string;
  publishedAt?: string;
  source: 'github' | 'supabase' | 'fallback';
}

export const getCachedAndroidRelease = (): LatestAndroidRelease | null => {
  try {
    const raw = localStorage.getItem(RELEASE_CACHE_KEY);
    return raw ? (JSON.parse(raw) as LatestAndroidRelease) : null;
  } catch {
    return null;
  }
};

export const fetchLatestAndroidRelease = async (
  forceRefresh = false
): Promise<LatestAndroidRelease> => {
  if (!forceRefresh) {
    const cached = getCachedAndroidRelease();
    if (cached && cached.downloadUrl) {
      // Return cached immediately if fresh within 15 minutes
      if (cached.publishedAt && Date.now() - new Date(cached.publishedAt).getTime() < 15 * 60 * 1000) {
        return cached;
      }
    }
  }

  // 1. Primary: Live GitHub Releases API (auto-updates whenever a new tag/APK release is pushed)
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
        },
      }
    );
    if (res.ok) {
      const data = await res.json();
      const apkAsset = Array.isArray(data?.assets)
        ? data.assets.find((a: { name?: string }) =>
            String(a?.name || '').toLowerCase().endsWith('.apk')
          )
        : null;
      const version = String(data?.tag_name || '').replace(/^v/i, '').trim() || 'Latest';
      const release: LatestAndroidRelease = {
        version,
        title: data?.name || `Expense Tracker v${version}`,
        downloadUrl: apkAsset?.browser_download_url || data?.html_url || GITHUB_RELEASES_LATEST_URL,
        releasePageUrl: data?.html_url || GITHUB_RELEASES_LATEST_URL,
        releaseNotes: data?.body || 'Latest Android APK release.',
        publishedAt: data?.published_at || data?.created_at || new Date().toISOString(),
        source: 'github',
      };
      try {
        localStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify(release));
      } catch {
        /* ignore */
      }
      return release;
    }
  } catch {
    // fallback below
  }

  // 2. Fallback: Supabase app_versions table
  try {
    const { data, error } = await supabase
      .from('app_versions')
      .select('*')
      .order('version_code', { ascending: false })
      .limit(1);
    if (!error && data && data.length > 0) {
      const row = data[0];
      const release: LatestAndroidRelease = {
        version: row.version || 'Latest',
        title: row.title || `Expense Tracker v${row.version}`,
        downloadUrl: row.download_url || GITHUB_RELEASES_LATEST_URL,
        releasePageUrl: GITHUB_RELEASES_LATEST_URL,
        releaseNotes: row.release_notes || 'Latest Android APK release.',
        publishedAt: row.created_at,
        source: 'supabase',
      };
      try {
        localStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify(release));
      } catch {
        /* ignore */
      }
      return release;
    }
  } catch {
    // fallback below
  }

  return (
    getCachedAndroidRelease() || {
      version: 'Latest',
      title: 'Expense Tracker Android APK',
      downloadUrl: GITHUB_RELEASES_LATEST_URL,
      releasePageUrl: GITHUB_RELEASES_LATEST_URL,
      releaseNotes: 'Download the newest Android APK directly from GitHub Releases.',
      source: 'fallback',
    }
  );
};
