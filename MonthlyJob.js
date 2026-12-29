/**
 * =============================================================================
 * MonthlyJob.js  -  Automatic monthly maintenance (28th)
 * =============================================================================
 *
 * Runs on a time-driven trigger each month:
 *   1. Fetch every institution bridge and update Accounts (bridge_status
 *      included, for every row)
 *   2. Check bridge health (see below)
 *   3. Work out which accounts were NOT updated (Freshness.js)
 *   4. Write Balance tab snapshots (daily upsert; not-updated accounts skipped)
 *   5. Archive balance rows older than BALANCE_RETENTION_MONTHS
 *   6. Date any undated transaction rows, then archive those older than
 *      TRANSACTION_RETENTION_MONTHS
 *
 * After the steps, Reports.js does two things more (monthlyReportExtras_): it runs
 * the account checks the manual update has always had - a bridge account you have
 * not named may be one you did not open, a row gone from the Accounts tab is
 * reported - and it makes the short and the full report as PDF files, saved in
 * Drive and attached to the email. It reads the record a manual update leaves
 * behind and never moves it. Neither can fail the job: what goes wrong there is
 * a warning, and the email still goes out.
 *
 * The retired ids the bridges still send are left out of step 1 (RetiredIds.js,
 * through fetchAndNormalizeSimpleFin_). What needs a look - warnings about
 * them, and any step that failed - is written to the Update log tab before the
 * email is tried, so it survives an email that never arrives.
 *
 * Sends an email report: the accounts that were not updated first, then any
 * step that failed, then warnings, then what worked. See buildMonthlyReport_().
 *
 * The Dashboard is NOT rebuilt here. That is Finance > Update everything, and
 * deliberately a manual habit: update first, then look.
 *
 * WHY "Bridge health" IS ITS OWN STEP
 *   The fetch step succeeds as long as at least ONE bridge responded, so that a
 *   single unreachable bridge never blocks the good data from being written.
 *   But a partial failure must not be reported as an all-clear, and the email
 *   subject is derived from whether every step passed. Bridge health is
 *   therefore a separate step that FAILS on any unreachable bridge or any
 *   account_id collision - the data still syncs, and the subject line still
 *   says FAILED so a dying bridge cannot hide behind a green report.
 * =============================================================================
 */

/**
 * Entry point for the monthly time-driven trigger.
 *
 * NAME HAS NO TRAILING UNDERSCORE, DELIBERATELY. Apps Script treats
 * trailing-underscore functions as private: an installable trigger cannot call
 * them, and they are hidden from the Run dropdown in the script editor. Naming
 * this `runMonthlyMaintenance_` (as an earlier version did) meant the monthly
 * job could never fire, silently - the status email is sent from inside this
 * function, so a failure to start produced no email and no error.
 *
 * Because the name is public, you can also select `runMonthlyMaintenance` in the
 * script editor's Run dropdown to test the whole job on demand.
 */
