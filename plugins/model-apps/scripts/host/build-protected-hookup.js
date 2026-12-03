'use strict';
// The build root's protected configuration hookup at the path the released plugin loaded it from. Its rules live in
// engine/build/apply-protected-hookup.js, made here once, when this module loads, over what the module always used on Node:
//   checkedRunOf      managed-checked-run.js's, as this module loaded it, called with no receiver as the module called it
//   selectLeasePort   build-create-drivers.js's, the process's one drivers instance (whose registries the root's leases share)
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
const { checkedRunOf } = require('../lib/managed-checked-run.js');
require('../../engine/gates/build-ports.js');
const { selectLeasePort } = require('./build-create-drivers.js');
const { createApplyProtectedHookup } = require('../../engine/build/apply-protected-hookup.js');

const { createProtectedHookup } = createApplyProtectedHookup({
  checkedRunOf: (...args) => checkedRunOf(...args),
  selectLeasePort: (...args) => selectLeasePort(...args),
});

module.exports = { createProtectedHookup };
