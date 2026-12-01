'use strict';
// The Node binding of the `promotionCodec` port (engine/ports/promotion-codec.js): the host codec the maker SDK asks for when it
// plans a promotion (types/promotion.ts PromotionCodec), over Node's zlib and crypto. Native code, and always there on Node; the
// engine's pure inflate and hash (engine/tests/helpers/memory-promotion-codec.js) answer the same for a host that is only ECMAScript.
const zlib = require('node:zlib');
const crypto = require('node:crypto');

// Raw DEFLATE that stops at the SDK's bound, and SHA-256 as 64 lowercase hex. `maxOutputLength` makes zlib refuse past the bound
// rather than allocate it.
// See: https://nodejs.org/api/zlib.html#class-options
const NODE_CODEC = Object.freeze({
  inflateRaw: (input, maxOutputBytes) => new Uint8Array(zlib.inflateRawSync(input, { maxOutputLength: Math.max(1, maxOutputBytes) })),
  sha256: (input) => crypto.createHash('sha256').update(input).digest('hex'),
});

module.exports = { NODE_CODEC };
