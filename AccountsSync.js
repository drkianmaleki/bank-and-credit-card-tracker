/**
 * =============================================================================
 * AccountsSync.js  -  Upsert accounts (automatic) + account id maintenance
 * =============================================================================
 *
 * PURPOSE
 *   Keeps the `Accounts` tab in sync with SimpleFIN while fully preserving
 *   user-entered data. Manual rows are typed directly in the sheet; missing
 *   account_id values are auto-assigned as `manual-####` by ensureAccountIds_()
 *   (on sync, Dashboard rebuild, Plots, and Subscriptions dropdown refresh).
 *
 * INVARIANTS
 *   1. Sync NEVER writes to a manual column (except account_id on rows that
 *      had no id — those rows are treated as new manual rows).
 *   2. Sync NEVER modifies automatic columns on `manual-*` rows.
 *   3. Automatic rows are matched by account_id from SimpleFIN.
 *   4. `bridge_status` (column M) is the one column filled on EVERY row, manual
 *      rows included ("M"). It has exactly one writer,
 *      writeAccountsBridgeStatus_(), which always covers the whole tab.
 *
 * COLUMN LAYOUT
 *   Columns are found by POSITION (CONFIG.ACCOUNTS_COLUMNS), and account_id is
 *   the last one. ensureAccountsLayout_() verifies the layout - and performed
 *   the one-time `bridge_status` column insert - before anything reads the tab.
 *   It is called from getSheet_() in Utils.js, the one door to this tab.
 * =============================================================================
 */

/**
 * What happened to the Accounts layout during THIS run. Apps Script starts
 * every run (menu click, trigger) with fresh globals, so this never carries
 * over from one run to the next; it only lets a dialog mention the one-time
 * column insert in the run that performed it.
 */
const ACCOUNTS_LAYOUT_RUN_ = { statusColumnAdded: false };

/**
 * One-time layout move: makes room for `bridge_status` between account_name
 * and last_updated. Called from getSheet_() on every access to the Accounts
 * tab; once the move is done it only reads the header row and returns.
 *
 * THE PROBLEM
 *   Every function finds the Accounts columns by POSITION, and account_id - the
 *   key every tab joins on - sits to the RIGHT of the new column. If the code
 *   simply started using the new positions on the old sheet, it would look for
 *   account_id one column too far right, find nothing, decide that no row has
 *   an id, and relabel every account "manual-####". The next Dashboard rebuild
 *   would then match no account and lose every Min payment, Statement Balance,
 *   Planned and Extra entry. (Confirmed in simulation on 1 Dec 2026, before
 *   this was written.)
 *
 * THE FIX
 *   Insert one REAL column in the sheet, once. Sheets then moves everything to
 *   its right together - values, number formats, your conditional formatting,
 *   the header filter - exactly as if you had used Insert > Column by hand,
 *   and the positions in CONFIG.ACCOUNTS_COLUMNS match the sheet again.
 *
 * HOW IT KNOWS
 *   By the three headers around the insertion point (row 1):
 *     M last_updated  | N account_id                    old layout -> insert
 *     M bridge_status | N last_updated | O account_id   current    -> nothing
 *     M (empty)       | N last_updated | O account_id   an earlier run stopped
 *                       between the insert and the header -> finish it, and
 *                       never insert twice
 *     anything else   -> STOP. Guessing wrong here is what relabels every
 *                        account, so it refuses and changes nothing.
 *   A tab with no content at all has nothing to move.
 *
 * ROLLING BACK
 *   Code older than this change expects account_id in column N. Before running
 *   such code again, delete column M (bridge_status) on the Accounts tab.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Accounts tab.
 * @return {{inserted: boolean}}
 */
