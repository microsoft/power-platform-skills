'use strict';
// The Node ports of a dry run of the build (engine/contract/app-plan-ports.js PLAN_PORTS, all on `files`): what the `app.plan` operation
// and the command line's own plan (build-model-app.js runBuildCommand, engine/build/plan-run.js) read of this machine.
//
// planPortsOver(capture, report, planHost?) calls each function through the BINDINGS `capture()` answers, called once, at the first
// method of the port that needs one. The bindings are the functions themselves, taken as the build entry took them before the dry run
// became the engine's: a module's function destructured when the module loads (the entry's import), or a lazy group of them
// (engine/support/lazy-functions.js) taken together at the first call of any. Each is called bare, as a destructured binding is, so
// a test that replaces a module's export after that moment does not reach the plan, and one that replaces it before does
// (scripts/tests/plan-node-captures.test.js pins both against a record of the earlier entry).
//   build-model-app.js hands its own top-level bindings (a test that runs the entry with a module replaced by its request string,
//   tests/helpers/reach-cli.js, replaces it for the plan too); the dispatcher's port (host/engine-node-host.js defaultFiles) hands
//   hostCaptures() below, taken once per process at its first plan, as the dispatcher once loaded the entry at its first plan.
// `report` is the entry's own stderr writer: a test's sandbox tells the entry's stderr from the process's by which `process` wrote it,
// and what it answers is answered back. `planHost`, when given, answers the plan host the caller has already chosen (runBuildCommand
// reads it once, engine/build/host-select.js buildHostOf), so it is not looked up a second time.
//
// The files port's appSourceFileErrors is not among the methods made here: an engine host has its own stock one
// (host/engine-node-core.js NODE_CAPABILITIES), which spec.lint shares, and the command line's own plan hands the entry's.

const fs = require('node:fs');
const path = require('node:path');
const { lazyFunctions } = require('../../engine/support/lazy-functions.js');

// The modules the legacy-copies check loads (legacyCopiesCheck), by the request string the build entry names each by (from scripts/).
const PLAN_REQUESTS = Object.freeze(['./lib/maker-sdk.js', './lib/workspace-configuration-memory.js']);

/**
 * A loader over a table of literal requires (request string → thunk), naming exactly PLAN_REQUESTS: checked when the loader is made,
 * so an entry's table that drifted from this list fails as its module loads, not in the middle of a plan.
 * @param {Record<string, () => object>} table
 */
function planModuleLoader(table) {
  const names = Object.keys(table).sort().join(',');
  if (names !== [...PLAN_REQUESTS].sort().join(',')) throw new Error(`build-plan-ports: the module table names ${names}, not ${PLAN_REQUESTS.join(',')}`);
  return (request) => {
    if (!Object.prototype.hasOwnProperty.call(table, request)) throw new Error(`build-plan-ports: no module for the request ${request}`);
    return table[request]();
  };
}

// The same modules from this folder, for a host that is not the entry (host/engine-node-host.js, the dispatcher's default files port).
const HOST_REQUIRE = planModuleLoader({
  './lib/maker-sdk.js': () => require('../lib/maker-sdk.js'),
  './lib/workspace-configuration-memory.js': () => require('../lib/workspace-configuration-memory.js'),
});

/**
 * #807: every environment-variable and connection-reference pair (copy + last-synced snapshot) an earlier plugin version left in
 * `workspaceDir`, orphans included, must be absent or proven clean (lib/workspace-configuration-memory.js checkLegacyConfigurationPair);
 * the first that is not is refused as the SDK refuses it (SdkError WORKSPACE_LEGACY_CONFIGURATION_COPY). Reads only: a folder that is
 * absent holds nothing, one that cannot be listed throws.
 * @param {(request: string) => object} req the build entry's module loader
 */
function legacyCopiesCheck(req) {
  return async function assertLegacyConfigurationCopiesClean(workspaceDir) {
    const { legacyConfigurationArtifacts, checkLegacyConfigurationPair } = req('./lib/workspace-configuration-memory.js');
    const { createNodeWorkspaceStorage, SdkError } = req('./lib/maker-sdk.js');
    const storage = createNodeWorkspaceStorage(workspaceDir);
    const refuse = (code, message) => new SdkError(code, message);
    for (const { folder, id } of legacyConfigurationArtifacts(storage)) await checkLegacyConfigurationPair(storage, folder, id, { refuse });
  };
}

