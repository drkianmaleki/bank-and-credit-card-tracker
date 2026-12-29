'use strict';
/**
 * The weak spots crash.test.cjs found - each pinned by name.
 *
 * crash.test.cjs cuts every kind of run short at EVERY change and checks the
 * sheet afterwards. When it found something, the fix got a test of its own
 * here, which makes the one failing write by what it IS (the table of the
 * Dashboard, the live Transaction tab ...) and not by its number in a list that
 * changes whenever the code changes. If one of these fails, the message names
 * the weak spot that came back.
 *
 *   1. Dashboard rebuild    cleared the table, THEN wrote it: a failed write
 *                           in between wiped Min payment, Statement Balance,
 *                           Planned and Extra, and the next rebuild had nothing
 *                           left to keep.
 *   2. Archive              cleared the live Transaction / Balance tab, THEN
 *                           wrote the recent rows back: a failed write in
 *                           between left the tab empty - and the recent rows
 *                           exist nowhere else.
 *   3. Archive year tab     inserted first, header second: a cut in between
 *                           left a tab without header, and the first archived
 *                           row took the header's place.
 *   4. Retired ids tab      inserted first, filled second: a cut in between
 *                           left an empty tab that stopped every later update
 *                           (and the monthly job) until you ran the repair menu.
 *   5. Merge                a merge that stopped after your Dashboard entries
 *                           moved to the new id and before the Accounts row
 *                           followed was followed by a Dashboard rebuild that
 *                           dropped those entries.
 *   6. KNOWN GAP            a cut between making an archive spreadsheet and
 *                           remembering its id leaves one empty extra file.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems, isDate } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('crash-fixes');

// ================================================================== helpers ===

/**
 * Makes the FIRST write that matches `where` fail, once, before it changes
 * anything - how Google's own failures (quota, timeout, "service error") look.
 * `where` gets {tab, row, col, rows, cols, method}.
 * @return {{hits: function(): number}}
 */
function failOnce(env, where) {
  const probe = env.fake.sheet('Accounts').getRange(1, 1, 1, 1);
  const rangeProto = Object.getPrototypeOf(probe);
  let armed = true;
  let hits = 0;
  ['setValues', 'setValue'].forEach((method) => {
    const original = rangeProto[method];
    rangeProto[method] = function () {
      const at = { tab: this.sheet.getName(), row: this.row, col: this.col, rows: this.numRows, cols: this.numCols, method };
      if (armed && where(at)) {
        armed = false;
        hits++;
        const e = new Error('INJECTED FAILURE (' + method + ' on "' + at.tab + '" row ' + at.row + ')');
        e.injected = true;
        throw e;
      }
      return original.apply(this, arguments);
    };
  });
  return { hits: () => hits };
}

/** A Script Property write that fails once, for one key. */
function failPropertyOnce(env, key) {
  const service = env.ctx.PropertiesService;
  const original = service.getScriptProperties;
  let armed = true;
  service.getScriptProperties = function () {
    const p = original.call(service);
    const set = p.setProperty;
    p.setProperty = function (k) {
      if (armed && k === key) {
        armed = false;
        throw new Error('INJECTED FAILURE (property ' + key + ')');
      }
      return set.apply(this, arguments);
    };
    return p;
  };
}

const colOf = (env, key) => env.CONFIG.DASHBOARD.COLUMNS.findIndex((c) => c.key === key) + 1;

function typeOnDashboard(env, id, key, value) {
  env.fake.sheet('Dashboard')._set(F.dashboardById(env)[id]._row, colOf(env, key), value);
}

/** What is typed on the Dashboard, by hidden id, plus the Budget. */
function typedValues(env) {
  const rows = F.dashboardById(env);
  const out = {};
  Object.keys(rows).forEach((id) => {
    const typed = ['min_payment', 'statement_balance', 'planned', 'extra'].map((k) => rows[id][k]);
    if (typed.some((v) => v !== '' && v !== undefined && v !== null)) out[id] = typed;
  });
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  out.budget = env.fake.sheet('Dashboard')._get(S.budget.row, colOf(env, S.budget.valueColKey));
  return JSON.stringify(out);
}

