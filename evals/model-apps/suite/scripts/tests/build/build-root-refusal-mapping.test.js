'use strict'; // @test area=build layer=root kind=behaviour
// What a caller of the vendored SDK receives when a write root refuses a call before the socket. The root refuses a call whose
// scope has closed with a plain Error coded `gate-scope-refused` (engine/context/scope-lineage.js), and its gate run marks that
// refusal, under a registered symbol, with how many mutations the refusing scope had handed off by then
// (engine/gates/refusal-count.js). The compatibility layer (engine/transport/sdk-facade.js) rethrows a MARKED refusal, at
// every exit a transport failure leaves it by, as the SDK's typed `GATE_SCOPE_REFUSED` with the marker; any other non-SDK
// rejection is still worded as a ConnectionError of status 0 with the rejection as its `cause`. These tests pin, with the real
// bundle, (1) how many times the SDK sends a refused call (2) what the build's retry rule (host/retry-policy.js,
// build-model-app.js isTransientHalt) and the configuration classifier (host/configuration-artifacts.js classifyFailure) decide
// on the error the caller receives (3) the words a maker sees.
//
// A refused write is classed `nothing` ONLY when its marker proves that its scope had handed off no mutation — so no earlier
// send of the same push left — and never by its code or its words alone: a composite push whose LATER send is refused after
// its first was sent stays `unknown`, and so does an unmarked refusal. The raw closed-view door refuses on a path of its own
// (no client call), and stays a typed refusal after the root has ended.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { callEntryOf } = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const { retryPolicyFor, RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/engine/transport/halt.js');
const { isTransientHalt } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { makeRunner } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { classifyFailure } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { evidencedBuildRoot, serve } = require('../helpers/write-root-probe.js');

// A build's write root (the only root whose run types its refusals), its workflow screen off: what these tests read is its views.
function buildRoot(origin, sources) {
  const b = evidencedBuildRoot(origin, sources).make();
  b.workflow.mode('off');
  return b.root;
}
const { WRITE_ROOT_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-refusal-mapping';
const VARIABLE = Object.freeze({ schemaName: 'contoso_Probe', name: 'Probe', type: 'string', defaultValue: 'x', isRequired: false });
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
// The record a gate run's refusal carries (engine/gates/refusal-count.js), read by its registered key as the classifier reads it.
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const markerOf = (e) => (e && typeof e === 'object' ? e[GATE_REFUSAL] : undefined);
// The halt the build raises around a failed step (push-outcome.js, entity-provision.js): the failure is its cause and decides its policy.
const haltAround = (err) => new BuildHalt(`push environment variable failed: ${err.message}`, { phase: 'push', code: err.code, recoverable: true, cause: err, retry: retryPolicyFor(err) });

// A root over a loopback org, an SDK made over its session client as the gate run's composition makes one, and a view of it held
// past the command it was opened for: every call through `leaked` is refused before the socket (its scope has closed). `calls`
// counts each call the SDK makes into the bound client (a pass-through proxy: the client's call entry stays readable through it).
async function leakedView() {
  const calls = [];
  const counting = (client) => new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? (...args) => { calls.push(String(key)); return value.apply(target, args); } : value;
    },
  });
  const server = await serve(() => ({ status: 200, body: { value: [] } }));
  const root = buildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
  const sdk = bundle.createMakerSdk({
    workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: server.origin, httpClient: root.connect('dataverse'),
    languageCode: 1033, callEntryOf, solutionUniqueName: 'contoso_build',
  });
  await sdk.initWorkspace();
  const top = root.views((_c, bind) => ({ solution: sdk.withTransport((t) => counting(bind(t, 'dataverse'))) }));
  let leaked = null;
  await root.command(top, async (view) => { leaked = view; });
  const created = await top.solution.createArtifact('environmentVariable', VARIABLE);
  calls.length = 0;
  return { server, root, sdk, calls, leaked: leaked.solution, created, close: async () => { await root.end(); await server.close(); } };
}

