'use strict';
/**
 * Dates, time zones and month changes.
 *
 * The script runs in America/Chicago (appsscript.json). Every "today",
 * "yesterday", "two months ago" and "which year" in the project is a question
 * about the Chicago calendar - and the Chicago calendar has two clock changes a
 * year, months of different lengths and a leap day.
 *
 * The test stand-in for Date follows Chicago (fake-apps-script.cjs), so these
 * tests give the same answer on a laptop in Chicago, on the CI server (UTC) and
 * anywhere else. Part 1 tests the stand-in itself: if it were wrong, every test
 * below it would be worth nothing.
 */

const assert = require('assert');
const { suite, makeEnv, same } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('dates');
const CHI = 'America/Chicago';

// ============================================================ 1. the clock itself ===

test('clock: local time is Chicago time, whatever zone the machine is in', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  env.fake.setNow('2026-11-28T14:00:00Z');
  const now = new D();
  same([now.getFullYear(), now.getMonth(), now.getDate(), now.getDay(), now.getHours(), now.getMinutes()], [2026, 10, 28, 6, 8, 0]);
  assert.strictEqual(now.getTimezoneOffset(), 360, 'CST: six hours behind UTC');
  assert.strictEqual(new D('2026-07-15T17:00:00Z').getTimezoneOffset(), 300, 'CDT in summer');
  assert.strictEqual(String(now), 'Sat Nov 28 2026 08:00:00 GMT-0600 (Central Standard Time)');
  assert.strictEqual(String(new D('2026-07-15T17:00:00Z')), 'Wed Jul 15 2026 12:00:00 GMT-0500 (Central Daylight Time)');
});

test('clock: the year changes at midnight in Chicago, not at midnight UTC', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  const lateDec = new D('2026-01-01T05:30:00Z'); // 23:30 on 31 Dec in Chicago
  same([lateDec.getFullYear(), lateDec.getMonth(), lateDec.getDate(), lateDec.getHours()], [2025, 11, 31, 23]);
  const earlyJan = new D('2026-01-01T06:00:00Z');
  same([earlyJan.getFullYear(), earlyJan.getMonth(), earlyJan.getDate(), earlyJan.getHours()], [2026, 0, 1, 0]);
  assert.strictEqual(env.ctx.Utilities.formatDate(lateDec, CHI, 'yyyy-MM-dd HH:mm'), '2025-12-31 23:30', 'the formatter agrees');
});

test('clock: clocks going forward (8 Mar 2026) - 02:30 does not exist and reads as 03:30, as V8 reads it', () => {
  const env = makeEnv();
  const t = new env.ctx.Date(2026, 2, 8, 2, 30);
  assert.strictEqual(t.toISOString(), '2026-03-08T08:30:00.000Z');
  same([t.getHours(), t.getMinutes()], [3, 30]);
});

test('clock: clocks going back (1 Nov 2026) - 01:30 happens twice and means the FIRST one', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  const first = new D(2026, 10, 1, 1, 30);
  assert.strictEqual(first.toISOString(), '2026-11-01T06:30:00.000Z');
  const second = new D(first.getTime() + 3600000);
  same([second.getHours(), second.getMinutes(), second.getTimezoneOffset()], [1, 30, 360], 'an hour later it reads 01:30 again, now CST');
});

