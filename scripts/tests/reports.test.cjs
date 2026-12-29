'use strict';
/**
 * The report files: the short and the full report as two PDFs in Google Drive,
 * made by "Update everything (report)" and by the monthly job.
 *
 * WHAT MUST STAY TRUE
 *   - The files say what the pop-up says (the very same texts), every line of
 *     it, escaped: a bank's account name can never become markup.
 *   - Nothing in Drive is ever replaced or deleted. An older report only MOVES,
 *     to Reports/Archive/YYYY-MM (the month in its own name). A file that is
 *     not ours is not touched.
 *   - A report never fails an update. If Drive or the PDF maker fails, the
 *     update still counts as done, and the dialog (or the monthly email and
 *     the Update log) says the report was not saved, and why.
 *   - "Update everything (no report)" is what it always was: no file, no Drive.
 *   - The monthly job runs the account checks (new, renamed and missing
 *     accounts), shows them in its email, attaches the two PDFs - and still
 *     never asks, never merges and never moves the record a manual update leaves.
 *   - The monthly email always goes out.
 *
 * WHAT CANNOT BE TESTED HERE: how Google's PDF converter lays the page out, and
 * how Gmail shows the attachments. See TESTING.md.
 *
 * Everything here is made up: bridge.test, bridge2.test, testuser/testpass.
 */

const assert = require('assert');
const { suite, makeEnv, same, throwsMatching, tabState } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('reports');

const DASH = String.fromCharCode(0x2014);
const BULLET = String.fromCharCode(0x2022);
const ARROW = String.fromCharCode(0x2192);
const SECRETS = ['testuser', 'testpass'];
const SAVED_LINE = 'Report saved in Finance / Reports (a short and a full PDF).';
const R = 'Finance/Reports/';
const TABS = ['Accounts', 'Balance', 'Transaction', 'Dashboard', 'Retired ids'];

const subject = (verdict, date) => '[Finance] Monthly update: ' + verdict + ' ' + DASH + ' ' + (date || '2026-11-28');

// ------------------------------------------------------------------ helpers ---

/** Every account the bridge returns has data from today. */
const allToday = (env) => (b) => b.accounts.forEach((a) => { a['balance-date'] = env.fake.epoch('2026-11-28T10:00:00Z'); });

/** The household with fresh data everywhere, one working bridge, and the archives stubbed. */
function household(env, body) {
  F.seedHousehold(env, { body: body || allToday(env) });
  F.stubArchives(env);
  return env;
}

/** One account the household does not know: a bridge row with no nickname. */
const withMystery = (env) => (b) => {
  allToday(env)(b);
  b.accounts.push(F.rawAccount(env, 'ACT-unknown', 'MYSTERY (9999)', 'Zeta Bank', 5, '2026-11-28T09:00:00Z'));
};

/** A new account, a renamed account and an old one: every block of the pop-up has something to say. */
function richHousehold(env) {
  return household(env, (b) => {
    allToday(env)(b);
    b.accounts[3]['balance-date'] = env.fake.epoch('2026-08-16T15:00:00Z');
    b.accounts[0].name = 'CHK PLUS (1111)';
    b.accounts.push(F.rawAccount(env, 'ACT-unknown', 'MYSTERY (9999)', 'Zeta Bank', 5, '2026-11-28T09:00:00Z'));
  });
}

/** Your row of an account, plus the same account under a new id: "same account, new id". */
function pairHousehold(env) {
  const accounts = F.HOUSEHOLD.concat([
    { account_id: 'ACT-old', nickname: 'Old Card', type: 'Credit card', person: 'Jude', include: true, balance: -5,
      institution: 'Delta Bank', account_name: 'OLD CARD (7777)', at: '2026-08-16T15:00:00Z' },
  ]);
  F.seedHousehold(env, {
    accounts,
    body: (b) => {
      allToday(env)(b);
      b.accounts.push(F.rawAccount(env, 'ACT-new', 'OLD CARD (7777)', 'Delta Bank', -9, '2026-11-28T10:00:00Z'));
    },
  });
  F.stubArchives(env);
  return env;
}

/**
 * The page a stand-in PDF was made from, as plain lines: tags gone, entities
 * decoded, empty lines dropped.
 */
