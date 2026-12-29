'use strict';
/**
 * Retired ids in the real flows: the merge writes the record, the next update
 * obeys it, and the monthly job obeys it too - and says so when it matters.
 *
 * THE STORY THESE TESTS TELL (the one that happened on 2 Dec 2026)
 *   An account comes back from the bank under a new id. The merge gives your
 *   row the new id. The bridges keep sending the OLD id as a dead account.
 *   Without the record, the next update adds the old id back as a new row,
 *   raises a false NEW ACCOUNT alert and pulls the merged transactions back
 *   under the old id. With it, none of that happens.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('retired-ids-flow');

/** The dash in the email subject and the bullet in its lines (built from codes: no accents typed in this file). */
const DASH = String.fromCharCode(0x2014);
const BULLET = String.fromCharCode(0x2022);

const DELTA_OLD = {
  account_id: 'ACT-delta-old', nickname: 'Delta Checking', type: 'Checking', person: 'Jude', include: true,
  balance: 10, institution: 'Delta Bank', account_name: 'CHECKING (5555)', at: '2026-10-26T12:00:00Z',
  account_note: 'pays the bills',
};
const DELTA_NEW = {
  account_id: 'ACT-delta-new', include: true, balance: 12, institution: 'Delta Bank',
  account_name: 'CHK (5555)', at: '2026-11-28T09:00:00Z',
};

/**
 * The household plus ONE account that came back under a new id:
 *   ACT-delta-old  "Delta Checking", yours, data from 26 Oct   (not updated)
 *   ACT-delta-new  no nickname, current, same last digits      (the new row)
 * The bridge sends BOTH, the old one still with its old data.
 */
function pairWorld(env, opts) {
  opts = opts || {};
  return F.seedHousehold(env, {
    accounts: F.HOUSEHOLD.concat([DELTA_OLD, DELTA_NEW]),
    extraBalance: [
      F.balRow(env, '2026-10-20T14:00:00Z', 'ACT-delta-old', 'CHECKING (5555)', 10),
      F.balRow(env, '2026-11-24T14:00:00Z', 'ACT-delta-new', 'CHK (5555)', 11),
    ],
    extraTransactions: [
      F.txRow(env, '2026-10-20T17:00:00Z', 'Delta Checking', -20, 'Rent share', 'ACT-delta-old', 'TRN-D1'),
      F.txRow(env, '2026-11-25T17:00:00Z', ' >>CHK (5555)', -7, 'Lunch', 'ACT-delta-new', 'TRN-D2'),
    ].concat(opts.extraTransactions || []),
    body: (b) => {
      b.accounts.push(
        F.rawAccount(env, 'ACT-delta-new', 'CHK (5555)', 'Delta Bank', 12, '2026-11-28T10:00:00Z', [
          F.rawTx(env, 'TRN-D2', '2026-11-25T17:00:00Z', -7, 'Lunch'),
        ]),
        F.rawAccount(env, 'ACT-delta-old', 'CHECKING (5555)', 'Delta Bank', 10, '2026-10-26T12:00:00Z', [
          F.rawTx(env, 'TRN-D1', '2026-10-20T17:00:00Z', -20, 'Rent share'),
        ])
      );
      if (opts.body) opts.body(b);
    },
  });
}

const merge = (env) => {
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
};
const lastDialog = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];

// ===================================================== the merge writes the record ===

test('merge: the old id is on the Retired ids tab afterwards - who it was, what replaced it, its last data day', () => {
  const env = makeEnv();
  pairWorld(env);
  merge(env);
  const line = F.retiredRows(env).find((r) => r.old_id === 'ACT-delta-old');
  same(line, {
    old_id: 'ACT-delta-old', account: 'Delta Checking', new_id: 'ACT-delta-new', last_data_on: '2026-10-26',
    retired_on: '2026-11-28', how: 'merge', last_seen: '', active: 'yes', note: '',
  });
  assert.ok(env.ctx.readRetiredIdsBackup_().lines.some((l) => l.old_id === 'ACT-delta-old'), 'and in the backup copy');
  assert.strictEqual(F.accountsById(env)['ACT-delta-old'], undefined, 'the old row is gone');
  assert.strictEqual(F.accountsById(env)['ACT-delta-new'].nickname, 'Delta Checking', 'the new row carries your name');
  same(structuralProblems(env), []);
});

