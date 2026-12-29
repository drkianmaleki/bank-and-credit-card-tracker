/**
 * =============================================================================
 * RetiredIds.js  -  The record of account ids that were retired
 * =============================================================================
 *
 * THE PROBLEM
 *   When a bank re-issues an account under a new id, the merge
 *   (AccountMerge.js) gives your row the new id, and the old id disappears
 *   from the Accounts tab. But a bridge may keep sending the OLD id, as a dead
 *   account whose data never changes. With no memory of it, the next update
 *   would take it for a brand new account: a false NEW ACCOUNT alert, an extra
 *   row on the Accounts tab and the Dashboard, and - if it sends transactions -
 *   the merged transactions pulled back under the old id and duplicated.
 *
 * THE RECORD
 *   The "Retired ids" tab lists every retired id, the account it belonged to,
 *   the id that replaced it, and the last day it had data. It is visible, you
 *   may read and edit it, and the merge adds a line for every pair it merges.
 *   Columns: CONFIG.RETIRED_IDS_COLUMNS, found by NAME in row 1.
 *   A first list - the seven accounts of 2 Dec 2026 - is CONFIG.RETIRED_IDS_SEED.
 *
 * WHEN AN ACCOUNT FROM THE BRIDGES IS IGNORED - the exact rule
 *   Ignored means: no row, no balance snapshot, its transactions dropped, and
 *   one line in the update dialog. It happens only when ALL of these hold:
 *     1. its id is on the Retired ids tab, and the line is active;
 *     2. its id is NOT on the Accounts tab (a row that is there is yours and is
 *        updated like any other);
 *     3. its data has a date, and the date is not in the future;
 *     4. that date is OLD by the one rule of the whole project (Freshness.js:
 *        more than BRIDGE_FRESH_DAYS days ago);
 *     5. when the line has a last_data_on, the date is not LATER than it. A
 *        line without one (typed by hand) is judged by 3 and 4 alone.
 *   Days are calendar days in the spreadsheet's time zone, as everywhere else.
 *
 * WHEN IN DOUBT, IT LETS THE ACCOUNT THROUGH AND SAYS SO
 *   Anything that fails the rule is NOT ignored: the account goes through
 *   exactly as it did before this file existed (so it can be recognised as a
 *   pair or reported as new) AND the update adds a warning that names it:
 *     no usable date                    "came back with no usable date"
 *     a date in the future              "came back dated in the future"
 *     current data (today, yesterday)   "came back with current data"
 *     newer than last_data_on           "newer than when it was retired"
 *     last_data_on is not yyyy-mm-dd    "has a last_data_on I cannot read"
 *   A false alarm costs a look. A wrongly hidden account could cost money.
 *
 * IF THE RECORD IS DAMAGED
 *   - Tab deleted:   rebuilt from a backup copy kept in Script Properties
 *                    (RETIRED_IDS_BACKUP), with a warning. With no backup:
 *                    the first time ever, a new tab is made from the seed; any
 *                    time after that the update STOPS before it writes
 *                    anything and says what to do (an empty new record would
 *                    quietly bring the old ids back).
 *   - Lines deleted: put back, with a warning. To stop using a line, type no
 *                    in its `active` cell. Deleting is never the way.
 *   - Row 1 broken (no old_id column): the update STOPS before it writes.
 *   - Finance > Setup > "Retired ids: create or restore" is the way out of
 *     every one of these. It keeps a damaged tab under another name.
 *   - The tab and the Update log are protected in "warning only" mode: Sheets
 *     asks "are you sure?" before an edit, and the edit is allowed.
 *   Warnings go to the update dialog, the Update log tab (UpdateLog.js) and the
 *   monthly email, so none is lost when nobody is watching.
 *
 * WHERE IT HOOKS IN
 *   Sync.fetchAndNormalizeSimpleFin_() loads the record BEFORE it contacts the
 *   bridges (so a stop happens before any network call or write) and applies
 *   it to what the bridges returned. Both the manual update and the monthly
 *   job go through that function, so neither can forget it. AccountMerge.js
 *   adds the retired ids, first, before it moves anything.
 * =============================================================================
 */

/** One Script Property holds 9 KB; a piece of the backup is 8000 characters. */
const RETIRED_IDS_PIECE_ = 8000;

