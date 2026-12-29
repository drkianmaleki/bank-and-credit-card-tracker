/**
 * =============================================================================
 * Dashboard.js  -  Build / refresh the Dashboard tab
 * =============================================================================
 *
 * PURPOSE
 *   Rebuilds the Dashboard from the Accounts tab for payment planning.
 *   Does NOT apply cell colors — use your own conditional formatting.
 *
 *   Manual (preserved on rebuild): min_payment, statement_balance, planned, extra, Budget
 *   From Accounts: bridge status, nickname (or " >>" + account_name; hyperlink
 *                 when link is set), person, type, limit (apr), balance,
 *                 institution, account_note
 *
 *   Bridge status (column A, far left on purpose - it is read before the number):
 *     ''      the bridge has current data for this account
 *     'M'     manual row, you maintain it by hand
 *     'Error' NOT updated: the Balance is a leftover, open the account yourself
 *   It is written as a small date formula, so it keeps judging itself. Leave
 *   the sheet un-updated for a couple of days and every bridge account turns to
 *   Error on its own. See Freshness.js for the rule and for bridgeStatusCell_(),
 *   which builds the cell; the Accounts tab shows the same one (bridge_status).
 *
 *   Summary above table (rows 1–3, labels in the Balance column, values in the
 *   Planned column beside it):
 *     Row 1: Budget | manual budget
 *     Row 2: Total Planned | = SUM(Planned)
 *     Row 3: Remaining | = Budget - Total Planned
 *
 *   Row 6 = headers, row 7+ = data.
 * =============================================================================
 */

/**
 * Rebuilds the Dashboard tab from the Accounts tab. Called by Finance > Update
 * everything and by Finance > Setup > Rebuild Dashboard.
 *
 * ORDER MATTERS, TWICE
 *   1. ensureDashboardLayout_() runs before anything reads the sheet by column
 *      position, so the positions the code expects and the real columns agree.
 *   2. Every row is built BEFORE the table is cleared. Between the clear and
 *      the write your manual entries exist only in memory, so nothing that
 *      depends on your data is allowed to run inside that window.
 *
 * @return {{rows: number, idsAssigned: !Array<!Object>, notUpdated: number, statusColumnAdded: boolean}}
 */
function buildDashboard_() {
  const sheet = getSheet_(CONFIG.TABS.DASHBOARD);
  const cfg = CONFIG.DASHBOARD;
  const cols = cfg.COLUMNS;
  const numCols = cols.length;

  const layout = ensureDashboardLayout_(sheet);

  const preserved = readExistingDashboardPlanning_();
  const loaded = readIncludedAccounts_();
  const accounts = loaded.accounts;
  const now = new Date();
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();

  let notUpdated = 0;
  const rows = accounts.map(function (acc) {
    const freshness = accountFreshness_(acc.account_id, acc.last_updated, now, tz);
    if (isNotUpdated_(freshness)) notUpdated++;
    return buildDashboardRow_(acc, preserved.byAccountId[acc.account_id] || {}, freshness, tz);
  });
  const headers = cols.map(function (c) {
    return c.header;
  });

  // ---- Everything is computed. From here on the table is rewritten.
  // ONE write for the whole table: the new rows, then blank rows over what was
  // there before. Clearing first and writing second would leave a moment in
  // which a failed write has wiped what you typed (Min payment, Statement
  // Balance, Planned, Extra) - and the next rebuild would find nothing to keep.
  // (found by crash.test.cjs)
  const rowsBefore = Math.max(0, sheet.getLastRow() - cfg.DATA_START_ROW + 1);
  const block = rows.slice();
  while (block.length < rowsBefore) block.push(new Array(numCols).fill(''));

  sheet.getRange(cfg.HEADER_ROW, 1, 1, numCols).setValues([headers]).setFontWeight('bold');

  if (block.length) {
    sheet.getRange(cfg.DATA_START_ROW, 1, block.length, numCols).setValues(block);
  }
  if (rows.length) {
    applyDashboardNicknameLinks_(sheet, accounts);
  }

  writeDashboardSummary_(sheet, preserved.budget, rows.length);
  hideDashboardJoinColumn_(sheet);
  sheet.setFrozenRows(cfg.HEADER_ROW);
  if (layout.inserted) refreshDashboardFilter_(sheet, rows.length);

  log_(
    'Dashboard rebuilt: ' + rows.length + ' account(s), ' + notUpdated + ' not updated' +
      (layout.inserted ? '; Bridge status column added' : '') + '.'
  );
  return {
    rows: rows.length,
    idsAssigned: loaded.idsAssigned,
    notUpdated: notUpdated,
    statusColumnAdded: layout.inserted,
  };
}

