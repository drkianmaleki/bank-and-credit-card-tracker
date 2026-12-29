'use strict';
/**
 * The automatic monthly job (day 28, 08:00) and the trigger that starts it.
 *
 * The job runs with nobody there: no questions, no pop-ups, no one to notice a
 * missing email. So what matters is that it
 *   - does the same data work as a manual update (accounts, balance history),
 *   - never asks, never merges, never rebuilds the Dashboard,
 *   - isolates failures: one broken step must not stop the others,
 *   - never throws (a crash would produce Google's own failure mail instead of
 *     the report, or nothing),
 *   - tells Jude the truth in the subject line and the body, and
 *   - leaves what needs a look on the Update log tab, because an email can fail.
 *
 * Everything here is made up: bridge.test, bridge2.test, testuser/testpass.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('monthly-job');

const DASH = String.fromCharCode(0x2014);
const BULLET = String.fromCharCode(0x2022);
const CHI = 'America/Chicago';
const SECRETS = ['testuser', 'testpass'];
const subject = (verdict, date) => '[Finance] Monthly update: ' + verdict + ' ' + DASH + ' ' + (date || '2026-11-28');

/** Every account the bridge returns has data from today. */
const allToday = (env) => (b) => b.accounts.forEach((a) => { a['balance-date'] = env.fake.epoch('2026-11-28T10:00:00Z'); });

/** Fails with the first line that differs, instead of printing two huge texts. */
function sameText(actual, expected, message) {
  if (actual === expected) return;
  const a = actual.split('\n');
  const e = expected.split('\n');
  for (let i = 0; i < Math.max(a.length, e.length); i++) {
    if (a[i] !== e[i]) assert.fail((message || 'differs') + ' - first difference on line ' + (i + 1) + ':\n  got:      ' + String(a[i]).slice(0, 200) + '\n  expected: ' + String(e[i]).slice(0, 200));
  }
}

/** No credential anywhere a person or a log could read it. */
function noSecretAnywhere(env) {
  const s = env.fake.state;
  const text = JSON.stringify([s.mails, s.logs, s.alerts, s.toasts, F.updateLogRows(env)]);
  SECRETS.forEach((secret) => assert.ok(text.indexOf(secret) < 0, 'credential "' + secret + '" found in what was shown or logged'));
}

// ================================================================ a normal month ===

test('a healthy month: one email, subject OK, the steps in order, nothing asked, nothing in the Update log', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.runMonthlyMaintenance();
  const s = env.fake.state;
  assert.strictEqual(s.mails.length, 1);
  assert.strictEqual(s.mails[0].to, env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO);
  assert.strictEqual(s.mails[0].subject, subject('OK'));
  const lines = [
    BULLET + ' Bridges reachable: 1 of 1 (b1: 4 accounts)',
    BULLET + ' Accounts refreshed from the bridges: 4 (0 new)',
    BULLET + ' Accounts with current data: 4 of 4',
    BULLET + ' Balance snapshots written: 4 added, 0 updated',
    BULLET + ' Old balances archived: none due',
    BULLET + ' Old transactions archived: none due',
  ];
  let at = s.mails[0].body.indexOf('\nOK\n');
  assert.ok(at > 0, s.mails[0].body);
  lines.forEach((line) => {
    const i = s.mails[0].body.indexOf(line, at);
    assert.ok(i >= at, 'missing or out of order: ' + line + '\n' + s.mails[0].body);
    at = i;
  });
  assert.ok(!/NOT UPDATED|ERRORS|WARNINGS/.test(s.mails[0].body), 'no problem sections');
  assert.ok(s.mails[0].body.indexOf('Hello Jude,') === 0, 'the greeting comes first');
  assert.ok(/Run started 2026-11-28 08:00 CST$/.test(s.mails[0].body), 'and the start time last');
  same([s.alerts.length, s.toasts.length, s.prompts.length], [0, 0, 0], 'nothing asked, nothing shown');
  assert.strictEqual(env.fake.sheet('Update log'), undefined, 'no Update log tab: nothing needed a look');
  noSecretAnywhere(env);
});

