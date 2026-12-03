'use strict';
// The send-once request boundary of a protected create set, at the path the released plugin loaded it from. The rules live
// in engine/managed/managed-create-transport.js and read through a host; this module is that host on Node, made once when the
// module loads:
//   parseUrl, bytesText   as managed-create-batch.js hands them (new URL; a Buffer's UTF-8 text, else undefined)
//   apiPath               workflow-effect-context.js apiPath, as this module loaded it
//   notStartedAnswer,     managed-feature-contract.js's, looked up there each time a rejection is read, as this module
//   dataverseErrorCode    always did (that module loads this one, so it is not loaded here)
// One instance answers every caller of this path in a process, as the module's one set of functions did.
// The exports are written out by name (an ES-module importer finds each one by name), so the shape a caller of this path reads is the one it always was.
const { apiPath } = require('./workflow-effect-context.js');
const { MISMATCH, composeWriteGates, inManagedCreateSet, sentProjection, createManagedCreateTransport } = require('../../engine/managed/managed-create-transport.js');
// Loaded here, where the released module loaded it, so a command loads its modules in the order it always did
// (sdk-build-entry.test.js); nothing of it is read here.
require('./managed-create-batch.js');

const { createDeferredManagedCreateGate, runWithManagedCreateSet, managedCreateSetFacets, withManagedCreateSetView, answerOf } = createManagedCreateTransport({
  parseUrl: (text) => new URL(text),
  bytesText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : undefined),
  apiPath: (url) => apiPath(url),
  notStartedAnswer: (req, res) => {
    const { notStartedAnswer } = require('./managed-feature-contract.js');
    return notStartedAnswer(req, res);
  },
  dataverseErrorCode: (body) => {
    const { dataverseErrorCode } = require('./managed-feature-contract.js');
    return dataverseErrorCode(body);
  },
});

module.exports = {
  MISMATCH,
  createDeferredManagedCreateGate,
  runWithManagedCreateSet,
  managedCreateSetFacets,
  withManagedCreateSetView,
  composeWriteGates,
  inManagedCreateSet,
  sentProjection,
  answerOf,
};
