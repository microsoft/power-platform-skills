'use strict';
// Hex text and bytes with no Buffer. encodeHex is Buffer#toString('hex') (lower case). decodeHex reads a text as Buffer.from(text, 'hex')
// read it when the callers that decode hex (the identity GUID, the approval nonce) moved off Buffer, so they see the same bytes on every Node:
//   - digits are read in pairs from the start, either case; the first pair holding a character that is not a hex digit ends the
//     decode, and a trailing odd digit is dropped ('41g2' -> [0x41], '414' -> [0x41]);
//   - a UTF-16 code unit above 0xFF is read by its low byte, as Node's decoder read a two-byte string ('\u0141' reads as 'A').
//     Node 22.24.0's Buffer.from no longer does; this decoder keeps the one reading on every Node.
// decodeHexStrict answers null for anything that is not an even number of hex digits, for a caller that must not guess.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { bytesView, bytesPrefix } = require('./bytes.js');

const DIGITS = '0123456789abcdef';

function requireText(text) {
  if (typeof text !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, 'hex text must be a string');
  return text;
}

// The value of one hex digit, or -1; `unit` is a UTF-16 code unit, taken by its low byte as Node takes it.
function digitValue(unit) {
  const c = unit & 0xff;
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  return -1;
}

/**
 * `bytes` as lower-case hex (Buffer#toString('hex')).
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function encodeHex(input) {
  const { view: bytes, length } = bytesView(input, 'the bytes to encode');
  const parts = new Array(length);
  for (let i = 0; i < length; i += 1) parts[i] = DIGITS[bytes[i] >> 4] + DIGITS[bytes[i] & 15];
  return parts.join('');
}

/**
 * The bytes of `text` read by the lenient hex rules above.
 * @param {string} text
 * @returns {Uint8Array}
 */
function decodeHex(text) {
  requireText(text);
  const size = text.length >> 1;
  const out = new Uint8Array(size);
  let n = 0;
  for (; n < size; n += 1) {
    const hi = digitValue(text.charCodeAt(2 * n));
    const lo = digitValue(text.charCodeAt(2 * n + 1));
    if (hi < 0 || lo < 0) break;
    out[n] = (hi << 4) | lo;
  }
  return n === size ? out : bytesPrefix(out, n);
}

/**
 * The bytes of `text` if it is an even number of hex digits (either case); null otherwise.
 * @param {string} text
 * @returns {Uint8Array|null}
 */
function decodeHexStrict(text) {
  requireText(text);
  return /^(?:[0-9a-fA-F]{2})*$/.test(text) ? decodeHex(text) : null;
}

module.exports = { encodeHex, decodeHex, decodeHexStrict };
