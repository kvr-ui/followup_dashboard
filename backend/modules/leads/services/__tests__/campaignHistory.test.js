const test = require('node:test');
const assert = require('node:assert/strict');
const { campaignHistory, mergeForms } = require('../leadProfile');

const meta = (o) => ({ kind: 'meta', lead: o, at: o.createdTime });
const web = (o) => ({ kind: 'web', lead: o, at: o.createdAt });

test('no forms, null, or forms with no campaign: empty history', () => {
  assert.deepEqual(campaignHistory([]), []);
  assert.deepEqual(campaignHistory(null), []);
  assert.deepEqual(campaignHistory(undefined), []);
  assert.deepEqual(
    campaignHistory([
      web({ createdAt: new Date('2026-12-01'), utmCampaign: '   ' }),
      meta({ createdTime: '2026-12-02T10:00:00+0000', campaignId: null, campaignName: null }),
      { kind: 'web', lead: null, at: null },
    ]),
    []
  );
});

test('one campaign is one entry — not a returning lead', () => {
  const h = campaignHistory([meta({ createdTime: '2026-12-10T07:47:46+0000', campaignId: 'c1', campaignName: 'Foundation 1311' })]);
  assert.equal(h.length, 1);
  assert.equal(h[0].name, 'Foundation 1311');
  assert.equal(h[0].forms, 1);
  // Meta's "+0000" offset (no colon) must parse to a real Date.
  assert.ok(h[0].lastAt instanceof Date);
  assert.equal(h[0].lastAt.toISOString(), '2026-12-10T07:47:46.000Z');
});

test('the same campaign twice groups into one entry with first/last dates', () => {
  const h = campaignHistory([
    meta({ createdTime: '2026-12-10T10:00:00+0000', campaignId: 'c1', campaignName: 'A' }),
    meta({ createdTime: '2026-11-01T10:00:00+0000', campaignId: 'c1', campaignName: 'A' }),
  ]);
  assert.equal(h.length, 1);
  assert.equal(h[0].forms, 2);
  assert.equal(h[0].firstAt.toISOString(), '2026-11-01T10:00:00.000Z');
  assert.equal(h[0].lastAt.toISOString(), '2026-12-10T10:00:00.000Z');
});

test('a returning lead from two campaigns: two entries, newest first', () => {
  const h = campaignHistory([
    meta({ createdTime: '2026-11-01T10:00:00+0000', campaignId: 'old', campaignName: 'Old campaign' }),
    web({ createdAt: new Date('2026-12-11T09:49:00Z'), utmCampaign: 'Foundation x Focas Campaign 2809' }),
  ]);
  assert.deepEqual(h.map((c) => c.name), ['Foundation x Focas Campaign 2809', 'Old campaign']);
  assert.equal(h[0].source, 'web');
  assert.equal(h[1].source, 'meta');
});

test('a web fill resolved to a Meta campaign groups with that campaign\'s Meta form', () => {
  const h = campaignHistory([
    meta({ createdTime: '2026-12-01T10:00:00+0000', campaignId: 'c9', campaignName: 'Camp 9' }),
    web({ createdAt: new Date('2026-12-05T10:00:00Z'), utmCampaign: 'camp-9-utm', resolvedCampaignId: 'c9' }),
  ]);
  assert.equal(h.length, 1);
  assert.equal(h[0].forms, 2);
  assert.equal(h[0].source, 'web', 'source follows the newest submission');
  assert.equal(h[0].name, 'Camp 9', 'the first name seen is kept');
});

test('unresolved utm names group case- and space-insensitively', () => {
  const h = campaignHistory([
    web({ createdAt: new Date('2026-12-01'), utmCampaign: 'Diwali Offer' }),
    web({ createdAt: new Date('2026-12-02'), utmCampaign: '  diwali offer ' }),
  ]);
  assert.equal(h.length, 1);
  assert.equal(h[0].forms, 2);
});

test('an id-only entry picks up a name from a later form', () => {
  const h = campaignHistory([
    meta({ createdTime: '2026-12-01T10:00:00+0000', campaignId: 'c1', campaignName: null }),
    meta({ createdTime: '2026-12-02T10:00:00+0000', campaignId: 'c1', campaignName: 'Named later' }),
  ]);
  assert.equal(h[0].name, 'Named later');
  assert.equal(h[0].id, 'c1');
});

test('missing or garbage dates never throw and sort last', () => {
  const h = campaignHistory([
    meta({ createdTime: 'not a date', campaignId: 'x', campaignName: 'No date' }),
    meta({ createdTime: '2026-12-02T10:00:00+0000', campaignId: 'y', campaignName: 'Dated' }),
  ]);
  assert.deepEqual(h.map((c) => c.name), ['Dated', 'No date']);
  assert.equal(h[1].lastAt, null);
});

test('works on mergeForms output (the shape the profile passes)', () => {
  const forms = mergeForms(
    [{ _id: 'w', createdAt: new Date('2026-12-11T09:00:00Z'), utmCampaign: 'Web camp' }],
    [{ _id: 'm', createdTime: '2026-12-01T09:00:00+0000', campaignId: 'c', campaignName: 'Meta camp' }]
  );
  assert.deepEqual(campaignHistory(forms).map((c) => c.name), ['Web camp', 'Meta camp']);
});
