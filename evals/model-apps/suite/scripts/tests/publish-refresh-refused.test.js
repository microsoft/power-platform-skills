'use strict'; // @test area=build layer=root kind=behaviour
// A governed publish refused 401 whose FRESH credential, asked for after that 401, cannot be had. The client classes the completed 401
// before it asks (http-client.js: `classed`, then `getToken(..., { fresh: true })`): a refresh that throws, or answers nothing, does not
// undo the service's refusal, which came before the publish ran. So the build, `app create --publish` and a teardown's reset publish go
// on as the release before the publish-once change did: the session that sent the publish keeps, privately and for that one call
// (send-hooks.js ownRefusal / refusedFor), that the failure it settled with was that refusal - never on the error, which is handed on as
// it came - and the stop reads it only through the same call's owner (the recorder's tap, or the raw publish's own `send`).
//
// The proof holds only for ONE write, its own `post`, whose latest attempt the classifier closed as a clean definitive 401 after no send
// in doubt, and whose rejection is the failure (or the failed entries' transport cause) the call settled with. A later attempt that
// started and was lost, cut, refused otherwise or not classed; a second write; an overlapping publish; an earlier send in doubt; a
// rejection reused by another call or a failure that is not this call's: each proves nothing, and the publish stays owed.
//
// Over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake of helpers/fake-lifecycle-org.js, faulted at its socket.
// What the build before the change did is the fixture fixtures/publish-refresh-refused/parent.json: every request, the publishes, the
// credential calls, every wait and how the run ended, for each route and sign-in (each body gave the same), recorded with
// helpers/publish-refresh-runs.js on that build.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const util = require('node:util');
const { orderTablePair, assertTablePairControl } = require('./helpers/publish-order.js');

const PLUGIN = '../../../../../plugins/model-apps';
const PRODUCT = `${PLUGIN}/engine`;
// The two raw publishes, replaced before the engine loads (publication.js and run-publish-app.js take them when they load): `twice`
// makes the next plain publish send its request two times inside the one governed publish; `pinned` keeps what the pin's publish threw.
const tablePublish = require(`${PRODUCT}/managed/table-publish.js`);
const appComponents = require(`${PRODUCT}/managed/app-components.js`);
let twice = false;
const pinned = [];
const originalPlain = tablePublish.publishTablesXml;
const originalPinned = appComponents.publishAppComponents;
tablePublish.publishTablesXml = async (...args) => {
  if (twice) { twice = false; await originalPlain(...args); }
  return originalPlain(...args);
};
appComponents.publishAppComponents = async (...args) => {
  try { return await originalPinned(...args); } catch (error) { pinned.push(error); throw error; }
};

