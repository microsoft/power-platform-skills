'use strict';
// The Node side of verify's command line (scripts/verify-model-app.js): the work the engine's verify run (engine/verify/verify-run.js)
// and its reader (engine/verify/verify-reader.js) hand to the host because it is Node's — a module loaded where it is first needed,
// the global timer. What the command takes from its modules as it loads (the HTTP client, the transport, the translation export, the
// lazy groups of the declared artifacts' readers) it takes itself, as it always did, and hands in here: `captured`.

/**
 * The reader's host (engine/verify/verify-reader.js `host`).
 * @param {{ readTranslationLabels: Function, readLiveForm: Function, readLiveDashboard: Function, readLiveRule: Function, readLiveBpf: Function }} captured
 */
function verifyReaderHost(captured) {
  return {
    ...captured,
    // The reader's `configuration` member over the reader's SDK: the configuration kinds (lib/configuration-artifacts.js verifyConfiguration), read
    // through that SDK — each declared item's definition, its binding when the build was given one (--deployment-settings), a required
    // variable's value, a Custom API's implementation, a rule's publication and the solution's version. Reads only. Under
    // `configurationIdentity: "stable-v1"` the workspace's binding store (`managedManifest`, readVerifyManifest) names the one row each item
    // is checked at (lib/configuration-protected.js protectedVerifyPort): never a name lookup, never a write. Both modules load at the first
    // check, the protected one only for that identity, so a verify of a spec without configuration loads neither — which is why the
    // identity test stays here with the loads. Named `configuration`, the member it is.
    configurationCheck: (sdk) => ({
      configuration: async (spec, bindings, managedManifest) => {
        const C = require('../lib/configuration-artifacts.js');
        const solutionUniqueName = spec && spec.solution && spec.solution.uniqueName;
        const creates = spec && spec.configurationIdentity === 'stable-v1'
          ? require('../lib/configuration-protected.js').protectedVerifyPort({ spec, manifest: managedManifest, dataverse: sdk.dataverse, solution: solutionUniqueName, bindings })
          : undefined;
        return C.verifyConfiguration(spec, C.configurationContext({ sdk, bindings, solutionUniqueName, creates }));
      },
    }).configuration,
    // Read at each command-state check, as the command read it: Node's URL parser, the parse the transport was written against.
    parseUrlFacts: () => require('../lib/contract-host.js').parseUrlFacts,
    ambientThemeRunFor: (sdk) => require('../lib/app-theme-reads.js').ambientThemeRunFor(sdk),
    // The global timer, looked up when the bound is set.
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer),
  };
}

module.exports = { verifyReaderHost };
