'use strict';
/**
 * The pretend spreadsheet (scripts/fake-apps-script.cjs) must be AT LEAST as
 * strict as Google Sheets in the ways the code can trip.
 *
 * WHY THIS IS TESTED
 *   Every other test runs on the pretend spreadsheet. If it were loose - if it
 *   quietly accepted a request that Sheets refuses - a bug could pass every
 *   test and then fail on your real sheet during an update. Each rule below is
 *   a way the pretend sheet says "no" where Sheets says "no". If someone
 *   loosens the pretend sheet, these tests fail and say which rule went.
 *
 * WHAT IS NOT PRETENDED
 *   Formulas are stored as text and never worked out, and A1 notation ("A1:B2")
 *   is refused outright, so code that starts using either fails loudly here
 *   instead of passing on a guess. TESTING.md lists what only the real sheet
 *   can show.
 */

const assert = require('assert');
const { suite, makeEnv, same } = require('../harness.cjs');

const test = suite('fake-spreadsheet');

/** A small sheet: header + two rows, 4 rows and 3 columns in total. */
function smallSheet() {
  const env = makeEnv();
  const sheet = env.fake.addSheet('Scratch', [['a', 'b', 'c'], [1, 2, 3], [4, 5, 6]], { maxRows: 4, maxCols: 3 });
  return { env, sheet };
}

test('a range must have at least one row and one column, and lie inside the sheet', () => {
  const { sheet } = smallSheet();
  const refused = [
    [0, 1, 1, 1], [1, 0, 1, 1], [-1, 1, 1, 1], [1, 1, 0, 1], [1, 1, 1, 0], [1, 1, -2, 1],
    [4, 1, 2, 1], [1, 3, 1, 2], [5, 1, 1, 1], [1, 4, 1, 1], [1, 1, 5, 1], [1, 1, 1, 4],
  ];
  refused.forEach((a) => assert.throws(() => sheet.getRange(a[0], a[1], a[2], a[3]), /outside the dimensions/, 'getRange(' + a.join(', ') + ')'));
  // The edges themselves are fine.
  assert.doesNotThrow(() => sheet.getRange(1, 1, 4, 3));
  assert.doesNotThrow(() => sheet.getRange(4, 3));
  same(sheet.getRange(2, 1, 1, 3).getValues(), [[1, 2, 3]]);
});

test('A1 notation is not pretended: code that starts using it fails here instead of passing on a guess', () => {
  const { sheet } = smallSheet();
  assert.throws(() => sheet.getRange('A1:B2'), /A1 notation is not modelled/);
});

test('writing a block whose size differs from the range is refused, never trimmed or padded', () => {
  const { sheet } = smallSheet();
  const range = sheet.getRange(2, 1, 2, 2);
  assert.throws(() => range.setValues([[1, 2]]), /number of rows in the data does not match/);
  assert.throws(() => range.setValues([[1, 2], [3, 4], [5, 6]]), /number of rows in the data does not match/);
  assert.throws(() => range.setValues([[1, 2], [3]]), /number of columns in the data does not match/);
  assert.throws(() => range.setValues([[1, 2, 3], [4, 5, 6]]), /number of columns in the data does not match/);
  same(sheet.getRange(2, 1, 2, 3).getValues(), [[1, 2, 3], [4, 5, 6]], 'a refused write changed nothing');
});

test('adding rows or columns needs a count of at least 1 and a place inside the sheet; removing rows needs a count too', () => {
  const { sheet } = smallSheet();
  [0, -1, NaN, undefined, null].forEach((n) => {
    assert.throws(() => sheet.insertRowsAfter(4, n), /must be at least 1/, 'insertRowsAfter(4, ' + n + ')');
    assert.throws(() => sheet.insertColumnsAfter(3, n), /must be at least 1/, 'insertColumnsAfter(3, ' + n + ')');
    assert.throws(() => sheet.deleteRows(2, n), /must be at least 1/, 'deleteRows(2, ' + n + ')');
  });
  assert.throws(() => sheet.insertRowsAfter(9, 1), /outside the dimensions/, 'after a row that is not there');
  assert.throws(() => sheet.insertRowsAfter(-1, 1), /outside the dimensions/);
  assert.throws(() => sheet.insertColumnsAfter(7, 1), /outside the dimensions/);
  assert.strictEqual(sheet.getMaxRows(), 4, 'refused requests changed nothing');
  assert.strictEqual(sheet.getMaxColumns(), 3);

  sheet.insertRowsAfter(4, 2);
  sheet.insertColumnsAfter(3, 1);
  assert.strictEqual(sheet.getMaxRows(), 6);
  assert.strictEqual(sheet.getMaxColumns(), 4);
  assert.doesNotThrow(() => sheet.getRange(6, 4), 'the new space can be written to');
});

test('a write below the last row of the sheet is refused until the rows are added (the code must make room first)', () => {
  const { sheet } = smallSheet();
  assert.throws(() => sheet.getRange(5, 1, 1, 3).setValues([[7, 8, 9]]), /outside the dimensions/);
  sheet.insertRowsAfter(sheet.getMaxRows(), 1);
  assert.doesNotThrow(() => sheet.getRange(5, 1, 1, 3).setValues([[7, 8, 9]]));
  same(sheet.getRange(5, 1, 1, 3).getValues(), [[7, 8, 9]]);
});