function runMonthlyMaintenance() {
  const started = new Date();
  const stepResults = [];
  // The Accounts tab as it is BEFORE anything is written: the account checks
  // compare it with the tab after the sync (Reports.monthlyReportExtras_).
  const before = captureAccountsBefore_();

  runMonthlyStep_(stepResults, 'Bridges reachable', function () {
    const fetched = fetchAndNormalizeSimpleFin_(transactionFetchStartDate_());

    const okCount = fetched.bridgeResults.filter(function (r) {
      return r.ok;
    }).length;
    return {
      detail:
        okCount + ' of ' + fetched.bridgeResults.length +
        ' (' + formatBridgeCounts_(fetched.bridgeResults) + ')',
      context: fetched,
    };
  });

  const fetchCtx = getMonthlyStepContext_(stepResults, 'Bridges reachable');

  // Fails on any unreachable bridge or account_id collision, so the email
  // subject reports a problem even though the reachable bridges still synced.
  // Says nothing when all is well: "Bridges reachable" already covers that.
  runMonthlyStep_(stepResults, 'Bridge health', function () {
    if (!fetchCtx) throw new Error('Skipped: the bridges could not be fetched.');

    const failed = fetchCtx.bridgeResults.filter(function (r) {
      return !r.ok;
    });
    if (failed.length) {
      throw new Error(
        failed.length + ' of ' + fetchCtx.bridgeResults.length + ' bridge(s) unreachable:\n' +
          formatBridgeResults_(failed)
      );
    }

    const collisionText = formatBridgeCollisions_(fetchCtx.collisions);
    if (collisionText) throw new Error(collisionText);

    return {
      detail: 'All ' + fetchCtx.bridgeResults.length + ' bridge(s) healthy',
      context: null,
      quiet: true,
    };
  });

  // Retired ids the bridges still send were left out of the fetch; say so, but
  // only when there were some (a run with none has nothing to report).
  if (fetchCtx && fetchCtx.retired && fetchCtx.retired.ignored.length) {
    runMonthlyStep_(stepResults, 'Retired ids ignored', function () {
      return {
        detail: fetchCtx.retired.ignored.length + ' (the bridges still send them)',
        context: null,
      };
    });
  }

  runMonthlyStep_(stepResults, 'Accounts refreshed from the bridges', function () {
    if (!fetchCtx) throw new Error('Skipped: the bridges could not be fetched.');
    const res = syncAccounts_(fetchCtx.norm.accounts);
    return {
      detail: res.updated + res.added + ' (' + res.added + ' new)',
      context: res,
    };
  });

  // Which accounts are NOT updated - the heart of the report. It reads the
  // Accounts tab, so it still works when the fetch failed (and then, rightly,
  // lists everything whose data has gone old).
  runMonthlyStep_(stepResults, 'Accounts with current data', function () {
    const report = readNotUpdatedAccounts_(new Date());
    return {
      detail: report.current + ' of ' + report.bridgeAccounts,
      context: report,
    };
  });

  const freshness = getMonthlyStepContext_(stepResults, 'Accounts with current data');

  runMonthlyStep_(stepResults, 'Balance snapshots written', function () {
    if (!fetchCtx) throw new Error('Skipped: the bridges could not be fetched.');
    const res = appendBalanceSnapshots_(fetchCtx.norm.accounts, new Date());
    return {
      detail:
        res.added + ' added, ' + res.updated + ' updated' +
        (res.skipped ? ', ' + res.skipped + ' skipped (not updated)' : ''),
      context: null,
    };
  });

  runMonthlyStep_(stepResults, 'Old balances archived', function () {
    return { detail: formatArchiveResult_(archiveOldBalanceSnapshots_()), context: null };
  });

  runMonthlyStep_(stepResults, 'Old transactions archived', function () {
    // Every row needs a date before the archive can age it out.
    const stamped = stampUndatedTransactions_(new Date());
    let detail = formatArchiveResult_(archiveOldTransactions_());
    if (stamped) detail += '; ' + stamped + ' row(s) with no date were given one';
    return { detail: detail, context: null };
  });

  // What needs a look is written to the Update log BEFORE the email is tried.
  const warnings = fetchCtx && fetchCtx.retired ? fetchCtx.retired.warnings : [];
  recordUpdateLog_('monthly', 'warning', warnings, started);
  recordUpdateLog_(
    'monthly',
    'error',
    stepResults
      .filter(function (s) {
        // A "Skipped" step is only the echo of an earlier failure; the log
        // keeps the cause, not every step that followed from it.
        return s.status !== 'OK' && !/^Skipped:/.test(String(s.detail || ''));
      })
      .map(function (s) {
        return s.name + ': ' + String(s.detail || '').replace(/\s+/g, ' ');
      }),
    started
  );

  // The account checks and the report files. Never throws; what goes wrong there
  // is a warning (in the Update log and in the email), and the email still goes out.
  const extras = monthlyReportExtras_({
    started: started,
    stepResults: stepResults,
    fetchCtx: fetchCtx,
    freshness: freshness,
    before: before,
    accRes: getMonthlyStepContext_(stepResults, 'Accounts refreshed from the bridges'),
  });
  recordUpdateLog_('monthly', 'warning', extras.warnings, started);

  // Reporting must NEVER fail the job. Every step above has already written its
  // data; an error while emailing the summary would otherwise abort the run and
  // make a successful maintenance pass look like a failure.
  try {
    sendMonthlyJobReportEmail_(started, stepResults, freshness, warnings.concat(extras.warnings), extras);
  } catch (e) {
    log_('Monthly job report email failed (data was still written): ' +
      (e && e.message ? e.message : e));
  }

  log_('Monthly maintenance finished. Steps: ' + stepResults.map(function (s) {
    return s.name + '=' + s.status;
  }).join(', '));
}

/**
 * Runs one step and records its outcome. A step never stops the job.
 *
 * `quiet: true` on the returned object keeps a successful step out of the
 * email's OK list (it still shows under ERRORS if it fails).
 *
 * @param {!Array<!Object>} stepResults
 * @param {string} name
 * @param {function(): {detail: string, context: *, quiet: (boolean|undefined)}} fn
 */
