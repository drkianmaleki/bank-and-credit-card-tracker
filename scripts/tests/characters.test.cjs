'use strict';
/**
 * Characters nobody can see, and text nobody expected.
 *
 * TWO DIFFERENT THINGS
 *   1. The code files. A raw U+FFFF once went to Google inside AccountChecks.js:
 *      Node ran it happily, every test passed, and "Update everything" failed
 *      before it started. scripts/chars.cjs now refuses such characters in every
 *      file that is pushed (scripts/check.cjs runs it).
 *   2. The data. Bank names, descriptions and memos can hold anything: accents,
 *      emoji, text that reads right to left, invisible characters, line breaks,
 *      quotes, tags, text that starts with "=". The update must carry it all
 *      through unchanged and never trip over it.
 *
 * No test file in this project contains such a character itself: they are built
 * here from code numbers (cp(...)), so what is on disk is plain ASCII.
 */

const assert = require('assert');
const vm = require('vm');
const { suite, makeEnv, same, tabState, SOURCES } = require('../harness.cjs');
const F = require('../fixtures.cjs');
const { findBadCharacters, describeProblem } = require('../chars.cjs');

const test = suite('characters');

const cp = function () {
  return String.fromCodePoint.apply(null, arguments);
};

/** Text no one would write on purpose, built from code numbers. */
const ODD = {
  accents: 'Caf' + cp(0xe9) + ' ' + cp(0xd1) + 'u' + cp(0xf1) + cp(0xfc),
  emoji: 'Card ' + cp(0x1f4b3) + ' Gold ' + cp(0x1f1fa, 0x1f1f8),
  cjk: cp(0x4e2d, 0x6587) + ' Bank ' + cp(0x65e5, 0x672c),
  rtl: cp(0x5e9, 0x5dc, 0x5d5, 0x5dd) + ' Bank ' + cp(0x627, 0x644, 0x628, 0x646, 0x643),
  invisible: 'Zero' + cp(0x200b) + 'Width' + cp(0xa0) + 'Gap' + cp(0xfeff) + cp(0x202e) + 'rtl',
  nonChar: 'Bad' + cp(0xffff) + 'Char' + cp(0xfffd) + cp(0xfdd0),
  separators: 'Line' + cp(0x2028) + 'Sep' + cp(0x2029) + 'Para',
  control: 'Tab\there\nnew line\rcarriage' + cp(0) + 'nul' + cp(0x7f) + cp(0x1b),
  lone: 'Half' + cp(0xd800) + 'Surrogate' + cp(0xdfff),
  quotes: 'He said "hi" \'there\' \\ back`tick` ${x} {{y}} %s <b>&amp;</b> </script>',
  long: 'L'.repeat(3000),
};
const ODD_NAMES = Object.keys(ODD);

// ============================================================ 1. the code files ===

test('check: every kind of character that should not be in a pushed file is found, with its line and column', () => {
  const table = [
    [0xffff, 'non-character'],
    [0xfffe, 'non-character'],
    [0xfdd0, 'non-character'],
    [0x1ffff, 'non-character'],
    [0xfffd, 'replacement character'],
    [0xfeff, 'byte order mark'],
    [0xa0, 'non-breaking space'],
    [0x3000, 'space that is not a plain space'],
    [0x2028, 'line separator'],
    [0x2029, 'paragraph separator'],
    [0x200b, 'zero-width space'],
    [0x200d, 'zero-width joiner'],
    [0xad, 'soft hyphen'],
    [0x202e, 'text-direction control'],
    [0x2066, 'text-direction control'],
    [0, 'control character'],
    [0x1b, 'control character'],
    [0x7f, 'control character'],
    [0x85, 'control character'],
    [0xe000, 'private-use'],
    [0xd800, 'surrogate'],
    [0xdc00, 'surrogate'],
  ];
  table.forEach((row) => {
    const text = 'line one\nsecond ' + cp(row[0]) + ' line\n';
    const found = findBadCharacters(text);
    assert.strictEqual(found.length, 1, 'U+' + row[0].toString(16) + ' should be found exactly once');
    same([found[0].line, found[0].col, found[0].codePoint], [2, 8, row[0]]);
    assert.ok(found[0].why.indexOf(row[1]) >= 0, 'U+' + row[0].toString(16) + ': ' + found[0].why);
    assert.ok(describeProblem(found[0]).indexOf('line 2, column 8: U+') === 0);
  });
});

