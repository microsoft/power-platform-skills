'use strict'; // @test area=cli layer=entry kind=pin
// genpage-upload.js as a command line — each case a process of its own over the fake page tables — answers, exits, sends, captures and
// leaves on disk what golden/page-upload-pins.json recorded from it before its rules moved into the engine (helpers/page-upload-pins.js;
// regenerate, only for an intended change, with `node scripts/tests/helpers/page-upload-pins.js --write`).
const test = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { runAll, readGolden, capturesOf } = require('../helpers/page-upload-pins.js');

test('genpage-upload.js prints, exits, sends and captures what its pin recorded, for every argument form, a draft, a turn, an update, a lease held by another process, managed debt and an interrupt', { timeout: 5 * 60 * 1000 }, async () => {
  const golden = readGolden();
  const pinned = golden.cases;
  const now = await runAll();
  assert.deepEqual(Object.keys(now), Object.keys(pinned), 'the same cases');
  // Every case that differs is named in the first failure, so that one run on a runner shows them all and not only the first.
  const differing = Object.keys(pinned).filter((id) => !isDeepStrictEqual(now[id], pinned[id]));
  for (const id of Object.keys(pinned)) assert.deepEqual(now[id], pinned[id], `${id} (cases that differ: ${differing.join(', ')})`);
  assert.deepEqual(capturesOf(now), golden.captures, 'the capture table');
});
