'use strict'; // @test area=build layer=root kind=behaviour
// What a governed publish does with each shape its unsuccessful answer can take, on each route of a build that sends one
// (helpers/publish-once-env.js ORDER: the tables before the app and the app after its tables are pinned, both raw; the app through the SDK
// and the envelope through the SDK). One reading of the answer decides both whether it is sent again and what the build does next
// (engine/transport/governed-answer.js); the teardown's and `app create --publish`'s are in publish-once-build.test.js, a page's in
// lock-refused-page-publish-real-bundle.test.js, and the client's account of its earlier sends in sdk-http-client.test.js.
//
// Each answer below says which of its bytes were OBSERVED on a real publish and which are VARIED here. What was observed is replayed as it
// came; what was not is varied over the forms the service may give it, and the outcome on the wire must not depend on it:
//   - the customization lock (HTTP 429, 0x80071151): its status, its code and its message as the build rendered it were observed on a real
//     publish; its headers and the exact envelope were not kept. Every variant - `error` or `Error`, any Retry-After or none - is sent
//     once, with no wait, and stops owed with the same advice.
//   - the SQL deadlock victim (HTTP 500, 0x80044150, the message ending in the SQL deadlock diagnostic): its status, code and message were
//     observed on a real publish; its headers were not kept. Only the parsed service error's own message, ENDING in the diagnostic, proves
//     the rollback; any other place or form of the same words is sent once and stops owed.
//   - the service protection refusal (HTTP 429, 0x80072326, Retry-After 510): observed on a real publish in full, its headers by name and,
//     where they hold nothing that names an environment or a request, by value. A valid positive delay (whole seconds, or an HTTP date
//     still ahead) with a clean send history is the only form that is sent again:
//     https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
//
// Every answer is read once by the one rule the client and the build share, so all of them are held there first, in one table; then each
// OUTCOME the rule can give is built once or twice on every route, the answer taken in turn from that outcome's list, so a route that
// acted on an outcome differently shows whichever answer gave it.
//
// The builds run over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js, faulted
// at its socket. The client is made as a library caller makes it - without a run's throttle budget - so a wait it asks for is recorded,
// not slept. The command line's own run, with its budget, is the last case. What reached the wire is asserted before how the build ended.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { environment, publishesSince, sendsInARow, scopes, build, ORDER, SHAPES, assertOwedStop } = require('../helpers/publish-once-env.js');
const { runBuild, ENV } = require('../helpers/engine-app-build-runs.js');
const { preloadFile } = require('../helpers/publish-answer-preload.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const {
  LATER, OBSERVED_PROTECTION_BODY, observedProtectionHeaders, observedProtection, protection, PROTECTION_MESSAGE, LOCK_ADVICE, LOCK_VARIANTS, DEADLOCK_VARIANTS, NOT_DEADLOCK, UNKNOWN,
  FIXED_NOW, VALID_DELAYS, INVALID_DELAYS,
} = require('../helpers/observed-publish-answers.js');
const { rule } = require('../../../../../../plugins/model-apps/engine/transport/governed-answer.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');

const ROUTES = Object.keys(ORDER);

// One build of the kitchen sink whose publish on `which` is answered `fault()` (once, or at every send of that body: `every`); the client's
// own waits are recorded. `deps`: more of the client's own (its clock `now`, a run's `throttle` budget).
async function faulted(which, fault, every = false, deps = {}) {
  const clientWaits = [];
  const env = environment({ observer: { clientDeps: { sleep: async (ms) => { clientWaits.push(ms); }, ...deps } } });
  const mark = env.arm({ at: ORDER[which], every, answer: async () => fault() });
  const run = await build(env);
  return { env, mark, run, clientWaits, sent: publishesSince(env, mark) };
}
const listed = (sent) => sent.map((r) => scopes(r.xml)).join(' | ');
// Sent once, no wait of the client's or the build's, and the build stopped owed.
function assertSentOnceAndOwed(t, which) {
  assertOwedStop(t.run, t.env, t.mark, which);
  assert.deepEqual(t.clientWaits, [], 'the client asked for no wait');
}

