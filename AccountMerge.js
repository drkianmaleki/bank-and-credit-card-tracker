/**
 * =============================================================================
 * AccountMerge.js  -  One account, two ids: make it one row again
 * =============================================================================
 *
 * THE SITUATION
 *   A bridge re-issues an account under a new account_id. The sheet joins every
 *   tab on that id, so the account now exists twice:
 *     - the row YOU named, with your type, person, notes and Dashboard
 *       entries, its history and its chart colour - no longer updating;
 *     - a NEW row with no nickname, carrying the live balance.
 *   AccountChecks.classifyAccounts_() finds such pairs. This file merges them,
 *   and only after "Update everything" has asked and you answered Yes.
 *
 * WHAT A MERGE DOES, PER PAIR
 *   Your row survives and takes the new id and the live values. Everything
 *   that was filed under the old id is re-filed under the new one. The unnamed
 *   row is removed.
 *
 *   Cells typed by hand (Accounts: note, nickname, type, person, category,
 *   apr, link; Dashboard: Min payment, Statement Balance, Planned, Extra):
 *     - yours is empty, the new row's is not  -> your row takes it
 *     - both have a value and they differ     -> YOURS stays, and the dropped
 *       value is reported in the closing dialog. Nothing typed disappears
 *       without being named.
 *   `include` is the one exception: the merged account is shown if EITHER row
 *   was ticked. "Yours wins" would hide a live account whenever you had
 *   unticked its dead row.
 *
 * THE ORDER, AND WHY IT IS THIS ORDER
 *   There is no undo and a run can stop anywhere (a timeout, a lost
 *   connection). So the steps are ordered so that stopping after ANY write
 *   leaves the pair still recognisable as a pair, and the next Update
 *   everything simply finishes the job:
 *
 *     1. Plan        read everything, check the pairs still hold, and write the
 *                    old ids to the Retired ids tab (RetiredIds.js). That is
 *                    the one write before the first move, so a record that
 *                    cannot be written stops the merge with nothing changed;
 *                    and it is safe to repeat.
 *     2. Balance     rows of the old id -> new id          (safe to repeat)
 *     3. Transaction rows of the old id -> new id          (safe to repeat)
 *     4. Plots       colour map and saved selection        (safe to repeat)
 *     5. Dashboard   your row's hidden id -> new id, so the rebuild that
 *                    follows hands your Min payment / Statement Balance /
 *                    Planned / Extra to the merged account
 *     6. Accounts    a. fill your empty cells, write the live balance and name
 *                    b. delete the unnamed row
 *                    c. give your row the new id and the date of its data
 *                    In that order: after (b) the account has ONE row, still
 *                    under its old id, and the next update brings the unnamed
 *                    row back and starts over. The other way round, two rows
 *                    would share one id for a moment - the one state that is
 *                    hard to recover from.
 *        then bridge_status for every row (also if a pair failed).
 *     7. The Plots list and the record of what is on the tab (the baseline).
 *   The caller then rebuilds the Dashboard.
 *
 * NOT TOUCHED
 *   The yearly archive spreadsheets keep rows under the id they were archived
 *   with.
 * =============================================================================
 */

/**
 * Merges "same account, new id" pairs.
 *
 * The pairs are looked up AGAIN in the sheet as it is now; only a pair that was
 * asked about AND still holds is merged. Anything else is skipped silently -
 * it will be offered again when it is a pair again.
 *
 * @param {!Array<{oldId: string, newId: string}>} requested What you said Yes to.
 * @return {{
 *   merged: !Array<{oldId: string, newId: string, name: string}>,
 *   balance: {moved: number, dropped: number},
 *   transactions: {moved: number, dropped: number, relabelled: number},
 *   dashboard: number,
 *   conflicts: !Array<{name: string, field: string, kept: *, dropped: *}>,
 *   notes: !Array<string>
 * }} `conflicts` = cells both rows had a different value in (yours was kept).
 */
