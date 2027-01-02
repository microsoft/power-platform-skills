'use strict'; // @test area=build layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The create port with stable identities (host/creates-port.js): the plain pass-through's call shape, with ids allocated from the
// plan's intents for protected kinds only. These tests pin what the port may and may not conclude from one execute.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createCreatesPort, createCreatesPortForSpec, primaryDispatchEvidence } = require('../../../../../../plugins/model-apps/scripts/host/creates-port.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { intentFor, capabilityFor, allocates, kindAliasOf, DESCRIPTORS } = require('../../../../../../plugins/model-apps/engine/contract/creates-capabilities.js');
const { stableCreateIdV1 } = require('../../../../../../plugins/model-apps/engine/contract/creates-identity.js');
const { checkBuildRouteEdges, BUILD_ROUTE_SELECTION } = require('../helpers/architecture.js');
const { readMoves } = require('../helpers/module-history.js');
const { libOrHost } = require('../helpers/lib-or-host.js');

const SOL = { kind: 'solution', solution: 'contosocore' };
const TABLE = { kind: 'table', solution: 'contosocore', table: 'contoso_order' };
const profile = intentFor('fieldSecurityProfile', {
  key: 'pii', scope: SOL, declaration: { key: 'pii' },
  children: [
    { locator: 'contoso_order.contoso_ssn', childKind: 'fieldPermission', declaration: { table: 'contoso_order', column: 'contoso_ssn' } },
    { locator: 'contoso_order.contoso_dob', childKind: 'fieldPermission', declaration: { table: 'contoso_order', column: 'contoso_dob' } },
  ],
});
const view = intentFor('view', { key: 'contoso_order|active', scope: TABLE, declaration: { queryType: 0, name: 'Active' } });
const chart = intentFor('chart', { key: 'contoso_order|by owner', scope: TABLE, declaration: { name: 'By owner' } });
const VIEW_ID = stableCreateIdV1({ scope: TABLE, kind: 'view', keyParts: view.keyParts });
const CHILD_KEYS = ['contoso_order.contoso_ssn', 'contoso_order.contoso_dob'];
const stable = (extra = {}) => createCreatesPort({ mode: 'stable', protectedKinds: ['view', 'chart', 'appTheme'], intents: [view, chart], ...extra });
const codeOf = async (p) => { try { await p; } catch (e) { return e.code; } return 'resolved'; };

test('a protected create is sent with the derived ids, exactly once, and a saved answer at that id is created', async () => {
  const port = stable();
  const calls = [];
  const out = await port.run({ kind: 'view', key: 'contoso_order|active', identity: { name: 'Active' } }, async (ids) => {
    calls.push(ids);
    return { type: 'view', id: ids.id.toUpperCase(), saved: true };
  });
  assert.deepStrictEqual(calls, [{ id: VIEW_ID, childIds: {} }]);
  assert.strictEqual(out.outcome, 'created');
  assert.strictEqual(out.evidence, 'sdk-acknowledged');
  assert.strictEqual(out.id, VIEW_ID);
  assert.deepStrictEqual(out.ids, { id: out.id, childIds: out.childIds });
  // A second port (a new process, a rerun) allocates the same id: nothing was recorded.
  const again = await stable().run({ kind: 'view', key: 'contoso_order|active' }, async (ids) => ({ id: ids.id, saved: true }));
  assert.strictEqual(again.id, VIEW_ID);
  assert.strictEqual(port.identityFor('view', 'contoso_order|active').id, VIEW_ID);
});

test('preparatory reads inside execute work, and their failure is rethrown as the same object with the attempted ids', async () => {
  const port = stable();
  const reads = [];
  await port.run({ kind: 'view', key: 'contoso_order|active' }, async ({ id }) => { reads.push('GET'); return { id, saved: true }; });
  assert.deepStrictEqual(reads, ['GET']);
  const boom = Object.assign(new Error('read failed'), { code: 'HTTP_503', transient: true });
  let caught;
  try { await port.run({ kind: 'view', key: 'contoso_order|active' }, async () => { throw boom; }); } catch (e) { caught = e; }
  assert.strictEqual(caught, boom, 'the error keeps its identity, code and retry signal');
  assert.strictEqual(caught.transient, true);
  assert.strictEqual(caught.createAttempt.id, port.identityFor('view', 'contoso_order|active').id);
  assert.strictEqual(caught.createAttempt.evidence, null, 'a failed preparatory read is not evidence the create was sent');
  assert.ok(!Object.keys(caught).includes('createAttempt'), 'the annotation is not enumerable (envelopes and logs are unchanged)');
});

test('an empty, malformed or foreign answer never becomes a create', async () => {
  for (const answer of [undefined, null, 'ok', { saved: true }, { id: 'nope', saved: true }]) {
    assert.strictEqual(await codeOf(stable().run({ kind: 'chart', key: 'contoso_order|by owner' }, async () => answer)), 'create-identity-unverified', JSON.stringify(answer));
  }
  assert.strictEqual(await codeOf(stable().run({ kind: 'chart', key: 'contoso_order|by owner' }, async () => ({ id: '0f0f0f0f-1111-4222-8333-444444444444', saved: true }))), 'create-identity-conflict');
  assert.strictEqual(await codeOf(stable().run({ kind: 'chart', key: 'contoso_order|by owner' }, async ({ id }) => ({ id }))), 'create-identity-unverified', 'neither saved nor adopted');
});

test('a by-value failure is thrown as its own error, annotated; ARTIFACT_ALREADY_EXISTS is evidence of dispatch', async () => {
  const port = stable();
  const already = Object.assign(new Error('a record with matching key values already exists'), { code: 'ARTIFACT_ALREADY_EXISTS' });
  let caught;
  let calls = 0;
  try {
    await port.run({ kind: 'chart', key: 'contoso_order|by owner' }, async ({ id }) => { calls += 1; return { type: 'chart', id, saved: false, error: already }; });
  } catch (e) { caught = e; }
  assert.strictEqual(calls, 1, 'the port never sends again');
  assert.strictEqual(caught, already);
  assert.strictEqual(caught.createAttempt.evidence, 'already-exists');
  assert.strictEqual(caught.createAttempt.id, port.identityFor('chart', 'contoso_order|by owner').id);
  // A thrown wrapper whose cause is the collision is the same evidence.
  assert.strictEqual(primaryDispatchEvidence(new Error('push failed', { cause: already })), 'already-exists');
  // An answer the HTTP client marked as following an earlier ambiguous send of the same request.
  const body = {};
  Object.defineProperty(body, Symbol.for('power-platform-skills.http-send-history'), { value: { sends: 2, earlierAmbiguous: true } });
  assert.strictEqual(primaryDispatchEvidence(Object.assign(new Error('500'), { body })), 'ambiguous-dispatch');
  assert.strictEqual(primaryDispatchEvidence(Object.assign(new Error('400'), { code: 'VALIDATION' })), null);
});

// A push's facts are judged "unknown" as every other write is (engine/transport/write-outcome.js outcomeUnknown): the SDK's typed outcome
// bound to them counts as their own `outcome` field does, for the create's evidence of dispatch and for the SDK error a halt names.
test('push facts the SDK types as unknown are an unknown push, as facts that say so themselves', () => {
  const { bindWriteOutcome } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const { sdkErrorOf } = require('../../../../../../plugins/model-apps/engine/managed/push-outcome.js');
  const withFacts = (facts) => Object.defineProperty(new Error('push failed'), 'pushFacts', { value: facts });
  const typedUnknown = (facts) => bindWriteOutcome(facts, () => ({ outcome: 'unknown', retryable: false }));
  const inner = new Error('the SDK\'s own error');
  assert.strictEqual(primaryDispatchEvidence(withFacts({ type: 'view', id: 'v', outcome: 'unknown' })), 'outcome-unknown');
  assert.strictEqual(primaryDispatchEvidence(withFacts(typedUnknown({ type: 'view', id: 'v', outcome: 'failed' }))), 'outcome-unknown');
  assert.strictEqual(primaryDispatchEvidence(withFacts({ type: 'view', id: 'v', outcome: 'failed' })), null);
  assert.strictEqual(sdkErrorOf(withFacts(typedUnknown({ type: 'view', outcome: 'failed', error: inner })), 'PUSH_OUTCOME_UNKNOWN', 'view'), inner);
  assert.strictEqual(sdkErrorOf(withFacts({ type: 'view', outcome: 'failed', error: inner }), 'PUSH_OUTCOME_UNKNOWN', 'view'), null);
});

test('adoption is a match, never a creation \u2014 and only where the SDK adopts natively', async () => {
  const out = await stable().run({ kind: 'view', key: 'contoso_order|active' }, async ({ id }) => ({ id, saved: false, adoptedExisting: true }));
  assert.strictEqual(out.outcome, 'matched');
  assert.strictEqual(out.evidence, 'sdk-adopted-exact');
  assert.strictEqual(await codeOf(stable().run({ kind: 'chart', key: 'contoso_order|by owner' }, async ({ id }) => ({ id, saved: false, adoptedExisting: true }))), 'create-identity-conflict');
  // An adoption with an error beside it is a failure, as the build's pushFailed reads it.
  const err = new Error('x');
  let caught;
  try { await stable().run({ kind: 'view', key: 'contoso_order|active' }, async ({ id }) => ({ id, saved: false, adoptedExisting: true, error: err })); } catch (e) { caught = e; }
  assert.strictEqual(caught, err);
});

test('a protected create has no children, and the kind and key must be planned, before anything runs', async () => {
  let ran = 0;
  const exec = async ({ id }) => { ran += 1; return { id, saved: true }; };
  assert.strictEqual(await codeOf(stable().run({ kind: 'view', key: 'contoso_order|active', childKeys: ['x'] }, exec)), 'create-identity-invalid', 'a child of a single-row kind');
  assert.strictEqual(await codeOf(stable().run({ kind: 'view', key: 'other' }, exec)), 'create-identity-invalid', 'an unplanned key');
  assert.strictEqual(ran, 0);
  assert.strictEqual(await codeOf(Promise.resolve().then(() => createCreatesPort({ mode: 'stable', protectedKinds: ['nonsense'] }))), 'create-identity-unsupported');
  for (const gated of ['app', 'appaction', 'businessRule', 'bpf', 'genPage', 'securityRole', 'table']) {
    assert.strictEqual(await codeOf(Promise.resolve().then(() => createCreatesPort({ mode: 'stable', protectedKinds: [gated] }))), 'create-identity-unsupported', gated);
  }
  // Two intents that would be one row are refused when the plan is read.
  const twin = intentFor('view', { key: 'other-key', scope: TABLE, declaration: { queryType: 0, name: 'ACTIVE' } });
  assert.strictEqual(await codeOf(Promise.resolve().then(() => createCreatesPort({ mode: 'stable', protectedKinds: ['view'], intents: [view, twin] }))), 'create-identity-invalid');
});

