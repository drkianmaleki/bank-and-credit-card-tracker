'use strict';
/**
 * The decisions of the quality-control process, as small plain functions, so
 * that the process can be tested like everything else
 * (scripts/tests/tooling.test.cjs):
 *
 *   - reading test names out of a runner's output
 *   - comparing the tests that ran with the stored list (scripts/test-names.json)
 *   - writing that list
 *   - deciding whether a change to the code came with a change to the tests
 *   - applying one planted bug to a file's text (scripts/mutation.cjs)
 *   - putting a planted file in place and taking it away again, and finding the
 *     catalogue entries that no longer apply (scripts/mutation.cjs)
 *
 * Nothing here touches the spreadsheet, the network or git.
 */

const fs = require('fs');
const path = require('path');

const BACKSLASH = String.fromCharCode(92);

/** One line of JSON in plain printable ASCII: every other character becomes a numbered escape. */
function asciiJson(value) {
  const text = JSON.stringify(value);
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    out += n >= 32 && n <= 126 ? text[i] : BACKSLASH + 'u' + ('0000' + n.toString(16)).slice(-4);
  }
  return out;
}

/**
 * The tests named in the output of scripts/test.cjs or scripts/run-tests.cjs:
 * the lines "  ok    <name>" and "  FAIL  <name>", up to the row of dashes
 * that starts run-tests.cjs's summary table. A bare lower-case word on a line
 * of its own is the area (the test file) of the tests under it.
 * @param {string} text
 * @return {!Array<{area: string, name: string, ok: boolean}>}
 */
function parseTestOutput(text) {
  const tests = [];
  let area = '';
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (/^-{20,}$/.test(line)) break;
    const m = /^ {2}(ok {4}|FAIL {2})(.+)$/.exec(line);
    if (m) {
      tests.push({ area: area, name: m[2], ok: m[1].charAt(0) === 'o' });
      continue;
    }
    if (/^[a-z0-9][a-z0-9-]*$/.test(line)) area = line;
  }
  return tests;
}

/** @return {!Map<string, number>} How many times each name occurs. */
function countNames(list) {
  const counts = new Map();
  (list || []).forEach((n) => counts.set(n, (counts.get(n) || 0) + 1));
  return counts;
}

/**
 * What differs between the stored list and the tests that ran.
 * @param {{legacy: !Array<string>, tests: !Array<string>}} stored
 * @param {{legacy: !Array<string>, tests: !Array<string>}} found
 * @return {{removed: !Array<string>, added: !Array<string>}}
 */
function compareNames(stored, found) {
  const removed = [];
  const added = [];
  [['legacy', 'older test: '], ['tests', '']].forEach((part) => {
    const had = countNames(stored[part[0]]);
    const have = countNames(found[part[0]]);
    had.forEach((n, name) => {
      for (let i = have.get(name) || 0; i < n; i++) removed.push(part[1] + name);
    });
    have.forEach((n, name) => {
      for (let i = had.get(name) || 0; i < n; i++) added.push(part[1] + name);
    });
  });
  return { removed: removed, added: added };
}

const NAMES_ABOUT =
  'Every automated test, by name. scripts/run-all.cjs fails when a test on this list is missing ' +
  '(removed or renamed) and when a test is not on it. Add new tests with: node scripts/run-all.cjs --update-names. ' +
  'Remove one only by deleting its line here by hand AND saying why in the commit message.';

/** The text of scripts/test-names.json: one test per line, so a change shows as a readable diff. */
function namesFileText(names) {
  const list = (a) => (a.length ? '[\n' + a.map((n) => '    ' + asciiJson(n)).join(',\n') + '\n  ]' : '[]');
  return (
    '{\n  "about": ' + asciiJson(NAMES_ABOUT) +
    ',\n  "legacy": ' + list(names.legacy) +
    ',\n  "tests": ' + list(names.tests) +
    '\n}\n'
  );
}

/** Files of the project's own code: the Apps Script files in the main folder. */
const isProjectCode = (f) => /^[^/]+\.js$/.test(f);

/** Files that count as tests: the test files, the stored outcomes, the older test file, the catalogue of planted bugs. */
const isTestFile = (f) =>
  /^scripts\/(tests|golden)\//.test(f) || f === 'scripts/test.cjs' || f === 'scripts/mutations.cjs';

/**
 * Does a change to the code come with a change to the tests?
 *
 * @param {{changed: !Array<string>, messages: !Array<string>}} input Paths changed
 *     (relative to the repository) and the full messages of the commits in the change.
 * @return {{ok: boolean, why: string, code: !Array<string>, tests: !Array<string>}}
 */
function decideNeedTests(input) {
  const changed = input.changed || [];
  const code = changed.filter(isProjectCode);
  const tests = changed.filter(isTestFile);
  if (!code.length) return { ok: true, why: 'no project code changed', code: code, tests: tests };
  if (tests.length) return { ok: true, why: 'the tests changed with the code', code: code, tests: tests };

  const reasons = [];
  (input.messages || []).forEach((message) => {
    const re = /\[no-test-needed:\s*([^\]]+?)\s*\]/gi;
    let m;
    while ((m = re.exec(message))) if (m[1].length >= 8) reasons.push(m[1]);
  });
  if (reasons.length) {
    return { ok: true, why: 'no tests, by decision: ' + reasons.join('; '), code: code, tests: tests };
  }
  return {
    ok: false,
    why:
      'project code changed (' + code.join(', ') + ') but no test, no stored outcome and no test list changed with it. ' +
      'Every bug fix needs a test that fails without the fix; every feature needs tests. ' +
      'If this change really cannot change behaviour (a comment, a rename), put  [no-test-needed: <the reason>]  ' +
      'in the commit message.',
    code: code,
    tests: tests,
  };
}

