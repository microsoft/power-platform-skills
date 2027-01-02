'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/codec/inflate.js against Node's zlib: on every stream both must inflate to the same bytes and take up the same
// number of input bytes, or both must refuse it with the same words (zlib's own message, or "too large" for both).
//   - a differential fuzz of DEFLATE streams made by zlib at every level and strategy, then damaged (bits flipped, bytes
//     replaced, cut short, followed by other bytes) or replaced by random bytes that begin a fixed or dynamic block — under an
//     output limit at, under and over the stream's size; its generator is a seeded LCG, so every run is the same cases;
//   - streams made to defeat an inflater, one by one: a small one that inflates to a gigabyte, and Huffman code sets that
//     are over-subscribed, incomplete, empty or a lone one-bit code.
// The corpus of whole archives is tests/zip-read-codec.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { inflateRaw, InflateError } = require('../../../../../../plugins/model-apps/engine/codec/inflate.js');
const { lcg, stream, fixedBlock, dynamicBlock, storedBlock } = require('../helpers/archive-corpus.js');
const { NODE_CODEC: NODE_PROMOTION_CODEC } = require('../../../../../../plugins/model-apps/scripts/host/node/promotion-codec.js');

const viaZlib = (bytes, max) => {
  try {
    const { buffer, engine } = zlib.inflateRawSync(bytes, { maxOutputLength: max, info: true });
    return { ok: true, data: buffer, consumed: engine.bytesWritten };
  } catch (err) {
    return { ok: false, reason: err.code === 'ERR_BUFFER_TOO_LARGE' ? 'too large' : err.message };
  }
};
const viaPure = (bytes, max, granule) => {
  try {
    const { data, consumed } = inflateRaw(bytes, { maxOutput: max, granule });
    return { ok: true, data: Buffer.from(data.buffer, data.byteOffset, data.length), consumed };
  } catch (err) {
    if (!(err instanceof InflateError)) throw err;
    return { ok: false, reason: err.code === 'OUTPUT_LIMIT' ? 'too large' : err.message };
  }
};
const describe = (r) => (r.ok ? `${r.data.length} bytes, ${r.consumed} taken` : r.reason);
const same = (a, b) => a.ok === b.ok && (a.ok ? a.data.equals(b.data) && a.consumed === b.consumed : a.reason === b.reason);

// The promotion codec the vendored SDK is given (scripts/host/node/promotion-codec.js), and the one a host without zlib would give it.
const PURE_PROMOTION_CODEC = { inflateRaw: (input, maxOutputBytes) => inflateRaw(input, { maxOutput: Math.max(1, maxOutputBytes) }).data };
const promotionAnswer = (codec, input, max) => {
  try { return Buffer.from(codec.inflateRaw(input, max)).toString('base64'); } catch { return 'refused'; }
};

const CASES = 24000;

test(`pure inflate and zlib answer ${CASES} seeded random streams alike — valid, damaged and random`, () => {
  const rnd = lcg(20251);
  const strategies = [{ level: 1 }, { level: 6 }, { level: 9 }, { level: 0 }, { strategy: zlib.constants.Z_FIXED }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }, { strategy: zlib.constants.Z_RLE }];
  const sizes = [0, 1, 10, 100, 1000, 5000, 20000, 70000];
  const tally = {};
  for (let i = 0; i < CASES; i += 1) {
    const kind = rnd.int(5);
    const size = sizes[rnd.int(sizes.length)];
    const data = Buffer.alloc(size);
    for (let j = 0; j < size; j += 1) {
      data[j] = kind === 0 ? rnd.int(256) : kind === 1 ? 65 + rnd.int(3) : kind === 2 ? j % 7 : kind === 3 ? (rnd.int(10) ? data[Math.max(0, j - 1 - rnd.int(300))] : rnd.int(256)) : 0;
    }
    let bytes = zlib.deflateRawSync(data, strategies[rnd.int(strategies.length)]);
    const damage = rnd.int(8);
    if (damage === 1) { bytes = Buffer.from(bytes); for (let k = 1 + rnd.int(4); k > 0; k -= 1) bytes[rnd.int(bytes.length)] ^= 1 << rnd.int(8); }
    else if (damage === 2) bytes = bytes.subarray(0, rnd.int(bytes.length + 1));
    else if (damage === 3) bytes = Buffer.concat([bytes, rnd.bytes(1 + rnd.int(3))]);
    else if (damage === 4) { bytes = Buffer.from(bytes); bytes[rnd.int(bytes.length)] = rnd.int(256); }
    else if (damage >= 5) {
      // Random bytes, the first of which begins a final block of the type chosen: what reaches the code-length and table code.
      bytes = rnd.bytes(1 + rnd.int(60));
      bytes[0] = (bytes[0] & ~7) | (damage === 5 ? 0b101 : damage === 6 ? 0b011 : 0b001);
    }
    const max = rnd.int(3) === 0 ? Math.max(1, rnd.int(size + 2)) : size + 1 + rnd.int(20000);
    const expected = viaZlib(bytes, max);
    const actual = viaPure(bytes, max);
    assert.ok(same(expected, actual), `case ${i}: zlib ${describe(expected)}, pure ${describe(actual)} (limit ${max}, ${bytes.length} bytes: ${bytes.subarray(0, 64).toString('hex')})`);
    tally[expected.ok ? 'inflated' : expected.reason] = (tally[expected.ok ? 'inflated' : expected.reason] || 0) + 1;
    if (i % 4 === 0) assert.equal(promotionAnswer(PURE_PROMOTION_CODEC, bytes, max), promotionAnswer(NODE_PROMOTION_CODEC, bytes, max), `case ${i}: promotion codec`);
  }
  // The cases reach every answer zlib gives — so the agreement is not only on valid streams.
  for (const reason of ['inflated', 'too large', 'unexpected end of file', 'invalid block type', 'invalid stored block lengths', 'too many length or distance symbols',
    'invalid code lengths set', 'invalid bit length repeat', 'invalid code -- missing end-of-block', 'invalid literal/lengths set', 'invalid distances set',
    'invalid literal/length code', 'invalid distance code', 'invalid distance too far back']) {
    assert.ok(tally[reason] > 0, `no case was answered '${reason}': ${JSON.stringify(tally)}`);
  }
});

