'use strict'; // @test area=build layer=unit kind=behaviour
// The writer's ports and its invocation's latches (engine/ports/writer.js): the entry makes them, never the body. One invocation's
// attempts share its latches — a configuration quarantine acknowledgment is spent once, whatever entry the attempts came in by — and
// another invocation has its own. A host that composes the writer without a port is refused by name before anything is read.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
const S = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
const { acknowledgeQuarantines } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-guard.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const { settleHaltDebts } = require('../../../../../../plugins/model-apps/engine/build/writer/halt-debts.js');
const { WRITER_PORTS, WRITER_OPTIONAL_PORTS, WRITER_DEFAULTS, WRITER_DEFAULTS_WHEN_USED, takeWriterPorts } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { flippingPorts, readAgain } = require('../helpers/flipping-ports.js');

const spec = Object.freeze({
  schemaVersion: 2,
  minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Latch Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  connectionReferences: [{ logicalName: 'contoso_c1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
});

// A workspace holding one quarantined receipt (host/configuration-create-state.js), and the acknowledgment the build command would
// hand every attempt of one invocation (the same object each time).
function quarantined() {
  const workspaceDir = makeTempDir('writer-latches');
  fs.writeFileSync(path.join(workspaceDir, 'configuration-create-state.v1.json'), '{"not":"a receipt"}');
  const id = S.quarantineUnreadableReceipt(workspaceDir, { kindTable: P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE, acknowledgeUnknownDispatch: true }).quarantineId;
  return { workspaceDir, ack: acknowledgeQuarantines(workspaceDir, id) };
}

// Every phase but pages (the engine route refuses page work without a page backend). The SDK answers nothing, so an attempt that passes
// the receipt guard halts at its first request (`sdk-error`) and sends nothing; one whose acknowledgment was spent stops at the guard.
const optsOf = ({ workspaceDir, ack }) => ({ apply: true, workspaceDir, env: 'https://contoso.crm.dynamics.com', configurationQuarantineAcknowledgment: ack, sdk: {}, phases: PHASES.filter((p) => p !== 'pages') });
const codeOf = (p) => p.then(() => 'ok', (e) => (e && e.code) || e);
const PASSED_GUARD = 'sdk-error';
const SPENT = 'configuration-create-quarantined';

function engineRun(entry) {
  const ref = { state: () => 'ready', sdk: {}, provisionSdk: {}, creates: Object.freeze({ run: async () => ({ outcome: 'created' }) }), bound: {} };
  const sealed = entry.seal(Object.freeze({}), ref);
  // The lease hands the body its SDKs; the caller's options name none (ROOT_OWNED_OPTS).
  return ({ sdk: _, ...opts }) => entry.run(spec, opts, sealed);
}

test('the engine pair is one invocation: its second attempt finds the acknowledgment spent, and another pair has its own latches', async () => {
  const ws = quarantined();
  const run = engineRun(sdkBuild.createEngineEntry());
  // The lease here carries nothing the body's configuration work needs, so an attempt past the guard halts on that, before a request.
  assert.notEqual(await codeOf(run(optsOf(ws))), SPENT, 'the first attempt spends the acknowledgment');
  assert.equal(await codeOf(run(optsOf(ws))), SPENT, 'the retry of the same invocation asks again');
  // A module-level latch would outlive the invocation: a later invocation handed the same acknowledgment would find it spent.
  const again = engineRun(sdkBuild.createEngineEntry());
  assert.notEqual(await codeOf(again(optsOf(ws))), SPENT, 'a new invocation starts with nothing spent');
});

test('the ambient entry is one invocation per pair of entries: its attempts share the latches, and its ports are made once', async () => {
  const ws = quarantined();
  assert.equal(await codeOf(sdkBuild.runSdkBuild(spec, optsOf(ws))), PASSED_GUARD);
  assert.equal(await codeOf(sdkBuild.runSdkBuild(spec, optsOf(ws))), SPENT);
  const seen = [];
  const made = [];
  const { runSdkBuild } = entriesOver(async (s, o, ops, bound, ports, invocation) => { seen.push([ports, invocation]); return { ok: true }; }, { portsOf: () => { made.push(1); return sdkBuild.nodeWriterPorts(); } });
  await runSdkBuild({}, {});
  await runSdkBuild({}, {});
  assert.equal(made.length, 1, 'the ports are made at the first call only');
  assert.equal(seen[0][0], seen[1][0]);
  assert.equal(seen[0][1], seen[1][1], 'both attempts get the one invocation');
  assert.ok(Object.isFrozen(seen[0][0]) && Object.isFrozen(seen[0][1]));
});

// Protected configuration's hookup (engine/build/writer/run-feature-state.js) is made once per gate and store for the whole invocation: its
// retry reuses it (`run.invocation.protectedHookups`), and another invocation makes its own. The gate and the store reach the body as
// options of the command line's build; the engine route hands neither (they are root-owned options, and its root holds the one hookup:
// host/build-protected-hookup.js), so for it they are added past the entry, which is where the invocation's latches are read.
// The factory is counted, not run: what a hookup does is the managed create context's own tests' business.
test('one protected configuration hookup per invocation: its retry reuses it, another invocation (engine pairs side by side) makes its own', async (t) => {
  const made = [];
  t.mock.method(require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js'), 'protectedConfigurationFor', (gate, store) => { const hookup = { gate, store }; made.push(hookup); return hookup; });
  const store = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [] }, units: () => [] }) });
  const binds = [];
  const gate = Object.freeze({ bind: (s) => binds.push(s) });
  const ws = { workspaceDir: makeTempDir('writer-hookups') };
  const withGate = (opts) => ({ ...opts, bindingGroups: { store }, managedCreateGate: gate });

  assert.equal(await codeOf(sdkBuild.runSdkBuild(spec, withGate(optsOf(ws)))), PASSED_GUARD);
  assert.equal(await codeOf(sdkBuild.runSdkBuild(spec, withGate(optsOf(ws)))), PASSED_GUARD);
  assert.deepEqual([made.length, binds.length], [1, 2], 'ambient: the gate is bound by each attempt, the hookup made by the first only');

  const gated = (s, opts, ...rest) => body(s, withGate(opts), ...rest);
  const [a, b] = [0, 1].map(() => engineRun(entriesOver(gated, { portsOf: sdkBuild.nodeWriterPorts, defaults: sdkBuild.nodeWriterDefaults }).createEngineEntry()));
  for (const run of [a, b, a, b]) assert.equal(await codeOf(run(optsOf(ws))), 'configuration-carrier-missing');
  assert.deepEqual([made.length, binds.length], [3, 6], 'engine: each pair makes its own hookup once, over the same gate and store');
  assert.ok(made.every((h) => h.gate === gate && h.store === store));
});

