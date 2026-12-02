'use strict'; // @test area=cli layer=entry kind=guard
// What a caller that requires an entry script gets must not change when the entry loads its libraries later: every export keeps its
// type and, for a function, its name, arity, constructibility and identity (a library function the entry passes on is THE library
// function, not a forwarder standing in for it). The golden was recorded from the entries as they were before they loaded lazily
// (helpers/entry-export-shapes.js --write, run against that code); it is not re-recorded to make a change pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { GOLDEN, shapes } = require('./helpers/entry-export-shapes.js');

test('every entry script exports what it exported before it loaded lazily', async () => {
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const now = await shapes();
  assert.deepEqual(Object.keys(now).sort(), Object.keys(want).sort(), 'the entries with a require.main guard');
  assert.ok(Object.values(want).every((s) => s.exports), 'each entry was inspected, not refused');
  for (const entry of Object.keys(want)) assert.deepEqual(now[entry], want[entry], entry);
});
