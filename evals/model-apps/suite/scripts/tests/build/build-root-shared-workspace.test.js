'use strict'; // @test area=build layer=root kind=behaviour
// PROBES for the build's write root, before any of it is built: does the composition the build will use keep ONE workspace across
// the scopes a write is opened in? The build makes its SDK bases once (a solution SDK and a header-less provision SDK, each over its
// own workspace folder, `build-model-app.js` makeSdk), edits an item in the attempt's view, and then pushes it from a configuration
// write scope opened beneath that view. Over the write root (engine/gates/write-root.js), the only supported way to hand a base
// SDK the root's client is the gate run's own composition: `derive: (c, bind) => ({ sdk: base.withTransport((t) => bind(t,
// 'dataverse')) })`, with the SDK made over the session client and given `callEntryOf` (engine/context/scope-lineage.js), as
// engine/gates/theme-read-session.js and engine/gates/session-root.js do. `derive` runs once per view, so a child scope gets a NEW
// SDK view of the SAME base: these tests pin that the edit made through one is what the other pushes.
//
// They state facts about the code as it is: no production module is changed or required beyond the root, the SDK bundle and the
// lineage reader. Each send's logical identity is read from `root.attempts()` (`offer`, engine/gates/write-root.js `take`).

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { callEntryOf } = require('../../../../../../plugins/model-apps/engine/context/scope-lineage.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { evidencedRoot, serve, settle } = require('../helpers/write-root-probe.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-shared-workspace';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const SOLUTION = 'contoso_build';
const DEFINITION = '11111111-1111-1111-1111-111111111111';
const VIEW_ID = '00000000-0000-0000-0000-0000000000aa';
const VARIABLE = Object.freeze({ schemaName: 'contoso_Probe', name: 'Probe', type: 'string', defaultValue: 'x', isRequired: false });
const SOLUTION_HEADER = 'mscrm.solutionuniquename';

// A saved query the SDK can fetch, edit and push (the shape scripts/tests/helpers/push-result-scenarios.js serves).
const VIEW_ROW = Object.freeze({
  '@odata.etag': 'W/"1"', savedqueryid: VIEW_ID, name: 'Active Tasks', description: '', returnedtypecode: 'new_task', querytype: 0, isdefault: true,
  statecode: 0, canbedeleted: { Value: false }, createdon: '2024-01-01T00:00:00Z',
  fetchxml: '<fetch version="1.0" mapping="logical"><entity name="new_task"><attribute name="new_name"/><order attribute="new_name" descending="false"/></entity></fetch>',
  layoutxml: '<grid name="resultset" object="1" jump="new_name" select="1" icon="1" preview="1"><row name="result" id="new_taskid"><cell name="new_name" width="300"/></row></grid>',
});

// A Dataverse the build's configuration and view writes can reach: a variable definition POST answered 204 with the row's id, a
// view read and its PATCH, a header-less row POST, and an empty answer to any other read.
function org() {
  let origin = null;
  const started = serve((s) => {
    const at = s.path.replace(/^\/api\/data\/v9\.\d+/, '');
    if (s.method === 'POST' && /^\/environmentvariabledefinitions/.test(at)) return { status: 204, headers: { 'odata-entityid': `${origin}/api/data/v9.2/environmentvariabledefinitions(${DEFINITION})` } };
    if (s.method === 'POST' && /^\/contoso_things/.test(at)) return { status: 204, headers: { 'odata-entityid': `${origin}/api/data/v9.2/contoso_things(22222222-2222-2222-2222-222222222222)` } };
    if (s.method === 'GET' && /^\/savedqueries\(/.test(at)) return { status: 200, body: VIEW_ROW };
    if (s.method === 'GET' && /^\/savedqueries\?/.test(at)) return { status: 200, body: { value: [VIEW_ROW] } };
    if (s.method === 'PATCH' && /^\/savedqueries\(/.test(at)) return { status: 204, headers: { etag: 'W/"2"' } };
    if (s.method === 'GET') return { status: 200, body: { value: [] } };
    return { status: 404, body: { error: { message: 'no such resource' } } };
  });
  return started.then((server) => { origin = server.origin; return server; });
}
const at = (s) => `${s.method} ${s.path.replace(/^\/api\/data\/v9\.\d+/, '').replace(/\?.*$/, '')}`;
const writes = (server) => server.seen.filter((s) => s.method !== 'GET');
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);

// The two bases the build makes (build-model-app.js makeSdk): each over its own folder, the solution one with the solution's
// header, the provision one header-less; both over the ONE session client a root gives a role, each told how to read a run
// client's call entry.
async function bases(root, origin) {
  const client = root.connect('dataverse');
  const make = (extra) => bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('ma-build-root-')), instanceUrl: origin, httpClient: client, languageCode: 1033, callEntryOf, ...extra });
  const solution = make({ solutionUniqueName: SOLUTION });
  const provision = make({ createRecovery: 'adoptExact' });
  await solution.initWorkspace();
  await provision.initWorkspace();
  return { solution, provision };
}
const deriveOver = (b) => (_clients, bind) => ({
  solution: b.solution.withTransport((t) => bind(t, 'dataverse')),
  provision: b.provision.withTransport((t) => bind(t, 'dataverse')),
});

