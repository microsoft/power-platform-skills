'use strict'; // @test area=gates layer=unit kind=behaviour
// The standalone managed fence's rules (engine/managed/managed-standalone-fence.js) over hand-ins: each operation takes exactly the host
// members its path uses, before it fills a barrier or asks the workspace, each group read once and each member once (a host that hands
// one wrongly is refused PORT_MISSING, by `<group>.<member>`, with nothing of that read done); and, in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/), the fence made over the engine's own binding store
// rules and barriers, over memory ports, answers what its Node binding (host/managed-standalone-fence.js) answers over the same store on
// disk. A planted mutant that reaches a Node global fails that proof. Results cross realms, so they are compared as JSON text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeStandaloneFence, APP_WRITE_WITHHELD } = require('../../../../../../plugins/model-apps/engine/managed/managed-standalone-fence.js');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { storeFileName } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const pinScreenPorts = require('../../../../../../plugins/model-apps/scripts/host/publication-pin-screen-ports.js');
const withholdAllPorts = require('../../../../../../plugins/model-apps/scripts/host/withhold-all-batch-ports.js');
const node = require('../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js');

const ENV = 'https://contoso.crm.dynamics.com';
const SPEC = { app: { name: 'Contoso', uniqueName: 'contoso_app' }, solution: { uniqueName: 'contososolution', publisherPrefix: 'contoso' } };

// ---- the members each operation takes ------------------------------------------------------------------------------------------------
// A host of recorders: every member call is logged; a store file is listed in the workspace when `store` is set.
function recordingHost({ store = true, drop = {} } = {}) {
  const calls = [];
  const fn = (name, answer) => (...args) => { calls.push(name); return typeof answer === 'function' ? answer(...args) : answer; };
  const made = () => ({ checkAppWrite: () => ({ ok: true }), withholdAll: () => calls.push('barrier.withholdAll') });
  const host = {
    bindings: {
      PREFIX: 'managed-bindings.', CODES: { unreadable: 'managed-binding-store-unreadable' },
      openManagedContext: fn('bindings.openManagedContext', { absent: true, debt: [] }), isStoreEnvironment: fn('bindings.isStoreEnvironment', true),
    },
    barriers: { createPublicationBarrier: fn('barriers.createPublicationBarrier', made), createWithholdAllBarrier: fn('barriers.createWithholdAllBarrier', made) },
    leases: { workspaceOf: fn('leases.workspaceOf', (o) => o.workspaceDir || `${o.appDir}/.maker-workspace`) },
    files: {
      readdir: fn('files.readdir', () => (store ? [`managed-bindings.${'a'.repeat(64)}.json`] : [])), readText: fn('files.readText', JSON.stringify(SPEC)),
      join: fn('files.join', (...p) => p.join('/')), resolve: fn('files.resolve', (p) => p), dirname: fn('files.dirname', (p) => p.replace(/\/[^/]*$/, '')),
    },
  };
  for (const [group, members] of Object.entries(drop)) for (const m of members) delete host[group][m];
  return { host, calls };
}
const refusal = (fn) => {
  try {
    fn();
  } catch (e) {
    return { code: e.code, ports: e.ports, type: e.constructor.name };
  }
  return null;
};

test('a read takes the discovery\'s members once the environment can hold a store, before it asks the workspace, and the spec\'s only with no spec', () => {
  const cases = [
    [{ drop: { bindings: ['isStoreEnvironment'] } }, {}, ['bindings.isStoreEnvironment']],
    [{ drop: { barriers: ['createPublicationBarrier'] } }, {}, ['barriers.createPublicationBarrier']],
    [{ drop: { leases: ['workspaceOf'] } }, {}, ['leases.workspaceOf']],
    [{ drop: { files: ['readText', 'dirname'], bindings: ['PREFIX'] } }, {}, ['bindings.PREFIX', 'files.dirname', 'files.readText']],
    [{ drop: { files: ['readText'] } }, { appDir: '/app' }, ['files.readText']],
    [{ drop: { bindings: ['openManagedContext', 'CODES'] } }, { spec: SPEC }, ['bindings.CODES', 'bindings.openManagedContext']],
  ];
  for (const [shape, opts, missing] of cases) {
    const { host, calls } = recordingHost(shape);
    const refused = refusal(() => makeStandaloneFence(host).openStandaloneManagedFence({ environment: ENV, workspaceDir: '/ws', ...opts }));
    assert.deepEqual(refused, { code: 'PORT_MISSING', ports: missing, type: 'TypeError' }, missing.join());
    // Nothing of the read was done past the environment check: no workspace asked, no folder listed, no barrier filled.
    assert.deepEqual(calls.filter((c) => !/isStoreEnvironment|createPublicationBarrier/.test(c)), [], missing.join());
  }
});

