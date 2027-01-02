'use strict'; // @test area=build layer=unit kind=behaviour
// The writer's ports added for the parts still to move (engine/ports/writer.js: pageViews, makerSdk, scratch, stores.viewContinuations,
// stores.managedBindings, stores.refusedViewCreates), on both compositions: each held to its port's conformance on the Node one (scripts/host/sdk-build.js
// nodeWriterPorts) and the in-memory one (helpers/memory-writer-ports.js); the Node one hands the library bindings' own functions (by
// identity where the module is loaded with the facade, else forwarded at each call); and making and taking the Node set loads none of
// the modules a default build must not load. Apart from writer-ports.test.js because its conformance loads those very modules here.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { takeWriterPorts } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { takeStoreMembers } = require('../../../../../../plugins/model-apps/engine/ports/managed-bindings-store.js');
const { PAGE_VIEWS_CASES } = require('../helpers/page-views-contract.js');
const { SCRATCH_CASES } = require('../helpers/transport-ports-contract.js');
const { registerMakerSdkConformance } = require('../../../engine/tests/port-conformance/maker-sdk.js');
const { registerViewContinuationsConformance, recordOf } = require('../../../engine/tests/port-conformance/view-continuations.js');
const { registerManagedBindingsConformance } = require('../../../engine/tests/port-conformance/managed-bindings.js');
const { registerRefusedViewCreatesConformance, recordOf: refusalOf } = require('../../../engine/tests/port-conformance/refused-view-creates.js');
const { registerWriterFilesConformance } = require('../../../engine/tests/port-conformance/writer-files.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
// A write masks only the tokens this process obtained (host/output-redaction.js redactFileData), so the conformance names one.
const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');

const fakeSdk = () => Object.freeze({ createMakerSdk: () => ({}), createNodeWorkspaceStorage: () => ({}), SdkError: class SdkError extends Error {} });
let missingAt = 0;
const neverMade = (root) => path.join(root, `never-made-${++missingAt}`);

// pageViews: the page views contract (helpers/page-views-contract.js), the memory set over the vendored compiler.
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
for (const [name, views] of [['node', () => nodeWriterPorts().pageViews], ['memory', () => createMemoryWriterPorts({ ts: loadVendoredTypeScript() }).ports.pageViews]]) {
  for (const c of PAGE_VIEWS_CASES) test(`${name} writer ports: pageViews: ${c.name}`, () => c.run({ views }));
}

registerMakerSdkConformance('node writer ports', async () => ({ port: nodeWriterPorts().makerSdk }));
registerMakerSdkConformance('memory writer ports', async () => ({ port: createMemoryWriterPorts({ makerSdk: fakeSdk() }).ports.makerSdk }));

// scratch: the transport ports' scratch cases (helpers/transport-ports-contract.js), with the fixture each implementation answers there.
const SCRATCH = {
  node: () => ({
    port: nodeWriterPorts().scratch,
    exists: (at) => fs.existsSync(at),
    put: (dir, relative) => {
      const at = path.join(dir, ...relative.split('/'));
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, '{}');
    },
  }),
  memory: () => {
    const { scratch, ports } = createMemoryWriterPorts();
    return { ...scratch, port: ports.scratch };
  },
};
for (const [name, make] of Object.entries(SCRATCH)) {
  for (const c of SCRATCH_CASES) test(`${name} writer ports: scratch: ${c.name}`, () => c.run({ scratch: make }));
}

registerViewContinuationsConformance('node writer ports', async () => {
  const root = makeTempDir('writer-continuations');
  let n = 0;
  return {
    port: nodeWriterPorts().stores.viewContinuations,
    workspace: () => { const ws = path.join(root, `ws${++n}`); fs.mkdirSync(ws); return ws; },
    missing: () => neverMade(root),
    plantUntrusted: (dir, file, text = '{}\n') => fs.writeFileSync(path.join(dir, file), text),
    putDraft: (dir, id) => { fs.mkdirSync(path.join(dir, 'views'), { recursive: true }); fs.writeFileSync(path.join(dir, 'views', `${id}.json`), '{}'); },
  };
});
registerViewContinuationsConformance('memory writer ports', async () => {
  const { ports, continuations } = createMemoryWriterPorts();
  let n = 0;
  return { port: ports.stores.viewContinuations, workspace: () => `/memory/ws${++n}`, missing: () => `/memory/never-made-${++n}`, plantUntrusted: continuations.plantUntrusted, putDraft: continuations.putDraft };
});

