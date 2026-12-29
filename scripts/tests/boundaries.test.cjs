'use strict';
/**
 * Boundaries: the edges of the rules - an EMPTY tab, a list with exactly ONE
 * entry, the first and the last number of a menu, a tab with exactly one free
 * row, the sixteenth and the seventeenth chart colour.
 *
 * WHY THIS FILE EXISTS
 *   The "random bugs" check (node scripts/mutation.cjs --sample 100 --seed 11)
 *   flips one comparison at a time in the real code - "<=" becomes "<", ">="
 *   becomes ">" - and asks whether any test notices. The first time it ran,
 *   25 of 100 flips went unnoticed. Most were harmless, but these were real:
 *   the code was right, yet nothing proved it right at the very edge, which is
 *   where code written by hand and by machine usually breaks.
 *
 * Each test below pins ONE edge. The matching planted bugs are in
 * scripts/mutations.cjs (ids starting "bound-").
 */

const assert = require('assert');
const { suite, makeEnv, same, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('boundaries');

const lastAlert = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];

/** Removes every row under the header, so the tab is "empty" the way a new sheet is. */
function emptyUnderHeader(env, tab) {
  const sheet = env.fake.sheet(tab);
  if (sheet.getLastRow() > 1) sheet.deleteRows(2, sheet.getLastRow() - 1);
  assert.strictEqual(sheet.getLastRow(), 1, 'setup: ' + tab + ' has only its header row');
  return sheet;
}

// ====================================================== an empty tab ===

test('empty tabs: with only a header on the Transaction and Balance tabs the archive has nothing to do - no error, no archive spreadsheet', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  emptyUnderHeader(env, 'Transaction');
  emptyUnderHeader(env, 'Balance');
  same(env.ctx.archiveOldTransactions_(), { archived: 0, duplicates: 0, undated: 0, years: [] });
  same(env.ctx.archiveOldBalanceSnapshots_(), { archived: 0, duplicates: 0, undated: 0, years: [] });
  assert.strictEqual(env.fake.otherBooks().length, 0, 'no archive spreadsheet was made for nothing');
});

test('empty tabs: refreshing the nicknames on a Transaction tab with only a header does nothing and does not fail', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  emptyUnderHeader(env, 'Transaction');
  same(env.ctx.refreshTransactionNicknames_(), { updated: 0, unmatched: 0 });
});

test('empty tabs: ONE transaction row is enough - the nickname refresh reaches it (the edge between "empty" and "one row")', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = emptyUnderHeader(env, 'Transaction');
  const row = F.txRow(env, '2026-11-01T17:00:00Z', 'an older label', -9, 'Old purchase', 'ACT-alpha-chk', 'TRN-one');
  row.forEach((v, c) => sheet._set(2, c + 1, v));
  same(env.ctx.refreshTransactionNicknames_(), { updated: 1, unmatched: 0 });
  assert.strictEqual(F.transactionsById(env)['TRN-one'].nickname, 'Alpha Checking');
});

// ============================================== a list with ONE entry ===

test('dropdown lists: a list with exactly ONE entry on a short Config tab is read (the edge between "no list" and "a list")', () => {
  const env = makeEnv();
  env.fake.addSheet('Config', [['Types'], ['Checking']]);
  same(env.ctx.getDropdownList_('Types'), ['Checking']);
  same(env.ctx.getDropdownList_('Persons'), [], 'a list that is not there is empty, not an error');
  const bare = makeEnv();
  bare.fake.addSheet('Config', [['Types']]);
  same(bare.ctx.getDropdownList_('Types'), [], 'a header and nothing under it');
});

// ===================================== the menu "Remove institution bridge" ===

test('menu remove: the FIRST and the LAST number of the list work; 0, one past the end and a minus sign are refused before any question is asked', () => {
  const env = makeEnv();
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], () => ({ code: 200, body: { accounts: [] } }));
  ['0', '3', '-1'].forEach((typed) => {
    env.fake.answerPrompts(typed);
    env.fake.answerQuestions('YES'); // would remove it if the number were accepted
    const alertsBefore = env.fake.state.alerts.length;
    env.ctx.removeInstitutionBridge();
    assert.strictEqual(env.ctx.listBridges_().length, 2, '"' + typed + '" removed something');
    assert.ok(/not one of the listed numbers\. Nothing was removed\./.test(lastAlert(env).message), '"' + typed + '": ' + lastAlert(env).message);
    assert.strictEqual(env.fake.state.alerts.length, alertsBefore + 1, 'one message and no question');
  });

  env.fake.answerPrompts(' 1 '); // spaces around the number are fine
  env.fake.answerQuestions('YES');
  env.ctx.removeInstitutionBridge();
  same(env.ctx.listBridges_().map((b) => b.id), ['b2'], 'number 1 removed the first bridge and only that one');
  assert.strictEqual(env.fake.state.props.SIMPLEFIN_URL_b1, undefined, 'its credential is gone');
  assert.ok(env.fake.state.props.SIMPLEFIN_URL_b2, 'the other credential is still there');

  env.fake.answerPrompts('1'); // the list is renumbered: the last one is now number 1
  env.ctx.removeInstitutionBridge();
  same(env.ctx.listBridges_().map((b) => b.id), [], 'and the last remaining one can be removed too');
});

