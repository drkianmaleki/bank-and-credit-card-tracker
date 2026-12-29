/**
 * =============================================================================
 * Archive.js  -  Archive old transactions and balance snapshots
 * =============================================================================
 *
 * PURPOSE
 *   Keeps the live `Transaction` tab limited to the retention window
 *   (CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS, default 2 months) and the
 *   live `Balance` tab limited to BALANCE_RETENTION_MONTHS (default 12 months).
 *   Older rows are moved into SEPARATE archive spreadsheets, with ONE SHEET PER
 *   YEAR (e.g. "2025", "2026").
 *
 * WHY A SEPARATE FILE (not per-year tabs inside Finance 7.0)
 *   Near year-end the Transaction data becomes huge and slows the sheet down; and
 *   in January the previous December must still be accessible. A separate archive
 *   file keeps Finance 7.0 fast while retaining full history across year edges.
 *
 * ARCHIVE LOCATION
 *   The archive spreadsheet id is stored in Script Properties
 *   (CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID). It is created automatically on the
 *   first archive run and (best-effort) placed in the same Drive folder as the
 *   main spreadsheet.
 *
 * SAFETY
 *   - Year sheets use the same columns as the Transaction tab.
 *   - De-duplicated by transaction_id, so re-running never double-archives.
 *   - Transaction is rewritten with only the kept (recent) rows; formatting and
 *     data-validation on the tab are preserved (only cell contents change).
 *
 * PHASE STATUS: Phase 3.
 * =============================================================================
 */

/**
 * Opens the archive spreadsheet, creating and recording it on first use.
 * @return {!GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getArchiveSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty(CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID);
  if (existingId) {
    try {
      return SpreadsheetApp.openById(existingId);
    } catch (e) {
      log_('Stored archive spreadsheet not accessible; creating a new one. ' + e.message);
    }
  }

  const ss = SpreadsheetApp.create('Finance - Transaction Archive');
  props.setProperty(CONFIG.PROP_KEYS.ARCHIVE_SPREADSHEET_ID, ss.getId());

  // Best-effort: co-locate the archive next to the main spreadsheet.
  try {
    const mainParents = DriveApp.getFileById(CONFIG.MAIN_SPREADSHEET_ID).getParents();
    if (mainParents.hasNext()) {
      DriveApp.getFileById(ss.getId()).moveTo(mainParents.next());
    }
  } catch (e) {
    log_('Could not move archive into the main folder (left in My Drive). ' + e.message);
  }

  log_('Created archive spreadsheet ' + ss.getId());
  return ss;
}

/**
 * Returns the archive sheet for a given year, creating it (with headers) if
 * needed. Also removes the default empty "Sheet1" once a real year sheet exists.
 * @param {!GoogleAppsScript.Spreadsheet.Spreadsheet} archiveSpreadsheet
 * @param {(number|string)} year Four-digit year.
 * @return {!GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateYearSheet_(archiveSpreadsheet, year) {
  const name = String(year);
  let sheet = archiveSpreadsheet.getSheetByName(name);
  if (!sheet) sheet = archiveSpreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    // New - or left empty by a run that was cut short between inserting the tab
    // and writing its header. Without the header the first archived row would
    // land where the header belongs (found by crash.test.cjs).
    const cols = CONFIG.TRANSACTION_COLUMNS;
    sheet.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  const def = archiveSpreadsheet.getSheetByName('Sheet1');
  if (def && def.getName() !== name && archiveSpreadsheet.getSheets().length > 1 && def.getLastRow() === 0) {
    archiveSpreadsheet.deleteSheet(def);
  }
  return sheet;
}

/**
 * Moves transactions older than the retention window out of the Transaction tab
 * and into the archive spreadsheet, routed to a sheet per posted-year.
 * @return {{archived: number, years: !Array<string>}} Summary.
 */
