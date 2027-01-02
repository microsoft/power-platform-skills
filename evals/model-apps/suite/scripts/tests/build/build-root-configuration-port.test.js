'use strict'; // @test area=build layer=root kind=behaviour
// The build root's production configuration maker (engine/build/lease-makers.js) over the root's own configuration input: the
// port it installs per lease is the input's five entrances under the configuration column's names, and nothing it can reach is a
// store, a view, a task, the root, another family's port or a protected context.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const G = require('../helpers/gate-pairs.js');
const { makers: { configuration } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { selectedViewOf, createConfigurationInput } = require('../../../../../../plugins/model-apps/scripts/host/build-create-drivers.js');
const { witness, TERMINAL, FAMILIES, reachable, failure } = require('../helpers/build-root-witness.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const E = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const { createTerminalAuthority } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createTerminalOpener } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { protectedLeasePort } = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected-sets.js');
const { createEngineEntry, runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { carriedConfiguration } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { SOL, API, RULE, configSpec, configHarness, savedUnpublishedRule, shapeOf } = require('../helpers/protected-config-harness.js');
const { writeThroughChild } = require('../helpers/configuration-write-view.js');
const { configurationCreateBridgeOf } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bridge.js');
const { STATE_FILE } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
const fs = require('node:fs');
const path = require('node:path');

const ENV = 'https://contoso.crm.dynamics.com';
const MEMBERS = ['run', 'claimValue', 'valueWrite', 'creates', 'edits'];
// Own members no configuration port may reach: an SDK's or a store's, a lease's task, the root's views, the selector, a context.
const FORBIDDEN = ['pushArtifact', 'createArtifact', 'dataverse', 'readGroup', 'begin', 'settle', 'views', 'select', 'selectPort', 'task', 'protectedContext', 'context', 'store', 'bound', 'configurationView', 'withAttempt'];

async function leasesOver(w, after = () => {}) {
  for (const kind of ['pre', 'attempt']) await w.built.withAttempt(kind, async () => after(w.counts.sealed[w.counts.sealed.length - 1]));
}
function assertPorts(w, extra = () => []) {
  assert.equal(w.counts.makers.configuration, 2, 'one configuration port per lease');
  w.counts.sealed.forEach(({ ops, ref }, i) => {
    const port = ops.configuration;
    const input = w.counts.inputs.configuration[i];
    assert.equal(port, w.counts.answered.configuration[i], 'the port its maker answered is the one installed');
    assert.ok(Object.isFrozen(port));
    assert.deepEqual(Reflect.ownKeys(port), MEMBERS);
    assert.equal(port.run, input.runC, 'run is the input\'s runC');
    for (const name of MEMBERS.slice(1)) assert.equal(port[name], input[name], `${name} is the input's own`);
    const all = reachable(port);
    assert.equal(all.has(input), false, 'the input itself is not handed on');
    const others = FAMILIES.filter((f) => f !== 'configuration').map((f) => ops[f]);
    for (const held of [...others, ref.sdk, ref.provisionSdk, ref.bound, ...Object.values(ref.bound), ...extra(i)]) assert.equal(all.has(held), false, 'no other port, SDK, carrier or held object is reachable');
    for (const value of all) for (const key of FORBIDDEN) assert.equal(Object.hasOwn(value, key), false, `nothing reachable has its own '${key}'`);
  });
  assert.notEqual(w.counts.sealed[0].ops.configuration, w.counts.sealed[1].ops.configuration, 'each lease its own port');
}

test('a plain lease installs the configuration maker\'s port: the root\'s five entrances, and nothing else reachable', async () => {
  const w = await witness({ makers: { configuration } });
  try {
    assert.equal(w.error, null, w.error && w.error.message);
    await leasesOver(w);
    assertPorts(w);
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }).finally(() => w.server.close()); }
});

test('a protected lease installs the same port: neither its selected view, the hookup, its context nor the store is reachable from it', async () => {
  const made = [];
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: (...args) => { const hookup = real(...args); made.push(hookup); return hookup; } });
  const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
  const w = await witness({ managed: true, terminal, configuration: CONFIGURATION, makers: { configuration }, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: G.MC_KIT } });
  const store = openManagedContext({ workspaceDir: makeTempDir('root-configuration-port-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
  try {
    assert.equal(w.error, null, w.error && w.error.message);
    w.built.latchBindingGroups({ store });
    const views = [];
    await leasesOver(w, ({ ref }) => { views.push(ref.bound.configurationView()); });
    assertPorts(w, (i) => [views[i], views[i].port, store, made[0], made[0].ctx]);
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }).finally(() => w.server.close()); }
});

test('the maker takes exactly the five entrances: nothing else its input carries is handed on, and no getter is run', () => {
  const fn = () => {};
  const five = () => ({ runC: () => {}, claimValue: () => {}, valueWrite: () => {}, creates: Object.freeze({ run: fn }), edits: Object.freeze({ run: fn }) });
  const extras = { select: () => {}, context: {}, store: {}, protectedContext: () => {}, view: {} };
  const port = configuration(Object.freeze({ ...five(), ...extras }));
  assert.deepEqual(Reflect.ownKeys(port), MEMBERS);
  assert.ok(Object.isFrozen(port));
  const all = reachable(port);
  for (const held of Object.values(extras)) assert.equal(all.has(held), false, 'an extra member of the input is not reachable');
  let ran = false;
  const withGetter = Object.defineProperty(five(), 'claimValue', { get() { ran = true; return () => {}; } });
  assert.throws(() => configuration(Object.freeze(withGetter)), TypeError);
  assert.equal(ran, false, 'the getter is never run');
  const { edits, ...missing } = five();
  assert.throws(() => configuration(Object.freeze(missing)), TypeError);
});

// The carrier the root hands the build body (bound.configurationView): a plain build's ready lease answers literal null with nothing
// selected or read; kept past its lease it refuses lease-finished, never null. The selection itself still refuses a plain lease, and a
// protected lease whose store is not latched refuses protected-store-missing as before.
test('a plain lease\'s carrier answers null while it is ready, selecting and reading nothing, and refuses lease-finished once kept past it', async () => {
  let hookups = 0;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: () => { hookups += 1; throw new Error('no hookup on a plain build'); } });
  const w = await witness({ terminal, makers: { configuration } });
  try {
    // Another feature may latch a binding store on a plain build; the carrier still selects nothing.
    w.built.latchBindingGroups({ store: openManagedContext({ workspaceDir: makeTempDir('root-configuration-plain-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store });
    let kept;
    const answers = [];
    await w.built.withAttempt('attempt', async () => {
      const { bound } = w.counts.sealed[w.counts.sealed.length - 1].ref;
      kept = bound;
      const mark = w.server.seen.length;
      // A lease's selection first reads the root's input App Spec (build-root-leases.js `select`): a counted read sees an attempted
      // selection even when its refusal is swallowed.
      const spec = w.input.spec;
      let selections = 0;
      Object.defineProperty(w.input, 'spec', { configurable: true, enumerable: true, get() { selections += 1; return spec; } });
      answers.push(bound.configurationView(), bound.configurationView());
      Object.defineProperty(w.input, 'spec', { configurable: true, enumerable: true, writable: true, value: spec });
      assert.equal(selections, 0, 'no selection is attempted');
      assert.equal(w.server.seen.length, mark, 'nothing is read');
      const e = await failure(Promise.resolve().then(() => selectedViewOf(w.counts.inputs.configuration[0])));
      assert.equal(e && e.code, 'protected-store-missing', 'the selection itself still refuses a plain lease');
    });
    assert.deepEqual(answers, [null, null]);
    assert.equal(answers[0] === null, true, 'literal null');
    assert.equal(hookups, 0, 'no hookup was made');
    const stale = await failure(Promise.resolve().then(() => kept.configurationView()));
    assert.equal(stale && stale.code, 'lease-finished', 'a kept carrier refuses, never null');
    await w.built.withAttempt('post', async () => {
      const again = await failure(Promise.resolve().then(() => kept.configurationView()));
      assert.equal(again && again.code, 'lease-finished', 'and refuses while a later lease is ready');
    });
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }).finally(() => w.server.close()); }
});

test('a protected lease\'s carrier selects as before: with no store latched it refuses protected-store-missing, never null', async () => {
  const real = engineBuildParts(ENV).terminal.protectedConfigurationFor;
  const terminal = Object.freeze({ ...TERMINAL, protectedConfigurationFor: real });
  const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
  const w = await witness({ managed: true, terminal, configuration: CONFIGURATION, makers: { configuration }, writeRootExtra: { barrier: createPublicationBarrier(), managedCreate: G.MC_KIT } });
  try {
    await w.built.withAttempt('attempt', async () => {
      const { bound } = w.counts.sealed[w.counts.sealed.length - 1].ref;
      const e = await failure(Promise.resolve().then(() => bound.configurationView()));
      assert.equal(e && e.code, 'protected-store-missing');
    });
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }).finally(() => w.server.close()); }
});

