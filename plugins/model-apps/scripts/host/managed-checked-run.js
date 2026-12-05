'use strict';
// The one checked-run registry of this process (engine/managed/checked-run.js, where the run and why it is a brand are written).
// A brand works only while every module that seals, runs or checks a context reaches the SAME registry, so it is made here, once,
// when this module first loads, and every Node module that needs it requires this file: the managed create context (the sealer),
// the root's create drivers and protected hook-up (the run) and the protected configuration seam (the answer check).
// Each export is a local name written out below, so an ES-module importer finds all three (old-path-esm-exports.test.js).
const { createCheckedRuns } = require('../../engine/managed/checked-run.js');

const { sealCheckedRun, checkedRunOf, answeredBy } = createCheckedRuns();

module.exports = { sealCheckedRun, checkedRunOf, answeredBy };