function archiveOldTransactions_() {
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.TRANSACTION_COLUMNS.length;
  const postedIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('posted');
  const txIdIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id');

  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return emptyArchiveResult_();

  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS);

  const data = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
  const keep = [];
  const byYear = {}; // year -> rows[]
  let undated = 0;

  data.forEach(function (row) {
    const posted = row[postedIdx];
    if (posted instanceof Date) {
      if (posted < cutoff) {
        (byYear[posted.getFullYear()] = byYear[posted.getFullYear()] || []).push(row);
        return;
      }
    } else if (String(row[txIdIdx] || '').trim() !== '') {
      // A row with real content but no usable `posted` date can never age past
      // the cutoff, so it would sit in the live tab forever. Keep it - moving it
      // would mean guessing a year - but COUNT it, so it is visible in the report
      // instead of silently accumulating.
      undated++;
    }
    keep.push(row);
  });

  const years = Object.keys(byYear);
  if (!years.length) return emptyArchiveResult_(undated);

  const archiveSs = getArchiveSpreadsheet_();
  let archivedCount = 0;
  let duplicateCount = 0;

  years.forEach(function (y) {
    const yearSheet = getOrCreateYearSheet_(archiveSs, y);

    // De-dup against transaction_ids already present in this year sheet.
    const existingIds = {};
    const yLast = yearSheet.getLastRow();
    if (yLast > 1) {
      const ids = yearSheet.getRange(2, txIdIdx + 1, yLast - 1, 1).getValues();
      ids.forEach(function (r) {
        const id = String(r[0] || '').trim();
        if (id) existingIds[id] = true;
      });
    }

    const toAppend = byYear[y].filter(function (row) {
      const id = String(row[txIdIdx] || '').trim();
      return !id || !existingIds[id];
    });
    if (toAppend.length) {
      yearSheet.getRange(yearSheet.getLastRow() + 1, 1, toAppend.length, numCols).setValues(toAppend);
    }
    // Count what was actually WRITTEN separately from what was already there.
    // Both sets leave the live tab; conflating them overstated "archived".
    archivedCount += toAppend.length;
    duplicateCount += byYear[y].length - toAppend.length;
  });

  // Rewrite Transaction with only the kept (recent) rows. ONE write: the kept
  // rows, then blank rows where the archived ones were. Clearing first and
  // writing second would leave a moment in which a failed write has emptied the
  // tab - and the recent rows exist nowhere else (found by crash.test.cjs).
  writeRewrittenRows_(sheet, keep, data.length, 0, numCols);

  return {
    archived: archivedCount,
    duplicates: duplicateCount,
    undated: undated,
    years: years.sort(),
  };
}

/**
 * Opens the balance archive spreadsheet, creating and recording it on first use.
 * @return {!GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getBalanceArchiveSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty(CONFIG.PROP_KEYS.BALANCE_ARCHIVE_SPREADSHEET_ID);
  if (existingId) {
    try {
      return SpreadsheetApp.openById(existingId);
    } catch (e) {
      log_('Stored balance archive spreadsheet not accessible; creating a new one. ' + e.message);
    }
  }

  const ss = SpreadsheetApp.create('Finance - Balance Archive');
  props.setProperty(CONFIG.PROP_KEYS.BALANCE_ARCHIVE_SPREADSHEET_ID, ss.getId());

  try {
    const mainParents = DriveApp.getFileById(CONFIG.MAIN_SPREADSHEET_ID).getParents();
    if (mainParents.hasNext()) {
      DriveApp.getFileById(ss.getId()).moveTo(mainParents.next());
    }
  } catch (e) {
    log_('Could not move balance archive into the main folder (left in My Drive). ' + e.message);
  }

  log_('Created balance archive spreadsheet ' + ss.getId());
  return ss;
}

/**
 * Returns the balance archive sheet for a given year, creating it if needed.
 * @param {!GoogleAppsScript.Spreadsheet.Spreadsheet} archiveSpreadsheet
 * @param {(number|string)} year Four-digit year.
 * @return {!GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateBalanceYearSheet_(archiveSpreadsheet, year) {
  const name = String(year);
  let sheet = archiveSpreadsheet.getSheetByName(name);
  if (!sheet) sheet = archiveSpreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    // New - or left empty by a run that was cut short (see getOrCreateYearSheet_).
    const cols = CONFIG.BALANCE_COLUMNS;
    sheet.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  const def = archiveSpreadsheet.getSheetByName('Sheet1');
  if (def && def.getName() !== name && archiveSpreadsheet.getSheets().length > 1 && def.getLastRow() === 0) {
    archiveSpreadsheet.deleteSheet(def);
  }
  return sheet;
}

/**
 * Moves balance rows older than the retention window out of the Balance tab
 * and into the balance archive spreadsheet, routed to a sheet per year.
 * @return {{archived: number, years: !Array<string>}} Summary.
 */