function mergeAccountPairs_(requested) {
  const result = {
    merged: [],
    balance: { moved: 0, dropped: 0 },
    transactions: { moved: 0, dropped: 0, relabelled: 0 },
    dashboard: 0,
    conflicts: [],
    notes: [],
  };

  // ---- 1. Plan. Nothing is written until the pairs are confirmed. -----------
  const accounts = getSheet_(CONFIG.TABS.ACCOUNTS);
  const startRecords = readAccountRecords_(new Date());
  const wanted = {};
  (requested || []).forEach(function (p) {
    wanted[p.oldId + '>' + p.newId] = true;
  });
  const pairs = classifyAccounts_(startRecords).pairs.filter(function (p) {
    return hasOwn_(wanted, p.old.id + '>' + p.fresh.id);
  });
  if (!pairs.length) return result;

  const renames = {}; // old id -> new id
  const displayByNewId = {}; // new id -> how the merged account is shown
  const nameByOldId = {}; // old id -> your name for it, for the conflict report
  const pairIds = {}; // both ids of every pair
  pairs.forEach(function (p) {
    renames[p.old.id] = p.fresh.id;
    displayByNewId[p.fresh.id] = p.old.named ? p.old.display : p.fresh.display;
    nameByOldId[p.old.id] = p.old.name;
    pairIds[p.old.id] = true;
    pairIds[p.fresh.id] = true;
  });

  // An unknown Dashboard layout is refused here, before anything is written.
  const dashboard = getSheet_(CONFIG.TABS.DASHBOARD);
  ensureDashboardLayout_(dashboard);

  // The old ids go on the Retired ids tab FIRST, so the bridges' leftover copy
  // of them is recognised at the next update. If the record cannot be written
  // this throws, and nothing has moved yet.
  const retiredRecord = recordRetiredIds_(
    pairs.map(function (p) {
      return { oldId: p.old.id, newId: p.fresh.id, name: p.old.name, lastData: p.old.lastUpdated };
    }),
    new Date()
  );
  retiredRecord.warnings.forEach(function (w) {
    result.notes.push(w);
  });
  if (retiredRecord.added) log_('Merge: ' + countOf_(retiredRecord.added, 'id', 'ids') + ' added to the Retired ids tab.');

  // ---- 2-3. History. Safe to repeat: a second pass finds nothing to move. ---
  result.balance = rekeyBalanceRows_(renames);
  result.transactions = rekeyTransactionRows_(renames, displayByNewId);

  // ---- 4. Plots. Colours are a comfort, not data: a failure is noted. -------
  try {
    rekeyPlotsState_(renames);
  } catch (e) {
    result.notes.push('Plots colours were not carried over: ' + (e && e.message ? e.message : e));
  }

  // ---- 5. Dashboard: your entries follow the account to its new id. ---------
  result.dashboard = rekeyDashboardRows_(dashboard, renames, nameByOldId, result.conflicts);

  // ---- 6. Accounts. --------------------------------------------------------
  // The rows about to change are taken out of the "should still be here"
  // record first, so a run that stops half-way is not reported as lost rows.
  writeAccountsBaseline_(startRecords, new Date(), pairIds);
  try {
    pairs.forEach(function (p) {
      if (!mergeAccountsRowPair_(accounts, p.old.id, p.fresh.id, p.old.name, result.conflicts)) return;
      result.merged.push({ oldId: p.old.id, newId: p.fresh.id, name: p.old.name });
    });
  } catch (e) {
    // The Dashboard entries were re-keyed to the NEW ids in step 5, and the
    // Accounts rows have not followed. A Dashboard rebuild now would look for
    // your entries under ids the Accounts tab does not have yet, and drop them.
    // The caller must not rebuild; running the update again finishes the merge.
    if (e !== null && typeof e === 'object') e.mergeUnfinished = true;
    throw e;
  } finally {
    // Every row's status follows its own date - also when a pair failed and
    // the ones before it are already merged.
    try {
      writeAccountsBridgeStatus_(accounts, new Date());
    } catch (e) {
      log_('Merge: bridge_status not rewritten (the next update does it): ' + (e && e.message ? e.message : e));
    }
  }

  // ---- 7. The Plots list, and the record of what is on the tab. -------------
  try {
    refreshPlotsAccountSelector_(renames);
  } catch (e) {
    result.notes.push(
      'The Plots list was not refreshed (Plot > Grouped > Accounts rebuilds it): ' +
        (e && e.message ? e.message : e)
    );
  }
  writeAccountsBaseline_(readAccountRecords_(new Date()), new Date());

  log_(
    'Merged ' + result.merged.length + ' account pair(s): ' +
      result.merged
        .map(function (m) {
          return m.name + ' ' + m.oldId + ' -> ' + m.newId;
        })
        .join('; ') +
      '. Balance ' + result.balance.moved + ' moved / ' + result.balance.dropped +
      ' dropped; Transaction ' + result.transactions.moved + ' moved / ' +
      result.transactions.dropped + ' dropped.'
  );
  return result;
}

