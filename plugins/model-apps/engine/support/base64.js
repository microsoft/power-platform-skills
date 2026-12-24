'use strict';
// Base64 and base64url (RFC 4648 section 4 and section 5) with no Buffer. https://www.rfc-editor.org/rfc/rfc4648
//
// Encoding is Buffer#toString: 'base64' padded, 'base64url' unpadded; `{ pad }` gives the other form of either.
//
// decodeBase64 and decodeBase64Url read a text as Buffer.from(text, 'base64' | 'base64url') read it when the callers that decode that
// way (sdk-build.js, web-resource-reconcile.js, features/pages/manifest.js, the token claims read) moved off Buffer, quirks included, so
// they see the same bytes on every Node. Node's decoder (src/base64-inl.h) is forgiving, and the two names behave the same:
//   - both alphabets are read by both: '+' and '-' are 62, '/' and '_' are 63;
//   - any other character is skipped ('Q U\nJD' is 'QUJD');
//   - the first '=' ends the decode, wherever it is ('QU=JD' is 'QU');
//   - a trailing group of two or three characters gives one or two bytes, its spare bits ignored; a lone trailing character gives none;
//   - a UTF-16 code unit above 0xFF is read by its low byte ('\u0141' reads as 'A', '\u013d' as '='). Node 22.24.0's Buffer.from no
//     longer reads such a unit this way; these decoders keep the one reading on every Node.
//
// decodeBase64Strict is for a caller that must refuse what Node would read leniently. The one such caller today (translation-labels.js,
// the export's file) accepts a text whose length is a multiple of four matching /^[A-Za-z0-9+/]*={0,2}$/, so that is exactly what this
// accepts, and it answers Buffer's bytes for it. "Strict" means that syntax check and nothing more: it says nothing about canonical
// content. Spare bits that are not zero are accepted, as that caller accepts them, so 'QR==' and 'QQ==' are both [0x41] and two texts
// can decode to the same bytes; and the empty text '' passes and is zero bytes, where that caller refuses an empty file with its own guard
// before it decodes ("the answer holds no ExportTranslationFile"), a guard this helper does not replace. Anything else answers null. No
// caller needs a strict base64url decode, so there is none.
//
// Every decode answers a new array of its own ArrayBuffer, exactly its length. Canonical text - the base64 Buffer and a Dataverse
// answer write, padded or not - is decoded into one array allocated at that length and nothing more; see canonicalLength below.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { bytesView, bytesPrefix } = require('./bytes.js');

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const EQUALS = 0x3d;

function requireText(text) {
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'base64 text must be a string');
  return text;
}

function padOption(options, fallback) {
  const pad = options && options.pad !== undefined ? options.pad : fallback;
  if (typeof pad !== 'boolean') throw supportError(SUPPORT_CODES.BAD_OPTION, 'pad must be true or false');
  return pad;
}

// The 6-bit value of one character, or -1; `c` is already the low byte of the code unit.
function sextet(c) {
  if (c >= 0x41 && c <= 0x5a) return c - 0x41;
  if (c >= 0x61 && c <= 0x7a) return c - 0x47;
  if (c >= 0x30 && c <= 0x39) return c + 4;
  if (c === 0x2b || c === 0x2d) return 62;
  if (c === 0x2f || c === 0x5f) return 63;
  return -1;
}

// The text is built a bounded chunk at a time: CHUNK input bytes become one string of character codes (String.fromCharCode over a
// fixed work array), appended to the result. Memory is the output and one chunk's work area, whatever the input's size. Building a
// string per three bytes and joining them at the end held about seventeen times the input on the heap (a solution package is
// megabytes). CHUNK is a multiple of three, so only the last chunk can end in a partial group, and its codes stay well under any
// engine's argument limit for fromCharCode.apply. The work area is a plain Array, never a typed array: a helper consults no
// typed-array prototype member once loaded (support-byte-inputs.test.js), and apply reads an array's own length.
const CHUNK = 3 * 4096;

