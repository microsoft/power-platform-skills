'use strict'; // @test area=hosts layer=entry kind=guard
// The memory a command line needs on a large spec, held to a bound. Each case runs one ordinary command line in fresh Node processes
// against the repository's fake Dataverse (helpers/memory-budget.js):
//   - with a fixed V8 old-space budget, where it must complete with the output and the request count of the unconstrained run and
//     leave no scratch or lock behind;
//   - with the young generation held to 1 MiB (--min/--max-semi-space-size) and --trace-gc, where its young-generation collections
//     are counted: a measure of the bytes the run allocated that, unlike a peak or a smallest budget, hardly moves between Node
//     versions and platforms.
// Measured on Windows with Node 20, 22 and 26 (the smallest budget that completed, and the count; the count also for this plugin's
// 2.28.0 release, S, and for the branch before this guard, O, whose admission built and probed a spec several times over):
//   preview r128   completes at 48 on 20, 22 and 26 (40 fails); count 24-39 (S 13, O 4,323-4,547; 457-461 while the preview was
//                  handed the sample rows it never draws)
//   live r128      completes at 72 on 26, at 80 on 20 (not every run) and 22; count 923-950 (S 473, O 4,497; O needs 96)
//   download w31   count 66-81 on 20, 22 and 26 (the branch before the host's decoder reached the engine, 3,245-3,483: it decoded
//                  the earlier spec in JavaScript, a rope of 8 KiB pieces, three times over); w48 68-84 (that branch 4,994-5,349).
//                  Held to the count alone: their smallest budget was a boundary (w31 completed at 80 in most runs only, and one CI
//                  run on Linux Node 22 failed there), and a budget at a path's own boundary is a coin toss, not a guard
// A budget is 1.5 times the worst smallest budget; a count limit is about 1.5 times the highest count, the downloads' three times
// theirs and the preview's (a count that small moves by a few dozen collections between versions). Running a large spec's admission
// again the way O did fails the count by about four times. A case with a count and no budget asserts on its counted run what a bounded
// run asserts but the output (its stdout carries the trace): the requests of the unconstrained run, and nothing left behind.

const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('./helpers/memory-budget.js');
// Loaded here, at the top of the file, so its removal of the temp folders is a hook of the file's root test: loaded first inside one of
// the concurrent cases below, it would be that case's hook and remove the other cases' certificates the moment that case ended.
require('./helpers/temp-dirs.js');

const YOUNG_1MIB = ['--max-semi-space-size=1', '--min-semi-space-size=1'];
const CASES = [
  // A preview renders the spec alone: no request.
  { command: 'preview', input: 'r128', budget: 80, youngAtMost: 120 },
  // A live plan of 128,000 sample rows reads the environment before it plans.
  { command: 'live', input: 'r128', budget: 120, youngAtMost: 1400 },
  // A download over an earlier spec that holds a 31 MiB, or a 48 MiB, inline web resource reads that file back.
  { command: 'download', input: 'w31', youngAtMost: 250 },
  { command: 'download', input: 'w48', youngAtMost: 250 },
];

test('large specs: each command line completes within its budget and allocates no more than it did', { concurrency: true }, async (t) => {
  await Promise.all(CASES.map(({ command, input, budget, youngAtMost }) => t.test(`${command} of ${input}: ${[budget && `completes within ${budget} MiB`, youngAtMost && `at most ${youngAtMost} young collections`].filter(Boolean).join(', ')}`, { timeout: 90000 }, async () => {
    const [free, bounded, counted] = await Promise.all([
      measure({ command, input, traceGc: false }),
      budget ? measure({ command, input, budget, traceGc: false }) : null,
      youngAtMost ? measure({ command, input, nodeFlags: YOUNG_1MIB }) : null,
    ]);
    assert.equal(free.status, 0, `the unconstrained run failed: ${free.stderr.slice(-2000)}`);
    for (const [run, what] of [[bounded, `within ${budget} MiB`], [counted, 'with a 1 MiB young generation']]) {
      if (!run) continue;
      assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests ${what}: ${run.stderr.slice(-2000)}`);
      // The counted run's stdout carries --trace-gc lines, broken where they cross output chunks, so only a bounded run's is compared.
      if (run === bounded) assert.equal(run.stdout, free.stdout);
      assert.equal(run.requests, free.requests);
      assert.deepEqual(run.foreign, []);
      assert.deepEqual(run.leftovers, { temp: [], locks: [] });
    }
    if (counted) assert.ok(counted.youngCollections <= youngAtMost, `${counted.youngCollections} young-generation collections (at most ${youngAtMost})`);
  })));
});
