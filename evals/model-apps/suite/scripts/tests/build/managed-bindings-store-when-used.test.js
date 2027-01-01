'use strict'; // @test area=build layer=unit kind=behaviour
// The managed binding store (engine/ports/managed-bindings-store.js) is a writer port the build must be handed, but its members are
// checked only where the build will use them: an apply that opens its own store (an https target, an app and a solution to name it by,
// no binding groups handed). A host whose store is shaped otherwise — the two members the writer declared before the store had its
// thirteen, or one member short — builds a dry run, or an apply that keeps no store, as it built before, and never calls the store. An
// apply that opens it is refused, typed (PORT_MISSING) and before any request. A store that is not there at all is refused at once.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');

const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const { MANAGED_BINDINGS_STORE_METHODS } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { configuration, configurationView } = require('../helpers/plain-configuration-lease.js');

const spec = Object.freeze({
  schemaVersion: 2,
  minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Store Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});

// A store that counts every member called on it.
function countingStore(names, calls) {
  return Object.fromEntries(names.map((name) => [name, (...args) => { calls.push(name); return undefined; }]));
}

function entries(store) {
  const portsOf = () => {
    const ports = sdkBuild.nodeWriterPorts();
    return Object.freeze({ ...ports, stores: Object.freeze({ ...ports.stores, managedBindings: store }) });
  };
  const pair = entriesOver(body, { portsOf, defaults: sdkBuild.nodeWriterDefaults });
  const engine = pair.createEngineEntry();
  const ref = { state: () => 'ready', sdk: {}, provisionSdk: {}, creates: Object.freeze({ run: async () => ({ outcome: 'created' }) }), bound: { configurationView } };
  return {
    ambient: (opts) => pair.runSdkBuild(spec, opts),
    sealed: ({ sdk: _, ...opts }) => engine.run(spec, opts, engine.seal(Object.freeze({ configuration }), ref)),
  };
}

const shapes = {
  'the two members the writer declared before': ['open', 'discover'],
  'one member short (no inspect)': MANAGED_BINDINGS_STORE_METHODS.filter((m) => m !== 'inspect'),
};

test('a dry run handed a store shaped otherwise builds its plan and calls no store member', async () => {
  for (const [label, names] of Object.entries(shapes)) {
    const calls = [];
    const run = entries(countingStore(names, calls));
    for (const route of ['ambient', 'sealed']) {
      const plan = await run[route]({ sdk: {}, livePlan: false });
      assert.ok(plan && typeof plan === 'object', `${label}, ${route}: the plan`);
    }
    assert.deepEqual(calls, [], `${label}: no store member called`);
  }
});

test('an apply that keeps no store (a target that is not https) runs to its first request; one that opens the store is refused before any', async () => {
  for (const [label, names] of Object.entries(shapes)) {
    const calls = [];
    const requests = [];
    const sdk = new Proxy({}, { get(_, name) { requests.push(String(name)); return undefined; } });
    const { ambient } = entries(countingStore(names, calls));
    const base = { apply: true, sdk, phases: PHASES.filter((p) => p !== 'pages'), preResolvedLanguageCode: 1033 };
    await assert.rejects(ambient({ ...base, workspaceDir: makeTempDir('store-when-used'), env: 'http://contoso.example' }),
      (error) => error.code === 'sdk-error' && error.phase === 'solution', `${label}: no store kept, the solution step's first request`);
    assert.ok(requests.length > 0, `${label}: requests were sent`);
    requests.length = 0;
    await assert.rejects(ambient({ ...base, workspaceDir: makeTempDir('store-when-used'), env: 'https://contoso.crm.dynamics.com' }), (error) => {
      assert.equal(error.code, 'PORT_MISSING', `${label}: ${error.message}`);
      assert.deepEqual(error.ports, MANAGED_BINDINGS_STORE_METHODS.filter((m) => !names.includes(m)).map((m) => `stores.managedBindings.${m}`));
      return true;
    });
    assert.deepEqual(requests, [], `${label}: refused before any request`);
    assert.deepEqual(calls, [], `${label}: no store member called`);
  }
});

test('a store that is not there is refused at once, every member named, even for a dry run', async () => {
  for (const store of [undefined, null]) {
    const run = entries(store);
    for (const route of ['ambient', 'sealed']) {
      await assert.rejects(run[route]({ sdk: {}, livePlan: false }), (error) => {
        assert.equal(error.code, 'PORT_MISSING');
        assert.deepEqual(error.ports, MANAGED_BINDINGS_STORE_METHODS.map((m) => `stores.managedBindings.${m}`));
        return true;
      });
    }
  }
});

