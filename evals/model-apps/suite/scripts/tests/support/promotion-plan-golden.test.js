'use strict'; // @test area=support layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Promotion planning decides what the SDK is asked (only the maker's explicit choices; every bad input refused with the maker's
// words), what a plan says once its confidential parts are dropped, and when a plan is ok (ready, and no write attempted). Pinned
// as a golden of plain data (engine/tests/helpers/promotion-plan-vectors.js makes them), captured from the module before it moved,
// so a move or a port change that alters one verdict or one word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readGoldenText } = require('../helpers/golden-text.js');
const { promotionPlanVectors } = require('../../../engine/tests/helpers/promotion-plan-vectors.js');
const pp = require('../../../../../../plugins/model-apps/engine/read/promotion-plan.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'promotion-plan-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;
// A codec of the test's own: the vectors record only which methods the SDK input carries. Its base64 is Node's, the encoding the
// planner wrote itself before it took a codec, so the package's base64 in each recorded input is the bytes it always was.
const codec = Object.freeze({ inflateRaw: () => new Uint8Array(0), sha256: () => '0'.repeat(64), encodeBase64: (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64') });

test('promotion plan vectors match the golden (Node)', async () => {
  const vectors = await promotionPlanVectors(pp, { bytesOf: (t) => Buffer.from(t, 'latin1'), codec });
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGoldenText(GOLDEN));
});

// The same vectors made and judged INSIDE a hosted realm (the hosting worker's globals only), on the module's own bundled copy, with
// the package's bytes a plain Uint8Array (no Buffer there): nothing it does reaches past what the worker offers.
test('promotion plan vectors match the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'read/promotion-plan.js', base64: 'support/base64.js' }, helpers: { vectors: 'promotion-plan-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.promotionPlanVectors);
  const vectors = await run(hosted.engine.subject, copy.toHost(hosted.helpers.vectors.bareHostOptions)());
  assert.equal(text(vectors), readGoldenText(GOLDEN));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});
