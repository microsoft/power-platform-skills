'use strict'; // @test area=support layer=unit kind=guard
// The golden runner (helpers/cli-characterization.js) must FAIL a test promptly, never hang it. It records each CLI run when the child
// closes; an exception there used to be thrown inside the child's 'close' listener — an uncaught exception, with the run's promise
// never settled, so the golden test waited until its own 20-minute timeout. And a run that was stopped as hung was waited on until
// 'close', which never comes while a process the run started still holds its output pipes. Both are planted here, and so are a start
// that fails before the child has pipes and a stop (kill) that throws or fails: each must settle the run once, promptly.
require('./helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { runCases, runChild } = require('./helpers/cli-characterization.js');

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