function typeThings(env, ids) {
  ids.forEach((id, i) => {
    typeOnDashboard(env, id, 'planned', 100 + i);
    typeOnDashboard(env, id, 'min_payment', 20 + i);
    if (i === 0) typeOnDashboard(env, id, 'extra', 15);
  });
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  env.fake.sheet('Dashboard')._set(S.budget.row, colOf(env, S.budget.valueColKey), 3000);
}

/** Old rows to archive: transactions older than 2 months, balances older than 12. */
function archiveWorld(env) {
  F.seedHousehold(env, {
    extraTransactions: [
      F.txRow(env, '2026-08-15T17:00:00Z', 'Alpha Checking', -1, 'old one', 'ACT-alpha-chk', 'TRN-A'),
      F.txRow(env, '2025-12-10T17:00:00Z', 'Alpha Checking', -2, 'older one', 'ACT-alpha-chk', 'TRN-B'),
    ],
    extraBalance: [
      F.balRow(env, '2025-09-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900),
      F.balRow(env, '2025-10-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 950),
    ],
  });
}

const booksNamed = (env, name) => env.fake.otherBooks().filter((b) => b.name === name);

/** Values of one column of every tab of the archive books with this name, below the header. */
function archivedValues(env, bookName, col) {
  const out = [];
  booksNamed(env, bookName).forEach((b) => {
    Object.keys(b.tabs).forEach((t) => {
      const s = b.tabs[t];
      for (let r = 2; r <= s.getLastRow(); r++) {
        const v = s._get(r, col);
        out.push(isDate(v) ? v.toISOString().slice(0, 10) : String(v));
      }
    });
  });
  return out.sort();
}

// The account that came back under a new id (the world of retired-ids-flow.test.cjs).
const DELTA_OLD = {
  account_id: 'ACT-delta-old', nickname: 'Delta Checking', type: 'Checking', person: 'Jude', include: true,
  balance: 10, institution: 'Delta Bank', account_name: 'CHECKING (5555)', at: '2026-10-26T12:00:00Z',
  account_note: 'pays the bills',
};
const DELTA_NEW = {
  account_id: 'ACT-delta-new', include: true, balance: 12, institution: 'Delta Bank',
  account_name: 'CHK (5555)', at: '2026-11-28T09:00:00Z',
};

function pairWorld(env) {
  F.seedHousehold(env, {
    accounts: F.HOUSEHOLD.concat([DELTA_OLD, DELTA_NEW]),
    extraBalance: [
      F.balRow(env, '2026-10-20T14:00:00Z', 'ACT-delta-old', 'CHECKING (5555)', 10),
      F.balRow(env, '2026-11-24T14:00:00Z', 'ACT-delta-new', 'CHK (5555)', 11),
    ],
    extraTransactions: [
      F.txRow(env, '2026-10-20T17:00:00Z', 'Delta Checking', -20, 'Rent share', 'ACT-delta-old', 'TRN-D1'),
      F.txRow(env, '2026-11-25T17:00:00Z', ' >>CHK (5555)', -7, 'Lunch', 'ACT-delta-new', 'TRN-D2'),
    ],
    body: (b) => {
      b.accounts.push(
        F.rawAccount(env, 'ACT-delta-new', 'CHK (5555)', 'Delta Bank', 12, '2026-11-28T10:00:00Z', [
          F.rawTx(env, 'TRN-D2', '2026-11-25T17:00:00Z', -7, 'Lunch'),
        ]),
        F.rawAccount(env, 'ACT-delta-old', 'CHECKING (5555)', 'Delta Bank', 10, '2026-10-26T12:00:00Z', [
          F.rawTx(env, 'TRN-D1', '2026-10-20T17:00:00Z', -20, 'Rent share'),
        ])
      );
    },
  });
  typeThings(env, ['ACT-delta-old', 'ACT-beta-card']);
}

const lastDialog = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];

// ============================================ 1. the Dashboard rebuild ===

test('Dashboard rebuild: when the write of the table fails, the old table - and what you typed in it - is exactly as it was', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  typeThings(env, ['ACT-beta-card', 'ACT-alpha-chk']);
  const D = env.CONFIG.DASHBOARD;
  const before = tabState(env, ['Dashboard']);
  const typed = typedValues(env);
  const cut = failOnce(env, (w) => w.tab === 'Dashboard' && w.method === 'setValues' && w.row === D.DATA_START_ROW && w.cols === D.COLUMNS.length);

  assert.throws(() => env.ctx.buildDashboard_(), /INJECTED FAILURE/);
  assert.strictEqual(cut.hits(), 1, 'the table write was the one that failed');
  assert.strictEqual(tabState(env, ['Dashboard']), before, 'nothing on the Dashboard changed');
  assert.strictEqual(typedValues(env), typed);

  env.ctx.buildDashboard_(); // the next rebuild finds everything to keep
  assert.strictEqual(typedValues(env), typed, 'and keeps it');
  same(structuralProblems(env), []);
});

