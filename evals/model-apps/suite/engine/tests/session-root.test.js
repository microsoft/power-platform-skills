'use strict'; // @test area=hosts layer=root kind=behaviour
// engine/gates/session-root.js: the SDK sessions of one read-only operation, admitted before any I/O, opened from the
// invocation's ports and closed again on success, failure, cancellation and every host failure. Each case runs over the strict
// in-memory host (helpers/memory-host.js) with the real run transport (run-transport.js) and the real HTTP client: a request the
// case did not declare fails it, and `host.assertDone()` fails a case that leaves storage open or a sleep waiting. The SDK is a
// stand-in that logs its lifetime into the same list as the storage opens and releases, so each case asserts the ORDER.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot, admitDeclaration, SESSION_ROOT_CODES: CODES } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const { createRunTransport } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { READ_MODEL_APP_SURFACE, MANAGED_READ_SURFACE, SESSION_CLOSED } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const APPS = '/api/data/v9.2/appmodules';
const TOKEN = 'session-root-token-0123456789';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const deferred = () => { let resolve; let reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(predicate) {
  for (let i = 0; i < 100 && !predicate(); i += 1) await tick();
  assert.ok(predicate(), 'the awaited event happened');
}
const sends = (host) => host.events.filter((e) => e.port === 'http' && e.op === 'send');
const sleeps = (host) => host.events.filter((e) => e.port === 'clock' && e.op === 'sleep');
const FACTS = Object.freeze({ input: 'none', profile: 'hosting', localRecordFeatures: false });
const declare = (...families) => ({ operation: 'app.read', facts: { ...FACTS }, families });
const APP = Object.freeze({ name: 'app', role: 'scratch', purpose: 'scratch' });
const APP_ID = '00000000-0000-0000-0000-0000000000a1';
const themeAppPath = (appId) => `/api/data/v9.2/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename,name&$filter=${encodeURIComponent(`appmoduleid eq ${appId}`)}`;
const META = Object.freeze({ name: 'meta', role: 'scratch', purpose: 'scratch' });
const savedAppPath = (unique) => `/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,appmoduleidunique&$filter=uniquename%20eq%20'${unique}'&$top=1`;

// The stand-in SDK: the read surface as own data, a writer and a view it must never hand out, and a lifetime logged into `order`.
function fakeSdkFactory(order, behaviour = {}) {
  const made = [];
  const views = [];
  const create = async (options) => {
    const { httpClient, workspaceStorage, instanceUrl } = options;
    const name = `sdk${made.length + 1}`;
    if (behaviour.createFails === made.length) throw refusal('FAKE_CREATE_FAILED', `${name} could not be made`);
    made.push(options);
    let busy = 0;
    const tracked = (fn) => async (...args) => { busy += 1; try { return await fn(...args); } finally { busy -= 1; } };
    // Every piece of the SDK sends through `client`: the SDK's own (`httpClient`, unbound), or a view's (`withTransport`).
    const build = (client) => ({
      queryRecords: tracked(async (set) => ({ status: (await client.get(`${instanceUrl}/api/data/v9.2/${set}`)).status })),
      // The SDK's lookup of an app in its saved layer, as the teardown preview's policy admits it (teardown-read-shapes.js).
      resolveArtifact: tracked(async (kind, { uniqueName }) => ({ status: (await client.get(`${instanceUrl}${savedAppPath(uniqueName)}`)).status })),
      // The theme read's first request, as the SDK's AppThemeApi sends it (engine/gates/theme-read.js names the shapes it judges).
      getAppTheme: tracked(async (appId) => ({ appId, status: (await client.get(`${instanceUrl}${themeAppPath(appId)}`, behaviour.themeOptions)).status })),
      // A read that writes its cache: held open by `behaviour.holdWrite`, so storage is in flight when the session closes.
      fetchArtifact: tracked(async () => { await workspaceStorage.writeTextAtomic(['cache.json'], '{}'); return {}; }),
      fetchArtifactList: tracked(async () => []),
      fetchEntityMetadata: tracked(async () => ({})),
      getSolution: tracked(async () => ({})),
      // The workspace copy a managed restore proves (read-only-session.js MANAGED_READ_SURFACE); sends nothing.
      getArtifact: tracked(async (kind, id) => ({ kind, id })),
      getEntityPrivileges: tracked(async (table) => ({ table, privileges: [] })),
      createRecord: (set, body) => client.post(`${instanceUrl}/api/data/v9.2/${set}`, body),
      dataverse: {
        get: (path) => client.get(`${instanceUrl}${path}`),
        getAbsolute: (url) => client.get(url),
        apiUrl: (path) => `${instanceUrl}/api/data/v9.2/${path}`,
        post: (path, body) => client.post(`${instanceUrl}${path}`, body),
      },
      async initWorkspace() {
        if (behaviour.onInit) behaviour.onInit(name);
        if (behaviour.initFails === name) throw refusal('FAKE_INIT_FAILED', `${name} could not start`);
        order.push(`init:${name}`);
      },
    });
    const sdk = {
      ...build(httpClient),
      dispose() {
        order.push(`dispose:${name}`);
        if (behaviour.disposeRejects === name) return Promise.reject(refusal('FAKE_DISPOSE_REJECTED', `${name} would not close`));
        if (busy > 0 || behaviour.disposeRefuses === name) throw refusal('SESSION_IN_USE', `${name} is still working`);
        return undefined;
      },
      // As the SDK's own: the same SDK, every request of which goes through `wrap(transport)`; a view has no lifetime of its own.
      withTransport(wrap) { views.push(name); return build(wrap(httpClient)); },
    };
    // A case may change the SDK as the host's factory would answer it (a dispose that fails oddly, a member that cannot be read).
    return behaviour.wrap ? behaviour.wrap(sdk, name) : sdk;
  };
  return { create, made, views };
}

// A workspace storage whose write waits for the case to settle it: a storage call still in flight at close.
function withHeldWrite(storage, held) {
  const out = { ...storage };
  out.writeTextAtomic = () => held.promise;
  return out;
}

// The host's storage port, with each open and release logged into `order`; an open can be held, failed or made malformed, a
// release made to fail.
function loggedStorage(host, order, opts = {}) {
  const port = host.ports.storage;
  let opens = 0;
  return {
    purposes: opts.purposes || port.purposes,
    async open(request) {
      opens += 1;
      const n = opens;
      if (opts.openFails === n) host.inject('storage.open', { fail: true });
      if (opts.holdOpen && opts.holdOpen.at === n) await opts.holdOpen.gate.promise;
      const opened = await port.open(request);
      // Every real allocation stays reachable to the case, so one the root rightly quarantined can still be cleaned up.
      if (opts.allocations) opts.allocations.push(opened);
      order.push(`open:${n}`);
      const release = async () => {
        order.push(`release:${n}`);
        await opened.release();
        if (opts.releaseFails === n) throw new Error('the store could not be removed');
      };
      // A release that frees the allocation, then answers as `opts.releaseMode.mode` makes it (a throw, a thenable, ...).
      if (opts.releaseMode && opts.releaseMode.at === n) {
        return { storage: opened.storage, release: () => { order.push(`release:${n}`); opened.release(); return opts.releaseMode.mode(); } };
      }
      if (opts.unreadable === n) {
        opts.stray = opened;
        // It resolves (its `then` reads as absent, so the open settles with it), and nothing else of it can be read.
        const fail = () => { throw new Error('this answer cannot be read'); };
        return new Proxy({}, { get: (target, key) => (key === 'then' ? undefined : fail()), getOwnPropertyDescriptor: fail, ownKeys: fail, has: fail, getPrototypeOf: fail });
      }
      if (opts.malformed === n) {
        // The real allocation stays reachable to the case, so it can be cleaned up when the root rightly could not.
        opts.stray = opened;
        return opts.malformedWithRelease ? { storage: 'not a storage', release } : { storage: 'not a storage' };
      }
      return { storage: opts.holdWrite ? withHeldWrite(opened.storage, opts.holdWrite) : opened.storage, release };
    },
  };
}

function rootOver(host, order, opts = {}) {
  const sdks = fakeSdkFactory(order, opts.behaviour);
  const transport = opts.transport || createRunTransport({
    http: host.ports.http,
    clock: host.ports.clock,
    entropy: host.ports.entropy,
    url: host.ports.url,
    cancel: opts.transportCancel || host.ports.cancel,
    getToken: () => TOKEN,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN,
    makeError: refusal,
    deadlineMs: host.time.now() + 600_000,
    maxResponseBytes: 1024 * 1024,
  });
  // A transport for a root a case composes itself: no root here, so its gate issuer is left for that root to claim.
  if (opts.transportOnly) return { transport };
  const offers = opts.offers || [...composeHost(host.ports).offers, { capability: 'sdk' }];
  const storage = loggedStorage(host, order, opts.storage);
  const root = createSessionRoot({
    storage,
    transport,
    createSession: sdks.create,
    cancel: opts.cancel || host.ports.cancel,
    clock: opts.clock || host.ports.clock,
    makeError: refusal,
    drainMs: opts.drainMs === undefined ? 1000 : opts.drainMs,
    profile: opts.profile || 'hosting',
    offers,
    ...(opts.operation ? { operation: opts.operation } : {}),
    ...(opts.managed !== undefined ? { managed: opts.managed } : {}),
    ...(opts.boundApp ? { boundApp: opts.boundApp } : {}),
  });
  return { root, sdks, transport, storage };
}

test('success: each family opened in order, used, then disposed and released in reverse; a read goes out through the run transport', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [] } } });
  const order = [];
  const { root, sdks } = rootOver(host, order);
  const outcome = await root.run(declare(APP, META), async (sessions) => {
    order.push('use');
    assert.deepEqual(Object.keys(sessions), ['app', 'meta']);
    return sessions.app.queryRecords('appmodules');
  });
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.deepEqual(outcome.value, { status: 200 });
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'init:sdk2', 'use', 'dispose:sdk2', 'release:2', 'dispose:sdk1', 'release:1']);
  assert.equal(sdks.made[0].instanceUrl, ORIGIN, 'the target is the run transport\'s, never the declaration\'s');
  assert.deepEqual([outcome.leaks, outcome.releaseFailures, outcome.retained, outcome.quarantined], [[], [], [], []]);
  assert.ok(Object.isFrozen(outcome));
  host.assertDone();
});

