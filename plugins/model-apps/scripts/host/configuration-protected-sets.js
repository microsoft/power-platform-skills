'use strict';
// The managed sets of a protected configuration item at the path the released plugin loaded them from. Their rules live in
// engine/features/configuration/configuration-protected-sets.js, made here once, when this module loads (so the seams and lease
// ports it keeps are one per process, as they always were), over what the module has always used on Node:
//   answeredBy   managed-checked-run.js's, as this module loaded it, called with no receiver as the module called it
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { answeredBy } = require('../lib/managed-checked-run.js');
const { createConfigurationProtectedSets } = require('../../engine/features/configuration/configuration-protected-sets.js');

const {
  setThroughPort, portSetRefusal, sealOperationSeam, protectedOperationSeam, leaseBindingsOf, sealLeasePorts, protectedLeasePort, portValuePair,
  portCheckedAnswer,
} = createConfigurationProtectedSets({ answeredBy: (...args) => answeredBy(...args) });

module.exports = { setThroughPort, portSetRefusal, sealOperationSeam, protectedOperationSeam, leaseBindingsOf, sealLeasePorts, protectedLeasePort, portValuePair, portCheckedAnswer };
