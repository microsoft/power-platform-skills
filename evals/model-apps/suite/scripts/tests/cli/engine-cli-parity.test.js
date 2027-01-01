'use strict'; // @test area=cli layer=entry kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The command line, through the real dispatcher (scripts/modelapps.js) in a child process, answers each input in
// helpers/cli-parity-cases.js exactly as the base commit's dispatcher did: same exit code, same stdout, same stderr. The recorded
// answers come from running commit 680b4aaa (see the helper), so a change to admission that the command line would notice fails here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN, cases, runCase } = require('../helpers/cli-parity-cases.js');

const recorded = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'golden', 'engine-cli-parity.json'), 'utf8'));

for (const [name, c] of Object.entries(cases())) {
  test(`the command line answers the '${name}' input exactly as it did before admission`, () => {
    assert.ok(recorded[name], `no recorded answer for '${name}'`);
    assert.deepEqual(runCase(PLUGIN, c), recorded[name]);
  });
}

test('every recorded answer has its case, and every case its recorded answer', () => {
  assert.deepEqual(Object.keys(recorded).sort(), Object.keys(cases()).sort());
});