/**
 * Records a cell both rows of a pair had a different value in. Yours was
 * kept. Logged at once as well: if the run stops later, the closing dialog
 * never shows this list, and the dropped value must still be findable.
 * @param {!Array<!Object>} conflicts
 * @param {string} name Your name for the account.
 * @param {string} field Column the cell is in.
 * @param {*} kept
 * @param {*} dropped
 */
function noteMergeConflict_(conflicts, name, field, kept, dropped) {
  conflicts.push({ name: name, field: field, kept: kept, dropped: dropped });
  log_('Merge: ' + name + ', ' + field + ': kept "' + kept + '", dropped "' + dropped + '".');
}

/**
 * Writes a rewritten block of rows back to a data tab, from the first row that
 * changed to the end. Rows that were dropped leave empty rows at the bottom,
 * and those are written in the SAME call - so the tab is never left holding
 * both the moved rows and stale copies of them.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<!Array<*>>} rows The kept rows, in order.
 * @param {number} originalCount How many data rows the tab had.
 * @param {number} firstChanged 0-based index of the first row that differs.
 * @param {number} numCols
 */
function writeRewrittenRows_(sheet, rows, originalCount, firstChanged, numCols) {
  const out = rows.slice(firstChanged);
  while (firstChanged + out.length < originalCount) out.push(new Array(numCols).fill(''));
  if (!out.length) return;
  sheet
    .getRange(CONFIG.SETTINGS.HEADER_ROW + 1 + firstChanged, 1, out.length, numCols)
    .setValues(out);
}

/**
 * Balance tab: files the old id's rows under the new id.
 *
 * ONE ROW PER ACCOUNT PER DAY still holds afterwards. Where both ids have a
 * row for the same day, the LIVE id's row is the real reading and stays; the
 * old id's row for that day is dropped. (That happens for the days between
 * the id change and the merge, when code older than the freshness rule kept
 * writing the old id's leftover balance.)
 *
 * @param {!Object<string, string>} renames old id -> new id.
 * @return {{moved: number, dropped: number}}
 */
function rekeyBalanceRows_(renames) {
  const res = { moved: 0, dropped: 0 };
  const sheet = getSheet_(CONFIG.TABS.BALANCE);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return res;

  const numCols = CONFIG.BALANCE_COLUMNS.length;
  const dateIdx = CONFIG.BALANCE_COLUMNS.indexOf('date');
  const idIdx = CONFIG.BALANCE_COLUMNS.indexOf('account_id');
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  const dayOf = function (value) {
    return value instanceof Date ? Utilities.formatDate(value, tz, 'yyyy-MM-dd') : String(value);
  };
  const liveIds = {};
  Object.keys(renames).forEach(function (oldId) {
    liveIds[renames[oldId]] = true;
  });
  const liveDays = {}; // "new id|day" the live id already has a reading for
  values.forEach(function (row) {
    const id = String(row[idIdx] || '').trim();
    if (hasOwn_(liveIds, id)) liveDays[id + '|' + dayOf(row[dateIdx])] = true;
  });

  let firstChanged = -1;
  const kept = [];
  values.forEach(function (row, i) {
    const id = String(row[idIdx] || '').trim();
    if (!hasOwn_(renames, id)) {
      kept.push(row);
      return;
    }
    if (firstChanged < 0) firstChanged = i;
    const newId = renames[id];
    if (hasOwn_(liveDays, newId + '|' + dayOf(row[dateIdx]))) {
      res.dropped++;
      return;
    }
    const copy = row.slice();
    copy[idIdx] = newId;
    kept.push(copy);
    res.moved++;
  });

  if (firstChanged >= 0) writeRewrittenRows_(sheet, kept, values.length, firstChanged, numCols);
  return res;
}

