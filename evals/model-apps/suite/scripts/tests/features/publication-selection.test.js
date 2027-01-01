'use strict'; // @test area=features layer=root kind=behaviour
// Which dispatch of the lease's publication a declared dashboard's settle and publish work under. The lease's publication
// (engine/build/apply-lease-ports.js createLeasePublication) answers one producer half per selection, and a selection is
// made by the dashboard workspace scope (host/dashboard-recovery-workspace.js), never by its caller: one opaque selection per
// workspace the scope works through (the maker's, then the isolated one once the scope moves to it), so the settle and the
// publish of one dashboard share one dispatch and another dashboard, or the isolated workspace, gets its own. The producer
// half has no window, commit or end: those belong to the managed attempt's owner alone.
const test = require('node:test');
const assert = require('node:assert/strict');
// Every dashboard workspace scope opened, as the code that opens it receives it. sdk-build.js takes the function once, when
// it is loaded, so the module's export is wrapped here, before anything below loads it.
const workspaceModule = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const scopesOpened = [];
const openScope = workspaceModule.withDashboardWorkspaceScope;
workspaceModule.withDashboardWorkspaceScope = (options, fn) => openScope(options, (scope) => { scopesOpened.push(scope); return fn(scope); });
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { withDashboardWorkspaceScope } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { createEngineEntry, runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { receiptStandIn, faceStandIn } = require('../helpers/dashboard-receipt-stand-in.js');

const H = (c) => c.repeat(64);
const SOURCE = Object.freeze({ dataverse: Object.freeze({ instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: Object.freeze({}) }) });
// The isolated workspace's SDK, made without a folder of its own being read: the scope only initializes and later disposes it.
const makerSdk = () => ({ createNodeWorkspaceStorage: () => ({}), createMakerSdk: () => ({ initWorkspace: async () => undefined, dispose: () => undefined }) });

// A lease publication over a write root on the memory host, taken for the lease's own view (as the build root takes it). Its
// selector answers a selection only once it is registered: `fn` is handed the selector and a registrar that stands in for the
// trusted workspace code, registering a scope's selection through that scope's own coordinator (its source the lease's provision
// base, which SOURCE stands for here; an isolated workspace any other object).
async function inLease(fn) {
  return inLeasePublication(({ lp }) => {
    const coordinators = new WeakMap();
    const register = (scope, workspace = SOURCE) => {
      if (!coordinators.has(scope)) coordinators.set(scope, lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }));
      coordinators.get(scope).register(scope.selection, workspace);
      return coordinators.get(scope);
    };
    return fn(lp.publication, register);
  }, { bases: { provision: SOURCE, sdk: Object.freeze({}) } });
}

const opaque = (sel) => Object.isFrozen(sel) && Object.getPrototypeOf(sel) === null && Reflect.ownKeys(sel).length === 0;

test('a dashboard workspace scope makes its own opaque selection: one for the settle and the publish, another once it is isolated, another for another scope', async () => {
  await inLease(async (publication, register) => {
    const seen = [];
    await withDashboardWorkspaceScope({ sourceSdk: SOURCE, deps: { makerSdk: makerSdk() } }, async (scope) => {
      register(scope);
      const settled = scope.selection;
      const published = scope.selection;
      assert.ok(opaque(settled), 'a selection carries nothing: no SDK, no workspace, no member');
      assert.notEqual(settled, scope);
      assert.equal(published, settled, 'the settle and the publish of one workspace read one selection');
      assert.equal(publication(published), publication(settled), 'and so share one dispatch');
      const settledPort = publication(settled);
      seen.push(settled);
      await scope.activateIsolated({ id: '00000000-0000-4000-8000-000000000001', draftSha256: H('a') });
      const isolated = scope.selection;
      assert.ok(opaque(isolated));
      assert.notEqual(isolated, settled, 'the isolated workspace is another selection');
      const coordinator = register(scope, Object.freeze({}));
      assert.notEqual(publication(isolated), settledPort, 'with a dispatch of its own');
      assert.throws(() => publication(settled), { code: TERMINAL_CODES.REFUSED }, 'and the source it replaced answers no more');
      assert.equal(scope.selection, isolated);
      seen.push(publication(isolated), settledPort);
      coordinator.close();
      assert.throws(() => publication(isolated), { code: TERMINAL_CODES.REFUSED }, 'nor the isolated one once its scope has ended');
    });
    await withDashboardWorkspaceScope({ sourceSdk: SOURCE }, async (scope) => {
      assert.ok(!seen.includes(scope.selection), 'another scope over the same SDK is another selection');
      assert.throws(() => publication(scope.selection), { code: TERMINAL_CODES.REFUSED }, 'answered only once registered');
      register(scope);
      assert.ok(!seen.includes(publication(scope.selection)), 'and another dispatch');
    });
  });
});