test('Dashboard rebuild: a table that shrinks (an account left out) leaves no stale row below it', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const acc = F.accountsById(env);
  const includeCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'include').index + 1;
  env.fake.sheet('Accounts')._set(acc['ACT-alpha-sav']._row, includeCol, false);
  env.fake.sheet('Accounts')._set(acc['manual-0001']._row, includeCol, false);
  env.ctx.buildDashboard_();
  const D = env.CONFIG.DASHBOARD;
  const dash = env.fake.sheet('Dashboard');
  const ids = Object.keys(F.dashboardById(env)).sort();
  same(ids, ['ACT-alpha-chk', 'ACT-beta-card', 'ACT-gamma-card']);
  for (let r = D.DATA_START_ROW + 3; r <= dash.getLastRow(); r++) {
    for (let c = 1; c <= D.COLUMNS.length; c++) assert.strictEqual(dash._get(r, c), '', 'row ' + r + ' column ' + c + ' is empty');
  }
});

// ================================================== 2. the archive step ===

test('archive of transactions: when the rewrite of the live Transaction tab fails, every row is still on it, and the next run finishes without duplicates', () => {
  const env = makeEnv();
  archiveWorld(env);
  const before = tabState(env, ['Transaction']);
  const cut = failOnce(env, (w) => w.tab === 'Transaction' && w.method === 'setValues');

  assert.throws(() => env.ctx.archiveOldTransactions_(), /INJECTED FAILURE/);
  assert.strictEqual(cut.hits(), 1);
  assert.strictEqual(tabState(env, ['Transaction']), before, 'the live tab still holds every row, the recent ones included');
  same(archivedValues(env, 'Finance - Transaction Archive', 9).map((s) => s), ['TRN-A', 'TRN-B'], 'the old rows are in the archive too: in both places, never in none');

  env.ctx.archiveOldTransactions_();
  const ids = [];
  const live = env.fake.sheet('Transaction');
  for (let r = 2; r <= live.getLastRow(); r++) if (String(live._get(r, 9)).trim()) ids.push(String(live._get(r, 9)));
  same(ids.sort(), ['TRN-old'], 'only the recent row is left on the live tab');
  same(archivedValues(env, 'Finance - Transaction Archive', 9), ['TRN-A', 'TRN-B'], 'each old row is in the archive once');
  same(structuralProblems(env), []);
});

test('archive of balances: when the rewrite of the live Balance tab fails, every reading is still on it, and the next run finishes without duplicates', () => {
  const env = makeEnv();
  archiveWorld(env);
  const before = tabState(env, ['Balance']);
  const cut = failOnce(env, (w) => w.tab === 'Balance' && w.method === 'setValues');

  assert.throws(() => env.ctx.archiveOldBalanceSnapshots_(), /INJECTED FAILURE/);
  assert.strictEqual(cut.hits(), 1);
  assert.strictEqual(tabState(env, ['Balance']), before, 'the live tab still holds every reading, the recent ones included');
  same(archivedValues(env, 'Finance - Balance Archive', 1), ['2025-09-15', '2025-10-15']);

  env.ctx.archiveOldBalanceSnapshots_();
  same(F.balanceLines(env).map((l) => l.slice(0, 10)).sort(), ['2026-11-01', '2026-11-01'], 'the two recent readings stay');
  same(archivedValues(env, 'Finance - Balance Archive', 1), ['2025-09-15', '2025-10-15'], 'each old reading is in the archive once');
  same(structuralProblems(env), []);
});

