'use strict';
/**
 * The golden scenarios: standard things the project does, run on the test
 * stand-in, and what the sheet holds afterwards.
 *
 * WHAT THIS IS FOR
 *   The unit tests say "this one thing is right". These say "the whole sheet
 *   after a normal day is what it was". Each scenario's outcome is stored in
 *   scripts/golden/<name>.json. A change that alters what the sheet ends up
 *   holding - one cell, one pop-up line - fails scripts/tests/golden.test.cjs
 *   until the stored outcome is renewed ON PURPOSE:
 *
 *       node scripts/golden.cjs --update
 *
 *   and the changed files go into the same commit, so the review shows exactly
 *   what changed for you. A bug fix that was NOT meant to change anything shows
 *   up here as a change, which is the point.
 *
 *   The first set of outcomes was taken on 2 Dec 2026 from the code that was
 *   running on the live sheet (commit 6c733ce) and the new code side by side:
 *   twelve of the thirteen scenarios came out identical; the thirteenth is the
 *   merge followed by another update, where the old code brought the retired
 *   account back as a new row and the new code does not.
 *
 * Only invented names and ids; nothing here touches the real spreadsheet.
 */

const { makeEnv } = require('../harness.cjs');
const F = require('../fixtures.cjs');

const cp = function () {
  return String.fromCodePoint.apply(null, arguments);
};

const colOf = (env, key) => env.CONFIG.DASHBOARD.COLUMNS.findIndex((c) => c.key === key) + 1;

function typeOnDashboard(env, id, key, value) {
  env.fake.sheet('Dashboard')._set(F.dashboardById(env)[id]._row, colOf(env, key), value);
}

/** Planned amounts, Min payments, an Extra and a Budget, typed the way the owner types them. */
function typeThings(env, ids) {
  ids.forEach((id, i) => {
    typeOnDashboard(env, id, 'planned', 100 + i);
    typeOnDashboard(env, id, 'min_payment', 20 + i);
    if (i === 0) typeOnDashboard(env, id, 'extra', 15);
  });
  const S = env.CONFIG.DASHBOARD.SUMMARY;
  env.fake.sheet('Dashboard')._set(S.budget.row, colOf(env, S.budget.valueColKey), 3000);
}

const addNewAccount = (env) => (b) =>
  b.accounts.push(
    F.rawAccount(env, 'ACT-new-1', 'NEW CHK (7777)', 'New Bank', 77, '2026-11-28T10:00:00Z', [
      F.rawTx(env, 'TRN-N1', '2026-11-27T12:00:00Z', -3, 'Snack'),
    ])
  );

const nextDay = (env) => (b) => {
  b.accounts.slice(0, 3).forEach((a) => {
    a['balance-date'] = env.fake.epoch('2026-11-29T10:00:00Z');
    a.balance = String(Number(a.balance) + 10);
  });
  b.accounts[0].transactions.push(F.rawTx(env, 'TRN-9', '2026-11-29T08:00:00Z', -12.5, 'Lunch'));
  b.accounts.push(F.rawAccount(env, 'ACT-new-2', 'EXTRA SAV (8888)', 'New Bank', 5, '2026-11-29T10:00:00Z'));
};

const DELTA_OLD = {
  account_id: 'ACT-delta-old', nickname: 'Delta Checking', type: 'Checking', person: 'Jude', include: true,
  balance: 10, institution: 'Delta Bank', account_name: 'CHECKING (5555)', at: '2026-10-26T12:00:00Z',
  account_note: 'pays the bills',
};
const DELTA_NEW = {
  account_id: 'ACT-delta-new', include: true, balance: 12, institution: 'Delta Bank',
  account_name: 'CHK (5555)', at: '2026-11-28T09:00:00Z',
};

