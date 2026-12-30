'use strict';
// Moved to engine/state/content-hash.js (the content-aware phase diff and the source-file checks). This path binds it for the
// library callers that still require it here, with every export in the same order, to the two things the engine takes:
// the host's sha256 and the filesystem's app-source resolver.
//
// The sha256 is the Node hash port's (scripts/host/node/ports/hash.js): Node's native digest over exactly the bytes the engine's
// plain-JavaScript sha256 reads, so every recorded __contentSha is the same digest (scripts/tests/hash-engine-parity.test.js), about
// ten times faster on the stored baselines and page sources hashed here. It is required at the first hash, not at load: this module
// is loaded by every entry, and its load order is pinned (scripts/tests/fixtures/entry-load-order.json).
const { createContentHash } = require('../../engine/state/content-hash.js');
const { resolveAppSource } = require('./app-source-path.js');

let nativeSha256 = null;
function sha256(data) {
  if (!nativeSha256) nativeSha256 = require('./node/ports/hash.js').hashPort().sha256Hex;
  return nativeSha256(data);
}

module.exports = createContentHash({ sha256, resolveAppSource });
