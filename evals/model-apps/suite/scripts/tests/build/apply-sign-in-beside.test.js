'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build command's own apply asks the Azure CLI for its token as its run begins, under the build lease, and loads what the run needs while the
// CLI answers (host/build-apply-ports.js signInBesideLoading). What is pinned is the order, never a time; that a sign-in that fails is said once,
// after one start of the CLI, with nothing sent; and that a second apply starts none.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { measure } = require('../helpers/memory-budget.js');
const { installFakePac } = require('../helpers/fake-pac.js');
const { signInBesideLoading } = require('../../../../../../plugins/model-apps/scripts/host/build-apply-ports.js');
const { withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');

const readOrder = (run) => fs.readFileSync(path.join(run, 'order.txt'), 'utf8').split('\n').filter(Boolean);
const cold = ({ command = 'cold', env = () => ({}), prepare, inspect = ({ run }) => readOrder(run) } = {}) => measure({
  command, input: 'small', traceGc: false, prepare,
  nodeFlags: ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'sign-in-order-preload.js')],
  env: (run) => ({ SIGN_IN_ORDER_FILE: path.join(run, 'order.txt'), ...env(run) }),
  inspect,
});
const starts = (order) => order.filter((line) => line.startsWith('az '));

test('an apply starts the Azure CLI once, loads the writer and the rest of its run while it answers, and connects only then', { timeout: 240000 }, async () => {
  const ran = await cold();
  assert.equal(ran.status, 0, ran.stderr);
  const order = ran.inspected;
  assert.deepEqual(starts(order), ['az spawn'], 'one start, and the command did not stand idle for it');
  const started = order.indexOf('az spawn');
  const connected = order.indexOf('connect');
  for (const file of ['scripts/host/engine-build-parts.js', 'scripts/host/build-root.js', 'engine/gates/write-root.js']) assert.ok(order.indexOf(`load ${file}`) > connected, `${file} is loaded only where the write root is made`);
  for (const file of ['scripts/host/sdk-build.js', 'engine/build/apply-run.js', 'scripts/vendor/cds-maker-sdk.core.cjs', 'scripts/host/deployed-baseline.js', 'scripts/host/build-root-bases.js', 'scripts/host/build-root-leases.js', 'scripts/host/build-journal.js', 'engine/build/apply-body.js']) {
    const loaded = order.indexOf(`load ${file}`);
    assert.ok(loaded > started && loaded < connected, `${file} loaded at ${loaded}, after the start at ${started} and before the first connection at ${connected}`);
  }
});

// The files only a verification runs: the verify command, its Node adapter and the pass itself. An ordinary build loaded them all before its sign-in, and ran none.
const VERIFY_FILE = /^load (?:scripts\/verify-model-app\.js|scripts\/host\/verify-(?:node|spec)\.js|engine\/verify\/)/;
test('an apply that verifies nothing loads no part of the verify command, to its end; one told to verify loads it after the CLI was started and before anything is sent', { timeout: 240000 }, async () => {
  const plain = await cold();
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(plain.inspected.includes('connect'), 'it built (control)');
  assert.deepEqual(plain.inspected.filter((line) => VERIFY_FILE.test(line)), []);
  const verifying = await cold({ command: { name: 'cold-verify', script: 'build-model-app.js',
    args: (run) => ['--env', 'https://contoso.crm.dynamics.com', '--spec', `@${path.join(run, 'app', 'app-spec.json')}`, '--apply', '--verify'] } });
  assert.equal(verifying.status, 0, verifying.stderr);
  const order = verifying.inspected;
  const loaded = order.indexOf('load scripts/verify-model-app.js');
  assert.ok(loaded > order.indexOf('az spawn') && loaded < order.indexOf('connect'), `loaded at ${loaded}`);
  assert.ok(order.includes('load engine/verify/verify-spec.js'), 'it verified (control)');
});

test('an apply that is not signed in says so after one start of the CLI, and sends nothing', { timeout: 240000 }, async () => {
  const ran = await cold({ env: (run) => {
    fs.mkdirSync(path.join(run, 'signed-out'));
    const { configPath } = installFakePac(path.join(run, 'signed-out'), { name: 'az', responses: [{ match: ['account', 'get-access-token'], status: 1, stderr: 'ERROR: Please run az login' }] });
    return { FAKE_PAC_CONFIG: configPath };
  } });
  assert.equal(ran.status, 1);
  assert.match(ran.stdout + ran.stderr, /no Azure CLI access token could be obtained for https:\/\/contoso\.crm\.dynamics\.com\. This is a sign-in problem/);
  assert.deepEqual(starts(ran.inspected), ['az spawn'], 'the failed read is not made again');
  assert.equal(ran.requests, 0);
});

// An Azure CLI that takes some four seconds, and then leaves a file: the file is there only if nobody ended it.
function slowCli(run) {
  const bin = path.join(run, 'slow-az');
  const done = path.join(run, 'az-went-on.txt');
  fs.mkdirSync(bin);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, 'az.cmd'), `@"${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'ping.exe')}" -n 5 127.0.0.1 >nul\r\n@echo done> "${done}"\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, 'az'), `#!/bin/sh\n/bin/sleep 4\necho done > '${done}'\n`);
    fs.chmodSync(path.join(bin, 'az'), 0o755);
  }
  return { bin, done };
}

