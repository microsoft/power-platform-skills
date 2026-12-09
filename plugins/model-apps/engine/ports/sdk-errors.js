'use strict';
// The `sdkErrors` port: the maker SDK's own typed error, for engine code that must make one or tell one from any other error, WITHOUT
// requiring the vendored bundle (a pure module may not: the bundle is the host's to load, engine/ports/sdk.js).
//   make(code, message) -> an instance of the SDK's SdkError: an Error whose `code` is `code` and whose `message` is `message`.
//     SYNCHRONOUS. The SDK's client passes an SdkError on as it is and re-wraps an error of any other class as a failure to reach the
//     service (`Transport failure reaching ...`), so a refusal that is not one must be made as one.
//   isSdkError(value) -> true exactly when `value` is an instance of that class. SYNCHRONOUS. A `code` alone is no proof: a plain
//     Error with code 'CONNECTION_ERROR' was not made by the SDK, and is not classified as if it were.
// One implementation over any SDK core, engine/support/sdk-errors.js; conformance: engine/tests/port-conformance/sdk-errors.js.

const { portObject, takeMethod, takingPort } = require('./shape.js');

/**
 * @typedef {{ make(code: string, message: string): Error, isSdkError(value: unknown): boolean }} SdkErrorsPort
 */

/**
 * Take an `sdkErrors` port: `make` and `isSdkError`, each read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<SdkErrorsPort> | null }>}
 */
function takeSdkErrors(port) {
  return takingPort('sdkErrors', (problems) => {
    if (!portObject(port, 'sdkErrors', problems)) return null;
    const make = takeMethod(port, 'make', 'sdkErrors', problems);
    const isSdkError = takeMethod(port, 'isSdkError', 'sdkErrors', problems);
    return Object.freeze({ make, isSdkError });
  });
}

/** Check an `sdkErrors` port's shape. */
const checkSdkErrors = (port) => takeSdkErrors(port).problems;

module.exports = { checkSdkErrors, takeSdkErrors };
