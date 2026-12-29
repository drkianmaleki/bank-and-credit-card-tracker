'use strict';
/**
 * SimpleFIN: the connection, its failures, odd answers, and the bridge list.
 *
 * WHAT MUST STAY TRUE
 *   - A bridge that cannot be reached, or answers with something that is not
 *     SimpleFIN data, never changes your sheet. If every bridge fails, nothing
 *     is written; if one of two fails, the other one is used and you are told
 *     which accounts were NOT refreshed.
 *   - A credential never appears in a request address, a message, a log line,
 *     the Update log, an email or a dialog.
 *   - An odd answer (no accounts, missing fields, text where a number should
 *     be) is turned into blank cells, not a crash, and old data is never
 *     passed off as fresh.
 *   - The bridge list: add, remove, check - each changes exactly what it says.
 *
 * All hosts are made up (bridge.test, bridge2.test); no real address, token or
 * account id is used anywhere.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('simplefin');

const SECRETS = ['testuser', 'testpass', 'dGVzdHVzZXI6dGVzdHBhc3M='];

/** Everything the person could ever see, as one text. */
function everythingSeen(env, extra) {
  const s = env.fake.state;
  return JSON.stringify({ alerts: s.alerts, toasts: s.toasts, logs: s.logs, mails: s.mails, updateLog: F.updateLogRows(env), extra: extra || '' });
}
function assertNoSecret(env, extra) {
  const text = everythingSeen(env, extra);
  SECRETS.forEach((secret) => assert.ok(text.indexOf(secret) < 0, 'the credential "' + secret + '" is visible'));
}

/** What an update could change, as one text: the four data tabs, the record of retired ids, and every property. */
const everything = (env) => tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard', 'Retired ids']) + '|' + JSON.stringify(env.fake.state.props);

/** A household whose first update has already run, so a failing one is compared with a settled sheet. */
function settled(env, opts) {
  F.seedHousehold(env, opts);
  env.ctx.runBridgeUpdate_('t');
}

// ============================================================ the request ===

test('request: credentials go in an Authorization header, never in the address; trailing slashes are dropped', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 200, body: { accounts: [] } }));
  env.ctx.fetchSimpleFinFromUrl_('https://alice:s3cret@bridge.test/simplefin///');
  const call = env.fake.state.fetchLog[0];
  assert.strictEqual(call.url, 'https://bridge.test/simplefin/accounts?pending=1');
  assert.strictEqual(call.options.headers.Authorization, 'Basic ' + Buffer.from('alice:s3cret').toString('base64'));
  assert.strictEqual(call.options.method, 'get');
  assert.strictEqual(call.options.muteHttpExceptions, true, 'an HTTP error is read, not thrown by Google, so the message can be controlled');
});

test('request: an address with no credentials sends no Authorization header', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 200, body: { accounts: [] } }));
  env.ctx.fetchSimpleFinFromUrl_('https://bridge.test/simplefin');
  assert.strictEqual(env.fake.state.fetchLog[0].options.headers.Authorization, undefined);
});

test('request: the start date is sent as UNIX seconds, and only when it really is a date', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 200, body: { accounts: [] } }));
  env.ctx.fetchSimpleFinFromUrl_('https://bridge.test/s', env.fake.D('2026-11-01T00:00:00Z'));
  env.ctx.fetchSimpleFinFromUrl_('https://bridge.test/s', '2026-11-01');
  env.ctx.fetchSimpleFinFromUrl_('https://bridge.test/s', 12345);
  const urls = env.fake.state.fetchLog.map((c) => c.url);
  assert.strictEqual(urls[0], 'https://bridge.test/s/accounts?pending=1&start-date=' + env.fake.epoch('2026-11-01T00:00:00Z'));
  assert.strictEqual(urls[1], 'https://bridge.test/s/accounts?pending=1', 'a text is not a date');
  assert.strictEqual(urls[2], 'https://bridge.test/s/accounts?pending=1', 'a number is not a date');
});