/** Names of the protection on the tab (also how it is found again). */
const RETIRED_IDS_PROTECTION_ = 'Retired ids - edit on purpose only';

/**
 * @param {*} value
 * @return {string} The value as trimmed text; '' for nothing.
 */
function retiredText_(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

/**
 * Text that a spreadsheet cannot mistake for a formula.
 * @param {*} value
 * @return {string}
 */
function retiredCell_(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

/**
 * A date cell as text: a real date becomes yyyy-mm-dd (the spreadsheet's
 * time zone), anything else is kept as typed.
 * @param {*} value
 * @param {string} tz
 * @return {string}
 */
function retiredDayText_(value, tz) {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? '' : Utilities.formatDate(value, tz, 'yyyy-MM-dd');
  }
  return retiredText_(value);
}

/**
 * Reads a last_data_on. Only yyyy-mm-dd is understood, and only a real
 * calendar day: "2026-02-30" and "11/9/2026" are NOT guessed at.
 * @param {*} text
 * @return {{kind: string, text: string, day: (number|undefined)}} kind is
 *     'none' (empty), 'ok' (day = days since 1970-01-01) or 'bad'.
 */
function parseRetiredDay_(text) {
  const t = retiredText_(text);
  if (!t) return { kind: 'none', text: '' };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const ms = Date.UTC(y, mo - 1, d);
    const back = new Date(ms);
    if (back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d) {
      return { kind: 'ok', text: t, day: Math.round(ms / 86400000) };
    }
  }
  return { kind: 'bad', text: t };
}

/**
 * The `active` cell. Empty and "yes" mean used; "no" means switched off.
 * Anything else is not guessed at: the line is NOT used (so nothing is hidden
 * on a guess) and the update says so.
 * @param {*} value
 * @return {{on: boolean, bad: (string|undefined)}}
 */
function parseRetiredActive_(value) {
  if (value === true) return { on: true };
  if (value === false) return { on: false };
  const t = retiredText_(value).toLowerCase();
  if (t === '' || t === 'yes' || t === 'y' || t === 'true') return { on: true };
  if (t === 'no' || t === 'n' || t === 'false') return { on: false };
  return { on: false, bad: retiredText_(value) };
}

/**
 * @param {!Object} line
 * @return {!Array<string>} The line as one value per CONFIG.RETIRED_IDS_COLUMNS.
 */
function retiredLineArray_(line) {
  return CONFIG.RETIRED_IDS_COLUMNS.map(function (key) {
    if (key === 'active') return line.active === false ? 'no' : 'yes';
    return retiredText_(line[key]);
  });
}

/**
 * The lines of CONFIG.RETIRED_IDS_SEED, in the shape of the tab's lines.
 * @return {!Array<!Object>}
 */
function seedRetiredLines_() {
  return CONFIG.RETIRED_IDS_SEED.map(function (s) {
    const line = { row: 0, last_seen: '', active: true };
    CONFIG.RETIRED_IDS_COLUMNS.forEach(function (key) {
      if (key !== 'last_seen' && key !== 'active') line[key] = retiredText_(s[key]);
    });
    return line;
  });
}

/** An error that stops the update because the record cannot be trusted. */
function retiredIdsStop_(text) {
  const e = new Error(text);
  e.retiredIdsStop = true;
  return e;
}

// -----------------------------------------------------------------------------
// The tab
// -----------------------------------------------------------------------------

/**
 * Gives a tab "warning only" protection if it has none: Sheets asks before an
 * edit, and the edit is allowed. The script itself is never asked. Safe to
 * call every time. Never fails the update.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} description Also how the protection is recognised.
 * @return {boolean} Whether the tab is now protected.
 */
function protectWarningOnly_(sheet, description) {
  try {
    const existing = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET);
    for (let i = 0; i < existing.length; i++) {
      if (existing[i].getDescription() === description) {
        if (!existing[i].isWarningOnly()) existing[i].setWarningOnly(true);
        return true;
      }
    }
    const protection = sheet.protect();
    protection.setDescription(description);
    protection.setWarningOnly(true);
    return true;
  } catch (e) {
    log_('Could not protect the tab "' + sheet.getName() + '" (ignored): ' + (e && e.message ? e.message : e));
    return false;
  }
}

