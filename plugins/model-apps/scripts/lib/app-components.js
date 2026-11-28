'use strict';
// Moved to engine/features/app/app-components.js. This path remains for two reasons:
// - genpage-sdk.js and sdk-build.js still require it here, and another branch is changing those files;
// - appComponentEntities: the engine's takes its `warn` explicitly, and a Node caller that hands none (the download's export,
//   its tests) gets each note as a WARNING line on stderr, as before the move.
const engine = require('../../engine/features/app/app-components.js');

const stderrWarning = (message) => process.stderr.write(`WARNING: ${message}\n`);

module.exports = {
  ...engine,
  appComponentEntities: (sdk, appId, warn = stderrWarning) => engine.appComponentEntities(sdk, appId, warn),
};