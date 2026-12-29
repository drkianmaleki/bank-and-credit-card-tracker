/**
 * =============================================================================
 * ConfigSheet.js  -  Reads the "Config" TAB (dropdown lists)
 * =============================================================================
 *
 * PURPOSE
 *   Reads user-editable dropdown lists from the Config tab (Types, Persons,
 *   Categories, Frequency, Status). Coloring is NOT handled here — you manage
 *   that with conditional formatting on the sheet.
 * =============================================================================
 */

/**
 * Reads a named dropdown list from the Config tab (e.g. "Types").
 * @param {string} name One of the keys in CONFIG.CONFIG_TAB.LISTS.
 * @return {!Array<string>} The non-empty list values, in order.
 */
function getDropdownList_(name) {
  const spec = CONFIG.CONFIG_TAB.LISTS[name];
  if (!spec) throw new Error('Unknown dropdown list: ' + name);
  const sheet = getSheet_(CONFIG.TABS.CONFIG);
  const lastRow = sheet.getLastRow();
  if (lastRow < spec.firstRow) return [];

  const values = sheet
    .getRange(spec.firstRow, spec.col, lastRow - spec.firstRow + 1, 1)
    .getValues();

  const list = [];
  for (let i = 0; i < values.length; i++) {
    const v = String(values[i][0]).trim();
    if (!v) break;
    list.push(v);
  }
  return list;
}

/**
 * Seeds dropdown lists defined in CONFIG.LIST_SEEDS when missing in the Config tab.
 * @return {!Array<string>} Names of lists that were seeded.
 */
function seedConfigLists_() {
  const sheet = getSheet_(CONFIG.TABS.CONFIG);
  const seeded = [];
  Object.keys(CONFIG.LIST_SEEDS || {}).forEach(function (name) {
    const spec = CONFIG.CONFIG_TAB.LISTS[name];
    if (!spec) return;
    const headerCell = sheet.getRange(spec.firstRow - 1, spec.col);
    if (String(headerCell.getValue()).trim() !== '') return;
    const values = CONFIG.LIST_SEEDS[name];
    headerCell.setValue(name).setFontWeight('bold');
    sheet
      .getRange(spec.firstRow, spec.col, values.length, 1)
      .setValues(values.map(function (v) {
        return [v];
      }));
    seeded.push(name);
  });
  return seeded;
}
