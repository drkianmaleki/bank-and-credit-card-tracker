# Household Finance - Architecture

> **Public copy.** This file comes from the private working repository of this
> project and is written for its owner. In the examples, the names of
> institutions and accounts, the ids, the last digits, the dates of bank-side
> incidents and the account counts are invented stand-ins for the real ones.
> The engineering events and decisions described, and their dates, are real.

This document lets any maintainer (human or AI) understand the whole system
without prior context. It describes the data model, the code layout, the sync
flow, and the security model.

## Overview

The system turns one Google Sheet, called **Finance 7.0** here, into a
household finance app.

- **Source of truth:** the spreadsheet itself.
- **Automation:** a bound Google Apps Script project (this repo), pushed with
  `clasp`. Code is split into small, single-responsibility files.
- **Data source:** [SimpleFIN](https://www.simplefin.org/) (read-only bank
  aggregation), pulled on demand and on a monthly schedule. **Any number of
  SimpleFIN accounts** are supported, each registered as an *institution bridge*
  (see below); one SimpleFIN account is capped at roughly 25 institutions.
- **Sync model:** **manual** via **Update everything** (bridges, then the
  Dashboard); plus a **monthly time-driven trigger** on day 28 for balance
  maintenance and archiving.
- **Freshness:** every bridge account is judged by the date SimpleFIN last got
  real data for it. One that was *not updated* is marked `Error` on the
  Dashboard and on the Accounts tab, and listed in the update dialog and the
  monthly email (see Freshness).
- **Clients:** Google Sheet + **Plot** menu for charts. Android AppSheet app is
  **deferred** (see Backlog).

## Menus

### Plot menu (charts)

```
Plot
  Show plot
  ─────────
  Grouped  > Accounts | Type | Person | Category
  Stacked  > Accounts | Type | Person | Category
```

Workflow: pick Grouped/Stacked + dimension → check items in A:B → **Show plot**.

Plots read Balance history using day **28** first, then **27**, then **29** per
month. Other daily rows are ignored. Missing snapshots show blank in the chart and
are listed in the completion alert.

### Plots column budget

The helper table starts at **E** and is `1 + N` columns wide, where `N` is the
number of selected series (capped at `SELECTOR_MAX_ROWS` = 28, so it can reach
**AG**). The hidden state therefore lives well clear of it:

| Columns | Contents |
| --- | --- |
| A–D | Selector: label, checkbox, balance, id (D hidden) |
| E … AG | Helper table, rebuilt on every *Show plot* |
| **AN** | Saved dimension, chart type, checked items per dimension |
| **AO–AP** | `account_id` → colour map |

These were originally at **M** and **N–O**, which the helper table overwrote once
8 or more accounts were selected. Two consequences: the saved dimension and chart
type were destroyed, and `updatePlotsColorMap_()` read a colour map that
`clearPlotsHelperAndCharts_()` had erased moments earlier — so colours were
reassigned by selection order and an account changed colour depending on what
else was ticked.

Both clear routines now stop at `PRESERVE.COL - 1`, `writePlotsHelperTable_()`
throws rather than growing into the state columns, and `ensurePlotsColumns_()`
widens the tab beyond its 26-column default so those cells exist at all.

### Finance menu (current — workflow order)

```
Finance
  Update everything (report)
  Update everything (no report)
  ─────────
  Setup >
    Update from bridges
    Rebuild Dashboard
    ─────────
    Repair sheet (filters & dropdowns)
    ─────────
    Add institution bridge
    Remove institution bridge
    Check institution bridges
    ─────────
    Install monthly balance trigger
    Check monthly trigger status
```

