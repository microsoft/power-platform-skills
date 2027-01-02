'use strict';
// The steps of a build in the order they run, the driver that runs them, and each step's own test of whether it
// does anything. Moved from host/sdk-build.js unchanged.

const { formOrderSpecOf } = require('../../contract/form-order.js');
const { makeEntitySetResolver, LAG_RULES } = require('../../features/tables/entity-provision.js');
const { specOptsIntoAi } = require('../../contract/ai-app-settings.js');
// The configuration kinds (environment variables, connection references, Custom APIs, duplicate rules) and the solution's version:
// the helper plans, applies and reads them back; the runtime closes over what only the build has (its create port, BuildHalt and
// retry policy, the --authorize keys) so this file calls three methods and keeps no configuration state of its own.
const { hasConfigurationDefinitions } = require('../../contract/configuration-artifacts.js');
const { provisionFieldSecurityProfiles } = require('./field-security-steps.js');
const { settleHaltDebts } = require('./halt-debts.js');
const { takePorts } = require('../../support/required-ports.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { columnsMade, creationsOf, noteAnswer } = require('../../transport/write-outcome.js');
const { securityPhase } = require('./security.js');
// A session's own place for what a build does with a write of it that was refused (transport/sdk-session.js REFUSED_WRITES; registered, so nothing is loaded for it).
const REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes');
const { sampleDataPhase } = require('./sample-data.js');
const { webResourcesPhase } = require('./web-resources.js');
const { defaultViewEnrichmentPhase, quickFindPhase, recoverUndeclaredViewsAndCharts, viewsPhase } = require('./views.js');
const { chartsPhase } = require('./charts.js');
const { formsPhase } = require('./forms.js');
const { businessRulesPhase } = require('./business-rules.js');
const { businessProcessFlowsPhase } = require('./business-process-flows.js');
const { commandsPhase } = require('./commands.js');
const { dashboardsPhase } = require('./dashboards.js');
const { appShellPhase } = require('./app-shell.js');
const { pagesPhase } = require('./pages.js');
const { appHeaderNavigationRefreshPhase, appNewLookPhase } = require('./app-settings.js');
const { aiFeaturesPhase } = require('./ai-features.js');
const { publishPhase } = require('./publish.js');
const { configurationPhase, dataModelPhase } = require('./data-model.js');

// The steps of a build, in the order they run. The table fixes the ORDER and nothing else: every step decides for itself, when it is
// reached, whether it does anything, by the very test the build always made at that point (`if (has('views'))`, `if (publishInPhase8)`
// ...), asked of the phase list as it is then. A step that does nothing, or does it synchronously, returns undefined; one that
// does asynchronous work returns its promise. `phase` is the phase whose work the step is (null for a statement between phases).
const step = (id, phase, run) => Object.freeze({ id, phase, run });
const BUILD_STEPS = Object.freeze([
  step('solution', 'solution', solutionStep),
  step('solution-version', 'solution', solutionVersionStep),
  step('fresh-table-reads', null, freshTableReadsStep),
  step('data-model', 'data-model', dataModelStep),
  step('field-security-profiles', 'data-model', fieldSecurityProfilesStep),
  step('configuration', 'data-model', configurationStep),
  step('entity-sets', null, entitySetsStep),
  step('sample-data', 'sample-data', sampleDataStep),
  step('web-resources', 'web-resources', webResourcesStep),
  step('form-order-spec', null, formOrderSpecStep),
  step('recover-undeclared', 'views', recoverUndeclaredStep),
  step('views', 'views', viewsStep),
  step('quick-find', 'views', quickFindStep),
  step('default-view-enrichment', 'views', defaultViewEnrichmentStep),
  step('charts', 'charts', chartsStep),
  step('forms', 'forms', formsStep),
  step('business-rules', 'business-rules', businessRulesStep),
  step('business-process-flows', 'business-process-flows', businessProcessFlowsStep),
  step('commands', 'commands', commandsStep),
  step('dashboards', 'dashboards', dashboardsStep),
  step('app-shell', 'app-shell', appShellStep),
  step('pages', 'pages', pagesStep),
  step('app-new-look', 'app-shell', appNewLookStep),
  step('app-header-navigation-refresh', 'app-shell', appHeaderNavigationRefreshStep),
  step('ai-features', 'ai-features', aiFeaturesStep),
  step('security', 'security', securityStep),
  step('publish', 'publish', publishStep),
]);

// The solution's creation record (creation-record.js): a run whose own creates made something it lists keeps that in the workspace, step by step, and sends it once it is finished
// (sendCreationRecord); a finished run that made nothing looks once on the disk for what an earlier one still owes it. Any other loads and sends nothing for it, and it never throws.
const hasCreations = ({ createdTables }) => createdTables instanceof Set && creationsOf(createdTables).created.length > 0;
// The workspace's file of what this app's builds owe the record, or undefined where there is none and none is to be made, or the host keeps none.
const recordFileOf = ({ spec, ports, opts }, { sol }) => (create) => {
  try {
    return ports.creationRecordFile && opts.env
      ? ports.creationRecordFile.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: sol.uniqueName, app: spec.app ? appUniqueName(spec) : null, create }) : undefined;
  } catch { return undefined; }
};
// Called where nothing can stop the build any more (run.js): a run that stops after its last step - an app's publish still owed, a theme that does not read back - has not
// finished either, and leaves what it made in the workspace, where driveBuildSteps kept it. Answers undefined, like a step, where there is nothing to do.
const sendCreationRecord = (callInputs, attemptState) => {
  const openFile = recordFileOf(callInputs, attemptState);
  return hasCreations(attemptState) || openFile(false) !== undefined ? require('./creation-record.js').finishCreations(callInputs, attemptState, openFile) : undefined;
};
// Runs the steps in order, each to completion before the next, and stops at the first that throws or rejects.
//
// What this preserves: for the same answers from the environment, one build makes the same requests, records, progress events and
// warnings, in the same order, and ends with the same result or the same error carrying the same debts, as the inlined phases did.
// What it does not: the number of promise turns between two of those events, and so the order of events between two builds running
// at once in one process, which no build ever promised. A step that did nothing returns undefined and is not awaited; a step whose
// work is one call returns that call's own promise; a step whose work is a block of statements runs it in an async function of its
// own, whose promise settles a turn later than its last call did (see each step).
//
// A step's failure settles what the attempt owes (settleHaltDebts) here, at once: after the step's promise settles; where the step fans
// out through `mapLimit`, after its admitted workers have drained. A later change to the record - the barrier's included - does not
// reach the error. This is no promise that every piece of work the step started has finished: the forms phase reads its form
// definitions through a fail-fast `Promise.all`, which can reject while sibling lookups are still running. That predates this table,
// and those lookups read and note skips - they do not write the debt ledger.
async function driveBuildSteps(steps, callInputs, attemptState) {
  const openFile = recordFileOf(callInputs, attemptState);
  try {
    for (const { run } of steps) {
      const pending = run(callInputs, attemptState);
      if (pending) await pending;
      if (hasCreations(attemptState)) require('./creation-record.js').keepCreations(callInputs, attemptState, openFile);
    }
  } catch (err) {
    settleHaltDebts(err, attemptState.owed);
    // A run that stopped sends nothing for it. A managed attempt can still have its window open, and counts every write that leaves in it as possibly its own
    // (managed-bindings.js noteAttemptDispatch): one that was refused would then no longer be proven to have changed nothing, and the next build could not go on by itself.
    if (hasCreations(attemptState)) require('./creation-record.js').keepCreations(callInputs, attemptState, openFile);
    if (attemptState.refusedEdits && attemptState.refusedEdits.length) await require('../../features/tables/new-metadata-lag.js').dropRefusedEdits(callInputs.provision, attemptState.refusedEdits);
    throw err;
  } finally {
    // A write the session sends once the steps are over is not judged by what this build made.
    if (attemptState.endRefusals) attemptState.endRefusals();
  }
}