test('the Accounts and Balance tabs end up exactly as after a manual update with the same data', () => {
  const run = (how) => {
    const env = makeEnv();
    F.seedHousehold(env, { body: allToday(env) });
    how(env);
    return env;
  };
  const manual = run((e) => e.ctx.runBridgeUpdate_('t'));
  const monthly = run((e) => e.ctx.runMonthlyMaintenance());
  sameText(tabState(monthly, ['Accounts', 'Balance']), tabState(manual, ['Accounts', 'Balance']), 'monthly vs manual');
});

test('what the monthly job does NOT do: import transactions, rebuild the Dashboard, update the baseline', () => {
  // CHARACTERISATION. Transactions come from a manual update; the Dashboard is
  // rebuilt by Finance > Update everything ("update first, then look"); the
  // baseline the unknown-account check compares against moves only when a person
  // has seen the result. Changing any of these is a decision, not a fix.
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  const before = tabState(env, ['Dashboard', 'Transaction']);
  const baseline = JSON.stringify(Object.keys(env.fake.state.props).filter((k) => k.indexOf('ACCOUNTS_BASELINE') === 0));
  env.ctx.runMonthlyMaintenance();
  sameText(tabState(env, ['Dashboard', 'Transaction']), before, 'Dashboard and Transaction tabs');
  assert.strictEqual(JSON.stringify(Object.keys(env.fake.state.props).filter((k) => k.indexOf('ACCOUNTS_BASELINE') === 0)), baseline, 'no baseline written');
  assert.deepStrictEqual(Object.keys(F.transactionsById(env)), ['TRN-old'], 'the bridge\'s three transactions were not imported');
});

test('the monthly job never asks and never merges: two rows that look like one account stay two', () => {
  const env = makeEnv();
  const accounts = F.HOUSEHOLD.concat([
    { account_id: 'ACT-old', nickname: 'Old Card', type: 'Credit card', person: 'Jude', include: true, balance: -5, institution: 'Delta Bank', account_name: 'OLD CARD (7777)', at: '2026-08-16T15:00:00Z' },
  ]);
  F.seedHousehold(env, {
    accounts,
    body: (b) => {
      allToday(env)(b);
      b.accounts.push(F.rawAccount(env, 'ACT-new', 'OLD CARD (7777)', 'Delta Bank', -9, '2026-11-28T10:00:00Z'));
    },
  });
  env.ctx.runMonthlyMaintenance();
  const rows = F.accountsById(env);
  assert.ok(rows['ACT-old'] && rows['ACT-new'], 'both rows are still there');
  assert.strictEqual(rows['ACT-new'].nickname, '', 'the newcomer has no name yet');
  same([env.fake.state.alerts.length, env.fake.state.prompts.length], [0, 0], 'no question');
  assert.strictEqual(env.fake.sheet('Retired ids').getLastRow() > 1, true, 'only the seed lines are on the Retired ids tab');
  assert.ok(F.retiredRows(env).every((r) => r.old_id !== 'ACT-old'), 'and ACT-old was not retired');
});

test('run from a trigger there is no screen: the job must never ask for the UI', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.SpreadsheetApp.getUi = () => {
    throw new Error('Cannot call SpreadsheetApp.getUi() from this context.');
  };
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails[0].subject, subject('OK'), env.fake.state.mails[0].body);
});

// ================================================================== bridge trouble ===

test('one of two bridges is down: the other one is still written, the subject says FAILED, the cause is on the Update log once', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], (host) =>
    host === 'bridge.test' ? { code: 200, body: F.householdBody(env) } : { code: 500, body: 'boom' });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('FAILED, 1 account not updated'));
  assert.ok(mail.body.indexOf('ERRORS\n' + BULLET + ' Bridge health: 1 of 2 bridge(s) unreachable:') >= 0, mail.body);
  assert.ok(mail.body.indexOf('FAILED  b2 bridge2.test - SimpleFIN request failed (HTTP 500). boom') >= 0, mail.body);
  assert.ok(mail.body.indexOf(BULLET + ' Bridges reachable: 1 of 2 (b1: 4 accounts, b2: unreachable)') >= 0, 'the good bridge is reported as reached');
  assert.ok(mail.body.indexOf(BULLET + ' Balance snapshots written: 3 added, 0 updated, 1 skipped (not updated)') >= 0, 'and its data was written');
  const errors = F.updateLogRows(env).filter((r) => r.level === 'error');
  assert.strictEqual(errors.length, 1);
  assert.ok(/^Bridge health: 1 of 2 bridge\(s\) unreachable/.test(errors[0].message));
  noSecretAnywhere(env);
});

