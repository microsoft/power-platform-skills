'use strict';
// The Node ports of a dry run of the build (engine/contract/app-plan-ports.js PLAN_PORTS, all on `files`): what the `app.plan` operation
// and the command line's own plan (build-model-app.js runBuildCommand, engine/build/plan-run.js) read of this machine.
//
// planPortsOver(req, report, planHost?) loads every module through `req`, by the request string the BUILD ENTRY names it by
// (PLAN_REQUESTS): build-model-app.js passes a loader over its own literal requires, the dispatcher HOST_REQUIRE below, over this
// folder's. That keeps one module instance per process, and a test that runs the entry with a module replaced by its request string
// (tests/helpers/reach-cli.js) still replaces it for the plan. Node's built-ins are required here: no test replaces one for the plan. `report` is the entry's own stderr writer: a test's sandbox tells the
// entry's stderr from the process's by which `process` wrote it. `planHost`, when given, answers the plan host the caller has already
// chosen (runBuildCommand reads it once, engine/build/host-select.js buildHostOf), so it is not looked up a second time.
//
// Every module is loaded at the first call that needs it, never when the ports are made: a usage refusal or --describe loads none.
// The files port's appSourceFileErrors is not among them: an engine host has its own stock one (host/engine-node-core.js NODE_CAPABILITIES), and the
// command line's own plan hands the entry's.

// The modules the plan's ports load, by the request string the build entry names each by (from scripts/).
const PLAN_REQUESTS = Object.freeze([
  './host/build-plan-host.js', './host/node-transport.js', './host/node/engine-node-tokens.js', './lib/configuration-create-guard.js',
  './lib/content-hash.js', './lib/dataverse-auth.js', './lib/deployed-baseline.js', './lib/maker-sdk.js', './lib/publication-barrier.js',
  './lib/sdk-build.js', './lib/workspace-configuration-memory.js',
]);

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
  './host/build-plan-host.js': () => require('./build-plan-host.js'),
  './host/node-transport.js': () => require('./node-transport.js'),
  './host/node/engine-node-tokens.js': () => require('./node/engine-node-tokens.js'),
  './lib/configuration-create-guard.js': () => require('../lib/configuration-create-guard.js'),
  './lib/content-hash.js': () => require('../lib/content-hash.js'),
  './lib/dataverse-auth.js': () => require('../lib/dataverse-auth.js'),
  './lib/deployed-baseline.js': () => require('../lib/deployed-baseline.js'),
  './lib/maker-sdk.js': () => require('../lib/maker-sdk.js'),
  './lib/publication-barrier.js': () => require('../lib/publication-barrier.js'),
  './lib/sdk-build.js': () => require('../lib/sdk-build.js'),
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

/**
 * @param {(request: string) => object} req the build entry's module loader (planModuleLoader)
 * @param {(text: string) => void} report the entry's stderr writer
 * @param {() => { make: Function }} [planHost] the plan host already chosen (else host/build-plan-host.js planBuildHost)
 */
function planPortsOver(req, report, planHost = () => req('./host/build-plan-host.js').planBuildHost) {
  const guard = () => req('./lib/configuration-create-guard.js');
  return Object.freeze({
    report: (text) => { report(text); },
    acknowledgeQuarantines: (workspaceDir, raw) => guard().acknowledgeQuarantines(workspaceDir, raw),
    assertConfigurationCreatesClear: (workspaceDir, facts) => guard().assertConfigurationCreatesClear(workspaceDir, facts),
    assertLegacyConfigurationCopiesClean: legacyCopiesCheck(req),
    contentReaderFor: (appDir) => req('./lib/deployed-baseline.js').confinedReader(require('node:path').resolve(appDir || '.')),
    // The snapshot a prior apply left (deployed-baseline.js), read whole and parsed; undefined when there is none.
    readLastApplied: (workspaceDir) => {
      const fs = require('node:fs');
      const at = req('./lib/deployed-baseline.js').baselinePath(workspaceDir);
      return fs.existsSync(at) ? JSON.parse(fs.readFileSync(at, 'utf8')) : undefined;
    },
    annotateContentHashes: (spec, reader) => req('./lib/content-hash.js').annotateContentHashes(spec, reader),
    publicationBarrier: () => req('./lib/publication-barrier.js').createPublicationBarrier(),
    makePlanHost: async (request, options) => {
      const host = planHost();
      const { env } = request;
      // The engine entry pair of this invocation (engine/build/entry-pair.js): its sealer and runner go to the plan host, which hands the
      // runner back as its `runBuild`.
      const engineEntry = req('./lib/sdk-build.js').createEngineEntry();
      // The socket the page backend and the language read send on (host/node-transport.js), as an apply's.
      const transport = req('./host/node-transport.js').nodeTransport(env);
      const auth = req('./lib/dataverse-auth.js');
      const getToken = request.getToken || (options && options.tokens ? req('./host/node/engine-node-tokens.js').legacyTokenGetter(options.tokens) : undefined);
      const built = await host.make({
        route: 'plan', env, spec: request.spec, workspaceDir: request.workspaceDir, authoringLanguageCode: undefined, throttle: request.throttle,
        previewPush: request.previewPush, seal: engineEntry.seal, run: engineEntry.run, ...(getToken ? { getToken } : {}),
      });
      // The run id the build drew at its start, before it looked at --apply (build-model-app.js buildModelAppHeld): a plan never uses it,
      // but the ids the plan draws after it (a new chart's, a new form's) are the same ones a dry run has always drawn.
      require('node:crypto').randomUUID();
      const dataverseRead = (u, method, apiPath, body, opts) => auth.dataverseRequest(u, method, apiPath, body, { ...opts, ...transport });
      return { built, transport, provisionedLanguages: () => auth.readProvisionedLanguages(env, dataverseRead) };
    },
  });
}

module.exports = { planPortsOver, legacyCopiesCheck, planModuleLoader, HOST_REQUIRE };
