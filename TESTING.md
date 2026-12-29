# TESTING.md - how this project is tested, and how it stays that way

> **Public copy.** This file comes from the private working repository of this
> project and is written for its owner. In the examples, the names of
> institutions and accounts, the ids, the last digits, the dates of bank-side
> incidents and the account counts are invented stand-ins for the real ones.
> The engineering events and decisions described, and their dates, are real.

This is the reference for the automatic checks on the Finance 7.0 code: what
they are, how to run them, how to read a failure, what to do for every change,
and - just as important - what they cannot see. It is written to be read once
from the top and then used as a manual.

Written 2 Dec 2026. Numbers in the section "Where things stood on 2 Dec 2026"
will change as tests are added; everything else describes how the system works.

---

## Overview (read this first)

### The idea in one paragraph

The code in this folder runs inside Google Sheets, where a mistake costs real
money and real history: a wrong balance, a transaction filed under the wrong
account, a row that silently disappears. You cannot try a change out on the live
sheet without risking exactly those things. So the project carries its own
**safety net**: a stand-in for Google Sheets and Apps Script that runs on any
computer, a few hundred tests that drive the real project files against that
stand-in with invented accounts and invented banks, and a handful of rules that
make sure the net can only get tighter, never looser. One command runs all of it
in about twenty seconds. GitHub runs the very same command every time code is
pushed.

### The one command

```bash
node scripts/run-all.cjs
```

It needs only Node (version 22 or newer). There is nothing to install. It
never touches your spreadsheet, your Google account, SimpleFIN, the network or
any password: it only reads the files in this folder.

If it ends with "Everything passed.", the change is safe to push. If it ends
with a red list, **do not push** - read section 4 to see what broke.

### The five promises

1. **The same checks run in two places.** On your computer before you push, and
   on GitHub on every push and every pull request. Same command, same result.
2. **The checks cannot reach anything real.** They use invented accounts
   (`ACT-alpha-chk`), invented banks (`bridge.test`), invented logins
   (`testuser` / `testpass`) and a pretend spreadsheet. The GitHub job may only
   *read* this repository and holds no key or token.
3. **A green tick never changes your spreadsheet.** Passing tests do not deploy
   anything. Sending code to the sheet (`clasp push`) is always a step you take
   yourself, after you have looked at the result.
4. **The net only gets tighter.** A list of every test name is kept, so a test
   cannot be deleted or renamed unnoticed. The share of code the tests run (the
   coverage floor) can only rise. The "golden outcomes" (section 9) change only
   when you decide a change in behaviour is intended.
5. **Every fix and every feature brings its own test.** A check notices when
   code changed and no test did (section 3.6), and the pull request template asks
   which test would have caught the bug.

### The six steps inside the one command

1. **Static checks** - the code parses, every function and setting it mentions
   exists, no stray invisible character is hiding in it, the menus and the
   monthly trigger point at real functions, nothing needs a new Google
   permission, and nothing that must stay on your computer could be sent to
   Google.
2. **Older tests** - the 47 original behaviour tests, kept exactly as written.
3. **Newer tests** - everything in `scripts/tests/`: the retired-ids rules, the
   merge, balances, transactions, dates, the Dashboard, the monthly job,
   crashes in the middle of an update, odd characters, bank connection failures,
   and more. Includes the "golden outcomes".
4. **Test list** - every test that existed still exists, under the same name.
5. **Coverage floor** - the share of code the tests run has not fallen.
6. **Tests for changes** - if code changed in a commit, tests changed with it.

Separately, and slower (a few minutes), there is the **planted-bug check**:
the machine breaks the code on purpose, one realistic bug at a time, and
confirms some test notices every time (section 8). GitHub runs it too.

### What this cannot do

It cannot see Google's side: how Sheets draws a chart, what a formula
evaluates to, how Gmail shows the monthly email, whether Google lets a script
run for six minutes. Section 10 lists what has to be checked by eye, and how.
Section 11 lists behaviours the tests deliberately pin down even though they
are not what you would want ("known gaps").

---

## 1. The routine, in short

**Before every push** (about 20 seconds):

```bash
node scripts/run-all.cjs
```

**If something fails:** do not push. Read the red lines at the bottom (section 4),
fix the code, run it again.

**When you fix a bug:** first write a test that fails because of the bug (so you
see it fail), then fix the code until it passes, then add a planted-bug entry so
the check can never quietly lose that protection (sections 6 and 8).

**When you add a feature:** write tests for it in `scripts/tests/` in the same
commit. The coverage floor and the "tests for changes" step will complain if you
do not.

**After tests pass and you are happy:** push to GitHub, wait for the green tick
(about a minute for the tests, a few more for the planted bugs), and only then
decide whether to run `clasp push`. After `clasp push`, do the two-minute check
by eye from section 10.

---

## 2. What a test is, here

### The stand-in for Google

`scripts/fake-apps-script.cjs` imitates, in about a thousand lines, the parts of
Google Apps Script this project uses: spreadsheets with tabs, rows, columns and
cells; Script Properties; a clock you can set; `UrlFetchApp` (the bank
connection); pop-up dialogs and prompts you can pre-answer; the mail service; and
the creation of archive spreadsheets in "Drive". The test harness
(`scripts/harness.cjs`) loads the project's real `.js` files into it - all of
them together, in one scope, exactly as Apps Script does - and a test then calls
the real functions.

Because the real code runs, a test is not a model of the code: it IS the code,
with a pretend world around it.

### Invented data only

Every account, bank, id, amount and login in a test is made up. Banks are
`bridge.test` and `bridge2.test`. Logins are `testuser` / `testpass`. Account ids
look like `ACT-alpha-chk` and `ACT-delta-old`. The seven retired ids in `Config.js` are
never copied into a test: one test checks them against a *fingerprint* (a short
hash) of the merge log instead, so they can be verified without being written
down. (In this public copy the seven pairs are themselves invented, and the
fingerprint is that of the invented pairs.) A check in `scripts/check.cjs` refuses to pass if the workflow file could
read a secret, use the network, or deploy.

### The stand-in is strict on purpose

Real Google Sheets refuses some things that a lazy imitation would accept:
reading a range of zero rows, writing below the last row before adding rows,
inserting zero rows, a block of values whose size does not match the range. The
stand-in refuses them too (and `scripts/tests/fake-spreadsheet.test.cjs` proves it
does), so a code path that would fail in the real sheet fails in the test.

