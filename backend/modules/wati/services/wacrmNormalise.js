// A FOCAS CRM (wacrm) chat -> the WatiChat item shape. No I/O.
//
// The CRM says who sent a message with sender_type: customer, bot (chatbots,
// automations, campaigns) or agent: a person, unless sent_via_api says it was
// another app. Chatbot starts and ends come separately, as runs.

const { toDate } = require('../../../utils/dates');

const TEXT_MAX = 500;
const KINDS = { customer: 'lead', bot: 'bot', agent: 'rep' };
const PLAIN = new Set(['text', 'interactive']);

// Handing the lead to a person is a chatbot's planned end; stopped, failed or timed
// out is not. WATI's words, which Rep Lifecycle reads.
const FINISHED = new Set(['completed', 'handed_off']);

/** One chatbot run -> its started and, once over, ended / expired items. */
function normaliseRun(run) {
  const event = (at, state) => ({
    at: toDate(at),
    kind: 'flow',
    state,
    name: run.chatbot_name || null,
    text: null,
    source: 'wacrm',
  });
  return [
    event(run.started_at, 'started'),
    run.ended_at && event(run.ended_at, FINISHED.has(run.status) ? 'ended' : 'expired'),
  ].filter((e) => e && e.at);
}

/** One CRM message -> a WatiChat item, or null for something we don't keep. */
function normaliseMessage(m) {
  const at = toDate(m.created_at);
  const kind = m.sender_type === 'agent' && m.sent_via_api ? 'auto' : KINDS[m.sender_type];
  // A failed send never reached the lead.
  if (!at || !kind || m.status === 'failed') return null;
  const body = m.content_text || '';
  if (m.template_name || m.content_type === 'template') {
    return { at, kind: 'template', text: body.slice(0, TEXT_MAX) || null, name: m.template_name || null, source: 'wacrm' };
  }
  const text = PLAIN.has(m.content_type) ? body : `[${m.content_type || 'media'}]${body ? ` ${body}` : ''}`;
  return { at, kind, text: text.slice(0, TEXT_MAX) || null, source: 'wacrm' };
}

/** Messages and runs in any order -> items oldest first. */
function normaliseChat({ messages, runs }) {
  const unique = [...new Map(messages.map((m) => [m.id, m])).values()];
  // Runs first: a chatbot starts before the message it sends in the same instant.
  return [...runs.flatMap(normaliseRun), ...unique.map(normaliseMessage).filter(Boolean)]
    .sort((a, b) => a.at - b.at);
}

module.exports = { normaliseChat };
