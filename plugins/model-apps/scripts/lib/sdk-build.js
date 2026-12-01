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
const { PHASES, resolvePhases } = require('./stages.js');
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
const { resolveRoleGrantTarget, roleGrantLabel } = require('./build-writer/security.js');
const { annotateLivePlan, planFor, previewItemsForPlan, previewTargetOf } = require('./build-writer/plan.js');
const { businessRuleDef } = require('./build-writer/business-rules.js');
const { applyBpfStages, inspectBpfStages } = require('./build-writer/business-process-flows.js');
const { COMMAND_DEFAULT_PARAMETERS, commandDef } = require('./build-writer/commands.js');
const { dashboardComponent, dashboardTileOpts } = require('./build-writer/dashboards.js');
const { BUILD_STEPS, driveBuildSteps } = require('./build-writer/steps.js');
const { createCallInputs } = require('./build-writer/call-inputs.js');
const { runSdkBuild } = require('./build-writer/entry.js');

module.exports = { ...require('./sdk-build-entry.js').entriesOver(runSdkBuild), BUILD_STEPS, driveBuildSteps, createCallInputs, createAttemptState, openBuildBindingGroups, protectedConfigurationInPlay, publishTargets, createTablePublication, partialEnrichment, settleOwedPublishes, collectOwedPublishes, settleOwedLengths, normalizeFormId, planFor, annotateLivePlan, previewTargetOf, previewItemsForPlan, resolvePhases, PHASES, BuildHalt, SDK_COLUMN_TYPE, viewDef, defaultViewColumns, subgridLabel, enrichesDefaultViews, dashboardsInSolution, findDashboardsByName, findPinnedDashboard, artifactIdentityQuery, resolveExistingFormId, FORM_TYPE_CODE, chartDef, dashboardTileOpts, dashboardComponent, compileFormIntent, formFieldLogicals, appDef, appUniqueName, applyAppAiDescription, haltOnUnpublishedAppHeader, pushAppHeader, commandsByEntity, commandDef, businessRuleDef, businessRuleFilter, bpfDef, bpfFilter, webResourceOpts, webResourceContentState, WEB_RESOURCE_KINDS, FORM_EVENTS, acquireAppPagesLease, personaRoleSpecFor, resolveRoleBusinessUnit, roleBuClause, roleGrantLabel, resolveRoleGrantTarget, existingAppSitemapIsWritten, pagesFirstRule, applyAppHeader, applyAppHeaderText, warnAppIconNotApplied, inspectBpfStages, applyBpfStages, refuseUnpushedAppCopy, assertAuthorizedSitemapRewrite, reconciledPublishHalt, COMMAND_DEFAULT_PARAMETERS };
