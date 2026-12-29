'use strict';
/**
 * Small rules that are easy to break and were not tested.
 *
 * HOW THESE WERE FOUND
 *   The planted-bug check (TESTING.md, "Does the check really catch a bug?")
 *   flips one small thing in the code at a time, at random, and runs every test.
 *   A flip that no test notices is a rule nobody was watching. Each test below
 *   is the watch for one such rule, and each has a planted bug of its own in
 *   scripts/mutations.cjs, so the watch itself is checked on every full run.
 *
 * WHAT IS HERE
 *   1. Retired ids: which dates are real dates, what "old data" means to the
 *      line, what a damaged or unsaveable backup does, how the tab is protected.
 *   2. The monthly email: who gets it, and when the "not updated but hidden"
 *      note moves into the OK part.
 *   3. Plumbing the rest of the code leans on: the next bridge number, column
 *      lookups, the way an interest rate is shown.
 */

const assert = require('assert');
const { suite, makeEnv, same } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('edge-cases');

const CHI = 'America/Chicago';
/** 08:00 on Saturday 28 Nov 2026 in Chicago. */
const NOW_ISO = '2026-11-28T14:00:00Z';

// ================================================ retired ids: real dates ===

test('retired ids: last_data_on must be a REAL calendar day written yyyy-mm-dd; blank is "none"; everything else is "bad"', () => {
  const env = makeEnv();
  const parse = (t) => env.ctx.parseRetiredDay_(t);
  const kind = (t) => parse(t).kind;

  ['2026-10-26', '  2026-10-26  ', '2024-02-29', '2026-12-31', '2026-01-01', '2000-02-29'].forEach((t) => assert.strictEqual(kind(t), 'ok', 'should be a date: "' + t + '"'));

  // Days that do not exist. A date that does not exist must never be rounded to
  // a neighbouring day: the update would then ignore (or not ignore) an
  // account on a guess. "bad" makes the update warn instead.
  ['2026-02-31', '2026-02-29', '2026-04-31', '2026-06-31', '2026-13-01', '2026-00-10', '2026-01-00', '2026-01-32', '2100-02-29', '0099-01-01']
    .forEach((t) => assert.strictEqual(kind(t), 'bad', 'should be refused: "' + t + '"'));

  // Not the written shape.
  ['2026-1-5', '26-01-05', '2026/01/05', '5 Dec 2026', 'yesterday', '20261005', '2026-10-26T10:00:00Z', '2026-10-26 10:00', '2026-10-2x']
    .forEach((t) => assert.strictEqual(kind(t), 'bad', 'should be refused: "' + t + '"'));

  ['', '   ', null, undefined].forEach((t) => assert.strictEqual(kind(t), 'none', 'blank: ' + JSON.stringify(t)));

  // The day number counts days since 1970-01-01.
  assert.strictEqual(parse('1970-01-01').day, 0);
  assert.strictEqual(parse('1970-01-02').day, 1);
  assert.strictEqual(parse('2000-01-01').day, 10957);
  assert.strictEqual(parse('2026-12-02').day, 20789);
  assert.strictEqual(parse('2026-03-01').day - parse('2026-02-28').day, 1, 'February 2026 has 28 days');
  assert.strictEqual(parse('2024-03-01').day - parse('2024-02-28').day, 2, 'February 2024 has 29');

  // The text comes back as typed, without the spaces around it.
  assert.strictEqual(parse('  2026-10-26 ').text, '2026-10-26');
  assert.strictEqual(parse(' soon ').text, 'soon');
  assert.strictEqual(parse('').text, '');
});

test('retired ids: the active cell - blank, yes, y, true = used; no, n, false = switched off; anything else is NOT guessed', () => {
  const env = makeEnv();
  const p = (v) => env.ctx.parseRetiredActive_(v);
  same(p(true), { on: true });
  same(p(false), { on: false });
  ['', '   ', null, undefined, 'yes', ' YES ', 'Y', 'y', 'true', 'True'].forEach((v) => same(p(v), { on: true }, 'used: ' + JSON.stringify(v)));
  ['no', 'NO', ' n ', 'N', 'false', 'FALSE'].forEach((v) => same(p(v), { on: false }, 'off: ' + JSON.stringify(v)));
  // An unknown word switches the line off AND comes back as text, so the update can say which cell it did not understand.
  same(p(' maybe '), { on: false, bad: 'maybe' });
  same(p('x'), { on: false, bad: 'x' });
  same(p(1), { on: false, bad: '1' });
});