// A host's port set backed by getters that answer only their first read (a store whose method is gone after it was checked, a
// `leases` that changes): each entry takes it once, and the attempt runs on what was taken, past the receipt guard to its first request.
// Before, the check read the set and discarded it, and the attempt read it again under the lease: `null.withBuild`, after the check passed.
test('both entries take the writer\'s ports once: a port set that changes after it was read runs as the plain one', async () => {
  for (const entry of ['ambient', 'engine']) {
    const ws = quarantined();
    const { ports, reads } = flippingPorts(sdkBuild.nodeWriterPorts());
    const pair = entriesOver(body, { portsOf: () => ports, defaults: sdkBuild.nodeWriterDefaults });
    const run = entry === 'ambient' ? (opts) => pair.runSdkBuild(spec, opts) : engineRun(pair.createEngineEntry());
    // Each first attempt passes the receipt guard and stops where the same entry stops over the plain set (the engine one, on the
    // configuration carrier its lease here does not hand it).
    assert.equal(await codeOf(run(optsOf(ws))), { ambient: PASSED_GUARD, engine: 'configuration-carrier-missing' }[entry], entry);
    assert.equal(await codeOf(run(optsOf(ws))), SPENT, `${entry}: the retry runs on the same ports`);
    assert.deepEqual(readAgain(reads), [], entry);
  }
});

