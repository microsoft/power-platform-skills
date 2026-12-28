'use strict';

const { performance } = require('node:perf_hooks');

function measureMs(run) {
  const started = performance.now();
  run();
  return performance.now() - started;
}

// A pause adds time to a sample. Keep the first pair if it passes; otherwise alternate order and
// take each side's minimum across five pairs. Use both minima, not the most favorable ratio.
function scalingTimes(small, large, { maxRatio, minSmall = 0, maxLarge = Infinity }) {
  let tSmall = small();
  let tLarge = large();
  const ratio = () => tLarge / Math.max(tSmall, minSmall);
  if (!(ratio() < maxRatio && tLarge < maxLarge)) {
    for (let pair = 1; pair < 5; pair += 1) {
      if (pair % 2) tLarge = Math.min(tLarge, large());
      tSmall = Math.min(tSmall, small());
      if (!(pair % 2)) tLarge = Math.min(tLarge, large());
    }
  }
  return { tSmall, tLarge, ratio: ratio() };
}

module.exports = { measureMs, scalingTimes };
