'use strict';
// The shared lifecycle of a protected create set, at the path the released plugin loaded it from. Its rules live in
// engine/managed/managed-create-context.js, made here once, when this module loads, over what the build has always handed them on Node:
//   sealCheckedRun            the checked-run registry of this process (one per process, as it always was)
//   withManagedCreateSetView  managed-create-transport.js's, as this module loaded it
//   readOnlyCapture           managed-bindings.js's, as this module loaded it
// The protected configuration hookup stays here: it makes its context through THIS module's export, looked up when it is called.
// The exports are written out by name (an ES-module importer finds each one by name), so the shape a caller of this path reads is
// the one it always was.
const { readOnlyCapture } = require('../lib/managed-bindings.js');
const { withManagedCreateSetView } = require('../lib/managed-create-transport.js');
const { sealCheckedRun } = require('../lib/managed-checked-run.js');
const { CODES, classifyRecovery, acceptSaved, buildRowPlan, expectedOf, defaultApprovalToken, createManagedCreateContextKit } = require('../../engine/managed/managed-create-context.js');

// Each is handed as an arrow over the function this module loaded: the kit's port set calls a port with the host object as its
// receiver (engine/support/required-ports.js takePorts binds each to it), and the library called its own imports with none.
const { createManagedCreateContext } = createManagedCreateContextKit({
  sealCheckedRun: (...args) => sealCheckedRun(...args),
  withManagedCreateSetView: (...args) => withManagedCreateSetView(...args),
  readOnlyCapture: (...args) => readOnlyCapture(...args),
});

// The protected configuration hookup of one invocation, made the first time an attempt needs it. Its caller (host/sdk-build.js) keeps it
// by its gate, which the CLI makes once per invocation, so every attempt of a whole-build retry (build-model-app.js) shares the one managed
// create context and an answer one attempt received is still known to the next; it checks that latch before it looks this module up, so
// a retry that reuses its hookup looks up and reads nothing, as the build did before the factory moved here. The configuration driver (its
// not-found code and host/configuration-protected.js createProtectedConfiguration) is handed in by the caller as a loader, as every driver's
// knowledge is: this module stays generic and requires no driver, which would also tie it into a require cycle with the driver modules
// that require it.
function protectedConfigurationFor(gate, store, { env, approvals, retirements } = {}, loadDriver) {
  // Made through this module's export, not the local binding, so the context is made by the same factory every other caller reaches
  // (and that the build's reach recordings observe); read before the driver's exports, in the order the build always read them.
  const makeContext = module.exports.createManagedCreateContext;
  const { notFoundCode, createProtectedConfiguration } = loadDriver();
  // The maker's `--authorize adopt:<kind>:...` row approvals (build-model-app.js authorizationKeys), exactly as the preflight printed them.
  const ctx = makeContext({ store, approvals: approvals ? [...approvals] : [], notFoundCode });
  // The API root the SDK prefixes every request with (the bundle uses v9.0): a Custom API change set is admitted only under it.
  // `retirements` are the maker's `--authorize retire:...@<attempt token>` approvals, which only the debt sweep reads (pendingSweep).
  const hookup = createProtectedConfiguration({ store, gate, ctx, apiBase: `${new URL(String(env)).origin}/api/data/v9.0`, retirements: retirements ? [...retirements] : [] });
  return hookup;
}

module.exports = {
  CODES,
  createManagedCreateContext,
  classifyRecovery,
  acceptSaved,
  buildRowPlan,
  expectedOf,
  defaultApprovalToken,
  protectedConfigurationFor,
};
