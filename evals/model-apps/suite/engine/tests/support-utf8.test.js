'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/utf8.js against Node, mode by mode. Today's callers need three decodes, and each mode is checked against the
// exact Node call it stands for:
//   FATAL_KEEP_BOM   new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })   scripts/host/genpage-sdk.js, configuration-create-state.js
//   FATAL_STRIP_BOM  new TextDecoder('utf-8', { fatal: true })                    engine/features/pages/content.js (decodeUtf8Fatal)
//   REPLACE          Buffer#toString('utf8'), which keeps a BOM                   pages/manifest.js, the SDK's Node storage (readFile 'utf8')
// and encoding is Buffer.from(text, 'utf8') (a lone surrogate written as U+FFFD), or, in a fatal mode, a refusal where
// page-content.js refuses a page whose text is not well formed (String#isWellFormed).

const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, int, nearUtf8Bytes, randomBytes, randomText, corpusBytes, CORPUS, bareSupport } = require('./helpers/support-corpus.js');
const utf8 = require('../../../../../plugins/model-apps/engine/support/utf8.js');

const { UTF8_MODES, decodeUtf8, decodeUtf8Fatal, encodeUtf8, utf8ByteLength, wellFormedText } = utf8;

const fatalOrNull = (options) => (bytes) => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ...options }).decode(bytes);
  } catch {
    return null;
  }
};
const NODE = {
  [UTF8_MODES.FATAL_KEEP_BOM]: fatalOrNull({ ignoreBOM: true }),
  [UTF8_MODES.FATAL_STRIP_BOM]: fatalOrNull({}),
  [UTF8_MODES.REPLACE]: (bytes) => Buffer.from(bytes).toString('utf8'),
};

function byteSamples() {
  const next = seeded(201);
  const out = corpusBytes();
  for (let i = 0; i < 3000; i += 1) out.push(nearUtf8Bytes(next, int(next, 24)));
  for (let i = 0; i < 300; i += 1) out.push(randomBytes(next, int(next, 64)));
  for (const text of CORPUS.texts) out.push(Buffer.from(text, 'utf8'), Buffer.from(`\ufeff${text}`, 'utf8'));
  return out;
}

