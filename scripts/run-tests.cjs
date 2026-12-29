#!/usr/bin/env node
/**
 * =============================================================================
 * scripts/run-tests.cjs  -  Runs every test file in scripts/tests/
 * =============================================================================
 *
 * Usage:
 *   node scripts/run-tests.cjs                  everything
 *   node scripts/run-tests.cjs retired          only tests whose area or name contains "retired"
 *   TEST_FILTER=merge node scripts/run-tests.cjs   the same, from the environment
 *
 * Exit code 1 if any test fails. The older scripts/test.cjs (47 tests) is a
 * separate file with its own runner; scripts/run-all.cjs runs both, plus the
 * static checks, and is what GitHub Actions runs.
 * =============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const harness = require('./harness.cjs');

const dir = path.join(__dirname, 'tests');
const files = fs.existsSync(dir)
  ? fs.readdirSync(dir).filter((f) => f.endsWith('.test.cjs')).sort()
  : [];
files.forEach((f) => require(path.join(dir, f)));

if (process.argv[2]) process.env.TEST_FILTER = process.argv[2];

console.log('\nTest files: ' + files.length + ' (' + harness.SOURCES.length + ' project files loaded per test)');
const result = harness.runRegistered();

console.log('\n' + '-'.repeat(60));
Object.keys(result.byArea).forEach((area) => {
  const a = result.byArea[area];
  console.log('  ' + (a.failed ? 'FAIL' : 'ok  ') + '  ' + area.padEnd(28) + a.passed + ' passed' + (a.failed ? ', ' + a.failed + ' FAILED' : ''));
});
console.log('-'.repeat(60));

if (result.failed) {
  console.log('\n' + result.failed + ' of ' + result.total + ' test(s) failed - do NOT push.\n');
  result.failures.forEach((f) => console.log('  FAILED  [' + f.area + '] ' + f.name));
  console.log('');
  process.exit(1);
}
console.log('\nAll ' + result.total + ' tests passed.\n');
