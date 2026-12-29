# CLAUDE.md — household-finance

> **Public copy.** This file comes from the private working repository of this
> project and is written for its owner. In the examples, the names of
> institutions and accounts, the ids, the last digits, the dates of bank-side
> incidents and the account counts are invented stand-ins for the real ones.
> The engineering events and decisions described, and their dates, are real.

Google Apps Script bound to the **Finance 7.0** spreadsheet. Pulls read-only bank
data via SimpleFIN, keeps Accounts / Balance / Transaction tabs in sync, builds a
payment-planning Dashboard, and draws balance charts.

## Read first

1. **`HANDOFF.md`** — local, gitignored, may not exist in a fresh clone. If it is
   present, read it before anything else: it holds current state, what changed
   last session, and open threads.
2. **`ARCHITECTURE.md`** — data model, sync flow, schema, code layout, security
   model. Authoritative and committed.
3. **`Config.js`** — every constant and the full schema. Written so one file
   explains the data layout without opening the spreadsheet.
4. **`TESTING.md`** — how the project is tested: the one command, how to read a
   failure, the rules for every change, what the tests cannot see. Read it
   before changing code, tests or the test tools.

Everything below is essential enough to repeat here, so it survives even when
`HANDOFF.md` is absent.

## How work happens

- **Plan before implementing.** Investigate, ask, propose, wait for approval.
  Do not edit files before the change has been agreed.
- **Deploying is the user's job.** Claude edits files in this folder; the user
  runs `clasp push`. Claude has no Google auth and, in Cowork, no network path
  from the machine that can reach this folder.
- **Never handle credentials.** SimpleFIN access URLs go from the user's terminal
  straight into the Apps Script dialog. Never into chat, a file, a log, or a
  sheet cell.
- The user reviews via `git diff` and tags before risky work. Keep diffs small
  and scoped to one concern.

## Design decisions — do not re-litigate

**Plots use day 28, then 27, then 29. This is intentional.**
Charts plot one balance per month, taken on the monthly trigger day. Every other
Balance row is daily noise from manual syncs — kept as history, deliberately
excluded so months stay comparable. Therefore:

- a month with no 27/28/29 snapshot is *correctly* blank;
- on a young sheet the chart can be entirely empty, and that is the system working.

A fallback to "latest day in the month" was added once, was wrong, and was
reverted. Do not re-introduce it. If a chart is empty, first check whether
qualifying snapshots exist.

**Access URLs live only in Script Properties**, one key per bridge
(`SIMPLEFIN_URL_<id>`), with `SIMPLEFIN_BRIDGES` holding metadata only. Storing
them in a sheet column was considered and rejected: cells are visible to anyone
the sheet is shared with, survive in version history after deletion, and travel
with every copy.

**"Not updated" is judged by date, and the reason is ignored.**
SimpleFIN stamps each balance with the date it last got real data
(`Accounts.last_updated`). Today or yesterday is current; anything older, or no
date, is `Error` (`CONFIG.SETTINGS.BRIDGE_FRESH_DAYS`). The bridges' own error
messages are logged and never shown: whatever went wrong, the remedy is the same
— open the account by hand. Do not add "reason" text to the Dashboard, the
dialogs or the email. One rule, in `Freshness.js`, used by all of them.

**Bridge status is a formula on purpose, and sits at the far left on purpose.**
`=IF(TODAY()-DATE(...)>1,"Error","")` keeps judging itself, so a Dashboard nobody
updated turns to `Error` on its own. That is the point — it is the reminder to
update. Do not "simplify" it to fixed text. Values are exactly: empty, `M`,
`Error`.

**The Accounts tab shows the same status, in `bridge_status` (column M).**
Asked for on 1 Dec 2026, between `account_name` (L) and `last_updated` (N). It
is the very same cell as on the Dashboard (`bridgeStatusCell_()` in
`Freshness.js`), for EVERY row, rows unticked in `include` too. It has one
writer, `writeAccountsBridgeStatus_()`, which always rewrites the whole column:
at the end of each `syncAccounts_()` (so the monthly job keeps it right as
well) and when a new manual row gets its id. Do not write that column from
anywhere else.