// THE RULE. Each observed answer and each form of it varied here, and the class the rule gives it.
const CLASSES = {
  protection: Object.fromEntries(Object.entries(VALID_DELAYS).map(([label, value]) => [label, () => observedProtection(value)])),
  unknown: {
    ...UNKNOWN,
    ...Object.fromEntries(Object.entries(INVALID_DELAYS).map(([label, value]) => [`a delay that is not one: ${label} (${value})`, () => observedProtection(value)])),
    ...NOT_DEADLOCK,
  },
  lock: LOCK_VARIANTS,
  victim: DEADLOCK_VARIANTS,
};
// The delays are read against a fixed clock; the answers that carry a date of their own (a past, a present or a later one) against the real one.
const clockOf = (label) => (label in VALID_DELAYS || label.startsWith('a delay that is not one') ? () => FIXED_NOW : () => Date.now());
test('the rule reads every form of each answer as its outcome: sent again after its wait, unknown, the lock, or the deadlock victim', () => {
  const read = {};
  const expected = {};
  for (const [outcome, faults] of Object.entries(CLASSES)) {
    for (const [label, fault] of Object.entries(faults)) {
      const answer = `${outcome}: ${label}`; // the lock and the refusals share some labels
      read[answer] = rule(fault(), { sends: 1, earlierAmbiguous: false }, clockOf(label));
      expected[answer] = outcome;
    }
  }
  assert.equal(Object.keys(expected).length, 61, 'every answer is read once');
  assert.deepEqual(read, expected);
  // After an earlier send that may have been applied, no answer proves the publish did not run.
  for (const outcome of ['protection', 'victim']) {
    for (const [label, fault] of Object.entries(CLASSES[outcome])) assert.equal(rule(fault(), { sends: 2, earlierAmbiguous: true }, clockOf(label)), 'unknown', `${label}, after a send in doubt`);
  }
});

// `count` entries of a list for each route, taken in turn over the routes, so the routes together meet different answers. Every route gets
// `count` however short the list is. `from`: the entry the first turn takes.
function inTurn(list, count, from = 0) {
  const entries = Array.isArray(list) ? list : Object.entries(list);
  let next = from;
  return ROUTES.map((which) => [which, Array.from({ length: count }, () => entries[(next++) % entries.length])]);
}

// THE OBSERVED SERVICE PROTECTION ANSWER. Its positive delay with a clean send history proves the publish did not run: on every route the
// client waits and sends the same publish once more. Without a run's budget the client caps the wait it takes at 60 s (http-client.js
// RETRY_AFTER_CAP_MS); the command line's budget is the last case. The same refusal with its delay as an HTTP date still ahead, or under
// a capitalised envelope, is the same refusal. All three on every route: the wait each asks for is the client's to take, and one route that
// left out the cap, or read a date its own way, would differ from the others in nothing else.
for (const which of ROUTES) {
  for (const [label, fault, waits] of [
    ['the observed answer, asked to wait 510 s', () => observedProtection('510'), (w) => assert.deepEqual(w, [60000], 'one wait, capped at 60 s')],
    ['its delay as an HTTP date', () => observedProtection(LATER()), (w) => assert.ok(w.length === 1 && w[0] > 20000 && w[0] <= 30000, `one wait, the one the date asks for: ${w}`)],
    ['a capitalised envelope and a delay of 5 s', () => protection({ Error: { code: '0x80072326', message: PROTECTION_MESSAGE } }, { 'Retry-After': '5' }), (w) => assert.deepEqual(w, [5000])],
  ]) {
    test(`service protection, ${label}: the ${which} publish is sent again once, the same publish, after the client's wait`, async () => {
      const t = await faulted(which, fault);
      assert.match(scopes(t.sent[ORDER[which]].xml), SHAPES[which]);
      assert.equal(sendsInARow(t.sent, ORDER[which]), 2, listed(t.sent));
      waits(t.clientWaits);
      assert.deepEqual(t.run.waits, [], 'no wait of the whole build');
      assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
      assert.equal(t.run.out.result.ok, true);
    });
  }
}
for (const [which, answers] of inTurn(UNKNOWN, 2)) {
  for (const [label, fault] of answers) {
    test(`not the service protection refusal (${label}): the ${which} publish is sent once, with no wait, and stops owed`, async () => {
      assertSentOnceAndOwed(await faulted(which, fault), which);
    });
  }
}