/**
 * One-time layout move: makes room for "Bridge status" at the far left.
 *
 * THE PROBLEM
 *   A rebuild finds your manual entries by column POSITION. Adding a column at
 *   the far left moves every position by one. If the code simply started
 *   writing the new layout over the old sheet, it would look for account_id one
 *   column to the right of where it really is, match nothing, and rewrite the
 *   table with every Min payment, Statement Balance, Planned and Extra blank -
 *   and the Budget gone.
 *
 * THE FIX
 *   Insert one REAL column A in the sheet, once. Sheets then moves everything
 *   together - values, formulas, your conditional formatting, the hidden id
 *   column, column widths - exactly as if you had used Insert > Column left by
 *   hand, and the positions in CONFIG.DASHBOARD match the sheet again.
 *
 * HOW IT KNOWS
 *   By where the "Nickname" header sits in the header row:
 *     column A  -> old layout: insert the column
 *     column B  -> already current: do nothing, so this is safe on every run
 *     anywhere else, or missing while the tab has content -> STOP. Guessing
 *     wrong here is what loses data, so it refuses and changes nothing.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Dashboard tab.
 * @return {{inserted: boolean}}
 */
function ensureDashboardLayout_(sheet) {
  const cfg = CONFIG.DASHBOARD;
  const numCols = cfg.COLUMNS.length;
  const nickIdx = dashboardColIndex_('nickname'); // 1 = column B in the current layout
  const nickHeader = cfg.COLUMNS[nickIdx].header;

  // A tab trimmed to fewer columns than the table needs is widened - but only
  // once the layout is known, so a refusal below really changes nothing.
  const widen = function () {
    const maxCols = sheet.getMaxColumns();
    if (maxCols < numCols) sheet.insertColumnsAfter(maxCols, numCols - maxCols);
  };

  const headers = sheet
    .getRange(cfg.HEADER_ROW, 1, 1, Math.min(sheet.getMaxColumns(), numCols))
    .getValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
  const foundIdx = headers.indexOf(nickHeader);

  if (foundIdx === nickIdx) {
    widen();
    return { inserted: false };
  }

  if (foundIdx === -1) {
    // A brand-new or emptied tab has nothing to move. Anything else means the
    // header row was edited and the two layouts can no longer be told apart.
    if (sheet.getLastRow() < cfg.HEADER_ROW) {
      widen();
      return { inserted: false };
    }
    throw new Error(
      'Dashboard row ' + cfg.HEADER_ROW + ' has no "' + nickHeader + '" header, so the ' +
        'script cannot tell which column layout this tab uses. Nothing was changed. Put "' +
        nickHeader + '" back above the nickname column and run this again.'
    );
  }

  if (foundIdx !== nickIdx - 1) {
    throw new Error(
      'Dashboard layout not recognised: "' + nickHeader + '" is in column ' +
        colLetter_(foundIdx) + ', expected ' + colLetter_(nickIdx - 1) + ' (old layout) or ' +
        colLetter_(nickIdx) + ' (current layout). Nothing was changed.'
    );
  }

  const frozenBefore = sheet.getFrozenColumns();
  sheet.insertColumnBefore(1);
  widen();
  // Keep frozen what was frozen before, plus the new column in front of it.
  if (frozenBefore > 0 && sheet.getFrozenColumns() === frozenBefore) {
    sheet.setFrozenColumns(frozenBefore + 1);
  }
  sheet.setColumnWidth(1, 95); // wide enough for the "Bridge status" header
  SpreadsheetApp.flush();

  log_('Dashboard: inserted the "Bridge status" column at the far left (one-time layout move).');
  return { inserted: true };
}