// The SDK over a client double that refuses each write with the root's code and words but WITHOUT the gate run's marker (a plain
// Error coded `gate-scope-refused`), or with an SdkError when `typed`, and counts every call the SDK makes into it.
async function refusingSdk({ typed = false, marked = (e) => e } = {}) {
  const calls = [];
  const refuse = (verb) => async (url) => {
    calls.push(verb);
    throw typed ? new bundle.SdkError('GATE_SCOPE_REFUSED', `a ${verb.toUpperCase()} was not sent: its scope is closed`) : marked(Object.assign(new Error(`a ${verb.toUpperCase()} was not sent: its scope is closed`), { code: 'gate-scope-refused', url }));
  };
  const client = { get: async () => ({ status: 200, headers: {}, body: { value: [] } }), post: refuse('post'), patch: refuse('patch'), delete: refuse('delete'), postRaw: refuse('postRaw') };
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, languageCode: 1033, solutionUniqueName: 'contoso_build' });
  await sdk.initWorkspace();
  const created = await sdk.createArtifact('environmentVariable', VARIABLE);
  return { sdk, created, calls };
}


test('a push the root refuses before the socket reaches its caller typed — GATE_SCOPE_REFUSED, never retried, its marker proving its scope handed off no mutation', async () => {
  const at = await leakedView();
  try {
    const err = await failure(at.leaked.pushArtifact('environmentVariable', at.created.id));
    assert.equal(at.server.seen.length, 0, 'nothing reached the socket');
    assert.equal(at.root.attempts().length, 0, 'and the root admitted no attempt');
    assert.ok(err instanceof bundle.SdkError, 'the SDK\'s push hands the typed refusal through');
    assert.equal(err.code, 'GATE_SCOPE_REFUSED');
    assert.equal(err.message, 'a POST was not sent: its scope is closed', 'the maker reads the refusal, not a lost answer');
    assert.deepEqual(markerOf(err), { sentBefore: 0 });
    assert.equal(retryPolicyFor(err), RETRY.NEVER);
    assert.equal(isTransientHalt(haltAround(err)), false);
    assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
  } finally { await at.close(); }
});

// The SDK answers a write whose dispatch was rejected as a push of unknown outcome (engine/transport/push-result.js outcomeUnknown):
// PUSH_OUTCOME_UNKNOWN, final, with the lost answer (the v1-worded CONNECTION_ERROR) as its cause.
test('a refusal without the gate run\'s marker is not typed: the SDK sends it once, the build does not run it again, and it is a lost answer, classed unknown', async () => {
  const { sdk, created, calls } = await refusingSdk();
  const err = await failure(sdk.pushArtifact('environmentVariable', created.id));
  assert.deepEqual(calls, ['post'], 'one call into the client: the SDK does not re-send a rejected write');
  assert.equal(err && err.code, 'PUSH_OUTCOME_UNKNOWN', 'the root\'s code and words alone do not make a root refusal');
  assert.equal(err.cause && err.cause.code, 'CONNECTION_ERROR', 'the lost answer beneath it');
  assert.equal(markerOf(err), undefined);
  assert.equal(markerOf(err.cause), undefined);
  assert.equal(retryPolicyFor(err), RETRY.NEVER, 'a write whose outcome is unknown is never run again');
  assert.equal(isTransientHalt(haltAround(err)), false, 'and the build\'s own re-run does not run it again');
  assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'PUSH_OUTCOME_UNKNOWN', outcome: 'unknown' });
});

test('a refusal marked by a run that cannot name its scope carries an unknown count: typed GATE_SCOPE_REFUSED, never run again, classed unknown — never nothing', async () => {
  const { createRefusalCounts } = require('../../../../../../plugins/model-apps/engine/gates/refusal-count.js');
  const counts = createRefusalCounts({ typed: true });
  const { sdk, created, calls } = await refusingSdk({ marked: (e) => counts.mark(e, Object.freeze({})) });
  const err = await failure(sdk.pushArtifact('environmentVariable', created.id));
  assert.deepEqual(calls, ['post']);
  assert.equal(err && err.code, 'GATE_SCOPE_REFUSED', 'a marked refusal is typed whatever its count');
  assert.deepEqual(markerOf(err), { sentBefore: null }, 'unknown, never zero');
  assert.equal(retryPolicyFor(err), RETRY.NEVER);
  assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' });
});