/** An account that came back under a new id: your row (stale) and the unnamed one (current). */
function pairWorld(env) {
  F.seedHousehold(env, {
    accounts: F.HOUSEHOLD.concat([DELTA_OLD, DELTA_NEW]),
    extraBalance: [
      F.balRow(env, '2026-10-20T14:00:00Z', 'ACT-delta-old', 'CHECKING (5555)', 10),
      F.balRow(env, '2026-11-24T14:00:00Z', 'ACT-delta-new', 'CHK (5555)', 11),
    ],
    extraTransactions: [
      F.txRow(env, '2026-10-20T17:00:00Z', 'Delta Checking', -20, 'Rent share', 'ACT-delta-old', 'TRN-D1'),
      F.txRow(env, '2026-11-25T17:00:00Z', ' >>CHK (5555)', -7, 'Lunch', 'ACT-delta-new', 'TRN-D2'),
    ],
    body: (b) => {
      b.accounts.push(
        F.rawAccount(env, 'ACT-delta-new', 'CHK (5555)', 'Delta Bank', 12, '2026-11-28T10:00:00Z', [
          F.rawTx(env, 'TRN-D2', '2026-11-25T17:00:00Z', -7, 'Lunch'),
        ]),
        F.rawAccount(env, 'ACT-delta-old', 'CHECKING (5555)', 'Delta Bank', 10, '2026-10-26T12:00:00Z', [
          F.rawTx(env, 'TRN-D1', '2026-10-20T17:00:00Z', -20, 'Rent share'),
        ])
      );
    },
  });
  typeThings(env, ['ACT-delta-old', 'ACT-beta-card']);
}