/**
 * Header look, text format for the date columns (so Sheets keeps yyyy-mm-dd
 * as typed instead of turning it into a date), column widths.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 */
function formatRetiredIdsTab_(sheet) {
  const cols = CONFIG.RETIRED_IDS_COLUMNS;
  const widths = {
    old_id: 300, account: 220, new_id: 300, last_data_on: 110, retired_on: 100,
    how: 70, last_seen: 100, active: 60, note: 260,
  };
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, cols.length).setFontWeight('bold');
  cols.forEach(function (key, i) {
    sheet.setColumnWidth(i + 1, widths[key] || 100);
  });
}

/**
 * Makes the tab, filled with `lines`, protected, formatted.
 *
 * The tab is inserted first and filled second, and a run can be cut short in
 * between (a Google error, a time limit). The note RETIRED_IDS_BUILDING says
 * so while it lasts, so that the next update can tell such a tab from one you
 * emptied yourself (see loadRetiredIds_).
 *
 * @param {!Array<!Object>} lines
 * @param {?GoogleAppsScript.Spreadsheet.Sheet=} leftOver An empty tab such a run
 *     left behind: filled instead of inserting a new one.
 * @return {!GoogleAppsScript.Spreadsheet.Sheet}
 */
function createRetiredIdsTab_(lines, leftOver) {
  const cols = CONFIG.RETIRED_IDS_COLUMNS;
  const props = PropertiesService.getScriptProperties();
  props.setProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING, 'yes');
  const sheet = leftOver || insertTabKeepingView_(getMainSpreadsheet_(), CONFIG.TABS.RETIRED_IDS);
  // Text first, values second: a date typed into a text cell stays as typed.
  ['last_data_on', 'retired_on', 'last_seen'].forEach(function (key) {
    sheet.getRange(1, cols.indexOf(key) + 1, sheet.getMaxRows(), 1).setNumberFormat('@');
  });
  const values = [cols.slice()].concat(
    lines.map(function (l) {
      return retiredLineArray_(l).map(retiredCell_);
    })
  );
  sheet.getRange(1, 1, values.length, cols.length).setValues(values);
  props.deleteProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING);
  formatRetiredIdsTab_(sheet);
  protectWarningOnly_(sheet, RETIRED_IDS_PROTECTION_);
  return sheet;
}

/**
 * Reads the tab by header NAME. A line without an old_id is skipped (and
 * reported when something else is written on it); a repeated old_id keeps its
 * first line.
 *
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} tz
 * @return {{
 *   lines: !Array<!Object>, warnings: !Array<string>, headerError: string,
 *   headerMap: !Object<string, number>
 * }}
 */
function readRetiredIdsTab_(sheet, tz) {
  const result = { lines: [], warnings: [], headerError: '', headerMap: {} };
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) {
    result.headerError = 'the tab is empty';
    return result;
  }
  const map = {};
  sheet.getRange(1, 1, 1, lastCol).getValues()[0].forEach(function (label, i) {
    const key = retiredText_(label).toLowerCase();
    if (key && !hasOwn_(map, key)) map[key] = i;
  });
  result.headerMap = map;
  if (!hasOwn_(map, 'old_id')) {
    result.headerError = 'there is no old_id column in row 1';
    return result;
  }
  if (lastRow < 2) return result;

  const firstRowOf = {};
  sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().forEach(function (r, i) {
    const rowNo = i + 2;
    const cell = function (key) {
      return hasOwn_(map, key) ? r[map[key]] : '';
    };
    const id = retiredText_(cell('old_id'));
    if (!id) {
      const anything = r.some(function (v) {
        return retiredText_(v) !== '';
      });
      if (anything) {
        result.warnings.push('Retired ids row ' + rowNo + ' has no old_id, so it is not used.');
      }
      return;
    }
    if (hasOwn_(firstRowOf, id)) {
      result.warnings.push(
        'Retired ids lists ' + id + ' twice (rows ' + firstRowOf[id] + ' and ' + rowNo +
          '); the first line is used.'
      );
      return;
    }
    firstRowOf[id] = rowNo;
    const active = parseRetiredActive_(cell('active'));
    if (active.bad !== undefined) {
      result.warnings.push(
        'Retired ids: the active cell of ' + id + ' says "' + active.bad +
          '". Type yes or no. Until then the line is not used.'
      );
    }
    result.lines.push({
      row: rowNo,
      old_id: id,
      account: retiredText_(cell('account')),
      new_id: retiredText_(cell('new_id')),
      last_data_on: retiredDayText_(cell('last_data_on'), tz),
      retired_on: retiredDayText_(cell('retired_on'), tz),
      how: retiredText_(cell('how')),
      last_seen: retiredDayText_(cell('last_seen'), tz),
      active: active.on,
      note: retiredText_(cell('note')),
    });
  });
  return result;
}

