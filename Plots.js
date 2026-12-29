/**
 * =============================================================================
 * Plots.js  -  Balance-over-time charts for selected accounts
 * =============================================================================
 *
 * LAYOUT
 *   A  = label, B = checkbox, C = latest balance, D = id (hidden)
 *   E+ = helper table (from E1), 1 + one column per selected series
 *   AN = hidden state, AO-AP = hidden account_id -> colour map
 *   Chart anchored per CONFIG.PLOTS.CHART (row 1, column D).
 *
 *   The state columns sit past AG, the far edge of a full-width helper table.
 *   They were previously at M and N-O, which the helper table overwrote once 8
 *   or more accounts were selected. See CONFIG.PLOTS "COLUMN BUDGET".
 *
 * WORKFLOW
 *   Plot > Grouped|Stacked > dimension → clears A:AM, fills selector A:D
 *   Plot > Show plot → helper from E1, chart at D1
 *
 * Only Accounts rows with include=TRUE (checkbox) appear in the selector and charts.
 * =============================================================================
 */

/**
 * Makes sure the Plots tab is wide enough to hold the hidden state columns.
 *
 * A Sheets tab defaults to 26 columns (A–Z), but the state now lives at 40–42,
 * clear of the helper table. Any read or write there would throw on a narrow
 * sheet, so widen it first. Idempotent: does nothing once the columns exist.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function ensurePlotsColumns_(sheet) {
  const needed = CONFIG.PLOTS.COLOR_MAP.START_COL + 1; // last state column
  const have = sheet.getMaxColumns();
  if (have >= needed) return;
  sheet.insertColumnsAfter(have, needed - have);
  log_('Plots tab widened from ' + have + ' to ' + needed + ' columns for hidden state.');
}

/**
 * @param {string} dimension
 * @param {string} chartType
 * @return {{items: number, dimension: string, chartType: string}}
 */
function setupPlotsSelector_(dimension, chartType) {
  const sheet = getSheet_(CONFIG.TABS.PLOTS);
  ensurePlotsColumns_(sheet);
  const loaded = readPlotsAccounts_();
  const accounts = loaded.accounts;
  const preserve = readPlotsPreserve_(sheet);

  let checked = getPlotsCheckedForDimension_(preserve, dimension);
  if (preserve.dimension === dimension) {
    checked = readPlotsSelectorChecked_(sheet, dimension, accounts);
  }

  clearPlotsSheet_(sheet);

  const itemCount = writePlotsSelectorChecklist_(sheet, dimension, accounts, checked);
  const state = Object.assign({}, preserve, {
    dimension: dimension,
    chartType: chartType,
  });
  setPlotsCheckedForDimension_(state, dimension, checked);
  writePlotsPreserve_(sheet, state);
  hidePlotsHiddenColumns_(sheet);

  toast_('Check items in column B, then Plot > Show plot.', 'Plot: ' + chartType + ' ' + dimension);
  log_('Plots selector: ' + itemCount + ' ' + dimension + ' item(s), chart=' + chartType + '.');
  if (loaded.idsAssigned.length) {
    toast_(formatAssignedAccountIds_(loaded.idsAssigned).replace(/^\n+/, ''), 'Account ids assigned');
  }
  return { items: itemCount, dimension: dimension, chartType: chartType };
}

/**
 * @return {{accounts: number, chartType: string}}
 */
