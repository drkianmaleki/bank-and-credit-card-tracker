#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/run-all.cjs  -  EVERYTHING that must pass before code is pushed
 * =============================================================================
 *
 * This is the one command. You run it before you push; GitHub Actions runs the
 * very same command on every push and every pull request. It never touches the
 * spreadsheet, Google, the network or any credential: the project's files are
 * loaded into a stand-in for Apps Script (scripts/fake-apps-script.cjs) and
 * exercised with invented accounts and invented bridges.
 *
 *   1  Static checks     scripts/check.cjs       syntax, stray characters, names that do not
 *                                                exist, menu items, permissions, what may go to Google
 *   2  Older tests       scripts/test.cjs        the original behaviour tests, kept exactly as written
 *   3  Newer tests       scripts/run-tests.cjs   everything in scripts/tests/, golden outcomes included
 *   4  Test list         scripts/test-names.json no test removed or renamed; every test listed
 *   5  Coverage floor    scripts/coverage.cjs    the share of code the tests run may not fall
 *   6  Tests for changes scripts/need-tests.cjs  changed code came with changed tests
 *
 * Every step runs even when an earlier one failed, so one run shows everything
 * that is wrong. The exit code is 1 if anything failed.
 *
 * Usage:
 *   node scripts/run-all.cjs                    everything
 *   node scripts/run-all.cjs --quick            steps 1-4 only (a few seconds)
 *   node scripts/run-all.cjs --update-names     add NEW tests to scripts/test-names.json (never removes any)
 *   node scripts/run-all.cjs --base <ref>       what step 6 compares with (default: origin/main)
 *
 * The break-it-on-purpose check is separate because it takes minutes:
 *   node scripts/mutation.cjs
 * =============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const qc = require('./qc.cjs');

const ROOT = path.resolve(__dirname, '..');
const NAMES_FILE = path.join(__dirname, 'test-names.json');
const args = process.argv.slice(2);
const QUICK = args.indexOf('--quick') >= 0;
const UPDATE_NAMES = args.indexOf('--update-names') >= 0;
const baseArgs = args.indexOf('--base') >= 0 ? ['--base', args[args.indexOf('--base') + 1]] : [];
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true';

const escapeCommand = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
function annotate(level, title, message) {
  if (IN_ACTIONS) console.log('::' + level + ' title=' + escapeCommand(title) + '::' + escapeCommand(message));
}

/** Runs one of the project's scripts; returns its exit code and everything it printed. */
function runNode(scriptArgs, extraEnv) {
  const r = spawnSync(process.execPath, scriptArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 27,
    env: Object.assign({}, process.env, extraEnv || {}),
  });
  const out = String(r.stdout || '') + String(r.stderr || '');
  return { code: r.status === null ? 1 : r.status, out: out };
}

function banner(n, title) {
  console.log('\n' + '='.repeat(72) + '\n' + n + '. ' + title + '\n' + '='.repeat(72));
}

const lastLines = (text, n) =>
  String(text).split('\n').map((s) => s.replace(/\s+$/, '')).filter(Boolean).slice(-n);

const results = [];
function record(n, title, ok, detail, hint) {
  results.push({ n: n, title: title, ok: ok, skipped: false, detail: detail, hint: hint || '' });
}
function skip(n, title, detail) {
  results.push({ n: n, title: title, ok: true, skipped: true, detail: detail, hint: '' });
}

// ---------------------------------------------------------------- 2 and 3 ---
// (run first, because step 4 needs their names)

function runTests(n, title, scriptArgs, hint) {
  banner(n, title);
  const r = runNode(scriptArgs);
  process.stdout.write(r.out);
  const tests = qc.parseTestOutput(r.out);
  const failed = tests.filter((t) => !t.ok);
  failed.forEach((t) => annotate('error', 'Test failed: ' + t.name, (t.area ? 'Area: ' + t.area + '. ' : '') + hint));
  const passedText = /All (\d+) tests passed/.exec(r.out);
  const ok = r.code === 0 && failed.length === 0 && !!passedText;
  const detail = ok
    ? passedText[1] + ' passed'
    : failed.length
    ? failed.length + ' of ' + tests.length + ' FAILED'
    : 'did not finish (see the output above)';
  return { ok: ok, detail: detail, tests: tests };
}

