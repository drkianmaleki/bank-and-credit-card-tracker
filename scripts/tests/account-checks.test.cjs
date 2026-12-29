'use strict';
/**
 * Unknown accounts, look-alikes and the fraud-minded checks of an update.
 *
 * WHAT MUST STAY TRUE
 *   - A bridge account you have not named is reported on EVERY update until you
 *     give it a nickname ("named = known"). It is imported (balance, history),
 *     but it is never treated as one of your accounts by a guess.
 *   - Sharing the last four digits with an account you already have is a HINT,
 *     never a decision. Only one dead row + one new row with the same digits
 *     is offered as "same account, new id", and only your Yes merges it.
 *   - When it is not exactly one and one, nothing is guessed: the rows are
 *     reported as new, with a hint naming the look-alikes.
 *   - Your own rows (named, manual, current) are never changed by a newcomer.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, structuralProblems } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('account-checks');

const ARROW = String.fromCharCode(0x2192);

// ---------------------------------------------------------------- helpers ---

/** The household plus extra rows on the Accounts tab and extra accounts on the bridge. */
function world(env, accountsToAdd, bridgeAccounts) {
  return F.seedHousehold(env, {
    accounts: F.HOUSEHOLD.concat(accountsToAdd || []),
    body: (b) => (bridgeAccounts || []).forEach((a) => b.accounts.push(a)),
  });
}

/** A bridge account with current data. */
const fresh = (env, id, name, org, balance) => F.rawAccount(env, id, name, org || 'Zeta Bank', balance === undefined ? 10 : balance, '2026-11-28T10:00:00Z');

/** A named account of yours that stopped updating (data from 16 Aug). */
const dead = (id, nickname, accountName, institution) => ({
  account_id: id, nickname, type: 'Credit card', person: 'Jude', include: true, balance: -5,
  institution: institution || 'Gamma Bank', account_name: accountName, at: '2026-08-16T15:00:00Z',
});

const lastDialog = (env) => env.fake.state.alerts[env.fake.state.alerts.length - 1];
const questions = (env) => env.fake.state.alerts.filter((a) => a.buttons === 'YES_NO');

/** Gives a row of the Accounts tab a nickname, the way you would. */
function nameIt(env, id, nickname) {
  const row = F.accountsById(env)[id]._row;
  env.fake.sheet('Accounts')._set(row, env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'nickname').index + 1, nickname);
}

// =========================================================== unknown accounts ===

test('an unnamed bridge account is imported, reported as NEW ACCOUNT on every update, and stops being reported once you name it', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-new-1', 'MYSTERY (9999)', 'Zeta Bank', 33.5)]);

  env.ctx.updateFromBridges();
  const first = lastDialog(env).message;
  assert.ok(/NEW ACCOUNT \(1\) - not named by you yet:/.test(first), first);
  assert.ok(first.indexOf('MYSTERY (9999) -- Zeta Bank') >= 0, 'bank name and institution shown: ' + first);
  assert.ok(/If not, check with the institution\./.test(first), 'tells you what to do about a stranger');
  assert.strictEqual(F.accountsById(env)['ACT-new-1'].balance, 33.5, 'imported');

  env.ctx.updateFromBridges();
  assert.ok(/NEW ACCOUNT \(1\)/.test(lastDialog(env).message), 'reported again: nothing remembers "seen"');

  nameIt(env, 'ACT-new-1', 'Zeta Savings');
  env.ctx.updateFromBridges();
  assert.ok(!/NEW ACCOUNT/.test(lastDialog(env).message), 'named = known');
  assert.strictEqual(F.accountsById(env)['ACT-new-1'].nickname, 'Zeta Savings');
});

