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
const GOLDEN = require('../fixtures/managed-feature-contract-golden.json');
const V = require('../../../engine/tests/helpers/managed-contract-vectors.js');

const { nodeSources } = require('../helpers/managed-contract-node-sources.js');

test('a managed create, a lost answer and its rerun, a halt mid-way, two features and a second attempt send and record exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await V.contractAnswers(require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js'))));
  for (const [name, recorded] of Object.entries(GOLDEN.contract)) assert.deepStrictEqual(answers[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN.contract));
});

// The receipt opened around a push with no view (the ambient route, recorded as receiptView when it answered as the view does)
// is refused before the push runs: nothing is sent and the store is never asked, on Node as in the bare-V8 realm below.
test('a dashboard create receipt opened around its push with no view is refused unsent, the store untouched', async () => {
  const M = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const ambient = await V.receiptRuns(M, (w, receipt, body) => w.observer.withDashboardCreateReceipt(receipt, () => w.transport({ method: 'POST', url: V.FORMS, headers: { 'content-type': 'application/json' }, body })));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ambient)), { runs: [{ threw: 'RUN_SCOPE_MISSING' }, { threw: 'RUN_SCOPE_MISSING' }], sent: [], steps: [], store: [] });
  assert.ok(GOLDEN.contract.receiptView, 'the view route keeps its record (checked with the contract above)');
});

// One change from the record, ruled: which bodies the dashboard receipt rules read as bytes is decided in the engine, the same on
// every host — any Uint8Array. The released library read only a Buffer so; a plain Uint8Array was taken as a bare object (its
// error code unread, its JSON object a map of byte values), where the bare-V8 host decoded it. So a plain Uint8Array now answers
// exactly as the Buffer of the same bytes; the workflow gate's classification is not these rules and stays as recorded.
test('the library\'s Node sources answer each input kind exactly as recorded, a plain Uint8Array as the Buffer of its bytes', () => {
  const expected = JSON.parse(JSON.stringify(GOLDEN.nodeSources));
  for (const rule of ['errorCode', 'jsonObject']) {
    for (const [bytes, buffer] of [['bytes', 'buffer'], ['badUtf8Bytes', 'badUtf8'], ['dvErrorBytes', 'dvError']]) expected[rule][bytes] = expected[rule][buffer];
  }
  assert.notDeepStrictEqual(expected, GOLDEN.nodeSources);
  assert.deepStrictEqual(nodeSources(), expected);
});

// The same scenarios on the engine's own instance of the contract in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in,
// no Buffer, no URL, no timers of Node's), handed in-memory receipts, the hosted clock and entropy, and a url parse from outside
// (helpers/managed-contract-hosted.js): every request, decision and store receipt must be the recorded one, and nothing may
// reach outside the realm. The one thing that host cannot do, open a receipt around a push with no view, is refused unsent.
function hostedRealm() {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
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
  return { hosted, copy: createRealmCopy({ realm: hosted.realm }) };
}

test('a managed create, a lost answer and its rerun on the engine\'s own instance in a bare-V8 realm send, decide and record exactly as recorded', async () => {
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const { hosted, copy } = hostedRealm();
  const run = copy.toHost(hosted.helpers.hosted.hostedAnswers);
  const answers = JSON.parse(JSON.stringify(await run((text) => nodeUrlFacts(text))));
  for (const [name, recorded] of Object.entries(GOLDEN.contract)) assert.deepStrictEqual(answers.contract[name], recorded, name);
  assert.deepStrictEqual(Object.keys(answers.contract), Object.keys(GOLDEN.contract));
  assert.strictEqual(answers.ambient, 'RUN_SCOPE_MISSING');
  assert.deepStrictEqual(hosted.trespass(), []);
});

// A plain Uint8Array (not a Buffer) is bytes on every host: the receipt's own create sent as bytes records its dispatch and
// acknowledgement (a lost answer its dispatch only), and a 201 whose byte body names another form acknowledges nothing — the
// same requests and receipts on Node as in the bare-V8 realm. Before, Node took the plain array as a bare object: its create was
// not the receipt's (no dispatch, no acknowledgement), and that 201 acknowledged the root.
test('a plain Uint8Array body is read as its bytes, the same on Node and in a bare-V8 realm', async () => {
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const node = JSON.parse(JSON.stringify(await V.bytesAnswers(require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js'))));
  assert.deepStrictEqual(node.answered, [false, true, true]);
  assert.deepStrictEqual(node.receipts.runs, [{ statusCode: 204 }, { threw: 'ECONNRESET' }]);
  assert.deepStrictEqual(node.receipts.store.filter((s) => /DashboardCreate/.test(s)).map((s) => s.split(' ')[0]),
    ['store.noteDashboardCreateDispatch', 'store.noteDashboardCreateAnswer', 'store.noteDashboardCreateDispatch']);
  const { hosted, copy } = hostedRealm();
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedBytes)((text) => nodeUrlFacts(text))));
  assert.deepStrictEqual(bare, node);
  assert.deepStrictEqual(hosted.trespass(), []);
});

// The publication of a scope (sent and read back after one settle wait, already live, lost answer, not started), the read-only
// confirmation of an uncertain publication (a failed read, then a proving one under `once`), the settle wait itself and the
// workflow effect write (refused by the edit switch, already fulfilled, the lease port, the view, a lease without the port),
// pinned as the unchanged library answered them (the `coverage` record): Node and the engine's own instance in a bare-V8 realm,
// over the hosted clock, must answer every read, journal, confirmation, block and request exactly as recorded.
test('a scope publish, an uncertain publication\'s confirmation, the settle wait and a workflow effect write answer exactly as recorded, on Node and in a bare-V8 realm', async () => {
  const node = JSON.parse(JSON.stringify({
    publication: await V.publicationAnswers(require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js'), async () => {}),
    workflowEffect: await V.workflowEffectAnswers(require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js')),
  }));
  assert.deepStrictEqual(node, GOLDEN.coverage);
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const { hosted, copy } = hostedRealm();
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedCoverage)((text) => nodeUrlFacts(text))));
  assert.deepStrictEqual(bare, GOLDEN.coverage);
  assert.deepStrictEqual(hosted.trespass(), []);
});

// The library binding hands on the engine's own pure members, so a caller of either gets the same function or value.
test('the library contract re-exports the engine module\'s pure members as they are', () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const engine = require('../../../../../../plugins/model-apps/engine/managed/managed-feature-contract.js');
  for (const name of ['PUBLICATION_UNVERIFIED', 'publishAnswerProvesPublication', 'PUBLICATION_UNCONFIRMED', 'PUBLICATION_REFUSED', 'LAYER_READER_MISSING',
    'CREATION_RECORD_UNSETTLED', 'attemptProvenUnsent', 'rowsCreatedByAttempt', 'existingRowDispatches', 'editSwitchRequired', 'WORKFLOW_EDIT_REFUSED',
    'WORKFLOW_EFFECT_FULFILLED', 'settleDelays', 'PUBLICATION_SETTLE_DELAYS_MS']) {
    assert.strictEqual(lib[name], engine[name], name);
  }
});

module.exports = { nodeSources };
