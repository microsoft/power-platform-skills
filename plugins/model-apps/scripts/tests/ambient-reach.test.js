'use strict'; // @test area=architecture layer=entry kind=pin
// Which operation reaches which ambient gate store today, measured (helpers/als-census.js) and pinned.
//
// Seven stores in scripts/lib still carry a gate's context through AsyncLocalStorage: C configuration-transport.js,
// W workflow-effect-context.js, T app-theme-reads.js, R creates-stable-build.js, M managed-create-transport.js,
// D managed-feature-contract.js and P publication-barrier.js. Before a store can be replaced by an explicit route, every
// operation that enters or reads it has to be known, and so has every path no drive here reaches. This file pins both:
//
//   - REACH: per drive and operation, what each store did, as flags: E entered, A read while it held a value, e read
//     while empty, X held a value while the transport screened a send (enforcing), `-` driven and never touched. An
//     operation that starts to enter or read a store it did not before fails here, and the row is changed only by a
//     reviewed change.
//   - INSTANCES: how many store instances each drive's process made, per store, and that each store's instances all
//     come from one construction site. A second store made in one of the seven modules is a new ambient gate store.
//   - UNKNOWN: the paths none of these drives reaches. No drive gives evidence about them, so each is listed as
//     unknown, with what would settle it; none is claimed unreachable, and none may silently leave the list.
//   - Forced schedules pin what the ambient route does when the network and another writer interleave: a 412 that
//     arrives after the dispatch was marked unconfirmed (which changes nothing and allows no second send), a 5xx or 429
//     to a protected create while its store changes, and the gated writes that ARE retried and screened again at every send.
//
// Every drive runs in a disposable child, `node helpers/als-census.js --out <report> <script>`, so the census is in
// place before anything loads and the measured process is thrown away. The drives of this file run the same way, as
// `ambient-reach.test.js --drive <name> <folder> <result.json>`; the tests only read what the children wrote.
const fs = require('node:fs');
const path = require('node:path');

const DRIVE = process.argv[1] === __filename && process.argv[2] === '--drive'
  ? { name: process.argv[3], dir: process.argv[4], result: process.argv[5] }
  : null;
