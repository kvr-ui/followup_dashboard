import test from 'node:test';
import assert from 'node:assert/strict';
import { salesGrid, salesTotal, saleMonth, NO_DATE, periodSlice, chartColumns, repOrder, axisTicks } from '../../../salesStats.js';

const ROWS = [
  { ownerEmail: 'v@x', ownerName: 'Veera', closingDate: '2026-11-30', amount: 10000 },
  { ownerEmail: 'v@x', ownerName: 'Veera', closingDate: '2026-12-01', amount: 20000 },
  { ownerEmail: 'n@x', ownerName: 'Nithish', closingDate: '2026-12-31', amount: 50000 },
  { ownerEmail: 'n@x', ownerName: 'Nithish', closingDate: null, amount: 0 },
];

test('months newest first, no date last; reps by value; every total agrees', () => {
  const g = salesGrid(ROWS);
  assert.deepEqual(g.months.map((m) => m.key), ['2026-12', '2026-11', NO_DATE]);
  assert.deepEqual(g.reps.map((r) => [r.name, r.count, r.value]), [['Nithish', 2, 50000], ['Veera', 2, 30000]]);
  assert.deepEqual(g.months[0].cells, [{ count: 1, value: 50000 }, { count: 1, value: 20000 }]);
  assert.deepEqual(g.months[1].cells, [{ count: 0, value: 0 }, { count: 1, value: 10000 }]);
  assert.equal(g.months[0].value, 70000);
  assert.deepEqual(g.total, { count: 4, value: 80000 });
});

test('sales with no amount are counted as missing', () => {
  assert.deepEqual(salesTotal(ROWS), { count: 4, value: 80000, missing: 1 });
});

test('month key, and an empty list', () => {
  assert.equal(saleMonth({ closingDate: '2026-07-04' }), '2026-07');
  assert.deepEqual(salesGrid([]), { reps: [], months: [], total: { count: 0, value: 0 } });
});

const TODAY = new Date(2027, 0, 5);
const inPeriod = (period) => {
  const slice = periodSlice(period, ROWS, TODAY);
  const rows = ROWS.filter(slice.has);
  return { ...slice, rows, cols: chartColumns(rows, slice) };
};

test('periods: a day, a month by day, 6 months and a year across new year', () => {
  assert.deepEqual(inPeriod({ view: 'day', day: '2026-12-31' }).rows, [ROWS[2]]);
  const month = inPeriod({ view: 'month', month: '2026-12' });
  assert.equal(month.cols.length, 31);
  assert.equal(month.cols[0].value, 20000);
  assert.equal(month.cols[30].reps.get('n@x').value, 50000);
  const half = inPeriod({ view: '6m' });
  assert.deepEqual(half.columns, ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01']);
  assert.deepEqual(half.cols.map((c) => c.value), [0, 0, 0, 10000, 70000, 0]);
  const year = inPeriod({ view: '1y' });
  assert.equal(year.columns.length, 12);
  assert.equal(year.columns[0], '2026-02');
});

test('all time keeps undated sales, but has no column for them', () => {
  const all = inPeriod({ view: 'all' });
  assert.equal(all.rows.length, 4);
  assert.deepEqual(all.columns, ['2026-11', '2026-12']);
  assert.deepEqual(inPeriod({ view: 'month', month: NO_DATE }).rows, [ROWS[3]]);
});

test('rep order is by first sale; axis steps are round and cover the maximum', () => {
  assert.deepEqual(repOrder(ROWS), ['v@x', 'n@x']);
  assert.deepEqual(axisTicks(1211580), [0, 500000, 1000000, 1500000]);
  assert.deepEqual(axisTicks(0), [0]);
});

test('a mistyped date counts as undated, and is never lost', () => {
  const rows = ['0026-12-01', '2026-13-01', '2026-12-45', '31/12/2026', ''].map((closingDate) => ({ closingDate, amount: 1 }));
  rows.push({ closingDate: '2026-12-01', amount: 1 });
  const slice = periodSlice({ view: 'all' }, rows);
  assert.deepEqual(slice.columns, ['2026-12']);
  assert.equal(rows.filter(slice.has).length, 6);
  assert.deepEqual(salesGrid(rows).months.map((m) => [m.key, m.count]), [['2026-12', 1], [NO_DATE, 5]]);
});

test('month lengths and month ends: leap February, 6 months back from 31 August', () => {
  assert.equal(periodSlice({ view: 'month', month: '2028-02' }, []).columns.length, 29);
  assert.equal(periodSlice({ view: 'month', month: '2026-02' }, []).columns.length, 28);
  assert.deepEqual(periodSlice({ view: '6m' }, [], new Date(2026, 7, 31)).columns, [
    '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08',
  ]);
});
