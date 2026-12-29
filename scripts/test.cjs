#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/test.cjs  -  Behaviour tests against a simulated spreadsheet
 * =============================================================================
 *
 * check.cjs proves the code hangs together (every name resolves). This proves
 * it DOES the right thing, by running the real project files against small
 * in-memory stand-ins for the Apps Script services (see fake-apps-script.cjs),
 * with a clock the tests control.
 *
 * What it pins down - behaviour that must never silently regress:
 *   1. The freshness rule (today / yesterday / older / no date / manual).
 *   2. The Dashboard's one-time column insert: every manual entry and the
 *      Budget stay attached to the right account; a second run changes nothing;
 *      an unrecognised layout is refused untouched.
 *   3. The Bridge status cells, including "turns to Error by itself".
 *   4. Update everything: one dialog, not-updated accounts first, and the
 *      Dashboard still rebuilt when the bridges fail.
 *   5. Balance snapshots skip not-updated accounts.
 *   6. Undated transactions get a date that does not creep forward.
 *   7. The monthly email: subject states, the NOT UPDATED list, HTML escaping.
 *   8. The Accounts tab's one-time column insert (bridge_status): every value
 *      stays on its row, no account is relabelled "manual-####", a second run
 *      changes nothing, an unrecognised layout is refused untouched - and the
 *      status column is rewritten for every row on every update.
 *   9. The list of accounts: which rows are a "same account, new id" pair and
 *      which are not (never guessed at), new accounts and their hints, renames,
 *      and rows missing from the tab - each reported once.
 *  10. The merge: only on Yes, nothing typed is lost (and what is dropped is
 *      named), history / transactions / Dashboard entries / Plots follow the
 *      account - and a run that stops at ANY point is finished by the next
 *      update, cell for cell as if nothing had gone wrong.
 *  11. The short pop-up, line for line.
 *
 * What it CANNOT cover: Google's own behaviour - how Sheets moves conditional
 * formatting on a column insert, how Gmail renders the email. Check those by
 * eye after the first real run.
 *
 * Not pushed to Apps Script (scripts/ is in .claspignore).
 *
 * PUBLIC COPY: the people, institutions, account names, last digits and a few
 * typed amounts and notes used as test data here were replaced with invented
 * ones. What each test checks is unchanged.
 *
 * Usage:  node scripts/test.cjs        (exit code 1 if anything fails)
 * =============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const FAKE = fs.readFileSync(path.join(__dirname, 'fake-apps-script.cjs'), 'utf8');
const SOURCES = fs
  .readdirSync(ROOT)
  .filter((f) => f.endsWith('.js'))
  .sort()
  .map((f) => ({ name: f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));

// ------------------------------------------------------------------ harness ---

/** A fresh sandbox: fakes + every project file, nothing shared between tests. */
function makeEnv() {
  const ctx = vm.createContext({
    __host: { btoa: (s) => Buffer.from(String(s), 'binary').toString('base64') },
  });
  vm.runInContext(FAKE, ctx, { filename: 'scripts/fake-apps-script.cjs' });
  for (const s of SOURCES) vm.runInContext(s.text, ctx, { filename: s.name });
  return { ctx, fake: ctx.__fake, CONFIG: vm.runInContext('CONFIG', ctx) };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/**
 * Value equality that ignores which sandbox an array or object came from, and
 * the order of an object's keys (array order still matters).
 */
const canonical = (value) =>
  JSON.stringify(value, (key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.keys(v).sort().reduce((o, k) => ((o[k] = v[k]), o), {})
      : v
  );
const same = (actual, expected, message) =>
  assert.strictEqual(canonical(actual), canonical(expected), message);

const throwsMatching = (fn, pattern, message) => {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, (message || 'expected an error') + ' (nothing was thrown)');
  assert.ok(pattern.test(String(thrown.message)), 'unexpected error: ' + thrown.message);
};

// ----------------------------------------------------------------- fixtures ---

const NOW = '2026-11-28T14:00:00Z'; // Saturday 08:00 in America/Chicago

/**
 * Six accounts covering every case:
 *   ACT-fresh   data from today            -> current
 *   ACT-yday    data from yesterday        -> current
 *   ACT-stale   data from 16 Aug           -> not updated
 *   ACT-nodate  no date at all             -> not updated
 *   ACT-hidden  stale, include unticked    -> not on the Dashboard
 *   manual-0001 typed by hand              -> manual
 */
function seedAccounts(env) {
  const D = env.fake.D;
  const cols = Array.from(env.CONFIG.ACCOUNTS_COLUMNS);
  const accounts = [
    { account_id: 'ACT-fresh', nickname: 'Aqua Card', type: 'Credit card', person: 'Jude', include: true,
      balance: -18.42, institution: 'Alderton Finance', account_name: 'Bold Cash (5290)',
      last_updated: D('2026-11-28T09:00:00Z'), link: 'https://alderton.example/login' },
    { account_id: 'ACT-yday', nickname: 'Cnyn Spark', type: 'Credit card', person: 'Lorena', include: true,
      balance: -27.35, institution: 'Canyon Bank', account_name: 'Spark (7064)',
      last_updated: D('2026-11-27T12:00:00Z') },
    { account_id: 'ACT-stale', nickname: 'Bolt bay (6153)', type: 'Credit card', person: 'Jude', include: true,
      balance: -870, institution: 'Bolt Bay Credit Card by Cyanbank', account_name: 'My Bolt Bay Visa (6153)',
      last_updated: D('2026-08-16T15:00:00Z'), link: 'cyan.example/signon?a=1&b=2' },
    { account_id: 'ACT-nodate', nickname: '', type: 'Credit card', person: 'Jude', include: true,
      balance: 0, institution: 'Odd "Bank"', account_name: 'Mystery <b>card</b>', last_updated: '' },
    { account_id: 'ACT-hidden', nickname: 'Old duplicate', type: 'Credit card', person: 'Jude', include: false,
      balance: 0, institution: 'Canyon Bank', account_name: 'Dup', last_updated: D('2026-08-01T12:00:00Z') },
    { account_id: 'manual-0001', nickname: 'Rent', type: 'Other', person: 'Household', include: true,
      balance: -1650.75, institution: 'The Wren apartment', account_name: '',
      last_updated: D('2026-07-07T12:00:00Z') },
  ];
  const rows = accounts.map((a) => {
    const row = new Array(cols.length).fill('');
    cols.forEach((c) => {
      if (a[c.key] !== undefined) row[c.index] = a[c.key];
    });
    return row;
  });
  return env.fake.addSheet('Accounts', [cols.map((c) => c.key)].concat(rows));
}

/** 0-based position of an Accounts column, from the real CONFIG. */
const accountIdx = (env, key) =>
  Array.from(env.CONFIG.ACCOUNTS_COLUMNS).find((c) => c.key === key).index;

/** The Accounts header row as it was before `bridge_status` existed (A-N). */
const OLD_ACCOUNT_KEYS = [
  'account_note', 'nickname', 'type', 'person', 'category', 'apr', 'credit_limit', 'link',
  'include', 'balance', 'institution', 'account_name', 'last_updated', 'account_id',
];

/**
 * The Accounts tab exactly as the PREVIOUS code left it: the same six accounts
 * in 14 columns, last_updated in M and account_id in N, with its header filter.
 */
function seedOldAccounts(env, opts) {
  opts = opts || {};
  const statusIdx = accountIdx(env, 'bridge_status');
  const rows = seedAccounts(env).cells.map((r) => r.filter((v, i) => i !== statusIdx));
  const sheet = env.fake.addSheet('Accounts', rows, { maxCols: opts.maxCols || 14 });
  sheet.filter = { row: 1, col: 1, numRows: 51, numCols: opts.filterCols || 14 };
  sheet.frozenRows = 1;
  return sheet;
}

/**
 * Apps Script starts every run (menu click, trigger) with fresh globals. A test
 * that clicks twice in one sandbox calls this in between to get the same effect.
 */
const newRun = (env) => vm.runInContext('ACCOUNTS_LAYOUT_RUN_.statusColumnAdded = false;', env.ctx);

const OLD_HEADERS = [
  'Nickname', 'Person', 'Type', 'limit (apr)', 'Min payment', 'Statement Balance',
  'Balance', 'Planned', 'Institution', 'account_id', 'Note', 'Extra',
];

/** The Dashboard exactly as the PREVIOUS code left it: 12 columns, Nickname in A. */
function seedOldDashboard(env, opts) {
  opts = opts || {};
  const blank = () => new Array(12).fill('');
  const summary = (label, value) => {
    const r = blank();
    r[6] = label; // G
    r[7] = value; // H
    return r;
  };
  const row = (nick, person, type, min, stmt, bal, planned, inst, id, extra) =>
    [nick, person, type, '', min, stmt, bal, planned, inst, id, '', extra];
  const sheet = env.fake.addSheet(
    'Dashboard',
    [
      summary('Budget', 5820.35),
      summary('Total Planned', '=SUM(H7:H10)'),
      summary('Remaining', '=H1-H2'),
      blank(),
      blank(),
      OLD_HEADERS.slice(),
      row('Aqua Card', 'Jude', 'Credit card', '', '', -18.42, 18.42, 'Alderton Finance', 'ACT-fresh', ''),
      row('Bolt bay (6153)', 'Jude', 'Credit card', 30, 870, -870, 30,
        'Bolt Bay Credit Card by Cyanbank', 'ACT-stale', 'Plan expires MAR 14, 2028'),
      row('Cnyn Spark', 'Lorena', 'Credit card', 25, '', -27.35, 815.4, 'Canyon Bank', 'ACT-yday', 'x'),
      row('Rent', 'Household', 'Other', '', '', -1650.75, 1650.75, 'The Wren apartment', 'manual-0001', ''),
    ],
    opts
  );
  sheet.hiddenCols = { 10: true }; // J = account_id
  sheet.filter = { row: 6, col: 1, numRows: 5, numCols: 12 };
  sheet.frozenRows = 6;
  sheet.frozenCols = opts.frozenCols || 0;
  return sheet;
}

/** The Dashboard as it is today: 13 columns, Bridge status already in column A. */
function seedCurrentDashboard(env) {
  const sheet = seedOldDashboard(env);
  sheet.insertColumnBefore(1);
  sheet._set(6, 1, 'Bridge status');
  sheet.filter = { row: 6, col: 1, numRows: 5, numCols: 13 };
  sheet.inserts = 0;
  return sheet;
}

function seedDataTabs(env, transactionRows) {
  env.fake.addSheet('Balance', [Array.from(env.CONFIG.BALANCE_COLUMNS)]);
  env.fake.addSheet(
    'Transaction',
    [Array.from(env.CONFIG.TRANSACTION_COLUMNS)].concat(transactionRows || [])
  );
}

/** Registers bridges in Script Properties and routes fetches to `handler(host)`. */
function seedBridges(env, hosts, handler) {
  const props = env.fake.state.props;
  props.SIMPLEFIN_BRIDGES = JSON.stringify(
    hosts.map((host, i) => ({ id: 'b' + (i + 1), host, added: '', accounts: '', lastOk: '' }))
  );
  hosts.forEach((host, i) => {
    props['SIMPLEFIN_URL_b' + (i + 1)] = 'https://testuser:testpass@' + host + '/simplefin';
  });
  env.fake.setFetch((url) => handler(url.split('/')[2]));
}

/** What a bridge answers. The bridge returns EVERY account it knows, stale or not. */
function bridgePayload(env, opts) {
  opts = opts || {};
  const e = env.fake.epoch;
  return {
    errors: ['Connection to Bolt Bay may need attention'],
    accounts: [
      {
        id: 'ACT-fresh', name: 'Bold Cash (5290)', org: { name: 'Alderton Finance' },
        balance: '-20.00', 'balance-date': e('2026-11-28T09:00:00Z'),
        transactions: [
          { id: 'TRN-1', posted: e('2026-11-20T18:00:00Z'), amount: '-5.00', description: 'Coffee' },
          { id: 'TRN-2', posted: 0, transacted_at: e('2026-11-27T18:00:00Z'), amount: '-7.00',
            description: 'Lunch', pending: true },
          { id: 'TRN-3', posted: opts.trn3Posted ? e(opts.trn3Posted) : 0, amount: '-9.00',
            description: 'No date at all', pending: !opts.trn3Posted },
        ],
      },
      { id: 'ACT-stale', name: 'My Bolt Bay Visa (6153)', org: { name: 'Bolt Bay Credit Card by Cyanbank' },
        balance: '-870.00', 'balance-date': e('2026-08-16T15:00:00Z'), transactions: [] },
      { id: 'ACT-nodate', name: 'Mystery <b>card</b>', org: { name: 'Odd "Bank"' },
        balance: '0', transactions: [] },
      { id: 'ACT-new', name: 'Brand new (0001)', org: { name: 'New Bank' },
        balance: '12.00', 'balance-date': e('2026-11-28T10:00:00Z'), transactions: [] },
    ],
  };
}

/** Dashboard data rows keyed by account_id, read in the CURRENT column layout. */
function dashboardRows(env) {
  const sheet = env.fake.sheet('Dashboard');
  const keys = Array.from(env.CONFIG.DASHBOARD.COLUMNS).map((c) => c.key);
  const out = {};
  for (let r = env.CONFIG.DASHBOARD.DATA_START_ROW; r <= sheet.getLastRow(); r++) {
    const rec = {};
    keys.forEach((k, i) => (rec[k] = sheet._get(r, i + 1)));
    if (rec.account_id) out[rec.account_id] = rec;
  }
  return out;
}

/** What each Bridge status cell SHOWS right now (formula evaluated on the fake clock). */
const shown = (env, rows) => {
  const out = {};
  Object.keys(rows).forEach((id) => (out[id] = env.fake.shownStatus(rows[id].bridge_status)));
  return out;
};

const cell = (env, tab, a1) =>
  env.fake.sheet(tab)._get(Number(a1.slice(1)), a1.charCodeAt(0) - 64);

/** Rows of a data tab (header in row 1) keyed by one column. */
const sheetRowsById = (env, tab, idKey, columns) => {
  const sheet = env.fake.sheet(tab);
  const keys = Array.from(columns);
  const out = {};
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const rec = {};
    keys.forEach((k, i) => (rec[k] = sheet._get(r, i + 1)));
    out[rec[idKey]] = rec;
  }
  return out;
};

const accountKeys = (env) => Array.from(env.CONFIG.ACCOUNTS_COLUMNS).map((c) => c.key);

/** The archive code talks to other spreadsheets; it is unchanged and stubbed out. */
const stubArchives = (env) => {
  env.ctx.archiveOldBalanceSnapshots_ = () => ({ archived: 0, duplicates: 0, undated: 0, years: [] });
  env.ctx.archiveOldTransactions_ = () => ({ archived: 140, duplicates: 0, undated: 0, years: ['2026'] });
};

// ==================================================================== tests ===

test('freshness: today and yesterday are current; older, undated and manual are not', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const f = (id, when) => env.ctx.accountFreshness_(id, when, D(NOW), env.fake.tz).state;

  assert.strictEqual(f('ACT-1', D('2026-11-28T09:00:00Z')), 'current', 'today');
  assert.strictEqual(f('ACT-1', D('2026-11-27T06:30:00Z')), 'current', 'yesterday');
  assert.strictEqual(f('ACT-1', D('2026-11-26T23:00:00Z')), 'stale', 'two days ago');
  assert.strictEqual(f('ACT-1', D('2026-08-16T15:00:00Z')), 'stale', 'months ago');
  assert.strictEqual(f('ACT-1', ''), 'undated', 'blank cell');
  assert.strictEqual(f('ACT-1', '11/27/2026'), 'undated', 'text is not trusted as a date');
  assert.strictEqual(f('manual-0001', ''), 'manual', 'manual row');
  assert.strictEqual(f('ACT-1', D('2026-11-29T09:00:00Z')), 'current', 'a future date is not an error');
});