// The test runner and the temp-folder helper only in the test process: a drive is a plain script, and the helper
// registers its cleanup with node:test as it loads.
const test = DRIVE ? null : require('node:test');
const { makeTempDir } = DRIVE ? {} : require('./helpers/temp-dirs.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const CENSUS = path.join(__dirname, 'helpers', 'als-census.js');
const { STORES, flagsOf } = require('./helpers/als-census.js');
const COLUMNS = Object.keys(STORES);
const NONE = Object.freeze(Object.fromEntries(COLUMNS.map((s) => [s, '-'])));
const row = (flags = {}) => ({ ...NONE, ...flags });

// ---- What is pinned -------------------------------------------------------------------------------------------------

// The operation-closure driver: plan, build (inline verify and the data phase inside it), data plan and add, verify,
// teardown plan and apply over the lifecycle org, and last the teardown's apply on the engine route over an org of its
// own. Its build and plan go through build-model-app.js runBuildCommand, the
// command line's own composition (makeSdk for the build, the plan host for the plan), with a spec that has no stable creates and no protected configuration, so
// the stores are read, always empty, and nothing enters them. Its verify, data and teardown drives touch no store (the teardown
// plan through the registered operation, dispatched natively over the Node host's ports). The one exception is the build's publish of
// the plain dashboard it created (lib/dashboard-plain-publication.js), which enters the publication permit and is screened at the barrier.
const OP_DRIVER_REACH = {
  // The plan runs on the plan host (host/build-plan-host.js): no root and no gates, so it reads none of the configuration, workflow
  // or dashboard-receipt stores the older route read (always empty there); the publication barrier is still read, empty.
  'app.plan': row({ P: 'e' }),
  'app.build': row({ C: 'e', W: 'e', D: 'e', P: 'EAeX' }),
  'app.build>app.verify': row({ C: 'e', W: 'e', D: 'e', P: 'e' }),
  'app.build>data.add.phase': row({ C: 'e', W: 'e', D: 'e', P: 'e' }),
  'app.verify': row(),
  // The data phase runs only inside a build here (the row above); on its own it never touched a store.
  'data.add.phase': row(),
  'data.plan': row(),
  'data.add': row(),
  'app.teardown.plan': row(),
  'app.teardown': row(),
  // The teardown's apply on the engine route (main(), the command line's), driven last over an environment of its own: its root reads
  // no ambient gate store either.
  'app.teardown.engine': row(),
};
// The read-closure driver: every download scenario of download-trace.js and the lifecycle download through
// download-model-app.js main(). A download reaches no gate store: its theme capture has its explicit route.
const READ_DRIVER_REACH = {
  'app.read': row(),
  // Outside any operation: the builds of the lifecycle trail the driver downloads from. They are gated, as the command line's are, and
  // publish the plain dashboard they create under the publication permit (lib/dashboard-plain-publication.js); no read reaches a store.
  none: row({ P: 'EAeX' }),
};

// The command lines this file drives over the strict lifecycle org.
const COMMAND_LINE_REACH = {
  // A gated build of stable creates (views and charts declared, createIdentity "stable-v1"): the create run is entered
  // by the declared reconcile and read by the view and chart reconcilers; the publication permit is entered and screens
  // the publish sends at the barrier.
  'app.build gated, stable creates': row({ R: 'EA', P: 'EAeX' }),
  'app.download --include-managed': row(),
  // The plan is the engine's registered operation over the fake org (its socket stood in for), reading the workspace's receipts only.
  'app.teardown.plan (command line)': row(),
  // The apply runs on the engine route: its root screens every publish against the managed debt it was handed, and reads no ambient
  // gate store (the older route's publication barrier read the permit's store, empty, at each send).
  'app.teardown (command line)': row(),
  // A gated build of protected configuration: the configuration write and the managed create set are entered and
  // screen their sends; the barrier is read, empty (no stable creates, so no permit).
  'app.build gated, protected configuration': row({ C: 'EAeX', M: 'EAeX', P: 'e' }),
  'app.download --include-managed, protected configuration': row(),
  // create-connection-reference.js: the standalone connection reference create, a configuration write sent once; its
  // reads before the write enters the store find it empty.
  'connection-reference.create (command line)': row({ C: 'EAeX' }),
};
const LATE_412_REACH = {
  'workflow effect, late 412': row({ W: 'EAX' }),
  'workflow effect, fresh run after the late 412': row({ W: 'EAX' }),
  'workflow effect, controls': row({ W: 'EAX' }),
};
const STALE_CREATE_REACH = {
  'managed create, 503': row({ M: 'EAX' }),
  'managed create, 429': row({ M: 'EAX' }),
  'managed create, outside a create set': row({ M: 'e' }),
};
const RETRIED_WRITES_REACH = {
  'stable view create, 503': row({ P: 'e' }),
  'stable view create, 429': row({ P: 'e' }),
  'stable view create, service protection 429': row({ P: 'e' }),
  'stable view create, deadlock victim': row({ P: 'e' }),
  'publish, service protection 429': row({ P: 'e' }),
  'publish under a send permit, service protection 429': row({ P: 'EAX' }),
};

// Store instances per drive process. The module-level stores are made once per process; the create run (R) is made per
// stable build and the dashboard receipt (D) per managed feature contract, so theirs follow what the drive ran: the op driver's one D
// is its build's — its plan runs on the plan host (host/build-plan-host.js), which makes no managed feature contract.
const INSTANCES = {
  op: { C: 1, D: 1, M: 1, P: 1, W: 1 },
  read: { C: 1, M: 1, P: 1, W: 1 },
  'command-line': { C: 1, M: 1, P: 1, R: 1, W: 1 },
  'late-412': { W: 1 },
  'stale-create': { M: 1, W: 1 },
  'retried-writes': { P: 1 },
};

// Where an enforcing read was asked from: the store's module and the transport file that asked (lines are not pinned).
const SCREENED_FROM = {
  C: ['scripts/lib/configuration-transport.js <- engine/transport/send-hooks.js'],
  M: ['scripts/lib/managed-create-transport.js <- engine/transport/send-hooks.js'],
  P: ['scripts/lib/publication-barrier.js <- engine/transport/http-client.js'],
  W: ['scripts/lib/workflow-effect-context.js <- engine/context/workflow-effect-gate.js'],
};

// What no drive here reaches: no evidence either way. A path leaves this table only when a drive above reaches it and
// its row is pinned, and the list of ids below changes with it.
const UNKNOWN = [
  { id: 'page-fence', path: 'the page backend behind the standalone page fence (lib/genpage-sdk.js deps.publicationBarrier.gateRequest, from genpage.js and genpage-upload.js)', stores: 'P', evidence: 'none', settle: 'run genpage-upload.js main over a page server fake, with a managed store in the workspace, under the census' },
  { id: 'data-stage-standalone', path: 'the standalone data stage (build-model-app.js main --apply --stage data, a process of its own)', stores: 'C, M, W', evidence: 'none', settle: 'run the data stage command line child under als-census.js --out' },
  { id: 'theme', path: 'a build or a verify of a spec that declares an app theme (lib/app-theme-reads.js through engine/features/app/app-theme.js)', stores: 'T', evidence: 'none', settle: 'a gated build and a verify of a theme spec over helpers/app-theme-server.js, under the census' },
  { id: 'dashboard-in-flight', path: 'a build whose dashboard create is in flight (managed-feature-contract.js withDashboardCreateReceipt)', stores: 'D', evidence: 'none', settle: 'a gated build of a spec with a declared dashboard, under the census' },
  { id: 'workflow-resume', path: 'a build that resumes a pending workflow effect (managed-feature-contract.js entering runWithWorkflowEffect)', stores: 'W', evidence: 'none', settle: 'a gated build of a spec with a business rule whose state effect is left pending by an earlier run, under the census' },
  { id: 'teardown-managed-debt', path: 'a teardown that finds managed debt left by a build (lib/managed-standalone-fence.js withholding a publish)', stores: 'P', evidence: 'none', settle: 'the command line teardown over a workspace whose binding store holds an unconfirmed publish, under the census' },
  { id: 'gated-build-retry', path: 'a whole gated build whose writes are retried (5xx or a service-protection 429 on a gated build client); the client-and-gate rows of the retried-writes drive pin the screen per send', stores: 'C, M, P, W', evidence: 'none', settle: 'a gated build whose org answers 503 to the first send of each write, under the census, counting screens per logical call' },
  { id: 'two-live-entries', path: 'two entries of one store alive at once in an operation (declared views and charts reconciled side by side)', stores: 'R', evidence: 'none', settle: 'a gated build that reconciles a view and a chart concurrently, under the census (concurrent count per cell)' },
  { id: 'late-412-second-process', path: 'a 412 that a second writer of the same workspace makes late, in production (another process over the same binding store)', stores: 'W', evidence: 'none', settle: 'two processes over one workspace, one marking the dispatch unconfirmed while the other waits on its answer' },
];

// ---- Drives (run in a child, under the census) ----------------------------------------------------------------------

const TOKEN = 'test-token-0123456789abcdef';
const EXITED = Symbol('exited');
const SP = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const CONNECTION = { connectionId: 'conn-0001', connectorId: SP, displayName: 'SharePoint' };
const H = (c) => c.repeat(64);
const RULE = '33333333-3333-4333-8333-333333333333';
const VERSION = 'W/"7"';
const SERVICE_PROTECTION = JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } });
// A SQL deadlock victim: the service rolled the statement back, so the write did not run (its final SQL number is 1205).
const DEADLOCK_VICTIM = JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } });
const codeOf = (fn) => { try { fn(); } catch (e) { return e.code || e.name; } return null; };
const answered = (p) => p.then((r) => `answered ${r.status}`, (e) => `failed ${e.code || e.message}`);

