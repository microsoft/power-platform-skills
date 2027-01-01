'use strict'; // @test area=build layer=entry kind=behaviour
// The build host is chosen once per invocation, at the entrance of runBuildCommand (engine/build/host-select.js buildHostOf): an omitted host
// is the engine host for an apply without a push preview and the plan host for a plan or a preview, a given one must be the engine host by
// identity, and the engine host is told what EngineInput says and nothing an earlier host was handed (a captured transport, a runner, an
// HTTP client factory). The engine identity a test drives in place of the production one is a test-loader fixture
// (helpers/build-command-harness.js `modules`), never a second host the command accepts.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder: folderFor, command, settle } = require('../helpers/build-command-harness.js');
const { engineBuildHost } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-host.js');
const { declaredFeatureOn } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { entriesOver, ROOT_OWNED_OPTS } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { engineHostOver, refusingSocket } = require('../helpers/engine-host-fixture.js');
const { baselinePath } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const fs = require('node:fs');

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Host Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
};

const inputFor = (folder, extra = {}) => ({
  env: 'https://contoso.crm.dynamics.com', spec: JSON.parse(JSON.stringify(SPEC)), languageCode: undefined, changedOnly: false,
  workspaceDir: folder.workspaceDir, acknowledgeQuarantined: undefined, opts: { apply: true, appDir: folder.appDir, workspaceDir: folder.workspaceDir }, ...extra,
});

test('a host that is not the frozen engine host by identity is refused at the entrance, before the auth check', async () => {
  const lookalikes = [
    ['a frozen object with the engine host\'s make', Object.freeze({ make: engineBuildHost.make })],
    ['a copy of the engine host', { ...engineBuildHost }],
    ['undefined, given', undefined], ['null', null], ['false', false], ['0', 0], ['an empty string', ''],
  ];
  for (const [what, host] of lookalikes) {
    const run = command(folderFor(SPEC));
    await assert.rejects(run.cli.exports.runBuildCommand(inputFor(folderFor(SPEC), { host })), { code: 'build-host-refused' }, what);
    assert.deepStrictEqual(run.calls, [], `${what}: nothing ran`);
  }
});

// The modules a test replaces at the build's entry, each given as a getter that logs when the command requires it, into the same log as the
// sign-in and language doubles: the order in which a maker's run loads them, and how often.
const BINDING = './host/workspace-binding.js';
const VERIFIER = './verify-model-app.js';
const ENTRY_LOADED = [BINDING, VERIFIER, './host/maker-sdk.js'];
function tracedEntry(log, { failing } = {}) {
  const sdk = { initWorkspace: async () => {}, findArtifact: async () => null, queryRecords: async () => [] };
  const stand = { './host/maker-sdk.js': { createNodeWorkspaceStorage: (dir) => ({ dir }), createMakerSdk: () => { log.push('sdk'); return sdk; } } };
  const modules = {};
  for (const id of ENTRY_LOADED) {
    Object.defineProperty(modules, id, { enumerable: true, get() {
      log.push(`load ${id}`);
      if (id === failing) throw new Error(`${id} could not be loaded`);
      return stand[id] || require(require('node:path').join(PLUGIN_ROOT, 'scripts', id));
    } });
  }
  return { modules, auth: () => { log.push('auth'); return { ok: true }; }, language: () => { log.push('language'); return 1033; } };
}

test('the binding module loads once, with the command and before sign-in, and no verifier; the maker SDK loads once, after the language read, and the entry makes no SDK of its own', async () => {
  const log = [];
  const run = command(folderFor(SPEC), tracedEntry(log));
  assert.deepStrictEqual(log, [`load ${BINDING}`], 'loaded with the command');
  assert.deepStrictEqual(await settle(run), { exitCode: 0 });
  // The legacy-copy check takes the maker SDK as it reaches it, after sign-in and the language read; the engine host makes the run's SDKs
  // over its own lease, so the entry's maker SDK constructs none.
  assert.deepStrictEqual(log, [`load ${BINDING}`, 'auth', 'language', 'load ./host/maker-sdk.js'],
    'nothing loaded a second time as the host is made; the maker SDK only after sign-in and the language read');
});

// The verify command used to load with every build. It loads now only for one that can verify - asked to, or with pages, which are verified without being
// asked - and as that run begins: met at the verify itself, a module that cannot be loaded would be told of a build already applied, without pages as a warning.
const withPage = { ...JSON.parse(JSON.stringify(SPEC)), pages: [{ key: 'overview', name: 'Overview Page', purpose: 'A page.', dataSources: [], source: { kind: 'tsx', codeFile: 'OverviewPage.tsx' } }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [{ page: 'overview', title: 'Overview' }] }] }] } };
const verifyingFolder = (spec) => { const folder = folderFor(spec); fs.writeFileSync(require('node:path').join(folder.appDir, 'OverviewPage.tsx'), 'export default function OverviewPage() { return null; }\n'); return folder; };
for (const [what, spec, argv] of [['asked to verify', SPEC, ['--verify']], ['whose pages are verified', withPage, []]]) {
  test(`a build ${what} loads the verifier once, as its run begins and before sign-in`, async () => {
    const log = [];
    await settle(command(verifyingFolder(spec), { ...tracedEntry(log), argv }));
    assert.deepStrictEqual(log.slice(0, 4), [`load ${BINDING}`, `load ${VERIFIER}`, 'auth', 'language']);
    assert.equal(log.filter((l) => l === `load ${VERIFIER}`).length, 1);
  });

  test(`a build ${what} that cannot load the verifier stops before sign-in, the language read and any SDK`, async () => {
    const log = [];
    const run = command(verifyingFolder(spec), { ...tracedEntry(log, { failing: VERIFIER }), argv });
    assert.deepStrictEqual(log, [`load ${BINDING}`], 'not asked for as the command loads');
    const { thrown, heldThen } = await settle(run);
    assert.match(thrown.message, /^scripts\/verify-model-app\.js, or a file it needs, cannot be loaded \(\.\/verify-model-app\.js could not be loaded\): this build verifies what it deploys, so it was not run\./);
    assert.match(thrown.cause.message, /could not be loaded$/, 'the loader\'s own error is kept');
    assert.equal(heldThen, false, 'the build lease was let go');
    assert.deepStrictEqual([log, run.calls], [[`load ${BINDING}`, `load ${VERIFIER}`], []], 'nothing ran after it');
  });
}

test('a build that does not verify never asks for the verifier, so one that cannot be loaded does not stop it', async () => {
  for (const [what, spec, argv] of [['no pages', SPEC, []], ['pages, in a stage that builds none', withPage, ['--stage', 'data']]]) {
    const log = [];
    const run = command(verifyingFolder(spec), { ...tracedEntry(log, { failing: VERIFIER }), argv });
    const out = await settle(run);
    assert.ok(run.calls.includes('auth') && run.calls.includes('engine'), `${what}: it built: ${JSON.stringify([out, run.calls, run.printed.payload])}`);
    assert.ok(!log.includes(`load ${VERIFIER}`), what);
  }
});

test('a workspace-binding module that cannot be loaded stops the command as it loads: no sign-in, no language read', () => {
  const log = [];
  assert.throws(() => command(folderFor(SPEC), tracedEntry(log, { failing: './host/workspace-binding.js' })), /workspace-binding\.js could not be loaded/);
  assert.deepStrictEqual(log.filter((l) => !l.startsWith('load ')), [], 'neither sign-in nor the language read ran');
});

// These load with the command too (each a require at the entry's top): one an installation cannot load stops an apply as the
// command loads, before it signs in, reads the language or makes an SDK.
const LOADED_WITH_THE_COMMAND = ['./host/engine-build-deps.js', './host/configuration-artifacts.js', './host/configuration-transport.js',
  '../engine/features/web-resources/web-resource-reconcile.js', '../engine/support/hash.js'];
for (const id of LOADED_WITH_THE_COMMAND) {
  test(`an apply that cannot load ${id} stops before sign-in, the language read and any SDK`, async () => {
    const log = [];
    const entry = tracedEntry(log);
    Object.defineProperty(entry.modules, id, { enumerable: true, get() { log.push(`load ${id}`); throw new Error(`${id} could not be loaded`); } });
    let outcome;
    try { outcome = await settle(command(folderFor(SPEC), entry)); } catch (err) { outcome = { thrown: String(err && err.message) }; }
    assert.ok(outcome.thrown !== undefined || outcome.exitCode !== 0, JSON.stringify(outcome));
    assert.ok(log.includes(`load ${id}`), 'the module was asked for (control)');
    assert.deepStrictEqual(log.filter((l) => !l.startsWith('load ')), [], 'no sign-in, no language read, no SDK');
  });
}

test('the real engine host loaded over a test socket is not the engine host: a caller that hands it in is refused before the auth check, and nothing is made or sent', async () => {
  const { socket, counted } = refusingSocket();
  const fixture = engineHostOver(socket);
  const folder = folderFor(SPEC);
  const run = command(folder);
  await assert.rejects(run.cli.exports.runBuildCommand(inputFor(folder, { host: fixture.host })), { code: 'build-host-refused' });
  assert.deepStrictEqual(run.calls, [], 'no auth check, no language read, no SDK');
  assert.deepStrictEqual({ required: fixture.log.required, parts: fixture.log.parts.length, connections: counted.connections }, { required: [], parts: 0, connections: 0 });
});

test('the engine host is made once with a frozen EngineInput: the entry pair\'s sealer, the reserved roles, the gates and the bootstrap reads, and none of what an earlier host was handed', async () => {
  const got = [];
  const fixture = Object.freeze({ make: async (input) => { got.push(input); throw Object.assign(new Error('fixture stop'), { code: 'fixture-stop' }); } });
  const folder = folderFor(SPEC);
  const run = command(folder, { modules: { './host/engine-build-host.js': { engineBuildHost: fixture } } });
  await assert.rejects(run.cli.exports.runBuildCommand(inputFor(folder, { host: fixture })), { code: 'fixture-stop' });
  assert.strictEqual(got.length, 1);
  const [input] = got;
  assert.ok(Object.isFrozen(input) && Object.isFrozen(input.roles) && Object.isFrozen(input.bootstrap));
  assert.deepStrictEqual({ route: input.route, apply: input.apply, previewPush: input.previewPush, persistent: input.persistent, workflow: input.workflow, managed: input.managed, authoringLanguageCode: input.authoringLanguageCode },
    { route: 'engine', apply: true, previewPush: false, persistent: true, workflow: declaredFeatureOn('rules') || declaredFeatureOn('bpf') ? 'deferred' : 'off', managed: false, authoringLanguageCode: 1033 });
  assert.deepStrictEqual(input.roles, { commandState: false, translationExport: false, connectivity: false });
  assert.strictEqual(typeof input.seal, 'function');
  assert.strictEqual(typeof input.bootstrap.whoAmI, 'function');
  assert.strictEqual(typeof input.bootstrap.provisionedLanguages, 'function');
  assert.strictEqual(input.throttle && typeof input.throttle, 'object');
  for (const earlier of ['captured', 'transport', 'runner', 'createHttpClient', 'predicates']) assert.ok(!(earlier in input), earlier);
  assert.deepStrictEqual(run.calls, ['auth', 'language'], 'the entry makes no SDK of its own');
});

