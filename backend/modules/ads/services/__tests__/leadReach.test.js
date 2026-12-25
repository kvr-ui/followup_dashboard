const test = require('node:test');
const assert = require('node:assert/strict');

const {
  computeLeadReach,
  countCampaignPeople,
  renamedCampaigns,
  campaignOfWebLead,
  isMetaWebLead,
} = require('../leadReach');

const FROM = new Date('2026-10-31T18:30:00Z'); // 1 Nov 00:00 IST

const rows = [
  {
    actions: [
      { type: 'lead', value: 5 },
      { type: 'onsite_conversion.lead_grouped', value: 2 },
      { type: 'offsite_conversion.fb_pixel_lead', value: 3 },
    ],
  },
  // Raw Graph API shape, string values.
  { actions: [{ action_type: 'offsite_conversion.fb_pixel_lead', value: '4' }] },
];

test('splits Meta lead result into form and website halves', () => {
  const r = computeLeadReach({ rows, spend: 1000, metaLeads: 9, formLeads: [], webLeads: [], contacts: [], fromInstant: FROM });
  assert.deepEqual(r.reported, { total: 9, form: 2, website: 7 });
  assert.equal(r.cplBigin, null, 'no Bigin people -> no cost, not Infinity');
});

test('counts people by phone, and how many reached Bigin', () => {
  const r = computeLeadReach({
    rows,
    spend: 900,
    metaLeads: 9,
    formLeads: [{ phoneKey: '1111111111' }, { phoneKey: '1111111111' }, { phoneKey: '2222222222' }, { phoneKey: null }],
    webLeads: [
      { phoneKey: '1111111111', utmSource: 'META' }, // already counted as a form person
      { phoneKey: '3333333333', utmSource: 'ig' },
      { phoneKey: '4444444444', utmSource: 'google' }, // not Meta
      { phoneKey: '5555555555', utmSource: 'x', resolvedCampaignId: 'c1' },
    ],
    contacts: [
      { phoneKeys: ['1111111111'], createdTime: new Date('2026-11-05') },
      { phoneKeys: ['1111111111'], createdTime: new Date('2026-09-01') }, // earliest wins
      { phoneKeys: ['3333333333', '9999999999'], createdTime: new Date('2026-11-10') },
    ],
    rangeContacts: [
      { phoneKeys: ['3333333333'] },
      { phoneKeys: ['7777777777'] },
      { phoneKeys: [] },
    ],
    fromInstant: FROM,
  });
  assert.deepEqual(r.biginContacts, { total: 3, fromMeta: 1, fromGoogle: 0, other: 2 });
  // 1111 only has an older contact (the range list doesn't carry it); 3333 is in both.
  // 4444 (utm google) is a Google person, not yet in Bigin; 7777 is another source.
  assert.deepEqual(r.reconcile, { both: 1, duplicateContacts: 0, googleContacts: 0, otherSources: 2, alreadyInBigin: 1, createdAfter: 0 });
  assert.deepEqual(r.google, { people: 1, inBigin: 0, missing: 1, biginTags: [], spendConnected: false });
  assert.equal(r.reconcile.both + r.reconcile.duplicateContacts + r.reconcile.googleContacts + r.reconcile.otherSources, r.biginContacts.total);
  assert.equal(r.reconcile.both + r.reconcile.alreadyInBigin + r.reconcile.createdAfter, r.bigin.total);
  assert.deepEqual(r.people, { total: 4, form: 2, website: 2 });
  assert.deepEqual(r.bigin, { total: 2, new: 1, existing: 1, missing: 2 });
  assert.equal(r.cplBigin, 450);
});

test('Google Ads leads are split out of "other", and Meta wins a tie', () => {
  const r = computeLeadReach({
    rows: [],
    spend: 0,
    metaLeads: 0,
    formLeads: [{ phoneKey: '1000000001' }],
    webLeads: [
      { phoneKey: '1000000001', utmSource: 'google' }, // already a Meta person
      { phoneKey: '2000000002', utmSource: 'google_SL2' },
      { phoneKey: '3000000003', landingUrl: 'https://focasedu.com/x?gclid=abc' }, // no UTM, click id
    ],
    contacts: [
      { phoneKeys: ['1000000001'], createdTime: new Date('2026-11-02') },
      { phoneKeys: ['2000000002'], createdTime: new Date('2026-11-03') },
    ],
    rangeContacts: [
      { phoneKeys: ['1000000001'] },
      { phoneKeys: ['2000000002'], leadSource: 'F2F Class Mylapore' },
      { phoneKeys: ['9000000009'] },
    ],
    fromInstant: FROM,
  });
  assert.deepEqual(r.google, {
    people: 2,
    inBigin: 1,
    missing: 1,
    biginTags: [{ source: 'F2F Class Mylapore', count: 1 }],
    spendConnected: false,
  });
  assert.deepEqual(r.biginContacts, { total: 3, fromMeta: 1, fromGoogle: 1, other: 1 });
});

