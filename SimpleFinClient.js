/**
 * =============================================================================
 * SimpleFinClient.js  -  Institution bridges: credential storage & HTTP access
 * =============================================================================
 *
 * PURPOSE
 *   Owns everything related to talking to SimpleFIN:
 *     - The INSTITUTION BRIDGE REGISTRY (add / remove / list / test).
 *     - Securely storing and reading each bridge's "access URL" credential.
 *     - Fetching accounts + transactions for one bridge via UrlFetchApp.
 *
 * WHAT IS AN "INSTITUTION BRIDGE"?
 *   One SimpleFIN account. SimpleFIN caps a single account at roughly 25 linked
 *   institutions (banks, credit cards, loans, brokerages, retirement plans), so
 *   a household past that limit needs a second SimpleFIN account. Each one is a
 *   bridge here, identified by a short id ('b1', 'b2', ...). Sync reads EVERY
 *   bridge and merges the results; see Sync.fetchAndNormalizeSimpleFin_().
 *
 * SECURITY MODEL  (see ARCHITECTURE.md "Security")
 *   A SimpleFIN access URL looks like https://user:pass@bridge.../ and IS the
 *   credential. It is READ-ONLY (cannot move money) and REVOCABLE (regenerate
 *   if leaked). It is stored ONLY in Script Properties (server-side in Google).
 *   It must never be written to a code file, a sheet cell, a log line, or any
 *   file in the cloud-synced workspace.
 *
 *   Storage is split so that no single property holds every credential:
 *     CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES  -> metadata only (safe to display)
 *     SIMPLEFIN_URL_<id>                  -> one credential per key
 *   Only getBridgeUrl_() ever reads a credential, one bridge at a time.
 *
 * MENU ENTRY POINTS (must NOT end in underscore - Apps Script cannot call
 * trailing-underscore functions from a menu item):
 *   addInstitutionBridge, removeInstitutionBridge, checkInstitutionBridges
 * =============================================================================
 */

// -----------------------------------------------------------------------------
// Bridge registry
// -----------------------------------------------------------------------------

/**
 * Returns the Script Property key holding one bridge's access URL.
 * @param {string} id Bridge id, e.g. 'b1'.
 * @return {string}
 */
function bridgeUrlKey_(id) {
  return CONFIG.PROP_KEYS.SIMPLEFIN_URL_PREFIX + id;
}

/**
 * Extracts the host from an access URL, dropping any embedded credentials.
 * Safe to display and log: "https://user:pass@bridge.simplefin.org/x" ->
 * "bridge.simplefin.org".
 * @param {string} url
 * @return {string}
 */