test('clock: setDate and setMonth count calendar days and keep the wall clock, across both clock changes', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  const back = (iso, days) => {
    const d = new D(iso);
    d.setDate(d.getDate() - days);
    return d.toISOString();
  };
  assert.strictEqual(back('2026-11-28T14:00:00Z', 45), '2026-10-14T13:00:00.000Z', '08:00 CST back to 08:00 CDT: 1 Nov lies between');
  assert.strictEqual(back('2026-04-01T13:00:00Z', 45), '2026-02-15T14:00:00.000Z', '08:00 CDT back to 08:00 CST: 8 Mar lies between');
  assert.strictEqual(back('2026-11-02T14:00:00Z', 1), '2026-11-01T14:00:00.000Z', 'a normal day back is 24 hours');
  assert.strictEqual(back('2026-11-01T14:00:00Z', 1), '2026-10-31T13:00:00.000Z', 'the day the clocks went back is 25 hours');
  const m = new D('2026-12-31T15:00:00Z');
  m.setMonth(m.getMonth() - 2);
  assert.strictEqual(m.toISOString(), '2026-10-31T14:00:00.000Z', '31 Dec, 09:00 CST -> 31 Oct, 09:00 CDT');
  const y = new D('2026-12-31T15:00:00Z');
  y.setMonth(y.getMonth() - 12);
  assert.strictEqual(y.toISOString(), '2025-12-31T15:00:00.000Z', 'twelve months back is the same day a year earlier');
  const overflow = new D('2026-04-30T14:00:00Z');
  overflow.setMonth(overflow.getMonth() - 2);
  assert.strictEqual(overflow.toISOString(), '2026-03-02T15:00:00.000Z', 'there is no 30 Feb: it rolls to 2 Mar, as in JavaScript');
});

test('clock: a date-time with no zone is Chicago time, a date alone is UTC, nonsense is not a date', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  assert.strictEqual(new D('2026-11-28T08:00:00').toISOString(), '2026-11-28T14:00:00.000Z');
  assert.strictEqual(new D('2026-11-28').toISOString(), '2026-11-28T00:00:00.000Z');
  assert.strictEqual(new D('2026-11-28T14:00:00Z').toISOString(), '2026-11-28T14:00:00.000Z');
  const bad = new D('nonsense');
  assert.ok(isNaN(bad.getTime()) && isNaN(bad.getFullYear()) && isNaN(bad.getDate()));
  assert.strictEqual(String(bad), 'Invalid Date');
});

// ======================================================= 2. the transaction window ===

test('fetch window: 45 calendar days back at the same wall clock - across both clock changes, New Year and the leap day', () => {
  const env = makeEnv();
  const cases = [
    ['2026-11-28T14:00:00Z', '2026-10-14T13:00:00.000Z'], // 1 Nov (clocks back) lies between
    ['2026-04-01T13:00:00Z', '2026-02-15T14:00:00.000Z'], // 8 Mar (clocks forward) lies between
    ['2027-01-10T14:00:00Z', '2026-11-26T14:00:00.000Z'], // over New Year
    ['2028-03-01T14:00:00Z', '2028-01-16T14:00:00.000Z'], // leap year: February has 29 days
    ['2027-03-01T14:00:00Z', '2027-01-15T14:00:00.000Z'], // ... and 28 days the year before
    ['2026-11-29T05:59:00Z', '2026-10-15T04:59:00.000Z'], // 23:59 local
  ];
  cases.forEach((c) => {
    env.fake.setNow(c[0]);
    assert.strictEqual(env.ctx.transactionFetchStartDate_().toISOString(), c[1], 'asked on ' + c[0]);
  });
  assert.strictEqual(env.CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS, 45, 'SimpleFIN warns about requests longer than 45 days');
});

test('fetch window: the manual update asks the bridge for it, as UNIX seconds', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  const url = env.fake.state.fetchLog[0].url;
  assert.ok(url.indexOf('start-date=' + env.fake.epoch('2026-10-14T13:00:00Z')) > 0, url);
  assert.ok(url.indexOf('pending=1') > 0, 'and asks for pending transactions');
});

test('fetch window: the monthly job asks for exactly the same window', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.stubArchives(env);
  env.ctx.runMonthlyMaintenance();
  const url = env.fake.state.fetchLog[0].url;
  assert.ok(url.indexOf('start-date=' + env.fake.epoch('2026-10-14T13:00:00Z')) > 0, url);
});

