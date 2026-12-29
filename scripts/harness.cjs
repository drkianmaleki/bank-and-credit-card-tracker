#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/harness.cjs  -  The machinery every test file shares
 * =============================================================================
 *
 * WHAT A TEST IS HERE
 *   The real project files (*.js in the folder above) are loaded into a
 *   sandbox together with small in-memory stand-ins for the Apps Script
 *   services (fake-apps-script.cjs): a spreadsheet, Script Properties, the
 *   bridge HTTP calls, the mail service. Each test gets a sandbox of its own,
 *   a clock it controls, and nothing is shared between tests.
 *
 *   Nothing here can reach your real spreadsheet, SimpleFIN or your mail: there
 *   is no network code, no credential and no Google library in this folder.
 *   Every account id, name and amount in the tests is made up.
 *
 * HOW TO ADD ONE
 *   In scripts/tests/<area>.test.cjs:
 *
 *     const { suite, makeEnv, same } = require('../harness.cjs');
 *     const test = suite('transactions');
 *     test('a new transaction is added once, however often you update', () => {
 *       const env = makeEnv();
 *       ...
 *     });
 *
 *   A test passes when it does not throw. Test names must be unique and say
 *   what must stay true, in plain words: they are what the failure report shows.
 *
 * WHAT IS HERE
 *   makeEnv()                  a fresh sandbox
 *   suite(area) / test         register a test under an area (a file)
 *   runRegistered(opts)        run them; used by run-all.cjs and coverage.cjs
 *   same / throwsMatching      comparisons with a readable difference
 *   armWrites / countWrites    make the Nth change to the spreadsheet fail
 *   structuralProblems         what a half-written spreadsheet looks like
 *   tabState                   every cell of some tabs as one comparable text
 *   annotate                   a GitHub Actions annotation (a no-op elsewhere)
 *
 * Not pushed to Apps Script (scripts/ is in .claspignore).
 * =============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
/** The time zone the script runs in: appsscript.json is the one place it is set. */
const SCRIPT_TZ = JSON.parse(fs.readFileSync(path.join(ROOT, 'appsscript.json'), 'utf8')).timeZone;
const FAKE = fs.readFileSync(path.join(__dirname, 'fake-apps-script.cjs'), 'utf8');
const SOURCES = fs
  .readdirSync(ROOT)
  .filter((f) => f.endsWith('.js'))
  .sort()
  .map((f) => ({ name: f, text: fs.readFileSync(path.join(ROOT, f), 'utf8') }));

/** The fake clock's default: Saturday 28 Nov 2026, 08:00 in America/Chicago. */
const NOW = '2026-11-28T14:00:00Z';

// ------------------------------------------------------------------ sandbox ---

/**
 * A fresh sandbox: the fakes plus every project file, nothing shared.
 * @return {{ctx: !Object, fake: !Object, CONFIG: !Object, run: function(string): *}}
 */
