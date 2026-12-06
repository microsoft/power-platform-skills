'use strict';
// Conformance cases for the `cancel` port (engine/ports/cancel.js), for any host.
//
//   registerCancelConformance(label, async () => ({ signal, cancel() }))   a fresh, uncancelled controller per case

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCancel, checkCancelState, checkUnsubscribe } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');

function registerCancelConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: cancel: ${name}`, async () => body(await makeFixture()));

  run('the signal has the contract\'s shape; isCancelled() is a synchronous boolean that turns true on cancel', async ({ signal, cancel }) => {
    assert.deepEqual(checkCancel(signal), []);
    assert.deepEqual(checkCancelState(signal.isCancelled()), []);
    assert.equal(signal.isCancelled(), false);
    cancel();
    assert.equal(signal.isCancelled(), true);
  });

  run('a subscriber is told once, however often cancel is called; one unsubscribed is not told', async ({ signal, cancel }) => {
    const told = [];
    const unsubscribe = signal.subscribe(() => told.push('a'));
    assert.deepEqual(checkUnsubscribe(unsubscribe), []);
    const off = signal.subscribe(() => told.push('b'));
    off();
    cancel();
    cancel();
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(told, ['a']);
  });

  run('subscribing to a signal already cancelled is told before subscribe returns', async ({ signal, cancel }) => {
    cancel();
    const told = [];
    const unsubscribe = signal.subscribe(() => told.push('late'));
    assert.deepEqual(told, ['late'], 'told synchronously, so no check-then-subscribe gap can miss it');
    assert.deepEqual(checkUnsubscribe(unsubscribe), []);
    unsubscribe();
  });
}

module.exports = { registerCancelConformance };