const runs = require('./helpers/publish-refresh-runs.js');
const { environment, publishesSince, scopes, build, ORDER, answer, UNAVAILABLE, cut } = require('./helpers/publish-once-env.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createAzHttpClient } = require(`${PLUGIN}/scripts/host/sdk-http-client.js`);
const { createMakerSdk, createNodeWorkspaceStorage } = require(`${PLUGIN}/scripts/host/sdk-bundle.js`);
const { requestClientOf } = require(`${PRODUCT}/transport/dataverse-requests.js`);
// Taken when a case reads a disposition, so the cases that compare whole runs also load on the build before the change.
const answers = () => require(`${PRODUCT}/transport/governed-answer.js`);
const PARENT = require('./fixtures/publish-refresh-refused/parent.json');

const GP = Symbol.for('power-platform-skills.model-apps.governed-publish');
const ORG = 'https://contoso.crm.dynamics.com';
const MODES = Object.keys(runs.SIGN_IN);
const BODY_NAMES = Object.keys(runs.BODIES);
// The fixture keeps the requests as their count and digest; the rest whole.
const requestDigest = (requests) => ({ count: requests.length, sha256: crypto.createHash('sha256').update(JSON.stringify(requests)).digest('hex') });
const summed = (run) => ({ ...run, requests: requestDigest(run.requests) });
// A sibling's write can invalidate a form's saved-copy cache. This alternative is the full
// baseline plus exactly the extra existence and saved-layer reads, not a different publish.
const PIN_FORM_RECHECK = { count: 210, sha256: '936d2828e8d4809b001ab6c6001c8991b72c82c67ca9b8188d0dec067bf4a176' };
const FORM_LOOKUP = 'GET /systemforms(G)?$select=formid';
const FORM_SAVED = 'GET /systemforms(G)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,name,type,objecttypecode,formpresentation,formactivationstate,uniquename,description,versionnumber';
// The plain-table route does the same form work before the publish it refuses, several forms and views side by side. Any write clears the SDK's note of
// which saved copies are current, so one that lands between a form's read and its use makes the SDK read that form again before it relies on it: right,
// and only reads. Allowed in any run of that route: the baseline and those three reads, nothing less and nothing else. Every write, publish, wait and
// credential is compared as ever.
const RECHECK = [FORM_LOOKUP, FORM_LOOKUP, FORM_SAVED];
function withoutRecheck(requests) {
  const left = [...requests];
  for (const read of RECHECK) {
    const at = left.indexOf(read);
    if (at === -1) return null;
    left.splice(at, 1);
  }
  return left;
}
const rechecked = (requests, baseline) => { const left = withoutRecheck(requests); return left !== null && util.isDeepStrictEqual(requestDigest(left), baseline); };
const brief = (run) => JSON.stringify({ published: run.published, credential: run.credential, ended: run.ended }).slice(0, 600);
async function sameAsBefore(route, run) {
  for (const mode of MODES) {
    for (const body of BODY_NAMES) {
      const actual = await run(body, mode);
      const got = summed(actual);
      const baseline = PARENT[route][mode];
      const recheck = route === 'pinnedApp' && mode === 'its second refresh unavailable';
      const want = recheck && util.isDeepStrictEqual(got.requests, PIN_FORM_RECHECK)
        ? { ...baseline, requests: PIN_FORM_RECHECK }
        : route === 'plainTables' && rechecked(actual.requests, baseline.requests) ? { ...baseline, requests: got.requests } : baseline;
      if (recheck && body === BODY_NAMES[0] && util.isDeepStrictEqual(got.requests, baseline.requests)) {
        assert.deepEqual(requestDigest([...actual.requests, FORM_LOOKUP, FORM_LOOKUP, FORM_SAVED].sort()), PIN_FORM_RECHECK);
        assert.notDeepEqual(requestDigest([...actual.requests, FORM_LOOKUP, FORM_SAVED, 'POST /PublishXml'].sort()), PIN_FORM_RECHECK);
      }
      if (route === 'plainTables' && body === BODY_NAMES[0] && util.isDeepStrictEqual(got.requests, baseline.requests)) {
        assert.ok(rechecked([...actual.requests, ...RECHECK].sort(), baseline.requests), 'one more read of a saved form is the baseline and its reads');
        for (const other of [[...RECHECK.slice(1), 'POST /PublishXml'], [...RECHECK, FORM_SAVED], RECHECK.slice(1)]) {
          assert.ok(!rechecked([...actual.requests, ...other].sort(), baseline.requests), `not a recheck: ${other.join(', ')}`);
        }
      }
      // A thrown envelope uses the parallel fallback; the SDK's resolved refusals retry in sequence.
      const lastRefusal = want.published.findLastIndex((scope) => scope.startsWith('!'));
      if (route === 'rejecting' && want.published.length === lastRefusal + 4) {
        got.published = orderTablePair(got.published, lastRefusal + 1);
        if (body === BODY_NAMES[0]) assertTablePairControl(want.published, lastRefusal + 1);
      }
      assert.deepEqual(got, want, `${route}, ${body}, ${mode}: as the build before the change (got ${brief(got)})`);
    }
  }
}

// --- 1-4: every route, every body, both sign-ins, against the build before the change --------------------------------------------------

test('refresh unavailable: plain table continues to AE, as before, for every body and sign-in', async () => {
  await sameAsBefore('plainTables', (body, mode) => runs.refusedBuild('plainTables', body, mode));
});

test('refresh unavailable on the envelope: combined falls back to TA, as before, for every body and sign-in', async () => {
  await sameAsBefore('envelope', (body, mode) => runs.refusedBuild('envelope', body, mode));
});

test('pin retains parent cleanup: the pinned app\'s publish refused, then its tables\' cleanup, as before, for every body and sign-in', async () => {
  pinned.length = 0;
  await sameAsBefore('pinnedApp', (body, mode) => runs.refusedBuild('pinnedApp', body, mode));
  assert.ok(pinned.length >= MODES.length * BODY_NAMES.length, 'the pin\'s publish rejected in every run');
  for (const error of pinned) assert.deepEqual(Object.getOwnPropertySymbols(error), [], 'the rejection the pin threw carries nothing new');
});

test('SDK rejected and resolved failures retain their own refusal: app, rejecting envelope, app create and reset publish, as before', async () => {
  await sameAsBefore('sdkApp', (body, mode) => runs.refusedBuild('sdkApp', body, mode));
  runs.rejected.length = 0;
  await sameAsBefore('rejecting', (body, mode) => runs.refusedBuild('envelope', body, mode, { createMakerSdk: runs.createRejectingSdk }));
  assert.ok(runs.rejected.length > 0, 'the SDK rejected with its failed target');
  for (const error of runs.rejected) assert.deepEqual(Object.getOwnPropertySymbols(error), [], 'the failure the SDK rejected with carries nothing new');
  await sameAsBefore('create', (body, mode) => runs.refusedCreate(body, mode));
  await sameAsBefore('teardown', (body, mode) => runs.refusedTeardown(body, mode));
});

// --- 5, 7: builds whose proof is broken ---------------------------------------------------------------------------------------------------

// The fault answers each send of the faulted body in turn from `answers` (the last repeats).
const inTurn = (answers) => { let n = 0; return async () => answers[Math.min(n++, answers.length - 1)](); };
const REFUSED = () => ({ statusCode: 401, ...runs.BODIES['a JSON error body'] });
const EMPTY_401 = () => ({ statusCode: 401, ...runs.BODIES['an empty body'] });
const SECOND = {
  'a lost answer': () => { throw cut(); },
  'a transport error': () => ({ error: 'socket hang up', code: 'ECONNRESET', statusCode: 0 }),
  'a 401 whose body was cut off': () => ({ statusCode: 401, headers: {}, body: '', incompleteResponse: true }),
  'a cut 401 with its error': () => ({ error: 'the answer was cut off', incompleteResponse: true, statusCode: 401 }),
  'a 503': UNAVAILABLE,
};
async function faultedBuild(which, answers, mode) {
  const { state, clientDeps } = runs.clientOf(mode);
  const env = environment({ observer: { clientDeps } });
  const mark = env.arm({ at: ORDER[which], every: true, answer: inTurn(answers) });
  const run = await build(env);
  const sent = publishesSince(env, mark);
  const first = sent.findIndex((r) => r.faulted);
  return { run, sent, first, state };
}

for (const which of ['plainTables', 'envelope']) {
  test(`401 then attempt-two loss: no publish after the uncertain send (${which})`, async () => {
    for (const [label, second] of Object.entries(SECOND)) {
      const { run, sent, first, state } = await faultedBuild(which, [REFUSED, second], 'its second refresh unavailable');
      const after = sent.slice(first).map((r) => `${r.faulted ? '!' : ''}${scopes(r.xml)}`);
      assert.equal(after.length, 2, `${label}: the refused send and the one after its fresh credential, then nothing (${after.join(' | ')})`);
      assert.ok(after.every((s) => s.startsWith('!')), `${label}: both sends are the faulted publish`);
      assert.equal(state.calls.filter((c) => c === 'fresh').length, 1, `${label}: one fresh credential`);
      assert.deepEqual([state.waits, run.waits], [[], []], `${label}: no wait`);
      assert.equal(run.halt && run.halt.code, 'publish-owed', `${label}: ${run.halt ? run.halt.message : JSON.stringify(run.out.result).slice(0, 300)}`);
      assert.equal(run.halt.retry, 'never');
    }
    // A success after the fresh credential is a publish: the build goes on, with no refusal kept.
    const ok = await faultedBuild(which, [REFUSED, () => ({ statusCode: 204, headers: {}, body: '' })], 'its second refresh unavailable');
    assert.equal(ok.run.halt, null, ok.run.halt && ok.run.halt.message);
    assert.equal(ok.run.out.result.ok, true);
    assert.equal(ok.sent.filter((r) => r.faulted).length, 2);
  });
}

test('two writes plus failed refresh: no owned refusal, nothing later published', async () => {
  for (const mode of MODES) {
    twice = true;
    const { run, sent, first } = await faultedBuild('plainTables', [EMPTY_401], mode);
    assert.equal(twice, false, 'the handoff sent twice');
    const last = sent.map((r) => r.faulted).lastIndexOf(true);
    // A lapsed sign-in has no credential left for the second write, so it is never sent; the others send it.
    if (mode === 'its sign-in lapsed') assert.equal(last, first, `${mode}: the second write was not sent`);
    else assert.ok(last >= first + 1, `${mode}: both writes reached the fault`);
    assert.deepEqual(sent.slice(last + 1).map((r) => scopes(r.xml)), [], `${mode}: nothing is published after it`);
    assert.deepEqual(run.waits, [], `${mode}: no wait`);
    assert.equal(run.halt && run.halt.code, 'publish-owed', `${mode}: ${run.halt ? run.halt.message : JSON.stringify(run.out.result).slice(0, 300)}`);
  }
});

// --- 5-8: one governed raw publish in a session of its own -----------------------------------------------------------------------------

// A session over the plugin's own HTTP client whose PublishXml sends are answered in turn by `answers` (the last repeats), every other
// request 200, with `token(fresh, n)` as the credential. `plain(tables)` makes ONE governed raw publish (managed/table-publish.js) and
// hands back its outcome and the `send` it ran, the owner the stop reads it by.
function session({ answers, token, now, noteToken, sleep }) {
  const sent = [];
  const calls = [];
  const waits = [];
  const request = async (req) => {
    if (!/\/PublishXml$/.test(req.url)) return { statusCode: 200, headers: {}, body: '{"value":[]}' };
    sent.push(JSON.parse(req.body).ParameterXml);
    return answers[Math.min(sent.length - 1, answers.length - 1)]();
  };
  const getToken = (url, opts) => { const fresh = Boolean(opts && opts.fresh); calls.push(fresh ? 'fresh' : 'plain'); return token(fresh, calls.filter((c) => c === 'fresh').length); };
  const client = createAzHttpClient(ORG, { getToken, request, sleep: sleep || (async (ms) => { waits.push(ms); }), ...(now ? { now } : {}), ...(noteToken ? { noteToken } : {}) });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('publish-refresh-')), instanceUrl: ORG, httpClient: client });
  const plain = async (tables = ['contoso_task'], make) => {
    const send = make ? make(requestClientOf(sdk)) : () => tablePublish.publishTablesXml(requestClientOf(sdk), tables);
    return { out: await sdk[GP](send), send };
  };
  return { sdk, plain, sent, calls, waits };
}
const TOKEN = 'tok-'.padEnd(48, 'x');
const refusedThen = (failure) => (fresh, n) => { if (!fresh) return TOKEN; if (typeof failure === 'function') return failure(n); throw failure; };
const owned = (out, send) => answers().leftOpen(out, send) === false;