test('a member a read does not use is never asked for: a barrier handed in, an environment that holds no store, a spec handed in', () => {
  const handed = recordingHost({ drop: { barriers: ['createPublicationBarrier'], files: ['readText', 'join', 'resolve', 'dirname'] } });
  const barrier = { checkAppWrite: () => ({ ok: true }) };
  assert.equal(makeStandaloneFence(handed.host).openStandaloneManagedFence({ environment: ENV, workspaceDir: '/ws', spec: SPEC, barrier }).barrier, barrier);
  const bare = { bindings: { isStoreEnvironment: () => false }, barriers: { createPublicationBarrier: () => barrier } };
  assert.deepEqual(makeStandaloneFence(bare).openStandaloneManagedFence({ environment: 'http://contoso.crm.dynamics.com' }), { barrier, absent: true, debt: [] });
  const noBarriers = makeStandaloneFence({ bindings: {} });
  assert.deepEqual(refusal(() => noBarriers.createUnreadableStoreBarrier()), { code: 'PORT_MISSING', ports: ['barriers.createWithholdAllBarrier'], type: 'TypeError' });
  assert.equal(refusal(() => noBarriers.assertStandaloneAppWrite({ barrier: { checkAppWrite: () => ({ ok: true }) } })), null, 'the app-write check takes nothing');
});

test('each group is read from the host once and each member once, however many operations run', () => {
  const { host } = recordingHost();
  const reads = {};
  const counted = {};
  for (const group of Object.keys(host)) {
    const members = {};
    for (const member of Object.keys(host[group])) {
      const v = host[group][member];
      Object.defineProperty(members, member, { enumerable: true, get() { reads[`${group}.${member}`] = (reads[`${group}.${member}`] || 0) + 1; return v; } });
    }
    Object.defineProperty(counted, group, { enumerable: true, get() { reads[group] = (reads[group] || 0) + 1; return members; } });
  }
  const fence = makeStandaloneFence(counted);
  for (let i = 0; i < 3; i++) {
    fence.openStandaloneManagedFence({ environment: ENV, appDir: '/app' });
    fence.openStandaloneAppWriteFence({ environment: ENV, appDir: '/app' }).underLease({ appUniqueName: 'contoso_app' });
    fence.createUnreadableStoreBarrier();
  }
  assert.ok(Object.values(reads).every((n) => n === 1), JSON.stringify(reads));
  assert.ok(Object.isFrozen(fence));
  assert.equal(fence.APP_WRITE_WITHHELD, APP_WRITE_WITHHELD);
});

test('a re-read over a host that lacks a member is refused PORT_MISSING, with the barrier it was handed untouched', () => {
  let withheld = 0;
  const barrier = { withholdAll: () => { withheld += 1; } };
  const fence = makeStandaloneFence({ bindings: {}, barriers: {}, leases: {}, files: {} });
  const refused = refusal(() => fence.rereadManagedFence({ env: ENV, workspaceDir: '/ws', publicationBarrier: barrier }, SPEC));
  assert.deepEqual(refused, { code: 'PORT_MISSING', ports: ['bindings.isStoreEnvironment'], type: 'TypeError' });
  assert.equal(withheld, 0);
});

test('a barrier handed in leaves the host\'s barriers unread, so the operation that needs them reads them first', () => {
  let reads = 0;
  let ready = false;
  const host = { bindings: { isStoreEnvironment: () => false }, get barriers() { reads += 1; return ready ? { createWithholdAllBarrier: () => 'withhold-all' } : undefined; } };
  const fence = makeStandaloneFence(host);
  fence.openStandaloneManagedFence({ environment: 'http://contoso.crm.dynamics.com', barrier: { checkAppWrite: () => ({ ok: true }) } });
  assert.equal(reads, 0);
  ready = true;
  assert.equal(fence.createUnreadableStoreBarrier(), 'withhold-all');
  assert.equal(reads, 1);
});