What the stand-in does *not* do: evaluate formulas, draw charts, apply
conditional formatting, enforce data validation, render email, or limit run time.
See section 10.

### The clock

Tests set "now" with `env.fake.setNow('2026-11-28T14:00:00Z')`. The project's time
zone is America/Chicago, and much of the date logic lives right at midnight
there, so several tests stand at 23:30 and 00:30 on either side of a day or month
boundary, and on the 25-hour day when the clocks go back.

---

## 3. The one command, step by step

When a step fails the command keeps going and runs the rest, so one run shows
everything that is wrong. The exit code is 1 if anything failed.

### 3.1 Static checks (`scripts/check.cjs`)

Apps Script has no compiler and one shared global scope: a misspelled function
or a missing setting only shows up when you click the menu item that needs it.
This step catches that class of mistake before anything runs. It checks:

- **Parsing.** Every file is valid JavaScript.
- **CONFIG references.** Every `CONFIG.SOMETHING.ELSE` the code mentions exists in
  `Config.js`.
- **Function resolution.** Every call to a private function `foo_()` resolves to a
  function that is defined.
- **Menu and trigger handlers.** Every menu item points at a real function, and
  the monthly trigger's function does not end in an underscore (Apps Script
  cannot run those from a trigger).
- **Characters.** No control character, invisible character, odd space, Unicode
  replacement character, non-character or lone half of a surrogate pair is in a
  pushed file. This exists because of a real incident: on 2 Dec 2026 a raw
  U+FFFF character slipped into `AccountChecks.js` (where the code meant to write
  its escape sequence). Node ran it happily, every test passed, and the first
  "Update everything" in the live sheet failed before it started. The line was
  rewritten with hex escapes and this check now refuses any such character.
  Ordinary visible letters (accents, symbols) are allowed.
- **Names defined twice.** In Apps Script two files defining the same function
  silently overwrite each other; the check fails if a name appears twice.
- **Loading together.** All files load in one scope, with no `require`, `import`,
  `export` or Node-only word in them.
- **Manifest.** `appsscript.json` still says V8, still names a time zone
  (America/Chicago today; every date in the project depends on it), declares no
  web app, no execution API and no outside library, and asks only for the five
  permissions it asked for before (spreadsheets, send mail, triggers, outside
  requests, Drive). A new permission fails the check until you add it to the
  allowed list on purpose (because Google will ask you to approve it again).
- **What never goes to Google.** `.claspignore` must list `scripts/**`,
  `node_modules/**`, `.github/**` and `.githooks/**`, so that no test file, hook
  or workflow can be sent to Apps Script. The workflow file is also inspected:
  it must run on every push and pull request (no branch, path or tag filter),
  ask for read-only access, call `node scripts/run-all.cjs`, and must not mention
  `clasp`, secrets, deploy, curl, wget, Google or SimpleFIN addresses.

A failure names the problem, the file and, where it can, the line. These are
real outputs from deliberate mistakes in a scratch copy:

```
Names defined twice
  FAIL  "toNumber_" is defined more than once: Subscriptions.js (function), Utils.js (function)

Characters
  FAIL  Subscriptions.js line 38, column 11: U+FFFF - a non-character (the Unicode standard says it is never text)

Manifest (appsscript.json)
  FAIL  appsscript.json: new permission(s): https://mail.google.com/ (add them to ALLOWED_SCOPES
        in scripts/check.cjs once you have decided you want them)

Function resolution
  FAIL  undefined function toNumber_  (used in AccountMerge.js)
```

Fix the code. There is nothing to "update" to make these pass - except the
permission list, which you change on purpose when you decide you want a new
permission.

### 3.2 Older tests (`scripts/test.cjs`)

