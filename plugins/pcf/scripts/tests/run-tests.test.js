'use strict'; // @test area=support layer=entry kind=behaviour
// scripts/run-tests.js runs every test with a stand-in `az` first on PATH (tests/helpers/az-guard.js, the same file as model-apps',
// whose own tests cover the helper). This file checks the runner around it: the run fails with the stand-in's report when a test
// called az, keeps Node's own failure output and exit code otherwise, and removes the stand-in's folder. The runner walks the
// tests folder next to it, so it runs here as a copy beside fixture tests, with the files it loads, in a folder of this test's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..');
const LOADED = ['run-tests.js', 'tests/helpers/az-guard.js', 'tests/helpers/node-test-suite.js', 'tests/helpers/plugin-root.js', 'host/process-runner.js'];

function runRunner(t, fixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-run-tests-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of LOADED) {
    fs.mkdirSync(path.join(root, 'scripts', path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.join(SCRIPTS, file), path.join(root, 'scripts', file));
  }
  fs.writeFileSync(path.join(root, 'scripts', 'tests', 'fixture.test.js'), `${fixture.join('\n')}\n`);
  const temp = path.join(root, 'temp');
  fs.mkdirSync(temp);
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(TEMP|TMP|TMPDIR|NODE_TEST_CONTEXT)$/i.test(name)) delete env[name];
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', 'run-tests.js')], { env: { ...env, TEMP: temp, TMP: temp, TMPDIR: temp }, encoding: 'utf8' });
  return { ...run, left: fs.readdirSync(temp) };
}

test('the run fails with the stand-in\'s report when a test called az, though the test itself passed, and leaves no folder behind', (t) => {
  const run = runRunner(t, [
    "const test = require('node:test');",
    "const { execSync } = require('node:child_process');",
    "test('starts az through a shell and swallows the failure', () => { try { execSync('az pcf-marker', { stdio: 'ignore' }); } catch {} });",
  ]);
  assert.match(run.stdout, /# fail 0|ℹ fail 0/);
  assert.match(run.stdout, /1 call\(s\) to the stand-in az while the suite ran[\s\S]*az pcf-marker/);
  assert.equal(run.status, 1);
  assert.deepEqual(run.left, []);
});

test('with no call to az, the run keeps Node\'s own failure output and exit code, and says nothing of the stand-in', (t) => {
  const failing = runRunner(t, ["require('node:test')('a planted failure', () => { throw new Error('planted failure'); });"]);
  assert.match(failing.stdout, /a planted failure[\s\S]*planted failure/);
  assert.doesNotMatch(failing.stdout, /stand-in az/);
  assert.equal(failing.status, 1);
  assert.deepEqual(failing.left, []);

  const passing = runRunner(t, ["require('node:test')('passes', () => {});"]);
  assert.doesNotMatch(passing.stdout, /stand-in az/);
  assert.equal(passing.status, 0, passing.stdout + passing.stderr);
  assert.deepEqual(passing.left, []);
});