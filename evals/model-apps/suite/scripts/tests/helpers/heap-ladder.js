'use strict';
// A process-level memory check that holds on every Node a run meets (CI runs Node 20 and 22): never a fixed heap limit, which is a number
// of one Node on one machine, but two paths compared under the SAME limit in the same run. The limit is derived here: the smallest rung
// of a ladder of `--max-old-space-size` values at which the reference path (the direct call, as the command line ran it before) finishes.
// The path under test must then finish at that rung plus a margin the test states. A heap that runs out aborts the process, so "finishes"
// is the child's exit code.

// 8 MB apart: finer rungs measure V8's noise (a run near its limit passes one time in three), coarser ones hide a copy of the rows. 16
// rungs, so a bisection takes four runs: each run is a whole process over many rows, and a check should stay a check, not a benchmark.
const RUNGS = Object.freeze(Array.from({ length: 16 }, (_, i) => 40 + i * 8));

/**
 * The smallest rung at which `passes(rung)` holds, by bisection: a run that finishes under a limit finishes under every larger one.
 * @param {(limitMb: number) => Promise<boolean>} passes runs the reference path in a fresh child under `--max-old-space-size=<limitMb>`
 * @param {readonly number[]} [rungs]
 * @returns {Promise<number>} the rung; rejects when even the largest one fails (the reference path itself is broken, or needs more
 *   than the ladder holds — not something to compare against)
 */
async function smallestPassing(passes, rungs = RUNGS) {
  let low = 0;
  let high = rungs.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (await passes(rungs[mid])) high = mid;
    else low = mid + 1;
  }
  if (low === rungs.length) throw new Error(`heap-ladder: the reference path fails even under ${rungs[rungs.length - 1]} MB`);
  return rungs[low];
}

module.exports = { RUNGS, smallestPassing };