// The dispatcher's bindings, taken as build-model-app.js takes its own when it loads: the eager ones destructured now, the rest in
// the same lazy groups. Taken once per process, at the first plan (the dispatcher loaded the entry there), and kept.
let hostBindings = null;
function hostCaptures() {
  if (hostBindings) return hostBindings;
  const { randomUUID } = require('node:crypto');
  const { nodeTransport } = require('./node-transport.js');
  const { dataverseRequest, readProvisionedLanguages } = require('../lib/dataverse-auth.js');
  const { assertConfigurationCreatesClear, acknowledgeQuarantines } = require('../lib/configuration-create-guard.js');
  const { createPassthroughCreates } = require('../lib/creates-passthrough.js');
  const { createEngineEntry } = lazyFunctions(() => require('../lib/sdk-build.js'));
  const { createPublicationBarrier } = lazyFunctions(() => require('../lib/publication-barrier.js'));
  const { annotateContentHashes } = lazyFunctions(() => require('../lib/content-hash.js'));
  const { baselinePath, confinedReader } = lazyFunctions(() => require('../lib/deployed-baseline.js'));
  const { readConnections } = lazyFunctions(() => require('../list-connections.js'));
  hostBindings = Object.freeze({
    randomUUID, nodeTransport, dataverseRequest, readProvisionedLanguages, assertConfigurationCreatesClear, acknowledgeQuarantines,
    createPassthroughCreates, createEngineEntry, createPublicationBarrier, annotateContentHashes, baselinePath, confinedReader, readConnections,
    assertLegacyConfigurationCopiesClean: legacyCopiesCheck(HOST_REQUIRE),
  });
  return hostBindings;
}

/**
 * @param {() => object} capture answers the bindings (see the head of this file); called once, at the first method that needs one
 * @param {(text: string) => unknown} report the entry's stderr writer
 * @param {() => { make: Function }} [planHost] the plan host already chosen (else host/build-plan-host.js planBuildHost)
 */
function planPortsOver(capture, report, planHost = () => require('./build-plan-host.js').planBuildHost) {
  let bound = null;
  const take = () => bound || (bound = capture());
  return Object.freeze({
    report: (text) => report(text),
    acknowledgeQuarantines: (workspaceDir, raw) => { const { acknowledgeQuarantines } = take(); return acknowledgeQuarantines(workspaceDir, raw); },
    assertConfigurationCreatesClear: (workspaceDir, facts) => { const { assertConfigurationCreatesClear } = take(); return assertConfigurationCreatesClear(workspaceDir, facts); },
    assertLegacyConfigurationCopiesClean: (workspaceDir) => { const { assertLegacyConfigurationCopiesClean } = take(); return assertLegacyConfigurationCopiesClean(workspaceDir); },
    // The snapshot a prior apply left (deployed-baseline.js): its path resolved now, outside the diff's advisory catch; read and
    // parsed when the answer is called, undefined when there is none.
    lastApplied: (workspaceDir) => {
      const { baselinePath } = take();
      const at = baselinePath(workspaceDir);
      return () => (fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : undefined);
    },
    contentReaderFor: (appDir) => { const { confinedReader } = take(); return confinedReader(path.resolve(appDir || '.')); },
    annotateContentHashes: (spec, reader) => { const { annotateContentHashes } = take(); return annotateContentHashes(spec, reader); },
    runId: () => { const { randomUUID } = take(); return randomUUID(); },
    creates: () => { const { createPassthroughCreates } = take(); return createPassthroughCreates(); },
    connections: (env) => { const { readConnections } = take(); return async () => (await readConnections(env)).value; },
    publicationBarrier: () => { const { createPublicationBarrier } = take(); return createPublicationBarrier(); },
    openPlanHost: (env, options) => {
      // The plan host first, then the engine entry pair of this invocation (engine/build/entry-pair.js: its sealer and runner go to
      // the plan host, which hands the runner back as its `runBuild`) and the socket the page backend and the language read send on
      // (host/node-transport.js): all three before the configuration receipt is read, as the command line made them.
      const host = planHost();
      const { createEngineEntry, nodeTransport, dataverseRequest, readProvisionedLanguages } = take();
      const engineEntry = createEngineEntry();
      const transport = nodeTransport(env);
      const runTokens = options && options.tokens ? require('./node/engine-node-tokens.js').legacyTokenGetter(options.tokens) : undefined;
      const dataverseRead = (u, method, apiPath, body, opts) => dataverseRequest(u, method, apiPath, body, { ...opts, ...transport });
      return Object.freeze({
        make: async ({ spec, workspaceDir, throttle, previewPush, getToken }) => {
          const tokenOf = runTokens || getToken;
          const built = await host.make({
            route: 'plan', env, spec, workspaceDir, authoringLanguageCode: undefined, throttle, previewPush,
            seal: engineEntry.seal, run: engineEntry.run, ...(tokenOf ? { getToken: tokenOf } : {}),
          });
          return { built, transport, provisionedLanguages: () => readProvisionedLanguages(env, dataverseRead) };
        },
      });
    },
  });
}

module.exports = { planPortsOver, hostCaptures, legacyCopiesCheck, planModuleLoader, HOST_REQUIRE };