/**
 * Adds lines at the bottom of the tab, each value under its own header.
 * @param {!GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {!Array<!Object>} lines
 * @param {!Object<string, number>} headerMap From readRetiredIdsTab_().
 */
function appendRetiredLines_(sheet, lines, headerMap) {
  const cols = CONFIG.RETIRED_IDS_COLUMNS;
  let width = sheet.getLastColumn();
  Object.keys(headerMap).forEach(function (k) {
    width = Math.max(width, headerMap[k] + 1);
  });
  const start = sheet.getLastRow() + 1;
  const rows = lines.map(function (l) {
    const row = new Array(width).fill('');
    const values = retiredLineArray_(l);
    cols.forEach(function (key, i) {
      if (hasOwn_(headerMap, key)) row[headerMap[key]] = retiredCell_(values[i]);
    });
    return row;
  });
  const missingRows = start + rows.length - 1 - sheet.getMaxRows();
  if (missingRows > 0) sheet.insertRowsAfter(sheet.getMaxRows(), missingRows);
  sheet.getRange(start, 1, rows.length, width).setValues(rows);
}

// -----------------------------------------------------------------------------
// The backup copy
// -----------------------------------------------------------------------------

/**
 * @return {?{at: string, lines: !Array<!Object>}} The backup copy, or null when
 *     there is none or it cannot be read (a damaged copy is as good as none).
 */
function readRetiredIdsBackup_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const key = CONFIG.PROP_KEYS.RETIRED_IDS_BACKUP;
    const pieces = Number(props.getProperty(key));
    if (!pieces) return null;
    let json = '';
    for (let i = 0; i < pieces; i++) {
      const piece = props.getProperty(key + '_' + i);
      if (piece === null || piece === undefined) throw new Error('piece ' + i + ' is missing');
      json += piece;
    }
    const data = JSON.parse(json);
    if (!data || !Array.isArray(data.lines)) throw new Error('it holds no list');
    const lines = data.lines.map(function (a) {
      if (!Array.isArray(a) || a.length !== CONFIG.RETIRED_IDS_COLUMNS.length) {
        throw new Error('a line has the wrong size');
      }
      const l = { row: 0 };
      CONFIG.RETIRED_IDS_COLUMNS.forEach(function (k, i) {
        l[k] = String(a[i]);
      });
      l.active = l.active !== 'no';
      if (!l.old_id) throw new Error('a line has no old_id');
      return l;
    });
    return { at: String(data.at || ''), lines: lines };
  } catch (e) {
    log_('The Retired ids backup could not be read (treated as missing): ' + (e && e.message ? e.message : e));
    return null;
  }
}

/**
 * Saves the lines as the backup copy. Never throws.
 * @param {!Array<!Object>} lines
 * @param {!Date} now
 * @return {boolean} Whether it was saved.
 */
function writeRetiredIdsBackup_(lines, now) {
  try {
    const json = toAsciiJson_({ at: now.toISOString(), lines: lines.map(retiredLineArray_) });
    const props = PropertiesService.getScriptProperties();
    const key = CONFIG.PROP_KEYS.RETIRED_IDS_BACKUP;
    const before = Number(props.getProperty(key)) || 0;
    const pieces = [];
    for (let i = 0; i < json.length; i += RETIRED_IDS_PIECE_) {
      pieces.push(json.substring(i, i + RETIRED_IDS_PIECE_));
    }
    pieces.forEach(function (piece, i) {
      props.setProperty(key + '_' + i, piece);
    });
    props.setProperty(key, String(pieces.length));
    for (let i = pieces.length; i < before; i++) props.deleteProperty(key + '_' + i);
    return true;
  } catch (e) {
    log_('The Retired ids backup could not be saved: ' + (e && e.message ? e.message : e));
    return false;
  }
}