function showPlotsChart_() {
  const sheet = getSheet_(CONFIG.TABS.PLOTS);
  ensurePlotsColumns_(sheet);
  const preserve = readPlotsPreserve_(sheet);
  const dimension = preserve.dimension;
  const chartType = preserve.chartType;

  if (!dimension || !chartType) {
    throw new Error('Choose Plot > Grouped or Stacked > Accounts/Type/Person/Category first.');
  }

  const loaded = readPlotsAccounts_();
  const accounts = loaded.accounts;
  const checked = readPlotsSelectorChecked_(sheet, dimension, accounts);
  trimPlotsSelectorRows_(sheet, getPlotsSelectorItems_(dimension, accounts).length);
  if (!checked.length) {
    throw new Error('Check at least one item in column B before Show plot.');
  }

  const selectedIds = resolvePlotsAccountIds_(accounts, dimension, checked);
  if (!selectedIds.length) {
    throw new Error('No active accounts match the current selection.');
  }

  const selectedAccounts = accounts.filter(function (a) {
    return selectedIds.indexOf(a.account_id) >= 0;
  });

  const monthly = buildPlotsMonthlyData_(selectedAccounts);
  if (chartType === CONFIG.PLOTS.CHART_TYPE.STACKED && plotsDataMixedSign_(monthly.series)) {
    throw new Error('Stacked works best for one Type or all same sign; use grouped for mixed.');
  }

  clearPlotsHelperAndCharts_(sheet);
  updatePlotsColorMap_(sheet, selectedIds);
  writePlotsHelperTable_(sheet, monthly);
  buildPlotsEmbeddedChart_(sheet, monthly, chartType);

  const state = Object.assign({}, preserve);
  setPlotsCheckedForDimension_(state, dimension, checked);
  writePlotsPreserve_(sheet, state);

  log_('Plot shown: ' + selectedIds.length + ' account(s), ' + chartType + '.');
  return {
    accounts: selectedIds.length,
    chartType: chartType,
    idsAssigned: loaded.idsAssigned,
    gaps: monthly.gaps,
  };
}

/**
 * Clears the working area of the Plots tab (content, formats, validations,
 * charts) WITHOUT touching the hidden state columns.
 *
 * Deliberately stops short of CONFIG.PLOTS.PRESERVE.COL so the account_id →
 * colour map SURVIVES a change of dimension. That map is what gives an account
 * the same colour from one plot to the next.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function clearPlotsSheet_(sheet) {
  sheet.getCharts().forEach(function (chart) {
    sheet.removeChart(chart);
  });
  const maxRows = sheet.getMaxRows();
  const lastCol = Math.min(sheet.getMaxColumns(), CONFIG.PLOTS.PRESERVE.COL - 1);
  if (lastCol < 1) return;
  const all = sheet.getRange(1, 1, maxRows, lastCol);
  all.breakApart();
  all.clearContent().clearDataValidations().clearFormat();
}

/**
 * @param {string} dimension
 * @param {!Array<!Object>} accounts
 * @return {!Array<{label: string, value: string, balance: *}>}
 */
function getPlotsSelectorItems_(dimension, accounts) {
  const d = CONFIG.PLOTS.DIMENSION;
  if (dimension === d.ACCOUNTS) {
    return accounts.map(function (a) {
      return { label: plotsDisplayName_(a), value: a.account_id, balance: a.balance };
    });
  }
  if (dimension === d.TYPE) {
    return getDropdownList_('Types').map(function (v) {
      return { label: v, value: v, balance: sumPlotsBalances_(accounts, 'type', v) };
    });
  }
  if (dimension === d.PERSON) {
    return getDropdownList_('Persons').map(function (v) {
      return { label: v, value: v, balance: sumPlotsBalances_(accounts, 'person', v) };
    });
  }
  if (dimension === d.CATEGORY) {
    return getDropdownList_('Categories').map(function (v) {
      return { label: v, value: v, balance: sumPlotsBalances_(accounts, 'category', v) };
    });
  }
  throw new Error('Unknown plot dimension: ' + dimension);
}

/**
 * @param {!Array<!Object>} accounts
 * @param {string} field
 * @param {string} value
 * @return {number|string}
 */
function sumPlotsBalances_(accounts, field, value) {
  let sum = 0;
  let any = false;
  accounts.forEach(function (a) {
    if (String(a[field] || '').trim() !== value) return;
    const b = toNumber_(a.balance);
    if (b === '') return;
    sum += b;
    any = true;
  });
  return any ? sum : '';
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} dimension
 * @param {!Array<!Object>} accounts
 * @param {!Array<string>} checkedValues
 * @return {number}
 */
