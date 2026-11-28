'use strict';
// A leaf alias: UTF-8 lives in engine/support/utf8.js. This old path stays for the importers that still name it (engine/features/pages/content.js
// and the tests that pin it), and it keeps exactly the surface it had before the move: these two names and no others, each taking one
// argument. A second argument changes nothing here, as it never did — the named modes of engine/support/utf8.js are not reachable
// through this path, so `encodeUtf8(text, 'fatal-keep-bom')` still writes a lone surrogate as U+FFFD instead of answering null.
// It holds no code of its own beyond that forwarding.
//
// The promise is the surface and what today's importers rely on (page-content.js hands decodeUtf8Fatal a Uint8Array and acts on a
// string or null), not every old edge result. Three inputs no importer passes now answer differently, and safely:
//   - a value that is not a Uint8Array — an Array of numbers such as [65], any other array-like, the empty [] — is SUPPORT_NOT_BYTES;
//     the old decoder read any array-like index by index (so [65] was 'A' and [] was '');
//   - a view of a detached buffer is SUPPORT_DETACHED_BYTES; the old decoder read its length as 0 and answered '';
//   - a value String() cannot convert (Object.create(null)) is SUPPORT_NOT_TEXT from encodeUtf8; it was a bare TypeError.
// A Uint8Array from another realm, and a Buffer, decode as their bytes, as before.
const support = require('../support/utf8.js');

/**
 * The text of `bytes` as UTF-8, with one leading BOM dropped; null where the bytes are not UTF-8.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
function decodeUtf8Fatal(bytes) {
  return support.decodeUtf8Fatal(bytes);
}

/**
 * The UTF-8 bytes of `text`, a lone surrogate written as U+FFFD.
 * @param {string} text
 * @returns {Uint8Array}
 */
function encodeUtf8(text) {
  return support.encodeUtf8(text);
}

module.exports = { decodeUtf8Fatal, encodeUtf8 };