function ensureAccountsLayout_(sheet) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const cols = CONFIG.ACCOUNTS_COLUMNS;
  const numCols = cols.length;
  const statusIdx = accountColIndex_('bridge_status');
  const updatedIdx = accountColIndex_('last_updated');
  const idIdx = accountColIndex_('account_id');
  if (updatedIdx !== statusIdx + 1 || idIdx !== statusIdx + 2 || idIdx !== numCols - 1) {
    throw new Error(
      'CONFIG.ACCOUNTS_COLUMNS no longer ends with bridge_status, last_updated, account_id. ' +
        'Update ensureAccountsLayout_() before changing the Accounts columns.'
    );
  }

  // A tab with no content has nothing to move.
  if (sheet.getLastRow() < headerRow) return { inserted: false };

  const headers = sheet
    .getRange(headerRow, 1, 1, Math.min(sheet.getMaxColumns(), numCols))
    .getValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
  while (headers.length < numCols) headers.push('');

  const STATUS = cols[statusIdx].key;
  const UPDATED = cols[updatedIdx].key;
  const ID = cols[idIdx].key;

  const moved = headers[updatedIdx] === UPDATED && headers[idIdx] === ID;
  if (moved && headers[statusIdx] === STATUS) return { inserted: false };

  const oldLayout = headers[statusIdx] === UPDATED && headers[updatedIdx] === ID;
  const headerMissing = moved && headers[statusIdx] === '';
  if (!oldLayout && !headerMissing) {
    throw new Error(
      'Accounts layout not recognised. Row ' + headerRow + ' should have "' + UPDATED +
        '" in column ' + colLetter_(statusIdx) + ' and "' + ID + '" in ' + colLetter_(updatedIdx) +
        ' (old layout), or "' + STATUS + '", "' + UPDATED + '", "' + ID + '" in ' +
        colLetter_(statusIdx) + ', ' + colLetter_(updatedIdx) + ', ' + colLetter_(idIdx) +
        ' (current layout). Found "' + headers[statusIdx] + '", "' + headers[updatedIdx] +
        '", "' + headers[idIdx] + '". Nothing was changed. Put those headers back and run this again.'
    );
  }

  const statusCol = statusIdx + 1;
  if (oldLayout) {
    // After account_name: the new column is M and takes account_name's look.
    sheet.insertColumnAfter(statusIdx);
  }
  // The header first: from here on the tab is in the current layout, whatever
  // happens next.
  sheet.getRange(headerRow, statusCol).setValue(STATUS);
  SpreadsheetApp.flush();

  // The status cells hold formulas. In a cell formatted as plain text a formula
  // shows as its own text instead of its result, so the column is put on the
  // automatic format BEFORE anything is written into it. Looks only: a failure
  // here must not stop the run.
  try {
    const maxRows = sheet.getMaxRows();
    if (maxRows > headerRow) {
      sheet.getRange(headerRow + 1, statusCol, maxRows - headerRow, 1).setNumberFormat('General');
    }
    sheet.getRange(headerRow, statusCol).setFontWeight('bold');
    sheet.setColumnWidth(statusCol, 110); // room for the header and its filter button
  } catch (e) {
    log_('Accounts: could not format the new column (continuing): ' + (e && e.message ? e.message : e));
  }

  stretchAccountsFilter_(sheet);

  // Every existing row gets its status now, so the column never sits empty: an
  // empty cell in this column means "current data".
  writeAccountsBridgeStatus_(sheet, new Date());

  ACCOUNTS_LAYOUT_RUN_.statusColumnAdded = true;
  log_(
    'Accounts: added the "' + STATUS + '" column at ' + colLetter_(statusIdx) +
      ' (one-time layout move); ' + UPDATED + ' and ' + ID + ' moved one step right.'
  );
  try {
    toast_('"' + STATUS + '" column added to the Accounts tab (column ' + colLetter_(statusIdx) + ').');
  } catch (e) {
    // No user interface to show a toast in (the monthly trigger). The log has it.
  }
  return { inserted: true };
}

/**
 * Makes sure the header filter spans every Accounts column.
 *
 * Sheets extends a filter by itself when a column is inserted inside it, so
 * normally this does nothing. It matters if that ever does not happen: a filter
 * that stops short of account_id would sort the rows WITHOUT their ids, and
 * every balance would end up under the wrong account. Only touches a filter
 * that already exists; recreating it clears any filter choices that were active.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Accounts tab.
 */
