'use strict';
/**
 * The quality-control process, tested like everything else.
 *
 * The checks that guard the project (the list of tests that may not shrink, the
 * "code changed, tests did not" gate, the planted-bug catalogue) are code too.
 * If they quietly stopped working, nothing would say so - so each decision they
 * make is pinned here.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { suite } = require('../harness.cjs');
const qc = require('../qc.cjs');
const catalogue = require('../mutations.cjs');

const test = suite('tooling');
const ROOT = path.resolve(__dirname, '..', '..');
const cp = function () {
  return String.fromCodePoint.apply(null, arguments);
};

// ================================================== reading test output ===

test('test output: names and results are read; a failure\'s detail lines are not tests; the summary table is ignored', () => {
  const sample = [
    'Test files: 2 (22 project files loaded per test)', '',
    'alpha',
    '  ok    first test',
    '  FAIL  second test',
    '          AssertionError [ERR_ASSERTION]: values differ',
    '              ok    this is only detail text',
    '',
    'beta',
    '  ok    third: with  two spaces',
    '',
    '-'.repeat(60),
    '  ok    alpha                       1 passed',
    '  FAIL  beta                        1 passed, 1 FAILED',
  ].join('\n');
  const found = qc.parseTestOutput(sample);
  assert.deepStrictEqual(
    found.map((t) => t.area + '|' + t.name + '|' + t.ok),
    ['alpha|first test|true', 'alpha|second test|false', 'beta|third: with  two spaces|true']
  );
});

test('test output: the older runner prints no areas, and Windows line endings do not matter', () => {
  const found = qc.parseTestOutput('\nBehaviour tests (22 project files)\r\n\r\n  ok    freshness: today\r\n  FAIL  merge: nothing is lost\r\n\r\n');
  assert.deepStrictEqual(found.map((t) => t.area + '|' + t.name + '|' + t.ok), ['|freshness: today|true', '|merge: nothing is lost|false']);
});

// ================================================= the list of tests ===

test('test list: a removed or renamed test is reported as MISSING, a new one as NOT LISTED, an unchanged list as neither', () => {
  const stored = { legacy: ['old one', 'old two'], tests: ['a :: x', 'a :: y'] };
  assert.deepStrictEqual(qc.compareNames(stored, { legacy: ['old one', 'old two'], tests: ['a :: x', 'a :: y'] }), { removed: [], added: [] });
  assert.deepStrictEqual(
    qc.compareNames(stored, { legacy: ['old one'], tests: ['a :: x', 'a :: y'] }),
    { removed: ['older test: old two'], added: [] }
  );
  assert.deepStrictEqual(
    qc.compareNames(stored, { legacy: ['old one', 'old two'], tests: ['a :: x', 'a :: y renamed'] }),
    { removed: ['a :: y'], added: ['a :: y renamed'] }
  );
  assert.deepStrictEqual(
    qc.compareNames(stored, { legacy: ['old one', 'old two'], tests: ['a :: x', 'a :: y', 'b :: new'] }),
    { removed: [], added: ['b :: new'] }
  );
});

test('test list: two tests with the same name count twice (deleting one of them is noticed)', () => {
  const stored = { legacy: [], tests: ['a :: same', 'a :: same'] };
  assert.deepStrictEqual(qc.compareNames(stored, { legacy: [], tests: ['a :: same'] }), { removed: ['a :: same'], added: [] });
});

test('test list: the stored file is plain ASCII, one test per line, and reads back exactly (accents and symbols included)', () => {
  const names = { legacy: ['caf' + cp(0xe9) + ' and "quotes"'], tests: ['area :: ' + cp(0x4e2d, 0x6587) + ' ' + cp(0x1f4b3)] };
  const text = qc.namesFileText(names);
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    assert.ok(n === 10 || (n >= 32 && n <= 126), 'character ' + n + ' at ' + i);
  }
  const back = JSON.parse(text);
  assert.deepStrictEqual(back.legacy, names.legacy);
  assert.deepStrictEqual(back.tests, names.tests);
  assert.ok(/about/.test(text) && text.endsWith('}\n'));
});

test('test list: the file in the repository is valid, ASCII, and has no duplicate lines beyond what really runs twice', () => {
  const text = fs.readFileSync(path.join(ROOT, 'scripts', 'test-names.json'), 'utf8');
  for (let i = 0; i < text.length; i++) {
    const n = text.charCodeAt(i);
    assert.ok(n === 10 || (n >= 32 && n <= 126), 'character ' + n + ' at ' + i);
  }
  const parsed = JSON.parse(text);
  assert.ok(parsed.legacy.length >= 47, 'the 47 older tests are all listed (' + parsed.legacy.length + ')');
  assert.ok(parsed.tests.length >= 300, 'the newer tests are listed (' + parsed.tests.length + ')');
  assert.strictEqual(new Set(parsed.tests).size, parsed.tests.length, 'no two newer tests share a name');
});

// ===================================== did the code change come with tests? ===

test('tests for changes: no project code changed -> fine (a note or a script alone needs no test)', () => {
  const v = qc.decideNeedTests({ changed: ['README.md', 'TESTING.md', 'scripts/run-all.cjs'], messages: ['Docs'] });
  assert.strictEqual(v.ok, true);
});

test('tests for changes: project code changed and no test did -> FAILS, and says how to proceed', () => {
  const v = qc.decideNeedTests({ changed: ['Sync.js', 'README.md'], messages: ['Fix the update'] });
  assert.strictEqual(v.ok, false);
  assert.ok(/Sync\.js/.test(v.why) && /\[no-test-needed:/.test(v.why), v.why);
});

test('tests for changes: a changed test file, stored outcome, older test file or planted-bug catalogue counts as tests', () => {
  ['scripts/tests/dates.test.cjs', 'scripts/golden/archives.json', 'scripts/test.cjs', 'scripts/mutations.cjs'].forEach((f) => {
    assert.strictEqual(qc.decideNeedTests({ changed: ['Archive.js', f], messages: [] }).ok, true, f);
  });
});

test('tests for changes: the test LIST alone, or a script, is not a test', () => {
  assert.strictEqual(qc.decideNeedTests({ changed: ['Archive.js', 'scripts/test-names.json'], messages: [] }).ok, false);
  assert.strictEqual(qc.decideNeedTests({ changed: ['Archive.js', 'scripts/run-all.cjs'], messages: [] }).ok, false);
});

test('tests for changes: [no-test-needed: reason] in a commit message lets it pass - but only with a real reason', () => {
  const ok = qc.decideNeedTests({ changed: ['Utils.js'], messages: ['Tidy a comment\n\n[no-test-needed: only a comment changed]\n'] });
  assert.strictEqual(ok.ok, true);
  assert.ok(/only a comment changed/.test(ok.why), 'the reason is shown to the reviewer');
  assert.strictEqual(qc.decideNeedTests({ changed: ['Utils.js'], messages: ['[no-test-needed: x]'] }).ok, false, 'a one-letter reason is not a reason');
  assert.strictEqual(qc.decideNeedTests({ changed: ['Utils.js'], messages: ['[no-test-needed]'] }).ok, false, 'no reason at all');
});

test('tests for changes: end to end in a throwaway git repository (code alone fails; with a test it passes; with a reasoned marker it passes)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-needtests-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts', 'tests'), { recursive: true });
    ['need-tests.cjs', 'qc.cjs'].forEach((f) => fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(tmp, 'scripts', f)));
    const git = function () {
      const a = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false'].concat([].slice.call(arguments));
      return execFileSync('git', a, { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    };
    const put = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
      fs.writeFileSync(path.join(tmp, file), text);
    };
    const gate = (base) => spawnSync(process.execPath, ['scripts/need-tests.cjs', '--base', base], { cwd: tmp, encoding: 'utf8' });

    git('init', '-q');
    put('Code.js', 'function a_() { return 1; }\n');
    put('scripts/tests/a.test.cjs', '// a test\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');

    put('Code.js', 'function a_() { return 2; }\n');
    git('commit', '-q', '-am', 'change the code only');
    const alone = gate(base);
    assert.strictEqual(alone.status, 1, alone.stdout + alone.stderr);
    assert.ok(/FAILED/.test(alone.stdout) && /Code\.js/.test(alone.stdout), alone.stdout);

    put('scripts/tests/a.test.cjs', '// a test, and a new one\n');
    git('commit', '-q', '-am', 'add the test');
    const withTest = gate(base);
    assert.strictEqual(withTest.status, 0, withTest.stdout + withTest.stderr);
    assert.ok(/tests changed with the code/.test(withTest.stdout), withTest.stdout);

    git('reset', '-q', '--hard', base);
    put('Code.js', 'function a_() { return 3; } // tidy\n');
    git('commit', '-q', '-am', 'Tidy\n\n[no-test-needed: only a comment was added]');
    const marked = gate(base);
    assert.strictEqual(marked.status, 0, marked.stdout + marked.stderr);
    assert.ok(/only a comment was added/.test(marked.stdout), marked.stdout);

    const unknown = gate('0000000000000000000000000000000000000000');
    assert.strictEqual(unknown.status, 0, 'with nothing to compare against it must not block: ' + unknown.stdout);
    assert.ok(/skipped|ok/.test(unknown.stdout), unknown.stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ==================================================== planting one bug ===

test('planted bug: exact text is replaced once; text that is missing or repeated is an ERROR, not a pass', () => {
  assert.strictEqual(qc.applyToText('a + b', { from: '+', to: '-' }).text, 'a - b');
  assert.ok(/occurs 0 times/.test(qc.applyToText('a + b', { from: '*', to: '-' }).error));
  assert.ok(/occurs 2 times/.test(qc.applyToText('a + b + c', { from: '+', to: '-' }).error));
  assert.strictEqual(qc.applyToText('a + b + c', { from: '+', to: '-', all: true }).text, 'a - b - c');
  assert.ok(qc.applyToText('a b', { from: 'x', to: 'y', all: true }).error, 'all: true still needs at least one match');
  assert.ok(qc.applyToText('a b', { from: '', to: 'y' }).error, 'no text to change');
});

test('planted bug: a replacement containing $ is taken literally; a pattern must match exactly once; append and prepend work', () => {
  assert.strictEqual(qc.applyToText('price', { from: 'price', to: '$&-$1' }).text, '$&-$1');
  assert.strictEqual(qc.applyToText('x ACT-1 y', { re: /(x )ACT-/, to: '$1ACX-' }).text, 'x ACX-1 y');
  assert.ok(/2 times/.test(qc.applyToText('ab ab', { re: /ab/, to: 'c' }).error));
  assert.strictEqual(qc.applyToText('body', { append: '\nend' }).text, 'body\nend');
  assert.strictEqual(qc.applyToText('body', { prepend: 'top\n' }).text, 'top\nbody');
});

test('planted bugs: every entry in the catalogue still applies to the real code (a stale entry is found here, in a second, not in the long run)', () => {
  // Inside a planted-bug run the code is broken on purpose, so these two would 'notice' every bug for the wrong reason.
  if (process.env.PLANTED_BUG_RUN === '1') return;
  assert.deepStrictEqual(qc.staleCatalogueEntries(catalogue, ROOT), [], 'update scripts/mutations.cjs');
});

test('planted bugs: a planted file may land on the installed GitHub file (the folder after install-ci.cjs) - but never on a real file by accident', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-stale-'));
  try {
    const entry = { id: 'x-new', file: 'dir/new.txt', create: 'planted' };
    const lenient = Object.assign({ mayExist: true }, entry);
    assert.deepStrictEqual(qc.staleCatalogueEntries([entry], root), [], 'nothing there: it applies');
    fs.mkdirSync(path.join(root, 'dir'));
    fs.writeFileSync(path.join(root, 'dir', 'new.txt'), 'real');
    assert.deepStrictEqual(qc.staleCatalogueEntries([entry], root), ['x-new: dir/new.txt already exists'], 'a real file there: it would overwrite it');
    assert.deepStrictEqual(qc.staleCatalogueEntries([lenient], root), [], 'marked mayExist and different: it applies');
    fs.writeFileSync(path.join(root, 'dir', 'new.txt'), 'planted');
    assert.deepStrictEqual(qc.staleCatalogueEntries([lenient], root), ['x-new: changes nothing'], 'the file already holds this text');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('planted bugs: the entries for the GitHub files apply before AND after node scripts/install-ci.cjs has run (found by a dry run of the first push)', () => {
  const install = require('../install-ci.cjs');
  const github = catalogue.filter((m) => m.create !== undefined && /^\.github\//.test(m.file));
  assert.ok(github.length >= 2, 'the workflow and the pull request template are both planted');
  github.forEach((m) => assert.strictEqual(m.mayExist, true, m.id + ' must be marked mayExist, or GitHub runs a red check on the first push'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-github-'));
  try {
    assert.deepStrictEqual(qc.staleCatalogueEntries(github, root), [], 'before the installer ran');
    install.PAIRS.forEach((p) => {
      fs.mkdirSync(path.dirname(path.join(root, p[1])), { recursive: true });
      fs.copyFileSync(path.join(ROOT, p[0]), path.join(root, p[1]));
    });
    assert.deepStrictEqual(qc.staleCatalogueEntries(github, root), [], 'after the installer ran');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('planted-bug runner: a planted file is taken away again, and a file that was already there is put back exactly as it was', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-plant-'));
  try {
    const fresh = path.join(root, 'a', 'b', 'new.txt');
    const undoFresh = qc.plantFile(fresh, 'planted');
    assert.strictEqual(fs.readFileSync(fresh, 'utf8'), 'planted');
    undoFresh();
    assert.strictEqual(fs.existsSync(fresh), false, 'a new file is removed again');

    const old = path.join(root, 'old.txt');
    fs.writeFileSync(old, 'what was here' + String.fromCharCode(10));
    const undoOld = qc.plantFile(old, 'planted');
    assert.strictEqual(fs.readFileSync(old, 'utf8'), 'planted');
    undoOld();
    assert.strictEqual(fs.readFileSync(old, 'utf8'), 'what was here' + String.fromCharCode(10), 'an installed file is put back');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('planted bugs: ids are unique, each says what would go wrong, and the catalogue covers every area of the project', () => {
  // Inside a planted-bug run the code is broken on purpose, so these two would 'notice' every bug for the wrong reason.
  if (process.env.PLANTED_BUG_RUN === '1') return;
  const ids = catalogue.map((m) => m.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'duplicate ids');
  catalogue.forEach((m) => {
    assert.ok(m.id && m.area && m.file && m.bug && m.bug.length > 20, 'incomplete entry: ' + m.id);
    assert.ok(/^[a-z0-9-]+$/.test(m.id), 'id must be lower-case words and dashes: ' + m.id);
  });
  const areas = new Set(catalogue.map((m) => m.area));
  ['dates', 'retired ids', 'accounts', 'transactions', 'simplefin', 'dashboard', 'crash safety', 'monthly job', 'characters', 'what may leave'].forEach((a) => {
    assert.ok(areas.has(a), 'no planted bug for the area "' + a + '"');
  });
  assert.ok(catalogue.length >= 100, 'the catalogue shrank to ' + catalogue.length);
});

test('coverage step: a number is quoted with its verdict; with no number the tests failed first - it is not blamed on the floor', () => {
  const below = qc.describeCoverageStep('88.1', false);
  assert.strictEqual(below.detail, '88.1 % of lines run - BELOW THE FLOOR');
  assert.ok(/Add tests for the new code/.test(below.hint), below.hint);
  assert.ok(/Never lower scripts\/coverage-floor\.json/.test(below.hint), below.hint);
  const fine = qc.describeCoverageStep('92.0', true);
  assert.strictEqual(fine.detail, '92.0 % of lines run');
  assert.strictEqual(fine.hint, '');
  const none = qc.describeCoverageStep(null, false);
  assert.strictEqual(none.detail, 'not measured - the tests failed first');
  assert.ok(/Fix the failing tests/.test(none.hint), none.hint);
  assert.ok(!/below the floor/i.test(none.detail), 'it must not blame the floor');
});

test('GitHub files: every file in scripts/ci/ has an install target, and the installer copies them exactly (twice is harmless)', () => {
  const install = require('../install-ci.cjs');
  const ciDir = path.join(__dirname, '..', 'ci');
  const inCi = fs.readdirSync(ciDir).filter((f) => !/^zz-/.test(f)).sort();
  assert.deepStrictEqual(inCi, install.PAIRS.map((p) => path.basename(p[0])).sort(), 'scripts/ci/ and PAIRS in scripts/install-ci.cjs list different files');
  install.PAIRS.forEach((p) => assert.ok(/^\.github\//.test(p[1]), 'installs only inside .github: ' + p[1]));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-ci-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts', 'ci'), { recursive: true });
    install.PAIRS.forEach((p) => fs.copyFileSync(path.join(__dirname, '..', '..', p[0]), path.join(tmp, p[0])));
    const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'install-ci.cjs')], { env: Object.assign({}, process.env, { FINANCE_ROOT: tmp }), encoding: 'utf8' });
    const first = run();
    assert.strictEqual(first.status, 0, first.stderr);
    install.PAIRS.forEach((p) => {
      assert.strictEqual(fs.readFileSync(path.join(tmp, p[1]), 'utf8'), fs.readFileSync(path.join(tmp, p[0]), 'utf8'), 'copied exactly: ' + p[1]);
    });
    assert.ok(/installed/.test(first.stdout), first.stdout);
    const second = run();
    assert.strictEqual(second.status, 0, second.stderr);
    assert.ok(/Nothing to do/.test(second.stdout) && !/installed|updated  /.test(second.stdout.replace(/already up to date/g, '')), second.stdout);
    fs.writeFileSync(path.join(tmp, install.PAIRS[0][1]), 'name: edited by hand\n');
    const third = run();
    assert.ok(/updated/.test(third.stdout), 'a changed installed copy is put back: ' + third.stdout);
    assert.strictEqual(fs.readFileSync(path.join(tmp, install.PAIRS[0][1]), 'utf8'), fs.readFileSync(path.join(tmp, install.PAIRS[0][0]), 'utf8'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('planted-bug report: it names the failing check line, never a section heading that happens to contain a word like "twice"', () => {
  const out = [
    'Names defined twice',
    '  ok    no function or constant name is defined twice across 22 files',
    '',
    'What never goes to Google, and what GitHub may do',
    '  FAIL  .claspignore does not list .githooks/** (it could be pushed to Apps Script)',
    '  FAIL  a second problem',
  ].join('\n');
  assert.strictEqual(qc.pickProblem(true, out), '.claspignore does not list .githooks/** (it could be pushed to Apps Script)');
  assert.strictEqual(qc.pickProblem(false, 'Error: it broke here\nmore'), 'Error: it broke here');
  assert.strictEqual(qc.pickProblem(true, 'all fine, nothing to see'), 'the step failed');
  assert.strictEqual(qc.pickProblem(true, 'Trace\nTypeError: x is not a function'), 'TypeError: x is not a function', 'a crash of the check itself still gets a label');
  assert.strictEqual(qc.pickProblem(true, 'FAIL  ' + 'x'.repeat(300)).length, 160, 'long lines are cut');
});

test('planted-bug runner: every step it runs is told it is inside a planted-bug run (so the catalogue tests stand aside)', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'mutation.cjs'), 'utf8');
  const steps = text.split('\n').filter((l) => /name: '(static check|older tests|newer tests)'/.test(l));
  assert.strictEqual(steps.length, 3, 'the three steps are still listed together');
  steps.forEach((l) => assert.ok(/PLANTED_BUG_RUN: '1'/.test(l), 'this step is not told: ' + l.trim()));
});
