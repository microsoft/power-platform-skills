'use strict'; // @test area=build layer=unit kind=behaviour
// The writer's ports as each host composes them (engine/ports/writer.js): the Node composition (scripts/host/sdk-build.js nodeWriterPorts)
// and the in-memory one (helpers/memory-writer-ports.js) have the contract's shape, the `leases` port of each conforms
// (engine/tests/port-conformance/leases.js; the memory one is also run in engine/tests/port-conformance.test.js), and the Node one hands
// the writer the library bindings' OWN functions and stores: a build lease is recognised by identity, so a second instance of a lease or
// a store would read the build's own lease as not held.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { WRITER_PORTS, takeWriterPorts, takeWriterInvocation } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { takeStoreMembers } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');
const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');
const { registerLeasesConformance } = require('../../../engine/tests/port-conformance/leases.js');
const { registerClockConformance } = require('../../../engine/tests/port-conformance/clock.js');
const { registerLagConformance } = require('../../../engine/tests/port-conformance/lag.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const lease = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');

registerLeasesConformance('node writer ports', async () => ({
  port: nodeWriterPorts().leases,
  workspace: () => makeTempDir('writer-leases'),
  appDir: () => makeTempDir('writer-app'),
}));

// The clock either composition hands the writer is held to the clock port's conformance, and refuses a sleep the Node clock refuses.
registerClockConformance('memory writer ports', async () => {
  const { ports, time } = createMemoryWriterPorts();
  return { port: ports.clock, elapse: time.advance, pendingTimers: time.pendingTimers };
});
registerClockConformance('node writer ports', async () => ({ port: nodeWriterPorts().clock, elapse: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }));

// The `lag` port either composition hands the writer is held to the lag port's conformance.
registerLagConformance('memory writer ports', async () => {
  const { ports, time } = createMemoryWriterPorts();
  return { port: ports.lag, elapse: time.advance };
});
registerLagConformance('node writer ports', async () => ({ port: nodeWriterPorts().lag, elapse: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }));

// The Node lag is what the library binding of entity-provision hands provisionDataModel: Date.now, a plain setTimeout and Math.random,
// each looked up when CALLED — the replay and frozen-clock helpers patch these three globals after the ports are made, and a lag that had
// captured the originals would read the real clock under a frozen one.
test('the node lag looks Date.now, setTimeout and Math.random up when called, not when made', async () => {
  const lag = nodeWriterPorts().lag;
  const saved = { now: Date.now, setTimeout: global.setTimeout, random: Math.random };
  const timers = [];
  try {
    Date.now = () => 1234;
    Math.random = () => 0.25;
    global.setTimeout = (fn, ms) => { timers.push(ms); return saved.setTimeout(fn, 0); };
    assert.equal(lag.now(), 1234);
    assert.equal(lag.random(), 0.25);
    assert.equal(await lag.sleep(5000), undefined);
    assert.deepEqual(timers, [5000]);
  } finally {
    Date.now = saved.now;
    Math.random = saved.random;
    global.setTimeout = saved.setTimeout;
  }
});

test('the memory lag reads the memory clock, and its jitter is its own seeded stream: it moves no entropy and reads no Math.random', async () => {
  const { ports, time } = createMemoryWriterPorts();
  assert.equal(ports.lag.now(), ports.clock.now());
  await time.advance(2500);
  assert.equal(ports.lag.now(), ports.clock.now());

  const draws = (made) => Array.from({ length: 8 }, () => made.ports.lag.random());
  const saved = Math.random;
  let mathRandomCalls = 0;
  Math.random = () => { mathRandomCalls += 1; return saved(); };
  try {
    assert.deepEqual(draws(createMemoryWriterPorts()), draws(createMemoryWriterPorts()), 'one seed, one stream');
    assert.notDeepEqual(draws(createMemoryWriterPorts({ seed: 1 })), draws(createMemoryWriterPorts({ seed: 2 })), 'another seed, another stream');
  } finally {
    Math.random = saved;
  }
  assert.equal(mathRandomCalls, 0);

  const plain = createMemoryWriterPorts().ports;
  const jittered = createMemoryWriterPorts().ports;
  for (let i = 0; i < 16; i += 1) jittered.lag.random();
  assert.deepEqual([jittered.entropy.uuid(), Array.from(jittered.entropy.bytes(16))], [plain.entropy.uuid(), Array.from(plain.entropy.bytes(16))], 'a jitter draw shifts no entropy answer');
  await assert.rejects(ports.lag.sleep(-1), TypeError);
  await assert.rejects(ports.lag.sleep('5'), TypeError);
});

