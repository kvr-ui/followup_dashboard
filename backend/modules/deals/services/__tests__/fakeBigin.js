// Test double for everything the deal form touches outside this process:
// Bigin (through the shared zoho client) and the Mongo models. Not a *.test.js
// file, so `npm test` loads it only through the tests that require it.
//
// Every stub is installed on the shared module objects, which the services
// read at CALL time — so a test can reshape Bigin or the database between calls.

const zoho = require('../../../../services/zoho');
const Task = require('../../../../models/Task');
const Deal = require('../../../calls/models/Deal');
const Call = require('../../../calls/models/Call');
const Contact = require('../../../leads/models/Contact');
const journeyCache = require('../../../calls/services/journeyCache');

/** A mongoose-query lookalike: .sort() / .lean() chain, awaitable either way. */
function query(rows) {
  const q = {
    sort: () => q,
    lean: () => Promise.resolve(rows),
    then: (ok, ko) => Promise.resolve(rows).then(ok, ko),
  };
  return q;
}

const PICK = (...vals) => vals.map((v) => ({ display_value: v, actual_value: v }));

/** Bigin as it looks in this account: three pipelines, pitch fields on Deals. */
function defaultBigin() {
  return {
    fields: [
      { api_name: 'Deal_Name', field_label: 'Deal Name', data_type: 'text' },
      { api_name: 'Stage', field_label: 'Stage', data_type: 'picklist', pick_list_values: PICK('-None-', 'Module Stage') },
      { api_name: 'Pitched', field_label: 'Pitched', data_type: 'boolean' },
      { api_name: 'Pitched_Date', field_label: 'Pitched Date', data_type: 'date' },
      {
        api_name: 'Course_Category',
        field_label: 'Course Category',
        data_type: 'picklist',
        pick_list_values: PICK('-None-', 'F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12'),
      },
    ],
    layouts: [
      { id: 'L1', name: 'Sales Pipeline', sections: [{ fields: [{ api_name: 'Stage', pick_list_values: PICK('Wrong Stage') }] }] },
      { id: 'L2', name: 'Sale', sections: [{ fields: [{ api_name: 'Stage', pick_list_values: PICK('New', 'Pitched', 'Closed with Sale', 'Closed without Sale') }] }] },
      { id: 'L3', name: 'SAYL', sections: [] },
    ],
    users: [
      { id: 'U-REP', email: 'Rep@Focas.com' },
      { id: 'U-OTHER', email: 'other@focas.com' },
      { id: 'U-BOSS', email: 'boss@focas.com' },
    ],
    fieldsFail: false,
    layoutsFail: false,
    usersFail: false,
    // What a create/update answers; a function gets the record.
    writeResult: (record) => ({ ok: true, id: record.id || 'NEW1' }),
    // Record reads (GET /Deals/:id): id -> record, or null for "not found".
    records: {},
    // Ids deleted in Bigin: a read answers 204 (ok, empty body), as Bigin does.
    deleted: [],
  };
}

function install() {
  const state = {
    bigin: defaultBigin(),
    db: { tasks: [], deals: [], calls: [], contacts: [], dealById: {} },
    writes: [], // { method, module, record }
    gets: [], // every apiGet path
    upserts: [], // documents dealStore wrote
  };

  zoho.isConfigured = () => true;
  zoho.apiGet = async (path) => {
    state.gets.push(path);
    const b = state.bigin;
    if (path.startsWith('/settings/fields')) return b.fieldsFail ? { ok: false, error: 'fields down' } : { ok: true, json: { fields: b.fields } };
    if (path.startsWith('/settings/layouts')) return b.layoutsFail ? { ok: false, error: 'layouts down' } : { ok: true, json: { layouts: b.layouts } };
    if (path.startsWith('/users')) return b.usersFail ? { ok: false, error: 'users down' } : { ok: true, json: { users: b.users } };
    const m = /^\/Deals\/(\w+)$/.exec(path);
    if (m) {
      if (b.deleted.includes(m[1])) return { ok: true, json: {} };
      const rec = b.records[m[1]];
      return rec ? { ok: true, json: { data: [rec] } } : { ok: false, error: 'not found' };
    }
    return { ok: true, json: {} };
  };
  const write = (method) => async (module, a, b) => {
    const record = method === 'POST' ? a : { ...b, id: String(a) };
    state.writes.push({ method, module, record });
    return state.bigin.writeResult(record);
  };
  zoho.createRecord = write('POST');
  zoho.updateRecord = write('PUT');
  zoho.getContact = async () => ({ ok: true, name: 'Contact', phone: '+919164370691', leadSource: 'ig' });

  Task.find = () => query(state.db.tasks);
  Task.findOne = () => query(state.db.tasks[0] || null);
  Deal.find = () => query(state.db.deals);
  // By id (the edit path) or by owner (the owner resolver's mirror lookup).
  const byOwner = (rows, filter) =>
    rows.find((r) => r.ownerEmail === filter.ownerEmail && r.ownerId) || null;
  Deal.findOne = (filter) =>
    query(filter.zohoId ? state.db.dealById[filter.zohoId] || null : byOwner(state.db.deals, filter));
  Contact.findOne = (filter) => query(byOwner(state.db.contacts, filter));
  Deal.findOneAndUpdate = async (filter, doc) => {
    state.upserts.push(doc);
    return { ...doc, outcome: doc.outcome };
  };
  Call.find = () => query(state.db.calls);
  Contact.find = () => query(state.db.contacts);
  journeyCache.invalidate = () => {};

  state.reset = () => {
    state.bigin = defaultBigin();
    state.db = { tasks: [], deals: [], calls: [], contacts: [], dealById: {} };
    state.writes.length = 0;
    state.gets.length = 0;
    state.upserts.length = 0;
  };
  return state;
}

// Users as auth's User.findById would return them.
const USERS = {
  rep: { _id: 'u1', role: 'sales', ownerEmail: 'rep@focas.com', name: 'Rep' },
  other: { _id: 'u2', role: 'sales', ownerEmail: 'other@focas.com', name: 'Other' },
  noEmail: { _id: 'u3', role: 'sales', ownerEmail: null, name: 'No Email' },
  admin: { _id: 'u4', role: 'admin', email: 'boss@focas.com', name: 'Boss' },
  ghost: { _id: 'u5', role: 'sales', ownerEmail: 'left@focas.com', name: 'Left' },
};

/** A lead that `rep` owns through a Bigin contact. */
function repLead(state, { contactId = 'C1', owner = 'rep@focas.com' } = {}) {
  state.db.contacts = [{ zohoId: contactId, ownerEmail: owner }];
}

module.exports = { install, query, USERS, repLead, PICK };
