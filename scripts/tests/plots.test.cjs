'use strict';
/**
 * Plots: the DATA behind the balance charts.
 *
 * The charts themselves (colours, axes, the embedded chart object) are Google's
 * drawing and are checked by eye - see TESTING.md. What decides whether a chart
 * tells the truth is the data under it, and that is plain logic:
 *
 *   - which balance reading stands for a month (the 28 / 27 / 29 rule: the 28th
 *     if there is one, else the 27th, else the 29th, else NOTHING - a gap, never
 *     a guess from another day)
 *   - which months a chart shows, in the spreadsheet's time zone
 *   - which accounts a ticked list of types / people / categories stands for
 *   - whether a stacked chart would mix positive and negative amounts
 */

const assert = require('assert');
const { suite, makeEnv, same } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('plots');

const ID = 'ACT-alpha-chk';
const NAME = 'CHECKING (1111)';

// ================================================ the 28 / 27 / 29 rule ===

test('month rule: the 28th wins; without it the 27th; without that the 29th; any other day alone is NO reading', () => {
  const env = makeEnv();
  const pick = env.ctx.pickPlotsBalanceForMonth_;
  same(env.CONFIG.SETTINGS.BALANCE_SNAPSHOT_DAYS, [28, 27, 29], 'the closed decision of 28 Nov');
  const month = (days) => ({ '2026-10': days });

  assert.strictEqual(pick(month({ 27: 800, 28: 1000, 29: 700 }), '2026-10'), 1000);
  assert.strictEqual(pick(month({ 27: 800, 29: 700 }), '2026-10'), 800);
  assert.strictEqual(pick(month({ 29: 700 }), '2026-10'), 700);
  assert.strictEqual(pick(month({ 1: 5, 15: 6, 26: 7, 30: 8, 31: 9 }), '2026-10'), undefined, 'other days are never used');
  assert.strictEqual(pick(month({ 28: 0 }), '2026-10'), 0, 'a balance of exactly 0 is a reading, not a gap');
  assert.strictEqual(pick(month({ 28: -250.5 }), '2026-10'), -250.5, 'and so is a negative one');
  assert.strictEqual(pick({}, '2026-10'), undefined, 'no month at all');
  assert.strictEqual(pick(month({ 28: 1 }), '2026-09'), undefined, 'another month');
});

// ====================================================== which months ===

test('months: the last N calendar months, oldest first, keyed yyyy-mm - across a new year', () => {
  const env = makeEnv();
  env.fake.setNow('2027-02-10T18:00:00Z');
  same(env.ctx.plotsLastCalendarMonths_(4).map((m) => m.key), ['2026-11', '2026-12', '2027-01', '2027-02']);
  same(env.ctx.plotsLastCalendarMonths_(1).map((m) => m.key), ['2027-02']);
  assert.strictEqual(env.ctx.plotsLastCalendarMonths_(env.CONFIG.PLOTS.MONTHS_COUNT).length, env.CONFIG.PLOTS.MONTHS_COUNT);
});

test('months: "now" is the spreadsheet\'s time zone - at 23:30 on 30 Nov in Chicago it is still November, at 00:30 on 1 Dec it is December', () => {
  const env = makeEnv();
  env.fake.setNow('2026-12-01T05:30:00Z'); // 23:30 on 30 Nov, Chicago
  assert.strictEqual(env.ctx.plotsLastCalendarMonths_(1)[0].key, '2026-11');
  env.fake.setNow('2026-12-01T06:30:00Z'); // 00:30 on 1 Dec, Chicago
  assert.strictEqual(env.ctx.plotsLastCalendarMonths_(1)[0].key, '2026-12');
});

test('months: labels - three letters on the axis, month and year in the gap notes', () => {
  const env = makeEnv();
  const d = env.fake.D('2026-03-15T12:00:00Z');
  assert.strictEqual(env.ctx.plotsMonthLabel_(d, 'America/Chicago'), 'March 2026');
});

// ========================================== reading the Balance tab ===

