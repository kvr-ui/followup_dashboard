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
 */
export function createLatestRunner(tracker, { setLoading, setFailed }) {
  const key = {};
  let latest = 0;
  let loadedBefore = false;

  return {
    async run(fetcher, onData, onError) {
      const mine = ++latest;
      setLoading(true);
      tracker.begin(key);
      let data = null;
      let error = '';
      try {
        data = await fetcher();
      } catch (e) {
        error = (e && e.message) || 'Something went wrong';
      }
      if (mine !== latest) return;
      if (!error) onData(data);
      setFailed(Boolean(error));
      onError(error);
      setLoading(false);
      tracker.end(key, { updated: loadedBefore && !error, error });
      loadedBefore = true;
    },
    /** The view is gone: drop whatever is still on its way. */
    cancel() {
      latest += 1;
      tracker.end(key);
    },
  };
}
