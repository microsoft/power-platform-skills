'use strict'; // @test area=gates layer=unit kind=pin
// The standalone managed fence answers at its library path what it answered before it moved into engine/managed: for each export and
// each route its callers take (the page add / remove, the teardown apply's entry read, its barrier and its read under the build lease)
// the decisions, the barrier's local answers, the workspace asked of the lease module, the file-system calls in order; and what it takes
// from the Node host when it loads, what at each call, and with which receiver (helpers/managed-standalone-fence-pin.js says what is
// read; the golden was recorded from the fence before it moved, and is not re-recorded to make a change pass).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { GOLDEN, read } = require('../helpers/managed-standalone-fence-pin.js');

test('the standalone managed fence answers at its library path what it answered before it moved', () => {
  const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const now = read();
  assert.deepEqual(Object.keys(now.routes), Object.keys(want.routes), 'the routes pinned');
  for (const route of Object.keys(want.routes)) assert.deepEqual(now.routes[route], want.routes[route], `${route}: its decisions and calls`);
  assert.deepEqual(now.before, want.before, 'a PREFIX or CODES replaced before the fence loads is the one it uses');
  assert.deepEqual(now.after, want.after, 'an export replaced after the fence loads is not seen; fs and path are read at each call');
});
