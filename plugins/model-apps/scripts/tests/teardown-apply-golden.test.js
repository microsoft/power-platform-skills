'use strict'; // @test area=teardown layer=unit kind=golden
// The teardown apply decides, per kind, what a delete that fails does: a 403, 409, 429 or 5xx answer, a cut connection or a timeout,
// a row already gone, a dependency or system-managed refusal, the last main form, a lost transaction — which rows are counted deleted,
// absent or skipped, which error is passed on, and that no row after a failed one is sent. It deletes in a user's environment.
// Pinned as a golden of plain data (engine/tests/helpers/teardown-apply-vectors.js makes them), captured from the module before it
// moved, so a move or a port change that alters one verdict, call, wait or word fails. Regenerate (only for an intended change) with
// UPDATE_GOLDENS=1. The comparison ignores how git checked the golden out (LF or CRLF).
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertGolden, normalizeEol, GOLDEN_DIR } = require('./helpers/golden.js');
const fs = require('node:fs');
const path = require('node:path');
const { applyVectors, vectorText } = require('../../engine/tests/helpers/teardown-apply-vectors.js');
const runGuard = require('../../engine/teardown/run-guard.js');

const NAME = 'teardown-apply-vectors.json';

// The command line's timer is the global one, looked up at each wait: replaced here so a wait settles at once and says how long it was.
async function withRecordedTimer(body) {
  const waits = [];
  const real = global.setTimeout;
  global.setTimeout = (fn, ms) => { waits.push(ms); return real(fn, 0); };
  try {
    return await body(waits);
  } finally {
    global.setTimeout = real;
  }
}

test('teardown apply vectors match the golden (Node, the command line binding)', async () => {
  const subject = require('../lib/sdk-teardown.js');
  const vectors = await withRecordedTimer((waits) => applyVectors(subject, runGuard, waits));
  assertGolden(NAME, vectorText(vectors));
});

test('the golden compares the same under a CRLF checkout', () => {
  // Whichever way this checkout wrote the file, both spellings of it compare equal to the LF text the test makes.
  const lf = fs.readFileSync(path.join(GOLDEN_DIR, NAME), 'utf8').replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.notEqual(crlf, lf);
  assert.equal(normalizeEol(crlf), lf);
  assert.equal(normalizeEol(lf), lf);
});