test('merge: saying No records nothing - the old id stays yours, and the question comes back', () => {
  const env = makeEnv();
  pairWorld(env);
  env.fake.answerQuestions('NO');
  env.ctx.menuUpdateEverything();
  assert.ok(!F.retiredRows(env).some((r) => r.old_id === 'ACT-delta-old'), 'not retired');
  assert.ok(F.accountsById(env)['ACT-delta-old'], 'the row is still there');
  env.fake.state.alerts.length = 0;
  env.ctx.menuUpdateEverything();
  assert.ok(env.fake.state.alerts.some((a) => a.buttons === 'YES_NO'), 'asked again');
});

test('merge: a record that cannot be trusted stops the merge before anything moves', () => {
  const env = makeEnv();
  pairWorld(env);
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).forEach((k) => delete env.fake.state.props[k]);
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  let thrown = null;
  try {
    env.ctx.mergeAccountPairs_([{ oldId: 'ACT-delta-old', newId: 'ACT-delta-new' }]);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown && /backup copy cannot be found/.test(thrown.message), thrown && thrown.message);
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before, 'nothing moved');
  assert.ok(F.accountsById(env)['ACT-delta-old'], 'your row is untouched');
});

test('merge: a merge repeated after it stopped half-way lists the old id once', () => {
  const env = makeEnv();
  pairWorld(env);
  env.ctx.runBridgeUpdate_('t');
  // Record first, then fail the next change: the record is written, the merge is not finished.
  const { armWrites } = require('../harness.cjs');
  const arm = armWrites(env, 0);
  arm.disarm();
  env.ctx.recordRetiredIds_([{ oldId: 'ACT-delta-old', newId: 'ACT-delta-new', name: 'Delta Checking', lastData: null }], new env.ctx.Date());
  env.ctx.mergeAccountPairs_([{ oldId: 'ACT-delta-old', newId: 'ACT-delta-new' }]);
  assert.strictEqual(F.retiredRows(env).filter((r) => r.old_id === 'ACT-delta-old').length, 1);
  same(structuralProblems(env), []);
});

test('merge: EVERY transaction of the merged account carries your nickname - the ones moved from the old id and the new id\'s own - even when they were stored under an older label', () => {
  // The account was imported before it had a nickname, so its first transactions still
  // carry the label it had then. After the merge one account must show under one name.
  const env = makeEnv();
  pairWorld(env, {
    extraTransactions: [F.txRow(env, '2026-10-05T17:00:00Z', ' >>CHECKING (5555)', -9, 'Coffee', 'ACT-delta-old', 'TRN-D0')],
  });
  const ids = ['TRN-D0', 'TRN-D1', 'TRN-D2'];
  const before = F.transactionsById(env);
  same(ids.map((id) => before[id].nickname), [' >>CHECKING (5555)', 'Delta Checking', ' >>CHK (5555)'], 'the world starts with three different labels');
  merge(env);
  const after = F.transactionsById(env);
  same(ids.map((id) => [after[id].account_id, after[id].nickname]), ids.map(() => ['ACT-delta-new', 'Delta Checking']));
  assert.ok(Object.keys(before).every((id) => Object.prototype.hasOwnProperty.call(after, id)), 'no transaction that was there is lost');
  same(structuralProblems(env), []);
});