test('every bridge is down: nothing is written, the cause is explained once, the not-updated list still comes from the Accounts tab', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.seedBridges(env, ['bridge.test'], () => ({ code: 403, body: 'Forbidden' }));
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  env.ctx.runMonthlyMaintenance();
  sameText(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before, 'data tabs');
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('FAILED, 1 account not updated'));
  assert.ok(mail.body.indexOf(BULLET + ' Gamma Card -- Aug 16, 2026 -- Gamma Bank') >= 0, 'the stale account is listed');
  assert.ok(/ERRORS\n. Bridges reachable: All 1 institution bridge\(s\) failed\. Nothing was written\./.test(mail.body), mail.body);
  assert.ok(mail.body.indexOf('(HTTP 403)') >= 0, 'with the reason');
  ['Bridge health', 'Accounts refreshed from the bridges', 'Balance snapshots written'].forEach((step) => {
    assert.ok(mail.body.indexOf(BULLET + ' ' + step + ': Skipped: the bridges could not be fetched.') >= 0, step + ' is reported as skipped');
  });
  assert.ok(mail.body.indexOf(BULLET + ' Old balances archived: none due') >= 0, 'the archive steps do not need the bridges and still ran');
  const log = F.updateLogRows(env);
  assert.strictEqual(log.length, 1, 'one row: the cause, not the steps that were skipped because of it');
  same([log[0].run, log[0].level], ['monthly', 'error']);
  noSecretAnywhere(env);
});

// ======================================================================= tab damage ===

test('a damaged workbook: each missing tab fails only the steps that need it, and the report still goes out', () => {
  const cases = [
    {
      tab: 'Balance',
      failed: ['Balance snapshots written', 'Old balances archived'],
      ok: ['Bridges reachable', 'Accounts refreshed from the bridges', 'Accounts with current data', 'Old transactions archived'],
      subject: 'FAILED, 1 account not updated',
    },
    {
      tab: 'Transaction',
      failed: ['Old transactions archived'],
      ok: ['Bridges reachable', 'Accounts refreshed from the bridges', 'Accounts with current data', 'Balance snapshots written', 'Old balances archived'],
      subject: 'FAILED, 1 account not updated',
    },
    {
      tab: 'Accounts',
      failed: ['Accounts refreshed from the bridges', 'Accounts with current data'],
      ok: ['Bridges reachable', 'Balance snapshots written', 'Old balances archived', 'Old transactions archived'],
      subject: 'FAILED', // without the Accounts tab there is no list of what is not updated
    },
  ];
  cases.forEach((c) => {
    const env = makeEnv();
    F.seedHousehold(env);
    delete env.fake.state.sheets[c.tab];
    assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance(), c.tab);
    const mail = env.fake.state.mails[0];
    assert.strictEqual(mail.subject, subject(c.subject), c.tab);
    const errors = mail.body.slice(mail.body.indexOf('ERRORS\n'), mail.body.indexOf('\nOK\n'));
    c.failed.forEach((step) => assert.ok(errors.indexOf(BULLET + ' ' + step + ': Required tab not found: "' + c.tab + '"') >= 0, c.tab + ': ' + step + ' should have failed\n' + mail.body));
    const okPart = mail.body.slice(mail.body.indexOf('\nOK\n'));
    c.ok.forEach((step) => assert.ok(okPart.indexOf(BULLET + ' ' + step + ':') >= 0, c.tab + ': ' + step + ' should have worked\n' + mail.body));
    assert.strictEqual(F.updateLogRows(env).filter((r) => r.level === 'error').length, c.failed.length, c.tab + ': one Update log row per failed step');
  });
});

test('all three data tabs missing at once: still no exception, still an email, every step reported', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  ['Accounts', 'Balance', 'Transaction'].forEach((t) => delete env.fake.state.sheets[t]);
  assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance());
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('FAILED'));
  assert.ok(mail.body.indexOf(BULLET + ' Bridges reachable: 1 of 1 (b1: 4 accounts)') >= 0, 'the bridge itself was fine');
});

test('a step that throws something that is not an Error is still reported, in its own words', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.archiveOldTransactions_ = () => {
    throw 'plain text, not an Error'; // eslint-disable-line no-throw-literal
  };
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('FAILED'));
  assert.ok(mail.body.indexOf(BULLET + ' Old transactions archived: plain text, not an Error') >= 0, mail.body);
});

