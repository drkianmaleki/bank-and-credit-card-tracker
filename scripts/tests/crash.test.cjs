'use strict';
/**
 * A run cut short in the middle - at every single point.
 *
 * WHY
 *   Google can stop a script at any moment: a quota, the six-minute limit, a tab
 *   someone deleted a second ago, a failed network call while writing. A script
 *   cannot ask Sheets to "undo everything", so a run that is cut short leaves
 *   whatever it had written by then. What matters is WHAT it leaves.
 *
 * WHAT THESE TESTS DO
 *   For each kind of run (a first update, a later update, Update everything with
 *   a merge, the monthly job, a Dashboard rebuild) they first count the changes
 *   it makes to the spreadsheet when nothing goes wrong - say 40. Then they run
 *   it 40 more times, each time making a DIFFERENT one of those changes fail
 *   (the first, the second, ... the last) and look at what is left:
 *
 *   1. nothing is broken     headers intact; no account, transaction or balance
 *                            reading twice; no row cut in half; the Update log
 *                            still readable and writable
 *   2. nothing is lost       every account, transaction and balance reading that
 *                            was there is still there (live or in an archive;
 *                            under its new id after a merge)
 *   3. nothing typed is lost what you typed - nicknames, links, notes, Planned,
 *                            Min payment, Budget - is exactly as it was
 *   4. nobody is kept in     the failure reached the owner: an error, a "finished
 *      the dark              with problems" pop-up, a FAILED email - or, for the
 *                            two helpers that must never stop a run (the Update
 *                            log and the accounts baseline), a line in the run log
 *   5. no repair is needed   running the same thing again works and ends in
 *                            EXACTLY the state a run that was never cut short
 *                            ends in (the Update log, which is expected to show
 *                            the failure, is the only difference allowed)
 *
 * WHAT THIS DOES NOT CLAIM
 *   A cut run is "resumable", not "all or nothing": Sheets has no transactions,
 *   so in between the sheet can hold the first half of an update (new balances,
 *   old transactions). The tests require that half to be CONSISTENT and that the
 *   next run finishes the job - not that nothing happened.
 *
 * The change that fails throws BEFORE it changes anything, which is how Google's
 * own failures look to the script. CRASH_VERBOSE=1 prints how many changes each
 * kind of run makes, so you can see how thorough this is.
 */

const assert = require('assert');
const { suite, makeEnv, same, tabState, armWrites, countWrites, structuralProblems, isDate } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('crash');

const VERBOSE = process.env.CRASH_VERBOSE === '1';

// ================================================================ the worlds ===

/** A new account the bridge starts to send: unnamed, so it is a NEW ACCOUNT. */
const addNewAccount = (env) => (b) =>
  b.accounts.push(
    F.rawAccount(env, 'ACT-new-1', 'NEW CHK (7777)', 'New Bank', 77, '2026-11-28T10:00:00Z', [
      F.rawTx(env, 'TRN-N1', '2026-11-27T12:00:00Z', -3, 'Snack'),
    ])
  );

/** The next day: new readings, one more transaction, one more new account. */
const nextDay = (env) => (b) => {
  b.accounts.slice(0, 3).forEach((a) => {
    a['balance-date'] = env.fake.epoch('2026-11-29T10:00:00Z');
    a.balance = String(Number(a.balance) + 10);
  });
  b.accounts[0].transactions.push(F.rawTx(env, 'TRN-9', '2026-11-29T08:00:00Z', -12.5, 'Lunch'));
  b.accounts.push(F.rawAccount(env, 'ACT-new-2', 'EXTRA SAV (8888)', 'New Bank', 5, '2026-11-29T10:00:00Z'));
};

// An account that came back under a new id (a copy of the world of retired-ids-flow.test.cjs).
const DELTA_OLD = {
  account_id: 'ACT-delta-old', nickname: 'Delta Checking', type: 'Checking', person: 'Jude', include: true,
  balance: 10, institution: 'Delta Bank', account_name: 'CHECKING (5555)', at: '2026-10-26T12:00:00Z',
  account_note: 'pays the bills',
};
const DELTA_NEW = {
  account_id: 'ACT-delta-new', include: true, balance: 12, institution: 'Delta Bank',
  account_name: 'CHK (5555)', at: '2026-11-28T09:00:00Z',
};
const mergeCanon = (id) => (id === 'ACT-delta-old' ? 'ACT-delta-new' : id);
const sameId = (id) => id;

