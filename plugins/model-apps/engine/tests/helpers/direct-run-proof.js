'use strict';
// Evaluated INSIDE a hosted realm (helpers/hosted-realm.js) by the bare-V8 proofs of the operations that run through
// engine/direct-run.js (engine/tests/write-operations-bare-v8.test.js): it runs one of them over the ports the test hands
// in, which cross into the realm as realm functions (helpers/realm-copy.js), so the operation, the runner and everything they
// require run on the hosting worker's globals only. The `require`s below are answered by the realm's engine bundle, so a proof
// must bundle each module named here (its `entries`).
const { runDirect } = require('../../direct-run.js');
const solutionProvision = require('../../operations/solution-provision.js');

const OPERATIONS = { 'solution.provision': solutionProvision };

/** Runs operation `id` over `ports`; answers what runDirect answers, the error with its code, message and outcome only. */
async function run(id, input, ports) {
  const answer = await runDirect(OPERATIONS[id], { input, ports });
  if (answer.ok) return { ok: true, result: answer.result };
  const { code, message, outcome, details } = answer.error;
  return { ok: false, error: details === undefined ? { code, message, outcome } : { code, message, outcome, details } };
}

module.exports = { run };
