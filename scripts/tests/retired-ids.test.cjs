'use strict';
/**
 * Retired ids: the record, the rule, and what protects the record.
 *
 * WHAT MUST STAY TRUE
 *   1. The seven accounts of the merge of 2 Dec 2026 are recorded exactly as
 *      the log said (their ids are pinned by a fingerprint, not copied here).
 *   2. A retired id the bridges still send is left out - when, and ONLY when,
 *      its data is old AND not newer than when it was retired. Anything else
 *      goes through AND says why.
 *   3. A deleted or damaged record is repaired from the backup or stops the
 *      update before anything is written. It never quietly becomes empty.
 *   4. The tab is protected (warning only) and what the script writes into it
 *      cannot be mistaken for a formula.
 */

const crypto = require('crypto');
const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('retired-ids');

const OLD = 'ACT-alpha-chk-old';

/** Accented letters, a Japanese middle dot and a snowman: text a bank name could hold. */
const ODD = String.fromCharCode(0xe9, 0xe8, 0x20, 0x30fb, 0x20, 0x2603);

/** An in-sandbox date. */
const D = (env, iso) => env.fake.D(iso);

/**
 * The household, plus one retired account: ACT-alpha-chk-old (the same four
 * digits as Alpha Checking), still sent by the bridge with data from 26 Oct,
 * and listed on the Retired ids tab with last_data_on 2026-10-26.
 * `opts.oldAt`: the date of the bridge's data for it (null = none).
 * `opts.accounts`: the Accounts tab rows.
 */
function retiredHousehold(env, opts) {
  opts = opts || {};
  const oldAt = opts.oldAt === undefined ? '2026-10-26T12:00:00Z' : opts.oldAt;
  const world = F.seedHousehold(env, {
    accounts: opts.accounts,
    body: (b) => {
      b.accounts.push(
        F.rawAccount(env, OLD, 'CHECKING (1111)', 'Alpha Bank', 0.03, oldAt, [
          F.rawTx(env, 'TRN-1', '2026-11-20T18:00:00Z', -5, 'Coffee'),
          F.rawTx(env, 'TRN-OLD-ONLY', '2026-10-20T18:00:00Z', -7, 'Only the old id sent this'),
        ])
      );
      if (opts.change) opts.change(b);
    },
  });
  env.ctx.recordRetiredIds_(
    [{ oldId: OLD, newId: 'ACT-alpha-chk', name: 'Alpha Checking', lastData: D(env, '2026-10-26T12:00:00Z') }],
    new env.ctx.Date()
  );
  return world;
}

/** Sets one cell of the Retired ids line of `id`. */
function setLine(env, id, column, value) {
  const sheet = env.fake.sheet('Retired ids');
  const col = Array.from(env.CONFIG.RETIRED_IDS_COLUMNS).indexOf(column) + 1;
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    if (sheet._get(r, 1) === id) return sheet._set(r, col, value);
  }
  throw new Error('no line for ' + id);
}

const fetchIds = (fetched) => fetched.norm.accounts.map((a) => a.account_id);
const warned = (fetched, pattern) => fetched.retired.warnings.some((w) => pattern.test(w));

// ================================================================== the seed ===

test('seed: the seven retired accounts are exactly the ones in the merge log of 2 Dec 2026', () => {
  const env = makeEnv();
  const seed = Array.from(env.CONFIG.RETIRED_IDS_SEED);
  assert.strictEqual(seed.length, 7, 'seven accounts were merged');
  // The log said: each old id and the id that replaced it. A fingerprint of
  // those pairs, in log order, so no id is copied into this file. (In this
  // public copy the seed holds invented pairs; the fingerprint is theirs.)
  const text = seed.map((s) => s.old_id + '>' + s.new_id).join('\n') + '\n';
  const fingerprint = crypto.createHash('sha256').update(text).digest('hex').slice(0, 20);
  assert.strictEqual(fingerprint, 'd19522b5cd5aaa7d6037', 'an id in the seed differs from the merge log');
});

