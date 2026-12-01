'use strict'; // @test area=teardown layer=unit kind=golden
// The guarded teardown handlers decide, per kind, what is fetched, what is deleted, what is restored first, what is passed on, wrapped
// (failClosed, lastMainFormRefusal) or kept as a warning, and what proves a row absent. Teardown deletes in a user's environment.
// Pinned as a golden of plain data (engine/tests/helpers/teardown-guarded-vectors.js makes them), captured from the module before it moved, so a move
// or a port change that alters one verdict, call or word fails. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { guardedVectors } = require('../../engine/tests/helpers/teardown-guarded-vectors.js');
const subject = require('../../engine/teardown/guarded.js');

const GOLDEN = path.join(__dirname, 'golden', 'teardown-guarded-vectors.json');
const text = (vectors) => `${JSON.stringify(vectors, null, 1)}\n`;

test('teardown guarded vectors match the golden (Node)', async () => {
  const vectors = await guardedVectors(subject.guardedHandlers);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, text(vectors));
  assert.equal(text(vectors), fs.readFileSync(GOLDEN, 'utf8'));
});
