const test = require('node:test');
const assert = require('node:assert/strict');

process.env.WACRM_API_URL = 'https://crm.test/';
process.env.WACRM_API_KEY = 'k';
process.env.WACRM_READ_GAP_MS = '1';
const wacrm = require('../wacrm');

const TEMPLATES = [
  { name: 'pay', language: 'en', category: 'Utility', body: '', variables: [] },
  {
    name: 'pay', language: 'ta', category: 'Utility', body: '',
    variables: [
      { in: 'header', name: '1' },
      { in: 'body', name: '1' },
      { in: 'button', index: 1, text: 'Pay' },
    ],
  },
];

/** Answer each call from `handler(path, init)`, which returns [status, json]. */
function stubFetch(t, handler) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = url.replace('https://crm.test/api/v1', '');
    calls.push({ path, init });
    const [status, json] = handler(path, init);
    return new Response(JSON.stringify(json), { status });
  });
  return calls;
}

test('templates come in the shape the composer uses', async (t) => {
  const calls = stubFetch(t, () => [200, { data: TEMPLATES }]);
  const { ok, templates } = await wacrm.getTemplates();
  assert.equal(ok, true);
  assert.deepEqual(templates[1], {
    name: 'pay', category: 'Utility', language: 'ta', params: ['header:1', '1', 'button 2:Pay'],
  });
  assert.equal(calls[0].init.headers.Authorization, 'Bearer k');
});

test('a send picks the language and puts each value in its place', async (t) => {
  const calls = stubFetch(t, (path) => (path === '/templates' ? [200, { data: TEMPLATES }] : [201, { data: {} }]));
  const values = [{ name: '1', value: 'Ravi' }, { name: 'header:1', value: 'A12' }, { name: 'button 2:Pay', value: 'x9' }];
  const result = await wacrm.sendTemplate('9000000001', 'pay', values, { language: 'ta' });
  assert.equal(result.ok, true);
  assert.equal(result.number, '919000000001');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    to: '+919000000001',
    type: 'template',
    template: { name: 'pay', language: 'ta', params: { headerText: 'A12', body: { 1: 'Ravi' }, buttonParams: { 1: 'x9' } } },
  });
});

test('nothing is sent when a value is missing or the template is unknown', async (t) => {
  const calls = stubFetch(t, () => [200, { data: TEMPLATES }]);
  assert.match((await wacrm.sendTemplate('9000000001', 'pay', [], { language: 'ta' })).error, /Fill in "header:1"/);
  assert.match((await wacrm.sendTemplate('9000000001', 'gone', [])).error, /not approved/);
  assert.ok(calls.every((c) => c.path === '/templates'));
});

test('a refusal keeps the CRM reason; no answer warns against resending', async (t) => {
  let send = () => [402, { error: { code: 'insufficient_wallet_balance', message: 'Insufficient wallet balance' } }];
  stubFetch(t, (path) => (path === '/templates' ? [200, { data: TEMPLATES }] : send()));
  assert.equal((await wacrm.sendTemplate('9000000001', 'pay')).error, 'Insufficient wallet balance');
  send = () => { throw new Error('socket hang up'); };
  assert.match((await wacrm.sendTemplate('9000000001', 'pay')).error, /Check the chat before sending again/);
});

test('chat: exact number only, every page back to the cutoff', async (t) => {
  const calls = stubFetch(t, (path) => {
    if (path.startsWith('/contacts')) {
      return [200, { data: [{ id: 'c1', phone: '919000000001' }, { id: 'c2', phone: '449000000001' }] }];
    }
    if (path.startsWith('/conversations?')) return [200, { data: [{ id: 'v1' }] }];
    if (path.endsWith('/chatbot-runs')) return [200, { data: [{ id: 'r1' }] }];
    if (path.includes('cursor=next')) return [200, { data: [{ id: 'm1', created_at: '2026-01-01T00:00:00Z' }], meta: { next_cursor: 'more' } }];
    return [200, { data: [{ id: 'm2', created_at: '2026-12-01T00:00:00Z' }], meta: { next_cursor: 'next' } }];
  });
  const { messages, runs } = await wacrm.getChat('9000000001', { since: Date.parse('2026-06-01') });
  assert.deepEqual(messages.map((m) => m.id), ['m2', 'm1']);
  assert.deepEqual(runs.map((r) => r.id), ['r1']);
  assert.equal(calls.filter((c) => c.path.startsWith('/conversations?')).length, 1);
  assert.equal(calls.length, 5);
});

test('chat: a rate limit is thrown with its status', async (t) => {
  stubFetch(t, () => [429, { error: { code: 'rate_limited', message: 'Rate limit exceeded' } }]);
  await assert.rejects(wacrm.getChat('9000000001'), { status: 429 });
});
