/**
 * =============================================================================
 * BalanceHistory.js  -  Daily balance snapshots (one per account per day)
 * =============================================================================
 *
 * PURPOSE
 *   Records a daily balance for every account, so the Plots tab can chart how
 *   balances change over time.
 *
 * SCHEMA (Balance tab)
 *   date | account_id | account_name | balance
 *
 * NOTES
 *   - At most ONE row per account per calendar day: if a row already exists for
 *     an account with today's date, it is updated with the latest balance rather
 *     than appending a duplicate. Days are compared in the spreadsheet timezone.
 *     Re-syncing the same day always keeps the last sync (manual or automatic).
 *     Plots ignore non-priority days and use 28th / 27th / 29th only.
 *   - NOT-UPDATED ACCOUNTS GET NO ROW. When a bridge returns an account without
 *     current data (see Freshness.js), the balance it sends is a leftover from
 *     the last day it worked. Writing that under today's date would record a
 *     reading that never happened, and Plots would draw a flat line that looks
 *     like real history. Skipping it leaves a gap instead, which Plots already
 *     reports ("Missing monthly snapshots") - the same rule as everywhere else
 *     here: a month without a real reading stays blank.
 *     Rows written before this rule existed are left exactly as they are.
 *
 * PHASE STATUS: Phase 2 (daily upsert).
 * =============================================================================
 */

/**
 * Upserts a daily snapshot per account into the Balance tab. Columns follow
 * CONFIG.BALANCE_COLUMNS: date, account_id, account_name, balance. If a row for
 * an account already exists with today's date, that row is updated; otherwise a
 * new row is appended.
 * @param {!Array<!Object>} normalizedAccounts Accounts parsed from SimpleFIN.
 *     Pass ALL of them; the not-updated ones are filtered out here, so no
 *     caller can forget to.
 * @param {!Date} snapshotTime Timestamp to record for this batch.
 * @return {{added: number, updated: number, skipped: number}} Summary counts.
 *     `skipped` = accounts left out because the bridge had no current data.
 */
function appendBalanceSnapshots_(normalizedAccounts, snapshotTime) {
  const split = splitFetchedAccountsByFreshness_(normalizedAccounts, snapshotTime);
  const current = split.current;
  const skipped = split.notUpdated.length;
  if (!current.length) return { added: 0, updated: 0, skipped: skipped };
  const sheet = getSheet_(CONFIG.TABS.BALANCE);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.BALANCE_COLUMNS.length;
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();

  const dateIdx = CONFIG.BALANCE_COLUMNS.indexOf('date');
  const idIdx = CONFIG.BALANCE_COLUMNS.indexOf('account_id');
  const nameIdx = CONFIG.BALANCE_COLUMNS.indexOf('account_name');
  const balIdx = CONFIG.BALANCE_COLUMNS.indexOf('balance');

  const todayKey = Utilities.formatDate(snapshotTime, tz, 'yyyy-MM-dd');

  // Find existing rows dated today, keyed by account_id.
  const lastRow = sheet.getLastRow();
  const rowForAccountToday = {};
  if (lastRow > headerRow) {
    const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
    values.forEach(function (r, i) {
      const d = r[dateIdx];
      const id = String(r[idIdx] || '').trim();
      if (!id || !(d instanceof Date)) return;
      if (Utilities.formatDate(d, tz, 'yyyy-MM-dd') === todayKey) {
        rowForAccountToday[id] = headerRow + 1 + i;
      }
    });
  }

  let updated = 0;
  const appends = [];
  current.forEach(function (a) {
    const existingRow = rowForAccountToday[a.account_id];
    if (existingRow) {
      sheet.getRange(existingRow, dateIdx + 1).setValue(snapshotTime);
      sheet.getRange(existingRow, balIdx + 1).setValue(a.balance);
      updated++;
    } else {
      const row = new Array(numCols).fill('');
      row[dateIdx] = snapshotTime;
      row[idIdx] = a.account_id;
      row[nameIdx] = a.account_name;
      row[balIdx] = a.balance;
      appends.push(row);
    }
  });

  if (appends.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, appends.length, numCols).setValues(appends);
  }
  return { added: appends.length, updated: updated, skipped: skipped };
}