test('CODES that is not an object naming a readable unreadable code is refused before the workspace is asked, and held once when good', () => {
  const { proxy, revoke } = Proxy.revocable({ unreadable: 'x' }, {});
  revoke();
  for (const [label, codes] of [['revoked proxy', proxy], ['empty', {}], ['array', []], ['not a string', { unreadable: 5 }], ['empty string', { unreadable: '' }], ['null', null]]) {
    const { host, calls } = recordingHost();
    host.bindings.CODES = codes;
    const refused = refusal(() => makeStandaloneFence(host).openStandaloneManagedFence({ environment: ENV, workspaceDir: '/ws', appDir: '/app' }));
    assert.deepEqual(refused, { code: 'PORT_MISSING', ports: ['bindings.CODES'], type: 'TypeError' }, label);
    assert.deepEqual(calls.filter((c) => /workspaceOf|readdir|readText/.test(c)), [], label);
  }
  // A refused read holds nothing of what it asked: the PREFIX it read is read again by the next read, which holds CODES' code as it was then.
  const { host } = recordingHost({ store: true });
  let prefixReads = 0;
  const prefix = host.bindings.PREFIX;
  Object.defineProperty(host.bindings, 'PREFIX', { get() { prefixReads += 1; return prefix; } });
  host.bindings.CODES = {};
  const fence = makeStandaloneFence(host);
  assert.equal(refusal(() => fence.openStandaloneManagedFence({ environment: ENV, workspaceDir: '/ws', appDir: '/app' })).code, 'PORT_MISSING');
  const codes = { unreadable: 'held-code' };
  host.bindings.CODES = codes;
  host.files.readText = () => '{}';
  const read = () => refusal(() => fence.openStandaloneManagedFence({ environment: ENV, workspaceDir: '/ws', appDir: '/app' }));
  assert.equal(read().code, 'held-code');
  codes.unreadable = 'changed-code';
  assert.equal(read().code, 'held-code');
  assert.equal(prefixReads, 2);
});

// ---- bare V8 -----------------------------------------------------------------------------------------------------------------------
// One pending form attempt (prepared, never sent), as engine/tests/port-conformance/managed-bindings.js plants it; `phase` 'bogus' is an
// attempt the store cannot vouch for.
const storeHolding = (phase) => ({
  schemaVersion: 1, environmentFingerprint: environmentFingerprint(ENV), appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', revision: 3,
  groups: [], workflowEffects: [],
  attempts: [{
    family: 'form', key: 'contoso_project/main', token: '11111111-2222-4333-8444-555555555555', baseGeneration: null, phase,
    root: { kind: 'form', key: 'contoso_project/main', id: '22222222-3333-4444-8555-666666666666' },
    knownScopes: [{ type: 'table', table: 'contoso_project' }], declarationSha256: 'c'.repeat(64), expected: null, acknowledgedRoot: false,
    savedObservation: null, publication: null, completionReserve: { bytes: 262144, used: 0 },
  }],
});
// [planted store, app-spec.json text]
const CASES = {
  none: [null, JSON.stringify(SPEC)],
  pending: [storeHolding('prepared'), JSON.stringify(SPEC)],
  untrusted: [storeHolding('bogus'), JSON.stringify(SPEC)],
  unreadable: [' not a store', JSON.stringify(SPEC)],
  'no solution named': [storeHolding('prepared'), JSON.stringify({ app: SPEC.app })],
  'spec unparseable': [storeHolding('prepared'), '{ not json'],
};

// Each route the callers take over one planted app folder, with the workspace's own text taken out of any message.
function trace(fence, appDir, workspaceDir) {
  const scrub = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value).split(JSON.stringify(workspaceDir).slice(1, -1)).join('<ws>'));
  const settle = (fn) => {
    try {
      const v = fn();
      return v && v.barrier ? { absent: v.absent, debt: v.debt, withheld: v.barrier.withheld(), appWrite: v.barrier.checkAppWrite({ existingApp: true }) } : { value: v === undefined ? 'undefined' : 'answered' };
    } catch (e) {
      return { thrown: { name: e.name, code: e.code, outcome: e.outcome, appId: e.appId, message: e.message } };
    }
  };
  const open = settle(() => fence.openStandaloneManagedFence({ environment: ENV, appDir, appUniqueName: 'contoso_leased' }));
  // Named by its workspace only: the app folder is the workspace's parent, read through files.dirname(files.resolve(ws)).
  const workspaceOnly = settle(() => fence.openStandaloneManagedFence({ environment: ENV, workspaceDir }));
  const early = settle(() => fence.openStandaloneAppWriteFence({ environment: ENV, appDir, appId: 'app-1' }));
  let leased = null;
  try {
    const w = fence.openStandaloneAppWriteFence({ environment: ENV, appDir, workspaceDir, appId: 'app-1' });
    leased = settle(() => w.underLease({ appUniqueName: 'contoso_app' }));
  } catch (e) {
    leased = { early: e.code };
  }
  const barrier = fence.createUnreadableStoreBarrier();
  const reread = fence.rereadManagedFence({ env: ENV, workspaceDir, publicationBarrier: barrier }, SPEC);
  return JSON.stringify(scrub({ open, workspaceOnly, early, leased, reread: { failed: reread.managedFenceError ? reread.managedFenceError.code : null, withheld: barrier.withheld(), appWrite: barrier.checkAppWrite({ existingApp: true }) } }), null, 1);
}