function pairWorld(env) {
  return F.seedHousehold(env, {
    accounts: F.HOUSEHOLD.concat([DELTA_OLD, DELTA_NEW]),
    extraBalance: [
      F.balRow(env, '2026-10-20T14:00:00Z', 'ACT-delta-old', 'CHECKING (5555)', 10),
      F.balRow(env, '2026-11-24T14:00:00Z', 'ACT-delta-new', 'CHK (5555)', 11),
    ],
    extraTransactions: [
      F.txRow(env, '2026-10-20T17:00:00Z', 'Delta Checking', -20, 'Rent share', 'ACT-delta-old', 'TRN-D1'),
      F.txRow(env, '2026-11-25T17:00:00Z', ' >>CHK (5555)', -7, 'Lunch', 'ACT-delta-new', 'TRN-D2'),
    ],
    body: (b) => {
      b.accounts.push(
        F.rawAccount(env, 'ACT-delta-new', 'CHK (5555)', 'Delta Bank', 12, '2026-11-28T10:00:00Z', [
          F.rawTx(env, 'TRN-D2', '2026-11-25T17:00:00Z', -7, 'Lunch'),
        ]),
        F.rawAccount(env, 'ACT-delta-old', 'CHECKING (5555)', 'Delta Bank', 10, '2026-10-26T12:00:00Z', [
          F.rawTx(env, 'TRN-D1', '2026-10-20T17:00:00Z', -20, 'Rent share'),
        ])
      );
    },
  });
}

// What you type on the Dashboard.
const colOf = (env, key) => env.CONFIG.DASHBOARD.COLUMNS.findIndex((c) => c.key === key) + 1;
const TYPED_ON_DASHBOARD = ['min_payment', 'statement_balance', 'planned', 'extra'];

function typeOnDashboard(env, id, key, value) {
  const row = F.dashboardById(env)[id]._row;
  env.fake.sheet('Dashboard')._set(row, colOf(env, key), value);
}

function typeBudget(env, value) {
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  env.fake.sheet('Dashboard')._set(S.budget.row, colOf(env, S.budget.valueColKey), value);
}

/** Planned amounts and a Budget, typed the way the owner types them. */
function typeThings(env, ids) {
  ids.forEach((id, i) => {
    typeOnDashboard(env, id, 'planned', 100 + i);
    typeOnDashboard(env, id, 'min_payment', 20 + i);
    if (i === 0) typeOnDashboard(env, id, 'extra', 15);
  });
  typeBudget(env, 3000);
}

// ============================================================ what to compare ===

function trimRows(cells) {
  const rows = cells.map((r) => {
    const row = r.slice();
    while (row.length && row[row.length - 1] === '') row.pop();
    return row;
  });
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  return rows;
}

/**
 * Everything a run may change, as plain data: every tab except the Update log
 * (which is SUPPOSED to show that something went wrong), the archive books, the
 * Script Properties.
 */
function worldOf(env) {
  const w = { tabs: {}, books: {}, props: {} };
  Object.keys(env.fake.state.sheets).sort().forEach((name) => {
    if (name === env.CONFIG.TABS.UPDATE_LOG) return;
    w.tabs[name] = trimRows(env.fake.sheet(name).cells);
  });
  // The archive spreadsheets by NAME (their ids are made up as they are made).
  // One that holds nothing is left out: see the known-gap test about it.
  const bookName = {};
  const seen = {};
  env.fake.otherBooks().forEach((b) => {
    bookName[b.id] = b.name;
    const filled = Object.keys(b.tabs).sort().filter((t) => trimRows(b.tabs[t].cells).length);
    if (!filled.length) return;
    seen[b.name] = (seen[b.name] || 0) + 1;
    filled.forEach((t) => {
      w.books[b.name + ' #' + seen[b.name] + ' / ' + t] = trimRows(b.tabs[t].cells);
    });
  });
  const props = env.fake.state.props;
  Object.keys(props).sort().forEach((k) => {
    const v = String(props[k]);
    w.props[k] = Object.prototype.hasOwnProperty.call(bookName, v) ? 'the spreadsheet "' + bookName[v] + '"' : v;
  });
  return JSON.parse(JSON.stringify(w));
}

