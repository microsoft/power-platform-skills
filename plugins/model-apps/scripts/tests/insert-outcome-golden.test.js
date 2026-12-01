'use strict'; // @test area=build layer=unit kind=golden
// The sample rows' bulk insert decides, from the failure the SDK raised, whether the insert proved not to run (sent again under the
// ordinary rules) or may have written rows (the build stops, final, with the maker's words). Those decisions and words are pinned here
// as a golden of plain data (engine/tests/helpers/insert-outcome-vectors.js makes them), captured from the module before it moved, so
// a move or a port change that alters one verdict or one word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { insertOutcomeVectors } = require('../../engine/tests/helpers/insert-outcome-vectors.js');
const evidence = require('../../engine/transport/answer-evidence.js');
const outcome = require('../../engine/transport/insert-outcome.js');

const GOLDEN = path.join(__dirname, 'golden', 'insert-outcome-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('the sample insert decisions and words match the golden (Node)', async () => {
  const vectors = await insertOutcomeVectors(outcome, evidence);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), fs.readFileSync(GOLDEN, 'utf8'));
  assert.ok(vectors.outcome.length > 300 && vectors.steps.length > 25, 'the matrix covers every url, status and cause');
});
