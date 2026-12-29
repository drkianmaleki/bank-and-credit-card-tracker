/**
 * =============================================================================
 * TransactionsSync.js  -  Upsert recent transactions (rolling window)
 * =============================================================================
 *
 * PURPOSE
 *   Maintains the `Transaction` tab as a rolling window of recent transactions
 *   across every account, from every institution bridge. Older rows are moved
 *   out by Archive.js, keeping this tab small and fast.
 *
 * TWO DIFFERENT WINDOWS
 *   CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS (45) - how far back each bridge is
 *     asked for transactions.
 *   CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS (2) - how long rows are KEPT
 *     here before archiving.
 *   So the tab holds ~2 months, while only the last ~45 days are refreshed.
 *
 * SCHEMA (Transaction tab) - authoritative list is CONFIG.TRANSACTION_COLUMNS
 *   posted | nickname | amount | description | payee | memo |
 *   pending | account_id | transaction_id
 *
 * DE-DUPLICATION
 *   transaction_id is the unique key. Re-running a sync must never create
 *   duplicate rows; existing ids are updated in place, new ids are appended.
 *
 * ROWS WITHOUT A POSTED DATE
 *   A pending transaction may arrive from SimpleFIN with no posted date. The
 *   archive moves rows out by that date, so an undated row could never leave
 *   this tab. `posted` is therefore always filled, in this order:
 *     1. SimpleFIN's posted date,
 *     2. else the date the transaction happened (transacted_at),
 *     3. else the date this sheet first saw the row.
 *   `pending` still says TRUE, so a stand-in date is never mistaken for a real
 *   posting. When the bridge later sends the real posted date for the same id,
 *   it replaces the stand-in.
 * =============================================================================
 */

/**
 * Builds a Transaction row array in CONFIG.TRANSACTION_COLUMNS order.
 * @param {!Object} t Normalized transaction.
 * @param {!Object<string, string>=} nicknameById account_id -> display name.
 * @return {!Array<*>}
 */
function transactionRow_(t, nicknameById) {
  const map = nicknameById || {};
  // Fall back to the bank's own name when the account is not on the Accounts tab
  // yet - e.g. a brand-new account seen mid-sync. The ">>" prefix matches
  // dashboardNickname_(), so it reads as "no nickname set" rather than as a real one.
  const label = map[t.account_id] || (t.account_name ? ' >>' + t.account_name : '');
  return [
    t.posted, // posted
    label, // nickname
    t.amount, // amount
    t.description, // description
    t.payee, // payee
    t.memo, // memo
    t.pending, // pending
    t.account_id, // account_id
    t.transaction_id, // transaction_id
  ];
}

/**
 * Upserts transactions into the Transaction tab, de-duplicated by
 * transaction_id (existing ids updated in place, new ids appended), and makes
 * sure every row ends up with a date in `posted` (see the header of this file).
 * @param {!Array<!Object>} normalizedTransactions Transactions from SimpleFIN.
 * @param {Date=} seenAt Time of this sync: the "first seen" date for undated rows.
 * @return {{updated: number, added: number, dated: number}} Summary counts.
 *     `dated` = rows that had no date and were given the first-seen date.
 */
