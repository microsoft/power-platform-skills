'use strict';
// A `node --expose-gc --require` preload for the data fix's memory check (data-fix-memory.test.js), loaded BEFORE
// helpers/data-fix-org-preload.js: it records the LIVE heap — what is still held after a full collection — at every moment a data fix
// holds the most, and writes the largest to the file DATA_FIX_HEAP_OUT names as the process exits:
//   every request the az client sends (the plan's reads, the apply's batches), and every file written synchronously (the plan, its
//   review, each result the apply records): the request and the plan's rows are held then, and the review and the plan's JSON are made.
// A collection before each reading makes it the memory a path holds, not when V8 last collected: the same run reads the same, so two
// paths can be compared by a few megabytes. File: `{ "peakMb": 23.4, "samples": 812 }`.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const client = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));

if (typeof global.gc !== 'function') throw new Error('data-fix-heap-preload: run node with --expose-gc');
let peak = 0;
let samples = 0;
const sample = () => {
  global.gc();
  samples += 1;
  peak = Math.max(peak, process.memoryUsage().heapUsed);
};

const createAzHttpClient = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => createAzHttpClient(origin, {
  ...deps,
  request: (options) => {
    sample();
    return deps.request(options);
  },
});
const { writeFileSync, writeSync } = fs;
fs.writeFileSync = function sampledWriteFileSync(...args) {
  sample();
  return writeFileSync.apply(this, args);
};
fs.writeSync = function sampledWriteSync(...args) {
  sample();
  return writeSync.apply(this, args);
};

process.on('exit', () => {
  writeFileSync(process.env.DATA_FIX_HEAP_OUT, JSON.stringify({ peakMb: Number((peak / 1048576).toFixed(2)), samples }));
});
