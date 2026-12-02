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
const GOLDEN = require('./fixtures/form-layout-reconcile-golden.json');
const { goldenAnswers } = require('./helpers/form-layout-golden.js');

test('a declared form creates, edits, adopts, refuses, halts, recovers and publishes exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await goldenAnswers(require('../lib/form-layout-reconcile.js'))));
  for (const [name, recorded] of Object.entries(GOLDEN)) assert.deepEqual(answers[name], recorded, name);
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
});

// The settlement is made from a managed feature contract the host hands in, and refuses to be made without one: the factory names
// the member it was not handed before anything can run.
test('the declared form settlement is made only from a handed-in contract that has both members', () => {
  const { createFormLayoutSettlement } = require('../../engine/features/forms/form-layout-reconcile.js');
  const runManagedFeature = async () => ({});
  const publishManagedScope = async () => ({});
  for (const contract of [undefined, {}, { runManagedFeature }, { publishManagedScope }, { runManagedFeature, publishManagedScope: 'publish' }]) {
    assert.throws(() => createFormLayoutSettlement(contract), (e) => e.code === 'PORT_MISSING' && /createFormLayoutSettlement/.test(e.message));
  }
  const made = createFormLayoutSettlement({ runManagedFeature, publishManagedScope });
  assert.deepEqual(Object.keys(made).sort(), ['publishDeclaredFormTable', 'reconcileDeclaredForm']);
});

// The same declared form scenarios over in-memory ports only (engine/tests/helpers/form-layout-vectors.js: a new form, its publish,
// a rerun, an edit, the refusals and missing ports, the adoption approval, a lost answer and its recovery, a refused publish) on
// the Node binding over the library's one contract instance, and on the engine's own settlement handed the engine's own contract in
// a bare-V8 realm (no Node built-in, no Buffer, no URL, no timers of Node's): every SDK call, request, store call, decision and halt
// text must be the same, and nothing may reach outside the realm.
test('a declared form over memory ports settles the same on the Node binding and on the engine handed its contract in a bare-V8 realm', async () => {
  const { formLayoutAnswers } = require('../../engine/tests/helpers/form-layout-vectors.js');
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
  const node = JSON.parse(JSON.stringify(await formLayoutAnswers(require('../lib/form-layout-reconcile.js'))));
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
