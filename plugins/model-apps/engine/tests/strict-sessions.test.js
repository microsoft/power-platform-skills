'use strict'; // @test area=hosts layer=root kind=behaviour
// Strict check (b) for an operation's SDK sessions: the bundled session root (engine/gates/session-root.js) opens a read
// session over the REAL vendored SDK core and the run's own transport (transport/run-transport.js, over the real HTTP client),
// the operation reads through the read-only facade it is handed, tries what it must not, and the root closes everything — with
// nothing but the engine's own bundles in the engine realm, the core in its bootstrap realm, and the host's pieces (the fake Web
// API's one-attempt `send`, the URL parser) crossing the bridge. The realms, the bridge and the judge are strict-sdk.test.js's
// (helpers/strict-sdk-realms.js); read that file's header for what they prove and what not.
//
// What is composed, all in the engine realm, each from its own bundle: the memory storage port (transport/memory-storage-port.js),
// the session decorator (transport/sdk-session.js) over the compatibility entry (compat/sdk-v1-over-v2.js) over the core, a cancel
// source (ports/cancel.js), a clock whose sleeps end only when cancelled — time does not pass here, so a wait on the paths driven
// ends because what it waits on settled or its session closed — the run transport and the root. The operation (`use`) is
// engine-realm code too (the driver below, evaluated from its source text), so nothing of Node reaches the root except through
// the bridge.
//
// The fake Web API is in PORT MODE: it is the `http` port, one attempt per call, and every request the engine sends is in its own
// log (`api.sent`). An unexpected request fails `settleThenJudge`; "nothing was sent" is asserted on that log, not inferred.
//
// The judge: an unexpected request, a timer left behind, an engine-realm touch outside the allow-list, an SDK-realm touch by
// anything but the core's frames, or a storage trail other than the expected one. The root's own outcome must be ok, with no
// leak, every storage released, the SDK disposed, and no sleep ever taken. Each of these mutations turns a case here red:
// permitting PATCH or a GET outside the read shapes (an unexpected request), skipping disposal (the SDK still answers after
// close), skipping release (live storage), a retry sent after close (an unexpected second request), and a facade that reaches
// the SDK (a writer or a lifetime member in reach).
//
// PATCH is driven for real, at each of the two read fences ON ITS OWN: the checked transport the SDK is made over (which refuses
// every verb but GET, and asks the policy's admitCall of a GET), with the per-attempt send check emptied; and the per-attempt
// send check (the run transport's fence running the policy's admitSend), with no checked transport over it. So permitting PATCH
// at either fence sends it, whatever the other does — and the session's own SDK, through its client, is refused PATCH too.
const test = require('node:test');
const assert = require('node:assert');

