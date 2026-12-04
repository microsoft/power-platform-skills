'use strict'; // @test area=build layer=unit kind=golden
// The configuration recovery command line (scripts/configuration-recovery.js) against what it answered before its rules moved into the
// engine (golden/configuration-recovery-pins.json, recorded by helpers/configuration-recovery-pins.js --write from the code the pins
// hold): stdout and stderr bytes, the exit code, every request with a hash of its body, every file effect in order and the files left,
// after a create stopped at a configuration create position by a lost answer, a 401, a 412, a 429, a 500 or a reset connection; every
// argument form; an unreadable receipt moved aside; a second process holding the lease, and a lease whose owner is gone; and a unit
// prepared and never sent, which cancel-unsent resolves (golden/configuration-recovery-unsent.json). No value the deployment settings
// bind — the sample's, and a variable value and a connection reference no fixture prints — reaches any raw output, request or file.
//
// The whole golden is checked by `node scripts/tests/helpers/configuration-recovery-pins.js --check` (about a minute); this test runs a
// sample of it on every change.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { recordAll, recordUnsent, GOLDEN, UNSENT_GOLDEN } = require('./helpers/configuration-recovery-pins.js');

// Every fault kind, each at a position where a unit is left open (so prepare and resolve run as well as inspect).
const SCENARIOS = ['lost@2', '401@4', '412@6', '429@3', '500@5', 'reset@7'];
const FORMS = ['--help', '--app-dir=value form', '--spec form', 'unknown option', 'prepare no env', 'resolve a wrong token', 'quarantine of a valid receipt'];
// What a build binds in the redaction runs: values no fixture prints, so finding one anywhere is a leak, never a coincidence.
const PRIVATE = { value: 'https://recovery-private-4f2d9a.contoso.com', connectionId: 'recovery-private-connection-8e3b71' };

test('the recovery command line answers what it answered: the sampled faults, argument forms, quarantine and lease', async () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordAll({ route: 'script', scenarios: SCENARIOS, forms: FORMS, extras: true });
  assert.deepEqual(leaked, []);
  for (const name of SCENARIOS) assert.deepEqual(now.scenarios[name], golden.scenarios[name], name);
  for (const name of FORMS) assert.deepEqual(now.arguments[name], golden.arguments[name], name);
  assert.deepEqual(now.quarantine, golden.quarantine, 'quarantine');
  assert.deepEqual(now.lease, golden.lease, 'lease');
  const commands = new Set(SCENARIOS.flatMap((name) => now.scenarios[name].map((run) => run.argv[0])));
  assert.deepEqual([...commands].sort(), ['inspect', 'prepare', 'resolve'], 'every command runs in the sample');
});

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