// ======================================== the Retired ids tab: its last row ===

test('retired ids: a line fits when the tab has EXACTLY one free row left, and one row is added when it has none', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const add = (n) =>
    env.ctx.recordRetiredIds_(
      [{ oldId: 'ACT-edge-old-' + n, newId: 'ACT-edge-new-' + n, name: 'Edge account ' + n, lastData: env.fake.D('2026-10-26T12:00:00Z') }],
      new env.ctx.Date()
    );
  add(1); // makes the tab, if it was not there
  const sheet = env.fake.sheet('Retired ids');
  const spare = sheet.getMaxRows() - sheet.getLastRow();
  if (spare > 1) sheet.deleteRows(sheet.getLastRow() + 2, spare - 1);
  if (spare < 1) sheet.insertRowsAfter(sheet.getMaxRows(), 1 - spare);
  assert.strictEqual(sheet.getMaxRows() - sheet.getLastRow(), 1, 'setup: exactly one free row');
  const rowsBefore = sheet.getMaxRows();

  add(2); // exactly fits
  assert.strictEqual(sheet.getMaxRows(), rowsBefore, 'no row was added: the line fitted');
  assert.strictEqual(sheet.getLastRow(), rowsBefore, 'and the tab is now exactly full');

  add(3); // no free row: one is added
  assert.strictEqual(sheet.getMaxRows(), rowsBefore + 1, 'one row was added');
  const ids = F.retiredRows(env).map((r) => r.old_id);
  ['ACT-edge-old-1', 'ACT-edge-old-2', 'ACT-edge-old-3'].forEach((id) => assert.ok(ids.indexOf(id) >= 0, id + ' is on the tab'));
  same(structuralProblems(env), []);
});

// ============================================== the Plots tab and a merge ===

function plotsTab(env, maxCols) {
  return env.fake.addSheet('Plots', [], { maxCols: maxCols || 42 });
}

test('merge and the Plots list: no Plots tab, a tab that was never widened, or a list that is not "accounts" - the list is left alone and nothing fails', () => {
  const renames = { 'ACT-old': 'ACT-new' };

  const none = makeEnv();
  F.seedHousehold(none);
  assert.strictEqual(none.ctx.refreshPlotsAccountSelector_(renames), false, 'no Plots tab');

  const narrow = makeEnv();
  F.seedHousehold(narrow);
  plotsTab(narrow, 41);
  assert.strictEqual(narrow.ctx.refreshPlotsAccountSelector_(renames), false, 'a Plots tab without room for the hidden state');

  const other = makeEnv();
  F.seedHousehold(other);
  const sheet = plotsTab(other);
  sheet._set(1, 1, 'Checking');
  sheet._set(1, 2, true);
  sheet._set(1, 4, 'Checking');
  sheet._set(1, other.CONFIG.PLOTS.PRESERVE.COL, 'type'); // the list shows types, not accounts
  const before = JSON.stringify(sheet.cells);
  assert.strictEqual(other.ctx.refreshPlotsAccountSelector_(renames), false, 'the list shows types');
  assert.strictEqual(JSON.stringify(sheet.cells), before, 'and the tab was not touched');
});

// ======================================================= the chart colours ===

test('plots colours: a new account gets the NEXT colour of the palette - never one already in use - and keeps it on every replot', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const P = env.CONFIG.PLOTS.PALETTE;
  env.ctx.updatePlotsColorMap_(sheet, ['b', 'a']);
  same(env.ctx.readPlotsColorMap_(sheet), { b: P[0], a: P[1] }, 'in the order they were asked for');
  env.ctx.updatePlotsColorMap_(sheet, ['a', 'c', 'b']);
  same(env.ctx.readPlotsColorMap_(sheet), { b: P[0], a: P[1], c: P[2] }, 'a and b keep theirs; c gets the next one');
  env.ctx.updatePlotsColorMap_(sheet, ['c']);
  same(env.ctx.readPlotsColorMap_(sheet), { b: P[0], a: P[1], c: P[2] }, 'an account that is not plotted keeps its colour for next time');
});

test('plots colours: when ONE account has the first colour, the second account gets the second - not the same one', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const P = env.CONFIG.PLOTS.PALETTE;
  env.ctx.updatePlotsColorMap_(sheet, ['a']);
  same(env.ctx.readPlotsColorMap_(sheet), { a: P[0] });
  env.ctx.updatePlotsColorMap_(sheet, ['a', 'b']);
  same(env.ctx.readPlotsColorMap_(sheet), { a: P[0], b: P[1] }, 'two lines on one chart are never the same colour');
});