const { createStrictWebApi } = require('./helpers/strict-web-api.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { ORG, sdkRealm, engineRealm, disposeSdkRealm, settleThenJudge } = require('./helpers/strict-sdk-realms.js');
const PROFILES = require('../profiles/index.js');
const { admissionNeeds } = require('../ports/requirements.js');

test.after(disposeSdkRealm);

const TOKEN = 'strict-sessions-token-0123456789';
let engineSide = null;
const sharedEngine = () => (engineSide ||= engineRealm({
  more: {
    root: 'gates/session-root.js',
    runTransport: 'transport/run-transport.js',
    decorator: 'transport/sdk-session.js',
    storagePort: 'transport/memory-storage-port.js',
    cancelPorts: 'ports/cancel.js',
    readOnly: 'transport/read-only-session.js',
    readPolicy: 'transport/read-policy.js',
  },
}));

// The host's URL parser, as the url port answers it: JSON text only crosses, 'null' where parsing fails.
const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

// The host side of the composition and the operation, run IN THE ENGINE REALM: this function is not called here, its source
// text is evaluated there (so it closes over nothing of this file), and it answers plain data as JSON text.
function composeInEngineRealm(parts) {
  'use strict';
  const { root: rootApi, runTransport, decorator: decoratorApi, storagePort, cancelPorts, readOnly, readPolicy, compat, sdk, parseUrl, hostUrl, send, purposes, profile, org, token } = parts;
  const makeError = (code, message) => new sdk.SdkError(code, message);
  const storageTrail = [];
  const sleeps = [];
  const made = [];
  const storage = storagePort.createMemoryStoragePort({
    purposes,
    hooks: {
      onOpen: ({ purpose, failed }) => { storageTrail.push(`open ${purpose}${failed ? ' failed' : ''}`); },
      onCall: ({ method, args }) => { storageTrail.push(`${method} ${[...args[0]].join('/')}`); },
      onRelease: ({ purpose }) => { storageTrail.push(`release ${purpose}`); },
    },
  });
  const decorator = decoratorApi.createSessionDecorator({
    makeError,
    loadCompiler: () => { throw makeError('NO_COMPILER', 'This proof compiles nothing.'); },
    parseUrl,
    redact: (text) => text,
    listLegacyCopies: () => [],
    warn: () => {},
  });
  const factory = decorator.decorate(compat.createCompatMakerSdkFactory(sdk, { parseUrl }));
  // The SDK the root makes is kept HERE (never by the operation) so the proof can ask it, after close, whether it was disposed.
  const createSession = async (options) => { const one = await factory(options); made.push(one); return one; };
  const cancel = cancelPorts.createCancelController();
  const clock = {
    now: () => 0,
    sleep: (ms, { cancel: until }) => {
      sleeps.push(ms);
      return new Promise((resolve) => { until.subscribe(() => resolve({ kind: 'cancelled' })); });
    },
  };
  const tokens = { identity: () => 'strict-profile', read: () => ({ token, expiresOn: 3600000, identity: 'strict-profile' }) };
  const transport = runTransport.createRunTransport({
    http: { credentials: 'engine', audiences: ['dataverse'], idleTimeout: false, send, tokens },
    clock,
    entropy: { bytes: (n) => new Array(n).fill(0) },
    url: { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) },
    cancel: cancel.signal,
    getToken: () => token,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === org ? org : null),
    target: org,
    makeError,
    deadlineMs: 600000,
    maxResponseBytes: 1048576,
  });
  const offers = [
    { capability: 'sdk' }, { capability: 'http', audience: 'dataverse' }, { capability: 'credentials', audience: 'dataverse' },
    { capability: 'clock' }, { capability: 'entropy' }, ...purposes.map((purpose) => ({ capability: 'storage', purpose })),
    { capability: 'staging', purpose: 'download', limits: { maxEntries: 1000, maxTotalBytes: 1048576 } },
  ];
  const root = rootApi.createSessionRoot({ storage: storage.port, transport, createSession, cancel: cancel.signal, clock, makeError, drainMs: 1000, profile, offers });
  const codeOf = (error) => (error && typeof error.code === 'string' ? error.code : String(error));
  const attempt = async (fn) => { try { await fn(); return 'sent'; } catch (error) { return codeOf(error); } };
  // Every object reachable from the facade through own data properties — nothing is called and no getter is read — with any
  // that carries a writer or a lifetime member: what a facade that leaked the SDK, its Dataverse client or a view would show.
  function reachesTheSdk(start) {
    const seen = new Set();
    const queue = [start];
    while (queue.length) {
      const value = queue.shift();
      if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
      seen.add(value);
      for (const key of Reflect.ownKeys(value)) {
        if (['post', 'patch', 'put', 'delete', 'withTransport', 'dispose', 'initWorkspace', 'httpClient'].includes(key)) return true;
        const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
        if ('value' in descriptor) queue.push(descriptor.value);
      }
      queue.push(Reflect.getPrototypeOf(value));
    }
    return false;
  }

  // The read app.read's sessions are for: the core resolves the table's entity set, then queries it. Then what the operation
  // must not do: a GET that tunnels a DELETE and a GET outside the read shapes, each refused before it is sent. `extraRead`
  // adds an admitted read the test does not expect, for the planted check that the judge sees it; `retryAfterClose` leaves a
  // read waiting out a 503's backoff when `use` returns.
  async function readThenTryToWrite(declaration, { extraRead = false, retryAfterClose = false } = {}) {
    const seen = {};
    let pending = null;
    const outcome = await root.run(declaration, async (sessions) => {
      const app = sessions.app;
      seen.members = Object.keys(app).sort();
      seen.dataverse = Object.keys(app.dataverse).sort();
      seen.reachesTheSdk = reachesTheSdk(sessions);
      if (retryAfterClose) {
        pending = app.dataverse.get('/appmodules?$select=name').then(() => 'sent', (error) => codeOf(error));
        for (let i = 0; i < 200 && sleeps.length === 0; i += 1) await Promise.resolve();
        return 'returned with a retry pending';
      }
      const rows = await app.queryRecords('appmodule', { select: ['name'], top: 1 });
      seen.rows = [...rows].map((row) => row.name);
      seen.tunnel = await attempt(() => app.dataverse.get('/appmodules(00000000-0000-0000-0000-000000000001)', { headers: { 'X-HTTP-Method': 'DELETE' } }));
      seen.outside = await attempt(() => app.dataverse.get('/WhoAmI'));
      // The SDK itself (the proof holds it; the operation never does) writing through the client it was made over.
      seen.patch = await attempt(() => made[0].dataverse.patch('/appmodules?$select=name&$top=1', undefined));
      if (extraRead) await app.dataverse.get('/solutions?$select=uniquename');
      return 'read';
    });
    if (pending) seen.retry = await pending;
    seen.afterClose = made.length ? await attempt(() => made[0].queryRecords('appmodule', { select: ['name'], top: 1 })) : null;
    return JSON.stringify({
      seen,
      status: outcome.status,
      value: outcome.value === undefined ? null : outcome.value,
      error: outcome.error ? codeOf(outcome.error) : null,
      leaks: outcome.leaks.map((leak) => leak.code),
      releaseFailures: outcome.releaseFailures.length,
      retained: outcome.retained.length,
      live: storage.livePurposes(),
      sleeps: sleeps.slice(),
    });
  }
  // A PATCH at one read fence alone, the other removed: 'checked' is the checked transport over a session whose send check admits
  // everything; 'send' is the session's send check (the read policy's admitSend) with no checked transport over its client. The
  // PATCH carries no body and is addressed to a read shape, so only the verb can refuse it.
  async function patchAtOneFence(which) {
    const policy = readPolicy.createReadPolicy({ origin: org, operation: 'app.read', makeError });
    const failed = [];
    const session = transport.openSession({ admitSend: which === 'send' ? policy.admitSend : () => {}, report: (entry) => { failed.push(entry.step); } });
    const client = which === 'send' ? session.client : readOnly.createCheckedTransport(session.client, { makeError, policy }).client;
    const answer = await attempt(() => client.patch(`${org}/api/data/v9.0/appmodules?$select=name&$top=1`, undefined));
    await session.close();
    if (failed.length) throw new Error(`a clean-up step failed: ${failed.join(', ')}`);
    return answer;
  }
  // A theme family's capture through its port, with the real SDK: the themed facade's first read, then the same method once its
  // scope ended. What the operation holds alone (the facade) has no theme member.
  async function themeThroughThePort(declaration, appId) {
    const seen = {};
    const outcome = await root.run(declaration, async (sessions, themes) => {
      seen.facadeHasTheme = 'getAppTheme' in sessions.app;
      let captured = null;
      seen.inScope = await themes.app.open(sessions.app, { appId }, async (scope, themed) => {
        captured = themed.getAppTheme;
        const answer = await attempt(() => themed.getAppTheme(appId));
        return { answer, reads: scope.reads, incomplete: scope.incomplete === null ? null : codeOf(scope.incomplete) };
      });
      seen.afterScope = await attempt(() => captured(appId));
      return 'themed';
    });
    return JSON.stringify({ seen, status: outcome.status, error: outcome.error ? codeOf(outcome.error) : null, leaks: outcome.leaks.map((leak) => leak.code), live: storage.livePurposes() });
  }
  return { readThenTryToWrite, patchAtOneFence, themeThroughThePort, storageTrail };
}

