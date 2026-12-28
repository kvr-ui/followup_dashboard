// Pure helpers for the Sales page. Imports nothing, so it runs under `node --test`.

export const NO_DATE = 'none';
export const NO_REP = 'none';

/**
 * The month a sale counts in: its Closing Date's 'YYYY-MM', or NO_DATE. A date that
 * cannot be right (year 0026, month 13) counts as no date: one typo must not stretch
 * the all-time chart across centuries.
 */
export function saleMonth(row) {
  const m = /^20\d{2}-(0[1-9]|1[0-2])(?=-(0[1-9]|[12]\d|3[01]))/.exec(row.closingDate || '');
  return m ? m[0] : NO_DATE;
}

export const saleRep = (row) => row.ownerEmail || NO_REP;

const add = (cell, row) => {
  cell.count += 1;
  cell.value += row.amount || 0;
};
const empty = () => ({ count: 0, value: 0 });

/** Count and value of a list of sales, plus how many have no amount filled in. */
export function salesTotal(rows) {
  const t = { ...empty(), missing: 0 };
  for (const r of rows) {
    add(t, r);
    if (!r.amount) t.missing += 1;
  }
  return t;
}

/**
 * Month × rep. Months newest first with "no date" last; reps by total value.
 * @returns {{ reps: {key, name, count, value}[],
 *             months: {key, count, value, cells: {count, value}[]}[],
 *             total: {count, value} }}   cells line up with reps
 */
export function salesGrid(rows) {
  const reps = new Map();
  const months = new Map();
  const total = empty();
  for (const r of rows) {
    const rk = saleRep(r);
    const mk = saleMonth(r);
    if (!reps.has(rk)) reps.set(rk, { key: rk, name: r.ownerName || r.ownerEmail || 'Unassigned', ...empty() });
    if (!months.has(mk)) months.set(mk, { key: mk, ...empty(), byRep: new Map() });
    const month = months.get(mk);
    if (!month.byRep.has(rk)) month.byRep.set(rk, empty());
    for (const cell of [reps.get(rk), month, month.byRep.get(rk), total]) add(cell, r);
  }
  const repList = [...reps.values()].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const order = (k) => (k === NO_DATE ? '' : k);
  const monthList = [...months.values()]
    .sort((a, b) => order(b.key).localeCompare(order(a.key)))
    .map(({ byRep, ...m }) => ({ ...m, cells: repList.map((r) => byRep.get(r.key) || empty()) }));
  return { reps: repList, months: monthList, total };
}

// ---------------------------------------------------------------------------
// The period filter and the chart
// ---------------------------------------------------------------------------

const two = (n) => String(n).padStart(2, '0');
const monthKey = (y, m) => {
  const d = new Date(y, m, 1);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}`;
};
const dayOf = (row) => (saleMonth(row) === NO_DATE ? NO_DATE : row.closingDate.slice(0, 10));

/** Every month key from `from` to `to`, both included. */
function monthsBetween(from, to) {
  const out = [];
  const [y, m] = from.split('-').map(Number);
  for (let i = 0; ; i += 1) {
    const k = monthKey(y, m - 1 + i);
    if (k > to) return out;
    out.push(k);
  }
}

/**
 * What a period covers: which sales are in it, and the chart's columns.
 *
 *   day    one date                  no columns (a single day has no trend)
 *   month  one calendar month        a column per day
 *   6m/1y  this month and the 5/11 before it, a column per month
 *   all    every sale, also undated  a column per month, first sale to last
 *
 * @param period { view, month: 'YYYY-MM' | NO_DATE, day: 'YYYY-MM-DD' }
 * @returns {{ has: (row) => boolean, unit: 'day'|'month', columns: string[] }}
 */
export function periodSlice(period, rows, today = new Date()) {
  const { view } = period;
  if (view === 'day') return { has: (r) => dayOf(r) === period.day, unit: 'day', columns: [] };
  if (view === 'month') {
    const has = (r) => saleMonth(r) === period.month;
    if (!period.month || period.month === NO_DATE) return { has, unit: 'day', columns: [] };
    const [y, m] = period.month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    return { has, unit: 'day', columns: Array.from({ length: days }, (_, i) => `${period.month}-${two(i + 1)}`) };
  }
  if (view === 'all') {
    const keys = rows.map(saleMonth).filter((k) => k !== NO_DATE).sort();
    return { has: () => true, unit: 'month', columns: keys.length ? monthsBetween(keys[0], keys[keys.length - 1]) : [] };
  }
  const back = view === '6m' ? 5 : 11;
  const y = today.getFullYear();
  const m = today.getMonth();
  const columns = monthsBetween(monthKey(y, m - back), monthKey(y, m));
  return { has: (r) => columns.includes(saleMonth(r)), unit: 'month', columns };
}

/** Reps by their first sale: a fixed order, so a rep keeps one colour under any filter. */
export function repOrder(rows) {
  const first = new Map();
  for (const r of rows) {
    const k = saleRep(r);
    const d = r.closingDate || '9999';
    if (!first.has(k) || d < first.get(k)) first.set(k, d);
  }
  return [...first.keys()].sort((a, b) => first.get(a).localeCompare(first.get(b)) || a.localeCompare(b));
}

/** The chart's columns, each split by rep: [{ key, count, value, reps: Map(repKey -> {count, value}) }] */
export function chartColumns(rows, { unit, columns }) {
  const out = new Map(columns.map((key) => [key, { key, ...empty(), reps: new Map() }]));
  for (const r of rows) {
    const col = out.get(unit === 'day' ? dayOf(r) : saleMonth(r));
    if (!col) continue;
    const k = saleRep(r);
    if (!col.reps.has(k)) col.reps.set(k, empty());
    add(col, r);
    add(col.reps.get(k), r);
  }
  return [...out.values()];
}

/** Round axis steps from 0 to at least `max`: 3 to 5 of them. */
export function axisTicks(max) {
  if (!(max > 0)) return [0];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= raw) * pow;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}
