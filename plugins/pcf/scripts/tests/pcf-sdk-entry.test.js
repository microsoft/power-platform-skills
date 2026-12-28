'use strict'; // @test area=hosts layer=entry kind=behaviour
// pcf's SDK entry (scripts/lib/sdk-core.js, over pcf's byte copy of model-apps' vendored core) leaves the process alone: the same
// check as model-apps' sdk-node-entry.test.js, through pcf's copy of the same probe (scripts/validate-plugin-copies.js), because pcf
// loads the core through its own entry and once installed its own headless `window` there.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { SCENARIOS, probeEntry, expectedReport } = require('./helpers/node-entry-check.js');

const ENTRY = path.resolve(__dirname, '..', 'lib', 'sdk-core.js');

for (const scenario of SCENARIOS) {
  test(`sdk-core.js leaves the process alone (host globals: ${scenario})`, () => {
    assert.deepEqual(probeEntry(ENTRY, scenario), expectedReport(scenario));
  });
}
