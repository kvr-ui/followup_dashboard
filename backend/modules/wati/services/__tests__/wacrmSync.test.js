const test = require('node:test');
const assert = require('node:assert/strict');

process.env.WHATSAPP_PROVIDER = 'wacrm';
const { normaliseChat } = require('../wacrmNormalise');
const { mergeItems } = require('../mergeItems');
const WatiChat = require('../../models/WatiChat');
const wacrm = require('../../../../services/wacrm');
const { syncPhone } = require('../watiSync');
const { analyseChat } = require('../../../calls/services/repLifecycle');

const msg = (id, sender_type, over = {}) => ({
  id, sender_type, content_type: 'text', content_text: id, template_name: null, status: 'sent',
  created_at: '2026-12-20T10:00:00Z', ...over,
});

test('CRM messages: senders, templates, media, failed sends, order', () => {
  const messages = [
    msg('late', 'agent', { created_at: '2026-12-20T11:00:00Z' }),
    msg('hi', 'customer'),
    msg('hi', 'customer'),
    msg('menu', 'bot', { content_type: 'interactive' }),
    msg('offer', 'bot', { content_type: 'template', template_name: 'kit' }),
    msg('pic', 'customer', { content_type: 'image', content_text: null }),
    msg('lost', 'agent', { status: 'failed' }),
    msg('drip', 'agent', { sent_via_api: true, created_at: '2026-12-20T12:00:00Z' }),
  ];
  const items = normaliseChat({ messages, runs: [] });
  assert.deepEqual(
    items.map((i) => [i.kind, i.text, i.name]),
    [['lead', 'hi', undefined], ['bot', 'menu', undefined], ['template', 'offer', 'kit'], ['lead', '[image]', undefined], ['rep', 'late', undefined], ['auto', 'drip', undefined]]
  );
  assert.ok(items.every((i) => i.source === 'wacrm'));
});

test('CRM chatbot runs: Rep Lifecycle sees the start, the answers and the end', () => {
  const run = (status, ended_at) => ({ chatbot_name: 'Onboarding', status, started_at: '2026-12-20T10:00:00Z', ended_at });
  const messages = [
    msg('Which level?', 'bot'),
    msg('Inter', 'customer', { created_at: '2026-12-20T10:01:00Z' }),
    msg('What is the fee?', 'customer', { created_at: '2026-12-20T10:03:00Z' }),
  ];
  const facts = (r) =>
    analyseChat(normaliseChat({ messages, runs: [r] }), new Date('2026-12-20T09:00:00Z'), new Date('2026-12-21T00:00:00Z'));

  const done = facts(run('completed', '2026-12-20T10:02:00Z'));
  assert.deepEqual(
    [done.bot, done.botFlow, done.botAnswers, done.firstEnquiry, done.firstMover],
    ['completed', 'Onboarding', 1, 'What is the fee?', 'us']
  );
  assert.equal(facts(run('handed_off', '2026-12-20T10:02:00Z')).bot, 'completed');
  assert.equal(facts(run('timed_out', '2026-12-20T10:02:00Z')).bot, 'unfinished');
  assert.equal(facts(run('active', null)).bot, 'unfinished');
});

const at = (s) => new Date(`2026-12-20T10:00:${s}Z`);

test('merge: replaces its own provider, keeps the other, drops doubles', () => {
  const old = { at: at('00'), kind: 'lead', text: 'old' };
  const both = { at: at('10'), kind: 'lead', text: 'both' };
  const crmBoth = { at: at('12'), kind: 'lead', text: 'both', source: 'wacrm' };
  const stale = { at: at('20'), kind: 'rep', text: 'stale', source: 'wacrm' };
  assert.deepEqual(mergeItems([old, both, stale], [crmBoth], 'wacrm'), [old, crmBoth]);
  assert.deepEqual(mergeItems([old, crmBoth], [], 'wacrm'), [old]);
  assert.deepEqual(mergeItems([old, crmBoth], [old], 'wati'), [old, crmBoth]);
});

test('a CRM sync never loses the saved WATI chat', async (t) => {
  const old = { at: new Date('2025-01-01'), kind: 'lead', text: 'from WATI' };
  let messages = [];
  let stored;
  t.mock.method(wacrm, 'getChat', async () => ({ messages, runs: [] }));
  t.mock.method(WatiChat, 'findOne', () => ({ lean: async () => ({ items: [old] }) }));
  t.mock.method(WatiChat, 'updateOne', async (_q, u) => { stored = u.$set.items; });

  assert.equal(await syncPhone('9000000001'), 0);
  assert.deepEqual(stored, [old]);

  messages = [msg('new', 'customer', { created_at: new Date().toISOString() })];
  assert.equal(await syncPhone('9000000001'), 1);
  assert.deepEqual(stored.map((i) => i.text), ['from WATI', 'new']);
});