test('seed: every line is complete, no id is used twice, no old id is also a new id', () => {
  const env = makeEnv();
  const seed = Array.from(env.CONFIG.RETIRED_IDS_SEED);
  const shape = /^ACT-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const everyId = [];
  seed.forEach((s) => {
    assert.ok(shape.test(s.old_id), 'old id has the SimpleFIN shape: ' + s.old_id);
    assert.ok(shape.test(s.new_id), 'new id has the SimpleFIN shape: ' + s.new_id);
    assert.notStrictEqual(s.old_id, s.new_id, 'a line retires an id into itself');
    assert.ok(String(s.account).trim(), 'the account has a name');
    assert.strictEqual(s.how, 'merge');
    assert.strictEqual(s.retired_on, '2026-12-02', 'merged on 2 Dec 2026');
    const day = env.ctx.parseRetiredDay_(s.last_data_on);
    assert.strictEqual(day.kind, 'ok', 'last_data_on is a real date: ' + s.last_data_on);
    assert.ok(s.last_data_on <= s.retired_on, 'data cannot be newer than the day it was retired');
    everyId.push(s.old_id, s.new_id);
  });
  assert.strictEqual(new Set(everyId).size, 14, 'fourteen different ids');
});

test('seed: the first update writes all seven onto the tab, with their replacement ids', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const rows = F.retiredRows(env);
  const seed = Array.from(env.CONFIG.RETIRED_IDS_SEED);
  same(
    rows.map((r) => [r.old_id, r.new_id, r.last_data_on, r.retired_on, r.how, r.active]),
    seed.map((s) => [s.old_id, s.new_id, s.last_data_on, s.retired_on, s.how, 'yes'])
  );
});

// ============================================================ the tab itself ===

test('tab: made on the first update, protected (warning only), text-formatted dates, header frozen', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  assert.strictEqual(env.fake.sheet('Retired ids'), undefined, 'no tab before the first update');
  env.ctx.runBridgeUpdate_('t');
  const sheet = env.fake.sheet('Retired ids');
  same(sheet.cells[0], Array.from(env.CONFIG.RETIRED_IDS_COLUMNS), 'header row');
  assert.strictEqual(sheet.frozenRows, 1);
  const protections = sheet.getProtections();
  assert.strictEqual(protections.length, 1, 'one protection');
  assert.strictEqual(protections[0].isWarningOnly(), true, 'Sheets asks, and lets you edit');
  assert.strictEqual(protections[0].getDescription(), 'Retired ids - edit on purpose only');
  // last_data_on, retired_on and last_seen are columns 4, 5 and 7: typed dates stay as typed.
  same(sheet.formats, { 4: '@', 5: '@', 7: '@' });
  assert.ok(env.fake.state.props.RETIRED_IDS_BACKUP, 'a backup copy was written');
  assert.ok(env.fake.state.props.RETIRED_IDS_INIT, 'and the fact that the record exists');
});

test('tab: a new tab never takes you away from the tab you were on', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const book = env.ctx.SpreadsheetApp.getActiveSpreadsheet();
  book.setActiveSheet(env.fake.sheet('Dashboard'));
  env.ctx.runBridgeUpdate_('t');
  assert.ok(env.fake.sheet('Retired ids'), 'the tab was made');
  assert.strictEqual(book.getActiveSheet().getName(), 'Dashboard', 'still looking at the Dashboard');
});

test('tab: further updates change nothing on it and never add a second protection', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const tab = tabState(env, ['Retired ids']);
  const backup = JSON.stringify(Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED') === 0).sort().map((k) => env.fake.state.props[k]));
  env.ctx.runBridgeUpdate_('t');
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(tabState(env, ['Retired ids']), tab, 'the tab is the same');
  assert.strictEqual(
    JSON.stringify(Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED') === 0).sort().map((k) => env.fake.state.props[k])),
    backup,
    'the backup is the same'
  );
  assert.strictEqual(env.fake.sheet('Retired ids').getProtections().length, 1);
});

test('tab: columns in another order, or extra columns of your own, are read by their names', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  // Reverse the nine columns and add one of your own on the right.
  const sheet = env.fake.sheet('Retired ids');
  const width = 9;
  const last = sheet.getLastRow();
  for (let r = 1; r <= last; r++) {
    const row = [];
    for (let c = 1; c <= width; c++) row.push(sheet._get(r, c));
    row.reverse();
    row.push(r === 1 ? 'my comment' : 'hello');
    row.forEach((v, i) => sheet._set(r, i + 1, v));
  }
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf(OLD) < 0, 'the retired id is still recognised');
  same(fetched.retired.warnings, [], 'nothing to say');
  assert.strictEqual(fetched.retired.ignored.length, 1);
});

