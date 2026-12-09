'use strict';
// The `hash` key of the Node ports (scripts/host/node/ports.js composes it): `sha256Hex(text | bytes)`, the engine's sha256 over
// Node's native digest (engine/support/hash.js sha256With). The engine decides what is hashed — String() of a value that is not
// bytes, encoded by its own UTF-8 encoder (a lone surrogate as U+FFFD); exactly the bytes of a view; the empty message for a view
// whose bytes are gone — and hands node:crypto only those bytes, so the digest is the one the engine's plain-JavaScript SHA-256
// answers (scripts/tests/hash-engine-parity.test.js). On bytes that is well over ten times the portable digest's speed (about 0.06 of
// its time); on text, which the engine encodes first on both sides, about twice (about 0.5 of its time), and about six times for an
// ASCII-only text, which hash.js writes in one pass. A module given no hash port (a bare V8 host) keeps the engine's own.
// createHash is looked up on the module object at each call, as entropy.js does, so a test that stubs it after the ports exist sees it.
//
// One hash is fed the view in pieces of at most `chunkBytes` (64 MiB unless a test asks for fewer): Hash.update refuses a single piece
// of 2 GiB or more ("data is too long"), and SHA-256 is a stream, so the pieces answer the digest of the whole. A piece size of 2^31 or
// more is refused, so no setting brings that failure back. The pieces are cut by the view's intrinsic length (bytes.js bytesView), never
// by a `length` property an object could redefine, and each is built over the view's own buffer at its byte offset, both read by the
// %TypedArray%.prototype getters captured when this module loads — never by calling `subarray` through Uint8Array.prototype, which a
// script that runs later can replace (bytes.js says why the engine's helpers read bytes the same way).
const crypto = require('node:crypto');
const { sha256With } = require('../../../../engine/support/hash.js');
const { bytesView } = require('../../../../engine/support/bytes.js');
const { SUPPORT_CODES, supportError } = require('../../../../engine/support/errors.js');

const CHUNK_BYTES = 64 * 1024 * 1024;
// The largest piece Hash.update takes: one of 2^31 bytes or more is refused with "data is too long".
const MAX_CHUNK_BYTES = 2 ** 31 - 1;
const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const viewBuffer = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, 'buffer').get;
const viewByteOffset = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, 'byteOffset').get;

function hashPort({ chunkBytes = CHUNK_BYTES } = {}) {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) {
    throw supportError(SUPPORT_CODES.BAD_OPTION, `hashPort: chunkBytes must be a whole number from 1 to ${MAX_CHUNK_BYTES}`);
  }
  const sha256 = sha256With((bytes) => {
    const { view, length } = bytesView(bytes, 'the message');
    const hash = crypto.createHash('sha256');
    if (length > 0) {
      const buffer = Reflect.apply(viewBuffer, view, []);
      const offset = Reflect.apply(viewByteOffset, view, []);
      for (let at = 0; at < length; at += chunkBytes) hash.update(new Uint8Array(buffer, offset + at, Math.min(chunkBytes, length - at)));
    }
    return hash.digest('hex');
  });
  return Object.freeze({ sha256Hex: (data) => sha256(data) });
}

module.exports = { hashPort };
