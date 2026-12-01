'use strict';
// The SHA-256 the state modules name records and fingerprint environments and pages by: the host's `hash` port (`sha256Hex`) where it
// gives one — Node's is node:crypto, several times faster on a page-sized text — else the engine's own, so a bare V8 host with no hash
// port still runs the logic. The two give the same digest (scripts/tests/hash-engine-parity.test.js).
const { sha256Hex } = require('../../../engine/support/sha256.js');

const sha256Of = (ports) => (ports && ports.hash && typeof ports.hash.sha256Hex === 'function' ? ports.hash.sha256Hex : sha256Hex);

module.exports = { sha256Of };