// -----------------------------------------------------------------------------
// Loading the record
// -----------------------------------------------------------------------------

/**
 * Makes sure the record is there and sound, repairing what can be repaired
 * safely, and returns its lines. Called at the start of every update, before
 * anything is fetched or written.
 *
 *   tab present, readable   its lines are used; lines the backup has and the
 *                           tab lacks are put back (warning); the backup is
 *                           brought up to date
 *   tab missing             rebuilt from the backup (warning); no backup and
 *                           the record never existed -> made from the seed;
 *                           no backup and it did exist -> STOP
 *   tab unreadable          STOP
 *
 * @param {!Date} now
 * @return {{
 *   lines: !Array<!Object>, warnings: !Array<string>, created: boolean,
 *   restored: boolean, putBack: number, headerMap: !Object<string, number>
 * }}
 * @throws {Error} (retiredIdsStop = true) when the record cannot be trusted.
 */
function loadRetiredIds_(now) {
  const ss = getMainSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone();
  const props = PropertiesService.getScriptProperties();
  const initKey = CONFIG.PROP_KEYS.RETIRED_IDS_INIT;
  const everExisted = !!props.getProperty(initKey);
  const backup = readRetiredIdsBackup_();
  const out = { lines: [], warnings: [], created: false, restored: false, putBack: 0, headerMap: {} };

  let sheet = ss.getSheetByName(CONFIG.TABS.RETIRED_IDS);
  // An EMPTY tab that is marked as being built is what a run cut short while
  // making the tab leaves behind: it is treated like a missing one. (An empty
  // tab without the mark is yours, and stops the update below.)
  const leftOver =
    sheet && props.getProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING) && sheet.getLastRow() < 1 && sheet.getLastColumn() < 1
      ? sheet
      : null;
  if (!sheet || leftOver) {
    if (backup) {
      sheet = createRetiredIdsTab_(backup.lines, leftOver);
      out.restored = true;
      out.warnings.push(
        'The Retired ids tab was ' + (leftOver ? 'left empty by an update that was cut short' : 'missing') +
          '. It was rebuilt from its backup copy (' + countOf_(backup.lines.length, 'line', 'lines') + ').'
      );
    } else if (everExisted) {
      throw retiredIdsStop_(
        'The "Retired ids" tab is ' + (leftOver ? 'empty' : 'missing') + ' and its backup copy cannot be found, so the update ' +
          'was stopped before it wrote anything. An empty new list would let the old ids come ' +
          'back as new accounts.\n\nRun Finance > Setup > Retired ids: create or restore, ' +
          'then update again.'
      );
    } else {
      sheet = createRetiredIdsTab_(seedRetiredLines_(), leftOver);
      out.created = true;
    }
  } else {
    protectWarningOnly_(sheet, RETIRED_IDS_PROTECTION_);
    // A note left behind by a cut after the tab was filled: nothing to do any more.
    if (props.getProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING)) {
      props.deleteProperty(CONFIG.PROP_KEYS.RETIRED_IDS_BUILDING);
    }
  }

  let read = readRetiredIdsTab_(sheet, tz);
  if (read.headerError) {
    throw retiredIdsStop_(
      'The "Retired ids" tab cannot be read (' + read.headerError + '), so the update was ' +
        'stopped before it wrote anything.\n\nFix row 1 so it has the headers ' +
        CONFIG.RETIRED_IDS_COLUMNS.join(', ') + ', or run Finance > Setup > Retired ids: ' +
        'create or restore (it keeps the damaged tab under another name).'
    );
  }
  out.warnings = out.warnings.concat(read.warnings);

  // Lines the last backup had that the tab no longer has: put back.
  if (backup && !out.restored) {
    const onTab = {};
    read.lines.forEach(function (l) {
      onTab[l.old_id] = true;
    });
    const gone = backup.lines.filter(function (b) {
      return !hasOwn_(onTab, b.old_id);
    });
    if (gone.length) {
      appendRetiredLines_(sheet, gone, read.headerMap);
      read = readRetiredIdsTab_(sheet, tz);
      out.putBack = gone.length;
      out.warnings.push(
        countOf_(gone.length, 'line was', 'lines were') + ' deleted from the Retired ids tab and ' +
          (gone.length === 1 ? 'has' : 'have') + ' been put back: ' +
          gone.map(function (g) {
            return g.old_id;
          }).join(', ') +
          '. To stop using a line, type no in its active cell instead of deleting it.'
      );
    }
  }
  out.lines = read.lines;
  out.headerMap = read.headerMap;

  // The tab is what you edit; the backup follows it.
  const current = JSON.stringify(read.lines.map(retiredLineArray_));
  if (!backup || JSON.stringify(backup.lines.map(retiredLineArray_)) !== current) {
    if (!writeRetiredIdsBackup_(read.lines, now)) {
      out.warnings.push('The backup copy of the Retired ids could not be saved. The tab itself is fine.');
    } else if (!backup && everExisted) {
      out.warnings.push('The backup copy of the Retired ids was missing. It has been written again from the tab.');
    }
  }
  if (!everExisted || out.created || out.restored) props.setProperty(initKey, now.toISOString());
  return out;
}