// The openers (engine/build/writer/binding-groups.js) read the store's members at the first opener that opens it, outside their own
// failure handling: a store one member short is refused as a missing port, never read as an unreadable store (a halt) or as protected
// configuration in play (fail closed). Asking whether a store would be opened reads none (the port's own holder mark, a Symbol, aside).
test('the openers take the store\'s members when one opens it, and refuse a short store as a missing port', () => {
  const { createBindingGroupOpeners } = require('../../../../../../plugins/model-apps/engine/build/writer/binding-groups.js');
  const reads = [];
  const store = new Proxy(countingStore(shapes['one member short (no inspect)'], []), { get(target, key) { if (typeof key === 'string') reads.push(key); return target[key]; } });
  const openers = createBindingGroupOpeners({ stores: { managedBindings: store }, url: sdkBuild.nodeWriterPorts().url });
  const env = 'https://contoso.crm.dynamics.com';
  assert.equal(openers.opensStore(spec, { apply: true, env }), true);
  assert.deepEqual(reads, [], 'nothing read to answer opensStore');
  const refused = (error) => error.code === 'PORT_MISSING' && error.ports.length === 1 && error.ports[0] === 'stores.managedBindings.inspect';
  assert.throws(() => openers.openBuildBindingGroups(spec, { apply: true, env, workspaceDir: makeTempDir('store-when-used') }), refused);
  assert.throws(() => openers.protectedConfigurationInPlay(spec, { apply: true, env, workspaceDir: makeTempDir('store-when-used') }), refused);
  assert.equal(reads.length, MANAGED_BINDINGS_STORE_METHODS.length, 'each member read once');
});

// What reading a member costs is not only what it answers: a getter can do work of its own, throw, or answer differently later. The
// Node store's members behind getters that record each read (`reads`, with the build's phase) and do what a case asks of `inspect`.
function getterStore(reads, inspect) {
  const { managedBindingsPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/managedBindings.js');
  const real = managedBindingsPort();
  const store = {};
  for (const name of MANAGED_BINDINGS_STORE_METHODS) {
    Object.defineProperty(store, name, { enumerable: true, get() { reads.push(name); return name === 'inspect' ? inspect(real) : real[name]; } });
  }
  return store;
}

test('a dry run reads none of the store\'s members: an inspect getter that writes a marker writes none, one that throws is not run', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const marker = path.join(makeTempDir('store-when-used'), 'inspect-was-read');
  const getters = {
    'writes a marker': () => { fs.writeFileSync(marker, 'read'); return () => null; },
    throws: () => { throw new Error('the inspect getter was run'); },
  };
  for (const [label, inspect] of Object.entries(getters)) {
    const reads = [];
    const run = entries(getterStore(reads, inspect));
    for (const route of ['ambient', 'sealed']) {
      const plan = await run[route]({ sdk: {}, livePlan: false });
      assert.ok(plan && typeof plan === 'object', `${label}, ${route}: the plan`);
    }
    assert.deepEqual(reads, [], `${label}: no member read`);
  }
  assert.equal(fs.existsSync(marker), false, 'no marker');
});

// One sealed pair, as a host keeps it for a dry run and then the apply: the dry run keeps nothing of the store for the apply, so an
// inspect getter that answers null during the dry run and its function once the apply starts is taken by the apply, and the apply sends
// what it sends over a store whose getters never changed. Over a Dataverse the whole build runs against (fake-app-build-org.js) and the
// real maker SDK; the app shell only, unpublished.
test('a dry run then an apply on the same sealed pair: the apply takes the store as if no dry run had come first, and sends the same', async () => {
  const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
  const { leaseCreates } = require('../helpers/plain-configuration-lease.js');
  const shell = { ...spec, appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [{ entity: 'contoso_order' }] }] }] } };
  async function sealedPair(reads, inspect) {
    const portsOf = () => {
      const ports = sdkBuild.nodeWriterPorts();
      return Object.freeze({ ...ports, stores: Object.freeze({ ...ports.stores, managedBindings: getterStore(reads, inspect) }) });
    };
    const engine = entriesOver(body, { portsOf, defaults: sdkBuild.nodeWriterDefaults }).createEngineEntry();
    const org = createFakeBuildOrg({ entities: { contoso_order: { attributes: { contoso_name: 'String' } } } });
    const dir = makeTempDir('store-when-used');
    const sdk = makerSdk.createMakerSdk({ workspaceStorage: makerSdk.createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient, languageCode: 1033 });
    const sealed = engine.seal(Object.freeze({ configuration }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: { configurationView } });
    const opts = { env: org.origin, workspaceDir: dir, appDir: dir, preResolvedLanguageCode: 1033, warn: () => {} };
    return {
      org,
      dry: () => engine.run(shell, opts, sealed),
      apply: () => engine.run(shell, { ...opts, apply: true, publish: false, phases: ['app-shell'] }, sealed),
    };
  }

  let applying = false;
  const reads = [];
  const both = await sealedPair(reads, (real) => (applying ? real.inspect : null));
  await both.dry();
  const drySends = both.org.calls.length;
  assert.ok(drySends > 0, 'the dry run read the environment');
  assert.deepEqual(reads, [], 'the dry run read no member');
  applying = true;
  await both.apply();
  const applySends = both.org.calls.length - drySends;
  assert.deepEqual([...reads].sort(), [...MANAGED_BINDINGS_STORE_METHODS].sort(), 'the apply took every member, once');

  // The control: the same dry run and apply over a store whose getters always answer their functions.
  const steady = await sealedPair([], (real) => real.inspect);
  await steady.dry();
  assert.equal(steady.org.calls.length, drySends, 'the dry run sends the same');
  await steady.apply();
  assert.equal(applySends, steady.org.calls.length - drySends, 'the apply sends what it sends over a store that never changed');
});