test('a module of the run that cannot be loaded once the CLI was started: its own error is said, nothing is sent, and the slow CLI is ended first', { timeout: 240000 }, async () => {
  let cli;
  const ran = await cold({
    env: (run) => { cli = slowCli(run); return { PATH: cli.bin, SIGN_IN_ORDER_REFUSE_LOAD: 'sdk-build.js' }; },
    // Longer than the CLI would have needed: a CLI left behind has written its file by now.
    inspect: async ({ run }) => { await new Promise((go) => setTimeout(go, 6000)); return { order: readOrder(run), wentOn: fs.existsSync(cli.done) }; },
  });
  assert.equal(ran.status, 1);
  assert.match(ran.stdout + ran.stderr, /sdk-build\.js is damaged/);
  const { order, wentOn } = await ran.inspected;
  assert.ok(order.indexOf('az spawn') >= 0 && order.indexOf('az spawn') < order.indexOf('load refused'), `the CLI was started first (control): ${order.slice(-5)}`);
  assert.equal(wentOn, false, 'the CLI did not outlive the command');
  assert.equal(ran.requests, 0);
});

test('a question to Windows that throws once the slow CLI was started: the run goes on, and waits for the CLI as ever', { timeout: 240000 }, async () => {
  let cli;
  const ran = await cold({
    env: (run) => { cli = slowCli(run); return { PATH: cli.bin, SIGN_IN_ORDER_REFUSE_PROBE: '1' }; },
    inspect: ({ run }) => ({ order: readOrder(run), wentOn: fs.existsSync(cli.done) }),
  });
  assert.equal(ran.status, 1);
  const { order, wentOn } = ran.inspected;
  assert.ok(order.includes('probe refused'), 'it threw (control)');
  // This CLI says nothing, so the sign-in fails; its file shows that it was heard to its end, and that the test before this one can tell.
  assert.match(ran.stdout + ran.stderr, /no Azure CLI access token could be obtained/);
  assert.deepEqual([starts(order), wentOn, ran.requests], [['az spawn'], true, 0]);
});

test('a second apply of the app, refused by the build lease, starts no Azure CLI', { timeout: 240000 }, async () => {
  let release = () => {};
  let first = null;
  try {
    const ran = await cold({ prepare: (run) => new Promise((holding, failed) => {
      const workspaceDir = path.join(run, 'workspace');
      first = withAppBuildLease({ workspaceDir, appUniqueName: 'contoso_memoryreview', warn: () => {} }, () => new Promise((done) => { release = done; holding(); }));
      first.catch(failed);
    }) });
    assert.equal(ran.status, 1);
    assert.match(ran.stderr, /another build may be applying 'contoso_memoryreview' in this workspace/);
    assert.deepEqual(starts(ran.inspected), []);
    assert.equal(ran.requests, 0);
  } finally {
    release();
    await first;
  }
});

test('the check loads, then waits for the CLI; a run that stops before it gives the CLI up; with no sign-in to start every binding is the run\'s own', async () => {
  const seen = [];
  const note = (name, answer) => (...args) => { seen.push([name, ...args]); return answer; };
  const names = () => seen.splice(0).map(([name]) => name);
  const bindings = { signIn: () => ({ read: note('own read', 'own-token'), accounts: 1 }), preflightAuth: async (...args) => note('check', { ok: true })(...args), kept: 1 };
  const loads = [() => { seen.push(['load']); throw new Error('cannot be loaded'); }, note('second load')];
  const ahead = { begin: note('begin'), getToken: note('early read', 'early-token'), settled: async () => { seen.push(['settled']); }, end: note('end') };

  const signing = signInBesideLoading(ahead, note('user asked'), loads);
  assert.deepEqual(names(), ['begin', 'user asked'], 'started at once');
  const bound = signing.over(bindings);
  assert.equal(bound.kept, 1);
  assert.deepEqual(await bound.preflightAuth('https://contoso.crm.dynamics.com', { given: true }), { ok: true });
  assert.deepEqual(seen.at(-1), ['check', 'https://contoso.crm.dynamics.com', { given: true }]);
  assert.deepEqual(names(), ['load', 'second load', 'settled', 'check'], 'a module that cannot be loaded ahead stops nothing');
  assert.equal(bound.signIn().read('https://contoso.crm.dynamics.com'), 'early-token');
  names();
  await signing.end();
  assert.deepEqual(names(), ['end', 'settled'], 'given up where it still runs, and waited for');

  const thrown = signInBesideLoading(ahead, () => { throw new Error('the probe failed'); }, loads);
  assert.deepEqual(names(), ['begin'], 'nothing thrown here could leave the CLI without its end');
  await thrown.end();
  assert.deepEqual(names(), ['end', 'settled']);

  const none = signInBesideLoading(null, note('user asked'), loads);
  assert.equal(none.over(bindings), bindings);
  await none.end();
  assert.deepEqual(names(), []);
});
