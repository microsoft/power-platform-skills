'use strict';
// The workflow writes of a declared workflow family, bound to the Node route: engine/features/process-flows/workflow-drive.js holds every rule
// and says why; it reads nothing of the process. It is handed the route's managed feature contract and workflow effect context —
// the library bindings' single instances, so this route keeps one of each per process (their halt-once memory and second-attempt
// pins depend on that) — and the Node URL parser (contract-host.js parseUrlFacts, the parse retry-policy.js hands its engine half).
// The contract is handed as the binding's module object: the driver reads `withWorkflowEffect` off it at each send, so a test that
// wraps it there sees every call, as before the split.
const {
  createWorkflowDrive,
  bindWorkflowPort,
  workflowPortBound,
  workflowLifecycleRunner,
  activationDraftAt,
  completionBytesFor,
  completionWithin,
  COMPLETION_TOO_LARGE,
  HASH_BOUND,
  NAME_BOUND,
  createCopyGuard,
  answeredRefusal,
  causeChain,
  leavesOutcomeOpen,
  isTypedFinal,
  coded,
  STATE_BODY,
  ACTIVE,
  DRAFT,
} = require('../../engine/features/process-flows/workflow-drive.js');
const { parseUrlFacts } = require('./contract-host.js');

const { createWorkflowDriver } = createWorkflowDrive({
  contract: require('./managed-feature-contract.js'),
  workflowEffect: require('./workflow-effect-context.js'),
  url: Object.freeze({ parse: parseUrlFacts }),
});

module.exports = {
  createWorkflowDriver,
  bindWorkflowPort,
  workflowPortBound,
  workflowLifecycleRunner,
  activationDraftAt,
  completionBytesFor,
  completionWithin,
  COMPLETION_TOO_LARGE,
  HASH_BOUND,
  NAME_BOUND,
  createCopyGuard,
  answeredRefusal,
  causeChain,
  leavesOutcomeOpen,
  isTypedFinal,
  coded,
  STATE_BODY,
  ACTIVE,
  DRAFT,
};