function writePlotsSelectorChecklist_(sheet, dimension, accounts, checkedValues) {
  const items = getPlotsSelectorItems_(dimension, accounts);
  const checkedSet = {};
  checkedValues.forEach(function (v) {
    checkedSet[v] = true;
  });
  buildPlotsChecklist_(
    sheet,
    items.map(function (item) {
      return {
        label: item.label,
        value: item.value,
        balance: item.balance,
        checked: !!checkedSet[item.value],
      };
    })
  );
  return items.length;
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} dimension
 * @param {!Array<!Object>} accounts
 * @return {!Array<string>}
 */
function readPlotsSelectorChecked_(sheet, dimension, accounts) {
  return readPlotsChecklist_(sheet, getPlotsSelectorItems_(dimension, accounts));
}

/**
 * @param {!Array<!Object>} accounts
 * @param {string} dimension
 * @param {!Array<string>} checked
 * @return {!Array<string>}
 */
function resolvePlotsAccountIds_(accounts, dimension, checked) {
  const d = CONFIG.PLOTS.DIMENSION;
  const allowed = {};
  accounts.forEach(function (a) {
    allowed[a.account_id] = true;
  });
  if (dimension === d.ACCOUNTS) {
    return checked.filter(function (id) {
      return !!allowed[id];
    });
  }
  const field =
    dimension === d.TYPE ? 'type' : dimension === d.PERSON ? 'person' : 'category';
  return filterAccountsByCheckedValues_(accounts, field, checked);
}

/**
 * @param {!Object} preserve
 * @param {string} dimension
 * @return {!Array<string>}
 */
function getPlotsCheckedForDimension_(preserve, dimension) {
  const d = CONFIG.PLOTS.DIMENSION;
  if (dimension === d.ACCOUNTS) return preserve.accountsChecked || [];
  if (dimension === d.TYPE) return preserve.typesChecked || [];
  if (dimension === d.PERSON) return preserve.personsChecked || [];
  if (dimension === d.CATEGORY) return preserve.categoriesChecked || [];
  return [];
}

/**
 * @param {!Object} state
 * @param {string} dimension
 * @param {!Array<string>} checked
 */
function setPlotsCheckedForDimension_(state, dimension, checked) {
  const d = CONFIG.PLOTS.DIMENSION;
  if (dimension === d.ACCOUNTS) state.accountsChecked = checked;
  else if (dimension === d.TYPE) state.typesChecked = checked;
  else if (dimension === d.PERSON) state.personsChecked = checked;
  else if (dimension === d.CATEGORY) state.categoriesChecked = checked;
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<{label: string, value: string}>} items
 * @return {!Array<string>}
 */
