'use strict';
// Canonical content hash shared by the projection/verifier framework (projection.js) and the
// content-aware phase diff (content-hash.js). One definition so a page's `sourceSha` in the apply
// snapshot, the diff's content hash, and the post-apply verifier all agree byte-for-byte — a drift
// between two copies of "how we hash a page" would let a changed artifact read as unchanged.
//
// PURE + I/O-free. Accepts a string or a Buffer; strings are hashed as UTF-8 so the same text hashes
// identically whether the caller already read it as a Buffer (fs.readFileSync with no encoding) or as a
// string (encoding 'utf8'). Any Uint8Array is hashed as the bytes it holds, as engine/support/sha256.js
// does: the engine has no Buffer to tell one from a plain Uint8Array, and a caller handing bytes means the
// bytes, never their printed form '1,2,3'. util.types reads the internal slot, so another realm's array
// counts too; createHash reads exactly the view's bytes, as Buffer.from(buffer, byteOffset, byteLength) would.
//
// The boundary with the version that read only a Buffer as bytes: a string and a Buffer hash exactly as before. A non-empty plain
// Uint8Array is now its bytes where it was its printed form (an empty one is the empty message either way). Every other typed array,
// a DataView and an ArrayBuffer still hash as the text String() makes of them. Where this differs from the engine: a view whose
// bytes are gone (a detached buffer, or a resizable one shrunk past the view) is hashed here as the empty message, which createHash
// makes of it, where the engine refuses it (SUPPORT_DETACHED_BYTES); and a value String() cannot convert throws a bare TypeError here,
// SUPPORT_NOT_TEXT there. No caller passes a plain Uint8Array or another typed array today. hash-engine-parity.test.js pins each case.

const crypto = require('node:crypto');
const { isUint8Array } = require('node:util').types;

function sha256(data) {
  const buf = isUint8Array(data) ? data : Buffer.from(String(data), 'utf8');
  return crypto.createHash('sha256').update(buf).digest('hex');
}

module.exports = { sha256 };