test('freshness: days are calendar days in the SPREADSHEET timezone, not 24-hour blocks', () => {
  const env = makeEnv();
  const D = env.fake.D;
  // 05:30 UTC on the 28th is still 23:30 on the 27th in Chicago.
  const lateEvening = D('2026-11-28T05:30:00Z');
  const check = (when) => env.ctx.accountFreshness_('ACT-1', when, lateEvening, env.fake.tz);

  // 07:00 UTC on the 26th = 01:00 on the 26th in Chicago: "yesterday" -> current,
  // even though it is more than 46 hours ago.
  same([check(D('2026-11-26T07:00:00Z')).ageDays, check(D('2026-11-26T07:00:00Z')).state], [1, 'current']);
  // 05:00 UTC on the 26th = 23:00 on the 25th in Chicago: two days back -> stale.
  same([check(D('2026-11-26T05:00:00Z')).ageDays, check(D('2026-11-26T05:00:00Z')).state], [2, 'stale']);
});

test('dashboard: the one-time column insert keeps every manual entry on its account', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  const sheet = seedOldDashboard(env);

  const res = env.ctx.buildDashboard_();

  assert.strictEqual(sheet.inserts, 1, 'exactly one column inserted');
  assert.strictEqual(res.statusColumnAdded, true);
  same(
    sheet.getRange(6, 1, 1, 13).getValues()[0],
    ['Bridge status'].concat(OLD_HEADERS),
    'headers: Bridge status first, the rest in their old order'
  );

  const rows = dashboardRows(env);
  same(Object.keys(rows).sort(), ['ACT-fresh', 'ACT-nodate', 'ACT-stale', 'ACT-yday', 'manual-0001']);

  const manual = (id) => {
    const r = rows[id];
    return [r.min_payment, r.statement_balance, r.planned, r.extra];
  };
  same(manual('ACT-stale'), [30, 870, 30, 'Plan expires MAR 14, 2028'], 'Bolt bay');
  same(manual('ACT-yday'), [25, '', 815.4, 'x'], 'Cnyn Spark');
  same(manual('ACT-fresh'), ['', '', 18.42, ''], 'Aqua Card');
  same(manual('manual-0001'), ['', '', 1650.75, ''], 'Rent');
  same(manual('ACT-nodate'), ['', '', '', ''], 'an account new to the Dashboard starts blank');

  // Balances come from the Accounts tab and land in the Balance column.
  same([rows['ACT-stale'].balance, rows['manual-0001'].balance], [-870, -1650.75]);

  // Summary block moved one column right, Budget intact.
  same([cell(env, 'Dashboard', 'H1'), cell(env, 'Dashboard', 'I1')], ['Budget', 5820.35]);
  same([cell(env, 'Dashboard', 'H2'), cell(env, 'Dashboard', 'I2')], ['Total Planned', '=SUM(I7:I11)']);
  same([cell(env, 'Dashboard', 'H3'), cell(env, 'Dashboard', 'I3')], ['Remaining', '=I1-I2']);
  same(['G1', 'G2', 'G3'].map((a) => cell(env, 'Dashboard', a)), ['', '', '']);

  // Still exactly one hidden column, and it is the account_id column (now K).
  same(Object.keys(sheet.hiddenCols).map(Number), [11]);

  // The header filter now covers the new far-left column and every data row.
  same(sheet.filter, { row: 6, col: 1, numRows: 6, numCols: 13 });
  assert.strictEqual(sheet.frozenRows, 6);

  // Nickname links survive, and a link typed without a scheme is made clickable.
  const bestBuyRow = 7 + Object.keys(rows).indexOf('ACT-stale');
  same(sheet.links[bestBuyRow + ',2'], 'https://cyan.example/signon?a=1&b=2');
});

test('dashboard: running it again inserts nothing and loses nothing', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  const sheet = seedOldDashboard(env);

  env.ctx.buildDashboard_();
  const first = JSON.stringify(sheet.cells);
  const res2 = env.ctx.buildDashboard_();
  env.ctx.buildDashboard_();

  assert.strictEqual(sheet.inserts, 1, 'the insert happens once, ever');
  assert.strictEqual(res2.statusColumnAdded, false);
  assert.strictEqual(JSON.stringify(sheet.cells), first, 'a rebuild with no changes is a no-op');
  same(sheet.filter, { row: 6, col: 1, numRows: 6, numCols: 13 }, 'filter left alone after the first run');
});

test('dashboard: Bridge status shows empty / M / Error, and turns to Error by itself', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedOldDashboard(env);

  const res = env.ctx.buildDashboard_();
  const rows = dashboardRows(env);

  assert.strictEqual(rows['manual-0001'].bridge_status, 'M');
  assert.strictEqual(rows['ACT-nodate'].bridge_status, 'Error', 'no date -> fixed Error');
  assert.strictEqual(rows['ACT-fresh'].bridge_status, '=IF(TODAY()-DATE(2026,11,28)>1,"Error","")');
  assert.strictEqual(rows['ACT-stale'].bridge_status, '=IF(TODAY()-DATE(2026,8,16)>1,"Error","")');
  assert.strictEqual(res.notUpdated, 2);

  same(shown(env, rows), {
    'ACT-fresh': '', 'ACT-stale': 'Error', 'ACT-nodate': 'Error', 'ACT-yday': '', 'manual-0001': 'M',
  }, 'on the day of the update');

  // Nobody updates the sheet. The same cells, one day later...
  env.fake.setNow('2026-11-29T14:00:00Z');
  same(shown(env, rows), {
    'ACT-fresh': '', 'ACT-stale': 'Error', 'ACT-nodate': 'Error', 'ACT-yday': 'Error', 'manual-0001': 'M',
  }, 'next day: accounts whose data was from the 27th have turned');

  // ...and two days later every bridge account says Error. Manual rows never do.
  env.fake.setNow('2026-11-30T14:00:00Z');
  same(shown(env, rows), {
    'ACT-fresh': 'Error', 'ACT-stale': 'Error', 'ACT-nodate': 'Error', 'ACT-yday': 'Error', 'manual-0001': 'M',
  }, 'two days on');
});

test('dashboard: frozen columns stay frozen, however Sheets treats the insert', () => {
  [false, true].forEach((frozenGrowsOnInsert) => {
    const env = makeEnv();
    env.fake.setNow(NOW);
    seedAccounts(env);
    const sheet = seedOldDashboard(env, { frozenCols: 1, frozenGrowsOnInsert });
    env.ctx.buildDashboard_();
    assert.strictEqual(sheet.frozenCols, 2, 'status + nickname frozen (grows=' + frozenGrowsOnInsert + ')');
  });
});

test('dashboard: an unrecognised layout is refused and left untouched', () => {
  const moved = makeEnv();
  seedAccounts(moved);
  const sheetA = seedOldDashboard(moved);
  sheetA.cells.forEach((r) => r.unshift('', '')); // Nickname now in column C
  const beforeA = JSON.stringify(sheetA.cells);
  const colsA = sheetA.maxCols;
  throwsMatching(() => moved.ctx.buildDashboard_(), /layout not recognised/);
  assert.strictEqual(JSON.stringify(sheetA.cells), beforeA);
  assert.strictEqual(sheetA.inserts, 0);
  assert.strictEqual(sheetA.maxCols, colsA, 'not even widened');

  const renamed = makeEnv();
  seedAccounts(renamed);
  const sheetB = seedOldDashboard(renamed);
  sheetB._set(6, 1, 'Name'); // header edited by hand
  const beforeB = JSON.stringify(sheetB.cells);
  throwsMatching(() => renamed.ctx.buildDashboard_(), /no "Nickname" header/);
  assert.strictEqual(JSON.stringify(sheetB.cells), beforeB);
  assert.strictEqual(sheetB.inserts, 0);
});

test('dashboard: a failure while building rows cannot wipe the table', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedOldDashboard(env);
  env.ctx.buildDashboard_(); // now in the current layout, manual entries in place
  const before = JSON.stringify(env.fake.sheet('Dashboard').cells);

  env.ctx.bridgeStatusCell_ = () => {
    throw new Error('boom');
  };
  throwsMatching(() => env.ctx.buildDashboard_(), /boom/);
  assert.strictEqual(JSON.stringify(env.fake.sheet('Dashboard').cells), before, 'nothing was cleared');
});

test('dashboard: a brand-new empty tab is built in the current layout with no insert', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  const sheet = env.fake.addSheet('Dashboard', [], { maxCols: 5 }); // and too narrow
  env.ctx.buildDashboard_();
  assert.strictEqual(sheet.inserts, 0);
  assert.strictEqual(sheet.maxCols, 13, 'widened to fit the table');
  same(sheet.getRange(6, 1, 1, 2).getValues()[0], ['Bridge status', 'Nickname']);
  same(Object.keys(dashboardRows(env)).length, 5);
});

