'use strict';
// Raw DEFLATE decoding (RFC 1951, https://www.rfc-editor.org/rfc/rfc1951) in plain ECMAScript, for a host that has no zlib.
//
// WHY ITS OWN DECODER. The engine reads solution and translation archives, and a host that runs the engine may be a bare
// JavaScript engine with no Node built-ins. A Node host still supplies zlib through the codec port (scripts/host/zip-read.js);
// this is what every other host uses, and it must answer exactly what zlib answers — the same bytes, and the same refusal
// with the same words — because a refusal's words reach the maker (`--verify` lists them as the reason a caption is unread).
// So this follows zlib's own inflate (inflate.c and inftrees.c, https://github.com/madler/zlib) step for step where the
// order of checks decides which error is reported, and is tested against Node's zlib on the archive corpus and on tens of
// thousands of random and damaged streams (scripts/tests/codec-inflate.test.js).
//
// THE STREAM is a sequence of blocks; bits are read from the least significant bit of each byte up, e.g. the 2-byte stream
//   03 00   = 1 (BFINAL) · 01 (BTYPE: fixed Huffman) · 0000000 (the 7-bit code of 256, end of block) · padding
// A block header is BFINAL (1 bit) and BTYPE (2 bits): 00 stored — skip to the byte boundary, then LEN and NLEN (two 16-bit
// little-endian words, NLEN the one's complement of LEN) and LEN raw bytes; 01 fixed Huffman codes; 10 dynamic codes — HLIT
// (5 bits, +257), HDIST (5 bits, +1), HCLEN (4 bits, +4), HCLEN 3-bit code-length-code lengths in the order 16 17 18 0 8 7 9
// 6 10 5 11 4 12 3 13 2 14 1 15, then HLIT+HDIST code lengths in that code (16 repeats the previous length 3-6 times, 17
// zeros 3-10 times, 18 zeros 11-138 times); 11 is an error. Huffman codes are packed starting with the most significant bit
// of the code, which is why the tables below are indexed by bit-reversed codes, as zlib's are.
//
// WHAT IT GUARANTEES. Output is bounded while it is produced: it grows by doubling from what the stream really yields and
// never past `maxOutput` rounded up to the next 16 KiB, so an archive that only CLAIMS a large size costs nothing. Time is
// linear in input plus output: tables are rebuilt per dynamic block but are bounded by zlib's ENOUGH sizes (852 + 592
// entries), and nothing recurses.
//
// THE OUTPUT LIMIT, AND WHY 16 KiB. Node's `zlib.inflateRawSync(..., { maxOutputLength })` inflates in 16 KiB chunks
// (Z_DEFAULT_CHUNK) and compares the total with the limit only after each chunk: an error that zlib meets inside the chunk
// in which the output first passes the limit is reported as that error, not as "too large". To refuse with the same words
// this decoder applies the same rule: passing `maxOutput` is reported when the output would have to grow past the end of
// that chunk (or when the stream ends, or needs input it does not have, at that point). `granule` is that chunk size.
// See: https://github.com/nodejs/node/blob/main/lib/zlib.js (processChunkSync)

const MAXBITS = 15;
// zlib's inftrees.h: the most table entries a literal/length (root 9 bits) or distance (root 6 bits) code can need.
const ENOUGH_LENS = 852;
const ENOUGH_DISTS = 592;
const CODES = 0;
const LENS = 1;
const DISTS = 2;
const DEFAULT_GRANULE = 16384;

// A table entry packs zlib's `code` struct into one integer: op (bits 0-7), bits (8-15), val (16-31). op 0 is a literal,
// 16+n a length or distance base with n extra bits, 32+64 end of block, 64 an invalid code, 1-15 a link to a sub-table of
// that many index bits whose offset is val.
const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258, 0, 0];
// Lengths 286 and 287 exist only in the fixed code and are invalid: their op carries 64, as zlib's do.
const LEXT = [16, 16, 16, 16, 16, 16, 16, 16, 17, 17, 17, 17, 18, 18, 18, 18, 19, 19, 19, 19, 20, 20, 20, 20, 21, 21, 21, 21, 16, 64, 64];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577, 0, 0];
const DEXT = [16, 16, 16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 24, 25, 25, 26, 26, 27, 27, 28, 28, 29, 29, 64, 64];
// RFC 1951 3.2.7: the order in which code-length-code lengths are sent.
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * A stream that does not inflate. `code` is 'DATA_ERROR' (the message is zlib's own words for the fault), 'UNEXPECTED_END'
 * (the stream needs input it does not have: zlib's "unexpected end of file") or 'OUTPUT_LIMIT' (it inflates past maxOutput).
 */
class InflateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'InflateError';
    this.code = code;
  }
}