function readPlotsChecklist_(sheet, items) {
  const list = CONFIG.PLOTS.SELECTOR;
  const checked = [];
  items.forEach(function (item, i) {
    const row = list.FIRST_ROW + i;
    if (sheet.getRange(row, list.CHECKBOX_COL).getValue() !== true) return;
    const id = String(sheet.getRange(row, list.ID_COL).getValue()).trim();
    checked.push(id || item.value);
  });
  return checked;
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {!Object}
 */
function readPlotsPreserve_(sheet) {
  const p = CONFIG.PLOTS.PRESERVE;
  const col = p.COL;
  return {
    dimension: String(sheet.getRange(p.ROWS.dimension, col).getValue()).trim(),
    chartType: String(sheet.getRange(p.ROWS.chartType, col).getValue()).trim(),
    accountsChecked: parsePlotsCsvList_(sheet.getRange(p.ROWS.accountsChecked, col).getValue()),
    typesChecked: parsePlotsCsvList_(sheet.getRange(p.ROWS.typesChecked, col).getValue()),
    personsChecked: parsePlotsCsvList_(sheet.getRange(p.ROWS.personsChecked, col).getValue()),
    categoriesChecked: parsePlotsCsvList_(sheet.getRange(p.ROWS.categoriesChecked, col).getValue()),
  };
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Object} state
 */
function writePlotsPreserve_(sheet, state) {
  const p = CONFIG.PLOTS.PRESERVE;
  const col = p.COL;
  sheet.getRange(p.ROWS.dimension, col).setValue(state.dimension || '');
  sheet.getRange(p.ROWS.chartType, col).setValue(state.chartType || '');
  sheet.getRange(p.ROWS.accountsChecked, col).setValue((state.accountsChecked || []).join(','));
  sheet.getRange(p.ROWS.typesChecked, col).setValue((state.typesChecked || []).join(','));
  sheet.getRange(p.ROWS.personsChecked, col).setValue((state.personsChecked || []).join(','));
  sheet.getRange(p.ROWS.categoriesChecked, col).setValue((state.categoriesChecked || []).join(','));
}

/**
 * Clears the helper table (E+) and charts; leaves selector columns A:D and the
 * hidden state columns intact.
 *
 * This used to clear from column E to the LAST column of the sheet, which swept
 * up the preserve column and the colour map on EVERY plot, whatever the
 * selection size. updatePlotsColorMap_() then read the map it had just erased,
 * always found nothing, and reassigned colours by selection order - so an
 * account changed colour depending on what else was ticked. The upper bound
 * below is what makes stable colours possible.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function clearPlotsHelperAndCharts_(sheet) {
  sheet.getCharts().forEach(function (chart) {
    sheet.removeChart(chart);
  });
  const maxRows = sheet.getMaxRows();
  const startCol = CONFIG.PLOTS.HELPER.START_COL;
  const endCol = Math.min(sheet.getMaxColumns(), CONFIG.PLOTS.PRESERVE.COL - 1);
  if (startCol > endCol) return;
  sheet
    .getRange(1, startCol, maxRows, endCol - startCol + 1)
    .clearContent()
    .clearFormat();
}

/**
 * @param {!Array<!Object>} selectedAccounts
 * @return {{labels: !Array<string>, keys: !Array<string>, series: !Array<!{account_id: string, label: string, values: !Array<*>}>, gaps: !Array<{monthLabel: string, accountLabel: string}>}}
 */
function buildPlotsMonthlyData_(selectedAccounts) {
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const months = plotsLastCalendarMonths_(CONFIG.PLOTS.MONTHS_COUNT);
  const labels = months.map(function (m) {
    return Utilities.formatDate(m.date, tz, 'MMM');
  });
  const keys = months.map(function (m) {
    return m.key;
  });

  const balanceSheet = getSheet_(CONFIG.TABS.BALANCE);
  const byAccountMonthDay = readPlotsBalanceIndex_(balanceSheet);
  const gaps = [];

  const series = selectedAccounts.map(function (acc) {
    const accountDays = byAccountMonthDay[acc.account_id] || {};
    const values = keys.map(function (key, i) {
      const bal = pickPlotsBalanceForMonth_(accountDays, key);
      if (bal === undefined) {
        gaps.push({
          monthLabel: plotsMonthLabel_(months[i].date, tz),
          accountLabel: plotsDisplayName_(acc),
        });
        return '';
      }
      return bal;
    });
    return {
      account_id: acc.account_id,
      label: plotsDisplayName_(acc),
      values: values,
    };
  });

  return { labels: labels, keys: keys, series: series, gaps: gaps };
}

/**
 * @param {number} count
 * @return {!Array<{date: !Date, key: string}>}
 */
function plotsLastCalendarMonths_(count) {
  const now = new Date();
  const months = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = d.getFullYear() + '-' + padZeros_(d.getMonth() + 1, 2);
    months.push({ date: d, key: key });
  }
  return months;
}

/**
 * Indexes Balance tab rows by account_id -> monthKey -> day-of-month -> balance.
 * Same-day re-sync replaces the stored value (last row wins).
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} balanceSheet
 * @return {!Object<string, !Object<string, !Object<number, number>>>}
 */