/**
 * Applies one planted bug to the text of a file.
 *
 * A bug is  {from, to}  (exact text, which must occur exactly once unless `all`),
 * {re, to}  (a pattern that must match exactly once), or {append} / {prepend}.
 * A bug that no longer applies is an ERROR, not a pass: it means the code it
 * breaks has changed and the catalogue (scripts/mutations.cjs) must follow.
 *
 * @param {string} text
 * @param {!Object} m
 * @return {{text: (string|undefined), error: (string|undefined)}}
 */
function applyToText(text, m) {
  if (m.append !== undefined) return { text: text + m.append };
  if (m.prepend !== undefined) return { text: m.prepend + text };
  if (m.re) {
    const found = text.match(new RegExp(m.re.source, m.re.flags.replace('g', '') + 'g')) || [];
    if (found.length !== 1) return { error: 'the pattern matches ' + found.length + ' times, not once' };
    return { text: text.replace(m.re, m.to) };
  }
  if (typeof m.from !== 'string' || !m.from) return { error: 'the bug has no text to change' };
  const parts = text.split(m.from);
  const count = parts.length - 1;
  if (m.all ? count < 1 : count !== 1) {
    return { error: 'the text to change occurs ' + count + ' times' + (m.all ? '' : ', not once') };
  }
  return { text: parts.join(m.to) };
}

/**
 * Writes a planted file and returns the function that undoes it. A file that was
 * there before (the installed GitHub workflow, say) is put back exactly as it
 * was; a file that was not there is removed again.
 *
 * @param {string} target Absolute path.
 * @param {string} content
 * @return {function()} Undoes the planting.
 */
function plantFile(target, content) {
  const had = fs.existsSync(target);
  const before = had ? fs.readFileSync(target) : null;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return function undo() {
    if (had) fs.writeFileSync(target, before);
    else fs.rmSync(target, { force: true });
  };
}

/**
 * The catalogue entries (scripts/mutations.cjs) that no longer apply to the code
 * under `root`: the text they change is gone, a file is missing, or a "new file"
 * would land on a real one. Empty when every entry still applies.
 *
 * A "new file" entry marked mayExist (the GitHub files, which `node
 * scripts/install-ci.cjs` copies in) applies whether or not that file is there,
 * as long as it would CHANGE it.
 *
 * @param {!Array<!Object>} catalogue
 * @param {string} root
 * @return {!Array<string>} One line per stale entry.
 */
function staleCatalogueEntries(catalogue, root) {
  const stale = [];
  catalogue.forEach(function (m) {
    const file = path.join(root, m.file);
    if (m.create !== undefined) {
      if (!fs.existsSync(file)) return;
      if (!m.mayExist) stale.push(m.id + ': ' + m.file + ' already exists');
      else if (fs.readFileSync(file, 'utf8') === m.create) stale.push(m.id + ': changes nothing');
      return;
    }
    if (!fs.existsSync(file)) return stale.push(m.id + ': ' + m.file + ' does not exist');
    const text = fs.readFileSync(file, 'utf8');
    const r = applyToText(text, m);
    if (r.error) stale.push(m.id + ' (' + m.file + '): ' + r.error);
    else if (r.text === text) stale.push(m.id + ': changes nothing');
  });
  return stale;
}

/**
 * What step 5 of run-all.cjs says. Coverage is measured by running the tests, so
 * when they fail there is no number; say THAT, not "below the floor", which
 * would send you to write tests when the tests you have are what is broken.
 *
 * @param {?string} total The percentage coverage.cjs printed, or null when it printed none.
 * @param {boolean} ok Whether coverage.cjs --check passed.
 * @return {{detail: string, hint: string}}
 */
function describeCoverageStep(total, ok) {
  if (total) {
    return {
      detail: total + ' % of lines run' + (ok ? '' : ' - BELOW THE FLOOR'),
      hint: ok ? '' : 'Add tests for the new code. Never lower scripts/coverage-floor.json just to pass; if you must, say why in the commit message.',
    };
  }
  return {
    detail: ok ? 'passed' : 'not measured - the tests failed first',
    hint: ok ? '' : 'Coverage is measured by running the tests. Fix the failing tests (steps 2 and 3) and this step will run.',
  };
}

/**
 * The line that names what went wrong in a failing step's output. The planted-bug
 * check prints it, so you can see WHICH check noticed each bug.
 *
 * @param {boolean} isStaticCheck True for scripts/check.cjs, which prints "  FAIL  <what>" for each problem
 *     (a section heading such as "Names defined twice" must never be mistaken for a problem).
 * @param {string} out Everything the step printed.
 * @return {string}
 */
function pickProblem(isStaticCheck, out) {
  const lines = String(out).split('\n').map(function (s) {
    return s.trim();
  });
  if (isStaticCheck) {
    const f = lines.filter(function (s) {
      return /^FAIL\s/.test(s);
    })[0];
    if (f) return f.replace(/^FAIL\s+/, '').slice(0, 160);
  }
  const line = lines.filter(function (s) {
    return /fail|error|problem|not |cannot|unexpected|twice|missing|forbidden/i.test(s);
  })[0];
  return line ? line.slice(0, 160) : 'the step failed';
}

module.exports = {
  asciiJson, parseTestOutput, compareNames, namesFileText, NAMES_ABOUT,
  isProjectCode, isTestFile, decideNeedTests, applyToText, describeCoverageStep, pickProblem,
  plantFile, staleCatalogueEntries,
};
