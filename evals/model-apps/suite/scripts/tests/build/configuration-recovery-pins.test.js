'use strict'; // @test area=build layer=unit kind=golden
// The configuration recovery command line (scripts/configuration-recovery.js) against what it answered before its rules moved into the
// engine (golden/configuration-recovery-pins.json, recorded by helpers/configuration-recovery-pins.js --write from the code the pins
// hold): stdout and stderr bytes, the exit code, every request with a hash of its body, every file effect in order and the files left,
// after a create stopped at a configuration create position by a lost answer, a 401, a 412, a 429, a 500 or a reset connection; every
// argument form; an unreadable receipt moved aside; a second process holding the lease, and a lease whose owner is gone.
//
// The whole golden is checked by `node scripts/tests/helpers/configuration-recovery-pins.js --check` (about a minute); this test runs a
// sample of it on every change. The command line's pins are dealt over two files so each runs well inside the time a bare-V8 proof's
// child gives a file on a slow runner (helpers/configuration-recover-cases.js GROUPS); the unit prepared and never sent and the
// redaction scan are in configuration-recovery-pins-redaction.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { recordAll, GOLDEN } = require('../helpers/configuration-recovery-pins.js');
const { TABLES: { RECOVERY_SCENARIOS, RECOVERY_FORMS } } = require('../helpers/configuration-recover-cases.js');

test('the recovery command line answers what it answered: the sampled faults, argument forms, quarantine and lease', async () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordAll({ route: 'script', scenarios: RECOVERY_SCENARIOS, forms: RECOVERY_FORMS, extras: true });
  assert.deepEqual(leaked, []);
  for (const name of RECOVERY_SCENARIOS) assert.deepEqual(now.scenarios[name], golden.scenarios[name], name);
  for (const name of RECOVERY_FORMS) assert.deepEqual(now.arguments[name], golden.arguments[name], name);
  assert.deepEqual(now.quarantine, golden.quarantine, 'quarantine');
  assert.deepEqual(now.lease, golden.lease, 'lease');
  const commands = new Set(RECOVERY_SCENARIOS.flatMap((name) => now.scenarios[name].map((run) => run.argv[0])));
  assert.deepEqual([...commands].sort(), ['inspect', 'prepare', 'resolve'], 'every command runs in the sample');
});
