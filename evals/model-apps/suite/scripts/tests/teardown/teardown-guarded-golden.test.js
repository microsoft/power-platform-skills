'use strict'; // @test area=teardown layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The guarded teardown handlers decide, per kind, what is fetched, what is deleted, what is restored first, what is passed on, wrapped
// (failClosed, lastMainFormRefusal) or kept as a warning, and what proves a row absent. Teardown deletes in a user's environment.
// Pinned as a golden of plain data (engine/tests/helpers/teardown-guarded-vectors.js makes them), captured from the module before it moved, so a move
// or a port change that alters one verdict, call or word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readGoldenText } = require('../helpers/golden-text.js');
const { guardedVectors } = require('../../../engine/tests/helpers/teardown-guarded-vectors.js');
const subject = require('../../../../../../plugins/model-apps/engine/teardown/guarded.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'teardown-guarded-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('teardown guarded vectors match the golden (Node)', async () => {
  const vectors = await guardedVectors(subject.guardedHandlers);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGoldenText(GOLDEN));
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only), on the module's own bundled copy: nothing
// it does reaches past what the worker offers.
test('teardown guarded vectors match the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'teardown/guarded.js' }, helpers: { vectors: 'teardown-guarded-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.guardedVectors);
  const vectors = await run(copy.toHost(hosted.engine.subject).guardedHandlers);
  assert.equal(text(vectors), readGoldenText(GOLDEN));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});