// The validated adopt / retire tokens and deployment bindings reach the engine as an owned snapshot: frozen arrays and frozen binding
// entries copied as the input is made, so nothing the command still holds (its options, their Sets and Maps, the parse's error list) is
// reachable from the engine, and a later change to any of them is not seen.
test('the engine input carries the configuration carrier, a snapshot of the validated tokens and bindings, and nothing else new', async () => {
  const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const got = [];
  const fixture = Object.freeze({ make: async (input) => { got.push(input); throw Object.assign(new Error('fixture stop'), { code: 'fixture-stop' }); } });
  const folder = folderFor(SPEC);
  const bindings = readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_Url', Value: 'https://contoso.example' }], ConnectionReferences: [{ LogicalName: 'contoso_Sql', ConnectionId: 'c1' }] });
  const approvals = new Set(['adopt:envvar:contoso_url']);
  const retirements = new Set(['retire:envvar:contoso_old']);
  const run = command(folder, { modules: { './host/engine-build-host.js': { engineBuildHost: fixture } } });
  const input0 = inputFor(folder, { host: fixture });
  const opts = { ...input0.opts, configurationApprovals: approvals, configurationRetirements: retirements, configurationBindings: bindings };
  await assert.rejects(run.cli.exports.runBuildCommand({ ...input0, opts }), { code: 'fixture-stop' });
  const [input] = got;
  assert.deepStrictEqual(Object.keys(input), ['route', 'env', 'spec', 'workspaceDir', 'authoringLanguageCode', 'throttle', 'persistent', 'apply', 'previewPush', 'roles', 'workflow', 'managed', 'seal', 'bootstrap', 'configuration', 'getToken']);
  const { configuration } = input;
  assert.deepStrictEqual(Object.keys(configuration), ['approvals', 'retirements', 'bindings']);
  assert.deepStrictEqual(configuration, {
    approvals: ['adopt:envvar:contoso_url'], retirements: ['retire:envvar:contoso_old'],
    bindings: { environmentVariables: [['contoso_url', { value: 'https://contoso.example' }]], connectionReferences: [['contoso_sql', { connectionId: 'c1' }]] },
  });
  const reached = new Set();
  const walk = (v) => {
    if (v === null || typeof v !== 'object' || reached.has(v)) return;
    reached.add(v);
    assert.ok(Object.isFrozen(v) && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype), 'only frozen plain objects and arrays');
    for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(configuration);
  for (const held of [opts, approvals, retirements, bindings, bindings.environmentVariables, bindings.connectionReferences, bindings.errors, bindings.environmentVariables.get('contoso_url')]) assert.ok(!reached.has(held), 'nothing the command holds is reachable');
  approvals.add('adopt:envvar:late'); bindings.environmentVariables.get('contoso_url').value = 'changed'; bindings.connectionReferences.set('contoso_late', { connectionId: 'c2' });
  assert.deepStrictEqual(configuration.approvals, ['adopt:envvar:contoso_url']);
  assert.deepStrictEqual(configuration.bindings.environmentVariables, [['contoso_url', { value: 'https://contoso.example' }]]);
  assert.deepStrictEqual(configuration.bindings.connectionReferences, [['contoso_sql', { connectionId: 'c1' }]]);

  // No options given: empty token arrays and no bindings.
  got.length = 0;
  const bare = command(folderFor(SPEC), { modules: { './host/engine-build-host.js': { engineBuildHost: fixture } } });
  await assert.rejects(bare.cli.exports.runBuildCommand(inputFor(folderFor(SPEC), { host: fixture })), { code: 'fixture-stop' });
  assert.deepStrictEqual(got[0].configuration, { approvals: [], retirements: [], bindings: null });

});

test('deployment bindings without their two lookups are refused typed as the engine input is made, before the engine host is called', async () => {
  const got = [];
  const fixture = Object.freeze({ make: async (input) => { got.push(input); throw Object.assign(new Error('fixture stop'), { code: 'fixture-stop' }); } });
  for (const configurationBindings of [{ errors: [] }, { environmentVariables: new Map(), connectionReferences: [] }]) {
    const folder = folderFor(SPEC);
    const run = command(folder, { modules: { './host/engine-build-host.js': { engineBuildHost: fixture } } });
    const input = inputFor(folder, { host: fixture });
    await assert.rejects(run.cli.exports.runBuildCommand({ ...input, opts: { ...input.opts, configurationBindings } }), { code: 'build-host-refused' });
  }
  assert.deepStrictEqual(got, []);
});

// A build over a root is one its deps hand an end (`complete`, engine-build-deps.js): the root owns the connections and the barrier.
test('over a root the build makes no connections reader and no publication barrier of its own; a build over no root still does', async () => {
  for (const [what, rooted, expectBarrier] of [['no root', false, true], ['a root', true, false]]) {
    const folder = folderFor(SPEC);
    const run = command(folder, { apply: false });
    let seen = null;
    const deps = { log: () => {}, warn: () => {}, runBuild: async (s, o) => { seen = o; return { ok: true, dryRun: true, created: {} }; }, ...(rooted ? { complete: async ({ r }) => r } : {}) };
    await run.cli.exports.buildModelApp(JSON.parse(JSON.stringify(SPEC)), { apply: false, env: 'https://contoso.crm.dynamics.com', appDir: folder.appDir, workspaceDir: folder.workspaceDir }, deps);
    assert.strictEqual(Boolean(seen && seen.publicationBarrier), expectBarrier, `${what}: barrier`);
    assert.strictEqual(typeof (seen && seen.connections), expectBarrier ? 'function' : 'undefined', `${what}: connections`);
  }
});

test('the binding store is latched once, as it opens on the first attempt, however many attempts run; groups handed in are never latched', async () => {
  const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  for (const injected of [false, true]) {
    const groups = { store: undefined, sentinel: true };
    let opened = 0;
    const latched = [];
    const folder = folderFor(SPEC);
    const run = command(folder, { modules: { './host/sdk-build.js': { ...realSdkBuild, openBuildBindingGroups: () => { opened += 1; return groups; } } } });
    let attempts = 0;
    const deps = {
      log: () => {}, warn: () => {}, latchBindingGroups: (g) => latched.push(g), ...(injected ? { bindingGroups: groups } : {}),
      runBuild: async () => { attempts += 1; if (attempts === 1) throw new realSdkBuild.BuildHalt('service unavailable', { phase: 'data-model', statusCode: 503, retry: 'service' }); return { ok: true, dryRun: false, created: {} }; },
    };
    await run.cli.exports.buildModelApp(JSON.parse(JSON.stringify(SPEC)), { apply: true, maxRetries: 1, retryDelayMs: 0, checkCollisions: false, env: 'https://contoso.crm.dynamics.com', appDir: folder.appDir, workspaceDir: folder.workspaceDir }, deps);
    assert.strictEqual(attempts, 2, 'the transient halt was retried (control)');
    assert.strictEqual(opened, injected ? 0 : 1);
    assert.deepStrictEqual(latched, injected ? [] : [groups], injected ? 'handed-in groups are not latched' : 'latched once, with the groups that opened');
  }
});

// A stand-in for the run's write root, loaded through the test loader: each withAttempt opens a lease of its own (its SDKs, readers and page
// backends distinct objects, kept in `leases`) whose operations the invocation's own entry pair sealed (EngineInput.seal), and records its kind and
// every read its provision SDK makes (answered by `rows(kind, entity)`, else none); `settle` (the root's end) records how the run ended and runs
// the Before it is handed in a post lease, answering `end(outcome)` or an ended root; settleOuter records the outcome it was handed and whether
// the baseline existed yet, then hands it to `settle` when one is given.
function fixtureEngineHost(log, { leases = [], settle, end, rows = () => [], isolate = true } = {}) {
  return Object.freeze({ make: async (input) => {
    const withAttempt = async (kind, work) => {
      let state = 'ready';
      const sdk = Object.freeze({ name: 'lease sdk', kind });
      const provisionSdk = Object.freeze({ name: 'lease provision', kind, queryRecords: async (entity) => { log.push(`${kind} reads ${entity}`); return rows(kind, entity); } });
      const backends = [];
      const lease = Object.freeze({
        ops: input.seal(Object.freeze({ kind }), { state: () => state, sdk, provisionSdk, creates: leaseCreates, bound: {} }), sdk, provisionSdk,
        isolatedReader: isolate ? Object.freeze({ reader: 'isolated', kind }) : undefined, commandStateClient: Object.freeze({ reader: 'command state', kind }),
        genpage: async () => { log.push('genpage'); const backend = Object.freeze({ enumerateEnv: async () => ({ ok: true, pages: [] }), dispose: async () => { log.push('genpage disposed'); } }); backends.push(backend); return backend; },
      });
      leases.push({ kind, lease, backends });
      log.push(kind);
      try { return await work(lease); } finally { state = 'finished-ok'; }
    };
    return Object.freeze({
    route: 'engine', folderNote: null, connections: undefined, publicationBarrier: undefined, runBuild: undefined,
    latchBindingGroups: () => log.push('latch'),
    withAttempt,
    settle: async (outcome, before) => {
      log.push(`end ${outcome.thrown ? 'thrown' : 'returned'}`);
      if (before) await withAttempt('post', before);
      return end ? end(outcome) : { status: 'ok', error: null, cleanup: [] };
    },
    settleOuter: async (outcome) => {
      log.push(`settle ${outcome.thrown ? 'thrown' : 'returned'}, baseline ${fs.existsSync(baselinePath(input.workspaceDir)) ? 'written' : 'absent'}`);
      if (settle) return settle(outcome);
      if (outcome.thrown) throw outcome.thrown.error;
      return outcome.r;
    },
  }); } });
}

// The backend an attempt's body is handed is the lease's (`leased`), every member the same, but frozen and its own object: its dispose()
// is the attempt's one disposal of the lease's, so asking it once more after the attempt disposed of it disposes of nothing again.
async function handedOver(handed, leased, disposalsOf, what) {
  assert.notStrictEqual(handed, leased, `${what}: a backend of its own`);
  assert.ok(Object.isFrozen(handed), `${what}: frozen`);
  assert.deepStrictEqual(Reflect.ownKeys(handed), Reflect.ownKeys(leased), `${what}: every member of the lease's backend, and no other`);
  for (const key of Reflect.ownKeys(leased)) if (key !== 'dispose') assert.strictEqual(handed[key], leased[key], `${what}: ${String(key)} is the lease's`);
  const before = disposalsOf();
  await handed.dispose();
  assert.strictEqual(disposalsOf(), before, `${what}: its dispose() is the attempt's one disposal, already made`);
}
const PAGE_SPEC = { ...JSON.parse(JSON.stringify(SPEC)), pages: [{ key: 'overview', name: 'Overview Page', purpose: 'A page.', dataSources: [], source: { kind: 'tsx', codeFile: 'OverviewPage.tsx' } }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [{ page: 'overview', title: 'Overview' }] }] }] } };

// The build command over a fixture engine host whose body is the entry pair's: `fails` makes the body refuse (a halt that is not retried);
// `modules` adds test-loader modules; the collision check is left on, as a maker's apply has it. The old two-argument runner (sdk-build.js runSdkBuild), which no route takes, only logs that it ran.
function engineCommand(log, spec, { fails = false, work, leases, settle, end, rows, changedOnly = false, openJournal, modules = {}, host = fixtureEngineHost(log, { leases, settle, end, rows }) } = {}) {
  const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const bodies = [];
  const body = async (s, o, ops) => {
    bodies.push({ o, ops });
    if (typeof fails === 'function') fails(o);
    if (fails) throw new realSdkBuild.BuildHalt('refused', { phase: 'data-model', statusCode: 400 });
    return work ? work(o, bodies.length) : { ok: true, dryRun: false, created: {} };
  };
  const folder = folderFor(spec);
  if (spec.pages) fs.writeFileSync(require('node:path').join(folder.appDir, 'OverviewPage.tsx'), 'export default function OverviewPage() { return null; }\n');
  const run = command(folder, { openJournal, modules: {
    './host/sdk-build.js': { ...realSdkBuild, openApplyEntry: entriesOver(body).createEngineEntry, runSdkBuild: async () => { log.push('old runner'); return { ok: true, dryRun: false, created: {} }; } },
    './host/engine-build-host.js': { engineBuildHost: host },
    ...modules,
  } });
  const input = inputFor(folder, { host, changedOnly, spec: JSON.parse(JSON.stringify(spec)), opts: { apply: true, maxRetries: 0, appDir: folder.appDir, workspaceDir: folder.workspaceDir } });
  return { run, input, bodies, folder };
}

test('on the engine route the collision discovery and each attempt run in attempt leases over the operations this invocation\'s pair sealed, with the lease\'s page backend, disposed however the attempt ends; the page verify runs in a post lease over its readers; the root ends before the baseline is written', async () => {
  const realVerify = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  const verifySpecModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  for (const [what, spec, fails] of [['no pages', SPEC, false], ['a page', PAGE_SPEC, false], ['a refused build', SPEC, true], ['a refused page build', PAGE_SPEC, true]]) {
    const log = [];
    const leases = [];
    const readers = [];
    const verified = [];
    const { run, input, bodies, folder } = engineCommand(log, spec, { fails, leases, modules: {
      './verify-model-app.js': { ...realVerify, readerFor: (provision, app, o) => { const reader = Object.freeze({ reader: 'for verify' }); readers.push({ provision, o, reader }); return reader; } },
      './host/verify-spec.js': { ...verifySpecModule, verifySpec: async (s, reader) => { verified.push(reader); return { ok: true, checks: [], missing: [] }; } },
    } });
    if (fails) await assert.rejects(run.cli.exports.runBuildCommand(input), /refused/, what);
    else { const out = await run.cli.exports.runBuildCommand(input); assert.strictEqual(out.ok, true, `${what}: ${String(JSON.stringify(out.payload)).slice(0, 600)} ${JSON.stringify(log)}`); }
    const pages = spec === PAGE_SPEC;
    const pageBackend = pages ? ['genpage', 'genpage disposed'] : [];
    assert.deepStrictEqual(log, [
      'attempt', 'attempt reads solution', 'attempt reads appmodule',
      // Every attempt that may work pages gets the lease's page backend: an existing app's pages phase runs even with no page declared.
      'latch', 'attempt', 'genpage', 'genpage disposed',
      ...(pages && !fails ? ['post', ...pageBackend] : []),
      `end ${fails ? 'thrown' : 'returned'}`, `settle ${fails ? 'thrown' : 'returned'}, baseline absent`,
    ], what);
    assert.deepStrictEqual(leases.map((l) => l.kind), ['attempt', 'attempt', ...(pages && !fails ? ['post'] : [])], `${what}: one lease for the discovery, one per attempt, one for the verify`);
    assert.strictEqual(bodies.length, 1, what);
    const [{ o, ops }] = bodies;
    const attempt = leases[1];
    assert.deepStrictEqual(ops, { kind: 'attempt' }, `${what}: the body got the lease's operations`);
    assert.strictEqual(o.sdk, attempt.lease.sdk, `${what}: the SDK is the attempt lease's, from the sealed record`);
    assert.strictEqual(o.commandStateClient, attempt.lease.commandStateClient, `${what}: the command rows are read and written through the attempt lease's client`);
    await handedOver(o.genpage, attempt.backends[0], () => log.filter((l) => l === 'genpage disposed').length, what);
    assert.strictEqual(o.creates, leaseCreates, `${what}: the create port is the attempt lease's, from the sealed record`);
    for (const key of ROOT_OWNED_OPTS.filter((k) => !['sdk', 'provisionSdk', 'creates'].includes(k))) assert.ok(!(key in o), `${what}: ${key} is the root's`);
    if (pages && !fails) {
      const post = leases[2];
      assert.strictEqual(readers.length, 1, what);
      const [{ provision, o: ro, reader }] = readers;
      assert.strictEqual(provision, post.lease.provisionSdk, `${what}: the verify reads over the post lease's provision SDK`);
      assert.strictEqual(ro.isolatedReader, post.lease.isolatedReader, `${what}: and its isolated reader`);
      assert.strictEqual(ro.commandStateClient, post.lease.commandStateClient, `${what}: and its command-state client`);
      assert.strictEqual(ro.themeRunFor(post.lease.provisionSdk), undefined, `${what}: a post lease has no theme port, so its theme check is handed no run`);
      assert.strictEqual(ro.genpage, post.backends[0], `${what}: and its page backend`);
      assert.deepStrictEqual(verified, [reader], `${what}: the verify ran over that reader`);
    } else assert.deepStrictEqual(readers, [], what);
    assert.strictEqual(fs.existsSync(baselinePath(folder.workspaceDir)), !fails, `${what}: the baseline is written after the end, and only on success`);
    assert.deepStrictEqual(run.calls.filter((c) => c === 'sdk' || c === 'engine'), [], `${what}: no SDK of the command's own, no old runner`);
  }
});