// ================================================================ the email itself ===

test('email recipient: the configured address; a blank one falls back to the signed-in user', () => {
  let env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = 'owner@example.test';
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails[0].to, 'owner@example.test');

  env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = '   ';
  env.fake.setSessionEmail('signed-in@example.test');
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails[0].to, 'signed-in@example.test', 'a blank (spaces only) setting counts as not set');
});

test('no recipient anywhere (and the user lookup is not allowed): no email, the data is still written, the run log says why', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = '';
  env.ctx.runMonthlyMaintenance(); // the lookup throws by default, as without the userinfo.email scope
  assert.strictEqual(env.fake.state.mails.length, 0);
  const logs = env.fake.state.logs.join('\n');
  assert.ok(/Could not look up the report recipient/.test(logs), logs);
  assert.ok(/Monthly job email skipped: no recipient email available\./.test(logs), logs);
  assert.ok(F.balanceLines(env).indexOf('2026-11-28|ACT-alpha-chk|1250.5') >= 0, 'the balance snapshot was written regardless');
});

test('known gap: a report that cannot be sent leaves a trace only in the run log (7 days), not on the Update log tab', () => {
  // CHARACTERISATION. Errors and warnings are on the Update log tab BEFORE the
  // mail is tried, so those survive. That the mail itself failed does not.
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.MailApp.sendEmail = () => {
    throw new Error('Service invoked too many times for one day: email.');
  };
  assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance());
  assert.ok(env.fake.state.logs.some((l) => /Monthly job email failed: Service invoked too many times for one day: email\./.test(l)));
  assert.strictEqual(env.fake.sheet('Update log'), undefined, 'nothing on the Update log tab about it');
  assert.ok(F.balanceLines(env).indexOf('2026-11-28|ACT-alpha-chk|1250.5') >= 0, 'the data was written first');
});

test('email switched off in Config: no mail, no lookup, the job still does its work', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_ENABLED = false;
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails.length, 0);
  assert.ok(!env.fake.state.logs.some((l) => /recipient/.test(l)), 'nothing about a recipient');
  assert.ok(F.balanceLines(env).indexOf('2026-11-28|ACT-alpha-chk|1250.5') >= 0);
});

test('the job never throws - not even with no spreadsheet at all; the only casualty is the email, and the run log says so', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.SpreadsheetApp.getActiveSpreadsheet = () => null;
  assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance());
  assert.strictEqual(env.fake.state.mails.length, 0);
  assert.ok(env.fake.state.logs.some((l) => /Monthly job report email failed \(data was still written\)/.test(l)));
  assert.ok(env.fake.state.logs.some((l) => /Monthly maintenance finished\./.test(l)), 'and it ran to the end');
});

test('a report that cannot even be built is caught: data written, run log says so', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  env.ctx.buildMonthlyReport_ = () => {
    throw new Error('layout bug');
  };
  assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance());
  assert.strictEqual(env.fake.state.mails.length, 0);
  assert.ok(env.fake.state.logs.some((l) => /Monthly job report email failed \(data was still written\): layout bug/.test(l)));
});

// ===================================================================== what it says ===

const STALE_ACCOUNTS = [
  { account_id: 'ACT-z1', nickname: 'Zed <b>Card</b> & "Co"', type: 'Credit card', person: 'Jude', include: true, balance: -1, institution: 'Zeta Bank', account_name: 'CARD (1000)', at: '2026-08-16T15:00:00Z', link: 'zeta.example/login?a=1&b="2"' },
  { account_id: 'ACT-a1', nickname: 'Able Savings', type: 'Savings', person: 'Jude', include: true, balance: 5, institution: 'Able Bank', account_name: 'SAVINGS (2000)', at: '2026-10-01T15:00:00Z', link: 'https://able.example/' },
  { account_id: 'ACT-a2', nickname: 'Able Checking', type: 'Checking', person: 'Jude', include: true, balance: 6, institution: 'Able Bank', account_name: 'CHECKING (3000)', at: '2026-09-01T15:00:00Z' },
  { account_id: 'ACT-h1', nickname: 'Hidden Old', type: 'Checking', person: 'Jude', include: false, balance: 7, institution: 'Hidden Bank', account_name: 'CHECKING (4000)', at: '2026-01-01T15:00:00Z' },
];

