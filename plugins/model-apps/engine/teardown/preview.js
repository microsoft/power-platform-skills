'use strict';
// The teardown PREVIEW: what a teardown of this App Spec would remove, read and never changed - the plan half of the command line's
// runner (scripts/host/sdk-teardown.js runTeardown / runTeardownSteps without --apply), for the engine's read-only operation
// (engine/operations/app-teardown-plan.js). The apply half stays the command line's, and nothing here can reach it: this module is
// handed a read-only client and the page-ownership readers, and has no delete, publish or record write to call.
//
// The steps are the command line's, in its order:
//   1. the run guard is made from `handlers` (run-guard.js createRunGuard) and the plan checked against it (planFor) before any read;
//      a plan it refuses is a failed preview - the refused step kept, every other step "not attempted" (stoppedLabel) - and nothing
//      is read, as the command line's refusedPlan answers (with the guard's survivors, as its runner adds them). `handlers` is the table whose `guarded` flags the plan is judged by; the
//      flags are read once, when the guard is made, so the preview and an apply judge one frozen set;
//   2. what must be known before anything goes is read (preflight.js, the run's own): a managed app or solution, or a fact that can not be read, is a
//      failed preview; the forms that stay, with what they use, and the tables of process flows are said on their lines;
//   3. each generative-page step is resolved, through the guard's `effect('read')`, by the shared resolver (page-preview.js
//      resolvePageCandidates) with the caller's page-ownership readers; a step whose resolution throws, whatever it throws (a falsy
//      value too: failedStep) - incomplete ownership evidence among them (features/pages/ownership-records.js refuses it) - is a
//      FAILED step, never an empty one;
//   4. the forms are scanned for the pages a step would delete (dryRunFormBlockers over pageDeletionReferences), through the guard;
//   5. the lines are made (previewLines) and each is handed to `emit` as it is made.
// The answer is the command line's: { ok, dryRun: true, plan: [label...], errors?: [{ step, message }] }.

const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { errMsg } = require('../support/err-msg.js');
const { planTeardown } = require('./plan.js');
const { createRunGuard, planFor } = require('./run-guard.js');
const { stoppedLabel } = require('./delete-outcomes.js');
const { resolvePageCandidates, dryRunFormBlockers, previewLines } = require('./page-preview.js');
const { pageDeletionReferences } = require('../features/forms/page-reference-guard.js');
const { preflightTeardown, refusedLines, pagesRead, NOTHING_READ } = require('./preflight.js');

// What a page step that THREW is recorded as: failed, whatever was thrown. The catch is what says the step failed - never the thrown
// value's truthiness: a reader or a port may reject with undefined, null, '' or 0, and a resolution stored as `{ error }` and later
// tested by `if (error)` read such a rejection as a clean step, so the preview said nothing would be found and answered ok.
// The reason is the words of an error (its own non-empty message) or of a non-empty string; anything else - a falsy value, an
// object that is no error, an error with no words or whose message cannot be read - gets FIXED words, so nothing the host or a
// port chose to throw decides what the line says or whether it is a failure. Candidates are kept only from an error, as the
// resolver attaches them (page-preview.js resolvePageCandidates).
const NO_REASON = 'the page step failed without a readable reason, so which pages this app made is not known - re-run the teardown';
function failedStep(error) {
  let reason = NO_REASON;
  let candidates;
  try {
    if (typeof error === 'string') {
      if (error.trim() !== '') reason = error;
    } else if (error instanceof Error || Object.prototype.toString.call(error) === '[object Error]') {
      const message = error.message;
      if (typeof message === 'string' && message.trim() !== '') reason = message;
      if (Array.isArray(error.candidates)) candidates = error.candidates;
    }
  } catch {
    // An error whose members cannot be read keeps the fixed words and no candidates.
  }
  return { failed: true, error, reason, ...(candidates ? { candidates } : {}) };
}