test('a refresh that fails after a clean 401: the refusal is owned, whatever the refresh did', async () => {
  for (const [label, failure] of [
    ['throws', new Error('az: refresh unavailable')],
    ['throws a frozen error', Object.freeze(new Error('az: refresh unavailable'))],
    ['throws a primitive', 'denied'],
    ['answers no token', () => null],
    ['answers an empty token', () => ''],
  ]) {
    const s = session({ answers: [REFUSED], token: refusedThen(failure) });
    const { out, send } = await s.plain();
    assert.equal(s.sent.length, 1, `${label}: sent once`);
    assert.deepEqual(s.calls, ['plain', 'fresh'], `${label}: one fresh credential asked for`);
    assert.deepEqual(s.waits, [], `${label}: no wait`);
    assert.equal(out.ok, false);
    assert.ok(owned(out, send), `${label}: the publish's own send owns the refusal`);
  }
});

test('a later clean 401 whose refresh fails: the latest ruling is the one owned', async () => {
  const s = session({ answers: [REFUSED, EMPTY_401], token: refusedThen((n) => { if (n === 2) throw new Error('az: refresh unavailable'); return TOKEN; }) });
  const { out, send } = await s.plain();
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.calls, ['plain', 'fresh', 'fresh']);
  assert.ok(owned(out, send));
});