function readPlotsBalanceIndex_(balanceSheet) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = balanceSheet.getLastRow();
  const byAccountMonthDay = {};
  if (lastRow <= headerRow) return byAccountMonthDay;

  const numCols = CONFIG.BALANCE_COLUMNS.length;
  const dateIdx = CONFIG.BALANCE_COLUMNS.indexOf('date');
  const idIdx = CONFIG.BALANCE_COLUMNS.indexOf('account_id');
  const balIdx = CONFIG.BALANCE_COLUMNS.indexOf('balance');

  const values = balanceSheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();
  values.forEach(function (row) {
    const d = row[dateIdx];
    const id = String(row[idIdx] || '').trim();
    const bal = toNumber_(row[balIdx]);
    if (!id || !(d instanceof Date) || bal === '') return;

    const monthKey = d.getFullYear() + '-' + padZeros_(d.getMonth() + 1, 2);
    const day = d.getDate();
    if (!byAccountMonthDay[id]) byAccountMonthDay[id] = {};
    if (!byAccountMonthDay[id][monthKey]) byAccountMonthDay[id][monthKey] = {};
    byAccountMonthDay[id][monthKey][day] = bal;
  });
  return byAccountMonthDay;
}

/**
 * Picks the plot balance for one month using CONFIG.SETTINGS.BALANCE_SNAPSHOT_DAYS
 * priority (default 28, then 27, then 29).
 * @param {!Object<string, !Object<number, number>>} monthDays day -> balance for one month
 * @param {string} monthKey
 * @return {number|undefined}
 */
function pickPlotsBalanceForMonth_(monthDays, monthKey) {
  const days = monthDays[monthKey];
  if (!days) return undefined;
  const priority = CONFIG.SETTINGS.BALANCE_SNAPSHOT_DAYS;
  for (let i = 0; i < priority.length; i++) {
    const day = priority[i];
    if (days.hasOwnProperty(day)) return days[day];
  }
  return undefined;
}

/**
 * @param {!Date} monthStart First day of the month.
 * @param {string} tz Spreadsheet timezone.
 * @return {string}
 */
function plotsMonthLabel_(monthStart, tz) {
  return Utilities.formatDate(monthStart, tz, 'MMMM yyyy');
}

/**
 * Helper table at E1: row 1 = Month + account headers; rows 2+ = one month per row.
 * This orientation keeps months on the chart x-axis and each account as its own series.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {{labels: !Array<string>, series: !Array<!{label: string, values: !Array<*>}>}} monthly
 */
function writePlotsHelperTable_(sheet, monthly) {
  const row = CONFIG.PLOTS.HELPER.START_ROW;
  const startCol = CONFIG.PLOTS.HELPER.START_COL;
  const header = ['Month'].concat(
    monthly.series.map(function (s) {
      return s.label;
    })
  );

  // Guard the column budget (see CONFIG.PLOTS). The helper table grows with the
  // number of selected series; if it ever reached PRESERVE.COL it would silently
  // overwrite the saved state and colour map - exactly the bug this layout had
  // before. Fail loudly instead of corrupting state.
  const availableCols = CONFIG.PLOTS.PRESERVE.COL - startCol;
  if (header.length > availableCols) {
    throw new Error(
      'Too many series selected (' + (header.length - 1) + ') for the Plots layout. ' +
        'Maximum is ' + (availableCols - 1) + '. Uncheck some items, or move ' +
        'CONFIG.PLOTS.PRESERVE.COL and COLOR_MAP.START_COL further right.'
    );
  }

  sheet.getRange(row, startCol, 1, header.length).setValues([header]).setFontWeight('bold');

  const dataRows = monthly.labels.map(function (monthLabel, monthIdx) {
    const line = [monthLabel];
    monthly.series.forEach(function (s) {
      const v = s.values[monthIdx];
      line.push(v !== undefined && v !== '' ? v : '');
    });
    return line;
  });

  if (dataRows.length) {
    sheet.getRange(row + 1, startCol, dataRows.length, header.length).setValues(dataRows);
    if (monthly.series.length) {
      sheet
        .getRange(row + 1, startCol + 1, dataRows.length, monthly.series.length)
        .setNumberFormat('$#,##0.00');
    }
  }
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<string>} accountIds
 */
