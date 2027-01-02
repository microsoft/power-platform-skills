'use strict'; // @test area=engine-core layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What a stopped data fix may send again, decided from the outcome its batch journal recorded for the batch it stopped at - over a
// product of the facts an outcome record carries: every combination of the values helpers/data-fix-batch-outcomes.js selects (its
// outcomes, `sent`, statuses and row tokens; a batch of one row with each token, and a batch of two with each of 53 selected pairs - not
// every pair), sorted there, in its own words, into three classes. Each combination is written as the outcome of the first batch of a
// real stopped apply, and the folder is resumed:
//   'left'      (the SDK writes it; this build resumes it) sends the rows it left not attempted and the rows after it, in order, and never
//               a row whose outcome was anything else;
//   'deferred'  (the SDK writes it; recovery from it is deferred - a row answered 3xx, an answer above 599) and
//   null        (the SDK cannot write it) are refused (DATA_FIX_JOURNAL_UNREADABLE) with nothing written to the service and every byte of
//               the folder as it was.
// Each class runs without a result written before the stop. With one, every case but the 'left' ones runs (so a batch of one runs
// fewer cases with a result than without, and so does a batch of two): a 'left' case's kept result is the stopped apply's own, written
// for another outcome, so its refusal would prove nothing about the outcome - those results run from the SDK's own output in
// data-fix-batch-journal-settle.test.js. The 'deferred' answers run from the SDK's own output in data-fix-batch-journal-deferred.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { CASES, emitted, label, casesOf } = require('../helpers/data-fix-batch-outcomes.js');

const CASES_RUN = path.join(SORTED_TESTS_DIR, 'helpers', 'data-fix-batch-outcomes.js');
// The cases run in several processes at once (helpers/data-fix-batch-outcomes.js says why), one apply each.
const PROCESSES = Math.max(2, Math.min(6, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) - 1));

function resumedIn(batchSize, keepResult, slice, of) {
  return new Promise((resolve, reject) => {
    const child = fork(CASES_RUN, [batchSize, keepResult ? 1 : 0, slice, of].map(String), { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let answer = null;
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('message', (m) => { answer = m; child.disconnect(); });
    child.on('error', reject);
    child.on('exit', (code) => (answer ? resolve(answer) : reject(new Error(`the cases' process ended (${code}) without an answer: ${stderr}`))));
  });
}

test('the product of an outcome\'s facts holds the combinations the SDK writes - those this build resumes and those it defers - and many more it never writes', () => {
  const left = CASES.filter((c) => c.action === 'left');
  const deferred = CASES.filter((c) => c.action === 'deferred');
  assert.ok(left.length >= 60, `${left.length} combinations the SDK writes and this build resumes`);
  assert.ok(deferred.length >= 4, `${deferred.length} combinations the SDK writes whose recovery is deferred`);
  assert.ok(CASES.length - left.length - deferred.length > 20 * left.length, `${CASES.length} combinations`);
  // The SDK's own answers data-fix-batch-journal-deferred.test.js runs: a row answered 302 beside rows throttled, in a `$batch` answered
  // row by row; a `$batch` answered 600. Each is written by the SDK, and its recovery is deferred - not called impossible.
  assert.equal(emitted('done', 'absent', 'absent', ['UA3', 'NA']), 'deferred');
  assert.equal(emitted('done', 'absent', 'absent', ['UA3']), 'deferred');
  assert.equal(emitted('unknown', 'absent', 600, ['U=', 'U=']), 'deferred');
  assert.equal(emitted('unknown', 'absent', 600, ['U=']), 'deferred');
  // A refusal of the whole batch that its HTTP status says succeeded is not one the SDK writes, in either kind of send.
  for (const tokens of [['NA'], ['NA', 'NA']]) assert.equal(emitted('refused', 'absent', 200, tokens), null);
  assert.equal(new Set(CASES.map(label)).size, CASES.length, 'each combination once');
});

for (const batchSize of [1, 2]) {
  for (const keepResult of [false, true]) {
    const count = casesOf(batchSize, keepResult).length;
    const classes = ['left', 'deferred', null].map((k) => casesOf(batchSize, keepResult).filter((c) => c.action === k).length);
    test(`resumed after the first batch's outcome: the ${count} combinations of a batch of ${batchSize} (${classes[0]} resumed, ${classes[1]} deferred, ${classes[2]} never written) ${keepResult ? 'other than those resumed, with a result written before the stop' : 'without a result written before the stop'}`, { timeout: 900000 }, async () => {
      const answers = await Promise.all(Array.from({ length: PROCESSES }, (_, slice) => resumedIn(batchSize, keepResult, slice, PROCESSES)));
      assert.equal(answers.reduce((n, a) => n + a.resumed, 0), count, 'every combination resumed');
      assert.deepEqual(answers.flatMap((a) => a.failures), []);
    });
  }
}
