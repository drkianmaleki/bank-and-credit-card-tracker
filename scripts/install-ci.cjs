#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/install-ci.cjs  -  Puts the GitHub files where GitHub reads them
 * =============================================================================
 *
 * WHY THIS EXISTS
 *   The tools that edit this folder for you are not allowed to write into
 *   .github/ (a deliberate guard: that folder decides what GitHub runs on your
 *   behalf). So the GitHub files are written and checked in scripts/ci/, and
 *   YOU copy them into place with this one command:
 *
 *       node scripts/install-ci.cjs
 *
 *   scripts/check.cjs then insists that the installed copy and the checked copy
 *   are identical, so what GitHub runs is always what was looked at here.
 *
 *   scripts/ci/tests.yml                  ->  .github/workflows/tests.yml
 *   scripts/ci/pull_request_template.md   ->  .github/pull_request_template.md
 *
 * It only copies those files. It reads nothing else, sends nothing anywhere,
 * and asks for no password. Running it twice does no harm.
 * =============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = process.env.FINANCE_ROOT || path.resolve(__dirname, '..');

/** [checked copy, installed copy] - every file in scripts/ci/ must be listed (a test makes sure). */
const PAIRS = [
  ['scripts/ci/tests.yml', '.github/workflows/tests.yml'],
  ['scripts/ci/pull_request_template.md', '.github/pull_request_template.md'],
];

function install() {
  let changed = 0;
  PAIRS.forEach(function (pair) {
    const from = path.join(ROOT, pair[0]);
    const to = path.join(ROOT, pair[1]);
    if (!fs.existsSync(from)) throw new Error('missing ' + pair[0]);
    const text = fs.readFileSync(from);
    const had = fs.existsSync(to) ? fs.readFileSync(to) : null;
    if (had && had.equals(text)) {
      console.log('  already up to date  ' + pair[1]);
      return;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
    changed++;
    console.log((had ? '  updated             ' : '  installed           ') + pair[1]);
  });
  console.log(changed ? '\n' + changed + ' file(s) written. Commit them with the rest.\n' : '\nNothing to do.\n');
}

if (require.main === module) install();

module.exports = { PAIRS: PAIRS, install: install };