function runMonthlyStep_(stepResults, name, fn) {
  try {
    const out = fn();
    const entry = { name: name, status: 'OK', detail: out.detail || '' };
    if (out.context !== undefined && out.context !== null) entry.context = out.context;
    if (out.quiet) entry.quiet = true;
    stepResults.push(entry);
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    stepResults.push({ name: name, status: 'FAILED', detail: msg });
    log_('Monthly step failed [' + name + ']: ' + msg);
  }
}

/**
 * @param {!Array<!Object>} stepResults
 * @param {string} name
 * @return {*}
 */
function getMonthlyStepContext_(stepResults, name) {
  for (let i = 0; i < stepResults.length; i++) {
    if (stepResults[i].name === name && stepResults[i].status === 'OK') {
      return stepResults[i].context || null;
    }
  }
  return null;
}

/**
 * Resolves the monthly report recipient.
 *
 * Prefers CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO so the script does not need the
 * userinfo.email OAuth scope. Falls back to an automatic lookup only if that
 * setting is blank — and that lookup is wrapped, because without the scope
 * Session.getActiveUser() THROWS rather than returning an empty string.
 *
 * @return {string} Email address, or '' if none could be determined.
 */
function monthlyReportRecipient_() {
  const configured = String(CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO || '').trim();
  if (configured) return configured;

  try {
    return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '';
  } catch (e) {
    log_(
      'Could not look up the report recipient (add MONTHLY_JOB_EMAIL_TO in ' +
        'Config.js, or add the userinfo.email scope to appsscript.json): ' +
        (e && e.message ? e.message : e)
    );
    return '';
  }
}

/**
 * Sends the monthly report (HTML with a plain-text fallback).
 * @param {!Date} started
 * @param {!Array<{name: string, status: string, detail: string}>} stepResults
 * @param {?Object} freshness readNotUpdatedAccounts_() report, or null if that step failed.
 * @param {!Array<string>=} warnings What needs a look (see RetiredIds.js, Reports.js).
 * @param {?Object=} extras monthlyReportExtras_(): the account-check blocks and the report PDFs.
 */
function sendMonthlyJobReportEmail_(started, stepResults, freshness, warnings, extras) {
  if (!CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_ENABLED) return;

  const recipient = monthlyReportRecipient_();
  if (!recipient) {
    log_('Monthly job email skipped: no recipient email available.');
    return;
  }

  const ss = getMainSpreadsheet_();
  const report = buildMonthlyReport_(started, stepResults, freshness, {
    tz: ss.getSpreadsheetTimeZone(),
    sheetName: ss.getName(),
    sheetUrl: ss.getUrl(),
    warnings: warnings || [],
    extras: extras || null,
  });

  // The two report PDFs go with it when they were made.
  const options = { htmlBody: report.html };
  if (extras && extras.attachments.length) options.attachments = extras.attachments;
  try {
    MailApp.sendEmail(recipient, report.subject, report.text, options);
  } catch (e) {
    log_('Monthly job email failed: ' + (e && e.message ? e.message : e));
  }
}

/**
 * Builds the monthly email: subject, plain-text body and HTML body.
 *
 * LAYOUT (top to bottom, most important first)
 *   greeting + one opening sentence
 *   ACCOUNTS     new accounts you have not named, a "same account, new id" pair,
 *                a rename, a row gone from the tab: the very blocks the manual
 *                update's pop-up shows (UpdateReport.formatAccountChecks_). Left
 *                out when there are none.
 *   NOT UPDATED  one line per account the bridges have no current data for.
 *                Only accounts on the Dashboard (include = TRUE); in the HTML
 *                version each name links to its login page, since the next
 *                step is always "open it yourself". Left out when there are none.
 *   ERRORS       only when a step of the job itself failed. Left out otherwise.
 *   WARNINGS     only when something needs a look (a retired id that came back,
 *                a record that had to be rebuilt). Left out otherwise. The same
 *                lines are in the Update log tab.
 *   OK           one line per step that worked.
 *   sign-off
 *
 * The bridges' own error messages are deliberately NOT included: why an account
 * stopped updating does not change what to do about it.
 *
 * SUBJECT has three states, so a run with stale accounts never reads as a plain
 * OK:  "OK"  |  "3 accounts not updated"  |  "FAILED" (a step failed). Warnings
 * add ", 2 warnings" to the first two, so they cannot hide behind an "OK". Last
 * come ", 1 new account" (a bridge account you have not named: it may be one you
 * did not open) and ", 1 row missing" (gone from the Accounts tab), on any of the three.
 *
 * Pure function - no sheet, mail or clock access - so it can be tested alone.
 *
 * @param {!Date} started
 * @param {!Array<{name: string, status: string, detail: string, quiet: (boolean|undefined)}>} stepResults
 * @param {?Object} freshness readNotUpdatedAccounts_() report, or null if that step failed.
 * @param {{tz: string, sheetName: string, sheetUrl: string, warnings: (!Array<string>|undefined),
 *          extras: (?{blocks: !Array<string>, newAccounts: number, missingRows: number}|undefined)}} info
 *     `extras` is what monthlyReportExtras_() found; left out, the email is what it was before it existed.
 * @return {{subject: string, text: string, html: string}}
 */
