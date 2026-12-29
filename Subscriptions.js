/**
 * =============================================================================
 * Subscriptions.js  -  Manual subscription tab helpers
 * =============================================================================
 *
 * PURPOSE
 *   The Subscriptions tab is fully manual — you type rows directly in the sheet.
 *   This module only provides helpers used by setupSchema (e.g. building the
 *   account_name dropdown from the Accounts tab). There is no menu action and no
 *   auto-detection from transactions.
 *
 * SCHEMA (Subscriptions tab, all manual)
 *   subscription | account_name | amount | frequency | cost |
 *   last_charged | next_expected | status | sub_notes
 * =============================================================================
 */

/**
 * Returns sorted, de-duplicated account names from the Accounts tab (for the
 * account_name dropdown on Subscriptions).
 * @return {!Array<string>}
 */
function getAccountNameList_() {
  const loaded = readIncludedAccounts_();
  const seen = {};
  const list = [];
  loaded.accounts.forEach(function (acc) {
    const name = String(acc.account_name || '').trim();
    if (name && !seen[name]) {
      seen[name] = true;
      list.push(name);
    }
  });
  list.sort();
  return list;
}