function htmlLines(html) {
  return html
    .slice(html.indexOf('<body'))
    .replace(/<\/(p|div)>|<hr>|<br>/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** What a report says: the page's lines without its title, its date line and its footer. */
const reportLines = (html) => htmlLines(html).slice(2, -1);

/** The lines of a text, trimmed, empty ones dropped. */
const linesOf = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

/** One stored file by its path, or a failure that says which. */
function stored(env, path) {
  const found = env.fake.drive.files().filter((f) => f.path === path);
  assert.strictEqual(found.length, 1, path + ' is stored ' + found.length + ' time(s); the tree:\n' + env.fake.drive.tree().join('\n'));
  return found[0];
}

/** A pair of report files for the minute `iso` (UTC), with a text of its own. */
function pair(env, iso, label, kind) {
  return env.ctx.makeReportPdfs_({
    kind: kind || 'Update',
    runLabel: 'Update everything',
    now: env.fake.D(iso),
    tz: env.fake.tz,
    sheetName: 'Finance 7.0',
    shortText: 'S ' + (label || iso),
    fullText: 'F ' + (label || iso),
  });
}

/** No credential anywhere a person, a log or a file could show it. */
function noSecretAnywhere(env) {
  const s = env.fake.state;
  const text = JSON.stringify([s.mails, s.logs, s.alerts, s.toasts, s.prompts, F.updateLogRows(env), env.fake.drive.files()]);
  SECRETS.forEach((secret) => assert.ok(text.indexOf(secret) < 0, 'credential "' + secret + '" found in what was shown, logged or saved'));
}

const baselineProps = (env) =>
  JSON.stringify(Object.keys(env.fake.state.props).filter((k) => k.indexOf('ACCOUNTS_BASELINE') === 0).sort().map((k) => [k, env.fake.state.props[k]]));

// ============================================================ the settings ===

test('report settings: the Finance folder, the names Reports and Archive, and a time limit shorter than Google\'s own', () => {
  const env = makeEnv();
  const S = env.CONFIG.REPORTS;
  assert.ok(/^[A-Za-z0-9_-]{20,60}$/.test(S.FOLDER_ID), 'a Drive folder id');
  same([S.FOLDER_NAME, S.ARCHIVE_NAME], ['Reports', 'Archive']);
  assert.ok(S.MONTHLY_MAX_RUN_MINUTES > 0 && S.MONTHLY_MAX_RUN_MINUTES < 6, 'Google stops a run at 6 minutes; the email needs time too');
});

test('report file names: only our own names are ours - a look-alike is not', () => {
  const env = makeEnv();
  const re = env.run('REPORT_FILE_NAME_RE_');
  [
    '2026-12-03 09.10 Update - short.pdf', '2026-12-03 09.10 Update - full.pdf',
    '2026-12-28 08.00 Monthly - short.pdf', '2026-12-28 08.00 Monthly - full.pdf',
  ].forEach((n) => assert.ok(re.test(n), n + ' is ours'));
  [
    '2026-12-03 09:10 Update - short.pdf', '2026-12-03 09.10 Update - short.PDF', '2026-12-03 09.10 Update - summary.pdf',
    '2026-12-03 09.10 Weekly - short.pdf', ' 2026-12-03 09.10 Update - short.pdf', '2026-12-03 09.10 Update - short.pdf.txt',
    'x2026-12-03 09.10 Update - short.pdf', '2026-12-03 Update - short.pdf', 'Update - short.pdf', 'notes.txt', '',
  ].forEach((n) => assert.ok(!re.test(n), '"' + n + '" is not ours'));
});

// ================================================================ small tools ===

test('errorText_: the message of an error, or the text of whatever else was thrown', () => {
  const env = makeEnv();
  same(
    [env.run("new Error('boom')"), 'plain', { message: 'from an object' }, null, undefined, 42].map((e) => env.ctx.errorText_(e)),
    ['boom', 'plain', 'from an object', 'null', 'undefined', '42']
  );
});

test('reportStep_: a result passes through, a failure says which step it was', () => {
  const env = makeEnv();
  assert.strictEqual(env.ctx.reportStep_('Could not open', () => 7), 7);
  throwsMatching(
    () => env.ctx.reportStep_('Could not open', () => { throw env.run("new Error('no such folder')"); }),
    /^Could not open: no such folder$/
  );
});

test('reportPlainText_: control characters become spaces; letters, line breaks and tabs stay; nothing becomes the word "null"', () => {
  const env = makeEnv();
  const c = String.fromCharCode;
  assert.strictEqual(env.ctx.reportPlainText_('a' + c(7) + 'b' + c(0) + 'c' + c(127) + 'd\te\nf'), 'a b c d\te\nf');
  same([env.ctx.reportPlainText_(null), env.ctx.reportPlainText_(undefined), env.ctx.reportPlainText_(12)], ['', '', '12']);
});

// ==================================================================== the page ===

test('page: blocks are cut at blank lines; a first line is a heading only when it ends in a colon or is all capitals AND more lines follow', () => {
  const env = makeEnv();
  const text = [
    'NEW ACCOUNTS (2) - not named by you yet:',
    '  Brand new (0001) -- New Bank',
    '',
    'DETAILS',
    'Accounts: 0 added, 4 updated.',
    '',
    'Institution bridges:',
    '  OK      b1 bridge.test - 4 account(s)',
    '',
    'Lonely line ending in a colon:',
    '',
    '  Indented first line:',
    'second',
    '',
    'Plain first line',
    'second line',
    '',
    'ALL CAPS ALONE',
  ].join('\n');
  same(env.ctx.splitReportText_(text), [
    { heading: 'NEW ACCOUNTS (2) - not named by you yet:', lines: [{ indent: 1, text: 'Brand new (0001) -- New Bank' }] },
    { heading: 'DETAILS', lines: [{ indent: 0, text: 'Accounts: 0 added, 4 updated.' }] },
    { heading: 'Institution bridges:', lines: [{ indent: 1, text: 'OK      b1 bridge.test - 4 account(s)' }] },
    { heading: '', lines: [{ indent: 0, text: 'Lonely line ending in a colon:' }] },
    { heading: '', lines: [{ indent: 1, text: 'Indented first line:' }, { indent: 0, text: 'second' }] },
    { heading: '', lines: [{ indent: 0, text: 'Plain first line' }, { indent: 0, text: 'second line' }] },
    { heading: '', lines: [{ indent: 0, text: 'ALL CAPS ALONE' }] },
  ]);
});

test('page: nothing to say gives no block at all; Windows line ends and stray spaces do not matter', () => {
  const env = makeEnv();
  same([env.ctx.splitReportText_(''), env.ctx.splitReportText_('\n\n   \n'), env.ctx.splitReportText_(null)], [[], [], []]);
  same(env.ctx.splitReportText_('HEAD:\r\n  one  \r\n\r\ntwo\r\n'), [
    { heading: 'HEAD:', lines: [{ indent: 1, text: 'one' }] },
    { heading: '', lines: [{ indent: 0, text: 'two' }] },
  ]);
});

test('page: red for what needs you, amber for what needs a look, dark for the rest', () => {
  const env = makeEnv();
  [
    'NEW ACCOUNTS (2) - not named by you yet:', 'NEW ACCOUNT (1) - not named by you yet:', 'NOT UPDATED (4) - check these yourself:',
    'BRIDGE NOT REACHED (1 of 2) - its accounts were NOT refreshed:', 'MERGE DID NOT FINISH:', 'MISSING FROM THE ACCOUNTS TAB (1):',
    'ERRORS (1) - a step of the monthly job failed:', 'WARNINGS (2)',
  ].forEach((h) => assert.strictEqual(env.ctx.reportHeadingColor_(h), '#b3261e', h));
  [
    'RETIRED IDS - 1 thing needs a look:', 'SAME ACCOUNT, NEW ID (1) - in the sheet twice:', 'RENAMED BY THE INSTITUTION (1):',
  ].forEach((h) => assert.strictEqual(env.ctx.reportHeadingColor_(h), '#b06000', h));
  ['DETAILS', 'Institution bridges:', 'Monthly steps:', ''].forEach((h) => assert.strictEqual(env.ctx.reportHeadingColor_(h), '#202124', h));
});

test('page: every line of a report is on the page, in order, indented as it was - nothing added, nothing dropped', () => {
  const env = makeEnv();
  const lines = [
    'NEW ACCOUNTS (2) - not named by you yet:',
    '  Brand new (0001) -- New Bank',
    '      same last digits as Alpha Checking',
    'Know them? Give each a nickname on the Accounts tab. If not, check with the institution.',
    '',
    'NOT UPDATED (1) - check these yourself:',
    '  Gamma Card -- Aug 16, 2026 -- Gamma Bank',
    '',
    'Accounts: 5 (4 from bridges, 1 manual).',
    'Both rows had a value in 2 cells; yours stayed:',
    '  Old Card, nickname: kept "A", dropped "B"',
    '',
    'DETAILS',
    'Accounts: 0 added, 4 updated.',
    '',
    'Institution bridges:',
    '  OK      b1 bridge.test - 4 account(s)',
    '  FAILED  b2 bridge2.test - unreachable',
  ];
  const html = env.ctx.reportBlocksHtml_(lines.join('\n'));
  same(htmlLines('<body>' + html), linesOf(lines.join('\n')));
  // two spaces of indent are four non-breaking spaces: they survive every converter
  assert.ok(html.includes('<p style="margin:0 0 3px 0">&nbsp;&nbsp;&nbsp;&nbsp;Brand new (0001) -- New Bank</p>'), html);
  assert.ok(html.includes('<p style="margin:0 0 3px 0">' + '&nbsp;'.repeat(12) + 'same last digits as Alpha Checking</p>'), html);
  assert.ok(html.includes('OK' + '&nbsp;'.repeat(6) + 'b1 bridge.test'), 'a run of spaces inside a line is kept');
  // a heading is bold and coloured; a line ending in a colon inside a block is bold
  assert.ok(html.includes('<p style="margin:0 0 5px 0;font-weight:bold;color:#b3261e">NEW ACCOUNTS (2) - not named by you yet:</p>'), html);
  assert.ok(html.includes('<p style="margin:0 0 3px 0"><b>Both rows had a value in 2 cells; yours stayed:</b></p>'), html);
});

test('page: a heading style can be handed in (the monthly email uses its own)', () => {
  const env = makeEnv();
  const html = env.ctx.reportBlocksHtml_('NOT UPDATED (1):\n  one', (text, color) => '<h3 data-color="' + color + '">' + text + '</h3>');
  assert.ok(html.includes('<h3 data-color="#b3261e">NOT UPDATED (1):</h3>'), html);
  assert.ok(!html.includes('font-weight:bold;color'), 'the default style was not used');
});

test('page: what a bank sends is text, never markup - tags, ampersands and quotes are escaped, control characters become spaces', () => {
  const env = makeEnv();
  const BEL = String.fromCharCode(7);
  const hostile = '<script>alert(1)</script> & "q" \'s\' <img src=x onerror=1>';
  const text = ['NEW ACCOUNT (1) - not named by you yet:', '  ' + hostile + ' -- Evil' + BEL + 'Bank', 'Accounts: 1 ' + hostile].join('\n');
  const html = env.ctx.buildReportHtml_({ title: hostile, subtitle: hostile, text, footer: hostile });
  const escaped = '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot; &#39;s&#39; &lt;img src=x onerror=1&gt;';
  assert.ok(html.includes(escaped), 'escaped, in the body');
  assert.ok(html.includes('<title>' + escaped + '</title>'), 'and in the title');
  assert.ok(!html.includes('<script') && !html.includes('<img') && !html.includes(BEL), html);
  assert.ok(html.includes('Evil Bank'), 'a control character became a space');
  const allowed = ['!DOCTYPE html', 'html', '/html', 'head', '/head', 'meta charset="utf-8"', 'title', '/title', 'body', '/body', 'p', '/p', 'div', '/div', 'hr', 'b', '/b'];
  const tags = html.match(/<[^>]*>/g).map((t) => t.slice(1, -1).replace(/^([a-z]+) style="[^"]*"$/, '$1'));
  tags.forEach((t) => assert.ok(allowed.indexOf(t) >= 0, 'a tag that is not ours: <' + t + '>'));
});

test('page: a whole page says its character set and has nothing to fetch and nothing to run', () => {
  const env = makeEnv();
  const html = env.ctx.buildReportHtml_({ title: 'Update everything - short report', subtitle: '2026-11-28 08:00 CST  |  Finance 7.0', text: 'Accounts: 5.', footer: 'Short report.' });
  assert.ok(html.indexOf('<!DOCTYPE html>') === 0);
  assert.ok(html.includes('<meta charset="utf-8">'), 'the arrow in "old id -> new id" needs it');
  assert.ok(!/<script|<style|<link|<img|<iframe|<object|<embed|<form|src=|href=|@import|url\(|https?:/i.test(html), 'no script, style sheet, picture, link or address');
  same(reportLines(html), ['Accounts: 5.']);
  assert.strictEqual(htmlLines(html)[0], 'Update everything - short report');
  assert.strictEqual(htmlLines(html)[1], '2026-11-28 08:00 CST  |  Finance 7.0');
});

test('page: a heading is text too - markup in it is escaped', () => {
  const env = makeEnv();
  const html = env.ctx.reportBlocksHtml_('<i>X</i> & Y:\n  one');
  assert.ok(html.includes('&lt;i&gt;X&lt;/i&gt; &amp; Y:</p>'), html);
  assert.ok(!html.includes('<i>'), html);
});

test('page: the whole page, character for character - what Google is handed to turn into the PDF', () => {
  // How Google LAYS OUT this page cannot be tested here; what we hand Google can. If you change the look
  // on purpose, read the new page, then copy it in here.
  const env = makeEnv();
  const text = [
    'NEW ACCOUNT (1) - not named by you yet:',
    '  MYSTERY <9999> -- Zeta & Bank',
    'Know it? Give it a nickname on the Accounts tab.',
    '',
    'Accounts: 5 (4 from bridges, 1 manual).',
    'Both rows had a value:',
    '  Old Card, nickname: kept "A"',
    '',
    'DETAILS',
    'Institution bridges:',
    '  OK      b1 bridge.test - 4 account(s)',
  ].join('\n');
  const html = env.ctx.buildReportHtml_({
    title: 'Update everything - short report',
    subtitle: '2026-11-28 08:00 CST  |  Finance 7.0',
    text: text,
    footer: 'Short report: only what needs you. The full report has the rest.',
  });
  same(html.split('\n'), [
    "<!DOCTYPE html>",
    "<html><head><meta charset=\"utf-8\"><title>Update everything - short report</title></head>",
    "<body style=\"font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#202124\">",
    "<p style=\"margin:0;font-size:18pt;font-weight:bold\">Update everything - short report</p>",
    "<p style=\"margin:0 0 6px 0;font-size:10pt;color:#5f6368\">2026-11-28 08:00 CST  |  Finance 7.0</p>",
    "<hr>",
    "<div style=\"margin:14px 0 0 0\">",
    "<div>",
    "<p style=\"margin:0 0 5px 0;font-weight:bold;color:#b3261e\">NEW ACCOUNT (1) - not named by you yet:</p>",
    "<p style=\"margin:0 0 3px 0\">&nbsp;&nbsp;&nbsp;&nbsp;MYSTERY &lt;9999&gt; -- Zeta &amp; Bank</p>",
    "<p style=\"margin:0 0 3px 0\">Know it? Give it a nickname on the Accounts tab.</p>",
    "</div>",
    "<p style=\"margin:0;font-size:7pt\">&nbsp;</p>",
    "<div>",
    "<p style=\"margin:0 0 3px 0\">Accounts: 5 (4 from bridges, 1 manual).</p>",
    "<p style=\"margin:0 0 3px 0\"><b>Both rows had a value:</b></p>",
    "<p style=\"margin:0 0 3px 0\">&nbsp;&nbsp;&nbsp;&nbsp;Old Card, nickname: kept &quot;A&quot;</p>",
    "</div>",
    "<p style=\"margin:0;font-size:7pt\">&nbsp;</p>",
    "<div>",
    "<p style=\"margin:0 0 5px 0;font-weight:bold;color:#202124\">DETAILS</p>",
    "<p style=\"margin:0 0 3px 0\"><b>Institution bridges:</b></p>",
    "<p style=\"margin:0 0 3px 0\">&nbsp;&nbsp;&nbsp;&nbsp;OK&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;b1 bridge.test - 4 account(s)</p>",
    "</div>",
    "</div>",
    "<p style=\"margin:24px 0 0 0;font-size:8pt;color:#80868b\">Short report: only what needs you. The full report has the rest.</p>",
    "</body></html>",
  ]);
});

test('page: on a PDF page the blocks are separated by an empty line, not by a margin - a converter that reads HTML like a word processor drops margins', () => {
  const env = makeEnv();
  const gap = env.run('REPORT_GAP_HTML_');
  assert.strictEqual(gap, '<p style="margin:0;font-size:7pt">&nbsp;</p>');
  const text = 'A:\n  one\n\nB:\n  two\n\nC:\n  three';
  const page = env.ctx.buildReportHtml_({ title: 't', subtitle: 's', text: text, footer: 'f' });
  assert.strictEqual(page.split(gap).length - 1, 2, 'one empty line between each two blocks, none before the first or after the last');
  assert.ok(page.includes('<div>\n<p style="margin:0 0 5px 0;font-weight:bold;color:#202124">A:</p>'), page);
  assert.ok(!page.includes('margin:0 0 14px 0'), 'no margin between blocks on the page');
  same(reportLines(page), ['A:', 'one', 'B:', 'two', 'C:', 'three']);
  // an email client reads margins, and the email has no such lines
  const email = env.ctx.reportBlocksHtml_(text);
  assert.ok(email.indexOf(gap) < 0, email);
  assert.strictEqual(email.split('<div style="margin:0 0 14px 0">').length - 1, 3, email);
});

test('page: a block that is one line and starts like a heading that needs a look is shown in that colour, in bold - no other line is', () => {
  const env = makeEnv();
  const html = env.ctx.reportBlocksHtml_([
    'SAME ACCOUNT, NEW ID (1) - not merged: you answered No. You will be asked again at the next update.',
    '',
    'NEW ACCOUNT (1) - not named by you yet',
    '',
    'Accounts: 5 (4 from bridges, 1 manual).',
    '',
    '  MISSING: indented, so it is not the start of a block',
    '',
    'SAME ACCOUNT, NEW ID: kept both',
    'a second line, so the block is not one line',
  ].join('\n'));
  const lines = html.split('\n').filter((l) => /^<p /.test(l));
  same(lines, [
    '<p style="margin:0 0 3px 0;font-weight:bold;color:#b06000">SAME ACCOUNT, NEW ID (1) - not merged: you answered No. You will be asked again at the next update.</p>',
    '<p style="margin:0 0 3px 0;font-weight:bold;color:#b3261e">NEW ACCOUNT (1) - not named by you yet</p>',
    '<p style="margin:0 0 3px 0">Accounts: 5 (4 from bridges, 1 manual).</p>',
    '<p style="margin:0 0 3px 0">&nbsp;&nbsp;&nbsp;&nbsp;MISSING: indented, so it is not the start of a block</p>',
    '<p style="margin:0 0 3px 0">SAME ACCOUNT, NEW ID: kept both</p>',
    '<p style="margin:0 0 3px 0">a second line, so the block is not one line</p>',
  ]);
});

// ============================================================ making the PDFs ===

test('PDF files: named with the LOCAL date and time, the kind (Update or Monthly) and short or full', () => {
  const env = makeEnv();
  const re = env.run('REPORT_FILE_NAME_RE_');
  const made = pair(env, '2026-11-29T01:30:00Z'); // 19:30 on the 28th in Chicago, 01:30 on the 29th in UTC
  same(made.files.map((f) => f.name), ['2026-11-28 19.30 Update - short.pdf', '2026-11-28 19.30 Update - full.pdf']);
  assert.strictEqual(made.stem, '2026-11-28 19.30 Update');
  made.files.forEach((f) => {
    same([f.blob.getName(), f.blob.getContentType()], [f.name, 'application/pdf']);
    assert.ok(re.test(f.name), 'a name this code recognises as its own');
  });
  same(pair(env, '2026-12-28T14:00:00Z', 'x', 'Monthly').files.map((f) => f.name), ['2026-12-28 08.00 Monthly - short.pdf', '2026-12-28 08.00 Monthly - full.pdf']);
  // the minute before midnight stays on its own day
  assert.strictEqual(pair(env, '2026-12-01T05:59:00Z').stem, '2026-11-30 23.59 Update');
});

test('PDF files: each is made from a page of its own - the short one from the short text, the full one from the full text', () => {
  const env = makeEnv();
  const made = env.ctx.makeReportPdfs_({
    kind: 'Update', runLabel: 'Update everything', now: env.fake.D('2026-11-29T01:30:00Z'), tz: env.fake.tz,
    sheetName: 'Finance 7.0', shortText: 'only the short text', fullText: 'the full text\nand more',
  });
  const [short, full] = made.files.map((f) => htmlLines(f.blob.getDataAsString()));
  same(short, ['Update everything - short report', '2026-11-28 19:30 CST  |  Finance 7.0', 'only the short text', 'Short report: only what needs you. The full report has the rest.']);
  same(full, ['Update everything - full report', '2026-11-28 19:30 CST  |  Finance 7.0', 'the full text', 'and more', 'Full report: the short report, plus the details.']);
});

test('PDF files: if Google cannot make the PDF, the error says so - and nothing was saved', () => {
  const env = makeEnv();
  env.fake.drive.fail('getAs', 'Conversion service is down');
  throwsMatching(() => pair(env, '2026-11-28T14:00:00Z'), /^Google could not make the PDF: Conversion service is down$/);
  same(env.fake.drive.tree(), ['Finance/']);
  same(env.fake.state.drive.calls.filter((c) => c !== 'getAs'), [], 'and Drive was not touched');
});

// ============================================================= saving in Drive ===

test('saving: the first report makes the Reports folder and puts the pair in it - no Archive yet', () => {
  const env = makeEnv();
  const saved = env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z'));
  same([saved.folder, saved.moved, saved.problems], ['Finance / Reports', 0, []]);
  same(saved.names, ['2026-11-28 08.00 Update - short.pdf', '2026-11-28 08.00 Update - full.pdf']);
  same(env.fake.drive.tree(), ['Finance/', R, R + '2026-11-28 08.00 Update - full.pdf', R + '2026-11-28 08.00 Update - short.pdf']);
  assert.strictEqual(stored(env, R + '2026-11-28 08.00 Update - short.pdf').type, 'application/pdf');
});

test('saving: the next report goes into Reports and the pair before it MOVES to Archive/YYYY-MM - nothing is replaced or deleted', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'first'));
  const saved = env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z', 'second'));
  assert.strictEqual(saved.moved, 2);
  same(env.fake.drive.tree(), [
    'Finance/', R,
    R + '2026-12-03 09.10 Update - full.pdf', R + '2026-12-03 09.10 Update - short.pdf',
    R + 'Archive/', R + 'Archive/2026-11/',
    R + 'Archive/2026-11/2026-11-28 08.00 Update - full.pdf', R + 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf',
  ]);
  assert.ok(stored(env, R + 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf').text.includes('S first'), 'the old file is the same file, moved');
  assert.ok(stored(env, R + '2026-12-03 09.10 Update - short.pdf').text.includes('S second'));
  assert.strictEqual(env.fake.drive.files().length, 4, 'four files, as there were four made');
});

test('saving: an old pair goes to the month in ITS OWN name, whenever it is moved; earlier archives stay where they are', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-10-31T20:00:00Z', 'oct'));
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'nov'));
  env.ctx.saveReportPdfs_(pair(env, '2027-01-04T15:00:00Z', 'jan')); // the November pair moves in January
  const months = env.fake.drive.files().map((f) => f.path.replace(R, ''));
  same(months, [
    '2027-01-04 09.00 Update - full.pdf', '2027-01-04 09.00 Update - short.pdf',
    'Archive/2026-10/2026-10-31 15.00 Update - full.pdf', 'Archive/2026-10/2026-10-31 15.00 Update - short.pdf',
    'Archive/2026-11/2026-11-28 08.00 Update - full.pdf', 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf',
  ]);
});

