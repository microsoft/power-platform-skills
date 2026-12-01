'use strict';
// Moved to engine/features/app/ai-app-settings.js (the per-app AI feature contract, its reads and the app-scope proof). This path
// binds it for the library callers that still require it here, and keeps every export, in the same order.
//
// The one thing the engine takes that it cannot have: the timer proveAppOverride waits on between the reads of a retried proof, the
// `wait` key of the Node ports (scripts/host/node/ports/wait.js). It looks `setTimeout` up when a wait starts, not at load, so a test
// that replaces the global timer still sees each wait. It comes from that key's module alone: the composed factory
// (scripts/host/node/ports.js) would hand this module the state-lock ports too, which no reader of it uses.
const engine = require('../../engine/features/app/ai-app-settings.js');
const { wait } = require('../host/node/ports/wait.js').waitPort();

module.exports = {
  ...engine,
  proveAppOverride: (read, appModuleId, setting, opts = {}) => engine.proveAppOverride(read, appModuleId, setting, opts, wait),
};