test('dashboard: a tab trimmed to 12 columns is widened instead of failing', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  const sheet = seedOldDashboard(env, { maxCols: 12 });
  env.ctx.buildDashboard_();
  assert.ok(sheet.maxCols >= 13);
  same(dashboardRows(env)['ACT-stale'].extra, 'Plan expires MAR 14, 2028');
});

test('bridge update: the short report - new accounts, then not updated, then one line of totals', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));

  const res = env.ctx.runBridgeUpdate_('test');

  // The whole pop-up, line for line. Two rows have no nickname: the account
  // that just arrived, and an old one nobody ever named.
  same(res.summary.split('\n'), [
    'NEW ACCOUNTS (2) - not named by you yet:',
    '  Brand new (0001) -- New Bank',
    '  Mystery <b>card</b> -- Odd "Bank"',
    'Know them? Give each a nickname on the Accounts tab. If not, check with the institution.',
    '',
    'NOT UPDATED (2) - check these yourself:',
    '  Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank',
    '  >>Mystery <b>card</b> -- no date -- Odd "Bank"',
    'Also not updated, but unticked in `include`: 1 account(s).',
    '',
    'Accounts: 7 (6 from bridges, 1 manual). Before this update: 6.',
  ]);

  // The counts and the bridge list left the pop-up; they are in the details (the log).
  assert.ok(!/ added|Institution bridges/.test(res.summary), res.summary);
  assert.ok(res.details.startsWith(res.summary + '\n\nDETAILS\n'), res.details);
  assert.ok(res.details.includes('Accounts: 1 added, 3 updated.'), res.details);
  assert.ok(res.details.includes('Balance (today): 2 added, 0 updated, 2 skipped (not updated).'), res.details);
  assert.ok(res.details.includes('Institution bridges:\n  OK      b1 bridge.test - 4 account(s)'), res.details);
  assert.ok(env.fake.state.logs.some((l) => l.includes('Accounts: 1 added, 3 updated.')), 'the details are logged');
  assert.ok(!/may need attention/.test(res.details), 'the bridge messages are not shown');
  assert.ok(env.fake.state.logs.some((l) => l.includes('may need attention')), 'but they are still logged');

  // Balance history holds real readings only.
  same(Object.keys(sheetRowsById(env, 'Balance', 'account_id', env.CONFIG.BALANCE_COLUMNS)).sort(),
    ['ACT-fresh', 'ACT-new']);

  // Accounts tab: the fetched balance, and the bridge's own date - never "now".
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same(acc['ACT-fresh'].balance, -20);
  same(acc['ACT-stale'].last_updated.toISOString(), '2026-08-16T15:00:00.000Z');
  same(acc['ACT-nodate'].last_updated, '', 'no balance-date -> blank, not today');
  same([acc['ACT-new'].include, acc['ACT-new'].institution], [true, 'New Bank']);
  same(acc['manual-0001'].balance, -1650.75, 'manual rows are never touched');
});

test('bridge update: when every account is current the summary says so', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const accounts = seedAccounts(env);
  // Keep only the header, the fresh account and the manual row.
  const idCol = accountIdx(env, 'account_id');
  accounts.cells = accounts.cells.filter((r, i) => i === 0 || /^(ACT-fresh|manual-0001)$/.test(r[idCol]));
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => {
    const p = bridgePayload(env);
    p.accounts = [p.accounts[0]];
    return { code: 200, body: p };
  });

  const res = env.ctx.runBridgeUpdate_('test');
  // A day with nothing to report: this is the entire pop-up.
  same(res.summary.split('\n'), [
    'All 1 bridge account(s) have current data.',
    '',
    'Accounts: 2 (1 from bridges, 1 manual).',
  ]);
  assert.ok(res.details.includes('Balance (today): 1 added, 0 updated.'), res.details);
});

test('transactions: every row gets a date, and a stand-in date never creeps forward', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  // One undated row the bridge no longer returns (older than the fetch window).
  seedDataTabs(env, [['', 'Aqua Card', -1, 'Old pending', '', '', true, 'ACT-fresh', 'TRN-gone']]);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));
  const tx = () => sheetRowsById(env, 'Transaction', 'transaction_id', env.CONFIG.TRANSACTION_COLUMNS);
  const posted = (id) => tx()[id].posted.toISOString();

  const first = env.ctx.runBridgeUpdate_('test');
  assert.ok(first.details.includes('Transactions: 3 added, 0 updated, 2 given a date.'), first.details);
  same(posted('TRN-1'), '2026-11-20T18:00:00.000Z', 'a real posted date is used as-is');
  same(posted('TRN-2'), '2026-11-27T18:00:00.000Z', 'pending: the date it happened');
  same(posted('TRN-3'), '2026-11-28T14:00:00.000Z', 'no date at all: first seen');
  same(posted('TRN-gone'), '2026-11-28T14:00:00.000Z', 'old undated row: stamped once');
  same([tx()['TRN-2'].pending, tx()['TRN-3'].pending], [true, true], 'pending still says TRUE');

  // Two days later the bridge still has no date for TRN-3. "First seen" must not move.
  env.fake.setNow('2026-11-30T14:00:00Z');
  const second = env.ctx.runBridgeUpdate_('test');
  assert.ok(second.details.includes('Transactions: 0 added, 3 updated.'), second.details);
  same(posted('TRN-3'), '2026-11-28T14:00:00.000Z');
  same(posted('TRN-gone'), '2026-11-28T14:00:00.000Z');

  // When the real posted date finally arrives, it replaces the stand-in.
  seedBridges(env, ['bridge.test'], () => ({
    code: 200,
    body: bridgePayload(env, { trn3Posted: '2026-11-29T16:00:00Z' }),
  }));
  env.ctx.runBridgeUpdate_('test');
  same(posted('TRN-3'), '2026-11-29T16:00:00.000Z');
  same(tx()['TRN-3'].pending, false);
  same(Object.keys(tx()).length, 4, 'no duplicate rows');
});

test('transactions: a non-date value in `posted` is left alone, not overwritten', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedDataTabs(env, [
    ['see note', 'x', -1, 'odd', '', '', false, 'ACT-fresh', 'TRN-text'],
    ['', 'x', -2, 'blank', '', '', true, 'ACT-fresh', 'TRN-blank'],
  ]);
  assert.strictEqual(env.ctx.stampUndatedTransactions_(env.fake.D(NOW)), 1);
  const tx = sheetRowsById(env, 'Transaction', 'transaction_id', env.CONFIG.TRANSACTION_COLUMNS);
  same(tx['TRN-text'].posted, 'see note');
  same(tx['TRN-blank'].posted.toISOString(), '2026-11-28T14:00:00.000Z');
});

test('menu: Update everything on top; the two old items lead Setup', () => {
  const env = makeEnv();
  env.ctx.onOpen();
  const finance = env.fake.state.menus.find((m) => m.name === 'Finance');
  const label = (i) => (i.type === 'item' ? i.label : i.type === 'submenu' ? '>' + i.name : '---');

  // Two forms of the everyday action since the report files (Reports.js): with and without.
  same(finance.items.map(label), ['Update everything (report)', 'Update everything (no report)', '---', '>Setup']);
  same(finance.items[3].items.slice(0, 4).map(label), [
    'Update from bridges', 'Rebuild Dashboard', '---', 'Repair sheet (filters & dropdowns)',
  ]);

  const handlers = [];
  const walk = (items) =>
    items.forEach((i) => (i.type === 'item' ? handlers.push(i.fn) : i.items && walk(i.items)));
  env.fake.state.menus.forEach((m) => walk(m.items));
  assert.ok(handlers.includes('menuUpdateEverything'));
  handlers.forEach((fn) => assert.strictEqual(typeof env.ctx[fn], 'function', fn + ' is not defined'));
});

test('update everything: one dialog, bridges then Dashboard', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedOldDashboard(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));

  env.ctx.menuUpdateEverything();

  const alerts = env.fake.state.alerts;
  assert.strictEqual(alerts.length, 1, 'exactly one dialog');
  assert.strictEqual(alerts[0].title, 'Update everything complete');
  assert.ok(alerts[0].message.startsWith('NEW ACCOUNTS (2) - not named by you yet:'), alerts[0].message);
  assert.ok(alerts[0].message.includes('\n\nNOT UPDATED (2) - check these yourself:\n'), alerts[0].message);
  assert.ok(
    alerts[0].message.includes(
      '\n\nAccounts: 7 (6 from bridges, 1 manual). Before this update: 6.\n' +
        'Dashboard rebuilt: 6 accounts listed.\n\nOne-time change: the "Bridge status" column'
    ),
    alerts[0].message
  );
  assert.ok(alerts[0].message.includes('One-time change: the "Bridge status" column was added'));
  assert.ok(!/ added, | updated\./.test(alerts[0].message), 'no counts in the pop-up');

  const rows = dashboardRows(env);
  same(rows['ACT-fresh'].balance, -20, 'the Dashboard shows the balance just fetched');
  same(rows['ACT-stale'].planned, 30, 'and still has the manual entries');
  same(shown(env, rows), {
    'ACT-fresh': '', 'ACT-new': '', 'ACT-stale': 'Error', 'ACT-nodate': 'Error', 'ACT-yday': '', 'manual-0001': 'M',
  });

  // The second click says nothing about the one-time change.
  env.ctx.menuUpdateEverything();
  assert.strictEqual(alerts.length, 2);
  assert.ok(!alerts[1].message.includes('One-time change'));
  same(dashboardRows(env)['ACT-stale'].extra, 'Plan expires MAR 14, 2028');
});

test('update everything: if the bridges fail, the Dashboard is still rebuilt and says so', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedOldDashboard(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 500, body: 'upstream down' }));

  env.ctx.menuUpdateEverything();

  const alerts = env.fake.state.alerts;
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(alerts[0].title, 'Update everything finished with problems');
  assert.ok(alerts[0].message.startsWith('BRIDGE UPDATE FAILED - balances were NOT refreshed:'), alerts[0].message);
  assert.ok(
    alerts[0].message.includes('Dashboard rebuilt: 5 account(s) listed, 2 marked Error (not updated).'),
    alerts[0].message
  );
  assert.ok(!alerts[0].message.includes('testpass'), 'no credential in the dialog');
  same(dashboardRows(env)['ACT-stale'].extra, 'Plan expires MAR 14, 2028');
  same(env.fake.sheet('Balance').getLastRow(), 1, 'nothing written to Balance');
});

test('monthly email: lists every account that was not updated, with links', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  const dashboard = seedOldDashboard(env);
  const dashboardBefore = JSON.stringify(dashboard.cells);
  seedDataTabs(env, [['', 'Aqua Card', -1, 'Old pending', '', '', true, 'ACT-fresh', 'TRN-gone']]);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));
  stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  assert.strictEqual(env.fake.state.mails.length, 1);
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.to, 'you@example.com');
  // The monthly job now runs the account checks too: the two bridge accounts without a
  // nickname (the seeded one and the one this run added) are listed and counted.
  assert.strictEqual(mail.subject, '[Finance] Monthly update: 2 accounts not updated, 2 new accounts — 2026-11-28');

  same(mail.body.split('\n'), [
    'Hello Jude,',
    '',
    'Month by month, the plan is taking shape.',
    '',
    'NEW ACCOUNTS (2) - not named by you yet:',
    '  Brand new (0001) -- New Bank',
    '  Mystery <b>card</b> -- Odd "Bank"',
    'Know them? Give each a nickname on the Accounts tab. If not, check with the institution.',
    '',
    'NOT UPDATED (2)',
    'The bridges have no current data for these. Open each one yourself.',
    '• Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank',
    '• >>Mystery <b>card</b> -- no date -- Odd "Bank"',
    'Also not updated, but unticked in include (not on the Dashboard): 1.',
    '',
    'OK',
    '• Bridges reachable: 1 of 1 (b1: 4 accounts)',
    '• Accounts refreshed from the bridges: 4 (1 new)',
    '• Accounts with current data: 3 of 6',
    '• Balance snapshots written: 2 added, 0 updated, 2 skipped (not updated)',
    '• Old balances archived: none due',
    '• Old transactions archived: 140 row(s) to 2026; 1 row(s) with no date were given one',
    '',
    'Best regards,',
    'Finance 7.0',
    'https://docs.google.com/spreadsheets/d/TEST/edit',
    '',
    'Run started 2026-11-28 08:00 CST',
  ]);

  // HTML: each name links to its login page; everything from the sheet is escaped.
  const html = mail.htmlBody;
  assert.ok(html.includes(
    '<li><a href="https://cyan.example/signon?a=1&amp;b=2"><strong>Bolt bay (6153)</strong></a>' +
      ' -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank</li>'
  ), html);
  assert.ok(html.includes(
    '<li><strong>&gt;&gt;Mystery &lt;b&gt;card&lt;/b&gt;</strong> -- no date -- Odd &quot;Bank&quot;</li>'
  ), html);
  assert.ok(!html.includes('<b>card</b>'), 'sheet text never becomes markup');
  assert.ok(!html.includes('ERRORS'));
  assert.ok(!/may need attention/.test(mail.body + html), 'the bridge messages are not in the email');

  // The monthly job does not touch the Dashboard.
  assert.strictEqual(JSON.stringify(dashboard.cells), dashboardBefore);
});

