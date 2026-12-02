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
const { acquireAppPagesLease } = require('./app-operation-lease.js');
// From the engine contract directly: lib/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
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
const { businessRuleDef } = require('./build-writer/business-rules.js');
const { applyBpfStages, inspectBpfStages } = require('./build-writer/business-process-flows.js');
const { COMMAND_DEFAULT_PARAMETERS, commandDef } = require('../../engine/build/writer/commands.js');
const { dashboardComponent, dashboardTileOpts } = require('./build-writer/dashboards.js');
const { BUILD_STEPS, driveBuildSteps } = require('./build-writer/steps.js');
const { createCallInputs } = require('../../engine/build/writer/call-inputs.js');
const { runSdkBuild } = require('./build-writer/entry.js');
const { nodePorts } = require('../host/node/ports.js');
const { reportToStderr } = require('../host/keep-primary.js');
const appOperationLease = require('./app-operation-lease.js');
// Loaded with the facade, as the parts that read them used to load them: a plan makes the writer ports, and a store first loaded there would be
// one more module the operation runs (op-closure.test.js).
const pageOwnershipRecords = require('./page-ownership-records.js');
const pagePublishRecords = require('./page-publish-records.js');
const webResourceRecords = require('./web-resource-records.js');
const dashboardCreationRecords = require('./dashboard-creation-records.js');

// The writer's ports on the local route (engine/ports/writer.js says what each is): the ONE place they are composed for Node. Called once
// for each engine entry pair and once for the ambient entry, at its first call (sdk-build-entry.js entriesOver).
//
// `leases` and `stores` are the library bindings' own functions and exported objects, never copies: a build lease is recognised by
// identity in lib/app-operation-lease.js's private capability map, and each store binding is made once per process over the Node ports,
// so a second instance would not see the first one's lease (a build that holds its lease would read as one that does not). The clock,
// entropy, url, hash and files ports are the shared Node ports (host/node/ports.js), each of which reads Date.now, crypto, fs and path
// when it is called, so a test that stubs one of those still reaches the writer. The diagnostics line is keep-primary's stderr report,
// which reads process.stderr when it writes.
//
// The default-view holds are loaded only when one is asked for, as the writer always loaded them: only a typed SDK's push reads them,
// and the default build must not load that module (creates-port.test.js). Its store is a frozen forwarder to the library binding's
// functions, looked up at each call, rather than the binding's exports object itself, so naming it does not load it.
function nodeWriterPorts() {
  const node = nodePorts();
  const files = node.files;
  const viewHolds = () => require('./default-view-holds.js');
  return Object.freeze({
    clock: node.clock,
    entropy: node.entropy,
    url: node.url,
    hash: node.hash,
    files: Object.freeze({ join: files.join, resolve: files.resolve, readBytes: files.readBytes, appSource: files.appSource }),
    diagnostics: Object.freeze({ line: reportToStderr }),
    // The table provisioning's waits for a table just made (engine/features/tables/entity-provision.js provisionDataModel): what the
    // library binding (lib/entity-provision.js) hands it — Date.now, a plain setTimeout and Math.random — each looked up when called,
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
    stores: Object.freeze({
      pageOwnership: pageOwnershipRecords,
      pagePublish: pagePublishRecords,
      webResources: webResourceRecords,
      dashboardCreations: dashboardCreationRecords,
      defaultViewHolds: Object.freeze({
        defaultViewHolds: (...args) => viewHolds().defaultViewHolds(...args),
        holdPersistedDefaultViews: (...args) => viewHolds().holdPersistedDefaultViews(...args),
      }),
    }),
  });
}


module.exports = { ...require('./sdk-build-entry.js').entriesOver(runSdkBuild, { portsOf: nodeWriterPorts }), nodeWriterPorts, BUILD_STEPS, driveBuildSteps, createCallInputs, createAttemptState, openBuildBindingGroups, protectedConfigurationInPlay, publishTargets, createTablePublication, partialEnrichment, settleOwedPublishes, collectOwedPublishes, settleOwedLengths, normalizeFormId, planFor, annotateLivePlan, previewTargetOf, previewItemsForPlan, resolvePhases, PHASES, BuildHalt, SDK_COLUMN_TYPE, viewDef, defaultViewColumns, subgridLabel, enrichesDefaultViews, dashboardsInSolution, findDashboardsByName, findPinnedDashboard, artifactIdentityQuery, resolveExistingFormId, FORM_TYPE_CODE, chartDef, dashboardTileOpts, dashboardComponent, compileFormIntent, formFieldLogicals, appDef, appUniqueName, applyAppAiDescription, haltOnUnpublishedAppHeader, pushAppHeader, commandsByEntity, commandDef, businessRuleDef, businessRuleFilter, bpfDef, bpfFilter, webResourceOpts, webResourceContentState, WEB_RESOURCE_KINDS, FORM_EVENTS, acquireAppPagesLease, personaRoleSpecFor, resolveRoleBusinessUnit, roleBuClause, roleGrantLabel, resolveRoleGrantTarget, existingAppSitemapIsWritten, pagesFirstRule, applyAppHeader, applyAppHeaderText, warnAppIconNotApplied, inspectBpfStages, applyBpfStages, refuseUnpushedAppCopy, assertAuthorizedSitemapRewrite, reconciledPublishHalt, COMMAND_DEFAULT_PARAMETERS };