test('NOT UPDATED: grouped by bank then name, with the date; unticked accounts only as a count; subject counts only the listed ones', () => {
  const env = makeEnv();
  F.seedHousehold(env, { accounts: STALE_ACCOUNTS, body: (b) => { b.accounts.length = 0; } });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('3 accounts not updated'));
  const lines = [
    'NOT UPDATED (3)',
    'The bridges have no current data for these. Open each one yourself.',
    BULLET + ' Able Checking -- Sep 1, 2026 -- Able Bank',
    BULLET + ' Able Savings -- Oct 1, 2026 -- Able Bank',
    BULLET + ' Zed <b>Card</b> & "Co" -- Aug 16, 2026 -- Zeta Bank',
    'Also not updated, but unticked in include (not on the Dashboard): 1.',
  ];
  let at = 0;
  lines.forEach((line) => {
    const i = mail.body.indexOf(line, at);
    assert.ok(i >= at, 'missing or out of order: ' + line + '\n' + mail.body);
    at = i;
  });
  assert.ok(mail.body.indexOf('Hidden Old') < 0, 'an unticked account is not named');
});

test('HTML part: names and links come from the sheet and are never markup', () => {
  const env = makeEnv();
  F.seedHousehold(env, { accounts: STALE_ACCOUNTS, body: (b) => { b.accounts.length = 0; } });
  env.ctx.runMonthlyMaintenance();
  const html = env.fake.state.mails[0].htmlBody;
  assert.ok(html.indexOf('<strong>Zed &lt;b&gt;Card&lt;/b&gt; &amp; &quot;Co&quot;</strong>') >= 0, html);
  assert.ok(html.indexOf('<b>Card</b>') < 0, 'no raw tag from the sheet');
  assert.ok(html.indexOf('<a href="https://zeta.example/login?a=1&amp;b=&quot;2&quot;"><strong>Zed') >= 0, 'a link without a scheme gets https:// and is escaped:\n' + html);
  assert.ok(html.indexOf('<a href="https://able.example/"><strong>Able Savings</strong></a>') >= 0, 'a full link stays as it is');
  assert.ok(html.indexOf('<strong>Able Checking</strong>') >= 0 && html.indexOf('<strong>Able Checking</strong></a>') < 0, 'no link, no anchor');
  assert.ok(/NOT UPDATED \(3\)<\/p>/.test(html));
});

test('an unticked account that is not updated does not turn the subject into a warning, and is counted in the OK part when nothing else is stale', () => {
  const env = makeEnv();
  const accounts = F.HOUSEHOLD.slice(0, 4).map((a) => Object.assign({}, a, { include: a.account_id === 'ACT-gamma-card' ? false : a.include }));
  F.seedHousehold(env, { accounts });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK'), 'the only account that is not updated is not on the Dashboard');
  assert.ok(mail.body.indexOf('Also not updated, but unticked in include (not on the Dashboard): 1.') > mail.body.indexOf('\nOK\n'), mail.body);
});

// ============================================================ the report, as a table ===

const NOW_ISO = '2026-11-28T14:00:00Z';
function build(env, steps, freshness, warnings, sheetName) {
  return env.ctx.buildMonthlyReport_(env.fake.D(NOW_ISO), steps, freshness, {
    tz: CHI,
    sheetName: sheetName || 'Finance 7.0',
    sheetUrl: 'https://example.test/sheet',
    warnings: warnings || [],
  });
}
const ok = (name, detail, quiet) => ({ name, status: 'OK', detail: detail || '', quiet: !!quiet });
const bad = (name, detail) => ({ name, status: 'FAILED', detail });
const stale = (n) => ({ included: Array.from({ length: n }, (_, i) => ({ label: 'Acc ' + i, institution: 'Bank', link: '', lastUpdated: null })), excluded: [] });

