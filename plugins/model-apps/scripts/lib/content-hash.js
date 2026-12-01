'use strict';
// Moved to engine/state/content-hash.js (the content-aware phase diff and the source-file checks). This path binds it for the
// library callers that still require it here, with every export in the same order, to the two things the engine takes:
// the library's sha256 (every recorded __contentSha was made with it) and the filesystem's app-source resolver.
const { createContentHash } = require('../../engine/state/content-hash.js');
const { sha256 } = require('../../engine/support/hash.js');
const { resolveAppSource } = require('./app-source-path.js');

module.exports = createContentHash({ sha256, resolveAppSource });