test('a raw call the root refuses is typed at the raw closed-view door too — no client call, never run again, classed nothing', async () => {
  const at = await leakedView();
  try {
    const err = await failure(at.leaked.dataverse.post('/contoso_things', {}));
    assert.equal(at.server.seen.length, 0);
    assert.deepEqual(at.calls, [], 'the raw closed-view door (transport/sdk-facade.js gatedMembers) refuses before it calls the client at all');
    assert.ok(err instanceof bundle.SdkError);
    assert.equal(err.code, 'GATE_SCOPE_REFUSED');
    assert.equal(err.message, 'a POST was not sent: its scope is closed');
    assert.deepEqual(markerOf(err), { sentBefore: 0 });
    assert.equal(retryPolicyFor(err), RETRY.NEVER);
    assert.equal(isTransientHalt(haltAround(err)), false);
    assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
  } finally { await at.close(); }
});

test('after the root has ended and its SDK is disposed, a raw call through the leaked view is still the typed scope refusal, not a disposed session', async () => {
  const at = await leakedView();
  await at.close();
  await at.sdk.dispose();
  const err = await failure(at.leaked.dataverse.post('/contoso_things', {}));
  assert.deepEqual(at.calls, []);
  assert.equal(at.server.seen.length, 0);
  assert.ok(err instanceof bundle.SdkError);
  assert.equal(err.code, 'GATE_SCOPE_REFUSED');
  assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
});

test('the premise of the fix: an SdkError raised by the transport passes the SDK\'s push through unchanged, once', async () => {
  const { sdk, created, calls } = await refusingSdk({ typed: true });
  const err = await failure(sdk.pushArtifact('environmentVariable', created.id));
  assert.deepEqual(calls, ['post']);
  assert.ok(err instanceof bundle.SdkError);
  assert.equal(err.code, 'GATE_SCOPE_REFUSED', 'a typed refusal reaches the caller as itself');
  assert.equal(retryPolicyFor(err), RETRY.NEVER);
});

// The real step: the build's runner (entity-provision.js makeRunner) wraps the failed push in its own BuildHalt, and the build's
// retry loop decides on THAT halt with isTransientHalt (build-model-app.js).
async function closedRootStep() {
  const at = await leakedView();
  const events = [];
  const runner = makeRunner({ emit: (e) => events.push(e), total: 1 });
  const halt = await failure(runner.run('push', 'environment variable contoso_Probe', () => at.leaked.pushArtifact('environmentVariable', at.created.id)));
  return { at, events, halt };
}

