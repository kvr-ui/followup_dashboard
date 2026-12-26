// The pitch reviewer: one model call per deal, everything after it deterministic.
//
// The model is asked for OBSERVATIONS only — which script stages the calls show,
// what the lead said, which "why we lose" patterns appear — plus a next-call
// plan built from the script. The numbers and the production flag are NOT taken
// from the model:
//
//   scriptAdherence  weighted stage coverage, computed in scoreStages()
//   pitchCompletion  rules in deriveCompletion()
//
// so two reviews of the same evidence agree, and a manager can see exactly why
// a pitch is "partial". The model's text then passes a compliance guard that
// enforces the script's "Do NOT say" list (no fee figures, no pass rates, no
// "one-to-one") before anything is stored or shown to a rep.

const usage = require('../../calls/services/apiUsage');
const { isProviderFault } = require('../../calls/services/grader');
const env = require('../../../config/env');
const P = require('./playbook');

// Provider: Sarvam by default (the grader's provider — Tamil-native, cheapest),
// or OpenAI (the agent's provider) via PITCH_REVIEW_PROVIDER=openai. Both are
// plain chat-completions over fetch, metered on the same spend ledger.
const PROVIDERS = {
  sarvam: {
    url: 'https://api.sarvam.ai/v1/chat/completions',
    key: () => process.env.SARVAM_API_KEY,
    model: () => env.str('PITCH_REVIEW_MODEL', env.SARVAM_MODEL),
    body: (model) => ({
      model,
      // Starter tier hard-caps output at 4096 tokens, hidden reasoning included.
      max_tokens: 4096,
      // The same calls should give the same verdict, as for the grader.
      temperature: 0,
      // Thinking off, as for the grader (see grader.js): with it on, sarvam-105b
      // spends the whole output cap deliberating and returns nothing.
      reasoning_effort: ['low', 'medium', 'high'].includes(process.env.PITCH_REVIEW_REASONING_EFFORT)
        ? process.env.PITCH_REVIEW_REASONING_EFFORT
        : null,
    }),
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    key: () => process.env.OPENAI_API_KEY,
    // Not OPENAI_MODEL: the agent's default ('gpt-5') was retired by OpenAI.
    model: () => env.str('PITCH_REVIEW_MODEL', 'gpt-5.5'),
    body: (model) => ({
      model,
      // Reasoning models bill hidden reasoning as output: the budget covers both.
      max_completion_tokens: env.num('PITCH_REVIEW_MAX_OUTPUT_TOKENS', 8000),
      reasoning_effort: env.str('PITCH_REVIEW_REASONING_EFFORT', 'low'),
      response_format: { type: 'json_object' },
    }),
  },
};
const PROVIDER_NAME = PROVIDERS[env.str('PITCH_REVIEW_PROVIDER', 'sarvam')] ? env.str('PITCH_REVIEW_PROVIDER', 'sarvam') : 'sarvam';
const PROVIDER = PROVIDERS[PROVIDER_NAME];
const MODEL = PROVIDER.model();
const REQUEST_TIMEOUT_MS = env.num('PITCH_REVIEW_TIMEOUT_MS', 120000);

const isConfigured = () => Boolean(PROVIDER.key());

// ─── Prompt ────────────────────────────────────────────────────────────────

/** Who the student is. Separate from the product: how they are taught. */
function levelGuidance(track) {
  if (track === 'ca_inter') return 'The student is CA INTERMEDIATE / FINAL.';
  if (track === 'ca_foundation') {
    return [
      'The student is CA FOUNDATION (the first CA exam, usually right after 12th).',
      'Inter-only content (Inter groups, the Inter kit, Inter attempts) does not apply: do not push it at this lead.',
      'The keyword diagnosis applies only if this is a Foundation re-attempt; otherwise mark "diagnosis" not_applicable.',
    ].join('\n');
  }
  if (track === 'foundation_school') return 'The student is in SCHOOL (FS - 10/11/12).';
  return 'The course level is not set on the deal: judge the universal parts of the script and do not invent course details.';
}

