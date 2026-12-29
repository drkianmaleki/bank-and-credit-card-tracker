'use strict';
/**
 * The archive: old Transaction and Balance rows leave the live tabs - and must
 * never be lost on the way.
 *
 * WHAT MUST STAY TRUE
 *   - A row is either still on the live tab or in the archive, never neither.
 *     The archive is written FIRST and the live tab afterwards, so a crash in
 *     between leaves a row in both places, never in none - and the next run
 *     tidies that up without writing anything twice.
 *   - Only rows older than the retention window move (2 months for
 *     transactions, 12 for balances); recent rows stay, in their order.
 *   - Rows with no usable date are kept and counted, never moved by a guess.
 *   - Running it again moves nothing more and never makes a second archive.
 *
 * The archive spreadsheets are fakes made by the test stand-in; nothing here
 * touches Drive.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('archive');

// "Today" in these tests is 28 Nov 2026. Transactions older than 2 months and
// balances older than 12 months are due.
const TX = (env, id, iso, extra) => F.txRow(env, iso, 'Alpha Checking', -1, 'row ' + id, 'ACT-alpha-chk', id);

function txWorld(env) {
  return F.seedHousehold(env, {
    extraTransactions: [
      TX(env, 'TRN-A', '2025-12-10T17:00:00Z'), // two years in the list: 2025 ...
      TX(env, 'TRN-B', '2026-08-15T17:00:00Z'), // ... and 2026
      TX(env, 'TRN-R1', '2026-11-20T17:00:00Z'), // recent
      TX(env, 'TRN-C', '2026-08-20T17:00:00Z'),
      TX(env, 'TRN-R2', '2026-10-05T17:00:00Z'), // recent (under 2 months)
    ],
  });
}

/** Transaction ids on a tab of an archive, or [] when there is no such tab. */
function archived(env, year) {
  const book = env.fake.otherBooks().filter((b) => b.name === 'Finance - Transaction Archive')[0];
  if (!book || !book.tabs[year]) return [];
  const sheet = book.tabs[year];
  const out = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) out.push(String(sheet._get(r, 9)));
  return out;
}
const liveIds = (env) => {
  const sheet = env.fake.sheet('Transaction');
  const out = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) if (String(sheet._get(r, 9)).trim()) out.push(String(sheet._get(r, 9)));
  return out;
};

// ============================================================== transactions ===

test('transactions: nothing is old - nothing moves, and no archive spreadsheet is even created', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const before = tabState(env, ['Transaction']);
  same(env.ctx.archiveOldTransactions_(), { archived: 0, duplicates: 0, undated: 0, years: [] });
  assert.strictEqual(tabState(env, ['Transaction']), before);
  assert.strictEqual(env.fake.otherBooks().length, 0);
});

test('transactions: old rows go to a tab per year of the archive; recent rows stay, in their order', () => {
  const env = makeEnv();
  txWorld(env);
  const res = env.ctx.archiveOldTransactions_();
  same(res, { archived: 3, duplicates: 0, undated: 0, years: ['2025', '2026'] });
  same(liveIds(env), ['TRN-old', 'TRN-R1', 'TRN-R2'], 'what stays, in the order it was');
  same(archived(env, '2025'), ['TRN-A']);
  same(archived(env, '2026'), ['TRN-B', 'TRN-C']);
  const book = env.fake.otherBooks()[0];
  assert.strictEqual(book.name, 'Finance - Transaction Archive');
  same(Object.keys(book.tabs).sort(), ['2025', '2026'], 'the empty default tab is removed once a year tab exists');
  same([1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => book.tabs['2025']._get(1, c)), Array.from(env.CONFIG.TRANSACTION_COLUMNS), 'each year tab has the headers');
  assert.strictEqual(book.tabs['2025'].frozenRows, 1);
  assert.strictEqual(env.fake.state.props[env.CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID], book.id, 'remembered, so it is found again');
  assert.strictEqual(env.fake.sheet('Transaction')._get(5, 9), '', 'no gap or leftover below the kept rows');
});

