#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/need-tests.cjs  -  Did the change to the code come with tests?
 * =============================================================================
 *
 * Every bug fix needs a test that fails without the fix. Every new feature needs
 * tests. A script cannot judge whether the tests are GOOD (the break-it-on-purpose
 * check, scripts/mutation.cjs, does some of that), but it can see when a change
 * to the project's code arrives with no change to any test at all - and say so.
 *
 * It looks at the commits between a base and HEAD:
 *   - no project .js file changed                  -> fine
 *   - tests, stored outcomes (scripts/golden) or the
 *     test list changed as well                    -> fine
 *   - code changed, tests did not                  -> FAILS, unless a commit message
 *                                                     says  [no-test-needed: <reason>]
 *                                                     (a comment, a rename ...). The
 *                                                     reason is printed, so a reviewer sees it.
 *
 * Usage:
 *   node scripts/need-tests.cjs                 base = where this branch left origin/main
 *   node scripts/need-tests.cjs --base <ref>    base = that commit
 *   NEED_TESTS_BASE=<ref>                       the same, from the environment (GitHub Actions)
 *
 * With no base to compare against (the first push of a new repository, a shallow
 * copy) it says so and passes: it must never block a push because of its own
 * limits.
 * =============================================================================
 */
'use strict';

const path = require('path');
const { execFileSync } = require('child_process');
const qc = require('./qc.cjs');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const argBase = args.indexOf('--base') >= 0 ? args[args.indexOf('--base') + 1] : '';
const ZEROS = /^0+$/;

function git(gitArgs) {
  return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** @return {string} A commit to compare with, or ''. */
function findBase() {
  const wanted = argBase || process.env.NEED_TESTS_BASE || '';
  const candidates = [];
  if (wanted && !ZEROS.test(wanted)) candidates.push(wanted);
  ['origin/main', 'origin/master'].forEach((r) => candidates.push(r));
  for (let i = 0; i < candidates.length; i++) {
    try {
      git(['rev-parse', '--verify', '--quiet', candidates[i] + '^{commit}']);
    } catch (e) {
      continue;
    }
    if (i === 0 && wanted && !ZEROS.test(wanted)) return candidates[i];
    try {
      return git(['merge-base', candidates[i], 'HEAD']).trim();
    } catch (e) {
      /* try the next one */
    }
  }
  return '';
}

function main() {
  let base = '';
  try {
    base = findBase();
  } catch (e) {
    base = '';
  }
  if (!base) {
    console.log('Tests for changes: skipped - there is nothing to compare with (no origin/main yet, or a shallow copy).');
    return 0;
  }
  let changed;
  let messages;
  try {
    changed = git(['diff', '--name-only', base, 'HEAD']).split('\n').map((s) => s.trim()).filter(Boolean);
    messages = git(['log', '--format=%B%x00', base + '..HEAD']).split('\0').filter((s) => s.trim());
  } catch (e) {
    console.log('Tests for changes: skipped - git could not list the change (' + String(e.message || e).split('\n')[0] + ').');
    return 0;
  }
  const verdict = qc.decideNeedTests({ changed: changed, messages: messages });
  console.log('Compared with ' + base.slice(0, 10) + ': ' + changed.length + ' file(s) changed.');
  if (verdict.code.length) console.log('  project code: ' + verdict.code.join(', '));
  if (verdict.tests.length) console.log('  tests:        ' + verdict.tests.join(', '));
  if (verdict.ok) {
    console.log('Tests for changes: ok - ' + verdict.why + '.');
    return 0;
  }
  console.log('\nTests for changes: FAILED - ' + verdict.why);
  if (process.env.GITHUB_ACTIONS === 'true') {
    console.log('::error title=Code changed without tests::' + verdict.why.replace(/\n/g, ' '));
  }
  return 1;
}

process.exit(main());
