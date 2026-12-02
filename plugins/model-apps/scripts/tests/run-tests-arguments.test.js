'use strict'; // @test area=support layer=entry kind=behaviour

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { spawnResultTree } = require('../lib/process-runner.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');

const runner = path.join(__dirname, '..', 'run-tests.js');
const launcher = path.join(__dirname, 'helpers', 'node-test-suite.js');

// Every child started here is a whole node:test run, of up to 270 test files, and finishes in seconds (3 to 22 s each on the CI
// runners). One that does not must fail its test with what it printed so far, not hold the CI job silent until the job's own
// 30-minute limit cancels it. spawnSync waits for ever by default, and its `timeout` ends only the process it started: the
// launcher, the node:test coordinator and the workers below that one would go on running, and the coordinator holds the
// pipes. spawnResultTree (lib/process-runner.js) ends the whole tree when the limit is reached.
const CHILD_LIMIT_MS = 4 * 60_000;
// spawnResultTree finds a program by name on PATH, never by a path. Looked up in this Node's own folder, the name is this
// Node; the PATH given here is only for that lookup, and the child keeps the environment it is given.
const NODE_NAME = path.basename(process.execPath, path.extname(process.execPath));
const NODE_LOOKUP = { env: { PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) } };

// spawnResultTree starts the child with stdin ignored. The launcher reads its file list from stdin, so a child given `input`
// reads it from a file instead: a file descriptor as stdin is what a pipe that is written once and closed gives it.
let inputDir = null;
let inputs = 0;

async function runChild(cwd, args, { env, input } = {}) {
  let stdin = 'ignore';
  if (input !== undefined) {
    inputDir ??= makeTempDir('runner-args-input-');
    const file = path.join(inputDir, `stdin-${++inputs}.txt`);
    fs.writeFileSync(file, input);
    stdin = fs.openSync(file, 'r');
  }
  const started = Date.now();
  let result;
  try {
    result = await spawnResultTree(NODE_NAME, args, {
      cwd, env, encoding: 'utf8', timeout: CHILD_LIMIT_MS, maxBuffer: 16 * 1024 * 1024, stdio: [stdin, 'pipe', 'pipe'],
    }, NODE_LOOKUP);
  } finally {
    if (typeof stdin === 'number') fs.closeSync(stdin);
  }
  if (result.error?.code === 'ETIMEDOUT') {
    const last = (text) => (text.length > 3000 ? `...${text.slice(-3000)}` : text) || '(nothing)';
    assert.fail(`node ${args[0] === '-e' ? '-e <runPluginSuite>' : args.join(' ').slice(0, 200)} did not finish within ${CHILD_LIMIT_MS / 1000} s `
      + `(ended after ${Math.round((Date.now() - started) / 1000)} s with its whole process tree, ${result.error.containment}).\n`
      + `Last stdout:\n${last(result.stdout)}\nLast stderr:\n${last(result.stderr)}`);
  }
  assert.ifError(result.error);
  return result;
}

function runSuite(cwd, files, options = {}) {
  const manifest = path.join(cwd, 'test-list.json');
  fs.writeFileSync(manifest, JSON.stringify(files));
  return runChild(cwd, ['-e', `
    const [runner, manifest, cwd] = process.argv.slice(1);
    const files = JSON.parse(require('node:fs').readFileSync(manifest, 'utf8'));
    const { status, left, made } = require(runner).runPluginSuite(files, { cwd, tempParent: require('node:path').dirname(manifest) });
    require('node:assert/strict').deepEqual([left, made], [[], []]);
    process.exitCode = status ?? 1;
  `, runner, manifest, cwd], spawnOptions(options));
}

function spawnOptions({ nodeOptions = '', input } = {}) {
  const env = { ...process.env, FORCE_COLOR: '0', NODE_OPTIONS: nodeOptions };
  delete env.NODE_TEST_CONTEXT;
  return { env, input };
}

function runNode(cwd, args, options) {
  return runChild(cwd, args, spawnOptions(options));
}

function runLegacy(cwd, files, options) {
  return runNode(cwd, ['--test', '--test-reporter=spec', ...files], options);
}

function longSuite() {
  const cwd = makeTempDir('runner-args-');
  const files = Array.from({ length: 270 }, (_, i) => `${i}-${'fixture'.repeat(22)}.test.js`);
  assert.ok(files.join(' ').length > 40_000);
  for (const [i, file] of files.entries()) {
    fs.writeFileSync(path.join(cwd, file), `
      const assert = require('node:assert/strict');
      const test = require('node:test');
      test('fixture-${i}', () => {
        assert.equal(process.cwd(), __dirname);
        assert.equal(globalThis.loadedAnotherFixture, undefined);
        globalThis.loadedAnotherFixture = true;
        console.log('fixture ran', ${i});
      });
    `);
  }
  // The explicit list must not be replaced with automatic discovery in cwd.
  fs.writeFileSync(path.join(cwd, 'not-in-the-list.test.js'), 'throw Error("unexpected discovery");');
  return { cwd, files };
}