const brief = (x) => {
  const s = JSON.stringify(x);
  if (s === undefined) return '(no row)';
  return s.length > 110 ? s.slice(0, 107) + '...' : s;
};

/** What differs between two worlds, in words (at most four things). */
function differences(a, b) {
  const out = [];
  ['tabs', 'books', 'props'].forEach((part) => {
    Object.keys(Object.assign({}, a[part], b[part])).sort().forEach((name) => {
      const x = a[part][name];
      const y = b[part][name];
      if (JSON.stringify(x) === JSON.stringify(y)) return;
      if (x === undefined) {
        out.push(part + ' "' + name + '" is missing');
        return;
      }
      if (y === undefined) {
        out.push(part + ' "' + name + '" is extra');
        return;
      }
      if (part === 'props') {
        out.push('property ' + name + ' differs');
        return;
      }
      const n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        if (JSON.stringify(x[i]) !== JSON.stringify(y[i])) {
          out.push(part.slice(0, -1) + ' "' + name + '" row ' + (i + 1) + ' is ' + brief(x[i]) + ' instead of ' + brief(y[i]));
          return;
        }
      }
    });
  });
  return out.slice(0, 4);
}

/** The accounts, transactions and balance readings that exist (live and archived). */
function keysOf(env) {
  const C = env.CONFIG;
  const txCol = C.TRANSACTION_COLUMNS.indexOf('transaction_id') + 1;
  const dayOf = (d) => (isDate(d) ? d.toISOString().slice(0, 10) : String(d));
  const out = { accounts: Object.keys(F.accountsById(env)), transactions: [], readings: [] };
  const txSheets = [];
  const balSheets = [];
  if (env.fake.sheet(C.TABS.TRANSACTION)) txSheets.push(env.fake.sheet(C.TABS.TRANSACTION));
  if (env.fake.sheet(C.TABS.BALANCE)) balSheets.push(env.fake.sheet(C.TABS.BALANCE));
  env.fake.otherBooks().forEach((b) => {
    Object.keys(b.tabs).forEach((t) => {
      if (/Transaction Archive/.test(b.name)) txSheets.push(b.tabs[t]);
      if (/Balance Archive/.test(b.name)) balSheets.push(b.tabs[t]);
    });
  });
  txSheets.forEach((s) => {
    for (let r = 2; r <= s.getLastRow(); r++) {
      const id = String(s._get(r, txCol)).trim();
      if (id) out.transactions.push(id);
    }
  });
  balSheets.forEach((s) => {
    for (let r = 2; r <= s.getLastRow(); r++) {
      const id = String(s._get(r, 2)).trim();
      if (id) out.readings.push(dayOf(s._get(r, 1)) + '|' + id);
    }
  });
  return out;
}

/** What was there before and is not there now. */
function lost(before, after, canon) {
  const have = {
    accounts: new Set(after.accounts.map(canon)),
    transactions: new Set(after.transactions),
    readings: new Set(after.readings.map((k) => k.split('|')[0] + '|' + canon(k.split('|')[1]))),
  };
  const out = [];
  before.accounts.forEach((id) => {
    if (!have.accounts.has(canon(id))) out.push('account ' + id);
  });
  before.transactions.forEach((id) => {
    if (!have.transactions.has(id)) out.push('transaction ' + id);
  });
  before.readings.forEach((k) => {
    const parts = k.split('|');
    if (!have.readings.has(parts[0] + '|' + canon(parts[1]))) out.push('balance reading ' + k);
  });
  return out;
}