test('check: what the code uses on purpose is allowed - dashes, bullets, arrows, accents, other scripts, emoji, tab, line breaks', () => {
  const fine = [cp(0x2014), cp(0x2013), cp(0x2022), cp(0x2192), cp(0x2026), cp(0xe9), cp(0x4e2d), cp(0x5e9), cp(0x1f4b3), cp(0xfe0f), '\t', '\r\n', ' ', '~', '"', "'"];
  fine.forEach((c) => same(findBadCharacters('a' + c + 'b'), [], 'U+' + c.codePointAt(0).toString(16)));
  assert.deepStrictEqual(findBadCharacters(''), []);
  assert.strictEqual(findBadCharacters('a' + cp(0xffff) + cp(0xffff) + 'b' + cp(0xa0)).length, 3, 'every one is reported, not just the first');
});

test('check: the original incident - a raw U+FFFF in a regular expression runs fine in Node, and only this check sees it', () => {
  const code = 'var r = /[^ -' + cp(0xffff) + ']/g; r.test("a");';
  assert.doesNotThrow(() => new vm.Script(code), 'Node parses it');
  assert.doesNotThrow(() => vm.runInNewContext(code), 'and runs it');
  const found = findBadCharacters(code);
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].col, code.indexOf(cp(0xffff)) + 1);
  const fixed = 'var r = /[^ -~]/g; r.test("a");';
  same(findBadCharacters(fixed), [], 'the version written without the raw character is clean');
});

test('check: a zero-width space in the CODE is a syntax error in Node too, but one in a string or comment is not - so parsing alone is not enough', () => {
  const inCode = 'var a' + cp(0x200b) + ' = 1;';
  const inString = 'var a = "x' + cp(0x200b) + 'y";';
  const inComment = '// x' + cp(0x200b) + 'y\nvar a = 1;';
  assert.throws(() => new vm.Script(inCode));
  assert.doesNotThrow(() => new vm.Script(inString));
  assert.doesNotThrow(() => new vm.Script(inComment));
  [inCode, inString, inComment].forEach((c) => assert.strictEqual(findBadCharacters(c).length, 1));
});

test('every file that is pushed to Google is clean - no control, invisible, damaged or unpaired character', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = path.resolve(__dirname, '..', '..');
  const pushed = SOURCES.map((s) => ({ name: s.name, text: s.text })).concat([
    { name: 'appsscript.json', text: fs.readFileSync(path.join(ROOT, 'appsscript.json'), 'utf8') },
  ]);
  assert.ok(pushed.length >= 20, 'found ' + pushed.length + ' files');
  const problems = [];
  pushed.forEach((f) => findBadCharacters(f.text).forEach((p) => problems.push(f.name + ' ' + describeProblem(p))));
  same(problems, []);
});

