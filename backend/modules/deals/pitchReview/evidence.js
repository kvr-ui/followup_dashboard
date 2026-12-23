// What the reviewer gets to read about one pitched deal.
//
// Two sources, merged into one chronological call log:
//   1. Our Call mirror  — recordings we transcribed (speaker-labelled where the
//                         grader worked out who the rep was) and the grader's
//                         one-line summary of each call.
//   2. Bigin call notes — the `Description` a rep types on every call in Bigin
//                         ("Daughter - 12th - wants offline - call at 7 pm").
//                         Deals, deal notes and tasks carry no description in
//                         practice (0 of 76 pitched deals on 2026-12-18); the
//                         call notes do (27 of 30 sampled).
//
// READ-ONLY towards Bigin. This file calls zoho.apiGet and nothing else, and a
// test pins that: a pitch review must never write to the CRM.

const crypto = require('node:crypto');
const Call = require('../../calls/models/Call');
const zoho = require('../../../services/zoho');
const { trimMiddleOut } = require('../../calls/services/grader');
const env = require('../../../config/env');

// Total transcript characters sent per review. The script itself rides along
// (~7k chars), and the model's output cap is shared with nothing else once
// thinking is off, so this can be more generous than the grader's per-call cap.
const MAX_EVIDENCE_CHARS = env.num('PITCH_REVIEW_MAX_EVIDENCE_CHARS', 18000);
// No single call may eat the whole budget; the newest calls are funded first.
const MIN_CALL_CHARS = 1500;
const MAX_NOTE_CHARS = 600;
const MAX_BIGIN_PAGES = 5;

const NOTE_FIELDS = 'Description,Call_Start_Time,Call_Duration,Call_Type,Subject,Owner';

// Bigin notes that carry no information about the lead — just a dial outcome.
const EMPTY_NOTE = /^(nr|rnr|no response|not reachable|switch(ed)? off|busy|call declined|rang then call declined|cut|nc|-|\.)$/i;

