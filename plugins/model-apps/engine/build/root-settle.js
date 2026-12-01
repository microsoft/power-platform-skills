'use strict';

// The engine build root's one end, shared by the command's settle and by its outer net.
//
// The command settles first, when its work is done, handing the certification read that must run against the environment
// before the root goes away; the outer net settles last, on every exit, and awaits that same end rather than starting another.
// Ending twice would release the bases twice, and a second end would find the root's sessions closed under it.
//
// A failed end never leaves a success standing: a build whose end failed may have left writes unanswered, so it is reported
// failed even though its work succeeded, with everything it reported kept. A refusal keeps its own code and detail and gets the end beside it. A thrown error
// is handed back exactly as it was thrown, so the command's net records nothing twice.

const SETTLE_CODES = Object.freeze({ ROOT_END_FAILED: 'root-end-failed', UNSETTLED: 'build-unsettled', REENTRANT: 'settle-reentrant' });

// A settle from inside the certification read would await the end that awaits that very read, so it is refused at once instead
// of joining.
const reentrant = (outcome) => Object.assign(new Error('the build root was not settled: a settle cannot run inside the certification read its end awaits'),
  { code: SETTLE_CODES.REENTRANT, ...(outcome && outcome.thrown ? { cause: outcome.thrown.error } : {}) });

// The root's end reads a primary by its presence, so a falsy thrown value is wrapped first; a returned refusal is no primary.
function primaryOf(outcome) {
  const thrown = outcome && outcome.thrown;
  if (!thrown) return null;
  return thrown.error ? thrown.error : Object.assign(new Error('the build threw a falsy value'), { cause: thrown.error });
}

// What the run withheld, copied out of the run's publication barrier as data: each item as the barrier reports it,
//   { table: 'account', blockedBy: ['<the reason>'], skipped: ['<path>'] }   or   { dashboard: '<id>', blockedBy, skipped }
// (lib/publication-barrier.js `withheld()`; the build's report site describes each with `describeWithheld`). Only those members
// are copied, strings only, and frozen at every level, so the list carries nothing of the barrier and no later block reaches it.
const NOTHING_WITHHELD = Object.freeze([]);
const strings = (list) => Object.freeze(Array.isArray(list) ? list.map(String) : []);
// Answers `{list, failure}`. The end's own answer must stand whatever the barrier does: a report that cannot be read or copied (a
// throw, an item that is not a record, a member whose read throws) leaves the list empty and is answered as a failed clean-up step,
// `{step: 'withheld', error}`, for the end to carry beside its own outcome rather than in place of it.
function snapshotWithheld(read) {
  try {
    const items = read();
    if (!Array.isArray(items) || items.length === 0) return { list: NOTHING_WITHHELD, failure: null };
    return { list: Object.freeze(items.map((e) => Object.freeze({
      ...(e.dashboard ? { dashboard: String(e.dashboard) } : { table: String(e.table) }),
      blockedBy: strings(e.blockedBy),
      skipped: strings(e.skipped),
    }))), failure: null };
  } catch (error) {
    return { list: NOTHING_WITHHELD, failure: Object.freeze({ step: 'withheld', error }) };
  }
}

// The root's end with the clean-up failures met around it: `before` ahead of the root's own, `after` (the bases', then the withheld
// snapshot's) behind. The root attached its own list to the failure it ended with; a list that grew is attached when that failure
// has none yet and can take one — a frozen failure keeps its shape, and the outcome's `cleanup` carries the list either way.
function joined(settled, before, after) {
  if (before.length === 0 && after.length === 0) return settled;
  const cleanup = Object.freeze([...before, ...settled.cleanup, ...after]);
  const error = settled.error !== null ? settled.error : cleanup[0].error;
  if (error !== null && typeof error === 'object') {
    try {
      if (Object.isExtensible(error) && !Object.hasOwn(error, 'cleanup')) Object.defineProperty(error, 'cleanup', { value: cleanup, enumerable: false });
    } catch { /* the outcome's cleanup holds it */ }
  }
  return Object.freeze({ status: 'failed', error, cleanup });
}