const HINT_TESTS =
  'Run just this test: node scripts/run-tests.cjs "<part of its name>" - see TESTING.md, "Reading a failure".';

let legacy = { ok: true, detail: '', tests: [] };
let newer = { ok: true, detail: '', tests: [] };

// ------------------------------------------------------------------ 1 ---
if (!UPDATE_NAMES) {
  banner(1, 'Static checks (scripts/check.cjs)');
  const r = runNode(['scripts/check.cjs']);
  process.stdout.write(r.out);
  const ok = r.code === 0;
  if (!ok) annotate('error', 'Static check failed', lastLines(r.out, 6).join(' | '));
  record(1, 'Static checks', ok, ok ? 'passed' : 'FAILED', 'Read the lines above: each names the file and what is wrong.');
}

legacy = runTests(2, 'Older tests (scripts/test.cjs)', ['scripts/test.cjs'], HINT_TESTS);
if (!UPDATE_NAMES) record(2, 'Older tests', legacy.ok, legacy.detail, 'Fix the code, not the test. See TESTING.md.');

newer = runTests(3, 'Newer tests (scripts/run-tests.cjs)', ['scripts/run-tests.cjs'], HINT_TESTS);
if (!UPDATE_NAMES) record(3, 'Newer tests', newer.ok, newer.detail, 'Fix the code, not the test. See TESTING.md.');

// ------------------------------------------------------------------ 4 ---
const found = {
  legacy: legacy.tests.map((t) => t.name),
  tests: newer.tests.map((t) => t.area + ' :: ' + t.name),
};

function readStoredNames() {
  if (!fs.existsSync(NAMES_FILE)) return null;
  const parsed = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8'));
  return { legacy: parsed.legacy || [], tests: parsed.tests || [] };
}

if (UPDATE_NAMES) {
  banner(4, 'Updating the test list (scripts/test-names.json)');
  if (!legacy.ok || !newer.ok || !found.legacy.length || !found.tests.length) {
    console.log('\nThe tests do not all pass, so the list is not updated: a list taken from a failing run could hide a missing test.');
    process.exit(1);
  }
  const stored = readStoredNames() || { legacy: [], tests: [] };
  const diff = qc.compareNames(stored, found);
  if (diff.removed.length) {
    console.log('\nThese tests are on the list but did not run - the list is NOT updated:');
    diff.removed.forEach((n) => console.log('  - ' + n));
    console.log('\nIf one was removed or renamed on purpose, delete its line from scripts/test-names.json by hand\nand say why in the commit message. Then run this again.');
    process.exit(1);
  }
  fs.writeFileSync(NAMES_FILE, qc.namesFileText(found));
  console.log('\n' + diff.added.length + ' test(s) added to the list; it now holds ' + (found.legacy.length + found.tests.length) + ' tests.');
  diff.added.forEach((n) => console.log('  + ' + n));
  console.log('\nCommit scripts/test-names.json together with the tests.');
  process.exit(0);
}

