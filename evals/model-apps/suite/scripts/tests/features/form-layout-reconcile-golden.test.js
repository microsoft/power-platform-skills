'use strict'; // @test area=features layer=recorded kind=golden
// The declared form layout settlement (form-layout-reconcile.js reconcileDeclaredForm and publishDeclaredFormTable) pinned as
// recorded from the code before it moved into the engine: for every build invocation of each scenario (helpers/form-layout-golden.js)
// the decision — create, update, unchanged, adopt, refuse or halt, with the refusal's own words — every request that reached the
// environment in order, the form XML bytes included, and what the binding store then holds. The scenarios cover a new form, an
// edit and its re-run, the adoption approval, a field placed twice, the required ports, a row of another type under the key, a lost
// answer and its recovery, an unproved write, the table's publish and its read-back, a publish whose answer was lost after it did
// or did not land, and what the settlement is handed (the key's incarnation token among it). A changed record can publish what was
// never proved or write a form twice, so it is never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('../fixtures/form-layout-reconcile-golden.json');
const { goldenAnswers } = require('../helpers/form-layout-golden.js');

test('a declared form creates, edits, adopts, refuses, halts, recovers and publishes exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await goldenAnswers(require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js'))));
  for (const [name, recorded] of Object.entries(GOLDEN)) assert.deepEqual(answers[name], recorded, name);
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
});

// The settlement is made from a managed feature contract the host hands in, and refuses to be made without one: the factory names
// the member it was not handed before anything can run.
test('the declared form settlement is made only from a handed-in contract that has both members', () => {
  const { createFormLayoutSettlement } = require('../../../../../../plugins/model-apps/engine/features/forms/form-layout-reconcile.js');
  const runManagedFeature = async () => ({});
  const publishManagedScope = async () => ({});
  for (const contract of [undefined, {}, { runManagedFeature }, { publishManagedScope }, { runManagedFeature, publishManagedScope: 'publish' }]) {
    assert.throws(() => createFormLayoutSettlement(contract), (e) => e.code === 'PORT_MISSING' && /createFormLayoutSettlement/.test(e.message));
  }
  const made = createFormLayoutSettlement({ runManagedFeature, publishManagedScope });
  assert.deepEqual(Object.keys(made).sort(), ['publishDeclaredFormTable', 'reconcileDeclaredForm']);
});

