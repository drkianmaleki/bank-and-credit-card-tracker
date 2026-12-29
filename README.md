# bank-and-credit-card-tracker

[![Tests](https://github.com/drkianmaleki/bank-and-credit-card-tracker/actions/workflows/tests.yml/badge.svg)](https://github.com/drkianmaleki/bank-and-credit-card-tracker/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22 or newer](https://img.shields.io/badge/node-22%2B-brightgreen.svg)
![Dependencies: none](https://img.shields.io/badge/dependencies-none-lightgrey.svg)

A Google Apps Script application that helps one household keep track of several
credit cards and bank accounts in a single Google Sheet, together with the test
system that makes it safe to change.

**Status, December 2026:** the application is in private, everyday use. This
repository is a cleaned public copy of the private working repository as it
stood on 3 December 2026, published so that the numbers below can be checked.
It is not a product, and nobody should rely on it for their own money without
reading "What it did not show".

## What it is

The sheet is the application. A script bound to it:

- pulls balances and transactions, read-only, from banks and card issuers
  through [SimpleFIN](https://www.simplefin.org/), from any number of SimpleFIN
  accounts;
- marks every account whose data is not current, so that an old balance cannot
  pass for a new one;
- reports what changed in the list of accounts without anyone typing: a new
  account (possibly fraud until it is named), an account the institution
  re-issued under a new id, an account it renamed, a row that disappeared;
- merges an account that came back under a new id, only after a Yes, in an
  order of writes that lets an interrupted run be finished by the next one;
- builds a payment-planning dashboard and monthly balance charts;
- once a month records balances, archives old rows and emails a report, and
  can save each update's report as two PDF files.

The application is 23 Apps Script files (about 8,900 lines with comments). The
larger part of this repository is what checks them: 38 Node scripts and test
files (about 15,000 lines), with no dependency beyond Node itself.

## The problem the tests solve

Apps Script has no compiler and one global scope, and it runs only inside
Google. A mistake shows up when someone clicks the menu item that needs it, in
a sheet that holds real balances. So the project carries a stand-in for the
parts of Apps Script it uses (`scripts/fake-apps-script.cjs`), loads the real
project files into it, and drives them with invented accounts:

- **528 tests**: 47 older ones and 481 newer ones in 22 areas. Among them are
  crash tests that cut an update at every single write and check that the next
  update finishes the job, and 13 "golden" outcomes that store the complete end
  state of a whole scenario.
- **A planted-bug catalogue**: 235 realistic bugs, each applied in turn to a
  scratch copy of the code. For each one, some test has to fail.
- **Ratchets**: a list of every test name (a test cannot be removed or renamed
  unnoticed), a coverage floor that can only rise, and a check that changed
  code came with changed tests.
- **Static checks**: every name resolves, no invisible character hides in the
  code, the manifest asks for no new permission, and the GitHub workflow stays
  read-only with no secret and no deploy step.

`TESTING.md` is the manual for all of it.

## What it showed

Measured on this public copy (Node 22, Linux):

| Check | Result |
| --- | --- |
| Tests | 528 of 528 pass (47 older, 481 newer) |
| Lines run by the tests | 93.5% (3,887 of 4,158) |
| Functions called by the tests | 94.8% (492 of 519) |
| Planted bugs noticed | 235 of 235 |
| Random one-operator changes noticed | 76 of 100 (seed 11) |

The first four are what `node scripts/run-all.cjs` and
`node scripts/mutation.cjs` print. The last is
`node scripts/mutation.cjs --sample 100 --seed 11`.

## What it did not show

- **The planted bugs were written alongside the tests.** 235 of 235 says the
  tests notice those 235 bugs. It does not say they would notice any bug. The
  random sample is the less flattering measure: 24 of 100 small random changes
  got through. `TESTING.md` records an earlier sample (84 of 100 on 2 December
  2026, before the report files were added) and how the ones that got through
  were read: most were changes nobody could see, and some were in code that
  needs Google. The sample is drawn from the code, so the two runs are not the
  same 100 changes.
- **Coverage means a line ran, not that it was checked.**
- **Nothing on Google's side is tested.** Formulas are not evaluated, charts
  are not drawn, Gmail does not render the email, no trigger fires, no quota or
  six-minute limit applies, and Google's PDF conversion is not run. The
  stand-in was not compared with the real services call by call. `TESTING.md`
  section 10 lists what has to be checked by eye.
- **Known gaps are pinned, not fixed.** `TESTING.md` section 11 lists 17
  behaviours the tests deliberately keep as they are. One is a security
  finding: text that comes from a bank and starts with `=` is written to a cell
  as it arrives.
- **One household, one sheet, one maintainer.** Nobody else has used or
  reviewed it. The SimpleFIN answers in the tests are modelled on what one
  setup returned in 2026.
- **This copy has never been deployed.** Its ids and addresses are
  placeholders and its test data are invented (see below).

## Run the checks

```bash
git clone https://github.com/drkianmaleki/bank-and-credit-card-tracker.git
cd bank-and-credit-card-tracker
node scripts/run-all.cjs     # must end with "Everything passed."
node scripts/mutation.cjs    # the 235 planted bugs; takes several minutes
```

Node 22 or newer. There is nothing to install. The checks use no network, no
Google account and no credential.

Using the application in a sheet of your own is possible but not supported:
`USER_GUIDE.md` describes the menus, `ARCHITECTURE.md` the data model, and
`Config.js` holds three placeholders to replace (the spreadsheet id, the Drive
folder id and the address the monthly email goes to).

## What was changed for this public copy

The private repository holds real account ids and stays private. In this copy:

- the spreadsheet id, the Drive folder id and the email address in `Config.js`
  are placeholders;
- the seven retired account ids and their account names in `Config.js` are
  invented pairs of the same shape, and the one test that pins them by
  fingerprint pins the invented ones;
- people, institutions, account names, last digits and a few typed amounts and
  notes in the tests are invented; the 13 golden outcomes were renewed and
  differ from the private ones only in the people's names;
- in the documents and code comments, the institutions, the dates of bank-side
  incidents and the account counts in the examples are invented stand-ins.

No test was removed, renamed or loosened, and the code was not changed apart
from those values and comments. Run against an untouched copy of the private
code, the tests, the coverage and the random sample give the same numbers as
above.

## How it was written

The code, the tests and the documents were written with AI coding assistants
under my direction. `CLAUDE.md` is the standing brief they worked from: it
records the design decisions and the working rules (plan before changing
anything, small diffs, the owner deploys).

Work on it ran from July to December 2026.

## Where things are

| Path | What it is |
| --- | --- |
| `*.js` | The Apps Script application |
| `scripts/run-all.cjs` | The one command that runs every check |
| `scripts/test.cjs`, `scripts/tests/` | The tests |
| `scripts/mutation.cjs`, `scripts/mutations.cjs` | The planted-bug check and its catalogue |
| `scripts/golden/` | The stored whole-scenario outcomes |
| `scripts/fake-apps-script.cjs` | The stand-in for Apps Script |
| `TESTING.md` | How the project is tested, and what the tests cannot see |
| `ARCHITECTURE.md` | Data model, flows and security model |
| `USER_GUIDE.md` | The menus and what each one does |
| `CLAUDE.md` | The brief the AI assistants worked from |

## Licence

MIT. See [LICENSE](LICENSE).
