'use strict';
// The sample data phase. Moved from host/sdk-build.js unchanged.

// The engine half of the table provisioning, not its library binding (host/entity-provision.js): the binding's one addition to this call
// is a default for the warning's writer - the process's stderr - and this phase hands the writer's diagnostics port instead, which on the
// local route writes that same text to that same stream (sdk-build.js nodeWriterPorts).
const { provisionSampleData, sampleBinds } = require('../../features/tables/entity-provision.js');
const { decideUnkeyedSampleRows, sampleKeyTables, sampleRowsDecider, unkeyedSampleTables, withSampleKeyTypes } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../features/tables/unkeyed-sample-rows.js'));
const { takePorts } = require('../../support/required-ports.js');
const { refuseSeedIntoUnsecuredColumns } = require('./field-security-steps.js');
const { flowTablesWithRows } = require('./common.js');

// The keyless inserts an earlier attempt of this invocation proved (build-model-app.js seededSamples): the whole-run retry does not send them again.
const seededOf = (opts) => (opts.seededSamples instanceof Map ? { done: opts.seededSamples, environment: opts.env || '' } : null);

// Which tables' sample rows without a key this run adds, looked at before the build writes anything (sdk-build's preflight), so that a table
// that cannot be read, or rows that bind to rows left out, stop the build with nothing made. A build without sample data reads nothing.
async function checkUnkeyedSampleRows({ spec, provision, sampleData, has, opts }) {
  if (!has('sample-data') || !sampleData) return null;
  const { createdTables } = opts;
  // The types read of undeclared key columns are kept for the invocation, as the rows it proved are: its retry of the whole build does not read them again.
  const known = opts.sampleKeyTypes instanceof Map ? { types: opts.sampleKeyTypes } : null;
  return decideUnkeyedSampleRows({ spec, provision, known, seeded: seededOf(opts), made: (logical) => createdTables instanceof Set && createdTables.has(logical), stage: 'run', bindsOf: sampleBinds(spec), whoAmI: opts.whoAmI });
}

// Before the process flows are made ahead of the rows (common.js flowsComeFirst): whether the rows without a key of a flow's table are added at all, where the look before the first write left that to the sample data step.
// It is that step's own look, made ahead of it. A table whose rows are left out is noted with what the look found, which the step takes as it is, so nothing is read twice and the flows stay at their own place. One that is there
// and empty is looked at again by the step, which asks right before it adds: one read more, for that table only. None for a table this run made.
async function decideFlowTables({ spec, provision, sampleData, has, opts }, { unkeyedSampleRows: prior, createdTables }) {
  const asked = flowTablesWithRows(spec, { has, sampleData, unkeyed: prior });
  if (!(prior instanceof Map) || !asked.length) return;
  const made = (logical) => createdTables instanceof Set && createdTables.has(logical);
  const tables = sampleKeyTables(spec);
  const keyTypes = prior.keyTypes || { types: new Map(), unread: new Map() };
  const typed = withSampleKeyTypes(spec, keyTypes, { tables, stage: 'rows' });
  const decider = sampleRowsDecider({ spec: typed, provision, seeded: seededOf(opts), made, prior, keyTypes, stage: 'rows' });
  for (const { e, logical } of unkeyedSampleTables(typed)) {
    if (!asked.includes(logical) || prior.has(logical) || made(logical)) continue;
    const entry = await decider.decide(e);
    if (entry && entry.state === 'left') prior.set(logical, entry);
  }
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
    const seeded = seededOf(opts);
    // The waits for a lookup this run has just made (features/tables/new-metadata-lag.js): only a run whose data-model phase, which takes the same port, came first can have made one.
    const lag = has('data-model') ? takePorts('sampleDataPhase', callInputs.ports, { lag: ['now', 'sleep', 'random'] }).lag : {};
    const sd = await provisionSampleData({ sdk, provision, runner, spec, dataModel: attemptState.dataModel, seeded, writeStderr: line, unkeyed: attemptState.unkeyedSampleRows, createdTables: attemptState.createdTables, whoAmI: opts.whoAmI, ...lag });
    Object.assign(result.created.records, sd.records);
  }
}

module.exports = { checkUnkeyedSampleRows, decideFlowTables, sampleDataPhase };
