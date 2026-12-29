/**
 * =============================================================================
 * UpdateReport.js  -  What an update tells you
 * =============================================================================
 *
 * TWO TEXTS, ONE SET OF FACTS
 *   formatUpdateShort_()    the pop-up. Only what needs you, most urgent
 *                           first; a section with nothing to say is left out.
 *   formatUpdateDetails_()  the same, plus the counts and the bridge-by-bridge
 *                           list. Goes to the log (Extensions > Apps Script >
 *                           Executions).
 *
 *   Both are built from one `report` object (see runBridgeUpdate_ in Sync.js),
 *   so they cannot disagree. They are plain functions of that object: nothing
 *   here reads or writes the sheet, apart from asking for its timezone.
 *
 * ORDER OF THE POP-UP
 *   1. A bridge that could not be reached    (balances may be old everywhere)
 *   2. RETIRED IDS needing a look            (only when there is a warning)
 *   3. NEW ACCOUNTS                          (the one that may be fraud)
 *   4. Same account, new id                  (merged, or waiting to be)
 *   5. Renamed by the institution
 *   6. Rows missing from the Accounts tab
 *   7. NOT UPDATED                           (same lines as the monthly email)
 *   8. One line of totals (and how many retired ids were ignored), one line
 *      for the Dashboard
 * =============================================================================
 */

/**
 * @param {number} n
 * @param {string} one
 * @param {string} many
 * @return {string} "1 account" / "7 accounts".
 */
