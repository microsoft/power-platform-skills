'use strict'; // @test area=build layer=unit kind=behaviour
// The writer's ports as each host composes them (engine/ports/writer.js): the Node composition (scripts/lib/sdk-build.js nodeWriterPorts)
// and the in-memory one (engine/tests/helpers/memory-writer-ports.js) have the contract's shape, the `leases` port of each conforms
// (engine/tests/port-conformance/leases.js; the memory one is also run in engine/tests/port-conformance.test.js), and the Node one hands
// the writer the library bindings' OWN functions and stores: a build lease is recognised by identity, so a second instance of a lease or
// a store would read the build's own lease as not held.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { requireWriterPorts } = require('../../engine/ports/writer.js');
const { registerLeasesConformance } = require('../../engine/tests/port-conformance/leases.js');
const { createMemoryWriterPorts } = require('../../engine/tests/helpers/memory-writer-ports.js');
const { nodeWriterPorts } = require('../lib/sdk-build.js');
const lease = require('../lib/app-operation-lease.js');

registerLeasesConformance('node writer ports', async () => ({
  port: nodeWriterPorts().leases,
  workspace: () => makeTempDir('writer-leases'),
  appDir: () => makeTempDir('writer-app'),
}));

test('both compositions have the WriterPorts shape, and are frozen', () => {
  for (const [name, ports] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    assert.doesNotThrow(() => requireWriterPorts(name, ports), name);
    assert.ok(Object.isFrozen(ports) && Object.isFrozen(ports.stores) && Object.isFrozen(ports.leases) && Object.isFrozen(ports.files), name);
  }
});

test('the Node leases and stores are the library bindings\' own, one instance per process whatever composition hands them out', () => {
  const a = nodeWriterPorts();
  const b = nodeWriterPorts();
  assert.equal(a.leases.withBuild, lease.withAppBuildLease);
  assert.equal(a.leases.acquirePages, lease.acquireAppPagesLease);
  assert.equal(a.leases.isBuildActive, lease.isBuildLeaseActive);
  assert.equal(a.leases.workspaceOf, lease.applyWorkspaceOf);
  assert.equal(a.stores.pageOwnership, require('../lib/page-ownership-records.js'));
  assert.equal(a.stores.pagePublish, require('../lib/page-publish-records.js'));
  assert.equal(a.stores.webResources, require('../lib/web-resource-records.js'));
  assert.equal(a.stores.dashboardCreations, require('../lib/dashboard-creation-records.js'));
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
  const holds = require('../lib/default-view-holds.js');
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
  const { loadBare, ENGINE_ROOT } = require('../../engine/tests/helpers/bare-vm.js');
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
  const { writerFiles, writerSource, loadWriterFresh } = require('./helpers/fresh-writer.js');
  const common = path.join(__dirname, '..', '..', 'engine', 'build', 'writer', 'common.js');
  assert.ok(writerFiles().includes(common));
  assert.ok(writerSource().where.includes('engine/build/writer/common.js:1'));
  const cached = require(common);
  loadWriterFresh(undefined, { during: () => assert.notEqual(require(common), cached, 'the moved part is loaded again') });
  assert.equal(require(common), cached, 'and the cached one is put back');
});
