'use strict';
// The dashboard workspace scope and its recovery of a lost create (its rules: dashboards/dashboard-recovery-workspace.js), as the
// Node route reads them. ONE instance is made here, at load, and every caller of this path shares it: a scope opened by the build
// is read back by dashboard-reconcile.js (runnerOf, createWiring, the retained draft) through this same instance, so the scopes it
// keeps live as long as the process, as they did when they were this module's own.
//   scratch   the isolate's folder: made by lib/temp-workspace.js, removed whole (`fs.rmSync` looked up at the call, recursive
//             and forced, so a folder already gone is not an error)
//   makerSdk  lib/maker-sdk.js, required only when an isolate is made
//   flags, reopen, facts  cli-failure.js authorizeFlag, dashboard-create-reopen.js rateLimitedWords and managed-bindings.js
//             dashboardCreateAcknowledged, each looked up on its module at the call, as this module did before (a replacement of
//             one of those exports after this module loaded is the one called)
const fs = require('node:fs');
const { makeTempWorkspace } = require('../lib/temp-workspace.js');
const { createDashboardRecoveryWorkspace } = require('../../engine/features/dashboards/dashboard-recovery-workspace.js');

const {
  withDashboardWorkspaceScope, readRetainedCopy, runnerOf, boundRunner, boundCoordinator, permitFacet, declaredScope, publisherOf, createWiring,
  retainedAdoption, unsentCopyMessage, requestRetainedDigest, requireRetainedPresent, unknownWriteMessage, unknownWrite, unknownWriteStop,
} = createDashboardRecoveryWorkspace({
  scratch: { make: (prefix) => makeTempWorkspace(prefix), remove: (dir) => fs.rmSync(dir, { recursive: true, force: true }) },
  makerSdk: { load: () => require('../lib/maker-sdk.js') },
  flags: { authorizeFlag(...args) { return require('../lib/cli-failure.js').authorizeFlag(...args); } },
  reopen: { rateLimitedWords(...args) { return require('../../engine/features/dashboards/dashboard-create-reopen.js').rateLimitedWords(...args); } },
  facts: { dashboardCreateAcknowledged(...args) { return require('../lib/managed-bindings.js').dashboardCreateAcknowledged(...args); } },
});

module.exports = {
  withDashboardWorkspaceScope, readRetainedCopy, runnerOf, boundRunner, boundCoordinator, permitFacet, declaredScope, publisherOf, createWiring,
  retainedAdoption, unsentCopyMessage, requestRetainedDigest, requireRetainedPresent, unknownWriteMessage, unknownWrite, unknownWriteStop,
};
