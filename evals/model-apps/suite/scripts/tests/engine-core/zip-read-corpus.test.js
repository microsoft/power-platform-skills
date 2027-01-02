'use strict'; // @test area=engine-core layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The characterization of the archive reader: what each archive of tests/helpers/archive-corpus.js inflates to (its length and
// SHA-256), or the words it is refused with, recorded in golden/zip-read-corpus.json from scripts/host/zip-read.js as it was
// before inflating went through a codec. A reader that answers any archive differently fails here.
// Regenerate intentionally with `UPDATE_GOLDENS=1 node --test scripts/tests/engine-core/zip-read-corpus.test.js` and review the diff.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { corpus, outcomeOf } = require('../helpers/archive-corpus.js');
const { readZipEntry } = require('../../../../../../plugins/model-apps/scripts/host/zip-read.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'zip-read-corpus.json');
const CASES = corpus();

test('the corpus has unique ids', () => {
  assert.equal(new Set(CASES.map((c) => c.id)).size, CASES.length);
});

test('the Node reader answers every archive of the corpus as recorded', () => {
  const answers = Object.fromEntries(CASES.map((c) => [c.id, outcomeOf(readZipEntry, c)]));
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, `${JSON.stringify(answers, null, 2)}\n`);
  assert.deepEqual(answers, JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
});
