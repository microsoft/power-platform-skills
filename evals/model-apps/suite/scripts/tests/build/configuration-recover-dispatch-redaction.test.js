'use strict'; // @test area=build layer=unit kind=golden
// The dispatcher's route of configuration recovery (`node scripts/modelapps.js configuration.recover …`) against what the command line
// answered before its rules moved into the engine, over a unit prepared and never sent (golden/configuration-recovery-unsent.json),
// which cancel-unsent resolves; and the redaction scan: no value a build bound reaches any raw output, request or file of the
// dispatcher's runs. One group of the dispatcher's pins (helpers/configuration-recover-cases.js GROUPS); the sampled faults are in
// configuration-recover-dispatch.test.js, the switch spellings in configuration-recover-dispatch-switches.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { recordAll, recordUnsent, UNSENT_GOLDEN } = require('../helpers/configuration-recovery-pins.js');
const { TABLES: { PRIVATE } } = require('../helpers/configuration-recover-cases.js');
const { goldenComparer } = require('../helpers/configuration-recover-dispatch.js');

const { same } = goldenComparer();

test('the dispatcher route cancels a unit prepared and never sent as the command line did', async () => {
  const golden = JSON.parse(fs.readFileSync(UNSENT_GOLDEN, 'utf8'));
  const { golden: now, leaked } = await recordUnsent({ route: 'dispatch' });
  assert.deepEqual(leaked, []);
  assert.equal(now.runs.length, golden.runs.length, 'the runs');
  now.runs.forEach((run, i) => same(run, golden.runs[i], `unsent run ${i}`));
  // The completed resolution is the command line's stop: OPERATION_FAILED, partial (the receipt changed), the printed object kept.
  const { error } = now.runs[2].parsed;
  assert.deepEqual([error.code, error.outcome, error.details.payload.code], ['OPERATION_FAILED', 'partial', 'configuration-create-reconciled']);
});

test('on the dispatcher route no value a build bound, a variable value or a connection reference, reaches any raw output, request or file', async () => {
  const all = await recordAll({ route: 'dispatch', scenarios: ['lost@2', 'lost@3'], forms: ['inspect --deployment-settings'], extras: true, secrets: PRIVATE });
  const unsent = await recordUnsent({ route: 'dispatch', secrets: PRIVATE });
  for (const { leaked, planted } of [all, unsent]) {
    assert.deepEqual(leaked, []);
    assert.ok(planted.includes(PRIVATE.value) && planted.includes(PRIVATE.connectionId), `bound: ${planted.join(', ')}`);
  }
});
