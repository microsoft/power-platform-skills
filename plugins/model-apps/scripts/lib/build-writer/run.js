'use strict';
// One attempt's phases: the prologue, the run's shared state, the steps, and what is settled after them.
// Moved from lib/sdk-build.js unchanged.

// The pages lock: two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot
// lease's exclusive create-and-reclaim and reclaimed only from a build that is provably gone; and the build lease an apply holds outside it
// (lib/app-operation-lease.js).
const { applyWorkspaceOf } = require('../app-operation-lease.js');
const { PHASES } = require('../stages.js');
const { createAttemptState } = require('../attempt-state.js');
const { bindingReads } = require('../page-binding-targets.js');
const { isMainForm, declaredMainForms, listedMainForms, ordersByHand, plannedMainFormSequence } = require('../form-order.js');
const { makeRunner, runBestEffort, requireSuccessfulPush, reportPartialPush, checkLocalizedLabelLanguages } = require('../entity-provision.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const {
  formFieldLogicals,
  firstSectionRowsPointer,
  findFieldCellPointer,
  findFieldCellLocation,
  findSectionLocation,
  declaredSectionByField,
  notesSectionIntent,
  firstColumnSectionsPointer,
  rowsFromCells,
} = require('../../../engine/features/forms/artifact-intent.js');
const { requirePagesPhaseForEmbeds } = require('../form-page-embeds.js');
const { isEngineHostSection } = require('../form-container-match.js');
const { rowOccupancy } = require('../form-occupancy.js');
const { TIMELINE_CONTROL_ID, FULL_BUILD, timelineInSection, controlIdTaken, timelineRepairPlan, timelineRefusal } = require('../form-timeline.js');
const {
  AI_APP_SETTING,
  resolveAiFlags,
  encodeAiFlags,
  rebucketPendingPublish,
  featureWantValue,
  sameSettingValue,
  proofBudget,
} = require('../../../engine/contract/ai-app-settings.js');
const { resolveAppModuleId, proveAppOverride } = require('../ai-app-settings.js');
const { odataLit } = require('../odata.js');
const { resolveMainForms } = require('../app-components.js');
const { noteAppPublishLock } = require('../app-publication-policy.js');
const { hasUnsyncedEdits } = require('../../../engine/support/unsynced-edits.js');
const { ensureSolutionComponent } = require('../../../engine/features/solution/membership.js');
const { openUnconfirmedWebResources } = require('../web-resource-records.js');
const { RETRY, refusal } = require('../retry-policy.js');
const { describeWithheld } = require('../publication-barrier.js');
const { createFeatureSettlement, refusal: featureRefusal, approvalKey } = require('../../../engine/contract/declared-reconcile.js');
const { declaredViewKey, planViewReconcile, applyViewReconcile } = require('../../../engine/features/views/reconcile.js');
const { attemptProvenUnsent } = require('../managed-bindings.js');
const { createCommandStateRun } = require('../command-state-run.js');
// The configuration kinds (environment variables, connection references, Custom APIs, duplicate rules) and the solution's version:
// the helper plans, applies and reads them back; the runtime closes over what only the build has (its create port, BuildHalt and
// retry policy, the --authorize keys) so this file calls three methods and keeps no configuration state of its own.
const { usesConfiguration } = require('../../../engine/contract/configuration-artifacts.js');
const { createConfigurationRuntime, sweepPendingConfiguration } = require('../configuration-build.js');
const { dashboardKey: declaredDashboardKey } = require('../dashboard-reconcile.js');
const { readSystemFormRootPresence } = require('../../../engine/features/forms/systemform-published.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../../engine/contract/solution-component-types.js');
const { resolveExistingFormId, normalizeFormId } = require('../../../engine/features/forms/form-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../../engine/contract/app-unique-name.js');
const { BuildHalt, NOTES_CLASS_ID, isDeclaredDashboardOn } = require('./common.js');
const { preflightViewLabels, viewReconcileEdits } = require('./view-defs.js');
const {
  checkEmbedsPhaseInPlan,
  checkNavigationBeforeWriting,
  checkNavigationInPlan,
  checkPageBindingsBeforeWriting,
  checkPageBindingsInPlan,
} = require('./page-checks.js');
const { authorizedFormRemovalEntry } = require('./sitemap-fence.js');
const { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun } = require('./command-states.js');
const { annotateLivePlan, planFor, previewItemsForPlan } = require('./plan.js');
const { BUILD_STEPS, driveBuildSteps } = require('./steps.js');
const { createCallInputs } = require('./call-inputs.js');
const { setupFeatureState } = require('./run-feature-state.js');
const { setupFormRetirement } = require('./run-form-retirement.js');
const { setupPublishAndApp } = require('./run-publish-app.js');
const { setupNotes } = require('./run-notes.js');
const { setupFormGrids } = require('./run-form-grids.js');
const { setupFormFields } = require('./run-form-fields.js');
const { setupFormTopology } = require('./run-form-topology.js');

// One workflow row read by its EXACT id, through the plugin's client (the one every state change of a declared workflow goes through):
//   GET <envUrl>/api/data/v9.2/workflows(<id>)?$select=workflowid
//   200 { "@odata.etag": "W/\"1234567\"", "workflowid": "11111111-1111-4111-8111-111111111111" }
//   404 { "error": { "code": "0x80040217", "message": "workflow With Id = 11111111-… Does Not Exist" } }
// A workflow has one layer (no saved and published pair, as a systemform has), so this answer is the whole word on whether the row
// exists. The client answers a non-2xx as a response ({ status, headers, body }, the body text or parsed JSON) and throws only when
// no answer came. Only the documented "Does Not Exist" proves the row absent; a 404 without that code, a 401 or 403, a throttle, a
// body that names another row, or a thrown error proves nothing either way.
// Answers { state: 'present', id } | { state: 'absent', id } | { state: 'unreadable', id, why, status? }.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/workflow
async function readWorkflowRowPresence(provision, instanceUrl, id) {
  const client = provision && provision.dataverse && provision.dataverse.httpClient;
  if (!client || typeof client.get !== 'function' || !instanceUrl) return { state: 'unreadable', id, why: 'no client to read the workflow row by its id' };
  let response;
  try {
    response = await client.get(`${String(instanceUrl).replace(/\/+$/, '')}/api/data/v9.2/workflows(${id})?$select=workflowid`);
  } catch (error) {
    return { state: 'unreadable', id, why: (error && error.message) || String(error) };
  }
  const status = response && response.status;
  let body = response && response.body;
  if (typeof body === 'string') {
    try { body = body ? JSON.parse(body) : null; } catch { body = null; }
  }
  const answered = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : undefined;
  if (status === 404 && answered && answered.code === '0x80040217') return { state: 'absent', id };
  if (status >= 200 && status < 300 && body && typeof body === 'object' && String(body.workflowid || '').replace(/[{}]/g, '').toLowerCase() === id) return { state: 'present', id };
  return { state: 'unreadable', id, status, why: `HTTP ${status}${answered && typeof answered.message === 'string' ? `: ${answered.message}` : ' with no row the build can read'}` };
}

