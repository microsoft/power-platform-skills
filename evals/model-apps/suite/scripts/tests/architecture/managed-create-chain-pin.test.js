'use strict'; // @test area=architecture layer=unit kind=pin
// The managed create chain's library paths answer what they answered before the chain moved into engine/managed: each export's
// shape, and the exact answers of the functions that decide a create without I/O (helpers/managed-create-chain-pin.js says what is
// read; the golden was recorded from the chain before it moved, and is not re-recorded to make a change pass).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { GOLDEN, read } = require('../helpers/managed-create-chain-pin.js');

test('the managed create chain answers at its library paths what it answered before it moved', () => {
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const now = read();
  assert.deepEqual(Object.keys(now.shapes), Object.keys(want.shapes), 'the modules pinned');
  for (const name of Object.keys(want.shapes)) assert.deepEqual(now.shapes[name], want.shapes[name], `${name}: its exports' shapes`);
  for (const name of Object.keys(want.answers)) assert.deepEqual(now.answers[name], want.answers[name], `${name}: its answers`);
});
