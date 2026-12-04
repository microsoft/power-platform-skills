'use strict';
// The build root's leases at the path the released plugin loaded them from. Their rules live in engine/build/apply-root-leases.js,
// made here once, when this module loads, over the create drivers this path always used: build-create-drivers.js's
// `createConfigurationInput`, `selectedViewOf` and `managedSetOf`, the process's one drivers instance, so an input a lease makes is
// known to the `selectedViewOf` of this process as it always was. Each is called with no receiver, as the module called it.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
require('../../engine/gates/build-ports.js');
require('../../engine/features/app/app-theme.js');
require('../../engine/build/root-settle.js');
require('../../engine/build/dry-opener.js');
require('../../engine/build/create-port.js');
require('../../engine/build/managed-lifecycle.js');
require('../../engine/support/base64.js');
const { createConfigurationInput, selectedViewOf, managedSetOf } = require('./build-create-drivers.js');
const { createApplyRootLeases, FAMILIES } = require('../../engine/build/apply-root-leases.js');

const { createRootLeases } = createApplyRootLeases({
  createConfigurationInput: (...args) => createConfigurationInput(...args),
  selectedViewOf: (...args) => selectedViewOf(...args),
  managedSetOf: (...args) => managedSetOf(...args),
});

module.exports = { createRootLeases, FAMILIES };
