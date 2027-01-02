'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function runNodeTestSuite(files, { cwd, stdio = 'inherit', env = process.env } = {}) {
  // CreateProcessW limits the whole command line to 32,767 characters, including the executable.
  // Send the exact discovery list on stdin so a large suite does not hit an OS argument limit.
  // https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw
  const childEnv = { ...env };
  // A caller can itself be a test. The launcher must run as a new suite, not a test worker.
  delete childEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [__filename], {
    cwd,
    env: childEnv,
    stdio: Array.isArray(stdio) ? ['pipe', ...stdio.slice(1)] : ['pipe', stdio, stdio],
    input: JSON.stringify(files),
  });
  reportStartFailure(result);
  return result;
}

function reportStartFailure(result) {
  if (result.error || result.status === null) {
    const code = result.error?.code || result.signal || 'UNKNOWN';
    const message = result.error?.message || (result.signal ? `terminated by ${result.signal}` : 'no exit status');
    process.stderr.write(`Could not run node:test (${code}): ${message}\n`);
  }
}

function nodeOptionsArgs(value = '') {
  // Node splits on spaces outside double quotes and unescapes backslashes only inside
  // quotes, e.g. --test-name-pattern="^specific focused test$" is one option.
  // See ParseNodeOptionsEnvVar: https://github.com/nodejs/node/blob/v22.22.1/src/node_options.cc
  return (value.match(/(?:[^ "]+|"(?:[^"\\]|\\.)*")+/gs) || [])
    .map((arg) => arg.replace(/"((?:[^"\\]|\\.)*)"/gs, (_, quoted) => quoted.replace(/\\(.)/gs, '$1')))
    .filter(Boolean);
}

function stripTestOptions(args, selection) {
  const remaining = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const equals = arg.indexOf('=');
    const flag = (equals < 0 ? arg : arg.slice(0, equals)).replaceAll('_', '-');
    if (flag === '--test-only' || flag === '--no-test-only') {
      selection.only = flag === '--test-only';
    } else if (flag === '--test-name-pattern') {
      // Node concatenates repeated list options, processing NODE_OPTIONS before argv.
      selection.testNamePatterns.push(equals < 0 ? args[++i].replace(/^\\-/, '-') : arg.slice(equals + 1));
    } else if (/^--(?:no-)?(?:experimental-)?test(?:-|$)/.test(flag)) {
      throw new Error(`Unsupported node:test option: ${flag}. Remove it to use this runner.`);
    } else {
      remaining.push(arg);
    }
  }
  return remaining;
}

function readFiles(json) {
  const message = 'Expected a JSON array containing at least one non-empty test file name.';
  let files;
  try { files = JSON.parse(json); } catch { throw new Error(message); }
  if (!Array.isArray(files) || files.length === 0 || !files.every((file) => typeof file === 'string' && file.length > 0)) {
    throw new Error(message);
  }
  return files;
}

// When this names a file, the launcher also appends one JSON line per test reported to it (helpers/test-results.js reads them):
// for the runners that must know which tests ran, since node:test passes a run whose every test skipped. Unset, nothing changes.
const RESULTS_ENV = 'MODEL_APPS_TEST_RESULTS_FILE';

// A skipped or todo test is reported through test:pass (or test:fail for a failing todo) with its `skip` / `todo` set: true, or
// the reason given. Node 20 also reports each file as a test named by its path; the reader leaves those out.
function noteResults(stream, file) {
  const note = (passed) => (data) => {
    const record = { name: data.name, file: data.file, nesting: data.nesting, type: data.details && data.details.type, skip: data.skip ?? false, todo: data.todo ?? false, passed };
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  };
  stream.on('test:pass', note(true)).on('test:fail', note(false));
}

function runFiles(files, { only, testNamePatterns } = {}, resultsFile = '') {
  // Before node:test is loaded and starts a file. What each file was last measured at is recorded for the model-apps suite alone (this file has a copy in pcf's).
  const measured = path.join(__dirname, 'test-durations.json');
  const watch = require('./stall-watch.js').watchForStall(files, { seconds: fs.existsSync(measured) ? JSON.parse(fs.readFileSync(measured, 'utf8')).seconds : {} });
  const { run } = require('node:test');
  const { spec } = require('node:test/reporters');
  let success;
  let unexpectedFailure = false;
  const unset = (value) => value === undefined || value === false;
  // Process isolation is the default. Unlike the CLI's default, run() is serial unless
  // concurrency is enabled; true gives the same availableParallelism()-1 sizing as --test.
  const stream = run({ files, concurrency: true, only, testNamePatterns });
  if (resultsFile) noteResults(stream, resultsFile);
  stream
    .on('test:summary', (summary) => {
      // Newer versions expose the same verdict the CLI uses.
      if (typeof summary.success === 'boolean') success = (success ?? true) && summary.success;
    })
    .on('test:fail', ({ todo, skip }) => {
      // Node 20 has no summary verdict. As in its CLI, an empty TODO reason is still a TODO.
      unexpectedFailure ||= unset(todo) && unset(skip);
    })
    .once('end', () => {
      const stopped = watch.stopped();
      if (!(success ?? !unexpectedFailure) || stopped.length) process.exitCode = 1;
      // Again below the summary, where a reader of a long log looks first.
      if (stopped.length) process.once('exit', () => process.stderr.write(`\nStopped because no test file ended any more:\n${stopped.map((words) => `  ${words}\n`).join('')}`));
    })
    // Always use spec, even on a pipe where older Node CLIs default to TAP: suite readers parse its summary.
    .compose(new spec())
    .pipe(process.stdout);
}

function main() {
  const source = require('node:fs').readFileSync(0, 'utf8');
  const [filesJson, selectionJson] = source.split('\n', 2);
  const selected = process.argv[2] === '--selected';
  const files = readFiles(selected ? filesJson : source);
  const selection = { testNamePatterns: [] };
  const env = { ...process.env };
  // The test files run in workers that inherit this process's environment; one that launches a suite of its own must not write
  // into this run's results, so only the launcher (and the relaunch below, through `env`) keeps the name.
  const resultsFile = process.env[RESULTS_ENV] || '';
  delete process.env[RESULTS_ENV];
  const envArgs = nodeOptionsArgs(env.NODE_OPTIONS);
  const remainingEnvArgs = stripTestOptions(envArgs, selection);
  const execArgs = stripTestOptions(process.execArgv, selection);
  if (remainingEnvArgs.length === envArgs.length && execArgs.length === process.execArgv.length) {
    runFiles(files, selected ? JSON.parse(selectionJson) : undefined, resultsFile);
    return;
  }

  // Inherited selectors also filter the coordinator's file wrappers on the programmatic route.
  // Start it without those CLI flags; run() forwards the equivalent options to the test workers.
  if (remainingEnvArgs.length !== envArgs.length) {
    env.NODE_OPTIONS = remainingEnvArgs.map((arg) => `"${arg.replace(/["\\]/g, '\\$&')}"`).join(' ');
  }
  const result = spawnSync(process.execPath, [...execArgs, __filename, '--selected'], {
    env,
    stdio: ['pipe', 'inherit', 'inherit'],
    input: `${JSON.stringify(files)}\n${JSON.stringify(selection)}`,
  });
  reportStartFailure(result);
  process.exitCode = result.status ?? 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { runNodeTestSuite, RESULTS_ENV };