// ============================================ retired ids: what is "old" ===

const LINE = { old_id: 'ACT-old', account: 'Old Checking', new_id: 'ACT-new', last_data_on: '2026-10-26' };

/** What the update decides for a retired id that the bridges sent with `last` as its date. */
function judge(env, last, line, id) {
  return env.ctx.judgeRetiredId_(
    Object.assign({}, LINE, line || {}),
    { account_id: id || 'ACT-old', last_updated: last },
    env.fake.D(NOW_ISO),
    CHI
  );
}

test('retired ids, "old": data is ignored ONLY if it is more than a day behind AND not newer than the day recorded - in the sheet\'s time zone, not UTC', () => {
  const env = makeEnv();
  const D = (iso) => env.fake.D(iso);
  const j = (last, line, id) => judge(env, last, line, id);

  // Frozen: the data is from the recorded day (or earlier). Ignored, and no warning.
  const same_day = j(D('2026-10-26T15:00:00Z'));
  assert.strictEqual(same_day.ignore, true);
  assert.strictEqual(same_day.why, 'frozen');
  assert.strictEqual(same_day.warning, '');
  assert.strictEqual(j(D('2026-10-27T03:30:00Z')).why, 'frozen', '22:30 on the 26th in Chicago is the 27th in UTC, and still the 26th for the sheet');
  assert.strictEqual(j(D('2026-10-26T04:30:00Z')).why, 'frozen', 'the evening of the 25th is older than the recorded day');
  assert.strictEqual(j(D('2026-09-01T15:00:00Z')).why, 'frozen', 'much older');

  // Newer than the day it was retired: NOT ignored, and the warning names both days.
  const newer = j(D('2026-10-27T15:00:00Z'));
  assert.strictEqual(newer.ignore, false);
  assert.strictEqual(newer.why, 'newer');
  assert.strictEqual(
    newer.warning,
    'Retired id Old Checking (ACT-old), replaced by ACT-new, came back with data from 2026-10-27, newer than when it was retired (2026-10-26), so it was NOT ignored.'
  );
  assert.strictEqual(j(D('2026-10-27T05:30:00Z')).why, 'newer', '00:30 on the 27th in Chicago');

  // One day old is still "current" (a day is allowed: BRIDGE_FRESH_DAYS); two days old is old.
  const yesterday = j(D('2026-11-27T15:00:00Z'));
  assert.strictEqual(yesterday.ignore, false);
  assert.strictEqual(yesterday.why, 'current');
  assert.strictEqual(
    yesterday.warning,
    'Retired id Old Checking (ACT-old), replaced by ACT-new, came back with current data (2026-11-27), so it was NOT ignored. Is the account live again?'
  );
  assert.strictEqual(j(D('2026-11-28T14:00:00Z')).why, 'current', 'today');
  assert.strictEqual(j(D('2026-11-26T15:00:00Z')).why, 'newer', 'two days old is old, but it is newer than 26 Oct');
  assert.strictEqual(j(D('2026-11-26T15:00:00Z'), { last_data_on: '2026-11-26' }).why, 'frozen', 'two days old and recorded that day: ignored');
  assert.strictEqual(j(D('2026-11-26T15:00:00Z'), { last_data_on: '2026-11-25' }).why, 'newer');

  // Dated in the future (by the calendar of the sheet): never ignored.
  const future = j(D('2026-11-30T15:00:00Z'));
  assert.strictEqual(future.ignore, false);
  assert.strictEqual(future.why, 'future');
  assert.strictEqual(future.warning, 'Retired id Old Checking (ACT-old), replaced by ACT-new, came back dated in the future (2026-11-30), so it was NOT ignored.');
  assert.strictEqual(j(D('2026-11-29T07:00:00Z')).why, 'future', '01:00 tomorrow in Chicago');
  assert.strictEqual(j(D('2026-11-28T23:00:00Z')).why, 'current', 'later today is not the future');
});

