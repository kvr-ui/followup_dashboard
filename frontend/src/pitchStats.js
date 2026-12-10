// Pure helpers for the Pitches page: the date presets and the CSV export.
//
// Pitched Date is a calendar day in IST (Bigin stores it that way), so the
// presets are built from LOCAL dates (localIso), never toISOString(), which
// would shift the day boundary for anyone east of UTC.

// Same as adStats.localIso — repeated so this file has no imports and runs
// under `node --test` as-is (Node's resolver wants extensions Vite doesn't).
export function localIso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The presets, computed for `today` (a Date; injectable for tests).
 * "All time" has no bounds — the only view that includes pitches with no date.
 */
export function pitchPresets(today = new Date()) {
  const y = today.getFullYear();
  const m = today.getMonth();
  const day = (offset) => {
    const d = new Date(y, m, today.getDate() - offset);
    return localIso(d);
  };
  return [
    { key: 'this-month', label: 'This month', from: localIso(new Date(y, m, 1)), to: localIso(today) },
    // Day 0 of this month = the last day of the previous one (handles 28/29/30/31
    // and January -> December of last year).
    { key: 'prev-month', label: 'Previous month', from: localIso(new Date(y, m - 1, 1)), to: localIso(new Date(y, m, 0)) },
    { key: 'last-7', label: 'Last 7 days', from: day(6), to: localIso(today) },
    { key: 'last-30', label: 'Last 30 days', from: day(29), to: localIso(today) },
    { key: 'all', label: 'All time', from: '', to: '' },
  ];
}

/** The preset a range matches, or null (a hand-edited "custom" range). */
export function activePreset(range, presets = pitchPresets()) {
  return presets.find((p) => p.from === range.from && p.to === range.to) || null;
}

/** "Dec 2026"-style label for a month preset, so the button says WHICH month. */
export function monthName(iso) {
  if (!iso) return '';
  const [y, m] = iso.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short', year: 'numeric' });
}

