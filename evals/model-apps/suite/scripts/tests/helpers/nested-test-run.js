'use strict';
// A test run started from inside a test — the plugin's own launcher (helpers/node-test-suite.js, run-tests.js runPluginSuite), a `node --test`, or a test file run
// directly — under a time limit, ended with its whole process tree when it reaches the limit, and started ONCE more after such a time-out.
//
// WHY the second start: node:test's coordinator (the process that runs the files in workers and reads their reports) can stall for ever on its own. It reads each
// worker's report as frames `FF 0F | 4-byte length | FF 0F | v8 value`; when a read ends in a byte 0xFF it holds that byte back at the END of what it has buffered
// instead of the front, so a frame whose length ends in 0xFF, cut by the pipe 6 bytes in, is put together in the wrong order. Mostly that throws; sometimes it leaves
// a "frame" that never completes, and the coordinator then loops at full CPU when the file ends: it prints nothing more and never exits
// (`FileTest#processRawBuffer` / `#drainRawBuffer`, lib/internal/test_runner/runner.js; the same in Node 20 and 22; neighbouring upstream reports nodejs/node#64706,
// nodejs/node#66164). It needs a slow coordinator and a read split at that one byte, so it is rare and does not repeat: it was seen on the macOS and Windows CI
// runners with Node 20, where a job went silent until its 30-minute limit. None of that is what a test here asserts, so a run that TIMES OUT is ended and run again;
// one that ends — passing, failing, crashing, with any exit code — is answered as it ended, never run again.
//
// In a log: a passing test with a diagnostic "… timed out on attempt 1 of 2 …" followed by what the run printed before it stalled. Two time-outs fail the test with
// what both attempts printed. When the Node versions in the CI matrix no longer show that diagnostic (the parser is fixed upstream, or Node 20 has left the matrix),
// the second start can go (ATTEMPTS = 1); keep the limit, which is what stops a stall from costing the whole job.

const fs = require('node:fs');
const path = require('node:path');
const { spawnResultTree } = require('../../../../../../plugins/model-apps/scripts/host/process-runner.js');
const { makeTempDir } = require('./temp-dirs.js');

// Three times the slowest passing nested run measured: 45 s, one 270-file launcher run (run-tests-arguments.test.js) on Node 22 on a loaded 32-core machine; on the
// CI runners the same run takes 3 to 22 s. Two attempts then stay under 5 minutes, far inside the job's 30.
const NESTED_RUN_LIMIT_MS = 135_000;
const ATTEMPTS = 2;
const TAIL = 3000;

// spawnResultTree finds a program by name on PATH, never by a path. Looked up in this Node's own folder, the name is this Node; the PATH given here is only for that
// lookup, and the child keeps the environment it is given.
const NODE_NAME = path.basename(process.execPath, path.extname(process.execPath));
const NODE_LOOKUP = { env: { PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) } };

let inputDir = null;
let inputs = 0;

const tail = (text) => (text.length > TAIL ? `...${text.slice(-TAIL)}` : text) || '(nothing)';

// One start of `node <args>`: `{ status, signal, stdout, stderr, error? }` as spawnResultTree gives it. spawnResultTree starts the child with stdin ignored; the
// launcher reads its file list from stdin, so `input` reaches it from a file, which is what a pipe that is written once and closed gives it.
async function startOnce(args, { cwd, env, input, limitMs }) {
  let stdin = 'ignore';
  if (input !== undefined) {
    inputDir ??= makeTempDir('nested-run-input-');
    const file = path.join(inputDir, `stdin-${++inputs}.txt`);
    fs.writeFileSync(file, input);
    stdin = fs.openSync(file, 'r');
  }
  try {
    return await spawnResultTree(NODE_NAME, args, {
      cwd, env, encoding: 'utf8', timeout: limitMs, maxBuffer: 16 * 1024 * 1024, stdio: [stdin, 'pipe', 'pipe'],
    }, NODE_LOOKUP);
  } finally {
    if (typeof stdin === 'number') fs.closeSync(stdin);
  }
}