// THE DELAY, on a fixed host clock, through both of the client's wait channels: without a run's budget it sleeps the wait it asks for
// (capped at 60 s), with one it draws the wait from the budget. A valid delay is sent again once after its wait on every route; every
// invalid one - a day or time that does not exist, a weekday that is not the date's, more seconds than the clock can count, a grammar the
// header does not have - proves nothing: one send, no wait, nothing drawn from the budget, and an owed stop.
for (const channel of ['sleep', 'budget']) {
  const invalid = new Map(inTurn(INVALID_DELAYS, 1, channel === 'budget' ? ROUTES.length : 0)); // other answers on each channel
  for (const [which, valid] of inTurn(VALID_DELAYS, 1)) {
    const deps = () => ({ now: () => FIXED_NOW, ...(channel === 'budget' ? { throttle: makeThrottleBudget() } : {}) });
    for (const [label, value] of valid) {
      test(`delay on a fixed clock (${channel}), ${label}: the ${which} publish is sent again once after a wait of 30 s`, async () => {
        const given = deps();
        const t = await faulted(which, () => observedProtection(value), false, given);
        assert.match(scopes(t.sent[ORDER[which]].xml), SHAPES[which]);
        assert.equal(sendsInARow(t.sent, ORDER[which]), 2, listed(t.sent));
        assert.deepEqual(t.clientWaits, [30000]);
        if (given.throttle) assert.equal(given.throttle.spentMs(), 30000);
        assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
      });
    }
    for (const [label, value] of invalid.get(which)) {
      test(`delay on a fixed clock (${channel}), ${label} (${value}): the ${which} publish is sent once, with no wait, and stops owed`, async () => {
        const given = deps();
        const t = await faulted(which, () => observedProtection(value), false, given);
        assertSentOnceAndOwed(t, which);
        if (given.throttle) assert.deepEqual([given.throttle.spentMs(), given.throttle.declined().count], [0, 0], 'nothing drawn from the budget, nothing declined');
      });
    }
  }
}

// THE CUSTOMIZATION LOCK. The lock says nothing of whether the publish ran, whatever wait it asks for: a positive Retry-After never makes it
// a service protection refusal. Every variant, under either envelope casing, is sent once, with no wait, stops owed and gives the same
// advice - on one route the halt is the same, word for word, whichever variant it met.
const lockHalts = new Map();
for (const [which, answers] of inTurn(LOCK_VARIANTS, 2)) {
  for (const [label, fault] of answers) {
    test(`customization lock with ${label}: the ${which} publish is sent once, with no wait, and stops owed with the lock's advice`, async () => {
      const t = await faulted(which, fault);
      assertSentOnceAndOwed(t, which);
      assert.match(t.run.halt.message, /was refused by the customization lock \(HTTP 429\), so it may still take effect; it was not sent again/);
      assert.ok(t.run.halt.message.includes(LOCK_ADVICE), t.run.halt.message);
      const said = scopes(t.run.halt.message);
      if (!lockHalts.has(which)) lockHalts.set(which, said);
      assert.equal(said, lockHalts.get(which), 'the same halt whichever form the lock took');
    });
  }
}

// THE DEADLOCK VICTIM. A raw publish answered with the parsed deadlock error is sent once more after 1 s and the build goes on, whatever
// its headers or envelope casing; at every send it is sent within the client's bound - four sends, 1 s, 2 s and 4 s apart - and the
// build then takes the path a rolled-back publish always took. The SDK reports its own without a re-send (an envelope then publishes each
// of its targets on its own: publish-once-build.test.js).
const VICTIM_SENDS = { plainTables: [2, [1000]], pinnedApp: [2, [1000]], sdkApp: [1, []], envelope: [1, []] };
for (const [which, answers] of inTurn(DEADLOCK_VARIANTS, 1)) {
  const [sends, waits] = VICTIM_SENDS[which];
  for (const [label, fault] of answers) {
    test(`deadlock victim with ${label}: the ${which} publish is sent ${sends === 2 ? 'again once, after 1 s,' : 'once'} and the build goes on`, async () => {
      const t = await faulted(which, fault);
      assert.match(scopes(t.sent[ORDER[which]].xml), SHAPES[which]);
      assert.equal(sendsInARow(t.sent, ORDER[which]), sends, listed(t.sent));
      assert.deepEqual(t.clientWaits, waits);
      assert.equal(t.run.halt, null, t.run.halt && t.run.halt.message);
      assert.equal(t.run.out.result.ok, true);
    });
  }
}
for (const which of ['plainTables', 'pinnedApp']) {
  test(`deadlock victim at every send: the ${which} publish is sent four times, 1 s, 2 s and 4 s apart, and no more`, async () => {
    const t = await faulted(which, DEADLOCK_VARIANTS['a capitalised envelope'], true);
    assert.match(scopes(t.sent[ORDER[which]].xml), SHAPES[which]);
    assert.equal(sendsInARow(t.sent, ORDER[which]), 4, listed(t.sent));
    assert.deepEqual(t.clientWaits, [1000, 2000, 4000]);
  });
}
for (const [which, answers] of inTurn(NOT_DEADLOCK, 2)) {
  for (const [label, fault] of answers) {
    test(`not a deadlock victim (${label}): the ${which} publish is sent once, with no publish per target, and stops owed`, async () => {
      assertSentOnceAndOwed(await faulted(which, fault), which);
    });
  }
}

