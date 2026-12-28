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
      const lease = stopAt ? readSoleLease(appDir) : null;
      let out = null;
      try { out = JSON.parse(stdout); } catch { /* a killed run prints nothing */ }
      resolve({ status, signal, pid: child.pid, lease, out, text: stdout + stderr, sent: fs.readFileSync(sentFile, 'utf8').split('\n').filter(Boolean) });
    });
  });
  const rowsNow = () => new Map(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tickets);
  return { appDir, run, rowsNow };
}

function readSoleLease(appDir) {
  const dir = path.join(appDir, '.data-fix');
  try {
    const locks = fs.readdirSync(dir).filter((name) => /^data-fix\.[0-9a-f]{16}\.lock$/.test(name));
    if (locks.length !== 1) return null;
    const file = path.join(dir, locks[0]);
    return { file, token: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

async function runAfterKill(cli, killedPid, originalLease, verb, args, { platform = process.platform, probe = process.kill } = {}) {
  const first = await cli.run(verb, args);
  if (platform === 'linux' || first.sent.length !== 0 || first.out?.code !== 'DATA_FIX_BUSY') return first;
  // The refusal can say "... (lease held by pid 1234 (age 17ms)).". On Windows and macOS, process-owner.js
  // cannot cheaply distinguish a reused PID from the dead owner. Only a live PID after this fixture's child
  // closed justifies removing its unchanged lease. If the PID is free, the retry must reclaim it itself.
  // A refusal that clears on retry is not caught here; the lease's own tests pin takeover from a gone holder.
  const heldPid = /\(lease held by pid (\d+) \(age -?\d+(?:\.\d+)?ms\)/.exec(first.out.error)?.[1];
  if (heldPid !== String(killedPid)) return first;
  const lease = readSoleLease(cli.appDir);
  if (!lease || lease.file !== originalLease?.file) return first;
  if (!lease.token.equals(originalLease.token)) return first;
  let owner;
  try { owner = JSON.parse(lease.token.toString('utf8')); } catch { return first; }
  if (owner?.pid !== killedPid) return first;
  let probeCode;
  try { probe(killedPid, 0); } catch (error) { probeCode = error?.code ?? 'UNKNOWN'; }
  if (probeCode !== undefined && probeCode !== 'EPERM' && probeCode !== 'ESRCH') return first;
  if (probeCode !== 'ESRCH') fs.unlinkSync(lease.file);
  return cli.run(verb, args);
}

test('only an unsent lease refusal naming the killed child off Linux is retried once', async (t) => {
  const killedPid = 4242;
  const refusal = (error, sent = [], code = 'DATA_FIX_BUSY') => ({ status: 1, out: { code, error }, text: error, sent });
  const busy = (pid) => refusal(`Another data fix of contoso_ticket in this environment is running (lease held by pid ${pid} (age 17ms)).`);
  const stuck = busy(killedPid);
  const success = { status: 0, out: { ok: true }, sent: ['row'] };
  const cases = [
    ['same PID on Windows', { second: success, remove: true }],
    ['second BUSY on macOS', { platform: 'darwin', second: busy(killedPid), remove: true }],
    ['same PID on Linux', { platform: 'linux' }],
    ['different PID sharing the prefix', { first: busy(42420) }],
    ['BUSY for a different reason', { first: refusal('lease taken by another writer just now') }],
    ['BUSY after sending a row', { first: refusal(stuck.out.error, ['row']) }],
    ['a different failure code', { first: refusal(stuck.out.error, [], 'DATA_FIX_OUTCOME_UNKNOWN') }],
    ['missing lock', { change: (lock) => fs.unlinkSync(lock) }],
    ['two locks', { change: (lock, alternate) => fs.copyFileSync(lock, alternate) }],
    ['lock naming another PID', { ownerPid: 42420 }],
    ['same PID in a replaced token', { change: (lock) => fs.writeFileSync(lock, JSON.stringify({ pid: killedPid }, null, 2)) }],
    ['lock moved to another path', { change: (lock, alternate) => fs.renameSync(lock, alternate) }],
    ['free PID leaves the lock for takeover', { probeCode: 'ESRCH', second: success }],
    ['free PID still BUSY on retry', { probeCode: 'ESRCH', second: busy(killedPid) }],
    ['PID in use but permission denied', { probeCode: 'EPERM', second: success, remove: true }],
    ['unrecognized probe error', { probeCode: 'EINVAL', expectProbe: true }],
  ];
  for (const [name, options] of cases) {
    const { platform = 'win32', first = stuck, second, remove = false, change, ownerPid = killedPid, probeCode, expectProbe = !!second } = options;
    // eslint-disable-next-line no-await-in-loop
    await t.test(name, async () => {
      const appDir = makeTempDir('data-fix-kill-retry-');
      const leaseDir = path.join(appDir, '.data-fix');
      const lock = path.join(leaseDir, 'data-fix.0123456789abcdef.lock');
      fs.mkdirSync(leaseDir);
      fs.writeFileSync(lock, JSON.stringify({ pid: ownerPid }));
      const originalLease = readSoleLease(appDir);
      change?.(lock, path.join(leaseDir, 'data-fix.fedcba9876543210.lock'));
      const lockState = () => fs.readdirSync(leaseDir).sort().map((file) => [file, fs.readFileSync(path.join(leaseDir, file), 'utf8')]);
      const before = lockState();
      const after = remove ? [] : before;
      const args = ['--batch-size', '1'];
      const calls = [];
      const cli = { appDir, run: async (...call) => {
        assert.deepEqual(lockState(), calls.length === 0 ? before : after, 'the retry must keep or remove the lease according to the probe');
        calls.push(call);
        return [first, second][calls.length - 1];
      } };
      const probes = [];
      const probe = (pid, signal) => {
        probes.push([pid, signal]);
        if (probeCode) throw Object.assign(new Error(probeCode), { code: probeCode });
        return true;
      };
      assert.equal(await runAfterKill(cli, killedPid, originalLease, 'resume', args, { platform, probe }), second ?? first);
      assert.deepEqual(calls, second ? [['resume', args], ['resume', args]] : [['resume', args]]);
      assert.deepEqual(probes, expectProbe ? [[killedPid, 0]] : []);
      assert.deepEqual(lockState(), after);
    });
  }
});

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

        const resumed = await runAfterKill(cli, stopped.pid, stopped.lease, 'resume', [...plan.approve, '--batch-size', '1']);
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

  // The only batch was opened, so its rows are unknown and no row is left to send: a resume fails with the code and the way on.
  for (const stopAt of ['intent-after', 'outcome-before']) {
    test(`${stopAt}, the only batch: a resume sends nothing and says to plan again, every time it is asked`, async () => {
      const cli = dataFixCli(3);
      const plan = await planned(cli);
      const stopped = await cli.run('apply', plan.approve, { stopAt, stopBatch: 0 });
      assert.ok(stopped.status !== 0 && stopped.out === null, `fixture: the apply was killed: ${stopped.status} ${stopped.text.slice(-400)}`);
      const atKill = [...cli.rowsNow()];
      const words = 'The last run of this plan was stopped before the answer to its last request was recorded: 3 row(s) may or may not have been written, and none is left to send. '
        + 'Plan again \u2014 a fresh plan reads the rows as they are now \u2014 and do not resume this one.';
      for (const time of ['first', 'second']) {
        // eslint-disable-next-line no-await-in-loop
        const resumed = await runAfterKill(cli, stopped.pid, stopped.lease, 'resume', plan.approve);
        assert.deepEqual([resumed.status, resumed.out.ok, resumed.out.code, resumed.out.error, resumed.sent], [1, false, 'DATA_FIX_OUTCOME_UNKNOWN', words, []], `${time}: ${resumed.text}`);
        assert.deepEqual([resumed.out.operation.status, resumed.out.operation.counts.unknown], ['unknown', 3], time);
        assert.ok(resumed.text.endsWith(`${words}\n`), `${time}: the last line is the reason: ${resumed.text}`);
      }
      assert.deepEqual([...cli.rowsNow()], atKill, 'no row was sent again');
      // The way on: a fresh plan holds only the rows the stopped run did not write.
      const fresh = await cli.run('plan', planArgs);
      assert.equal(fresh.out.summary.counts.write, stopAt === 'outcome-before' ? 0 : 3, fresh.text);
    });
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
      const next = await (verb === 'resume' ? runAfterKill(cli, stopped.pid, stopped.lease, verb, plan.approve) : cli.run(verb, plan.approve));
      assert.equal(next.out.code, 'DATA_FIX_OUTCOME_UNKNOWN', `${verb}: ${next.text}`);
      assert.deepEqual(next.sent, []);
    }
    assert.deepEqual(fs.readdirSync(folder).sort(), left);
  });
});
