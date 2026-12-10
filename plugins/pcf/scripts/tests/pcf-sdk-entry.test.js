'use strict';
// pcf's SDK entry (scripts/lib/sdk-core.js, over pcf's byte copy of model-apps' vendored core) leaves the process alone: the same
// check as model-apps' sdk-node-entry.test.js, through the same shared probe, because pcf loads the core through its own entry and
// once installed its own headless `window` there.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const { SCENARIOS, probeEntry, expectedReport } = require(path.join(REPO_ROOT, 'evals', 'model-apps', 'suite', 'scripts', 'tests', 'helpers', 'node-entry-check.js'));

const ENTRY = path.join(REPO_ROOT, 'plugins', 'pcf', 'scripts', 'lib', 'sdk-core.js');

for (const scenario of SCENARIOS) {
  test(`sdk-core.js leaves the process alone (host globals: ${scenario})`, () => {
    assert.deepEqual(probeEntry(ENTRY, scenario), expectedReport(scenario));
  });
}