/**
 * zlib's inflate_table(): builds the decoding table for `codes` code lengths at lens[start..], into `table` (a root table of
 * 2^root entries followed by its sub-tables). Returns the root bits used, or -1 for an over-subscribed or incomplete code.
 * As in zlib, a code with no symbols at all is not an error here: it gets a table whose every entry is invalid, so that the
 * error is reported when (and only if) a symbol of it is decoded; and a code of exactly one one-bit code may be incomplete
 * (RFC 1951 3.2.7 allows a single distance code) except for the code-length code — its missing half is marked invalid.
 */
function buildTable(type, lens, start, codes, table, rootRequest, work, count, offs) {
  count.fill(0);
  for (let sym = 0; sym < codes; sym += 1) count[lens[start + sym]] += 1;
  let root = rootRequest;
  let max = MAXBITS;
  while (max >= 1 && count[max] === 0) max -= 1;
  if (root > max) root = max;
  if (max === 0) {
    table[0] = (1 << 8) | 64;
    table[1] = (1 << 8) | 64;
    return 1;
  }
  let min = 1;
  while (min < max && count[min] === 0) min += 1;
  if (root < min) root = min;

  let left = 1;
  for (let len = 1; len <= MAXBITS; len += 1) {
    left = (left << 1) - count[len];
    if (left < 0) return -1;
  }
  if (left > 0 && (type === CODES || max !== 1)) return -1;

  offs[1] = 0;
  for (let len = 1; len < MAXBITS; len += 1) offs[len + 1] = offs[len] + count[len];
  for (let sym = 0; sym < codes; sym += 1) if (lens[start + sym] !== 0) work[offs[lens[start + sym]]++] = sym;

  let base = null;
  let extra = null;
  let match = 20;
  if (type === LENS) { base = LBASE; extra = LEXT; match = 257; } else if (type === DISTS) { base = DBASE; extra = DEXT; match = 0; }

  let huff = 0;
  let sym = 0;
  let len = min;
  let next = 0;
  let curr = root;
  let drop = 0;
  let low = -1;
  let used = 1 << root;
  const mask = used - 1;
  const enough = type === LENS ? ENOUGH_LENS : type === DISTS ? ENOUGH_DISTS : Infinity;
  if (used > enough) return -1;

  for (;;) {
    const w = work[sym];
    let here;
    if (w + 1 < match) here = (w << 16) | ((len - drop) << 8);
    else if (w >= match) here = (base[w - match] << 16) | ((len - drop) << 8) | extra[w - match];
    else here = ((len - drop) << 8) | 96;
    // Replicate the entry over every index whose low (len - drop) bits are this code.
    const incr = 1 << (len - drop);
    let fill = 1 << curr;
    const size = fill;
    do {
      fill -= incr;
      table[next + (huff >>> drop) + fill] = here;
    } while (fill !== 0);
    // The next code, bit-reversed: increment from the top bit down.
    let step = 1 << (len - 1);
    while (huff & step) step >>>= 1;
    huff = step !== 0 ? (huff & (step - 1)) + step : 0;

    sym += 1;
    count[len] -= 1;
    if (count[len] === 0) {
      if (len === max) break;
      len = lens[start + work[sym]];
    }
    if (len > root && (huff & mask) !== low) {
      if (drop === 0) drop = root;
      next += size;
      curr = len - drop;
      left = 1 << curr;
      while (curr + drop < max) {
        left -= count[curr + drop];
        if (left <= 0) break;
        curr += 1;
        left <<= 1;
      }
      used += 1 << curr;
      if (used > enough) return -1;
      low = huff & mask;
      table[low] = (next << 16) | (root << 8) | curr;
    }
  }
  if (huff !== 0) table[next + huff] = ((len - drop) << 8) | 64;
  return root;
}