/**
 * Runs `node <args>` (this Node) as a nested test run and answers `{ status, signal, stdout, stderr }` of the attempt that ended. `t` is the test's context: a
 * time-out that is retried is reported through `t.diagnostic`. `env` is the child's whole environment (the caller drops NODE_TEST_CONTEXT when the child must run
 * as a suite of its own); `beforeRetry` clears what a killed attempt left that the next one would trip over. A launch failure throws; a second time-out fails.
 */
async function runNestedTestRun(t, args, { cwd, env, input, limitMs = NESTED_RUN_LIMIT_MS, label, beforeRetry } = {}) {
  const name = label || `node ${args.join(' ').slice(0, 200)}`;
  const timedOut = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const started = Date.now();
    const result = await startOnce(args, { cwd, env, input, limitMs });
    if (result.error?.code !== 'ETIMEDOUT') {
      if (result.error) throw result.error;
      return result;
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const report = `${name} timed out on attempt ${attempt} of ${ATTEMPTS}: no end within ${limitMs / 1000} s (ended after ${seconds} s with its whole process tree, `
      + `${result.error.containment}).\nLast stdout:\n${tail(result.stdout)}\nLast stderr:\n${tail(result.stderr)}`;
    timedOut.push(report);
    if (attempt < ATTEMPTS) {
      t.diagnostic(`${report}\nStarting it once more: a time-out is taken for a stalled node:test coordinator, not a failure of the test (helpers/nested-test-run.js).`);
      if (beforeRetry) beforeRetry();
    }
  }
  throw new Error(`${name} timed out on all ${ATTEMPTS} attempts.\n\n${timedOut.join('\n\n')}`);
}

// A suite runner that waits with spawnSync (run-tests.js runPluginSuite, az-guard.js runGuardedTestSuite) cannot be bounded from inside the test that calls it, so
// it is called in a process of its own: `node nested-test-run.js <module> <export> <call file> <result file>` calls `require(module)[export](...call)` and writes
// what it answers to the result file. The run's output reaches this process's stdout and stderr, which runNestedTestRun keeps for a time-out's report.
async function callSuiteRunner(t, modulePath, exportName, callArgs, { cwd, env, beforeRetry, label } = {}) {
  const dir = makeTempDir('nested-run-call-');
  const callFile = path.join(dir, 'call.json');
  const resultFile = path.join(dir, 'result.json');
  fs.writeFileSync(callFile, JSON.stringify(callArgs));
  const run = await runNestedTestRun(t, [__filename, modulePath, exportName, callFile, resultFile], {
    cwd,
    env,
    label: label || `${exportName}(${JSON.stringify(callArgs[0]).slice(0, 120)})`,
    beforeRetry: () => {
      fs.rmSync(resultFile, { force: true });
      if (beforeRetry) beforeRetry();
    },
  });
  if (!fs.existsSync(resultFile)) {
    throw new Error(`${exportName} answered nothing (exit ${run.status}, signal ${run.signal}).\nstdout:\n${tail(run.stdout)}\nstderr:\n${tail(run.stderr)}`);
  }
  const answer = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  // Not enumerable, so a deepStrictEqual of the answer sees only what the runner answered.
  Object.defineProperty(answer, 'output', { value: run.stdout + run.stderr, enumerable: false });
  return answer;
}

if (require.main === module) {
  const [modulePath, exportName, callFile, resultFile] = process.argv.slice(2);
  const answer = require(modulePath)[exportName](...JSON.parse(fs.readFileSync(callFile, 'utf8')));
  // runGuardedTestSuite answers spawnSync's result: its streams went to this process's own, and a Buffer or a pid has no meaning in the caller.
  const { output, stdout, stderr, pid, error, ...rest } = answer;
  if (error) rest.error = { code: error.code, message: error.message };
  fs.writeFileSync(resultFile, JSON.stringify(rest));
}

module.exports = { runNestedTestRun, callSuiteRunner, NESTED_RUN_LIMIT_MS };