**A NOT UPDATED line reads `Name -- Aug 16, 2026 -- Institution`.**
The date comes straight after the name, written out with its year, because the
date is the point of the line. An institution that arrives as "X by Y" is shown
as "X -- Y" ("Bolt Bay Credit Card -- Cyanbank"). The user wrote this format
himself after finding "..., last data Aug 16" hard to read. It is used by the
monthly email (name linked to the login page) and by the update dialogs, from
one helper: `notUpdatedLineTail_()` in `Freshness.js`. The email's sections are
the account checks (new, same account new id, renamed, missing - only when they
found something), NOT UPDATED, then ERRORS (only when a step failed), then OK.
He rejected a catch-all "Needs attention" section.

**The monthly job does not rebuild the Dashboard.** Updating first, then looking,
is a deliberate manual habit. The everyday action is **Finance → Update
everything (report)** or **Update everything (no report)** - the same update, the
first also saves the report files; its two halves live under Setup.

**A not-updated account gets no Balance snapshot.** A leftover balance written
under today's date would be a reading that never happened. The gap it leaves in
Plots is correct, for the same reason a month without a 27/28/29 snapshot is.

**Menu wording is vendor-neutral and avoids "bank"** — the sheet also tracks
credit cards, loans and retirement accounts. One SimpleFIN account is an
*institution bridge*.

**A bridge row without a nickname is a NEW ACCOUNT, and says so at the top of
every update until it is named.** The user's requirement (1 Dec 2026): an
account he did not open may be fraud, so the code must catch it. Named = known;
the nickname cell is the record and no "seen" list is kept. Do not add an
ignore list or a "seen" flag.

