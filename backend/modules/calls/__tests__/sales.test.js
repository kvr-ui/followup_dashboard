// GET /api/sales: who sees which won deals.
const test = require('node:test');
const assert = require('node:assert/strict');

const Deal = require('../models/Deal');
const { listSales } = require('../controllers/salesController');

const ROWS = [
  { zohoId: '1', name: 'A', ownerEmail: 'a@x.com', closingDate: '2026-12-02', amount: 45000, products: [{ name: 'CA Inter' }] },
  { zohoId: '2', name: 'B', ownerEmail: 'b@x.com', amount: undefined },
];

async function run(user, query = {}) {
  let filter = null;
  Deal.find = (f) => {
    filter = f;
    const chain = { sort: () => chain, lean: async () => ROWS };
    return chain;
  };
  let body;
  const res = { json: (b) => { body = b; }, status: () => res };
  await listSales({ user, query }, res);
  return { filter, body };
}

test('an admin gets every won deal, or one rep with ?owner=', async () => {
  const all = await run({ role: 'admin' });
  assert.deepEqual(all.filter, { outcome: 'won' });
  assert.equal(all.body.count, 2);
  assert.equal(all.body.totalValue, 45000);
  assert.deepEqual(all.body.data[0].products, ['CA Inter']);
  assert.equal(all.body.data[1].closingDate, null);
  assert.deepEqual((await run({ role: 'admin' }, { owner: 'A@x.com' })).filter, { ownerEmail: 'a@x.com', outcome: 'won' });
});

test('a rep gets only their own, whatever ?owner= says', async () => {
  const r = await run({ role: 'sales', ownerEmail: 'A@x.com' }, { owner: 'b@x.com' });
  assert.deepEqual(r.filter, { ownerEmail: 'a@x.com', outcome: 'won' });
});

test('a rep with no owner email gets nothing, and Mongo is not asked', async () => {
  const r = await run({ role: 'sales' });
  assert.equal(r.filter, null);
  assert.deepEqual(r.body, { success: true, count: 0, totalValue: 0, data: [] });
});
