// The pitch scripts per product, and the fixed vocabulary a pitch review is judged in.
//
// Each product (F2F, Online Live, School Foundation, …) has its own script in
// playbook/, chosen from the deal's Bigin Course Category by playbook/products.json.
// The scripts are owned by sales management, not by this code. Each product is
// fingerprinted on its script + guidance + stage settings: a review stores the
// version it was judged against, so editing one product's script re-queues only
// that product's reviews on the next worker tick, with no migration.
//
// Everything the model may answer with (stage names, statuses, risk codes) is
// enumerated here and enforced server-side — a value outside these lists is
// dropped, never stored.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PLAYBOOK_DIR = process.env.PITCH_PLAYBOOK_DIR || path.join(__dirname, 'playbook');

// Bump when the prompt or the scoring rules change in a way that should
// re-review every deal (each product's script has its own fingerprint).
const PROMPT_VERSION = 'pr-2026-12-26.1';

// The script's sections, as stages a pitch moves through. Every product's script
// uses the same 8 stages, so scores compare across products; products.json may
// change a stage's `weight` or `core` per product (weights still add up to 100)
// and `skip` stages that never apply. `weight` is how much
// of the 100-point adherence score each carries; a stage judged not_applicable
// (e.g. the keyword diagnosis for a first-attempt student) leaves the score's
// denominator instead of counting as a miss.
const STAGES = [
  { key: 'discovery', label: 'Discovery (5 questions)', section: 1, weight: 20, core: true },
  { key: 'diagnosis', label: 'Keyword diagnosis', section: 2, weight: 10, core: false },
  { key: 'differentiator', label: 'We make you study', section: 3, weight: 15, core: true },
  { key: 'daily_flow', label: 'How a day works', section: 4, weight: 10, core: false },
  { key: 'proof', label: 'Proof of improvement', section: 5, weight: 10, core: false },
  { key: 'fees', label: 'Fees stated clearly', section: 6, weight: 10, core: true },
  { key: 'objection_handling', label: 'Objection handling', section: 7, weight: 10, core: false },
  { key: 'close', label: 'Close & fixed next step', section: 8, weight: 15, core: true },
];
const STAGE_KEYS = STAGES.map((s) => s.key);

const STAGE_STATUS = ['done', 'partial', 'missed', 'not_applicable'];
const STAGE_CREDIT = { done: 1, partial: 0.5, missed: 0 };

// "Why we lose deals" (script §⚠) plus the "Do NOT say" list, as stable codes.
// `blocking: true` means the deal cannot be called a complete pitch while the
// flag stands — the script names these as the moments deals die after a pitch.
// Rep mistakes. They cap the pitch result (`blocking`) and are never shown as risks:
// the rep sees them only as advice — the review's own rep tips, else `tip`.
const RISK_FLAGS = {
  payment_link_not_sent: { label: 'Lead agreed but payment link not sent', blocking: true, tip: 'Send the payment link during the call, as soon as they agree.' },
  self_serve_redirect: { label: 'Told lead to buy on the website themselves', blocking: false, tip: 'Do not send them to the website to pay: stay on the call and help them finish.' },
  no_fixed_callback: { label: 'No fixed callback day & time', blocking: true, tip: 'End every call with a fixed day and time for the next one.' },
  decision_maker_unknown: { label: 'Never asked who decides', blocking: true, tip: 'Ask who decides, and get that person on the next call.' },
  keyword_diagnosis_skipped: { label: 'Repeat student, keyword diagnosis skipped', blocking: false, tip: 'Repeat student: do the keyword diagnosis before talking about the course.' },
  flat_no_without_alternative: { label: 'Flat "no" with no smaller option', blocking: false, tip: 'Never stop at "no": offer a smaller option before ending the call.' },
  management_answer_pending: { label: 'Promised an answer from management', blocking: false, tip: 'Get the answer you promised from management before you call.' },
  weak_offline_or_workload_reply: { label: 'Weak reply to offline / workload fear', blocking: false, tip: "Prepare the script's reply to the offline / workload fear." },
  fee_not_stated: { label: 'Fee never stated clearly', blocking: false, tip: "State today's confirmed fee clearly, then stop and listen." },
  forbidden_claim: { label: 'Said something on the "Do NOT say" list', blocking: false, tip: 'Stay with the script: avoid everything on the "Do NOT say" list.' },
};
const RISK_CODES = Object.keys(RISK_FLAGS);

// The production flag a manager filters on: how far the marked pitch actually got.
//   complete    every core stage delivered, score ≥ COMPLETE_MIN, no blocking risk
//   partial     a real pitch with gaps
//   incomplete  two or more core stages missing, or score < INCOMPLETE_BELOW
//   unverified  marked Pitched, but the calls and notes show no pitch at all
const PITCH_COMPLETION = ['complete', 'partial', 'incomplete', 'unverified'];
const COMPLETE_MIN = 75;
const INCOMPLETE_BELOW = 45;

// How close the LEAD is to paying, closest first — never how well the rep did. The
// definitions the model judges by are in reviewer.js; the labels in frontend/src/pitchReview.js.
const LEAD_TEMPERATURE = ['hot', 'ready_to_close', 'warm', 'cold'];
const OBJECTION_STATUS = ['resolved', 'partial', 'unresolved'];

/**
 * The student's level, from the Course Category. Separate from the product
 * (how they are taught): "F2F - Foundation" is CA Foundation taught face to face.
 *   ca_inter           CA Intermediate / Final
 *   ca_foundation      CA Foundation (the first CA exam)
 *   foundation_school  school Foundation, FS - 10/11/12
 */
