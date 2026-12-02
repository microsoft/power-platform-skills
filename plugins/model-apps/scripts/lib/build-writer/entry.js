'use strict';
// Moved to engine/build/writer/entry.js (the writer's two-argument body, the ports, invocation and defaults it takes, and the refusals at its entry). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (lib/sdk-build.js) requires the engine's module itself.
const { runSdkBuild } = require('../../../engine/build/writer/entry.js');

module.exports = { runSdkBuild };
