'use strict'; // @test area=build layer=unit kind=golden
// The configuration recovery command line (scripts/configuration-recovery.js) against what it answered before its rules moved into the
// engine, over a unit prepared and never sent, which cancel-unsent resolves (golden/configuration-recovery-unsent.json); and the
// redaction scan: no value the deployment settings bind — the sample's, and a variable value and a connection reference no fixture
// prints — reaches any raw output, request or file. One group of the command line's pins (helpers/configuration-recover-cases.js
// GROUPS); the sampled faults, argument forms, quarantine and lease are in configuration-recovery-pins.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { recordAll, recordUnsent, UNSENT_GOLDEN } = require('../helpers/configuration-recovery-pins.js');
const { TABLES: { PRIVATE } } = require('../helpers/configuration-recover-cases.js');

test('a unit prepared and never sent: cancel-unsent resolves it, as the command line did', async () => {
  const golden = JSON.parse(fs.readFileSync(UNSENT_GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordUnsent({ route: 'script' });
  assert.deepEqual(leaked, []);
  assert.deepEqual(now, golden);
  // The golden is of a resolution that completed: the unit cancelled, and nothing left to recover.
  assert.deepEqual(golden.runs.map((run) => run.argv[0]), ['inspect', 'prepare', 'resolve', 'inspect']);
  assert.equal(JSON.parse(golden.runs[2].stdout).code, 'configuration-create-reconciled');
  assert.deepEqual(JSON.parse(golden.runs[3].stdout).units, []);
});

test('no value a build bound, a variable value or a connection reference, reaches any raw output, request or file of the command', async () => {
  const all = await recordAll({ route: 'script', scenarios: ['lost@2', 'lost@3'], forms: ['inspect --deployment-settings'], extras: true, secrets: PRIVATE });
  const unsent = await recordUnsent({ route: 'script', secrets: PRIVATE });
  for (const { leaked, planted } of [all, unsent]) {
    assert.deepEqual(leaked, []);
    // Both were bound: the deployment settings or the org the runs read hold each.
    assert.ok(planted.includes(PRIVATE.value) && planted.includes(PRIVATE.connectionId), `bound: ${planted.join(', ')}`);
  }
});