test('no pushed file contains Node-only code or a stray module marker', () => {
  SOURCES.forEach((f) => {
    const code = f.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    assert.ok(!/\brequire\s*\(/.test(code), f.name + ' calls require()');
    assert.ok(!/^\s*(?:import|export)\s+[\w{*]/m.test(code), f.name + ' uses import/export');
    assert.ok(!/\bmodule\.exports\b|\bprocess\.(?:env|argv|exit)\b|\b__dirname\b/.test(code), f.name + ' uses a Node-only name');
  });
});

test('no name is defined twice across the files - the one loaded last would silently win', () => {
  const where = {};
  SOURCES.forEach((f) => {
    for (const m of f.text.matchAll(/^function\s+([A-Za-z0-9_$]+)\s*\(/gm)) (where[m[1]] = where[m[1]] || []).push(f.name);
    for (const m of f.text.matchAll(/^(?:const|let|var)\s+([A-Za-z0-9_$]+)\b/gm)) (where[m[1]] = where[m[1]] || []).push(f.name);
  });
  const twice = Object.keys(where).filter((n) => where[n].length > 1);
  same(twice.map((n) => n + ': ' + where[n].join(', ')), []);
});

// ====================================================================== 2. the data ===

test('toAsciiJson_: always printable ASCII, and gives back exactly what went in', () => {
  const env = makeEnv();
  const values = ODD_NAMES.map((k) => ODD[k]).concat([
    'plain',
    '',
    { rows: [['ACT-1', ODD.emoji], ['ACT-2', ODD.nonChar]], at: '2026-11-28T14:00:00.000Z' },
    [],
    {},
    0,
    -0.5,
    true,
    null,
  ]);
  values.forEach((v, i) => {
    const out = env.ctx.toAsciiJson_(v);
    assert.ok(/^[ -~]*$/.test(out), 'value ' + i + ' still has a character outside printable ASCII');
    same(JSON.parse(out), JSON.parse(JSON.stringify(v)), 'value ' + i + ' came back different');
  });
  assert.strictEqual(env.ctx.toAsciiJson_('plain'), '"plain"', 'plain text is left alone');
  assert.strictEqual(env.ctx.toAsciiJson_(cp(0xffff)), '"\\uffff"');
});

test('baseline: names with any character are stored as printable ASCII in pieces under the size limit, and read back exactly', () => {
  const env = makeEnv();
  const records = [];
  for (let i = 0; i < 150; i++) records.push({ id: 'ACT-' + i, name: ODD.emoji.repeat(8) + i + ODD.nonChar });
  env.ctx.writeAccountsBaseline_(records, env.fake.D('2026-11-28T14:00:00Z'));
  const props = env.fake.state.props;
  const key = env.CONFIG.PROP_KEYS.ACCOUNTS_BASELINE;
  const pieces = Number(props[key]);
  assert.ok(pieces >= 5, 'it needed several pieces: ' + pieces);
  for (let i = 0; i < pieces; i++) {
    const piece = props[key + '_' + i];
    assert.ok(/^[ -~]*$/.test(piece), 'piece ' + i + ' holds a character outside printable ASCII');
    assert.ok(piece.length <= 8000 && Buffer.byteLength(piece) <= 9000, 'piece ' + i + ' is ' + piece.length + ' long');
  }
  const back = env.ctx.readAccountsBaseline_();
  assert.strictEqual(Object.keys(back.byId).length, 150);
  assert.strictEqual(back.byId['ACT-7'], records[7].name);
  assert.strictEqual(back.byId['ACT-149'], records[149].name);
  // fewer rows later: the pieces that are no longer needed go
  env.ctx.writeAccountsBaseline_(records.slice(0, 3), env.fake.D('2026-11-29T14:00:00Z'));
  assert.strictEqual(Number(props[key]), 1);
  assert.ok(!(key + '_1' in props), 'a leftover piece would be read as part of the record');
  same(Object.keys(env.ctx.readAccountsBaseline_().byId), ['ACT-0', 'ACT-1', 'ACT-2']);
});

test('baseline: a record that cannot be saved never stops the update', () => {
  const env = makeEnv();
  env.ctx.PropertiesService.getScriptProperties = () => ({
    getProperty: () => null,
    setProperty: () => {
      throw new Error('Quota exceeded: too many properties');
    },
    deleteProperty: () => {},
  });
  assert.doesNotThrow(() => env.ctx.writeAccountsBaseline_([{ id: 'ACT-1', name: 'x' }], env.fake.D('2026-11-28T14:00:00Z')));
  assert.ok(env.fake.state.logs.some((l) => /Accounts baseline could not be saved \(ignored\): Quota exceeded/.test(l)));
});

test('baseline: names with odd characters do not make the next update think anything changed', () => {
  const env = makeEnv();
  const names = [ODD.emoji, ODD.nonChar, ODD.rtl, ODD.separators, ODD.quotes];
  F.seedHousehold(env, {
    body: (b) => names.forEach((n, i) => b.accounts.push(F.rawAccount(env, 'ACT-odd' + i, n, n, 10 + i, '2026-11-28T10:00:00Z'))),
  });
  const first = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(/NEW ACCOUNT/i.test(first), 'unnamed, so the first update lists them:\n' + first);
  // the owner names them - with odd characters of their own
  const sheet = env.fake.sheet('Accounts');
  const nickCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'nickname').index + 1;
  const rows = F.accountsById(env);
  names.forEach((n, i) => sheet._set(rows['ACT-odd' + i]._row, nickCol, 'Named ' + n));
  const second = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(!/NEW ACCOUNT/i.test(second), 'now named, so nothing is new:\n' + second);
  const third = env.ctx.runBridgeUpdate_('t').summary;
  assert.ok(!/NEW ACCOUNT|renamed|gone|missing|lost/i.test(third), 'and a third update finds nothing to say:\n' + third);
  Object.keys(env.fake.state.props).filter((k) => k.indexOf('ACCOUNTS_BASELINE_') === 0).forEach((k) => assert.ok(/^[ -~]*$/.test(env.fake.state.props[k]), k));
  names.forEach((n, i) => assert.strictEqual(env.ctx.readAccountsBaseline_().byId['ACT-odd' + i], 'Named ' + n, 'the stored name is the typed one'));
});

test('bank text of every odd kind goes through the Accounts, Transaction and Balance tabs unchanged, and a repeat changes nothing', () => {
  const env = makeEnv();
  F.seedHousehold(env, {
    body: (b) =>
      ODD_NAMES.forEach((k, i) =>
        b.accounts.push(
          F.rawAccount(env, 'ACT-odd-' + k, ODD[k], ODD[k], 100 + i, '2026-11-28T10:00:00Z', [
            F.rawTx(env, 'TRN-odd-' + k, '2026-11-27T12:00:00Z', -1 - i, ODD[k], { payee: ODD[k], memo: ODD[k] }),
          ])
        )
      ),
  });
  assert.doesNotThrow(() => env.ctx.runBridgeUpdate_('t'));
  const accounts = F.accountsById(env);
  const transactions = F.transactionsById(env);
  ODD_NAMES.forEach((k) => {
    const a = accounts['ACT-odd-' + k];
    assert.ok(a, k + ': the account was added');
    assert.strictEqual(a.account_name, ODD[k], k + ': account_name');
    assert.strictEqual(a.institution, ODD[k], k + ': institution');
    const t = transactions['TRN-odd-' + k];
    assert.ok(t, k + ': the transaction was added');
    assert.strictEqual(t.description, ODD[k], k + ': description');
    assert.strictEqual(t.payee, ODD[k], k + ': payee');
    assert.strictEqual(t.memo, ODD[k], k + ': memo');
  });
  const after = tabState(env, ['Accounts', 'Balance', 'Transaction']);
  env.ctx.runBridgeUpdate_('t');
  assert.strictEqual(tabState(env, ['Accounts', 'Balance', 'Transaction']), after, 'a second update changes nothing');
  assert.doesNotThrow(() => env.ctx.buildDashboard_(), 'and the Dashboard builds');
});

test('odd text in names reaches the monthly email without breaking it or becoming markup', () => {
  const env = makeEnv();
  const accounts = ODD_NAMES.map((k, i) => ({
    account_id: 'ACT-odd-' + k, nickname: 'N ' + ODD[k], type: 'Checking', person: 'Jude', include: true, balance: i,
    institution: 'I ' + ODD[k], account_name: 'A (1000)', at: '2026-08-16T15:00:00Z',
  }));
  F.seedHousehold(env, { accounts, body: (b) => { b.accounts.length = 0; } });
  assert.doesNotThrow(() => env.ctx.runMonthlyMaintenance());
  const mail = env.fake.state.mails[0];
  assert.ok(mail.subject.indexOf('11 accounts not updated') > 0, mail.subject);
  assert.ok(mail.htmlBody.indexOf('<b>&amp;</b>') < 0 && mail.htmlBody.indexOf('&lt;b&gt;&amp;amp;&lt;/b&gt;') > 0, 'tags and ampersands in a name are escaped');
  assert.ok(mail.htmlBody.indexOf('</script>') < 0, 'a closing tag in a name stays text');
});

test('known gap: bank text that starts with = + - or @ is written as it is - in Google Sheets a leading = would be read as a formula', () => {
  // CHARACTERISATION AND SECURITY FINDING. Free text from the bank (description,
  // payee, memo, account name, institution) is written with setValues. Google
  // Sheets treats a string that begins with "=" as a formula (and "+", "-", "@"
  // can be read as one too). A memo on a payment sent BY someone else is text
  // that someone else chose. The Update log and Retired ids tabs protect their
  // text (see RetiredIds.js); the bank text does not. The test stand-in does not
  // evaluate formulas, so what can be pinned here is what is written: the raw
  // text. When a fix lands, this test must change to expect the protected form.
  const env = makeEnv();
  const risky = ['=HYPERLINK("http://evil.test","x")', '+1 800 555 0100', '-ATM FEE', '@home', '=1+1'];
  F.seedHousehold(env, {
    body: (b) =>
      risky.forEach((text, i) =>
        b.accounts.push(F.rawAccount(env, 'ACT-risk' + i, text, 'Bank', 5, '2026-11-28T10:00:00Z', [F.rawTx(env, 'TRN-risk' + i, '2026-11-27T12:00:00Z', -1, text, { payee: text, memo: text })]))
      ),
  });
  env.ctx.runBridgeUpdate_('t');
  const transactions = F.transactionsById(env);
  const accounts = F.accountsById(env);
  risky.forEach((text, i) => {
    assert.strictEqual(transactions['TRN-risk' + i].description, text);
    assert.strictEqual(transactions['TRN-risk' + i].memo, text);
    assert.strictEqual(accounts['ACT-risk' + i].account_name, text);
  });
});

test('text stored for the owner to review is protected: a formula-looking line on the Update log or Retired ids tab stays text', () => {
  const env = makeEnv();
  F.seedHousehold(env);
  env.ctx.recordUpdateLog_('manual', 'error', ['=HYPERLINK("http://evil.test","x")', '+1 800', '-x', '@y'], env.fake.D('2026-11-28T14:00:00Z'));
  const log = F.updateLogRows(env);
  assert.strictEqual(log.length, 4);
  log.forEach((r) => assert.ok(!/^[=+\-@]/.test(String(r.message)), 'stored as: ' + r.message));
});
