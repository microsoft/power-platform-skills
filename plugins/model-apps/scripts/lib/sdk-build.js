'use strict';
// SDK build engine: turn a validated App Spec into ordered @maker-studio/cds-maker-sdk
// calls, emitting granular progress events the orchestrator narrates. Deterministic and
// IDEMPOTENT — every table/column/relationship/solution is checked-then-created, so new,
// existing, and mixed environments all work (create-table is automatically optional).
// All Dataverse access goes through the SDK (findTables/findColumns/fetchEntityMetadata for
// discovery, create* for writes), so the workspace ends up holding the metadata for reuse.
//
// Phases (ordered): solution · data-model · sample-data · views · charts · forms · app-shell
//   · publish.  Select a subset with opts.phases (see resolvePhases).
// emit(event): { phase, status:'start'|'ok'|'skip'|'error', label, n, total, detail? }
// On an SDK error, throws a BuildHalt the orchestrator can gate on (AskUserQuestion).

// The pages lock: two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot
// lease's exclusive create-and-reclaim and reclaimed only from a build that is provably gone; and the build lease an apply holds outside it
// (lib/app-operation-lease.js).
const { acquireAppPagesLease, withAppBuildLease, applyWorkspaceOf } = require('./app-operation-lease.js');
const { assertConfigurationCreatesClear } = require('./configuration-create-guard.js');
// From the engine contract directly: lib/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { FORM_TYPE_CODE } = require('../../engine/contract/app-spec.js');
const { PHASES, resolvePhases } = require('./stages.js');
const { createAttemptState } = require('./attempt-state.js');
const { settleOwedLengths } = require('./entity-provision.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { compileFormIntent, formFieldLogicals } = require('../../engine/features/forms/artifact-intent.js');
const { createPublicationBarrier } = require('./publication-barrier.js');
const { commandStateSpecHalt, createCommandStatePublicationObserver } = require('./command-state-run.js');
const { dashboardsInSolution, findDashboardsByName, findPinnedDashboard } = require('../../engine/features/dashboards/dashboard-lookup.js');
const { commandsByEntity } = require('../../engine/features/commands/commands-by-entity.js');
const { webResourceOpts, webResourceContentState } = require('./web-resource-content.js');
const { viewDef } = require('./view-def.js');
const { defaultViewColumns, enrichesDefaultViews, partialEnrichment } = require('../../engine/features/views/default-view-enrichment.js');
const { resolveExistingFormId, normalizeFormId } = require('../../engine/features/forms/form-lookup.js');
const { businessRuleFilter } = require('./business-rule-filter.js');
const { bpfDef, bpfFilter } = require('./bpf-def.js');
const { personaRoleSpecFor } = require('./persona-role-spec.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../../engine/features/security/role-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { BuildHalt, FORM_EVENTS, SDK_COLUMN_TYPE, WEB_RESOURCE_KINDS } = require('./build-writer/common.js');
const { artifactIdentityQuery, chartDef, subgridLabel } = require('./build-writer/view-defs.js');
const { existingAppSitemapIsWritten, pagesFirstRule } = require('./build-writer/page-checks.js');
const { appDef, applyAppAiDescription, applyAppHeader, applyAppHeaderText, haltOnUnpublishedAppHeader, pushAppHeader, refuseUnpushedAppCopy, warnAppIconNotApplied } = require('./build-writer/app-header.js');
const { assertAuthorizedSitemapRewrite } = require('./build-writer/sitemap-fence.js');
const { collectOwedPublishes, createTablePublication, publishTargets, reconciledPublishHalt, settleOwedPublishes } = require('./build-writer/publication.js');
const { openBuildBindingGroups, protectedConfigurationInPlay } = require('./build-writer/binding-groups.js');
const { commandStateModeOf } = require('./build-writer/command-states.js');
const { settleHaltDebts } = require('./build-writer/halt-debts.js');
const { resolveRoleGrantTarget, roleGrantLabel } = require('./build-writer/security.js');
const { annotateLivePlan, planFor, previewItemsForPlan, previewTargetOf } = require('./build-writer/plan.js');
const { businessRuleDef } = require('./build-writer/business-rules.js');
const { applyBpfStages, inspectBpfStages } = require('./build-writer/business-process-flows.js');
const { COMMAND_DEFAULT_PARAMETERS, commandDef } = require('./build-writer/commands.js');
const { dashboardComponent, dashboardTileOpts } = require('./build-writer/dashboards.js');
const { BUILD_STEPS, driveBuildSteps } = require('./build-writer/steps.js');
const { createCallInputs } = require('./build-writer/call-inputs.js');
const { runSdkBuildPhases } = require('./build-writer/run.js');

// The entry every caller enters by. An APPLY holds the app's build lease for the whole of it (lib/app-operation-lease.js): one taken here when the
// caller holds none, or the caller's own (`opts.buildLease`, which buildModelApp hands to each attempt), borrowed and left to the caller to let go. A
// second apply of the same app in the same workspace is refused before anything is read or written, so two builds cannot both find the app's icon,
// the app or a page missing and both create it. A dry run reads only, and takes no lease. Exported only behind sdk-build-entry.js's prologues.
async function runSdkBuild(spec, opts = {}, ops, bound) {
  // On the engine route the body reads and sends only through what the lease hands it, so it refuses before anything is read: a command
  // rows' reader of the caller's own (the root puts the lease's client in `commandStateClient`; today's route still takes one, tests inject
  // a fake), or an apply that may work pages with no page backend (pagesPhase would make one over the environment, even to remove pages).
  // Declared business rules and process flows pass: their workflow effects are sent through the lease's workflow port and their managed
  // lifecycles run on the runner the lease binds for them (lib/workflow-drive.js workflowLifecycleRunner).
  const may = (phase) => opts.apply && (opts.phases || PHASES).includes(phase);
  const engineRefusal = ops === undefined ? undefined : opts.commandStateTransport !== undefined ? '`commandStateTransport` is not an option on the engine route; the command rows are read only with the lease\'s client' : may('pages') && !opts.genpage ? 'the lease handed no page backend for the page work'
    : undefined;
  if (engineRefusal) throw Object.assign(new TypeError(`the build was not run: ${engineRefusal}`), { code: require('./sdk-build-entry.js').BUILD_ENTRY_CODES.REFUSED });
  // commandStates (lib/command-state-run.js commandStateSpecHalt): checked here, at the engine's public entry, before the lease, the mode
  // choice or any request, so a direct caller gets the same refusal as the CLI and a bad value is never read as absent.
  const commandStateSpecError = commandStateSpecHalt(spec);
  if (commandStateSpecError) throw commandStateSpecError;
  if (!opts.apply) return runSdkBuildAttempt(spec, opts, undefined, ops, bound);
  return withAppBuildLease({ workspaceDir: applyWorkspaceOf(opts), appUniqueName: appUniqueName(spec), buildLease: opts.buildLease, warn: opts.warn }, (buildLease) => {
    // #807: the configuration create receipt guard at the engine's own entry, under the lease and before the attempt sends anything, so a
    // direct caller (a test harness, the changed-only flow, another script) cannot pass an open unit, an unreadable receipt or an
    // unacknowledged quarantine that the command would have stopped. Local only: a workspace with no receipt adds no request.
    // A quarantine acknowledgment lets ONE attempt do configuration work; once spent it is dropped, so an automatic re-run asks again.
    const ack = opts.configurationQuarantineAcknowledgment;
    const attemptOpts = ack && typeof ack === 'object' && spentQuarantineAcknowledgments.has(ack) ? { ...opts, configurationQuarantineAcknowledgment: undefined } : opts;
    const cleared = assertConfigurationCreatesClear(applyWorkspaceOf(opts), {
      spec, env: opts.env, languageCode: opts.preResolvedLanguageCode, phases: opts.phases,
      quarantineAcknowledgment: attemptOpts.configurationQuarantineAcknowledgment,
    });
    if (cleared.acknowledged) spentQuarantineAcknowledgments.add(ack);
    // The lease goes beside the options, not into a copy of them: a copy would read every option at a point no apply ever read them.
    return runSdkBuildAttempt(spec, attemptOpts, buildLease, ops, bound); // the dashboard record writes only under this lease
  });
}
// The quarantine acknowledgments an engine attempt has already used (see runSdkBuild). Held by identity, never serialized.
const spentQuarantineAcknowledgments = new WeakSet();

// One attempt; the phases run in runSdkBuildPhases. This wrapper only carries what an attempt
// still owes out of a halt, for the caller that retries:
//  - the deferred publishes (default-view enrichment, reconciled views and forms): `owedPublishes`, and
//    `owedPaid` when this run's publish phase completed — which pays what an earlier attempt of the same
//    build owed too, since every attempt saves the same tables (see settleOwedPublishes);
//  - the primary name column lengths of the tables it created and did not finish setting: `owedLengths`, the
//    records the data-model phase keeps (provisionDataModel) — each with the MetadataId of the table the attempt
//    created, which tells it from another that comes to answer to the same name — which the caller hands to the
//    next attempt as `opts.owedLengths` and which that attempt pays at the end of its own data-model phase, to the
//    table it was recorded for. What is on the halt is everything still owed: what the attempt was handed and did
//    not pay, and what it created.
async function runSdkBuildAttempt(spec, opts = {}, buildLease = undefined, ops = undefined, bound = undefined) {
  // tables: entity logical -> [type, id, names] of a saved view or form that owes its publish, and the names of
  // what is deferred onto that table: its reconciled views and forms, and its enriched default views
  // (oweTablePublish). lengths: table logical -> { table, column, asked, tried, tableId, columnId? } of a name column whose
  // length is owed.
  const owed = { tables: new Map(), paid: false, lengths: new Map(), barrier: opts.publicationBarrier || createPublicationBarrier(), buildLease };
  // commandStates (lib/command-state-run.js): whether this invocation's table publication covered each table a command row was written on is
  // recorded by one observer for the whole invocation — build-model-app.js hands every attempt the same one; a direct caller's attempt makes its own.
  owed.commandStateObserver = commandStateModeOf(spec, opts).mode === 'apply' ? (opts.commandStateObserver || createCommandStatePublicationObserver()) : null;
  // A record this attempt was handed is a debt it has not tried to pay yet, whatever an earlier attempt did with it.
  owed.carriedIn = 0;
  for (const debt of Array.isArray(opts.owedLengths) ? opts.owedLengths : []) {
    if (!debt || typeof debt !== 'object' || typeof debt.table !== 'string' || !debt.table) continue;
    owed.lengths.set(debt.table.toLowerCase(), { ...debt, table: debt.table.toLowerCase(), tried: false });
    owed.carriedIn += 1;
  }
  try {
    return await runSdkBuildPhases(spec, opts, owed, ops, bound);
  } catch (err) {
    // A step's failure had its debts settled by the driver (driveBuildSteps) once that step's promise settled, and keeps them; a failure
    // outside the steps (the prologue, the preflights, what runs after the last step) is settled here.
    settleHaltDebts(err, owed);
    // What the halt leaves of the command states: the rows' results and, while a declared table is not seen published, why (not enumerable).
    if (owed.commandStateObserver) owed.commandStateObserver.attachFailure(err);
    throw err;
  }
}

module.exports = { ...require('./sdk-build-entry.js').entriesOver(runSdkBuild), BUILD_STEPS, driveBuildSteps, createCallInputs, createAttemptState, openBuildBindingGroups, protectedConfigurationInPlay, publishTargets, createTablePublication, partialEnrichment, settleOwedPublishes, collectOwedPublishes, settleOwedLengths, normalizeFormId, planFor, annotateLivePlan, previewTargetOf, previewItemsForPlan, resolvePhases, PHASES, BuildHalt, SDK_COLUMN_TYPE, viewDef, defaultViewColumns, subgridLabel, enrichesDefaultViews, dashboardsInSolution, findDashboardsByName, findPinnedDashboard, artifactIdentityQuery, resolveExistingFormId, FORM_TYPE_CODE, chartDef, dashboardTileOpts, dashboardComponent, compileFormIntent, formFieldLogicals, appDef, appUniqueName, applyAppAiDescription, haltOnUnpublishedAppHeader, pushAppHeader, commandsByEntity, commandDef, businessRuleDef, businessRuleFilter, bpfDef, bpfFilter, webResourceOpts, webResourceContentState, WEB_RESOURCE_KINDS, FORM_EVENTS, acquireAppPagesLease, personaRoleSpecFor, resolveRoleBusinessUnit, roleBuClause, roleGrantLabel, resolveRoleGrantTarget, existingAppSitemapIsWritten, pagesFirstRule, applyAppHeader, applyAppHeaderText, warnAppIconNotApplied, inspectBpfStages, applyBpfStages, refuseUnpushedAppCopy, assertAuthorizedSitemapRewrite, reconciledPublishHalt, COMMAND_DEFAULT_PARAMETERS };
