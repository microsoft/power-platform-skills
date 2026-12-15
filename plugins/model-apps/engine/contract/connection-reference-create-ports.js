'use strict';
// The ports of the `connectionReference.create` operation (engine/operations/connection-reference-create.js), by port and method: data
// only, so the descriptor reads them without loading the run (engine/features/configuration/connection-reference-create.js, which takes
// the same lists).
//   environment — the platform, as the host holds it (the one port: the Node host binds an operation's methods on its environment):
//     client(env) — the HTTP client the SDK writes through for `env`: every configuration write sent once (a create whose answer was
//       lost is never sent again, which could make a second row);
//     withThrowawaySdk(options, fn) — runs fn(make) over a maker SDK in a workspace of its own, removed when fn settles;
//     refusalText({ status, data }, context) — the established refusal line for a server's answer (the command line's own wording,
//       the 401 identity advice included), or null when there is none;
//     readDeploymentBindings, configurationContext, planConfiguration, applyConfiguration — the configuration helper the App Spec
//       build writes `connectionReferences` through (the host's host/configuration-artifacts.js), the context with the host's create port.
const CONNECTION_REFERENCE_PORTS = Object.freeze({
  environment: Object.freeze(['client', 'withThrowawaySdk', 'refusalText', 'readDeploymentBindings', 'configurationContext', 'planConfiguration', 'applyConfiguration']),
});

module.exports = { CONNECTION_REFERENCE_PORTS };
