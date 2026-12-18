'use strict';
// A `node --require` preload that rewrites ONE receipt while a run is reading the records: just before the REWRITE_AT-th time the
// process opens REWRITE_RECEIPT to read it (fs.openSync or fs.readFileSync, whichever the route reads with), the file's bytes have
// REWRITE_FROM replaced by REWRITE_TO — the same length, so only its contents and its modification time change, as a build that
// rewrites the receipt in place does. It is the one interleaving a test can make the same on every run: the run, not a timer, says
// when. The older plan listed the folder and then read each receipt once (so its first read is the one after the listing); the records
// store reads each receipt as it lists and again when the plan uses it (so its second is).
const fs = require('node:fs');
const path = require('node:path');

const target = process.env.REWRITE_RECEIPT && path.resolve(process.env.REWRITE_RECEIPT);
const at = Number(process.env.REWRITE_AT || 1);
const { readFileSync, openSync, writeFileSync } = fs;
let reads = 0;
let busy = false;
// The route may open the receipt by its real path, which is not the path the test was handed when the temporary folder is reached
// through another name (a hosted Windows runner's is an 8.3 name, `C:\Users\RUNNER~1\…`; macOS's is under /var, a link to
// /private/var). So a path is the receipt when it resolves to it, or when both are one real file; the real path is asked only of a
// path with the receipt's own name.
const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const realTarget = target && realOf(target);
const isTarget = (given) => {
  const resolved = path.resolve(given);
  if (resolved.toLowerCase() === target.toLowerCase()) return true;
  return path.basename(resolved) === path.basename(target) && Boolean(realTarget) && realOf(resolved) === realTarget;
};

function reading(given) {
  if (!target || busy || typeof given !== 'string' || !isTarget(given)) return;
  reads += 1;
  if (reads !== at) return;
  busy = true;
  try {
    const before = readFileSync(target, 'utf8');
    if (!before.includes(process.env.REWRITE_FROM)) throw new Error(`rewrite-receipt-preload: the receipt does not hold ${process.env.REWRITE_FROM}`);
    writeFileSync(target, before.replace(process.env.REWRITE_FROM, process.env.REWRITE_TO));
  } finally {
    busy = false;
  }
}
fs.readFileSync = function rewritingRead(given, ...rest) {
  reading(given);
  // A read made inside another read (Node's own readFileSync opening the file) is the same read.
  const was = busy;
  busy = true;
  try { return readFileSync.call(this, given, ...rest); } finally { busy = was; }
};
fs.openSync = function rewritingOpen(given, ...rest) {
  reading(given);
  return openSync.call(this, given, ...rest);
};
