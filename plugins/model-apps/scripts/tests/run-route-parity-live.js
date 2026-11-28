'use strict';
// Runs the build route's live parity recordings (route-parity.live.js) as the plugin suite runs its files: in a private temp folder that is
// removed afterwards, with a stand-in az that fails the run when called, and failing when a test left anything in the temp folder or made a
// folder in the plugin's own. scripts/run-tests.js does not run this file (its name has no `.test.js`), and nothing here is run by it: the
// recordings take about six minutes, so they have a CI job of their own (model-apps-script-tests.yml, test-model-apps-route-parity).
//
//   node scripts/tests/run-route-parity-live.js        (from plugins/model-apps)
const path = require('node:path');
const { runPluginSuite, reportStrayFolders, summarize } = require('../run-tests.js');
const { reportAzCalls } = require('./helpers/az-guard.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');
const { runWithResults, tallyOf } = require('./helpers/test-results.js');

// route-parity.live.js holds exactly this many tests, and a green run here means every one of them ran: none skipped, none todo, none
// missing and none added unseen. node:test passes a run whose tests skipped, so the count is read from the run's own results.
const LIVE_TESTS = 4;

// Every test in route-parity.live.js skips on the one condition below (the route oracle's recordings are not there, as in an installed
// plugin), and node:test reports a run whose tests all skipped as a pass. This runner exists only to run those tests, so it fails on that
// condition instead, before it starts anything: a green run here must mean the recordings were compared. A test that skips for any other
// reason is caught after the run, by the count.
// `skipReason`, `run` and `write` are seams for its own tests (route-parity.test.js, run-route-parity-live.test.js). The default `run`
// answers the tests the run reported (`tests`); a stand-in that answers none is not counted.
const runCounted = (files, options) => runWithResults(files, { ...options, run: runPluginSuite });
function main({ skipReason = recordingsSkip('route-oracle'), run: runSuite = runCounted, write = (text) => process.stdout.write(text) } = {}) {
  if (skipReason) {
    write(`\n=== route parity, live ===\n  FAIL  every live test would be skipped: ${skipReason}\n`);
    return 1;
  }
  const pluginRoot = path.join(__dirname, '..', '..');
  const started = Date.now();
  const run = runSuite([path.join('scripts', 'tests', 'route-parity.live.js')], { cwd: pluginRoot });
  const lines = [];
  if (run.left.length) lines.push(`\n${run.left.length} file(s) or folder(s) left in the temporary folder:`, ...run.left.slice(0, 50).map((name) => `  ${name}`));
  write(`${lines.join('\n')}${lines.length ? '\n' : ''}${reportStrayFolders(run)}${reportAzCalls(run.azCalls)}`);
  const counted = Array.isArray(run.tests) ? tallyOf(run.tests) : null;
  const { lines: summary, exitCode } = summarize([
    { name: 'route parity, live', ok: run.status === 0 },
    ...(counted ? [{
      name: `exactly ${LIVE_TESTS} live tests, every one run (found ${counted.total}: ${counted.ran} run, ${counted.skipped} skipped, ${counted.todo} todo)`,
      ok: counted.total === LIVE_TESTS && counted.ran === LIVE_TESTS && counted.skipped === 0 && counted.todo === 0,
    }] : []),
    { name: 'nothing left in the temporary folder', ok: run.left.length === 0 },
    { name: 'nothing made in the plugin folder', ok: run.made.length === 0 },
    { name: 'no call to the stand-in az (by name, through a shell or the process runner)', ok: run.azCalls.length === 0 },
  ]);
  write(`\n=== route parity, live (${Math.round((Date.now() - started) / 1000)} s) ===\n${summary.join('\n')}\n`);
  return exitCode;
}

if (require.main === module) process.exit(main());

module.exports = { main, runCounted, LIVE_TESTS };