// ================================================ one bridge, and it fails ===

const FAILURES = [
  ['HTTP 401 (the access URL was revoked)', () => ({ code: 401, body: 'Unauthorized' }), /HTTP 401/],
  ['HTTP 403 (access denied)', () => ({ code: 403, body: 'Forbidden' }), /HTTP 403/],
  ['HTTP 404', () => ({ code: 404, body: 'Not found' }), /HTTP 404/],
  ['HTTP 429 (too many requests)', () => ({ code: 429, body: 'Slow down' }), /HTTP 429/],
  ['HTTP 500', () => ({ code: 500, body: 'Server error' }), /HTTP 500/],
  ['HTTP 503 (down for maintenance)', () => ({ code: 503, body: '<html>Back soon</html>' }), /HTTP 503/],
  ['a 200 with a web page instead of data', () => ({ code: 200, body: '<html><body>Please sign in</body></html>' }), /JSON|Unexpected token/i],
  ['a 200 with an empty answer', () => ({ code: 200, body: '' }), /JSON|Unexpected end/i],
  ['a 200 cut off half-way', () => ({ code: 200, body: '{"accounts":[{"id":"A1","balance":"1' }), /JSON|Unexpected end|Expected/i],
  ['the word null', () => ({ code: 200, body: 'null' }), /null|Cannot read/i],
  ['the network itself failing', () => { throw new Error('DNS error: https://bridge.test/simplefin/accounts?pending=1'); }, /DNS error/],
];

FAILURES.forEach(function (c) {
  test('one bridge, ' + c[0] + ': it is reported, NOTHING changes, and no credential is shown', () => {
    const env = makeEnv();
    settled(env);
    F.seedBridges(env, ['bridge.test'], c[1]); // (this rewrites the list of bridges, so the comparison starts after it)
    const before = everything(env);
    let message = '';
    try {
      env.ctx.runBridgeUpdate_('t');
      assert.fail('the update should have stopped');
    } catch (e) {
      message = e.message;
    }
    assert.ok(/^All 1 institution bridge\(s\) failed\. Nothing was written\./.test(message), message);
    assert.ok(c[2].test(message), 'names the cause (' + c[2] + '): ' + message);
    assert.ok(/FAILED  b1 bridge\.test/.test(message), 'names the bridge: ' + message);
    assert.strictEqual(everything(env), before, 'not one cell, not one property changed');
    const log = F.updateLogRows(env).filter((r) => r.level === 'error');
    assert.strictEqual(log.length, 1, 'the failure is in the Update log');
    assertNoSecret(env, message);
    same(structuralProblems(env), []);
  });
});

test('one bridge that has no stored address says so, in words that tell you what to do', () => {
  const env = makeEnv();
  settled(env);
  delete env.fake.state.props.SIMPLEFIN_URL_b1;
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /Bridge b1 has no stored URL\. Remove it and re-add via Finance > Setup > Add institution bridge\./);
});

test('no bridge at all: the update stops before anything is read or written', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  delete env.fake.state.props.SIMPLEFIN_BRIDGES;
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /No institution bridge configured\. Run Finance > Setup > Add institution bridge first\./);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before);
  assert.strictEqual(env.fake.state.fetchLog.length, 0, 'no request was made');
});

test('a damaged bridge list counts as "no bridge" and is logged - it never crashes', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  ['not json {', '{"a":1}', '"text"', 'null', '42'].forEach((raw) => {
    env.fake.state.props.SIMPLEFIN_BRIDGES = raw;
    same(env.ctx.listBridges_(), [], 'for ' + raw);
  });
  assert.ok(env.fake.state.logs.some((l) => /Bridge registry is not valid JSON; treating as empty/.test(l)));
});

// ================================================== two bridges, one fails ===