test('one workspace across scopes: an item created through the attempt view\'s solution SDK is pushed by the NEW view a configuration write scope derives — one POST, the solution header, its own logical send', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const top = root.views(deriveOver(b));
    const created = await top.solution.createArtifact('environmentVariable', VARIABLE);
    assert.equal(writes(server).length, 0, 'a create in the workspace sends nothing');
    const children = [];
    const row = await root.command(top, (cv) => { children.push(cv); return cv.solution.pushArtifact('environmentVariable', created.id); });
    assert.notEqual(children[0].solution, top.solution, 'the child scope derives its own SDK view');
    assert.equal(row.saved, true);
    assert.equal(row.id, DEFINITION);
    assert.deepEqual(writes(server).map(at), ['POST /environmentvariabledefinitions']);
    assert.equal(writes(server)[0].headers[SOLUTION_HEADER], SOLUTION, 'the solution base\'s header goes with the push');
    assert.ok(server.seen.every((s) => s.auth === `Bearer ${TOKEN}`));
    const offers = root.attempts().map((a) => a.offer);
    assert.equal(offers.length, server.seen.length, 'every physical send is an attempt of the root');
    assert.ok(offers.every((o) => o !== null), 'each names a logical send');
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

test('the header-less control: the same child\'s `withoutSolution()` client sends through the gate WITHOUT the solution header, and the provision view never carries it', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const top = root.views(deriveOver(b));
    await root.command(top, async (cv) => {
      await cv.solution.dataverse.withoutSolution().post('/contoso_things', { name: 'a' });
      await cv.solution.dataverse.post('/contoso_things', { name: 'b' });
      await cv.provision.dataverse.post('/contoso_things', { name: 'c' });
    });
    const sent = writes(server);
    assert.deepEqual(sent.map(at), ['POST /contoso_things', 'POST /contoso_things', 'POST /contoso_things']);
    assert.deepEqual(sent.map((s) => s.headers[SOLUTION_HEADER] || null), [null, SOLUTION, null]);
    assert.equal(new Set(root.attempts().map((a) => a.offer)).size, 3, 'three calls, three logical sends');
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// engine/gates/gate-run.js `admit` holds a request to the method and target every FRONT its ticket passed checked (scope-lineage.js
// forwardFrom, uncheckedFact). The root's session client is such a front (engine/transport/run-transport.js, `gated.front`). With
// the SDK composition, the only place an adapter can sit is ABOVE that front — inside the owner's `derive`, between `bind` and the
// SDK's own transport — so the front checks what the adapter hands it. Pinned here as found:
//   - an adapter that detours the call to ANOTHER run's front is refused unsent there: the ticket is not that run's;
//   - one that retargets to another origin is refused unsent by the session's token-origin check;
//   - one that retargets within the origin SENDS: nothing below can see that the view was asked for another target. That is
//     today's limit, pinned on its own in the next test.
test('the wrong-front controls: a detour to another run\'s front and an off-origin retarget are refused unsent', async () => {
  const server = await org();
  const elsewhere = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const other = evidencedRoot(server.origin, sources());
    const otherFront = other.connect('dataverse');
    const b = await bases(root, server.origin);
    let mode = 'detour';
    const adapter = (t) => ({
      ...t,
      post: (u, body, o) => (mode === 'detour' ? otherFront.post(u, body, o) : t.post(String(u).replace(server.origin, elsewhere.origin), body, o)),
    });
    const top = root.views((_c, bind) => ({ solution: b.solution.withTransport((t) => bind(adapter(t), 'dataverse')) }));
    const post = () => root.command(top, (cv) => failure(cv.solution.dataverse.withoutSolution().post('/contoso_things', { name: 'a' })));
    const detour = await post();
    assert.equal(detour.cause.code, 'gate-scope-refused');
    assert.match(detour.cause.message, /it carries no ticket of this run/);
    mode = 'off-origin';
    const offOrigin = await post();
    assert.match(offOrigin.message, /Refusing to send the Dataverse token .* to a different origin/);
    assert.equal(server.seen.length + elsewhere.seen.length, 0, 'nothing reached either socket');
    assert.equal((await root.end()).status, 'ok');
    assert.equal((await other.end()).status, 'ok');
  } finally {
    await server.close();
    await elsewhere.close();
  }
});

// TODAY'S LIMIT, kept as the red-to-green counterpart of the command wiring's own first tests: the root cannot tell a transport
// handed to `bind` from a retargeted copy of it, so a `derive` that hands `bind` anything but the SDK's own transport (the same
// object, not an equal one) can send a view's call to another target of the same origin. What closes it is outside the root: the
// build's `derive` passes `t` to `bind` unchanged, and no producer module can obtain `bind`. Until both are proved, this sends.
test('today\'s limit: a same-origin retargeted transport handed straight to `bind` is sent — the front checks what it is handed, not what the view was asked', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const retargeted = (t) => ({ ...t, post: (u, body, o) => t.post(String(u).replace('contoso_things', 'contoso_others'), body, o) });
    const top = root.views((_c, bind) => ({ solution: b.solution.withTransport((t) => bind(retargeted(t), 'dataverse')) }));
    const out = await root.command(top, (cv) => failure(cv.solution.dataverse.withoutSolution().post('/contoso_things', { name: 'a' })));
    assert.equal(out, null, 'nothing refused it');
    assert.deepEqual(writes(server).map(at), ['POST /contoso_others'], 'the view was asked for /contoso_things; the retargeted call left');
    assert.equal(root.attempts().length, 1, 'and it is an attempt of the root like any other');
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

test('unbound and frozen: the base SDK itself sends nothing (no ticket of the run); an SDK over a FROZEN view member does not construct, with `callEntryOf` too', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const created = await b.solution.createArtifact('environmentVariable', VARIABLE);
    const direct = await failure(b.solution.pushArtifact('environmentVariable', created.id));
    // The SDK words the gate's refusal of its create as a lost answer ("whether it was applied is unknown"), though nothing left:
    // a refusal the root makes before the socket reaches a push caller as an unknown outcome, not as a refusal. A typed SDK's push
    // answers it as PUSH_OUTCOME_UNKNOWN (engine/transport/push-result.js outcomeUnknown), the lost answer as its cause.
    assert.equal(direct.code, 'PUSH_OUTCOME_UNKNOWN');
    assert.equal(direct.cause.code, 'CONNECTION_ERROR');
    assert.match(direct.cause.message, /got no answer .*whether it was applied is unknown/);
    const rawDirect = await failure(b.solution.dataverse.post('/contoso_things', { name: 'a' }));
    assert.equal(rawDirect.cause.code, 'gate-scope-refused');
    assert.match(rawDirect.cause.message, /it carries no ticket of this run/);
    const top = root.views(deriveOver(b));
    assert.equal(Object.isFrozen(top.dataverse), true);
    assert.throws(() => bundle.createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('ma-build-root-')), instanceUrl: server.origin, httpClient: top.dataverse, callEntryOf }), TypeError);
    assert.equal(server.seen.length, 0, 'nothing reached the socket');
    assert.equal(root.attempts().length, 0);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// A view kept past the scope it was opened in (a producer that leaked its child) is refused at the call entry the SDK opens FIRST