/** "09:51" -> 591. Bigin writes a call duration as mm:ss (or hh:mm:ss). */
function durationSec(v) {
  const parts = String(v || '').split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

/** Every call Bigin has logged against the contact, with the rep's notes. GET only. */
async function fetchBiginCallNotes(contactId) {
  if (!contactId || !zoho.isConfigured()) return { ok: true, notes: [] };
  const notes = [];
  for (let page = 1; page <= MAX_BIGIN_PAGES; page += 1) {
    const r = await zoho.apiGet(`/Contacts/${contactId}/Calls?fields=${NOTE_FIELDS}&per_page=200&page=${page}`);
    if (!r.ok) return { ok: false, error: r.error || 'Bigin call notes could not be read', notes };
    const rows = (r.json && r.json.data) || [];
    for (const row of rows) {
      notes.push({
        biginCallId: String(row.id),
        startedAt: row.Call_Start_Time ? new Date(row.Call_Start_Time) : null,
        direction: /in/i.test(row.Call_Type || '') ? 'inbound' : 'outbound',
        durationSec: durationSec(row.Call_Duration),
        rep: (row.Owner && row.Owner.name) || null,
        note: String(row.Description || '').trim().slice(0, MAX_NOTE_CHARS),
      });
    }
    if (!rows.length || !r.json.info || !r.json.info.more_records) break;
  }
  return { ok: true, notes };
}

/** A transcript line labelled REP / LEAD when the grader identified the rep. */
function labelledLines(call) {
  const segs = (call.transcript && call.transcript.segments) || [];
  const rep = call.grade && call.grade.breakdown && call.grade.breakdown.salespersonSpeaker;
  const who = (s) => (rep ? (s === rep ? 'REP' : 'LEAD') : s || 'speaker');
  if (Array.isArray(segs) && segs.length) return segs.map((s) => `${who(s.speaker)}: ${s.text}`);
  return String((call.transcript && call.transcript.text) || '')
    .split('\n')
    .filter(Boolean);
}

const hasTranscript = (c) => c.transcriptionStatus === 'done' && labelledLines(c).join('').trim().length > 0;

/**
 * Join our calls with Bigin's notes. A Bigin row we already mirror (same
 * biginCallId) becomes one entry with both transcript and note; a Bigin row we
 * never recorded (short dial, PhoneBridge without audio) still contributes its
 * note.
 */
function mergeLog(calls, notes) {
  const byBiginId = new Map(notes.map((n) => [n.biginCallId, n]));
  const used = new Set();
  const log = calls.map((c) => {
    const n = c.biginCallId ? byBiginId.get(String(c.biginCallId)) : null;
    if (n) used.add(n.biginCallId);
    return {
      id: String(c._id),
      biginCallId: c.biginCallId || null,
      startedAt: c.startedAt || (n && n.startedAt) || null,
      direction: c.direction || (n && n.direction) || 'unknown',
      durationSec: c.duration || (n && n.durationSec) || 0,
      rep: (n && n.rep) || c.ownerEmail || null,
      note: (n && n.note) || '',
      transcriptLines: hasTranscript(c) ? labelledLines(c) : null,
      transcriptionStatus: c.transcriptionStatus,
      aiSummary: (c.grade && c.grade.summary) || null,
    };
  });
  for (const n of notes) {
    if (used.has(n.biginCallId)) continue;
    log.push({
      id: `bigin:${n.biginCallId}`,
      biginCallId: n.biginCallId,
      startedAt: n.startedAt,
      direction: n.direction,
      durationSec: n.durationSec,
      rep: n.rep,
      note: n.note,
      transcriptLines: null,
      transcriptionStatus: null,
      aiSummary: null,
    });
  }
  return log.sort((a, b) => new Date(a.startedAt || 0) - new Date(b.startedAt || 0));
}

const usefulNote = (n) => Boolean(n && n.trim().length >= 3 && !EMPTY_NOTE.test(n.trim()));

/**
 * Split the transcript budget across calls, newest first: the latest call is
 * what the next call follows, so it is never the one starved.
 */
function allocate(log, budget = MAX_EVIDENCE_CHARS) {
  const withText = log.filter((e) => e.transcriptLines);
  const caps = new Map();
  let left = budget;
  for (let i = withText.length - 1; i >= 0; i -= 1) {
    const e = withText[i];
    const full = e.transcriptLines.join('\n').length;
    const remainingCalls = i + 1;
    const fair = Math.max(MIN_CALL_CHARS, Math.floor(left / remainingCalls));
    const cap = Math.min(full, fair, Math.max(0, left));
    caps.set(e.id, cap);
    left -= cap;
  }
  return caps;
}

const fmtTime = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown time');
const fmtDur = (s) => `${Math.floor((s || 0) / 60)}m${String((s || 0) % 60).padStart(2, '0')}s`;

/** The call log as the model reads it. */
function renderLog(log, caps) {
  const blocks = [];
  log.forEach((e, i) => {
    const note = usefulNote(e.note) ? e.note : null;
    const cap = caps.get(e.id) || 0;
    if (!note && !(e.transcriptLines && cap > 0)) return; // a bare "NR" dial adds nothing
    const head = `### Call ${i + 1} · ${fmtTime(e.startedAt)} · ${e.direction} · ${fmtDur(e.durationSec)}${e.rep ? ` · rep ${e.rep}` : ''}`;
    const parts = [head];
    if (note) parts.push(`Rep's Bigin note: ${note}`);
    if (e.transcriptLines && cap > 0) parts.push(`Transcript:\n${trimMiddleOut(e.transcriptLines, cap)}`);
    else if (e.aiSummary) parts.push(`(No transcript. Earlier AI summary: ${e.aiSummary})`);
    blocks.push(parts.join('\n'));
  });
  return blocks.join('\n\n');
}

/** Fingerprint of everything the review depends on. Same hash = same review. */
function fingerprint({ deal, log, scriptVersion, promptVersion }) {
  const material = JSON.stringify({
    scriptVersion,
    promptVersion,
    deal: [deal.stage, deal.outcome, deal.pitched, deal.pitchedDate, deal.courseCategory],
    log: log.map((e) => [
      e.id,
      e.note,
      e.transcriptLines ? e.transcriptLines.join('\n').length : 0,
      e.transcriptionStatus,
    ]),
  });
  return crypto.createHash('sha256').update(material).digest('hex').slice(0, 24);
}

/**
 * Everything about one deal the reviewer needs.
 * @returns {{ ok, error?, log, text, stats, pendingTranscripts }}
 */
async function gatherEvidence(deal) {
  const key = deal.contactPhoneKey;
  const calls = key
    ? await Call.find(
        { phoneKeys: key },
        {
          startedAt: 1,
          direction: 1,
          duration: 1,
          ownerEmail: 1,
          biginCallId: 1,
          transcriptionStatus: 1,
          transcript: 1,
          'grade.summary': 1,
          'grade.breakdown.salespersonSpeaker': 1,
        }
      )
        .sort({ startedAt: 1 })
        .lean()
    : [];

  const bigin = await fetchBiginCallNotes(deal.contactId);
  // A failed Bigin read must not be reviewed as "no notes": that would judge the
  // pitch on half the evidence and store it as if it were the whole story.
  if (!bigin.ok) return { ok: false, error: bigin.error, providerFault: true };

  const log = mergeLog(calls, bigin.notes);
  const caps = allocate(log);
  const text = renderLog(log, caps);

  const pendingTranscripts = log.filter(
    (e) => e.transcriptionStatus === 'pending' || e.transcriptionStatus === 'processing'
  );
  const last = log.length ? log[log.length - 1].startedAt : null;

  return {
    ok: true,
    log,
    text,
    pendingTranscripts,
    stats: {
      callsConsidered: log.length,
      transcribedCalls: log.filter((e) => e.transcriptLines).length,
      notesConsidered: log.filter((e) => usefulNote(e.note)).length,
      evidenceChars: text.length,
      lastActivityAt: last ? new Date(last) : null,
    },
  };
}

module.exports = {
  gatherEvidence,
  fetchBiginCallNotes,
  mergeLog,
  allocate,
  renderLog,
  fingerprint,
  durationSec,
  usefulNote,
  MAX_EVIDENCE_CHARS,
};
