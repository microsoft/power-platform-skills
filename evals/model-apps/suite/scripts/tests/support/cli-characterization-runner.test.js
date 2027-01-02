'use strict'; // @test area=support layer=unit kind=guard
// The golden runner (helpers/cli-characterization.js) must FAIL a test promptly, never hang it. It records each CLI run when the child
// closes; an exception there used to be thrown inside the child's 'close' listener — an uncaught exception, with the run's promise
// never settled, so the golden test waited until its own 20-minute timeout. And a run that was stopped as hung was waited on until
// 'close', which never comes while a process the run started still holds its output pipes. Both are planted here, and so are a start
// that fails before the child has pipes and a stop (kill) that throws or fails: each must settle the run once, promptly.
require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runCases, runChild, assertCliGoldens } = require('../helpers/cli-characterization.js');

// Each timeout is far above what the test needs (a second or two alone) and far below the golden tests' own, so a regression to
// hanging fails here, by name, instead of stalling the run.
test('a failure while recording a run rejects that run, and the cases after it are not started', { timeout: 60000 }, async () => {
  const workDir = makeTempDir('cli-runner-planted-');
  // A case's `normalize` pairs are applied to the run's output in the close handler; /^/ matches any text, even an empty stream.
  const planted = { script: 'apps.js', id: 'planted', argv: ['--help'], normalize: [[/^/, () => { throw new Error('planted recording failure'); }]] };
  const after = { script: 'apps.js', id: 'after', argv: ['--help'] };
  await assert.rejects(runCases(workDir, [planted, after]), (e) => {
    assert.match(e.message, /apps\.js case planted: recording what the run left failed: planted recording failure/);
    return true;
  });
  assert.ok(!fs.existsSync(path.join(workDir, '1')), 'the case queued after the failed one was started');
});

test('a run stopped as hung that never closes is rejected after the bounded wait', { timeout: 60000 }, async () => {
  // Stands in for a child whose output pipes a process it started still holds: stopping it ends the child ('exit') but its output
  // never ends, so 'close' never comes. (Windows closes the pipes with the child, so a real grandchild cannot plant this there.)
  let killed = 0;
  const spawnChild = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { killed += 1; setImmediate(() => child.emit('exit', null, 'SIGTERM')); return true; };
    return child;
  };
  const started = Date.now();
  await assert.rejects(
    runChild([], {}, () => 'closed', { label: 'held', runLimitMs: 100, closeLimitMs: 100, spawnChild }),
    /held: the run was stopped after 100 ms and had not closed 100 ms later/,
  );
  assert.strictEqual(killed, 1);
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
});

// A stand-in child for runChild's `spawnChild`: `pipes: false` has no stdout/stderr (Node can emit a spawn error such as EMFILE
// before it made them); `kill` is what stopping it does.
function fakeChild({ pipes = true, kill } = {}) {
  const child = new EventEmitter();
  child.stdout = pipes ? new PassThrough() : null;
  child.stderr = pipes ? new PassThrough() : null;
  child.kill = () => kill(child);
  return child;
}

test('a failed golden run waits for its active sibling before letting the caller remove their folders', async () => {
  const workDir = makeTempDir('cli-runner-drain-');
  const children = [];
  const spawnChild = () => {
    const child = fakeChild();
    children.push(child);
    return child;
  };
  const cases = ['fails', 'active', 'queued'].map((id) => ({ script: 'apps.js', id, argv: ['--help'] }));
  const run = runCases(workDir, cases, { concurrency: 2, limits: { spawnChild } });
  let settled = false;
  const checked = assert.rejects(run, /apps\.js case fails: the run failed: planted spawn failure/).finally(() => { settled = true; });
  children[0].emit('error', new Error('planted spawn failure'));
  await new Promise((resolve) => setImmediate(resolve));
  const settledBeforeSiblingClosed = settled;
  children[1].emit('close', 0, null);
  await checked;
  assert.equal(settledBeforeSiblingClosed, false);
  assert.equal(children.length, 2, 'the case queued after the failure was not started');
});