function updatePlotsColorMap_(sheet, accountIds) {
  const palette = CONFIG.PLOTS.PALETTE;
  const existing = readPlotsColorMap_(sheet);
  let nextIndex = 0;
  Object.keys(existing).forEach(function (id) {
    const idx = palette.indexOf(existing[id]);
    if (idx >= 0 && idx >= nextIndex) nextIndex = idx + 1;
  });

  accountIds.forEach(function (id) {
    if (existing[id]) return;
    existing[id] = palette[nextIndex % palette.length];
    nextIndex++;
  });

  writePlotsColorMap_(sheet, existing);
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {!Object<string, string>}
 */
function readPlotsColorMap_(sheet) {
  const cfg = CONFIG.PLOTS.COLOR_MAP;
  const col = cfg.START_COL;
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow < cfg.DATA_START_ROW) return map;

  const values = sheet.getRange(cfg.DATA_START_ROW, col, lastRow - cfg.DATA_START_ROW + 1, 2).getValues();
  values.forEach(function (row) {
    const id = String(row[0] || '').trim();
    const color = String(row[1] || '').trim();
    if (id && color) map[id] = color;
  });
  return map;
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Object<string, string>} map
 */
function writePlotsColorMap_(sheet, map) {
  const cfg = CONFIG.PLOTS.COLOR_MAP;
  const col = cfg.START_COL;
  const ids = Object.keys(map).sort();
  sheet.getRange(cfg.HEADER_ROW, col).setValue('account_id').setFontWeight('bold');
  sheet.getRange(cfg.HEADER_ROW, col + 1).setValue('color').setFontWeight('bold');

  const maxRow = sheet.getMaxRows();
  if (cfg.DATA_START_ROW <= maxRow) {
    sheet.getRange(cfg.DATA_START_ROW, col, maxRow - cfg.DATA_START_ROW + 1, 2).clearContent();
  }
  if (!ids.length) return;
  const rows = ids.map(function (id) {
    return [id, map[id]];
  });
  sheet.getRange(cfg.DATA_START_ROW, col, rows.length, 2).setValues(rows);
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {{labels: !Array<string>, series: !Array<!{account_id: string, label: string}>}} monthly
 * @param {string} chartType
 */
function buildPlotsEmbeddedChart_(sheet, monthly, chartType) {
  const seriesCount = monthly.series.length;
  if (!seriesCount) return;

  const monthCount = monthly.labels.length;
  const helper = CONFIG.PLOTS.HELPER;
  const dataRange = sheet.getRange(
    helper.START_ROW,
    helper.START_COL,
    monthCount + 1,
    seriesCount + 1
  );
  const colorMap = readPlotsColorMap_(sheet);
  const palette = CONFIG.PLOTS.PALETTE;

  const seriesOptions = {};
  const colorList = [];
  monthly.series.forEach(function (s, i) {
    const color = colorMap[s.account_id] || palette[i % palette.length];
    colorList.push(color);
    seriesOptions[i] = { color: color };
  });

  const chart = CONFIG.PLOTS.CHART;
  const builder = sheet
    .newChart()
    .asColumnChart()
    .addRange(dataRange)
    .setNumHeaders(1)
    .setOption('useFirstColumnAsDomain', true)
    .setPosition(chart.ANCHOR_ROW, chart.ANCHOR_COL, 0, 0)
    .setOption('title', 'Balance by month')
    .setOption('legend', { position: 'right' })
    .setOption('colors', colorList)
    .setOption('series', seriesOptions)
    .setOption('hAxis', {
      title: 'Month',
      showTextEvery: 1,
      slantedText: true,
      slantedTextAngle: 45,
    })
    .setOption('vAxis', { title: 'Balance' })
    .setOption('bar', { groupWidth: '70%' });

  if (chartType === CONFIG.PLOTS.CHART_TYPE.STACKED) {
    builder.setOption('isStacked', 'absolute');
  } else {
    builder.setOption('isStacked', false);
  }

  sheet.insertChart(builder.build());
}

/**
 * @param {!Array<!{values: !Array<*>}>} series
 * @return {boolean}
 */
function plotsDataMixedSign_(series) {
  let hasPositive = false;
  let hasNegative = false;
  series.forEach(function (s) {
    s.values.forEach(function (v) {
      if (v === '' || v === null || v === undefined) return;
      const n = Number(v);
      if (isNaN(n) || n === 0) return;
      if (n > 0) hasPositive = true;
      if (n < 0) hasNegative = true;
    });
  });
  return hasPositive && hasNegative;
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<{label: string, value: string, balance: *, checked: boolean}>} items
 */
function buildPlotsChecklist_(sheet, items) {
  const list = CONFIG.PLOTS.SELECTOR;
  if (!items.length) return;

  const firstRow = list.FIRST_ROW;
  const count = items.length;
  const labels = items.map(function (item) {
    return [item.label];
  });
  const checks = items.map(function (item) {
    return [!!item.checked];
  });
  const balances = items.map(function (item) {
    return [item.balance !== undefined && item.balance !== null ? item.balance : ''];
  });
  const ids = items.map(function (item) {
    return [item.value];
  });

  sheet.getRange(firstRow, list.LABEL_COL, count, 1).setValues(labels);
  setPlotsCheckboxRange_(sheet.getRange(firstRow, list.CHECKBOX_COL, count, 1), checks);
  sheet.getRange(firstRow, list.BALANCE_COL, count, 1).setValues(balances);
  sheet.getRange(firstRow, list.BALANCE_COL, count, 1).setNumberFormat('$#,##0.00');
  sheet.getRange(firstRow, list.ID_COL, count, 1).setValues(ids);
  trimPlotsSelectorRows_(sheet, count);
}

/**
 * Clears leftover Plots selector rows below the current item list.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {number} itemCount
 */
function trimPlotsSelectorRows_(sheet, itemCount) {
  const list = CONFIG.PLOTS.SELECTOR;
  const maxRows = CONFIG.PLOTS.SELECTOR_MAX_ROWS;
  const extra = maxRows - itemCount;
  if (extra <= 0) return;
  const startRow = list.FIRST_ROW + itemCount;
  sheet.getRange(startRow, list.LABEL_COL, extra, 4).clearContent().clearDataValidations();
}

/**
 * @param {!GoogleAppsScript.Spreadsheet.Range} range
 * @param {!Array<!Array<boolean>>} values
 */
function setPlotsCheckboxRange_(range, values) {
  range.clearContent().clearDataValidations();
  range.setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  range.setValues(values);
}

/**
 * Hides id (D), preserve (AN), and the colour map (AO–AP). Column C balance
 * stays visible.
 *
 * Also unhides M–O, where the state used to live. The old layout hid those, and
 * they would otherwise stay hidden forever in the middle of the helper table.
 */
function hidePlotsHiddenColumns_(sheet) {
  const LEGACY_STATE_FIRST_COL = 13; // M — former PRESERVE.COL
  const LEGACY_STATE_NUM_COLS = 3; // M, N, O — former PRESERVE + COLOR_MAP
  if (sheet.getMaxColumns() >= LEGACY_STATE_FIRST_COL + LEGACY_STATE_NUM_COLS - 1) {
    sheet.showColumns(LEGACY_STATE_FIRST_COL, LEGACY_STATE_NUM_COLS);
  }

  sheet.hideColumns(CONFIG.PLOTS.SELECTOR.ID_COL);
  sheet.hideColumns(CONFIG.PLOTS.PRESERVE.COL);
  sheet.hideColumns(CONFIG.PLOTS.COLOR_MAP.START_COL);
  sheet.hideColumns(CONFIG.PLOTS.COLOR_MAP.START_COL + 1);
}

/**
 * @param {*} raw
 * @return {!Array<string>}
 */
function parsePlotsCsvList_(raw) {
  const s = String(raw || '').trim();
  if (!s) return [];
  return s.split(',').map(function (v) {
    return v.trim();
  }).filter(Boolean);
}

/**
 * @param {!Object} acc
 * @return {string}
 */
function plotsDisplayName_(acc) {
  return dashboardNickname_(acc);
}

/**
 * @param {!Array<!Object>} accounts
 * @param {string} field
 * @param {!Array<string>} checkedValues
 * @return {!Array<string>}
 */
function filterAccountsByCheckedValues_(accounts, field, checkedValues) {
  const set = {};
  (checkedValues || []).forEach(function (v) {
    set[v] = true;
  });
  return accounts
    .filter(function (a) {
      return !!set[String(a[field] || '').trim()];
    })
    .map(function (a) {
      return a.account_id;
    });
}