test('report subject: OK | N account(s) not updated | FAILED - and what is added to each', () => {
  const env = makeEnv();
  const steps = [ok('Step one', 'fine')];
  const subj = (r) => r.subject.replace('[Finance] Monthly update: ', '').replace(' ' + DASH + ' 2026-11-28', '');
  const table = [
    [build(env, steps, stale(0)), 'OK'],
    [build(env, steps, stale(1)), '1 account not updated'],
    [build(env, steps, stale(3)), '3 accounts not updated'],
    [build(env, steps, stale(0), ['w1']), 'OK, 1 warning'],
    [build(env, steps, stale(0), ['w1', 'w2']), 'OK, 2 warnings'],
    [build(env, steps, stale(2), ['w1', 'w2']), '2 accounts not updated, 2 warnings'],
    [build(env, steps.concat([bad('Step two', 'x')]), stale(0)), 'FAILED'],
    [build(env, steps.concat([bad('Step two', 'x')]), stale(1)), 'FAILED, 1 account not updated'],
    [build(env, steps.concat([bad('Step two', 'x')]), stale(0), ['w1']), 'FAILED'],
    [build(env, steps.concat([bad('Step two', 'x')]), null), 'FAILED'],
  ];
  table.forEach((row, i) => assert.strictEqual(subj(row[0]), row[1], 'row ' + i));
});

test('report body: sections in a fixed order, a quiet step only when it fails, long details indented, empty sections left out', () => {
  const env = makeEnv();
  const steps = [ok('Quiet one', 'never listed', true), ok('Loud one', 'listed'), bad('Quiet one failing', 'line 1\nline 2')];
  steps[2].quiet = true;
  const r = build(env, steps, stale(1), ['careful']);
  const order = ['NOT UPDATED (1)', 'ERRORS', 'WARNINGS (1)', '\nOK\n', 'Best regards,'].map((s) => r.text.indexOf(s));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), 'order: ' + JSON.stringify(order) + '\n' + r.text);
  assert.ok(r.text.indexOf('Quiet one: never listed') < 0, 'a quiet step that worked is not listed');
  assert.ok(r.text.indexOf(BULLET + ' Quiet one failing: line 1\n    line 2') >= 0, 'a failing quiet step is, with its lines indented:\n' + r.text);
  assert.ok(r.html.indexOf('<li><strong>Quiet one failing:</strong> line 1<br>line 2</li>') >= 0, r.html);
  const clean = build(env, [ok('A', 'x')], stale(0));
  assert.ok(!/NOT UPDATED|ERRORS|WARNINGS/.test(clean.text) && !/NOT UPDATED|ERRORS|WARNINGS/.test(clean.html), 'sections with nothing in them are not shown');
});

test('report body: no steps and nothing wrong still reads as a complete email', () => {
  const env = makeEnv();
  const r = build(env, [], stale(0));
  assert.strictEqual(r.subject, subject('OK'));
  assert.ok(/Best regards,\nFinance 7\.0\nhttps:\/\/example\.test\/sheet\n\nRun started 2026-11-28 08:00 CST$/.test(r.text), r.text);
});

test('report body: the greeting and the opening line are optional, and the sheet name and link are escaped in the HTML', () => {
  const env = makeEnv();
  env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_GREETING = '';
  env.CONFIG.MONTHLY_EMAIL_LINES.length = 0;
  const r = build(env, [ok('A', 'x')], stale(0), [], 'A&B <Finance>');
  assert.ok(r.text.indexOf('OK\n') === 0, 'with neither, the first thing is the first section:\n' + r.text);
  assert.ok(r.html.indexOf('>A&amp;B &lt;Finance&gt;</a>') > 0, r.html);
  assert.ok(r.html.indexOf('<Finance>') < 0);
});

// ================================================================ the trigger and menus ===

test('trigger: installing creates ONE monthly trigger - day 28, 08:00, the public handler - and says so', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const res = env.ctx.installMonthlyMaintenanceTrigger_();
  assert.strictEqual(res.installed, true);
  assert.strictEqual(res.message, 'Monthly trigger installed for day 28 at hour 8 (America/Chicago).');
  const t = env.fake.state.triggers;
  assert.strictEqual(t.length, 1);
  same([t[0].handler, t[0].kind, t[0].day, t[0].hour], ['runMonthlyMaintenance', 'monthly', 28, 8]);
});

test('trigger: the handler is a real function with no trailing underscore (an underscore made the job silently never run)', () => {
  const env = makeEnv();
  const name = env.run('MONTHLY_MAINTENANCE_HANDLER_');
  assert.strictEqual(typeof env.ctx[name], 'function', 'the trigger would call a function that does not exist');
  assert.ok(!/_$/.test(name), 'Apps Script treats a name ending in _ as private and cannot start it from a trigger');
  assert.strictEqual(name, 'runMonthlyMaintenance');
});

