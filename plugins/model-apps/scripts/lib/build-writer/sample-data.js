'use strict';
// The sample data phase. Moved from lib/sdk-build.js unchanged.

const { provisionSampleData } = require('../entity-provision.js');
const { refuseSeedIntoUnsecuredColumns } = require('./field-security-steps.js');

// The sample-data phase.
async function sampleDataPhase(callInputs, attemptState) {
  const { spec, sdk, sampleData, provision, has, opts } = callInputs;
  const { runner, result } = attemptState;

  // 3. Sample data (opt-in): topological, $parent -> @odata.bind on the lookup nav prop.
  {
    if (!has('data-model')) await refuseSeedIntoUnsecuredColumns({ runner, spec, provision });
    // The keyless inserts an earlier attempt of this invocation proved (build-model-app.js seededSamples): the whole-run retry does not send them again.
    const seeded = opts.seededSamples instanceof Map ? { done: opts.seededSamples, environment: opts.env || '' } : null;
    const sd = await provisionSampleData({ sdk, provision, runner, spec, dataModel: attemptState.dataModel, seeded });
    Object.assign(result.created.records, sd.records);
  }
}

module.exports = { sampleDataPhase };