// What the owner typed on the Accounts tab: a bank's data never replaces these.
const TYPED_ON_ACCOUNTS = ['nickname', 'type', 'person', 'include', 'link', 'apr', 'credit_limit', 'account_note', 'category'];

/** Typed cells of every NAMED account (an unnamed row holds nothing the owner typed). */
function typedAccounts(env, canon) {
  const out = {};
  const rows = F.accountsById(env);
  Object.keys(rows).forEach((id) => {
    if (!String(rows[id].nickname || '').trim()) return;
    const cells = {};
    TYPED_ON_ACCOUNTS.forEach((k) => (cells[k] = rows[id][k]));
    out[canon(id)] = cells;
  });
  return JSON.parse(JSON.stringify(out));
}

/** JSON with the keys in order, so that equal data gives equal text. */
function stable(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return '[' + x.map(stable).join(',') + ']';
  return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + stable(x[k])).join(',') + '}';
}

/** Where two pieces of plain data differ (at most three places), in words. */
function deepDiff(a, b, path, out) {
  if (out.length >= 3 || JSON.stringify(a) === JSON.stringify(b)) return out;
  const isObj = (x) => x !== null && typeof x === 'object';
  if (isObj(a) && isObj(b)) {
    Object.keys(Object.assign({}, a, b)).forEach((k) => deepDiff(a[k], b[k], path + '/' + k, out));
    return out;
  }
  out.push(path + ' was ' + brief(a) + ', now ' + brief(b));
  return out;
}

/** Typed cells of the Dashboard rows that have any, and the Budget. */
function typedDashboard(env, canon) {
  const sheet = env.fake.sheet(env.CONFIG.TABS.DASHBOARD);
  if (!sheet) return { dashboard: 'no Dashboard' };
  const rows = F.dashboardById(env);
  const out = {};
  Object.keys(rows).forEach((id) => {
    const typed = TYPED_ON_DASHBOARD.map((k) => rows[id][k]);
    if (typed.every((v) => v === '' || v === undefined || v === null)) return;
    out[canon(id)] = typed;
  });
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  out.budget = sheet._get(S.budget.row, colOf(env, S.budget.valueColKey));
  return JSON.parse(JSON.stringify(out));
}

/** The Update log, when it exists, must be a sound table: header, and whole rows only. */
function updateLogProblems(env) {
  const sheet = env.fake.sheet(env.CONFIG.TABS.UPDATE_LOG);
  if (!sheet || sheet.getLastRow() < 1) return [];
  const cols = env.CONFIG.UPDATE_LOG_COLUMNS;
  const out = [];
  cols.forEach((k, i) => {
    if (sheet._get(1, i + 1) !== k) out.push('Update log header ' + k + ' damaged');
  });
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const row = cols.map((k, i) => sheet._get(r, i + 1));
    if (row.every((v) => v === '')) continue;
    if (row.some((v) => v === '')) out.push('Update log row ' + r + ' is cut short');
  }
  return out;
}

/** After any cut the Update log must still take a line. */
function logStillWorks(env) {
  env.ctx.recordUpdateLog_('manual', 'warning', ['probe line'], new env.ctx.Date());
  const found = F.updateLogRows(env).some((r) => r.message === 'probe line');
  return found ? [] : ['the Update log cannot be written after the cut'].concat(updateLogProblems(env));
}

// ============================================================== the machinery ===

const attempt = (fn) => {
  try {
    fn();
    return { threw: null };
  } catch (e) {
    return { threw: e };
  }
};

/**
 * Helpers that must not stop a run - or that put right by themselves at the next
 * one (the Update log, the baseline, the Retired ids backup copy, the Bridge
 * status column) - say so in the run log. A new helper that swallows an error
 * WITHOUT one of these phrases is found here as "nobody was told".
 */
const traceInRunLog = (env) =>
  env.fake.state.logs.some((l) => /\(ignored\)|could not be saved|could not be written|not rewritten/i.test(l));

/**
 * Runs again until nothing changes any more.
 * @return {{world: !Object, changing: number, settled: boolean}} `changing` = how
 *     many runs still changed something.
 */
