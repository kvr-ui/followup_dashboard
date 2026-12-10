import test from 'node:test';
import assert from 'node:assert/strict';

import { pitchPresets, activePreset, pitchCsv, monthName, courseMatrix, topCourse, heat } from '../../../pitchStats.js';

const at = (y, m, d) => new Date(y, m - 1, d, 15, 30); // a local afternoon
const byKey = (today) => Object.fromEntries(pitchPresets(today).map((p) => [p.key, p]));

test('presets on an ordinary day', () => {
  const p = byKey(at(2026, 12, 10));
  assert.deepEqual([p['this-month'].from, p['this-month'].to], ['2026-12-01', '2026-12-10']);
  assert.deepEqual([p['prev-month'].from, p['prev-month'].to], ['2026-11-01', '2026-11-30']);
  assert.deepEqual([p['last-7'].from, p['last-7'].to], ['2026-12-04', '2026-12-10']);
  assert.deepEqual([p['last-30'].from, p['last-30'].to], ['2026-11-11', '2026-12-10']);
  assert.deepEqual([p.all.from, p.all.to], ['', '']);
});

test('previous month in January is December of last year', () => {
  const p = byKey(at(2027, 1, 5));
  assert.deepEqual([p['prev-month'].from, p['prev-month'].to], ['2026-12-01', '2026-12-31']);
  assert.equal(p['last-7'].from, '2026-12-30', 'last 7 days crosses the year');
});

test('previous month length: Feb (leap and not), 30-day months', () => {
  assert.equal(byKey(at(2028, 3, 15))['prev-month'].to, '2028-02-29');
  assert.equal(byKey(at(2027, 3, 31))['prev-month'].to, '2027-02-28');
  assert.equal(byKey(at(2026, 5, 31))['prev-month'].to, '2026-04-30');
});

test('the 1st of a month: this month is just today', () => {
  const p = byKey(at(2026, 12, 1));
  assert.deepEqual([p['this-month'].from, p['this-month'].to], ['2026-12-01', '2026-12-01']);
  assert.deepEqual([p['prev-month'].from, p['prev-month'].to], ['2026-11-01', '2026-11-30']);
});

test('late evening does not slip into tomorrow (local dates, not UTC)', () => {
  const late = new Date(2026, 11, 31, 23, 59);
  assert.equal(byKey(late)['this-month'].to, '2026-12-31');
});

test('activePreset: exact match only; a custom range matches nothing', () => {
  const presets = pitchPresets(at(2026, 12, 10));
  assert.equal(activePreset({ from: '2026-11-01', to: '2026-11-30' }, presets).key, 'prev-month');
  assert.equal(activePreset({ from: '', to: '' }, presets).key, 'all');
  assert.equal(activePreset({ from: '2026-11-01', to: '2026-11-29' }, presets), null);
});

test('monthName', () => {
  assert.match(monthName('2026-11-01'), /Nov.*2026/);
  assert.equal(monthName(''), '');
});

