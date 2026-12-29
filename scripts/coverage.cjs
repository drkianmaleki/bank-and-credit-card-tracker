#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/coverage.cjs  -  How much of the project do the tests actually run?
 * =============================================================================
 *
 * A passing test suite says "nothing I look at is broken". It says nothing
 * about the code no test looks at. This runs every test and reports, per
 * project file, which lines and functions were executed at least once.
 *
 * WHY IT IS HOME-MADE
 *   The project has no dependencies (nothing to install, nothing to keep
 *   patched). Node itself can report coverage - through the inspector module -
 *   so this is a small reader of what V8 already knows. It sees the project
 *   files even though the tests load them with vm.runInContext, which is the
 *   reason the usual tools cannot.
 *
 * USAGE
 *   node scripts/coverage.cjs               report only
 *   node scripts/coverage.cjs --uncovered   also list the lines never run
 *   node scripts/coverage.cjs --check       fail if coverage fell below the
 *                                           floor in scripts/coverage-floor.json
 *   node scripts/coverage.cjs --write-floor raise the floor to today's numbers
 *                                           (it never lowers it; to lower it on
 *                                           purpose, edit the file by hand and
 *                                           say why in the commit message)
 *   FINANCE_ROOT=<folder>                   measure another copy of the project
 *
 * HOW LINES ARE COUNTED
 *   A line counts when it holds code: not blank, not a comment, not only
 *   closing brackets. It is covered when V8 says the code at its first
 *   character ran. That is a fair measure of "was this ever executed", and
 *   deliberately not a claim that every branch was checked.
 *
 * The floor is a ratchet: it exists so coverage can only go up. A new feature
 * with no tests lowers the percentage and --check fails.
 * =============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const inspector = require('inspector');

const ROOT = process.env.FINANCE_ROOT
  ? path.resolve(process.env.FINANCE_ROOT)
  : path.resolve(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const FLOOR_FILE = path.join(SCRIPTS, 'coverage-floor.json');
const args = process.argv.slice(2);
const CHECK = args.indexOf('--check') >= 0;
const WRITE_FLOOR = args.indexOf('--write-floor') >= 0;
const SHOW_UNCOVERED = args.indexOf('--uncovered') >= 0;

const projectFiles = fs
  .readdirSync(ROOT)
  .filter((f) => f.endsWith('.js'))
  .sort();
const sourceText = {};
projectFiles.forEach((f) => (sourceText[f] = fs.readFileSync(path.join(ROOT, f), 'utf8')));

// ------------------------------------------------------------ V8 coverage ---

const session = new inspector.Session();
session.connect();
function post(method, params) {
  let out;
  let failure = null;
  session.post(method, params || {}, (err, res) => {
    failure = err;
    out = res;
  });
  if (failure) throw failure;
  return out;
}
post('Profiler.enable');
post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

/**
 * What each project file has shown so far.
 * lines[file][i]     true once line i (0-based) ran
 * called[file][key]  true once that function was called
 */
const seen = {};
projectFiles.forEach((f) => (seen[f] = { lines: [], called: {} }));

/** The project file a V8 script url refers to, or ''. */
function projectFileOf(url) {
  const clean = String(url || '').replace(/\\/g, '/');
  for (let i = 0; i < projectFiles.length; i++) {
    const f = projectFiles[i];
    if (clean === f || clean.endsWith('/' + f)) return f;
  }
  return '';
}

/**
 * Which lines hold code, per file: not blank, not a comment, not only closing
 * brackets or punctuation.
 */
const codeLines = {};
projectFiles.forEach((f) => {
  const lines = sourceText[f].split('\n');
  let inBlock = false;
  codeLines[f] = lines.map((line) => {
    const t = line.trim();
    if (inBlock) {
      if (t.indexOf('*/') >= 0) inBlock = false;
      return false;
    }
    if (!t) return false;
    if (t.indexOf('//') === 0) return false;
    if (t.indexOf('/*') === 0) {
      if (t.indexOf('*/') < 0) inBlock = true;
      return false;
    }
    if (/^[)}\],;\s]*$/.test(t)) return false;
    return true;
  });
});