test('archive: the live tab is rewritten in ONE write (the kept rows, then blank rows) - never cleared first', () => {
  const env = makeEnv();
  archiveWorld(env);
  const writes = [];
  const probe = env.fake.sheet('Accounts').getRange(1, 1, 1, 1);
  const rangeProto = Object.getPrototypeOf(probe);
  ['setValues', 'setValue'].forEach((method) => {
    const original = rangeProto[method];
    rangeProto[method] = function () {
      const tab = this.sheet.getName();
      if (tab === 'Transaction' || tab === 'Balance') writes.push(tab + ' ' + method + ' ' + this.numRows + 'x' + this.numCols);
      return original.apply(this, arguments);
    };
  });
  env.ctx.archiveOldTransactions_();
  env.ctx.archiveOldBalanceSnapshots_();
  same(writes, ['Transaction setValues 3x9', 'Balance setValues 4x4'], 'one write per live tab, as tall as the tab was');
});

// ================================================ 3. an archive tab without header ===

test('archive of transactions: a year tab left empty by a run cut short gets its header at the next run, and no row takes its place', () => {
  const env = makeEnv();
  archiveWorld(env);
  const cols = env.CONFIG.TRANSACTION_COLUMNS.length;
  failOnce(env, (w) => w.method === 'setValues' && w.row === 1 && w.rows === 1 && w.cols === cols && /^20\d\d$/.test(w.tab));
  assert.throws(() => env.ctx.archiveOldTransactions_(), /INJECTED FAILURE/);
  const book = booksNamed(env, 'Finance - Transaction Archive')[0];
  assert.ok(book && Object.keys(book.tabs).some((t) => /^20\d\d$/.test(t) && book.tabs[t].getLastRow() === 0), 'a year tab exists and is empty');

  env.ctx.archiveOldTransactions_();
  const after = booksNamed(env, 'Finance - Transaction Archive');
  assert.strictEqual(after.length, 1, 'still one archive spreadsheet');
  ['2025', '2026'].forEach((year) => {
    const sheet = after[0].tabs[year];
    assert.strictEqual(sheet._get(1, 1), 'posted', year + ': the header is on row 1');
    assert.strictEqual(sheet.getLastRow(), 2, year + ': one row below it');
  });
  same(archivedValues(env, 'Finance - Transaction Archive', 9), ['TRN-A', 'TRN-B']);
});

test('archive of balances: a year tab left empty by a run cut short gets its header at the next run, and no row takes its place', () => {
  const env = makeEnv();
  archiveWorld(env);
  const cols = env.CONFIG.BALANCE_COLUMNS.length;
  failOnce(env, (w) => w.method === 'setValues' && w.row === 1 && w.rows === 1 && w.cols === cols && /^20\d\d$/.test(w.tab));
  assert.throws(() => env.ctx.archiveOldBalanceSnapshots_(), /INJECTED FAILURE/);

  env.ctx.archiveOldBalanceSnapshots_();
  const after = booksNamed(env, 'Finance - Balance Archive');
  assert.strictEqual(after.length, 1);
  const sheet = after[0].tabs['2025'];
  assert.strictEqual(sheet._get(1, 1), 'date', 'the header is on row 1');
  assert.strictEqual(sheet.getLastRow(), 3, 'two readings below it');
});

test('archive: a year tab that already has its header is left alone (no second header)', () => {
  const env = makeEnv();
  archiveWorld(env);
  env.ctx.archiveOldTransactions_();
  const book = booksNamed(env, 'Finance - Transaction Archive')[0];
  const before = JSON.stringify(book.tabs['2025'].cells);
  env.ctx.archiveOldTransactions_();
  assert.strictEqual(JSON.stringify(book.tabs['2025'].cells), before);
});

// ================================================== 4. the Retired ids tab ===

test('Retired ids: an update cut short while the tab was being made leaves it marked, and the next update fills it from the built-in list and goes on', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  failOnce(env, (w) => w.tab === 'Retired ids' && w.method === 'setValues' && w.row === 1);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /INJECTED FAILURE/);
  const sheet = env.fake.sheet('Retired ids');
  assert.ok(sheet && sheet.getLastRow() === 0, 'the tab is there and empty');
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_BUILDING, 'yes', 'and marked as being built');
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_INIT, undefined, 'the record has not been started yet');

  const result = env.ctx.runBridgeUpdate_('t'); // no STOP, no repair menu
  assert.ok(result.summary.length > 0);
  assert.strictEqual(F.retiredRows(env).length, env.CONFIG.RETIRED_IDS_SEED.length, 'the seven accounts of 2 Dec 2026 are on the tab');
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_BUILDING, undefined, 'the mark is gone');
  assert.ok(env.fake.state.props.RETIRED_IDS_INIT, 'the record exists from now on');
  assert.ok(env.fake.state.props.RETIRED_IDS_BACKUP, 'and has its backup copy');
  same(structuralProblems(env), []);
});