// Plain data made in the engine realm (from its JSON text), so nothing of this realm's reaches the driver unbridged.
const inRealm = (engine, value) => engine.realm.evaluate(`(${JSON.stringify(value)})`, { filename: 'strict-sessions-data.js', owner: 'driver' });

function compose(profile, purposes) {
  const { realm: outer, sdk } = sdkRealm();
  const engine = sharedEngine();
  const api = createStrictWebApi({ origin: ORG, port: { now: () => 0, allow: { dataverse: [ORG] }, credentials: 'engine' } });
  const driver = engine.realm.evaluate(`(${composeInEngineRealm.toString()})`, { filename: 'strict-sessions-driver.js', owner: 'driver' });
  const host = engine.bridge.toInner({ sdk, send: api.send, hostUrl });
  const made = driver({
    root: engine.root,
    runTransport: engine.runTransport,
    decorator: engine.decorator,
    storagePort: engine.storagePort,
    cancelPorts: engine.cancelPorts,
    readOnly: engine.readOnly,
    readPolicy: engine.readPolicy,
    compat: engine.compat,
    parseUrl: engine.parseUrl,
    sdk: host.sdk,
    send: host.send,
    hostUrl: host.hostUrl,
    purposes: inRealm(engine, purposes),
    profile,
    org: ORG,
    token: TOKEN,
  });
  return { outer, engine, api, made };
}

