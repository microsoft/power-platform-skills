'use strict'; // @test area=hosts layer=entry kind=guard
// model-apps' SDK Node entry (scripts/host/sdk-bundle.js) leaves the process alone: loading it and reading a form through it adds,
// replaces or changes none of the browser-shaped globals, keeps a host's own `window` and XML constructors as they were (members
// included), starts no timer, and reads the environment exactly where the build before the hosting steps read it. Before the
// hosting steps the vendored core needed a headless `window` / `self` / `navigator` / `document` installed at load and installed
// the XML globals at first use; this is the test that it no longer does, on every Node the suite runs on.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SCENARIOS, probeEntry, expectedReport } = require('./helpers/node-entry-check.js');

const ENTRY = path.resolve(__dirname, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'host', 'sdk-bundle.js');

for (const scenario of SCENARIOS) {
  test(`sdk-bundle.js leaves the process alone (host globals: ${scenario})`, () => {
    assert.deepEqual(probeEntry(ENTRY, scenario), expectedReport(scenario));
  });
}