test('closed root: the build\'s own step over a refused push halts on the typed refusal — one client call, nothing sent, never retried, classed nothing', async () => {
  const { at, events, halt } = await closedRootStep();
  try {
    assert.ok(halt instanceof BuildHalt, 'the runner raised its own halt');
    assert.deepEqual(at.calls, ['post'], 'one call into the bound client');
    assert.equal(at.server.seen.length, 0, 'nothing reached the socket');
    assert.equal(at.root.attempts().length, 0, 'and the root admitted no attempt');
    assert.equal(halt.code, 'GATE_SCOPE_REFUSED');
    assert.equal(halt.retry, RETRY.NEVER);
    assert.equal(isTransientHalt(halt), false, 'the build\'s retry loop does not run the phases again');
    assert.deepEqual(classifyFailure(halt.cause, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
    assert.match(events.at(-1).detail, /a POST was not sent: its scope is closed/, 'the maker reads the refusal');
    assert.deepEqual(events.map((e) => e.status), ['start', 'error']);
  } finally { await at.close(); }
});

test('closed root: a raw call through the build\'s step — no client call, a final typed halt, classed nothing', async () => {
  const at = await leakedView();
  try {
    const halt = await failure(makeRunner({ emit: () => undefined, total: 1 }).run('push', 'raw', () => at.leaked.dataverse.post('/contoso_things', {})));
    assert.deepEqual(at.calls, []);
    assert.equal(at.server.seen.length, 0);
    assert.equal(halt.code, 'GATE_SCOPE_REFUSED');
    assert.equal(halt.retry, RETRY.NEVER);
    assert.equal(isTransientHalt(halt), false);
    assert.deepEqual(classifyFailure(halt.cause, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
  } finally { await at.close(); }
});

// A composite push (an environment variable WITH a value: the definition's POST, then the value's POST) through a real root:
// the scope it runs in closes while the definition's answer is held, so the value's POST is refused after the definition was sent.
async function compositeOverRoot() {
  let arrived;
  const first = new Promise((resolve) => { arrived = resolve; });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await serve(async (request) => {
    if (request.method !== 'POST') return { status: 200, body: { value: [] } };
    arrived();
    await held;
    return { status: 204, headers: { 'odata-entityid': `${server.origin}/api/data/v9.0/environmentvariabledefinitions(11111111-1111-1111-1111-111111111111)` } };
  });
  const root = buildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
  try {
    const sdk = bundle.createMakerSdk({
      workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: server.origin, httpClient: root.connect('dataverse'),
      languageCode: 1033, callEntryOf, solutionUniqueName: 'contoso_build',
    });
    await sdk.initWorkspace();
    const top = root.views((_c, bind) => ({ solution: sdk.withTransport((t) => bind(t, 'dataverse')) }));
    const created = await top.solution.createArtifact('environmentVariable', { ...VARIABLE, currentValue: { value: 'y' } });
    let pushed = null;
    await root.command(top, async (view) => {
      pushed = view.solution.pushArtifact('environmentVariable', created.id).then((result) => ({ result }), (err) => ({ err }));
      await first;
    });
    release();
    const settled = await pushed;
    return { seen: server.seen.map((r) => `${r.method} ${r.path.replace(/^\/api\/data\/v9\.\d\//, '').replace(/\?.*$/, '')}`), ...settled };
  } finally { await root.end(); await server.close(); }
}

test('a composite push whose LATER send the root refuses rejects typed, its marker counting the definition sent before it — classed unknown, never nothing', async () => {
  const { seen, err, result } = await compositeOverRoot();
  assert.equal(result, undefined);
  assert.deepEqual(seen, ['POST environmentvariabledefinitions'], 'the definition was sent; the value was not');
  assert.ok(err instanceof bundle.SdkError);
  assert.equal(err.code, 'GATE_SCOPE_REFUSED');
  assert.deepEqual(markerOf(err), { sentBefore: 1 });
  assert.deepEqual(classifyFailure(err, { singleWrite: false }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' }, 'a composite failure stays unknown');
  assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' }, 'and so does the same code as a single write: an earlier mutation of its scope left');
});

// The same composite over a client double whose first POST commits and whose second is refused without the gate run's marker —
// plainly, or with an SdkError when `typed`.
async function compositeSecondRefused({ typed }) {
  const calls = [];
  const post = async (url) => {
    calls.push(url.replace(/^.*\/api\/data\/v9\.\d\//, '').replace(/\?.*$/, ''));
    if (calls.length === 1) return { status: 204, headers: { 'odata-entityid': 'https://contoso.crm.dynamics.com/api/data/v9.0/environmentvariabledefinitions(11111111-1111-1111-1111-111111111111)' }, body: null };
    throw typed ? new bundle.SdkError('GATE_SCOPE_REFUSED', 'a POST was not sent: its scope is closed') : Object.assign(new Error('a POST was not sent: its scope is closed'), { code: 'gate-scope-refused' });
  };
  const client = { get: async () => ({ status: 200, headers: {}, body: { value: [] } }), post, patch: post, delete: post, postRaw: post };
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, languageCode: 1033, solutionUniqueName: 'contoso_build' });
  await sdk.initWorkspace();
  const created = await sdk.createArtifact('environmentVariable', { ...VARIABLE, currentValue: { value: 'y' } });
  const settled = await sdk.pushArtifact('environmentVariable', created.id).then((result) => ({ result }), (err) => ({ err }));
  return { calls, ...settled };
}

test('a composite push whose LATER send is refused without the marker resolves as saved, the value UNKNOWN', async () => {
  const { calls, result, err } = await compositeSecondRefused({ typed: false });
  assert.equal(err, undefined);
  assert.deepEqual(calls, ['environmentvariabledefinitions', 'environmentvariablevalues'], 'the definition was sent (and committed) before the refusal');
  assert.equal(result.saved, true);
  assert.match(result.warnings.join('\n'), /was saved; whether the value was is UNKNOWN/);
});

test('a composite push whose LATER send is refused typed but unmarked rejects with that error unchanged — and the classifier does not call it nothing', async () => {
  const { calls, err } = await compositeSecondRefused({ typed: true });
  assert.deepEqual(calls, ['environmentvariabledefinitions', 'environmentvariablevalues'], 'an earlier mutation of the same push was sent');
  assert.ok(err instanceof bundle.SdkError);
  assert.equal(err.code, 'GATE_SCOPE_REFUSED', 'not wrapped as *_NOT_ATOMIC: the code alone cannot tell this from a refused first send');
  assert.deepEqual(classifyFailure(err, { singleWrite: false }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' }, 'a composite failure stays unknown');
  assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' }, 'and so does the same code as a single write: it carries no proof that nothing earlier was sent');
});

test('the classifier reads a refusal\'s marker, never its words: nothing only for a marker of no mutation handed off', () => {
  const refusal = (marker, message = 'a POST was not sent: its scope is closed') => {
    const e = new bundle.SdkError('GATE_SCOPE_REFUSED', message);
    if (marker !== undefined) Object.defineProperty(e, GATE_REFUSAL, { value: marker });
    return e;
  };
  const outcome = (e, singleWrite = true) => classifyFailure(e, { singleWrite }).outcome;
  assert.equal(outcome(refusal(Object.freeze({ sentBefore: 0 }))), 'nothing');
  assert.equal(outcome(refusal(Object.freeze({ sentBefore: 0 })), false), 'nothing', 'no mutation of its scope left, composite or not');
  assert.equal(outcome(refusal(undefined)), 'unknown', 'no marker, no proof');
  assert.equal(outcome(refusal(undefined, 'nothing was sent')), 'unknown', 'words prove nothing');
  assert.equal(outcome(refusal(Object.freeze({ sentBefore: 1 }))), 'unknown', 'a mutation of its scope was handed off before it');
  assert.equal(outcome(refusal(Object.freeze({ sentBefore: '0' }))), 'unknown', 'a count that is not a number proves nothing');
  const inner = refusal(Object.freeze({ sentBefore: 0 }));
  assert.equal(outcome(Object.assign(new bundle.SdkError('GATE_SCOPE_REFUSED', 'outer'), { cause: inner })), 'unknown', 'only the refusal\'s own marker counts, not one on its cause');
});

test('a view whose wrap is not a gate run\'s view adds no turn: its client answers the very promise the wrapper returned, before a turn queued after it', async () => {
  const answer = Object.freeze({ status: 200, headers: {}, body: { value: [] } });
  const verb = async () => answer;
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { get: verb, post: verb, patch: verb, delete: verb }, languageCode: 1033, solutionUniqueName: 'contoso_build' });
  const handed = [];
  const own = (t) => ({ get: (...a) => { const p = t.get(...a); handed.push(p); return p; }, post: (...a) => t.post(...a), patch: (...a) => t.patch(...a), delete: (...a) => t.delete(...a) });
  const view = sdk.withTransport(own);
  const order = [];
  const sent = view.dataverse.httpClient.get('https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI');
  assert.equal(handed.length, 1);
  assert.equal(sent, handed[0], 'the same promise: no chain around an ordinary wrapper');
  const answered = sent.then(() => order.push('answer'));
  Promise.resolve().then(() => order.push('tick'));
  await answered;
  assert.deepEqual(order, ['answer', 'tick']);
});

// A write root whose run's dispatch observer (`onDispatch`, told as each attempt leaves) cancels the command's scope at its
// `nth` POST: the scope closes AFTER the gate admitted that POST and before it reaches the socket. `act(view, created)` runs
// inside the command; what it settled with is answered beside what arrived.
async function cancelledAtDispatch(nth, act) {
  const { createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
  const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const { transportOver } = require('../helpers/write-root-probe.js');
  const server = await serve((request) => (request.method === 'POST'
    ? { status: 204, headers: { 'odata-entityid': `${server.origin}/api/data/v9.0/environmentvariabledefinitions(11111111-1111-1111-1111-111111111111)` } }
    : { status: 200, body: { value: [] } }));
  let posts = 0;
  let child = null;
  let root = null;
  const onDispatch = [(attempt) => { if (child !== null && String(attempt.method).toUpperCase() === 'POST' && ++posts === nth) root.run.cancel(child); }];
  const { port, evidence } = evidencedEngineHttp(server.origin, { identity: () => null, read: () => ({ token: null }) });
  const built = createBuildWriteRoot({ transport: { ...transportOver(server.origin, port), onDispatch }, evidence, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } } });
  built.workflow.mode('off');
  root = built.root;
  try {
    const sdk = bundle.createMakerSdk({
      workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: server.origin, httpClient: root.connect('dataverse'),
      languageCode: 1033, callEntryOf, solutionUniqueName: 'contoso_build',
    });
    await sdk.initWorkspace();
    const top = root.views((_c, bind) => ({ solution: sdk.withTransport((t) => bind(t, 'dataverse')) }));
    const created = await top.solution.createArtifact('environmentVariable', { ...VARIABLE, currentValue: { value: 'y' } });
    let settled = null;
    await failure(root.command(top, async (view) => {
      child = view;
      settled = await Promise.resolve(act(view, created, server.origin)).then((result) => ({ result }), (err) => ({ err }));
    }));
    return { seen: server.seen.map((r) => `${r.method} ${r.path.replace(/^\/api\/data\/v9\.\d\//, '').replace(/\?.*$/, '')}`), ...settled };
  } finally { await root.end(); await server.close(); }
}

test('a scope cancelled after the gate admitted a raw POST, before it left: both raw doors reject typed, marked with nothing handed off — classed nothing', async () => {
  for (const door of [(v, _c, o) => v.solution.dataverse.post('/contoso_things', {}), (v, _c, o) => v.solution.dataverse.httpClient.post(`${o}/api/data/v9.2/contoso_things`, {})]) {
    const { seen, err } = await cancelledAtDispatch(1, door);
    assert.deepEqual(seen.filter((s) => s.startsWith('POST')), [], 'nothing reached the socket');
    assert.ok(err instanceof bundle.SdkError, `typed, not ${err && err.code}`);
    assert.equal(err.code, 'GATE_SCOPE_REFUSED');
    assert.deepEqual(markerOf(err), { sentBefore: 0 });
    assert.deepEqual(classifyFailure(err, { singleWrite: true }), { code: 'GATE_SCOPE_REFUSED', outcome: 'nothing' });
  }
});

test('a composite push whose scope is cancelled during the value hand-off, after the definition\'s 204, rejects typed — never saved — its marker counting the definition', async () => {
  const { seen, err, result } = await cancelledAtDispatch(2, (v, created) => v.solution.pushArtifact('environmentVariable', created.id));
  assert.equal(result, undefined, 'the push did not resolve as saved');
  assert.deepEqual(seen.filter((s) => s.startsWith('POST')), ['POST environmentvariabledefinitions']);
  assert.ok(err instanceof bundle.SdkError);
  assert.equal(err.code, 'GATE_SCOPE_REFUSED');
  assert.deepEqual(markerOf(err), { sentBefore: 1 });
  assert.deepEqual(classifyFailure(err, { singleWrite: false }), { code: 'GATE_SCOPE_REFUSED', outcome: 'unknown' });
});

// A root's view over `adapt(client)` of its dataverse client, a server answering by `answer`, and the view of a command held
// past its end: a call through `leaked` is refused at the view, and its marker counts what its scope handed to the port.
async function countedLeak(answer, adapt, work, afterLeak = async () => {}) {
  const server = await serve(answer);
  let minted = 0;
  const root = buildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => `${TOKEN}.${minted += 1}` } });
  try {
    const client = root.connect('dataverse');
    const top = root.views((_c, bind) => ({ odd: bind(adapt(client), 'dataverse') }));
    let leaked = null;
    await failure(root.command(top, async (view) => { leaked = view; await work(view.odd, server.origin, server); }));
    const err = await failure(leaked.odd.post(`${server.origin}/api/data/v9.2/contoso_things`, {}));
    const marker = markerOf(err);
    await afterLeak();
    return { err, marker, posts: server.seen.filter((r) => r.method !== 'GET').length, root };
  } finally { await root.end(); await server.close(); }
}
const asIs = (client) => ({ get: (...a) => client.get(...a), post: (...a) => client.post(...a), patch: (...a) => client.patch(...a), delete: (...a) => client.delete(...a) });
const OK = () => ({ status: 204 });

test('the count is of mutations handed to the port: a POST the role refused before any I/O and a GET that left count nothing', async () => {
  const { err, posts } = await countedLeak(OK, asIs, async (odd, o, server) => {
    assert.equal((await failure(odd.post(`${o}/not-the-web-api`, {}))).code, C.TARGET_REFUSED);
    await odd.get(`${o}/api/data/v9.2/contoso_things`);
    assert.equal(server.seen.length, 1, 'the GET left');
  });
  assert.equal(posts, 0);
  assert.equal(err.code, 'gate-scope-refused');
  assert.deepEqual(markerOf(err), { sentBefore: 0 });
});

test('the count is of the PHYSICAL method handed off: an adapter that sends a get as a POST is counted — never read as nothing sent', async () => {
  const retarget = (client) => ({ ...asIs(client), get: (url, opts) => client.post(url, {}, opts) });
  const { err, posts } = await countedLeak(OK, retarget, async (odd, o) => { await odd.get(`${o}/api/data/v9.2/contoso_things`); });
  assert.equal(posts, 1);
  assert.deepEqual(markerOf(err), { sentBefore: 1 });
  assert.deepEqual(classifyFailure(Object.assign(new bundle.SdkError('GATE_SCOPE_REFUSED', err.message), { [GATE_REFUSAL]: markerOf(err) }), { singleWrite: true }).outcome, 'unknown');
});

test('every hand-off counts, whatever answers it: a POST re-sent after a 401 counts twice, a POST still in flight counts once', async () => {
  let n = 0;
  const server = await serve(() => (++n === 1 ? { status: 401, body: {} } : { status: 204 }));
  let minted = 0;
  const root = buildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => `${TOKEN}.${minted += 1}` } });
  try {
    const client = root.connect('dataverse');
    const top = root.views((_c, bind) => ({ odd: bind(asIs(client), 'dataverse') }));
    await top.odd.post(`${server.origin}/api/data/v9.2/contoso_things`, {});
    assert.equal(server.seen.length, 2, 'the 401 was answered by a re-send');
    root.run.cancel();
    assert.deepEqual(markerOf(await failure(top.odd.post(`${server.origin}/api/data/v9.2/contoso_things`, {}))), { sentBefore: 2 });
  } finally { await root.end(); await server.close(); }
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let inFlight = null;
  const flying = await countedLeak(async (request) => { if (request.method === 'POST') await held; return { status: 204 }; }, asIs, async (odd, o, server) => {
    inFlight = failure(odd.post(`${o}/api/data/v9.2/contoso_things`, {}));
    while (server.seen.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }, async () => { release(); await inFlight; });
  assert.deepEqual(flying.marker, { sentBefore: 1 }, 'counted as it left, before any answer');
});

