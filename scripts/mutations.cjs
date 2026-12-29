'use strict';
/**
 * The catalogue of planted bugs for scripts/mutation.cjs.
 *
 * Each entry breaks the project in ONE realistic way - the kind of slip a
 * future change could make by accident - inside a scratch copy. The checks and
 * tests must fail. An entry that does not fail ("got through") means a test is
 * missing or too weak; fix it by adding the test, never by deleting the entry.
 *
 * ADDING ONE
 *   - Every bug fix and every feature adds the bugs that would undo it, here.
 *   - `from` is the exact text to change and must occur exactly once in `file`
 *     (or set `all: true`). If the code it breaks is rewritten, the entry stops
 *     applying and `node scripts/mutation.cjs` says so: update it then.
 *   - `bug` says in one line what would go wrong for you if this slipped in.
 *
 * Shapes:  bug(id, area, file, from, to, text [, {all: true}])
 *          bugRe(id, area, file, regexp, replacement, text)
 *          appendTo(id, area, file, text, whatItBreaks)
 *          newFile(id, area, file, content, whatItBreaks [, {mayExist: true}])
 *
 * A new file must not exist yet. The one exception is a file that is MEANT to be
 * there once the GitHub files are installed (node scripts/install-ci.cjs): mark
 * it {mayExist: true}. The run then puts back what was there afterwards, and the
 * entry applies whether or not the installer has run.
 */

const cp = function () {
  return String.fromCodePoint.apply(null, arguments);
};

const list = [];
const bug = (id, area, file, from, to, text, opts) =>
  list.push(Object.assign({ id: id, area: area, file: file, from: from, to: to, bug: text }, opts || {}));
const bugRe = (id, area, file, re, to, text) => list.push({ id: id, area: area, file: file, re: re, to: to, bug: text });
const appendTo = (id, area, file, append, text) => list.push({ id: id, area: area, file: file, append: append, bug: text });
const newFile = (id, area, file, content, text, opts) =>
  list.push(Object.assign({ id: id, area: area, file: file, create: content, bug: text }, opts || {}));

// ================================================================== dates ===

bug('fresh-one-day-old', 'dates', 'Freshness.js',
  "ageDays > CONFIG.SETTINGS.BRIDGE_FRESH_DAYS ? 'stale' : 'current'",
  "ageDays >= CONFIG.SETTINGS.BRIDGE_FRESH_DAYS ? 'stale' : 'current'",
  'data from yesterday is called NOT UPDATED (a false alarm on every account, every morning)');
bug('fresh-two-days-old', 'dates', 'Freshness.js',
  "ageDays > CONFIG.SETTINGS.BRIDGE_FRESH_DAYS ? 'stale' : 'current'",
  "ageDays > CONFIG.SETTINGS.BRIDGE_FRESH_DAYS + 1 ? 'stale' : 'current'",
  'data from two days ago still counts as current (a dead bridge goes unnoticed)');
bug('age-sign-flipped', 'dates', 'Freshness.js',
  'calendarDayNumber_(now, tz) - calendarDayNumber_(lastUpdated, tz)',
  'calendarDayNumber_(lastUpdated, tz) - calendarDayNumber_(now, tz)',
  'the age of the data is negative: everything looks current, nothing is ever stale');
bug('day-number-month', 'dates', 'Freshness.js',
  'Number(p[1]) - 1, Number(p[2])', 'Number(p[1]), Number(p[2])',
  'months are off by one: ages are wrong around month ends and the 28/27/29 balance rule shifts');
bug('day-number-timezone', 'dates', 'Freshness.js',
  "Utilities.formatDate(date, tz, 'yyyy-M-d')", "Utilities.formatDate(date, 'UTC', 'yyyy-M-d')",
  "the sheet's time zone is ignored: an evening update in Chicago counts as tomorrow");
bug('undated-not-flagged', 'dates', 'Freshness.js',
  "freshness.state === 'stale' || freshness.state === 'undated'", "freshness.state === 'stale'",
  'an account with no date at all is never reported as NOT UPDATED');
bug('invalid-date-accepted', 'dates', 'Freshness.js',
  'if (!(lastUpdated instanceof Date) || isNaN(lastUpdated.getTime())) {', 'if (!(lastUpdated instanceof Date)) {',
  'an Invalid Date from the bridge is treated as a real date');
bug('manual-detected-wrongly', 'dates', 'Freshness.js',
  '.trim().indexOf(prefix) === 0;', '.trim().indexOf(prefix) === -1;',
  'hand-kept (manual) accounts are judged like bridge accounts and flagged NOT UPDATED');
bug('fetch-window-direction', 'dates', 'Sync.js',
  'd.setDate(d.getDate() - CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS);', 'd.setDate(d.getDate() + CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS);',
  'the transaction window starts in the FUTURE: no transactions are imported');
bug('archive-cutoff-direction', 'dates', 'Archive.js',
  'cutoff.setMonth(cutoff.getMonth() - CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS);',
  'cutoff.setMonth(cutoff.getMonth() + CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS);',
  'the archive cut-off lies in the future: every transaction is archived and removed from the live tab');
bug('archive-tx-compare', 'dates', 'Archive.js', 'if (posted < cutoff) {', 'if (posted > cutoff) {',
  'the RECENT transactions are archived and the old ones stay');
bug('archive-balance-compare', 'dates', 'Archive.js', 'if (d < cutoff) {', 'if (d > cutoff) {',
  'the recent balance readings are archived and the old ones stay');
bug('archive-balance-wrong-retention', 'dates', 'Archive.js',
  'cutoff.setMonth(cutoff.getMonth() - CONFIG.SETTINGS.BALANCE_RETENTION_MONTHS);',
  'cutoff.setMonth(cutoff.getMonth() - CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS);',
  'balance history is archived after 2 months instead of 12 (the charts lose their past)');
bug('balance-one-per-month', 'dates', 'BalanceHistory.js',
  "const todayKey = Utilities.formatDate(snapshotTime, tz, 'yyyy-MM-dd');",
  "const todayKey = Utilities.formatDate(snapshotTime, tz, 'yyyy-MM');",
  'every update overwrites the balance reading of the whole month instead of the day');
bug('simplefin-posted-seconds', 'dates', 'SimpleFinClient.js',
  'if (tx.posted) return new Date(tx.posted * 1000);', 'if (tx.posted) return new Date(tx.posted);',
  'SimpleFIN sends seconds; read as milliseconds every transaction is dated January 1970');
bug('simplefin-balance-date-seconds', 'dates', 'SimpleFinClient.js',
  "new Date(acc['balance-date'] * 1000)", "new Date(acc['balance-date'])",
  'every account looks 56 years old: all of them NOT UPDATED');
bug('simplefin-start-date-ms', 'dates', 'SimpleFinClient.js',
  'Math.floor(startDate.getTime() / 1000)', 'Math.floor(startDate.getTime())',
  'the start date sent to the bridge is in milliseconds: it returns nothing');
bug('monthly-trigger-day', 'dates', 'Triggers.js',
  '.onMonthDay(CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY)', '.onMonthDay(1)',
  'the monthly job is scheduled for the 1st instead of the 28th');
bug('monthly-trigger-hour', 'dates', 'Triggers.js',
  '.atHour(CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_HOUR)', '.atHour(0)',
  'the monthly job runs at midnight instead of 8 in the morning');

// ======================================================== retired ids (the new tab) ===

bug('retired-future-ignored', 'retired ids', 'RetiredIds.js',
  'if (f.ageDays < 0) {', 'if (f.ageDays < -100000) {',
  'a retired id dated in the FUTURE is silently suppressed instead of warned about');
bug('retired-fresh-ignored', 'retired ids', 'RetiredIds.js',
  "if (f.state === 'current') {", 'if (false) {',
  'a retired id that comes back with FRESH data is suppressed: an account that is live again disappears');
bug('retired-undated-ignored', 'retired ids', 'RetiredIds.js',
  "if (f.state === 'undated' || f.state === 'manual') {", "if (f.state === 'manual') {",
  'a retired id with no usable date is suppressed instead of warned about (when in doubt, warn)');