/**
 * Transaction tab: files the old id's rows under the new id, and shows your
 * name for the account on every row of it.
 *
 * THE SAME TRANSACTION, TWICE
 *   A new id arrives with its own copy of the last weeks, under new
 *   transaction ids - so for the days both ids cover, each transaction is in
 *   the tab twice and transaction_id cannot tell. They are matched ONE TO ONE
 *   on day and amount (the descriptions differ between the two copies): each
 *   old-id row that has an unmatched live-id row with the same day and amount
 *   is the duplicate, and is dropped. One to one matters: two $5.00 coffees on
 *   one day are two transactions on each side, and both survive once.
 *   A row without a real date or amount is never matched, so never dropped.
 *
 * @param {!Object<string, string>} renames old id -> new id.
 * @param {!Object<string, string>} displayByNewId new id -> name to show.
 * @return {{moved: number, dropped: number, relabelled: number}}
 */
function rekeyTransactionRows_(renames, displayByNewId) {
  const res = { moved: 0, dropped: 0, relabelled: 0 };
  const sheet = getSheet_(CONFIG.TABS.TRANSACTION);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return res;

  const cols = CONFIG.TRANSACTION_COLUMNS;
  const numCols = cols.length;
  const idIdx = cols.indexOf('account_id');
  const postedIdx = cols.indexOf('posted');
  const amountIdx = cols.indexOf('amount');
  const nickIdx = cols.indexOf('nickname');
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  const matchKey = function (accountId, row) {
    const posted = row[postedIdx];
    const amount = toNumber_(row[amountIdx]);
    if (!(posted instanceof Date) || amount === '') return '';
    return (
      accountId + '|' + Utilities.formatDate(posted, tz, 'yyyy-MM-dd') + '|' + Math.round(amount * 100)
    );
  };

  const unmatchedLive = {}; // match key -> live-id rows not yet paired off
  values.forEach(function (row) {
    const id = String(row[idIdx] || '').trim();
    if (!hasOwn_(displayByNewId, id)) return;
    const key = matchKey(id, row);
    if (key) unmatchedLive[key] = (hasOwn_(unmatchedLive, key) ? unmatchedLive[key] : 0) + 1;
  });

  let firstChanged = -1;
  const kept = [];
  values.forEach(function (row, i) {
    const id = String(row[idIdx] || '').trim();

    if (hasOwn_(renames, id)) {
      if (firstChanged < 0) firstChanged = i;
      const newId = renames[id];
      const key = matchKey(newId, row);
      if (key && hasOwn_(unmatchedLive, key) && unmatchedLive[key] > 0) {
        unmatchedLive[key]--;
        res.dropped++;
        return;
      }
      const copy = row.slice();
      copy[idIdx] = newId;
      copy[nickIdx] = displayByNewId[newId];
      kept.push(copy);
      res.moved++;
      return;
    }

    if (hasOwn_(displayByNewId, id) && row[nickIdx] !== displayByNewId[id]) {
      if (firstChanged < 0) firstChanged = i;
      const copy = row.slice();
      copy[nickIdx] = displayByNewId[id];
      kept.push(copy);
      res.relabelled++;
      return;
    }

    kept.push(row);
  });

  if (firstChanged >= 0) writeRewrittenRows_(sheet, kept, values.length, firstChanged, numCols);
  return res;
}

