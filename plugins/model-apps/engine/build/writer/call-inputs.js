'use strict';
// What one call of the build is given, read once from its options. Moved from host/sdk-build.js unchanged.

const { PHASES } = require('../../support/stages.js');
const { typedOutcomesOf } = require('../../contract/typed-outcomes.js');

// One call of runSdkBuild is one attempt: a caller that retries a halted build (build-model-app.js buildModelApp) calls it again
// with a new options bag for each attempt. Nothing in this file outlives the call. What the attempts of one invocation share is
// the caller's: the objects it makes once and hands every attempt by reference (the publication barrier, the binding groups, the
// set of tables the build created, the fresh-read retry, the command-state observer, the SDK clients and the throttle budget), so
// each attempt reads them from its own options, where they are the same objects as the attempt before saw.
//
// The call inputs of runSdkBuildPhases: what is read from the options before the plan, made fresh for this call, first. An option
// only an apply needs is not read here, so a dry run never reads one.
/**
 * @typedef {object} CallInputs
 * @property {object} spec the app spec being built
 * @property {object} opts the options of runSdkBuild, as the caller passed them for this call
 * @property {object} sdk the SDK client that sends the solution header (metadata and records)
 * @property {boolean} apply false for a dry run
 * @property {boolean} sampleData whether the sample-data phase writes rows
 * @property {boolean} publish whether the publish phase publishes
 * @property {Function} emit the progress sink of the runner
 * @property {object} provision the header-less SDK client for solution lifecycle and artifact pushes (opts.provisionSdk, else sdk)
 * @property {string[]} phases the phases selected (opts.phases, else PHASES): the caller's list, asked each time a step decides
 * @property {Function} has whether a phase is selected, asked of the list as it is when asked
 * @property {number} concurrency how many artifacts a phase sends at once
 * @property {object} ports the writer's ports (engine/ports/writer.js): the same frozen object as `run.ports`
 * @property {object} defaults the makers of what a part uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS): the
 *   frozen copy the entry took, the same object as `run.defaults`; a part calls one where it made its own before, so the object it
 *   makes is the same and is made at the same moment
 */
/** @returns {CallInputs} and `bound`, only when the engine root carries it (its sealer's private record): never on today's route */
function createCallInputs(spec, opts, bound, barrier, ports, defaults) {
  const { sdk, apply = false, sampleData = false, publish = false } = opts;
  const emit = opts.emit || (() => undefined);
  // Header-less client for solution lifecycle + artifact pushes (Dataverse rejects the
  // MSCRM.SolutionUniqueName header on createSolution and on savedquery/systemform/appmodule
  // creates); metadata + records keep the header-ful `sdk`. Reads (find*/fetch*) ignore the
  // header, so either client works for discovery. A typed SDK's pushes are read at one choke point: a final outcome vetoes the run (final-outcome-veto.js); its barrier first takes the workspace's default-view holds (ports.stores.defaultViewHolds).
  const provision = ((given) => (typedOutcomesOf(given) ? require('../../managed/final-outcome-veto.js').vetoFinalPushes(given, barrier && ports.stores.defaultViewHolds.holdPersistedDefaultViews(barrier, { workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env })) : given))(opts.provisionSdk || sdk);
  const phases = opts.phases || PHASES;
  const has = (p) => phases.includes(p);
  const concurrency = opts.concurrency || 4;
  return { spec, opts, sdk, apply, sampleData, publish, emit, provision, phases, has, concurrency, ports, defaults, ...(bound ? { bound } : {}) };
}

module.exports = { createCallInputs };
