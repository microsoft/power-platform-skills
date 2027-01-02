'use strict'; // @test area=gates layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What a withhold-all barrier's screen answers over the publishes a teardown and a build may send while every publication is
// withheld (engine/tests/helpers/withhold-all-batch-vectors.js makes them), with every call it made of the barrier's `all` and
// `kinds` and the receiver of each. Pinned as a golden of plain data captured from the module before its URL parser was taken
// from its caller, so a change that alters one answer, one word or one call fails.
// Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withholdVectors } = require('../../../engine/tests/helpers/withhold-all-batch-vectors.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'withhold-all-batch-vectors.json');
// A Windows checkout (core.autocrlf) gives the committed golden CRLF line ends; the vectors are compared as LF text.
const readGolden = () => fs.readFileSync(GOLDEN, 'utf8').replace(/\r\n/g, '\n');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('the withhold-all screen answers what the golden holds (Node, library module)', () => {
  const vectors = withholdVectors(require('../../../../../../plugins/model-apps/scripts/host/withhold-all-batch.js'), (numbers) => Buffer.from(numbers));
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), readGolden());
});