// -----------------------------------------------------------------------------
// Applying it
// -----------------------------------------------------------------------------

/**
 * @return {!Object<string, boolean>} Every account_id on the Accounts tab. An
 *     unreadable tab gives an empty set: the update reports that problem
 *     itself, in its own step.
 */
function retiredIdsOnAccountsTab_() {
  const ids = {};
  try {
    const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
    const headerRow = CONFIG.SETTINGS.HEADER_ROW;
    const lastRow = sheet.getLastRow();
    if (lastRow > headerRow) {
      const col = accountColIndex_('account_id') + 1;
      sheet.getRange(headerRow + 1, col, lastRow - headerRow, 1).getValues().forEach(function (r) {
        const id = retiredText_(r[0]);
        if (id) ids[id] = true;
      });
    }
  } catch (e) {
    log_('Retired ids: the Accounts tab could not be read here (the update reports it): ' + (e && e.message ? e.message : e));
  }
  return ids;
}

/**
 * Decides about ONE account the bridges sent whose id is a retired one. The
 * rule is in the header of this file.
 *
 * @param {!Object} line The Retired ids line.
 * @param {!Object} acc The account as normalized (account_id, last_updated).
 * @param {!Date} now
 * @param {string} tz
 * @return {{ignore: boolean, why: string, warning: string}}
 */
function judgeRetiredId_(line, acc, now, tz) {
  const f = accountFreshness_(acc.account_id, acc.last_updated, now, tz);
  const dayText = f.lastUpdated ? Utilities.formatDate(f.lastUpdated, tz, 'yyyy-MM-dd') : '';
  const lead =
    'Retired id ' + (line.account ? line.account + ' (' + line.old_id + ')' : line.old_id) +
    (line.new_id ? ', replaced by ' + line.new_id + ',' : '') + ' ';

  if (f.state === 'undated' || f.state === 'manual') {
    return { ignore: false, why: 'undated', warning: lead + 'came back with no usable date, so it was NOT ignored.' };
  }
  if (f.ageDays < 0) {
    return {
      ignore: false, why: 'future',
      warning: lead + 'came back dated in the future (' + dayText + '), so it was NOT ignored.',
    };
  }
  if (f.state === 'current') {
    return {
      ignore: false, why: 'current',
      warning: lead + 'came back with current data (' + dayText + '), so it was NOT ignored. Is the account live again?',
    };
  }
  const recorded = parseRetiredDay_(line.last_data_on);
  if (recorded.kind === 'bad') {
    return {
      ignore: false, why: 'bad-date',
      warning: lead + 'has a last_data_on I cannot read ("' + recorded.text + '"; write it as yyyy-mm-dd), so it was NOT ignored.',
    };
  }
  if (recorded.kind === 'ok' && calendarDayNumber_(f.lastUpdated, tz) > recorded.day) {
    return {
      ignore: false, why: 'newer',
      warning: lead + 'came back with data from ' + dayText + ', newer than when it was retired (' +
        recorded.text + '), so it was NOT ignored.',
    };
  }
  return { ignore: true, why: recorded.kind === 'ok' ? 'frozen' : 'old', warning: '' };
}

