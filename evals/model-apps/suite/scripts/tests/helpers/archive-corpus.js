'use strict';
// A corpus of ZIP archives for the characterization of the archive reader (scripts/tests/engine-core/zip-read-corpus.test.js): what each
// entry inflates to, or the words each archive is refused with, must stay what scripts/host/zip-read.js answered before the
// reader took a codec — with Node's zlib, with the pure inflate of engine/codec, and in a bare JavaScript context.
//
// Every archive whose ANSWER could depend on how a deflate encoder lays its bits out is built here, bit by bit, from a list
// of symbols (RFC 1951, https://www.rfc-editor.org/rfc/rfc1951): a refusal of a damaged stream names the first fault the
// decoder meets, and that would move if Node's bundled zlib compressed the same data differently. zlib's own encoder is used
// only where the answer is the data itself (valid streams at several levels and strategies), so the recorded answers hold on
// every Node version. The archives are laid out as tests/helpers/translation-export.js lays the platform's export out: a
// 28-byte extra field on each local header, none on the central one, flags 0x0002.
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { crc32, zipOf } = require('./translation-export.js');

// A deterministic generator (an LCG with the constants of Numerical Recipes), so a corpus is the same on every run.
function lcg(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  return { next, int: (n) => Math.floor((next() / 4294967296) * n), bytes: (n) => Buffer.from(Array.from({ length: n }, () => next() >>> 24)) };
}

// Bits are packed from the least significant bit of each byte; Huffman codes go most significant bit first (RFC 1951 3.1.1).
class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.count = 0; }
  put(value, n) {
    for (let i = 0; i < n; i += 1) {
      this.acc |= ((value >>> i) & 1) << this.count;
      this.count += 1;
      if (this.count === 8) { this.bytes.push(this.acc); this.acc = 0; this.count = 0; }
    }
  }
  code(code, length) { for (let i = length - 1; i >= 0; i -= 1) this.put((code >>> i) & 1, 1); }
  align() { if (this.count > 0) { this.bytes.push(this.acc); this.acc = 0; this.count = 0; } }
  done() { this.align(); return Buffer.from(this.bytes); }
}

// The canonical codes of a list of code lengths (RFC 1951 3.2.2).
function canonical(lengths) {
  const count = new Array(16).fill(0);
  for (const length of lengths) if (length) count[length] += 1;
  const next = new Array(16).fill(0);
  let code = 0;
  for (let bits = 1; bits < 16; bits += 1) { next[bits] = code; code = (code + count[bits]) << 1; }
  return lengths.map((length) => (length ? next[length]++ : 0));
}

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const symbolOf = (value, bases) => { let i = bases.length - 1; while (bases[i] > value) i -= 1; return i; };

const FIXED_LIT = Array.from({ length: 288 }, (_, s) => (s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8));
const FIXED_DIST = new Array(32).fill(5);
// A complete dynamic code that has every literal, length and distance symbol: lengths 9 (literals), 2 (end of block), 7
// (lengths 257-284), 5 (285); distances 4 (two) and 5 (28). Kraft sums: 256/512 + 1/4 + 28/128 + 1/32 = 1, 2/16 + 28/32 = 1.
const FULL_LIT = Array.from({ length: 286 }, (_, s) => (s < 256 ? 9 : s === 256 ? 2 : s < 285 ? 7 : 5));
const FULL_DIST = Array.from({ length: 30 }, (_, s) => (s < 2 ? 4 : 5));

// Symbols: a number is a literal byte; 'end' is end of block; [length, distance] is a match; { code, bits } is a raw symbol
// number of the literal/length code (e.g. 286, which no stream may use) and { dist } a raw distance symbol after length 3.
function writeSymbols(writer, symbols, lit, dist) {
  const litCodes = canonical(lit);
  const distCodes = canonical(dist);
  const emitLit = (s) => writer.code(litCodes[s], lit[s]);
  for (const symbol of symbols) {
    if (symbol === 'end') emitLit(256);
    else if (typeof symbol === 'number') emitLit(symbol);
    else if (Array.isArray(symbol)) {
      const [length, distance] = symbol;
      const l = symbolOf(length, LBASE);
      emitLit(257 + l);
      writer.put(length - LBASE[l], LEXTRA[l]);
      const d = symbolOf(distance, DBASE);
      writer.code(distCodes[d], dist[d]);
      writer.put(distance - DBASE[d], DEXTRA[d]);
    } else if (symbol.code !== undefined) emitLit(symbol.code);
    else if (symbol.dist !== undefined) { emitLit(257); writer.code(distCodes[symbol.dist], dist[symbol.dist]); }
  }
}

