'use strict';
// The Node host of the engine's sample-data operations (engine/operations/data-plan.js data.plan, data-add.js data.add): the build's
// sample-data phase run through the engine, over the ports made here from what the build already holds for the phase.
//
//   environment — sampleRows(): the spec's own `sampleData`, by reference; withSampleRun(work): `work` gets the build's SDK, its
//                 provisioning reads, the data model, the keyless inserts this invocation proved (`seeded`), the object the new ids go
//                 into (`records`) and, when given, the build's own runner; emit(event) and line(text): the build's progress and its
//                 warning lines.
//
// Memory: sample rows can be many (220,000 is a real spec), and the engine copies its request once (host/engine-node-core.js
// encodeRequest). So the request carries the spec WITHOUT its rows (withoutSampleRows: a shallow copy of the spec's own keys, nothing
// deep-copied), and the operation reads the rows in place through sampleRows(). The rows are never encoded, copied or snapshotted, so a
// run through the engine needs what the phase called directly needs.
const { createNodeEngine, rethrow } = require('./engine-node-core.js');

// The spec's own keys in order, without `sampleData`; the spec itself when it has none of its own.
function withoutSampleRows(spec) {
  if (!spec || typeof spec !== 'object' || !Object.prototype.hasOwnProperty.call(spec, 'sampleData')) return spec;
  const rest = {};
  for (const key of Object.keys(spec)) if (key !== 'sampleData') rest[key] = spec[key];
  return rest;
}

function inputOf(spec, dataModelInRun) {
  return { spec: withoutSampleRows(spec), ...(dataModelInRun ? { dataModelInRun: true } : {}) };
}

async function runOnEngine(op, input, environment) {
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment });
  const envelope = await engine.run({ op, input });
  if (!envelope.ok) rethrow(envelope);
  return envelope.result;
}

/**
 * The sample-data steps a build would run for `spec` (data.plan): `{ steps: [{ phase, label }] }`.
 * @param {object} spec the App Spec, rows and all
 * @param {{ dataModelInRun?: boolean }} [options] whether the build's data-model phase runs before the sample-data one
 */
function planSampleDataOnEngine(spec, { dataModelInRun = false } = {}) {
  return runOnEngine('data.plan', inputOf(spec, dataModelInRun), { sampleRows: () => spec.sampleData });
}

/**
 * The sample-data phase through the engine's data.add: `{ tables: [{ table, rows }] }`, the new ids written into `session.records`; a
 * refusal of the phase's own (SAMPLE_DATA_OUTCOME_UNKNOWN, a failed insert) thrown again as it was thrown.
 * @param {object} spec the App Spec, rows and all
 * @param {{ origin: string, sdk: object, provision: object, dataModel: object, seeded?: Map|null, records: object, runner?: object,
 *   emit: (event: object) => void, line: (text: string) => void, dataModelInRun?: boolean }} session what the build holds for the phase
 */
function addSampleDataOnEngine(spec, session) {
  const { origin, sdk, provision, dataModel, seeded = null, records, runner, emit, line, dataModelInRun = false } = session;
  return runOnEngine('data.add', inputOf(spec, dataModelInRun), {
    sampleRows: () => spec.sampleData,
    withSampleRun: (work) => work({ origin, sdk, provision, dataModel, seeded, records, ...(runner ? { runner } : {}) }),
    emit,
    line,
  });
}

module.exports = { planSampleDataOnEngine, addSampleDataOnEngine, withoutSampleRows };