**Update everything** is the one everyday action: it runs the bridge update, then
rebuilds the Dashboard, and ends with ONE dialog - the short report (see "The
list of accounts" below). If accounts came back under a new id it first asks ONE
Yes/No question, and on Yes merges them before the rebuild. If the bridges fail,
the Dashboard is still rebuilt (it is built from the Accounts tab) and the dialog
says the balances were not refreshed.

There are two items for it, with the same update. **Update everything (report)**
also saves the short and the full report as two PDF files in Drive and adds one
line to the dialog saying where they are (see "The report files" below).
**Update everything (no report)** is exactly what Update everything always was:
no file, nothing in Drive. Their handlers are `menuUpdateEverythingReport` and
`menuUpdateEverything` (the old name stays on the no-report item); both call
`updateEverything_(withReport)`.

Its two halves stay under **Setup** for the rare case where only one is wanted:
**Update from bridges** (no Dashboard rebuild) and **Rebuild Dashboard** (no bridge
update, e.g. right after editing a nickname or a manual balance). The wording
avoids naming the vendor.

**Repair sheet** is still useful after code updates or first install: reapplies column
filters (sort ▼), dropdown validations, `include` checkboxes, and header bold.

**Manual accounts:** type a row directly on the Accounts tab (nickname, type, balance,
etc.). Leave `account_id` blank. The next **Update everything**, **Rebuild
Dashboard**, or **Plot** action assigns `manual-####` automatically and reports new ids.

**Rotating a credential:** add the new URL via **Add institution bridge**, confirm
it with **Check institution bridges**, then drop the old one with **Remove
institution bridge**. There is no overwrite-in-place action — adding is always
additive, which is what makes multiple SimpleFIN accounts possible.

**Removing a bridge** deletes only its stored credential. Accounts rows sourced
from it are kept, with all Balance and Transaction history intact; they simply
stop updating. Uncheck `include` to drop them from the Dashboard and Plots.

Manual transaction and balance archiving menu items were removed; archiving runs
automatically on the 28th (see Monthly automation).

## Data flow

```
Finance menu (manual click) — Update everything
        |
        v
Sync.fetchAndNormalizeSimpleFin_()   loads the Retired ids record FIRST (a record that
        |                            cannot be trusted stops the update here, before any
        |                            fetch or write), then loops EVERY institution bridge
        |
        +--> b1: fetchSimpleFinDataForBridge_() --HTTP--> SimpleFIN account 1
        +--> b2: fetchSimpleFinDataForBridge_() --HTTP--> SimpleFIN account 2
        |         (each in its own try/catch; one failure does not stop the rest)
        v
   normalize + merge (skip duplicate account_id, collect per-bridge results)
        |
RetiredIds.applyRetiredIds_()        takes out the retired ids the bridges still send;
        |                            warns when in doubt (-> dialog, Update log, email)
        |
        +--> AccountsSync.syncAccounts_()        -> Accounts tab (auto cols/rows only;
        |                                           then bridge_status for EVERY row)
        +--> BalanceHistory.appendBalanceSnapshots_() -> Balance tab (daily upsert;
        |                                                 not-updated accounts skipped)
        +--> TransactionsSync.syncTransactions_() -> Transaction tab (rolling ~2 months;
        |                                             every row gets a date)
        +--> Freshness.readNotUpdatedAccounts_()  -> NOT UPDATED list
        +--> AccountChecks.classifyAccounts_()    -> new accounts, "same account, new id"
        |    AccountChecks.findMissingAccounts_() -> rows that are gone
        v                                           (Setup > Update from bridges stops here)
"Same account, new id"?  -> ONE Yes/No question
        | Yes
        +--> AccountMerge.mergeAccountPairs_()    -> Balance, Transaction, Plots state,
        v                                           Dashboard ids, Accounts (in that order)
Dashboard.buildDashboard_()          -> Dashboard tab, Bridge status in column A
        v
UpdateReport.formatUpdateShort_()    -> the ONE closing dialog
        v
Reports.saveReportFiles_()           -> ("Update everything (report)" only) short + full
                                        PDF in Drive, Finance/Reports; never fails the update

Monthly trigger (day 28) — runMonthlyMaintenance()   <- no trailing underscore
        |
        +--> fetch + Accounts + Balance snapshot (same as above, no new transactions)
        +--> Freshness.readNotUpdatedAccounts_()   -> NOT UPDATED list for the email
        +--> Archive.archiveOldBalanceSnapshots_() -> Balance archive spreadsheet
        +--> Archive.archiveOldTransactions_()     -> Transaction archive spreadsheet
        +--> Reports.monthlyReportExtras_()        -> the account checks (never asks, never
        |                                             merges, never writes the record) and the
        |                                             two report PDFs: attached AND saved in Drive
        +--> email report (account checks, NOT UPDATED accounts, then ERRORS, then OK)
        (no Dashboard rebuild: that stays a manual habit - update first, then look)

Subscriptions tab: fully manual — type rows directly in the sheet

Accounts (include=TRUE) -> Dashboard.buildDashboard_() -> Dashboard tab
                           (Update everything, or Setup > Rebuild Dashboard)
Balance (28/27/29)      -> Plots (Plot menu)          -> Plots tab
```

## Institution bridges (multiple SimpleFIN accounts)

One **institution bridge** = one SimpleFIN account. SimpleFIN caps a single
account at roughly 25 linked institutions, so a household past that limit runs
two or more. Bridges are identified by a short id: `b1`, `b2`, …

### Storage (Script Properties)

Deliberately split in two, so no single property ever holds every credential:

| Key | Contents | Safe to display? |
| --- | --- | --- |
| `SIMPLEFIN_BRIDGES` | JSON array of **metadata only** — `{id, host, added, accounts, lastOk}` | Yes |
| `SIMPLEFIN_URL_<id>` | One bridge's access URL (**the credential**) | No |
| `SIMPLEFIN_ACCESS_URL` | Legacy pre-migration key, kept for rollback | No |
| `ACCOUNTS_BASELINE`, `ACCOUNTS_BASELINE_0`, `_1`, … | Not a credential: the account ids and display names that were on the Accounts tab when the last update finished, as JSON cut into pieces of at most 8,000 characters (a property holds 9 KB). See "The list of accounts". | Yes |

`getBridgeUrl_()` is the only function that reads a credential, and it reads one
bridge at a time. Everything shown in dialogs, alerts, emails, and logs comes
from the metadata list or from `bridgeHostFromUrl_()`, which strips credentials.

### Migration from the single-connection version

`migrateLegacyBridge_()` runs on the first `listBridges_()` call: if
`SIMPLEFIN_BRIDGES` is absent but `SIMPLEFIN_ACCESS_URL` exists, the old URL
becomes bridge `b1`. Nothing to re-paste.

The legacy key is **intentionally not deleted**, so reverting to a
pre-multi-bridge version of this code still finds its credential. Remove it once
you are confident, by running `clearLegacySimpleFinUrl()` from the script editor.

### Failure isolation

Each bridge is fetched inside its own `try`/`catch`. A failure is recorded and
reported per bridge; the remaining bridges still sync. `fetchAndNormalizeSimpleFin_()`
only throws when **every** bridge failed — at that point there is nothing to write.

This is safe because sync never deletes rows. An unreachable bridge just means
its accounts are not refreshed on that run, keeping their last known balance.

### account_id collisions

Every tab joins on `account_id` — Balance, Transaction, the Dashboard join
column, and the Plots colour map. SimpleFIN assigns ids per account, so two
bridges could in principle issue the same id, which would silently merge two
different accounts' history.

The merge step tracks which bridge claimed each id first. A later duplicate is
**skipped** (along with its transactions) and reported in the sync alert and the
monthly email. Detection, not renaming: prefixing ids would orphan all existing
Balance and Transaction history.

## Freshness: which accounts were NOT updated

**The problem.** A bridge keeps returning an account, with its *last known*
balance, even when it could not get new data from the institution (expired
login, changed website, blocked connection). The sync "succeeds", the sheet shows
a number that may be months old, and nothing says so.

**The signal.** SimpleFIN stamps every balance with the date it last got real
data (`balance-date`). Sync stores it in `Accounts.last_updated` (column N). A
healthy account shows today or yesterday; a dead one shows the day it died.
`normalizeSimpleFin_()` never substitutes "now" for a missing date — that would
make a dead account look freshly updated.

**The rule** (`CONFIG.SETTINGS.BRIDGE_FRESH_DAYS`, default 1; whole calendar days
in the spreadsheet timezone):

| State | Meaning | Dashboard "Bridge status" and Accounts `bridge_status` |
| --- | --- | --- |
| current | `last_updated` is today or yesterday | *(empty)* |
| not updated | `last_updated` is older, or missing | `Error` |
| manual | `manual-####` row, never synced | `M` |

The **reason** an account stopped updating is deliberately ignored. Whatever went
wrong, the remedy is the same: open the account yourself. The bridges' own error
messages are logged, not shown.

**One rule, five users** — all through `Freshness.js`, so they cannot disagree:

| Where | What it does |
| --- | --- |
| Dashboard column A | `Error` / `M` / empty, far left so it is read before the number |
| Accounts column M | the same cell, for every row (rows unticked in `include` too) |
| Update dialogs | start with the list of accounts not updated |
| Monthly email | NOT UPDATED section, one line per account, name linked to its login page |
| Balance tab | no snapshot row for an account that was not updated |

`readNotUpdatedAccounts_()` reads the **Accounts tab after the sync**, not the
fetch result. The tab then holds the fetched date for every account the bridges
returned and the old date for every account they did not (unreachable bridge,
removed bridge, account dropped by SimpleFIN), so one read covers every way an
account can go stale.

### Bridge status is a formula, on purpose

Each bridge account's status cell holds a small date formula, for example
`=IF(TODAY()-DATE(2026,11,27)>1,"Error","")`, where the date is that account's
`last_updated`. Fixed text would only be true at the moment of the rebuild: three
days later, without an update, it would still say "all fine" beside balances
that are three days old. The formula keeps judging itself, so a Dashboard nobody
updated turns to `Error` on its own — which is also the reminder to run **Update
everything**. Most accounts turn the day after an update (SimpleFIN usually
refreshed them the day before), all of them by the day after that.

### Skipped Balance snapshots

A not-updated account's balance is a leftover from the last day the bridge
worked. Writing it under today's date would record a reading that never
happened, and Plots would draw a flat line that looks like real history. It is
skipped instead; the chart shows a gap that *Show plot* already lists under
"Missing monthly snapshots". Rows written before this rule existed are left as
they are.

### Dashboard layout: positions are load-bearing

A rebuild finds the manual columns (Min payment, Statement Balance, Planned,
Extra, and the Budget cell) by **position**. Adding "Bridge status" at the far
left moved every position by one, so `ensureDashboardLayout_()` inserts one real
column A in the sheet, once. Sheets then moves values, formulas, conditional
formatting, the hidden id column and column widths together, exactly like
*Insert > Column left*. It decides by where the "Nickname" header sits (column A
= old layout, column B = current) and **refuses to guess**: any other layout
stops the rebuild with nothing changed. Never add, remove or reorder a Dashboard
column without the same kind of one-time move.

`buildDashboard_()` also builds every row *before* it clears the table, so a
failure while reading or computing can never leave the manual entries wiped.

### Accounts `bridge_status`: the same cell, and a second load-bearing layout

Since 1 Dec 2026 the Accounts tab carries the status too, in **`bridge_status`
(column M)**, between `account_name` (L) and `last_updated` (N). It is the very
same cell as on the Dashboard, built by the one helper `bridgeStatusCell_()`,
and it is there for **every** row, rows unticked in `include` included.

`writeAccountsBridgeStatus_()` is its **only writer**, and it always rewrites
the whole column from each row's own `account_id` and `last_updated`:

| When | Why |
| --- | --- |
| at the end of every `syncAccounts_()` | the dates just changed; this covers the monthly job too, and the rows no bridge returned |
| when `ensureAccountIds_()` assigns an id | a new manual row gets its `M` together with its id |
| right after the one-time column insert | the column must never sit empty: empty means "current" |

**The layout move.** Every function finds the Accounts columns by position, and
`account_id`, the key every tab joins on, is the last column, to the right of
the new one. Editing `CONFIG.ACCOUNTS_COLUMNS` alone was simulated first: every
row looked id-less, every account was relabelled `manual-####`, and the next
Dashboard rebuild lost every manual entry (one Planned amount even landed on
the wrong account). So `ensureAccountsLayout_()` inserts one real column, once,
exactly like the Dashboard move. It decides by the three headers at M, N and O:

| M | N | O | Meaning | Action |
| --- | --- | --- | --- | --- |
| `last_updated` | `account_id` | | old layout | insert the column |
| `bridge_status` | `last_updated` | `account_id` | current | nothing |
| *(empty)* | `last_updated` | `account_id` | an earlier run stopped right after the insert | finish it; never insert twice |
| anything else | | | unknown | **stop, change nothing** |

It runs from **`getSheet_()`** (`Utils.js`), the one door every function uses to
reach the tab, so menu actions, the Plot menu, Repair sheet and the monthly
trigger are all covered, and no future caller can forget it. It also makes sure
the header filter still spans `account_id`: a filter that stopped short would
sort the rows without their ids.

**Rolling back.** Code older than this change expects `account_id` in column N.
Before running such code again, delete column M on the Accounts tab by hand.

## The list of accounts: new, re-issued, renamed, missing

The bridges decide which accounts exist, and four things can happen there
without anyone typing in the sheet. Each used to pass unnoticed; each is now
part of every update's report. Code: `AccountChecks.js` (finding),
`AccountMerge.js` (merging), `UpdateReport.js` (saying).

### 1. A new account - named means known

A bridge row **with** a nickname is an account the user has looked at. A bridge
row **without** one is listed at the very top of every update, under
`NEW ACCOUNTS`, until it is named. The fraud case - an account the user did not
open - is exactly a row that never gets a name.

No list of "accounts already seen" is stored for this. The nickname cell is the
record, and it is the user's. A hint is added when the row resembles an account
already in the sheet (`accountHint_()`): the same last digits as another row, a
manual row included; or, when the bank name has no digits (Marlowe's account is
called just "Account"), a not-updated account at the same institution.

### 2. The same account under a new id

A bridge sometimes re-issues an account under a new `account_id` (Heron Bank
did, for four accounts, on 17 Nov 2026; Daybreak and FNBD on 30 Nov). Every tab
joins on that id, so the sheet takes it for a second account: the named row
stops updating and turns `Error`, and an unnamed row carries the live balance.

**Finding a pair** (`classifyAccounts_()`): a NOT-UPDATED bridge row and a
CURRENT bridge row WITHOUT a nickname, whose bank names end in the same digits
in brackets - `(4417)` - and each is the only such row for those digits.

- The institution is deliberately not compared: FNBD came back as
  "FNBD - Credit Card (falconbankcard)".
- Two candidates on either side are never guessed at. Those rows are listed
  under `NEW ACCOUNTS` with a hint; naming the one that really is a different
  account settles it.
- A row the user named is its own account, always. That is also the way to say
  "these two are NOT the same": answer No and name the new row.

**Merging** (`mergeAccountPairs_()`) happens only inside **Update everything**,
after ONE Yes/No question that lists every pair (asked once per update; No, or
closing the dialog, changes nothing and the question returns next time). The
monthly job and **Setup > Update from bridges** never ask and never merge.

Per pair, the named row survives in its place, takes the new id and the live
values, and the unnamed row is deleted. Everything filed under the old id is
re-filed under the new one:

| Where | What happens |
| --- | --- |
| Balance | Rows of the old id get the new id. One row per account per day still holds: where both ids have a row for the same day, the live id's row stays and the old id's is dropped. |
| Transaction | Rows of the old id get the new id, and every row of the account shows the user's nickname. The same transaction exists under both ids with different `transaction_id`s for the days both cover; those are matched ONE TO ONE on day and amount, and the old id's copy is dropped. A row without a real date or amount is never matched. |
| Plots | The account keeps its chart colour (AO-AP) and its tick in the saved selection (AN). When the visible list shows accounts it is rewritten from the merged Accounts tab with the ticks kept - "Show plot" reads it by position, so a list left longer than the account list would silently lose its bottom rows. |
| Dashboard | The named row's hidden id is pointed at the new id, so the rebuild hands Min payment, Statement Balance, Planned and Extra to the merged account. |
| Accounts | Cells typed by hand stay. An empty cell takes the unnamed row's value. `include` is ticked if EITHER row was ticked (otherwise a live account would be hidden whenever its dead row had been unticked). |

Where both rows hold a different value in the same hand-typed cell, the named
row's value stays and the dropped one is named in the closing dialog (and
logged at once). Nothing typed disappears without being said.