function stretchAccountsFilter_(sheet) {
  const existing = sheet.getFilter();
  if (!existing) return;
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const range = existing.getRange();
  if (range.getLastColumn() >= numCols) return;

  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = Math.max(range.getLastRow(), headerRow);
  existing.remove();
  sheet.getRange(headerRow, 1, lastRow - headerRow + 1, numCols).createFilter();
  log_('Accounts: header filter stretched to cover all ' + numCols + ' columns.');
}

/**
 * Rewrites Accounts.bridge_status for EVERY row, from that row's own account_id
 * and last_updated. It is the same cell the Dashboard shows - '' / 'M' /
 * 'Error', as a self-judging date formula (bridgeStatusCell_ in Freshness.js).
 *
 * THE ONLY WRITER of that column, and it always covers the whole tab rather
 * than just the accounts a bridge returned: a row the bridges did NOT return
 * (removed bridge, dropped account) is exactly the row that must not be left
 * looking fine. Rows you unticked in `include` get a status too. Rows without
 * an account_id are left empty.
 *
 * Called after the one-time column insert, at the end of every syncAccounts_(),
 * and when ensureAccountIds_() has just given a new manual row its id.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Accounts tab. Passed in, so
 *     this never goes back through getSheet_() and its layout check.
 * @param {!Date} now
 * @return {{rows: number, notUpdated: number}} Accounts given a status, and how
 *     many of them are not updated.
 */
function writeAccountsBridgeStatus_(sheet, now) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return { rows: 0, notUpdated: 0 };

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const idIdx = accountColIndex_('account_id');
  const updatedIdx = accountColIndex_('last_updated');
  const statusIdx = accountColIndex_('bridge_status');
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();

  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
  let rows = 0;
  let notUpdated = 0;
  const cells = values.map(function (row) {
    const id = String(row[idIdx] || '').trim();
    if (!id) return [''];
    const freshness = accountFreshness_(id, row[updatedIdx], now, tz);
    rows++;
    if (isNotUpdated_(freshness)) notUpdated++;
    return [bridgeStatusCell_(freshness, tz)];
  });

  sheet.getRange(headerRow + 1, statusIdx + 1, cells.length, 1).setValues(cells);
  return { rows: rows, notUpdated: notUpdated };
}

/**
 * Adds the one-time "column added" sentence to a dialog text when THIS run
 * performed the Accounts layout move. Otherwise returns the text unchanged.
 * @param {string} text
 * @return {string}
 */
function withAccountsLayoutNote_(text) {
  if (!ACCOUNTS_LAYOUT_RUN_.statusColumnAdded) return text;
  return (
    text +
    '\n\nOne-time change: the "bridge_status" column was added to the Accounts tab (column ' +
    colLetter_(accountColIndex_('bridge_status')) +
    '), and last_updated and account_id moved one step to the right.'
  );
}

/**
 * Assigns manual-#### ids to Accounts rows that have data but no account_id.
 * @return {{assigned: !Array<{row: number, id: string, label: string}>}}
 */
function ensureAccountIds_() {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  const assigned = [];
  if (lastRow <= headerRow) return { assigned: assigned };

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const idIdx = accountColIndex_('account_id');
  const includeIdx = accountColIndex_('include');
  const updatedIdx = accountColIndex_('last_updated');
  const nickIdx = accountColIndex_('nickname');
  const nameIdx = accountColIndex_('account_name');

  for (let row = headerRow + 1; row <= lastRow; row++) {
    const id = String(sheet.getRange(row, idIdx + 1).getValue()).trim();
    if (id) continue;

    const rowValues = sheet.getRange(row, 1, 1, numCols).getValues()[0];
    if (!isAccountsDataRow_(rowValues)) continue;

    const newId = generateNextManualId_();
    sheet.getRange(row, idIdx + 1).setValue(newId);

    if (rowValues[includeIdx] === '' || rowValues[includeIdx] === null) {
      sheet.getRange(row, includeIdx + 1).setValue(true);
    }
    if (!rowValues[updatedIdx]) {
      sheet.getRange(row, updatedIdx + 1).setValue(new Date());
    }

    const label =
      String(rowValues[nickIdx] || rowValues[nameIdx] || '').trim() || newId;
    assigned.push({ row: row, id: newId, label: label });
    log_('Assigned ' + newId + ' to Accounts row ' + row + ' ("' + label + '").');
  }

  // A row that just got its id has no status yet ("M" for a manual row).
  if (assigned.length) writeAccountsBridgeStatus_(sheet, new Date());

  return { assigned: assigned };
}

