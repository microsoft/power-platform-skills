'use strict';
// Canonical content hash shared by the projection/verifier framework (projection.js) and the
// content-aware phase diff (content-hash.js). One definition so a page's `sourceSha` in the apply
// snapshot, the diff's content hash, and the post-apply verifier all agree byte-for-byte — a drift
// between two copies of "how we hash a page" would let a changed artifact read as unchanged.
//
// PURE + I/O-free, and free of Node: the digest is engine/support/sha256.js, the plain-JavaScript SHA-256 a bare V8 isolate runs, so
// this module loads in the engine as it is (it moves to engine/support/hash.js) and answers byte for byte what Node's crypto answered.
// Accepts a string or a Buffer; strings are hashed as UTF-8 so the same text hashes identically whether the caller already read it as a
// Buffer (fs.readFileSync with no encoding) or as a string (encoding 'utf8'). Any Uint8Array is hashed as the bytes it holds, as
// engine/support/sha256.js does: the engine has no Buffer to tell one from a plain Uint8Array, and a caller handing bytes means the
// bytes, never their printed form '1,2,3'. The brand is read from the internal slot (bytes.js isBytes), so another realm's array counts
// too, and exactly the view's bytes are read.
//
// What this keeps of the crypto version, where the engine function alone would answer otherwise (scripts/tests/hash-engine-parity.test.js
// and fixtures/leaf-goldens.json pin each case):
//   - a view whose bytes are gone (a detached buffer, or a resizable one shrunk past the view) is hashed as the empty message, which
//     createHash made of it, where sha256Hex refuses it (SUPPORT_DETACHED_BYTES);
//   - anything else is String()-ed HERE, so a value String() cannot convert throws the bare TypeError (or whatever its own toString
//     throws) it always did, where sha256Hex would say SUPPORT_NOT_TEXT.
// A non-empty plain Uint8Array is its bytes, as in the crypto version since bytes were read by brand; every other typed array, a
// DataView and an ArrayBuffer still hash as the text String() makes of them. No caller passes a plain Uint8Array or another typed array.
//
// Cost: the plain-JavaScript digest is slower than Node's native one (about 90 ms for 4 MB against 6 ms), which is nothing next to the
// requests a page or a state file is hashed for; every input hashed today is a page source, a canonical JSON text or a small key.

const { sha256Hex } = require('../../engine/support/sha256.js');
const { isBytes } = require('../../engine/support/bytes.js');
const { SUPPORT_CODES } = require('../../engine/support/errors.js');

// The SHA-256 of the empty message, what createHash answered for a view with no readable bytes.
const EMPTY_SHA256 = sha256Hex('');

function sha256(data) {
  if (!isBytes(data)) return sha256Hex(String(data));
  try {
    return sha256Hex(data);
  } catch (error) {
    if (error && error.code === SUPPORT_CODES.DETACHED_BYTES) return EMPTY_SHA256;
    throw error;
  }
}

module.exports = { sha256 };
