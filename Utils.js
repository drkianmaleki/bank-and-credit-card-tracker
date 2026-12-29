/**
 * =============================================================================
 * Utils.js  -  Shared, dependency-free helper functions
 * =============================================================================
 *
 * PURPOSE
 *   Small reusable helpers used across modules: spreadsheet/sheet access,
 *   header->column-index maps, user-facing toasts, safe logging (with secret
 *   redaction), and manual-id generation.
 *
 * CONVENTIONS
 *   - Functions ending in an underscore (foo_) are considered "private" to the
 *     project (not intended as menu entry points). Apps Script has no real
 *     visibility modifiers; the underscore is a naming convention only.
 * =============================================================================
 */

/**
 * Returns the bound spreadsheet (Finance 7.0).
 * @return {!GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getMainSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * Returns a sheet by name from the main spreadsheet, throwing a clear error if
 * it does not exist (so callers fail loudly instead of writing to the wrong tab).
 *
 * THE ACCOUNTS TAB PASSES ONE EXTRA CHECK HERE
 *   Every function reaches the Accounts tab through this helper, so this is the
 *   one door where its column layout can be verified before anything reads it
 *   by position - see ensureAccountsLayout_() in AccountsSync.js. Putting the
 *   check here means no caller, present or future, can forget it: menu
 *   actions, the Plot menu, Repair sheet and the monthly trigger all pass
 *   through. It costs one read of the header row.
 *
 * @param {string} name Tab name (use CONFIG.TABS.*).
 * @return {!GoogleAppsScript.Spreadsheet.Sheet}
 */
function getSheet_(name) {
  const sheet = getMainSpreadsheet_().getSheetByName(name);
  if (!sheet) {
    throw new Error('Required tab not found: "' + name + '". Check CONFIG.TABS.');
  }
  if (name === CONFIG.TABS.ACCOUNTS) ensureAccountsLayout_(sheet);
  return sheet;
}

/**
 * Builds a map of header label -> 0-based column index by reading the header
 * row of a sheet. Lets modules address columns by name instead of hardcoding
 * letters, which keeps code resilient to column reordering.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {!Object<string, number>}
 */
function getHeaderIndexMap_(sheet) {
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return {};
  const headers = sheet.getRange(headerRow, 1, 1, lastCol).getValues()[0];
  const map = {};
  headers.forEach(function (label, i) {
    const key = String(label).trim();
    if (key) map[key] = i;
  });
  return map;
}

/**
 * Shows a short, non-blocking toast in the bottom-right of the spreadsheet.
 * @param {string} message
 * @param {string=} title Optional title (defaults to "Finance").
 */
function toast_(message, title) {
  getMainSpreadsheet_().toast(message, title || 'Finance', 5);
}

/**
 * Logs a message to Stackdriver/Logger.
 *
 * NEVER pass an access URL, even partially masked. The rule in this project is
 * that a credential is not logged at all: identify a bridge by its id and host,
 * using bridgeHostFromUrl_() (SimpleFinClient.js), which discards the credential
 * entirely rather than obscuring it. A URL-redaction helper used to live here
 * and was removed when it lost its last caller — masking invites the mistake of
 * passing a URL to a logger that does not mask.
 *
 * @param {string} message
 */
function log_(message) {
  console.log('[Finance] ' + message);
}

/**
 * Adds a tab WITHOUT changing the tab you are looking at. Sheets makes a newly
 * inserted tab the active one, which would throw you onto the new tab in the
 * middle of an update.
 * @param {!GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @param {string} name
 * @return {!GoogleAppsScript.Spreadsheet.Sheet} The new tab.
 */
function insertTabKeepingView_(ss, name) {
  let watched = null;
  try {
    watched = ss.getActiveSheet();
  } catch (e) {
    watched = null;
  }
  const sheet = ss.insertSheet(name);
  if (watched) {
    try {
      ss.setActiveSheet(watched);
    } catch (e) {
      log_('Could not go back to the tab you were on (ignored): ' + (e && e.message ? e.message : e));
    }
  }
  return sheet;
}

/**
 * JSON as plain printable ASCII: every character outside the printable range
 * becomes a backslash-u escape, so text stored in a Script Property can be cut
 * into pieces anywhere and its size in bytes is its length.
 * @param {*} value
 * @return {string}
 */
function toAsciiJson_(value) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, function (ch) {
    return '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4);
  });
}

/**
 * Returns the 0-based column index for an Accounts column key (from
 * CONFIG.ACCOUNTS_COLUMNS), throwing if the key is unknown.
 * @param {string} key e.g. 'account_id', 'balance'.
 * @return {number} 0-based column index.
 */
function accountColIndex_(key) {
  const col = CONFIG.ACCOUNTS_COLUMNS.filter(function (c) {
    return c.key === key;
  })[0];
  if (!col) throw new Error('Unknown Accounts column key: ' + key);
  return col.index;
}

/**
 * Resolves the 0-based column index for a header key on any known tab.
 * Accounts uses the object-based CONFIG.ACCOUNTS_COLUMNS; the other data tabs
 * use their string-array header lists (index = position in the array).
 * @param {string} tabKey Key into CONFIG.TABS (e.g. 'ACCOUNTS', 'SUBSCRIPTIONS').
 * @param {string} columnKey Header label.
 * @return {number} 0-based column index.
 */
