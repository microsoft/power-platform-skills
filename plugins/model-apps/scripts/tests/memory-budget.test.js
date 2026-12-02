'use strict'; // @test area=hosts layer=entry kind=guard
// The memory a command line needs on a large spec, held to a bound: each case runs one ordinary command line twice in a fresh Node
// process against the repository's fake Dataverse (helpers/memory-budget.js) — once with Node's default heap, once with a fixed V8
// old-space budget — and the budgeted run must complete with the same output, the same number of requests and nothing left behind.
// A change that makes the engine route hold a large spec once more than it does today (a second copy at admission, a decoded copy of
// a downloaded file kept beside its bytes) fails here instead of on a maker's machine.
//
// Each budget is about 1.5 times the smallest of 48, 64, 80 and 96 MiB the command line completed in when the budget was set (noted
// beside each case; the plugin's 2.28.0 release completed each of them in 48 or 64), so the margin absorbs the differences between
// Node versions and runners, and only a regression of the size of a spec-sized copy crosses it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { measure } = require('./helpers/memory-budget.js');

const CASES = [
  // A preview renders the spec alone: no request.
  { command: 'preview', input: 'r128', budget: 72 }, // 48
  { command: 'lint', input: 'r128', budget: 96 }, // 64
  // A live plan of 128,000 sample rows reads the environment before it plans.
  { command: 'live', input: 'r128', budget: 120 }, // 80
  { command: 'verify', input: 'r128', budget: 96 }, // 64
  // A download over an earlier spec that holds a 31 MiB inline web resource reads that file back.
  { command: 'download', input: 'w31', budget: 120 }, // 80 (64 in some runs)
];

for (const { command, input, budget } of CASES) {
  test(`${command} of ${input} completes within ${budget} MiB as it does with the default heap`, { timeout: 120000 }, async () => {
    const free = await measure({ command, input, traceGc: false });
    assert.equal(free.status, 0, `the unconstrained run failed: ${free.stderr.slice(-2000)}`);
    const bounded = await measure({ command, input, budget, traceGc: false });
    assert.equal(bounded.status, 0, `exit ${bounded.status} after ${bounded.requests} requests within ${budget} MiB: ${bounded.stderr.slice(-2000)}`);
    assert.equal(bounded.stdout, free.stdout);
    assert.equal(bounded.requests, free.requests);
    assert.deepEqual(bounded.foreign, []);
    assert.deepEqual(bounded.leftovers, { temp: [], locks: [] });
  });
}