test('CSV: header, quoting, empty cells, CRLF', () => {
  const csv = pitchCsv([
    { pitchedDate: '2026-12-03', contactName: 'Rahul, S', phoneKey: '9876543210', name: 'He said "yes"', ownerName: 'Veera', courseCategory: 'FS - 11', stage: 'New Lead', outcome: 'open', amount: 0 },
    { pitchedDate: null, contactName: null, phoneKey: null, name: 'Line\nbreak', ownerName: null, ownerEmail: 'x@y.com', courseCategory: null, stage: null, outcome: 'won', amount: null },
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Pitched date,Date from,Lead,Phone,Deal,Rep,Course category,Stage,Outcome,Amount');
  assert.equal(lines[1], '2026-12-03,Pitched Date,"Rahul, S",9876543210,"He said ""yes""",Veera,FS - 11,New Lead,open,0');
  assert.ok(csv.includes(',,,,"Line\nbreak",x@y.com,,,won,'), 'falls back to the email; blanks stay blank');
});

test('CSV: a pitch with no Pitched Date says its date is the deal created day', () => {
  const row = pitchCsv([{ pitchedDate: null, day: '2026-12-10', dateAssumed: true, contactName: 'Aaksah' }]).split('\r\n')[1];
  assert.ok(row.startsWith('2026-12-10,Deal created,Aaksah'), row);
});

test('CSV: formula-looking values are neutralised', () => {
  const csv = pitchCsv([{ contactName: '=HYPERLINK("http://x")', name: '+91 deal', ownerName: '-rep', courseCategory: '@c' }]);
  const row = csv.split('\r\n')[1];
  assert.ok(row.includes(`"'=HYPERLINK(""http://x"")"`));
  assert.ok(row.includes("'+91 deal"));
  assert.ok(row.includes("'-rep"));
  assert.ok(row.includes("'@c"));
});

test('CSV: no rows is just the header', () => {
  assert.equal(pitchCsv([]).split('\r\n').length, 1);
});

// ---------------------------------------------------------------------------
// Rep × course grid
// ---------------------------------------------------------------------------

const RES = {
  courses: [
    { course: 'FS - 11', pitches: 5 },
    { course: 'Final', pitches: 2 },
    { course: 'Intermediate - WB', pitches: 1 },
    { course: null, pitches: 3 },
  ],
  byOwner: [
    { ownerEmail: 'a@x.com', ownerName: 'A', pitches: 7, courses: { 'FS - 11': 4, Final: 2 }, noCourse: 1 },
    { ownerEmail: null, ownerName: 'Unassigned', pitches: 4, courses: { 'FS - 11': 1, 'Intermediate - WB': 1 }, noCourse: 2 },
    { ownerEmail: 'idle@x.com', ownerName: 'Idle', pitches: 0, courses: {}, noCourse: 0 },
  ],
};

test('grid: columns in the server order (most pitched first), "No course" last', () => {
  const m = courseMatrix(RES);
  assert.deepEqual(m.columns.map((c) => c.label), ['FS - 11', 'Final', 'Intermediate - WB', 'No course']);
  assert.deepEqual(m.columns.map((c) => c.key), ['FS - 11', 'Final', 'Intermediate - WB', '__none']);
});

test('grid: cells line up with columns; totals; max; unassigned key', () => {
  const m = courseMatrix(RES);
  assert.deepEqual(m.rows.map((r) => [r.key, r.cells, r.total]), [
    ['a@x.com', [4, 2, 0, 1], 7],
    ['__unassigned', [1, 0, 1, 2], 4],
    ['idle@x.com', [0, 0, 0, 0], 0],
  ]);
  assert.equal(m.max, 4);
  assert.equal(m.grandTotal, 11);
});

test('grid: any number of courses', () => {
  const names = Array.from({ length: 40 }, (_, i) => `Course ${String(i).padStart(2, '0')}`);
  const res = {
    courses: names.map((n, i) => ({ course: n, pitches: 40 - i })),
    byOwner: [{ ownerEmail: 'a@x.com', ownerName: 'A', pitches: 820, courses: Object.fromEntries(names.map((n, i) => [n, 40 - i])), noCourse: 0 }],
  };
  const m = courseMatrix(res);
  assert.equal(m.columns.length, 40);
  assert.equal(m.rows[0].cells.length, 40);
  assert.equal(m.rows[0].cells[0], 40);
  assert.equal(m.rows[0].cells[39], 1);
});

test('grid: nothing loaded / no pitches', () => {
  assert.deepEqual(courseMatrix(null), { columns: [], rows: [], max: 0, grandTotal: 0 });
  const m = courseMatrix({ courses: [], byOwner: [{ ownerEmail: 'a', ownerName: 'A', pitches: 0, courses: {}, noCourse: 0 }] });
  assert.equal(m.columns.length, 0);
  assert.equal(m.max, 0);
});

test('topCourse: most pitched, ties alphabetical, none when empty', () => {
  assert.deepEqual(topCourse({ courses: { 'FS - 11': 2, Final: 5 } }), { name: 'Final', count: 5 });
  assert.deepEqual(topCourse({ courses: { 'FS - 11': 2, Final: 2 } }), { name: 'Final', count: 2 });
  assert.equal(topCourse({ courses: {} }), null);
  assert.equal(topCourse({}), null);
  assert.equal(topCourse(null), null);
});

test('heat: 0 for empty, 1 for the busiest, a small count still visible', () => {
  assert.equal(heat(0, 10), 0);
  assert.equal(heat(3, 0), 0);
  assert.equal(heat(10, 10), 1);
  assert.ok(heat(1, 40) > 0.15, 'a 1 next to a 40 is still tinted');
});

// ---------------------------------------------------------------------------
// Comparison period and deltas
// ---------------------------------------------------------------------------

import { comparisonRange, kpiDelta } from '../../../pitchStats.js';

test('compare: month-to-date against the same days of last month', () => {
  assert.deepEqual(comparisonRange({ from: '2026-12-01', to: '2026-12-10' }), { from: '2026-11-01', to: '2026-11-10', label: 'vs 1–10 Nov' });
  // 31 March: February has no 31st — clamp to its last day.
  assert.deepEqual(comparisonRange({ from: '2027-03-01', to: '2027-03-31' }).to, '2027-02-28');
  assert.deepEqual(comparisonRange({ from: '2028-03-01', to: '2028-03-30' }).to, '2028-02-29');
  // January looks back to December of last year.
  assert.deepEqual(comparisonRange({ from: '2027-01-01', to: '2027-01-05' }), { from: '2026-12-01', to: '2026-12-05', label: 'vs 1–5 Dec' });
});

test('compare: a whole month against the whole month before', () => {
  const c = comparisonRange({ from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual([c.from, c.to], ['2026-10-01', '2026-10-31']);
  assert.match(c.label, /^vs Oct.*2026$/);
  const feb = comparisonRange({ from: '2027-03-01', to: '2027-03-31' });
  assert.deepEqual([feb.from, feb.to], ['2027-02-01', '2027-02-28']);
});

test('compare: any other range against the equal run just before it', () => {
  assert.deepEqual(comparisonRange({ from: '2026-12-04', to: '2026-12-10' }), { from: '2026-11-27', to: '2026-12-03', label: 'vs previous 7 days' });
  assert.deepEqual(comparisonRange({ from: '2026-12-10', to: '2026-12-10' }), { from: '2026-12-09', to: '2026-12-09', label: 'vs the day before' });
  // Across a DST-free year boundary.
  assert.deepEqual(comparisonRange({ from: '2027-01-02', to: '2027-01-03' }), { from: '2026-12-31', to: '2027-01-01', label: 'vs previous 2 days' });
});

test('compare: nothing fair for all time, open ends, or a reversed range', () => {
  assert.equal(comparisonRange({ from: '', to: '' }), null);
  assert.equal(comparisonRange({ from: '2026-12-01', to: '' }), null);
  assert.equal(comparisonRange({ from: '2026-12-10', to: '2026-12-01' }), null);
  assert.equal(comparisonRange(null), null);
});

test('delta: up / down / flat, from zero, missing data', () => {
  assert.deepEqual(kpiDelta(12, 8), { diff: 4, dir: 'up', text: '+4 (50%)' });
  assert.deepEqual(kpiDelta(3, 4), { diff: -1, dir: 'down', text: '−1 (25%)' });
  assert.deepEqual(kpiDelta(5, 5), { diff: 0, dir: 'flat', text: 'No change' });
  assert.deepEqual(kpiDelta(3, 0), { diff: 3, dir: 'up', text: '+3' });
  assert.equal(kpiDelta(3, null), null);
  assert.equal(kpiDelta(null, 3), null);
});