function buildMonthlyReport_(started, stepResults, freshness, info) {
  const tz = info.tz;
  const warnings = info.warnings || [];
  const extras = info.extras || { blocks: [], newAccounts: 0, missingRows: 0 };
  const failed = stepResults.filter(function (s) {
    return s.status !== 'OK';
  });
  const ok = stepResults.filter(function (s) {
    return s.status === 'OK' && !s.quiet;
  });
  const stale = freshness ? freshness.included : [];
  const hiddenStale = freshness ? freshness.excluded.length : 0;
  const hiddenNote = hiddenStale
    ? 'Also not updated, but unticked in include (not on the Dashboard): ' + hiddenStale + '.'
    : '';

  // ---- subject ---------------------------------------------------------------
  const staleText = stale.length + (stale.length === 1 ? ' account' : ' accounts') + ' not updated';
  const warnText = warnings.length + (warnings.length === 1 ? ' warning' : ' warnings');
  let verdict = 'OK';
  if (failed.length) verdict = 'FAILED' + (stale.length ? ', ' + staleText : '');
  else if (stale.length) verdict = staleText + (warnings.length ? ', ' + warnText : '');
  else if (warnings.length) verdict = 'OK, ' + warnText;
  if (extras.newAccounts) verdict += ', ' + countOf_(extras.newAccounts, 'new account', 'new accounts');
  if (extras.missingRows) verdict += ', ' + countOf_(extras.missingRows, 'row missing', 'rows missing');
  const subject =
    '[Finance] Monthly update: ' + verdict + ' — ' + Utilities.formatDate(started, tz, 'yyyy-MM-dd');

  const greeting = String(CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_GREETING || '').trim();
  const opening = monthlyOpeningLine_(started, tz);
  const staleIntro = 'The bridges have no current data for these. Open each one yourself.';
  const startedText = 'Run started ' + Utilities.formatDate(started, tz, 'yyyy-MM-dd HH:mm z');

  // ---- plain text ------------------------------------------------------------
  const t = [];
  if (greeting) t.push(greeting, '');
  if (opening) t.push(opening, '');
  extras.blocks.forEach(function (block) {
    t.push(block, '');
  });
  if (stale.length) {
    t.push('NOT UPDATED (' + stale.length + ')');
    t.push(staleIntro);
    stale.forEach(function (item) {
      t.push('• ' + formatNotUpdatedLine_(item, tz));
    });
    if (hiddenNote) t.push(hiddenNote);
    t.push('');
  }
  if (failed.length) {
    t.push('ERRORS');
    failed.forEach(function (s) {
      t.push('• ' + s.name + ': ' + String(s.detail || '').replace(/\n/g, '\n    '));
    });
    t.push('');
  }
  if (warnings.length) {
    t.push('WARNINGS (' + warnings.length + ')');
    warnings.forEach(function (w) {
      t.push('• ' + w);
    });
    t.push('');
  }
  if (ok.length || (hiddenNote && !stale.length)) {
    t.push('OK');
    ok.forEach(function (s) {
      t.push('• ' + s.name + (s.detail ? ': ' + s.detail : ''));
    });
    if (hiddenNote && !stale.length) t.push(hiddenNote);
    t.push('');
  }
  t.push('Best regards,', info.sheetName, info.sheetUrl, '', startedText);

  // ---- HTML ------------------------------------------------------------------
  const listOpen = '<ul style="margin:0 0 6px 0;padding-left:22px">';
  const note = function (text) {
    return '<p style="margin:0 0 6px 0;color:#5f6368">' + escapeHtml_(text) + '</p>';
  };
  const h = [];
  h.push(
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#202124">'
  );
  if (greeting) h.push('<p>' + escapeHtml_(greeting) + '</p>');
  if (opening) h.push('<p>' + escapeHtml_(opening) + '</p>');
  extras.blocks.forEach(function (block) {
    h.push(reportBlocksHtml_(block, monthlyHtmlHeading_));
  });
  if (stale.length) {
    h.push(monthlyHtmlHeading_('NOT UPDATED (' + stale.length + ')', '#b3261e'));
    h.push(note(staleIntro));
    h.push(listOpen);
    stale.forEach(function (item) {
      h.push('<li>' + monthlyHtmlAccountLine_(item, tz) + '</li>');
    });
    h.push('</ul>');
    if (hiddenNote) h.push(note(hiddenNote));
  }
  if (failed.length) {
    h.push(monthlyHtmlHeading_('ERRORS', '#b3261e'));
    h.push(listOpen);
    failed.forEach(function (s) {
      h.push(
        '<li><strong>' + escapeHtml_(s.name) + ':</strong> ' +
          escapeHtml_(s.detail || '').replace(/\n/g, '<br>') + '</li>'
      );
    });
    h.push('</ul>');
  }
  if (warnings.length) {
    h.push(monthlyHtmlHeading_('WARNINGS (' + warnings.length + ')', '#b06000'));
    h.push(listOpen);
    warnings.forEach(function (w) {
      h.push('<li>' + escapeHtml_(w) + '</li>');
    });
    h.push('</ul>');
  }
  if (ok.length || (hiddenNote && !stale.length)) {
    h.push(monthlyHtmlHeading_('OK', '#137333'));
    h.push(listOpen);
    ok.forEach(function (s) {
      h.push(
        '<li>' + escapeHtml_(s.name) + (s.detail ? ': ' + escapeHtml_(s.detail) : '') + '</li>'
      );
    });
    h.push('</ul>');
    if (hiddenNote && !stale.length) h.push(note(hiddenNote));
  }
  h.push(
    '<p style="margin-top:20px">Best regards,<br><a href="' + escapeHtml_(info.sheetUrl) + '">' +
      escapeHtml_(info.sheetName) + '</a></p>'
  );
  h.push('<p style="font-size:12px;color:#80868b">' + escapeHtml_(startedText) + '</p>');
  h.push('</div>');

  return { subject: subject, text: t.join('\n'), html: h.join('\n') };
}