// 1. Solution (idempotent; header-less provisioning client).
function solutionStep(callInputs, attemptState) {
  const { sdk, provision, has } = callInputs;
  const { sol, runner } = attemptState;
  // The provisioner is the host's (engine/ports/writer.js WRITER_DEFAULTS provisioning), read only when the step does work.
  // Taken by name: `provisioning` is a defaults group, not an SDK handle, and the SDK surface scan (sdk-surface-contract.test.js)
  // reads any `*provision*.method(` receiver as one. The supplier is a bare function, so no receiver is lost.
  if (!has('solution')) return undefined;
  const { provisionSolution } = callInputs.defaults.provisioning;
  // The id is for the account of the app's first build (state/first-build-tables.js).
  return provisionSolution({ sdk, provision, runner, solution: sol, identified: (id) => { attemptState.solutionId = id; } });
}

// The solution's version (solution.version), set after the solution exists and only when it differs: an equal version is one read.
function solutionVersionStep(callInputs, attemptState) {
  const { has } = callInputs;
  const { sol, runner, result, configurationRun } = attemptState;
  if (configurationRun && has('solution') && sol && sol.version !== undefined) {
    return runner.run('solution', `solution version ${sol.uniqueName}`, async () => {
      const step = await configurationRun.apply('solution');
      result.configurationVersion = step.outcome;
      configurationRun.throwIfIncomplete(step);
    });
  }
  return undefined;
}