test('Retired ids: the same cut while the tab is rebuilt FROM ITS BACKUP: the next update refills it from the backup, with a warning', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  // Your own line, so that the backup holds something the built-in list does not.
  const sheet = env.fake.sheet('Retired ids');
  const row = sheet.getLastRow() + 1;
  env.CONFIG.RETIRED_IDS_COLUMNS.forEach((k, i) => {
    const v = { old_id: 'ACT-mine-old', account: 'Mine', new_id: 'ACT-mine-new', last_data_on: '2026-01-01', retired_on: '2026-12-02', how: 'by hand', last_seen: '', active: 'yes', note: '' }[k];
    sheet._set(row, i + 1, v);
  });
  env.ctx.runBridgeUpdate_('t'); // the backup follows the tab
  const linesBefore = F.retiredRows(env).map((r) => r.old_id).sort();
  assert.ok(linesBefore.indexOf('ACT-mine-old') >= 0);

  delete env.fake.state.sheets['Retired ids'];
  failOnce(env, (w) => w.tab === 'Retired ids' && w.method === 'setValues' && w.row === 1);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /INJECTED FAILURE/);
  assert.strictEqual(env.fake.sheet('Retired ids').getLastRow(), 0, 'left empty');

  env.ctx.runBridgeUpdate_('t');
  same(F.retiredRows(env).map((r) => r.old_id).sort(), linesBefore, 'every line is back, yours included');
  assert.ok(
    F.updateLogRows(env).some((r) => /left empty by an update that was cut short\. It was rebuilt from its backup copy/.test(r.message)),
    'and the Update log says so'
  );
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_BUILDING, undefined);
});

test('Retired ids: after the record existed, an empty tab with NO backup and NO mark still stops the update (it might have been cleared on purpose)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Retired ids').cells = [];
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).forEach((k) => delete env.fake.state.props[k]);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /cannot be read \(the tab is empty\)/);
});

test('Retired ids: an empty tab whose backup survives still stops the update unless it was marked as being built', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Retired ids').cells = [];
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /cannot be read \(the tab is empty\)/);
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_BUILDING, undefined, 'and nothing was marked');
});

test('Retired ids: a mark left behind after the tab was filled is removed quietly, and nothing is reported', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.state.props.RETIRED_IDS_BUILDING = 'yes'; // a run cut short between filling the tab and removing the mark
  const logBefore = F.updateLogRows(env).length;
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_BUILDING, undefined);
  assert.strictEqual(F.updateLogRows(env).length, logBefore, 'no warning for that');
  assert.strictEqual(F.retiredRows(env).length, env.CONFIG.RETIRED_IDS_SEED.length, 'and the tab was not touched');
});

// ======================================================== 5. a half-done merge ===

