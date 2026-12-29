'use strict';
/**
 * Missing, renamed, damaged and wrongly formatted tabs - and the Repair sheet code.
 *
 * WHAT MUST STAY TRUE
 *   - An update needs the Accounts, Balance and Transaction tabs. If one is
 *     missing (or renamed, even by a space) it stops BEFORE any request and
 *     before anything is written, and says which tab. It never writes half.
 *   - A Dashboard that cannot be rebuilt is reported, and the bridge update
 *     that ran before it still counts.
 *   - Text where a date, number or tick-box should be is read the cautious way:
 *     "when in doubt, say not updated".
 *   - Repair sheet (setupSchema) makes missing headers, reports differing ones
 *     and NEVER overwrites a cell of data.
 *   - What is NOT checked today is pinned as "known gap" so that fixing it is a
 *     decision, not an accident (see TESTING.md).
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('schema-and-tabs');

const lastAlert = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];

/** The Config and Subscriptions tabs Repair sheet needs. */
function withExtras(env) {
  env.fake.addSheet('Config', [
    ['Types', 'Persons', 'Categories', '', ''],
    ['Checking', 'Jude', 'Daily', '', ''],
    ['Savings', 'Lorena', 'Bills', '', ''],
    ['Credit card', 'House', '', '', ''],
    ['Other', '', '', '', ''],
  ]);
  env.fake.addSheet('Subscriptions', [Array.from(env.CONFIG.SUBSCRIPTIONS_COLUMNS)]);
}

/** 1-based column of an Accounts key. */
const accCol = (env, key) => env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === key).index + 1;

// ================================================ a tab the update needs is gone ===

['Accounts', 'Balance', 'Transaction'].forEach(function (name) {
  test('the ' + name + ' tab is missing: the update stops before any request or change, and names the tab', () => {
    const env = makeEnv();
    F.seedHousehold(env);
    delete env.fake.state.sheets[name];
    const others = ['Accounts', 'Balance', 'Transaction', 'Dashboard'].filter((n) => n !== name);
    const before = tabState(env, others) + JSON.stringify(env.fake.state.props);
    assert.throws(() => env.ctx.runBridgeUpdate_('t'), new RegExp('Required tab not found: "' + name + '"'));
    assert.strictEqual(tabState(env, others) + JSON.stringify(env.fake.state.props), before, 'not one cell or property changed');
    assert.strictEqual(env.fake.state.fetchLog.length, 0, 'no request was made');
    assert.strictEqual(F.updateLogRows(env).filter((r) => r.level === 'error').length, 1, 'the failure is in the Update log');
  });

  test('the ' + name + ' tab renamed by one space is "missing" too - the same stop, the same words', () => {
    const env = makeEnv();
    F.seedHousehold(env);
    env.fake.state.sheets[name + ' '] = env.fake.state.sheets[name];
    delete env.fake.state.sheets[name];
    assert.throws(() => env.ctx.runBridgeUpdate_('t'), new RegExp('Required tab not found: "' + name + '"'));
    assert.strictEqual(env.fake.state.fetchLog.length, 0);
  });
});

test('the Dashboard tab is missing: Update everything still updates the accounts and says the Dashboard failed', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  delete env.fake.state.sheets['Dashboard'];
  env.ctx.menuUpdateEverything();
  const a = lastAlert(env);
  assert.strictEqual(a.title, 'Update everything finished with problems');
  assert.ok(/DASHBOARD REBUILD FAILED:\nRequired tab not found: "Dashboard"/.test(a.message), a.message);
  assert.strictEqual(F.accountsById(env)['ACT-alpha-chk'].balance, 1250.5, 'the bridge part had already worked');
});

test('Rebuild Dashboard alone, with the tab missing: a message, not a crash', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  delete env.fake.state.sheets['Dashboard'];
  env.ctx.menuBuildDashboard();
  assert.strictEqual(lastAlert(env).title, 'Dashboard rebuild failed');
  assert.ok(/Required tab not found: "Dashboard"/.test(lastAlert(env).message));
});

test('the Accounts tab emptied completely (header too): the update refuses before it writes anything', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const s = env.fake.sheet('Accounts');
  s.getRange(1, 1, s.getLastRow(), env.CONFIG.ACCOUNTS_COLUMNS.length).clearContent();
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction']);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /The Accounts tab is empty - not even its header row\. Nothing was changed\. Bring it back with File > Version history/);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction']), before);
  assert.strictEqual(env.fake.state.fetchLog.length, 0, 'no request was made');
});