test('bridge check: asks for one day - 24 hours normally, 25 on the day the clocks go back', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  [
    ['2026-11-02T14:00:00Z', '2026-11-01T14:00:00Z'],
    ['2026-11-01T14:00:00Z', '2026-10-31T13:00:00Z'],
  ].forEach((c) => {
    env.fake.setNow(c[0]);
    env.fake.state.fetchLog.length = 0;
    assert.strictEqual(env.ctx.testBridge_('b1').ok, true);
    assert.ok(env.fake.state.fetchLog[0].url.indexOf('start-date=' + env.fake.epoch(c[1])) > 0, c[0] + ': ' + env.fake.state.fetchLog[0].url);
  });
});

// ================================================================= 3. freshness days ===

test('freshness: "today or yesterday" is counted in Chicago calendar days, to the minute at midnight', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const table = [
    // last data (UTC)          now (UTC)               days  state
    ['2026-11-27T12:00:00Z', '2026-11-28T14:00:00Z', 1, 'current'],
    ['2026-11-26T23:59:00Z', '2026-11-28T14:00:00Z', 2, 'stale'],
    ['2026-11-27T05:59:00Z', '2026-11-28T05:59:00Z', 1, 'current'], // 23:59 on the 26th, now 23:59 on the 27th
    ['2026-11-27T05:59:00Z', '2026-11-28T06:00:00Z', 2, 'stale'], // one minute later it is the 28th: two days
    ['2026-11-27T03:00:00Z', '2026-11-28T14:00:00Z', 2, 'stale'], // 21:00 on the 26th: counting in UTC would say 1
    ['2026-11-28T03:00:00Z', '2026-11-28T14:00:00Z', 1, 'current'],
    ['2026-10-31T20:00:00Z', '2026-11-02T14:00:00Z', 2, 'stale'], // across the 25-hour day
    ['2026-11-01T12:00:00Z', '2026-11-02T14:00:00Z', 1, 'current'],
    ['2026-03-07T20:00:00Z', '2026-03-08T20:00:00Z', 1, 'current'], // the 23-hour day
    ['2026-03-06T20:00:00Z', '2026-03-08T20:00:00Z', 2, 'stale'],
    ['2026-12-31T12:00:00Z', '2027-01-01T14:00:00Z', 1, 'current'], // New Year
    ['2026-12-31T12:00:00Z', '2027-01-02T14:00:00Z', 2, 'stale'],
    ['2028-02-28T12:00:00Z', '2028-03-01T14:00:00Z', 2, 'stale'], // leap year: 29 Feb is in between
    ['2027-02-28T12:00:00Z', '2027-03-01T14:00:00Z', 1, 'current'],
  ];
  table.forEach((r) => {
    const f = env.ctx.accountFreshness_('ACT-x', D(r[0]), D(r[1]), CHI);
    same([f.ageDays, f.state], [r[2], r[3]], 'data ' + r[0] + ', now ' + r[1]);
  });
});

test('freshness: the day number is one per Chicago day - the same all day, +1 at midnight, through a whole year with both clock changes and a leap year', () => {
  const env = makeEnv();
  const D = env.ctx.Date;
  const n = (iso) => env.ctx.calendarDayNumber_(new D(iso), CHI);
  assert.strictEqual(n('2026-11-28T06:00:00.000Z'), n('2026-11-29T05:59:59.999Z'), 'one day, 00:00 to 23:59:59.999');
  assert.strictEqual(n('2026-11-28T06:00:00.000Z') - n('2026-11-28T05:59:59.999Z'), 1, 'midnight starts the next one');
  [2026, 2028].forEach((year) => {
    let previous = null;
    for (let i = 0; i < 366; i++) {
      const start = n(new D(year, 0, 1 + i, 0, 0, 0).toISOString());
      const noon = n(new D(year, 0, 1 + i, 12, 0, 0).toISOString());
      const end = n(new D(year, 0, 1 + i, 23, 59, 59).toISOString());
      assert.strictEqual(start, noon, 'day ' + i + ' of ' + year);
      assert.strictEqual(noon, end, 'day ' + i + ' of ' + year);
      if (previous !== null) assert.strictEqual(noon - previous, 1, 'day ' + i + ' of ' + year + ' follows the one before');
      previous = noon;
    }
  });
});

