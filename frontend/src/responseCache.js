// The last answers from the server, kept in memory for a few minutes, so going
// back to a page or a filter shows its figures at once while fresh ones load.
//
// loadTracker's runner drives it: `peek` runs a view's fetcher against stored
// answers only, `record` runs it for real and stores what comes back. Both work
// by watching the GETs the fetcher starts, so views need not know about this.
// A fetcher must therefore start its requests straight away, not after an await.
//
// No React or browser API in here, so it can be tested with plain node.

const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 40;

export function createResponseCache({ maxAge = MAX_AGE_MS, max = MAX_ENTRIES, now = Date.now } = {}) {
  const entries = new Map(); // path -> { at, json }
  let scope = null; // the fetcher being watched, only while it runs synchronously
  let generation = 0;

  function within(next, fetcher) {
    const outer = scope;
    scope = next;
    try {
      return fetcher();
    } finally {
      scope = outer;
    }
  }

  return {
    /** { key, data }: `data` is a promise of the stored result, or null if any part is missing. */
    peek(fetcher) {
      const s = { peek: true, paths: [], missed: false };
      const data = within(s, fetcher);
      return { key: s.paths.join('\n'), data: s.missed || !s.paths.length ? null : data };
    },
    record(fetcher) {
      return within({ peek: false }, fetcher);
    },
    /** Called by api() for every GET; `send` makes the real request. */
    get(path, send) {
      const s = scope;
      if (!s) return send();
      if (s.peek) {
        s.paths.push(path);
        const hit = entries.get(path);
        if (hit && now() - hit.at < maxAge) return Promise.resolve(hit.json);
        s.missed = true;
        return new Promise(() => {}); // peek() discards the result
      }
      const startedIn = generation;
      return send().then((json) => {
        // Cleared while this was on its way (a write, a logout): don't keep it.
        if (generation === startedIn) {
          entries.delete(path);
          entries.set(path, { at: now(), json });
          if (entries.size > max) entries.delete(entries.keys().next().value);
        }
        return json;
      });
    },
    clear() {
      generation += 1;
      entries.clear();
    },
  };
}

export const responseCache = createResponseCache();
