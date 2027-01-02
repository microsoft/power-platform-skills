'use strict'; // @test area=build layer=unit kind=behaviour
// The binding-group openers the engine now holds (engine/build/writer/binding-groups.js) in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/), making the store's rules
// (engine/managed/managed-bindings.js) there over the in-memory binding file store (`stores.managedBindings`, helpers/memory-writer-ports.js), answer what their Node binding (host/build-writer/binding-groups.js) answers
// over a store on disk holding the same envelope: no store, a pending attempt (a hold on the barrier), an attempt the store cannot vouch
// for (a quarantine), a file that is not a store (the unreadable halt, and "in play" fail-closed), and a caller that names no workspace
// and hands no lease port (PORT_MISSING). Results cross realms, so they are compared as JSON text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { storeFileName } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const node = require('../../../../../../plugins/model-apps/scripts/host/build-writer/binding-groups.js');
const { MANAGED_BINDINGS_STORE_METHODS } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');

const ENV = 'https://contoso.crm.dynamics.com';
const TOKEN = '11111111-2222-4333-8444-555555555555';
const ROOT = '22222222-3333-4444-8555-666666666666';
const KEY = 'contoso_project/main';
const SPEC = { app: { name: 'Contoso', uniqueName: 'contoso_app' }, solution: { uniqueName: 'contososolution', publisherPrefix: 'contoso' } };
const text = (value) => JSON.stringify(value, null, 1);

// One pending form attempt (prepared, never sent), as engine/tests/port-conformance/managed-bindings.js plants it; `phase` 'bogus' is an
// attempt the store cannot vouch for.
const storeHolding = (phase) => ({
  schemaVersion: 1, environmentFingerprint: environmentFingerprint(ENV), appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', revision: 3,
  groups: [], workflowEffects: [],
  attempts: [{
    family: 'form', key: KEY, token: TOKEN, baseGeneration: null, phase, root: { kind: 'form', key: KEY, id: ROOT },
    knownScopes: [{ type: 'table', table: 'contoso_project' }], declarationSha256: 'c'.repeat(64), expected: null, acknowledgedRoot: false,
    savedObservation: null, publication: null, completionReserve: { bytes: 262144, used: 0 },
  }],
});
const PLANTS = { none: null, pending: storeHolding('prepared'), untrusted: storeHolding('bogus'), unreadable: 'not a store' };

function recordingBarrier() {
  const calls = [];
  const barrier = {};
  for (const name of ['registerKnown', 'hold', 'release', 'quarantine', 'allowScope', 'blockScope']) barrier[name] = (...args) => { calls.push([name, ...args]); };
  return { barrier, calls };
}

// Each opener's answer over one planted workspace, with the workspace's own name taken out of any text that carries it.
function trace({ openers, workspaceDir }) {
  const scrub = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value).split(JSON.stringify(workspaceDir).slice(1, -1)).join('<ws>'));
  const { barrier, calls } = recordingBarrier();
  let opened;
  try {
    const r = openers.openBuildBindingGroups(SPEC, { apply: true, env: ENV, workspaceDir, barrier });
    opened = { debt: r.debt, absent: r.absent, revision: r.store.snapshot().revision, units: r.store.snapshot().units() };
  } catch (e) {
    opened = { thrown: { name: e.name, code: e.code, phase: e.phase, recoverable: e.recoverable, retry: e.retry, message: e.message } };
  }
  const inPlay = openers.protectedConfigurationInPlay(SPEC, { apply: true, env: ENV, workspaceDir });
  return text(scrub({ opened, barrier: calls, inPlay }));
}

test('in bare V8 over the memory binding store, opening a build\'s binding groups answers, and installs on the barrier, what Node does over disk', () => {
  const engine = loadBare({ openers: 'build/writer/binding-groups.js' }).exports.openers;
  const { ports, bindings } = createMemoryWriterPorts();
  const openers = engine.createBindingGroupOpeners({ stores: { managedBindings: ports.stores.managedBindings }, url: ports.url });
  const root = makeTempDir('binding-groups-bare');
  const answers = {};
  for (const [name, planted] of Object.entries(PLANTS)) {
    const scope = (workspaceDir) => ({ workspaceDir, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution' });
    const memoryDir = `/memory/${name}`;
    if (planted !== null) bindings.plant(scope(memoryDir), planted);
    const diskDir = path.join(root, name);
    fs.mkdirSync(diskDir);
    if (planted !== null) fs.writeFileSync(path.join(diskDir, storeFileName(environmentFingerprint(ENV), 'contoso_app', 'contososolution')), typeof planted === 'string' ? planted : `${JSON.stringify(planted, null, 2)}\n`);
    const memory = trace({ openers, workspaceDir: memoryDir });
    assert.equal(memory, trace({ openers: node, workspaceDir: diskDir }), name);
    answers[name] = JSON.parse(memory);
  }
  // The debt itself, so a case that answered the same wrong thing on both sides still fails.
  assert.deepEqual([answers.none.opened.absent, answers.none.barrier, answers.none.inPlay], [true, [], false]);
  assert.deepEqual(answers.pending.opened.debt.map((d) => [d.kind, d.token]), [['hold', TOKEN]]);
  // A form attempt is no configuration family (binding-facts ROW_FAMILIES), so it does not put protected configuration in play.
  assert.deepEqual([answers.pending.barrier.map(([name]) => name), answers.pending.inPlay], [['registerKnown', 'hold'], false]);
  assert.deepEqual(answers.untrusted.opened.debt.map((d) => d.kind), ['corrupt']);
  assert.deepEqual(answers.untrusted.barrier.map(([name]) => name), ['registerKnown', 'quarantine']);
  assert.deepEqual([answers.unreadable.opened.thrown.code, answers.unreadable.opened.thrown.recoverable, answers.unreadable.inPlay], ['managed-binding-store-unreadable', false, true]);
});

test('in bare V8 the openers refuse a host without the binding store, and a caller with no workspace and no lease port, as Node does', () => {
  const engine = loadBare({ openers: 'build/writer/binding-groups.js' }).exports.openers;
  const { ports } = createMemoryWriterPorts();
  assert.throws(() => engine.createBindingGroupOpeners({ url: ports.url }), (e) => e.code === 'PORT_MISSING'
    && text(e.ports) === text(MANAGED_BINDINGS_STORE_METHODS.map((m) => `stores.managedBindings.${m}`)));
  const openers = engine.createBindingGroupOpeners({ stores: { managedBindings: ports.stores.managedBindings }, url: ports.url });
  for (const [name, call] of [['openBuildBindingGroups', (o) => o.openBuildBindingGroups(SPEC, { apply: true, env: ENV, appDir: 'app' })],
    ['protectedConfigurationInPlay', (o) => o.protectedConfigurationInPlay(SPEC, { apply: true, env: ENV, appDir: 'app' })]]) {
    const refusal = (o) => { try { call(o); return null; } catch (e) { return text({ code: e.code, ports: e.ports, message: e.message }); } };
    const memory = refusal(openers);
    assert.ok(memory && JSON.parse(memory).code === 'PORT_MISSING', name);
    assert.equal(memory, refusal(node), name);
  }
});