// THE COMMAND LINE. Its run waits out a throttled service inside a budget of 5 minutes (transport/throttle-budget.js THROTTLE_BUDGET_MS):
// the observed 510 s does not fit, so the publish of the tables (here, the default views of the scenario's table) is not sent again and
// the build stops as it always did for a wait that does not fit - `throttle-budget-exhausted`, never an owed publish, since the refusal
// proves the publish did not start. With no delay it proves nothing: sent once, and the build stops owed.
const TABLE_PUBLISH = '^<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>$';
const APPLY = ['--env', ENV, '--spec', '@app-spec.json', '--apply', '--non-interactive'];
test('command line: the observed service protection answer on the publish of the tables is sent once; with its delay the budget stops the build, without it the publish is owed', async () => {
  const root = makeTempDir('publish-answer-shapes-');
  const [asked, none] = await Promise.all(['510', undefined].map((retryAfter, n) => {
    const work = path.join(root, `run-${n}`);
    const answer = { status: 429, headers: observedProtectionHeaders(retryAfter), body: OBSERVED_PROTECTION_BODY };
    return runBuild(work, { argv: APPLY, preloads: [preloadFile(makeTempDir('publish-answer-preload-'), { xml: TABLE_PUBLISH, answer })] });
  }));
  for (const [run, retryAfter] of [[asked, '510'], [none, undefined]]) {
    const tables = run.publishes.filter((xml) => new RegExp(TABLE_PUBLISH).test(xml));
    assert.equal(tables.length, 1, `the publish of the tables is sent once (Retry-After ${retryAfter}): ${run.publishes.join(' | ')}`);
    assert.equal(run.exit, 1, run.stderr.slice(-800));
    assert.equal(/waiting \d+ s before sending it again/.test(run.stderr), false, 'no wait was taken');
  }
  // The build before this change stopped on the same answer with these two lines, word for word.
  assert.ok(asked.stderr.includes('\u26a0 the service asked to wait 510 s before this request is sent again, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service (0 s are spent), so it was not sent again.\n'), asked.stderr.slice(-1500));
  assert.ok(asked.stderr.endsWith('the build stopped: the service asked to wait 510 s before the next send, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service (0 s are spent). Nothing more is sent now: run the same command again later, and it continues from here.\n'), asked.stderr.slice(-1500));
  assert.equal(/may still take effect/.test(asked.stderr), false, `a refusal that proves the publish did not start is not owed: ${asked.stderr.slice(-800)}`);
  assert.match(none.stderr, /answered HTTP 429, Dataverse error 0x80072326, so it may still take effect; it was not sent again, and the build stopped/);
  assert.equal(/asked to wait/.test(none.stderr), false);
});