test('isMetaWebLead', () => {
  assert.equal(isMetaWebLead({ utmSource: ' Facebook ' }), true);
  assert.equal(isMetaWebLead({ utmSource: 'google' }), false);
  assert.equal(isMetaWebLead({ utmSource: 'google', resolvedCampaignId: 'c' }), true);
});

test('counts real people per campaign, and each person once in the total', () => {
  const r = countCampaignPeople(
    ['c1', 'c2', 'c3'],
    [
      { campaignId: 'c1', phoneKey: '1111111111' },
      { campaignId: 'c1', phoneKey: null }, // no phone -> not countable
      { campaignId: 'gone', phoneKey: '9999999999' }, // campaign not in the table
    ],
    [
      { resolvedCampaignId: 'c1', phoneKey: '1111111111' }, // form and website, same person
      { resolvedCampaignId: 'c1', phoneKey: '2222222222' },
      { resolvedCampaignId: 'c2', phoneKey: '2222222222' }, // also came through c2
      { resolvedCampaignId: null, phoneKey: '3333333333' }, // untagged
    ]
  );
  assert.deepEqual([...r.byCampaign], [['c1', 2], ['c2', 1], ['c3', 0]]);
  assert.equal(r.total, 2);
});

test('finds campaigns renamed with "| Up: DDMM", but never guesses between two', () => {
  const m = renamedCampaigns([
    { _id: 'a', name: 'Foundation x Focas Campaign 2509 | Up: 1411' },
    { _id: 'b', name: 'Mylapore 2411 | Awareness' }, // not a rename
    { _id: 'c', name: 'Twin' },
    { _id: 'd', name: 'Twin | Up: 0112' }, // "Twin" still exists
    { _id: 'e' },
  ]);
  assert.deepEqual([...m.values()], ['a']);
});

test('campaignOfWebLead: stored answer, then ad set, then tag, then renamed', () => {
  const known = {
    adsets: new Map([['s1', 'viaSet']]),
    tags: new Map([
      ['Late Sync', { campaignId: 'viaTag', resolvedBy: 'exact' }],
      ['Old Name', { campaignId: null, resolvedBy: null }],
      ['Triaged', { campaignId: null, resolvedBy: 'unmapped' }],
    ]),
    renamed: renamedCampaigns([
      { _id: 'viaRename', name: 'Old Name | Up: 1411' },
      { _id: 'x', name: 'Triaged | Up: 1411' },
    ]),
  };
  const of = (w) => campaignOfWebLead({ utmSource: 'META', ...w }, known);
  assert.equal(of({ resolvedCampaignId: 'stored', resolvedAdsetId: 's1' }), 'stored');
  assert.equal(of({ resolvedAdsetId: 's1', utmCampaign: 'Late Sync' }), 'viaSet');
  assert.equal(of({ utmCampaign: 'Late Sync' }), 'viaTag');
  assert.equal(of({ utmCampaign: 'old name' }), 'viaRename');
  assert.equal(of({ utmCampaign: 'Triaged' }), null);
  assert.equal(of({ utmCampaign: 'Old Name', resolvedBy: 'unmapped' }), null);
  assert.equal(of({ utmCampaign: 'Old Name', utmSource: 'google' }), null);
  assert.equal(of({}), null);
});

test('countCampaignPeople ignores test numbers and copes with nothing to count', () => {
  const r = countCampaignPeople(
    ['c1'],
    [{ campaignId: 'c1', phoneKey: '9999999999' }],
    [{ resolvedCampaignId: 'c1', phoneKey: '9876543210' }, { resolvedCampaignId: 'c1', phoneKey: '' }]
  );
  assert.deepEqual([...r.byCampaign], [['c1', 0]]);
  assert.equal(r.total, 0);
  const none = countCampaignPeople([], [], []);
  assert.equal(none.byCampaign.size, 0);
  assert.equal(none.total, 0);
});