// files.readText: the text a spec's contentPath is read as (engine/tests/port-conformance/writer-files.js).
registerWriterFilesConformance('node writer ports', async () => {
  const root = makeTempDir('writer-files');
  return {
    files: nodeWriterPorts().files,
    put: (name, bytes) => { const file = path.join(root, name); fs.writeFileSync(file, bytes); return file; },
    folder: () => root,
    missing: () => path.join(neverMade(root), 'source.js'),
  };
});
registerWriterFilesConformance('memory writer ports', async () => {
  const { ports, state } = createMemoryWriterPorts();
  state.ports.files.mkdirp('/memory/app');
  return {
    files: ports.files,
    put: (name, bytes) => { state.ports.files.writeAtomic(`/memory/app/${name}`, bytes); return `/memory/app/${name}`; },
    folder: () => '/memory/app',
    missing: () => '/memory/app/never-made/source.js',
  };
});

registerManagedBindingsConformance('node writer ports', async () => {
  const root = makeTempDir('writer-bindings');
  const { storeFileName } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
  const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
  const fileOf = (s) => path.join(s.workspaceDir, storeFileName(environmentFingerprint(s.environment), s.appUniqueName, s.solutionUniqueName));
  let n = 0;
  return {
    port: nodeWriterPorts().stores.managedBindings,
    workspace: () => { const ws = path.join(root, `ws${++n}`); fs.mkdirSync(ws); return ws; },
    missing: () => neverMade(root),
    obtain: noteToken,
    plantUnreadable: (s) => fs.writeFileSync(fileOf(s), 'not a store'),
    plant: (s, envelope) => fs.writeFileSync(fileOf(s), `${JSON.stringify(envelope, null, 2)}\n`),
    fileOf,
    plantFile: (full, text) => fs.writeFileSync(full, text),
    plantDir: (full) => fs.mkdirSync(full, { recursive: true }),
    list: (dir) => fs.readdirSync(dir).sort(),
    // The atomic write's rename (host/rename-retry.js, fs looked up at the call) fails once, as a full disk or a held file makes it.
    failNextWrite: () => {
      const rename = fs.renameSync;
      fs.renameSync = () => {
        fs.renameSync = rename;
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO', syscall: 'rename' });
      };
    },
  };
});
registerManagedBindingsConformance('memory writer ports', async () => {
  const { ports, state, bindings } = createMemoryWriterPorts();
  const files = state.ports.files;
  let n = 0;
  return {
    port: ports.stores.managedBindings,
    workspace: () => { const ws = `/memory/ws${++n}`; files.mkdirp(ws); return ws; },
    missing: () => `/memory/never-made-${++n}`,
    obtain: noteToken,
    plantUnreadable: bindings.plantUnreadable,
    plant: bindings.plant,
    fileOf: bindings.fileOf,
    plantFile: (full, text) => { files.mkdirp(path.posix.dirname(full)); files.writeAtomic(full, text); },
    plantDir: (full) => files.mkdirp(full),
    list: (dir) => files.readdir(dir).sort(),
    failNextWrite: state.interruptNextWrite,
  };
});

registerRefusedViewCreatesConformance('node writer ports', async () => {
  const root = makeTempDir('writer-refusals');
  let n = 0;
  return {
    port: nodeWriterPorts().stores.refusedViewCreates,
    store: () => { const ws = path.join(root, `ws${++n}`); fs.mkdirSync(ws); return { file: path.join(ws, 'managed-bindings.json') }; },
    plant: (at, text) => fs.writeFileSync(path.join(at.root, at.name), text),
  };
});
registerRefusedViewCreatesConformance('memory writer ports', async () => {
  const { ports, refusals, state } = createMemoryWriterPorts();
  let n = 0;
  return {
    port: ports.stores.refusedViewCreates,
    store: () => { const ws = `/memory/ws${++n}`; state.ports.files.mkdirp(ws); return { file: `${ws}/managed-bindings.json` }; },
    plant: refusals.plant,
  };
});

