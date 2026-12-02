'use strict';
// Moved to engine/build/entry-pair.js. This path remains as a binding of the same objects for a caller outside the plugin's own code
// that still names it; the plugin's own callers require the engine path.
const pair = require('../../engine/build/entry-pair.js');

module.exports = {
  entriesOver: pair.entriesOver,
  BUILD_ENTRY_CODES: pair.BUILD_ENTRY_CODES,
  ROOT_OWNED_OPTS: pair.ROOT_OWNED_OPTS,
};
