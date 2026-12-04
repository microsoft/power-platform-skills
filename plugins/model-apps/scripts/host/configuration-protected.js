'use strict';
// Protected configuration (`configurationIdentity: "stable-v1"`), at the path the released plugin loaded it from. Its rules live in
// engine/features/configuration/configuration-protected.js, made here once, when this module loads, over what the module has always
// used on Node, each taken as this module took it:
//   bindings, entrance, artifacts   configuration-create-bindings.js, configuration-value-entrance.js, configuration-artifacts.js,
//                                   the modules themselves (their members are read off them at each use, as they were)
//   defaultApprovalToken            managed-create-context.js's, taken when this module loads
//   attemptProvenUnsent             managed-bindings.js's, taken when this module loads
//   withConfigurationWriteView      configuration-transport.js's, taken when this module loads
//   pendingCode                     managed-bindings.js's CODES.pending, the string itself, read after the transport's function
//                                   and before the protected sets' functions are taken, as the module read it
//   setThroughPort, portSetRefusal, sealOperationSeam, leaseBindingsOf, sealLeasePorts, portValuePair, portCheckedAnswer
//                                   configuration-protected-sets.js's, taken when this module loads
//   wait                            the Node wait (setTimeout, looked up when a wait starts)
//   copyMemory                      workspace-configuration-memory.js, required when a preflight first reaches for it
// Each handed function is called as the module called it: with no receiver and the caller's arguments.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const B = require('../lib/configuration-create-bindings.js');
const E = require('../lib/configuration-value-entrance.js');
const A = require('../lib/configuration-artifacts.js');
const { defaultApprovalToken } = require('../lib/managed-create-context.js');
const { attemptProvenUnsent } = require('../lib/managed-bindings.js');
const { withConfigurationWriteView } = require('../lib/configuration-transport.js');
const pendingCode = require('../lib/managed-bindings.js').CODES.pending;
const {
  setThroughPort, portSetRefusal, sealOperationSeam, leaseBindingsOf, sealLeasePorts, portValuePair, portCheckedAnswer,
} = require('../lib/configuration-protected-sets.js');
const { waitPort } = require('./node/ports/wait.js');
const { createConfigurationProtected } = require('../../engine/features/configuration/configuration-protected.js');

const {
  EDIT_CODE, OPT_IN_CODE, RULE_EDIT_MESSAGE, API_EDIT_MESSAGE, configurationIdentityOf, editVerdict, optInObligations, pendingSweep,
  preflightProtectedConfiguration, protectedConfigurationPort, protectedVerifyPort, restoreProofOf, slotOf, createProtectedConfiguration,
} = createConfigurationProtected({
  bindings: B,
  entrance: E,
  artifacts: A,
  defaultApprovalToken: (...args) => defaultApprovalToken(...args),
  attemptProvenUnsent: (...args) => attemptProvenUnsent(...args),
  withConfigurationWriteView: (...args) => withConfigurationWriteView(...args),
  pendingCode,
  setThroughPort: (...args) => setThroughPort(...args),
  portSetRefusal: (...args) => portSetRefusal(...args),
  sealOperationSeam: (...args) => sealOperationSeam(...args),
  leaseBindingsOf: (...args) => leaseBindingsOf(...args),
  sealLeasePorts: (...args) => sealLeasePorts(...args),
  portValuePair: (...args) => portValuePair(...args),
  portCheckedAnswer: (...args) => portCheckedAnswer(...args),
  ...waitPort(),
  copyMemory: () => require('./workspace-configuration-memory.js'),
});

module.exports = {
  EDIT_CODE,
  OPT_IN_CODE,
  RULE_EDIT_MESSAGE,
  API_EDIT_MESSAGE,
  configurationIdentityOf,
  editVerdict,
  optInObligations,
  pendingSweep,
  preflightProtectedConfiguration,
  // One argument, as it always took: a lease's own bindings reach a port only through its hookup's sealed accessor.
  protectedConfigurationPort: (args) => protectedConfigurationPort(args),
  protectedVerifyPort,
  restoreProofOf,
  slotOf,
  createProtectedConfiguration,
};