// THE COMMAND LINE WITH `--publish`, the observed answer (its 510 s) at every publish of the build in turn and at each target its combined
// publish falls back to. The budget declines the wait at once, and each position ends as it did before this change, word for word: an
// early publish stops the build the budget's way; the combined publish, refused before it started, falls back to publishing each target
// on its own, and a target refused the same way is reported and the build goes on (exit 0). A fallback publish whose answer leaves it in
// doubt stops the build there: nothing after it is published.
const BUDGET_DECLINED = '\u26a0 the service asked to wait 510 s before this request is sent again, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service (0 s are spent), so it was not sent again.';
const budgetStop = (who) => `${who} stopped: the service asked to wait 510 s before the next send, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service (0 s are spent). Nothing more is sent now: run the same command again later, and it continues from here.`;
const SAVED_NOT_LIVE = 'the change is SAVED but the runtime still serves the previously published copy; the build is idempotent, so re-run it once the cause is cleared';
const refusedTarget = (what) => `\u26a0 publish ${what} FAILED: HTTP 429 from https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml: Number of concurrent requests exceeded the limit of 100. \u2014 ${SAVED_NOT_LIVE}`;
const PUBLISHED = {
  D: '<dashboards><dashboard>G</dashboard></dashboards>', W: '<webresources><webresource>G</webresource></webresources>',
  T: '<entities><entity>contoso_project</entity></entities>', A: '<appmodules><appmodule>G</appmodule></appmodules>',
  E: '<entities><entity>contoso_project</entity></entities><appmodules><appmodule>G</appmodule></appmodules>',
};
const AT = {
  dashboards: '^<importexportxml><dashboards>', webResources: '^<importexportxml><webresources>', tables: TABLE_PUBLISH,
  app: '^<importexportxml><appmodules><appmodule>[^<]+</appmodule></appmodules></importexportxml>$', combined: '<entities>.*<appmodules>',
};
const OBSERVED_510 = { status: 429, headers: observedProtectionHeaders('510'), body: OBSERVED_PROTECTION_BODY };
const LEFT_IN_DOUBT = { status: 503, headers: { 'Content-Type': 'text/plain' }, body: 'Service Unavailable' };
const POSITIONS = [
  ['the dashboards', [{ xml: AT.dashboards, answer: OBSERVED_510 }], 'D T', 1, [BUDGET_DECLINED, budgetStop('app-shell')]],
  ['the web resources', [{ xml: AT.webResources, answer: OBSERVED_510 }], 'D W T', 1, [BUDGET_DECLINED, budgetStop('app-shell')]],
  ['the tables', [{ xml: AT.tables, answer: OBSERVED_510 }], 'D W T A T', 1, [BUDGET_DECLINED, budgetStop('publish')]],
  ['the app', [{ xml: AT.app, answer: OBSERVED_510 }], 'D W T A T', 1, [BUDGET_DECLINED]],
  ['the combined publish', [{ xml: AT.combined, answer: OBSERVED_510 }], 'D W T A E T A', 0, [BUDGET_DECLINED]],
  ['the combined publish and its table on its own', [{ xml: AT.combined, answer: OBSERVED_510 }, { xml: AT.tables, answer: OBSERVED_510, skip: 1 }], 'D W T A E T A', 0,
    [BUDGET_DECLINED, refusedTarget('default views of contoso_project, form Project, view Open Projects')]],
  ['the combined publish and its app on its own', [{ xml: AT.combined, answer: OBSERVED_510 }, { xml: AT.app, answer: OBSERVED_510, skip: 1 }], 'D W T A E T A', 0,
    [BUDGET_DECLINED, refusedTarget('app Oracle Build')]],
  ['the combined publish, its table on its own then left in doubt', [{ xml: AT.combined, answer: OBSERVED_510 }, { xml: AT.tables, answer: LEFT_IN_DOUBT, skip: 1 }], 'D W T A E T', 1,
    [BUDGET_DECLINED, 'publish failed: publish of default views of contoso_project, form Project, view Open Projects was sent and PublishXml answered HTTP 503, so it may still take effect; it was not sent again, and the build stopped.']],
];
const named = (xml) => (xml || '').replace(/<\/?importexportxml>/g, '').replace(/>[0-9a-f-]{36}</g, '>G<');
test('command line with --publish: the observed answer at each publish, and at each target of the combined publish, ends as it did before; a fallback left in doubt stops the build', async () => {
  const root = makeTempDir('publish-answer-positions-');
  const runs = await Promise.all(POSITIONS.map(([, rules], n) => runBuild(path.join(root, `run-${n}`), {
    argv: [...APPLY, '--publish'], preloads: rules.map((rule) => preloadFile(makeTempDir('publish-answer-preload-'), rule)),
  })));
  // The wire first, every position in one table: what was published, in order, and how the run ended.
  assert.deepEqual(
    Object.fromEntries(POSITIONS.map(([at], n) => [at, { published: runs[n].publishes.map(named), exit: runs[n].exit }])),
    Object.fromEntries(POSITIONS.map(([at, , published, exit]) => [at, { published: published.split(' ').map((k) => PUBLISHED[k]), exit }])),
  );
  POSITIONS.forEach(([at, , , , said], n) => {
    const lines = runs[n].stderr.split('\n');
    for (const line of said) assert.ok(lines.some((l) => l === line || l.startsWith(line)), `${at}: ${line.slice(0, 80)}\n${runs[n].stderr.slice(-1500)}`);
    assert.equal(/waiting \d+ s before sending it again/.test(runs[n].stderr), false, `${at}: no wait was taken`);
  });
});

