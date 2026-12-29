#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/fixtures.cjs  -  A made-up household for the tests
 * =============================================================================
 *
 * Every name, id and amount here is invented. Nothing was copied from the real
 * spreadsheet, and nothing here may ever be: this folder is on GitHub.
 *
 * THE HOUSEHOLD  (fixed day: Saturday 28 Nov 2026, see harness.NOW)
 *
 *   ACT-alpha-chk   Alpha Checking   Checking     Jude     data from today
 *   ACT-alpha-sav   Alpha Savings    Savings      Jude     data from today
 *   ACT-beta-card   Beta Card        Credit card  Lorena   data from yesterday
 *   ACT-gamma-card  Gamma Card       Credit card  Jude     data from 16 Aug  (not updated)
 *   manual-0001     Rent             Other        House    typed by hand
 *
 *   Bank names end in four digits ("CHECKING (1111)"), as real ones do. Those
 *   digits are what the account checks use to guess that two rows are one
 *   account under two ids.
 *
 * The bridge ("bridge.test") returns the same accounts, with fresh data for the
 * first three, and whatever a test adds or changes.
 * =============================================================================
 */

'use strict';

const { NOW } = require('./harness.cjs');

/** One account as the Accounts tab holds it, in the order of the household above. */
const HOUSEHOLD = [
  { account_id: 'ACT-alpha-chk', nickname: 'Alpha Checking', type: 'Checking', person: 'Jude', include: true,
    balance: 1200.5, institution: 'Alpha Bank', account_name: 'CHECKING (1111)', at: '2026-11-28T09:00:00Z',
    link: 'alpha.example/login', apr: 0.02, account_note: 'main account', category: 'Daily' },
  { account_id: 'ACT-alpha-sav', nickname: 'Alpha Savings', type: 'Savings', person: 'Jude', include: true,
    balance: 5000, institution: 'Alpha Bank', account_name: 'SAVINGS (2222)', at: '2026-11-28T09:00:00Z' },
  { account_id: 'ACT-beta-card', nickname: 'Beta Card', type: 'Credit card', person: 'Lorena', include: true,
    balance: -250.75, institution: 'Beta Credit Union', account_name: 'REWARDS VISA (3333)',
    at: '2026-11-27T12:00:00Z', credit_limit: 5000 },
  { account_id: 'ACT-gamma-card', nickname: 'Gamma Card', type: 'Credit card', person: 'Jude', include: true,
    balance: -870, institution: 'Gamma Bank', account_name: 'CASH BACK (4444)', at: '2026-08-16T15:00:00Z' },
  { account_id: 'manual-0001', nickname: 'Rent', type: 'Other', person: 'House', include: true,
    balance: -1500, institution: 'The Landlord', account_name: '', at: '2026-07-07T12:00:00Z' },
];

/**
 * Writes the Accounts tab in the CURRENT layout.
 * @param {!Object} env
 * @param {!Array<!Object>=} accounts Specs like HOUSEHOLD's (`at` = ISO date of the data).
 * @return {!Object} The fake sheet.
 */
function seedAccountsTab(env, accounts) {
  const D = env.fake.D;
  const cols = Array.from(env.CONFIG.ACCOUNTS_COLUMNS);
  const rows = (accounts || HOUSEHOLD).map((a) => {
    const row = new Array(cols.length).fill('');
    cols.forEach((c) => {
      if (a[c.key] !== undefined) row[c.index] = a[c.key];
    });
    const lu = cols.find((c) => c.key === 'last_updated').index;
    row[lu] = a.at ? D(a.at) : '';
    return row;
  });
  const sheet = env.fake.addSheet('Accounts', [cols.map((c) => c.key)].concat(rows));
  sheet.filter = { row: 1, col: 1, numRows: 1 + rows.length + 50, numCols: cols.length };
  sheet.frozenRows = 1;
  return sheet;
}

/** An empty Balance tab and a Transaction tab holding `transactionRows`. */
function seedDataTabs(env, balanceRows, transactionRows) {
  env.fake.addSheet('Balance', [Array.from(env.CONFIG.BALANCE_COLUMNS)].concat(balanceRows || []));
  env.fake.addSheet('Transaction', [Array.from(env.CONFIG.TRANSACTION_COLUMNS)].concat(transactionRows || []));
}

/** A Transaction row, in CONFIG.TRANSACTION_COLUMNS order. */
function txRow(env, iso, nickname, amount, description, accountId, transactionId, pending) {
  return [iso ? env.fake.D(iso) : '', nickname, amount, description, '', '', !!pending, accountId, transactionId];
}

