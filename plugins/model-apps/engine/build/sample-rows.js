'use strict';
// The sample-data operations' shared reading of a spec (data.plan, data.add): the spec with its rows put back by reference, and the
// sample-data steps a build plans for it, and the call the build's sample-data phase (writer/sample-data.js) takes.

const { planFor } = require('./writer/plan.js');
const { SEED_SECURITY_STEP } = require('./writer/field-security-steps.js');

/**
 * The spec with `rows` as its sampleData: a shallow copy of the spec's own keys, the rows the host's own object (never copied). A spec
 * the host handed with no rows (`rows` undefined) is returned as it is.
 */
function withRows(spec, rows) {
  return rows === undefined ? spec : { ...spec, sampleData: rows };
}

/**
 * The sample-data steps of the build's plan (plan.js planFor), `{ phase, label }` in the build's order: securing the seeded columns
 * first when the data-model phase does not run in the same build (it secures them itself), then one step per table with rows.
 */
function sampleSteps(spec, dataModelInRun) {
  const items = planFor(spec, { phases: ['sample-data'], sampleData: true }).filter((item) => item.phase === 'sample-data');
  return dataModelInRun ? items.filter((item) => item.label !== SEED_SECURITY_STEP) : items;
}

/**
 * The first argument of the build's sampleDataPhase, as the build hands it: the phases this run has (sample-data, and data-model when it
 * runs in the same build), the keyless inserts already proved (seeded), the environment the rows go to, and the warning-line sink.
 */
function phaseCall({ spec, sdk, provision, dataModelInRun, seeded, origin, line }) {
  return {
    spec,
    sdk,
    provision,
    has: (phase) => phase === 'sample-data' || (phase === 'data-model' && dataModelInRun),
    opts: { seededSamples: seeded, env: origin },
    ports: { diagnostics: { line } },
  };
}

module.exports = { withRows, sampleSteps, phaseCall };