test('a refusal counts the mutations its sub-scopes handed off: a POST sent in a nested command is in the parent\'s count', async () => {
  const server = await serve(OK);
  const root = buildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
  try {
    const client = root.connect('dataverse');
    const top = root.views((_c, bind) => ({ odd: bind(asIs(client), 'dataverse') }));
    let leaked = null;
    await failure(root.command(top, async (view) => {
      leaked = view;
      await root.command(view, async (inner) => { await inner.odd.post(`${server.origin}/api/data/v9.2/contoso_things`, {}); });
    }));
    assert.equal(server.seen.filter((r) => r.method === 'POST').length, 1, 'the nested POST left');
    const err = await failure(leaked.odd.post(`${server.origin}/api/data/v9.2/contoso_things`, {}));
    assert.deepEqual(markerOf(err), { sentBefore: 1 });
  } finally { await root.end(); await server.close(); }
});

// A gate run made as a read or download session makes its run (session-root.js): not a build's, so its refusals are not typed.
test('a view of a run that is not a build\'s is answered through the compat exit exactly as an ordinary wrapper: the same promise, in its turn, and a refusal as the plain gate-scope-refused', async () => {
  const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');
  const answer = Object.freeze({ status: 200, headers: {}, body: { value: [] } });
  const verb = async () => answer;
  const run = createGateRun({ onRefused: () => {} });
  const gated = run.views({ clients: { dataverse: { get: verb, post: verb, patch: verb, delete: verb } } }).dataverse;
  const sdk = bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { get: verb, post: verb, patch: verb, delete: verb }, languageCode: 1033, solutionUniqueName: 'contoso_build' });
  const handed = [];
  const view = sdk.withTransport(() => ({ get: (...a) => { const p = gated.get(...a); handed.push(p); return p; }, post: (...a) => gated.post(...a), patch: (...a) => gated.patch(...a), delete: (...a) => gated.delete(...a) }));
  const order = [];
  const sent = view.dataverse.httpClient.get('https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI');
  assert.equal(sent, handed[0], 'the same promise: no chain around a view that is not a build\'s');
  const answered = sent.then(() => order.push('answer'));
  Promise.resolve().then(() => order.push('tick'));
  await answered;
  assert.deepEqual(order, ['answer', 'tick']);
  run.cancel();
  const err = await failure(view.dataverse.httpClient.get('https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI'));
  assert.equal(err.code, 'gate-scope-refused');
  assert.equal(markerOf(err), undefined, 'nothing marked');
});