**The order of the writes is the safety design.** There is no undo, and a run
can stop anywhere. The steps are ordered so that stopping after any single
write leaves the pair still recognisable as a pair, and the next Update
everything finishes the job:

1. Plan: read, and check the pairs still hold. No writes. Then the old ids are
   written to the Retired ids tab, before anything moves, so a run that stops
   half-way still knows them.
2. Balance, 3. Transaction, 4. Plots state - each safe to repeat.
5. Dashboard ids - the unnamed row's id is cleared first, then the named row
   gets the new id.
6. Accounts, per pair: (a) fill empty cells, write the live balance and name;
   (b) delete the unnamed row; (c) write the date of the data and the new id,
   in one call. After (b) the account has one row, still under its OLD id; the
   next update brings the unnamed row back from the bridge and the pair is a
   pair again. The other way round, two rows would share one id for a moment.
7. `bridge_status` for every row, the Plots list, the baseline.

`scripts/test.cjs` stops a merge at five points and checks that the next update
leaves the sheet cell-for-cell identical to an uninterrupted run;
`scripts/tests/crash.test.cjs` goes further and cuts the update at EVERY write the
code makes. Not touched:
the yearly archive spreadsheets keep rows under the id they were archived with.

### 3. Renamed by the institution

`syncAccounts_()` compares the bank's name it is about to write with the one in
the sheet, and returns the differences. Reported in the update that saw it.