// The pages phase ends in a cleanup that reports a failed disposal beside the halt (engine/support/keep-primary.js): it reports through
// the diagnostics port the attempt took, so a host's set that changed after it was read cannot replace the halt with a missing port.
test('the pages phase\'s cleanup reports through the port its attempt took: the halt stays the error, carrying the disposal failure', async () => {
  const { pagesPhase } = require('../../../../../../plugins/model-apps/engine/build/writer/pages.js');
  const { ports, reads } = flippingPorts(sdkBuild.nodeWriterPorts());
  const taken = takeWriterPorts('pagesPhase', ports);
  const disposal = new Error('the page backend could not be disposed');
  const genpage = { enumerateEnv: async () => ({ ok: false, error: 'the page listing could not be read' }), dispose: async () => { throw disposal; } };
  const callInputs = { spec, opts: { apply: true, workspaceDir: makeTempDir('writer-pages'), genpage }, bound: {}, ports: taken, phases: ['pages'], has: () => true };
  await assert.rejects(pagesPhase(callInputs, { result: { created: { app: '00000000-0000-0000-0000-000000000001', pages: {} } } }), (e) => e.code === 'pages-existence-failed' && e.disposeFailure === disposal);
  assert.deepEqual(readAgain(reads), []);
});

test('a halt\'s debts are settled once per attempt: the ledger is the attempt\'s, so the same error halting a retry is settled again', () => {
  const allowed = [];
  const owedOf = () => ({ tables: new Map([['account', ['form', 'f1']]]), paid: false, lengths: new Map(), carriedIn: 0, debtsSettled: false, barrier: { allow: (t) => { allowed.push(t); return true; } } });
  const err = new Error('halt');
  const first = owedOf();
  settleHaltDebts(err, first);
  settleHaltDebts(err, first);
  assert.deepEqual(allowed, ['account'], 'once for the attempt');
  settleHaltDebts(err, owedOf());
  assert.deepEqual(allowed, ['account', 'account'], 'the retry owes its own');
  // A ledger that cannot record it was settled (a frozen one; the attempt never makes one) is settled without throwing.
  const carried = new Error('halt');
  settleHaltDebts(carried, Object.freeze(owedOf()));
  assert.deepEqual([allowed.length, carried.owedPublishes], [3, [['form', 'f1']]], 'a frozen ledger is settled');
});