test('retired ids, "doubt": no usable date, an unreadable recorded day, or a manual id is never ignored - and a missing recorded day still lets OLD data go', () => {
  const env = makeEnv();
  const D = (iso) => env.fake.D(iso);
  const undatedWarning = 'Retired id Old Checking (ACT-old), replaced by ACT-new, came back with no usable date, so it was NOT ignored.';

  ['', null, undefined, 'yesterday', 12345, new env.ctx.Date('not a date')].forEach((last) => {
    const r = judge(env, last);
    assert.strictEqual(r.ignore, false, 'not ignored: ' + String(last));
    assert.strictEqual(r.why, 'undated');
    assert.strictEqual(r.warning, undatedWarning);
  });
  const manual = judge(env, D('2026-10-26T15:00:00Z'), null, env.CONFIG.SETTINGS.MANUAL_ID_PREFIX + '0001');
  assert.strictEqual(manual.ignore, false, 'a manual id is typed by hand and never frozen');
  assert.strictEqual(manual.why, 'undated');

  const bad = judge(env, D('2026-10-26T15:00:00Z'), { last_data_on: 'soon' });
  assert.strictEqual(bad.ignore, false);
  assert.strictEqual(bad.why, 'bad-date');
  assert.strictEqual(
    bad.warning,
    'Retired id Old Checking (ACT-old), replaced by ACT-new, has a last_data_on I cannot read ("soon"; write it as yyyy-mm-dd), so it was NOT ignored.'
  );
  assert.strictEqual(judge(env, D('2026-10-26T15:00:00Z'), { last_data_on: '2026-02-31' }).why, 'bad-date', 'a day that does not exist');

  // Nothing recorded: old data (more than a day behind) is still ignored; fresh data is not.
  const none = judge(env, D('2026-10-26T15:00:00Z'), { last_data_on: '' });
  assert.strictEqual(none.ignore, true);
  assert.strictEqual(none.why, 'old');
  assert.strictEqual(none.warning, '');
  assert.strictEqual(judge(env, D('2026-11-28T14:00:00Z'), { last_data_on: '' }).ignore, false);

  // How the account is named in the warning.
  assert.strictEqual(judge(env, '', { account: '' }).warning, 'Retired id ACT-old, replaced by ACT-new, came back with no usable date, so it was NOT ignored.');
  assert.strictEqual(judge(env, '', { new_id: '' }).warning, 'Retired id Old Checking (ACT-old) came back with no usable date, so it was NOT ignored.');
  assert.strictEqual(judge(env, '', { account: '', new_id: '' }).warning, 'Retired id ACT-old came back with no usable date, so it was NOT ignored.');
});

test('retired ids: every decision is either "ignored, silently" or "not ignored, with a reason" - never one without the other', () => {
  const env = makeEnv();
  const D = (iso) => env.fake.D(iso);
  const days = ['2026-09-01T15:00:00Z', '2026-10-26T15:00:00Z', '2026-10-27T15:00:00Z', '2026-11-26T15:00:00Z', '2026-11-27T15:00:00Z', '2026-11-28T14:00:00Z', '2026-11-30T15:00:00Z'];
  const recorded = ['', '2026-10-26', '2026-11-26', 'soon', '2026-02-31'];
  const lasts = days.map(D).concat(['', null, 'text']);
  let ignored = 0;
  let kept = 0;
  lasts.forEach((last) => recorded.forEach((rec) => {
    const r = judge(env, last, { last_data_on: rec });
    assert.strictEqual(r.ignore, r.warning === '', 'last=' + String(last) + ' recorded="' + rec + '": ' + JSON.stringify(r));
    assert.ok(['frozen', 'old', 'newer', 'bad-date', 'current', 'future', 'undated'].indexOf(r.why) >= 0, r.why);
    if (r.ignore) ignored++; else kept++;
  }));
  assert.ok(ignored > 0 && kept > 0, 'both outcomes were reached: ' + ignored + ' ignored, ' + kept + ' kept');
});

