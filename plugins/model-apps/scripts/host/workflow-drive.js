'use strict';
// The workflow writes of a declared workflow family, bound to the Node route: engine/features/process-flows/workflow-drive.js holds every rule
// and says why; it reads nothing of the process. It is handed the route's managed feature contract and workflow effect context —
// the library bindings' single instances, so this route keeps one of each per process (their halt-once memory and second-attempt
// pins depend on that) — and the Node URL parser (contract-host.js parseUrlFacts, the parse retry-policy.js hands its engine half).
// The driver takes the contract's `withWorkflowEffect` once, when it is made; what it takes here is one stable forwarder that looks the
// binding's export up at each send and calls it through the module object, as the released module did, so a test that wraps the
// export there sees every call, and its receiver, as before the split.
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
const { parseUrlFacts } = require('../lib/contract-host.js');
const contract = require('../lib/managed-feature-contract.js');

const { createWorkflowDriver } = createWorkflowDrive({
  contract: Object.freeze({ withWorkflowEffect: function withWorkflowEffect(...args) { return contract.withWorkflowEffect(...args); } }),
  workflowEffect: require('../lib/workflow-effect-context.js'),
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
