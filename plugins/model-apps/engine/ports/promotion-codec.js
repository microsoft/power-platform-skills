'use strict';
// The `promotionCodec` port: the host codec the maker SDK asks for when it plans a promotion (its types/promotion.ts PromotionCodec),
// handed in with the planning input (engine/read/promotion-plan.js promotionInputOf) and passed to the SDK as it is.
//   inflateRaw(input, maxOutputBytes) → the raw DEFLATE stream `input` (RFC 1951, no zlib or gzip header) inflated, as a Uint8Array.
//     SYNCHRONOUS. It refuses (throws) a stream that inflates past `maxOutputBytes` rather than building the output, and a stream
//     that is not raw DEFLATE. A bound below 1 is read as 1.
//   sha256(input) → the SHA-256 of the bytes `input` as 64 lower-case hex digits. SYNCHRONOUS.
// The package's bytes are the SDK's to read through it; the planning module calls neither method itself.
// Implementations: Node's zlib and crypto (scripts/host/node/promotion-codec.js); the engine's pure inflate and hash
// (engine/tests/helpers/memory-promotion-codec.js). Conformance: engine/tests/port-conformance/promotion-codec.js.

const { portObject, takeMethod, takingPort } = require('./shape.js');

/**
 * @typedef {{ inflateRaw(input: Uint8Array, maxOutputBytes: number): Uint8Array, sha256(input: Uint8Array): string }} PromotionCodecPort
 */

/**
 * Take a `promotionCodec` port: `inflateRaw` and `sha256`, each read once and bound. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<PromotionCodecPort> | null }>}
 */
function takePromotionCodec(port) {
  return takingPort('promotionCodec', (problems) => {
    if (!portObject(port, 'promotionCodec', problems)) return null;
    const inflateRaw = takeMethod(port, 'inflateRaw', 'promotionCodec', problems);
    const sha256 = takeMethod(port, 'sha256', 'promotionCodec', problems);
    return Object.freeze({ inflateRaw, sha256 });
  });
}

/** Check a `promotionCodec` port's shape. Calls nothing. */
const checkPromotionCodec = (port) => takePromotionCodec(port).problems;

module.exports = { checkPromotionCodec, takePromotionCodec };