### 4. A row missing from the Accounts tab

After every update the ids on the tab are stored (`ACCOUNTS_BASELINE`). The
next update reports, once:

- **gone since the last update** - in the stored record, not on the tab when the
  run starts. If a bridge still returns the account it comes straight back as a
  new, unnamed row; it is still reported as gone, because what was typed on it
  is gone.
- **lost DURING this update** - on the tab when the run starts, not on it after
  the run's own writes. Only the script can do that, and it never should.

Only a merge removes rows on purpose, and it corrects the record itself.

Why this exists: three account ids have Balance history up to 12 Jul 2026 and no
row on the Accounts tab. No version of the code deletes rows, and the user did
not remove them. What did was never established - so the sheet now says when a
row goes.

One way the script itself could lose rows was found while looking, and closed
on 2 Dec 2026. `syncAccounts_()` writes all new accounts as one block, and the
block used to start at the first empty row of the tab. With an empty row inside
the list and two or more new accounts, it ran over the rows below the gap and
replaced them, silently. `accountsFirstEmptyRow_(sheet, needed)` now returns
the first run of empty rows long enough for the whole block. Whether this is
what happened in July is not known.

### The pop-up

`formatUpdateShort_()` builds it from one report object; a section with nothing
to say is left out. Order: a bridge that could not be reached; `NEW ACCOUNTS`;
same account, new id; renamed; missing; `NOT UPDATED`; one line of totals
("Accounts: 31 (24 from bridges, 7 manual)", plus the count before the update
when it changed); one line for the Dashboard. The counts of rows added and
updated and the bridge-by-bridge list moved out of the pop-up into
`formatUpdateDetails_()`, which goes to the log.

After **Update everything (report)** one more paragraph is added at the end,
from `saveReportFiles_()`: where the report was saved, or that it was not saved
and why. **Update everything (no report)** adds nothing.

## The report files (Reports.js)

**Update everything (report)** and every monthly job save the update as two PDF
files in Drive: a **short** one (what the pop-up says) and a **full** one (the
short one plus the counts and the bridge-by-bridge list, the same text the Update
log gets). Both are made from the texts `formatUpdateShort_()` and
`formatUpdateDetails_()` already build, so a report can never disagree with the
pop-up: `Reports.js` only lays that text out on a page (every line is on the
page, nothing is added or dropped, and all text is escaped so a bank's account
name cannot change the layout).

```
Finance folder (CONFIG.REPORTS.FOLDER_ID)
  Reports
    2026-12-03 09.10 Update - short.pdf     the newest pair, and only that pair
    2026-12-03 09.10 Update - full.pdf      ("Monthly" instead of "Update" when the
                                            monthly job made it)
    Archive
      2026-11
        2026-11-20 18.30 Update - short.pdf     older pairs, by the month in
        2026-11-20 18.30 Update - full.pdf      the file's own name
```

Rules, each pinned by tests in `scripts/tests/reports.test.cjs`:

- **Nothing is ever replaced or deleted.** The new pair is saved first; only then
  are all older files of ours in `Reports` (an Update pair or a Monthly pair,
  whichever it was) moved - not copied - into `Archive/YYYY-MM`. A
  file in `Reports` whose name is not one of ours (`REPORT_FILE_NAME_RE_`) is
  left where it is. A move that fails is a warning, never a loss.
- **A report never fails an update.** `saveReportFiles_()` runs after the sheet
  has been updated and never throws. If Drive refuses, the update still counts as
  done; the pop-up says `REPORT NOT SAVED: <why>` and `The update itself is
  done.`, and a warning goes to the Update log. If the bridge update itself failed
  there is nothing to report and the text says so.