test('freshness: the Bridge status formula holds the Chicago date of the data, the one a person reads', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const cell = (iso) => env.ctx.bridgeStatusCell_({ state: 'current', lastUpdated: D(iso) }, CHI);
  assert.strictEqual(cell('2026-11-27T05:59:00Z'), '=IF(TODAY()-DATE(2026,11,26)>1,"Error","")', '23:59 on the 26th');
  assert.strictEqual(cell('2026-11-27T06:00:00Z'), '=IF(TODAY()-DATE(2026,11,27)>1,"Error","")', '00:00 on the 27th');
  assert.strictEqual(cell('2026-01-01T05:30:00Z'), '=IF(TODAY()-DATE(2025,12,31)>1,"Error","")', 'the year before UTC says');
});

// =============================================================== 4. balance history ===

test('balance history: "today" is the Chicago day - a later run that evening updates the row, one after midnight adds a row', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const alphaRows = () => {
    const s = env.fake.sheet('Balance');
    const out = [];
    for (let r = 2; r <= s.getLastRow(); r++) if (s._get(r, 2) === 'ACT-alpha-chk') out.push(s._get(r, 1).toISOString());
    return out.sort();
  };
  const runAt = (iso) => {
    env.fake.setNow(iso);
    env.ctx.runBridgeUpdate_('t');
    return alphaRows();
  };
  same(runAt('2026-11-28T14:00:00Z'), ['2026-11-01T14:00:00.000Z', '2026-11-28T14:00:00.000Z'], '08:00 on the 28th: a row for the day');
  same(runAt('2026-11-29T03:00:00Z'), ['2026-11-01T14:00:00.000Z', '2026-11-29T03:00:00.000Z'], '21:00 on the 28th (already the 29th in UTC): the same row');
  same(runAt('2026-11-29T05:59:59Z'), ['2026-11-01T14:00:00.000Z', '2026-11-29T05:59:59.000Z'], '23:59:59 on the 28th: still the same row');
  same(runAt('2026-11-29T06:00:00Z'), ['2026-11-01T14:00:00.000Z', '2026-11-29T05:59:59.000Z', '2026-11-29T06:00:00.000Z'], '00:00 on the 29th: a new row');
});

test('balance history: one reading per account per Chicago day on the 25-hour day too (1 Nov, clocks go back)', () => {
  const env = makeEnv();
  // The seeded Balance tab already holds a reading dated 1 Nov for this account.
  F.seedHousehold(env, { body: (b) => b.accounts.forEach((a) => { a['balance-date'] = env.fake.epoch('2026-11-01T12:00:00Z'); }) });
  const count = () => {
    const s = env.fake.sheet('Balance');
    let n = 0;
    for (let r = 2; r <= s.getLastRow(); r++) if (s._get(r, 2) === 'ACT-alpha-chk') n++;
    return n;
  };
  assert.strictEqual(count(), 1);
  // 00:30 CDT, 01:30 CDT, 01:30 CST, 23:59 CST - all the same Chicago day.
  ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-01T07:30:00Z', '2026-11-02T05:59:00Z'].forEach((iso) => {
    env.fake.setNow(iso);
    env.ctx.runBridgeUpdate_('t');
    assert.strictEqual(count(), 1, 'still one reading for the day at ' + iso);
  });
  env.fake.setNow('2026-11-02T06:00:00Z'); // 00:00 CST on the 2nd
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(count(), 2, 'midnight starts the next day\'s reading');
});

// ============================================================== 5. archive and years ===