// ============================================ retired ids: the backup copy ===

/** One backup line as the array the backup stores (one value per column). */
const backupLine = (env, fields) => env.CONFIG.RETIRED_IDS_COLUMNS.map((k) => (Object.prototype.hasOwnProperty.call(fields, k) ? fields[k] : ''));

/** Makes every write of the property `key` fail from now on. */
function failPropertyAlways(env, key) {
  const service = env.ctx.PropertiesService;
  const original = service.getScriptProperties;
  service.getScriptProperties = function () {
    const p = original.call(service);
    const set = p.setProperty;
    p.setProperty = function (k) {
      if (k === key) throw new Error('INJECTED FAILURE (property ' + key + ')');
      return set.apply(this, arguments);
    };
    return p;
  };
}

test('backup: a copy that is valid JSON but holds no list of lines is as good as none', () => {
  const env = makeEnv();
  const props = env.fake.state.props;
  props.RETIRED_IDS_BACKUP = '1';
  ['{"at":"x"}', '{"at":"x","lines":"nope"}', '{"at":"x","lines":{"0":1}}', 'null', '[]', '12', '"text"'].forEach((json) => {
    props.RETIRED_IDS_BACKUP_0 = json;
    assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null, json);
  });
  // The count itself can be unusable.
  props.RETIRED_IDS_BACKUP_0 = JSON.stringify({ at: 'x', lines: [backupLine(env, { old_id: 'ACT-x' })] });
  ['0', '', 'many'].forEach((count) => {
    props.RETIRED_IDS_BACKUP = count;
    assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null, 'count "' + count + '"');
  });
  delete props.RETIRED_IDS_BACKUP;
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null, 'no backup at all');
});

test('backup: what is read back - the time (or blank), and "no" switches a line off while anything else keeps it on', () => {
  const env = makeEnv();
  const props = env.fake.state.props;
  props.RETIRED_IDS_BACKUP = '1';
  props.RETIRED_IDS_BACKUP_0 = JSON.stringify({
    lines: [
      backupLine(env, { old_id: 'ACT-a', active: 'no' }),
      backupLine(env, { old_id: 'ACT-b', active: 'yes' }),
      backupLine(env, { old_id: 'ACT-c', active: '' }),
    ],
  });
  const back = env.ctx.readRetiredIdsBackup_();
  assert.strictEqual(back.at, '', 'no time was stored');
  same(back.lines.map((l) => [l.old_id, l.active]), [['ACT-a', false], ['ACT-b', true], ['ACT-c', true]]);

  props.RETIRED_IDS_BACKUP_0 = JSON.stringify({ at: '2026-12-02T16:52:52.000Z', lines: [backupLine(env, { old_id: 'ACT-a' })] });
  assert.strictEqual(env.ctx.readRetiredIdsBackup_().at, '2026-12-02T16:52:52.000Z');
});

test('backup: when the copy cannot be SAVED the update goes on, says so, and the tab is fine', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  failPropertyAlways(env, 'RETIRED_IDS_BACKUP_0');
  const fetched = env.ctx.fetchAndNormalizeSimpleFin_();
  assert.ok(
    fetched.retired.warnings.indexOf('The backup copy of the Retired ids could not be saved. The tab itself is fine.') >= 0,
    JSON.stringify(fetched.retired.warnings)
  );
  assert.strictEqual(F.retiredRows(env).length, 7, 'the tab was made all the same');
  assert.strictEqual(env.ctx.readRetiredIdsBackup_(), null, 'and there is no backup');
  assert.ok(env.fake.state.logs.some((l) => /The Retired ids backup could not be saved: INJECTED FAILURE/.test(l)), 'the reason is in the run log');

  // The helper itself: false, never an error.
  assert.strictEqual(env.ctx.writeRetiredIdsBackup_([], new env.ctx.Date()), false);
});