- **No report means no Drive.** `Update everything (no report)` never calls
  Drive; the Setup items make no report either.
- **Google makes the PDF.** The script builds plain HTML (inline styles only) and
  `Utilities.newBlob(html, 'text/html').getAs('application/pdf')` converts it.
  The look is Google's and cannot be tested here (see TESTING.md, section 10).
  Because the converter may read HTML like a word processor and drop CSS margins,
  the gap between blocks is an empty small paragraph and indentation is written
  as spaces. Headings of things that need him (NEW ACCOUNT, NOT UPDATED, BRIDGE
  NOT REACHED, MERGE DID NOT FINISH, MISSING, ERRORS, WARNING) are red; the
  things to compare (RETIRED IDS, SAME ACCOUNT, RENAMED) are amber.

### What the monthly job adds

`monthlyReportExtras_(ctx)` (a safety wrapper around `monthlyExtrasParts_()`)
does four things for `runMonthlyMaintenance`:

1. **Runs the account checks** the monthly job never ran before
   (`checkAccountList_()` in `AccountChecks.js`, the same function Sync.js uses).
   The blocks go into the email, top of the body. It never asks the merge
   question and never merges; it reads the record that manual updates leave
   behind (`ACCOUNTS_BASELINE`) and never moves it, so a missing row is still
   reported at the next manual update.
2. **Makes the two PDFs** with kind `Monthly`, attaches both to the email and
   saves them in `Reports` (the attachments are set before saving, so a Drive
   problem cannot cost the attachments).
3. **Warns** instead of failing: if the account checks cannot run there is no
   report (a report that says nothing about new accounts must not read as a
   clean bill); if Drive fails the email says so and the update stands.
4. **Watches the clock.** If the job has already run longer than
   `CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES` (4; Google stops a run at 6), the
   report files are skipped with a warning so the email still goes out.

## Retired ids: the record of ids that were merged away

**The problem.** After a merge (above) your row carries the new id and the old id is
gone from the Accounts tab. A bridge may keep sending the OLD id as a dead account
whose data never changes. With no memory of it, the next update would take it for a
brand new account: a false NEW ACCOUNT alert, an extra Accounts row and Dashboard
row and - if it sends transactions - the merged transactions pulled back under the
old id and duplicated.

**The record.** The `Retired ids` tab is visible, editable and protected in
"warning only" mode (Sheets asks "are you sure?", then allows the edit). Columns are
found by NAME in row 1 (`CONFIG.RETIRED_IDS_COLUMNS`): old_id, account, new_id,
last_data_on, retired_on, how, last_seen, active, note. Dates are stored as text
(yyyy-mm-dd) so Sheets cannot turn them into dates. The merge writes one line per
pair it merges, FIRST, before it moves anything. The first list - the seven accounts
of the 2 Dec 2026 merge - is `CONFIG.RETIRED_IDS_SEED`, written once, the first time
the tab is needed.

**When an account from the bridges is ignored** (`judgeRetiredId_()`). Ignored means:
no row, no Balance snapshot, its transactions dropped, one line in the update
dialog. ALL of these must hold:

1. its id is on the tab and the line is active;
2. its id is NOT on the Accounts tab (a row that is there is yours);
3. its data has a date, and the date is not in the future;
4. the date is OLD by the one rule of the project (`BRIDGE_FRESH_DAYS`: more than a
   day behind, in whole calendar days in the script's time zone);
5. the date is not later than the line's `last_data_on` (a line without one is
   judged by 3 and 4 alone).

Anything else goes through exactly as before AND the update adds a warning that
names it: undated, dated in the future, current data, newer than `last_data_on`, or
a `last_data_on` that is not a real yyyy-mm-dd day. The tests pin the invariant
"ignored if and only if there is no warning". A false alarm costs a look; a wrongly
hidden account could cost money.

**If the record is damaged** (`loadRetiredIds_()`):

| Situation | What happens |
| --- | --- |
| Tab deleted, backup exists | Rebuilt from the backup, with a warning. |
| Tab deleted, no backup, never created before | Created from the seed. |
| Tab deleted, no backup, created before (`RETIRED_IDS_INIT` is set) | The update STOPS before any fetch or write and says what to do: an empty new record would quietly bring the old ids back. |
| Lines deleted | Put back from the backup, with a warning. To stop using a line type `no` in `active`; never delete. |
| Row 1 unreadable, or the tab empty and unmarked | The update STOPS before it writes. |
| Creation interrupted | The `RETIRED_IDS_BUILDING` marker makes the next run refill the tab. |

**Finance > Setup > "Retired ids: create or restore"** (`menuRestoreRetiredIds()`)
is the way out of every one of these; it keeps a damaged tab under another name.
The backup is a copy of the lines in Script Properties (`RETIRED_IDS_BACKUP` = the
number of pieces, then `RETIRED_IDS_BACKUP_0`, `_1`, ...; 8000 characters each,
because one property holds 9 KB). Every update and every change refreshes it.

**Where it hooks in.** `fetchAndNormalizeSimpleFin_()` loads the record BEFORE it
contacts any bridge, so a stop happens before any network call or write, and applies
it to what the bridges returned. The manual update and the monthly job both go
through that function, so neither can skip it.

**Warnings are recorded, not only shown.** Each one goes to the update dialog, to the
`Update log` tab (`UpdateLog.js`: when, run, level, message; newest at the bottom;
the last `UPDATE_LOG_MAX_ROWS` rows kept; made when first needed and made again if
it is deleted; protected in warning-only mode; it can never fail an update) and,
for the monthly job, to the email's WARNINGS block and the subject (", 2 warnings").

## Monthly automation

Install once: **Finance → Setup → Install monthly balance trigger**.