const TX = (env, id, iso) => F.txRow(env, iso, 'Alpha Checking', -1, 'row ' + id, 'ACT-alpha-chk', id);
const liveIds = (env) => {
  const sheet = env.fake.sheet('Transaction');
  const out = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) if (String(sheet._get(r, 9)).trim()) out.push(String(sheet._get(r, 9)));
  return out;
};
function archivedTabs(env, bookName) {
  const book = env.fake.otherBooks().filter((b) => b.name === bookName)[0];
  const out = {};
  if (!book) return out;
  Object.keys(book.tabs).forEach((name) => {
    const sheet = book.tabs[name];
    out[name] = [];
    for (let r = 2; r <= sheet.getLastRow(); r++) out[name].push(String(sheet._get(r, bookName.indexOf('Transaction') > 0 ? 9 : 2)));
  });
  return out;
}

test('archive: a transaction is old when it is strictly before "two months ago, same time of day" - the exact second counts', () => {
  const env = makeEnv();
  // 28 Nov 2026 08:00 CST -> 28 Sep 2026 08:00 CDT = 13:00 UTC
  F.seedHousehold(env, { extraTransactions: [TX(env, 'TRN-A', '2026-09-28T12:59:59Z'), TX(env, 'TRN-B', '2026-09-28T13:00:00Z'), TX(env, 'TRN-C', '2026-09-28T13:00:01Z')] });
  env.ctx.archiveOldTransactions_();
  same(liveIds(env), ['TRN-old', 'TRN-B', 'TRN-C'], 'only the row before the cut-off left');
  same(archivedTabs(env, 'Finance - Transaction Archive')['2026'], ['TRN-A']);
});

test('archive: a transaction goes to the tab of its CHICAGO year - 23:30 on New Year\'s Eve is still the old year', () => {
  const env = makeEnv();
  F.seedHousehold(env, { extraTransactions: [TX(env, 'TRN-LATE', '2026-01-01T05:30:00Z'), TX(env, 'TRN-EARLY', '2026-01-01T06:30:00Z')] });
  env.ctx.archiveOldTransactions_();
  const tabs = archivedTabs(env, 'Finance - Transaction Archive');
  same(tabs['2025'], ['TRN-LATE'], '23:30 on 31 Dec');
  same(tabs['2026'], ['TRN-EARLY'], '00:30 on 1 Jan');
});

test('archive: at the end of the year the cut-offs are 31 Oct (transactions) and 31 Dec of last year (balances), same time of day', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    extraTransactions: [TX(env, 'TRN-A', '2026-10-31T13:59:59Z'), TX(env, 'TRN-B', '2026-10-31T14:00:00Z')],
    extraBalance: [F.balRow(env, '2025-12-31T14:59:59Z', 'ACT-alpha-sav', 'SAVINGS (2222)', 1), F.balRow(env, '2025-12-31T15:00:00Z', 'ACT-alpha-sav', 'SAVINGS (2222)', 2)],
  });
  env.fake.setNow('2026-12-31T15:00:00Z'); // 09:00 on 31 Dec in Chicago
  env.ctx.archiveOldTransactions_();
  env.ctx.archiveOldBalanceSnapshots_();
  same(liveIds(env), ['TRN-old', 'TRN-B'], 'transactions: the row one second before the cut-off left, the one at the cut-off stayed');
  same(archivedTabs(env, 'Finance - Balance Archive'), { 2025: ['ACT-alpha-sav'] }, 'balances: one reading went to last year\'s tab');
  same(F.balanceLines(env).filter((l) => l.indexOf('ACT-alpha-sav') > 0), ['2025-12-31|ACT-alpha-sav|2'], 'the reading at the cut-off stayed');
});