test('401 then attempt-two loss in one session: each later start that did not close as a clean 401 leaves the publish open', async () => {
  for (const [label, second] of Object.entries(SECOND)) {
    const s = session({ answers: [REFUSED, second], token: refusedThen((n) => (n === 1 ? TOKEN : null)) });
    const { out, send } = await s.plain();
    assert.equal(s.sent.length, 2, `${label}: sent twice`);
    assert.equal(out.ok, false);
    assert.equal(answers().leftOpen(out, send), true, `${label}: open`);
  }
  const s = session({ answers: [REFUSED, () => ({ statusCode: 204, headers: {}, body: '' })], token: refusedThen(() => TOKEN) });
  const { out } = await s.plain();
  assert.equal(out.ok, true, 'a 204 after the fresh credential is a publish');
});

test('a 401 after a send in doubt: one send, no fresh credential, no wait, left open', async () => {
  // A fresh credential would be had, and a send after it answered 204: only the client's own veto keeps it to one send.
  const s = session({ answers: [UNAVAILABLE, REFUSED, () => ({ statusCode: 204, headers: {}, body: '' })], token: () => TOKEN });
  const seeded = await s.plain();
  assert.equal(answers().leftOpen(seeded.out, seeded.send), true, 'the 503 left the first send in doubt');
  const { out, send } = await s.plain();
  assert.equal(s.sent.length - 1, 1, 'sends');
  assert.deepEqual(s.calls.filter((c) => c === 'fresh'), [], 'no fresh credential');
  assert.deepEqual(s.waits, []);
  assert.equal(answers().leftOpen(out, send), true, 'left open');
});

