'use strict';
// Declared business rules on the managed settlement, bound to the Node route: engine/features/process-flows/rule-settlement.js holds every
// rule and says why; it reads nothing of the process. It is handed the route's managed feature contract and workflow effect
// context — the library bindings' single instances, so this route keeps one of each per process (their halt-once memory and
// second-attempt pins depend on that) — the library's workflow driver (lib/workflow-drive.js), the one both settlements share, and
// the Node URL parser (contract-host.js parseUrlFacts).
const {
  createRuleSettlement,
  compileRuleIntent,
  ruleShapeErrors,
  validateDeclaredRule,
  isDeclaredRule,
  ruleKey,
  projectRule,
  editsOf,
  wholeBodyErrors,
  EDIT_REFUSED_REMEDY,
  PROOF_SCHEMA,
} = require('../../engine/features/process-flows/rule-settlement.js');
const { parseUrlFacts } = require('../lib/contract-host.js');

const { settleDeclaredRule, isAvailabilityRefusal } = createRuleSettlement({
  contract: require('../lib/managed-feature-contract.js'),
  workflowEffect: require('../lib/workflow-effect-context.js'),
  drive: require('../lib/workflow-drive.js'),
  url: Object.freeze({ parse: parseUrlFacts }),
});

module.exports = {
  settleDeclaredRule,
  compileRuleIntent,
  ruleShapeErrors,
  validateDeclaredRule,
  isDeclaredRule,
  ruleKey,
  projectRule,
  editsOf,
  wholeBodyErrors,
  isAvailabilityRefusal,
  EDIT_REFUSED_REMEDY,
  PROOF_SCHEMA,
};
