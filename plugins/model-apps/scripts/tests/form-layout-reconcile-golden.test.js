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