test('plots colours: the colour after the highest one in use is next, even when the first colours are free; one that is not in the palette does not count', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const P = env.CONFIG.PLOTS.PALETTE;
  const C = env.CONFIG.PLOTS.COLOR_MAP;
  [['x', P[3]], ['custom', '#123456']].forEach((p, i) => {
    sheet._set(C.DATA_START_ROW + i, C.START_COL, p[0]);
    sheet._set(C.DATA_START_ROW + i, C.START_COL + 1, p[1]);
  });
  env.ctx.updatePlotsColorMap_(sheet, ['y']);
  const map = env.ctx.readPlotsColorMap_(sheet);
  assert.strictEqual(map.y, P[4], 'after the highest palette colour in use');
  assert.strictEqual(map.custom, '#123456', 'a colour you typed yourself is kept as it is');
  assert.strictEqual(map.x, P[3]);
});

test('plots colours: when every colour of the palette is taken the next account starts again from the first', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const P = env.CONFIG.PLOTS.PALETTE;
  const ids = P.map((c, i) => 'acct-' + String(i).padStart(2, '0'));
  env.ctx.updatePlotsColorMap_(sheet, ids);
  const full = env.ctx.readPlotsColorMap_(sheet);
  ids.forEach((id, i) => assert.strictEqual(full[id], P[i], id));
  env.ctx.updatePlotsColorMap_(sheet, ids.concat(['one-more']));
  assert.strictEqual(env.ctx.readPlotsColorMap_(sheet)['one-more'], P[0], 'the palette starts again');
});

test('plots colours: writing a shorter list clears the rows that are no longer used; blank lines are not read as colours', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const C = env.CONFIG.PLOTS.COLOR_MAP;
  env.ctx.writePlotsColorMap_(sheet, { c: '#333333', a: '#111111', b: '#222222' });
  assert.strictEqual(sheet._get(C.DATA_START_ROW, C.START_COL), 'a', 'written in id order');
  env.ctx.writePlotsColorMap_(sheet, { z: '#999999' });
  same(env.ctx.readPlotsColorMap_(sheet), { z: '#999999' });
  assert.strictEqual(sheet._get(C.DATA_START_ROW + 1, C.START_COL), '', 'the old second row is cleared');
  assert.strictEqual(sheet._get(C.DATA_START_ROW + 2, C.START_COL + 1), '', 'and the third');
  sheet._set(C.DATA_START_ROW + 1, C.START_COL, 'half');
  same(env.ctx.readPlotsColorMap_(sheet), { z: '#999999' }, 'an id with no colour is ignored');
});

// ================================================ the table under a chart ===

test('plots table: months down, accounts across; a gap stays EMPTY, a balance of exactly 0 stays 0', () => {
  const env = makeEnv();
  const sheet = plotsTab(env);
  const col = env.CONFIG.PLOTS.HELPER.START_COL;
  const monthly = {
    labels: ['Oct', 'Nov', 'Dec'],
    series: [
      { account_id: 'a', label: 'A', values: [5, undefined, -3] },
      { account_id: 'b', label: 'B', values: [0, '', 7] },
    ],
  };
  env.ctx.writePlotsHelperTable_(sheet, monthly);
  const row = (r) => [sheet._get(r, col), sheet._get(r, col + 1), sheet._get(r, col + 2)];
  same(row(1), ['Month', 'A', 'B']);
  same(row(2), ['Oct', 5, 0]);
  same(row(3), ['Nov', '', ''], 'a month with no reading is a gap, not a zero');
  same(row(4), ['Dec', -3, 7]);
});

test('plots table: 34 series fit; one more would reach the saved settings, so it stops with a clear message and writes nothing', () => {
  const series = (n) => Array.from({ length: n }, (_, i) => ({ account_id: 's' + i, label: 'S' + i, values: [1] }));
  const col = (env) => env.CONFIG.PLOTS.HELPER.START_COL;

  const fits = makeEnv();
  const sheet = plotsTab(fits);
  const keep = fits.CONFIG.PLOTS.PRESERVE.COL;
  sheet._set(1, keep, 'accounts'); // the saved dimension, the cell the table must never reach
  fits.ctx.writePlotsHelperTable_(sheet, { labels: ['Oct'], series: series(34) });
  assert.strictEqual(sheet._get(1, col(fits) + 34), 'S33', 'the last of 34 series is in the header');
  assert.strictEqual(sheet._get(1, keep), 'accounts', 'the saved settings are untouched');

  const tooMany = makeEnv();
  const sheet2 = plotsTab(tooMany);
  assert.throws(
    () => tooMany.ctx.writePlotsHelperTable_(sheet2, { labels: ['Oct'], series: series(35) }),
    /Too many series selected \(35\).*Maximum is 34/
  );
  assert.strictEqual(sheet2._get(1, col(tooMany)), '', 'nothing was written');
});