test('the operation holds the approved facade only: no SDK, writer or view; a write through the SDK path is refused unsent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const { root, sdks } = rootOver(host, order);
  let kept;
  const outcome = await root.run(declare(APP), async (sessions) => {
    kept = sessions.app;
    assert.ok(Object.isFrozen(sessions) && Object.getPrototypeOf(sessions) === null);
    assert.deepEqual(Object.keys(kept).sort(), [...READ_MODEL_APP_SURFACE.members, 'dataverse'].sort());
    // `chain` is the facade's own: a raw pager's declared chain, made over the surface's reads.
    assert.deepEqual(Object.keys(kept.dataverse).sort(), [...READ_MODEL_APP_SURFACE.dataverse, 'chain'].sort());
    for (const name of ['createRecord', 'withTransport', 'dispose', 'initWorkspace', 'then']) assert.equal(kept[name], undefined);
    assert.equal(kept.dataverse.post, undefined);
    // The SDK it was made over is reachable only by the root: its own writer is refused by the checked transport, unsent.
    await assert.rejects(sdks.made[0].httpClient.post(`${ORIGIN}${APPS}`, {}), { code: 'READ_ONLY_SESSION_WRITE_REFUSED' });
    return 'read';
  });
  // The refusal was caught by `use`, yet it faults the session: the run fails with it (session-fault.js).
  assert.deepEqual([outcome.status, outcome.error.code], ['failed', 'READ_ONLY_SESSION_WRITE_REFUSED']);
  await assert.rejects(kept.queryRecords('appmodules'), { code: SESSION_CLOSED });
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('the SDK the root made sends nothing on its own: a read it sends unbound carries no ticket and is refused unsent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const { root, sdks } = rootOver(host, order);
  const outcome = await root.run(declare(APP), async () => {
    // Refused at the checked transport's entry, before its policy or the client reads anything of the call.
    await assert.rejects(sdks.made[0].httpClient.get(`${ORIGIN}${APPS}`), { message: /carries no ticket of this run/ });
    return 'refused';
  });
  // Caught by `use` or not, the refusal faults the session.
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.error.message, /carries no ticket of this run/);
  assert.deepEqual(sdks.views, ['sdk1'], 'the operation\'s reads go through the root view, made once');
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('a run that prepares reads before any SDK is made, under the root\'s ticket, and every SDK is made with the language it answered', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: '/api/data/v9.2/organizations?$select=languagecode&$top=1', headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [{ languagecode: 3082 }] } } });
  const order = [];
  const { root, sdks } = rootOver(host, order);
  let captured;
  const outcome = await root.run(declare(APP, META), async () => {
    order.push('use');
    await assert.rejects(captured('organizations?$select=languagecode&$top=1'), { code: SESSION_CLOSED });
  }, {
    async prepare(get) {
      captured = get;
      assert.equal(sdks.made.length, 0, 'nothing is made before the preparation');
      const answer = await get('organizations?$select=languagecode&$top=1');
      order.push(`prepare:${answer.status}`);
      return { languageCode: answer.body.value[0].languagecode };
    },
  });
  // The late read through the preparation's `get` is refused unsent, and faults the session though `use` caught it.
  assert.deepEqual([outcome.status, outcome.error.code], ['failed', SESSION_CLOSED]);
  assert.deepEqual(order, ['open:1', 'prepare:200', 'init:sdk1', 'open:2', 'init:sdk2', 'use', 'dispose:sdk2', 'release:2', 'dispose:sdk1', 'release:1']);
  assert.deepEqual(sdks.made.map((options) => options.languageCode), [3082, 3082]);
  host.assertDone();
});

test('a preparation that answers what a run cannot use, or run options that are not { prepare }, open no SDK', async () => {
  for (const [options, status] of [
    [{ prepare: () => ({ languageCode: '1033' }) }, 'failed'],
    [{ prepare: () => ({ languageCode: 1033, other: 1 }) }, 'failed'],
    [{ prepare: () => ({ get languageCode() { return 1033; } }) }, 'failed'],
    [{ prepare: () => { throw new Error('the read failed'); } }, 'failed'],
    [{ prepare: 'not a function' }, 'refused'],
    [{ prepare: () => ({}), extra: true }, 'refused'],
  ]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const order = [];
    const { root, sdks } = rootOver(host, order);
    const outcome = await root.run(declare(APP), async () => assert.fail('use is never called'), options);
    assert.equal(outcome.status, status);
    assert.equal(sdks.made.length, 0);
    assert.deepEqual(order, status === 'refused' ? [] : ['open:1', 'release:1']);
    assert.deepEqual([outcome.leaks, outcome.quarantined], [[], []]);
    host.assertDone();
  }
  // No language answered: the SDK is made without one, as the command line makes it when the language is not known yet.
  const host = createMemoryHost({ credentials: 'engine' });
  const { root, sdks } = rootOver(host, []);
  const outcome = await root.run(declare(APP), async () => 'read', { prepare: async () => ({}) });
  assert.equal(outcome.status, 'ok');
  assert.equal('languageCode' in sdks.made[0], false);
});

