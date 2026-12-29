/**
 * =============================================================================
 * Reports.js  -  The update report as two PDF files in Google Drive
 * =============================================================================
 *
 * WHAT YOU GET
 *   "Update everything (report)" and every monthly job make TWO files:
 *       2026-12-03 09.10 Update - short.pdf     what the pop-up says
 *       2026-12-03 09.10 Update - full.pdf      the same, plus counts and bridges
 *   (the monthly job's say "Monthly" instead of "Update", and are also attached
 *   to its email). They are saved in
 *       <your Finance folder> / Reports
 *   and the pair from the run before moves to
 *       Reports / Archive / YYYY-MM          (the month in the file's own name)
 *   NOTHING IS EVER REPLACED OR DELETED: a file only moves. Anything in Reports
 *   whose name is not one of ours is left exactly where it is.
 *   "Update everything (no report)" makes no file and never touches Drive.
 *
 * ONE SET OF FACTS
 *   The files are made from the very texts the pop-up and the log use
 *   (formatUpdateShort_ and formatUpdateDetails_ in UpdateReport.js), so they
 *   can never disagree with the dialog. This file only lays those texts out:
 *   every line of the text is on the page, nothing is added to it or dropped.
 *   All text is escaped, so a bank's account name cannot change the layout.
 *
 * GOOGLE MAKES THE PDF
 *   The script builds a plain HTML page (inline styles only: no style sheet,
 *   script, picture or web font) and
 *       Utilities.newBlob(html, 'text/html').getAs('application/pdf')
 *   converts it. How that PDF LOOKS is Google's doing and cannot be tested
 *   here: see TESTING.md, "What cannot be tested automatically". Indentation is
 *   written as plain spaces and the gap between blocks as an empty line (not
 *   CSS margins) so that both survive a converter that reads HTML like a
 *   word processor.
 *
 * A REPORT NEVER FAILS AN UPDATE
 *   Everything here runs AFTER the sheet has been updated. If anything goes
 *   wrong (Drive full, folder gone, conversion refused) the update still counts
 *   as done, and the pop-up (or the monthly email and the Update log) says that
 *   the report was not saved, and why.
 *
 * THE MONTHLY JOB
 *   monthlyReportExtras_() also runs the account checks for the monthly job
 *   (new, renamed and missing accounts; AccountChecks.js), which it never ran
 *   before, and hands the monthly email its blocks, its attachments and its
 *   warnings. It reads the record that manual updates leave behind and never
 *   moves it, so a missing row is still reported at the next manual update.
 * =============================================================================
 */

/**
 * The names this code gives its files, and so the only files it ever moves,
 * e.g. "2026-12-03 09.10 Update - short.pdf". Groups: the year, the month.
 */
const REPORT_FILE_NAME_RE_ = /^(\d{4})-(\d{2})-\d{2} \d{2}\.\d{2} (?:Update|Monthly) - (?:short|full)\.pdf$/;

/** The colour of ordinary text on a report page; a heading that needs nothing gets it too. */
const REPORT_TEXT_COLOR_ = '#202124';

/**
 * What separates two blocks on a PDF page: a real, small, empty line. Some
 * converters read HTML like a word processor and drop CSS margins, which would
 * run the blocks together; an empty line survives every converter.
 */
const REPORT_GAP_HTML_ = '<p style="margin:0;font-size:7pt">&nbsp;</p>';

/**
 * @param {*} e Whatever was thrown.
 * @return {string} Its message.
 */
function errorText_(e) {
  return String(e && e.message ? e.message : e);
}

/**
 * Runs one step; when it throws, the message says WHICH step.
 * @param {string} what What went wrong, as a sentence start.
 * @param {function(): *} fn
 * @return {*} What fn returns.
 * @throws {Error} "<what>: <the original message>".
 */
function reportStep_(what, fn) {
  try {
    return fn();
  } catch (e) {
    throw new Error(what + ': ' + errorText_(e));
  }
}

// ------------------------------------------------------------ the page ---

/**
 * A text without control characters (a bank's name could hold one): they
 * become spaces. Line breaks and tabs stay.
 * @param {*} value
 * @return {string}
 */
function reportPlainText_(value) {
  const s = String(value === null || value === undefined ? '' : value);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out += (code < 32 && code !== 10 && code !== 9) || code === 127 ? ' ' : s.charAt(i);
  }
  return out;
}

