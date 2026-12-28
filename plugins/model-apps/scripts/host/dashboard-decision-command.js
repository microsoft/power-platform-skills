'use strict';
// The command line's dashboard decision (build-model-app.js main): a `--authorize` key of the dashboard family
// (resume|keep|relinquish:dashboard-create:<id>/<generation>, relinquish:dashboard-record:<sha256>) is read by its own strict parser
// (engine/contract/dashboard-reconcile.js parseDashboardDecision) and handed to no other --authorize family. The invocation records it under the app's
// build lease and STOPS: main() calls this before the auth check, the language read, the SDK and completion telemetry, so neither an accepted
// nor a refused key makes a network request. The next build does the proof.
const { withAppBuildLease, isBuildLeaseActive } = require('./app-operation-lease.js');
const { applyDashboardDecision } = require('./dashboard-create-journal.js');
const { dashboardDecisionOf } = require('../../engine/contract/dashboard-reconcile.js');

/** Answers null when no dashboard key was given (the build goes on), else { ok, message } once the decision is recorded or refused. */
async function recordDashboardDecision(argv, { apply, workspaceDir, env, appUniqueName, solutionUniqueName, warn }) {
  const key = dashboardDecisionOf(argv);
  if (!key) return null;
  if (!apply) return { ok: false, message: `--authorize ${key.token} was not used: a dashboard key is recorded by an --apply run (it sends nothing). Nothing was recorded or sent.` };
  return withAppBuildLease({ workspaceDir, appUniqueName, warn }, (lease) => applyDashboardDecision(
    { workspaceDir, environment: env, appUniqueName, solutionUniqueName, leaseOk: () => isBuildLeaseActive(lease, workspaceDir, appUniqueName) }, key));
}

module.exports = { recordDashboardDecision };
