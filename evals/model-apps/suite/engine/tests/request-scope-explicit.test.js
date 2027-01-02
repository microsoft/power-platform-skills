'use strict'; // @test area=gates layer=unit kind=behaviour
// The explicit request scope (engine/context/*) against the characterization of the ambient scopes
// (scripts/tests/engine-core/request-scope-characterization.test.js): the same scenarios, the same expected trails, with authority
// carried by a scoped client instead of AsyncLocalStorage — once loaded normally and once inside a bare V8 context.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const S = require('../../scripts/tests/helpers/request-scope-scenarios.js');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../plugins/model-apps/scripts/host/dataverse-origin.js');

const ENTRIES = {
  scope: 'context/request-scope.js',
  configuration: 'context/configuration-scope.js',
  workflow: 'context/workflow-effect-gate.js',
  canonical: 'contract/canonical.js',
  transport: 'transport/http-client.js',
};

// What a host gives the gate: here Node's, in a hosted runtime its own hashing and URL parsing.
const nodeHost = {
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)),
  pathnameOf: (url) => { try { return new URL(url, 'https://contoso.crm.dynamics.com').pathname; } catch { return null; } },
};

// The scenarios' client, made by the engine's own HTTP client policy loaded beside the scope module: the scope key is private to
// that module, so the client that reads a request's scope must be the one loaded with it.
const clientOf = (engine) => (orgUrl, deps) => engine.transport.createHttpClient(orgUrl, {
  ...deps,
  url: { parse: nodeUrlFacts },
  parseDate: Date.parse,
  dataverseOrigin,
});

function modes(engine) {
  const kit = engine.workflow.createWorkflowEffectKit(nodeHost);
  const sha256Of = (body) => nodeHost.sha256Hex(engine.canonical.canonicalJson(body));
  const createClient = clientOf(engine);
  return {
    sha256Of,
    configuration: {
      createClient,
      sendOnce: engine.configuration.configurationSendOnce,
      // The operation gets an SDK view over its own scoped client: that object is its authority.
      inScope: (client, fn) => fn(S.fakeSdk(engine.scope.scopedClient(client, engine.configuration.CONFIGURATION_WRITE))),
      sharedSdk: (client) => S.fakeSdk(client),
    },
    workflow: {
      createClient,
      gate: (store) => kit.createWorkflowEffectGate({ store }),
      inEffect: (client, effect, fn) => fn(S.fakeSdk(engine.scope.scopedClient(client, { workflowEffect: engine.workflow.openWorkflowEffect(effect) }))),
      sharedSdk: (client) => S.fakeSdk(client),
    },
  };
}

const loaded = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

for (const [where, engine] of [['node', loaded], ['bare vm', bare.exports]]) {
  const m = modes(engine);
  for (const [name, run] of Object.entries(S.CONFIGURATION_SCENARIOS)) {
    test(`explicit configuration scope (${where}): ${name} gives the ambient trail`, async () => {
      assert.deepEqual(await run(m.configuration), S.CONFIGURATION_EXPECTED[name]);
    });
  }
  for (const [name, run] of Object.entries(S.WORKFLOW_SCENARIOS)) {
    test(`explicit workflow effect context (${where}): ${name} gives the ambient trail`, async () => {
      assert.deepEqual(await run(m.workflow, m.sha256Of), S.WORKFLOW_EXPECTED[name]);
    });
  }
}

test('the bare vm has no Node: no require, process, Buffer, URL, timers or async_hooks', () => {
  assert.equal(vm.runInContext('[typeof require, typeof process, typeof Buffer, typeof URL, typeof setTimeout, typeof AsyncLocalStorage].join()', bare.context),
    'undefined,undefined,undefined,undefined,undefined,undefined');
});

