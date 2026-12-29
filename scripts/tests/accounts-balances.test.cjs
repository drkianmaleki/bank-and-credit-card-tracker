'use strict';
/**
 * Accounts and Balance: how an update treats the accounts tab and the history.
 *
 * WHAT MUST STAY TRUE
 *   - A new account is added once; an old one keeps everything you typed and
 *     takes only what the bridge sends (balance, bank, bank's name, date,
 *     credit limit when sent).
 *   - Rows typed by hand are never touched by a bridge update.
 *   - Balance history: one reading per current account per day, rewritten in
 *     place the same day, appended on a new day, never for a not-updated
 *     account, and old rows are never touched.
 *   - Repeating an update changes nothing.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('accounts-balances');

const newAccount = (env, id, name, balance, iso, extra) =>
  F.rawAccount(env, id, name, 'Zeta Bank', balance, iso === undefined ? '2026-11-28T10:00:00Z' : iso, extra);

// ================================================================ accounts ===

test('a new bridge account is added once - included, with no nickname - and repeating the update adds nothing', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => b.accounts.push(newAccount(env, 'ACT-new-1', 'NEW (7777)', 33.5)) });
  const first = env.ctx.runBridgeUpdate_('t');
  const row = F.accountsById(env)['ACT-new-1'];
  same([row.nickname, row.include, row.balance, row.institution, row.account_name], ['', true, 33.5, 'Zeta Bank', 'NEW (7777)']);
  assert.strictEqual(first.report.counts.accounts.added, 1);
  assert.strictEqual(Object.keys(F.accountsById(env)).length, 6);

  const second = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(second.report.counts.accounts.added, 0);
  assert.strictEqual(Object.keys(F.accountsById(env)).length, 6);
  same(structuralProblems(env), []);
});

test('an account you named keeps everything you typed; only the bridge columns follow the bridge', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const row = F.accountsById(env)['ACT-alpha-chk'];
  same(
    [row.nickname, row.type, row.person, row.link, row.apr, row.account_note, row.category, row.include],
    ['Alpha Checking', 'Checking', 'Jude', 'alpha.example/login', 0.02, 'main account', 'Daily', true],
    'typed cells untouched'
  );
  same([row.balance, row.institution, row.account_name], [1250.5, 'Alpha Bank', 'CHECKING (1111)'], 'bridge cells updated');
  assert.strictEqual(row.last_updated.toISOString(), '2026-11-28T10:00:00.000Z');
});

test('the credit limit is written when the bridge sends one and never blanked when it does not', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-beta-card'].credit_limit, 5000, 'the bridge sent none: yours stays');
  F.seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: F.householdBody(env, (b) => (b.accounts[2]['credit-limit'] = '7500')),
  }));
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-beta-card'].credit_limit, 7500, 'the bridge sent one: it is stored');
  F.seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: F.householdBody(env, (b) => (b.accounts[2].extra = { 'credit-limit': 9000 })),
  }));
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-beta-card'].credit_limit, 9000, 'also read from the extra block');
});

test('a rename by the bank is stored and reported once', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => (b.accounts[0].name = 'CHK PLUS (1111)') });
  const first = env.ctx.runBridgeUpdate_('t');
  same(first.report.renamed.map((r) => [r.id, r.nickname, r.from, r.to]), [['ACT-alpha-chk', 'Alpha Checking', 'CHECKING (1111)', 'CHK PLUS (1111)']]);
  assert.strictEqual(F.accountsById(env)['ACT-alpha-chk'].account_name, 'CHK PLUS (1111)');
  assert.ok(/renamed/i.test(first.summary), first.summary);
  const second = env.ctx.runBridgeUpdate_('t');
  same(second.report.renamed, [], 'not reported again');
});

test('a row typed by hand is never touched by a bridge update', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const before = F.accountsById(env)['manual-0001'];
  env.ctx.runBridgeUpdate_('t');
  env.ctx.runBridgeUpdate_('t');
  const after = F.accountsById(env)['manual-0001'];
  same([after.balance, after.nickname, after.type, after.person, after.institution], [-1500, 'Rent', 'Other', 'House', 'The Landlord']);
  assert.strictEqual(after.last_updated.toISOString(), before.last_updated.toISOString(), 'its date is not refreshed');
  assert.strictEqual(after.bridge_status, 'M', 'marked manual');
});

test('a row you type without an id gets the next manual id, ticked and dated - once', () => {
  const env = makeEnv();
  const sheet = F.seedHousehold(env).accounts;
  const row = 7; // the first empty row below the five accounts
  const col = (k) => env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === k).index + 1;
  sheet._set(row, col('nickname'), 'Cash in the safe');
  sheet._set(row, col('balance'), 300);
  const res = env.ctx.runBridgeUpdate_('t');
  const rec = F.accountsById(env)['manual-0002'];
  assert.ok(rec, 'manual-0002 was assigned (manual-0001 exists)');
  same([rec.nickname, rec.include, rec.balance], ['Cash in the safe', true, 300]);
  assert.ok(rec.last_updated, 'dated');
  same(res.report.idsAssigned.map((a) => [a.id, a.label]), [['manual-0002', 'Cash in the safe']]);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(Object.keys(F.accountsById(env)).filter((k) => k.indexOf('manual-') === 0).length, 2, 'no third id');
});

test('an account with include unticked is still updated, but stays off the Dashboard', () => {
  const env = makeEnv();
  const accounts = F.HOUSEHOLD.map((a) => (a.account_id === 'ACT-alpha-sav' ? Object.assign({}, a, { include: false }) : a));
  F.seedHousehold(env, { accounts });
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-alpha-sav'].balance, 5000);
  assert.ok(F.accountsById(env)['ACT-alpha-sav'].last_updated.toISOString().indexOf('2026-11-28T10') === 0, 'updated');
  env.ctx.buildDashboard_();
  assert.strictEqual(F.dashboardById(env)['ACT-alpha-sav'], undefined);
});

test('an account the bridges did not return keeps its old balance and date - and shows Error, not a fresh date', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => b.accounts.splice(1, 1) }); // the bridge forgets Alpha Savings
  const res = env.ctx.runBridgeUpdate_('t');
  const row = F.accountsById(env)['ACT-alpha-sav'];
  assert.strictEqual(row.balance, 5000);
  assert.strictEqual(row.last_updated.toISOString(), '2026-11-28T09:00:00.000Z', 'its own date, not today\'s fetch');
  assert.ok(/NOT UPDATED \(1\)/.test(res.summary) === true, 'Gamma stale');
});

test('repeating a clean update changes nothing', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const settled = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Retired ids']);
  env.ctx.runBridgeUpdate_('t');
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Retired ids']), settled);
});

// ============================================================ balance history ===

test('balance history: one reading per current account for the day; not-updated accounts get none; old rows are untouched', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const res = env.ctx.runBridgeUpdate_('t');
  same(F.balanceLines(env), [
    '2026-11-01|ACT-alpha-chk|1000',
    '2026-11-01|ACT-gamma-card|-870',
    '2026-11-28|ACT-alpha-chk|1250.5',
    '2026-11-28|ACT-alpha-sav|5000',
    '2026-11-28|ACT-beta-card|-260.75',
  ]);
  same(res.report.counts.balance, { added: 3, updated: 0, skipped: 1 });
});

test('balance history: a second update the same day rewrites that day\'s rows in place (new value, same row count)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  F.seedBridges(env, ['bridge.test'], () => ({ code: 200, body: F.householdBody(env, (b) => (b.accounts[0].balance = '1300.25')) }));
  const res = env.ctx.runBridgeUpdate_('t');
  same(res.report.counts.balance, { added: 0, updated: 3, skipped: 1 });
  assert.ok(F.balanceLines(env).indexOf('2026-11-28|ACT-alpha-chk|1300.25') >= 0);
  assert.strictEqual(F.balanceLines(env).length, 5, 'still five rows');
});

test('balance history: the next day adds a new reading and keeps yesterday\'s', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.setNow('2026-11-29T14:00:00Z');
  F.seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: F.householdBody(env, (b) => b.accounts.slice(0, 3).forEach((a) => (a['balance-date'] = env.fake.epoch('2026-11-29T10:00:00Z')))),
  }));
  env.ctx.runBridgeUpdate_('t');
  const lines = F.balanceLines(env);
  assert.strictEqual(lines.length, 8);
  assert.ok(lines.indexOf('2026-11-28|ACT-alpha-chk|1250.5') >= 0, 'yesterday kept');
  assert.ok(lines.indexOf('2026-11-29|ACT-alpha-chk|1250.5') >= 0, 'today added');
});

test('balance history: a zero balance and a negative balance are real readings', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => ((b.accounts[1].balance = '0'), (b.accounts[2].balance = '-0.01')) });
  env.ctx.runBridgeUpdate_('t');
  const lines = F.balanceLines(env);
  assert.ok(lines.indexOf('2026-11-28|ACT-alpha-sav|0') >= 0, 'zero is kept: ' + lines);
  assert.ok(lines.indexOf('2026-11-28|ACT-beta-card|-0.01') >= 0);
});

test('balance history: the Balance tab\'s own columns are the ones the project says (date, account_id, account_name, balance)', () => {
  const env = makeEnv();
  same(Array.from(env.CONFIG.BALANCE_COLUMNS), ['date', 'account_id', 'account_name', 'balance']);
});

test('known gap: a bridge account that arrives with no balance blanks the stored balance (partial responses)', () => {
  // CHARACTERISATION, not a wish. A partial answer from a bridge overwrites a
  // good balance with an empty cell. Listed in TESTING.md under "known gaps";
  // when it is fixed, change this test deliberately.
  const env = makeEnv();
  F.seedHousehold(env, { body: (b) => delete b.accounts[0].balance });
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.accountsById(env)['ACT-alpha-chk'].balance, '');
});