test('monthly email: all current -> subject OK and no NOT UPDATED section', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const accounts = seedAccounts(env);
  // Keep the header, fresh, yesterday and manual rows; drop stale, undated, hidden.
  const idCol = accountIdx(env, 'account_id');
  accounts.cells = accounts.cells.filter((r) => !/^ACT-(stale|nodate|hidden)$/.test(r[idCol]));
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => {
    const p = bridgePayload(env);
    p.accounts = [p.accounts[0]];
    return { code: 200, body: p };
  });
  stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, '[Finance] Monthly update: OK — 2026-11-28');
  assert.ok(!mail.body.includes('NOT UPDATED'), mail.body);
  assert.ok(!mail.body.includes('ERRORS'), mail.body);
  assert.ok(mail.body.includes('• Accounts with current data: 2 of 2\n'), mail.body);
  assert.ok(mail.body.includes('• Balance snapshots written: 1 added, 0 updated\n'), mail.body);
});

test('monthly email: an unreachable bridge -> FAILED subject and an ERRORS section', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  seedAccounts(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test', 'bridge2.test'], (host) =>
    host === 'bridge.test' ? { code: 200, body: bridgePayload(env) } : { code: 500, body: 'down' }
  );
  stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, '[Finance] Monthly update: FAILED, 2 accounts not updated, 2 new accounts — 2026-11-28');
  const body = mail.body;
  assert.ok(body.indexOf('NOT UPDATED (2)') < body.indexOf('ERRORS'), 'accounts first, then errors');
  assert.ok(body.indexOf('ERRORS') < body.indexOf('\nOK\n'), 'then what worked');
  assert.ok(body.includes('• Bridge health: 1 of 2 bridge(s) unreachable:'), body);
  assert.ok(body.includes('• Bridges reachable: 1 of 2 (b1: 4 accounts, b2: unreachable)'), body);
  assert.ok(mail.htmlBody.includes('ERRORS'));
  assert.ok(!(body + mail.htmlBody).includes('testpass'), 'no credential in the email');
});

test('monthly email: one account is singular, and a hostile link stays inert', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const report = env.ctx.buildMonthlyReport_(
    D(NOW),
    [
      { name: 'Bridges reachable', status: 'OK', detail: '1 of 1' },
      { name: 'Bridge health', status: 'OK', detail: 'x', quiet: true },
    ],
    {
      bridgeAccounts: 1,
      current: 0,
      excluded: [],
      included: [{
        account_id: 'A', label: 'Card', institution: '', link: 'javascript:alert(1)',
        lastUpdated: D('2025-12-31T18:00:00Z'), ageDays: 300,
      }],
    },
    { tz: env.fake.tz, sheetName: 'Finance 7.0', sheetUrl: 'https://example.test/s' }
  );
  assert.ok(report.subject.includes('1 account not updated'), report.subject);
  assert.ok(report.text.includes('• Card -- Dec 31, 2025\n'), report.text);
  assert.ok(report.html.includes('href="https://javascript:alert(1)"'), report.html);
  assert.ok(!report.html.includes('href="javascript:'));
  assert.ok(!report.text.includes('Bridge health'), 'a quiet step stays out of the OK list');
});

test('not-updated line: name -- date with year -- institution ("X by Y" shown as "X -- Y")', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const line = (institution, when) =>
    env.ctx.formatNotUpdatedLine_(
      {
        label: 'Bolt bay (6153)',
        institution,
        lastUpdated: when === undefined ? D('2026-08-16T15:00:00Z') : when,
      },
      env.fake.tz
    );

  // The exact line asked for on 28 Nov 2026.
  assert.strictEqual(
    line('Bolt Bay Credit Card by Cyanbank'),
    'Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank'
  );
  assert.strictEqual(line('Alderton Finance'), 'Bolt bay (6153) -- Aug 16, 2026 -- Alderton Finance');
  assert.strictEqual(
    line('Stand By Me Credit Union'),
    'Bolt bay (6153) -- Aug 16, 2026 -- Stand By Me Credit Union',
    'only a lower-case " by " is a separator'
  );
  assert.strictEqual(line(''), 'Bolt bay (6153) -- Aug 16, 2026', 'no institution');
  assert.strictEqual(line('Odd Bank', null), 'Bolt bay (6153) -- no date -- Odd Bank');
});

// ------------------------------------------- Accounts tab: bridge_status ---

test('accounts: the one-time column insert keeps every value on its row', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedOldAccounts(env);
  seedCurrentDashboard(env);

  same(sheet.getRange(1, 1, 1, 14).getValues()[0], OLD_ACCOUNT_KEYS, 'starts in the old layout');
  const before = sheetRowsById(env, 'Accounts', 'account_id', OLD_ACCOUNT_KEYS);

  const res = env.ctx.buildDashboard_();

  assert.strictEqual(sheet.inserts, 1, 'exactly one column inserted');
  same(
    sheet.getRange(1, 1, 1, 15).getValues()[0],
    OLD_ACCOUNT_KEYS.slice(0, 12).concat(['bridge_status', 'last_updated', 'account_id']),
    'bridge_status sits between account_name and last_updated'
  );
  same(res.idsAssigned, [], 'no account was relabelled manual-####');

  // Every value of every account is still on that account's row.
  const after = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same(Object.keys(after).sort(), Object.keys(before).sort(), 'the same ids, none added');
  Object.keys(before).forEach((id) =>
    OLD_ACCOUNT_KEYS.forEach((k) => same(after[id][k], before[id][k], id + ' ' + k))
  );

  // Every row has its status straight away - unticked rows too.
  same(
    Object.keys(after).sort().map((id) => [id, after[id].bridge_status]),
    [
      ['ACT-fresh', '=IF(TODAY()-DATE(2026,11,28)>1,"Error","")'],
      ['ACT-hidden', '=IF(TODAY()-DATE(2026,8,1)>1,"Error","")'],
      ['ACT-nodate', 'Error'],
      ['ACT-stale', '=IF(TODAY()-DATE(2026,8,16)>1,"Error","")'],
      ['ACT-yday', '=IF(TODAY()-DATE(2026,11,27)>1,"Error","")'],
      ['manual-0001', 'M'],
    ]
  );

  same(sheet.filter, { row: 1, col: 1, numRows: 51, numCols: 15 }, 'the filter still covers account_id');

  // The Dashboard still finds every account: each manual entry is on its own row.
  const rows = dashboardRows(env);
  const manual = (id) => [rows[id].min_payment, rows[id].statement_balance, rows[id].planned, rows[id].extra];
  same(manual('ACT-stale'), [30, 870, 30, 'Plan expires MAR 14, 2028'], 'Bolt bay');
  same(manual('ACT-yday'), [25, '', 815.4, 'x'], 'Cnyn Spark');
  same(manual('ACT-fresh'), ['', '', 18.42, ''], 'Aqua Card');
  same(manual('manual-0001'), ['', '', 1650.75, ''], 'Rent');
  same(cell(env, 'Dashboard', 'I1'), 5820.35, 'Budget');
});

test('accounts: the first Update everything says what it did; the second changes nothing', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedOldAccounts(env);
  seedCurrentDashboard(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));

  env.ctx.menuUpdateEverything();

  const alerts = env.fake.state.alerts;
  assert.strictEqual(alerts.length, 1, 'exactly one dialog');
  assert.strictEqual(alerts[0].title, 'Update everything complete');
  assert.ok(alerts[0].message.includes('\n\nNOT UPDATED (2) - check these yourself:\n'), alerts[0].message);
  assert.ok(
    alerts[0].message.endsWith(
      'One-time change: the "bridge_status" column was added to the Accounts tab (column M), ' +
        'and last_updated and account_id moved one step to the right.'
    ),
    alerts[0].message
  );
  assert.ok(!alerts[0].message.includes('Assigned account id'), 'no account was relabelled');

  // Two tabs, one answer: the Dashboard shows the very same cell as Accounts.
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  const rows = dashboardRows(env);
  Object.keys(rows).forEach((id) => same(rows[id].bridge_status, acc[id].bridge_status, id));
  same(Object.keys(rows).length, 6);

  // A second click: no insert, no note, and not one cell different.
  const accountsAfterFirst = JSON.stringify(sheet.cells);
  newRun(env);
  env.ctx.menuUpdateEverything();
  assert.strictEqual(sheet.inserts, 1, 'the insert happens once, ever');
  assert.ok(!alerts[1].message.includes('One-time change'), alerts[1].message);
  assert.strictEqual(JSON.stringify(sheet.cells), accountsAfterFirst, 'a repeat run is a no-op on Accounts');
});

test('accounts: a bridge update rewrites bridge_status for every row, returned by a bridge or not', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const accounts = seedAccounts(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));

  // ACT-fresh starts with an OLD date in the sheet; the bridge has data from today.
  const freshRow = accounts.cells.findIndex((r) => r[accountIdx(env, 'account_id')] === 'ACT-fresh') + 1;
  accounts._set(freshRow, accountIdx(env, 'last_updated') + 1, env.fake.D('2026-11-20T09:00:00Z'));

  env.ctx.runBridgeUpdate_('test');

  const acc = () => sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  const shownOnAccounts = () => {
    const a = acc();
    const out = {};
    Object.keys(a).forEach((id) => (out[id] = env.fake.shownStatus(a[id].bridge_status)));
    return out;
  };

  // An existing account gets the fetched date, and its status follows that date.
  same(acc()['ACT-fresh'].last_updated.toISOString(), '2026-11-28T09:00:00.000Z');
  same(acc()['ACT-fresh'].bridge_status, '=IF(TODAY()-DATE(2026,11,28)>1,"Error","")');

  // A brand-new account: its date is in last_updated, not in the status column.
  same(acc()['ACT-new'].last_updated.toISOString(), '2026-11-28T10:00:00.000Z');
  same(acc()['ACT-new'].bridge_status, '=IF(TODAY()-DATE(2026,11,28)>1,"Error","")');

  same(shownOnAccounts(), {
    'ACT-fresh': '', 'ACT-new': '',
    'ACT-yday': '', // the bridge did not return it; its own date still decides
    'ACT-stale': 'Error', 'ACT-nodate': 'Error',
    'ACT-hidden': 'Error', // unticked in include, and not returned: still judged
    'manual-0001': 'M',
  }, 'on the day of the update');

  // Nobody updates the sheet for two days: every bridge row says Error by itself.
  env.fake.setNow('2026-11-30T14:00:00Z');
  same(shownOnAccounts(), {
    'ACT-fresh': 'Error', 'ACT-new': 'Error', 'ACT-yday': 'Error', 'ACT-stale': 'Error',
    'ACT-nodate': 'Error', 'ACT-hidden': 'Error', 'manual-0001': 'M',
  }, 'two days on');
});

test('accounts: a row typed by hand gets its id and its M together', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedAccounts(env);
  seedOldDashboard(env);
  const typed = new Array(sheet.cells[0].length).fill('');
  typed[accountIdx(env, 'nickname')] = 'Medical bill';
  typed[accountIdx(env, 'balance')] = -120;
  sheet.cells.push(typed);

  const res = env.ctx.buildDashboard_(); // Setup > Rebuild Dashboard: no bridge involved

  same(Array.from(res.idsAssigned).map((a) => a.id), ['manual-0002']);
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same([acc['manual-0002'].bridge_status, acc['manual-0002'].include], ['M', true]);
  same(acc['ACT-nodate'].bridge_status, 'Error', 'the same pass covers every other row');
});