test('saving: a file that is not ours is left exactly where it is, whatever it is called', () => {
  const env = makeEnv();
  env.fake.drive.put(['Reports'], 'notes.txt', 'my notes', 'text/plain');
  env.fake.drive.put(['Reports'], '2026-11-28 report.pdf', 'someone else');
  env.fake.drive.put(['Reports'], '2026-11-28 08.00 Update - short.pdf.txt', 'almost');
  env.fake.drive.put(['Reports', 'Mine'], '2026-11-01 08.00 Update - short.pdf', 'in a folder of mine');
  env.fake.drive.put([], '2026-11-02 08.00 Update - short.pdf', 'in the Finance folder itself');
  const before = env.fake.drive.tree();
  env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z'));
  const after = env.fake.drive.tree();
  before.forEach((p) => assert.ok(after.indexOf(p) >= 0, p + ' is still there, where it was'));
  same(after.filter((p) => before.indexOf(p) < 0), [R + '2026-12-03 09.10 Update - full.pdf', R + '2026-12-03 09.10 Update - short.pdf']);
});

test('saving: Reports, Archive and the month folders are used when they are already there - never made twice', () => {
  const env = makeEnv();
  env.fake.drive.put(['Reports', 'Archive', '2026-11'], 'keep.txt', 'kept', 'text/plain');
  env.fake.drive.put(['Reports'], '2026-11-20 08.00 Update - short.pdf', 'old');
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z'));
  env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z'));
  const folders = env.fake.drive.tree().filter((p) => /\/$/.test(p));
  same(folders, ['Finance/', R, R + 'Archive/', R + 'Archive/2026-11/']);
});