test('known quirk: at the end of a long month "two months ago" skips the missing day (30 Apr -> 2 Mar) - harmless, a row is never younger than 59 days when it leaves', () => {
  const env = makeEnv();
  F.seedHousehold(env, { extraTransactions: [TX(env, 'TRN-A', '2026-03-01T12:00:00Z'), TX(env, 'TRN-B', '2026-03-02T15:00:01Z')] });
  env.fake.setNow('2026-04-30T14:00:00Z'); // 09:00 CDT on 30 April; there is no 30 February
  env.ctx.archiveOldTransactions_();
  assert.ok(liveIds(env).indexOf('TRN-A') < 0, '1 Mar leaves (cut-off: 2 Mar, 09:00 CST)');
  assert.ok(liveIds(env).indexOf('TRN-B') >= 0, 'one second after the cut-off stays');
  assert.ok(env.CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS < 59, 'the sync looks back 45 days, a row leaves after 59 at the earliest: nothing archived can come back');
});

// =================================================================== 6. the 28th ===

test('monthly trigger: day 28 exists in every month, February included, and the hour is a real hour', () => {
  const env = makeEnv();
  const s = env.CONFIG.SETTINGS;
  assert.ok(s.MONTHLY_JOB_TRIGGER_DAY >= 1 && s.MONTHLY_JOB_TRIGGER_DAY <= 28, 'a day after the 28th would skip some months');
  assert.ok(s.MONTHLY_JOB_TRIGGER_HOUR >= 0 && s.MONTHLY_JOB_TRIGGER_HOUR <= 23);
});

test('monthly email: the subject date and the opening line follow the Chicago calendar, not UTC', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.stubArchives(env);
  env.fake.setNow('2026-12-01T03:30:00Z'); // 21:30 on 30 November in Chicago
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.ok(/ 2026-11-30$/.test(mail.subject), mail.subject);
  assert.ok(mail.body.indexOf(env.CONFIG.MONTHLY_EMAIL_LINES[10]) >= 0, 'the November line (index 10), not December\'s');
  assert.ok(/Run started 2026-11-30 21:30 CST/.test(mail.body), mail.body);
});

test('monthly email: the opening line is the same all month, differs from month to month, and repeats after twelve', () => {
  const env = makeEnv();
  const line = (iso) => env.ctx.monthlyOpeningLine_(env.fake.D(iso), CHI);
  assert.strictEqual(line('2026-11-01T14:00:00Z'), line('2026-11-28T14:00:00Z'), 'one month, one line');
  const year = [];
  for (let m = 1; m <= 12; m++) year.push(line('2026-' + String(m).padStart(2, '0') + '-15T18:00:00Z'));
  assert.strictEqual(new Set(year).size, 12, 'twelve different lines for twelve months');
  assert.strictEqual(line('2027-01-15T18:00:00Z'), year[0], 'January again after December');
  assert.notStrictEqual(line('2026-12-15T18:00:00Z'), line('2027-01-15T18:00:00Z'), 'December and the next January differ');
  env.CONFIG.MONTHLY_EMAIL_LINES.length = 0;
  assert.strictEqual(line('2026-11-28T14:00:00Z'), '', 'no lines configured: no opening line');
});

test('monthly job: it runs the same on the 28th of every month of 2027 and 2028 - the leap February included', () => {
  const days = ['2027-02-28T14:00:00Z', '2028-02-28T14:00:00Z', '2028-02-29T14:00:00Z', '2027-03-28T13:00:00Z', '2027-12-28T14:00:00Z', '2028-01-28T14:00:00Z'];
  days.forEach((iso) => {
    const env = makeEnv();
    F.seedHousehold(env, { body: (b) => b.accounts.forEach((a) => { a['balance-date'] = env.fake.epoch(iso); }) });
    F.stubArchives(env);
    env.fake.setNow(iso);
    env.ctx.runMonthlyMaintenance();
    const mail = env.fake.state.mails[0];
    assert.ok(mail && /^\[Finance\] Monthly update: OK /.test(mail.subject), iso + ': ' + (mail && mail.subject));
    assert.ok(mail.subject.indexOf(iso.slice(0, 10)) > 0, 'dated ' + iso.slice(0, 10) + ': ' + mail.subject);
  });
});
