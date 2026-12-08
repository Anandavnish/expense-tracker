// web/src/components/MobileAppCard.tsx
import React, { useEffect, useState } from 'react';
import { Smartphone, Download, ExternalLink, RefreshCw } from 'lucide-react';
import {
  fetchLatestAndroidRelease,
  getCachedAndroidRelease,
  GITHUB_RELEASES_ALL_URL,
  MOBILE_DEEP_LINK_URL,
  type LatestAndroidRelease,
} from '../services/appLinks';

export const MobileAppCard: React.FC = () => {
  const [release, setRelease] = useState<LatestAndroidRelease | null>(() => getCachedAndroidRelease());
  const [loading, setLoading] = useState(false);

  const handleRefresh = async () => {
    setLoading(true);
    try {
      const next = await fetchLatestAndroidRelease(true);
      setRelease(next);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetchLatestAndroidRelease(false)
      .then((next) => {
        if (active) setRelease(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const versionLabel = release?.version && release.version !== 'Latest' ? `v${release.version}` : 'Latest';

  return (
    <div className="card-surface rounded-2xl p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[var(--accent-muted)] text-[var(--on-accent-muted)] flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-[var(--text-primary)]">Android Mobile App</h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--accent-muted)] text-[var(--on-accent-muted)]">
                {versionLabel}
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Offline SMS &amp; receipt OCR logging — always links to the newest APK release.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          title="Check latest APK release"
          className="p-2 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)] cursor-pointer transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <a
          href={release?.downloadUrl || GITHUB_RELEASES_ALL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold hover:opacity-90 transition"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download APK ({versionLabel})</span>
        </a>

        <a
          href={MOBILE_DEEP_LINK_URL}
          className="btn-soft-accent inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold transition"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>Open in App</span>
        </a>

        <a
          href={release?.releasePageUrl || GITHUB_RELEASES_ALL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] hover:underline ml-auto"
        >
          Release Notes →
        </a>
      </div>
    </div>
  );
};