| Setting | Default | Location |
| --- | --- | --- |
| Trigger day | 28 | `CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_DAY` |
| Trigger hour | 8 (Chicago) | `CONFIG.SETTINGS.MONTHLY_JOB_TRIGGER_HOUR` |
| Balance retention | 12 months | `CONFIG.SETTINGS.BALANCE_RETENTION_MONTHS` |
| Transaction retention | 2 months | `CONFIG.SETTINGS.TRANSACTION_RETENTION_MONTHS` |
| Transaction fetch window | 45 days | `CONFIG.SETTINGS.TRANSACTION_FETCH_DAYS` |
| Report recipient | configured | `CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO` |
| Plots snapshot days | 28, 27, 29 | `CONFIG.SETTINGS.BALANCE_SNAPSHOT_DAYS` |
| Email report | enabled | `CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_ENABLED` |
| Email greeting | "Hello Jude," | `CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_GREETING` |
| Email opening sentences | 12, one per month | `CONFIG.MONTHLY_EMAIL_LINES` |
| Freshness rule | 1 day | `CONFIG.SETTINGS.BRIDGE_FRESH_DAYS` |
| Report files folder | the Finance folder (its Drive id) | `CONFIG.REPORTS.FOLDER_ID` |
| Longest run before the report files are skipped | 4 minutes | `CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES` |

**Email:** sent to `CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO` after each run, as HTML
with a plain-text fallback. Top to bottom:

1. greeting and one opening sentence (rotating list in `Config.js`);
2. the account checks, when they found something (since 3 Dec 2026): **NEW
   ACCOUNT(S)**, **SAME ACCOUNT, NEW ID**, **RENAMED BY THE INSTITUTION**,
   **MISSING FROM THE ACCOUNTS TAB** - the same blocks, in the same order and
   words as the pop-up (`formatAccountChecks_()`). Nothing is asked and nothing
   is merged here;
3. **NOT UPDATED** — one line per Dashboard account the bridges have no current
   data for, each name linked to its login page (`Accounts.link`). Left out when
   there are none. A line reads
   `Bolt bay (6153) -- Aug 16, 2026 -- Bolt Bay Credit Card -- Cyanbank`:
   name, then the date with its year, then the institution, where an
   institution that arrives as "X by Y" is shown as "X -- Y". The update
   dialogs list accounts in the same format (`notUpdatedLineTail_()`);
4. **ERRORS** — only when a step of the job itself failed;
5. **WARNINGS** — only when something needs a look (a retired id that came back,
   a record that had to be rebuilt). The same lines are on the Update log tab;
6. **OK** — one line per step that worked;
7. sign-off. Two PDFs are attached (the short and the full report, see "The report files").

The subject has three states so a run with stale accounts never reads as a plain
OK: `OK`, `N accounts not updated`, or `FAILED`; warnings add `, N warnings` to the
first two so they cannot hide behind an OK; since 3 Dec 2026 it also ends with
`, N new accounts` and `, N rows missing` when the account checks found them.
`buildMonthlyReport_()` is a pure
function (no sheet, mail or clock access) and is covered by `scripts/test.cjs` and
`scripts/tests/monthly-job.test.cjs`.

The monthly job does **not** rebuild the Dashboard. That is **Update everything**,
and deliberately a manual habit: update first, then look.

The recipient is configured rather than looked up, on purpose.
`Session.getActiveUser().getEmail()` requires the extra OAuth scope
`https://www.googleapis.com/auth/userinfo.email`, and **throws** without it
instead of returning blank — which previously aborted the whole run at the final
reporting step. Configuring it keeps the granted scopes smaller and removes a
runtime dependency that can fail. Sending is also wrapped: a reporting failure
logs and never fails a maintenance pass whose data was already written.

**Fetch window vs retention.** `TRANSACTION_FETCH_DAYS` (45) controls how far
back each bridge request reaches; `TRANSACTION_RETENTION_MONTHS` (2) controls how
long rows are kept before archiving. These were originally one constant, which
made every request span ~61 days and triggered SimpleFIN's *"exceeds recommended
range of 45 days"* warning. Syncs run at least monthly, so 45-day windows always
overlap and nothing is missed.

**Trigger handler naming (important).** The handler registered with
`ScriptApp.newTrigger()` is `runMonthlyMaintenance` — **no trailing underscore**.
Apps Script treats trailing-underscore functions as private: an installable
trigger cannot invoke them, and they do not appear in the script editor's Run
dropdown. An earlier version registered `runMonthlyMaintenance_`, so the job
could never fire — silently, because the status email is sent from inside the
function that never started. `removeMonthlyMaintenanceTrigger_()` deletes
triggers for both names, so reinstalling clears any stale legacy trigger.

Selecting `runMonthlyMaintenance` in the editor's Run dropdown executes the whole
monthly job on demand, which is the way to test it without waiting for the 28th.

**Bridge health is its own step.** The fetch step succeeds if *any* bridge
responded, so one dead bridge never blocks good data from being written. But the
email subject is derived from whether every step passed, so a partial failure
would otherwise be reported as an all-clear. The separate `Bridge health` step
FAILS on any unreachable bridge or `account_id` collision — data still syncs, and
the subject still says FAILED.

**Archive spreadsheets** (Script Properties, created on first archive):

| Property key | File name |
| --- | --- |
| `ARCHIVE_SPREADSHEET_ID` | Finance - Transaction Archive |
| `BALANCE_ARCHIVE_SPREADSHEET_ID` | Finance - Balance Archive |

Each uses one sheet per calendar year. Balance archive de-dupes by `account_id + date`.

## Spreadsheet tabs (schema)

The authoritative, machine-readable schema lives in `Config.js`. Summary:

### Accounts (order fixed, A → O)

| Col | Header | Type |
| --- | --- | --- |
| A | account_note | manual |
| B | nickname | manual |
| C | type | manual (dropdown: Config "Types") |
| D | person | manual (dropdown: Config "Persons") |
| E | category | manual (dropdown: Config "Categories") |
| F | apr | manual (percentage) |
| G | credit_limit | automatic when SimpleFIN provides it; otherwise manual |
| H | link | manual (URL; Dashboard nickname hyperlinks on rebuild) |
| I | **include** | manual **checkbox** — TRUE = show on Dashboard & Plots |
| J | balance | automatic |
| K | institution | automatic |
| L | account_name | automatic |
| M | **bridge_status** | automatic, on EVERY row: empty / `M` / `Error`. The same cell as the Dashboard's Bridge status |
| N | last_updated | automatic. The date SimpleFIN last got real data; drives Bridge status |
| O | account_id | automatic (join key; manual rows use `manual-####`) |

**Duplicate SimpleFIN rows** (e.g. joint account pulled twice): leave both rows
synced; uncheck **include** on the copy you do not want. Dashboard and Plots
only use rows where `include` is TRUE. Sync still updates all automatic rows.

Legacy header `active` is renamed to `include` by **Repair sheet (filters & dropdowns)**.

### Other tabs