test('merge: a transaction stored under the new id with the same day and amount as an old-id one is the same purchase - only one of the two stays', () => {
  // The bank sent the purchase under both ids, with different descriptions.
  const env = makeEnv();
  pairWorld(env, {
    extraTransactions: [
      F.txRow(env, '2026-11-20T17:00:00Z', 'Delta Checking', -12.5, 'COFFEE SHOP #12', 'ACT-delta-old', 'TRN-D3'),
      F.txRow(env, '2026-11-20T17:00:00Z', ' >>CHK (5555)', -12.5, 'Coffee Shop', 'ACT-delta-new', 'TRN-D4'),
    ],
  });
  merge(env);
  const after = F.transactionsById(env);
  const sameDay = Object.keys(after).filter((id) => ['TRN-D3', 'TRN-D4'].indexOf(id) >= 0);
  assert.strictEqual(sameDay.length, 1, 'one of the two copies is gone: ' + sameDay.join(', '));
  assert.strictEqual(after[sameDay[0]].account_id, 'ACT-delta-new');
  assert.strictEqual(after[sameDay[0]].nickname, 'Delta Checking');
});

// ============================================ what the next update does about it ===

test('after a merge the bridges still send the old id: no new row, no alert, no transaction pulled back', () => {
  const env = makeEnv();
  pairWorld(env);
  merge(env);
  const transactionsAfterMerge = tabState(env, ['Transaction']);
  const accountsAfterMerge = Object.keys(F.accountsById(env)).sort();
  assert.strictEqual(F.transactionsById(env)['TRN-D1'].account_id, 'ACT-delta-new', 'moved by the merge');

  env.fake.state.alerts.length = 0;
  env.ctx.menuUpdateEverything();

  const dialog = lastDialog(env).message;
  assert.ok(!/NEW ACCOUNT/i.test(dialog), 'no false new-account alert:\n' + dialog);
  assert.ok(/Retired ids ignored: 1 \(the bridges still send it\)\./.test(dialog), dialog);
  same(Object.keys(F.accountsById(env)).sort(), accountsAfterMerge, 'no row came back');
  assert.strictEqual(F.transactionsById(env)['TRN-D1'].account_id, 'ACT-delta-new', 'the transaction stayed with the new id');
  assert.strictEqual(F.transactionsById(env)['TRN-D1'].nickname, 'Delta Checking');
  assert.strictEqual(tabState(env, ['Transaction']), transactionsAfterMerge, 'the Transaction tab did not change at all');
  assert.ok(!F.balanceLines(env).some((l) => /2026-11-28\|ACT-delta-old/.test(l)), 'no balance reading for the old id');
  assert.strictEqual(F.dashboardById(env)['ACT-delta-old'], undefined, 'not on the Dashboard');
  assert.strictEqual(F.retiredRows(env).find((r) => r.old_id === 'ACT-delta-old').last_seen, '2026-11-28', 'last_seen says the bridges still send it');
  same(structuralProblems(env), []);
});

test('control: with that line switched off, the SAME update brings the old id back and pulls its transaction back', () => {
  // This is what the record prevents. If this test ever stops failing the way
  // it does, the test above no longer proves anything.
  const env = makeEnv();
  pairWorld(env);
  merge(env);
  const sheet = env.fake.sheet('Retired ids');
  for (let r = 2; r <= sheet.getLastRow(); r++) if (sheet._get(r, 1) === 'ACT-delta-old') sheet._set(r, 8, 'no');

  env.fake.state.alerts.length = 0;
  env.ctx.menuUpdateEverything();

  assert.ok(F.accountsById(env)['ACT-delta-old'], 'the old id is a row again');
  assert.ok(/NEW ACCOUNT/i.test(lastDialog(env).message), 'and a false new-account alert');
  assert.strictEqual(F.transactionsById(env)['TRN-D1'].account_id, 'ACT-delta-old', 'and the merged transaction was pulled back');
});

