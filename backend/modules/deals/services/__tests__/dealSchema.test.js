// The real Deal schema (no database): what dealStore writes must survive
// Mongoose's casting. An update naming a field the schema lacks is SILENTLY
// dropped in strict mode — this is the test that would catch that.

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const Deal = require('../../../calls/models/Deal');

const doc = {
  zohoId: '1190292000001400001',
  name: 'Aparna — FS 11',
  stage: 'New',
  outcome: 'open',
  pitched: true,
  pitchedDate: '2026-12-09',
  courseCategory: 'FS - 11',
  source: 'dashboard',
};

test('the pitch fields exist on the schema with the right types', () => {
  assert.equal(Deal.schema.path('pitched').instance, 'Boolean');
  assert.equal(Deal.schema.path('pitchedDate').instance, 'String');
  assert.equal(Deal.schema.path('courseCategory').instance, 'String');
});

test('a dashboard-created deal validates (source "dashboard" is allowed)', () => {
  assert.equal(new Deal(doc).validateSync(), undefined);
});

test('an unknown source is still refused', () => {
  const err = new Deal({ ...doc, source: 'somewhere' }).validateSync();
  assert.ok(err && err.errors.source);
});

test('pitch defaults are null (unknown), not false', () => {
  const d = new Deal({ zohoId: '1' });
  assert.equal(d.pitched, null);
  assert.equal(d.pitchedDate, null);
  assert.equal(d.courseCategory, null);
});

test('the update dealStore sends keeps every pitch field after casting (strict mode)', () => {
  const q = Deal.findOneAndUpdate({ zohoId: doc.zohoId }, doc, { upsert: true, new: true });
  const cast = q._castUpdate(q._update);
  const set = cast.$set || cast;
  for (const k of ['pitched', 'pitchedDate', 'courseCategory', 'source']) {
    assert.deepEqual(set[k], doc[k], k);
  }
});

test('a null pitch (unticked) casts to null, not dropped', () => {
  const q = Deal.findOneAndUpdate({ zohoId: '1' }, { pitched: false, pitchedDate: null, courseCategory: null });
  const set = q._castUpdate(q._update);
  const s = set.$set || set;
  assert.equal(s.pitched, false);
  assert.equal(s.pitchedDate, null);
  assert.equal(s.courseCategory, null);
});

test('courseCategory is indexed (reports group on it)', () => {
  const indexed = Deal.schema.indexes().some(([spec]) => spec.courseCategory === 1) ||
    Deal.schema.path('courseCategory').options.index === true;
  assert.ok(indexed);
});

test.after(() => mongoose.disconnect());