test('definitive with true or missing ambiguity proof is not owned', async (t) => {
  // The session's own guard, apart from the classifier's: a classifier that answers `definitive` although the history it was handed
  // holds an earlier send in doubt, or does not say there was none, proves no refusal.
  const governedAnswer = answers();
  const original = governedAnswer.rule;
  t.after(() => { answers().rule = original; });
  for (const [label, seed, edit] of [
    ['an earlier send in doubt', true, () => {}],
    ['no account of earlier sends', false, (history) => { delete history.earlierAmbiguous; }],
  ]) {
    answers().rule = (res, history, now) => { if (res.statusCode !== 401) return original(res, history, now); edit(history); original(res, history, now); return 'definitive'; };
    const s = session({ answers: seed ? [UNAVAILABLE, REFUSED] : [REFUSED], token: refusedThen(new Error('az: refresh unavailable')) });
    if (seed) await s.plain();
    const { out, send } = await s.plain();
    assert.ok(s.calls.includes('fresh'), `${label}: the classifier's answer reached the client`);
    assert.equal(answers().leftOpen(out, send), true, `${label}: not owned`);
  }
});

test('overlapping publishes with failed refreshes: neither owns a refusal', async () => {
  const s = session({ answers: [REFUSED], token: refusedThen(new Error('az: refresh unavailable')) });
  const [a, b] = await Promise.all([s.plain(['contoso_project']), s.plain(['contoso_task'])]);
  assert.equal(answers().leftOpen(a.out, a.send), true);
  assert.equal(answers().leftOpen(b.out, b.send), true);
});

