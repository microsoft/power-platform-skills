'use strict';
// Conformance cases for the writer's `lag` port (engine/ports/writer.js: the table provisioning's waits for a table just made), for any
// host.
//
//   registerLagConformance(label, async () => ({ port, elapse(ms) }))
//     elapse(ms) lets `ms` pass on the port's own clock.
//
// The port is what engine/features/tables/entity-provision.js provisionDataModel calls as `now`, `sleep` and `random`: now() synchronous
// epoch milliseconds, sleep(ms) a plain wait that answers undefined once `ms` has passed on that same clock (no cancel, no outcome), and
// random() a synchronous draw in [0, 1), as Math.random answers.

const test = require('node:test');
const assert = require('node:assert/strict');

const { settledYet } = require('./clock.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

function registerLagConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: lag: ${name}`, async () => body(await makeFixture()));

  run('the port has now, sleep and random; now() is synchronous epoch milliseconds', async ({ port }) => {
    for (const method of ['now', 'sleep', 'random']) assert.equal(typeof port[method], 'function', method);
    const now = port.now();
    assert.equal(isThenable(now), false);
    assert.ok(Number.isFinite(now) && Number.isInteger(now) && now > Date.UTC(2000, 0, 1), 'now() is epoch milliseconds');
  });

  run('random() draws synchronously in [0, 1), and the draws vary', async ({ port }) => {
    const draws = Array.from({ length: 64 }, () => port.random());
    for (const draw of draws) {
      assert.equal(isThenable(draw), false);
      assert.ok(typeof draw === 'number' && draw >= 0 && draw < 1, String(draw));
    }
    assert.ok(new Set(draws).size > 32, 'the draws are not one value');
  });

  run('a sleep answers undefined once its time has passed on the port\'s own clock, and not before', async ({ port, elapse }) => {
    const before = port.now();
    const sleeping = port.sleep(100);
    assert.equal(isThenable(sleeping), true);
    assert.equal(await settledYet(sleeping), false);
    await elapse(150);
    assert.equal(await sleeping, undefined);
    assert.ok(port.now() - before >= 100, 'the clock moved at least the time slept');
  });

  run('a sleep of 0 answers once the timer queue runs', async ({ port, elapse }) => {
    const sleeping = port.sleep(0);
    await elapse(1);
    assert.equal(await sleeping, undefined);
  });
}

module.exports = { registerLagConformance };