function makeEnv() {
  const ctx = vm.createContext({
    __host: { btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'), scriptTimeZone: SCRIPT_TZ },
  });
  vm.runInContext(FAKE, ctx, { filename: 'scripts/fake-apps-script.cjs' });
  for (const s of SOURCES) vm.runInContext(s.text, ctx, { filename: s.name });
  const env = { ctx, fake: ctx.__fake, CONFIG: vm.runInContext('CONFIG', ctx) };
  /** Evaluates code inside the sandbox (top-level const/let are reachable this way). */
  env.run = (code) => vm.runInContext(code, ctx);
  env.fake.setNow(NOW);
  return env;
}

// -------------------------------------------------------------- comparisons ---

const sortKeys = (v) =>
  v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
    ? Object.keys(v).sort().reduce((o, k) => ((o[k] = sortKeys(v[k])), o), {})
    : Array.isArray(v)
      ? v.map(sortKeys)
      : v;

/** A Date from ANY sandbox (instanceof Date is false across sandboxes). */
const isDate = (d) => Object.prototype.toString.call(d) === '[object Date]';

/** Pretty text of a value: keys sorted, one line per item, so a diff is readable. */
const pretty = (v) => JSON.stringify(sortKeys(JSON.parse(JSON.stringify(v === undefined ? null : v))), null, 1);

/** Where two texts first differ, with a little around it. */
function diffText(expected, actual) {
  const e = expected.split('\n');
  const a = actual.split('\n');
  let i = 0;
  while (i < e.length && i < a.length && e[i] === a[i]) i++;
  const from = Math.max(0, i - 2);
  const show = (arr) =>
    arr
      .slice(from, i + 4)
      .map((l, k) => '      ' + (from + k + 1) + ': ' + l)
      .join('\n');
  return '    first difference at line ' + (i + 1) + '\n    expected:\n' + show(e) + '\n    actual:\n' + show(a);
}

/**
 * Value equality that ignores which sandbox an array or object came from and
 * the order of an object's keys (array order still matters).
 */
function same(actual, expected, message) {
  const a = pretty(actual);
  const e = pretty(expected);
  if (a !== e) {
    throw new assert.AssertionError({
      message: (message || 'values differ') + '\n' + diffText(e, a),
      actual: a,
      expected: e,
    });
  }
}

/** The error must be thrown and its message must match. Returns the error. */
function throwsMatching(fn, pattern, message) {
  let thrown = null;
  try {
    fn();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, (message || 'expected an error') + ' (nothing was thrown)');
  assert.ok(pattern.test(String(thrown.message)), 'unexpected error: ' + thrown.message);
  return thrown;
}

// ----------------------------------------------------- failure injection -----

/**
 * Makes the Nth CHANGE to the spreadsheet fail, to see what a half-finished
 * update leaves behind. A change is any call that writes: setValue(s), a
 * formula, a cleared range, a new filter, an inserted column or tab, a deleted
 * row, an appended row, a renamed tab, a Script Property. The failing call
 * throws BEFORE it changes anything, which is how Google's own failures
 * (quota, timeout, a deleted tab) look to the script.
 *
 * @param {!Object} env From makeEnv().
 * @param {number} failAt 1-based number of the change to fail; 0 = count only.
 * @return {{count: function(): number, log: !Array<string>, disarm: function()}}
 */
function armWrites(env, failAt) {
  const st = { count: 0, armed: true, log: [] };
  const hit = (what) => {
    if (!st.armed) return;
    st.count++;
    st.log.push(what);
    if (failAt && st.count === failAt) {
      const e = new Error('INJECTED FAILURE at change #' + st.count + ' (' + what + ')');
      e.injected = true;
      throw e;
    }
  };
  const wrap = (obj, names, label) => {
    names.forEach((name) => {
      const original = obj[name];
      if (typeof original !== 'function') throw new Error('armWrites: no ' + label + '.' + name);
      obj[name] = function () {
        hit(label + '.' + name);
        return original.apply(this, arguments);
      };
    });
  };

  // The classes are not exported by the fake: reach them through instances.
  const probe = env.fake.addSheet('__probe__', [['x']]);
  const sheetProto = Object.getPrototypeOf(probe);
  const rangeProto = Object.getPrototypeOf(probe.getRange(1, 1, 1, 1));
  delete env.fake.state.sheets.__probe__;
  wrap(rangeProto, ['setValues', 'setValue', 'setRichTextValue', 'createFilter'], 'range');
  wrap(sheetProto, ['insertColumnBefore', 'deleteRow', 'appendRow', 'setName'], 'sheet');

  const book = env.ctx.SpreadsheetApp.getActiveSpreadsheet();
  wrap(book, ['insertSheet', 'deleteSheet'], 'spreadsheet');

  const service = env.ctx.PropertiesService;
  const getProps = service.getScriptProperties;
  service.getScriptProperties = function () {
    const p = getProps.call(service);
    wrap(p, ['setProperty', 'deleteProperty'], 'properties');
    return p;
  };

  return { count: () => st.count, log: st.log, disarm: () => (st.armed = false) };
}

/**
 * How many changes `fn` makes to the spreadsheet when nothing fails.
 * @param {!Object} env
 * @param {function()} fn
 * @return {number}
 */
function countWrites(env, fn) {
  const arm = armWrites(env, 0);
  fn();
  arm.disarm();
  return arm.count();
}

// ------------------------------------------------------------- state checks ---

/**
 * Every cell of the named tabs (empty tails trimmed, dates as ISO text) as ONE
 * comparable text. A tab that does not exist is shown as null.
 * @param {!Object} env
 * @param {!Array<string>} tabs
 * @return {string}
 */
function tabState(env, tabs) {
  const out = {};
  tabs.forEach((name) => {
    const sheet = env.fake.sheet(name);
    if (!sheet) {
      out[name] = null;
      return;
    }
    const rows = sheet.cells.map((r) => {
      const row = r.slice();
      while (row.length && row[row.length - 1] === '') row.pop();
      return row;
    });
    while (rows.length && !rows[rows.length - 1].length) rows.pop();
    out[name] = rows;
  });
  return JSON.stringify(out);
}

/** Rows of a tab below its header row, as arrays, empty rows left out. */
function dataRows(env, tab, headerRow) {
  const sheet = env.fake.sheet(tab);
  if (!sheet) return [];
  const rows = [];
  for (let r = (headerRow || 1) + 1; r <= sheet.getLastRow(); r++) {
    const row = [];
    for (let c = 1; c <= sheet.getLastColumn(); c++) row.push(sheet._get(r, c));
    if (row.some((v) => v !== '')) rows.push(row);
  }
  return rows;
}

/**
 * What a half-written spreadsheet looks like. Returns [] when every tab that
 * exists is structurally sound:
 *   - headers intact where the project writes them
 *   - no account_id twice on the Accounts tab, the Dashboard or Retired ids
 *   - no transaction_id twice on the Transaction tab
 *   - no day twice for one account on the Balance tab
 *   - no row on Balance or Transaction cut short (a row with an id has every
 *     column it needs)
 * @param {!Object} env
 * @return {!Array<string>}
 */
function structuralProblems(env) {
  const C = env.CONFIG;
  const problems = [];
  const sheetOf = (name) => env.fake.sheet(name) || null;
  const cell = (sheet, r, c) => sheet._get(r, c);

  // Accounts
  const acc = sheetOf(C.TABS.ACCOUNTS);
  if (acc) {
    C.ACCOUNTS_COLUMNS.forEach((col) => {
      if (cell(acc, 1, col.index + 1) !== col.key) problems.push('Accounts header ' + col.key + ' damaged');
    });
    const seen = {};
    const idCol = C.ACCOUNTS_COLUMNS.find((c) => c.key === 'account_id').index + 1;
    for (let r = 2; r <= acc.getLastRow(); r++) {
      const id = String(cell(acc, r, idCol)).trim();
      if (!id) continue;
      if (seen[id]) problems.push('Accounts lists ' + id + ' twice');
      seen[id] = true;
    }
  }

  // Balance
  const bal = sheetOf(C.TABS.BALANCE);
  if (bal) {
    C.BALANCE_COLUMNS.forEach((k, i) => {
      if (cell(bal, 1, i + 1) !== k) problems.push('Balance header ' + k + ' damaged');
    });
    const seen = {};
    for (let r = 2; r <= bal.getLastRow(); r++) {
      const d = cell(bal, r, 1);
      const id = String(cell(bal, r, 2)).trim();
      if (!d && !id) continue;
      if (!id || !isDate(d)) problems.push('Balance row ' + r + ' is cut short');
      const day = isDate(d) ? d.toISOString().slice(0, 10) : String(d);
      const key = day + '|' + id;
      if (seen[key]) problems.push('Balance has ' + id + ' twice on ' + day);
      seen[key] = true;
    }
  }

  // Transaction
  const tx = sheetOf(C.TABS.TRANSACTION);
  if (tx) {
    C.TRANSACTION_COLUMNS.forEach((k, i) => {
      if (cell(tx, 1, i + 1) !== k) problems.push('Transaction header ' + k + ' damaged');
    });
    const idCol = C.TRANSACTION_COLUMNS.indexOf('transaction_id') + 1;
    const accCol = C.TRANSACTION_COLUMNS.indexOf('account_id') + 1;
    const seen = {};
    for (let r = 2; r <= tx.getLastRow(); r++) {
      const id = String(cell(tx, r, idCol)).trim();
      const owner = String(cell(tx, r, accCol)).trim();
      if (!id && !owner) continue;
      if (!id || !owner) problems.push('Transaction row ' + r + ' is cut short');
      if (id && seen[id]) problems.push('Transaction ' + id + ' twice');
      seen[id] = true;
    }
  }

  // Dashboard
  const dash = sheetOf(C.TABS.DASHBOARD);
  if (dash) {
    const idCol = C.DASHBOARD.COLUMNS.findIndex((c) => c.key === 'account_id') + 1;
    const seen = {};
    for (let r = C.DASHBOARD.DATA_START_ROW; r <= dash.getLastRow(); r++) {
      const id = String(cell(dash, r, idCol)).trim();
      if (!id) continue;
      if (seen[id]) problems.push('Dashboard lists ' + id + ' twice');
      seen[id] = true;
    }
  }

  // Retired ids
  const ret = sheetOf(C.TABS.RETIRED_IDS);
  if (ret && ret.getLastRow() >= 1) {
    C.RETIRED_IDS_COLUMNS.forEach((k, i) => {
      if (cell(ret, 1, i + 1) !== k) problems.push('Retired ids header ' + k + ' damaged');
    });
    const seen = {};
    for (let r = 2; r <= ret.getLastRow(); r++) {
      const id = String(cell(ret, r, 1)).trim();
      if (!id) continue;
      if (seen[id]) problems.push('Retired ids lists ' + id + ' twice');
      seen[id] = true;
    }
  }
  return problems;
}

// ----------------------------------------------------------------- registry ---

const registry = [];

/**
 * Registers tests under an area (the name of the test file).
 * @param {string} area
 * @return {function(string, function())} The `test` function for that file.
 */
function suite(area) {
  return function test(name, fn) {
    if (registry.some((t) => t.name === name)) throw new Error('Two tests are called "' + name + '"');
    registry.push({ area, name, fn });
  };
}

/** Escapes a value for a GitHub Actions workflow command. */
const escapeCommand = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/**
 * A GitHub Actions annotation: the failure shows up beside the check, with a
 * title, not only deep in a log. Outside Actions it prints nothing.
 * @param {string} level 'error' | 'warning' | 'notice'
 * @param {string} title
 * @param {string} message
 * @param {string=} file Path inside the repository.
 */
function annotate(level, title, message, file) {
  if (process.env.GITHUB_ACTIONS !== 'true') return;
  const where = file ? 'file=' + escapeCommand(file) + ',' : '';
  console.log('::' + level + ' ' + where + 'title=' + escapeCommand(title) + '::' + escapeCommand(message));
}

/** @return {!Array<string>} Every registered test name, in order. */
function registeredNames() {
  return registry.map((t) => t.name);
}

/**
 * Runs the registered tests.
 * @param {{quiet: (boolean|undefined), filter: (string|undefined)}=} opts
 *     `filter`: only tests whose name or area contains this text (also read
 *     from the TEST_FILTER environment variable).
 * @return {{total: number, passed: number, failed: number,
 *           failures: !Array<{area: string, name: string, message: string}>,
 *           byArea: !Object<string, {passed: number, failed: number}>}}
 */
function runRegistered(opts) {
  opts = opts || {};
  const filter = opts.filter || process.env.TEST_FILTER || '';
  const result = { total: 0, passed: 0, failed: 0, failures: [], byArea: {} };
  let shownArea = null;
  for (const t of registry) {
    if (filter && t.name.indexOf(filter) < 0 && t.area.indexOf(filter) < 0) continue;
    if (!opts.quiet && t.area !== shownArea) {
      console.log('\n' + t.area);
      shownArea = t.area;
    }
    const slot = result.byArea[t.area] || (result.byArea[t.area] = { passed: 0, failed: 0 });
    result.total++;
    try {
      t.fn();
      result.passed++;
      slot.passed++;
      if (!opts.quiet) console.log('  ok    ' + t.name);
    } catch (e) {
      result.failed++;
      slot.failed++;
      const message = String((e && e.stack) || e);
      result.failures.push({ area: t.area, name: t.name, message });
      if (!opts.quiet) {
        console.log('  FAIL  ' + t.name);
        console.log(message.split('\n').slice(0, 16).map((l) => '          ' + l).join('\n'));
      }
      annotate(
        'error',
        'Test failed: ' + t.name,
        'Area: ' + t.area + '. ' + String((e && e.message) || e).split('\n')[0],
        'scripts/tests/' + t.area + '.test.cjs'
      );
      // TEST_BAIL=1 stops at the first failure (used by scripts/mutation.cjs, which only needs to know "did anything fail").
      if (process.env.TEST_BAIL) break;
    }
  }
  return result;
}

module.exports = {
  ROOT, NOW, SOURCES, makeEnv, suite, registeredNames, runRegistered, annotate,
  same, throwsMatching, pretty, isDate, armWrites, countWrites, tabState, dataRows, structuralProblems,
};
