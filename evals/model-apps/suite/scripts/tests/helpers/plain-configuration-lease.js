'use strict';
// What a build root's plain lease always hands the engine body for configuration, for engine-route tests about another family:
// the carrier's answer on a plain lease (scripts/host/build-root-leases.js `configurationView`, literal null) and the shape of
// the configuration maker's port (engine/build/lease-makers.js). The body asks the carrier once per run whether or not the
// App Spec uses configuration, and refuses to run without both, so such a test seals them beside its own operations. Every
// entrance throws: a test that reaches a configuration write through this stand-in fails loudly instead of passing unnoticed.

const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');

const refuse = (name) => () => { throw new Error(`the stand-in configuration port's ${name} was called`); };

const configuration = Object.freeze({
  run: refuse('run'),
  claimValue: refuse('claimValue'),
  valueWrite: refuse('valueWrite'),
  creates: Object.freeze({ run: refuse('creates.run') }),
  edits: Object.freeze({ run: refuse('edits.run') }),
});
const configurationView = () => null;
// The lease's ordinary create port, which the root seals beside the lease's SDKs and the engine entry hands the body as
// `opts.creates` (scripts/host/build-root-leases.js leaseCreatesOf): the same plain allocator, so a create works as it does there.
const leaseCreates = Object.freeze({ run: createPassthroughCreates().run });

module.exports = { configuration, configurationView, leaseCreates };
