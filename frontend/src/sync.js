// The Sync buttons: ask the server to read Meta or Bigin now, hold a "Syncing" toast until it
// has, then bring the figures on screen up to date.
//
// No React in here, so it can be tested with plain node.

const POLL_MS = 1500;
const GIVE_UP_MS = 6 * 60 * 1000; // a full Meta sync, which Sync may be joining, takes 3-4 minutes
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

/**
 * `name` is the source as people know it, `path` its endpoint: POST starts, GET reports.
 * A full sync starts at `startPath` and has its own words.
 */
export function createSync({
  name,
  path,
  startPath = path,
  busyText = `Syncing with ${name}…`,
  doneText = `Synced with ${name}`,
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
        const status = await api(path);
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
   * `gone` says the person has logged out: stop asking, say nothing.
   */
  return async function sync(gone = () => false) {
    const id = toast.loading(busyText);
    try {
      const { state } = await api(startPath, { method: 'POST' });
      const status = await finished(gone);
      if (!status || gone()) return null;
      if (status.error) throw new Error(status.error);
      clearCache(); // answers stored while the sync was running are already old
      await reload();
      if (status.skipped && status.skipped.length) {
        toast.info(`${doneText}, except ${status.skipped.join(' and ')}`);
      } else if (state === 'fresh') {
        toast.success(`Already up to date with ${name}: synced less than a minute ago`);
      } else {
        toast.success(doneText);
      }
      return status.lastSyncedAt;
    } catch (err) {
      if (!gone()) toast.error(`Could not sync with ${name}: ${err.message}`);
      return null;
    } finally {
      toast.dismiss(id);
    }
  };
}