/**
 * Plots tab, hidden state: the account keeps the chart colour it has had, and
 * stays ticked in the saved selection.
 * @param {!Object<string, string>} renames old id -> new id.
 * @return {{colours: number, selection: boolean}}
 */
function rekeyPlotsState_(renames) {
  const res = { colours: 0, selection: false };
  const sheet = getMainSpreadsheet_().getSheetByName(CONFIG.TABS.PLOTS);
  // No tab, or never widened for its hidden state: nothing is stored.
  if (!sheet || sheet.getMaxColumns() < CONFIG.PLOTS.COLOR_MAP.START_COL + 1) return res;

  const colours = readPlotsColorMap_(sheet);
  Object.keys(renames).forEach(function (oldId) {
    if (!hasOwn_(colours, oldId)) return;
    colours[renames[oldId]] = colours[oldId]; // yours wins over the unnamed row's
    delete colours[oldId];
    res.colours++;
  });
  if (res.colours) writePlotsColorMap_(sheet, colours);

  const state = readPlotsPreserve_(sheet);
  const seen = {};
  const next = [];
  state.accountsChecked.forEach(function (id) {
    const target = hasOwn_(renames, id) ? renames[id] : id;
    if (hasOwn_(seen, target)) return;
    seen[target] = true;
    next.push(target);
  });
  if (next.join(',') !== state.accountsChecked.join(',')) {
    state.accountsChecked = next;
    writePlotsPreserve_(sheet, state);
    res.selection = true;
  }
  return res;
}

/**
 * Plots tab, the visible list (A:D) when it lists ACCOUNTS: rewritten from the
 * merged Accounts tab with your ticks kept.
 *
 * Why rewrite it rather than patch the ids: "Show plot" reads the list by
 * position, as many rows as there are accounts. A merge makes the list
 * shorter, so the bottom rows of an old list would simply stop being read,
 * ticks and all.
 *
 * Does nothing when the list shows types, persons or categories, or when
 * there is no list on the tab. The chart and its helper table are not touched.
 *
 * @param {!Object<string, string>} renames old id -> new id.
 * @return {boolean} True when the list was rewritten.
 */
function refreshPlotsAccountSelector_(renames) {
  const sheet = getMainSpreadsheet_().getSheetByName(CONFIG.TABS.PLOTS);
  if (!sheet || sheet.getMaxColumns() < CONFIG.PLOTS.COLOR_MAP.START_COL + 1) return false;

  const state = readPlotsPreserve_(sheet);
  if (state.dimension !== CONFIG.PLOTS.DIMENSION.ACCOUNTS) return false;

  const list = CONFIG.PLOTS.SELECTOR;
  const lastRow = sheet.getLastRow();
  if (lastRow < list.FIRST_ROW) return false;
  const block = sheet
    .getRange(list.FIRST_ROW, 1, lastRow - list.FIRST_ROW + 1, list.ID_COL)
    .getValues();

  let listed = 0; // rows the list occupies now
  block.forEach(function (row, i) {
    if (String(row[list.ID_COL - 1] || '').trim() !== '') listed = i + 1;
  });
  if (!listed) return false;

  const ticked = {};
  for (let i = 0; i < listed; i++) {
    if (block[i][list.CHECKBOX_COL - 1] !== true) continue;
    const id = String(block[i][list.ID_COL - 1] || '').trim();
    if (id) ticked[hasOwn_(renames, id) ? renames[id] : id] = true;
  }

  const items = getPlotsSelectorItems_(CONFIG.PLOTS.DIMENSION.ACCOUNTS, readPlotsAccounts_().accounts);
  buildPlotsChecklist_(
    sheet,
    items.map(function (item) {
      return {
        label: item.label,
        value: item.value,
        balance: item.balance,
        checked: hasOwn_(ticked, item.value),
      };
    })
  );
  if (listed > items.length) {
    sheet
      .getRange(list.FIRST_ROW + items.length, list.LABEL_COL, listed - items.length, list.ID_COL)
      .clearContent()
      .clearDataValidations();
  }

  state.accountsChecked = items
    .filter(function (item) {
      return hasOwn_(ticked, item.value);
    })
    .map(function (item) {
      return item.value;
    });
  writePlotsPreserve_(sheet, state);
  return true;
}

