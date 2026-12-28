'use strict';
// The logical calls of a read-only session family (transport/continuation-chain.js): who may follow a continuation link is the call
// that read the page, never the request that read it, so the session root opens each call as a scope of its own.
//
// `readCallsOf` answers the `calls` a facade is made with (transport/read-only-session.js readOnlyFacade): each `open()` opens one
// child scope of the gate run beneath `base` (the family's root view, or a theme read's child scope), its `readCall` facet a token
// made for that call alone, and answers the SDK as that scope sees it - so every request of the call, on every page and every retry
// beneath one, carries the call's identity, and no other call's. The scope is opened synchronously (`withScope` runs its function at
// once) and held open until `end(verdict)`: no promise turn is added to the caller's chain. `end` hands the verdict to the checked
// transport and, unless the chain goes on ('open'), closes the scope at once: a request of the call after it ends is refused.
//
// `chainFaultOf` is what the family's page chains left when the operation's use ended: a refused follow, a call that completed with
// a page unread, or a declared chain still holding a page. Any of them makes the run fail, however the operation answered - its
// caller may have caught the refusal and gone on with fewer rows, which is never a successful read.

const { SESSION_CLOSED } = require('../transport/read-only-session.js');
const { CONTINUATION_UNFINISHED } = require('../transport/continuation-chain.js');

/**
 * `optional` says whether this family can make a read the run can do without (`open(true)`): one whose call's token says `once`, so
 * the gate has each of its requests sent once, whatever answers (gate-run.js `sendOnce`) - never again after a refused token, so it
 * cannot have the run signed in anew. The transport says so (run-transport.js `optionalReads`): not where the host signs, as there the
 * answer itself can end the run, nor in a run with a deadline, whose time a slow one would take from the reads the run needs.
 * @param {{ record: { gateRun: object, checked: object }, base: { withScope: Function }, made: object, makeError: Function, optional?: boolean }} parts
 * @returns {{ optional: boolean, open(once?: boolean): { sdk: object, end(verdict: string): void } }}
 */
function readCallsOf({ record, base, made, makeError, optional = false }) {
  return Object.freeze({
    optional,
    open(once = false) {
      const token = Object.freeze(Object.assign(Object.create(null), once ? { once: true } : {}));
      let view = null;
      let release = null;
      const opened = base.withScope(record.gateRun.readCall(token), (scoped) => {
        view = scoped;
        return new Promise((resolve) => { release = resolve; });
      });
      // What the scope's promise settles with is the call's own outcome, handed over by the facade; this one only ends it.
      opened.then(undefined, () => {});
      if (view === null) throw makeError(SESSION_CLOSED, 'This session was closed; nothing was sent.');
      const sdk = view.seen(made);
      let ended = false;
      return Object.freeze({
        sdk,
        end(verdict) {
          if (ended) return;
          record.checked.endCall(token, verdict);
          if (verdict === 'open') return;
          ended = true;
          record.gateRun.cancel(view);
          release();
        },
      });
    },
  });
}

/** The first page chain fault of a family's checked transport, or null. */
function chainFaultOf(checked, makeError) {
  if (!checked) return null;
  const fault = checked.fault();
  if (fault) return fault;
  const left = checked.outstanding();
  if (left > 0) return makeError(CONTINUATION_UNFINISHED, `This read ended with ${left} page(s) of a collection it was handed a link to and never read; it is not complete.`);
  const following = checked.following();
  return following > 0 ? makeError(CONTINUATION_UNFINISHED, `This read ended with ${following} page(s) it followed a link to and had not been answered yet; it is not complete.`) : null;
}

module.exports = { readCallsOf, chainFaultOf };