function settle(env, run, failed) {
  let last = worldOf(env);
  let changing = 0;
  for (let i = 0; i < 5; i++) {
    run(env);
    const reported = failed(env);
    if (reported) throw new Error(reported);
    const now = worldOf(env);
    if (JSON.stringify(now) === JSON.stringify(last)) return { world: now, changing, settled: true };
    changing++;
    last = now;
  }
  return { world: last, changing, settled: false };
}

/**
 * Cuts a kind of run short at every change it makes.
 * @param {{title: string, atLeast: number, make: function(): !Object,
 *     run: function(!Object), canon: function(string): string,
 *     failed: function(!Object): string, mustNotThrow: (boolean|undefined),
 *     typed: function(!Object, function(string): string): string,
 *     maxExtraRuns: number}} spec `failed(env)` says what the LAST run reported
 *     when it reported a failure (a "finished with problems" pop-up, a FAILED
 *     email), '' when it reported none.
 */
function everyCut(spec) {
  const clean = spec.make();
  const total = countWrites(clean, () => spec.run(clean));
  if (VERBOSE) console.log('    [crash] ' + spec.title + ': ' + total + ' changes');
  assert.ok(
    total >= spec.atLeast,
    'this kind of run makes only ' + total + ' changes (expected at least ' + spec.atLeast + '): the test no longer exercises what it should'
  );
  assert.strictEqual(spec.failed(clean), '', 'the clean run itself reports a failure');
  const cleanLog = new Set(F.updateLogRows(clean).map((r) => r.message));
  const reference = settle(clean, spec.run, spec.failed);
  assert.ok(reference.settled, 'a run that is never cut short does not settle: it keeps changing the sheet');
  same(structuralProblems(clean), [], 'the clean run itself is broken');

  const trouble = [];
  const kinds = {};
  for (let k = 1; k <= total; k++) {
    const env = spec.make();
    const before = keysOf(env);
    const typedBefore = spec.typed(env, spec.canon);
    const arm = armWrites(env, k);
    const outcome = attempt(() => spec.run(env));
    arm.disarm();
    const what = arm.log[k - 1] || '?';
    kinds[what] = (kinds[what] || 0) + 1;
    const label = 'cut at change ' + k + ' of ' + total + ' (' + what + ')';
    const problems = [];

    if (arm.count() < k) {
      problems.push('the cut was never reached - the run is not repeatable');
    }
    structuralProblems(env).concat(updateLogProblems(env)).forEach((p) => problems.push('left broken: ' + p));
    lost(before, keysOf(env), spec.canon).slice(0, 3).forEach((l) => problems.push('LOST ' + l));
    const typedNow = spec.typed(env, spec.canon);
    if (stable(typedNow) !== stable(typedBefore)) {
      problems.push('something you typed changed: ' + deepDiff(typedBefore, typedNow, '', []).join('; '));
    }
    const reported = spec.failed(env);
    const toldInLog = F.updateLogRows(env).some((r) => !cleanLog.has(r.message));
    if (spec.mustNotThrow && outcome.threw) {
      problems.push('it threw (' + String(outcome.threw.message).slice(0, 80) + '), and nobody is there to read that');
    } else if (!outcome.threw && !reported && !toldInLog && !traceInRunLog(env)) {
      problems.push('nobody was told: no error, no problems pop-up, nothing new on the Update log, nothing in the run log');
    }

    let settled = null;
    let rerunError = null;
    try {
      settled = settle(env, spec.run, spec.failed);
    } catch (e) {
      rerunError = e;
    }
    if (rerunError) {
      problems.push('running it again fails: ' + String(rerunError && rerunError.message ? rerunError.message : rerunError).slice(0, 200));
    } else {
      if (!settled.settled) problems.push('running it again never settles');
      const diff = differences(settled.world, reference.world);
      if (diff.length) problems.push('after running it again the sheet is not what a clean run gives: ' + diff.join('; '));
      if (settled.changing > spec.maxExtraRuns) {
        problems.push('it took ' + settled.changing + ' more runs to settle (allowed: ' + spec.maxExtraRuns + ')');
      }
      structuralProblems(env).forEach((p) => problems.push('still broken after the next run: ' + p));
      lost(before, keysOf(env), spec.canon).slice(0, 3).forEach((l) => problems.push('LOST (after the next run) ' + l));
    }
    logStillWorks(env).forEach((p) => problems.push(p));
    if (problems.length) trouble.push(label + ': ' + problems.join(' | '));
  }
  if (VERBOSE) console.log('    [crash]   kinds of change cut: ' + JSON.stringify(kinds));
  if (trouble.length) {
    assert.fail(trouble.length + ' of ' + total + ' cuts leave a problem:\n  - ' + trouble.join('\n  - '));
  }
}

