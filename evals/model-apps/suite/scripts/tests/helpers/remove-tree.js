'use strict';
// Removes a folder a test made, waiting out a Windows refusal of the moment.
//
// On Windows a folder can refuse removal for a moment after a child process that used it exits (EBUSY, EPERM, ENOTEMPTY while a scanner or
// a detached hook still holds a file in it). rm's own maxRetries does not cover that on Node 20 and 22: their JavaScript rimraf retries only
// the folder it was handed, and a folder inside it that answers EBUSY is thrown at once (a hosted runner saw `rmdir '…\run\run\app'`), so
// the whole removal is asked again here, about five seconds in all. Elsewhere a removal is not refused for a moment, and nothing waits.
// A folder held for longer still fails: a test must not leave one behind (scripts/run-tests.js).
const fs = require('node:fs');

const WAITS_MS = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
const CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function removeTreeSync(dir) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !CODES.has(error.code) || attempt >= WAITS_MS.length) throw error;
      pauseSync(WAITS_MS[attempt]);
    }
  }
}

module.exports = { removeTreeSync };
