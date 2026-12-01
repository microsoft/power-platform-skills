'use strict';
// The `promotionCodec` port (engine/ports/promotion-codec.js) over the engine's own pure inflate (engine/codec/inflate.js) and
// SHA-256 (engine/support/sha256.js): what a host that is only ECMAScript hands the SDK, and the port's in-memory implementation
// for its conformance (engine/tests/port-conformance/promotion-codec.js). A bound below 1 is read as 1, as the Node binding reads it.
const { inflateRaw } = require('../../codec/inflate.js');
const { sha256Hex } = require('../../support/sha256.js');

function createMemoryPromotionCodec() {
  return Object.freeze({
    inflateRaw: (input, maxOutputBytes) => inflateRaw(input, { maxOutput: Math.max(1, maxOutputBytes) }).data,
    sha256: (input) => sha256Hex(input),
  });
}

module.exports = { createMemoryPromotionCodec };
