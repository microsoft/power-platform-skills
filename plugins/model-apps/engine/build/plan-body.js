'use strict';
// The body of a dry run of a build (no --apply): the plan half of build-model-app.js buildModelApp, run once the spec has been validated
// (`v`). It runs the build's phases through the host's runner (`deps.runBuild`) with `apply` off, narrates what they emit, stops a run
// whose halt is not one to run again, and closes with what an apply would do (build-console.js printDryRunSummary). A plan takes no
// lease, reads no approval record and opens no binding store (a dry run never opens one: binding-groups.js storeSolution), and nothing
// it is handed is written.
//
// Pure: everything it may not reach for itself is in `deps`, the CALLER's own object (build-model-app.js buildModelApp hands its
// caller's as it is), read member by member in the order, and as many times, as the build read it before the dry run became the
// engine's; or in `node`, what the caller's host gives where `deps` has none:
//   log, warn            the progress lines (stderr), each line as it is;
//   runBuild(spec, opts) the build runner of the plan host (host/build-plan-host.js), which strips what a root owns (creates,
//                        connections, the barrier) from the options it is handed;
//   publicationBarrier   the run's barrier, read on a halt only (its final outcomes and what it withheld); node.publicationBarrier()
//                        when deps has none and no root;
//   sleep(ms), now()     the wait and the clock of a retry (node.sleep when deps has none; for the clock, the function node.clock()
//                        answers, taken once where the dependencies are resolved and called bare, as the build took Date.now): called
//                        only when a halt is run again, which a plan does only when its caller set `opts.maxRetries` (the command line
//                        never does: a plan's is 0);
//   creates?, connections?  node.creates(), node.connections(env) when deps has none;
//   emit?, journal?, throttle?, bindingGroups?, latchBindingGroups? (called on deps), createNotConfirmed? and changedOnlyPlan? (read only for the closing
//   refusal line), and the build's pass-through seams (sdk, provisionSdk, sendObserver, publicationSettle, workflowEffectGate,
//   managedCreateGate, commandStateClient, provisionedLanguages, genpage, transport, typescript, managed, previewHttpClient), each
//   handed to the runner as the apply half hands it.
// `node` alone holds runId() (the run's id, drawn where a build draws it), random() (a retry's backoff draw) and url
// ({ parse(text) -> URL facts | null }, the parser a publish the customization lock refused is read with).
// The apply half (build-model-app.js buildModelAppHeld) keeps its own copy of the attempt loop until it is folded here too.

