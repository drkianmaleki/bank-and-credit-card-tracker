/**
 * =============================================================================
 * Sync.js  -  Orchestrates a manual sync across every institution bridge
 * =============================================================================
 *
 * ENTRY POINTS
 *   runBridgeUpdate_()   the whole bridge update, with no dialog. Shared by:
 *     Finance > Update everything          (Menu.menuUpdateEverything: this,
 *                                           the merge question if accounts
 *                                           came back under a new id, then a
 *                                           Dashboard rebuild)
 *     Finance > Setup > Update from bridges (updateFromBridges: this alone)
 *   What an update SAYS is built in UpdateReport.js from the report object
 *   this returns; what changed in the list of accounts is found by
 *   AccountChecks.js.
 *
 * MULTI-BRIDGE MODEL
 *   SimpleFIN caps one account at roughly 25 linked institutions, so this
 *   project supports any number of "institution bridges" (one SimpleFIN account
 *   each). A sync walks EVERY bridge and merges the results into a single
 *   normalized payload, which the downstream modules consume unchanged -
 *   syncAccounts_(), appendBalanceSnapshots_() and syncTransactions_() all take
 *   a flat array and neither know nor care which bridge a record came from.
 *
 * FAILURE ISOLATION
 *   One unreachable bridge must not block the others. Each bridge is fetched in
 *   its own try/catch; failures are collected and reported per bridge. Sync only
 *   throws if EVERY bridge failed (in which case there is nothing to write).
 *   This is safe because sync never deletes rows - a missing bridge simply means
 *   its accounts are not refreshed this run.
 *
 * RETIRED IDS
 *   A bridge may keep sending an account id that a merge retired. Every fetch
 *   passes through RetiredIds.js, which takes those out of what the bridges
 *   returned (the exact rule is in that file). The record is loaded BEFORE the
 *   bridges are contacted, so a damaged record stops the update before any
 *   network call or write. The manual update and the monthly job both reach it
 *   through fetchAndNormalizeSimpleFin_(), so neither can forget it.
 *
 * ACCOUNT_ID COLLISIONS
 *   Every tab joins on account_id (Balance, Transaction, Dashboard, the Plots
 *   colour map). SimpleFIN ids are assigned per bridge, so in principle two
 *   bridges could hand out the same id - which would silently merge two
 *   different accounts' history. The merge step detects this, SKIPS the second
 *   occurrence, and reports it loudly rather than corrupting history.
 * =============================================================================
 */

/**
 * Finance > Setup > Update from bridges: the bridges only, no Dashboard rebuild.
 * The everyday action is Finance > Update everything, which runs the same
 * update and then rebuilds the Dashboard.
 */
function updateFromBridges() {
  const ui = SpreadsheetApp.getUi();
  try {
    const res = runBridgeUpdate_('Update from bridges');
    ui.alert('Update from bridges complete', withAccountsLayoutNote_(res.summary), ui.ButtonSet.OK);
  } catch (e) {
    log_('Sync failed: ' + (e && e.message ? e.message : e));
    ui.alert(
      'Update from bridges failed',
      withAccountsLayoutNote_(String(e && e.message ? e.message : e)),
      ui.ButtonSet.OK
    );
  }
}

/**
 * One full bridge update, with NO dialog: assigns missing manual ids, fetches
 * every bridge, writes Accounts (with bridge_status for every row), Balance and
 * Transaction, and works out what there is to say: which accounts were not
 * updated, and what changed in the LIST of accounts (AccountChecks.js). Shared
 * by "Update everything" and "Update from bridges" so the two can never drift
 * apart.
 *
 * It never merges anything. Pairs of "same account, new id" are only FOUND
 * here; merging needs a Yes and a Dashboard rebuild, so it belongs to "Update
 * everything" (Menu.js).
 *
 * The bridges' own error messages are logged (fetchAndNormalizeSimpleFin_) but
 * not shown: why an account stopped updating does not change what to do about
 * it. What matters is WHICH accounts.
 *
 * THE REPORT OBJECT  (everything the pop-up and the log are built from)
 *   notUpdated      readNotUpdatedAccounts_()
 *   check           classifyAccounts_(): totals, pairs, unnamed (new) accounts
 *   renamed         accounts the institution renamed, seen during this sync
 *   missing         rows that were on the tab before and are gone
 *   accountsBefore  how many accounts the tab had when this run started
 *   bridgeResults, collisions, idsAssigned, counts
 *   retired         what RetiredIds.js did: {ignored, warnings, created, restored,
 *                   lines}; warnings are also written to the Update log tab
 *   merge           null here; set by "Update everything" after its question
 *   dashboard       null here; set by "Update everything" after the rebuild
 *
 * @param {string=} toastTitle Title for the "contacting..." toast.
 * @return {{summary: string, details: string, notUpdated: !Object, report: !Object}}
 *     `summary` is the pop-up text (UpdateReport.formatUpdateShort_), `details`
 *     the longer text that goes to the log.
 * @throws {Error} If no bridge is configured, or if every bridge failed.
 */