// The page-ownership readers a caller handed the command line's runner (scripts/host/sdk-teardown.js `opts.pageReaders`), as the runner
// takes them. Each answer is taken ONCE: `new Promise(resolve => resolve(answer))` reads a thenable's `then` a single time and calls it on
// the answer itself, so a host thenable whose `then` answers only once still works, and the runner's later `isThenable` checks meet a
// plain promise. A refusal becomes the runner's own Error, its words read once (failedStep) - never the value the host threw, whose
// message could say one thing now and throw later, and never a falsy value that a later `if (error)` would read as a clean step. The
// ownership answer is checked before anything else reads it: one that is no `{ created: [], teardown: [] }` refuses at once, so neither
// the pending creations nor the manifest are read on a guess. No readers (a falsy option) is none: the run reads the disk itself.
const UNREADABLE_OWNERSHIP = 'the page-ownership records gave no readable answer, so which pages this app made is not known - re-run the teardown';
function takenOnce(read, take) {
  return new Promise((resolve) => resolve(read())).then(take, (error) => { throw new Error(failedStep(error).reason); });
}
function ownedPageReaders(readers) {
  if (!readers) return null;
  return {
    ownership: () => takenOnce(() => readers.ownership(), (owned) => {
      const created = owned ? owned.created : undefined;
      const teardown = owned ? owned.teardown : undefined;
      if (!Array.isArray(created) || !Array.isArray(teardown)) throw new Error(UNREADABLE_OWNERSHIP);
      return { created, teardown };
    }),
    pendingCreations: () => takenOnce(() => readers.pendingCreations(), (pending) => pending),
    creations: (solution) => (readers.creations ? takenOnce(() => readers.creations(solution), (held) => held) : []),
  };
}

// A page step that THREW, as the runner keeps it when the caller handed it readers: an error or text with words as thrown (the runner
// reads its candidates and code later, as it always has), anything wordless - a falsy value, an error with no message - as an Error in
// the fixed words, because the runner tests `if (prepared.error)`: a falsy throw would be taken for no error, and the app deleted
// before the page step failed on what it never resolved.
const presentFailure = (error) => (failedStep(error).reason === NO_REASON ? new Error(NO_REASON) : error);

/**
 * @param {object} spec a structurally valid App Spec
 * @param {{ sdk: { queryRecords: Function, dataverse: object }, readers: { ownership: Function, pendingCreations: Function },
 *   handlers?: object, emit?: (event: { phase: string, status: string, label: string, n: number, total: number }) => void,
 *   wait?: (ms: number) => Promise<unknown> }} parts `wait`: before a question whose answers disagree is asked again
 * @returns {Promise<{ ok: boolean, dryRun: true, plan: string[], errors?: Array<{ step: string, message: string }>, survivors?: object[] }>}
 */
async function previewTeardown(spec, { sdk, readers, handlers = {}, emit = () => undefined, wait = null }) {
  const guard = createRunGuard({ handlers });
  const { plan, refusal } = planFor(planTeardown(spec), guard);
  if (refusal) {
    guard.raise(refusal);
    const at = refusal.survivorRows[0].step;
    const labels = plan.map((p) => (p.label === at ? refusal.label : stoppedLabel(p.label, at)));
    labels.forEach((label, i) => emit({ phase: plan[i].phase, status: 'skip', skip: plan[i].label === at ? refusal.keptRows : 'not-attempted', label, n: i + 1, total: plan.length }));
    return { ok: false, dryRun: true, plan: labels, errors: [{ step: at, message: errMsg(refusal) }], survivors: guard.survivors() };
  }
  const pageResolutions = new Map();
  for (const step of plan.filter((p) => p.kind === 'genpage')) {
    try {
      pageResolutions.set(step, { resolved: await guard.effect('read', () => resolvePageCandidates(sdk, step.target, readers)) });
    } catch (error) {
      pageResolutions.set(step, failedStep(error));
    }
  }
  // After the page step's look at the workspace's records, as the run has it (apply.js): a connection used before a long look is closed by then.
  const facts = pagesRead(pageResolutions) ? await guard.effect('read', () => preflightTeardown(plan, spec, requestClientOf(sdk), { wait, workspace: readers && readers.creations })) : NOTHING_READ;
  if (facts.refusal) {
    const { labels, errors } = refusedLines(plan, facts.refusal, emit);
    return { ok: false, dryRun: true, plan: labels, errors, ...(facts.offer ? { offer: facts.offer } : {}) };
  }
  const formBlockers = await dryRunFormBlockers(plan, pageResolutions, (ids) => guard.effect('read', () => pageDeletionReferences(requestClientOf(sdk), ids)));
  const { labels, errors } = previewLines(plan, pageResolutions, formBlockers, emit, facts);
  return { ok: errors.length === 0, dryRun: true, plan: labels, ...(errors.length ? { errors } : {}), ...(facts.offer ? { offer: facts.offer } : {}) };
}

module.exports = { previewTeardown, ownedPageReaders, presentFailure };