test('the host is read from the input once: a getter that answers another host later is never asked again, and only the host it first answered is made', async () => {
  for (const first of ['engine', 'a look-alike']) {
    const log = [];
    let made = 0;
    const fixture = fixtureEngineHost(log);
    const engine = Object.freeze({ make: async (i) => { made += 1; return fixture.make(i); } });
    const lookalike = Object.freeze({ make: engine.make });
    const { run, input } = engineCommand(log, SPEC, { host: engine });
    let reads = 0;
    const answers = first === 'engine' ? [engine, lookalike] : [lookalike, engine];
    Object.defineProperty(input, 'host', { enumerable: true, get: () => answers[Math.min(reads++, 1)] });
    const out = await run.cli.exports.runBuildCommand(input).then((r) => r, (e) => e);
    assert.strictEqual(first === 'engine' ? out.ok : out.code, first === 'engine' ? true : 'build-host-refused', first);
    assert.strictEqual(reads, 1, `${first}: read once`);
    assert.strictEqual(made, first === 'engine' ? 1 : 0, `${first}: only the admitted host is made`);
    assert.ok(!run.calls.includes('sdk'), `${first}: no SDK of the command's own`);
    assert.ok(!log.includes('old runner'), `${first}: and no old runner`);
  }
});

test('the root a host made is ended once, whatever stops the run after it is made, and the caller sees the error that stopped it', async () => {
  const primary = new Error('the journal could not be opened');
  const secondary = new Error('the root could not be ended');
  const cases = [
    ['the journal fails after the root is made', { openJournal: () => { throw primary; } }, (e) => e === primary, 'settle thrown, baseline absent'],
    ['the build fails and ending fails too', { fails: true, settle: () => { throw secondary; } },
      (e) => /refused/.test(e.message) && e.settleFailure === secondary && !Object.keys(e).includes('settleFailure'), 'settle thrown, baseline absent'],
    ['the build succeeds and ending fails', { settle: () => { throw secondary; } }, (e) => e === secondary, 'settle returned, baseline absent'],
  ];
  for (const [what, options, seen, ended] of cases) {
    const log = [];
    const { run, input } = engineCommand(log, SPEC, options);
    await assert.rejects(run.cli.exports.runBuildCommand(input), seen, what);
    assert.deepStrictEqual(log.filter((l) => l.startsWith('settle')), [ended], `${what}: ended once`);
  }
});

test('on the engine route an attempt reads and writes command rows only through its lease\'s client: a lease with none hands the body none, whatever the command held', async () => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const held = Object.freeze({ client: 'the command\'s' });
  for (const client of [Object.freeze({ client: 'the lease\'s' }), undefined]) {
    const lease = Object.freeze({ ops: {}, provisionSdk: {}, commandStateClient: client, genpage: async () => Object.freeze({ dispose: async () => ({}) }) });
    const built = Object.freeze({ connections: undefined, withAttempt: async (kind, work) => work(lease) });
    const handed = [];
    const deps = engineBuildDeps(built, async (s, o) => { handed.push(o); return 'done'; }, { spec: {}, opts: { checkCollisions: false }, verifyOver: async () => {}, disposed: () => {} });
    await deps.runBuild({}, { commandStateClient: held });
    assert.strictEqual(handed[0].commandStateClient, client);
  }
});

test('a page backend whose disposal fails after its work failed leaves the work\'s error in place, carrying the disposal failure; after a success the disposal failure is the error', async () => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  for (const which of ['an attempt', 'the verify']) {
    for (const workFails of [true, false]) {
      const primary = new Error('the work failed');
      const secondary = new Error('the page backend could not be disposed');
      const lease = Object.freeze({ ops: {}, provisionSdk: {}, genpage: async () => Object.freeze({ dispose: async () => { throw secondary; } }) });
      const built = Object.freeze({ connections: undefined, withAttempt: async (kind, work) => work(lease) });
      const work = async () => { if (workFails) throw primary; return 'done'; };
      const deps = engineBuildDeps(built, work, { spec: { pages: [{ key: 'overview' }] }, opts: { checkCollisions: false }, verifyOver: work, disposed: () => {} });
      await assert.rejects(which === 'the verify' ? deps.verify({}, {}) : deps.runBuild({}, {}),
        (e) => (workFails ? e === primary && e.disposeFailure === secondary && !Object.keys(e).includes('disposeFailure') : e === secondary), `${which}, work ${workFails ? 'failed' : 'succeeded'}`);
    }
  }
});

// An attempt's page backend is handed to its body to dispose of where its pages phase ends; the attempt's own disposal is then the backstop for
// a body that never did (a failure before the pages phase, a skipped one). `leftOver` is each backend's answer; `refuse` makes its disposal reject.
function pageLeases(log, { leftOver = () => ({ left: [] }), refuse } = {}) {
  let n = 0;
  return Object.freeze({ connections: undefined, withAttempt: async (kind, work) => {
    n += 1;
    const which = `${kind} ${n}`;
    const backend = Object.freeze({ dispose: async () => { log.push(`${which} disposed`); if (refuse) throw refuse; return leftOver(which); } });
    return work(Object.freeze({ ops: {}, provisionSdk: {}, genpage: async () => backend }));
  } });
}

test('on the engine route an attempt\'s body disposes of its page backend where its pages phase ends: what it left is reported then, once, and the attempt does not dispose of it again; a body that never did has it disposed at the attempt\'s end', async () => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const log = [];
  const built = pageLeases(log, { leftOver: (which) => ({ left: which === 'attempt 1' ? ['genpage-1'] : [] }) });
  const later = new Error('a later phase failed');
  const body = async (s, o) => {
    if (log.length) return 'done';
    log.push(`answered ${JSON.stringify(await o.genpage.dispose())}`);
    log.push('the body goes on');
    throw later;
  };
  const deps = engineBuildDeps(built, body, { spec: { pages: [{ key: 'overview' }] }, opts: { checkCollisions: false }, verifyOver: async () => {}, disposed: (left) => log.push(`reported ${JSON.stringify(left)}`) });
  await assert.rejects(deps.runBuild({}, {}), (e) => e === later && e.disposeFailure === undefined);
  assert.strictEqual(await deps.runBuild({}, {}), 'done');
  assert.deepStrictEqual(log, [
    'attempt 1 disposed', 'reported {"left":["genpage-1"]}', 'answered {"left":["genpage-1"]}', 'the body goes on',
    'attempt 2 disposed', 'reported {"left":[]}',
  ]);
});

test('on the engine route a page backend whose disposal the body saw fail is not asked again by its attempt: the body\'s error stands — the disposal failure itself, or a halt that carries it — and nothing is reported twice', async (t) => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const { keepPrimary } = require('../../../../../../plugins/model-apps/scripts/host/keep-primary.js');
  const lines = [];
  t.mock.method(process.stderr, 'write', (chunk) => { lines.push(String(chunk)); return true; });
  for (const halted of [false, true]) {
    const log = [];
    const failure = new Error('the page backend could not be disposed');
    const halt = new Error('the pages phase halted');
    const body = async (s, o) => {
      const seen = await o.genpage.dispose().then(() => undefined, (e) => e);
      if (!halted) throw seen;
      throw keepPrimary(halt, 'disposeFailure', seen);
    };
    const deps = engineBuildDeps(pageLeases(log, { refuse: failure }), body, { spec: { pages: [{ key: 'overview' }] }, opts: { checkCollisions: false }, verifyOver: async () => {}, disposed: (left) => log.push(`reported ${JSON.stringify(left)}`) });
    await assert.rejects(deps.runBuild({}, {}), (e) => (halted ? e === halt && e.disposeFailure === failure : e === failure && e.disposeFailure === undefined), String(halted));
    assert.deepStrictEqual(log, ['attempt 1 disposed'], `${halted}: disposed once, never retried`);
  }
  t.mock.restoreAll();
  assert.deepStrictEqual(lines.filter((l) => /disposeFailure/.test(l)), [], 'no second report of the disposal failure');
});
test('a failure met while ending that its primary error cannot carry is reported as a line, and the primary is handed back unchanged', () => {
  const { keepPrimary } = require('../../../../../../plugins/model-apps/scripts/host/keep-primary.js');
  const lines = [];
  const frozen = Object.freeze(new Error('primary'));
  assert.strictEqual(keepPrimary(frozen, 'settleFailure', new Error('could not end'), (l) => lines.push(l)), frozen);
  assert.strictEqual(keepPrimary('a string', 'disposeFailure', 'gone', (l) => lines.push(l)), 'a string');
  assert.deepStrictEqual(lines, ['\u26a0 settleFailure: could not end\n', '\u26a0 disposeFailure: gone\n']);
});

// The test factory's real root over a loopback Dataverse: a table's metadata answers for any table the build resolves before reading
// it (its set is the plural of its name), and every read is empty. The root's end is counted where the command calls it, and what it
// answered is kept; `readers` replaces the makers of the lease's page backend and isolated reader (the default opener's sessions read nothing).
async function realRootHost(log, readers) {
  const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
  const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { evidencedBuildRoot, serve } = require('../helpers/write-root-probe.js');
  const { DEFAULTS, TERMINAL, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');
  const table = (path) => /EntityDefinitions\(LogicalName='(\w+)'\)/.exec(path);
  const server = await serve((s) => (table(s.path)
    ? { status: 200, body: { EntitySetName: `${table(s.path)[1]}s`, LogicalName: table(s.path)[1], PrimaryIdAttribute: `${table(s.path)[1]}id` } } : { status: 200, body: { value: [] } }));
  const ends = [];
  const roots = [];
  // A composition the factory refuses closes the server first, so the refusal fails its test rather than leaving the run waiting on
  // an open socket.
  let real;
  try {
    real = createBuildHostForTest({
      makers: DEFAULTS,
      writeRoot: () => evidencedBuildRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => 'token' } }, { extra: { barrier: createPublicationBarrier() } }).parts,
      bases: makeBuildBases,
      terminal: TERMINAL,
      readers: readers || {
        isolatedReader: () => async () => Object.freeze({ sdk: Object.freeze({}), dispose: async () => {} }),
        genpage: async () => Object.freeze({ dispose: async () => { log.push('genpage disposed'); } }),
        dryCreate: noDryCreate, ...noRootReads,
      },
    });
  } catch (error) {
    await server.close();
    throw error;
  }
  const host = Object.freeze({ make: async (input) => {
    const built = await real.make({ ...input, env: server.origin });
    roots.push(built);
    return Object.freeze({ ...built, settle: async (outcome, before) => { log.push('end'); const ended = await built.settle(outcome, before); ends.push({ outcome, ended }); return ended; } });
  } });
  return { host, ends, roots, server };
}