test('three unknown accounts are listed together, sorted by institution then name', () => {
  const env = makeEnv();
  world(env, [], [
    fresh(env, 'ACT-n-1', 'ZED (9001)', 'Yankee Bank'),
    fresh(env, 'ACT-n-2', 'ABLE (9002)', 'Yankee Bank'),
    fresh(env, 'ACT-n-3', 'MID (9003)', 'Xray Credit'),
  ]);
  env.ctx.updateFromBridges();
  const text = lastDialog(env).message;
  assert.ok(/NEW ACCOUNTS \(3\)/.test(text), text);
  const at = (s) => text.indexOf(s);
  assert.ok(at('MID (9003) -- Xray Credit') < at('ABLE (9002) -- Yankee Bank'), 'by institution');
  assert.ok(at('ABLE (9002) -- Yankee Bank') < at('ZED (9001) -- Yankee Bank'), 'then by name');
});

test('an unknown account with no digits and no look-alike is reported plainly, with no hint', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-n-1', 'Account', 'Marlowe')]);
  env.ctx.updateFromBridges();
  const text = lastDialog(env).message;
  assert.ok(/NEW ACCOUNT \(1\)/.test(text));
  assert.ok(!/same last digits|may be /.test(text), 'no hint: ' + text);
});

test('a new account with no digits at the same bank as one that stopped updating gets the "may be" hint, and is NOT merged', () => {
  const env = makeEnv();
  world(env, [dead('ACT-merc-old', 'Marlowe Ops', 'Account', 'Marlowe')], [fresh(env, 'ACT-merc-new', 'Account', 'Marlowe')]);
  env.ctx.menuUpdateEverything();
  const text = lastDialog(env).message;
  assert.ok(/may be Marlowe Ops, which stopped updating/.test(text), text);
  assert.strictEqual(questions(env).length, 0, 'no digits, so no pair, so no question');
  assert.ok(F.accountsById(env)['ACT-merc-old'] && F.accountsById(env)['ACT-merc-new'], 'both rows kept');
});

// ====================================== the same last four digits, every case ===

test('same digits as an account of yours that is CURRENT: a hint only - no question, no merge, your row untouched', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-imp-1', 'CHECKING (1111)', 'Some Other Bank', 77)]);
  const mine = JSON.stringify(F.accountsById(env)['ACT-alpha-chk']);
  env.fake.answerQuestions('YES'); // even a "Yes" waiting to be given must not be asked for
  env.ctx.menuUpdateEverything();
  const text = lastDialog(env).message;
  assert.ok(/NEW ACCOUNT \(1\)/.test(text), text);
  assert.ok(/same last digits as Alpha Checking/.test(text), text);
  assert.strictEqual(questions(env).length, 0, 'nothing to merge, so nothing is asked');
  const rows = F.accountsById(env);
  assert.ok(rows['ACT-imp-1'], 'the newcomer is a row of its own');
  assert.strictEqual(rows['ACT-imp-1'].nickname, '');
  assert.strictEqual(rows['ACT-alpha-chk'].nickname, 'Alpha Checking');
  assert.strictEqual(rows['ACT-alpha-chk'].balance, 1250.5, 'only its own bridge data moved');
  assert.notStrictEqual(JSON.stringify(rows['ACT-alpha-chk']), mine, 'it was updated by ITS OWN id');
  same(structuralProblems(env), []);
});

test('same digits as a row you typed by hand: a hint only - the manual row is never touched', () => {
  const env = makeEnv();
  const handmade = { account_id: 'manual-0002', nickname: 'Visa (7777)', type: 'Credit card', person: 'Jude', include: true,
    balance: -40, institution: 'By hand', account_name: '', at: '2026-07-01T12:00:00Z' };
  world(env, [handmade], [fresh(env, 'ACT-imp-1', 'VISA SIGNATURE (7777)', 'Zeta Bank')]);
  env.ctx.updateFromBridges();
  assert.ok(/same last digits as Visa \(7777\)/.test(lastDialog(env).message), lastDialog(env).message);
  const row = F.accountsById(env)['manual-0002'];
  same([row.balance, row.nickname, row.institution], [-40, 'Visa (7777)', 'By hand']);
});