/**
 * Section heading for the HTML email.
 * @param {string} text
 * @param {string} color CSS colour.
 * @return {string}
 */
function monthlyHtmlHeading_(text, color) {
  return (
    '<p style="margin:18px 0 4px 0;font-weight:bold;letter-spacing:0.04em;color:' + color + '">' +
    escapeHtml_(text) + '</p>'
  );
}

/**
 * One NOT UPDATED account as HTML: the same line as formatNotUpdatedLine_(),
 * with the name in bold and linked to the account's login page when the
 * Accounts row has one (the `link` column the Dashboard uses too).
 * Everything from the sheet is escaped; a link is always forced to http(s).
 * @param {!Object} item An entry from readNotUpdatedAccounts_().
 * @param {string} tz Spreadsheet timezone.
 * @return {string}
 */
function monthlyHtmlAccountLine_(item, tz) {
  const name = '<strong>' + escapeHtml_(item.label) + '</strong>';
  const linked = item.link
    ? '<a href="' + escapeHtml_(normalizeUrl_(item.link)) + '">' + name + '</a>'
    : name;
  return linked + escapeHtml_(notUpdatedLineTail_(item, tz));
}

/**
 * The opening sentence for a given month: CONFIG.MONTHLY_EMAIL_LINES in
 * rotation, so the same month always gets the same line and consecutive months
 * get different ones.
 * @param {!Date} date
 * @param {string} tz Spreadsheet timezone.
 * @return {string} '' when the list is empty.
 */
function monthlyOpeningLine_(date, tz) {
  const lines = CONFIG.MONTHLY_EMAIL_LINES || [];
  if (!lines.length) return '';
  const year = Number(Utilities.formatDate(date, tz, 'yyyy'));
  const month = Number(Utilities.formatDate(date, tz, 'M'));
  return String(lines[(year * 12 + (month - 1)) % lines.length]);
}

/**
 * Compact per-bridge summary for the report, e.g. "b1: 19 accounts, b2: 5 accounts".
 * @param {!Array<{id: string, ok: boolean, accounts: number}>} results
 * @return {string}
 */
function formatBridgeCounts_(results) {
  if (!results || !results.length) return 'none configured';
  return results
    .map(function (r) {
      if (!r.ok) return r.id + ': unreachable';
      return r.id + ': ' + r.accounts + (r.accounts === 1 ? ' account' : ' accounts');
    })
    .join(', ');
}