// What the factory reads it reads ONCE, when it is called: a null contract, a member whose getter throws or answers null is one
// typed PORT_MISSING naming that member, before the other member is ever called; and a contract whose getters answer once and then
// null settles and publishes exactly as a stable one, so nothing read later can split a form's write from its table's publish.
test('the declared form settlement reads its contract once: null, a throwing getter and a getter that answers once', async () => {
  const { createFormLayoutSettlement } = require('../../../../../../plugins/model-apps/engine/features/forms/form-layout-reconcile.js');
  const made = () => {
    const calls = [];
    const runManagedFeature = async (args, reclaim) => { calls.push(['runManagedFeature', Object.keys(args).sort(), reclaim]); return { group: null, result: { noop: true } }; };
    const publishManagedScope = async (options) => { calls.push(['publishManagedScope', options.path, options.scope]); return { sent: true, withheld: false, confirmed: true }; };
    return { calls, runManagedFeature, publishManagedScope };
  };
  const refused = (contract, member) => assert.throws(() => createFormLayoutSettlement(contract),
    (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.includes(member) && /createFormLayoutSettlement/.test(e.message));
  refused(null, 'runManagedFeature');
  refused(null, 'publishManagedScope');
  for (const member of ['runManagedFeature', 'publishManagedScope']) {
    const m = made();
    const other = member === 'runManagedFeature' ? 'publishManagedScope' : 'runManagedFeature';
    refused({ [other]: m[other], get [member]() { throw new Error('the host read failed'); } }, member);
    refused({ [other]: m[other], [member]: null }, member);
    assert.deepEqual(m.calls, [], `${member}: nothing was called`);
  }

  const settle = async (contract, m) => {
    const s = createFormLayoutSettlement(contract);
    const store = { readGroup: () => ({}), snapshot: () => ({ envelope: { appUniqueName: 'new_formprobe', environmentFingerprint: 'f' }, units: () => [] }) };
    const input = { form: { entity: 'new_ticket', type: 'Main', name: 'Main', reconcile: 'declared', tabs: [] }, spec: {}, def: { entityLogicalName: 'new_ticket' }, sdk: {} };
    const settled = await s.reconcileDeclaredForm(input, { halt: (phase, label, code) => new Error(code), ensureMembership: async () => {}, store });
    const published = await s.publishDeclaredFormTable({ store, sdk: { dataverse: {} }, table: 'new_ticket' });
    return { settled, published, calls: m.calls };
  };
  const stable = made();
  const expected = await settle({ runManagedFeature: stable.runManagedFeature, publishManagedScope: stable.publishManagedScope }, stable);
  assert.deepEqual(expected.calls.map(([name]) => name), ['runManagedFeature', 'publishManagedScope']);
  const m = made();
  const reads = { runManagedFeature: 0, publishManagedScope: 0 };
  const onceContract = {
    get runManagedFeature() { return reads.runManagedFeature++ === 0 ? m.runManagedFeature : null; },
    get publishManagedScope() { return reads.publishManagedScope++ === 0 ? m.publishManagedScope : null; },
  };
  assert.deepEqual(await settle(onceContract, m), expected);
  assert.deepEqual(reads, { runManagedFeature: 1, publishManagedScope: 1 });
});

// The old path's call surface is the one it had before the module moved: every export keeps its kind, `.length`, name and
// constructibility, as recorded by script from scripts/host/form-layout-reconcile.js before the split (an async function stays
// non-constructible; an ordinary one stays constructible), in the same order.
test('every export of the old path keeps the shape it had before the move', () => {
  const fn = (length, name, constructible) => ({ typeof: 'function', length, name, constructible });
  const RECORDED = {
    FAMILY: { typeof: 'string' }, PROOF_SCHEMA: { typeof: 'string' },
    isDeclaredForm: fn(1, 'isDeclaredForm', true), formLayoutKey: fn(1, 'formLayoutKey', true), formCatalogIntent: fn(1, 'formCatalogIntent', true),
    declaredOptions: fn(1, 'declaredOptions', true), declaredLayoutOf: fn(2, 'declaredLayoutOf', true), packDeclaredLayout: fn(1, 'packDeclaredLayout', true),
    declaredSlotRows: fn(2, 'declaredSlotRows', true), formProjection: fn(1, 'formProjection', true), projectFormComposite: fn(1, 'projectFormComposite', true),
    proveFormComposite: fn(2, 'proveFormComposite', true), planDeclaredFormLayout: fn(1, 'planDeclaredFormLayout', true), declaredHostsOf: fn(2, 'declaredHostsOf', true),
    reconcileDeclaredForm: fn(1, 'reconcileDeclaredForm', false), publishDeclaredFormTable: fn(0, 'publishDeclaredFormTable', false),
    verifyDeclaredForm: fn(0, 'verifyDeclaredForm', true), hydrateDeclaredForm: fn(1, 'hydrateDeclaredForm', true),
  };
  const shapeOf = (v) => {
    if (typeof v !== 'function') return { typeof: typeof v };
    let constructible = true;
    try { Reflect.construct(String, [], v); } catch { constructible = false; }
    return { typeof: 'function', length: v.length, name: v.name, constructible };
  };
  const lib = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');
  assert.deepEqual(Object.fromEntries(Object.entries(lib).map(([k, v]) => [k, shapeOf(v)])), RECORDED);
  assert.deepEqual(Object.keys(lib), Object.keys(RECORDED));
});

// The same declared form scenarios over in-memory ports only (engine/tests/helpers/form-layout-vectors.js: a new form, its publish,
// a rerun, an edit, the refusals and missing ports, the adoption approval, a lost answer and its recovery, a refused publish) on
// the Node binding over the library's one contract instance, and on the engine's own settlement handed the engine's own contract in
// a bare-V8 realm (no Node built-in, no Buffer, no URL, no timers of Node's): every SDK call, request, store call, decision and halt
// text must be the same, and nothing may reach outside the realm.
test('a declared form over memory ports settles the same on the Node binding and on the engine handed its contract in a bare-V8 realm', async () => {
  const { formLayoutAnswers } = require('../../../engine/tests/helpers/form-layout-vectors.js');
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const node = JSON.parse(JSON.stringify(await formLayoutAnswers(require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js'))));
  // The scenarios reach what they claim: a create, an unchanged rerun, an update, an adoption, a recovery, two confirmed publishes
  // and the refusals with their own codes.
  const decisions = Object.fromEntries(Object.entries(node).map(([name, s]) => [name, s.steps.map((st) => st.decision.action || st.decision.code || (st.decision.sent ? 'published' : 'withheld'))]));
  assert.deepEqual(decisions, {
    created: ['create', 'published', 'noChange', 'update', 'published'],
    refusals: ['form-layout-prune-unsupported', 'form-layout-duplicate-field', 'managed-not-settled', 'managed-not-settled', 'managed-binding-port-unavailable'],
    adoption: ['form-layout-adoption-not-authorized', 'update'],
    lostAnswer: ['form-layout-write-unknown', 'managed-adoption-required', 'recovered'],
    publishFailure: ['create', 'managed-publication-unconfirmed'],
  });
  const hosted = createHostedRealm({
    entries: {
      forms: 'features/forms/form-layout-reconcile.js',
      intent: 'features/forms/artifact-intent.js',
      catalog: 'contract/creates-catalog.js',
      contract: 'managed/managed-feature-contract.js',
      answers: 'managed/dashboard-create-answers.js',
      effect: 'managed/workflow-effect-context.js',
      facts: 'managed/binding-facts.js',
      sha256: 'support/sha256.js',
      utf8: 'support/utf8.js',
      entropy: 'ports/entropy.js',
      compiler: 'ports/compiler.js',
      shape: 'ports/shape.js',
      records: 'ports/records.js',
      reconcile: 'contract/declared-reconcile.js',
      scope: 'context/request-scope.js',
    },
    helpers: {
      ports: 'hosted-ports.js', store: 'memory-managed-store.js', vectors: 'managed-contract-vectors.js', hosted: 'managed-contract-hosted.js',
      formVectors: 'form-layout-vectors.js', formHosted: 'form-layout-hosted.js',
    },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.formHosted.hostedFormLayout)((text) => nodeUrlFacts(text))));
  for (const name of Object.keys(node)) assert.deepEqual(bare[name], node[name], name);
  assert.deepEqual(Object.keys(bare), Object.keys(node));
  assert.deepEqual(hosted.trespass(), []);
});