**The same account under a new id is merged only on Yes, once per update, by
"Update everything" only.** A bridge re-issues ids (Heron, Daybreak, FNBD in
Nov/Dec 2026). A pair is one not-updated row plus one current, unnamed row whose
bank names end in the same digits, each unique for those digits; the
institution is NOT compared (FNBD's changed). Two candidates are never guessed
at. The monthly job (which runs the same account checks since 3 Dec 2026 and
lists what it finds in its email) and "Update from bridges" find pairs and never
merge. See
`AccountChecks.js`, `AccountMerge.js`, and "The list of accounts" in
`ARCHITECTURE.md`.

**The merge writes in a fixed order, and the order is the safety design.**
Balance, Transaction, Plots state, Dashboard ids, then Accounts - where the
unnamed row is deleted BEFORE the named row gets the new id. Stopping after any
single write leaves the pair recognisable, and the next update finishes it. Do
not reorder those steps; `scripts/test.cjs` stops the merge at five points and
compares the result cell for cell.

**In a merge, what the user typed wins, and anything dropped is named.** An
empty cell takes the unnamed row's value. Where both rows hold different values,
the named row's stays and the closing dialog lists the dropped one. `include`
alone is "either row ticked", so a live account is not hidden because its dead
row had been unticked.

**A merged-away id is remembered on the "Retired ids" tab, and ignored only
when it is clearly dead - otherwise it passes through AND a warning says why.**
A bridge may keep sending an old id for months. The merge writes every retired
id to a visible tab (and a backup in Script Properties); a bridge account with
such an id is ignored only when the line is active, the id is not on the
Accounts tab, its data is dated, not in the future, old (more than a day
behind) and not newer than the recorded `last_data_on`. Anything else - no date,
a future date, current data, newer data, an unreadable `last_data_on` - goes
through as before and adds a warning. When in doubt, warn; never hide. A deleted
tab is rebuilt from the backup, or the update STOPS before any write; a line is
switched off with `active = no`, never deleted. Warnings go to the dialog, the
Update log tab and the monthly email. The user chose this design on 2 Dec 2026
(his "Option A"); the exact rule is in `RetiredIds.js`.

**The update pop-up is the short report.** He found the old one too crowded.
It says only what needs him - new accounts, same account new id, renamed,
missing rows, NOT UPDATED, one line of totals, one line for the Dashboard - and
leaves out any section with nothing in it. Row counts and the bridge list go to
the log (`formatUpdateDetails_()`). Do not put them back in the pop-up.

**The report is two PDFs in his Drive, never replaced, and it never fails an
update.** He asked on 1 Dec 2026 for a full and a short report as files in the
Finance folder, and chose the two menu items on 3 Dec: **Update everything
(report)** saves them, **Update everything (no report)** never touches Drive.
The newest pair is in `Finance / Reports` (`2026-12-03 09.10 Update - short.pdf`
and `... - full.pdf`; `Monthly` for the monthly job); older pairs are MOVED to
`Reports / Archive / YYYY-MM`, never replaced or deleted, and a file whose name
is not ours is left alone. The files are made from the pop-up's own texts, so
they cannot disagree with it. Saving runs after the sheet is updated and never
throws: if Drive fails, the update still counts as done and the pop-up says the
report was not saved. The monthly job always makes the report (attached to its
email and saved) and, new since 3 Dec 2026, runs the account checks - but it
never merges and never moves the account-check baseline (only manual updates
do). How the PDF looks is Google's; the page is built to survive a converter
that drops CSS margins. Code and rules: `Reports.js`, "The report files" in
`ARCHITECTURE.md`.

## Gotchas that have already caused bugs

- **No trailing underscore on trigger or menu handlers.** Apps Script treats
  `foo_` as private: installable triggers cannot call it, and it is hidden from
  the editor's Run dropdown. `runMonthlyMaintenance_` silently never ran.
- **Reinstall the trigger** when the handler name string, `MONTHLY_JOB_TRIGGER_DAY`
  or `MONTHLY_JOB_TRIGGER_HOUR` changes — those are baked into Google's trigger
  record at install time, not read at run time. Ordinary code changes need no
  reinstall.
- **The Plots helper table grows** by one column per selected series from E. The
  hidden state at AN and colour map at AO–AP sit past AG for that reason. Do not
  move them left.
- **`Session.getActiveUser()` throws** without the `userinfo.email` scope rather
  than returning blank. The report recipient is configured in
  `CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO` to avoid needing that scope.
- **Fetch window ≠ retention.** `TRANSACTION_FETCH_DAYS` (45) is how far back the
  API is asked; `TRANSACTION_RETENTION_MONTHS` (2) is how long rows are kept.
  They were once the same constant, which exceeded SimpleFIN's 45-day guidance.
- **Sync never deletes rows.** A removed or unreachable bridge leaves its Accounts
  rows in place; they simply stop updating. The ONLY code that deletes an
  Accounts row is `mergeAccountsRowPair_()` (one row per merged pair).
- **Rows have gone missing before, and nobody knows why.** Three ids have Balance
  history up to 12 Jul 2026 and no Accounts row; no code deleted them and the
  user did not. So every update now compares the tab with the record the last
  update left (`ACCOUNTS_BASELINE` in Script Properties) and with itself before
  and after its writes, and reports any row that is gone. Anything that removes
  Accounts rows on purpose must correct that record, as the merge does.
- **New account rows are written as ONE block, at the first run of empty rows
  long enough for all of them** (`accountsFirstEmptyRow_(sheet, needed)`).
  Until 2 Dec 2026 the block started at the first empty row, whatever followed:
  with an empty row inside the list and two or more new accounts it wrote over
  the rows below the gap, with no error. Never write a block of rows at "the
  first empty row" without checking the rows after it.
- **A bank's name for an account is not stable.** "EVERYDAY ADVENTURE SAVINGS
  (4417)" came back as "EVE ADV SAVINGS (4417)". Only the digits in the final
  brackets are compared (`accountTailDigits_()`), and some names have none
  ("Account").
- **Dashboard column positions are load-bearing.** A rebuild finds the manual
  columns (Min payment, Statement Balance, Planned, Extra, Budget) by position.
  Adding a column without physically moving the sheet's columns makes the
  rebuild match nothing and rewrite every manual entry as blank. See
  `ensureDashboardLayout_()` — it inserts a real column once and refuses any
  layout it does not recognise. Copy that pattern; do not just edit
  `CONFIG.DASHBOARD.COLUMNS`.
- **Accounts column positions are load-bearing too.** Every tab joins on
  `account_id`, the LAST Accounts column. Editing `CONFIG.ACCOUNTS_COLUMNS`
  without physically moving the sheet's columns makes every row look id-less:
  each account is relabelled `manual-####`, and the next Dashboard rebuild loses
  every manual entry (confirmed in simulation, 1 Dec 2026). See
  `ensureAccountsLayout_()`: it inserted one real column once, refuses any
  layout it does not recognise, and runs from `getSheet_()`, the one door every
  function uses to reach that tab. Copy that pattern.
- **Rolling back past the `bridge_status` change:** delete column M on the
  Accounts tab by hand BEFORE running older code. Older code expects
  `account_id` in column N and would read dates as ids.
- **Never default a missing `balance-date` to "now".** It makes a dead account
  look freshly updated. Blank means unknown, which is treated as not updated.
- **`buildDashboard_()` builds every row before it clears the table.** Keep it
  that way: between the clear and the write, the manual entries exist only in
  memory.

## Check before pushing

```bash
node scripts/run-all.cjs
```

The one command (about 20 seconds). It runs, in order: the static checks
(`scripts/check.cjs`), the original behaviour tests (`scripts/test.cjs`, kept
exactly as written), the newer tests in `scripts/tests/` (golden outcomes
included), the test list (no test removed or renamed), the coverage floor, and
"changed code came with changed tests". It never touches the live sheet, Google,
the network or any credential: the project's files run against a stand-in for
Apps Script (`scripts/fake-apps-script.cjs`) with invented accounts. GitHub
Actions runs the same command on every push and pull request. **`TESTING.md` is
the manual** - read it before changing tests or the test tools.

Quality rules, for every change:

- **A bug fix comes with a test that fails without the fix**, and a planted bug in
  `scripts/mutations.cjs` that re-creates it (`node scripts/mutation.cjs` breaks
  the code on purpose and expects a test to notice).
- **A feature comes with tests**, in the same commit.
- **Tests are only added.** Never delete, rename or loosen one to get green; never
  lower `scripts/coverage-floor.json`; run `node scripts/run-all.cjs --update-names`
  after adding tests. Golden outcomes change only with
  `node scripts/golden.cjs --update`, on purpose, with the diff read.
- **Invented data only** in tests: `bridge.test`, `testuser` / `testpass`,
  `ACT-alpha-chk` and so on. Never a real account id, name, amount or token.
- **Never put a non-ASCII character or a backslash-u escape in a file you write**
  (the Write tool decodes them). Build such text with `String.fromCharCode`.
- **Passing does not deploy.** `clasp push` is the user's step.

GitHub files: the workflow and the pull request template live in `scripts/ci/`
and are copied to `.github/` by `node scripts/install-ci.cjs`, which the user runs.
The file tool that edits this folder refuses to write inside `.github/` on
purpose: a change to what runs on GitHub is the user's to make. `scripts/check.cjs`
fails if the installed copy differs from the one in `scripts/ci/`, or if the
workflow ever asks for more than read access, uses a secret, deploys, or sends
code anywhere. Do not push to GitHub, or change a GitHub setting, without being
asked.

None of `scripts/`, `.githooks/` or `.github/` is pushed to Apps Script:
`.claspignore` lists them, and `scripts/check.cjs` fails if it stops doing so.

## Deploy

```bash
clasp push
clasp open
```

Reload the spreadsheet afterwards, or the menus will not rebuild.