/** The household plus a Zeta account that only bridge2 knows about. */
const ZETA = { account_id: 'ACT-zeta-1', nickname: 'Zeta Savings', type: 'Savings', person: 'Jude', include: true,
  balance: 777, institution: 'Zeta Bank', account_name: 'SAV (8888)', at: '2026-11-27T09:00:00Z' };

function twoBridges(env, bridge2) {
  F.seedHousehold(env, { accounts: F.HOUSEHOLD.concat([ZETA]) });
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], (host) =>
    host === 'bridge.test' ? { code: 200, body: F.householdBody(env) } : bridge2(host)
  );
}

test('two bridges, one fails: the other is used, you are told which accounts were NOT refreshed, and their old data stays old', () => {
  const env = makeEnv();
  twoBridges(env, () => ({ code: 503, body: 'busy' }));
  env.ctx.updateFromBridges();
  const text = env.fake.state.alerts[env.fake.state.alerts.length - 1].message;
  assert.ok(/BRIDGE NOT REACHED \(1 of 2\) - its accounts were NOT refreshed:/.test(text), text);
  assert.ok(/FAILED  b2 bridge2\.test - SimpleFIN request failed \(HTTP 503\)\./.test(text), text);
  const rows = F.accountsById(env);
  assert.strictEqual(rows['ACT-alpha-chk'].balance, 1250.5, 'bridge 1 was used');
  same([rows['ACT-zeta-1'].balance, rows['ACT-zeta-1'].last_updated.toISOString()], [777, '2026-11-27T09:00:00.000Z'], 'bridge 2\'s account kept its own old balance and date');
  assertNoSecret(env);
  same(structuralProblems(env), []);
});

test('two bridges, one fails, then recovers: the next update refreshes its accounts', () => {
  const env = makeEnv();
  let up = false;
  twoBridges(env, () => up
    ? { code: 200, body: { errors: [], accounts: [F.rawAccount(env, 'ACT-zeta-1', 'SAV (8888)', 'Zeta Bank', 800, '2026-11-28T10:00:00Z')] } }
    : { code: 503, body: 'busy' });
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-zeta-1'].balance, 777);
  up = true;
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-zeta-1'].balance, 800);
});

test('two bridges, both fail: nothing is written, and BOTH are named in the message', () => {
  const env = makeEnv();
  twoBridges(env, () => ({ code: 500, body: 'down' }));
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], () => ({ code: 500, body: 'down' }));
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction']);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), (e) => /All 2 institution bridge\(s\) failed/.test(e.message) && /b1 bridge\.test/.test(e.message) && /b2 bridge2\.test/.test(e.message));
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction']), before);
});

test('two bridges, both fine: each account comes from the bridge that owns it, and the counts are recorded per bridge', () => {
  const env = makeEnv();
  twoBridges(env, () => ({ code: 200, body: { errors: [], accounts: [F.rawAccount(env, 'ACT-zeta-1', 'SAV (8888)', 'Zeta Bank', 800, '2026-11-28T10:00:00Z')] } }));
  const res = env.ctx.runBridgeUpdate_('t');
  same(res.report.bridgeResults.map((r) => [r.id, r.ok, r.accounts]), [['b1', true, 4], ['b2', true, 1]]);
  const bridges = env.ctx.listBridges_();
  same(bridges.map((b) => [b.id, b.accounts]), [['b1', 4], ['b2', 1]], 'the account count of each bridge is remembered');
  assert.ok(bridges.every((b) => /^2026-11-28T14:00:00/.test(b.lastOk)), 'and when it last answered');
});

// ====================================================== two bridges, one id ===

