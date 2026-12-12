'use strict';
// The SDK's typed error as the `sdkErrors` port (engine/ports/sdk-errors.js), over the SDK core the HOST loads: the way
// transport/sdk-facade.js takes the SDK module and engine/create-with-profile.js its `sdk` - handed in, never required.
//
//   sdkErrorsOf(loadCore)   `loadCore()` answers the SDK core: an object (or a function with properties) whose `SdkError` is the class
//
// `loadCore` is called at each `make` / `isSdkError`, not here, so a host can keep the bundle unparsed until the first error is made or
// classified (host/genpage-sdk.js isSdkError, host/app-component-scope.js refusal load it then), and a test that replaces the class on
// the module object it loads is seen. A core without the class is the host's mistake, met at that call as a TypeError whose code is
// PORT_MISSING (engine/support/required-ports.js), not as an `instanceof` against undefined. Every other way the host's class cannot
// be had or used is the same refusal, so a caller that classifies a failure never meets a stray TypeError or the host's own raw
// Error in its place: no loader (refused when the port is made), a loader that throws, a `SdkError` getter that throws (read once
// per call: a getter that answers once and then throws is not read twice), a value that cannot be constructed (an arrow, a method),
// a constructor that throws, and an `instanceof` that throws (a non-object `prototype`, a throwing Symbol.hasInstance). The host's
// own exception, when there is one, is the refusal's `cause`.
//
// Engine rules: no Node API, no module state; this file requires no SDK bundle.
const { requirePorts, portMissing } = require('./required-ports.js');

// The host's own exception is the refusal's `cause`, defined as the TypeError constructor's options would define it: own, not enumerable.
const refusal = (cause) => {
  const error = portMissing('sdkErrorsOf: the host must supply core.SdkError', ['core.SdkError']);
  if (cause !== undefined) Object.defineProperty(error, 'cause', { value: cause, writable: true, configurable: true });
  return error;
};

// A class `new` can call: a function with an object `prototype` (an arrow and a method have none). Reading `prototype` may throw.
function constructible(value) {
  if (typeof value !== 'function') return false;
  try {
    const proto = value.prototype;
    return proto !== null && typeof proto === 'object';
  } catch {
    return false;
  }
}

function sdkErrorsOf(loadCore) {
  requirePorts('sdkErrorsOf', { loadCore }, { loadCore: null });
  const sdkErrorClass = () => {
    let core;
    let SdkError;
    try {
      core = loadCore();
      SdkError = core === null || core === undefined ? undefined : core.SdkError;
    } catch (e) {
      throw refusal(e);
    }
    if (!constructible(SdkError)) throw refusal();
    return SdkError;
  };
  return Object.freeze({
    make: (code, message) => {
      const SdkError = sdkErrorClass();
      try {
        return new SdkError(code, message);
      } catch (e) {
        throw refusal(e);
      }
    },
    isSdkError: (value) => {
      const SdkError = sdkErrorClass();
      try {
        return value instanceof SdkError;
      } catch (e) {
        throw refusal(e);
      }
    },
  });
}

module.exports = { sdkErrorsOf };