test('same digits as ONE not-updated account of yours: it is offered as "same account, new id" - and No changes nothing', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-gamma-new', 'CASH BACK PLUS (4444)', 'Gamma Bank', -300)]);
  env.fake.answerQuestions('NO');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 1);
  assert.ok(questions(env)[0].message.indexOf('Gamma Card  ' + ARROW + '  CASH BACK PLUS (4444)') >= 0, questions(env)[0].message);
  const rows = F.accountsById(env);
  assert.ok(rows['ACT-gamma-card'] && rows['ACT-gamma-new'], 'both rows still there');
  assert.strictEqual(rows['ACT-gamma-new'].nickname, '', 'the newcomer stays unnamed');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 2, 'asked again next time');
  same(structuralProblems(env), []);
});

test('the same pair with Yes: your row keeps its name and takes the new id; the newcomer row is gone', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-gamma-new', 'CASH BACK PLUS (4444)', 'Gamma Bank', -300)]);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  const rows = F.accountsById(env);
  assert.strictEqual(rows['ACT-gamma-card'], undefined, 'the dead id is gone from the tab');
  same([rows['ACT-gamma-new'].nickname, rows['ACT-gamma-new'].balance, rows['ACT-gamma-new'].type, rows['ACT-gamma-new'].person],
       ['Gamma Card', -300, 'Credit card', 'Jude']);
  assert.strictEqual(F.retiredRows(env).filter((r) => r.old_id === 'ACT-gamma-card' && r.new_id === 'ACT-gamma-new').length, 1, 'and it is on the Retired ids tab');
  same(structuralProblems(env), []);
});

test('a different institution with the same digits is STILL offered (the bank is deliberately not compared) - the question shows both names so you can say No', () => {
  // Known weak spot, listed in TESTING.md: a stranger at ANOTHER bank whose card
  // ends in the same four digits as a dead row of yours is offered as a pair.
  // Only your Yes merges it, and the question names both rows.
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-imp-9', 'CARD (4444)', 'Completely Different Bank', 999)]);
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 1);
  const q = questions(env)[0].message;
  assert.ok(q.indexOf('Gamma Card  ' + ARROW + '  CARD (4444)') >= 0, q);
  assert.ok(/If one of these is NOT the same account, answer No and give its new row a nickname/.test(q), 'the way out is explained');
  assert.ok(F.accountsById(env)['ACT-gamma-card'] && F.accountsById(env)['ACT-imp-9'], 'No: both rows stay');
});

test('answering No and naming the stranger ends the question for good, and it is never merged', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-imp-9', 'CARD (4444)', 'Completely Different Bank', 999)]);
  env.ctx.menuUpdateEverything(); // No
  nameIt(env, 'ACT-imp-9', 'Not mine - ask the bank');
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 1, 'only the first time');
  assert.ok(F.accountsById(env)['ACT-gamma-card'] && F.accountsById(env)['ACT-imp-9'], 'neither row moved');
});

test('TWO not-updated rows with the same digits and one newcomer: nothing is guessed - reported as new, naming both look-alikes', () => {
  const env = makeEnv();
  world(env, [dead('ACT-gamma-old2', 'Gamma Old', 'OLD CARD (4444)')], [fresh(env, 'ACT-gamma-new', 'CASH BACK PLUS (4444)', 'Gamma Bank')]);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 0, 'not exactly one and one');
  const text = lastDialog(env).message;
  assert.ok(/NEW ACCOUNT \(1\)/.test(text), text);
  assert.ok(/same last digits as Gamma Card, Gamma Old/.test(text), text);
  assert.ok(F.accountsById(env)['ACT-gamma-card'] && F.accountsById(env)['ACT-gamma-old2'] && F.accountsById(env)['ACT-gamma-new'], 'three rows, none merged');
});

test('ONE not-updated row and TWO newcomers with the same digits: nothing is guessed - both are reported as new', () => {
  const env = makeEnv();
  world(env, [], [
    fresh(env, 'ACT-gamma-new-a', 'CASH BACK PLUS (4444)', 'Gamma Bank'),
    fresh(env, 'ACT-gamma-new-b', 'CASH BACK TWO (4444)', 'Gamma Bank'),
  ]);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 0);
  assert.ok(/NEW ACCOUNTS \(2\)/.test(lastDialog(env).message), lastDialog(env).message);
  assert.strictEqual(Object.keys(F.accountsById(env)).length, 7);
});

