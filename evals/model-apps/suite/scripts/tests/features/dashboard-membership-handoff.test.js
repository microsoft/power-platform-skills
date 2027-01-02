'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's solution membership after its save. On the engine route the managed lifecycle hands the settle's
// `ensureMembership(arg, membership)` a second argument, the scope's membership sender: the add then leaves through
// `membership.addSolutionComponent`, with exactly the arguments the SDK's own call takes, one component per call (never a
// batch), before the callback returns, and nothing goes through the build's own SDK. With no second argument (today's route,
// recovery, a lifecycle that hands none) the add is today's SDK call, unchanged.
// The build is the real engine (host/sdk-build.js runSdkBuild) over the managed wire; the engine route's lease coordinator is a
// stand-in whose runner runs the real managed contract and hands the second argument. The proof that the real lifecycle grants
// that send while the attempt is saved belongs to the lifecycle's own tests.

const test = require('node:test');
const assert = require('node:assert/strict');
const { runSdkBuild, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { ORIGIN, createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { receiptStandIn, faceStandIn } = require('../helpers/dashboard-receipt-stand-in.js');

const SOLUTION = 'ContosoDash';
const spec = () => ({
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Dash', publisherPrefix: 'contoso' },
  app: { name: 'Dash', uniqueName: 'contoso_dash' },
  dashboards: [{ name: 'Ops', key: 'ops', reconcile: 'declared', description: 'Daily', tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Map' }] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Board', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
});

// One build of the dashboards phase. The SDK's own `addSolutionComponent` is wrapped to record each call's arguments; `bound`
// makes the engine route's carrier over the build's SDK and observer (absent on today's route, which gets the CLI's transport
// shape: the barrier with the send observer inside it). On the engine route the lease's publication is stood in for
// (helpers/dashboard-receipt-stand-in.js): its permit publishes under the barrier, its `dry` answers the create's body.
async function build(bound) {
  const wire = createManagedWire({ platform: { createPublishesDashboardCaptions: false } });
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const { sdk } = await sdkOver(wire, { barrier, observer: sendObserver });
  const sdkAdds = [];
  const own = sdk.addSolutionComponent.bind(sdk);
  sdk.addSolutionComponent = (...a) => { sdkAdds.push(a); return own(...a); };
  const dir = makeTempDir('dash-membership-');
  const was = DECLARED_FEATURES.dashboards;
  DECLARED_FEATURES.dashboards = true;
  let err;
  try {
    const opts = { apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORIGIN, warn: () => {}, phases: ['dashboards'], provisionedLanguages: async () => wire.languages() };
    if (!bound) await runSdkBuild(spec(), { ...opts, sdk, publicationBarrier: barrier, sendObserver });
    else {
      // The carrier reaches the build only through an engine entry pair, sealed for a ready lease.
      const pair = createEngineEntry();
      const publication = Object.freeze(() => faceStandIn({ sdk, barrier }));
      await pair.run(spec(), opts, pair.seal(Object.freeze({ publication, configuration }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, bound: { ...bound({ sdk, sendObserver }), configurationView } }));
    }
  } catch (e) {
    err = e;
  } finally {
    DECLARED_FEATURES.dashboards = was;
  }
  const created = wire.log.find((c) => c.method === 'POST' && /^systemforms$/i.test(c.path));
  return { err, wire, sdkAdds, rootId: String(created.body.formid).toLowerCase() };
}

// The engine route's coordinator, standing in for the lease's: its runner runs the real contract with the build's observer (a
// bound runner supplies its own), hands the apply the lifecycle's create receipt (stood in for) and hands `membership` as the
// second argument of the family's own membership callback, noting when that callback returned.
const standIn = (membership, seen) => ({ sdk, sendObserver }) => ({
  workspaces: () => ({
    register() {},
    close() {},
    runFeature: (args) => runManagedFeature({
      ...args,
      sendObserver,
      apply: (arg) => args.apply(arg, receiptStandIn({ store: args.store, observer: sendObserver, sdk, arg })),
      ensureMembership: async (arg) => { await args.ensureMembership(arg, membership); seen.push('returned'); },
    }),
  }),
});

test('without a membership sender a declared dashboard joins the solution through the build\'s own SDK, as today', async () => {
  const { err, wire, sdkAdds, rootId } = await build();
  assert.equal(err, undefined, err && err.message);
  const ours = sdkAdds.filter(([a]) => String(a.componentId).toLowerCase() === rootId);
  assert.equal(ours.length, 1, 'one add of the dashboard');
  assert.deepEqual(Object.keys(ours[0][0]).sort(), ['componentId', 'componentType', 'solutionUniqueName']);
  assert.equal(ours[0][0].solutionUniqueName, SOLUTION);
  assert.equal(wire.log.filter((c) => /^AddSolutionComponent$/i.test(c.path)).length >= 1, true, 'the add left on the wire');
});

test('a membership sender handed by the lifecycle carries the dashboard\'s add, once, unbatched, before the callback returns, and the build\'s SDK sends none', async () => {
  const today = await build();
  const [todayArgs] = today.sdkAdds.find(([a]) => String(a.componentId).toLowerCase() === today.rootId);
  const seen = [];
  const handed = [];
  const membership = { addSolutionComponent: async (...a) => { handed.push(a); seen.push('add'); } };
  const { err, wire, sdkAdds, rootId } = await build(standIn(membership, seen));
  assert.equal(err, undefined, err && err.stack);
  assert.equal(wire.log.filter((c) => c.method === 'POST' && /^PublishXml$/i.test(c.path)).length, 1, 'published under the stood-in permit');
  assert.equal(handed.length, 1, 'one add, through the sender');
  assert.equal(handed[0].length, 1, 'one component per call, the SDK call\'s single argument');
  assert.deepEqual({ ...handed[0][0], componentId: '<id>' }, { ...todayArgs, componentId: '<id>' }, 'the SDK call\'s own arguments');
  assert.equal(String(handed[0][0].componentId).toLowerCase(), rootId);
  assert.deepEqual(seen, ['add', 'returned'], 'sent before the callback returned');
  assert.deepEqual(sdkAdds, [], 'nothing through the build\'s own SDK');
  assert.deepEqual(wire.log.filter((c) => /AddSolutionComponent|\$batch/i.test(c.path)), [], 'no add and no batch on the build\'s connection');
});
