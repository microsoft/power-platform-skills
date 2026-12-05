'use strict';
// The Node binding of the build's deferred workflow effect gate (engine/gates/deferred-workflow-gate.js, where the stand-in and
// why the client needs one are written). It hands the engine this process's maker of a store's gate (host/workflow-effect-context.js
// createWorkflowEffectGate, which hashes with Node's crypto), taken once when this module loads, so the call surface is the one the
// module had: createDeferredWorkflowGate(), no argument.
const { createWorkflowEffectGate } = require('./workflow-effect-context.js');
const engine = require('../../engine/gates/deferred-workflow-gate.js');

function createDeferredWorkflowGate() {
  return engine.createDeferredWorkflowGate({ makeGate: createWorkflowEffectGate });
}

module.exports = { createDeferredWorkflowGate };
