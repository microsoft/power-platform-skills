'use strict';
// What a pattern of the records parity tests (helpers/records-patterns.js and the family patterns beside it) sets aside when it
// makes one word of a side's answer: today's refusal reason or error, the adapter's error, each as [word, code, reason]. Two
// sides that answer 'busy' for different reasons, or 'invalid' for a different record, compare equal by their word alone, so
// a parity test asserts each side's reasons first (helpers/records-harness.js runBoth): what a side noted must be what the case
// declares for that side, and a case that declares nothing must have had nothing noted.
const assert = require('node:assert/strict');

const noted = [];
/** Notes why `word` was answered, and answers it. */
function because(word, code, reason) {
  noted.push([word, code === undefined || code === null ? null : String(code), String(reason === undefined || reason === null ? '' : reason)]);
  return word;
}
/** What was noted since the last take, in order. */
const takeReasons = () => noted.splice(0);

/** `got` as `expected` says: [[word, code, reason RegExp or text], ...]. */
function assertReasons(side, got, expected = []) {
  const shown = JSON.stringify(got);
  assert.equal(got.length, expected.length, `${side}: the reasons its words were made from (it noted ${shown})`);
  expected.forEach(([word, code, reason], i) => {
    assert.deepEqual(got[i].slice(0, 2), [word, code], `${side}: reason ${i + 1}'s word and code (it noted ${shown})`);
    if (reason instanceof RegExp) assert.match(got[i][2], reason, `${side}: reason ${i + 1}`);
    else assert.equal(got[i][2], reason, `${side}: reason ${i + 1}`);
  });
}

module.exports = { because, takeReasons, assertReasons };
