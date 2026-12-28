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
const { spawn, spawnSync } = require('node:child_process');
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
  // `probeLock`: a lock whose holder is dead; how the run judged that holder, and the probe it made of it, is its `leaseProbes` (helpers/lease-probe-preload.js).
  const run = (verb, args, { stopAt, stopBatch, probeLock } = {}) => new Promise((resolve) => {
    runs += 1;
    const sentFile = path.join(scratch, `sent-${runs}.txt`);
    fs.writeFileSync(sentFile, '');
    const env = { ...process.env, FAKE_DATA_FIX_ORG: stateFile, FAKE_DATA_FIX_SENT: sentFile, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', TEMP: temp, TMP: temp, TMPDIR: temp };
    delete env.NODE_TEST_CONTEXT;
    if (stopAt) Object.assign(env, { STOP_AT: stopAt, STOP_HOW: 'kill', STOP_BATCH: String(stopBatch || 0) });
    const probeFile = path.join(scratch, `probes-${runs}.jsonl`);
    if (probeLock) Object.assign(env, { LEASE_PROBE_LOCK: probeLock, LEASE_PROBE_OUT: probeFile });
    const preloads = ['--require', path.join(__dirname, 'helpers', 'data-fix-org-preload.js'), ...(stopAt ? ['--require', path.join(__dirname, 'helpers', 'stop-at-preload.js')] : []), ...(probeLock ? ['--require', path.join(__dirname, 'helpers', 'lease-probe-preload.js')] : [])];
    const child = spawn(process.execPath, [...preloads, path.join(PLUGIN_ROOT, 'scripts', 'data-fix.js'), verb, '--env', ORIGIN, '--app-dir', appDir, ...args], { env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status, signal) => {
      const lease = stopAt ? readSoleLease(appDir) : null;
      let out = null;
      try { out = JSON.parse(stdout); } catch { /* a killed run prints nothing */ }
      const leaseProbes = fs.existsSync(probeFile) ? fs.readFileSync(probeFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
      resolve({ status, signal, pid: child.pid, lease, leaseProbes, out, text: stdout + stderr, sent: fs.readFileSync(sentFile, 'utf8').split('\n').filter(Boolean) });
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

// The run after a kill, and its answer to judge. A run refused because the killed holder's lease is "held" is what these tests look for, so it is the
// answer - except where the system, not the product, caused it: on Windows and macOS process-owner.js cannot tell a pid that was given out again from
// the process that had it. That is allowed for once, and only when all of it is proved:
//   - the holder had exited before the run started (`killed`: its own exit was seen, so a process with its pid now is another one);
//   - at the run's own lease decision (leaseProbes), on that very lock, the probe the product made found the pid in use, and it judged the holder alive;
//   - the refusal names that pid, nothing was sent, and the lock is byte for byte the one the kill left.
// Then the lock is removed and the run made once more. Any other refusal is returned as it is, and fails the test.
async function runAfterKill(cli, killed, verb, args, { platform = process.platform } = {}) {
  const { pid, lease: left } = killed;
  const first = await cli.run(verb, args, { probeLock: left?.file });
  if (platform === 'linux' || first.sent.length !== 0 || first.out?.code !== 'DATA_FIX_BUSY') return first;
  if (killed.status === null && killed.signal === null) return first;
  // "Another data fix of contoso_ticket in this environment is running (lease held by pid 1234 (age 17ms))."
  if (/\(lease held by pid (\d+) \(age -?\d+(?:\.\d+)?ms\)/.exec(first.out.error)?.[1] !== String(pid)) return first;
  const decision = first.leaseProbes.at(-1);
  if (!left || decision?.pid !== pid || decision.raw !== left.token.toString('utf8') || decision.state !== 'alive' || !['IN_USE', 'EPERM'].includes(decision.code)) return first;
  const now = readSoleLease(cli.appDir);
  if (!now || now.file !== left.file || !now.token.equals(left.token)) return first;
  fs.unlinkSync(now.file);
  return cli.run(verb, args);
}

test('a lease refusal after a kill is replayed once, and only when the killed holder\'s pid is proved to have been another process\'s at the lease decision', async (t) => {
  const pid = 4242;
  const refusal = (error, sent = [], code = 'DATA_FIX_BUSY') => ({ status: 1, out: { code, error }, text: error, sent });
  const busy = (named) => refusal(`Another data fix of contoso_ticket in this environment is running (lease held by pid ${named} (age 17ms)).`);
  const success = { status: 0, out: { ok: true }, sent: ['row'], leaseProbes: [] };
  const token = JSON.stringify({ pid });
  const inUse = { raw: token, pid, code: 'IN_USE', state: 'alive' };
  // [what, the options]; `replayed` cases answer the second run, every other one the first refusal.
  const cases = [
    ['the pid in use at the decision', { replayed: true }],
    ['the pid another user\'s at the decision', { probes: [{ ...inUse, code: 'EPERM' }], replayed: true }],
    ['refused again: once is all', { second: { ...busy(pid), leaseProbes: [inUse] }, replayed: true }],
    ['the pid free at the decision: the product\'s fault', { probes: [{ ...inUse, code: 'ESRCH' }] }],
    ['the holder judged gone, and the run refused all the same: the product\'s fault', { probes: [{ ...inUse, state: 'gone' }] }],
    ['the pid in use at an earlier decision and free at the last', { probes: [inUse, { ...inUse, code: 'ESRCH' }] }],
    ['a probe that says nothing', { probes: [{ ...inUse, code: 'EINVAL' }] }],
    ['no probe seen', { probes: [] }],
    ['a probe made on another lock', { probes: [{ ...inUse, raw: JSON.stringify({ pid }, null, 2) }] }],
    ['a probe of another pid', { probes: [{ ...inUse, pid: 42420 }] }],
    ['the holder not seen to exit', { killed: { status: null, signal: null } }],
    ['Linux, which tells a reused pid by its start time', { platform: 'linux' }],
    ['a refusal naming another pid', { first: busy(42420) }],
    ['BUSY for another reason', { first: refusal('lease taken by another writer just now') }],
    ['BUSY after sending a row', { first: refusal(busy(pid).out.error, ['row']) }],
    ['another failure code', { first: refusal(busy(pid).out.error, [], 'DATA_FIX_OUTCOME_UNKNOWN') }],
    ['the lock gone', { change: (lock) => fs.unlinkSync(lock) }],
    ['a second lock', { change: (lock, other) => fs.copyFileSync(lock, other) }],
    ['the lock replaced', { change: (lock) => fs.writeFileSync(lock, JSON.stringify({ pid }, null, 2)) }],
    ['the lock moved', { change: (lock, other) => fs.renameSync(lock, other) }],
  ];
  for (const [name, { platform = 'win32', first = busy(pid), second = success, probes = [inUse], killed = { status: 1, signal: null }, change, replayed = false }] of cases) {
    // eslint-disable-next-line no-await-in-loop
    await t.test(name, async () => {
      const appDir = makeTempDir('data-fix-kill-replay-');
      const lock = path.join(appDir, '.data-fix', 'data-fix.0123456789abcdef.lock');
      fs.mkdirSync(path.dirname(lock));
      fs.writeFileSync(lock, token);
      const lease = readSoleLease(appDir);
      const refused = { ...first, leaseProbes: probes };
      const calls = [];
      const cli = { appDir, run: async (...call) => {
        calls.push(call);
        if (calls.length > 1) { assert.equal(fs.existsSync(lock), false, 'the dead holder\'s lock is out of the way'); return second; }
        change?.(lock, path.join(path.dirname(lock), 'data-fix.fedcba9876543210.lock'));
        return refused;
      } };
      assert.equal(await runAfterKill(cli, { pid, lease, ...killed }, 'resume', ['--x'], { platform }), replayed ? second : refused);
      assert.deepEqual(calls, [['resume', ['--x'], { probeLock: lock }], ...(replayed ? [['resume', ['--x']]] : [])]);
    });
  }
});

test('the decision seen is the one the real command makes of the lock: it refuses a holder judged alive and takes over from one judged gone', async () => {
  const cli = dataFixCli(1);
  const plan = await planned(cli);
  const stopped = await cli.run('apply', plan.approve, { stopAt: 'intent-before', stopBatch: 0 });
  // The same lock, naming this test's own process: a holder that runs. Its refusal is kept, since the pid is not the killed one's.
  const held = JSON.stringify({ ...JSON.parse(stopped.lease.token.toString('utf8')), pid: process.pid, start: undefined });
  fs.writeFileSync(stopped.lease.file, held);
  const refused = await cli.run('resume', plan.approve, { probeLock: stopped.lease.file });
  assert.equal(refused.out.code, 'DATA_FIX_BUSY', refused.text);
  assert.deepEqual(refused.leaseProbes, [{ raw: held, pid: process.pid, code: 'IN_USE', state: 'alive' }]);
  fs.writeFileSync(stopped.lease.file, stopped.lease.token);
  const run = await cli.run('resume', plan.approve, { probeLock: stopped.lease.file });
  const [seen] = run.leaseProbes;
  assert.deepEqual([seen.raw, seen.pid], [stopped.lease.token.toString('utf8'), stopped.pid]);
  // The pid can be given out again just then, so what is held to is the decision, not the probe: only a holder judged gone is taken over from.
  assert.equal(run.out.code !== 'DATA_FIX_BUSY', seen.state === 'gone', `${JSON.stringify(seen)} ${run.text}`);
  if (process.platform === 'linux') assert.equal(seen.state, 'gone', 'a start time tells the killed holder from whoever has its pid now');
});

// Linux on any host: this process says it is Linux, and /proc answers for it - the pid in the lock runs, and started at another time than the holder.
//   /proc/<pid>/stat: `4242 (node) S 1 ...`, its 22nd field the start time; the boot id and the pid namespace are the holder's.
const REUSED_ON_LINUX = `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const BOOT = '11111111-2222-3333-4444-555555555555';
Object.defineProperty(process, 'platform', { value: 'linux' });
const { readFileSync, readlinkSync } = fs;
const stat = (pid) => pid + ' (node) S ' + Array(18).fill(1).join(' ') + ' 2000 1';
fs.readFileSync = (file, ...rest) => {
  const proc = /^\\/proc\\/(\\d+)\\/stat$/.exec(String(file));
  if (proc) return stat(proc[1]);
  return file === '/proc/sys/kernel/random/boot_id' ? BOOT : readFileSync(file, ...rest);
};
fs.readlinkSync = (file, ...rest) => (file === '/proc/self/ns/pid' ? 'pid:[4026531836]' : readlinkSync(file, ...rest));
const lock = process.env.LEASE_PROBE_LOCK;
fs.writeFileSync(lock, JSON.stringify({ v: 1, pid: process.ppid, at: Date.now(), host: os.hostname(), platform: 'linux', ns: 'pid:[4026531836]', start: BOOT + ':1000', rnd: 'r' }));
const { operationsPort } = require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'ports', 'operations.js'))});
const lease = operationsPort().acquireLease(path.dirname(lock), { file: path.basename(lock) });
process.stdout.write(JSON.stringify({ ok: lease.ok, reason: lease.reason }));
`;
test('a pid given out again on Linux answers the probe as in use, and its lease is rightly taken over: the decision says gone', async () => {
  const dir = makeTempDir('data-fix-reused-linux-');
  const seen = path.join(dir, 'seen.jsonl');
  const env = { ...process.env, LEASE_PROBE_LOCK: path.join(dir, 'data-fix.0123456789abcdef.lock'), LEASE_PROBE_OUT: seen };
  delete env.NODE_TEST_CONTEXT;
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers', 'lease-probe-preload.js'), '-e', REUSED_ON_LINUX], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), { ok: true });
  const { pid, code, state } = JSON.parse(fs.readFileSync(seen, 'utf8'));
  assert.deepEqual([pid, code, state], [process.pid, 'IN_USE', 'gone']);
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

        const resumed = await runAfterKill(cli, stopped, 'resume', [...plan.approve, '--batch-size', '1']);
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
        const resumed = await runAfterKill(cli, stopped, 'resume', plan.approve);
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
      const next = await (verb === 'resume' ? runAfterKill(cli, stopped, verb, plan.approve) : cli.run(verb, plan.approve));
      assert.equal(next.out.code, 'DATA_FIX_OUTCOME_UNKNOWN', `${verb}: ${next.text}`);
      assert.deepEqual(next.sent, []);
    }
    assert.deepEqual(fs.readdirSync(folder).sort(), left);
  });
});
