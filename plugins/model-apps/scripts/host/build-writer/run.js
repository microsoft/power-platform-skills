'use strict';
// Moved to engine/build/writer/run.js (one attempt of the build, over the ports, invocation and defaults its entry took). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (host/sdk-build.js) requires the engine's module itself.
// The run took the configuration runtime and its sweep when this file loaded, and its steps the provisioner when they did; this path
// still takes them then (./taken-at-load.js).
const { takeAtLoad } = require('./taken-at-load.js');
const { createConfigurationRuntime, sweepPendingConfiguration } = require('../../lib/configuration-build.js');
takeAtLoad('createConfigurationRuntime', createConfigurationRuntime);
takeAtLoad('sweepPendingConfiguration', sweepPendingConfiguration);
require('./steps.js');
const { runSdkBuildPhases } = require('../../../engine/build/writer/run.js');

module.exports = { runSdkBuildPhases };