/** A fixed-Huffman block. */
function fixedBlock(writer, symbols, final = true) {
  writer.put(final ? 1 : 0, 1);
  writer.put(1, 2);
  writeSymbols(writer, symbols, FIXED_LIT, FIXED_DIST);
}

/**
 * A dynamic-Huffman block. `lit` and `dist` are the code lengths sent; `clens` the code-length code's lengths by symbol (by
 * default 0-15 at 4 bits each, a complete code); `ops` the code-length symbols sent (by default each length literally), as
 * [symbol, extra] pairs; `hlit`/`hdist`/`hclen` override the counts in the header.
 */
function dynamicBlock(writer, symbols, { lit = FULL_LIT, dist = FULL_DIST, clens, ops, hlit, hdist, hclen, final = true } = {}) {
  const codeLengths = clens || Array.from({ length: 19 }, (_, s) => (s < 16 ? 4 : 0));
  writer.put(final ? 1 : 0, 1);
  writer.put(2, 2);
  writer.put((hlit || lit.length) - 257, 5);
  writer.put((hdist || dist.length) - 1, 5);
  let n = 19;
  while (n > 4 && !codeLengths[ORDER[n - 1]]) n -= 1;
  n = hclen || n;
  writer.put(n - 4, 4);
  for (let i = 0; i < n; i += 1) writer.put(codeLengths[ORDER[i]], 3);
  const codes = canonical(codeLengths);
  const extraBits = { 16: 2, 17: 3, 18: 7 };
  for (const [symbol, extra = 0] of ops || [...lit, ...dist].map((length) => [length])) {
    writer.code(codes[symbol], codeLengths[symbol]);
    if (extraBits[symbol]) writer.put(extra, extraBits[symbol]);
  }
  writeSymbols(writer, symbols, lit, dist);
}

/** A stored block of `bytes` (at most 65,535), with NLEN `nlen` when given (the one's complement of LEN when not). */
function storedBlock(writer, bytes, { final = true, nlen } = {}) {
  writer.put(final ? 1 : 0, 1);
  writer.put(0, 2);
  writer.align();
  writer.put(bytes.length, 16);
  writer.put(nlen === undefined ? bytes.length ^ 0xffff : nlen, 16);
  for (const byte of bytes) writer.put(byte, 8);
}

const stream = (build) => { const writer = new BitWriter(); build(writer); return writer.done(); };

// What a list of symbols decodes to, when it is valid: the size and checksum the archive declares for it.
function expand(symbols) {
  const out = [];
  for (const symbol of symbols) {
    if (typeof symbol === 'number') out.push(symbol);
    else if (Array.isArray(symbol)) { const [length, distance] = symbol; for (let i = 0; i < length; i += 1) out.push(out[out.length - distance]); }
  }
  return Buffer.from(out);
}

/**
 * An archive of `entries`, each { name, data?, stored?, method?, size?, crc?, flags?, nameBytes? }: `stored` is the entry's
 * data as it lies in the archive (deflated with zlib at level 9 from `data` when not given and method is 8), and `size` and
 * `crc` what the headers declare (those of `data` when not given).
 */
function archiveOf(entries, { comment = '' } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method === undefined ? 8 : entry.method;
    const data = entry.data === undefined ? Buffer.alloc(0) : Buffer.from(entry.data);
    const stored = entry.stored || (method === 8 ? zlib.deflateRawSync(data, { level: 9 }) : data);
    const nameBytes = entry.nameBytes || Buffer.from(entry.name, 'utf8');
    const flags = entry.flags === undefined ? 0x0002 : entry.flags;
    const size = entry.size === undefined ? data.length : entry.size;
    const crc = entry.crc === undefined ? crc32(data) : entry.crc;
    const head = (signature, length) => { const b = Buffer.alloc(length); b.writeUInt32LE(signature, 0); return b; };
    const local = head(0x04034b50, 30);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(28, 28);
    const body = Buffer.concat([local, nameBytes, Buffer.alloc(28), stored]);
    const central = head(0x02014b50, 46);
    central.writeUInt16LE(45, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBytes]));
    locals.push(body);
    offset += body.length;
  }
  const directory = Buffer.concat(centrals);
  const commentBytes = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  return Buffer.concat([...locals, directory, end, commentBytes]);
}

