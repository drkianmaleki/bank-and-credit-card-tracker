/**
 * =============================================================================
 * Freshness.js  -  Is a bridge account's balance current, or NOT UPDATED?
 * =============================================================================
 *
 * WHY THIS EXISTS
 *   A sync "succeeds" for every account a bridge returns - but a bridge keeps
 *   returning an account, with its LAST KNOWN balance, even when it could not
 *   get new data from the institution (expired login, changed website, blocked
 *   connection). The sheet then shows a number that may be months old, with
 *   nothing to say so. That false impression is what this file prevents.
 *
 * THE SIGNAL
 *   SimpleFIN stamps each balance with the date it last got real data
 *   ("balance-date"). Sync stores it in Accounts.last_updated (column N). A
 *   healthy account shows today or yesterday; a dead one shows the day it died.
 *   The REASON is deliberately ignored: whatever went wrong, the remedy is the
 *   same - open the account yourself.
 *
 * THE RULE  (CONFIG.SETTINGS.BRIDGE_FRESH_DAYS, default 1)
 *   current      last_updated is today or yesterday      -> status ''
 *   not updated  last_updated is older, or missing        -> status 'Error'
 *   manual       manual-#### row, never synced            -> status 'M'
 *   Days are whole CALENDAR days in the spreadsheet timezone, so the rule
 *   matches what the date in last_updated looks like to a person.
 *
 * ONE RULE, FIVE USERS - keep them on these helpers so they can never disagree:
 *   Dashboard "Bridge status" column    bridgeStatusCell_()  (Dashboard.buildDashboardRow_)
 *   Accounts `bridge_status` column     bridgeStatusCell_()  (AccountsSync.writeAccountsBridgeStatus_)
 *   Update dialogs                      formatNotUpdatedForDialog_()
 *   Monthly email NOT UPDATED list      MonthlyJob.buildMonthlyReport_()
 *   Balance snapshots (skip leftovers)  BalanceHistory.appendBalanceSnapshots_()
 * =============================================================================
 */

/**
 * True for a manual account id ("manual-0001"). Manual rows are typed by hand
 * and never touched by a sync, so freshness does not apply to them.
 * @param {*} accountId
 * @return {boolean}
 */
function isManualAccountId_(accountId) {
  const prefix = CONFIG.SETTINGS.MANUAL_ID_PREFIX;
  return String(accountId || '').trim().indexOf(prefix) === 0;
}

/**
 * Calendar day number of an instant in a timezone (days since 1970-01-01).
 * Two instants on the same local calendar day give the same number whatever the
 * time of day - which is what makes "today or yesterday" mean what a person
 * reading the date column expects.
 * @param {!Date} date
 * @param {string} tz Spreadsheet timezone.
 * @return {number}
 */
function calendarDayNumber_(date, tz) {
  const p = Utilities.formatDate(date, tz, 'yyyy-M-d').split('-');
  return Math.round(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) / 86400000);
}

/**
 * Classifies one account against the freshness rule.
 *
 * Anything that is not a real Date counts as "undated" and is treated as NOT
 * updated. That includes a blank cell and stray text: when in doubt the answer
 * must be "check it yourself", never a silent all-clear.
 *
 * @param {*} accountId
 * @param {*} lastUpdated Accounts.last_updated cell value, or a fetched balance date.
 * @param {!Date} now
 * @param {string} tz Spreadsheet timezone.
 * @return {{state: string, ageDays: ?number, lastUpdated: ?Date}}
 *     state is 'manual' | 'current' | 'stale' | 'undated'.
 */
function accountFreshness_(accountId, lastUpdated, now, tz) {
  if (isManualAccountId_(accountId)) {
    return { state: 'manual', ageDays: null, lastUpdated: null };
  }
  if (!(lastUpdated instanceof Date) || isNaN(lastUpdated.getTime())) {
    return { state: 'undated', ageDays: null, lastUpdated: null };
  }
  const ageDays = calendarDayNumber_(now, tz) - calendarDayNumber_(lastUpdated, tz);
  return {
    state: ageDays > CONFIG.SETTINGS.BRIDGE_FRESH_DAYS ? 'stale' : 'current',
    ageDays: ageDays,
    lastUpdated: lastUpdated,
  };
}