The first 47 behaviour tests, from before this system existed. They are kept
exactly as they were, and are never edited to make a failure go away. (In this
public copy their test data - people, institutions, account names, last digits
and a few typed amounts and notes - were replaced with invented data; what each
test checks is unchanged.) They cover
the freshness rule (calendar days in the spreadsheet's time zone), the
Dashboard (the column move, Bridge status, frozen columns, refusing a layout it
does not know, a failure that cannot wipe the table), the update report and the
"Update everything" dialog, transaction dating, the menu, the monthly email
(the NOT UPDATED list, the subject, a hostile link that stays inert), the
Accounts tab (the column move, `bridge_status`, rows typed by hand, filters),
the account checks (new, renamed and missing accounts, and pairs) and the merge
(Yes, No, ambiguous candidates, and a merge that stops half-way).

### 3.3 Newer tests (`scripts/run-tests.cjs`)

Everything in `scripts/tests/`, one file per area: the area is the name you see
in the output (`dates`), and its file is `scripts/tests/<area>.test.cjs`
(`scripts/tests/dates.test.cjs`). Twenty-two areas, with what each is about:

- **account-checks** - the new-account alert, unknown accounts (including ones
  that share the last digits of an account you have), the "same account, new
  id" pair rule and the cases where nothing may be guessed, and what a newcomer
  is allowed to change (only its own row).
- **accounts-balances** - adding accounts once, keeping what you typed, balances
  and balance history, rows typed by hand, `include` unticked.
- **archive** - old transactions and balances move to per-year archive sheets;
  nothing is ever in neither place; running again moves nothing more.
- **boundaries** - the edges of rules: an empty tab, a list with exactly one
  entry, the first and last menu number, a tab with exactly one free row, the
  sixteenth and seventeenth chart colour.
- **characters** - accents, emoji, odd symbols and text that looks like a
  formula, in every place bank text is written.
- **crash and crash-fixes** - an update that is cut off at each point must leave
  the sheet consistent and the next update must finish the job without
  duplicates.
- **dashboard** - the Dashboard follows the Accounts tab; what you typed
  (Planned, Min payment, Extra, Statement Balance) and the Budget survive a
  rebuild; Total Planned and Remaining add up; a Dashboard it cannot use is
  refused untouched.
- **dates** - "current" means within one Chicago calendar day; midnight, month
  ends, the year change, and the two days a year when the clocks change.
- **edge-cases** - the exact edges of the retired-ids rule (what counts as a
  real day, the `active` cell, what "old" means), damaged or unsaveable backups,
  and similar corners of the monthly email.
- **fake-spreadsheet** - proves the stand-in refuses what real Sheets refuses.
- **golden** - the 13 whole-scenario outcomes (section 9).
- **monthly-job** - the automatic job on day 28: what it writes, what it
  reports, what it must not do, and what the email says.
- **plots** - the data behind the balance charts (the 28/27/29 rule, which months,
  which accounts a ticked list means).
- **reports** - the report files (`Reports.js`): the two PDFs and the line they
  add to the pop-up; the Reports and Archive folders, the rule that a file only
  ever moves (never replaced or deleted) and that a file with a name that is not
  ours is left alone; a Drive that fails at each step (the update still counts as
  done, and the pop-up says the report was not saved); the page itself (every
  line of the text, escaped, in the right colours, with the gaps that survive a
  converter that ignores margins); the two menu items; and what the monthly job
  adds - the account checks (which never ask, never merge and never move the
  baseline), the attachments, the warnings and the time limit.
- **retired-ids** and **retired-ids-flow** - the record, the seven seeded pairs,
  what protects it, and what the next update and the monthly job do about a
  retired id the bridges still send.
- **schema-and-tabs** - missing, deleted, short, wrongly ordered or damaged tabs.
- **simplefin** - connection failures, partial answers, unexpected data, the
  bridge menus.
- **tooling** - the test tools themselves (so a broken tool cannot pass quietly).
- **transactions** - importing, de-duplicating, date handling, account
  assignment, the nickname refresh.
- **update-log** - the "Update log" tab: what is recorded, when, and what is
  not recorded.

A failure looks like this (real output from a deliberate mistake, trimmed): the
name of the test, then what was compared. Here the code said a bridge account
whose data is from yesterday was "stale", and the test says it must be
"current":

```
  FAIL  freshness: today and yesterday are current; older, undated and manual are not
          AssertionError [ERR_ASSERTION]: yesterday

          'stale' !== 'current'
```

When the test compared two longer things, the output says where they first
differ:

```
  FAIL  the closing line says how many accounts were listed and how many are not updated
          AssertionError [ERR_ASSERTION]: values differ
              first difference at line 3
              expected:  [ 5, 1 ]
              actual:    [ 5, 2 ]
```

(The pair is accounts listed and accounts marked Error. "Expected" is what the
test requires - five listed, one not updated; "actual" is what the code, with the
mistake in it, produced - five listed, two not updated, because an account with
yesterday's data was wrongly called stale. Section 4 shows the whole run.)

### 3.4 The test list (`scripts/test-names.json`)

A file lists the name of every test. If a test disappears or is renamed, this
step fails and prints `MISSING` and the name that went missing - which is how you
find out that a refactor quietly deleted a check. A test that is new and not yet
on the list also fails the step, printing `NOT LISTED` and its name, with a
reminder to run:

```bash
node scripts/run-all.cjs --update-names
```

That *adds* new names to the list and never removes any. Commit the changed list
in the same commit as the tests. If you really do mean to retire a test (it
checks something that no longer exists), delete its line from the list by hand
and say why in the commit message, so a reviewer sees it.

### 3.5 The coverage floor (`scripts/coverage.cjs`)

A passing test suite says "nothing I look at is broken". It says nothing about
code no test looks at. This step runs all tests and measures, per file, which
lines and functions ran at least once. The numbers are compared with
`scripts/coverage-floor.json`; if the total, or any one file, fell below its
floor, the step fails.

```
TOTAL                      3887/4158    93.5       492/519
...
Coverage is at or above the floor (lines 93.4%, functions 94.7%).
```

The table above that line gives, for every file, the lines run out of the lines
there are, the percentage, and the functions called out of the functions defined;
below it the step lists the functions no test ever calls (today: mostly the
chart-drawing and menu-wiring code that needs Google, see section 10). If the
total or one file falls below its floor, the step fails and says so.

The floor is a ratchet: after a good run you may raise it with

```bash
node scripts/coverage.cjs --write-floor
```

It never lowers it. To see which lines no test runs: `node scripts/coverage.cjs --uncovered`.

Be honest about what the number means. "Covered" means "the line ran", not "the
line was checked". It is a floor, not a grade. The planted-bug check (section 8)
is what tests whether the tests *look hard enough*.

### 3.6 Tests for changes (`scripts/need-tests.cjs`)

Looks at the commits between a base (where this branch left `origin/main`; on
GitHub, the parent of the pull request or push) and `HEAD`:

- no project `.js` file changed - fine;
- project code changed *and* a test, a golden outcome or the test list changed -
  fine;
- project code changed and nothing about tests did - **fails**, unless a commit
  message in the range contains `[no-test-needed: <reason>]`, where the reason is
  at least eight characters (a comment fix, a rename, a message that is
  reworded). The reason is printed, so a reviewer sees it.

A script cannot judge whether the tests are *good*; it can only notice when there
are none. Goodness is the job of review and of the planted-bug check. With
nothing to compare with (a brand-new repository, a shallow copy) the step says so
and passes: it must never block a push because of its own limits. While changes
are not committed yet, it sees nothing to compare, so it passes - it works on
commits.

---

## 4. Reading a failure

Everything you need is at the bottom of the output. The SUMMARY block lists the
six steps and says which failed:

```
SUMMARY
========================================================================
  ok    1  Static checks       passed
  FAIL  2  Older tests         11 of 47 FAILED
  FAIL  3  Newer tests         9 of 407 FAILED
  ok    4  Test list           454 tests, none missing
  FAIL  5  Coverage floor      not measured - the tests failed first
  skip  6  Tests for changes   skipped - there is nothing to compare with (no origin/main yet, or a shallow copy).

3 step(s) FAILED - do NOT push.

  2. Older tests: 11 of 47 FAILED
     Fix the code, not the test. See TESTING.md.
  3. Newer tests: 9 of 407 FAILED
     Fix the code, not the test. See TESTING.md.
  5. Coverage floor: not measured - the tests failed first
     Coverage is measured by running the tests. Fix the failing tests (steps 2 and 3) and this step will run.
```

That run came from a deliberate mistake in a scratch copy: one comparison in
`Freshness.js` changed (`>` to `>=`) so that data from yesterday counted as stale.
One small mistake, twenty broken tests - eleven of the older ones and nine in
seven different areas of the newer ones (one of them the golden outcome of "bridge
down", and one the check that every planted bug still applies, because the
mistake removed the line a planted bug looks for): that is the point of having
tests spread over the whole project. Step 5 says "not measured"
rather than reporting a number, because coverage is measured by running the
tests and they failed first.

### Finding the broken test

Above the summary, the output of each step lists what failed. For the newer
tests there is a line per area (`dashboard  11 passed, 1 FAILED`) and then one
line per failed test, `FAILED  [area] name of the test`. The area is the test
file (`dates` is `scripts/tests/dates.test.cjs`), and the name is the text in
quotes after `test(` in that file. To find it:

```bash
grep -rn "balance history: one reading per account" scripts/tests/ scripts/test.cjs
```

To run only the failing area, or only tests whose name contains some words:

```bash
node scripts/run-tests.cjs dates
node scripts/run-tests.cjs "yesterday"
```

To stop at the first failure instead of listing all of them: `TEST_BAIL=1 node scripts/run-tests.cjs`.

### What to do about it

**Fix the code, not the test.** A test is a statement of how the sheet must
behave. When it fails, the code changed behaviour, and the question is "did I
mean to?".

- **I did not mean to.** The code is wrong. Fix it. This is what the tests are
  for.
- **I did mean to** (a rule has changed on purpose). Then the test is out of date,
  and changing it is part of the change: edit the test in the *same commit*, and
  say in the commit message what rule changed and why. If a golden outcome
  changed, renew it (section 9) in the same commit, so the diff shows exactly
  what is different for you.

Never delete or weaken a test only to make a red result green. The test list
(3.4), the coverage floor (3.5) and the planted-bug check (section 8) are there to
make that visible, but the rule is yours.

### On GitHub

Open the repository, click **Actions**, then the run with the red cross. Three
things tell you what broke, from quickest to most detailed:

1. **The run's summary page** has a "Quality checks" table: one line per step of
   the one command, PASS or FAIL, with the same wording as the SUMMARY block.
2. **Red annotations** at the top of the run: one per failed test ("Test failed:
   <name>", with the area and the first line of what was compared), and one for a
   missing or unlisted test or a fall in coverage. The annotation of a failed test
   points at its file in `scripts/tests/`.
3. **The log itself.** Click the failing job - "Tests (Node 22)", "Tests (Node
   24)", or "Planted bugs (do the tests notice?)" - and then the step with the red
   cross ("Run every check"). The text is exactly what the same command prints on
   your computer, with the SUMMARY block at the bottom.

On a pull request the same checks appear at the bottom of the page, with a
**Details** link to the same run.

---

## 5. GitHub

### What runs, and when

The workflow is called **Tests** and runs on every push (to any branch) and every
pull request, and can also be started by hand from the Actions tab
("Run workflow"). It has two jobs:

1. **Tests (Node 22)** and **Tests (Node 24)** - the one command, on two Node
   versions (your computer runs one of the newer ones; the machine this was
   developed on runs 22; a difference between them should show up here, not in
   the sheet). About a minute each.
2. **Planted bugs (do the tests notice?)** - runs the planted-bug check
   (section 8) after the tests pass. A few minutes. If a bug "gets through", this
   job fails and names it.

A newer push to the same branch cancels the run still going for the older one
(GitHub shows it as cancelled, not as failed); only the newest run matters. A job
that hangs is stopped after 15 minutes (30 for the planted-bug job).

The workflow asks GitHub for read-only access to the repository and nothing
else. It has no secrets, uses no network beyond fetching Node and the code, and
contains no deploy step. `scripts/check.cjs` fails if a future edit ever changes
that.

### Where the workflow file lives (and why there are two copies)

GitHub reads workflows from `.github/workflows/`. The workflow's *source* sits in
`scripts/ci/tests.yml` (and the pull request template in
`scripts/ci/pull_request_template.md`), and one command copies them into place:

```bash
node scripts/install-ci.cjs
```

Run it once, and again whenever you change a file in `scripts/ci/`. It is safe
to run twice. `scripts/check.cjs` insists the installed copy and the vetted copy
are identical, so they cannot drift.

The reason for the two places: the tool that edits files here on your behalf
refuses to write inside `.github/` - a deliberate guard, so that a change to what
runs on GitHub is always something you do yourself with your own hands. The
two-copy arrangement keeps that property and is checked by the machine.

### Branch protection and your GitHub plan

The goal is that nothing reaches `main` unless the checks passed. GitHub's
branch protection ("Require status checks to pass before merging", plus "Require
a pull request before merging") does exactly that. Whether it is available
depends on the plan and on whether the repository is private. As of 2 Dec 2026
GitHub's own documentation says protected branches are available for **public**
repositories on GitHub Free, and for **public and private** repositories on
GitHub Pro, Team and Enterprise. The working repository this was written
for is private, because it holds real account ids; this public copy holds
invented ones.

- **On GitHub Pro (or above):** in the repository go to Settings, then Branches
  (or Rules, then Rulesets), add a rule for `main`, tick "Require a pull request
  before merging" and "Require status checks to pass before merging", and select
  the three checks named above. Tick "Require branches to be up to date before
  merging".
- **On GitHub Free with a private repository:** the rule cannot be enforced by
  GitHub. The fallbacks that are in place: the pre-push hook (below), which stops
  a failing push from leaving your computer; the habit of pushing to a branch
  first and merging only after the green tick; and the red cross itself, which
  GitHub emails you. These rely on you, not on GitHub - which is the honest
  difference.

### The pre-push hook

`.githooks/pre-push` runs the one command before any `git push` and cancels the
push if it fails. Switch it on once in this folder:

```bash
git config core.hooksPath .githooks
```

To skip it for one push (not advised): `git push --no-verify`. GitHub runs the
checks regardless, so the hook is a convenience: you hear about a problem in
seconds, not minutes.

### Line endings

`.gitattributes` makes Git store every text file with Unix line endings, so a file
saved on Windows does not show up as "everything changed" and the same code gives
the same result on your Windows computer and on GitHub's Linux machines.

### Cost

(Written for the private working repository.) GitHub gives a Free account an allowance of Actions time on private
repositories (GitHub counts it as 12 US dollars of Linux usage a month, roughly
2,000 minutes). One push costs a handful of minutes. If you ever run short, the
planted-bug job is the one to reduce (for example, run it only on pull requests).

---

## 6. Rules for every change (the permanent quality-control process)

### A bug fix

1. Reproduce the bug as a test that **fails**. Run it and see it fail - a test
   you have never seen fail proves nothing.
2. Fix the code until it passes.
3. Run `node scripts/run-all.cjs`.
4. Add a **planted bug** that re-creates the bug (section 8), so the check
   confirms, from now on and on every push, that a test would notice if the bug
   ever came back.
5. Mention the test in the commit message. The pull request template asks
   "Which test would have caught this?" - answer with its name.

### A new feature

Write the tests in the same commit: the normal path, the edges (empty, one,
many; first, last; midnight; no tab; a damaged tab), and "what if this fails half
way". Add planted bugs for the rules that matter most. If the feature changes
what the sheet ends up holding in a whole scenario, renew the golden outcome
(section 9) and look at the diff.

### Changing behaviour on purpose

The tests that fail are the list of things you are changing. Update each in the
same commit and say why. Renew golden outcomes only with
`node scripts/golden.cjs --update`, read the diff it makes, and commit it with the
change.

### Things that are never done to make a check pass

- Deleting or renaming a test (the list in 3.4 catches it).
- Lowering `scripts/coverage-floor.json`.
- Loosening an assertion until it cannot fail.
- Skipping the pre-push hook as a habit.
- Putting a real account id, name, amount, login or token into a test or into
  `scripts/mutations.cjs`. Invented data only.
- Adding a deploy step, a secret or a network call to the workflow.

### Commit messages

End every commit message the way you normally do. Use
`[no-test-needed: <reason of at least eight characters>]` only for changes that
cannot change behaviour (a comment, a rename, wording of a message no test
reads), and mean it: the reason is printed in the check.

---

## 7. Writing a test

### Where it goes

Tests are in `scripts/tests/<area>.test.cjs`. Pick the file whose area fits, or
make a new one (it is picked up automatically). The older 47 tests stay in
`scripts/test.cjs` and are not extended.

### The shape of a test

```js
'use strict';
const assert = require('assert');
const { suite, makeEnv, same } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const test = suite('archive');          // the area: the name shown in the output

test('empty tabs: with only a header the archive has nothing to do', () => {
  const env = makeEnv();                // the pretend Google, with every project file loaded into it
  F.seedHousehold(env);                 // the invented household: accounts, a balance, a transaction, a bridge
  const sheet = env.fake.sheet('Transaction');
  sheet.deleteRows(2, sheet.getLastRow() - 1);      // only the header row is left
  same(env.ctx.archiveOldTransactions_(), { archived: 0, duplicates: 0, undated: 0, years: [] });
  assert.strictEqual(env.fake.otherBooks().length, 0, 'no archive spreadsheet was made for nothing');
});
```

`makeEnv()` gives a brand-new world each time, so tests cannot affect each other.
`env.ctx` holds the project's functions - private ones too, so a test can call
`archiveOldTransactions_()` directly. `env.fake` is the pretend Google: its
sheets, properties, alerts, logs, mail and the clock. `env.CONFIG` is the
project's settings, and `env.run('...')` evaluates a line of code inside that
world (for a top-level `const`, which `env.ctx` does not show).

### The helpers worth knowing

All of them are in `scripts/harness.cjs` (the world, comparisons, failure
injection) and `scripts/fixtures.cjs` (the invented household). Look at a few
existing tests next to the one you are writing: copying the shape of a neighbour
is the quickest way.

- `F.seedHousehold(env, options)` - the standard invented household: four bank
  accounts (two at Alpha Bank, a credit union card, an old card that stopped
  updating in August) and one row typed by hand (Rent), two balance readings, one
  transaction, a Dashboard, and one bridge (`bridge.test`) that answers with that
  household. Options add accounts
  (`accounts`), balance rows (`extraBalance`), transaction rows
  (`extraTransactions`), skip the Dashboard (`noDashboard`), or change what the
  bridge says (`body`).
- `F.seedBridges(env, hosts, handler)` - register bridges and decide what each one
  answers; `handler(host, url)` returns `{ code, body }`, so a test can make a
  bridge fail, return half an answer or return nonsense.
- `F.rawAccount(env, id, name, org, balance, iso, transactions)` and
  `F.rawTx(env, id, iso, amount, description)` - what a bridge sends;
  `F.txRow(env, iso, nickname, amount, description, accountId, transactionId)` and
  `F.balRow(env, iso, accountId, name, balance)` - what a row on the Transaction or
  Balance tab looks like.
- `F.accountsById(env)`, `F.transactionsById(env)`, `F.dashboardById(env)`,
  `F.balanceLines(env)`, `F.retiredRows(env)`, `F.updateLogRows(env)` - read a tab
  back as plain data.
- `env.fake.setNow('2026-11-28T14:00:00Z')` sets the clock (every test starts at
  Saturday 28 Nov 2026, 08:00 in Chicago); `env.fake.D(iso)` makes a date the
  project's code will accept; `env.fake.epoch(iso)` gives the UNIX seconds a bridge
  sends.
- `env.fake.answerQuestions('YES')` (or `'NO'`) and `env.fake.answerPrompts('2')`
  (`null` closes the box) - pre-answer a yes/no question or a typed prompt. The
  alerts that were shown are in `env.fake.state.alerts`, the mail sent in
  `env.fake.state.mails`.
- `tabState(env, ['Accounts', 'Balance'])` - one comparable text of whole tabs; use
  it to prove "nothing changed". `dataRows(env, tab)` - the rows below a header.
- `structuralProblems(env)` - looks for a half-written sheet: a missing header, an
  account id twice, a transaction id twice, a day twice for one account, a row cut
  short. An empty list means sound.
- `armWrites(env, n)` makes the n-th change to the spreadsheet fail (before it
  changes anything, the way Google's own failures look); `countWrites(env, fn)`
  says how many changes `fn` makes. The `crash` tests cut an update at every one of
  its writes, one after the other, and check that nothing is left broken and that
  the next update finishes the job. `scripts/tests/crash-fixes.test.cjs` also has
  `failOnce(env, predicate)` for "make the next write that looks like THIS fail".

### Traps to avoid

- **Dates and arrays from inside the project are another "realm".** A `Date`
  made by the project's code is not `instanceof Date` in the test, and `assert`'s
  deep comparison trips over that. Use `same(actual, expected)` to compare (it
  looks at the content), and `env.fake.D('2026-11-28T14:00:00Z')` to make a date
  for the project.
- **Build odd characters from their numbers.** `String.fromCharCode(0xe9)` rather
  than the letter itself or an escape sequence, as `characters.test.cjs` does:
  what is on disk stays plain ASCII, and no editor or tool can quietly turn an
  escape into the real character and hide what the test is about.
- **Assert on what matters, with a message.** `assert.strictEqual(a, b, 'the old
  id was pulled back')` makes a red result explain itself.
- **A test must not depend on today's date.** The clock is set for you; set it
  yourself (`setNow`) when the test is about a particular day or hour.
- **Use invented ids and hosts only** (`ACT-alpha-chk`, `bridge.test`).

### "Known gap" tests

Sometimes the code does something you would not choose, and nobody has decided
to change it. The test pins the current behaviour and is named
`known gap: ...`, with a comment saying what a fix would look like. When the code
is fixed, the test is changed *on purpose*. Section 11 lists them.

---

## 8. Break it on purpose (the planted-bug check)

### Why

A suite that passes proves little unless it would fail when something is wrong.
`scripts/mutation.cjs` plants one realistic bug at a time into a scratch copy of
the project (a date rule off by a day, a safety check removed, a merge that moves
the wrong rows), runs the checks and tests against that copy, and expects them to
fail. A bug that **gets through** means a test is missing or too weak.

Your real files are never touched: the work happens in a temporary folder that is
deleted afterwards. Nothing reaches Google, GitHub or the sheet.

### Running it

```bash
node scripts/mutation.cjs                    # the whole catalogue; exit 1 if any bug gets through
node scripts/mutation.cjs retired            # only bugs whose id, area or description has "retired"
node scripts/mutation.cjs --list             # show the catalogue, run nothing
node scripts/mutation.cjs --slice 1-40       # only the 1st to 40th bug (to run it in pieces)
node scripts/mutation.cjs --jobs 2           # two scratch copies at a time
```

The whole catalogue takes five to six minutes on two processors (the GitHub run
shows the real time). Each line of the result says which
test noticed the bug:

```
  caught       merge-nickname-not-carried   <- newer tests: retired-ids-flow: merge: EVERY transaction ...
  GOT THROUGH  bound-colour-overlap
```

A **stale** entry (the code it breaks has changed, so it no longer applies) fails
too: the catalogue has to follow the code.

### Adding one

Entries are in `scripts/mutations.cjs`:

```js
bug('merge-nickname-not-carried',            // a unique id
    'accounts',                              // an area
    'AccountMerge.js',                       // the file to break
    'copy[nickIdx] = displayByNewId[newId];',// text that occurs EXACTLY once in that file
    '',                                      // what it becomes
    'merged transactions keep the unnamed row\'s label instead of your nickname');  // what would go wrong
```

Other shapes: `bugRe` (a regular expression), `appendTo` (add text), `newFile`
(plant a new file, for "what must never be pushed" rules; a file that is MEANT to
be there once the GitHub files are installed, such as `.github/workflows/tests.yml`,
must be marked `{ mayExist: true }` as a last argument, or the list calls the entry
out of date as soon as `node scripts/install-ci.cjs` has run - a dry run of the
first push found exactly that). `bug(..., { all: true })` changes every occurrence. Make the bug *plausible* - something a tired person
could write - and make the description say what the person using the sheet would
see go wrong.

After adding it, run just that one: `node scripts/mutation.cjs <part of the id>`.
It must say **caught**. If it says GOT THROUGH, you have just found a missing
test: write it, then run it again.

### Random bugs

```bash
node scripts/mutation.cjs --sample 100 --seed 11
```

flips 100 random comparisons and operators (`<=` to `<`, `&&` to `||`, `true` to
`false`). This is for *hunting*, not a pass/fail gate: some flips change nothing
that matters (a flip inside a message, or `>` to `>=` where both give the same
answer) and always get through. Look at the ones that did, decide which are real,
and write tests for those. It is how the "boundaries" tests were found.

### What the planted bugs cannot see

They only catch what the stand-in can see. A bug in the way a chart is drawn, or
in a formula, is invisible to them (section 10).

---

## 9. Golden outcomes

`scripts/golden/` holds thirteen stored outcomes of whole scenarios, written as
readable JSON, one file each:

- an update with one new account; the same update run twice; the next day with
  new data;
- Update everything where there is nothing to merge but you had typed values;
- Update everything with a merge, answered Yes; answered No; and a merge followed
  by a second update;
- Update everything when the bridge is down;
- a Dashboard rebuild with typed values and an account left out;
- the monthly job with one bridge down, and with old rows to archive;
- the archives themselves;
- bank text with accents, emoji and symbols.

Each file is the complete state of the pretend world at the end of the scenario:
the cells of the tabs it touched, the archive spreadsheets, the Script Properties
stored (with invented credentials), the pop-ups that were shown and the emails
that were sent.

Why they exist: ordinary tests check a few facts each. A golden outcome checks
*everything*, so a change that quietly alters something nobody thought to test
shows up as a changed line.

```bash
node scripts/golden.cjs            # compare: lists what CHANGED
node scripts/golden.cjs --update   # renew the stored outcomes - only when the change is intended
```

If a golden outcome fails, read what changed. If it is what you meant, renew and
commit the new JSON with the code: the review of that commit then shows exactly
what is different for you. If it is not, you found a bug.

---

## 10. What cannot be tested automatically, and how to check it by hand

The tests run in a stand-in; some things only exist in the real Google Sheet.
Here is each one, why it escapes, and the quickest honest check.

### After every `clasp push` (about two minutes)

1. **Reload the spreadsheet.** The Finance menu must appear. (Menus rebuild only
   on reload.)
2. **Finance, then Update everything (report).** It must finish and show the
   short pop-up, with no "Script ... experienced an error", ending with the line
   "Report saved in Finance / Reports (a short and a full PDF)." If it asks "same
   account, new id?", read it before answering. ("Update everything (no report)"
   is the same update without that line and without any file.)
3. **Accounts tab.** No new unnamed rows you do not recognise; the Bridge status
   column is filled; none of the seven retired old accounts is back.
4. **Dashboard.** The numbers at the top - Budget, Total Planned, Remaining - show
   numbers, not `#REF!` or `#VALUE!`. (Formulas are evaluated by Google; the
   tests check the cells hold the right formulas and inputs, not what Google
   computes from them.)
5. **Update log tab** (if it exists): a clean run adds nothing to it (it records
   only warnings and errors); if the pop-up showed a warning, there is a row
   with the same words.
6. **Drive, the Finance folder, Reports** (after "Update everything (report)"):
   one short and one full PDF, named like `2026-12-03 09.10 Update - short.pdf`.
   Open both and look: all the text is there, nothing is cut off, the headings of
   what needs you (NEW ACCOUNT, NOT UPDATED, ...) are red or amber, and the
   blocks are not run together. Run it a second time: the first pair must now be
   under Reports, Archive, the month - moved, not gone.

### Only when the change touched one of these

- **Charts (Plot, then Show plot).** Charts are drawn by Google. Check that each
  type draws, that colours differ between lines, and that a month with no
  reading is a gap. The tests check the data behind the chart, not the picture.
- **Conditional formatting, frozen columns and column widths after a column
  insert** (Accounts, Dashboard). Sheets decides how formatting moves; tests only
  check values.
- **Dropdowns (data validation).** That the Type, Person, Category lists offer
  what the Config tab holds.
- **The Retired ids tab protection.** Try typing in a cell: Sheets must show a
  warning before accepting it (protection is warning-only on purpose, so you can
  edit it intentionally). If the tab is ever deleted or damaged, Finance, then
  Setup, then "Retired ids: create or restore" rebuilds it from the backup the
  script keeps.
- **Text-formatted date columns.** Retired ids stores dates as text so Sheets
  does not turn them into dates; look that `last_data_on` still reads like
  `2026-11-06` and not like a date Sheets has reformatted.
- **The monthly email.** Read the email that arrives on the 28th at 08:00 in
  Gmail: the HTML tables, links, the WARNINGS block and the subject line. Gmail's
  rendering is not simulated. (To see it sooner, the Apps Script editor can run
  `runMonthlyMaintenance` by hand - but that is the real job: it writes today's
  balance readings and sends the real email.)
- **The report PDFs.** Google turns the page into a PDF, and how that looks is
  Google's doing. The tests check the page the script hands over (every line,
  escaped, the colours, the gaps), not the picture. The page is written to
  survive a converter that ignores CSS margins (gaps are empty lines,
  indentation is spaces), but only a real run shows what Google does: the
  pictures shown before the first deploy came from a browser and from
  LibreOffice, not from Google. After any change to the layout, or if the files
  ever look wrong, open one short and one full report and look.
- **Drive.** That `CONFIG.REPORTS.FOLDER_ID` is still your Finance folder, that
  the script may write there (the `drive` permission is already in
  `appsscript.json`), that older pairs move into `Archive/YYYY-MM` and nothing
  is lost, and that Drive has room. The stand-in has a folder tree that behaves
  as the tests expect; it has not been compared with the real service call by
  call (`getFoldersByName`, `createFile`, `moveTo`).
- **The attachments of the monthly email.** Both PDFs arrive, open, and are the
  same files that were saved in Reports. Gmail's handling of attachments is not
  simulated.
- **Triggers.** Finance, then Setup, then "Check monthly trigger status", and the
  Triggers page of the Apps Script editor: the monthly trigger exists and its
  function is the right one. The tests cannot see Google fire a trigger.
- **Permissions.** After a change to `appsscript.json`, Google asks you to
  approve again; the static check fails on any new permission so you notice.
- **Time limits and quotas.** A real Update everything takes about a minute (the
  one that merged seven pairs on 2 Dec 2026 took 74 seconds); Apps Script stops a
  run at six minutes, and limits mail and fetch counts per day. If you add
  bridges or accounts, time one run. The stand-in has no clock for run time.
  The report adds two PDF conversions and some Drive calls to a run; the monthly
  job skips the PDFs when it has already run four minutes
  (`CONFIG.REPORTS.MONTHLY_MAX_RUN_MINUTES`) so its email still goes out. Time
  the first real runs after the report files are deployed.
- **The size of a cell or a property.** Sheets refuses a cell over 50,000
  characters, and one Script Property holds only about 9 KB; that is why the
  Retired ids backup and the accounts baseline are stored in pieces. The stand-in
  does not enforce either limit, so a change that stores a lot more text needs a
  look at the real sheet.
- **A change in what SimpleFIN sends.** Finance, then Setup, then "Check
  institution bridges" is the live test; the tests use invented answers shaped
  like what SimpleFIN sent when this was written.
- **Real partial failures.** The crash tests cut an update at every write the
  code makes; a real failure (Google outage, quota) may cut it somewhere
  unforeseen. After any failed run, run Update everything again and look at the
  Accounts, Balance and Transaction tabs for duplicates.
- **A question the stand-in answers differently from Google.** For example,
  whether Google refuses to insert zero rows (the stand-in refuses by design; it
  has not been verified against the real service). If the sheet behaves
  differently from a test's expectation, the stand-in is the thing to fix.

---

## 11. Known gaps (pinned, not endorsed)

Each of these is a behaviour the tests deliberately keep as it is, with a test
named `known gap: ...` (or noted in the test's comment). A decision to fix one
means changing that test on purpose.

1. **A bridge account that arrives with no balance blanks the stored balance.**
   A partial answer from a bridge - the account is there, its balance is not -
   overwrites the good balance on the Accounts tab with an empty cell.
2. **Bank text that starts with `=`, `+`, `-` or `@` is written as it is.** In
   Google Sheets a leading `=` is read as a formula. A payment memo is text that
   someone else chose. This is a **security finding**: the Update log and Retired
   ids tabs already protect their text; the bank text (descriptions, payees,
   memos, account names) does not. The candidate fix is to prefix such text with
   an apostrophe on write - mindful that "has the bank renamed this account?" and
   transaction matching compare the stored text.
3. **A transaction id sent twice in one answer is added twice.** Duplicates are
   checked against rows already on the tab, not against the rest of the same
   answer. The next update does not add a third.
4. **An account or transaction that arrives with no id gets the id "undefined".**
5. **Errors the bridge reports next to good data are logged and the update goes
   on, but they are not in the pop-up.** (They are in the run log.)
6. **An account dated in the future counts as current.** A bridge with a wrong
   clock cannot be told from a fresh one.
7. **A Balance date stored as text is not recognised as "today"**, so that day
   gets a second reading (and then stays at two).
8. **The headers of Balance and Transaction are not checked during an update.**
   Columns are used by position. The Accounts tab's headers are checked.
9. **An old Balance row with a date but no account id is dropped from the live
   tab and counted as "already archived".** The archive needs an account id, so
   such a row is neither written to the archive nor kept (the archive spreadsheet
   is created even so). It belongs to no account, so no account's history is
   lost, but it is not "history preserved" either.
10. **A cut between making an archive spreadsheet and remembering it leaves one
    empty extra spreadsheet in Drive.** Nothing is lost; delete it by hand.
11. **A monthly report that cannot be sent leaves a trace only in the run log
    (seven days), not on the Update log tab.**
12. **A blank tick would match every account whose type, person or category is
    blank.** It cannot happen today because the lists stop at the first blank.
13. **The pair rule does not compare banks.** Two accounts with the same last
    digits are offered as "same account, new id" even at different banks - the
    question shows both names so you can answer No. (This one is deliberate.)
14. **The monthly job adds an unknown account silently** (the next manual update
    reports it as new), does not import transactions and does not rebuild the
    Dashboard. The monthly job's purpose is the balance reading; whether it
    should do more is yours to decide.
15. **A write that the self-healing code swallows leaves a trace only in the run
    log.**
16. **The "merge unfinished" flag is set at one point only.** It is the flag that
    stops the update rebuilding the Dashboard after a half-finished merge, and it
    is set when the merge stops while merging the Accounts rows - the one point
    where the Dashboard's saved entries have already moved to the new ids. The
    crash test cuts a merge at every single change and checks that nothing you
    typed is lost, and it passes; but a future change to the order of the merge's
    steps must keep this in mind.
17. **The archive cutoff rolls past a missing day at the end of a month.**
    Harmless.

---

## 12. Troubleshooting

**Step 6, "Tests for changes", fails.** Code changed and no test did. Add a test,
or - if the change really cannot alter behaviour - put
`[no-test-needed: <reason>]` in a commit message.

**"BELOW THE FLOOR."** New code is not run by any test. Run
`node scripts/coverage.cjs --uncovered` to see which lines, and write tests.
Do not lower the floor to get past it.

**"MISSING <name>" or "NOT LISTED <name>" in step 4.** A test was renamed or
deleted (MISSING), or added without being put on the list (NOT LISTED). See 3.4.

**"Names defined twice."** Two files define a function or constant with the same
name. One silently replaces the other in Apps Script. Rename one.

**A failure under "Characters" (`<file> line N, column M: U+XXXX ...`).** An
invisible or damaged character is in a pushed file. The message gives the file,
the line, the column and the character's code. Retype the line, or - if the
character is meant to be there - write it in the code as an escape sequence
instead of the raw character.

**A failure under "Manifest" ("new permission(s): ...").** `appsscript.json` asks
Google for something new. If you want it, add it to `ALLOWED_SCOPES` in
`scripts/check.cjs`; Google will ask you to approve it once.

**It passes on your computer and fails on GitHub (or the reverse).** Look at the
Node version first (GitHub runs 22 and 24). Then line endings: `.gitattributes`
should prevent trouble, but a file saved with Windows line endings before it was
added can differ. Then a test that depends on the date or the time zone - the
clock must be set in the test.

**The planted-bug job fails but the tests pass.** A bug got through: the job names
it. Write the missing test (section 8). If an entry is "stale", the code it breaks
was changed - update the entry.

**The checks look frozen.** The planted-bug check takes minutes; `run-all` takes
about twenty seconds. If `run-all` takes much longer, something is looping: run
`node scripts/run-tests.cjs <area>` to find the area.

**You changed `scripts/ci/tests.yml` and GitHub did not notice.** Run
`node scripts/install-ci.cjs` and commit `.github/workflows/tests.yml` as well.

---

## Where things stood on 3 Dec 2026

The report files (`Reports.js`) are live: committed as `5022261` (a commit of the private working repository) and deployed on
3 Dec at about 12:15. The numbers below are those of the working folder when it
was committed.

- **Tests:** 47 older and 481 newer, 528 in all, all passing on Node 22 and on
  Node 24. About 25 seconds (the whole `run-all`, coverage included). On 2 Dec
  there were 457 (47 and 410); the new `reports` area has 71 tests.
- **Coverage:** 93.5 percent of lines (3,887 of 4,158) and 94.8 percent of
  functions (492 of 519), up from 64.7 percent of lines before the test work and
  from 92.9 percent on 2 Dec. The floor is 93.4 and 94.7. `Reports.js` is at 100
  percent. Lowest files: `Plots.js` (59.9 percent: the chart drawing, which needs
  Google) and `Menu.js` (75.6 percent: menu wiring and pop-ups).
- **Planted bugs:** 235 in the catalogue (183 on 2 Dec; 51 are new, for the
  report rules; two older entries were changed on purpose with the menu); all 235
  caught. The whole run takes five to six minutes on a two-processor machine,
  which is what GitHub gives you.
- **Older expectations changed on purpose (seven, each with a comment in its
  file and the reason in the commit message):** the Finance menu now has two
  "Update everything" items before Setup (one test in `scripts/test.cjs`, and the
  planted bug `menu-points-nowhere` now aims at the no-report item); the monthly
  email now lists new accounts and its subject ends with `, N new account(s)`
  (three tests in `scripts/test.cjs`: the normal email, the FAILED email and the
  "monthly job performs the move too" test); and two expectations in
  `retired-ids-flow.test.cjs` (a subject pattern, and the characterisation test
  that pinned "the monthly job does not mention the new account", whose name was
  kept). No test was deleted, renamed or loosened, and the golden outcomes did not
  change.
- **Random bugs** (measured on 2 Dec, not repeated since; 100 flips, seed 11): 84 caught and 16 got through; at the first
  attempt only about 59 caught, and 75 after the first round of new tests. Of the
  16: six change only the wording of an error message (`e && e.message`, which
  differs only when something throws plain text instead of an error); eight change
  nothing anyone could see (`>` inside a message, `>=` where both give the same
  answer, deleting a property that is not there, a check that is redundant); and
  two sit inside the chart-drawing code that needs Google (a chart colour, and the
  refusal to stack a chart that mixes positive and negative balances - the check
  itself, `plotsDataMixedSign_`, is tested). None is a gap worth a test today;
  the six message-wording ones would be caught by a test that makes the code
  throw plain text, if that ever matters.
- **Before the new tests existed:** the same tests run against the code as it was
  before this work: 127 of the then 387 newer tests failed on the old code, which
  is the measure of what the work fixed or added.