/**
 * @param {!Array<*>} rowValues Full Accounts row.
 * @return {boolean}
 */
function accountsRowHasData_(rowValues) {
  const idIdx = accountColIndex_('account_id');
  if (String(rowValues[idIdx] || '').trim() !== '') return true;
  return isAccountsDataRow_(rowValues);
}

/**
 * Last Accounts row that has an account_id or manual data (bottom of occupied range).
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {number} 1-based row index; HEADER_ROW if empty.
 */
function accountsLastOccupiedRow_(sheet) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const sheetLast = sheet.getLastRow();
  if (sheetLast <= headerRow) return headerRow;

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, sheetLast - headerRow, numCols).getValues();
  let last = headerRow;
  values.forEach(function (row, i) {
    if (accountsRowHasData_(row)) last = headerRow + 1 + i;
  });
  return last;
}

/**
 * Where new sync rows go: the first row, scanning from the top, that starts a
 * run of at least `needed` EMPTY rows - room for every new row at once.
 *
 * WHY "A RUN OF EMPTY ROWS" AND NOT "THE FIRST EMPTY ROW"
 *   New accounts are written as ONE block. Until 2 Dec 2026 that block started
 *   at the first empty row, whatever came after it. With an empty row INSIDE
 *   the list (a row cleared instead of deleted, a cut and paste) and two or
 *   more new accounts, the block ran on over the rows below the gap and
 *   replaced them - nicknames, notes and all - with no error. (Confirmed in
 *   simulation on 1 Dec 2026: three new accounts wiped two existing rows.)
 *   A gap too small for the block is now skipped.
 *
 *   Scanning from the top, rather than taking the sheet's last row, is kept on
 *   purpose: the `include` checkboxes reach far below the data, and a stray
 *   row far down must not drag new accounts down there.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number=} needed How many rows are about to be written (default 1).
 * @return {number} 1-based row index.
 */
function accountsFirstEmptyRow_(sheet, needed) {
  const room = Math.max(1, needed || 1);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const sheetLast = sheet.getLastRow();
  if (sheetLast <= headerRow) return headerRow + 1;

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, sheetLast - headerRow, numCols).getValues();
  let runStart = -1; // index of the first row of the current run of empty rows
  for (let i = 0; i < values.length; i++) {
    if (accountsRowHasData_(values[i])) {
      runStart = -1;
      continue;
    }
    if (runStart < 0) runStart = i;
    if (i - runStart + 1 >= room) return headerRow + 1 + runStart;
  }
  // A run that reaches the sheet's last row with content goes on below it:
  // everything further down is empty too.
  return headerRow + 1 + (runStart < 0 ? values.length : runStart);
}

/**
 * Last row for Accounts filters, checkboxes, and dropdowns (data + padding).
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {number}
 */
function accountsTableEndRow_(sheet) {
  const padding = CONFIG.SETTINGS.ACCOUNTS_TABLE_PADDING_ROWS;
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  return Math.max(accountsLastOccupiedRow_(sheet) + padding, headerRow + padding);
}

/**
 * @param {!Array<*>} rowValues Full Accounts row.
 * @return {boolean}
 */
function isAccountsDataRow_(rowValues) {
  const keys = ['nickname', 'account_name', 'type', 'person', 'category', 'account_note', 'apr'];
  for (let i = 0; i < keys.length; i++) {
    const idx = accountColIndex_(keys[i]);
    if (String(rowValues[idx] || '').trim() !== '') return true;
  }
  return toNumber_(rowValues[accountColIndex_('balance')]) !== '';
}

/**
 * Reads active Accounts with include=TRUE, after ensuring every data row has an id.
 * @return {{accounts: !Array<!Object>, idsAssigned: !Array<{row: number, id: string, label: string}>}}
 */