function courseTrack(courseCategory) {
  const c = String(courseCategory || '').trim();
  if (!c) return 'unknown';
  if (/^fs\b|school/i.test(c)) return 'foundation_school';
  if (/inter|final/i.test(c)) return 'ca_inter';
  if (/foundation/i.test(c)) return 'ca_foundation';
  return 'other';
}
const COURSE_TRACKS = ['ca_inter', 'ca_foundation', 'foundation_school', 'other', 'unknown'];

// ─── Products ──────────────────────────────────────────────────────────────

// "F2F - *" -> /^F2F - .*$/i. Only * is special; matching ignores case and
// surrounding spaces, as Bigin picklist values are typed by people.
const globToRegex = (g) =>
  new RegExp(`^${String(g).trim().split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');

// A script whose opening comment says "STATUS: DRAFT" is not ready yet: the
// product is reviewed against the default product's script (plus its own
// guidance) until sales management replaces it.
const isDraft = (text) => /^\s*<!--[\s\S]*?STATUS:\s*DRAFT[\s\S]*?-->/i.test(text);

function buildStages(key, overrides = {}) {
  for (const k of Object.keys(overrides)) {
    if (!STAGE_KEYS.includes(k)) throw new Error(`products.json: product "${key}" overrides unknown stage "${k}"`);
  }
  const stages = STAGES.map((s) => {
    const o = overrides[s.key] || {};
    return {
      ...s,
      weight: o.weight === undefined ? s.weight : Number(o.weight),
      core: o.core === undefined ? s.core : Boolean(o.core),
    };
  });
  const total = stages.reduce((n, s) => n + s.weight, 0);
  if (stages.some((s) => !Number.isFinite(s.weight) || s.weight < 0) || total !== 100) {
    throw new Error(`products.json: product "${key}" stage weights must be non-negative and add up to 100 (they add up to ${total})`);
  }
  return stages;
}

/**
 * Read and validate products.json and every script it names. Throws on a bad
 * config, so a broken edit fails at boot and in the tests, never mid-review.
 */
function loadProducts(dir = PLAYBOOK_DIR) {
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'products.json'), 'utf8'));
  const list = Array.isArray(config.products) ? config.products : [];
  if (!list.length) throw new Error('products.json: no products');
  const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');

  const byKey = new Map();
  for (const p of list) {
    if (!p.key || !/^[a-z0-9_]+$/.test(p.key)) throw new Error(`products.json: bad product key "${p.key}"`);
    if (byKey.has(p.key)) throw new Error(`products.json: duplicate product "${p.key}"`);
    if (!p.script) throw new Error(`products.json: product "${p.key}" names no script`);
    const skip = Array.isArray(p.skip) ? p.skip : [];
    for (const k of skip) {
      if (!STAGE_KEYS.includes(k)) throw new Error(`products.json: product "${p.key}" skips unknown stage "${k}"`);
    }
    byKey.set(p.key, {
      key: p.key,
      label: p.label || p.key,
      match: (Array.isArray(p.match) ? p.match : []).map(globToRegex),
      scriptFile: p.script,
      ownText: read(p.script),
      guidance: String(p.guidance || '').trim(),
      // Where this product is delivered. The guard removes any line placing
      // FOCAS somewhere else (e.g. a "Chennai centre" line is right for F2F
      // and wrong for Online Live).
      offices: (Array.isArray(p.offices) && p.offices.length ? p.offices : ['Coimbatore']).map(String),
      stages: buildStages(p.key, p.stages || {}),
      skip,
    });
  }
  const def = byKey.get(config.default);
  if (!def) throw new Error(`products.json: default product "${config.default}" is not listed`);
  if (isDraft(def.ownText)) throw new Error(`products.json: the default product's script (${def.scriptFile}) is marked DRAFT`);

  for (const p of byKey.values()) {
    p.draft = isDraft(p.ownText);
    p.text = p.draft ? def.ownText : p.ownText;
    p.scriptUsed = p.draft ? def.scriptFile : p.scriptFile;
    p.version = crypto
      .createHash('sha256')
      .update(JSON.stringify([p.text, p.guidance, p.stages.map((s) => [s.key, s.weight, s.core]), p.skip, p.offices]))
      .digest('hex')
      .slice(0, 12);
    delete p.ownText;
  }
  return { products: [...byKey.values()], byKey, defaultKey: def.key };
}

const PRODUCTS = loadProducts();

/** The product a deal is pitched as: first match in products.json order, else the default. */
function productFor(courseCategory, catalogue = PRODUCTS) {
  const c = String(courseCategory || '').trim();
  if (c) {
    const hit = catalogue.products.find((p) => p.match.some((re) => re.test(c)));
    if (hit) return hit;
  }
  return catalogue.byKey.get(catalogue.defaultKey);
}

const productByKey = (key) => PRODUCTS.byKey.get(key) || null;

module.exports = {
  PLAYBOOK_DIR,
  PROMPT_VERSION,
  PRODUCTS,
  loadProducts,
  productFor,
  productByKey,
  COURSE_TRACKS,
  STAGES,
  STAGE_KEYS,
  STAGE_STATUS,
  STAGE_CREDIT,
  RISK_FLAGS,
  RISK_CODES,
  PITCH_COMPLETION,
  COMPLETE_MIN,
  INCOMPLETE_BELOW,
  LEAD_TEMPERATURE,
  OBJECTION_STATUS,
  courseTrack,
};
