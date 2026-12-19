'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/base64.js and hex.js against Buffer. Encoding is Buffer#toString('base64' | 'base64url' | 'hex'). Decoding comes
// in two kinds:
//   - lenient: Buffer.from(text, 'base64' | 'base64url' | 'hex') as Node read it when the callers moved off Buffer (sdk-build.js,
//     web-resource-reconcile.js, pages/manifest.js, the token claims read, the identity GUID and the approval nonce), quirks
//     included, so they see the same bytes on every Node. The quirks are sampled hard below: characters outside the alphabet
//     skipped (base64) or ending the decode (hex), '=' ending it, both alphabets taken by both base64 names, a trailing partial
//     group dropped, and a UTF-16 code unit above 0xFF read by its low byte.
//     That last quirk is the engine's on every Node but no longer Buffer's on every Node: Node 22.24.0's Buffer.from does not read
//     such a unit by its low byte (Buffer.from('\u0141\u0141', 'hex') is empty there, [0xaa] on 22.23.5 and 26.13.0). So a text is compared
//     with live Buffer only through lowBytes below, which is the text itself when every unit is at most 0xFF and otherwise the
//     text with each unit replaced by its low byte - read the same way by every Node - and the named samples pin the decoder's
//     answer for such units as literal bytes.
//   - strict: decodeBase64Strict is the one check a caller makes today (translation-labels.js: a length that is a multiple of
//     four and /^[A-Za-z0-9+/]*={0,2}$/), so it answers null for anything that check refuses and Buffer's bytes otherwise;
//     decodeHexStrict answers null unless the text is an even number of hex digits. Neither accepts a unit above 0x7F.

const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, int, randomBytes, corpusBytes, CORPUS, bareSupport } = require('./helpers/support-corpus.js');
const { encodeBase64, encodeBase64Url, decodeBase64, decodeBase64Url, decodeBase64Strict } = require('../../../../../plugins/model-apps/engine/support/base64.js');
const { encodeHex, decodeHex, decodeHexStrict } = require('../../../../../plugins/model-apps/engine/support/hex.js');

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
// Characters a lenient decode has to step over or stop at: padding, whitespace, other ASCII, Latin-1 above 0x7F, and code units
// above 0xFF whose low byte is (U+0141 'Ł' → 0x41 'A', U+012B → '+') or is not (U+0100 → 0x00) in the alphabet.
const NOISE = ['=', ' ', '\n', '\r', '\t', '.', '*', '#', '%', '\u0000', '\u007f', '\u0080', '\u00c1', '\u00ff', '\u0141', '\u012b', '\u012f', '\u013d', '\u0100', '\u2014', '\ufeff', '\ud83d'];

function noisy(next, valid, length, noiseRate) {
  let s = '';
  for (let i = 0; i < length; i += 1) s += next() < noiseRate ? NOISE[int(next, NOISE.length)] : valid[int(next, valid.length)];
  return s;
}

// `text` with every UTF-16 code unit replaced by its low byte ('\u0141' -> 'A', '\u013d' -> '='): the text the decoders read. Its
// units are all at most 0xFF, which every Node's Buffer.from reads the same way; a text that is already so is returned unchanged.
const lowBytes = (text) => text.replace(/[\u0100-\uffff]/g, (c) => String.fromCharCode(c.charCodeAt(0) & 0xff));
const aboveLatin1 = (text) => /[\u0100-\uffff]/.test(text);

function byteSamples(seed) {
  const next = seeded(seed);
  const out = corpusBytes();
  for (const length of CORPUS.hashLengths) out.push(randomBytes(next, length));
  for (let i = 0; i < 2000; i += 1) out.push(randomBytes(next, int(next, 70)));
  return out;
}

