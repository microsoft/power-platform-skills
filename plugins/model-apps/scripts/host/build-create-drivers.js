'use strict';
// The build root's create drivers at the path the released plugin loaded them from. Their rules live in
// engine/build/apply-create-drivers.js, made here ONCE, when this module loads: the registries an instance keeps (each opener's
// state, each configuration input's selection, …) are then one per process, as the module's own were, so every build root of this
// process — and every caller of this path — shares them, as before. The host it is made over is what the module always used on Node:
//   checkedRunOf             managed-checked-run.js's, as this module loaded it, called with no receiver as the module called it
//   protectedOperationSeam   configuration-protected-sets.js's, the same
//   protectedLeasePort       configuration-protected-sets.js's, the same
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
require('../../engine/gates/build-ports.js');
require('../../engine/gates/build-operations.js');
require('../../engine/contract/reconcile-common.js');
const { checkedRunOf } = require('../lib/managed-checked-run.js');
const { protectedOperationSeam, protectedLeasePort } = require('../lib/configuration-protected-sets.js');
require('../../engine/build/row-proof.js');
const { createApplyDrivers } = require('../../engine/build/apply-create-drivers.js');
// The family's reading of a protected operation's answer, kept with the body's protected creates and re-exported here for the root.
const { familyAnswer } = require('../lib/configuration-body-creates.js');

const {
  createCreateDrivers, createConfigurationOpener, createSetDrivers, createConfigurationInput, selectedViewOf, managedSetOf, selectLeasePort,
} = createApplyDrivers({
  checkedRunOf: (...args) => checkedRunOf(...args),
  protectedOperationSeam: (...args) => protectedOperationSeam(...args),
  protectedLeasePort: (...args) => protectedLeasePort(...args),
});

module.exports = { createCreateDrivers, createConfigurationOpener, createSetDrivers, createConfigurationInput, selectedViewOf, managedSetOf, selectLeasePort, familyAnswer };