test('accounts: an insert that stopped before its header is finished, never repeated', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedOldAccounts(env);
  seedCurrentDashboard(env);
  sheet.insertColumnAfter(12); // the column is there, its header is not
  sheet.inserts = 0;

  env.ctx.buildDashboard_();

  assert.strictEqual(sheet.inserts, 0, 'no second insert');
  same(sheet.getRange(1, 13, 1, 3).getValues()[0], ['bridge_status', 'last_updated', 'account_id']);
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same(Object.keys(acc).length, 6, 'no account was relabelled');
  same([acc['manual-0001'].bridge_status, acc['ACT-nodate'].bridge_status], ['M', 'Error']);
});

test('accounts: an unrecognised layout is refused and nothing is touched', () => {
  // (a) A header next to the insertion point was edited by hand.
  const renamed = makeEnv();
  renamed.fake.setNow(NOW);
  const sheetA = seedOldAccounts(renamed);
  const dashA = seedCurrentDashboard(renamed);
  sheetA._set(1, 13, 'updated'); // was last_updated
  const beforeA = JSON.stringify(sheetA.cells);
  const dashBeforeA = JSON.stringify(dashA.cells);
  throwsMatching(() => renamed.ctx.buildDashboard_(), /Accounts layout not recognised/);
  assert.strictEqual(JSON.stringify(sheetA.cells), beforeA, 'Accounts untouched');
  assert.strictEqual(JSON.stringify(dashA.cells), dashBeforeA, 'Dashboard untouched');
  assert.strictEqual(sheetA.inserts, 0);

  // (b) A column of your own sits where bridge_status belongs.
  const shifted = makeEnv();
  shifted.fake.setNow(NOW);
  const sheetB = seedOldAccounts(shifted, { maxCols: 26 });
  seedCurrentDashboard(shifted);
  sheetB.cells.forEach((r, i) => r.splice(12, 0, i === 0 ? 'my notes' : ''));
  const beforeB = JSON.stringify(sheetB.cells);
  throwsMatching(() => shifted.ctx.buildDashboard_(), /Accounts layout not recognised/);
  assert.strictEqual(JSON.stringify(sheetB.cells), beforeB);
  assert.strictEqual(sheetB.inserts, 0);

  // (c) Through the menu: the dialog says so, and nothing was written anywhere -
  //     above all, no account was given a new id.
  const viaMenu = makeEnv();
  viaMenu.fake.setNow(NOW);
  const sheetC = seedOldAccounts(viaMenu);
  const dashC = seedCurrentDashboard(viaMenu);
  seedDataTabs(viaMenu);
  seedBridges(viaMenu, ['bridge.test'], () => ({ code: 200, body: bridgePayload(viaMenu) }));
  sheetC._set(1, 14, 'id'); // was account_id
  const beforeC = JSON.stringify(sheetC.cells);
  const dashBeforeC = JSON.stringify(dashC.cells);
  viaMenu.ctx.menuUpdateEverything();
  const alert = viaMenu.fake.state.alerts[0];
  assert.strictEqual(alert.title, 'Update everything finished with problems');
  assert.ok(alert.message.includes('Accounts layout not recognised'), alert.message);
  assert.ok(alert.message.includes('Nothing was changed'), alert.message);
  assert.strictEqual(JSON.stringify(sheetC.cells), beforeC, 'Accounts untouched');
  assert.strictEqual(JSON.stringify(dashC.cells), dashBeforeC, 'Dashboard untouched');
  same(viaMenu.fake.sheet('Balance').getLastRow(), 1, 'nothing written to Balance');
  same(viaMenu.fake.state.fetchLog.length, 0, 'the bridges were not even contacted');
});

test('accounts: the monthly job performs the move too, and reports as usual', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedOldAccounts(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));
  stubArchives(env);

  env.ctx.runMonthlyMaintenance();

  assert.strictEqual(sheet.inserts, 1);
  const mail = env.fake.state.mails[0];
  assert.strictEqual(mail.subject, '[Finance] Monthly update: 2 accounts not updated, 2 new accounts — 2026-11-28');
  assert.ok(!mail.body.includes('ERRORS'), mail.body);
  assert.ok(mail.body.includes('• Accounts refreshed from the bridges: 4 (1 new)\n'), mail.body);
  assert.ok(mail.body.includes('• Accounts with current data: 3 of 6\n'), mail.body);

  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same(Object.keys(acc).sort(), [
    'ACT-fresh', 'ACT-hidden', 'ACT-new', 'ACT-nodate', 'ACT-stale', 'ACT-yday', 'manual-0001',
  ], 'the same accounts plus the new one - none relabelled');
  same(
    [acc['ACT-new'].bridge_status, acc['ACT-stale'].bridge_status, acc['manual-0001'].bridge_status],
    ['=IF(TODAY()-DATE(2026,11,28)>1,"Error","")', '=IF(TODAY()-DATE(2026,8,16)>1,"Error","")', 'M']
  );
});

test('accounts: a filter that stops short of account_id is stretched over it', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedOldAccounts(env, { filterCols: 12 }); // A:L - the insert lands outside it
  seedCurrentDashboard(env);

  env.ctx.buildDashboard_();

  same(sheet.filter, { row: 1, col: 1, numRows: 51, numCols: 15 });
});

// ===================================================== the list of accounts ===
// AccountChecks.js, AccountMerge.js, UpdateReport.js

/**
 * A household where ONE account came back under a new id:
 *   ACT-old   "HB - Jude - Checking", named, data from 26 Oct -> not updated
 *   ACT-live  no nickname, current, bank name ends in the same digits (4417)
 * beside an account that is fine, one that is simply dead, and a manual row.
 * `more` adds accounts.
 */
function seedTwinAccounts(env, more) {
  const D = env.fake.D;
  const cols = Array.from(env.CONFIG.ACCOUNTS_COLUMNS);
  const accounts = [
    { account_id: 'ACT-fresh', nickname: 'Aqua Card', type: 'Credit card', person: 'Jude', include: true,
      balance: -18.42, institution: 'Alderton Finance', account_name: 'Bold Cash (5290)',
      last_updated: D('2026-11-28T09:00:00Z') },
    { account_id: 'ACT-old', account_note: 'pays the rent', nickname: 'HB - Jude - Checking',
      type: 'Checking', person: 'Jude', apr: 0.02, link: 'heron.example/login', include: true,
      balance: 0.03, institution: 'Heron Bank and Trust Company',
      account_name: 'EVERYDAY ADVENTURE SAVINGS (4417)', last_updated: D('2026-10-26T12:00:00Z') },
    { account_id: 'ACT-stale', nickname: 'Bolt bay (6153)', type: 'Credit card', person: 'Jude', include: true,
      balance: -870, institution: 'Bolt Bay Credit Card by Cyanbank', account_name: 'My Bolt Bay Visa (6153)',
      last_updated: D('2026-08-16T15:00:00Z') },
    // The unnamed row. Two cells were typed on it: `category`, which your row
    // has empty, and `person`, which your row has too (yours must win).
    { account_id: 'ACT-live', person: 'Lorena', category: 'Daily', include: true,
      balance: 4, institution: 'Heron Bank and Trust Company', account_name: 'EVE ADV SAVINGS (4417)',
      last_updated: D('2026-11-27T12:00:00Z') },
    { account_id: 'manual-0001', nickname: 'Rent', type: 'Other', person: 'Household', include: true,
      balance: -1650.75, institution: 'The Wren apartment', account_name: '',
      last_updated: D('2026-07-07T12:00:00Z') },
  ].concat(more || []);
  const rows = accounts.map((a) => {
    const row = new Array(cols.length).fill('');
    cols.forEach((c) => {
      if (a[c.key] !== undefined) row[c.index] = a[c.key];
    });
    return row;
  });
  const sheet = env.fake.addSheet('Accounts', [cols.map((c) => c.key)].concat(rows));
  sheet.filter = { row: 1, col: 1, numRows: 1 + rows.length + 50, numCols: cols.length };
  return sheet;
}

/** The Dashboard for seedTwinAccounts, in the current layout, with manual entries on both twins. */
function seedTwinDashboard(env) {
  const headers = Array.from(env.CONFIG.DASHBOARD.COLUMNS).map((c) => c.header);
  const blank = () => new Array(headers.length).fill('');
  const summary = (label, value) => {
    const r = blank();
    r[7] = label; // H
    r[8] = value; // I
    return r;
  };
  const row = (nick, min, stmt, bal, planned, id, extra) =>
    ['', nick, 'Jude', 'x', '', min, stmt, bal, planned, 'inst', id, '', extra];
  const sheet = env.fake.addSheet('Dashboard', [
    summary('Budget', 6140.62),
    summary('Total Planned', '=SUM(I7:I11)'),
    summary('Remaining', '=I1-I2'),
    blank(),
    blank(),
    headers,
    row('Aqua Card', '', '', -18.42, 18.42, 'ACT-fresh', ''),
    row('Bolt bay (6153)', 30, 870, -870, 30, 'ACT-stale', 'Plan expires MAR 14, 2028'),
    // Your row: Min payment, Planned and Extra are yours; Statement Balance is empty.
    row('HB - Jude - Checking', 25, '', 0.03, 486.19, 'ACT-old', '0 APR until Jun 2028'),
    // The unnamed row: something was typed here too.
    row(' >>EVE ADV SAVINGS (4417)', '', 99, 4, 7, 'ACT-live', 'typed on the new row'),
    row('Rent', '', '', -1650.75, 1650.75, 'manual-0001', ''),
  ], { maxCols: headers.length });
  sheet.hiddenCols = { 11: true }; // K = account_id
  return sheet;
}

/** Balance and Transaction history under both ids, overlapping the way real data did. */
function seedTwinData(env) {
  const D = env.fake.D;
  const B = (iso, id, name, bal) => [D(iso), id, name, bal];
  env.fake.addSheet('Balance', [
    Array.from(env.CONFIG.BALANCE_COLUMNS),
    B('2026-10-20T14:00:00Z', 'ACT-old', 'EVERYDAY ADVENTURE SAVINGS (4417)', 1),
    B('2026-10-20T14:00:00Z', 'ACT-fresh', 'Bold Cash (5290)', -10),
    B('2026-10-26T14:00:00Z', 'ACT-old', 'EVERYDAY ADVENTURE SAVINGS (4417)', 0.03),
    // 24 Nov exists under BOTH ids: a leftover for the old one, a real reading for the live one.
    B('2026-11-24T14:00:00Z', 'ACT-old', 'EVERYDAY ADVENTURE SAVINGS (4417)', 0.03),
    B('2026-11-24T15:00:00Z', 'ACT-live', 'EVE ADV SAVINGS (4417)', 3.5),
    B('2026-11-24T14:00:00Z', 'ACT-stale', 'My Bolt Bay Visa (6153)', -870),
  ]);

  const mine = 'HB - Jude - Checking';
  const unnamed = ' >>EVE ADV SAVINGS (4417)';
  const T = (iso, nick, amount, description, account, id) =>
    [D(iso), nick, amount, description, '', '', false, account, id];
  env.fake.addSheet('Transaction', [
    Array.from(env.CONFIG.TRANSACTION_COLUMNS),
    T('2026-10-05T17:00:00Z', mine, -10, 'Only the old id has this one', 'ACT-old', 'TRN-o1'),
    T('2026-10-20T17:00:00Z', mine, -20, 'POS PURCHASE 123', 'ACT-old', 'TRN-o2'), // = TRN-n2
    T('2026-10-21T17:00:00Z', mine, -5, 'Coffee, morning', 'ACT-old', 'TRN-o3'), // = TRN-n3
    T('2026-10-21T18:00:00Z', mine, -5, 'Coffee, afternoon', 'ACT-old', 'TRN-o4'), // second $5 that day
    T('2026-10-22T17:00:00Z', mine, -42, 'Amount of TRN-n6, but a day earlier', 'ACT-old', 'TRN-o6'),
    T('2026-10-24T17:00:00Z', mine, -8, 'Day of TRN-n7, but another amount', 'ACT-old', 'TRN-o7'),
    T('2026-10-20T12:00:00Z', unnamed, -20, 'Point of sale', 'ACT-live', 'TRN-n2'),
    T('2026-10-21T12:00:00Z', unnamed, -5, 'COFFEE', 'ACT-live', 'TRN-n3'),
    T('2026-10-23T12:00:00Z', unnamed, -42, 'Amount of TRN-o6, a day later', 'ACT-live', 'TRN-n6'),
    T('2026-10-24T12:00:00Z', unnamed, -9, 'Day of TRN-o7, another amount', 'ACT-live', 'TRN-n7'),
    T('2026-10-25T12:00:00Z', unnamed, -33, 'Amount of the undated row', 'ACT-live', 'TRN-n9'),
    T('2026-11-25T12:00:00Z', unnamed, -7, 'Only the live id has this one', 'ACT-live', 'TRN-n5'),
    T('2026-11-20T18:00:00Z', 'Aqua Card', -5, 'Coffee', 'ACT-fresh', 'TRN-f1'),
    // No real date: can never be matched, so it must never be dropped.
    ['see note', mine, -33, 'no real date', '', '', false, 'ACT-old', 'TRN-o9'],
  ]);
}