test('saving: two reports in the same minute keep both - the older one moves, nothing is overwritten', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:20Z', 'first'));
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:50Z', 'second'));
  assert.ok(stored(env, R + '2026-11-28 08.00 Update - short.pdf').text.includes('S second'));
  assert.ok(stored(env, R + 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf').text.includes('S first'));
  assert.strictEqual(env.fake.drive.files().length, 4);
});

test('saving: the Update and the Monthly reports share the folder, and the next report archives both kinds', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'a', 'Update'));
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:05:00Z', 'b', 'Monthly'));
  env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z', 'c', 'Update'));
  same(env.fake.drive.files().map((f) => f.path.replace(R, '')), [
    '2026-12-03 09.10 Update - full.pdf', '2026-12-03 09.10 Update - short.pdf',
    'Archive/2026-11/2026-11-28 08.00 Update - full.pdf', 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf',
    'Archive/2026-11/2026-11-28 08.05 Monthly - full.pdf', 'Archive/2026-11/2026-11-28 08.05 Monthly - short.pdf',
  ]);
});

test('saving: the Finance folder gone (deleted, or not shared) - the error says so and nothing is made', () => {
  const env = makeEnv();
  env.fake.drive.removeFinanceFolder();
  throwsMatching(() => env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z')), /^The Finance folder could not be opened in Drive: No item with the given ID could be found/);
  same(env.fake.drive.tree(), []);
});

test('saving: Drive failing at each step gives its own message, and the older reports are never moved before the new ones are saved', () => {
  const steps = [
    ['getFolderById', 'The Finance folder could not be opened in Drive: Drive is down'],
    ['getFoldersByName', 'The Reports folder could not be found or made: Drive is down'],
    ['getFiles', 'The Reports folder could not be read: Drive is down'],
    ['createFile', 'The report files could not be saved (0 of 2 were): Drive is down'],
  ];
  steps.forEach(([method, message]) => {
    const env = makeEnv();
    env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'old'));
    const before = env.fake.drive.tree();
    env.fake.drive.fail(method, 'Drive is down');
    throwsMatching(() => env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z')), new RegExp('^' + message.replace(/[()]/g, '\\$&') + '$'), method);
    same(env.fake.drive.tree(), before, method + ': the old pair is still where it was');
  });
});

test('saving: one of the two files saved and the second refused - the error says so; the older pair is NOT archived', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'old'));
  env.fake.drive.fail('createFile', 'Drive is full', 1, 1); // the second createFile fails
  throwsMatching(() => env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z')), /^The report files could not be saved \(1 of 2 were\): Drive is full$/);
  same(env.fake.drive.tree(), [
    'Finance/', R,
    R + '2026-11-28 08.00 Update - full.pdf', R + '2026-11-28 08.00 Update - short.pdf', R + '2026-12-03 09.10 Update - short.pdf',
  ]);
});

test('saving: an older report that cannot be moved is reported, the new pair IS saved, and the old file stays', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'old'));
  env.fake.drive.fail('moveTo', 'Drive says no');
  const saved = env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z'));
  same(saved.problems, [
    'The older report "2026-11-28 08.00 Update - short.pdf" could not be moved to the Archive: Drive says no',
    'The older report "2026-11-28 08.00 Update - full.pdf" could not be moved to the Archive: Drive says no',
  ]);
  assert.strictEqual(saved.moved, 0);
  assert.strictEqual(env.fake.drive.files().length, 4);
  assert.ok(stored(env, R + '2026-11-28 08.00 Update - short.pdf'), 'still where it was');
});

test('saving: an Archive folder that cannot be made is a problem per old file, not a failure', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'old'));
  env.fake.drive.fail('createFolder', 'No space left');
  const saved = env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z'));
  assert.strictEqual(saved.problems.length, 2);
  assert.ok(saved.problems.every((p) => /could not be moved to the Archive: No space left$/.test(p)), saved.problems.join('\n'));
  assert.strictEqual(saved.moved, 0);
});

test('saving: one old file moves and the other cannot - the one that can is moved', () => {
  const env = makeEnv();
  env.ctx.saveReportPdfs_(pair(env, '2026-11-28T14:00:00Z', 'old'));
  env.fake.drive.fail('moveTo', 'Drive says no', 1, 1); // the second move fails
  const saved = env.ctx.saveReportPdfs_(pair(env, '2026-12-03T15:10:00Z'));
  assert.strictEqual(saved.moved, 1);
  same(saved.problems, ['The older report "2026-11-28 08.00 Update - full.pdf" could not be moved to the Archive: Drive says no']);
});

test('the Drive stand-in is as strict as Google: wrong arguments throw and unknown ids are refused (a test of the test tool)', () => {
  const env = makeEnv();
  const folder = env.ctx.DriveApp.getFolderById(env.CONFIG.REPORTS.FOLDER_ID);
  const blob = env.ctx.Utilities.newBlob('<p>x</p>', 'text/html', 'a.html');
  throwsMatching(() => env.ctx.DriveApp.getFolderById('no-such-id'), /No item with the given ID could be found/);
  throwsMatching(() => folder.createFile('not a blob'), /do not match the method signature/);
  throwsMatching(() => folder.createFolder(''), /do not match the method signature/);
  throwsMatching(() => folder.createFile(blob).moveTo('not a folder'), /do not match the method signature/);
  throwsMatching(() => env.ctx.Utilities.newBlob(5), /do not match the method signature/);
  throwsMatching(() => blob.getAs('image/png'), /not supported/);
  assert.strictEqual(blob.getAs('application/pdf').getContentType(), 'application/pdf');
  const it = folder.getFoldersByName('nothing');
  assert.strictEqual(it.hasNext(), false);
  throwsMatching(() => it.next(), /iterator has reached the end/);
});

