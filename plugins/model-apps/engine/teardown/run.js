'use strict';
// One teardown run: the plan checked against its run guard, the steps (engine/teardown/apply.js runTeardownSteps), and the batched
// publish of the default-view resets settled however the steps end. Its I/O is its ports, taken once when the run is made:
//   apply - { handlersFor, runTeardownSteps }: the handler table and step loop of one createTeardownApply (engine/teardown/apply.js);
//   fence - { open }: opens the managed standalone fence of the app's workspace ({ environment, workspaceDir, appDir, spec } ->
//           { barrier }), read when the caller handed no barrier (scripts/host/managed-standalone-fence.js on the command line);
//   views - { stopHeld }: stops a run that a held default view holds (guard, { workspaceDir, environment }, deferred), asked only on
//           an SDK whose deletes are guarded (scripts/host/default-view-holds.js stopHeldTeardown on the command line);
//   marks - { guardedDeletes }: whether an SDK guards its deletes (sdk -> boolean, a read of the mark the compat SDK sets on itself,
//           engine/transport/push-result.js guardedDeletesOf, which only the engine root composes, so the binding hands it in).
// What a teardown deletes, in which order, and why, is said in engine/teardown/apply.js.

const runGuard = require('./run-guard.js');
const { canBatchResetDefaultViewPublishes, settleDeferredResetPublishes, warnStoppedResetPublishes } = require('./reset-publishes.js');
const { planTeardown } = require('./apply.js');
const { switchMainFormsOffAgain, stillPublishedOn } = require('./stock-main-form.js');
const { errMsg } = require('../support/err-msg.js');
const { takePorts } = require('../support/required-ports.js');

/**
 * @param {{ apply: { handlersFor: Function, runTeardownSteps: Function }, fence: { open: Function }, views: { stopHeld: Function }, marks: { guardedDeletes: Function } }} ports
 */
function createTeardownRun(ports) {
  const { apply, fence, views, marks } = takePorts('createTeardownRun', ports, { apply: ['handlersFor', 'runTeardownSteps'], fence: ['open'], views: ['stopHeld'], marks: ['guardedDeletes'] });

  // The handler table of one run: the apply's own table unless the SDK's deletes are guarded, read once from the SDK before the run
  // begins (a symbol read, no request). `guarded` overrides that reading, so a test can drive the guarded table with a stand-in SDK.
  function teardownHandlers(sdk, { guarded = marks.guardedDeletes(sdk) } = {}) {
    return apply.handlersFor(guarded);
  }

  // Execute a teardown. Dry-run discovers page candidates when an SDK reader is supplied, without writes.
  // Apply resolves each step's live id(s) and deletes them, emitting per-step status. Best-effort:
  // a failed step is recorded and teardown CONTINUES (halting mid-way would strand orphans), then
  // ok=false with an `errors[]` is returned. deps: { sdk (MakerSdk client), emit(event), warn(message) }.
  //
  // `warn` hears (and `result.warnings` lists, when there are any) the default-view resets whose publish
  // could not be confirmed, and a deleted page whose conversation history could not be fully removed. This wrapper exists so the batched publish of those resets is settled however
  // the steps end - normally, through the app-delete stop, or because a callback threw - without wrapping
  // the step loop (and re-indenting every line of it) in a try/finally.
  //
  // `opts.publicationBarrier`: a barrier the caller already filled with the managed debt of the app's workspace - the one
  // its SDK's transport is gated by; `opts.managedFenceError`: the caller's discovery failed. Without either, an apply discovers that debt here (`fence.open`). Either way a
  // table the debt withholds is not published by the resets' batched publish, in the step loop, the app-delete stop or the finally alike: that publish would put
  // live the saved state a build withheld. No store in the workspace changes nothing.
  //
  // `opts.pageReaders`: the engine's checked page-ownership readers (engine/teardown/page-readers.js createPageReaders), which the page step resolves
  // with and its record scans read, in place of this workspace's records read from the disk at once, each answer taken
  // once and each refusal made the run's own (engine/teardown/preview.js ownedPageReaders). Only the engine's teardown apply passes them;
  // with them, a page step that threw something wordless fails in fixed words (presentFailure).
  //
  // Everything effectful the run does goes through its run guard (engine/teardown/run-guard.js), made - and the plan checked against it -
  // before the first effect: once a step meets a survivor the guard has recorded it, and nothing after sends, reads, publishes or writes
  // evidence; the result carries the survivors (`survivors`, and `settled` for page evidence an earlier step settled) whatever ends the
  // run, a throw included. With no kind guarded, as today, the guard calls through and the plan is the planner's.
  async function runTeardown(spec, opts = {}, deps = {}) {
    const guard = runGuard.createRunGuard({ handlers: teardownHandlers(deps.sdk) });
    const checked = runGuard.planFor(planTeardown(spec), guard);
    const deferredResetPublishes = {
      deferPublish: canBatchResetDefaultViewPublishes(deps.sdk),
      owedByTable: new Map(),
      warnings: [],
      warn: deps.warn, stop: guard.stop,
      flushing: false,
      barrier: opts.publicationBarrier || null,
      managedFenceError: opts.managedFenceError || null,
    };
    if (opts.apply === true && !deferredResetPublishes.barrier && !deferredResetPublishes.managedFenceError && !checked.refusal) {
      try {
        deferredResetPublishes.barrier = guard.effect('read', () => fence.open({ environment: opts.env, workspaceDir: opts.workspaceDir, appDir: opts.appDir, spec })).barrier;
      } catch (error) {
        deferredResetPublishes.managedFenceError = error;
      }
    }
    const holder = {}; // a held default view (typed SDK only) stops the run before its first step:
    if (opts.apply === true && marks.guardedDeletes(deps.sdk)) guard.effect('read', () => views.stopHeld(guard, { workspaceDir: opts.workspaceDir, environment: opts.env }, deferredResetPublishes)); let result;
    try {
      result = await apply.runTeardownSteps(spec, opts, deps, deferredResetPublishes, guard, checked, holder);
      return result;
    } catch (error) {
      if (!guard.stopped) throw error;
      // A throw after the stop (a callback, the report) never replaces the survivor: the run's result is returned with it.
      result = holder.result || { ok: false, dryRun: opts.apply !== true, deleted: {}, skipped: [], errors: [] };
      result.errors.push({ step: '(teardown)', message: errMsg(error) });
      return result;
    } finally {
      // First: what this run switched on for the delete of a table that then stayed is put back, before the publish below could put it live.
      const stays = (holder.switchedOn || []).filter((form) => !holder.tablesGone.has(form.table));
      const back = stays.length ? await guard.undo(() => switchMainFormsOffAgain(deps.sdk, stays)) : { off: [], says: [] };
      await guard.effect('publish', () => settleDeferredResetPublishes(deps.sdk, deferredResetPublishes));
      const live = back.off.length ? await guard.undo(() => stillPublishedOn(deps.sdk, back.off)) : [];
      for (const message of [...back.says, ...live]) {
        deferredResetPublishes.warnings.push(message);
        if (typeof deps.warn === 'function') deps.warn(message);
      }
      if (guard.stopped) warnStoppedResetPublishes(deferredResetPublishes);
      if (deferredResetPublishes.warnings.length && result) result.warnings = deferredResetPublishes.warnings;
      if (guard.stopped && result) Object.assign(result, { ok: false, survivors: guard.survivors() }, deferredResetPublishes.publishOwed ? { code: 'publish-owed' } : {}, guard.settled().length ? { settled: guard.settled() } : {});
    }
  }

  return Object.freeze({ runTeardown, teardownHandlers });
}

module.exports = { createTeardownRun };