test('backup: a line you ADD by hand is written to the backup too - and when that save fails the update says so', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  failPropertyAlways(env, 'RETIRED_IDS_BACKUP_0');
  const result = env.ctx.recordRetiredIds_(
    [{ oldId: 'ACT-hand-added', newId: 'ACT-alpha-chk', name: 'Added by hand', lastData: env.fake.D('2026-11-30T12:00:00Z') }],
    new env.ctx.Date()
  );
  assert.strictEqual(result.added, 1);
  assert.ok(result.warnings.indexOf('The backup copy of the Retired ids could not be saved. The tab itself is fine.') >= 0, JSON.stringify(result.warnings));
  assert.strictEqual(F.retiredRows(env).filter((r) => r.old_id === 'ACT-hand-added').length, 1, 'the line is on the tab');
});

// ======================================== retired ids: the protection helper ===

test('protection: made once per description, warning only, put back if switched off; a sheet that refuses is logged and the update goes on', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const sheet = env.fake.sheet('Balance');
  const desc = 'Test tab - edit on purpose only';

  assert.strictEqual(env.ctx.protectWarningOnly_(sheet, desc), true);
  assert.strictEqual(sheet.getProtections().length, 1);
  assert.strictEqual(sheet.getProtections()[0].getDescription(), desc);
  assert.strictEqual(sheet.getProtections()[0].isWarningOnly(), true);

  assert.strictEqual(env.ctx.protectWarningOnly_(sheet, desc), true, 'asking again is fine');
  assert.strictEqual(sheet.getProtections().length, 1, 'and adds nothing');

  sheet.getProtections()[0].setWarningOnly(false);
  assert.strictEqual(env.ctx.protectWarningOnly_(sheet, desc), true);
  assert.strictEqual(sheet.getProtections().length, 1);
  assert.strictEqual(sheet.getProtections()[0].isWarningOnly(), true, 'switched back to "ask first, then let me edit"');

  assert.strictEqual(env.ctx.protectWarningOnly_(sheet, 'Another description'), true);
  assert.strictEqual(sheet.getProtections().length, 2, 'a different description is a different protection');

  const broken = { getName: () => 'Broken', getProtections: () => { throw new Error('no rights here'); } };
  assert.strictEqual(env.ctx.protectWarningOnly_(broken, desc), false);
  assert.ok(env.fake.state.logs.some((l) => /Could not protect the tab "Broken" \(ignored\): no rights here/.test(l)), env.fake.state.logs.join('\n'));
});

// ====================================================== the monthly email ===

test('monthly email recipient: the configured address (trimmed) beats the signed-in user, who beats the owner of the script; no answer is "no address"', () => {
  const env = makeEnv();
  const S = env.ctx.Session;
  const as = (active, effective) => {
    S.getActiveUser = () => ({ getEmail: () => active });
    S.getEffectiveUser = () => ({ getEmail: () => effective });
  };
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = '  owner@example.test ';
  as('active@example.test', 'effective@example.test');
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), 'owner@example.test');

  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = '';
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), 'active@example.test');
  as('', 'effective@example.test');
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), 'effective@example.test', 'the signed-in user has no address: the owner of the script is used');
  as(null, 'effective@example.test');
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), 'effective@example.test');
  as('', '');
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), '');
  as(undefined, undefined);
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), '');

  S.getActiveUser = () => { throw new Error('no scope'); };
  assert.strictEqual(env.ctx.monthlyReportRecipient_(), '', 'the lookup is not allowed');
  assert.ok(env.fake.state.logs.some((l) => /Could not look up the report recipient .*: no scope/.test(l)));
});

const build = (env, steps, freshness) =>
  env.ctx.buildMonthlyReport_(env.fake.D(NOW_ISO), steps, freshness, { tz: CHI, sheetName: 'Finance 7.0', sheetUrl: 'https://example.test/sheet', warnings: [] });
