'use strict';
// One attempt's phases: the prologue, the run's shared state, the steps, and what is settled after them.
// Moved from host/sdk-build.js unchanged.

const { PHASES, grantsInBuild } = require('../../support/stages.js');
const { bindingReads } = require('../../features/pages/page-binding-targets.js');
const { makeRunner, reportPartialPush, checkLocalizedLabelLanguages } = require('../../features/tables/entity-provision.js');
const { requirePagesPhaseForEmbeds } = require('../../features/app/form-page-embeds.js');
const {
  AI_APP_SETTING,
  resolveAiFlags,
  encodeAiFlags,
  rebucketPendingPublish,
  featureWantValue,
  sameSettingValue,
  proofBudget,
} = require('../../contract/ai-app-settings.js');
const { resolveAppModuleId, proveAppOverride } = require('../../features/app/ai-app-settings.js');
const { noteAppPublishLock } = require('../../features/app/app-publication-policy.js');
const { RETRY, refusal } = require('../../transport/retry-policy.js');
const { describeWithheld } = require('../../support/publication-withheld-text.js');
const { createFeatureSettlement, refusal: featureRefusal } = require('../../contract/declared-reconcile.js');
const { createCommandStateRun } = require('../../features/commands/command-state-run.js');
// The configuration kinds (environment variables, connection references, Custom APIs, duplicate rules) and the solution's version:
// the helper plans, applies and reads them back; the runtime closes over what only the build has (its create port, BuildHalt and
// retry policy, the --authorize keys) so this file calls three methods and keeps no configuration state of its own.
const { reachesViews, callsConfigurationRuntime } = require('./when-used.js');
const { dashboardKey: declaredDashboardKey } = require('../../contract/dashboard-reconcile.js');
const { readSystemFormRootPresence } = require('../../managed/systemform-published.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt, isDeclaredDashboardOn } = require('./common.js');
const { preflightViewLabels } = require('./view-defs.js');
const {
  checkEmbedsPhaseInPlan,
  checkNavigationBeforeWriting,
  checkNavigationInPlan,
  checkPageBindingsBeforeWriting,
  checkPageBindingsInPlan,
} = require('./page-checks.js');
const { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun } = require('./command-states.js');
const { annotateLivePlan, planFor, previewItemsForPlan } = require('./plan.js');
const { BUILD_STEPS, driveBuildSteps } = require('./steps.js');
const { createCallInputs } = require('./call-inputs.js');
// Grant admission is loaded only for a build that grants (engine/support/stages.js grantsInBuild), so one that grants nothing loads exactly
// the modules it always did.
const requireAdmission = (spec, opts, where, invocation) => {
  if (opts && opts.apply && grantsInBuild(spec, opts.phases)) require('../grant-admission.js').requireAdmission(spec, opts, where, invocation);
};
const { setupFeatureState } = require('./run-feature-state.js');
const { setupFormRetirement } = require('./run-form-retirement.js');
const { setupPublishAndApp, finishPinHalt } = require('./run-publish-app.js');
const { setupNotes } = require('./run-notes.js');
const { setupFormGrids } = require('./run-form-grids.js');
const { setupFormFields } = require('./run-form-fields.js');
const { setupFormTopology } = require('./run-form-topology.js');
const { setupFormCells } = require('./run-form-cells.js');
const { setupFormReconcile } = require('./run-form-reconcile.js');
const { setupArtifacts } = require('./run-artifacts.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them


async function runSdkBuildPhases(spec, opts, owed, ops, bound, ports, invocation, defaults, streamingPageCheck = false) {
  // ports: the writer's WriterPorts (engine/ports/writer.js), the same frozen object for the whole attempt and the one callInputs holds;
  // invocation: the latches that outlive this attempt and end with its invocation (engine/build/entry-pair.js); defaults: the makers of
  // what a part uses when the options hand none (engine/ports/writer.js WRITER_DEFAULTS), the frozen copy the entry took, held as handed.
  const run = { spec, opts, owed, ops, bound, ports, invocation, defaults };
  const callInputs = createCallInputs(spec, opts, bound, owed.barrier, ports, defaults);
  // Only the plugin's command line asks for this (entry.js runSdkBuild): its pages phase checks each page as it reads it
  // (pages-create.js streamedPageNeedingParser).
  if (streamingPageCheck) callInputs.pageCheck = 'streaming';
  const { sdk, apply, sampleData, publish, emit, provision, phases, has, concurrency } = callInputs;
  run.concurrency = concurrency;
  run.has = has;
  run.provision = provision;
  run.publish = publish;
  const plan = planFor(spec, { sampleData, publish, phases });

  if (!apply) {
    // The grants' approval keys (features/security/grant-approval.js grantPlanLines), a dry run only, so an apply's runner total is
    // unchanged. Made before the live annotation, which relabels them with what it reads (build/grant-plan.js); they are placed after
    // the plan's own lines below. Each key is printed whole, to be passed exactly as printed once the maker approves it.
    const grantItems = has('security') && grantsInBuild(spec) ? require('../../features/security/grant-approval.js').grantPlanLines(spec).map((label) => ({ phase: 'security', label })) : [];
    // #559: resolve create-vs-reuse against the live environment before printing the plan. Opt out
    // with `livePlan: false` for an offline/spec-only listing (the old behaviour). Probing is
    // skipped silently when the caller supplied no reader - a dry run must still work without one.
    const canProbe = opts.livePlan !== false && provision && typeof familiesOf(provision).records.queryRecords === 'function';
    if (canProbe) {
      try {
        await annotateLivePlan(plan, { spec, provision, warn: opts.warn, grants: { items: grantItems, approved: opts.authorizedRoleGrants } });
      } catch (err) {
        // The plan itself is still worth printing; say the states are missing rather than implying
        // every item is a create.
        emit({ phase: 'plan', status: 'warn', label: `live plan unavailable (${(err && err.message) || err}) \u2014 showing the spec-derived plan only`, n: 0, total: plan.length });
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
      for (const op of require('../../features/app/op-diff.js').exactMainFormsRemovals(spec)) {
        plan.push({
          phase: 'app-shell',
          label: appIsNew
            ? `${op.label} (exact): the app is new, so no Main form is taken out`
            : `${op.label} (exact): ${op.detail}${appItem && appItem.state === 'reuse' ? '' : ', if the app exists'} \u2014 needs --allow-destructive`,
          op: op.kind,
          destructive: !appIsNew,
          description: op.detail,
          publication: { kind: 'app', app: appUniqueName(spec) },
        });
      }
    }
    plan.push(...grantItems);
    plan.forEach((p, i) => emit({ phase: p.phase, status: p.state === 'reuse' ? 'skip' : 'skip', label: p.label, state: p.state, stateWhy: p.stateWhy, n: i + 1, total: plan.length }));
    // --preview-push: what a push of each planned artifact would do, read-only (host/push-preview.js). Only on a
    // live plan - it names the artifacts the probe found - and only when asked: a dry run without it loads
    // neither module and sends nothing more.
    let preview;
    if (opts.previewPush === true && canProbe) {
      // The host's preview where it hands one (WRITER_DEFAULTS_OPTIONAL pushPreview: on Node host/push-preview.js, looked up here, its two
      // functions as they stand now, called bare, as the run took them before it moved), else one over the writer's scratch folder and
      // maker SDK ports.
      const { runPushPreview, previewItemsFromPlan } = run.defaults.pushPreview ? run.defaults.pushPreview() : (() => {
        const core = require('../push-preview.js');
        return { runPushPreview: core.createPushPreview({ scratch: run.ports.scratch, loadMakerSdk: run.ports.makerSdk.load }).runPushPreview, previewItemsFromPlan: core.previewItemsFromPlan };
      })();
      const { findingOf } = require('../../support/readonly-operations.js');
      // A preview failure never fails the dry run: it is reported, and the plan stands. It is reported by its code,
      // HTTP status and fixed words only - a service's or the SDK's own text can quote a record value.
      try {
        const items = previewItemsForPlan(plan, spec, previewItemsFromPlan);
        preview = await runPushPreview({ env: opts.env, httpClient: opts.httpClient, items,
          solutionUniqueName: spec.solution && spec.solution.uniqueName, languageCode: opts.preResolvedLanguageCode || opts.languageCode });
      } catch (err) {
        preview = { ok: false, allEvaluated: false, error: findingOf(err, 'PREVIEW_FAILED') };
      }
    }
    const commandStatePlan = await planCommandStatesForDryRun(spec, opts, provision, has, run.ports), appExists = await appExistsForDryRun(appSeen, { spec, provision, ask: opts.probeAppExistence === true && canProbe && !has('app-shell') });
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
  run.bindingReadsOfAttempt = bindingReadsOfAttempt;
  await checkPageBindingsBeforeWriting(spec, { provision, phases, changedOnly: opts.changedOnly, warn: opts.warn, seen: bindingReadsOfAttempt });
  // A localized label in a language the organization has not provisioned stops the build here too, before the solution phase can create
  // the publisher and the solution, rather than at the data-model phase after them. Same check, halt and fail-soft policy as there
  // (entity-provision.js checkLocalizedLabelLanguages); the data-model phase is told it ran (localizedLabelsChecked), so the list is read once.
  // Only a run with the data-model phase: the labels are its to write.
  const checkLabelLanguagesEarly = has('data-model');
  run.checkLabelLanguagesEarly = checkLabelLanguagesEarly;
  if (checkLabelLanguagesEarly) await checkLocalizedLabelLanguages(spec, opts.provisionedLanguages);
  run.unkeyedSampleRows = await require('./sample-data.js').checkUnkeyedSampleRows(callInputs); // sample rows with no key: which tables take them, asked of the tables' own rows before anything is written
  runner.stopIfRefused('preflight');
  setupFeatureState(run);
  const { result, featureIncomplete, settledPublishes, settleFeatureResult, bindingGroups, managedStop, unconfirmedRetirements } = run;
  if (bindingGroups && bindingGroups.store) {
    const store = bindingGroups.store;
    const declaredOn = new Set((spec.dashboards || []).filter(isDeclaredDashboardOn).map(declaredDashboardKey));
    const settledHere = has('dashboards') ? declaredOn : new Set();
    const client = provision && requestClientOf(provision);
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
        opts.warn(`declared dashboard "${key}": managed-dashboard-retired \u2014 its dashboard ${rootId} is gone from both the saved and the published layer, and the spec no longer declares it, so its managed record was retired${publication && publication.state === 'owed' ? ' with its unpublished change, which was never published' : ''}. Nothing was sent for it; a dashboard declared under this key again is a new one.`);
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
  const { retireAbsentRemovedForms, managedTables, tablePublication } = run;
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
  const storedUncertain = managedTables ? managedTables.routeStored() : null, pubRecovery = storedUncertain && reachesViews(has) ? await defaults.viewRecovery()({ store: bindingGroups.store, barrier: owed.barrier, client: requestClientOf(provision), units: storedUncertain, publisher: managedTables }) : null;
  run.pubRecovery = pubRecovery;
  const isRouted = (logical) => !!managedTables && managedTables.routed(logical);
  run.isRouted = isRouted;
  const settleStableResult = run.stable
    ? createFeatureSettlement({ barrier: owed.barrier, markIncomplete: featureIncomplete, settled: settledPublishes, recordBinding: run.stable.recordBinding })
    : settleFeatureResult;
  run.settleStableResult = settleStableResult;
  // A stable lookup stops (create-completion-required, create-identity-*) before any read when the workspace copy at the id holds an
  // edit the server has not seen, or an earlier attempt must be completed first (engine/managed/creates-local.js assertCleanContinuation). That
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
  run.planStable = planStable;
  // The configuration kinds' runtime (host/configuration-build.js), or null for a spec that uses none of them; built before the first write. An engine body
  // (`ops` given) first takes its lease's carried view and write scope once, used or not (carriedConfiguration; null on a plain lease); today's call is exact.
  const configuration = defaults.configuration;
  let cv, scope; if (ops !== undefined) ({ view: cv, scope } = configuration.carriedConfiguration(bound, ops));
  const configurationRun = callsConfigurationRuntime(spec) ? (ops === undefined ? configuration.createConfigurationRuntime({ spec, sdk, provision, opts: run.configurationOpts, appUniqueName: appUniqueName(spec) }) : configuration.createConfigurationRuntime({ spec, sdk, provision, opts: run.configurationOpts, appUniqueName: appUniqueName(spec) }, cv, scope)) : null;
  run.configurationRun = configurationRun;
  // Protected configuration ("stable-v1") is checked whole and read-only before the first write (preflight; a no-op without the opt-in). The store's
  // debt is read first either way: an App Spec with no runtime still stops on an attempt an earlier build left unfinished (sweepPendingConfiguration),
  // on an engine body through its lease's view alone (none on a plain lease), never the options' hookup.
  if (configurationRun) await configurationRun.preflight();
  else configuration.sweepPendingConfiguration(spec, cv === undefined ? run.configurationOpts : { warn: opts.warn, protectedConfiguration: cv });
  // commandStates (host/command-state-run.js), before the first write too: every declared row read and judged and every approval present, or
  // the build stops having written nothing. Only a full apply with --publish gets here with a run (commandStateModeOf, above).
  const commandStateRun = commandStateModeOfRun.mode === 'apply'
    ? createCommandStateRun({ spec, transport: commandStateTransportFor(opts, provision, run.ports), origin: opts.env, approvals: opts.commandStateApprovals, publish: true, observer: owed.commandStateObserver }, { url: run.ports.url })
    : null;
  run.commandStateRun = commandStateRun;
  if (commandStateRun) await commandStateRun.preflight();
  // The web resources an earlier run of this build wrote and could not confirm were published (host/web-resource-records.js), read at first use: the
  // spec's web resources and the generated app icon are written again by id when they are in it, and the page manifest is written again by its id where
  // its published copy is not what the run wants (kept where it is: persistPageManifest). One per run of the phases, so the
  // build's own re-run of a halt reads what the attempt before it recorded.
  const unconfirmedWebResources = ports.stores.webResources.openUnconfirmedWebResources({ workspaceDir: opts.workspaceDir, environment: opts.env, warn: opts.warn });
  run.unconfirmedWebResources = unconfirmedWebResources;

  // ADO 6691114: a view-filter label the environment already shows to be wrong stops the build here, before it
  // writes anything - in any apply that writes the solution or the data model, whether or not it also builds the
  // views, so the staged flow's data run fails first too - unless the spec carries a localized label, whose
  // creation no label-bearing read may precede (preflightViewLabels). The views phase checks again once the data
  // model exists (the final answer, with the values). A note both of them would make is made once.
  const warnedViewLabels = new Set();
  const sayViewLabel = (message) => {
    if (warnedViewLabels.has(message)) return;
    warnedViewLabels.add(message);
    if (typeof opts.warn === 'function') opts.warn(message);
  };
  run.sayViewLabel = sayViewLabel;
  run.preflightResolved = undefined;
  if (has('solution') || has('data-model')) run.preflightResolved = await preflightViewLabels(spec, provision, sayViewLabel);
  setupPublishAndApp(run);
  const { appPublication } = run;
  setupNotes(run);
  const { incomplete, markIncomplete, declaresTheme, themeRunOf } = run;
  setupFormGrids(run);
  setupFormFields(run);
  setupFormTopology(run);
  setupFormCells(run);
  setupFormReconcile(run);
  setupArtifacts(run);
  const { pendingAiReconfirm, attemptState } = run;
  requireAdmission(spec, opts, 'the build steps', invocation); // the driver's own check of the same verdict (engine/build/grant-admission.js)
  try { await driveBuildSteps(BUILD_STEPS, callInputs, attemptState); } catch (err) { finishPinHalt(run, err); throw err; }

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
      // `skipped` carries a diagnosis the operator can ACT on - an environment admin has to turn the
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
    // server's copy), publish it, then write. Each step is best-effort - a failure here must not fail
    // the build, it just leaves the original non-success verdict standing and reported.
    //
    // A feature the SDK SAVED but flagged `pendingPublish` is not written again: its row is already in the
    // unpublished layer, so a second write would only save it again. It needs the publish - and not even that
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
          await familiesOf(provision).session.fetchArtifact('app', result.created.app);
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
        } catch (e) { if (e && e.stopsServiceWrites === true) throw e; /* a publish sent and not accounted for stops the build (publication.js owedPublishHalt); anything else leaves the original verdict standing, reported below */ }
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
      // Between its reads the proof waits on the writer's lag sleep (on Node a plain setTimeout looked up when the wait starts, as the
      // library binding's wait port).
      if (!app.error && setting) proof = await proveAppOverride(provision, app.appModuleId, setting, proofBudget(opts), run.ports.lag.sleep);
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
      // the SDK pre-empted a gated write and `skipped` therefore meant "never attempted" - a state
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
    // `runner.skip` renders as `\u2298 <label>` - the closest thing the narrator has to a warning - and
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
    const { verifyAppTheme } = require('../../features/app/app-theme.js');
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
      markIncomplete({ phase: 'app-shell', code: 'APP_THEME_UNVERIFIED', message: `app.theme: the theme was saved and the app was published, but the app did not read back with the declared theme (${state}); what was saved is kept \u2014 check it with --verify, and re-run the build if it still differs` });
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
  try { return !!(await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appUniqueName(spec) })); } catch { return undefined; }
}

module.exports = { runSdkBuildPhases };
