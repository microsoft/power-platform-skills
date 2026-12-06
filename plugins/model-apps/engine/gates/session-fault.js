'use strict';
// THE SESSION FAULT of one invocation's read session (gates/session-root.js): the first read the ENGINE refused, kept at the point of
// refusal — whatever the caller (the SDK, or the operation's feature code) then does with the rejection. A caller may catch a refusal
// and go on with fewer rows; that is never a complete read, so a faulted session settles as a failure with this fault, and its
// publication is refused: native-views.js asks `fault()` in the turn of the staging commit (read/staging-publish.js), and the engine
// asks it again once the operation returned (create-with-profile.js), so a refusal after an acknowledged commit fails the run too.
//
// What raises it, each where it refuses, in ANY scope — a theme read scope's too (nothing raises it twice in effect: the first wins,
// over a later cancel and over leaks and release failures found at close — the session root answers it; a refusal raised once the
// run was cancelled is the cancel's own and is not kept, see createSessionFault):
//   the checked transport   the read policy, a continuation link no page of the call issued (transport/continuation-chain.js), a
//                           call after the session closed or was cancelled (transport/read-only-session.js)
//   the facade              an argument or a result it does not approve, a call after it was revoked, a call it cannot open
//                           (read-only-session.js)
//   the gate                a view's own refusal (its scope closed, its attempt over, another scope's ticket), a scope or a handle it
//                           refuses to open (gates/gate-run.js `told`), the run transport's admission (the read policy, no ticket, a
//                           spent one) and its fence (signature, dispatch, the handoff check: transport/run-transport.js)
//   the session root        a preparation read after preparation is over, a theme read opened for an SDK it does not guard, and,
//                           when the use ends, a page chain left unfinished (READ_CONTINUATION_UNFINISHED: a link a call was handed
//                           and never followed, or a follow claimed and never answered — gates/read-calls.js `chainFaultOf`)
//   the run's tokens        a token the host says was issued to another account than the operation's (engine/tokens.js
//                           IDENTITY_CHANGED), refused as it is acquired (native-views.js `getToken`); it STOPS the session too:
//                           every later send is refused at the hand-off (`stop` and `fence`, below)
// The inventory is derived from the source and kept current by engine/tests/refusal-fault-sink.test.js. A theme capture's own latch
// (gates/theme-facets.js) serves the capture's verdict only; it is no substitute for this fault.
// What does NOT raise it:
//   - a status the SERVICE answered, or a transport failure (a reset): a server failure is the feature code's to judge, exactly as
//     on the command line, which reads the same answer with the same code;
//   - what an ANSWER says (a theme answer naming another app, a link out of the settings collection, a page with no rows, a page with
//     no `value`, a page linking to itself): a judgment of content is the reader's, as it is on the command line, which reads the same
//     answer — a follow's claim is settled once its request was ANSWERED, whatever the answer says;
//   - a pager's own check (collectionRows refusing a repeated link before it sends it, the SDK refusing a link to another origin
//     before it is sent): the engine refused nothing, and the command line reads the same pager.
// scripts/tests/app-read-chain-settlement.test.js holds each anomaly to what the command line does with the same answers.

/**
 * @param {{ sealed?: () => boolean }} [options] `sealed()` true once the invocation was cancelled: a refusal raised after that is
 *   the cancel's own consequence (the cancel revoked every session and scope, so what is still asked is refused), never the first
 *   fault — a cancelled run with no earlier fault stays cancelled. A fault raised before the cancel is kept, and wins over it. A
 *   `sealed` that throws seals nothing: the refusal is kept, so the run fails rather than passing as cancelled.
 * @returns {{ raise(error: Error): Error, stop(error: Error): Error, fault(): (Error|null), fence(admit: Function, refusal: () => Error): Function }}
 *   `raise` keeps `error` when it is the first, and answers it (so a refusal is raised and rejected in one expression); `stop` raises
 *   it and ends the session's sends (below); `fault` answers the first raised, or null; `fence` is `admit`, refusing first once stopped.
 */
function createSessionFault({ sealed = () => false } = {}) {
  let first = null;
  let stopped = false;
  const isSealed = () => { try { return sealed() === true; } catch { return false; } };
  const raise = (error) => {
    if (first === null && error !== null && error !== undefined && !isSealed()) first = error;
    return error;
  };
  return Object.freeze({
    raise,
    // Most refusals leave the session sending what it still admits: a caller that catches one may read on (its run fails anyway),
    // and the proofs watch what it then sends. A refusal that STOPS it ends its sends there: an access token issued to another
    // account than the operation's (native-views.js), refused as it is acquired — the client that asked still holds the bearer it
    // sent before and would sign its next request with it. Kept as a fault like any other (the first still wins), so the run fails
    // and publishes nothing; and stopped even once the run was cancelled, so nothing leaves either way.
    stop(error) {
      stopped = true;
      return raise(error);
    },
    fault: () => first,
    // Asked as the send policy is, in the session's hand-off (transport/run-transport.js: an ungated send's admission, a gated
    // one's final word), which tells its refusal to the sink.
    fence: (admit, refusal) => (...args) => {
      if (stopped) throw refusal();
      return admit(...args);
    },
  });
}

module.exports = { createSessionFault };
