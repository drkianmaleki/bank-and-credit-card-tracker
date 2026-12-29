/**
 * =============================================================================
 * scripts/fake-apps-script.cjs  -  In-memory stand-ins for Apps Script services
 * =============================================================================
 *
 * Loaded by scripts/test.cjs INSIDE the same sandbox as the project files, so
 * the code under test sees SpreadsheetApp, Utilities, PropertiesService,
 * UrlFetchApp and MailApp exactly as it does in Apps Script - only backed by
 * plain arrays, with a clock the tests control.
 *
 * Deliberately small. It models what the project relies on: cell values and
 * formulas, row/column limits, column inserts, row deletes, hidden and frozen
 * columns, the header filter, rich-text links, dialogs (with the answer a
 * test chooses), menus, properties, HTTP and mail.
 * It does NOT model conditional formatting, number formats, data validation
 * or charts.
 *
 * Everything the tests need is reached through the global `__fake`.
 * Not pushed to Apps Script (scripts/ is in .claspignore).
 * =============================================================================
 */
(function (global) {
  // ----------------------------------------------------------------- clock ---
  const RealDate = Date;
  let nowMs = RealDate.UTC(2026, 10, 28, 14, 0, 0); // 2026-11-28 08:00 America/Chicago

  // The script's own time zone (appsscript.json "timeZone"). In Apps Script the
  // LOCAL-time parts of a Date - getDate(), setMonth(), new Date(y, m, d) - follow
  // THIS zone, not the machine's. The stand-in does the same, so a test gives the
  // same answer on a laptop in Chicago, on the CI server (UTC) and anywhere else.
  const SCRIPT_TZ = (typeof __host !== 'undefined' && __host.scriptTimeZone) || 'America/Chicago';
  const wallFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: SCRIPT_TZ,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  });
  const zoneNameFormat = new Intl.DateTimeFormat('en-US', { timeZone: SCRIPT_TZ, timeZoneName: 'long' });
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** The wall clock in the script zone at instant t (ms): {y, mo (0-11), d, h, mi, s, ms, dow}. */
  function wallParts(t) {
    const p = {};
    wallFormat.formatToParts(new RealDate(t)).forEach(function (x) {
      p[x.type] = x.value;
    });
    return {
      y: Number(p.year),
      mo: Number(p.month) - 1,
      d: Number(p.day),
      h: Number(p.hour) % 24,
      mi: Number(p.minute),
      s: Number(p.second),
      ms: ((t % 1000) + 1000) % 1000,
      dow: WEEKDAYS.indexOf(p.weekday),
    };
  }

  /** Milliseconds to ADD to the UTC instant t to get the wall clock in the script zone. */
  function zoneOffset(t) {
    const w = wallParts(t);
    return RealDate.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s, w.ms) - t;
  }

  /**
   * The instant whose wall clock reads `wall` (the wall-clock fields written as
   * if they were UTC, i.e. a Date.UTC(...) number). Like V8: a time that does
   * not exist (clocks jump forward) is read with the offset from BEFORE the
   * change; a time that happens twice (clocks go back) is the FIRST of the two.
   */
  function instantOfWall(wall) {
    const before = zoneOffset(wall - 86400000);
    const after = zoneOffset(wall + 86400000);
    const found = [];
    [before, after].forEach(function (off) {
      const t = wall - off;
      if (zoneOffset(t) === off && found.indexOf(t) < 0) found.push(t);
    });
    return found.length ? Math.min.apply(null, found) : wall - before;
  }

  class FakeDate extends RealDate {
    constructor() {
      const a = arguments;
      if (a.length === 0) {
        super(nowMs);
      } else if (a.length >= 2) {
        // new Date(y, m, d, h, mi, s, ms): wall-clock fields in the script zone.
        const n = Array.prototype.map.call(a, Number);
        const y = n[0] >= 0 && n[0] <= 99 ? 1900 + n[0] : n[0];
        const wall = RealDate.UTC(y, n[1], n.length > 2 ? n[2] : 1, n[3] || 0, n[4] || 0, n[5] || 0, n[6] || 0);
        super(isNaN(wall) ? NaN : instantOfWall(wall));
      } else if (
        typeof a[0] === 'string' &&
        /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(a[0])
      ) {
        // A date-time with no zone is wall-clock time in the script zone (a date alone is UTC).
        const m = a[0].match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
        const ms = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
        super(instantOfWall(RealDate.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0), ms)));
      } else {
        super(a[0]);
      }
    }
    static now() {
      return nowMs;
    }
    getFullYear() { return this._wall('y'); }
    getMonth() { return this._wall('mo'); }
    getDate() { return this._wall('d'); }
    getDay() { return this._wall('dow'); }
    getHours() { return this._wall('h'); }
    getMinutes() { return this._wall('mi'); }
    getSeconds() { return this._wall('s'); }
    getTimezoneOffset() {
      const t = this.getTime();
      return isNaN(t) ? NaN : -zoneOffset(t) / 60000;
    }
    setFullYear(y, m, d) { return this._setWall({ y: y, mo: m, d: d }); }
    setMonth(m, d) { return this._setWall({ mo: m, d: d }); }
    setDate(d) { return this._setWall({ d: d }); }
    setHours(h, mi, s, ms) { return this._setWall({ h: h, mi: mi, s: s, ms: ms }); }
    setMinutes(mi, s, ms) { return this._setWall({ mi: mi, s: s, ms: ms }); }
    setSeconds(s, ms) { return this._setWall({ s: s, ms: ms }); }
    toString() {
      const t = this.getTime();
      if (isNaN(t)) return 'Invalid Date';
      const w = wallParts(t);
      const off = zoneOffset(t) / 60000;
      const abs = Math.abs(off);
      const pad = function (n) {
        return String(n).padStart(2, '0');
      };
      const zone = zoneNameFormat
        .formatToParts(new RealDate(t))
        .filter(function (x) {
          return x.type === 'timeZoneName';
        })[0].value;
      return (
        WEEKDAYS[w.dow] + ' ' + MONTH_ABBR[w.mo] + ' ' + pad(w.d) + ' ' + w.y + ' ' +
        pad(w.h) + ':' + pad(w.mi) + ':' + pad(w.s) + ' GMT' + (off < 0 ? '-' : '+') +
        pad(Math.floor(abs / 60)) + pad(abs % 60) + ' (' + zone + ')'
      );
    }
    _wall(field) {
      const t = this.getTime();
      return isNaN(t) ? NaN : wallParts(t)[field];
    }
    _setWall(change) {
      const t = this.getTime();
      if (isNaN(t)) return NaN;
      const w = wallParts(t);
      Object.keys(change).forEach(function (k) {
        if (change[k] !== undefined) w[k] = Number(change[k]);
      });
      const wall = RealDate.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s, w.ms);
      return this.setTime(isNaN(wall) ? NaN : instantOfWall(wall));
    }
  }
  global.Date = FakeDate;

  const TZ = 'America/Chicago';
  const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];

  function dateParts(date, tz) {
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
      timeZoneName: 'short',
    })
      .formatToParts(date)
      .forEach(function (p) {
        parts[p.type] = p.value;
      });
    return parts;
  }

  // The subset of SimpleDateFormat patterns this project uses.
  function formatDate(date, tz, pattern) {
    if (!(date instanceof RealDate) || isNaN(date.getTime())) {
      throw new Error('Utilities.formatDate: not a valid Date');
    }
    const p = dateParts(date, tz);
    const pad = function (v) {
      return String(v).padStart(2, '0');
    };
    const map = {
      yyyy: p.year,
      MMMM: MONTHS[p.month - 1],
      MMM: MONTHS[p.month - 1].slice(0, 3),
      MM: pad(p.month),
      M: String(Number(p.month)),
      dd: pad(p.day),
      d: String(Number(p.day)),
      HH: pad(p.hour),
      mm: pad(p.minute),
      ss: pad(p.second),
      z: p.timeZoneName,
    };
    return pattern.replace(/yyyy|MMMM|MMM|MM|M|dd|d|HH|mm|ss|z/g, function (tok) {
      return map[tok];
    });
  }

  global.Utilities = {
    formatDate: formatDate,
    base64Encode: function (s) {
      return __host.btoa(s);
    },
    newBlob: function (data, contentType, name) {
      return makeBlob(data, contentType, name);
    },
  };

  // ----------------------------------------------------------------- sheet ---
  function isBlank(v) {
    return v === '' || v === null || v === undefined;
  }
  const OUTSIDE = 'The coordinates of the range are outside the dimensions of the sheet.';

  function FakeSheet(name, opts) {
    opts = opts || {};
    this.name = name;
    this.cells = []; // cells[row][col], 0-based; '' = empty; formulas kept as text
    this.maxRows = opts.maxRows || 1000;
    this.maxCols = opts.maxCols || 26;
    this.hiddenCols = {}; // 1-based column -> true
    this.frozenRows = 0;
    this.frozenCols = 0;
    this.filter = null; // {row, col, numRows, numCols}
    this.widths = {};
    this.links = {}; // 'row,col' -> url, for rich-text cells
    this.inserts = 0; // how many columns were inserted (the migration must do 1)
    this.deletes = 0; // how many rows were deleted (only a merge may do that)
    // Whether a frozen pane grows when a column is inserted inside it. The
    // tests run both ways so the code cannot depend on either.
    this.frozenGrowsOnInsert = !!opts.frozenGrowsOnInsert;
  }

  FakeSheet.prototype.load = function (rows) {
    this.cells = rows.map(function (r) {
      return r.map(function (v) {
        return isBlank(v) ? '' : v;
      });
    });
    return this;
  };
  FakeSheet.prototype._get = function (r, c) {
    const row = this.cells[r - 1];
    const v = row ? row[c - 1] : '';
    return isBlank(v) ? '' : v;
  };
  FakeSheet.prototype._set = function (r, c, v) {
    while (this.cells.length < r) this.cells.push([]);
    const row = this.cells[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = isBlank(v) ? '' : v;
  };
  FakeSheet.prototype.getName = function () {
    return this.name;
  };
  FakeSheet.prototype.getMaxRows = function () {
    return this.maxRows;
  };
  FakeSheet.prototype.getMaxColumns = function () {
    return this.maxCols;
  };
  FakeSheet.prototype.getLastRow = function () {
    for (let r = this.cells.length; r >= 1; r--) {
      if (this.cells[r - 1].some(function (v) { return !isBlank(v); })) return r;
    }
    return 0;
  };
  FakeSheet.prototype.getLastColumn = function () {
    let max = 0;
    this.cells.forEach(function (row) {
      for (let c = row.length; c >= 1; c--) {
        if (!isBlank(row[c - 1])) {
          if (c > max) max = c;
          break;
        }
      }
    });
    return max;
  };
  FakeSheet.prototype.getRange = function (row, col, numRows, numCols) {
    if (typeof row === 'string') throw new Error('fake getRange: A1 notation is not modelled (' + row + ')');
    numRows = numRows === undefined ? 1 : numRows;
    numCols = numCols === undefined ? 1 : numCols;
    if (row < 1 || col < 1 || numRows < 1 || numCols < 1) throw new Error(OUTSIDE);
    if (row + numRows - 1 > this.maxRows || col + numCols - 1 > this.maxCols) throw new Error(OUTSIDE);
    return new FakeRange(this, row, col, numRows, numCols);
  };
  FakeSheet.prototype.insertColumnBefore = function (pos) {
    this.cells.forEach(function (row) {
      if (row.length >= pos) row.splice(pos - 1, 0, '');
    });
    this.maxCols++;
    this.inserts++;

    const shiftKeys = function (obj) {
      const out = {};
      Object.keys(obj).forEach(function (k) {
        const c = Number(k);
        out[c >= pos ? c + 1 : c] = obj[k];
      });
      return out;
    };
    this.hiddenCols = shiftKeys(this.hiddenCols);
    this.widths = shiftKeys(this.widths);

    const links = {};
    Object.keys(this.links).forEach(function (k) {
      const rc = k.split(',').map(Number);
      links[rc[0] + ',' + (rc[1] >= pos ? rc[1] + 1 : rc[1])] = this.links[k];
    }, this);
    this.links = links;

    if (this.filter) {
      if (this.filter.col >= pos) this.filter.col++; // whole range moves right
      else if (pos <= this.filter.col + this.filter.numCols - 1) this.filter.numCols++;
    }
    if (this.frozenGrowsOnInsert && this.frozenCols >= pos) this.frozenCols++;
    return this;
  };
  FakeSheet.prototype.insertColumnAfter = function (pos) {
    // The cells move exactly as for an insert before the next column. (Real
    // Sheets also gives the new column the look of column `pos`; looks are not
    // modelled here.)
    return this.insertColumnBefore(pos + 1);
  };
  FakeSheet.prototype.deleteRow = function (pos) {
    if (pos < 1 || pos > this.maxRows) throw new Error(OUTSIDE);
    if (pos <= this.cells.length) this.cells.splice(pos - 1, 1);
    this.maxRows--;
    this.deletes++;

    const links = {};
    Object.keys(this.links).forEach(function (k) {
      const rc = k.split(',').map(Number);
      if (rc[0] === pos) return;
      links[(rc[0] > pos ? rc[0] - 1 : rc[0]) + ',' + rc[1]] = this.links[k];
    }, this);
    this.links = links;

    if (this.filter) {
      const f = this.filter;
      if (pos < f.row) f.row--;
      else if (pos <= f.row + f.numRows - 1) f.numRows--;
    }
    return this;
  };
  // STRICTNESS: asking for fewer than one row or column is an error here. The
  // project never does (every caller checks the count first), and the fake
  // refuses so that a future caller that forgets is found by a test, not by a
  // sheet. The position must lie inside the sheet, as it must in Sheets.
  FakeSheet.prototype.insertColumnsAfter = function (pos, howMany) {
    if (!(howMany >= 1)) throw new Error('fake insertColumnsAfter: the number of columns to insert must be at least 1 (got ' + howMany + ')');
    if (pos < 0 || pos > this.maxCols) throw new Error(OUTSIDE);
    if (pos !== this.maxCols) throw new Error('fake insertColumnsAfter: only appending at the end is modelled');
    this.maxCols += howMany;
    return this;
  };
  FakeSheet.prototype.insertRowsAfter = function (pos, howMany) {
    if (!(howMany >= 1)) throw new Error('fake insertRowsAfter: the number of rows to insert must be at least 1 (got ' + howMany + ')');
    if (pos < 0 || pos > this.maxRows) throw new Error(OUTSIDE);
    this.maxRows += howMany;
    return this;
  };
  FakeSheet.prototype.hideColumns = function (col, howMany) {
    for (let i = 0; i < (howMany || 1); i++) this.hiddenCols[col + i] = true;
  };
  FakeSheet.prototype.setFrozenRows = function (n) {
    this.frozenRows = n;
  };
  FakeSheet.prototype.getFrozenRows = function () {
    return this.frozenRows;
  };
  FakeSheet.prototype.setFrozenColumns = function (n) {
    this.frozenCols = n;
  };
  FakeSheet.prototype.getFrozenColumns = function () {
    return this.frozenCols;
  };
  FakeSheet.prototype.setColumnWidth = function (col, px) {
    this.widths[col] = px;
  };
  FakeSheet.prototype.getFilter = function () {
    const sheet = this;
    if (!sheet.filter) return null;
    return {
      getRange: function () {
        const f = sheet.filter;
        return new FakeRange(sheet, f.row, f.col, f.numRows, f.numCols);
      },
      remove: function () {
        sheet.filter = null;
      },
    };
  };

  FakeSheet.prototype.setName = function (name) {
    delete state.sheets[this.name];
    if (state.activeName === this.name) state.activeName = name;
    this.name = name;
    state.sheets[name] = this;
    return this;
  };
  FakeSheet.prototype.protect = function () {
    const p = {
      desc: '',
      warn: false,
      removed: false,
      setDescription: function (d) {
        this.desc = d;
        return this;
      },
      getDescription: function () {
        return this.desc;
      },
      setWarningOnly: function (b) {
        this.warn = !!b;
        return this;
      },
      isWarningOnly: function () {
        return this.warn;
      },
      remove: function () {
        this.removed = true;
      },
    };
    this.protections = this.protections || [];
    this.protections.push(p);
    return p;
  };
  FakeSheet.prototype.getProtections = function () {
    return (this.protections || []).filter(function (p) {
      return !p.removed;
    });
  };
  FakeSheet.prototype.appendRow = function (row) {
    const r = this.getLastRow() + 1;
    if (r > this.maxRows) throw new Error(OUTSIDE);
    row.forEach(
      function (v, i) {
        this._set(r, i + 1, v);
      }.bind(this)
    );
    return this;
  };
  FakeSheet.prototype.deleteRows = function (pos, howMany) {
    if (!(howMany >= 1)) throw new Error('fake deleteRows: the number of rows to delete must be at least 1 (got ' + howMany + ')');
    for (let i = 0; i < howMany; i++) this.deleteRow(pos);
    return this;
  };

  function FakeRange(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  FakeRange.prototype.getValues = function () {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const line = [];
      for (let c = 0; c < this.numCols; c++) line.push(this.sheet._get(this.row + r, this.col + c));
      out.push(line);
    }
    return out;
  };
  FakeRange.prototype.getValue = function () {
    return this.sheet._get(this.row, this.col);
  };
  FakeRange.prototype.setValues = function (values) {
    if (values.length !== this.numRows) {
      throw new Error('The number of rows in the data does not match the number of rows in the range.');
    }
    for (let r = 0; r < this.numRows; r++) {
      if (values[r].length !== this.numCols) {
        throw new Error('The number of columns in the data does not match the number of columns in the range.');
      }
      for (let c = 0; c < this.numCols; c++) {
        this.sheet._set(this.row + r, this.col + c, values[r][c]);
        delete this.sheet.links[(this.row + r) + ',' + (this.col + c)];
      }
    }
    return this;
  };
  FakeRange.prototype.setValue = function (v) {
    for (let r = 0; r < this.numRows; r++) {
      for (let c = 0; c < this.numCols; c++) {
        this.sheet._set(this.row + r, this.col + c, v);
        delete this.sheet.links[(this.row + r) + ',' + (this.col + c)];
      }
    }
    return this;
  };
  FakeRange.prototype.setFormula = function (f) {
    return this.setValue(f);
  };
  FakeRange.prototype.setNumberFormat = function (fmt) {
    this.sheet.formats = this.sheet.formats || {};
    this.sheet.formats[this.col] = fmt;
    return this;
  };
  FakeRange.prototype.setFontWeight = function () {
    return this;
  };
  FakeRange.prototype.clearContent = function () {
    return this.setValue('');
  };
  FakeRange.prototype.setRichTextValue = function (rich) {
    this.sheet._set(this.row, this.col, rich.text);
    this.sheet.links[this.row + ',' + this.col] = rich.link;
    return this;
  };
  FakeRange.prototype.createFilter = function () {
    if (this.sheet.filter) throw new Error('This sheet already has a filter.');
    this.sheet.filter = { row: this.row, col: this.col, numRows: this.numRows, numCols: this.numCols };
    return this.sheet.getFilter();
  };
  FakeRange.prototype.getRow = function () {
    return this.row;
  };
  FakeRange.prototype.getColumn = function () {
    return this.col;
  };
  FakeRange.prototype.getLastRow = function () {
    return this.row + this.numRows - 1;
  };
  FakeRange.prototype.getLastColumn = function () {
    return this.col + this.numCols - 1;
  };
  // Recorded, not enforced: a test can read which rule was put on which cells.
  FakeRange.prototype.setDataValidation = function (rule) {
    this.sheet.validations = this.sheet.validations || [];
    this.sheet.validations.push({ row: this.row, col: this.col, numRows: this.numRows, numCols: this.numCols, rule: rule });
    return this;
  };
  [
    'clearDataValidations', 'clearFormat',
  ].forEach(function (m) {
    FakeRange.prototype[m] = function () {
      return this;
    };
  });

  // ------------------------------------------------------------ spreadsheet ---
  const state = {
    sheets: {},
    alerts: [],
    toasts: [],
    menus: [],
    mails: [],
    logs: [],
    props: {},
    alertAnswer: null, // function({title, message, buttons}) -> button, set by a test
    otherBooks: {}, // id -> a spreadsheet other than the Finance one (the archives)
    triggers: [], // installable triggers: {id, handler, kind, day, hour}
    sessionEmail: null, // null = Session.getActiveUser() throws, as it does without the userinfo.email scope
    prompts: [], // every ui.prompt() shown: {title, message, buttons}
    promptAnswer: null, // function({title, message, buttons}) -> {button, text}, set by a test
    fetchLog: [],
    fetchHandler: function () {
      return { code: 500, body: 'no fetch handler set' };
    },
  };

  const book = {
    getSheetByName: function (name) {
      return state.sheets[name] || null;
    },
    insertSheet: function (name) {
      if (state.sheets[name]) {
        throw new Error('A sheet with the name "' + name + '" already exists. Please enter another name.');
      }
      state.sheets[name] = new FakeSheet(name);
      // Google: "The new sheet becomes the active sheet."
      state.activeName = name;
      return state.sheets[name];
    },
    getActiveSheet: function () {
      return state.sheets[state.activeName] || book.getSheets()[0] || null;
    },
    setActiveSheet: function (sheet) {
      state.activeName = sheet.getName();
      return sheet;
    },
    getSheets: function () {
      return Object.keys(state.sheets).map(function (k) {
        return state.sheets[k];
      });
    },
    deleteSheet: function (sheet) {
      delete state.sheets[sheet.getName()];
    },
    getSpreadsheetTimeZone: function () {
      return TZ;
    },
    getSpreadsheetLocale: function () {
      return 'en_US';
    },
    getName: function () {
      return 'Finance 7.0';
    },
    getUrl: function () {
      return 'https://docs.google.com/spreadsheets/d/TEST/edit';
    },
    toast: function (message, title) {
      state.toasts.push({ title: title, message: message });
    },
  };

  /**
   * A second spreadsheet, as SpreadsheetApp.create() hands it out: its own tabs,
   * a default empty "Sheet1", an id. The archive code uses nothing else.
   */
  function makeOtherBook(id, name) {
    const sheets = {};
    const other = {
      getId: function () {
        return id;
      },
      getName: function () {
        return name;
      },
      getSheetByName: function (n) {
        return sheets[n] || null;
      },
      insertSheet: function (n) {
        if (sheets[n]) throw new Error('A sheet with the name "' + n + '" already exists. Please enter another name.');
        sheets[n] = new FakeSheet(n);
        return sheets[n];
      },
      getSheets: function () {
        return Object.keys(sheets).map(function (k) {
          return sheets[k];
        });
      },
      deleteSheet: function (sheet) {
        delete sheets[sheet.getName()];
      },
      getSpreadsheetTimeZone: function () {
        return TZ;
      },
      /** For tests: the tab by name, or undefined. */
      _sheets: sheets,
    };
    sheets.Sheet1 = new FakeSheet('Sheet1');
    return other;
  }

  function FakeMenu(name) {
    this.name = name;
    this.items = [];
  }
  FakeMenu.prototype.addItem = function (label, fn) {
    this.items.push({ type: 'item', label: label, fn: fn });
    return this;
  };
  FakeMenu.prototype.addSeparator = function () {
    this.items.push({ type: 'separator' });
    return this;
  };
  FakeMenu.prototype.addSubMenu = function (menu) {
    this.items.push({ type: 'submenu', name: menu.name, items: menu.items });
    return this;
  };
  FakeMenu.prototype.addToUi = function () {
    state.menus.push({ name: this.name, items: this.items });
  };

  const ui = {
    ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' },
    Button: { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO' },
    // Unless a test says otherwise, a Yes/No question is answered No - the
    // answer that changes nothing, which is also what closing the dialog gives.
    alert: function (title, message, buttons) {
      const shown = { title: title, message: message, buttons: buttons || 'OK' };
      state.alerts.push(shown);
      if (state.alertAnswer) return state.alertAnswer(shown);
      return shown.buttons === 'YES_NO' ? 'NO' : 'OK';
    },
    // A box with a text field. Unless a test answers it, it is closed (CANCEL),
    // which is the answer that changes nothing.
    prompt: function (title, message, buttons) {
      const shown = { title: title, message: message, buttons: buttons || 'OK' };
      state.prompts.push(shown);
      const answer = state.promptAnswer ? state.promptAnswer(shown) : { button: 'CANCEL', text: '' };
      return {
        getSelectedButton: function () {
          return answer.button;
        },
        getResponseText: function () {
          return answer.text;
        },
      };
    },
    createMenu: function (name) {
      return new FakeMenu(name);
    },
  };

  global.SpreadsheetApp = {
    ProtectionType: { SHEET: 'SHEET', RANGE: 'RANGE' },
    getActiveSpreadsheet: function () {
      return book;
    },
    getUi: function () {
      return ui;
    },
    create: function (name) {
      const id = 'TEST-OTHER-' + (Object.keys(state.otherBooks).length + 1);
      state.otherBooks[id] = makeOtherBook(id, name);
      return state.otherBooks[id];
    },
    openById: function (id) {
      if (!Object.prototype.hasOwnProperty.call(state.otherBooks, id)) {
        throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
      }
      return state.otherBooks[id];
    },
    flush: function () {},
    newDataValidation: function () {
      const rule = { type: 'checkbox' };
      const builder = {
        requireCheckbox: function () {
          rule.type = 'checkbox';
          return builder;
        },
        requireValueInList: function (list, dropdown) {
          rule.type = 'list';
          rule.list = Array.from(list);
          rule.dropdown = dropdown !== false;
          return builder;
        },
        setAllowInvalid: function (allow) {
          rule.allowInvalid = !!allow;
          return builder;
        },
        build: function () {
          return Object.assign({}, rule);
        },
      };
      return builder;
    },
    newRichTextValue: function () {
      const rich = { text: '', link: null };
      const builder = {
        setText: function (t) {
          rich.text = t;
          return builder;
        },
        setLinkUrl: function (u) {
          rich.link = u;
          return builder;
        },
        build: function () {
          return rich;
        },
      };
      return builder;
    },
  };

  global.PropertiesService = {
    getScriptProperties: function () {
      return {
        getProperty: function (k) {
          return Object.prototype.hasOwnProperty.call(state.props, k) ? state.props[k] : null;
        },
        setProperty: function (k, v) {
          state.props[k] = String(v);
        },
        deleteProperty: function (k) {
          delete state.props[k];
        },
      };
    },
  };

  /**
   * Installable triggers, as far as this project uses them: a time-driven
   * trigger on a day of the month at an hour. Any other builder call throws,
   * so code that starts using one the stand-in does not know fails loudly.
   */
  global.ScriptApp = {
    newTrigger: function (handler) {
      const spec = { handler: String(handler), kind: null, day: null, hour: null };
      const clock = {
        onMonthDay: function (day) {
          if (!(day >= 1 && day <= 31)) throw new Error('Invalid value for onMonthDay: ' + day);
          spec.day = day;
          return clock;
        },
        atHour: function (hour) {
          if (!(hour >= 0 && hour <= 23)) throw new Error('Invalid value for atHour: ' + hour);
          spec.hour = hour;
          return clock;
        },
        create: function () {
          if (spec.day === null) throw new Error('The trigger has no day (onMonthDay) set');
          const trigger = {
            id: 'TRIGGER-' + (state.triggers.length + 1) + '-' + Math.random().toString(36).slice(2, 8),
            handler: spec.handler,
            kind: 'monthly',
            day: spec.day,
            hour: spec.hour,
          };
          state.triggers.push(trigger);
          return makeTrigger(trigger);
        },
      };
      return {
        timeBased: function () {
          spec.kind = 'time';
          return clock;
        },
      };
    },
    getProjectTriggers: function () {
      return state.triggers.map(makeTrigger);
    },
    deleteTrigger: function (trigger) {
      const id = trigger.getUniqueId();
      const at = state.triggers.findIndex(function (x) {
        return x.id === id;
      });
      if (at < 0) throw new Error('Trigger not found: ' + id);
      state.triggers.splice(at, 1);
    },
  };
  function makeTrigger(rec) {
    return {
      getHandlerFunction: function () {
        return rec.handler;
      },
      getUniqueId: function () {
        return rec.id;
      },
      getEventType: function () {
        return 'CLOCK';
      },
    };
  }

  /**
   * The signed-in user. This project does not ask for the userinfo.email scope,
   * so by default - like the real thing without it - these THROW. A test sets an
   * address with __fake.setSessionEmail().
   */
  function sessionUser() {
    if (state.sessionEmail === null) {
      throw new Error('You do not have permission to call Session.getActiveUser. Required permissions: https://www.googleapis.com/auth/userinfo.email');
    }
    return {
      getEmail: function () {
        return state.sessionEmail;
      },
    };
  }
  global.Session = {
    getActiveUser: sessionUser,
    getEffectiveUser: sessionUser,
  };

  // ------------------------------------------------------------------ Drive ---
  // Folders and files as far as the report files use them (Reports.js): open a
  // folder by id, find or make a sub-folder, list files, make a file from a
  // blob, move a file. Strict on purpose: a wrong argument throws, as Google's
  // does. The configured Finance folder exists unless a test removes it.
  state.drive = { folders: {}, seq: 0, calls: [], failures: [], noFinanceFolder: false };

  /** A Blob as Utilities.newBlob() and Blob.getAs() hand it out. Text is kept as text, so a test can read what a PDF was made from. */
  function makeBlob(data, contentType, name) {
    if (typeof data !== 'string' && !Array.isArray(data)) {
      throw new Error('The parameters (' + typeof data + ') do not match the method signature for Utilities.newBlob.');
    }
    const blob = { __blob: true, _data: data, _type: contentType || '', _name: name || '' };
    blob.getName = function () { return blob._name; };
    blob.setName = function (n) { blob._name = String(n); return blob; };
    blob.getContentType = function () { return blob._type; };
    blob.getDataAsString = function () { return typeof blob._data === 'string' ? blob._data : ''; };
    blob.copyBlob = function () { return makeBlob(blob._data, blob._type, blob._name); };
    blob.getAs = function (type) {
      driveCall('getAs');
      if (type === 'application/pdf' && blob._type === 'text/html') {
        return makeBlob('%PDF-1.4 (made by the stand-in)\n' + blob._data, 'application/pdf', blob._name.replace(/\.html$/, '') + '.pdf');
      }
      throw new Error('Converting ' + blob._type + ' to ' + type + ' is not supported.');
    };
    return blob;
  }

  /** Counts the call, and throws when a test has asked this method to fail. */
  function driveCall(method) {
    state.drive.calls.push(method);
    for (let i = 0; i < state.drive.failures.length; i++) {
      const f = state.drive.failures[i];
      if (f.method === method && f.left !== 0) {
        if (f.skip > 0) {
          f.skip--;
          continue;
        }
        if (f.left > 0) f.left--;
        throw new Error(f.message);
      }
    }
  }

  function driveIterator(items) {
    let at = 0;
    return {
      hasNext: function () { return at < items.length; },
      next: function () {
        if (at >= items.length) throw new Error('Cannot retrieve the next object: iterator has reached the end.');
        return items[at++];
      },
    };
  }

  function makeFile(blob, folder) {
    state.drive.seq++;
    const id = 'TEST-FILE-' + state.drive.seq;
    const created = new FakeDate();
    const file = { __file: true, _id: id, _name: blob.getName(), _blob: blob, _folder: folder, _created: created };
    file.getId = function () { return id; };
    file.getName = function () { return file._name; };
    file.getUrl = function () { return 'https://drive.google.com/file/d/' + id + '/view'; };
    file.getMimeType = function () { return blob.getContentType(); };
    file.getDateCreated = function () { return created; };
    file.getBlob = function () { return blob; };
    file.getSize = function () { return String(blob.getDataAsString()).length; };
    file.isTrashed = function () { return false; };
    file.moveTo = function (dest) {
      driveCall('moveTo');
      if (!dest || !dest.__folder) throw new Error('The parameters do not match the method signature for DriveApp.File.moveTo.');
      file._folder._files.splice(file._folder._files.indexOf(file), 1);
      dest._files.push(file);
      file._folder = dest;
      return file;
    };
    return file;
  }

  function makeFolder(id, name) {
    const folder = { __folder: true, _id: id, _name: name, _folders: [], _files: [] };
    folder.getId = function () { return id; };
    folder.getName = function () { return folder._name; };
    folder.getUrl = function () { return 'https://drive.google.com/drive/folders/' + id; };
    folder.isTrashed = function () { return false; };
    folder.getFoldersByName = function (n) {
      driveCall('getFoldersByName');
      return driveIterator(folder._folders.filter(function (f) { return f._name === n; }));
    };
    folder.getFolders = function () {
      driveCall('getFolders');
      return driveIterator(folder._folders.slice());
    };
    folder.getFiles = function () {
      driveCall('getFiles');
      return driveIterator(folder._files.slice());
    };
    folder.createFolder = function (n) {
      driveCall('createFolder');
      if (typeof n !== 'string' || !n) throw new Error('The parameters do not match the method signature for DriveApp.Folder.createFolder.');
      state.drive.seq++;
      const child = makeFolder('TEST-FOLDER-' + state.drive.seq, n);
      folder._folders.push(child);
      state.drive.folders[child._id] = child;
      return child;
    };
    folder.createFile = function (blob) {
      driveCall('createFile');
      if (!blob || !blob.__blob) throw new Error('The parameters do not match the method signature for DriveApp.Folder.createFile.');
      const file = makeFile(blob, folder);
      folder._files.push(file);
      return file;
    };
    return folder;
  }

  /** The folder behind an id, made on first use for the configured Finance folder. Not counted, never failing: for the tests' own looking. */
  function openFolder(id) {
    if (!id && typeof CONFIG !== 'undefined' && CONFIG.REPORTS) id = CONFIG.REPORTS.FOLDER_ID;
    if (state.drive.folders[id]) return state.drive.folders[id];
    if (!state.drive.noFinanceFolder && typeof CONFIG !== 'undefined' && CONFIG.REPORTS && id === CONFIG.REPORTS.FOLDER_ID) {
      state.drive.folders[id] = makeFolder(id, 'Finance');
      return state.drive.folders[id];
    }
    return null;
  }

  global.DriveApp = {
    getFileById: function () {
      return {
        getParents: function () {
          return { hasNext: function () { return false; } };
        },
        moveTo: function () {},
      };
    },
    getFolderById: function (id) {
      driveCall('getFolderById');
      const folder = openFolder(id);
      if (folder) return folder;
      throw new Error('No item with the given ID could be found. Possibly, you do not have permission to access it.');
    },
  };

  global.UrlFetchApp = {
    fetch: function (url, options) {
      state.fetchLog.push({ url: url, options: options });
      const res = state.fetchHandler(url, options);
      return {
        getResponseCode: function () {
          return res.code;
        },
        getContentText: function () {
          return typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
        },
      };
    },
  };

  global.MailApp = {
    sendEmail: function (to, subject, body, options) {
      state.mails.push({
        to: to, subject: subject, body: body, htmlBody: (options || {}).htmlBody,
        attachments: (options || {}).attachments || [],
        options: options || {},
      });
    },
  };

  global.console = {
    log: function () {
      state.logs.push(Array.prototype.slice.call(arguments).join(' '));
    },
  };

  // ---------------------------------------------------------------- control ---
  global.__fake = {
    state: state,
    drive: {
      /** The Finance folder (the configured one, made on first use), or any folder made so far by its id; null when there is none. Looking here is not a Drive call. */
      folder: function (id) {
        return openFolder(id || CONFIG.REPORTS.FOLDER_ID);
      },
      /** Makes calls of a Drive method fail with this message: `times` of them (every one when left out), after letting the first `after` calls through. */
      fail: function (method, message, times, after) {
        state.drive.failures.push({ method: method, message: message || 'Drive failed', left: times === undefined ? -1 : times, skip: after || 0 });
      },
      /** The Finance folder is gone (deleted, or not shared with the script's owner). */
      removeFinanceFolder: function () {
        state.drive.noFinanceFolder = true;
        delete state.drive.folders[CONFIG.REPORTS.FOLDER_ID];
      },
      /** Every folder and file under the Finance folder, as sorted paths ("Finance/Reports/<file>"). Folders end in a slash. */
      tree: function () {
        const out = [];
        const root = openFolder();
        if (!root) return out;
        const walk = function (folder, path) {
          const here = path + folder._name + '/';
          out.push(here);
          folder._files.forEach(function (f) { out.push(here + f._name); });
          folder._folders.forEach(function (c) { walk(c, here); });
        };
        walk(root, '');
        return out.sort();
      },
      /** Every file under the Finance folder: {path, name, type, text}. `text` is what a stand-in PDF was made from (the HTML page). */
      files: function () {
        const out = [];
        const root = openFolder();
        if (!root) return out;
        const walk = function (folder, path) {
          const here = path + folder._name + '/';
          folder._files.forEach(function (f) {
            out.push({ path: here + f._name, name: f._name, type: f.getMimeType(), text: f.getBlob().getDataAsString() });
          });
          folder._folders.forEach(function (c) { walk(c, here); });
        };
        walk(root, '');
        return out.sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
      },
      /** Puts a file into a folder by hand (a stranger's file, or an older report): {path: ['Reports', 'Archive'], name, text}. */
      put: function (path, name, text, type) {
        let folder = openFolder();
        path.forEach(function (n) {
          const found = folder._folders.filter(function (f) { return f._name === n; })[0];
          folder = found || folder.createFolder(n);
        });
        return folder.createFile(makeBlob(text === undefined ? 'x' : text, type || 'application/pdf', name));
      },
    },
    tz: TZ,
    /** A Date made inside the sandbox, so `instanceof Date` holds in project code. */
    D: function (iso) {
      return new FakeDate(iso);
    },
    setNow: function (iso) {
      nowMs = new RealDate(iso).getTime();
    },
    addSheet: function (name, rows, opts) {
      state.sheets[name] = new FakeSheet(name, opts).load(rows || []);
      return state.sheets[name];
    },
    sheet: function (name) {
      return state.sheets[name];
    },
    setFetch: function (fn) {
      state.fetchHandler = fn;
    },
    /**
     * Every text box from now on is answered with this text and OK; `null`
     * closes it (CANCEL). A function gets the box and returns the text.
     */
    answerPrompts: function (text) {
      state.promptAnswer = function (shown) {
        const value = typeof text === 'function' ? text(shown) : text;
        return value === null ? { button: 'CANCEL', text: '' } : { button: 'OK', text: String(value) };
      };
    },
    /** The address Session.getActiveUser().getEmail() gives; null (the start) = it throws. */
    setSessionEmail: function (email) {
      state.sessionEmail = email;
    },
    /** Puts a monthly trigger there as if it had been installed earlier (e.g. an old handler name). */
    addTrigger: function (handler, day, hour) {
      state.triggers.push({ id: 'TRIGGER-SEED-' + (state.triggers.length + 1), handler: handler, kind: 'monthly', day: day, hour: hour });
    },
    /** The archive spreadsheets created so far: [{id, name, tabs: {name: sheet}}]. */
    otherBooks: function () {
      return Object.keys(state.otherBooks).map(function (id) {
        return { id: id, name: state.otherBooks[id].getName(), tabs: state.otherBooks[id]._sheets };
      });
    },
    /** Every Yes/No question from now on gets this answer ('YES' or 'NO'). */
    answerQuestions: function (button) {
      state.alertAnswer = function (shown) {
        return shown.buttons === 'YES_NO' ? button : 'OK';
      };
    },
    /** UNIX seconds, the way SimpleFIN sends dates. */
    epoch: function (iso) {
      return Math.floor(new RealDate(iso).getTime() / 1000);
    },
    /**
     * What a "Bridge status" cell SHOWS: plain text as-is, the date formula
     * evaluated against the fake clock the way Sheets would evaluate TODAY().
     * Any other formula shape is an error, which pins the formula down.
     */
    shownStatus: function (cell) {
      if (typeof cell !== 'string' || cell.charAt(0) !== '=') return cell;
      const m = cell.match(/^=IF\(TODAY\(\)-DATE\((\d+),(\d+),(\d+)\)>(\d+),"([^"]*)","([^"]*)"\)$/);
      if (!m) throw new Error('unexpected status formula: ' + cell);
      const p = dateParts(new RealDate(nowMs), TZ);
      const today = RealDate.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86400000;
      const dataDay = RealDate.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000;
      return today - dataDay > Number(m[4]) ? m[5] : m[6];
    },
  };
})(this);
