'use strict';
// Moved to engine/build/writer/run.js (one attempt of the build, over the ports, invocation and defaults its entry took). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (lib/sdk-build.js) requires the engine's module itself.
const { runSdkBuildPhases } = require('../../../engine/build/writer/run.js');

module.exports = { runSdkBuildPhases };
