import { useEffect, useState } from 'react';
import { toast } from './toast';
import { createLatestRunner, createLoadTracker } from './loadTracker';

const tracker = createLoadTracker(toast);

/**
 * Loading for a view that refetches when its filters change.
 *
 *   const [loading, run, failed] = useLoad();
 *   run(() => api(url), setData, setError);
 *
 * Shows the shared loading toast and ignores answers to an older filter. `run`
 * is stable. Wrap the view in <LoadScope busy={loading} failed={failed}> so
 * the old figures are covered while the new ones load, and hidden if that fails.
 */
export function useLoad() {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [runner] = useState(() => createLatestRunner(tracker, { setLoading, setFailed }));
  useEffect(() => () => runner.cancel(), [runner]);
  return [loading, runner.run, failed];
}
