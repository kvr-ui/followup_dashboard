import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { toast } from '../../toast';
import { responseCache } from '../../responseCache';
import { createMetaSync } from '../../metaSync';
import { formatDateTime } from '../../format';
import Icon from './Icon';

const sync = createMetaSync({ api, toast, clearCache: responseCache.clear });

// In the top bar, so it is on every page. Admins only, like the ad figures.
export default function SyncButton() {
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(null);
  const gone = useRef(false);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  useEffect(() => {
    api('/api/ads/sync/now').then(
      (s) => setAt((shown) => shown || s.lastSyncedAt),
      () => {} // only the "last synced" hint is lost
    );
  }, []);

  async function run() {
    setBusy(true);
    const syncedAt = await sync(() => gone.current);
    if (syncedAt) setAt(syncedAt);
    setBusy(false);
  }

  return (
    <button
      className={busy ? 'sync-btn is-busy' : 'sync-btn'}
      onClick={run}
      disabled={busy}
      aria-label="Sync with Meta"
      title={at ? `Last synced with Meta: ${formatDateTime(at)}` : 'Get the current figures from Meta'}
    >
      <Icon name="refresh" size={14} />
      <span>{busy ? 'Syncing…' : 'Sync'}</span>
    </button>
  );
}