// THE COMMAND LINE WITH `--publish`, the combined publish refused by an HTTP 401 - its body JSON, plain text or empty. A 401 refuses the
// request before it runs, whatever its body says, so the client refreshes its token and sends the same publish again, up to six sends in
// all (http-client.js); a combined publish still refused then falls back to each target on its own, which the client sends the same way,
// and a target refused at all six is reported and the build goes on - all as before this change, word for word.
const REFUSED_401 = {
  'a JSON body': [{ status: 401, headers: { 'Content-Type': 'application/json' }, body: '{"error":{"code":"0x80072560","message":"The access token is invalid."}}' }, 'The access token is invalid.'],
  'an empty body': [{ status: 401, headers: {}, body: '' }, 'request failed'],
  'a plain-text body': [{ status: 401, headers: { 'Content-Type': 'text/plain' }, body: 'Unauthorized' }, 'Unauthorized'],
  'a JSON string body': [{ status: 401, headers: { 'Content-Type': 'application/json' }, body: '"Unauthorized"' }, 'Unauthorized'],
  'a JSON null body': [{ status: 401, headers: { 'Content-Type': 'application/json' }, body: 'null' }, 'request failed'],
};
const refused401 = (what, said) => `\u26a0 publish ${what} FAILED: HTTP 401 from https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml: ${said} \u2014 ${SAVED_NOT_LIVE}`;
const UNAUTHORIZED = Object.entries(REFUSED_401).flatMap(([body, [answer, said]]) => [
  [`${body}, refused once`, [{ xml: AT.combined, answer }], 'D W T A E E', []],
  [`${body}, the combined publish refused at every send`, [{ xml: AT.combined, answer, times: -1 }], `D W T A ${'E '.repeat(6)}T A`, []],
  [`${body}, every publish after the app refused at every send`, [{ xml: AT.combined, answer, times: -1 }, { xml: AT.tables, answer, times: -1, skip: 1 }, { xml: AT.app, answer, times: -1, skip: 1 }],
    `D W T A ${'E '.repeat(6)}${'T '.repeat(6)}${'A '.repeat(6)}`.trim(), [refused401('default views of contoso_project, form Project, view Open Projects', said), refused401('app Oracle Build', said)]],
]);
test('command line with --publish: a 401 on the combined publish, whatever its body, is sent again with a fresh token up to six times, then each target on its own, as before', async () => {
  const root = makeTempDir('publish-answer-401-');
  const runs = await Promise.all(UNAUTHORIZED.map(([, rules], n) => runBuild(path.join(root, `run-${n}`), {
    argv: [...APPLY, '--publish'], preloads: rules.map((rule) => preloadFile(makeTempDir('publish-answer-preload-'), rule)),
  })));
  assert.deepEqual(
    Object.fromEntries(UNAUTHORIZED.map(([at], n) => [at, { published: runs[n].publishes.map(named), exit: runs[n].exit }])),
    Object.fromEntries(UNAUTHORIZED.map(([at, , published]) => [at, { published: published.trim().split(' ').map((k) => PUBLISHED[k]), exit: 0 }])),
  );
  UNAUTHORIZED.forEach(([at, , , said], n) => {
    const warned = runs[n].stderr.split('\n').filter((l) => / FAILED: HTTP 401 /.test(l));
    assert.deepEqual(warned, said, `${at}: the publish warnings`);
    assert.equal(/may still take effect|waiting \d+ s/.test(runs[n].stderr), false, `${at}: ${runs[n].stderr.slice(-800)}`);
  });
});

// THE COMMAND LINE WITH `--publish`, the publish of the tables BEFORE the app (a raw publish: managed/table-publish.js) refused. A 401 at
// every send, whatever its body - an OData error, nothing, plain text, a JSON string, JSON null - is sent six times with a fresh token,
// then reported, and the build goes on to the app and its final publish, as before this change, word for word. A body that is not a JSON
// object carries no account of the sends, so the session that sent the publish vouches for it (transport/sdk-session.js). A 403 is sent
// once and the build goes on, as before. A 429 without a delay and a 503 prove nothing: sent once, and the build stops owed - the
// change this work makes to the plain publish.
const beforeTheApp = (status, said = '') => `\u26a0 could not publish table contoso_project before the app (PublishXml answered HTTP ${status}${said}), so the app's publish will come first`;
const PLAIN = [
  ...Object.entries(REFUSED_401).map(([body, [answer]]) => [`401 with ${body}`, { answer, times: -1 }, `D W ${'T '.repeat(6)}A E`, 0,
    beforeTheApp(401, body === 'a JSON body' ? ': The access token is invalid.' : '')]),
  ['403 with an empty body', { answer: { status: 403, headers: {}, body: '' } }, 'D W T A E', 0, beforeTheApp(403)],
  ['403 with a plain-text body', { answer: { status: 403, headers: { 'Content-Type': 'text/plain' }, body: 'Forbidden' } }, 'D W T A E', 0, beforeTheApp(403)],
  ['429 with a plain-text body and no delay', { answer: { status: 429, headers: { 'Content-Type': 'text/plain' }, body: 'Too Many Requests' } }, 'D W T', 1,
    'app-shell failed: publish of table contoso_project was sent and PublishXml answered HTTP 429, so it may still take effect; it was not sent again, and the build stopped.'],
  ['503 with a plain-text body', { answer: { status: 503, headers: { 'Content-Type': 'text/plain' }, body: 'Service Unavailable' } }, 'D W T', 1,
    'app-shell failed: publish of table contoso_project was sent and PublishXml answered HTTP 503, so it may still take effect; it was not sent again, and the build stopped.'],
];
test('command line with --publish: the publish of the tables before the app refused 401 at every send, whatever its body, is reported and the build goes on; a 403 likewise; a 429 without a delay or a 503 stops owed', async () => {
  const root = makeTempDir('publish-answer-plain-');
  const runs = await Promise.all(PLAIN.map(([, rule], n) => runBuild(path.join(root, `run-${n}`), {
    argv: [...APPLY, '--publish'], preloads: [preloadFile(makeTempDir('publish-answer-preload-'), { xml: AT.tables, ...rule })],
  })));
  // The wire first: what was published, in order, and how the run ended, every row in one table.
  assert.deepEqual(
    Object.fromEntries(PLAIN.map(([row], n) => [row, { published: runs[n].publishes.map(named), exit: runs[n].exit }])),
    Object.fromEntries(PLAIN.map(([row, , published, exit]) => [row, { published: published.trim().split(' ').map((k) => PUBLISHED[k]), exit }])),
  );
  PLAIN.forEach(([row, , , exit, said], n) => {
    const lines = runs[n].stderr.split('\n');
    assert.ok(lines.some((l) => l.includes(said)), `${row}: ${said.slice(0, 120)}\n${runs[n].stderr.slice(-1500)}`);
    assert.equal(/waiting \d+ s/.test(runs[n].stderr), false, `${row}: no wait was taken`);
    if (exit === 0) assert.equal(/may still take effect/.test(runs[n].stderr), false, `${row}: ${runs[n].stderr.slice(-800)}`);
  });
});