// The engine body over a lease's carried configuration (sdk-build.js runSdkBuildPhases, host/configuration-build.js
// carriedConfiguration): the real build through an engine entry pair over the fake config org, its requests counted at the org.
// `ops.configuration` stands for the maker's port, every entrance a spy that throws, so the terminal passthrough (`creates`) is
// never what the body creates through (it answers as a port the configuration kinds would accept, so installing it anywhere would be
// used); `bound.configurationView` is the lease's carrier.
const PLAIN_VAR = { schemaName: 'contoso_Plain', type: 'string', defaultValue: 'x' };
const notOptedIn = (over = {}) => { const { configurationIdentity, ...spec } = configSpec({ customApis: [], ...over }); return spec; };
const writes = (requests) => requests.filter((r) => r.method !== 'GET');
const buildOpts = (over = {}) => ({ apply: true, phases: STAGES.data, workspaceDir: makeTempDir('root-configuration-body-'), emit: () => {}, warn: () => {}, ...over });
function portSpies() {
  const calls = [];
  const spy = (name) => () => { calls.push(name); throw new Error(`${name} was called`); };
  return { calls, port: Object.freeze({ run: spy('run'), claimValue: spy('claimValue'), valueWrite: spy('valueWrite'), creates: Object.freeze({ run: spy('creates.run'), resolve: spy('creates.resolve'), protects: () => true }), edits: Object.freeze({ run: spy('edits.run') }) }) };
}
// The spies with a working write scope, as the root's runs: `run` hands its function the configuration-write child (a view whose
// `dataverse` is the raw client `raw`, inside the send-once scope) and notes every request sent while it runs.
function scopedPort(h, raw = h.sdk.dataverse.httpClient) {
  const inside = new Set();
  const spies = portSpies();
  const child = Object.freeze({ dataverse: raw });
  const run = async (fn) => {
    const mark = h.org.requests.length;
    try { return await writeThroughChild(child, fn); } finally { for (const r of h.org.requests.slice(mark)) inside.add(r); }
  };
  return { inside, calls: spies.calls, ops: Object.freeze({ configuration: Object.freeze({ ...spies.port, run }) }) };
}
const isCreate = (r) => r.method === 'POST' && /^\/environmentvariabledefinitions$/.test(r.path);
const idsOf = (h) => h.org.rows('environmentvariabledefinitions').map((r) => r.environmentvariabledefinitionid);
// A hookup a caller could put in the build's options: the engine body must never consult it (its view is the lease's).
function optionHookup() {
  const calls = [];
  const f = (name) => () => { calls.push(name); return { halts: [] }; };
  return { calls, hookup: { port: f('port'), preflight: f('preflight'), sweep: f('sweep'), obligations: f('obligations') } };
}
async function engineBuild(h, spec, carrier, { sdk = h.sdk, ops, opts, creates = leaseCreates } = {}) {
  const spies = portSpies();
  const pair = createEngineEntry();
  const lease = { state: () => 'ready', sdk, creates, ...(carrier !== undefined && { bound: typeof carrier === 'function' ? { configurationView: carrier } : carrier }) };
  const sealed = pair.seal(Object.freeze(ops || { configuration: spies.port }), lease);
  const mark = h.org.requests.length;
  let error = null;
  try { await pair.run(spec, buildOpts(opts), sealed); } catch (e) { error = e; }
  return { error, sent: h.org.requests.slice(mark), calls: spies.calls };
}
async function ambientBuild(h, spec, opts = {}) {
  const mark = h.org.requests.length;
  await runSdkBuild(spec, buildOpts({ sdk: h.sdk, ...opts }));
  return h.org.requests.slice(mark);
}
const counted = (answer) => { const c = { calls: 0 }; c.carrier = () => { c.calls += 1; return answer(); }; return c; };

// A protected-eligible lease's carrier as the root assembles it (build-root-selected-port.test.js assembledOver): the lease's
// configuration input over one gate run, terminal authority and the hookup of `h`, its view selected through the input once.
function leaseCarrier(h, spec, { request = h.org.request } = {}) {
  const mode = G.explicitMode({ sdk: 'real', managedCreate: true, solution: SOL });
  const client = mode.createClient(h.org.origin, { getToken: () => G.TOKEN, request, sleep: async () => {}, random: () => 0, now: () => 0 });
  const run = mode.runOf(client);
  run.bindManagedCreateStore(h.store);
  const authority = createTerminalAuthority({ postValue: B.postPlannedVariableValue, deleteCode: B.DELETE_CODE });
  authority.bindValueEntrance({ classifierFor: E.classifierFor, acceptValueResult: E.acceptValueResult });
  const pc = h.protectedConfiguration;
  const ready = () => true;
  const counts = { selected: 0, views: [], terminal: 0 };
  const terminal = createTerminalOpener({ port: (l) => { counts.terminal += 1; return authority.port(l); }, ready, store: () => h.store, managed: true, context: { claimValue: (t, a) => h.ctx.claimValue(t, a) } });
  const select = (given) => {
    counts.selected += 1;
    const view = Object.freeze({ port: protectedLeasePort(pc, { spec, dataverse: h.sdk.dataverse, solution: SOL, sdk: h.sdk }, given), preflight: pc.preflight, sweep: pc.sweep, obligations: pc.obligations, publicationHint: pc.publicationHint });
    counts.views.push(view);
    return view;
  };
  const input = createConfigurationInput({ run, view: mode.rootOf(client), ready, provisionOf: (c) => c.sdk, solutionOf: (c) => c.sdk, terminal, protectedContext: () => h.ctx, managed: true, plainCreates: () => assert.fail('a protected lease asks for no plain port'), select });
  // `sdk` and `ports` are the lease's own: the root view's SDK (a transport view, no create bridge) and its configuration port's write
  // scope and edit terminal (the input's own), for a body run over the root lease itself.
  const ports = Object.freeze({ configuration: Object.freeze({ ...portSpies().port, run: input.runC, edits: input.edits }) });
  return { counts, carrier: () => selectedViewOf(input), sdk: mode.rootOf(client).sdk, ports, input };
}

