'use strict';
// Waiting for something to arrive — a request reaching a test server, a callback being entered — without counting event-loop
// turns. A fixed number of turns can lose to real socket traffic on a loaded machine; a bare await on the arrival hangs until
// the runner's timeout when the operation that should cause it settles first. `arrives` races the two and fails at once.

const assert = require('node:assert/strict');

const tick = () => new Promise((resolve) => { setImmediate(resolve); });

// A one-shot signal: `arrive` resolves `arrived`.
const signal = () => {
  let arrive;
  const arrived = new Promise((resolve) => { arrive = resolve; });
  return { arrive, arrived };
};

// Waits for `arrived` raced against `op`, the operation that should make it arrive: if the operation settles first, the
// arrival never comes, and the test fails here rather than hanging.
const arrives = async (arrived, op, what) => {
  const ok = await Promise.race([Promise.resolve(arrived).then(() => true), Promise.resolve(op).then(() => false, () => false)]);
  assert.ok(ok, `${what}: the operation settled before it arrived`);
};

module.exports = { tick, signal, arrives };