function assertSummary(stdout, fields) {
  const lines = [...stdout.matchAll(/^\s*ℹ (tests|pass|fail|skipped|cancelled) (\d+)\s*$/gm)];
  assert.deepEqual(lines.map(([, field]) => field).sort(), Object.keys(fields).sort(), 'exactly one spec summary');
  assert.deepEqual(Object.fromEntries(lines.map(([, field, value]) => [field, Number(value)])), fields);
}

test('a list beyond the Windows command-line limit runs the exact files in separate processes with one summary', async () => {
  const { cwd, files } = longSuite();
  const { status, stdout, stderr } = await runSuite(cwd, files);
  assert.equal(status, 0, stderr || stdout.slice(-3000));
  assertSummary(stdout, { tests: files.length, pass: files.length, fail: 0, skipped: 0, cancelled: 0 });
  const ran = [...stdout.matchAll(/^fixture ran (\d+)$/gm)].map(([, id]) => Number(id));
  assert.deepEqual(ran.sort((a, b) => a - b), files.map((_, i) => i));
});

test('a failure in the long list is named in the final reporter block and makes the suite fail', async () => {
  const { cwd, files } = longSuite();
  fs.writeFileSync(path.join(cwd, files.at(-1)), `
    const test = require('node:test');
    test('fixture with a deliberate failure', () => { throw Error('intentional test failure'); });
  `);
  const { status, stdout } = await runSuite(cwd, files);
  assert.equal(status, 1);
  assertSummary(stdout, { tests: files.length, pass: files.length - 1, fail: 1, skipped: 0, cancelled: 0 });
  assert.match(stdout.split('✖ failing tests:')[1] || '', /fixture with a deliberate failure/);
});

test('a cancellation makes the suite fail but a skip and TODO failures, including an empty reason, do not', async () => {
  const cwd = makeTempDir('runner-args-');
  const file = 'cancellation.test.js';
  const skipAndTodo = `
    const test = require('node:test');
    test.skip('skipped fixture', () => {});
    test.todo('expected failure', () => { throw Error('expected failure'); });
    test('expected failure without a reason', { todo: '' }, () => { throw Error('expected failure'); });
  `;
  fs.writeFileSync(path.join(cwd, file), skipAndTodo);
  assert.equal((await runLegacy(cwd, [file])).status, 0);
  const expected = await runSuite(cwd, [file]);
  assert.equal(expected.status, 0, expected.stderr || expected.stdout);
  assertSummary(expected.stdout, { tests: 3, pass: 0, fail: 0, skipped: 1, cancelled: 0 });
  fs.appendFileSync(path.join(cwd, file), `
    const controller = new AbortController();
    test('cancelled fixture', { signal: controller.signal }, () => {
      controller.abort(new Error('intentional cancellation'));
      return new Promise(() => {});
    });
  `);
  assert.equal((await runLegacy(cwd, [file])).status, 1);
  const { status, stdout } = await runSuite(cwd, [file]);
  assert.equal(status, 1);
  assertSummary(stdout, { tests: 4, pass: 0, fail: 0, skipped: 1, cancelled: 1 });
  assert.match(stdout.split('✖ failing tests:')[1] || '', /cancelled fixture/);
});

test('an unloadable file or a worker exiting nonzero makes the suite fail like the CLI', async () => {
  const cwd = makeTempDir('runner-args-');
  for (const [file, content] of [['load.test.js', 'const ='], ['exit.test.js', 'process.exit(1)']]) {
    fs.writeFileSync(path.join(cwd, file), content);
    assert.equal((await runLegacy(cwd, [file])).status, 1);
    const result = await runSuite(cwd, [file]);
    assert.equal(result.status, 1, file);
    assertSummary(result.stdout, { tests: 1, pass: 0, fail: 1, skipped: 0, cancelled: 0 });
    assert.ok(result.stdout.split('✖ failing tests:')[1]?.includes(file));
  }
});

