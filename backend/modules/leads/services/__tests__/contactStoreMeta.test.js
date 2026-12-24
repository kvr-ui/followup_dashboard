// The Bigin -> Contact mirror must never wipe a campaign filled from the Meta
// lead, and must still take a real LeadChain stamp.
const test = require('node:test');
const assert = require('node:assert/strict');

const Contact = require('../../models/Contact');
let lastUpdate = null;
Contact.findOneAndUpdate = (filter, update) => {
  lastUpdate = { filter, update };
  return { lean: () => Promise.resolve({ ...filter, ...update.$set }) };
};

const { fromBiginRecord, upsertContact, normalizeContactPayload, CONTACT_FIELDS } = require('../contactStore');

const rec = (extra) => ({
  id: '1190292000001354787',
  Full_Name: 'Gulshan Kumar',
  Phone: '+917481845578',
  Owner: { name: 'Nithish Gv', email: 'N@x.com', id: '42' },
  Created_Time: '2026-12-10T09:46:13+05:30',
  ...extra,
});

test('Social_Lead_ID is read into metaLeadId; non-numeric junk is ignored', () => {
  assert.equal(fromBiginRecord(rec({ leadchain2__Social_Lead_ID: '1703754835098424' })).metaLeadId, '1703754835098424');
  assert.equal(fromBiginRecord(rec({ leadchain2__Social_Lead_ID: 'abc' })).metaLeadId, null);
  assert.equal(fromBiginRecord(rec({})).metaLeadId, null);
  assert.ok(CONTACT_FIELDS.split(',').includes('leadchain2__Social_Lead_ID'), 'list reads must ask for the field');
});

test('a real country / note in the reused fields is not taken as a Meta id', () => {
  const doc = fromBiginRecord(rec({ Mailing_Country: 'India', Description: 'call after 6pm' }));
  assert.equal(doc.metaCampaignId, null);
  assert.equal(doc.metaAdsetId, null);
});

test('a Bigin edit with no campaign does NOT blank the stored campaign', async () => {
  await upsertContact(fromBiginRecord(rec({})), 'webhook');
  const set = lastUpdate.update.$set;
  assert.ok(!('metaCampaignId' in set), 'metaCampaignId must not be $set to null');
  assert.ok(!('metaAdsetId' in set));
  assert.ok(!('metaLeadId' in set));
  assert.ok(!('metaCampaignFrom' in set), 'the "filled from" marker must survive too');
  assert.equal(set.name, 'Gulshan Kumar', 'other fields still update');
});

test('a real LeadChain stamp is written and marks the ids as LeadChain\'s', async () => {
  await upsertContact(
    fromBiginRecord(rec({ Mailing_Country: '120252554906290598', Description: '120252554906300598' })),
    'webhook'
  );
  const set = lastUpdate.update.$set;
  assert.equal(set.metaCampaignId, '120252554906290598');
  assert.equal(set.metaAdsetId, '120252554906300598');
  assert.equal(set.metaCampaignFrom, null);
});

test('a campaign stamp without an ad set keeps the stored ad set', async () => {
  await upsertContact(fromBiginRecord(rec({ Mailing_Country: '120252554906290598' })), 'poll');
  const set = lastUpdate.update.$set;
  assert.equal(set.metaCampaignId, '120252554906290598');
  assert.ok(!('metaAdsetId' in set));
});

test('webhook payload spellings of the Social Lead id are accepted', () => {
  assert.equal(normalizeContactPayload({ id: '1', Social_Lead_ID: '123456789' }).leadchain2__Social_Lead_ID, '123456789');
  assert.equal(
    normalizeContactPayload({ id: '1', leadchain2__Social_Lead_ID: '987654321' }).leadchain2__Social_Lead_ID,
    '987654321'
  );
});

test('Campaign_Name is asked for and stored', () => {
  assert.ok(CONTACT_FIELDS.split(',').includes('Campaign_Name'));
  assert.equal(fromBiginRecord(rec({ Campaign_Name: ' Foundation 1311 ' })).campaignName, 'Foundation 1311');
  assert.equal(fromBiginRecord(rec({})).campaignName, null);
});

test('the lead list falls back to the Bigin campaign name', () => {
  const { groupLeads } = require('../leadList');
  const contact = { phoneKeys: ['9000000001'], name: 'A', campaignName: 'Foundation 1311', createdTime: new Date() };
  const base = { tasks: [], webLeads: [], metaLeads: [], deals: [], calls: [], campaigns: [{ _id: 'c1', name: 'From form' }] };
  assert.equal(groupLeads({ ...base, contacts: [contact] })[0].campaign, 'Foundation 1311');
  const metaLeads = [{ _id: 'L', phoneKey: '9000000001', campaignId: 'c1', createdTime: '2026-12-10T07:47:46+0000' }];
  assert.equal(groupLeads({ ...base, metaLeads, contacts: [contact] })[0].campaign, 'From form');
});
