'use strict';
// A read a test makes of files it wrote itself, waited out for a moment on Windows when it is refused with EPERM, EBUSY or EACCES.
// On a loaded Windows machine a scanner that has just opened a fresh file or folder (antivirus, the search indexer) can make another open of it
// fail for a moment with ERROR_ACCESS_DENIED or ERROR_SHARING_VIOLATION, which Node reports as EPERM, EBUSY or EACCES: the suite saw
// `EPERM: operation not permitted, scandir` on a folder the test had made a moment before, and the same file passed when it was run again.
// Only the test's own look at what it made is waited out — never the code under test, which must meet such refusals itself — and a refusal that
// outlasts the short waits is thrown as it is. Elsewhere such a refusal is not one of the moment, and nothing waits.
const WAITS_MS = [25, 50, 100, 200, 400, 800];
const CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function pastTransientRefusal(read) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return read();
    } catch (error) {
      if (process.platform !== 'win32' || !error || !CODES.has(error.code) || attempt >= WAITS_MS.length) throw error;
      pauseSync(WAITS_MS[attempt]);
    }
  }
}

module.exports = { pastTransientRefusal };
