'use strict';
// One attempt's run state, part 10: building each artifact, what is owed, the removed workflows held, and the attempt state the steps
// receive. Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { createAttemptState } = require('../../state/attempt-state.js');
const { requireSuccessfulPush } = require('../../features/tables/entity-provision.js');
const { resolveMainForms } = require('../../managed/app-components.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { approvalKey } = require('../../contract/declared-reconcile.js');
const { declaredViewKey, planViewReconcile, applyViewReconcile } = require('../../managed/view-reconcile.js');
const { attemptProvenUnsent } = require('../../managed/binding-facts.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { resolveExistingFormId, normalizeFormId } = require('../../features/forms/form-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { takePorts } = require('../../support/required-ports.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// One workflow row read by its EXACT id, through the plugin's client (the one every state change of a declared workflow goes through):
//   GET <envUrl>/api/data/v9.2/workflows(<id>)?$select=workflowid
//   200 { "@odata.etag": "W/\"1234567\"", "workflowid": "11111111-1111-4111-8111-111111111111" }
//   404 { "error": { "code": "0x80040217", "message": "workflow With Id = 11111111-... Does Not Exist" } }
// A workflow has one layer (no saved and published pair, as a systemform has), so this answer is the whole word on whether the row
// exists. The client answers a non-2xx as a response ({ status, headers, body }, the body text or parsed JSON) and throws only when
// no answer came. Only the documented "Does Not Exist" proves the row absent; a 404 without that code, a 401 or 403, a throttle, a
// body that names another row, or a thrown error proves nothing either way.
// Answers { state: 'present', id } | { state: 'absent', id } | { state: 'unreadable', id, why, status? }.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/workflow
async function readWorkflowRowPresence(provision, instanceUrl, id) {
  const client = provision && requestClientOf(provision) && requestClientOf(provision).httpClient;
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

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupArtifacts(run) {
  const {
    spec,
    opts,
    owed,
    ops,
    provision,
    runner,
    bindingReadsOfAttempt,
    checkLabelLanguagesEarly,
    createdFormsThisRun,
    result,
    managedArtifacts,
    featureCtx,
    resetUnsettledCopy,
    refuseUnsentCopy,
    warnUnadopted,
    settleFeatureResult,
    sol,
    bindingGroups,
    managedStop,
    stableCtx,
    managedTables,
    tablePublication,
    isRouted,
    settleStableResult,
    planStable,
    configurationRun,
    commandStateRun,
    unconfirmedWebResources,
    sayViewLabel,
    solutionMembers,
    ensureInSolution,
    declaredWorkflowStop,
    settleManagedResult,
    publishInPhase8,
    oweTablePublish,
    publishReconciled,
    commitSettledPublishes,
    publishTablesBeforeApp,
    appWriters,
    appPublication,
    markIncomplete,
    ensureThemeApplied,
    savedOnTable,
    noteSaved,
    noteDescribed,
    noteUnchangedManagedView,
    viewAsksForTable,
    readFresh,
    planFresh,
    throwFreshLag,
    fieldSecurityIds,
    createFormShell,
    addSubgrids,
    hasQuickView,
    wireFormEvents,
    fetchFormForWiring,
    reportLayoutSkip,
    firstFieldSectionRowsPointer,
    reconcileForm,
    reconcileView,
    promoteDefaultForm,
    applyMainFormOrder,
    createInPlace,
  } = run;
  // Every port this setup and its artifact builder use, taken once, here, before anything is read or sent: a run without one - none at
  // all, or a member whose getter throws - is refused by name (PORT_MISSING) at setup. Read later, a port that failed only after a create
  // was sent would replace the stop that names the id the create may have made (ARTIFACT_CREATE_OUTCOME_UNKNOWN) with its own error.
  // The run's `ports` member itself is read once too: a getter that throws is a run with no ports.
  let given;
  try {
    given = run.ports;
  } catch {
    given = undefined;
  }
  const ports = takePorts('setupArtifacts', given, {
    url: ['parse'],
    leases: ['workspaceOf'],
    makerSdk: ['load'],
    'stores.viewContinuations': ['readRecord', 'amendRecord', 'holdsDraftFile'],
    entropy: ['uuid'],
  }, { hash: ['sha256Hex'] });
  // An ordinary view create an earlier run stopped with its outcome unknown is sent again at its own id, never minted afresh (engine/features/views/ordinary-view-continuation.js, its records the writer's stores.viewContinuations; the proof's SDK the writer's makerSdk). Made on an ordinary view's first lookup, so a build with none loads, reads and writes nothing more; the language is read by a proof alone.
  let views = null; const viewCreates = { resolve: (...a) => (views = views || require('../../managed/push-outcome.js').createPushOutcomeReaders(ports).viewCreatesIn({ dir: ports.leases.workspaceOf(opts), env: opts.env, app: appUniqueName(spec), solution: sol.uniqueName, sdk: provision, prove: (job) => require('../../features/views/ordinary-view-proof.js').proveViewCreate({ ...job, language: opts.preResolvedLanguageCode || opts.languageCode || undefined, makerSdk: ports.makerSdk }) }, (scope) => require('../../features/views/ordinary-view-continuation.js').createViewContinuations(ports).forBuild(scope))).resolve(...a), kept: (d) => views && views.kept(d), drafted: (d, made) => (views ? views.drafted(d, made) : made), push: (d, send, what) => (views ? views.push(d, send, what) : send()), lost: (d, error, what) => (views ? views.lost(d, error, what) : require('../../managed/push-outcome.js').createPushOutcomeReaders(ports).unansweredCreateHalt(error, what) || error) };
  // What the last build from this folder recorded for a view or form, by which it is found where its name is another one in the account's language.
  const recordedOf = (kind, item) => (opts.baselineSpec ? require('../../state/deployed-baseline.js').recordedFor(opts.baselineSpec, kind, item, spec) : undefined);
  const buildArtifact = (type, def, meta) => runner.run(`${type}s`, `${type} "${def.name}"`, async () => {
    // Update-in-place: editing a deployed spec must land, so a form is reconciled (fields +
    // sub-grids) and a view has its columns reconciled, instead of the artifact being reused
    // unchanged (the old behavior silently dropped every edit while still reporting success).
    if (type === 'form') {
      // Reconcile onto our OWN spec-named form (create it on first build, update it on re-runs) -
      // never onto the entity's stock "Information" form. The stock form can't be deleted (every
      // table must keep one main form), so reconciling onto it would attach the spec's subgrids +
      // parent lookups to an un-deletable form and strand references that block teardown. Gap 2 is
      // instead handled by making our form the entity's default (see promoteDefaultForm below).
      // #796: a lookup that FAILED is never "no form": only an answer with no row is. The stock Main form the platform makes with
      // every table is named "Information", and an earlier attempt may have made the spec's form, so taking a failure for a miss
      // creates a second form of the same name. On a table this invocation created, the metadata-cache lag is read again in place
      // (readFresh); any other failure - the same answer for a table that was there before, another table's, another code - stops
      // the step with the service's answer, and nothing is created.
      const existingId = await readFresh(def.entityLogicalName, () => resolveExistingFormId(provision, def, { tableNotInCache: 'fail', recorded: recordedOf('form', meta && meta.specForm) }));
      if (existingId) return await reconcileForm(existingId, def);
    } else if (type === 'view') {
      if (meta && meta.declared) {
        // A declared view (views[].reconcile "declared", engine/managed/view-reconcile.js) is resolved, created through the creation port and
        // edited by its helper; it never falls through to the create below, which would bypass the port.
        const planArgs = { view: meta.specView, sdk: provision, resolveValue: meta.resolveValue, primaryName: meta.primaryName };
        const stableKey = declaredViewKey(meta.specView);
        const planView = () => planStable(stableKey, () => planFresh(def.entityLogicalName, () => planViewReconcile(planArgs, stableCtx)));
        if (run.stable && run.stable.settle && run.stable.protects('view', stableKey)) {
          // With a store: settled as one managed group (host/creates-stable-build.js settle), whose membership is made before
          // the commit, and whose table publish is paid through the managed coverage protocol.
          const out = await run.stable.settle({
            kind: 'view', key: stableKey, phase: 'views', label: `view ${stableKey}`, halt: managedStop, client: requestClientOf(provision),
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
          // A bound view this run proved as it is - the planner answered noChange for a row the store binds (bindUnchanged), nothing
          // was refused, unknown or saved - gives its table no reason to be published in the publish phase (unchangedManagedViews).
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
      const existingId = await viewCreates.resolve(def, () => readFresh(def.entityLogicalName, async () => {
        const [what, recorded] = [{ table: def.entityLogicalName, name: def.name }, recordedOf('view', { entity: def.entityLogicalName, name: def.name })]; let found;
        try { found = await familiesOf(provision).discovery.findArtifact('view', { name: def.name, entity: def.entityLogicalName }); } catch (error) { if (!recorded) throw error; return require('../../features/stored-texts.js').viewAmongNamesakes(provision, what, error, recorded); }
        return recorded && require('../../state/deployed-baseline.js').namesAnother(recorded, found ? [found] : []) ? (await require('../../features/stored-texts.js').recordedViews(provision, what, found ? [found] : [], recorded))[0] || null : found;
      }));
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
    let pushed; try { pushed = await viewCreates.push(def, () => provision.pushArtifact(type, id, type === 'view' ? { recoverLostView: 'adoptExact' } : undefined), { type, id, name: def.name }); } catch (error) { throw viewCreates.lost(def, error, { type, id, name: def.name }); } pushed = requireSuccessfulPush(pushed, `${type} ${def.name}`, opts.warn, { ownCreate: true }); // awaited here, unwrapped, so a healthy push costs no promise turn and the build's writes keep their recorded order; a view this run's SDK just drafted may be adopted by one read of its id when the create's answer was lost - never re-sent; a form is not (it stops with its id); an answer that says nothing of whether the create ran (502/503/504, a timeout) stops it too, never run again under a new id, and a stopped view's id is kept for the maker's rerun
    if (type === 'form' && def.description && pushed.saved === true) require('../../state/deployed-baseline.js').noteFormDescription(result.created, normalizeFormId(pushed.id), def.description);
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
  // (re)built - recreate the chart to change it. New charts are created + added to the solution.
  //
  // Charts whose ENTITY should be published at the end. Keyed by entity so one publish covers it,
  // and holding the artifact id because `publishArtifact` requires the artifact to be
  // WORKSPACE-RESIDENT: it goes readRaw -> readLocal, which throws ArtifactNotFoundError rather
  // than lazily fetching. `findArtifact` does NOT populate the workspace, so an existing chart is
  // only publishable once something has created or fetched it. Recording it here - at the two
  // points that actually put it in the workspace - is what keeps phase 8 from handing publish an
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
  const resolvedMainForms = () => mainFormsP || (mainFormsP = resolveMainForms(requestClientOf(provision), spec, result.created.formIds));
  run.resolvedMainForms = resolvedMainForms;

  // 7c. AI features (opt-in via spec.ai). Enable app-level agents + configure per-table row
  //     summaries. `setAppAiFeatures` never throws - every outcome arrives as data in a bucket.
  // Features the SDK did not put in `applied`, deferred for a post-publish re-issue (see inside the
  // ai-features phase for why the verdict cannot honestly be decided at write time).
  const pendingAiReconfirm = [];
  run.pendingAiReconfirm = pendingAiReconfirm;

  // What the steps of this attempt share (createAttemptState, attempt-state.js), handed to every step of BUILD_STEPS. Every statement that reads an
  // option, the environment or an earlier phase's output runs where it always ran: the members a step makes (createdTables,
  // retryFreshRead, entitySetFor, orderSpec, and what a phase writes for a later one) start empty and are set by that step. What is
  // NOT at its old position: the declarations that used to sit between phases - the helper closures, and the values made from no read
  // (fieldSecurityIds, appendSnapshots, createdInPlace, chartsToPublish, the fallback form order, the cached default-view defer flag,
  // mainFormsP, pendingAiReconfirm) - are now made above, before the first step, and so are the four initial values below (dataModel,
  // appWasExisting, createAppWithPages, appPublishedByPublishPhase). They are private allocations that send nothing and read nothing
  // the old positions did not, but a build that stops early has made them all, where it used to have made only those before its stop.
  const attemptState = createAttemptState({
    publication: ops ? ops.publication : undefined, workflow: ops ? ops.workflow : undefined, sol, managedArtifacts, owed, runner, bindingReadsOfAttempt, checkLabelLanguagesEarly, result, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, settleFeatureResult, bindingGroups, managedStop, stable: run.stable, stableCtx, managedTables, tablePublication, isRouted, settleStableResult, planStable, configurationRun, commandStateRun, unconfirmedWebResources, sayViewLabel, preflightResolved: run.preflightResolved, solutionMembers, ensureInSolution, declaredWorkflowStop, settleManagedResult, publishInPhase8, publishReconciled, commitSettledPublishes, publishTablesBeforeApp, appWriters, appPublication, markIncomplete, ensureThemeApplied, savedOnTable, noteSaved, noteDescribed, viewAsksForTable, readFresh, planFresh, throwFreshLag, fieldSecurityIds, hasQuickView, wireFormEvents, fetchFormForWiring, reportLayoutSkip, firstFieldSectionRowsPointer, promoteDefaultForm, applyMainFormOrder, buildArtifact, deferDefaultViewPublish, recordOwed, chartsToPublish, holdRemovedWorkflowAttempts, resolvedMainForms, pendingAiReconfirm,
    // 2. Data model - idempotent. Discover existing tables/columns/relationships via the SDK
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
    unkeyedSampleRows: run.unkeyedSampleRows,
    settledInactiveRows: run.settledInactiveRows,
    createdTables: undefined,
    retryFreshRead: undefined,
    entitySetFor: null,
    orderSpec: undefined,
  });
  run.attemptState = attemptState;
}

module.exports = { setupArtifacts };