/**
 * @param {{state: string}} freshness Result of accountFreshness_().
 * @return {boolean} True when the account's balance cannot be trusted.
 */
function isNotUpdated_(freshness) {
  return freshness.state === 'stale' || freshness.state === 'undated';
}

/**
 * Builds the "Bridge status" cell for one account. The SAME cell is written on
 * the Dashboard (column A) and on the Accounts tab (`bridge_status`), so the
 * two can never say different things about one account.
 *
 * WHY A FORMULA AND NOT THE WORD "Error"
 *   Fixed text is only true at the moment it is written. Three days later,
 *   without an update, it would still say "all fine" beside balances that are
 *   three days old - the exact false impression this column exists to prevent.
 *   The formula compares the date of the data with TODAY(), so an un-updated
 *   sheet turns to Error by itself, which is also the reminder to update.
 *
 *   Example:  =IF(TODAY()-DATE(2026,11,27)>1,"Error","")
 *   The date is the day SimpleFIN last got real data for that account; the 1
 *   is CONFIG.SETTINGS.BRIDGE_FRESH_DAYS. Same rule as accountFreshness_(),
 *   evaluated by the sheet instead of by the script.
 *
 *   The date is written INTO the formula rather than read from a neighbouring
 *   cell, so the cell has no references: it survives sorting, and it cannot
 *   show an error of its own.
 *
 *   Commas are the argument separator of this spreadsheet's locale (United
 *   States). A locale that writes decimals with a comma needs semicolons here.
 *
 * @param {{state: string, lastUpdated: ?Date}} freshness From accountFreshness_().
 * @param {string} tz Spreadsheet timezone.
 * @return {string} 'M', 'Error', or a formula.
 */
function bridgeStatusCell_(freshness, tz) {
  const status = CONFIG.BRIDGE_STATUS;
  if (freshness.state === 'manual') return status.MANUAL;
  if (!(freshness.lastUpdated instanceof Date)) return status.ERROR;

  const ymd = Utilities.formatDate(freshness.lastUpdated, tz, 'yyyy,M,d');
  return (
    '=IF(TODAY()-DATE(' + ymd + ')>' + CONFIG.SETTINGS.BRIDGE_FRESH_DAYS +
    ',"' + status.ERROR + '","' + status.OK + '")'
  );
}

/**
 * Splits freshly fetched accounts into those with current data and leftovers.
 * Works on the FETCHED balance date, before anything is written, so a caller
 * can decide what to do with a leftover balance (BalanceHistory skips it).
 * @param {!Array<!Object>} normalizedAccounts From normalizeSimpleFin_().
 * @param {!Date} now
 * @return {{current: !Array<!Object>, notUpdated: !Array<!Object>}}
 */
function splitFetchedAccountsByFreshness_(normalizedAccounts, now) {
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const current = [];
  const notUpdated = [];
  (normalizedAccounts || []).forEach(function (a) {
    const f = accountFreshness_(a.account_id, a.last_updated, now, tz);
    (isNotUpdated_(f) ? notUpdated : current).push(a);
  });
  return { current: current, notUpdated: notUpdated };
}

/**
 * Reads the Accounts tab and reports every BRIDGE account that is not updated.
 *
 * Reads the SHEET rather than a fetch result on purpose. After a sync the tab
 * holds the fetched date for every account the bridges returned, and the old
 * date for every account they did not (unreachable bridge, removed bridge,
 * account dropped by SimpleFIN). One read therefore covers every way an account
 * can go stale, with one rule.
 *
 * `included` are the accounts shown on the Dashboard (include = TRUE) - the
 * list to act on. `excluded` are stale rows you have already unticked.
 *
 * @param {!Date} now
 * @return {{
 *   bridgeAccounts: number,
 *   current: number,
 *   included: !Array<!Object>,
 *   excluded: !Array<!Object>
 * }} Items are {account_id, label, institution, link, lastUpdated, ageDays}.
 */