test('the same account id on two bridges: the first bridge keeps it, the second is skipped (with its transactions), and you are warned', () => {
  const env = makeEnv();
  twoBridges(env, () => ({
    code: 200,
    body: { errors: [], accounts: [
      F.rawAccount(env, 'ACT-alpha-chk', 'CHECKING (1111)', 'Imposter Bank', 99999, '2026-11-28T10:00:00Z', [F.rawTx(env, 'TRN-X', '2026-11-27T10:00:00Z', -1, 'from the second bridge')]),
      F.rawAccount(env, 'ACT-zeta-1', 'SAV (8888)', 'Zeta Bank', 800, '2026-11-28T10:00:00Z'),
    ] },
  }));
  env.ctx.updateFromBridges();
  const text = env.fake.state.alerts[env.fake.state.alerts.length - 1].message;
  assert.ok(/WARNING - duplicate account_id across bridges \(skipped to protect history\):/.test(text), text);
  assert.ok(/ACT-alpha-chk "CHECKING \(1111\)" - kept from b1, skipped from b2/.test(text), text);
  const rows = F.accountsById(env);
  same([rows['ACT-alpha-chk'].balance, rows['ACT-alpha-chk'].institution], [1250.5, 'Alpha Bank'], 'bridge 1 won');
  assert.strictEqual(F.transactionsById(env)['TRN-X'], undefined, 'the second bridge\'s transactions for that id were never imported');
  assert.strictEqual(rows['ACT-zeta-1'].balance, 800, 'its other account is fine');
});

// ============================================================ odd answers ===

[
  ['an empty object', {}],
  ['an empty list', []],
  ['accounts: null', { accounts: null }],
  ['accounts: []', { accounts: [], errors: [] }],
].forEach(function (c) {
  test('an answer that is ' + c[0] + ' is "no accounts": nothing is lost, nothing is called fresh, and it says 0 accounts', () => {
    const env = makeEnv();
    settled(env);
    const accountsBefore = tabState(env, ['Accounts']);
    F.seedBridges(env, ['bridge.test'], () => ({ code: 200, body: c[1] }));
    env.fake.setNow('2026-12-03T14:00:00Z'); // five days on: everyone is old now
    const res = env.ctx.runBridgeUpdate_('t');
    same(res.report.bridgeResults.map((r) => [r.ok, r.accounts]), [[true, 0]]);
    assert.strictEqual(tabState(env, ['Accounts']), accountsBefore, 'no balance, date or status moved');
    same([res.report.notUpdated.included.length, res.report.notUpdated.current], [4, 0], 'every bridge account is now NOT UPDATED');
    same(structuralProblems(env), []);
  });
});

test('errors the bridge REPORTS next to good data are logged and the update goes on (known gap: they are not in the pop-up)', () => {
  // CHARACTERISATION. SimpleFIN says "errors": ["Connection to Gamma Bank needs attention"]
  // while still sending accounts. The code writes that to the run log (kept 7
  // days by Google) and lets the freshness rule mark the account NOT UPDATED.
  // It is not shown in the pop-up or kept in the Update log. Listed in TESTING.md.
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => (b.errors = ['Connection to Gamma Bank needs attention']) });
  env.ctx.updateFromBridges();
  assert.ok(env.fake.state.logs.some((l) => /Bridge b1 \(bridge\.test\) reported errors: \["Connection to Gamma Bank needs attention"\]/.test(l)));
  const text = env.fake.state.alerts[env.fake.state.alerts.length - 1].message;
  assert.ok(text.indexOf('needs attention') < 0);
  assert.strictEqual(F.accountsById(env)['ACT-alpha-chk'].balance, 1250.5, 'the good data was used');
  assert.strictEqual(F.updateLogRows(env).length, 0);
});

test('the older key "errlist" is read the same way', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => ((b.errlist = ['x went wrong']), delete b.errors) });
  env.ctx.runBridgeUpdate_('t');
  assert.ok(env.fake.state.logs.some((l) => /reported errors: \["x went wrong"\]/.test(l)));
});