test('the Accounts header row blanked but the accounts left: the update refuses, says what row 1 should hold, and writes nothing', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const s = env.fake.sheet('Accounts');
  s.getRange(1, 1, 1, env.CONFIG.ACCOUNTS_COLUMNS.length).clearContent();
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction']);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /Accounts layout not recognised\. Row 1 should have "last_updated" in column M/);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction']), before);
  assert.strictEqual(env.fake.state.fetchLog.length, 0);
});

test('an Accounts tab with a header and no accounts: every bridge account is added, nothing fails', () => {
  const env = makeEnv();
  F.seedHousehold(env, { accounts: [] });
  const res = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(res.report.counts.accounts.added, 4);
  same(structuralProblems(env), []);
});

// ====================================================== text where a type belongs ===

test('a last_updated that is text, a number, empty or an invalid date counts as NOT updated - only a real date is current', () => {
  const env = makeEnv();
  const now = env.fake.D('2026-11-28T14:00:00Z');
  const state = (v) => env.ctx.accountFreshness_('ACT-x', v, now, env.fake.tz).state;
  same([state('2026-11-28'), state(46000), state(''), state(null), state(undefined), state(env.fake.D('not a date')), state(true), state(env.fake.D('2026-11-28T09:00:00Z'))],
    ['undated', 'undated', 'undated', 'undated', 'undated', 'undated', 'undated', 'current']);
});

test('a last_updated typed as text on the sheet shows up in the NOT UPDATED list - never as a silent all-clear', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.sheet('Accounts')._set(2, accCol(env, 'last_updated'), '2026-11-28');
  const labels = env.ctx.readNotUpdatedAccounts_(env.fake.D('2026-11-28T14:00:00Z')).included.map((n) => n.label);
  assert.ok(labels.indexOf('Alpha Checking') >= 0, labels.join(', '));
});

test('the include cell: a tick, or the words true / yes / y / 1 / include / active in any case, mean "show it"; everything else means hide', () => {
  const env = makeEnv();
  const inc = env.ctx.isAccountIncluded_;
  const shown = [true, 'TRUE', 'true', ' Yes ', 'y', '1', 1, 'include', 'ACTIVE'];
  const hidden = [false, 'FALSE', 'no', 'N', '0', 0, 'inactive', '', null, undefined, 'maybe', 'x', ' '];
  shown.forEach((v) => assert.strictEqual(inc(v), true, JSON.stringify(v)));
  hidden.forEach((v) => assert.strictEqual(inc(v), false, JSON.stringify(v)));
});

test('transaction ids: a number, or an id with spaces, in the sheet still matches the bridge\'s text id - updated in place, not added; a blank id is never matched', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraTransactions: [
      F.txRow(env, '2026-11-20T10:00:00Z', 'Alpha Checking', -1, 'number id', 'ACT-alpha-chk', 12345),
      F.txRow(env, '2026-11-20T10:00:00Z', 'Alpha Checking', -2, 'spaced id', 'ACT-alpha-chk', '  TRN-S  '),
      F.txRow(env, '2026-11-20T10:00:00Z', 'Alpha Checking', -3, 'blank id', 'ACT-alpha-chk', ''),
    ],
    body: (b) => b.accounts[0].transactions.push(F.rawTx(env, '12345', '2026-11-20T10:00:00Z', -1.5, 'number id v2'), F.rawTx(env, 'TRN-S', '2026-11-20T10:00:00Z', -2.5, 'spaced id v2')),
  });
  const res = env.ctx.runBridgeUpdate_('t');
  same([res.report.counts.transactions.updated, res.report.counts.transactions.added], [2, 3], 'the two odd ids were updated; TRN-1, 2 and 3 are new');
  const tx = F.transactionsById(env);
  same([tx['12345'].amount, tx['TRN-S'].amount], [-1.5, -2.5]);
  const sheet = env.fake.sheet('Transaction');
  let blank = 0;
  for (let r = 2; r <= sheet.getLastRow(); r++) if (String(sheet._get(r, 9)).trim() === '') blank++;
  assert.strictEqual(blank, 1, 'the row with no id is still there, untouched');
  same(structuralProblems(env), ['Transaction row 5 is cut short'], 'and the checker flags that row (it was put there on purpose)');
});

