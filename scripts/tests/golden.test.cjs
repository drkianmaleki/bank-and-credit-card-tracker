'use strict';
/**
 * The golden scenarios: the whole sheet after a normal day is what it was.
 * One test per scenario; see scripts/golden/scenarios.cjs for what and why.
 *
 * A failing test names the first places where the outcome changed. If the change
 * is meant, renew the stored outcomes ON PURPOSE and commit them with the change:
 *
 *     node scripts/golden.cjs --update
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { suite } = require('../harness.cjs');
const { SCENARIOS, snapshotOf, slugOf, describeDifferences } = require('../golden/scenarios.cjs');

const test = suite('golden');
const DIR = path.join(__dirname, '..', 'golden');

Object.keys(SCENARIOS).forEach((name) => {
  test('golden: ' + name, () => {
    const file = path.join(DIR, slugOf(name) + '.json');
    assert.ok(fs.existsSync(file), 'no stored outcome for this scenario - run: node scripts/golden.cjs --update');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    const now = snapshotOf(SCENARIOS[name]());
    const diff = describeDifferences(stored, now, 6);
    if (diff.length) {
      assert.fail(
        'the sheet ends differently from its stored outcome:\n  - ' + diff.join('\n  - ') +
          '\nIf that is what the change is meant to do, run  node scripts/golden.cjs --update  and commit the changed files.'
      );
    }
  });
});

test('golden: every stored outcome belongs to a scenario (nothing is left over)', () => {
  const wanted = Object.keys(SCENARIOS).map((n) => slugOf(n) + '.json').sort();
  const found = fs.readdirSync(DIR).filter((f) => /\.json$/.test(f)).sort();
  assert.deepStrictEqual(found, wanted);
});

test('golden: the stored files are plain printable ASCII, one row per line, ending in a newline', () => {
  fs.readdirSync(DIR).filter((f) => /\.json$/.test(f)).forEach((f) => {
    const text = fs.readFileSync(path.join(DIR, f), 'utf8');
    for (let i = 0; i < text.length; i++) {
      const n = text.charCodeAt(i);
      assert.ok(n === 10 || (n >= 32 && n <= 126), f + ': character ' + n + ' at ' + i);
    }
    assert.ok(text.endsWith('}\n'), f + ' ends in a newline');
    assert.ok(text.indexOf('\r') < 0, f + ' has no carriage return');
  });
});