const okStep = (name) => ({ name, status: 'OK', detail: 'fine', quiet: false });
const acct = (n) => ({ label: 'Acc ' + n, institution: 'Bank', link: '', lastUpdated: null });
const count = (text, part) => text.split(part).length - 1;
const HIDDEN_NOTE = (n) => 'Also not updated, but unticked in include (not on the Dashboard): ' + n + '.';
const OK_HEADING_HTML = 'color:#137333">OK</p>';

test('monthly email: the "not updated but unticked" note sits in the OK part only when NOTHING is listed as not updated - in the text and in the HTML', () => {
  const env = makeEnv();

  // Nothing listed, no OK step, two hidden: the OK part exists just to carry the note.
  const a = build(env, [], { included: [], excluded: [{}, {}] });
  assert.ok(a.text.indexOf('\nOK\n') >= 0, a.text);
  assert.strictEqual(count(a.text, HIDDEN_NOTE(2)), 1, a.text);
  assert.ok(a.html.indexOf(OK_HEADING_HTML) >= 0, 'the OK heading is in the HTML too');
  assert.strictEqual(count(a.html, HIDDEN_NOTE(2)), 1);
  assert.ok(a.html.indexOf(HIDDEN_NOTE(2)) > a.html.indexOf(OK_HEADING_HTML), 'under the OK heading');

  // Something IS listed: the note belongs to that list, and with no OK step there is no OK part at all.
  const b = build(env, [], { included: [acct(1)], excluded: [{}, {}] });
  assert.strictEqual(b.text.indexOf('\nOK\n'), -1, b.text);
  assert.strictEqual(b.html.indexOf(OK_HEADING_HTML), -1, 'no OK heading in the HTML either');
  assert.strictEqual(count(b.text, HIDDEN_NOTE(2)), 1);
  assert.strictEqual(count(b.html, HIDDEN_NOTE(2)), 1);
  assert.ok(b.text.indexOf(HIDDEN_NOTE(2)) > b.text.indexOf('NOT UPDATED (1)'));
  assert.ok(b.html.indexOf(HIDDEN_NOTE(2)) > b.html.indexOf('NOT UPDATED (1)'));

  // Both: the OK part is there for its step, and the note is NOT said twice.
  const c = build(env, [okStep('Step one')], { included: [acct(1)], excluded: [{}] });
  assert.ok(c.text.indexOf('\nOK\n') >= 0 && c.html.indexOf(OK_HEADING_HTML) >= 0);
  assert.strictEqual(count(c.text, HIDDEN_NOTE(1)), 1, 'once in the text');
  assert.strictEqual(count(c.html, HIDDEN_NOTE(1)), 1, 'once in the HTML');

  // Nothing hidden, nothing listed, a step that worked: the OK part, and no note.
  const d = build(env, [okStep('Step one')], { included: [], excluded: [] });
  assert.ok(d.text.indexOf('\nOK\n') >= 0 && d.html.indexOf(OK_HEADING_HTML) >= 0);
  assert.strictEqual(d.text.indexOf('Also not updated'), -1);
  assert.strictEqual(d.html.indexOf('Also not updated'), -1);

  // Nothing at all to say: no OK part (the email still has its sign-off).
  const e = build(env, [], { included: [], excluded: [] });
  assert.strictEqual(e.text.indexOf('\nOK\n'), -1);
  assert.strictEqual(e.html.indexOf(OK_HEADING_HTML), -1);
  assert.ok(e.text.indexOf('Best regards,') >= 0);
});

// ================================================================ plumbing ===

