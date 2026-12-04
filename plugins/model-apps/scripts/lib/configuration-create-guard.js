'use strict';
// The early workspace guard of the default configuration create path (#807), at the path the released plugin loaded it from. Its
// rules live in engine/features/configuration/configuration-create-guard.js, made here once, when this module loads, over what
// the module has always used on Node, each as this module loaded it:
//   BuildHalt                entity-provision.js's, the class itself (constructed by the rules)
//   RETRY                    retry-policy.js's table (NEVER read off it at each use, as it was)
//   files                    the Node files port: path.resolve, fs.lstatSync and fs.readdirSync, each looked up at the call
//   parseUrl                 new URL(produce()), the global read before its argument is produced, as the module read it
//   createRecovery, createState, createPlan, configurationArtifacts, pageBindingTargets, pageBindings
//                            the modules the module required lazily, each required when the rules first reach for it: sdk-build.js
//                            requires this module while it is still loading, and the plan module and configuration-artifacts.js
//                            sit on that same require graph, so a top-level require here could see a half-made module
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const { BuildHalt } = require('../host/entity-provision.js');
const { RETRY } = require('../host/retry-policy.js');
const { filesPort } = require('../host/node/ports/files.js');
const { createConfigurationCreateGuard } = require('../../engine/features/configuration/configuration-create-guard.js');

const {
  createDeclarationsOf, configurationWorkOf, assertConfigurationCreatesClear, acknowledgeQuarantines, assertTeardownClear, toBuildHalt,
} = createConfigurationCreateGuard({
  BuildHalt,
  RETRY,
  files: filesPort(),
  parseUrl: (produce) => new URL(produce()),
  createRecovery: () => require('./configuration-create-recovery.js'),
  createState: () => require('./configuration-create-state.js'),
  createPlan: () => require('./configuration-create-plan.js'),
  configurationArtifacts: () => require('./configuration-artifacts.js'),
  pageBindingTargets: () => require('../../engine/features/pages/page-binding-targets.js'),
  // The table this path's page-bindings.js exports, read off it at each call as the module read it (a caller that replaces that
  // export decides the next call), not the engine contract's own.
  pageBindings: () => {
    const { PAGE_BINDINGS } = require('../host/page-bindings.js');
    return { PAGE_BINDINGS };
  },
});

module.exports = {
  createDeclarationsOf,
  configurationWorkOf,
  assertConfigurationCreatesClear,
  acknowledgeQuarantines,
  assertTeardownClear,
  toBuildHalt,
};