function runBridgeUpdate_(toastTitle) {
  try {
    return runBridgeUpdateSteps_(toastTitle);
  } catch (e) {
    // Written down as well as shown: a dialog is gone once it is closed, and
    // Google keeps run logs for only 7 days. Never throws (UpdateLog.js).
    recordUpdateLog_('manual', 'error', [String(e && e.message ? e.message : e)], new Date());
    throw e;
  }
}

/**
 * The steps of runBridgeUpdate_(), which only adds the Update log entry for an
 * error. See there for what it does and returns.
 * @param {string=} toastTitle
 * @return {{summary: string, details: string, notUpdated: !Object, report: !Object}}
 */
function runBridgeUpdateSteps_(toastTitle) {
  // Every tab this update writes must be there BEFORE anything is written. A
  // missing Balance or Transaction tab would otherwise be found only after the
  // Accounts tab had already been updated.
  [CONFIG.TABS.ACCOUNTS, CONFIG.TABS.BALANCE, CONFIG.TABS.TRANSACTION].forEach(function (tab) {
    getSheet_(tab);
  });
  // A tab emptied completely - header row too - passes the layout check ("nothing
  // to move"). The update would then write its rows into it and refuse to read
  // them back, leaving a half-finished run. Refuse before anything is written.
  if (getSheet_(CONFIG.TABS.ACCOUNTS).getLastRow() < CONFIG.SETTINGS.HEADER_ROW) {
    throw new Error(
      'The Accounts tab is empty - not even its header row. Nothing was changed. ' +
        'Bring it back with File > Version history, then run the update again.'
    );
  }

  const idRes = ensureAccountIds_();

  // The tab BEFORE this run writes anything, and what the last update left
  // behind: a row that went missing in between, or that this update loses
  // itself, is noticed (AccountChecks.findMissingAccounts_).
  const startRecords = readAccountRecords_(new Date());
  const baseline = readAccountsBaseline_();

  const startDate = transactionFetchStartDate_();

  toast_('Contacting your institution bridges...', toastTitle || 'Update from bridges');
  const fetched = fetchAndNormalizeSimpleFin_(startDate);
  const norm = fetched.norm;
  const now = new Date();
  const retired = fetched.retired || { ignored: [], warnings: [], created: false, restored: false, lines: 0 };
  recordUpdateLog_('manual', 'warning', retired.warnings, now);

  const accRes = syncAccounts_(norm.accounts);
  const balRes = appendBalanceSnapshots_(norm.accounts, now);
  const txRes = syncTransactions_(norm.transactions, now);

  // Read back from the Accounts tab AFTER the sync: that also catches accounts
  // no bridge returned at all (see Freshness.readNotUpdatedAccounts_).
  const notUpdated = readNotUpdatedAccounts_(now);

  const list = checkAccountList_(startRecords, baseline, accRes.renamed, now);
  const report = {
    notUpdated: notUpdated,
    check: list.check,
    renamed: list.renamed,
    missing: list.missing,
    accountsBefore: list.accountsBefore,
    bridgeResults: fetched.bridgeResults,
    collisions: fetched.collisions,
    retired: retired,
    idsAssigned: idRes.assigned,
    counts: { accounts: accRes, balance: balRes, transactions: txRes },
    merge: null,
    dashboard: null,
  };
  // Reported once: from here on, the tab as it is now is the reference.
  writeAccountsBaseline_(list.records, now);

  const details = formatUpdateDetails_(report);
  log_('Bridge update complete. ' + details.replace(/\n/g, ' | '));
  return {
    summary: formatUpdateShort_(report),
    details: details,
    notUpdated: notUpdated,
    report: report,
  };
}