test('trigger: installing again replaces it - no duplicates - and clears the old misnamed handler, but not anyone else\'s trigger', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.fake.addTrigger('runMonthlyMaintenance_', 28, 8); // the old, broken name
  env.fake.addTrigger('someOtherFunction', 1, 3);
  env.ctx.installMonthlyMaintenanceTrigger_();
  env.ctx.installMonthlyMaintenanceTrigger_();
  same(env.fake.state.triggers.map((t) => t.handler).sort(), ['runMonthlyMaintenance', 'someOtherFunction']);
});

test('trigger: the status check says what is there - none, one, duplicates, only the old name, both', () => {
  const env = makeEnv();
  const check = () => env.ctx.checkMonthlyMaintenanceTrigger_();
  let r = check();
  same([r.installed, r.count], [false, 0]);
  assert.strictEqual(r.message, 'No working monthly maintenance trigger found. Use Setup > Install monthly balance trigger.');

  env.fake.addTrigger('runMonthlyMaintenance_', 28, 8);
  r = check();
  assert.strictEqual(r.installed, false, 'the old name can never run, so it does not count');
  assert.ok(/WARNING: 1 OLD trigger\(s\) for runMonthlyMaintenance_ are still installed\./.test(r.message), r.message);

  env.fake.addTrigger('runMonthlyMaintenance', 28, 8);
  r = check();
  same([r.installed, r.count], [true, 1]);
  assert.ok(r.message.indexOf('1 trigger(s) for runMonthlyMaintenance (day 28).') === 0 && /stale trigger\(s\) for the old underscore handler/.test(r.message), r.message);

  env.fake.addTrigger('runMonthlyMaintenance', 28, 8);
  r = check();
  assert.strictEqual(r.count, 2);
  assert.ok(/Consider removing duplicates/.test(r.message), r.message);
});

test('trigger: removing deletes both names and nothing else, and counts them', () => {
  const env = makeEnv();
  env.fake.addTrigger('runMonthlyMaintenance', 28, 8);
  env.fake.addTrigger('runMonthlyMaintenance_', 28, 8);
  env.fake.addTrigger('someOtherFunction', 1, 3);
  assert.strictEqual(env.ctx.removeMonthlyMaintenanceTrigger_(), 2);
  same(env.fake.state.triggers.map((t) => t.handler), ['someOtherFunction']);
  assert.strictEqual(env.ctx.removeMonthlyMaintenanceTrigger_(), 0);
});

test('trigger menu items show the result in a dialog, and a failure in a readable one', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.menuInstallMonthlyTrigger();
  env.ctx.menuCheckMonthlyTrigger();
  const alerts = env.fake.state.alerts;
  same([alerts[0].title, alerts[0].message], ['Monthly trigger', 'Monthly trigger installed for day 28 at hour 8 (America/Chicago).']);
  same([alerts[1].title, alerts[1].message], ['Monthly trigger', '1 trigger(s) for runMonthlyMaintenance (day 28).']);
  env.ctx.ScriptApp.getProjectTriggers = () => {
    throw new Error('Authorization is required to perform that action.');
  };
  env.ctx.menuCheckMonthlyTrigger();
  same([alerts[2].title, alerts[2].message], ['Check trigger failed', 'Authorization is required to perform that action.']);
});

test('menus: every menu item points at a function that exists and could be started from the menu', () => {
  const env = makeEnv();
  env.ctx.onOpen();
  const menus = env.fake.state.menus;
  same(menus.map((m) => m.name), ['Finance', 'Plot']);
  const handlers = [];
  const walk = (items) => items.forEach((it) => (it.type === 'submenu' ? walk(it.items) : it.type === 'item' ? handlers.push(it.fn) : null));
  menus.forEach((m) => walk(m.items));
  assert.ok(handlers.length >= 15, 'found only ' + handlers.length + ' menu items - the walk through the submenus is broken');
  handlers.forEach((fn) => {
    assert.strictEqual(typeof env.ctx[fn], 'function', 'menu item points at "' + fn + '", which does not exist');
    assert.ok(!/_$/.test(fn), '"' + fn + '" ends in an underscore: Apps Script cannot start it from a menu');
  });
  assert.strictEqual(new Set(handlers).size, handlers.length, 'no two items start the same function by mistake');
});