test('a theme family: its port opens a child scope whose themed read is judged and counted there; the facade alone reads no theme', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: themeAppPath(APP_ID), reply: { status: 200, body: { value: [{ appmoduleid: APP_ID, uniquename: 'contoso_app', name: 'Contoso' }] } } });
  const order = [];
  const { root, sdks } = rootOver(host, order);
  let kept;
  let captured;
  const outcome = await root.run(declare({ ...APP, theme: true }), async (sessions, themes) => {
    assert.ok(Object.isFrozen(themes) && Object.getPrototypeOf(themes) === null);
    assert.deepEqual(Object.keys(themes), ['app']);
    kept = { port: themes.app, facade: sessions.app };
    assert.equal(sessions.app.getAppTheme, undefined, 'the facade has no theme capability of its own');
    assert.equal(themes.app.guarded(sessions.app), true);
    for (const other of [sdks.made[0].httpClient, { ...sessions.app }, null]) assert.equal(themes.app.guarded(other), false);
    return themes.app.open(sessions.app, { appId: APP_ID }, async (scope, themed) => {
      assert.deepEqual(Object.keys(themed).sort(), ['dataverse', 'getAppTheme']);
      assert.deepEqual(Object.keys(themed.dataverse), ['get']);
      captured = themed.getAppTheme;
      const answer = await themed.getAppTheme(APP_ID);
      return { answer, reads: scope.reads, incomplete: scope.incomplete };
    });
  });
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.deepEqual(outcome.value, { answer: { appId: APP_ID, status: 200 }, reads: 1, incomplete: null });
  // The themed facade was made for that scope: a method captured from it is refused once the scope ended, and the port once
  // the root closed — nothing more is sent.
  await assert.rejects(captured(APP_ID), { code: SESSION_CLOSED });
  await assert.rejects(kept.port.open(kept.facade, { appId: APP_ID }, () => assert.fail('never run')));
  assert.equal(sends(host).length, 1);
  host.assertDone();
});

// A theme read opened for an SDK the port does not guard is refused, and — as every refusal of the engine — faults the session,
// even when the caller catches it and goes on.
test('a theme read opened for an SDK the port does not guard is refused and faults the session, caught or not', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { root } = rootOver(host, []);
  const outcome = await root.run(declare({ ...APP, theme: true }), async (sessions, themes) => {
    await assert.rejects(themes.app.open({ ...sessions.app }, { appId: APP_ID }, () => assert.fail('never run')), { code: CODES.THEME_SCOPE_FOREIGN });
    return 'answered';
  });
  assert.deepEqual([outcome.status, outcome.error && outcome.error.code], ['failed', CODES.THEME_SCOPE_FOREIGN]);
  assert.equal(sends(host).length, 0);
  host.assertDone();
});

// The themed facade is revoked AT its scope's seal, not when the work settles: a method captured from it is refused from the seal
// on with SESSION_CLOSED, while the work is still running: the SDK's member is not reached again (a member that answers from its
// own cache would otherwise answer), and nothing more is sent.
test('a theme scope\'s seal revokes its themed facade at once: a captured method is refused while the work still runs', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: themeAppPath(APP_ID), reply: { status: 200, body: { value: [{ appmoduleid: APP_ID, uniquename: 'contoso_app', name: 'Contoso' }] } } });
  let reached = 0;
  const wrap = (sdk) => {
    const viewOf = sdk.withTransport;
    sdk.withTransport = (through) => {
      const view = viewOf(through);
      const read = view.getAppTheme;
      view.getAppTheme = (...args) => { reached += 1; return read(...args); };
      return view;
    };
    return sdk;
  };
  const { root } = rootOver(host, [], { behaviour: { wrap } });
  let seen;
  const outcome = await root.run(declare({ ...APP, theme: true }), (sessions, themes) => themes.app.open(sessions.app, { appId: APP_ID }, async (scope, themed) => {
    const captured = themed.getAppTheme;
    await captured(APP_ID);
    // Called while the seal is still draining the gate, not only after it: the refusal is the seal's, at once.
    const sealing = scope.seal();
    const during = captured(APP_ID).then(() => 'answered', (error) => error.code);
    await sealing;
    const after = await captured(APP_ID).then(() => 'answered', (error) => error.code);
    seen = { during: await during, after, reached, sent: sends(host).length };
  }));
  // The themed facade's own refusal (a call after its seal) faults the session, as every refusal of the engine does, in a theme scope too.
  assert.deepEqual([outcome.status, outcome.error.code], ['failed', SESSION_CLOSED]);
  assert.deepEqual(seen, { during: SESSION_CLOSED, after: SESSION_CLOSED, reached: 1, sent: 1 });
  host.assertDone();
});
test('a theme read is judged at the send, in its own scope: an answer that names another app fails the capture as incomplete', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: themeAppPath(APP_ID), reply: { status: 200, body: { value: [{ appmoduleid: '00000000-0000-0000-0000-0000000000b2', uniquename: 'other', name: 'Other' }] } } });
  const order = [];
  const { root } = rootOver(host, order);
  const outcome = await root.run(declare({ ...APP, theme: true }), (sessions, themes) => themes.app.open(sessions.app, { appId: APP_ID }, async (scope, themed) => {
    const failed = await themed.getAppTheme(APP_ID).then(() => null, (error) => error.code);
    return { failed, incomplete: scope.incomplete !== null };
  }));
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.deepEqual(outcome.value, { failed: CODES.THEME_SCOPE_FOREIGN, incomplete: true });
  host.assertDone();
});

// A required theme read the checked transport refuses (between the gate's view and the sending client: its options, the read
// policy) sends nothing, and neither the view nor the client hears of it. It is still a failed logical read: latched once, at
// the call that received it, while the caller is handed the refusal with its own code. The caller here swallows it, as the SDK
// may, and the scope must not look like a complete capture. The latch serves the capture's verdict and is no substitute for the
// session fault: the refusal is the ENGINE's, so the run fails with it, whatever the caller made of it.
for (const [label, themeOptions, why] of [
  ['a header the read policy refuses', { headers: { 'X-HTTP-Method': 'DELETE' } }, /tunnels a method through X-HTTP-Method/],
  ['options that are not a read\'s', { timeout: 5 }, /only reads: a GET request was refused/],
]) {
  test(`a required theme read refused by the checked transport (${label}) latches the scope's failed read once, with nothing sent`, async () => {
    const host = createMemoryHost({ credentials: 'engine' });
    const { root } = rootOver(host, [], { behaviour: { themeOptions } });
    let seen = null;
    const outcome = await root.run(declare({ ...APP, theme: true }), (sessions, themes) => themes.app.open(sessions.app, { appId: APP_ID }, async (scope, themed) => {
      const swallowed = await themed.getAppTheme(APP_ID).then(() => null, (error) => ({ code: error.code, message: error.message }));
      const sealed = await scope.seal();
      seen = { swallowed, failedRead: sealed.failedRead, sent: sends(host).length };
      return 'answered';
    }));
    // The session is faulted at the refusal: the run fails with the refusal itself, though the caller swallowed it and answered.
    assert.deepEqual([outcome.status, outcome.error.code], ['failed', 'READ_ONLY_SESSION_WRITE_REFUSED']);
    assert.match(outcome.error.message, why);
    // The caller's refusal is the checked transport's own, its code and its reason, not a failure made from the latch.
    assert.equal(seen.swallowed.code, 'READ_ONLY_SESSION_WRITE_REFUSED');
    assert.match(seen.swallowed.message, why);
    assert.ok(seen.failedRead, 'the refused required read is latched');
    assert.equal(typeof seen.failedRead.operation, 'string');
    assert.equal(seen.failedRead.failure, 'got no complete answer');
    assert.equal(seen.failedRead.count, 1);
    assert.equal(seen.sent, 0);
    host.assertDone();
  });
}

