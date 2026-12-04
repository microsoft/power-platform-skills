'use strict';
// The build's runtime for the configuration kinds, at the path the released plugin loaded it from. Its rules live in
// engine/features/configuration/configuration-build.js, made here once, when this module loads (so the views a root selected
// are one set per process, as they always were), over what the module has always used on Node, each as this module loaded it:
//   artifacts      configuration-artifacts.js, the module itself (its members are read off it at each use, as they were)
//   BuildHalt      entity-provision.js's, the class itself (constructed by the rules)
//   RETRY          retry-policy.js's table (NEVER read off it at each use, as it was)
//   createWriter, createState, createPlan, bodyCreates, createRecovery
//                  the modules the module required lazily, each required when the rules first reach for it, so a build without
//                  configuration creates loads none of them
//   parseUrl       new URL(produce()), the global read before its argument is produced, as the module read it
// This module never requires sdk-build.js (that would be a cycle: sdk-build requires this).
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const C = require('../lib/configuration-artifacts.js');
const { BuildHalt } = require('./entity-provision.js');
const { RETRY } = require('./retry-policy.js');
const { createConfigurationBuild } = require('../../engine/features/configuration/configuration-build.js');

const {
  createConfigurationRuntime, createEngineConfigurationRuntime, carriedConfiguration, sweepPendingConfiguration, namedByPages,
} = createConfigurationBuild({
  artifacts: C,
  BuildHalt,
  RETRY,
  createWriter: () => require('../lib/configuration-create-writer.js'),
  createState: () => require('../lib/configuration-create-state.js'),
  createPlan: () => require('../lib/configuration-create-plan.js'),
  bodyCreates: () => require('../lib/configuration-body-creates.js'),
  createRecovery: () => require('../lib/configuration-create-recovery.js'),
  parseUrl: (produce) => new URL(produce()),
});

module.exports = { createConfigurationRuntime, createEngineConfigurationRuntime, carriedConfiguration, sweepPendingConfiguration, namedByPages };
