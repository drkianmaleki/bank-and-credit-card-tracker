# CONTRIBUTING.md - the short version

Everything here is explained in full in `TESTING.md`. This page is the checklist.

## Before you push

```bash
node scripts/run-all.cjs
```

About 20 seconds. If it ends with "Everything passed.", go ahead. If not, do
not push: read the red lines at the bottom and fix the code (not the test) -
unless the rule really did change on purpose, in which case the test is updated
in the same commit and the commit message says why.

Switch on the automatic version of this check once, in this folder:

```bash
git config core.hooksPath .githooks
```

## The rules

1. **A bug fix comes with a test that fails without the fix** - and a planted
   bug in `scripts/mutations.cjs` that re-creates the bug, so the planted-bug
   check keeps proving a test would notice if it came back.
2. **A new feature comes with tests** in `scripts/tests/`, in the same commit.
3. **Tests are only added.** Do not delete, rename or loosen a test to get a
   green result. Do not lower `scripts/coverage-floor.json`. Run
   `node scripts/run-all.cjs --update-names` after adding tests and commit the
   changed `scripts/test-names.json` with them.
4. **Golden outcomes change only on purpose:** `node scripts/golden.cjs --update`,
   read the diff, commit it with the change.
5. **Invented data only.** No real account id, name, amount, login or token in a
   test, in the catalogue or in any file in this repository. Tests use
   `bridge.test`, `testuser` / `testpass`, `ACT-alpha-chk` and friends.
6. **Nothing here deploys.** A green check never changes the spreadsheet. Sending
   code to it (`clasp push`) is your step, after you have looked at the result.
   The GitHub workflow must stay read-only, with no secret and no deploy step;
   `scripts/check.cjs` fails if it does not.
7. **Changes to the GitHub workflow** are made in `scripts/ci/tests.yml`, then
   copied with `node scripts/install-ci.cjs` and committed together.

## After a push

- Open the Actions tab (or the pull request) and wait for the green ticks:
  "Tests (Node 22)", "Tests (Node 24)" and "Planted bugs (do the tests notice?)".
- Only after that decide whether to run `clasp push`, then do the two-minute
  check by eye listed in `TESTING.md` section 10.

## Commit messages

`[no-test-needed: <reason of at least eight characters>]` is accepted for a change
that cannot alter behaviour (a comment, a rename, the wording of a message no
test reads). The reason is printed by the check, so use it honestly.