/** Folds what V8 knows right now into `seen`, then resets V8's counters. */
function snapshot() {
  const res = post('Profiler.takePreciseCoverage');
  (res.result || []).forEach((entry) => {
    const file = projectFileOf(entry.url);
    if (!file) return;
    const text = sourceText[file];
    const counts = new Int32Array(text.length + 1).fill(-1);
    const ranges = [];
    entry.functions.forEach((fn) => {
      fn.ranges.forEach((r) => ranges.push(r));
      const key = fn.functionName + '@' + fn.ranges[0].startOffset;
      if (fn.ranges[0].count > 0) seen[file].called[key] = true;
      else if (!(key in seen[file].called)) seen[file].called[key] = false;
    });
    // Outer ranges first, so a nested range (a block that did not run) wins.
    ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    ranges.forEach((r) => counts.fill(r.count, r.startOffset, r.endOffset));

    let offset = 0;
    text.split('\n').forEach((line, i) => {
      const first = offset + (line.length - line.replace(/^\s+/, '').length);
      if (counts[first] > 0) seen[file].lines[i] = true;
      offset += line.length + 1;
    });
  });
}

// The tests build a new sandbox per test and drop the old one; V8 forgets the
// coverage of code that was garbage-collected. Taking a snapshot just before
// each new sandbox is made keeps everything.
const realCreateContext = vm.createContext;
vm.createContext = function () {
  snapshot();
  return realCreateContext.apply(vm, arguments);
};

// ------------------------------------------------------------- run tests ---

const out = console.log;
console.log = function () {}; // the tests' own output is not wanted here
let testsFailed = false;
const realExit = process.exit;
process.exit = function (code) {
  if (code) testsFailed = true;
  throw new Error('__coverage_exit__');
};
try {
  try {
    require(path.join(SCRIPTS, 'test.cjs'));
  } catch (e) {
    if (String(e && e.message) !== '__coverage_exit__') throw e;
  }
  const testsDir = path.join(SCRIPTS, 'tests');
  if (fs.existsSync(testsDir)) {
    fs.readdirSync(testsDir)
      .filter((f) => f.endsWith('.test.cjs'))
      .sort()
      .forEach((f) => require(path.join(testsDir, f)));
    const harnessPath = path.join(SCRIPTS, 'harness.cjs');
    if (fs.existsSync(harnessPath)) {
      try {
        const summary = require(harnessPath).runRegistered({ quiet: true });
        if (summary.failed) testsFailed = true;
      } catch (e) {
        if (String(e && e.message) !== '__coverage_exit__') throw e;
      }
    }
  }
} finally {
  console.log = out;
  process.exit = realExit;
}
snapshot();
post('Profiler.stopPreciseCoverage');

if (testsFailed) {
  console.log('Tests failed - coverage is not reported for a failing suite.');
  process.exit(1);
}

// -------------------------------------------------------------- report ---

const rows = [];
const total = { codeLines: 0, coveredLines: 0, functions: 0, calledFunctions: 0 };
projectFiles.forEach((f) => {
  let n = 0;
  let covered = 0;
  const missing = [];
  codeLines[f].forEach((isCode, i) => {
    if (!isCode) return;
    n++;
    if (seen[f].lines[i]) covered++;
    else missing.push(i + 1);
  });
  const keys = Object.keys(seen[f].called);
  const called = keys.filter((k) => seen[f].called[k]).length;
  const never = keys
    .filter((k) => !seen[f].called[k])
    .map((k) => k.split('@')[0] || '(anonymous)')
    .filter((name, i, all) => all.indexOf(name) === i);
  total.codeLines += n;
  total.coveredLines += covered;
  total.functions += keys.length;
  total.calledFunctions += called;
  rows.push({
    file: f,
    codeLines: n,
    coveredLines: covered,
    pct: n ? (100 * covered) / n : 100,
    functions: keys.length,
    called: called,
    never: never,
    missing: missing,
  });
});
const totalPct = total.codeLines ? (100 * total.coveredLines) / total.codeLines : 100;
const functionPct = total.functions ? (100 * total.calledFunctions) / total.functions : 100;

