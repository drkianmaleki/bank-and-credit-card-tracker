#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/check.cjs  -  Static sanity check before `clasp push`
 * =============================================================================
 *
 * Apps Script has no build step and no module system: every file shares one
 * global scope, and a missing function or config key is only discovered when a
 * user clicks the thing. This catches the classes of breakage that have actually
 * happened in this project:
 *
 *   1. A CONFIG.* key referenced but absent  -> "Invalid argument: key" at runtime.
 *      (Two reverts silently dropped CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES.)
 *   2. A foo_() call with no definition      -> "... is not defined" mid-sync.
 *   3. A menu item pointing at a missing or trailing-underscore function.
 *   4. A TRIGGER handler with a trailing underscore -> Apps Script treats it as
 *      private and the scheduled job NEVER RUNS, with no error and no email.
 *   5. A file that does not parse.
 *   6. A character nobody can see: a raw U+FFFF once went to Google unnoticed,
 *      Node ran it happily, and "Update everything" failed before it started.
 *      (scripts/chars.cjs)
 *   7. A function or constant defined twice across files: files share one scope,
 *      the one loaded last silently wins (or, for a constant, the project breaks).
 *   8. The files not loading together, or Node-only code (require, import) in a
 *      file that Apps Script runs.
 *   9. appsscript.json asking for a web app, a library or a permission nobody
 *      decided to give; .claspignore not keeping tests and workflows off Google.
 *  10. A GitHub workflow that could deploy, use a secret, write, or skip the tests.
 *
 * Not pushed to Apps Script: the .cjs extension is outside clasp's push filter,
 * and scripts/ is listed in .claspignore.
 *
 * Usage:  node scripts/check.cjs        (exit code 1 if anything fails)
 * =============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const files = fs
  .readdirSync(ROOT)
  .filter((f) => f.endsWith('.js'))
  .sort();

let failures = 0;
const fail = (msg) => {
  failures++;
  console.log('  FAIL  ' + msg);
};
const pass = (msg) => console.log('  ok    ' + msg);

// ---------------------------------------------------------------- parse ----
console.log('\nParsing ' + files.length + ' file(s)');
const src = {};
for (const f of files) {
  const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
  src[f] = text;
  try {
    new vm.Script(text, { filename: f });
  } catch (e) {
    fail(f + ' does not parse: ' + e.message);
  }
}
if (!failures) pass('all files parse');

// --------------------------------------------------------------- CONFIG ----
console.log('\nCONFIG references');
let CONFIG = null;
try {
  CONFIG = vm.runInNewContext(src['Config.js'] + ';CONFIG', {}, { filename: 'Config.js' });
} catch (e) {
  fail('could not evaluate Config.js: ' + e.message);
}

const strip = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

if (CONFIG) {
  const unresolved = new Set();
  for (const f of files) {
    for (const m of strip(src[f]).matchAll(/\bCONFIG((?:\.[A-Za-z_$][\w$]*)+)/g)) {
      let cur = CONFIG;
      let ok = true;
      for (const key of m[1].slice(1).split('.')) {
        if (cur && typeof cur === 'object' && key in cur) cur = cur[key];
        else {
          ok = false;
          break;
        }
      }
      if (!ok) unresolved.add(f + ': CONFIG' + m[1]);
    }
  }
  if (unresolved.size) [...unresolved].forEach((u) => fail(u));
  else pass('every CONFIG.* reference resolves');
}

