'use strict';
// The engine route's part of the build command's deps at the path the released plugin loaded it from. Its rules live in
// engine/build/apply-deps.js, made here once, when this module loads, over keep-primary.js's `keepPrimary`, called with no receiver and
// no report as the module called it (so a later failure is still reported to stderr). The exports are written out by name, so the
// shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
require('../../engine/build/entry-pair.js');
const { keepPrimary } = require('./keep-primary.js');
const { createApplyDeps, ENGINE_MADE } = require('../../engine/build/apply-deps.js');

const { engineBuildDeps, withoutRootOwned, verifyReaders } = createApplyDeps({
  keepPrimary: (...args) => keepPrimary(...args),
});

module.exports = { engineBuildDeps, withoutRootOwned, verifyReaders, ENGINE_MADE };