/**
 * Takes the retired ids out of what the bridges sent.
 *
 * @param {!Object} record From loadRetiredIds_().
 * @param {!Array<!Object>} accounts Normalized accounts, every bridge.
 * @param {!Array<!Object>} transactions Normalized transactions, every bridge.
 * @param {!Date} now
 * @return {{
 *   accounts: !Array<!Object>, transactions: !Array<!Object>,
 *   retired: {
 *     ignored: !Array<{id: string, name: string, newId: string}>,
 *     warnings: !Array<string>, created: boolean, restored: boolean, lines: number
 *   }
 * }}
 */
function applyRetiredIds_(record, accounts, transactions, now) {
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const active = {};
  record.lines.forEach(function (l) {
    if (l.active) active[l.old_id] = l;
  });
  const onTab = Object.keys(active).length ? retiredIdsOnAccountsTab_() : {};

  const kept = [];
  const ignored = [];
  const ignoredIds = {};
  const warnings = record.warnings.slice();
  accounts.forEach(function (a) {
    const line = hasOwn_(active, a.account_id) ? active[a.account_id] : null;
    if (!line || hasOwn_(onTab, a.account_id)) {
      kept.push(a);
      return;
    }
    const verdict = judgeRetiredId_(line, a, now, tz);
    if (verdict.ignore) {
      ignoredIds[a.account_id] = line;
      ignored.push({ id: a.account_id, name: line.account || a.account_name || a.account_id, newId: line.new_id });
      return;
    }
    warnings.push(verdict.warning);
    kept.push(a);
  });

  const keptTransactions = transactions.filter(function (t) {
    return !hasOwn_(ignoredIds, t.account_id);
  });
  if (ignored.length) {
    log_(
      'Retired ids ignored (' + ignored.length + '): ' +
        ignored.map(function (i) {
          return i.name + ' ' + i.id;
        }).join('; ') +
        '. Transactions dropped: ' + (transactions.length - keptTransactions.length) + '.'
    );
    markRetiredIdsSeen_(record, ignoredIds, now, tz);
  }
  return {
    accounts: kept,
    transactions: keptTransactions,
    retired: {
      ignored: ignored,
      warnings: warnings,
      created: record.created,
      restored: record.restored,
      lines: record.lines.length,
    },
  };
}

/**
 * Writes today's date in last_seen for the retired ids that were just ignored,
 * and keeps the backup in step. A note, never a reason to fail an update.
 * @param {!Object} record
 * @param {!Object<string, !Object>} ignoredIds old_id -> line
 * @param {!Date} now
 * @param {string} tz
 */
function markRetiredIdsSeen_(record, ignoredIds, now, tz) {
  try {
    const sheet = getMainSpreadsheet_().getSheetByName(CONFIG.TABS.RETIRED_IDS);
    if (!sheet || !hasOwn_(record.headerMap, 'last_seen')) return;
    const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    let changed = false;
    record.lines.forEach(function (l) {
      if (!hasOwn_(ignoredIds, l.old_id) || l.last_seen === today) return;
      sheet.getRange(l.row, record.headerMap.last_seen + 1).setValue(today);
      l.last_seen = today;
      changed = true;
    });
    if (changed) writeRetiredIdsBackup_(record.lines, now);
  } catch (e) {
    log_('Retired ids: last_seen was not updated (ignored): ' + (e && e.message ? e.message : e));
  }
}

// -----------------------------------------------------------------------------
// Used by the merge
// -----------------------------------------------------------------------------

/**
 * Adds the ids a merge is about to retire. Called by the merge BEFORE it moves
 * anything, so a record that cannot be written stops the merge cleanly. An id
 * that is already listed is left as it is (a merge that stopped half-way and
 * is repeated must not write twice).
 *
 * @param {!Array<{oldId: string, newId: string, name: string, lastData: ?Date}>} entries
 * @param {!Date} now
 * @return {{added: number, warnings: !Array<string>}}
 * @throws {Error} When the record cannot be trusted (see loadRetiredIds_).
 */
