'use strict';
// SHA-256 (FIPS 180-4, https://csrc.nist.gov/pubs/fips/180-4/upd1/final) in plain JavaScript, for a host with no crypto API: a bare V8 isolate has neither Node's
// `crypto` nor the web's SubtleCrypto (which is asynchronous, and the page preparation is not). The hashes a page preparation answers are the ones the Node path
// answers with `crypto.createHash('sha256')` (engine/support/hash.js) - an approval recorded against one is compared with the other - so this must be the same function,
// byte for byte: a string is hashed as its UTF-8 bytes, a lone surrogate as U+FFFD, exactly as Buffer.from(text, 'utf8') encodes it.
//
// A Uint8Array from any realm, any view of one and a Buffer are hashed as the bytes they hold (bytes.js bytesView): the brand is read
// from the internal slot, not with `instanceof`, which is false for another realm's arrays and once sent those through String(), so
// a vm context's [1, 2, 3] was hashed as the text '1,2,3'. Anything else is String()-ed and hashed as that text, as it always was:
// today's callers rely on it (a number or null hashed as its printed form), so that coercion stays exactly as it is: a Symbol is
// hashed as its printed form too, String(Symbol('x')) being 'Symbol(x)'. Only a value String() cannot convert at all
// (Object.create(null), a throwing toPrimitive), which threw a bare TypeError before, is now SUPPORT_NOT_TEXT (utf8.js encodeUtf8).
//
// The boundary with engine/support/hash.js, pinned by scripts/tests/hash-engine-parity.test.js: strings and Buffers hash the same as they
// always did there; a non-empty plain Uint8Array is its bytes in both (hash.js once hashed its printed form); every other typed array,
// a DataView and an ArrayBuffer are the text String() makes of them in both. A view whose bytes are gone (a detached buffer, or a
// resizable one shrunk past the view) is refused here (SUPPORT_DETACHED_BYTES) and hashed by hash.js as the empty message, and a value
// String() cannot convert is SUPPORT_NOT_TEXT here and a bare TypeError there.
const { isBytes, bytesView } = require('./bytes.js');
const { encodeUtf8 } = require('./utf8.js');
const { forEachBlock, readUint32 } = require('./hash-blocks.js');

const H0 = Object.freeze([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

const K = Uint32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
);

/**
 * The SHA-256 of `data` as lower-case hex: a string is hashed as UTF-8, a Uint8Array as its bytes.
 * @param {string|Uint8Array} data
 * @returns {string}
 */
function sha256Hex(data) {
  const { view, length } = bytesView(isBytes(data) ? data : encodeUtf8(data), 'the message');
  // Filled and read by index, not with Uint32Array.of, destructuring or for...of, which look up typed-array methods when they run (bytes.js).
  const h = new Uint32Array(8);
  for (let i = 0; i < 8; i += 1) h[i] = H0[i];
  const w = new Uint32Array(64);
  forEachBlock(view, length, (source, block) => {
    for (let t = 0; t < 16; t += 1) w[t] = readUint32(source, block + t * 4);
    for (let t = 16; t < 64; t += 1) {
      const a = w[t - 15];
      const b = w[t - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];
    for (let t = 0; t < 64; t += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  });
  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += h[i].toString(16).padStart(8, '0');
  return hex;
}

module.exports = { sha256Hex };
