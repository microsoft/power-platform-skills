'use strict';
// The `hash` key of the Node ports (scripts/host/node/ports.js composes it): `sha256Hex(text | bytes)`, engine/support/hash.js. A
// module given no hash falls back to the engine's own SHA-256, but on Node that is several times slower on a page-sized text
// (genpage-base.js pageHash); the digest is the same (scripts/tests/hash-engine-parity.test.js).
const { sha256 } = require('../../../../engine/support/hash.js');

function hashPort() {
  return Object.freeze({ sha256Hex: (data) => sha256(data) });
}

module.exports = { hashPort };
