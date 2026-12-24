'use strict';
// Moved to engine/managed/app-components.js. This path remains for two reasons:
// - genpage-sdk.js and sdk-build.js still require it here, and another branch is changing those files;
// - appComponentEntities: the engine's takes its `warn` explicitly, and a Node caller that hands none (the download's export,
//   its tests) gets each note as a WARNING line on stderr, as before the move.
// The engine's prepareReads (its lazy selector, loaded ahead of a read) is the engine entries' own step, not part of this path's surface.
const engine = require('../../engine/managed/app-components.js');
const { prepareReads, ...surface } = engine;

const stderrWarning = (message) => process.stderr.write(`WARNING: ${message}\n`);

module.exports = {
  ...surface,
  appComponentEntities: (sdk, appId, warn = stderrWarning) => engine.appComponentEntities(sdk, appId, warn),
};