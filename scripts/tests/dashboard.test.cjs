'use strict';
/**
 * The Dashboard: what is listed, what is computed, what survives a rebuild.
 *
 * WHAT MUST STAY TRUE
 *   - One row per INCLUDED account, in a fixed order; nothing else.
 *   - Balance, institution, name and status come from the Accounts tab.
 *   - What you typed - Min payment, Statement Balance, Planned, Extra and the
 *     Budget - follows the account_id across rebuilds, and is never given to
 *     another account.
 *   - Total Planned adds exactly the Planned cells of the data rows; Remaining
 *     is Budget minus Total Planned.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('dashboard');

/** Column number (1-based) of a Dashboard column. */
const colOf = (env, key) => env.CONFIG.DASHBOARD.COLUMNS.findIndex((c) => c.key === key) + 1;
const letterOf = (env, key) => String.fromCharCode(64 + colOf(env, key));

/** Types into a Dashboard cell of the row that shows `id`. */
function type(env, id, key, value) {
  const row = F.dashboardById(env)[id]._row;
  env.fake.sheet('Dashboard')._set(row, colOf(env, key), value);
}

/**
 * Evaluates the only two formula shapes the summary may contain, against the
 * cells of the fake sheet: =SUM(I7:I11) and =I1-I2. A cell that itself holds
 * one of those formulas (Remaining points at Total Planned) is evaluated the
 * same way. Any other shape throws, which pins the formulas.
 * @return {{value: number, from: (number|undefined), to: (number|undefined), letter: (string|undefined)}}
 */
function evaluate(env, formula) {
  const sheet = env.fake.sheet('Dashboard');
  const cellValue = (letter, row) => {
    const v = sheet._get(row, letter.charCodeAt(0) - 64);
    if (typeof v === 'string' && v.charAt(0) === '=') return evaluate(env, v).value;
    return typeof v === 'number' ? v : 0;
  };
  let m = /^=SUM\(([A-Z])(\d+):([A-Z])(\d+)\)$/.exec(formula);
  if (m) {
    assert.strictEqual(m[1], m[3], 'one column');
    let sum = 0;
    for (let r = Number(m[2]); r <= Number(m[4]); r++) sum += cellValue(m[1], r);
    return { value: sum, from: Number(m[2]), to: Number(m[4]), letter: m[1] };
  }
  m = /^=([A-Z])(\d+)-([A-Z])(\d+)$/.exec(formula);
  if (m) return { value: cellValue(m[1], Number(m[2])) - cellValue(m[3], Number(m[4])) };
  throw new Error('unexpected formula: ' + formula);
}

const summary = (env) => {
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  const sheet = env.fake.sheet('Dashboard');
  const valueCol = colOf(env, S.budget.valueColKey);
  return {
    budget: sheet._get(S.budget.row, valueCol),
    total: sheet._get(S.totalPlanned.row, valueCol),
    remaining: sheet._get(S.remaining.row, valueCol),
  };
};

test('one row per included account, in the order type, person, name - and nothing else', () => {
  const env = makeEnv();
  F.seedHousehold(env, { accounts: F.HOUSEHOLD.map((a) => (a.account_id === 'ACT-alpha-sav' ? Object.assign({}, a, { include: false }) : a)) });
  const rows = F.dashboardById(env);
  same(Object.keys(rows).sort((a, b) => rows[a]._row - rows[b]._row), ['ACT-alpha-chk', 'ACT-gamma-card', 'ACT-beta-card', 'manual-0001']);
  assert.strictEqual(env.fake.sheet('Dashboard').getLastRow(), 6 + 4, 'header at row 6, four rows below');
});

