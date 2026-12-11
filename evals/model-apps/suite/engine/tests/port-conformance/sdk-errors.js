'use strict';
// Conformance cases for the `sdkErrors` port (engine/ports/sdk-errors.js), for any host.
//
//   registerSdkErrorsConformance(label, async () => ({ port }))

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkSdkErrors } = require('../../../../../../plugins/model-apps/engine/ports/sdk-errors.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';

function registerSdkErrorsConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: sdkErrors: ${name}`, async () => body(await makeFixture()));

  run('the port has the contract\'s shape', async ({ port }) => {
    assert.deepEqual(checkSdkErrors(port), []);
  });

  run('make(code, message) is synchronous, an Error carrying both, and one isSdkError recognizes', async ({ port }) => {
    const made = port.make('APP_COMPONENTS_NOT_LIMITED', 'the request was NOT sent');
    assert.equal(isThenable(made), false);
    assert.ok(made instanceof Error);
    assert.equal(made.code, 'APP_COMPONENTS_NOT_LIMITED');
    assert.equal(made.message, 'the request was NOT sent');
    assert.strictEqual(port.isSdkError(made), true);
  });

  run('isSdkError is false for anything the SDK did not make: a code alone is no proof', async ({ port }) => {
    const lookalike = Object.assign(new Error('connect ECONNREFUSED'), { code: 'CONNECTION_ERROR', statusCode: 0 });
    for (const value of [lookalike, new TypeError('x'), { code: 'CONNECTION_ERROR' }, null, undefined, 'CONNECTION_ERROR', 0]) {
      assert.strictEqual(port.isSdkError(value), false, String(value && value.message || value));
    }
  });
}

module.exports = { registerSdkErrorsConformance };
