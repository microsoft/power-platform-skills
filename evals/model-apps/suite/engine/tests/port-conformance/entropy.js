'use strict';
// Conformance cases for the `entropy` port (engine/ports/entropy.js), for any host.
//
//   registerEntropyConformance(label, async () => ({ port }))

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkEntropy, checkUuid, checkEntropyBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

function registerEntropyConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: entropy: ${name}`, async () => body(await makeFixture()));

  run('the port has the contract\'s shape; uuid() is synchronous canonical lower-case version-4 text', async ({ port }) => {
    assert.deepEqual(checkEntropy(port), []);
    const id = port.uuid();
    assert.equal(isThenable(id), false);
    assert.deepEqual(checkUuid(id), []);
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  run('uuids do not repeat', async ({ port }) => {
    const ids = new Set(Array.from({ length: 256 }, () => port.uuid()));
    assert.equal(ids.size, 256);
  });

  run('bytes(n) is synchronous and exactly n bytes, zero included', async ({ port }) => {
    for (const n of [0, 1, 16, 1000]) {
      const bytes = port.bytes(n);
      assert.equal(isThenable(bytes), false);
      assert.deepEqual(checkEntropyBytes(bytes, n), []);
    }
    assert.notDeepEqual(Buffer.from(port.bytes(32)), Buffer.from(port.bytes(32)));
  });
}

module.exports = { registerEntropyConformance };
