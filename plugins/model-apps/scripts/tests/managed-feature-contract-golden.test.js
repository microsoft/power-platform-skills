'use strict'; // @test area=build layer=recorded kind=golden
// The managed feature contract (runManagedFeature, its send observer and the answer rules beside it) and the workflow effect
// context's Node sources, pinned as recorded from the code before they moved into the engine: what a managed create sends, in
// what order, what it reads and writes on its binding store at every step, how a lost answer, a not-started refusal, a halt
// mid-way, two features in one run and a second attempt in the same process each settle, and a dashboard create receipt's
// dispatch and answer (helpers/managed-contract-vectors.js). Beside them, what the library's own Node sources answer for the
// inputs their engine replacements must keep apart: a Buffer, a plain Uint8Array, text, malformed UTF-8, a lone surrogate and a
// URL that does not parse. A changed answer can let a build send a create twice, commit what it never proved or adopt a row
// without its approval, so the record is never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/managed-feature-contract-golden.json');
const V = require('../../engine/tests/helpers/managed-contract-vectors.js');

const { nodeSources } = require('./helpers/managed-contract-node-sources.js');

test('a managed create, a lost answer and its rerun, a halt mid-way, two features and a second attempt send and record exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await V.contractAnswers(require('../lib/managed-feature-contract.js'))));
  for (const [name, recorded] of Object.entries(GOLDEN.contract)) assert.deepStrictEqual(answers[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN.contract));
});

test('a dashboard create receipt opened around its push (the ambient route) records exactly as one over a view', async () => {
  const M = require('../lib/managed-feature-contract.js');
  const ambient = await V.receiptRuns(M, (w, receipt, body) => w.observer.withDashboardCreateReceipt(receipt, () => w.transport({ method: 'POST', url: V.FORMS, headers: { 'content-type': 'application/json' }, body })));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ambient)), GOLDEN.contract.receiptView);
});

test('the library\'s Node sources answer each input kind exactly as recorded', () => {
  assert.deepStrictEqual(nodeSources(), GOLDEN.nodeSources);
});

// The same scenarios on the engine's own instance of the contract in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in,
// no Buffer, no URL, no timers of Node's), handed in-memory receipts, the hosted clock and entropy, and a url parse from outside
// (helpers/managed-contract-hosted.js): every request, decision and store receipt must be the recorded one, and nothing may
// reach outside the realm. The one thing that host cannot do, open a receipt around a push with no view, is refused unsent.
test('a managed create, a lost answer and its rerun on the engine\'s own instance in a bare-V8 realm send, decide and record exactly as recorded', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
  const hosted = createHostedRealm({
    entries: {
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
    helpers: { ports: 'hosted-ports.js', store: 'memory-managed-store.js', vectors: 'managed-contract-vectors.js', hosted: 'managed-contract-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.hosted.hostedAnswers);
  const answers = JSON.parse(JSON.stringify(await run((text) => nodeUrlFacts(text))));
  for (const [name, recorded] of Object.entries(GOLDEN.contract)) assert.deepStrictEqual(answers.contract[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers.contract), Object.keys(GOLDEN.contract));
  assert.strictEqual(answers.ambient, 'RUN_SCOPE_MISSING');
  assert.deepStrictEqual(hosted.trespass(), []);
});

// The library binding hands on the engine's own pure members, so a caller of either gets the same function or value.
test('the library contract re-exports the engine module\'s pure members as they are', () => {
  const lib = require('../lib/managed-feature-contract.js');
  const engine = require('../../engine/managed/managed-feature-contract.js');
  for (const name of ['PUBLICATION_UNVERIFIED', 'publishAnswerProvesPublication', 'PUBLICATION_UNCONFIRMED', 'PUBLICATION_REFUSED', 'LAYER_READER_MISSING',
    'CREATION_RECORD_UNSETTLED', 'attemptProvenUnsent', 'rowsCreatedByAttempt', 'existingRowDispatches', 'editSwitchRequired', 'WORKFLOW_EDIT_REFUSED',
    'WORKFLOW_EFFECT_FULFILLED', 'settleDelays', 'PUBLICATION_SETTLE_DELAYS_MS']) {
    assert.strictEqual(lib[name], engine[name], name);
  }
});

module.exports = { nodeSources };
