'use strict';
// Moved to engine/build/writer/entry.js (the writer's two-argument body, the ports, invocation and defaults it takes, and the refusals at its entry). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (lib/sdk-build.js) requires the engine's module itself.
// The entry took the receipt guard when this file loaded, and its run the rest when it did; this path still takes them then
// (./taken-at-load.js).
const { assertConfigurationCreatesClear } = require('../configuration-create-guard.js');
require('./taken-at-load.js').takeAtLoad('assertConfigurationCreatesClear', assertConfigurationCreatesClear);
require('./run.js');
const { runSdkBuild } = require('../../../engine/build/writer/entry.js');

module.exports = { runSdkBuild };