test('transactions: a row is moved whole - every cell, with its date', () => {
  const env = makeEnv();
  txWorld(env);
  env.ctx.archiveOldTransactions_();
  const book = env.fake.otherBooks()[0];
  const row = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => book.tabs['2025']._get(2, c));
  same([row[1], row[2], row[3], row[6], row[7], row[8]], ['Alpha Checking', -1, 'row TRN-A', false, 'ACT-alpha-chk', 'TRN-A']);
  assert.strictEqual(row[0].toISOString(), '2025-12-10T17:00:00.000Z');
});

test('transactions: running it again moves nothing and makes no second archive', () => {
  const env = makeEnv();
  txWorld(env);
  env.ctx.archiveOldTransactions_();
  const settled = tabState(env, ['Transaction']);
  const again = env.ctx.archiveOldTransactions_();
  same(again, { archived: 0, duplicates: 0, undated: 0, years: [] });
  assert.strictEqual(tabState(env, ['Transaction']), settled);
  assert.strictEqual(env.fake.otherBooks().length, 1);
  same(archived(env, '2026'), ['TRN-B', 'TRN-C'], 'nothing written twice');
});

test('transactions: an id already in the archive is not written twice - it is counted, and leaves the live tab', () => {
  const env = makeEnv();
  txWorld(env);
  env.ctx.archiveOldTransactions_();
  const live = env.fake.sheet('Transaction');
  const r = live.getLastRow() + 1;
  TX(env, 'TRN-B', '2026-08-15T17:00:00Z').forEach((v, i) => live._set(r, i + 1, v)); // the same id comes back
  const res = env.ctx.archiveOldTransactions_();
  same([res.archived, res.duplicates], [0, 1]);
  same(archived(env, '2026'), ['TRN-B', 'TRN-C'], 'still once');
  assert.ok(liveIds(env).indexOf('TRN-B') < 0);
});

test('transactions: an old row with no id is archived, not lost', () => {
  const env = makeEnv();
  F.seedHousehold(env, { extraTransactions: [TX(env, '', '2026-08-15T17:00:00Z')] });
  const res = env.ctx.archiveOldTransactions_();
  assert.strictEqual(res.archived, 1);
  assert.strictEqual(env.fake.otherBooks()[0].tabs['2026'].getLastRow(), 2);
});

test('transactions: a row with no usable date stays on the live tab, is counted, and is never moved by a guess', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraTransactions: [
      ['see note', 'Alpha Checking', -2, 'text date', '', '', false, 'ACT-alpha-chk', 'TRN-T'],
      F.txRow(env, null, 'Alpha Checking', -3, 'no date', 'ACT-alpha-chk', 'TRN-N'),
      TX(env, 'TRN-A', '2025-12-10T17:00:00Z'),
    ],
  });
  const res = env.ctx.archiveOldTransactions_();
  same([res.archived, res.undated], [1, 2]);
  same(liveIds(env).sort(), ['TRN-N', 'TRN-T', 'TRN-old']);
  assert.ok(/WARNING: 2 row\(s\) have no usable date and can never age out/.test(env.ctx.formatArchiveResult_(res)));
});

test('transactions: undated rows alone move nothing and do not create the archive', () => {
  const env = makeEnv();
  F.seedHousehold(env, { extraTransactions: [F.txRow(env, null, 'Alpha Checking', -3, 'no date', 'ACT-alpha-chk', 'TRN-N')] });
  const res = env.ctx.archiveOldTransactions_();
  same([res.archived, res.undated, res.years], [0, 1, []]);
  assert.strictEqual(env.fake.otherBooks().length, 0);
});

test('transactions: every id that was on the live tab is, afterwards, in exactly one place', () => {
  const env = makeEnv();
  txWorld(env);
  const before = liveIds(env).sort();
  env.ctx.archiveOldTransactions_();
  const after = liveIds(env).concat(archived(env, '2025'), archived(env, '2026')).sort();
  same(after, before);
});

test('transactions: the archive cannot be reached - the error is raised and the live tab is exactly as it was', () => {
  const env = makeEnv();
  txWorld(env);
  env.ctx.getArchiveSpreadsheet_ = () => { throw new Error('Drive is down'); };
  const before = tabState(env, ['Transaction']);
  assert.throws(() => env.ctx.archiveOldTransactions_(), /Drive is down/);
  assert.strictEqual(tabState(env, ['Transaction']), before);
});

