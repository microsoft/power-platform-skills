'use strict';
// Name-based UUIDs, version 5 (RFC 9562 §5.5, https://www.rfc-editor.org/rfc/rfc9562#section-5.5), with no crypto API. The engine's create
// identities are these, and they must equal what scripts/lib/creates-identity.js computes today, so this follows it step for step:
//   - the namespace is a GUID in the 8-4-4-4-12 form, either case, nothing around it; its 16 bytes are its hex digits in order
//     (network byte order, as RFC 9562 §5.5 asks, not the mixed-endian layout of a .NET Guid's ToByteArray);
//   - the name is hashed as its UTF-8 bytes when it is text, or as its bytes when it is a Uint8Array;
//   - SHA-1 over namespace bytes then name bytes; the first 16 bytes; the version nibble set to 5 and the variant bits to 10;
//   - written as lower-case 8-4-4-4-12.
// Two cases differ from creates-identity.js, neither one it is called with: it reads only a Node Buffer as bytes (a plain Uint8Array
// would be String()-ed to '1,2,3' there), and it String()-s a name that is neither; here a Uint8Array is bytes and anything else is refused.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { isBytes, bytesView, bytesPrefix, concatBytes } = require('./bytes.js');
const { encodeUtf8 } = require('./utf8.js');
const { encodeHex, decodeHex } = require('./hex.js');
const { sha1Bytes } = require('./sha1.js');

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The 16 bytes of a GUID written 8-4-4-4-12 (either case), in the order its digits are written.
 * @param {string} guid
 * @returns {Uint8Array}
 */
function guidToBytes(guid) {
  if (typeof guid !== 'string' || !GUID_RE.test(guid)) throw supportError(SUPPORT_CODES.NOT_GUID, 'the value is not a GUID in the 8-4-4-4-12 form');
  return decodeHex(guid.replace(/-/g, ''));
}

/**
 * 16 bytes written as a lower-case 8-4-4-4-12 GUID.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToGuid(input) {
  if (bytesView(input, 'a GUID').length !== 16) throw supportError(SUPPORT_CODES.NOT_BYTES, 'a GUID is 16 bytes');
  const h = encodeHex(input);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * The version-5 UUID of `name` in `namespace`.
 * @param {string} namespace a GUID
 * @param {string|Uint8Array} name
 * @returns {string}
 */
function uuidV5(namespace, name) {
  const ns = guidToBytes(namespace);
  let nameBytes;
  if (typeof name === 'string') nameBytes = encodeUtf8(name);
  else if (isBytes(name)) nameBytes = name;
  else throw supportError(SUPPORT_CODES.NOT_TEXT, 'a UUID name is a string or a Uint8Array');
  const bytes = bytesPrefix(sha1Bytes(concatBytes([ns, nameBytes])), 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytesToGuid(bytes);
}

module.exports = { uuidV5, guidToBytes, bytesToGuid };