test('every refusal comes before anything opens, by name, and reads the declaration once', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const { root } = rootOver(host, order);
  let getterReads = 0;
  const withGetter = declare(APP);
  Object.defineProperty(withGetter, 'families', { enumerable: true, get() { getterReads += 1; return [APP]; } });
  const cases = [
    [declare({ ...META, of: 'app' }), CODES.CHILD_VIEW_UNSUPPORTED],
    [declare({ ...APP, access: 'write' }), CODES.WRITE_UNDECLARED],
    [{ operation: 'app.build', facts: { ...FACTS, pagesPhase: false }, families: [{ ...APP, access: 'write' }] }, CODES.WRITE_UNSUPPORTED],
    [declare({ ...APP, surface: { members: ['queryRecords'], dataverse: ['post'] } }), CODES.SURFACE_UNAPPROVED],
    [declare({ ...APP, options: { verbose: true } }), CODES.SURFACE_UNAPPROVED],
    [declare({ ...APP, readPosts: [] }), CODES.SURFACE_UNAPPROVED],
    [declare({ ...APP, theme: false }), CODES.DECLARATION_INVALID],
    [declare({ ...APP, theme: 'yes' }), CODES.DECLARATION_INVALID],
    [declare({ ...APP, orgUrl: 'https://fabrikam.crm.dynamics.com' }), CODES.DECLARATION_INVALID],
    [declare({ ...APP, extra: 1 }), CODES.DECLARATION_INVALID],
    [declare(Object.create({ name: 'app', role: 'scratch', purpose: 'scratch' })), CODES.DECLARATION_INVALID],
    [declare(new (class Family { constructor() { Object.assign(this, APP); } })()), CODES.DECLARATION_INVALID],
    [declare(APP, { ...APP }), CODES.DECLARATION_INVALID],
    [declare({ ...APP, purpose: 'isolated-read' }), CODES.DECLARATION_INVALID],
    [{ operation: 'app.unknown', facts: FACTS, families: [APP] }, CODES.DECLARATION_INVALID],
    [{ operation: 'app.read', facts: { ...FACTS, profile: 'local' }, families: [APP] }, CODES.DECLARATION_INVALID],
    [{ operation: 'app.read', facts: { input: 'none' }, families: [APP] }, CODES.DECLARATION_INVALID],
    [{ ...declare(APP), mutates: false }, CODES.DECLARATION_INVALID],
    [withGetter, CODES.DECLARATION_INVALID],
  ];
  for (const [i, [declaration, code]] of cases.entries()) {
    const outcome = await root.run(declaration, () => order.push('use'));
    assert.equal(outcome.status, 'refused', `case ${i}`);
    assert.equal(outcome.error.code, code, `case ${i}: ${outcome.error.message}`);
    assert.match(outcome.error.message, /nothing was opened/);
  }
  assert.equal((await root.run(declare(APP), 'not a function')).error.code, CODES.DECLARATION_INVALID);
  assert.equal(getterReads, 0, 'an accessor is refused unread');
  const noSdk = rootOver(host, order, { offers: composeHost(host.ports).offers });
  assert.equal((await noSdk.root.run(declare(APP), () => order.push('use'))).error.code, CODES.CAPABILITY_UNAVAILABLE);
  const noScratch = rootOver(host, order, { storage: { purposes: ['isolated-read'] } });
  assert.equal((await noScratch.root.run(declare(APP), () => order.push('use'))).error.code, CODES.STORAGE_UNAVAILABLE);
  assert.deepEqual(order, []);
  host.assertDone();
});

test('a root runs the one operation it was made for: that operation\'s surface and read policy, and no other operation\'s declaration', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: savedAppPath('contoso_app'), headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { value: [] } } });
  const order = [];
  const { root } = rootOver(host, order, { operation: 'app.teardown.plan', boundApp: 'contoso_app' });
  const plan = (...families) => ({ ...declare(...families), operation: 'app.teardown.plan' });
  // Another operation's declaration, admitted by the table, is refused by the root before anything opens.
  const other = await root.run(declare(APP), () => order.push('use'));
  assert.equal(other.status, 'refused');
  assert.equal(other.error.code, CODES.DECLARATION_INVALID);
  assert.match(other.error.message, /this root runs app.teardown.plan, not app.read; nothing was opened/);
  assert.deepEqual(order, []);
  // Its own: the preview's surface (no download member), its read admitted; a read the download sends and it does not, refused unsent.
  const ok = await root.run(plan(APP), async ({ app }) => {
    assert.deepEqual(Object.keys(app).sort(), ['dataverse', 'queryRecords', 'resolveArtifact']);
    return app.resolveArtifact('app', { uniqueName: 'contoso_app' });
  });
  assert.equal(ok.status, 'ok', ok.error && ok.error.message);
  // A table the preview never reads through the SDK is refused by the measured surface; a path it never requests, by the read policy.
  // Each on a root of its own: a root is one invocation, and its first refusal is the fault every later run of it answers.
  const bound = () => rootOver(host, order, { operation: 'app.teardown.plan', boundApp: 'contoso_app' }).root;
  const unmeasured = await bound().run(plan(APP), ({ app }) => app.queryRecords('appmodules'));
  assert.equal(unmeasured.status, 'failed');
  assert.equal(unmeasured.error.code, 'SESSION_ARGUMENT_UNAPPROVED', unmeasured.error.message);
  const refusedRead = await bound().run(plan(APP), ({ app }) => app.dataverse.get('/solutions?$select=uniquename'));
  assert.equal(refusedRead.status, 'failed');
  assert.equal(refusedRead.error.code, 'READ_ONLY_SESSION_WRITE_REFUSED', refusedRead.error.message);
  // A preview root not told which app it was opened for looks up no app at all.
  const unbound = rootOver(host, order, { operation: 'app.teardown.plan' });
  const lookup = await unbound.root.run(plan(APP), ({ app }) => app.resolveArtifact('app', { uniqueName: 'contoso_app' }));
  assert.equal(lookup.error.code, 'SESSION_ARGUMENT_UNAPPROVED', lookup.error.message);
  // The download's root refuses the preview's declaration the same way; a root for an operation with no read policy is not made.
  const download = rootOver(host, order);
  assert.match((await download.root.run(plan(APP), () => order.push('use'))).error.message, /this root runs app.read, not app.teardown.plan/);
  assert.throws(() => rootOver(host, order, { operation: 'app.build' }), /operation is app.read or app.teardown.plan/);
  host.assertDone();
});