function fixedTables() {
  const lens = new Uint16Array(320);
  let sym = 0;
  while (sym < 144) lens[sym++] = 8;
  while (sym < 256) lens[sym++] = 9;
  while (sym < 280) lens[sym++] = 7;
  while (sym < 288) lens[sym++] = 8;
  const work = new Uint16Array(320);
  const count = new Uint16Array(MAXBITS + 1);
  const offs = new Uint16Array(MAXBITS + 1);
  const lit = new Uint32Array(ENOUGH_LENS);
  const litBits = buildTable(LENS, lens, 0, 288, lit, 9, work, count, offs);
  for (sym = 0; sym < 32; sym += 1) lens[sym] = 5;
  const dist = new Uint32Array(ENOUGH_DISTS);
  const distBits = buildTable(DISTS, lens, 0, 32, dist, 5, work, count, offs);
  return Object.freeze({ lit, litBits, dist, distBits });
}
// Built once at load and only ever read.
const FIXED = fixedTables();

/**
 * Inflates the raw DEFLATE stream `input`.
 * @param {Uint8Array} input
 * @param {{ maxOutput: number, granule?: number }} options maxOutput: the most bytes the stream may inflate to (at least 1)
 * @returns {{ data: Uint8Array, consumed: number }} the bytes, and how many bytes of `input` the stream took up (what follows
 *   the end of the final block is left unread, as zlib leaves it)
 * @throws {InflateError}
 */