test('an account with no date: it is imported, but is "not updated", and no balance reading is stored for it', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => b.accounts.push(F.rawAccount(env, 'ACT-nodate', 'NODATE (6666)', 'Zeta Bank', 55, null)) });
  const res = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-nodate'].balance, 55);
  assert.strictEqual(F.accountsById(env)['ACT-nodate'].last_updated, '', 'no date is NOT replaced by today');
  assert.ok(res.report.notUpdated.included.some((n) => /NODATE/.test(n.label)), 'and it shows as not updated');
  assert.ok(F.balanceLines(env).every((l) => l.indexOf('ACT-nodate') < 0), 'no reading for an account whose date we cannot trust');
});

test('an account dated in the FUTURE counts as current (a bridge with a wrong clock cannot be told from a fresh one)', () => {
  // CHARACTERISATION of Freshness.js: a future date has a negative age and is
  // "current". Listed in TESTING.md under "known gaps".
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => b.accounts.push(F.rawAccount(env, 'ACT-future', 'FUT (7777)', 'Zeta Bank', 1, '2027-03-01T10:00:00Z')) });
  const res = env.ctx.runBridgeUpdate_('t');
  assert.ok(!res.report.notUpdated.included.some((n) => /FUT/.test(n.label)), 'not listed as not updated');
});

test('credit limits: a malformed "extra" block is ignored, not a crash', () => {
  const env = makeEnv();
  const norm = (extra) => env.ctx.normalizeSimpleFin_({ accounts: [{ id: 'A', extra }] }).accounts[0].credit_limit;
  same([norm('{broken json'), norm(null), norm('{"credit-limit": 1200}'), norm({ credit_limit: '300.5' }), norm({})], ['', '', 1200, 300.5, '']);
});

// ============================================== what normalising turns things into ===

test('normalise: an account with only an id gets blank cells - never undefined, never today\'s date', () => {
  const env = makeEnv();
  const out = env.ctx.normalizeSimpleFin_({ accounts: [{ id: 'A1' }] });
  same(JSON.parse(JSON.stringify(out.accounts)), [{ account_id: 'A1', account_name: '', balance: '', credit_limit: '', institution: '', last_updated: '' }]);
  same(out.transactions, []);
});

test('normalise: the institution comes from org.name, then org.domain, then connection.name', () => {
  const env = makeEnv();
  const inst = (acc) => env.ctx.normalizeSimpleFin_({ accounts: [Object.assign({ id: 'A' }, acc)] }).accounts[0].institution;
  same([inst({ org: { name: 'N', domain: 'd.example' } }), inst({ org: { domain: 'd.example' } }), inst({ connection: { name: 'C' } }), inst({})], ['N', 'd.example', 'C', '']);
});

test('normalise: numbers - text numbers are read, text that is not a number is a blank cell, zero is a number', () => {
  const env = makeEnv();
  const bal = (v) => env.ctx.normalizeSimpleFin_({ accounts: [{ id: 'A', balance: v }] }).accounts[0].balance;
  same([bal('12.34'), bal('-0.5'), bal('0'), bal(0), bal('1e3'), bal('abc'), bal(null), bal(undefined), bal(''), bal('  7 ')], [12.34, -0.5, 0, 0, 1000, '', '', '', '', 7]);
});

test('normalise: a transaction is pending only when the bank says exactly true; payee and memo default to empty', () => {
  const env = makeEnv();
  const tx = (t) => env.ctx.normalizeSimpleFin_({ accounts: [{ id: 'A', transactions: [Object.assign({ id: 'T' }, t)] }] }).transactions[0];
  same([tx({ pending: true }).pending, tx({ pending: 'true' }).pending, tx({ pending: 1 }).pending, tx({}).pending], [true, false, false, false]);
  same([tx({}).payee, tx({}).memo, tx({ payee: 'P', memo: 'M' }).payee, tx({ payee: 'P', memo: 'M' }).memo], ['', '', 'P', 'M']);
});