test('the manual update repeated three times in a row changes nothing after the first', () => {
  const env = makeEnv();
  pairWorld(env);
  merge(env);
  env.ctx.menuUpdateEverything();
  const settled = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard', 'Retired ids']);
  env.ctx.menuUpdateEverything();
  env.ctx.menuUpdateEverything();
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard', 'Retired ids']), settled);
});

test('update dialog: the retired-ids block comes before NEW ACCOUNTS; a clean run adds only one short line', () => {
  const env = makeEnv();
  const OLD = 'ACT-alpha-chk-old';
  F.seedHousehold(env, {
    body: (b) => {
      b.accounts.push(F.rawAccount(env, OLD, 'CHECKING (1111)', 'Alpha Bank', 0.03, '2026-11-28T09:00:00Z'));
      b.accounts.push(F.rawAccount(env, 'ACT-unknown', 'MYSTERY (9999)', 'Zeta Bank', 5, '2026-11-28T09:00:00Z'));
    },
  });
  env.ctx.recordRetiredIds_([{ oldId: OLD, newId: 'ACT-alpha-chk', name: 'Alpha Checking', lastData: env.fake.D('2026-10-26T12:00:00Z') }], new env.ctx.Date());
  const text = env.ctx.runBridgeUpdate_('t').summary;
  const retired = text.indexOf('RETIRED IDS - 1 thing needs a look:');
  const added = text.indexOf('NEW ACCOUNT');
  assert.ok(retired >= 0 && added > retired, 'order:\n' + text);
  assert.ok(/Also written to the Update log tab\./.test(text));
  assert.ok(/came back with current data \(2026-11-28\), so it was NOT ignored\. Is the account live again\?/.test(text));
});

// ====================================================================== monthly job ===

test('monthly job: a retired id the bridges still send is left out, and the report says so in one OK line', () => {
  const env = makeEnv();
  const OLD = 'ACT-alpha-chk-old';
  F.seedHousehold(env, {
    body: (b) => b.accounts.push(F.rawAccount(env, OLD, 'CHECKING (1111)', 'Alpha Bank', 0.03, '2026-10-26T12:00:00Z', [F.rawTx(env, 'TRN-9', '2026-10-20T10:00:00Z', -3, 'Old')])),
  });
  env.ctx.recordRetiredIds_([{ oldId: OLD, newId: 'ACT-alpha-chk', name: 'Alpha Checking', lastData: env.fake.D('2026-10-26T12:00:00Z') }], new env.ctx.Date());
  F.stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  assert.strictEqual(env.fake.state.mails.length, 1);
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, '[Finance] Monthly update: 1 account not updated ' + DASH + ' 2026-11-28');
  assert.ok(mail.body.indexOf(BULLET + ' Retired ids ignored: 1 (the bridges still send them)') >= 0, mail.body);
  assert.ok(mail.body.indexOf('WARNINGS') < 0, 'no warning section when there is nothing to warn about');
  assert.strictEqual(F.accountsById(env)[OLD], undefined, 'no row for it');
  assert.strictEqual(F.transactionsById(env)['TRN-9'], undefined, 'its transaction was not imported');
  same(F.updateLogRows(env), [], 'nothing needed a look, so the Update log stays empty');
});

test('monthly job: a retired id that comes back with current data - WARNINGS in the email, ", 1 warning" in the subject, a row in the Update log', () => {
  const env = makeEnv();
  const OLD = 'ACT-alpha-chk-old';
  F.seedHousehold(env, {
    body: (b) => b.accounts.push(F.rawAccount(env, OLD, 'CHECKING (1111)', 'Alpha Bank', 0.03, '2026-11-28T09:00:00Z')),
  });
  env.ctx.recordRetiredIds_([{ oldId: OLD, newId: 'ACT-alpha-chk', name: 'Alpha Checking', lastData: env.fake.D('2026-10-26T12:00:00Z') }], new env.ctx.Date());
  F.stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  const mail = env.fake.state.mails[0];
  // The id that came back is a bridge account with no nickname, so the account checks list it too.
  assert.ok(/, 1 warning, 1 new account /.test(mail.subject), mail.subject);
  assert.ok(/WARNINGS \(1\)\n. Retired id Alpha Checking \(ACT-alpha-chk-old\), replaced by ACT-alpha-chk, came back with current data/.test(mail.body), mail.body);
  assert.ok(/<p style="[^"]*">WARNINGS \(1\)<\/p>/.test(mail.htmlBody), 'and in the HTML part');
  assert.ok(mail.htmlBody.indexOf('Is the account live again?') > 0, 'with the text');
  const log = F.updateLogRows(env);
  assert.strictEqual(log.length, 1);
  same([log[0].when, log[0].run, log[0].level], ['2026-11-28 08:00', 'monthly', 'warning']);
  assert.ok(/came back with current data \(2026-11-28\)/.test(log[0].message));
});