function colIndexForTab_(tabKey, columnKey) {
  if (tabKey === 'ACCOUNTS') return accountColIndex_(columnKey);
  const arrays = {
    BALANCE: CONFIG.BALANCE_COLUMNS,
    TRANSACTION: CONFIG.TRANSACTION_COLUMNS,
    SUBSCRIPTIONS: CONFIG.SUBSCRIPTIONS_COLUMNS,
  };
  const arr = arrays[tabKey];
  if (!arr) throw new Error('No column list for tab key: ' + tabKey);
  const idx = arr.indexOf(columnKey);
  if (idx < 0) throw new Error('Column "' + columnKey + '" not found in ' + tabKey);
  return idx;
}

/**
 * Parses a SimpleFIN money value (usually a string like "-12.34") into a Number.
 * Returns '' (blank) when the value is missing or not a valid number, so the
 * cell stays empty rather than showing NaN.
 * @param {*} value
 * @return {number|string}
 */
function toNumber_(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  return isNaN(n) ? '' : n;
}

/**
 * Left-pads a number with zeros to the given width (e.g. padZeros_(7, 4) -> "0007").
 * @param {number} n
 * @param {number} width
 * @return {string}
 */
function padZeros_(n, width) {
  let s = String(n);
  while (s.length < width) s = '0' + s;
  return s;
}

/**
 * Generates the next manual account id (e.g. "manual-0001") by scanning the
 * Accounts tab's account_id column for existing "manual-####" ids and
 * incrementing the highest one found.
 * @return {string} The next unused manual id.
 */
function generateNextManualId_() {
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const prefix = CONFIG.SETTINGS.MANUAL_ID_PREFIX;
  const width = CONFIG.SETTINGS.MANUAL_ID_PAD_WIDTH;
  const idIndex = accountColIndex_('account_id');
  const lastRow = sheet.getLastRow();
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;

  let maxNum = 0;
  if (lastRow > headerRow) {
    const values = sheet
      .getRange(headerRow + 1, idIndex + 1, lastRow - headerRow, 1)
      .getValues();
    values.forEach(function (row) {
      const id = String(row[0] || '').trim();
      if (id.indexOf(prefix) === 0) {
        const num = parseInt(id.substring(prefix.length), 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      }
    });
  }
  return prefix + padZeros_(maxNum + 1, width);
}

/**
 * Formats credit_limit and apr for the Dashboard "limit (apr)" column,
 * e.g. "5000 (24.99%)".
 * @param {*} creditLimit
 * @param {*} apr
 * @return {string}
 */
function formatLimitApr_(creditLimit, apr) {
  const limitPart = formatCurrencyPlain_(creditLimit);
  const aprPart = formatAprPercent_(apr);
  if (limitPart && aprPart) return limitPart + ' (' + aprPart + ')';
  if (limitPart) return limitPart;
  if (aprPart) return '(' + aprPart + ')';
  return '';
}

/**
 * Returns true when an Accounts `include` cell means "show on Dashboard/Plots".
 * Accepts checkbox TRUE and legacy text (yes, true, active, 1).
 * @param {*} value
 * @return {boolean}
 */
function isAccountIncluded_(value) {
  if (value === true) return true;
  if (value === false) return false;
  const s = String(value || '').trim().toLowerCase();
  if (!s) return false;
  if (s === 'false' || s === 'no' || s === 'n' || s === '0' || s === 'inactive') return false;
  return s === 'true' || s === 'yes' || s === 'y' || s === '1' || s === 'include' || s === 'active';
}

/**
 * Formats APR as a percentage string for display.
 * @param {*} apr
 * @return {string}
 */
function formatAprPercent_(apr) {
  if (apr === '' || apr === null || apr === undefined) return '';
  if (typeof apr === 'number') {
    let n = apr;
    if (n > 0 && n <= 1) n = n * 100;
    return n.toFixed(2).replace(/\.?0+$/, '') + '%';
  }
  const s = String(apr).trim();
  if (!s) return '';
  if (s.indexOf('%') >= 0) return s;
  const n = Number(s);
  if (!isNaN(n)) {
    let pct = n;
    if (pct > 0 && pct <= 1) pct = pct * 100;
    return pct.toFixed(2).replace(/\.?0+$/, '') + '%';
  }
  return s;
}

/**
 * Formats a number as plain currency text without a formula (for limit_apr display).
 * @param {*} value
 * @return {string}
 */
function formatCurrencyPlain_(value) {
  if (value === '' || value === null || value === undefined) return '';
  const n = Number(value);
  if (isNaN(n)) return String(value).trim();
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

/**
 * Dashboard nickname: uses nickname, or " >>" + account_name when nickname is blank.
 * @param {!Object} acc
 * @return {string}
 */
function dashboardNickname_(acc) {
  const nick = String(acc.nickname || '').trim();
  if (nick) return nick;
  const name = String(acc.account_name || '').trim();
  if (name) return ' >>' + name;
  return '';
}

/**
 * Ensures a URL string has a scheme so Sheets accepts it as a link target.
 * @param {string} url
 * @return {string}
 */
function normalizeUrl_(url) {
  const s = String(url).trim();
  if (/^https?:\/\//i.test(s)) return s;
  return 'https://' + s;
}

/**
 * Escapes text for safe use inside HTML (element content or a quoted attribute).
 * Used by the monthly email: nicknames, institution names and links come from
 * sheet cells and from the bridges, so they are never trusted as markup.
 * @param {*} value
 * @return {string}
 */
function escapeHtml_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