// The tables this build created and the caller's retry of a read a fresh table lags, read from the options here, after the solution
// steps and before the data model, where they always were.
function freshTableReadsStep(callInputs, attemptState) {
  const { opts } = callInputs;
  // The tables this BUILD created: the caller's set when it retries the whole build (build-model-app.js), so an attempt that finds a table an earlier one created still knows it is that build's; else this run's own.
  attemptState.createdTables = opts.createdTables instanceof Set ? opts.createdTables : new Set();
  // #796: a READ of a table this invocation created can meet the table's metadata-cache lag for a while after the create, e.g.
  //   HTTP 400 {"error":{"code":"0x80041102","message":"The entity with a name = 'contoso_task' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075"}}
  // Such a read's failure is marked with its table (markFreshTable) and the read is made again WHERE IT FAILED, through the caller's
  // `retryFreshRead(err, table)` (build-model-app.js), which waits and answers true while the invocation's one retry allowance lasts
  // (the same count, and backoff, as the whole-build retry), and false once it is spent. Only the read is repeated: re-running the whole
  // build instead would resend every save and publish this attempt had already made. A table the build did not create keeps the failure
  // final (its answer is not lag), and so does an answer naming another table, or any other code (retry-policy.js isFreshTableLag
  // decides, by table). With no `retryFreshRead` (a caller that runs one attempt) the marked failure is thrown as it is.
  attemptState.retryFreshRead = typeof opts.retryFreshRead === 'function' ? opts.retryFreshRead : null;
  // A WRITE the service refuses because it does not know yet what this build made is sent again (features/tables/new-metadata-lag.js writeLater, loaded once a write of it was answered 400).
  if (callInputs.apply) {
    const { createdTables, refusedEdits } = Object.assign(attemptState, { refusedEdits: [] });
    const later = (answer, verb, args, send, copyOf) => require('../../features/tables/new-metadata-lag.js').writeLater(answer, verb, args, send, { createdTables, refusedEdits, copyOf, warn: opts.warn, rules: LAG_RULES, takeLag: () => takePorts('freshTableReadsStep', callInputs.ports, { lag: ['now', 'sleep', 'random'] }).lag });
    const slots = [callInputs.sdk, callInputs.provision].map((session) => session && session[REFUSED_WRITES]).filter(Boolean);
    const retry = { later, answered: (sent) => noteAnswer(createdTables, sent), hasNewMetadata: () => createdTables.size > 0 || columnsMade(createdTables).size > 0 };
    for (const slot of slots) slot.retry = retry;
    // What this attempt sends for its forms, kept on its own sessions while its steps run, for the verify that follows; an option that is there only then.
    const formWrites = Object.hasOwn(opts, 'formWrites') ? opts.formWrites : null;
    if (formWrites) for (const slot of slots) slot.formWrites = formWrites;
    attemptState.endRefusals = () => {
      for (const slot of slots) {
        if (slot.retry === retry) slot.retry = null;
        if (formWrites && slot.formWrites === formWrites) slot.formWrites = null;
      }
    };
  }
  return undefined;
}

// 2. Data model - idempotent. Discover existing tables/columns/relationships via the SDK (find*/fetch*), then create only what's missing.
function dataModelStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('data-model')) return dataModelPhase(callInputs, attemptState);
  return undefined;
}

// The field security profiles, after the columns are secured and before any sample data (provisionFieldSecurityProfiles).
function fieldSecurityProfilesStep(callInputs, attemptState) {
  const { spec, opts, provision, has } = callInputs;
  const { runner, result, fieldSecurityIds } = attemptState;
  if (has('data-model')) return provisionFieldSecurityProfiles({ runner, spec, provision, creates: opts.creates, result, ids: fieldSecurityIds, deferAssignments: !has('security') });
  return undefined;
}

// The configuration kinds, after the tables they name exist: environment variable definitions then values (parents first), connection
// references, Custom APIs, duplicate rules. What the step confirmed is recorded BEFORE it can halt; an unknown outcome stops it, never retried.
function configurationStep(callInputs, attemptState) {
  const { spec, has } = callInputs;
  const { configurationRun } = attemptState;
  if (configurationRun && has('data-model') && hasConfigurationDefinitions(spec)) return configurationPhase(callInputs, attemptState);
  return undefined;
}

// The entity-set resolver over what data-model left (or the empty model when data-model did not run): a statement, run whether or not
// data-model is selected.
function entitySetsStep(callInputs, attemptState) {
  const { spec, provision } = callInputs;

  // entity-set resolver: fresh tables cached above; existing ones via fetchEntityMetadata.
  attemptState.entitySetFor = makeEntitySetResolver({ spec, entities: attemptState.dataModel.entities, provision });
  return undefined;
}

// 3. Sample data (opt-in).
function sampleDataStep(callInputs, attemptState) {
  const { sampleData, has } = callInputs;
  if (has('sample-data') && sampleData) return sampleDataPhase(callInputs, attemptState);
  return undefined;
}