test('a managed root is a local app.read\'s alone: it hands the restore\'s workspace read and admits its reads; a plain root does neither', async () => {
  const CONNECTION_READ = '/api/data/v9.0/connectionreferences(00000000-0000-0000-0000-0000000000c1)?$select=connectionreferenceid';
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: CONNECTION_READ, headers: { authorization: `Bearer ${TOKEN}` }, reply: { status: 200, body: { connectionreferenceid: 'c1' } } });
  const order = [];
  const local = () => ({ ...declare(APP), facts: { ...FACTS, profile: 'local' } });
  // A local host's offers: the hosting ones and the download staging a local app.read needs.
  const offers = [...composeHost(host.ports).offers, { capability: 'sdk' }, { capability: 'staging', purpose: 'download', limits: { maxEntries: 10, maxTotalBytes: 1000 } }];
  const managed = rootOver(host, order, { profile: 'local', managed: true, offers }).root;
  const ok = await managed.run(local(), async ({ app }) => {
    assert.deepEqual(Object.keys(app).sort(), [...MANAGED_READ_SURFACE.members, 'dataverse'].sort());
    assert.deepEqual(await app.getArtifact('view', 'v1'), { kind: 'view', id: 'v1' });
    assert.deepEqual(await app.getEntityPrivileges('contoso_item'), { table: 'contoso_item', privileges: [] });
    return app.dataverse.get(CONNECTION_READ);
  });
  assert.equal(ok.status, 'ok', ok.error && ok.error.message);
  // Each is called only with the texts it takes: a call of another shape is refused and fails the run.
  for (const [label, call] of [['getEntityPrivileges()', (app) => app.getEntityPrivileges()], ['getArtifact(view)', (app) => app.getArtifact('view')]]) {
    const refused = await managed.run(local(), async ({ app }) => call(app));
    assert.deepEqual([refused.status, refused.error.code], ['failed', 'SESSION_ARGUMENT_UNAPPROVED'], label);
  }
  // The same read on a plain local root: no workspace read is handed, and the read is refused unsent.
  const plain = await rootOver(host, order, { profile: 'local', offers }).root.run(local(), async ({ app }) => {
    assert.equal(app.getArtifact, undefined);
    assert.equal(app.getEntityPrivileges, undefined);
    return app.dataverse.get(CONNECTION_READ);
  });
  assert.deepEqual([plain.status, plain.error.code], ['failed', 'READ_ONLY_SESSION_WRITE_REFUSED']);
  // Only a local app.read root is made managed: hosting, the teardown preview, or a managed that is not `true` is refused when made.
  for (const opts of [{ managed: true }, { profile: 'hosting', managed: true }, { profile: 'local', managed: true, operation: 'app.teardown.plan' }, { profile: 'local', managed: 'yes' }]) {
    assert.throws(() => rootOver(host, order, opts), /only a local app.read reads for a managed restore/, JSON.stringify(opts));
  }
  host.assertDone();
});

test('admission is a frozen snapshot: changing the declaration while the run opens changes nothing', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const gate = deferred();
  const { root } = rootOver(host, order, { storage: { holdOpen: { at: 1, gate } } });
  const declaration = declare({ ...APP });
  const running = root.run(declaration, (sessions) => Object.keys(sessions));
  await tick();
  declaration.families.push({ ...META });
  declaration.families[0].name = 'renamed';
  gate.resolve();
  const outcome = await running;
  assert.deepEqual(outcome.value, ['app']);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1']);
  const admitted = admitDeclaration(declare(APP), { profile: 'hosting', offers: [...composeHost(host.ports).offers, { capability: 'sdk' }], storagePurposes: ['scratch'] }).admitted;
  assert.ok(Object.isFrozen(admitted) && Object.isFrozen(admitted.families) && Object.isFrozen(admitted.families[0]) && Object.isFrozen(admitted.facts));
  host.assertDone();
});

test('cancellation before the run, or during the final storage.open, hands nothing out: use is never called', async () => {
  const before = createMemoryHost({ credentials: 'engine' });
  before.cancel();
  const order = [];
  const outcome = await rootOver(before, order).root.run(declare(APP), () => order.push('use'));
  assert.equal(outcome.status, 'cancelled');
  assert.deepEqual(order, []);
  before.assertDone();

  const host = createMemoryHost({ credentials: 'engine' });
  const gate = deferred();
  const { root } = rootOver(host, order, { storage: { holdOpen: { at: 2, gate } } });
  const running = root.run(declare(APP, META), () => order.push('use'));
  await until(() => order.includes('init:sdk1'));
  host.cancel();
  gate.resolve();
  const late = await running;
  assert.equal(late.status, 'cancelled');
  assert.equal(late.error.code, CODES.CANCELLED);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'release:2', 'dispose:sdk1', 'release:1']);
  host.assertDone();
});

test('cancellation after the final open (while the last workspace initialises) never calls use; everything is closed', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const { root } = rootOver(host, order, { behaviour: { onInit: (name) => { if (name === 'sdk2') host.cancel(); } } });
  const outcome = await root.run(declare(APP, META), () => order.push('use'));
  assert.equal(outcome.status, 'cancelled');
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'init:sdk2', 'dispose:sdk2', 'release:2', 'dispose:sdk1', 'release:1']);
  host.assertDone();
});

test('cancellation while use runs revokes at once; use is waited for drainMs, then reported unsettled; all is closed', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const { root } = rootOver(host, order, { drainMs: 500 });
  const never = deferred();
  let refusedAfterCancel = null;
  const running = root.run(declare(APP), async (sessions) => {
    order.push('use');
    host.cancel();
    refusedAfterCancel = await sessions.app.queryRecords('appmodules').catch((error) => error.code);
    return never.promise;
  });
  await until(() => sleeps(host).length === 1);
  await host.time.advance(500);
  const outcome = await running;
  assert.equal(outcome.status, 'cancelled');
  assert.equal(refusedAfterCancel, SESSION_CLOSED, 'a read after the cancel is refused, not sent');
  assert.deepEqual(outcome.leaks.map((leak) => leak.code), [CODES.USE_UNSETTLED]);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'use', 'dispose:sdk1', 'release:1']);
  assert.deepEqual(sends(host), []);
  host.assertDone();
});

test('a retry waiting out its backoff when the root closes never leaves: it settles as closed, the storage is released', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  host.http.expect({ method: 'GET', path: APPS, reply: { status: 503 } });
  const order = [];
  const { root } = rootOver(host, order);
  let pending;
  const outcome = await root.run(declare(APP), async (sessions) => {
    pending = sessions.app.queryRecords('appmodules');
    pending.catch(() => {});
    await until(() => sleeps(host).length === 1);
    return 'returned with a retry pending';
  });
  await assert.rejects(pending, { code: SESSION_CLOSED });
  assert.equal(outcome.status, 'failed');
  // The close refused the retry, which faults the session: the first fault is the answer, and the work that outlived the use is
  // still reported as a leak.
  assert.equal(outcome.error.code, SESSION_CLOSED);
  assert.deepEqual(outcome.leaks, [{ family: 'app', code: CODES.WORK_OUTLIVED_USE, inFlight: 2, drained: true }]);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1']);
  await host.time.advance(120_000);
  await tick();
  assert.equal(sends(host).length, 1, 'only the first attempt reached the port');
  host.assertDone();
});

const turns = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('storage still in flight at close is retained with a cleanup owner; its release waits for the drain and the SDK disposal', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const holdWrite = deferred();
  const { root } = rootOver(host, order, { storage: { holdWrite }, drainMs: 300 });
  const running = root.run(declare(APP), (sessions) => {
    sessions.app.fetchArtifact('app', 'x').catch(() => {});
    return 'returned';
  });
  await until(() => sleeps(host).length === 1);
  host.cancel();
  await host.time.advance(300);
  const outcome = await running;
  assert.equal(outcome.status, 'cancelled', 'a cancel seen while draining is the outcome');
  assert.deepEqual(outcome.leaks.map((leak) => [leak.code, leak.drained]), [[CODES.WORK_OUTLIVED_USE, false], [CODES.STORAGE_RETAINED, undefined]]);
  assert.deepEqual(order, ['open:1', 'init:sdk1'], 'an SDK whose work is live is not disposed under it');
  assert.deepEqual(outcome.quarantined, []);
  assert.equal(outcome.retained.length, 1);
  const [owner] = outcome.retained;
  assert.deepEqual([owner.family, owner.retained, owner.because], ['app', 'workspace storage', 'its work had not drained']);

  // Released early, the owner waits: nothing is disposed or released while the write is still in flight.
  const early = owner.release();
  await turns();
  assert.deepEqual(order, ['open:1', 'init:sdk1']);
  holdWrite.resolve();
  assert.deepEqual(await early, { released: true });
  assert.equal(owner.release(), early, 'once only');
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1'], 'drained, then disposed, then released');
  host.assertDone();
});