// (engine/transport/sdk-facade.js gatedMembers): before the caller's options, its headers getter included, are read.
test('a child view kept after its scope settled is refused before any getter of the caller\'s options is read, and sends nothing', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const top = root.views(deriveOver(b));
    let leaked = null;
    await root.command(top, async (cv) => { leaked = cv; });
    let reads = 0;
    const options = { get headers() { reads += 1; return {}; } };
    const out = await failure(leaked.solution.dataverse.post('/contoso_things', { name: 'a' }, options));
    assert.equal(out.cause.code, 'gate-scope-refused');
    assert.match(out.cause.message, /its scope is closed/);
    assert.equal(reads, 0, 'the caller\'s options were never read');
    const push = await failure(leaked.solution.pushArtifact('environmentVariable', (await top.solution.createArtifact('environmentVariable', VARIABLE)).id));
    assert.equal(push.code, 'PUSH_OUTCOME_UNKNOWN', 'a leaked view\'s push is refused (worded by the SDK as a lost answer)');
    assert.equal(push.cause.code, 'CONNECTION_ERROR');
    assert.equal(server.seen.length, 0);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// The bases are inited and disposed by this test (as the build's owner will), once each; what is pinned is what the derived views
// see of that: the items stay apart, and once the bases are disposed every derived view, and any new one, is refused.
test('separate solution and provision workspaces, disposed by their owner at the end: the items stay apart, and after the disposal every derived view is refused', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const top = root.views(deriveOver(b));
    const sol = await top.solution.createArtifact('environmentVariable', VARIABLE);
    const listedInProvision = await top.provision.listArtifacts('environmentVariable');
    assert.equal(listedInProvision.some((a) => a.id === sol.id), false, 'the provision workspace does not hold the solution workspace\'s item');
    assert.equal((await root.end()).status, 'ok');
    b.solution.dispose();
    b.provision.dispose();
    // sdk-async-ok: the promise is handed to settle, which awaits it and reports the refusal code.
    const after = await settle(top.solution.createArtifact('environmentVariable', VARIABLE));
    assert.equal(after, 'SESSION_DISPOSED');
    const family = await failure(Promise.resolve().then(() => b.provision.withTransport((t) => t)));
    assert.equal(family.code, 'SESSION_DISPOSED', 'no new view is derived from a disposed base');
    assert.equal(server.seen.length, 0);
  } finally {
    await server.close();
  }
});

