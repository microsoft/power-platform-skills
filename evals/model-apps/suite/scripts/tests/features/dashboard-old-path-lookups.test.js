'use strict'; // @test area=features layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Before the dashboard modules moved into the engine, the library's dashboard paths looked four of their sibling modules' exports up
// at each call: host/dashboard-recovery-workspace.js read cli-failure.js authorizeFlag, dashboard-create-reopen.js rateLimitedWords and
// managed-bindings.js dashboardCreateAcknowledged, and host/dashboard-reconcile.js read dashboard-create-reopen.js reopenedDraft. The
// engine modules take their hand-ins once, so the library bindings hand in functions that still look each export up when called: a
// replacement of one of those exports after the modules loaded (a test double, a host's patch) is the one called, as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const L = require('../helpers/dashboard-lost-create.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { makeOrg } = require('../helpers/route-oracle-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ID = '11111111-2222-3333-4444-555555555555';
// The words host/dashboard-recovery-workspace.js unknownWrite answered before the move with each of its three lookups replaced after load
// (helpers/dashboard-live-lookup-child.js), recorded from the code before the move.
const RECORDED = {
  rateLimited: { words: 'review probe', refused: true },
  acknowledged: { words: `Dataverse acknowledged the create of dashboard 'board' at ${ID}, but the build did not finish this step. Keep the workspace copy and run the build again to check that ID.` },
  approval: { words: `The build could not confirm the create of dashboard 'board'. It may exist at ${ID}. The build stopped rather than sending another create to find out. Keep the workspace copy and check that ID. If it is the dashboard you want to adopt, run the build again with --probe-approval adopt:dashboard:board added.` },
};

test('the library recovery workspace looks up the approval flag, the rate-limit words and the receipt fact on their modules at each call', () => {
  const out = execFileSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'dashboard-live-lookup-child.js')], {
    encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.deepStrictEqual(JSON.parse(out), RECORDED);
});

// A create the service protection limits refused, and an unchanged rerun on today's route: the rerun reopens the refused create's draft,
// through the reopenedDraft export the probe replaced after load (helpers/dashboard-reopen-lookup-probe.js), and finishes the create.
test('the library declared reconcile looks up the create reopen on its module at each call', async () => {
  const refusal = { statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '3600' },
    body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
  const app = L.spec();
  const folder = appFolder(app);
  const orgOf = makeOrg();
  const own = L.answers(orgOf);
  let refused = 0;
  const first = await L.build('today', { app, folder, orgOf, answer: async (req, text, route) => {
    const mine = await own(req, text, route);
    return mine || req.method !== 'POST' || !/\/systemforms(\?|$)/.test(req.url) || refused > 0 ? mine : (refused += 1, refusal);
  } });
  assert.strictEqual(first.exit, 1, first.stderr.slice(-1500));
  const notes = path.join(makeTempDir('reopen-probe-'), 'calls.txt');
  const saved = [process.env.NODE_OPTIONS, process.env.DASHBOARD_REOPEN_PROBE];
  process.env.NODE_OPTIONS = `${saved[0] ? `${saved[0]} ` : ''}--require ${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'dashboard-reopen-lookup-probe.js'))}`;
  process.env.DASHBOARD_REOPEN_PROBE = notes;
  let rerun;
  try {
    rerun = await L.build('today', { app, folder, orgOf });
  } finally {
    for (const [name, value] of [['NODE_OPTIONS', saved[0]], ['DASHBOARD_REOPEN_PROBE', saved[1]]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
  const seen = fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8') : '';
  assert.strictEqual(rerun.exit, 0, rerun.stderr.slice(-1500));
  assert.strictEqual(seen, 'reopenedDraft\n');
});
