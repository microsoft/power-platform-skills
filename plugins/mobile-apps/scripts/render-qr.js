#!/usr/bin/env node
'use strict';

/**
 * Generates a scannable QR code PNG directly from a URL or text string using only
 * Node.js built-ins (no `qrcode` npm package or registry fetch required).
 *
 * Usage:
 *   node scripts/render-qr.js --text "http://192.168.1.42:19006/" --output ".expo/metro-qr.png"
 *   node scripts/render-qr.js --text "http://192.168.1.42:19006/" --output ".expo/metro-qr.png" --scale 8 --margin 4
 *
 * Implements ISO/IEC 18004 Byte-mode QR Codes (Versions 1–20, Error Correction Level M,
 * up to 666 UTF-8 bytes) and writes a standard 1-bit grayscale PNG via `node:zlib`.
 *
 * Why this exists: `@microsoft/power-apps-native-host` prints an ASCII QR to the terminal
 * via `qrcode-terminal`, and published templates do not ship the `qrcode` PNG CLI binary.
 * Keeping QR PNG rendering in the plugin ensures build-plan HTML and chat QR handoffs
 * work offline across every published template release and OS.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// ─── ISO/IEC 18004 Table 9 — Error Correction Level M (Versions 1–20) ────────
// Each row: [ecCodewordsPerBlock, group1Blocks, group1DataCw, group2Blocks, group2DataCw].
// Index 0 is unused so version v maps directly to EC_M_BLOCKS[v].
// Spec: ISO/IEC 18004:2015 Table 9.
const EC_M_BLOCKS = [
  null,
  [10, 1, 16, 0, 0],   // v1:  16 data cw (14 bytes)
  [16, 1, 28, 0, 0],   // v2:  28 data cw (26 bytes)
  [26, 1, 44, 0, 0],   // v3:  44 data cw (42 bytes)
  [18, 2, 32, 0, 0],   // v4:  64 data cw (62 bytes)
  [24, 2, 43, 0, 0],   // v5:  86 data cw (84 bytes)
  [16, 4, 27, 0, 0],   // v6: 108 data cw (106 bytes)
  [18, 4, 31, 0, 0],   // v7: 124 data cw (122 bytes)
  [22, 2, 38, 2, 39],  // v8: 154 data cw (152 bytes)
  [22, 3, 36, 2, 37],  // v9: 182 data cw (180 bytes)
  [26, 4, 43, 1, 44],  // v10: 216 data cw (213 bytes; 16-bit char count starts here)
  [30, 1, 50, 4, 51],  // v11: 254 data cw (251 bytes)
  [22, 6, 36, 2, 37],  // v12: 290 data cw (287 bytes)
  [22, 8, 37, 1, 38],  // v13: 334 data cw (331 bytes)
  [24, 4, 40, 5, 41],  // v14: 365 data cw (362 bytes)
  [24, 5, 41, 5, 42],  // v15: 415 data cw (412 bytes)
  [28, 7, 45, 3, 46],  // v16: 453 data cw (450 bytes)
  [28, 10, 46, 1, 47], // v17: 506 data cw (503 bytes)
  [26, 9, 43, 4, 44],  // v18: 563 data cw (560 bytes)
  [26, 3, 44, 11, 45], // v19: 627 data cw (624 bytes)
  [26, 3, 41, 13, 42], // v20: 669 data cw (666 bytes)
];

// Alignment pattern center coordinates per version (ISO/IEC 18004 Annex E Table E.1).
const ALIGNMENT_POSITIONS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

// ─── GF(2^8) Arithmetic & Reed-Solomon (primitive polynomial 0x11D) ──────────

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

/** Reed-Solomon generator polynomial of degree `degree`: prod_{i=0..degree-1} (x - alpha^i). */
function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

// ─── Bitstream Encoding (Byte Mode, Level M) ─────────────────────────────────

function selectVersion(byteLength) {
  for (let v = 1; v < EC_M_BLOCKS.length; v += 1) {
    const [, g1, d1, g2, d2] = EC_M_BLOCKS[v];
    const dataCodewords = g1 * d1 + g2 * d2;
    const countBits = v < 10 ? 8 : 16;
    // 4 mode bits + countBits + payload bytes must fit within dataCodewords * 8 bits.
    if (4 + countBits + byteLength * 8 <= dataCodewords * 8) return v;
  }
  throw new Error(`QR payload is ${byteLength} bytes; maximum supported is 666 bytes.`);
}

