'use strict'; // @test area=build layer=unit kind=behaviour
// The managed binding store (engine/ports/managed-bindings-store.js) is a writer port the build must be handed, but its members are
// checked only where the build will use them: an apply that opens its own store (an https target, an app and a solution to name it by,
// no binding groups handed). A host whose store is shaped otherwise — the two members the writer declared before the store had its
// thirteen, or one member short — builds a dry run, or an apply that keeps no store, as it built before, and never calls the store. An
// apply that opens it is refused, typed (PORT_MISSING) and before any request. A store that is not there at all is refused at once.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');

const { PHASES } = require('../../engine/support/stages.js');
const { entriesOver } = require('../../engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../engine/build/writer/entry.js');
const { MANAGED_BINDINGS_STORE_METHODS } = require('../../engine/ports/managed-bindings-store.js');
const sdkBuild = require('../lib/sdk-build.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { configuration, configurationView } = require('./helpers/plain-configuration-lease.js');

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
  const { createBindingGroupOpeners } = require('../../engine/build/writer/binding-groups.js');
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
