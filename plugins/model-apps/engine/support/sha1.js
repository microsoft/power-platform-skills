'use strict';
// SHA-1 (FIPS 180-4 §6.1, https://csrc.nist.gov/pubs/fips/180-4/upd1/final) in plain JavaScript, for a host with no crypto API. It is
// here for one use: the name-based UUID (RFC 9562 §5.5, uuid5.js), which is defined over SHA-1 and must equal what
// crypto.createHash('sha1') gives the Node path today. SHA-1 is broken for collision resistance, so nothing may use it to decide whether
// two contents are the same; use sha256.js for that.
//
// A string is hashed as its UTF-8 bytes (a lone surrogate as U+FFFD, as Buffer.from(text, 'utf8') encodes it); a Uint8Array from any
// realm as its bytes; anything else is refused rather than String()-ed, so an array or a number is never hashed as its printed form.

const { SUPPORT_CODES, supportError } = require('./errors.js');
const { isBytes, bytesView } = require('./bytes.js');
const { encodeUtf8 } = require('./utf8.js');
const { encodeHex } = require('./hex.js');
const { forEachBlock, readUint32, writeUint32 } = require('./hash-blocks.js');

const H0 = Object.freeze([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);

function messageBytes(data) {
  if (typeof data === 'string') return bytesView(encodeUtf8(data), 'the message');
  if (isBytes(data)) return bytesView(data, 'the message');
  throw supportError(SUPPORT_CODES.NOT_BYTES, 'SHA-1 takes a string or a Uint8Array');
}

/**
 * The 20-byte SHA-1 digest of `data`.
 * @param {string|Uint8Array} data
 * @returns {Uint8Array}
 */
function sha1Bytes(data) {
  // Filled and read by index, not with Uint32Array.of or destructuring, which look up typed-array methods when they run (bytes.js).
  const h = new Uint32Array(5);
  for (let i = 0; i < 5; i += 1) h[i] = H0[i];
  const w = new Uint32Array(80);
  const { view, length } = messageBytes(data);
  forEachBlock(view, length, (source, block) => {
    for (let t = 0; t < 16; t += 1) w[t] = readUint32(source, block + t * 4);
    for (let t = 16; t < 80; t += 1) {
      const x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16];
      w[t] = (x << 1) | (x >>> 31);
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    for (let t = 0; t < 80; t += 1) {
      let f;
      let k;
      if (t < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (t < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (t < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[t]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
  });
  const out = new Uint8Array(20);
  for (let i = 0; i < 5; i += 1) writeUint32(out, i * 4, h[i]);
  return out;
}

/**
 * The SHA-1 digest of `data` as lower-case hex.
 * @param {string|Uint8Array} data
 * @returns {string}
 */
function sha1Hex(data) {
  return encodeHex(sha1Bytes(data));
}

module.exports = { sha1Bytes, sha1Hex };