test('tab: text that could be taken for a formula is stored as text', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.ctx.recordRetiredIds_(
    [{ oldId: 'ACT-x', newId: '=IMPORTDATA("http://example.invalid")', name: '=HYPERLINK("http://example.invalid")', lastData: null }],
    new env.ctx.Date()
  );
  const line = F.retiredRows(env).find((r) => r.old_id === 'ACT-x');
  assert.ok(!/^=/.test(line.account) && !/^=/.test(line.new_id), 'neither cell starts with =');
  assert.ok(/HYPERLINK/.test(line.account), 'the text itself is kept');
});

// ============================================================ the rule itself ===

test('rule: old data, not newer than last_data_on - the account is left out, with its transactions', () => {
  const env = makeEnv();
  retiredHousehold(env);
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf(OLD) < 0, 'no account');
  assert.ok(fetched.norm.transactions.every((t) => t.account_id !== OLD), 'no transaction of it');
  assert.ok(fetched.norm.transactions.some((t) => t.account_id === 'ACT-alpha-chk'), 'the live account keeps its own');
  same(fetched.retired.ignored.map((i) => [i.id, i.name, i.newId]), [[OLD, 'Alpha Checking', 'ACT-alpha-chk']]);
  same(fetched.retired.warnings, [], 'nothing needs a look');
  // The other four accounts of the household are untouched by the rule.
  same(fetchIds(fetched), ['ACT-alpha-chk', 'ACT-alpha-sav', 'ACT-beta-card', 'ACT-gamma-card']);
});

[
  // [what, data from, last_data_on typed, ignored?, warning (or null)]
  ['the same day as last_data_on', '2026-10-26T12:00:00Z', '2026-10-26', true, null],
  ['an earlier day than last_data_on', '2026-10-25T23:00:00Z', '2026-10-26', true, null],
  ['late evening of the same LOCAL day (04:00 UTC the next day, Chicago)', '2026-10-27T03:00:00Z', '2026-10-26', true, null],
  ['the next LOCAL day, in the small hours', '2026-10-27T06:00:00Z', '2026-10-26', false, /newer than when it was retired \(2026-10-26\)/],
  ['a week after last_data_on, still old', '2026-11-02T12:00:00Z', '2026-10-26', false, /came back with data from 2026-11-02, newer than when it was retired/],
  ['no last_data_on typed, data old', '2026-08-01T12:00:00Z', '', true, null],
  ['last_data_on typed as 11/9/2026', '2026-08-01T12:00:00Z', '11/9/2026', false, /last_data_on I cannot read \("11\/9\/2026"; write it as yyyy-mm-dd\)/],
  ['last_data_on that is not a real day (2026-02-30)', '2026-08-01T12:00:00Z', '2026-02-30', false, /cannot read/],
  ['last_data_on with words in it', '2026-08-01T12:00:00Z', 'about Oct', false, /cannot read/],
  ['yesterday (current data)', '2026-11-27T12:00:00Z', '2026-10-26', false, /came back with current data \(2026-11-27\).*Is the account live again/],
  ['today (current data)', '2026-11-28T09:00:00Z', '2026-10-26', false, /came back with current data \(2026-11-28\)/],
  ['a date in the future', '2026-11-29T12:00:00Z', '2026-10-26', false, /came back dated in the future \(2026-11-29\)/],
  ['no date at all', null, '2026-10-26', false, /came back with no usable date/],
].forEach(([what, at, lastDataOn, ignored, warning]) => {
  test('rule: data from ' + what + ' -> ' + (ignored ? 'left out, silently' : 'goes through, and says why'), () => {
    const env = makeEnv();
    retiredHousehold(env, { oldAt: at });
    setLine(env, OLD, 'last_data_on', lastDataOn);
    const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
    assert.strictEqual(fetchIds(fetched).indexOf(OLD) < 0, ignored, ignored ? 'was left out' : 'was NOT left out');
    if (warning) {
      assert.ok(warned(fetched, warning), 'warning missing; got: ' + JSON.stringify(Array.from(fetched.retired.warnings)));
      assert.ok(
        fetched.retired.warnings.every((w) => w.indexOf('Alpha Checking (' + OLD + '), replaced by ACT-alpha-chk,') >= 0),
        'every warning names the account, its id and the id that replaced it'
      );
      assert.ok(/NOT ignored/.test(fetched.retired.warnings[0]));
    } else {
      same(fetched.retired.warnings, [], 'no warning');
    }
    assert.strictEqual(fetched.retired.ignored.length, ignored ? 1 : 0);
  });
});