// A dynamic block in which a match of 258 bytes at distance 1 is the code 0 of both codes: after one literal, every zero bit
// pair is 258 more bytes, so 1 MiB of zeros inflates to about a gigabyte.
function gigabyteBomb() {
  const lit = new Array(286).fill(0);
  lit[97] = 2; lit[256] = 2; lit[285] = 1;
  const head = stream((w) => dynamicBlock(w, [97], { lit, dist: [1] }));
  return Buffer.concat([head, Buffer.alloc(1 << 20)]);
}

test('adversarial: a small stream that inflates to a gigabyte is refused at the limit, without building the output', () => {
  const bomb = gigabyteBomb();
  const before = process.memoryUsage().arrayBuffers;
  const started = process.hrtime.bigint();
  assert.equal(viaPure(bomb, 1 << 20).reason, 'too large');
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(viaZlib(bomb, 1 << 20).reason, 'too large');
  assert.ok(process.memoryUsage().arrayBuffers - before < 64 << 20, 'the output was not bounded');
  assert.ok(ms < 2000, `${ms} ms`);
});

test('adversarial: code sets that are over-subscribed, incomplete, empty or a lone one-bit code — zlib\u2019s answer for each', () => {
  const fullLit = Array.from({ length: 286 }, (_, s) => (s < 256 ? 9 : s === 256 ? 2 : s < 285 ? 7 : 5));
  const fullDist = Array.from({ length: 30 }, (_, s) => (s < 2 ? 4 : 5));
  const cases = {
    'over-subscribed literals': stream((w) => dynamicBlock(w, ['end'], { lit: fullLit.map((l, s) => (s === 0 ? 8 : l)) })),
    'incomplete literals': stream((w) => dynamicBlock(w, ['end'], { lit: fullLit.map((l, s) => (s === 285 ? 6 : l)) })),
    'incomplete distances': stream((w) => dynamicBlock(w, ['end'], { dist: fullDist.map((l, s) => (s === 29 ? 6 : l)) })),
    'no distance codes, none used': stream((w) => dynamicBlock(w, [0x61, 'end'], { dist: new Array(30).fill(0) })),
    'no distance codes, one used': stream((w) => dynamicBlock(w, [0x61, { dist: 0 }, 'end'], { dist: new Array(30).fill(0) })),
    'one one-bit distance code': stream((w) => dynamicBlock(w, [0x61, [5, 1], 'end'], { dist: [1] })),
    'a lone one-bit code-length code': stream((w) => dynamicBlock(w, [], { clens: [1, ...new Array(18).fill(0)], ops: [] })),
    'distance before any output': stream((w) => fixedBlock(w, [[3, 1], 'end'])),
    'distance 32768 after 32767 bytes': stream((w) => fixedBlock(w, [...new Array(32767).fill(0x62), [3, 32768], 'end'])),
    'stored length without its complement': stream((w) => storedBlock(w, Buffer.from('ab'), { nlen: 2 })),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const expected = viaZlib(bytes, 1 << 20);
    assert.ok(same(expected, viaPure(bytes, 1 << 20)), `${name}: zlib ${describe(expected)}, pure ${describe(viaPure(bytes, 1 << 20))}`);
  }
  assert.equal(viaPure(cases['over-subscribed literals'], 100).reason, 'invalid literal/lengths set');
  assert.equal(viaPure(cases['one one-bit distance code'], 100).data.toString(), 'aaaaaa');
  assert.equal(viaPure(cases['distance 32768 after 32767 bytes'], 1 << 20).reason, 'invalid distance too far back');
});

test('the output limit is reported in 16 KiB steps, as Node reports it — a different step gives other words', () => {
  // 20,000 bytes and then a code no stream may use: zlib meets the bad code inside the 16 KiB chunk that passes a limit of
  // 17,000, so Node says the code is invalid; under 16,384 it stops for room first and says the output is too large.
  const run = [0x41];
  for (let left = 19999; left > 0; left -= 258) run.push([Math.max(3, Math.min(258, left)), 1]);
  const bytes = stream((w) => fixedBlock(w, [...run, { code: 286 }]));
  for (const max of [100, 15000, 16383, 16384, 17000, 40000]) assert.ok(same(viaZlib(bytes, max), viaPure(bytes, max)), `limit ${max}`);
  assert.equal(viaPure(bytes, 17000).reason, 'invalid literal/length code');
  assert.equal(viaPure(bytes, 15000).reason, 'too large');
  // Without the 16 KiB steps the decoder stops as soon as it passes the limit: safe, but not Node's words.
  assert.equal(viaPure(bytes, 17000, 1).reason, 'too large');
});

test('inflateRaw: an output limit is required, and is a positive integer', () => {
  for (const maxOutput of [undefined, 0, -1, 1.5, Infinity]) assert.throws(() => inflateRaw(new Uint8Array([3, 0]), { maxOutput }), TypeError);
  assert.equal(inflateRaw(new Uint8Array([3, 0]), { maxOutput: 1 }).data.length, 0);
});
