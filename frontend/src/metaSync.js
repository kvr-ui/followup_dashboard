// The Sync button: ask the server to read Meta now, hold a "Syncing" toast until it
// has, then bring the figures on screen up to date.
//
// No React in here, so it can be tested with plain node.

const POLL_MS = 1500;
const GIVE_UP_MS = 6 * 60 * 1000; // a full sync, which Sync may be joining, takes 3-4 minutes
const MAX_MISSES = 4; // polls in a row that may fail before giving up

// Views that can bring themselves up to date, while they are on screen.
const views = new Set();

/** `reload` fetches a view's figures again, filters kept. Returns the way to undo this. */
export function onSync(reload) {
  views.add(reload);
  return () => views.delete(reload);
}

export function reloadViews() {
  return Promise.allSettled([...views].map((reload) => reload()));
}

export function createMetaSync({
  api,
  toast,
  clearCache,
  reload = reloadViews,
  pollMs = POLL_MS,
  giveUpMs = GIVE_UP_MS,
}) {
  const wait = () => new Promise((resolve) => setTimeout(resolve, pollMs));

  async function finished(gone) {
    const until = Date.now() + giveUpMs;
    let misses = 0;
    while (Date.now() < until && !gone()) {
      try {
        const status = await api('/api/ads/sync/now');
        if (!status.running) return status;
        misses = 0;
      } catch (err) {
        misses += 1;
        if (misses >= MAX_MISSES || err.status === 403) throw err;
      }
      await wait();
    }
    if (gone()) return null;
    throw new Error('It is taking longer than usual. Try again in a few minutes.');
  }

  /**
   * Resolves to the time of the figures now on screen, or null if the sync failed.
   * `gone` says the button has left the screen (a logout): stop asking, say nothing.
   */
  return async function sync(gone = () => false) {
    const id = toast.loading('Syncing with Meta…');
    try {
      await api('/api/ads/sync/now', { method: 'POST' });
      const status = await finished(gone);
      if (!status || gone()) return null;
      if (status.error) throw new Error(status.error);
      clearCache(); // answers stored while the sync was running are already old
      await reload();
      if (status.skipped && status.skipped.length) {
        toast.info(`Synced with Meta, except ${status.skipped.join(' and ')}`);
      } else {
        toast.success('Synced with Meta');
      }
      return status.lastSyncedAt;
    } catch (err) {
      if (!gone()) toast.error(`Could not sync with Meta: ${err.message}`);
      return null;
    } finally {
      toast.dismiss(id);
    }
  };
}