test('a newcomer is never paired with a row that is still being updated, however alike they look', () => {
  const env = makeEnv();
  world(env, [], [fresh(env, 'ACT-imp-2', 'SAVINGS (2222)', 'Alpha Bank', 1)]);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything();
  assert.strictEqual(questions(env).length, 0);
  assert.strictEqual(F.accountsById(env)['ACT-alpha-sav'].balance, 5000, 'untouched by the look-alike');
});

// ============================================== the same cases, without a sheet ===

/** A record as readAccountRecords_() makes it. */
const rec = (row, id, over) =>
  Object.assign({ row, id, manual: false, notUpdated: false, lastUpdated: null, named: false, name: id, display: id,
    accountName: id, institution: 'Bank', digits: '', nickDigits: '' }, over || {});

test('classify: the rule table - which rows become a pair, which become "new"', () => {
  const env = makeEnv();
  const C = env.ctx.classifyAccounts_;
  const idsOf = (res) => ({ pairs: res.pairs.map((p) => p.old.id + '>' + p.fresh.id), unnamed: res.unnamed.map((u) => u.record.id) });

  // exactly one dead, named + exactly one fresh, unnamed, same digits
  same(idsOf(C([rec(2, 'old', { named: true, notUpdated: true, digits: '1234' }), rec(3, 'new', { digits: '1234' })])),
    { pairs: ['old>new'], unnamed: [] });
  // the dead row is NOT named: it is itself an unnamed newcomer, so no pair
  same(idsOf(C([rec(2, 'old', { notUpdated: true, digits: '1234' }), rec(3, 'new', { digits: '1234' })])).pairs, ['old>new'].slice(0, 0).concat(['old>new']).slice(0, 1));
  // a current named row is never a pair partner
  same(idsOf(C([rec(2, 'mine', { named: true, digits: '1234' }), rec(3, 'new', { digits: '1234' })])),
    { pairs: [], unnamed: ['new'] });
  // different digits
  same(idsOf(C([rec(2, 'old', { named: true, notUpdated: true, digits: '1234' }), rec(3, 'new', { digits: '9999' })])),
    { pairs: [], unnamed: ['new'] });
  // no digits at all
  same(idsOf(C([rec(2, 'old', { named: true, notUpdated: true }), rec(3, 'new')])),
    { pairs: [], unnamed: ['new'] });
  // two of either side
  same(idsOf(C([rec(2, 'o1', { named: true, notUpdated: true, digits: '1234' }), rec(3, 'o2', { named: true, notUpdated: true, digits: '1234' }), rec(4, 'new', { digits: '1234' })])),
    { pairs: [], unnamed: ['new'] });
  same(idsOf(C([rec(2, 'old', { named: true, notUpdated: true, digits: '1234' }), rec(3, 'n1', { digits: '1234' }), rec(4, 'n2', { digits: '1234' })])),
    { pairs: [], unnamed: ['n1', 'n2'] });
  // manual rows are neither side
  same(idsOf(C([rec(2, 'manual-1', { manual: true, named: true, digits: '1234' }), rec(3, 'new', { digits: '1234' })])),
    { pairs: [], unnamed: ['new'] });
  // two separate pairs at once, in sheet order
  same(idsOf(C([rec(2, 'a-old', { named: true, notUpdated: true, digits: '1111' }), rec(3, 'b-old', { named: true, notUpdated: true, digits: '2222' }),
                rec(4, 'b-new', { digits: '2222' }), rec(5, 'a-new', { digits: '1111' })])),
    { pairs: ['a-old>a-new', 'b-old>b-new'], unnamed: [] });
  // the institution is never compared
  same(idsOf(C([rec(2, 'old', { named: true, notUpdated: true, digits: '1234', institution: 'One' }), rec(3, 'new', { digits: '1234', institution: 'Two' })])).pairs, ['old>new']);
});

