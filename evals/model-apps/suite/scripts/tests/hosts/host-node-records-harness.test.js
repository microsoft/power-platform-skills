'use strict'; // @test area=hosts layer=unit kind=guard
// The child-process harness the records tests share (helpers/records-harness.js `child`): its ends are what make a killed or
// failed child a failure rather than a pass, so they are held here on real children. A failed spawn is still joined at `close`;
// an `exit` whose `close` does not come refuses a pending wait within a bound; `finish` refuses a child that did not exit cleanly.

const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const harness = require('../helpers/records-harness.js');

const BASE = makeTempDir('node-records-harness-');
const folder = harness.folders(BASE);
const RECORD = `web-resource-unconfirmed.${'ab'.repeat(32)}.json`;
afterEach(harness.endAll);

// A wait that has not settled after `ms` fails the test, so "refused within the bound" is a timed claim, not a hang.
const within = (promise, ms) => Promise.race([promise, new Promise((_resolve, reject) => { const t = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms); t.unref(); })]);

test('HARNESS a spawn that fails (no pid) refuses its waits, and its end settles only at close', async () => {
  const c = harness.child(['hold', 'adapter', 'record', folder('nospawn'), RECORD, '-1'], { exec: path.join(BASE, 'no-such-executable') });
  let closed = false;
  c.proc.on('close', () => { closed = true; });
  await assert.rejects(within(c.waitFor(/^held /m), 5000), /the child failed/);
  assert.equal(c.proc.pid, undefined, 'it never started');
  await within(c.ended, 5000);
  assert.equal(closed, true, 'the end is joined at close, not at the error');
});

test('HARNESS an exit whose close does not come refuses a pending wait within the bound', async () => {
  const c = harness.child(['hold', 'adapter', 'record', folder('exit'), RECORD, '-1']);
  await c.waitFor(/^held /m);
  const pending = c.waitFor(/^released/m);
  // The child still runs, so no close follows this exit: only the bound can refuse the wait.
  c.proc.emit('exit', 0, null);
  await assert.rejects(within(pending, 4000), /the child exited \(0\)/);
  await c.kill();
});

test('HARNESS finish refuses a child that reached its milestone and then did not exit cleanly', async () => {
  const c = harness.child(['hold', 'adapter', 'record', folder('finish'), RECORD, '-1']);
  const finished = c.finish(/^held /m);
  await c.waitFor(/^held /m);
  c.proc.kill('SIGKILL');
  await assert.rejects(finished, /exits cleanly after its milestone/);
});