/** The Plots tab as "Plot > Grouped > Accounts" + "Show plot" left it for seedTwinAccounts. */
function seedTwinPlots(env) {
  const sheet = env.fake.addSheet('Plots', [], { maxCols: 42 });
  [
    [' >>EVE ADV SAVINGS (4417)', false, 4, 'ACT-live'],
    ['HB - Jude - Checking', true, 0.03, 'ACT-old'],
    ['Aqua Card', false, -18.42, 'ACT-fresh'],
    ['Bolt bay (6153)', false, -870, 'ACT-stale'],
    ['Rent', true, -1650.75, 'manual-0001'], // ticked, and in the LAST row of the list
  ].forEach((r, i) => r.forEach((v, c) => sheet._set(i + 1, c + 1, v)));
  sheet._set(1, 5, 'Month'); // the helper table starts here
  sheet._set(1, 40, 'accounts');
  sheet._set(2, 40, 'grouped');
  sheet._set(3, 40, 'ACT-fresh,ACT-old');
  sheet._set(1, 41, 'account_id');
  sheet._set(1, 42, 'color');
  [['ACT-fresh', '#4285F4'], ['ACT-live', '#DB4437'], ['ACT-old', '#F4B400']].forEach((p, i) => {
    sheet._set(2 + i, 41, p[0]);
    sheet._set(2 + i, 42, p[1]);
  });
  return sheet;
}

/** The bridges return the live id (never the old one), with fresh data. */
function twinPayload(env, change) {
  const e = env.fake.epoch;
  const body = {
    errors: [],
    accounts: [
      { id: 'ACT-fresh', name: 'Bold Cash (5290)', org: { name: 'Alderton Finance' },
        balance: '-20.00', 'balance-date': e('2026-11-28T09:00:00Z'),
        transactions: [{ id: 'TRN-f1', posted: e('2026-11-20T18:00:00Z'), amount: '-5.00', description: 'Coffee' }] },
      { id: 'ACT-live', name: 'EVE ADV SAVINGS (4417)', org: { name: 'Heron Bank and Trust Company' },
        balance: '5.03', 'balance-date': e('2026-11-28T10:00:00Z'),
        transactions: [{ id: 'TRN-n5', posted: e('2026-11-25T12:00:00Z'), amount: '-7.00',
          description: 'Only the live id has this one' }] },
      { id: 'ACT-stale', name: 'My Bolt Bay Visa (6153)', org: { name: 'Bolt Bay Credit Card by Cyanbank' },
        balance: '-870.00', 'balance-date': e('2026-08-16T15:00:00Z'), transactions: [] },
    ],
  };
  if (change) change(body);
  return body;
}

/** The whole twin household, bridges included. */
function seedTwinWorld(env, opts) {
  opts = opts || {};
  env.fake.setNow(NOW);
  const world = {
    accounts: seedTwinAccounts(env, opts.moreAccounts),
    dashboard: seedTwinDashboard(env),
    plots: seedTwinPlots(env),
  };
  seedTwinData(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: twinPayload(env, opts.payload) }));
  return world;
}

/**
 * Everything a merge may touch, as one comparable text: every cell of the five
 * tabs (empty tails trimmed, dates as ISO text).
 */
const tabState = (env) => {
  const out = {};
  ['Accounts', 'Balance', 'Transaction', 'Dashboard', 'Plots'].forEach((name) => {
    const rows = env.fake.sheet(name).cells.map((r) => {
      const row = r.slice();
      while (row.length && row[row.length - 1] === '') row.pop();
      return row;
    });
    while (rows.length && !rows[rows.length - 1].length) rows.pop();
    out[name] = rows;
  });
  return JSON.stringify(out);
};

const record = (over) =>
  Object.assign(
    { row: 2, id: 'ACT-x', manual: false, notUpdated: false, lastUpdated: null, named: true,
      name: 'Some name', display: 'Some name', accountName: 'Bank name (1111)', institution: 'Bank',
      digits: '1111', nickDigits: '' },
    over
  );

test('accounts: new accounts are never written over existing rows, even with an empty row inside the list', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const D = env.fake.D;
  const idCol = accountIdx(env, 'account_id') + 1;
  const nickCol = accountIdx(env, 'nickname') + 1;
  const fetched = (ids) => ids.map((id) => ({
    account_id: id, account_name: 'Bank name ' + id, balance: 1, credit_limit: '', institution: 'Bank',
    last_updated: D(NOW),
  }));
  const idsByRow = (sheet) => {
    const out = {};
    for (let r = 2; r <= sheet.getLastRow(); r++) out[r] = sheet._get(r, idCol);
    return out;
  };
  /** The six accounts in rows 2-7, with `emptyRows` empty rows inserted from row 4. */
  const withGap = (emptyRows) => {
    const sheet = seedAccounts(env);
    for (let i = 0; i < emptyRows; i++) sheet.cells.splice(3, 0, new Array(sheet.cells[0].length).fill(''));
    return sheet;
  };

  // ONE empty row inside the list, THREE new accounts. The old code started the
  // block in that gap and wrote over the two accounts below it.
  let sheet = withGap(1);
  same(env.ctx.syncAccounts_(fetched(['ACT-n1', 'ACT-n2', 'ACT-n3'])).added, 3);
  same(idsByRow(sheet), {
    2: 'ACT-fresh', 3: 'ACT-yday', 4: '', 5: 'ACT-stale', 6: 'ACT-nodate', 7: 'ACT-hidden', 8: 'manual-0001',
    9: 'ACT-n1', 10: 'ACT-n2', 11: 'ACT-n3',
  }, 'the gap is too small, so it is skipped');
  same([sheet._get(5, nickCol), sheet._get(7, nickCol), sheet._get(8, nickCol)],
    ['Bolt bay (6153)', 'Old duplicate', 'Rent'], 'and what was typed on the rows below it is still there');

  // A gap that IS big enough is used, exactly.
  sheet = withGap(2);
  env.ctx.syncAccounts_(fetched(['ACT-n1', 'ACT-n2']));
  same(idsByRow(sheet), {
    2: 'ACT-fresh', 3: 'ACT-yday', 4: 'ACT-n1', 5: 'ACT-n2', 6: 'ACT-stale', 7: 'ACT-nodate', 8: 'ACT-hidden',
    9: 'manual-0001',
  });

  // One new account still takes the first empty row, as it always did.
  sheet = withGap(1);
  env.ctx.syncAccounts_(fetched(['ACT-n1']));
  same(sheet._get(4, idCol), 'ACT-n1');

  // No gap: straight after the last account - also when unticked `include`
  // checkboxes (FALSE) reach far below the data, as they do in the real sheet.
  sheet = withGap(0);
  for (let r = 8; r <= 60; r++) sheet._set(r, accountIdx(env, 'include') + 1, false);
  env.ctx.syncAccounts_(fetched(['ACT-n1', 'ACT-n2']));
  same([sheet._get(7, idCol), sheet._get(8, idCol), sheet._get(9, idCol), sheet._get(10, idCol)],
    ['manual-0001', 'ACT-n1', 'ACT-n2', '']);

  // The sheet's content ends ONE row below the last account, and two accounts
  // arrive: the empty rows go on below the sheet's last row, so no row is skipped.
  sheet = withGap(0);
  sheet._set(8, accountIdx(env, 'include') + 1, false);
  env.ctx.syncAccounts_(fetched(['ACT-n1', 'ACT-n2']));
  same([sheet._get(8, idCol), sheet._get(9, idCol)], ['ACT-n1', 'ACT-n2']);
});

test('checks: the digits at the end of a bank name', () => {
  const env = makeEnv();
  const d = env.ctx.accountTailDigits_;
  same(
    ['EVE ADV SAVINGS (4417)', 'gas rewards Visa Signature・ (6471)', 'My Bolt Bay® Visa® Card-6153 (6153) ',
      'Account', 'Account (2685)', 'Plan (2026) Gold', 'Loan (12)', 'Ref (1234567)', '', null].map(d),
    ['4417', '6471', '6153', '', '2685', '', '', '', '', '']
  );
});

test('checks: a pair is ONE not-updated row and ONE unnamed current row with the same digits', () => {
  const env = makeEnv();
  const classify = (records) => {
    const res = env.ctx.classifyAccounts_(records);
    return {
      pairs: Array.from(res.pairs).map((p) => p.old.id + '>' + p.fresh.id),
      unnamed: Array.from(res.unnamed).map((u) => u.record.id),
      totals: [res.total, res.bridge, res.manual],
    };
  };
  const dead = (id, digits, over) =>
    record(Object.assign({ id, digits, notUpdated: true, name: 'Named ' + id }, over));
  const fresh = (id, digits, over) =>
    record(Object.assign({ id, digits, named: false, name: 'Bank ' + id, accountName: 'Bank ' + id }, over));

  same(classify([dead('A', '4417'), fresh('B', '4417')]),
    { pairs: ['A>B'], unnamed: [], totals: [2, 2, 0] }, 'the plain case');
  same(classify([dead('A', '4417'), fresh('B', '4417', { named: true })]).pairs, [],
    'a row you named is its own account');
  same(classify([dead('A', '4417'), fresh('B', '9999')]),
    { pairs: [], unnamed: ['B'], totals: [2, 2, 0] }, 'different digits: a new account');
  same(classify([dead('A', '4417'), fresh('B', '4417'), fresh('C', '4417')]),
    { pairs: [], unnamed: ['B', 'C'], totals: [3, 3, 0] }, 'two candidates: never guessed');
  same(classify([dead('A', '4417'), dead('A2', '4417'), fresh('B', '4417')]),
    { pairs: [], unnamed: ['B'], totals: [3, 3, 0] }, 'two dead rows: never guessed');
  same(classify([record({ id: 'A', digits: '4417' }), fresh('B', '4417')]).pairs, [],
    'your row is still updating: not a pair');
  same(classify([dead('A', ''), fresh('B', '')]),
    { pairs: [], unnamed: ['B'], totals: [2, 2, 0] }, 'no digits: nothing to pair on');
  same(classify([record({ id: 'manual-0001', manual: true, digits: '4417' }), fresh('B', '4417')]),
    { pairs: [], unnamed: ['B'], totals: [2, 1, 1] }, 'a manual row is never paired');
  same(classify([dead('A', '4417', { named: false }), fresh('B', '4417')]),
    { pairs: ['A>B'], unnamed: [], totals: [2, 2, 0] }, 'an unnamed dead row still has history to keep');
  same(classify([dead('A', '4417', { institution: 'Falcon National Bank of Dayton' }),
    fresh('B', '4417', { institution: 'FNBD - Credit Card (falconbankcard)' })]).pairs, ['A>B'],
    'the institution may differ');
});