test('rule: a line you switched off (active = no) is not used - and is not a warning', () => {
  const env = makeEnv();
  retiredHousehold(env);
  setLine(env, OLD, 'active', 'no');
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf(OLD) >= 0, 'the account goes through like any other');
  same(fetched.retired.warnings, []);
});

test('rule: an active cell that is neither yes nor no is not guessed at - the line is off, and you are told', () => {
  const env = makeEnv();
  retiredHousehold(env);
  setLine(env, OLD, 'active', 'maybe');
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf(OLD) >= 0, 'not hidden on a guess');
  assert.ok(warned(fetched, /the active cell of ACT-alpha-chk-old says "maybe"\. Type yes or no/), 'says so');
});

test('rule: yes, YES, y, true, TRUE and an empty cell all mean on; a real checkbox too', () => {
  const env = makeEnv();
  retiredHousehold(env);
  [['yes', true], ['YES', true], ['y', true], ['true', true], [true, true], ['', true], ['no', false], ['N', false], [false, false]]
    .forEach(([typed, on]) => {
      same(env.ctx.parseRetiredActive_(typed).on, on, 'active cell ' + JSON.stringify(typed));
    });
});

test('rule: an id that is on the Accounts tab is yours: it is updated, not left out', () => {
  const env = makeEnv();
  const accounts = F.HOUSEHOLD.concat([
    { account_id: OLD, nickname: 'Old checking', type: 'Checking', person: 'Jude', include: true, balance: 0.03,
      institution: 'Alpha Bank', account_name: 'CHECKING (1111)', at: '2026-10-26T12:00:00Z' },
  ]);
  retiredHousehold(env, { accounts });
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf(OLD) >= 0, 'goes through');
  same(fetched.retired.ignored, [], 'nothing left out');
  same(fetched.retired.warnings, [], 'and nothing to warn about: the row is yours');
});

test('rule: an id that is NOT on the list is never left out, even with old data and the same four digits', () => {
  const env = makeEnv();
  retiredHousehold(env, {
    change: (b) => b.accounts.push(F.rawAccount(env, 'ACT-someone-else', 'CHECKING (1111)', 'Alpha Bank', 9, '2026-10-26T12:00:00Z')),
  });
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(fetchIds(fetched).indexOf('ACT-someone-else') >= 0, 'an unknown account is passed on, to be reported as new');
  assert.ok(fetchIds(fetched).indexOf(OLD) < 0, 'while the listed one is left out');
});

test('rule: two lines for one id - the first is used, and you are told', () => {
  const env = makeEnv();
  retiredHousehold(env);
  const sheet = env.fake.sheet('Retired ids');
  const row = sheet.getLastRow() + 1;
  for (let c = 1; c <= 9; c++) sheet._set(row, c, sheet._get(row - 1, c));
  sheet._set(row, 9, 'the copy');
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(warned(fetched, new RegExp('lists ' + OLD + ' twice \\(rows ' + (row - 1) + ' and ' + row + '\\); the first line is used')));
  assert.ok(fetchIds(fetched).indexOf(OLD) < 0, 'still left out');
});

test('rule: a line with something written but no old_id is not used, and you are told which row', () => {
  const env = makeEnv();
  retiredHousehold(env);
  const sheet = env.fake.sheet('Retired ids');
  const row = sheet.getLastRow() + 1;
  sheet._set(row, 2, 'a note I typed');
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(warned(fetched, new RegExp('Retired ids row ' + row + ' has no old_id, so it is not used')));
});

test('rule: last_seen is stamped with today when a retired id is seen, once', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.fetchAndNormalizeSimpleFin_();
  const line = F.retiredRows(env).find((r) => r.old_id === OLD);
  assert.strictEqual(line.last_seen, '2026-11-28');
  const other = F.retiredRows(env).filter((r) => r.old_id !== OLD && r.last_seen);
  same(other, [], 'ids the bridges did not send are not stamped');
});

// ====================================================== a damaged or deleted record ===

