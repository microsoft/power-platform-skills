'use strict';
// The Node `sdkErrors` port (engine/ports/sdk-errors.js): engine/support/sdk-errors.js over the bundle lib/maker-sdk.js loads, whose
// SdkError is the class every SDK the plugin makes throws (lib/sdk-bundle.js), so `isSdkError` answers as `instanceof SdkError` did in
// the module it replaces.
//
// This file requires no SDK: the caller hands in `load`, its own `() => require('../lib/maker-sdk.js')` (as node/maker-ports.js takes
// it), so the bundle's built-ins are counted in the modules that already reach them (tests/architecture-baselines/import-graph.json,
// hardIoKinds), and the bundle is parsed only when the first error is made or classified.
const { sdkErrorsOf } = require('../../../engine/support/sdk-errors.js');
const { requirePorts } = require('../../../engine/support/required-ports.js');

function nodeSdkErrors(load) {
  requirePorts('nodeSdkErrors', { load }, { load: null });
  return sdkErrorsOf(load);
}

module.exports = { nodeSdkErrors };
