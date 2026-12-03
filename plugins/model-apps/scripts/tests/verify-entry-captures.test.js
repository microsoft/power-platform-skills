'use strict'; // @test area=cli layer=entry kind=pin
// What verify's command line takes from this plugin's Node modules, when, and how it calls it, pinned from the code before its logic
// moved into the engine (fixtures/verify-entry-captures.json, recorded by helpers/record-verify-captures.js): for a run over the command
// line and over the dispatcher, every member it reads — at the entry's load or where the code first needs it (a lazy group, all its
// names together) — and every call of one, with its receiver and argument count, in order. A member read earlier or later, a handed
// function called as a method, or an argument added or dropped fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { captureScenario, FIXTURE } = require('./helpers/record-verify-captures.js');

const { scenarios } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const PLUGIN = path.join(__dirname, '..', '..');

// The command line's own run with the theme lookup (its lazy require and method call), the dispatcher's, and a refused spec.
for (const scenario of ['themed-app', 'dispatch-themed-app', 'refused-spec']) {
  test(`${scenario}: what the command takes from its Node modules, when and how`, () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-captures-test-'));
    try {
      assert.ok(scenarios[scenario].length > 0, `the fixture has ${scenario}`);
      assert.deepEqual(captureScenario(PLUGIN, scenario, scratch), scenarios[scenario]);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
}
