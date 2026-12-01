'use strict';
// Conformance cases for the `promotionCodec` port (engine/ports/promotion-codec.js), for any host.
//
//   registerPromotionCodecConformance(label, async () => ({ port }))

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPromotionCodec } = require('../../ports/promotion-codec.js');

const isThenable = (value) => value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// "hello hello hello hello" as a raw DEFLATE stream (fixed Huffman codes, one back-reference), as zlib.deflateRawSync writes it.
const HELLO = Uint8Array.of(0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40, 0x27, 0x01);
const HELLO_TEXT = 'hello hello hello hello';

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

  run('inflateRaw refuses a stream that inflates past the bound, a bound below 1 read as 1, and a stream that is not raw DEFLATE', async ({ port }) => {
    assert.throws(() => port.inflateRaw(HELLO, HELLO_TEXT.length - 1));
    assert.throws(() => port.inflateRaw(HELLO, 0));
    assert.throws(() => port.inflateRaw(bytes('PK not a deflate stream'), 1024));
  });
}

module.exports = { registerPromotionCodecConformance };