test('a child that fails to start before it has any pipes rejects the run once, with no uncaught error', { timeout: 60000 }, async () => {
  const spawnChild = () => {
    const child = fakeChild({ pipes: false });
    process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
    return child;
  };
  await assert.rejects(
    runChild([], {}, () => 'closed', { label: 'no-pipes', runLimitMs: 100, closeLimitMs: 100, spawnChild }),
    /no-pipes: the run failed: spawn EMFILE/,
  );
});

test('stopping a hung run that throws rejects the run promptly', { timeout: 60000 }, async () => {
  const spawnChild = () => fakeChild({ kill: () => { throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' }); } });
  const started = Date.now();
  await assert.rejects(
    runChild([], {}, () => 'closed', { label: 'kill-throws', runLimitMs: 100, closeLimitMs: 100, spawnChild }),
    /kill-throws: stopping the run failed: kill EPERM/,
  );
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
});

test('a stop that fails with an error event settles the run once and leaves no wait for close behind', { timeout: 60000 }, async () => {
  let destroyed = 0;
  const spawnChild = () => {
    const child = fakeChild({ kill: (c) => { c.emit('error', new Error('kill ESRCH')); return false; } });
    child.stdout.destroy = () => { destroyed += 1; };
    return child;
  };
  await assert.rejects(
    runChild([], {}, () => 'closed', { label: 'kill-error', runLimitMs: 100, closeLimitMs: 100, spawnChild }),
    /kill-error: the run failed: kill ESRCH/,
  );
  // The bounded wait for 'close' would have fired by now; a settled run must not arm it.
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(destroyed, 0, 'a wait for close was armed after the run had settled');
});

// Node names the path of a failed file-system call as Windows resolved it and as POSIX was given it; both record as the one path the
// goldens hold, a path given whole is not moved, and a case that runs elsewhere has its relative paths read from where it ran.
test('a file-system error records the same path whether the system printed it resolved or as it was given', { timeout: 60000 }, async () => {
  const workDir = makeTempDir('cli-runner-fs-error-');
  const preload = path.join(workDir, 'print.js');
  fs.writeFileSync(preload, [
    "const path = require('node:path');",
    "const said = (p) => `ENOENT: no such file or directory, open '${p}'`;",
    "process.stderr.write([said('nowhere.json'), said(path.resolve('nowhere.json')), `EPERM: operation not permitted, rename 'a.tmp' -> '${path.resolve('b.json')}'`, \"open 'nowhere.json'\", ''].join('\\n'));",
    'process.exit(0);',
  ].join('\n'));
  const cases = [
    { script: 'apps.js', id: 'in-run', argv: [], preload },
    { script: 'apps.js', id: 'in-out', argv: [], preload, cwd: (ctx) => ctx.out },
  ];
  const { 'apps.js': got } = await runCases(workDir, cases);
  const lines = (where) => [`ENOENT: no such file or directory, open '${where}/nowhere.json'`, `ENOENT: no such file or directory, open '${where}/nowhere.json'`,
    `EPERM: operation not permitted, rename '${where}/a.tmp' -> '${where}/b.json'`, "open 'nowhere.json'", ''].join('\n');
  assert.strictEqual(got['in-run'].stderr, lines('<RUN>'));
  assert.strictEqual(got['in-out'].stderr, lines('<RUN>/out'));
});

// The recordings strip NODE_TEST_CONTEXT (a golden describes the script, not the test runner), so a script that reports a run still
// starts its detached telemetry sender. Without a config folder of its own, that sender wrote a session folder into the real home's
// telemetry log on every golden run, and its time-based sweep of that ever-growing folder kept it alive — in the run's folder — long
// after the test wanted to remove it (EPERM on Windows). Each run's sender must write inside the work folder the test removes, and be
// done by the time the run answers: one still running would make that folder again after the test removed it.
test("a recorded run's telemetry lands in the work folder, never in the real home, before the run answers", { timeout: 60000 }, async () => {
  const workDir = makeTempDir('cli-runner-home-');
  // smoke-eval reports a completed run even when its --env is refused, and needs no az on PATH to get there.
  await runCases(workDir, [{ script: 'smoke-eval.js', id: 'reports', argv: ['--env', 'contoso'] }]);
  // Each case has its own config folder inside the recording's (`config/case-<run folder>`, here the only case's, run 0).
  const sessions = path.join(workDir, 'config', 'case-0', 'telemetry', 'model-apps', 'sessions');
  const written = fs.existsSync(sessions) ? fs.readdirSync(sessions).filter((s) => fs.existsSync(path.join(sessions, s, 'events.jsonl'))) : [];
  assert.strictEqual(written.length, 1, `no telemetry log under the work folder's own config folder ${sessions}`);
  const home = path.join(os.homedir(), '.power-platform-skills', 'telemetry', 'model-apps', 'sessions', written[0]);
  assert.ok(!fs.existsSync(home), `the run's session also reached the real home: ${home}`);
});

// The wait for a run's detached processes (helpers/detached-children.js) has only their pids. On Windows a pid is handed out again within
// seconds while a suite starts processes, so one still running at the limit may be another process altogether — another test file's own,
// which used to be ended here, and died with no failing test of its own. The wait must give up on it and leave it running.
test('the wait for a run\'s detached processes never ends a process still running under a noted pid at its limit', { timeout: 60000 }, async () => {
  const { spawn } = require('node:child_process');
  const { waitForPids } = require('../helpers/detached-children.js');
  // A process that now holds the noted pid, as a test file's own process would.
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    await new Promise((resolve, reject) => other.once('spawn', resolve).once('error', reject));
    const ended = new Promise((resolve) => other.once('exit', (code, signal) => resolve({ code, signal })));
    const left = await waitForPids([other.pid], 100);
    const after = await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('running'), 500))]);
    assert.strictEqual(after, 'running', `the wait ended the process holding the pid: ${JSON.stringify(after)}`);
    assert.deepEqual(left, [other.pid], 'the pid still running at the limit is given back');
  } finally {
    other.kill();
  }
});
// The same for a cleanup that ends what a test was only told the pid of (endIfStill): a stranger that has the pid now is left alone.
test('a process is ended by a pid a test was told only while it is still that process', { timeout: 60000 }, async () => {
  const { spawn } = require('node:child_process');
  const { endIfStill } = require('../helpers/detached-children.js');
  const folder = makeTempDir('cli-runner-told-');
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', folder], { stdio: 'ignore', windowsHide: true });
  const ended = new Promise((resolve) => other.once('exit', (code, signal) => resolve(signal || code)));
  try {
    await new Promise((resolve, reject) => other.once('spawn', resolve).once('error', reject));
    assert.strictEqual(endIfStill(other.pid, makeTempDir('cli-runner-told-')), false);
    assert.strictEqual(endIfStill(other.pid, ''), false, 'an empty marker proves no ownership');
    assert.strictEqual(await Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve('running'), 300))]), 'running');
    assert.strictEqual(endIfStill(other.pid, folder), true);
    assert.ok(await ended);
    assert.deepStrictEqual([endIfStill(other.pid, folder), endIfStill(0, folder), endIfStill(undefined, folder)], [false, false, false]);
  } finally {
    other.kill();
  }
});