/**
 * Dashboard: points your row's hidden account_id at the new id, so the rebuild
 * that follows gives your manual entries to the merged account.
 *
 * WHY THIS IS NEEDED
 *   A rebuild keeps Min payment, Statement Balance, Planned and Extra by
 *   looking them up under the hidden id. After the merge your account has the
 *   NEW id - under which the Dashboard holds the unnamed row's (usually empty)
 *   cells. Without this step the rebuild would hand you those and drop yours.
 *
 * WHAT IT WRITES
 *   - an entry you left empty takes the unnamed row's entry, if it has one;
 *   - where both rows have an entry and they differ, yours stays and the other
 *     is recorded in `conflicts`;
 *   - the unnamed row's id is cleared FIRST, then your row gets the new id, so
 *     two rows never answer to one id.
 *   Your row not being on the Dashboard (unticked in `include`) is fine: the
 *   unnamed row's entries are already filed under the new id.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Dashboard tab, layout verified.
 * @param {!Object<string, string>} renames old id -> new id.
 * @param {!Object<string, string>} nameByOldId old id -> your name for the account.
 * @param {!Array<!Object>} conflicts Appended to: {name, field, kept, dropped}.
 * @return {number} Rows re-pointed.
 */
function rekeyDashboardRows_(sheet, renames, nameByOldId, conflicts) {
  const cfg = CONFIG.DASHBOARD;
  const lastRow = sheet.getLastRow();
  if (lastRow < cfg.DATA_START_ROW) return 0;

  const idIdx = dashboardColIndex_('account_id');
  const manualIdx = ['min_payment', 'statement_balance', 'planned', 'extra'].map(function (key) {
    return dashboardColIndex_(key);
  });
  const values = sheet
    .getRange(cfg.DATA_START_ROW, 1, lastRow - cfg.DATA_START_ROW + 1, cfg.COLUMNS.length)
    .getValues();
  const indexOfId = function (id) {
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][idIdx] || '').trim() === id) return i;
    }
    return -1;
  };

  let moved = 0;
  Object.keys(renames).forEach(function (oldId) {
    const newId = renames[oldId];
    const iOld = indexOfId(oldId);
    if (iOld < 0) return;
    const iNew = indexOfId(newId);
    const sheetRowOld = cfg.DATA_START_ROW + iOld;

    if (iNew >= 0) {
      manualIdx.forEach(function (c) {
        // Same test as buildDashboardRow_: an empty cell and a 0 both count as empty.
        if (!values[iNew][c]) return;
        if (values[iOld][c]) {
          if (String(values[iOld][c]) !== String(values[iNew][c])) {
            noteMergeConflict_(
              conflicts, nameByOldId[oldId], cfg.COLUMNS[c].header, values[iOld][c], values[iNew][c]
            );
          }
          return;
        }
        sheet.getRange(sheetRowOld, c + 1).setValue(values[iNew][c]);
        values[iOld][c] = values[iNew][c];
      });
      sheet.getRange(cfg.DATA_START_ROW + iNew, idIdx + 1).setValue('');
      values[iNew][idIdx] = '';
    }
    sheet.getRange(sheetRowOld, idIdx + 1).setValue(newId);
    values[iOld][idIdx] = newId;
    moved++;
  });
  return moved;
}

/**
 * Accounts tab: the two rows of one pair become one. See the header of this
 * file for why the three writes come in this order.
 *
 * Rows are found by id each time, never by a remembered row number: deleting
 * a row moves every row below it.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet Accounts tab.
 * @param {string} oldId The row you named.
 * @param {string} newId The unnamed row with the live data.
 * @param {string} name Your name for the account, for the conflict report.
 * @param {!Array<!Object>} conflicts Appended to: {name, field, kept, dropped}.
 * @return {boolean} False when either row is no longer there (nothing written).
 */
