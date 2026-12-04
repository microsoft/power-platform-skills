'use strict';
// Moved to engine/build/writer/steps.js (the build's ordered steps and the driver that runs them). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (host/sdk-build.js) requires the engine's module itself.
// The solution step took the library's provisioner when this file loaded; this path still takes it then (./taken-at-load.js).
const { provisionSolution } = require('../../host/entity-provision.js');
require('./taken-at-load.js').takeAtLoad('provisionSolution', provisionSolution);
const { BUILD_STEPS, driveBuildSteps } = require('../../../engine/build/writer/steps.js');

module.exports = { BUILD_STEPS, driveBuildSteps };
