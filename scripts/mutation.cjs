#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/mutation.cjs  -  Break the code on purpose; the tests must notice
 * =============================================================================
 *
 * A test suite that passes proves little unless it would FAIL when something
 * is wrong. This plants one realistic bug at a time (a date rule off by a day,
 * a safety check removed, a merge that moves the wrong rows ...) into a SCRATCH
 * COPY of the project, runs the checks and tests against that copy, and expects
 * them to fail. A bug that gets through means a test is missing or too weak.
 *
 * Your real files are never touched: everything happens in a temporary folder
 * that is deleted afterwards. Nothing here reaches Google, GitHub or the sheet.
 *
 * USAGE
 *   node scripts/mutation.cjs                  every bug in scripts/mutations.cjs; exit 1 if any gets through
 *   node scripts/mutation.cjs retired          only the bugs whose id, area or description contains "retired"
 *   node scripts/mutation.cjs --list           list the catalogue, run nothing
 *   node scripts/mutation.cjs --sample 40      40 RANDOM small bugs (flip a comparison, && to ||, return true to false)
 *   node scripts/mutation.cjs --sample 40 --seed 7   the same 40 again
 *   node scripts/mutation.cjs --json out.json  also write every result to a file
 *   node scripts/mutation.cjs --jobs 2         how many scratch copies run at the same time (default: up to 4)
 *   node scripts/mutation.cjs --slice 1-20     only the 1st to 20th bug of the catalogue (to run it in pieces)
 *
 * RANDOM bugs are for hunting weak spots, not a pass/fail gate: some of them
 * change nothing that matters ("equivalent" bugs), so a few always get through.
 * Look at the ones that did and decide whether a test is missing.
 *
 * A bug in the catalogue that no longer applies (the code it breaks was
 * changed) FAILS the run: the catalogue has to follow the code.
 * =============================================================================
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const qc = require('./qc.cjs');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const has = (flag) => args.indexOf(flag) >= 0;
const valueOf = (flag) => (has(flag) ? args[args.indexOf(flag) + 1] : '');
const TIMEOUT_MS = 120000;

// What counts as "the checks noticed": any of these steps failing, in this order (cheapest first).
const STEPS = [
  // PLANTED_BUG_RUN tells the tests that check the catalogue itself to stand
  // aside: in a scratch copy the code is broken ON PURPOSE, so the catalogue
  // no longer matches it and those tests would "notice" every bug for the wrong reason.
  { name: 'static check', args: ['scripts/check.cjs'], env: { PLANTED_BUG_RUN: '1' } },
  { name: 'older tests', args: ['scripts/test.cjs'], env: { PLANTED_BUG_RUN: '1' } },
  { name: 'newer tests', args: ['scripts/run-tests.cjs'], env: { TEST_BAIL: '1', PLANTED_BUG_RUN: '1' } },
];

// ------------------------------------------------------------ the bugs ---

/** @return {!Array<!Object>} One entry per planted bug. */
function chooseBugs() {
  const slice = /^(\d+)-(\d+)$/.exec(valueOf('--slice'));
  const cut = (all) => (slice ? all.slice(Number(slice[1]) - 1, Number(slice[2])) : all);
  if (has('--sample')) return cut(sampleBugs(Number(valueOf('--sample')) || 20, Number(valueOf('--seed')) || 1));
  const filter = args.filter((a, i) => a.charAt(0) !== '-' && !/^--(sample|seed|json|jobs|slice)$/.test(args[i - 1] || '')).join(' ').toLowerCase();
  const chosen = require('./mutations.cjs').filter(
    (m) => !filter || [m.id, m.area, m.bug].join(' ').toLowerCase().indexOf(filter) >= 0
  );
  return cut(chosen);
}

const OPERATORS = [
  [' === ', ' !== '], [' !== ', ' === '], [' && ', ' || '], [' || ', ' && '],
  [' < ', ' <= '], [' > ', ' >= '], [' <= ', ' < '], [' >= ', ' > '],
  ['return true;', 'return false;'], ['return false;', 'return true;'],
];

/** Small deterministic random numbers, so a sample can be repeated. */
function random(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every place in the project's code where a small operator flip is possible. */
function operatorSites() {
  const sites = [];
  fs.readdirSync(ROOT).filter((f) => /^[^/]+\.js$/.test(f)).sort().forEach((file) => {
    let inBlock = false;
    fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, i) => {
      const t = line.trim();
      if (inBlock) {
        if (t.indexOf('*/') >= 0) inBlock = false;
        return;
      }
      if (t.indexOf('/*') === 0) {
        if (t.indexOf('*/') < 0) inBlock = true;
        return;
      }
      if (!t || t.indexOf('//') === 0 || t.charAt(0) === '*') return;
      OPERATORS.forEach((op) => {
        let from = line.indexOf(op[0]);
        let k = 0;
        while (from >= 0) {
          sites.push({ file: file, line: i + 1, from: op[0], to: op[1], occurrence: k });
          k++;
          from = line.indexOf(op[0], from + op[0].length);
        }
      });
    });
  });
  return sites;
}

function sampleBugs(n, seed) {
  const sites = operatorSites();
  const rnd = random(seed);
  const picked = [];
  const used = {};
  while (picked.length < Math.min(n, sites.length)) {
    const s = sites[Math.floor(rnd() * sites.length)];
    const key = s.file + ':' + s.line + ':' + s.from + ':' + s.occurrence;
    if (used[key]) continue;
    used[key] = true;
    picked.push(Object.assign({ id: s.file + ':' + s.line, area: 'random', bug: 'on this line "' + s.from.trim() + '" becomes "' + s.to.trim() + '"' }, s));
  }
  return picked;
}