// THE COMMAND LINE WITH `--publish`, a publish refused 401 at every send whose FRESH credential then cannot be had: the fake Azure CLI
// refuses the token request the client makes after the 401 (`refused`), and then either hands out a token again (the refresh was
// unavailable for a moment) or refuses every later request too (the sign-in has lapsed). The 401 refused the request before it ran,
// whatever its body, and a refresh that failed does not undo that: the build goes on as it did before this change, word for word - the
// tables before the app are reported and the app published; a combined publish falls back to each target on its own. A 401 is never
// read as a publish left in doubt here, so no run stops owed.
const NO_REFRESH = "Failed to refresh Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.";
const NO_TOKEN = "Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.";
const PUBLISH_URL = 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml';
const BUILT = '\u2713 build complete \u2014 12 created, 1 skipped, 0 failed (13 steps)';
const PLAIN_NOT_PUBLISHED = `\u26a0 could not publish table contoso_project before the app (Transport failure reaching ${PUBLISH_URL}: ${NO_REFRESH}), so the app's publish will come first and the protection the build gives what is saved on it did not apply. This build saved view Open Projects, form Project on contoso_project; they go out with the build's final publish, after the app's. The app holds, or this build's write of it adds, forms of contoso_project: a label someone saved on a form there and did not publish may stay unpublished once the app is published (Dataverse leaves it out of the published form, and a later publish of the table does not release it, as measured for forms), so it may have to be saved again and then published with its table before the app. Publish that table in Power Apps before the app is next published, or run the build again once the cause is cleared: it sends this request first again.`;
const APP_PUSH_LOST = 'push app dec0de00-0000-4000-8000-000000000018: a write was sent and its answer was lost or ambiguous, so whether it was applied is not known. It is not sent again.';
const targetNoToken = (what) => `\u26a0 publish ${what} FAILED: Transport failure reaching ${PUBLISH_URL}: ${NO_TOKEN} \u2014 ${SAVED_NOT_LIVE}`;
// `first fallback credential refused`: after the refused refresh, the next token request - the first target of the fallback - is refused
// too, and every later one is answered. That target is never sent and warns; the next target is sent once, as before this change.
const SIGN_IN = {
  'unavailable for a moment': ['token', 'refused', 'token'],
  'lapsed': ['token', 'refused'],
  'first fallback credential refused': ['token', 'refused', 'refused', 'token'],
};
const TA_WARNINGS = [targetNoToken('default views of contoso_project, form Project, view Open Projects'), targetNoToken('app Oracle Build'), BUILT];
// One test each: [title, publish refused, credentials had before the refused refresh, sign-in, published, exit, token requests, said].
const REFRESH_ROWS = [
  ['plain table \u2014 refresh unavailable: continues to AE', AT.tables, [], 'unavailable for a moment', 'D W T A E', 0, 3, [PLAIN_NOT_PUBLISHED, BUILT]],
  ['plain table \u2014 lapsed: DWT, exit 1, five credentials, its later read fails', AT.tables, [], 'lapsed', 'D W T', 1, 5, [
    PLAIN_NOT_PUBLISHED,
    `  [11/13] \u2717 app "Oracle Build" \u2014 ${APP_PUSH_LOST}`,
    `\u26a0 the build stopped before its publish phase; publish default views of contoso_project FAILED: Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries(f0e00000-0000-4000-8000-0000000008c6): ${NO_TOKEN} \u2014 ${SAVED_NOT_LIVE}`,
    `\u26a0 the build stopped before its publish phase; which forms, views and charts on the spec's tables are saved but not published could not be read (Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple(): ${NO_TOKEN}). Run the build again with --publish, or publish these tables in Power Apps: contoso_project.`,
    `app-shell failed: ${APP_PUSH_LOST} Once the cause is cleared, run the same command again: it finishes the app this build created, or makes it when it is not there. If somebody changed the app since, that run updates an app that exists: a run without prompts (--non-interactive) refuses that unless it is given --allow-destructive.`,
  ]],
  ['combined falls back to TA \u2014 refresh unavailable: DWTAETA, exit 0, three credentials', AT.combined, [], 'unavailable for a moment', 'D W T A E T A', 0, 3, [BUILT]],
  // Once the sign-in has lapsed, the last token asked for is the one for the solution's creation record, which then says that it got no answer.
  ['combined falls back to TA \u2014 lapsed: exit 0, five credentials, both target warnings', AT.combined, [], 'lapsed', 'D W T A E', 0, 5, TA_WARNINGS],
  // A later 401 of the same publish whose refresh fails: the first refresh is had, the second is not.
  ['combined falls back to TA \u2014 second refresh unavailable: DWTAEETA, exit 0, four credentials', AT.combined, ['token'], 'unavailable for a moment', 'D W T A E E T A', 0, 4, [BUILT]],
  ['combined falls back to TA \u2014 second refresh lapsed: DWTAEE, exit 0, six credentials, both target warnings', AT.combined, ['token'], 'lapsed', 'D W T A E E', 0, 6, TA_WARNINGS],
  ['sequential fallback warns once and publishes the recovered app once', AT.combined, [], 'first fallback credential refused', 'D W T A E A', 0, 4, [
    targetNoToken('default views of contoso_project, form Project, view Open Projects'), BUILT,
  ]],
];
for (const [title, xml, before, signIn, published, exit, azCalls, said] of REFRESH_ROWS) {
  test(title, async () => {
    const rows = Object.entries(REFUSED_401).map(([body, [answer]]) => ({
      at: `${body}, ${before.length ? 'its second refresh' : 'its refresh'} ${signIn}`, xml, answer, credentials: [...before, ...SIGN_IN[signIn]], published, exit, azCalls, said,
    }));
    const root = makeTempDir('publish-answer-refresh-');
    const runs = [];
    // Three at a time: each is a child process with its own fake Azure CLI.
    for (let i = 0; i < rows.length; i += 3) {
      runs.push(...await Promise.all(rows.slice(i, i + 3).map((row, j) => runBuild(path.join(root, `run-${i + j}`), {
        argv: [...APPLY, '--publish'], credentials: row.credentials, preloads: [preloadFile(makeTempDir('publish-answer-preload-'), { xml: row.xml, answer: row.answer, times: -1 })],
      }))));
    }
    // The wire first, every row in one table: what was published, in order, how the run ended and how often a token was asked.
    assert.deepEqual(
      Object.fromEntries(rows.map((row, n) => [row.at, { published: runs[n].publishes.map(named), exit: runs[n].exit, tokenRequests: runs[n].azCalls.length }])),
      Object.fromEntries(rows.map((row) => [row.at, { published: row.published.split(' ').map((k) => PUBLISHED[k]), exit: row.exit, tokenRequests: row.azCalls }])),
    );
    rows.forEach((row, n) => {
      const said = runs[n].stderr.split('\n').filter((l) => /\u26a0|\u2717|\u2713 build complete|failed:|stopped|may still|waiting/.test(l) && !l.startsWith("\u26a0 The app builder's list of what it created"));
      assert.deepEqual(said, row.said, `${row.at}: what the build said`);
      assert.equal(/publish-owed|may still take effect|waiting \d+ s/.test(runs[n].stderr + runs[n].stdout), false, `${row.at}: ${runs[n].stderr.slice(-800)}`);
    });
  });
}