test('a writer composed without a port, or without its invocation, is refused by name before the spec or an option is read', async () => {
  const reads = [];
  const trap = (name) => new Proxy({}, { get: (t, k) => { reads.push(`${name}.${String(k)}`); return undefined; }, has: (t, k) => { reads.push(`${name} has ${String(k)}`); return false; } });
  const full = sdkBuild.nodeWriterPorts();
  assert.deepEqual(Object.keys(full).sort(), [...new Set([...Object.keys(WRITER_PORTS), ...Object.keys(WRITER_OPTIONAL_PORTS)].map((k) => k.split('.')[0]))].sort(), 'the Node composition makes every member');
  // An optional port (the host's UTF-8 decoder) is never refused: pages-create-source-scan.test.js, "the writer ports".
  for (const missing of Object.keys(full).filter((k) => !(k in WRITER_OPTIONAL_PORTS))) {
    const { [missing]: _, ...partial } = full;
    const { runSdkBuild } = entriesOver(body, { portsOf: () => Object.freeze(partial), defaults: sdkBuild.nodeWriterDefaults });
    await assert.rejects(runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && e.message.includes(missing), missing);
  }
  await assert.rejects(entriesOver(body, { portsOf: () => Object.freeze({ ...full, leases: { ...full.leases, withBuild: undefined } }), defaults: sdkBuild.nodeWriterDefaults }).runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && /withBuild/.test(e.message));
  await assert.rejects(body(trap('spec'), trap('opts'), undefined, undefined, full, undefined, sdkBuild.nodeWriterDefaults), (e) => e.code === 'PORT_MISSING');
  // Nor without the makers of its defaults that every build calls (engine/ports/writer.js WRITER_DEFAULTS), each named — however
  // the composition failed to hand one: no defaults at all, none named, a null member or a member whose getter throws.
  const required = Object.keys(WRITER_DEFAULTS).filter((name) => !WRITER_DEFAULTS_WHEN_USED.includes(name));
  assert.deepEqual(required, ['publicationBarrier', 'commandStateObserver']);
  for (const missing of required) {
    const { [missing]: _, ...partial } = sdkBuild.nodeWriterDefaults;
    await assert.rejects(entriesOver(body, { portsOf: () => full, defaults: partial }).runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && e.message.includes(missing), missing);
    await assert.rejects(entriesOver(body, { portsOf: () => full, defaults: { ...partial, [missing]: null } }).runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && e.message.includes(missing), `${missing}: null`);
    const throwing = Object.defineProperty({ ...partial }, missing, { enumerable: true, get() { throw new Error('a getter that throws'); } });
    await assert.rejects(entriesOver(body, { portsOf: () => full, defaults: throwing }).runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && e.message.includes(missing), `${missing}: a throwing getter`);
  }
  for (const defaults of [undefined, null]) {
    await assert.rejects(entriesOver(body, { portsOf: () => full, defaults }).runSdkBuild(trap('spec'), trap('opts')), (e) => e.code === 'PORT_MISSING' && /publicationBarrier, commandStateObserver$/.test(e.message), String(defaults));
  }
  assert.deepEqual(reads, []);
});

// The makers only some builds use (WRITER_DEFAULTS_WHEN_USED: the page backend's and the ambient theme run) are not asked of a
// composition at its entry: a host that hands only the makers every build calls — as the composition did before these two were
// handed — builds what needs neither, as it did; each member is still read once, at the entry. A build that comes to need one is
// refused where it would call it (writer-defaults-reach.test.js, theme-run-default.test.js, pages-phase-bare-v8.test.js).
test('a composition that hands no page backend or theme maker still builds what needs neither, each member read once', async () => {
  assert.deepEqual([...WRITER_DEFAULTS_WHEN_USED].slice(0, 2), ['genpageSdk', 'themeRun']);
  // The managed settlements are handed as the composition hands them: every apply needs the contract's group
  // (writer-settlement-defaults.test.js), and this host is about the other two.
  const { publicationBarrier, commandStateObserver, genpageSdk: _genpage, themeRun: _theme, ...settlements } = sdkBuild.nodeWriterDefaults;
  const got = [];
  const throwing = (name) => ({ enumerable: true, get() { got.push(name); throw new Error('a getter that throws'); } });
  const handed = [
    { publicationBarrier, commandStateObserver, ...settlements },
    { publicationBarrier, commandStateObserver, ...settlements, genpageSdk: null, themeRun: null },
    Object.defineProperties({ publicationBarrier, commandStateObserver, ...settlements }, { genpageSdk: throwing('genpageSdk'), themeRun: throwing('themeRun') }),
  ];
  // Each route ends where it ends with the composition's own defaults: the ambient one at its first request, the engine one (whose lease
  // here carries no configuration) before it.
  const routes = (pair) => [(opts) => pair.runSdkBuild(spec, opts), engineRun(pair.createEngineEntry())];
  const stock = [];
  for (const run of routes(entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: sdkBuild.nodeWriterDefaults }))) stock.push(await codeOf(run(optsOf({ workspaceDir: makeTempDir('writer-defaults-used') }))));
  assert.equal(stock[0], PASSED_GUARD);
  for (const [i, defaults] of handed.entries()) {
    const ended = [];
    for (const run of routes(entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults }))) ended.push(await codeOf(run(optsOf({ workspaceDir: makeTempDir('writer-defaults-used') }))));
    assert.deepEqual(ended, stock, `defaults ${i}`);
  }
  // Read once by the ambient entry and once by the engine pair, however many attempts each runs (engine/build/entry-pair.js); the body takes the stand-ins as handed.
  assert.deepEqual(got, ['genpageSdk', 'themeRun', 'genpageSdk', 'themeRun']);
});