/**
 * Cuts a report text into blocks (separated by blank lines) of lines. Pure.
 * Each line keeps how far it was indented (two spaces = one step). A block
 * whose first line reads as a heading - it ends in a colon, or is all capitals,
 * and more lines follow - hands that line over as `heading`.
 *
 * Every non-empty line of the text ends up in exactly one place, in order.
 *
 * @param {string} text
 * @return {!Array<{heading: string, lines: !Array<{indent: number, text: string}>}>}
 */
function splitReportText_(text) {
  const groups = [];
  let current = [];
  const flush = function () {
    if (current.length) groups.push(current);
    current = [];
  };
  reportPlainText_(text).split('\n').forEach(function (raw) {
    if (!raw.trim()) {
      flush();
      return;
    }
    const spaces = raw.length - raw.replace(/^ +/, '').length;
    current.push({ indent: Math.floor(spaces / 2), text: raw.trim() });
  });
  flush();

  return groups.map(function (lines) {
    const first = lines[0];
    const isHeading =
      lines.length > 1 && first.indent === 0 && (/:$/.test(first.text) || /^[A-Z][A-Z0-9 ,()'\/-]*$/.test(first.text));
    return isHeading ? { heading: first.text, lines: lines.slice(1) } : { heading: '', lines: lines };
  });
}

/**
 * Red for what needs you, amber for what needs a look, dark otherwise.
 * Looks only; nothing depends on it.
 * @param {string} heading
 * @return {string} A CSS colour.
 */
function reportHeadingColor_(heading) {
  if (/^(NEW ACCOUNT|NOT UPDATED|BRIDGE NOT REACHED|MERGE DID NOT FINISH|MISSING|ERRORS|WARNING)/.test(heading)) {
    return '#b3261e';
  }
  if (/^(RETIRED IDS|SAME ACCOUNT|RENAMED)/.test(heading)) return '#b06000';
  return REPORT_TEXT_COLOR_;
}

/**
 * One line of a report as HTML: escaped, runs of spaces kept (as non-breaking
 * spaces, which every converter keeps), a line that ends in a colon in bold.
 * @param {string} text A trimmed line.
 * @return {string}
 */
function reportLineHtml_(text) {
  const shown = escapeHtml_(text).replace(/ {2,}/g, function (run) {
    return run.replace(/ /g, '&nbsp;');
  });
  return /:$/.test(text) ? '<b>' + shown + '</b>' : shown;
}

/**
 * A report text as HTML: a heading, then its lines, per block. Used by the PDF
 * files and by the monthly email.
 *
 * A block that is a single line which starts like a heading that needs a look
 * (e.g. "SAME ACCOUNT, NEW ID (1) - not merged: ...") is shown in that
 * heading's colour, in bold, so it does not vanish among the plain lines.
 *
 * @param {string} text
 * @param {(function(string, string): string)=} headingHtml Makes the HTML of a
 *     heading from its text and its colour; the monthly email hands in its own
 *     so these blocks look like the rest of the email.
 * @param {string=} gapHtml What goes between two blocks (the PDF pages hand in
 *     an empty line, see REPORT_GAP_HTML_). Without it the blocks are
 *     separated by a CSS margin, which is what an email client reads.
 * @return {string}
 */
function reportBlocksHtml_(text, headingHtml, gapHtml) {
  const heading =
    headingHtml ||
    function (h, color) {
      return '<p style="margin:0 0 5px 0;font-weight:bold;color:' + color + '">' + escapeHtml_(h) + '</p>';
    };
  return splitReportText_(text)
    .map(function (block) {
      const out = [gapHtml ? '<div>' : '<div style="margin:0 0 14px 0">'];
      if (block.heading) out.push(heading(block.heading, reportHeadingColor_(block.heading)));
      const alone = block.lines.length === 1 && !block.heading && block.lines[0].indent === 0;
      const aloneColor = alone ? reportHeadingColor_(block.lines[0].text) : REPORT_TEXT_COLOR_;
      const style =
        aloneColor === REPORT_TEXT_COLOR_ ? 'margin:0 0 3px 0' : 'margin:0 0 3px 0;font-weight:bold;color:' + aloneColor;
      block.lines.forEach(function (line) {
        out.push(
          '<p style="' + style + '">' + new Array(line.indent * 4 + 1).join('&nbsp;') +
            reportLineHtml_(line.text) + '</p>'
        );
      });
      out.push('</div>');
      return out.join('\n');
    })
    .join(gapHtml ? '\n' + gapHtml + '\n' : '\n');
}

/**
 * One complete HTML page (what Google turns into the PDF). Inline styles
 * only, and nothing it has to fetch.
 * @param {{title: string, subtitle: string, text: string, footer: string}} spec
 * @return {string}
 */
function buildReportHtml_(spec) {
  return [
    '<!DOCTYPE html>',
    '<html><head><meta charset="utf-8"><title>' + escapeHtml_(spec.title) + '</title></head>',
    '<body style="font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#202124">',
    '<p style="margin:0;font-size:18pt;font-weight:bold">' + escapeHtml_(spec.title) + '</p>',
    '<p style="margin:0 0 6px 0;font-size:10pt;color:#5f6368">' + escapeHtml_(spec.subtitle) + '</p>',
    '<hr>',
    '<div style="margin:14px 0 0 0">',
    reportBlocksHtml_(spec.text, null, REPORT_GAP_HTML_),
    '</div>',
    '<p style="margin:24px 0 0 0;font-size:8pt;color:#80868b">' + escapeHtml_(spec.footer) + '</p>',
    '</body></html>',
  ].join('\n');
}

// ------------------------------------------------------- the two PDF files ---

/**
 * Makes the short and the full report as PDF blobs. Nothing is saved yet.
 *
 * @param {{kind: string, runLabel: string, now: !Date, tz: string, sheetName: string,
 *          shortText: string, fullText: string}} spec `kind` is "Update" or
 *     "Monthly" (it is part of the file name); `runLabel` is what the page's
 *     title calls the run.
 * @return {{stem: string, files: !Array<{part: string, name: string, blob: !Object}>}}
 * @throws {Error} If Google cannot make a PDF.
 */
function makeReportPdfs_(spec) {
  const stem = Utilities.formatDate(spec.now, spec.tz, 'yyyy-MM-dd HH.mm') + ' ' + spec.kind;
  const when = Utilities.formatDate(spec.now, spec.tz, 'yyyy-MM-dd HH:mm z');
  const parts = [
    {
      part: 'short',
      text: spec.shortText,
      footer: 'Short report: only what needs you. The full report has the rest.',
    },
    {
      part: 'full',
      text: spec.fullText,
      footer: 'Full report: the short report, plus the details.',
    },
  ];
  const files = parts.map(function (p) {
    const name = stem + ' - ' + p.part + '.pdf';
    const html = buildReportHtml_({
      title: spec.runLabel + ' - ' + p.part + ' report',
      subtitle: when + '  |  ' + spec.sheetName,
      text: p.text,
      footer: p.footer,
    });
    const blob = reportStep_('Google could not make the PDF', function () {
      return Utilities.newBlob(html, 'text/html', stem + ' - ' + p.part + '.html')
        .getAs('application/pdf')
        .setName(name);
    });
    return { part: p.part, name: name, blob: blob };
  });
  return { stem: stem, files: files };
}

/**
 * The sub-folder of that name, made when it is not there.
 * @param {!Object} parent A Drive folder.
 * @param {string} name
 * @return {!Object} A Drive folder.
 */
function reportSubfolder_(parent, name) {
  const found = parent.getFoldersByName(name);
  return found.hasNext() ? found.next() : parent.createFolder(name);
}

/**
 * The files in a folder that are ours (named like a report), with the month
 * (YYYY-MM) their own name carries.
 * @param {!Object} folder A Drive folder.
 * @return {!Array<{file: !Object, name: string, month: string}>}
 */
function listReportFiles_(folder) {
  const out = [];
  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    const m = REPORT_FILE_NAME_RE_.exec(file.getName());
    if (m) out.push({ file: file, name: file.getName(), month: m[1] + '-' + m[2] });
  }
  return out;
}

/**
 * Saves a made pair in Drive: into Reports (made when missing), and moves the
 * pair that was there before into Reports/Archive/YYYY-MM. The new files are
 * made FIRST, so the newest report is always there, whatever happens to the
 * tidying after it. Nothing is deleted or replaced.
 *
 * @param {{files: !Array<{name: string, blob: !Object}>}} made From makeReportPdfs_().
 * @return {{folder: string, names: !Array<string>, moved: number, problems: !Array<string>}}
 *     `folder` is "Finance / Reports" (the folders' own names); `problems`
 *     lists older reports that could not be moved (the new pair IS saved).
 * @throws {Error} If the Finance folder cannot be opened or the new files cannot be saved.
 */
function saveReportPdfs_(made) {
  const parent = reportStep_('The Finance folder could not be opened in Drive', function () {
    return DriveApp.getFolderById(CONFIG.REPORTS.FOLDER_ID);
  });
  const reports = reportStep_('The Reports folder could not be found or made', function () {
    return reportSubfolder_(parent, CONFIG.REPORTS.FOLDER_NAME);
  });
  // Seen BEFORE the new files exist, so a new file is never taken for an old one.
  const older = reportStep_('The Reports folder could not be read', function () {
    return listReportFiles_(reports);
  });

  const names = [];
  made.files.forEach(function (f) {
    try {
      reports.createFile(f.blob);
      names.push(f.name);
    } catch (e) {
      throw new Error(
        'The report files could not be saved (' + names.length + ' of ' + made.files.length + ' were): ' + errorText_(e)
      );
    }
  });

  const problems = [];
  let moved = 0;
  older.forEach(function (item) {
    try {
      const archive = reportSubfolder_(reports, CONFIG.REPORTS.ARCHIVE_NAME);
      item.file.moveTo(reportSubfolder_(archive, item.month));
      moved++;
    } catch (e) {
      problems.push('The older report "' + item.name + '" could not be moved to the Archive: ' + errorText_(e));
    }
  });
  return { folder: parent.getName() + ' / ' + reports.getName(), names: names, moved: moved, problems: problems };
}

// ---------------------------------------------------- Update everything ---

/**
 * The report step of "Update everything (report)": makes the two PDFs from the
 * report, saves them, and says what happened in the words of the pop-up.
 * NEVER throws.
 *
 * @param {?Object} report The report of runBridgeUpdate_() with `dashboard`
 *     and `merge` filled in, i.e. exactly what the pop-up was made from; null
 *     when the bridge update failed.
 * @param {!Date} now
 * @return {{ok: boolean, text: string}} `text` goes at the end of the pop-up.
 */
function saveReportFiles_(report, now) {
  if (!report) {
    return { ok: false, text: 'REPORT NOT SAVED: the bridge update failed, so there was nothing to report.' };
  }
  try {
    toast_('Saving the report to Drive...', 'Update everything');
    const ss = getMainSpreadsheet_();
    const saved = saveReportPdfs_(
      makeReportPdfs_({
        kind: 'Update',
        runLabel: 'Update everything',
        now: now,
        tz: ss.getSpreadsheetTimeZone(),
        sheetName: ss.getName(),
        shortText: formatUpdateShort_(report),
        fullText: formatUpdateDetails_(report),
      })
    );
    log_('Report saved in ' + saved.folder + ': ' + saved.names.join(', '));
    recordUpdateLog_('manual', 'warning', saved.problems, now);
    return {
      ok: true,
      text: ['Report saved in ' + saved.folder + ' (a short and a full PDF).'].concat(saved.problems).join('\n'),
    };
  } catch (e) {
    const msg = errorText_(e);
    log_('Report files NOT saved: ' + msg);
    recordUpdateLog_('manual', 'warning', ['Report files not saved: ' + msg], now);
    return { ok: false, text: 'REPORT NOT SAVED: ' + msg + '\nThe update itself is done.' };
  }
}

// ------------------------------------------------------------ monthly job ---

/**
 * The Accounts tab as it is before the monthly job writes anything, and the
 * record the last manual update left (read only). NEVER throws.
 * @return {{records: ?Array<!Object>, baseline: ?Object, error: string}}
 */
function captureAccountsBefore_() {
  try {
    return { records: readAccountRecords_(new Date()), baseline: readAccountsBaseline_(), error: '' };
  } catch (e) {
    return { records: null, baseline: null, error: errorText_(e) };
  }
}

/**
 * The steps of the monthly job that failed, as one block of a report. A step
 * that only says "Skipped: ..." is the echo of an earlier failure and is left out.
 * @param {!Array<{name: string, status: string, detail: string}>} stepResults
 * @return {string} '' when no step failed.
 */
function monthlyErrorsText_(stepResults) {
  const failed = stepResults.filter(function (s) {
    return s.status !== 'OK' && !/^Skipped:/.test(String(s.detail || ''));
  });
  if (!failed.length) return '';
  return ['ERRORS (' + failed.length + ') - a step of the monthly job failed:']
    .concat(
      failed.map(function (s) {
        return '  ' + s.name + ': ' + String(s.detail || '').replace(/\s+/g, ' ');
      })
    )
    .join('\n');
}

/**
 * What the monthly job did, step by step, and the bridge list: the part of the
 * full report that the pop-up of a manual update has no counterpart for.
 * @param {!Array<{name: string, status: string, detail: string}>} stepResults
 * @param {?Array<!Object>} bridgeResults null when the bridges could not be fetched at all.
 * @return {string}
 */
function formatMonthlyDetails_(stepResults, bridgeResults) {
  const lines = ['DETAILS', 'Monthly steps:'];
  stepResults.forEach(function (s) {
    lines.push(
      '  ' + (s.status === 'OK' ? 'OK      ' : 'FAILED  ') + s.name +
        (s.detail ? ': ' + String(s.detail).replace(/\s+/g, ' ') : '')
    );
  });
  if (bridgeResults) {
    lines.push('', 'Institution bridges:', formatBridgeResults_(bridgeResults));
  }
  return lines.join('\n');
}

/**
 * Everything the monthly job adds with the report files: what the account
 * checks found (for the email), the two PDFs (to attach, and saved in Drive)
 * and what needs a look. NEVER throws: whatever goes wrong becomes a warning,
 * and the email still goes out. (The two parts below catch what they can
 * foresee; this catches what nobody foresaw.)
 *
 * @param {{started: !Date, stepResults: !Array<!Object>, fetchCtx: ?Object,
 *          freshness: ?Object, before: !Object, accRes: ?Object}} ctx
 *     `before` is captureAccountsBefore_(); `accRes` is what syncAccounts_()
 *     returned (null when that step failed).
 * @return {{blocks: !Array<string>, newAccounts: number, missingRows: number,
 *           attachments: !Array<!Object>, warnings: !Array<string>}}
 */
function monthlyReportExtras_(ctx) {
  try {
    return monthlyExtrasParts_(ctx);
  } catch (e) {
    return {
      blocks: [],
      newAccounts: 0,
      missingRows: 0,
      attachments: [],
      warnings: ['The report step failed, so there is no report: ' + errorText_(e)],
    };
  }
}

/**
 * The two parts of monthlyReportExtras_(): the account checks, then the files.
 *
 * If the account checks cannot run there is no report either: a report that
 * says nothing about new accounts must not read as a clean bill.
 *
 * @param {!Object} ctx See monthlyReportExtras_().
 * @return {{blocks: !Array<string>, newAccounts: number, missingRows: number,
 *           attachments: !Array<!Object>, warnings: !Array<string>}}
 */
function monthlyExtrasParts_(ctx) {
  const extras = { blocks: [], newAccounts: 0, missingRows: 0, attachments: [], warnings: [] };

  let report;
  try {
    if (ctx.before.error) throw new Error(ctx.before.error);
    if (!ctx.freshness) throw new Error('the list of accounts without current data could not be read');
    const list = checkAccountList_(
      ctx.before.records,
      ctx.before.baseline,
      ctx.accRes ? ctx.accRes.renamed : [],
      new Date()
    );
    const fetched = ctx.fetchCtx;
    report = {
      notUpdated: ctx.freshness,
      check: list.check,
      renamed: list.renamed,
      missing: list.missing,
      accountsBefore: list.accountsBefore,
      bridgeResults: fetched ? fetched.bridgeResults : null,
      collisions: fetched ? fetched.collisions : [],
      retired: fetched ? fetched.retired : null,
      idsAssigned: [],
      counts: null,
      merge: null,
      dashboard: null,
    };
    extras.blocks = formatAccountChecks_(report);
    extras.newAccounts = list.check.unnamed.length;
    extras.missingRows = list.missing.length;
  } catch (e) {
    extras.warnings.push('The account checks could not run, so there is no report: ' + errorText_(e));
    return extras;
  }

  const now = new Date();
  const minutes = (now.getTime() - ctx.started.getTime()) / 60000;
  if (minutes > CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES) {
    extras.warnings.push(
      'The report files were skipped: the job had already run for ' + Math.round(minutes) +
        ' minutes, and its email must still go out.'
    );
    return extras;
  }

  try {
    const ss = getMainSpreadsheet_();
    const errors = monthlyErrorsText_(ctx.stepResults);
    const short = formatUpdateShort_(report);
    const made = makeReportPdfs_({
      kind: 'Monthly',
      runLabel: 'Monthly job',
      now: now,
      tz: ss.getSpreadsheetTimeZone(),
      sheetName: ss.getName(),
      shortText: [errors, short].filter(Boolean).join('\n\n'),
      fullText: [errors, short, formatMonthlyDetails_(ctx.stepResults, report.bridgeResults)]
        .filter(Boolean)
        .join('\n\n'),
    });
    extras.attachments = made.files.map(function (f) {
      return f.blob;
    });
    const saved = saveReportPdfs_(made);
    saved.problems.forEach(function (p) {
      extras.warnings.push(p);
    });
    log_('Monthly report saved in ' + saved.folder + ': ' + saved.names.join(', '));
  } catch (e) {
    extras.warnings.push('The report files were not saved: ' + errorText_(e));
  }
  return extras;
}