test('transactions: a crash AFTER the archive was written leaves rows in both places - and the next run tidies it without duplicates', () => {
  const env = makeEnv();
  txWorld(env);
  const live = env.fake.sheet('Transaction');
  const realGetRange = live.getRange.bind(live);
  let calls = 0;
  live.getRange = function () {
    if (++calls === 2) throw new Error('Sheets went away'); // the call that would clear the old rows
    return realGetRange.apply(null, arguments);
  };
  assert.throws(() => env.ctx.archiveOldTransactions_(), /Sheets went away/);
  assert.ok(liveIds(env).indexOf('TRN-A') >= 0 && archived(env, '2025').indexOf('TRN-A') >= 0, 'in BOTH places, never in none');
  delete live.getRange;

  const res = env.ctx.archiveOldTransactions_();
  same([res.archived, res.duplicates], [0, 3], 'all three were already archived');
  same(liveIds(env), ['TRN-old', 'TRN-R1', 'TRN-R2']);
  same(archived(env, '2025'), ['TRN-A']);
  same(archived(env, '2026'), ['TRN-B', 'TRN-C'], 'each exactly once');
});

test('transactions: an archive whose stored id no longer opens is replaced by a new one, and the old rows still get archived', () => {
  const env = makeEnv();
  txWorld(env);
  env.fake.state.props[env.CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID] = 'GONE';
  const res = env.ctx.archiveOldTransactions_();
  assert.strictEqual(res.archived, 3);
  assert.notStrictEqual(env.fake.state.props[env.CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID], 'GONE');
  assert.ok(env.fake.state.logs.some((l) => /Stored archive spreadsheet not accessible; creating a new one/.test(l)));
});

// ================================================================== balances ===

function balWorld(env, extraBalance) {
  return F.seedHousehold(env, { extraBalance: extraBalance });
}
const balArchive = () => null;
function archivedBalances(env, year) {
  const book = env.fake.otherBooks().filter((b) => b.name === 'Finance - Balance Archive')[0];
  if (!book || !book.tabs[year]) return [];
  const sheet = book.tabs[year];
  const out = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) out.push(sheet._get(r, 1).toISOString().slice(0, 10) + '|' + sheet._get(r, 2) + '|' + sheet._get(r, 4));
  return out;
}