// ================================================== Update everything (report) ===

test('menu: two Update everything items, with and without the report; the old handler name still works', () => {
  const env = makeEnv();
  env.ctx.onOpen();
  const finance = env.fake.state.menus.find((m) => m.name === 'Finance');
  const items = finance.items.filter((i) => i.type === 'item').map((i) => [i.label, i.fn]);
  same(items, [['Update everything (report)', 'menuUpdateEverythingReport'], ['Update everything (no report)', 'menuUpdateEverything']]);
  items.forEach(([, fn]) => assert.strictEqual(typeof env.ctx[fn], 'function', fn));
});

test('Update everything (no report): exactly what it always was - no file, no Drive call, no extra toast', () => {
  const env = household(makeEnv());
  env.ctx.menuUpdateEverything();
  same(env.fake.state.drive.calls, [], 'Drive was not touched');
  same(env.fake.drive.tree(), ['Finance/'], 'and nothing was made in it');
  same(env.fake.state.toasts.map((t) => t.message), ['Contacting your institution bridges...']);
  assert.strictEqual(env.fake.state.alerts.length, 1);
  assert.ok(!/Report|PDF/.test(env.fake.state.alerts[0].message), env.fake.state.alerts[0].message);
});

test('Update everything (report): the same update, the same dialog - plus one closing line saying where the files are', () => {
  const plain = household(makeEnv());
  plain.ctx.menuUpdateEverything();
  const withReport = household(makeEnv());
  withReport.ctx.menuUpdateEverythingReport();
  same(tabState(withReport, TABS), tabState(plain, TABS), 'the sheet ends up exactly the same');
  const a = plain.fake.state.alerts[0];
  const b = withReport.fake.state.alerts[0];
  assert.strictEqual(b.title, a.title);
  assert.strictEqual(b.message, a.message + '\n\n' + SAVED_LINE);
  same(withReport.fake.state.toasts.map((t) => t.message), ['Contacting your institution bridges...', 'Saving the report to Drive...']);
  same(withReport.fake.drive.tree(), ['Finance/', R, R + '2026-11-28 08.00 Update - full.pdf', R + '2026-11-28 08.00 Update - short.pdf']);
  noSecretAnywhere(withReport);
});

test('Update everything (report): the files are made from the very report the dialog shows - the short one line for line, the full one with the details', () => {
  const env = richHousehold(makeEnv());
  env.ctx.menuUpdateEverythingReport();
  const alert = env.fake.state.alerts[0];
  const dialog = linesOf(alert.message);
  assert.strictEqual(dialog.pop(), SAVED_LINE);
  assert.ok(dialog.some((l) => /^NEW ACCOUNT \(1\)/.test(l)) && dialog.some((l) => /^RENAMED BY THE INSTITUTION/.test(l)) && dialog.some((l) => /^NOT UPDATED \(1\)/.test(l)), 'the pop-up has something to say:\n' + alert.message);

  const short = reportLines(stored(env, R + '2026-11-28 08.00 Update - short.pdf').text);
  same(short, dialog, 'the short report is the pop-up');

  const full = reportLines(stored(env, R + '2026-11-28 08.00 Update - full.pdf').text);
  same(full.slice(0, dialog.length), dialog, 'the full report starts with the pop-up');
  same(full.slice(dialog.length, dialog.length + 4), ['DETAILS', 'Accounts: 1 added, 4 updated.', 'Balance (today): 4 added, 0 updated, 1 skipped (not updated).', 'Transactions: 3 added, 0 updated.']);
  same(full.slice(-2), ['Institution bridges:', 'OK      b1 bridge.test - 5 account(s)']);
});

test('Update everything (report): the files show what the merge did - and, if you said No, that it is still waiting', () => {
  const yes = pairHousehold(makeEnv());
  yes.fake.answerQuestions('YES');
  yes.ctx.menuUpdateEverythingReport();
  const merged = reportLines(stored(yes, R + '2026-11-28 08.00 Update - short.pdf').text);
  assert.ok(merged.indexOf('Merged 1 account that had come back under a new id.') >= 0, merged.join('\n'));
  assert.ok(!merged.some((l) => /^SAME ACCOUNT, NEW ID/.test(l)), 'no longer in the sheet twice');
  same(merged, linesOf(yes.fake.state.alerts[yes.fake.state.alerts.length - 1].message).slice(0, -1));

  const no = pairHousehold(makeEnv());
  no.fake.answerQuestions('NO');
  no.ctx.menuUpdateEverythingReport();
  const waiting = reportLines(stored(no, R + '2026-11-28 08.00 Update - short.pdf').text);
  assert.ok(waiting.indexOf('SAME ACCOUNT, NEW ID (1) - not merged: you answered No. You will be asked again at the next update.') >= 0, waiting.join('\n'));
  same(waiting, linesOf(no.fake.state.alerts[no.fake.state.alerts.length - 1].message).slice(0, -1));
});

test('Update everything (report): if Drive fails the update still counts as done - the dialog says the report was not saved, and the Update log has the cause', () => {
  const plain = household(makeEnv());
  plain.ctx.menuUpdateEverything();
  const env = household(makeEnv());
  env.fake.drive.fail('getFolderById', 'Drive is down');
  env.ctx.menuUpdateEverythingReport();
  same(tabState(env, TABS), tabState(plain, TABS), 'the sheet is what an update without a report leaves');
  const alert = env.fake.state.alerts[0];
  assert.strictEqual(alert.title, 'Update everything complete', 'still done');
  const expected = 'REPORT NOT SAVED: The Finance folder could not be opened in Drive: Drive is down\nThe update itself is done.';
  assert.ok(alert.message.endsWith('\n\n' + expected), alert.message);
  same(F.updateLogRows(env), [{ when: '2026-11-28 08:00', run: 'manual', level: 'warning', message: 'Report files not saved: The Finance folder could not be opened in Drive: Drive is down' }]);
  assert.ok(env.fake.state.logs.some((l) => /Report files NOT saved: The Finance folder could not be opened/.test(l)));
  same(env.fake.drive.tree(), ['Finance/']);
});

test('Update everything (report): if Google cannot make the PDF, nothing is saved and the dialog says so', () => {
  const env = household(makeEnv());
  env.fake.drive.fail('getAs', 'Conversion refused');
  env.ctx.menuUpdateEverythingReport();
  const alert = env.fake.state.alerts[0];
  assert.strictEqual(alert.title, 'Update everything complete');
  assert.ok(alert.message.endsWith('REPORT NOT SAVED: Google could not make the PDF: Conversion refused\nThe update itself is done.'), alert.message);
  same(env.fake.drive.tree(), ['Finance/']);
  assert.ok(env.fake.state.drive.calls.indexOf('getFolderById') < 0, 'Drive itself was never opened');
});

test('Update everything (report): if the bridge update fails there is no report - the dialog says so, and the Dashboard is still rebuilt', () => {
  const env = household(makeEnv());
  F.seedBridges(env, ['bridge.test'], () => ({ code: 500, body: 'upstream down' }));
  env.ctx.menuUpdateEverythingReport();
  const alert = env.fake.state.alerts[0];
  assert.strictEqual(alert.title, 'Update everything finished with problems');
  assert.ok(alert.message.startsWith('BRIDGE UPDATE FAILED - balances were NOT refreshed:'), alert.message);
  assert.ok(alert.message.includes('Dashboard rebuilt:'), alert.message);
  assert.ok(alert.message.endsWith('\n\nREPORT NOT SAVED: the bridge update failed, so there was nothing to report.'), alert.message);
  same(env.fake.state.drive.calls, [], 'Drive was not touched');
});

test('saveReportFiles_ with no report: says why, touches nothing, never throws', () => {
  const env = household(makeEnv());
  same(env.ctx.saveReportFiles_(null, env.fake.D('2026-11-28T14:00:00Z')), { ok: false, text: 'REPORT NOT SAVED: the bridge update failed, so there was nothing to report.' });
  same([env.fake.state.drive.calls, env.fake.state.toasts], [[], []]);
});

