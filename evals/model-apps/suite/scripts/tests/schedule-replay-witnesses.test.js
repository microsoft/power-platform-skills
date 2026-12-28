'use strict'; // @test area=build layer=root kind=pin
// Named witnesses of the schedule replay (helpers/schedule-replay.js): small builds over the strict lifecycle fake
// (helpers/fake-lifecycle-org.js), through the whole production stack (buildModelApp, the real HTTP client, the vendored SDK), each
// under a hand-written chooser or answer that forces one interleaving, and each asserting the merged trace it produces. Every
// witness also checks that the invariants of helpers/replay-trace.js hold on its trace, unless it pins one that does not.
//
// A witness marked KNOWN HAZARD records what the code does today in an interleaving that is not safe, so that a change to it is
// seen; it is pinned, not endorsed, and the test changes with the fix.
// The older model of the fake, in which a view or chart read back by id before its first publish answers its saved row (the service answers
// 404): what these tests follow a create through rests on that read (helpers/fake-lifecycle-org.js, `neverPublishedReads`).
process.env.FAKE_NEVER_PUBLISHED_READS = 'saved';
require('./helpers/replay-determinism.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { seededChooser } = require('./helpers/schedule-replay.js');
const { standIn } = require('./helpers/sdk-views.js');
const { checkInvariants } = require('./helpers/replay-trace.js');
const { createMakerSdk, ConnectionError } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const {
  TABLE, twoCharts, bodyOf, sends, indexOf, answerAt, sendAt, lineAt, lines, isChartCreate, named, isPublish, chartRows, firstAsked, lastAsked,
  refuseFirstChart, holdSecondChart, loseFirstViewPatch, sharedMembershipShape, ...scenarios
} = require('./helpers/replay-witness-scenarios.js');

const witness = (spec, options = {}) => scenarios.witness(spec, { root: makeTempDir('replay-witness-'), ...options });
const sharedMembership = (options) => scenarios.sharedMembership({ root: makeTempDir('replay-witness-a-'), ...options });

const noViolations = (r) => assert.deepEqual(checkInvariants(r.events), {}, r.text);

// ---- (a) one shared reply wakes two workers --------------------------------------------------------------------------------------------
// A stable build's rebuild in which two chart workers both need the solution's membership: chart A is declared (managed) and edited, so
// its managed group writes it and then checks its membership; chart B is a plain chart found by name, which the build adds to the
// solution when it is not in it. The table is in the solution without its subcomponents (rootcomponentbehavior 1) and neither chart is,
// as when a maker added the table to the solution on its own. The membership is read once per attempt and shared by every worker
// (sdk-build.js createSolutionMembership).
//
// KNOWN HAZARD, pinned not endorsed: the attempt's send observer (managed-feature-contract.js createAttemptSendObserver) counts every
// write that leaves while a managed window is open on that window, and records it in the bindings store just before it leaves. When B
// reaches its membership check while A's window is still open — B's lookup answered before A finishes, as the first-asked and a seeded
// chooser have it — B's AddSolutionComponent leaves inside A's window and is durably counted as one of A's possibly-applied mutations.
// When B's lookup is held until A has finished (the last-asked chooser), B's add leaves after the window closed and nothing is counted.
// The control without an observer shows the store write is the observer's. (The scenario: replay-witness-scenarios.js sharedMembership.)

test('witness a — KNOWN HAZARD (pinned, not endorsed): two chart workers share one membership read; under some schedules the plain chart\'s add is counted on the managed chart\'s open window', async () => {
  const cases = [
    ['first asked', firstAsked, { order: 'BA', insideAsWindow: true, storeWritten: true }],
    ['seeded 7', seededChooser(7), { order: 'BA', insideAsWindow: true, storeWritten: true }],
    ['last asked', lastAsked, { order: 'AB', insideAsWindow: false, storeWritten: false }],
  ];
  for (const [label, choose, expected] of cases) {
    const out = await sharedMembership({ choose, observed: true });
    assert.deepEqual(sharedMembershipShape(out), expected, `${label}\n${out.r.text}`);
    noViolations(out.r);
  }
  // Control: the first-asked schedule without the send observer — B's add still leaves inside A's step, and nothing is recorded for it.
  const control = await sharedMembership({ choose: firstAsked, observed: false });
  assert.deepEqual(sharedMembershipShape(control), { order: 'BA', insideAsWindow: true, storeWritten: false }, control.r.text);
  noViolations(control.r);
});

// ---- (b) and (d) a sibling saves while a failure drains; nothing after the halt ------------------------------------------------------
// The first chart's create is answered 400, and the sibling's create is held for as long as anything else is outstanding. The phase
// waits for the sibling (runner.mapLimit settles every worker before it rejects), so the sibling's create is the only thing left and is
// answered; the sibling joins the solution, and only then does the halt settle what the attempt owes — the table's publish, which ships
// every view and chart saved on it, the sibling's included.
let failedSibling = null;
const siblingFailure = () => failedSibling || (failedSibling = witness(twoCharts(), { answerFor: refuseFirstChart, choose: holdSecondChart }));

test('witness b: the sibling saves while a failure drains, and the halt\'s debts are settled after the sibling\'s save', async () => {
  const { lc, r } = await siblingFailure();
  const failed = lineAt(r, /✗ chart "First Kinds"/);
  const [sibling] = sends(r, (e) => isChartCreate(e) && named('Second Kinds')(e));
  assert.ok(failed !== -1 && sibling, r.text);
  assert.ok(sendAt(r, sibling) < failed && failed < answerAt(r, sibling), 'the failure is reported while the sibling\'s create is outstanding');
  assert.ok(lineAt(r, /✓ chart "Second Kinds"/) > failed, 'the sibling finishes after the failure');
  assert.equal(chartRows(lc, 'Second Kinds').length, 1);
  assert.equal(chartRows(lc, 'First Kinds').length, 0);
  const err = r.error;
  assert.equal(err && err.code, 'CONNECTION_ERROR', r.text);
  assert.equal(err.phase, 'charts');
  // The ledger is per table: it names what made the table owe a publish (its enriched default views); a plain chart is not a debt of
  // its own, and the table's publish ships it.
  assert.deepEqual(err.owedPublishes.map(([kind, , names]) => [kind, names]), [['view', [`default views of ${TABLE}`]]]);
  assert.equal(err.owedPaid, false);
  const settle = sends(r, (e) => isPublish(e) && bodyOf(e).includes(`<entity>${TABLE}</entity>`));
  assert.equal(settle.length, 1, 'the halt publishes the table once');
  const siblingDone = Math.max(...sends(r, (e) => e.target === '/AddSolutionComponent').map((e) => answerAt(r, e)), answerAt(r, sibling));
  assert.ok(sendAt(r, settle[0]) > siblingDone, 'the table publish goes out after the sibling\'s save and its membership');
  noViolations(r);
});

test('witness d: after the halt nothing of a later phase is asked, and nothing at all once the build\'s lock is released', async () => {
  const { r } = await siblingFailure();
  const failed = lineAt(r, /✗ chart "First Kinds"/);
  const after = r.events.slice(failed + 1).filter((e) => e.type === 'send');
  // What follows the halt: the sibling's membership, and the halt's settlement (the table's publish and the read-back that confirms it).
  assert.deepEqual(after.map((e) => `${e.method} ${e.target.split('?')[0]}`), [
    'POST /AddSolutionComponent',
    `GET /savedqueries(<id>)`,
    `GET /savedqueries(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()`,
    'POST /PublishXml',
    'GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()',
    'GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()',
    'GET /savedqueryvisualizations/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()',
  ], r.text);
  assert.equal(lineAt(r, /▶ app-shell/), -1, 'no later phase starts');
  const release = indexOf(r, (e) => e.type === 'file' && e.op === 'remove' && /app-build\.[^/]*\.lock$/.test(e.rel));
  assert.ok(release !== -1);
  assert.deepEqual(r.events.slice(release + 1).map((e) => e.type), ['settled'], 'the lock release is the last thing the build does');
  noViolations(r);
});

// ---- (c) a bulk call that fails and falls back -----------------------------------------------------------------------------------------
// The publish phase publishes the table and the app in one PublishXml (publishTargets: provision.publishArtifacts); a refusal of that
// bulk call is swallowed, and each target is published on its own.
const isBulkPublish = (e) => isPublish(e) && /<entities>.*<appmodules>|<appmodules>.*<entities>/.test(bodyOf(e));
const publishShape = (r) => sends(r, isPublish).slice(-3).map((e) => (isBulkPublish(e) ? 'bulk' : /<appmodule>/.test(bodyOf(e)) ? 'app' : 'table'));

test('witness c: a refused bulk publish falls back to one publish per target, which succeeds; refused again, the fallback is terminal and reported', async () => {
  const fellBack = await witness(twoCharts(), { answerFor: (e) => (isBulkPublish(e) ? { kind: 'status', status: 400 } : undefined) });
  assert.deepEqual(publishShape(fellBack.r), ['bulk', 'table', 'app'], fellBack.r.text);
  assert.equal(fellBack.r.value.result.ok, true);
  assert.deepEqual(lines(fellBack.r, /FAILED/), []);
  noViolations(fellBack.r);

  let bulkSeen = false;
  const terminal = await witness(twoCharts(), {
    answerFor: (e) => {
      if (isBulkPublish(e)) bulkSeen = true;
      return bulkSeen && isPublish(e) ? { kind: 'status', status: 400 } : undefined;
    },
  });
  assert.deepEqual(publishShape(terminal.r), ['bulk', 'table', 'app'], 'each target is tried once on its own, and not again');
  assert.deepEqual(lines(terminal.r, /FAILED/).map((t) => t.replace(/ FAILED:.*/, '')), [
    `publish default views of ${TABLE}, chart First Kinds, chart Second Kinds`,
    'publish app Witness',
  ], terminal.r.text);
  // Today a publish phase that could not publish reports it and the build still answers ok: what it saved stands, and a re-run publishes.
  assert.equal(terminal.r.value.result.ok, true);
  noViolations(terminal.r);
});

// ---- (e) a retry of the whole attempt halts on the same error object --------------------------------------------------------------------
// The SDK's lookup of the second chart rejects with one ConnectionError instance, every time (an SDK may reject twice with one
// object). The CLI retries the whole attempt (a 503 is transient) until its retries are spent; every attempt halts on that instance,
// and the last halt is that instance carrying the LAST attempt's debts (sdk-build.js settleHaltDebts keys its ledger by attempt, not by
// error, for exactly this case).
//
// The first chart is created once. A chart that was never published is not in a plain read of the collection, so the next attempt's lookup
// by name does not find the one the attempt before it created; its recorded id does (engine/managed/named-artifacts.js).
test('witness e: a whole-attempt retry halts on the very same error object in every attempt, and creates the first chart once', async () => {
  const unavailable = new ConnectionError(`https://contoso.crm.dynamics.com/api/data/v9.2/savedqueryvisualizations`, 503, 'Service Unavailable', {});
  let lookups = 0;
  const factory = (options) => {
    const sdk = createMakerSdk(options);
    // The build's provisioning SDK is the one made with createRecovery (lifecycle-harness.js); its chart lookup is the one replaced.
    if (options.createRecovery) {
      const find = sdk.findArtifact.bind(sdk);
      standIn(sdk, { findArtifact: async (kind, query, ...rest) => {
        if (kind === 'chart' && query && query.name === 'Second Kinds') { lookups += 1; throw unavailable; }
        return find(kind, query, ...rest);
      } });
    }
    return sdk;
  };
  const { lc, r, waits } = await witness(twoCharts(), { createMakerSdk: factory });
  assert.equal(r.error, unavailable, 'the last halt is the very error the SDK rejected with');
  assert.equal(lookups, 4, 'four attempts, each halted by the lookup');
  assert.equal(waits.length, 3);
  assert.deepEqual(r.events.filter((e) => e.type === 'attempt').map((e) => e.attempt), [2, 3, 4]);
  // The halt is the SDK's own error, which names no phase, so the retry line names none: pinned as it reads today.
  assert.equal(lines(r, /transient error in undefined — retrying/).length, 3, r.text);
  assert.deepEqual(r.error.owedPublishes.map(([kind, , names]) => [kind, names]), [['view', [`default views of ${TABLE}`]]]);
  assert.equal(r.error.owedPaid, false);
  // The settlement of the last halt publishes the table once, in the last attempt.
  assert.deepEqual(sends(r, (e) => isPublish(e) && bodyOf(e).includes(`<entity>${TABLE}</entity>`)).map((e) => e.id.split(' ')[0]), ['a4']);
  assert.deepEqual(sends(r, (e) => isChartCreate(e) && named('First Kinds')(e)).map((e) => e.id.split(' ')[0]), ['a1']);
  assert.equal(chartRows(lc, 'First Kinds').length, 1);
  // One read by the recorded id in each later attempt (the trace writes every id as <id>).
  const recordedRead = /^GET \/savedqueryvisualizations\(<id>\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryvisualizationid,name,primaryentitytypecode,ismanaged,componentstate/;
  assert.deepEqual(sends(r, (e) => recordedRead.test(`${e.method} ${e.target || e.url}`)).map((e) => e.id.split(' ')[0]), ['a2', 'a3', 'a4']);
  noViolations(r);
});

// ---- (f) a lost answer to a write ---------------------------------------------------------------------------------------------------
// The SDK answers typed outcomes, so every write it sends is marked to go once (engine/transport/answer-evidence.js writesOnce): the
// client sends it again only after a service protection 429 that asked for a wait, a 401, or a send proved never to have left. A write
// whose answer is lost — a conditional PATCH, a create cut off mid-answer, a create whose connection resets before any answer — is
// handed back as it came, the SDK reports its outcome as not known, and the build halts there with PUSH_OUTCOME_UNKNOWN: an unknown
// outcome is final, so no later attempt of this build sends it again either. The two duplicate-create hazards the older bundle had here
// (a second attempt making the chart again; the client re-sending a reset create) are closed by that.
const LOST = /a write was sent and its answer was lost or ambiguous, so whether it was applied is not known\. It is not sent again/;
const haltedUnknown = (r) => assert.equal(r.error && r.error.code, 'PUSH_OUTCOME_UNKNOWN', r.text);

test('witness f: a conditional write whose answer is lost is not re-sent, its outcome is reported as unknown, and the build halts', async () => {
  const losing = loseFirstViewPatch();
  const { r } = await witness(twoCharts(), { answerFor: losing.answerFor });
  assert.ok(losing.lost(), r.text);
  const patches = sends(r, (e) => e.method === 'PATCH' && e.target === losing.lost());
  assert.equal(patches.length, 1, 'sent once in the whole build, by no attempt again');
  assert.match(lines(r, /✗ enrich default views/)[0], LOST);
  haltedUnknown(r);
  noViolations(r);
});

test('witness f: a create whose answer was cut off is not re-sent, and the build halts with one chart made', async () => {
  let lost = false;
  const { lc, r } = await witness(twoCharts(), {
    answerFor: (e) => (!lost && isChartCreate(e) && named('First Kinds')(e) ? ((lost = true), { kind: 'lost', incompleteResponse: true }) : undefined),
  });
  assert.match(lines(r, /✗ chart "First Kinds"/)[0], LOST);
  assert.deepEqual(sends(r, (e) => isChartCreate(e) && named('First Kinds')(e)).map((e) => e.id.split(' ')[0]), ['a1']);
  haltedUnknown(r);
  assert.equal(chartRows(lc, 'First Kinds').length, 1);
  noViolations(r);
});

test('witness f: an unconditional create whose connection resets before any answer is not re-sent, and every invariant holds', async () => {
  let lost = false;
  const { lc, r } = await witness(twoCharts(), {
    answerFor: (e) => (!lost && isChartCreate(e) && named('First Kinds')(e) ? ((lost = true), { kind: 'lost' }) : undefined),
  });
  const creates = sends(r, (e) => isChartCreate(e) && named('First Kinds')(e));
  assert.deepEqual(creates.map((e) => e.resendAfter || 'first'), ['first']);
  assert.match(lines(r, /✗ chart "First Kinds"/)[0], LOST);
  haltedUnknown(r);
  assert.equal(chartRows(lc, 'First Kinds').length, 1, 'no duplicate');
  noViolations(r);
});

// ---- (g) a deferred publish released only after its writes ----------------------------------------------------------------------------
// A gated build (the publication barrier, as the CLI runs) under a chooser that answers reads first and holds every write as long as
// anything else is outstanding: each publish is still handed over only once every write asked before it has its answer.
test('witness g: under a chooser that holds writes back, every publish of a gated build waits for the writes before it', async () => {
  const readsFirst = (list) => list.find((e) => e.method === 'GET') || lastAsked(list);
  const { r } = await witness(twoCharts(), { gated: true, choose: readsFirst });
  assert.equal(r.value.result.ok, true, r.text);
  const publishes = sends(r, isPublish);
  assert.equal(publishes.length, 4);
  for (const p of publishes) {
    const earlier = r.events.slice(0, sendAt(r, p)).filter((e) => e.type === 'send' && e.method !== 'GET' && !isPublish(e));
    for (const w of earlier) assert.ok(answerAt(r, w) < sendAt(r, p), `s${w.send} ${w.method} ${w.target} is answered before s${p.send}`);
  }
  noViolations(r);
});

// ---- lease contention --------------------------------------------------------------------------------------------------------------
// Two builds of one app in one workspace at once: the second finds the first's lock and refuses before it sends anything.
test('witness: a second build beside a running one is refused at the lock and sends nothing', async () => {
  const alone = await witness(twoCharts());
  const { r } = await witness(twoCharts(), {
    run: (lc, options) => Promise.allSettled([lc.harness.build(twoCharts(), options), lc.harness.build(twoCharts(), options)]),
  });
  const [first, second] = r.value;
  assert.equal(first.status, 'fulfilled');
  assert.equal(first.value.result.ok, true);
  assert.equal(second.status, 'rejected');
  assert.match(second.reason.message, /refusing a second concurrent apply/);
  assert.equal(r.sends, alone.r.sends, 'the refused build sent nothing');
  noViolations(r);
});