// The contract the engine body relies on when it asks for one scope's selection twice (its create's dry lookup, then its publish;
// the build tests below): the lease answers both asks with the one frozen producer, its dispatch made at the first ask over one
// read of the latched store, and the second ask reads nothing more and sends nothing.
test('each scope\'s selection asked twice, create then publish, is answered with one frozen producer and no further read: [s, s] and [a, a, b, b]', async () => {
  for (const scopes of [1, 2]) {
    let storeReads = 0;
    const sent = [];
    const latched = D.fakeStore([]);
    await inLeasePublication(async ({ lp }) => {
      const asked = [];
      const answers = [];
      const open = async (left) => {
        if (left === 0) return;
        await withDashboardWorkspaceScope({ sourceSdk: SOURCE }, async (scope) => {
          lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }).register(scope.selection, SOURCE);
          for (let i = 0; i < 2; i += 1) { asked.push(scope.selection); answers.push(lp.publication(scope.selection)); }
          await open(left - 1);
        });
      };
      await open(scopes);
      const order = scopes === 1 ? [0, 0] : [0, 0, 2, 2];
      // Identity, not shape: a fresh copy of the producer would be deep-equal to it.
      order.forEach((first, i) => {
        assert.equal(asked[i], asked[first], 'each scope asks its own selection twice');
        assert.equal(answers[i], answers[first], 'and both asks of one selection get the one producer');
      });
      if (scopes === 2) assert.notEqual(answers[0], answers[2], 'another selection, another producer');
      assert.ok(answers.every((a) => Object.isFrozen(a)));
    }, { bases: { provision: SOURCE, sdk: Object.freeze({}) }, parts: { store: () => { storeReads += 1; return latched; } }, onSend: (call) => sent.push(call) });
    assert.equal(storeReads, scopes, 'the store is read once per selection, at its first ask');
    assert.deepEqual(sent, []);
  }
});

test('a selection is never taken from the caller: an option naming one is not read, and the scope\'s own cannot be replaced', async () => {
  const mine = Object.freeze(Object.create(null));
  await withDashboardWorkspaceScope({ sourceSdk: SOURCE, selection: mine }, async (scope) => {
    const own = scope.selection;
    assert.notEqual(own, mine);
    assert.throws(() => { scope.selection = mine; }, TypeError);
    assert.equal(scope.selection, own);
  });
});

