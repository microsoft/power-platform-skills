'use strict';
// Moved to engine/features/app/ai-app-settings.js (the per-app AI feature contract, its reads and the app-scope proof). This path
// binds it for the library callers that still require it here, and keeps every export, in the same order.
//
// The one thing the engine takes that it cannot have: the timer proveAppOverride waits on between the reads of a retried proof.
// `setTimeout` is looked up when a wait starts, not taken at load, so a test that replaces the global timer still sees each wait.
// It is not taken from scripts/host/node/ports.js: that factory loads the state-lock modules, which no reader of this module ran before.
const engine = require('../../engine/features/app/ai-app-settings.js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  ...engine,
  proveAppOverride: (read, appModuleId, setting, opts = {}) => engine.proveAppOverride(read, appModuleId, setting, opts, wait),
};
