'use strict';
// Declared business process flows on the managed settlement, bound to the Node route: engine/features/process-flows/bpf-settlement.js holds
// every rule and says why; it reads nothing of the process. It is handed the route's managed feature contract and workflow effect
// context — the library bindings' single instances, so this route keeps one of each per process (their halt-once memory and
// second-attempt pins depend on that) — and the library's workflow driver (lib/workflow-drive.js), the one both settlements share.
const {
  createBpfSettlement,
  validateDeclaredBpf,
  isDeclaredBpf,
  bpfKey,
  projectBpf,
  editsOf,
  structureErrors,
  wholeBodyErrors,
  EDIT_REFUSED_REMEDY,
  PROOF_SCHEMA,
} = require('../../engine/features/process-flows/bpf-settlement.js');

const { settleDeclaredBpf } = createBpfSettlement({
  contract: require('../lib/managed-feature-contract.js'),
  workflowEffect: require('../lib/workflow-effect-context.js'),
  drive: require('../lib/workflow-drive.js'),
});

module.exports = {
  settleDeclaredBpf,
  validateDeclaredBpf,
  isDeclaredBpf,
  bpfKey,
  projectBpf,
  editsOf,
  structureErrors,
  wholeBodyErrors,
  EDIT_REFUSED_REMEDY,
  PROOF_SCHEMA,
};
