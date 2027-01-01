'use strict'; // @test area=support layer=unit kind=behaviour
// The test helpers that stand between a dead process and a test of what it left (helpers/pid-gone.js, helpers/kill-target-client.js deadPid):
// they check the test's premise and never run the code under test twice, and every wait they do ends.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const { untilPidGone, onceOwnerGone, pinDeadLeases } = require('../helpers/pid-gone.js');
const { deadPid, startTarget } = require('../helpers/kill-target-client.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { buildLockName, withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');

const killAnswers = (t, code) => t.mock.method(process, 'kill', () => {
  if (code) throw Object.assign(new Error(`kill ${code}`), { code });
  return true;
});

test('onceOwnerGone runs the step once: a wrong first refusal fails the caller, even when a second run would succeed', async (t) => {
  killAnswers(t, 'ESRCH');
  let runs = 0;
  const step = () => { runs += 1; return runs === 1 ? { error: 'build-locked' } : { ok: true }; };
  const caller = async () => {
    const first = await onceOwnerGone(4242, step);
    assert.deepEqual(first, { ok: true }, 'the next run took the dead lease over');
  };
  await assert.rejects(caller, assert.AssertionError);
  assert.equal(runs, 1);
});

test('onceOwnerGone refuses to run the step when it is not given the dead owner\'s pid, rather than skip the proof', async (t) => {
  // The pid still names a live process: a caller that lost it (an owner record it could not read) must not reach the step unproved.
  killAnswers(t, null);
  let runs = 0;
  const step = () => { runs += 1; return { ok: true }; };
  for (const pid of [null, undefined, 0, Number.NaN]) {
    await assert.rejects(onceOwnerGone(pid, step, 200), /onceOwnerGone needs the pid of the owner that ended/);
  }
  assert.equal(runs, 0);
  assert.equal(process.kill.mock.callCount(), 0);
});

test('untilPidGone ends, saying the pid names another live process, when it never comes free; and stops at once on a probe it cannot read', async (t) => {
  killAnswers(t, null);
  await assert.rejects(untilPidGone(4242, 200), /pid 4242, of an owner that has ended, still names another live process after 200 ms .*cannot show a takeover/);
  t.mock.restoreAll();
  killAnswers(t, 'EPERM');
  await assert.rejects(untilPidGone(4242, 200), /still names another live process/, 'EPERM: a process of another user has it');
  t.mock.restoreAll();
  killAnswers(t, 'EINVAL');
  await assert.rejects(untilPidGone(4242, 60000), /probing pid 4242 failed unexpectedly: EINVAL/);
});

test('deadPid ends with an error when no probe answers "no such process", or one fails unexpectedly', (t) => {
  killAnswers(t, 'EPERM');
  assert.throws(() => deadPid(), /none of \d+ pids .* answered "no such process" \(the last: pid \d+ answered EPERM\)/);
  t.mock.restoreAll();
  killAnswers(t, null);
  assert.throws(() => deadPid(), /the last: pid \d+ names a running process/);
  t.mock.restoreAll();
  killAnswers(t, 'EINVAL');
  assert.throws(() => deadPid(), /probing pid \d+ failed unexpectedly: EINVAL/);
});

test('pinning a reaped owner survives PID reuse without taking a live lock or bypassing takeover', async (t) => {
  const workspaceDir = makeTempDir('reused-owner-');
  const appUniqueName = 'contoso_app';
  const file = path.join(workspaceDir, buildLockName(appUniqueName));
  const nested = path.join(workspaceDir, 'records');
  fs.mkdirSync(nested);
  const record = path.join(nested, 'receipt.json.lock.reclaim.1');
  const linked = record + '.0123456789ab.tmp';
  const staged = file + '.abcdef012345.tmp';
  const foreign = path.join(nested, 'foreign.lock');
  const draft = path.join(nested, 'draft.json');
  const pid = 4244;
  const raw = JSON.stringify({ ...ownerStamp(), pid, rnd: 'unchanged' }, null, 2) + '\r\n';
  const live = JSON.stringify({ ...ownerStamp(), rnd: 'live' });
  for (const [name, bytes] of [[file, raw], [record, raw], [staged, raw], [foreign, live], [draft, raw]]) fs.writeFileSync(name, bytes);
  fs.linkSync(record, linked);
  const rejectGone = () => { throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); };
  let checked = false;
  t.mock.method(process, 'kill', (candidate, signal) => {
    assert.equal(signal, 0);
    if (candidate === pid && checked) return true; // another process received the PID just after the wait
    if (candidate === pid) checked = true;
    rejectGone();
  });
  let runs = 0;
  const apply = (owner) => withAppBuildLease({ workspaceDir, appUniqueName, owner }, () => { runs += 1; return 'built'; });
  await assert.rejects(onceOwnerGone(pid, () => apply({ startOf: () => null })), { code: 'build-locked' });
  assert.equal(runs, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);

  const { gone, files } = pinDeadLeases(workspaceDir, pid);
  assert.ok(gone >= 2 ** 30 && gone < 2 ** 31 && gone % 4 === 0);
  assert.deepEqual(files.sort(), [file, record].sort());
  for (const name of [...files, linked, staged]) assert.equal(fs.readFileSync(name, 'utf8'), raw.replace(`"pid": ${pid}`, `"pid": ${gone}`));
  assert.equal(fs.statSync(record).nlink, 2);
  assert.equal(fs.readFileSync(foreign, 'utf8'), live);
  assert.equal(fs.readFileSync(draft, 'utf8'), raw);
  // A product that refuses all reclamation must still hit a lock; it cannot
  // pass because the fixture deleted it. Nothing has been run or sent yet.
  await assert.rejects(apply({ probe: () => 'alive', startOf: () => null }), { code: 'build-locked' });
  assert.equal(runs, 0);
  assert.equal(await apply(), 'built');
  assert.equal(runs, 1);

  fs.writeFileSync(file, live);
  await assert.rejects(apply(), { code: 'build-locked' });
  assert.equal(fs.readFileSync(file, 'utf8'), live);
  assert.equal(runs, 1);
});

test('waiting for a target line drains its pipe when exit precedes split stdout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), unref() {},
  });
  const target = startTarget(t, [], { spawnChild: () => child });
  child.emit('exit', 0, null);
  await target.exited;
  const line = target.waitFor(/^ready /);
  // Node's exit event does not imply the pipe has been drained. Advance the clock before
  // delivering the bytes, without depending on how quickly the test process is scheduled.
  t.mock.timers.tick(1000);
  await Promise.resolve();
  child.stdout.write('ready ');
  child.stdout.end('in the workspace\n');
  child.emit('close', 0, null);
  assert.equal(await line, 'ready in the workspace');
});
