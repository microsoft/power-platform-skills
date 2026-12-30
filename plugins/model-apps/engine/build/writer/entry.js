'use strict';
// The build's body behind engine/build/entry-pair.js: the build lease around an apply, and one attempt.
// Moved from host/sdk-build.js unchanged.

// The build lease an apply holds is the lease port's (engine/ports/leases.js; on the local route host/app-operation-lease.js).
const { takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults } = require('../../ports/writer.js');
const { takeStoreMembers, storeAsksNothing } = require('../../ports/managed-bindings-store.js');
const { PHASES, grantsInBuild } = require('../../support/stages.js');
const { commandStateSpecHalt } = require('../../features/commands/command-state-run.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { commandStateModeOf } = require('./command-states.js');
const { settleHaltDebts } = require('./halt-debts.js');
const { runSdkBuildPhases } = require('./run.js');
const { buildEntryOver } = require('./call-inputs.js');
const { managesTables, reachesViews, callsConfigurationRuntime, callsProtectedHookup } = require('./when-used.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
// Grant admission is loaded only for a build that grants (engine/support/stages.js grantsInBuild), so one that grants nothing loads exactly
// the modules it always did.
const requireAdmission = (spec, opts, where, invocation) => {
  if (opts && opts.apply && grantsInBuild(spec, opts.phases)) require('../grant-admission.js').requireAdmission(spec, opts, where, invocation);
};

const { body: runSdkBuild, check: checkSdkBuild } = buildEntryOver({
  takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults, takeStoreMembers, storeAsksNothing, PHASES, commandStateSpecHalt, appUniqueName,
  commandStateModeOf, settleHaltDebts, runSdkBuildPhases, managesTables, reachesViews, callsConfigurationRuntime, callsProtectedHookup, requestClientOf, requireAdmission,
  // Each loaded where the entry first needs it, as before: a build that never does loads none of them.
  refusedCode: () => require('../entry-pair.js').BUILD_ENTRY_CODES.REFUSED,
  refuseParserlessBuild: (...args) => require('./pages-create.js').refuseParserlessBuild(...args),
  opensStore: (ports, declared, opts) => require('./binding-groups.js').createBindingGroupOpeners(ports).opensStore(declared, opts),
  isDeclaredFormOn: () => require('../../contract/form-order.js').isDeclaredFormOn,
});

module.exports = { runSdkBuild, checkSdkBuild };
