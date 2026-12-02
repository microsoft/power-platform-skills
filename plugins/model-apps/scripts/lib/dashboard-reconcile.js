'use strict';
// A declared dashboard's settle and publish (their rules: dashboards/dashboard-reconcile.js), as the Node route reads them. ONE
// instance is made here, at load, over the ports every other caller of the build shares:
//   contract            managed-feature-contract.js, the process's one contract: its halt-once memory and the pins of a second
//                       attempt are kept by that instance, so a second one would forget them
//   recovery            dashboard-recovery-workspace.js, the instance whose scopes the build opens (a scope another instance
//                       opened would read as having no runner, no publication and no recovered draft)
//   expectedCreateBody  create-request-body.js's, read once at load: tests replace it on that module before this one loads
//   makerSdk            maker-sdk.js, required when a dashboard row is read or written, as before
const recovery = require('./dashboard-recovery-workspace.js');
const { expectedCreateBody } = require('./create-request-body.js');
const contract = require('./managed-feature-contract.js');
const { createDashboardReconcile } = require('../../engine/features/dashboards/dashboard-reconcile.js');

const {
  KIND, TILE_KIND, PROOF_SCHEMA, OWNED_PARAMS, isDeclaredDashboard, dashboardKey, validateDeclaredDashboard, liveTile, layoutOf, seedInPlace,
  projectDashboard, preservationMatches, committedProjectionInput, canonicalDeclaration, committedDeclaration, settleDeclaredDashboard, publishDeclaredDashboard,
} = createDashboardReconcile({ contract, recovery, expectedCreateBody, makerSdk: { load: () => require('./maker-sdk.js') } });

module.exports = {
  KIND,
  TILE_KIND,
  PROOF_SCHEMA,
  OWNED_PARAMS,
  isDeclaredDashboard,
  dashboardKey,
  validateDeclaredDashboard,
  liveTile,
  layoutOf,
  seedInPlace,
  projectDashboard,
  preservationMatches,
  committedProjectionInput,
  canonicalDeclaration,
  committedDeclaration,
  settleDeclaredDashboard,
  publishDeclaredDashboard,
};
