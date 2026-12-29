# User guide: the sheet, its menus and what each one does

> **Public copy.** This is the README of the private working repository, kept
> as the guide to using the application in a sheet. It is written for the
> owner of that sheet. For what this repository is and how to run its checks,
> see [README.md](README.md).

Google Apps Script bound to the **Finance 7.0** spreadsheet. Pulls bank data via
[SimpleFIN](https://www.simplefin.org/), keeps accounts and transactions in sync,
builds a payment-planning dashboard, and draws balance charts — all from custom
menus in the sheet.

## Quick start

1. **Clone** this repo and install [clasp](https://github.com/google/clasp):
   `npm install -g @google/clasp`
2. **Authenticate:** `clasp login`
3. **Link** to your bound script project (create `.clasp.json` locally with your
   `scriptId`, or copy from an existing checkout). `.clasp.json` is gitignored.
4. **Push code:** `clasp push`
5. **Open the sheet**, reload, and use the **Finance** and **Plot** menus.

First-time sheet setup:

1. **Finance → Setup → Add institution bridge** — paste your SimpleFIN access URL.
2. **Finance → Setup → Repair sheet (filters & dropdowns)** — headers, filters,
   dropdowns, and `include` checkboxes.
3. **Finance → Setup → Install monthly balance trigger** — one-time; runs maintenance
   on the 28th of each month (see below).
4. **Finance → Update everything (report)** — first sync, then the planning view.

## Menus

### Finance

| Action | Purpose |
| --- | --- |
| **Update everything (report)** | The everyday action: update from every bridge, then rebuild the Dashboard. One short closing dialog: new accounts first, then the accounts that were **not updated**. Asks one Yes/No question first when accounts came back under a new id. Also saves the report as two PDF files in Drive (see "The report files") |
| **Update everything (no report)** | The same update, and no file is made |
| Setup → Update from bridges | Only the first half: sync accounts, daily balance snapshots, and transactions from **every** institution bridge |
| Setup → Rebuild Dashboard | Only the second half: refresh payment-planning rows (`include=TRUE` only) |
| Setup → Repair sheet | Reapply filters, validations, checkboxes after code updates |
| Setup → Retired ids: create or restore | Make the **Retired ids** tab, or put it back after it was deleted or damaged (from the script's backup copy). See "Retired ids" below |
| Setup → Add institution bridge | Register another SimpleFIN account (adds, never replaces) |
| Setup → Remove institution bridge | Forget a bridge's credential; Accounts rows are kept |
| Setup → Check institution bridges | Live-test every bridge; shows host, account count, OK/FAILED |
| Setup → Install monthly balance trigger | Create the day-28 automatic maintenance trigger |
| Setup → Check monthly trigger status | Confirm the monthly trigger is installed |

### Plot

Pick **Grouped** or **Stacked** and a dimension (Accounts, Type, Person, Category),
check items in the Plots selector, then **Show plot**.

Charts use balance snapshots on the **28th** of each month (fallback: **27th**, then
**29th**). Other daily Balance rows are kept for history but ignored by Plots.
Missing months show blank in the chart and are listed in the completion alert.

## Retired ids

When a bank re-issues an account under a new id, **Update everything** offers to
merge the two rows ("same account, new id"). The merge keeps your row and gives it
the new id - and writes the old id on the **Retired ids** tab. A bridge may go on
sending the old id for a long time as a dead account; with the record, the next
update recognises it, ignores it, and says so in one line, instead of adding it
back as a "new account" and pulling merged transactions back under it.

An id is ignored only when it is on the tab and active, is not on your Accounts
tab, and its data is dated, not in the future, old (more than a day behind) and
not newer than the day recorded. Anything else is let through **and** a warning
says why: when in doubt it warns rather than hides. Warnings from the monthly job
go to the monthly email and to the **Update log** tab, so they can be read later.
To stop using a line, type `no` in its `active` cell; do not delete it (deleted
lines are put back, with a warning). The tab is protected in warning-only mode: Sheets
asks "are you sure?" and then lets you edit. Details: `RetiredIds.js` and
`ARCHITECTURE.md`.

## Bridge status: which accounts were not updated

A bridge keeps returning an account with its last known balance even when it can
no longer get new data from the institution. So that an old number can never
pass for a current one, the Dashboard's first column says how far to trust each
row:

| Bridge status | Meaning |
| --- | --- |
| *(empty)* | The bridge has data from today or yesterday. |
| `M` | Manual account. You maintain it by hand. |
| `Error` | **Not updated.** The balance is a leftover. Open that account yourself. |

The **Accounts** tab shows the same status for every account, including the
ones you unticked in `include`, in its `bridge_status` column (M), next to
`last_updated`.

The same list leads the **Update everything** dialog and the monthly email. The
status is a small date formula, so it keeps judging itself: leave the sheet
un-updated for a day or two and every bridge account turns to `Error`, which is
the reminder to run **Update everything**. To colour it, add your own
conditional-formatting rule on column A ("Text is exactly `Error`").

An account that was not updated also gets no Balance snapshot that day, so the
charts show a gap rather than a made-up flat line.

## The update dialog: new accounts, and accounts under a new id

The dialog that closes **Update everything** only says what needs you. A section
with nothing to say is left out; on a quiet day it is three lines.

| Section | Meaning | What to do |
| --- | --- | --- |
| `NEW ACCOUNTS` | A bridge account **without a nickname**. It stays at the top of every update until you name it. | You know it: give it a nickname on the Accounts tab. You do not: check with the institution - an account you did not open may be fraud. |
| `SAME ACCOUNT, NEW ID` | A bridge re-issued an account under a new id, so it is in the sheet twice: your row (now `Error`) and a new row with no nickname, ending in the same digits. | Answer the Yes/No question (below). |
| `RENAMED BY THE INSTITUTION` | The bank changed an account's name. | Nothing; it is for your information. |
| `MISSING FROM THE ACCOUNTS TAB` | A row that was there is gone - since the last update, or during this one. | File → Version history shows when, and can bring it back. |
| `NOT UPDATED` | See Bridge status above. | Open those accounts yourself. |

**The Yes/No question.** When accounts came back under a new id, Update
everything asks once, listing each pair as *your name → the bank's new name*:

- **Yes** - your row keeps its nickname and everything you typed, and takes the
  new id and the live balance. Its balance history, transactions and chart
  colour move with it; the unnamed row is removed. If both rows had something
  typed in the same cell, yours stays and the dialog names what was dropped.
- **No** (or closing the dialog) - nothing changes; you are asked again at the
  next update.
- One of them is **not** the same account? Answer No and give its new row a
  nickname. A named row is always its own account.

There is no undo button; File → Version history can bring the sheet back. Two
candidates for one account are never guessed at - they are listed as new
accounts with a hint.

The numbers that used to fill this dialog (rows added and updated, the
bridge-by-bridge list) are in the log: Extensions → Apps Script → Executions.
They are also in the full report file (next section).

## The report files

**Update everything (report)** saves what happened as two PDF files in your
Finance folder in Drive, in a folder called **Reports**:

- `2026-12-03 09.10 Update - short.pdf` - what the closing dialog says;
- `2026-12-03 09.10 Update - full.pdf` - the same, plus the row counts and the
  bridge-by-bridge list.

Only the newest pair sits in **Reports**. When a newer pair is saved, the older
pair moves to **Reports / Archive / 2026-11** (the month in its name). Nothing is
ever replaced or deleted, and a file in Reports that this script did not make is
left alone. The monthly job makes the same pair (`Monthly` in the name) and
attaches both to its email.

**Update everything (no report)** does the same update and makes no file. If a
report cannot be saved (Drive is full, the folder was moved), the update still
counts as done, and the dialog says the report was not saved and why.

## Monthly automation (28th)

On the **28th of each month** (spreadsheet timezone), the installed trigger:

1. Fetches SimpleFIN and updates **Accounts**
2. Works out which accounts were **not updated**
3. Writes **Balance** tab snapshots for today (not-updated accounts skipped)
4. Archives **Balance** rows older than 12 months
5. Archives **Transaction** rows older than 2 months

An **email report** is sent: first anything about the list of accounts (a new
account, an account under a new id, a renamed or missing row - the job only
reports these, it never merges), then the accounts that were not updated (each
name links to its login page), then any step that failed, then what worked. The
short and the full report are attached as PDF files and saved in Drive (see "The
report files"). The Dashboard is not rebuilt by this job; run **Update everything**
before you look at it. Archive spreadsheets are
created automatically on first run (`Finance - Transaction Archive` and
`Finance - Balance Archive` in the same Drive folder as the main sheet when possible).

## Institution bridges (multiple SimpleFIN accounts)

SimpleFIN caps a single account at roughly **25 linked institutions** — banks,
credit cards, loans, brokerages, retirement plans. Past that limit you need a
second SimpleFIN account. Each one is an **institution bridge** here, and the
sheet reads them all.

Add one with **Finance → Setup → Add institution bridge**. It *adds*; existing
bridges are never replaced. **Update everything** then walks every bridge and
merges the results — nothing else changes, and you keep one Accounts tab, one
Dashboard, and one set of charts.

**If a bridge is unreachable**, the others still sync. The completion alert and
the monthly email name the failing bridge and its error. Nothing is deleted: the
affected accounts simply keep their last known balance until the bridge is back.

**Removing a bridge** deletes only its stored credential. Its Accounts rows stay,
along with all their Balance and Transaction history — they just stop updating.
Uncheck `include` to drop them from the Dashboard and Plots.

**Rotating a credential:** add the new URL as a bridge, confirm it with *Check
institution bridges*, then remove the old one.

> **Duplicate `account_id`.** Every tab joins on `account_id`, and SimpleFIN
> assigns ids per bridge, so two bridges could in principle issue the same id.
> Sync detects this, skips the second occurrence, and reports it rather than
> silently merging two accounts' history. If you ever see that warning, tell the
> two accounts apart before syncing again.

## Manual accounts

Type rows directly on the **Accounts** tab. Leave `account_id` blank. The script
assigns `manual-####` automatically on the next sync, dashboard rebuild, or plot
action and reports new ids in the completion alert.

Manual accounts are **not** written to the Balance tab by sync (SimpleFIN accounts
only). They appear in the Plots selector (current balance) but have no chart history
unless you add separate logic later.

## Documentation

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for the full data model, sync flow,
schema columns, code layout, security model, and phase status.

## Security

- Every SimpleFIN access URL lives in **Script Properties only** — never in cells,
  code, logs, or this repo. Each bridge's credential is stored under its own key
  (`SIMPLEFIN_URL_b1`, `SIMPLEFIN_URL_b2`, …), and the bridge list
  (`SIMPLEFIN_BRIDGES`) holds metadata only, so no single property ever contains
  every credential.
- Do not commit `.clasprc.json`, service-account keys, or `.cursor/mcp.json`.
- Share the spreadsheet by specific email only.

## Deploy

```bash
node scripts/run-all.cjs   # every automatic check, about 20 seconds - see TESTING.md
clasp push
clasp open   # opens the Apps Script editor
```

`node scripts/run-all.cjs` is the one command: static checks, all behaviour tests
against a simulated spreadsheet, the test list, the coverage floor, and a check
that changed code came with changed tests. GitHub runs the same command on every
push and pull request. Passing never deploys anything: `clasp push` stays your
step. Everything about the tests is in **`TESTING.md`**; the short checklist is
in `CONTRIBUTING.md`.

After `clasp push`, reload the spreadsheet and re-authorize if prompted (email scope
for monthly reports).