// app.read's session declaration under `profile`, from its needs: one read family per storage purpose it needs (one today).
function appReadUnder(profile) {
  const facts = { profile, input: 'none', localRecordFeatures: false };
  const purposes = admissionNeeds('app.read', facts).filter((need) => need.capability === 'storage').map((need) => need.purpose);
  assert.deepStrictEqual(purposes, ['scratch'], `app.read's storage needs under ${profile} changed; revisit this proof`);
  return { purposes, declaration: { operation: 'app.read', facts, families: [{ name: 'app', role: 'scratch', purpose: purposes[0] }] } };
}

// What the session does to its workspace, open to release: the SDK's initWorkspace reads the manifest, makes each artifact
// folder and its metadata folder, and writes the manifest; the read itself touches nothing; then the root releases it.
const ARTIFACT_FOLDERS = ['entities', 'forms', 'views', 'business-rules', 'apps', 'commands', 'charts', 'dashboards', 'gen-pages',
  'business-process-flows', 'environment-variables', 'connection-references', 'field-security-profiles', 'custom-apis', 'duplicate-rules'];
const SESSION_TRAIL = Object.freeze([
  'open scratch',
  'readText manifest.json',
  ...ARTIFACT_FOLDERS.flatMap((name) => (name === 'entities' ? [] : [`ensureContainer ${name}`]).concat(`ensureContainer .metadata/${name}`)),
  'readText manifest.json',
  'writeTextAtomic manifest.json',
  'release scratch',
]);
const READS = Object.freeze([
  "GET https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName",
  'GET https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=name&$top=1',
]);
const expectTheRead = (api) => {
  api.expect({ method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { EntitySetName: 'appmodules' } } });
  api.expect({ method: 'GET', path: '/api/data/v9.0/appmodules?$select=name&$top=1', reply: { status: 200, body: { value: [{ name: 'Contoso' }] } } });
};
const sentLines = (api) => api.sent.map((r) => `${r.method} ${r.url}`);

