'use strict';
// One attempt's run state, part 1: the result it reports, the CLI approval, the feature context, the bindings, the workflow store and
// the managed stop. Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { authorizeFlag } = require('../../contract/cli-failure.js');
const { RESET_WORKSPACE } = require('../../features/tables/entity-provision.js');
const { RETRY, isFreshTableReadLag, freshTableLagAnswer } = require('../../transport/retry-policy.js');
const { createFeatureSettlement, refusal: featureRefusal, isAuthorized, approvalKey } = require('../../contract/declared-reconcile.js');
const { createPassthroughCreates } = require('../../managed/creates-passthrough.js');
const workflowDrive = require('../../features/process-flows/workflow-drive.js');
const { captionSharingNoteOf, attachFormCaptionSharing } = require('../../managed/form-caption-sharing.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { createFormWrites, FORM_WRITES } = require('../../features/forms/form-parts.js');
const { BuildHalt, isDeclaredBpfOn, isDeclaredRuleOn } = require('./common.js');
const { callsProtectedHookup } = require('./when-used.js');
const { createBindingGroupOpeners } = require('./binding-groups.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFeatureState(run) {
  const { spec, opts, owed, ops, provision, runner } = run;

  const createdFormsThisRun = new Set();
  run.createdFormsThisRun = createdFormsThisRun;
  // The maps keyed by a name a maker writes freely - a dashboard's, a page's key, a persona's (its role's), a business process flow's - are
  // null-prototype objects (engine/support/own-keys.js): any such name can be `__proto__`, `constructor`, `toString`, ... and must be stored and read as an
  // entry like any other. On a plain object a dashboard called `__proto__` was never stored, and a page keyed `constructor` that was not built
  // yet read the Object function as its id. JSON.stringify writes them exactly as it writes a plain object with the same entries. The other maps
  // are keyed by Dataverse logical names (a table's, a web resource's: the publisher prefix and `_`, or a system component's), by GUIDs or by
  // `entity|name` pairs, none of which can be such a member.
  const result = { ok: true, created: { entities: {}, relationships: {}, records: {}, webResources: {}, views: {}, charts: {}, forms: {}, formIds: {}, businessRules: {}, businessProcessFlows: {}, bpfBackingTables: {}, commands: {}, dashboards: Object.create(null), pages: Object.create(null), pageDeployedShas: Object.create(null), pageSourceShas: Object.create(null), ai: { appFeatures: null, summaries: {} }, roles: Object.create(null), roleGrants: {}, bpfRoleGrants: Object.create(null), app: null }, skipped: { businessRules: [], aiSummaries: [], layout: [], unauthorizedRemovals: [] } };
  run.result = result;
  Object.defineProperty(result, FORM_WRITES, { value: createFormWrites() }); // what this run sends for each form, for the verify it may end with
  // A declared view, chart, command bar or Quick Find that ended refused or unknown is required work this run did not finish. It joins
  // the run's incomplete list (markIncomplete, below: called only once the phases run, after it is initialised) with its code and
  // what unlocks it, so every later artifact and phase still runs and the run then ends with the one halt that list makes.
  // The settlement reports a refusal as `${artifactLabel}: ${code} - ${message}`, and the declared view and chart call sites below
  // label their artifact `view <key>` / `chart <key>`. The remedy names the approval in general; the CLI flag that gives it is
  // named too, so the maker can act on the line as printed: --authorize adopt:/overwrite:view:<key> (or chart:<key>) for an adoption
  // or a drift - typed by family, because a view and a chart may share a <key> (build-model-app.js authorizationKeys,
  // reconcile-common.js approvalKey); adopt:/overwrite:webresource:<name> for a declared web resource, labelled `web resource <name>`;
  // and --allow-destructive (featureCtx.authorizedDestructive) for a removal, an emptied Quick Find or an emptied web resource.
  const cliApproval = (label, code) => {
    if (/-(?:removal|empty|clear)-not-authorized$/.test(code)) return '--allow-destructive';
    // A declared form's halt is labelled `declared form "<table>/<type>/<name>"` (form-layout-reconcile.js), and its approvals
    // are typed by family (form:<key>): a first binding of a form this run did not create needs the adoption one
    // (managed-adoption-required, form-layout-adoption-not-authorized), a saved layout that drifted the overwrite one.
    // A declared dashboard's the same way: `declared dashboard "<key>"` for the dashboard (dashboard-adoption-not-authorized,
    // dashboard-drift) and `declared dashboard "<key>/<tile>"` for one tile's drift (dashboard-tile-drift), whose overwrite
    // approval is that tile's own (host/dashboard-reconcile.js asks for dashboard:<key>/<tile>).
    // A declared business rule's or process flow's halt carries a finding labelled `declared rule "<table>/<name>"` /
    // `declared bpf "<table>/<name>"` (declaredWorkflowStop). Those families are managed whole and have no overwrite: every
    // stop an approval settles is a complete read-only adoption (adopt:rule:<table>/<name>, adopt:bpf:<table>/<name>) - a
    // match this build did not create (managed-adoption-required, create-ownership-required) or one changed outside the spec
    // (rule-drift, bpf-drift), which only a re-adoption whose declaration names the whole current body records again.
    const formAt = label.indexOf(`: ${code} \u2014 `);
    const form = formAt > 0 ? /^declared (form|dashboard|rule|bpf) "(.+)"$/.exec(label.slice(0, formAt)) : null;
    if (form) {
      const wholeWorkflow = form[1] === 'rule' || form[1] === 'bpf';
      const formVerb = wholeWorkflow
        ? (code === 'managed-adoption-required' || code === 'create-ownership-required' || /-drift$/.test(code) ? 'adopt' : '')
        : code === 'managed-adoption-required' || /-adoption-not-authorized$/.test(code) ? 'adopt' : /-drift$/.test(code) ? 'overwrite' : '';
      // A form name may hold spaces (`contoso_item/main/declared item`), so authorizeFlag quotes the printed key for the shell then.
      return formVerb ? authorizeFlag(`${formVerb}:${approvalKey(form[1], form[2])}`) : '';
    }
    const verb = /-adoption-not-authorized$/.test(code) ? 'adopt' : /-drift$/.test(code) ? 'overwrite' : '';
    const at = verb ? label.indexOf(`: ${code} \u2014 `) : -1;
    const m = at > 0 ? /^(view|chart|web resource) (.+)$/.exec(label.slice(0, at)) : null;
    if (!m) return '';
    return authorizeFlag(m[1] === 'web resource' ? `${verb}:webresource:${m[2]}` : `${verb}:${approvalKey(m[1], m[2])}`);
  };
  const featureIncomplete = (phase, label, detail = {}) => {
    const flag = cliApproval(label, String(detail.code || ''));
    const remedy = detail.remedy && flag ? `${detail.remedy}: ${flag}` : detail.remedy;
    run.markIncomplete({ ...detail, phase, code: detail.code || 'feature-incomplete', message: remedy ? `${label} (${remedy})` : label });
    runner.emit({ phase, status: 'error', label, n: 0, total: runner.total, detail: detail.remedy || (detail.unknownOutcome ? 'outcome unknown' : '') });
  };
  run.featureIncomplete = featureIncomplete;
  // What settlement scheduled for publication, drained by commitSettledPublishes.
  const settledPublishes = [];
  run.settledPublishes = settledPublishes;
  // The managed-artifacts store (bindings of declared artifacts), when the build has one.
  const managedArtifacts = opts.managedArtifacts || null;
  run.managedArtifacts = managedArtifacts;
  // The creation port: the build's own create port (opts.creates; the plain pass-through of host/creates-passthrough.js when the
  // caller brings none): fresh ids for this call, execute exactly once, nothing kept between calls. That port answers 'created'
  // whenever execute returned, but a declared artifact's execute answers the checked push ({ outcome: 'saved'|'refused'|'unknown',
  // code }, pushChecked), so a 'created' is read through that answer: only a saved push made the row.
  // Its fresh ids are the writer's entropy port's (on Node crypto.randomUUID, looked up when called, as the library binding's default).
  const basePort = opts.creates || createPassthroughCreates({ newId: run.ports.entropy.uuid });
  const createPort = {
    async run(request, execute) {
      let checked;
      const out = await basePort.run(request, async (ids) => {
        checked = await execute(ids);
        return checked;
      });
      if (!out || out.outcome !== 'created') return out;
      const outcome = checked && checked.outcome === 'saved' ? 'created' : checked && checked.outcome === 'refused' ? 'refused' : 'unknown';
      return { ...out, outcome };
    },
  };
  run.createPort = createPort;
  const featureCtx = {
    sdk: provision,
    appUniqueName: appUniqueName(spec),
    environmentFingerprint: opts.environmentFingerprint,
    managed: managedArtifacts ? { lookup: (kind, key) => managedArtifacts.lookup(kind, key) } : undefined,
    creates: createPort,
    authorizedAdoption: opts.authorizedAdoption,
    authorizedOverwrite: opts.authorizedOverwrite,
    authorizedDestructive: opts.allowDestructive === true,
    warn: opts.warn,
  };
  run.featureCtx = featureCtx;
  // Blocks the barrier first, then reports, then records bindings even if reporting threw, then schedules a clean
  // result's publication (createFeatureSettlement, engine/contract/declared-reconcile.js).
  // A declared edit the apply step made but could not settle (a push the SDK refused, or one whose outcome is unknown) stays in the
  // workspace copy, and the CLI's workspace is durable. Reset that copy to the server's (as discardUnrecordedEdits does for the app) so
  // the next run does not find it there. This discards nothing but this run's own edit: the apply step ran only because
  // refuseUnsentCopy (below) proved the copy equal to the server's just before it, or the maker approved replacing it. Only when the
  // apply step added the failure - a refusal at plan time made no edit - and best-effort: a reset that fails leaves the edit in the
  // copy, and the next run's refuseUnsentCopy refuses the item for it rather than plan over it.
  const resetUnsettledCopy = async (kind, id, plan, r) => {
    if (!id || typeof familiesOf(provision).session.fetchArtifact !== 'function') return;
    const planned = (plan.refused || []).length + (plan.unknown || []).length;
    if ((r.refused || []).length + (r.unknown || []).length <= planned) return;
    try {
      await familiesOf(provision).session.fetchArtifact(kind, id, { overwrite: true });
    } catch { /* see above */ }
  };
  run.resetUnsettledCopy = resetUnsettledCopy;
  // A declared view, chart or Quick Find view is planned over the SDK's workspace copy, and a plain fetch keeps a local edit while the
  // server has not moved (engine/support/unsynced-edits.js). A copy that differs from the SDK's snapshot of the server's would therefore be
  // planned as if the server held it: an earlier run's unsent Quick Find list reads as "already stored", "no change", success with
  // nothing written. And the build cannot tell whose the difference is - an earlier run's edit that was never sent, or a maker's own
  // (a description the spec does not declare): a diff says that something changed, never who changed it. So the build does not repair
  // it. It refuses the item before any write, keeps the copy exactly as it is, and names the two ways on: put what should stay into
  // the spec and refresh the copy, or approve replacing the local copy with the server's (--authorize overwrite:<approval>, the same
  // approval that lets the spec replace a change made on the server). A comparison that cannot be made - an SDK without diffArtifact,
  // a diff that throws, an answer with no list of changes - is no proof of a clean copy, so it is refused the same way. A clean copy
  // proceeds exactly as before, at the cost of one local diff and no request.
  // The refusal goes first among the plan's reasons: a plan made over a copy that is not the server's may refuse for what the copy holds.
  // what names the artifact in the refusal: 'view', 'chart' or 'Quick Find view'. approval is the artifact's own family-typed key
  // (reconcile-common.js approvalKey: view:<table>/<name>, chart:<table>/<name>, quickfind:<table>), the only overwrite approval
  // that may replace this copy: a view named "quickFind" and its table's Quick Find view share a plan key, never an approval.
  const refuseUnsentCopy = async (kind, what, approval, id, plan, replan) => {
    if (!id) return plan;
    let state = 'unproven';
    if (typeof familiesOf(provision).session.diffArtifact === 'function') {
      try {
        const diff = await familiesOf(provision).session.diffArtifact(kind, id);
        if (diff && Array.isArray(diff.changes)) state = diff.changes.length === 0 ? 'clean' : 'changed';
      } catch { /* unproven: see above */ }
    }
    if (state === 'clean') return plan;
    if (isAuthorized(featureCtx.authorizedOverwrite, approval)) {
      try {
        await familiesOf(provision).session.fetchArtifact(kind, id, { overwrite: true });
      } catch {
        plan.unknown.unshift(featureRefusal(plan.key, 'workspace-copy-unsent-edits', `the local copy of the ${what} ${id} could not be replaced with the server's as approved, because the server's copy could not be read; the local copy was kept and nothing was written. Re-run`));
        return plan;
      }
      return replan();
    }
    const found = state === 'changed'
      ? `the local copy of the ${what} ${id} in the workspace differs from the server's (an edit an earlier run did not send, or one made by hand)`
      : `the local copy of the ${what} ${id} in the workspace could not be compared with the server's`;
    plan.refused.unshift(featureRefusal(plan.key, 'workspace-copy-unsent-edits', `${found}, so it was not planned over and nothing was written; the local copy was kept. Put any change you want to keep into the spec, then refresh the local copy: ${RESET_WORKSPACE}. Or approve replacing the local copy with the server's (this also lets the spec replace any change made on the server): ${authorizeFlag(`overwrite:${approval}`)}`));
    return plan;
  };
  run.refuseUnsentCopy = refuseUnsentCopy;
  // A stable view or chart (createIdentity, settled through the binding store: `stable.settle`) whose row already holds exactly what
  // the spec declares, with no binding, no pin and no adoption approval (the planner's noChange without bindUnchanged,
  // reconcile-common.js bindsUnchanged): nothing is written and the row is NOT bound, because a row found is never taken over
  // silently. That is a clean result, so the build would end without a word - and the maker would read a success for a row this spec
  // does not manage, whose next declared change stops for adoption. So it is said, as a warning that names the row and the one
  // approval that binds it; the result itself is unchanged (no write, no binding, no stop). Only where a store can record the
  // binding: a declared view without createIdentity has no binding store in the CLI, so the approval would bind nothing there.
  // `id` is the row the plan read; plan.key is the family's key (reconcile-common.js approvalKey types it: view:<table>/<name>).
  const warnUnadopted = (kind, id, plan, r) => {
    if (typeof opts.warn !== 'function' || !plan || plan.action !== 'noChange' || plan.bindUnchanged || !id) return;
    if ((r.refused || []).length || (r.unknown || []).length || (r.managedBindings || []).length) return;
    opts.warn(`${kind} ${plan.key}: ${kind}-not-adopted \u2014 the ${kind} ${id} already holds what the spec declares, so nothing was written, but it is not managed by this spec: it was not bound, and a later change to its declaration stops until it is adopted. To manage it, run the build again with ${authorizeFlag(`adopt:${approvalKey(kind, plan.key)}`)}`);
  };
  run.warnUnadopted = warnUnadopted;
  const settleFeatureResult = createFeatureSettlement({ barrier: owed.barrier, markIncomplete: featureIncomplete, settled: settledPublishes, recordBinding: managedArtifacts ? (b) => managedArtifacts.recordApplied(b) : undefined });
  run.settleFeatureResult = settleFeatureResult;
  // #changed-only (pages-only fast apply): seed the LIVE app id (discovered by unique name upstream) so the
  // pages phase's `pages-requires-app` guard passes WITHOUT running the app-shell phase in this invocation.
  // The full-build path never sets opts.changedOnly, so result.created.app stays null and app-shell
  // creates/updates it exactly as before - this branch is a no-op (byte-identical) on the normal path.
  if (opts.changedOnly && opts.changedOnly.resolvedAppId) result.created.app = opts.changedOnly.resolvedAppId;
  const sol = spec.solution;
  run.sol = sol;
  // The managed binding store: the handle the CLI opened (opts.bindingGroups) is reused, never a second writer; a direct call opens
  // its own (openBuildBindingGroups), over the writer's binding store (stores.managedBindings) and url port.
  const bindingGroups = opts.bindingGroups || createBindingGroupOpeners(run.ports).openBuildBindingGroups(spec, { ...opts, barrier: owed.barrier, ports: run.ports });
  run.bindingGroups = bindingGroups;
  // The client's workflow effect gate (the engine lease's workflow port, which binds only the store its owner latched; the test
  // seam's old host hands host/deferred-workflow-gate.js) is bound to this store when the spec declares one, or the store already holds a workflow effect: an earlier run's
  // write whose outcome is still being proved keeps its row screened even after its declaration left the spec. Otherwise it stays
  // unbound and passes every request, so a build with neither sends what it always sent; a port that cannot bind stops it here, typed.
  const workflowStore = bindingGroups && bindingGroups.store;
  if ((ops ? ops.workflow : opts.workflowEffectGate) && workflowStore
    && ((spec.businessRules || []).some(isDeclaredRuleOn) || (spec.businessProcessFlows || []).some(isDeclaredBpfOn)
      || (workflowStore.snapshot().envelope.workflowEffects || []).length > 0)) {
    // The host's workflow drive where it hands one (WRITER_DEFAULTS_OPTIONAL workflowDrive: on Node host/workflow-drive.js, looked up
    // here), else the engine's; called as a method of its module, as before the run moved.
    if (ops) (run.defaults.workflowDrive ? run.defaults.workflowDrive() : workflowDrive).bindWorkflowPort(ops.workflow); else opts.workflowEffectGate.bind(workflowStore);
  }
  // Protected configuration's deferred managed-create gate (host/managed-create-transport.js), made only while protected configuration is
  // in play (protectedConfigurationInPlay) and installed on the shared HTTP client with the workflow gate. It is bound here, once, to the
  // store every attempt shares, and the hookup is made over both before the build's first service change: its debt sweep, preflight and
  // opt-in-removed stop run ahead of every write. Without a store nothing is bound and no hookup is made (create-identity-unverified).
  // A hookup the caller handed over (opts.protectedConfiguration) is used as it is. The hookup factory is the host's (engine/ports/writer.js
  // WRITER_DEFAULTS configuration; on Node host/managed-create-context.js over the host's not-found code and protected maker); the latch that keeps one hookup per gate across a whole-build retry (`run.invocation.protectedHookups`,
  // made by the entry once per invocation: engine/build/entry-pair.js) is read here, ahead of every lookup. The caller's options are copied first and every module is looked up after them, and only past the latch:
  // a retry over the same gate and store looks up and reads nothing, a new gate looks the context module up again (none is kept across
  // gates), and a build without that gate loads none of these modules.
  run.configurationOpts = opts;
  if (callsProtectedHookup(opts, workflowStore)) {
    opts.managedCreateGate.bind(workflowStore);
    const { ...given } = opts;
    const hookupArgs = [opts.managedCreateGate, workflowStore, { env: opts.env, approvals: opts.configurationApprovals, retirements: opts.configurationRetirements }];
    const made = run.invocation.protectedHookups.get(opts.managedCreateGate);
    const hookup = made && made.store === workflowStore ? made : run.defaults.configuration.protectedConfigurationFor(...hookupArgs);
    run.invocation.protectedHookups.set(opts.managedCreateGate, hookup);
    run.configurationOpts = { ...given, protectedConfiguration: hookup };
  }
  // A declared artifact that did not settle stops the build. Its result's own findings decide - never the SDK error
  // behind them: rethrown, a 5xx answer would make the runner judge an unsettled create as transient and retry it, and a
  // create that may have stored a row must be inspected first. RETRY.NEVER marks the halt `transient: false`, which
  // retryPolicyFor reads through the runner's wrapping halt. The halt says each finding and, for one an approval
  // settles, the exact flag (cliApproval), so the maker reads what to do from the halt itself. A stop with no findings (one the managed
  // settlement raised itself, e.g. create-completion-required at a local draft or a pending attempt) says its cause's own message, which
  // is where what to do is written. The halt points to an approval only when it named one: most such stops have none. A finding may carry
  // its own `label` (a declared dashboard's tile, `declared dashboard "<key>/<tile>"`), which names the approval it needs.
  // A sole `definite` finding (a proved service protection refusal, stable-view-refusal.js refusedStop) is the whole message: no footer.
  const managedStop = (phase, label, stopCode, { cause, findings = [] } = {}) => {
    const items = findings.filter((x) => x && x.code).map((x) => {
      const flag = cliApproval(`${x.label || label}: ${x.code} \u2014 `, x.code);
      return { text: `${x.code} \u2014 ${x.message}${flag ? ` (approve with ${flag})` : ''}`, ordered: x.orderedSteps === true };
    });
    if (!items.length && cause && typeof cause.message === 'string' && cause.message) items.push({ text: `${stopCode} \u2014 ${cause.message}`, ordered: cause.orderedSteps === true });
    const said = items.map((i) => i.text);
    // An item flagged `orderedSteps` (a pending create's advice, host/creates-stable-build.js pendingAdvice) lists steps in an order, and
    // its last step mentions an approval only for a later run that "asks for it": giving that approval now does not clear the stop
    // (create-completion-required). So its prose never counts as an approval to give, whatever flags it names, and the footer sends the
    // maker through the steps. The flag is data on the finding or cause, not a pattern in its text, so rewording the advice cannot flip it.
    const approvalNamed = items.some((i) => !i.ordered && /--authorize \S|--allow-destructive/.test(i.text));
    // The one stop a run again may clear by itself: an identity read of a table this invocation created that met the
    // table's metadata-cache lag (retry-policy.js isFreshTableReadLag, #796; the settlement marks it, nothing was sent).
    // The settlement has already read it again in place for as long as the build's one retry allowance lasted, so the stop
    // quotes the service's answer (freshTableLagAnswer): wrapped in the settlement's own words it would otherwise reach the
    // maker only through the cause chain, which the CLI does not print. Every other stop stays RETRY.NEVER.
    const freshLag = isFreshTableReadLag(cause);
    const next = approvalNamed ? 'Fix the cause (or give the approval named above) and run the build again'
      : items.some((i) => i.ordered) ? 'Follow the steps above, then run the build again'
        : 'Do what the message above says, then run the build again';
    const lagAnswer = freshLag ? freshTableLagAnswer(cause) : null;
    const tail = freshLag
      ? `The table was created moments ago and is still not readable${lagAnswer ? ` (the service answered ${lagAnswer})` : ''}; run the build again in a minute.`
      : `${next}; it is not retried automatically.`;
    const footer = findings.length === 1 && findings[0].definite === true ? ''
      : ` \u2014 this declared artifact did not settle, and nothing more was written for it. ${tail}`;
    const err = new BuildHalt(`${label}: ${said.length ? said.join('; ') : stopCode}${footer}`, { phase, code: stopCode, recoverable: false, retry: freshLag ? RETRY.SERVICE : RETRY.NEVER, cause });
    Object.defineProperty(err, 'findings', { value: findings, enumerable: false, configurable: true });
    // A caption-sharing observation (engine/managed/form-caption-sharing.js) rides on the stop's error, or an error it wraps, as a non-enumerable
    // `formCaptionSharingNote`: display-only text that may quote maker names and captions. It is carried up onto this halt, the same
    // way, and is NEVER part of its message: the message is what the build journal persists (build-log.jsonl, build-status.json) and
    // what the approval discovery above reads, so the note can neither name an approval nor reach a file. The CLI prints it after the
    // message (build-model-app.js haltDisplay). It is found by that property only, never by parsing a message.
    return attachFormCaptionSharing(err, captionSharingNoteOf(cause));
  };
  run.managedStop = managedStop;
  // A stored dashboard group whose last change is saved and whose publish is owed (state 'owed', no dispatch token: definitely
  // not sent) is ordinary debt to the store (managed-bindings.js classifyPersisted: eligible), and holds nothing, because the
  // run that settles that dashboard pays it, through its managed coverage and proof (publishDeclaredDashboard). A run that
  // does NOT settle it (the spec no longer declares it, declares it with the build path off, or the dashboards phase is not
  // run) has no such payer, and nothing else would stop an app write or app publish that adds or holds that dashboard, or a
  // plain publish naming it, from going ahead past a saved layer nothing proved (a later maker draft included). So this run
  // blocks its scope for the whole run: checkAppWrite refuses an app that adds or holds it, a publish naming it is not sent,
  // and the run ends incomplete naming it. Nothing is paid, discarded or marked: the store keeps the debt exactly as it was,
  // and the run that declares the dashboard again and runs its phase pays it through its proof, as it always did.
  // The one way out other than paying: a REMOVED declaration (the spec does not declare it with the build path on) whose
  // dashboard the maker deleted. Declaring it again cannot help there (its bound row is gone: dashboard-bound-row-missing),
  // so without this the fence would hold every later run for good. Before the fence, such a group with an owed,
  // definitely-unsent publish (or no publish to settle) has its root read fresh in BOTH layers by its id
  // (readSystemFormRootPresence). Only 'absent', the missing-row 404 (0x80040217) in both layers, is evidence: a row in
  // either layer, a 403, a timeout, a malformed answer or any read that fails keeps the fence (and keeps the group). On
  // that evidence the store retires the group in one change checked against what it observed before the reads
  // (retireAbsentGroup: the same observation, generation and root, no attempt, no publish that may have been sent; it
  // refuses with nothing written otherwise), which records that the root was proved gone and the group retired, NOT that
  // its content was published or its debt paid. A retirement that cannot be confirmed (a refusal, a failed store write, a
  // group that moved after this run read the store) stops this invocation before its first service write, incomplete and
  // naming the dashboard; the next invocation rereads the file. A retired group installs no fence; a block this
  // invocation already holds on the scope (a caller's barrier) is never cleared, so that invocation stays stopped and the
  // next proceeds from the file. A group with a pending attempt, or a publish that may have been sent, is not read here:
  // the store holds those (openManagedContext).
  // The keys of the dashboard and form retirements this invocation could not confirm (haltOnUnconfirmedRetirements).
  const unconfirmedRetirements = [];
  run.unconfirmedRetirements = unconfirmedRetirements;
}

module.exports = { setupFeatureState };
