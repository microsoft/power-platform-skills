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
const PLAN_REQUESTS = Object.freeze(['./host/maker-sdk.js', './host/workspace-configuration-memory.js']);

/**
 * A loader over a table of literal requires (request string -> thunk), naming exactly PLAN_REQUESTS: checked when the loader is made,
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
  './host/maker-sdk.js': () => require('./maker-sdk.js'),
  './host/workspace-configuration-memory.js': () => require('./workspace-configuration-memory.js'),
});

/**
 * #807: every environment-variable and connection-reference pair (copy + last-synced snapshot) an earlier plugin version left in
 * `workspaceDir`, orphans included, must be absent or proven clean (host/workspace-configuration-memory.js checkLegacyConfigurationPair);
 * the first that is not is refused as the SDK refuses it (SdkError WORKSPACE_LEGACY_CONFIGURATION_COPY). Reads only: a folder that is
 * absent holds nothing, one that cannot be listed throws.
 * @param {(request: string) => object} req the build entry's module loader
 */
function legacyCopiesCheck(req) {
  return async function assertLegacyConfigurationCopiesClean(workspaceDir) {
    const { legacyConfigurationArtifacts, checkLegacyConfigurationPair } = req('./host/workspace-configuration-memory.js');
    const { createNodeWorkspaceStorage, SdkError } = req('./host/maker-sdk.js');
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
  const { dataverseRequest, readProvisionedLanguages } = require('./dataverse-auth.js');
  const { assertConfigurationCreatesClear, acknowledgeQuarantines } = require('./configuration-create-guard.js');
  const { createPassthroughCreates } = require('./creates-passthrough.js');
  const { createEngineEntry } = lazyFunctions(() => require('./sdk-build.js'));
  const { createPublicationBarrier } = lazyFunctions(() => require('./publication-barrier.js'));
  const { annotateContentHashes } = lazyFunctions(() => require('./content-hash.js'));
  const { baselinePath, confinedReader } = lazyFunctions(() => require('./deployed-baseline.js'));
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

// ---- The command line's ordinary offline plan ------------------------------------------------------------------------------------
//
// `build-model-app.js --env V --spec V --no-live-plan` reads a spec and prints what a build would do. It sends no request and starts no
// build, yet over the command's whole composition it loaded every part of one. offlinePlan() is the composition that plan runs over: the
// command line's own rules and the build's own planning code, each the definition every other plan runs (nothing here decides anything),
// made over the modules that define them rather than over the ones an apply or a live plan needs beside them.
//
//   It cannot build. Its body refuses an apply before anything of the build is reached, and again where the attempt starts; the makers
//   only an apply calls (the page backend, the theme, each settlement, the solution's provisioning) are left out, so the writer refuses
//   one by name; the socket's send policy refuses anything but a read, as every plan's does, and its create port refuses a create.
//   A member it holds but does not expect to call (a store, a live read) is the real one, loaded where it is first called.
//
// Its functions load what they need, so requiring this file loads none of it: every other route requires this file too.
// scripts/tests/offline-plan-composition.test.js holds what it loads, and that it prints what the whole composition prints.

const APPLY_REFUSED = 'the offline plan cannot run a build; nothing was read, sent or written';
const refuseApply = (opts) => { if (opts && opts.apply) throw new Error(APPLY_REFUSED); };
const once = (make) => { let made = null; return () => made || (made = make()); };
// A port whose members are looked up on `load()`'s module at each call: naming one loads nothing.
const forwarded = (names, load) => Object.freeze(Object.fromEntries(names.map((name) => [name, (...args) => load()[name](...args)])));

// The writer's ports (engine/ports/writer.js) as host/sdk-build.js nodeWriterPorts makes them, over the same Node ports, lease functions
// and records; the records are loaded only if one is asked for.
function offlineWriterPorts() {
  const { WRITER_PORTS } = require('../../engine/ports/writer.js');
  const node = require('./node/ports.js').nodePorts();
  const { applyWorkspaceOf, withAppBuildLease, acquireAppPagesLease, isBuildLeaseActive } = require('./app-operation-lease.js');
  const { join, resolve, readBytes, appSource, readText } = node.files;
  const store = (name, load) => forwarded(WRITER_PORTS[`stores.${name}`], load);
  return Object.freeze({
    clock: node.clock, entropy: node.entropy, url: node.url, hash: node.hash, utf8: node.utf8,
    files: Object.freeze({ join, resolve, readBytes, appSource, readText }),
    diagnostics: Object.freeze({ line: require('./keep-primary.js').reportToStderr }),
    lag: Object.freeze({ now: () => Date.now(), sleep: (ms) => new Promise((done) => setTimeout(done, ms)), random: () => Math.random() }),
    leases: Object.freeze({ workspaceOf: applyWorkspaceOf, withBuild: withAppBuildLease, acquirePages: acquireAppPagesLease, isBuildActive: isBuildLeaseActive }),
    pageViews: Object.freeze({ ...forwarded(WRITER_PORTS.pageViews, () => require('./typescript-views.js')), parser: true }),
    makerSdk: Object.freeze({ load: () => require('./maker-sdk.js') }),
    scratch: forwarded(WRITER_PORTS.scratch, () => require('./node/ports/scratch.js').scratchPort()),
    stores: Object.freeze({
      pageOwnership: store('pageOwnership', () => require('./page-ownership-records.js')),
      pagePublish: store('pagePublish', () => require('./page-publish-records.js')),
      webResources: store('webResources', () => require('./web-resource-records.js')),
      dashboardCreations: store('dashboardCreations', () => require('./dashboard-creation-records.js')),
      defaultViewHolds: store('defaultViewHolds', () => require('./default-view-holds.js')),
      viewContinuations: store('viewContinuations', () => require('./ordinary-view-continuation.js')),
      managedBindings: store('managedBindings', once(() => require('./node/ports/managedBindings.js').managedBindingsPort())),
      refusedViewCreates: store('refusedViewCreates', () => require('./stable-view-refusal.js')),
    }),
  });
}

// The build's one body (engine/build/writer/call-inputs.js) behind the real engine entry pair (engine/build/entry-pair.js), as far as a
// plan runs it. What a live plan alone calls is the writer's own, loaded if it is called.
function offlineEntries() {
  const spec = require('../../engine/contract/app-spec.js');
  const forms = require('../../engine/contract/form-order.js');
  const { entityByLogical, keyWaitsForLookup, relationshipRules } = require('../../engine/contract/_graph.js');
  // Loaded here, not where a form is compiled: planFor's catch is for a form the compiler rejects, and must not hide one that failed to load.
  const { compileFormIntent } = require('../../engine/contract/artifact-intent.js');
  const { pagesPhaseMissingForEmbeds, hasFormPageEmbeds } = require('../../engine/contract/form-page-embeds.js');
  const { navigationHolds, navigationVerdict } = require('../../engine/contract/app-navigation.js');
  const { selectSummaryTables } = require('../../engine/contract/ai-candidates.js');
  const { specOptsIntoAi } = require('../../engine/contract/ai-app-settings.js');
  const { declaredTableFlags } = require('../../engine/contract/schema-feature-contract.js');
  const { configurationPlanItems } = require('../../engine/contract/configuration-artifacts.js');
  const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
  const { commandStateRulesOver } = require('../../engine/contract/command-state-contract.js');
  const { commandsByEntity } = require('../../engine/features/commands/commands-by-entity.js');
  const { enrichesDefaultViews } = require('../../engine/features/views/default-view-enrichment.js');
  const { PHASES, STAGES, grantsInBuild } = require('../../engine/support/stages.js');
  const { takePorts } = require('../../engine/support/required-ports.js');
  const { requestClientOf } = require('../../engine/transport/dataverse-requests.js');
  const { BuildHalt } = require('../../engine/transport/halt.js');
  const { RETRY } = require('../../engine/transport/retry-policy.js');
  const { takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults } = require('../../engine/ports/writer.js');
  const { takeStoreMembers, storeAsksNothing } = require('../../engine/ports/managed-bindings-store.js');
  const { entriesOver, BUILD_ENTRY_CODES } = require('../../engine/build/entry-pair.js');
  const { settleHaltDebts } = require('../../engine/build/writer/halt-debts.js');
  const { navigationRulesOver, planForOver, seededTablesOver } = require('../../engine/build/writer/common.js');
  const { createCallInputs, commandStatesOver, attemptOver, buildEntryOver } = require('../../engine/build/writer/call-inputs.js');
  const commandStateRun = () => require('../../engine/features/commands/command-state-run.js');

  const { commandStateMode, commandStateSpecHalt } = commandStateRulesOver({ PHASES, STAGES, halts: () => ({ BuildHalt, RETRY }) });
  const { commandStateModeOf, planCommandStatesForDryRun } = commandStatesOver({
    PHASES, commandStateMode, takePorts, requestClientOf,
    createCommandStateRun: (...args) => commandStateRun().createCommandStateRun(...args),
    createCommandStateTransport: (...args) => require('../../engine/features/commands/command-state-transport.js').createCommandStateTransport(...args),
  });
  const { appHasCrossPageNav, checkNavigationInPlan, checkEmbedsPhaseInPlan } = navigationRulesOver({
    normalizePageSource: spec.normalizePageSource, navigationHolds, navigationVerdict, pagesPhaseMissingForEmbeds,
  });
  const planFor = planForOver({
    ...spec, ...forms, ...relationshipRules(spec), entityByLogical, keyWaitsForLookup, compileFormIntent, hasFormPageEmbeds, selectSummaryTables, specOptsIntoAi, declaredTableFlags,
    configurationPlanItems, commandsByEntity, enrichesDefaultViews, appUniqueName, seededSecuredTables: seededTablesOver(spec.sampleRecordsFor), appHasCrossPageNav,
  });
  const { startAttempt, dryRun } = attemptOver({
    createCallInputs, planFor, grantsInBuild, appUniqueName, checkNavigationInPlan, checkEmbedsPhaseInPlan, planCommandStatesForDryRun,
    exactMainFormsRemovals: forms.exactMainFormsRemovals,
    grantPlanLines: (s) => require('../../engine/features/security/grant-approval.js').grantPlanLines(s),
    checkPageBindingsInPlan: (...args) => require('../../engine/build/writer/page-checks.js').checkPageBindingsInPlan(...args),
    annotateLivePlan: (...args) => require('../../engine/build/writer/plan.js').annotateLivePlan(...args),
    previewItemsForPlan: (...args) => require('../../engine/build/writer/plan.js').previewItemsForPlan(...args),
    previewCore: () => require('../../engine/build/push-preview.js'),
    previewFinding: () => require('../../engine/support/readonly-operations.js').findingOf,
  });
  const entry = buildEntryOver({
    takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults, takeStoreMembers, storeAsksNothing, PHASES, commandStateSpecHalt, appUniqueName,
    commandStateModeOf, settleHaltDebts, requestClientOf, requireAdmission: (s, opts) => refuseApply(opts),
    runSdkBuildPhases: async (s, opts, ...rest) => {
      refuseApply(opts);
      return dryRun(s, opts, startAttempt(s, opts, ...rest));
    },
    ...forwarded(['managesTables', 'reachesViews', 'callsConfigurationRuntime', 'callsProtectedHookup'], () => require('../../engine/build/writer/when-used.js')),
    refusedCode: () => BUILD_ENTRY_CODES.REFUSED,
    refuseParserlessBuild: (...args) => require('../../engine/build/writer/pages-create.js').refuseParserlessBuild(...args),
    opensStore: (ports, declared, opts) => require('../../engine/build/writer/binding-groups.js').createBindingGroupOpeners(ports).opensStore(declared, opts),
    isDeclaredFormOn: () => forms.isDeclaredFormOn,
  });
  return entriesOver(async (s, opts = {}, ...rest) => {
    refuseApply(opts);
    return entry.body(s, opts, ...rest);
  }, {
    portsOf: offlineWriterPorts, check: entry.check,
    defaults: Object.freeze({
      publicationBarrier: (...args) => require('./publication-barrier.js').createPublicationBarrier(...args),
      commandStateObserver: (...args) => commandStateRun().createCommandStatePublicationObserver(...args),
    }),
  });
}

// The plan host (host/build-plan-host.js says what one is): its body and its SDK workspaces' are the same two (node-transport.js
// planBuildOver, workspace-binding.js buildBasesOver).
function offlinePlanHost() {
  const auth = require('./dataverse-auth.js');
  const { planBuildOver, socketReadingOver, processSocket, evidencedEngineHttp, LOCAL_MAX_BYTES } = require('./node-transport.js');
  const { buildBasesOver, workspaceBindingError, probeWorkspaceBindingNote } = require('./workspace-binding.js');
  const { userAnswer, makeTempWorkspace, sdkWorkspace } = require('./temp-workspace.js');
  const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => require('./maker-sdk.js'));
  const rules = require('../../engine/build/plan-host-rules.js');
  const makeBuildBases = buildBasesOver({
    fs, path, makerPorts, userAnswer, makeTempWorkspace, sdkWorkspace, workspaceBindingError,
    usesConfiguration: require('./configuration-artifacts.js').usesConfiguration,
    callEntryOf: require('../../engine/context/scope-lineage.js').callEntryOf,
    assertWorkspaceDir: require('./safe-fs.js').assertWorkspaceDir,
    workspaceUpgrade: {
      workspaceUpgradeError: require('../../engine/state/workspace-binding.js').workspaceUpgradeError,
      announcingStorage: (...args) => require('./node/workspace-upgrade.js').announcingStorage(...args), // the app folder's own store, which only an apply opens
    },
  });
  const make = planBuildOver({
    auth, makerPorts, makeBuildBases, probeWorkspaceBindingNote, rules, processSocket, evidencedEngineHttp, LOCAL_MAX_BYTES,
    SOCKET_READING: socketReadingOver(require('./node/engine-node-tokens.js').tokenFailureText),
    takeSocket: require('./injected-socket.js').takeSocket,
    createNodeClock: require('./node/clock.js').createNodeClock,
    createNodeEntropy: require('./node/entropy.js').createNodeEntropy,
    createNodeUrl: require('./node/url.js').createNodeUrl,
    createNodeCancel: require('./node/cancel.js').createNodeCancel,
    UNREACHABLE_DEADLINE_MS: require('./node/http.js').UNREACHABLE_DEADLINE_MS,
    createRunTransport: require('../../engine/transport/run-transport.js').createRunTransport,
    readOnlyHttpClient: require('../../engine/support/readonly-operations.js').readOnlyHttpClient,
    usesCommandStates: require('../../engine/contract/command-state-contract.js').usesCommandStates,
    withoutRootOwned: require('../../engine/build/entry-pair.js').withoutRootOwned,
    report: (e) => process.stderr.write(rules.stepFailed(e)),
  });
  return Object.freeze({ make });
}

// The guard of the configuration create receipt, over what host/configuration-create-guard.js makes it over but for the halt type, taken
// from the module that defines it: that file takes it from the table provisioning, which it loads for an apply.
function offlineCreateGuard() {
  const { createConfigurationCreateGuard } = require('../../engine/features/configuration/configuration-create-guard.js');
  return createConfigurationCreateGuard({
    BuildHalt: require('../../engine/transport/halt.js').BuildHalt,
    RETRY: require('./retry-policy.js').RETRY,
    files: require('./node/ports/files.js').filesPort(),
    parseUrl: (produce) => new URL(produce()),
    createRecovery: () => require('./configuration-create-recovery.js'),
    createState: () => require('./configuration-create-state.js'),
    createPlan: () => require('./configuration-create-plan.js'),
    configurationArtifacts: () => require('./configuration-artifacts.js'),
    pageBindingTargets: () => require('../../engine/features/pages/page-binding-targets.js'),
    pageBindings: () => ({ PAGE_BINDINGS: require('./page-bindings.js').PAGE_BINDINGS }),
  });
}

/**
 * The offline plan's composition, for build-model-app.js as it loads. Each member stands in for the one of the same name the entry takes
 * from another module; `planBuildHost` and `createEngineEntry`'s pair are made at their first use.
 */
function offlinePlan() {
  const { portsOnUse } = require('../../engine/support/required-ports.js');
  const { languageReaderOver, OFFLINE_PLAN_FLAGS } = require('../../engine/support/stages.js');
  const { authorizationKeysOver, outcomeWords } = require('../../engine/contract/reconcile-common.js');
  const { isDeclaredView, compileViewIntent } = require('../../engine/contract/view-reconcile.js');
  const { isDeclaredChart, compileChartIntent } = require('../../engine/contract/chart-reconcile.js');
  const { declaredFeatureOn } = require('../../engine/contract/declared-features.js');
  const { isDeclaredForm, formLayoutKey } = require('../../engine/contract/form-layout-reconcile.js');
  const { isDeclaredDashboard, dashboardKey, dashboardDecisionOf } = require('../../engine/contract/dashboard-reconcile.js');
  const { commandStateAuthorizationKeys } = require('../../engine/contract/command-state-approvals.js');
  const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
  const { envTruthy } = require('../../engine/contract/interaction-mode.js');
  const passthrough = require('../../engine/managed/creates-passthrough.js');
  const { entropy } = require('./node/ports.js').nodePorts();
  const { assertConfigurationCreatesClear, acknowledgeQuarantines } = offlineCreateGuard();
  const keysOver = authorizationKeysOver({
    portsOnUse, isDeclaredView, compileViewIntent, isDeclaredChart, compileChartIntent, declaredFeatureOn,
    checkGrantTokens: (spec, tokens) => require('../../engine/features/security/grant-approval.js').checkGrantTokens(spec, tokens),
  });
  const entries = once(offlineEntries);
  const host = once(offlinePlanHost);
  return Object.freeze({
    envTruthy, appUniqueName, assertConfigurationCreatesClear, acknowledgeQuarantines,
    createPassthroughCreates: () => passthrough.createPassthroughCreates({ newId: entropy.uuid }),
    outcomeRules: outcomeWords,
    createApplyRules: (rulesHost) => ({ parseLanguageCode: languageReaderOver(portsOnUse('createApplyRules', rulesHost, { normalizeLanguageCode: null })) }),
    // The --authorize grammar compiles the spec's declared artifacts whether or not a key was given, so it runs for this plan too.
    createAuthorizationKeys: (keysHost) => keysOver({
      ...keysHost, commandStateAuthorizationKeys, isDeclaredForm, formLayoutKey, isDeclaredDashboard, dashboardKey,
      isDeclaredWebResource: (resource) => require('../../engine/features/web-resources/web-resource-reconcile.js').isDeclaredWebResource(resource),
    }),
    // This plan's command line takes no --authorize, so it names no dashboard key; one found all the same goes to the command that owns it.
    recordDashboardDecision: async (argv, facts) => (dashboardDecisionOf(argv) ? require('./dashboard-decision-command.js').recordDashboardDecision(argv, facts) : null),
    // The command line was chosen by its tokens before the parser read it; the parser's answer must be the same plan.
    assertPlanFlags: (flags, positional) => {
      if (positional.length === 0 && flags['no-live-plan'] === true && Object.keys(flags).every((name) => Object.hasOwn(OFFLINE_PLAN_FLAGS, name))) return;
      throw new Error(`the command line was read as an offline plan and as something else (${Object.keys(flags).join(', ')}): ${APPLY_REFUSED}`);
    },
    createEngineEntry: () => entries().createEngineEntry(),
    get planBuildHost() { return host(); },
  });
}

module.exports = { planPortsOver, hostCaptures, legacyCopiesCheck, planModuleLoader, offlinePlan };