test('normalise: a transaction date is "posted", else "transacted_at", else blank', () => {
  const env = makeEnv();
  const day = (t) => {
    const d = env.ctx.normalizeSimpleFin_({ accounts: [{ id: 'A', transactions: [Object.assign({ id: 'T' }, t)] }] }).transactions[0].posted;
    return d && d.toISOString ? d.toISOString() : d;
  };
  same([day({ posted: 1790000000 }), day({ posted: 0, transacted_at: 1790000000 }), day({ posted: 0 }), day({}), day({ posted: 1790000000, transacted_at: 1700000000 })],
    ['2026-09-21T14:13:20.000Z', '2026-09-21T14:13:20.000Z', '', '', '2026-09-21T14:13:20.000Z']);
});

test('known gap: an account or transaction that arrives with NO id gets the id "undefined"', () => {
  // CHARACTERISATION. String(undefined) is "undefined". Two id-less accounts
  // would be taken for one account. SimpleFIN always sends ids, so this has not
  // been seen; if it ever happens the fix is to skip such records and warn.
  // Listed in TESTING.md. When fixed, change this test on purpose.
  const env = makeEnv();
  const out = env.ctx.normalizeSimpleFin_({ accounts: [{ name: 'no id', transactions: [{ amount: '1' }] }] });
  assert.strictEqual(out.accounts[0].account_id, 'undefined');
  assert.strictEqual(out.transactions[0].transaction_id, 'undefined');
});

// ================================================================ the list ===

test('host: shown without credentials, port or path; anything that is not https is "unknown-host"', () => {
  const env = makeEnv();
  const h = env.ctx.bridgeHostFromUrl_;
  same([h('https://user:pass@bridge.simplefin.org/x'), h('https://bridge.test:8443/x'), h('HTTPS://Bridge.Test/x'), h('http://insecure.test'), h(''), h(null), h('ftp://x.test')],
    ['bridge.simplefin.org', 'bridge.test', 'Bridge.Test', 'unknown-host', 'unknown-host', 'unknown-host', 'unknown-host']);
});

test('next id: one more than the highest, whatever the gaps and whatever else is in the list', () => {
  const env = makeEnv();
  const next = env.ctx.nextBridgeId_;
  same([next([]), next([{ id: 'b1' }]), next([{ id: 'b1' }, { id: 'b2' }]), next([{ id: 'b1' }, { id: 'b5' }]), next([{ id: 'x' }, {}, { id: 'b2' }]), next(null)],
    ['b1', 'b2', 'b3', 'b6', 'b3', 'b1']);
});

test('add: the address is stored privately, the list holds only host and counts, and the same address twice is refused', () => {
  const env = makeEnv();
  const meta = env.ctx.addBridge_('  https://alice:s3cret@bridge.test/simplefin  ');
  same([meta.id, meta.host, meta.accounts, meta.lastOk], ['b1', 'bridge.test', '', '']);
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_URL_b1, 'https://alice:s3cret@bridge.test/simplefin', 'trimmed, stored under the bridge\'s own key');
  assert.ok(env.fake.state.props.SIMPLEFIN_BRIDGES.indexOf('s3cret') < 0, 'not in the list');
  assert.throws(() => env.ctx.addBridge_('https://alice:s3cret@bridge.test/simplefin'), /That URL is already registered as bridge b1 \(bridge\.test\)\./);
  assert.strictEqual(env.ctx.listBridges_().length, 1);
  assert.strictEqual(env.ctx.addBridge_('https://other:pw@bridge2.test/s').id, 'b2');
});

test('add: anything that is not an https address is refused and nothing is saved', () => {
  const env = makeEnv();
  ['', '   ', 'http://bridge.test/x', 'bridge.test', 'ftp://bridge.test', null, undefined, 'https://'].forEach((bad) => {
    assert.throws(() => env.ctx.addBridge_(bad), /does not look like an https URL\. Nothing was saved\./, String(bad));
  });
  same(env.fake.state.props, {});
});