function textSamples(seed, alphabets) {
  const next = seeded(seed);
  const out = ['', '=', '==', '===', '====', 'Q', 'QQ', 'QQ=', 'QQ==', 'QR==', 'QUJ', 'QUJ=', 'QUJD', 'QU=JD', '=QUJD', 'QQ==QQ==', 'Q===', 'QUJDRA===', '-_-_', '+/+/', '-/+_'];
  for (let i = 0; i < 12000; i += 1) {
    const valid = alphabets[i % alphabets.length];
    out.push(noisy(next, valid, int(next, 40), [0, 0.02, 0.1, 0.4][i % 4]));
  }
  // Long inputs, where a vectorised decoder takes a fast path and falls back on the first character it does not expect.
  for (let i = 0; i < 400; i += 1) {
    const valid = alphabets[i % alphabets.length];
    out.push(noisy(next, valid, 60 + int(next, 2000), [0, 0.0005, 0.005, 0.05][i % 4]));
    out.push(Buffer.from(randomBytes(next, int(next, 1500))).toString(i % 2 ? 'base64' : 'base64url'));
  }
  return out;
}

test('encoding answers what Buffer#toString does, with and without padding', () => {
  for (const bytes of byteSamples(301)) {
    const buf = Buffer.from(bytes);
    assert.equal(encodeBase64(bytes), buf.toString('base64'));
    assert.equal(encodeBase64(bytes, { pad: false }), buf.toString('base64').replace(/=+$/, ''));
    assert.equal(encodeBase64Url(bytes), buf.toString('base64url'));
    assert.equal(encodeBase64Url(bytes, { pad: true }), buf.toString('base64url') + '='.repeat((4 - (buf.toString('base64url').length % 4)) % 4));
    assert.equal(encodeHex(bytes), buf.toString('hex'));
  }
});

test('the lenient base64 decodes answer what Buffer.from does for the text\'s low bytes, byte for byte, on every input', () => {
  let above = 0;
  for (const text of textSamples(302, [B64, URL64, B64 + URL64])) {
    const read = lowBytes(text);
    if (read !== text) above += 1;
    assert.deepEqual(Buffer.from(decodeBase64(text)), Buffer.from(read, 'base64'), `base64 ${JSON.stringify(text)}`);
    assert.deepEqual(Buffer.from(decodeBase64Url(text)), Buffer.from(read, 'base64url'), `base64url ${JSON.stringify(text)}`);
  }
  assert.ok(above > 1000, `only ${above} samples hold a code unit above 0xFF`);
});

test('a code unit above 0xFF is read by its low byte in base64, on every Node', () => {
  const cases = [
    ['\u0141\u0141\u0141\u0141', [0x00, 0x00, 0x00], '"\u0141" is "A"'],
    ['Q\u0155JD', [0x41, 0x42, 0x43], '"\u0155" is "U"'],
    ['\u012b\u012f\u012b\u012f', [0xfb, 0xff, 0xbf], 'the standard alphabet\'s "+" and "/"'],
    ['\u012d\u015f\u012d\u015f', [0xfb, 0xff, 0xbf], 'the url alphabet\'s "-" and "_"'],
    ['\u0151\u0151\u013d\u0141', [0x41], '"\u013d" is "=", so the decode ends there'],
    ['QUJD\u013dQUJD', [0x41, 0x42, 0x43], 'an "=" low byte ends it mid-text'],
    ['QU\u2014JD\u0100', [0x41, 0x42, 0x43], 'a low byte outside the alphabet (0x14, 0x00) is skipped'],
    // U+1F600 is the two units \ud83d \ude00: the first one's low byte is '=', so the decode ends before anything is read.
    ['\ud83d\ude00QUJD', [], 'a surrogate pair whose first low byte is "="'],
    ['QUJD\ud83c\udf41', [0x41, 0x42, 0x43], 'a surrogate pair whose low bytes (0x3c, 0x41) leave one stray "A"'],
  ];
  for (const [text, bytes, why] of cases) {
    assert.deepEqual([...decodeBase64(text)], bytes, `base64 ${JSON.stringify(text)}: ${why}`);
    assert.deepEqual([...decodeBase64Url(text)], bytes, `base64url ${JSON.stringify(text)}: ${why}`);
    assert.equal(decodeBase64Strict(text), null, `strict ${JSON.stringify(text)}`);
  }
});