test('Update everything (report): a second report moves the first to Archive; an older file that cannot be moved is in the dialog and the Update log', () => {
  const env = household(makeEnv());
  env.ctx.menuUpdateEverythingReport();
  env.fake.setNow('2026-11-28T14:10:00Z');
  env.ctx.menuUpdateEverythingReport();
  same(env.fake.drive.files().map((f) => f.path.replace(R, '')), [
    '2026-11-28 08.10 Update - full.pdf', '2026-11-28 08.10 Update - short.pdf',
    'Archive/2026-11/2026-11-28 08.00 Update - full.pdf', 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf',
  ]);

  env.fake.setNow('2026-11-28T14:20:00Z');
  env.fake.drive.fail('moveTo', 'Drive says no');
  env.ctx.menuUpdateEverythingReport();
  const message = env.fake.state.alerts[2].message;
  assert.ok(message.includes(SAVED_LINE + '\nThe older report "2026-11-28 08.10 Update - short.pdf" could not be moved to the Archive: Drive says no\n'), message);
  assert.strictEqual(env.fake.state.alerts[2].title, 'Update everything complete');
  same(F.updateLogRows(env).map((r) => [r.run, r.level]), [['manual', 'warning'], ['manual', 'warning']]);
  assert.strictEqual(env.fake.drive.files().length, 6, 'nothing deleted');
});

test('Update everything (report): no credential in the dialogs, the toasts, the logs, the Update log or the files', () => {
  const env = richHousehold(makeEnv());
  env.ctx.menuUpdateEverythingReport();
  env.fake.drive.fail('moveTo', 'Drive says no');
  env.fake.setNow('2026-11-28T14:10:00Z');
  env.ctx.menuUpdateEverythingReport();
  noSecretAnywhere(env);
});

// ========================================================== the monthly report ===

test('monthly: a healthy month attaches the two PDFs, saves the same two in Drive, and the email says what it always said', () => {
  const env = household(makeEnv());
  env.ctx.runMonthlyMaintenance();
  const s = env.fake.state;
  assert.strictEqual(s.mails.length, 1);
  const mail = s.mails[0];
  assert.strictEqual(mail.subject, subject('OK'));
  assert.ok(!/NEW ACCOUNT|NOT UPDATED|ERRORS|WARNINGS|SAME ACCOUNT|MISSING|RENAMED/.test(mail.body + mail.htmlBody), 'nothing new to say:\n' + mail.body);
  same(mail.attachments.map((a) => [a.getName(), a.getContentType()]), [
    ['2026-11-28 08.00 Monthly - short.pdf', 'application/pdf'], ['2026-11-28 08.00 Monthly - full.pdf', 'application/pdf'],
  ]);
  same(env.fake.drive.tree(), ['Finance/', R, R + '2026-11-28 08.00 Monthly - full.pdf', R + '2026-11-28 08.00 Monthly - short.pdf']);
  mail.attachments.forEach((a) => assert.strictEqual(a.getDataAsString(), stored(env, R + a.getName()).text, 'attached = saved'));
  same([s.alerts.length, s.prompts.length, s.toasts.length], [0, 0, 0], 'nothing asked, nothing shown');
  assert.strictEqual(env.fake.sheet('Update log'), undefined, 'nothing needed a look');
  noSecretAnywhere(env);
});

test('monthly: the PDFs say what the manual update would say - the short one the pop-up, the full one with the steps and the bridges', () => {
  const env = household(makeEnv());
  env.ctx.runMonthlyMaintenance();
  const short = reportLines(stored(env, R + '2026-11-28 08.00 Monthly - short.pdf').text);
  same(short, ['All 4 bridge account(s) have current data.', 'Accounts: 5 (4 from bridges, 1 manual).']);
  const full = reportLines(stored(env, R + '2026-11-28 08.00 Monthly - full.pdf').text);
  same(full, [
    'All 4 bridge account(s) have current data.', 'Accounts: 5 (4 from bridges, 1 manual).',
    'DETAILS', 'Monthly steps:',
    'OK      Bridges reachable: 1 of 1 (b1: 4 accounts)',
    'OK      Bridge health: All 1 bridge(s) healthy',
    'OK      Accounts refreshed from the bridges: 4 (0 new)',
    'OK      Accounts with current data: 4 of 4',
    'OK      Balance snapshots written: 4 added, 0 updated',
    'OK      Old balances archived: none due',
    'OK      Old transactions archived: none due',
    'Institution bridges:', 'OK      b1 bridge.test - 4 account(s)',
  ]);
  assert.ok(htmlLines(stored(env, R + '2026-11-28 08.00 Monthly - short.pdf').text)[0].indexOf('Monthly job - short report') === 0);
});

test('monthly: an account you have not named is in the email under the opening, in the subject, and in both PDFs - and nothing is asked or merged', () => {
  const env = makeEnv();
  household(env, withMystery(env));
  env.ctx.runMonthlyMaintenance();
  const s = env.fake.state;
  const mail = s.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 new account'));
  const block = [
    'NEW ACCOUNT (1) - not named by you yet:',
    '  MYSTERY (9999) -- Zeta Bank',
    'Know it? Give it a nickname on the Accounts tab. If not, check with the institution.',
  ];
  const at = mail.body.indexOf(block.join('\n'));
  assert.ok(at > 0, mail.body);
  assert.ok(at < mail.body.indexOf('\nOK\n'), 'before what worked');
  assert.ok(mail.body.indexOf('Month by month') < at, 'after the opening sentence');
  assert.ok(mail.htmlBody.includes('<p style="margin:18px 0 4px 0;font-weight:bold;letter-spacing:0.04em;color:#b3261e">NEW ACCOUNT (1) - not named by you yet:</p>'), 'in the heading style of the email');
  assert.ok(mail.htmlBody.includes('&nbsp;&nbsp;&nbsp;&nbsp;MYSTERY (9999) -- Zeta Bank'), mail.htmlBody);
  ['short', 'full'].forEach((part) => {
    const lines = reportLines(stored(env, R + '2026-11-28 08.00 Monthly - ' + part + '.pdf').text);
    linesOf(block.join('\n')).forEach((l) => assert.ok(lines.indexOf(l) >= 0, part + ' report lacks: ' + l));
  });
  assert.strictEqual(F.accountsById(env)['ACT-unknown'].nickname, '', 'added without a nickname, as before');
  same([s.alerts.length, s.prompts.length], [0, 0]);
});

test('monthly: a hostile account name stays text in the email and in the PDFs', () => {
  const env = makeEnv();
  household(env, (b) => {
    allToday(env)(b);
    b.accounts.push(F.rawAccount(env, 'ACT-evil', '<script>alert(1)</script> (6666)', 'Evil <b>Bank</b>', 5, '2026-11-28T09:00:00Z'));
  });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.ok(mail.body.includes('  <script>alert(1)</script> (6666) -- Evil <b>Bank</b>'), 'the plain text shows it as it is');
  assert.ok(!mail.htmlBody.includes('<script') && !mail.htmlBody.includes('<b>Bank'), mail.htmlBody);
  assert.ok(mail.htmlBody.includes('&lt;script&gt;alert(1)&lt;/script&gt; (6666) -- Evil &lt;b&gt;Bank&lt;/b&gt;'), mail.htmlBody);
  env.fake.drive.files().forEach((f) => assert.ok(!f.text.includes('<script') && !f.text.includes('<b>Bank'), f.path));
});

test('monthly: two rows that look like one account are shown as "same account, new id" - and are NOT merged', () => {
  const env = pairHousehold(makeEnv());
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('1 account not updated'), 'a pair is not a new account');
  const block = ['SAME ACCOUNT, NEW ID (1) - in the sheet twice:', '  Old Card  ' + ARROW + '  OLD CARD (7777)', 'Run Finance > Update everything to merge them.'];
  assert.ok(mail.body.indexOf(block.join('\n')) > 0, mail.body);
  assert.ok(F.accountsById(env)['ACT-old'] && F.accountsById(env)['ACT-new'], 'both rows are still there');
  assert.ok(reportLines(stored(env, R + '2026-11-28 08.00 Monthly - short.pdf').text).indexOf(block[0]) >= 0);
});

test('monthly: a rename by the bank is in the email once the bridge sends it', () => {
  const env = household(makeEnv(), (b) => {
    allToday(env)(b);
    b.accounts[0].name = 'CHK PLUS (1111)';
  });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK'), 'a rename is information, not an alarm');
  assert.ok(mail.body.includes('RENAMED BY THE INSTITUTION (1):\n  Alpha Checking: "CHECKING (1111)" is now "CHK PLUS (1111)"'), mail.body);
});

test('monthly: a row gone from the Accounts tab is in the subject and the email - and the record a manual update leaves is NOT moved', () => {
  const env = household(makeEnv());
  env.ctx.runBridgeUpdate_('t'); // a manual update remembers which accounts there are
  const row = F.accountsById(env)['manual-0001']._row;
  env.fake.sheet('Accounts').deleteRow(row);
  const baseline = baselineProps(env);
  env.fake.state.mails.length = 0;
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 row missing'));
  assert.ok(mail.body.includes('MISSING FROM THE ACCOUNTS TAB (1):\n  Rent -- gone since the last update\nFile > Version history shows when, and can bring it back.'), mail.body);
  assert.strictEqual(baselineProps(env), baseline, 'the monthly job leaves the record alone');
  const manual = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(manual.includes('MISSING FROM THE ACCOUNTS TAB (1):\n  Rent -- gone since the last update'), 'so the next manual update still says it:\n' + manual);
});