test('balance index: readings are filed by account, month and day in the SPREADSHEET time zone; unusable rows are skipped', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraBalance: [
      F.balRow(env, '2026-11-01T03:00:00Z', ID, NAME, 321), // 22:00 on 31 Oct in Chicago: still October
      F.balRow(env, '2026-10-28T14:00:00Z', ID, NAME, 111),
      F.balRow(env, '2026-10-28T20:00:00Z', ID, NAME, 222), // the same day again: the later row wins
      F.balRow(env, '2026-10-27T14:00:00Z', '  ' + ID + '  ', NAME, 50), // id with spaces
      F.balRow(env, '2026-10-26T14:00:00Z', '', NAME, 99), // no id
      F.balRow(env, '2026-10-25T14:00:00Z', ID, NAME, ''), // no balance
      F.balRow(env, '2026-10-24T14:00:00Z', ID, NAME, 'n/a'), // not a number
    ],
  });
  const bal = env.fake.sheet('Balance');
  const last = bal.getLastRow() + 1;
  bal._set(last, 1, 'not a date');
  bal._set(last, 2, ID);
  bal._set(last, 4, 77);

  const index = env.ctx.readPlotsBalanceIndex_(env.ctx.getSheet_('Balance'));
  const a = index[ID];
  assert.ok(a, 'the account is indexed');
  assert.strictEqual(a['2026-10'][31], 321, 'the evening of 31 Oct, even though UTC says 1 Nov');
  assert.strictEqual(a['2026-10'][28], 222, 'two readings the same day: the later row stands');
  assert.strictEqual(a['2026-10'][27], 50, 'an id with spaces is still the same account');
  assert.strictEqual(a['2026-10'][26], undefined, 'no id: skipped');
  assert.strictEqual(a['2026-10'][25], undefined, 'no balance: skipped');
  assert.strictEqual(a['2026-10'][24], undefined, 'a balance that is not a number: skipped');
  assert.strictEqual(Object.keys(index).indexOf(''), -1);
  same(Object.keys(a).filter((k) => /^not/.test(k)), []);
});

test('balance index: an empty Balance tab gives an empty index (no error)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = env.ctx.getSheet_('Balance');
  const emptied = env.fake.sheet('Balance');
  emptied.cells = emptied.cells.slice(0, 1);
  same(env.ctx.readPlotsBalanceIndex_(sheet), {});
});

// ======================================================= the chart data ===

test('chart data: one value per month by the 28/27/29 rule, a gap for every other month, and the gaps are named', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraBalance: [
      F.balRow(env, '2026-11-28T14:00:00Z', ID, NAME, 1000),
      F.balRow(env, '2026-11-27T14:00:00Z', ID, NAME, 900), // the 28th wins
      F.balRow(env, '2026-10-27T14:00:00Z', ID, NAME, 800),
      F.balRow(env, '2026-10-29T14:00:00Z', ID, NAME, 700), // the 27th wins over the 29th
      F.balRow(env, '2026-09-29T14:00:00Z', ID, NAME, 600), // the 29th alone
      F.balRow(env, '2026-08-15T14:00:00Z', ID, NAME, 500), // mid-month: not used
    ],
  });
  const data = env.ctx.buildPlotsMonthlyData_([{ account_id: ID, nickname: 'Alpha Checking' }]);
  same(data.labels, ['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov']);
  same(data.keys[0], '2025-12');
  same(data.keys[11], '2026-11');
  assert.strictEqual(data.series.length, 1);
  assert.strictEqual(data.series[0].label, 'Alpha Checking');
  same(data.series[0].values, ['', '', '', '', '', '', '', '', '', 600, 800, 1000]);
  assert.strictEqual(data.gaps.length, 9);
  same(data.gaps[0], { monthLabel: 'December 2025', accountLabel: 'Alpha Checking' });
  same(data.gaps[8], { monthLabel: 'August 2026', accountLabel: 'Alpha Checking' });
});

test('chart data: an account with no history at all is a full row of gaps, labelled like the Dashboard (nickname, or >>name)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const data = env.ctx.buildPlotsMonthlyData_([{ account_id: 'ACT-nobody', account_name: 'NEW (9999)' }]);
  assert.strictEqual(data.series[0].label, ' >>NEW (9999)');
  assert.strictEqual(data.series[0].values.filter((v) => v !== '').length, 0);
  assert.strictEqual(data.gaps.length, env.CONFIG.PLOTS.MONTHS_COUNT);
  assert.strictEqual(data.gaps[0].accountLabel, ' >>NEW (9999)');
});