test('the strict base64 decode refuses exactly what translation-labels.js refuses, and otherwise answers Buffer\'s bytes', () => {
  const callerAccepts = (file) => file.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(file);
  let accepted = 0;
  const texts = textSamples(303, [B64, B64 + '=', URL64]);
  for (const bytes of byteSamples(304)) texts.push(Buffer.from(bytes).toString('base64'));
  for (const text of texts) {
    const strict = decodeBase64Strict(text);
    if (callerAccepts(text)) {
      accepted += 1;
      assert.deepEqual(Buffer.from(strict), Buffer.from(text, 'base64'), JSON.stringify(text));
    } else {
      assert.equal(strict, null, JSON.stringify(text));
    }
  }
  assert.ok(accepted > 2000, `only ${accepted} accepted samples`);
  // Non-zero bits after the last byte are accepted, as the caller accepts them; the bytes are Buffer's.
  assert.deepEqual([...decodeBase64Strict('QR==')], [0x41]);
  assert.deepEqual([...decodeBase64Strict('QQ==')], [0x41], 'two texts, one content: strict is the syntax check, not canonical form');
  assert.deepEqual([...decodeBase64Strict('')], [], 'the empty text is zero bytes; the translation caller refuses it with its own guard');
  assert.equal(decodeBase64Strict('QQ'), null, 'unpadded');
  assert.equal(decodeBase64Strict('-_-_'), null, 'the URL alphabet');
});

test('the hex decodes answer what Buffer.from(text, "hex") does for the text\'s low bytes, and the strict one refuses all but even hex digits', () => {
  const HEX = '0123456789abcdefABCDEF';
  const next = seeded(305);
  const texts = ['', '4', '41', '414', '41g2', 'g241', '4 1', '0x41', 'AbCd', '\u0141\u0141', '\u0130\u0131'];
  for (let i = 0; i < 12000; i += 1) texts.push(noisy(next, HEX, int(next, 40), [0, 0.02, 0.1, 0.4][i % 4]));
  for (const bytes of byteSamples(306)) texts.push(Buffer.from(bytes).toString('hex'), Buffer.from(bytes).toString('hex').toUpperCase());
  let above = 0;
  for (const text of texts) {
    if (aboveLatin1(text)) above += 1;
    assert.deepEqual(Buffer.from(decodeHex(text)), Buffer.from(lowBytes(text), 'hex'), JSON.stringify(text));
    const strict = decodeHexStrict(text);
    if (/^(?:[0-9a-fA-F]{2})*$/.test(text)) assert.deepEqual(Buffer.from(strict), Buffer.from(text, 'hex'));
    else assert.equal(strict, null, JSON.stringify(text));
  }
  assert.ok(above > 1000, `only ${above} samples hold a code unit above 0xFF`);
  // A code unit above 0xFF is read by its low byte, on every Node: U+0141 is 'A', U+0130 and U+0131 are '0' and '1', U+0167 is 'g'.
  const cases = [['\u0141\u0141', [0xaa]], ['\u0130\u0131', [0x01]], ['4\u0131\u0141', [0x41]], ['41\u0167\u0130', [0x41]], ['\u0100\u0141', []]];
  for (const [text, bytes] of cases) {
    assert.deepEqual([...decodeHex(text)], bytes, JSON.stringify(text));
    assert.equal(decodeHexStrict(text), null, `strict ${JSON.stringify(text)}`);
  }
});

test('a decode is handed text and an encode is handed bytes, or the call is refused with a code', () => {
  for (const decode of [decodeBase64, decodeBase64Url, decodeBase64Strict, decodeHex, decodeHexStrict]) {
    assert.throws(() => decode(Uint8Array.of(0x41)), { code: 'SUPPORT_NOT_TEXT' });
    assert.throws(() => decode(null), { code: 'SUPPORT_NOT_TEXT' });
  }
  for (const encode of [encodeBase64, encodeBase64Url, encodeHex]) assert.throws(() => encode('AQID'), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => encodeBase64(Uint8Array.of(1), { pad: 'yes' }), { code: 'SUPPORT_BAD_OPTION' });
  // Every answer is a plain Uint8Array of its own.
  const out = decodeBase64('QUJD');
  assert.equal(Object.getPrototypeOf(out), Uint8Array.prototype);
  assert.equal(out.buffer.byteLength, out.length);
});

