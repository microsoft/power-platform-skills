#!/usr/bin/env node
'use strict';
// Runs the memory limits the suite skips: each measures real commands at full size, one file and one process at a time, too slow for every
// cell and judged against limits set on one system. CI runs them once (.github/workflows/model-apps-script-tests.yml
// test-model-apps-limits), on Windows and Node 26, where the limits were set.
//
//   node scripts/tests/run-limits.js      # from evals/model-apps/suite; needs the 2.31.1 release (helpers/downgrade-release.js)
//
// It judges what does not depend on how fast or how busy the machine is (LIMITS_ON_HOSTED_RUNNER=1): that each command completes under its
// heap limit with the output and requests it has without one, and holds no more than the release and a written margin.
// Left to a quiet machine, where the test file is run with its own switch:
//   - what varies between runs by as much as it is from its bound: seconds, the fixed ceilings on a sampled peak, the smallest heap of a
//     verify (20 or 22 MiB, bound 20) and of a settled data fix (62 to 80 MB, bound 78: cli/data-fix-batch-journal-memory.test.js, whose
//     bound on bytes a row runs in the suite);
//   - the dispatcher's reports, which bind nothing;
//   - the comparisons that need a plugin folder of the caller's (DOWNLOAD_FLOORS_PARENT_PLUGIN, DOWNLOAD_FLOORS_REFERENCE_PLUGIN), and the
//     heap ladder of cli/data-fix-memory.test.js.
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FILES = Object.freeze(['cli/dispatcher-freeze.test.js', 'download/download-floors.test.js', 'teardown/teardown-row-heavy.test.js']);
const SWITCHES = Object.freeze({ DISPATCHER_FREEZE_QUIET: '1', DOWNLOAD_FLOORS_QUIET: '1', MODEL_APPS_ROW_HEAVY_PREVIEW: '1', LIMITS_ON_HOSTED_RUNNER: '1' });
const NAMES = '/quiet: (?!reference)|a preview of 128,000/';
// How many top-level tests NAMES names. A renamed test would otherwise leave the run green with nothing measured.
const TESTS = 8;

// The top-level results of a TAP stream that ran (not skipped): `ok 3 - quiet: ...`, `not ok 4 - ...`.
function resultsOf(tap) {
  return [...tap.matchAll(/^(not )?ok \d+ - (.*)$/gm)].filter((m) => !/# SKIP/.test(m[2])).map((m) => ({ ok: !m[1], name: m[2].trim() }));
}

function main() {
  const args = ['--test', '--test-concurrency=1', '--test-reporter=tap', `--test-name-pattern=${NAMES}`, ...FILES.map((file) => path.join(__dirname, ...file.split('/')))];
  const run = spawnSync(process.execPath, args, { env: { ...process.env, ...SWITCHES }, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] });
  process.stdout.write(run.stdout || '');
  const results = resultsOf(run.stdout || '');
  const passed = results.filter((r) => r.ok).length;
  process.stdout.write(`limits: ${passed} of ${TESTS} passed\n`);
  return run.status === 0 && results.length === TESTS && passed === TESTS ? 0 : 1;
}

if (require.main === module) process.exitCode = main();

module.exports = { FILES, SWITCHES, NAMES, TESTS, resultsOf };
