'use strict';
// The Node side of the `connectionReference.create` operation (engine/operations/connection-reference-create.js): its environment
// port as scripts/create-connection-reference.js composes it for one run (engine/contract/connection-reference-create-ports.js) —
// the client, the established refusal line, the throwaway SDK workspace and the configuration helper (host/configuration-artifacts.js) the
// App Spec build writes `connectionReferences` through, all handed over by the entry, which destructured them when it was required (so an
// export replaced afterwards is not the one used, and a stub at the entry is), and each called bare.
//
// The test seams are the script's export's, unchanged: `httpClient` (the SDK's HttpClient in place of the az-token one) and `deps`
// ({ creates, fence }: a create port of the caller's own, or the stable-id functions the helper builds its own port from). Each is
// read where the script read it — the client when the run makes it, `deps.creates` and `deps.fence` when the configuration context
// is made — so a caller's object is read no earlier and no more often than before.

/**
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for the run's environment when omitted (a test seam)
 * @param {object} [deps] - { creates, fence } (see configurationContext); omitted, the helper's default create port: the plain
 *   pass-through (host/creates-passthrough.js)
 * @param {object} entry - what the entry captured: makeClient (env) => the command's own client; ensureOk the established refusal line
 *   (host/dataverse-auth.js); withThrowawaySdk (host/throwaway-sdk.js); readDeploymentBindings, configurationContext, planConfiguration
 *   and applyConfiguration (host/configuration-artifacts.js)
 * @returns {object} the environment port
 */
function connectionReferencePorts(httpClient, deps, {
  makeClient, ensureOk, withThrowawaySdk, readDeploymentBindings, configurationContext, planConfiguration, applyConfiguration,
}) {
  return {
    client: (env) => httpClient || makeClient(env),
    withThrowawaySdk: (options, fn) => withThrowawaySdk(options, fn),
    // ensureOk throws the established line for a non-2xx answer (the 401 identity advice included) and returns for a 2xx one.
    refusalText: (answer, context) => {
      try {
        ensureOk(answer, context);
      } catch (err) {
        return err.message;
      }
      return null;
    },
    readDeploymentBindings: (settings, spec) => readDeploymentBindings(settings, spec),
    configurationContext: (options) => configurationContext({ ...options, creates: deps.creates, fence: deps.fence }),
    planConfiguration: (spec, ctx) => planConfiguration(spec, ctx),
    applyConfiguration: (plan, ctx) => applyConfiguration(plan, ctx),
  };
}

module.exports = { connectionReferencePorts };