// The arrays one decode allocates (a view over an existing buffer is not counted), counted by putting a counting constructor where base64.js finds Uint8Array at the call (it names the
// global at each `new`). Canonical text (padded or not, every length) is allocated once at its exact size: a web resource's published
// content is decoded this way while its spec bytes are alive, so an upper-bound array and its copy were one resource-sized array too
// many. Text the decoder reads leniently (a skipped character, an '=' before the end) still makes the upper bound and its exact copy.
function decodeCounted(decode, text) {
  const made = [];
  const Real = globalThis.Uint8Array;
  globalThis.Uint8Array = new Proxy(Real, { construct(target, args, newTarget) {
    const array = Reflect.construct(target, args, newTarget === globalThis.Uint8Array ? target : newTarget);
    if (typeof args[0] === 'number') made.push(array.length); // a new ArrayBuffer; a view over an existing one allocates none
    return array;
  } });
  try {
    return { bytes: decode(text), made };
  } finally {
    globalThis.Uint8Array = Real;
  }
}

test('a canonical base64 text is decoded into one array of its exact size; every answer owns exactly its bytes', () => {
  const canonical = [];
  for (let length = 0; length <= 64; length += 1) {
    const text = Buffer.from(randomBytes(seeded(307 + length), length)).toString('base64');
    canonical.push(text, text.replace(/=+$/, ''), Buffer.from(text, 'base64').toString('base64url'));
  }
  canonical.push('QUJDR', 'QQ===', '\u0141\u0141\u0141\u0141');
  const lenient = ['QUJD\nRA==', ' QUJDRA== ', 'QU*JDRA==', 'QU=JD', '=QUJD', 'QQ==QQ==', 'QUJD\u2014', 'QUJDRA==\n'];
  // The two texts with a code unit above 0xFF, as literal bytes and arrays made; the lowBytes reading below agrees, on every Node.
  assert.deepEqual(decodeCounted(decodeBase64, '\u0141\u0141\u0141\u0141').made, [3]);
  assert.deepEqual([...decodeBase64('\u0141\u0141\u0141\u0141')], [0x00, 0x00, 0x00]);
  assert.deepEqual([...decodeBase64('QUJD\u2014')], [0x41, 0x42, 0x43]);
  for (const decode of [decodeBase64, decodeBase64Url, decodeBase64Strict]) {
    for (const text of [...canonical, ...lenient]) {
      if (decode === decodeBase64Strict && decodeBase64Strict(text) === null) continue;
      const { bytes, made } = decodeCounted(decode, text);
      const want = Buffer.from(lowBytes(text), 'base64');
      assert.deepEqual(Buffer.from(bytes), want, JSON.stringify(text));
      assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
      assert.equal(bytes.byteOffset, 0, JSON.stringify(text));
      assert.equal(bytes.buffer.byteLength, want.length, `${JSON.stringify(text)}: the answer's buffer holds its bytes and nothing else`);
      if (canonical.includes(text)) assert.deepEqual(made, [want.length], `${JSON.stringify(text)}: one array, at its size`);
      // A lenient text whose skipped characters do not lower floor(3m/4) (one stray character after a whole group) still fits once.
      else assert.ok(made.length <= 2 && made[made.length - 1] === want.length, `${JSON.stringify(text)}: ${made}`);
      // Two decodes never share memory: a write to one answer is not seen by the next.
      if (bytes.length) {
        bytes[0] ^= 0xff;
        assert.deepEqual(Buffer.from(decode(text)), want, `${JSON.stringify(text)}: a later decode is not the earlier answer`);
      }
    }
  }
});
test('the base64 and hex helpers run in a bare V8 context with no Node global', () => {
  const b64 = bareSupport('base64').module;
  const hex = bareSupport('hex').module;
  const bytes = b64.decodeBase64('+/8=\nAA');
  assert.deepEqual([...bytes], [...Buffer.from('+/8=\nAA', 'base64')]);
  assert.equal(b64.encodeBase64Url(hex.decodeHex('fbff')), '-_8');
  assert.equal(hex.encodeHex(b64.decodeBase64Strict('AAEC/w==')), '000102ff');
});
