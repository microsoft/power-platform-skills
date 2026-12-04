'use strict';
// The configuration artifacts of an App Spec (environment variables, connection references, Custom APIs, duplicate detection
// rules, the solution's version) at the path the released plugin loaded them from. Their rules live in
// engine/features/configuration/configuration-artifacts.js, made here once, when this module loads (so the write scopes a build
// handed as its own are one set per process, as they always were), over the modules they have always loaded on Node. Each
// supplier requires its module at the moment the rules once did, and the rules read its member off it and call it on it there:
//   createPlan           configuration-create-plan.js
//   createState          configuration-create-state.js
//   writeTransport       configuration-transport.js (at each write)
//   bodyCreates          configuration-body-creates.js
//   passthroughCreates   creates-passthrough.js
//   copyMemory           workspace-configuration-memory.js
//   inventoryRefusals    connection-inventory-refusals.js (none is loaded at start)
// configuration-create-plan.js and configuration-create-bindings.js require this module at top level; it requires neither at top
// level, so neither sees it half built.
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { createConfigurationArtifacts } = require('../../engine/features/configuration/configuration-artifacts.js');

const {
  CONFIGURATION_CREATE_KINDS, configurationAcceptsPort, configurationStableCreates, configurationCreateIntents, configurationCreates,
  configurationTeardownNotes, CONFIGURATION_MIN_VERSION, MAX_PUBLISHED_RULES_PER_TABLE, usesConfiguration, validateConfiguration,
  readDeploymentBindings, planConfiguration, planEnvironmentVariables, planConnectionReferences, planCustomApis, planDuplicateRules,
  planSolutionVersion, applyConfiguration, applyEnvironmentVariables, applyConnectionReferences, applyCustomApis, applyDuplicateRules,
  applySolutionVersion, verifyConfiguration, verifySolutionVersion, classifyFailure, hasConfigurationFields, hasConfigurationDefinitions,
  configurationReadiness, observeConfiguration, connectionInventory, referenceBinding, configurationPageBlockers, configurationContext,
  configurationDestructive, configurationHaltMessage, valueRefusedHint, configurationAuthorizationKeys, authorizeFlags,
  runConfigurationStep, configurationCreateHaltOf, configurationBlocking, configurationPlanItems, configurationIntentOf,
  canonicalConfigurationJson, configurationManagedRecords, readConfigurationForDownload, MEMBERSHIP_TABLES, CHILD_MEMBERSHIP_TABLES,
  CLASSIC_MEMBERSHIP_TYPES, buildArtifact, describes, normalCondition, portableIntent, portKeyOf, ruleStatus,
} = createConfigurationArtifacts({
  createPlan: () => require('./configuration-create-plan.js'),
  createState: () => require('../lib/configuration-create-state.js'),
  writeTransport: () => require('../lib/configuration-transport.js'),
  bodyCreates: () => require('../lib/configuration-body-creates.js'),
  passthroughCreates: () => require('../lib/creates-passthrough.js'),
  copyMemory: () => require('./workspace-configuration-memory.js'),
  inventoryRefusals: () => require('../lib/connection-inventory-refusals.js'),
});

module.exports = {
  CONFIGURATION_CREATE_KINDS,
  configurationAcceptsPort,
  configurationStableCreates,
  configurationCreateIntents,
  configurationCreates,
  configurationTeardownNotes,
  CONFIGURATION_MIN_VERSION,
  MAX_PUBLISHED_RULES_PER_TABLE,
  usesConfiguration,
  validateConfiguration,
  readDeploymentBindings,
  planConfiguration,
  planEnvironmentVariables,
  planConnectionReferences,
  planCustomApis,
  planDuplicateRules,
  planSolutionVersion,
  applyConfiguration,
  applyEnvironmentVariables,
  applyConnectionReferences,
  applyCustomApis,
  applyDuplicateRules,
  applySolutionVersion,
  verifyConfiguration,
  verifySolutionVersion,
  classifyFailure,
  hasConfigurationFields,
  hasConfigurationDefinitions,
  configurationReadiness,
  observeConfiguration,
  connectionInventory,
  referenceBinding,
  configurationPageBlockers,
  configurationContext,
  configurationDestructive,
  configurationHaltMessage,
  valueRefusedHint,
  configurationAuthorizationKeys,
  authorizeFlags,
  runConfigurationStep,
  configurationCreateHaltOf,
  configurationBlocking,
  configurationPlanItems,
  configurationIntentOf,
  canonicalConfigurationJson,
  configurationManagedRecords,
  readConfigurationForDownload,
  MEMBERSHIP_TABLES,
  CHILD_MEMBERSHIP_TABLES,
  CLASSIC_MEMBERSHIP_TYPES,
  buildArtifact,
  describes,
  normalCondition,
  portableIntent,
  portKeyOf,
  ruleStatus,
};
