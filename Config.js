/**
 * =============================================================================
 * Config.js  -  Single source of truth for configuration & schema
 * =============================================================================
 *
 * PURPOSE
 *   Centralizes every constant used by the Household Finance project: tab names,
 *   Script Property keys, tunable settings, the ordered Accounts column map
 *   (with auto-vs-manual flags), the header layouts for the data tabs, and the
 *   layout of the special `Config` TAB (dropdown lists + color palette).
 *
 * WHY THIS EXISTS
 *   A future maintainer (human or chatbot) should be able to read this one file
 *   and understand the entire data layout without opening the spreadsheet.
 *
 * IMPORTANT
 *   In Google Apps Script every file shares one global scope, so `CONFIG`
 *   defined here is visible to all other .gs/.js files in the project.
 *
 *   Do not confuse:
 *     - Config.js       -> THIS file: code-level constants.
 *     - the "Config" TAB -> a sheet inside Finance 7.0 that the user edits to
 *                           control dropdowns and colors (read by ConfigSheet.js).
 * =============================================================================
 */

/**
 * Global, immutable configuration object for the whole project.
 * @const {!Object}
 */
const CONFIG = {
  /** The spreadsheet this script is bound to (Finance 7.0). A placeholder in this public copy. */
  MAIN_SPREADSHEET_ID: 'EXAMPLE-SPREADSHEET-ID-000000000000000000000',

  /** Tab (sheet) names inside Finance 7.0. Keep EXACTLY matching the labels. */
  TABS: {
    DASHBOARD: 'Dashboard',
    CONFIG: 'Config',
    PLOTS: 'Plots',
    ACCOUNTS: 'Accounts',
    BALANCE: 'Balance',
    TRANSACTION: 'Transaction',
    SUBSCRIPTIONS: 'Subscriptions',
    OLD_DASHBOARD_REFERENCE: 'Old Dashboard - reference for Cursor',
    /**
     * The account ids that were retired by a merge, and the ids that replaced
     * them. Visible, protected against accidents, backed up. RetiredIds.js.
     */
    RETIRED_IDS: 'Retired ids',
    /** Warnings and errors from every update, manual and monthly. UpdateLog.js. */
    UPDATE_LOG: 'Update log',
  },

  /**
   * Keys used with PropertiesService.getScriptProperties().
   * SECURITY: the SimpleFIN access URL is a credential and lives ONLY here,
   * never in code files, sheet cells, logs, or the cloud-synced workspace.
   */
  PROP_KEYS: {
    SIMPLEFIN_ACCESS_URL: 'SIMPLEFIN_ACCESS_URL',
    /** JSON array of bridge metadata. NEVER contains access URLs. */
    SIMPLEFIN_BRIDGES: 'SIMPLEFIN_BRIDGES',
    /** Prefix for per-bridge credential keys: SIMPLEFIN_URL_b1, _b2, ... */
    SIMPLEFIN_URL_PREFIX: 'SIMPLEFIN_URL_',
    ARCHIVE_SPREADSHEET_ID: 'ARCHIVE_SPREADSHEET_ID',
    BALANCE_ARCHIVE_SPREADSHEET_ID: 'BALANCE_ARCHIVE_SPREADSHEET_ID',
    /**
     * Which accounts were on the Accounts tab when the last update finished:
     * account ids and display names only - no balances, nothing secret. Lets
     * the next update notice a row that has disappeared. Stored in pieces
     * (ACCOUNTS_BASELINE = how many, ACCOUNTS_BASELINE_0, _1, ...) because one
     * Script Property holds at most 9 KB. See AccountChecks.js.
     */
    ACCOUNTS_BASELINE: 'ACCOUNTS_BASELINE',
    /**
     * A copy of the Retired ids tab, in pieces like ACCOUNTS_BASELINE
     * (RETIRED_IDS_BACKUP = how many, RETIRED_IDS_BACKUP_0, _1, ...). If the
     * tab is deleted, it is rebuilt from this. See RetiredIds.js.
     */
    RETIRED_IDS_BACKUP: 'RETIRED_IDS_BACKUP',
    /**
     * Set once the Retired ids tab has existed. From then on a missing tab
     * with no usable backup STOPS the update instead of starting a new, empty
     * record.
     */
    RETIRED_IDS_INIT: 'RETIRED_IDS_INIT',
    /**
     * Set while the Retired ids tab is being made (the tab is inserted first and
     * filled second) and removed once it holds its lines. An EMPTY tab with this
     * note is a run that was cut short in between; it is filled again. An empty
     * tab without it is left alone (the update stops), as before.
     */
    RETIRED_IDS_BUILDING: 'RETIRED_IDS_BUILDING',
  },

  /** Business rules / tunables. Any of these may be fine-tuned later. */
  SETTINGS: {
    /** Transactions strictly older than this many months are archived. */
    TRANSACTION_RETENTION_MONTHS: 2,
    /**
     * How far back each bridge request reaches for transactions, in DAYS.
     * Separate from TRANSACTION_RETENTION_MONTHS on purpose: retention governs
     * how long rows are KEPT, this governs how far back the API is ASKED. Using
     * one constant for both made every request span ~61 days, over SimpleFIN's
     * 45-day guidance. Syncs run at least monthly, so 45-day windows overlap.
     */
    TRANSACTION_FETCH_DAYS: 45,
    /** Balance rows strictly older than this many months are archived. */
    BALANCE_RETENTION_MONTHS: 12,
    /**
     * Plots picks the balance on the first available day in this order per month
     * (e.g. 28th preferred, then 27th, then 29th). Other daily rows are ignored.
     */
    BALANCE_SNAPSHOT_DAYS: [28, 27, 29],
    /** Day-of-month for the automatic monthly maintenance trigger. */
    MONTHLY_JOB_TRIGGER_DAY: 28,
    /** Hour (0–23, spreadsheet timezone) for the monthly maintenance trigger. */
    MONTHLY_JOB_TRIGGER_HOUR: 8,
    /**
     * Recipient for the monthly maintenance report. Set explicitly so the
     * script does not need the userinfo.email OAuth scope: without it,
     * Session.getActiveUser() THROWS rather than returning blank, which
     * previously killed the whole run at the final reporting step.
     * Leave blank ('') to fall back to automatic lookup (needs that scope).
     */
    MONTHLY_JOB_EMAIL_TO: 'you@example.com',
    /** Send an email report after each monthly maintenance run. */
    MONTHLY_JOB_EMAIL_ENABLED: true,
    /** Opening line of the monthly email. */
    MONTHLY_JOB_EMAIL_GREETING: 'Hello Jude,',
    /** Prefix + zero-padding width for manually-added account ids. */
    MANUAL_ID_PREFIX: 'manual-',
    MANUAL_ID_PAD_WIDTH: 4,
    /** Row index (1-based) that holds header labels in the data tabs. */
    HEADER_ROW: 1,
    /**
     * Extra blank rows kept below the last Accounts data row for filters,
     * checkboxes, and new sync rows (avoids a 1000-row table from maxRows).
     */
    ACCOUNTS_TABLE_PADDING_ROWS: 50,
    /**
     * FRESHNESS RULE for bridge (SimpleFIN) accounts, in whole calendar days
     * (spreadsheet timezone).
     *
     * SimpleFIN stamps every balance with the date it last got real data from
     * the institution; sync stores it in Accounts.last_updated. A balance is
     * CURRENT when that date is today or at most this many days back. Anything
     * older - or with no date at all - is NOT UPDATED: the number in the sheet
     * is a leftover, and the account has to be checked by hand.
     *
     * 1 = "today or yesterday". The bridge refreshes about once a day, so data
     * stamped yesterday is as fresh as it gets; 0 would flag healthy accounts.
     *
     * This ONE rule drives the Dashboard "Bridge status" column, the Accounts
     * `bridge_status` column, the update dialogs, the monthly email's NOT
     * UPDATED list, and which accounts get a Balance snapshot. See Freshness.js.
     */
    BRIDGE_FRESH_DAYS: 1,
    /** The Update log keeps this many rows; older ones are removed. */
    UPDATE_LOG_MAX_ROWS: 500,
  },

  /**
   * Values shown in the Dashboard "Bridge status" column (far left) and in the
   * Accounts `bridge_status` column (M) - the same cell in both places.
   *   OK     : bridge account whose data is current. Deliberately EMPTY, so the
   *            column stays quiet when everything is fine.
   *   MANUAL : a manual-#### row. Never synced; you maintain it by hand.
   *   ERROR  : bridge account that is NOT updated (see BRIDGE_FRESH_DAYS). The
   *            Balance next to it cannot be trusted - open the account yourself.
   */
  BRIDGE_STATUS: {
    OK: '',
    MANUAL: 'M',
    ERROR: 'Error',
  },

  /**
   * Columns of the Retired ids tab, found by their NAME in row 1 (not by
   * position), so adding a column of your own to the right is harmless.
   * `old_id` is the one the update cannot work without.
   *   old_id        the id the bridges used to send for the account
   *   account       your name for the account
   *   new_id        the id that replaced it
   *   last_data_on  the last day the old id had data, yyyy-mm-dd. An old id is
   *                 ignored only while the bridges send nothing newer than this.
   *   retired_on    the day it was retired
   *   how           merge = written by the merge; manual = added by hand
   *   last_seen     the last day the bridges still sent it (and it was ignored)
   *   active        yes (or empty) = used. no = switched off: the id is treated
   *                 like any other. Switch off instead of deleting a line.
   *   note          anything you want to remember
   */
  RETIRED_IDS_COLUMNS: [
    'old_id', 'account', 'new_id', 'last_data_on', 'retired_on', 'how', 'last_seen', 'active', 'note',
  ],

  /** Columns of the Update log tab. */
  UPDATE_LOG_COLUMNS: ['when', 'run', 'level', 'message'],

  /**
   * The update report as files (Reports.js): a short and a full PDF, made by
   * "Update everything (report)" and by the monthly job, saved in a Reports
   * folder inside your Finance folder in Google Drive.
   */
  REPORTS: {
    /** Drive id of the Finance folder the Reports folder lives in. An identifier, not a credential. A placeholder here. */
    FOLDER_ID: 'EXAMPLE-DRIVE-FOLDER-ID-000000000',
    /** Made inside the Finance folder when it is not there. The newest pair lives here. */
    FOLDER_NAME: 'Reports',
    /** Inside Reports. Older pairs move to a folder per month (YYYY-MM) in here. Nothing is ever deleted. */
    ARCHIVE_NAME: 'Archive',
    /**
     * The monthly job makes its report files only if it has run for less than
     * this many minutes (Google stops a run at 6). Its email matters more.
     */
    MONTHLY_MAX_RUN_MINUTES: 4,
  },

  /**
   * The seven accounts the merge of 2 Dec 2026 moved to new ids. Written to
   * the Retired ids tab the first time the update runs (never again: after
   * that the tab, and its backup, are the record). Taken from the merge's log;
   * in this public copy the seven pairs are invented, of the same shape.
   */
  RETIRED_IDS_SEED: [
    { old_id: 'ACT-00000001-aaaa-4aaa-8aaa-000000000001', account: 'Daybreak 3907', new_id: 'ACT-00000001-bbbb-4bbb-8bbb-000000000001',
      last_data_on: '2026-11-27', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000002-aaaa-4aaa-8aaa-000000000002', account: 'FNBD cc (6471)', new_id: 'ACT-00000002-bbbb-4bbb-8bbb-000000000002',
      last_data_on: '2026-11-06', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000003-aaaa-4aaa-8aaa-000000000003', account: 'FNBD TrailPoints/Visa (7539)', new_id: 'ACT-00000003-bbbb-4bbb-8bbb-000000000003',
      last_data_on: '2026-11-06', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000004-aaaa-4aaa-8aaa-000000000004', account: 'HB - Jude - Checking', new_id: 'ACT-00000004-bbbb-4bbb-8bbb-000000000004',
      last_data_on: '2026-10-19', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000005-aaaa-4aaa-8aaa-000000000005', account: 'HB - Lorena - Checking', new_id: 'ACT-00000005-bbbb-4bbb-8bbb-000000000005',
      last_data_on: '2026-10-19', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000006-aaaa-4aaa-8aaa-000000000006', account: 'HB - Jude - Credit', new_id: 'ACT-00000006-bbbb-4bbb-8bbb-000000000006',
      last_data_on: '2026-10-19', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
    { old_id: 'ACT-00000007-aaaa-4aaa-8aaa-000000000007', account: 'HB - Lorena - Credit', new_id: 'ACT-00000007-bbbb-4bbb-8bbb-000000000007',
      last_data_on: '2026-10-19', retired_on: '2026-12-02', how: 'merge',
      note: 'recorded from the merge log of 2 Dec 2026' },
  ],

  /**
   * Opening sentences for the monthly email, used one per month in rotation.
   * Edit freely. Leave the list empty to send no sentence at all.
   */
  MONTHLY_EMAIL_LINES: [
    'Another month on the books. Knowing where things stand is half the work.',
    'Small, steady steps add up. Here is where things stand today.',
    'A clear picture makes the next decision easier. Here is the latest one.',
    'One more month tracked, and the long view keeps getting clearer.',
    'Good plans start with real numbers. Here are the ones for this month.',
    'Every month you look at this, future you says thank you.',
    'Progress is rarely loud. Mostly it looks like months like this one.',
    'The hard part is showing up every month, and you just did.',
    'Steady beats perfect. Here is the latest snapshot.',
    'A calm look at the numbers is a good way into the month ahead.',
    'Month by month, the plan is taking shape.',
    'Here is to a month with no surprises in the numbers.',
  ],

  /**
   * ACCOUNTS COLUMN MAP (ordered A -> O; order is intentional and must be kept).
   *
   * COLUMN ORDER IS LOAD-BEARING. Every function finds these columns by
   * POSITION, and account_id - the key every tab joins on - is the LAST one.
   * Never add, remove or reorder a column here without a matching one-time move
   * of the real sheet columns - see ensureAccountsLayout_() in AccountsSync.js,
   * which did exactly that when `bridge_status` was added at M. Editing this
   * list alone makes every row look id-less and relabels every account
   * "manual-####".
   *
   *   index  : 0-based column index (A = 0).
   *   letter : spreadsheet column letter (for humans).
   *   auto   : true  = the SimpleFIN sync MAY write this cell (for auto rows).
   *            false = MANUAL; the sync must never write it.
   *
   * ROWS also come in two kinds (independent of columns):
   *   - automatic rows: SimpleFIN accounts, keyed by SimpleFIN account_id.
   *   - manual rows:    non-SimpleFIN items (medical/rent/loans), keyed by an
   *                     auto-generated "manual-####" id. Sync never touches them,
   *                     so for manual rows even the "auto" columns (e.g. balance)
   *                     are entered by hand.
   *
   * bridge_status is the one column the script fills on EVERY row, manual rows
   * included ("M"). It has a single writer: writeAccountsBridgeStatus_().
   */
  ACCOUNTS_COLUMNS: [
    { key: 'account_note', index: 0, letter: 'A', auto: false },
    { key: 'nickname', index: 1, letter: 'B', auto: false },
    { key: 'type', index: 2, letter: 'C', auto: false }, // dropdown: Types
    { key: 'person', index: 3, letter: 'D', auto: false }, // dropdown: Persons
    { key: 'category', index: 4, letter: 'E', auto: false }, // dropdown: Categories
    { key: 'apr', index: 5, letter: 'F', auto: false }, // ALWAYS manual (percentage)
    { key: 'credit_limit', index: 6, letter: 'G', auto: true }, // from SimpleFIN when available; else manual
    { key: 'link', index: 7, letter: 'H', auto: false },
    { key: 'include', index: 8, letter: 'I', auto: false }, // checkbox: show in Dashboard/Plots
    { key: 'balance', index: 9, letter: 'J', auto: true },
    { key: 'institution', index: 10, letter: 'K', auto: true },
    { key: 'account_name', index: 11, letter: 'L', auto: true },
    { key: 'bridge_status', index: 12, letter: 'M', auto: true }, // '' current | 'M' manual | 'Error' not updated
    { key: 'last_updated', index: 13, letter: 'N', auto: true },
    { key: 'account_id', index: 14, letter: 'O', auto: true }, // join key
  ],

  /**
   * Header layouts for the append/rebuild data tabs. Order defines the columns
   * written by setupSchema (Schema.js) when a tab has no headers yet.
   */
  BALANCE_COLUMNS: ['date', 'account_id', 'account_name', 'balance'],

  // Transaction is fully automatic (everything pulled from SimpleFIN).
  TRANSACTION_COLUMNS: [
    'posted', // posted date; if SimpleFIN sends none (pending): when it happened, else first seen
    'nickname', // from Accounts.nickname, resolved at sync time
    'amount',
    'description',
    'payee',
    'memo',
    'pending',
    'account_id',
    'transaction_id', // unique de-dup key
  ],

  // Subscriptions tab: fully manual — type rows directly in the sheet.
  SUBSCRIPTIONS_COLUMNS: [
    'subscription', // service name
    'account_name', // which account it is charged to (dropdown from Accounts)
    'amount', // cost per charge
    'frequency', // dropdown: Weekly/Monthly/Quarterly/Yearly
    'cost', // your normalized cost (e.g. monthly equivalent) - manual
    'last_charged',
    'next_expected',
    'status', // dropdown: Active/Inactive/Cancelled/Trial
    'sub_notes',
  ],

  /**
   * Dashboard tab layout. Row 6 = headers, row 7+ = data.
   * Rows 1–3 above the table: Budget, Total Planned, Remaining (see SUMMARY).
   * Script does NOT apply cell colors — use your own conditional formatting.
   *
   * COLUMN ORDER IS LOAD-BEARING. A rebuild finds your manual entries (Min
   * payment, Statement Balance, Planned, Extra, Budget) by POSITION. Never add,
   * remove or reorder a column here without a matching one-time move of the
   * real sheet columns - see ensureDashboardLayout_() in Dashboard.js, which
   * did exactly that when "Bridge status" was added at the far left.
   */
  DASHBOARD: {
    HEADER_ROW: 6,
    DATA_START_ROW: 7,
    // Labels sit in the Balance column and values in the Planned column beside
    // it (H and I today). Keyed by column, not by number, so they follow the
    // table if it ever moves again.
    SUMMARY: {
      budget: { row: 1, labelColKey: 'balance', valueColKey: 'planned' }, // manual budget
      totalPlanned: { row: 2, labelColKey: 'balance', valueColKey: 'planned' }, // = SUM(Planned)
      remaining: { row: 3, labelColKey: 'balance', valueColKey: 'planned', budgetValueRow: 1, totalValueRow: 2 }, // = Budget - Total Planned
    },
    COLUMNS: [
      { key: 'bridge_status', header: 'Bridge status' }, // '' current | 'M' manual | 'Error' not updated
      { key: 'nickname', header: 'Nickname' },
      { key: 'person', header: 'Person' },
      { key: 'type', header: 'Type' },
      { key: 'limit_apr', header: 'limit (apr)' },
      { key: 'min_payment', header: 'Min payment' },
      { key: 'statement_balance', header: 'Statement Balance' },
      { key: 'balance', header: 'Balance' },
      { key: 'planned', header: 'Planned' },
      { key: 'institution', header: 'Institution' },
      { key: 'account_id', header: 'account_id' }, // hidden join key
      { key: 'account_note', header: 'Note' }, // from Accounts.account_note
      { key: 'extra', header: 'Extra' }, // manual; preserved on rebuild
    ],
  },

  /**
   * Layout of the special "Config" TAB — dropdown lists only (Types, Persons,
   * Categories, Frequency, Status). Coloring is handled by you via conditional
   * formatting; the script never reads or writes colors.
   */
  CONFIG_TAB: {
    LISTS: {
      Types: { col: 1, firstRow: 2 }, // A
      Persons: { col: 2, firstRow: 2 }, // B
      Categories: { col: 3, firstRow: 2 }, // C
      Frequency: { col: 4, firstRow: 2 }, // D
      Status: { col: 5, firstRow: 2 }, // E
    },
  },

  /**
   * Default values written into the Config tab for lists that don't exist yet
   * (see setupSchema -> seedConfigLists_). The user can edit them afterwards.
   */
  LIST_SEEDS: {
    Frequency: ['Weekly', 'Monthly', 'Quarterly', 'Yearly'],
    Status: ['Active', 'Inactive', 'Cancelled', 'Trial'],
  },

  /**
   * Declarative dropdown validations: apply list -> a specific tab column.
   *   tabKey : key into CONFIG.TABS.
   *   column : header key of the target column (resolved via colIndexForTab_).
   *   list   : key into CONFIG_TAB.LISTS.
   */
  DROPDOWN_VALIDATIONS: [
    { tabKey: 'ACCOUNTS', column: 'type', list: 'Types' },
    { tabKey: 'ACCOUNTS', column: 'person', list: 'Persons' },
    { tabKey: 'ACCOUNTS', column: 'category', list: 'Categories' },
    { tabKey: 'SUBSCRIPTIONS', column: 'account_name', source: 'accounts' },
    { tabKey: 'SUBSCRIPTIONS', column: 'frequency', list: 'Frequency' },
    { tabKey: 'SUBSCRIPTIONS', column: 'status', list: 'Status' },
  ],

  /** Data tabs that get a header-row filter (sort/filter menu on each column). */
  FILTERED_TABS: [
    { tabKey: 'ACCOUNTS', headerRow: 1, numCols: 15 },
    { tabKey: 'BALANCE', headerRow: 1, numCols: 4 },
    { tabKey: 'TRANSACTION', headerRow: 1, numCols: 9 },
    { tabKey: 'SUBSCRIPTIONS', headerRow: 1, numCols: 9 },
    { tabKey: 'DASHBOARD', headerRow: 6, numCols: 13 },
  ],

  /**
   * Plots tab layout:
   *   A  = label, B = checkbox, C = latest balance, D = id (hidden)
   *   E+ = helper table (from E1). Chart anchored per CHART below (row 1, col D).
   *   AN = hidden state, AO-AP = hidden colour map (see COLUMN BUDGET).
   *
   * COLUMN BUDGET
   *   The helper table is rebuilt on every "Show plot" and is 1 + N columns
   *   wide, where N is the number of selected series (capped by
   *   SELECTOR_MAX_ROWS). Starting at E, a full 28-series table reaches AG.
   *
   *   PRESERVE and COLOR_MAP must therefore live BEYOND AG. They originally sat
   *   at M and N-O, which the helper table physically overwrote as soon as 8
   *   accounts were selected - destroying the saved dimension and chart type.
   *   If you ever move HELPER.START_COL or raise SELECTOR_MAX_ROWS, move these
   *   too; writePlotsHelperTable_() throws rather than let them overlap again.
   */
  PLOTS: {
    SELECTOR_MAX_ROWS: 28,

    HELPER: {
      START_ROW: 1,
      START_COL: 5,
    },

    CHART: {
      ANCHOR_ROW: 1,
      ANCHOR_COL: 4,
    },

    DIMENSION: {
      ACCOUNTS: 'accounts',
      TYPE: 'type',
      PERSON: 'person',
      CATEGORY: 'category',
    },

    CHART_TYPE: {
      GROUPED: 'grouped',
      STACKED: 'stacked',
    },

    SELECTOR: {
      FIRST_ROW: 1,
      LABEL_COL: 1,
      CHECKBOX_COL: 2,
      BALANCE_COL: 3,
      ID_COL: 4,
    },

    /**
     * Hidden state (column AN = 40). Past AG, the far edge of a full-width
     * helper table — see COLUMN BUDGET above. Was column M, which the helper
     * table overwrote once 8 or more accounts were selected, losing the saved
     * dimension and chart type.
     */
    PRESERVE: {
      COL: 40,
      ROWS: {
        dimension: 1,
        chartType: 2,
        accountsChecked: 3,
        typesChecked: 4,
        personsChecked: 5,
        categoriesChecked: 6,
      },
    },

    /**
     * Hidden account_id → color map (columns AO–AP = 41–42). Also moved clear
     * of the helper table. Keeping this map intact is what gives an account the
     * SAME colour across replots; when it was wiped and immediately re-read,
     * colours were reassigned by selection order every time.
     */
    COLOR_MAP: {
      START_COL: 41,
      HEADER_ROW: 1,
      DATA_START_ROW: 2,
    },

    PALETTE: [
      '#4285F4',
      '#DB4437',
      '#F4B400',
      '#0F9D58',
      '#AB47BC',
      '#00ACC1',
      '#FF7043',
      '#9E9D24',
      '#5C6BC0',
      '#F06292',
      '#26A69A',
      '#FFA726',
      '#7E57C2',
      '#66BB6A',
      '#EF5350',
      '#29B6F6',
    ],

    MONTHS_COUNT: 12,
  },
};
