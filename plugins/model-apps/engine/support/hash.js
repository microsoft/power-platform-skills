'use strict';
// Canonical content hash shared by the projection/verifier framework (projection.js) and the
// content-aware phase diff (content-hash.js). One definition so a page's `sourceSha` in the apply
// snapshot, the diff's content hash, and the post-apply verifier all agree byte-for-byte - a drift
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
// Cost: the plain-JavaScript digest is about ten times slower than Node's native one (about 110 MiB/s against 1,200), which a
// 200-page rebuild feels (well over a second of digest), so on Node the paths that hash page sources, stored baselines and
// settlements take the host's digest through the `hash` port (below; scripts/host/node/ports/hash.js).
//
// A host with a faster SHA-256 of its own (Node's crypto, a hosting worker's native digest bound through its bridge) binds it with
// `sha256With(digestBytes)`, and answers exactly what `sha256` answers: everything above - the String() coercion, the brand read
// from the slot, exactly the view's bytes, a view whose bytes are gone as the empty message - is decided HERE, and the host's
// function is handed only this realm's plain Uint8Array of the message's bytes. Text is encoded by the engine's own UTF-8 encoder
// (utf8.js encodeUtf8, a lone surrogate as U+FFFD) before the host sees it, so the two digests read the same bytes whatever the
// host's own encoder would do with a lone surrogate. The digest must be synchronous: every caller hashes on a synchronous path
// (WebCrypto's digest answers a promise and cannot be bound here). No host digest is bound by default; `sha256` is the plain
// JavaScript one, and a bare V8 isolate keeps it.

const { sha256Hex } = require('./sha256.js');
const { isBytes, bytesView } = require('./bytes.js');
const { encodeUtf8 } = require('./utf8.js');
const { SUPPORT_CODES, supportError } = require('./errors.js');

// The SHA-256 of the empty message, what createHash answered for a view with no readable bytes.
const EMPTY_SHA256 = sha256Hex('');
const HEX_DIGEST = /^[0-9a-f]{64}$/;

/**
 * The `sha256` of this module over a host's digest of bytes.
 * @param {(bytes: Uint8Array) => string} digestBytes - the lower-case hex SHA-256 of exactly the bytes it is handed, synchronously
 * @returns {(data: unknown) => string}
 */
function sha256With(digestBytes) {
  if (typeof digestBytes !== 'function') throw supportError(SUPPORT_CODES.BAD_OPTION, 'sha256With: the digest must be a function');
  return function sha256OfHost(data) {
    let bytes;
    if (isBytes(data)) {
      try {
        bytes = bytesView(data, 'the message').view;
      } catch (error) {
        if (error && error.code === SUPPORT_CODES.DETACHED_BYTES) return EMPTY_SHA256;
        throw error;
      }
    } else {
      // String() here, not in encodeUtf8: a value it cannot convert throws its own error, as `sha256` always let it.
      const text = String(data);
      bytes = asciiBytes(text) || encodeUtf8(text);
    }
    return checkedDigest(digestBytes(bytes));
  };
}

// The UTF-8 of an ASCII-only text, which is its code units one byte each, written in one pass; null at the first code unit over 0x7f,
// for encodeUtf8 to write the whole text as it always has. Most page sources and every canonical JSON of ASCII names are ASCII, and
// encodeUtf8 measures the text before it writes it, so this halves the work for them; the bytes are the same either way
// (hash-engine-parity.test.js, "the encoding share").
function asciiBytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c > 0x7f) return null;
    out[i] = c;
  }
  return out;
}

// A host's answer is checked, not trusted: a digest that is not 64 lower-case hex digits (or not a string: a promise) would be recorded
// in a baseline and never match the engine's own again. A well-formed digest of the wrong bytes cannot be told from here; it stays the
// host's responsibility.
function checkedDigest(digest) {
  if (typeof digest !== 'string' || !HEX_DIGEST.test(digest)) throw supportError(SUPPORT_CODES.BAD_OPTION, 'the host digest did not answer a lower-case hex SHA-256');
  return digest;
}

/**
 * A host's whole `sha256Hex(data)` (a `hash` port that hashes what it is handed itself), its answer held to the check sha256With
 * applies: what is not 64 lower-case hex digits is refused with SUPPORT_BAD_OPTION, not passed on.
 * @param {(data: unknown) => string} sha256Hex
 * @returns {(data: unknown) => string}
 */
function checkedSha256(sha256Hex) {
  if (typeof sha256Hex !== 'function') throw supportError(SUPPORT_CODES.BAD_OPTION, 'checkedSha256: the digest must be a function');
  return (data) => checkedDigest(sha256Hex(data));
}

function sha256(data) {
  if (!isBytes(data)) return sha256Hex(String(data));
  try {
    return sha256Hex(data);
  } catch (error) {
    if (error && error.code === SUPPORT_CODES.DETACHED_BYTES) return EMPTY_SHA256;
    throw error;
  }
}

module.exports = { sha256, sha256With, checkedSha256 };