test('remove: the bridge and its stored address are both deleted; the Accounts rows stay; an unknown id is an error', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const accountsBefore = tabState(env, ['Accounts']);
  same(env.ctx.removeBridge_('b1'), { removed: 'b1', host: 'bridge.test', remaining: 0 });
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_URL_b1, undefined, 'the credential is gone');
  assert.strictEqual(tabState(env, ['Accounts']), accountsBefore);
  assert.throws(() => env.ctx.removeBridge_('b1'), /No institution bridge with id b1\./);
});

test('legacy: the old single address becomes bridge b1 once, and is left in place', () => {
  const env = makeEnv();
  env.fake.state.props.SIMPLEFIN_ACCESS_URL = 'https://u:p@legacy.test/s';
  const list = env.ctx.listBridges_();
  same(list.map((b) => [b.id, b.host]), [['b1', 'legacy.test']]);
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_URL_b1, 'https://u:p@legacy.test/s');
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_ACCESS_URL, 'https://u:p@legacy.test/s', 'kept, so an older version still works');
  assert.strictEqual(env.ctx.migrateLegacyBridge_(), false, 'only once');
  assert.strictEqual(env.ctx.listBridges_().length, 1);
});

test('labels and results show host and counts only', () => {
  const env = makeEnv();
  assert.strictEqual(env.ctx.bridgeLabel_({ id: 'b1', host: 'bridge.test', accounts: 25 }), 'b1  bridge.test (25 accounts)');
  assert.strictEqual(env.ctx.bridgeLabel_({ id: 'b2', host: 'x.test', accounts: '' }), 'b2  x.test (? accounts)');
  assert.strictEqual(env.ctx.formatBridgeResults_([]), '  (none)');
  assert.strictEqual(env.ctx.formatBridgeResults_([{ id: 'b1', host: 'h', ok: true, accounts: 3, error: '' }, { id: 'b2', host: 'g', ok: false, accounts: 0, error: 'boom' }]),
    '  OK      b1 h - 3 account(s)\n  FAILED  b2 g - boom');
});

test('testing one bridge asks for ONE day of data and records the answer; a failure is a result, not an exception', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const ok = env.ctx.testBridge_('b1');
  same([ok.ok, ok.accounts, ok.host], [true, 4, 'bridge.test']);
  const start = Number(env.fake.state.fetchLog[env.fake.state.fetchLog.length - 1].url.split('start-date=')[1]);
  const wanted = env.fake.epoch('2026-11-27T14:00:00Z');
  assert.ok(Math.abs(start - wanted) <= 3600, 'about one day back: ' + (start - wanted));
  F.seedBridges(env, ['bridge.test'], () => ({ code: 500, body: 'down' }));
  const bad = env.ctx.testBridge_('b1');
  same([bad.ok, bad.accounts, /HTTP 500/.test(bad.error)], [false, 0, true]);
  same([env.ctx.testBridge_('nope').host, env.ctx.testBridge_('nope').ok], ['unknown-host', false]);
});

// ================================================================= menus ===

const lastAlert = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];

test('menu add: closing the box adds nothing', () => {
  const env = makeEnv();
  env.ctx.addInstitutionBridge();
  assert.strictEqual(env.ctx.listBridges_().length, 0);
  assert.ok(env.fake.state.toasts.some((t) => /Cancelled\. No bridge added\./.test(t.message)));
  assert.ok(/starts with https:\/\//.test(env.fake.state.prompts[0].message));
});

test('menu add: a good address is saved, tested, and the answer shows the host - not the address', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 200, body: { accounts: [{ id: 'A' }, { id: 'B' }] } }));
  env.fake.answerPrompts('https://alice:s3cret@bridge.test/simplefin');
  env.ctx.addInstitutionBridge();
  const a = lastAlert(env);
  assert.strictEqual(a.title, 'Institution bridge added');
  assert.ok(/Bridge b1 \(bridge\.test\) added\./.test(a.message) && /Connection OK - 2 account\(s\) visible\./.test(a.message), a.message);
  assert.ok(a.message.indexOf('s3cret') < 0 && a.message.indexOf('alice') < 0, 'no credential on screen');
});