banner(4, 'Test list (scripts/test-names.json)');
if (!found.legacy.length || !found.tests.length) {
  console.log('The tests did not run, so their names cannot be compared with the list.');
  record(4, 'Test list', false, 'tests did not run', 'Fix steps 2 and 3 first.');
} else {
  let stored = null;
  let problem = '';
  try {
    stored = readStoredNames();
  } catch (e) {
    problem = 'scripts/test-names.json cannot be read (' + String(e.message || e).split('\n')[0] + ')';
  }
  if (!stored && !problem) problem = 'scripts/test-names.json is missing. Create it with: node scripts/run-all.cjs --update-names';
  if (problem) {
    console.log(problem);
    annotate('error', 'Test list', problem);
    record(4, 'Test list', false, problem, '');
  } else {
    const diff = qc.compareNames(stored, found);
    diff.removed.forEach((n) => {
      console.log('MISSING  ' + n);
      annotate('error', 'A test is gone', n + ' is on the list (scripts/test-names.json) but did not run. Tests are never removed or renamed silently.');
    });
    diff.added.forEach((n) => {
      console.log('NOT LISTED  ' + n);
      annotate('error', 'A new test is not on the list', n + ' - run: node scripts/run-all.cjs --update-names, and commit scripts/test-names.json.');
    });
    const ok = !diff.removed.length && !diff.added.length;
    if (ok) console.log(found.legacy.length + found.tests.length + ' tests ran; every one is on the list and every listed test ran.');
    else {
      if (diff.removed.length) {
        console.log('\n' + diff.removed.length + ' listed test(s) did not run. Tests are preserved: put them back, or - if one is truly obsolete - delete its\nline from scripts/test-names.json by hand and say why in the commit message, so the review sees it.');
      }
      if (diff.added.length) {
        console.log('\n' + diff.added.length + ' test(s) ran that are not on the list. Add them with: node scripts/run-all.cjs --update-names');
      }
    }
    record(4, 'Test list', ok, ok ? found.legacy.length + found.tests.length + ' tests, none missing' : diff.removed.length + ' missing, ' + diff.added.length + ' not listed', '');
  }
}

// ------------------------------------------------------------------ 5 ---
if (QUICK) {
  skip(5, 'Coverage floor', 'skipped (--quick)');
} else {
  banner(5, 'Coverage floor (scripts/coverage.cjs --check)');
  const r = runNode(['scripts/coverage.cjs', '--check']);
  process.stdout.write(r.out);
  const total = /TOTAL\s+\d+\/\d+\s+([\d.]+)/.exec(r.out);
  const ok = r.code === 0;
  if (!ok) annotate('error', 'Coverage fell', lastLines(r.out, 4).join(' | '));
  const said = qc.describeCoverageStep(total ? total[1] : null, ok);
  record(5, 'Coverage floor', ok, said.detail, said.hint);
}

// ------------------------------------------------------------------ 6 ---
if (QUICK) {
  skip(6, 'Tests for changes', 'skipped (--quick)');
} else {
  banner(6, 'Tests for changes (scripts/need-tests.cjs)');
  const r = runNode(['scripts/need-tests.cjs'].concat(baseArgs));
  process.stdout.write(r.out);
  const ok = r.code === 0;
  const last = lastLines(r.out, 1)[0] || '';
  record(6, 'Tests for changes', ok, ok ? last.replace(/^Tests for changes: /, '') : 'FAILED', '');
  if (/skipped/.test(last)) results[results.length - 1].skipped = true;
}

// ------------------------------------------------------------- summary ---
console.log('\n' + '='.repeat(72) + '\nSUMMARY\n' + '='.repeat(72));
results.sort((a, b) => a.n - b.n);
results.forEach((r) => {
  console.log('  ' + (r.skipped ? 'skip' : r.ok ? 'ok  ' : 'FAIL') + '  ' + r.n + '  ' + r.title.padEnd(20) + r.detail);
});
const failedSteps = results.filter((r) => !r.ok);

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => '| ' + (r.skipped ? 'skipped' : r.ok ? 'PASS' : '**FAIL**') + ' | ' + r.n + '. ' + r.title + ' | ' + r.detail + ' |');
  const md = '## Quality checks\n\n| | Step | Result |\n|---|---|---|\n' + rows.join('\n') + '\n\n' +
    (failedSteps.length ? 'See the log of this job for what broke; each failing test is also listed as an annotation.\n' : 'Nothing was deployed and no spreadsheet was touched: these checks only run the code against invented data.\n');
  try {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  } catch (e) {
    /* the summary is a convenience */
  }
}

if (failedSteps.length) {
  console.log('\n' + failedSteps.length + ' step(s) FAILED - do NOT push.\n');
  failedSteps.forEach((r) => {
    console.log('  ' + r.n + '. ' + r.title + ': ' + r.detail + (r.hint ? '\n     ' + r.hint : ''));
  });
  console.log('');
  process.exit(1);
}
console.log('\nEverything passed.\n');