/** A Balance row. */
function balRow(env, iso, accountId, name, balance) {
  return [env.fake.D(iso), accountId, name, balance];
}

/**
 * The Dashboard tab in the current layout with a Budget and nothing else; the
 * project's own buildDashboard_() fills it.
 * @param {!Object} env
 * @param {number=} budget
 */
function seedEmptyDashboard(env, budget) {
  const C = env.CONFIG.DASHBOARD;
  const headers = Array.from(C.COLUMNS).map((c) => c.header);
  const col = (key) => C.COLUMNS.findIndex((c) => c.key === key) + 1;
  const sheet = env.fake.addSheet('Dashboard', [[], [], [], [], [], headers], { maxCols: headers.length });
  sheet._set(C.SUMMARY.budget.row, col('balance'), 'Budget');
  sheet._set(C.SUMMARY.budget.row, col('planned'), budget === undefined ? 4000 : budget);
  sheet.hiddenCols = { [col('account_id')]: true };
  return sheet;
}

/** A raw SimpleFIN transaction. */
function rawTx(env, id, iso, amount, description, extra) {
  return Object.assign({ id, posted: iso ? env.fake.epoch(iso) : 0, amount: String(amount), description }, extra || {});
}

/**
 * A raw SimpleFIN account.
 * @param {!Object} env
 * @param {string} id
 * @param {string} name
 * @param {string} org
 * @param {number} balance
 * @param {?string} iso Date of the balance; null = the bridge sends no date.
 * @param {!Array<!Object>=} transactions
 */
function rawAccount(env, id, name, org, balance, iso, transactions) {
  const a = { id, name, org: { name: org }, balance: String(balance), transactions: transactions || [] };
  if (iso) a['balance-date'] = env.fake.epoch(iso);
  return a;
}

/** What the bridge says about the household: first three fresh, the fourth old. */
function householdBody(env, change) {
  const body = {
    errors: [],
    accounts: [
      rawAccount(env, 'ACT-alpha-chk', 'CHECKING (1111)', 'Alpha Bank', 1250.5, '2026-11-28T10:00:00Z', [
        rawTx(env, 'TRN-1', '2026-11-20T18:00:00Z', -5, 'Coffee'),
        rawTx(env, 'TRN-2', '2026-11-26T18:00:00Z', -42.1, 'Groceries'),
      ]),
      rawAccount(env, 'ACT-alpha-sav', 'SAVINGS (2222)', 'Alpha Bank', 5000, '2026-11-28T10:00:00Z'),
      rawAccount(env, 'ACT-beta-card', 'REWARDS VISA (3333)', 'Beta Credit Union', -260.75, '2026-11-28T10:00:00Z', [
        rawTx(env, 'TRN-3', '2026-11-27T12:00:00Z', -10, 'Streaming'),
      ]),
      rawAccount(env, 'ACT-gamma-card', 'CASH BACK (4444)', 'Gamma Bank', -870, '2026-08-16T15:00:00Z'),
    ],
  };
  if (change) change(body);
  return body;
}

/** Registers bridges in Script Properties; `handler(host)` answers each fetch. */
function seedBridges(env, hosts, handler) {
  const props = env.fake.state.props;
  props.SIMPLEFIN_BRIDGES = JSON.stringify(
    hosts.map((host, i) => ({ id: 'b' + (i + 1), host, added: '', accounts: '', lastOk: '' }))
  );
  hosts.forEach((host, i) => {
    props['SIMPLEFIN_URL_b' + (i + 1)] = 'https://testuser:testpass@' + host + '/simplefin';
  });
  env.fake.setFetch((url) => handler(url.split('/')[2], url));
}

/**
 * The whole household: Accounts, Balance (one old reading each), Transaction
 * (one old row), the Dashboard built by the project, and one working bridge.
 * @param {!Object} env
 * @param {{accounts: (!Array<!Object>|undefined), body: (function(!Object)|undefined),
 *          noDashboard: (boolean|undefined), extraBalance: (!Array<!Array>|undefined),
 *          extraTransactions: (!Array<!Array>|undefined)}=} opts `body` changes what the
 *     bridge says; the extra rows are added to the Balance and Transaction tabs.
 * @return {{accounts: !Object, dashboard: ?Object}}
 */