/** Old rows to archive: transactions older than 2 months, balance readings older than 12. */
function archiveWorld(env) {
  F.seedHousehold(env, {
    extraTransactions: [
      F.txRow(env, '2026-08-15T17:00:00Z', 'Alpha Checking', -1, 'old one', 'ACT-alpha-chk', 'TRN-A'),
      F.txRow(env, '2025-12-10T17:00:00Z', 'Alpha Checking', -2, 'older one', 'ACT-alpha-chk', 'TRN-B'),
    ],
    extraBalance: [
      F.balRow(env, '2025-09-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 900),
      F.balRow(env, '2025-10-15T14:00:00Z', 'ACT-alpha-chk', 'CHECKING (1111)', 950),
    ],
  });
}

/** name -> function() returning the env after the scenario ran. */
const SCENARIOS = {
  'update, first, one new account': () => {
    const env = makeEnv();
    F.seedHousehold(env, { body: addNewAccount(env) });
    env.ctx.runBridgeUpdate_('t');
    return env;
  },
  'update, the same twice': () => {
    const env = makeEnv();
    F.seedHousehold(env, { body: addNewAccount(env) });
    env.ctx.runBridgeUpdate_('t');
    env.ctx.runBridgeUpdate_('t');
    return env;
  },
  'update, next day with new data': () => {
    const env = makeEnv();
    F.seedHousehold(env);
    env.ctx.runBridgeUpdate_('t');
    env.fake.setNow('2026-11-29T14:00:00Z');
    F.seedBridges(env, ['bridge.test'], () => ({ code: 200, body: F.householdBody(env, nextDay(env)) }));
    env.ctx.runBridgeUpdate_('t');
    return env;
  },
  'update everything, nothing to merge, typed values': () => {
    const env = makeEnv();
    F.seedHousehold(env, { body: addNewAccount(env) });
    typeThings(env, ['ACT-beta-card', 'ACT-alpha-chk']);
    env.ctx.menuUpdateEverything();
    return env;
  },
  'update everything with a merge (answer Yes)': () => {
    const env = makeEnv();
    pairWorld(env);
    env.fake.answerQuestions('YES');
    env.ctx.menuUpdateEverything();
    return env;
  },
  'update everything with a merge, then a second update': () => {
    const env = makeEnv();
    pairWorld(env);
    env.fake.answerQuestions('YES');
    env.ctx.menuUpdateEverything();
    env.ctx.menuUpdateEverything();
    return env;
  },
  'update everything, merge refused (answer No)': () => {
    const env = makeEnv();
    pairWorld(env);
    env.fake.answerQuestions('NO');
    env.ctx.menuUpdateEverything();
    return env;
  },
  'dashboard rebuild with typed values, an account left out': () => {
    const env = makeEnv();
    F.seedHousehold(env);
    typeThings(env, ['ACT-beta-card', 'ACT-alpha-chk', 'ACT-gamma-card']);
    const acc = F.accountsById(env);
    const includeCol = env.CONFIG.ACCOUNTS_COLUMNS.find((c) => c.key === 'include').index + 1;
    env.fake.sheet('Accounts')._set(acc['ACT-alpha-sav']._row, includeCol, false);
    env.ctx.buildDashboard_();
    return env;
  },
  archives: () => {
    const env = makeEnv();
    archiveWorld(env);
    env.ctx.archiveOldTransactions_();
    env.ctx.archiveOldBalanceSnapshots_();
    env.ctx.archiveOldTransactions_();
    return env;
  },
  'monthly job with old rows to archive': () => {
    const env = makeEnv();
    archiveWorld(env);
    env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = 'owner@example.test';
    env.ctx.runMonthlyMaintenance();
    return env;
  },
  'monthly job, one bridge down': () => {
    const env = makeEnv();
    F.seedHousehold(env);
    env.CONFIG.SETTINGS.MONTHLY_JOB_EMAIL_TO = 'owner@example.test';
    F.seedBridges(env, ['bridge.test', 'bridge2.test'], (host) =>
      host === 'bridge2.test' ? { code: 503, body: 'down' } : { code: 200, body: F.householdBody(env) }
    );
    env.ctx.runMonthlyMaintenance();
    return env;
  },
  'bank text with accents, emoji, symbols': () => {
    const env = makeEnv();
    const names = ['Caf' + cp(0xe9) + ' ' + cp(0xd1), 'Card ' + cp(0x1f4b3), cp(0x4e2d, 0x6587), 'a "quote" & <b>'];
    F.seedHousehold(env, {
      body: (b) =>
        names.forEach((n, i) =>
          b.accounts.push(
            F.rawAccount(env, 'ACT-odd' + i, n, n, 10 + i, '2026-11-28T10:00:00Z', [
              F.rawTx(env, 'TRN-odd' + i, '2026-11-27T12:00:00Z', -1, n, { payee: n, memo: n }),
            ])
          )
        ),
    });
    env.ctx.runBridgeUpdate_('t');
    env.ctx.runBridgeUpdate_('t');
    return env;
  },
  'bridge down for Update everything': () => {
    const env = makeEnv();
    F.seedHousehold(env);
    F.seedBridges(env, ['bridge.test'], () => ({ code: 500, body: 'down' }));
    env.ctx.menuUpdateEverything();
    return env;
  },
};

// ---------------------------------------------------------------- snapshots ---

function trimRows(cells) {
  const rows = cells.map((r) => {
    const row = r.slice();
    while (row.length && row[row.length - 1] === '') row.pop();
    return row;
  });
  while (rows.length && !rows[rows.length - 1].length) rows.pop();
  return rows;
}

/**
 * What the sheet holds after a scenario, as plain data: every tab except the two
 * that record what happened (Retired ids, Update log), the archive books by name,
 * the Script Properties except the Retired ids ones, every pop-up, every email subject.
 */
function snapshotOf(env) {
  const snap = { tabs: {}, books: {}, props: {}, alerts: [], mails: [] };
  Object.keys(env.fake.state.sheets).sort().forEach((name) => {
    if (name === env.CONFIG.TABS.RETIRED_IDS || name === env.CONFIG.TABS.UPDATE_LOG) return;
    snap.tabs[name] = trimRows(env.fake.sheet(name).cells);
  });
  env.fake.otherBooks().forEach((b) => {
    Object.keys(b.tabs).sort().forEach((t) => {
      const rows = trimRows(b.tabs[t].cells);
      if (rows.length) snap.books[b.name + ' / ' + t] = rows;
    });
  });
  Object.keys(env.fake.state.props).sort().forEach((k) => {
    if (/^RETIRED_IDS/.test(k)) return;
    snap.props[k] = String(env.fake.state.props[k]);
  });
  snap.alerts = env.fake.state.alerts.map((a) => a.title + ' :: ' + a.message);
  snap.mails = env.fake.state.mails.map((m) => m.subject);
  return JSON.parse(JSON.stringify(snap));
}

/** File name of a scenario's outcome: letters, digits and dashes. */
function slugOf(name) {
  let out = '';
  for (const ch of name.toLowerCase()) out += (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ? ch : '-';
  return out.split('-').filter(Boolean).join('-');
}

const BACKSLASH = String.fromCharCode(92);

/** JSON on one line, plain printable ASCII only (every other character as a backslash-u escape). */
function asciiJson(value) {
  let out = '';
  for (const unit of JSON.stringify(value).split('')) {
    const n = unit.charCodeAt(0);
    out += n >= 32 && n <= 126 ? unit : BACKSLASH + 'u' + ('0000' + n.toString(16)).slice(-4);
  }
  return out;
}

/** The stored form: one row per line, so a change shows as a readable diff. */
function prettyText(name, snap) {
  const block = (obj) =>
    '{\n' +
    Object.keys(obj)
      .map((k) => '    ' + asciiJson(k) + ': [\n' + obj[k].map((r) => '      ' + asciiJson(r)).join(',\n') + '\n    ]')
      .join(',\n') +
    '\n  }';
  const lines = (arr) => '[\n' + arr.map((s) => '    ' + asciiJson(s)).join(',\n') + '\n  ]';
  const props = '{\n' + Object.keys(snap.props).map((k) => '    ' + asciiJson(k) + ': ' + asciiJson(snap.props[k])).join(',\n') + '\n  }';
  return (
    '{\n  "scenario": ' + asciiJson(name) +
    ',\n  "tabs": ' + block(snap.tabs) +
    ',\n  "books": ' + (Object.keys(snap.books).length ? block(snap.books) : '{}') +
    ',\n  "props": ' + (Object.keys(snap.props).length ? props : '{}') +
    ',\n  "alerts": ' + (snap.alerts.length ? lines(snap.alerts) : '[]') +
    ',\n  "mails": ' + (snap.mails.length ? lines(snap.mails) : '[]') +
    '\n}\n'
  );
}

const brief = (x) => {
  const s = JSON.stringify(x);
  if (s === undefined) return '(nothing)';
  return s.length > 120 ? s.slice(0, 117) + '...' : s;
};

/** Where two snapshots differ, in words (at most `limit` places). */
function describeDifferences(stored, now, limit) {
  const out = [];
  const add = (text) => {
    if (out.length < limit) out.push(text);
  };
  ['tabs', 'books'].forEach((part) => {
    Object.keys(Object.assign({}, stored[part], now[part])).sort().forEach((name) => {
      const x = stored[part][name];
      const y = now[part][name];
      if (JSON.stringify(x) === JSON.stringify(y)) return;
      if (x === undefined) return add(part.slice(0, -1) + ' "' + name + '" is new');
      if (y === undefined) return add(part.slice(0, -1) + ' "' + name + '" is gone');
      const n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        if (JSON.stringify(x[i]) !== JSON.stringify(y[i])) {
          return add(part.slice(0, -1) + ' "' + name + '" row ' + (i + 1) + ' was ' + brief(x[i]) + ' and is now ' + brief(y[i]));
        }
      }
    });
  });
  Object.keys(Object.assign({}, stored.props, now.props)).sort().forEach((k) => {
    if (stored.props[k] !== now.props[k]) add('property ' + k + ' changed');
  });
  const lists = (key, label) => {
    const n = Math.max(stored[key].length, now[key].length);
    for (let i = 0; i < n; i++) {
      if (stored[key][i] !== now[key][i]) {
        return add(label + ' ' + (i + 1) + ' changed: was ' + brief(stored[key][i]) + ' and is now ' + brief(now[key][i]));
      }
    }
  };
  lists('alerts', 'pop-up');
  lists('mails', 'email subject');
  return out;
}

module.exports = { SCENARIOS, snapshotOf, slugOf, prettyText, describeDifferences };