function systemPrompt(track, product = P.productFor(null)) {
  return `You are FOCAS's senior sales coach. FOCAS is a CA coaching academy in Coimbatore, Tamil Nadu.
A rep has marked this deal "Pitched". You read every call and note on the lead, judge the pitch against
FOCAS's WINNING SCRIPT, and write the plan for the NEXT call that gives the best honest chance of closing.

################ LANGUAGE RULE ################
Calls are in Tamil / Tanglish / English. Explanations, evidence, summary and "why" fields: ENGLISH only.
Lines the rep should SAY (opener, "say", "reply", close_ask) may be Tanglish taken from the script, because
the rep speaks Tamil on the call — keep them short and natural.
###############################################

PRODUCT: ${product.label}
${product.guidance}
${levelGuidance(track)}

################ THE WINNING SCRIPT (source of truth) ################
${product.text}
######################################################################

HOW TO JUDGE — stages (one per script section). For each, status is:
  done            the calls show the rep clearly did it
  partial         touched on it, incompletely
  missed          the calls show a chance to do it and the rep did not
  not_applicable  it does not apply to this lead (e.g. diagnosis for a first attempt; anything Inter-only for school leads)
Stages: ${product.stages.map((s) => `${s.key} (§${s.section} ${s.label})`).join(', ')}.${
    product.skip.length ? `\nAlways mark ${product.skip.join(', ')} not_applicable for this product.` : ''
  }
Judge only what the calls and notes SHOW. A Bigin note like "explained & sent details" is weak evidence —
at most "partial" for the stage it implies. Never credit a stage on assumption.

pitch_evidence = false ONLY if nothing in the calls or notes shows the course was actually pitched.

risk_flags — include a code ONLY when the calls show it happening: ${P.RISK_CODES.join(', ')}.

lead_temperature — judge ONLY THE LEAD (or whoever decides for them): how close they are to paying, from their own words and actions.
First fill lead_readiness with facts, then choose the temperature that follows from them:
  agreed_to_pay    true if they said they WILL pay or confirmed the payment ("I will pay tomorrow", "single payment", "send the link").
                   Still true if the link was not sent yet. Asking what the fee is, or about installments, is not agreeing.
  wants_to_join    true if they said they want to join, are eager to join, or agreed a batch or start month — ALSO when they first
                   need a parent's or husband's OK, a demo, a visit or to recover from an illness. Only interested or asking: false.
  still_to_settle  what THEY need before paying (a person's OK, the fee, a demo, a visit, a date) — max 4, [] if nothing.
                   The payment link itself is not something to settle.
  comparing        true ONLY if they are choosing between FOCAS and ANOTHER institute or course (CMA, ACCA), or bargaining over the price
  waiting_months   true if they put the decision or joining off by 2 months or more, or to "next year", with no agreed batch
  hot             agreed_to_pay, and only logistics are left (the link, payment day, installments, documents, batch start)
  ready_to_close  wants_to_join, with one or two last things to settle. Needing a parent's or husband's OK, a demo or a visit
                  does NOT make it warm when they want to join.
  warm            interested and asking questions, but no wish to join yet, or still comparing
  cold            not interested, chose elsewhere, not answering, or waiting_months
The rep's performance NEVER changes the temperature. No payment link sent, no callback fixed, a skipped script stage or a wrong
answer is about the rep, not the lead. A lead who agreed to pay is hot even if the rep never sent the link.
Politeness is not a wish to join: "ok, send the details", "I will ask at home and tell you" alone is warm.
When calls disagree, the lead's latest clear words count.
temperature_reason: what the LEAD said or did. Never mention the rep, the script or a missing link in it.

rep_tips: advice for the rep from mistakes that REALLY happened in these calls, specific to this lead, most useful first.
"Send the payment link during the call" is a tip ONLY if this lead agreed to pay and did not get it. No mistakes: [].
This is the ONLY place, besides the stages, for the rep's mistakes: keep them out of summary and temperature_reason.

THE NEXT-CALL PLAN — the most important part. It must:
  - continue from what THIS lead said (their attempt/class, marks, work, who decides, their exact doubt). Generic advice is worthless.
  - fix the specific gaps and risk flags above, in the script's order of what matters most
  - use the script's own lines and objection replies where they fit
  - end with a concrete close: the payment link sent DURING the call, or a fixed day+time callback (with the decider on the line if a parent/spouse decides)
  - offer the script's smaller options (2 installments, one group/subject, workout batch, kit) before letting the lead go
  - NEVER: quote any fee amount (write "today's confirmed fee"), quote pass rates or results, say "one-to-one", promise kit
    delivery / batch dates, or place FOCAS anywhere but ${product.offices.join(' / ')}. These are on the script's "Do NOT say" list.

OUTPUT — start with '{' and output ONLY this JSON (no markdown fence). Keep strings short: evidence/why ≤ 20 words.
{
  "pitch_evidence": true,
  "lead_profile": {"attempt_or_class": null, "group_or_stream": null, "prior_marks": null, "study_mode": null, "decision_maker": null, "main_concern": null},
  "stages": {"discovery": {"status": "done|partial|missed|not_applicable", "evidence": "..."}, "...": "one entry for EVERY stage listed above"},
  "objections": [{"objection": "...", "status": "resolved|partial|unresolved", "script_reply": "the script's reply to use"}],
  "risk_flags": ["code", "..."],
  "lead_readiness": {"agreed_to_pay": false, "wants_to_join": false, "still_to_settle": ["..."], "comparing": false, "waiting_months": false},
  "temperature_reason": "what the lead said or did, ≤ 25 words",
  "lead_temperature": "hot|ready_to_close|warm|cold",
  "summary": "2 sentences: where the lead stands and what they still need before paying",
  "next_call": {
    "objective": "one sentence: what must be true at the end of the next call",
    "best_time": "when to call, from what the lead said (or null)",
    "opener": "the first line to say, referring to the last conversation",
    "talking_points": [{"say": "...", "why": "..."}],
    "objection_prep": [{"if_lead_says": "...", "reply": "..."}],
    "close_ask": "the exact closing line",
    "fallback_offer": "the smaller option if they still hesitate",
    "callback_rule": "how to end the call if no decision (fixed day+time, who must be present)",
    "avoid": ["...", "..."],
    "rep_tips": ["...", "..."]
  }
}
At most 4 talking_points, 3 objection_prep, 3 avoid, 3 rep_tips. Unknown lead_profile fields: null.`;
}