test('the engine body asks a ready plain lease\'s carrier once, even for an App Spec with no configuration; on null it sweeps no protected source and never consults the options\' hookup', async () => {
  const h = await configHarness();
  await savedUnpublishedRule(h);
  for (const spec of [notOptedIn(), notOptedIn({ environmentVariables: [PLAIN_VAR] })]) {
    const c = counted(() => null);
    const options = optionHookup();
    const scoped = scopedPort(h);
    const r = await engineBuild(h, spec, c.carrier, { ops: scoped.ops, opts: { protectedConfiguration: options.hookup } });
    assert.equal(r.error, null, r.error ? r.error.stack : 'no error');
    assert.equal(c.calls, 1, 'the carrier, once');
    assert.deepEqual(options.calls, [], 'the options\' hookup is never consulted');
    assert.deepEqual(scoped.calls, [], 'the terminal passthrough is never called');
  }
  // A plain lease's default create sends the requests the ambient build of the same App Spec sends, through the lease's write scope.
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  const [a, b] = [await configHarness(), await configHarness()];
  const scoped = scopedPort(a);
  const engine = await engineBuild(a, spec, () => null, { ops: scoped.ops });
  assert.equal(engine.error, null, engine.error ? engine.error.stack : 'no error');
  assert.deepEqual(shapeOf(writes(engine.sent)), shapeOf(writes(await ambientBuild(b, spec))));
  assert.equal(writes(engine.sent).filter((r) => isCreate(r) && scoped.inside.has(r)).length, 1, 'its create, inside the lease\'s write scope');
});

test('a carrier\'s refusal stops the engine body unchanged, never read as null: a stale lease (lease-finished) and a protected lease with no store (protected-store-missing)', async () => {
  for (const code of ['lease-finished', 'protected-store-missing']) {
    for (const spec of [notOptedIn(), notOptedIn({ environmentVariables: [PLAIN_VAR] })]) {
      const h = await configHarness();
      const thrown = Object.assign(new Error(code), { code });
      const r = await engineBuild(h, spec, () => { throw thrown; });
      assert.equal(r.error, thrown, 'the carrier\'s own error');
      assert.deepEqual(writes(r.sent), [], 'nothing written');
    }
  }
});

test('debt on a protected-eligible lease stops the engine body before any write through the lease\'s own view: with no runtime the sweep, with a retained declaration and no opt-in the obligation', async () => {
  for (const [spec, code] of [[notOptedIn(), 'managed-settlement-pending'], [notOptedIn({ duplicateDetectionRules: [RULE] }), 'create-identity-opt-in-required']]) {
    const h = await configHarness();
    await savedUnpublishedRule(h);
    const lease = leaseCarrier(h, spec);
    const options = optionHookup();
    const r = await engineBuild(h, spec, lease.carrier, { opts: { protectedConfiguration: options.hookup } });
    assert.equal(r.error && r.error.code, code, r.error ? r.error.stack : 'no error');
    assert.deepEqual(writes(r.sent), [], 'nothing written');
    assert.equal(lease.counts.selected, 1, 'the lease\'s one selection');
    assert.deepEqual(options.calls, [], 'never the options\' hookup');
    assert.deepEqual(r.calls, [], 'never the terminal passthrough');
  }
});

// The default writer on an engine lease is the lease's own (configuration-build.js leaseCreateBridge): its rows are posted through the
// configuration-write child the lease's write scope hands it, its receipt in the build's workspace. Never the bridge an SDK carries (the
// harness's here, protected-config-harness.js attachConfigurationCreateBridge, which only an ambient build attaches), and over an SDK
// with none, as no root lease's has, the same.
test('after a clear sweep a default create on a protected-eligible lease keeps the default writer (stable id, singleton create, durable receipt) and posts through the lease\'s write scope: the ambient build\'s row at the same id, never the SDK\'s bridge or the selected port; without a workspace it refuses before any create', async () => {
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  // The receipt as it stood on disk when the create left: the writer saves it before anything is sent.
  const workspaceDir = makeTempDir('root-configuration-receipt-');
  const receiptFile = path.join(workspaceDir, STATE_FILE);
  const atCreate = [];
  const intercept = (req) => { if (isCreate(req)) atCreate.push(fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')) : null); };
  const [a, b] = [await configHarness({ intercept }), await configHarness()];
  const lease = leaseCarrier(a, spec);
  const scoped = scopedPort(a);
  const engine = await engineBuild(a, spec, lease.carrier, { ops: scoped.ops, opts: { workspaceDir } });
  assert.equal(engine.error, null, engine.error ? engine.error.stack : 'no error');
  assert.equal(lease.counts.selected, 1);
  assert.deepEqual(engine.calls, [], 'never the terminal passthrough');
  assert.deepEqual(shapeOf(writes(engine.sent)), shapeOf(writes(await ambientBuild(b, spec))), 'the default writer\'s requests');
  assert.deepEqual(writes(engine.sent).filter(isCreate).map((r) => scoped.inside.has(r)), [true], 'one create, through the lease\'s write scope');
  assert.deepEqual(idsOf(a), idsOf(b), 'the stable id the ambient build gives the same App Spec, as sent');
  assert.equal(atCreate.length, 1, 'one create');
  assert.deepEqual(atCreate[0] && atCreate[0].units.map((u) => u.root.id), idsOf(a), 'its receipt was durable in the build\'s workspace before the create left');
  assert.deepEqual(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).units, [], 'and is closed once the row is proved');
  assert.equal(fs.existsSync(path.join(configurationCreateBridgeOf(a.sdk).workspaceDir, STATE_FILE)), false, 'nothing in the SDK\'s bridge\'s workspace');
  const again = await engineBuild(a, spec, leaseCarrier(a, spec).carrier, { ops: scopedPort(a).ops, opts: { workspaceDir } });
  assert.equal(again.error, null, again.error ? again.error.stack : 'no error');
  assert.deepEqual(writes(again.sent).filter((r) => /environmentvariable/i.test(r.path)), [], 'a second build creates nothing');
  assert.equal(atCreate.length, 1);
  // An SDK the build made without the default writer's bridge: the same create, through the lease, at the same id.
  const c = await configHarness();
  const httpClient = createAzHttpClient(c.org.origin, { getToken: () => 'test-token-0123456789abcdef', request: c.org.request, sleep: async () => {} });
  const bare = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('root-configuration-bare-')), instanceUrl: c.org.origin, httpClient, solutionUniqueName: SOL });
  await bare.initWorkspace();
  const bareScoped = scopedPort(c, httpClient);
  const plain = await engineBuild(c, spec, leaseCarrier(c, spec).carrier, { sdk: bare, ops: bareScoped.ops });
  assert.equal(plain.error, null, plain.error ? plain.error.stack : 'no error');
  assert.deepEqual(writes(plain.sent).filter(isCreate).map((r) => bareScoped.inside.has(r)), [true], 'through the lease\'s write scope');
  assert.deepEqual(idsOf(c), idsOf(b), 'at the same id');
  // No durable workspace for the receipt in the build's opts (the SDK's bridge's is not one): the create stops, nothing is created.
  // The build's apply locks still need a folder: without `workspaceDir` they go to `<appDir>/.maker-workspace`, and `appDir`
  // defaults to the process's cwd (the plugin folder under the runner), so give it a throwaway app folder of its own.
  const d = await configHarness();
  const refused = await engineBuild(d, spec, leaseCarrier(d, spec).carrier, { ops: scopedPort(d).ops, opts: { workspaceDir: undefined, appDir: makeTempDir('root-configuration-refused-app-') } });
  assert.equal(refused.error && refused.error.code, 'configuration-create-shape-refused', refused.error ? refused.error.stack : 'no error');
  assert.deepEqual(writes(refused.sent).filter(isCreate), [], 'nothing created');
});

// Over the root lease itself (gate-pairs' explicit stack, assembled as build-root-leases.js assembles one): its SDK is a transport view
// with no bridge, and its write scope opens the configuration-write child, whose client sends a mutation once.
test('over a root lease\'s own SDK and write scope a default create is the ambient build\'s row at the same id, posted once through the lease\'s configuration-write child: a lost answer is never sent again', async () => {
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  const b = await configHarness();
  await ambientBuild(b, spec);
  for (const lost of [false, true]) {
    let drop = lost;
    const a = await configHarness({ intercept: (req) => (drop && isCreate(req) ? ((drop = false), { statusCode: 503, body: {} }) : undefined) });
    const lease = leaseCarrier(a, spec);
    const r = await engineBuild(a, spec, lease.carrier, { sdk: lease.sdk, ops: lease.ports });
    assert.equal(writes(r.sent).filter(isCreate).length, 1, `lost ${lost}: one send`);
    if (lost) {
      assert.ok(r.error, 'a lost answer stops the build');
    } else {
      assert.equal(r.error, null, r.error ? r.error.stack : 'no error');
      assert.deepEqual(idsOf(a), idsOf(b), 'at the same id');
    }
  }
});

