// node --test src/components/lead/__tests__/dealChanges.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { pitchChanges, needsPitchDate } from '../dealChanges.js';

const deal = (d = {}) => ({ pitched: null, pitchedDate: null, courseCategory: null, ...d });
const form = (f = {}) => ({ pitched: false, pitchedDate: '', courseCategory: '', ...f });

test('nothing changed — nothing sent (Save stays disabled)', () => {
  assert.deepEqual(pitchChanges(deal(), form()), {});
  assert.deepEqual(pitchChanges(deal({ pitched: false }), form()), {});
  assert.deepEqual(
    pitchChanges(deal({ pitched: true, pitchedDate: '2026-12-01', courseCategory: 'FS - 10' }),
      form({ pitched: true, pitchedDate: '2026-12-01', courseCategory: 'FS - 10' })),
    {}
  );
});

test('tick pitched with a date', () => {
  assert.deepEqual(pitchChanges(deal(), form({ pitched: true, pitchedDate: '2026-12-09' })), {
    pitched: true,
    pitchedDate: '2026-12-09',
  });
});

test('untick — the date is cleared too', () => {
  assert.deepEqual(pitchChanges(deal({ pitched: true, pitchedDate: '2026-12-01' }), form()), {
    pitched: false,
    pitchedDate: null,
  });
});

test('change only the date', () => {
  assert.deepEqual(
    pitchChanges(deal({ pitched: true, pitchedDate: '2026-12-01' }), form({ pitched: true, pitchedDate: '2026-12-05' })),
    { pitched: true, pitchedDate: '2026-12-05' }
  );
});

test('course only, on a deal pitched in Bigin WITHOUT a date — just the course, Save allowed', () => {
  const d = deal({ pitched: true, pitchedDate: null });
  const f = form({ pitched: true, pitchedDate: '', courseCategory: 'FS - 12' });
  const c = pitchChanges(d, f);
  assert.deepEqual(c, { courseCategory: 'FS - 12' });
  assert.equal(needsPitchDate(c, f, true), false);
});

test('clearing the course sends null', () => {
  assert.deepEqual(pitchChanges(deal({ courseCategory: 'FS - 10' }), form()), { courseCategory: null });
});

test('ticking pitched and clearing the date input blocks Save', () => {
  const f = form({ pitched: true, pitchedDate: '' });
  const c = pitchChanges(deal(), f);
  assert.equal(needsPitchDate(c, f, true), true);
});

test('create mode always requires the date when pitched', () => {
  assert.equal(needsPitchDate({}, form({ pitched: true }), false), true);
  assert.equal(needsPitchDate({}, form({ pitched: true, pitchedDate: '2026-12-09' }), false), false);
  assert.equal(needsPitchDate({}, form(), false), false);
});

test('a stale date on an un-pitched deal is ignored, not "changed"', () => {
  assert.deepEqual(pitchChanges(deal({ pitched: false, pitchedDate: '2026-01-01' }), form()), {});
});

import { validateDealForm, MAX_DEAL_NAME } from '../dealChanges.js';

const TODAY = '2026-12-10';
const create = (f) => validateDealForm({ editing: false, form: { dealName: 'D', stage: 'New Lead', amount: '', pitched: false, pitchedDate: '', ...f }, today: TODAY });

test('validate (create): a complete form has no errors', () => {
  assert.deepEqual(create({}), {});
  assert.deepEqual(create({ amount: '0' }), {});
  assert.deepEqual(create({ pitched: true, pitchedDate: TODAY }), {});
});

test('validate (create): every required field is named', () => {
  assert.deepEqual(Object.keys(create({ dealName: '  ', stage: '' })).sort(), ['dealName', 'stage']);
  assert.match(create({ dealName: 'x'.repeat(MAX_DEAL_NAME + 1) }).dealName, /under 120/);
});

test('validate (create): amount must be a non-negative number', () => {
  assert.ok(create({ amount: '-1' }).amount);
  assert.ok(create({ amount: 'abc' }).amount);
  assert.equal(create({ amount: '  ' }).amount, undefined);
});

test('validate (create): pitched needs a date, not in the future', () => {
  assert.match(create({ pitched: true, pitchedDate: '' }).pitchedDate, /Pick the date/);
  assert.match(create({ pitched: true, pitchedDate: '2026-12-11' }).pitchedDate, /future/);
  assert.equal(create({ pitched: false, pitchedDate: '2099-01-01' }).pitchedDate, undefined);
});

test('validate (edit): course-only change on a dateless pitched deal is valid', () => {
  const form = { pitched: true, pitchedDate: '', courseCategory: 'FS - 10' };
  const changes = { courseCategory: 'FS - 10' };
  assert.deepEqual(validateDealForm({ editing: true, form, changes, today: TODAY }), {});
});

test('validate (edit): ticking pitched without a date is an error', () => {
  const form = { pitched: true, pitchedDate: '' };
  assert.ok(validateDealForm({ editing: true, form, changes: { pitched: true, pitchedDate: null }, today: TODAY }).pitchedDate);
});