test('a retained owner whose SDK will not dispose, or whose release fails, answers quarantined: never released, never reused', async () => {
  for (const [opts, because] of [
    [{ behaviour: { disposeRejects: 'sdk1' } }, 'its SDK was not disposed'],
    [{ storage: { releaseFails: 1 } }, 'its release failed'],
  ]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const order = [];
    const holdWrite = deferred();
    const allocations = [];
    const storage = { ...(opts.storage || {}), holdWrite, allocations };
    const { root } = rootOver(host, order, { ...opts, storage, drainMs: 300 });
    const running = root.run(declare(APP), (sessions) => {
      sessions.app.fetchArtifact('app', 'x').catch(() => {});
      return 'returned';
    });
    await until(() => sleeps(host).length === 1);
    await host.time.advance(300);
    const outcome = await running;
    assert.equal(outcome.retained.length, 1);
    holdWrite.resolve();
    const answered = await outcome.retained[0].release();
    assert.equal(answered.released, false, because);
    assert.deepEqual([answered.quarantined.family, answered.quarantined.retained, answered.quarantined.because], ['app', 'workspace storage', because]);
    assert.ok(Object.isFrozen(answered) && Object.isFrozen(answered.quarantined));
    if (opts.behaviour) {
      assert.equal(order.includes('release:1'), false, 'storage under an SDK that did not dispose is never released');
      await allocations[0].release();
    }
    host.assertDone();
  }
});

test('host failures are cleaned up: a second open failing, an open resolving malformed, createSession or openSession failing', async () => {
  const order = [];
  const second = createMemoryHost({ credentials: 'engine' });
  const failed = await rootOver(second, order, { storage: { openFails: 2 } }).root.run(declare(APP, META), () => order.push('use'));
  assert.equal(failed.status, 'failed');
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1']);
  second.assertDone();

  for (const malformedWithRelease of [true, false]) {
    order.length = 0;
    const host = createMemoryHost({ credentials: 'engine' });
    const storage = { malformed: 1, malformedWithRelease };
    const outcome = await rootOver(host, order, { storage }).root.run(declare(APP), () => order.push('use'));
    assert.equal(outcome.status, 'failed');
    if (malformedWithRelease) {
      assert.deepEqual(order, ['open:1', 'release:1'], 'an own release on a malformed answer is still called');
      assert.deepEqual(outcome.leaks, []);
    } else {
      assert.deepEqual(order, ['open:1']);
      const because = 'the host answered an open with no release';
      assert.deepEqual(outcome.leaks, [{ family: 'app', code: CODES.STORAGE_QUARANTINED, retained: 'workspace storage', because }]);
      assert.deepEqual([outcome.retained, outcome.quarantined], [[], [{ family: 'app', retained: 'workspace storage', because }]]);
      await storage.stray.release();
    }
    host.assertDone();
  }

  order.length = 0;
  const create = createMemoryHost({ credentials: 'engine' });
  const createFailed = await rootOver(create, order, { behaviour: { createFails: 1 } }).root.run(declare(APP, META), () => order.push('use'));
  assert.equal(createFailed.error.code, 'FAKE_CREATE_FAILED');
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'release:2', 'dispose:sdk1', 'release:1']);
  create.assertDone();

  order.length = 0;
  const session = createMemoryHost({ credentials: 'engine' });
  const transport = { origin: ORIGIN, claimGateIssuer: () => () => {}, openSession: () => { throw new Error('the session could not be made'); } };
  const sessionFailed = await rootOver(session, order, { transport }).root.run(declare(APP), () => order.push('use'));
  assert.equal(sessionFailed.status, 'failed');
  assert.deepEqual(order, ['open:1', 'release:1']);
  session.assertDone();

  // The real run transport, whose client can no longer be made when the session opens: storage is released and the session left
  // no subscription on the run's cancel signal.
  order.length = 0;
  const real = createMemoryHost({ credentials: 'engine' });
  let live = 0;
  const counted = {
    isCancelled: () => real.ports.cancel.isCancelled(),
    subscribe(fn) { const off = real.ports.cancel.subscribe(fn); live += 1; return () => { live -= 1; off(); }; },
  };
  let recognised = true;
  const late = createRunTransport({
    http: real.ports.http, clock: real.ports.clock, entropy: real.ports.entropy, url: real.ports.url, cancel: counted, getToken: () => TOKEN,
    dataverseOrigin: (text) => (recognised && text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: real.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  });
  recognised = false;
  const lateFailed = await rootOver(real, order, { transport: late }).root.run(declare(APP), () => order.push('use'));
  assert.equal(lateFailed.status, 'failed');
  assert.deepEqual(order, ['open:1', 'release:1']);
  assert.equal(live, 0, 'the session that could not be made subscribed to nothing');
  real.assertDone();
});

test('a dispose that throws or rejects quarantines the storage: reported, never released, no owner handed back; a failed release is quarantined; use failing still closes', async () => {
  for (const behaviour of [{ disposeRefuses: 'sdk1' }, { disposeRejects: 'sdk1' }]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const order = [];
    const allocations = [];
    const outcome = await rootOver(host, order, { behaviour, storage: { allocations } }).root.run(declare(APP), () => 'done');
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.error.code, CODES.LEAKED);
    assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1'], 'never released');
    assert.deepEqual(outcome.retained, [], 'nothing handed back as releasable');
    assert.deepEqual(outcome.quarantined, [{ family: 'app', retained: 'workspace storage', because: 'its SDK was not disposed' }]);
    assert.equal(outcome.leaks.at(-1).code, CODES.STORAGE_QUARANTINED);
    await allocations[0].release();
    host.assertDone();
  }
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const releaseFailed = await rootOver(host, order, { storage: { releaseFails: 1 } }).root.run(declare(APP), () => 'done');
  assert.equal(releaseFailed.error.code, CODES.RELEASE_FAILED);
  assert.equal(releaseFailed.releaseFailures[0].family, 'app');
  assert.deepEqual([releaseFailed.retained, releaseFailed.quarantined], [[], [{ family: 'app', retained: 'workspace storage', because: 'its release failed' }]]);
  assert.equal(order.filter((step) => step === 'release:1').length, 1, 'a failed release is not retried');
  const useFailed = await rootOver(host, order).root.run(declare(APP), () => { throw refusal('USE_FAILED', 'no'); });
  assert.equal(useFailed.error.code, 'USE_FAILED');
  assert.deepEqual(useFailed.leaks, []);
  host.assertDone();
});

test('the first fault wins over a release that failed and a dispose that leaked: both stay reported in their lists', async () => {
  for (const options of [{ storage: { releaseFails: 1 } }, { behaviour: { disposeRefuses: 'sdk1' } }]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const allocations = [];
    const { root } = rootOver(host, [], { ...options, storage: { ...options.storage, allocations } });
    const outcome = await root.run(declare(APP), async (sessions) => {
      await sessions.app.queryRecords(() => 'appmodules').catch(() => {});
      return 'went on, the refusal caught';
    });
    assert.equal(outcome.status, 'failed');
    assert.equal(outcome.error.code, 'SESSION_ARGUMENT_UNAPPROVED');
    assert.equal(outcome.releaseFailures.length + outcome.leaks.length > 0, true, 'the release or the dispose failure is still reported');
    if (options.behaviour) await allocations[0].release();
    host.assertDone();
  }
});

