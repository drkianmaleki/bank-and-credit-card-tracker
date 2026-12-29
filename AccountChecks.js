/**
 * =============================================================================
 * AccountChecks.js  -  What changed in the LIST of accounts?
 * =============================================================================
 *
 * WHY THIS EXISTS
 *   The bridges decide which accounts exist. Four things can happen there
 *   without anyone typing in the sheet, and each used to pass unnoticed:
 *
 *   1. A NEW ACCOUNT appears. Normally you opened it and know about it. If you
 *      do not, it may be fraud - so a new account must never arrive quietly.
 *   2. An account you already have comes back under a NEW ID. Every tab joins
 *      on account_id, so the sheet takes it for a second account: the row you
 *      named stops updating ("Error") and an unnamed row carries the live
 *      balance. (Heron Bank did this to four accounts on 17 Nov 2026.)
 *   3. The institution RENAMES an account.
 *   4. A row DISAPPEARS from the Accounts tab.
 *
 * THE RULES
 *   Named = known.
 *     A bridge row WITH a nickname is an account you have looked at. A bridge
 *     row WITHOUT one is reported at the top of every update until you name
 *     it. No list of "accounts already seen" is kept for this: the nickname
 *     cell is the record, and it is yours.
 *
 *   Same account, new id.
 *     A NOT-UPDATED bridge row and a CURRENT bridge row WITHOUT a nickname,
 *     whose bank names end in the same digits - "(4417)" - and each is the only
 *     such row for those digits. The institution is deliberately not compared:
 *     FNBD came back as "FNBD - Credit Card (falconbankcard)". Two candidates
 *     on either side are never guessed at; those rows are reported as unnamed,
 *     with a hint. Merging a pair is AccountMerge.js, and only on your Yes.
 *
 *   Renamed.
 *     Seen by syncAccounts_() at the moment it overwrites the old name, so it
 *     is reported in the update that noticed it.
 *
 *   Missing rows.
 *     After every update the ids on the tab are remembered (Script Property
 *     ACCOUNTS_BASELINE: ids and display names, no balances). An id that was
 *     there and is gone when the next update starts is reported, once. An
 *     update also compares the tab before and after its own writes, so it
 *     would catch itself losing a row. Only a merge removes rows on purpose,
 *     and it corrects the record.
 * =============================================================================
 */

/**
 * @param {!Object} obj
 * @param {string} key
 * @return {boolean} True when `key` is the object's own property.
 */
function hasOwn_(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * The digits in the final brackets of a bank's account name:
 * "Spark (7064)" -> "7064", "Account" -> "".
 * Three to six digits, so a year or a long reference number is not mistaken
 * for the end of a card number.
 * @param {*} accountName
 * @return {string}
 */
function accountTailDigits_(accountName) {
  const m = /\((\d{3,6})\)\s*$/.exec(String(accountName || ''));
  return m ? m[1] : '';
}

/**
 * Reads every Accounts row that has an account_id, judged against the
 * freshness rule (Freshness.js).
 *
 * @param {!Date} now
 * @return {!Array<!Object>} One record per row, in sheet order:
 *     row         1-based sheet row
 *     id          account_id
 *     manual      a manual-#### row
 *     notUpdated  bridge row whose data is not current ("Error")
 *     lastUpdated the date of its data, or null
 *     named       has a nickname
 *     name        nickname, else the bank's name, else the id
 *     display     as the Dashboard shows it (" >>bank name" when unnamed)
 *     accountName the bank's own name
 *     institution
 *     digits      accountTailDigits_() of the bank's name
 *     nickDigits  accountTailDigits_() of the nickname (hints only)
 */
function readAccountRecords_(now) {
  const records = [];
  const sheet = getSheet_(CONFIG.TABS.ACCOUNTS);
  const headerRow = CONFIG.SETTINGS.HEADER_ROW;
  const lastRow = sheet.getLastRow();
  if (lastRow <= headerRow) return records;

  const tz = getMainSpreadsheet_().getSpreadsheetTimeZone();
  const numCols = CONFIG.ACCOUNTS_COLUMNS.length;
  const values = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, numCols).getValues();

  values.forEach(function (row, i) {
    const acc = {};
    CONFIG.ACCOUNTS_COLUMNS.forEach(function (col) {
      acc[col.key] = row[col.index];
    });
    const id = String(acc.account_id || '').trim();
    if (!id) return;

    const f = accountFreshness_(id, acc.last_updated, now, tz);
    const nickname = String(acc.nickname || '').trim();
    const accountName = String(acc.account_name || '').trim();
    records.push({
      row: headerRow + 1 + i,
      id: id,
      manual: f.state === 'manual',
      notUpdated: isNotUpdated_(f),
      lastUpdated: f.lastUpdated,
      named: nickname !== '',
      name: nickname || accountName || id,
      display: dashboardNickname_(acc) || id,
      accountName: accountName,
      institution: String(acc.institution || '').trim(),
      digits: accountTailDigits_(accountName),
      nickDigits: accountTailDigits_(nickname),
    });
  });
  return records;
}

