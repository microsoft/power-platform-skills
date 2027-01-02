'use strict';
// The peak by which a build is compared with a release: the second lowest of the peaks of its runs. A peak is what the heap held at its highest with what nothing had collected yet, so it depends on when V8 last did; why not
// the median and not the lowest is said where it was measured (cli/dispatcher-freeze.test.js, download/download-floors.test.js).
const steadyPeak = (peaks) => [...peaks].sort((a, b) => a - b)[1];

module.exports = { steadyPeak };