function readIncludedAccounts_() {
  const idRes = ensureAccountIds_();
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  const accounts = [];
  if (lastRow <= headerRow) return { accounts: accounts, idsAssigned: idRes.assigned };

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  values.forEach(function (row) {
    const acc = {};
    CONFIG.ACCOUNTS_COLUMNS.forEach(function (col) {
      acc[col.key] = row[col.index];
    });
    const id = String(acc.account_id || '').trim();
    if (!id) return;
    if (!isAccountIncluded_(acc.include)) return;
    acc.account_id = id;
    accounts.push(acc);
  });

  accounts.sort(function (a, b) {
    const t = String(a.type || '').localeCompare(String(b.type || ''));
    if (t !== 0) return t;
    const p = String(a.person || '').localeCompare(String(b.person || ''));
    if (p !== 0) return p;
    const aName = String(a.nickname || a.account_name || '');
    const bName = String(b.nickname || b.account_name || '');
    return aName.localeCompare(bName);
  });

  return { accounts: accounts, idsAssigned: idRes.assigned };
}

/**
 * Accounts with include checkbox strictly TRUE — for Plots only (not legacy text).
 * @return {{accounts: !Array<!Object>, idsAssigned: !Array<{row: number, id: string, label: string}>}}
 */
function readPlotsAccounts_() {
  const idRes = ensureAccountIds_();
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  const accounts = [];
  if (lastRow <= headerRow) return { accounts: accounts, idsAssigned: idRes.assigned };

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  values.forEach(function (row) {
    const acc = {};
    CONFIG.ACCOUNTS_COLUMNS.forEach(function (col) {
      acc[col.key] = row[col.index];
    });
    const id = String(acc.account_id || '').trim();
    if (!id) return;
    if (acc.include !== true) return;
    acc.account_id = id;
    accounts.push(acc);
  });

  accounts.sort(function (a, b) {
    const t = String(a.type || '').localeCompare(String(b.type || ''));
    if (t !== 0) return t;
    const p = String(a.person || '').localeCompare(String(b.person || ''));
    if (p !== 0) return p;
    const aName = String(a.nickname || a.account_name || '');
    const bName = String(b.nickname || b.account_name || '');
    return aName.localeCompare(bName);
  });

  return { accounts: accounts, idsAssigned: idRes.assigned };
}

/**
 * Maps every Accounts row's account_id to its display name, for tabs that store
 * a readable label alongside the id (currently Transaction.nickname).
 *
 * Reads ALL rows, not just include=TRUE: a transaction can belong to an account
 * you have unticked, and it still needs a name. Uses dashboardNickname_() so the
 * label matches the Dashboard and Plots exactly - nickname, or " >>account_name"
 * when no nickname is set, which makes un-nicknamed accounts obvious.
 *
 * @return {!Object<string, string>} account_id -> display name.
 */
function accountNicknamesById_() {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow <= headerRow) return map;

  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
  const idIdx = accountColIndex_('account_id');
  const nickIdx = accountColIndex_('nickname');
  const nameIdx = accountColIndex_('account_name');

  values.forEach(function (row) {
    const id = String(row[idIdx] || '').trim();
    if (!id) return;
    const label = dashboardNickname_({ nickname: row[nickIdx], account_name: row[nameIdx] });
    if (label) map[id] = label;
  });
  return map;
}

/**
 * @param {!Array<{row: number, id: string, label: string}>} assigned
 * @return {string} Extra alert text, or ''.
 */
function formatAssignedAccountIds_(assigned) {
  if (!assigned || !assigned.length) return '';
  return (
    '\n\nAssigned account id(s) to new manual row(s):\n' +
    assigned
      .map(function (a) {
        return '  Row ' + a.row + ': ' + a.id + ' ("' + a.label + '")';
      })
      .join('\n')
  );
}

/**
 * Upserts automatic account rows from a normalized SimpleFIN payload, then
 * rewrites bridge_status for every row (writeAccountsBridgeStatus_).
 *
 * Also reports what it saw change in the LIST of accounts, for
 * AccountChecks.js: the ids it had never seen (new rows), and every account
 * whose bank name differs from the one in the sheet - noticed here because
 * this is the moment the old name is overwritten.
 *
 * @param {!Array<!Object>} normalizedAccounts
 * @return {{
 *   updated: number, added: number,
 *   addedIds: !Array<string>,
 *   renamed: !Array<{account_id: string, from: string, to: string}>
 * }}
 */