function encode(input, alphabet, pad) {
  const { view: bytes, length } = bytesView(input, 'the bytes to encode');
  const codes = Array.from(alphabet, (c) => c.charCodeAt(0));
  const work = [];
  let text = '';
  for (let from = 0; from < length; from += CHUNK) {
    const to = Math.min(length, from + CHUNK);
    let n = 0;
    let i = from;
    for (; i + 2 < to; i += 3) {
      const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      work[n++] = codes[v >> 18];
      work[n++] = codes[(v >> 12) & 63];
      work[n++] = codes[(v >> 6) & 63];
      work[n++] = codes[v & 63];
    }
    const rest = to - i;
    if (rest === 1) {
      const v = bytes[i] << 16;
      work[n++] = codes[v >> 18];
      work[n++] = codes[(v >> 12) & 63];
      if (pad) { work[n++] = EQUALS; work[n++] = EQUALS; }
    } else if (rest === 2) {
      const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
      work[n++] = codes[v >> 18];
      work[n++] = codes[(v >> 12) & 63];
      work[n++] = codes[(v >> 6) & 63];
      if (pad) work[n++] = EQUALS;
    }
    work.length = n;
    text += String.fromCharCode.apply(null, work);
  }
  return text;
}

// The byte count of `text` if every character before its trailing '='s is in the alphabet: a group of four gives three bytes, a
// trailing two or three give one or two, a lone trailing one gives none (floor(3m/4) of m characters). It is never less than what
// the decode writes: the decode reads only characters before the first '=', so at most the m before the trailing ones, and each
// skipped character only lowers the count. Canonical text (what Buffer#toString and a Dataverse answer write, padded or not)
// decodes to exactly this many bytes, so its answer is allocated once, at its size. A web resource's published content is tens of
// MiB of such text, and the copy an upper-bound buffer needed was one more resource-sized array alive while the content compares.
function canonicalLength(text) {
  let end = text.length;
  while (end > 0 && (text.charCodeAt(end - 1) & 0xff) === EQUALS) end -= 1;
  return Math.floor((end * 3) / 4);
}

// Node's forgiving decode (the rules above), shared by both names. The answer is a new array of its own ArrayBuffer of exactly its
// length, whichever branch made it: the decoder's own array when the text was canonical (no other reference to it exists), else a
// copy of its first `n` bytes (text with a skipped character or an '=' before its end, which wrote fewer than canonicalLength).
function decodeLenient(text) {
  requireText(text);
  const size = canonicalLength(text);
  const out = new Uint8Array(size);
  let n = 0;
  let group = 0;
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i) & 0xff;
    if (c === EQUALS) break;
    const v = sextet(c);
    if (v < 0) continue;
    group = (group << 6) | v;
    count += 1;
    if (count === 4) {
      out[n++] = group >> 16;
      out[n++] = (group >> 8) & 0xff;
      out[n++] = group & 0xff;
      group = 0;
      count = 0;
    }
  }
  if (count === 2) {
    out[n++] = group >> 4;
  } else if (count === 3) {
    out[n++] = group >> 10;
    out[n++] = (group >> 2) & 0xff;
  }
  return n === size ? out : bytesPrefix(out, n);
}

/**
 * `bytes` as base64 (Buffer#toString('base64')), padded unless `{ pad: false }`.
 * @param {Uint8Array} bytes
 * @param {{ pad?: boolean }} [options]
 * @returns {string}
 */
function encodeBase64(bytes, options) {
  return encode(bytes, STANDARD, padOption(options, true));
}

/**
 * `bytes` as base64url (Buffer#toString('base64url')), unpadded unless `{ pad: true }`.
 * @param {Uint8Array} bytes
 * @param {{ pad?: boolean }} [options]
 * @returns {string}
 */
function encodeBase64Url(bytes, options) {
  return encode(bytes, URL_SAFE, padOption(options, false));
}

/**
 * The bytes of `text` read by Node's lenient base64 rules above.
 * @param {string} text
 * @returns {Uint8Array}
 */
function decodeBase64(text) {
  return decodeLenient(text);
}

/**
 * The bytes of `text` read by the same lenient rules as decodeBase64.
 * @param {string} text
 * @returns {Uint8Array}
 */
function decodeBase64Url(text) {
  return decodeLenient(text);
}

/**
 * The bytes of `text` if it is padded standard base64 as translation-labels.js checks it; null otherwise.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function decodeBase64Strict(text) {
  requireText(text);
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  return decodeLenient(text);
}

module.exports = { encodeBase64, encodeBase64Url, decodeBase64, decodeBase64Url, decodeBase64Strict };
