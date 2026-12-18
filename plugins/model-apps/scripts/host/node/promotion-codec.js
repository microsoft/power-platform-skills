'use strict';
// The Node binding of the `promotionCodec` port (engine/ports/promotion-codec.js): the host codec the maker SDK asks for when it
// plans a promotion (types/promotion.ts PromotionCodec), over Node's zlib and crypto. Native code, and always there on Node; the
// engine's pure inflate and hash (engine/tests/helpers/memory-promotion-codec.js) answer the same for a host that is only ECMAScript.
const zlib = require('node:zlib');
const crypto = require('node:crypto');

// Raw DEFLATE that stops at the SDK's bound, and SHA-256 as 64 lowercase hex. `maxOutputLength` makes zlib refuse past the bound
// rather than allocate it. Base64 is Buffer's native encoder, as the planning module used before it took a codec: a Buffer view
// over the same memory (no copy), so a large package costs the output string alone, never a JS-heap work area.
// See: https://nodejs.org/api/zlib.html#class-options and https://nodejs.org/api/buffer.html#static-method-bufferfromarraybuffer-byteoffset-length
const NODE_CODEC = Object.freeze({
  inflateRaw: (input, maxOutputBytes) => new Uint8Array(zlib.inflateRawSync(input, { maxOutputLength: Math.max(1, maxOutputBytes) })),
  sha256: (input) => crypto.createHash('sha256').update(input).digest('hex'),
  encodeBase64: (input) => Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('base64'),
});

module.exports = { NODE_CODEC };