test('deleted tab + backup: rebuilt with every line, including the ones you added, and the update says so', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t'); // backup now holds the 7 + yours
  const before = F.retiredRows(env).map((r) => r.old_id);
  assert.strictEqual(before.length, 8);
  delete env.fake.state.sheets['Retired ids'];

  const res = env.ctx.runBridgeUpdate_('t');

  same(F.retiredRows(env).map((r) => r.old_id), before, 'all eight lines are back, in order');
  assert.strictEqual(env.fake.sheet('Retired ids').getProtections().length, 1, 'protected again');
  const text = res.summary;
  assert.ok(/RETIRED IDS - 1 thing needs a look:/.test(text), text);
  assert.ok(/The Retired ids tab was missing\. It was rebuilt from its backup copy \(8 lines\)/.test(text), text);
  const log = F.updateLogRows(env);
  assert.ok(log.some((r) => r.run === 'manual' && r.level === 'warning' && /rebuilt from its backup copy/.test(r.message)), 'also in the Update log');
  assert.ok(env.fake.state.props.RETIRED_IDS_INIT, 'still marked as existing');
  assert.strictEqual(res.report.retired.restored, true);
});

test('deleted tab, no backup, and it did exist before: the update STOPS before it writes or fetches anything', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).forEach((k) => delete env.fake.state.props[k]);
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  const fetches = env.fake.state.fetchLog.length;

  let thrown = null;
  try {
    env.ctx.runBridgeUpdate_('t');
  } catch (e) {
    thrown = e;
  }

  assert.ok(thrown, 'the update stopped');
  assert.ok(/"Retired ids" tab is missing and its backup copy cannot be found, so the update was stopped before it wrote anything/.test(thrown.message), thrown.message);
  assert.ok(/Finance > Setup > Retired ids: create or restore/.test(thrown.message), 'says what to do');
  assert.strictEqual(thrown.retiredIdsStop, true);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before, 'nothing was written');
  assert.strictEqual(env.fake.state.fetchLog.length, fetches, 'the bridges were not even contacted');
  assert.strictEqual(env.fake.sheet('Retired ids'), undefined, 'no empty tab was invented');
  assert.ok(F.updateLogRows(env).some((r) => r.level === 'error' && /tab is missing and its backup copy cannot be found/.test(r.message)), 'the stop is in the Update log');
});

test('a brand new install (no tab, no backup, never existed) makes the tab from the seed', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  assert.strictEqual(env.fake.state.props.RETIRED_IDS_INIT, undefined);
  const res = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.retiredRows(env).length, 7);
  assert.strictEqual(res.report.retired.created, true);
  same(res.report.retired.warnings, [], 'a first run is not a warning');
});

test('lines deleted from the tab are put back from the backup, with a warning naming them', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const rows = F.retiredRows(env);
  const edited = rows[1].old_id;
  setLine(env, edited, 'note', 'my own note');
  const sheet = env.fake.sheet('Retired ids');
  // Delete the line of the retired test id and the first seed line.
  const gone = [rows[0].old_id, OLD];
  for (let r = sheet.getLastRow(); r >= 2; r--) if (gone.indexOf(sheet._get(r, 1)) >= 0) sheet.deleteRow(r);
  assert.strictEqual(F.retiredRows(env).length, 6);

  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();

  assert.strictEqual(F.retiredRows(env).length, 8, 'both are back');
  assert.ok(warned(fetched, /2 lines were deleted from the Retired ids tab and have been put back:/));
  assert.ok(warned(fetched, new RegExp(OLD)), 'names the ids');
  assert.ok(warned(fetched, /type no in its active cell instead of deleting it/), 'says how to switch a line off');
  assert.ok(fetchIds(fetched).indexOf(OLD) < 0, 'and the restored line works at once');
  assert.strictEqual(F.retiredRows(env).find((r) => r.old_id === edited).note, 'my own note', 'what you edited is kept');
});

test('every line deleted, only the header left: all of them come back', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const sheet = env.fake.sheet('Retired ids');
  for (let r = sheet.getLastRow(); r >= 2; r--) sheet.deleteRow(r);
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.strictEqual(F.retiredRows(env).length, 8);
  assert.ok(warned(fetched, /8 lines were deleted/));
});

