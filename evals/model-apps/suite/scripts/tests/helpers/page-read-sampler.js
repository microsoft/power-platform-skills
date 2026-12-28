'use strict';
// Preloaded (`--require`, through a one-line preload the test writes) into a command line run by helpers/memory-budget.js measure(), to
// read what the process keeps live while its pages phase reads the page sources for the first time (memory-budget.test.js): before
// each of the first `pages` reads of a `PageN.tsx` file (fs.readFileSync, the files port's readBytes on Node) it collects garbage twice
// and records the heap and the external memory (Buffers) left, less what was left before the first of them. Those reads are the pages
// phase's parser check, which reads every page source once before the build reads any again (pages-check-route.test.js). At the next
// read of a page source the check is over: the readings are written to `file` as a JSON array and the process ends there (exit 0), as
// nothing after it is measured. A larger `pages` takes the readings on into the build's own scan, which reads every source once more, in
// order (memory-budget.test.js, the pages scan). The command line is started with helpers/page-check-retention.js MEASURING_NODE_FLAGS, which says why.
const fs = require('node:fs');
const path = require('node:path');
const v8 = require('node:v8');
const vm = require('node:vm');

module.exports = function samplePageReads(file, pages) {
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  const live = () => { gc(); gc(); const { heapUsed, external } = process.memoryUsage(); return heapUsed + external; };
  const readings = [];
  let before = null;
  const realReadFileSync = fs.readFileSync;
  fs.readFileSync = function readFileSync(target, ...rest) {
    if (typeof target === 'string' && /^Page\d+\.tsx$/.test(path.basename(target))) {
      if (readings.length === pages) {
        fs.writeFileSync(file, JSON.stringify(readings));
        process.exit(0);
      }
      const now = live();
      if (before === null) before = now;
      readings.push(now - before);
    }
    return realReadFileSync.call(this, target, ...rest);
  };
};