/**
 * After the one-time column insert, stretches the header filter over the new
 * far-left column. Only touches a filter that already exists - it never adds
 * one you did not have. Recreating a filter clears any filter choices that were
 * active; that happens this once.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Dashboard tab.
 * @param {number} numDataRows
 */
function refreshDashboardFilter_(sheet, numDataRows) {
  const existing = sheet.getFilter();
  if (!existing) return;
  const cfg = CONFIG.DASHBOARD;
  const lastRow = Math.max(existing.getRange().getLastRow(), cfg.HEADER_ROW + numDataRows);
  existing.remove();
  sheet
    .getRange(cfg.HEADER_ROW, 1, lastRow - cfg.HEADER_ROW + 1, cfg.COLUMNS.length)
    .createFilter();
}

/**
 * Writes the Budget / Total Planned / Remaining block above the table.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {*} budgetValue Preserved manual budget.
 * @param {number} numDataRows
 */
function writeDashboardSummary_(sheet, budgetValue, numDataRows) {
  const cfg = CONFIG.DASHBOARD;
  const s = cfg.SUMMARY;
  const valueCol = dashboardColIndex_(s.budget.valueColKey) + 1; // Planned column
  const labelCol = dashboardColIndex_(s.budget.labelColKey) + 1; // Balance column
  const lastDataRow = cfg.DATA_START_ROW + numDataRows - 1;
  const plannedLetter = colLetter_(dashboardColIndex_('planned'));

  sheet.getRange(s.budget.row, labelCol).setValue('Budget');
  sheet.getRange(s.budget.row, valueCol).setValue(budgetValue !== undefined && budgetValue !== null ? budgetValue : '');

  sheet.getRange(s.totalPlanned.row, labelCol).setValue('Total Planned');
  if (numDataRows > 0) {
    sheet
      .getRange(s.totalPlanned.row, valueCol)
      .setFormula(
        '=SUM(' + plannedLetter + cfg.DATA_START_ROW + ':' + plannedLetter + lastDataRow + ')'
      );
  } else {
    sheet.getRange(s.totalPlanned.row, valueCol).clearContent();
  }

  sheet.getRange(s.remaining.row, labelCol).setValue('Remaining');
  const budgetCell = plannedLetter + s.remaining.budgetValueRow;
  const totalCell = plannedLetter + s.remaining.totalValueRow;
  sheet.getRange(s.remaining.row, valueCol).setFormula('=' + budgetCell + '-' + totalCell);

  // Money format on the three summary value cells.
  sheet.getRange(s.budget.row, valueCol, 3, 1).setNumberFormat('$#,##0.00');
}

/**
 * Reads planning values from the current Dashboard so rebuild does not wipe them.
 * @return {{budget: *, byAccountId: !Object<string, !Object>}}
 */
