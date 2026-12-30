'use strict';
// A `node --expose-gc --require` preload for the batch journal's recovery memory check (data-fix-batch-journal-memory.test.js), loaded
// BEFORE helpers/data-fix-org-preload.js: it measures what settling a stopped send holds of its OWN - the auxiliary memory of
// engine/data/fix-batch-settle.js reconcileSend, which must not grow by more than a few dozen bytes a plan row.
//
// Only the time inside reconcileSend is read: at every file read or write it makes (each chunk of the journal, or of a result written
// before the stop, as it is read; each part of a settled result as it is written; the result entry) and as it returns, the LIVE heap is
// read after a full collection, together with the memory outside it - `external` (Buffers, typed arrays, their backing stores) - so a
// copy held in either is seen. What the settling holds of its own is the largest reading less the smallest: the smallest is the plan
// and what its caller holds, which the settling never lets go of before it is done. (Not the reading as it starts: its caller then
// still holds values it lets go of during the settling - 9 MB of them at 50,000 rows - which would hide as much of the settling's own.)
// Written to the file DATA_FIX_HEAP_OUT names as the process exits:
//   { "auxBytes": 3670016, "startBytes": 59426129, "lowBytes": 50266138, "peakBytes": 53936154, "samples": 3002, "settled": 1 }
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

if (typeof global.gc !== 'function') throw new Error('data-fix-settle-heap-preload: run node with --expose-gc');
// Loaded here, before data/fix-batch-log.js takes `createReconciler` from it (by destructuring, as that module is loaded), so the
// reconciler it makes is the one wrapped below.
const settle = require(path.resolve(PLUGIN_ROOT, 'engine', 'data', 'fix-batch-settle.js'));

let inside = false;
let start = 0;
let low = Infinity;
let peak = 0;
let samples = 0;
let settled = 0;
const reading = () => {
  global.gc();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
};
const sample = () => {
  if (!inside) return;
  samples += 1;
  const bytes = reading();
  low = Math.min(low, bytes);
  peak = Math.max(peak, bytes);
};

const createReconciler = settle.createReconciler;
settle.createReconciler = (deps) => {
  const reconciler = createReconciler(deps);
  return {
    ...reconciler,
    reconcileSend(...args) {
      start = reading();
      inside = true;
      try {
        return reconciler.reconcileSend(...args);
      } finally {
        sample();
        inside = false;
        settled += 1;
      }
    },
  };
};

const { readSync, writeSync, writeFileSync } = fs;
fs.readSync = function sampledReadSync(...args) {
  sample();
  return readSync.apply(this, args);
};
fs.writeSync = function sampledWriteSync(...args) {
  sample();
  return writeSync.apply(this, args);
};
fs.writeFileSync = function sampledWriteFileSync(...args) {
  sample();
  return writeFileSync.apply(this, args);
};

// How many batches' outcomes the settling holds AT ONCE (DATA_FIX_OWNERSHIP=1). Each outcome record the journal is parsed into inside
// reconcileSend - the record, its rows array and each row - is tied to one new DecodedBatch through a WeakMap, so the DecodedBatch lives
// exactly as long as the settling still holds any part of that batch. Right after each such parse the live DecodedBatch objects are
// counted (v8.queryObjects collects garbage first): the largest count is the most batches held at once. A settling that lets each batch
// go before it parses the next reads 1, however many batches the journal holds.
//   { ..., "decodedBatches": 99, "peakDecodedBatches": 1 }
let decodedBatches = 0;
let peakDecodedBatches = 0;
if (process.env.DATA_FIX_OWNERSHIP === '1') {
  const v8 = require('node:v8');
  class DecodedBatch {}
  const owners = new WeakMap();
  const parse = JSON.parse;
  JSON.parse = function ownedParse(...args) {
    const value = parse.apply(this, args);
    if (inside && value && typeof value === 'object' && value.event === 'outcome') {
      const batch = new DecodedBatch();
      owners.set(value, batch);
      if (Array.isArray(value.rows)) {
        owners.set(value.rows, batch);
        for (const row of value.rows) if (row && typeof row === 'object') owners.set(row, batch);
      }
      decodedBatches += 1;
      peakDecodedBatches = Math.max(peakDecodedBatches, v8.queryObjects(DecodedBatch, { format: 'count' }));
    }
    return value;
  };
}

process.on('exit', () => {
  writeFileSync(process.env.DATA_FIX_HEAP_OUT, JSON.stringify({ auxBytes: peak - low, startBytes: start, lowBytes: low, peakBytes: peak, samples, settled, decodedBatches, peakDecodedBatches }));
});
