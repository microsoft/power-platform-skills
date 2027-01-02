'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The sample rows' bulk insert decides, from the failure the SDK raised, whether the insert proved not to run (sent again under the
// ordinary rules) or may have written rows (the build stops, final, with the maker's words). Those decisions and words are pinned here
// as a golden of plain data (engine/tests/helpers/insert-outcome-vectors.js makes them), captured from the module before it moved, so
// a move or a port change that alters one verdict or one word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readGoldenText } = require('../helpers/golden-text.js');
const { insertOutcomeVectors } = require('../../../engine/tests/helpers/insert-outcome-vectors.js');
const evidence = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
const outcome = require('../../../../../../plugins/model-apps/engine/transport/insert-outcome.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'insert-outcome-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('the sample insert decisions and words match the golden (Node)', async () => {
  const vectors = await insertOutcomeVectors(outcome, evidence);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGoldenText(GOLDEN));
  assert.ok(vectors.outcome.length > 300 && vectors.steps.length > 25, 'the matrix covers every url, status and cause');
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only): the module and the evidence marks come
// from one engine bundle, so a mark the helper stamps is the mark the module reads, and nothing reaches past what the worker offers.
test('the sample insert decisions and words match the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { outcome: 'transport/insert-outcome.js', evidence: 'transport/answer-evidence.js' },
    helpers: { vectors: 'insert-outcome-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.insertOutcomeVectors);
  const vectors = await run(copy.toHost(hosted.engine.outcome), copy.toHost(hosted.engine.evidence));
  assert.equal(text(vectors), readGoldenText(GOLDEN));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});