// Another process that ends a run by its pid leaves, on Windows, exit code 1 and no output: what many a refusal exits with. It was compared with the golden, and read as a changed command.
test('a run that another process ended is said to be that, and is no record; one that fails by itself is recorded', { timeout: 60000 }, async () => {
  const { spawn, spawnSync } = require('node:child_process');
  const spawnChild = (...args) => {
    const child = spawn(...args);
    spawnSync(process.execPath, ['-e', `process.kill(${child.pid}, 'SIGKILL')`]);
    return child;
  };
  const one = { script: 'apps.js', id: 'one', argv: ['no-such-command'] };
  const run = runCases(makeTempDir('cli-runner-ended-'), [one], { limits: { spawnChild } });
  if (process.platform === 'win32') await assert.rejects(run, /^Error: apps\.js case one: the process did not come to its own end: another process ended it \(exit code 1, no signal, .*; it had printed 0 bytes\), so this run says nothing of the script$/);
  else assert.strictEqual((await run)['apps.js'].one.exit, 'signal SIGKILL');
  const own = (await runCases(makeTempDir('cli-runner-own-'), [one]))['apps.js'].one;
  assert.deepStrictEqual([own.exit, own.stderr !== ''], [1, true]);
});

// A child the system ended recorded how the machine failed, not what the script does: a signal, or on Windows an NTSTATUS failure
// such as 0xC0000142 (3221225794), which a run started from a detached console gets when it cannot initialise. Regenerating with
// UPDATE_GOLDENS=1 then wrote that code over the script's real record in every golden the run touched. It must refuse instead, and
// name each such run; a run the script itself failed (exit 1) is still written.
test('regenerating goldens refuses a run the system ended, and writes nothing', () => {
  const run = (exit) => ({ argv: [], exit, stdout: '', stderr: '', files: {} });
  const wrote = [];
  const write = (name, text) => wrote.push(name);
  for (const exit of [3221225794, 'signal SIGKILL']) {
    assert.throws(
      () => assertCliGoldens('apps.js', { ok: run(0), ended: run(exit) }, { update: true, write }),
      (e) => { assert.match(e.message, /apps\.js: not writing golden\/cli-apps\.json: the system ended run "ended" \(exit /); return true; },
    );
  }
  assert.deepEqual(wrote, []);
  assertCliGoldens('apps.js', { ok: run(0), refused: run(1) }, { update: true, write });
  assert.deepEqual(wrote, ['cli-apps.json']);
});

test('a Windows golden permits exactly one helper progress line on stderr, not other changes', () => {
  const golden = require('../golden/cli-apps.json');
  const command = golden['fake/create'];
  const notice = 'Still working: waiting for Windows PowerShell to check that a private folder is yours alone. This can take a minute or two on a new or busy machine.\n';
  const compare = (output, platform = 'win32') => assertCliGoldens('apps.js', { ...golden, 'fake/create': { ...command, ...output } }, { platform, update: false });
  compare({ stderr: notice + command.stderr });
  assert.throws(() => compare({ stderr: notice + command.stderr + 'planted extra line\n' }), /stderr differs[\s\S]*planted extra line/);
  assert.throws(() => compare({ stderr: notice + notice + command.stderr }), /stderr differs/);
  assert.throws(() => compare({ stderr: notice + command.stderr }, 'linux'), /stderr differs/);
  assert.throws(() => compare({ stdout: notice + command.stdout }), /stdout differs/);
  assert.throws(() => compare({ stderr: `prefix ${notice}${command.stderr}` }), /stderr differs/);
});

// A golden file run by its name passes for the runs it leaves to a pin (helpers/cli-goldens-suite.js), whatever the script now prints, so
// its tests say which file compares them.
test('the runs a golden file leaves to a pin are said, with the test file that runs them', () => {
  const { leftToPins, notesOf, PINS } = require('../helpers/cli-goldens-suite.js');
  const cases = require('../helpers/cli-cases-env-reads.js').all();
  const { left, owners } = leftToPins(cases);
  const counted = (script) => Object.values(owners[script]).reduce((sum, runs) => sum + runs, 0);
  const scripts = Object.keys(left).filter((script) => Object.keys(left[script]).length > 0);
  assert.ok(scripts.length > 5, 'the golden files leave runs to pins');
  for (const script of scripts) {
    assert.strictEqual(counted(script), Object.keys(left[script]).length, `${script}: every run left out has an owner`);
  }
  // Each test file named is the one that compares the records of its prefix, by the name it builds: reads-pins-${script...} in cli/reads-pinned.test.js.
  for (const [prefix, file] of Object.entries(PINS)) assert.ok(fs.readFileSync(path.join(__dirname, '..', file), 'utf8').includes(`\`${prefix}\${script`), `${file} compares golden/${prefix}*.json`);
  assert.deepStrictEqual(notesOf({ 'cli/reads-pinned.test.js': 13, 'cli/read-scripts-pinned.test.js': 1 }), [
    '13 of its runs are not made here: scripts/tests/cli/reads-pinned.test.js runs them and compares the same output',
    '1 of its runs is not made here: scripts/tests/cli/read-scripts-pinned.test.js runs it and compares the same output',
  ]);
  assert.deepStrictEqual(notesOf(undefined), []);
  const suite = fs.readFileSync(require.resolve('../helpers/cli-goldens-suite.js'), 'utf8');
  assert.match(suite, /for \(const note of notesOf\(owners\[script\]\)\) t\.diagnostic\(note\);/, 'and each test of a golden file says so');
});