// --- no kind whose create writes child rows is protected in this release -----------------------------------------------------------
// A parent's binding is not authority over a row at a child's derived id: a protected rerun could rewrite a child a maker made and
// report it created. So every kind with child rows (and every other gated kind) is refused wherever protection could be turned on,
// and keeps the plain create path - random ids, one call - on the stable port the build hands its phases.
const PROTECTED_KINDS = ['chart', 'connectionReference', 'view'];
// Listed, not derived from the descriptors: each kind keeps its own test even if its gate is lost.
const GATED = ['app', 'appaction', 'bpf', 'businessRule', 'customApi', 'dashboard', 'duplicateRule', 'environmentVariable', 'fieldSecurityProfile', 'form', 'genPage'];

test('the protected kinds are exactly the single-row kinds; every kind with child rows is gated', () => {
  assert.deepStrictEqual(Object.keys(DESCRIPTORS).filter(allocates).sort(), PROTECTED_KINDS);
  for (const kind of PROTECTED_KINDS) assert.deepStrictEqual([DESCRIPTORS[kind].aggregate, DESCRIPTORS[kind].children], [false, undefined], kind);
  assert.deepStrictEqual(Object.keys(DESCRIPTORS).filter((k) => DESCRIPTORS[k].class === 'C' && !allocates(k)).sort(), GATED);
  for (const kind of GATED) assert.match(DESCRIPTORS[kind].gate, /\S/, `${kind} says why it is gated`);
});

const GATED_SPEC = {
  createIdentity: 'stable-v1', solution: { uniqueName: 'ContosoCore' },
  views: [{ entity: 'contoso_order', name: 'Active' }], charts: [{ entity: 'contoso_order', name: 'By owner', chartType: 'column', groupBy: 'ownerid' }],
  forms: [{ entity: 'contoso_order', name: 'Order' }], dashboards: [{ name: 'Orders' }],
  fieldSecurityProfiles: [{ key: 'pii', name: 'PII', permissions: [{ table: 'contoso_order', column: 'contoso_ssn' }] }],
};
const childKindsOf = (kind) => Object.keys(DESCRIPTORS[kind].children || {});