async function runSdkBuildPhases(spec, opts, owed, ops, bound) {
  const run = { spec, opts, owed, ops, bound };
  const callInputs = createCallInputs(spec, opts, bound, owed.barrier);
  const { sdk, apply, sampleData, publish, emit, provision, phases, has, concurrency } = callInputs;
  run.concurrency = concurrency;
  run.has = has;
  run.provision = provision;
  run.publish = publish;
  const plan = planFor(spec, { sampleData, publish, phases });

  if (!apply) {
    // #559: resolve create-vs-reuse against the live environment before printing the plan. Opt out
    // with `livePlan: false` for an offline/spec-only listing (the old behaviour). Probing is
    // skipped silently when the caller supplied no reader — a dry run must still work without one.
    const canProbe = opts.livePlan !== false && provision && typeof provision.queryRecords === 'function';
    if (canProbe) {
      try {
        await annotateLivePlan(plan, { spec, provision, warn: opts.warn });
      } catch (err) {
        // The plan itself is still worth printing; say the states are missing rather than implying
        // every item is a create.
        emit({ phase: 'plan', status: 'warn', label: `live plan unavailable (${(err && err.message) || err}) — showing the spec-derived plan only`, n: 0, total: plan.length });
      }
    }
    const appSeen = { reuse: true, create: false }[(plan.find((p) => p.key && p.key.kind === 'app') || {}).state]; if (has('app-shell')) checkNavigationInPlan(plan, spec, { phases, changedOnly: opts.changedOnly, warn: opts.warn }); // read before the check can mark the app line
    // A spec that embeds pages on forms, run with the forms phase but not the pages phase, is refused by the apply before anything is written
    // (requirePagesPhaseForEmbeds). The dry run says so on a line of its own after the forms, marked as checkNavigationInPlan marks a refused app.
    checkEmbedsPhaseInPlan(plan, spec, phases);
    // What the environment has for the names the pages' bindings state (checkPageBindingsInPlan): it reads, so it is a part of the live plan and is left out of one that is asked not to read the environment.
    if (canProbe && has('pages')) {
      try {
        await checkPageBindingsInPlan(plan, spec, { provision, phases, changedOnly: opts.changedOnly, warn: opts.warn });
      } catch (err) {
        if (typeof opts.warn === 'function') opts.warn(`could not check the bindings of the pages against this environment (${(err && err.message) || err})`);
      }
    }
    // "exact" takes the other Main forms of each listed table out of an app that exists (op-diff.js 'app-main-forms-removal'), which an apply
    // refuses without --allow-destructive; the dry run lists it per table first, with the app publication that makes it live. Whether the app
    // exists is what the live plan read for the app step: an app it found absent is new and loses nothing; one it found, or did not probe, is listed as a removal.
    if (has('app-shell')) {
      const appItem = plan.find((p) => p.key && p.key.kind === 'app');
      const appIsNew = !!appItem && appItem.state === 'create';
      for (const op of require('../../../engine/features/app/op-diff.js').exactMainFormsRemovals(spec)) {
        plan.push({
          phase: 'app-shell',
          label: appIsNew
            ? `${op.label} (exact): the app is new, so no Main form is taken out`
            : `${op.label} (exact): ${op.detail}${appItem && appItem.state === 'reuse' ? '' : ', if the app exists'} — needs --allow-destructive`,
          op: op.kind,
          destructive: !appIsNew,
          description: op.detail,
          publication: { kind: 'app', app: appUniqueName(spec) },
        });
      }
    }
    plan.forEach((p, i) => emit({ phase: p.phase, status: p.state === 'reuse' ? 'skip' : 'skip', label: p.label, state: p.state, stateWhy: p.stateWhy, n: i + 1, total: plan.length }));
    // --preview-push: what a push of each planned artifact would do, read-only (lib/push-preview.js). Only on a
    // live plan — it names the artifacts the probe found — and only when asked: a dry run without it loads
    // neither module and sends nothing more.
    let preview;
    if (opts.previewPush === true && canProbe) {
      const { runPushPreview, previewItemsFromPlan } = require('../push-preview.js');
      const { findingOf } = require('../../../engine/support/readonly-operations.js');
      // A preview failure never fails the dry run: it is reported, and the plan stands. It is reported by its code,
      // HTTP status and fixed words only — a service's or the SDK's own text can quote a record value.
      try {
        const items = previewItemsForPlan(plan, spec, previewItemsFromPlan);
        preview = await runPushPreview({ env: opts.env, httpClient: opts.httpClient, items,
          solutionUniqueName: spec.solution && spec.solution.uniqueName, languageCode: opts.preResolvedLanguageCode || opts.languageCode });
      } catch (err) {
        preview = { ok: false, allEvaluated: false, error: findingOf(err, 'PREVIEW_FAILED') };
      }
    }
    const commandStatePlan = await planCommandStatesForDryRun(spec, opts, provision, has), appExists = await appExistsForDryRun(appSeen, { spec, provision, ask: opts.probeAppExistence === true && canProbe && !has('app-shell') });
    return Object.defineProperty({ // appExists is for the closing line only, never printed with the result
      ok: true,
      dryRun: true,
      livePlan: canProbe,
      plan: plan.map((p) => (p.state ? `${p.label} [${p.state}]` : p.label)),
      planItems: plan.map((p) => ({ phase: p.phase, label: p.label, ...(p.state ? { state: p.state } : {}), ...(p.stateWhy ? { stateWhy: p.stateWhy } : {}), ...(p.wouldHalt ? { wouldHalt: true } : {}),
        ...(p.op ? { op: p.op, destructive: p.destructive, description: p.description, publication: p.publication } : {}) })),
      ...(preview ? { pushPreview: preview } : {}),
      ...(commandStatePlan ? { commandStatePlan } : {}),
    }, 'appExists', { value: appExists, enumerable: false });
  }

  // commandStates: a partial apply, an apply without --publish, or one with keyed commands[] is refused here, before anything is read or written.
  // Exactly --stage data leaves the rows alone (no read, no approval) and says so.
  const commandStateModeOfRun = commandStateModeOf(spec, opts);
  if (commandStateModeOfRun.mode === 'error') {
    throw new BuildHalt(`${commandStateModeOfRun.code}: ${commandStateModeOfRun.message}`, { phase: 'preflight', code: commandStateModeOfRun.code, recoverable: false, retry: RETRY.NEVER });
  }
  if (commandStateModeOfRun.mode === 'data-stage' && typeof opts.warn === 'function') {
    opts.warn('commandStates: not applied by --stage data (no command row is read or written); a full build with --publish applies them');
  }

  // Capture the attempt's checkpoint before best-effort preflight reads can swallow a refused throttle wait as unchecked metadata. The same runner then stops before any mutation, without counting refusals from earlier attempts.
  const runner = makeRunner({ emit, total: plan.length, throttle: opts.throttle });
  run.runner = runner;
  // A navigation Dataverse will refuse stops the build here, before anything is written, rather than at the app step
  // after the solution, tables, columns, views and forms have been (app-navigation.js). Only a run that has the app step.
  // A spec that embeds pages on forms, run with the forms phase but not the pages phase, would save every form and end without one embed it asks for
  // (the embed step runs in the pages phase): refused here, before anything is written (form-page-embeds.js requirePagesPhaseForEmbeds).
  requirePagesPhaseForEmbeds(spec, phases);
  if (has('app-shell')) await checkNavigationBeforeWriting(spec, { provision, phases, changedOnly: opts.changedOnly, warn: opts.warn });
  // A binding whose connection reference is another connector's stops the build here too, before anything is written, for the same reason (checkPageBindingsBeforeWriting). What it reads is kept for
  // the attempt (bindingReads): the pages phase judges a navigation target it finds it has to make by the same reads, and reads only a name this check did not.
  const bindingReadsOfAttempt = bindingReads();
  await checkPageBindingsBeforeWriting(spec, { provision, phases, changedOnly: opts.changedOnly, warn: opts.warn, seen: bindingReadsOfAttempt });
  // A localized label in a language the organization has not provisioned stops the build here too, before the solution phase can create
  // the publisher and the solution, rather than at the data-model phase after them. Same check, halt and fail-soft policy as there
  // (entity-provision.js checkLocalizedLabelLanguages); the data-model phase is told it ran (localizedLabelsChecked), so the list is read once.
  // Only a run with the data-model phase: the labels are its to write.
  const checkLabelLanguagesEarly = has('data-model');
  if (checkLabelLanguagesEarly) await checkLocalizedLabelLanguages(spec, opts.provisionedLanguages);
  runner.stopIfRefused('preflight');
  setupFeatureState(run);
  const { createdFormsThisRun, result, featureIncomplete, settledPublishes, managedArtifacts, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, settleFeatureResult, sol, bindingGroups, managedStop, unconfirmedRetirements } = run;
  if (bindingGroups && bindingGroups.store) {
    const store = bindingGroups.store;
    const declaredOn = new Set((spec.dashboards || []).filter(isDeclaredDashboardOn).map(declaredDashboardKey));
    const settledHere = has('dashboards') ? declaredOn : new Set();
    const client = provision && provision.dataverse;
    // A removed declaration's group that may be retired: no attempt (journal empty or not, it is never retired here), bound
    // to a root, and with an owed, definitely-unsent dashboard publish or none to settle.
    const retirable = (unit) => {
      if (!unit || unit.invalid || unit.attempt || unit.family !== 'dashboard' || declaredOn.has(unit.key)) return false;
      const group = unit.group;
      if (!group || !group.root || !group.root.id) return false;
      const pub = group.publication;
      return !pub || pub.state === 'not-needed' || pub.state === 'confirmed'
        || (pub.state === 'owed' && pub.dispatchToken === null && !!pub.scope && pub.scope.type === 'dashboard');
    };
    // The order is the proof's, and every step is here and nowhere else: (1) observeRetirement, which rereads the store
    // file and fingerprints the group as it is now; (2) the fresh reads of both layers; (3) retireAbsentGroup with that
    // observation. A managed write that lands on the group between (1) and (3) (another invocation that settled its
    // publish against a live layer, prepared a change, committed) makes the store refuse the retirement instead of
    // retiring on a proof about an older state. An observation taken after the reads proves nothing (the row may have come
    // back between the read and it), so a refusal is never retried here with a new one: the next build observes and
    // reads again. The generation and root retired are the ones the observation saw, taken from the reread store.
    //
    // A retirement this invocation cannot confirm ends the invocation, whatever state the group had before: the store
    // could not be observed, the observed group is no longer one this sweep may retire, or the store refused or failed the
    // retirement. Each of those can mean another invocation moved the key after this one read the store (a new owed
    // generation, a pending attempt, a carried publish marked dispatching, a fresh create under another root), and a store
    // error after the file was replaced leaves the durable result unknown. This invocation cannot know which, and every
    // later step reads the store as it cached it, so no later step can be trusted to hold that key: a plain dashboard of
    // its name could create or reuse one beside the other invocation's, and an app write or publish could admit it. So
    // the dashboard is quarantined (a block this invocation already holds is never cleared), the key is noted in
    // `unconfirmedRetirements`, and once the form sweep below has run the build stops before its first service write
    // (haltOnUnconfirmedRetirements). Nothing is retried with a new observation: the next invocation observes, reads and
    // retires (or proceeds) from the store file as it is then.
    const unconfirmed = (key, ids, why) => {
      const roots = [...new Set(ids.filter(Boolean).map((id) => String(id).toLowerCase()))];
      owed.barrier.quarantine(roots.map((id) => ({ type: 'dashboard', id })), roots, `managed dashboard "${key}" (its retirement could not be confirmed: ${why}; this invocation stops before any write, and the next invocation rereads the durable result)`);
      unconfirmedRetirements.push({ family: 'dashboard', key, why });
      if (typeof opts.warn === 'function') {
        opts.warn(`declared dashboard "${key}": its retirement could not be confirmed (${why}); this build stops before writing anything, and the next build reads it again.`);
      }
      return false;
    };
    const failure = (err) => `${(err && err.code) || 'error'}: ${String((err && err.message) || err)}`;
    const retireIfAbsent = async (selected) => {
      const { key } = selected;
      const selectedRoot = selected.group.root.id;
      let observation;
      try {
        ({ observation } = store.observeRetirement({ family: 'dashboard', key }));
      } catch (err) {
        return unconfirmed(key, [selectedRoot], `the binding store could not be observed (${failure(err)})`);
      }
      const unit = store.snapshot().units().find((u) => u.family === 'dashboard' && u.key === key);
      if (!retirable(unit)) {
        return unconfirmed(key, [selectedRoot, unit && unit.group && unit.group.root && unit.group.root.id], 'the binding store changed before its dashboard was read');
      }
      const { generation, publication } = unit.group;
      const rootId = unit.group.root.id;
      let presence;
      try {
        presence = await readSystemFormRootPresence(client, rootId);
      } catch {
        return false; // not proved absent: the group and its fence stay
      }
      if (presence !== 'absent') return false;
      try {
        store.retireAbsentGroup({ family: 'dashboard', key, generation, rootId, observation, evidence: { kind: 'root-absent', rootId, saved: 'not-found', published: 'not-found' } });
      } catch (err) {
        // The store refused (it changed since the observation, another generation or root, a publish that may have been
        // sent) or its write failed: whether the group is retired is not confirmed here, and the store as cached is not
        // what the file holds now.
        return unconfirmed(key, [selectedRoot, rootId], `its dashboard ${rootId} read as gone from both layers, but the binding store did not confirm the retirement (${failure(err)})`);
      }
      if (typeof opts.warn === 'function') {
        opts.warn(`declared dashboard "${key}": managed-dashboard-retired — its dashboard ${rootId} is gone from both the saved and the published layer, and the spec no longer declares it, so its managed record was retired${publication && publication.state === 'owed' ? ' with its unpublished change, which was never published' : ''}. Nothing was sent for it; a dashboard declared under this key again is a new one.`);
      }
      return true;
    };
    // Nothing is read when the store holds no retirable group, so every other build sends what it always sent.
    if (client) {
      for (const unit of store.snapshot().units().filter(retirable)) await retireIfAbsent(unit);
    }
    for (const unit of store.snapshot().units()) {
      const pub = unit.group && unit.group.publication;
      if (unit.invalid || unit.attempt || unit.family !== 'dashboard' || settledHere.has(unit.key)) continue;
      if (!pub || pub.state !== 'owed' || !pub.scope || pub.scope.type !== 'dashboard') continue;
      const why = has('dashboards') ? 'this spec does not declare it' : 'this run does not run the dashboards phase';
      owed.barrier.quarantine([pub.scope], [pub.scope.id], `managed dashboard "${unit.key}" (its last change is saved and its publish is owed, and ${why}; declare it with reconcile: "declared" and run the dashboards phase to publish it through its proof, or, if it was deleted, remove its declaration: a build that reads it gone from both layers retires it)`);
    }
  }
  setupFormRetirement(run);
  const { stableCtx, retireAbsentRemovedForms, managedTables, tablePublication } = run;
  if (managedTables) await retireAbsentRemovedForms();
  // haltOnUnconfirmedRetirements: a dashboard or form retirement the sweeps above could not confirm ends this invocation
  // here. Both sweeps run before the first service write of the attempt (everything above only reads), so this attempt
  // has sent nothing: no plain dashboard or form, no app shell, no publish, no page. One finding per key, incomplete
  // (managed-not-settled, never retried automatically); the next invocation observes the store file afresh and retires
  // the group or proceeds as it then shows.
  //
  // `stopsServiceWrites` (not enumerable, like `findings`) tells the CLI that nothing may be sent after this halt either.
  // Its final cleanup would otherwise publish what an EARLIER attempt of the same run saved and deferred, and set a name
  // column length that attempt owed (build-model-app.js: settleOwedPublishes, settleOwedLengths): the store this run read
  // can no longer be trusted, so the invocation ends here and the CLI says what that earlier attempt left instead.
  if (unconfirmedRetirements.length) {
    const keys = unconfirmedRetirements.map(({ family, key }) => `${family} "${key}"`).join(', ');
    const halt = managedStop('preflight', `retirement of ${keys}`, 'managed-not-settled', {
      cause: refusal(`the retirement of ${keys} could not be confirmed; the build stopped before writing anything, and the next build reads it again`, { code: 'managed-not-settled' }),
      findings: unconfirmedRetirements.map(({ family, key, why }) => ({
        key,
        label: `declared ${family} "${key}"`,
        code: 'managed-not-settled',
        message: `managed ${family} "${key}" (its retirement could not be confirmed: ${why}); the build stopped before writing anything, and the next build reads it again`,
      })),
    });
    Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
    throw halt;
  }
  const storedUncertain = managedTables ? managedTables.routeStored() : null, pubRecovery = storedUncertain && PHASES.slice(PHASES.indexOf('views')).some(has) ? await require('../view-publication-recovery.js').visit({ store: bindingGroups.store, barrier: owed.barrier, client: provision.dataverse, units: storedUncertain, publisher: managedTables }) : null;
  run.pubRecovery = pubRecovery;
  const isRouted = (logical) => !!managedTables && managedTables.routed(logical);
  run.isRouted = isRouted;
  const settleStableResult = run.stable
    ? createFeatureSettlement({ barrier: owed.barrier, markIncomplete: featureIncomplete, settled: settledPublishes, recordBinding: run.stable.recordBinding })
    : settleFeatureResult;
  // A stable lookup stops (create-completion-required, create-identity-*) before any read when the workspace copy at the id holds an
  // edit the server has not seen, or an earlier attempt must be completed first (lib/creates-local.js assertCleanContinuation). That
  // stop is the item's refusal, reported under its code like every other plan refusal: nothing was fetched over, written or sent.
  const planStable = async (key, plan) => {
    try {
      return await plan();
    } catch (err) {
      // Only a stop certified as made before anything was written or sent (creates-port.js markPreSend) is the item's refusal;
      // anything else propagates. Never inferred from the code: a code says what went wrong, not when.
      const code = run.stable && err && err.preSend === true ? (typeof err.code === 'string' && err.code ? err.code : 'creation-refused') : null;
      if (!code) throw err;
      return { key, intent: null, viewId: null, chartId: null, action: null, changed: [], operations: [], refused: [featureRefusal(key, code, String(err.message || code))], unknown: [] };
    }
  };
  // The configuration kinds' runtime (lib/configuration-build.js), or null for a spec that uses none of them; built before the first write. An engine body
  // (`ops` given) first takes its lease's carried view and write scope once, used or not (carriedConfiguration; null on a plain lease); today's call is exact.
  let cv, scope; if (ops !== undefined) { const { carriedConfiguration } = require('../configuration-build.js'); ({ view: cv, scope } = carriedConfiguration(bound, ops)); }
  const configurationRun = usesConfiguration(spec) ? (ops === undefined ? createConfigurationRuntime({ spec, sdk, provision, opts: run.configurationOpts, appUniqueName: appUniqueName(spec) }) : createConfigurationRuntime({ spec, sdk, provision, opts: run.configurationOpts, appUniqueName: appUniqueName(spec) }, cv, scope)) : null;
  // Protected configuration ("stable-v1") is checked whole and read-only before the first write (preflight; a no-op without the opt-in). The store's
  // debt is read first either way: an App Spec with no runtime still stops on an attempt an earlier build left unfinished (sweepPendingConfiguration),
  // on an engine body through its lease's view alone (none on a plain lease), never the options' hookup.
  if (configurationRun) await configurationRun.preflight();
  else sweepPendingConfiguration(spec, cv === undefined ? run.configurationOpts : { warn: opts.warn, protectedConfiguration: cv });
  // commandStates (lib/command-state-run.js), before the first write too: every declared row read and judged and every approval present, or
  // the build stops having written nothing. Only a full apply with --publish gets here with a run (commandStateModeOf, above).
  const commandStateRun = commandStateModeOfRun.mode === 'apply'
    ? createCommandStateRun({ spec, transport: commandStateTransportFor(opts, provision), origin: opts.env, approvals: opts.commandStateApprovals, publish: true, observer: owed.commandStateObserver })
    : null;
  if (commandStateRun) await commandStateRun.preflight();
  // The web resources an earlier run of this build wrote and could not confirm were published (lib/web-resource-records.js), read at first use: the
  // spec's web resources and the generated app icon are written again by id when they are in it, and the page manifest is written again by its id where
  // its published copy is not what the run wants (kept where it is: persistPageManifest). One per run of the phases, so the
  // build's own re-run of a halt reads what the attempt before it recorded.
  const unconfirmedWebResources = openUnconfirmedWebResources({ workspaceDir: opts.workspaceDir, environment: opts.env, warn: opts.warn });

  // ADO 6691114: a view-filter label the environment already shows to be wrong stops the build here, before it
  // writes anything — in any apply that writes the solution or the data model, whether or not it also builds the
  // views, so the staged flow's data run fails first too — unless the spec carries a localized label, whose
  // creation no label-bearing read may precede (preflightViewLabels). The views phase checks again once the data
  // model exists (the final answer, with the values). A note both of them would make is made once.
  const warnedViewLabels = new Set();
  const sayViewLabel = (message) => {
    if (warnedViewLabels.has(message)) return;
    warnedViewLabels.add(message);
    if (typeof opts.warn === 'function') opts.warn(message);
  };
  let preflightResolved;
  if (has('solution') || has('data-model')) preflightResolved = await preflightViewLabels(spec, provision, sayViewLabel);
  setupPublishAndApp(run);
  const { solutionMembers, ensureInSolution, declaredWorkflowStop, settleManagedResult, publishInPhase8, oweTablePublish, publishReconciled, commitSettledPublishes, publishTablesBeforeApp, appWriters, appPublication } = run;
  setupNotes(run);
  const { incomplete, markIncomplete, declaresTheme, themeRunOf, ensureThemeApplied, savedOnTable, noteSaved, noteDescribed, noteUnchangedManagedView, viewAsksForTable, readFresh, planFresh, throwFreshLag, fieldSecurityIds } = run;
  setupFormGrids(run);
  const { createFormShell, addSubgrids, hasQuickView, wireFormEvents, fetchFormForWiring } = run;
  setupFormFields(run);
  const { applyFieldControlOptions, repairLookupCellLabelsOn, removeStrandedRows, departingSpan, applyFieldPositions } = run;
  setupFormTopology(run);
  const { reconcileFormTopology, resolveSectionPointer, sectionAt, reflowBreaksReservation, rowWidth, firstAppendRowThatFits, cellFollows, reportLayoutSkip } = run;

  // The span to WRITE for a cell landing in `liveSection`: the authored value when there is one,
  // else the compiled one, with `colspan` clamped to the LIVE grid. `undefined` means no opinion —
  // a span the author never declared is never written, so a maker's hand-widened cell survives.
  //
  // Clamped against the section the write actually lands in, NOT the one the compiler laid out. On
  // an existing form they can differ: an AUTO layout compiles a synthetic section of one column (two
  // once it holds more than six fields) while reconcile deliberately keeps the deployed geometry, so
  // the compiled clamp narrowed a maker's four-column cell. `rawSpan` is the authored value carried
  // past compilation for exactly this.
  // Used by BOTH the existing-cell route and the add route — the add route once used the compiled
  // span alone, so a newly added field landed narrow and was only widened by a second apply.
  const spanForLiveSection = (key, wantCell, rawSpan, liveSection) => {
    const raw = rawSpan && typeof rawSpan[key] === 'number' ? rawSpan[key] : undefined;
    const compiled = wantCell && wantCell[key];
    if (raw === undefined && compiled === undefined) return undefined;
    const value = raw === undefined ? compiled : raw;
    if (key !== 'colspan') return value; // only colspan is bounded by the grid
    return Math.min(value, Math.max(1, Math.min(4, Number(liveSection && liveSection.columns) || 1)));
  };

  // Write an authored `colspan`/`rowspan` onto a cell that is already on the form. Only a span the
  // author explicitly declared is sent, and only when the deployed value differs, so a rebuild that
  // changes nothing issues no writes.
  const convergeCellSpans = async (formId, form, location, wantCell, rawSpan) => {
    if (!location || !wantCell) return;
    const live = cellAt(form, location);
    if (!live) return;
    const liveSection = sectionAt(form, location.sectionPointer) || {};
    const patch = {};
    for (const key of ['colspan', 'rowspan']) {
      const want = spanForLiveSection(key, wantCell, rawSpan, liveSection);
      if (want === undefined) continue; // no opinion — never overwrite a maker's span
      const current = live[key] === undefined ? 1 : live[key];
      if (current !== want) patch[key] = want;
    }
    if (!Object.keys(patch).length) return;

    // A span change can require a REFLOW of its row, and a reflow by reading order cannot honour a
    // row-spanning cell's reservation. For example, on a maker form holding
    // `[A rowspan=2, B] / [spacer]`, widening `B` overflows the row, and `repackRowAt` splits it
    // by reading order — placing `B` in the row `A` reserves. Judged on the rows AS THEY WILL BE.
    const current = await provision.getArtifact('form', formId) || {};
    const sec = sectionAt(current, location.sectionPointer) || {};
    const rows = sec.rows || [];
    const field = (live.control && live.control.fieldName) || location.cellPointer;
    // A rowspan RAISED on a cell that other cells follow creates a reservation they must route
    // around: the next row's cells are displaced past the covered slot, so a full row beneath needs
    // more columns than its grid has — even when the patched row itself still fits, which the
    // overflow check below cannot see. The validator only allows an authored rowspan on the LAST
    // field of the spec's list, but the reconcile keeps a staying cell where the maker put it, so the
    // deployed order can differ. Only the rowspan is withheld; a colspan in the same patch proceeds.
    if (patch.rowspan !== undefined && patch.rowspan > (Number(live.rowspan) || 1)
      && cellFollows(rows, location.rowIndex, location.cellIndex)) {
      delete patch.rowspan;
      reportLayoutSkip(`form section at ${location.sectionPointer}: the rowspan on '${field}' was not applied — `
        + 'other cells follow it, and a row-spanning cell displaces the cells beneath it. Make it the last '
        + 'field of its section in the maker.');
      if (!Object.keys(patch).length) return;
    }
    const row = rows[location.rowIndex];
    const beforeCells = (row && row.cells) || [];
    const afterCells = beforeCells.map((c, i) => (i === location.cellIndex ? { ...c, ...patch } : c));
    const afterRows = rows.map((r, i) => (i === location.rowIndex ? { ...r, cells: afterCells } : r));
    const patchedCell = afterCells[location.cellIndex] || live;
    const occupiedUntil = location.rowIndex + Math.max(1, Number(patchedCell && patchedCell.rowspan) || 1) - 1;
    const paddedAfterRows = afterRows.slice();
    while (paddedAfterRows.length <= occupiedUntil) paddedAfterRows.push({ cells: [] });
    const occupancy = rowOccupancy(paddedAfterRows);
    const overflows = occupancy.slice(location.rowIndex, occupiedUntil + 1)
      .some((row) => row && row.used > (Number(sec.columns) || 1));
    const unsafe = reflowBreaksReservation(afterRows);
    if (overflows && unsafe) {
      if (rowWidth(afterCells) > rowWidth(beforeCells)) {
        // A WIDENING into an overflow: skipped whole, not half-applied. Applying it without the
        // reflow would leave an overflowing row — a shape `rowsFromCells` would never emit and
        // Dataverse renders unpredictably — which is worse than a form that does not match the spec.
        reportLayoutSkip(`form section at ${location.sectionPointer}: the span change on '${field}' was skipped — `
          + 'it would overflow the row, and re-flowing that row would move a cell into a row-spanning cell\'s '
          + 'reservation. Adjust the layout in the maker.');
        return;
      }
      // A narrowing inside a row that ALREADY overflowed is strictly an improvement, so it is
      // written — but the row is not re-flowed, for the same reason.
      await provision.updateElement('form', formId, location.cellPointer, patch);
      reportLayoutSkip(`form section at ${location.sectionPointer}: the span change on '${field}' was applied, `
        + 'but its row still overflows the grid and was NOT re-flowed — that would move a cell into a '
        + 'row-spanning cell\'s reservation. Adjust the layout in the maker.');
      return;
    }
    await provision.updateElement('form', formId, location.cellPointer, patch);
    // A WIDENED span can overflow the row it sits in: a 2-column section holding two colspan-1
    // cells becomes 2+1 = 3 columns of content the moment one is widened to 2. The create path
    // packs rows by WIDTH (`rowsFromCells`), but an in-place span change never re-ran that
    // packing, so the row was left overflowing — a shape `rowsFromCells` would never emit, and one
    // Dataverse renders unpredictably. Live-reproduced: widening a field left three columns of
    // content in a two-column row across two applies.
    await repackRowAt(formId, location);
  };

  // Re-pack the row a span change just overflowed, using the create path's own packer so both routes
  // produce the same shape. The displaced cells move DOWN into rows inserted immediately below,
  // rather than to the bottom of the section, so the author's field order survives.
  //
  // The cells are moved by `updateElement` (the same mechanism `appendCellPacked` uses to write a
  // cells array), and the new rows are created EMPTY first — an existing cell carries an `id`, and
  // handing one to `addElement` risks re-keying the node rather than moving it.
  const repackRowAt = async (formId, location) => {
    const form = await provision.getArtifact('form', formId) || {};
    const section = sectionAt(form, location.sectionPointer);
    const row = section && (section.rows || [])[location.rowIndex];
    if (!row) return;
    const packed = rowsFromCells(row.cells || [], section.columns);
    if (packed.length <= 1) return; // still fits — nothing to do
    for (let k = 1; k < packed.length; k += 1) {
      await provision.addElement('form', formId, location.sectionPointer + '/rows', { cells: [] },
        // The SDK's position resolver accepts `undefined | 'end' | 'start' | {index} | {before} |
        // {after}` and tests `'index' in position`, so a BARE NUMBER throws
        // "Cannot use 'in' operator to search for 'index' in 1".
        { position: { index: location.rowIndex + k } });
      await provision.updateElement('form', formId,
        `${location.sectionPointer}/rows/${location.rowIndex + k}`, { cells: packed[k].cells });
    }
    await provision.updateElement('form', formId,
      `${location.sectionPointer}/rows/${location.rowIndex}`, { cells: packed[0].cells });
  };

  // The live cell a findFieldCellLocation result points at.
  const cellAt = (form, location) => {
    const section = sectionAt(form, location.sectionPointer);
    const row = section && (section.rows || [])[location.rowIndex];
    return (row && (row.cells || [])[location.cellIndex]) || null;
  };
  run.cellAt = cellAt;

  // Place one field in the section the layout declares, whether it is absent or merely misplaced.
  //
  // A field whose declared section could not be resolved falls back to the form's first section —
  // exactly the pre-existing behavior. A layout the topology pass could not materialize must still
  // never lose a field.
  // Append a cell to a section, PACKING it the way the create path does.
  //
  // `rowsFromCells` fills a row until the section's grid width is used, so a 2-column section holds
  // two single-width fields per row. The reconcile path used to ignore that entirely — every ADDED
  // field became its own single-cell row and every MOVED field was appended to the last row whatever
  // its width — so the same spec deployed a different shape depending only on whether the form
  // already existed. The effective-capacity check below is the create path's width rule plus
  // any columns still reserved by row-spanning cells above the target row.
  //
  // Keep the add in copied rows until positioning finishes. Persisting it first would let a failed
  // insertion become an "existing" appended field that the next run deliberately never reorders.
  const appendCellPacked = (form, sectionPointer, wantCell) => {
    const section = sectionAt(form, sectionPointer) || {};
    const rows = section.rows || [];
    const rowIndex = firstAppendRowThatFits(rows, wantCell, section.columns);
    // This mutates only the copied plan: a failed new-field insertion must not leave an appended
    // control that the next build mistakes for an existing field and never positions.
    while (rows.length <= rowIndex) rows.push({ cells: [] });
    rows[rowIndex].cells.push(wantCell);
    section.rows = rows;
  };
  run.appendCellPacked = appendCellPacked;

  // The rows a field with no resolved section falls back to: the form's first section that is not one the
  // engine owns. A field must never land in the Notes host or a sub-grid host — in the timeline's section it
  // would sit under its spacer rows, or beside the timeline once a maker widened the grid — so a host that
  // happens to come first is passed over. Where every section is a host there is nowhere better to put the
  // field than the old fallback, which is kept so a field is never lost.
  const firstFieldSectionRowsPointer = (form) => {
    const tabs = form.tabs || [];
    for (let ti = 0; ti < tabs.length; ti += 1) {
      const columns = (tabs[ti] && tabs[ti].columns) || [];
      for (let ci = 0; ci < columns.length; ci += 1) {
        const sections = (columns[ci] && columns[ci].sections) || [];
        for (let si = 0; si < sections.length; si += 1) {
          if (!isEngineHostSection(sections[si])) return `/tabs/${ti}/columns/${ci}/sections/${si}/rows`;
        }
      }
    }
    return firstSectionRowsPointer(form);
  };
  run.firstFieldSectionRowsPointer = firstFieldSectionRowsPointer;

  const placeFieldInSection = async (formId, logical, wantCell, target, vacated, rawSpan, formName) => {
    let form = await provision.getArtifact('form', formId) || {};
    const targetPointer = resolveSectionPointer(form, target);
    const existing = findFieldCellLocation(form, logical);

    if (!existing) {
      const rowsPtr = targetPointer ? targetPointer + '/rows' : firstFieldSectionRowsPointer(form);
      if (!rowsPtr) return;
      const sectionPointer = rowsPtr.slice(0, -'/rows'.length);
      // Span the NEW cell for the section it is landing in, by the same rule as an existing one.
      // The compiled cell alone carried the compiler's clamp, which for an auto layout is a
      // synthetic one- or two-column section: a field added to a four-column maker form arrived
      // narrow and was only widened — and its row reflowed — by a SECOND apply of the same spec.
      const liveSection = sectionAt(form, sectionPointer) || {};
      const cell = { ...wantCell };
      for (const key of ['colspan', 'rowspan']) {
        const span = spanForLiveSection(key, wantCell, rawSpan, liveSection);
        if (span === undefined) delete cell[key]; else cell[key] = span;
      }
      // The section is queued by what it IS (its id, its name) as well as where it is: the cell is written only
      // once every positioning step is done, and addSubgrids runs in between and moves sections about (see
      // queuedSectionPointer).
      return { logical, sectionPointer, sectionId: liveSection.id, sectionName: liveSection.name, cell };
    }
    // Converge the cell SHAPE even when the cell is already where it belongs. `colspan`/`rowspan`
    // used to be create-only on an existing form: an author who widened a field to `colspan: 2` on a
    // deployed form got a green build and an unchanged cell.
    //
    // Only spans the author EXPLICITLY set are written. `fieldCellIntent` omits a span of 1, so an
    // absent span means "no opinion" and leaves a cell a maker widened by hand alone — the same rule
    // that keeps `isReadOnly: false` from ever being written.
    //
    // Converging BEFORE a relocation would clamp the span against the section the cell is LEAVING:
    // a `colspan: 4` bound for a 4-column destination was cut to the 2-column source's width and
    // then moved, arriving narrower than authored (and only widening on a second apply). So when the
    // cell is staying, converge here; when it is moving, converge in the DESTINATION after the move.
    const staying = !targetPointer || existing.sectionPointer === targetPointer;
    if (staying) {
      await convergeCellSpans(formId, form, existing, wantCell, rawSpan);
      // Already on the form and already in the right section (or we have no opinion) — leave it be,
      // so a rebuild converges instead of reshuffling the form on every run.
      return;
    }

    // Misplaced: relocate the CELL rather than delete-and-recreate it, so its id and any
    // adapter-derived or maker-edited control state survive the move.
    //
    // Record the section this cell is LEAVING. That is what makes the vacated-section sweep precise:
    // "empty" alone cannot distinguish a section this run emptied from one a maker created empty and
    // may reference from a form script.
    const sourceSection = sectionAt(form, existing.sectionPointer);
    if (vacated && sourceSection && sourceSection.name) vacated.add(String(sourceSection.name).toLowerCase());
    //
    // The destination ROW is chosen by the same packing rule the create path uses, not simply the
    // last one: appending every relocated field to `rows.length - 1` piled four fields into a single
    // row of a 2-column section, a shape `rowsFromCells` would never emit.
    const targetSection = sectionAt(form, targetPointer) || {};
    const targetRows = targetSection.rows || [];
    // Captured BEFORE the add below. `getArtifact` can hand back a live reference to the artifact
    // tree rather than a copy, so `targetRows` may be the very array `addElement` pushes into —
    // reading `.length` afterwards would yield the POST-add count and target a row one past the end,
    // which silently skips the move (the `if (!row) return` guard below).
    const priorRowCount = targetRows.length;
    // The row is sized for the cell being MOVED, as it will be in the destination — not for the
    // compiled one. A span the author did not declare is kept from the live cell, so the compiled cell
    // (no span: "no opinion") under-states it: a maker's colspan-2 field moved into a one-column
    // section was placed as if it were one column wide and then kept its colspan 2, overflowing that
    // section on every apply. A kept colspan wider than the destination grid is clamped to the grid —
    // a cell cannot be wider than the grid it sits in, and it is the clamp a grid narrowing applies
    // (`rowsFromCells`).
    const landing = landingSpans(cellAt(form, existing) || {}, wantCell, rawSpan, targetSection);
    let rowIndex = firstAppendRowThatFits(targetRows, { ...wantCell, colspan: landing.colspan, rowspan: landing.rowspan }, targetSection.columns);
    // Either the section this run just created has no row yet, or all existing rows whose carried
    // row-span reservations leave enough capacity are behind us. The SDK accepts a row with an empty
    // cells array and serializes it correctly, so seed rows until the chosen target exists. Counted
    // locally: whether `targetSection` aliases the stored artifact is the SDK's business, and
    // re-assigning its `rows` to track the count added a phantom row wherever it does.
    for (let rowCount = priorRowCount; rowCount <= rowIndex; rowCount += 1) {
      await provision.addElement('form', formId, targetPointer + '/rows', { cells: [] });
    }
    form = await provision.getArtifact('form', formId) || {};
    const from = findFieldCellLocation(form, logical);
    const liveTarget = resolveSectionPointer(form, target);
    if (!from || !liveTarget) return;
    const row = ((sectionAt(form, liveTarget) || {}).rows || [])[rowIndex];
    if (!row) return;
    const span = departingSpan(form, from);
    await provision.moveElement('form', formId, from.cellPointer, liveTarget + '/rows/' + rowIndex + '/cells', { index: (row.cells || []).length });
    // The rows the move left holding nothing go (see removeStrandedRows). Row indices are unchanged by
    // a cell move, so the source rows are still where they were.
    await removeStrandedRows(formId, from.sectionPointer, from.rowIndex, span);

    // Converge the span NOW, in the destination, so it is clamped and packed against the section the
    // cell actually landed in rather than the one it left. Re-resolve the location: the move (and a
    // possible stranded-row removal) invalidated every pointer computed above.
    const settledForm = await provision.getArtifact('form', formId) || {};
    const settled = findFieldCellLocation(settledForm, logical);
    if (!settled) return;
    if (landing.narrowed) {
      // Written through the span-convergence path as if declared, so it is applied exactly like an
      // authored narrowing (a narrowing never overflows its row). Reported: the build changed the
      // width of a cell whose width the spec leaves to the maker.
      await convergeCellSpans(formId, settledForm, settled, { ...wantCell, colspan: landing.colspan }, { ...(rawSpan || {}), colspan: landing.colspan });
      const destination = (sectionAt(settledForm, settled.sectionPointer) || {}).name || settled.sectionPointer;
      warnNarrowedField(formName, logical, destination, landing);
      return;
    }
    await convergeCellSpans(formId, settledForm, settled, wantCell, rawSpan);
  };

  // The spans a cell MOVING into `section` will have there: a span the author declared (clamped to
  // the section's grid, as spanForLiveSection clamps it), otherwise the one the live cell already
  // carries — with an undeclared colspan wider than the grid clamped to it. `narrowed` says the clamp
  // changed a width the spec did not declare, which the caller writes and reports.
  const landingSpans = (liveCell, wantCell, rawSpan, section) => {
    const gridWidth = Math.max(1, Math.min(4, Number(section && section.columns) || 1));
    const liveColspan = Math.max(1, Number(liveCell && liveCell.colspan) || 1);
    const liveRowspan = Math.max(1, Number(liveCell && liveCell.rowspan) || 1);
    const declaredColspan = spanForLiveSection('colspan', wantCell, rawSpan, section);
    const declaredRowspan = spanForLiveSection('rowspan', wantCell, rawSpan, section);
    const colspan = declaredColspan !== undefined ? declaredColspan : Math.min(liveColspan, gridWidth);
    return {
      colspan,
      rowspan: declaredRowspan !== undefined ? declaredRowspan : liveRowspan,
      liveColspan,
      gridWidth,
      narrowed: declaredColspan === undefined && colspan < liveColspan,
    };
  };
  run.landingSpans = landingSpans;

  const warnNarrowedField = (formName, logical, destination, landing) => {
    if (typeof opts.warn === 'function') {
      opts.warn(`form ${formName}: '${logical}' spanned ${landing.liveColspan} columns, wider than the ${landing.gridWidth}-column `
        + `section '${destination}' the layout moves it to, so it now spans ${landing.colspan}. Declare its colspan to choose the width.`);
    }
  };
  run.warnNarrowedField = warnNarrowedField;
  // A new Notes host carries the control id `notescontrol`, the one Dynamics renders a timeline under (see
  // lib/form-timeline.js). A form that already has a control by that id — a maker's own timeline, or a host an
  // older build wrote that was renamed since — must not get a second one: ids are names the platform's
  // designer and scripts address, so a duplicate is not a harmless extra. Reported on the build result, not
  // dropped: the spec asked for Notes.
  const timelineCreationBlocked = (form, formName) => {
    if (!controlIdTaken(form.tabs, TIMELINE_CONTROL_ID)) return false;
    reportLayoutSkip(`form ${formName}: no Notes section was added — a control on this form already uses the id '${TIMELINE_CONTROL_ID}', `
      + 'the only id Dynamics renders a timeline under, so a second one would duplicate it. Keep that control as the form\'s timeline, '
      + `or remove it in the maker, then run ${FULL_BUILD} to let the build add one.`);
    return true;
  };
  run.timelineCreationBlocked = timelineCreationBlocked;

  // An AUTO layout has no topology pass to add the Notes host, so one the form lacks is added here — unless the form
  // already has a control by `notescontrol` (timelineCreationBlocked). An explicit layout's pass already created the
  // host, or declined to. It runs BEFORE the sub-grids, so a host an auto form gains here sits where it does on a
  // new form: ahead of the grids appended after it.
  const addTimelineHost = async (formId, def) => {
    if (!def.__notes || def.__explicitLayout) return;
    const form = await provision.getArtifact('form', formId) || {};
    if (findSectionLocation(form, 'section_notes', (s) => !!timelineInSection(s))) return;
    const sectionsPointer = firstColumnSectionsPointer(form);
    if (!sectionsPointer || timelineCreationBlocked(form, def.name)) return;
    await provision.addElement('form', formId, sectionsPointer, notesSectionIntent(NOTES_CLASS_ID));
    if (typeof opts.warn === 'function') opts.warn(`form ${def.name}: added the Notes section (timeline) the spec asks for.`);
  };

  // Make the Notes section's timeline the shape Dynamics renders (lib/form-timeline.js): the control id
  // `notescontrol`, a tall cell with `auto="false"`, and the empty rows that cell spans. An older build wrote
  // the timeline as a generated-id control in a one-row cell, which is published and never shown (#680) — and
  // because that host is the engine's own section, a rebuild repairs it in place: same section, same position,
  // same cell and control identity, in ONE write so an interruption leaves either the old rows or the new.
  //
  // Only the engine's own host is touched: the section named `section_notes` that holds the timeline control. A
  // timeline a maker added elsewhere is never edited. Two shapes are left alone and reported (timelineRefusal):
  //  · a host that holds more than the timeline — a maker put a field in it, and the spacer rows the span needs
  //    would have to be inserted between the timeline and that field;
  //  · a host whose control id cannot be renamed because another control already uses `notescontrol`.
  // Both would leave a form that renders neither better nor worse than before, so the write is refused whole
  // rather than half-applied.
  //
  // It runs LAST of the passes that place fields — after the prune of a field the layout dropped and the moves that
  // put a field beside its `fieldOptions` anchor — because it rewrites only this section's rows, and because the
  // first of the two refusals is about what else the section holds. Run before those, it would refuse an old host
  // whose stray field the SAME build is about to take out: the maker would be told to delete the section while the
  // build prunes the field, and the form would stay in the old shape until a second build.
  //
  // `--verify` reads the form BEFORE these passes, so it predicts what they take out of the host (notesHostInspector in
  // verify-spec.js). A change to which fields a pass takes out has to be made there too; the cases in
  // form-timeline-real-bundle.test.js ("verify before the build and the build itself agree") are what keep the two from drifting.
  // Each of those passes acts on the FIRST cell it finds of a field, in the order the form is in by then — which the topology
  // pass has already changed — so verify predicts a field only while the form has one cell of it, and says it cannot tell otherwise.
  //
  // A host the maker already sized (a cell spanning more than one row) keeps its span: only a one-row cell is
  // not a working timeline, and the spec says nothing about how tall the timeline is. Platform forms differ in
  // height too — a cell of N rows with the N-1 rows under it, N being 5, 20, 23 on different forms — and in
  // whether the cell carries `auto="false"`, so a cell of ANY height with its rows is in shape and nothing is
  // written for it; `auto` goes in only with the conversion of an old cell (see timelineRepairPlan).
  const repairTimelineHost = async (formId, def) => {
    if (!def.__notes) return;
    const warn = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
    const form = await provision.getArtifact('form', formId) || {};
    const host = findSectionLocation(form, 'section_notes', (s) => !!timelineInSection(s));
    if (!host) return;
    const found = timelineInSection(host.section);
    const plan = timelineRepairPlan(found);
    if (!Object.keys(plan).length) return;
    const refusal = timelineRefusal(form.tabs, found);
    if (refusal === 'other-controls') {
      reportLayoutSkip(`form ${def.name}: the Notes section's timeline was left as it is — the section also holds other controls, so the rows `
        + 'its cell needs cannot be inserted without moving them. Move them out of it, or delete the section, in the maker, '
        + `then run ${FULL_BUILD} to get a timeline that renders.`);
      return;
    }
    if (refusal === 'id-taken') {
      reportLayoutSkip(`form ${def.name}: the Notes section's timeline was left as it is — its control id cannot become '${TIMELINE_CONTROL_ID}', `
        + 'the only id Dynamics renders a timeline under, because another control on the form already uses it. '
        + `Remove or rename one of the two in the maker, then run ${FULL_BUILD}.`);
      return;
    }
    // getArtifact can hand back the stored tree itself, so the repair is made on a copy.
    const rows = JSON.parse(JSON.stringify(host.section.rows || []));
    const cell = rows[found.rowIndex].cells[found.cellIndex];
    if (plan.id) cell.control.id = plan.id;
    if (plan.rowspan) cell.rowspan = plan.rowspan;
    if (plan.auto) {
      // `auto` is a cell attribute the typed cell does not model: it lives in the bag of own attributes.
      const pairs = ((cell.bag && cell.bag.a) || []).map((pair) => pair.slice());
      const at = pairs.findIndex((pair) => pair[0] === 'auto');
      if (at >= 0) pairs[at][1] = plan.auto; else pairs.push(['auto', plan.auto]);
      cell.bag = Object.assign({ c: [] }, cell.bag, { a: pairs });
    }
    for (let i = 0; i < (plan.addRows || 0); i += 1) rows.push({ cells: [] });
    await provision.updateElement('form', formId, host.rowsPointer, rows);
    warn(`form ${def.name}: repaired the Notes section's timeline in place to the shape Dynamics renders — control id '${TIMELINE_CONTROL_ID}', `
      + `a ${cell.rowspan}-row cell and ${rows.length - 1 - found.rowIndex} empty row(s) under it.`);
  };

  const reconcileForm = async (formId, def) => {
    await provision.fetchArtifact('form', formId);
    // The def's field cells are already push-ready ({ control: { fieldName, isRequired? } }); index by
    // logical so a missing field is re-added with the same intent the create path would emit.
    const wantCellByLogical = {};
    for (const t of def.tabs || []) for (const col of t.columns || []) for (const s of col.sections || []) for (const r of s.rows || []) for (const c of r.cells || []) {
      const fn = c.control && c.control.fieldName;
      if (fn) wantCellByLogical[String(fn).toLowerCase()] = c;
    }
    const want = formFieldLogicals(def);
    // An EXPLICIT layout is author-controlled topology, so converge the containers first and then
    // place every field into the section that layout names. An AUTO layout has exactly one section
    // and no authored structure to honor, so it keeps the additive first-section behavior —
    // reshaping a form a maker built by hand is not something an auto layout ever asked for.
    let declaredSection = {};
    // Null-prototype: keyed by AUTHOR-CONTROLLED section names, so a section legitimately named
    // `__proto__` must land as an own enumerable property. On a plain object that assignment mutates
    // the prototype instead, leaving the claimed-set lookup below blind to it — and the sweep then
    // deleted a section the layout had explicitly asked for.
    let sectionTargets = Object.create(null);
    // Sections this run EMPTIED, by deployed name. The vacated-section sweep considers only these:
    // "holds no cells" cannot tell a section we just emptied from one a maker created empty and may
    // show/hide from a form script, and deleting the latter is invisible to the destructive preflight.
    const vacatedSections = new Set();
    // What the topology pass resolved on an explicit layout, for placing sub-grids by it (none on an auto layout).
    let topology = null;
    if (def.__explicitLayout) {
      declaredSection = declaredSectionByField(def.tabs);
      topology = await reconcileFormTopology(formId, def);
      sectionTargets = topology.sectionTargets;
    }
    // RAW authored spans, kept off the compiled cells because a cell is pushed verbatim to the SDK.
    // Reconcile re-clamps them against the section it actually writes into: the compiled span is
    // clamped to the COMPILER's section, which for an auto layout is a synthetic one- or two-column
    // stand-in that reconcile never deploys.
    const rawSpans = def.__fieldSpans || {};
    const newCells = [];
    for (const logical of want) {
      const created = await placeFieldInSection(formId, logical, wantCellByLogical[logical], sectionTargets[declaredSection[logical]], vacatedSections, rawSpans[logical], def.name);
      if (created) newCells.push(created);
    }
    // The Notes timeline: added to an auto layout that has none. Before the sub-grids, so a host an auto form gains
    // here sits where it does on a new form: ahead of the grids appended after it. An older host's repair comes last
    // (repairTimelineHost), once the prune and the field moves have emptied it of fields.
    await addTimelineHost(formId, def);
    await addSubgrids(formId, def, { topology, sectionTargets });
    // Re-assert per-control attributes (read-only / hidden) on fields that were ALREADY on the form.
    // New cells already carry their compiled flags; existing ones need this assertion before the
    // combined layout plan. Without it an author who marks an
    // existing field `readOnly: true` gets a successful build and no change — the same
    // create-only blind spot that made an existing column's RequiredLevel unchangeable.
    //
    // updateElement MERGES when both sides are objects (`{...current, ...patch}`), so patching
    // `/…/control` with `{ isReadOnly: true }` preserves classId, label and every other adapter-derived
    // value. It does NOT mint ids, which is exactly right here — the cell already has one.
    await applyFieldControlOptions(formId, def, want, wantCellByLogical);
    await repairLookupCellLabelsOn(formId, def);
    // Reposition any field the spec anchors after another (`fieldOptions[x].after`). Runs AFTER the
    // attribute pass; new cells and all anchored moves then persist together in one artifact edit.
    await applyFieldPositions(formId, def, vacatedSections, newCells);
    // Prune fields the deployed form carries that the spec's EXPLICIT layout dropped, so editing a
    // form to REMOVE a field lands. Gated to an author-controlled layout (explicit `tabs`); an AUTO
    // layout stays additive (never strip a column a user added in Maker). Never remove the primary.
    // `prune: false` opts out entirely, so a subset of the form can be restyled or reordered without
    // re-declaring every other field just to keep it (ADO 6651439).
    // removeElement is non-idempotent and shifts sibling indices, so re-locate each cell pointer from
    // a fresh read before removing it.
    if (def.__explicitLayout && def.__prune !== false) {
      const wantSet = new Set(want);
      const primary = def.__primaryField ? String(def.__primaryField).toLowerCase() : null;
      const { fenced, authorized, normalizedFormId } = authorizedFormRemovalEntry(opts.authorizedFormRemovals, formId, createdFormsThisRun);
      for (const logical of formFieldLogicals(await provision.getArtifact('form', formId) || {})) {
        if (wantSet.has(logical) || logical === primary) continue;
        if (fenced && (!authorized || !authorized.has(logical))) {
          // The preflight gate records the exact live field list the maker approved before this run.
          // If a later form read sees more fields, deleting them would exceed that approval (another
          // maker may have added the field while this build was starting), so keep the field and make
          // the skipped destructive change visible on the build result.
          result.skipped.unauthorizedRemovals.push({ formId: normalizedFormId, form: def.name, field: logical });
          reportLayoutSkip(`form ${def.name}: kept field '${logical}' because it was not among the removals authorized when this run started. Another maker may have added it; re-run to review it.`);
          continue;
        }
        const pruneForm = await provision.getArtifact('form', formId) || {};
        const loc = findFieldCellLocation(pruneForm, logical);
        // Pruning can empty a section too, so it feeds the vacated set on the same terms as a move.
        if (loc) {
          const sec = sectionAt(pruneForm, loc.sectionPointer);
          if (sec && sec.name) vacatedSections.add(String(sec.name).toLowerCase());
        }
        const ptr = loc ? loc.cellPointer : findFieldCellPointer(pruneForm, logical);
        if (ptr) {
          // Read the span first: getArtifact can hand back the live artifact, so the cell is gone from
          // `pruneForm` once removeElement returns.
          const span = loc ? departingSpan(pruneForm, loc) : 1;
          await provision.removeElement('form', formId, ptr);
          // Pruning a field must not leave a blank line where it was (see removeStrandedRows).
          if (loc) await removeStrandedRows(formId, loc.sectionPointer, loc.rowIndex, span);
        }
      }
    }
    // Reclaim a section the layout VACATED (#581). A generated section name encodes position
    // (`section_<tab>[_<column>]_<index>`), so moving a section between form-columns or tabs under a
    // generated name changes its identity: the topology pass creates a new one and the old one is
    // never matched again. The field pass then empties it, leaving a deployed form with two sections
    // headed the same thing, one of them blank — stable across rebuilds and permanently wrong.
    //
    // Runs LAST, after the field placement and prune passes, because only then is a vacated section
    // actually empty. Four conditions, each load-bearing:
    //   · explicit layout + prune ON — the same gate the field prune uses. An `auto` layout has no
    //     authored shape to vacate, and `prune: false` means "leave what I did not re-declare".
    //   · THIS RUN emptied it. `vacatedSections` records every section a cell was moved or pruned
    //     out of. Without this the sweep deleted a section a maker had created empty and may
    //     show/hide from a form script — an unchanged layout would silently destroy it, and the
    //     destructive preflight cannot see it because that compares fields, not containers.
    //   · the section is NOT one the authored layout claimed — judged by the section each target
    //     RESOLVES to on the live form, not by name: two same-named sections (a real one and a copy an
    //     older build left in another tab) share a name, and a name test spared the emptied copy
    //     forever while the field pass had moved everything into the real one.
    //   · it holds NO cells at all — not merely no bound fields. A section can carry a spacer or a
    //     control this reader does not model, and an empty-LOOKING section is not an empty one.
    //
    // That last test is also what protects the ENGINE's own sections. An explicit
    // `isEngineOwnedSection` check was written here first and then removed as dead: that predicate is
    // `cells.length > 0 && every cell unbound`, so anything it calls engine-owned already has cells
    // and is spared above. Mutation testing proved it unkillable, and a guard that cannot fail
    // implies coverage that does not exist.
    if (def.__explicitLayout && def.__prune !== false) {
      // Collected from a single read and removed from the BACK, because removeElement shifts the
      // indices of later siblings — deleting front-first would silently target the wrong section.
      const orphans = [];
      const live = await provision.getArtifact('form', formId) || {};
      const claimedPointers = new Set();
      for (const t of Object.values(sectionTargets || {})) {
        const p = t && resolveSectionPointer(live, t);
        if (p) claimedPointers.add(p);
      }
      (live.tabs || []).forEach((tab, ti) => {
        (tab.columns || []).forEach((col, ci) => {
          (col.sections || []).forEach((sec, si) => {
            const pointer = `/tabs/${ti}/columns/${ci}/sections/${si}`;
            if (claimedPointers.has(pointer)) return;
            const secName = sec && sec.name ? String(sec.name).toLowerCase() : null;
            if (!secName || !vacatedSections.has(secName)) return;
            const cells = ((sec && sec.rows) || []).flatMap((r) => (r && r.cells) || []);
            if (cells.length) return;
            orphans.push({ pointer, name: (sec && sec.name) || '(unnamed)', label: (sec && sec.label) || '' });
          });
        });
      });
      for (const o of orphans.slice().reverse()) {
        await provision.removeElement('form', formId, o.pointer);
        if (typeof opts.warn === 'function') {
          // The naming hint helps only a GENERATED name (`section_<tab>[_<column>]_<index>`), which is
          // the one that loses its identity on a move; a named copy or a dropped section needs none. The
          // shape alone is not proof: an author may NAME a section `section_0_0`, and a copy of that
          // needs no advice to give it a name.
          const generated = /^section_\d+(?:_\d+)?_\d+$/.test(String(o.name)) && !(def.__namedSectionNames || []).includes(String(o.name).toLowerCase());
          opts.warn(`form ${def.name}: removed the now-empty section '${o.name}'${o.label ? ` ("${o.label}")` : ''} — the layout no longer places anything in it.${generated ? ' Give a section an explicit `name` if you intend to move it between tabs or form-columns.' : ''}`);
        }
      }
    }
    // The Notes timeline of an older build, repaired in place — LAST of the passes that change a form's fields and
    // sections, so a host the prune and the field moves have just emptied is the clean host the repair needs.
    // It edits the workspace copy only, so the check below sees it: a repaired form is pushed, an unchanged one is not.
    await repairTimelineHost(formId, def);
    // Push only when the copy holds an edit the server has not seen: an unchanged form would be sent back
    // as the document the server already holds (three version reads, a PATCH and a read-back). A copy an
    // earlier interrupted run left edited still differs from its snapshot, so it is pushed as before.
    if (await hasUnsyncedEdits(provision, 'form', formId)) {
      requireSuccessfulPush(await provision.pushArtifact('form', formId), `form ${def.name}`, opts.warn);
    }
    await publishReconciled('form', formId, def.entityLogicalName, `form ${def.name}`);
    await ensureInSolution(formId, COMPONENT_TYPE.form, def.entityLogicalName);
    return formId;
  };

  // Reconcile an EXISTING author view: fetch it, UNION its current columns with the spec's (so a
  // manual column add in Maker is preserved AND the spec's new lookup columns land), set, push when that
  // changed anything, publish. Editing a view's column set (e.g. to surface a parent lookup) now takes effect.
  const reconcileView = async (viewId, def, authoredQuery) => {
    await provision.fetchArtifact('view', viewId);
    const current = await provision.getArtifact('view', viewId) || {};
    // The columns, then the maker-facing description (#496: without it, a view's description reached
    // Dataverse only on CREATE — and the most-read view on a table is the platform's auto-generated
    // "Active <Plural>", which already exists, so the build reconciles onto it and the authored
    // description was never written). viewReconcileEdits holds both rules and their guards.
    // The description rides the push below rather than a separate PATCH: the push rewrites `description`
    // from the artifact, so a standalone PATCH would be immediately overwritten by the stale fetched value.
    for (const edit of viewReconcileEdits(current, def)) await provision.updateElement('view', viewId, edit.pointer, edit.value);
    // An EXISTING view's FetchXML (filters + sort) is not reapplied here — only columns and the
    // description converge. Silence made an authored filter edit look applied when it was not, so
    // the no-op is reported instead. It is a warning rather than a failure because the common way to
    // hit it is entirely benign: the build reconciles onto the platform's auto-generated
    // "Active <Plural>" view, which every table already has.
    //
    // `authoredQuery` is passed in rather than derived from `def`, because `viewDef` folds the
    // implicit `statecode eq 0` of `activeOnly` into the same `filters.conditions` array as the
    // author's own — so a non-empty array does not mean the author declared anything, and warning
    // off it would fire on every rebuild of every view. `--verify` proves the deployed fetchxml
    // separately and FAILS on a divergence; this explains what verification will report.
    if (authoredQuery && typeof opts.warn === 'function') {
      opts.warn(`view '${def.name}' already exists — its columns and description were updated, but authored filters/sort are NOT reapplied to an existing view. Rename the view to author a separate one, or adjust its filters in Maker.`);
    }
    // Push only when the copy holds an edit the server has not seen — a new column or description above, or
    // one an earlier interrupted run left in the workspace. The columns this build writes are the fetched ones
    // verbatim plus any the spec adds, so an ordinary rebuild changes nothing and issues no write here; this is
    // what the description guard above already promises.
    if (await hasUnsyncedEdits(provision, 'view', viewId)) {
      requireSuccessfulPush(await provision.pushArtifact('view', viewId), `view ${def.name}`, opts.warn);
    }
    await publishReconciled('view', viewId, def.entityLogicalName, `view ${def.name}`);
    await ensureInSolution(viewId, COMPONENT_TYPE.view, def.entityLogicalName);
    return viewId;
  };

  // Gap 2: mark our spec form the entity's DEFAULT main form so the app opens it, not the blank
  // stock "Information" form. Called ONLY for a table THIS build owns (a custom, publisher-prefixed
  // table — see the call-site guard), so it never touches a reused/system table's forms.
  //
  // By default we deliberately do NOT deactivate other main forms. That would be destructive: on a
  // shared system table it disables out-of-box forms env-wide, and on any table it kills legitimate
  // role-based / sibling author forms — and with concurrent form builds the winner is
  // nondeterministic. Marking ours `isdefault` is enough for the app to open it (the stock form
  // stays available in the form switcher). Best-effort — never fail the build over the flag.
  //
  // #6 (opt-in): when a form sets `deactivateOtherMainForms: true`, we ALSO deactivate every OTHER
  // active main form on the entity so only our form ships active (no blank "Information" form
  // competing in the switcher). This is gated to our OWN custom table (call-site) AND the explicit
  // flag, because it is destructive. Teardown's restoreStockMainForm reactivates a stock main form
  // before deleting ours so the table can be torn down — note that is a delete-enabler, NOT a perfect
  // restore of pre-build activation state (a form that was inactive before this build may be left
  // active after teardown).
  const promoteDefaultForm = async (formId, entityLogical, deactivateOthers, siblingFormIds = []) => {
    // Deactivating the OTHER main forms is only safe once OUR form is the entity default: if the
    // isdefault promote failed we must NOT deactivate the others, or the entity could be left with its
    // (now-deactivated) stock form still the default and no active default — a bricked form experience.
    let promoted = false;
    try {
      await provision.updateRecord('systemform', formId, { isdefault: true });
      promoted = true;
    } catch (err) {
      // Best-effort for the BUILD (leave promoted=false so the destructive deactivation below is
      // skipped), but no longer SILENT. Swallowing this outright let a build record a selected
      // default form it had not actually promoted, and report success — the exact silent-partial
      // class `--verify` exists to catch. Verification now proves `systemform.isdefault`
      // independently, so this warning is the signal that explains the failure it will report.
      const reason = (err && err.message) ? String(err.message).slice(0, 200) : 'unknown error';
      if (typeof opts.warn === 'function') opts.warn(`could not make form the default for '${entityLogical}': ${reason} — the table keeps its previous default form`);
    }
    if (!promoted) return promoted;
    if (typeof provision.queryRecords === 'function') {
      for (const siblingId of siblingFormIds || []) {
        if (!siblingId || String(siblingId) === String(formId)) continue;
        try {
          const rows = await provision.queryRecords('systemform', {
            select: ['formid', 'isdefault'],
            filter: `formid eq ${siblingId}`,
            top: 1,
          });
          const sibling = rows && rows[0];
          if (sibling && sibling.isdefault === true) {
            await provision.updateRecord('systemform', String(sibling.formid || siblingId), { isdefault: false });
          }
        } catch (err) {
          const reason = (err && err.message) ? String(err.message).slice(0, 200) : 'unknown error';
          if (typeof opts.warn === 'function') opts.warn(`could not clear the previous default Main form for '${entityLogical}': ${reason}`);
        }
      }
    }
    if (!deactivateOthers) return promoted;
    if (typeof provision.queryRecords !== 'function') return promoted;
    try {
      // Main forms only (systemform.type == 2). Every other ACTIVE main form is deactivated
      // (formactivationstate 1 -> 0); ours is skipped by id. A form already inactive
      // (formactivationstate === 0) is left alone to avoid a redundant write; a row without an
      // explicit state is presumed active and deactivated (the safe assumption).
      // See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform
      const forms = await provision.queryRecords('systemform', {
        select: ['formid', 'formactivationstate'],
        filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2`,
        top: 50,
      });
      for (const f of forms || []) {
        if (String(f.formid) === String(formId)) continue; // never deactivate our own form
        if (f.formactivationstate === 0) continue; // already inactive
        try {
          await provision.updateRecord('systemform', String(f.formid), { formactivationstate: 0 });
        } catch {
          /* best-effort per form */
        }
      }
    } catch {
      /* best-effort */
    }
    return promoted;
  };

  // AB#6736948 — write one table's Main Form Set order (lib/form-order.js has the platform model and
  // the measurements behind it).
  //
  // Only forms the spec declares are ever written. Where the spec orders the table — `mainFormOrder`,
  // an explicit `isDefault`, or any table the spec owns — its Main forms get Order 0..n-1 in the
  // planned order, skipping any already in place (a form the SDK just created has no Order, so it is
  // always written, the first of a table included). Elsewhere the order belongs to the
  // environment, and the build touches it only to put a Main form it CREATED in this run after the
  // table's other Main forms: a new form carries no Order, and where the platform serves a form with
  // none is not the build's choice, so it could come ahead of the form everyone opens today. (On a
  // table whose forms carry no order at all there is nothing to follow: it comes first, and the build
  // says so.) A table the author orders by hand (`securityRoles.order`) is left alone entirely.
  //
  // Best-effort like the promotion above: a failed read or write is reported (✗ and a warning) and
  // `--verify` fails on the order it reads back, but the build goes on.
  // The forms phase's default-form promotion and Main Form Set order read the spec without its declared forms (formOrderSpecOf): the
  // attempt state's orderSpec, which the form-order-spec step projects after web-resources, where it always was.
  const canOrderForms = () => typeof provision.getFormSecurityRoles === 'function'
    && typeof provision.setFormSecurityRoles === 'function' && typeof provision.queryRecords === 'function';
  const writeFormOrder = async (formId, order, stored) => {
    // The SDK re-attaches an existing <DisplayConditions> and changes only the attributes it is given,
    // so the form's roles and fallback setting are kept. A form with no <DisplayConditions> has nothing
    // to attach an order to (the SDK refuses), so it gets the element a new form is created with —
    // offered to everyone, eligible as a fallback — which is what having none means.
    await provision.setFormSecurityRoles(formId, stored ? { order } : { everyone: true, fallbackForm: true, order });
  };
  // The table's ACTIVE Main forms other than `exceptIds`, each with its stored order (undefined: none).
  const otherMainForms = async (entityLogical, exceptIds) => {
    const rows = await provision.queryRecords('systemform', {
      select: ['formid', 'name'],
      filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2 and formactivationstate eq 1`,
      top: 250,
    });
    const out = [];
    for (const r of rows || []) {
      const id = normalizeFormId(r && r.formid);
      if (!id || exceptIds.has(id)) continue;
      const stored = await provision.getFormSecurityRoles(id);
      out.push({ id, name: String((r && r.name) || id), order: stored ? stored.order : undefined });
    }
    return out;
  };
  const applyMainFormOrder = async (entityLogical, idOfForm) => {
    const mains = declaredMainForms(attemptState.orderSpec, entityLogical);
    if (!mains.length || ordersByHand(attemptState.orderSpec, entityLogical)) return;
    const entityName = mains[0].entity;
    const q = (f) => `'${f.name || `${entityName} form`}'`;
    const warn = (m) => { if (typeof opts.warn === 'function') opts.warn(m); };
    const planned = plannedMainFormSequence(attemptState.orderSpec, entityLogical);
    if (!canOrderForms()) {
      runner.skip('forms', `form order for ${entityName} (this SDK cannot read or write a form's order)`);
      return;
    }
    if (planned) {
      const notBuilt = mains.filter((f) => !idOfForm.get(f));
      if (notBuilt.length) {
        runner.skip('forms', `form order for ${entityName} (${notBuilt.map(q).join(', ')} not built in this run)`);
        return;
      }
      const listed = listedMainForms(attemptState.orderSpec, entityLogical);
      const head = listed && listed.length ? listed : planned.slice(0, 1);
      const more = mains.length - head.length;
      await runBestEffort(runner, 'forms', `form order for ${entityName}: ${head.map(q).join(' > ')}${more ? `, then ${more} more` : ''}`, async () => {
        const stored = new Map();
        for (const f of mains) stored.set(f, await provision.getFormSecurityRoles(idOfForm.get(f)));
        const current = new Map(mains.map((f) => [f, stored.get(f) ? stored.get(f).order : undefined]));
        const sequence = plannedMainFormSequence(attemptState.orderSpec, entityLogical, current);
        for (let i = 0; i < sequence.length; i += 1) {
          if (current.get(sequence[i]) === i) continue;
          await writeFormOrder(idOfForm.get(sequence[i]), i, stored.get(sequence[i]));
        }
        // A form this spec does not declare is never written — but one whose order does not put it
        // after the first form can still be what the table opens with. Say so now; `--verify` checks
        // the order the platform actually serves. The order above is already written, so a table form
        // that cannot be read here (another publisher's, say) costs this warning, not the step.
        let others = [];
        try {
          others = await otherMainForms(entityLogical, new Set(mains.map((f) => normalizeFormId(idOfForm.get(f)))));
        } catch (err) {
          warn(`'${entityName}': could not read its other Main forms to check that none comes before ${q(sequence[0])} (${(err && err.message) || err}); \`--verify\` checks the order the platform serves.`);
        }
        for (const o of others.filter((x) => Number.isFinite(x.order) && x.order <= 0)) {
          warn(`'${entityName}': Main form '${o.name}', which this spec does not declare, has form order ${o.order} — not after ${q(sequence[0])} (0) — so the platform may open the table with it. Move it down in Maker (Form settings > Form order), or declare it in forms[] and list it in entities[].mainFormOrder.`);
        }
      }, opts.warn, `could not set the Main Form Set order of '${entityName}'`);
      return;
    }
    // A Main form this run CREATED on this table was created already after the table's other Main forms
    // (createInPlace, below): its order was part of the create. What is left is to say what that means.
    const created = mains.filter((f) => idOfForm.get(f) && createdFormsThisRun.has(normalizeFormId(idOfForm.get(f))));
    if (!created.length) {
      runner.skip('forms', `form order for ${entityName} (no new Main form — its order is left as it is)`);
      return;
    }
    await runBestEffort(runner, 'forms', `form order for ${entityName} (${created.map(q).join(', ')} after its other Main forms)`, async () => {
      const list = created.map(q).join(', ');
      const plural = created.length > 1;
      const snapshot = await appendSnapshotFor(entityLogical);
      if (snapshot.error) {
        warn(`'${entityName}': could not read its other Main forms (${(snapshot.error && snapshot.error.message) || snapshot.error}), so ${list} ${plural ? 'were' : 'was'} created at the end of the form order (order ${APPEND_FALLBACK_ORDER} and up). Check the order in Maker (Form settings > Form order).`);
        return;
      }
      const unplaced = created.filter((f) => !createdInPlace.has(f));
      if (unplaced.length) {
        warn(`'${entityName}': ${unplaced.map(q).join(', ')} ${unplaced.length > 1 ? 'were' : 'was'} created without a form order the build could set, so ${unplaced.length > 1 ? 'they' : 'it'} may come first. Set the order in Maker (Form settings > Form order), or declare the table's order with entities[].mainFormOrder.`);
      }
      if (snapshot.base < 0) {
        warn(`'${entityName}': none of its other Main forms has a form order, so ${list} now come${plural ? '' : 's'} first — users without a remembered form open the table with ${q(created[0])}. To keep the form it opened with, set forms[].isDefault or entities[].mainFormOrder, or set the order in Maker (Form settings > Form order).`);
        return;
      }
      // A form with no order at all is served after every form that has one, so the new form(s) come before
      // it — and a user whose roles do not offer them an ordered form, and who therefore opened that one,
      // now opens the new form instead.
      const unranked = snapshot.others.filter((o) => !Number.isFinite(o.order));
      if (unranked.length) {
        warn(`'${entityName}': ${list} now come${plural ? '' : 's'} before ${unranked.map((o) => `'${o.name}'`).join(', ')}, which ${unranked.length > 1 ? 'have' : 'has'} no form order (a form without one is served after every form that has one) — so a user who opened ${unranked.length > 1 ? 'one of them' : 'it'} may now open ${q(created[0])}. To keep ${unranked.length > 1 ? 'their' : 'its'} place, give ${unranked.length > 1 ? 'them' : 'it'} an order in Maker (Form settings > Form order), or declare the table's order with entities[].mainFormOrder.`);
      }
    }, opts.warn, `could not check the place of the new Main form(s) of '${entityName}'`);
  };

  // AB#6736948 — a Main form the build CREATES on a table whose order it does not set is created already
  // after the table's other Main forms. Its order is written into the new form's own <DisplayConditions>
  // (the SDK gives every new form one, with no Order, in its root bag) BEFORE the first push, so the order
  // is part of the create: no interrupted run and no later failure can leave the form without one, which
  // can put it ahead of the form the table opens with. A separate write after the create, as first tried,
  // left exactly that on any failure between the two — and a later build cannot tell the form is new.
  //
  // The place is (highest order among the table's other Main forms) + 1 + (the form's index among the
  // spec's Main forms of that table), so several new forms keep spec order without coordinating (the
  // gaps are harmless: the order only sorts). The other forms are read ONCE per table, and every creator
  // awaits that one read before its own push, so no form this run creates is in it.
  const APPEND_FALLBACK_ORDER = 100000;
  const appendSnapshots = new Map(); // entity -> Promise<{ others, base } | { error }>
  const appendSnapshotFor = (entityLogical) => {
    if (!appendSnapshots.has(entityLogical)) {
      appendSnapshots.set(entityLogical, otherMainForms(entityLogical, new Set()).then(
        (others) => {
          const orders = others.map((o) => o.order).filter(Number.isFinite);
          return { others, base: orders.length ? Math.max(...orders) : -1 };
        },
        (error) => ({ error })
      ));
    }
    return appendSnapshots.get(entityLogical);
  };
  const createdInPlace = new Set(); // spec form entries whose create carried their order
  const createInPlace = async (formId, specForm) => {
    if (!specForm || !isMainForm(specForm) || !canOrderForms()) return;
    const entityLogical = String(specForm.entity || '').toLowerCase();
    if (plannedMainFormSequence(attemptState.orderSpec, entityLogical) || ordersByHand(attemptState.orderSpec, entityLogical)) return;
    const snapshot = await appendSnapshotFor(entityLogical);
    const idx = Math.max(0, declaredMainForms(attemptState.orderSpec, entityLogical).indexOf(specForm));
    // Unreadable neighbours: put it past any order Maker assigns (the step says so).
    const order = snapshot.error ? APPEND_FALLBACK_ORDER + idx : snapshot.base + 1 + idx;
    // The root bag of a new form, as the SDK builds it (abridged):
    //   { "c": [ { "i": 1, "node": { "n": "header", … } }, { "i": 2, "node": { "n": "footer", … } },
    //            { "i": 3, "node": { "n": "DisplayConditions", "a": [["FallbackForm", "true"]],
    //                                "c": [{ "n": "Everyone", "a": [], "c": [] }] } } ] }
    // Only the Order attribute is added; the node is replaced whole through the generic surface, as the
    // form-events region is (wireFormEvents).
    const art = await provision.getArtifact('form', formId);
    const bag = (art && art.bag && Array.isArray(art.bag.c)) ? art.bag.c : [];
    const at = bag.findIndex((e) => e && e.node && e.node.n === 'DisplayConditions');
    if (at < 0) return;
    const entry = JSON.parse(JSON.stringify(bag[at]));
    const attrs = Array.isArray(entry.node.a) ? entry.node.a : [];
    // The SDK gives a new form no Order, so it is added first, as Maker's own file has it. A node that already
    // carries one (an earlier SDK gave every new form Order "0") has it replaced, not repeated.
    const has = attrs.some((p) => Array.isArray(p) && p[0] === 'Order');
    entry.node.a = has ? attrs.map((p) => (Array.isArray(p) && p[0] === 'Order' ? ['Order', String(order)] : p)) : [['Order', String(order)], ...attrs];
    await provision.updateElement('form', formId, `/bag/c/${at}`, entry);
    createdInPlace.add(specForm);
  };
  // An ordinary view create an earlier run stopped with its outcome unknown is sent again at its own id, never minted afresh (lib/ordinary-view-continuation.js). Made on an ordinary view's first lookup, so a build with none loads, reads and writes nothing more; the language is read by a proof alone.
  let views = null; const viewCreates = { resolve: (...a) => (views = views || require('../push-outcome.js').viewCreatesIn({ dir: applyWorkspaceOf(opts), env: opts.env, app: appUniqueName(spec), solution: sol.uniqueName, sdk: provision, prove: (job) => require('../ordinary-view-proof.js').proveViewCreate({ ...job, language: opts.preResolvedLanguageCode || opts.languageCode || undefined }) }, (scope) => require('../ordinary-view-continuation.js').forBuild(scope))).resolve(...a), kept: (d) => views && views.kept(d), drafted: (d, made) => (views ? views.drafted(d, made) : made), push: (d, send, what) => (views ? views.push(d, send, what) : send()), lost: (d, error, what) => (views ? views.lost(d, error, what) : require('../push-outcome.js').unansweredCreateHalt(error, what) || error) };
  const buildArtifact = (type, def, meta) => runner.run(`${type}s`, `${type} "${def.name}"`, async () => {
    // Update-in-place: editing a deployed spec must land, so a form is reconciled (fields +
    // sub-grids) and a view has its columns reconciled, instead of the artifact being reused
    // unchanged (the old behavior silently dropped every edit while still reporting success).
    if (type === 'form') {
      // Reconcile onto our OWN spec-named form (create it on first build, update it on re-runs) —
      // never onto the entity's stock "Information" form. The stock form can't be deleted (every
      // table must keep one main form), so reconciling onto it would attach the spec's subgrids +
      // parent lookups to an un-deletable form and strand references that block teardown. Gap 2 is
      // instead handled by making our form the entity's default (see promoteDefaultForm below).
      // #796: a lookup that FAILED is never "no form": only an answer with no row is. The stock Main form the platform makes with
      // every table is named "Information", and an earlier attempt may have made the spec's form, so taking a failure for a miss
      // creates a second form of the same name. On a table this invocation created, the metadata-cache lag is read again in place
      // (readFresh); any other failure — the same answer for a table that was there before, another table's, another code — stops
      // the step with the service's answer, and nothing is created.
      const existingId = await readFresh(def.entityLogicalName, () => resolveExistingFormId(provision, def, { tableNotInCache: 'fail' }));
      if (existingId) return await reconcileForm(existingId, def);
    } else if (type === 'view') {
      if (meta && meta.declared) {
        // A declared view (views[].reconcile "declared", engine/features/views/reconcile.js) is resolved, created through the creation port and
        // edited by its helper; it never falls through to the create below, which would bypass the port.
        const planArgs = { view: meta.specView, sdk: provision, resolveValue: meta.resolveValue, primaryName: meta.primaryName };
        const stableKey = declaredViewKey(meta.specView);
        const planView = () => planStable(stableKey, () => planFresh(def.entityLogicalName, () => planViewReconcile(planArgs, stableCtx)));
        if (run.stable && run.stable.settle && run.stable.protects('view', stableKey)) {
          // With a store: settled as one managed group (lib/creates-stable-build.js settle), whose membership is made before
          // the commit, and whose table publish is paid through the managed coverage protocol.
          const out = await run.stable.settle({
            kind: 'view', key: stableKey, phase: 'views', label: `view ${stableKey}`, halt: managedStop, client: provision.dataverse,
            sendObserver: opts.sendObserver || null, authorizedAdoption: featureCtx.authorizedAdoption, pinned: !!(meta.specView && meta.specView.viewId),
            planOnce: async () => {
              const first = await planView();
              return refuseUnsentCopy('view', 'view', approvalKey('view', first.key), first.viewId, first, planView);
            },
            applyPlan: (p, creates) => applyViewReconcile(p, { sdk: provision }, creates ? { ...stableCtx, creates } : stableCtx),
            onUnsettled: (p, res) => resetUnsettledCopy('view', p.viewId, p, res),
            ensureMember: (id, createdNow, membership) => (membership ? (createdNow ? membership.addSolutionComponent({ componentId: id, componentType: COMPONENT_TYPE.view, solutionUniqueName: sol.uniqueName }) : ensureSolutionComponent(membership, solutionMembers, { componentId: id, componentType: COMPONENT_TYPE.view, solutionUniqueName: sol.uniqueName }, { table: def.entityLogicalName })) : createdNow // a sender the lifecycle hands carries the add, the checked one included
              ? provision.addSolutionComponent({ componentId: id, componentType: COMPONENT_TYPE.view, solutionUniqueName: sol.uniqueName })
              : ensureInSolution(id, COMPONENT_TYPE.view, def.entityLogicalName)),
          });
          throwFreshLag(def.entityLogicalName, out.r);
          const { ok } = settleStableResult('views', `view ${out.plan.key}`, out.r);
          if (!out.managed) await resetUnsettledCopy('view', out.plan.viewId, out.plan, out.r);
          if (!ok) return null;
          if (!out.managed) warnUnadopted('view', out.plan.viewId, out.plan, out.r);
          const made = out.r.saved.find((s) => s.created);
          if (made) noteSaved(def.entityLogicalName, `view ${def.name}`);
          // A bound view this run proved as it is — the planner answered noChange for a row the store binds (bindUnchanged), nothing
          // was refused, unknown or saved — gives its table no reason to be published in the publish phase (unchangedManagedViews).
          // An unadopted look-alike (noChange without bindUnchanged) keeps asking, as before.
          const settled = out.r || {};
          if (out.plan && out.plan.action === 'noChange' && out.plan.bindUnchanged === true && !(settled.saved || []).length && !(settled.refused || []).length && !(settled.unknown || []).length && (settled.unchanged || []).some((u) => u && u.key === stableKey)) noteUnchangedManagedView(def.entityLogicalName, stableKey);
          await commitSettledPublishes();
          return made ? made.id : out.plan.viewId;
        }
        const firstPlan = await planView();
        const plan = await refuseUnsentCopy('view', 'view', approvalKey('view', firstPlan.key), firstPlan.viewId, firstPlan, planView);
        const r = await applyViewReconcile(plan, { sdk: provision }, stableCtx);
        throwFreshLag(def.entityLogicalName, r);
        const { ok } = settleStableResult('views', `view ${plan.key}`, r);
        await resetUnsettledCopy('view', plan.viewId, plan, r);
        const created = r.saved.find((s) => s.created);
        // Before the !ok check: a created row exists even when its read-back failed, so it joins the solution. That is not a
        // publication: only a clean settlement schedules one.
        if (created) await provision.addSolutionComponent({ componentId: created.id, componentType: COMPONENT_TYPE.view, solutionUniqueName: sol.uniqueName });
        if (!ok) return null;
        if (created) noteSaved(def.entityLogicalName, `view ${def.name}`);
        await commitSettledPublishes();
        return created ? created.id : plan.viewId;
      }
      const existingId = await viewCreates.resolve(def, () => readFresh(def.entityLogicalName, () => provision.findArtifact('view', { name: def.name, entity: def.entityLogicalName })));
      if (existingId) return await reconcileView(existingId, def, !!(meta && meta.authoredQuery));
    }
    // A form cannot be created from a full authored definition (the adapter's createDefault
    // serializes authored tabs BEFORE minting ids and throws on the id-less cells); build its body
    // through the generic surface instead (createFormShell), then place sub-grids. Other artifact
    // types (view/chart/command/dashboard/app) still serialize unchanged from a full createArtifact.
    let id;
    if (type === 'form') {
      id = await createFormShell(def);
      createdFormsThisRun.add(normalizeFormId(id));
      // AB#6736948: on a table whose order the build does not set, the form is created in its place.
      await createInPlace(id, meta && meta.specForm);
      await addSubgrids(id, def, null);
    } else id = (viewCreates.kept(def) || viewCreates.drafted(def, await provision.createArtifact(type, def))).id;
    let pushed; try { pushed = await viewCreates.push(def, () => provision.pushArtifact(type, id, type === 'view' ? { recoverLostView: 'adoptExact' } : undefined), { type, id, name: def.name }); } catch (error) { throw viewCreates.lost(def, error, { type, id, name: def.name }); } pushed = requireSuccessfulPush(pushed, `${type} ${def.name}`, opts.warn, { ownCreate: true }); // awaited here, unwrapped, so a healthy push costs no promise turn and the build's writes keep their recorded order; a view this run's SDK just drafted may be adopted by one read of its id when the create's answer was lost — never re-sent; a form is not (it stops with its id); an answer that says nothing of whether the create ran (502/503/504, a timeout) stops it too, never run again under a new id, and a stopped view's id is kept for the maker's rerun
    noteSaved(def.entityLogicalName, `${type} ${def.name}`);
    await provision.addSolutionComponent({ componentId: pushed.id, componentType: COMPONENT_TYPE[type], solutionUniqueName: sol.uniqueName });
    return pushed.id;
  });

  // 4b. Enrich the auto-generated default "Active/Inactive <Entity>" system views (Dataverse ships
  // them with only the primary column). One step per enrichable entity; opt out per-entity with
  // enrichDefaultViews:false. Author-declared views (also querytype 0) are excluded by id; the SDK
  // owns the default-view resolution + fetch/setViewColumns/push/publish mechanics.
  //
  // When this build publishes at the end (phase 8), the enrichment's own publish is deferred to that
  // phase's single envelope: every enriched table used to be published twice, and each PublishXml
  // costs ~2-2.5 s even with nothing pending (measured by the SDK). The deferred call returns the
  // views whose saves still owe that publish (`pendingPublish`), and a call that fails part-way
  // carries the same record on its error. Without --publish nothing is deferred: the SDK publishes
  // the enrichment itself, as before. What is still owed when a phase halts leaves with the halt
  // (runSdkBuild), and the caller publishes it once no retry follows (settleOwedPublishes).
  //
  // The saved default views are named in the table's owed record, whether the enrichment makes the record or
  // joins one an authored view's reconcile already made (oweTablePublish): the SDK reports a view as pending only
  // when its push SAVED, so the name is there whenever the enrichment saved, which the SDK does on every build (an
  // unchanged rebuild re-sends both generated views with identical content), and a failed publish then says that the
  // generated Active/Inactive pair is not live either.
  const deferDefaultViewPublish = publishInPhase8;
  const recordOwed = (logical, record) => {
    for (const pending of (record && record.pendingPublish) || []) {
      const first = (pending.artifacts || [])[0];
      if (first && first.id) oweTablePublish(logical, first.type || 'view', first.id, `default views of ${logical}`);
    }
  };

  // 5. Charts (independent -> parallel; built before forms so a form could reference one).
  // Chart DEFINITION edits are not applied in place on a rebuild (there is no SDK chart-update
  // path yet), so an existing chart is skipped WITH A REASON rather than silently reported as
  // (re)built — recreate the chart to change it. New charts are created + added to the solution.
  //
  // Charts whose ENTITY should be published at the end. Keyed by entity so one publish covers it,
  // and holding the artifact id because `publishArtifact` requires the artifact to be
  // WORKSPACE-RESIDENT: it goes readRaw -> readLocal, which throws ArtifactNotFoundError rather
  // than lazily fetching. `findArtifact` does NOT populate the workspace, so an existing chart is
  // only publishable once something has created or fetched it. Recording it here — at the two
  // points that actually put it in the workspace — is what keeps phase 8 from handing publish an
  // id it cannot resolve. It is also the right SEMANTICS: publish exactly the entities whose charts
  // this run changed.
  const chartsToPublish = new Map();
  run.chartsToPublish = chartsToPublish;

  // A declared workflow's attempt (a business rule's, family 'rule', or a process flow's, 'bpf') that is still waiting to be proved
  // when its declaration has left the spec (the entry was removed, or no longer says reconcile "declared"). Nothing in this run will
  // finish it, so it is not dropped silently: the run ends incomplete (managed-not-settled) with what to do, and the legacy path of
  // the same phase writes nothing it could collide with. Every write of a declared workflow is recorded as an effect before it is
  // sent, so an attempt whose effects all still say definitely-unsent changed nothing and holds nothing: it is only noted, and it
  // finishes if the declaration comes back.
  //
  // The fence is the row the attempt holds AND the table and name it declared. The row id alone is not enough: a create whose
  // answer was lost may not be visible yet (or may arrive after this run reads), so a legacy entry of the same name would find no
  // row and create a second one beside it. The name is compared without case, as the service's `name eq` filter compares it. The
  // attempt keeps the declaration it was prepared from (managed-bindings.js prepareAttempt `declaration`); one that names no
  // readable table and name fences every legacy entry of its family, never none.
  //   heldName(table, name)  the key of the attempt fencing that table and name, before any legacy read or create
  //   heldRow(ids)           the key of the attempt holding one of those row ids (a held row renamed to another entry's name)
  //
  // A removed declaration whose row is GONE has a way out, since putting the entry back cannot settle a row that no longer exists:
  // the group is retired (managed-bindings.js retireAbsentGroup), with a notice, when a fresh read by the row's exact id, made in
  // this run, answers not found (readWorkflowRowPresence). Two shapes reach it:
  //   - a removed attempt whose every effect is settled (confirmed, fulfilled, or definitely-unsent with no dispatch token), for
  //     example a confirmed create whose activation was never sent: retired with its attempt (attemptToken), at the generation of
  //     the committed group it is based on, or null when nothing was ever committed. The store also needs a record that nothing
  //     the attempt sent outside its journal can still land (its own create confirmed by a read, or a send window that counted no
  //     possible send), and refuses it otherwise: such an attempt stays on its recovery path;
  //   - a committed group with no attempt and no effect, whose declaration was removed: retired at its generation. A present row
  //     keeps it as it is (verify still checks it); one that cannot be read keeps it too, with a warning;
  //   - an attempt on a committed group whose own record says nothing was sent (prepared with nothing planned, or a send window
  //     that counted no possible send, managed-bindings.js attemptProvenUnsent), such as a change of the security roles alone
  //     that failed before it committed: retired with its attempt even with an empty journal, the store making the same checks.
  //     A fresh create that sent nothing has no row to read and is only noted.
  // An attempt with an effect that may have been sent and is not proved (dispatching, unconfirmed) is held without a read: no
  // answer about the row now can say what that send will do. A row that is present, and a read that is unreadable, refused or
  // malformed, keep the hold above, unchanged. A retirement the store refuses, or that fails or cannot be observed, could not be
  // confirmed: the key is held for the rest of this invocation (its row, its declared table and name, and those of any attempt
  // the store file now holds for it), the run ends incomplete, and the next invocation rereads the durable result. Workflows
  // have one layer (no saved and published pair), so the one exact read is the whole proof. The store is observed BEFORE that
  // read and the retirement is made against that observation (retire, below), so a managed write that lands during the read
  // keeps the group. The retirement says the row was proved gone and the group dropped, never that an activation or any other
  // change was made.
  const settledEffect = (e) => e && (e.state === 'confirmed' || e.state === 'fulfilled' || (e.state === 'definitely-unsent' && (e.dispatchToken === null || e.dispatchToken === undefined)));
  const holdRemovedWorkflowAttempts = async (family, declaredKeys, { phase, noun, short, entries }) => {
    const rows = new Map();
    const names = new Map();
    let all = null;
    // The one place a removed declared workflow is retired. The order is the store's contract (managed-bindings.js
    // observeRetirement, then retireAbsentGroup): observe the group, THEN read its row fresh by its exact id, THEN retire against
    // that observation. The proof that the row is gone holds only for the group as it was when the read began: another run that
    // settles, re-sends or re-creates it while the read is on the wire (an effect dispatched or confirmed, a send counted) may put
    // the row back after the 404, so the store rereads its file under its lease and refuses (managed-binding-generation-conflict,
    // nothing written) any group, attempt or effect that moved since the observation. An observation taken after the read would
    // prove nothing, so a refusal is never retried here with a fresh one: the key is held for the rest of this run (holdUnconfirmed)
    // and a later run observes and reads again. The generation is the one this sweep decided on (`unit`), so a group committed
    // again since is refused as well.
    const retire = async (unit, rootId, attemptToken) => {
      let observation;
      try {
        ({ observation } = bindingGroups.store.observeRetirement({ family, key: unit.key }));
      } catch (err) {
        return { kept: `the binding store could not be observed before its row was read (${(err && err.code) || 'error'}: ${(err && err.message) || String(err)})`, unconfirmed: true };
      }
      const read = await readWorkflowRowPresence(provision, opts.env, rootId);
      if (read.state !== 'absent') return { kept: read.state === 'present' ? 'its row is still there' : `its row could not be read (${read.why})` };
      try {
        bindingGroups.store.retireAbsentGroup({
          family, key: unit.key, generation: unit.group ? unit.group.generation : null, rootId,
          evidence: { kind: 'root-absent', rootId, row: 'not-found' },
          observation,
          ...(attemptToken ? { attemptToken } : {}),
        });
      } catch (err) {
        // Refused (the group moved since the observation) or failed after the file was replaced: either way this run does not
        // know the durable result, so the caller holds the key (`unconfirmed`) instead of reading the cached store again.
        return { kept: `the binding store did not confirm the retirement (${(err && err.code) || 'error'}: ${(err && err.message) || String(err)})`, unconfirmed: true };
      }
      if (typeof opts.warn === 'function') {
        opts.warn(`managed-root-retired: declared ${noun} "${unit.key}": its row ${rootId} is gone (a read by its exact id answered not found) and the spec no longer declares it, so the build no longer manages it. This run sent nothing for it; the notice says only that the row is gone, not that any change of it was made.`);
      }
      return { retired: true };
    };
    // Hold a key's row and its declared table and name for the rest of this run (heldRow / heldName below).
    const hold = (key, rootId, d) => {
      if (rootId) rows.set(String(rootId).toLowerCase(), key);
      if (d && typeof d.entity === 'string' && d.entity && typeof d.name === 'string' && d.name) names.set(`${d.entity.toLowerCase()}|${d.name.toLowerCase()}`, key);
      else if (!all) all = key;
    };
    const rootIdOf = (x) => (x && x.root && typeof x.root.id === 'string' ? x.root.id.toLowerCase() : null);
    // A retirement this run could not confirm: another run may have moved the group after this one observed it (retired it,
    // prepared a new attempt for the key, re-created its row), or the store failed after the file was replaced, and this run's
    // cached store shows none of it. So the key stays held for the rest of this invocation, with every attempt the store file
    // now holds for it (a fresh create of the same name included; a file that cannot be reread fences every legacy entry of the
    // family), the run ends incomplete, and the next invocation rereads the durable result.
    const holdUnconfirmed = (key, rootId, declaration, why) => {
      hold(key, rootId, declaration);
      try {
        for (const a of bindingGroups.store.refresh().envelope.attempts || []) if (a && a.family === family && a.key === key) hold(key, rootIdOf(a), a.declaration);
      } catch {
        if (!all) all = key;
      }
      markIncomplete({
        phase,
        code: 'managed-not-settled',
        message: `declared ${noun} "${key}": the spec no longer declares it, and its retirement could not be confirmed (${why}); this run wrote nothing to it and keeps its row, table and name held, and the next invocation rereads the durable result.`,
      });
    };
    if (bindingGroups && bindingGroups.store) {
      const snap = bindingGroups.store.snapshot();
      const envelope = snap.envelope;
      const unitOf = new Map(snap.units().filter((u) => u.family === family).map((u) => [u.key, u]));
      for (const a of envelope.attempts || []) {
        if (!a || a.family !== family || declaredKeys.has(a.key)) continue;
        const owned = (envelope.workflowEffects || []).filter((e) => e && e.attemptToken === a.token);
        const sent = owned.some((e) => e.state !== 'definitely-unsent');
        const unit = unitOf.get(a.key);
        const rootId = rootIdOf(a);
        if (!sent) {
          // An attempt on a committed group whose record says nothing was sent (prepared with nothing planned, or a send window
          // that counted no possible send with every effect unsent), for example a change of the security roles alone that
          // failed before it committed, holds the committed row: once that row is gone it is retired here, with its attempt,
          // even with an empty journal. The store makes the affirmative-record, generation, token and observation checks; an
          // empty journal is not taken as permission. A fresh create that sent nothing has no committed group and no row to
          // read, so it is only noted, as before.
          if (unit && !unit.invalid && unit.group && rootId && ((a.phase === 'prepared' && a.expected === null) || attemptProvenUnsent(a, envelope.workflowEffects || []))) {
            const outcome = await retire(unit, rootId, a.token);
            if (outcome.retired) continue;
            if (outcome.unconfirmed) {
              holdUnconfirmed(a.key, rootId, a.declaration, outcome.kept);
              continue;
            }
          }
          if (typeof opts.warn === 'function') opts.warn(`declared ${noun} "${a.key}": an earlier run prepared it and sent nothing, and the spec no longer declares it, so nothing is done for it.`);
          continue;
        }
        let why = null;
        // Only an attempt with a journal is retired: one whose journal is empty has no recorded effect to show what it sent, and
        // its send window (absent, or counting a possible send) cannot say nothing landed, so it is never retired here.
        if (unit && !unit.invalid && rootId && owned.length && owned.every(settledEffect)) {
          const outcome = await retire(unit, rootId, a.token);
          if (outcome.retired) continue;
          if (outcome.unconfirmed) {
            holdUnconfirmed(a.key, rootId, a.declaration, outcome.kept);
            continue;
          }
          why = outcome.kept;
        }
        hold(a.key, rootId, a.declaration);
        markIncomplete({
          phase,
          code: 'managed-not-settled',
          message: `declared ${noun} "${a.key}": an earlier run's change of this ${short} is still waiting to be proved, and the spec no longer declares it, so this run did not finish it and wrote nothing to it${why ? ` (it is not retired: ${why})` : ''}. Put its ${entries} entry back with reconcile "declared" and run the build again; once that run settles it, the entry can be removed.`,
        });
      }
      for (const unit of unitOf.values()) {
        if (declaredKeys.has(unit.key) || unit.invalid || unit.attempt || unit.effects.length || !unit.group) continue;
        const rootId = rootIdOf(unit.group);
        if (!rootId) continue;
        const outcome = await retire(unit, rootId);
        if (outcome.retired) continue;
        if (outcome.unconfirmed) {
          holdUnconfirmed(unit.key, rootId, unit.group.originalDeclaration, outcome.kept);
          continue;
        }
        if (outcome.kept !== 'its row is still there' && typeof opts.warn === 'function') {
          opts.warn(`declared ${noun} "${unit.key}": the spec no longer declares it, and it stays in the binding store: ${outcome.kept}. A later run reads it again.`);
        }
      }
    }
    return {
      heldName: (table, name) => all || names.get(`${String(table).toLowerCase()}|${String(name).toLowerCase()}`),
      heldRow: (ids) => (ids || []).map((id) => rows.get(String(id).toLowerCase())).find(Boolean),
    };
  };
  let mainFormsP;
  const resolvedMainForms = () => mainFormsP || (mainFormsP = resolveMainForms(provision.dataverse, spec, result.created.formIds));
  run.resolvedMainForms = resolvedMainForms;

  // 7c. AI features (opt-in via spec.ai). Enable app-level agents + configure per-table row
  //     summaries. `setAppAiFeatures` never throws — every outcome arrives as data in a bucket.
  // Features the SDK did not put in `applied`, deferred for a post-publish re-issue (see inside the
  // ai-features phase for why the verdict cannot honestly be decided at write time).
  const pendingAiReconfirm = [];

  // What the steps of this attempt share (createAttemptState, attempt-state.js), handed to every step of BUILD_STEPS. Every statement that reads an
  // option, the environment or an earlier phase's output runs where it always ran: the members a step makes (createdTables,
  // retryFreshRead, entitySetFor, orderSpec, and what a phase writes for a later one) start empty and are set by that step. What is
  // NOT at its old position: the declarations that used to sit between phases — the helper closures, and the values made from no read
  // (fieldSecurityIds, appendSnapshots, createdInPlace, chartsToPublish, the fallback form order, the cached default-view defer flag,
  // mainFormsP, pendingAiReconfirm) — are now made above, before the first step, and so are the four initial values below (dataModel,
  // appWasExisting, createAppWithPages, appPublishedByPublishPhase). They are private allocations that send nothing and read nothing
  // the old positions did not, but a build that stops early has made them all, where it used to have made only those before its stop.
  const attemptState = createAttemptState({
    publication: ops ? ops.publication : undefined, workflow: ops ? ops.workflow : undefined, sol, managedArtifacts, owed, runner, bindingReadsOfAttempt, checkLabelLanguagesEarly, result, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, settleFeatureResult, bindingGroups, managedStop, stable: run.stable, stableCtx, managedTables, tablePublication, isRouted, settleStableResult, planStable, configurationRun, commandStateRun, unconfirmedWebResources, sayViewLabel, preflightResolved, solutionMembers, ensureInSolution, declaredWorkflowStop, settleManagedResult, publishInPhase8, publishReconciled, commitSettledPublishes, publishTablesBeforeApp, appWriters, appPublication, markIncomplete, ensureThemeApplied, savedOnTable, noteSaved, noteDescribed, viewAsksForTable, readFresh, planFresh, throwFreshLag, fieldSecurityIds, hasQuickView, wireFormEvents, fetchFormForWiring, reportLayoutSkip, firstFieldSectionRowsPointer, promoteDefaultForm, applyMainFormOrder, buildArtifact, deferDefaultViewPublish, recordOwed, chartsToPublish, holdRemovedWorkflowAttempts, resolvedMainForms, pendingAiReconfirm,
    // 2. Data model — idempotent. Discover existing tables/columns/relationships via the SDK
    //    (find*/fetch*), then create only what's missing. Captures entitySetName for every
    //    entity (fresh -> createTable result, existing -> findTables hit).
    dataModel: { entities: {}, globalChoiceIds: {}, statusReasonValues: {}, columns: {}, relationships: [], lookupLabels: {} },
    // Tracks whether the app-shell phase REUSED an already-deployed app (edit flow / retry) vs created a
    // fresh one. The pages phase needs this for two reasons: (1) the destructive-removal gate must run for
    // an EXISTING app even when the new spec has zero pages (an existing app may still reference live pages
    // the spec dropped); (2) for an existing app the sitemap write is DEFERRED entirely to the pages
    // finalizer (below), so the finalizer must run for an existing app regardless of page subareas.
    appWasExisting: false,
    // Set by the app step when it leaves the create of a NEW app to the pages phase, because the app's navigation holds only page entries
    // (pagesFirstRule): the pages are created first, and this makes the app with them already in its first navigation.
    createAppWithPages: null,
    // Set by the publish phase when it published the app: an override the SDK saved in the app's unpublished layer
    // (`pendingPublish`) is then in force, and only needs proving (8b), not writing again.
    appPublishedByPublishPhase: false,
    createdTables: undefined,
    retryFreshRead: undefined,
    entitySetFor: null,
    orderSpec: undefined,
  });
  run.attemptState = attemptState;
  await driveBuildSteps(BUILD_STEPS, callInputs, attemptState);

  // 8b. AI feature re-issue + re-confirmation. An app-scope setting write lands in the app's UNPUBLISHED
  //     layer, which the published `appsettings` projection cannot show: measured live on two different
  //     apps, the write used to come back `notPersisted` with no override row at ALL, while fetching +
  //     publishing that same app and re-issuing the identical call produced every feature `applied` with
  //     real rows holding the requested values. The SDK now reads the unpublished layer and calls a
  //     saved-but-unpublished feature `applied` with `pendingPublish`; rebucketPendingPublish files it as
  //     the plugin's own `pendingPublish` bucket, because it is not in force until a publish. Such a
  //     feature needs the PUBLISH, not a second write, so it is published here unless the publish phase
  //     already did that. Anything the SDK did not save at all is RE-ISSUED after the publish, as before.
  //     Then the override row is PROVED for whatever is left. A re-issue's own `pendingPublish` is filed
  //     the same way: a publish that failed, or could not be confirmed, leaves the row in the unpublished
  //     layer, and that is not "applied". This pass can only ever UPGRADE a feature, never hide a real
  //     failure.
  if (pendingAiReconfirm.length) {
    const flags = resolveAiFlags(spec);
    const appUnique = appUniqueName(spec);
    const BUCKET_LABELS = {
      notPersisted: ['NOT PERSISTED', 'Dataverse accepted the write but no app-scope override holding the requested value was observed'],
      // Distinct wording from NOT PERSISTED on purpose: both mean the override row is absent, but
      // `skipped` carries a diagnosis the operator can ACT on — an environment admin has to turn the
      // feature on before any app can. The SDK's own per-feature `reason` names the gate and its
      // value, and it is preferred over this text wherever it is present.
      skipped: ['ADMIN GATE OFF', 'the write was issued, no app-scope override appeared, and the feature\u2019s org readiness gate reads off \u2014 an environment admin must enable it first'],
      unverified: ['UNVERIFIED', 'the write was issued but could not be confirmed \u2014 verify manually before relying on it'],
      failed: ['FAILED', 'the write threw'],
      // The SDK proved the row, in the app's unpublished layer; this is what is left to say when no publish
      // has since put it in force (or its publish could not be confirmed by reading the row back).
      pendingPublish: ['NOT YET PUBLISHED', 'the override is saved but not in force: it takes effect once the app is published, and the published row could not be read back'],
    };
    // Replicate the sequence proven to work live, in order: fetch the app (so the workspace holds the
    // server's copy), publish it, then write. Each step is best-effort — a failure here must not fail
    // the build, it just leaves the original non-success verdict standing and reported.
    //
    // A feature the SDK SAVED but flagged `pendingPublish` is not written again: its row is already in the
    // unpublished layer, so a second write would only save it again. It needs the publish — and not even that
    // when the publish phase has published the app this run. The proof below reads the row where the runtime
    // does, so whatever the publish did not put in force is reported, never claimed.
    const retryApplied = new Set();
    // Features whose re-issue the SDK saved in the unpublished layer only, with its reason for saying so.
    const retryPending = new Map();
    if (result.created.app) {
      const retryFlags = {};
      let owesPublish = false;
      for (const p of pendingAiReconfirm) {
        if (p.bucket === 'pendingPublish') {
          if (!attemptState.appPublishedByPublishPhase) owesPublish = true;
          continue;
        }
        if (flags && Object.prototype.hasOwnProperty.call(flags, p.feature)) retryFlags[p.feature] = flags[p.feature];
      }
      const rewrite = Object.keys(retryFlags).length > 0;
      if (rewrite || owesPublish) {
        try {
          await provision.fetchArtifact('app', result.created.app);
          const again = noteAppPublishLock(result.skipped, await appPublication.publishApp(result.created.app).catch((e) => { throw noteAppPublishLock(result.skipped, e); })); reportPartialPush(again, `app ${(spec.app && spec.app.name) || result.created.app}`, opts.warn);
          if (rewrite) {
            // Filed like the first write: after a publish that failed or could not be confirmed, the SDK proves
            // this write only in the unpublished layer and answers `applied` + `pendingPublish`.
            const retry = rebucketPendingPublish(await provision.setAppAiFeatures(appUnique, encodeAiFlags(retryFlags), {
              solutionUniqueName: spec.solution && spec.solution.uniqueName,
              appModuleId: result.created.app,
              verifyAttempts: 6,
              verifyDelayMs: 1000,
            }));
            for (const f of (retry && retry.applied) || []) retryApplied.add(f);
            for (const o of (retry && retry.outcomes) || []) if (o && o.status === 'pendingPublish') retryPending.set(o.feature, o.reason);
          }
        } catch { /* leave the original verdict standing; it is reported below */ }
      }
    }
    const app = await resolveAppModuleId(provision, appUnique);
    const stillBad = [];
    const reproven = [];
    // Saved in the unpublished layer by the re-issue though the first write said otherwise (`notPersisted`, say).
    const movedToPending = [];
    // Track HOW each feature was recovered so the reported reason is true for that path. Claiming a
    // re-issue applied something the proof merely found is the same "report what you did not verify"
    // failure this whole phase exists to remove.
    const reprovenBy = new Map();
    for (const p of pendingAiReconfirm) {
      if (retryApplied.has(p.feature)) {
        reproven.push(p.feature);
        reprovenBy.set(p.feature, 'applied by the post-publish re-issue (an app-scope write is a no-op before the app is published)');
        continue;
      }
      const setting = AI_APP_SETTING[p.feature];
      let proof = { error: app.error };
      // The same reads, as many and as far apart, as `--verify` makes (proofBudget): the publish can answer before the
      // published row is readable, and a single read reported that lag as NOT YET PUBLISHED in a run whose own verify passed.
      if (!app.error && setting) proof = await proveAppOverride(provision, app.appModuleId, setting, proofBudget(opts));
      if (!proof.error && proof.exists && sameSettingValue(proof.value, featureWantValue(flags && flags[p.feature], p.feature), p.feature)) {
        reproven.push(p.feature);
        reprovenBy.set(p.feature, 'confirmed present after publish by the build\u2019s own override-row proof');
        continue;
      }
      // What the re-issue found supersedes what the first write said: the row IS saved, it is just not in force.
      const savedUnpublished = retryPending.has(p.feature);
      const bucket = savedUnpublished ? 'pendingPublish' : p.bucket;
      if (savedUnpublished && p.bucket !== 'pendingPublish') movedToPending.push(p.feature);
      const [label, why] = BUCKET_LABELS[bucket] || [String(bucket).toUpperCase(), 'reported by the SDK as a non-success outcome'];
      // A check that could not run says so FIRST: the verdict that stands is then the one from before it, and a reader who
      // sees only that verdict takes the check for having looked. What the SDK said (prefer its OWN per-feature reason: it
      // carries the real error text for `failed`, which a canned bucket description throws away) follows it.
      const said = savedUnpublished ? retryPending.get(p.feature) : p.reason;
      const checkFailed = proof.error ? `the check after the publish could not run: ${proof.error}` : null;
      stillBad.push({ feature: p.feature, label, why: [checkFailed, said].filter(Boolean).join(' \u2014 ') || why });
    }
    // Reflect the corrected verdict in the machine-readable result too, so a caller reading
    // `created.ai.appFeatures` is not told a feature failed when it demonstrably did not.
    const af = result.created.ai && result.created.ai.appFeatures;
    if (af && reproven.length) {
      af.applied = [...(af.applied || []), ...reproven];
      // `skipped` is cleaned up like every other non-success bucket. It used to be exempt, back when
      // the SDK pre-empted a gated write and `skipped` therefore meant "never attempted" — a state
      // no retry could change. Since AB#6688904 the write IS attempted, so a feature can genuinely
      // move from `skipped` to `applied`, and leaving it listed in both would make
      // `created.ai.appFeatures` contradict itself for any `--json` consumer.
      for (const key of Object.keys(af)) if (Array.isArray(af[key]) && key !== 'applied' && key !== 'outcomes') af[key] = af[key].filter((f) => !reproven.includes(f));
      for (const o of af.outcomes || []) if (reproven.includes(o.feature)) { o.status = 'applied'; o.appOverrideExists = true; o.reason = reprovenBy.get(o.feature); delete o.pendingPublish; }
    }
    // ...and the same for a feature the re-issue saved but could not put in force: it leaves the bucket the first
    // write put it in, for `pendingPublish`, so the result says what the warning below does.
    if (af && movedToPending.length) {
      for (const key of Object.keys(af)) if (Array.isArray(af[key]) && key !== 'applied' && key !== 'outcomes') af[key] = af[key].filter((f) => !movedToPending.includes(f));
      af.pendingPublish = [...(af.pendingPublish || []), ...movedToPending];
      for (const o of af.outcomes || []) if (movedToPending.includes(o.feature)) { o.status = 'pendingPublish'; o.appOverrideExists = true; o.pendingPublish = true; o.reason = retryPending.get(o.feature); }
    }
    // `runner.skip` renders as `⊘ <label>` — the closest thing the narrator has to a warning — and
    // advances the step counter correctly, which a hand-built `runner.emit` did not.
    const byLabel = new Map();
    for (const b of stillBad) {
      if (!byLabel.has(b.label)) byLabel.set(b.label, { names: [], why: b.why });
      byLabel.get(b.label).names.push(b.feature);
    }
    for (const [label, info] of byLabel) runner.skip('ai-features', `${label}: ${info.names.join(', ')} \u2014 ${info.why}`);
  }

  // A declared theme the run never reached (no app id this run: the app step did not make or find the app) is not done: the
  // plan's step is taken up as a skip, and the build ends incomplete rather than reading as if the theme were applied.
  if (declaresTheme && !run.themeDone) {
    runner.skip('app-shell', 'app theme (Preview) (no app in this run)');
    markIncomplete({ phase: 'app-shell', code: 'APP_THEME_PREREQUISITE_UNRESOLVED', message: 'app.theme: the app was not built in this run, so its theme was not applied; run a build that includes the app step' });
  }
  // Everything still owed (an exact app's publish that was withheld, a table whose phase-8 publication had already run)
  // is published once. A withheld/conflicting exact publish stays owed; the change is saved; the build is incomplete.
  const flushed = await appPublication.flush();
  // A routed table some plain publish of this run asked for and nothing paid yet is published now, once; one that cannot be
  // (no client to publish with) leaves the build incomplete, its debt kept in the store.
  if (managedTables && owed.barrier.routedWanted().length) await tablePublication.managed(owed.barrier.routedWanted(), { phase: 'publish', path: 'managed publication', observed: 'managed-end-of-build' });
  for (const logical of owed.barrier.routedWanted()) markIncomplete({ phase: 'publish', code: 'managed-publication-owed', message: (pubRecovery && pubRecovery.says(logical)) || `table ${logical}: its publish is owed to the managed binding store and was not sent in this run; the change is saved, re-run the build to publish it` });
  // An app publish the customization lock refused (whichever step sent it) and no publish the service took since.
  if (result.skipped.appPublishLocked) markIncomplete({ phase: 'publish', code: 'APP_PUBLISH_LOCKED', message: `app ${(spec.app && spec.app.name) || result.created.app}: its publish was refused${result.skipped.appPublishLocked}; the change is saved and the runtime still serves the previously published copy; re-run the build to publish it` });
  // An app row is { id, code }; a scope row (a table) is { kind, id, code, reasons }.
  for (const { kind = 'app', id, code } of [...flushed.withheld, ...flushed.failed]) if (!(kind === 'table' && code === 'publication-withheld')) markIncomplete({ phase: 'publish', code, message: `${kind} ${id}: its publication is owed (${code}); the change is saved, re-run once the cause is cleared` });
  // A theme applied this run is read back once, with the theme's own SDK, after the app publication that paid it was
  // accepted: an accepted publish is not proof that the app resolves the theme. An unresolved, unreadable or mismatching
  // theme leaves the build incomplete (APP_THEME_UNVERIFIED), and the publish is never sent again. While the app's
  // publication is still owed (withheld, failed or unconfirmed: reported above) nothing is read. A dry run applied nothing
  // (no result.created.appTheme), and a spec without a theme never gets here, so neither makes a read.
  if (run.themeAppId && result.created.appTheme && !appPublication.owed().some((entry) => entry.kind === 'app' && String(entry.id).toLowerCase() === String(run.themeAppId).toLowerCase())) {
    const { verifyAppTheme } = require('../../../engine/features/app/app-theme.js');
    let proof;
    try {
      [proof] = await verifyAppTheme(spec, {
        sdk: provision, themeRun: themeRunOf(), appId: run.themeAppId, publisherPrefix: spec.solution && spec.solution.publisherPrefix, solution: spec.solution && spec.solution.uniqueName,
      });
    } catch (error) {
      proof = { key: 'app.theme', ok: false, state: 'unknown', code: (error && error.code) || 'APP_THEME_FAILED' };
    }
    if (!proof || !proof.ok) {
      const state = proof ? `${proof.state}${proof.code ? ` (${proof.code})` : ''}${proof.reasons && proof.reasons.length ? ` [${proof.reasons.join(', ')}]` : ''}` : 'no answer';
      markIncomplete({ phase: 'app-shell', code: 'APP_THEME_UNVERIFIED', message: `app.theme: the theme was saved and the app was published, but the app did not read back with the declared theme (${state}); what was saved is kept — check it with --verify, and re-run the build if it still differs` });
    }
  }
  // Exact obligations not proven from the published layer (APP_MAIN_FORMS_NOT_EXACT) and queued scopes nothing can
  // publish (PUBLICATION_SCOPE_UNBRIDGED).
  for (const entry of appPublication.unsettled()) markIncomplete({ phase: 'publish', code: entry.code, message: entry.reason });
  // Tables whose publication was withheld (owed.barrier), each named once with what blocked it.
  for (const w of owed.barrier.withheld()) markIncomplete({ phase: 'publish', code: 'publication-withheld', message: pubRecovery ? pubRecovery.withheld(w) : describeWithheld(w), table: w.table, blockedBy: w.blockedBy, skipped: w.skipped });
  if (incomplete.length) {
    result.incomplete = incomplete;
    const halt = new BuildHalt(`the build ran every phase but did not finish what the spec asks for: ${incomplete.map((entry) => entry.message).join('; ')}`,
      { phase: incomplete[0].phase, code: incomplete[0].code, recoverable: true, retry: RETRY.NEVER, cause: pubRecovery ? pubRecovery.cause() : undefined });
    // Not enumerable, like owedPublishes: it rides along for the caller, never into a serialized error or the journal.
    Object.defineProperty(halt, 'incomplete', { value: incomplete, enumerable: false, configurable: true, writable: true });
    throw halt;
  }
  // commandStates, after all the shared work: every declared table's publication confirmed for its latest row write, or exit 1
  // (command-state-publish-unconfirmed). Its rows' results are on the result either way (the halt carries them: runSdkBuildAttempt).
  if (commandStateRun) {
    await commandStateRun.assertComplete();
    result.commandStates = commandStateRun.result();
  }
  return result;
}
// Whether a dry run's app exists: its app line says so; a run without the app step (--stage data) reads it only when the collision gate will ask (unattended).
async function appExistsForDryRun(seen, { spec, provision, ask }) {
  if (seen !== undefined || !ask) return seen;
  try { return !!(await provision.findArtifact('app', { uniqueName: appUniqueName(spec) })); } catch { return undefined; }
}

module.exports = { runSdkBuildPhases };