bug('retired-same-day-newer', 'retired ids', 'RetiredIds.js',
  'calendarDayNumber_(f.lastUpdated, tz) > recorded.day', 'calendarDayNumber_(f.lastUpdated, tz) >= recorded.day',
  'data dated exactly on the retirement day is treated as newer: a warning on every update, forever');
bug('retired-newer-ignored', 'retired ids', 'RetiredIds.js',
  'calendarDayNumber_(f.lastUpdated, tz) > recorded.day', 'calendarDayNumber_(f.lastUpdated, tz) > recorded.day + 100000',
  'data NEWER than the retirement date is suppressed: genuinely new activity on an old id is hidden');
bug('retired-bad-date-ignored', 'retired ids', 'RetiredIds.js',
  "if (recorded.kind === 'bad') {", 'if (false) {',
  'a last_data_on that cannot be read is suppressed instead of warned about');
bug('retired-live-account-ignored', 'retired ids', 'RetiredIds.js',
  'if (!line || hasOwn_(onTab, a.account_id)) {', 'if (!line) {',
  'a retired id that is ON the Accounts tab is ignored: a live account silently stops updating');
bug('retired-inactive-line-used', 'retired ids', 'RetiredIds.js',
  'if (l.active) active[l.old_id] = l;', 'active[l.old_id] = l;',
  'a line you switched off (active = no) still suppresses its id');
bug('retired-transactions-kept', 'retired ids', 'RetiredIds.js',
  'return !hasOwn_(ignoredIds, t.account_id);', 'return true;',
  'the transactions of an ignored id are still imported (they come back under the old id)');
bug('retired-warning-dropped', 'retired ids', 'RetiredIds.js',
  'warnings.push(verdict.warning);', '',
  'the warning for a retired id that was NOT ignored is never shown');
bug('retired-last-seen-not-written', 'retired ids', 'RetiredIds.js',
  'markRetiredIdsSeen_(record, ignoredIds, now, tz);', '',
  'the last_seen column is never updated: you cannot tell whether the bridges still send an old id');
bug('retired-lost-tab-recreated-empty', 'retired ids', 'RetiredIds.js',
  '} else if (everExisted) {', '} else if (false) {',
  'a deleted Retired ids tab with no backup is recreated from the built-in list instead of STOPPING the update');
bug('retired-backup-ignored', 'retired ids', 'RetiredIds.js',
  'if (backup) {\n      sheet = createRetiredIdsTab_(backup.lines, leftOver);', 'if (false) {\n      sheet = createRetiredIdsTab_(backup.lines, leftOver);',
  'a deleted tab is NOT rebuilt from its backup copy');
bug('retired-deleted-lines-not-restored', 'retired ids', 'RetiredIds.js',
  'if (backup && !out.restored) {', 'if (false) {',
  'a line deleted from the tab by accident is not put back');
bug('retired-header-damage-ignored', 'retired ids', 'RetiredIds.js',
  'let read = readRetiredIdsTab_(sheet, tz);\n  if (read.headerError) {', 'let read = readRetiredIdsTab_(sheet, tz);\n  if (false) {',
  'a damaged header row on the Retired ids tab is not noticed: the update reads garbage');
bug('retired-init-never-recorded', 'retired ids', 'RetiredIds.js',
  'if (!everExisted || out.created || out.restored) props.setProperty(initKey, now.toISOString());', '',
  'the record is never marked as existing, so a deleted tab is later treated as "never existed"');
bug('retired-backup-not-written', 'retired ids', 'RetiredIds.js',
  'if (!writeRetiredIdsBackup_(read.lines, now)) {', 'if (false && !writeRetiredIdsBackup_(read.lines, now)) {',
  'the backup copy of the Retired ids is never written');
bug('retired-building-mark-not-set', 'retired ids', 'RetiredIds.js',
  "props.setProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING, 'yes');", '',
  'an update cut short while the tab was made leaves an empty tab that stops every later update');
bug('retired-building-mark-not-cleared', 'retired ids', 'RetiredIds.js',
  'props.deleteProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING);', '',
  'the "being built" mark stays for ever, so a tab you empty on purpose is silently refilled', { all: true });
