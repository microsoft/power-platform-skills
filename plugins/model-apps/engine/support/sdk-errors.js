'use strict';
// The SDK's typed error as the `sdkErrors` port (engine/ports/sdk-errors.js), over the SDK core the HOST loads: the way
// compat/sdk-v1-over-v2.js takes the v2 module and engine/create-with-profile.js its `sdk` — handed in, never required.
//
//   sdkErrorsOf(loadCore)   `loadCore()` answers the SDK core: an object (or a function with properties) whose `SdkError` is the class
//
// `loadCore` is called at each `make` / `isSdkError`, not here, so a host can keep the bundle unparsed until the first error is made or
// classified (lib/genpage-sdk.js isSdkError, lib/app-component-scope.js refusal load it then), and a test that replaces the class on
// the module object it loads is seen. A core without the class is the host's mistake, met at that call as a TypeError whose code is
// PORT_MISSING (engine/support/required-ports.js), not as an `instanceof` against undefined.
//
// Engine rules: no Node API, no module state; this file requires no SDK bundle.
const { requirePorts } = require('./required-ports.js');

function sdkErrorsOf(loadCore) {
  if (typeof loadCore !== 'function') throw new TypeError('sdkErrorsOf: hand in the loader of the SDK core');
  const sdkErrorClass = () => {
    const core = loadCore();
    requirePorts('sdkErrorsOf', { core }, { core: ['SdkError'] });
    return core.SdkError;
  };
  return Object.freeze({
    make: (code, message) => new (sdkErrorClass())(code, message),
    isSdkError: (value) => value instanceof sdkErrorClass(),
  });
}

module.exports = { sdkErrorsOf };