for (const kind of GATED) {
  test(`${kind} is gated: protection cannot be turned on, and it keeps the plain create path with nothing protected`, async () => {
    const refused = (e) => e.code === 'create-identity-unsupported' && e.message.includes(kind);
    // Refused activation: the port, the spec's port (as a shipped or a feature kind, with or without createIdentity) and the plan.
    assert.throws(() => createCreatesPort({ mode: 'stable', protectedKinds: ['view', kind], intents: [view] }), refused);
    for (const spec of [GATED_SPEC, { solution: GATED_SPEC.solution }]) {
      assert.throws(() => createCreatesPortForSpec(spec, { intents: [view], shippedKinds: ['view', kind] }), refused);
      assert.throws(() => createCreatesPortForSpec(spec, { intents: [], featureKinds: [kind] }), refused);
    }
    // The legacy path on the stable port the build would hand its phases: random ids, one call each, nothing protected or identified.
    let n = 0;
    const port = createCreatesPortForSpec(GATED_SPEC, { intents: [view, chart], shippedKinds: ['view', 'chart'], newId: () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}` });
    assert.strictEqual(port.mode, 'stable');
    for (const k of [kind, ...childKindsOf(kind)]) {
      assert.strictEqual(port.protects(k), false, k);
      assert.strictEqual(port.identityFor(k, 'k'), null, k);
      const calls = [];
      const exec = async (ids) => { calls.push(ids); return { id: ids.id, saved: true }; };
      const first = await port.run({ kind: k, key: 'k', identity: { parentKind: kind, parentKey: 'k', slot: 's' } }, exec);
      const second = await port.run({ kind: k, key: 'k' }, exec);
      assert.strictEqual(calls.length, 2, k);
      assert.notStrictEqual(first.id, second.id, `${k}: a fresh id each time, as before`);
      assert.strictEqual(first.evidence, undefined, `${k}: the plain pass-through answer`);
      const err = new Error('x');
      await assert.rejects(port.run({ kind: k, key: 'k' }, async () => { throw err; }), (e) => e === err && e.createAttempt === undefined);
    }
  });
}

test('an unprotected kind on a stable port is the plain pass-through, unchanged', async () => {
  let n = 0;
  const newId = () => `00000000-0000-4000-8000-00000000000${n++}`;
  const port = stable({ newId });
  const err = new Error('x');
  const out = await port.run({ kind: 'dashboard', key: 'd', childKeys: ['a'] }, async (ids) => ({ got: ids }));
  const id = '00000000-0000-4000-8000-000000000000';
  const childIds = { a: '00000000-0000-4000-8000-000000000001' };
  assert.deepStrictEqual(out, { outcome: 'created', id, childIds, ids: { id, childIds }, result: { got: { id, childIds } } });
  await assert.rejects(port.run({ kind: 'dashboard', key: 'd' }, async () => { throw err; }), (e) => e === err && e.createAttempt === undefined);
  assert.strictEqual(port.protects('dashboard'), false);
  assert.strictEqual(port.identityFor('dashboard', 'd'), null);
});

test('the theme setter runs once, answers applied with no ids and no receipt, and an unknown outcome is never re-sent', async () => {
  let calls = 0;
  const out = await stable().run({ kind: 'appTheme', key: 'app' }, async (ids) => {
    calls += 1;
    assert.deepStrictEqual(ids, { id: null, childIds: {} });
    return { outcome: 'updated', published: true, appId: '0f0f0f0f-1111-4222-8333-444444444444', webResourceId: '0f0f0f0f-1111-4222-8333-555555555555' };
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(out.outcome, 'applied');
  assert.strictEqual(out.id, null);
  assert.deepStrictEqual(out.result, { outcome: 'updated', published: true }, 'the ids in the SDK answer are not projected');
  calls = 0;
  assert.strictEqual(await codeOf(stable().run({ kind: 'appTheme', key: 'app' }, async () => { calls += 1; return undefined; })), 'create-outcome-unknown');
  assert.strictEqual(calls, 1);
});

test('passthrough mode is the plain pass-through, call for call', async () => {
  let a = 0;
  let b = 0;
  const ours = createCreatesPort({ mode: 'passthrough', newId: () => `id-${a++}` });
  const plain = createPassthroughCreates({ newId: () => `id-${b++}` });
  const exec = async (ids) => ({ sent: ids });
  assert.deepStrictEqual(await ours.run({ kind: 'fieldSecurityProfile', key: 'pii', childKeys: CHILD_KEYS }, exec), await plain.run({ kind: 'fieldSecurityProfile', key: 'pii', childKeys: CHILD_KEYS }, exec));
  assert.strictEqual(ours.run, ours.run);
  assert.strictEqual(ours.protects('fieldSecurityProfile'), false);
  await assert.rejects(ours.run({ kind: '', key: 'x' }, exec), TypeError);
});

test('the spec decides the mode: no createIdentity and no new feature intents is the pass-through', () => {
  const reference = intentFor('connectionReference', { key: 'contoso_sharepoint', scope: SOL, declaration: { logicalName: 'contoso_sharepoint' } });
  assert.strictEqual(createCreatesPortForSpec({}, { shippedKinds: ['view', 'chart'] }).mode, 'passthrough');
  assert.strictEqual(createCreatesPortForSpec({}, { shippedKinds: ['view'], intents: [view], featureKinds: ['connectionReference'] }).mode, 'passthrough', 'a feature kind with no declaration in this spec');
  const feature = createCreatesPortForSpec({}, { intents: [reference], featureKinds: ['connectionReference'], shippedKinds: ['view'] });
  assert.strictEqual(feature.mode, 'stable');
  assert.deepStrictEqual(['connectionReference', 'view'].map(feature.protects), [true, false], 'a new feature is protected; legacy kinds stay legacy');
  const on = createCreatesPortForSpec({ createIdentity: 'stable-v1' }, { intents: [view, chart], shippedKinds: ['view', 'chart'] });
  assert.deepStrictEqual(['view', 'chart', 'form'].map(on.protects), [true, true, false]);
  assert.throws(() => createCreatesPortForSpec({ createIdentity: true }), (e) => e.code === 'create-identity-invalid');
  // A field security profile (a profile with permission rows) cannot be a feature kind in this release.
  assert.throws(() => createCreatesPortForSpec({}, { intents: [profile], featureKinds: ['fieldSecurityProfile'] }), (e) => e.code === 'create-identity-unsupported');
});

// --- no regression: a default build cannot reach any of this ---------------------------------------------------------------------
// Walks the build's relative require graph from its entry points. The port is wired in at exactly two edges: the engine requires
// creates-stable-build.js inside the branch a spec with createIdentity takes, and creates-catalog.js inside the settlement of a
// declared form (forms[].reconcile "declared"), a declared dashboard (dashboards[].reconcile "declared"), a declared business rule
// (businessRules[].reconcile "declared") or a declared process flow (businessProcessFlows[].reconcile "declared"), the only places a build without createIdentity takes ids from a catalog. The business-rule
// helper (rule-settlement.js) loads the catalog itself, so the engine's, the spec gate's and the rule reader's (declared-rule-io.js,
// for verify and the managed download) requires of it are gated edges too. The process-flow helper (bpf-settlement.js) does the same,
// so the engine's, the spec gate's and the flow reader's (declared-bpf-io.js) requires of it are gated edges as well. The
// dashboard helper (dashboard-reconcile.js) derives its seed cell ids with creates-identity.js only on a declared dashboard's
// create, and its workspace scope (dashboard-recovery-workspace.js) reads a retained create copy with creates-local.js only for
// a declared dashboard; each through one lazy accessor, so those edges are gated too. A refused dashboard create's continuation
// (dashboard-create-reopen.js) reads that copy with creates-local.js only inside the decision that reopens it, a gated edge too. The record of an ordinary view create stopped
// with its outcome unknown (ordinary-view-continuation.js) reads the copy it kept with creates-local.js only when a rerun reopens it,
// so that edge is gated as well. Verify (verify-model-app.js, which the
// build requires for its inline --verify) requires configuration-protected.js only through its own loader, which host/verify-node.js calls only for an App Spec with configurationIdentity,
// so that edge is gated as well. The build command requires managed-create-transport.js only to make (and compose) the managed create
// gate of an apply where protected configuration is in play (sdk-build.js protectedConfigurationInPlay, the command's predicate); the engine requires the managed create context and the
// configuration hookup's modules only where it asks the context's hookup factory (protectedConfigurationFor) for the hookup, which it
// does only once that gate exists; those edges are gated too. The configuration runtime (configuration-build.js, made
// only for an App Spec that declares configuration) requires the default
// create writer and its plan and receipt modules (#807) only inside createUnitsFor and the receipt guard only in a preflight that has its
// capability, and configuration-artifacts.js requires the plan and
// receipt modules only inside the create-unit helpers a step with ctx.createUnits calls; build-model-app.js attaches the writer's bridge
// through configuration-create-bridge.js, which requires nothing. The configuration create receipt guard (configuration-create-guard.js,
// which every build entry calls) loads the receipt modules only through lazy accessors, and only after its fast path found evidence in
// the workspace. Verify (verify-spec.js) requires creates-stable-build.js only to derive the stable id of a declared view that shares
// its name with another under createIdentity (#845). Those edges are gated too. The build requires view-publication-recovery.js only
// when the workspace store holds a managed publish that may have been sent (routeStored answers it), through the run's handed view
// recovery (sdk-build.js nodeWriterDefaults viewRecovery); that edge is gated too. Apart
// from those gated edges the default build must load none of the new modules, and must still hand the engine the plain pass-through.
// The engine is the build writer, host/sdk-build.js cut into lib/build-writer/ (its parts moving on to engine/build/writer/): each of its
// gated edges is named by the part that holds the lazy require (a path under lib/ or engine/, since a part's file name - run.js, views.js -
// is not unique in the plugin), and the rest by file name as before. The settlements the parts are handed (engine/ports/writer.js
// WRITER_DEFAULTS) are, on this route, forwarders in the facade (sdk-build.js nodeWriterDefaults) that require their library binding only
// when a part calls them: the stable creates only from the branch a spec with createIdentity takes, the rule and process-flow helpers only
// for a declared rule or flow, the protected configuration hookup only behind the configuration gate. Those edges are gated as the parts' own requires were. The refused view creates' store (WRITER_PORTS
// stores.refusedViewCreates) is likewise a set of forwarders there (sdk-build.js nodeWriterPorts) that require stable-view-refusal.js
// only when a stable view create calls them, so that edge is gated too. The command line's offline plan is made over ports and a receipt guard
// of its own (scripts/host/build-plan-ports.js offlineWriterPorts, offlineCreateGuard), which hold the same forwarders: the refused view
// creates' store, and the three create modules the guard's binding loads for a workspace that holds a receipt. The apply the command line makes
// itself loads, beside its sign-in, what the engine host's make loads after it (build-model-app.js LOADED_BESIDE_SIGN_IN), so the command names those modules
// too; they are reached on the engine route only, whose one edge this walk cuts.
const GATED_EDGES = [['verify-spec.js', 'creates-stable-build.js'],
  ...['workspace-configuration-memory.js', 'configuration-create-bindings.js', 'configuration-protected.js', 'build-root-bases.js', 'build-protected-hookup.js', 'build-root-leases.js'].map((to) => ['build-model-app.js', to]),
  ['sdk-build.js', 'creates-stable-build.js'], ['sdk-build.js', 'rule-settlement.js'], ['sdk-build.js', 'bpf-settlement.js'], ['sdk-build.js', 'stable-view-refusal.js'],
  ['engine/build/writer/forms.js', 'creates-catalog.js'], ['engine/build/writer/dashboards.js', 'creates-catalog.js'], ['engine/build/writer/business-rules.js', 'creates-catalog.js'], ['engine/build/writer/business-process-flows.js', 'creates-catalog.js'],
  ['engine/build/writer/business-rules.js', 'rule-settlement.js'], ['app-spec.js', 'rule-settlement.js'], ['declared-rule-io.js', 'rule-settlement.js'], ['engine/build/writer/business-process-flows.js', 'bpf-settlement.js'], ['app-spec.js', 'bpf-settlement.js'], ['declared-bpf-io.js', 'bpf-settlement.js'], ['dashboard-reconcile.js', 'creates-identity.js'], ['dashboard-recovery-workspace.js', 'creates-local.js'], ['dashboard-create-reopen.js', 'creates-local.js'], ['ordinary-view-continuation.js', 'creates-local.js'], ['verify-model-app.js', 'configuration-protected.js'],
  ['sdk-build.js', 'managed-create-context.js'], ['sdk-build.js', 'view-publication-recovery.js'], ['sdk-build.js', 'configuration-create-bindings.js'], ['sdk-build.js', 'configuration-protected.js'],
  ['engine/build/writer/call-inputs.js', 'final-outcome-veto.js'],
  ['configuration-build.js', 'configuration-create-writer.js'], ['configuration-build.js', 'configuration-create-state.js'], ['configuration-build.js', 'configuration-create-plan.js'], ['configuration-build.js', 'configuration-create-recovery.js'],
  ['configuration-artifacts.js', 'configuration-create-plan.js'], ['configuration-artifacts.js', 'configuration-create-state.js'],
  ['configuration-create-guard.js', 'configuration-create-recovery.js'], ['configuration-create-guard.js', 'configuration-create-state.js'], ['configuration-create-guard.js', 'configuration-create-plan.js'],
  ['build-plan-ports.js', 'stable-view-refusal.js'], ['build-plan-ports.js', 'configuration-create-recovery.js'], ['build-plan-ports.js', 'configuration-create-state.js'], ['build-plan-ports.js', 'configuration-create-plan.js']];
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
// A module as GATED_EDGES names an importer: a build-writer part by its path under the plugin (engine/build/writer/..., or under scripts/
// as lib/build-writer/... where a record from before the writer moved names it), and any other module by its file name. A moved part keeps a path of its own, so its gated
// edge cannot fall back to a basename another module shares.
const importerName = (file) => {
  const rel = path.relative(SCRIPTS, file).split(path.sep).join('/');
  if (rel.startsWith('lib/build-writer/') || rel.startsWith('host/build-writer/')) return rel;
  if (rel.startsWith('../engine/build/writer/')) return rel.slice('../'.length);
  return path.basename(file);
};
// The build command reaches the engine route only through its one lazy edge (BUILD_ROUTE_SELECTION, checked site by site); a
// walk of today's route cuts that edge alone, and the feature-gated edges above stay as they are.
const PLUGIN = path.join(PLUGIN_ROOT);
const SELECTION = [BUILD_ROUTE_SELECTION.importer, BUILD_ROUTE_SELECTION.target].map((f) => path.join(PLUGIN, f));
function requireGraph(entry, { gated = false, cut = false } = {}) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
      let target = path.resolve(path.dirname(file), m[2]);
      if (!fs.existsSync(target) && fs.existsSync(`${target}.js`)) target = `${target}.js`;
      if (gated && GATED_EDGES.some(([from, to]) => importerName(file) === from && path.basename(target) === to)) continue;
      if (cut && file === SELECTION[0] && target === SELECTION[1]) continue;
      if (/\.js$/.test(target) && fs.existsSync(target) && !target.includes(`${path.sep}vendor${path.sep}`)) stack.push(target);
    }
  }
  return seen;
}

// Today's route, as the build command loads it with the engine edge cut: every module, as sorted plugin-relative paths joined by
// line feeds, hashed. A module that joins or leaves today's route's reach changes it. 448 since a plan and a preview run on the plan
// host (build-model-app.js loads host/build-plan-host.js on demand): its closure added host/build-plan-host.js, build-root-bases.js,
// injected-socket.js, node-command-run.js, node/cancel.js, node/entropy.js, node/storage.js and host/node/engine-node-tokens.js - no stable-identity
// module. 449 with host/node/workspace-upgrade.js: every apply wraps its app-folder store in it, and on a bundle that writes format 1 that
// wrapper passes every call through unchanged. 446 since the old build host left the product (its test copy has
// since gone too, with the test seam): host/ambient-build-host.js and the two modules only it loaded, host/configuration-create-bridge.js
// and host/deferred-workflow-gate.js (then under lib/), left the reach. 447 with engine/features/views/default-view-enrich-step.js, where the default views' enrichment
// step moved out of host/sdk-build.js - no stable-identity module. 448 with engine/features/security/role-refusal-words.js, which words
// the SDK's refusal of a security role the build may not change - no stable-identity module. 449 with host/genpage-compiler-identity.js,
// which binds a page turn to the SDK core that compiles it (host/genpage-sdk.js) - no stable-identity module. 450 with engine/transport/insert-outcome.js,
// which judges the sample rows' bulk insert (sent once; an unknown outcome stops the build) - no stable-identity module. 451 with
// engine/transport/unanswered-create.js, where the reading of a create that lost its answer moved out of host/retry-policy.js to keep that module in its
// line budget - no stable-identity module. 453 with host/node/state-files.js and host/node/state-locks.js, the workspace file and lock
// ports the shared Node ports (host/node/ports.js) hand out - no stable-identity module. 468 with the local-state modules moved into
// engine/state/ and engine/features/pages/ (their lib/ files stay as bindings) - no stable-identity module. 483 with the transport and contract modules moved into engine/transport/ and
// engine/contract/ (their lib/ files stay as bindings) and the app-list and solution-provision operations - no stable-identity module. 531 since
// host/sdk-build.js was cut into the 49
// parts of lib/build-writer/ (it stays as their facade), whose leaf imports name engine/ modules directly, so lib/page-manifest.js, an
// alias only host/sdk-build.js required, left the reach and the product - no stable-identity module.
// The create modules only the gated stable-identity edge may load (the stable creates the form-retirement part calls behind `spec.createIdentity !== undefined`): every
// lib/creates-*.js but the plain pass-through, which today's route wires.
// Listed by their library paths and followed through the recorded moves (helpers/module-history.js), so a module that moved into
// engine/ stays in the list under its new path and the check below never runs on an empty list.
const STABLE_IDENTITY_AT_FOLD = ['creates-capabilities.js', 'creates-catalog.js', 'creates-identity.js', 'creates-local.js', 'creates-port.js', 'creates-port-rules.js', 'creates-stable-build.js', 'creates-stable-build-rules.js'].map((n) => `scripts/lib/${n}`);
// A moved module whose library path stays as a binding (it re-exports the engine module) is listed under both paths: loading
// either loads the stable-identity module. creates-port.js and creates-stable-build.js were each cut into their rules (-rules.js,
// then engine/managed/) and the binding that makes them over the Node host: both are stable-identity modules.
const stableIdentity = (moves = readMoves()) => STABLE_IDENTITY_AT_FOLD.flatMap((f) => (moves.has(f) && fs.existsSync(path.join(PLUGIN, f)) ? [moves.get(f), f] : [moves.get(f) || f]));
// A creates module added since the list was recorded - to the library or to the engine - joins the list by hand:
// this fails until it does. Every creates-*.js but the plain pass-through (its engine half and its Node binding) is a stable-identity one.
const createsModulesIn = (dir) => fs.readdirSync(path.join(PLUGIN, dir), { recursive: true }).map((n) => String(n).split(path.sep).join('/'))
  .filter((n) => /(^|\/)creates-[^/]*\.js$/.test(n) && !/(^|\/)tests\//.test(n) && path.posix.basename(n) !== 'creates-passthrough.js').map((n) => `${dir}/${n}`);
assert.deepEqual([...createsModulesIn('scripts/lib'), ...createsModulesIn('engine')].filter((f) => !stableIdentity().includes(f)), []);
// 531 modules before the writer's library modules moved into engine/; each module cut into its engine rules and a host binding
// is two files of the walk since. 737 with engine/managed/later-pages.js, the pager the app's role read now follows a continuation
// link with - no stable-identity module. 739 with engine/operations/dataverse-read.js, the read-only Web API request the operation
// catalogue now lists, and engine/transport/web-api-request.js, the request rules it shares with dataverse.request (this static walk
// reaches it through the request operations' on-demand require, which only a request runs) - no stable-identity module. 741 with
// engine/contract/token-shapes.js, the rule output-redaction.js reads a token by its shape and a URL's query string in error text with,
// and engine/support/url-query.js (a URL's query, which error text quotes a URL without) - no stable-identity module. 742 with
// engine/support/shown-text.js, the bounded, control-escaped rendering a lookup's refusal quotes a name with - no stable-identity module.
// 744 with engine/contract/sample-row-key.js, the one rule that says which column a table's sample rows are found by (validation and
// the writer both ask it), and engine/features/tables/sample-key-answers.js, which reads the rows' lookup answers under that key's fold -
// no stable-identity module. 745 with scripts/host/lease-claims.js, the claim a writer makes before it takes a stale lock over and the line of
// claims past a dead writer's (apply-snapshot-store.js loads it when a stale lock is taken over, which this static walk reaches) - no
// stable-identity module. 746 with engine/transport/dataverse-shim.js, the SDK session's raw `dataverse` client and worded transport, cut
// out of engine/transport/sdk-session.js when the session took the facade's behaviours - no stable-identity module.
// no stable-identity module.
// 745 with scripts/host/command-line-redaction.js, the command line's own reading of what a run hands back, and
// engine/capability-object.js, through which the command line's host hands its capability object to the engine's internal factory -
// in place of the public entry, engine/index.js, which the route no longer loads - no stable-identity module.
// The combined route keeps both sets of changes.
// 750 with the three files of engine/operations/shared/ (plan-options.js, web-api-answer.js, doc-view.js): what two operations
// share, moved out of the operations' own files so that no operation's file requires another's - no stable-identity module.
// engine/transport/sdk-host.js, the SDK's host functions made from engine ports, and engine/support/url-parse.js, the engine's own
// URL parser, are NOT on it: only the public entry (engine/index.js, which this route does not load) names them, so the command line
// can neither load them nor hand the SDK its four host functions (cli-sdk-defaults.test.js) - the route is the 750 modules it was before
// either module existed.
// 751 with engine/support/sdk-families.js, through which the route's reads reach each SDK member in the family the SDK places it in
// rather than by name on the facade - no stable-identity module.
// 752 with scripts/host/command-line-build.js, the private token for a command-line apply that releases page sources as soon as it
// can rule out a parser check.
// An apply that grants reaches admission, changed-only classification, the grant boundary and request shapes, and the table identity
// it confirmed. A dry run that grants reaches the approval key and the live labels. All seven files are in the static route.
// 760 with engine/transport/hosted-response-metadata.js, what a hosted Web API answer says of its response headers: the general
// request module names it (it loads it only for a hosted answer, so the command line never does) - no stable-identity module.
// 761 with scripts/host/raw-post-send.js, a raw POST's own send loop. This static walk counts every literal require, lazy ones too,
// and reaches it by one lazy edge: host/dataverse-auth.js dataverseRequest requires it on demand, only when it sends a POST the raw
// request's send rule governs, so the walk counting it does not mean a build loads it (the raw request command's runtime load counts
// are held separately, in command-module-count.test.js). Every module it requires was already on the route - no stable-identity module.
// 762 with engine/build/privilege-map.js, the documented all-tables read of which tables each privilege applies to, which admission and
// the grant boundary both require - no stable-identity module.
// 764 with engine/ports/http-signed.js and engine/transport/host-signed-run.js, a host-signed read's bound-read and outcome rules and
// its run's signing judge. Each is reached only by a lazy edge taken for a port whose HOST signs (ports/http.js, legacy-request.js,
// run-transport.js), so no command-line run loads either (its runtime counts, command-module-count.test.js and the plain download's,
// are unchanged) - no stable-identity module.
// 765 with engine/transport/sdk-host-digest.js, the one maker of the SDK host's digest, which an apply's build bases and page backend opt in to over the
// Node hash port (host/build-root-bases.js makeApplyBases; host/node/ports/hash.js, already on the route) - no stable-identity module. engine/transport/sdk-host.js is still not on it.
// 770 with engine/data/fix-batch-log.js, fix-batch-reader.js and fix-batch-settle.js for recording and settling a batch;
// fix-revert-state.js for the revert state keyed by the submitted plan; and fix-result-lines.js for reading a complete result
// one line at a time. This walk follows the data.fix operation's lazy requires too; none is a stable-identity module.
// 771 with engine/transport/change-set-answer.js, the change-set response reader moved out of engine/transport/dataverse-requests.js
// (already on the route, which requires it); it requires nothing itself - no stable-identity module.
// 772 with engine/transport/governed-answer.js, the one reading of an unsuccessful answer to a publish the build governs. Reached by one
// lazy edge: the SDK session's callback (transport/sdk-session.js `governAnswer`) requires it only once such a publish has an unsuccessful
// answer, so a build whose publishes succeed does not load it (publish-route-trace.test.js) - no stable-identity module.
// 773 with scripts/host/drain-writes.js, the wait for printed lines a pipe has not taken yet, which the command makes before its result and exit. A
// lazy edge: it is loaded only when stderr holds such lines, so the runtime counts are unchanged - no stable-identity module.
// 775 with engine/build/grant-standing.js, which reads what access a role holds before a grant asks for approval; and engine/features/tables/unkeyed-sample-rows.js,
// which adds sample rows without a key only to an empty table - no stable-identity module.
// 776 with engine/build/writer/grant-flows.js, which reads what access a process flow gives, moved out of writer/grant-boundary.js
// (already on the route) - no stable-identity module.
// The combined closure also includes the plan/apply split, early sign-in, grouped answers and shared grant reads.
// `unpublished-views.js` is a lazy edge for `add-to-app --views-only`; an ordinary build does not load it.
// The unfinished-app check adds two lazy candidates: unfinished-app.js and its navigation comparison, create-canonical.js.
// The primary name length retry and workspace receipt add two lazy edges for explicit lengths, unrelated to stable identity.
// The grant boundary adds grant-recreated.js, loaded only when the build checks role access.
// Page recovery adds finishing-page.js, page-content-marks.js and the upload advice in page-upload-ways.js.
// The new-metadata lag helper is reachable, but loads only after a matching refusal.
// A first build in several runs adds grant-first-build.js and its record of tables in engine/state/first-build-tables.js, for a spec that grants;
// and this user's own account of it, first-build-account.js, over the private records of create-intent-store.js (with private-folder.js, its
// parts and the system tools it asks, and config-root.js) - no stable-identity module.
// The ids sample rows without a key are sent with moved out of unkeyed-sample-rows.js (already on the route) into sample-row-ids.js - no stable-identity module.
// 810 with engine/contract/sample-row-values.js, the values a sample row's column cannot take: a lazy edge, taken only for a spec that has
// sample rows - no stable-identity module.
// 811 with engine/features/tables/keyed-sample-rows.js, the ids of sample rows with a key below rows without one: a lazy edge, taken only when such rows are
// added - no stable-identity module.
// 812 with engine/features/tables/sample-row-reads.js, the reads it shares with unkeyed-sample-rows.js (already on the route), moved out of that - no stable-identity module.
// 813 with engine/features/tables/inactive-sample-rows.js, the look for sample rows to add with an inactive status reason: a lazy edge, taken only for a spec
// that has a status reason of that state - no stable-identity module.
// 814 with engine/state/unavailable-rules.js, the record of business rules the environment cannot host: a lazy edge, taken by the business-rules phase -
// no stable-identity module.
// 816 with engine/contract/rule-settlement.js, which that record and verify take a rule's identity from (app-spec.js loads it already), and
// engine/teardown/rule-delete.js, the re-send of a rule's delete, beside the rest of the teardown - no stable-identity module.
// 819 with what verify says of the parts on a form: engine/verify/form-content-checks.js, engine/features/forms/form-parts.js (the parts and how they are read) and
// engine/features/forms/form-writes.js (what a build sent for its forms). Lazy edges: the last is taken only by a build that a verify follows - no stable-identity module.
// 820 with engine/features/tables/named-since.js, which keyed-sample-rows.js (already on the route) asks for rows added before they had a name - no stable-identity module.
// 825 with the saves that can meet a change made meanwhile: run-save-conflicts.js, which every build sets up; and by lazy edges, taken only when a folder of
// such saves is looked for or there, engine/features/app/save-conflict.js, save-conflict-facts.js, save-conflict-note.js and scripts/host/save-conflicts.js - no
// stable-identity module.
// 3 more with the solution's creation record: engine/build/writer/creation-record.js, its rules (engine/contract/creation-record.js) and the workspace's file for it
// (engine/state/creation-record-file.js), lazy edges taken only by a build that created something or whose workspace still owes the record - no stable-identity module.
// 1 more with engine/features/tables/marked-tables.js, which a build loads when a table the spec marks as existing is not found - no stable-identity module.
// 1 more with engine/features/tables/sample-rows-before-writing.js, the look for sample rows a build is certain to stop at: a lazy edge, taken only for rows with a status reason or a parent - no stable-identity module.
// 2 more with the verify command's wider reads and what it says of them: engine/verify/setting-reads.js and engine/verify/setting-checks.js, lazy edges of
// that command which a build never takes - no stable-identity module.
// 1 more with engine/contract/verify-counts.js, the totals the verify command and a build's own verify say - no stable-identity module.
// 4 more with engine/features/process-flows/rule-column-types.js, which reads the column types a business rule's values need and the spec does
// not say, engine/contract/rule-settlement.js, the pure contract that types those values, engine/build/writer/business-rule-values.js, which
// leaves out a rule whose values cannot be written right, and engine/features/process-flows/declared-rule-io.js, its read of one that is
// there - no stable-identity module.
// 1 of them is engine/build/writer/workflow-row-gone.js, which lets go of what the store holds of a rule or flow whose row is gone, moved out of run-artifacts.js:
// a lazy edge there - no stable-identity module.
// 837 with all of these together: 825, 3 for the creation record, 2 for the tables and rows looked at before the first write, 2 for the verify command's wider reads,
// 1 for the totals it says, and 4 for what a business rule's values may be.
const TODAYS_ROUTE = { modules: 837, sha256: '9831292634886290667c3bb78975664f3a2f6e974bce4ebea21d6495d9f717f7' };

test('today\'s route loads none of the stable-identity modules and still wires the plain pass-through', () => {
  assert.deepEqual(checkBuildRouteEdges().failures, [], 'the engine edge is the one selection site and the engine host\'s make');
  const graph = requireGraph(path.join(SCRIPTS, 'build-model-app.js'), { gated: true, cut: true });
  const reached = [...graph].map((f) => path.relative(PLUGIN, f).split(path.sep).join('/')).sort();
  // The rule the pin stands for, said on its own (no stable-identity module is reached), then the exact pin.
  const STABLE_IDENTITY = stableIdentity();
  assert.ok(STABLE_IDENTITY.length && STABLE_IDENTITY.every((f) => fs.existsSync(path.join(PLUGIN, f))), `every stable-identity module is where the list (and the fold's moves) say: ${STABLE_IDENTITY.join(', ')}`);
  assert.deepEqual(reached.filter((f) => STABLE_IDENTITY.includes(f)), [], 'today\'s route loads no stable-identity module');
  assert.deepEqual({ modules: reached.length, sha256: crypto.createHash('sha256').update(reached.join('\n')).digest('hex') }, TODAYS_ROUTE, 'today\'s route has exactly the expected dependency closure');
  assert.ok(graph.has(path.join(SCRIPTS, 'host', 'sdk-build.js')), 'the walk reaches the engine (control)');
  // ... and every part of it: a gated edge named for a part the walk never reads would hold nothing. A part moved into the engine leaves
  // its library path as a binding for the callers that still require it there; the command requires the engine's module, so the walk
  // reaches the part and not the binding (module-history.js readMoves names each moved path).
  const { writerFiles, writerSource } = require('../helpers/fresh-writer.js');
  const movedFrom = readMoves();
  // A binding a part's split left at scripts/lib/build-writer/ and a later move carried to scripts/host/build-writer/ is still a binding: its
  // library path's record names the engine part, not it.
  const movedBinding = (rel) => rel.startsWith('scripts/host/build-writer/') && (movedFrom.get(`scripts/lib/${rel.slice('scripts/host/'.length)}`) || rel) !== rel;
  const bindingOnly = (f) => { const rel = path.relative(PLUGIN, f).split(path.sep).join('/'); return movedFrom.has(rel) || movedBinding(rel); };
  assert.deepEqual(writerFiles().filter((f) => !graph.has(f) && !bindingOnly(f)).map((f) => path.basename(f)), [], 'the walk reaches every part of the build writer (control)');
  assert.ok(requireGraph(path.join(SCRIPTS, 'build-model-app.js')).has(libOrHost('creates-port', SCRIPTS)), 'the gated edge is the wiring (control)');
  // The engine is the whole build writer (the facade and every part, LF): a count over it is a count over the engine as it was over the
  // one file. A gated require is matched in the part that holds it, one folder below lib/, so it names its module with '../'.
  const engine = writerSource().text;
  // A part is read where it is: engine/build/writer/ (lib/build-writer/ before the writer moved).
  // The engine's part first: a library path left behind by a move is that part's binding.
  const part = (name) => fs.readFileSync([path.join(PLUGIN, 'engine', 'build', 'writer', name), path.join(SCRIPTS, 'lib', 'build-writer', name)].find((f) => fs.existsSync(f)), 'utf8').replace(/\r\n/g, '\n');
  assert.match(part('run-form-retirement.js'), /if \(spec\.createIdentity !== undefined\) \{\n {4}const \{ createStableCreates \} = stableCreates;/);
  const facade = fs.readFileSync(path.join(SCRIPTS, 'host', 'sdk-build.js'), 'utf8');
  // The part destructured it inside its branch, so the forwarder looks it up there (marking a failure to load it, which the part passes on)
  // and calls it bare (`this` undefined), as the part did.
  const forwarder = (group, method, file) => new RegExp(String.raw`${group}: Object\.freeze\(\{[^]*?${method}: \(\.\.\.args\) => \{\s*let ${method};\s*try \{ ${method} = require\('(?:\.\.\/lib\/|\.\/)${file}'\)\.${method}; \} catch \(err\) \{ throw loadFailure\(err\); \}\s*return ${method}\(\.\.\.args\);`);
  assert.match(facade, forwarder('stableCreates', 'createStableCreates', 'creates-stable-build\.js'));
  assert.equal(engine.match(/require\('\.\.?\/(?:lib\/)?creates-stable-build\.js'\)/g).length, 1, 'the only edge into the stable modules is the gated one: the forwarder the part calls from its branch');
  // The catalog lives in the engine's contract tier (its library path stays as a binding), so a part names it by a relative path
  // that depends on where the part itself lives: '../../../engine/contract/' from lib/build-writer/, '../../contract/' from the engine.
  const CATALOG_REQUIRE = String.raw`require\('(?:\.\.?\/)+(?:(?:engine\/)?contract\/)?creates-catalog\.js'\)`;
  const lazyCatalog = (flag) => new RegExp(String.raw`if \(!${flag}\) \{\n {10}const \{ createIntentCatalog \} = ${CATALOG_REQUIRE};`);
  assert.match(part('forms.js'), lazyCatalog('formCatalog'));
  assert.match(part('dashboards.js'), lazyCatalog('dashboardCatalog'));
  assert.match(part('business-rules.js'), lazyCatalog('ruleCatalog'));
  assert.match(part('business-process-flows.js'), lazyCatalog('bpfCatalog'));
  assert.equal(engine.match(new RegExp(CATALOG_REQUIRE, 'g')).length, 4, 'the catalog is required only where a declared form, dashboard, business rule or process flow settles');
  // The business-rule helper is required only by the facade's forwarder (sdk-build.js nodeWriterDefaults workflowSettlement), which the
  // rules phase calls only in its declared branch (its key, there and in the sweep of a stored attempt whose declaration was removed, is
  // the pure contract half's), and by the spec gate for a declared rule.
  assert.equal(engine.match(/require\('\.\.?\/(?:lib\/)?rule-settlement\.js'\)/g).length, 1);
  // The spec gate's rule validation is the pure contract half (engine/contract/rule-settlement.js), which loads no runtime module.
  assert.equal(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'contract', 'app-spec.js'), 'utf8').match(/require\('\.\/rule-settlement\.js'\)/g).length, 1);
  // The process-flow helper likewise: the facade's forwarder, which the flows phase calls only in its declared branch, and the spec gate.
  assert.equal(engine.match(/require\('\.\.?\/(?:lib\/)?bpf-settlement\.js'\)/g).length, 1);
  assert.equal(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'contract', 'app-spec.js'), 'utf8').match(/require\('\.\/bpf-settlement\.js'\)/g).length, 1);
  // The rule reader (its engine half; host/declared-rule-io.js binds it) loads it only through one lazy accessor, which verify and the download call only for a committed rule group.
  assert.match(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'process-flows', 'declared-rule-io.js'), 'utf8'), /^const settlement = \(\) => require\('\.\/rule-settlement\.js'\);$/m);
  assert.equal(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'process-flows', 'declared-rule-io.js'), 'utf8').match(/require\('\.\/rule-settlement\.js'\)/g).length, 1);
  // The flow reader likewise, through one lazy accessor called only for a committed flow group.
  assert.match(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'process-flows', 'declared-bpf-io.js'), 'utf8'), /^const settlement = \(\) => require\('\.\/bpf-settlement\.js'\);$/m);
  assert.equal(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'process-flows', 'declared-bpf-io.js'), 'utf8').match(/require\('\.\/bpf-settlement\.js'\)/g).length, 1);
  // Their library paths are bindings over those readers: neither loads a settlement helper itself, so the only loads are the lazy ones above.
  for (const name of ['declared-rule-io.js', 'declared-bpf-io.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(SCRIPTS, 'host', name), 'utf8'), /(?:rule|bpf)-settlement\.js/, name);
  }
  // The dashboard helper likewise, through one lazy accessor that only a declared dashboard's create calls. Its rules are the
  // engine's dashboard modules (engine/features/dashboards; the library paths are bindings over them), so each names the stable
  // module by a path relative to where it lives.
  const DASHBOARDS = path.join(SCRIPTS, '..', 'engine', 'features', 'dashboards');
  const IDENTITY = String.raw`require\('(?:\.\.\/)+(?:engine\/)?contract\/creates-identity\.js'\)`;
  const LOCAL = String.raw`require\('(?:\.\.\/)+(?:engine\/)?managed\/creates-local\.js'\)`;
  const dashboardHelper = fs.readFileSync(path.join(DASHBOARDS, 'dashboard-reconcile.js'), 'utf8');
  assert.match(dashboardHelper, new RegExp(String.raw`^const identity = \(\) => ${IDENTITY};$`, 'm'));
  assert.equal(dashboardHelper.match(new RegExp(IDENTITY, 'g')).length, 1);
  const dashboardScope = fs.readFileSync(path.join(DASHBOARDS, 'dashboard-recovery-workspace.js'), 'utf8');
  assert.match(dashboardScope, new RegExp(String.raw`^const createsLocal = \(\) => ${LOCAL};$`, 'm'));
  assert.equal(dashboardScope.match(new RegExp(LOCAL, 'g')).length, 1);
  // A refused create's continuation reads the copy the same way, only inside the decision that reopens it.
  const reopen = fs.readFileSync(path.join(DASHBOARDS, 'dashboard-create-reopen.js'), 'utf8');
  assert.match(reopen, new RegExp(String.raw`^ {4}local = await ${LOCAL}\.readLocalCreateState\(`, 'm'));
  assert.equal(reopen.match(new RegExp(LOCAL, 'g')).length, 1);
  // The library paths are bindings: none of them reaches a stable-identity module itself.
  for (const name of ['dashboard-reconcile.js', 'dashboard-recovery-workspace.js']) {
    assert.doesNotMatch(fs.readFileSync(libOrHost(name, SCRIPTS), 'utf8'), /creates-(?:identity|local)\.js/, name);
  }
  // Verify loads the protected configuration only behind the opt-in: the Node verify environment the command hands its reads to calls the
  // command's own loader there, and that loader is the command's one require of the module.
  const verifier = fs.readFileSync(path.join(SCRIPTS, 'host', 'verify-node.js'), 'utf8');
  assert.match(verifier, /spec\.configurationIdentity === 'stable-v1'\r?\n\s*\? loadConfigurationProtected\(\)\.protectedVerifyPort\(/);
  assert.equal(verifier.match(/loadConfigurationProtected\(\)/g).length, 1);
  assert.doesNotMatch(verifier, /require\('[^']*configuration-protected\.js'\)/);
  const verifyCommand = fs.readFileSync(path.join(SCRIPTS, 'verify-model-app.js'), 'utf8');
  assert.match(verifyCommand, /^ {2}loadConfigurationProtected: \(\) => require\('\.\/(?:lib|host)\/configuration-protected\.js'\),/m);
  assert.equal(verifyCommand.match(/require\('[^']*configuration-protected\.js'\)/g).length, 1);
  // The build command makes the managed create gate only for an apply with protected configuration in play, and makeSdk composes it
  // only when it was given one; the engine loads the managed create context and the configuration driver only to ask the context's
  // hookup factory for the hookup, behind that gate.
  // The command's rule states the predicate (engine/build/apply-rules.js gatePredicates), over the command's own opener ports; the
  // engine host takes it in its input (EngineInput `managed`).
  const command = fs.readFileSync(path.join(SCRIPTS, 'build-model-app.js'), 'utf8');
  const commandRules = fs.readFileSync(path.join(PLUGIN, 'engine', 'build', 'apply-rules.js'), 'utf8');
  assert.match(commandRules, /managed: \(\) => opts\.apply && protectedConfigurationInPlay\(spec, \{ apply: true, env, workspaceDir, appDir: opts\.appDir, ports: openerPorts \}\),/);
  assert.match(command, /createApplyRules\(\{\s*protectedConfigurationInPlay: bare\(protectedConfigurationInPlay\), openerPorts: OPENER_PORTS,/);
  assert.equal(command.match(/managed-create-transport\.js/g), null, 'the command no longer requires it itself');
  const featureState = part('run-feature-state.js');
  // The guard is the one the writer's entry asks too (engine/build/writer/when-used.js), so the entry requires the hookup factory only where this calls it.
  assert.match(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'build', 'writer', 'when-used.js'), 'utf8'), /^const callsProtectedHookup = \(opts, store\) => Boolean\(opts\.managedCreateGate && store && !opts\.protectedConfiguration\);$/m);
  assert.match(featureState, /if \(callsProtectedHookup\(opts, workflowStore\)\) \{\n {4}opts\.managedCreateGate\.bind\(workflowStore\);\n {4}const \{ \.\.\.given \} = opts;\n {4}const hookupArgs = \[opts\.managedCreateGate, workflowStore, [^\n]*\];\n {4}const made = run\.invocation\.protectedHookups\.get\(opts\.managedCreateGate\);\n {4}const hookup = made && made\.store === workflowStore \? made : run\.defaults\.configuration\.protectedConfigurationFor\(\.\.\.hookupArgs\);\n/);
  // The hookup factory is the host's (engine/ports/writer.js WRITER_DEFAULTS configuration): on Node the facade's forwarder looks the
  // context up and, inside the factory, the not-found code and the protected maker.
  const facadeText = fs.readFileSync(path.join(SCRIPTS, 'host', 'sdk-build.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(facadeText, /\n {4}protectedConfigurationFor: \(\.\.\.args\) => require\('(?:\.\.\/lib\/|\.\/)managed-create-context\.js'\)\.protectedConfigurationFor\(\.\.\.args, \(\) => \{ const notFoundCode = require\('(?:\.\.\/lib\/|\.\/)configuration-create-bindings\.js'\)\.NOT_FOUND_CODE; const \{ createProtectedConfiguration \} = require\('(?:\.\.\/lib\/|\.\/)configuration-protected\.js'\); return /);
  // The latch lives as long as the invocation: the entry makes it once per engine pair (and once for the ambient entry), and no part keeps one.
  assert.match(fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'build', 'entry-pair.js'), 'utf8'), /^const createInvocation = \(\) => Object\.freeze\(\{ protectedHookups: new WeakMap\(\), spentAcks: new WeakSet\(\), admitted: new WeakSet\(\) \}\);/m);
  assert.equal(engine.match(/^const \w+ = new Weak(?:Map|Set)\(/gm), null, 'no writer module keeps a latch of its own (the hookups, the spent acknowledgments, the settled ledgers)');
  assert.equal(engine.match(/protectedHookups\.(get|set)\(/g).length, 2, 'the hookups are kept by their gate only where the engine asks for one');
  for (const m of ['managed-create-context', 'configuration-create-bindings', 'configuration-protected']) {
    assert.equal(engine.match(new RegExp(`require\\('\\.\\.?/(?:lib/)?${m}\\.js'\\)`, 'g')).length, 1, `${m}.js is required only where the engine asks for the hookup`);
  }
  assert.equal(featureState.match(/protectedConfigurationFor\(/g).length, 1, 'the writer asks for the hookup once, behind the gate, and defines none');
  assert.equal(engine.match(/protectedConfigurationFor\(/g).length, 2, 'beside that ask, only the facade\'s forwarder to the context\'s factory');
  const context = fs.readFileSync(libOrHost('managed-create-context', SCRIPTS), 'utf8');
  assert.equal(context.match(/function protectedConfigurationFor\(/g).length, 1, 'the hookup factory is the context\'s own');
  assert.equal(context.match(/require\('\.\/configuration-[a-z-]+\.js'\)/g), null, 'the generic context requires no configuration driver');
  // The default create writer (#807): the build attaches its bridge through a module that requires nothing, the configuration runtime
  // requires the writer, plan and receipt modules only inside createUnitsFor, and configuration-artifacts.js requires the plan and the
  // receipt modules only inside the create-unit helpers.
  assert.equal(command.match(/require\('\.\.?\/lib\/configuration-create-(writer|plan|state|bindings)\.js'\)/g), null, 'the build command requires none of the create modules');
  // The bridge is a library binding that holds one table and requires only the bridge's own logic, which requires nothing.
  const bridgeFile = libOrHost('configuration-create-bridge', SCRIPTS);
  const bridgeBinding = fs.readFileSync(bridgeFile, 'utf8');
  // Every `require(` is counted, whatever its quoting or argument, so a second require written another way is caught too.
  assert.equal((bridgeBinding.match(/require\(/g) || []).length, 1, 'the bridge binding has one require');
  const bridgeRequires = [...bridgeBinding.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
  assert.equal(bridgeRequires.length, 1, 'the bridge binding requires only the bridge\'s own logic');
  assert.match(bridgeRequires[0], /\/configuration-create-bridge\.js$/, 'the bridge binding requires only the bridge\'s own logic');
  assert.equal(fs.readFileSync(path.resolve(path.dirname(bridgeFile), bridgeRequires[0]), 'utf8').match(/require\(/g), null, 'the bridge requires nothing');
  // The runtime's Node binding hands each create module as a supplier (required when called, once each); its rules call the writer,
  // state and plan suppliers only in createUnitsFor, and the recovery supplier only behind the create capability.
  const runtime = fs.readFileSync(path.join(SCRIPTS, 'host', 'configuration-build.js'), 'utf8');
  const runtimeRules = fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'configuration', 'configuration-build.js'), 'utf8');
  const unitsFactory = runtimeRules.slice(runtimeRules.indexOf('function createUnitsFor('), runtimeRules.indexOf('function createDeclarationsOf('));
  for (const [m, port] of [['configuration-create-writer', 'createWriter'], ['configuration-create-state', 'createState'], ['configuration-create-plan', 'createPlan']]) {
    assert.match(runtime, new RegExp(`^ {2}${port}: \\(\\) => require\\('(?:\\./|\\.\\./lib/)${m}\\.js'\\),$`, 'm'), `${m}.js is handed as a supplier`);
    assert.equal(runtime.match(new RegExp(`require\\('(?:\\./|\\.\\./lib/)${m}\\.js'\\)`, 'g')).length, 1, `${m}.js is required nowhere else in the runtime`);
    assert.equal(unitsFactory.match(new RegExp(`take\\('${port}'\\)\\.${port}\\(\\)`, 'g')).length, 1, `${m}.js is reached in createUnitsFor`);
    assert.equal(runtimeRules.match(new RegExp(`take\\('${port}'\\)\\.${port}\\(\\)`, 'g')).length, 1, `${m}.js is reached nowhere else in the runtime`);
  }
  assert.match(runtimeRules, /if \(ctx\.createUnits && ctx\.createUnits\.available\) \{\r?\n\s+const units = ctx\.createUnits;\r?\n\s+try \{\r?\n\s+take\('createRecovery'\)\.createRecovery\(\)\.preflightConfigurationCreates\(\{/);
  assert.equal(runtime.match(/require\('(?:\.\/|\.\.\/lib\/)configuration-create-recovery\.js'\)/g).length, 1, 'the receipt guard is handed once');
  assert.equal(runtimeRules.match(/take\('createRecovery'\)\.createRecovery\(\)/g).length, 1, 'the receipt guard is reached only behind the create capability');
  const artifacts = fs.readFileSync(libOrHost('configuration-artifacts', SCRIPTS), 'utf8');
  for (const m of ['configuration-create-plan', 'configuration-create-state']) {
    for (const line of artifacts.split('\n').filter((l) => l.includes(`require('./${m}.js')`))) assert.match(line, /^ {2,}/, `${m}.js is required only inside a function`);
  }
  // The receipt guard: one lazy supplier per receipt module in its Node binding, and one accessor per supplier in its rules, reached
  // only past the no-evidence fast path of each guard (the ports an entry takes first are only checked, never called).
  const guard = fs.readFileSync(path.join(SCRIPTS, 'host', 'configuration-create-guard.js'), 'utf8');
  const guardRules = fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'features', 'configuration', 'configuration-create-guard.js'), 'utf8');
  assert.match(guard, /^ {2}createRecovery: \(\) => require\('(?:\.\/|\.\.\/lib\/)configuration-create-recovery\.js'\),$/m);
  assert.match(guard, /^ {2}createState: \(\) => require\('(?:\.\/|\.\.\/lib\/)configuration-create-state\.js'\),$/m);
  assert.match(guard, /^ {2}createPlan: \(\) => require\('(?:\.\/|\.\.\/lib\/)configuration-create-plan\.js'\),$/m);
  for (const m of ['configuration-create-recovery', 'configuration-create-state', 'configuration-create-plan']) {
    assert.equal(guard.match(new RegExp(`require\\('(?:\\./|\\.\\./lib/)${m}\\.js'\\)`, 'g')).length, 1, `${m}.js is required only in its supplier`);
  }
  assert.match(guardRules, /^const recovery = \(\) => take\('createRecovery'\)\.createRecovery\(\);$/m);
  assert.match(guardRules, /^const createState = \(\) => take\('createState'\)\.createState\(\);$/m);
  assert.match(guardRules, /^const kindTable = \(\) => take\('createPlan'\)\.createPlan\(\)\.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE;$/m);
  assert.match(guardRules, /function assertConfigurationCreatesClear\([^\r\n]*\r?\n {2}take\([^\r\n]*\);\r?\n {2}const \{[^\r\n]*\} = options;\r?\n {2}const ws = files\(\)\.resolve\(workspaceDir\);\r?\n {2}if \(holdsNoEvidence\(ws\)\) return CLEAR;/);
  assert.match(guardRules, /function assertTeardownClear\(dir\) \{\r?\n {2}take\([^\r\n]*\);\r?\n {2}if \(holdsNoEvidence\(files\(\)\.resolve\(dir\)\)\) return;/);
  assert.ok(graph.has(libOrHost('creates-passthrough', SCRIPTS)));
  // Every stable-identity module, where the recorded moves put it (STABLE_IDENTITY_AT_FOLD): a listed path that names no file fails here.
  for (const m of stableIdentity().map((f) => path.join(PLUGIN, f))) {
    assert.ok(fs.existsSync(m), `${m} is a stable-identity module but is not a file: follow its move`);
    assert.ok(!graph.has(m), `${path.basename(m)} is not reachable from a default build`);
  }
  const build = fs.readFileSync(path.join(PLUGIN, 'engine', 'build', 'apply-body.js'), 'utf8');
  assert.match(build, /const creates = deps\.creates \|\| createPassthroughCreates\(\);/);
  // Control: the walk would see a new module if something required it.
  const home = (name) => path.join(PLUGIN, stableIdentity().find((f) => path.posix.basename(f) === name));
  assert.ok(requireGraph(home('creates-port.js')).has(home('creates-identity.js')));
});

// The refused create's continuation edges above, run: a declared dashboard's build that meets no refusal, on either route, each an
// OS process of its own (helpers/dashboard-lost-create.js), loads the dashboard helper that would require the continuation, and
// never the continuation itself. A walk of the source cannot see this: it reaches the module through those lazy edges either way.
test('a declared dashboard build that meets no refusal never loads the refused create\'s continuation, on either route', async () => {
  const L = require('../helpers/dashboard-lost-create.js');
  const { appFolder } = require('../helpers/build-command-harness.js');
  const { makeOrg } = require('../helpers/route-oracle-org.js');
  const was = { options: process.env.NODE_OPTIONS, file: process.env.LOADED_MODULES_FILE };
  try {
    for (const route of L.ROUTES) {
      const app = L.spec();
      const folder = appFolder(app);
      const list = path.join(path.dirname(folder.appDir), 'loaded.jsonl');
      // The forked build inherits this environment (helpers/ordinary-view-processes.js copies it when it forks). NODE_OPTIONS reads
      // a backslash as an escape, so the preload's path is given with forward slashes, which Node accepts on Windows too.
      const preload = path.join(SORTED_TESTS_DIR, 'helpers', 'loaded-modules-preload.js').split(path.sep).join('/');
      process.env.NODE_OPTIONS = `${was.options || ''} --require "${preload}"`.trim();
      process.env.LOADED_MODULES_FILE = list;
      const run = await L.build(route, { app, folder, orgOf: makeOrg() });
      assert.strictEqual(run.exit, 0, `${route}: ${run.stderr.slice(-1500)}`);
      const loaded = new Set(fs.readFileSync(list, 'utf8').split('\n').filter(Boolean).flatMap((line) => JSON.parse(line)));
      assert.ok(loaded.has(libOrHost('dashboard-reconcile', SCRIPTS)), `${route}: the dashboard helper was loaded (control)`);
      assert.ok(!loaded.has(path.join(SCRIPTS, '..', 'engine', 'features', 'dashboards', 'dashboard-create-reopen.js')), `${route}: the continuation was not loaded`);
    }
  } finally {
    for (const [name, value] of [['NODE_OPTIONS', was.options], ['LOADED_MODULES_FILE', was.file]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

// The engine's guarded hookup block, run as written over a traced `require`: binding the gate, copying the caller's options (their
// getters run), then the three module lookups and the hookup's construction, in that order; a retry over the same gate and store
// looks up nothing and reads nothing. The order decides which failure a caller sees when an option getter and a module lookup would both
// throw. `ctl` is read at each call: `failLookup` names a module whose lookup throws, `factoryThrows` makes reading the context's hookup
// factory throw. Reads of the context's exports are traced too (`read <export>`).
function hookupBlockRunner(t, events, ctl = {}) {
  // The block is the run's feature state's (engine/build/writer/run-feature-state.js); it asks the handed configuration default, whose
  // forwarder (host/sdk-build.js) looks the modules up.
  const engine = fs.readFileSync(path.join(SCRIPTS, '..', 'engine', 'build', 'writer', 'run-feature-state.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = engine.indexOf('  if (callsProtectedHookup(opts, workflowStore)) {');
  const block = engine.slice(start, engine.indexOf('\n  }\n', start) + 4);
  assert.ok(start > 0 && block.includes('protectedConfigurationFor('), 'the guarded block is found (control)');
  // The hookup factory the block asks for is the host's: on Node the facade's forwarder (host/sdk-build.js nodeWriterDefaults
  // configuration), run as written over the same traced `require`, so the block and the forwarder together do what the block did alone.
  const facade = fs.readFileSync(path.join(SCRIPTS, 'host', 'sdk-build.js'), 'utf8').replace(/\r\n/g, '\n');
  const supplier = /\n {4}protectedConfigurationFor: (\(\.\.\.args\) => [^\n]*),\n/.exec(facade);
  assert.ok(supplier, 'the facade\'s hookup forwarder is found (control)');
  const context = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
  const own = Object.getOwnPropertyDescriptor(context, 'createManagedCreateContext');
  t.after(() => Object.defineProperty(context, 'createManagedCreateContext', own));
  const makeContext = () => { events.push('context'); return {}; };
  Object.defineProperty(context, 'createManagedCreateContext', { configurable: true, enumerable: true, get: () => { events.push('read createManagedCreateContext'); return makeContext; } });
  const traced = new Proxy(context, { get: (target, key) => {
    if (key === 'protectedConfigurationFor') {
      events.push('read protectedConfigurationFor');
      if (ctl.factoryThrows) throw new Error('reading the hookup factory failed');
    }
    return Reflect.get(target, key);
  } });
  const tracedRequire = (id) => {
    events.push(`lookup ${path.basename(id)}`);
    if (ctl.failLookup && id.endsWith(ctl.failLookup)) throw new Error('the lookup failed');
    // The forwarder names a module still in scripts/lib/ from scripts/host/ ('../lib/x.js') and one moved beside it as './x.js'.
    const is = (file) => id === `../lib/${file}` || id === `./${file}`;
    if (is('managed-create-context.js')) return traced;
    if (is('configuration-create-bindings.js')) return { NOT_FOUND_CODE: 'not-found' };
    if (is('configuration-protected.js')) return { createProtectedConfiguration: ({ store }) => { events.push('construct'); return { store }; } };
    throw new Error(`unexpected lookup ${id}`);
  };
  // What the engine module keeps at module level for this block is declared once per runner, as the engine module declares it: a lazily
  // kept module (`kept || (kept = require(...))`). The hookups kept by their gate are the invocation's (`run.invocation.protectedHookups`,
  // made once per invocation by the entry: engine/build/entry-pair.js), so one runner is one invocation and carries one such latch.
  const memo = [...new Set([...block.matchAll(/(\w+) \|\| \(\1 = require\(/g)].map((m) => m[1]))].map((n) => `let ${n} = null;`);
  // eslint-disable-next-line no-new-func
  // The split moved the build function's `configurationOpts` onto its one `run` object, which the block assigns through.
  // eslint-disable-next-line no-new-func
  const protectedConfigurationFor = new Function('require', `return ${supplier[1]};`)(tracedRequire);
  const defaults = Object.freeze({ configuration: Object.freeze({ protectedConfigurationFor }) });
  const { callsProtectedHookup } = require('../../../../../../plugins/model-apps/engine/build/writer/when-used.js');
  return new Function('require', 'defaults', 'callsProtectedHookup', `${memo.join('\n')}\nconst invocation = Object.freeze({ protectedHookups: new WeakMap(), spentAcks: new WeakSet() });\nreturn (opts, workflowStore) => { const run = { configurationOpts: opts, invocation, defaults };\n${block}\nreturn run.configurationOpts; };`)(tracedRequire, defaults, callsProtectedHookup);
}

// Reading the hookup factory off the context module right after looking the module up is the one read a cold call adds to what the
// build did before the factory moved there: the factory lives in that module, so it cannot be read before the module is looked up.
const COLD_HOOKUP = ['lookup managed-create-context.js', 'read protectedConfigurationFor', 'read createManagedCreateContext',
  'lookup configuration-create-bindings.js', 'lookup configuration-protected.js', 'context', 'construct'];

test('the protected configuration hookup copies the options before it looks up any module, and a retry over the same gate looks up and reads none', (t) => {
  const events = [];
  const ctl = {};
  const run = hookupBlockRunner(t, events, ctl);
  const gate = { bind: () => events.push('bind') };
  const store = {};
  const opts = { managedCreateGate: gate, env: 'https://contoso.crm.dynamics.com', get probe() { events.push('option getter'); return 'p'; } };
  const first = run(opts, store);
  assert.deepEqual(events, ['bind', 'option getter', ...COLD_HOOKUP]);
  assert.equal(first.probe, 'p');
  events.length = 0;
  const again = run(opts, store);
  assert.deepEqual(events, ['bind', 'option getter'], 'a retry over the same gate and store reuses its hookup and looks up and reads no module');
  assert.equal(again.protectedConfiguration, first.protectedConfiguration);
  events.length = 0;
  ctl.factoryThrows = true;
  assert.equal(run(opts, store).protectedConfiguration, first.protectedConfiguration, 'a retry never reads the factory, so a factory that would throw is not reached');
  assert.deepEqual(events, ['bind', 'option getter']);
  ctl.factoryThrows = false;
  // Another gate (another invocation) looks the context module up again: no module is kept across gates, so a module swapped or
  // failing between them is seen.
  events.length = 0;
  const other = { managedCreateGate: { bind: () => events.push('bind') }, env: opts.env };
  Object.defineProperty(other, 'probe', Object.getOwnPropertyDescriptor(opts, 'probe'));
  const second = run(other, store);
  assert.deepEqual(events, ['bind', 'option getter', ...COLD_HOOKUP]);
  assert.notEqual(second.protectedConfiguration, first.protectedConfiguration);
  events.length = 0;
  ctl.failLookup = 'managed-create-context.js';
  const third = { managedCreateGate: { bind: () => events.push('bind') }, env: opts.env };
  Object.defineProperty(third, 'probe', Object.getOwnPropertyDescriptor(opts, 'probe'));
  assert.throws(() => run(third, store), /the lookup failed/);
  assert.deepEqual(events, ['bind', 'option getter', 'lookup managed-create-context.js'], 'on a new gate the context lookup comes first, and its failure wins');
});
test('a throwing option getter wins over a failing module lookup in the protected configuration hookup', (t) => {
  const events = [];
  const run = hookupBlockRunner(t, events, { failLookup: 'configuration-protected.js' });
  const opts = { managedCreateGate: { bind: () => events.push('bind') }, env: 'https://contoso.crm.dynamics.com', get probe() { throw new Error('the option getter threw'); } };
  assert.throws(() => run(opts, {}), /the option getter threw/);
  assert.deepEqual(events, ['bind']);
});

// --- the semantic theme setter: an answer is applied only when it says what happened ------------------------------------------------

test('the theme setter is a semantic U kind keyed by the app and its setting definition, allocating no id', () => {
  const d = capabilityFor('appTheme');
  assert.deepStrictEqual([d.class, d.semantic, d.key], ['U', true, 'app + setting definition']);
  assert.strictEqual(allocates('appTheme'), false);
  assert.strictEqual(stable().identityFor('appTheme', 'app'), null);
});

test('a theme answer that does not say what happened to the row is an unknown outcome, never applied', async () => {
  for (const answer of [{}, [], { outcome: 'unknown', published: false }, { outcome: 'applied' }, { outcome: 'CREATED' }, Object.create({ outcome: 'updated' })]) {
    let calls = 0;
    const error = await stable().run({ kind: 'appTheme', key: 'app' }, async () => { calls += 1; return answer; }).catch((e) => e);
    assert.strictEqual(error && error.code, 'create-outcome-unknown', JSON.stringify(answer));
    assert.strictEqual(error.transient, false);
    assert.strictEqual(calls, 1);
  }
  for (const outcome of ['created', 'updated', 'removed', 'unchanged']) {
    const out = await stable().run({ kind: 'appTheme', key: 'app' }, async () => ({ appId: '0f0f0f0f-1111-4222-8333-444444444444', outcome, published: false }));
    assert.deepStrictEqual([out.outcome, out.id, out.result.outcome], ['applied', null, outcome], outcome);
  }
});

test('a theme setter failure that may have been sent stops as an unknown outcome; a refusal is rethrown unchanged', async () => {
  const lost = Object.assign(new Error('write response lost'), { code: 'ECONNRESET', transient: true, method: 'POST' });
  const body = {};
  Object.defineProperty(body, Symbol.for('power-platform-skills.http-send-history'), { value: { sends: 2, earlierAmbiguous: true } });
  const marked = Object.assign(new Error('HTTP 400'), { statusCode: 400, body });
  const status = Object.assign(new Error('HTTP 504'), { code: 'CONNECTION_ERROR', statusCode: 504 });
  for (const failure of [lost, marked, status]) {
    let calls = 0;
    const error = await stable().run({ kind: 'appTheme', key: 'app' }, async () => { calls += 1; throw failure; }).catch((e) => e);
    assert.strictEqual(error.code, 'create-outcome-unknown', failure.message);
    assert.strictEqual(error.transient, false, 'a run again would send it again');
    assert.strictEqual(error.cause, failure);
    assert.strictEqual(calls, 1);
  }
  const refused = Object.assign(new Error('the theme is not valid'), { code: 'APP_THEME_INVALID' });
  const error = await stable().run({ kind: 'appTheme', key: 'app' }, async () => { throw refused; }).catch((e) => e);
  assert.strictEqual(error, refused);
  assert.strictEqual(error.createAttempt, undefined);
});

// --- a stable port refuses a kind it does not know --------------------------------------------------------------------------------

test('a stable port refuses an unknown kind before anything runs; known unprotected kinds and the consumers\u2019 own names pass through', async () => {
  let calls = 0;
  const exec = async ({ id }) => { calls += 1; return { id }; };
  for (const kind of ['chrat', 'Chart', 'savedquery', 'toString', '__proto__']) {
    assert.strictEqual(await codeOf(stable().run({ kind, key: 'contoso_order|by owner' }, exec)), 'create-identity-unsupported', kind);
  }
  assert.strictEqual(calls, 0);
  for (const kind of ['dashboard', 'form', 'table', 'webResource', 'membership', 'command', 'business-process-flow', 'business-process-flow-children',
    'business-rule', 'business-rule-node', 'web-resource', 'form-layout', 'form-layout-child', 'dashboard-tile', 'formPageEmbed', 'formCell', 'environmentVariableValue']) {
    const out = await stable().run({ kind, key: 'k' }, exec);
    assert.strictEqual(out.outcome, 'created', kind);
  }
  assert.deepStrictEqual(['command', 'business-process-flow', 'web-resource', 'dashboard-tile', 'formPageEmbed', 'chrat'].map(kindAliasOf), ['appaction', 'bpf', 'webResource', 'formCell', 'formCell', null]);
  // No alias stands for a kind that is sent with a stable identity: an alias can never route a protected create around its port.
  for (const [alias, target] of Object.entries(require('../../../../../../plugins/model-apps/engine/contract/creates-capabilities.js').KIND_ALIASES)) {
    const known = Object.prototype.hasOwnProperty.call(require('../../../../../../plugins/model-apps/engine/contract/creates-capabilities.js').NON_ROW_EXCEPTIONS, target) || !allocates(target);
    assert.ok(known, `${alias} \u2192 ${target}`);
  }
  // The pass-through port stays permissive: it never refuses a kind.
  assert.strictEqual((await createCreatesPort({ mode: 'passthrough' }).run({ kind: 'chrat', key: 'x' }, async ({ id }) => ({ id }))).outcome, 'created');
});
test('a create stop is a refusal only with the port\u2019s pre-send certificate: the same code from a step after the send is an unknown outcome', async () => {
  const { createThroughPort } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
  const { markPreSend } = require('../../../../../../plugins/model-apps/scripts/host/creates-port.js');
  const portThrowing = (err) => ({ creates: { run: async () => { throw err; } } });
  const request = { kind: 'view', key: 'contoso_order|active' };
  const execute = async () => { throw new Error('execute is not reached'); };
  // Codes a pre-send stop can carry. Each can also come from a step after the send (a receipt or record that could not be
  // written), so the code alone must never be read as "nothing was sent".
  for (const code of ['creation-record-unwritten', 'managed-binding-store-unwritable', 'managed-settlement-pending', 'create-completion-required', 'create-identity-conflict']) {
    const after = await createThroughPort(portThrowing(Object.assign(new Error('after the send'), { code })), request, execute);
    assert.equal(after.status, 'unknown', `${code} without the certificate is an unknown outcome`);
    const before = await createThroughPort(portThrowing(markPreSend(Object.assign(new Error('before the send'), { code }))), request, execute);
    assert.deepEqual(before, { status: 'refused', code }, `${code} with the certificate is a refusal`);
  }
});
test('a native match of a command bar is taken only at a name: a missing id is never read as the text "undefined" or "null"', async () => {
  const { createThroughPort } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
  const request = { kind: 'command', key: 'contoso_order|main' };
  const portAnswering = (out) => ({ creates: { run: async () => out } });
  const execute = async () => { throw new Error('execute is not reached'); };
  const matched = (id) => ({ outcome: 'matched', evidence: 'native-match', ...(id === 'absent' ? {} : { id }) });
  assert.equal((await createThroughPort(portAnswering(matched('contoso_order')), request, execute)).status, 'matched');
  for (const id of ['absent', undefined, null, 42]) {
    assert.equal((await createThroughPort(portAnswering(matched(id)), request, execute)).status, 'unknown', `id ${String(id)}`);
  }
});