test('balances: rows older than 12 months go to a tab per year; the rest stay', () => {
  const env = makeEnv();
  balWorld(env, [
    F.balRow(env, '2025-06-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900),
    F.balRow(env, '2024-12-31T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 800),
    F.balRow(env, '2025-12-20T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 950),
  ]);
  const res = env.ctx.archiveOldBalanceSnapshots_();
  same(res, { archived: 2, duplicates: 0, undated: 0, years: ['2024', '2025'] });
  same(F.balanceLines(env), ['2025-12-20|ACT-alpha-chk|950', '2026-11-01|ACT-alpha-chk|1000', '2026-11-01|ACT-gamma-card|-870']);
  same(archivedBalances(env, '2025'), ['2025-06-15|ACT-alpha-chk|900']);
  same(archivedBalances(env, '2024'), ['2024-12-31|ACT-alpha-chk|800']);
  assert.strictEqual(env.fake.otherBooks()[0].name, 'Finance - Balance Archive');
});

test('balances: again - nothing more moves; a reading already archived (same account, same day) is not written twice', () => {
  const env = makeEnv();
  balWorld(env, [F.balRow(env, '2025-06-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900)]);
  env.ctx.archiveOldBalanceSnapshots_();
  const live = env.fake.sheet('Balance');
  const r = live.getLastRow() + 1;
  F.balRow(env, '2025-06-15T18:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 901).forEach((v, i) => live._set(r, i + 1, v)); // same day, later hour
  const res = env.ctx.archiveOldBalanceSnapshots_();
  same([res.archived, res.duplicates], [0, 1]);
  same(archivedBalances(env, '2025'), ['2025-06-15|ACT-alpha-chk|900'], 'the first reading of that day stays the archived one');
  assert.strictEqual(env.fake.otherBooks().length, 1);
});

test('balances: a row with an id but no usable date is kept and counted', () => {
  const env = makeEnv();
  balWorld(env, [['sometime', 'ACT-alpha-chk', 'CHECKING (1111)', 5], F.balRow(env, '2025-06-15T14:00:00Z', 'ACT-alpha-sav', 'SAVINGS (2222)', 7)]);
  const res = env.ctx.archiveOldBalanceSnapshots_();
  same([res.archived, res.undated], [1, 1]);
  assert.ok(F.balanceLines(env).indexOf('sometime|ACT-alpha-chk|5') >= 0);
});

test('known gap: an OLD balance row with a date but NO account id is dropped from the live tab and counted as "already archived"', () => {
  // CHARACTERISATION. The archive key needs an account_id; a row without one is
  // neither written to the archive nor kept. It is a row that belongs to no
  // account, so nothing of value is lost, but it is not "history preserved"
  // either. Listed in TESTING.md. Change this test when that is decided.
  const env = makeEnv();
  balWorld(env, [F.balRow(env, '2025-06-15T14:00:00Z', '', 'nobody', 5)]);
  const res = env.ctx.archiveOldBalanceSnapshots_();
  same([res.archived, res.duplicates], [0, 1]);
  assert.ok(F.balanceLines(env).every((l) => l.indexOf('|nobody|') < 0 && l.indexOf('2025-06-15') < 0));
  assert.strictEqual(env.fake.otherBooks().length, 1, 'the archive was created anyway');
});

test('balances: the archive cannot be reached - the live tab is exactly as it was', () => {
  const env = makeEnv();
  balWorld(env, [F.balRow(env, '2025-06-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900)]);
  env.ctx.getBalanceArchiveSpreadsheet_ = () => { throw new Error('Drive is down'); };
  const before = tabState(env, ['Balance']);
  assert.throws(() => env.ctx.archiveOldBalanceSnapshots_(), /Drive is down/);
  assert.strictEqual(tabState(env, ['Balance']), before);
});

test('balances: a crash after the archive was written leaves the row in both places, and the next run tidies it', () => {
  const env = makeEnv();
  balWorld(env, [F.balRow(env, '2025-06-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900)]);
  const live = env.fake.sheet('Balance');
  const realGetRange = live.getRange.bind(live);
  let calls = 0;
  live.getRange = function () {
    if (++calls === 2) throw new Error('Sheets went away');
    return realGetRange.apply(null, arguments);
  };
  assert.throws(() => env.ctx.archiveOldBalanceSnapshots_(), /Sheets went away/);
  assert.ok(F.balanceLines(env).indexOf('2025-06-15|ACT-alpha-chk|900') >= 0 && archivedBalances(env, '2025').length === 1, 'in both places');
  delete live.getRange;
  const res = env.ctx.archiveOldBalanceSnapshots_();
  same([res.archived, res.duplicates], [0, 1]);
  same(archivedBalances(env, '2025'), ['2025-06-15|ACT-alpha-chk|900'], 'once');
  assert.ok(F.balanceLines(env).every((l) => l.indexOf('2025-06-15') < 0));
});

// ================================================================== the text ===

test('the archive summary reads as the end of a sentence, and warns about rows that can never age out', () => {
  const env = makeEnv();
  const f = env.ctx.formatArchiveResult_;
  assert.strictEqual(f({ archived: 0, duplicates: 0, undated: 0, years: [] }), 'none due');
  assert.strictEqual(f({ archived: 140, duplicates: 0, undated: 0, years: ['2025', '2026'] }), '140 row(s) to 2025, 2026');
  assert.strictEqual(f({ archived: 3, duplicates: 2, undated: 1, years: ['2026'] }),
    '3 row(s) to 2026; 2 already archived, removed from the live tab; WARNING: 1 row(s) have no usable date and can never age out');
  assert.strictEqual(f({ archived: 0, duplicates: 0, undated: 4, years: [] }), 'none due; WARNING: 4 row(s) have no usable date and can never age out');
});
