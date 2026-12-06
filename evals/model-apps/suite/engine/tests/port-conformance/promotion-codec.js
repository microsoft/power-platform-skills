'use strict';
// Conformance cases for the `promotionCodec` port (engine/ports/promotion-codec.js), for any host.
//
//   registerPromotionCodecConformance(label, async () => ({ port }))

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPromotionCodec } = require('../../../../../../plugins/model-apps/engine/ports/promotion-codec.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// "hello hello hello hello" as a raw DEFLATE stream (fixed Huffman codes, one back-reference), as zlib.deflateRawSync writes it.
const HELLO = Uint8Array.of(0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40, 0x27, 0x01);
const HELLO_TEXT = 'hello hello hello hello';
// A fixed pseudo-random byte pattern and the SHA-256 of its base64 text, as Buffer#toString('base64') writes it (computed once with
// Node): sizes on both sides of a 12,288-byte chunk (engine/support/base64.js), a 64 KiB + 1 and a 1 MiB + 1 package, each
// ending in a different padding residue.
const pattern = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 2654435761) >>> 24);
const ENCODED = [
  [12287, 16384, 'bf6d4afb54be2a646fd95c3c980c2cb29ff600e2c1f24b3c4f81a5941dfb6c3c'],
  [12288, 16384, '6d2ab0aabb23bcc76c9441aa3b1d1b0eec6696e56059e1588f9054c239b782ef'],
  [12289, 16388, '9b950f54ce76df0d8a893dc078ea24614bc31df20c5547531c7affd0fe3482e3'],
  [65537, 87384, 'f4ee3fb3e46198f9facf5b5e0d551eacd2abac760ba5d88c6afb7749e0c49592'],
  [1048577, 1398104, '64a7f094c693b78d2f99275e6b8c870b6bde3ac643f5539a8278d5b2ebf92243'],
];

function registerPromotionCodecConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: promotionCodec: ${name}`, async () => body(await makeFixture()));

  run('the port has the contract\'s shape', async ({ port }) => {
    assert.deepEqual(checkPromotionCodec(port), []);
  });

  run('sha256 is synchronous, 64 lower-case hex digits of the bytes', async ({ port }) => {
    const digest = port.sha256(bytes('abc'));
    assert.equal(isThenable(digest), false);
    assert.equal(digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(port.sha256(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  run('inflateRaw is synchronous and gives the stream\'s bytes as a Uint8Array, within the bound and at it', async ({ port }) => {
    for (const bound of [HELLO_TEXT.length, 1024]) {
      const out = port.inflateRaw(HELLO, bound);
      assert.equal(isThenable(out), false);
      assert.equal(Object.prototype.toString.call(out), '[object Uint8Array]');
      assert.deepEqual([...out], [...bytes(HELLO_TEXT)]);
    }
  });

  run('encodeBase64 is synchronous padded standard base64 (RFC 4648 §10 vectors)', async ({ port }) => {
    const vectors = [['', ''], ['f', 'Zg=='], ['fo', 'Zm8='], ['foo', 'Zm9v'], ['foob', 'Zm9vYg=='], ['fooba', 'Zm9vYmE='], ['foobar', 'Zm9vYmFy'], ['\u00fb\u00ff\u00bf', '+/+/']];
    for (const [text, want] of vectors) {
      const out = port.encodeBase64(bytes(text));
      assert.equal(isThenable(out), false);
      assert.equal(out, want, JSON.stringify(text));
    }
  });

  run('encodeBase64 encodes exactly the view it is handed, at every size across its chunks', async ({ port }) => {
    for (const [n, length, digest] of ENCODED) {
      const text = port.encodeBase64(pattern(n));
      assert.equal(text.length, length, `${n} bytes`);
      assert.equal(sha256Hex(text), digest, `${n} bytes`);
    }
    const framed = new Uint8Array(12289 + 5);
    framed.set(pattern(12289), 3);
    assert.equal(sha256Hex(port.encodeBase64(framed.subarray(3, 3 + 12289))), ENCODED[2][2], 'a view at an offset into a larger buffer');
  });

  run('inflateRaw refuses a stream that inflates past the bound, a bound below 1 read as 1, and a stream that is not raw DEFLATE', async ({ port }) => {
    assert.throws(() => port.inflateRaw(HELLO, HELLO_TEXT.length - 1));
    assert.throws(() => port.inflateRaw(HELLO, 0));
    assert.throws(() => port.inflateRaw(bytes('PK not a deflate stream'), 1024));
  });
}

module.exports = { registerPromotionCodecConformance };
