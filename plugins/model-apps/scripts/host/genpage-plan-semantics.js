'use strict';
// The plan's semantic contract is read in the engine (engine/features/pages/genpage-plan-semantics.js). This Node host module hands it the
// Node host's collation: semanticRecord orders lookup rows, paths and decision ids of one number with `localeCompare`, as it always
// has, so the records — and every semanticsHash over them — keep the order this host gave them before the module left Node.
const engine = require('../../engine/features/pages/genpage-plan-semantics.js');

const collate = (a, b) => a.localeCompare(b);

module.exports = {
  NO_ASSUMPTIONS: engine.NO_ASSUMPTIONS,
  NONE: engine.NONE,
  normalizeValue: engine.normalizeValue,
  readWrittenSemantics: engine.readWrittenSemantics,
  readPreviewSemantics: engine.readPreviewSemantics,
  hasSemanticContract: engine.hasSemanticContract,
  requiredContractProblems: engine.requiredContractProblems,
  semanticRecord: (read) => engine.semanticRecord(read, { collate }),
  compareSemantics: (approvedRead, writtenRead, { promotions = false } = {}) => engine.compareSemantics(approvedRead, writtenRead, { promotions, collate }),
  lookupEvidenceProblems: engine.lookupEvidenceProblems,
  writtenSemanticsProblems: engine.writtenSemanticsProblems,
};
