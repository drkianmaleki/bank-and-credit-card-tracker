## What this changes, in plain words

<!-- Two or three sentences. What will be different in the spreadsheet? -->

## Which test would have caught it?

<!--
A bug fix: the name of the test that FAILED before this change and passes now.
A new feature: the tests that describe it.
Something that cannot be tested here (how Google draws it, how Gmail shows it):
say so, and say how you checked it by hand (see TESTING.md, section 9).
-->

## Checklist

- [ ] `node scripts/run-all.cjs` passes on my computer
- [ ] A bug fix has a test that fails without the fix; a feature has tests; each has its planted bug in `scripts/mutations.cjs`
- [ ] No test was removed, renamed or made weaker (the check against `scripts/test-names.json` says so)
- [ ] If what the spreadsheet ends up holding changes ON PURPOSE: I ran `node scripts/golden.cjs --update` and the changed files in `scripts/golden/` are explained above
- [ ] No real account id, last four digits, name, address, token or password is in any file, test or message
- [ ] Nothing here sends code to Google. That stays a separate step, done by hand after this is merged.
