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

module.exports = { nodeSources };