test('a line you switched off stays off after the tab is rebuilt', () => {
  const env = makeEnv();
  retiredHousehold(env);
  setLine(env, OLD, 'active', 'no');
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.retiredRows(env).find((r) => r.old_id === OLD).active, 'no');
});

test('row 1 damaged (no old_id column): the update STOPS before it writes or fetches anything', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Retired ids')._set(1, 1, 'ids');
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  const fetches = env.fake.state.fetchLog.length;

  let thrown = null;
  try {
    env.ctx.runBridgeUpdate_('t');
  } catch (e) {
    thrown = e;
  }

  assert.ok(thrown && /cannot be read \(there is no old_id column in row 1\), so the update was stopped before it wrote anything/.test(thrown.message), thrown && thrown.message);
  assert.ok(thrown.message.indexOf(Array.from(env.CONFIG.RETIRED_IDS_COLUMNS).join(', ')) >= 0, 'names the headers it needs');
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before);
  assert.strictEqual(env.fake.state.fetchLog.length, fetches);
});

test('a tab cleared completely (header too): the update STOPS and says the tab is empty', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const sheet = env.fake.sheet('Retired ids');
  sheet.cells = [];
  let thrown = null;
  try {
    env.ctx.fetchAndNormalizeSimpleFin_();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown && /cannot be read \(the tab is empty\)/.test(thrown.message), thrown && thrown.message);
});

// ================================================================= the backup ===

test('backup: round-trips every field, including odd characters, and survives any size', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const lines = [];
  for (let i = 0; i < 150; i++) {
    lines.push({ row: 0, old_id: 'ACT-' + String(i).padStart(4, '0') + '-aaaa-bbbb-cccc-dddddddddddd', account: 'Carte ' + i + ' ' + ODD,
      new_id: 'ACT-new-' + i, last_data_on: '2026-10-26', retired_on: '2026-12-02', how: 'merge', last_seen: '', active: i % 5 !== 0, note: 'note "quoted" \\ back\\slash ' + i });
  }
  assert.strictEqual(env.ctx.writeRetiredIdsBackup_(lines, new env.ctx.Date()), true);
  const props = env.fake.state.props;
  const pieces = Number(props.RETIRED_IDS_BACKUP);
  assert.ok(pieces > 1, 'more than one piece');
  for (let i = 0; i < pieces; i++) {
    assert.ok(props['RETIRED_IDS_BACKUP_' + i].length <= 8000 && /^[\x20-\x7e]*$/.test(props['RETIRED_IDS_BACKUP_' + i]), 'piece ' + i + ' is small, plain ASCII');
  }
  const back = env.ctx.readRetiredIdsBackup_();
  assert.strictEqual(back.lines.length, 150);
  same(back.lines[149].account, 'Carte 149 ' + ODD);
  same(back.lines[149].note, 'note "quoted" \\ back\\slash 149');
  same(back.lines.map((l) => l.active), lines.map((l) => l.active), 'active flags');

  // A shorter list leaves no stale pieces behind.
  env.ctx.writeRetiredIdsBackup_(lines.slice(0, 3), new env.ctx.Date());
  same(Object.keys(props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).sort(), ['RETIRED_IDS_BACKUP', 'RETIRED_IDS_BACKUP_0']);
});

test('backup: a damaged one counts as missing, and is written again from the tab', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.state.props.RETIRED_IDS_BACKUP_0 = '{"at": broken';
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null);
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(warned(fetched, /backup copy of the Retired ids was missing\. It has been written again from the tab/));
  assert.strictEqual(env.ctx.readRetiredIdsBackup_().lines.length, 8, 'a good backup again');
});

test('backup: a missing piece, or a line of the wrong size, makes the whole backup unusable (never half of it)', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const props = env.fake.state.props;
  props.RETIRED_IDS_BACKUP = '3'; // claims three pieces, only one exists
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null);
  props.RETIRED_IDS_BACKUP = '1';
  props.RETIRED_IDS_BACKUP_0 = JSON.stringify({ at: 'x', lines: [['only', 'two']] });
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null);
  props.RETIRED_IDS_BACKUP_0 = JSON.stringify({ at: 'x', lines: [['', 'a', 'b', '', '', '', '', 'yes', '']] });
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null, 'a line without an old_id');
});

