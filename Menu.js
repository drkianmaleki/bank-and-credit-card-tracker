/**
 * =============================================================================
 * Menu.js  -  Custom "Finance" and "Plot" menus and thin action handlers
 * =============================================================================
 */

/**
 * Simple trigger: builds Finance and Plot menus when the spreadsheet opens.
 */
function onOpen() {
  const ui = SpreadsheetApp.getUi();

  // The everyday action on top, in two forms: with the report files in Drive
  // (Reports.js) and without. Its two halves stay available under Setup for
  // the rare case where only one of them is wanted.
  ui.createMenu('Finance')
    .addItem('Update everything (report)', 'menuUpdateEverythingReport')
    .addItem('Update everything (no report)', 'menuUpdateEverything')
    .addSeparator()
    .addSubMenu(
      ui.createMenu('Setup')
        .addItem('Update from bridges', 'menuUpdateFromBridges')
        .addItem('Rebuild Dashboard', 'menuBuildDashboard')
        .addSeparator()
        .addItem('Repair sheet (filters & dropdowns)', 'setupSchema')
        .addItem('Retired ids: create or restore', 'menuRestoreRetiredIds')
        .addSeparator()
        .addItem('Add institution bridge', 'addInstitutionBridge')
        .addItem('Remove institution bridge', 'removeInstitutionBridge')
        .addItem('Check institution bridges', 'checkInstitutionBridges')
        .addSeparator()
        .addItem('Install monthly balance trigger', 'menuInstallMonthlyTrigger')
        .addItem('Check monthly trigger status', 'menuCheckMonthlyTrigger')
    )
    .addToUi();

  ui.createMenu('Plot')
    .addItem('Show plot', 'menuPlotShow')
    .addSeparator()
    .addSubMenu(
      ui
        .createMenu('Grouped')
        .addItem('Accounts', 'menuPlotGroupedAccounts')
        .addItem('Type', 'menuPlotGroupedType')
        .addItem('Person', 'menuPlotGroupedPerson')
        .addItem('Category', 'menuPlotGroupedCategory')
    )
    .addSubMenu(
      ui
        .createMenu('Stacked')
        .addItem('Accounts', 'menuPlotStackedAccounts')
        .addItem('Type', 'menuPlotStackedType')
        .addItem('Person', 'menuPlotStackedPerson')
        .addItem('Category', 'menuPlotStackedCategory')
    )
    .addToUi();
}

/**
 * Handler: Finance > Update everything (no report) - the everyday action as
 * it has always been: no files, nothing in Drive. See updateEverything_().
 */
function menuUpdateEverything() {
  updateEverything_(false);
}

/**
 * Handler: Finance > Update everything (report) - the same, and then the
 * report as two PDF files in Drive (Reports.js). See updateEverything_().
 */
function menuUpdateEverythingReport() {
  updateEverything_(true);
}

/**
 * The everyday action, with or without the report files.
 *
 *   1. The bridge update (Sync.runBridgeUpdate_).
 *   2. If accounts came back under a new id: ONE Yes/No question for all of
 *      them, and on Yes the merge (AccountMerge.js). Asked at most once per
 *      update, and only when the bridge update itself worked - a merge leans
 *      on fresh data to tell which row is the live one.
 *   3. The Dashboard rebuild. After the merge on purpose: it then already
 *      shows one row per account.
 *   4. With the report: the short and the full report as PDF files in Drive
 *      (Reports.saveReportFiles_), made from the very report of step 1 with the
 *      merge and the Dashboard filled in. It never changes the update: if the
 *      files cannot be saved, the update still counts as done and the dialog
 *      says so.
 *   5. ONE closing dialog: the short report (UpdateReport.formatUpdateShort_),
 *      and with the report one line at the end saying where the files are.
 *
 * The Dashboard is rebuilt even when the bridge update fails. It is built from
 * the Accounts tab, so it is still right for what the sheet holds - and its
 * Bridge status column is then exactly what shows which balances are old.
 *
 * @param {boolean} withReport Also save the report files.
 */
