'use strict';
// The engine route's build root at the path the released plugin loaded it from. Its rules live in engine/build/apply-root.js, made
// here once, when this module loads, over what the module always used on Node: build-protected-hookup.js's `createProtectedHookup`
// and build-root-leases.js's `createRootLeases` (both over the process's one create-drivers instance), and the connection-inventory
// refusal brand of lib/connection-inventory-refusals.js — still required only when a refusal is marked or an error tested, not with
// the root, so a build whose connection inventory never fails never loads it. Each is called with no receiver, as the module did.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
// Required in the order the module required them before its rules moved, so a command loads every module where it always did
// (sdk-build-entry.test.js): the engine modules required bare here are the rules' own, loaded first only for their place.
require('../../engine/gates/write-root.js');
require('../../engine/gates/build-workflow-gate.js');
require('../../engine/gates/build-ports.js');
const { createProtectedHookup } = require('./build-protected-hookup.js');
require('../../engine/build/root-bootstrap.js');
const { createRootLeases } = require('./build-root-leases.js');
const { createApplyRoot, COMMAND_CONSTRUCTION } = require('../../engine/build/apply-root.js');

const { createBuildHost, composeBuildHost } = createApplyRoot({
  createProtectedHookup: (...args) => createProtectedHookup(...args),
  createRootLeases: (...args) => createRootLeases(...args),
  inventoryRefusal: (error) => require('../lib/connection-inventory-refusals.js').inventoryRefusal(error),
  isInventoryRefusal: (error) => require('../lib/connection-inventory-refusals.js').isInventoryRefusal(error),
});

module.exports = { createBuildHost, composeBuildHost, COMMAND_CONSTRUCTION };
