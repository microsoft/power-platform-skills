'use strict'; // @test area=build layer=unit kind=behaviour
// A declared view's or chart's managed settle on the engine route (creates-stable-build.js settle and recoverUndeclared, called by
// the build's views and charts phases). A view or chart has no workspace scope of its own: it settles on the bound runner of the
// lease's PROVISION base workspace (`bound.runners('provision')`, engine/build/managed-lifecycle.js), so the attempt is observed
// (marked with a send window), windowed, committed and ended on that base's private selection, never a dashboard scope's and
// never the ambient contract's unobserved route. The family hands the runner no owner or send observer of its own. With no
// runner handed (today's route) the settle is today's, with the build's own send observer.
// A row's solution membership is sent through the sender the lifecycle hands over the attempt's own window (the direct add for a
// new root, the build's checked add otherwise), never the build's own SDK; a recovery, a no-op and today's route get none.
// The site wiring runs the real build (host/sdk-build.js) over the fake build org with a stand-in carrier; the lifecycle runs on
// the real lease publication, dispatch and binding store (helpers/bound-runner-lease.js, helpers/epoch-grant-lease.js), with
// the family's own plan, apply and membership, its preflight and proof stood in and its change one POST through the run's view.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
// The engine route is sealed here with this build's own publication barrier as the root's (`publicationBarrier` of the lease):
// with `gate` it gates the fake org's transport, standing in for the gated barrier the root hands; without, it gates no
// transport, and a stable create stops at its draft's tie to the request (creates-stable-build.js materialised): pinned below.
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
// A test that reads the store's writes sets `storeTap`: the store the build opens is then handed out through it. The build opens it
// through the rules its binding-group openers make over the writer's file store (engine/build/writer/binding-groups.js), so each set
// of rules made from here on has its opener wrapped.
const rulesModule = require('../../../../../../plugins/model-apps/engine/managed/managed-bindings.js');
const { createManagedBindings } = rulesModule;
let storeTap = null;
rulesModule.createManagedBindings = (...args) => {
  const rules = createManagedBindings(...args);
  const { openManagedContext } = rules;
  rules.openManagedContext = (...a) => { const ctx = openManagedContext(...a); return storeTap && ctx && ctx.store ? { ...ctx, store: storeTap(ctx.store) } : ctx; };
  return rules;
};
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createStableCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { gatedClient } = require('../helpers/gated-fake-client.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { lease, halt, errorOf, codesOf, H, APP, FP } = require('../helpers/bound-runner-lease.js');
const { compileViewIntent } = require('../../../../../../plugins/model-apps/engine/contract/view-reconcile.js');
const G = require('../helpers/epoch-grant-lease.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { standInTablePublication } = require('../helpers/stand-in-table-publication.js');

const SOLUTION = 'ContosoStable';
const ENTITIES = { contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } } };
const VIEW_KEY = 'contoso_item/Declared Items';
const CHART_KEY = 'contoso_item/By Kind';
const spec = (extra = {}) => ({
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
  app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' },
  createIdentity: 'stable-v1',
  entities: [{
    schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }],
  }],
  views: [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code'] }],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
  ...extra,
});

// One build of the views and charts phases over a fresh fake org. The SDK's own `addSolutionComponent` is wrapped to record each
// call; `bound` is the engine route's carrier, sealed through an engine entry pair (absent on today's route, which gets the CLI's
// transport shape: the barrier with the send observer inside it). The org holds the spec's solution, so a run's checked membership
// reads what it lists: a solution it cannot find reads as unknown, and every checked add would be made.
async function build(bound, { org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } }), dir = makeTempDir('stable-runner-'), gate = true, onSdk = () => {}, extra = {}, port = null } = {}) {
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  let client = bound ? org.httpClient : gatedClient(org, barrier, sendObserver);
  if (bound && gate) client = gatedClient(org, barrier);
  const httpClient = Object.fromEntries(['get', 'post', 'patch', 'put', 'delete'].map((m) => [m, (...a) => client[m](...a)]));
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient });
  await sdk.initWorkspace();
  const sdkAdds = [];
  const own = sdk.addSolutionComponent.bind(sdk);
  sdk.addSolutionComponent = (...a) => { sdkAdds.push(a); return own(...a); };
  onSdk(own);
  const mark = org.calls.length;
  handedPort = port;
  let err;
  try {
    const opts = { apply: true, publish: false, workspaceDir: dir, appDir: dir, env: org.origin, warn: () => {}, phases: ['views', 'charts'] };
    if (!bound) await runSdkBuild(spec(extra), { ...opts, sdk, publicationBarrier: barrier, sendObserver });
    else {
      // The engine body asks its lease's configuration carrier before its first write, so the pair hands the plain-lease
      // carrier and port (helpers/plain-configuration-lease.js) beside the test's own runners: the spec has no configuration.
      // A view's table publish is the lease's: the stand-in's publication, on this build's barrier.
      const table = standInTablePublication(barrier);
      const pair = createEngineEntry();
      await pair.run(spec(extra), opts, pair.seal(Object.freeze({ configuration, publication: table.publication }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, publicationBarrier: barrier, bound: { ...bound, configurationView, workspaces: (scope) => (scope && scope.purpose === 'managed-table' ? table.workspaces(scope) : bound.workspaces(scope)) } }));
    }
  } catch (e) {
    err = e;
  } finally {
    handedPort = null;
  }
  const writes = org.calls.slice(mark).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
  return { err, sdkAdds, org, dir, writes };
}

