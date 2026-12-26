import { useEffect, useRef, useState } from 'react';
import { api, getToken } from '../../api';
import { toast } from '../../toast';
import { responseCache } from '../../responseCache';
import { createSync } from '../../sync';
import { formatDateTime } from '../../format';
import Icon from './Icon';

const loggedOut = () => !getToken();

// `running` outlives the button: a full sync goes on while its page is left and
// comes back to, and the button picks it up again.
const source = ({ label, hint, lastKey = 'lastSyncedAt', ...options }) => {
  const sync = createSync({ api, toast, clearCache: responseCache.clear, ...options });
  const self = {
    label,
    hint,
    lastKey,
    path: options.path,
    running: null,
    run() {
      self.running ||= sync(loggedOut).finally(() => {
        self.running = null;
      });
      return self.running;
    },
  };
  return self;
};

const SOURCES = {
  meta: source({
    name: 'Meta',
    path: '/api/ads/sync/now',
    label: 'Sync with Meta',
    hint: 'Get the current data from Meta',
  }),
  bigin: source({
    name: 'Bigin',
    path: '/api/bigin/sync',
    label: 'Sync with Bigin',
    hint: 'Get the current data from Bigin',
  }),
  biginFull: source({
    name: 'Bigin',
    path: '/api/bigin/sync',
    startPath: '/api/bigin/sync/full',
    busyText: 'Full Bigin sync running, this takes a few minutes…',
    doneText: 'Full Bigin sync finished',
    giveUpMs: 15 * 60 * 1000,
    lastKey: 'lastFullAt',
    label: 'Full Bigin sync',
    hint: 'Read everything from Bigin again. Once every 30 minutes. For new changes, use Sync Bigin at the top.',
  }),
};

/**
 * Brings one source up to date.
 * @param {{ from: 'meta'|'bigin'|'biginFull', hidden?: boolean, children: any }} props
 *        hidden: this page shows nothing from the source. The button stays while its
 *        sync is running.
 */
export default function SyncButton({ from, hidden = false, children }) {
  const source = SOURCES[from];
  const [busy, setBusy] = useState(Boolean(source.running));
  const [at, setAt] = useState(null);
  const mounted = useRef(false);

  const readTime = () =>
    api(source.path).then(
      (s) => mounted.current && setAt(s[source.lastKey]),
      () => {} // only the "last synced" hint is lost
    );

  async function run() {
    setBusy(true);
    await source.run();
    if (!mounted.current) return;
    setBusy(false);
    if (!loggedOut()) readTime();
  }

  useEffect(() => {
    mounted.current = true;
    if (source.running) run();
    else readTime();
    return () => {
      mounted.current = false;
    };
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps

  if (hidden && !busy) return null;
  return (
    <button
      className={busy ? 'sync-btn is-busy' : 'sync-btn'}
      onClick={run}
      disabled={busy}
      aria-label={source.label}
      title={at ? `${source.hint}\nLast time: ${formatDateTime(at)}` : source.hint}
    >
      <Icon name="refresh" size={14} />
      <span>{children}</span>
    </button>
  );
}