function syncTransactions_(normalizedTransactions, seenAt) {
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.TRANSACTION_COLUMNS.length;
  const idIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id');
  const postedIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('posted');
  const firstSeen = seenAt instanceof Date ? seenAt : new Date();

  // Resolved ONCE per sync, not per row - reading the Accounts tab thousands of
  // times would be pathologically slow.
  const nicknameById = accountNicknamesById_();

  const lastRow = sheet.getLastRow();
  const idToRow = {};
  const postedById = {}; // the date each id already has in the sheet
  if (lastRow > headerRow) {
    const existing = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
    existing.forEach(function (r, i) {
      const id = String(r[idIdx] || '').trim();
      if (!id) return;
      idToRow[id] = headerRow + 1 + i;
      postedById[id] = r[postedIdx];
    });
  }

  let updated = 0;
  let dated = 0;
  const appends = [];
  normalizedTransactions.forEach(function (t) {
    const row = transactionRow_(t, nicknameById);
    const existingRow = idToRow[t.transaction_id];

    if (!(row[postedIdx] instanceof Date)) {
      // The bridge sent no date at all. Keep the date this row already has, so
      // "first seen" stays the FIRST time and does not creep forward with every
      // sync; only a row that never had one gets today's.
      const already = existingRow ? postedById[t.transaction_id] : null;
      if (already instanceof Date) {
        row[postedIdx] = already;
      } else {
        row[postedIdx] = firstSeen;
        dated++;
      }
    }

    if (existingRow) {
      sheet.getRange(existingRow, 1, 1, numCols).setValues([row]);
      updated++;
    } else {
      appends.push(row);
    }
  });

  if (appends.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, appends.length, numCols).setValues(appends);
  }

  // Undated rows the bridge no longer returns (older than the fetch window).
  dated += stampUndatedTransactions_(firstSeen);

  return { updated: updated, added: appends.length, dated: dated };
}

/**
 * Gives a date to every Transaction row that has none.
 *
 * Used by a sync for rows the bridge no longer returns, and by the monthly job
 * just before archiving - so no row can sit undated, and therefore
 * unarchivable, whichever of the two runs first.
 *
 * Only a truly EMPTY `posted` cell on a row with a transaction_id is stamped.
 * A cell holding something that is not a date is left alone and stays visible
 * in the archive report, rather than being silently overwritten.
 *
 * @param {!Date} when Date to stamp (the "first seen" date).
 * @return {number} Rows stamped.
 */
function stampUndatedTransactions_(when) {
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return 0;

  const postedIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('posted');
  const idIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id');
  const numRows = lastRow - headerRow;
  const posted = sheet.getRange(headerRow + 1, postedIdx + 1, numRows, 1).getValues();
  const ids = sheet.getRange(headerRow + 1, idIdx + 1, numRows, 1).getValues();

  let stamped = 0;
  const out = posted.map(function (cell, i) {
    const value = cell[0];
    const isEmpty = value === '' || value === null || value === undefined;
    if (!isEmpty || String(ids[i][0] || '').trim() === '') return cell;
    stamped++;
    return [when];
  });

  if (stamped) sheet.getRange(headerRow + 1, postedIdx + 1, numRows, 1).setValues(out);
  return stamped;
}

/**
 * Re-stamps the nickname column on every existing Transaction row from the
 * current Accounts tab.
 *
 * Nicknames are stored as a VALUE at sync time, not a formula, so the tab stays
 * fast and archived rows keep the name they had. The cost is that renaming an
 * account does not reach rows already written - this is the refresh that fixes
 * that. Wired into Finance > Setup > Repair sheet.
 *
 * Rows whose account_id is no longer on the Accounts tab are LEFT ALONE rather
 * than blanked, so history is never silently destroyed.
 *
 * @return {{updated: number, unmatched: number}}
 */
function refreshTransactionNicknames_() {
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return { updated: 0, unmatched: 0 };

  const nickIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('nickname');
  const accIdIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('account_id');
  const numRows = lastRow - headerRow;

  const map = accountNicknamesById_();
  const ids = sheet.getRange(headerRow + 1, accIdIdx + 1, numRows, 1).getValues();
  const current = sheet.getRange(headerRow + 1, nickIdx + 1, numRows, 1).getValues();

  let updated = 0;
  let unmatched = 0;
  const out = current.map(function (cell, i) {
    const id = String(ids[i][0] || '').trim();
    if (!id) return cell;
    const label = map[id];
    if (!label) {
      unmatched++;
      return cell;
    }
    if (String(cell[0]) !== label) updated++;
    return [label];
  });

  sheet.getRange(headerRow + 1, nickIdx + 1, numRows, 1).setValues(out);
  return { updated: updated, unmatched: unmatched };
}