test('next bridge id: one more than the HIGHEST number in use - in any order, across gaps, past 9, ignoring ids that are not numbered', () => {
  const env = makeEnv();
  const next = (ids) => env.ctx.nextBridgeId_(ids.map((id) => ({ id })));
  assert.strictEqual(env.ctx.nextBridgeId_([]), 'b1');
  assert.strictEqual(env.ctx.nextBridgeId_(null), 'b1');
  assert.strictEqual(env.ctx.nextBridgeId_(undefined), 'b1');
  assert.strictEqual(next(['b1']), 'b2');
  assert.strictEqual(next(['b1', 'b2', 'b3']), 'b4');
  assert.strictEqual(next(['b3', 'b1', 'b2']), 'b4', 'the highest is not the last');
  assert.strictEqual(next(['b2', 'b9', 'b4']), 'b10', 'the highest is in the middle');
  assert.strictEqual(next(['b1', 'b7']), 'b8', 'a gap is not refilled (b2 may still be in the stored URLs)');
  assert.strictEqual(next(['b9', 'b10']), 'b11', 'by number, not by alphabet');
  assert.strictEqual(next(['x', '', 'b2', 'bad']), 'b3', 'ids without a number are ignored');
  assert.strictEqual(env.ctx.nextBridgeId_([{}, { id: null }, { id: 'b5' }]), 'b6', 'a bridge with no id at all');
  assert.strictEqual(next(['b0']), 'b1');
});

test('column lookups: the FIRST column is index 0 (not "not found"), the last is found, and an unknown name or tab stops with a clear message', () => {
  const env = makeEnv();
  const C = env.CONFIG;
  [['BALANCE', C.BALANCE_COLUMNS], ['TRANSACTION', C.TRANSACTION_COLUMNS], ['SUBSCRIPTIONS', C.SUBSCRIPTIONS_COLUMNS]].forEach(([tab, cols]) => {
    assert.strictEqual(env.ctx.colIndexForTab_(tab, cols[0]), 0, tab + ' first column');
    cols.forEach((name, i) => assert.strictEqual(env.ctx.colIndexForTab_(tab, name), i, tab + ' ' + name));
  });
  assert.throws(() => env.ctx.colIndexForTab_('BALANCE', 'nope'), /Column "nope" not found in BALANCE/);
  assert.throws(() => env.ctx.colIndexForTab_('NOPE', 'date'), /No column list for tab key: NOPE/);

  C.ACCOUNTS_COLUMNS.forEach((col) => {
    assert.strictEqual(env.ctx.accountColIndex_(col.key), col.index, 'Accounts ' + col.key);
    assert.strictEqual(env.ctx.colIndexForTab_('ACCOUNTS', col.key), col.index);
  });
  assert.strictEqual(env.ctx.accountColIndex_(C.ACCOUNTS_COLUMNS[0].key), C.ACCOUNTS_COLUMNS[0].index, 'the first Accounts column');
  assert.throws(() => env.ctx.accountColIndex_('nope'), /Unknown Accounts column key: nope/);
});

test('interest rate display: a rate of 5% shows as 5%, whether it arrives as a number, a ratio, or text; text that is not a number is shown as typed', () => {
  const env = makeEnv();
  const f = (v) => env.ctx.formatAprPercent_(v);
  ['', null, undefined, '   '].forEach((v) => assert.strictEqual(f(v), '', 'blank: ' + JSON.stringify(v)));

  // Numbers: 0 to 1 is a ratio (what a Sheets percent cell holds), above 1 is already a percent.
  assert.strictEqual(f(0.05), '5%');
  assert.strictEqual(f(0.2), '20%');
  assert.strictEqual(f(0.125), '12.5%');
  assert.strictEqual(f(0.0525), '5.25%');
  assert.strictEqual(f(1), '100%', 'a ratio of exactly 1 is 100%');
  assert.strictEqual(f(5), '5%');
  assert.strictEqual(f(24.99), '24.99%');
  assert.strictEqual(f(10), '10%');
  assert.strictEqual(f(100), '100%');
  assert.strictEqual(f(0), '0%');
  assert.strictEqual(f(-3), '-3%');

  // Text goes through the same rules, unless it already says it is a percent.
  assert.strictEqual(f('5'), '5%');
  assert.strictEqual(f('0.2'), '20%');
  assert.strictEqual(f(' 7.5 '), '7.5%');
  assert.strictEqual(f('1'), '100%');
  assert.strictEqual(f('0'), '0%');
  assert.strictEqual(f('5%'), '5%', 'already a percent: left as typed');
  assert.strictEqual(f('about 5 %'), 'about 5 %');
  assert.strictEqual(f(' n/a '), 'n/a');
  assert.strictEqual(f('variable'), 'variable');
});
