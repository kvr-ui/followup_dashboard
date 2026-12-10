// What the dashboard's "create / edit deal" form needs to know about Bigin's
// Deals module — read from Bigin's own metadata, never hard-coded.
//
// Three custom fields were added in Bigin for the pitch: a "Pitched" checkbox, a
// "Pitched Date" and a "Course Category" picklist. Bigin picks a custom field's
// API name when it is created, so rather than guessing `Pitched_Date` vs
// `Pitched_Date1`, each one is found by its LABEL in /settings/fields. An env var
// pins the API name if a label is ever renamed:
//
//   BIGIN_FIELD_PITCHED          (default: the field labelled "Pitched")
//   BIGIN_FIELD_PITCHED_DATE     (default: the field labelled "Pitched Date")
//   BIGIN_FIELD_COURSE_CATEGORY  (default: the field labelled "Course Category")
//
// Deals are only created in ONE pipeline — BIGIN_DEAL_PIPELINE, "Sale" by
// default: the pipeline whose deal form carries the three pitch fields. (The
// contact page's tabs are "Sales Pipeline | Sale | SAYL" — "Sale" is NOT
// "Sales Pipeline", which is why matching below is never a bare prefix.) Bigin models a pipeline as a layout and/or a `Sub_Pipeline` picklist
// value depending on the account, so both are looked up and whichever exists is
// sent. Its stages come from the same metadata, so a stage renamed in Bigin shows
// up in the form on the next refresh instead of failing every save.
//
// Picklist options (Course Category keeps growing, like Reasons did) are read
// live too, and cached for CACHE_TTL_MS.

const zoho = require('../../../services/zoho');
const { createSwrCache } = require('../../../utils/swrCache');
const env = require('../../../config/env');

const MODULE = 'Deals';
const CACHE_TTL_MS = 10 * 60 * 1000;

const PIPELINE = env.str('BIGIN_DEAL_PIPELINE', 'Sale');

// Label -> env override. The label match is case- and space-insensitive.
const CUSTOM = {
  pitched: { label: 'Pitched', env: 'BIGIN_FIELD_PITCHED' },
  pitchedDate: { label: 'Pitched Date', env: 'BIGIN_FIELD_PITCHED_DATE' },
  courseCategory: { label: 'Course Category', env: 'BIGIN_FIELD_COURSE_CATEGORY' },
};

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A picklist's real choices: display values, without Bigin's "-None-" placeholder. */
function optionsOf(field) {
  return ((field && field.pick_list_values) || [])
    .map((p) => p.display_value || p.actual_value)
    .filter((v) => v && v !== '-None-');
}

function findCustom(fields, { label, env: envName }) {
  const pinned = env.str(envName, null);
  if (pinned) return fields.find((f) => f.api_name === pinned) || { api_name: pinned };
  const want = norm(label);
  return fields.find((f) => norm(f.field_label) === want) || null;
}

/**
 * Exact name first, then a whole-word prefix: "Sale" matches "Sale Standard"
 * but never "Sales Pipeline" — a bare startsWith would pick the wrong pipeline.
 */
function matchName(candidates, nameOf) {
  const want = norm(PIPELINE);
  return (
    candidates.find((c) => norm(nameOf(c)) === want) ||
    candidates.find((c) => norm(nameOf(c)).startsWith(`${want} `)) ||
    null
  );
}

function layoutField(layout, apiName) {
  for (const section of (layout && layout.sections) || []) {
    const hit = (section.fields || []).find((f) => f.api_name === apiName);
    if (hit) return hit;
  }
  return null;
}

/** Stages a sub-pipeline value maps to, when Bigin carries the dependency on the value. */
function mappedStages(subValue) {
  const maps = (subValue && subValue.maps) || [];
  const stageMap = maps.find((m) => m.api_name === 'Stage');
  return stageMap ? optionsOf(stageMap) : [];
}