test('on the engine route a final halt ends a real root once, after its leases\' work, and the halt is what the command throws', async () => {
  const log = [];
  const { host, ends, server } = await realRootHost(log);
  try {
    const closed = [];
    const { run, input } = engineCommand(log, SPEC, { host, fails: true, modules: { ...identityOverLeases(log), './host/build-journal.js': { ...require('../../../../../../plugins/model-apps/scripts/host/build-journal.js'), openJournal: loggedJournal(log, closed) } } });
    // As the command line makes them: the options name the environment, so the build's binding groups are opened for it and latched on the root.
    input.opts.env = input.env;
    await assert.rejects(run.cli.exports.runBuildCommand(input), (e) => e.message === 'refused', 'the body\'s halt is what the command throws');
    assert.strictEqual(ends.length, 1, `the root is ended once: ${JSON.stringify(log)}`);
    assert.strictEqual(ends[0].outcome.thrown.error.message, 'refused', 'it is ended with the halt');
    // The root reports the run's own halt as its end's error; nothing of the end failed beside it.
    assert.strictEqual(ends[0].ended.error, ends[0].outcome.thrown.error, 'the end carries the halt it was given');
    assert.deepStrictEqual(ends[0].ended.cleanup, [], 'no clean-up step failed');
    assert.deepStrictEqual(closed.map((e) => [e.status, e.phase, e.endFailure]), [['halt', 'data-model', undefined]], 'the journal closes with the halt, and records no end failure for a clean end');
    assert.ok(log.indexOf('end') > log.lastIndexOf('genpage disposed'), `the end comes after the lease's page backend is disposed: ${JSON.stringify(log)}`);
  } finally { await server.close(); }
});
// What a run withheld from publication is on the run's one barrier, the root's write parts' own: the body blocks its table on the
// barrier it is handed and halts, and the command reports it from the same barrier the root reports from as it ends.
test('on the engine route, a final halt reports what the run withheld from publication, from the barrier the root ends with', async () => {
  const log = [];
  const { host, roots, server } = await realRootHost(log);
  try {
    const handed = [];
    const blockOnHandedBarrier = (o) => { handed.push(o.publicationBarrier); o.publicationBarrier.block('contoso_order', 'the order form'); };
    const { run, input } = engineCommand(log, SPEC, { host, fails: blockOnHandedBarrier, modules: identityOverLeases(log) });
    input.opts.env = input.env;
    await assert.rejects(run.cli.exports.runBuildCommand(input), (e) => e.message === 'refused', 'the body\'s halt is what the command throws');
    assert.strictEqual(roots.length, 1);
    const [root] = roots;
    assert.ok(handed.length > 0 && handed.every((b) => b === root.publicationBarrier && typeof b.withheld === 'function'), 'every attempt is handed the root\'s own barrier');
    const withheld = root.withheld();
    assert.deepStrictEqual(withheld.map((w) => [w.table, w.blockedBy]), [['contoso_order', ['the order form']]], 'the root ends with what the body withheld');
    const { describeWithheld } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
    for (const w of withheld) assert.ok(run.cli.stderrText().includes(describeWithheld(w)), `the final halt reports it: ${run.cli.stderrText()}`);
  } finally { await server.close(); }
});

// A final halt that owes a publish (the view an earlier attempt saved), over the real root host whose post lease is answered by
// `post(root, work, halt, inner)` (the root's own by default; `inner` is the root as made, its end uncounted): what the run sent from the moment the post lease was asked, what it threw, and
// how often its root ended. `attempt(root, kind, work, n)` answers its n-th attempt lease the same way.
async function haltOwingAPublish({ post = (root, work) => root.withAttempt('post', work), attempt, retry = false, owing = true } = {}) {
  const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const log = [];
  const { host: real, ends, roots, server } = await realRootHost(log);
  const owed = ['view', '6e1d2b3c-0000-4000-8000-0000000000d1', ['view Owed Projects']];
  const halt = Object.defineProperty(new BuildHalt('refused', { phase: 'data-model', statusCode: 400 }), 'owedPublishes', { value: owing ? [owed] : [] });
  let mark = null;
  let attempts = 0;
  const host = Object.freeze({ make: async (input) => {
    const root = await real.make(input);
    const withAttempt = (kind, work) => {
      if (kind === 'post') { log.push('post asked'); mark = server.seen.length; return post(root, work, halt, roots[0]); }
      attempts += 1;
      return attempt ? attempt(root, kind, work, attempts) : root.withAttempt(kind, work);
    };
    return Object.freeze({ ...root, withAttempt });
  } });
  try {
    const fails = retry ? (o) => { if (attempts < 3) throw Object.defineProperty(new Error('CustomizationLockException: try again later'), 'owedPublishes', { value: [owed] }); throw halt; } : () => { throw halt; };
    const { run, input } = engineCommand(log, SPEC, { host, fails, modules: identityOverLeases(log) });
    Object.assign(input.opts, { env: input.env }, retry ? { maxRetries: 1, retryDelayMs: 0 } : {});
    let thrown = null;
    await run.cli.exports.runBuildCommand(input).catch((e) => { thrown = e; });
    const sent = mark === null ? [] : server.seen.slice(mark).map((s) => `${s.method} ${s.path.replace(/^\/api\/data\/v[\d.]+/, '')}`);
    return { log, sent, thrown, halt, ends, stderr: run.cli.stderrText() };
  } finally { await server.close(); }
}

test('on the engine route a final halt settles what it owes in one post lease of the run\'s root, before the root ends, and the halt stays what the command throws', async () => {
  const { log, thrown, halt, ends, stderr } = await haltOwingAPublish();
  assert.strictEqual(thrown, halt, 'the halt is what the command throws');
  assert.strictEqual(log.filter((l) => l === 'post asked').length, 1, `one post lease: ${JSON.stringify(log)}`);
  assert.ok(log.indexOf('post asked') < log.indexOf('end'), `the settlement runs before the root ends: ${JSON.stringify(log)}`);
  // The workspace holds no copy of the view, so its publish is tried over the lease's SDK and said, not sent (the sends are the real
  // entry's, tests/build-halt-settlement.test.js). This root's host is the test's, not a stock composition, so its leases' views do not
  // hear what the SDK sends: a publish the SDK refused cannot be told from one sent and left open, and is said owed, never sent again.
  assert.match(stderr, /the build stopped before its publish phase; publish view Owed Projects was sent and PublishXml got no usable answer \(ARTIFACT_NOT_FOUND\), so it may still take effect; it was not sent again/, 'the owed view\'s publish is tried');
  assert.strictEqual(halt.settlementFailure, undefined, 'the lease opened and its work ran');
  assert.strictEqual(ends.length, 1, 'the root ends once');
  // A halt that owes nothing (no publish, no length, no publish phase whose saved layer to read) asks no lease for it.
  const none = await haltOwingAPublish({ owing: false });
  assert.strictEqual(none.thrown, none.halt);
  assert.ok(!none.log.includes('post asked'), `nothing owed, no post lease: ${JSON.stringify(none.log)}`);
});

test('on the engine route a settlement the root refuses sends nothing and is not asked again: an open that fails, or an end that began first, leaves the halt the error thrown, carrying the refusal, and the root ends once', async () => {
  const refusal = Object.assign(new Error('the build root refused the lease'), { code: 'lease-failed' });
  const cases = [
    ['the post lease fails to open', async () => { throw refusal; }, (e) => e === refusal || e.cause === refusal],
    // The end begins (with the same halt) before the post lease is asked: the root refuses every lease from then on.
    ['the end began first', async (root, work, halt, inner) => { inner.settle({ r: null, thrown: { error: halt } }); return root.withAttempt('post', work); }, (e) => e && e.code === 'WRITE_ROOT_CLOSED'],
  ];
  for (const [what, post, refused] of cases) {
    const { log, sent, thrown, halt, ends, stderr } = await haltOwingAPublish({ post });
    assert.strictEqual(thrown, halt, `${what}: the halt is what the command throws`);
    assert.ok(refused(halt.settlementFailure), `${what}: the halt carries the refusal: ${halt.settlementFailure}`);
    assert.ok(!Object.keys(halt).includes('settlementFailure'), `${what}: and not as an enumerable field`);
    assert.strictEqual(log.filter((l) => l === 'post asked').length, 1, `${what}: asked once: ${JSON.stringify(log)}`);
    assert.deepStrictEqual(sent, [], `${what}: nothing is sent`);
    assert.strictEqual(ends.length, 1, `${what}: the root ends once`);
    assert.match(stderr, /did not settle what it still owed/, `${what}: the build says what it left owed`);
  }
});

test('on the engine route a final halt that is an attempt lease the root refused to open settles nothing, after an earlier attempt that owed a publish', async () => {
  const refusal = Object.assign(new Error('the build root refused the lease'), { code: 'lease-busy' });
  // The discovery's lease and the first attempt's open; the retry's is refused before it opens.
  const attempt = (root, kind, work, n) => (n < 3 ? root.withAttempt(kind, work) : Promise.reject(refusal));
  const { log, sent, thrown, ends } = await haltOwingAPublish({ attempt, retry: true });
  assert.strictEqual(thrown && thrown.cause, refusal, `the refusal is what the command throws: ${thrown && thrown.stack}`);
  assert.ok(!log.includes('post asked'), `no settlement is asked: ${JSON.stringify(log)}`);
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(ends.length, 1, 'the root ends once');
});

// The changed-only flow's live identity read, as the command makes it. Its WhoAmI is answered where the command sends it (host/dataverse-auth.js
// dataverseRequest, logged as 'WhoAmI'), so a request the command sends is counted whoever reads it, the sign-in check's included; a
// provisioned-language read is logged as 'provisioned languages'. Its app query goes through whatever provision SDK the command hands it.
const identityOverLeases = (log) => signInOverRequest(log, []);
const approvalFile = (folder) => require('node:path').join(folder.workspaceDir, 'destructive-approval.json');
const approve = (folder) => { fs.mkdirSync(folder.workspaceDir, { recursive: true }); fs.writeFileSync(approvalFile(folder), JSON.stringify({ schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: {}, sitemapRemovals: [] })); };

test('on the engine route a changed-only apply reads the live app in a pre lease, with the identity the sign-in check read, and its fresh baseline records the identity a Before read in the lease the root ended with, before it ended', async () => {
  const log = [];
  const leases = [];
  const rows = (kind, entity) => (kind === 'post' && entity === 'appmodule' ? [{ appmoduleid: 'app-made' }] : []);
  const { run, input, folder } = engineCommand(log, SPEC, { leases, rows, changedOnly: true, modules: identityOverLeases(log) });
  const out = await run.cli.exports.runBuildCommand(input);
  assert.strictEqual(out.ok, true, JSON.stringify(log));
  assert.deepStrictEqual(log, [
    'WhoAmI', 'pre', 'pre reads appmodule',
    'attempt', 'attempt reads solution', 'attempt reads appmodule', 'latch', 'attempt', 'genpage', 'genpage disposed',
    'end returned', 'post', 'post reads appmodule',
    'settle returned, baseline absent',
  ]);
  assert.deepStrictEqual(leases.map((l) => l.kind), ['pre', 'attempt', 'attempt', 'post']);
  const snapshot = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js').readSnapshot(folder.workspaceDir);
  assert.strictEqual(snapshot.appId, 'app-made', 'the baseline records the identity read before the end, and none is read after it');
  assert.strictEqual(snapshot.eligible, true);
});