function archiveOldBalanceSnapshots_() {
  const sheet = getSheet_(CONFIG.TABS.BALANCE);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.BALANCE_COLUMNS.length;
  const dateIdx = CONFIG.BALANCE_COLUMNS.indexOf('date');
  const idIdx = CONFIG.BALANCE_COLUMNS.indexOf('account_id');
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();

  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return emptyArchiveResult_();

  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - CONFIG.SETTINGS.BALANCE_RETENTION_MONTHS);

  const data = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
  const keep = [];
  const byYear = {};
  let undated = 0;

  data.forEach(function (row) {
    const d = row[dateIdx];
    if (d instanceof Date) {
      if (d < cutoff) {
        (byYear[d.getFullYear()] = byYear[d.getFullYear()] || []).push(row);
        return;
      }
    } else if (String(row[idIdx] || '').trim() !== '') {
      // Same reasoning as archiveOldTransactions_: a row with an account_id but
      // no usable date can never age out. Keep it, but count it.
      undated++;
    }
    keep.push(row);
  });

  const years = Object.keys(byYear);
  if (!years.length) return emptyArchiveResult_(undated);

  const archiveSs = getBalanceArchiveSpreadsheet_();
  let archivedCount = 0;
  let duplicateCount = 0;

  years.forEach(function (y) {
    const yearSheet = getOrCreateBalanceYearSheet_(archiveSs, y);

    const existingKeys = {};
    const yLast = yearSheet.getLastRow();
    if (yLast > 1) {
      const existing = yearSheet.getRange(2, 1, yLast - 1, numCols).getValues();
      existing.forEach(function (r) {
        const key = balanceArchiveRowKey_(r[dateIdx], r[idIdx], tz);
        if (key) existingKeys[key] = true;
      });
    }

    const toAppend = byYear[y].filter(function (row) {
      const key = balanceArchiveRowKey_(row[dateIdx], row[idIdx], tz);
      return key && !existingKeys[key];
    });
    if (toAppend.length) {
      yearSheet.getRange(yearSheet.getLastRow() + 1, 1, toAppend.length, numCols).setValues(toAppend);
    }
    archivedCount += toAppend.length;
    duplicateCount += byYear[y].length - toAppend.length;
  });

  // ONE write, as for the transactions above: never clear first and write second.
  writeRewrittenRows_(sheet, keep, data.length, 0, numCols);

  return {
    archived: archivedCount,
    duplicates: duplicateCount,
    undated: undated,
    years: years.sort(),
  };
}

/**
 * Empty archive summary, so every return path has the same shape.
 * @param {number=} undated Rows that can never age out (no usable date).
 * @return {{archived: number, duplicates: number, undated: number, years: !Array<string>}}
 */
function emptyArchiveResult_(undated) {
  return { archived: 0, duplicates: 0, undated: undated || 0, years: [] };
}

/**
 * Renders an archive summary for the monthly report.
 *
 * `archived` counts rows actually WRITTEN to an archive sheet. `duplicates` were
 * already there and were dropped rather than written twice - both leave the live
 * tab. `undated` rows stay in the live tab because they have no usable date, and
 * are surfaced so they cannot pile up unnoticed.
 *
 * @param {{archived: number, duplicates: number, undated: number, years: !Array<string>}} res
 * @return {string}
 */
function formatArchiveResult_(res) {
  // Reads as the end of a sentence: "Old transactions archived: 140 row(s) to 2026".
  const parts = [];
  parts.push(
    res.archived === 0 ? 'none due' : res.archived + ' row(s) to ' + res.years.join(', ')
  );
  if (res.duplicates) {
    parts.push(res.duplicates + ' already archived, removed from the live tab');
  }
  if (res.undated) {
    parts.push('WARNING: ' + res.undated + ' row(s) have no usable date and can never age out');
  }
  return parts.join('; ');
}

/**
 * De-dup key for balance archive rows: account_id + calendar date.
 * @param {*} date
 * @param {*} accountId
 * @param {string} tz
 * @return {string}
 */
function balanceArchiveRowKey_(date, accountId, tz) {
  const id = String(accountId || '').trim();
  if (!id || !(date instanceof Date)) return '';
  return id + '|' + Utilities.formatDate(date, tz, 'yyyy-MM-dd');
}
