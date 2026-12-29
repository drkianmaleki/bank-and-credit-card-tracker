'use strict';
/**
 * Transactions: importing, de-duplicating, dating, labelling, keeping history.
 *
 * WHAT MUST STAY TRUE
 *   - A transaction id is on the tab once; repeating an update adds nothing.
 *   - Rows the bridges stop sending stay (history is never trimmed here).
 *   - Every row ends up dated, and the date does not creep forward.
 *   - Rows carry the account's name, and a not-yet-named account's bank name.
 *   - What the code does today in the odd cases is pinned (and listed as
 *     "known gap" where it is not what you would want).
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('transactions');

const iso = (d) => (d && d.toISOString ? d.toISOString() : d);

test('new transactions are appended with the account\'s name; a repeat adds and changes none', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const first = env.ctx.runBridgeUpdate_('t');
  same(first.report.counts.transactions, { updated: 0, added: 3, dated: 0 });
  const tx = F.transactionsById(env);
  same(Object.keys(tx).sort(), ['TRN-1', 'TRN-2', 'TRN-3', 'TRN-old']);
  same(
    [tx['TRN-1'].nickname, tx['TRN-1'].amount, tx['TRN-1'].description, tx['TRN-1'].pending, tx['TRN-1'].account_id, iso(tx['TRN-1'].posted)],
    ['Alpha Checking', -5, 'Coffee', false, 'ACT-alpha-chk', '2026-11-20T18:00:00.000Z']
  );
  assert.strictEqual(tx['TRN-3'].nickname, 'Beta Card');

  const settled = tabState(env, ['Transaction']);
  const second = env.ctx.runBridgeUpdate_('t');
  same(second.report.counts.transactions, { updated: 3, added: 0, dated: 0 });
  assert.strictEqual(tabState(env, ['Transaction']), settled, 'not one cell changed');
  same(structuralProblems(env), []);
});

test('history is preserved: a transaction the bridges no longer send stays exactly as it was', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const before = JSON.stringify(F.transactionsById(env)['TRN-old']);
  env.ctx.runBridgeUpdate_('t');
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(JSON.stringify(F.transactionsById(env)['TRN-old']), before);
});

test('a pending transaction that posts later is the SAME row, with the real date and pending off', () => {
  const env = makeEnv();
  const pending = (when) =>
    F.rawTx(env, 'TRN-P', when, -7, 'Lunch', when ? {} : { pending: true, transacted_at: env.fake.epoch('2026-11-27T18:00:00Z') });
  F.seedHousehold(env, { body: (b) => b.accounts[0].transactions.push(pending(null)) });
  env.ctx.runBridgeUpdate_('t');
  let row = F.transactionsById(env)['TRN-P'];
  same([row.pending, iso(row.posted)], [true, '2026-11-27T18:00:00.000Z'], 'dated with the day it happened');

  F.seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: F.householdBody(env, (b) => b.accounts[0].transactions.push(pending('2026-11-28T12:00:00Z'))),
  }));
  env.ctx.runBridgeUpdate_('t');
  row = F.transactionsById(env)['TRN-P'];
  same([row.pending, iso(row.posted)], [false, '2026-11-28T12:00:00.000Z']);
  assert.strictEqual(Object.keys(F.transactionsById(env)).filter((k) => k === 'TRN-P').length, 1);
});

test('a transaction with no date at all is dated with the day it was first seen, and that day never moves', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => b.accounts[0].transactions.push(F.rawTx(env, 'TRN-U', null, -9, 'No date', { pending: true })) });
  const first = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(first.report.counts.transactions.dated, 1);
  assert.strictEqual(iso(F.transactionsById(env)['TRN-U'].posted), '2026-11-28T14:00:00.000Z');

  env.fake.setNow('2026-12-05T14:00:00Z');
  const later = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(later.report.counts.transactions.dated, 0, 'nothing newly dated');
  assert.strictEqual(iso(F.transactionsById(env)['TRN-U'].posted), '2026-11-28T14:00:00.000Z', 'still the first day');
});

test('stamping: only an EMPTY date on a row with an id is filled in; text in the cell is left alone', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraTransactions: [
      F.txRow(env, null, 'Alpha Checking', -1, 'empty date', 'ACT-alpha-chk', 'TRN-E'),
      ['see note', 'Alpha Checking', -2, 'text date', '', '', false, 'ACT-alpha-chk', 'TRN-T'],
      F.txRow(env, null, 'Alpha Checking', -3, 'no id', 'ACT-alpha-chk', ''),
    ],
  });
  const n = env.ctx.stampUndatedTransactions_(env.fake.D('2026-11-28T14:00:00Z'));
  assert.strictEqual(n, 1);
  assert.strictEqual(iso(F.transactionsById(env)['TRN-E'].posted), '2026-11-28T14:00:00.000Z');
  assert.strictEqual(F.transactionsById(env)['TRN-T'].posted, 'see note');
});

test('a brand new account\'s transactions are labelled with the bank\'s name until you give it a nickname', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    body: (b) => b.accounts.push(F.rawAccount(env, 'ACT-new-1', 'MYSTERY (9999)', 'Zeta Bank', 5, '2026-11-28T10:00:00Z', [F.rawTx(env, 'TRN-N1', '2026-11-27T10:00:00Z', -2, 'First')])),
  });
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.transactionsById(env)['TRN-N1'].nickname, ' >>MYSTERY (9999)');
});

test('every imported transaction belongs to an account that is on the Accounts tab', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const ids = F.accountsById(env);
  Object.keys(F.transactionsById(env)).forEach((k) => {
    assert.ok(ids[F.transactionsById(env)[k].account_id], k + ' belongs to ' + F.transactionsById(env)[k].account_id);
  });
});

test('amounts: numbers in text become numbers; text that is not a number becomes an empty cell', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    body: (b) =>
      b.accounts[0].transactions.push(
        F.rawTx(env, 'TRN-A1', '2026-11-27T10:00:00Z', '12.50', 'plain'),
        F.rawTx(env, 'TRN-A2', '2026-11-27T10:00:00Z', '-0.01', 'tiny'),
        F.rawTx(env, 'TRN-A3', '2026-11-27T10:00:00Z', 'abc', 'not a number')
      ),
  });
  env.ctx.runBridgeUpdate_('t');
  const tx = F.transactionsById(env);
  same([tx['TRN-A1'].amount, tx['TRN-A2'].amount, tx['TRN-A3'].amount], [12.5, -0.01, '']);
});

test('known gap: a transaction id sent twice in ONE answer is added twice', () => {
  // CHARACTERISATION. De-duplication is against rows already on the tab, not
  // against the rest of the same batch. Listed in TESTING.md under "known gaps".
  const env = makeEnv();
  F.seedHousehold(env, {
    body: (b) => b.accounts[0].transactions.push(F.rawTx(env, 'TRN-D', '2026-11-27T10:00:00Z', -1, 'twice'), F.rawTx(env, 'TRN-D', '2026-11-27T10:00:00Z', -1, 'twice')),
  });
  env.ctx.runBridgeUpdate_('t');
  assert.deepStrictEqual(structuralProblems(env), ['Transaction TRN-D twice']);
  // ...and the next update does not make it worse.
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(structuralProblems(env).length, 1);
});

test('a transaction id re-sent under ANOTHER account id follows the bridge (this is why retired ids exist)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.transactionsById(env)['TRN-3'].account_id, 'ACT-beta-card');
  F.seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: F.householdBody(env, (b) => {
      b.accounts[1].transactions.push(F.rawTx(env, 'TRN-3', '2026-11-27T12:00:00Z', -10, 'Streaming'));
      b.accounts[2].transactions = [];
    }),
  }));
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.transactionsById(env)['TRN-3'].account_id, 'ACT-alpha-sav', 'last writer wins');
});

test('renaming an account relabels its transactions on request; rows of unknown accounts are left alone', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const sheet = env.fake.sheet('Accounts');
  const nick = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'nickname').index + 1;
  sheet._set(2, nick, 'Alpha Main');
  const orphan = env.fake.sheet('Transaction');
  const last = orphan.getLastRow() + 1;
  ['', 'Ghost', -1, 'orphan', '', '', false, 'ACT-gone', 'TRN-G'].forEach((v, i) => orphan._set(last, i + 1, v));

  const res = env.ctx.refreshTransactionNicknames_();

  const tx = F.transactionsById(env);
  assert.strictEqual(tx['TRN-1'].nickname, 'Alpha Main');
  assert.strictEqual(tx['TRN-old'].nickname, 'Alpha Main');
  assert.strictEqual(tx['TRN-3'].nickname, 'Beta Card', 'another account: unchanged');
  assert.strictEqual(tx['TRN-G'].nickname, 'Ghost', 'an unknown account is never blanked');
  assert.strictEqual(res.unmatched, 1);
});

test('the request asks for 45 days of history with pending items, and sends the credentials only in a header', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const call = env.fake.state.fetchLog[0];
  assert.ok(/^https:\/\/bridge\.test\/simplefin\/accounts\?pending=1&start-date=\d+$/.test(call.url), call.url);
  assert.ok(!/testuser|testpass/.test(call.url), 'no credential in the URL');
  const expected = Math.floor(new Date('2026-11-28T14:00:00Z').getTime() / 1000) - 45 * 86400;
  const sent = Number(call.url.split('start-date=')[1]);
  assert.ok(Math.abs(sent - expected) <= 3600, 'about 45 days back (within a DST hour): ' + (sent - expected));
  assert.strictEqual(call.options.headers.Authorization, 'Basic ' + Buffer.from('testuser:testpass').toString('base64'));
  assert.strictEqual(call.options.muteHttpExceptions, true);
});
