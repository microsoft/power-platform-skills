'use strict';
// Moved to engine/build/writer/run-feature-state.js (the attempt's managed feature state: its settlements, approvals and the protected configuration's hookup). This path binds it for the callers
// that still require it here: every export is the engine's own, in the same order, so a caller finds the same function — its
// length and its async-ness included. The command (host/sdk-build.js) requires the engine's module itself.
const { setupFeatureState } = require('../../../engine/build/writer/run-feature-state.js');

module.exports = { setupFeatureState };
