'use strict';
// SDK build engine: turn a validated App Spec into ordered @maker-studio/cds-maker-sdk
// calls, emitting granular progress events the orchestrator narrates. Deterministic and
// IDEMPOTENT - every table/column/relationship/solution is checked-then-created, so new,
// existing, and mixed environments all work (create-table is automatically optional).
// All Dataverse access goes through the SDK (findTables/findColumns/fetchEntityMetadata for
// discovery, create* for writes), so the workspace ends up holding the metadata for reuse.
//
// Phases (ordered): solution - data-model - sample-data - views - charts - forms - app-shell
//   - publish.  Select a subset with opts.phases (see resolvePhases).
// emit(event): { phase, status:'start'|'ok'|'skip'|'error', label, n, total, detail? }
// On an SDK error, throws a BuildHalt the orchestrator can gate on (AskUserQuestion).

// The pages lock: two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot
// lease's exclusive create-and-reclaim and reclaimed only from a build that is provably gone; and the build lease an apply holds outside it
// (host/app-operation-lease.js).
const { acquireAppPagesLease } = require('./app-operation-lease.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { FORM_TYPE_CODE } = require('../../engine/contract/app-spec.js');
const { PHASES, resolvePhases } = require('../../engine/support/stages.js');
const { createAttemptState } = require('../../engine/state/attempt-state.js');
const { settleOwedLengths } = require('./entity-provision.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { compileFormIntent, formFieldLogicals } = require('../../engine/features/forms/artifact-intent.js');
const { dashboardsInSolution, findDashboardsByName, findPinnedDashboard } = require('../../engine/features/dashboards/dashboard-lookup.js');
const { commandsByEntity } = require('../../engine/features/commands/commands-by-entity.js');
const { webResourceOpts, webResourceContentState } = require('./web-resource-content.js');
const { viewDef } = require('../../engine/features/views/view-def.js');
const { defaultViewColumns, enrichesDefaultViews, partialEnrichment } = require('../../engine/features/views/default-view-enrichment.js');
const { resolveExistingFormId, normalizeFormId } = require('../../engine/features/forms/form-lookup.js');
const { businessRuleFilter } = require('../../engine/features/process-flows/business-rule-filter.js');
const { bpfDef, bpfFilter } = require('../../engine/features/process-flows/bpf-def.js');
const { personaRoleSpecFor } = require('../../engine/features/app/persona-role-spec.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../../engine/features/security/role-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { BuildHalt, FORM_EVENTS, SDK_COLUMN_TYPE, WEB_RESOURCE_KINDS } = require('../../engine/build/writer/common.js');
const { artifactIdentityQuery, chartDef, subgridLabel } = require('../../engine/build/writer/view-defs.js');
const { existingAppSitemapIsWritten, pagesFirstRule } = require('../../engine/build/writer/page-checks.js');
const { appDef, applyAppAiDescription, applyAppHeader, applyAppHeaderText, haltOnUnpublishedAppHeader, pushAppHeader, refuseUnpushedAppCopy, warnAppIconNotApplied } = require('../../engine/build/writer/app-header.js');
const { assertAuthorizedSitemapRewrite } = require('../../engine/build/writer/sitemap-fence.js');
const { collectOwedPublishes, createTablePublication, publishTargets, reconciledPublishHalt, settleOwedPublishes } = require('../../engine/build/writer/publication.js');
const { openBuildBindingGroups, protectedConfigurationInPlay } = require('./build-writer/binding-groups.js');
const { resolveRoleGrantTarget, roleGrantLabel } = require('../../engine/build/writer/security.js');
const { annotateLivePlan, planFor, previewItemsForPlan, previewTargetOf } = require('../../engine/build/writer/plan.js');
const { businessRuleDef } = require('../../engine/build/writer/business-rules.js');
// The library bindings of the managed settlements a feature part required at its top while it was a library module, each loaded just
// after the part that loaded it first (the forms part's in engine/build/writer/steps.js). A binding makes its settlement over the process's
// one managed feature contract when it loads, so the command still makes each here, as the writer loads, before any request. The parts
// took these functions when they loaded, so they are taken here, as the writer loads: a library export replaced after that does not
// reach a build, as it did not before (nodeWriterDefaults below hands them to the parts).
const { withDashboardWorkspaceScope, boundCoordinator } = require('./dashboard-recovery-workspace.js');
const { applyBpfStages, inspectBpfStages } = require('../../engine/build/writer/business-process-flows.js');
const { COMMAND_DEFAULT_PARAMETERS, commandDef } = require('../../engine/build/writer/commands.js');
// The dashboards part's two are loaded just BEFORE it, so every module they load (the contract and its engine modules among them)
// keeps its place; the part itself, which loaded them first, now comes just after them.
const { openPlainDashboardPublication } = require('./dashboard-plain-publication.js');
const { settleDeclaredDashboard, publishDeclaredDashboard } = require('./dashboard-reconcile.js');
const { dashboardComponent, dashboardTileOpts } = require('../../engine/build/writer/dashboards.js');
const { BUILD_STEPS, driveBuildSteps } = require('../../engine/build/writer/steps.js');
const { createCallInputs } = require('../../engine/build/writer/call-inputs.js');
// The library modules the writer's steps, entry and run loaded while they were library modules, each loaded here, just after the steps,
// for its place in the load order (sdk-build-entry.test.js): the declared form's reconcile (the forms part took the function then), the
// page backend's module (whose makeGenpageSdk is the genpageSdk maker below), the configuration receipt guard, the publication barrier
// (always loaded before the command states), the command states' library binding, the app settings' and the configuration runtime's.
// The entry and its run took the receipt guard (the entry) and the runtime and its sweep (the run) when they loaded, so these are taken
// here, as the writer loads, for the same reason (nodeWriterDefaults configuration).
const { reconcileDeclaredForm } = require('./form-layout-reconcile.js');
require('./genpage-sdk.js');
// Taken where the writer's retained paths take them too (build-writer/taken-at-load.js): the first to load decides for the process.
const { takeAtLoad } = require('./build-writer/taken-at-load.js');
const assertConfigurationCreatesClear = takeAtLoad('assertConfigurationCreatesClear', require('./configuration-create-guard.js').assertConfigurationCreatesClear);
require('./publication-barrier.js');
require('./command-state-run.js');
require('./ai-app-settings.js');
// Its members by name (protected-operation-seam.test.js: a requirer that keeps the whole module could reach its entry unnamed).
const { createConfigurationRuntime: runtimeAtLoad, sweepPendingConfiguration: sweepAtLoad } = require('./configuration-build.js');
const createConfigurationRuntime = takeAtLoad('createConfigurationRuntime', runtimeAtLoad);
const sweepPendingConfiguration = takeAtLoad('sweepPendingConfiguration', sweepAtLoad);
const { runSdkBuild, checkSdkBuild } = require('../../engine/build/writer/entry.js');
// Loaded with the facade already (above); the solution step took it when the writer loaded, so it is taken here (nodeWriterDefaults
// provisioning): a library export replaced before the writer loads is the one a build calls, as before (build-phase-table.test.js).
const provisionSolution = takeAtLoad('provisionSolution', require('./entity-provision.js').provisionSolution);
// Loaded by the entry already (its run loads the part).
const { loadFailure } = require('../../engine/build/writer/run-form-retirement.js');
const { nodePorts } = require('./node/ports.js');
const { reportToStderr } = require('./keep-primary.js');
const appOperationLease = require('./app-operation-lease.js');
// Loaded with the facade, as the parts that read them used to load them: a plan makes the writer ports, and a store first loaded there would be
// one more module the operation runs (op-closure.test.js).
const pageOwnershipRecords = require('./page-ownership-records.js');
const pagePublishRecords = require('./page-publish-records.js');
const webResourceRecords = require('./web-resource-records.js');
const dashboardCreationRecords = require('./dashboard-creation-records.js');
// Loaded with the facade already (the pages part and the binding-group openers load them), so handed by identity: what the page readers
// guess, and the binding store of record's file store (scripts/host/node/ports/managedBindings.js), with the old path of its rules
// (host/managed-bindings.js) loaded where it always was.
const typescriptViews = require('./typescript-views.js');
require('./managed-bindings.js');
const { managedBindingsPort } = require('./node/ports/managedBindings.js');
const managedBindingsStore = managedBindingsPort();
// The makers of an attempt's publication barrier and command states' observer when its options hand none (engine/ports/writer.js
// WRITER_DEFAULTS), handed to the body by both entries (engine/build/entry-pair.js entriesOver), which calls one where it made its own before.
// Both modules are loaded already (above), in the order the build always loaded them. The genpage SDK maker and the
// ambient theme run look host/genpage-sdk.js makeGenpageSdk and host/app-theme-reads.js ambientThemeRunFor up when they are called (each
// module loaded then, as the pages and theme parts loaded them before), so a test that stubs one reaches it.
const { createPublicationBarrier } = require('./publication-barrier.js');
const { createCommandStatePublicationObserver } = require('./command-state-run.js');
// The managed settlements (WRITER_DEFAULTS managedContract ... stableCreates) are the library bindings' own, each made once per process
// over the one managed feature contract (host/managed-feature-contract.js) and the one workflow effect context. Each is taken when the
// old part took it. One the part required where it used it is a forwarder that looks its module's export up when it is called, so naming
// one loads nothing (a build that settles no declared rule loads no rule settlement, creates-port.test.js), the module is loaded where
// the part loaded it before, and a library export replaced before the call is reached. One the part took at its top (the declared form's
// reconcile, the five dashboard settlements) is the export as it stood when the writer loaded (above), called bare as the part called it.
// The ports helper calls a group's method with its group as `this` (engine/support/required-ports.js); the parts destructured these and
// called them with `this` undefined, so each is handed bound to `undefined`: a bound function calls its target with the bound `this`
// whatever it is called on, hands on every argument, and adds no frame of its own (a wrapper function would add one to the call stacks
// the route recordings witness for a declared dashboard's settle and publish, named by V8 after the group's property that holds it).
const bare = (fn) => fn.bind(undefined);
const nodeWriterDefaults = Object.freeze({
  publicationBarrier: createPublicationBarrier,
  commandStateObserver: createCommandStatePublicationObserver,
  genpageSdk: (...args) => require('./genpage-sdk.js').makeGenpageSdk(...args),
  themeRun: (...args) => require('./app-theme-reads.js').ambientThemeRunFor(...args),
  // Every forwarder hands on every argument it is given, as many as it was given, and calls the export as the part's own call of it
  // did: a bare function (`this` undefined) where the part destructured it, a method of its module where the part called it there.
  managedContract: Object.freeze({
    confirmUncertainPublication: (...args) => { const confirmUncertainPublication = require('./managed-feature-contract.js').confirmUncertainPublication; return confirmUncertainPublication(...args); },
    createManagedTablePublisher: (...args) => require('./managed-scope-publisher.js').createManagedTablePublisher(...args),
  }),
  formSettlement: Object.freeze({ reconcileDeclaredForm: bare(reconcileDeclaredForm) }),
  workflowSettlement: Object.freeze({
    settleDeclaredRule: (...args) => { const settleDeclaredRule = require('./rule-settlement.js').settleDeclaredRule; return settleDeclaredRule(...args); },
    settleDeclaredBpf: (...args) => { const settleDeclaredBpf = require('./bpf-settlement.js').settleDeclaredBpf; return settleDeclaredBpf(...args); },
  }),
  dashboardSettlement: Object.freeze({
    openPlainDashboardPublication: bare(openPlainDashboardPublication),
    withDashboardWorkspaceScope: bare(withDashboardWorkspaceScope),
    boundCoordinator: bare(boundCoordinator),
    settleDeclaredDashboard: bare(settleDeclaredDashboard),
    publishDeclaredDashboard: bare(publishDeclaredDashboard),
  }),
  // The part required the module inside its branch, outside the `try` that classifies the call: a failure to load it is carried so the part
  // passes it on as it is (engine/build/writer/run-form-retirement.js loadFailure).
  stableCreates: Object.freeze({
    createStableCreates: (...args) => {
      let createStableCreates;
      try { createStableCreates = require('./creates-stable-build.js').createStableCreates; } catch (err) { throw loadFailure(err); }
      return createStableCreates(...args);
    },
  }),
  // The configuration kinds' host half: what the writer took as it loaded (the guard, the runtime and its sweep) bare, as it called them;
  // the engine lease's carried view looked up when called, where the run required it. The protected hookup is made over the managed
  // create context with this host's not-found code and protected maker, each module looked up in the order the build always looked
  // them up: the context and its factory first, the other two only inside the factory, when it makes a new hookup.
  // The not-found code is read off its module where the factory runs, never destructured in this file's text: a plan runs this file,
  // and takes no data from that module (op-closure.test.js).
  configuration: Object.freeze({
    assertCreatesClear: bare(assertConfigurationCreatesClear),
    protectedConfigurationFor: (...args) => require('./managed-create-context.js').protectedConfigurationFor(...args, () => { const notFoundCode = require('./configuration-create-bindings.js').NOT_FOUND_CODE; const { createProtectedConfiguration } = require('./configuration-protected.js'); return { notFoundCode, createProtectedConfiguration }; }),
    createConfigurationRuntime: bare(createConfigurationRuntime),
    sweepPendingConfiguration: bare(sweepPendingConfiguration),
    carriedConfiguration: (...args) => { const { carriedConfiguration } = require('./configuration-build.js'); return carriedConfiguration(...args); },
  }),
  provisioning: Object.freeze({ provisionSolution: bare(provisionSolution) }),
  // The run required the recovery where it used it; the module makes its visit over the process's one managed feature contract when it
  // loads, so it is still loaded only when an apply asks. The run called visit as a method of the module: it is handed bound to it (a
  // bound function adds no frame, and the export is looked up here, when the run asks).
  viewRecovery: () => { const recovery = require('./view-publication-recovery.js'); return recovery.visit.bind(recovery); },
  // The dry run's push preview and the engine route's workflow drive, each looked up where the run uses it, as the run required each
  // there: the preview's two functions as they stand then, called bare; the drive's bindWorkflowPort called as a method of its module.
  pushPreview: () => require('./push-preview.js'),
  workflowDrive: () => require('./workflow-drive.js'),
});

// The writer's ports on the local route (engine/ports/writer.js says what each is): the ONE place they are composed for Node. Called once
// for each engine entry pair and once for the ambient entry, at its first call (engine/build/entry-pair.js entriesOver).
//
// `leases` and `stores` are the library bindings' own functions and exported objects, never copies: a build lease is recognised by
// identity in host/app-operation-lease.js's private capability map, and each store binding is made once per process over the Node ports,
// so a second instance would not see the first one's lease (a build that holds its lease would read as one that does not). The clock,
// entropy, url, hash and files ports are the shared Node ports (host/node/ports.js), each of which reads Date.now, crypto, fs and path
// when it is called, so a test that stubs one of those still reaches the writer. The diagnostics line is keep-primary's stderr report,
// which reads process.stderr when it writes.
//
// The default-view holds are loaded only when one is asked for, as the writer always loaded them: only a typed SDK's push reads them,
// and the default build must not load that module (creates-port.test.js). Its store is a frozen forwarder to the library binding's
// functions, looked up at each call, rather than the binding's exports object itself, so naming it does not load it. So are the maker
// SDK (the vendored bundle: host/maker-sdk.js), the scratch folder (host/node/ports/scratch.js, whose folders come from
// host/temp-workspace.js), the ordinary view create records (host/ordinary-view-continuation.js, which the build loads only for an
// ordinary view: engine/build/writer/run-artifacts.js) and the refused stable view create companions (host/stable-view-refusal.js, which the build loads
// only for a stable create): each forwards to the module's own function, looked up when called. `pageViews` and the binding
// store of record are the library bindings' own functions, by identity: both modules are loaded with the facade already.
function nodeWriterPorts() {
  const node = nodePorts();
  const files = node.files;
  const viewHolds = () => require('./default-view-holds.js');
  const continuations = () => require('./ordinary-view-continuation.js');
  const refusals = () => require('./stable-view-refusal.js');
  const scratch = () => require('./node/ports/scratch.js').scratchPort();
  return Object.freeze({
    clock: node.clock,
    entropy: node.entropy,
    url: node.url,
    hash: node.hash,
    // The fatal UTF-8 decoder the pages phase decodes a page's bytes with (engine/ports/writer.js: optional; TextDecoder's fatal mode).
    utf8: node.utf8,
    primaryLengths: Object.freeze({ open: (opts) => {
      // Don't load the receipt store for an ordinary build without explicit lengths or a pending repair.
      if (!opts.hasExplicitLength) {
        try { files.lstat(files.join(opts.workspaceDir, 'primary-length-receipts')); } catch (error) { if (error.code === 'ENOENT') return undefined; }
      }
      return require('./primary-length-receipts.js').openPrimaryLengthReceipts(opts);
    } }),
    // Read only where the workspace has the folder, and marked as over (`end`) where it or this user's own account has one: a build that finds
    // none loads nothing for it.
    firstBuildTables: Object.freeze({ open: (opts) => {
      if (!opts.create) {
        try { files.lstat(files.join(opts.workspaceDir, 'first-build-tables')); } catch (error) { if (error.code === 'ENOENT' && !(opts.end && require('./first-build-account.js').any())) return undefined; }
      }
      return require('../../engine/state/first-build-tables.js').openFirstBuildTables({ ...node, account: require('./first-build-account.js') }, opts);
    } }),
    // A build of a spec without business rules only empties a record that is there (`clear`): it loads nothing where there is none.
    unavailableRules: Object.freeze({ open: (opts) => {
      if (opts.clear) {
        try { files.lstat(files.join(opts.workspaceDir, 'unavailable-business-rules')); } catch { return undefined; }
      }
      return require('../../engine/state/unavailable-rules.js').openUnavailableRules(node, opts);
    } }),
    // One stat of the folder each time a save could meet a conflict; the module is loaded for a build that does.
    saveConflicts: Object.freeze({
      any: (workspaceDir) => require('../../engine/features/app/save-conflict-note.js').hasFolder(files, workspaceDir),
      open: (...args) => require('./save-conflicts.js').openSaveConflicts(...args),
    }),
    // One file per environment, solution and app, found with one look at the disk: a build that made nothing and finds none loads nothing for it.
    creationRecordFile: Object.freeze({ open: ({ workspaceDir, environment, solution, app, create }) => {
      const name = `creation-record.${node.hash.sha256Hex(JSON.stringify([new URL(environment).origin, solution, app].map((part) => String(part).toLowerCase())))}.json`;
      if (!create) {
        try { files.lstat(files.join(workspaceDir, name)); } catch { return undefined; }
      }
      return require('../../engine/state/creation-record-file.js').openCreationRecordFile(node, { workspaceDir, name });
    } }),
    // readText is the Node files port's own (host/node/state-files.js: fs.readFileSync(file, 'utf8'), fs looked up when called).
    files: Object.freeze({ join: files.join, resolve: files.resolve, readBytes: files.readBytes, appSource: files.appSource, readText: files.readText }),
    diagnostics: Object.freeze({ line: reportToStderr }),
    // The table provisioning's waits for a table just made (engine/features/tables/entity-provision.js provisionDataModel): what the
    // library binding (host/entity-provision.js) hands it - Date.now, a plain setTimeout and Math.random - each looked up when called,
    // since the build's replay and frozen-clock helpers patch exactly these three after this module loads. Not `clock` and `entropy`:
    // the clock's sleep needs a cancel and re-arms until its own now() passes, which a frozen Date.now never lets happen, and taking the
    // jitter from `entropy` would draw from the crypto stream and shift every id and nonce after it.
    lag: Object.freeze({
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: () => Math.random(),
    }),
    leases: Object.freeze({
      workspaceOf: appOperationLease.applyWorkspaceOf,
      withBuild: appOperationLease.withAppBuildLease,
      acquirePages: appOperationLease.acquireAppPagesLease,
      isBuildActive: appOperationLease.isBuildLeaseActive,
    }),
    // `parser: true`: host/typescript-views.js loads the vendored compiler from the plugin's files (engine/ports/page-views.js).
    pageViews: Object.freeze({ guessedPageViews: typescriptViews.guessedPageViews, parser: true }),
    makerSdk: Object.freeze({ load: () => require('./maker-sdk.js') }),
    scratch: Object.freeze({
      make: (...args) => scratch().make(...args),
      remove: (...args) => scratch().remove(...args),
    }),
    stores: Object.freeze({
      pageOwnership: pageOwnershipRecords,
      pagePublish: pagePublishRecords,
      webResources: webResourceRecords,
      dashboardCreations: dashboardCreationRecords,
      defaultViewHolds: Object.freeze({
        defaultViewHolds: (...args) => viewHolds().defaultViewHolds(...args),
        holdPersistedDefaultViews: (...args) => viewHolds().holdPersistedDefaultViews(...args),
      }),
      viewContinuations: Object.freeze({
        readRecord: (...args) => continuations().readRecord(...args),
        amendRecord: (...args) => continuations().amendRecord(...args),
        holdsDraftFile: (...args) => continuations().holdsDraftFile(...args),
      }),
      managedBindings: managedBindingsStore,
      refusedViewCreates: Object.freeze({
        placeOf: (...args) => refusals().placeOf(...args),
        readAt: (...args) => refusals().readAt(...args),
        underLease: (...args) => refusals().underLease(...args),
        fileOf: (...args) => refusals().fileOf(...args),
      }),
    }),
  });
}


// The ambient pair, which every programmatic caller gets, and the command line's own (command-line-build.js): the same composition, whose
// pages phase checks each page as it reads it (engine/build/writer/pages-create.js streamedPageNeedingParser). createEngineEntry is the
// ambient pair's, as it always was: it takes no argument and ignores any it is handed, so it opens an unbound pair, which admits no grant.
// An apply opens its pair with the admission binding engine/build/apply-run.js builds for the invocation ({ environment, read, callerId,
// approved, workspaceDir }): the programmatic and native applies through openApplyEntry (the ambient pair), and main() of build-model-app.js, run as the
// process's main module, through commandLineEngineEntry, with the token it minted. The token chooses how pages are checked and the binding
// what the invocation may grant; neither stands for the other. The binding is forwarded as it came, once, and never read here: the pair
// (engine/build/entry-pair.js) is its only judge. Handed anything but that token, commandLineEngineEntry answers the ambient pair's entry,
// unbound, and its binding is not honoured.
const BUILD_COMPOSITION = { portsOf: nodeWriterPorts, defaults: nodeWriterDefaults, check: checkSdkBuild };
const AMBIENT_ENTRIES = require('../../engine/build/entry-pair.js').entriesOver(runSdkBuild, BUILD_COMPOSITION);
const COMMAND_LINE_ENTRIES = require('../../engine/build/entry-pair.js').entriesOver(runSdkBuild, BUILD_COMPOSITION, { pageCheck: 'streaming' });
const commandLineEngineEntry = (token, binding) => (require('./command-line-build.js').isBuildEntryToken(token) ? COMMAND_LINE_ENTRIES.createEngineEntry(binding) : AMBIENT_ENTRIES.createEngineEntry());

module.exports = { ...AMBIENT_ENTRIES, createEngineEntry: () => AMBIENT_ENTRIES.createEngineEntry(), openApplyEntry: (binding) => AMBIENT_ENTRIES.createEngineEntry(binding), commandLineEngineEntry, nodeWriterPorts, nodeWriterDefaults, BUILD_STEPS, driveBuildSteps, createCallInputs, createAttemptState, openBuildBindingGroups, protectedConfigurationInPlay, publishTargets, createTablePublication, partialEnrichment, settleOwedPublishes, collectOwedPublishes, settleOwedLengths, normalizeFormId, planFor, annotateLivePlan, previewTargetOf, previewItemsForPlan, resolvePhases, PHASES, BuildHalt, SDK_COLUMN_TYPE, viewDef, defaultViewColumns, subgridLabel, enrichesDefaultViews, dashboardsInSolution, findDashboardsByName, findPinnedDashboard, artifactIdentityQuery, resolveExistingFormId, FORM_TYPE_CODE, chartDef, dashboardTileOpts, dashboardComponent, compileFormIntent, formFieldLogicals, appDef, appUniqueName, applyAppAiDescription, haltOnUnpublishedAppHeader, pushAppHeader, commandsByEntity, commandDef, businessRuleDef, businessRuleFilter, bpfDef, bpfFilter, webResourceOpts, webResourceContentState, WEB_RESOURCE_KINDS, FORM_EVENTS, acquireAppPagesLease, personaRoleSpecFor, resolveRoleBusinessUnit, roleBuClause, roleGrantLabel, resolveRoleGrantTarget, existingAppSitemapIsWritten, pagesFirstRule, applyAppHeader, applyAppHeaderText, warnAppIconNotApplied, inspectBpfStages, applyBpfStages, refuseUnpushedAppCopy, assertAuthorizedSitemapRewrite, reconciledPublishHalt, COMMAND_DEFAULT_PARAMETERS };