test('menu add: an address that saves but does not work says so, and keeps it', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 401, body: 'Unauthorized' }));
  env.fake.answerPrompts('https://alice:s3cret@bridge.test/simplefin');
  env.ctx.addInstitutionBridge();
  assert.ok(/WARNING - the URL was saved but the test failed:\nSimpleFIN request failed \(HTTP 401\)/.test(lastAlert(env).message), lastAlert(env).message);
  assert.strictEqual(env.ctx.listBridges_().length, 1);
});

test('menu add: not an https address, or the same one twice, is explained and changes nothing', () => {
  const env = makeEnv();
  env.fake.setFetch(() => ({ code: 200, body: { accounts: [] } }));
  env.fake.answerPrompts('bridge.test/simplefin');
  env.ctx.addInstitutionBridge();
  assert.strictEqual(lastAlert(env).title, 'Add institution bridge failed');
  assert.ok(/does not look like an https URL/.test(lastAlert(env).message));
  env.fake.answerPrompts('https://a:b@bridge.test/s');
  env.ctx.addInstitutionBridge();
  env.ctx.addInstitutionBridge();
  assert.ok(/already registered as bridge b1/.test(lastAlert(env).message), lastAlert(env).message);
  assert.strictEqual(env.ctx.listBridges_().length, 1);
});

test('menu remove: with no bridge it says so; a closed box, a wrong number and a No change nothing; Yes removes exactly the one chosen', () => {
  const env = makeEnv();
  env.ctx.removeInstitutionBridge();
  assert.ok(/No institution bridges are configured\./.test(lastAlert(env).message));

  F.seedBridges(env, ['bridge.test', 'bridge2.test'], () => ({ code: 200, body: { accounts: [] } }));
  env.ctx.removeInstitutionBridge(); // box closed
  assert.strictEqual(env.ctx.listBridges_().length, 2);
  env.fake.answerPrompts('7');
  env.ctx.removeInstitutionBridge();
  assert.ok(/not one of the listed numbers\. Nothing was removed\./.test(lastAlert(env).message));
  env.fake.answerPrompts('abc');
  env.ctx.removeInstitutionBridge();
  assert.strictEqual(env.ctx.listBridges_().length, 2);

  env.fake.answerPrompts('2');
  env.fake.answerQuestions('NO');
  env.ctx.removeInstitutionBridge();
  assert.strictEqual(env.ctx.listBridges_().length, 2, 'No');
  assert.ok(env.fake.state.props.SIMPLEFIN_URL_b2, 'and its credential is still there');

  env.fake.answerQuestions('YES');
  env.ctx.removeInstitutionBridge();
  same(env.ctx.listBridges_().map((b) => b.id), ['b1']);
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_URL_b2, undefined);
  assert.ok(/Removed b2 \(bridge2\.test\)\. 1 bridge\(s\) remain\./.test(lastAlert(env).message), lastAlert(env).message);
  assertNoSecret(env);
});

test('menu check: reports each bridge, and a failing one does not hide the others', () => {
  const env = makeEnv();
  env.ctx.checkInstitutionBridges();
  assert.ok(/No institution bridges configured\./.test(lastAlert(env).message));
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], (host) => (host === 'bridge.test' ? { code: 200, body: { accounts: [{ id: 'A' }, { id: 'B' }, { id: 'C' }] } } : { code: 503, body: 'busy' }));
  env.ctx.checkInstitutionBridges();
  const text = lastAlert(env).message;
  assert.ok(/^1 of 2 bridge\(s\) OK, 3 account\(s\) total\./.test(text), text);
  assert.ok(/OK      b1 bridge\.test - 3 account\(s\)/.test(text) && /FAILED  b2 bridge2\.test - SimpleFIN request failed \(HTTP 503\)/.test(text), text);
  assertNoSecret(env);
});