| Tab | Role | Columns |
| --- | --- | --- |
| `Balance` | Daily balance history, real readings only (not-updated accounts are skipped); Plots use 28/27/29 per month. | date, account_id, account_name, balance |
| `Transaction` | Rolling ~2 months from SimpleFIN. `posted` is always filled: posted date, else when it happened, else first seen. | posted, nickname, amount, description, payee, memo, pending, account_id, transaction_id |
| `Subscriptions` | Fully manual. | subscription, account_name, amount, frequency, cost, last_charged, next_expected, status, sub_notes |
| `Dashboard` | Payment planning. Summary rows 1–3; headers row 6; data row 7+. | **Bridge status**, Nickname, Person, Type, limit (apr), Min payment, Statement Balance, Balance, Planned, Institution, Note (from Accounts), Extra (manual; + hidden account_id) |
| `Plots` | Balance charts via Plot menu. | A:B selector, C balance, D id (hidden); chart **D1**; helper E+; hidden state **AN**, colour map **AO–AP** |
| `Config` | Dropdown lists. | Types, Persons, Categories, Frequency, Status |
| `Retired ids` | The ids that merges retired, so a bridge that still sends one is recognised (see "Retired ids"). Made and kept by the script; protected in warning-only mode. | old_id, account, new_id, last_data_on, retired_on, how, last_seen, active, note |
| `Update log` | Warnings and errors of manual updates and the monthly job, newest at the bottom (the last 500 kept). Written by the script. | when, run, level, message |
| `Old Dashboard - reference for Cursor` | Reference only. | — |

### Column filters (sort)

**Finance → Setup → Repair sheet (filters & dropdowns)** applies a **filter** on the header
row of Accounts, Balance, Transaction, Subscriptions, and Dashboard (row 6).
Each column title gets the filter/sort control (▼). Script does not set header
**colors** — apply the same conditional formatting to **Accounts row 1** as your
other tabs if colors differ.

## Accounts: automatic vs manual

- **Automatic rows:** SimpleFIN-linked, keyed by `account_id`. New rows default
  `include=TRUE`.
- **Manual rows:** `manual-####`, never touched by sync. New manual accounts
  default `include=TRUE`.
- **Manual columns:** never overwritten on sync (`include`, `nickname`, `apr`, …).

**Sync invariants:** never write a manual column; never touch a `manual-*` row.

Balance snapshots (daily upsert and monthly job) include **SimpleFIN accounts
only**, and only those with current data (see Freshness).

## Code layout (Apps Script files)

| File | Responsibility |
| --- | --- |
| `Config.js` | Constants, schema, `FILTERED_TABS`, Plots layout. |
| `Utils.js` | Shared helpers incl. `isAccountIncluded_()`. `getSheet_()` is also the one door to the Accounts tab: it runs `ensureAccountsLayout_()` first. |
| `Menu.js` | `Finance` + `Plot` menus; `menuUpdateEverythingReport()` and `menuUpdateEverything()` (bridges, the merge question, Dashboard, one closing dialog; the first also saves the report files). |
| `SimpleFinClient.js` | Institution bridge registry (add/remove/list/test), credential storage, legacy migration, per-bridge fetch, normalize. |
| `Sync.js` | Manual sync orchestration; `runBridgeUpdate_()` is the whole bridge update with no dialog and returns the report object both texts are built from; `fetchAndNormalizeSimpleFin_()` merges every bridge and detects `account_id` collisions. |
| `AccountChecks.js` | What changed in the LIST of accounts: new (unnamed) accounts, "same account, new id" pairs, hints, renames, and rows missing from the tab (the `ACCOUNTS_BASELINE` record). Finds, never changes. |
| `AccountMerge.js` | Merges "same account, new id" pairs after a Yes: Balance, Transaction, Plots state, Dashboard ids, Accounts - in the order that makes an interrupted run finishable. The only code that deletes an Accounts row. |
| `RetiredIds.js` | The Retired ids record: the tab, its backup in Script Properties, the rule for when a bridge account is ignored (`judgeRetiredId_()`), and what happens when the record is damaged (`loadRetiredIds_()`, `menuRestoreRetiredIds()`). |
| `UpdateLog.js` | The Update log tab (`recordUpdateLog_()`): warnings and errors of manual and monthly runs. It can never fail an update. |
| `UpdateReport.js` | The short report (the pop-up), the merge question, and the longer details text for the log - all from one report object. `formatAccountChecks_()` is the part the monthly email shares. |
| `Reports.js` | The report as two PDF files in Drive (`Finance/Reports`, older pairs in `Archive/YYYY-MM`): the page, the saving and archiving, the "report never fails an update" wrapper, and everything the monthly job adds (account checks, attachments, warnings, time limit). |
| `Freshness.js` | The one rule for "is this balance current?", the status cell both tabs show (`bridgeStatusCell_()`), and the NOT UPDATED report used by the dialogs, the email and the Balance snapshots. |
| `MonthlyJob.js` | Day-28 maintenance + email report (`buildMonthlyReport_()`), which carries the account checks and the two report PDFs. |
| `Triggers.js` | Install/check monthly trigger. Handler name must NOT end in `_` — see below. |
| `ConfigSheet.js` | Config tab dropdown lists. |
| `Schema.js` | Headers, filters, include checkboxes, dropdowns. |
| `AccountsSync.js` | Upsert automatic accounts (`syncAccounts_()` also reports the ids it added and the accounts whose bank name changed); `ensureAccountIds_()`; `readIncludedAccounts_()`; the `bridge_status` column (`writeAccountsBridgeStatus_()`, its only writer) and the one-time Accounts layout move (`ensureAccountsLayout_()`). |
| `BalanceHistory.js` | Daily balance snapshots (last sync per day wins; not-updated accounts skipped). |
| `TransactionsSync.js` | Transaction upsert/dedup; fills a date on rows SimpleFIN sent without one. |
| `Archive.js` | Per-year transaction and balance archives. |
| `Subscriptions.js` | Account name list (included accounts only). |
| `Dashboard.js` | Dashboard rebuild (`include=TRUE` only), Bridge status column, one-time layout move. |
| `Plots.js` | Plot selector + helper + charts (28/27/29 monthly pick). Hidden state lives past the helper table's maximum width — see below. |

### Local tooling (not pushed to Apps Script)