test('each row shows what the Accounts tab holds: balance, bank, person, type, limit, note, and a name that says when it is unnamed', () => {
  const env = makeEnv();
  const accounts = F.HOUSEHOLD.concat([{ account_id: 'ACT-new-1', include: true, balance: 3, institution: 'Zeta Bank', account_name: 'MYSTERY (9999)', at: '2026-11-28T09:00:00Z' }]);
  F.seedHousehold(env, { accounts });
  const acc = F.accountsById(env);
  const dash = F.dashboardById(env);
  Object.keys(dash).forEach((id) => {
    same([dash[id].balance, dash[id].institution, dash[id].person, dash[id].type], [acc[id].balance, acc[id].institution, acc[id].person, acc[id].type], id);
    assert.strictEqual(dash[id].limit_apr, env.ctx.formatLimitApr_(acc[id].credit_limit, acc[id].apr), id + ' limit (apr)');
  });
  assert.strictEqual(dash['ACT-alpha-chk'].account_note, 'main account');
  assert.strictEqual(dash['ACT-new-1'].nickname, ' >>MYSTERY (9999)', 'unnamed: the bank\'s name behind >>');
  assert.strictEqual(dash['ACT-alpha-chk'].nickname, 'Alpha Checking');
});

test('Bridge status: blank when current, Error when old, M for a row typed by hand - and it turns to Error by itself', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const shown = () => {
    const d = F.dashboardById(env);
    const out = {};
    Object.keys(d).forEach((k) => (out[k] = env.fake.shownStatus(d[k].bridge_status)));
    return out;
  };
  same(shown(), { 'ACT-alpha-chk': '', 'ACT-alpha-sav': '', 'ACT-beta-card': '', 'ACT-gamma-card': 'Error', 'manual-0001': 'M' });
  env.fake.setNow('2026-12-01T14:00:00Z'); // three days on, nobody updated anything
  same(shown(), { 'ACT-alpha-chk': 'Error', 'ACT-alpha-sav': 'Error', 'ACT-beta-card': 'Error', 'ACT-gamma-card': 'Error', 'manual-0001': 'M' });
});

test('what you typed (Min payment, Statement Balance, Planned, Extra) and the Budget survive a rebuild, row by row', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  type(env, 'ACT-beta-card', 'min_payment', 25);
  type(env, 'ACT-beta-card', 'statement_balance', 260);
  type(env, 'ACT-beta-card', 'planned', 100);
  type(env, 'ACT-alpha-chk', 'planned', 50);
  type(env, 'ACT-gamma-card', 'extra', 'promo until 2027');
  env.fake.sheet('Dashboard')._set(1, colOf(env, 'planned'), 4500);

  // Make the order change: Beta Card now belongs to Jude, so it moves up.
  const person = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'person').index + 1;
  env.fake.sheet('Accounts')._set(4, person, 'Jude');
  env.ctx.buildDashboard_();

  const d = F.dashboardById(env);
  same([d['ACT-beta-card'].min_payment, d['ACT-beta-card'].statement_balance, d['ACT-beta-card'].planned], [25, 260, 100]);
  same(d['ACT-alpha-chk'].planned, 50);
  same(d['ACT-gamma-card'].extra, 'promo until 2027');
  assert.ok(d['ACT-beta-card']._row < d['ACT-gamma-card']._row, 'the row did move');
  same(summary(env).budget, 4500);
  same(d['ACT-alpha-sav'].planned, '', 'untyped stays empty');
});

test('Total Planned adds exactly the Planned column of the data rows, and Remaining is Budget minus Total Planned', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  type(env, 'ACT-beta-card', 'planned', 100);
  type(env, 'ACT-alpha-chk', 'planned', 50);
  type(env, 'manual-0001', 'planned', 1500);
  env.fake.sheet('Dashboard')._set(1, colOf(env, 'planned'), 4500);
  env.ctx.buildDashboard_();

  const s = summary(env);
  const total = evaluate(env, s.total);
  assert.strictEqual(total.letter, letterOf(env, 'planned'), 'the Planned column');
  assert.strictEqual(total.from, 7, 'from the first data row');
  assert.strictEqual(total.to, 6 + 5, 'to the last of the five data rows');
  assert.strictEqual(total.value, 1650);
  assert.strictEqual(evaluate(env, s.remaining).value, 4500 - 1650);
});

