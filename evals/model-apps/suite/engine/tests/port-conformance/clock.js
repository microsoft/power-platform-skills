'use strict';
// Conformance cases for the `clock` port (engine/ports/clock.js), for any host.
//
//   registerClockConformance(label, async () => ({ port, elapse(ms), pendingTimers?() }))
//     elapse(ms) lets `ms` pass on the port's own clock; pendingTimers(), when the host can count them, shows that a cancelled
//     sleep cleared its timer rather than leaving it to fire into nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkClock, checkNow, checkSleepOutcome } = require('../../../../../../plugins/model-apps/engine/ports/clock.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
// Whether a promise has settled, without waiting on time: a race against an already-resolved marker, after the queue drains.
async function settledYet(promise) {
  const marker = {};
  const first = await Promise.race([promise, new Promise((resolve) => { setImmediate(() => resolve(marker)); })]);
  return first !== marker;
}

function registerClockConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: clock: ${name}`, async () => body(await makeFixture()));

  run('the port has the contract\'s shape, and now() is synchronous epoch milliseconds', async ({ port }) => {
    assert.deepEqual(checkClock(port), []);
    const now = port.now();
    assert.equal(isThenable(now), false);
    assert.deepEqual(checkNow(now), []);
    assert.ok(now > Date.UTC(2000, 0, 1), 'now() is epoch milliseconds');
  });

  run('a sleep elapses once its time has passed on the clock, and not before', async ({ port, elapse }) => {
    const before = port.now();
    const sleeping = port.sleep(100, { cancel: createCancelController().signal });
    assert.equal(await settledYet(sleeping), false);
    await elapse(150);
    const outcome = await sleeping;
    assert.deepEqual(checkSleepOutcome(outcome), []);
    assert.equal(outcome.kind, 'elapsed');
    assert.ok(port.now() - before >= 100, 'the clock moved at least the time slept');
  });

  run('an already cancelled sleep answers cancelled at once, without waiting', async ({ port }) => {
    const controller = createCancelController();
    controller.cancel();
    const sleeping = port.sleep(60_000, { cancel: controller.signal });
    assert.equal(await settledYet(sleeping), true);
    assert.deepEqual(await sleeping, { kind: 'cancelled' });
  });

  run('a cancellation interrupts the sleep and clears its timer; it never rejects', async ({ port, pendingTimers }) => {
    const controller = createCancelController();
    const baseline = pendingTimers ? pendingTimers() : 0;
    const sleeping = port.sleep(60_000, { cancel: controller.signal });
    if (pendingTimers) assert.equal(pendingTimers(), baseline + 1);
    controller.cancel();
    assert.deepEqual(await sleeping, { kind: 'cancelled' });
    if (pendingTimers) assert.equal(pendingTimers(), baseline, 'the cancelled sleep left its timer armed');
  });
}

module.exports = { registerClockConformance, settledYet };