test('monthly job: if the record cannot be trusted nothing is written, the subject says FAILED, and the Update log has the cause once', () => {
  const env = makeEnv();
  const OLD = 'ACT-alpha-chk-old';
  F.seedHousehold(env, {
    body: (b) => b.accounts.push(F.rawAccount(env, OLD, 'CHECKING (1111)', 'Alpha Bank', 0.03, '2026-10-26T12:00:00Z')),
  });
  env.ctx.runBridgeUpdate_('t');
  delete env.fake.state.sheets['Retired ids'];
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('RETIRED_IDS_BACKUP') === 0).forEach((k) => delete env.fake.state.props[k]);
  env.fake.state.mails.length = 0;
  const before = tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']);
  F.stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction', 'Dashboard']), before, 'no data written');
  const mail = env.fake.state.mails[0];
  assert.ok(/Monthly update: FAILED/.test(mail.subject), mail.subject);
  assert.ok(mail.body.indexOf('ERRORS\n' + BULLET + ' Bridges reachable: The "Retired ids" tab is missing') >= 0, mail.body);
  const errors = F.updateLogRows(env).filter((r) => r.level === 'error');
  assert.strictEqual(errors.length, 1, 'only the cause is logged, not every step that was skipped because of it');
  assert.ok(/^Bridges reachable: The "Retired ids" tab is missing/.test(errors[0].message));
  assert.strictEqual(errors[0].run, 'monthly');
});

test('monthly job: a new unknown account is added silently (as before) and is reported by the next manual update', () => {
  // Characterisation: the monthly job has no one to ask, so it never asks and never
  // merges. The account is added WITHOUT a nickname, so the next manual update
  // lists it as NEW. This test pins that safety net.
  // CHANGED ON PURPOSE (report files, Dec 2026): the monthly job now runs the account
  // checks, so its email lists the new account as well (NEW ACCOUNTS block, and
  // ", 1 new account" in the subject). The name of this test is kept as it was.
  const env = makeEnv();
  F.seedHousehold(env, {
    body: (b) => b.accounts.push(F.rawAccount(env, 'ACT-unknown', 'MYSTERY (9999)', 'Zeta Bank', 5, '2026-11-28T09:00:00Z')),
  });
  F.stubArchives(env);
  env.ctx.runMonthlyMaintenance();
  assert.ok(F.accountsById(env)['ACT-unknown'], 'added to the Accounts tab');
  assert.strictEqual(F.accountsById(env)['ACT-unknown'].nickname, '', 'without a nickname');
  assert.ok(/NEW ACCOUNT/i.test(env.fake.state.mails[0].body) && /MYSTERY/.test(env.fake.state.mails[0].body), 'the monthly email lists it too');
  assert.ok(/, 1 new account /.test(env.fake.state.mails[0].subject), env.fake.state.mails[0].subject);
  same([env.fake.state.alerts.length, env.fake.state.prompts.length], [0, 0], 'and asks nothing');
  const text = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(/NEW ACCOUNT/i.test(text) && /MYSTERY/.test(text), 'the next manual update does:\n' + text);
});