function mergeAccountsRowPair_(sheet, oldId, newId, name, conflicts) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const idIdx = accountColIndex_('account_id');
  const updatedIdx = accountColIndex_('last_updated');
  if (idIdx !== updatedIdx + 1) {
    throw new Error('Accounts: last_updated and account_id are no longer side by side; update mergeAccountsRowPair_.');
  }

  const rowOf = function (id) {
    const lastRow = sheet.getLastRow();
    if (lastRow <= headerRow) return 0;
    const ids = sheet.getRange(headerRow + 1, idIdx + 1, lastRow - headerRow, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim() === id) return headerRow + 1 + i;
    }
    return 0;
  };
  const isEmpty = function (v) {
    return v === '' || v === null || v === undefined;
  };

  const oldRow = rowOf(oldId);
  const newRow = rowOf(newId);
  if (!oldRow || !newRow) return false;
  const mine = sheet.getRange(oldRow, 1, 1, numCols).getValues()[0];
  const live = sheet.getRange(newRow, 1, 1, numCols).getValues()[0];

  // (a) What you typed stays; a cell you left empty takes the new row's value;
  //     a cell both rows filled differently keeps yours and is reported.
  //     `include`: shown if either row was ticked (see the header of this file).
  //     Then the live balance, institution and bank name. Only cells that
  //     change are written. (credit_limit comes from the bridge when it has one.)
  CONFIG.ACCOUNTS_COLUMNS.forEach(function (col) {
    if (col.auto) return;
    const yours = mine[col.index];
    const theirs = live[col.index];
    if (col.key === 'include') {
      if (!isAccountIncluded_(yours) && isAccountIncluded_(theirs)) {
        sheet.getRange(oldRow, col.index + 1).setValue(true);
      }
      return;
    }
    if (isEmpty(theirs)) return;
    if (isEmpty(yours)) {
      sheet.getRange(oldRow, col.index + 1).setValue(theirs);
    } else if (String(yours) !== String(theirs)) {
      noteMergeConflict_(conflicts, name, col.key, yours, theirs);
    }
  });
  ['credit_limit', 'balance', 'institution', 'account_name'].forEach(function (key) {
    const idx = accountColIndex_(key);
    if (key === 'credit_limit' && isEmpty(live[idx])) return;
    sheet.getRange(oldRow, idx + 1).setValue(live[idx]);
  });

  // (b) The unnamed row goes. Until (c) the account has one row, under its old id.
  sheet.deleteRow(newRow);

  // (c) Your row takes the date of its data and the new id, in ONE write.
  const rowNow = rowOf(oldId);
  if (!rowNow) throw new Error('Accounts: the row of ' + oldId + ' disappeared during the merge.');
  sheet.getRange(rowNow, updatedIdx + 1, 1, 2).setValues([[live[updatedIdx], newId]]);
  return true;
}

/**
 * Asks the one Yes/No question of an update, and merges on Yes.
 * Anything but Yes - No, or closing the dialog - changes nothing.
 *
 * @param {!GoogleAppsScript.Base.Ui} ui
 * @param {!Array<{old: !Object, fresh: !Object}>} pairs From classifyAccounts_().
 * @return {{answer: string, merged: number, error: string, result: ?Object}}
 */
function askAndMergeAccountPairs_(ui, pairs) {
  const question = formatMergeQuestion_(pairs);
  const answer = ui.alert(question.title, question.text, ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) {
    log_('Merge offered for ' + pairs.length + ' pair(s); not accepted.');
    return { answer: 'no', merged: 0, error: '', result: null, unfinished: false };
  }
  try {
    const res = mergeAccountPairs_(
      pairs.map(function (p) {
        return { oldId: p.old.id, newId: p.fresh.id };
      })
    );
    return { answer: 'yes', merged: res.merged.length, error: '', result: res, unfinished: false };
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    log_('Merge did not finish: ' + msg);
    // `unfinished`: stopped after the Dashboard entries moved to the new ids.
    return { answer: 'yes', merged: 0, error: msg, result: null, unfinished: !!(e && e.mergeUnfinished) };
  }
}
