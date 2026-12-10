// Browser test for the deal form: the REAL app in headless Chrome, against the
// mock API (mockApi.mjs). Drives it the way a rep would — clicks, typing,
// dropdowns — and checks what the page shows and what it sends.
//
//   npm run test:e2e          (needs google-chrome; CHROME=/path/to/chrome to override)
//
// No dependencies: Chrome is driven over the DevTools protocol with Node's
// built-in WebSocket. Screenshots land in e2e/screenshots/ (git-ignored).

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { startMockApi, PITCH_DATES } from './mockApi.mjs';
import { E2E_APP_PORT, E2E_API_PORT } from './vite.config.js';

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, 'screenshots');
const CHROME = process.env.CHROME || 'google-chrome';
const DEBUG_PORT = 9339;
const APP = `http://127.0.0.1:${E2E_APP_PORT}`;
const LEAD = `${APP}/#/lead/9986410009`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// ---- a minimal DevTools client ---------------------------------------------------

async function connect() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return cdp(page.webSocketDebuggerUrl);
    } catch {
      /* Chrome still starting */
    }
    await sleep(200);
  }
  throw new Error('Chrome did not open a debuggable page');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return new Promise((resolve) => (ws.onopen = () => resolve({ send, errors, close: () => ws.close() })));
}

// Helpers injected into every page: find by visible text, set a React-controlled value.
const PAGE_HELPERS = `
window.__e2e = {
  all(sel) { return [...document.querySelectorAll(sel)]; },
  byText(sel, text) {
    return this.all(sel).find((el) => el.textContent.replace(/\\s+/g, ' ').trim() === text) || null;
  },
  containing(sel, text) {
    return this.all(sel).find((el) => el.textContent.includes(text)) || null;
  },
  fieldByLabel(label) {
    const l = this.all('.deal-field').find((f) => f.querySelector('.field-label')?.textContent.replace(' *', '').trim() === label);
    return l ? l.querySelector('input, select, textarea') : null;
  },
  set(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  },
};`;

