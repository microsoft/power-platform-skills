'use strict';
// Which tests a suite run actually ran. node:test passes a run whose every test skipped, so a runner that exists to run certain
// tests (the live parity recordings, the POSIX-only tests on a POSIX cell) must count them itself. The suite launcher
// (node-test-suite.js) appends one JSON line per test it reports to the file RESULTS_ENV names, e.g.
//   {"name":"a real SIGINT …","file":"/…/exit-cleanup.test.js","nesting":0,"type":"test","skip":"Windows has no signals…","todo":false,"passed":true}
// `skip` and `todo` are false, true, or the reason given (a skipped test is reported as passed). Node 20 also reports each file
// as a test of its own, named by the file's path; that one and any suite are left out here.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RESULTS_ENV } = require('./node-test-suite.js');

const isFileWrapper = (record, cwd) => record.nesting === 0 && /\.[cm]?js$/.test(record.name) && fs.existsSync(path.resolve(cwd, record.name));

function readResults(file, cwd = process.cwd()) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    .filter((record) => record.type !== 'suite' && !isFileWrapper(record, cwd));
}

// Runs `files` through `run` (scripts/run-tests.js runPluginSuite, or its shape) with the launcher writing its results to a file
// of its own outside the suite's temp folder (which must be empty when the suite ends), and answers that run's result with
// `tests`, every test it reported. A launcher that never wrote the file (it did not start) answers no tests.
function runWithResults(files, { run, env = process.env, ...options }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-apps-results-'));
  const file = path.join(dir, 'results.jsonl');
  try {
    const result = run(files, { ...options, env: { ...env, [RESULTS_ENV]: file } });
    return { ...result, tests: readResults(file, options.cwd || process.cwd()) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const skipped = (record) => record.skip !== false && record.skip !== undefined;
const todo = (record) => record.todo !== false && record.todo !== undefined;

// How many tests were reported, ran (neither skipped nor todo), skipped and todo; which failed.
function tallyOf(tests) {
  return {
    total: tests.length,
    ran: tests.filter((t) => !skipped(t) && !todo(t)).length,
    skipped: tests.filter(skipped).length,
    todo: tests.filter(todo).length,
    failed: tests.filter((t) => !t.passed && !skipped(t) && !todo(t)).length,
  };
}

module.exports = { RESULTS_ENV, readResults, runWithResults, tallyOf, skipped };