/**
 * Earliest transaction date to request from a bridge.
 *
 * Uses CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS (45), NOT the archiving retention
 * window. SimpleFIN warns when a request spans more than 45 days and may cap it
 * in future; a 2-month retention window would ask for ~61. Single source of
 * truth for both the manual sync and the monthly job.
 *
 * @return {!Date}
 */
function transactionFetchStartDate_() {
  const d = new Date();
  d.setDate(d.getDate() - CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS);
  return d;
}

/**
 * Fetches and normalizes data from EVERY configured institution bridge, merging
 * the results. Used by both the manual sync and the monthly maintenance job.
 *
 * @param {Date=} startDate Earliest transaction date to request.
 * @return {{
 *   norm: {accounts: !Array<!Object>, transactions: !Array<!Object>},
 *   errors: !Array<!Object>,
 *   bridgeResults: !Array<{id: string, host: string, ok: boolean, accounts: number, error: string}>,
 *   collisions: !Array<{account_id: string, account_name: string, keptBridge: string, skippedBridge: string}>,
 *   retired: {ignored: !Array<!Object>, warnings: !Array<string>, created: boolean, restored: boolean, lines: number}
 * }}
 * @throws {Error} If no bridge is configured, if every bridge failed, or if the
 *     Retired ids record cannot be trusted (its error has retiredIdsStop set).
 */
function fetchAndNormalizeSimpleFin_(startDate) {
  const bridges = listBridges_();
  if (!bridges.length) {
    throw new Error(
      'No institution bridge configured. Run Finance > Setup > Add institution bridge first.'
    );
  }

  // The record of retired ids first: if it cannot be trusted this throws, and
  // nothing has been fetched or written yet.
  const retiredRecord = loadRetiredIds_(new Date());

  const accounts = [];
  const transactions = [];
  const errors = [];
  const bridgeResults = [];
  const collisions = [];
  const ownerByAccountId = {}; // account_id -> bridge id that claimed it first

  bridges.forEach(function (b) {
    try {
      const data = fetchSimpleFinDataForBridge_(b.id, startDate);

      const bridgeErrs = data.errors || data.errlist || [];
      if (bridgeErrs.length) {
        log_(
          'Bridge ' + b.id + ' (' + b.host + ') reported errors: ' + JSON.stringify(bridgeErrs)
        );
        bridgeErrs.forEach(function (err) {
          errors.push({ bridge: b.id, host: b.host, error: err });
        });
      }

      const norm = normalizeSimpleFin_(data);

      // Merge accounts, skipping any account_id already claimed by another bridge.
      const keptIds = {};
      norm.accounts.forEach(function (a) {
        const owner = ownerByAccountId[a.account_id];
        if (owner && owner !== b.id) {
          collisions.push({
            account_id: a.account_id,
            account_name: a.account_name,
            keptBridge: owner,
            skippedBridge: b.id,
          });
          return;
        }
        ownerByAccountId[a.account_id] = b.id;
        keptIds[a.account_id] = true;
        accounts.push(a);
      });

      // Only carry transactions whose account actually made it into the merge.
      norm.transactions.forEach(function (t) {
        if (keptIds[t.account_id]) transactions.push(t);
      });

      updateBridgeStats_(b.id, norm.accounts.length);
      bridgeResults.push({
        id: b.id,
        host: b.host,
        ok: true,
        accounts: norm.accounts.length,
        error: '',
      });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      log_('Bridge ' + b.id + ' (' + b.host + ') failed: ' + msg);
      bridgeResults.push({ id: b.id, host: b.host, ok: false, accounts: 0, error: msg });
    }
  });

  const okResults = bridgeResults.filter(function (r) {
    return r.ok;
  });
  if (!okResults.length) {
    throw new Error(
      'All ' + bridges.length + ' institution bridge(s) failed. Nothing was written.\n\n' +
        formatBridgeResults_(bridgeResults)
    );
  }

  if (collisions.length) {
    log_('Account id collisions across bridges: ' + JSON.stringify(collisions));
  }

  // Retired ids the bridges still send are taken out here (RetiredIds.js).
  const applied = applyRetiredIds_(retiredRecord, accounts, transactions, new Date());

  return {
    norm: { accounts: applied.accounts, transactions: applied.transactions },
    errors: errors,
    bridgeResults: bridgeResults,
    collisions: collisions,
    retired: applied.retired,
  };
}
