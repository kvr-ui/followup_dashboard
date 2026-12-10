// How the deal form finds its pipeline, stages and pitch fields in Bigin's
// metadata — every shape that metadata can plausibly take.

const test = require('node:test');
const assert = require('node:assert/strict');

const { install, PICK } = require('./fakeBigin');
const state = install();
const fieldsSvc = require('../dealFields');

async function fresh(mutate) {
  state.reset();
  if (mutate) mutate(state.bigin);
  fieldsSvc._resetForTests();
  return fieldsSvc.getDealFields();
}

test.afterEach(() => {
  for (const k of ['BIGIN_FIELD_PITCHED', 'BIGIN_FIELD_PITCHED_DATE', 'BIGIN_FIELD_COURSE_CATEGORY']) delete process.env[k];
});

// ---- the pipeline ------------------------------------------------------------

test('picks "Sale" — not "Sales Pipeline", which is listed first', async () => {
  const meta = await fresh();
  assert.deepEqual(meta.pipeline.layout, { id: 'L2', name: 'Sale' });
  assert.deepEqual(meta.stages, ['New', 'Pitched', 'Closed with Sale', 'Closed without Sale']);
  assert.deepEqual(meta.missing, []);
});

test('pipeline name match ignores case and extra spaces', async () => {
  const meta = await fresh((b) => {
    b.layouts[1].name = '  SALE ';
  });
  assert.equal(meta.pipeline.layout.id, 'L2');
});

test('"Sale Standard" is accepted as Sale (whole-word prefix)', async () => {
  const meta = await fresh((b) => {
    b.layouts = [b.layouts[0], { ...b.layouts[1], name: 'Sale Standard' }];
  });
  assert.equal(meta.pipeline.layout.name, 'Sale Standard');
});

test('with only "Sales Pipeline" and "SAYL", Sale is reported missing — never a wrong pipeline', async () => {
  const meta = await fresh((b) => {
    b.layouts = [b.layouts[0], b.layouts[2]];
  });
  assert.equal(meta.pipeline.layout, null);
  assert.ok(meta.missing.includes('pipeline "Sale"'));
});

test('Sale as a Sub_Pipeline value (no layout) is found, with its mapped stages', async () => {
  const meta = await fresh((b) => {
    b.layouts = [];
    b.fields.push({
      api_name: 'Sub_Pipeline',
      field_label: 'Sub-Pipeline',
      pick_list_values: [
        { display_value: 'Sales Pipeline', actual_value: 'Sales Pipeline', maps: [{ api_name: 'Stage', pick_list_values: PICK('X') }] },
        { display_value: 'Sale', actual_value: 'Sale', maps: [{ api_name: 'Stage', pick_list_values: PICK('-None-', 'S1', 'S2') }] },
      ],
    });
  });
  assert.equal(meta.pipeline.layout, null);
  assert.equal(meta.pipeline.subPipeline, 'Sale');
  assert.deepEqual(meta.stages, ['S1', 'S2']);
  assert.deepEqual(meta.missing, []);
});

test('a Sale layout with one sub-pipeline sends that sub-pipeline', async () => {
  const meta = await fresh((b) => {
    b.layouts[1].sections.push({
      fields: [{ api_name: 'Sub_Pipeline', pick_list_values: [{ display_value: 'Sale Standard', actual_value: 'Sale Standard' }] }],
    });
  });
  assert.equal(meta.pipeline.layout.id, 'L2');
  assert.equal(meta.pipeline.subPipeline, 'Sale Standard');
});

test('no stage list on the layout: falls back to the module-wide Stage picklist', async () => {
  const meta = await fresh((b) => {
    b.layouts[1].sections = [];
  });
  assert.deepEqual(meta.stages, ['Module Stage']);
});

test('no stages anywhere is reported missing', async () => {
  const meta = await fresh((b) => {
    b.layouts[1].sections = [];
    b.fields = b.fields.filter((f) => f.api_name !== 'Stage');
  });
  assert.ok(meta.missing.includes('Stage options'));
});

test('layouts endpoint failing still resolves through fields (and reports the pipeline missing)', async () => {
  const meta = await fresh((b) => {
    b.layoutsFail = true;
  });
  assert.equal(meta.pitched.apiName, 'Pitched');
  assert.ok(meta.missing.includes('pipeline "Sale"'));
});