// ============================================== which accounts a tick means ===

const ACCOUNTS = [
  { account_id: 'a1', nickname: 'Alpha Checking', type: 'Checking', person: 'Jude', category: 'Bills', balance: 100 },
  { account_id: 'a2', nickname: 'Beta Card', type: 'Credit', person: 'Lorena', category: 'Bills', balance: -40 },
  { account_id: 'a3', nickname: 'Gamma Card', type: 'Credit', person: 'Jude', category: '', balance: '' },
  { account_id: 'a4', nickname: 'Delta Savings', type: ' Savings ', person: 'Jude', category: 'Goals', balance: 'n/a' },
];

test('ticked values: type, person and category each pick the accounts that carry the value (spaces around a stored value are ignored)', () => {
  const env = makeEnv();
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'type', ['Credit']), ['a2', 'a3']);
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'type', ['Savings']), ['a4'], 'the account\'s type has spaces around it');
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'person', ['Jude', 'Lorena']), ['a1', 'a2', 'a3', 'a4']);
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'category', ['Bills']), ['a1', 'a2']);
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'category', null), []);
});

test('dropdown lists (types, persons, categories) end at the first blank cell, so a blank value is never offered as a tick', () => {
  const env = makeEnv();
  env.fake.addSheet('Config', [
    ['Types', 'Persons', 'Categories'],
    ['Checking', ' Jude ', 'Bills'],
    [' Savings ', 'Lorena', ''],
    ['', 'Guest', 'Goals'], // each list ends at its first blank: this row belongs to Persons only
    ['Credit', '', ''],
  ]);
  same(env.ctx.getDropdownList_('Types'), ['Checking', 'Savings'], 'trimmed, and it stops at the blank');
  same(env.ctx.getDropdownList_('Persons'), ['Jude', 'Lorena', 'Guest']);
  same(env.ctx.getDropdownList_('Categories'), ['Bills']);
  assert.throws(() => env.ctx.getDropdownList_('Nonsense'), /Unknown dropdown list: Nonsense/);
});

test('known gap: a BLANK tick would match every account whose type, person or category is blank - it cannot happen today because the lists stop at the first blank', () => {
  // Listed in TESTING.md under "known gaps". If the filter ever ignores blank
  // ticks, change this test on purpose.
  const env = makeEnv();
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'category', ['']), ['a3']);
  same(env.ctx.filterAccountsByCheckedValues_(ACCOUNTS, 'person', ['']), []);
});

test('ticked values: for accounts the ticks ARE the ids - but only ids that still exist', () => {
  const env = makeEnv();
  const d = env.CONFIG.PLOTS.DIMENSION;
  same(env.ctx.resolvePlotsAccountIds_(ACCOUNTS, d.ACCOUNTS, ['a2', 'gone', 'a1']), ['a2', 'a1']);
  same(env.ctx.resolvePlotsAccountIds_(ACCOUNTS, d.TYPE, ['Credit']), ['a2', 'a3']);
  same(env.ctx.resolvePlotsAccountIds_(ACCOUNTS, d.PERSON, ['Lorena']), ['a2']);
  same(env.ctx.resolvePlotsAccountIds_(ACCOUNTS, d.CATEGORY, ['Goals']), ['a4']);
});