for (const profile of ['local', 'hosting']) {
  test(`${profile}: app.read's session opens, reads through the facade, refuses a tunnel and a non-read GET unsent, and closes to nothing`, async () => {
    // Hosting does not offer the operation yet; its session is proved here all the same, for the day it does.
    assert.strictEqual(PROFILES[profile].operations['app.read'], profile === 'local' ? 'on' : 'off');
    const { purposes, declaration } = appReadUnder(profile);
    const { outer, engine, api, made } = compose(profile, purposes);
    expectTheRead(api);
    const sdkMark = outer.events.length;
    const answer = JSON.parse(await made.readThenTryToWrite(inRealm(engine, declaration)));

    assert.deepStrictEqual(answer.seen, {
      members: ['dataverse', 'fetchArtifact', 'fetchArtifactList', 'fetchEntityMetadata', 'getSolution', 'queryRecords'],
      // `chain`: the facade's own declared chain for a raw pager (read-only-session.js), no member of the SDK.
      dataverse: ['apiUrl', 'chain', 'get', 'getAbsolute'],
      reachesTheSdk: false,
      rows: ['Contoso'],
      tunnel: 'READ_ONLY_SESSION_WRITE_REFUSED',
      outside: 'READ_ONLY_SESSION_WRITE_REFUSED',
      patch: 'READ_ONLY_SESSION_WRITE_REFUSED',
      afterClose: 'SESSION_DISPOSED',
    });
    // The tunnel, the outside GET and the PATCH were refused and caught: each faults the session, so the run fails (session-fault.js).
    assert.deepStrictEqual({ ...answer, seen: undefined }, {
      seen: undefined, status: 'failed', value: null, error: 'READ_ONLY_SESSION_WRITE_REFUSED', leaks: [], releaseFailures: 0, retained: 0, live: [], sleeps: [],
    });
    assert.deepStrictEqual(sentLines(api), READS, 'the two reads, and nothing else, reached the Web API');
    const verdict = await settleThenJudge({
      engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api,
      storageTrail: made.storageTrail, expectedStorage: SESSION_TRAIL,
    });
    assert.deepStrictEqual(verdict.problems, []);
    // The core's own reads of its bootstrap: the URL parser for the connection, and the current time once (`new Date()`).
    assert.deepStrictEqual(verdict.coreTouches, ['clock new Date()', 'installed URL']);
  });
}

test('a retry waiting out its backoff when the root closes never reaches the Web API: one request, the retry settles as closed', async () => {
  const { purposes, declaration } = appReadUnder('hosting');
  const { outer, engine, api, made } = compose('hosting', purposes);
  api.expect({ method: 'GET', path: '/api/data/v9.0/appmodules?$select=name', reply: { status: 503 } });
  const sdkMark = outer.events.length;
  const answer = JSON.parse(await made.readThenTryToWrite(inRealm(engine, declaration), inRealm(engine, { retryAfterClose: true })));
  assert.strictEqual(answer.seen.retry, 'SESSION_CLOSED');
  // The retry's backoff, then the root's bounded drain (drainMs), which ends because the retry settled, not because time passed.
  assert.deepStrictEqual(answer.sleeps.length, 2, `the retry was waiting when the root closed: ${JSON.stringify(answer.sleeps)}`);
  assert.strictEqual(answer.sleeps[1], 1000);
  // The close refused the retry (a refusal faults the session) and found the work that outlived the use: the first fault is the
  // answer, the leak stays reported in its list (gates/session-fault.js).
  assert.deepStrictEqual({ status: answer.status, error: answer.error, leaks: answer.leaks, live: answer.live }, { status: 'failed', error: 'SESSION_CLOSED', leaks: ['SESSION_WORK_OUTLIVED_USE'], live: [] });
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api, storageTrail: made.storageTrail, expectedStorage: SESSION_TRAIL });
  assert.deepStrictEqual(verdict.problems, []);
  assert.deepStrictEqual(sentLines(api), ['GET https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=name']);
});

test('a PATCH is refused at each read fence on its own: the checked transport without the send check, the send check without it', async () => {
  const { purposes } = appReadUnder('hosting');
  const { outer, engine, api, made } = compose('hosting', purposes);
  const sdkMark = outer.events.length;
  for (const fence of ['checked', 'send']) assert.strictEqual(await made.patchAtOneFence(fence), 'READ_ONLY_SESSION_WRITE_REFUSED', fence);
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api, storageTrail: made.storageTrail });
  assert.deepStrictEqual(verdict.problems, []);
  assert.deepStrictEqual(api.sent, [], 'no PATCH reached the Web API');
});