// The engine route's carrier, standing in for the root's: `runners(base)` answers a runner that records the arguments the
// family's settle handed it and runs the real contract, handing `membership` as the second argument of the membership callback.
// A runner the family seals (`sealApply`) is sealed over a run that hands each create to the port it bound, as the lifecycle's does.
function standIn(membership) {
  const asked = [];
  const seen = [];
  const order = [];
  const sealed = (args) => (args.sealApply ? { apply: args.sealApply((p) => (request, execute) => p.run(request, execute)) } : {});
  const bound = {
    runners: (base) => { asked.push(`runners:${base}`); return (args) => { seen.push(args); return runManagedFeature({ ...args, ...sealed(args), ensureMembership: async (arg, ...rest) => { await args.ensureMembership(arg, ...(rest.length ? rest : [membership])); order.push('returned'); } }); }; },
    workspaces: (scope) => { asked.push(`workspaces:${scope && scope.purpose}`); throw new Error('a view or chart has no workspace scope'); },
  };
  return { bound, asked, seen, order };
}

// The root hands the engine route no creation port yet, so an engine create is refused at plan (pinned below). To reach what
// follows, a test sets `handedPort` and the stable adapter the build makes is handed it as the root will. A creation port has the
// lease's shape: `run({kind, key, id}, work)`, its `work` handed a frozen child of exactly `materialised` (the adapter's own pin of
// the request to its draft) and `pushArtifact` (the build's SDK push); `runs` keeps each target.
const stableModule = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
let made = null;
let handedPort = null;
// The adapter runs each create scoped (runScoped): its own `materialised` is handed to that create's work, never found in an
// ambient store, so the stand-in port pins through the one its row's create was handed (`scopes`, by the row id).
const scopes = new Map();
stableModule.createStableCreates = (args, runFeature, ...rest) => {
  made = { sdk: args.sdk, stable: createStableCreates(args, runFeature, ...(runFeature && handedPort ? [handedPort] : rest)) };
  const runScoped = made.stable.port.runScoped;
  made.stable.port.runScoped = (request, execute) => runScoped(request, (ids, create) => { scopes.set(String(ids.id).toLowerCase(), create); return execute(ids, create); });
  return made.stable;
};
function creationPort() {
  const runs = [];
  const port = {
    run: async (target, work) => {
      runs.push(`${target.kind} ${target.key}`);
      return work(Object.freeze({ materialised: (a) => scopes.get(String(a.id).toLowerCase()).materialised(a), pushArtifact: (kind, id) => made.sdk.pushArtifact(kind, id) }));
    },
  };
  return { port, runs };
}

test('on the engine route the views and charts phases settle each declared view and chart on the provision base\'s bound runner, handing it none of the build\'s own keys', async () => {
  const c = creationPort();
  const s = standIn({ addSolutionComponent: async () => undefined });
  const { err } = await build(s.bound, { port: c.port });
  assert.equal(err, undefined, err && err.stack);
  assert.deepEqual(s.asked, ['runners:provision'], 'the provision base\'s runner, asked once, never a dashboard scope\'s');
  assert.deepEqual(s.seen.map((a) => `${a.family} ${a.key}`), [`view ${VIEW_KEY}`, `chart ${CHART_KEY}`]);
  assert.deepEqual(c.runs, [`view ${VIEW_KEY}`, `chart ${CHART_KEY}`], 'each create made on the carrier\'s creation port');
  for (const args of s.seen) for (const own of ['sendObserver', 'dispatchOwner']) assert.equal(Object.hasOwn(args, own), false, `${args.family}: ${own}`);
});

// An engine create is pushed only on the child the carrier's creation port hands. A carrier with none is refused at plan, typed,
// before the view is prepared, marked or sent: never pushed through the build's own SDK instead.
test('on the engine route a stable view create with no creation port is refused at plan, typed, with nothing written', async () => {
  try {
    const t = membershipTrace();
    const s = standIn(t.membership);
    const { err, writes, sdkAdds } = await build(s.bound, { onSdk: t.onSdk });
    assert.equal(err && err.name, 'BuildHalt', err && err.stack);
    assert.equal(err.code, 'creation-port-incomplete');
    assert.match(err.message, /view contoso_item\/Declared Items: creation-port-incomplete — .*no creation port/);
    assert.deepEqual(s.seen.map((a) => `${a.family} ${a.key}`), [`view ${VIEW_KEY}`]);
    assert.deepEqual([writes, sdkAdds, t.trace], [[], [], []]);
  } finally {
    storeTap = null;
  }
});
// The port's own `run` is what the reconcilers call (an inherited one is not), so a port that only inherits it is refused the same way.
test('on the engine route a creation port whose run is only inherited is refused at plan the same way', async () => {
  try {
    const t = membershipTrace();
    const { err, writes, sdkAdds } = await build(standIn(t.membership).bound, { onSdk: t.onSdk, port: Object.create(creationPort().port) });
    assert.equal(err && err.code, 'creation-port-incomplete', err && err.stack);
    assert.match(err.message, /handed no creation port/, 'refused at plan, before anything was prepared');
    assert.deepEqual([writes, sdkAdds, t.trace], [[], [], []]);
  } finally {
    storeTap = null;
  }
});