test('ticked values: the remembered ticks of each list are kept apart', () => {
  const env = makeEnv();
  const d = env.CONFIG.PLOTS.DIMENSION;
  const state = {};
  env.ctx.setPlotsCheckedForDimension_(state, d.ACCOUNTS, ['a1']);
  env.ctx.setPlotsCheckedForDimension_(state, d.TYPE, ['Credit']);
  env.ctx.setPlotsCheckedForDimension_(state, d.PERSON, ['Jude']);
  env.ctx.setPlotsCheckedForDimension_(state, d.CATEGORY, ['Bills']);
  same(state, { accountsChecked: ['a1'], typesChecked: ['Credit'], personsChecked: ['Jude'], categoriesChecked: ['Bills'] });
  same(env.ctx.getPlotsCheckedForDimension_(state, d.ACCOUNTS), ['a1']);
  same(env.ctx.getPlotsCheckedForDimension_(state, d.TYPE), ['Credit']);
  same(env.ctx.getPlotsCheckedForDimension_(state, d.PERSON), ['Jude']);
  same(env.ctx.getPlotsCheckedForDimension_(state, d.CATEGORY), ['Bills']);
  same(env.ctx.getPlotsCheckedForDimension_({}, d.TYPE), [], 'nothing remembered yet');
  same(env.ctx.getPlotsCheckedForDimension_(state, 'nonsense'), []);
  const before = JSON.stringify(state);
  env.ctx.setPlotsCheckedForDimension_(state, 'nonsense', ['x']);
  assert.strictEqual(JSON.stringify(state), before, 'an unknown list changes nothing');
});

test('selector: totals add up the balances of an account group; blanks and non-numbers are left out; no number at all is blank', () => {
  const env = makeEnv();
  assert.strictEqual(env.ctx.sumPlotsBalances_(ACCOUNTS, 'person', 'Jude'), 100, 'a blank balance and "n/a" add nothing');
  assert.strictEqual(env.ctx.sumPlotsBalances_(ACCOUNTS, 'type', 'Credit'), -40);
  assert.strictEqual(env.ctx.sumPlotsBalances_(ACCOUNTS, 'category', 'Goals'), '', 'no usable number: blank, not 0');
  assert.strictEqual(env.ctx.sumPlotsBalances_(ACCOUNTS, 'person', 'Nobody'), '');
  assert.strictEqual(env.ctx.sumPlotsBalances_([{ type: 'Credit', balance: 10.25 }, { type: 'Credit', balance: -10.25 }], 'type', 'Credit'), 0, 'a total of exactly 0 is a number');
});

test('selector: the account list shows each account by its Dashboard name with its id and balance; an unknown list is refused', () => {
  const env = makeEnv();
  const items = env.ctx.getPlotsSelectorItems_(env.CONFIG.PLOTS.DIMENSION.ACCOUNTS, ACCOUNTS);
  same(items.map((i) => [i.label, i.value, i.balance]), [
    ['Alpha Checking', 'a1', 100], ['Beta Card', 'a2', -40], ['Gamma Card', 'a3', ''], ['Delta Savings', 'a4', 'n/a'],
  ]);
  assert.throws(() => env.ctx.getPlotsSelectorItems_('nonsense', ACCOUNTS), /Unknown plot dimension: nonsense/);
});

test('selector: the comma-separated ticks you may have typed are split, trimmed, and empty pieces dropped', () => {
  const env = makeEnv();
  same(env.ctx.parsePlotsCsvList_(' Jude ,Lorena,, ,Bills '), ['Jude', 'Lorena', 'Bills']);
  same(env.ctx.parsePlotsCsvList_(''), []);
  same(env.ctx.parsePlotsCsvList_(null), []);
  same(env.ctx.parsePlotsCsvList_(undefined), []);
  same(env.ctx.parsePlotsCsvList_('one'), ['one']);
});

// ============================================= stacked charts and signs ===

test('stacked chart: only data with BOTH positive and negative amounts is "mixed" (blanks, zeros and text do not count)', () => {
  const env = makeEnv();
  const s = (values) => [{ values: values }];
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s([10, -5])), true);
  assert.strictEqual(env.ctx.plotsDataMixedSign_([{ values: [10] }, { values: [-5] }]), true, 'across two series');
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s(['5', '-3'])), true, 'amounts typed as text still count');
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s([10, 20, 0, ''])), false);
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s([-10, -20, 0, null])), false);
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s([0, 0])), false);
  assert.strictEqual(env.ctx.plotsDataMixedSign_(s(['n/a', undefined, 7])), false, 'text that is not a number is ignored');
  assert.strictEqual(env.ctx.plotsDataMixedSign_([]), false);
});