function encodeCodewords(payload, version) {
  const [ecPerBlock, g1, d1, g2, d2] = EC_M_BLOCKS[version];
  const totalDataCw = g1 * d1 + g2 * d2;
  const bits = [];
  const pushBits = (value, width) => {
    for (let shift = width - 1; shift >= 0; shift -= 1) bits.push((value >>> shift) & 1);
  };

  // Mode indicator 0100 = Byte mode (ISO/IEC 18004 Table 2).
  pushBits(0b0100, 4);
  pushBits(payload.length, version < 10 ? 8 : 16);
  for (const byte of payload) pushBits(byte, 8);

  // Up to 4 terminator zero bits, then pad to byte boundary.
  const capacityBits = totalDataCw * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  let cwIndex = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i + b];
    dataCw[cwIndex++] = byte;
  }
  // Alternate standard pad codewords 0xEC and 0x11 (ISO/IEC 18004 §7.4.9).
  let padToggle = 0;
  while (cwIndex < totalDataCw) {
    dataCw[cwIndex++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  // Split into RS blocks and compute EC codewords per block.
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1; i += 1) {
    const block = dataCw.subarray(offset, offset + d1);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
    offset += d1;
  }
  for (let i = 0; i < g2; i += 1) {
    const block = dataCw.subarray(offset, offset + d2);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
    offset += d2;
  }

  // Interleave data codewords, then EC codewords (ISO/IEC 18004 §7.6).
  const maxDataLen = Math.max(d1, d2);
  const interleaved = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved.push(block[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i += 1) {
    for (const block of ecBlocks) interleaved.push(block[i]);
  }
  return Uint8Array.from(interleaved);
}

// ─── Matrix Construction, Masking & Format/Version Information ───────────────

/** 15-bit BCH(15, 5) format info for EC Level M (indicator 00) and mask 0..7. */
function formatInfoBits(mask) {
  // ISO/IEC 18004 Table 12: EC Level M indicator is 0b00, so 5-bit data is `(0b00 << 3) | mask`.
  const data = mask & 0x7;
  let rem = data << 10;
  const poly = 0x537; // x^10 + x^8 + x^5 + x^4 + x^2 + x + 1
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

/** 18-bit BCH(18, 6) version info for versions 7..40 (ISO/IEC 18004 Annex D). */
function versionInfoBits(version) {
  let rem = version << 12;
  const poly = 0x1f25; // x^12 + x^11 + x^10 + x^9 + x^8 + x^5 + x^2 + 1
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - 12);
  }
  return (version << 12) | rem;
}

function buildBaseMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (row, col, dark) => {
    if (row < 0 || row >= size || col < 0 || col >= size) return;
    modules[row][col] = dark ? 1 : 0;
    isFunction[row][col] = 1;
  };

  // Three 7x7 finder patterns + 1-module light separators.
  const placeFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        setFunc(top + dy, left + dx, dist !== 2 && dist !== 4);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns along row 6 and column 6.
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunc(6, i, dark);
    setFunc(i, 6, dark);
  }

  // Alignment patterns (versions >= 2), skipping positions overlapping finders.
  const centers = ALIGNMENT_POSITIONS[version];
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cy <= 8 && cx <= 8) || (cy <= 8 && cx >= size - 9) || (cy >= size - 9 && cx <= 8)) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(cy + dy, cx + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas and place the fixed dark module at (size - 8, 8).
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) setFunc(8, size - 1 - i, false);
  for (let i = 0; i < 7; i += 1) setFunc(size - 1 - i, 8, false);
  setFunc(size - 8, 8, true);

  // Version info blocks (versions >= 7).
  if (version >= 7) {
    const vBits = versionInfoBits(version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { size, modules, isFunction };
}

function placeDataBits(base, codewords) {
  const { size, modules, isFunction } = base;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column 6.
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx;
        if (isFunction[row][col]) continue;
        let dark = 0;
        if (bitIndex < totalBits) {
          dark = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[row][col] = dark;
      }
    }
    upward = !upward;
  }
}

function writeFormatInfo(modules, size, mask) {
  const bits = formatInfoBits(mask);
  // Bit 0 is LSB, bit 14 is MSB (ISO/IEC 18004 Figure 25).
  for (let i = 0; i <= 5; i += 1) modules[8][i] = (bits >>> (14 - i)) & 1;
  modules[8][7] = (bits >>> 8) & 1;
  modules[8][8] = (bits >>> 7) & 1;
  modules[7][8] = (bits >>> 6) & 1;
  for (let i = 9; i < 15; i += 1) modules[14 - i][8] = (bits >>> (14 - i)) & 1;

  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = (bits >>> i) & 1;
  for (let i = 0; i < 7; i += 1) modules[size - 7 + i][8] = (bits >>> (14 - i)) & 1;
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** ISO/IEC 18004 §7.8.3.1 penalty score (lower is better). */
function penaltyScore(modules, size) {
  let score = 0;

  // Rule 1: 5+ consecutive same-color modules in a row or column.
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of the same color.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = modules[r][c];
      if (color === modules[r][c + 1] && color === modules[r + 1][c] && color === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side.
  const isPattern = (get, offset) => {
    const a = get(offset); const b = get(offset + 1); const c = get(offset + 2);
    const d = get(offset + 3); const e = get(offset + 4); const f = get(offset + 5);
    const g = get(offset + 6); const h = get(offset + 7); const i = get(offset + 8);
    const j = get(offset + 9); const k = get(offset + 10);
    return (a === 1 && b === 0 && c === 1 && d === 1 && e === 1 && f === 0 && g === 1 && h === 0 && i === 0 && j === 0 && k === 0)
      || (a === 0 && b === 0 && c === 0 && d === 0 && e === 1 && f === 0 && g === 1 && h === 1 && i === 1 && j === 0 && k === 1);
  };
  for (let r = 0; r < size; r += 1) {
    const row = modules[r];
    for (let c = 0; c <= size - 11; c += 1) {
      if (isPattern((idx) => row[idx], c)) score += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r <= size - 11; r += 1) {
      if (isPattern((idx) => modules[idx][c], r)) score += 40;
    }
  }

  // Rule 4: Balance of dark vs. light modules around 50%.
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) darkCount += modules[r][c];
  }
  const deviation = Math.abs(darkCount * 20 - size * size * 10);
  score += Math.floor(deviation / (size * size)) * 10;

  return score;
}