// Without the opt-in, a protected-eligible lease's create stays the default writer's even though the lease carries a working
// creation entrance: after a clear sweep it posts through the lease's own write scope with its durable receipt, and neither the
// lease's `creates` entrance nor its terminal port is ever used (so no terminal allocator, set or protected driver is reached).
test('without the opt-in, a create on a protected-eligible lease after a clear sweep keeps the default writer and its durable receipt: the lease\'s creation entrance is never called and its terminal never opened', async () => {
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  const workspaceDir = makeTempDir('root-configuration-debt-only-');
  const receiptFile = path.join(workspaceDir, STATE_FILE);
  const atCreate = [];
  const intercept = (req) => { if (isCreate(req)) atCreate.push(fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')) : null); };
  const h = await configHarness({ intercept });
  const lease = leaseCarrier(h, spec);
  let entered = 0;
  const creates = Object.freeze({ run: (...args) => { entered += 1; return lease.input.creates.run(...args); } });
  const ops = Object.freeze({ configuration: Object.freeze({ ...lease.ports.configuration, creates }) });
  const r = await engineBuild(h, spec, lease.carrier, { sdk: lease.sdk, ops, opts: { workspaceDir } });
  assert.equal(r.error, null, r.error ? r.error.stack : 'no error');
  assert.equal(lease.counts.selected, 1, 'the lease\'s one selection');
  assert.equal(entered, 0, 'the lease\'s creation entrance is never called');
  assert.equal(lease.counts.terminal, 0, 'its terminal port is never opened');
  assert.equal(writes(r.sent).filter(isCreate).length, 1, 'one create');
  assert.deepEqual(atCreate.map((s) => s && s.units.map((u) => u.root.id)), [idsOf(h)], 'its receipt durable before the create left');
  assert.deepEqual(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).units, [], 'and closed once the row is proved');
});

// The lease writer's own send is never repeated: a post that rejects after it left (a socket reset, as the raw client would surface
// it) stops the build pending with that one send, and a write scope that refuses before handing over its child sends nothing — the
// writer has already sealed the row as dispatched, so that too is pending, never re-sent (recovery completes it by hand).
test('a lease create whose post rejects is sent once and left pending; a write scope that refuses before its child is used sends nothing and is pending too', async () => {
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  const h = await configHarness();
  const posts = [];
  // A client (it has get, so the send-once scope can view it) whose every post is reset.
  const reset = { get: () => assert.fail('nothing is read through the child'), post: (url) => { posts.push(url); return Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })); } };
  const r = await engineBuild(h, spec, () => null, { ops: scopedPort(h, reset).ops });
  assert.equal(r.error && r.error.code, 'configuration-create-pending', r.error ? r.error.stack : 'no error');
  assert.equal(posts.length, 1, 'one send');
  assert.deepEqual(writes(r.sent).filter(isCreate), [], 'nothing reached the org');
  const g = await configHarness();
  const refusing = { configuration: Object.freeze({ ...portSpies().port, run: async () => { throw Object.assign(new Error('a configuration scope is refused'), { code: 'GATE_SCOPE_REFUSED' }); } }) };
  const unsent = await engineBuild(g, spec, () => null, { ops: refusing });
  assert.equal(unsent.error && unsent.error.code, 'configuration-create-pending', unsent.error ? unsent.error.stack : 'no error');
  assert.deepEqual(writes(unsent.sent), [], 'nothing sent');
});
// An opted-in body's new row is handed to the lease's creation entrance (configuration-body-creates.js), whose protected driver enters
// the selected port's own operation and its one set: the port's identity, planning and IDs, never a second port or the options' hookup.
// The selected port run without that operation's opener (configuration-protected-sets.js) still refuses unsent.
const header = (r, name) => Object.entries(r.headers || {}).filter(([k]) => k.toLowerCase() === name.toLowerCase()).map(([, v]) => v);
test('an opted-in App Spec on a protected-eligible lease creates through the lease\'s creation entrance into its selected port: one entrance call, one POST in the solution, committed at the port\'s ID', async () => {
  const spec = configSpec({ customApis: [], environmentVariables: [PLAIN_VAR] });
  const h = await configHarness();
  const lease = leaseCarrier(h, spec);
  const options = optionHookup();
  const entered = [];
  const creates = Object.freeze({ run: (desc, work) => { entered.push(desc); return lease.input.creates.run(desc, work); } });
  const ops = Object.freeze({ configuration: Object.freeze({ ...lease.ports.configuration, creates }) });
  const engine = await engineBuild(h, spec, lease.carrier, { sdk: lease.sdk, ops, opts: { protectedConfiguration: options.hookup } });
  assert.equal(engine.error, null, engine.error ? engine.error.stack : 'no error');
  assert.deepEqual(entered.map((d) => [d.kind, d.key]), [['environmentVariable', 'contoso_plain']], 'one create, handed to the lease\'s entrance');
  const posts = writes(engine.sent);
  assert.deepEqual(posts.map((r) => [r.method, r.path.split('?')[0]]), [['POST', '/environmentvariabledefinitions']], 'one write, the create');
  assert.deepEqual(header(posts[0], 'MSCRM.SolutionUniqueName'), [SOL], 'in the lease\'s solution');
  const group = h.store.readGroup('environmentVariable', 'contoso_plain');
  assert.equal(group.pending, null);
  assert.ok(group.committed, 'committed');
  assert.deepEqual(idsOf(h), [group.committed.root.id], 'at the port\'s derived ID');
  assert.equal(lease.counts.selected, 1);
  assert.deepEqual(options.calls, [], 'no port from the options\' hookup');
  assert.deepEqual(engine.calls, [], 'never the terminal passthrough');
});