// The publication barrier an attempt uses when its options hand none is made by the composition's maker (engine/ports/writer.js
// WRITER_DEFAULTS; on the local route host/publication-barrier.js's own), called by each attempt where it made its own before: once per
// attempt, on both entries, and never when the options hand one. The command states' observer is made the same way, by an attempt that
// applies command states (a full published build, pages and all), which this lease-less fixture cannot run: the Node makers are held
// to the library's own functions here, and the observer's own use to the command states' tests.
test('an attempt\'s default barrier is made by the maker its composition hands, once per attempt, and only when the options hand none', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { createCommandStatePublicationObserver } = require('../../../../../../plugins/model-apps/scripts/host/command-state-run.js');
  assert.deepEqual([sdkBuild.nodeWriterDefaults.publicationBarrier, sdkBuild.nodeWriterDefaults.commandStateObserver], [createPublicationBarrier, createCommandStatePublicationObserver]);
  assert.ok(Object.isFrozen(sdkBuild.nodeWriterDefaults));
  for (const entry of ['ambient', 'engine']) {
    const made = [];
    const defaults = { ...sdkBuild.nodeWriterDefaults, publicationBarrier: () => { made.push('barrier'); return createPublicationBarrier(); }, commandStateObserver: () => { made.push('observer'); return createCommandStatePublicationObserver(); } };
    const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults });
    const run = entry === 'ambient' ? (opts) => pair.runSdkBuild(spec, opts) : engineRun(pair.createEngineEntry());
    const ws = { workspaceDir: makeTempDir('writer-defaults') };
    await codeOf(run(optsOf(ws)));
    await codeOf(run(optsOf(ws)));
    assert.deepEqual(made, ['barrier', 'barrier'], `${entry}: one barrier per attempt, and no observer without command states`);
  }
  const made = [];
  const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: { ...sdkBuild.nodeWriterDefaults, publicationBarrier: () => made.push('barrier'), commandStateObserver: () => made.push('observer') } });
  assert.equal(await codeOf(pair.runSdkBuild(spec, { ...optsOf({ workspaceDir: makeTempDir('writer-defaults') }), publicationBarrier: createPublicationBarrier() })), PASSED_GUARD);
  assert.deepEqual(made, [], 'the barrier the options hand is used, and none is made');
});

// The genpage SDK of a pages part handed none (opts.genpage) is made by the composition too: a maker in the defaults, handed
// to the body with the others and called by the pages phase where it made its own before (pages-backend-lifetime.test.js). On the local route it is
// host/genpage-sdk.js makeGenpageSdk, looked up when called, with the part's arguments and its answer as they are.
test('the composition hands a genpage SDK maker that forwards to host/genpage-sdk.js makeGenpageSdk at each call', (t) => {
  assert.ok(Object.hasOwn(WRITER_DEFAULTS, 'genpageSdk'));
  const genpage = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const made = Object.freeze({ made: true });
  const seen = [];
  t.mock.method(genpage, 'makeGenpageSdk', (...args) => { seen.push(args); return made; });
  const options = { throttle: {} };
  assert.equal(sdkBuild.nodeWriterDefaults.genpageSdk('https://contoso.crm.dynamics.com', options), made);
  assert.deepEqual(seen, [['https://contoso.crm.dynamics.com', options]]);
  assert.equal(seen[0][1], options);
});