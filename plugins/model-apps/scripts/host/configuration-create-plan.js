'use strict';
// The closed, flat create units of the default configuration path at the path the released plugin loaded them from. Their
// rules live in engine/features/configuration/configuration-create-plan.js, made here once, when this module loads (so the
// compiled-unit registry is one per process, as it always was), over what the module has always used on Node, each as this
// module loaded it:
//   artifacts            configuration-artifacts.js, the module itself (its members are read off it at each use, as they were)
//   bindings             configuration-create-bindings.js, the module itself, the same way
//   createIntentCatalog  creates-port.js's, called with no receiver as the module called it
// This module may require configuration-artifacts.js and configuration-create-bindings.js at top level; neither of them may
// ever require this one at top level (configuration-create-bindings.js requires configuration-artifacts.js at top level, so
// a require back into this module from there would see a half-built exports object).
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { createIntentCatalog } = require('../lib/creates-port.js');
const A = require('../lib/configuration-artifacts.js');
const B = require('../lib/configuration-create-bindings.js');
const { createConfigurationCreatePlan } = require('../../engine/features/configuration/configuration-create-plan.js');

const {
  CODES, CONFIGURATION_CREATE_KIND_TABLE, CONFIGURATION_CREATE_RECEIPT_KIND_TABLE, validatePublicRow, publicIntentSha256, publicPlanSha256,
  classifyConfigurationMutation, deriveConfigurationCreateIds, captureConfigurationBaseline, compileConfigurationCreateUnit,
  compiledRowRequest, compiledPublicationRequest, compiledUnitOf, publicProjectionFromPost, publicProjectionFromObserved,
  validateRecordedCreateUnit,
} = createConfigurationCreatePlan({
  artifacts: A,
  bindings: B,
  createIntentCatalog: (...args) => createIntentCatalog(...args),
});

module.exports = {
  CODES,
  CONFIGURATION_CREATE_KIND_TABLE,
  CONFIGURATION_CREATE_RECEIPT_KIND_TABLE,
  validatePublicRow,
  publicIntentSha256,
  publicPlanSha256,
  classifyConfigurationMutation,
  deriveConfigurationCreateIds,
  captureConfigurationBaseline,
  compileConfigurationCreateUnit,
  compiledRowRequest,
  compiledPublicationRequest,
  compiledUnitOf,
  publicProjectionFromPost,
  publicProjectionFromObserved,
  validateRecordedCreateUnit,
};