test('backup: it follows every change you make on the tab, so a later deletion can be undone', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  setLine(env, OLD, 'note', 'checked 3 Dec');
  env.ctx.fetchAndNormalizeSimpleFin_();
  const kept = env.ctx.readRetiredIdsBackup_().lines.find((l) => l.old_id === OLD);
  assert.strictEqual(kept.note, 'checked 3 Dec');
});

// ================================================================= protection ===

test('protection: put back to warning-only if it was changed, and never duplicated', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const protection = env.fake.sheet('Retired ids').getProtections()[0];
  protection.setWarningOnly(false);
  env.ctx.runBridgeUpdate_('t');
  const now = env.fake.sheet('Retired ids').getProtections();
  assert.strictEqual(now.length, 1);
  assert.strictEqual(now[0].isWarningOnly(), true);
});

test('protection: if Sheets refuses to protect the tab, the update still works', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const Proto = Object.getPrototypeOf(env.fake.addSheet('__p__', [['x']]));
  delete env.fake.state.sheets.__p__;
  Proto.protect = function () {
    throw new Error('You do not have permission to protect this sheet');
  };
  const res = env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(F.retiredRows(env).length, 7, 'the tab was made and filled');
  assert.ok(res.summary.length > 0);
  assert.ok(env.fake.state.logs.some((l) => /Could not protect the tab "Retired ids"/.test(l)), 'and it was logged');
});

// ====================================================== Finance > Setup > restore ===

test('restore menu: a missing tab is rebuilt from the backup', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  env.ctx.menuRestoreRetiredIds();
  const alert = env.fake.state.alerts[env.fake.state.alerts.length - 1];
  assert.strictEqual(alert.title, 'Retired ids');
  assert.ok(/The Retired ids tab was missing\. It was rebuilt from its backup copy\./.test(alert.message), alert.message);
  assert.ok(/It lists 8 ids, 8 in use\./.test(alert.message), alert.message);
  assert.strictEqual(F.retiredRows(env).length, 8);
});

test('restore menu: a missing tab with no backup is rebuilt from the built-in list of seven', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).forEach((k) => delete env.fake.state.props[k]);
  env.ctx.menuRestoreRetiredIds();
  assert.strictEqual(F.retiredRows(env).length, 7);
  assert.ok(/built-in list of the seven accounts of 2 Dec 2026/.test(env.fake.state.alerts.pop().message));
  // ...and the next update is allowed to go on.
  env.ctx.runBridgeUpdate_('t');
});

test('restore menu: a damaged tab is kept under another name and a new one is built', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Retired ids')._set(1, 1, 'junk');
  env.ctx.menuRestoreRetiredIds();
  const names = Object.keys(env.fake.state.sheets);
  assert.ok(names.some((n) => /^Retired ids \(damaged \d{4}-\d{2}-\d{2} \d{4}\)$/.test(n)), 'the old one was kept: ' + names);
  assert.strictEqual(F.retiredRows(env).length, 8, 'the new one has every line');
  const msg = env.fake.state.alerts.pop().message;
  assert.ok(/could not be read \(there is no old_id column in row 1\)\. It was kept as "Retired ids \(damaged/.test(msg), msg);
});

test('restore menu: a healthy tab is left alone, and missing lines are put back', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const tab = tabState(env, ['Retired ids']);
  env.ctx.menuRestoreRetiredIds();
  assert.ok(/nothing needed repair/.test(env.fake.state.alerts.pop().message));
  assert.strictEqual(tabState(env, ['Retired ids']), tab);

  const sheet = env.fake.sheet('Retired ids');
  sheet.deleteRow(3);
  env.ctx.menuRestoreRetiredIds();
  assert.ok(/1 missing line was put back/.test(env.fake.state.alerts.pop().message));
  assert.strictEqual(F.retiredRows(env).length, 8);
});

test('restore menu: it can never hide a failure - an error is shown, not thrown', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.getMainSpreadsheet_ = () => {
    throw new Error('Service Spreadsheet timed out');
  };
  env.ctx.menuRestoreRetiredIds();
  const a = env.fake.state.alerts.pop();
  assert.strictEqual(a.title, 'Retired ids - not done');
  assert.ok(/timed out/.test(a.message));
});

test('after every one of these repairs the spreadsheet is still structurally sound', () => {
  const env = makeEnv();
  retiredHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Retired ids').deleteRow(2);
  env.ctx.runBridgeUpdate_('t');
  same(structuralProblems(env), []);
});