function seedHousehold(env, opts) {
  opts = opts || {};
  env.fake.setNow(NOW);
  const accounts = seedAccountsTab(env, opts.accounts);
  seedDataTabs(
    env,
    [
      balRow(env, '2026-11-01T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 1000),
      balRow(env, '2026-11-01T14:00:00Z', 'ACT-gamma-card', 'CASH BACK (4444)', -870),
    ].concat(opts.extraBalance || []),
    [txRow(env, '2026-11-01T17:00:00Z', 'Alpha Checking', -9, 'Old purchase', 'ACT-alpha-chk', 'TRN-old')]
      .concat(opts.extraTransactions || [])
  );
  let dashboard = null;
  if (!opts.noDashboard) {
    dashboard = seedEmptyDashboard(env);
    env.ctx.buildDashboard_();
  }
  seedBridges(env, ['bridge.test'], () => ({ code: 200, body: householdBody(env, opts.body) }));
  return { accounts, dashboard };
}

/** Accounts rows keyed by account_id, every column by its key. */
function accountsById(env) {
  const sheet = env.fake.sheet('Accounts');
  const out = {};
  if (!sheet) return out;
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const rec = {};
    env.CONFIG.ACCOUNTS_COLUMNS.forEach((c) => (rec[c.key] = sheet._get(r, c.index + 1)));
    rec._row = r;
    if (String(rec.account_id).trim()) out[rec.account_id] = rec;
  }
  return out;
}

/** Dashboard rows keyed by account_id, every column by its key. */
function dashboardById(env) {
  const sheet = env.fake.sheet('Dashboard');
  const C = env.CONFIG.DASHBOARD;
  const out = {};
  if (!sheet) return out;
  for (let r = C.DATA_START_ROW; r <= sheet.getLastRow(); r++) {
    const rec = {};
    C.COLUMNS.forEach((c, i) => (rec[c.key] = sheet._get(r, i + 1)));
    rec._row = r;
    if (String(rec.account_id).trim()) out[rec.account_id] = rec;
  }
  return out;
}

/** Transaction rows keyed by transaction_id. */
function transactionsById(env) {
  const sheet = env.fake.sheet('Transaction');
  const out = {};
  if (!sheet) return out;
  const keys = Array.from(env.CONFIG.TRANSACTION_COLUMNS);
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const rec = {};
    keys.forEach((k, i) => (rec[k] = sheet._get(r, i + 1)));
    if (String(rec.transaction_id).trim()) out[rec.transaction_id] = rec;
  }
  return out;
}

/** Balance rows as 'yyyy-mm-dd|account_id|balance' texts, sorted. */
function balanceLines(env) {
  const sheet = env.fake.sheet('Balance');
  const out = [];
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const d = sheet._get(r, 1);
    out.push((d && d.toISOString ? d.toISOString().slice(0, 10) : String(d)) + '|' + sheet._get(r, 2) + '|' + sheet._get(r, 4));
  }
  return out.sort();
}

/** The rows of the Retired ids tab as plain objects keyed by header. */
function retiredRows(env) {
  const sheet = env.fake.sheet('Retired ids');
  const out = [];
  if (!sheet) return out;
  const keys = Array.from(env.CONFIG.RETIRED_IDS_COLUMNS);
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const rec = {};
    keys.forEach((k, i) => (rec[k] = sheet._get(r, i + 1)));
    if (String(rec.old_id).trim()) out.push(rec);
  }
  return out;
}

/** The rows of the Update log tab as plain objects. */
function updateLogRows(env) {
  const sheet = env.fake.sheet('Update log');
  const out = [];
  if (!sheet) return out;
  const keys = Array.from(env.CONFIG.UPDATE_LOG_COLUMNS);
  for (let r = 2; r <= sheet.getLastRow(); r++) {
    const rec = {};
    keys.forEach((k, i) => (rec[k] = sheet._get(r, i + 1)));
    out.push(rec);
  }
  return out;
}

/** The archive code talks to other spreadsheets; it is stubbed out. */
function stubArchives(env) {
  env.ctx.archiveOldBalanceSnapshots_ = () => ({ archived: 0, duplicates: 0, undated: 0, years: [] });
  env.ctx.archiveOldTransactions_ = () => ({ archived: 0, duplicates: 0, undated: 0, years: [] });
}

module.exports = {
  HOUSEHOLD, seedAccountsTab, seedDataTabs, seedEmptyDashboard, seedBridges, seedHousehold,
  txRow, balRow, rawTx, rawAccount, householdBody, accountsById, dashboardById, transactionsById,
  balanceLines, retiredRows, updateLogRows, stubArchives,
};