/**
 * Sorts the accounts into what an update has to say about them. Pure: it
 * reads nothing but the records it is given.
 *
 * @param {!Array<!Object>} records From readAccountRecords_().
 * @return {{
 *   total: number, bridge: number, manual: number,
 *   pairs: !Array<{old: !Object, fresh: !Object}>,
 *   unnamed: !Array<{record: !Object, hint: string}>
 * }} `pairs` are "same account, new id": `old` is the row you named, `fresh`
 *     the unnamed row with the live data. `unnamed` is every other bridge row
 *     without a nickname - the new accounts.
 */
function classifyAccounts_(records) {
  const bridge = records.filter(function (r) {
    return !r.manual;
  });
  const result = {
    total: records.length,
    bridge: bridge.length,
    manual: records.length - bridge.length,
    pairs: [],
    unnamed: [],
  };

  const deadByDigits = {};
  const freshByDigits = {};
  bridge.forEach(function (r) {
    if (!r.digits) return;
    const group = r.notUpdated ? deadByDigits : r.named ? null : freshByDigits;
    if (!group) return;
    if (!hasOwn_(group, r.digits)) group[r.digits] = [];
    group[r.digits].push(r);
  });

  const paired = {};
  Object.keys(freshByDigits).forEach(function (digits) {
    const fresh = freshByDigits[digits];
    const dead = hasOwn_(deadByDigits, digits) ? deadByDigits[digits] : [];
    // Exactly one of each, or it is not decided here.
    if (fresh.length !== 1 || dead.length !== 1) return;
    result.pairs.push({ old: dead[0], fresh: fresh[0] });
    paired[dead[0].id] = true;
    paired[fresh[0].id] = true;
  });
  result.pairs.sort(function (a, b) {
    return a.old.row - b.old.row;
  });

  bridge.forEach(function (r) {
    if (r.named || hasOwn_(paired, r.id)) return;
    result.unnamed.push({ record: r, hint: accountHint_(r, records) });
  });
  result.unnamed.sort(function (a, b) {
    const i = a.record.institution.localeCompare(b.record.institution);
    return i !== 0 ? i : a.record.name.localeCompare(b.record.name);
  });
  return result;
}

/**
 * One line of help for an unnamed account: which account you already have
 * that it resembles. A hint, never a decision.
 *
 *   with digits     another row ending in the same digits (a manual row
 *                   counts: a bridge may start to cover a card you typed in)
 *   without digits  a not-updated account at the same institution - the usual
 *                   picture when an id changes and there are no digits to go
 *                   by (Marlowe's account is simply called "Account")
 *
 * @param {!Object} record The unnamed row.
 * @param {!Array<!Object>} records Every row.
 * @return {string} '' when nothing resembles it.
 */
function accountHint_(record, records) {
  const others = records.filter(function (o) {
    return o.id !== record.id;
  });
  const names = function (list) {
    return list
      .map(function (o) {
        return o.name;
      })
      .join(', ');
  };

  if (record.digits) {
    const same = others.filter(function (o) {
      return o.digits === record.digits || o.nickDigits === record.digits;
    });
    return same.length ? 'same last digits as ' + names(same) : '';
  }

  const institution = record.institution.toLowerCase();
  if (!institution) return '';
  const dead = others.filter(function (o) {
    return !o.manual && o.notUpdated && o.institution.toLowerCase() === institution;
  });
  return dead.length ? 'may be ' + names(dead) + ', which stopped updating' : '';
}

/**
 * Turns the renames syncAccounts_() saw into report lines.
 * @param {!Array<{account_id: string, from: string, to: string}>} renamed
 * @param {!Array<!Object>} records Rows as they are after the sync.
 * @return {!Array<{id: string, nickname: string, from: string, to: string}>}
 */
function describeRenamedAccounts_(renamed, records) {
  const byId = {};
  records.forEach(function (r) {
    byId[r.id] = r;
  });
  return (renamed || []).map(function (item) {
    const rec = hasOwn_(byId, item.account_id) ? byId[item.account_id] : null;
    return {
      id: item.account_id,
      nickname: rec && rec.named ? rec.name : '',
      from: item.from,
      to: item.to,
    };
  });
}

// ------------------------------------------------------------- missing rows ---

/** Characters per Script Property piece. The stored text is plain ASCII, so
 *  this is also its size in bytes - under the 9 KB a property may hold. */
const ACCOUNTS_BASELINE_PIECE_ = 8000;

/**
 * The accounts that were on the tab when the last update finished.
 * @return {?{at: string, byId: !Object<string, string>}} id -> display name,
 *     or null when nothing usable is stored (first run, or a damaged record -
 *     in which case there is simply nothing to compare with).
 */
