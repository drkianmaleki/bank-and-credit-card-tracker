/**
 * =============================================================================
 * Schema.js  -  Set up / repair tab headers and Accounts data-validation
 * =============================================================================
 *
 * PURPOSE
 *   Makes the spreadsheet match the schema declared in Config.js, WITHOUT
 *   destroying existing data:
 *     - Balance / Transaction / Subscriptions: writes header rows only if the
 *       tab has no headers yet; otherwise verifies and reports differences.
 *     - Accounts: verifies headers, repairs legacy `active` -> `include` label,
 *       applies include checkboxes, header bold + filter.
 *     - All data tabs: header-row filter (column sort/filter controls).
 *
 * ENTRY POINT
 *   setupSchema() - safe to run repeatedly ("setup or repair"). Wired to
 *   Finance > Setup > Repair sheet (filters & dropdowns).
 * =============================================================================
 */

/** Menu entry point: set up or repair the schema, then report what happened. */
function setupSchema() {
  const messages = [];

  messages.push(ensureHeaders_(CONFIG.TABS.BALANCE, CONFIG.BALANCE_COLUMNS));
  const txRename = repairTransactionNicknameHeader_();
  if (txRename) messages.push(txRename);
  messages.push(ensureHeaders_(CONFIG.TABS.TRANSACTION, CONFIG.TRANSACTION_COLUMNS));
  messages.push(ensureHeaders_(CONFIG.TABS.SUBSCRIPTIONS, CONFIG.SUBSCRIPTIONS_COLUMNS));
  messages.push(repairAccountsSchema_());

  const seeded = seedConfigLists_();
  messages.push(
    seeded.length
      ? 'Config lists seeded: ' + seeded.join(', ') + ' (edit them in the Config tab).'
      : 'Config lists: all present.'
  );

  messages.push(applyDropdowns_());

  const nickRes = refreshTransactionNicknames_();
  messages.push(
    'Transaction nicknames: ' + nickRes.updated + ' row(s) refreshed from Accounts' +
      (nickRes.unmatched
        ? ', ' + nickRes.unmatched + ' row(s) had no matching account and were left as-is'
        : '') +
      '.'
  );
  messages.push(applyIncludeCheckboxes_());
  messages.push(applyDataTabFilters_());
  messages.push(styleDataTabHeaders_());

  SpreadsheetApp.getUi().alert('Setup / repair schema', messages.join('\n\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}

/**
 * Ensures a tab has the expected header row. Writes headers only when row 1 is
 * empty; otherwise compares and reports mismatches (never overwrites data).
 * @param {string} tabName
 * @param {!Array<string>} expected Ordered header labels.
 * @return {string} Human-readable status line.
 */
function ensureHeaders_(tabName, expected) {
  const sheet = getSheet_(tabName);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastCol = sheet.getLastColumn();
  const current =
    lastCol > 0 ? sheet.getRange(headerRow, 1, 1, lastCol).getValues()[0].map(String) : [];
  const hasAny = current.some(function (v) {
    return String(v).trim() !== '';
  });

  if (!hasAny) {
    sheet.getRange(headerRow, 1, 1, expected.length).setValues([expected]);
    formatHeaderRow_(sheet, expected.length);
    return tabName + ': headers created (' + expected.length + ' columns).';
  }

  const diffs = [];
  for (let i = 0; i < expected.length; i++) {
    const have = String(current[i] || '').trim();
    if (have !== expected[i]) {
      diffs.push('  col ' + (i + 1) + ': found "' + have + '", expected "' + expected[i] + '"');
    }
  }
  if (diffs.length === 0) {
    return tabName + ': headers OK.';
  }
  return tabName + ': headers differ from schema (left as-is):\n' + diffs.join('\n');
}

/**
 * Verifies Accounts headers, renames legacy `active` column label to `include`.
 * @return {string} Status line.
 */
function repairAccountsSchema_() {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const includeIdx = accountColIndex_('include');
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const headerCell = sheet.getRange(headerRow, includeIdx + 1);
  const headerText = String(headerCell.getValue()).trim();
  const renamed = headerText === 'active';
  if (renamed) {
    headerCell.setValue('include');
  }

  const expected = CONFIG.ACCOUNTS_COLUMNS.map(function (c) {
    return c.key;
  });
  const lastCol = sheet.getLastColumn();
  const current =
    lastCol > 0 ? sheet.getRange(headerRow, 1, 1, lastCol).getValues()[0].map(String) : [];

  const diffs = [];
  for (let i = 0; i < expected.length; i++) {
    const have = String(current[i] || '').trim();
    if (have !== expected[i]) {
      diffs.push('  col ' + (i + 1) + ': found "' + have + '", expected "' + expected[i] + '"');
    }
  }

  const parts = [];
  if (renamed) parts.push('Accounts: renamed column I header active -> include.');
  parts.push(
    diffs.length === 0
      ? 'Accounts: headers match schema.'
      : 'Accounts: headers DO NOT match schema (left as-is):\n' + diffs.join('\n')
  );
  return parts.join('\n');
}

/**
 * Renames the legacy Transaction header `account_name` to `nickname`.
 *
 * Same pattern as the Accounts `active` -> `include` rename: the column now
 * holds the Accounts nickname rather than the bank's own name, and the header
 * should say so. Position is unchanged, so existing rows and archive year sheets
 * still line up - only the label differs.
 *
 * @return {string} Status line, or '' if no rename was needed.
 */
function repairTransactionNicknameHeader_() {
  const idx = CONFIG.TRANSACTION_COLUMNS.indexOf('nickname');
  if (idx < 0) return '';
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const cell = sheet.getRange(CONFIG.SETTINGS.HEADER_ROW, idx + 1);
  if (String(cell.getValue()).trim() !== 'account_name') return '';
  cell.setValue('nickname');
  return 'Transaction: renamed header account_name -> nickname.';
}

/**
 * Applies dropdown data-validation to every column declared in
 * CONFIG.DROPDOWN_VALIDATIONS.
 * @return {string} Status line.
 */
function applyDropdowns_() {
  const firstDataRow = CONFIG.SETTINGS.HEADER_ROW + 1;
  const applied = [];

  CONFIG.DROPDOWN_VALIDATIONS.forEach(function (v) {
    let list;
    if (v.source === 'accounts') {
      list = getAccountNameList_();
    } else {
      list = getDropdownList_(v.list);
    }
    if (!list.length) {
      applied.push(
        '  ' +
          (v.list || v.source) +
          ' -> ' +
          v.tabKey +
          '.' +
          v.column +
          ': list empty - skipped.'
      );
      return;
    }
    const sheet = getSheet_(CONFIG.TABS[v.tabKey]);
    let numRows;
    if (v.tabKey === 'ACCOUNTS') {
      numRows = accountsTableEndRow_(sheet) - firstDataRow + 1;
    } else {
      numRows = sheet.getMaxRows() - firstDataRow + 1;
    }
    if (numRows <= 0) {
      applied.push('  ' + v.tabKey + '.' + v.column + ': no data rows - skipped.');
      return;
    }
    const colIndex = colIndexForTab_(v.tabKey, v.column);
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(list, true)
      .setAllowInvalid(false)
      .build();
    sheet.getRange(firstDataRow, colIndex + 1, numRows, 1).setDataValidation(rule);
    applied.push('  ' + (v.list || 'Accounts') + ' -> ' + v.tabKey + '.' + v.column + ' (' + list.length + ' options)');
  });

  return 'Dropdowns applied:\n' + applied.join('\n');
}

/**
 * Applies checkbox validation to Accounts.include (column I).
 * @return {string}
 */
function applyIncludeCheckboxes_() {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const col = accountColIndex_('include') + 1;
  const firstDataRow = CONFIG.SETTINGS.HEADER_ROW + 1;
  const lastRow = accountsTableEndRow_(sheet);
  const numRows = lastRow - firstDataRow + 1;
  if (numRows <= 0) return 'Accounts.include: no data rows - skipped.';

  const rule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
  sheet.getRange(firstDataRow, col, numRows, 1).setDataValidation(rule);
  return (
    'Accounts.include: checkbox validation applied through row ' +
    lastRow +
    ' (TRUE = show on Dashboard/Plots).'
  );
}

/**
 * Creates or refreshes header-row filters on all data tabs (sort/filter icons).
 * @return {string}
 */
function applyDataTabFilters_() {
  const lines = [];
  CONFIG.FILTERED_TABS.forEach(function (spec) {
    const sheet = getSheet_(CONFIG.TABS[spec.tabKey]);
    let lastRow;
    if (spec.tabKey === 'ACCOUNTS') {
      lastRow = accountsTableEndRow_(sheet);
    } else {
      lastRow = Math.max(sheet.getLastRow(), spec.headerRow);
    }
    const range = sheet.getRange(spec.headerRow, 1, lastRow - spec.headerRow + 1, spec.numCols);
    const existing = sheet.getFilter();
    if (existing) {
      existing.remove();
    }
    range.createFilter();
    sheet.setFrozenRows(spec.headerRow);
    lines.push('  ' + spec.tabKey + ': filter through row ' + lastRow);
  });
  return 'Column filters (sort buttons):\n' + lines.join('\n');
}

/**
 * Bold header rows on data tabs. Cell colors remain yours (conditional formatting).
 * @return {string}
 */
function styleDataTabHeaders_() {
  CONFIG.FILTERED_TABS.forEach(function (spec) {
    const sheet = getSheet_(CONFIG.TABS[spec.tabKey]);
    sheet.getRange(spec.headerRow, 1, 1, spec.numCols).setFontWeight('bold');
  });
  return 'Header rows: bold applied on all data tabs (apply matching CF color on Accounts row 1 yourself).';
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} numCols
 */
function formatHeaderRow_(sheet, numCols) {
  sheet.getRange(CONFIG.SETTINGS.HEADER_ROW, 1, 1, numCols).setFontWeight('bold');
  sheet.setFrozenRows(CONFIG.SETTINGS.HEADER_ROW);
}