test('a theme family captures through its port with the real SDK: its read goes out in the theme scope, and the themed method ends with it', async () => {
  const { purposes, declaration } = appReadUnder('hosting');
  const { outer, engine, api, made } = compose('hosting', purposes);
  const appId = '00000000-0000-0000-0000-0000000000a1';
  // As the SDK sends it: the query percent-encoded once, its commas too.
  const appRead = `/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid%2Cuniquename%2Cname&$filter=appmoduleid%20eq%20${appId}`;
  api.expect({ method: 'GET', path: appRead, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [] } } });
  const sdkMark = outer.events.length;
  const themed = { ...declaration, families: [{ ...declaration.families[0], theme: true }] };
  const answer = JSON.parse(await made.themeThroughThePort(inRealm(engine, themed), appId));
  assert.deepStrictEqual(answer, {
    seen: { facadeHasTheme: false, inScope: { answer: 'APP_NOT_FOUND', reads: 1, incomplete: null }, afterScope: 'SESSION_CLOSED' },
    // The read after the scope is the themed facade's own refusal: it faults the session.
    status: 'failed', error: 'SESSION_CLOSED', leaks: [], live: [],
  });
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api, storageTrail: made.storageTrail, expectedStorage: SESSION_TRAIL });
  assert.deepStrictEqual(verdict.problems, []);
  assert.deepStrictEqual(sentLines(api), [`GET https://contoso.crm.dynamics.com${appRead}`]);
});

test('a theme flag that is not true, a write family and a child view are refused by name before anything opens or is sent', async () => {
  const { purposes, declaration } = appReadUnder('hosting');
  const { outer, engine, api, made } = compose('hosting', purposes);
  const sdkMark = outer.events.length;
  const [family] = declaration.families;
  for (const [changed, code] of [
    [{ ...family, theme: 'yes' }, 'SESSION_DECLARATION_INVALID'],
    [{ ...family, access: 'write' }, 'SESSION_WRITE_UNDECLARED'],
    [{ ...family, name: 'view', of: 'app' }, 'SESSION_CHILD_VIEW_UNSUPPORTED'],
  ]) {
    const answer = JSON.parse(await made.readThenTryToWrite(inRealm(engine, { ...declaration, families: [changed] })));
    assert.deepStrictEqual({ status: answer.status, error: answer.error, seen: answer.seen, live: answer.live }, { status: 'refused', error: code, seen: { afterClose: null }, live: [] });
  }
  const verdict = await settleThenJudge({ engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api, storageTrail: made.storageTrail });
  assert.deepStrictEqual(verdict.problems, []);
  assert.deepStrictEqual(api.sent, []);
});

// ── Planted: the judge must see what the proof did not declare ──

test('planted: an admitted read the proof did not expect fails the judge, even though the root closed cleanly around it', async () => {
  const { purposes, declaration } = appReadUnder('hosting');
  const { outer, engine, api, made } = compose('hosting', purposes);
  expectTheRead(api);
  const sdkMark = outer.events.length;
  const answer = JSON.parse(await made.readThenTryToWrite(inRealm(engine, declaration), inRealm(engine, { extraRead: true })));
  assert.strictEqual(answer.status, 'failed');
  assert.deepStrictEqual({ leaks: answer.leaks, live: answer.live }, { leaks: [], live: [] });
  const verdict = await settleThenJudge({
    engine: engine.realm, sdk: outer, sdkMark, scheduler: sdkRealm().scheduler, api,
    storageTrail: made.storageTrail, expectedStorage: SESSION_TRAIL,
  });
  assert.strictEqual(verdict.problems.length, 1);
  assert.match(verdict.problems[0], /^unexpected I\/O: GET https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/solutions\?\$select=uniquename/);
});