test('same rejection reused by another dispatch stays unknown', async () => {
  const E = new Error('az: refresh unavailable');
  let lost = false;
  const s = session({ answers: [REFUSED, () => { lost = true; throw E; }], token: refusedThen(E) });
  const first = await s.plain(['contoso_project']);
  assert.ok(owned(first.out, first.send), 'the first publish owns its refusal');
  const second = await s.plain(['contoso_task']);
  assert.ok(lost, 'the second publish was lost with the same error');
  assert.equal(answers().leftOpen(second.out, second.send), true, 'the second publish, lost with the same error, is open');
  assert.equal(answers().leftOpen(second.out, first.send), true, 'another call\'s owner vouches for nothing of it');
  assert.equal(answers().leftOpen(first.out, second.send), true, 'nor its owner for the first');
  assert.equal(answers().leftOpen(first.out.thrown), true, 'a failure read without its owner proves nothing');
  const copy = Object.defineProperty({ ok: false }, 'thrown', { value: first.out.thrown });
  assert.equal(answers().leftOpen(copy, first.send), true, 'a copy of the outcome is not the outcome');
  const uncaused = Object.defineProperty({ ok: false }, 'thrown', { value: Object.assign(new Error('x'), { statusCode: 0 }) });
  assert.equal(answers().leftOpen(uncaused, first.send), true, 'a wrapper without the rejection as its cause');
});

test('unrelated failed target is not vouched for', async () => {
  const s = session({ answers: [REFUSED], token: refusedThen(new Error('az: refresh unavailable')) });
  const foreign = Object.assign(new Error('Transport failure'), { statusCode: 0, cause: new Error('another failure') });
  const { out, send } = await s.plain(undefined, (client) => async () => {
    const own = await tablePublish.publishTablesXml(client, ['contoso_task']);
    return [{ type: 'entity', publish: { kind: 'failed', error: own.thrown } }, { type: 'entity', publish: { kind: 'failed', error: foreign } }];
  });
  assert.equal(answers().leftOpen(out[0].publish.error, send), false, 'its own failed entry carries the refusal');
  assert.equal(answers().leftOpen(out[1].publish.error, send), true, 'the other entry is not vouched for by it');
});

test('failed publish preserves all own keys and hidden inspection', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    let reads = 0;
    const accessor = Object.defineProperty(new Error('az: refresh unavailable'), 'probe', { get() { reads += 1; return 1; }, enumerable: false });
    for (const [label, failure] of [['a frozen error', Object.freeze(new Error('az: refresh unavailable'))], ['a primitive', 'denied'], ['an error with an accessor', accessor]]) {
      const before = typeof failure === 'object' ? { keys: Reflect.ownKeys(failure), frozen: Object.isFrozen(failure), hidden: util.inspect(failure, { showHidden: true }), json: JSON.stringify(failure) } : null;
      const s = session({ answers: [REFUSED], token: refusedThen(failure) });
      const { out, send } = await s.plain();
      const thrown = out.thrown;
      assert.equal(thrown.cause, failure, `${label}: the rejection is the cause, itself`);
      assert.deepEqual(Reflect.ownKeys(thrown), ['stack', 'message', 'code', 'name', 'url', 'statusCode', 'cause'], `${label}: the wrapper's own keys`);
      assert.deepEqual(Reflect.ownKeys(out), ['ok', 'reason', 'answered', 'thrown'], `${label}: the outcome's own keys`);
      const shown = { thrown: util.inspect(thrown, { showHidden: true }), out: util.inspect(out, { showHidden: true }), json: JSON.stringify(out) };
      assert.ok(owned(out, send), `${label}: owned`);
      assert.deepEqual({ thrown: util.inspect(thrown, { showHidden: true }), out: util.inspect(out, { showHidden: true }), json: JSON.stringify(out) }, shown, `${label}: reading it changed nothing`);
      for (const x of [out, thrown, failure]) if (x !== null && typeof x === 'object') assert.deepEqual(Object.getOwnPropertySymbols(x), [], `${label}: no symbol on what the call handed back`);
      if (before) {
        assert.deepEqual({ keys: Reflect.ownKeys(failure), frozen: Object.isFrozen(failure), hidden: util.inspect(failure, { showHidden: true }), json: JSON.stringify(failure) }, before, `${label}: the rejection is as it was thrown`);
      }
    }
    assert.equal(reads, 0, 'no accessor of the rejection was called');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, [], 'no rejection left unhandled');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('neighbours: a credential note that throws before a new start keeps the refusal; one before the first send proves nothing', async () => {
  const N = new Error('note failed');
  const fresh = 'fresh-'.padEnd(48, 'y');
  const later = session({ answers: [REFUSED], token: (isFresh) => (isFresh ? fresh : TOKEN), noteToken: (token) => { if (token === fresh) throw N; } });
  const kept = await later.plain();
  assert.equal(later.sent.length, 1, 'the second attempt was not sent');
  assert.ok(owned(kept.out, kept.send), 'the refusal the first attempt closed is kept');
  const early = session({ answers: [REFUSED], token: () => TOKEN, noteToken: () => { throw N; } });
  const none = await early.plain();
  assert.equal(early.sent.length, 0, 'nothing was sent');
  assert.equal(answers().classOf(none.out, none.send), 'unknown', 'no refusal was seen, so none is owned');
});

