'use strict';
// The command line's dashboard decision (build-model-app.js main): a `--authorize` key of the dashboard family
// (resume|keep|relinquish:dashboard-create:<id>/<generation>, relinquish:dashboard-record:<sha256>) is read by its own strict parser
// (dashboard-create-journal.js parseDashboardDecision) and handed to no other --authorize family. The invocation records it under the app's
// build lease and STOPS: main() calls this before the auth check, the language read, the SDK and completion telemetry, so neither an accepted
// nor a refused key makes a network request. The next build does the proof.
const { withAppBuildLease, isBuildLeaseActive } = require('../lib/app-operation-lease.js');
const { parseDashboardDecision, applyDashboardDecision } = require('../lib/dashboard-create-journal.js');

/** Answers null when no dashboard key was given (the build goes on), else { ok, message } once the decision is recorded or refused. */
async function recordDashboardDecision(argv, { apply, workspaceDir, env, appUniqueName, solutionUniqueName, warn }) {
  const tokens = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--authorize') { tokens.push(argv[i + 1]); i += 1; } else if (typeof argv[i] === 'string' && argv[i].startsWith('--authorize=')) tokens.push(argv[i].slice('--authorize='.length));
  }
  const key = parseDashboardDecision(tokens);
  if (!key) return null;
  if (!apply) return { ok: false, message: `--authorize ${key.token} was not used: a dashboard key is recorded by an --apply run (it sends nothing). Nothing was recorded or sent.` };
  return withAppBuildLease({ workspaceDir, appUniqueName, warn }, (lease) => applyDashboardDecision(
    { workspaceDir, environment: env, appUniqueName, solutionUniqueName, leaseOk: () => isBuildLeaseActive(lease, workspaceDir, appUniqueName) }, key));
}

module.exports = { recordDashboardDecision };
