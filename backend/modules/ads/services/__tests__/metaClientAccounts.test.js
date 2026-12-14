const test = require('node:test');
const assert = require('node:assert/strict');
const { accountIds, isConfigured } = require('../metaClient');

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] == null) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('one account id still works', () => {
  withEnv({ META_AD_ACCOUNT_ID: '123' }, () => assert.deepEqual(accountIds(), ['123']));
});

test('quotes kept around the value by the hosting UI are dropped', () => {
  withEnv({ META_AD_ACCOUNT_ID: '"1231717118050497,2224303671798177, 4420525698261822"' }, () =>
    assert.deepEqual(accountIds(), ['1231717118050497', '2224303671798177', '4420525698261822'])
  );
  withEnv({ META_AD_ACCOUNT_ID: "'act_111'" }, () => assert.deepEqual(accountIds(), ['111']));
});

test('a comma list is split, trimmed, de-prefixed and de-duplicated', () => {
  withEnv({ META_AD_ACCOUNT_ID: ' act_111, 222 ,,act_222,333' }, () =>
    assert.deepEqual(accountIds(), ['111', '222', '333'])
  );
});

test('configured needs a token and at least one account', () => {
  withEnv({ META_ACCESS_TOKEN: 't', META_AD_ACCOUNT_ID: ' , ' }, () => assert.equal(isConfigured(), false));
  withEnv({ META_ACCESS_TOKEN: 't', META_AD_ACCOUNT_ID: '1,2' }, () => assert.equal(isConfigured(), true));
  withEnv({ META_ACCESS_TOKEN: null, META_AD_ACCOUNT_ID: '1' }, () => assert.equal(isConfigured(), false));
});
