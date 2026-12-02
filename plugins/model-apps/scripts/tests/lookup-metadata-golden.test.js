'use strict'; // @test area=genpage layer=recorded kind=golden
// Lookup discovery (lib/lookup-metadata.js tableLookups and readLookupMetadata) pinned as recorded from the code before it moved
// into the engine: for each scenario (engine/tests/helpers/lookup-metadata-vectors.js) the answer — every lookup, its targets, its
// concrete and shared paths — or the refusal's class, code and words, and every read the SDK was asked for, in order. A changed
// record can hand a planner a shorter candidate list as if it were complete, so it is never regenerated to make this pass: a
// difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('./fixtures/lookup-metadata-golden.json');
const { lookupMetadataAnswers } = require('../../engine/tests/helpers/lookup-metadata-vectors.js');

test('lookup discovery answers, refuses and reads exactly as recorded', async () => {
  const answers = JSON.parse(JSON.stringify(await lookupMetadataAnswers(require('../../engine/read/lookup-metadata.js'))));
  for (const part of Object.keys(GOLDEN)) {
    for (const [name, recorded] of Object.entries(GOLDEN[part])) assert.deepEqual(answers[part][name], recorded, `${part} ${name}`);
    assert.deepEqual(Object.keys(answers[part]), Object.keys(GOLDEN[part]));
  }
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
});