// Required exactly, never merely let through: once the root hands a gated barrier the create goes on, and this test must be
// revisited then rather than pass silently.
test('on the engine route, with no barrier the root gates, a stable view create runs on the bound runner and stops at its draft\'s tie, unsent', async () => {
  const c = creationPort();
  const s = standIn({ addSolutionComponent: async () => { throw new Error('nothing is added'); } });
  const { err, writes, sdkAdds } = await build(s.bound, { gate: false, port: c.port });
  assert.equal(err && err.name, 'BuildHalt', err && err.stack);
  assert.match(err.message, /^views failed: view contoso_item\/Declared Items: create-local-draft-changed — view [0-9a-f-]+: the create request cannot be tied to the draft this build made \(no transport is checked by the publication barrier\)/);
  assert.deepEqual(s.seen.map((a) => `${a.family} ${a.key}`), [`view ${VIEW_KEY}`]);
  assert.deepEqual(c.runs, [`view ${VIEW_KEY}`], 'tied on the port\'s child');
  assert.deepEqual([writes, sdkAdds], [[], []]);
});

// A carrier handed at all is the engine route: one that cannot answer the provision base's runner is an incomplete composition,
// refused with the composition's own code through the family's halt, before the view is prepared, marked or sent. The settle
// never falls back to the ambient contract (unwindowed, unobserved) nor to the build's own sends.
test('on the engine route a carrier that answers no runner for the provision base refuses the first view, coded, before anything is sent', async () => {
  const carriers = {
    'no runners': {},
    'no runner answered': { runners: () => undefined },
    'a null runner': { runners: () => null },
    'a runner that is not a function': { runners: () => ({}) },
    'runners that throw': { runners: () => { throw new Error('the lease has no such base'); } },
  };
  for (const [name, bound] of Object.entries(carriers)) {
    const { err, sdkAdds, writes } = await build(bound);
    assert.equal(err && err.name, 'BuildHalt', `${name}: ${err && err.stack}`);
    assert.equal(err.code, TERMINAL_CODES.NOT_COMPOSED, `${name}: ${err.message}`);
    assert.match(err.message, /view contoso_item\/Declared Items: not-composed — the build's managed lifecycle is incomplete/, `${name}: the view's own typed stop`);
    assert.deepEqual(writes, [], `${name}: nothing sent`);
    assert.deepEqual(sdkAdds, [], name);
  }
});

// The stable creates adapter over a lease's latched store, whose settle and recovery run on `runFeature`. The family's own plan,
// apply and membership run; what reads the workspace or the service is stood in: the local-copy preflight (the lease's source has
// no workspace), the proof (its layer reads), and the change itself, one POST through the run's view.
const KEY = 'account/Declared';
const DECL = { entity: 'account', name: 'Declared', reconcile: 'declared', columns: ['name'] };
const leaseSpec = (views = [DECL]) => ({ solution: { uniqueName: 'contoso_solution' }, app: { uniqueName: APP }, createIdentity: 'stable-v1', views });
// The change itself is stood in (applyPlan), so the creation port a create needs is never run here.
const LEASE_PORT = Object.freeze({ run: () => { throw new Error('the lease stands in the change'); } });
const adapter = (h, runFeature, views) => createStableCreates({ spec: leaseSpec(views), sdk: null, store: h.store, barrier: h.runBarrier, basePort: createPassthroughCreates() }, runFeature, LEASE_PORT);
const ROOT = adapter({ store: null }, null).identityFor('view', KEY).id;
const SCOPE = { type: 'table', table: 'account' };
const proved = (origin = 'created') => ({
  savedProof: { savedSha256: H('1') }, acknowledgedRoot: true, proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null },
  consumerState: { baseline: { intentSha256: H('a') } },
  records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: 'view', key: KEY, id: ROOT, intentSha256: H('a'), origin }],
  publication: { scope: SCOPE, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
});
// What the family hands the runner is kept in `handed`; the stood-in members are added past it.
const onLease = (bound, handed = [], { prove = async () => proved() } = {}) => (args) => { handed.push(args); return bound({ ...args, preflight: async () => undefined, prove }); };
const createPlan = () => ({ action: 'create', key: KEY, viewId: ROOT, intent: compileViewIntent(DECL).intent, refused: [], unknown: [] });
const settleView = (h, stable, extra = {}) => stable.settle({
  kind: 'view', key: KEY, phase: 'views', label: `view ${KEY}`, halt, client: null, authorizedAdoption: [],
  planOnce: async () => createPlan(),
  applyPlan: async () => { h.trace.push('apply'); h.trace.push(`POST ${await h.post()}`); return { refused: [], unknown: [] }; },
  ensureMember: async () => undefined,
  ...extra,
});

test('an engine view settle runs on the base\'s bound runner: one observed attempt, windowed and committed on the base\'s own selection', async () => {
  await lease(async (h) => {
    const handed = [];
    const out = await settleView(h, adapter(h, onLease(h.lc.managed('provision'), handed)));
    assert.equal(out.managed, true, 'committed');
    assert.deepEqual(h.trace, ['markSending', 'window', 'apply', 'noteAttemptDispatch', 'POST 204', 'noteSaved', 'owner.commit', 'commitGroup', 'owner.endCommitted', 'release']);
    assert.equal(h.marks.length, 1);
    assert.equal(h.marks[0].observed, true, 'the attempt is marked observed: its sends are counted, never downgraded');
    assert.deepEqual(h.attempts, ['POST']);
    assert.equal(h.takes.length, 1, 'one owner: the provision base\'s');
    assert.equal(handed.length, 1);
    for (const own of ['sendObserver', 'dispatchOwner']) assert.equal(Object.hasOwn(handed[0], own), false, own);
    assert.equal(typeof handed[0].sealApply, 'function', 'sealed over its create port by the lifecycle');
    assert.equal(handed[0].store, h.store, 'the store the build handed');
  });
});

test('an engine view settle handed a send observer of its own is refused before anything is marked or sent', async () => {
  await lease(async (h) => {
    const err = await errorOf(settleView(h, adapter(h, onLease(h.lc.managed('provision'))), { sendObserver: Object.freeze({ installed: true }) }));
    assert.ok(codesOf(err).includes(TERMINAL_CODES.REFUSED), `refused: ${codesOf(err)}`);
    assert.deepEqual([h.trace, h.takes, h.attempts, h.seen], [[], [], [], []]);
  });
});

test('an engine view settle on a lease that has finished is refused before anything is marked or sent', async () => {
  await lease(async (h) => {
    const runner = onLease(h.lc.managed('provision'));
    h.lc.retire();
    const err = await errorOf(settleView(h, adapter(h, runner)));
    assert.deepEqual(codesOf(err), ['lease-finished']);
    assert.deepEqual([h.trace, h.marks, h.takes, h.attempts], [[], [], [], []]);
  });
});

// An undeclared attempt's recovery never sends: proved without a window, or, with no runner composed, stopped with the
// composition's code rather than reported as one more artifact left pending.
test('an undeclared view attempt\'s recovery on the bound runner opens no window; an unwired one stops, coded', async () => {
  await lease(async (h) => {
    const lost = await errorOf(settleView(h, adapter(h, onLease(h.lc.managed('provision'))), { applyPlan: async () => { h.trace.push(`POST ${await h.post()}`); throw new Error('the answer was lost'); } }));
    assert.ok(lost, 'the attempt is left pending');
    assert.equal(h.store.snapshot().envelope.attempts.filter((a) => a.family === 'view').length, 1);
    const warned = [];
    const members = [];
    const recover = (stable) => stable.recoverUndeclared({ phase: 'views', client: null, halt, warn: (w) => warned.push(w), authorizedAdoption: ['view:account/Declared'], ensureMember: async (...a) => { members.push(a); } });
    const refusing = async (args) => { throw args.halt(args.phase, args.label, TERMINAL_CODES.NOT_COMPOSED, { cause: new Error('no runner') }); };
    const unwired = await errorOf(recover(adapter(h, refusing, [])));
    assert.equal(unwired && unwired.code, TERMINAL_CODES.NOT_COMPOSED, unwired && unwired.stack);
    assert.deepEqual(warned, []);
    h.trace.length = 0;
    const sent = h.attempts.length;
    const seen = h.seen.length;
    const recovering = [];
    await recover(adapter(h, onLease(h.lc.managed('provision'), recovering, { prove: async () => proved('adopted') }), []));
    assert.equal(h.seen.length, seen + 1, 'the recovery ran on the bound runner');
    assert.deepEqual(recovering.map((a) => Object.hasOwn(a, 'sealApply')), [false], 'a read-only recovery is sealed over no create port: no acknowledgement to hand');
    assert.equal(h.attempts.length, sent, 'nothing sent');
    assert.equal(h.trace.includes('window'), false, h.trace.join(', '));
    assert.deepEqual(warned, []);
    assert.deepEqual(members.map((m) => m.length), [3], 'the recovered row joins through the build\'s checked membership, handed no sender');
  });
});
// What the store is asked to write, in order with the adds the handed sender makes: `noteSaved` (marked when it acknowledges a
// create) and `commitGroup`; the sender's adds are `add <component type>`, sent through the SDK's own add, not the build's wrapped one.
function membershipTrace() {
  const trace = [];
  const adds = [];
  let own = null;
  storeTap = (store) => new Proxy(store, {
    get: (t, k) => {
      if (k === 'noteSaved') return (...a) => { trace.push(a[1] && a[1].acknowledgedRoot ? 'noteSaved acknowledged' : 'noteSaved'); return t.noteSaved(...a); };
      if (k === 'commitGroup') return (...a) => { trace.push('commitGroup'); return t.commitGroup(...a); };
      return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
    },
  });
  const membership = Object.freeze({ addSolutionComponent: (o) => { trace.push(`add ${o.componentType}`); adds.push([o]); return own(o); } });
  return { trace, adds, membership, onSdk: (fn) => { own = fn; } };
}
const addBodies = (org, since = 0) => org.calls.slice(since).filter((c) => c.method === 'POST' && c.path === '/AddSolutionComponent').map((c) => c.body);
const grantProved = () => ({ ...proved(), records: [{ ...proved().records[0], appUniqueName: G.APP, environmentFingerprint: environmentFingerprint(G.ENV) }] });

// A new root's membership is the direct add, sent through the sender the lifecycle hands for this attempt's own window, after the
// contract's one saved note (the create's acknowledgement) and before the commit; never through the build's SDK. Today's route
// makes the same adds through that SDK, with the same arguments, in the same order.
test('on the engine route a declared view\'s and chart\'s create joins the solution through the handed sender: one saved note, the add, the commit', async () => {
  try {
    const today = await build(null);
    assert.equal(today.err, undefined, today.err && today.err.stack);
    const t = membershipTrace();
    const s = standIn(t.membership);
    const { err, sdkAdds, org } = await build(s.bound, { onSdk: t.onSdk, port: creationPort().port });
    assert.equal(err, undefined, err && err.stack);
    assert.deepEqual(t.trace, ['noteSaved acknowledged', 'add 26', 'commitGroup', 'noteSaved acknowledged', 'add 59', 'commitGroup']);
    assert.deepEqual(s.order, ['returned', 'returned'], 'each add made before the membership callback returned');
    assert.deepEqual(sdkAdds, [], 'nothing through the build\'s own SDK');
    assert.equal(today.sdkAdds.length, 2);
    assert.deepEqual(t.adds, today.sdkAdds, 'the same adds as today\'s route, in the same order');
    const bodies = addBodies(org);
    assert.deepEqual(bodies, addBodies(today.org), 'the same requests on the wire');
    assert.deepEqual(bodies.map((b) => b.AddRequiredComponents), [false, false], 'one unbatched add each, without its required components');
  } finally {
    storeTap = null;
  }
});

// An edit acknowledges no create: the contract's one saved note carries none, and the family writes nothing of its own. Its
// membership is the build's checked one, read once per run and added only when the row is not proved a member, through the
// handed sender. A build with nothing to change opens no attempt: no note, no add, no commit.
test('on the engine route an edit of a declared view notes no acknowledgement and makes its checked membership through the handed sender; nothing to change adds nothing', async () => {
  try {
    const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } });
    const dir = makeTempDir('stable-runner-');
    const made = membershipTrace();
    const first = await build(standIn(made.membership).bound, { org, dir, onSdk: made.onSdk, port: creationPort().port });
    assert.equal(first.err, undefined, first.err && first.err.stack);
    const viewId = addBodies(org)[0].ComponentId;
    org.fake.removeMember(26, viewId);
    const views = [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code', 'contoso_kind'] }];
    const t = membershipTrace();
    const since = org.calls.length;
    const edit = await build(standIn(t.membership).bound, { org, dir, onSdk: t.onSdk, extra: { views } });
    assert.equal(edit.err, undefined, edit.err && edit.err.stack);
    assert.deepEqual(t.trace, ['noteSaved', 'add 26', 'commitGroup']);
    assert.deepEqual(t.adds, [[{ componentId: viewId, componentType: 26, solutionUniqueName: SOLUTION }]]);
    assert.deepEqual([edit.sdkAdds, addBodies(org, since).length], [[], 1]);
    const again = membershipTrace();
    const still = await build(standIn(again.membership).bound, { org, dir, onSdk: again.onSdk, extra: { views } });
    assert.equal(still.err, undefined, still.err && still.err.stack);
    assert.deepEqual([again.trace, still.sdkAdds, still.writes], [[], [], []]);
  } finally {
    storeTap = null;
  }
});

// An edit of a view the solution still holds acknowledges no create and adds nothing: its checked membership finds the row a member.
test('on the engine route an edit of a declared view that is still a solution member sends no add', async () => {
  try {
    const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } });
    const dir = makeTempDir('stable-runner-');
    const made = membershipTrace();
    const first = await build(standIn(made.membership).bound, { org, dir, onSdk: made.onSdk, port: creationPort().port });
    assert.equal(first.err, undefined, first.err && first.err.stack);
    const views = [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code', 'contoso_kind'] }];
    const t = membershipTrace();
    const since = org.calls.length;
    const edit = await build(standIn(t.membership).bound, { org, dir, onSdk: t.onSdk, extra: { views } });
    assert.equal(edit.err, undefined, edit.err && edit.err.stack);
    assert.deepEqual([t.trace, t.adds, edit.sdkAdds, addBodies(org, since)], [['noteSaved', 'commitGroup'], [], [], []]);
  } finally {
    storeTap = null;
  }
});

// A new root is the direct add, whatever the run's read of the solution says: a row this build created is added through the
// handed sender even when the solution already lists its id, never left to the checked membership that list would satisfy.
test('on the engine route a new view and chart each get one direct add through the handed sender even when the solution already lists their ids', async () => {
  try {
    const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } });
    const ids = createStableCreates({ spec: spec(), sdk: null, store: null, basePort: createPassthroughCreates() });
    const viewId = ids.identityFor('view', VIEW_KEY).id;
    const chartId = ids.identityFor('chart', CHART_KEY).id;
    org.fake.members.add(`26:${viewId}`);
    org.fake.members.add(`59:${chartId}`);
    const t = membershipTrace();
    const { err, sdkAdds } = await build(standIn(t.membership).bound, { org, onSdk: t.onSdk, port: creationPort().port });
    assert.equal(err, undefined, err && err.stack);
    assert.deepEqual(t.trace, ['noteSaved acknowledged', 'add 26', 'commitGroup', 'noteSaved acknowledged', 'add 59', 'commitGroup']);
    assert.deepEqual(t.adds.map(([o]) => [o.componentType, o.componentId]), [[26, viewId], [59, chartId]]);
    assert.deepEqual([sdkAdds, addBodies(org).map((b) => b.ComponentType)], [[], [26, 59]]);
  } finally {
    storeTap = null;
  }
});
// On a lease over the physical port: the child the real lifecycle hands for this attempt's own closed window is what the family
// passes to the build's sender, frozen and carrying the add alone; the add reaches the wire unbatched (its own AddSolutionComponent,
// AddRequiredComponents false), after the contract's one saved note and before the commit. A plan with nothing to send opens no
// window: no note, no membership, nothing on the wire.
test('on a lease an engine view create hands the lifecycle\'s own sender to its membership: one saved note, one unbatched add, the commit; a no-op hands none', async () => {
  const trace = [];
  let real = null;
  const tap = (name) => (...a) => { trace.push(name === 'noteSaved' && a[1] && a[1].acknowledgedRoot ? 'noteSaved acknowledged' : name); return real[name](...a); };
  await G.grantLease(async ({ runFeature, store, barrier, view, url, seen, real: r }) => {
    real = r;
    const handed = [];
    const stable = createStableCreates({ spec: { ...leaseSpec(), app: { uniqueName: G.APP }, solution: { uniqueName: G.SOL } }, sdk: null, store, barrier, basePort: createPassthroughCreates() }, (args) => runFeature({ ...args, preflight: async () => undefined, prove: async () => grantProved() }), LEASE_PORT);
    const settleOn = (plan) => stable.settle({
      kind: 'view', key: KEY, phase: 'views', label: `view ${KEY}`, halt, client: null, authorizedAdoption: [],
      planOnce: async () => plan,
      applyPlan: async (p) => { if (p.action === 'create') { trace.push('apply'); await view.dataverse.post(url('accounts'), { name: 'a' }); } return { refused: [], unknown: [], saved: [] }; },
      ensureMember: async (id, createdNow, membership) => {
        handed.push([id, createdNow, membership]);
        trace.push('add');
        await membership.addSolutionComponent({ componentId: id, componentType: 26, solutionUniqueName: G.SOL });
      },
    });
    const out = await settleOn(createPlan());
    assert.equal(out.managed, true);
    assert.deepEqual(trace, ['apply', 'noteSaved acknowledged', 'add', 'commitGroup']);
    assert.equal(handed.length, 1);
    const [id, createdNow, membership] = handed[0];
    assert.deepEqual([id, createdNow], [ROOT, true]);
    assert.ok(Object.isFrozen(membership) && typeof membership.addSolutionComponent === 'function', 'the lifecycle\'s frozen sender');
    assert.deepEqual(G.sent(seen), ['POST accounts', 'POST AddSolutionComponent']);
    assert.deepEqual(JSON.parse(seen[1].body), { ComponentId: ROOT, ComponentType: 26, SolutionUniqueName: G.SOL, AddRequiredComponents: false });
    trace.length = 0;
    const noop = await settleOn({ action: 'noChange', bindUnchanged: false, key: KEY, viewId: ROOT, refused: [], unknown: [] });
    assert.equal(noop.managed, false);
    assert.deepEqual([trace, handed.length, seen.length], [[], 1, 2]);
  }, { override: { noteSaved: tap('noteSaved'), commitGroup: tap('commitGroup') } });
});

// The family on a lease's real lifecycle, its view create made through the run the lifecycle pairs with its apply (`applyPlan`'s
// `creates`): the real composite port reserves the root and the stood-in push POSTs once and answers `saved` at the id it was
// given, which the port answers `created`. The proof reports what the apply answered. `notes` keeps, in order with the adds, each
// saved note the store is asked for: `acknowledged` when it acknowledges the root, `keyed` when it carries the claim's epoch (the
// apply's own acknowledgement of a failed create, never the contract's note). `facets` keeps what each apply was handed; `acks`, the
// arguments of each call the family makes to the acknowledgement (through a counting stand-in over the handed one).
async function onGrant(body) {
  const notes = [];
  const facets = [];
  const acks = [];
  let real = null;
  const tap = (...a) => { notes.push(`noteSaved${a[1] && a[1].acknowledgedRoot ? ' acknowledged' : ''}${a[1] && a[1].epoch !== undefined ? ' keyed' : ''}`); return real.noteSaved(...a); };
  await G.grantLease(async (ctx) => {
    real = ctx.real;
    const handed = [];
    const runner = (args) => {
      handed.push(args);
      const counted = (f) => Object.freeze({ acknowledgeFailedCreate: (...g) => { acks.push(g); return f.acknowledgeFailedCreate(...g); } });
      const sealApply = args.sealApply && ((bind) => { const apply = args.sealApply(bind); return (...a) => { facets.push(a[1]); return apply(...(a.length > 1 ? [a[0], counted(a[1])] : a)); }; });
      return ctx.runFeature({ ...args, ...(sealApply ? { sealApply } : {}), preflight: async () => undefined, prove: async ({ applied }) => ({ ...grantProved(), acknowledgedRoot: !!(applied && applied.created === true) }) });
    };
    const stable = createStableCreates({ spec: { ...leaseSpec(), app: { uniqueName: G.APP }, solution: { uniqueName: G.SOL } }, sdk: null, store: ctx.store, barrier: ctx.barrier, basePort: createPassthroughCreates() }, runner, LEASE_PORT);
    const push = (creates, outcome = 'saved') => creates.run({ kind: 'view', key: KEY, identity: ['account', 'Declared'], childKeys: [] }, async ({ id }) => { if (outcome === 'saved') await ctx.view.dataverse.post(ctx.url('accounts'), { name: 'a' }); return { outcome, id }; });
    const settle = (applyPlan) => errorOf(stable.settle({
      kind: 'view', key: KEY, phase: 'views', label: `view ${KEY}`, halt, client: null, authorizedAdoption: [], planOnce: async () => createPlan(), applyPlan,
      ensureMember: async (id, createdNow, membership) => { notes.push('add'); await membership.addSolutionComponent({ componentId: id, componentType: 26, solutionUniqueName: G.SOL }); },
    }));
    const state = () => { const a = ctx.real.snapshot().envelope.attempts.find((x) => x.key === KEY); return a ? { phase: a.phase, acknowledgedRoot: a.acknowledgedRoot } : 'committed'; };
    await body({ ...ctx, stable, handed, push, settle, notes, facets, acks, state });
  }, { override: { noteSaved: tap } });
}
const readbackFailed = Object.freeze({ refused: [], unknown: [Object.freeze({ key: KEY, code: 'readback-failed', message: 'the readback failed' })] });

// On success the contract's one saved note acknowledges the create its apply saw answered `created` through the paired run; the
// apply itself notes nothing. A create the paired run did not carry (the adapter's own port, whose answers it keeps for the whole
// build) is no evidence for this apply: its proof acknowledges nothing, so the row is not joined without an adoption approval.
test('on a lease an engine view create the paired run saw answered created is acknowledged by the contract\'s one saved note; the adapter\'s cached answer is not', async () => {
  await onGrant(async ({ push, settle, notes, facets, acks, state, seen, handed }) => {
    const err = await settle(async (p, creates) => { await push(creates); return { refused: [], unknown: [] }; });
    assert.equal(err, null, err && err.stack);
    assert.deepEqual(notes, ['noteSaved acknowledged', 'add']);
    assert.equal(state(), 'committed');
    assert.deepEqual(G.sent(seen), ['POST accounts', 'POST AddSolutionComponent']);
    assert.equal(typeof handed[0].sealApply, 'function');
    assert.deepEqual(facets.map((f) => f && Reflect.ownKeys(f)), [['acknowledgeFailedCreate']], 'a new root\'s apply is handed its acknowledgement');
    assert.deepEqual(acks, [], 'never called on success');
  });
  await onGrant(async ({ stable, push, settle, notes, acks, state }) => {
    const err = await settle(async () => { await push({ run: stable.port.runScoped }); return { refused: [], unknown: [] }; });
    assert.equal(err && err.code, 'managed-adoption-required', err && err.stack);
    assert.deepEqual(notes, ['noteSaved'], 'no acknowledgement from an answer the paired run did not see, so no membership without approval');
    assert.deepEqual(state(), { phase: 'saved', acknowledgedRoot: false });
    assert.deepEqual(acks, []);
  });
});

// A create its apply saw answered `created`, whose reconcile then failed: the apply notes the root acknowledged once, through the
// acknowledgement the lifecycle handed it (keyed by the claim's epoch, never the build's own store handle), and stops with the
// failure itself; nothing joins the solution. The acknowledgement is spent: kept and called again, after its apply settled, it is
// refused and writes nothing. A create no answer acknowledged notes nothing.
test('on a lease an engine view create answered created whose reconcile fails is acknowledged once through the handed acknowledgement, then stops with its own failure', async () => {
  await onGrant(async ({ push, settle, notes, facets, acks, state, seen, real }) => {
    const err = await settle(async (p, creates) => { await push(creates); return readbackFailed; });
    assert.equal(err && err.code, 'readback-failed', err && err.stack);
    assert.deepEqual(notes, ['noteSaved acknowledged keyed'], 'one note, the handed acknowledgement\'s; no add');
    assert.deepEqual(state(), { phase: 'saved', acknowledgedRoot: true });
    assert.deepEqual(acks, [[]], 'called once, with no argument');
    assert.deepEqual(G.sent(seen), ['POST accounts']);
    const revision = real.snapshot().envelope.revision;
    assert.throws(() => facets[0].acknowledgeFailedCreate(), (e) => e.code === TERMINAL_CODES.REFUSED);
    assert.equal(real.snapshot().envelope.revision, revision, 'nothing written');
    assert.deepEqual(notes, ['noteSaved acknowledged keyed']);
  });
  await onGrant(async ({ settle, notes, acks, state }) => {
    const err = await settle(async () => readbackFailed);
    assert.equal(err && err.code, 'readback-failed', err && err.stack);
    assert.deepEqual([notes, acks, state()], [[], [], { phase: 'sending', acknowledgedRoot: false }], 'a create no answer acknowledged notes nothing');
  });
  // The build-wide answers of the adapter's own port (its scoped run, as the build hands it) are no evidence for this apply: it does
  // not call its acknowledgement on them.
  await onGrant(async ({ stable, push, settle, notes, acks, state }) => {
    const err = await settle(async () => { await push({ run: stable.port.runScoped }); return readbackFailed; });
    assert.equal(err && err.code, 'readback-failed', err && err.stack);
    assert.deepEqual([notes, acks, state()], [[], [], { phase: 'sending', acknowledgedRoot: false }], 'never called on cached evidence');
  });
});

// A row the paired run found already at the reserved root (matched) is no create of this apply: on success it is not joined without
// an adoption approval, and on failure it is not acknowledged.
test('on a lease an engine view whose paired run answers matched at the reserved root is never taken for its create: adoption required, no acknowledgement', async () => {
  await onGrant(async ({ push, settle, notes, acks, state, seen }) => {
    const err = await settle(async (p, creates) => { await push(creates, 'matched'); return { refused: [], unknown: [] }; });
    assert.equal(err && err.code, 'managed-adoption-required', err ? err.stack : 'the matched row was joined as this build\'s create');
    assert.deepEqual([notes, acks, state()], [['noteSaved'], [], { phase: 'saved', acknowledgedRoot: false }]);
    assert.deepEqual(G.sent(seen), [], 'nothing joined');
  });
  await onGrant(async ({ push, settle, notes, acks, state }) => {
    const err = await settle(async (p, creates) => { await push(creates, 'matched'); return readbackFailed; });
    assert.equal(err && err.code, 'readback-failed', err && err.stack);
    assert.deepEqual([notes, acks, state()], [[], [], { phase: 'sending', acknowledgedRoot: false }]);
  });
});

// A raw write of the build's own store handle between the create's answer and the acknowledgement breaks the claim's continuity:
// the acknowledgement is refused before it writes, and the build stops with the create's own failure, not the refusal.
test('on a lease a raw write of the same store handle just before the acknowledgement leaves it unwritten; the build reports the original failure', async () => {
  await onGrant(async ({ push, settle, state, real }) => {
    const err = await settle(async (p, creates) => {
      await push(creates);
      const a = real.snapshot().envelope.attempts.find((x) => x.key === KEY);
      real.noteAttemptDispatch(a.token, a.sendWindow.epoch);
      return readbackFailed;
    });
    assert.deepEqual([...new Set(codesOf(err))], ['readback-failed'], err && err.stack);
    assert.deepEqual(state(), { phase: 'sending', acknowledgedRoot: false });
  });
});
// A declared view's attempt left pending (its create saved, its membership failed) is recovered by the next build before anything
// is planned: proved, joined to the solution and committed with no window of its own. A sender handed to that recovery anyway
// (the stand-in hands one to every membership call) is not this attempt's, so it is never used: the build's own checked add is.
test('on the engine route a declared view\'s pending attempt is recovered without the handed sender: the build\'s own checked add, then the commit', async () => {
  try {
    const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: SOLUTION } });
    const dir = makeTempDir('stable-runner-');
    const first = await build(standIn(Object.freeze({ addSolutionComponent: async () => { throw new Error('the add was refused'); } })).bound, { org, dir, port: creationPort().port });
    assert.match(String(first.err && first.err.message), /view contoso_item\/Declared Items: managed-not-settled/, first.err && first.err.stack);
    const t = membershipTrace();
    const since = org.calls.length;
    const next = await build(standIn(t.membership).bound, { org, dir, onSdk: t.onSdk, port: creationPort().port });
    assert.equal(next.err, undefined, next.err && next.err.stack);
    assert.deepEqual(t.adds.map(([o]) => o.componentType), [59], 'the handed sender carries only the chart\'s create');
    assert.deepEqual(next.sdkAdds.map(([o]) => o.componentType), [26], 'the recovered view joins through the build\'s own checked add');
    assert.deepEqual(addBodies(org, since).map((b) => b.ComponentType), [26, 59]);
    assert.deepEqual(t.trace, ['commitGroup', 'noteSaved acknowledged', 'add 59', 'commitGroup'], 'the recovery notes nothing more: its create was acknowledged by the build that sent it');
  } finally {
    storeTap = null;
  }
});