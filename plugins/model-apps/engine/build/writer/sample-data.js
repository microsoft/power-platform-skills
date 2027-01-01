'use strict';
// The sample data phase. Moved from host/sdk-build.js unchanged.

// The engine half of the table provisioning, not its library binding (host/entity-provision.js): the binding's one addition to this call
// is a default for the warning's writer - the process's stderr - and this phase hands the writer's diagnostics port instead, which on the
// local route writes that same text to that same stream (sdk-build.js nodeWriterPorts).
const { provisionSampleData, sampleBinds } = require('../../features/tables/entity-provision.js');
const { decideUnkeyedSampleRows } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../features/tables/unkeyed-sample-rows.js'));
const { takePorts } = require('../../support/required-ports.js');
const { refuseSeedIntoUnsecuredColumns } = require('./field-security-steps.js');

// The keyless inserts an earlier attempt of this invocation proved (build-model-app.js seededSamples): the whole-run retry does not send them again.
const seededOf = (opts) => (opts.seededSamples instanceof Map ? { done: opts.seededSamples, environment: opts.env || '' } : null);

// Which tables' sample rows without a key this run adds, looked at before the build writes anything (sdk-build's preflight), so that a table
// that cannot be read, or rows that bind to rows left out, stop the build with nothing made. A build without sample data reads nothing.
async function checkUnkeyedSampleRows({ spec, provision, sampleData, has, opts }) {
  if (!has('sample-data') || !sampleData) return null;
  const { createdTables } = opts;
  // The types read of undeclared key columns are kept for the invocation, as the rows it proved are: its retry of the whole build does not read them again.
  const known = opts.sampleKeyTypes instanceof Map ? { types: opts.sampleKeyTypes } : null;
  try {
    return await decideUnkeyedSampleRows({ spec, provision, known, seeded: seededOf(opts), made: (logical) => createdTables instanceof Set && createdTables.has(logical), stage: 'run', bindsOf: sampleBinds(spec), whoAmI: opts.whoAmI });
  } catch (thrown) {
    if (thrown && typeof thrown === 'object' && Object.isExtensible(thrown)) thrown.beforeWriting = true; // as writer/run.js marks every check it makes before the first write
    throw thrown;
  }
}

// A row to add in an inactive status, which Dataverse refuses, stops the build here too, before anything is written where that is known, and else right before
// the rows (`run` then has the attempt's state; asked only where asksForInactiveRows says so, so that any other build keeps its turns). A run without the data-model phase has no value for a declared reason and stops on such a row by itself
// (entity-provision.js buildSeedGroup), with nothing written; a status code is sent as it is. Answers the tables that are settled, for the second look.
function asksForInactiveRows({ spec, sampleData, has }) {
  if (!has('sample-data') || !sampleData) return false;
  return (has('data-model') && (spec.entities || []).some((e) => (e.statusReasons || []).some((r) => r && r.state === 'Inactive')))
    || Object.values(spec.sampleData || {}).some((rows) => Array.isArray(rows) && rows.some((row) => row && typeof row.statuscode === 'number'));
}
async function checkInactiveSampleRows(callInputs, run = null) {
  if (!asksForInactiveRows(callInputs)) return undefined;
  const { spec, provision, opts } = callInputs;
  const createdTables = run ? run.createdTables : opts.createdTables;
  const settled = (run && run.settledInactiveRows) || new Set();
  await require('../../features/tables/inactive-sample-rows.js').refuseInactiveSampleRows({
    spec, provision, settled, made: (logical) => createdTables instanceof Set && createdTables.has(logical),
    ...(run ? { seeding: true, captured: (run.dataModel && run.dataModel.statusReasonValues) || {} } : {}),
  });
  return settled;
}

// The sample-data phase.
async function sampleDataPhase(callInputs, attemptState) {
  // The port first, read once: a caller that hands none is refused by name before the phase reads the spec or sends a row.
  const { line } = takePorts('sampleDataPhase', callInputs.ports, { diagnostics: ['line'] }).diagnostics;
  const { spec, sdk, sampleData, provision, has, opts } = callInputs;
  const { runner, result } = attemptState;

  // 3. Sample data (opt-in): topological, $parent -> @odata.bind on the lookup nav prop.
  {
    if (!has('data-model')) await refuseSeedIntoUnsecuredColumns({ runner, spec, provision });
    if (asksForInactiveRows(callInputs)) await checkInactiveSampleRows(callInputs, attemptState);
    const seeded = seededOf(opts);
    // The waits for a lookup this run has just made (features/tables/new-metadata-lag.js): only a run whose data-model phase, which takes the same port, came first can have made one.
    const lag = has('data-model') ? takePorts('sampleDataPhase', callInputs.ports, { lag: ['now', 'sleep', 'random'] }).lag : {};
    const sd = await provisionSampleData({ sdk, provision, runner, spec, dataModel: attemptState.dataModel, seeded, writeStderr: line, unkeyed: attemptState.unkeyedSampleRows, createdTables: attemptState.createdTables, whoAmI: opts.whoAmI, ...lag });
    Object.assign(result.created.records, sd.records);
  }
}

module.exports = { checkUnkeyedSampleRows, asksForInactiveRows, checkInactiveSampleRows, sampleDataPhase };
