'use strict'; // @test area=engine-core layer=entry kind=behaviour
// Kill tests of the data fix's batch journal (engine/data/fix-runner.js): the REAL command line (scripts/data-fix.js) over the fake of
// helpers/data-fix-org.js, an apply of three rows sent a row a batch, killed (SIGKILL, helpers/stop-at-preload.js) on either side of
// each record the batch journal holds for a batch - its intent, written before the batch is sent, and its outcome, written after its
// answer - for the first batch and a later one; and between the send entry and the batch journal's first byte. The next command
// line then resumes the plan. Pinned for each moment: which rows the resume sends (never one whose batch was opened - its outcome is
// unknown or recorded - only the rows no batch was opened for), what each row then holds in the environment, the operation's
// status, and that applying the plan again is refused.
const test = require('node:test');
const { describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { ORIGIN, SENTINEL, createDataFixOrg } = require('./helpers/data-fix-org.js');

const planArgs = ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10'];

// The real command line, a verb per child process, over one fake whose rows each child writes back (FAKE_DATA_FIX_ORG). Every `$batch`
// a child sends names its rows in that run's own file (FAKE_DATA_FIX_SENT), as it is sent - a killed child never reaches its exit.
function dataFixCli(rows) {
  const org = createDataFixOrg({ rows });
  const appDir = makeTempDir('data-fix-kill-app-');
  const scratch = makeTempDir('data-fix-kill-org-');
  const stateFile = path.join(scratch, 'org.json');
  const temp = makeTempDir('data-fix-kill-temp-');
  fs.writeFileSync(stateFile, JSON.stringify(org.snapshot()));
  let runs = 0;
  const run = (verb, args, { stopAt, stopBatch } = {}) => new Promise((resolve) => {
    runs += 1;
    const sentFile = path.join(scratch, `sent-${runs}.txt`);
    fs.writeFileSync(sentFile, '');
    const env = { ...process.env, FAKE_DATA_FIX_ORG: stateFile, FAKE_DATA_FIX_SENT: sentFile, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', TEMP: temp, TMP: temp, TMPDIR: temp };
    delete env.NODE_TEST_CONTEXT;
    if (stopAt) Object.assign(env, { STOP_AT: stopAt, STOP_HOW: 'kill', STOP_BATCH: String(stopBatch || 0) });
    const preloads = ['--require', path.join(__dirname, 'helpers', 'data-fix-org-preload.js'), ...(stopAt ? ['--require', path.join(__dirname, 'helpers', 'stop-at-preload.js')] : [])];
    const child = spawn(process.execPath, [...preloads, path.join(PLUGIN_ROOT, 'scripts', 'data-fix.js'), verb, '--env', ORIGIN, '--app-dir', appDir, ...args], { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status, signal) => {
      let out = null;
      try { out = JSON.parse(stdout); } catch { /* a killed run prints nothing */ }
      resolve({ status, signal, out, text: stdout + stderr, sent: fs.readFileSync(sentFile, 'utf8').split('\n').filter(Boolean) });
    });
  });
  const rowsNow = () => new Map(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tickets);
  return { appDir, run, rowsNow };
}

// What each moment leaves for batch `k` of three (a row each): the rows the resume may send are those after `k`, and those before it
// are applied; row `k` itself is as the moment left it.
//   stopAt          row k in the environment   row k after the resume   resume sends row k
//   intent-before   not written                applied                  yes (no batch was opened for it)
//   intent-after    not written                unknown                  no  (its batch was opened: it may have been sent)
//   outcome-before  written                    unknown                  no
//   outcome-after   written                    applied                  no
const MOMENTS = {
  'intent-before': { written: false, status: 'applied', resent: true },
  'intent-after': { written: false, status: 'unknown', resent: false },
  'outcome-before': { written: true, status: 'unknown', resent: false },
  'outcome-after': { written: true, status: 'applied', resent: false },
};

async function planned(cli) {
  const plan = await cli.run('plan', planArgs);
  assert.equal(plan.status, 0, plan.text);
  const record = JSON.parse(fs.readFileSync(path.join(cli.appDir, '.data-fix', plan.out.planId, 'plan.json'), 'utf8'));
  return { planId: plan.out.planId, approve: ['--plan-id', plan.out.planId, '--approve', plan.out.planDigest], order: record.plan.rows.map((r) => r.id.toLowerCase()) };
}

describe('kill tests, the command line: an apply killed on either side of a batch\'s journal record is resumed without sending an opened batch again', { concurrency: true }, () => {
  for (const [stopAt, expected] of Object.entries(MOMENTS)) {
    for (const k of [0, 1]) {
      test(`${stopAt}, batch ${k}`, async () => {
        const cli = dataFixCli(3);
        const plan = await planned(cli);
        const stopped = await cli.run('apply', [...plan.approve, '--batch-size', '1'], { stopAt, stopBatch: k });
        assert.ok(stopped.status !== 0 && stopped.out === null, `fixture: the apply was killed: ${stopped.status} ${stopped.text.slice(-400)}`);
        const sentBefore = plan.order.slice(0, k + (stopAt === 'intent-before' || stopAt === 'intent-after' ? 0 : 1));
        assert.deepEqual(stopped.sent, sentBefore, 'fixture: the killed apply sent the batches before the moment (and batch k, once its answer came)');
        const atKill = cli.rowsNow();
        plan.order.forEach((id, i) => {
          const written = i < k || (i === k && expected.written);
          assert.equal(atKill.get(id).contoso_note, written ? 'fixed' : `${SENTINEL}-${[...atKill.keys()].indexOf(id)}`, `row ${i} at the kill`);
        });

        const resumed = await cli.run('resume', [...plan.approve, '--batch-size', '1']);
        const resend = plan.order.slice(expected.resent ? k : k + 1);
        assert.deepEqual(resumed.sent, resend, `the resume sends only the rows no batch was opened for: ${resumed.text.slice(-400)}`);
        assert.equal(resumed.out.operation.status, expected.status === 'unknown' ? 'unknown' : 'repaired', resumed.text);
        assert.equal(resumed.status, expected.status === 'unknown' ? 1 : 0, resumed.text);
        assert.deepEqual(resumed.out.operation.counts, { applied: expected.status === 'unknown' ? 2 : 3, conflict: 0, gone: 0, failed: 0, unknown: expected.status === 'unknown' ? 1 : 0, notAttempted: 0 });
        const after = cli.rowsNow();
        plan.order.forEach((id, i) => {
          if (i !== k || expected.written || expected.resent) assert.equal(after.get(id).contoso_note, 'fixed', `row ${i} after the resume`);
          else assert.notEqual(after.get(id).contoso_note, 'fixed', `row ${i}: its batch was opened and not sent, and it is not sent again`);
        });
        const folder = path.join(cli.appDir, '.data-fix', plan.planId);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'journal-002-apply-result.json'), 'utf8')).reconciled, { from: 'batches-001-apply.jsonl' });

        const again = await cli.run('apply', plan.approve);
        assert.equal(again.out.code, 'DATA_FIX_ALREADY_APPLIED', again.text);
        assert.deepEqual(again.sent, []);
      });
    }
  }

  test('killed after the send entry and before the batch journal was made: nothing can be told, so every later write is refused, as before', async () => {
    const cli = dataFixCli(3);
    const plan = await planned(cli);
    const stopped = await cli.run('apply', [...plan.approve, '--batch-size', '1'], { stopAt: 'batch-log' });
    assert.ok(stopped.status !== 0 && stopped.out === null, `fixture: the apply was killed: ${stopped.status} ${stopped.text.slice(-400)}`);
    assert.deepEqual(stopped.sent, []);
    const folder = path.join(cli.appDir, '.data-fix', plan.planId);
    const left = fs.readdirSync(folder).sort();
    assert.deepEqual(left.filter((n) => /^(journal|batches)-/.test(n)), ['journal-001-apply-send.json']);
    for (const verb of ['resume', 'apply', 'revert']) {
      // eslint-disable-next-line no-await-in-loop
      const next = await cli.run(verb, plan.approve);
      assert.equal(next.out.code, 'DATA_FIX_OUTCOME_UNKNOWN', `${verb}: ${next.text}`);
      assert.deepEqual(next.sent, []);
    }
    assert.deepEqual(fs.readdirSync(folder).sort(), left);
  });
});