test('inherited focus and quoted name patterns run the same selected callbacks as the CLI', async () => {
  const cwd = makeTempDir('runner-args-');
  const file = 'neutral.test.js';
  fs.writeFileSync(path.join(cwd, file), `
    const test = require('node:test');
    test('ordinary', () => console.log('RAN ordinary'));
    test.only('focus', () => console.log('RAN focus'));
    test('specific focused test', () => console.log('RAN specific'));
  `);
  const inherited = [['--test-only', 'focus']];
  // Node 20 supports a name pattern on its command line but rejects it in NODE_OPTIONS.
  const canInheritPattern = process.allowedNodeEnvironmentFlags.has('--test-name-pattern');
  if (canInheritPattern) inherited.push(['--test-name-pattern="^specific focused test$"', 'specific']);
  for (const [nodeOptions, callback] of inherited) {
    const legacy = await runLegacy(cwd, [file], { nodeOptions });
    const suite = await runSuite(cwd, [file], { nodeOptions });
    for (const result of [legacy, suite]) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.match(/^RAN \w+$/gm), [`RAN ${callback}`], nodeOptions);
    }
  }
  const nodeOptions = canInheritPattern ? '--test-name-pattern=^focus$' : '';
  const args = ['--test-name-pattern', '^specific focused test$'];
  if (!canInheritPattern) args.push('--test-name-pattern=^focus$');
  const legacy = await runNode(cwd, ['--test', '--test-reporter=spec', ...args, file], { nodeOptions });
  const suite = await runNode(cwd, [...args, launcher], { nodeOptions, input: JSON.stringify([file]) });
  for (const result of [legacy, suite]) {
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.match(/^RAN \w+$/gm), ['RAN focus', 'RAN specific']);
  }
});

test('unmapped node:test options are rejected before any file runs', async () => {
  const cwd = makeTempDir('runner-args-');
  const files = ['first.test.js', 'second.test.js'];
  for (const file of files) {
    fs.writeFileSync(path.join(cwd, file), `
      require('node:test')('worker', () => {
        console.log('RAN worker', globalThis.workerPosition ?? 0);
        globalThis.workerPosition = 1;
      });
    `);
  }
  if (Number(process.versions.node.split('.')[0]) >= 22) {
    // Node 22 has the experimental spelling on its command line only.
    const canInherit = process.allowedNodeEnvironmentFlags.has('--test-isolation');
    const isolation = canInherit ? '--test-isolation' : '--experimental-test-isolation';
    const option = `${isolation}=none`;
    const legacy = canInherit ? await runLegacy(cwd, files, { nodeOptions: option })
      : await runNode(cwd, ['--test', '--test-reporter=spec', option, ...files]);
    const suite = canInherit ? await runSuite(cwd, files, { nodeOptions: option })
      : await runNode(cwd, [option, launcher], { input: JSON.stringify(files) });
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.deepEqual(legacy.stdout.match(/^RAN worker \d+$/gm), ['RAN worker 0', 'RAN worker 1']);
    assert.equal(suite.status, 1);
    assert.ok(suite.stderr.includes(`Unsupported node:test option: ${isolation}`), suite.stderr);
    assert.doesNotMatch(suite.stdout, /RAN worker|ℹ tests/);
  }
  const reporter = await runNode(cwd, ['--test-reporter=tap', launcher], { input: JSON.stringify(files) });
  assert.equal(reporter.status, 1);
  assert.match(reporter.stderr, /Unsupported node:test option: --test-reporter/);
  assert.doesNotMatch(reporter.stdout, /RAN worker|ℹ tests/);
});

test('the launcher refuses an invalid or empty file list rather than discovering tests', async () => {
  const cwd = makeTempDir('runner-args-');
  fs.writeFileSync(path.join(cwd, 'decoy.test.js'), "throw Error('UNREQUESTED TEST');");
  for (const input of ['null', '[]', '{}', '["decoy.test.js", false]', '[""]', '{', '']) {
    const result = await runNode(cwd, [launcher], { input });
    assert.equal(result.status, 1, JSON.stringify(input));
    assert.match(result.stderr, /Expected a JSON array containing at least one non-empty test file name/);
    assert.doesNotMatch(result.stdout + result.stderr, /UNREQUESTED TEST|ℹ tests/);
  }
});

test('failure to start the test runner prints the spawn error code and message', async () => {
  const cwd = makeTempDir('runner-args-');
  const missing = path.join(cwd, 'absent-directory');
  const result = await runChild(cwd, ['-e', `
    const [runner, missing, cwd] = process.argv.slice(1);
    const { status } = require(runner).runPluginSuite(['never.test.js'], { cwd: missing, tempParent: cwd });
    process.exitCode = status ?? 1;
  `, runner, missing, cwd]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not run node:test \(ENOENT\): spawnSync .+ ENOENT/);
});