function updateEverything_(withReport) {
  const ui = SpreadsheetApp.getUi();
  let problems = false;
  let report = null; // stays null when the bridge update failed
  let failureText = '';

  try {
    report = runBridgeUpdate_('Update everything').report;
  } catch (e) {
    problems = true;
    const msg = String(e && e.message ? e.message : e);
    log_('Update everything: bridge update failed: ' + msg);
    failureText = 'BRIDGE UPDATE FAILED - balances were NOT refreshed:\n' + msg;
  }

  if (report && report.check.pairs.length) {
    report.merge = askAndMergeAccountPairs_(ui, report.check.pairs);
    if (report.merge.error) problems = true;
    if (report.merge.answer === 'yes') refreshReportAfterMerge_(report);
  }

  let dashboardText;
  if (report && report.merge && report.merge.unfinished) {
    // A merge that stopped after your Dashboard entries moved to the new id and
    // before the Accounts row followed: a rebuild now would drop those entries
    // (Min payment, Statement Balance, Planned, Extra). Found by crash.test.cjs.
    problems = true;
    log_('Update everything: Dashboard NOT rebuilt - the merge did not finish.');
    dashboardText =
      'DASHBOARD NOT REBUILT: the merge stopped half-way, and a rebuild now would drop what you ' +
      'typed on the Dashboard for the account being merged. Run Update everything again: it ' +
      'finishes the merge and then rebuilds the Dashboard.';
  } else {
    try {
      const res = buildDashboard_();
      // After a working bridge update the report already lists the not-updated
      // accounts, so the Dashboard line is just the count. When the bridges
      // failed there is no such list, and this line carries the number instead.
      dashboardText =
        'Dashboard rebuilt: ' + (report ? formatDashboardShort_(res) : formatDashboardResult_(res)) +
        formatAssignedAccountIds_(res.idsAssigned);
    } catch (e) {
      problems = true;
      const msg = String(e && e.message ? e.message : e);
      log_('Update everything: Dashboard rebuild failed: ' + msg);
      dashboardText = 'DASHBOARD REBUILD FAILED:\n' + msg;
    }
  }

  let text = failureText + '\n\n' + dashboardText;
  if (report) {
    report.dashboard = dashboardText;
    text = formatUpdateShort_(report);
    if (report.merge) log_('Update everything: ' + formatUpdateDetails_(report).replace(/\n/g, ' | '));
  }

  // Last, and from the very report the dialog shows. saveReportFiles_ never
  // throws, and what goes wrong with the files is in its line, not in `problems`.
  if (withReport) text += '\n\n' + saveReportFiles_(report, new Date()).text;

  ui.alert(
    problems ? 'Update everything finished with problems' : 'Update everything complete',
    withAccountsLayoutNote_(text),
    ui.ButtonSet.OK
  );
}

/**
 * After a merge was attempted, the Accounts tab is not what the bridge update
 * reported on: rows are gone and the merged accounts are current again. Reads
 * it once more, so the closing dialog describes the sheet as it now is - also
 * when the merge stopped half-way.
 * @param {!Object} report The report of runBridgeUpdate_(); changed in place.
 */
function refreshReportAfterMerge_(report) {
  try {
    const now = new Date();
    report.check = classifyAccounts_(readAccountRecords_(now));
    report.notUpdated = readNotUpdatedAccounts_(now);
  } catch (e) {
    log_('Update everything: could not re-read Accounts after the merge: ' + (e && e.message ? e.message : e));
  }
}

/** Handler: Finance > Setup > Update from bridges (bridges only, no Dashboard rebuild). */
function menuUpdateFromBridges() {
  updateFromBridges();
}

/** Handler: Finance > Setup > Rebuild Dashboard (Dashboard only, no bridge update). */
function menuBuildDashboard() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = buildDashboard_();
    ui.alert(
      'Dashboard rebuilt',
      withAccountsLayoutNote_(
        formatDashboardResult_(res) + formatAssignedAccountIds_(res.idsAssigned)
      ),
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert(
      'Dashboard rebuild failed',
      withAccountsLayoutNote_(String(e && e.message ? e.message : e)),
      ui.ButtonSet.OK
    );
  }
}

/**
 * Result of a Dashboard rebuild as dialog text.
 * @param {{rows: number, notUpdated: number, statusColumnAdded: boolean}} res
 * @return {string}
 */