test('the three named modes are the three decodes Node gives today\'s callers', () => {
  assert.deepEqual(Object.values(UTF8_MODES).sort(), ['fatal-keep-bom', 'fatal-strip-bom', 'replace']);
  assert.ok(Object.isFrozen(UTF8_MODES));
  for (const bytes of byteSamples()) {
    for (const mode of Object.values(UTF8_MODES)) assert.equal(decodeUtf8(bytes, mode), NODE[mode](bytes), `${mode} bytes ${[...bytes]}`);
    // Buffer#toString and a replacing TextDecoder that keeps the mark agree; REPLACE is both.
    assert.equal(decodeUtf8(bytes, UTF8_MODES.REPLACE), new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
  }
  const long = Buffer.from('é漢😀\ufeff'.repeat(40000), 'utf8');
  for (const mode of Object.values(UTF8_MODES)) assert.equal(decodeUtf8(long, mode), NODE[mode](long), `${mode}: a text longer than one chunk`);
  const longBad = Buffer.concat([long, Buffer.from([0xff]), long]);
  assert.equal(decodeUtf8(longBad, UTF8_MODES.REPLACE), NODE[UTF8_MODES.REPLACE](longBad));
  assert.equal(decodeUtf8(longBad, UTF8_MODES.FATAL_KEEP_BOM), null);
});

test('decodeUtf8Fatal is unchanged: the fatal decode that drops one leading BOM, the one page-content.js uses', () => {
  for (const bytes of byteSamples()) assert.equal(decodeUtf8Fatal(bytes), NODE[UTF8_MODES.FATAL_STRIP_BOM](bytes));
  assert.equal(decodeUtf8Fatal(Uint8Array.of(0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x41)), '\ufeffA', 'one mark dropped, the second kept');
});

test('encoding writes a lone surrogate as U+FFFD, as Buffer.from does, and a fatal mode refuses it as page-content.js does', () => {
  const next = seeded(202);
  const texts = [...CORPUS.texts];
  for (let i = 0; i < 300; i += 1) texts.push(randomText(next, int(next, 200)));
  for (const text of texts) {
    const node = Buffer.from(text, 'utf8');
    assert.deepEqual(Buffer.from(encodeUtf8(text)), node);
    assert.deepEqual(Buffer.from(encodeUtf8(text, UTF8_MODES.REPLACE)), node);
    assert.deepEqual(Buffer.from(new TextEncoder().encode(text)), node);
    assert.equal(utf8ByteLength(text), Buffer.byteLength(text, 'utf8'));
    assert.equal(wellFormedText(text), node.toString('utf8'));
    assert.equal(wellFormedText(text), text.toWellFormed());
    for (const mode of [UTF8_MODES.FATAL_KEEP_BOM, UTF8_MODES.FATAL_STRIP_BOM]) {
      const strict = encodeUtf8(text, mode);
      if (text.isWellFormed()) assert.deepEqual(Buffer.from(strict), node);
      else assert.equal(strict, null, `${mode} refuses ${JSON.stringify(text)}`);
    }
  }
  // Encoding never adds or drops a mark: a fatal-strip decode of an encoded leading BOM loses it, which is why the mode is named.
  assert.deepEqual([...encodeUtf8('\ufeffA', UTF8_MODES.FATAL_STRIP_BOM)], [0xef, 0xbb, 0xbf, 0x41]);
});

test('an unknown mode and a value that is not bytes are refused with a code', () => {
  assert.throws(() => decodeUtf8(Uint8Array.of(0x41)), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => decodeUtf8(Uint8Array.of(0x41), 'fatal'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => encodeUtf8('a', 'strict'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => decodeUtf8('A', UTF8_MODES.REPLACE), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => decodeUtf8([0x41], UTF8_MODES.REPLACE), { code: 'SUPPORT_NOT_BYTES' });
});

test('the UTF-8 helpers run in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('utf8');
  const bytes = module.encodeUtf8('é\ud800😀');
  assert.deepEqual([...bytes], [...Buffer.from('é\ud800😀', 'utf8')]);
  assert.equal(module.decodeUtf8(bytes, 'replace'), 'é\ufffd😀');
  assert.equal(module.decodeUtf8(Uint8Array.of(0xef, 0xbb, 0xbf, 0xff), 'fatal-keep-bom'), null);
  assert.equal(module.decodeUtf8(Uint8Array.of(0xef, 0xbb, 0xbf, 0x41), 'fatal-keep-bom'), '\ufeffA');
  assert.equal(module.decodeUtf8Fatal(Uint8Array.of(0xef, 0xbb, 0xbf, 0x41)), 'A');
});

test('engine/pages/utf8.js keeps exactly its old surface: two names, and a second argument that changes nothing', () => {
  const old = require('../../../../../plugins/model-apps/engine/pages/utf8.js');
  assert.deepEqual(Object.keys(old), ['decodeUtf8Fatal', 'encodeUtf8']);
  for (const mode of [undefined, UTF8_MODES.FATAL_KEEP_BOM, UTF8_MODES.FATAL_STRIP_BOM, 'not a mode']) {
    assert.deepEqual([...old.encodeUtf8('\ud800', mode)], [0xef, 0xbf, 0xbd], `encodeUtf8 with ${mode}`);
    assert.equal(old.decodeUtf8Fatal(Uint8Array.of(0xef, 0xbb, 0xbf, 0x41), mode), 'A', `decodeUtf8Fatal with ${mode}`);
    assert.equal(old.decodeUtf8Fatal(Uint8Array.of(0xff), mode), null);
  }
  assert.deepEqual([...old.encodeUtf8(12)], [0x31, 0x32], 'a non-string is String()-ed, as it was');
  // The differences the header lists: what the old decoder read as an array-like, or answered '' for, is a coded refusal now.
  const whole = new ArrayBuffer(2);
  const detached = new Uint8Array(whole);
  structuredClone(whole, { transfer: [whole] });
  for (const input of [[], [65], { length: 0 }]) assert.throws(() => old.decodeUtf8Fatal(input), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => old.decodeUtf8Fatal(detached), { code: 'SUPPORT_DETACHED_BYTES' });
  assert.throws(() => old.encodeUtf8(Object.create(null)), { code: 'SUPPORT_NOT_TEXT' });
});