test('the scope is private: nothing but the scope module holds it, and a key a caller can name is no authority', async () => {
  for (const engine of [loaded, bare.exports]) {
    // facetOf / requireFacet read through scopeOf, so they hold nothing of their own either. Lifetime stamps a facet value (a
    // private field, read only by that class) and refuseEnded reads it: neither holds or exposes a scope.
    assert.deepEqual(Object.keys(engine.scope).sort(), ['Lifetime', 'facetOf', 'refuseEnded', 'requireFacet', 'scopeOf', 'scopedClient', 'transferRequestScope', 'withRequestScope']);
    const forged = { [Symbol.for('model-apps.request-scope')]: { configurationWrite: true } };
    assert.equal(engine.scope.scopeOf(forged), null);
    assert.deepEqual(engine.scope.scopeOf(engine.scope.withRequestScope({}, { tag: 1 })), { tag: 1 });
  }
  // Through the client: a write whose options carry the registered key is not in scope, so it is sent again after a 503, and the key
  // does not ride along to the socket. The same write through a scoped client is sent once and its scope reaches the socket.
  const sentScopes = [];
  const request = async (opts) => { sentScopes.push([loaded.scope.scopeOf(opts), Reflect.ownKeys(opts).filter((k) => typeof k === 'symbol').length]); return { statusCode: sentScopes.length === 1 ? 503 : 204, headers: {}, body: '' }; };
  const client = clientOf(loaded)('https://contoso.crm.dynamics.com', { getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request, sleep: async () => {}, random: () => 0, now: () => 0, sendOnce: loaded.configuration.configurationSendOnce });
  await S.settle(client.post(`${S.API}/customapis`, { x: 1 }, { [Symbol.for('model-apps.request-scope')]: loaded.configuration.CONFIGURATION_WRITE }));
  assert.deepEqual(sentScopes, [[null, 0], [null, 0]]);
  sentScopes.length = 0;
  await S.settle(loaded.scope.scopedClient(client, loaded.configuration.CONFIGURATION_WRITE).post(`${S.API}/customapis`, { x: 1 }));
  assert.deepEqual(sentScopes, [[loaded.configuration.CONFIGURATION_WRITE, 0]]);
});

test('the scope is not reflectable: neither a scoped client nor a request it sends shows it to reflection or copying', async () => {
  // The bare vm's objects have its own prototypes, so they are compared by their JSON.
  const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  for (const engine of [loaded, bare.exports]) {
    const seen = [];
    const raw = { get: async (url, o) => { seen.push(o); }, post: async (url, b, o) => { seen.push(o); } };
    const scoped = engine.scope.scopedClient(raw, { configurationWrite: true });
    await scoped.post('u', {}, { headers: { a: '1' } });
    const sent = seen[0];
    // The wrapper holds neither its parent nor the scope where reflection reaches, and the options hold no key at all.
    assert.equal(Reflect.ownKeys(scoped).some((k) => typeof k === 'symbol'), false);
    assert.equal(Reflect.ownKeys(sent).some((k) => typeof k === 'symbol'), false);
    assert.equal(Object.getOwnPropertyNames(sent).join(), 'headers');
    // A copy is a new request: it carries no scope unless a trusted rewrite hands it on (transferRequestScope).
    same(engine.scope.scopeOf(sent), { configurationWrite: true });
    assert.equal(engine.scope.scopeOf({ ...sent }), null);
    assert.equal(engine.scope.scopeOf(Object.create(sent)), null);
    const rewritten = engine.scope.transferRequestScope(sent, { ...sent, body: 'x' });
    same(engine.scope.scopeOf(rewritten), { configurationWrite: true });
    assert.equal(engine.scope.transferRequestScope({}, sent), sent);
    // A scoped client re-scoped nests on the same parent, which stays out of reach.
    const nested = scoped.withScope({ tag: 'x' });
    await nested.get('u');
    same(engine.scope.scopeOf(seen[1]), { configurationWrite: true, tag: 'x' });
  }
});