function recordRetiredIds_(entries, now) {
  const record = loadRetiredIds_(now);
  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const have = {};
  record.lines.forEach(function (l) {
    have[l.old_id] = true;
  });
  const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const fresh = [];
  entries.forEach(function (e) {
    if (hasOwn_(have, e.oldId)) return;
    have[e.oldId] = true;
    fresh.push({
      row: 0,
      old_id: e.oldId,
      account: e.name || '',
      new_id: e.newId,
      last_data_on: e.lastData instanceof Date && !isNaN(e.lastData.getTime())
        ? Utilities.formatDate(e.lastData, tz, 'yyyy-MM-dd')
        : '',
      retired_on: today,
      how: 'merge',
      last_seen: '',
      active: true,
      note: '',
    });
  });
  if (fresh.length) {
    const sheet = getMainSpreadsheet_().getSheetByName(CONFIG.TABS.RETIRED_IDS);
    appendRetiredLines_(sheet, fresh, record.headerMap);
    const after = readRetiredIdsTab_(sheet, tz);
    if (!writeRetiredIdsBackup_(after.lines, now)) {
      record.warnings.push('The backup copy of the Retired ids could not be saved. The tab itself is fine.');
    }
  }
  return { added: fresh.length, warnings: record.warnings };
}

// -----------------------------------------------------------------------------
// The way out: Finance > Setup > Retired ids: create or restore
// -----------------------------------------------------------------------------

/**
 * Makes the tab if it is missing, puts back lines that were deleted, and sets
 * a damaged tab aside under another name before building a new one. The text
 * says what was done.
 *
 * Source of the lines, best first: the tab itself, the backup copy, the seed.
 *
 * @param {!Date} now
 * @return {string} What happened, for a dialog.
 */
function repairRetiredIdsTab_(now) {
  const ss = getMainSpreadsheet_();
  const tz = ss.getSpreadsheetTimeZone();
  const props = PropertiesService.getScriptProperties();
  const backup = readRetiredIdsBackup_();
  const seed = seedRetiredLines_();
  const said = [];

  // Where a rebuilt tab gets its lines, and how to say so.
  const source = backup
    ? { lines: backup.lines, from: 'from its backup copy' }
    : { lines: seed, from: 'from the built-in list of the seven accounts of 2 Dec 2026' };

  let sheet = ss.getSheetByName(CONFIG.TABS.RETIRED_IDS);
  if (!sheet) {
    sheet = createRetiredIdsTab_(source.lines);
    said.push('The Retired ids tab was missing. It was rebuilt ' + source.from + '.');
  } else {
    const read = readRetiredIdsTab_(sheet, tz);
    if (read.headerError) {
      const stamp = Utilities.formatDate(now, tz, 'yyyy-MM-dd HHmm');
      const asideName = CONFIG.TABS.RETIRED_IDS + ' (damaged ' + stamp + ')';
      sheet.setName(asideName);
      sheet = createRetiredIdsTab_(source.lines);
      said.push(
        'The Retired ids tab could not be read (' + read.headerError + '). It was kept as "' +
          asideName + '" and a new one was built ' + source.from + '.'
      );
    } else {
      // Lines the backup or the seed has and the tab lacks are put back.
      const onTab = {};
      read.lines.forEach(function (l) {
        onTab[l.old_id] = true;
      });
      const missing = [];
      (backup ? backup.lines : []).concat(seed).forEach(function (l) {
        if (hasOwn_(onTab, l.old_id)) return;
        onTab[l.old_id] = true;
        missing.push(l);
      });
      if (missing.length) {
        appendRetiredLines_(sheet, missing, read.headerMap);
        said.push(countOf_(missing.length, 'missing line was', 'missing lines were') + ' put back.');
      } else {
        said.push('The Retired ids tab is fine; nothing needed repair.');
      }
    }
  }

  protectWarningOnly_(sheet, RETIRED_IDS_PROTECTION_);
  const after = readRetiredIdsTab_(sheet, tz);
  writeRetiredIdsBackup_(after.lines, now);
  props.setProperty(CONFIG.PROP_KEYS.RETIRED_IDS_INIT, now.toISOString());
  const inUse = after.lines.filter(function (l) {
    return l.active;
  }).length;
  said.push('It lists ' + countOf_(after.lines.length, 'id', 'ids') + ', ' + inUse + ' in use.');
  return said.join(' ');
}

/** Handler: Finance > Setup > Retired ids: create or restore. */
function menuRestoreRetiredIds() {
  const ui = SpreadsheetApp.getUi();
  try {
    ui.alert('Retired ids', repairRetiredIdsTab_(new Date()), ui.ButtonSet.OK);
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    log_('Retired ids: create or restore failed: ' + msg);
    ui.alert('Retired ids - not done', msg, ui.ButtonSet.OK);
  }
}