test('known gap: a Balance date that is TEXT is not recognised as "today", so that day gets a second reading (and then stays at two)', () => {
  // CHARACTERISATION. appendBalanceSnapshots_ looks for today's row by real
  // dates only. A date turned into text by hand (or by a paste) makes a
  // duplicate for that day. It does not grow: the new row is a real date.
  // Listed in TESTING.md. A fix would be a decision (it changes how history is read).
  const env = makeEnv();
  F.seedHousehold(env, { extraBalance: [['2026-11-28', 'ACT-alpha-chk', 'CHECKING (1111)', 1111]] });
  env.ctx.runBridgeUpdate_('t');
  env.ctx.runBridgeUpdate_('t');
  const mine = F.balanceLines(env).filter((l) => l.indexOf('2026-11-28|ACT-alpha-chk') === 0);
  same(mine, ['2026-11-28|ACT-alpha-chk|1111', '2026-11-28|ACT-alpha-chk|1250.5']);
});

test('known gap: the headers of Balance and Transaction are NOT checked during an update - columns are used by position', () => {
  // CHARACTERISATION. Repair sheet reports a differing header (next tests), but
  // an update does not look. If someone reorders the columns of Balance, an
  // update writes the wrong values under the wrong headings. Listed in
  // TESTING.md as a candidate safeguard; adding it needs your decision.
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.sheet('Balance')._set(1, 2, 'acct');
  const res = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(res.report.counts.balance.added, 3, 'the update went ahead');
  assert.strictEqual(env.fake.sheet('Balance')._get(1, 2), 'acct', 'and left the header alone');
});

// ============================================================ Repair sheet ===

test('headers: an empty row 1 is filled in, bold and frozen; data below is never touched', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = env.fake.sheet('Balance');
  for (let c = 1; c <= 4; c++) sheet._set(1, c, '');
  const dataBefore = [2, 3].map((r) => [1, 2, 3, 4].map((c) => String(sheet._get(r, c))).join('|')).join(';');
  assert.strictEqual(env.ctx.ensureHeaders_('Balance', env.CONFIG.BALANCE_COLUMNS), 'Balance: headers created (4 columns).');
  same([1, 2, 3, 4].map((c) => sheet._get(1, c)), ['date', 'account_id', 'account_name', 'balance']);
  assert.strictEqual(sheet.frozenRows, 1);
  assert.strictEqual([2, 3].map((r) => [1, 2, 3, 4].map((c) => String(sheet._get(r, c))).join('|')).join(';'), dataBefore);
});

test('headers: matching ones are "OK"; extra columns of your own to the right are fine', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  assert.strictEqual(env.ctx.ensureHeaders_('Balance', env.CONFIG.BALANCE_COLUMNS), 'Balance: headers OK.');
  env.fake.sheet('Balance')._set(1, 6, 'my notes');
  assert.strictEqual(env.ctx.ensureHeaders_('Balance', env.CONFIG.BALANCE_COLUMNS), 'Balance: headers OK.');
});

test('headers: a different one, or a missing one, is reported column by column and left exactly as it is', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = env.fake.sheet('Balance');
  sheet._set(1, 2, 'acct');
  sheet._set(1, 4, '');
  const text = env.ctx.ensureHeaders_('Balance', env.CONFIG.BALANCE_COLUMNS);
  assert.strictEqual(text, 'Balance: headers differ from schema (left as-is):\n  col 2: found "acct", expected "account_id"\n  col 4: found "", expected "balance"');
  same([sheet._get(1, 2), sheet._get(1, 4)], ['acct', '']);
});

test('headers: a tab that does not exist is an error naming it', () => {
  const env = makeEnv();
  assert.throws(() => env.ctx.ensureHeaders_('Balance', env.CONFIG.BALANCE_COLUMNS), /Required tab not found: "Balance"/);
});

test('the old Accounts header "active" becomes "include", and says so', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.sheet('Accounts')._set(1, accCol(env, 'include'), 'active');
  assert.strictEqual(env.ctx.repairAccountsSchema_(), 'Accounts: renamed column I header active -> include.\nAccounts: headers match schema.');
  assert.strictEqual(env.fake.sheet('Accounts')._get(1, accCol(env, 'include')), 'include');
  assert.strictEqual(env.ctx.repairAccountsSchema_(), 'Accounts: headers match schema.', 'and only once');
});

test('Accounts headers that differ are listed and left alone', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.sheet('Accounts')._set(1, accCol(env, 'apr'), 'rate');
  const text = env.ctx.repairAccountsSchema_();
  assert.ok(/^Accounts: headers DO NOT match schema \(left as-is\):\n  col 6: found "rate", expected "apr"$/.test(text), text);
  assert.strictEqual(env.fake.sheet('Accounts')._get(1, accCol(env, 'apr')), 'rate');
});

