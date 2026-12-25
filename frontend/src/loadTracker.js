// The one "Loading…" toast shared by every view that refetches on a filter.
//
// Several loads can overlap (the Marketing page and the lead table inside it),
// so this counts them: the toast goes up once and comes down when the last ends.
// No React in here, so it can be tested with plain node.

const SHOW_AFTER_MS = 150; // a faster answer needs no toast

export function createLoadTracker(toast, { showAfter = SHOW_AFTER_MS } = {}) {
  const active = new Set();
  let timer = null;
  let toastId = null;
  let announce = false; // a re-load finished well: say so once everything is in

  function settle() {
    if (active.size) return;
    clearTimeout(timer);
    timer = null;
    if (toastId != null) toast.dismiss(toastId);
    toastId = null;
    if (announce) toast.success('Updated', { duration: 1500 });
    announce = false;
  }

  return {
    begin(key) {
      active.add(key);
      if (timer || toastId != null) return;
      timer = setTimeout(() => {
        timer = null;
        toastId = toast.loading('Loading data…');
      }, showAfter);
    },
    /** @param {{ updated?: boolean, error?: string }} result */
    end(key, { updated = false, error = '' } = {}) {
      if (!active.delete(key)) return;
      if (updated) announce = true;
      if (error) {
        announce = false;
        toast.error(`Could not load the data: ${error}`);
      }
      settle();
    },
  };
}

/**
 * Runs requests so that only the NEWEST one counts. Click "All time" then "Last
 * 7 days", and a slow All-time answer must not land on top of the 7-day one.
 *
 * After a failure the view still holds the previous filter's data, so `setFailed`
 * tells it to hide the figures. The data itself is kept: the filter dropdowns are
 * built from it, and emptying them would leave no way back.
 *
 * With a `cache` (responseCache.js), a request answered in the last few minutes is
 * shown at once and refreshed quietly behind. Asking again for what is already on
 * screen — the Refresh button — always loads visibly.
 */
export function createLatestRunner(tracker, { setLoading, setFailed }, cache = null) {
  const key = {};
  let latest = 0;
  let loadedBefore = false;
  let shown = null; // the cache key of what is on screen
  let last = null; // the newest request, for reload()
  let visible = false; // the newest request is covering the view
  let good = false; // what is on screen answers the newest request

  const runner = {
    async run(fetcher, onData, onError, { behind = false } = {}) {
      const mine = ++latest;
      last = [fetcher, onData, onError];
      const stored = cache ? cache.peek(fetcher) : null;
      const fromCache = Boolean(!behind && stored && stored.data && stored.key !== shown);
      const quiet = behind || fromCache;
      visible = !quiet;
      if (!behind) good = false;
      if (fromCache) {
        tracker.end(key); // an earlier, visible load is no longer wanted
        setLoading(false);
        const old = await stored.data;
        if (mine !== latest) return;
        shown = stored.key;
        onData(old);
        onError('');
        setFailed(false);
        loadedBefore = true;
        good = true;
      } else if (!behind) {
        setLoading(true);
        tracker.begin(key);
      }
      let data = null;
      let error = '';
      try {
        data = await (cache ? cache.record(fetcher) : fetcher());
      } catch (e) {
        error = (e && e.message) || 'Something went wrong';
      }
      if (mine !== latest) return;
      if (!error) {
        shown = stored && stored.key;
        onData(data);
        good = true;
      }
      visible = false;
      if (quiet) {
        // The figures on screen are for this very filter, only minutes old: keep them.
        if (error) onError(`Showing figures from a few minutes ago. Could not refresh: ${error}`);
        else if (behind) onError('');
        return;
      }
      setFailed(Boolean(error));
      onError(error);
      setLoading(false);
      tracker.end(key, { updated: loadedBefore && !error, error });
      loadedBefore = true;
    },
    /**
     * Ask again for what is on screen. The figures stay up while it runs, unless
     * there are none to keep: still loading, or failed.
     */
    reload() {
      if (!last) return Promise.resolve();
      return runner.run(...last, { behind: good && !visible });
    },
    /** The view is gone: drop whatever is still on its way. */
    cancel() {
      latest += 1;
      last = null;
      tracker.end(key);
    },
  };
  return runner;
}