test('the producer half a selection answers has no window, commit or end of the managed attempt', async () => {
  await inLease(async (publication, register) => {
    await withDashboardWorkspaceScope({ sourceSdk: SOURCE }, async (scope) => {
      register(scope);
      const producer = publication(scope.selection);
      assert.deepEqual(Reflect.ownKeys(producer).sort(), ['permit', 'ready', 'receipt', 'receiptReady']);
      for (const name of ['window', 'commit', 'endCommitted']) assert.equal(name in producer, false, name);
    });
  });
});
// The build itself: an engine-route run of the dashboards phase (sdk-build.js createEngineEntry) whose lease operations hand a
// publication. Its producers send under the SDK's own barrier, so the publish reaches the managed wire as today. With
// `{ engine: false }` the same build runs on today's route (runSdkBuild with no operations), the run's barrier being the SDK's.
// The root always carries the lease's workspace coordinators beside its configuration carrier (the body refuses a lease without the
// latter): a build that is not about them gets coordinators that run the real contract, handing a create the receipt stood in
// for (as the lifecycle's runner does), and record nothing.
const runningCoordinators = ({ sdk, observer }) => ({ workspaces: () => Object.freeze({ register: () => {}, close: () => {}, runFeature: (args) => runManagedFeature({ ...args, sendObserver: observer, apply: (arg) => args.apply(arg, receiptStandIn({ store: args.store, observer, sdk, arg })) }) }) });
async function engineBuild(dashboards, { engine = true, bound = runningCoordinators, caught = false } = {}) {
  const wire = createManagedWire({ platform: { createPublishesDashboardCaptions: false } });
  const barrier = createPublicationBarrier();
  // A carrier's receipt (helpers/dashboard-receipt-stand-in.js) records through the build's send observer, installed on the transport.
  const observer = engine ? createAttemptSendObserver() : null;
  const { sdk } = await sdkOver(wire, { barrier, observer });
  scopesOpened.length = 0;
  const selections = [];
  const permits = [];
  const producers = new Map();
  // Each selection's producer is the lease's face stood in for (helpers/dashboard-receipt-stand-in.js): its permit hands the
  // publish one facet, as the lease's does (engine/build/dashboard-facet.js), here the SDK's own fetch and publish, the
  // scope working in the SDK's workspace; its `dry` answers a declared create's body (the publish is never handed it).
  const publication = Object.freeze((sel) => {
    selections.push(sel);
    if (!producers.has(sel)) producers.set(sel, faceStandIn({ sdk, barrier, onPermit: (args, holder) => permits.push({ sel, scope: args.scope, holder }) }));
    return producers.get(sel);
  });
  const { seal, run } = createEngineEntry();
  const sealed = seal(Object.freeze({ publication, configuration }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: { ...bound({ sdk, selections, observer }), configurationView } });
  const dir = makeTempDir('pub-selection-');
  const spec = {
    solution: { uniqueName: 'ContosoDash', displayName: 'Contoso Dash', publisherPrefix: 'contoso' },
    app: { name: 'Dash', uniqueName: 'contoso_dash' },
    dashboards: dashboards.map((name) => ({ name, key: name.toLowerCase(), reconcile: 'declared', description: 'Daily', tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Map' }] })),
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Board', subAreas: dashboards.map((name) => ({ dashboard: name, title: name })) }] }] },
  };
  const was = DECLARED_FEATURES.dashboards;
  DECLARED_FEATURES.dashboards = true;
  let err;
  try {
    const options = { apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => undefined, phases: ['dashboards'], provisionedLanguages: async () => wire.languages() };
    if (engine) await run(spec, options, sealed);
    else await runSdkBuild(spec, { ...options, sdk, provisionSdk: sdk, publicationBarrier: barrier });
  } catch (e) {
    // Only a caller that asks for the stop gets it; every other build must finish.
    if (!caught) throw e;
    err = e;
  } finally {
    DECLARED_FEATURES.dashboards = was;
  }
  const publishes = wire.log.filter((c) => c.method === 'POST' && /^PublishXml$/i.test(c.path));
  const writes = wire.log.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
  return { err, selections, permits, publishes, writes, scopes: scopesOpened.splice(0) };
}

test('a build hands each declared dashboard\'s publish the producer of its own workspace selection, and two dashboards two selections', async () => {
  const one = await engineBuild(['Ops']);
  assert.equal(one.publishes.length, 1);
  // The engine route's create looks up its selection's dry create, then the publish asks for its publisher: one selection, twice.
  assert.deepEqual(one.selections, [one.selections[0], one.selections[0]]);
  assert.ok(opaque(one.selections[0]), 'the selection is the scope\'s own, not the scope or anything of the caller');
  assert.deepEqual(one.permits.map((p) => [p.sel, p.scope && p.scope.type]), [[one.selections[0], 'dashboard']], 'its publish ran under that producer\'s permit');
  const two = await engineBuild(['Ops', 'Sales']);
  assert.equal(two.publishes.length, 2);
  assert.deepEqual(two.selections, [two.selections[0], two.selections[0], two.selections[2], two.selections[2]]);
  assert.notEqual(two.selections[0], two.selections[2], 'one selection per dashboard workspace scope');
  assert.deepEqual(two.permits.map((p) => p.sel), [two.selections[0], two.selections[2]]);
});

// The face answered for a scope that names its row also predicts that row's create (`dry`), which is the settle's alone: the build
// hands the publish a publisher of the face's four other members, and the real scope publish (publishManagedScope) takes its
// permit from that publisher.
test('a declared dashboard\'s publish takes its permit from a publisher of the face\'s four members, never from the face with its dry create', async () => {
  const one = await engineBuild(['Ops']);
  assert.equal(one.publishes.length, 1);
  assert.equal(one.permits.length, 1);
  const { holder } = one.permits[0];
  assert.ok(Object.isFrozen(holder), 'the publisher is frozen');
  assert.deepEqual(Reflect.ownKeys(holder), ['ready', 'receiptReady', 'receipt', 'permit']);
  assert.equal('dry' in holder, false, 'the publish is never handed the dry create');
});

test('a declared dashboard\'s publish asks for the selection of the very workspace scope its settle worked in', async () => {
  const two = await engineBuild(['Ops', 'Sales']);
  assert.equal(two.scopes.length, 2, 'one workspace scope per dashboard, each handed to its settle');
  assert.equal(two.selections.length, 4, 'each scope asked twice: its create\'s dry lookup, then its publish');
  two.selections.forEach((asked, i) => assert.equal(asked, two.scopes[Math.floor(i / 2)].selection, 'the producer is asked for the scope\'s own selection, never a fresh one'));
});

test('a build whose operations hand no publication publishes each dashboard as before, under the run\'s own barrier, and takes no producer', async () => {
  const today = await engineBuild(['Ops', 'Sales'], { engine: false });
  assert.equal(today.publishes.length, 2, 'each declared dashboard is published through the run\'s barrier, as before');
  assert.deepEqual(today.selections, [], 'no producer is taken');
  assert.deepEqual(today.permits, []);
});

// On the engine route the root carries the lease's workspace coordinators (`bound.workspaces`): the dashboards phase opens one
// for each dashboard's workspace scope, over the provision base and naming the row its create makes, and hands it to the scope,
// which registers its own source before the settle asks for anything and closes the coordinator only after the dashboard's
// publish. The coordinator's runner stands in for the lease's by running the real contract, handing the apply a receipt that
// pushes on a facet over the SDK, as the lifecycle's does (engine/build/managed-lifecycle.js).
test('an engine-route build hands each dashboard workspace scope a coordinator of the lease, registered by the scope before its publish and closed after it', async () => {
  const opened = [];
  const prepared = [];
  const bound = ({ sdk, selections, observer }) => ({
    workspaces: (scope) => {
      const calls = [];
      opened.push({ scope, calls });
      return Object.freeze({
        register: (sel, workspace) => { calls.push(['register', sel, workspace === sdk, selections.includes(sel)]); },
        close: () => { calls.push(['close', selections.length]); },
        runFeature: (args) => { calls.push(['runFeature']); return runManagedFeature({ ...args, sendObserver: observer, apply: (arg) => args.apply(arg, receiptStandIn({ store: args.store, observer, sdk, arg, prepared })) }); },
      });
    },
  });
  const two = await engineBuild(['Ops', 'Sales'], { bound });
  assert.equal(two.publishes.length, 2);
  const targets = opened.map((o) => o.scope.target);
  assert.deepEqual(opened.map((o) => o.scope), targets.map((target) => ({ purpose: 'dashboard', operation: 'build', base: 'provision', target })));
  assert.ok(targets.every((t) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t)) && targets[0] !== targets[1], 'each scope names its own create row');
  assert.deepEqual(prepared.map((p) => p.rootId), targets, 'each create is receipted under its own scope\'s row');
  opened.forEach(({ calls }, i) => {
    assert.deepEqual(calls, [['register', two.scopes[i].selection, true, false], ['runFeature'], ['close', 2 * (i + 1)]], `dashboard ${i}: its source, the provision SDK, registered before the producer was asked; settled on the coordinator's runner; closed after its create asked its dry create and its publish its permit`);
  });
});

// A carrier handed at all is the engine route: one that cannot answer a dashboard scope's coordinator with its runner is an
// incomplete composition, refused with the composition's own code through the dashboard's halt before anything is prepared,
// marked or sent. A coordinator the lease answered without a runner is closed, never registered into; nothing falls back to the
// ambient contract or the build's own sends. (A `workspaces` that is not a function never reaches the build: the engine entry's
// seal refuses it.)
test('on the engine route a carrier that answers no coordinator runner refuses each dashboard, coded, before anything is sent', async () => {
  const partial = [];
  const carriers = {
    'no workspaces': () => ({ ordinary: () => undefined }),
    'no coordinator answered': () => ({ workspaces: () => undefined }),
    'workspaces that throw': () => ({ workspaces: () => { throw new Error('the lease is retired'); } }),
    'a coordinator without its runner': () => ({
      workspaces: () => {
        const calls = [];
        partial.push(calls);
        return { register: () => calls.push('register'), close: () => calls.push('close') };
      },
    }),
  };
  for (const [name, bound] of Object.entries(carriers)) {
    const out = await engineBuild(['Ops'], { bound, caught: true });
    assert.equal(out.err && out.err.name, 'BuildHalt', `${name}: ${out.err && out.err.stack}`);
    assert.equal(out.err.code, TERMINAL_CODES.NOT_COMPOSED, `${name}: ${out.err.message}`);
    assert.match(out.err.message, /declared dashboard "ops": not-composed — the build's managed lifecycle is incomplete/, `${name}: the dashboard's own typed stop`);
    assert.deepEqual(out.writes, [], `${name}: nothing sent`);
    assert.deepEqual([out.selections, out.permits], [[], []], `${name}: no producer taken`);
  }
  assert.deepEqual(partial, [['close']], 'the coordinator without a runner is closed, and nothing is registered into it');
});
