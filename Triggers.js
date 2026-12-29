/**
 * =============================================================================
 * Triggers.js  -  Install and inspect the monthly maintenance trigger
 * =============================================================================
 */

/**
 * Handler function name registered with ScriptApp (must match the function name
 * in MonthlyJob.js exactly).
 *
 * IMPORTANT - NO TRAILING UNDERSCORE.
 *   Apps Script treats a function whose name ends in "_" as private. Such a
 *   function cannot be invoked by an installable trigger, and does not even
 *   appear in the Run dropdown of the script editor. An earlier version of this
 *   file registered 'runMonthlyMaintenance_', which meant the monthly job would
 *   silently never run - and because the status email is sent from inside that
 *   function, the failure produced no email and no error either.
 */
const MONTHLY_MAINTENANCE_HANDLER_ = 'runMonthlyMaintenance';

/**
 * Handler name used before the fix above. Still removed on reinstall so a stale,
 * non-functional trigger cannot linger in the project.
 */
const MONTHLY_MAINTENANCE_LEGACY_HANDLER_ = 'runMonthlyMaintenance_';

/**
 * Creates the monthly time-driven trigger (day 28). Removes any existing
 * duplicate triggers for the same handler first.
 * @return {{installed: boolean, message: string}}
 */
function installMonthlyMaintenanceTrigger_() {
  removeMonthlyMaintenanceTrigger_();

  ScriptApp.newTrigger(MONTHLY_MAINTENANCE_HANDLER_)
    .timeBased()
    .onMonthDay(CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY)
    .atHour(CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_HOUR)
    .create();

  log_(
    'Installed monthly maintenance trigger (day ' +
      CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY +
      ', hour ' +
      CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_HOUR +
      ').'
  );
  return {
    installed: true,
    message:
      'Monthly trigger installed for day ' +
      CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY +
      ' at hour ' +
      CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_HOUR +
      ' (' +
      getMainSpreadsheet_().getSpreadsheetTimeZone() +
      ').',
  };
}

/**
 * @return {{installed: boolean, count: number, message: string}}
 */
function checkMonthlyMaintenanceTrigger_() {
  const all = ScriptApp.getProjectTriggers();
  const triggers = all.filter(function (t) {
    return t.getHandlerFunction() === MONTHLY_MAINTENANCE_HANDLER_;
  });
  const legacy = all.filter(function (t) {
    return t.getHandlerFunction() === MONTHLY_MAINTENANCE_LEGACY_HANDLER_;
  });

  if (!triggers.length) {
    let msg = 'No working monthly maintenance trigger found. Use Setup > Install monthly balance trigger.';
    if (legacy.length) {
      msg +=
        '\n\nWARNING: ' + legacy.length + ' OLD trigger(s) for ' +
        MONTHLY_MAINTENANCE_LEGACY_HANDLER_ + ' are still installed. Those can ' +
        'never run (trailing underscore = private in Apps Script). Reinstalling ' +
        'removes them.';
    }
    return { installed: false, count: 0, message: msg };
  }

  let message =
    triggers.length +
    ' trigger(s) for ' +
    MONTHLY_MAINTENANCE_HANDLER_ +
    ' (day ' +
    CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY +
    ').';
  if (triggers.length > 1) {
    message += ' Consider removing duplicates via Install (reinstall).';
  }
  if (legacy.length) {
    message +=
      '\n\nWARNING: ' + legacy.length + ' stale trigger(s) for the old ' +
      'underscore handler are also present. Reinstall to clear them.';
  }
  return { installed: true, count: triggers.length, message: message };
}

/**
 * Deletes all project triggers for the monthly maintenance handler, including
 * any left over from the old trailing-underscore handler name.
 * @return {number} Number removed.
 */
function removeMonthlyMaintenanceTrigger_() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(function (t) {
    const fn = t.getHandlerFunction();
    if (fn === MONTHLY_MAINTENANCE_HANDLER_ || fn === MONTHLY_MAINTENANCE_LEGACY_HANDLER_) {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  return removed;
}