/** Applies a bug to a file's text. Random sites change one occurrence on one line. */
function applyBug(text, m) {
  if (m.line) {
    const lines = text.split('\n');
    const line = lines[m.line - 1];
    let at = -1;
    for (let k = 0; k <= m.occurrence; k++) {
      at = line === undefined ? -1 : line.indexOf(m.from, at < 0 ? 0 : at + m.from.length);
      if (at < 0) return { error: 'the line changed since the sample was chosen' };
    }
    lines[m.line - 1] = line.slice(0, at) + m.to + line.slice(at + m.from.length);
    return { text: lines.join('\n') };
  }
  return qc.applyToText(text, m);
}

// ------------------------------------------------------------ running ---

function copyProject(dest) {
  fs.cpSync(ROOT, dest, {
    recursive: true,
    filter: (src) => {
      const parts = path.relative(ROOT, src).split(path.sep);
      return parts.indexOf('.git') < 0 && parts.indexOf('node_modules') < 0;
    },
  });
}

function runStep(dir, step) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, step.args, {
      cwd: dir,
      env: Object.assign({}, process.env, step.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const collect = (b) => {
      if (out.length < 4000000) out += b.toString();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? 1 : code, out: out, timedOut: timedOut });
    });
  });
}

/** What, in a failing step's output, names the problem. */
function firstProblem(step, out) {
  const isCheck = step.args[0] === 'scripts/check.cjs';
  if (!isCheck) {
    const failed = qc.parseTestOutput(out).filter((t) => !t.ok)[0];
    if (failed) return (failed.area ? failed.area + ': ' : '') + failed.name;
  }
  return qc.pickProblem(isCheck, out);
}

async function tryBug(dir, m) {
  const started = Date.now();
  const target = path.join(dir, m.file);
  let original = null;
  let undo = null;
  try {
    if (m.create) {
      undo = qc.plantFile(target, m.create);
    } else {
      original = fs.readFileSync(target, 'utf8');
      const applied = applyBug(original, m);
      if (applied.error) return { state: 'stale', by: applied.error, ms: Date.now() - started };
      fs.writeFileSync(target, applied.text);
    }
    for (const step of STEPS) {
      const r = await runStep(dir, step);
      if (r.timedOut) return { state: 'caught', by: step.name + ': it hung (timeout)', ms: Date.now() - started };
      if (r.code !== 0) return { state: 'caught', by: step.name + ': ' + firstProblem(step, r.out), ms: Date.now() - started };
    }
    return { state: 'survived', by: '', ms: Date.now() - started };
  } finally {
    if (undo) undo();
    else if (original !== null) fs.writeFileSync(target, original);
  }
}

async function main() {
  const bugs = chooseBugs();
  if (has('--list')) {
    bugs.forEach((m) => console.log(m.area.padEnd(14) + m.id.padEnd(34) + m.bug));
    console.log('\n' + bugs.length + ' planted bugs in the catalogue.');
    return 0;
  }
  if (!bugs.length) {
    console.log('No bug matches that filter.');
    return 1;
  }
  const jobs = Math.max(1, Math.min(Number(valueOf('--jobs')) || Math.min(4, os.cpus().length), bugs.length));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-mutation-'));
  console.log('Planting ' + bugs.length + ' bug(s), one at a time, in ' + jobs + ' scratch copy/copies of the project (' + base + ').');
  console.log('Your own files are not touched.\n');

  const dirs = [];
  for (let j = 0; j < jobs; j++) {
    dirs.push(path.join(base, 'copy' + j));
    copyProject(dirs[j]);
  }

  const results = [];
  const queue = bugs.slice();
  const started = Date.now();
  await Promise.all(
    dirs.map(async (dir) => {
      while (queue.length) {
        const m = queue.shift();
        const r = Object.assign({ id: m.id, area: m.area, file: m.file || '', bug: m.bug }, await tryBug(dir, m));
        results.push(r);
        const label = r.state === 'caught' ? 'caught  ' : r.state === 'survived' ? 'GOT THROUGH' : 'CANNOT APPLY';
        console.log('  ' + label.padEnd(13) + m.id + (r.state === 'caught' ? '   <- ' + r.by : r.state === 'stale' ? '   (' + r.by + ')' : ''));
      }
    })
  );
  fs.rmSync(base, { recursive: true, force: true });

  results.sort((a, b) => bugs.findIndex((m) => m.id === a.id) - bugs.findIndex((m) => m.id === b.id));
  if (has('--json')) fs.writeFileSync(valueOf('--json'), JSON.stringify(results, null, 1));
  const caught = results.filter((r) => r.state === 'caught').length;
  const through = results.filter((r) => r.state === 'survived');
  const stale = results.filter((r) => r.state === 'stale');

  console.log('\n' + '-'.repeat(70));
  console.log('Planted ' + results.length + ' bugs in ' + Math.round((Date.now() - started) / 1000) + ' s: ' + caught + ' caught, ' + through.length + ' got through, ' + stale.length + ' could not be applied.');
  if (through.length) {
    console.log('\nGOT THROUGH - the tests did not notice these. A test is missing or too weak:');
    through.forEach((r) => console.log('  ' + r.id + '\n      ' + r.bug));
  }
  if (stale.length) {
    console.log('\nCANNOT APPLY - the code these bugs break has changed; update scripts/mutations.cjs:');
    stale.forEach((r) => console.log('  ' + r.id + '  (' + r.by + ')'));
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    through.forEach((r) => console.log('::error title=A planted bug got through::' + r.id + ' - ' + r.bug));
    stale.forEach((r) => console.log('::error title=A planted bug no longer applies::' + r.id + ' - update scripts/mutations.cjs'));
  }
  if (has('--sample')) {
    console.log('\n(Random bugs are leads, not a gate: some change nothing that matters.)');
    return 0;
  }
  return through.length || stale.length ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(2);
});
