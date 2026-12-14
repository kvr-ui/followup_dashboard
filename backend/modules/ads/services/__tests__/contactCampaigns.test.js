const test = require('node:test');
const assert = require('node:assert/strict');
const { matchLead } = require('../contactCampaigns');

const lead = (id, phoneKey, createdTime, campaignId = 'c1') => ({ _id: id, phoneKey, createdTime, campaignId });

function index(leads) {
  const byId = new Map();
  const byPhone = new Map();
  for (const l of leads) {
    byId.set(l._id, l);
    if (!byPhone.has(l.phoneKey)) byPhone.set(l.phoneKey, []);
    byPhone.get(l.phoneKey).push(l);
  }
  return [byId, byPhone];
}

test('the Social_Lead_ID wins over a closer phone match', () => {
  const [byId, byPhone] = index([
    lead('L1', '9000000001', '2026-12-01T10:00:00+0000', 'cA'),
    lead('L2', '9000000001', '2026-12-10T10:00:00+0000', 'cB'),
  ]);
  const contact = { metaLeadId: 'L1', phoneKeys: ['9000000001'], createdTime: new Date('2026-12-10T10:05:00Z') };
  assert.equal(matchLead(contact, byId, byPhone)._id, 'L1');
});

test('by phone, the submission nearest the contact creation is taken', () => {
  const [byId, byPhone] = index([
    lead('old', '9000000002', '2026-12-05T10:00:00+0000'),
    lead('near', '9000000002', '2026-12-10T09:58:00+0000'),
  ]);
  const contact = { phoneKeys: ['9000000002'], createdTime: new Date('2026-12-10T10:00:00Z') };
  assert.equal(matchLead(contact, byId, byPhone)._id, 'near');
});

test('a submission outside the window is not a match', () => {
  const [byId, byPhone] = index([
    lead('tooOld', '9000000003', '2026-11-01T10:00:00+0000'),
    lead('tooLate', '9000000003', '2026-12-15T10:00:00+0000'),
  ]);
  const contact = { phoneKeys: ['9000000003'], createdTime: new Date('2026-12-10T10:00:00Z') };
  assert.equal(matchLead(contact, byId, byPhone), null);
});

test('an unknown Social_Lead_ID falls back to the phone', () => {
  const [byId, byPhone] = index([lead('L9', '9000000004', '2026-12-10T10:00:00+0000')]);
  const contact = { metaLeadId: 'missing', phoneKeys: ['9000000004'], createdTime: new Date('2026-12-10T10:01:00Z') };
  assert.equal(matchLead(contact, byId, byPhone)._id, 'L9');
});

test('window edges: exactly 7 days before and 1 day after match; a minute past does not', () => {
  const { MAX_BEFORE_MS, MAX_AFTER_MS } = require('../contactCampaigns');
  const created = new Date('2026-12-10T10:00:00Z');
  const at = (ms) => new Date(created.getTime() + ms).toISOString();
  const minute = 60 * 1000;
  for (const [offset, expected] of [
    [-MAX_BEFORE_MS, true],
    [-MAX_BEFORE_MS - minute, false],
    [MAX_AFTER_MS, true],
    [MAX_AFTER_MS + minute, false],
  ]) {
    const [byId, byPhone] = index([lead('E', '9000000006', at(offset))]);
    const got = matchLead({ phoneKeys: ['9000000006'], createdTime: created }, byId, byPhone);
    assert.equal(Boolean(got), expected, `offset ${offset}`);
  }
});

test('a contact with two numbers matches a lead on either', () => {
  const [byId, byPhone] = index([lead('M', '9000000008', '2026-12-10T10:00:00+0000')]);
  const contact = { phoneKeys: ['9000000007', '9000000008'], createdTime: new Date('2026-12-10T10:05:00Z') };
  assert.equal(matchLead(contact, byId, byPhone)._id, 'M');
});

test('a lead with an unparseable date is skipped, not matched', () => {
  const [byId, byPhone] = index([lead('X', '9000000009', 'garbage')]);
  assert.equal(matchLead({ phoneKeys: ['9000000009'], createdTime: new Date() }, byId, byPhone), null);
});

test('no phone and no creation time: no match', () => {
  const [byId, byPhone] = index([lead('L1', '9000000005', '2026-12-10T10:00:00+0000')]);
  assert.equal(matchLead({ phoneKeys: [], createdTime: new Date() }, byId, byPhone), null);
  assert.equal(matchLead({ phoneKeys: ['9000000005'], createdTime: null }, byId, byPhone), null);
});
