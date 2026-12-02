'use strict';
// The dashboard workspace scope and its recovery of a lost create (its rules: dashboards/dashboard-recovery-workspace.js), as the
// Node route reads them. ONE instance is made here, at load, and every caller of this path shares it: a scope opened by the build
// is read back by dashboard-reconcile.js (runnerOf, createWiring, the retained draft) through this same instance, so the scopes it
// keeps live as long as the process, as they did when they were this module's own.
//   scratch   the isolate's folder: made by lib/temp-workspace.js, removed whole (`fs.rmSync` looked up at the call, recursive
//             and forced, so a folder already gone is not an error)
//   makerSdk  lib/maker-sdk.js, required only when an isolate is made
const fs = require('node:fs');
const { makeTempWorkspace } = require('./temp-workspace.js');
const { createDashboardRecoveryWorkspace } = require('../../engine/features/dashboards/dashboard-recovery-workspace.js');

const {
  withDashboardWorkspaceScope, readRetainedCopy, runnerOf, boundRunner, boundCoordinator, permitFacet, declaredScope, publisherOf, createWiring,
  retainedAdoption, unsentCopyMessage, requestRetainedDigest, requireRetainedPresent, unknownWriteMessage, unknownWrite, unknownWriteStop,
} = createDashboardRecoveryWorkspace({
  scratch: { make: (prefix) => makeTempWorkspace(prefix), remove: (dir) => fs.rmSync(dir, { recursive: true, force: true }) },
  makerSdk: { load: () => require('./maker-sdk.js') },
});

module.exports = {
  withDashboardWorkspaceScope, readRetainedCopy, runnerOf, boundRunner, boundCoordinator, permitFacet, declaredScope, publisherOf, createWiring,
  retainedAdoption, unsentCopyMessage, requestRetainedDigest, requireRetainedPresent, unknownWriteMessage, unknownWrite, unknownWriteStop,
};