const { PHASES, STAGES } = require('../support/stages.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { cliEmit, printDryRunSummary, reportCommandStatesOfHalt } = require('./build-console.js');
const { BuildHalt } = require('../transport/halt.js');
const { offerPublicationRisk, acceptPublicationRiskAtStart, stoppedAfterEarlierAttempts, isTransientHalt, backoffMs, lockWaitMs } = require('./build-halts.js');
const { RETRY, retryPolicyFor, throttleAskOf, publishLockRefusalOf, causeChain } = require('../transport/retry-policy.js');
const { makeThrottleBudget, waitDoesNotFit } = require('../transport/throttle-budget.js');
const { finalOutcomesOf } = require('../support/push-facts.js');
const { describeWithheld } = require('../support/publication-withheld-text.js');
const { commandStateRulesOver } = require('../contract/command-state-contract.js');
// Loaded at the first call that needs them, as the entry loaded them: a plan that never halts never loads the publication writer.
const { createCommandStatePublicationObserver } = lazyFunctions(() => require('../features/commands/command-state-run.js'));
const { collectOwedPublishes, settleOwedPublishes } = lazyFunctions(() => require('./writer/publication.js'));
const { settleOwedLengths } = lazyFunctions(() => require('../features/tables/entity-provision.js'));
const { commandStateMode } = commandStateRulesOver({ PHASES, STAGES, halts: () => ({ BuildHalt, RETRY }) });

/**
 * @param {object} spec the validated App Spec
 * @param {object} opts the build options of a dry run (`apply` falsy)
 * @param {object} deps see the head of this file
 * @param {{ warnings?: string[] }} v the validation's answer
 * @param {{ runId: Function, random: Function, url: { parse: Function }, sleep: Function, clock: Function, creates: Function,
 *   connections: Function, publicationBarrier: Function }} node see the head of this file
 */
async function planBody(spec, opts, deps, v, node) {
  const log = deps.log || (() => undefined);
  // Non-blocking validation advisories (a PRE-EXISTING duplicate page name the build does not create, say) are narrated, not halted on.
  for (const w of v.warnings || []) log(`\u26a0 ${w}`);
  const counts = { ok: 0, skip: 0, error: 0 };
  const journal = deps.journal;
  // Tee the engine's progress events into the journal a caller hands in (the command line hands none to a plan).
  const baseEmit = deps.emit || cliEmit(log, { apply: opts.apply, counts });
  const emit = journal ? (e) => { baseEmit(e); journal.record(e); } : baseEmit;
  const sleep = deps.sleep || node.sleep;
  // One budget for all the waiting a run does when a service throttles (engine/transport/throttle-budget.js): the command line hands
  // the one it made before the SDK; a caller that gives none gets one of its own.
  const throttle = deps.throttle || makeThrottleBudget({ warn: deps.warn });
  const now = deps.now || node.clock();
  const { random, url } = node;
  // The run's id, drawn where a build draws it at its start (an apply binds its approval record to it): unused by a plan, drawn so
  // the ids drawn after it are the ones a dry run has always drawn.
  node.runId();
  // commandStates (engine/contract/command-state-contract.js commandStateMode, the rule features/commands/command-state-run.js makes for a build): refused here, before anything is read.
  const commandStateModeOfRun = commandStateMode(spec, { apply: !!opts.apply, publish: !!opts.publish, phases: opts.phases || PHASES, changedOnlyFast: !!(opts.changedOnly && opts.changedOnly.fastApply) });
  if (commandStateModeOfRun.mode === 'error') {
    const msg = `${commandStateModeOfRun.code}: ${commandStateModeOfRun.message}`;
    log(`\n\u2717 ${msg}`);
    if (journal) journal.close({ status: 'halt', phase: 'preflight', label: 'command-state-mode', detail: commandStateModeOfRun.code });
    return { ok: false, errors: [msg] };
  }
  const commandStateObserver = commandStateModeOfRun.mode === 'apply' ? createCommandStatePublicationObserver() : null;

  const maxRetries = opts.maxRetries != null ? opts.maxRetries : 0;
  const runBuild = typeof deps.runBuild === 'function' ? deps.runBuild : (() => { throw new TypeError('buildModelApp: deps.runBuild is the build runner the host hands in'); })();
  const creates = deps.creates || node.creates();
  // A build over a run's root has the root's connections, barrier and end; one with no root makes its own.
  const rooted = typeof deps.complete === 'function';
  const connections = deps.connections || (!rooted && opts.env ? node.connections(opts.env) : undefined);
  const owedAcrossAttempts = new Map();
  const publicationBarrier = deps.publicationBarrier || (!rooted ? node.publicationBarrier() : undefined);
  let owedLengths = [];
  // Kept for the whole invocation and handed to every attempt, as the apply half does (build-model-app.js buildModelAppHeld).
  const createdTables = new Set(), seededSamples = new Map();
  let retriesUsed = 0;
  let lockRefusals = 0;
  let lockWaitedMs = 0;
  let bindingGroups = deps.bindingGroups || null;
  let riskCheckedAtStart = false;
  let r;
  const declinedCount = () => (typeof throttle.declined === 'function' ? throttle.declined().count : 0);
  for (let attempt = 1; ; attempt++) {
    counts.ok = counts.skip = counts.error = 0; // the summary reflects the final attempt
    const declinedBefore = declinedCount();
    try {
      // A dry run opens no binding store (binding-groups.js openBuildBindingGroups answers null without an apply); the host is told so
      // at each attempt, as the apply half tells it the store it opened.
      if (!bindingGroups && deps.latchBindingGroups) deps.latchBindingGroups(bindingGroups);
      if (!riskCheckedAtStart) {
        riskCheckedAtStart = true;
        const accepted = acceptPublicationRiskAtStart(bindingGroups && bindingGroups.store, opts.publicationRisk, deps.warn || log);
        if (accepted.length) {
          const halt = new BuildHalt(`the build recorded the accepted risk of ${accepted.length} unconfirmed managed publish(es) (${accepted.map((a) => a.approval).join(', ')}) and stopped before writing anything. Their publish is owed again: run the build again, without the approval, to publish them after the usual checks (a dashboard whose declaration the spec no longer holds stays owed, and its stop says so, until the declaration is restored).`, {
            phase: 'preflight', code: 'publication-risk-accepted', recoverable: true, retry: RETRY.NEVER,
          });
          Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
          throw halt;
        }
      }
      r = await runBuild(spec, {
        publicationBarrier,
        ...(bindingGroups ? { bindingGroups } : {}),
        ...(deps.sendObserver ? { sendObserver: deps.sendObserver } : {}), ...(deps.publicationSettle ? { publicationSettle: deps.publicationSettle } : {}),
        ...(deps.workflowEffectGate ? { workflowEffectGate: deps.workflowEffectGate } : {}),
        ...(deps.managedCreateGate ? { managedCreateGate: deps.managedCreateGate } : {}),
        ...(opts.configurationApprovals ? { configurationApprovals: opts.configurationApprovals } : {}),
        ...(opts.configurationRetirements ? { configurationRetirements: opts.configurationRetirements } : {}),
        ...(attempt === 1 && opts.configurationQuarantineAcknowledgment ? { configurationQuarantineAcknowledgment: opts.configurationQuarantineAcknowledgment } : {}),
        ...(opts.commandStateApprovals ? { commandStateApprovals: opts.commandStateApprovals } : {}),
        ...(deps.commandStateClient ? { commandStateClient: deps.commandStateClient } : {}),
        ...(commandStateObserver ? { commandStateObserver } : {}),
        sdk: deps.sdk,
        provisionSdk: deps.provisionSdk,
        owedLengths,
        createdTables, seededSamples,
        apply: opts.apply,
        sampleData: opts.sampleData,
        publish: opts.publish,
        livePlan: opts.livePlan, ...(opts.nonInteractive === true && opts.allowDestructive !== true ? { probeAppExistence: true } : {}), // the collision gate's question, for a dry run
        phases: opts.phases,
        appDir: opts.appDir,
        env: opts.env,
        languageCode: opts.languageCode,
        preResolvedLanguageCode: opts.preResolvedLanguageCode,
        provisionedLanguages: deps.provisionedLanguages,
        warn: deps.warn,
        genpage: deps.genpage,
        transport: deps.transport,
        typescript: deps.typescript,
        workspaceDir: opts.workspaceDir,
        // A plan holds no build lease.
        buildLease: undefined,
        authorizedFormRemovals: undefined,
        authorizedSitemapRemovals: undefined,
        allowDestructive: opts.allowDestructive,
        authorizedDestructive: opts.authorizedDestructive,
        ...(opts.authorizedAdoption ? { authorizedAdoption: opts.authorizedAdoption } : {}),
        ...(opts.authorizedOverwrite ? { authorizedOverwrite: opts.authorizedOverwrite } : {}),
        ...(opts.authorizedWebResourceAdoption ? { authorizedWebResourceAdoption: opts.authorizedWebResourceAdoption } : {}),
        ...(opts.authorizedWebResourceOverwrite ? { authorizedWebResourceOverwrite: opts.authorizedWebResourceOverwrite } : {}),
        creates,
        changedOnly: opts.changedOnly,
        configurationBindings: opts.configurationBindings,
        managed: deps.managed,
        connections,
        baselineSpec: opts.baselineSpec,
        throttle,
        emit,
        // --preview-push: the read-only client the preview reads through, spread in only when asked.
        ...(opts.previewPush === true ? { previewPush: true, httpClient: deps.previewHttpClient } : {}),
      });
      break;
    } catch (err) {
      if (err && err.owedPaid) owedAcrossAttempts.clear();
      collectOwedPublishes(owedAcrossAttempts, err && err.owedPublishes);
      if (err && Array.isArray(err.owedLengths)) owedLengths = err.owedLengths;
      let halted = err;
      // A push answered final (push-facts.js) vetoes every further attempt, whichever error this one reports.
      const transient = isTransientHalt(err, { spec }) && !finalOutcomesOf(publicationBarrier).length;
      const ask = transient ? throttleAskOf(err) : null;
      const budgetHalt = (askedMs, waitMs) => new BuildHalt(`${err && err.phase ? `${err.phase} stopped` : 'the build stopped'}: ${waitDoesNotFit(throttle, { askedMs, waitMs })}`, {
        phase: err && err.phase, code: 'throttle-budget-exhausted', recoverable: true, cause: err, retry: retryPolicyFor(err), statusCode: 429,
      });
      // A throttle that stopped a request in THIS run of the phases (the client's wait did not fit the budget): stop here.
      const refused = transient && ask.throttled && declinedCount() > declinedBefore ? throttle.declined() : null;
      // A publish the customization lock refused waits for the lock on the next run (retry-policy.js publishLockRefusalOf).
      const lock = transient ? publishLockRefusalOf(err, url) : null;
      if (lock) lockRefusals += 1;
      if (refused) {
        halted = budgetHalt(Math.max(ask.askedMs, refused.askedMs), refused.waitMs);
      } else if (retriesUsed < maxRetries && transient) {
        retriesUsed += 1;
        const ordinary = backoffMs(retriesUsed, random);
        const left = typeof throttle.remainingMs === 'function' ? throttle.remainingMs() : Infinity;
        const backoff = opts.retryDelayMs != null ? opts.retryDelayMs : lock ? Math.max(ordinary, Math.min(lockWaitMs(retriesUsed, random), left)) : ordinary;
        // What is LEFT of what the service asked of the next send, in whole seconds, never less than the build's own backoff.
        const leftOf = (askedMs, notBefore) => (notBefore > 0 ? Math.ceil(Math.min(askedMs || Infinity, Math.max(0, notBefore - now())) / 1000) * 1000 : 0);
        const asked = leftOf(ask.askedMs, ask.notBefore);
        const lockAsked = lock ? leftOf(lock.askedMs, lock.notBefore) : 0;
        const delay = Math.max(backoff, asked, lockAsked);
        if (ask.throttled && !throttle.fits(delay)) {
          halted = budgetHalt(ask.askedMs || (lock && lock.askedMs) || asked, delay);
        } else {
          if (ask.throttled) throttle.spend(delay);
          if (lock) lockWaitedMs += delay;
          const why = lock ? 'a publish was refused because another customization is running' : 'transient error';
          if (journal) journal.record({ phase: err && err.phase, status: 'retry', label: `${why} (attempt ${retriesUsed}/${maxRetries}) \u2014 retrying in ${delay}ms`, detail: String((err && err.message) || err) });
          const askedOf = lockAsked > asked ? lock.askedMs || lockAsked : ask.askedMs || asked;
          const askNote = Math.max(asked, lockAsked) > 0 ? ` (the service asked to wait ${Math.ceil(askedOf / 1000)} s)` : '';
          log(`\n\u27f3 ${why} in ${err && err.phase} \u2014 retrying (attempt ${retriesUsed}/${maxRetries}) after ${delay}ms${askNote}\u2026`);
          await sleep(delay);
          continue;
        }
      }
      if (lock) {
        log(`\n\u2716 a publish was refused ${lockRefusals} time${lockRefusals === 1 ? '' : 's'} because another customization (a solution import or another publish) was running; the build waited ${Math.round(lockWaitedMs / 1000)} s for it. Run the same command again once that operation has finished.`);
      }
      // A plan has no publish phase to have stopped before, so what an earlier attempt owes is settled without the spec's tables.
      const writesStopped = !!(err && err.stopsServiceWrites === true) || !publicationBarrier;
      if (writesStopped) {
        halted = stoppedAfterEarlierAttempts(err, attempt, [...owedAcrossAttempts.values()], owedLengths, deps.warn);
      } else if (rooted) {
        const owed = [...owedAcrossAttempts.values()].filter((t) => publicationBarrier.allowTarget(t, 'settle after a halt'));
        await deps.settleHalt(err, halted, { owed, tables: undefined, lengths: owedLengths, warn: deps.warn }, { publish: (provision) => settleOwedPublishes(provision, owed, deps.warn, commandStateObserver ? { checked: true } : undefined), withheld: () => { if (typeof deps.warn === 'function') for (const w of publicationBarrier.withheld()) deps.warn((causeChain(err).map((e) => e.withheldText).find(Boolean) || describeWithheld)(w)); }, lengths: (sdk, provision) => settleOwedLengths({ sdk, provision, spec, owed: owedLengths, warn: deps.warn, sleep }) });
      } else {
        await settleOwedPublishes(deps.provisionSdk || deps.sdk, [...owedAcrossAttempts.values()].filter((t) => publicationBarrier.allowTarget(t, 'settle after a halt')), deps.warn, commandStateObserver ? { checked: true } : undefined);
      }
      if ((!rooted || writesStopped) && typeof deps.warn === 'function' && publicationBarrier) for (const w of publicationBarrier.withheld()) deps.warn((causeChain(err).map((e) => e.withheldText).find(Boolean) || describeWithheld)(w));
      if (!rooted && !writesStopped) await settleOwedLengths({ sdk: deps.sdk, provision: deps.provisionSdk || deps.sdk, spec, owed: owedLengths, warn: deps.warn, sleep });
      offerPublicationRisk(halted, { say: deps.warn || log });
      reportCommandStatesOfHalt(err, halted, deps.warn || log);
      if (journal) journal.close({ status: 'halt', phase: halted && halted.phase, code: halted && halted.code, recoverable: !!(halted && halted.recoverable), message: String((halted && halted.message) || halted), ...counts });
      if (rooted) await deps.complete({ r: null, thrown: { error: halted } });
      throw halted;
    }
  }
  // #559: a dry run closes with what an apply would DO (build-console.js printDryRunSummary).
  const unconfirmed = Boolean(opts.nonInteractive === true && opts.allowDestructive !== true && r && r.appExists && r.appId && deps.createNotConfirmed && await deps.createNotConfirmed(r.appId));
  printDryRunSummary(r, spec, opts, () => deps.changedOnlyPlan, log, unconfirmed);
  if (journal) journal.close({ status: r && r.dryRun ? 'dry-run' : 'done', ...counts });
  // The advisories ride on the result too, so programmatic callers see them; never over an error result's shape.
  if (r && typeof r === 'object' && (v.warnings || []).length) r.warnings = v.warnings;
  return r;
}

module.exports = { planBody };