// A failure whose code cannot be read: what a host's error can be, and what reporting it must survive.
const unreadableFailure = () => new Proxy(new Error('dispose failed'), { get: (target, key) => { if (key === 'code') throw new Error('no code'); return Reflect.get(target, key); } });

test('teardown is total: a failure in one clean-up step is reported by name, and every other step, the unsubscribe included, runs once', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const allocations = [];
  let unsubscribes = 0;
  const cancel = {
    isCancelled: () => false,
    subscribe: () => () => { unsubscribes += 1; throw new Error('the signal is gone'); },
  };
  const behaviour = {
    wrap: (sdk, name) => {
      if (name !== 'sdk2') return sdk;
      const dispose = sdk.dispose;
      sdk.dispose = () => { dispose(); throw unreadableFailure(); };
      return sdk;
    },
  };
  const outcome = await rootOver(host, order, { behaviour, cancel, storage: { releaseFails: 1, allocations } }).root.run(declare(APP, META), () => 'done');
  assert.equal(outcome.status, 'failed');
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'init:sdk2', 'dispose:sdk2', 'dispose:sdk1', 'release:1'], 'each step once; meta never released');
  assert.equal(unsubscribes, 1);
  assert.deepEqual(outcome.quarantined.map((q) => [q.family, q.because]), [['meta', 'its SDK was not disposed'], ['app', 'its release failed']]);
  assert.deepEqual(outcome.leaks.map((leak) => [leak.family, leak.code]), [
    ['meta', CODES.DISPOSE_FAILED], ['meta', CODES.STORAGE_QUARANTINED], [null, CODES.CANCEL_UNSUBSCRIBE_FAILED],
  ]);
  assert.deepEqual(outcome.releaseFailures.map((failure) => [failure.family, failure.code]), [['app', CODES.RELEASE_FAILED]]);
  await allocations[1].release();
  host.assertDone();
});

test('teardown survives what cannot be read: an SDK whose dispose cannot be read, an open answer that cannot be read, a cancel that cannot be asked or unsubscribed', async () => {
  const unreadableDispose = createMemoryHost({ credentials: 'engine' });
  let order = [];
  const allocations = [];
  const behaviour = { wrap: (sdk) => Object.defineProperty(sdk, 'dispose', { get() { throw new Error('unreadable'); } }) };
  const noDispose = await rootOver(unreadableDispose, order, { behaviour, storage: { allocations } }).root.run(declare(APP), () => order.push('use'));
  assert.equal(noDispose.status, 'failed');
  assert.deepEqual(order, ['open:1'], 'never initialised, used or released under an SDK it cannot dispose');
  assert.deepEqual(noDispose.quarantined.map((q) => [q.family, q.because]), [['app', 'its SDK was not disposed']]);
  await allocations[0].release();
  unreadableDispose.assertDone();

  order = [];
  const unreadableOpen = createMemoryHost({ credentials: 'engine' });
  const storage = { unreadable: 1 };
  const badOpen = await rootOver(unreadableOpen, order, { storage }).root.run(declare(APP), () => order.push('use'));
  assert.equal(badOpen.status, 'failed');
  assert.deepEqual(badOpen.quarantined.map((q) => [q.family, q.because]), [['app', 'the host answered an open with no release']]);
  await storage.stray.release();
  unreadableOpen.assertDone();

  for (const [cancel, code] of [
    [{ isCancelled: () => { throw new Error('cannot ask'); }, subscribe: () => () => {} }, CODES.CANCEL_UNREADABLE],
    [{ isCancelled: () => false, subscribe: () => 'not an unsubscribe' }, CODES.CANCEL_UNSUBSCRIBE_FAILED],
  ]) {
    order = [];
    const host = createMemoryHost({ credentials: 'engine' });
    const outcome = await rootOver(host, order, { cancel }).root.run(declare(APP), () => order.push('use'));
    assert.deepEqual([outcome.status, outcome.error && outcome.error.code, order], ['failed', code, []], code);
    host.assertDone();
  }
});

test('a cancel subscription that throws fails the run before anything opens; an unsubscribe that throws is a reported leak', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const throwing = { isCancelled: () => false, subscribe: () => { throw new Error('the signal is gone'); } };
  const subscribeFailed = await rootOver(host, order, { cancel: throwing }).root.run(declare(APP), () => order.push('use'));
  assert.equal(subscribeFailed.status, 'failed');
  assert.deepEqual(order, []);
  const unsubscribing = { isCancelled: () => false, subscribe: () => () => { throw new Error('the signal is gone'); } };
  const unsubscribeFailed = await rootOver(host, order, { cancel: unsubscribing }).root.run(declare(APP), () => 'done');
  assert.equal(unsubscribeFailed.status, 'failed');
  assert.deepEqual(unsubscribeFailed.leaks, [{ family: null, step: 'cancel.unsubscribe', code: CODES.CANCEL_UNSUBSCRIBE_FAILED, because: 'it failed' }]);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1']);
  host.assertDone();
});

// Each way a host's clean-up call can fail: it throws, rejects, answers what cannot be read, or answers a thenable (whose `then`
// must never be called: the runner does not assimilate a host's answer) — or answers a native promise fulfilled with what cannot
// be read, each value read only once, by the promise's own resolution, before it settles: nothing after may read it.
const allThrow = () => { throw new Error('this cannot be read'); };
const revokedLater = () => { const { proxy, revoke } = Proxy.revocable({}, {}); const fulfilled = Promise.resolve(proxy); revoke(); return fulfilled; };
const FAILURE_MODES = (seen) => ({
  throws: () => { throw refusal('HOST_FAILED', 'the host failed'); },
  rejects: () => Promise.reject(refusal('HOST_FAILED', 'the host failed')),
  unreadable: () => new Proxy({}, { get: allThrow, getOwnPropertyDescriptor: allThrow, getPrototypeOf: allThrow, has: allThrow, ownKeys: allThrow }),
  'a list whose length cannot be read': () => new Proxy([], { get: allThrow }),
  thenable: () => ({ then() { seen.thens += 1; } }),
  'fulfils with an object whose then getter throws': () => {
    let reads = 0;
    return Promise.resolve({ get then() { reads += 1; if (reads === 1) return undefined; seen.reads += 1; throw new Error('no'); } });
  },
  'fulfils with a Proxy revoked after it settled': revokedLater,
  'fulfils with throwing accessors': () => Promise.resolve({ get length() { seen.reads += 1; throw new Error('no'); }, get problems() { seen.reads += 1; throw new Error('no'); } }),
});
const HOST_CODED = new Set(['throws', 'rejects']);

// The run transport, with one session's close made to fail as `mode` says AFTER the real close (so the real session is closed,
// and the host is left clean), and every close counted.
function closingTransport(transport, failAt, mode, closes) {
  let opened = 0;
  return {
    origin: transport.origin,
    claimGateIssuer: transport.claimGateIssuer,
    openSession(options) {
      const session = transport.openSession(options);
      opened += 1;
      const n = opened;
      closes[n] = 0;
      return {
        client: session.client,
        session: session.session,
        isClosed: session.isClosed,
        close() {
          closes[n] += 1;
          const real = session.close();
          return n === failAt ? mode() : real;
        },
      };
    },
  };
}