// ================================================================ the scenarios ===

test('a first update (no Retired ids tab yet) cut short at every change leaves nothing broken and the next run finishes it', () => {
  everyCut({
    title: 'first update',
    atLeast: 8,
    make() {
      const env = makeEnv();
      F.seedHousehold(env, { body: addNewAccount(env) });
      return env;
    },
    run: (env) => env.ctx.runBridgeUpdate_('t'),
    canon: sameId,
    failed: () => '',
    typed: typedAccounts,
    maxExtraRuns: 1,
  });
});

test('a later update (next day, new readings, a new transaction, a new account) cut short at every change', () => {
  everyCut({
    title: 'later update',
    atLeast: 6,
    make() {
      const env = makeEnv();
      F.seedHousehold(env);
      env.ctx.runBridgeUpdate_('t'); // settle: the Retired ids tab, the backup and the baseline exist from here on
      env.fake.setNow('2026-11-29T14:00:00Z');
      F.seedBridges(env, ['bridge.test'], () => ({ code: 200, body: F.householdBody(env, nextDay(env)) }));
      return env;
    },
    run: (env) => env.ctx.runBridgeUpdate_('t'),
    canon: sameId,
    failed: () => '',
    typed: typedAccounts,
    maxExtraRuns: 1,
  });
});

test('"Update everything" with a merge cut short at every change: no half-merged account, nothing typed lost, the next run finishes the merge', () => {
  everyCut({
    title: 'update everything with a merge',
    atLeast: 25,
    make() {
      const env = makeEnv();
      pairWorld(env);
      typeThings(env, ['ACT-delta-old', 'ACT-beta-card', 'ACT-alpha-chk']);
      return env;
    },
    run(env) {
      env.fake.answerQuestions('YES');
      env.ctx.menuUpdateEverything();
    },
    canon: mergeCanon,
    failed(env) {
      const dialogs = env.fake.state.alerts;
      const last = dialogs.length ? dialogs[dialogs.length - 1] : { title: '', message: '' };
      return /problems/i.test(last.title) ? 'the pop-up says "' + last.title + '": ' + String(last.message).replace(/\s+/g, ' ').slice(0, 160) : '';
    },
    typed: (env, canon) => ({ accounts: typedAccounts(env, canon), dashboard: typedDashboard(env, canon) }),
    maxExtraRuns: 2,
  });
});

