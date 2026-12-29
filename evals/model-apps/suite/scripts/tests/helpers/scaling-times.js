'use strict';
// The times of one work at two sizes, for a test that holds their ratio under a bound: linear growth passes it, the square does not.
//
// WALL TIME ALONE CANNOT TELL A SLOW READER FROM A BUSY MACHINE, however often it is repeated. A load that comes and goes leaves gaps: the short sample fits into one of them, the long one never does, so
// the least of its readings stays high. Seen in CI: 166 ms for 256 KB, 2094 ms for 1 MB, a ratio of 12.6 from a linear reader. Measured with the test and four busy processes on one core (900 ms busy,
// 300 ms idle): 226 ms and 2462 ms of wall time, a ratio of 10.9, and 219 ms and 890 ms of CPU time, a ratio of 4.1. (A load that never pauses slows both sizes alike.)
// CPU time leaves out what the machine did meanwhile, but it has two faults of its own:
//   - it counts every thread of the process, so garbage collection on threads of its own can push it above the wall time: the lower of the two is taken;
//   - Windows counts it in steps of its clock, about 16 ms (https://learn.microsoft.com/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes), so it is read as the mean of all
//     samples plus two steps shared among them: never less than was used, which would make a small side too small.
// The same bound is applied to BOTH sides: with the wall time of the small side and the CPU time of the large one, a loaded machine would pass a quadratic reader.
// The same file is in model-apps and in pcf (scripts/validate-plugin-copies.js).
const { performance } = require('node:perf_hooks');

const CPU_STEP_MS = process.platform === 'win32' ? 16 : 1;
// The first pair decides only when it is this far under the bound: one sample of the small side, its first run and two whole steps of the clock in it, can read half as long again as it is.
const CLEARLY = 2 / 3;

// The CPU time of the last measureMs, for scalingTimes: a sample that answers a number of another kind (a count of steps) has none.
let lastCpu = null;

function measureMs(run) {
  const used = process.cpuUsage();
  const started = performance.now();
  run();
  const wall = performance.now() - started;
  const { user, system } = process.cpuUsage(used);
  lastCpu = (user + system) / 1000;
  return wall;
}

// The samples of one size: the least wall time, and the mean CPU time (null when a sample was not taken by measureMs).
function side(sample) {
  let wall = Infinity;
  let cpu = 0;
  let samples = 0;
  return {
    take() {
      lastCpu = null;
      wall = Math.min(wall, sample());
      cpu = cpu === null || lastCpu === null ? null : cpu + lastCpu;
      samples += 1;
    },
    wall: () => wall,
    time: () => (cpu === null ? wall : Math.min(wall, (cpu + 2 * CPU_STEP_MS) / samples)),
  };
}

/**
 * `small` and `large` each take one sample (measureMs) and answer it. The first `atLeast` pairs are kept when they pass clearly, by wall time and by CPU time; otherwise `pairs` of them are taken, in alternating
 * order. Each side's own time is compared, not the most favorable pair. A test whose small side takes a few milliseconds, where one pause can hide a square, asks for more than one pair `atLeast`.
 * @param {() => number} small
 * @param {() => number} large
 * @param {{ maxRatio: number, minSmall?: number, maxLarge?: number, atLeast?: number, pairs?: number }} bounds
 * @returns {{ tSmall: number, tLarge: number, ratio: number }}
 */
function scalingTimes(small, large, { maxRatio, minSmall = 0, maxLarge = Infinity, atLeast = 1, pairs = 5 }) {
  const [s, l] = [side(small), side(large)];
  const holds = (tSmall, tLarge) => tLarge / Math.max(tSmall, minSmall) < maxRatio * CLEARLY && tLarge < maxLarge;
  const take = (from, to) => { for (let pair = from; pair < to; pair += 1) for (const one of pair % 2 ? [l, s] : [s, l]) one.take(); };
  take(0, atLeast);
  if (!(holds(s.wall(), l.wall()) && holds(s.time(), l.time()))) take(atLeast, pairs);
  const [tSmall, tLarge] = [s.time(), l.time()];
  return { tSmall, tLarge, ratio: tLarge / Math.max(tSmall, minSmall) };
}

module.exports = { measureMs, scalingTimes };