function bareProof(transform) {
  const { exports: engine } = loadBare({ fence: 'managed/managed-standalone-fence.js', bindings: 'managed/managed-bindings.js', barriers: 'gates/publication-barrier.js', bytes: 'ports/host-bytes.js' }, transform ? { transform } : undefined);
  const { ports, state } = createMemoryWriterPorts();
  const fence = engine.fence.makeStandaloneFence({
    bindings: engine.bindings.createManagedBindings(ports.stores.managedBindings),
    barriers: engine.barriers.makePublicationBarriers({ url: pinScreenPorts.url, batchUrl: withholdAllPorts.url, hostBytes: engine.bytes.engineHostBytes(), defaultTransport: () => { throw new Error('no transport'); } }, { readerFault: engine.barriers.READER_FAULTS.UNREAD }),
    leases: ports.leases,
    files: state.ports.files,
  });
  const files = state.ports.files;
  const root = makeTempDir('standalone-fence-bare');
  const store = storeFileName(environmentFingerprint(ENV), 'contoso_app', 'contososolution');
  for (const [name, [planted, specText]] of Object.entries(CASES)) {
    const memoryApp = `/memory/${name.replace(/ /g, '-')}`;
    files.mkdirp(`${memoryApp}/.maker-workspace`);
    files.writeAtomic(`${memoryApp}/app-spec.json`, specText);
    if (planted !== null) files.writeAtomic(`${memoryApp}/.maker-workspace/${store}`, typeof planted === 'string' ? planted : `${JSON.stringify(planted, null, 2)}\n`);
    const diskApp = path.join(root, name.replace(/ /g, '-'));
    fs.mkdirSync(path.join(diskApp, '.maker-workspace'), { recursive: true });
    fs.writeFileSync(path.join(diskApp, 'app-spec.json'), specText);
    if (planted !== null) fs.writeFileSync(path.join(diskApp, '.maker-workspace', store), typeof planted === 'string' ? planted : `${JSON.stringify(planted, null, 2)}\n`);
    const memory = trace(fence, memoryApp, `${memoryApp}/.maker-workspace`);
    assert.equal(memory, trace(node, diskApp, path.join(diskApp, '.maker-workspace')), name);
  }
  return fence;
}

test('in bare V8 over memory ports, the fence answers on every route what its Node binding answers over the same store on disk', () => {
  const fence = bareProof();
  // The debt itself, so a case that answered the same wrong thing on both sides still fails.
  const pending = JSON.parse(trace(fence, '/memory/pending', '/memory/pending/.maker-workspace'));
  assert.deepEqual([pending.open.absent, pending.open.withheld.map((w) => w.table), pending.early.thrown.code, pending.leased.early], [false, ['contoso_project'], APP_WRITE_WITHHELD, APP_WRITE_WITHHELD]);
  assert.deepEqual(pending.workspaceOnly.withheld.map((w) => w.table), ['contoso_project']);
  const unparseable = JSON.parse(trace(fence, '/memory/spec-unparseable', '/memory/spec-unparseable/.maker-workspace'));
  assert.equal(unparseable.workspaceOnly.thrown.code, 'managed-binding-store-unreadable');
  const unreadable = JSON.parse(trace(fence, '/memory/unreadable', '/memory/unreadable/.maker-workspace'));
  assert.equal(unreadable.reread.failed, 'managed-binding-store-unreadable');
});

test('the bare proof fails when the fence reaches a Node global', () => {
  const mutant = (abs, source) => (abs.endsWith(`managed${path.sep}managed-standalone-fence.js`) ? source.replace('const gate = barrier ||', 'Buffer.alloc(0);\n    const gate = barrier ||') : source);
  assert.throws(() => bareProof(mutant), /Buffer is not defined/);
});
