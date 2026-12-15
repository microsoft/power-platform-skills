'use strict';
// When a part calls a member of the writer's defaults that only some builds call (engine/ports/writer.js WRITER_DEFAULTS_WHEN_USED and
// WRITER_DEFAULT_MEMBERS_WHEN_USED): ONE definition of each condition, asked by the part where it calls the member and by the entry,
// before the lease, of a member its host did not hand (engine/build/writer/entry.js willCall). Were the two written apart, the entry
// could refuse a build its part would never ask (a host left out a member this build does not need), or let through one it will.
// The entry asks them of what it can see before the lease: the options' client, the phases an apply runs, a store that may open.

const { PHASES } = require('../../support/stages.js');
const { usesConfiguration } = require('../../contract/configuration-artifacts.js');

// The run's managed table publisher is made only over a binding store and the provisioning client's dataverse client
// (engine/build/writer/run-form-retirement.js); without one there is no stored publish to recover.
const managesTables = (store, dataverse) => Boolean(store && dataverse);

// A stored publish that may have been sent is recovered only by a run that goes on to a phase from `views` onward
// (engine/build/writer/run.js): one that stops before them never publishes over it. `has(phase)` answers whether the run runs it.
const reachesViews = (has) => PHASES.slice(PHASES.indexOf('views')).some(has);

// The configuration kinds' runtime, on either route, for a spec that uses configuration (engine/build/writer/run.js); every other apply
// sweeps an earlier attempt's debt instead.
const callsConfigurationRuntime = (spec) => usesConfiguration(spec);

// The protected hookup is made for a managed-create gate in the options, over the run's binding store, unless the caller handed one
// (engine/build/writer/run-feature-state.js).
const callsProtectedHookup = (opts, store) => Boolean(opts.managedCreateGate && store && !opts.protectedConfiguration);

module.exports = { managesTables, reachesViews, callsConfigurationRuntime, callsProtectedHookup };
