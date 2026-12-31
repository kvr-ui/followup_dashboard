const test = require('node:test');
const assert = require('node:assert/strict');

function load(value) {
  if (value === undefined) delete process.env.WHATSAPP_PROVIDER;
  else process.env.WHATSAPP_PROVIDER = value;
  for (const m of ['../../config/env', '../whatsapp']) delete require.cache[require.resolve(m)];
  return require('../whatsapp');
}

test('WATI unless WHATSAPP_PROVIDER says wacrm', (t) => {
  t.after(() => load(undefined));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(load(undefined).provider, 'wati');
  assert.equal(load('').provider, 'wati');
  assert.equal(load('wati').sendTemplate, require('../wati').sendTemplate);
  assert.equal(load(' WACRM ').sendTemplate, require('../wacrm').sendTemplate);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(load('wacmr').provider, 'wati');
  assert.equal(warn.mock.callCount(), 1);
});