function bridgeHostFromUrl_(url) {
  const match = String(url || '').match(/^https:\/\/(?:[^@/]+@)?([^/:?#]+)/i);
  return match ? match[1] : 'unknown-host';
}

/**
 * Lists all configured bridges (metadata only, never URLs). Performs the
 * one-time migration from the legacy single-URL property on first call.
 * @return {!Array<!Object>} Bridge metadata objects, in insertion order.
 */
function listBridges_() {
  migrateLegacyBridge_();
  const raw = PropertiesService.getScriptProperties().getProperty(
    CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES
  );
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    log_('Bridge registry is not valid JSON; treating as empty. ' + (e && e.message ? e.message : e));
    return [];
  }
}

/**
 * Persists the bridge metadata list.
 * @param {!Array<!Object>} bridges
 */
function saveBridges_(bridges) {
  PropertiesService.getScriptProperties().setProperty(
    CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES,
    JSON.stringify(bridges || [])
  );
}

/**
 * Reads one bridge's access URL. The ONLY function that touches a credential.
 * @param {string} id Bridge id.
 * @return {string} The access URL.
 * @throws {Error} If the bridge has no stored URL.
 */
function getBridgeUrl_(id) {
  const url = PropertiesService.getScriptProperties().getProperty(bridgeUrlKey_(id));
  if (!url) {
    throw new Error(
      'Bridge ' + id + ' has no stored URL. Remove it and re-add via ' +
        'Finance > Setup > Add institution bridge.'
    );
  }
  return url;
}

/**
 * Picks the next unused bridge id ('b1', 'b2', ...).
 * @param {!Array<!Object>} bridges
 * @return {string}
 */
function nextBridgeId_(bridges) {
  let max = 0;
  (bridges || []).forEach(function (b) {
    const n = parseInt(String(b.id || '').replace(/^b/, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return 'b' + (max + 1);
}

/**
 * One-time migration: copies the legacy single SIMPLEFIN_ACCESS_URL property
 * into bridge 'b1' so the user never has to re-paste it.
 *
 * The legacy property is intentionally LEFT IN PLACE. If this code is ever
 * reverted to a pre-multi-bridge version, that older code still finds its
 * credential and keeps working. Delete it later via clearLegacySimpleFinUrl().
 *
 * @return {boolean} True if a migration happened on this call.
 */
function migrateLegacyBridge_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES)) return false;

  const legacyUrl = props.getProperty(CONFIG.PROP_KEYS.SIMPLEFIN_ACCESS_URL);
  if (!legacyUrl) return false;

  const id = 'b1';
  const host = bridgeHostFromUrl_(legacyUrl);
  props.setProperty(bridgeUrlKey_(id), legacyUrl);
  props.setProperty(
    CONFIG.PROP_KEYS.SIMPLEFIN_BRIDGES,
    JSON.stringify([{ id: id, host: host, added: new Date().toISOString(), accounts: '', lastOk: '' }])
  );
  log_('Migrated legacy bank connection to institution bridge ' + id + ' (' + host + ').');
  return true;
}

/**
 * Registers a new institution bridge.
 * @param {string} url SimpleFIN access URL (https, may embed credentials).
 * @return {!Object} The new bridge metadata.
 * @throws {Error} If the URL is malformed or already registered.
 */
function addBridge_(url) {
  const clean = String(url || '').trim();
  if (!/^https:\/\/.+/i.test(clean)) {
    throw new Error('That does not look like an https URL. Nothing was saved.');
  }

  const bridges = listBridges_();

  // Reject an exact duplicate so a double-paste cannot silently double-sync.
  const duplicate = bridges.filter(function (b) {
    try {
      return getBridgeUrl_(b.id) === clean;
    } catch (e) {
      return false;
    }
  })[0];
  if (duplicate) {
    throw new Error(
      'That URL is already registered as bridge ' + duplicate.id + ' (' + duplicate.host + ').'
    );
  }

  const id = nextBridgeId_(bridges);
  const host = bridgeHostFromUrl_(clean);
  PropertiesService.getScriptProperties().setProperty(bridgeUrlKey_(id), clean);

  const meta = { id: id, host: host, added: new Date().toISOString(), accounts: '', lastOk: '' };
  bridges.push(meta);
  saveBridges_(bridges);
  log_('Added institution bridge ' + id + ' (' + host + ').');
  return meta;
}

/**
 * Forgets a bridge and deletes its stored credential.
 *
 * NOTE: Accounts rows sourced from this bridge are NOT deleted - sync never
 * removes rows. They simply stop updating (last_updated goes stale while
 * balance keeps its last known value). Uncheck `include` to drop them from the
 * Dashboard and Plots.
 *
 * @param {string} id Bridge id.
 * @return {{removed: string, host: string, remaining: number}}
 * @throws {Error} If no such bridge exists.
 */
function removeBridge_(id) {
  const bridges = listBridges_();
  const target = bridges.filter(function (b) {
    return b.id === id;
  })[0];
  if (!target) throw new Error('No institution bridge with id ' + id + '.');

  const kept = bridges.filter(function (b) {
    return b.id !== id;
  });
  PropertiesService.getScriptProperties().deleteProperty(bridgeUrlKey_(id));
  saveBridges_(kept);
  log_('Removed institution bridge ' + id + ' (' + target.host + ').');
  return { removed: id, host: target.host, remaining: kept.length };
}

/**
 * Records the outcome of a successful fetch against a bridge (account count and
 * a timestamp), so Check institution bridges can show useful history.
 * @param {string} id
 * @param {number} accountCount
 */
function updateBridgeStats_(id, accountCount) {
  const bridges = listBridges_();
  let changed = false;
  bridges.forEach(function (b) {
    if (b.id !== id) return;
    b.accounts = accountCount;
    b.lastOk = new Date().toISOString();
    changed = true;
  });
  if (changed) saveBridges_(bridges);
}

/**
 * Live-tests one bridge with a deliberately tiny request (one day of
 * transactions) so the check stays fast.
 * @param {string} id Bridge id.
 * @return {{id: string, host: string, ok: boolean, accounts: number, error: string}}
 */
function testBridge_(id) {
  const meta = listBridges_().filter(function (b) {
    return b.id === id;
  })[0];
  const host = meta ? meta.host : 'unknown-host';

  const since = new Date();
  since.setDate(since.getDate() - 1);

  try {
    const data = fetchSimpleFinDataForBridge_(id, since);
    const count = (data.accounts || []).length;
    updateBridgeStats_(id, count);
    return { id: id, host: host, ok: true, accounts: count, error: '' };
  } catch (e) {
    return {
      id: id,
      host: host,
      ok: false,
      accounts: 0,
      error: e && e.message ? e.message : String(e),
    };
  }
}

// -----------------------------------------------------------------------------
// Formatting helpers (metadata only - never render a credential)
// -----------------------------------------------------------------------------

/**
 * One-line label for a bridge, e.g. "b1  bridge.simplefin.org (25 accounts)".
 * @param {!Object} b Bridge metadata.
 * @return {string}
 */
function bridgeLabel_(b) {
  const count =
    b.accounts === '' || b.accounts === null || b.accounts === undefined ? '?' : b.accounts;
  return b.id + '  ' + b.host + ' (' + count + ' accounts)';
}

/**
 * Renders per-bridge sync results for an alert or email body.
 * @param {!Array<{id: string, host: string, ok: boolean, accounts: number, error: string}>} results
 * @return {string}
 */
function formatBridgeResults_(results) {
  if (!results || !results.length) return '  (none)';
  return results
    .map(function (r) {
      return r.ok
        ? '  OK      ' + r.id + ' ' + r.host + ' - ' + r.accounts + ' account(s)'
        : '  FAILED  ' + r.id + ' ' + r.host + ' - ' + r.error;
    })
    .join('\n');
}

/**
 * Renders account_id collisions between two bridges.
 *
 * Every tab in this project joins on account_id (Balance, Transaction,
 * Dashboard, the Plots colour map). If two SimpleFIN accounts ever hand out the
 * same id, history would silently merge, so the colliding row is SKIPPED and
 * reported instead.
 *
 * @param {!Array<{account_id: string, account_name: string, keptBridge: string, skippedBridge: string}>} collisions
 * @return {string}
 */
function formatBridgeCollisions_(collisions) {
  if (!collisions || !collisions.length) return '';
  return (
    'WARNING - duplicate account_id across bridges (skipped to protect history):\n' +
    collisions
      .map(function (c) {
        return (
          '  ' + c.account_id + ' "' + c.account_name + '" - kept from ' +
          c.keptBridge + ', skipped from ' + c.skippedBridge
        );
      })
      .join('\n')
  );
}

// -----------------------------------------------------------------------------
// Menu entry points
// -----------------------------------------------------------------------------

/**
 * Finance > Setup > Add institution bridge.
 * Prompts for a SimpleFIN access URL and stores it as a new bridge. Safe to run
 * repeatedly; each call adds one bridge and never replaces an existing one.
 */
function addInstitutionBridge() {
  const ui = SpreadsheetApp.getUi();
  const existing = listBridges_();

  const response = ui.prompt(
    'Add institution bridge',
    'Paste the SimpleFIN access URL for this SimpleFIN account (starts with https://).\n\n' +
      'It is stored privately in Script Properties, never in the sheet.\n' +
      'This ADDS a bridge - your existing ' + existing.length + ' bridge(s) are kept.',
    ui.ButtonSet.OK_CANCEL
  );

  if (response.getSelectedButton() !== ui.Button.OK) {
    toast_('Cancelled. No bridge added.');
    return;
  }

  try {
    const meta = addBridge_(response.getResponseText());
    const test = testBridge_(meta.id);
    const verdict = test.ok
      ? 'Connection OK - ' + test.accounts + ' account(s) visible.'
      : 'WARNING - the URL was saved but the test failed:\n' + test.error;
    ui.alert(
      'Institution bridge added',
      'Bridge ' + meta.id + ' (' + meta.host + ') added.\n' +
        'You now have ' + (existing.length + 1) + ' bridge(s).\n\n' +
        verdict +
        '\n\nRun Finance > Update everything to pull its accounts in.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert(
      'Add institution bridge failed',
      String(e && e.message ? e.message : e),
      ui.ButtonSet.OK
    );
  }
}

/**
 * Finance > Setup > Remove institution bridge.
 * Lists bridges, asks which to remove by number, then confirms.
 */
function removeInstitutionBridge() {
  const ui = SpreadsheetApp.getUi();
  const bridges = listBridges_();

  if (!bridges.length) {
    ui.alert('Remove institution bridge', 'No institution bridges are configured.', ui.ButtonSet.OK);
    return;
  }

  const listing = bridges
    .map(function (b, i) {
      return '  ' + (i + 1) + '. ' + bridgeLabel_(b);
    })
    .join('\n');

  const response = ui.prompt(
    'Remove institution bridge',
    'Configured bridges:\n\n' + listing +
      '\n\nEnter the NUMBER to remove (1-' + bridges.length + '):',
    ui.ButtonSet.OK_CANCEL
  );
  if (response.getSelectedButton() !== ui.Button.OK) {
    toast_('Cancelled. No bridge removed.');
    return;
  }

  const choice = parseInt(String(response.getResponseText() || '').trim(), 10);
  if (isNaN(choice) || choice < 1 || choice > bridges.length) {
    ui.alert(
      'Remove institution bridge',
      'That is not one of the listed numbers. Nothing was removed.',
      ui.ButtonSet.OK
    );
    return;
  }

  const target = bridges[choice - 1];
  const confirm = ui.alert(
    'Remove ' + target.host + '?',
    'This deletes the stored credential for bridge ' + target.id + '.\n\n' +
      'Your Accounts rows are NOT deleted - they simply stop updating. Uncheck ' +
      '`include` on them if you want them off the Dashboard and Plots.\n\n' +
      'Continue?',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) {
    toast_('Cancelled. No bridge removed.');
    return;
  }

  try {
    const res = removeBridge_(target.id);
    ui.alert(
      'Institution bridge removed',
      'Removed ' + res.removed + ' (' + res.host + '). ' + res.remaining + ' bridge(s) remain.\n\n' +
        'Accounts rows from this bridge will stop updating but keep their last ' +
        'known balance and full history.',
      ui.ButtonSet.OK
    );
  } catch (e) {
    ui.alert(
      'Remove institution bridge failed',
      String(e && e.message ? e.message : e),
      ui.ButtonSet.OK
    );
  }
}

/**
 * Finance > Setup > Check institution bridges.
 * Live-tests every bridge and reports host, account count, and OK/FAILED.
 * Shows metadata only - no credential is ever displayed.
 */
function checkInstitutionBridges() {
  const ui = SpreadsheetApp.getUi();
  const bridges = listBridges_();

  if (!bridges.length) {
    ui.alert(
      'Check institution bridges',
      'No institution bridges configured.\n\nUse Finance > Setup > Add institution bridge.',
      ui.ButtonSet.OK
    );
    return;
  }

  const results = bridges.map(function (b) {
    return testBridge_(b.id);
  });
  const okCount = results.filter(function (r) {
    return r.ok;
  }).length;
  const totalAccounts = results.reduce(function (sum, r) {
    return sum + (r.ok ? r.accounts : 0);
  }, 0);

  ui.alert(
    'Institution bridges',
    okCount + ' of ' + results.length + ' bridge(s) OK, ' + totalAccounts + ' account(s) total.\n\n' +
      formatBridgeResults_(results),
    ui.ButtonSet.OK
  );
}

/**
 * Deletes the LEGACY single-URL property kept for rollback after the
 * multi-bridge migration. Not in the menu - run from the script editor once you
 * are confident you will not revert to the old code.
 */
function clearLegacySimpleFinUrl() {
  const ui = SpreadsheetApp.getUi();
  const confirm = ui.alert(
    'Clear legacy bank connection URL?',
    'This deletes the pre-migration SIMPLEFIN_ACCESS_URL property. Your ' +
      'institution bridges are unaffected. Only do this once you are sure you ' +
      'will not revert to the older single-connection code.',
    ui.ButtonSet.YES_NO
  );
  if (confirm !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().deleteProperty(CONFIG.PROP_KEYS.SIMPLEFIN_ACCESS_URL);
  toast_('Legacy bank connection URL cleared.');
}

// -----------------------------------------------------------------------------
// HTTP
// -----------------------------------------------------------------------------

/**
 * Fetches raw account + transaction data for ONE bridge.
 * @param {string} bridgeId Bridge id, e.g. 'b1'.
 * @param {Date=} startDate Optional earliest transaction date to request.
 * @return {!Object} Parsed SimpleFIN response.
 */
function fetchSimpleFinDataForBridge_(bridgeId, startDate) {
  return fetchSimpleFinFromUrl_(getBridgeUrl_(bridgeId), startDate);
}

/**
 * Fetches raw account + transaction data from SimpleFIN's /accounts endpoint.
 *
 * The access URL looks like https://user:pass@host/path. UrlFetchApp does not
 * reliably honor credentials embedded in the URL, so we split them out and send
 * an explicit HTTP Basic Authorization header.
 *
 * @param {string} accessUrl The bridge's access URL (credential).
 * @param {Date=} startDate Optional earliest transaction date to request
 *     (passed as ?start-date=UNIX_SECONDS). Pending transactions are included.
 * @return {!Object} Parsed SimpleFIN response ({ accounts: [...], errors|errlist }).
 * @throws {Error} On non-200 responses (message is safe to show; contains no URL).
 */
function fetchSimpleFinFromUrl_(accessUrl, startDate) {
  let base = accessUrl;
  const options = { method: 'get', muteHttpExceptions: true, headers: {} };
  const creds = accessUrl.match(/^https:\/\/([^:@/]+):([^@/]+)@(.+)$/);
  if (creds) {
    const user = creds[1];
    const pass = creds[2];
    base = 'https://' + creds[3];
    options.headers.Authorization = 'Basic ' + Utilities.base64Encode(user + ':' + pass);
  }
  base = base.replace(/\/+$/, ''); // strip trailing slash(es)

  let url = base + '/accounts?pending=1';
  if (startDate instanceof Date) {
    url += '&start-date=' + Math.floor(startDate.getTime() / 1000);
  }

  const resp = UrlFetchApp.fetch(url, options);
  const code = resp.getResponseCode();
  if (code !== 200) {
    // Do not include the URL (it carries credentials) in the error.
    throw new Error(
      'SimpleFIN request failed (HTTP ' + code + '). ' + resp.getContentText().slice(0, 300)
    );
  }
  return JSON.parse(resp.getContentText());
}

/**
 * Normalizes a raw SimpleFIN response into flat account and transaction records
 * keyed to our sheet schema.
 * @param {!Object} data Parsed SimpleFIN response.
 * @return {{accounts: !Array<!Object>, transactions: !Array<!Object>}}
 */
function normalizeSimpleFin_(data) {
  const accounts = [];
  const transactions = [];

  (data.accounts || []).forEach(function (acc) {
    const org = acc.org || acc.connection || {};
    accounts.push({
      account_id: String(acc.id),
      account_name: acc.name || '',
      balance: toNumber_(acc.balance),
      credit_limit: extractCreditLimit_(acc),
      institution: org.name || org.domain || '',
      // NO fallback to "now" when the bridge sends no balance-date. Stamping
      // today's date on undated data would make a dead account look freshly
      // updated - the one thing Freshness.js exists to catch. Blank means
      // "unknown", which is treated as NOT updated.
      last_updated: acc['balance-date'] ? new Date(acc['balance-date'] * 1000) : '',
    });

    (acc.transactions || []).forEach(function (tx) {
      transactions.push({
        transaction_id: String(tx.id),
        account_id: String(acc.id),
        account_name: acc.name || '',
        posted: simpleFinTransactionDate_(tx),
        amount: toNumber_(tx.amount),
        description: tx.description || '',
        payee: tx.payee || '',
        memo: tx.memo || '',
        pending: tx.pending === true,
      });
    });
  });

  return { accounts: accounts, transactions: transactions };
}

/**
 * Best date SimpleFIN gives for one transaction.
 *
 * A pending transaction may arrive with posted = 0. Its `transacted_at` (when it
 * happened) is the next best thing. If neither is present the result is blank,
 * and TransactionsSync fills in the day the row was first seen - so every row
 * ends up dated and can be archived.
 *
 * @param {!Object} tx Raw SimpleFIN transaction.
 * @return {!Date|string} A Date, or '' when SimpleFIN sent no usable date.
 */
function simpleFinTransactionDate_(tx) {
  if (tx.posted) return new Date(tx.posted * 1000);
  if (tx.transacted_at) return new Date(tx.transacted_at * 1000);
  return '';
}

/**
 * Extracts credit limit from a SimpleFIN account object when the bridge provides it.
 * @param {!Object} acc Raw SimpleFIN account.
 * @return {number|string} Credit limit or '' if not available.
 */
function extractCreditLimit_(acc) {
  if (acc['credit-limit'] !== undefined && acc['credit-limit'] !== null && acc['credit-limit'] !== '') {
    return toNumber_(acc['credit-limit']);
  }
  if (acc.credit_limit !== undefined && acc.credit_limit !== null && acc.credit_limit !== '') {
    return toNumber_(acc.credit_limit);
  }
  if (acc.extra) {
    try {
      const extra = typeof acc.extra === 'string' ? JSON.parse(acc.extra) : acc.extra;
      if (extra && extra['credit-limit'] !== undefined) return toNumber_(extra['credit-limit']);
      if (extra && extra.credit_limit !== undefined) return toNumber_(extra.credit_limit);
    } catch (e) {
      // ignore malformed extra
    }
  }
  return '';
}
