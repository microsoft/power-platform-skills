'use strict'; // @test area=features layer=root kind=behaviour
// A declared form's managed settle on the engine route (form-layout-reconcile.js reconcileDeclaredForm, called by the build's forms
// phase). A form has no workspace scope of its own: it settles on the bound runner of the lease's PROVISION base workspace
// (`bound.runners('provision')`, engine/build/managed-lifecycle.js), so the attempt is observed (marked with a send window),
// windowed, committed and ended on that base's private selection, never a dashboard scope's and never the ambient contract's
// unobserved route. It hands the runner no owner, send observer or barrier of its own. With no runner handed (today's route)
// the settle is today's. On the engine route its solution membership leaves through the sender the lifecycle hands the
// membership callback as a second argument; without one, through the build's own SDK as today.
// The site wiring runs the real build (host/sdk-build.js) over the fake build org with a stand-in carrier; the lifecycle runs on
// the real lease publication, dispatch and binding store (helpers/bound-runner-lease.js), the form's own resolve / plan / apply /
// prove replaced by one POST through the run's view.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild, createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
const { standInTablePublication } = require('../helpers/stand-in-table-publication.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { runManagedFeature, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { reconcileDeclaredForm } = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');
const { DECLARED_FEATURES } = require('../../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { gatedClient } = require('../helpers/gated-fake-client.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { lease, parts, halt, errorOf, codesOf, ID, SOURCE } = require('../helpers/bound-runner-lease.js');

const SOLUTION = 'ContosoDeclared';
const spec = () => ({
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Declared', publisherPrefix: 'contoso' },
  app: { name: 'Declared Forms', uniqueName: 'contoso_declaredforms' },
  entities: [{ schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }] }],
  forms: [{
    entity: 'contoso_item', name: 'Declared Item', formType: 'Main', reconcile: 'declared',
    tabs: [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', fields: ['contoso_name', 'contoso_code'] }] }],
  }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});

// One build of the forms phase over a fresh fake org. The SDK's own `addSolutionComponent` is wrapped to record each call;
// `bound` is the engine route's carrier, sealed through an engine entry pair (absent on today's route, which gets the CLI's
// transport shape: the barrier with the send observer inside it).
async function build(bound, { heldTables } = {}) {
  const org = createFakeBuildOrg({ entities: { contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String' } } }, ...(heldTables && { heldTables, solution: { uniqueName: SOLUTION } }) });
  const dir = makeTempDir('form-runner-');
  const barrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: gatedClient(org, barrier, sendObserver) });
  await sdk.initWorkspace();
  const sdkAdds = [];
  const own = sdk.addSolutionComponent.bind(sdk);
  sdk.addSolutionComponent = (...a) => { sdkAdds.push(a); return own(...a); };
  const was = DECLARED_FEATURES.forms;
  DECLARED_FEATURES.forms = true;
  let err;
  try {
    const opts = { apply: true, publish: false, workspaceDir: dir, appDir: dir, env: org.origin, warn: () => {}, phases: ['forms'] };
    if (!bound) await runSdkBuild(spec(), { ...opts, sdk, publicationBarrier: barrier, sendObserver });
    else {
      // The table's publish that follows the form is the lease's: the stand-in's publication, on this build's barrier.
      const table = standInTablePublication(barrier);
      const pair = createEngineEntry();
      await pair.run(spec(), opts, pair.seal(Object.freeze({ configuration, publication: table.publication }), { state: () => 'ready', sdk, provisionSdk: sdk, creates: leaseCreates, publicationBarrier: barrier, bound: { ...bound, configurationView, workspaces: (scope) => (scope && scope.purpose === 'managed-table' ? table.workspaces(scope) : bound.workspaces(scope)) } }));
    }
  } catch (e) {
    err = e;
  } finally {
    DECLARED_FEATURES.forms = was;
  }
  return { err, sdkAdds, org };
}

// The engine route's table publish is the lease's (here the stand-in's, on the build's own barrier), so the build goes on past
// the form's settle and its membership and ends: it no longer stops at the table's publish.
const settled = (err) => {
  assert.equal(err, undefined, err && err.stack);
};

// The engine route's carrier, standing in for the root's: `runners(base)` answers a runner that records the arguments the form's
// settle handed it and runs the real contract, handing `membership` as the second argument of the form's membership callback.
function standIn(membership) {
  const asked = [];
  const seen = [];
  const order = [];
  const bound = {
    runners: (base) => { asked.push(`runners:${base}`); return (args) => { seen.push(args); return runManagedFeature({ ...args, ensureMembership: async (arg) => { await args.ensureMembership(arg, membership); order.push('returned'); } }); }; },
    workspaces: (scope) => { asked.push(`workspaces:${scope && scope.purpose}`); throw new Error('a form has no workspace scope'); },
  };
  return { bound, asked, seen, order };
}

test('on the engine route the forms phase settles a declared form on the provision base\'s bound runner, handing it none of the build\'s own keys', async () => {
  const s = standIn({ addSolutionComponent: async () => undefined });
  const { err, org } = await build(s.bound);
  settled(err);
  assert.deepEqual(org.publishLog(), ['tables contoso_item'], 'one PublishXml, naming the form\'s table, through the stand-in\'s permit');
  assert.deepEqual(s.asked, ['runners:provision'], 'the provision base\'s runner, never a dashboard scope\'s');
  assert.equal(s.seen.length, 1);
  const [args] = s.seen;
  assert.equal(args.family, 'form');
  for (const own of ['sendObserver', 'dispatchOwner']) assert.equal(Object.hasOwn(args, own), false, own);
});

// A carrier handed at all is the engine route: one that cannot answer the provision base's runner is an incomplete composition,
// refused with the composition's own code through the form's halt, before the form is prepared, marked or sent. The settle never
// falls back to the ambient contract (unwindowed, unobserved) nor to the build's own sends. (A `runners` that is not a function
// never reaches the build: the engine entry's seal refuses it.)
test('on the engine route a carrier that answers no runner for the provision base refuses the form, coded, before anything is sent', async () => {
  const carriers = {
    'no runners': {},
    'no runner answered': { runners: () => undefined },
    'a null runner': { runners: () => null },
    'a runner that is not a function': { runners: () => ({}) },
    'runners that throw': { runners: () => { throw new Error('the lease has no such base'); } },
  };
  for (const [name, bound] of Object.entries(carriers)) {
    const { err, sdkAdds, org } = await build(bound);
    assert.equal(err && err.name, 'BuildHalt', `${name}: ${err && err.stack}`);
    assert.equal(err.code, TERMINAL_CODES.NOT_COMPOSED, `${name}: ${err.message}`);
    assert.match(err.message, /declared form "contoso_item\/main\/declared item": not-composed — the build's managed lifecycle is incomplete/, `${name}: the form's own typed stop`);
    assert.deepEqual(org.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`), [], `${name}: nothing sent`);
    assert.deepEqual(sdkAdds, [], name);
  }
});

test('a declared form\'s membership leaves through the sender the lifecycle hands, with the SDK call\'s own arguments, once, before the callback returns; without one, through the build\'s SDK as today', async () => {
  const today = await build();
  assert.equal(today.err, undefined, today.err && today.err.message);
  assert.equal(today.sdkAdds.length, 1, 'today: one add, through the build\'s SDK');
  const handed = [];
  const s = standIn({ addSolutionComponent: async (...a) => { handed.push(a); s.order.push('add'); } });
  const engine = await build(s.bound);
  settled(engine.err);
  assert.equal(handed.length, 1, 'one add, through the sender');
  assert.equal(handed[0].length, 1, 'one component per call');
  assert.deepEqual({ ...handed[0][0], componentId: '<id>' }, { ...today.sdkAdds[0][0], componentId: '<id>' }, 'the SDK call\'s own arguments');
  assert.deepEqual(s.order, ['add', 'returned']);
  assert.deepEqual(engine.sdkAdds, [], 'nothing through the build\'s own SDK');
});

// A form is held by the solution when its table is held with all its subcomponents (rootcomponentbehavior 0): the proof
// names the form's table, so a rebuild adds nothing, on the engine route as on today's.
test('a declared form whose table the solution holds whole is proved held through its table: no add, through the handed sender or the build\'s SDK', async () => {
  const today = await build(undefined, { heldTables: { contoso_item: 0 } });
  assert.equal(today.err, undefined, today.err && today.err.message);
  assert.deepEqual(today.sdkAdds, [], 'today: held through its table');
  const handed = [];
  const s = standIn({ addSolutionComponent: async (...a) => { handed.push(a); } });
  const engine = await build(s.bound, { heldTables: { contoso_item: 0 } });
  settled(engine.err);
  assert.deepEqual([handed, engine.sdkAdds], [[], []], 'held through its table: nothing added');
  assert.deepEqual(s.order, ['returned']);
});

// The form as reconcileDeclaredForm takes it, on the lease helper's provision source.
const FORM = Object.freeze({ entity: 'account', name: 'Main', formType: 'Main', reconcile: 'declared', tabs: [] });
const settleForm = ({ store, runBarrier }, runFeature, extra = {}) => reconcileDeclaredForm(
  { form: FORM, spec: {}, def: { entityLogicalName: 'account' }, sdk: SOURCE },
  { store, barrier: runBarrier, halt, catalog: {}, ensureMembership: async () => undefined, phase: 'forms', ...extra },
  runFeature,
);
const ORDER = ['markSending', 'window', 'apply', 'noteAttemptDispatch', 'POST 204', 'prove', 'noteSaved', 'owner.commit', 'commitGroup', 'owner.endCommitted', 'release'];

test('a declared form settles on the base\'s bound runner: observed, windowed, committed and ended on the base\'s own selection, released on the run\'s barrier', async () => {
  await lease(async (h) => {
    const out = await settleForm(h, h.lc.managed('provision'));
    assert.ok(out.group, 'committed');
    assert.deepEqual(h.trace, ORDER);
    assert.equal(h.marks.length, 1);
    assert.equal(h.marks[0].observed, true, 'the attempt is marked observed: its sends are counted, never downgraded');
    assert.deepEqual(h.attempts, ['POST']);
    const [args] = h.seen;
    assert.equal(Object.getPrototypeOf(args.store), h.store, 'the latched store, behind the invocation\'s keyed claim and saved note');
    assert.equal(args.barrier, h.runBarrier, 'the barrier the build handed, never one of its own');
    assert.equal(Object.hasOwn(args, 'sendObserver'), false);
    // Another attempt on the same base takes no second owner: the form's selection IS the base's.
    h.drive.parts = (args) => parts(h.trace, h.post, [args.family, args.key, '22222222-2222-4222-8222-222222222222']);
    const other = await errorOf(h.lc.managed('provision')({ phase: 'forms', family: 'form', key: 'account/other', knownScopes: [{ type: 'table', table: 'account' }], knownIds: [], store: h.store, halt, preflight: async () => undefined }));
    assert.equal(other, null);
    assert.equal(h.takes.length, 1, 'one owner: the provision base\'s');
  }, { replaced: ['form'] });
});

test('an engine form settle handed a send observer of its own is refused before anything is marked or sent', async () => {
  await lease(async (h) => {
    const err = await errorOf(settleForm(h, h.lc.managed('provision'), { sendObserver: Object.freeze({ installed: true }) }));
    assert.ok(codesOf(err).includes(TERMINAL_CODES.REFUSED), `refused: ${codesOf(err)}`);
    assert.deepEqual([h.trace, h.takes, h.attempts, h.seen], [[], [], [], []]);
  }, { replaced: ['form'] });
});

test('a pending form attempt that recovery proves without sending opens no window', async () => {
  await lease(async (h) => {
    // The form's own reads of the stand-in row (its local-copy preflight, and the create's presence read on recovery) are
    // stood in: the row has no local copy, and it is there.
    const bound = h.lc.managed('provision');
    const runForm = (args) => bound({ ...args, preflight: async () => undefined, resumeCreate: async () => ({ root: 'present' }) });
    let fail = true;
    h.drive.parts = (args) => {
      const p = parts(h.trace, h.post, [args.family, args.key, ID]);
      return { ...p, prove: async (...a) => { if (fail) throw Object.assign(new Error('lost'), { code: 'managed-proof-failed' }); const r = await p.prove(...a); return { ...r, records: r.records.map((x) => ({ ...x, origin: 'adopted' })) }; } };
    };
    assert.ok(await errorOf(settleForm(h, runForm)), 'the first attempt is left pending');
    fail = false;
    h.trace.length = 0;
    const sent = h.attempts.length;
    // Its create was never acknowledged, so binding the proved row takes the form's adoption approval.
    await settleForm(h, runForm, { authorizedAdoption: true });
    assert.equal(h.attempts.length, sent, 'nothing sent again');
    assert.equal(h.trace.includes('window'), false, h.trace.join(', '));
    assert.equal(h.seen.length, 2, 'both runs on the bound runner');
  }, { replaced: ['form'] });
});

// The stand-in answers as the lease's table permit does, so a test cannot pass on a request that permit would refuse: its {post}
// sends only the codec's POST /PublishXml with a string ParameterXml, and nothing once the publish's work has settled.
test('the stand-in table publication refuses a request that is not a PublishXml, and any request after its work, unsent', async () => {
  const sent = [];
  const table = standInTablePublication(createPublicationBarrier());
  const selection = {};
  table.workspaces({ purpose: 'managed-table', operation: 'publish', base: 'provision' }).register(selection, { dataverse: { post: async (path, body) => { sent.push([path, body]); return { status: 204 }; } } });
  const args = { token: 'stand-in', scope: { type: 'table', table: 'contoso_item' }, onDispatch: () => {} };
  const XML = '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>';
  let kept = null;
  await table.publication(selection).permit(args, async ({ post }) => {
    kept = post;
    for (const [path, body] of [['/AddSolutionComponent', { ParameterXml: XML }], ['/PublishXml', {}], ['/PublishXml', { ParameterXml: 1 }]]) {
      await assert.rejects(post(path, body), { code: 'publication-refused' }, path);
    }
    await post('/PublishXml', { ParameterXml: XML, extra: true });
  });
  await assert.rejects(kept('/PublishXml', { ParameterXml: XML }), { code: 'publication-refused' }, 'after its work');
  assert.deepEqual(sent, [['/PublishXml', { ParameterXml: XML }]], 'the one PublishXml, as the codec sends it');
});