function readNotUpdatedAccounts_(now) {
  const report = { bridgeAccounts: 0, current: 0, included: [], excluded: [] };
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return report;

  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  values.forEach(function (row) {
    const acc = {};
    CONFIG.ACCOUNTS_COLUMNS.forEach(function (col) {
      acc[col.key] = row[col.index];
    });
    const id = String(acc.account_id || '').trim();
    if (!id) return;

    const f = accountFreshness_(id, acc.last_updated, now, tz);
    if (f.state === 'manual') return;

    report.bridgeAccounts++;
    if (!isNotUpdated_(f)) {
      report.current++;
      return;
    }

    const item = {
      account_id: id,
      label: dashboardNickname_(acc).trim() || id,
      institution: String(acc.institution || '').trim(),
      link: String(acc.link || '').trim(),
      lastUpdated: f.lastUpdated,
      ageDays: f.ageDays,
    };
    (isAccountIncluded_(acc.include) ? report.included : report.excluded).push(item);
  });

  // Grouped by institution: one sign-in usually covers several accounts.
  const byInstitutionThenLabel = function (a, b) {
    const i = a.institution.localeCompare(b.institution);
    return i !== 0 ? i : a.label.localeCompare(b.label);
  };
  report.included.sort(byInstitutionThenLabel);
  report.excluded.sort(byInstitutionThenLabel);
  return report;
}

/**
 * The date of an account's data, written out with its year so it reads the same
 * in any month: "Aug 16, 2026". "no date" when the bridge sent none.
 * @param {?Date} lastUpdated
 * @param {string} tz Spreadsheet timezone.
 * @return {string}
 */
function formatDataDate_(lastUpdated, tz) {
  if (!(lastUpdated instanceof Date)) return 'no date';
  return Utilities.formatDate(lastUpdated, tz, 'MMM d, yyyy');
}

/**
 * Everything after the account name in a NOT UPDATED line, e.g.
 * " -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank".
 *
 * The date comes straight after the name, because the date is the point of the
 * line. Parts are separated by " -- ". A store card's institution arrives as
 * "<product> by <issuer>" ("Bolt Bay Credit Card by Cyanbank"); its " by " is
 * shown as the same separator, so product and issuer read as two parts. Only a
 * lower-case " by " counts, so a name like "Stand By Me" is left alone.
 *
 * Shared by the plain-text line (dialogs, text email) and the HTML email, so
 * the two can never drift apart.
 *
 * @param {!Object} item An entry from readNotUpdatedAccounts_().
 * @param {string} tz Spreadsheet timezone.
 * @return {string}
 */
function notUpdatedLineTail_(item, tz) {
  const sep = ' -- ';
  const parts = [formatDataDate_(item.lastUpdated, tz)];
  if (item.institution) parts.push(String(item.institution).replace(/\s+by\s+/g, sep));
  return sep + parts.join(sep);
}

/**
 * One line per account, e.g.
 * "Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank".
 * @param {!Object} item An entry from readNotUpdatedAccounts_().
 * @param {string} tz Spreadsheet timezone.
 * @return {string}
 */
function formatNotUpdatedLine_(item, tz) {
  return item.label + notUpdatedLineTail_(item, tz);
}

/**
 * Text block for the update dialogs: the accounts to check by hand, first.
 * @param {!Object} report From readNotUpdatedAccounts_().
 * @return {string}
 */
function formatNotUpdatedForDialog_(report) {
  if (!report.included.length && !report.excluded.length) {
    return 'All ' + report.bridgeAccounts + ' bridge account(s) have current data.';
  }

  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const lines = [];
  if (report.included.length) {
    lines.push('NOT UPDATED (' + report.included.length + ') - check these yourself:');
    report.included.forEach(function (item) {
      lines.push('  ' + formatNotUpdatedLine_(item, tz));
    });
  } else {
    lines.push('Every account on the Dashboard has current data.');
  }
  if (report.excluded.length) {
    lines.push(
      'Also not updated, but unticked in `include`: ' + report.excluded.length + ' account(s).'
    );
  }
  return lines.join('\n');
}
