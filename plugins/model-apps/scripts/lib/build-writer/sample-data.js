'use strict';
// The sample data phase. Moved from lib/sdk-build.js unchanged.

// The engine half of the table provisioning, not its library binding (lib/entity-provision.js): the binding's one addition to this call
// is a default for the warning's writer — the process's stderr — and this phase hands the writer's diagnostics port instead, which on the
// local route writes that same text to that same stream (sdk-build.js nodeWriterPorts).
const { provisionSampleData } = require('../../../engine/features/tables/entity-provision.js');
const { takePorts } = require('../../../engine/support/required-ports.js');
const { refuseSeedIntoUnsecuredColumns } = require('./field-security-steps.js');

// The sample-data phase.
async function sampleDataPhase(callInputs, attemptState) {
  // The port first, read once: a caller that hands none is refused by name before the phase reads the spec or sends a row.
  const { line } = takePorts('sampleDataPhase', callInputs.ports, { diagnostics: ['line'] }).diagnostics;
  const { spec, sdk, sampleData, provision, has, opts } = callInputs;
  const { runner, result } = attemptState;

  // 3. Sample data (opt-in): topological, $parent -> @odata.bind on the lookup nav prop.
  {
    if (!has('data-model')) await refuseSeedIntoUnsecuredColumns({ runner, spec, provision });
    // The keyless inserts an earlier attempt of this invocation proved (build-model-app.js seededSamples): the whole-run retry does not send them again.
    const seeded = opts.seededSamples instanceof Map ? { done: opts.seededSamples, environment: opts.env || '' } : null;
    const sd = await provisionSampleData({ sdk, provision, runner, spec, dataModel: attemptState.dataModel, seeded, writeStderr: line });
    Object.assign(result.created.records, sd.records);
  }
}

module.exports = { sampleDataPhase };