test('teardown is total over a transport close that answers what cannot be read: the other close, both disposals and releases, and the unsubscribe run once', async () => {
  const seen = { thens: 0, reads: 0 };
  for (const [name, mode] of Object.entries(FAILURE_MODES(seen))) {
    const host = createMemoryHost({ credentials: 'engine' });
    const order = [];
    const closes = {};
    let unsubscribes = 0;
    const cancel = { isCancelled: () => false, subscribe: () => () => { unsubscribes += 1; } };
    const transport = closingTransport(rootOver(host, order, { transportOnly: true }).transport, 1, mode, closes);
    const outcome = await rootOver(host, order, { transport, cancel }).root.run(declare(APP, META), () => 'done');
    assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'init:sdk2', 'dispose:sdk2', 'release:2', 'dispose:sdk1', 'release:1'], name);
    assert.deepEqual([closes[1], closes[2], unsubscribes], [1, 1, 1], name);
    assert.equal(outcome.status, 'failed', name);
    assert.deepEqual(outcome.leaks.map((leak) => [leak.family, leak.step, leak.code]), [
      ['app', 'transport.close', HOST_CODED.has(name) ? 'HOST_FAILED' : CODES.TRANSPORT_CLOSE_FAILED],
    ], name);
    host.assertDone();
  }
  assert.equal(seen.thens, 0, 'a thenable close result is never assimilated');
  assert.equal(seen.reads, 0, 'nothing is read off what a close answered');
});

test('teardown is total, table-driven: each failure mode in each clean-up step is one named entry; every other step runs exactly once', async () => {
  const seen = { thens: 0, reads: 0 };
  const modes = FAILURE_MODES(seen);
  const STEPS = [
    ['app', 'transport.close'], ['meta', 'transport.close'], ['app', 'sdk.dispose'], ['meta', 'sdk.dispose'],
    ['app', 'storage.release'], ['meta', 'storage.release'], [null, 'cancel.unsubscribe'],
  ];
  const SDK = { app: 'sdk1', meta: 'sdk2' };
  const AT = { app: 1, meta: 2 };
  for (const [modeName, mode] of Object.entries(modes)) {
    for (const [family, step] of STEPS) {
      const label = `${modeName} at ${family}:${step}`;
      const host = createMemoryHost({ credentials: 'engine' });
      const order = [];
      const closes = {};
      const allocations = [];
      let unsubscribes = 0;
      const cancel = {
        isCancelled: () => false,
        subscribe: () => () => { unsubscribes += 1; return step === 'cancel.unsubscribe' ? mode() : undefined; },
      };
      const transport = closingTransport(rootOver(host, order, { transportOnly: true }).transport, step === 'transport.close' ? AT[family] : 0, mode, closes);
      const behaviour = {
        wrap: (sdk, name) => {
          if (step !== 'sdk.dispose' || name !== SDK[family]) return sdk;
          const dispose = sdk.dispose;
          sdk.dispose = () => { dispose(); return mode(); };
          return sdk;
        },
      };
      const storage = { allocations, ...(step === 'storage.release' ? { releaseMode: { at: AT[family], mode } } : {}) };
      const outcome = await rootOver(host, order, { transport, cancel, behaviour, storage }).root.run(declare(APP, META), () => 'done');

      // Every step ran once — except the release of a family whose SDK did not dispose, which is withheld: that storage is
      // quarantined, never released under an SDK that may still hold it.
      const withheld = step === 'sdk.dispose' ? `release:${AT[family]}` : null;
      for (const logged of ['dispose:sdk1', 'dispose:sdk2', 'release:1', 'release:2']) {
        assert.equal(order.filter((entry) => entry === logged).length, logged === withheld ? 0 : 1, `${label}: ${logged}`);
      }
      assert.deepEqual([closes[1], closes[2], unsubscribes], [1, 1, 1], label);
      assert.equal(outcome.status, 'failed', label);
      const named = [...outcome.leaks, ...outcome.releaseFailures].filter((entry) => entry.step === step);
      assert.deepEqual(named.map((entry) => entry.family), [family], `${label}: one entry names the step`);
      if (withheld) assert.deepEqual(outcome.quarantined.map((q) => [q.family, q.because]), [[family, 'its SDK was not disposed']], label);
      if (step === 'storage.release') assert.deepEqual(outcome.quarantined.map((q) => [q.family, q.because]), [[family, 'its release failed']], label);
      if (withheld) await allocations[AT[family] - 1].release();
      host.assertDone();
    }
  }
  assert.equal(seen.thens, 0, 'a thenable answer is never assimilated');
  assert.equal(seen.reads, 0, 'nothing is read off what a step answered');
});

test('a step of a session\'s own teardown that fails reaches the leaks by the report it was opened with, named by family and step', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const order = [];
  const transportCancel = {
    isCancelled: () => host.ports.cancel.isCancelled(),
    subscribe: (fn) => {
      const unsubscribe = host.ports.cancel.subscribe(fn);
      return () => { unsubscribe(); throw refusal('HOST_UNSUBSCRIBE_FAILED', 'gone'); };
    },
  };
  const outcome = await rootOver(host, order, { transportCancel }).root.run(declare(APP, META), () => 'done');
  assert.equal(outcome.status, 'failed');
  assert.deepEqual(outcome.leaks.map((leak) => [leak.family, leak.step, leak.code]), [
    ['app', 'transport.run.unsubscribe', 'HOST_UNSUBSCRIBE_FAILED'], ['meta', 'transport.run.unsubscribe', 'HOST_UNSUBSCRIBE_FAILED'],
  ]);
  assert.deepEqual(order, ['open:1', 'init:sdk1', 'open:2', 'init:sdk2', 'dispose:sdk2', 'release:2', 'dispose:sdk1', 'release:1']);
  host.assertDone();
});

test('a drain clock that fails is reported by name, never swallowed: the work is judged undrained and retained, and its owner still releases it', async () => {
  for (const [name, sleep, step, code] of [
    ['throws', () => { throw refusal('CLOCK_FAILED', 'no clock'); }, 'drain.clock', 'CLOCK_FAILED'],
    ['rejects', () => Promise.reject(refusal('CLOCK_FAILED', 'no clock')), 'drain.clock', 'CLOCK_FAILED'],
    ['answers what cannot be waited on', () => ({ then() { assert.fail('never assimilated'); } }), 'drain.clock', CODES.DRAIN_CLOCK_FAILED],
    ['fulfils with a Proxy revoked after it settled', revokedLater, 'drain.clock', CODES.DRAIN_CLOCK_FAILED],
    ['fulfils with a throwing accessor', () => Promise.resolve({ get kind() { throw new Error('no'); } }), 'drain.clock', CODES.DRAIN_CLOCK_FAILED],
    ['fulfils with an outcome outside its contract', () => Promise.resolve({ kind: 'late' }), 'drain.clock', CODES.DRAIN_CLOCK_FAILED],
    ['has a timer listener that throws when the wait ends', null, 'drain.timer', CODES.DRAIN_CLOCK_FAILED],
  ]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const order = [];
    const holdWrite = deferred();
    const clock = {
      now: () => host.ports.clock.now(),
      sleep: sleep || ((ms, options) => {
        options.cancel.subscribe(() => { throw refusal('CLOCK_FAILED', 'the timer is gone'); });
        return host.ports.clock.sleep(ms, options);
      }),
    };
    const { root } = rootOver(host, order, { storage: { holdWrite }, drainMs: 300, clock });
    const running = root.run(declare(APP), (sessions) => {
      sessions.app.fetchArtifact('app', 'x').catch(() => {});
      return 'returned';
    });
    if (!sleep) {
      await until(() => sleeps(host).length === 1);
      await host.time.advance(300);
    }
    const outcome = await running;
    assert.equal(outcome.status, 'failed', name);
    assert.deepEqual(outcome.leaks.filter((leak) => leak.step === step).map((leak) => [leak.family, leak.code]), [[null, code]], name);
    assert.equal(outcome.retained.length, 1, name);
    holdWrite.resolve();
    assert.deepEqual(await outcome.retained[0].release(), { released: true }, name);
    assert.deepEqual(order, ['open:1', 'init:sdk1', 'dispose:sdk1', 'release:1'], name);
    host.assertDone();
  }
});