test('the scope reaches every attempt of a request: the 401 re-send, the retries, a $batch', async () => {
  const seen = [];
  const answers = [401, 503, 204, 401, 200];
  const request = async (opts) => {
    seen.push([opts.method, loaded.scope.scopeOf(opts), Reflect.ownKeys(opts).filter((k) => typeof k === 'symbol').length]);
    const statusCode = answers.shift();
    return { statusCode, headers: {}, body: statusCode === 200 ? '--b--' : '' };
  };
  const client = clientOf(loaded)('https://contoso.crm.dynamics.com', { getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const scope = { tag: 'op' };
  const scoped = loaded.scope.scopedClient(client, scope);
  await scoped.patch(S.API + '/accounts(1)', { x: 1 });
  await scoped.postRaw(S.API + '/$batch', '--b--', { headers: { 'Content-Type': 'multipart/mixed; boundary=b' } });
  assert.deepEqual(seen, [['PATCH', scope, 0], ['PATCH', scope, 0], ['PATCH', scope, 0], ['POST', scope, 0], ['POST', scope, 0]]);
});

test('scopedClient: nested scopes merge facet by facet, inner wins, and absent methods stay absent', async () => {
  const seen = [];
  const raw = { get: (url, o) => seen.push(['get', loaded.scope.scopeOf(o)]), post: (url, b, o) => seen.push(['post', loaded.scope.scopeOf(o), o.headers]) };
  const outer = loaded.scope.scopedClient(raw, { configurationWrite: true, tag: 'outer' });
  const inner = outer.withScope({ tag: 'inner' });
  await inner.post('u', {}, { headers: { 'If-Match': '*' } });
  await outer.get('u');
  assert.equal(inner.patchRaw, undefined);
  assert.deepEqual(seen, [
    ['post', { configurationWrite: true, tag: 'inner' }, { 'If-Match': '*' }],
    ['get', { configurationWrite: true, tag: 'outer' }],
  ]);
});

test('explicit: authority does NOT reach a request the SDK sends through a client it already holds', async () => {
  // The key boundary. A shared SDK instance made over the plain client and asked to write by a scoped caller still
  // sends through the plain client, so the write leaves without its scope and is retried. Under ALS the same call is
  // in scope. The explicit form is safe only where the SDK sends through the scoped client: an SDK view per scope, or
  // an SDK call that takes its client per call.
  const h = S.harness({ sendOnce: loaded.configuration.configurationSendOnce });
  const sharedSdk = S.fakeSdk(h.client);
  const scoped = loaded.scope.scopedClient(h.client, loaded.configuration.CONFIGURATION_WRITE);
  assert.ok(scoped);
  assert.equal(await S.settle(sharedSdk.create('customapis')), 'ok');
  assert.deepEqual(h.trail, ['POST customapis #1', 'POST customapis #2']);
});

test('explicit: a per-scope SDK view keeps its own deferred queue, so no caller lends its scope to another', async () => {
  // The ambient characterization shows a shared queue flushed from a scoped call carrying the scope to a write queued
  // outside it. With a queue per SDK view, each write leaves under the scope of the view it was queued on.
  const h = S.harness({ sendOnce: loaded.configuration.configurationSendOnce });
  const view = (client) => {
    const queue = [];
    let armed = null;
    return (p) => new Promise((resolve) => {
      queue.push({ p, resolve });
      if (!armed) armed = setTimeout(async () => { const items = queue.splice(0); armed = null; for (const it of items) it.resolve(await S.settle(client.post(`${S.API}/${it.p}`, { x: 1 }))); }, 5);
    });
  };
  const a = view(loaded.scope.scopedClient(h.client, loaded.configuration.CONFIGURATION_WRITE))('customapis');
  const b = view(h.client)('accounts');
  assert.deepEqual(await Promise.all([a, b]), ['status 503', 'ok']);
  assert.deepEqual(h.trail, ['POST customapis #1', 'POST accounts #1', 'POST accounts #2']);
});