function syncAccounts_(normalizedAccounts) {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;

  const idIdx = accountColIndex_('account_id');
  const balIdx = accountColIndex_('balance');
  const updatedIdx = accountColIndex_('last_updated');
  const creditIdx = accountColIndex_('credit_limit');
  // balance | institution | account_name are written as ONE block of three.
  // last_updated is written on its own: bridge_status sits between them, and
  // that column has a single writer (writeAccountsBridgeStatus_, at the end).
  if (
    accountColIndex_('institution') !== balIdx + 1 ||
    accountColIndex_('account_name') !== balIdx + 2
  ) {
    throw new Error('Accounts automatic columns are not contiguous; update syncAccounts_.');
  }

  const nameIdx = accountColIndex_('account_name');
  const lastRow = sheet.getLastRow();
  const idToRow = {};
  const nameById = {}; // the bank's name each row holds BEFORE this sync
  if (lastRow > headerRow) {
    const block = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
    block.forEach(function (r, i) {
      const id = String(r[idIdx] || '').trim();
      if (!id) return;
      idToRow[id] = headerRow + 1 + i;
      nameById[id] = String(r[nameIdx] || '').trim();
    });
  }

  let updated = 0;
  const appends = [];
  const addedIds = [];
  const renamed = [];
  normalizedAccounts.forEach(function (a) {
    const autoBlock = [a.balance, a.institution, a.account_name];
    const existingRow = idToRow[a.account_id];
    if (existingRow) {
      const was = nameById[a.account_id];
      const is = String(a.account_name || '').trim();
      if (was && is && was !== is) renamed.push({ account_id: a.account_id, from: was, to: is });
      sheet.getRange(existingRow, balIdx + 1, 1, autoBlock.length).setValues([autoBlock]);
      sheet.getRange(existingRow, updatedIdx + 1).setValue(a.last_updated);
      if (a.credit_limit !== '' && a.credit_limit !== null && a.credit_limit !== undefined) {
        sheet.getRange(existingRow, creditIdx + 1).setValue(a.credit_limit);
      }
      updated++;
    } else {
      const full = new Array(numCols).fill('');
      full[balIdx] = a.balance;
      full[balIdx + 1] = a.institution;
      full[balIdx + 2] = a.account_name;
      full[updatedIdx] = a.last_updated;
      if (a.credit_limit !== '' && a.credit_limit !== null && a.credit_limit !== undefined) {
        full[creditIdx] = a.credit_limit;
      }
      full[idIdx] = a.account_id;
      full[accountColIndex_('include')] = true;
      appends.push(full);
      addedIds.push(a.account_id);
    }
  });

  if (appends.length) {
    // Room for ALL of them: a block must never run over existing rows.
    const startRow = accountsFirstEmptyRow_(sheet, appends.length);
    sheet.getRange(startRow, 1, appends.length, numCols).setValues(appends);
    refreshAccountsFilter_(sheet, startRow + appends.length - 1);
  }

  // Every row's status, from the dates now in the sheet - including the rows
  // no bridge returned this time, which are exactly the ones that go stale.
  writeAccountsBridgeStatus_(sheet, new Date());
  return { updated: updated, added: appends.length, addedIds: addedIds, renamed: renamed };
}

/**
 * Keeps the Accounts column filter covering data rows (not the whole sheet).
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} throughRow Last row that now has data.
 */
function refreshAccountsFilter_(sheet, throughRow) {
  const padding = CONFIG.SETTINGS.ACCOUNTS_TABLE_PADDING_ROWS;
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const lastRow = Math.max(throughRow + padding, accountsTableEndRow_(sheet));

  const existing = sheet.getFilter();
  if (existing) existing.remove();
  sheet.getRange(headerRow, 1, lastRow - headerRow + 1, numCols).createFilter();
  sheet.setFrozenRows(headerRow);
}