// 3b. Web resources (opt-in via spec.webResources).
function webResourcesStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('web-resources')) return webResourcesPhase(callInputs, attemptState);
  return undefined;
}

// The spec the forms phase orders main forms by (formOrderSpecOf: the spec without its declared forms), projected here, after
// web-resources and before the views, where it always was.
function formOrderSpecStep(callInputs, attemptState) {
  const { spec } = callInputs;
  attemptState.orderSpec = formOrderSpecOf(spec);
  return undefined;
}

// 3z. The recovery of undeclared views and charts a stable build changed, before any view or chart of this spec is planned.
function recoverUndeclaredStep(callInputs, attemptState) {
  const { has } = callInputs;
  const { stable } = attemptState;
  if (stable && stable.recoverUndeclared && (has('views') || has('charts'))) return recoverUndeclaredViewsAndCharts(callInputs, attemptState);
  return undefined;
}

// 4. Views.
function viewsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('views')) return viewsPhase(callInputs, attemptState);
  return undefined;
}

// 4a. Quick Find.
function quickFindStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('views')) return quickFindPhase(callInputs, attemptState);
  return undefined;
}

// The default views' enrichment.
function defaultViewEnrichmentStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('views')) return defaultViewEnrichmentPhase(callInputs, attemptState);
  return undefined;
}

function chartsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('charts')) return chartsPhase(callInputs, attemptState);
  return undefined;
}

function formsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('forms')) return formsPhase(callInputs, attemptState);
  return undefined;
}

function businessRulesStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('business-rules')) return businessRulesPhase(callInputs, attemptState);
  return undefined;
}

function businessProcessFlowsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('business-process-flows')) return businessProcessFlowsPhase(callInputs, attemptState);
  return undefined;
}

function commandsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('commands')) return commandsPhase(callInputs, attemptState);
  return undefined;
}

function dashboardsStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('dashboards')) return dashboardsPhase(callInputs, attemptState);
  return undefined;
}

function appShellStep(callInputs, attemptState) {
  const { has } = callInputs;
  if (has('app-shell')) return appShellPhase(callInputs, attemptState);
  return undefined;
}

// 7b. Pages, when the phase is enabled AND there is page work to do (see pagesPhase); appWasExisting and createAppWithPages are what
// the app-shell step left, read here.
function pagesStep(callInputs, attemptState) {
  const { spec, has } = callInputs;
  const { runner, appWasExisting, createAppWithPages } = attemptState;
  if (has('pages') && ((spec.pages || []).length || appWasExisting || createAppWithPages)) {
    return pagesPhase(callInputs, attemptState);
  } else if (has('pages')) {
    // The pages phase was selected but the block above did not open: a FRESH app with a page-less
    // spec has nothing to build and no pre-existing pages to remove, and its sitemap was already
    // written by the app-shell create path. planFor still budgeted the finalize step (it cannot see
    // that the app is fresh), so consume the slot here rather than leaving the run one short of its
    // advertised total.
    runner.skip('pages', 'finalize sitemap (genpage subareas) (fresh page-less app \u2014 sitemap written on create)');
  }
  return undefined;
}

// 7b-ii. Modern ("new look") shell - opt-in via `app.newLook` (see appNewLookPhase).
function appNewLookStep(callInputs, attemptState) {
  const { spec, has } = callInputs;
  const { result } = attemptState;
  if (has('app-shell') && spec.app && spec.app.newLook === true && result.created.app) return appNewLookPhase(callInputs, attemptState);
  return undefined;
}

// 7b-iii. Wave 2 header + navigation refresh - stated via `app.headerNavigationRefresh` (see appHeaderNavigationRefreshPhase).
function appHeaderNavigationRefreshStep(callInputs, attemptState) {
  const { spec, has } = callInputs;
  const { result } = attemptState;
  if (has('app-shell') && spec.app && typeof spec.app.headerNavigationRefresh === 'boolean' && result.created.app) return appHeaderNavigationRefreshPhase(callInputs, attemptState);
  return undefined;
}

function aiFeaturesStep(callInputs, attemptState) {
  const { spec, has } = callInputs;
  if (has('ai-features') && specOptsIntoAi(spec)) return aiFeaturesPhase(callInputs, attemptState);
  return undefined;
}

function securityStep(callInputs, attemptState) {
  if (callInputs.has('security')) return securityPhase(callInputs, attemptState);
  return undefined;
}

// 8. Publish, on the decision made before the first step (publishInPhase8), the one every deferred publish was owed to.
function publishStep(callInputs, attemptState) {
  const { publishInPhase8 } = attemptState;
  if (publishInPhase8) return publishPhase(callInputs, attemptState);
  return undefined;
}

module.exports = { BUILD_STEPS, driveBuildSteps, sendCreationRecord };
