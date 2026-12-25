import { useEffect, useState } from 'react';
import { toast } from './toast';
import { responseCache } from './responseCache';
import { onSync } from './metaSync';
import { createLatestRunner, createLoadTracker } from './loadTracker';

const tracker = createLoadTracker(toast);

/** For a view with its own loading: `load` runs again when the Sync button finishes. */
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
 * ignored. The Sync button reloads it. `run` is stable. Wrap the view in <LoadScope busy={loading} failed={failed}> so
 * the old figures are covered while the new ones load, and hidden if that fails.
 */
export function useLoad() {
  const [loading, setLoading] = useState(false);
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
