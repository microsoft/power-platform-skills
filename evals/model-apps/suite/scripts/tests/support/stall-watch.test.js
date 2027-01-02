'use strict'; // @test area=support layer=unit kind=behaviour
// The runner's watch over its test files (helpers/stall-watch.js): a file that never ends is named and stopped, and the run goes on and ends red. Without it the run waited until the job's own limit ended it, and its log said
// nothing of which file it was.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { LIMIT_ENV } = require('../helpers/stall-watch.js');

const LAUNCHER = require.resolve('../helpers/node-test-suite.js');
// Runs the launcher as the runner does (run-tests.js), over files written for it.
function run(files, { limitMs = 3000, env: more = {} } = {}) {
  const cwd = makeTempDir('stall-watch-');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), `'use strict';\nconst { test } = require('node:test');\n${text}\n`);
  const env = { ...process.env, [LIMIT_ENV]: String(limitMs), ...more };
  delete env.NODE_TEST_CONTEXT;
  const started = performance.now();
  const result = spawnSync(process.execPath, [LAUNCHER], { cwd, env, input: JSON.stringify(Object.keys(files)), encoding: 'utf8', timeout: 90000 });
  return { ...result, seconds: (performance.now() - started) / 1000 };
}
const GOOD = "test('a good one', () => {});";

test('a file that never ends is named and stopped, the files behind it are reported, and the run is red', () => {
  const { status, signal, stdout, stderr } = run({ 'a-hangs.test.js': "test('said before it hung', () => {});\ntest('hangs', async () => { require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 9e5)']); await new Promise((resolve) => setTimeout(resolve, 1e6)); });", 'b-good.test.js': GOOD });
  assert.deepEqual([status, signal], [1, null], stderr);
  assert.match(stderr, /No test file has ended for \d+ s\. Still running:\n {2}a-hangs\.test\.js, for \d+ s\n/);
  if (process.platform !== 'win32') assert.match(stderr, /\n {4}\d+ \(\S+\) .*setTimeout\(\(\) => \{\}, 9e5\)/, 'with what it started');
  assert.match(stderr, /Stopped because no test file ended any more:\n {2}a-hangs\.test\.js/, 'and once more at the end');
  assert.match(stdout, /said before it hung/);
  assert.match(stdout, /a good one/);
});

test('a file that has ended and left a process that holds its output is named as such', () => {
  const leaves = `test('leaves a process behind', () => { require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: true, cwd: require('node:path').dirname(process.execPath) }).unref(); });`;
  const { status, stdout, stderr } = run({ 'a-leaves.test.js': leaves, 'b-good.test.js': GOOD });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /a-leaves\.test\.js, for \d+ s \(its own process has ended; something it started still holds its output\)/);
  assert.match(stdout, /a good one/);
});

test('the process that reads the reports stands still: no timer of its own would ever fire, and the run is ended all the same, with the files it was not done with', () => {
  const preload = path.join(makeTempDir('stall-watch-preload-'), 'stands-still.js');
  // In the launcher alone, and only once a file runs: a loop that lets nothing else of the process run, as the fault in node:test does.
  fs.writeFileSync(preload, "if (/node-test-suite\\.js$/.test(process.argv[1] || '') && require('node:worker_threads').isMainThread) setTimeout(() => { for (;;); }, 1500);");
  const { status, signal, stderr, seconds } = run({ 'a-good.test.js': "test('takes a while', async () => { await new Promise((resolve) => setTimeout(resolve, 3000)); });" }, { limitMs: 8000, env: { NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` } });
  assert.notEqual(status, 0);
  assert.ok(status === 1 || signal === 'SIGKILL', `${status} ${signal}`);
  assert.match(stderr, /has stood still for \d+ s\. .*Not done yet:\n {2}a-good\.test\.js, started \d+ s ago/);
  assert.ok(seconds < 60, String(seconds));
});

test('files that end are not spoken of, though together they take longer than the limit', () => {
  const slow = "test('takes a second', async () => { await new Promise((resolve) => setTimeout(resolve, 1200)); });";
  const { status, stderr } = run(Object.fromEntries(['a', 'b', 'c'].map((name) => [`${name}.test.js`, slow])), { limitMs: 20000 });
  assert.deepEqual([status, stderr], [0, '']);
});