function readExistingDashboardPlanning_() {
  const sheet = getSheet_(CONFIG.TABS.DASHBOARD);
  const cfg = CONFIG.DASHBOARD;
  const s = cfg.SUMMARY;
  const valueCol = dashboardColIndex_(s.budget.valueColKey) + 1;
  const budget = sheet.getRange(s.budget.row, valueCol).getValue();

  const lastRow = sheet.getLastRow();
  const byAccountId = {};
  if (lastRow < cfg.DATA_START_ROW) return { budget: budget, byAccountId: byAccountId };

  const idIdx = dashboardColIndex_('account_id');
  const minIdx = dashboardColIndex_('min_payment');
  const plannedIdx = dashboardColIndex_('planned');
  const extraIdx = dashboardColIndex_('extra');
  const stmtIdx = dashboardColIndex_('statement_balance');
  const numCols = cfg.COLUMNS.length;

  const values = sheet.getRange(cfg.DATA_START_ROW, 1, lastRow - cfg.DATA_START_ROW + 1, numCols).getValues();
  values.forEach(function (row) {
    const id = String(row[idIdx] || '').trim();
    if (!id) return;
    byAccountId[id] = {
      min_payment: row[minIdx],
      planned: row[plannedIdx],
      extra: row[extraIdx],
      statement_balance: row[stmtIdx],
    };
  });
  return { budget: budget, byAccountId: byAccountId };
}

/**
 * Builds one Dashboard row for an account.
 * @param {!Object} acc
 * @param {!Object} kept Preserved planning values for this account.
 * @param {{state: string, lastUpdated: ?Date}} freshness From accountFreshness_().
 * @param {string} tz Spreadsheet timezone.
 * @return {!Array<*>}
 */
function buildDashboardRow_(acc, kept, freshness, tz) {
  const row = new Array(CONFIG.DASHBOARD.COLUMNS.length).fill('');
  row[dashboardColIndex_('bridge_status')] = bridgeStatusCell_(freshness, tz);
  row[dashboardColIndex_('nickname')] = dashboardNickname_(acc);
  row[dashboardColIndex_('person')] = acc.person || '';
  row[dashboardColIndex_('type')] = acc.type || '';
  row[dashboardColIndex_('limit_apr')] = formatLimitApr_(acc.credit_limit, acc.apr);
  row[dashboardColIndex_('min_payment')] = kept.min_payment || '';
  row[dashboardColIndex_('statement_balance')] = kept.statement_balance || '';
  row[dashboardColIndex_('balance')] =
    acc.balance !== undefined && acc.balance !== null ? acc.balance : '';
  row[dashboardColIndex_('planned')] = kept.planned || '';
  row[dashboardColIndex_('institution')] = acc.institution || '';
  row[dashboardColIndex_('account_id')] = acc.account_id;
  row[dashboardColIndex_('account_note')] = acc.account_note || '';
  row[dashboardColIndex_('extra')] = kept.extra || '';
  return row;
}

/**
 * Sets clickable hyperlinks on Dashboard nickname cells when the Accounts row
 * has a link URL. Accounts nicknames stay plain text.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<!Object>} accounts
 */
function applyDashboardNicknameLinks_(sheet, accounts) {
  const nickCol = dashboardColIndex_('nickname') + 1;
  const startRow = CONFIG.DASHBOARD.DATA_START_ROW;

  accounts.forEach(function (acc, i) {
    const display = dashboardNickname_(acc);
    if (!display) return;

    const cell = sheet.getRange(startRow + i, nickCol);
    const linkRaw = String(acc.link || '').trim();
    if (!linkRaw) {
      cell.setValue(display);
      return;
    }
    cell.setRichTextValue(
      SpreadsheetApp.newRichTextValue().setText(display).setLinkUrl(normalizeUrl_(linkRaw)).build()
    );
  });
}

/** Hides the account_id join column. */
function hideDashboardJoinColumn_(sheet) {
  sheet.hideColumns(dashboardColIndex_('account_id') + 1);
}

/**
 * Returns 0-based column index for a Dashboard column key.
 * @param {string} key
 * @return {number}
 */
function dashboardColIndex_(key) {
  for (let i = 0; i < CONFIG.DASHBOARD.COLUMNS.length; i++) {
    if (CONFIG.DASHBOARD.COLUMNS[i].key === key) return i;
  }
  throw new Error('Unknown Dashboard column: ' + key);
}

/**
 * Converts 0-based column index to A1 letter(s).
 * @param {number} index 0-based.
 * @return {string}
 */
function colLetter_(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