test('a Pipeline lookup field is detected so it can be sent too', async () => {
  const meta = await fresh((b) => {
    b.fields.push({ api_name: 'Pipeline', field_label: 'Pipeline', data_type: 'lookup' });
  });
  assert.equal(meta.pipeline.hasPipelineField, true);
});

// ---- the pitch fields ----------------------------------------------------------

test('custom API names are found by label, case- and space-insensitively', async () => {
  const meta = await fresh((b) => {
    b.fields = b.fields.map((f) =>
      f.api_name === 'Pitched_Date' ? { ...f, api_name: 'Pitched_Date1', field_label: ' pitched   DATE ' } : f
    );
  });
  assert.equal(meta.pitchedDate.apiName, 'Pitched_Date1');
});

test('picklist options drop "-None-" and keep Bigin order', async () => {
  const meta = await fresh();
  assert.deepEqual(meta.courseCategory.options, ['F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12']);
});

test('field types are carried (datetime, multi-select)', async () => {
  const meta = await fresh((b) => {
    b.fields.find((f) => f.api_name === 'Pitched_Date').data_type = 'datetime';
    b.fields.find((f) => f.api_name === 'Course_Category').data_type = 'multiselectpicklist';
  });
  assert.equal(meta.pitchedDate.type, 'datetime');
  assert.equal(meta.courseCategory.type, 'multiselectpicklist');
});

test('each missing pitch field is named', async () => {
  const meta = await fresh((b) => {
    b.fields = b.fields.filter((f) => !['Pitched', 'Course_Category'].includes(f.api_name));
  });
  assert.equal(meta.pitched, null);
  assert.equal(meta.courseCategory, null);
  assert.deepEqual(meta.missing, ['Pitched', 'Course Category']);
});

test('an env override pins the API name, even if the label was renamed', async () => {
  process.env.BIGIN_FIELD_PITCHED = 'Was_Pitched';
  const meta = await fresh((b) => {
    b.fields.push({ api_name: 'Was_Pitched', field_label: 'Pitch done?', data_type: 'boolean' });
  });
  assert.equal(meta.pitched.apiName, 'Was_Pitched');
});

// ---- caching and failure -----------------------------------------------------

test('metadata is cached: a second read makes no Bigin call', async () => {
  await fresh();
  const before = state.gets.length;
  await fieldsSvc.getDealFields();
  assert.equal(state.gets.length, before);
});

test('fields endpoint down: getDealFields rejects', async () => {
  await assert.rejects(
    fresh((b) => {
      b.fieldsFail = true;
    }),
    /fields down/
  );
});

test('fields endpoint down: the sync falls back to default names and backs off', async () => {
  state.reset();
  state.bigin.fieldsFail = true;
  fieldsSvc._resetForTests(); // cold, as right after a restart

  const names = await fieldsSvc.pitchApiNames();
  assert.deepEqual(names, { pitched: 'Pitched', pitchedDate: 'Pitched_Date', courseCategory: 'Course_Category' });
  const callsAfterFirst = state.gets.length;

  // A poll upserting many deals must not hammer the failing endpoint.
  for (let i = 0; i < 20; i += 1) await fieldsSvc.pitchApiNames();
  assert.equal(state.gets.length, callsAfterFirst);
});

test('a rejected write invalidates: the form gets the old list once, then the new one', async () => {
  await fresh();
  state.bigin.fields.find((f) => f.api_name === 'Course_Category').pick_list_values.push({ display_value: 'New Course' });
  fieldsSvc.invalidateDealFields();
  await fieldsSvc.getDealFields(); // stale copy now, refresh behind
  await new Promise((r) => setImmediate(r));
  const meta = await fieldsSvc.getDealFields();
  assert.ok(meta.courseCategory.options.includes('New Course'));
});

test('pitchApiNames uses the resolved names once metadata loads', async () => {
  await fresh((b) => {
    b.fields.find((f) => f.api_name === 'Course_Category').api_name = 'Course_Category1';
  });
  const names = await fieldsSvc.pitchApiNames();
  assert.equal(names.courseCategory, 'Course_Category1');
});
