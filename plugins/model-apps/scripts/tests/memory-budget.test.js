'use strict'; // @test area=hosts layer=entry kind=guard
// The memory a command line needs on a large spec, held relative to the same command on a small spec, measured in the same test on
// the same Node (helpers/memory-budget.js `small`: one table, a few rows, no inline resource). Each case runs one ordinary command
// line in fresh Node processes against the repository's fake Dataverse:
//   - unconstrained, for its output and request count, and the reference's, for its peak heap;
//   - with a V8 old-space limit of the reference's peak plus a stated margin, where it must complete with the unconstrained run's
//     output and requests and leave no scratch or lock behind — so a path that again needs a larger limit than its own fails here,
//     on whatever Node runs it, without a fixed heap number that sits at the path's own boundary;
//   - with the young generation held to 1 MiB (--min/--max-semi-space-size) and --trace-gc, where its young-generation collections
//     are counted against the reference's: a measure of the bytes allocated that hardly moves between Node versions and platforms.
// Measured on Windows (count relative to the reference, and the limit each needs; the reference's default peak is 19 MiB for the
// preview, 42 for the live plan, 44 for the download, and its count 25, 54 and 68):
//   preview r128   1.0x (the branch before the preview dropped the sample rows it never draws: 18x); completes at 48 MiB
//   live r128      17.5x (the branch before the engine host dropped its request copies: 83x); completes at 72-80 MiB
//   download w31   1.0-1.2x (the branch before the host decoder reached the engine: 48-51x); completes at 40 MiB (that branch: 80)
//   download w48   1.0-1.2x (that branch: 73-78x); completes at 48 MiB (that branch: 128)
//   download pw48  1.2x (that branch: 73x); completes at 64 MiB (that branch fails at 64, 80 and 128 and leaves its staged pages)
// Each count limit leaves at least 40% head-room over the highest measured ratio and fails the earlier branch by over twice. Each
// limit's margin leaves at least 20 MiB over the largest smallest limit measured; the downloads' at least 44 MiB (about 108 MiB in
// all), as one run of w48 under heavy machine load aborted at the reference's peak + 32 MiB, where 14 runs after it, 10 of them at
// once, passed: a limit near what a path is seen to need is that coin toss again. The earlier download needed 128 MiB at w48.

const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('./helpers/memory-budget.js');
// Loaded here, at the top of the file, so its removal of the temp folders is a hook of the file's root test: loaded first inside one of
// the concurrent cases below, it would be that case's hook and remove the other cases' certificates the moment that case ended.
require('./helpers/temp-dirs.js');

const YOUNG_1MIB = ['--max-semi-space-size=1', '--min-semi-space-size=1'];
// margin: MiB over the reference's peak for the bounded run; countTimes: young collections at most this many times the reference's.
const CASES = [
  // A preview renders the spec alone: no request.
  { command: 'preview', input: 'r128', margin: 48, countTimes: 3 },
  // A live plan of 128,000 sample rows reads the environment before it plans.
  { command: 'live', input: 'r128', margin: 64, countTimes: 25 },
  // A download over an earlier spec that holds a 31 MiB, or a 48 MiB, inline web resource reads that file back.
  { command: 'download', input: 'w31', margin: 64, countTimes: 3 },
  { command: 'download', input: 'w48', margin: 64, countTimes: 3 },
  // The same over an app with pages, whose earlier spec holds a 48 MiB SVG: the pages are staged on disk before the spec is published.
  { command: 'download', input: 'pw48', margin: 64, countTimes: 3 },
];

const references = new Map();
const referenceOf = (command) => {
  if (!references.has(command)) {
    references.set(command, Promise.all([
      measure({ command, input: 'small', traceGc: false }),
      measure({ command, input: 'small', nodeFlags: YOUNG_1MIB }),
    ]).then(([free, counted]) => {
      assert.equal(free.status, 0, `the reference ${command} of small failed: ${free.stderr.slice(-2000)}`);
      assert.equal(counted.status, 0, `the counted reference ${command} of small failed: ${counted.stderr.slice(-2000)}`);
      assert.ok(counted.youngCollections > 0, 'the reference counted its collections');
      return { peakMiB: free.peakMiB, youngCollections: counted.youngCollections };
    }));
  }
  return references.get(command);
};

test('large specs: each command line completes within its reference plus a margin and allocates about what its reference does', { concurrency: true }, async (t) => {
  await Promise.all(CASES.map(({ command, input, margin, countTimes }) => t.test(`${command} of ${input}: completes within the small reference's peak + ${margin} MiB, at most ${countTimes}x its young collections`, { timeout: 90000 }, async () => {
    const reference = await referenceOf(command);
    const budget = Math.ceil(reference.peakMiB + margin);
    const [free, bounded, counted] = await Promise.all([
      measure({ command, input, traceGc: false }),
      measure({ command, input, budget, traceGc: false }),
      measure({ command, input, nodeFlags: YOUNG_1MIB }),
    ]);
    assert.equal(free.status, 0, `the unconstrained run failed: ${free.stderr.slice(-2000)}`);
    for (const [run, what] of [[bounded, `within ${budget} MiB (reference peak ${reference.peakMiB} + ${margin})`], [counted, 'with a 1 MiB young generation']]) {
      assert.equal(run.status, 0, `exit ${run.status} after ${run.requests} requests ${what}: ${run.stderr.slice(-2000)}`);
      // The counted run's stdout carries --trace-gc lines, broken where they cross output chunks, so only a bounded run's is compared.
      if (run === bounded) assert.equal(run.stdout, free.stdout);
      assert.equal(run.requests, free.requests);
      assert.deepEqual(run.foreign, []);
      assert.deepEqual(run.leftovers, { temp: [], locks: [] });
    }
    const limit = countTimes * reference.youngCollections;
    assert.ok(counted.youngCollections <= limit, `${counted.youngCollections} young-generation collections (at most ${countTimes} x the reference's ${reference.youngCollections} = ${limit})`);
  })));
});