async function load() {
  const [fieldsRes, layoutsRes] = await Promise.all([
    zoho.apiGet(`/settings/fields?module=${MODULE}`),
    zoho.apiGet(`/settings/layouts?module=${MODULE}`),
  ]);
  if (!fieldsRes.ok) throw new Error(`Bigin field metadata: ${fieldsRes.error || 'unavailable'}`);

  const fields = (fieldsRes.json && fieldsRes.json.fields) || [];
  const layouts = (layoutsRes.ok && layoutsRes.json && layoutsRes.json.layouts) || [];
  const byApi = (name) => fields.find((f) => f.api_name === name) || null;

  // ---- the three pitch fields ---------------------------------------------
  const pitched = findCustom(fields, CUSTOM.pitched);
  const pitchedDate = findCustom(fields, CUSTOM.pitchedDate);
  const courseCategory = findCustom(fields, CUSTOM.courseCategory);

  // ---- the deal pipeline (Sale): layout and/or sub-pipeline -----------------------
  const layout = matchName(layouts, (l) => l.name);
  const subField = (layout && layoutField(layout, 'Sub_Pipeline')) || byApi('Sub_Pipeline');
  const subValues = (subField && subField.pick_list_values) || [];
  const subValue =
    matchName(subValues, (v) => v.display_value) ||
    // A pipeline layout with exactly one sub-pipeline: that one is it.
    (layout && subValues.length === 1 ? subValues[0] : null);

  // Stages: the sub-pipeline's own mapping, else the layout's Stage picklist,
  // else the module-wide one.
  // Bigin returns the layout's track on every record as `Pipeline: "Sale
  // Standard"` — and it is NOT in /settings/fields, so the only place to learn
  // the exact value is a real record in that layout. Sent back verbatim on
  // create; when no recent record is in the layout, only Layout is sent.
  let pipelineValue = null;
  if (layout) {
    const recent = await zoho.apiGet('/Deals?per_page=200&sort_by=Modified_Time&sort_order=desc');
    const rows = (recent.ok && recent.json && recent.json.data) || [];
    const hit = rows.find(
      (r) => r.Layout && String(r.Layout.id) === String(layout.id) && typeof r.Pipeline === 'string' && r.Pipeline.trim()
    );
    if (hit) pipelineValue = hit.Pipeline;
  }

  let stages = mappedStages(subValue);
  if (!stages.length) stages = optionsOf(layout && layoutField(layout, 'Stage'));
  if (!stages.length) stages = optionsOf(byApi('Stage'));

  const missing = [];
  if (!pitched) missing.push(CUSTOM.pitched.label);
  if (!pitchedDate) missing.push(CUSTOM.pitchedDate.label);
  if (!courseCategory) missing.push(CUSTOM.courseCategory.label);
  if (!layout && !subValue) missing.push(`pipeline "${PIPELINE}"`);
  if (!stages.length) missing.push('Stage options');

  return {
    pitched: pitched ? { apiName: pitched.api_name } : null,
    // `type` decides the wire shape: a datetime field needs a time, a
    // multi-select picklist takes an array.
    pitchedDate: pitchedDate ? { apiName: pitchedDate.api_name, type: pitchedDate.data_type || 'date' } : null,
    courseCategory: courseCategory
      ? {
          apiName: courseCategory.api_name,
          type: courseCategory.data_type || 'picklist',
          options: optionsOf(courseCategory),
        }
      : null,
    pipeline: {
      name: PIPELINE,
      layout: layout ? { id: String(layout.id), name: layout.name } : null,
      subPipeline: subValue ? subValue.actual_value || subValue.display_value : null,
      // The track name as Bigin's own records carry it ("Sale Standard").
      pipelineValue,
      // A `Pipeline` LOOKUP field, if an account has one, takes the layout id.
      hasPipelineField: Boolean(byApi('Pipeline')),
    },
    stages,
    missing,
  };
}

// When Bigin's metadata endpoint is failing, the sync must not ask again for
// every deal it upserts (a poll walks thousands) — wait this long between tries.
const RETRY_AFTER_FAIL_MS = 5 * 60 * 1000;
let lastFailAt = 0;

const makeCache = () =>
  createSwrCache({
    name: 'dealFields',
    ttlMs: CACHE_TTL_MS,
    load: () =>
      load().catch((err) => {
        lastFailAt = Date.now();
        throw err;
      }),
  });
let cache = makeCache();

/** The resolved metadata. Rejects only when Bigin has never answered. */
const getDealFields = () => cache.get();

/**
 * The three pitch API names, for the READ side (dealStore's hydrate).
 *
 * Never rejects and never blocks a deal upsert on metadata: when Bigin's field
 * list is unavailable, the labels' natural API names stand in.
 */
async function pitchApiNames() {
  let meta = cache.value();
  if (!meta && zoho.isConfigured() && Date.now() - lastFailAt > RETRY_AFTER_FAIL_MS) {
    meta = await cache.get().catch(() => null);
  }
  return {
    pitched: (meta && meta.pitched && meta.pitched.apiName) || env.str(CUSTOM.pitched.env, 'Pitched'),
    pitchedDate:
      (meta && meta.pitchedDate && meta.pitchedDate.apiName) || env.str(CUSTOM.pitchedDate.env, 'Pitched_Date'),
    courseCategory:
      (meta && meta.courseCategory && meta.courseCategory.apiName) ||
      env.str(CUSTOM.courseCategory.env, 'Course_Category'),
  };
}

module.exports = {
  getDealFields,
  pitchApiNames,
  invalidateDealFields: () => cache.invalidate(),
  // Tests only: an empty cache and no recorded failure — as at boot.
  _resetForTests: () => {
    cache = makeCache();
    lastFailAt = 0;
  },
};
