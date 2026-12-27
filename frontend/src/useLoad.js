import { useEffect, useState } from 'react';
import { toast } from './toast';
import { responseCache } from './responseCache';
import { onSync } from './sync';
import { createLatestRunner, createLoadTracker } from './loadTracker';

const tracker = createLoadTracker(toast);

/** For a view with its own loading: `load` runs again when a Sync button finishes. */
export function useSyncReload(load) {
  useEffect(() => onSync(load), [load]);
}

/**
 * Loading for a view that refetches when its filters change.
 *
 *   const [loading, run, failed] = useLoad();
 *   run(() => api(url), setData, setError);
 *
 * Figures seen in the last few minutes come back at once and refresh quietly.
 * Otherwise it shows the shared loading toast. Answers to an older filter are
 * ignored. The Sync buttons reload it. `run` is stable. Wrap the view in
 * <LoadScope busy={loading} failed={failed}>: it shows the spinner, and covers
 * the old figures while the new ones load.
 */
export function useLoad() {
  // True from the first render: every view loads on mount, and must not show
  // zeros for the moment before it does.
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [runner] = useState(() => createLatestRunner(tracker, { setLoading, setFailed }, responseCache));
  useEffect(() => {
    const off = onSync(runner.reload);
    return () => {
      off();
      runner.cancel();
    };
  }, [runner]);
  return [loading, runner.run, failed];
}
