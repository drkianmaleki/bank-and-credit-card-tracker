/**
 * =============================================================================
 * UpdateLog.js  -  A record of what needed a look in each update
 * =============================================================================
 *
 * WHY
 *   An update that nobody is watching - the monthly job on the 28th - used to
 *   leave no trace of a warning except the email, and Google keeps run logs
 *   for only 7 days. The "Update log" tab keeps them where you can read them
 *   whenever you like.
 *
 * WHAT GOES IN
 *   One row per warning or error, from the manual update and the monthly job:
 *     when     the day and time (spreadsheet time zone)
 *     run      manual | monthly
 *     level    warning | error
 *     message  the same words the dialog or the email used
 *   Nothing is written when an update has nothing to say.
 *
 * RULES
 *   - Newest at the bottom. Only the last CONFIG.SETTINGS.UPDATE_LOG_MAX_ROWS
 *     rows are kept.
 *   - The tab is made when first needed, and made again if it is deleted (the
 *     older rows are then gone; the log is a convenience, not a record of
 *     account data).
 *   - Protected in "warning only" mode, like the Retired ids tab.
 *   - It can NEVER fail an update: any problem is logged and ignored, because
 *     a note about a problem must not become a second problem.
 * =============================================================================
 */

/** How the protection of the tab is recognised. */
const UPDATE_LOG_PROTECTION_ = 'Update log - written by the script';

/**
 * Appends rows to the Update log.
 *
 * @param {string} run 'manual' or 'monthly'.
 * @param {string} level 'warning' or 'error'.
 * @param {!Array<string>} messages One row each; nothing is written for [].
 * @param {!Date} now
 * @return {{written: number, error: (string|undefined)}}
 */
function recordUpdateLog_(run, level, messages, now) {
  if (!messages || !messages.length) return { written: 0 };
  try {
    const ss = getMainSpreadsheet_();
    const tz = ss.getSpreadsheetTimeZone();
    const cols = CONFIG.UPDATE_LOG_COLUMNS;

    let sheet = ss.getSheetByName(CONFIG.TABS.UPDATE_LOG);
    if (!sheet) {
      sheet = insertTabKeepingView_(ss, CONFIG.TABS.UPDATE_LOG);
      sheet.getRange(1, 1, sheet.getMaxRows(), 1).setNumberFormat('@');
      sheet.getRange(1, 1, 1, cols.length).setValues([cols.slice()]);
      sheet.getRange(1, 1, 1, cols.length).setFontWeight('bold');
      sheet.setFrozenRows(1);
      [150, 70, 70, 900].forEach(function (px, i) {
        sheet.setColumnWidth(i + 1, px);
      });
    }
    protectWarningOnly_(sheet, UPDATE_LOG_PROTECTION_);

    const when = Utilities.formatDate(now, tz, 'yyyy-MM-dd HH:mm');
    messages.forEach(function (m) {
      sheet.appendRow([when, run, level, retiredCell_(m)]);
    });

    const keep = CONFIG.SETTINGS.UPDATE_LOG_MAX_ROWS;
    const dataRows = sheet.getLastRow() - 1;
    if (dataRows > keep) sheet.deleteRows(2, dataRows - keep);
    return { written: messages.length };
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    log_('The Update log could not be written (ignored): ' + msg);
    return { written: 0, error: msg };
  }
}
