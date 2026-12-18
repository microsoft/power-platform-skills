#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runGuardedTestSuite, reportAzCalls } = require('./tests/helpers/az-guard.js');
const root = __dirname;
function findTests(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const tests = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) tests.push(...findTests(full));
    else if (/.test.js$/.test(entry.name)) tests.push(full);
  }
  return tests;
}
const tests = findTests(path.join(root, 'tests'));
if (!tests.length) { console.error('No tests found under scripts/tests'); process.exit(1); }
// Every test process finds a stand-in `az` first on PATH (tests/helpers/az-guard.js): a signed-out Azure CLI that records the calls made
// to `az` by name through a shell or the process runner, so the run fails on them even when the test passed (what it misses: az-guard.js).
const result = runGuardedTestSuite(os.tmpdir(), tests, { cwd: path.resolve(root, '..') });
process.stdout.write(reportAzCalls(result.azCalls));
process.exitCode = result.azCalls.length ? 1 : result.status ?? 1;