test('the Node pageViews are the library binding\'s own functions, and the binding store of record\'s file store is the Node one, in every composition', () => {
  const views = require('../../../../../../plugins/model-apps/scripts/host/typescript-views.js');
  const { managedBindingsStore } = require('../../../../../../plugins/model-apps/scripts/host/node/managed-bindings-store.js');
  for (const ports of [nodeWriterPorts(), nodeWriterPorts()]) {
    assert.equal(ports.pageViews.guessedPageViews, views.guessedPageViews);
    assert.equal(ports.stores.managedBindings, managedBindingsStore);
  }
});

test('the Node makerSdk, scratch, view continuation records and refused view create companions forward to their modules at each call', (t) => {
  const { stores, makerSdk, scratch } = nodeWriterPorts();
  assert.equal(makerSdk.load(), require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js'));

  const scratchKey = require('../../../../../../plugins/model-apps/scripts/host/node/ports/scratch.js');
  const seen = [];
  t.mock.method(scratchKey, 'scratchPort', () => ({ make: (prefix) => { seen.push(['make', prefix]); return '/made'; }, remove: (dir) => { seen.push(['remove', dir]); } }));
  assert.equal(scratch.make('writer-'), '/made');
  assert.equal(scratch.remove('/made'), undefined);

  const continuations = require('../../../../../../plugins/model-apps/scripts/host/ordinary-view-continuation.js');
  for (const name of ['readRecord', 'amendRecord', 'holdsDraftFile']) t.mock.method(continuations, name, (...args) => { seen.push([name, ...args]); return name; });
  const change = () => null;
  assert.equal(stores.viewContinuations.readRecord('/ws', 'f.json'), 'readRecord');
  assert.equal(stores.viewContinuations.amendRecord('/ws', 'f.json', change), 'amendRecord');
  assert.equal(stores.viewContinuations.holdsDraftFile('/ws', 'id'), 'holdsDraftFile');
  assert.deepEqual(seen, [['make', 'writer-'], ['remove', '/made'], ['readRecord', '/ws', 'f.json'], ['amendRecord', '/ws', 'f.json', change], ['holdsDraftFile', '/ws', 'id']]);

  const refusals = require('../../../../../../plugins/model-apps/scripts/host/stable-view-refusal.js');
  const at = { root: '/ws', name: 'f.json' };
  seen.length = 0;
  for (const name of ['placeOf', 'readAt', 'underLease', 'fileOf']) t.mock.method(refusals, name, (...args) => { seen.push([name, ...args]); return name; });
  assert.deepEqual([stores.refusedViewCreates.placeOf(at, 'token'), stores.refusedViewCreates.readAt(at), stores.refusedViewCreates.underLease(at, change), stores.refusedViewCreates.fileOf(at)], ['placeOf', 'readAt', 'underLease', 'fileOf']);
  assert.deepEqual(seen, [['placeOf', at, 'token'], ['readAt', at], ['underLease', at, change], ['fileOf', at]]);
});

// What a process has loaded of the plugin after each step (a child process of its own: this file's conformance loads these modules).
function loadedAfter(steps) {
  const { spawnSync } = require('node:child_process');
  const plugin = path.resolve(PLUGIN_ROOT);
  const script = `
    const path = require('node:path');
    const plugin = ${JSON.stringify(plugin)};
    const loaded = () => Object.keys(require.cache).map((f) => path.relative(plugin, f).split(path.sep).join('/')).filter((f) => !f.startsWith('..')).sort();
    const out = [];
    ${steps.map((s) => `${s}; out.push(loaded());`).join('\n')}
    process.stdout.write(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: plugin, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('making and taking the Node writer ports loads none of the SDK bundle, the scratch folder, the view continuation records or the refused view create companions', () => {
  const [facade, taken] = loadedAfter([
    "const sdkBuild = require('./scripts/host/sdk-build.js')",
    "require('./engine/ports/writer.js').takeWriterPorts('probe', sdkBuild.nodeWriterPorts())",
  ]);
  for (const gated of ['scripts/host/maker-sdk.js', 'scripts/host/sdk-bundle.js', 'scripts/host/node/ports/scratch.js', 'scripts/host/node/scratch.js', 'scripts/host/ordinary-view-continuation.js', 'scripts/host/default-view-holds.js', 'scripts/host/stable-view-refusal.js']) {
    assert.equal(facade.includes(gated) || taken.includes(gated), false, gated);
  }
});

test('the memory makerSdk answers the module it was handed, counting the loads, and with none refuses by naming the option', () => {
  const sdk = fakeSdk();
  const made = createMemoryWriterPorts({ makerSdk: sdk });
  assert.equal(made.makerSdkLoads(), 0);
  assert.equal(made.ports.makerSdk.load(), sdk);
  assert.equal(made.makerSdkLoads(), 1);
  assert.throws(() => createMemoryWriterPorts().ports.makerSdk.load(), (e) => e instanceof TypeError && /makerSdk/.test(e.message));
});

test('the memory host stores are the library bindings over memory: a held lease refuses a change unasked, and each composition has its own store', () => {
  const { ports, continuations } = createMemoryWriterPorts();
  const { file, record } = recordOf('held view');
  continuations.holdLease('/memory/ws', file);
  const asked = [];
  assert.throws(() => ports.stores.viewContinuations.amendRecord('/memory/ws', file, (now) => { asked.push(now); return record; }), /held/);
  assert.deepEqual([asked, ports.stores.viewContinuations.readRecord('/memory/ws', file)], [[], null]);

  // So does a held refused view create companion's lease.
  const heldBy = createMemoryWriterPorts();
  const at = heldBy.ports.stores.refusedViewCreates.placeOf({ file: '/memory/ws/managed-bindings.json' }, 'attempt-1');
  heldBy.refusals.holdLease(at);
  const askedToo = [];
  assert.throws(() => heldBy.ports.stores.refusedViewCreates.underLease(at, (now) => { askedToo.push(now); return refusalOf(at, 'attempt-1'); }), /held/);
  assert.deepEqual([askedToo, heldBy.ports.stores.refusedViewCreates.readAt(at)], [[], null]);

  // Two compositions share no file and no module state: a store one writes, the other does not see.
  const scope = { workspaceDir: '/memory/ws', environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution' };
  const [one, other] = [createMemoryWriterPorts(), createMemoryWriterPorts()];
  one.bindings.plantUnreadable(scope);
  assert.throws(() => one.bindings.rules().discoverManagedStore(scope), (e) => e.code === 'managed-binding-store-unreadable');
  assert.deepEqual(other.bindings.rules().discoverManagedStore(scope), { absent: true });
  assert.notEqual(one.bindings.rules(), other.bindings.rules(), 'each composition makes its own rules');
  assert.equal(one.bindings.rules(), one.bindings.rules(), 'once');
  assert.equal(one.bindings.fileOf(scope), other.bindings.fileOf(scope));
});

test('both compositions hand every new member taken, and the Node set\'s members are frozen', () => {
  for (const [name, ports] of [['node', nodeWriterPorts()], ['memory', createMemoryWriterPorts().ports]]) {
    const taken = takeWriterPorts(name, ports);
    for (const member of [ports.pageViews, ports.makerSdk, ports.scratch, ports.stores.viewContinuations, ports.stores.managedBindings, ports.stores.refusedViewCreates]) assert.ok(Object.isFrozen(member), name);
    assert.equal(typeof taken.makerSdk.load, 'function');
    // The binding store is taken whole where the build uses it (engine/ports/managed-bindings-store.js takeStoreMembers).
    assert.equal(typeof takeStoreMembers(name, taken.stores.managedBindings).withLease, 'function');
    assert.equal(typeof taken.stores.refusedViewCreates.underLease, 'function');
  }
});