test('on the engine route a root that fails to end turns a build that applied into a failure: no consent is consumed and no baseline is written', async () => {
  for (const changedOnly of [false, true]) {
    for (const endFails of [false, true]) {
      const what = `${changedOnly ? 'changed-only' : 'plain'} apply, the end ${endFails ? 'failed' : 'succeeded'}`;
      const log = [];
      const failed = { status: 'failed', error: new Error('the run could not drain'), cleanup: [] };
      const { run, input, folder } = engineCommand(log, SPEC, { changedOnly, end: endFails ? () => failed : undefined, modules: identityOverLeases(log) });
      approve(folder);
      const out = await run.cli.exports.runBuildCommand(input);
      assert.strictEqual(out.ok, !endFails, `${what}: ${JSON.stringify(log)}`);
      assert.deepStrictEqual(log.filter((l) => l.startsWith('end') || l.startsWith('settle')), ['end returned', 'settle returned, baseline absent'], `${what}: ended once`);
      assert.strictEqual(fs.existsSync(approvalFile(folder)), endFails, `${what}: the consent is consumed only after an end that succeeded`);
      assert.strictEqual(fs.existsSync(baselinePath(folder.workspaceDir)), !endFails, `${what}: the deployed baseline likewise`);
      if (changedOnly) assert.strictEqual(require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js').readSnapshot(folder.workspaceDir).eligible, !endFails, `${what}: the changed-only baseline likewise`);
      if (changedOnly) assert.strictEqual((out.payload.changedOnly || {}).decision, 'full', `${what}: the changed-only decision is reported`);
      if (endFails) assert.strictEqual(out.payload.rootEnd, failed, `${what}: the failed end is reported beside the result`);
    }
  }
});

test('on the engine route a changed-only apply whose page verify failed reports its decision and the failed verify: no consent is consumed, no deployed baseline is written and nothing is blessed', async () => {
  const realVerify = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  const verifySpecModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const log = [];
  const { run, input, folder } = engineCommand(log, PAGE_SPEC, { changedOnly: true, modules: {
    ...identityOverLeases(log),
    './verify-model-app.js': { ...realVerify, readerFor: () => Object.freeze({ reader: 'for verify' }) },
    './host/verify-spec.js': { ...verifySpecModule, verifySpec: async () => ({ ok: false, checks: [{ kind: 'page', name: 'overview' }], missing: [{ kind: 'page', name: 'overview' }] }) },
  } });
  approve(folder);
  const out = await run.cli.exports.runBuildCommand(input);
  assert.strictEqual(out.ok, false, JSON.stringify(log));
  assert.strictEqual(out.payload.verify.ok, false);
  assert.strictEqual((out.payload.changedOnly || {}).decision, 'full', 'the changed-only decision is reported');
  assert.deepStrictEqual(log.filter((l) => l.startsWith('end') || l.startsWith('settle')), ['end returned', 'settle returned, baseline absent'], 'ended once');
  assert.ok(!log.includes('post reads appmodule'), 'no Before runs for a failed verify');
  assert.strictEqual(fs.existsSync(approvalFile(folder)), true, 'the consent is kept');
  assert.strictEqual(fs.existsSync(baselinePath(folder.workspaceDir)), false, 'no deployed baseline');
  assert.notStrictEqual((require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js').readSnapshot(folder.workspaceDir) || {}).eligible, true, 'nothing blessed');
});

test('on the engine route the collision discovery reads only through an attempt lease, on a plain apply and on a changed-only full build alike, and the command makes no SDK of its own', async () => {
  for (const changedOnly of [false, true]) {
    const log = [];
    const { run, input } = engineCommand(log, SPEC, { changedOnly, modules: identityOverLeases(log) });
    const out = await run.cli.exports.runBuildCommand(input);
    assert.strictEqual(out.ok, true, `${changedOnly}: ${JSON.stringify(log)}`);
    assert.deepStrictEqual(log.filter((l) => l.endsWith('reads solution')), ['attempt reads solution'], `${changedOnly}: discovered once, in an attempt lease`);
    assert.deepStrictEqual(run.calls.filter((c) => c === 'sdk'), [], `${changedOnly}: no SDK of the command's`);
  }
});

test('the engine host takes an apply only: a plan or a preview given it is refused at the entrance, before the auth check and before it is made', async () => {
  let made = 0;
  const fixture = Object.freeze({ make: async () => { made += 1; throw new Error('never made'); } });
  for (const [what, opts] of [['a plan', { apply: false }], ['a preview', { apply: false, previewPush: true }], ['an apply asking for a preview push', { apply: true, previewPush: true }]]) {
    const folder = folderFor(SPEC);
    const run = command(folder, { modules: { './host/engine-build-host.js': { engineBuildHost: fixture } } });
    await assert.rejects(run.cli.exports.runBuildCommand(inputFor(folder, { host: fixture, opts: { ...opts, appDir: folder.appDir, workspaceDir: folder.workspaceDir } })),
      { code: 'build-host-refused', message: /runs an apply only/ }, what);
    assert.deepStrictEqual(run.calls, [], `${what}: nothing ran`);
  }
  assert.strictEqual(made, 0);
});

// A journal that logs how it closes into the run's log; the command opens it as it opens the real one.
const loggedJournal = (log, closed) => () => Object.freeze({ path: null, statusPath: null, record() {}, close(entry) { closed.push(entry); log.push(`journal ${entry.status}`); } });

test('over no root the build reads none of the engine route\'s end: no root-end on its result and no end hook on its deps beyond seeing it has none, whether it succeeds, fails or halts', async () => {
  const realSdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const outcomes = [
    ['a success', async () => ({ ok: true, dryRun: false, created: {} }), 'complete'],
    ['a result that failed', async () => ({ ok: false, dryRun: false, errors: ['no'] }), 'done'],
    ['a halt', async () => { throw new realSdkBuild.BuildHalt('refused', { phase: 'data-model', statusCode: 400 }); }, 'halt'],
  ];
  for (const [what, body, status] of outcomes) {
    const folder = folderFor(SPEC);
    const run = command(folder);
    const read = [];
    const closed = [];
    const journal = loggedJournal([], closed)();
    const runBuild = async () => {
      const r = await body();
      // Read only by the engine route's end; over no root a read of it fails the run.
      Object.defineProperty(r, 'rootEnd', { enumerable: false, get: () => { throw new Error('a build over no root read the root end'); } });
      return r;
    };
    const deps = new Proxy({ log: () => {}, warn: () => {}, journal, runBuild }, { get: (o, k) => { read.push(k); return o[k]; } });
    const opts = { apply: true, maxRetries: 0, retryDelayMs: 0, checkCollisions: false, env: 'https://contoso.crm.dynamics.com', appDir: folder.appDir, workspaceDir: folder.workspaceDir };
    const settled = await run.cli.exports.buildModelApp(JSON.parse(JSON.stringify(SPEC)), opts, deps).then((r) => r, (e) => e);
    assert.strictEqual(status === 'halt' ? settled.message : settled.ok, status === 'halt' ? 'refused' : status === 'complete', what);
    assert.deepStrictEqual(closed.map((e) => e.status), [status], `${what}: the journal closed as it did`);
    for (const hook of ['settle', 'settleHalt']) assert.ok(!read.includes(hook), `${what}: ${hook} is not read`);
    assert.ok(read.filter((k) => k === 'complete').length <= 1, `${what}: the end is looked for once, to see the build has none`);
  }
  // The changed-only full apply (host/changed-only-flow.js; a resolved identity and no snapshot) over the same build: the flow reads the build's deps once (to hand them on
  // with the Before that reads a fresh app's identity at the build's end) and then the build once. The deps are recorded as the build gets them, the flow's copy:
  // over no root the build reads none of the engine route's end, so it never calls that Before and the identity is looked up once, by the flow, before the build.
  const { runChangedOnlyApply } = require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js');
  for (const [what, body, status] of outcomes) {
    const folder = folderFor(SPEC);
    const run = command(folder);
    const read = [];
    const flowRead = [];
    const closed = [];
    const runBuild = async () => {
      const r = await body();
      Object.defineProperty(r, 'rootEnd', { enumerable: false, get: () => { throw new Error('a build over no root read the root end'); } });
      return r;
    };
    const deps = { log: () => {}, warn: () => {}, journal: loggedJournal([], closed)(), runBuild };
    const buildModelApp = (s, o, handed) => run.cli.exports.buildModelApp(s, o, new Proxy(handed, { get: (h, k) => { read.push(k); return h[k]; } }));
    let lookups = 0;
    const flowDeps = new Proxy({ log: () => {}, warn: () => {}, buildModelApp, buildDeps: deps, readContent: () => null,
      resolveLiveIdentity: async () => (lookups += 1, { orgId: 'org-1', envUrl: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_hostprobe', appId: null }) },
      { get: (o, k) => { flowRead.push(k); return o[k]; } });
    const opts = { apply: true, maxRetries: 0, retryDelayMs: 0, checkCollisions: false, env: 'https://contoso.crm.dynamics.com', appDir: folder.appDir, workspaceDir: folder.workspaceDir };
    const settled = await runChangedOnlyApply({ spec: JSON.parse(JSON.stringify(SPEC)), opts, deps: flowDeps }).then((r) => r, (e) => e);
    assert.strictEqual(status === 'halt' ? settled.message : settled.ok, status === 'halt' ? 'refused' : status === 'complete', `changed-only, ${what}`);
    assert.deepStrictEqual(closed.map((e) => e.status), [status], `changed-only, ${what}: the journal closed as it did`);
    assert.deepStrictEqual(['buildDeps', 'buildModelApp'].map((k) => flowRead.filter((r) => r === k).length), [1, 1], `changed-only, ${what}: the build and its deps are read once each (${flowRead.join(', ')})`);
    assert.ok(flowRead.indexOf('buildDeps') < flowRead.indexOf('buildModelApp'), `changed-only, ${what}: the deps are read, then the build (${flowRead.join(', ')})`);
    assert.strictEqual(lookups, 1, `changed-only, ${what}: the end's identity read never ran`);
    for (const hook of ['settle', 'settleHalt', 'before']) assert.ok(!read.includes(hook), `changed-only, ${what}: ${hook} is not read`);
    assert.ok(read.filter((k) => k === 'complete').length <= 1, `changed-only, ${what}: the end is looked for once, to see the build has none`);
  }
});

test('on the engine route the journal closes once, after the run\'s root has ended, however the run stops; an end that failed is recorded beside what stopped it, never in its place', async () => {
  const endError = new Error('the run could not drain');
  const failedEnd = () => ({ status: 'failed', error: endError, cleanup: [] });
  const rejectedEnd = () => { throw endError; };
  const cases = [
    ['refused before any attempt', { phases: ['solution'] }, {}, { status: 'halt', label: 'partial-apply-range' }, false],
    ['refused before any attempt, the end failed', { phases: ['solution'] }, { end: failedEnd }, { status: 'halt', label: 'partial-apply-range', endFailure: endError.message }, false],
    ['a halt, the end failed', {}, { fails: true, end: failedEnd }, { status: 'halt', phase: 'data-model', endFailure: endError.message }, 'refused'],
    // A root ends a run that threw as failed with that run's own error: its end is clean unless a clean-up step failed beside it.
    ['a halt, the end clean', {}, { fails: true, end: (o) => ({ status: 'failed', error: o.thrown.error, cleanup: [] }) }, { status: 'halt', phase: 'data-model', endFailure: undefined }, 'refused'],
    ['a halt, a clean-up step failed', {}, { fails: true, end: (o) => ({ status: 'failed', error: o.thrown.error, cleanup: [{ step: 'drain', error: endError }] }) }, { status: 'halt', phase: 'data-model', endFailure: endError.message }, 'refused'],
    ['a success, the end failed', {}, { end: failedEnd }, { status: 'halt', phase: 'end', code: 'root-end-failed', message: endError.message }, false],
    ['a success, the end rejected', {}, { end: rejectedEnd }, { status: 'halt', phase: 'end', code: 'root-end-failed', message: endError.message }, false],
  ];
  for (const [what, extraOpts, options, entry, thrown] of cases) {
    const log = [];
    const closed = [];
    const { run, input } = engineCommand(log, SPEC, { ...options, modules: { './host/build-journal.js': { ...require('../../../../../../plugins/model-apps/scripts/host/build-journal.js'), openJournal: loggedJournal(log, closed) } } });
    Object.assign(input.opts, extraOpts);
    const out = await run.cli.exports.runBuildCommand(input).then((r) => r, (e) => e);
    if (thrown) assert.match(out.message, new RegExp(thrown), what);
    else assert.strictEqual(out.ok, false, what);
    assert.strictEqual(closed.length, 1, `${what}: closed once`);
    for (const [k, v] of Object.entries(entry)) assert.strictEqual(closed[0][k], v, `${what}: ${k}`);
    const at = (p) => log.findIndex((l) => l.startsWith(p));
    assert.ok(at('end ') >= 0 && at('end ') < at('journal '), `${what}: the root ended before the journal closed: ${JSON.stringify(log)}`);
    assert.strictEqual(log.filter((l) => l.startsWith('end ')).length, 1, `${what}: ended once`);
  }
});

// The run's net over a root whose end answers `end(outcome, before)`, with a journal that records each close (or answers `close`); `journal`
// is the one the net hands the build.
function netOver(end, close = (e, closed) => closed.push(e)) {
  const { settleNet } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
  const closed = [];
  const built = Object.freeze({ settle: async (outcome, before) => end(outcome, before), settleOuter: async (outcome) => { if (outcome.thrown) throw outcome.thrown.error; return outcome.r; } });
  const net = settleNet(built, { report: require('../../../../../../plugins/model-apps/scripts/host/keep-primary.js').reportToStderr });
  const journal = net.closing(Object.freeze({ path: 'journal', statusPath: 'status', record: () => {}, close: (e) => close(e, closed) }));
  return { net, closed, journal };
}

test('on the engine route a run that threw a falsy value is journaled as that throw, not as a failed end: the root\'s wrapper of it is the run\'s own error', async () => {
  for (const value of [undefined, null, 0, '']) {
    // The root's end fails with its wrapper of the falsy value (the value as its cause), as it fails with any run's own error.
    const { net, closed } = netOver((o) => ({ status: 'failed', error: Object.assign(new Error('the build threw a falsy value'), { cause: o.thrown.error }), cleanup: [] }));
    assert.strictEqual(await net.thrown(value), value, `${value}: handed back as it was thrown`);
    assert.strictEqual(closed.length, 1, `${value}: closed once`);
    assert.notStrictEqual(closed[0].code, 'root-end-failed', `${value}: not a failed end`);
    assert.strictEqual(closed[0].endFailure, undefined, `${value}: no end failure beside it`);
    assert.strictEqual(closed[0].status, 'halt', `${value}`);
    assert.match(closed[0].message, /threw a falsy value/, `${value}`);
  }
  // Another error the end failed with is still a failure of the end, beside the throw.
  const { net, closed } = netOver(() => ({ status: 'failed', error: new Error('the run could not drain'), cleanup: [] }));
  await net.thrown(0);
  assert.strictEqual(closed[0].endFailure, 'the run could not drain');
});

test('on the engine route every clean-up step that failed while ending is recorded as the end\'s failure, not only the first', async () => {
  const drain = new Error('the run could not drain');
  const lock = new Error('the lock could not be released');
  const steps = [{ step: 'drain', error: drain }, { step: 'unlock', error: lock }];
  // Beside a thrown run: the end failed with the run's own error, and two clean-up steps failed.
  const halted = netOver((o) => ({ status: 'failed', error: o.thrown.error, cleanup: steps }));
  const stopped = Object.assign(new Error('refused'), { phase: 'data-model' });
  assert.strictEqual(await halted.net.thrown(stopped), stopped);
  assert.match(halted.closed[0].endFailure, /could not drain/);
  assert.match(halted.closed[0].endFailure, /could not be released/);
  assert.match(stopped.settleFailure.message, /could not drain.*could not be released/);
  // A success the end failed: the end's error is the first step's (write-root's end), and the second step is kept beside it.
  const failed = netOver(() => ({ status: 'failed', error: drain, cleanup: steps }));
  const out = await failed.net.ok({ ok: true });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(failed.closed[0].code, 'root-end-failed');
  assert.strictEqual(failed.closed[0].message, `${drain.message}; ${lock.message}`, 'each failure once');
});

// The run is completed twice on a changed-only apply: by the inner build (its result, with the changed-only flow's Before) and then by the
// command with the flow's result, which adds the flow's decision to the inner one or replaces it by a refusal (the workspace changed while
// it ran). The end and the journal's close happen once; what each completion is handed back is its own result as that one end left it.
test('on the engine route the run is ended once and each completion hears its own result as the end left it: a clean end hands each its own result, a failed end fails each with its own details and the one end beside them', async () => {
  const drain = new Error('the run could not drain');
  for (const endFails of [false, true]) {
    const what = `the end ${endFails ? 'failed' : 'succeeded'}`;
    let ends = 0;
    const settled = endFails ? { status: 'failed', error: drain, cleanup: [] } : { status: 'ok', error: null, cleanup: [] };
    const { net, closed, journal } = netOver(() => { ends += 1; return settled; });
    journal.close({ status: 'complete' });
    const inner = Object.freeze({ ok: true, created: { app: 'app-made' } });
    const outer = Object.freeze({ ...inner, changedOnly: Object.freeze({ decision: 'full' }) });
    const refused = Object.freeze({ ok: false, code: 'changed-only-conflict', errors: Object.freeze(['the workspace changed while this build ran']) });
    const first = await net.complete({ r: inner, thrown: null }, async () => {});
    const second = await net.complete({ r: outer, thrown: null });
    const third = await net.ok(refused);
    assert.strictEqual(ends, 1, `${what}: ended once`);
    assert.strictEqual(closed.length, 1, `${what}: closed once`);
    assert.strictEqual(closed[0].code, endFails ? 'root-end-failed' : undefined, what);
    if (!endFails) {
      assert.strictEqual(first, inner, `${what}: the inner build hears its own result`);
      assert.strictEqual(second, outer, `${what}: the flow's result, its decision included`);
      assert.strictEqual(third, refused, `${what}: a refusal after the inner success stays a refusal`);
      continue;
    }
    assert.deepStrictEqual(first, { ...inner, ok: false, code: 'root-end-failed', rootEnd: settled }, what);
    assert.deepStrictEqual(second, { ...outer, ok: false, code: 'root-end-failed', rootEnd: settled }, `${what}: the flow's decision is kept`);
    assert.deepStrictEqual(third, { ...refused, rootEnd: settled }, `${what}: a refusal keeps its own code, the end beside it`);
    assert.ok(first.rootEnd === second.rootEnd && second.rootEnd === third.rootEnd, `${what}: one end, the same evidence for each`);
    assert.ok(first !== second && second !== third, `${what}: no result is handed to another`);
  }
});

test('on the engine route overlapping completions join the one end: only the first Before runs, the end is not run again, and each hears its own result', async () => {
  const befores = [];
  let ends = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { net, closed, journal } = netOver(async (outcome, before) => { ends += 1; await gate; if (before) await before(); return { status: 'ok', error: null, cleanup: [] }; });
  journal.close({ status: 'complete' });
  const a = { ok: true, which: 'a' };
  const b = { ok: true, which: 'b' };
  const pending = [net.complete({ r: a, thrown: null }, async () => befores.push('a')), net.complete({ r: b, thrown: null }, async () => befores.push('b')), net.ok({ ok: true, which: 'c' })];
  release();
  const [ra, rb, rc] = await Promise.all(pending);
  assert.strictEqual(ra, a);
  assert.strictEqual(rb, b);
  assert.deepStrictEqual(rc, { ok: true, which: 'c' });
  assert.deepStrictEqual(befores, ['a'], 'only the first Before runs');
  assert.strictEqual(ends, 1);
  assert.strictEqual(closed.length, 1);
});

test('on the engine route a throw after the run was ended is handed back as it was thrown, with a failed end beside it, and a success after a throw does not come back to life', async () => {
  const drain = new Error('the run could not drain');
  // A success ended, the end failed, then the command threw: the same error comes back, the end's failure beside it, and nothing more ends.
  {
    let ends = 0;
    const { net, closed } = netOver(() => { ends += 1; return { status: 'failed', error: drain, cleanup: [] }; });
    const out = await net.complete({ r: { ok: true }, thrown: null });
    assert.strictEqual(out.code, 'root-end-failed');
    const later = new Error('the command failed after the build');
    assert.strictEqual(await net.thrown(later), later, 'the identical value');
    assert.strictEqual(later.settleFailure, drain, 'the failed end beside it');
    assert.strictEqual(ends, 1);
    assert.strictEqual(closed.length, 1);
  }
  // After a clean end a later throw carries nothing.
  {
    const { net } = netOver(() => ({ status: 'ok', error: null, cleanup: [] }));
    await net.complete({ r: { ok: true }, thrown: null });
    const later = new Error('later');
    assert.strictEqual(await net.thrown(later), later);
    assert.ok(!('settleFailure' in later));
  }
  // The run threw first, so the root ended it as failed with that error: a success handed in after it is not one.
  for (const cleanup of [[], [{ step: 'unlock', error: new Error('the lock could not be released') }]]) {
    let ends = 0;
    const stopped = new Error('stopped');
    const { net, closed } = netOver((o) => { ends += 1; return { status: 'failed', error: o.thrown.error, cleanup }; });
    assert.strictEqual(await net.complete({ r: null, thrown: { error: stopped } }), null);
    const out = await net.ok({ ok: true, changedOnly: { decision: 'fast' } });
    assert.strictEqual(out.ok, false, `${cleanup.length}: no resurrected success`);
    assert.strictEqual(out.code, 'root-end-failed');
    assert.deepStrictEqual(out.changedOnly, { decision: 'fast' });
    assert.strictEqual(out.rootEnd.error, stopped, 'the one end the throw ran with');
    assert.strictEqual(ends, 1);
    assert.strictEqual(closed.length, 1);
    assert.strictEqual(closed[0].status, 'halt');
  }
});

test('on the engine route an end that rejects is the end of every completion: each fails with the same evidence, a throw keeps its value with the rejection beside it, and nothing ends twice', async () => {
  const rejected = new Error('the root could not be ended');
  let ends = 0;
  const { net, closed, journal } = netOver(async () => { ends += 1; throw rejected; });
  journal.close({ status: 'complete' });
  const first = await net.complete({ r: { ok: true, which: 'inner' }, thrown: null }, async () => {});
  const second = await net.complete({ r: { ok: true, which: 'outer' }, thrown: null });
  for (const [out, which] of [[first, 'inner'], [second, 'outer']]) {
    assert.strictEqual(out.ok, false, which);
    assert.strictEqual(out.code, 'root-end-failed', which);
    assert.strictEqual(out.which, which, `${which}: its own details`);
    assert.deepStrictEqual(out.rootEnd, { status: 'failed', error: rejected, cleanup: [] }, which);
  }
  assert.strictEqual(first.rootEnd, second.rootEnd, 'the same evidence');
  const later = new Error('later');
  assert.strictEqual(await net.thrown(later), later);
  assert.strictEqual(later.settleFailure, rejected);
  assert.strictEqual(ends, 1);
  assert.strictEqual(closed.length, 1);
  assert.strictEqual(closed[0].code, 'root-end-failed');
  assert.strictEqual(closed[0].message, rejected.message);
});

test('on the engine route the evidence of an end that rejected cannot be changed by one completion for the next', async () => {
  const rejected = new Error('the root could not be ended');
  const { net } = netOver(async () => { throw rejected; });
  const first = await net.complete({ r: { ok: true }, thrown: null });
  const tamper = (change) => { try { change(); } catch { /* a frozen record refuses the change */ } };
  tamper(() => { first.rootEnd.status = 'ok'; });
  tamper(() => { first.rootEnd.error = null; });
  tamper(() => { first.rootEnd.cleanup.push({ step: 'planted', error: new Error('planted') }); });
  const second = await net.complete({ r: { ok: true }, thrown: null });
  assert.deepStrictEqual(second.rootEnd, { status: 'failed', error: rejected, cleanup: [] });
});

test('on the engine route a result with no `ok` of its own that a failed end reaches is a failure too, its fields kept', async () => {
  const settled = { status: 'failed', error: new Error('the run could not drain'), cleanup: [] };
  const { net } = netOver(() => settled);
  const r = Object.freeze({ created: { app: 'app-made' } });
  assert.deepStrictEqual(await net.complete({ r, thrown: null }), { created: { app: 'app-made' }, ok: false, code: 'root-end-failed', rootEnd: settled });
});

test('on the engine route a journal that cannot be closed fails every completion that returned, and a throw keeps its own value with that failure beside it; nothing ends twice', async () => {
  const closeErr = new Error('the journal could not be written');
  let ends = 0;
  const befores = [];
  const { net, journal } = netOver(async (outcome, before) => { ends += 1; if (before) await before(); return { status: 'ok', error: null, cleanup: [] }; }, () => { throw closeErr; });
  journal.close({ status: 'complete' });
  await assert.rejects(net.complete({ r: { ok: true }, thrown: null }, async () => befores.push('inner')), (e) => e === closeErr, 'the inner build is not handed a success');
  await assert.rejects(net.ok({ ok: true, changedOnly: { decision: 'full' } }), (e) => e === closeErr, 'nor is the command');
  const later = new Error('later');
  assert.strictEqual(await net.thrown(later), later, 'a throw keeps its own value');
  assert.strictEqual(later.settleFailure, closeErr, 'with the close failure beside it');
  assert.strictEqual(ends, 1);
  assert.deepStrictEqual(befores, ['inner']);
});

test('on the engine route the end is judged once, against the error it ended with: a later throw is not handed the first throw\'s error as a failure of the end', async () => {
  let ends = 0;
  const first = new Error('stopped');
  const { net, closed } = netOver((o) => { ends += 1; return { status: 'failed', error: o.thrown.error, cleanup: [] }; });
  assert.strictEqual(await net.complete({ r: null, thrown: { error: first } }), null);
  const later = new Error('later');
  assert.strictEqual(await net.thrown(later), later);
  assert.ok(!('settleFailure' in later), 'the first throw is not a failure of the end for the later one');
  assert.ok(!('settleFailure' in first), 'nor for the first');
  assert.strictEqual(ends, 1);
  assert.strictEqual(closed.length, 1);
});

test('on the engine route a failed end is recorded on a thrown error once, however often that error is handed back: no repeated warning', async (t) => {
  const drain = new Error('the run could not drain');
  const lines = [];
  const write = process.stderr.write;
  t.mock.method(process.stderr, 'write', function (chunk, ...rest) { if (String(chunk).startsWith('⚠ settleFailure')) { lines.push(String(chunk)); return true; } return Reflect.apply(write, this, [chunk, ...rest]); });
  const { net, closed } = netOver(() => ({ status: 'failed', error: drain, cleanup: [] }));
  const stopped = new Error('stopped');
  await net.complete({ r: null, thrown: { error: stopped } });
  assert.strictEqual(await net.thrown(stopped), stopped);
  assert.strictEqual(stopped.settleFailure, drain);
  assert.deepStrictEqual(lines, [], 'recorded on the error, never repeated as a warning');
  assert.strictEqual(closed.length, 1);
});

test('on the engine route the inline verify reads a dashboard\'s tiles only through an isolate: with none the dashboard is unverified and nothing is read; without the engine\'s readers a reader still reads through the shared SDK', async () => {
  const { inlineVerifyReader } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const { verifyReaders } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const id = '33333333-0000-4000-8000-000000000001';
  const touched = [];
  // A double with no request port (transport/dataverse-requests.js): the engine's reader reads through its own `dataverse`.
  const port = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');
  // Each lookup is noted, and each call of what it answers: verify's record read is looked up once, when the reader is made
  // (verify/single-flight-reads.js), so the read itself is the call.
  const sdk = new Proxy({}, { get: (_t, key) => { if (key === port) return undefined; touched.push(String(key)); return async () => { touched.push(`${String(key)}()`); throw new Error('the shared SDK was read'); }; } });
  const { isolateOnly, ...readers } = verifyReaders({});
  const engine = isolateOnly(inlineVerifyReader({ provisionSdk: sdk }, SPEC, { workspaceDir: undefined, ...readers }));
  touched.length = 0; // what making the reader looks up is not a read
  await assert.rejects(engine.dashboardComponents(id), /needs an isolated reader/);
  assert.deepStrictEqual(touched, [], 'nothing of the shared SDK is read');
  const today = inlineVerifyReader({ provisionSdk: sdk }, SPEC, { workspaceDir: undefined });
  touched.length = 0;
  await assert.rejects(today.dashboardComponents(id), /the shared SDK was read/);
  assert.ok(touched.length > 0, 'without the engine\'s readers a reader still reads a dashboard through the shared SDK when it has no isolate');
  // The same through the command: the page verify in a post lease with no isolate is handed a reader that refuses a dashboard's tiles.
  const realVerify = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  const verifySpecModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const log = [];
  const verified = [];
  const { run, input } = engineCommand(log, PAGE_SPEC, { host: fixtureEngineHost(log, { isolate: false }), modules: {
    './verify-model-app.js': { ...realVerify, readerFor: () => ({ dashboardComponents: async () => { throw new Error('the shared SDK was read'); } }) },
    './host/verify-spec.js': { ...verifySpecModule, verifySpec: async (s, reader) => { verified.push(reader); return { ok: true, checks: [], missing: [] }; } },
  } });
  assert.strictEqual((await run.cli.exports.runBuildCommand(input)).ok, true, JSON.stringify(log));
  assert.strictEqual(verified.length, 1, 'the page verify ran once');
  await assert.rejects(verified[0].dashboardComponents(id), /needs an isolated reader/);
});

test('on the engine route page work needs the lease\'s page backend: an existing app that declares no pages still gets it, and a lease that hands none is refused with one typed refusal; no page backend is ever made over the environment', async (t) => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const { BUILD_ENTRY_CODES } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { fresh } = require('../helpers/build-reach.js');
  const { inOwnFolder } = require('../helpers/own-app-folder.js');
  let ambient = 0;
  t.mock.method(require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js'), 'makeGenpageSdk', () => { ambient += 1; throw new Error('a page backend was made over the environment'); });
  const refusal = (e) => e.code === BUILD_ENTRY_CODES.REFUSED && /page backend/.test(e.message);
  let disposals = 0;
  const backend = Object.freeze({ enumerateEnv: async () => ({ ok: true, pages: [] }), dispose: async () => { disposals += 1; return {}; } });
  const leases = { 'hands one': { genpage: async () => backend }, 'hands none': { genpage: async () => undefined }, 'has no page backend to hand': {} };
  for (const [what, extra] of Object.entries(leases)) {
    const lease = Object.freeze({ ops: {}, provisionSdk: {}, ...extra });
    const built = Object.freeze({ connections: undefined, withAttempt: async (kind, work) => work(lease) });
    const handed = [];
    const deps = engineBuildDeps(built, async (s, o) => { handed.push(o.genpage); return 'done'; }, { spec: SPEC, opts: { checkCollisions: false }, verifyOver: async (s, l, genpage) => { handed.push(genpage); }, disposed: () => {} });
    if (what === 'hands one') {
      // The spec declares no pages, yet an existing app still runs the pages phase (the live pages the spec dropped are removed there).
      await deps.runBuild(SPEC, { apply: true });
      await deps.verify(SPEC, {});
      assert.strictEqual(handed[1], backend, 'the verify is handed the lease\'s backend');
      await handedOver(handed[0], backend, () => disposals, 'the attempt');
    } else {
      await assert.rejects(deps.runBuild(SPEC, { apply: true }), refusal, `${what}: the attempt`);
      await assert.rejects(deps.verify(SPEC, {}), refusal, `${what}: the verify`);
      assert.deepStrictEqual(handed, [], `${what}: nothing ran`);
      // An attempt whose phases leave pages out wants no page backend.
      await deps.runBuild(SPEC, { apply: true, phases: ['app-shell'] });
      assert.deepStrictEqual(handed, [undefined], `${what}: no pages phase`);
    }
  }
  // The body itself, entered for an apply that may work pages and handed no page backend, refuses before it reads anything.
  const { createEngineEntry } = fresh(require.resolve('../../../../../../plugins/model-apps/scripts/host/sdk-build.js'));
  const touched = [];
  const sdk = new Proxy({}, { get: (_t, key) => { touched.push(String(key)); return undefined; } });
  const pair = createEngineEntry();
  await assert.rejects(inOwnFolder(pair.run)(SPEC, { apply: true }, pair.seal(Object.freeze({}), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: {} })), refusal);
  assert.deepStrictEqual(touched, [], 'nothing of the lease\'s SDK is read');
  assert.strictEqual(ambient, 0);
});

// The sign-in check as the command makes it (host/dataverse-auth.js preflightAuth): one WhoAmI with its headers through `deps.request` when
// one is given, else through the module's own request; a throw is inconclusive and does not stop the build. `seen` gets the own keys of
// the check's `deps` and the answer (or the failure) its request met; `answer` is what the WhoAmI request answers or throws.
function signInOverRequest(log, seen, answer = () => ({ status: 200, data: { OrganizationId: 'org-1' }, headers: { 'www-authenticate': 'Bearer' } })) {
  const real = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const dataverseRequest = async (u, method, apiPath) => {
    if (apiPath !== 'WhoAmI') throw new Error(`${method} ${apiPath} is not answered here`);
    log.push('WhoAmI');
    const a = answer();
    if (a instanceof Error) throw a;
    return a;
  };
  return { './host/dataverse-auth.js': { ...real, dataverseRequest,
    preflightAuth: async (env, deps) => {
      seen.push(Object.keys(deps));
      try { seen.push(await (deps.request || dataverseRequest)(env, 'GET', 'WhoAmI', null, { includeHeaders: true, token: 'token', ...(deps.transport || {}) })); return { ok: true }; } catch (error) { seen.push(error); return { ok: false, inconclusive: true, error: `the identity check could not reach ${env}: ${error.message}` }; }
    },
    readProvisionedLanguages: async () => { log.push('provisioned languages'); return [1033]; } } };
}

// As the root does when it is made: it reads the identity before any lease (a failed read is kept as what it rejected with), and keeps
// the languages member unread.
const bootstrappedHost = (base, fromRoot) => Object.freeze({ make: async (input) => {
  fromRoot.push(await input.bootstrap.whoAmI().catch((error) => ({ failed: error })), input.bootstrap.provisionedLanguages);
  return base.make(input);
} });

test('on the engine route the live identity is the sign-in check\'s own WhoAmI answer, headers included, and the provisioned languages are the entry\'s bootstrap read, each made at most once and shared with the root: one WhoAmI request per build, plain or changed-only', async () => {
  for (const [changedOnly, existing] of [[false, true], [true, true], [true, false]]) {
    const what = `${changedOnly ? 'a changed-only' : 'a plain'} apply of ${existing ? 'an existing' : 'a new'} app`;
    // Whether the app exists is what the live identity read finds (the first app query of either route); the collision discovery finds none,
    // so no destructive-apply preflight runs.
    const app = [{ appmoduleid: 'app-1' }];
    const log = [];
    const seen = [];
    const fromRoot = [];
    const base = fixtureEngineHost(log, { rows: (kind, entity) => (entity === 'appmodule' && (kind === 'post' || (kind === 'pre' && existing)) ? app : []) });
    const { run, input, bodies } = engineCommand(log, SPEC, { host: bootstrappedHost(base, fromRoot), changedOnly, modules: signInOverRequest(log, seen) });
    const out = await run.cli.exports.runBuildCommand(input);
    assert.strictEqual(out.ok, true, `${what}: ${JSON.stringify(out.payload).slice(0, 900)}`);
    assert.deepStrictEqual(seen[0], ['identityOnSuccess', 'transport', 'request', 'getToken'], `${what}: the engine route hands the sign-in check the request that keeps its answer`);
    assert.strictEqual(fromRoot[0], seen[1], `${what}: the root's identity is the sign-in check's answer, by identity`);
    assert.deepStrictEqual(fromRoot[0].headers, { 'www-authenticate': 'Bearer' }, `${what}: with its headers, so a claims challenge can be worded`);
    assert.deepStrictEqual(log.filter((l) => l === 'provisioned languages'), [], `${what}: no reader needed the provisioned languages, so none was read`);
    assert.strictEqual(await bodies[0].o.provisionedLanguages(), await fromRoot[1](), `${what}: the body's provisioned languages are the root's`);
    assert.deepStrictEqual(log.filter((l) => l === 'provisioned languages'), ['provisioned languages'], `${what}: the provisioned languages are read once, on first need`);
    assert.strictEqual(log.filter((l) => l === 'WhoAmI').length, 1, `${what}: the identity check is sent once, and the changed-only flow's identity reads are answered from it: ${JSON.stringify(log)}`);
  }
});

test('on the engine route a sign-in check that could not reach the environment stays failed: the root\'s identity read rejects with that same failure and nothing sends another WhoAmI', async () => {
  for (const changedOnly of [false, true]) {
    const log = [];
    const seen = [];
    const fromRoot = [];
    const unreachable = new Error('socket hang up');
    const { run, input } = engineCommand(log, SPEC, { host: bootstrappedHost(fixtureEngineHost(log), fromRoot), changedOnly, modules: signInOverRequest(log, seen, () => unreachable) });
    const out = await run.cli.exports.runBuildCommand(input);
    assert.strictEqual(out.ok, true, 'an inconclusive sign-in check does not stop the build, on either route');
    assert.strictEqual(seen[1], unreachable);
    assert.strictEqual(fromRoot[0].failed, unreachable, 'the root is handed the failure the sign-in check met, by identity');
    assert.deepStrictEqual(log.filter((l) => l === 'WhoAmI'), ['WhoAmI'], `${changedOnly ? 'changed-only' : 'plain'}: ${JSON.stringify(log)}`);
  }
});

// The organization's languages as the command reads them (host/dataverse-auth.js readProvisionedLanguages, logged as 'provisioned languages':
// 1033 and 3082), and its own language (1033); the authoring language is resolved by the real resolver (host/entity-provision.js
// resolveAuthoringLanguage), not the harness's double. The sign-in check is the one of signInOverRequest.
function languagesOverRequest(log) {
  const auth = signInOverRequest(log, [])['./host/dataverse-auth.js'];
  return {
    './host/dataverse-auth.js': { ...auth, readOrgLanguageCode: async () => 1033, readProvisionedLanguages: async () => { log.push('provisioned languages'); return [1033, 3082]; } },
    './host/entity-provision.js': require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js'),
  };
}
// The body's readers of the languages, as the body calls them with what it is handed (`provisionedLanguages`): the localized-label check
// before anything is written (host/entity-provision.js checkLocalizedLabelLanguages), and a dashboard write that adds a tile, which reads
// them for its settle (host/dashboard-reconcile.js tileCaptionLanguages).
const languageReaders = (spec, tile) => async (o) => {
  await require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js').checkLocalizedLabelLanguages(spec, o.provisionedLanguages);
  if (tile) await o.provisionedLanguages();
  return { ok: true, dryRun: false, created: {} };
};

test('the provisioned languages are read only when a reader needs them, once per build on the engine route', async () => {
  const labelled = { ...SPEC, entities: [{ ...SPEC.entities[0], displayName: { 1033: 'Order', 3082: 'Pedido' }, pluralName: { 1033: 'Orders', 3082: 'Pedidos' } }] };
  const cases = [
    ['no localized label and no new tile', SPEC, {}],
    ['a localized label', labelled, {}],
    ['a new dashboard tile', SPEC, { tile: true }],
    ['an explicit language', SPEC, { languageCode: 3082 }],
    ['an explicit language and a localized label', labelled, { languageCode: 3082 }],
  ];
  const reads = (log) => log.filter((l) => l === 'provisioned languages').length;
  for (const [what, spec, { tile = false, languageCode }] of cases) {
    const log = [];
    const { host, server } = await realRootHost(log);
    try {
      const { run, input } = engineCommand(log, spec, { host, work: languageReaders(spec, tile), modules: languagesOverRequest(log) });
      input.languageCode = languageCode;
      input.opts.env = input.env;
      const out = await run.cli.exports.runBuildCommand(input);
      assert.strictEqual(out.ok, true, `${what}, engine: ${JSON.stringify(out.payload).slice(0, 400)}`);
    } finally { await server.close(); }

    // Read only when a reader needs them (a localized label, a new tile, or an explicit language to check), and then once.
    assert.strictEqual(reads(log), tile || languageCode || spec === labelled ? 1 : 0, what);
  }
});

test('the engine route\'s identity read is refused, not sent, when the sign-in check sent nothing to answer from', async () => {
  const { engineBootstrap } = require('../../../../../../plugins/model-apps/engine/build/host-select.js');
  let sent = 0;
  const boot = engineBootstrap(async () => { sent += 1; return { status: 200 }; }, async () => null);
  await assert.rejects(boot.bootstrap.whoAmI(), { code: 'build-host-refused' });
  assert.strictEqual(sent, 0);
});
test('on the engine route declared business rules and process flows are taken in: with no workflow port handed, the body entered through the sealed entry builds on to the lease\'s SDK, for a fresh effect and a stored one alike, and no workflow effect is opened over the process', async (t) => {
  const { BUILD_ENTRY_CODES } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
  const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
  let opened = 0;
  t.mock.method(require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js'), 'runWithWorkflowEffect', async () => { opened += 1; throw new Error('a workflow effect was opened over the process'); });
  // The body and the workflow driver bind the opener when they load, so they are loaded again over the observed one and kept for the run
  // (the body loads the settlement modules only when a rule or a flow is reached).
  const chain = ['host/sdk-build.js', 'host/managed-feature-contract.js', 'host/workflow-drive.js', 'host/rule-settlement.js', 'host/bpf-settlement.js'].map((f) => require.resolve(`../../../../../../plugins/model-apps/scripts/${f}`));
  const kept = chain.map((f) => require.cache[f]);
  t.after(() => chain.forEach((f, i) => { if (kept[i]) require.cache[f] = kept[i]; else delete require.cache[f]; }));
  chain.forEach((f) => { delete require.cache[f]; });
  const { createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { configuration, configurationView } = require('../helpers/plain-configuration-lease.js');
  const was = { rules: DECLARED_FEATURES.rules, bpf: DECLARED_FEATURES.bpf };
  t.after(() => Object.assign(DECLARED_FEATURES, was));
  DECLARED_FEATURES.rules = true;
  DECLARED_FEATURES.bpf = true;
  const rule = { reconcile: 'declared', entity: 'contoso_order', name: 'Hide total' };
  const flow = { reconcile: 'declared', entity: 'contoso_order', name: 'Order flow' };
  // The bare SDK below answers nothing, so the build stops at its first phase, long before a rule or a flow is reached.
  const ranOn = (e) => e.code !== BUILD_ENTRY_CODES.REFUSED && /^solution failed/.test(e.message);
  for (const [what, extra] of [['a declared rule', { businessRules: [rule] }], ['a declared flow', { businessProcessFlows: [flow] }]]) {
    for (const stored of [false, true]) {
      const workspaceDir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'engine-workflow-'));
      t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
      if (stored) {
        // An earlier run's effect for the declaration, persisted and waiting to be sent.
        const store = openManagedBindings({ workspaceDir, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_hostprobe', solutionUniqueName: 'contoso' });
        const family = extra.businessRules ? 'rule' : 'bpf';
        const key = `${what}/key`;
        const rowId = '00000000-0000-0000-0000-0000000000a1';
        const attempt = store.prepareAttempt({ family, key, baseGeneration: null, root: { kind: family === 'rule' ? 'business-rule' : 'bpf', key, id: rowId }, knownScopes: [], declarationSha256: 'e'.repeat(64) });
        store.markSending(attempt, { proofVersion: 1, proofSchema: `${family}-v1`, rootId: rowId, baseProofSha256: null, sentProjectionSha256: 'b'.repeat(64), preservationSha256: 'c'.repeat(64), baseObservation: null, children: [] });
        store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family, key, rowId, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"1"' });
      }
      const touched = [];
      const sdk = new Proxy({}, { get: (_t, key) => { touched.push(String(key)); return undefined; } });
      const pair = createEngineEntry();
      const spec = { ...JSON.parse(JSON.stringify(SPEC)), ...extra };
      await assert.rejects(pair.run(spec, { apply: true, workspaceDir, env: 'https://contoso.crm.dynamics.com', genpage: Object.freeze({ dispose: async () => ({}) }) }, pair.seal(Object.freeze({ configuration }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: { configurationView } })), ranOn, `${what}, ${stored ? 'stored' : 'fresh'}`);
      assert.ok(touched.includes('queryRecords'), `${what}, ${stored ? 'stored' : 'fresh'}: the lease's SDK is read`);
      // It stops at the solution phase, before any rule or flow is written.
      assert.deepEqual(touched.filter((k) => /^(push|create|update|delete|patch|add|associate|publish)/i.test(k)), [], `${what}, ${stored ? 'stored' : 'fresh'}: nothing is written`);
    }
  }
  assert.strictEqual(opened, 0);
});

// A fixture host that records each call to its end (`settle`) and its outer settle, and how many of its leases' work were running then.
function tracedHost(log, calls, options) {
  const fixture = fixtureEngineHost(log, options);
  return Object.freeze({ make: async (input) => {
    const built = await fixture.make(input);
    let working = 0;
    return Object.freeze({
      ...built,
      withAttempt: (kind, work) => built.withAttempt(kind, async (lease) => { working += 1; try { return await work(lease); } finally { working -= 1; } }),
      settle: (outcome, before) => { calls.push({ hook: 'settle', working, outcome, before }); return built.settle(outcome, before); },
      settleOuter: (outcome) => { calls.push({ hook: 'settleOuter', working, outcome }); return built.settleOuter(outcome); },
    });
  } });
}
const changedOnlyNewApp = (kind, entity) => (kind === 'post' && entity === 'appmodule' ? [{ appmoduleid: 'app-made' }] : []);

test('on the engine route a build that applied is ended by the command with its certification read before the outer settle reports it', async () => {
  for (const changedOnly of [false, true]) {
    const what = changedOnly ? 'changed-only apply of a new app' : 'plain apply';
    const log = [];
    const calls = [];
    const { run, input } = engineCommand(log, SPEC, { changedOnly, rows: changedOnlyNewApp, host: tracedHost(log, calls, { rows: changedOnlyNewApp }), modules: identityOverLeases(log) });
    const out = await run.cli.exports.runBuildCommand(input);
    assert.strictEqual(out.ok, true, what);
    assert.deepStrictEqual(calls.map((c) => c.hook), ['settle', 'settleOuter'], `${what}: ended once, then settled`);
    const [end] = calls;
    assert.strictEqual(end.outcome.thrown, null, what);
    assert.strictEqual(end.outcome.r.ok, true, `${what}: ended with the build that applied`);
    // Only a changed-only apply of an app that had no id hands a read to the end (the identity its baseline records).
    assert.strictEqual(typeof end.before, changedOnly ? 'function' : 'undefined', `${what}: the certification read is handed to the end`);
    assert.ok(log.indexOf('end returned') < log.indexOf('settle returned, baseline absent'), what);
  }
});

test('on the engine route an advisory verify that cannot run is a warning: the build still succeeds and its root is ended with that success', async () => {
  const realVerify = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
  const verifySpecModule = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
  const log = [];
  const calls = [];
  const { run, input } = engineCommand(log, SPEC, { host: tracedHost(log, calls), modules: {
    './verify-model-app.js': { ...realVerify, readerFor: () => Object.freeze({}) },
    './host/verify-spec.js': { ...verifySpecModule, verifySpec: async () => { throw new Error('the verify read failed'); } },
  } });
  input.opts.verify = true;
  const out = await run.cli.exports.runBuildCommand(input);
  assert.strictEqual(out.ok, true, JSON.stringify(out.payload).slice(0, 400));
  assert.match(run.cli.stderrText(), /verify step could not run \(build itself succeeded\): the verify read failed/);
  assert.deepStrictEqual(calls.map((c) => [c.hook, c.outcome.thrown, c.outcome.r && c.outcome.r.ok]), [['settle', null, true], ['settleOuter', null, true]]);
  assert.ok(log.includes('post'), 'the verify ran in a post lease of its own');
});

test('on the engine route the first lease that fails to open ends the build: its work is not run and no lease is asked for again', async () => {
  for (const [what, checkCollisions, changedOnly, first] of [['the collision discovery', true, false, 'attempt'], ['the first attempt', false, false, 'attempt'], ['the live identity read of a changed-only apply', false, true, 'pre']]) {
    const log = [];
    // A lease member that cannot be made, with the shape of a transient answer: a retry would ask a root that refuses every later lease.
    const unmade = Object.assign(new Error('the isolated reader could not be made'), { statusCode: 503 });
    const { host, ends, server } = await realRootHost(log, { isolatedReader: () => { throw unmade; }, genpage: async () => Object.freeze({ dispose: async () => {} }), dryCreate: require('../helpers/build-root-witness.js').noDryCreate, ...require('../helpers/build-root-witness.js').noRootReads });
    try {
      const asked = [];
      const counted = Object.freeze({ make: async (input) => {
        const built = await host.make(input);
        return Object.freeze({ ...built, withAttempt: (kind, work) => { asked.push(kind); return built.withAttempt(kind, work); } });
      } });
      const { run, input, bodies } = engineCommand(log, SPEC, { host: counted, changedOnly, modules: identityOverLeases(log) });
      Object.assign(input.opts, { env: input.env, checkCollisions, maxRetries: 2, retryDelayMs: 0 });
      // A discovery that could not run is reported as the build's refusal; an attempt's failure is thrown.
      const out = await run.cli.exports.runBuildCommand(input).then((r) => ({ r }), (e) => ({ e }));
      assert.ok(out.e || out.r.ok === false, `${what}: the build fails`);
      const told = out.e ? `${out.e.message} ${out.e.cause ? out.e.cause.message : ''}` : JSON.stringify(out.r.payload);
      assert.ok(told.includes(unmade.message), `${what}: with the lease's failure: ${told.slice(0, 300)}`);
      assert.deepStrictEqual(asked, [first], `${what}: one lease is asked for, and no other`);
      assert.strictEqual(bodies.length, 0, `${what}: the build's work never ran`);
      assert.strictEqual(ends.length, 1, `${what}: the root is ended once`);
    } finally { await server.close(); }
  }
});

test('on the engine route a transient failure of a lease\'s work is retried: the next attempt runs in a lease of its own and the build succeeds', async () => {
  const log = [];
  const leases = [];
  const busy = Object.assign(new Error('the service is busy'), { statusCode: 503 });
  const work = (o, n) => { if (n === 1) throw busy; return { ok: true, dryRun: false, created: {} }; };
  const { run, input, bodies } = engineCommand(log, SPEC, { leases, work, modules: identityOverLeases(log) });
  Object.assign(input.opts, { checkCollisions: false, maxRetries: 1, retryDelayMs: 0 });
  const out = await run.cli.exports.runBuildCommand(input);
  assert.strictEqual(out.ok, true, JSON.stringify(out.payload).slice(0, 400));
  assert.strictEqual(bodies.length, 2, 'the work ran again');
  assert.deepStrictEqual(leases.map((l) => l.kind), ['attempt', 'attempt'], 'each attempt in a lease of its own');
});

test('a lease that fails to open is final, and its failure keeps what the original said of itself: its own fields, its code and the original as the cause', async () => {
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  // An original that calls itself transient, and carries an enumerable cause of its own: the carrier is still final, and its cause is the original.
  const unopened = Object.assign(new Error('the lease could not be opened'), { code: 'LEASE_UNMADE', phase: 'pre-build', statusCode: 503, nextStep: 'sign in again', transient: true, cause: new Error('the socket closed') });
  const built = Object.freeze({ connections: undefined, withAttempt: async () => { throw unopened; } });
  const deps = engineBuildDeps(built, async () => 'never', { opts: { checkCollisions: false }, verifyOver: async () => {}, disposed: () => {} });
  const error = await deps.runBuild({}, {}).then(() => null, (e) => e);
  assert.ok(error instanceof Error && error !== unopened, 'the failure is carried, not rethrown as it is');
  assert.strictEqual(error.transient, false, 'never retried');
  assert.strictEqual(error.cause, unopened);
  assert.deepStrictEqual([error.message, error.code, error.phase, error.statusCode, error.nextStep], [unopened.message, 'LEASE_UNMADE', 'pre-build', 503, 'sign in again']);
});

test('on the engine route no end and no outer settle is awaited inside a lease\'s work, however the build stops', async () => {
  for (const [what, options] of [['a success with a page verify', { spec: PAGE_SPEC }], ['a halt', { fails: true }], ['a changed-only apply of a new app', { changedOnly: true }]]) {
    const log = [];
    const calls = [];
    const { run, input } = engineCommand(log, options.spec || SPEC, { fails: options.fails, changedOnly: options.changedOnly, rows: changedOnlyNewApp, host: tracedHost(log, calls, { rows: changedOnlyNewApp }), modules: identityOverLeases(log) });
    await run.cli.exports.runBuildCommand(input).then(() => null, (e) => e);
    assert.deepStrictEqual(calls.map((c) => c.hook), ['settle', 'settleOuter'], what);
    assert.deepStrictEqual(calls.map((c) => c.working), [0, 0], `${what}: called with no lease's work running`);
  }
});