// The spec of download-managed-lifecycle.test.js: one table, a declared view and chart, stable creates.
function stableSpec() {
  return {
    schemaVersion: 2, minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
    solution: { uniqueName: 'ContosoReview', displayName: 'Review', publisherPrefix: 'contoso' },
    app: { name: 'Review', uniqueName: 'contoso_review' },
    entities: [{
      schemaName: 'contoso_item', displayName: 'Item', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
    }],
    views: [{ entity: 'contoso_item', name: 'Items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] }],
    charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
  };
}
function configuredSpec() {
  const { views, charts, ...spec } = stableSpec();
  return {
    ...spec, minimumPluginVersion: '2.25.0', configurationIdentity: 'stable-v1',
    environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' }],
    connectionReferences: [{ logicalName: 'contoso_sp', connectorId: SP, name: 'SharePoint', description: 'Lists' }],
  };
}

// Gated builds, managed downloads, the command line teardown plan and apply, and the standalone connection reference
// create. Answers what each one ended with; the test asserts they all succeeded.
async function driveCommandLine(census, dir) {
  const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
  const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');
  const { loadCli } = require('./helpers/cli-harness.js');
  const { createConfigOrg } = require('./helpers/fake-config-org.js');
  const { main: downloadMain } = require('../download-model-app.js');
  const { PREFIX } = require('../lib/managed-bindings.js');
  const { readDeploymentBindings } = require('../lib/configuration-artifacts.js');
  const realAuth = require('../lib/dataverse-auth.js');
  const realHttp = require('../lib/sdk-http-client.js');
  const realPlan = require('../host/app-teardown-plan.js');
  const { requestHttp, requestReading } = require('../host/request-http.js');
  const { LOCAL_ANSWER_LIMITS } = require('../host/node-transport.js');
  const planSocket = (org) => {
    const transport = { request: org.request, getToken: () => TOKEN, sleep: async () => {} };
    return { http: requestHttp(transport), reading: requestReading(transport, { answerLimits: LOCAL_ANSWER_LIMITS }) };
  };
  const out = {};
  const ok = (name, value) => { out[name] = value; };

  // download-model-app.js main with --include-managed over the build's binding store: the managed download.
  const download = async (name, org, harness, extra = {}) => {
    const store = path.join(harness.workspaceDir, fs.readdirSync(harness.workspaceDir).find((f) => f.startsWith(PREFIX)));
    let emitted = null;
    await census.operation(name, () => downloadMain({
      argv: ['--env', org.origin, '--app', 'contoso_review', '--out', path.join(dir, name.replace(/\W+/g, '-')), '--include-managed', '--managed-manifest', store],
      stderr: { write: () => true }, exit: () => {}, emitResult: (good, payload) => { emitted = { ok: good, payload }; },
      preflightAuth: async () => ({ ok: true }), transport: harness.commandLineTransport(), ...extra,
    }));
    return emitted;
  };
  // The command line's own main, loaded with its socket, token and result printer stood in for (helpers/cli-harness.js).
  // `over`: requires that replace these (the teardown's apply, on the engine route over an in-memory socket of its own).
  const commandLine = (script, org, argv, over = {}) => {
    const emitted = [];
    const requires = {
      './lib/dataverse-auth.js': { ...realAuth, dataverseRequest: async () => { throw new Error('no raw Dataverse request is expected'); }, emitResult: (good, payload) => { emitted.push({ ok: good, payload }); throw EXITED; } },
      './lib/sdk-http-client.js': { ...realHttp, createAzHttpClient: (env, deps = {}) => realHttp.createAzHttpClient(org.origin, { ...deps, getToken: () => TOKEN, request: deps.request || org.request, sleep: async () => {} }) },
      // A preview takes the process socket and reads nothing of it; nothing else here sends on it.
      './host/node-transport.js': { nodeTransport: () => ({ request: org.request }), processSocket: () => ({ get agents() { throw new Error('no process socket is read here'); } }) },
      // The plan (no --apply) is the engine's registered operation, sent over its own socket: here, over the fake org, as the client above
      // is (request-http.js, the in-process transport port the download's tests use too).
      './host/app-teardown-plan.js': { ...realPlan, planForTeardown: (o) => realPlan.planForTeardown({ ...o, socket: planSocket(org) }) },
      ...over,
    };
    const cli = loadCli(path.join(PLUGIN, 'scripts', script), { requires, argv });
    return async (name) => {
      try { await census.operation(name, () => cli.main()); } catch (err) { if (err !== EXITED && !(err && err.exitCode !== undefined)) throw err; }
      return emitted[0] || { ok: false, payload: cli.stderrText() };
    };
  };

  {
    const org = createLifecycleOrg();
    const harness = createLifecycleHarness(org, path.join(dir, 'stable'));
    const built = await census.operation('app.build gated, stable creates', () => harness.build(stableSpec(), { gated: true }));
    ok('app.build gated, stable creates', { ok: built.result.ok });
    ok('app.download --include-managed', await download('app.download --include-managed', org, harness));
    const specFile = path.join(harness.appDir, 'app-spec.json');
    fs.writeFileSync(specFile, JSON.stringify(stableSpec()));
    const base = ['--env', org.origin, '--spec', `@${specFile}`, '--workspace', harness.workspaceDir];
    ok('app.teardown.plan (command line)', await commandLine('teardown-model-app.js', org, base)('app.teardown.plan (command line)'));
    // The apply as the command line runs it, on the engine route: over an in-memory socket in place of the process socket, its token
    // read from a fake Azure CLI, the entry's own Node transport denied (helpers/teardown-engine-route.js).
    const { engineRoute, removeAz } = require('./helpers/teardown-engine-route.js');
    const engine = engineRoute(org.request);
    try {
      ok('app.teardown (command line)', await commandLine('teardown-model-app.js', org, [...base, '--apply', '--allow-destructive'], engine.requires)('app.teardown (command line)'));
      if (engine.denied.length) throw new Error(`the apply reached a sender it must not: ${engine.denied.join(', ')}`);
    } finally {
      engine.close();
      removeAz();
    }
  }
  {
    const org = createLifecycleOrg({ configuration: true });
    const harness = createLifecycleHarness(org, path.join(dir, 'configured'));
    const spec = configuredSpec();
    const bindings = readDeploymentBindings({ EnvironmentVariables: [{ SchemaName: 'contoso_ApiBase', Value: 'https://value.contoso.example' }], ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: CONNECTION.connectionId, ConnectorId: SP }] }, spec);
    const built = await census.operation('app.build gated, protected configuration', () => harness.build(spec, { gated: true, configurationBindings: bindings, connections: [CONNECTION] }));
    ok('app.build gated, protected configuration', { ok: built.result.ok && bindings.errors.length === 0 });
    const downloaded = await download('app.download --include-managed, protected configuration', org, harness, { connections: async () => [{ ...CONNECTION }] });
    ok('app.download --include-managed, protected configuration', { ok: !!downloaded && downloaded.ok, restored: downloaded && downloaded.payload.managedConnectionReferences.restored });
  }
  {
    const org = createConfigOrg({ solution: { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso' } });
    ok('connection-reference.create (command line)', await commandLine('create-connection-reference.js', org, [org.origin, 'new_sp', SP])('connection-reference.create (command line)'));
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { ok: !!(v && v.ok), ...(v && v.restored ? { restored: v.restored } : {}) }]));
}

// A business rule's state effect, persisted and waiting to be sent, with the row version its PATCH must carry; clients
// over a gate as the command line makes it (ambient context) and a fake socket that records every physical send.
function effectHarness(dir) {
  const { openManagedBindings } = require('../lib/managed-bindings.js');
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { createWorkflowEffectGate } = require('../lib/workflow-effect-context.js');
  const ENV = 'https://contoso.crm.dynamics.com';
  const folder = fs.mkdtempSync(path.join(dir, 'effect-'));
  const open = () => openManagedBindings({ workspaceDir: folder, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
  const store = open();
  const key = 'account/hide';
  const attempt = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id: RULE }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(attempt, { proofVersion: 1, proofSchema: 'rule-v1', rootId: RULE, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  const effect = store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family: 'rule', key, rowId: RULE, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: VERSION });
  const sent = [];
  const gates = [];
  // What a fresh handle reads of the effect now; the dispatch token is random, so only whether one is held.
  const record = () => {
    const e = open().snapshot().envelope.workflowEffects.find((x) => x.token === effect.token);
    return { state: e.state, dispatch: e.dispatchToken ? 'held' : null };
  };
  // A client over a gate on `over` (the handle a run holds) whose socket answers `answer`.
  const clientOf = (answer, over = store) => {
    const gate = createWorkflowEffectGate({ store: over });
    gates.push(gate);
    return createAzHttpClient(ENV, {
      getToken: () => TOKEN, sleep: async () => {}, workflowEffectGate: gate,
      request: async (req) => { sent.push(`${req.method} ${new URL(req.url).pathname}`); return answer(); },
    });
  };
  // The late answers each client's gate kept as evidence (an older gate has no such list: null).
  const lateKept = () => gates.map((g) => (typeof g.lateAnswers === 'function'
    ? g.lateAnswers().map((x) => ({ status: x.status, dispatch: x.dispatchToken ? 'minted' : null }))
    : null));
  const patch = (client) => answered(client.patch(`${ENV}/api/data/v9.2/workflows(${RULE})`, { statecode: 1, statuscode: 2 }, { headers: { 'If-Match': VERSION } }));
  return { effect, sent, record, open, clientOf, lateKept, patch };
}

async function driveLate412(census, dir) {
  const { runWithWorkflowEffect } = require('../lib/workflow-effect-context.js');
  const out = {};
  {
    // The forced schedule: while the PATCH is out, another handle of the same binding store notes the dispatch's
    // outcome as unknown (as a recovering run would); then the service's 412 arrives.
    const h = effectHarness(dir);
    const seen = [];
    const client = h.clientOf(() => {
      seen.push(h.record());
      h.open().noteEffectOutcome(h.effect.token, 'unconfirmed');
      seen.push(h.record());
      return { statusCode: 412, headers: {}, body: '{"error":{"code":"0x80060882","message":"The version of the existing record doesn\'t match"}}' };
    });
    out.late = { answer: await census.operation('workflow effect, late 412', () => runWithWorkflowEffect(h.effect, () => h.patch(client))) };
    out.late.atTheSocket = seen;
    out.late.after = h.record();
    // A fresh run (a new handle, gate and client) reads the effect as the layers hold it and is screened by it.
    const again = h.open();
    const pending = again.snapshot().envelope.workflowEffects.find((x) => x.token === h.effect.token);
    const fresh = h.clientOf(() => ({ statusCode: 204, headers: {}, body: '' }), again);
    out.late.replay = await census.operation('workflow effect, fresh run after the late 412', () => runWithWorkflowEffect(pending, () => h.patch(fresh)));
    out.late.replayAfter = h.record();
    out.late.sent = h.sent;
    out.late.kept = h.lateKept();
  }
  await census.operation('workflow effect, controls', async () => {
    // A 412 in time (no other writer) is the service saying the write did not run: unsent again, correctly.
    const timely = effectHarness(dir);
    out.timely = { answer: await runWithWorkflowEffect(timely.effect, () => timely.patch(timely.clientOf(() => ({ statusCode: 412, headers: {}, body: '' })))), after: timely.record(), sent: timely.sent.length, kept: timely.lateKept() };
    // A 503 may sit in front of a write that ran: unconfirmed, and sent once.
    const unknown = effectHarness(dir);
    out.unknown = { answer: await runWithWorkflowEffect(unknown.effect, () => unknown.patch(unknown.clientOf(() => ({ statusCode: 503, headers: {}, body: '' })))), after: unknown.record(), sent: unknown.sent.length };
    // The same late answer noted for the dispatch it answers — what the explicit route gives the store — is refused as
    // stale. What the notes returned is kept and asserted by the test, outside the socket (a throw inside it would
    // only become an ambiguous answer).
    const named = effectHarness(dir);
    const noted = {};
    const client = named.clientOf(() => {
      const other = named.open();
      const { dispatchToken } = other.snapshot().envelope.workflowEffects.find((x) => x.token === named.effect.token);
      noted.unconfirmed = codeOf(() => other.noteEffectOutcome(named.effect.token, 'unconfirmed', { dispatchToken }));
      noted.late412 = codeOf(() => other.noteEffectOutcome(named.effect.token, 'definite-no-start', { dispatchToken }));
      return { statusCode: 500, headers: {}, body: '' };
    });
    out.named = { answer: await runWithWorkflowEffect(named.effect, () => named.patch(client)), noted, after: named.record(), sent: named.sent.length };
  });
  return out;
}

async function driveStaleCreate(census, dir) {
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { createDeferredManagedCreateGate, runWithManagedCreateSet } = require('../lib/managed-create-transport.js');
  const { ENV, URL_API, open, apiPlan, apiExpected, apiBody, apiClassifier } = require('./helpers/managed-rows.js');
  // One sending Custom API attempt, a gate bound to it (as build-model-app.js composes it for a build), and a client
  // whose socket answers `first` to the first send and 204 after.
  function createHarness(first) {
    const folder = fs.mkdtempSync(path.join(dir, 'create-'));
    const store = open(folder);
    const [token] = store.prepareAttemptSet([apiPlan()]);
    const [entry] = store.markAttemptSetSending([{ token, expected: apiExpected() }]);
    const gate = createDeferredManagedCreateGate();
    gate.bind(store);
    const sent = [];
    const raced = {};
    const request = async (req) => {
      sent.push(req.method);
      if (sent.length === 1) {
        // The forced schedule, while the POST is out: another handle of the same store tries to claim the attempt to
        // continue it under a new epoch, and prepares an unrelated create; then the service answers with a status the
        // client otherwise retries.
        const other = open(folder);
        raced.claim = codeOf(() => other.markAttemptSetSending([{ token, expected: apiExpected() }], { claim: 'continue' }));
        raced.prepared = other.prepareAttemptSet([apiPlan({ key: 'contoso_other', api: '44444444-4444-4444-8444-444444444444', req: '55555555-5555-4555-8555-555555555555' })]).length;
        return first;
      }
      return { statusCode: 204, headers: { 'OData-EntityId': `${URL_API}(11111111-1111-4111-8111-111111111111)` }, body: '' };
    };
    const client = createAzHttpClient(ENV, { getToken: () => TOKEN, request, sleep: async () => {}, workflowEffectGate: gate });
    const set = { store, entries: [entry], classify: apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' };
    const post = () => answered(client.post(URL_API, JSON.stringify(apiBody())));
    return { sent, raced, set, post };
  }
  const out = {};
  for (const first of [{ statusCode: 503, headers: {}, body: '' }, { statusCode: 429, headers: { 'Retry-After': '0' }, body: '' }]) {
    const h = createHarness(first);
    const [r, again] = await census.operation(`managed create, ${first.statusCode}`, async () => [await runWithManagedCreateSet(h.set, h.post), await runWithManagedCreateSet(h.set, h.post)]);
    out[first.statusCode] = {
      raced: h.raced, sent: h.sent, value: r.value, localError: r.localError ? r.localError.code : null,
      facts: r.facts.map((f) => [f.kind, f.outcome, f.status]), again: again.localError ? again.localError.code : null,
    };
  }
  const outside = createHarness({ statusCode: 503, headers: {}, body: '' });
  out.outside = { answer: await census.operation('managed create, outside a create set', () => outside.post()), sent: outside.sent };
  return out;
}

// Gated writes the client retries, each screened by the publication barrier at every physical send: the create of a
// pinned stable view (creates-stable-build.js pins its draft) and a PublishXml refused by the service protection limits.
async function driveRetriedWrites(census) {
  const { createAzHttpClient } = require('../lib/sdk-http-client.js');
  const { createPublicationBarrier } = require('../lib/publication-barrier.js');
  const ENV = 'https://contoso.crm.dynamics.com';
  const VIEW = 'a1d1e2a3-8ac8-5f10-8300-6ddd477124af';
  const entitiesOf = (body) => [...JSON.parse(body).ParameterXml.matchAll(/<entity>(\w+)<\/entity>/g)].map((m) => m[1]);
  const publishOf = (tables) => ({ ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>` });
  const clientOver = (request) => createAzHttpClient(ENV, { getToken: () => TOKEN, sleep: async () => {}, request });
  const out = {};
  // A view create is re-sent only after an answer that proves it did not run: a 503 or a bare 429 may sit in front of
  // a create that ran, so it is sent once; a service-protection 429 or a deadlock victim is rolled back and re-sent.
  const firsts = [
    ['503', { statusCode: 503, headers: {}, body: '' }],
    ['429', { statusCode: 429, headers: { 'Retry-After': '0' }, body: '' }],
    ['service protection 429', { statusCode: 429, headers: { 'Retry-After': '0', 'content-type': 'application/json' }, body: SERVICE_PROTECTION }],
    ['deadlock victim', { statusCode: 500, headers: { 'content-type': 'application/json' }, body: DEADLOCK_VICTIM }],
  ];
  for (const [name, first] of firsts) {
    const barrier = createPublicationBarrier();
    const body = { name: 'Items', fetchxml: '<fetch/>', savedqueryid: VIEW };
    let matched = 0;
    barrier.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: VIEW, matches: (b) => { matched += 1; return JSON.stringify(b) === JSON.stringify(body); } });
    const wire = [];
    const client = clientOver(barrier.gateRequest(async (req) => {
      wire.push(String(req.body));
      return wire.length === 1 ? first : { statusCode: 204, headers: { 'OData-EntityId': `${ENV}/api/data/v9.2/savedqueries(${VIEW})` }, body: '' };
    }));
    const answer = await census.operation(`stable view create, ${name}`, () => answered(client.post(`${ENV}/api/data/v9.2/savedqueries`, body)));
    out[`view ${name}`] = { answer, matched, sent: wire.length, samePayload: new Set(wire).size === 1 };
  }
  {
    // account is blocked before the publish; contact is blocked while the first send is out.
    const barrier = createPublicationBarrier();
    barrier.block('account', 'a form that is not yet proved');
    const wire = [];
    const client = clientOver(barrier.gateRequest(async (req) => {
      wire.push(entitiesOf(String(req.body)));
      if (wire.length === 1) {
        barrier.block('contact', 'a form that is not yet proved');
        return { statusCode: 429, headers: { 'Retry-After': '0' }, body: SERVICE_PROTECTION };
      }
      return { statusCode: 204, headers: {}, body: '' };
    }));
    const answer = await census.operation('publish, service protection 429', () => answered(client.post(`${ENV}/api/data/v9.2/PublishXml`, publishOf(['account', 'contact', 'lead']))));
    out.publish = { answer, wire };
  }
  {
    const barrier = createPublicationBarrier();
    const scope = { type: 'table', table: 'contact' };
    barrier.hold('own', [scope], ['11111111-1111-4111-8111-111111111111'], 'form main (its publish is being sent)');
    const wire = [];
    const events = [];
    const gate = barrier.gateRequest(async (req) => { wire.push(entitiesOf(String(req.body))); return { statusCode: 429, headers: { 'Retry-After': '0' }, body: SERVICE_PROTECTION }; });
    const client = clientOver((req) => gate(req).then((a) => { events.push(a.statusCode); return a; }));
    const answer = await census.operation('publish under a send permit, service protection 429', () => barrier.withSendPermit({ token: 'own', scope, onDispatch: () => events.push('dispatch') }, () => answered(client.post(`${ENV}/api/data/v9.2/PublishXml`, publishOf(['contact'])))));
    out.permit = { answer, wire, events };
  }
  return out;
}

// The census's own install and uninstall, in a bare child (no census around it).
async function driveSelfCheck() {
  const hooks = require('node:async_hooks');
  const { installAlsCensus, activeCensus } = require('./helpers/als-census.js');
  const proto = hooks.AsyncLocalStorage.prototype;
  const original = { run: proto.run, getStore: proto.getStore, Class: hooks.AsyncLocalStorage };
  const before = new hooks.AsyncLocalStorage();
  const a = installAlsCensus();
  const second = codeOf(() => installAlsCensus()) || 'installed twice';
  // A module loaded under the install has its store seen made (W); a store made before the install and used after it
  // is not named after where it was used, but `unattributed`.
  require('../lib/workflow-effect-context.js');
  before.run({}, () => before.getStore());
  const preInstall = Object.keys(a.report().stores);
  const first = a.uninstall();
  const again = a.uninstall();
  const b = installAlsCensus();
  const stale = a.uninstall();
  const bActive = activeCensus() === b && proto.run !== original.run;
  b.uninstall();
  return {
    second, preInstall, first, again, stale, bActive,
    restored: proto.run === original.run && proto.getStore === original.getStore && hooks.AsyncLocalStorage === original.Class && activeCensus() === null,
  };
}

const DRIVES = { 'command-line': driveCommandLine, 'late-412': driveLate412, 'stale-create': driveStaleCreate, 'retried-writes': driveRetriedWrites, 'self-check': driveSelfCheck };

async function runDrive({ name, dir, result }) {
  const { activeCensus } = require('./helpers/als-census.js');
  try {
    const census = activeCensus();
    if (!census && name !== 'self-check') throw new Error('a drive runs under the census (node helpers/als-census.js --out <report> ...)');
    // Everything the drives print goes nowhere a test reads: only what they reach and answer is measured.
    fs.writeFileSync(result, JSON.stringify(await DRIVES[name](census, dir)));
  } catch (err) {
    fs.writeFileSync(result, JSON.stringify({ driveError: String((err && err.stack) || err) }));
    process.exitCode = 1;
  }
}

// ---- Tests ----------------------------------------------------------------------------------------------------------

// Runs `args` in a disposable child (under the census unless `bare`) and answers its census report, its result file
// (drives of this file) or the JSON line it printed (the closure drivers).
function child(name, args, { bare = false } = {}) {
  const dir = makeTempDir(`ambient-reach-${name}-`);
  const report = path.join(dir, 'census.json');
  const result = path.join(dir, 'result.json');
  const env = { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir };
  // A child of `node --test` that inherits NODE_TEST_CONTEXT reports to its parent's runner instead of running as a run
  // of its own (helpers/op-closure-baseline.js runDriver does the same).
  for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'OP_CLOSURE_OUT', 'OP_CLOSURE_COVERAGE']) delete env[k];
  const argv = [...(bare ? [] : [CENSUS, '--out', report]), ...args.map((a) => (a === '<dir>' ? dir : a === '<result>' ? result : a))];
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, argv, { cwd: PLUGIN, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d; });
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.on('error', reject);
    proc.on('close', (code) => {
      const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
      const out = read(result);
      // The closure drivers print their builds' progress on stdout: their measurement is the one line that is JSON.
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith('{'));
      if (code !== 0 || (!bare && !fs.existsSync(report))) {
        return reject(new Error(`${name} failed (${code}):\n${(out && out.driveError) || ''}\n${stderr.slice(-4000)}`));
      }
      resolve({ census: bare ? null : read(report), result: out, printed: line ? JSON.parse(line) : null });
    });
  });
}

// Every child starts once, together, the first time a test asks for one.
let started = null;
function measured(name) {
  if (!started) {
    const drive = (n, opts) => child(n, [__filename, '--drive', n, '<dir>', '<result>'], opts);
    started = {
      op: child('op', [path.join(__dirname, 'helpers', 'op-closure-driver.js')]),
      read: child('read', [path.join(__dirname, 'helpers', 'read-closure-driver.js')]),
      ...Object.fromEntries(['command-line', 'late-412', 'stale-create', 'retried-writes'].map((n) => [n, drive(n)])),
      'self-check': drive('self-check', { bare: true }),
    };
    // A rejected child is reported by the test that awaits it; none may become an unhandled rejection meanwhile.
    for (const p of Object.values(started)) p.catch(() => {});
  }
  return started[name];
}

// The reach table of a census report: a row per operation it saw and per operation in `ran`, all seven stores.
function reachOf(report, ran = []) {
  const table = {};
  for (const op of ran) table[op] = row();
  for (const [op, cells] of Object.entries(report.ops)) {
    table[op] = row();
    for (const [store, cell] of Object.entries(cells)) table[op][store] = flagsOf(cell);
  }
  return table;
}

// What a report says beyond the flags, and must stay as it is: no store but the seven, every store instance seen
// constructed and, per store, made at one site only, as many instances as pinned; no entry nested in an entry of the
// same store, no two entries of one store alive at once, no read after its entry ended, and each enforcing read asked
// from a send path this file names.
function assertShape(assert, report, drive) {
  const strangers = [...Object.keys(report.stores), ...Object.values(report.ops).flatMap(Object.keys)].filter((s) => !COLUMNS.includes(s));
  assert.deepEqual([...new Set(strangers)], [], `${drive}: an ambient store that is not one of the seven (or one whose construction was not seen) was made or used — a new ambient gate store needs review`);
  const counts = {};
  for (const [store, meta] of Object.entries(report.stores)) {
    counts[store] = meta.instances.length;
    assert.deepEqual([...new Set(meta.instances.map((i) => i.constructed))], ['seen'], `${drive} ${store}: every instance seen constructed`);
    const sites = [...new Set(meta.instances.map((i) => i.site))];
    assert.equal(sites.length, 1, `${drive} ${store}: made at one site only, not ${sites.join(', ')} — a second store in the module is a new ambient gate store`);
    assert.ok(sites[0].startsWith(`${STORES[store]}:`), `${drive} ${store}: made in ${STORES[store]}, not ${sites[0]}`);
  }
  assert.deepEqual(counts, INSTANCES[drive], `${drive}: store instances made in the process`);
  for (const [op, cells] of Object.entries(report.ops)) {
    for (const [store, c] of Object.entries(cells)) {
      assert.deepEqual([c.nested, c.concurrent, c.late], [0, 0, 0], `${drive} ${op} ${store}: nested, concurrent and late entries`);
      const from = [...new Set(c.enforcingSites.map((s) => s.replace(/:\d+/g, '')))].sort();
      if (c.enforcing) assert.deepEqual(from, SCREENED_FROM[store], `${drive} ${op} ${store}: where its enforcing reads were asked from`);
    }
  }
}

function defineTests() {
  const assert = require('node:assert/strict');
  const opts = { timeout: 300000 };

  test('the operation drivers reach the stores they reached before, and make the store instances they made before', opts, async () => {
    const [op, read] = await Promise.all([measured('op'), measured('read')]);
    assertShape(assert, op.census, 'op');
    assertShape(assert, read.census, 'read');
    // An operation the driver ran: by an entry of the command line's, or in a scope (the teardown plan is dispatched natively, so it
  // has no entry run of its own).
  assert.deepEqual(reachOf(op.census, Object.keys({ ...op.printed.runs, ...op.printed.scoped })), OP_DRIVER_REACH);
    assert.ok(read.printed.runs >= 10, `the read driver read ${read.printed.runs} time(s); expected at least 10`);
    assert.deepEqual(reachOf(read.census, ['app.read']), READ_DRIVER_REACH);
  });

  test('the gated builds, the managed downloads, the command line teardown and the connection reference create reach the stores they reached before', opts, async () => {
    const { census, result } = await measured('command-line');
    assert.deepEqual(result, {
      ...Object.fromEntries(Object.keys(COMMAND_LINE_REACH).map((k) => [k, { ok: true }])),
      'app.download --include-managed, protected configuration': { ok: true, restored: ['contoso_sp'] },
    });
    assertShape(assert, census, 'command-line');
    assert.deepEqual(reachOf(census, Object.keys(COMMAND_LINE_REACH)), COMMAND_LINE_REACH);
  });

  test('every path no drive reaches stays listed as unknown — no evidence, never unreachable — with what would settle it', () => {
    assert.deepEqual(UNKNOWN.map((u) => u.id), ['page-fence', 'data-stage-standalone', 'theme', 'dashboard-in-flight', 'workflow-resume', 'teardown-managed-debt', 'gated-build-retry', 'two-live-entries', 'late-412-second-process']);
    const driven = new Set([OP_DRIVER_REACH, READ_DRIVER_REACH, COMMAND_LINE_REACH, LATE_412_REACH, STALE_CREATE_REACH, RETRIED_WRITES_REACH].flatMap(Object.keys));
    for (const entry of UNKNOWN) {
      assert.deepEqual(Object.keys(entry), ['id', 'path', 'stores', 'evidence', 'settle']);
      assert.equal(entry.evidence, 'none', `${entry.id}: an unknown path has no evidence; a driven one is a reach row`);
      assert.equal(driven.has(entry.id), false);
      for (const store of entry.stores.split(', ')) assert.ok(COLUMNS.includes(store), `${entry.id}: ${store} is one of the seven stores`);
      assert.ok(entry.settle.length > 0);
    }
    assert.doesNotMatch(JSON.stringify(UNKNOWN), /unreachable|never reached|cannot reach/i, 'an unexercised path is unknown, never unreachable');
  });

  test('a 412 that arrives after the dispatch was marked unconfirmed changes nothing: the effect stays unconfirmed, the answer is kept as evidence, and a fresh run does not send it again', opts, async () => {
    const { census, result } = await measured('late-412');
    assertShape(assert, census, 'late-412');
    assert.deepEqual(reachOf(census, Object.keys(LATE_412_REACH)), LATE_412_REACH);
    const { late, timely, unknown, named } = result;
    // At the socket, before the 412 is returned: the dispatch is out, then another handle marks it unconfirmed.
    assert.deepEqual(late.atTheSocket, [{ state: 'dispatching', dispatch: 'held' }, { state: 'unconfirmed', dispatch: 'held' }]);
    // The client hands a non-2xx answer of a write sent once back to its caller as the answer.
    assert.equal(late.answer, 'answered 412');
    // The gate notes the 412 for the dispatch it was sent for; the record no longer holds that dispatch as out, so the
    // store refuses the note as stale and the unknown outcome stands. The gate keeps the answer as evidence.
    assert.deepEqual(late.after, { state: 'unconfirmed', dispatch: 'held' });
    assert.deepEqual(late.kept[0], [{ status: 412, dispatch: 'minted' }]);
    // A fresh run reads the effect as unconfirmed, and its screen refuses the PATCH before anything leaves: one send.
    assert.equal(late.replay, 'failed managed-workflow-effect-mismatch');
    assert.deepEqual(late.replayAfter, { state: 'unconfirmed', dispatch: 'held' });
    assert.deepEqual(late.kept[1], []);
    assert.deepEqual(late.sent, [`PATCH /api/data/v9.2/workflows(${RULE})`]);

    // Controls. A 412 in time (no other writer) is the service saying the write did not run: unsent again, as before.
    assert.deepEqual(timely, { answer: 'answered 412', after: { state: 'definitely-unsent', dispatch: null }, sent: 1, kept: [[]] });
    // A 503 may sit in front of a write that ran: unconfirmed, and sent once.
    assert.deepEqual(unknown, { answer: 'answered 503', after: { state: 'unconfirmed', dispatch: 'held' }, sent: 1 });
    // The late answer noted for the dispatch it answers is refused as stale, and the unknown outcome stands; the call
    // itself received the answer its socket gave.
    assert.deepEqual(named.noted, { unconfirmed: null, late412: 'managed-effect-outcome-stale' });
    assert.deepEqual([named.answer, named.after, named.sent], ['answered 500', { state: 'unconfirmed', dispatch: 'held' }, 1]);
  });

  test('a protected create answered 503 or 429 while its store changed under it is not sent again: inside a create set every write is sent once', opts, async () => {
    const { census, result } = await measured('stale-create');
    assertShape(assert, census, 'stale-create');
    assert.deepEqual(reachOf(census, Object.keys(STALE_CREATE_REACH)), STALE_CREATE_REACH);
    for (const status of [503, 429]) {
      const r = result[status];
      // The attempt's epoch cannot move while a send of it may be out: the store refuses the claim. The store itself
      // did change (the unrelated create was prepared).
      assert.deepEqual(r.raced, { claim: 'managed-settlement-pending', prepared: 1 }, `${status}: the race`);
      // TODAY: one physical send. The gate makes every request of the set send-once (engine/transport/send-hooks.js),
      // so the client's transient retry never runs and nothing is re-sent against the changed store; the answer reaches
      // the caller and the rows' outcome stays unknown. A later scope sending the same rows is refused before anything
      // leaves.
      assert.deepEqual(r, {
        raced: r.raced, sent: ['POST'], value: `answered ${status}`, localError: null,
        facts: [['customApi', 'unknown', status], ['customApiRequestParameter', 'unknown', status]], again: 'managed-create-request-mismatch',
      }, `${status}`);
    }
    // Control: the same POST outside a create set is the client's ordinary write, retried after a 503.
    assert.deepEqual(result.outside, { answer: 'answered 204', sent: ['POST', 'POST'] });
  });

  test('retried gated writes are screened again at every physical send: a pinned stable view create and a publish under service protection', opts, async () => {
    const { census, result } = await measured('retried-writes');
    assertShape(assert, census, 'retried-writes');
    assert.deepEqual(reachOf(census, Object.keys(RETRIED_WRITES_REACH)), RETRIED_WRITES_REACH);
    // A 503 or a bare 429 may sit in front of a view create that ran: the answer is delivered, one send, one pin match.
    for (const status of [503, 429]) assert.deepEqual(result[`view ${status}`], { answer: `answered ${status}`, matched: 1, sent: 1, samePayload: true }, `view ${status}`);
    // The pinned create is checked against its draft at each send (no send-once): after a service-protection 429 or a
    // deadlock victim (rolled back, so not run) it is re-sent with the same payload, and the pin matched both times.
    for (const name of ['service protection 429', 'deadlock victim']) assert.deepEqual(result[`view ${name}`], { answer: 'answered 204', matched: 2, sent: 2, samePayload: true }, `view ${name}`);
    // A PublishXml refused by the service protection limits is retried, and the retry is cut again against the blocks
    // that hold NOW: account was blocked before the first send, contact while it was out.
    assert.deepEqual(result.publish, { answer: 'answered 204', wire: [['contact', 'lead'], ['lead']] });
    // Under a one-shot send permit the client retries too, but the second attempt is answered locally (sent once): one
    // wire send.
    assert.deepEqual(result.permit, { answer: 'answered 409', wire: [['contact']], events: ['dispatch', 429, 409] });
  });

  test('the census installs once per process, uninstalls idempotently, never undoes a later install, and names no store it did not see made', opts, async () => {
    const { result } = await measured('self-check');
    assert.deepEqual(result, {
      second: 'Error', preInstall: ['W', 'unattributed'], first: true, again: false, stale: false, bActive: true, restored: true,
    });
  });
}

if (DRIVE) runDrive(DRIVE);
else defineTests();
