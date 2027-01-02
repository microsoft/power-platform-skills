'use strict'; // @test area=teardown layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// How a teardown's apply ends: the order of the run's end, the lease and the clear; what is said, emitted and kept; which result fails;
// and when --clear-workspace deletes the workspace or refuses to.
// Pinned as a golden of plain data (engine/tests/helpers/teardown-apply-end-vectors.js makes the engine's, and
// scripts/tests/helpers/teardown-apply-on-engine-vectors.js the host owner's), captured from the module before it moved, so a move
// or a port change that alters one verdict, call or word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readGoldenText } = require('../helpers/golden-text.js');
const { applyEndVectors } = require('../../../engine/tests/helpers/teardown-apply-end-vectors.js');
const { applyOnEngineVectors } = require('../helpers/teardown-apply-on-engine-vectors.js');
const subject = require('../../../../../../plugins/model-apps/engine/teardown/apply-end.js');
const { applyOnEngine } = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply-end.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'teardown-apply-end-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('teardown apply end vectors match the golden (Node)', async () => {
  const vectors = { ...(await applyEndVectors(subject)), applyOnEngine: await applyOnEngineVectors(applyOnEngine) };
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGoldenText(GOLDEN));
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only), on the module's own bundled copy: nothing
// it does reaches past what the worker offers. The host owner's vectors (`applyOnEngine`) are not the engine's, so not run here.
test('teardown apply end vectors match the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'teardown/apply-end.js' }, helpers: { vectors: 'teardown-apply-end-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.applyEndVectors);
  const vectors = await run(copy.toHost(hosted.engine.subject));
  const { applyOnEngine: hostOwned, ...engineOwned } = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  assert.ok(hostOwned.length > 0);
  assert.equal(text(vectors), text(engineOwned));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});
