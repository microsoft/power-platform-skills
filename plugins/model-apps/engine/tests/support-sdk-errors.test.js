'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/support/sdk-errors.js (the `sdkErrors` port over the host's SDK core): every way the host's class cannot be had or used is
// the one typed refusal a core without the class gets (a TypeError whose code is PORT_MISSING, naming core.SdkError), with the
// host's own exception as its cause; never a stray TypeError or the host's raw Error, which a caller classifying a failure would
// read as the failure it is classifying. The Node binding (scripts/host/node/sdk-errors.js) refuses a missing loader the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sdkErrorsOf } = require('../support/sdk-errors.js');
const { nodeSdkErrors } = require('../../scripts/host/node/sdk-errors.js');

class SdkError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const hostFault = new Error('test port unavailable');
const refused = (cause) => (e) => {
  assert.ok(e instanceof TypeError, String(e));
  assert.equal(e.code, 'PORT_MISSING');
  assert.deepEqual(e.ports, ['core.SdkError']);
  assert.strictEqual(e.cause, cause);
  return true;
};

test('a port made without a loader is refused by name, typed, on the engine and on the Node binding', () => {
  for (const missing of [undefined, null, {}, 'maker-sdk.js']) {
    assert.throws(() => sdkErrorsOf(missing), { name: 'TypeError', code: 'PORT_MISSING', ports: ['loadCore'] });
    assert.throws(() => nodeSdkErrors(missing), { name: 'TypeError', code: 'PORT_MISSING', ports: ['load'] });
  }
});

test('a core the class cannot be had from is the typed refusal at make and at isSdkError, the host fault its cause', () => {
  let reads = 0;
  const cores = [
    [() => ({}), undefined],
    [() => null, undefined],
    [() => { throw hostFault; }, hostFault],
    [() => ({ get SdkError() { throw hostFault; } }), hostFault],
    [() => ({ SdkError: (code, message) => ({ code, message }) }), undefined],
    [() => ({ SdkError: { make() {} }.make }), undefined],
    [() => ({ SdkError: 'SdkError' }), undefined],
    [() => ({ SdkError: Object.defineProperty(function F() {}, 'prototype', { value: 1 }) }), undefined],
  ];
  for (const [loadCore, cause] of cores) {
    const port = sdkErrorsOf(loadCore);
    assert.throws(() => port.make('X', 'y'), refused(cause), String(loadCore));
    assert.throws(() => port.isSdkError(new Error('x')), refused(cause), String(loadCore));
  }
  // A getter that answers once and then throws: each call reads the class once, so the first call is answered by the class it read.
  const once = sdkErrorsOf(() => ({ get SdkError() { reads += 1; if (reads > 1) throw hostFault; return SdkError; } }));
  assert.equal(once.make('A', 'b').code, 'A');
  assert.throws(() => once.make('A', 'b'), refused(hostFault));
});

test('a class that throws when made, or whose instanceof throws, is the typed refusal, the host fault its cause', () => {
  class Throwing { constructor() { throw hostFault; } }
  assert.throws(() => sdkErrorsOf(() => ({ SdkError: Throwing })).make('X', 'y'), refused(hostFault));
  class Unclassifiable extends Error { static [Symbol.hasInstance]() { throw hostFault; } }
  assert.throws(() => sdkErrorsOf(() => ({ SdkError: Unclassifiable })).isSdkError(new Error('x')), refused(hostFault));
  const working = sdkErrorsOf(() => ({ SdkError }));
  assert.equal(working.isSdkError(working.make('C', 'm')), true);
  assert.equal(working.isSdkError(new Error('m')), false);
});