/** Encodes UTF-8 `text` into a QR matrix `{ version, size, modules }`. */
function encodeQr(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('QR text must be a non-empty string.');
  }
  const payload = Buffer.from(text, 'utf8');
  const version = selectVersion(payload.length);
  const codewords = encodeCodewords(payload, version);
  const base = buildBaseMatrix(version);
  placeDataBits(base, codewords);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const fn = MASK_FNS[mask];
    const candidate = base.modules.map((row, r) => {
      const copy = Uint8Array.from(row);
      for (let c = 0; c < base.size; c += 1) {
        if (!base.isFunction[r][c] && fn(r, c)) copy[c] ^= 1;
      }
      return copy;
    });
    writeFormatInfo(candidate, base.size, mask);
    const score = penaltyScore(candidate, base.size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return { version, size: base.size, mask: bestMask, modules: bestModules };
}

// ─── Minimal Stdlib PNG Encoder (1-bit Grayscale, No Dependencies) ───────────

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Renders a QR matrix to a crisp 1-bit grayscale PNG Buffer (black modules on white
 * background with a standard 4-module quiet zone).
 */
function qrToPng(qr, { scale = 8, margin = 4 } = {}) {
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) {
    throw new Error('--scale must be an integer between 1 and 64.');
  }
  if (!Number.isInteger(margin) || margin < 0 || margin > 32) {
    throw new Error('--margin must be an integer between 0 and 32.');
  }

  const totalModules = qr.size + margin * 2;
  const imgSize = totalModules * scale;
  const rowBytes = Math.ceil(imgSize / 8);
  const raw = Buffer.alloc((rowBytes + 1) * imgSize);

  for (let py = 0; py < imgSize; py += 1) {
    const rowStart = py * (rowBytes + 1);
    raw[rowStart] = 0; // PNG filter type 0 (None).
    const mr = Math.floor(py / scale) - margin;
    const isQuietRow = mr < 0 || mr >= qr.size;
    // Start every pixel white (bit = 1 in 1-bit grayscale: 0 = black, 1 = white).
    raw.fill(0xff, rowStart + 1, rowStart + 1 + rowBytes);
    if (isQuietRow) continue;

    const moduleRow = qr.modules[mr];
    for (let mc = 0; mc < qr.size; mc += 1) {
      if (!moduleRow[mc]) continue;
      const startX = (mc + margin) * scale;
      for (let dx = 0; dx < scale; dx += 1) {
        const px = startX + dx;
        raw[rowStart + 1 + (px >>> 3)] &= ~(1 << (7 - (px & 7)));
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(imgSize, 0);
  ihdr.writeUInt32BE(imgSize, 4);
  ihdr[8] = 1; // Bit depth: 1 bit per pixel
  ihdr[9] = 0; // Color type: 0 (Grayscale)
  ihdr[10] = 0; // Compression: deflate
  ihdr[11] = 0; // Filter: adaptive
  ihdr[12] = 0; // Interlace: none

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderQrPngFile({ text, output, scale = 8, margin = 4 }) {
  if (typeof output !== 'string' || output.trim().length === 0) {
    throw new Error('QR output path must be a non-empty string.');
  }
  const qr = encodeQr(text);
  const png = qrToPng(qr, { scale, margin });
  const target = path.resolve(output);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, png);
  return {
    status: 'ok',
    output: target,
    version: qr.version,
    modules: qr.size,
    width: (qr.size + margin * 2) * scale,
    bytes: png.length,
  };
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

function parseIntArg(flag, raw) {
  // Reject empty or non-integer strings explicitly (`Number("")` would otherwise silently become 0).
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${flag} must be a non-negative integer.`);
  }
  return Number(raw);
}

function parseArgs(argv) {
  const options = { scale: 8, margin: 4 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--text' && argv[i + 1] !== undefined) options.text = argv[++i];
    else if (arg === '--output' && argv[i + 1] !== undefined) options.output = argv[++i];
    else if (arg === '--scale' && argv[i + 1] !== undefined) options.scale = parseIntArg('--scale', argv[++i]);
    else if (arg === '--margin' && argv[i + 1] !== undefined) options.margin = parseIntArg('--margin', argv[++i]);
    else throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  if (!options.text) throw new Error('--text is required.');
  if (!options.output) throw new Error('--output is required.');
  return options;
}

if (require.main === module) {
  try {
    const result = renderQrPngFile(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { EC_M_BLOCKS, encodeQr, formatInfoBits, qrToPng, renderQrPngFile, versionInfoBits };
