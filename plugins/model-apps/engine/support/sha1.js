'use strict';
// SHA-1 (FIPS 180-4 section 6.1, https://csrc.nist.gov/pubs/fips/180-4/upd1/final) in plain JavaScript, for the name-based UUIDs of stable
// creates (version 5, RFC 9562 section 5.5, https://www.rfc-editor.org/rfc/rfc9562.html#name-uuid-version-5). A bare V8 isolate has no
// crypto API, and those ids must be the ones Node's `crypto.createHash('sha1')` made before the identity module moved here: a row
// created under an id from one is looked up under an id from the other. SHA-1 here is a naming hash, never authentication.
//
// Its inputs are bytes only (bytes.js bytesView: a Uint8Array of any realm, or a Buffer); a caller encodes text itself (utf8.js),
// so the one rule for text - a lone surrogate as U+FFFD, as Buffer.from(text, 'utf8') encodes it - lives in one place.
const { bytesView } = require('./bytes.js');
const { forEachBlock, readUint32, writeUint32 } = require('./hash-blocks.js');

const H0 = Object.freeze([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);

/**
 * The 20-byte SHA-1 digest of `bytes`.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
function sha1Bytes(bytes) {
  const { view, length } = bytesView(bytes, 'the message');
  // Filled and read by index, not with typed-array methods, which look up their prototype when they run (bytes.js).
  const h = new Uint32Array(5);
  for (let i = 0; i < 5; i += 1) h[i] = H0[i];
  const w = new Uint32Array(80);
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

module.exports = { sha1Bytes };