test('the selected port run without its operation\'s opener refuses a create unsent (create-port-set-unsupported)', async () => {
  const spec = configSpec({ customApis: [], environmentVariables: [PLAIN_VAR] });
  const h = await configHarness();
  const view = leaseCarrier(h, spec).carrier();
  const mark = h.org.requests.length;
  let ran = 0;
  const e = await failure(view.port.run({ kind: 'environmentVariable', key: 'contoso_plain', identity: {} }, async () => { ran += 1; }));
  assert.equal(e && e.code, 'create-port-set-unsupported', e ? e.stack : 'no error');
  assert.equal(ran, 0, 'the work never ran');
  assert.deepEqual(writes(h.org.requests.slice(mark)), [], 'nothing sent');
});
// The body's creation adapter (configuration-body-creates.js) over a stand-in entrance that hands the work whatever pair it is given.
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const never = async () => { throw new Error('the work ran'); };
const unsentRefused = (e) => e && e.code === 'continuation-refused' && e[GATE_REFUSAL] && e[GATE_REFUSAL].sentBefore === 0;
test('the body\'s creation adapter calls its entrance once with the create\'s own descriptor and hands the work the terminal\'s exact pair; a missing grant or writer is refused unsent before the work runs, no writer getter run', async () => {
  const { bindBodyCreates, bodyCreatesOf } = require('../../../../../../plugins/model-apps/scripts/host/configuration-body-creates.js');
  const result = Object.freeze({ outcome: 'created', id: 'id-1', childIds: {}, result: {} });
  const grant = Object.freeze({}), writer = Object.freeze({ push: () => {} });
  let getter = 0;
  const accessor = Object.defineProperty({}, 'push', { get: () => { getter += 1; return () => {}; } });
  for (const [g, w, ok] of [[grant, writer, true], [undefined, writer], [null, writer], [grant, undefined], [grant, {}], [grant, { push: 1 }], [grant, accessor], [grant, Object.create(writer)]]) {
    const ctx = {};
    const calls = [];
    let worked = null;
    bindBodyCreates(ctx, { run(desc, work) { calls.push({ receiver: this, desc }); return work({ id: 'id-1' }, g, w).then(() => ({ result, settled: 'done' })); } });
    const desc = Object.freeze({ kind: 'customApi', key: 'contoso_calc', identity: {}, childKeys: [] });
    const answer = await bodyCreatesOf(ctx).run(desc, async (...args) => { worked = args; }).then((a) => a, (e) => e);
    assert.equal(calls.length, 1, 'the entrance, once');
    assert.equal(calls[0].desc, desc, 'the create\'s own descriptor');
    if (ok) {
      assert.equal(answer, result, 'the protected driver\'s own answer');
      assert.deepEqual(worked, [{ id: 'id-1' }, g, w]);
      assert.equal(worked[1], g);
      assert.equal(worked[2], w);
    } else {
      assert.ok(unsentRefused(answer), String(answer && answer.stack));
      assert.equal(worked, null, 'the work never ran');
    }
  }
  assert.equal(getter, 0, 'no writer getter was run');
  const ctx = {};
  bindBodyCreates(ctx, Object.freeze({ run: async () => ({ result, settled: 'nothing' }) }));
  assert.equal((await failure(bodyCreatesOf(ctx).run({}, never))).code, 'create-outcome-unknown', 'an envelope not settled done is never created');
  assert.throws(() => bindBodyCreates(ctx, { run: async () => {} }), TypeError, 'bound once');
  assert.equal(bodyCreatesOf({}), null, 'a context that is no protected body');
});

