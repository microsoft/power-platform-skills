'use strict';
// The message padding SHA-1 and SHA-256 share (FIPS 180-4 section 5.1.1, https://csrc.nist.gov/pubs/fips/180-4/upd1/final): the message, a
// 1 bit, zeros to 56 bytes modulo 64, then the message length in bits as a 64-bit big-endian number, walked as 64-byte blocks.
//
// The full blocks are read where the message lies and only the last one or two blocks are built, so a hash allocates 128 bytes at
// most whatever the message's size. The helpers used to copy the whole message into one padded array sized with
// ((length + 9 + 63) >> 6) << 6, a signed 32-bit expression that turns negative from 2,147,483,576 bytes on, so a message that large
// threw a RangeError. Every size here is plain Number arithmetic, exact for any safe-integer length, and the bit length is written as
// two 32-bit halves computed without multiplying the length by 8 (which would round above 2^50 bytes).

const { SUPPORT_CODES, supportError } = require('./errors.js');

// 2^29: a length in bytes is (high * 2^29 + low) bytes, so its length in bits is high * 2^32 + low * 8, two exact 32-bit halves.
const BYTES_PER_HIGH_WORD = 0x20000000;

function writeUint32(bytes, at, value) {
  bytes[at] = value >>> 24;
  bytes[at + 1] = (value >>> 16) & 0xff;
  bytes[at + 2] = (value >>> 8) & 0xff;
  bytes[at + 3] = value & 0xff;
}

/**
 * The padding of a `length`-byte message: how many of its bytes are whole blocks, and the one or two final blocks (64 or 128
 * bytes) with the 1 bit, the zeros and the bit length already written; the message's last `length % 64` bytes go at their start.
 * @param {number} length a non-negative safe integer
 * @returns {{ fullBytes: number, tail: Uint8Array, tailLength: number }}
 */
function paddingTail(length) {
  if (!Number.isSafeInteger(length) || length < 0) throw supportError(SUPPORT_CODES.BAD_OPTION, 'a message length is a non-negative safe integer');
  const rest = length % 64;
  const tailLength = rest < 56 ? 64 : 128;
  const tail = new Uint8Array(tailLength);
  tail[rest] = 0x80;
  writeUint32(tail, tailLength - 8, Math.floor(length / BYTES_PER_HIGH_WORD));
  writeUint32(tail, tailLength - 4, (length % BYTES_PER_HIGH_WORD) * 8);
  return { fullBytes: length - rest, tail, tailLength };
}

/**
 * Calls `compress(source, at)` for each 64-byte block of the padded `bytes`, in order: the message's own whole blocks, then the tail.
 * The message's last bytes (fewer than 64) are copied into the tail by index, so no typed-array method is looked up (bytes.js).
 * @param {Uint8Array} bytes this realm's plain Uint8Array (bytes.js bytesView)
 * @param {number} length how many bytes it holds, as bytesView read it
 * @param {(source: Uint8Array, at: number) => void} compress
 */
function forEachBlock(bytes, length, compress) {
  const { fullBytes, tail, tailLength } = paddingTail(length);
  for (let at = 0; at < fullBytes; at += 64) compress(bytes, at);
  for (let i = fullBytes; i < length; i += 1) tail[i - fullBytes] = bytes[i];
  for (let at = 0; at < tailLength; at += 64) compress(tail, at);
}

/**
 * The 32-bit big-endian word at `at` of `bytes`.
 * @param {Uint8Array} bytes
 * @param {number} at
 * @returns {number}
 */
function readUint32(bytes, at) {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

module.exports = { paddingTail, forEachBlock, readUint32, writeUint32 };