function countOf_(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

/**
 * The pop-up text.
 * @param {!Object} report See runBridgeUpdate_().
 * @return {string}
 */
function formatUpdateShort_(report) {
  const blocks = [];

  const failed = (report.bridgeResults || []).filter(function (r) {
    return !r.ok;
  });
  if (failed.length) {
    blocks.push(
      'BRIDGE NOT REACHED (' + failed.length + ' of ' + report.bridgeResults.length +
        ') - its accounts were NOT refreshed:\n' + formatBridgeResults_(failed)
    );
  }
  const collisionText = formatBridgeCollisions_(report.collisions);
  if (collisionText) blocks.push(collisionText);

  const retiredText = formatRetiredWarnings_(report.retired);
  if (retiredText) blocks.push(retiredText);

  formatAccountChecks_(report).forEach(function (text) {
    blocks.push(text);
  });

  blocks.push(formatNotUpdatedForDialog_(report.notUpdated));

  let last = formatAccountTotals_(report);
  const ignoredText = formatRetiredIgnored_(report.retired);
  if (ignoredText) last += '\n' + ignoredText;
  if (report.dashboard) last += '\n' + report.dashboard;
  last += formatAssignedAccountIds_(report.idsAssigned);
  blocks.push(last);

  return blocks.join('\n\n');
}

/**
 * The blocks about the accounts themselves, in the order of the pop-up: new
 * (unnamed) accounts, a "same account, new id" pair, a rename, a row gone from
 * the tab. The monthly email shows the very same blocks (MonthlyJob.js).
 * @param {!Object} report
 * @return {!Array<string>} One text per block; [] when there is nothing to say.
 */
function formatAccountChecks_(report) {
  const blocks = [];
  if (report.check.unnamed.length) blocks.push(formatUnnamedAccounts_(report.check.unnamed));

  const mergeText = formatMergeOutcome_(report);
  if (mergeText) blocks.push(mergeText);

  if (report.renamed.length) blocks.push(formatRenamedAccounts_(report.renamed));
  if (report.missing.length) blocks.push(formatMissingAccounts_(report.missing));
  return blocks;
}

/**
 * What the Retired ids record has to say, when it has something: a retired id
 * that came back, a tab that had to be rebuilt, a line put back. See
 * RetiredIds.js.
 * @param {?{warnings: !Array<string>}} retired report.retired
 * @return {string} '' when there is nothing to say.
 */
function formatRetiredWarnings_(retired) {
  if (!retired || !retired.warnings || !retired.warnings.length) return '';
  const lines = [
    'RETIRED IDS - ' + countOf_(retired.warnings.length, 'thing needs', 'things need') + ' a look:',
  ];
  retired.warnings.forEach(function (w) {
    lines.push('  ' + w);
  });
  lines.push('Also written to the Update log tab.');
  return lines.join('\n');
}

/**
 * One line when the bridges sent retired ids that were left out.
 * @param {?{ignored: !Array<!Object>}} retired report.retired
 * @return {string} '' when none were.
 */
function formatRetiredIgnored_(retired) {
  if (!retired || !retired.ignored || !retired.ignored.length) return '';
  const n = retired.ignored.length;
  return 'Retired ids ignored: ' + n + ' (the bridges still send ' + (n === 1 ? 'it' : 'them') + ').';
}

/**
 * NEW ACCOUNTS: every bridge row you have not named.
 * @param {!Array<{record: !Object, hint: string}>} unnamed From classifyAccounts_().
 * @return {string}
 */
function formatUnnamedAccounts_(unnamed) {
  const n = unnamed.length;
  const lines = [
    (n === 1 ? 'NEW ACCOUNT (1)' : 'NEW ACCOUNTS (' + n + ')') + ' - not named by you yet:',
  ];
  unnamed.forEach(function (item) {
    const r = item.record;
    lines.push('  ' + (r.accountName || r.id) + (r.institution ? ' -- ' + r.institution : ''));
    if (item.hint) lines.push('      ' + item.hint);
  });
  lines.push(
    'Know ' + (n === 1 ? 'it' : 'them') + '? Give ' + (n === 1 ? 'it' : 'each') +
      ' a nickname on the Accounts tab. If not, check with the institution.'
  );
  return lines.join('\n');
}

/**
 * One line per "same account, new id" pair: your name for it, then the bank's
 * new name.
 * @param {!Array<{old: !Object, fresh: !Object}>} pairs From classifyAccounts_().
 * @return {!Array<string>}
 */
function formatPairLines_(pairs) {
  return pairs.map(function (p) {
    return '  ' + p.old.name + '  →  ' + p.fresh.accountName;
  });
}

/**
 * The "same account, new id" block of the pop-up, in whichever state it is:
 * merged, declined, failed, or still waiting (bridge-only update).
 * @param {!Object} report
 * @return {string} '' when there is nothing to say.
 */
function formatMergeOutcome_(report) {
  const merge = report.merge;
  if (merge && merge.error) {
    return (
      'MERGE DID NOT FINISH:\n  ' + merge.error +
      '\nNothing is lost. Run Update everything again and answer Yes to finish it.'
    );
  }
  if (merge && merge.answer === 'yes') {
    if (!merge.merged) return '';
    const lines = [
      'Merged ' + countOf_(merge.merged, 'account', 'accounts') + ' that had come back under a new id.',
    ];
    // Cells both rows had a different value in: yours stayed. Each dropped
    // value is named here, so nothing typed goes missing unseen.
    const conflicts = (merge.result && merge.result.conflicts) || [];
    if (conflicts.length) {
      lines.push('Both rows had a value in ' + countOf_(conflicts.length, 'cell', 'cells') + '; yours stayed:');
      conflicts.forEach(function (c) {
        lines.push('  ' + c.name + ', ' + c.field + ': kept "' + c.kept + '", dropped "' + c.dropped + '"');
      });
    }
    return lines.join('\n');
  }

  const pairs = report.check.pairs;
  if (!pairs.length) return '';
  const head = 'SAME ACCOUNT, NEW ID (' + pairs.length + ')';
  if (merge && merge.answer === 'no') {
    return head + ' - not merged: you answered No. You will be asked again at the next update.';
  }
  return (
    head + ' - in the sheet twice:\n' + formatPairLines_(pairs).join('\n') +
    '\nRun Finance > Update everything to merge ' + (pairs.length === 1 ? 'them' : 'each pair') + '.'
  );
}

/**
 * @param {!Array<{nickname: string, from: string, to: string}>} renamed
 * @return {string}
 */
function formatRenamedAccounts_(renamed) {
  const lines = ['RENAMED BY THE INSTITUTION (' + renamed.length + '):'];
  renamed.forEach(function (r) {
    lines.push(
      '  ' + (r.nickname ? r.nickname + ': ' : '') + '"' + r.from + '" is now "' + r.to + '"'
    );
  });
  return lines.join('\n');
}

/**
 * Rows that are gone from the Accounts tab, each with WHEN it went - the two
 * cases have different causes (see findMissingAccounts_).
 * @param {!Array<{name: string, during: boolean, addedAgain: boolean}>} missing
 * @return {string}
 */
function formatMissingAccounts_(missing) {
  const lines = ['MISSING FROM THE ACCOUNTS TAB (' + missing.length + '):'];
  missing.forEach(function (m) {
    let line = '  ' + m.name + ' -- ' + (m.during ? 'lost DURING this update' : 'gone since the last update');
    if (m.addedAgain) line += '; the bridge added it again as a new row';
    lines.push(line);
  });
  lines.push('File > Version history shows when, and can bring ' + (missing.length === 1 ? 'it' : 'them') + ' back.');
  return lines.join('\n');
}

/**
 * "Accounts: 31 (24 from bridges, 7 manual)." - and what the number was
 * before this update, when it changed.
 * @param {!Object} report
 * @return {string}
 */
function formatAccountTotals_(report) {
  const c = report.check;
  let text = 'Accounts: ' + c.total + ' (' + c.bridge + ' from bridges, ' + c.manual + ' manual).';
  if (typeof report.accountsBefore === 'number' && report.accountsBefore !== c.total) {
    text += ' Before this update: ' + report.accountsBefore + '.';
  }
  return text;
}

/**
 * The question asked once per update when accounts came back under a new id.
 * @param {!Array<{old: !Object, fresh: !Object}>} pairs From classifyAccounts_().
 * @return {{title: string, text: string}}
 */
function formatMergeQuestion_(pairs) {
  const one = pairs.length === 1;
  return {
    title: 'Same account, new id (' + pairs.length + ')',
    text:
      (one ? 'One account came' : pairs.length + ' accounts came') +
      ' back from the bridges under a new id, so ' + (one ? 'it is' : 'each is') +
      ' in the sheet twice: your row, which stopped updating, and a new row with no nickname.\n\n' +
      formatPairLines_(pairs).join('\n') +
      '\n\nMerge ' + (one ? 'them' : 'each pair') + ' into one row?\n\n' +
      'YES - your row keeps its nickname and everything you typed, and takes the new id and ' +
      'the live balance. Its history, transactions and chart colour move with it. The new row ' +
      'is removed.\n\n' +
      'NO - nothing changes, and you are asked again at the next update. If one of these is ' +
      'NOT the same account, answer No and give its new row a nickname: it is then left alone.\n\n' +
      'There is no undo button. File > Version history can bring the sheet back.',
  };
}

/**
 * Everything the pop-up says, plus the counts and the bridge list. For the log.
 * @param {!Object} report
 * @return {string}
 */
function formatUpdateDetails_(report) {
  const counts = report.counts;
  const lines = [formatUpdateShort_(report), '', 'DETAILS'];

  if (report.check.pairs.length && report.merge) {
    lines.push('Same account, new id:');
    formatPairLines_(report.check.pairs).forEach(function (l) {
      lines.push(l);
    });
  }
  if (report.merge && report.merge.result) {
    const m = report.merge.result;
    lines.push(
      'Merge: Balance ' + m.balance.moved + ' row(s) moved, ' + m.balance.dropped +
        ' same-day duplicate(s) dropped; Transaction ' + m.transactions.moved + ' moved, ' +
        m.transactions.dropped + ' duplicate(s) dropped.'
    );
    m.notes.forEach(function (note) {
      lines.push('Merge note: ' + note);
    });
  }

  if (report.retired && report.retired.ignored && report.retired.ignored.length) {
    lines.push('Retired ids ignored:');
    report.retired.ignored.forEach(function (i) {
      lines.push('  ' + i.name + ' (' + i.id + ')' + (i.newId ? ' -> ' + i.newId : ''));
    });
  }

  lines.push('Accounts: ' + counts.accounts.added + ' added, ' + counts.accounts.updated + ' updated.');
  lines.push(
    'Balance (today): ' + counts.balance.added + ' added, ' + counts.balance.updated + ' updated' +
      (counts.balance.skipped ? ', ' + counts.balance.skipped + ' skipped (not updated)' : '') + '.'
  );
  lines.push(
    'Transactions: ' + counts.transactions.added + ' added, ' + counts.transactions.updated +
      ' updated' + (counts.transactions.dated ? ', ' + counts.transactions.dated + ' given a date' : '') + '.'
  );
  lines.push('');
  lines.push('Institution bridges:');
  lines.push(formatBridgeResults_(report.bridgeResults));
  return lines.join('\n');
}