// Who refuses a view derived after `dispose`? With the real bundle, BOTH guards would: the compatibility layer's own
// (`transportView` asserts the SDK is live before it reads `wrap`) and, beneath it, the vendored SDK's `withSessionTransport`,
// which refuses a disposed session. The test above cannot tell them apart. This one gives the compatibility layer an SDK whose
// `withSessionTransport` has no guard of its own, so the only refusal left is the layer's — the one a bundle lacking that guard
// would rely on.
test('the compatibility layer\'s own dispose guard: over an SDK whose session view has no guard, a view derived after `dispose` is still refused, before `wrap` or the SDK is asked', async () => {
  const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
  let asked = 0;
  const guardless = { ...bundle, withSessionTransport: (session) => { asked += 1; return session; } };
  const createMakerSdk = createMakerSdkFactory(guardless, { parseUrl: (text) => new URL(text) });
  const client = { get: async () => ({ status: 200, headers: {}, body: {} }), post: async () => ({ status: 204, headers: {}, body: null }), patch: async () => ({ status: 204, headers: {}, body: null }), delete: async () => ({ status: 204, headers: {}, body: null }) };
  const sdk = createMakerSdk({ workspaceStorage: bundle.createNodeWorkspaceStorage(makeTempDir('ma-build-root-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, languageCode: 1033 });
  let wrapped = 0;
  sdk.withTransport((t) => { wrapped += 1; return t; });
  assert.equal(asked, 1, 'a live SDK reaches the session view');
  const wrapsBefore = wrapped;
  sdk.dispose();
  const out = await failure(Promise.resolve().then(() => sdk.withTransport((t) => { wrapped += 1; return t; })));
  assert.equal(out && out.code, 'SESSION_DISPOSED', 'a view derived after dispose is refused');
  assert.equal(asked, 1, 'the SDK\'s session view was never asked: the layer refused first');
  assert.equal(wrapped, wrapsBefore, 'the caller\'s wrap was not called after dispose');
});

// The workflow settlements (host/rule-settlement.js, host/bpf-settlement.js) prepare a push on the attempt's SDK and send it with
// `pushPrepared` from the effect's child scope. The SDK hands back the exact payload it will send; nothing is re-prepared and the
// row is not read again between them.
test('a push prepared on the attempt view is sent by a child scope\'s view: one PATCH, no re-read of the row and no second send', async () => {
  const server = await org();
  try {
    const root = evidencedRoot(server.origin, sources());
    const b = await bases(root, server.origin);
    const top = root.views(deriveOver(b));
    await top.solution.fetchArtifact('view', VIEW_ID);
    await top.solution.updateElement('view', VIEW_ID, '/name', 'Renamed');
    const prep = await top.solution.preparePush('view', VIEW_ID);
    const before = server.seen.length;
    const row = await root.command(top, (cv) => cv.solution.pushPrepared(prep));
    assert.equal(row.saved, true);
    assert.deepEqual(server.seen.slice(before).map(at), [`PATCH /savedqueries(${VIEW_ID})`]);
    const last = root.attempts().slice(-1)[0];
    assert.ok(last.offer !== null);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});