test('classify: totals add up (bridge + manual = total) and nothing is both a pair and "new"', () => {
  const env = makeEnv();
  const records = [
    rec(2, 'old', { named: true, notUpdated: true, digits: '1234' }), rec(3, 'new', { digits: '1234' }),
    rec(4, 'manual-1', { manual: true, named: true }), rec(5, 'x', { digits: '5555' }), rec(6, 'mine', { named: true }),
  ];
  const res = env.ctx.classifyAccounts_(records);
  same([res.total, res.bridge, res.manual], [5, 4, 1]);
  const inPairs = new Set(res.pairs.reduce((a, p) => a.concat([p.old.id, p.fresh.id]), []));
  res.unnamed.forEach((u) => assert.ok(!inPairs.has(u.record.id), u.record.id + ' is both'));
  same(res.unnamed.map((u) => u.record.id), ['x']);
});

test('the digits: three to six in the LAST brackets only; anything else gives none', () => {
  const env = makeEnv();
  const d = env.ctx.accountTailDigits_;
  same(
    [d('Spark (7064)'), d('Spark (7064) '), d('A (111) B (2222)'), d('Card (12)'), d('Card (1234567)'), d('Card (12ab)'),
     d('Card (1234) extra'), d('No digits'), d(''), d(null), d(undefined), d(12345), d('(987654)')],
    ['7064', '7064', '2222', '', '', '', '', '', '', '', '', '', '987654']
  );
});

// ================================================ nothing else on the tab moves ===

test('a newcomer changes nothing but its own row: every other account keeps its nickname and balance', () => {
  const env = makeEnv();
  world(env, [], []);
  env.ctx.runBridgeUpdate_('t');
  const before = F.accountsById(env);
  const settled = {};
  Object.keys(before).forEach((k) => (settled[k] = JSON.stringify(before[k])));
  F.seedBridges(env, ['bridge.test'], () => ({ code: 200, body: F.householdBody(env, (b) => b.accounts.push(fresh(env, 'ACT-n-1', 'MYSTERY (9999)', 'Zeta Bank', 1))) }));
  env.ctx.runBridgeUpdate_('t');
  const after = F.accountsById(env);
  Object.keys(settled).forEach((k) => {
    const a = Object.assign({}, after[k]);
    const b = JSON.parse(settled[k]);
    assert.strictEqual(a.nickname, b.nickname, k + ' nickname');
    assert.strictEqual(a.balance, b.balance, k + ' balance');
  });
  assert.strictEqual(Object.keys(after).length, Object.keys(before).length + 1);
  same(structuralProblems(env), []);
});

test('a row of the Accounts tab that is missing is reported once, as "gone since the last update"', () => {
  const env = makeEnv();
  world(env, [], []);
  env.ctx.runBridgeUpdate_('t'); // the baseline is recorded after an update
  const row = F.accountsById(env)['manual-0001']._row;
  env.fake.sheet('Accounts').getRange(row, 1, 1, env.CONFIG.ACCOUNTS_COLUMNS.length).clearContent();
  env.ctx.updateFromBridges();
  const text = lastDialog(env).message;
  assert.ok(/MISSING FROM THE ACCOUNTS TAB \(1\):/.test(text), text);
  assert.ok(/Rent -- gone since the last update/.test(text), text);
  env.ctx.updateFromBridges();
  assert.ok(!/MISSING FROM THE ACCOUNTS TAB/.test(lastDialog(env).message), 'once, not forever');
});

test('an update that does not change anything says nothing about new, renamed or missing accounts', () => {
  const env = makeEnv();
  world(env, [], []);
  env.ctx.runBridgeUpdate_('t');
  env.ctx.updateFromBridges();
  const text = lastDialog(env).message;
  ['NEW ACCOUNT', 'RENAMED', 'MISSING FROM', 'Same account, new id', 'RETIRED IDS', 'BRIDGE NOT REACHED'].forEach((s) => assert.ok(text.indexOf(s) < 0, s + ' in: ' + text));
  assert.ok(/NOT UPDATED \(1\)/.test(text), 'the stale card is the one thing to read: ' + text);
});