None of `scripts/`, `.githooks/` or `.github/` goes to Apps Script: `.claspignore`
lists them, and `scripts/check.cjs` fails if it ever stops doing so. Everything about
the checks - how to run them, how to read a failure, what they cannot see - is in
`TESTING.md`; this is the map.

| File | Purpose |
| --- | --- |
| `scripts/run-all.cjs` | **The one command** (`node scripts/run-all.cjs`, about 20 seconds): runs the six steps below and prints one SUMMARY. GitHub Actions runs the same command. |
| `scripts/check.cjs` | Step 1, static checks: syntax; every `CONFIG.*` reference, `foo_()` call, menu handler and trigger handler resolves; no name defined twice; no stray or invisible character; manifest scopes unchanged; `.claspignore` and the workflow file are what they must be. |
| `scripts/test.cjs` | Step 2, the original 47 behaviour tests, kept exactly as written. |
| `scripts/run-tests.cjs`, `scripts/tests/*.test.cjs` | Step 3, the newer tests, one file per area (retired ids, merge, balances, transactions, dates, Dashboard, monthly job, crashes, characters, bridge failures, boundaries ...), including the golden outcomes. |
| `scripts/test-names.json` | Step 4, the list of every test: none can be removed or renamed unnoticed. |
| `scripts/coverage.cjs`, `scripts/coverage-floor.json` | Step 5, the share of code the tests run; the floor can only rise. |
| `scripts/need-tests.cjs` | Step 6, "changed code came with changed tests". |
| `scripts/mutation.cjs`, `scripts/mutations.cjs` | The planted-bug check: breaks the code on purpose, one realistic bug at a time, and expects a test to notice. GitHub runs it as its own job. |
| `scripts/golden.cjs`, `scripts/golden/` | Whole-scenario outcomes stored as JSON; renewed with `--update`, only on purpose. |
| `scripts/fake-apps-script.cjs`, `scripts/harness.cjs`, `scripts/fixtures.cjs`, `scripts/chars.cjs`, `scripts/qc.cjs` | The stand-in for Apps Script (strict: it refuses what real Sheets refuses), the loader, the invented household, the character rules, and shared helpers. |
| `scripts/ci/`, `scripts/install-ci.cjs` | The GitHub workflow and the pull request template, and the command that copies them into `.github/`. |
| `.githooks/pre-push` | Runs the one command before every push (switch on with `git config core.hooksPath .githooks`). |

Run `node scripts/run-all.cjs` before every push. A bug fix needs a test that fails
without it; a feature needs tests; tests are only added, never removed or loosened.

## Security

- SimpleFIN access URLs: Script Properties only, one key per bridge
  (`SIMPLEFIN_URL_b1`, `SIMPLEFIN_URL_b2`, …). The bridge list
  (`SIMPLEFIN_BRIDGES`) holds metadata only, so no single property contains
  every credential.
- Never in code, cells, logs, or the git workspace. A deliberate decision was
  made **not** to keep access URLs in a Config tab column: sheet cells are
  visible to anyone the sheet is shared with, survive in File → Version history
  even after deletion, and travel with every copy or export.
- Only `getBridgeUrl_()` reads a credential, one bridge at a time. Anything
  user-facing uses `bridgeHostFromUrl_()`, which strips credentials.
- Share sheet by specific email only.
- **Rotate credentials:** add the new URL via **Add institution bridge**, verify
  with **Check institution bridges**, then **Remove institution bridge** for the
  old one.
- **Legacy key:** `SIMPLEFIN_ACCESS_URL` is retained after migration for
  rollback. Clear it from the script editor with `clearLegacySimpleFinUrl()`.
- **Tests and CI hold no secret.** Tests use invented data only (`bridge.test`,
  `testuser` / `testpass`, `ACT-alpha-chk`) against a stand-in for Apps Script; they
  cannot reach the live sheet, Google or SimpleFIN. The GitHub workflow has read-only
  access to the repository, no secret and no deploy step; `scripts/check.cjs` fails
  if a workflow ever asks for more, or if `.claspignore` stops excluding `scripts/`,
  `.github/` and `.githooks/`. A new OAuth scope in `appsscript.json` also fails the
  check until it is added on purpose.
- **Open finding (not changed yet):** text that comes from a bank (descriptions,
  payees, memos, account names) is written to cells as it arrives, and Google
  Sheets reads a value that starts with `=` as a formula. `RetiredIds.js` and
  `UpdateLog.js` already write their text with a leading apostrophe
  (`retiredCell_()`); the bank text does not. It is pinned by a "known gap" test in
  `scripts/tests/characters.test.cjs`.

## Deploy

```bash
node scripts/run-all.cjs   # must end with "Everything passed."
clasp push
clasp open
```

Reload the spreadsheet after push; re-authorize if prompted for email scope. Passing
tests never deploy anything: GitHub Actions only reads the repository, and
`clasp push` is always a step the owner takes. After a push, do the two-minute check
by eye in `TESTING.md` (section 10): the tests cannot see Google's side (charts,
formulas, Gmail, triggers, quotas).

## Phase status

| Phase | Status | Summary |
| --- | --- | --- |
| 0–5 | **Done** | Scaffold, schema, sync, archive, subscriptions, dashboard |
| 6 | **Done** | Plot menu, selector, helper, grouped/stacked charts |
| 7 | **Deferred** | AppSheet Android app |
| 8 | **Done** | Cleanup: menus, filters, `include`, auto manual ids |
| 9 | **Done** | Monthly trigger, balance archive, Plots 28/27/29, auto archiving |
| 10 | **Done** | Multiple institution bridges: registry, migration, merge, failure isolation, collision detection |
| 11 | **Done** | Freshness: Bridge status column, Update everything, NOT UPDATED email, skipped stale snapshots, dated transactions, behaviour tests |
| 12 | **Done** | Accounts `bridge_status` column: the Dashboard's status cell on every Accounts row, one writer, one-time layout move guarded at `getSheet_()` |
| 13 | **Done** | Retired ids record + Update log; permanent regression testing: one command, GitHub Actions on every push and pull request, planted-bug check, golden outcomes |
| 14 | **Done** | Report files: Update everything (report) / (no report); the short and the full report as PDFs in Drive with an archive; the monthly job runs the account checks and attaches the PDFs |

## Backlog (later)

- **AppSheet Android app:** bind to this sheet; share with household members.
- **Optional:** rename `include` display label (e.g. `show`) — code key stays
  `include`.
- **Optional:** include manual accounts in Balance snapshots for Plots history.