test('merge stopped after your Dashboard entries moved: the Dashboard is NOT rebuilt over them, the pop-up says what to do, and running again finishes the merge with everything in place', () => {
  const env = makeEnv();
  pairWorld(env);
  const typedBefore = typedValues(env);
  // The write that gives your Accounts row its new id (and the date of its data).
  failOnce(env, (w) => w.tab === 'Accounts' && w.method === 'setValues' && w.rows === 1 && w.cols === 2);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();

  const first = lastDialog(env);
  assert.ok(/problems/i.test(first.title), first.title);
  assert.ok(/DASHBOARD NOT REBUILT/.test(first.message), first.message);
  assert.ok(/Run Update everything again/.test(first.message), 'it says what to do');
  assert.ok(!/Dashboard rebuilt:/.test(first.message), 'and does not claim a rebuild');
  const rowsNow = F.dashboardById(env);
  assert.ok(rowsNow['ACT-delta-new'] && rowsNow['ACT-delta-new'].planned === 100, 'your Planned amount is still on the Dashboard, under the new id');
  assert.strictEqual(rowsNow['ACT-delta-new'].min_payment, 20);
  assert.strictEqual(rowsNow['ACT-delta-new'].extra, 15);

  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  const second = lastDialog(env);
  assert.ok(/complete/i.test(second.title), second.title + ': ' + second.message);
  const accounts = F.accountsById(env);
  assert.ok(accounts['ACT-delta-new'] && !accounts['ACT-delta-old'], 'one row, under the new id');
  assert.strictEqual(accounts['ACT-delta-new'].nickname, 'Delta Checking');
  const rows = F.dashboardById(env);
  assert.strictEqual(rows['ACT-delta-new'].planned, 100);
  assert.strictEqual(rows['ACT-delta-new'].min_payment, 20);
  assert.strictEqual(rows['ACT-delta-new'].extra, 15);
  assert.strictEqual(rows['ACT-delta-new'].nickname, 'Delta Checking');
  assert.strictEqual(typedValues(env).replace(/"ACT-delta-new"/, '"ACT-delta-old"'), typedBefore, 'everything typed is where it was');
  same(structuralProblems(env), []);
});

test('merge that fails BEFORE it moved anything: the Dashboard is rebuilt as usual (only a half-finished merge skips it)', () => {
  const env = makeEnv();
  pairWorld(env);
  // The first thing the merge rewrites is the Balance tab, from the first row of the old id.
  failOnce(env, (w) => w.tab === 'Balance' && w.method === 'setValues' && w.row === 4);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  const dialog = lastDialog(env);
  assert.ok(/problems/i.test(dialog.title), dialog.title);
  assert.ok(/Dashboard rebuilt/.test(dialog.message), 'the rebuild still happened:\n' + dialog.message);
  assert.ok(!/DASHBOARD NOT REBUILT/.test(dialog.message));
  const accounts = F.accountsById(env);
  assert.ok(accounts['ACT-delta-old'] && accounts['ACT-delta-new'], 'both rows are still there: nothing moved');
  assert.strictEqual(F.dashboardById(env)['ACT-delta-old'].planned, 100, 'and your Planned amount is on the old row');

  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  assert.ok(/complete/i.test(lastDialog(env).title), lastDialog(env).message);
  assert.strictEqual(F.dashboardById(env)['ACT-delta-new'].planned, 100, 'carried to the merged account');
  same(structuralProblems(env), []);
});

// ====================================================== 6. a known limitation ===

test('known gap: a cut between making an archive spreadsheet and remembering it leaves ONE EMPTY EXTRA spreadsheet in Drive - nothing is lost', () => {
  // CHARACTERISATION. SpreadsheetApp.create() makes the file; its id is stored
  // in a Script Property a moment later. A failure exactly between the two
  // means the next run cannot know about the first file and makes another. The
  // first is empty. It can be deleted by hand. Fixing this would mean looking
  // in Drive for a file by its name, which could pick up the wrong one.
  const env = makeEnv();
  archiveWorld(env);
  failPropertyOnce(env, 'BALANCE_ARCHIVE_SPREADSHEET_ID');
  assert.throws(() => env.ctx.archiveOldBalanceSnapshots_(), /INJECTED FAILURE/);
  assert.strictEqual(booksNamed(env, 'Finance - Balance Archive').length, 1, 'one (empty) file exists');

  env.ctx.archiveOldBalanceSnapshots_();
  const books = booksNamed(env, 'Finance - Balance Archive');
  assert.strictEqual(books.length, 2, 'the extra, empty file');
  const withRows = books.filter((b) => Object.keys(b.tabs).some((t) => b.tabs[t].getLastRow() > 1));
  assert.strictEqual(withRows.length, 1, 'only one of them holds anything');
  same(archivedValues(env, 'Finance - Balance Archive', 1), ['2025-09-15', '2025-10-15'], 'every old reading is archived, once');
  assert.strictEqual(env.fake.state.props.BALANCE_ARCHIVE_SPREADSHEET_ID, withRows[0].id, 'and the one that holds them is the one remembered');
  same(F.balanceLines(env).map((l) => l.slice(0, 10)).sort(), ['2026-11-01', '2026-11-01']);
});