test('checks: an unnamed account gets a hint naming its look-alike', () => {
  const env = makeEnv();
  const hint = (r, all) => env.ctx.accountHint_(r, all);
  const visa = record({ id: 'N1', named: false, name: 'Visa Platinum (8325)', accountName: 'Visa Platinum (8325)',
    digits: '8325' });
  const manual = record({ id: 'manual-0008', manual: true, name: 'Heron Bank Credit (8325)',
    accountName: 'Credit card (8325)', digits: '8325' });
  same(hint(visa, [visa, manual]), 'same last digits as Heron Bank Credit (8325)',
    'a bridge may start to cover a card typed in by hand');
  same(hint(visa, [visa, record({ id: 'O', digits: '', nickDigits: '8325', name: 'Old card (8325)' })]),
    'same last digits as Old card (8325)', 'the digits may only be in the nickname');

  const account = record({ id: 'N2', named: false, name: 'Account', accountName: 'Account', digits: '',
    institution: 'Marlowe MasterCard' });
  const marlowe = record({ id: 'M', name: 'Marlowe (9146)', accountName: 'Account', digits: '',
    institution: 'marlowe mastercard', notUpdated: true });
  same(hint(account, [account, marlowe]), 'may be Marlowe (9146), which stopped updating');
  same(hint(account, [account, Object.assign({}, marlowe, { notUpdated: false })]), '',
    'an account that still updates is not a candidate');
  same(hint(visa, [visa]), '');
});

test('update everything: an account under a new id is merged on Yes, and nothing you typed is lost', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  env.fake.answerQuestions('YES');

  env.ctx.menuUpdateEverything();

  // ---- the dialogs: ONE question, then the short report
  const alerts = env.fake.state.alerts;
  same(alerts.map((a) => [a.title, a.buttons]), [
    ['Same account, new id (1)', 'YES_NO'],
    ['Update everything complete', 'OK'],
  ]);
  assert.ok(alerts[0].message.startsWith('One account came back from the bridges under a new id'), alerts[0].message);
  assert.ok(alerts[0].message.includes('\n\n  HB - Jude - Checking  →  EVE ADV SAVINGS (4417)\n\n'), alerts[0].message);
  // Three cells had been filled on BOTH rows. Yours stay - and what was dropped is named.
  same(alerts[1].message.split('\n'), [
    'Merged 1 account that had come back under a new id.',
    'Both rows had a value in 3 cells; yours stayed:',
    '  HB - Jude - Checking, Planned: kept "486.19", dropped "7"',
    '  HB - Jude - Checking, Extra: kept "0 APR until Jun 2028", dropped "typed on the new row"',
    '  HB - Jude - Checking, person: kept "Jude", dropped "Lorena"',
    '',
    'NOT UPDATED (1) - check these yourself:',
    '  Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank',
    '',
    'Accounts: 4 (3 from bridges, 1 manual). Before this update: 5.',
    'Dashboard rebuilt: 4 accounts listed.',
  ]);
  assert.ok(
    env.fake.state.logs.includes('[Finance] Merge: HB - Jude - Checking, Planned: kept "486.19", dropped "7".'),
    'each dropped value is logged the moment it is dropped'
  );

  // ---- Accounts: your row survived, where it was, with the new id and live values
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same(Object.keys(acc).sort(), ['ACT-fresh', 'ACT-live', 'ACT-stale', 'manual-0001']);
  const merged = acc['ACT-live'];
  same(
    [merged.account_note, merged.nickname, merged.type, merged.person, merged.apr, merged.link, merged.include],
    ['pays the rent', 'HB - Jude - Checking', 'Checking', 'Jude', 0.02, 'heron.example/login', true],
    'everything you typed'
  );
  same(merged.category, 'Daily', 'a cell you left empty takes what was typed on the new row');
  same([merged.balance, merged.institution, merged.account_name],
    [5.03, 'Heron Bank and Trust Company', 'EVE ADV SAVINGS (4417)'], 'the live values');
  same(merged.last_updated.toISOString(), '2026-11-28T10:00:00.000Z');
  same(env.fake.shownStatus(merged.bridge_status), '', 'current again');
  same(world.accounts._get(3, accountIdx(env, 'account_id') + 1), 'ACT-live', 'in the row your account had');
  same(world.accounts.deletes, 1, 'exactly one row was removed');
  same(world.accounts.filter.numRows, 55, 'and the header filter shrank with it');

  // ---- Balance: one history, one row per day
  const bal = env.fake.sheet('Balance');
  const balance = [];
  for (let r = 2; r <= bal.getLastRow(); r++) {
    balance.push([bal._get(r, 1).toISOString().slice(0, 10), bal._get(r, 2), bal._get(r, 4)]);
  }
  same(balance, [
    ['2026-10-20', 'ACT-live', 1],
    ['2026-10-20', 'ACT-fresh', -10],
    ['2026-10-26', 'ACT-live', 0.03],
    ['2026-11-24', 'ACT-live', 3.5], // the live id's reading; the old id's leftover for that day is gone
    ['2026-11-24', 'ACT-stale', -870],
    ['2026-11-28', 'ACT-fresh', -20],
    ['2026-11-28', 'ACT-live', 5.03],
  ]);

  // ---- Transaction: each transaction once, all under the live id, with your name
  const tx = sheetRowsById(env, 'Transaction', 'transaction_id', env.CONFIG.TRANSACTION_COLUMNS);
  // Dropped as duplicates: TRN-o2 (= n2) and ONE of the two $5.00 coffees (= n3).
  // Kept: same amount on another day (o6/n6), same day with another amount
  // (o7/n7), and the row without a real date (o9), whatever it resembles.
  const merged_ids = ['TRN-n2', 'TRN-n3', 'TRN-n5', 'TRN-n6', 'TRN-n7', 'TRN-n9',
    'TRN-o1', 'TRN-o4', 'TRN-o6', 'TRN-o7', 'TRN-o9'];
  same(Object.keys(tx).sort(), ['TRN-f1'].concat(merged_ids));
  merged_ids.forEach((id) =>
    same([tx[id].account_id, tx[id].nickname], ['ACT-live', 'HB - Jude - Checking'], id));
  same([tx['TRN-f1'].account_id, tx['TRN-f1'].nickname], ['ACT-fresh', 'Aqua Card'], 'other accounts untouched');
  same(env.fake.sheet('Transaction').getLastRow(), 13, 'no stale copies left at the bottom');

  // ---- Dashboard: your entries are on the merged account; the unnamed row is gone
  const rows = dashboardRows(env);
  same(Object.keys(rows).sort(), ['ACT-fresh', 'ACT-live', 'ACT-stale', 'manual-0001']);
  const d = rows['ACT-live'];
  same([d.nickname, d.min_payment, d.planned, d.extra, d.balance],
    ['HB - Jude - Checking', 25, 486.19, '0 APR until Jun 2028', 5.03], 'yours win');
  same(d.statement_balance, 99, 'an entry you left empty takes the one typed on the new row');
  same(rows['ACT-stale'].extra, 'Plan expires MAR 14, 2028', 'other rows untouched');
  same(cell(env, 'Dashboard', 'I1'), 6140.62, 'Budget');

  // ---- Plots: your colour, your ticks - also the tick in the last row of the old list
  same(world.plots.getRange(1, 1, 6, 4).getValues(), [
    ['HB - Jude - Checking', true, 5.03, 'ACT-live'],
    ['Aqua Card', false, -20, 'ACT-fresh'],
    ['Bolt bay (6153)', false, -870, 'ACT-stale'],
    ['Rent', true, -1650.75, 'manual-0001'],
    ['', '', '', ''],
    ['', '', '', ''],
  ]);
  same(world.plots.getRange(2, 41, 3, 2).getValues(),
    [['ACT-fresh', '#4285F4'], ['ACT-live', '#F4B400'], ['', '']], 'the colour the account has always had');
  same(world.plots._get(3, 40), 'ACT-live,manual-0001', 'saved selection');
  same([world.plots._get(1, 40), world.plots._get(2, 40), world.plots._get(1, 5)],
    ['accounts', 'grouped', 'Month'], 'the rest of the Plots tab is untouched');

  // ---- and the next update has nothing left to ask
  env.ctx.menuUpdateEverything();
  same(alerts.length, 3, 'no second question');
  same(alerts[2].message.split('\n')[0], 'NOT UPDATED (1) - check these yourself:');
  assert.ok(!/MISSING|NEW ACCOUNT|SAME ACCOUNT/.test(alerts[2].message), alerts[2].message);
  same(world.accounts.deletes, 1);
});

test('update everything: on No nothing is merged, and the question comes back', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  env.fake.answerQuestions('NO');

  env.ctx.menuUpdateEverything();

  const alerts = env.fake.state.alerts;
  same(alerts.map((a) => a.title), ['Same account, new id (1)', 'Update everything complete']);
  same(alerts[1].message.split('\n').slice(0, 2), [
    'SAME ACCOUNT, NEW ID (1) - not merged: you answered No. You will be asked again at the next update.',
    '',
  ]);
  assert.ok(!alerts[1].message.includes('NEW ACCOUNT'), 'the unnamed half of a pair is not a new account');
  assert.ok(alerts[1].message.includes('Accounts: 5 (4 from bridges, 1 manual).\n'), alerts[1].message);

  same(world.accounts.deletes, 0);
  const acc = sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env));
  same([acc['ACT-old'].nickname, acc['ACT-live'].nickname], ['HB - Jude - Checking', '']);
  const rows = dashboardRows(env);
  same([rows['ACT-old'].planned, rows['ACT-live'].planned], [486.19, 7], 'each row keeps its own entries');
  same(sheetRowsById(env, 'Transaction', 'transaction_id', env.CONFIG.TRANSACTION_COLUMNS)['TRN-o2'].account_id,
    'ACT-old');
  same(world.plots._get(3, 40), 'ACT-fresh,ACT-old');

  env.ctx.menuUpdateEverything();
  same(alerts.map((a) => a.buttons), ['YES_NO', 'OK', 'YES_NO', 'OK'], 'asked again, once per update');
});

test('update from bridges: lists the pair, asks nothing, merges nothing', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  env.fake.answerQuestions('YES'); // there must be no question to say Yes to

  env.ctx.updateFromBridges();

  const alerts = env.fake.state.alerts;
  same(alerts.map((a) => [a.title, a.buttons]), [['Update from bridges complete', 'OK']]);
  same(alerts[0].message.split('\n').slice(0, 4), [
    'SAME ACCOUNT, NEW ID (1) - in the sheet twice:',
    '  HB - Jude - Checking  →  EVE ADV SAVINGS (4417)',
    'Run Finance > Update everything to merge them.',
    '',
  ]);
  same(world.accounts.deletes, 0);
});

test('monthly job: never asks and never merges', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  env.fake.answerQuestions('YES');
  stubArchives(env);
  const dashboardBefore = JSON.stringify(world.dashboard.cells);

  env.ctx.runMonthlyMaintenance();

  same(env.fake.state.alerts.length, 0, 'no dialog of any kind');
  same(world.accounts.deletes, 0);
  same(Object.keys(sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env))).length, 5);
  same(JSON.stringify(world.dashboard.cells), dashboardBefore);
  same(env.fake.state.mails.length, 1);
});

test('merge: two candidates for one account are never guessed at', () => {
  const env = makeEnv();
  const D = env.fake.D;
  const world = seedTwinWorld(env, {
    moreAccounts: [{ account_id: 'ACT-other', include: true, balance: 9, institution: 'Another Bank',
      account_name: 'Rewards Card (4417)', last_updated: D('2026-11-28T09:00:00Z') }],
  });
  env.fake.answerQuestions('YES');

  env.ctx.menuUpdateEverything();

  const alerts = env.fake.state.alerts;
  same(alerts.map((a) => a.buttons), ['OK'], 'no question');
  same(alerts[0].message.split('\n').slice(0, 6), [
    'NEW ACCOUNTS (2) - not named by you yet:',
    '  Rewards Card (4417) -- Another Bank',
    '      same last digits as HB - Jude - Checking, EVE ADV SAVINGS (4417)',
    '  EVE ADV SAVINGS (4417) -- Heron Bank and Trust Company',
    '      same last digits as HB - Jude - Checking, Rewards Card (4417)',
    'Know them? Give each a nickname on the Accounts tab. If not, check with the institution.',
  ]);
  same(world.accounts.deletes, 0);

  // Naming the one that is a different account settles it: the other is a pair again.
  const row = world.accounts.cells.findIndex((r) => r[accountIdx(env, 'account_id')] === 'ACT-other') + 1;
  world.accounts._set(row, accountIdx(env, 'nickname') + 1, 'Rewards (4417)');
  env.ctx.menuUpdateEverything();
  same(alerts.map((a) => a.buttons), ['OK', 'YES_NO', 'OK']);
  same(world.accounts.deletes, 1);
  same(Object.keys(sheetRowsById(env, 'Accounts', 'account_id', accountKeys(env))).sort(),
    ['ACT-fresh', 'ACT-live', 'ACT-other', 'ACT-stale', 'manual-0001']);
});