test('both compositions\' clocks refuse a sleep the Node clock refuses: a bad time, or no cancel port', async () => {
  const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
  const { signal } = createCancelController();
  for (const [name, { clock }] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    for (const [ms, options] of [[-1, { cancel: signal }], [Infinity, { cancel: signal }], ['5', { cancel: signal }], [5, undefined], [5, {}], [5, { cancel: {} }]]) {
      await assert.rejects(clock.sleep(ms, options), TypeError, `${name}: sleep(${String(ms)}, ${JSON.stringify(options)})`);
    }
  }
});

// The url parse either composition hands the writer resolves a relative text against a base, as the url port says: the url-facts
// corpus, which holds relative inputs with their base, answered case for case.
test('both compositions\' url parse answers every case of the url-facts corpus, with its base', () => {
  const CORPUS = require('../../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
  assert.ok(CORPUS.cases.some((c) => c.base !== undefined), 'the corpus holds cases with a base');
  for (const [name, { url }] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    for (const c of CORPUS.cases) assert.deepEqual(url.parse(c.input, c.base), c.facts, `${name}: ${JSON.stringify([c.input, c.base])}`);
  }
});

test('both compositions have the WriterPorts shape, and are frozen', () => {
  for (const [name, ports] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    assert.doesNotThrow(() => takeWriterPorts(name, ports), name);
    assert.ok(Object.isFrozen(ports) && Object.isFrozen(ports.stores) && Object.isFrozen(ports.leases) && Object.isFrozen(ports.files), name);
  }
});

// files.readText (the text a spec's contentPath names): in the contract, taken from both compositions, and on Node the Node files port's
// own — fs.readFileSync(file, 'utf8'), fs looked up when called, so what it answers and how it fails are Node's
// (engine/tests/port-conformance/writer-files.js holds both hosts to that).
test('files.readText is in the contract, both compositions hand it, and the Node one is fs.readFileSync(file, \'utf8\') read at each call', (t) => {
  assert.deepEqual(WRITER_PORTS.files, ['join', 'resolve', 'readBytes', 'appSource', 'readText']);
  for (const [name, ports] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    assert.equal(typeof takeWriterPorts(name, ports).files.readText, 'function', name);
  }
  const seen = [];
  t.mock.method(require('node:fs'), 'readFileSync', (...args) => { seen.push(args); return 'text'; });
  assert.equal(nodeWriterPorts().files.readText('/app/source.js'), 'text');
  assert.deepEqual(seen, [['/app/source.js', 'utf8']]);
});

// What the writer keeps is what it read once (engine/support/required-ports.js takePorts): a host's port set backed by getters, or one
// that changes after it is read, would otherwise pass the check and then fail after the build sent something, or in a cleanup.
// The managed binding store is kept as it was handed, its members unread, until the build uses it (engine/ports/managed-bindings-store.js):
// they are taken then, once, from what the writer kept (takeStoreMembers), and each is still read once in all.
function assertTakenOnce(takeWriter, takeInvocation, given, takeStore) {
  const { ports, reads } = flippingPorts(given);
  const taken = takeWriter('once', ports);
  assert.equal(reads.has('stores.managedBindings.inspect'), false, 'the store\'s members are not read by the take');
  const store = takeStore('once', taken.stores.managedBindings);
  assert.deepEqual(readAgain(reads), [], 'every member, store and method is read once');
  for (const [name, methods] of Object.entries(WRITER_PORTS)) {
    const [head, tail] = name.split('.');
    const port = name === 'stores.managedBindings' ? store : tail === undefined ? taken[head] : taken[head][tail];
    assert.ok(Object.isFrozen(port), name);
    for (const method of methods) assert.equal(typeof port[method], 'function', `${name}.${method}`);
  }
  assert.ok(Object.isFrozen(taken) && Object.isFrozen(taken.stores));
  // Read again, the set the host handed in answers nothing; what was taken still answers.
  assert.equal(ports.leases, undefined);
  assert.equal(taken.leases.workspaceOf({ workspaceDir: '/ws' }), '/ws');
  const hookups = new WeakMap();
  const acks = new WeakSet();
  const latches = flippingPorts({ protectedHookups: { get: (k) => hookups.get(k), set: (k, v) => hookups.set(k, v) }, spentAcks: { has: (k) => acks.has(k), add: (k) => acks.add(k) } });
  const invocation = takeInvocation('once', latches.ports);
  const ack = {};
  invocation.spentAcks.add(ack);
  assert.equal(invocation.spentAcks.has(ack), true);
  assert.deepEqual(readAgain(latches.reads), []);
}

test('the writer\'s ports and latches are taken once, and taking the default-view holds store loads nothing', () => {
  const holdsLoaded = () => Object.keys(require.cache).some((file) => /[\\/]lib[\\/]default-view-holds\.js$/.test(file));
  assert.equal(holdsLoaded(), false);
  assertTakenOnce(takeWriterPorts, takeWriterInvocation, nodeWriterPorts(), takeStoreMembers);
  assertTakenOnce(takeWriterPorts, takeWriterInvocation, createMemoryWriterPorts().ports, takeStoreMembers);
  assert.equal(holdsLoaded(), false, 'the gated module is loaded only when a hold is asked for');
});

test('in a bare V8 context too, the writer\'s ports and latches are taken once', () => {
  const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
  const { exports } = loadBare({ writer: 'ports/writer.js', store: 'ports/managed-bindings-store.js' });
  assertTakenOnce(exports.writer.takeWriterPorts, exports.writer.takeWriterInvocation, createMemoryWriterPorts().ports, exports.store.takeStoreMembers);
});

// The binding-group openers (scripts/host/build-writer/binding-groups.js) ask the lease port for the workspace when the caller names
// none. A workspace the port cannot resolve (an app folder that is not a path) is read as before: the opener stops on an unreadable
// store, and the protected-configuration question answers yes (fail closed). Only a caller that names no workspace and hands no lease
// port is refused, as a missing port, before anything is read.
test('the binding-group openers keep their refusals: a workspace the lease port cannot resolve is an unreadable store', () => {
  const { openBuildBindingGroups, protectedConfigurationInPlay } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const spec = { app: { name: 'Probe' }, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' } };
  const leaseOnly = Object.freeze({ leases: Object.freeze({ workspaceOf: lease.applyWorkspaceOf }) });
  const given = { apply: true, env: 'https://contoso.crm.dynamics.com', appDir: 42, ports: leaseOnly };
  assert.throws(() => openBuildBindingGroups(spec, given), (e) => e.code === 'managed-binding-store-unreadable');
  assert.equal(protectedConfigurationInPlay(spec, given), true);
  const { ports: _, ...portless } = given;
  assert.throws(() => openBuildBindingGroups(spec, portless), (e) => e.code === 'PORT_MISSING');
  assert.throws(() => protectedConfigurationInPlay(spec, portless), (e) => e.code === 'PORT_MISSING');
});

test('the Node leases and stores are the library bindings\' own, one instance per process whatever composition hands them out', () => {
  const a = nodeWriterPorts();
  const b = nodeWriterPorts();
  assert.equal(a.leases.withBuild, lease.withAppBuildLease);
  assert.equal(a.leases.acquirePages, lease.acquireAppPagesLease);
  assert.equal(a.leases.isBuildActive, lease.isBuildLeaseActive);
  assert.equal(a.leases.workspaceOf, lease.applyWorkspaceOf);
  assert.equal(a.stores.pageOwnership, require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js'));
  assert.equal(a.stores.pagePublish, require('../../../../../../plugins/model-apps/scripts/host/page-publish-records.js'));
  assert.equal(a.stores.webResources, require('../../../../../../plugins/model-apps/scripts/host/web-resource-records.js'));
  assert.equal(a.stores.dashboardCreations, require('../../../../../../plugins/model-apps/scripts/host/dashboard-creation-records.js'));
  for (const key of ['pageOwnership', 'pagePublish', 'webResources', 'dashboardCreations']) assert.equal(a.stores[key], b.stores[key], key);
  for (const key of ['withBuild', 'acquirePages', 'isBuildActive', 'workspaceOf']) assert.equal(a.leases[key], b.leases[key], key);
});

test('a capability one composition\'s lease made is held for another composition\'s isBuildActive', async () => {
  const ws = makeTempDir('writer-identity');
  const [a, b] = [nodeWriterPorts(), nodeWriterPorts()];
  await a.leases.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, async (capability) => {
    assert.equal(b.leases.isBuildActive(capability, ws, 'contoso_app'), true);
    assert.equal(lease.isBuildLeaseActive(capability, ws, 'contoso_app'), true);
  });
});

test('the default-view holds store forwards to the library binding at each call, so naming it loads nothing', () => {
  const holds = require('../../../../../../plugins/model-apps/scripts/host/default-view-holds.js');
  const seen = [];
  const own = { defaultViewHolds: holds.defaultViewHolds, holdPersistedDefaultViews: holds.holdPersistedDefaultViews };
  try {
    holds.defaultViewHolds = (...args) => { seen.push(['defaultViewHolds', ...args]); return 'holds'; };
    holds.holdPersistedDefaultViews = (...args) => { seen.push(['holdPersistedDefaultViews', ...args]); return 'held'; };
    const { stores } = nodeWriterPorts();
    assert.equal(stores.defaultViewHolds.defaultViewHolds('x'), 'holds');
    assert.equal(stores.defaultViewHolds.holdPersistedDefaultViews('b', 'o'), 'held');
    assert.deepEqual(seen, [['defaultViewHolds', 'x'], ['holdPersistedDefaultViews', 'b', 'o']]);
  } finally {
    Object.assign(holds, own);
  }
});

test('the memory composition\'s stores keep their records in its own files, and its leases are its own', async () => {
  const one = createMemoryWriterPorts();
  const two = createMemoryWriterPorts();
  await one.ports.leases.withBuild({ workspaceDir: '/memory/ws', appUniqueName: 'contoso_app' }, async (capability) => {
    assert.equal(one.ports.leases.isBuildActive(capability, '/memory/ws', 'contoso_app'), true);
    assert.equal(two.ports.leases.isBuildActive(capability, '/memory/ws', 'contoso_app'), false, 'another host does not know it');
  });
  one.ports.diagnostics.line('a line');
  assert.deepEqual(one.lines(), ['a line']);
  assert.equal(path.posix.isAbsolute(one.ports.leases.workspaceOf({ appDir: '/memory/app' })), true);
});

// The writer's parts moved into engine/build/writer run with no host at all: each loads in a bare V8 context (no Node built-in, no
// `process`, no file outside engine/), so none of them reaches past the ports it is handed.
test('every writer part in engine/build/writer loads in a bare V8 context', () => {
  const { loadBare, ENGINE_ROOT } = require('../../../engine/tests/helpers/bare-vm.js');
  const fs = require('node:fs');
  const parts = fs.readdirSync(path.join(ENGINE_ROOT, 'build', 'writer')).filter((name) => name.endsWith('.js')).sort();
  for (const moved of ['ai-features.js', 'app-settings.js', 'common.js', 'halt-debts.js', 'page-commands.js', 'run-form-cells.js', 'run-form-fields.js', 'run-form-topology.js']) {
    assert.ok(parts.includes(moved), `${moved} lives in engine/build/writer`);
  }
  const { exports } = loadBare(Object.fromEntries(parts.map((name) => [name, `build/writer/${name}`])));
  for (const name of parts) assert.ok(Object.keys(exports[name]).length > 0, `${name} exports its functions`);
});

// A test that loads the writer again (helpers/fresh-writer.js) gets every part again, the ones already moved into engine/build/writer
// included: a moved part left cached would keep the dependencies and the state of the copy every other test loaded.
test('the fresh writer reads and reloads every part, moved or not', () => {
  const { writerFiles, writerSource, loadWriterFresh } = require('../helpers/fresh-writer.js');
  const common = path.join(PLUGIN_ROOT, 'engine', 'build', 'writer', 'common.js');
  assert.ok(writerFiles().includes(common));
  assert.ok(writerSource().where.includes('engine/build/writer/common.js:1'));
  const cached = require(common);
  loadWriterFresh(undefined, { during: () => assert.notEqual(require(common), cached, 'the moved part is loaded again') });
  assert.equal(require(common), cached, 'and the cached one is put back');
});
