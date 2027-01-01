'use strict';
// Preloaded (`node --require`) into a test file of the suite so that every archive it reads is inflated by the pure decoder of
// engine/codec instead of Node's zlib — the way scripts/tests/engine-core/zip-read-codec.test.js runs the suite's existing archive tests
// as a host without zlib would run them:
//   - scripts/host/zip-read.js reads through PURE_CODEC (the codec port, as a bare host supplies it);
//   - `zlib.inflateRawSync` itself answers from engine/codec/inflate.js, with Node's contract (`maxOutputLength`, `info`, and
//     the same errors and codes), for the inflating that does not go through the port: the vendored SDK's promotion codec
//     (scripts/host/node/promotion-codec.js NODE_CODEC), which the SDK holds privately.
// With ZIP_CODEC_RECORD_DIR set, each distinct read of host/zip-read.js is written there — the archive, the name and limits
// asked, and the answer — so the test can ask the same of zlib and of a bare JavaScript context; and how often each of the two
// was used is written there when the process exits, so the test knows the run went through them at all.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { constants: { MAX_LENGTH } } = require('node:buffer');
const { inflateRaw } = require('../../../../../../plugins/model-apps/engine/codec/inflate.js');
const { PURE_CODEC } = require('../../../../../../plugins/model-apps/engine/codec/zip-read.js');
const shim = require('../../../../../../plugins/model-apps/scripts/host/zip-read.js');
const { outcomeOf } = require('./archive-corpus.js');

const recordDir = process.env.ZIP_CODEC_RECORD_DIR;
const counts = { readZipEntry: 0, inflateRawSync: 0 };
const seen = new Set();

const read = shim.readZipEntry;
shim.readZipEntry = function readZipEntryPure(archive, name, options = {}) {
  counts.readZipEntry += 1;
  const limits = { ...options };
  delete limits.codec;
  if (recordDir && Buffer.isBuffer(archive)) {
    const key = crypto.createHash('sha256').update(archive).update(JSON.stringify([name, limits])).digest('hex');
    if (!seen.has(key)) {
      seen.add(key);
      fs.writeFileSync(path.join(recordDir, `${key}.zip`), archive);
      const outcome = outcomeOf((a, n, l) => read(a, n, { ...l, codec: PURE_CODEC }), { archive, name, limits });
      fs.writeFileSync(path.join(recordDir, `${key}.json`), JSON.stringify({ name, limits, outcome }));
    }
  }
  return read(archive, name, { ...options, codec: PURE_CODEC });
};

// Node's errors, as lib/zlib.js raises them: a data error carries zlib's message and code Z_DATA_ERROR, a stream cut short
// "unexpected end of file" and Z_BUF_ERROR, and passing maxOutputLength a RangeError ERR_BUFFER_TOO_LARGE.
zlib.inflateRawSync = function inflateRawSyncPure(input, options = {}) {
  counts.inflateRawSync += 1;
  const bytes = typeof input === 'string' ? Buffer.from(input) : input;
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const max = options.maxOutputLength === undefined ? MAX_LENGTH : options.maxOutputLength;
  let result;
  try {
    result = inflateRaw(view, { maxOutput: max });
  } catch (err) {
    if (err.code === 'OUTPUT_LIMIT') throw Object.assign(new RangeError(`Cannot create a Buffer larger than ${max} bytes`), { code: 'ERR_BUFFER_TOO_LARGE' });
    if (err.code === 'UNEXPECTED_END') throw Object.assign(new Error(err.message), { code: 'Z_BUF_ERROR', errno: -5 });
    throw Object.assign(new Error(err.message), { code: 'Z_DATA_ERROR', errno: -3 });
  }
  const buffer = Buffer.from(result.data.buffer, result.data.byteOffset, result.data.length);
  return options.info ? { buffer, engine: { bytesWritten: result.consumed } } : buffer;
};

// Named by a random id as well as the pid: the test starts its runs one after another, and Windows on a busy machine can give the next run the
// pid the last one just freed, whose counts it would then overwrite — the test saw one count file too few.
if (recordDir) process.on('exit', () => fs.writeFileSync(path.join(recordDir, `counts-${process.pid}-${crypto.randomUUID()}.json`), JSON.stringify(counts)));