const pad = (s, n) => (String(s) + ' '.repeat(n)).slice(0, n);
const lpad = (s, n) => (' '.repeat(n) + String(s)).slice(-n);
console.log('\nCoverage (lines of code that ran at least once)\n');
console.log(pad('file', 24) + lpad('lines', 12) + lpad('%', 8) + lpad('functions', 14));
rows.forEach((r) => {
  console.log(
    pad(r.file, 24) + lpad(r.coveredLines + '/' + r.codeLines, 12) + lpad(r.pct.toFixed(1), 8) +
      lpad(r.called + '/' + r.functions, 14)
  );
});
console.log(
  pad('TOTAL', 24) + lpad(total.coveredLines + '/' + total.codeLines, 12) + lpad(totalPct.toFixed(1), 8) +
    lpad(total.calledFunctions + '/' + total.functions, 14)
);

const neverCalled = rows.filter((r) => r.never.length);
if (neverCalled.length) {
  console.log('\nFunctions no test ever calls:');
  neverCalled.forEach((r) => console.log('  ' + r.file + ': ' + r.never.join(', ')));
}
if (SHOW_UNCOVERED) {
  console.log('\nLines never run:');
  rows.forEach((r) => {
    if (!r.missing.length) return;
    const spans = [];
    r.missing.forEach((n) => {
      const last = spans[spans.length - 1];
      if (last && last[1] === n - 1) last[1] = n;
      else spans.push([n, n]);
    });
    console.log('  ' + r.file + ': ' + spans.map((s) => (s[0] === s[1] ? s[0] : s[0] + '-' + s[1])).join(', '));
  });
}

const now = {
  lines: Math.floor(totalPct * 10) / 10,
  functions: Math.floor(functionPct * 10) / 10,
  files: {},
};
rows.forEach((r) => (now.files[r.file] = Math.floor(r.pct * 10) / 10));

if (process.env.GITHUB_STEP_SUMMARY) {
  const md = ['### Coverage', '', '| file | lines | % | functions |', '| --- | ---: | ---: | ---: |'];
  rows.forEach((r) => md.push('| ' + r.file + ' | ' + r.coveredLines + '/' + r.codeLines + ' | ' + r.pct.toFixed(1) + ' | ' + r.called + '/' + r.functions + ' |'));
  md.push('| **total** | ' + total.coveredLines + '/' + total.codeLines + ' | **' + totalPct.toFixed(1) + '** | ' + total.calledFunctions + '/' + total.functions + ' |', '');
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n') + '\n');
}

let floor = null;
try {
  floor = JSON.parse(fs.readFileSync(FLOOR_FILE, 'utf8'));
} catch (e) {
  floor = null;
}

if (WRITE_FLOOR) {
  const next = { lines: now.lines, functions: now.functions, files: now.files };
  if (floor) {
    next.lines = Math.max(next.lines, floor.lines || 0);
    next.functions = Math.max(next.functions, floor.functions || 0);
    Object.keys(floor.files || {}).forEach((f) => {
      if (f in next.files) next.files[f] = Math.max(next.files[f], floor.files[f]);
    });
  }
  fs.writeFileSync(FLOOR_FILE, JSON.stringify(next, null, 2) + '\n');
  console.log('\nFloor written: lines ' + next.lines + '%, functions ' + next.functions + '%.');
}

if (CHECK) {
  if (!floor) {
    console.log('\nNo floor file (' + path.relative(ROOT, FLOOR_FILE) + '). Run with --write-floor first.');
    process.exit(1);
  }
  const problems = [];
  if (now.lines < floor.lines) problems.push('total lines ' + now.lines + '% is below the floor ' + floor.lines + '%');
  if (now.functions < floor.functions) problems.push('functions ' + now.functions + '% is below the floor ' + floor.functions + '%');
  Object.keys(floor.files || {}).forEach((f) => {
    if (!(f in now.files)) return;
    if (now.files[f] < floor.files[f]) problems.push(f + ' ' + now.files[f] + '% is below its floor ' + floor.files[f] + '%');
  });
  if (problems.length) {
    console.log('\nCOVERAGE FELL - code was added or changed without tests that run it:');
    problems.forEach((p) => {
      console.log('  ' + p);
      if (process.env.GITHUB_ACTIONS) console.log('::error title=Coverage fell::' + p);
    });
    console.log('Add tests for the new code (node scripts/coverage.cjs --uncovered shows which lines).\n');
    process.exit(1);
  }
  console.log('\nCoverage is at or above the floor (lines ' + floor.lines + '%, functions ' + floor.functions + '%).\n');
}