bugRe('retired-seed-id-typo', 'retired ids', 'Config.js',
  /(RETIRED_IDS_SEED: \[\s*\{ old_id: ')ACT-/, '$1ACX-',
  'one of the seven built-in retired ids has a typo, so that old account would come back as a new one');
bug('retired-date-month', 'retired ids', 'RetiredIds.js',
  'const ms = Date.UTC(y, mo - 1, d);', 'const ms = Date.UTC(y, mo, d);',
  'every last_data_on is read as an invalid date: the tab warns about all seven ids on every update');
bug('retired-blank-active-off', 'retired ids', 'RetiredIds.js',
  "if (t === '' || t === 'yes' || t === 'y' || t === 'true') return { on: true };", "if (t === 'yes' || t === 'y' || t === 'true') return { on: true };",
  'a blank active cell switches a retired id OFF (an empty cell should count as yes)');

// ============================================ accounts: unknown, new, merged ===

bug('pair-ambiguous', 'accounts', 'AccountChecks.js',
  'if (fresh.length !== 1 || dead.length !== 1) return;', 'if (fresh.length < 1 || dead.length < 1) return;',
  'two candidates with the same last digits are paired anyway: the merge could join different accounts');
bug('pair-with-named', 'accounts', 'AccountChecks.js',
  'const group = r.notUpdated ? deadByDigits : r.named ? null : freshByDigits;', 'const group = r.notUpdated ? deadByDigits : freshByDigits;',
  'an account YOU named is offered as the new half of a merge');
bug('pair-without-digits', 'accounts', 'AccountChecks.js',
  'if (!r.digits) return;', '',
  'accounts with no last digits at all are grouped together as the same account');
bug('named-reported-as-new', 'accounts', 'AccountChecks.js',
  'if (r.named || hasOwn_(paired, r.id)) return;', 'if (hasOwn_(paired, r.id)) return;',
  'accounts you already named are reported as NEW ACCOUNTS on every update');
bug('digits-length', 'accounts', 'AccountChecks.js',
  String.raw`(\d{3,6})`, String.raw`(\d{4})`,
  'account tails that are not exactly 4 digits are no longer recognised');
bug('renamed-nickname-lost', 'accounts', 'AccountChecks.js',
  "nickname: rec && rec.named ? rec.name : '',", "nickname: '',",
  'the report of an account the institution renamed no longer says which of YOUR accounts it is');
bug('missing-guard-off', 'accounts', 'AccountChecks.js',
  'if (hasOwn_(atStart, id)) return;', 'if (false) return;',
  'every remembered account is reported as missing from the Accounts tab');
bug('missing-during-guard-off', 'accounts', 'AccountChecks.js',
  'if (hasOwn_(atEnd, r.id)) return;', '',
  'every account is reported as lost during the update');
bug('merge-deletes-wrong-row', 'accounts', 'AccountMerge.js',
  'sheet.deleteRow(newRow);', 'sheet.deleteRow(oldRow);',
  'the merge deletes YOUR row (with your nickname and notes) instead of the unnamed duplicate');
bug('merge-history-not-moved', 'accounts', 'AccountMerge.js',
  'copy[idIdx] = newId;', 'copy[idIdx] = id;',
  "the account's balance history and transactions stay on the old id", { all: true });
bug('merge-live-values-not-taken', 'accounts', 'AccountMerge.js',
  "['credit_limit', 'balance', 'institution', 'account_name'].forEach(function (key) {", '[].forEach(function (key) {',
  'after the merge the row keeps the OLD balance and bank name');
bug('merge-empty-not-filled', 'accounts', 'AccountMerge.js',
  'if (isEmpty(yours)) {', 'if (false) {',
  'what the bridge knows (and you left empty) is not carried onto your row');
bug('merge-conflict-unreported', 'accounts', 'AccountMerge.js',
  'noteMergeConflict_(conflicts, name, col.key, yours, theirs);', '',
  'when your typed value and the bridge differ, the pop-up no longer says what was dropped');
bug('merge-nickname-not-carried', 'accounts', 'AccountMerge.js',
  'copy[nickIdx] = displayByNewId[newId];', '',
  'merged transactions keep the unnamed row\'s label instead of your nickname');
bug('merge-live-rows-not-relabelled', 'accounts', 'AccountMerge.js',
  'if (hasOwn_(displayByNewId, id) && row[nickIdx] !== displayByNewId[id]) {', 'if (false) {',
  'transactions already under the new id keep the unnamed label, so one account shows under two names');
bug('merge-colour-lost', 'accounts', 'AccountMerge.js',
  'colours[renames[oldId]] = colours[oldId];', '',
  'the chart colour of a merged account is lost');
bug('merge-balance-duplicates-kept', 'accounts', 'AccountMerge.js',
  "if (hasOwn_(liveDays, newId + '|' + dayOf(row[dateIdx]))) {", 'if (false) {',
  'the merged history has two balance readings for the same account and day');
bug('merge-transaction-duplicates-kept', 'accounts', 'AccountMerge.js',
  'if (key && hasOwn_(unmatchedLive, key) && unmatchedLive[key] > 0) {', 'if (false) {',
  'transactions that exist under both ids are listed twice after the merge');
bug('merge-unfinished-not-flagged', 'accounts', 'AccountMerge.js',
  "if (e !== null && typeof e === 'object') e.mergeUnfinished = true;", '',
  'after a half-finished merge the Dashboard is rebuilt anyway and drops what you typed there');

// ======================================================= transactions & balances ===

bug('tx-dedupe-off', 'transactions', 'TransactionsSync.js',
  '    if (existingRow) {\n      sheet.getRange(existingRow, 1, 1, numCols).setValues([row]);',
  '    if (false) {\n      sheet.getRange(existingRow, 1, 1, numCols).setValues([row]);',
  'every update appends every transaction again (duplicates)');
bug('tx-row-offset', 'transactions', 'TransactionsSync.js',
  'idToRow[id] = headerRow + 1 + i;', 'idToRow[id] = headerRow + i;',
  'an existing transaction is rewritten on the row ABOVE it, overwriting a neighbour');
bug('tx-first-date-overwritten', 'transactions', 'TransactionsSync.js',
  'row[postedIdx] = already;', 'row[postedIdx] = firstSeen;',
  'an undated transaction gets a new date on every update (its date creeps forward)');
bug('balance-same-day-compare', 'transactions', 'BalanceHistory.js',
  "if (Utilities.formatDate(d, tz, 'yyyy-MM-dd') === todayKey) {", "if (Utilities.formatDate(d, tz, 'yyyy-MM-dd') !== todayKey) {",
  'a second update in a day appends again, and an old reading is overwritten instead of today\'s');
bug('balance-stale-accounts-recorded', 'transactions', 'BalanceHistory.js',
  'const current = split.current;', 'const current = split.current.concat(split.notUpdated);',
  'a NOT UPDATED account gets a fresh-looking balance reading every day');
bug('balance-wrong-id', 'transactions', 'BalanceHistory.js',
  'row[idIdx] = a.account_id;', 'row[idIdx] = a.account_name;',
  'balance readings are saved under the account NAME instead of its id');
bug('balance-wrong-column', 'transactions', 'BalanceHistory.js',
  'sheet.getRange(existingRow, balIdx + 1).setValue(a.balance);', 'sheet.getRange(existingRow, balIdx).setValue(a.balance);',
  "today's balance is written into the wrong column");
bug('simplefin-http-error-ignored', 'simplefin', 'SimpleFinClient.js',
  'if (code !== 200) {', 'if (code >= 500) {',
  'a refused request (401, 403, 429) is read as an answer: the update carries on with nothing');
bug('simplefin-auth-wrong', 'simplefin', 'SimpleFinClient.js',
  "Utilities.base64Encode(user + ':' + pass)", 'Utilities.base64Encode(user + pass)',
  'the bridge login is malformed: every bridge says it is not authorised');
bug('simplefin-trailing-slash', 'simplefin', 'SimpleFinClient.js',
  String.raw`base = base.replace(/\/+$/, '');`, '',
  'a bridge address with a trailing slash produces a double slash and fails');
bug('simplefin-tx-id', 'simplefin', 'SimpleFinClient.js',
  'transaction_id: String(tx.id),', 'transaction_id: String(acc.id),',
  'all transactions of an account share one id, so all but one are treated as duplicates');
bug('simplefin-amount-text', 'simplefin', 'SimpleFinClient.js',
  'amount: toNumber_(tx.amount),', 'amount: tx.amount,',
  'amounts stay as text: sums and the Dashboard break');
bug('simplefin-balance-text', 'simplefin', 'SimpleFinClient.js',
  'balance: toNumber_(acc.balance),', 'balance: acc.balance,',
  'balances stay as text');
bug('number-nan-kept', 'simplefin', 'Utils.js',
  "return isNaN(n) ? '' : n;", 'return n;',
  'a balance the bridge sends as "n/a" becomes NaN and spreads through the sheet');

// ============================================================ the Dashboard ===

bug('dash-total-range', 'dashboard', 'Dashboard.js',
  "plannedLetter + lastDataRow + ')'", "plannedLetter + (lastDataRow - 1) + ')'",
  'Total Planned leaves out the last account');
bug('dash-remaining-reversed', 'dashboard', 'Dashboard.js',
  "'=' + budgetCell + '-' + totalCell", "'=' + totalCell + '-' + budgetCell",
  'Remaining is Total Planned minus Budget instead of Budget minus Total Planned');
bug('dash-budget-lost', 'dashboard', 'Dashboard.js',
  "budgetValue !== undefined && budgetValue !== null ? budgetValue : ''", "''",
  'the Budget you typed is erased by every rebuild');
bug('dash-planned-lost', 'dashboard', 'Dashboard.js',
  "row[dashboardColIndex_('planned')] = kept.planned || '';", "row[dashboardColIndex_('planned')] = '';",
  'the Planned amounts you typed are erased by every rebuild');
bug('dash-extra-lost', 'dashboard', 'Dashboard.js',
  "row[dashboardColIndex_('extra')] = kept.extra || '';", "row[dashboardColIndex_('extra')] = '';",
  'the Extra amounts you typed are erased by every rebuild');
bug('dash-min-payment-lost', 'dashboard', 'Dashboard.js',
  "row[dashboardColIndex_('min_payment')] = kept.min_payment || '';", "row[dashboardColIndex_('min_payment')] = '';",
  'the Min payments you typed are erased by every rebuild');
bug('dash-statement-lost', 'dashboard', 'Dashboard.js',
  "row[dashboardColIndex_('statement_balance')] = kept.statement_balance || '';", "row[dashboardColIndex_('statement_balance')] = '';",
  'the Statement balances you typed are erased by every rebuild');
bug('dash-planned-read-wrong', 'dashboard', 'Dashboard.js',
  'planned: row[plannedIdx],', 'planned: row[extraIdx],',
  'what you typed under Planned comes back under the wrong account figure');
bug('dash-id-column', 'dashboard', 'Dashboard.js',
  "row[dashboardColIndex_('account_id')] = acc.account_id;", "row[dashboardColIndex_('account_id')] = acc.account_name;",
  'the hidden id column holds the name, so your entries cannot be matched to their account');
bug('dash-balance-blank', 'dashboard', 'Dashboard.js',
  "acc.balance !== undefined && acc.balance !== null ? acc.balance : ''", "''",
  'the Dashboard shows no balances');
bug('blank-include-counts', 'dashboard', 'Utils.js',
  'if (!s) return false;', 'if (!s) return true;',
  'an account whose Include cell is blank appears on the Dashboard');

// ======================================================= crashes: the five fixes ===

bug('revert-archive-tx-one-write', 'crash safety', 'Archive.js',
  '(found by crash.test.cjs).\n  writeRewrittenRows_(sheet, keep, data.length, 0, numCols);',
  '(found by crash.test.cjs).\n  sheet.getRange(headerRow + 1, 1, data.length, numCols).clearContent();\n  if (keep.length) {\n    sheet.getRange(headerRow + 1, 1, keep.length, numCols).setValues(keep);\n  }',
  'the live Transaction tab is cleared before it is rewritten: a failure in between leaves it EMPTY');
bug('revert-archive-balance-one-write', 'crash safety', 'Archive.js',
  '// ONE write, as for the transactions above: never clear first and write second.\n  writeRewrittenRows_(sheet, keep, data.length, 0, numCols);',
  '// ONE write, as for the transactions above: never clear first and write second.\n  sheet.getRange(headerRow + 1, 1, data.length, numCols).clearContent();\n  if (keep.length) {\n    sheet.getRange(headerRow + 1, 1, keep.length, numCols).setValues(keep);\n  }',
  'the live Balance tab is cleared before it is rewritten: a failure in between leaves it EMPTY');
bug('revert-archive-year-header', 'crash safety', 'Archive.js',
  'if (!sheet) sheet = archiveSpreadsheet.insertSheet(name);\n  if (sheet.getLastRow() === 0) {',
  'if (!sheet) {\n    sheet = archiveSpreadsheet.insertSheet(name);',
  'a year tab left empty by a cut-short run never gets its header, and the first archived row takes its place',
  { all: true });
bug('revert-dashboard-one-write', 'crash safety', 'Dashboard.js',
  'const rowsBefore = Math.max(0, sheet.getLastRow() - cfg.DATA_START_ROW + 1);',
  'const rowsBefore = 0;\n  sheet.getRange(cfg.DATA_START_ROW, 1, Math.max(1, sheet.getMaxRows() - cfg.DATA_START_ROW + 1), numCols).clearContent();',
  'the Dashboard table is cleared before it is rewritten: a failure in between wipes what you typed');
bug('update-precheck-tabs', 'crash safety', 'Sync.js',
  '[CONFIG.TABS.ACCOUNTS, CONFIG.TABS.BALANCE, CONFIG.TABS.TRANSACTION].forEach(function (tab) {', '[CONFIG.TABS.ACCOUNTS].forEach(function (tab) {',
  'a missing Balance or Transaction tab is found only after the Accounts tab was already updated');
bug('update-precheck-empty-accounts', 'crash safety', 'Sync.js',
  'getSheet_(CONFIG.TABS.ACCOUNTS).getLastRow() < CONFIG.SETTINGS.HEADER_ROW', 'getSheet_(CONFIG.TABS.ACCOUNTS).getLastRow() < -1',
  'an Accounts tab emptied completely is not noticed: the update half-writes into it');

// ================================================ monthly job, e-mail, report ===

bug('monthly-skipped-echo', 'monthly job', 'MonthlyJob.js',
  "'Skipped: the bridges could not be fetched.'", "'The bridges could not be fetched.'",
  'a bridge outage is reported three times in the monthly e-mail instead of once',
  { all: true });
bug('html-amp-not-escaped', 'monthly job', 'Utils.js',
  ".replace(/&/g, '&amp;')", '',
  'an account name containing & breaks the monthly e-mail');
bug('html-lt-not-escaped', 'monthly job', 'Utils.js',
  ".replace(/</g, '&lt;')", '',
  'an account name containing < is read as HTML in the monthly e-mail');

// =========================== characters, syntax, structure, and what may leave ===

// Visible symbols (arrows, dashes, accents) are allowed on purpose; it is the INVISIBLE and DAMAGED ones that broke a push.
appendTo('stray-damaged-character', 'characters', 'Utils.js', '\n// ' + cp(0xffff) + '\n',
  'a damaged character (U+FFFF) in the code: Node runs it, Google refuses the first update after the push');
appendTo('stray-text-direction-control', 'characters', 'Utils.js', '\n// ' + cp(0x202e) + ' reads backwards\n',
  'an invisible text-direction control: code reads differently from how it runs');
appendTo('stray-non-breaking-space', 'characters', 'Utils.js', '\nvar spacey_ =' + cp(0xa0) + '1;\n',
  'a non-breaking space pasted into code: it looks like a space and is not one');
bug('zero-width-space-in-string', 'characters', 'Dashboard.js',
  "labelCol).setValue('Budget');", "labelCol).setValue('Bud" + cp(0x200b) + "get');",
  'an invisible character in a label: the Budget row can no longer be found');
appendTo('syntax-error', 'characters', 'Subscriptions.js', '\nfunction brokenByTest_( {\n',
  'a JavaScript syntax error: Google would refuse the whole project');
appendTo('duplicate-function', 'characters', 'Subscriptions.js', '\nfunction padZeros_(n, width) {\n  return String(n);\n}\n',
  'a second function with an existing name: one silently replaces the other in Apps Script');
bug('menu-points-nowhere', 'characters', 'Menu.js',
  ".addItem('Update everything (no report)', 'menuUpdateEverything')", ".addItem('Update everything (no report)', 'menuUpdateEverythingTypo')",
  'a menu item that does nothing when clicked');
bug('menu-report-points-nowhere', 'characters', 'Menu.js',
  ".addItem('Update everything (report)', 'menuUpdateEverythingReport')", ".addItem('Update everything (report)', 'menuUpdateEverythingReportTypo')",
  'the item that should make the report files does nothing when clicked');
newFile('workflow-deploys', 'what may leave', 'scripts/ci/zz-planted.yml',
  'name: planted\non:\n  push:\n  pull_request:\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx clasp push\n',
  'a workflow that pushes to your live spreadsheet');
newFile('workflow-uses-secret', 'what may leave', 'scripts/ci/zz-planted.yml',
  'name: planted\non:\n  push:\n  pull_request:\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "${{ secrets.SOME_TOKEN }}"\n',
  'a workflow that reads a stored secret');
newFile('workflow-only-on-main', 'what may leave', 'scripts/ci/zz-planted.yml',
  'name: planted\non:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node scripts/run-all.cjs\n',
  'a workflow that checks only the main branch and ignores pull requests');
bugRe('tests-folder-pushed-to-google', 'what may leave', '.claspignore',
  /^scripts\/\*\*\s*$/m, '',
  'the scripts folder (tests, fixtures) would be uploaded to your Google project');
bug('manifest-wide-scope', 'what may leave', 'appsscript.json',
  '"https://www.googleapis.com/auth/script.send_mail"', '"https://mail.google.com/"',
  'the script asks Google for full access to your whole mailbox, not just permission to send');

// ======================================= edge cases (found by the random-bug check) ===
// Each of these is a small rule that nothing was watching until scripts/tests/edge-cases.test.cjs
// and scripts/tests/plots.test.cjs were written. They are here so that watch is itself checked.

bug('edge-impossible-date-accepted', 'edge cases', 'RetiredIds.js',
  'if (back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d) {',
  'if (back.getUTCFullYear() === y) {',
  'a day that does not exist (31 Feb) is accepted and quietly becomes another day, so an account is ignored on a guess');
bug('edge-year-below-100-accepted', 'edge cases', 'RetiredIds.js',
  'if (back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d) {',
  'if (back.getUTCMonth() === mo - 1 && back.getUTCDate() === d) {',
  'the year 0099 is read as 1999, so a mistyped year is accepted');
bug('edge-unknown-active-guessed-on', 'edge cases', 'RetiredIds.js',
  'return { on: false, bad: retiredText_(value) };', 'return { on: true };',
  'a word the script does not understand in the active cell switches the line ON');
bug('edge-judge-same-day-is-newer', 'edge cases', 'RetiredIds.js',
  'calendarDayNumber_(f.lastUpdated, tz) > recorded.day', 'calendarDayNumber_(f.lastUpdated, tz) >= recorded.day',
  'data from the very day the account was retired counts as newer, so the retired account comes back every time');
bug('edge-judge-utc-day', 'edge cases', 'RetiredIds.js',
  'calendarDayNumber_(f.lastUpdated, tz) > recorded.day', "calendarDayNumber_(f.lastUpdated, 'UTC') > recorded.day",
  'the day of the data is read in UTC, so an evening reading counts as the next day');
bug('edge-judge-wrong-reason', 'edge cases', 'RetiredIds.js',
  "why: recorded.kind === 'ok' ? 'frozen' : 'old'", "why: recorded.kind === 'ok' ? 'old' : 'frozen'",
  'the reason an account was ignored is swapped');
bug('edge-judge-future-not-flagged', 'edge cases', 'RetiredIds.js',
  'if (f.ageDays < 0) {', 'if (f.ageDays < -100000) {',
  'data dated in the future is treated as current data, with the wrong reason');
bug('edge-judge-bad-date-ignored', 'edge cases', 'RetiredIds.js',
  "if (recorded.kind === 'bad') {", "if (recorded.kind === 'never') {",
  'a last_data_on nobody can read is treated like a blank one, so the account is ignored on a guess');
bug('edge-judge-current-ignored', 'edge cases', 'RetiredIds.js',
  "if (f.state === 'current') {", "if (f.state === 'never') {",
  'a retired id that comes back with fresh data and no recorded day is ignored');
bug('edge-judge-lead-no-replacement', 'edge cases', 'RetiredIds.js',
  "(line.new_id ? ', replaced by ' + line.new_id + ',' : '') + ' ';", "'' + ' ';",
  'the warning no longer says which account replaced the retired one');
bug('edge-backup-damaged-read-as-empty', 'edge cases', 'RetiredIds.js',
  "(treated as missing): ' + (e && e.message ? e.message : e));\n    return null;",
  "(treated as missing): ' + (e && e.message ? e.message : e));\n    return { at: '', lines: [] };",
  'a damaged backup is read as an empty one, so a deleted tab is rebuilt with no lines');
bug('edge-backup-off-flag-lost', 'edge cases', 'RetiredIds.js',
  "l.active = l.active !== 'no';", 'l.active = true;',
  'a line you switched off comes back switched on after the tab is rebuilt from the backup');
bug('edge-backup-time-lost', 'edge cases', 'RetiredIds.js',
  "return { at: String(data.at || ''), lines: lines };", "return { at: '', lines: lines };",
  'the time of the backup is lost');
bug('edge-backup-save-failure-silent', 'edge cases', 'RetiredIds.js',
  'if (!writeRetiredIdsBackup_(read.lines, now)) {', "if (writeRetiredIdsBackup_(read.lines, now) === 'never') {",
  'a backup that could not be saved goes unnoticed, so you think the tab is safe when it is not');
bug('edge-backup-save-failure-silent-added', 'edge cases', 'RetiredIds.js',
  'if (!writeRetiredIdsBackup_(after.lines, now)) {', "if (writeRetiredIdsBackup_(after.lines, now) === 'never') {",
  'a line added by the merge is not backed up, and nothing says so');
bugRe('edge-backup-write-claims-success', 'edge cases', 'RetiredIds.js',
  /(could not be saved: ' \+ \(e && e\.message \? e\.message : e\)\);\s*)return false;/, '$1return true;',
  'a backup that failed to save is reported as saved');
bug('edge-protect-duplicates', 'edge cases', 'RetiredIds.js',
  'if (existing[i].getDescription() === description) {', "if (existing[i].getDescription() === description + 'x') {",
  'every update adds one more protection to the tab');
bug('edge-protect-locks-tab', 'edge cases', 'RetiredIds.js',
  '    protection.setWarningOnly(true);\n    return true;', '    protection.setWarningOnly(false);\n    return true;',
  'the tab is locked for everyone including you, so you cannot edit it on purpose');
bug('edge-protect-not-restored', 'edge cases', 'RetiredIds.js',
  'if (!existing[i].isWarningOnly()) existing[i].setWarningOnly(true);', '',
  'a protection someone switched to "locked" stays locked');
bugRe('edge-protect-failure-claims-success', 'edge cases', 'RetiredIds.js',
  /(Could not protect the tab "' \+ sheet\.getName\(\) \+ '" \(ignored\): ' \+ \(e && e\.message \? e\.message : e\)\);\s*)return false;/, '$1return true;',
  'a tab that could not be protected is reported as protected');
bug('edge-recipient-owner-fallback-dropped', 'edge cases', 'MonthlyJob.js',
  "return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '';", "return Session.getActiveUser().getEmail() || '';",
  'when the signed-in user has no address the report has nowhere to go');
bug('edge-recipient-not-trimmed', 'edge cases', 'MonthlyJob.js',
  "const configured = String(CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO || '').trim();", "const configured = String(CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO || '');",
  'a space after the address makes the email undeliverable');
bug('edge-email-ok-part-html', 'edge cases', 'MonthlyJob.js',
  "if (ok.length || (hiddenNote && !stale.length)) {\n    h.push(monthlyHtmlHeading_('OK', '#137333'));", "if (ok.length) {\n    h.push(monthlyHtmlHeading_('OK', '#137333'));",
  'the note about hidden accounts is missing from the HTML email when nothing else is listed');
bug('edge-email-ok-part-text', 'edge cases', 'MonthlyJob.js',
  "if (ok.length || (hiddenNote && !stale.length)) {\n    t.push('OK');", "if (ok.length) {\n    t.push('OK');",
  'the note about hidden accounts is missing from the plain-text email when nothing else is listed');
bug('edge-email-note-twice-html', 'edge cases', 'MonthlyJob.js',
  'if (hiddenNote && !stale.length) h.push(note(hiddenNote));', 'if (hiddenNote) h.push(note(hiddenNote));',
  'the hidden-accounts note appears twice in the HTML email');
bug('edge-email-note-twice-text', 'edge cases', 'MonthlyJob.js',
  'if (hiddenNote && !stale.length) t.push(hiddenNote);', 'if (hiddenNote) t.push(hiddenNote);',
  'the hidden-accounts note appears twice in the plain-text email');
bug('edge-bridge-id-takes-last', 'edge cases', 'SimpleFinClient.js',
  'if (!isNaN(n) && n > max) max = n;', 'if (!isNaN(n)) max = n;',
  'the next bridge number comes from the last bridge, not the highest, and can reuse a number');
bug('edge-column-first-not-found', 'edge cases', 'Utils.js',
  "if (idx < 0) throw new Error('Column \"' + columnKey", "if (idx <= 0) throw new Error('Column \"' + columnKey",
  'the first column of a tab is reported as missing');
bug('edge-account-column-unknown-silent', 'edge cases', 'Utils.js',
  "if (!col) throw new Error('Unknown Accounts column key: ' + key);", 'if (!col) return 0;',
  'a misspelled column name silently reads the first column');
bug('edge-apr-ratio-text', 'edge cases', 'Utils.js',
  'if (pct > 0 && pct <= 1) pct = pct * 100;', '',
  'a rate typed as 0.2 shows as 0.2% instead of 20%');
bug('edge-apr-ratio-one', 'edge cases', 'Utils.js',
  'if (n > 0 && n <= 1) n = n * 100;', 'if (n > 0 && n < 1) n = n * 100;',
  'a ratio of exactly 1 shows as 1% instead of 100%');
bug('edge-apr-trailing-zeros', 'edge cases', 'Utils.js',
  "toFixed(2).replace(/\\.?0+$/, '')", 'toFixed(2)',
  'rates show as 5.00% instead of 5%', { all: true });

// ==================================================================== plots ===

bug('plots-month-rule-any-day', 'plots', 'Plots.js',
  '    if (days.hasOwnProperty(day)) return days[day];\n  }\n  return undefined;\n}',
  '    if (days.hasOwnProperty(day)) return days[day];\n  }\n  return days[Object.keys(days)[0]];\n}',
  'a month with no reading on the 27th, 28th or 29th shows a reading from some other day as if it were the 28th');
bug('plots-month-rule-order', 'plots', 'Config.js',
  'BALANCE_SNAPSHOT_DAYS: [28, 27, 29],', 'BALANCE_SNAPSHOT_DAYS: [28, 29, 27],',
  'the plot takes the 29th before the 27th (the closed 28/27/29 rule is changed)');
bug('plots-day-in-utc', 'plots', 'Plots.js',
  'const day = d.getDate();', 'const day = d.getUTCDate();',
  'a balance read on the evening of the 28th is filed under the 29th, so the chart shows the wrong reading');
bug('plots-month-before', 'plots', 'Plots.js',
  'new Date(now.getFullYear(), now.getMonth() - i, 1)', 'new Date(now.getFullYear(), now.getMonth() - i - 1, 1)',
  'every chart ends a month early');
bug('plots-mixed-sign-or', 'plots', 'Plots.js',
  'return hasPositive && hasNegative;', 'return hasPositive || hasNegative;',
  'every chart is treated as mixing positive and negative amounts');
bug('plots-blank-total-as-zero', 'plots', 'Plots.js',
  "return any ? sum : '';", 'return sum;',
  'a group with no balances at all shows 0 instead of nothing');
bug('plots-ticked-value-not-trimmed', 'plots', 'Plots.js',
  "return !!set[String(a[field] || '').trim()];", "return !!set[String(a[field] || '')];",
  'an account whose type has a stray space is left out of the chart');
bug('plots-ticked-gone-account-kept', 'plots', 'Plots.js',
  '    return checked.filter(function (id) {\n      return !!allowed[id];\n    });', '    return checked;',
  'an account that no longer exists is still plotted');
bug('plots-dropdown-skips-blank', 'plots', 'ConfigSheet.js',
  'if (!v) break;', 'if (!v) continue;',
  'a list shows the entries below a blank row, and the blank row itself can be ticked');
bug('plots-gap-label-short', 'plots', 'Plots.js',
  'monthLabel: plotsMonthLabel_(months[i].date, tz),', 'monthLabel: labels[i],',
  'the note about a missing balance names only the month, not the year');
bug('plots-bad-balance-kept', 'plots', 'Plots.js',
  "if (!id || !(d instanceof Date) || bal === '') return;", 'if (!id || !(d instanceof Date)) return;',
  'a balance that is not a number is charted as 0');

// ============================================================ the test tools ===
// The pretend spreadsheet is what every test runs on. If it gets looser than
// Google Sheets, bugs pass here and fail on your real sheet.

bug('fake-accepts-empty-range', 'test tools', 'scripts/fake-apps-script.cjs',
  'if (row < 1 || col < 1 || numRows < 1 || numCols < 1) throw new Error(OUTSIDE);', 'if (row < 1 || col < 1) throw new Error(OUTSIDE);',
  'the pretend sheet accepts a range with no rows, which Sheets refuses: a bug would pass every test');
bug('fake-accepts-range-past-the-end', 'test tools', 'scripts/fake-apps-script.cjs',
  'if (row + numRows - 1 > this.maxRows || col + numCols - 1 > this.maxCols) throw new Error(OUTSIDE);', 'if (false) throw new Error(OUTSIDE);',
  'the pretend sheet lets code write below its last row, which Sheets refuses');
bug('fake-short-write-accepted', 'test tools', 'scripts/fake-apps-script.cjs',
  'if (values.length !== this.numRows) {', 'if (values.length > this.numRows) {',
  'the pretend sheet accepts a block with too few rows, which Sheets refuses');
bug('fake-insert-zero-rows', 'test tools', 'scripts/fake-apps-script.cjs',
  "if (!(howMany >= 1)) throw new Error('fake insertRowsAfter", "if (false) throw new Error('fake insertRowsAfter",
  'the pretend sheet accepts "insert 0 rows"');
bug('fake-insert-zero-columns', 'test tools', 'scripts/fake-apps-script.cjs',
  "if (!(howMany >= 1)) throw new Error('fake insertColumnsAfter", "if (false) throw new Error('fake insertColumnsAfter",
  'the pretend sheet accepts "insert 0 columns"');
bug('fake-delete-zero-rows', 'test tools', 'scripts/fake-apps-script.cjs',
  "if (!(howMany >= 1)) throw new Error('fake deleteRows", "if (false) throw new Error('fake deleteRows",
  'the pretend sheet accepts "delete 0 rows"');
bug('fake-insert-outside-sheet', 'test tools', 'scripts/fake-apps-script.cjs',
  'if (pos < 0 || pos > this.maxRows) throw new Error(OUTSIDE);', '',
  'the pretend sheet inserts rows after a row that is not there');

bug('tooling-coverage-blames-floor', 'test tools', 'scripts/qc.cjs',
  "detail: ok ? 'passed' : 'not measured - the tests failed first',", "detail: ok ? 'passed' : 'no total - BELOW THE FLOOR',",
  'when tests fail, the report blames the coverage floor and sends you to write tests you do not need');
bug('githooks-pushed-to-google', 'what may leave', '.claspignore',
  '.githooks/**', '',
  'the hook folder would be uploaded to your Google project');

newFile('workflow-installed-copy-differs', 'what may leave', '.github/workflows/tests.yml',
  require('fs').readFileSync(require('path').join(__dirname, 'ci', 'tests.yml'), 'utf8') + '      - run: echo changed after it was vetted\n',
  'the workflow GitHub runs is not the one that was checked here', { mayExist: true });

newFile('template-installed-copy-differs', 'what may leave', '.github/pull_request_template.md',
  '## Edited after it was checked\n',
  'the pull request template on GitHub is not the one that was checked here', { mayExist: true });
bug('installer-forgets-the-workflow', 'what may leave', 'scripts/install-ci.cjs',
  "  ['scripts/ci/tests.yml', '.github/workflows/tests.yml'],\n", '',
  'the install step leaves the workflow behind, so GitHub runs no tests');

bug('tooling-report-names-a-heading', 'test tools', 'scripts/qc.cjs',
  "    if (f) return f.replace(/^FAIL\\s+/, '').slice(0, 160);\n", '',
  'the planted-bug report names a section heading instead of the problem, so you cannot tell which check noticed');
bug('tooling-planted-run-not-announced', 'test tools', 'scripts/mutation.cjs',
  "{ name: 'older tests', args: ['scripts/test.cjs'], env: { PLANTED_BUG_RUN: '1' } },", "{ name: 'older tests', args: ['scripts/test.cjs'], env: {} },",
  'the catalogue self-test runs inside a planted-bug run and "catches" every bug for the wrong reason');
bug('tooling-planted-file-removed-for-good', 'test tools', 'scripts/qc.cjs',
  '    if (had) fs.writeFileSync(target, before);\n    else fs.rmSync(target, { force: true });',
  '    fs.rmSync(target, { force: true });',
  'a planted bug deletes the installed GitHub file in the scratch copy, so the bugs that follow run against a different folder');
bug('tooling-github-entries-reported-stale', 'test tools', 'scripts/qc.cjs',
  'if (!m.mayExist) stale.push', 'if (true) stale.push',
  'the planted-bug list calls its own GitHub-file entries out of date once the workflow is installed, so the first GitHub run is red');
bugRe('catalogue-github-entry-not-marked', 'test tools', 'scripts/mutations.cjs',
  /(workflow GitHub runs[^\n]*), \{ mayExist: true \}\);/, '$1);',
  'the workflow entry is not marked mayExist: it works until the workflow is installed, then GitHub shows a red check');


// ---- edges found by the random-bug check (scripts/tests/boundaries.test.cjs) ----
bug('bound-archive-tx-empty-tab', 'edge cases', 'Archive.js',
  "const txIdIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id');\n\n  const lastRow = sheet.getLastRow();\n  if (lastRow <= headerRow) return emptyArchiveResult_();",
  "const txIdIdx = CONFIG.TRANSACTION_COLUMNS.indexOf('transaction_id');\n\n  const lastRow = sheet.getLastRow();\n  if (lastRow < headerRow) return emptyArchiveResult_();",
  'the archive of transactions tries to read zero rows from a tab that has only its header');
bug('bound-archive-balance-empty-tab', 'edge cases', 'Archive.js',
  "const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();\n\n  const lastRow = sheet.getLastRow();\n  if (lastRow <= headerRow) return emptyArchiveResult_();",
  "const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();\n\n  const lastRow = sheet.getLastRow();\n  if (lastRow < headerRow) return emptyArchiveResult_();",
  'the archive of balances tries to read zero rows from a tab that has only its header');
bug('bound-nickname-refresh-empty-tab', 'edge cases', 'TransactionsSync.js',
  'if (lastRow <= headerRow) return { updated: 0, unmatched: 0 };', 'if (lastRow < headerRow) return { updated: 0, unmatched: 0 };',
  'Repair sheet fails on a Transaction tab that has only its header');
bug('bound-config-list-single-entry', 'edge cases', 'ConfigSheet.js',
  'if (lastRow < spec.firstRow) return [];', 'if (lastRow <= spec.firstRow) return [];',
  'a dropdown list with exactly one entry is read as empty');
bug('bound-remove-bridge-first-refused', 'edge cases', 'SimpleFinClient.js',
  'choice < 1 || choice > bridges.length', 'choice <= 1 || choice > bridges.length',
  'number 1 in "Remove institution bridge" is refused, so the first bridge can never be removed');
bug('bound-remove-bridge-last-refused', 'edge cases', 'SimpleFinClient.js',
  'choice < 1 || choice > bridges.length', 'choice < 1 || choice >= bridges.length',
  'the last number in "Remove institution bridge" is refused, so the last bridge can never be removed');
bug('bound-remove-bridge-zero-accepted', 'edge cases', 'SimpleFinClient.js',
  'choice < 1 || choice > bridges.length', 'choice < 0 || choice > bridges.length',
  'typing 0 in "Remove institution bridge" is accepted and picks nothing sensible');
bug('bound-retired-exact-fit-inserts-zero', 'retired ids', 'RetiredIds.js',
  'if (missingRows > 0) sheet.insertRowsAfter', 'if (missingRows >= 0) sheet.insertRowsAfter',
  'a line that fits exactly asks Google to insert zero rows, which it may refuse');
bug('bound-retired-no-room-no-row', 'retired ids', 'RetiredIds.js',
  'if (missingRows > 0) sheet.insertRowsAfter', 'if (missingRows > 1) sheet.insertRowsAfter',
  'a line that does not fit is written below the end of the tab');
bug('bound-plots-refresh-no-tab-crashes', 'plots', 'AccountMerge.js',
  'if (!sheet || sheet.getMaxColumns() < CONFIG.PLOTS.COLOR_MAP.START_COL + 1) return false;',
  'if (!sheet && sheet.getMaxColumns() < CONFIG.PLOTS.COLOR_MAP.START_COL + 1) return false;',
  'a merge with no Plots tab reports a Plots error');
bug('bound-plots-refresh-other-dimension', 'plots', 'AccountMerge.js',
  'if (state.dimension !== CONFIG.PLOTS.DIMENSION.ACCOUNTS) return false;', 'if (state.dimension !== CONFIG.PLOTS.DIMENSION.ACCOUNTS) return true;',
  'a merge says the Plots list was rewritten when it shows types or people and was not');
bug('bound-colour-overlap', 'plots', 'Plots.js',
  'if (idx >= 0 && idx >= nextIndex) nextIndex = idx + 1;', 'if (idx >= 0 && idx > nextIndex) nextIndex = idx + 1;',
  'a new account gets the same chart colour as an account that already has the first colour');
bug('bound-colour-no-wraparound', 'plots', 'Plots.js',
  'existing[id] = palette[nextIndex % palette.length];', 'existing[id] = palette[nextIndex];',
  'the seventeenth account gets no chart colour at all');
bug('bound-colour-rows-not-cleared', 'plots', 'Plots.js',
  'if (cfg.DATA_START_ROW <= maxRow) {', 'if (false) {',
  'old colour rows stay on the Plots tab after the list gets shorter');
bug('bound-colour-half-line-read', 'plots', 'Plots.js',
  'if (id && color) map[id] = color;', 'if (id || color) map[id] = color;',
  'a colour with no account (or an account with no colour) is read as a real entry');
bug('bound-helper-zero-blanked', 'plots', 'Plots.js',
  "line.push(v !== undefined && v !== '' ? v : '');", "line.push(v ? v : '');",
  'a balance of exactly 0 is drawn as a gap in the chart table');
bug('bound-helper-budget-off-by-one', 'plots', 'Plots.js',
  'if (header.length > availableCols) {', 'if (header.length >= availableCols) {',
  'the largest allowed number of chart series is refused');

// =========================================================== report files ===
// "Update everything (report)" and the monthly job: the short and the full report as two PDFs
// in Drive (Reports.js). The rules: the files say what the pop-up says, escaped; nothing in Drive
// is ever replaced or deleted (an old pair only MOVES); a report never fails an update or the
// monthly email; "(no report)" never touches Drive.

bug('report-gap-lost', 'reports', 'Reports.js',
  ".join(gapHtml ? '\\n' + gapHtml + '\\n' : '\\n');", ".join('\\n');",
  'on a PDF page the blocks run together with no space between them (a converter that drops CSS margins)');
bug('report-page-keeps-margins', 'reports', 'Reports.js',
  "const out = [gapHtml ? '<div>' : '<div style=\"margin:0 0 14px 0\">'];", "const out = ['<div style=\"margin:0 0 14px 0\">'];",
  'the PDF page spaces its blocks with both a margin and an empty line');
bug('report-alone-line-plain', 'reports', 'Reports.js',
  'const alone = block.lines.length === 1 && !block.heading && block.lines[0].indent === 0;', 'const alone = false;',
  'the "not merged: you answered No" line looks like any plain line among the coloured headings');
bug('report-alone-colours-lists', 'reports', 'Reports.js',
  'const alone = block.lines.length === 1 &&', 'const alone = block.lines.length >= 1 &&',
  'every line of a block that happens to start with a warning word is coloured, not just a one-line block');
bug('report-alone-ignores-indent', 'reports', 'Reports.js',
  '!block.heading && block.lines[0].indent === 0;', '!block.heading && true;',
  'an indented line (an account name) that starts with a warning word is coloured');
bug('report-line-unescaped', 'reports', 'Reports.js',
  'const shown = escapeHtml_(text).replace(/ {2,}/g, function (run) {', 'const shown = String(text).replace(/ {2,}/g, function (run) {',
  'a bank\'s account name is put on the page as markup (a name like <b> changes the whole report)');
bug('report-heading-unescaped', 'reports', 'Reports.js',
  "color + '\">' + escapeHtml_(h) + '</p>';", "color + '\">' + h + '</p>';",
  'a heading is put on the page as markup');
bug('report-title-unescaped', 'reports', 'Reports.js',
  "<title>' + escapeHtml_(spec.title) + '</title>", "<title>' + spec.title + '</title>",
  'the page title is put on the page as markup');
bug('report-subtitle-unescaped', 'reports', 'Reports.js',
  'escapeHtml_(spec.subtitle)', 'spec.subtitle',
  'the sheet name under the title is put on the page as markup');
bug('report-footer-unescaped', 'reports', 'Reports.js',
  'escapeHtml_(spec.footer)', 'spec.footer',
  'the footer is put on the page as markup');
bug('report-indent-lost', 'reports', 'Reports.js',
  "new Array(line.indent * 4 + 1).join('&nbsp;')", "new Array(1).join('&nbsp;')",
  'every line is flush left: the names under a heading no longer look like its list');
bug('report-spaces-collapse', 'reports', 'Reports.js',
  "return run.replace(/ /g, '&nbsp;');", 'return run;',
  'runs of spaces collapse to one: the OK / FAILED columns of the full report no longer line up');
bug('report-heading-eats-a-line', 'reports', 'Reports.js',
  '{ heading: first.text, lines: lines.slice(1) }', '{ heading: first.text, lines: lines.slice(2) }',
  'the first line under every heading is missing from the report');
bug('report-lone-line-is-heading', 'reports', 'Reports.js',
  'lines.length > 1 && first.indent === 0', 'lines.length > 0 && first.indent === 0',
  'a line that stands alone and ends in a colon is shown as a heading with nothing under it');
bug('report-indented-line-is-heading', 'reports', 'Reports.js',
  'first.indent === 0 && (/:$/', 'first.indent >= 0 && (/:$/',
  'an indented line that ends in a colon is promoted to a heading');
bug('report-colour-new-account-not-red', 'reports', 'Reports.js',
  '/^(NEW ACCOUNT|NOT UPDATED|BRIDGE NOT REACHED|', '/^(NOT UPDATED|BRIDGE NOT REACHED|',
  'the NEW ACCOUNT heading is not red: the one thing that may be fraud looks like any other line');
bug('report-colour-same-account-not-amber', 'reports', 'Reports.js',
  '/^(RETIRED IDS|SAME ACCOUNT|RENAMED)/', '/^(RETIRED IDS|RENAMED)/',
  'the SAME ACCOUNT, NEW ID heading is not amber');
bug('report-name-in-utc', 'reports', 'Reports.js',
  "const stem = Utilities.formatDate(spec.now, spec.tz, 'yyyy-MM-dd HH.mm')", "const stem = Utilities.formatDate(spec.now, 'UTC', 'yyyy-MM-dd HH.mm')",
  'an evening report is named with tomorrow\'s date and the wrong hour');
bug('report-name-has-colon', 'reports', 'Reports.js',
  "'yyyy-MM-dd HH.mm') + ' ' + spec.kind;", "'yyyy-MM-dd HH:mm') + ' ' + spec.kind;",
  'the file name has a colon: Windows and some sync tools refuse it, and the code no longer recognises its own files, so they are never archived');
bug('report-short-is-full', 'reports', 'Reports.js',
  'text: spec.shortText,', 'text: spec.fullText,',
  'the short report file holds the full report');
bug('report-short-is-details', 'reports', 'Reports.js',
  'shortText: formatUpdateShort_(report),', 'shortText: formatUpdateDetails_(report),',
  'the short report file is not what the pop-up says');
bug('report-archive-month-swapped', 'reports', 'Reports.js',
  "month: m[1] + '-' + m[2]", "month: m[2] + '-' + m[1]",
  'old reports go to a folder named 11-2026 instead of 2026-11');
bug('report-old-trashed-not-moved', 'reports', 'Reports.js',
  'item.file.moveTo(reportSubfolder_(archive, item.month));', 'item.file.setTrashed(true);',
  'the previous report is deleted instead of archived');
bug('report-old-list-read-too-late', 'reports', 'Reports.js',
  'older.forEach(function (item) {', 'listReportFiles_(reports).forEach(function (item) {',
  'the NEW pair is taken for an old one and archived at once: Reports never holds the newest report');
bug('report-subfolder-always-new', 'reports', 'Reports.js',
  'return found.hasNext() ? found.next() : parent.createFolder(name);', 'return parent.createFolder(name);',
  'every report makes another Reports (and Archive, and month) folder with the same name');
bug('report-name-no-end-anchor', 'reports', 'Reports.js',
  '(?:short|full)\\.pdf$/;', '(?:short|full)\\.pdf/;',
  'a file called "... - short.pdf.txt" in Reports is taken for ours and moved');
bug('report-name-no-start-anchor', 'reports', 'Reports.js',
  '/^(\\d{4})-(\\d{2})-\\d{2} ', '/(\\d{4})-(\\d{2})-\\d{2} ',
  'a file of yours whose name merely ends like a report is taken for ours and moved');
bug('report-failure-stops-update', 'reports', 'Reports.js',
  "return { ok: false, text: 'REPORT NOT SAVED: ' + msg +", "throw e; return { ok: false, text: 'REPORT NOT SAVED: ' + msg +",
  'a full Drive or a deleted folder stops "Update everything (report)" after the sheet changed, with no summary');
bug('report-failure-not-in-update-log', 'reports', 'Reports.js',
  "recordUpdateLog_('manual', 'warning', ['Report files not saved: ' + msg], now);", 'void 0;',
  'a report that could not be saved leaves no trace in the Update log');
bug('report-move-problems-not-in-update-log', 'reports', 'Reports.js',
  "recordUpdateLog_('manual', 'warning', saved.problems, now);", 'void 0;',
  'an older report that could not be archived leaves no trace in the Update log');
bug('report-no-report-still-tried', 'reports', 'Reports.js',
  'if (!report) {', 'if (false) {',
  'when the bridge update failed the code still tries to make a report from nothing');
bug('report-monthly-named-update', 'reports', 'Reports.js',
  "kind: 'Monthly',", "kind: 'Update',",
  'the monthly report is named like a manual one');
bug('report-monthly-attachments-after-save', 'reports', 'Reports.js',
  "    extras.attachments = made.files.map(function (f) {\n      return f.blob;\n    });\n    const saved = saveReportPdfs_(made);",
  "    const saved = saveReportPdfs_(made);\n    extras.attachments = made.files.map(function (f) {\n      return f.blob;\n    });",
  'when Drive fails the monthly email loses its PDFs, though they were made');
bug('report-monthly-no-attachments', 'reports', 'Reports.js',
  'extras.attachments = made.files.map(function (f) {', 'extras.attachments = [].map(function (f) {',
  'the monthly email has no PDFs attached');
bug('report-monthly-time-guard-gone', 'reports', 'Reports.js',
  'if (minutes > CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES) {', 'if (false) {',
  'a slow monthly job still makes the PDFs and Google stops it before the email goes out');
bug('report-monthly-time-guard-inclusive', 'reports', 'Reports.js',
  'if (minutes > CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES) {', 'if (minutes >= CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES) {',
  'the time limit is off by one at its edge');
bug('report-monthly-moves-the-record', 'reports', 'Reports.js',
  'extras.missingRows = list.missing.length;', 'extras.missingRows = list.missing.length;\n    writeAccountsBaseline_(list.records, new Date());',
  'the monthly job moves the record of accounts, so a missing row is never reported at the next manual update');
bug('report-monthly-skipped-step-is-error', 'reports', 'Reports.js',
  "s.status !== 'OK' && !/^Skipped:/.test(String(s.detail || ''))", "s.status !== 'OK'",
  'a step that was only skipped (the echo of an earlier failure) is counted as another error');
bug('report-monthly-wrapper-rethrows', 'reports', 'Reports.js',
  'return monthlyExtrasParts_(ctx);\n  } catch (e) {\n    return {', 'return monthlyExtrasParts_(ctx);\n  } catch (e) {\n    throw e;\n    return {',
  'an unforeseen failure in the report code stops the monthly job before its email');
bug('report-monthly-no-freshness-no-check', 'reports', 'Reports.js',
  'if (!ctx.freshness) throw new Error(', 'if (false) throw new Error(',
  'when the list of accounts without current data is missing the report is made anyway and reads like a clean bill');
bug('report-monthly-problems-not-warned', 'reports', 'Reports.js',
  'extras.warnings.push(p);', 'void 0;',
  'an older report that could not be archived is not in the monthly email');
bug('report-monthly-failure-not-warned', 'reports', 'Reports.js',
  "extras.warnings.push('The report files were not saved: ' + errorText_(e));", 'void 0;',
  'when the report files cannot be made the monthly email does not say so');
bug('report-monthly-empty-attachments-sent', 'reports', 'MonthlyJob.js',
  'if (extras && extras.attachments.length) options.attachments = extras.attachments;', 'if (extras) options.attachments = extras.attachments;',
  'a month with no PDFs sends an empty attachment list');
bug('report-monthly-subject-no-new-accounts', 'reports', 'MonthlyJob.js',
  'if (extras.newAccounts) verdict +=', 'if (false) verdict +=',
  'an account you do not know is not in the subject of the monthly email');
bug('report-monthly-subject-no-missing-rows', 'reports', 'MonthlyJob.js',
  'if (extras.missingRows) verdict +=', 'if (false) verdict +=',
  'a row gone from the Accounts tab is not in the subject of the monthly email');
bug('report-monthly-subject-plural', 'reports', 'MonthlyJob.js',
  "'new account', 'new accounts');", "'new account', 'new account');",
  'the subject says "2 new account"');
bug('report-menu-no-report-makes-one', 'reports', 'Menu.js',
  'if (withReport) text +=', 'if (true) text +=',
  '"Update everything (no report)" saves a report anyway');
bug('report-menu-report-makes-none', 'reports', 'Menu.js',
  'updateEverything_(true);', 'updateEverything_(false);',
  '"Update everything (report)" makes no report');
bug('report-menu-old-name-makes-report', 'reports', 'Menu.js',
  'updateEverything_(false);', 'updateEverything_(true);',
  'the old menu handler (still wired to the no-report item) saves a report');
bug('report-config-time-limit-too-long', 'reports', 'Config.js',
  'MONTHLY_MAX_RUN_MINUTES: 4,', 'MONTHLY_MAX_RUN_MINUTES: 40,',
  'the monthly job may run past the six minutes Google allows before it makes the PDFs');
bug('report-account-list-stale-tab', 'reports', 'AccountChecks.js',
  'const records = readAccountRecords_(now);\n  return {', 'const records = startRecords;\n  return {',
  'the account checks read the tab from before the update: new accounts that the update added are never seen');

module.exports = list;