// A cell starting with = + - @ (or a tab / CR) is run as a formula by Excel and
// Sheets — a lead named "=HYPERLINK(...)" must stay text.
function cell(v) {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS = [
  ['Pitched date', (r) => r.day ?? r.pitchedDate],
  // Which date that is: Bigin's Pitched Date, or the deal's created day when the
  // rep ticked Pitched without one.
  ['Date from', (r) => (r.day || r.pitchedDate ? (r.dateAssumed ? 'Deal created' : 'Pitched Date') : '')],
  ['Lead', (r) => r.contactName],
  ['Phone', (r) => r.phoneKey],
  ['Deal', (r) => r.name],
  ['Rep', (r) => r.ownerName || r.ownerEmail],
  ['Course category', (r) => r.courseCategory],
  ['Stage', (r) => r.stage],
  ['Outcome', (r) => r.outcome],
  ['Amount', (r) => r.amount],
];

/** The pitched-deals list as CSV text (header row first, CRLF line ends). */
export function pitchCsv(rows) {
  const lines = [CSV_COLUMNS.map(([h]) => cell(h)).join(',')];
  for (const r of rows) lines.push(CSV_COLUMNS.map(([, get]) => cell(get(r))).join(','));
  return lines.join('\r\n');
}

export const NO_COURSE = '__none';

/**
 * The rep × course grid, ready to draw — for any number of course categories.
 *
 * Columns are the courses pitched in the range, MOST pitched first (the order
 * of `res.courses`), with "No course" last, so the busiest courses sit next to
 * the rep names and the long tail scrolls off to the right.
 *
 * @param res  the /api/deals/pitch-report body
 * @returns {{ columns: {key, label, total}[], rows: {key, name, ownerEmail, cells: number[], total}[], max, grandTotal }}
 */
export function courseMatrix(res) {
  if (!res) return { columns: [], rows: [], max: 0, grandTotal: 0 };
  const columns = (res.courses || []).map((c) => ({
    key: c.course ?? NO_COURSE,
    label: c.course ?? 'No course',
    total: c.pitches,
  }));
  const count = (r, key) => (key === NO_COURSE ? r.noCourse || 0 : (r.courses && r.courses[key]) || 0);
  const rows = (res.byOwner || []).map((r) => {
    const cells = columns.map((c) => count(r, c.key));
    return { key: r.ownerEmail || '__unassigned', name: r.ownerName, ownerEmail: r.ownerEmail, cells, total: r.pitches };
  });
  let max = 0;
  for (const r of rows) for (const n of r.cells) if (n > max) max = n;
  return { columns, rows, max, grandTotal: columns.reduce((s, c) => s + c.total, 0) };
}

/** A rep's most-pitched course (ties: alphabetical), or null. "No course" never wins. */
export function topCourse(rep) {
  const entries = Object.entries((rep && rep.courses) || {}).filter(([, n]) => n > 0);
  if (!entries.length) return null;
  entries.sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return { name: entries[0][0], count: entries[0][1] };
}

/**
 * Cell shading, 0 (empty) … 1 (the busiest cell). A square root so a 1 next to
 * a 40 is still visibly tinted, rather than indistinguishable from empty.
 */
export function heat(n, max) {
  if (!n || !max) return 0;
  return Math.sqrt(n / max);
}

// ---------------------------------------------------------------------------
// The comparison period behind every KPI's "vs …" delta
// ---------------------------------------------------------------------------

const parseDay = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
const SHORT = (d) => d.toLocaleString('en-IN', { day: 'numeric', month: 'short' });

/**
 * The period a range is compared with, so each number has context:
 *   a whole calendar month      -> the whole month before        ("vs Nov 2026")
 *   month-to-date (1st … day N) -> the same days of last month   ("vs 1–10 Nov")
 *                                  (day clamped: 31 Mar -> 1–28/29 Feb)
 *   any other closed range      -> the equal-length run just before it
 *   all time / open-ended       -> null (nothing fair to compare with)
 *
 * @returns {{ from, to, label } | null}
 */
export function comparisonRange(range) {
  if (!range || !range.from || !range.to) return null;
  const from = parseDay(range.from);
  const to = parseDay(range.to);
  if (to < from) return null;
  const sameMonth = from.getFullYear() === to.getFullYear() && from.getMonth() === to.getMonth();

  if (sameMonth && from.getDate() === 1) {
    const y = from.getFullYear();
    const m = from.getMonth();
    const py = m === 0 ? y - 1 : y;
    const pm = (m + 11) % 12;
    const start = new Date(py, pm, 1);
    if (to.getDate() === daysIn(y, m)) {
      const end = new Date(py, pm, daysIn(py, pm));
      return { from: localIso(start), to: localIso(end), label: `vs ${monthName(localIso(start))}` };
    }
    const end = new Date(py, pm, Math.min(to.getDate(), daysIn(py, pm)));
    return {
      from: localIso(start),
      to: localIso(end),
      label: `vs ${start.getDate()}–${SHORT(end)}`,
    };
  }

  const days = Math.round((to - from) / 86400000) + 1;
  const end = new Date(from.getFullYear(), from.getMonth(), from.getDate() - 1);
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (days - 1));
  return {
    from: localIso(start),
    to: localIso(end),
    label: days === 1 ? 'vs the day before' : `vs previous ${days} days`,
  };
}

/**
 * A KPI's change against the comparison period.
 * @returns {{ diff, dir: 'up'|'down'|'flat', text } | null}  null: nothing to compare
 */
export function kpiDelta(current, previous) {
  if (current == null || previous == null) return null;
  const diff = current - previous;
  if (diff === 0) return { diff, dir: 'flat', text: 'No change' };
  const dir = diff > 0 ? 'up' : 'down';
  const abs = Math.abs(diff).toLocaleString('en-IN');
  if (previous === 0) return { diff, dir, text: `+${abs}` };
  const pctChange = Math.round((Math.abs(diff) / previous) * 100);
  return { diff, dir, text: `${diff > 0 ? '+' : '−'}${abs} (${pctChange}%)` };
}