function readAccountsBaseline_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const key = CONFIG.PROP_KEYS.ACCOUNTS_BASELINE;
    const pieces = Number(props.getProperty(key));
    if (!pieces) return null;

    let json = '';
    for (let i = 0; i < pieces; i++) json += props.getProperty(key + '_' + i) || '';
    const data = JSON.parse(json);

    const byId = {};
    (data.rows || []).forEach(function (pair) {
      byId[String(pair[0])] = String(pair[1] || '');
    });
    return { at: String(data.at || ''), byId: byId };
  } catch (e) {
    log_('Accounts baseline could not be read (ignored): ' + (e && e.message ? e.message : e));
    return null;
  }
}

/**
 * Remembers which accounts are on the tab now. Never fails an update: this is
 * a safety net, and a net that cannot be written must not stop the work.
 *
 * @param {!Array<!Object>} records From readAccountRecords_().
 * @param {!Date} now
 * @param {!Object<string, boolean>=} leaveOut Ids NOT to remember (a merge
 *     is about to remove or re-label these rows itself).
 */
function writeAccountsBaseline_(records, now, leaveOut) {
  try {
    const skip = leaveOut || {};
    const rows = records
      .filter(function (r) {
        return !hasOwn_(skip, r.id);
      })
      .map(function (r) {
        return [r.id, r.name];
      });
    // Plain ASCII, so a piece can be cut anywhere and its size is known.
    const json = toAsciiJson_({ at: now.toISOString(), rows: rows });

    const props = PropertiesService.getScriptProperties();
    const key = CONFIG.PROP_KEYS.ACCOUNTS_BASELINE;
    const before = Number(props.getProperty(key)) || 0;
    const pieces = [];
    for (let i = 0; i < json.length; i += ACCOUNTS_BASELINE_PIECE_) {
      pieces.push(json.substring(i, i + ACCOUNTS_BASELINE_PIECE_));
    }
    pieces.forEach(function (piece, i) {
      props.setProperty(key + '_' + i, piece);
    });
    props.setProperty(key, String(pieces.length));
    for (let i = pieces.length; i < before; i++) props.deleteProperty(key + '_' + i);
  } catch (e) {
    log_('Accounts baseline could not be saved (ignored): ' + (e && e.message ? e.message : e));
  }
}

/**
 * Rows that were on the Accounts tab and are not there now. Two different
 * things, kept apart because they point at different causes:
 *
 *   gone since the last update   in the record the last update left behind
 *                                (the baseline), not on the tab when this run
 *                                started. Someone or something removed the row
 *                                in between.
 *   lost during this update      on the tab when this run started, not on it
 *                                when its writes were done. That can only be
 *                                this script, and is never supposed to happen.
 *
 * A bridge row that was removed comes straight back from the bridge as a new,
 * unnamed row (same id, nothing of what you had typed). It is still reported
 * as gone - `addedAgain` says so - because what you typed IS gone.
 *
 * @param {?{byId: !Object<string, string>}} baseline From readAccountsBaseline_().
 * @param {!Array<!Object>} startRecords The tab before this update wrote anything.
 * @param {!Array<!Object>} endRecords The tab after its writes.
 * @return {!Array<{id: string, name: string, during: boolean, addedAgain: boolean}>}
 */
function findMissingAccounts_(baseline, startRecords, endRecords) {
  const atStart = {};
  startRecords.forEach(function (r) {
    atStart[r.id] = true;
  });
  const atEnd = {};
  endRecords.forEach(function (r) {
    atEnd[r.id] = true;
  });

  const missing = [];
  if (baseline) {
    Object.keys(baseline.byId).forEach(function (id) {
      if (hasOwn_(atStart, id)) return;
      missing.push({
        id: id,
        name: baseline.byId[id] || id,
        during: false,
        addedAgain: hasOwn_(atEnd, id),
      });
    });
  }
  startRecords.forEach(function (r) {
    if (hasOwn_(atEnd, r.id)) return;
    missing.push({ id: r.id, name: r.name, during: true, addedAgain: false });
  });
  return missing.sort(function (a, b) {
    return a.name.localeCompare(b.name);
  });
}

// ------------------------------------------------------- the whole picture ---

/**
 * What an update has to say about the accounts, read from the Accounts tab as
 * it is NOW, after the update's writes. The manual update (Sync.js) and the
 * monthly job (Reports.js) both ask here, so both answer the same questions
 * the same way.
 *
 * @param {!Array<!Object>} startRecords The tab BEFORE the update wrote anything.
 * @param {?Object} baseline readAccountsBaseline_(), read before it too.
 * @param {!Array<{account_id: string, from: string, to: string}>} renamedBySync
 *     What syncAccounts_() saw renamed.
 * @param {!Date} now
 * @return {{records: !Array<!Object>, check: !Object, renamed: !Array<!Object>,
 *           missing: !Array<!Object>, accountsBefore: number}} `records` is the tab
 *     as it is now (what a manual update then remembers as its baseline).
 */
function checkAccountList_(startRecords, baseline, renamedBySync, now) {
  const records = readAccountRecords_(now);
  return {
    records: records,
    check: classifyAccounts_(records),
    renamed: describeRenamedAccounts_(renamedBySync, records),
    missing: findMissingAccounts_(baseline, startRecords, records),
    accountsBefore: startRecords.length,
  };
}