test('neighbours: a rejected wait after a service protection refusal is not a refusal', async () => {
  const protectedAnswer = () => { const a = answer(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.'); return { ...a, headers: { ...a.headers, 'retry-after': '2' } }; };
  const s = session({ answers: [protectedAnswer], token: () => TOKEN, sleep: async () => { throw new Error('wait refused'); } });
  const { out, send } = await s.plain();
  assert.equal(s.sent.length, 1);
  assert.equal(answers().leftOpen(out, send), true);
});

test('neighbours: a clock that fails as the sixth 401 is handed back keeps that refusal', async () => {
  const s = session({ answers: [REFUSED], token: () => TOKEN, now: () => { if (s.sent.length >= 6) throw new Error('clock unavailable'); return Date.now(); } });
  const { out, send } = await s.plain();
  assert.equal(s.sent.length, 6);
  assert.equal(out.thrown && out.thrown.cause && out.thrown.cause.message, 'clock unavailable');
  assert.ok(owned(out, send));
});

// --- the attempt record, at its seam ---------------------------------------------------------------------------------------------------

test('a lost, changed or unreadable callback on a later start leaves no earlier approval live', () => {
  const hooks = require(`${PRODUCT}/transport/send-hooks.js`);
  const clean = (attempt) => [{ statusCode: 401, headers: {}, body: '' }, { sends: attempt, earlierAmbiguous: false }, 'definitive'];
  for (const later of ['lost', 'changed', 'unreadable', 're-entered', 'another carrier']) {
    const rule = () => 'definitive';
    const record = hooks.governedAttempts(rule);
    let mode = 'rule';
    const options = new Proxy({}, { getOwnPropertyDescriptor(target, key) {
      if (key !== hooks.GOVERNED_ANSWER) return Reflect.getOwnPropertyDescriptor(target, key);
      if (mode === 'unreadable') throw new Error('unreadable');
      if (mode === 'lost') return undefined;
      return { value: mode === 'changed' ? () => 'definitive' : rule, enumerable: true, configurable: true, writable: true };
    } });
    hooks.governCapture(options, {});
    hooks.closeAttempt(rule, ...clean(1));
    assert.equal(hooks.attemptProved(record), true, `${later}: the first attempt closed clean`);
    if (later === 're-entered') { hooks.governCapture(options, {}); hooks.governCapture(options, {}); } else if (later === 'another carrier') {
      hooks.governCapture({ [hooks.GOVERNED_ANSWER]: rule }, {});
    } else { mode = later; hooks.governCapture(options, {}); mode = 'rule'; }
    assert.equal(hooks.attemptProved(record), false, `${later}: the earlier approval is gone`);
    hooks.governCapture(options, {});
    hooks.closeAttempt(rule, ...clean(3));
    assert.equal(hooks.attemptProved(record), false, `${later}: and no later attempt restores it`);
  }
});