test('the monthly job cut short at every change (archives included): it never throws, reports what failed, and the next run finishes', () => {
  everyCut({
    title: 'monthly job',
    atLeast: 8,
    make() {
      const env = makeEnv();
      F.seedHousehold(env, {
        extraTransactions: [
          F.txRow(env, '2026-08-15T17:00:00Z', 'Alpha Checking', -1, 'old one', 'ACT-alpha-chk', 'TRN-A'),
          F.txRow(env, '2025-12-10T17:00:00Z', 'Alpha Checking', -2, 'older one', 'ACT-alpha-chk', 'TRN-B'),
        ],
        extraBalance: [
          F.balRow(env, '2025-09-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900),
          F.balRow(env, '2025-10-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 950),
        ],
      });
      env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = 'owner@example.test';
      return env;
    },
    run: (env) => env.ctx.runMonthlyMaintenance(),
    canon: sameId,
    mustNotThrow: true, // nobody is there to read an error
    failed(env) {
      const mails = env.fake.state.mails;
      const subject = mails.length ? mails[mails.length - 1].subject : '';
      return /FAILED/.test(subject) ? 'the email says: ' + subject : '';
    },
    typed: typedAccounts,
    maxExtraRuns: 1,
  });
});

test('a Dashboard rebuild cut short at every change keeps every Planned amount, Min payment, Extra and the Budget', () => {
  everyCut({
    title: 'dashboard rebuild',
    atLeast: 3,
    make() {
      const env = makeEnv();
      F.seedHousehold(env);
      typeThings(env, ['ACT-beta-card', 'ACT-alpha-chk', 'ACT-gamma-card']);
      // The Accounts tab changed since the Dashboard was built: one account is left out, one renamed.
      const acc = F.accountsById(env);
      const includeCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'include').index + 1;
      const nickCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'nickname').index + 1;
      env.fake.sheet('Accounts')._set(acc['ACT-alpha-sav']._row, includeCol, false);
      env.fake.sheet('Accounts')._set(acc['ACT-alpha-chk']._row, nickCol, 'Alpha Main');
      return env;
    },
    run: (env) => env.ctx.buildDashboard_(),
    canon: sameId,
    failed: () => '',
    typed: typedDashboard,
    maxExtraRuns: 1,
  });
});

// =========================================== that the tests could catch a problem ===

test('control: a cut at change 1 really stops the run there, and the changes before a later cut really happened', () => {
  const env = makeEnv();
  F.seedHousehold(env, { body: addNewAccount(env) });
  const first = armWrites(env, 1);
  const o1 = attempt(() => env.ctx.runBridgeUpdate_('t'));
  first.disarm();
  assert.ok(o1.threw && /INJECTED FAILURE at change #1 /.test(o1.threw.message), 'the first change failed');
  // What follows is the error being written to the Update log - not the update going on.
  assert.strictEqual(F.accountsById(env)['ACT-new-1'], undefined, 'the update did not go on after the cut');
  assert.ok(F.updateLogRows(env).some((r) => r.level === 'error' && /INJECTED FAILURE/.test(r.message)), 'the failure is on the Update log');

  const second = makeEnv();
  F.seedHousehold(second, { body: addNewAccount(second) });
  const total = countWrites(second, () => second.ctx.runBridgeUpdate_('t'));
  const third = makeEnv();
  F.seedHousehold(third, { body: addNewAccount(third) });
  const last = armWrites(third, total);
  const o3 = attempt(() => third.ctx.runBridgeUpdate_('t'));
  last.disarm();
  assert.ok(o3.threw || traceInRunLog(third), 'the last change failed');
  assert.ok(F.accountsById(third)['ACT-new-1'], 'the earlier changes (the new account) are on the sheet');
});

test('control: a half-written state IS recognised as broken (so "nothing broken" above means something)', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.runBridgeUpdate_('t');
  same(structuralProblems(env), []);
  // What a run cut in the middle of a row would leave: a transaction with no account.
  const tx = env.fake.sheet('Transaction');
  const accCol = env.CONFIG.TRANSACTION_COLUMNS.indexOf('account_id') + 1;
  tx._set(tx.getLastRow(), accCol, '');
  assert.ok(structuralProblems(env).some((p) => /cut short/.test(p)), 'a row cut short is found');
  // ... and the same transaction twice.
  const env2 = makeEnv();
  F.seedHousehold(env2);
  env2.ctx.runBridgeUpdate_('t');
  const tx2 = env2.fake.sheet('Transaction');
  const idCol = env2.CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id') + 1;
  tx2._set(tx2.getLastRow() - 1, idCol, tx2._get(tx2.getLastRow(), idCol));
  assert.ok(structuralProblems(env2).some((p) => /twice/.test(p)), 'a duplicate is found');
  // ... and a broken Update log.
  const env3 = makeEnv();
  F.seedHousehold(env3);
  env3.ctx.recordUpdateLog_('manual', 'error', ['x'], new env3.ctx.Date());
  same(updateLogProblems(env3), []);
  env3.fake.sheet('Update log')._set(2, 4, '');
  assert.ok(updateLogProblems(env3).some((p) => /cut short/.test(p)), 'an Update log row cut short is found');
});