function page(client) {
  const evaluate = async (expr) => {
    const r = await client.send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`in page: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  const waitFor = async (expr, what, timeout = 6000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evaluate(`return Boolean(${expr});`).catch(() => false)) return;
      await sleep(80);
    }
    throw new Error(`timed out waiting for: ${what}`);
  };
  const shot = async (name) => {
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const goto = async (url) => {
    await client.send('Page.navigate', { url });
    await sleep(300);
  };
  return { evaluate, waitFor, shot, goto };
}

// ---- the scenarios ------------------------------------------------------------------

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✔ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`✖ ${name}\n    ${err.message}`);
  }
}

async function run() {
  mkdirSync(SHOTS, { recursive: true });
  const { server: api, state } = await startMockApi(E2E_API_PORT);
  const vite = await createServer({ configFile: join(here, 'vite.config.js') });
  await vite.listen();

  const profileDir = mkdtempSync(join(tmpdir(), 'deal-e2e-'));
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--window-size=1440,1000', 'about:blank'],
    { stdio: 'ignore' }
  );

  let client;
  try {
    client = await connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_HELPERS });
    const p = page(client);
    const E = 'window.__e2e';
    const toastText = () => p.evaluate(`return [...document.querySelectorAll('.toast')].map((t) => t.className.replace('toast ', '') + ': ' + t.querySelector('.toast-msg').textContent);`);
    const waitToast = (kind, text) => p.waitFor(`[...document.querySelectorAll('.toast-${kind} .toast-msg')].some((t) => t.textContent.includes(${JSON.stringify(text)}))`, `${kind} toast "${text}"`);
    const clearToasts = () => p.evaluate(`document.querySelectorAll('.toast-close').forEach((b) => b.click());`);
    const fieldError = (label) => p.evaluate(`const f = ${E}.fieldByLabel(${JSON.stringify(label)}).closest('.deal-field'); return f.classList.contains('has-error') ? f.querySelector('.deal-field-error').textContent : null;`);
    const clickSave = () => p.evaluate(`${E}.byText('button', 'Save').click();`);

    // Log in: the app reads its token from localStorage. Set it from the lead URL
    // (the login screen) — the home dashboard is not what this test is about.
    await p.goto(LEAD);
    await p.evaluate(`localStorage.setItem('fd_token', 'e2e-token');`);
    client.errors.length = 0;

    const openDealsTab = async () => {
      await p.goto('about:blank');
      await p.goto(LEAD);
      await p.waitFor(`${E}.containing('h1, h2, .lp-header, body', 'Aparna Sundar')`, 'the lead page');
      // The lead page's own tab strip — the sidebar also has a "Deals" link.
      await p.waitFor(`${E}.containing('.lp-tabs [role=tab]', 'Deals')`, 'the Deals tab');
      await p.evaluate(`${E}.containing('.lp-tabs [role=tab]', 'Deals').click();`);
    };

    await step('Deals tab shows "+ Deal", the pitch on each deal, and "Edit pitch"', async () => {
      await openDealsTab();
      await p.waitFor(`${E}.byText('button', '+ Deal')`, '"+ Deal" button');
      const card = await p.evaluate(`return ${E}.containing('.lp-item', 'Aparna — FS 11').textContent;`);
      assert.match(card, /Pitched/);
      assert.match(card, /Course category\s*FS - 11/);
      assert.ok(await p.evaluate(`return Boolean(${E}.byText('button', 'Edit pitch'));`));
      await p.shot('1-deals-tab');
    });

    await step('"+ Deal" opens the form on the Sale pipeline with Bigin\'s stages and courses', async () => {
      await p.evaluate(`${E}.byText('button', '+ Deal').click();`);
      await p.waitFor(`${E}.containing('.deal-form-pipeline', 'Sale')`, 'Pipeline: Sale');
      await p.waitFor(`${E}.fieldByLabel('Stage')?.options.length > 1`, "Bigin's stages");
      const stages = await p.evaluate(`return [...${E}.fieldByLabel('Stage').options].map((o) => o.textContent);`);
      assert.deepEqual(stages, ['Choose a stage', 'New Lead', 'In Progress', 'Later', 'Closed with Sale', 'Closed without Sale']);
      const courses = await p.evaluate(`return [...${E}.fieldByLabel('Course category').options].map((o) => o.textContent);`);
      assert.deepEqual(courses, ['-None-', 'F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12']);
      assert.equal(await p.evaluate(`return ${E}.fieldByLabel('Deal name').value;`), 'Aparna Sundar'); // prefilled
    });

    await step('Save with no stage: Stage turns red, a toast says why, nothing is sent', async () => {
      const before = state.requests.length;
      assert.equal(await p.evaluate(`return ${E}.byText('button', 'Save').disabled;`), false, 'Save must be clickable');
      assert.equal(await p.evaluate(`return ${E}.fieldByLabel('Pitched date').disabled;`), true);
      await clickSave();
      await waitToast('error', 'Choose a stage');
      assert.equal(await fieldError('Stage'), 'Choose a stage');
      assert.equal(await p.evaluate(`return document.activeElement === ${E}.fieldByLabel('Stage');`), true, 'focus moves to the problem');
      assert.equal(state.requests.length, before);
      await p.shot('2a-validation-stage');
      // fixing the field clears its red at once
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Stage'), 'New Lead');`);
      assert.equal(await fieldError('Stage'), null);
      await clearToasts();
    });

    await step('several problems at once: each field red, one toast counts them', async () => {
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Deal name'), '   ');`);
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Amount (₹)'), '-5');`);
      await clickSave();
      await waitToast('error', 'Please fix 2 highlighted fields');
      assert.equal(await fieldError('Deal name'), 'Enter a deal name');
      assert.equal(await fieldError('Amount (₹)'), 'Amount must be zero or more');
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Deal name'), 'Aparna Sundar');`);
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Amount (₹)'), '');`);
      await clearToasts();
    });

    await step('ticking Pitched fills today, caps the date at today, and requires it', async () => {
      await p.evaluate(`document.querySelector('.deal-check input').click();`);
      const date = await p.evaluate(
        `const el = ${E}.fieldByLabel('Pitched date'); return { value: el.value, max: el.max, disabled: el.disabled, required: el.required };`
      );
      assert.deepEqual(date, { value: today(), max: today(), disabled: false, required: false });
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Pitched date'), '');`);
      await clickSave();
      await waitToast('error', 'Pick the date it was pitched');
      assert.equal(await fieldError('Pitched date'), 'Pick the date it was pitched');
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Pitched date'), '2099-01-01');`);
      await clickSave();
      await waitToast('error', 'cannot be in the future');
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Pitched date'), '${today()}');`);
      assert.equal(state.requests.length, 0, 'nothing reached the server');
      await clearToasts();
    });

    await step('Save sends exactly the form to POST /api/deals, closes, and the new deal appears', async () => {
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Course category'), 'FS - 12');`);
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Amount (₹)'), '35000');`);
      await p.shot('2-create-filled');
      await p.evaluate(`${E}.byText('button', 'Save').click();`);
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      await waitToast('success', 'Deal “Aparna Sundar” created in Bigin');
      const req = state.requests.at(-1);
      assert.equal(req.method, 'POST');
      assert.deepEqual(req.body, {
        phoneKey: '9986410009',
        dealName: 'Aparna Sundar',
        stage: 'New Lead',
        closingDate: null,
        amount: '35000',
        description: '',
        pitched: true,
        pitchedDate: today(),
        courseCategory: 'FS - 12',
      });
      await p.waitFor(`${E}.all('.lp-item').length === 2`, 'the new deal in the list');
      await p.shot('3-after-create');
      await clearToasts();
    });

    await step('Edit pitch, course only, on a deal ticked in Bigin with NO date — sends just the course', async () => {
      await p.evaluate(`${E}.containing('.lp-item', 'Aparna — FS 11').querySelector('.lp-deal-edit').click();`);
      await p.waitFor(`${E}.containing('h2', 'Pitch — Aparna — FS 11')`, 'the edit drawer');
      assert.equal(await p.evaluate(`return document.querySelector('.deal-check input').checked;`), true);
      const before = state.requests.length;
      await clickSave(); // nothing changed yet
      await waitToast('info', 'Nothing to save');
      assert.equal(state.requests.length, before);
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Course category'), 'FS - 10');`);
      await p.shot('4-edit-course-only');
      await p.evaluate(`${E}.byText('button', 'Save').click();`);
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      const req = state.requests.at(-1);
      assert.equal(req.method, 'PATCH');
      assert.equal(req.path, '/api/deals/555');
      assert.deepEqual(req.body, { courseCategory: 'FS - 10' });
      await waitToast('success', 'Pitch updated in Bigin');
      await clearToasts();
    });

    await step('Edit pitch: unticking sends pitched:false and clears the date', async () => {
      await p.evaluate(`${E}.containing('.lp-item', 'Aparna Sundar').querySelector('.lp-deal-edit').click();`);
      await p.waitFor(`document.querySelector('.deal-form')`, 'the edit drawer');
      await p.evaluate(`document.querySelector('.deal-check input').click();`);
      assert.equal(await p.evaluate(`return ${E}.fieldByLabel('Pitched date').value;`), '');
      await p.evaluate(`${E}.byText('button', 'Save').click();`);
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      assert.deepEqual(state.requests.at(-1).body, { pitched: false, pitchedDate: null });
    });

    await step("a server refusal is shown in the drawer, which stays open with the rep's input", async () => {
      state.failNext = { status: 403, message: 'You can only add deals to your own leads' };
      await p.evaluate(`${E}.byText('button', '+ Deal').click();`);
      await p.waitFor(`${E}.fieldByLabel('Stage')?.options.length > 1`, 'the form');
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Stage'), 'Later');`);
      await p.evaluate(`${E}.byText('button', 'Save').click();`);
      await p.waitFor(`${E}.containing('.drawer .error', 'You can only add deals to your own leads')`, 'the error message');
      await waitToast('error', 'You can only add deals to your own leads');
      assert.equal(await p.evaluate(`return ${E}.fieldByLabel('Stage').value;`), 'Later');
      await p.shot('5-server-error');
      await clearToasts();
    });

    await step('a duplicate (409) is not an error: info toast, drawer closes, list refreshes', async () => {
      state.failNext = { status: 409, message: 'This deal was created a moment ago — refresh the page to see it' };
      await clickSave();
      await waitToast('info', 'created a moment ago');
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      assert.equal(await p.evaluate(`return document.querySelectorAll('.toast-error').length;`), 0);
      await clearToasts();
      await p.evaluate(`${E}.byText('button', '+ Deal').click();`); // reopen for the Escape step
      await p.waitFor(`document.querySelector('.deal-form')`, 'the drawer');
    });

    await step('a deal deleted in Bigin (410): error toast, drawer closes, the deal leaves the list', async () => {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      const before = await p.evaluate(`return document.querySelectorAll('.lp-deal-edit').length;`);
      state.failNext = { status: 410, message: 'This deal was deleted in Bigin. It has been removed from the dashboard.' };
      await p.evaluate(`document.querySelector('.lp-deal-edit').click();`);
      // Save is disabled (and says "Loading…") until Bigin's options arrive.
      await p.waitFor(`${E}.byText('button', 'Save') && !${E}.byText('button', 'Save').disabled`, 'Save to be ready');
      await p.evaluate(`${E}.byText('label', 'Pitched').querySelector('input').click();`);
      await clickSave();
      await waitToast('error', 'deleted in Bigin');
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      await p.waitFor(`document.querySelectorAll('.lp-deal-edit').length === ${before} - 1`, 'the deal to disappear');
      await p.shot('7-deleted-in-bigin');
      await clearToasts();
      await p.evaluate(`${E}.byText('button', '+ Deal').click();`); // reopen for the Escape step
      await p.waitFor(`document.querySelector('.deal-form')`, 'the drawer');
    });

    await step('Escape closes the drawer without saving', async () => {
      const before = state.requests.length;
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await p.waitFor(`!document.querySelector('.deal-form')`, 'the drawer to close');
      assert.equal(state.requests.length, before);
    });

    await step('Bigin missing a field: the form says so and Save is disabled', async () => {
      state.formOptions = { ...state.formOptions, missing: ['Course Category'] };
      await p.evaluate(`${E}.byText('button', '+ Deal').click();`);
      await p.waitFor(`${E}.containing('.drawer .error', 'Bigin is missing Course Category')`, 'the missing-field message');
      await p.evaluate(`${E}.set(${E}.fieldByLabel('Stage'), 'Later');`);
      assert.equal(await p.evaluate(`return ${E}.byText('button', 'Save').disabled;`), true);
      state.formOptions = { ...state.formOptions, missing: [] };
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    });

    await step('Bigin not connected: the Deals tab explains why, and offers no "+ Deal" or "Edit pitch"', async () => {
      state.zohoSync = false;
      await openDealsTab();
      await p.waitFor(`${E}.containing('.hint', 'Bigin is not connected')`, 'the not-connected hint');
      assert.equal(await p.evaluate(`return Boolean(${E}.byText('button', '+ Deal'));`), false);
      assert.equal(await p.evaluate(`return Boolean(${E}.byText('button', 'Edit pitch'));`), false);
      await p.shot('6-not-connected');
      state.zohoSync = true;
    });

    await step('a lead with no Bigin contact: explained, no "+ Deal"', async () => {
      state.biginContactId = null;
      await openDealsTab();
      await p.waitFor(`${E}.containing('.hint', 'no contact in Bigin')`, 'the no-contact hint');
      assert.equal(await p.evaluate(`return Boolean(${E}.byText('button', '+ Deal'));`), false);
      state.biginContactId = 'C1';
    });

    // ---- Leads page: Pitched / Pitched date / Course category filters ----
    const filter = (label) => `[...document.querySelectorAll('.filter-bar label, label')].find((l) => l.firstChild?.textContent.trim() === ${JSON.stringify(label)})?.querySelector('select, input')`;
    const lastQuery = () => state.leadQueries[state.leadQueries.length - 1] || {};
    const waitQuery = (pred, what) => p.waitFor(`true`, what).then(async () => {
      const end = Date.now() + 6000;
      while (Date.now() < end) { if (pred(lastQuery())) return; await sleep(80); }
      throw new Error(`timed out waiting for query: ${what} — last ${JSON.stringify(lastQuery())}`);
    });

    await step('Leads page: Pitch column shows Pitched, the date and the courses', async () => {
      await p.goto(`${APP}/#/leads/all`);
      await p.waitFor(`${E}.byText('th', 'Pitch')`, 'the Pitch column');
      await p.waitFor(`${E}.containing('tr', 'Aparna Sundar')`, 'rows');
      const cell = (name) => p.evaluate(`const tr = ${E}.containing('tbody tr', ${JSON.stringify(name)}); const i = [...document.querySelectorAll('thead th')].findIndex((th) => th.textContent === 'Pitch'); return tr.children[i].textContent;`);
      assert.match(await cell('Aparna Sundar'), /Pitched.*Dec.*FS - 11/);
      assert.match(await cell('Kannan R'), /^PitchedF2F - Intermediate, FS - 11$/); // pitched, no date
      assert.equal(await cell('No Pitch'), '—');
      await p.shot('8-leads-pitch-column');
    });

    await step('Leads page: the three filters offer counts and send the right query', async () => {
      const opts = (label) => p.evaluate(`return [...${filter(label)}.options].map((o) => o.textContent);`);
      assert.deepEqual(await opts('Pitched'), ['All', 'Yes (2)', 'No (1)']);
      assert.deepEqual(await opts('Course category'), ['All', 'No course (1)', 'F2F - Intermediate (2)', 'FS - 11 (1)']);

      await p.evaluate(`${E}.set(${filter('Pitched')}, 'yes');`);
      await waitQuery((q) => q.pitched === 'yes', 'pitched=yes');
      await p.evaluate(`${E}.set(${filter('Pitched from')}, '2026-12-01');`);
      await waitQuery((q) => q.pitchedFrom === '2026-12-01', 'pitchedFrom');
      // The second "to" on the bar belongs to the pitched range (the first is Created).
      await p.evaluate(`[...document.querySelectorAll('label')].filter((l) => l.firstChild?.textContent.trim() === 'to')[1].querySelector('input') && ${E}.set([...document.querySelectorAll('label')].filter((l) => l.firstChild?.textContent.trim() === 'to')[1].querySelector('input'), '2026-12-10');`);
      await waitQuery((q) => q.pitchedTo === '2026-12-10', 'pitchedTo');
      await p.evaluate(`${E}.set(${filter('Course category')}, 'FS - 11');`);
      await waitQuery((q) => q.course === 'FS - 11', 'course');
      const q = lastQuery();
      assert.deepEqual(
        { pitched: q.pitched, pitchedFrom: q.pitchedFrom, pitchedTo: q.pitchedTo, course: q.course, page: q.page },
        { pitched: 'yes', pitchedFrom: '2026-12-01', pitchedTo: '2026-12-10', course: 'FS - 11', page: '1' }
      );
      assert.equal(q.from, undefined, 'the Created range is untouched');
      await p.shot('9-leads-filtered');
    });

    await step('Leads page: a chosen course that vanishes from the data stays selected, shown as (0)', async () => {
      state.leadCourses = [{ name: 'F2F - Intermediate', count: 2 }];
      await p.evaluate(`${E}.byText('button', 'Refresh')?.click() ?? [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Refresh')).click();`);
      await p.waitFor(`[...${filter('Course category')}.options].some((o) => o.textContent === 'FS - 11 (0)')`, 'the kept option');
      assert.equal(await p.evaluate(`return ${filter('Course category')}.value;`), 'FS - 11');
      state.leadCourses = [{ name: 'F2F - Intermediate', count: 2 }, { name: 'FS - 11', count: 1 }];
    });

    await step('Leads page: Clear resets the pitch filters too', async () => {
      await p.evaluate(`${E}.byText('button', 'Clear').click();`);
      await waitQuery((q) => !q.pitched && !q.pitchedFrom && !q.pitchedTo && !q.course, 'no pitch params');
      for (const label of ['Pitched', 'Pitched from', 'Course category']) {
        assert.equal(await p.evaluate(`return ${filter(label)}.value;`), '', label);
      }
    });

    // ---- Pitches page ----
    const { THIS_1ST, TODAY, PREV_15TH } = PITCH_DATES;
    const lastPitchQ = () => state.pitchQueries[state.pitchQueries.length - 1] || {};
    const waitPitchQ = async (pred, what) => {
      const end = Date.now() + 6000;
      while (Date.now() < end) {
        // The page sends the slice AND its comparison period (for the KPI
        // deltas): the slice is one of the last two requests.
        if (state.pitchQueries.slice(-2).some(pred)) return;
        await sleep(80);
      }
      throw new Error(`timed out waiting for pitch query: ${what} — last ${JSON.stringify(lastPitchQ())}`);
    };
    const stat = (label) => p.evaluate(`return ${E}.containing('.stat-card', ${JSON.stringify(label)})?.querySelector('.stat-value')?.textContent ?? null;`);
    const repRows = () => p.evaluate(`const s = ${E}.all('.section-card').find((x) => /Pitches by rep/.test(x.querySelector('.section-title')?.textContent || '')); return [...s.querySelectorAll('tbody tr')].map((tr) => [tr.children[0].textContent, tr.children[1].textContent]);`);
    const waitPitches = (n) => p.waitFor(`${E}.containing('.stat-card', 'Pitches ·')?.querySelector('.stat-value')?.textContent === ${JSON.stringify(String(n))}`, `${n} pitches`);
    const openPitches = async () => {
      await p.goto('about:blank');
      await p.goto(`${APP}/#/pitches/overview`);
      await p.waitFor(`${E}.containing('.stat-card', 'Pitches ·')`, 'the Pitches page');
    };

    await step('Pitches (admin): in the sidebar right under Deals; opens on This month', async () => {
      state.me = { name: 'Venkat', role: 'admin', email: 'boss@focas.com' };
      await openPitches();
      const nav = await p.evaluate(`return [...document.querySelectorAll('.side-nav button, nav button, nav a')].map((b) => b.textContent.trim()).filter(Boolean);`);
      assert.equal(nav[nav.indexOf('Deals') + 1], 'Pitches', JSON.stringify(nav));
      await waitPitchQ((q) => q.from === THIS_1ST && q.to === TODAY, 'this month');
      assert.equal(await p.evaluate(`return ${E}.byText('button', 'This month').getAttribute('aria-pressed');`), 'true');
      await waitPitches(4);
    });

    await step('Pitches (admin): every rep has a row (zero included), split by course', async () => {
      const rows = await repRows();
      assert.deepEqual(rows, [['Balaji', '2'], ['Veera', '2'], ['Idle Rep', '0']]);
      // Course columns live in the grid, most pitched first, then Total.
      const heads = await p.evaluate(`return [...document.querySelectorAll('table.pitch-matrix thead th')].map((t) => t.textContent);`);
      assert.deepEqual(heads, ['Rep', 'FS - 11', 'Final', 'Total']);
      assert.equal(await stat('Reps pitching'), '2');
      assert.equal(await stat('Won after pitch'), '1');
      assert.match(await p.evaluate(`return ${E}.containing('.stat-card', 'Won after pitch').textContent;`), /25% of pitches/);
      // Ticked Pitched without a Pitched Date: in the list on its created day, marked.
      await p.waitFor(`${E}.containing('.pitch-no-date-note', '1 pitch is ticked Pitched in Bigin without a Pitched Date')`, 'the no-Pitched-Date note');
      const aaksah = await p.evaluate(`const tr = [...document.querySelectorAll('tbody tr')].find((x) => x.textContent.includes('Aaksah')); return tr && tr.children[0].textContent;`);
      assert.match(aaksah || '', /No Pitched Date · deal created/);
      // The undated pitch is called out, not silently missing.
      await p.waitFor(`${E}.containing('.pitch-undated', '1 pitched deal has no date at all')`, 'the undated note');
      await p.shot('10-pitches-admin');
    });

    await step('Pitches: Previous month', async () => {
      await p.evaluate(`${E}.byText('button', 'Previous month').click();`);
      const prev = new Date(new Date().getFullYear(), new Date().getMonth(), 0);
      const prevLast = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}-${String(prev.getDate()).padStart(2, '0')}`;
      await waitPitchQ((q) => q.from === PREV_15TH.slice(0, 8) + '01' && q.to === prevLast, 'previous month');
      await waitPitches(1);
      // The pitched-deals list (the table with a "Pitched date" column).
      const listText = `const t = [...document.querySelectorAll('table')].find((x) => [...x.querySelectorAll('th')].some((th) => th.textContent === 'Pitched date')); return t.querySelector('tbody').textContent;`;
      assert.match(await p.evaluate(listText), /Old Lead/);
      assert.doesNotMatch(await p.evaluate(listText), /Aparna Sundar/);
    });

    await step('Pitches: "see All time" includes the undated pitch, listed last as "No date"', async () => {
      await p.evaluate(`document.querySelectorAll('.stat-card').length; [...document.querySelectorAll('button')].find((b) => b.textContent === 'This month').click();`);
      await waitPitches(4);
      await p.evaluate(`document.querySelector('.pt-note button.link').click();`);
      await waitPitchQ((q) => !q.from && !q.to, 'all time');
      await waitPitches(6);
      const last = await p.evaluate(`const rows = [...document.querySelectorAll('tbody tr')].filter((tr) => tr.textContent.includes('Undated Lead')); return rows[rows.length - 1]?.children[0].textContent;`);
      assert.equal(last, 'No date');
      assert.equal(await p.evaluate(`return Boolean(${E}.containing('.pitch-undated', 'no date at all'));`), false, 'no "see All time" note in All time');
      assert.ok(await p.evaluate(`return Boolean(document.querySelector('.pitch-no-date-note'));`), 'the no-Pitched-Date note stays');
    });

    await step('Pitches: click a rep to drill in, click again to see everyone', async () => {
      await p.evaluate(`[...document.querySelectorAll('tbody tr')].find((tr) => tr.children[0].textContent === 'Veera').click();`);
      await waitPitchQ((q) => q.owner === 'other@focas.com', 'owner');
      await waitPitches(4);
      assert.deepEqual(await repRows(), [['Veera', '4']]);
      assert.equal(await p.evaluate(`return ${filter('Rep')}.value;`), 'other@focas.com');
      await p.evaluate(`[...document.querySelectorAll('tbody tr')].find((tr) => tr.children[0].textContent === 'Veera').click();`);
      await waitPitchQ((q) => !q.owner, 'owner cleared');
      await waitPitches(6);
    });

    await step('Pitches: click a course to filter; the select follows', async () => {
      await p.evaluate(`[...document.querySelectorAll('.cb-row')].find((b) => b.querySelector('.cb-name').textContent === 'FS - 11').click();`);
      assert.equal(await p.evaluate(`return [...document.querySelectorAll('.cb-row.is-on .cb-name')].map((x) => x.textContent).join();`), 'FS - 11');
      await waitPitchQ((q) => q.course === 'FS - 11', 'course');
      await waitPitches(3);
      assert.equal(await p.evaluate(`return ${filter('Course category')}.value;`), 'FS - 11');
      await p.evaluate(`${E}.set(${filter('Course category')}, '__none');`);
      await waitPitchQ((q) => q.course === '__none', 'no course');
      await waitPitches(1);
    });

    await step('Pitches: a hand-picked date range lights no preset', async () => {
      await p.evaluate(`${E}.set(document.querySelector('input[aria-label="Pitched from"]'), ${JSON.stringify(THIS_1ST)});`);
      await waitPitchQ((q) => q.from === THIS_1ST && !q.to, 'custom from');
      const pressed = await p.evaluate(`return [...document.querySelectorAll('.pitch-rangebar .tab')].filter((b) => b.getAttribute('aria-pressed') === 'true').length;`);
      assert.equal(pressed, 0);
    });

    await step('Pitches: Export CSV — every listed row, formula cells neutralised', async () => {
      await p.evaluate(`${E}.byText('button', 'Clear').click();`);
      await waitPitchQ((q) => q.from === THIS_1ST && q.to === TODAY && !q.course && !q.owner, 'cleared to this month');
      await waitPitches(4);
      await p.evaluate(`window.__csv = null; const real = URL.createObjectURL; URL.createObjectURL = (b) => { window.__csv = b; return real.call(URL, b); };`);
      await p.evaluate(`${E}.byText('button', 'Export CSV').click();`);
      await p.waitFor(`window.__csv`, 'the CSV blob');
      const csv = await p.evaluate(`return await window.__csv.text();`);
      const lines = csv.replace(/^\ufeff/, '').split('\r\n');
      assert.equal(lines[0], 'Pitched date,Date from,Lead,Phone,Deal,Rep,Course category,Stage,Outcome,Amount');
      assert.equal(lines.length, 5, 'header + 4 pitches');
      assert.ok(lines.some((l) => /,Deal created,Aaksah,/.test(l)), 'the stand-in date is labelled');
      assert.ok(csv.includes("'=cmd|calc"), 'formula neutralised');
    });

    await step('Pitches: N course categories — the grid scrolls inside its card, rep and Total columns stay pinned, at every width', async () => {
      const COURSES = ['F2F - Intermediate', 'F2F - Foundation', 'FS - 10', 'FS - 11', 'FS - 12', 'Intermediate - Regular', 'Intermediate - WB', 'Intermediate - Kit', 'Final'];
      const REPS6 = ['Balaji', 'Veera', 'Nithish', 'Amrithia', 'Karthik Subramanian Venkataraman', 'Divya'];
      const saved = { deals: state.pitchDeals, users: state.pitchUsers };
      state.pitchUsers = REPS6.map((n, i) => ({ _id: `r${i}`, name: n, ownerEmail: `r${i}@focas.com`, role: 'sales' }));
      state.pitchDeals = [];
      let id = 0;
      REPS6.forEach((n, i) => COURSES.forEach((c, j) => {
        for (let k = 0; k < ((i + j) % 4); k += 1) {
          id += 1;
          state.pitchDeals.push({ zohoId: `n${id}`, name: `D${id}`, contactName: `Lead ${id}`, contactPhoneKey: String(9000000000 + id), ownerEmail: `r${i}@focas.com`, ownerName: n, pitched: true, pitchedDate: TODAY, courseCategory: c, stage: 'New Lead', outcome: 'open', amount: null });
        }
      }));
      try {
        for (const [w, h, name] of [[1440, 1000, 'desktop'], [1024, 900, 'tablet'], [390, 844, 'phone']]) {
          await client.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 });
          state.me = { name: 'Venkat', role: 'admin', email: 'boss@focas.com' };
          await openPitches();
          await p.waitFor(`document.querySelectorAll('table.pitch-matrix thead th.pm-course').length === ${COURSES.length}`, `${COURSES.length} course columns`);
          await p.shot(`12-pitches-9-courses-${name}-top`);
          const r = await p.evaluate(`
            const wrap = document.querySelector('table.pitch-matrix').closest('.data-table-wrap');
            const rep = () => document.querySelector('table.pitch-matrix tbody .pm-rep').getBoundingClientRect().left;
            const tot = () => document.querySelector('table.pitch-matrix tbody .pm-total').getBoundingClientRect().right;
            const before = { rep: rep(), tot: tot() };
            wrap.scrollLeft = wrap.scrollWidth;
            await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
            const after = { rep: rep(), tot: tot() };
            const wrapBox = wrap.getBoundingClientRect();
            wrap.scrollLeft = 0;
            return {
              pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
              scrolls: wrap.scrollWidth > wrap.clientWidth,
              scrolled: wrap.scrollWidth - wrap.clientWidth,
              repMoved: Math.abs(after.rep - before.rep),
              totalInside: after.tot <= wrapBox.right + 1 && before.tot <= wrapBox.right + 1,
              rows: document.querySelectorAll('table.pitch-matrix tbody tr').length,
            };`);
          assert.ok(r.pageOverflow <= 0, `${name}: the PAGE scrolls sideways by ${r.pageOverflow}px`);
          assert.equal(r.rows, REPS6.length, name);
          if (r.scrolls) assert.ok(r.repMoved < 1, `${name}: the rep column moved ${r.repMoved}px when scrolled`);
          assert.ok(r.totalInside, `${name}: Total column off the card`);
          if (name === 'phone') assert.ok(r.scrolls, 'on a phone the grid must scroll inside its card');
          await p.evaluate(`window.scrollTo(0, document.querySelector('table.pitch-matrix').closest('.section-card').getBoundingClientRect().top + window.scrollY - 70);`);
          await p.shot(`12-pitches-9-courses-${name}`);
        }
      } finally {
        await client.send('Emulation.clearDeviceMetricsOverride');
        state.pitchDeals = saved.deals;
        state.pitchUsers = saved.users;
      }
    });

    await step('Pitches: clicking a grid cell narrows to that rep and course', async () => {
      state.me = { name: 'Venkat', role: 'admin', email: 'boss@focas.com' };
      await openPitches();
      await waitPitches(4);
      await p.evaluate(`[...document.querySelectorAll('table.pitch-matrix tbody tr')].find((tr) => tr.textContent.startsWith('Veera')).querySelector('td.pm-cell[style]').click();`);
      await waitPitchQ((q) => q.owner === 'other@focas.com' && q.course === 'FS - 11', 'rep + course');
      await waitPitches(2);
      await p.evaluate(`${E}.byText('button', 'Clear').click();`);
      await waitPitchQ((q) => !q.owner && !q.course, 'cleared');
    });

    await step('Pitches (rep): only their own pitches — no other rep anywhere on the page', async () => {
      state.me = { name: 'balaji', role: 'sales', ownerEmail: 'rep@focas.com' };
      await openPitches();
      await waitPitches(2);
      // Their own numbers are the summary cards: no rep table or rep × course grid
      // with a single row in it.
      assert.equal(await p.evaluate(`return Boolean(${E}.all('.section-title').find((x) => x.textContent === 'Pitches by rep'));`), false);
      assert.equal(await p.evaluate(`return Boolean(document.querySelector('table.pitch-matrix'));`), false);
      assert.deepEqual(await p.evaluate(`return [...document.querySelectorAll('.cb-row .cb-name')].map((x) => x.textContent);`), ['Final', 'FS - 11']);
      const text = await p.evaluate(`return document.body.textContent;`);
      for (const leak of ['Veera', 'Secret Lead', 'Idle Rep', 'other@focas.com', 'Undated Lead']) {
        assert.ok(!text.includes(leak), `leaked ${leak}`);
      }
      assert.equal(await p.evaluate(`return Boolean(${filter('Rep')});`), false, 'no Rep filter');
      assert.equal(await stat('Reps pitching'), null, 'no Reps card');
      const listHeads = await p.evaluate(`const t = [...document.querySelectorAll('table')].find((x) => [...x.querySelectorAll('th')].some((th) => th.textContent === 'Pitched date')); return [...t.querySelectorAll('th')].map((th) => th.textContent);`);
      assert.ok(!listHeads.includes('Rep'), `no Rep column in the deals list: ${listHeads}`);
      assert.equal(await p.evaluate(`return Boolean(document.querySelector('.pitch-undated'));`), false, "another rep's undated pitch is not hinted");
      await p.shot('11-pitches-rep');
    });

    await step('no JavaScript errors in the page during any of it', async () => {
      const real = client.errors.filter((e) => !/favicon|DevTools/i.test(e));
      assert.deepEqual(real, []);
    });
  } finally {
    client?.close();
    chrome.kill();
    await vite.close();
    api.close();
    await sleep(200);
    rmSync(profileDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed · screenshots in e2e/screenshots/`);
  process.exit(failed.length ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