test('Total Planned follows the number of rows: more accounts, a longer range; none, an empty cell', () => {
  const env = makeEnv();
  F.seedHousehold(env, { accounts: F.HOUSEHOLD.slice(0, 2) });
  assert.strictEqual(evaluate(env, summary(env).total).to, 6 + 2);
  const sheet = env.fake.sheet('Accounts');
  // A named row whose id is blank is given a new id, so to have NO accounts the whole rows must go.
  sheet.getRange(2, 1, 2, env.CONFIG.ACCOUNTS_COLUMNS.length).clearContent();
  env.ctx.buildDashboard_();
  assert.strictEqual(summary(env).total, '', 'no rows, nothing to add');
  assert.ok(/^=[A-Z]1-[A-Z]2$/.test(summary(env).remaining), 'Remaining stays');
  assert.strictEqual(summary(env).budget, 4000, 'the Budget is kept');
  assert.strictEqual(Object.keys(F.dashboardById(env)).length, 0);
});

test('a rebuild with nothing changed changes nothing, however often it runs', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  type(env, 'ACT-beta-card', 'planned', 100);
  env.ctx.buildDashboard_();
  const settled = tabState(env, ['Dashboard']);
  env.ctx.buildDashboard_();
  env.ctx.buildDashboard_();
  assert.strictEqual(tabState(env, ['Dashboard']), settled);
});

test('an account that is removed disappears, and what you typed for it is not handed to another account', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  type(env, 'ACT-gamma-card', 'planned', 870);
  type(env, 'ACT-gamma-card', 'extra', 'gone soon');
  const idCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'account_id').index + 1;
  const row = F.accountsById(env)['ACT-gamma-card']._row;
  env.fake.sheet('Accounts')._set(row, idCol, 'ACT-gamma-card-2'); // the id changes: nothing matches any more
  env.ctx.buildDashboard_();
  const d = F.dashboardById(env);
  assert.strictEqual(d['ACT-gamma-card'], undefined);
  same([d['ACT-gamma-card-2'].planned, d['ACT-gamma-card-2'].extra], ['', ''], 'matched by id only, never by position or name');
});

test('the id column is hidden, and an account with a link has a clickable name', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = env.fake.sheet('Dashboard');
  assert.strictEqual(sheet.hiddenCols[colOf(env, 'account_id')], true);
  const row = F.dashboardById(env)['ACT-alpha-chk']._row;
  assert.strictEqual(sheet.links[row + ',' + colOf(env, 'nickname')], 'https://alpha.example/login', 'a scheme is added');
  const none = F.dashboardById(env)['ACT-beta-card']._row;
  assert.strictEqual(sheet.links[none + ',' + colOf(env, 'nickname')], undefined, 'no link, no link');
});

test('the Dashboard adds up: its balances are the Accounts balances of the included rows', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.ctx.buildDashboard_();
  const dash = F.dashboardById(env);
  const acc = F.accountsById(env);
  const sum = (o, ids) => ids.reduce((s, id) => s + Number(o[id].balance), 0);
  const ids = Object.keys(dash);
  assert.strictEqual(ids.length, 5);
  assert.strictEqual(Math.round(sum(dash, ids) * 100), Math.round(sum(acc, ids) * 100));
  same(structuralProblems(env), []);
});

test('the closing line says how many accounts were listed and how many are not updated', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const res = env.ctx.buildDashboard_();
  same([res.rows, res.notUpdated], [5, 1]);
  assert.ok(/5 account\(s\) listed, 1 marked Error/.test(env.ctx.formatDashboardResult_(res)), env.ctx.formatDashboardResult_(res));
});

test('an unusable Dashboard layout is refused and nothing in it is changed', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.sheet('Dashboard')._set(6, 2, 'Name'); // "Nickname" is gone from the header
  const before = tabState(env, ['Dashboard']);
  assert.throws(() => env.ctx.buildDashboard_());
  assert.strictEqual(tabState(env, ['Dashboard']), before);
});
