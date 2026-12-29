'use strict';
/**
 * The Update log tab: where warnings and errors of unattended runs are kept.
 *
 * WHAT MUST STAY TRUE
 *   - Every warning and error of a manual update and of the monthly job ends
 *     up as a row you can read later (Google keeps run logs for 7 days only).
 *   - Nothing is written when there is nothing to say.
 *   - It can never make an update fail.
 *   - No credential ever reaches it.
 */

const assert = require('assert');
const { suite, makeEnv, same, armWrites } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('update-log');

const at = (env, iso) => env.fake.D(iso);

test('rows: when (local time), run, level and message - newest at the bottom', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.recordUpdateLog_('manual', 'warning', ['first', 'second'], at(env, '2026-11-28T14:05:00Z'));
  env.ctx.recordUpdateLog_('monthly', 'error', ['third'], at(env, '2026-11-29T01:30:00Z'));
  same(F.updateLogRows(env), [
    { when: '2026-11-28 08:05', run: 'manual', level: 'warning', message: 'first' },
    { when: '2026-11-28 08:05', run: 'manual', level: 'warning', message: 'second' },
    { when: '2026-11-28 19:30', run: 'monthly', level: 'error', message: 'third' },
  ]);
  same(env.fake.sheet('Update log').cells[0], Array.from(env.CONFIG.UPDATE_LOG_COLUMNS), 'header');
  assert.strictEqual(env.fake.sheet('Update log').frozenRows, 1);
  same(env.fake.sheet('Update log').formats[1], '@', 'the when column is text, so Sheets keeps the minutes');
});

test('nothing to say, nothing written - not even an empty tab', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const result = env.ctx.recordUpdateLog_('manual', 'warning', [], at(env, '2026-11-28T14:05:00Z'));
  same(result, { written: 0 });
  assert.strictEqual(env.fake.sheet('Update log'), undefined);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(env.fake.sheet('Update log'), undefined, 'a clean update leaves no Update log');
});

test('text that could be taken for a formula is stored as text', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.recordUpdateLog_('manual', 'error', ['=IMPORTDATA("http://example.invalid")', '+1', '-1', '@SUM(1)', 'plain'], at(env, '2026-11-28T14:05:00Z'));
  F.updateLogRows(env).forEach((r) => assert.ok(!/^[=+\-@]/.test(r.message) || r.message === 'plain', 'stored as text: ' + r.message));
  assert.strictEqual(F.updateLogRows(env)[4].message, 'plain');
});

test('only the newest rows are kept (the limit is CONFIG.SETTINGS.UPDATE_LOG_MAX_ROWS)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.CONFIG.SETTINGS.UPDATE_LOG_MAX_ROWS = 5;
  env.ctx.recordUpdateLog_('manual', 'warning', ['m1', 'm2', 'm3', 'm4'], at(env, '2026-11-28T14:05:00Z'));
  env.ctx.recordUpdateLog_('manual', 'warning', ['m5', 'm6', 'm7'], at(env, '2026-11-28T14:06:00Z'));
  same(F.updateLogRows(env).map((r) => r.message), ['m3', 'm4', 'm5', 'm6', 'm7']);
  assert.strictEqual(env.fake.sheet('Update log').cells[0][0], 'when', 'the header is never trimmed');
});

test('the tab is protected (warning only) once, however often it is written', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  for (let i = 0; i < 3; i++) env.ctx.recordUpdateLog_('manual', 'warning', ['x'], at(env, '2026-11-28T14:05:00Z'));
  const p = env.fake.sheet('Update log').getProtections();
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].isWarningOnly(), true);
});

test('a deleted Update log is made again (older rows are gone, and nothing fails)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.recordUpdateLog_('manual', 'warning', ['old'], at(env, '2026-11-28T14:05:00Z'));
  delete env.fake.state.sheets['Update log'];
  env.ctx.recordUpdateLog_('manual', 'warning', ['new'], at(env, '2026-11-28T14:06:00Z'));
  same(F.updateLogRows(env).map((r) => r.message), ['new']);
});

test('it can NEVER fail an update: if the tab cannot be made the error is swallowed and logged', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  const book = env.ctx.SpreadsheetApp.getActiveSpreadsheet();
  book.insertSheet = () => {
    throw new Error('Service Spreadsheets timed out');
  };
  const result = env.ctx.recordUpdateLog_('manual', 'error', ['x'], at(env, '2026-11-28T14:05:00Z'));
  assert.strictEqual(result.written, 0);
  assert.ok(/timed out/.test(result.error));
  assert.ok(env.fake.state.logs.some((l) => /The Update log could not be written \(ignored\)/.test(l)));
});

test('a manual update whose bridges all fail is recorded, without any credential', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.seedBridges(env, ['bridge.test'], () => ({ code: 503, body: 'try later' }));
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /All 1 institution bridge\(s\) failed\. Nothing was written\./);
  const rows = F.updateLogRows(env);
  assert.strictEqual(rows.length, 1);
  same([rows[0].run, rows[0].level], ['manual', 'error']);
  assert.ok(/HTTP 503/.test(rows[0].message));
  assert.ok(!/testpass|testuser/.test(JSON.stringify(rows)), 'no credential in the log');
});

test('a manual update that fails LATE (after the fetch) is recorded too', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t'); // settle: the Retired ids tab and its backup exist from here on
  const arm = armWrites(env, 2);
  assert.throws(() => env.ctx.runBridgeUpdate_('t'), /INJECTED FAILURE at change #2/);
  arm.disarm();
  const rows = F.updateLogRows(env);
  assert.strictEqual(rows.length, 1);
  assert.ok(/INJECTED FAILURE at change #2/.test(rows[0].message), 'the cause is in the log: ' + rows[0].message);
  assert.strictEqual(rows[0].run, 'manual');
});

test('the dialog of "Update from bridges" and "Update everything" show the failure AND it is in the log', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  F.seedBridges(env, ['bridge.test'], () => ({ code: 500, body: 'down' }));
  env.ctx.updateFromBridges();
  assert.ok(/Update from bridges failed/.test(env.fake.state.alerts[0].title));
  env.ctx.menuUpdateEverything();
  assert.strictEqual(F.updateLogRows(env).filter((r) => r.level === 'error').length, 2, 'one row per failed run');
});