test('an opted-in body on a selected view handed no creation entrance refuses its create unsent: never the selected port, the default writer or another port', async () => {
  const spec = configSpec({ customApis: [], environmentVariables: [PLAIN_VAR] });
  const h = await configHarness();
  const lease = leaseCarrier(h, spec);
  const { createEngineConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
  const mark = h.org.requests.length;
  const runtime = createEngineConfigurationRuntime({ spec, sdk: lease.sdk, opts: {}, appUniqueName: 'contoso_configured' }, lease.carrier(), { write: lease.input.runC, edits: lease.input.edits });
  await runtime.preflight();
  const { outcome } = await runtime.apply('data-model');
  assert.deepEqual(outcome.refused.map((f) => [f.kind, f.key, f.code]), [['environmentVariable', 'contoso_Plain', 'CREATE_REFUSED']], 'refused');
  assert.deepEqual(outcome.unknown, [], 'nothing unknown: nothing was sent');
  assert.deepEqual(writes(h.org.requests.slice(mark)), [], 'nothing sent');
  assert.equal(lease.counts.terminal, 0, 'no terminal opened');
  assert.equal(h.store.readGroup('environmentVariable', 'contoso_plain').pending, null, 'no attempt begun');
});
// A create refused unsent by the lease's own gate (the adapter's or the terminal's `continuation-refused`, marked by the gate with nothing
// sent before it) is reported refused, CREATE_REFUSED, with that cause; a refusal without the gate's mark, or one marked as following a
// send, names none; and a refusal once the work ran stays unknown. The maker's halt text names the cause beside the code. The entrances below stand in for a terminal: `writerless` hands the
// work its grant and no writer, as a terminal that lost its writer would.
test('a create the lease\'s gate refuses unsent is reported refused with its cause; an unmarked or after-a-send refusal names none; one after the work ran stays unknown', async () => {
  const spec = configSpec({ customApis: [], environmentVariables: [PLAIN_VAR] });
  const { createEngineConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
  const refusal = (mark) => Object.defineProperties(Object.assign(new Error('refused'), { code: 'continuation-refused' }), mark ? { [GATE_REFUSAL]: { value: Object.freeze(mark) } } : {});
  const ids = { id: '00000000-0000-0000-0000-0000000000a1' };
  const cases = [
    ['no entrance', undefined, ['refused', 'CREATE_REFUSED', 'continuation-refused']],
    ['writerless', (desc, work) => work(ids, Object.freeze({}), undefined), ['refused', 'CREATE_REFUSED', 'continuation-refused']],
    ['unmarked', async () => { throw refusal(null); }, ['refused', 'CREATE_REFUSED', undefined]],
    ['after a send', async () => { throw refusal({ sentBefore: 1 }); }, ['refused', 'CREATE_REFUSED', undefined]],
    ['after the work ran', async (desc, work) => { await work(ids, Object.freeze({}), Object.freeze({ push: () => { throw new Error('no push'); } })).catch(() => {}); throw refusal({ sentBefore: 0 }); }, ['unknown', 'create-outcome-unknown', undefined]],
  ];
  for (const [what, run, [bucket, code, cause]] of cases) {
    const h = await configHarness();
    const lease = leaseCarrier(h, spec);
    const mark = h.org.requests.length;
    const runtime = createEngineConfigurationRuntime({ spec, sdk: lease.sdk, opts: {}, appUniqueName: 'contoso_configured' }, lease.carrier(), { write: lease.input.runC, edits: lease.input.edits, ...(run && { creates: Object.freeze({ run }) }) });
    await runtime.preflight();
    const { outcome, halt } = await runtime.apply('data-model');
    assert.deepEqual(outcome[bucket].map((f) => [f.kind, f.key, f.code, f.cause]), [['environmentVariable', 'contoso_Plain', code, cause]], what);
    assert.equal(halt.message.includes(`environmentVariable contoso_Plain (${code})${cause ? ` (refused before it was sent: ${cause})` : ''}`), true, `${what}: ${halt.message}`);
    assert.equal(halt.message.includes('refused before it was sent'), Boolean(cause), `${what}: the maker's text names the cause only when there is one`);
    assert.equal(outcome.refused.length + outcome.unknown.length, 1, `${what}: one line`);
    assert.deepEqual(writes(h.org.requests.slice(mark)), [], `${what}: nothing sent`);
    assert.equal(h.store.readGroup('environmentVariable', 'contoso_plain').pending, null, `${what}: no attempt begun`);
  }
  // Only a refused create's checked cause is printed: an unknown line's cause, or one not shaped as a code, is not.
  const { configurationHaltMessage } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  for (const item of [{ code: 'create-outcome-unknown', cause: 'continuation-refused' }, { code: 'CREATE_REFUSED', cause: 'the service said: no' }]) {
    assert.equal(configurationHaltMessage([{ kind: 'environmentVariable', key: 'contoso_Plain', ...item }]), `1 configuration item not completed: environmentVariable contoso_Plain (${item.code})`);
  }
});
test('a halt line reads an item\'s cause only on a CREATE_REFUSED line, and any other line reads its item exactly as before a cause existed', () => {
  const { configurationHaltMessage } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const reads = (item) => {
    const got = [];
    configurationHaltMessage([new Proxy({ kind: 'environmentVariable', key: 'contoso_Plain', ...item }, { get: (o, k) => { got.push(String(k)); return o[k]; } })]);
    return got.filter((k) => !k.startsWith('Symbol('));
  };
  // Today's route halts with these codes; the line reads kind, key and code for its text, authorize, then the code twice for the
  // hints (create-refused?, create-value-refused?), the reads the route probe recorded before the cause was carried.
  for (const code of ['create-outcome-unknown', 'DESTRUCTIVE_CHANGE_UNAUTHORIZED', 'ENVIRONMENT_VARIABLE_VALUE_MISSING']) {
    assert.deepEqual(reads({ code, cause: 'continuation-refused' }), ['kind', 'key', 'code', 'authorize', 'code', 'code'], code);
  }
  assert.equal(reads({ code: 'CREATE_REFUSED', cause: 'continuation-refused' }).includes('cause'), true, 'a CREATE_REFUSED line reads its cause');
});
// On the engine route the root hands the build its own ordinary allocator as `opts.creates` (the theme set, field-security profiles,
// form page embeds). The configuration writer over a lease never reads it, nor asks whether it could stand in for the configuration
// kinds' own port: on a lease its creates are the selected port's (`stable-v1`) or the lease's default writer, decided by the lease,
// never by what the options hold. Each case runs twice: `opts.creates` as a getter that throws, and as a port the configuration kinds
// would accept (it protects all four and resolves), every member recorded.
function optionsCreates(over) {
  const reads = [];
  const record = (name, answer) => (...args) => { reads.push(name); if (answer === undefined) throw new Error(`the options' port ${name} was called`); return answer; };
  const acceptable = Object.freeze({ run: record('run'), resolve: record('resolve'), protects: record('protects', true) });
  return {
    reads,
    variants: [
      ['a throwing getter', Object.defineProperty({ ...over }, 'creates', { enumerable: true, get: record('getter') })],
      ['an acceptable port', { ...over, creates: acceptable }],
    ],
  };
}
async function leaseRuntime(spec, sdk, opts, view, scope) {
  const { createConfigurationRuntime, createEngineConfigurationRuntime } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
  // A plain lease's carrier answers literal null, which the body hands the runtime as it is (carriedConfiguration).
  const parts = { spec, sdk, opts, appUniqueName: 'contoso_configured' };
  const runtime = view === null ? createConfigurationRuntime(parts, null, scope) : createEngineConfigurationRuntime(parts, view, scope);
  await runtime.preflight();
  const result = await runtime.apply('data-model');
  runtime.throwIfIncomplete(result);
  return result;
}
test('the configuration writer on a lease never reads the build\'s `opts.creates`: a plain lease\'s default create keeps its receipt and the lease\'s write scope, a debt-only lease still sweeps, an opted-in one creates through its selected port\'s entrance', async () => {
  const plain = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  // A plain lease: the default writer, its receipt durable in the lease build's workspace and language before its POST left through the lease's scope.
  const plainOpts = optionsCreates();
  for (const [what, base] of plainOpts.variants) {
    const workspaceDir = makeTempDir('root-configuration-options-');
    const receiptFile = path.join(workspaceDir, STATE_FILE);
    const atCreate = [];
    const h = await configHarness({ intercept: (req) => { if (isCreate(req)) atCreate.push(fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')) : null); } });
    const scoped = scopedPort(h);
    const C = scoped.ops.configuration;
    const mark = h.org.requests.length;
    const opts = Object.defineProperties(base, { workspaceDir: { value: workspaceDir, enumerable: true }, preResolvedLanguageCode: { value: 1033, enumerable: true } });
    const err = await failure(leaseRuntime(plain, h.sdk, opts, null, { write: C.run, edits: C.edits, creates: C.creates }));
    assert.equal(err, null, `${what}: ${err && err.stack}`);
    assert.deepEqual(writes(h.org.requests.slice(mark)).filter(isCreate).map((r) => scoped.inside.has(r)), [true], `${what}: one create, through the lease's write scope`);
    assert.deepEqual(atCreate.map((s) => s && [s.authoringLanguageCode, s.units.map((u) => u.root.id)]), [[1033, idsOf(h)]], `${what}: its receipt durable first`);
    assert.deepEqual(scoped.calls, [], `${what}: never the lease's creation entrance`);
  }
  assert.deepEqual(plainOpts.reads, [], 'a plain lease never read the options\' port');
  // A debt-only lease: the lease's own sweep still stops the build before any write.
  const debtOpts = optionsCreates();
  for (const [what, opts] of debtOpts.variants) {
    const h = await configHarness();
    await savedUnpublishedRule(h);
    const spec = notOptedIn();
    const lease = leaseCarrier(h, spec);
    const C = lease.ports.configuration;
    const mark = h.org.requests.length;
    const err = await failure(leaseRuntime(spec, lease.sdk, opts, lease.carrier(), { write: C.run, edits: C.edits, creates: C.creates }));
    assert.equal(err && err.code, 'managed-settlement-pending', `${what}: ${err && err.stack}`);
    assert.deepEqual(writes(h.org.requests.slice(mark)), [], `${what}: nothing written`);
  }
  assert.deepEqual(debtOpts.reads, [], 'a debt-only lease never read the options\' port');
  // An opted-in lease: the selected port plans, and its create is handed to the lease's creation entrance once.
  const optedOpts = optionsCreates();
  for (const [what, opts] of optedOpts.variants) {
    const spec = configSpec({ customApis: [], environmentVariables: [PLAIN_VAR] });
    const h = await configHarness();
    const lease = leaseCarrier(h, spec);
    const entered = [];
    const creates = Object.freeze({ run: (desc, work) => { entered.push(desc.key); return lease.input.creates.run(desc, work); } });
    const mark = h.org.requests.length;
    const err = await failure(leaseRuntime(spec, lease.sdk, opts, lease.carrier(), { write: lease.input.runC, edits: lease.input.edits, creates }));
    assert.equal(err, null, `${what}: ${err && err.stack}`);
    assert.deepEqual(entered, ['contoso_plain'], `${what}: through the lease's entrance`);
    assert.deepEqual(writes(h.org.requests.slice(mark)).map((r) => header(r, 'MSCRM.SolutionUniqueName')), [[SOL]], `${what}: one POST, in the solution`);
    assert.ok(h.store.readGroup('environmentVariable', 'contoso_plain').committed, `${what}: committed`);
  }
  assert.deepEqual(optedOpts.reads, [], 'an opted-in lease never read the options\' port');
});test('an engine body hands its lease\'s write scope and edit terminal to the configuration runtime: an edit and every other configuration write leave through them, nothing through the ambient scope alone', async () => {
  const h = await configHarness();
  await ambientBuild(h, notOptedIn({ customApis: [API] }));
  // The lease's port with recording entrances: `run` is a write scope (it runs its function in the ambient scope, handing it the
  // configuration-write child, as the root's does) and `edits.run` an edit terminal (it hands the pusher a writer that pushes the artifact, answering `{ result }`). Every
  // request sent while one of them runs is noted, so a write the runtime made outside them shows as a request not noted.
  const calls = [];
  const inside = new Set();
  const within = async (name, fn) => {
    calls.push(name);
    const mark = h.org.requests.length;
    try { return await fn(); } finally { for (const r of h.org.requests.slice(mark)) inside.add(r); }
  };
  const refused = (name) => () => { calls.push(name); throw new Error(`${name} was called`); };
  const port = Object.freeze({
    run: (fn) => within('run', () => writeThroughChild({ dataverse: h.sdk.dataverse.httpClient }, fn)), claimValue: refused('claimValue'), valueWrite: refused('valueWrite'),
    creates: Object.freeze({ run: refused('creates.run') }),
    edits: Object.freeze({ run: (grant, through) => within(`edits.run ${grant.kind} ${grant.key}`, () => through({ push: () => h.sdk.pushArtifact(grant.kind, grant.id) }, grant).then((result) => ({ result }))) }),
  });
  const r = await engineBuild(h, notOptedIn({ customApis: [{ ...API, description: 'Adds two numbers' }] }), () => null, { ops: { configuration: port } });
  assert.equal(r.error, null, r.error ? r.error.stack : 'no error');
  assert.deepEqual(calls.filter((c) => c.startsWith('edits.run')), ['edits.run customApi contoso_calc'], 'the edit, through the lease\'s edit terminal');
  assert.ok(calls.includes('run'), 'the other configuration writes, in the lease\'s write scope');
  assert.ok(writes(r.sent).length > 0);
  assert.deepEqual(shapeOf(writes(r.sent).filter((s) => !inside.has(s))), [], 'no write left outside the lease\'s scope and terminal');
});

test('the carried answer is checked at the boundary, on the no-runtime sweep too: anything but null or a frozen plain object of exactly the five data members refuses configuration-view-incomplete, nothing of it run', async () => {
  const h = await configHarness();
  let ran = 0;
  const fn = () => { ran += 1; return { halts: [] }; };
  const good = () => ({ port: {}, preflight: fn, sweep: fn, obligations: fn, publicationHint: fn });
  const { sweep, ...partial } = good();
  const answers = [undefined, false, 0, '', Promise.resolve(null), good(), Object.seal(good()), Object.freeze(partial), Object.freeze({ ...good(), extra: fn }),
    Object.freeze(Object.defineProperty(good(), 'sweep', { get() { ran += 1; return fn; }, enumerable: true })),
    Object.freeze({ ...good(), port: null }), Object.freeze({ ...good(), port: fn }), Object.freeze({ ...good(), sweep: 'sweep' }), Object.freeze(Object.assign(Object.create({}), good())),
    // An extra member keyed by a symbol is still an extra member (counted over every own key, not only string names), and a view
    // without Object.prototype is no plain object.
    Object.freeze(Object.assign(good(), { [Symbol('x')]: fn })), Object.freeze(Object.assign(Object.create(null), good()))];
  for (const spec of [notOptedIn(), notOptedIn({ environmentVariables: [PLAIN_VAR] })]) {
    for (const [i, answer] of answers.entries()) {
      const r = await engineBuild(h, spec, () => answer);
      assert.equal(r.error && r.error.code, 'configuration-view-incomplete', `answer ${i}: ${r.error && r.error.stack}`);
      assert.deepEqual(writes(r.sent), [], `answer ${i}: nothing written`);
    }
  }
  assert.equal(ran, 0, 'no getter, sweep or member of a refused answer ran');
});

test('an engine body without its carrier or its configuration port is a wiring error, refused before anything is written', async () => {
  const h = await configHarness();
  const run = (fn) => fn();
  const bare = await engineBuild(h, notOptedIn(), undefined);
  assert.equal(bare.error && bare.error.code, 'build-ops-refused', 'a lease that carries nothing is refused by the entry, before the body');
  assert.deepEqual(writes(bare.sent), []);
  const ports = [{ edits: { run } }, { run: 'run', edits: { run } }, { run }, { run, edits: null }, { run, edits: {} }];
  for (const [carrier, ops] of [[{ workspaces: () => {} }, undefined], [() => null, {}], ...ports.map((configuration) => [() => null, { configuration }])]) {
    const r = await engineBuild(h, notOptedIn(), carrier, { ops });
    assert.equal(r.error && r.error.code, 'configuration-carrier-missing', r.error ? r.error.stack : 'no error');
    assert.deepEqual(writes(r.sent), []);
  }
});

// The lease's creation entrance is a required scope entrance too: checked with the carrier, by own data members only (no getter run
// to obtain one), before the carrier or any entrance is called.
test('a configuration port whose creation entrance is missing or not an own data member refuses configuration-carrier-missing before the carrier or any entrance runs', async () => {
  const h = await configHarness();
  let ran = 0;
  const run = () => { ran += 1; };
  const edits = Object.freeze({ run });
  const getter = (o, k, v) => Object.defineProperty(o, k, { get() { ran += 1; return v; }, enumerable: true });
  const ports = [{ run, edits }, { run, edits, creates: null }, { run, edits, creates: {} }, { run, edits, creates: { run: 'run' } },
    getter({ run, edits }, 'creates', Object.freeze({ run })), { run, edits, creates: getter({}, 'run', run) }, { run, edits, creates: Object.create({ run }) },
    getter({ edits, creates: Object.freeze({ run }) }, 'run', run), getter({ run, creates: Object.freeze({ run }) }, 'edits', edits)];
  for (const [i, configuration] of ports.entries()) {
    const c = counted(() => null);
    const r = await engineBuild(h, notOptedIn({ environmentVariables: [PLAIN_VAR] }), c.carrier, { ops: { configuration } });
    assert.equal(r.error && r.error.code, 'configuration-carrier-missing', `port ${i}: ${r.error ? r.error.stack : 'no error'}`);
    assert.equal(c.calls, 0, `port ${i}: the carrier is not asked`);
    assert.deepEqual(writes(r.sent), [], `port ${i}: nothing written`);
  }
  assert.equal(ran, 0, 'no getter or entrance ran');
});

test('the carried scope is the lease\'s write scope, edit terminal and a frozen creation entrance over the lease\'s own, the view taken once', () => {
  const seen = [];
  const creates = Object.freeze({ run(desc, work) { seen.push([this, desc, work]); return 'answered'; }, resolve: () => {} });
  const port = Object.freeze({ run: () => {}, edits: Object.freeze({ run: () => {} }), creates });
  let asked = 0;
  const bound = Object.freeze({ configurationView() { asked += 1; assert.equal(this, bound, 'asked on the carrier'); return null; } });
  const { view, scope } = carriedConfiguration(bound, Object.freeze({ configuration: port }));
  assert.equal(view, null);
  assert.equal(asked, 1, 'the view, once');
  assert.deepEqual(Reflect.ownKeys(scope), ['write', 'edits', 'creates']);
  assert.equal(scope.write, port.run);
  assert.equal(scope.edits, port.edits);
  assert.notEqual(scope.creates, creates, 'not the port\'s own object');
  assert.ok(Object.isFrozen(scope.creates));
  assert.deepEqual(Reflect.ownKeys(scope.creates), ['run']);
  const desc = {}, work = () => {};
  assert.equal(scope.creates.run(desc, work), 'answered');
  assert.deepEqual(seen, [[creates, desc, work]], 'the lease\'s entrance, on its own receiver, with what it was handed');
});

// The SDK writes the runtime sends itself over a root lease (a solution's version; reused below for a found item's membership add
// and for a create no default writer makes): each leaves once, through the configuration-write child the lease's write scope hands
// it, never on the lease's SDK (bound to the lease's own view, which retries) nor the ambient client. `how` is 'lost' (a 503 answer),
// 'reset' (a post that rejects after it left, the raw client's socket reset), 'refused' (a write scope that refuses before its child)
// or 'childless' (the lease's own scope, its child withheld from the write: refused unsent, never sent another way).
const LEASE_SDK_WRITES = {
  version: {
    spec: () => { const s = notOptedIn(); return { ...s, solution: { ...s.solution, uniqueName: SOL, version: '1.1.0.0' } }; },
    is: (r) => r.method === 'PATCH' && /^\/solutions\(/.test(r.path),
    ambient: ['setSolutionVersion'],
    unknown: /solutionVersion ContosoSol \(CONFIGURATION_WRITE_UNKNOWN\)/,
    refused: /solutionVersion ContosoSol \(GATE_SCOPE_REFUSED\)/,
  },
  // An item the ambient build made, its solution membership then lost: the build only adds it to the solution.
  membership: {
    spec: () => notOptedIn({ environmentVariables: [PLAIN_VAR] }),
    before: async (h, spec) => { await ambientBuild(h, spec); h.org.sets.get('solutioncomponents').clear(); },
    is: (r) => r.method === 'POST' && /^\/AddSolutionComponent$/.test(r.path),
    ambient: ['addSolutionComponent'],
    unknown: /environmentVariable contoso_Plain \(SOLUTION_MEMBERSHIP_UNKNOWN\)/,
    refused: /environmentVariable contoso_Plain \(GATE_SCOPE_REFUSED\)/,
  },
  // A new row, while the lease's own create port (sealed by the root beside its SDKs, handed to the body as `opts.creates`) is one the
  // configuration kinds would accept (it protects every kind and resolves): over a lease the body's `opts.creates` is never read, so the
  // lease's default writer creates the row, never a writerless push through that port.
  create: {
    spec: () => notOptedIn({ environmentVariables: [PLAIN_VAR] }),
    creates: Object.freeze({ run: () => { throw new Error('the lease\'s create port ran'); }, resolve: async () => ({ state: 'absent' }), protects: () => true, identityFor: () => null }),
    is: (r) => r.method === 'POST' && /^\/environmentvariabledefinitions(\?|$)/.test(r.path),
    ambient: [],
    unknown: /environmentVariable contoso_Plain \(configuration-create-pending\)/,
    refused: /environmentVariable contoso_Plain \(configuration-create-pending\)/,
  },
};
// A gate's refusal before its scope opened, marked as the gate marks one (engine/gates/refusal-count.js): nothing of it was sent.
const unsentRefusal = () => Object.defineProperty(Object.assign(new Error('a configuration scope is refused'), { code: 'GATE_SCOPE_REFUSED' }), Symbol.for('power-platform-skills.gate-refusal'), { value: Object.freeze({ sentBefore: 0 }) });
async function leaseSdkWrite(name, how, opts = c => c.opts) {
  const c = LEASE_SDK_WRITES[name];
  const spec = c.spec();
  let armed = false;
  const h = await configHarness({ intercept: (req) => (armed && how === 'lost' && c.is(req) ? ((armed = false), { statusCode: 503, body: {} }) : undefined) });
  if (c.before) await c.before(h, spec);
  const ambient = [];
  for (const m of [...c.ambient, 'pushArtifact']) { const f = h.sdk[m]; h.sdk[m] = (...a) => { ambient.push(m); return f.apply(h.sdk, a); }; }
  const raw = h.sdk.dataverse.httpClient;
  for (const m of ['post', 'patch', 'delete']) { const f = raw[m]; raw[m] = (...a) => { ambient.push(`httpClient.${m}`); return f.apply(raw, a); }; }
  const reset = [];
  const request = (req) => {
    const r = { method: req.method, path: decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d+/, '') };
    if (armed && how === 'reset' && c.is(r)) { reset.push(r); return Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })); }
    return h.org.request(req);
  };
  const lease = leaseCarrier(h, spec, { request });
  const refusing = Object.freeze({ configuration: Object.freeze({ ...lease.ports.configuration, run: async () => { throw unsentRefusal(); } }) });
  const childless = Object.freeze({ configuration: Object.freeze({ ...lease.ports.configuration, run: (fn) => lease.ports.configuration.run(() => fn()) }) });
  armed = true;
  const r = await engineBuild(h, spec, lease.carrier, { sdk: lease.sdk, ops: { refused: refusing, childless }[how] || lease.ports, opts: opts(c), ...(c.creates ? { creates: c.creates } : {}) });
  return { ...r, sends: writes(r.sent).filter(c.is).length + reset.length, ambient };
}

async function sentOnceOverLease(name) {
  for (const how of ['lost', 'reset', 'refused', 'childless']) {
    const r = await leaseSdkWrite(name, how);
    const unsent = how === 'refused' || how === 'childless';
    assert.equal(r.sends, unsent ? 0 : 1, `${how}: ${r.error ? r.error.stack : 'no error'}`);
    assert.ok(r.error, `${how}: the build stops`);
    assert.match(String(r.error.message), LEASE_SDK_WRITES[name][unsent ? 'refused' : 'unknown'], `${how}: ${r.error.stack}`);
    assert.deepEqual(r.ambient, [], `${how}: never the ambient client`);
  }
}

test('over a root lease the solution\'s version is set once through the lease\'s configuration-write child: a lost answer or a rejected post is never sent again, a refused scope sends nothing, the ambient client is never used', () => sentOnceOverLease('version'));
test('over a root lease a found item\'s solution membership is added once through the lease\'s configuration-write child: never sent again, nothing on a refused scope, never the ambient client', () => sentOnceOverLease('membership'));
test('over a root lease a caller\'s creation port that hands its work no writer is refused at the engine entry: nothing is sent, through the lease or the ambient client', async () => {
  // A pass-through port, which hands its work no writer (host/creates-passthrough.js): the runtime would push the row itself.
  const r = await leaseSdkWrite('create', 'lost', () => ({ creates: createPassthroughCreates() }));
  assert.equal(r.error && r.error.code, 'build-ops-refused', r.error ? r.error.stack : 'no error');
  assert.match(String(r.error.message), /creates is the root's/);
  assert.deepEqual(r.sent, [], 'nothing sent');
  assert.deepEqual(r.ambient, []);
});

// The command's per-attempt options as the engine deps hand them to the body (engine-build-deps.js runBuild, withoutRootOwned): the
// app workspace and the authoring language (build-model-app.js) are the lease receipt's own, and the command's plain creation port
// (handed for the ambient route) never stands in for the lease's writer. The receipt records the language itself: a build that lost it
// would save and resume under none alike, so a resume alone could not tell.
test('the command\'s options reach a lease\'s default create: its receipt in the command\'s workspace under its authoring language, resumed under that language and refused under another; a dry run creates nothing and saves no receipt', async () => {
  const { withoutRootOwned } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const spec = notOptedIn({ environmentVariables: [PLAIN_VAR] });
  const workspaceDir = makeTempDir('root-configuration-command-');
  const receiptFile = path.join(workspaceDir, STATE_FILE);
  // A port the configuration kinds would accept (configuration-build.js takes such an `opts.creates` in place of its default writer).
  const port = { run: createPassthroughCreates().run, resolve: async () => ({ state: 'absent' }), protects: () => true, identityFor: () => null };
  const h = await configHarness();
  const command = (over = {}) => withoutRootOwned(buildOpts({ env: h.org.origin, workspaceDir, preResolvedLanguageCode: 1033, creates: port, ...over }));
  const dry = scopedPort(h);
  const plan = await engineBuild(h, spec, () => null, { ops: dry.ops, opts: command({ apply: false }) });
  assert.equal(plan.error, null, plan.error ? plan.error.stack : 'no error');
  assert.deepEqual(writes(plan.sent), [], 'a dry run sends no write');
  assert.equal(dry.inside.size, 0, 'nor opens the lease\'s write scope');
  assert.equal(fs.existsSync(receiptFile), false, 'nor saves a receipt');
  // A post that rejects after it left keeps the receipt open (the lease create test above), so the next build reads it as saved.
  const posts = [];
  // A client (it has get, so the send-once scope can view it) whose every post is reset.
  const reset = { get: () => assert.fail('nothing is read through the child'), post: (url) => { posts.push(url); return Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })); } };
  const first = await engineBuild(h, spec, () => null, { ops: scopedPort(h, reset).ops, opts: command() });
  assert.equal(first.error && first.error.code, 'configuration-create-pending', first.error ? first.error.stack : 'no error');
  assert.equal(posts.length, 1, 'the lease\'s writer sent the create, not the command\'s port');
  assert.deepEqual(writes(first.sent).filter(isCreate), [], 'nothing reached the org beside it');
  const saved = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  assert.equal(saved.authoringLanguageCode, 1033, 'the receipt is saved under the command\'s authoring language');
  assert.equal(saved.units.length, 1);
  const again = await engineBuild(h, spec, () => null, { ops: scopedPort(h, reset).ops, opts: command() });
  assert.equal(again.error && again.error.code, 'configuration-create-pending', 'resumed under the same language, the saved unit is still pending, never a mismatch');
  const other = await engineBuild(h, spec, () => null, { ops: scopedPort(h, reset).ops, opts: command({ preResolvedLanguageCode: 1036 }) });
  assert.equal(other.error && other.error.code, 'configuration-create-context-mismatch', 'under another language it is refused');
  assert.equal(posts.length, 1, 'neither sent anything');
});
test('over a root lease a new row is the default writer\'s, whatever create port the lease seals, pushed once through the lease\'s configuration-write child: never sent again, nothing on a refused scope, never the ambient client', () => sentOnceOverLease('create'));