test('a teardown\'s client still words a refusal of its closed scope as a lost answer: an unknown outcome over CONNECTION_ERROR, never the typed refusal', async () => {
  const { createTeardownRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
  const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const { transportOver } = require('../helpers/write-root-probe.js');
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const server = await serve(() => ({ status: 200, body: { value: [] } }));
  const { port, evidence } = evidencedEngineHttp(server.origin, { identity: () => null, read: () => ({ token: null }) });
  const root = createTeardownRoot({ transport: transportOver(server.origin, port), evidence, source: { audience: 'dataverse', getToken: () => TOKEN }, barrier: createPublicationBarrier() });
  try {
    let sdk = null;
    let created = null;
    const owned = await root.own(async ({ client }) => {
      sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('refusal-mapping-')), instanceUrl: server.origin, httpClient: client, languageCode: 1033, solutionUniqueName: 'contoso_build' });
      await sdk.initWorkspace();
      created = await sdk.createArtifact('environmentVariable', VARIABLE);
    });
    assert.equal(owned.error, null, String(owned.error && owned.error.stack));
    const seen = server.seen.length;
    const err = await failure(sdk.pushArtifact('environmentVariable', created.id));
    assert.equal(err.code, 'PUSH_OUTCOME_UNKNOWN');
    assert.equal(err.cause && err.cause.code, 'CONNECTION_ERROR');
    assert.equal(server.seen.length, seen, 'nothing sent');
  } finally { await server.close(); }
});