function inflateRaw(input, { maxOutput, granule = DEFAULT_GRANULE } = {}) {
  if (!Number.isSafeInteger(maxOutput) || maxOutput < 1) throw new TypeError('inflateRaw: maxOutput must be a positive integer');
  if (!Number.isSafeInteger(granule) || granule < 1) throw new TypeError('inflateRaw: granule must be a positive integer');
  // The output position at which passing maxOutput is reported (see the header): the end of the chunk that holds byte maxOutput.
  const limit = (Math.floor(maxOutput / granule) + 1) * granule;
  const end = input.length;
  let pos = 0;
  let hold = 0;
  let bits = 0;
  let out = new Uint8Array(Math.min(limit, Math.max(1024, end * 4)));
  let outPos = 0;

  const fail = (message) => { throw new InflateError('DATA_ERROR', message); };
  const tooLarge = () => { throw new InflateError('OUTPUT_LIMIT', `the stream inflates to more than ${maxOutput} bytes`); };
  // The stream needs more input than there is. At the chunk boundary past maxOutput zlib pauses for output space first, and
  // Node then reports the size; anywhere else zlib's answer is that the input ended.
  const starved = () => {
    if (outPos === limit) tooLarge();
    throw new InflateError('UNEXPECTED_END', 'unexpected end of file');
  };
  const room = (n) => {
    if (outPos + n <= out.length) return;
    let size = out.length;
    while (size < outPos + n) size *= 2;
    const grown = new Uint8Array(Math.min(limit, size));
    grown.set(out.subarray(0, outPos));
    out = grown;
  };

  const lens = new Uint16Array(320);
  const work = new Uint16Array(320);
  const count = new Uint16Array(MAXBITS + 1);
  const offs = new Uint16Array(MAXBITS + 1);
  const codeTable = new Uint32Array(128);
  const dynLit = new Uint32Array(ENOUGH_LENS);
  const dynDist = new Uint32Array(ENOUGH_DISTS);

  // Reads up to 15 bits ahead (or to the end of input) and decodes one symbol of `table`, zero-padding past the end of
  // input as zlib does: a code is taken once all of its bits are there, so a stream that ends inside a code is starved
  // rather than misread. Returns the entry with its total bit length in bits 8-15.
  const decode = (table, rootBits) => {
    while (bits < 15 && pos < end) { hold |= input[pos++] << bits; bits += 8; }
    let here = table[hold & ((1 << rootBits) - 1)];
    const op = here & 0xff;
    let length = (here >>> 8) & 0xff;
    if (op !== 0 && (op & 0xf0) === 0) {
      const sub = table[(here >>> 16) + ((hold & ((1 << (length + op)) - 1)) >>> length)];
      length += (sub >>> 8) & 0xff;
      here = (sub & 0xffff00ff) | (length << 8);
    }
    if (length > bits) starved();
    hold >>>= length;
    bits -= length;
    return here;
  };
  const need = (n) => {
    while (bits < n) {
      if (pos >= end) starved();
      hold |= input[pos++] << bits;
      bits += 8;
    }
  };
  const take = (n) => {
    need(n);
    const value = hold & ((1 << n) - 1);
    hold >>>= n;
    bits -= n;
    return value;
  };

  let last = 0;
  do {
    need(3);
    last = take(1);
    const type = take(2);
    if (type === 0) {
      // Stored: drop to the byte boundary; the whole bytes still held were read ahead and are given back to the input.
      bits -= bits & 7;
      pos -= bits >>> 3;
      hold = 0;
      bits = 0;
      if (end - pos < 4) { pos = end; starved(); }
      const length = input[pos] | (input[pos + 1] << 8);
      const nlength = input[pos + 2] | (input[pos + 3] << 8);
      if (length !== (nlength ^ 0xffff)) fail('invalid stored block lengths');
      pos += 4;
      let remaining = length;
      while (remaining > 0) {
        const n = Math.min(remaining, end - pos, limit - outPos);
        if (n === 0) starved();
        room(n);
        out.set(input.subarray(pos, pos + n), outPos);
        outPos += n;
        pos += n;
        remaining -= n;
        if (remaining > 0 && outPos === limit) tooLarge();
      }
      continue;
    }
    let lit = FIXED.lit;
    let litBits = FIXED.litBits;
    let dist = FIXED.dist;
    let distBits = FIXED.distBits;
    if (type === 2) {
      need(14);
      const nlen = take(5) + 257;
      const ndist = take(5) + 1;
      const ncode = take(4) + 4;
      if (nlen > 286 || ndist > 30) fail('too many length or distance symbols');
      for (let i = 0; i < 19; i += 1) lens[ORDER[i]] = i < ncode ? take(3) : 0;
      const codeBits = buildTable(CODES, lens, 0, 19, codeTable, 7, work, count, offs);
      if (codeBits < 0) fail('invalid code lengths set');
      let have = 0;
      while (have < nlen + ndist) {
        const symbol = decode(codeTable, codeBits) >>> 16;
        if (symbol < 16) {
          lens[have++] = symbol;
          continue;
        }
        let value = 0;
        let copy;
        if (symbol === 16) {
          need(2);
          if (have === 0) fail('invalid bit length repeat');
          value = lens[have - 1];
          copy = 3 + take(2);
        } else if (symbol === 17) {
          copy = 3 + take(3);
        } else {
          copy = 11 + take(7);
        }
        if (have + copy > nlen + ndist) fail('invalid bit length repeat');
        while (copy-- > 0) lens[have++] = value;
      }
      if (lens[256] === 0) fail('invalid code -- missing end-of-block');
      litBits = buildTable(LENS, lens, 0, nlen, dynLit, 9, work, count, offs);
      if (litBits < 0) fail('invalid literal/lengths set');
      distBits = buildTable(DISTS, lens, nlen, ndist, dynDist, 6, work, count, offs);
      if (distBits < 0) fail('invalid distances set');
      lit = dynLit;
      dist = dynDist;
    } else if (type === 3) {
      fail('invalid block type');
    }

    for (;;) {
      const here = decode(lit, litBits);
      const op = here & 0xff;
      if (op === 0) {
        if (outPos === limit) tooLarge();
        room(1);
        out[outPos++] = here >>> 16;
        continue;
      }
      if (op & 32) break;
      if (op & 64) fail('invalid literal/length code');
      let length = here >>> 16;
      if (op & 15) length += take(op & 15);
      const d = decode(dist, distBits);
      const dop = d & 0xff;
      if (dop & 64) fail('invalid distance code');
      let distance = d >>> 16;
      if (dop & 15) distance += take(dop & 15);
      // zlib asks for output room before it checks the distance (inflate.c, state MATCH).
      if (outPos === limit) tooLarge();
      if (distance > outPos) fail('invalid distance too far back');
      const n = Math.min(length, limit - outPos);
      room(n);
      let from = outPos - distance;
      if (distance >= n) {
        out.copyWithin(outPos, from, from + n);
        outPos += n;
      } else {
        for (let i = 0; i < n; i += 1) out[outPos++] = out[from++];
      }
      if (n < length) tooLarge();
    }
  } while (!last);

  // zlib pulls input a byte at a time and stops at the end of the final block, so only whole bytes read ahead go back.
  pos -= bits >>> 3;
  if (outPos > maxOutput) tooLarge();
  return { data: outPos === out.length ? out : out.slice(0, outPos), consumed: pos };
}

module.exports = { inflateRaw, InflateError };
