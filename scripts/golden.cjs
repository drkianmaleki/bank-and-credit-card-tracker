'use strict';
/**
 * Checks or renews the golden outcomes (scripts/golden/*.json).
 *
 *   node scripts/golden.cjs            checks every scenario against its stored outcome
 *   node scripts/golden.cjs --update   renews the stored outcomes - ONLY when a change
 *                                      of what the sheet ends up holding is intended
 *
 * The files it writes go into the same commit as the change, so the review of
 * that commit shows exactly what changed for you. See scripts/golden/scenarios.cjs.
 */

const fs = require('fs');
const path = require('path');
const { SCENARIOS, snapshotOf, slugOf, prettyText, describeDifferences } = require('./golden/scenarios.cjs');

const DIR = path.join(__dirname, 'golden');
const update = process.argv.indexOf('--update') >= 0;

let changed = 0;
let wrong = 0;
const names = Object.keys(SCENARIOS);
names.forEach((name) => {
  const file = path.join(DIR, slugOf(name) + '.json');
  const now = snapshotOf(SCENARIOS[name]());
  const text = prettyText(name, now);
  if (update) {
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (before !== text) {
      fs.writeFileSync(file, text);
      changed++;
      console.log('  written  ' + path.relative(process.cwd(), file));
    }
    return;
  }
  if (!fs.existsSync(file)) {
    wrong++;
    console.log('  MISSING  ' + name + ' (no stored outcome: run  node scripts/golden.cjs --update)');
    return;
  }
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  const diff = describeDifferences(stored, now, 5);
  if (diff.length) {
    wrong++;
    console.log('  CHANGED  ' + name);
    diff.forEach((d) => console.log('             ' + d));
  } else {
    console.log('  same     ' + name);
  }
});

if (update) {
  console.log(changed ? '\n' + changed + ' stored outcome(s) renewed. Commit them with the change that caused it.' : '\nNothing changed.');
} else if (wrong) {
  console.log('\n' + wrong + ' scenario(s) end differently from their stored outcome.');
  console.log('If that is what the change is meant to do, run  node scripts/golden.cjs --update  and commit the changed files.');
  process.exit(1);
} else {
  console.log('\nAll ' + names.length + ' scenarios end exactly as stored.');
}