test('the old Transaction header "account_name" becomes "nickname" in the same column; nothing else moves', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const col = env.CONFIG.TRANSACTION_COLUMNS.indexOf('nickname') + 1;
  env.fake.sheet('Transaction')._set(1, col, 'account_name');
  const before = tabState(env, ['Transaction']).replace('"account_name"', '"nickname"');
  assert.strictEqual(env.ctx.repairTransactionNicknameHeader_(), 'Transaction: renamed header account_name -> nickname.');
  assert.strictEqual(tabState(env, ['Transaction']), before);
  assert.strictEqual(env.ctx.repairTransactionNicknameHeader_(), '', 'nothing to do the second time');
});

test('Repair sheet: reports every step, seeds the two missing lists, puts dropdowns and tick-boxes where they belong, and changes no data', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  withExtras(env);
  const dataBefore = tabState(env, ['Accounts', 'Balance', 'Transaction']);
  env.ctx.setupSchema();
  const a = lastAlert(env);
  assert.strictEqual(a.title, 'Setup / repair schema');
  [
    'Balance: headers OK.', 'Transaction: headers OK.', 'Subscriptions: headers OK.', 'Accounts: headers match schema.',
    'Config lists seeded: Frequency, Status (edit them in the Config tab).',
    '  Types -> ACCOUNTS.type (4 options)', '  Persons -> ACCOUNTS.person (3 options)', '  Categories -> ACCOUNTS.category (2 options)',
    '  Accounts -> SUBSCRIPTIONS.account_name (4 options)', '  Frequency -> SUBSCRIPTIONS.frequency (4 options)', '  Status -> SUBSCRIPTIONS.status (4 options)',
    'Accounts.include: checkbox validation applied through row 56',
    '  ACCOUNTS: filter through row 56', '  BALANCE: filter through row 3', '  DASHBOARD: filter through row ',
  ].forEach((s) => assert.ok(a.message.indexOf(s) >= 0, 'missing "' + s + '" in:\n' + a.message));
  assert.ok(/Transaction nicknames: \d+ row\(s\) refreshed from Accounts\./.test(a.message), a.message);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction']), dataBefore, 'no data cell changed');

  const rules = env.fake.sheet('Accounts').validations;
  const typeRule = rules.filter((v) => v.col === accCol(env, 'type'))[0];
  same([typeRule.row, typeRule.numRows, typeRule.rule.type, typeRule.rule.allowInvalid], [2, 55, 'list', false]);
  same(typeRule.rule.list, ['Checking', 'Savings', 'Credit card', 'Other'], 'the list is the one in the Config tab');
  const box = rules.filter((v) => v.col === accCol(env, 'include'))[0];
  same([box.rule.type, box.row, box.numRows], ['checkbox', 2, 55]);
  const sub = env.fake.sheet('Subscriptions').validations.filter((v) => v.rule.type === 'list');
  assert.strictEqual(sub.length, 3, 'account, frequency, status');
  same(sub.filter((v) => v.col === env.CONFIG.SUBSCRIPTIONS_COLUMNS.indexOf('frequency') + 1)[0].rule.list, ['Weekly', 'Monthly', 'Quarterly', 'Yearly']);
});

test('Repair sheet run again: nothing is seeded twice and nothing changes', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  withExtras(env);
  env.ctx.setupSchema();
  const settled = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Config', 'Subscriptions']);
  env.ctx.setupSchema();
  assert.ok(/Config lists: all present\./.test(lastAlert(env).message));
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Config', 'Subscriptions']), settled);
  assert.strictEqual(env.fake.sheet('Accounts').filter.numCols, 15, 'one filter, replaced - not stacked');
});

test('Repair sheet leaves a list you have edited alone, and only seeds a list whose heading is empty', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  withExtras(env);
  const cfg = env.fake.sheet('Config');
  cfg._set(1, 4, 'Frequency');
  cfg._set(2, 4, 'Daily');
  cfg._set(3, 4, 'Never');
  env.ctx.setupSchema();
  assert.ok(/Config lists seeded: Status \(/.test(lastAlert(env).message), lastAlert(env).message);
  same([cfg._get(2, 4), cfg._get(3, 4), cfg._get(4, 4)], ['Daily', 'Never', ''], 'your Frequency list is as you left it');
});

test('Repair sheet with a differing header reports it and still does everything else', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  withExtras(env);
  env.fake.sheet('Balance')._set(1, 2, 'acct');
  env.ctx.setupSchema();
  const text = lastAlert(env).message;
  assert.ok(/Balance: headers differ from schema \(left as-is\):\n  col 2: found "acct", expected "account_id"/.test(text), text);
  assert.ok(/Dropdowns applied:/.test(text) && /Header rows: bold applied/.test(text), 'it went on to the end');
});