// ------------------------------------------------------------ functions ----
console.log('\nFunction resolution');
const defined = new Set();
for (const f of files) {
  for (const m of src[f].matchAll(/^function\s+([A-Za-z0-9_$]+)\s*\(/gm)) defined.add(m[1]);
}
const missing = new Set();
for (const f of files) {
  for (const m of strip(src[f]).matchAll(/(?<![.\w])([A-Za-z][A-Za-z0-9_$]*_)\s*\(/g)) {
    if (!defined.has(m[1])) missing.add(m[1] + '  (used in ' + f + ')');
  }
}
if (missing.size) [...missing].forEach((u) => fail('undefined function ' + u));
else pass(defined.size + ' functions defined, every foo_() call resolves');

// ----------------------------------------------------------------- menu ----
console.log('\nMenu handlers');
let menuCount = 0;
for (const f of files) {
  for (const m of src[f].matchAll(/addItem\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/g)) {
    menuCount++;
    const [, label, fn] = m;
    if (!defined.has(fn)) fail('"' + label + '" -> ' + fn + ' is not defined');
    else if (fn.endsWith('_'))
      fail('"' + label + '" -> ' + fn + ' ends in "_"; menus cannot call private functions');
  }
}
if (menuCount) pass(menuCount + ' menu handlers valid');

// -------------------------------------------------------------- trigger ----
// The bug that hides best: a trailing-underscore handler is private, so the
// scheduled job never fires and the status email inside it never sends.
console.log('\nTrigger handlers');
const consts = {};
for (const f of files) {
  for (const m of src[f].matchAll(/^const\s+([A-Za-z0-9_$]+)\s*=\s*'([^']+)'\s*;/gm)) {
    consts[m[1]] = m[2];
  }
}
let trigCount = 0;
for (const f of files) {
  for (const m of src[f].matchAll(/newTrigger\(\s*([A-Za-z0-9_$'".]+)\s*\)/g)) {
    trigCount++;
    const raw = m[1];
    const name = raw.startsWith("'") ? raw.slice(1, -1) : consts[raw];
    if (!name) fail('newTrigger(' + raw + ') - could not resolve the handler name');
    else if (name.endsWith('_'))
      fail('trigger handler "' + name + '" ends in "_"; it can NEVER fire');
    else if (!defined.has(name)) fail('trigger handler "' + name + '" is not defined');
    else pass('trigger handler ' + name);
  }
}
if (!trigCount) console.log('  ..    no triggers registered');

// ------------------------------------------------------------ characters ----
// A raw U+FFFF once went to Google inside AccountChecks.js. Node ran it without
// complaint, every test passed, and "Update everything" failed before it started.
console.log('\nCharacters');
const { findBadCharacters, describeProblem } = require('./chars.cjs');
const pushed = files.concat(fs.existsSync(path.join(ROOT, 'appsscript.json')) ? ['appsscript.json'] : []);
let badChars = 0;
for (const f of pushed) {
  const text = f in src ? src[f] : fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const p of findBadCharacters(text).slice(0, 5)) {
    badChars++;
    fail(f + ' ' + describeProblem(p));
  }
}
if (!badChars) pass('no control, invisible, damaged or unpaired character in ' + pushed.length + ' pushed file(s)');

// ------------------------------------------------------------- duplicates ----
// Every file shares ONE global scope. A function defined twice does not fail:
// the file loaded last silently replaces the other. A constant defined twice
// fails the whole project when it loads.
console.log('\nNames defined twice');
const where = {};
const noteName = (name, f, kind) => (where[name] = (where[name] || []).concat(f + ' (' + kind + ')'));
for (const f of files) {
  for (const m of src[f].matchAll(/^function\s+([A-Za-z0-9_$]+)\s*\(/gm)) noteName(m[1], f, 'function');
  for (const m of src[f].matchAll(/^(?:const|let|var)\s+([A-Za-z0-9_$]+)\b/gm)) noteName(m[1], f, 'constant');
}
const twice = Object.keys(where).filter((n) => where[n].length > 1);
if (twice.length) twice.forEach((n) => fail('"' + n + '" is defined more than once: ' + where[n].join(', ')));
else pass('no function or constant name is defined twice across ' + files.length + ' files');

// ------------------------------------------------------------ load + node ----
console.log('\nLoading together');
try {
  require('./harness.cjs').makeEnv();
  pass('all ' + files.length + ' files load in one scope, as Apps Script loads them');
} catch (e) {
  fail('the files do not load together: ' + (e && e.message ? e.message : e));
}
const nodeOnly = [];
for (const f of files) {
  const s = strip(src[f]);
  if (/\brequire\s*\(/.test(s)) nodeOnly.push(f + ': require()');
  if (/^\s*(?:import|export)\s+[\w{*]/m.test(s)) nodeOnly.push(f + ': import or export');
  if (/\bmodule\.exports\b|\bprocess\.(?:env|argv|exit)\b|\b__dirname\b/.test(s)) nodeOnly.push(f + ': a Node-only name');
}
if (nodeOnly.length) nodeOnly.forEach((n) => fail(n + ' - Apps Script has no modules and no Node'));
else pass('no require, import, export or Node global in the pushed files');

// --------------------------------------------------------------- manifest ----
console.log('\nManifest (appsscript.json)');
const ALLOWED_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/script.send_mail',
  'https://www.googleapis.com/auth/script.scriptapp',
  'https://www.googleapis.com/auth/script.external_request',
  'https://www.googleapis.com/auth/drive',
];
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'appsscript.json'), 'utf8'));
} catch (e) {
  fail('appsscript.json is missing or is not valid JSON: ' + e.message);
}
if (manifest) {
  const problems = [];
  if (manifest.runtimeVersion !== 'V8') problems.push('runtimeVersion is not V8');
  if (!manifest.timeZone) problems.push('timeZone is missing (every date in the project depends on it)');
  if (manifest.webapp) problems.push('a web app is declared: this script must stay private');
  if (manifest.executionApi) problems.push('an execution API is declared: this script must stay private');
  const libs = manifest.dependencies && manifest.dependencies.libraries;
  if (libs && libs.length) problems.push('a library is added: outside code would run with access to the finances');
  const extra = (manifest.oauthScopes || []).filter((s) => ALLOWED_SCOPES.indexOf(s) < 0);
  if (extra.length) {
    problems.push('new permission(s): ' + extra.join(', ') + ' (add them to ALLOWED_SCOPES in scripts/check.cjs once you have decided you want them)');
  }
  if (problems.length) problems.forEach((m) => fail('appsscript.json: ' + m));
  else pass('V8, time zone ' + manifest.timeZone + ', private, only the expected permissions');
}

// -------------------------------------------------- never pushed, never run ----
console.log('\nWhat never goes to Google, and what GitHub may do');
const ignoreFile = path.join(ROOT, '.claspignore');
const ignored = fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, 'utf8').split('\n').map((l) => l.trim()) : [];
for (const needed of ['scripts/**', 'node_modules/**', '.github/**', '.githooks/**']) {
  if (ignored.indexOf(needed) < 0) fail('.claspignore does not list ' + needed + ' (it could be pushed to Apps Script)');
}
// A workflow lives in TWO places: scripts/ci/ (the copy that is written and
// checked here) and .github/workflows/ (the copy GitHub runs, installed from
// the first by a step you take yourself). Both are checked by the same rules,
// and when both exist they must be identical.
const wfDirs = [path.join(ROOT, 'scripts', 'ci'), path.join(ROOT, '.github', 'workflows')];
const workflows = [];
wfDirs.forEach((dir) => {
  if (!fs.existsSync(dir)) return;
  fs.readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .forEach((f) => workflows.push({ name: f, file: path.join(dir, f), rel: path.relative(ROOT, path.join(dir, f)).split(path.sep).join('/') }));
});
const FORBIDDEN = [
  [/clasp/i, 'clasp (it would push code to the spreadsheet)'],
  [/\bsecrets\b/i, 'a secret (the tests need none)'],
  [/\bpull_request_target\b/, 'pull_request_target (it runs with write access)'],
  [/\bworkflow_run\b/, 'workflow_run (it chains to a workflow with more access)'],
  [/script\.google\.com|googleapis\.com|docs\.google\.com|simplefin/i, 'an address of Google or SimpleFIN (the tests never leave the machine)'],
  [/:\s*write\b/, 'write access (the workflow may only read)'],
  [/\bcurl\b|\bwget\b/, 'a download'],
  [/\bdeploy/i, 'a deploy step'],
];
if (!workflows.length) console.log('  ..    no workflow files');
for (const w of workflows) {
  const raw = fs.readFileSync(w.file, 'utf8');
  const code = raw.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s+#.*$/, '')).join('\n');
  let bad = 0;
  for (const [re, what] of FORBIDDEN) {
    if (re.test(code)) {
      bad++;
      fail(w.rel + ' contains ' + what);
    }
  }
  const onBlock = (code.match(/^on:\s*\n((?:[ \t]+.*\n?|\n)+)/m) || [null, ''])[1];
  if (!/^\s*push:/m.test(onBlock) || !/^\s*pull_request:/m.test(onBlock)) {
    bad++;
    fail(w.rel + ' must run on every push and every pull request');
  }
  if (/\b(?:branches|branches-ignore|paths|paths-ignore|tags)\s*:/.test(onBlock)) {
    bad++;
    fail(w.rel + ' limits when it runs (branches, paths or tags): the tests must run on every push and pull request');
  }
  if (!/^permissions:\s*\n[ \t]+contents:\s*read\s*$/m.test(code)) {
    bad++;
    fail(w.rel + ' needs a top-level "permissions: contents: read"');
  }
  if (!/node\s+scripts\/run-all\.cjs/.test(code)) {
    bad++;
    fail(w.rel + ' does not run "node scripts/run-all.cjs": the tests would not run');
  }
  if (!bad) pass(w.rel + ': every push and pull request, read-only, no secrets, no deploy, runs the tests');
}
// The installed copy must be the vetted copy.
for (const w of workflows) {
  if (w.rel.indexOf('.github/workflows/') !== 0) continue;
  const vetted = workflows.filter((o) => o.name === w.name && o.rel.indexOf('scripts/ci/') === 0)[0];
  if (!vetted) {
    fail(w.rel + ' has no vetted copy in scripts/ci/' + w.name + ' (write the workflow there, then install it)');
  } else if (fs.readFileSync(vetted.file, 'utf8') !== fs.readFileSync(w.file, 'utf8')) {
    fail(w.rel + ' differs from scripts/ci/' + w.name + ' (install it again:  cp scripts/ci/' + w.name + ' .github/workflows/' + w.name + ')');
  } else {
    pass(w.rel + ' is identical to the vetted copy in scripts/ci/');
  }
}
// The pull request template travels the same way (scripts/install-ci.cjs).
{
  const vetted = path.join(ROOT, 'scripts', 'ci', 'pull_request_template.md');
  const installed = path.join(ROOT, '.github', 'pull_request_template.md');
  if (fs.existsSync(installed)) {
    if (!fs.existsSync(vetted)) fail('.github/pull_request_template.md has no vetted copy in scripts/ci/');
    else if (fs.readFileSync(vetted, 'utf8') !== fs.readFileSync(installed, 'utf8')) {
      fail('.github/pull_request_template.md differs from scripts/ci/pull_request_template.md (install it again:  node scripts/install-ci.cjs)');
    } else pass('.github/pull_request_template.md is identical to the vetted copy in scripts/ci/');
  }
}

// ---------------------------------------------------------------- result ----
console.log('');
if (failures) {
  console.log(failures + ' problem(s) found - do NOT push.\n');
  process.exit(1);
}
console.log('All checks passed - safe to clasp push.\n');