/**
 * The root's one end. `settle(outcome, before)` is the command's: `before` is the certification read, run in a post lease of its own
 * while the root is still whole. An uncaught failure of `before` fails the build's end — the build is then reported failed with its
 * result kept — so a command whose read is only advisory must catch that failure inside `before` and word it itself.
 * `settleOuter(outcome)` is the outer net's, run on every exit after the command's body returned: it joins the end the settle began
 * and hands back the outcome with the end's answer. Neither may be called from inside `before`: that call is refused
 * `settle-reentrant` at once, because the end it would join awaits `before`, and the end already begun completes once `before`
 * returns. Nor may either be awaited from inside any other lease's work, which an end awaits too (see the leases' withAttempt). A
 * thrown primary that is frozen cannot carry the end's failure: that failure is then only in `settle`'s own answer.
 * `withheld()` answers what the run withheld, read from `readWithheld` once the end has run (whether it succeeded, halted or failed),
 * and an empty list before then or when the report cannot be read (that failure is then the end's clean-up step 'withheld'): a
 * snapshot, so the entry can report it after the root is gone without holding the barrier.
 *
 * @param {{ withAttempt: Function, settle: (primary: Error|null, before: ReadonlyArray<object>) => Promise<object> }} leases
 * @param {() => ReadonlyArray<object>} [readWithheld] the run's publication barrier's `withheld()`, or nothing when it has none
 * @returns {Readonly<{ settle: (outcome: object, before?: Function) => Promise<object>, settleOuter: (outcome: object) => Promise<object>,
 *   withheld: () => ReadonlyArray<object> }>}
 */
function createRootEnd(leases, readWithheld = () => NOTHING_WITHHELD) {
  let ended = null;
  let withheld = NOTHING_WITHHELD;
  let settledByCommand = false;
  let inBefore = false;

  function end(outcome, before) {
    if (ended) return ended;
    ended = (async () => {
      const failed = [];
      // The certification read runs in a post lease of its own while the root is still whole. Its failure does not stop the
      // end — the bases must still be released — but the end is then not clean: an uncertified build is not a success.
      if (before !== undefined) {
        try {
          if (typeof before !== 'function') throw new TypeError('the read before the end is a function of its lease');
          await leases.withAttempt('post', async (lease) => {
            inBefore = true;
            try { return await before(lease); } finally { inBefore = false; }
          });
        } catch (error) {
          failed.push(Object.freeze({ step: 'before', error }));
        }
      }
      // Taken once the leases are finished, so no later send can add to it, and on every end: a halted or failed build owes its
      // maker the account of what it did not publish as much as a successful one does.
      const take = () => { const taken = snapshotWithheld(readWithheld); withheld = taken.list; return taken.failure; };
      let settled;
      try {
        settled = await leases.settle(primaryOf(outcome), failed);
      } catch (error) {
        // The end's own rejection stands; a snapshot failure beside it has no answer to be carried in.
        take();
        throw error;
      }
      const failure = take();
      return failure ? joined(settled, [], [failure]) : settled;
    })();
    return ended;
  }

  const settle = (outcome, before) => {
    if (inBefore) return Promise.reject(reentrant(outcome));
    settledByCommand = true;
    return end(outcome, before);
  };

  async function settleOuter(outcome) {
    if (inBefore) throw reentrant(outcome);
    // Read before awaiting the end: whether the command settled is a fact about the build, not about this call.
    const settledFirst = settledByCommand;
    const settled = await end(outcome);
    if (outcome && outcome.thrown) throw outcome.thrown.error;
    const r = outcome ? outcome.r : undefined;
    // A success whose command never settled was reported (its journal closed, its consent spent) before the root ended; that
    // order is the one the settle exists to prevent, so it is refused rather than handed on as a success.
    if (r && r.ok === true && !settledFirst) {
      throw Object.assign(new Error('the build succeeded but was never settled: its end was not awaited before it was reported'), { code: SETTLE_CODES.UNSETTLED, rootEnd: settled });
    }
    if (settled.status !== 'failed') return r;
    // What the build applied stays reported beside the failed end: the maker must learn what was written, not only that it failed.
    if (r && r.ok === false) return { ...r, rootEnd: settled };
    return { ...(r || {}), ok: false, code: SETTLE_CODES.ROOT_END_FAILED, rootEnd: settled };
  }

  return Object.freeze({ settle, settleOuter, withheld: () => withheld });
}

module.exports = { createRootEnd, joined, SETTLE_CODES };