test('merge: a run that stops anywhere is finished by the next update, with nothing lost', () => {
  // What the sheet looks like when nothing goes wrong: update + merge, then one more update.
  const control = makeEnv();
  seedTwinWorld(control);
  control.fake.answerQuestions('YES');
  control.ctx.menuUpdateEverything();
  control.ctx.menuUpdateEverything();
  const expected = tabState(control);

  // Each entry breaks the FIRST run at a different point, and returns how to repair the break.
  const stop = () => {
    throw new Error('connection lost');
  };
  const breaks = {
    'after Balance': (env) => {
      const real = env.ctx.rekeyTransactionRows_;
      env.ctx.rekeyTransactionRows_ = stop;
      return () => (env.ctx.rekeyTransactionRows_ = real);
    },
    'after Transaction and Plots': (env) => {
      const real = env.ctx.rekeyDashboardRows_;
      env.ctx.rekeyDashboardRows_ = stop;
      return () => (env.ctx.rekeyDashboardRows_ = real);
    },
    'after the Dashboard ids': (env) => {
      const real = env.ctx.mergeAccountsRowPair_;
      env.ctx.mergeAccountsRowPair_ = stop;
      return () => (env.ctx.mergeAccountsRowPair_ = real);
    },
    'Accounts: before the unnamed row is deleted': (env) => {
      const sheet = env.fake.sheet('Accounts');
      sheet.deleteRow = stop;
      return () => delete sheet.deleteRow;
    },
    'Accounts: after the delete, before your row gets the new id': (env) => {
      const sheet = env.fake.sheet('Accounts');
      const proto = Object.getPrototypeOf(sheet);
      sheet.deleteRow = function (pos) {
        proto.deleteRow.call(sheet, pos);
        sheet.getRange = stop;
      };
      return () => {
        delete sheet.deleteRow;
        delete sheet.getRange;
      };
    },
  };

  Object.keys(breaks).forEach((point) => {
    const env = makeEnv();
    const world = seedTwinWorld(env);
    env.fake.answerQuestions('YES');
    const repair = breaks[point](env);

    env.ctx.menuUpdateEverything(); // stops half-way
    const alerts = env.fake.state.alerts;
    repair();
    same(alerts.length, 2, point);
    same(alerts[1].title, 'Update everything finished with problems', point);
    assert.ok(
      alerts[1].message.includes('MERGE DID NOT FINISH:\n  connection lost\n' +
        'Nothing is lost. Run Update everything again and answer Yes to finish it.'),
      point + ': ' + alerts[1].message
    );

    // Half-way, everything you typed still exists somewhere in the sheet.
    const everything = JSON.stringify([world.accounts.cells, world.dashboard.cells]);
    ['HB - Jude - Checking', 'pays the rent', 'heron.example/login', '486.19', '0 APR until Jun 2028', 'Daily']
      .forEach((typed) => assert.ok(everything.includes(typed), point + ': lost "' + typed + '"'));

    env.ctx.menuUpdateEverything(); // the next update
    same(alerts.length, 4, point + ': asked again');
    same(alerts[3].title, 'Update everything complete', point);
    assert.ok(!/MISSING|NEW ACCOUNT|SAME ACCOUNT|DID NOT FINISH/.test(alerts[3].message),
      point + ': ' + alerts[3].message);
    assert.strictEqual(tabState(env), expected, point + ': the sheet ends up exactly as if nothing had gone wrong');
  });
});

test('checks: a renamed account and a missing row are each reported, once', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedAccounts(env);
  seedDataTabs(env);
  let payload = () => bridgePayload(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: payload() }));
  const summary = () => env.ctx.runBridgeUpdate_('test').summary;

  assert.ok(!/RENAMED|MISSING/.test(summary()), 'first run: nothing to compare with, nothing reported');

  // The institution renames an account you named, and one nobody named.
  payload = () => {
    const p = bridgePayload(env);
    p.accounts[0].name = 'Bold Cash Everyday (5290)';
    p.accounts[2].name = 'Mystery card (5555)';
    return p;
  };
  const renamed = summary();
  assert.ok(renamed.includes(
    'RENAMED BY THE INSTITUTION (2):\n' +
      '  Aqua Card: "Bold Cash (5290)" is now "Bold Cash Everyday (5290)"\n' +
      '  "Mystery <b>card</b>" is now "Mystery card (5555)"\n'
  ), renamed);
  assert.ok(!summary().includes('RENAMED'), 'said once');

  // A row is deleted by hand between two updates.
  const idCol = accountIdx(env, 'account_id');
  sheet.deleteRow(sheet.cells.findIndex((r) => r[idCol] === 'ACT-yday') + 1);
  const missing = summary();
  assert.ok(missing.includes(
    'MISSING FROM THE ACCOUNTS TAB (1):\n' +
      '  Cnyn Spark -- gone since the last update\n' +
      'File > Version history shows when, and can bring it back.\n'
  ), missing);
  assert.ok(missing.includes('Accounts: 6 (5 from bridges, 1 manual).'), missing);
  assert.ok(!summary().includes('MISSING'), 'said once');
});

test('checks: an update that loses a row itself says so in the same dialog', () => {
  const env = makeEnv();
  env.fake.setNow(NOW);
  const sheet = seedAccounts(env);
  seedDataTabs(env);
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: bridgePayload(env) }));
  // Something goes wrong INSIDE the update: a row vanishes while it is writing.
  const real = env.ctx.syncAccounts_;
  env.ctx.syncAccounts_ = function (accounts) {
    const res = real(accounts);
    sheet.deleteRow(sheet.cells.findIndex((r) => r[accountIdx(env, 'account_id')] === 'manual-0001') + 1);
    return res;
  };

  const res = env.ctx.runBridgeUpdate_('test');
  assert.ok(
    res.summary.includes('MISSING FROM THE ACCOUNTS TAB (1):\n  Rent -- lost DURING this update\n'),
    res.summary
  );
});

test('checks: a named row that is deleted comes back unnamed - and is reported as gone, not just as new', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  env.fake.answerQuestions('YES');
  env.ctx.menuUpdateEverything(); // merges; the record of the tab now holds the merged row

  const idCol = accountIdx(env, 'account_id');
  world.accounts.deleteRow(world.accounts.cells.findIndex((r) => r[idCol] === 'ACT-live') + 1);
  env.ctx.menuUpdateEverything();

  const message = env.fake.state.alerts[2].message;
  same(message.split('\n').slice(0, 7), [
    'NEW ACCOUNT (1) - not named by you yet:',
    '  EVE ADV SAVINGS (4417) -- Heron Bank and Trust Company',
    'Know it? Give it a nickname on the Accounts tab. If not, check with the institution.',
    '',
    'MISSING FROM THE ACCOUNTS TAB (1):',
    '  HB - Jude - Checking -- gone since the last update; the bridge added it again as a new row',
    'File > Version history shows when, and can bring it back.',
  ]);
});

test('merge: an account stays on the Dashboard even if you had unticked its dead row', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  // The usual reaction to a row that says Error: hide it. The live, unnamed row stays ticked.
  const idCol = accountIdx(env, 'account_id');
  const includeCol = accountIdx(env, 'include') + 1;
  const rowOfId = (id) => world.accounts.cells.findIndex((r) => r[idCol] === id) + 1;
  world.accounts._set(rowOfId('ACT-old'), includeCol, false);
  env.fake.answerQuestions('YES');

  env.ctx.menuUpdateEverything();

  same(world.accounts._get(rowOfId('ACT-live'), includeCol), true, 'shown, because the live row was');
  assert.ok(dashboardRows(env)['ACT-live'], 'and it is on the Dashboard');
  assert.ok(!env.fake.state.alerts[1].message.includes('include'), 'not reported as a conflict');

  // Both rows unticked: it stays hidden.
  const env2 = makeEnv();
  const world2 = seedTwinWorld(env2);
  const row2 = (id) => world2.accounts.cells.findIndex((r) => r[idCol] === id) + 1;
  world2.accounts._set(row2('ACT-old'), includeCol, false);
  world2.accounts._set(row2('ACT-live'), includeCol, false);
  env2.fake.answerQuestions('YES');
  env2.ctx.menuUpdateEverything();
  same(world2.accounts._get(row2('ACT-live'), includeCol), false);
});

test('merge: only what was asked for, and only while it still is a pair', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  const before = tabState(env);
  const merge = (pairs) => Array.from(env.ctx.mergeAccountPairs_(pairs).merged).length;

  same(merge([{ oldId: 'ACT-stale', newId: 'ACT-live' }]), 0, 'not a pair the sheet knows');
  same(merge([]), 0, 'nothing asked');
  assert.strictEqual(tabState(env), before, 'and nothing was written');

  // You said Yes, but named the new row before the merge ran: it is its own account now.
  const row = world.accounts.cells.findIndex((r) => r[accountIdx(env, 'account_id')] === 'ACT-live') + 1;
  world.accounts._set(row, accountIdx(env, 'nickname') + 1, 'A different account');
  same(merge([{ oldId: 'ACT-old', newId: 'ACT-live' }]), 0);
  same(world.accounts.deletes, 0);
});

test('merge: a Plots list longer than the trim limit is cleaned up too', () => {
  const env = makeEnv();
  const world = seedTwinWorld(env);
  // The live sheet lists 61 accounts; Plots only trims leftovers up to row 28.
  env.CONFIG.PLOTS.SELECTOR_MAX_ROWS = 3;
  env.fake.answerQuestions('YES');

  env.ctx.menuUpdateEverything();

  same(world.plots.getRange(4, 1, 2, 4).getValues(), [
    ['Rent', true, -1650.75, 'manual-0001'],
    ['', '', '', ''],
  ], 'the fifth row of the old list is gone');
});

test('checks: the record of the tab survives any size, and a damaged one is ignored', () => {
  const env = makeEnv();
  const now = env.fake.D(NOW);
  const records = [];
  for (let i = 0; i < 400; i++) {
    records.push(record({ id: 'ACT-' + String(i).padStart(4, '0') + '-0000-4000-8000-000000000000',
      name: 'Card® ・ number ' + i }));
  }
  env.ctx.writeAccountsBaseline_(records, now);

  const props = env.fake.state.props;
  const pieces = Number(props.ACCOUNTS_BASELINE);
  assert.ok(pieces > 1, 'stored in more than one piece');
  for (let i = 0; i < pieces; i++) {
    const piece = props['ACCOUNTS_BASELINE_' + i];
    assert.ok(piece.length <= 8000 && /^[\x20-\x7e]*$/.test(piece), 'piece ' + i + ' is small, plain ASCII');
  }
  const back = env.ctx.readAccountsBaseline_();
  same(Object.keys(back.byId).length, 400);
  same(back.byId['ACT-0399-0000-4000-8000-000000000000'], 'Card® ・ number 399');
  same(back.at, '2026-11-28T14:00:00.000Z');

  // A shorter list afterwards leaves no stale pieces behind.
  env.ctx.writeAccountsBaseline_(records.slice(0, 3), now, { [records[0].id]: true });
  same(Object.keys(props).filter((k) => k.indexOf('ACCOUNTS_BASELINE') === 0).sort(),
    ['ACCOUNTS_BASELINE', 'ACCOUNTS_BASELINE_0']);
  same(Object.keys(env.ctx.readAccountsBaseline_().byId).length, 2, 'and the left-out id is not remembered');

  props.ACCOUNTS_BASELINE_0 = '{"at": broken';
  same(env.ctx.readAccountsBaseline_(), null);
});

// =================================================================== runner ===

let failures = 0;
console.log('\nBehaviour tests (' + SOURCES.length + ' project files loaded per test)\n');
for (const t of tests) {
  try {
    t.fn();
    console.log('  ok    ' + t.name);
  } catch (e) {
    failures++;
    console.log('  FAIL  ' + t.name);
    console.log(
      String((e && e.stack) || e).split('\n').slice(0, 14).map((l) => '          ' + l).join('\n')
    );
  }
}
console.log('');
if (failures) {
  console.log(failures + ' of ' + tests.length + ' test(s) failed - do NOT push.\n');
  process.exit(1);
}
console.log('All ' + tests.length + ' tests passed.\n');