function userPrompt({ deal, evidenceText }) {
  return [
    `Deal: ${deal.name || 'unnamed'} · stage "${deal.stage || '?'}" · course "${deal.courseCategory || 'not set'}" · marked Pitched ${deal.pitchedDate || '(no date)'}`,
    `Owner: ${deal.ownerName || deal.ownerEmail || 'unassigned'}`,
    '',
    'CALL LOG (oldest first). REP / LEAD labels are reliable when present; speaker_0/speaker_1 are not — work out who is who.',
    '',
    evidenceText,
  ].join('\n');
}

// ─── Model call ────────────────────────────────────────────────────────────

/** Direct parse, then the first {...} block, then a truncated object re-balanced. */
function parseJson(raw) {
  const text = String(raw || '').trim().replace(/^```(?:json)?|```$/g, '').trim();
  const attempt = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  let p = attempt(text);
  if (p) return p;
  const m = text.match(/\{[\s\S]*\}/);
  if (m && (p = attempt(m[0]))) return p;
  // Truncated at the output cap: close what was left open, shrinking until it parses.
  const start = text.indexOf('{');
  if (start < 0) return null;
  const s = text.slice(start);
  for (let end = s.length; end > 1; end -= 1) {
    const c = s[end - 1];
    if (c !== '}' && c !== ']' && c !== '"' && !/[0-9a-z]/i.test(c)) continue;
    let cand = s.slice(0, end);
    if ((cand.match(/"/g) || []).length % 2) continue;
    const ob = (cand.match(/\{/g) || []).length - (cand.match(/\}/g) || []).length;
    const ab = (cand.match(/\[/g) || []).length - (cand.match(/\]/g) || []).length;
    if (ob < 0 || ab < 0) continue;
    cand += ']'.repeat(ab) + '}'.repeat(ob);
    if ((p = attempt(cand))) return p;
  }
  return null;
}

/** A parse is usable only if it judged the stages and planned the next call. */
const isUsable = (p) => Boolean(p && p.stages && typeof p.stages === 'object' && p.next_call && typeof p.next_call === 'object');

/**
 * One Sarvam completion. Never throws.
 * @returns {{ parsed, usage } | { error, providerFault }}
 */
async function callModel({ system, user, meter = usage.record }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(PROVIDER.url, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${PROVIDER.key()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...PROVIDER.body(MODEL),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    const json = await res.json().catch(() => ({}));
    const u = json.usage || {};
    // Same ledger as the grader / agent, so reviews show up in the spend card.
    meter(PROVIDER_NAME, {
      ok: res.ok && !json.error,
      promptTokens: u.prompt_tokens,
      completionTokens: u.completion_tokens,
      totalTokens: u.total_tokens,
    });
    if (!res.ok || json.error) {
      const detail = json.error ? JSON.stringify(json.error) : `HTTP ${res.status}`;
      return { error: detail.slice(0, 200), providerFault: isProviderFault(res.status, detail) };
    }
    const choice = (json.choices && json.choices[0]) || {};
    const raw = (choice.message && choice.message.content) || '';
    const parsed = parseJson(raw);
    if (!isUsable(parsed)) {
      return {
        error: `${raw ? 'unusable JSON' : 'empty answer'} (finish=${choice.finish_reason || '?'}, out=${u.completion_tokens ?? '?'})`,
        providerFault: false,
      };
    }
    return { parsed, usage: { provider: PROVIDER_NAME, promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens } };
  } catch (err) {
    const timedOut = err.name === 'AbortError';
    return { error: timedOut ? `timeout after ${REQUEST_TIMEOUT_MS}ms` : `request failed: ${err.message}`.slice(0, 200), providerFault: true };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Normalisation, scoring, the flag ──────────────────────────────────────

const clip = (v, n) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (!s || /^(null|none|n\/a|unknown|-)$/i.test(s)) return null;
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const pick = (v, allowed, def = null) => (allowed.includes(v) ? v : def);
// "Ready to Close" / "ready-to-close" / "HOT" -> the stored key.
const temperatureKey = (v) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s-]+/g, '_') : null);
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

// The script's "Do NOT say" list, as patterns. A fee figure is rewritten to the
// placeholder; a line making a forbidden claim is dropped outright.
const FEE_AMOUNT = /(₹|rs\.?|inr|rupees?)\s*[\d,]{3,}(\.\d+)?|[\d,]{4,}\s*(\/-|rupees?|rs\b)/gi;
const FORBIDDEN = [
  { re: /\b\d{1,3}\s*%\s*(pass|result|success|clear)|pass(ing)?\s*(rate|percentage|%)|\b(100|guaranteed?)\s*%?\s*(pass|result)/i, why: 'pass-rate claim' },
  { re: /one[\s-]?(to|on)[\s-]?one|1\s*:\s*1\b|1-on-1|personal tutor/i, why: '"one-to-one" claim' },
];
// Cities a line must not place an office in — unless the deal's product is
// delivered there (products.json `offices`: F2F is in Mylapore, Chennai).
const CITIES = ['chennai', 'mylapore', 'bangalore', 'bengaluru', 'madurai', 'trichy', 'salem', 'coimbatore'];
function officeRule(product) {
  const allowed = (product.offices || ['Coimbatore']).map((o) => o.toLowerCase());
  const banned = CITIES.filter((c) => !allowed.some((o) => o.includes(c)));
  return {
    re: new RegExp(`(${banned.join('|')})\\s*(office|branch|centre|center)`, 'i'),
    why: `office outside ${product.offices.join(' / ')}`,
  };
}

function guard(text, notes, field, product = P.productFor(null)) {
  const s = clip(text, 400);
  if (!s) return null;
  for (const f of [...FORBIDDEN, officeRule(product)]) {
    if (f.re.test(s)) {
      notes.push(`Removed ${field}: ${f.why}`);
      return null;
    }
  }
  if (FEE_AMOUNT.test(s)) {
    FEE_AMOUNT.lastIndex = 0;
    notes.push(`Rewrote a fee figure in ${field} — confirm today's fee with management`);
    return s.replace(FEE_AMOUNT, "today's confirmed fee");
  }
  FEE_AMOUNT.lastIndex = 0;
  return s;
}

function normaliseStages(raw, product) {
  const src = (raw && typeof raw === 'object' && raw) || {};
  return product.stages.map((st) => {
    const v = src[st.key] || {};
    let status = pick(typeof v === 'string' ? v : v.status, P.STAGE_STATUS, 'missed');
    // A stage the product skips (products.json) is never a miss, whatever the
    // model said — e.g. the keyword diagnosis for a school lead.
    if (product.skip.includes(st.key)) status = 'not_applicable';
    return { key: st.key, label: st.label, status, evidence: clip(v.evidence, 200) };
  });
}

/** 0-100 weighted coverage of the applicable stages. null when none apply. */
function scoreStages(stages, product = P.productFor(null)) {
  let got = 0;
  let max = 0;
  for (const s of stages) {
    if (s.status === 'not_applicable') continue;
    const w = (product.stages.find((x) => x.key === s.key) || {}).weight || 0;
    max += w;
    got += w * (P.STAGE_CREDIT[s.status] || 0);
  }
  return max ? Math.round((got / max) * 100) : null;
}

/** The production flag. Pure rules over normalised data — see playbook.js. */
function deriveCompletion({ pitchEvidence, stages, score, riskFlags, product = P.productFor(null) }) {
  if (!pitchEvidence) return 'unverified';
  const core = stages.filter((s) => product.stages.find((x) => x.key === s.key && x.core));
  const applicableCore = core.filter((s) => s.status !== 'not_applicable');
  if (!applicableCore.some((s) => s.status === 'done' || s.status === 'partial')) return 'unverified';
  const missedCore = applicableCore.filter((s) => s.status === 'missed').length;
  if (missedCore >= 2 || (score !== null && score < P.INCOMPLETE_BELOW)) return 'incomplete';
  const blocking = riskFlags.some((f) => P.RISK_FLAGS[f] && P.RISK_FLAGS[f].blocking);
  if (applicableCore.every((s) => s.status === 'done') && score >= P.COMPLETE_MIN && !blocking) return 'complete';
  return 'partial';
}

/**
 * The stored temperature: the model's choice, checked against the facts it gave.
 * Hot is never moved down once stored (service.js), so it must rest on an agreement
 * to pay; Ready to Close must rest on a wish to join, and a wish to join is never just Warm.
 * Without the facts, the choice stands.
 */
function deriveTemperature(parsed) {
  const chosen = pick(temperatureKey(parsed.lead_temperature), P.LEAD_TEMPERATURE, null);
  const f = parsed.lead_readiness;
  if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.wants_to_join !== 'boolean') return chosen;
  const wants = f.wants_to_join && f.comparing !== true && f.waiting_months !== true;
  // The model left the temperature out but gave the facts: they decide.
  if (!chosen) return f.agreed_to_pay === true ? 'hot' : wants ? 'ready_to_close' : f.waiting_months === true ? 'cold' : 'warm';
  if (chosen === 'hot' && f.agreed_to_pay !== true) return wants ? 'ready_to_close' : 'warm';
  if (chosen === 'ready_to_close' && !wants) return 'warm';
  if (chosen === 'warm' && wants) return 'ready_to_close';
  return chosen;
}

// Text about the lead must not blame the rep: that belongs in the rep tips.
const ABOUT_REP = /\b(rep|reps|salesperson|sales\s?rep(resentative)?)\b/i;
/** Drop the clauses, then the sentences, that talk about the rep; keep the text if nothing else is left. */
function leadOnly(text) {
  if (!text || !ABOUT_REP.test(text)) return text;
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => {
      if (!ABOUT_REP.test(sentence)) return sentence;
      const parts = sentence.split(/(?:,\s*|;\s*|\s+)(?=(?:but|and|because|as|since|while|although|though)\b)/i);
      const lead = [];
      for (const p of parts) {
        if (ABOUT_REP.test(p)) break;
        lead.push(p);
      }
      const out = lead.join(' ').replace(/[\s,;]+$/, '');
      return out.length >= 20 ? `${out.replace(/[.!?]$/, '')}.` : '';
    })
    .filter(Boolean)
    .join(' ');
  return kept || text;
}

/** Model output -> the stored review, with the flag and score computed here. */
function normalise(parsed, { product = P.productFor(null) } = {}) {
  const notes = [];
  const stages = normaliseStages(parsed.stages, product);
  const riskFlags = [...new Set(list(parsed.risk_flags, 12).filter((c) => P.RISK_CODES.includes(c)))];
  const score = scoreStages(stages, product);
  const pitchEvidence = parsed.pitch_evidence !== false;

  const lp = parsed.lead_profile || {};
  const leadProfile = {
    attemptOrClass: clip(lp.attempt_or_class, 80),
    groupOrStream: clip(lp.group_or_stream, 80),
    priorMarks: clip(lp.prior_marks, 80),
    studyMode: clip(lp.study_mode, 80),
    decisionMaker: clip(lp.decision_maker, 80),
    mainConcern: clip(lp.main_concern, 160),
  };

  const objections = list(parsed.objections, 6)
    .map((o) => ({
      objection: clip(o && o.objection, 160),
      status: pick(o && o.status, P.OBJECTION_STATUS, 'unresolved'),
      scriptReply: guard(o && o.script_reply, notes, 'objection reply', product),
    }))
    .filter((o) => o.objection);

  // "Send the payment link" is advice only for a lead who agreed to pay: the script
  // stresses it so much that the model otherwise repeats it for everyone.
  const agreedToPay = !parsed.lead_readiness || parsed.lead_readiness.agreed_to_pay === true;
  const nc = parsed.next_call || {};
  const nextCall = {
    objective: guard(nc.objective, notes, 'objective', product),
    bestTime: clip(nc.best_time, 120),
    opener: guard(nc.opener, notes, 'opener', product),
    talkingPoints: list(nc.talking_points, 4)
      .map((t) => ({ say: guard(t && t.say, notes, 'talking point', product), why: clip(t && t.why, 200) }))
      .filter((t) => t.say),
    objectionPrep: list(nc.objection_prep, 3)
      .map((o) => ({ ifLeadSays: clip(o && o.if_lead_says, 160), reply: guard(o && o.reply, notes, 'objection prep', product) }))
      .filter((o) => o.ifLeadSays && o.reply),
    closeAsk: guard(nc.close_ask, notes, 'close ask', product),
    fallbackOffer: guard(nc.fallback_offer, notes, 'fallback offer', product),
    callbackRule: guard(nc.callback_rule, notes, 'callback rule', product),
    avoid: list(nc.avoid, 3).map((a) => clip(a, 160)).filter(Boolean),
    repTips: list(nc.rep_tips, 6)
      .filter((t) => agreedToPay || !/payment\s*link/i.test(String(t)))
      .slice(0, 3)
      .map((t) => (typeof t === 'string' ? guard(t, notes, 'rep tip', product) : null))
      .filter(Boolean),
  };

  return {
    pitchCompletion: deriveCompletion({ pitchEvidence, stages, score, riskFlags, product }),
    scriptAdherence: score,
    leadTemperature: deriveTemperature(parsed),
    temperatureReason: leadOnly(clip(parsed.temperature_reason, 200)),
    summary: leadOnly(clip(parsed.summary, 400)),
    leadProfile,
    stages,
    objections,
    riskFlags,
    nextCall,
    complianceNotes: [...new Set(notes)],
  };
}

/**
 * Review one deal's evidence. Pure apart from the model call and the meter.
 * @returns {{ ok:true, review, usage } | { ok:false, error, providerFault }}
 */
async function review({ deal, evidenceText, meter }) {
  if (!isConfigured()) return { ok: false, error: `${PROVIDER_NAME} API key not set`, providerFault: true };
  const track = P.courseTrack(deal.courseCategory);
  const product = P.productFor(deal.courseCategory);
  const ask = { system: systemPrompt(track, product), user: userPrompt({ deal, evidenceText }), meter };
  let r = await callModel(ask);
  // Now and then the model breaks its JSON; asked again, it nearly always answers. Once
  // only, and never on a provider fault (outage, rate limit): the worker backs off on those.
  if (!r.parsed && !r.providerFault) r = await callModel(ask);
  if (!r.parsed) return { ok: false, error: r.error, providerFault: r.providerFault };
  return { ok: true, review: normalise(r.parsed, { product }), usage: r.usage, track, product: product.key };
}

module.exports = {
  review,
  isConfigured,
  systemPrompt,
  userPrompt,
  parseJson,
  normalise,
  scoreStages,
  deriveCompletion,
  deriveTemperature,
  leadOnly,
  guard,
  MODEL,
  PROVIDER_NAME,
};