test('monthly: a row the bridge puts back is both missing (what you typed is gone) and new (it has no nickname)', () => {
  const env = household(makeEnv());
  env.ctx.runBridgeUpdate_('t');
  env.fake.sheet('Accounts').deleteRow(F.accountsById(env)['ACT-alpha-sav']._row);
  env.fake.state.mails.length = 0;
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 new account, 1 row missing'));
  assert.ok(mail.body.includes('Alpha Savings -- gone since the last update; the bridge added it again as a new row'), mail.body);
  assert.ok(mail.body.includes('NEW ACCOUNT (1) - not named by you yet:\n  SAVINGS (2222) -- Alpha Bank'), mail.body);
});

test('monthly: the report never moves the record of accounts - a manual update after it still has everything to say', () => {
  const env = makeEnv();
  household(env, withMystery(env));
  const before = baselineProps(env);
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(baselineProps(env), before, 'no baseline written');
  const text = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(/NEW ACCOUNT \(1\)/.test(text) && /MYSTERY/.test(text), text);
});

test('monthly: Drive failing - the email still goes out with the PDFs attached, a warning, and a row in the Update log', () => {
  const env = household(makeEnv());
  env.fake.drive.fail('getFolderById', 'Drive is down');
  env.ctx.runMonthlyMaintenance();
  const s = env.fake.state;
  assert.strictEqual(s.mails.length, 1);
  const mail = s.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 warning'));
  assert.ok(mail.body.includes('WARNINGS (1)\n' + BULLET + ' The report files were not saved: The Finance folder could not be opened in Drive: Drive is down'), mail.body);
  assert.strictEqual(mail.attachments.length, 2, 'the PDFs were made, so they are attached even though they could not be saved');
  same(F.updateLogRows(env), [{ when: '2026-11-28 08:00', run: 'monthly', level: 'warning', message: 'The report files were not saved: The Finance folder could not be opened in Drive: Drive is down' }]);
  same(env.fake.drive.tree(), ['Finance/']);
});

test('monthly: Google refusing to make the PDF - no attachment (not even an empty list), nothing in Drive, one warning, the email goes out', () => {
  const env = household(makeEnv());
  env.fake.drive.fail('getAs', 'Conversion refused');
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 warning'));
  assert.ok(mail.body.includes('The report files were not saved: Google could not make the PDF: Conversion refused'), mail.body);
  assert.strictEqual('attachments' in mail.options, false, 'the mail was sent as it always was');
  same(env.fake.drive.tree(), ['Finance/']);
});

test('monthly: the attachments travel in the mail options, next to the HTML body', () => {
  const env = household(makeEnv());
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails[0].options.attachments.length, 2);
  assert.strictEqual(typeof env.fake.state.mails[0].options.htmlBody, 'string');
});

test('monthly: older reports that cannot be moved are warnings in the email and in the Update log', () => {
  const env = household(makeEnv());
  env.ctx.runMonthlyMaintenance();
  env.fake.setNow('2026-12-28T14:00:00Z');
  env.fake.drive.fail('moveTo', 'Drive says no');
  env.fake.state.mails.length = 0;
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.ok(/, 2 warnings /.test(mail.subject), mail.subject);
  assert.ok(mail.body.includes('The older report "2026-11-28 08.00 Monthly - short.pdf" could not be moved to the Archive: Drive says no'), mail.body);
  assert.strictEqual(F.updateLogRows(env).filter((r) => r.run === 'monthly' && r.level === 'warning').length, 2);
});

test('monthly: a job that has run too long makes no files - the warning says so and the email (with its account blocks) still goes out', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: withMystery(env) });
  F.stubArchives(env);
  F.seedBridges(env, ['bridge.test'], () => {
    env.fake.setNow('2026-11-28T14:06:00Z'); // six minutes in
    return { code: 200, body: F.householdBody(env, withMystery(env)) };
  });
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 warning, 1 new account'));
  assert.ok(mail.body.includes('The report files were skipped: the job had already run for 6 minutes, and its email must still go out.'), mail.body);
  assert.ok(mail.body.includes('NEW ACCOUNT (1)'), 'the account checks still ran');
  same([mail.attachments.length, env.fake.state.drive.calls], [0, []]);
});

test('monthly: the time limit is a limit - four minutes still make the files, a little over four do not', () => {
  [['2026-11-28T14:04:00Z', true], ['2026-11-28T14:04:30Z', false]].forEach(([when, makes]) => {
    const env = makeEnv();
    F.seedHousehold(env, { body: allToday(env) });
    F.stubArchives(env);
    F.seedBridges(env, ['bridge.test'], () => {
      env.fake.setNow(when);
      return { code: 200, body: F.householdBody(env, allToday(env)) };
    });
    env.ctx.runMonthlyMaintenance();
    assert.strictEqual(env.fake.state.mails[0].attachments.length, makes ? 2 : 0, when);
  });
});

test('monthly: if the Accounts tab cannot be read at the start there is no report - and the email still goes out with the cause', () => {
  const env = household(makeEnv());
  const real = env.ctx.readAccountRecords_;
  let calls = 0;
  env.ctx.readAccountRecords_ = (now) => {
    if (calls++ === 0) throw env.run("new Error('the tab is unreadable')");
    return real(now);
  };
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 warning'));
  assert.ok(mail.body.includes('The account checks could not run, so there is no report: the tab is unreadable'), mail.body);
  same([mail.attachments.length, env.fake.drive.tree()], [0, ['Finance/']]);
  same(F.updateLogRows(env).map((r) => r.level), ['warning']);
});

test('monthly: if the list of accounts without current data cannot be made there is no report - a clean-looking report must not hide it', () => {
  const env = household(makeEnv());
  env.ctx.readNotUpdatedAccounts_ = () => { throw env.run("new Error('freshness broke')"); };
  env.ctx.runMonthlyMaintenance();
  const mail = env.fake.state.mails[0];
  assert.ok(/^\[Finance\] Monthly update: FAILED/.test(mail.subject), mail.subject);
  assert.ok(mail.body.includes('The account checks could not run, so there is no report: the list of accounts without current data could not be read'), mail.body);
  same([mail.attachments.length, env.fake.drive.tree()], [0, ['Finance/']]);
});

test('monthly: whatever the report code throws, the email still goes out - and says the report step failed', () => {
  const env = household(makeEnv());
  env.ctx.monthlyExtrasParts_ = () => { throw env.run("new Error('an unforeseen bug')"); };
  env.ctx.runMonthlyMaintenance();
  assert.strictEqual(env.fake.state.mails.length, 1);
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, subject('OK, 1 warning'));
  assert.ok(mail.body.includes('The report step failed, so there is no report: an unforeseen bug'), mail.body);
  assert.strictEqual(mail.attachments.length, 0);
});

test('monthly: a failed step is in the PDFs as ERRORS, with the bridge that was not reached; the full report lists every step', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: allToday(env) });
  F.stubArchives(env);
  F.seedBridges(env, ['bridge.test', 'bridge2.test'], (host) =>
    host === 'bridge.test' ? { code: 200, body: F.householdBody(env, allToday(env)) } : { code: 500, body: 'down' }
  );
  env.ctx.runMonthlyMaintenance();
  const short = reportLines(stored(env, R + '2026-11-28 08.00 Monthly - short.pdf').text);
  assert.ok(short.indexOf('ERRORS (1) - a step of the monthly job failed:') === 0, short.join('\n'));
  assert.ok(short.some((l) => /^Bridge health: 1 of 2 bridge\(s\) unreachable:/.test(l)), short.join('\n'));
  assert.ok(short.some((l) => /^BRIDGE NOT REACHED \(1 of 2\)/.test(l)), short.join('\n'));
  const full = reportLines(stored(env, R + '2026-11-28 08.00 Monthly - full.pdf').text);
  assert.ok(full.some((l) => /^FAILED {2}Bridge health: 1 of 2 bridge\(s\) unreachable/.test(l)), full.join('\n'));
  assert.ok(full.some((l) => /^FAILED {2}b2 bridge2\.test/.test(l)) && full.some((l) => /^OK {6}b1 bridge\.test - 4 account\(s\)/.test(l)), full.join('\n'));
  assert.ok(/^\[Finance\] Monthly update: FAILED/.test(env.fake.state.mails[0].subject));
  noSecretAnywhere(env);
});