function formatDashboardResult_(res) {
  let text = res.rows + ' account(s) listed';
  text += res.notUpdated ? ', ' + res.notUpdated + ' marked Error (not updated).' : '.';
  return text + dashboardLayoutNote_(res);
}

/**
 * The same, for the short report of "Update everything": just how many rows.
 * @param {{rows: number, statusColumnAdded: boolean}} res
 * @return {string}
 */
function formatDashboardShort_(res) {
  return countOf_(res.rows, 'account', 'accounts') + ' listed.' + dashboardLayoutNote_(res);
}

/**
 * The one-time sentence for the run that inserted the "Bridge status" column.
 * @param {{statusColumnAdded: boolean}} res
 * @return {string} '' on every other run.
 */
function dashboardLayoutNote_(res) {
  if (!res.statusColumnAdded) return '';
  return (
    '\n\nOne-time change: the "Bridge status" column was added at the far left, and ' +
    'every other Dashboard column moved one step to the right.'
  );
}

/** Finance > Setup > Install monthly balance trigger */
function menuInstallMonthlyTrigger() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = installMonthlyMaintenanceTrigger_();
    ui.alert('Monthly trigger', res.message, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Install trigger failed', String(e && e.message ? e.message : e), ui.ButtonSet.OK);
  }
}

/** Finance > Setup > Check monthly trigger status */
function menuCheckMonthlyTrigger() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = checkMonthlyMaintenanceTrigger_();
    ui.alert('Monthly trigger', res.message, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Check trigger failed', String(e && e.message ? e.message : e), ui.ButtonSet.OK);
  }
}

/** Plot > Grouped > Accounts */
function menuPlotGroupedAccounts() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.ACCOUNTS, CONFIG.PLOTS.CHART_TYPE.GROUPED);
}

/** Plot > Grouped > Type */
function menuPlotGroupedType() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.TYPE, CONFIG.PLOTS.CHART_TYPE.GROUPED);
}

/** Plot > Grouped > Person */
function menuPlotGroupedPerson() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.PERSON, CONFIG.PLOTS.CHART_TYPE.GROUPED);
}

/** Plot > Grouped > Category */
function menuPlotGroupedCategory() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.CATEGORY, CONFIG.PLOTS.CHART_TYPE.GROUPED);
}

/** Plot > Stacked > Accounts */
function menuPlotStackedAccounts() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.ACCOUNTS, CONFIG.PLOTS.CHART_TYPE.STACKED);
}

/** Plot > Stacked > Type */
function menuPlotStackedType() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.TYPE, CONFIG.PLOTS.CHART_TYPE.STACKED);
}

/** Plot > Stacked > Person */
function menuPlotStackedPerson() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.PERSON, CONFIG.PLOTS.CHART_TYPE.STACKED);
}

/** Plot > Stacked > Category */
function menuPlotStackedCategory() {
  menuPlotSetup_(CONFIG.PLOTS.DIMENSION.CATEGORY, CONFIG.PLOTS.CHART_TYPE.STACKED);
}

/**
 * @param {string} dimension
 * @param {string} chartType
 */
function menuPlotSetup_(dimension, chartType) {
  try {
    setupPlotsSelector_(dimension, chartType);
  } catch (e) {
    SpreadsheetApp.getUi().alert(
      'Plot setup failed',
      String(e && e.message ? e.message : e),
      SpreadsheetApp.getUi().ButtonSet.OK
    );
  }
}

/** Plot > Show plot */
function menuPlotShow() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = showPlotsChart_();
    let message =
      res.chartType + ' chart for ' + res.accounts + ' account(s).' + formatAssignedAccountIds_(res.idsAssigned);
    if (res.gaps && res.gaps.length) {
      message +=
        '\n\nMissing monthly snapshots (28th / 27th / 29th):\n' +
        res.gaps
          .map(function (g) {
            return g.monthLabel + ': no snapshot for ' + g.accountLabel;
          })
          .join('\n');
    }
    ui.alert('Plot built', message, ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Show plot failed', String(e && e.message ? e.message : e), ui.ButtonSet.OK);
  }
}
