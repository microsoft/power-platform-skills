'use strict';
// The Node host's entry to the archive reader of engine/codec/zip-read.js — a strict reader of ONE entry of a ZIP archive held
// in memory, and its zlib codec, which `--verify` opens a translation export with (engine/verify/translation-labels.js, bound by host/translation-labels.js). What the archive must be, and every
// refusal, is written there; this file adds what only Node has: zlib, as the codec the engine inflates through, and Buffers.
//
// WHY ZLIB HERE, when the engine carries a pure inflate (engine/codec/inflate.js) that answers what zlib answers on every
// stream — the same bytes, the same refusal, the same words (tests/zip-read-codec.test.js): zlib is native code and inflates
// several times faster, and on Node it is always there. The pure one is for a host that is only ECMAScript.
const zlib = require('node:zlib');
const reader = require('../../engine/codec/zip-read.js');

const { ZipReadError, crc32, MAX_ARCHIVE_BYTES, MAX_ENTRY_BYTES } = reader;

// The codec port (engine/codec/zip-read.js) over Node's zlib. `maxOutputLength` makes zlib stop, with ERR_BUFFER_TOO_LARGE,
// once the output passes the limit, so nothing larger than the limit (and the 16 KiB chunk zlib writes in) is ever built.
// zlib stops at the end of the stream and leaves what follows unread; `engine.bytesWritten` counts the bytes it took (measured on
// Node 20.20 and 22.13: a 42-byte stream followed by 0, 1, 4 or 100 other bytes reports 42 every time), so a stream that ends
// before the data does is told from one that fills it. https://nodejs.org/api/zlib.html#zlibbyteswritten
const ZLIB_CODEC = Object.freeze({
  inflateRaw(bytes, { maxOutput }) {
    try {
      const { buffer, engine } = zlib.inflateRawSync(bytes, { maxOutputLength: maxOutput, info: true });
      return { data: buffer, consumed: engine.bytesWritten };
    } catch (err) {
      if (err && err.code === 'ERR_BUFFER_TOO_LARGE') throw Object.assign(new Error(err.message), { code: 'OUTPUT_LIMIT' });
      throw err;
    }
  },
});

/**
 * The bytes of the entry named `name` of `archive`.
 * @param {Buffer} archive the whole archive
 * @param {string} name the entry's name, as the archive spells it
 * @param {{ maxArchiveBytes?: number, maxEntryBytes?: number, codec?: { inflateRaw: Function } }} [options] codec: zlib
 *   when none is given (engine/codec/zip-read.js has the port and the pure codec)
 * @returns {Buffer}
 * @throws {ZipReadError} when the archive is not one this reads with certainty, or has no such entry, or has two
 */
function readZipEntry(archive, name, { codec = ZLIB_CODEC, ...limits } = {}) {
  if (!Buffer.isBuffer(archive)) throw new ZipReadError('the archive is not a Buffer');
  const data = reader.readZipEntry(archive, name, { ...limits, codec });
  return Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.length);
}

module.exports = { readZipEntry, ZipReadError, crc32, MAX_ARCHIVE_BYTES, MAX_ENTRY_BYTES, ZLIB_CODEC };