test('monthly: the next month\'s report archives this month\'s, and the manual and monthly reports are archived alike', () => {
  const env = household(makeEnv());
  env.ctx.menuUpdateEverythingReport();
  env.fake.setNow('2026-11-28T14:05:00Z');
  env.ctx.runMonthlyMaintenance();
  env.fake.setNow('2026-12-28T14:00:00Z');
  env.ctx.runMonthlyMaintenance();
  same(env.fake.drive.files().map((f) => f.path.replace(R, '')), [
    '2026-12-28 08.00 Monthly - full.pdf', '2026-12-28 08.00 Monthly - short.pdf',
    'Archive/2026-11/2026-11-28 08.00 Update - full.pdf', 'Archive/2026-11/2026-11-28 08.00 Update - short.pdf',
    'Archive/2026-11/2026-11-28 08.05 Monthly - full.pdf', 'Archive/2026-11/2026-11-28 08.05 Monthly - short.pdf',
  ]);
});

// ======================================================= the pieces of the email ===

test('monthly email: the subject adds new accounts and missing rows - singular and plural - after the verdict and the warnings', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const steps = [{ name: 'Bridges reachable', status: 'OK', detail: '1 of 1' }];
  const fresh = { bridgeAccounts: 1, current: 1, included: [], excluded: [] };
  const info = (extras, warnings) => ({ tz: env.fake.tz, sheetName: 'Finance 7.0', sheetUrl: 'https://example.test/s', warnings: warnings || [], extras });
  const subj = (extras, warnings, s, f) => env.ctx.buildMonthlyReport_(D('2026-11-28T14:00:00Z'), s || steps, f || fresh, info(extras, warnings)).subject.replace('[Finance] Monthly update: ', '').replace(' ' + DASH + ' 2026-11-28', '');
  const x = (n, m) => ({ blocks: [], newAccounts: n, missingRows: m });
  assert.strictEqual(subj(x(0, 0)), 'OK');
  assert.strictEqual(subj(undefined), 'OK');
  assert.strictEqual(subj(x(1, 0)), 'OK, 1 new account');
  assert.strictEqual(subj(x(2, 0)), 'OK, 2 new accounts');
  assert.strictEqual(subj(x(0, 1)), 'OK, 1 row missing');
  assert.strictEqual(subj(x(0, 3)), 'OK, 3 rows missing');
  assert.strictEqual(subj(x(1, 2), ['w1']), 'OK, 1 warning, 1 new account, 2 rows missing');
  const stale = { bridgeAccounts: 2, current: 1, excluded: [], included: [{ account_id: 'A', label: 'Card', institution: '', link: '', lastUpdated: D('2025-12-31T18:00:00Z'), ageDays: 300 }] };
  assert.strictEqual(subj(x(2, 0), ['w1', 'w2'], steps, stale), '1 account not updated, 2 warnings, 2 new accounts');
  assert.strictEqual(subj(x(1, 0), [], [{ name: 'Bridge health', status: 'FAILED', detail: 'x' }], stale), 'FAILED, 1 account not updated, 1 new account');
});

test('monthly email: the account blocks come right after the opening, in both the text and the HTML, and the HTML is escaped', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const blocks = ['NEW ACCOUNT (1) - not named by you yet:\n  <b>x</b> -- Bank\nKnow it?', 'RENAMED BY THE INSTITUTION (1):\n  "A" is now "B"'];
  const report = env.ctx.buildMonthlyReport_(
    D('2026-11-28T14:00:00Z'),
    [{ name: 'Bridges reachable', status: 'OK', detail: '1 of 1' }],
    { bridgeAccounts: 1, current: 0, excluded: [], included: [{ account_id: 'A', label: 'Card', institution: '', link: '', lastUpdated: D('2025-12-31T18:00:00Z'), ageDays: 300 }] },
    { tz: env.fake.tz, sheetName: 'Finance 7.0', sheetUrl: 'https://example.test/s', extras: { blocks, newAccounts: 1, missingRows: 0 } }
  );
  const t = report.text;
  assert.ok(t.indexOf('Month by month') < t.indexOf(blocks[0]) && t.indexOf(blocks[0]) < t.indexOf(blocks[1]) && t.indexOf(blocks[1]) < t.indexOf('NOT UPDATED (1)'), t);
  assert.ok(report.html.indexOf('NEW ACCOUNT (1)') < report.html.indexOf('RENAMED BY') && report.html.indexOf('RENAMED BY') < report.html.indexOf('NOT UPDATED (1)'), report.html);
  assert.ok(report.html.includes('&lt;b&gt;x&lt;/b&gt; -- Bank') && !report.html.includes('<b>x</b>'), report.html);
});

test('monthly email: with no extras it is byte for byte what it was before the report files existed', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const args = () => [
    D('2026-11-28T14:00:00Z'),
    [{ name: 'Bridges reachable', status: 'OK', detail: '1 of 1' }, { name: 'Old balances archived', status: 'FAILED', detail: 'quota' }],
    { bridgeAccounts: 1, current: 0, excluded: [], included: [{ account_id: 'A', label: 'Card', institution: 'Bank', link: '', lastUpdated: D('2025-12-31T18:00:00Z'), ageDays: 300 }] },
  ];
  const base = { tz: env.fake.tz, sheetName: 'Finance 7.0', sheetUrl: 'https://example.test/s', warnings: ['w'] };
  const without = env.ctx.buildMonthlyReport_(...args(), base);
  const empty = env.ctx.buildMonthlyReport_(...args(), Object.assign({ extras: { blocks: [], newAccounts: 0, missingRows: 0 } }, base));
  same(empty, without);
});

test('monthly report text: failed steps become an ERRORS block; a step that was only skipped is left out; nothing failed means no block', () => {
  const env = makeEnv();
  const steps = [
    { name: 'Bridges reachable', status: 'FAILED', detail: 'All bridges failed:\n  b1 down' },
    { name: 'Accounts refreshed from the bridges', status: 'FAILED', detail: 'Skipped: the bridges could not be fetched.' },
    { name: 'Old balances archived', status: 'FAILED', detail: undefined },
    { name: 'Accounts with current data', status: 'OK', detail: '3 of 3' },
  ];
  assert.strictEqual(
    env.ctx.monthlyErrorsText_(steps),
    ['ERRORS (2) - a step of the monthly job failed:', '  Bridges reachable: All bridges failed: b1 down', '  Old balances archived: '].join('\n')
  );
  assert.strictEqual(env.ctx.monthlyErrorsText_([steps[3]]), '');
  assert.strictEqual(env.ctx.monthlyErrorsText_([]), '');
});

test('monthly report text: the details list every step, then the bridges - or only the steps when no bridge could be fetched', () => {
  const env = makeEnv();
  const steps = [{ name: 'Bridges reachable', status: 'OK', detail: '1 of 2\n(b1: 4)' }, { name: 'Bridge health', status: 'FAILED', detail: 'x' }, { name: 'Old balances archived', status: 'OK', detail: '' }];
  const bridges = [{ id: 'b1', host: 'bridge.test', ok: true, accounts: 4 }, { id: 'b2', host: 'bridge2.test', ok: false, accounts: 0 }];
  const withBridges = env.ctx.formatMonthlyDetails_(steps, bridges).split('\n');
  same(withBridges.slice(0, 6), ['DETAILS', 'Monthly steps:', '  OK      Bridges reachable: 1 of 2 (b1: 4)', '  FAILED  Bridge health: x', '  OK      Old balances archived', '']);
  assert.ok(withBridges[6] === 'Institution bridges:' && /OK {6}b1 bridge\.test - 4 account/.test(withBridges[7]) && /FAILED {2}b2 bridge2\.test/.test(withBridges[8]), withBridges.join('\n'));
  same(env.ctx.formatMonthlyDetails_(steps, null).split('\n'), ['DETAILS', 'Monthly steps:', '  OK      Bridges reachable: 1 of 2 (b1: 4)', '  FAILED  Bridge health: x', '  OK      Old balances archived']);
});

test('the accounts before a monthly run: read once, never thrown - a damaged tab is an error text, not a crash', () => {
  const env = household(makeEnv());
  const ok = env.ctx.captureAccountsBefore_();
  same([ok.error, ok.records.length, ok.baseline], ['', 5, null]);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(Object.keys(env.ctx.captureAccountsBefore_().baseline.byId).length, 5, 'and the record of the last manual update with it');
  delete env.fake.state.sheets.Accounts;
  const broken = env.ctx.captureAccountsBefore_();
  same([broken.records, broken.baseline], [null, null]);
  assert.ok(/Accounts/.test(broken.error) && broken.error.length > 0, broken.error);
});

test('the account list: one function answers for the manual update and the monthly job, and it reads the tab as it is NOW', () => {
  const env = makeEnv();
  household(env, withMystery(env));
  const start = env.ctx.readAccountRecords_(new env.ctx.Date());
  env.ctx.runBridgeUpdate_('t');
  const list = env.ctx.checkAccountList_(start, null, [], new env.ctx.Date());
  same(list.records.map((r) => r.id).sort(), ['ACT-alpha-chk', 'ACT-alpha-sav', 'ACT-beta-card', 'ACT-gamma-card', 'ACT-unknown', 'manual-0001']);
  same([list.accountsBefore, list.check.unnamed.map((u) => u.record.id), list.renamed, list.missing], [5, ['ACT-unknown'], [], []]);
});