const NAME = 'CrmTranslations.xml';
const OTHER = { name: '[Content_Types].xml', data: '<Types/>' };
// One deflated entry whose stream is `stored`, declared as `data` (or the size and checksum given), followed by another entry.
const withStream = (stored, data = Buffer.alloc(0), extra = {}) => archiveOf([{ name: NAME, stored, data, ...extra }, OTHER]);

/**
 * The corpus: [{ id, archive, name, limits? }], the same bytes on every run. Ids are unique and stable: the recorded answers
 * are keyed by them.
 */
function corpus() {
  const cases = [];
  const add = (id, archive, extra = {}) => cases.push({ id, archive, name: NAME, ...extra });
  const rnd = lcg(0x5eed);
  const text = Buffer.from('<Row><Cell><Data ss:Type="String">Pesta\u00f1a Uno \u2014 caf\u00e9</Data></Cell></Row>'.repeat(40), 'utf8');

  // Valid streams from zlib's encoder: the answer is the data, whatever the encoder.
  const datasets = {
    empty: Buffer.alloc(0),
    one: Buffer.from('x'),
    text,
    'random-100k': rnd.bytes(100 * 1024),
    'repeat-300k': Buffer.alloc(300 * 1024, 0x41),
    'mixed-3m': Buffer.concat(Array.from({ length: 48 }, (_, i) => (i % 3 === 0 ? rnd.bytes(65536) : Buffer.alloc(65536, i)))),
  };
  const encodings = {
    'level-1': { level: 1 }, 'level-6': { level: 6 }, 'level-9': { level: 9 }, 'level-0': { level: 0 },
    fixed: { strategy: zlib.constants.Z_FIXED }, 'huffman-only': { strategy: zlib.constants.Z_HUFFMAN_ONLY }, rle: { strategy: zlib.constants.Z_RLE },
  };
  for (const [dataName, data] of Object.entries(datasets)) {
    for (const [encName, options] of Object.entries(encodings)) {
      if (dataName === 'mixed-3m' && !['level-6', 'fixed', 'level-0'].includes(encName)) continue;
      add(`zlib/${dataName}/${encName}`, withStream(zlib.deflateRawSync(data, options), data));
    }
    add(`stored-method/${dataName}`, archiveOf([{ name: NAME, data, method: 0 }, OTHER]));
  }
  // Declared sizes and checksums against a valid stream: at the size, one under (the decompression bomb), one over, CRC off.
  const deflated = zlib.deflateRawSync(text, { level: 9 });
  add('declared/exact', withStream(deflated, text));
  add('declared/one-under', withStream(deflated, text, { size: text.length - 1 }));
  add('declared/one-over', withStream(deflated, text, { size: text.length + 1 }));
  add('declared/zero', withStream(deflated, text, { size: 0 }));
  add('declared/crc-off', withStream(deflated, text, { crc: (crc32(text) ^ 1) >>> 0 }));
  add('declared/stored-crc-off', archiveOf([{ name: NAME, data: text, method: 0, crc: (crc32(text) ^ 0x80000000) >>> 0 }, OTHER]));
  add('declared/stored-size-off', archiveOf([{ name: NAME, data: text, method: 0, size: text.length + 1 }, OTHER]));
  const big = datasets['repeat-300k'];
  add('declared/bomb-300k-as-1k', withStream(zlib.deflateRawSync(big), big, { size: 1024 }));
  add('declared/bomb-300k-as-16383', withStream(zlib.deflateRawSync(big), big, { size: 16383 }));
  add('declared/bomb-300k-as-16384', withStream(zlib.deflateRawSync(big), big, { size: 16384 }));
  // Cut short (the archive declares the shorter data) and followed by bytes the stream does not take.
  add('truncated/last-byte', withStream(deflated.subarray(0, deflated.length - 1), text));
  add('truncated/half', withStream(deflated.subarray(0, deflated.length >> 1), text));
  add('truncated/empty-stream', withStream(Buffer.alloc(0), text));
  add('trailing/1-byte', withStream(Buffer.concat([deflated, Buffer.from([0])]), text));
  add('trailing/garbage', withStream(Buffer.concat([deflated, Buffer.from('PK\u0003\u0004junk')]), text));

  // Hand-built streams.
  const literals = (bytes) => Array.from(bytes);
  const ascii = (s) => literals(Buffer.from(s, 'latin1'));
  const hand = (id, build, symbols, extra) => add(`hand/${id}`, withStream(stream(build), symbols ? expand(symbols) : Buffer.alloc(0), extra));
  const abc = [...ascii('abc'), [258, 3], [258, 3], 'end'];
  hand('fixed/max-match', (w) => fixedBlock(w, abc), abc);
  const window = [...literals(rnd.bytes(32768)), [258, 32768], [100, 32768], [3, 1], 'end'];
  hand('fixed/distance-32768', (w) => fixedBlock(w, window), window);
  hand('fixed/distance-too-far', (w) => fixedBlock(w, [...ascii('abcdefghij'), [5, 11], 'end']), ascii('abcdefghij'));
  hand('fixed/distance-one-past-start', (w) => fixedBlock(w, [[3, 1], 'end']));
  hand('fixed/distance-code-30', (w) => fixedBlock(w, [...ascii('abcd'), { dist: 30 }, 'end']));
  hand('fixed/length-code-286', (w) => fixedBlock(w, [...ascii('ab'), { code: 286 }, 'end']));
  hand('fixed/length-code-287', (w) => fixedBlock(w, [{ code: 287 }, 'end']));
  hand('fixed/no-end-of-block', (w) => fixedBlock(w, ascii('abc')));
  hand('fixed/not-final-then-nothing', (w) => fixedBlock(w, [...ascii('abc'), 'end'], false));
  hand('fixed/empty', (w) => fixedBlock(w, ['end']));
  const twoBlocks = [...ascii('first block '), 'end'];
  const second = [...ascii('second'), [6, 7], 'end'];
  hand('blocks/fixed-stored-dynamic', (w) => { fixedBlock(w, twoBlocks, false); storedBlock(w, Buffer.from('stored part'), { final: false }); dynamicBlock(w, second); },
    [...twoBlocks.slice(0, -1), ...ascii('stored part'), ...second]);
  hand('block-type-3', (w) => { w.put(1, 1); w.put(3, 2); });
  hand('block-type-3-after-a-block', (w) => { fixedBlock(w, [...ascii('ok'), 'end'], false); w.put(1, 1); w.put(3, 2); });
  // Stored blocks.
  const sixtyFour = rnd.bytes(65535);
  hand('stored/65535-and-1', (w) => { storedBlock(w, sixtyFour, { final: false }); storedBlock(w, Buffer.from('z')); }, [...sixtyFour, 0x7a]);
  hand('stored/zero-length-blocks', (w) => { storedBlock(w, Buffer.alloc(0), { final: false }); storedBlock(w, Buffer.from('a'), { final: false }); storedBlock(w, Buffer.alloc(0)); }, [0x61]);
  hand('stored/bad-complement', (w) => storedBlock(w, Buffer.from('abc'), { nlen: 0x1234 }));
  hand('stored/complement-off-by-one', (w) => storedBlock(w, Buffer.from('abc'), { nlen: (3 ^ 0xffff) - 1 }));
  add('hand/stored/cut-in-lengths', withStream(Buffer.from([0x01, 0x03, 0x00]), Buffer.from('abc')));
  add('hand/stored/cut-in-data', withStream(Buffer.from([0x01, 0x03, 0x00, 0xfc, 0xff, 0x61]), Buffer.from('abc')));
  // Dynamic blocks: valid, then each fault of the header and its code-length codes.
  const text64 = [...literals(text.subarray(0, 300)), [258, 299], 'end'];
  hand('dynamic/valid', (w) => dynamicBlock(w, text64), text64);
  const single = [...ascii('aaaa'), [10, 1], 'end'];
  const oneDistance = new Array(30).fill(0); oneDistance[0] = 1;
  hand('dynamic/one-distance-code', (w) => dynamicBlock(w, single, { dist: oneDistance }), single);
  hand('dynamic/no-distance-codes-unused', (w) => dynamicBlock(w, [...ascii('abc'), 'end'], { dist: new Array(30).fill(0) }), ascii('abc'));
  hand('dynamic/no-distance-codes-used', (w) => dynamicBlock(w, [...ascii('abc'), { dist: 0 }, 'end'], { dist: new Array(30).fill(0) }));
  hand('dynamic/one-distance-code-other-half', (w) => { dynamicBlock(w, [...ascii('abc'), { code: 257 }], { dist: oneDistance }); w.put(1, 1); }, ascii('abc'));
  const lit2 = FULL_LIT.map((l, s) => (s === 0 ? 8 : l));
  hand('dynamic/over-subscribed-literals', (w) => dynamicBlock(w, ['end'], { lit: lit2 }));
  const lit3 = FULL_LIT.map((l, s) => (s === 285 ? 6 : l));
  hand('dynamic/incomplete-literals', (w) => dynamicBlock(w, ['end'], { lit: lit3 }));
  const onlyEnd = new Array(257).fill(0); onlyEnd[256] = 1;
  hand('dynamic/only-end-of-block-one-bit', (w) => dynamicBlock(w, ['end'], { lit: onlyEnd, dist: oneDistance }));
  hand('dynamic/only-end-of-block-other-half', (w) => { dynamicBlock(w, [], { lit: onlyEnd, dist: oneDistance }); w.put(1, 1); });
  const dist2 = FULL_DIST.map((l, s) => (s === 0 ? 3 : l));
  hand('dynamic/over-subscribed-distances', (w) => dynamicBlock(w, ['end'], { dist: dist2 }));
  const dist3 = FULL_DIST.map((l, s) => (s === 29 ? 6 : l));
  hand('dynamic/incomplete-distances', (w) => dynamicBlock(w, ['end'], { dist: dist3 }));
  const noEnd = FULL_LIT.map((l, s) => (s === 256 ? 0 : l));
  hand('dynamic/missing-end-of-block', (w) => dynamicBlock(w, [], { lit: noEnd }));
  hand('dynamic/hlit-287', (w) => dynamicBlock(w, [], { hlit: 287 }));
  hand('dynamic/hlit-288', (w) => dynamicBlock(w, [], { hlit: 288 }));
  hand('dynamic/hdist-31', (w) => dynamicBlock(w, [], { hdist: 31 }));
  hand('dynamic/hdist-32', (w) => dynamicBlock(w, [], { hdist: 32 }));
  const clOver = Array.from({ length: 19 }, (_, s) => (s < 16 ? 4 : s === 16 ? 1 : 0));
  hand('dynamic/over-subscribed-code-lengths', (w) => dynamicBlock(w, [], { clens: clOver }));
  const clIncomplete = Array.from({ length: 19 }, (_, s) => (s < 15 ? 4 : 0));
  hand('dynamic/incomplete-code-lengths', (w) => dynamicBlock(w, [], { clens: clIncomplete }));
  const clSingle = new Array(19).fill(0); clSingle[0] = 1;
  hand('dynamic/single-code-length-code', (w) => dynamicBlock(w, [], { clens: clSingle, ops: [] }));
  hand('dynamic/zero-code-length-codes', (w) => { dynamicBlock(w, [], { clens: new Array(19).fill(0), ops: [], hclen: 4 }); w.put(0, 400); });
  const clRepeat = Array.from({ length: 19 }, (_, s) => (s < 13 || s >= 16 ? 4 : 0));
  hand('dynamic/repeat-first', (w) => dynamicBlock(w, [], { clens: clRepeat, ops: [[16, 0]] }));
  hand('dynamic/repeat-past-the-end', (w) => dynamicBlock(w, [], { clens: clRepeat, ops: [[18, 127], [18, 127], [18, 127]] }));
  hand('dynamic/zeros-17-past-the-end', (w) => dynamicBlock(w, [], { clens: clRepeat, ops: [[18, 127], [18, 99], [17, 7], [17, 0]], hlit: 257, hdist: 2 }));
  // Repeats that build a valid code: 'a' 1 bit, 'b' and end of block 2 bits; 97, 138 and 19 zeros between them (symbol 18 sends 11 + 7 bits).
  const repeatOps = [[18, 97 - 11], [1], [2], [18, 138 - 11], [18, 19 - 11], [2], [0], [1]];
  const repeatLit = new Array(257).fill(0); repeatLit[97] = 1; repeatLit[98] = 2; repeatLit[256] = 2;
  hand('dynamic/repeats-valid', (w) => dynamicBlock(w, [...ascii('abba'), 'end'], { lit: repeatLit, dist: [0, 1], clens: clRepeat, ops: repeatOps, hlit: 257, hdist: 2 }), ascii('abba'));
  hand('dynamic/cut-in-header', (w) => w.put(0b101, 3));
  hand('dynamic/cut-in-code-lengths', (w) => { w.put(1, 1); w.put(2, 2); w.put(29, 5); w.put(29, 5); w.put(15, 4); w.put(4, 3); });

  // The output limit meets a fault: the refusal Node gives depends on its 16 KiB output chunks (see engine/codec/inflate.js).
  const run = (n) => { const s = [0x41]; let left = n - 1; while (left > 0) { const l = Math.min(258, left); s.push([Math.max(3, l), 1]); left -= Math.max(3, l); } return s; };
  const twenty = run(20000);
  for (const [label, declared] of [['15000', 15000], ['16383', 16383], ['16384', 16384], ['17000', 17000], ['32767', 32767]]) {
    hand(`limit/20000-then-bad-code-as-${label}`, (w) => fixedBlock(w, [...twenty, { code: 286 }]), null, { size: declared, crc: 0 });
    hand(`limit/20000-then-too-far-as-${label}`, (w) => fixedBlock(w, [...twenty, [3, 30000]]), null, { size: declared, crc: 0 });
    hand(`limit/20000-then-cut-as-${label}`, (w) => fixedBlock(w, twenty), null, { size: declared, crc: 0 });
    hand(`limit/20000-then-end-as-${label}`, (w) => fixedBlock(w, [...twenty, 'end']), null, { size: declared, crc: 0 });
  }
  const exact = run(16384);
  hand('limit/16384-exactly-then-bad-code-as-16383', (w) => fixedBlock(w, [...exact, { code: 286 }]), null, { size: 16383, crc: 0 });
  hand('limit/16384-exactly-then-too-far-as-16383', (w) => fixedBlock(w, [...exact, [3, 20000]]), null, { size: 16383, crc: 0 });
  hand('limit/16384-exactly-then-literal-as-16383', (w) => fixedBlock(w, [...exact, 0x42, 'end']), null, { size: 16383, crc: 0 });
  hand('limit/stored-20000-as-16000', (w) => { storedBlock(w, Buffer.alloc(20000, 1), { final: false }); w.put(1, 1); w.put(3, 2); }, null, { size: 16000, crc: 0 });

  // Names, limits and many entries.
  add('name/utf8-flag', archiveOf([{ name: 'Caf\u00e9 \u2014 \u{1F600}.xml', data: 'x', flags: 0x0802 }, OTHER]), { name: 'Caf\u00e9 \u2014 \u{1F600}.xml' });
  add('name/utf8-bytes-without-flag', archiveOf([{ name: 'Caf\u00e9.xml', data: 'x' }, OTHER]), { name: 'Caf\u00c3\u00a9.xml' });
  const badUtf8 = Buffer.from([0x61, 0xe2, 0x82, 0x62, 0xed, 0xa0, 0x80, 0xf0, 0x9f, 0x98, 0xc0, 0xff, 0xf4, 0x90, 0x80, 0x80, 0xe0, 0x80]);
  add('name/ill-formed-utf8', archiveOf([{ name: 'x', nameBytes: badUtf8, data: 'x', flags: 0x0802 }, OTHER]), { name: 'a\ufffdb\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd\ufffd' });
  add('name/missing', archiveOf([OTHER]));
  add('name/twice', archiveOf([{ name: NAME, data: 'a' }, { name: NAME, data: 'b' }]));
  const small = archiveOf([{ name: NAME, data: text }, OTHER]);
  add('limits/archive-at-limit', small, { limits: { maxArchiveBytes: small.length } });
  add('limits/archive-one-past', small, { limits: { maxArchiveBytes: small.length - 1 } });
  add('limits/entry-at-limit', small, { limits: { maxEntryBytes: text.length } });
  add('limits/entry-one-past', small, { limits: { maxEntryBytes: text.length - 1 } });
  add('limits/claimed-4gb-minus-2', withStream(deflated, text, { size: 0xfffffffe }));
  const many = archiveOf(Array.from({ length: 3000 }, (_, i) => ({ name: i === 2999 ? NAME : `e${i}`, data: i === 2999 ? text : '', method: i === 2999 ? 8 : 0 })));
  add('many/3000-entries', many);
  const inner = archiveOf([{ name: NAME, data: text }, OTHER]);
  add('nested/archive-in-entry', archiveOf([{ name: NAME, data: inner }, OTHER]));
  add('not-an-archive/text', Buffer.from('this is not an archive at all, just some text'));
  add('not-an-archive/short', Buffer.from('PK'));
  // A Uint8Array is not a Buffer to the Node reader; the pure reader, which has no Buffer, takes any Uint8Array.
  add('not-an-archive/uint8array', new Uint8Array(30), { nodeOnly: true });
  // The layouts of tests/helpers/translation-export.js: data descriptors, a comment, flags and methods the reader refuses.
  const parts = [{ name: NAME, data: text }, { name: '[Content_Types].xml', data: '<Types/>' }];
  for (const descriptor of ['signed', 'unsigned', 'missing']) {
    add(`descriptor/${descriptor}`, zipOf(parts, { descriptor }));
    add(`descriptor/${descriptor}-stored`, zipOf(parts, { descriptor, method: 0 }));
  }
  add('comment/long', zipOf(parts, { comment: 'c'.repeat(65535) }));
  add('flags/encrypted', zipOf(parts, { flags: 0x0003 }));
  add('flags/strong-encryption', zipOf(parts, { flags: 0x0042 }));
  add('method/12', archiveOf([{ name: NAME, data: text, method: 12, stored: Buffer.from('BZh') }, OTHER]));
  const zip64 = (at, value, size = 4) => { const z = zipOf(parts); if (size === 4) z.writeUInt32LE(value, z.length - 22 + at); else z.writeUInt16LE(value, z.length - 22 + at); return z; };
  add('zip64/offset', zip64(16, 0xffffffff));
  add('zip64/size', zip64(12, 0xffffffff));
  add('zip64/total', zip64(10, 0xffff, 2));
  add('multi-disk/disk-1', zip64(4, 1, 2));
  const located = zipOf(parts);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  add('zip64/locator', Buffer.concat([located.subarray(0, located.length - 22), locator, located.subarray(located.length - 22)]));
  const entry64 = zipOf(parts);
  entry64.writeUInt32LE(0xffffffff, entry64.readUInt32LE(entry64.length - 6) + 20);
  add('zip64/entry-size', entry64);

  // Every byte of every header of a small stored-and-deflated archive, flipped one at a time: the structural refusals.
  const base = archiveOf([{ name: 'a.xml', data: 'abc', method: 0 }, { name: NAME, stored: stream((w) => fixedBlock(w, [...ascii('hello'), [4, 5], 'end'])), data: 'hellohello' }], { comment: 'c' });
  const structural = [];
  const localA = 0;
  const localB = 30 + 5 + 28 + 3;
  const central = localB + 30 + NAME.length + 28 + stream((w) => fixedBlock(w, [...ascii('hello'), [4, 5], 'end'])).length;
  const end = base.length - 23;
  for (let i = 0; i < 30; i += 1) structural.push(['local-a', localA + i], ['local-b', localB + i]);
  for (let i = 0; i < 46; i += 1) structural.push(['central-a', central + i], ['central-b', central + 46 + 5 + i]);
  for (let i = 0; i < 22; i += 1) structural.push(['end', end + i]);
  for (const [part, at] of structural) {
    const damaged = Buffer.from(base);
    damaged[at] ^= 0xff;
    add(`flip/${part}/${at}`, damaged);
  }
  return cases;
}

/**
 * What `read(archive, name, limits)` answers, in words that survive a JSON file and a realm boundary: the entry's length and
 * SHA-256, or the refusal (`name: message`).
 */
function outcomeOf(read, { archive, name, limits }) {
  try {
    const data = read(archive, name, limits);
    return `${data.length} ${crypto.createHash('sha256').update(Buffer.from(data.buffer, data.byteOffset, data.length)).digest('hex')}`;
  } catch (err) {
    return `${err && err.name}: ${err && err.message}`;
  }
}

module.exports = { corpus, outcomeOf, lcg, BitWriter, fixedBlock, dynamicBlock, storedBlock, stream, expand, archiveOf };
