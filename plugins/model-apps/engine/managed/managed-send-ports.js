'use strict';
// How a managed attempt (managed-feature-contract.js runManagedFeature) takes the window that counts its sends: the
// ambient send observer installed on the build's transport (createAttemptSendObserver), or the owner half of the build's
// dispatch (engine/gates/build-dispatch.js createBuildDispatch `owner`: { window, commit, endCommitted }). Exactly one,
// or neither. Either way the attempt's window is opened after markSending under the epoch it answered, closed (left
// trailing) after the change is applied, and ended only once the attempt's durable commit has succeeded: a window ended
// after a failed commit would stop counting sends the attempt may still make, and an uncounted send is one the next
// run reads as unsent and sends again. A managed scope publish takes its send permit the same way: the barrier's, or the
// producer half's (sendPermitOf), whose mark the send waits on (dispatchMark).
const { CODES } = require('./binding-facts.js');

const refused = (message) => Object.assign(new Error(message), { code: CODES.notSettled });

// The adapter handle of a window opened through an owner half: it carries the owner and the owner's own handle in a private
// field, so only this module reads them and no table outlives the windows. A handle the ambient observer answered has no such
// field, so its own close() and end() are called exactly as before.
class OwnedWindow {
  #owned;
  constructor(handle, owned) {
    this.#owned = owned;
    this.close = () => { handle.close(); };
    Object.freeze(this);
  }
  static ownedOf(w) { return w !== null && typeof w === 'object' && #owned in w ? w.#owned : undefined; }
}

/**
 * The send window source of a runManagedFeature call, checked before anything is read or written: `args.sendObserver`
 * as before (it must be installed, and the store must count), else `args.dispatchOwner`, an owner half whose three
 * members are captured once here. Answers null (no window), the observer itself, or an adapter with the observer's
 * `open(store, token, epoch)`: it opens the owner's window (the owner counts on its own store; the epoch is never
 * undefined here, so it stays fenced). The window's epoch is markSending's answer as it is, or null for none, and the
 * owner and its run judge it; only the `sendEpoch` that `apply` is told must be a safe integer (else null).
 */
function sendWindowOf(args, store) {
  const observer = args.sendObserver || null;
  if (observer && (typeof observer.open !== 'function' || observer.installed !== true || typeof store.noteAttemptDispatch !== 'function')) {
    throw refused('runManagedFeature was given a send observer that is not installed on the build\'s transport');
  }
  const owner = args.dispatchOwner || null;
  if (!owner) return observer;
  if (observer) throw refused('runManagedFeature takes the build\'s send observer or its dispatch owner, not both');
  const { window: openWindow, commit, endCommitted } = owner;
  if (typeof openWindow !== 'function' || typeof commit !== 'function' || typeof endCommitted !== 'function' || typeof store.noteAttemptDispatch !== 'function') {
    throw refused('runManagedFeature was given a dispatch owner that cannot open, commit through and end an attempt window');
  }
  return Object.freeze({
    open(_store, token, epoch) {
      const handle = openWindow(token, epoch);
      return new OwnedWindow(handle, { handle, commit, endCommitted });
    },
  });
}

/**
 * Commit the attempt (`commitAttempt`, the store's durable commit), end its window, then `release` its hold — in that
 * order, and the window ended only after the commit succeeded. With the observer's window (or none) this is synchronous,
 * exactly as before: a throwing commit throws here, unended. With an owner's window the commit runs through the owner
 * (`commit(handle, fn)`), which ends it with `endCommitted(handle)` only after its own commit succeeded; a commit that
 * failed rejects, and the window stays trailing.
 */
function commitThenEnd(window, commitAttempt, release) {
  const owned = window ? OwnedWindow.ownedOf(window) : undefined;
  if (!owned) {
    const group = commitAttempt();
    // The attempt is gone from the store: nothing of it is left to count.
    if (window) window.end();
    release();
    return group;
  }
  return owned.commit(owned.handle, commitAttempt).then((group) => {
    // The owner's endCommitted cannot refuse a handle its own commit has just committed, so nothing throws between the
    // durable commit and the release; were it ever to, the run would halt at the commit with the group already committed
    // and its table still held.
    owned.endCommitted(owned.handle);
    release();
    return group;
  });
}

/**
 * The send permit of the producer half of the build's dispatch (`publication`, its `permit(args, fn)` taken for the lease's
 * own view) that a managed scope publish (managed-feature-contract.js publishManagedScope) runs its publish under in place
 * of the barrier's withSendPermit: read once here, and refused before anything is read or written when it is not a
 * function. Answered in the barrier's shape, `{ withSendPermit(args, fn) }`, calling the permit on `publication`. Null
 * without one, so the publish rides on the barrier's request permit (`barrier.sendPermitFacets(args)`) as it always did:
 * nothing else is read off the barrier's function, and no frame of this module is added to its stack (which the route
 * recordings keep).
 */
function sendPermitOf(publication) {
  if (!publication) return null;
  const { permit } = publication;
  if (typeof permit !== 'function') throw refused('publishManagedScope was given a producer half that cannot issue a send permit');
  return Object.freeze({ withSendPermit: (args, fn) => Reflect.apply(permit, publication, [args, fn]) });
}

/**
 * The `onDispatch` of a scope publish's permit: the dispatch journal (`journal()`, store.markPublishDispatch), run at the
 * send. A journal that throws may have been written, so `failed(e)` keeps the error and it is thrown on: the permit is
 * spent and nothing is sent. Otherwise `sent()` records that the publish passed its permit.
 *
 * Under the barrier's permit (`joined` false) this is exactly as before: synchronous, and it answers nothing (the barrier
 * reads no answer). Under the producer's permit (`joined` true) the send waits on the answer (engine/context/mark-join.js:
 * undefined, or a promise of undefined, once the change is recorded): a promise is followed, so the publish is not known to
 * have passed — and the journal not known to be written — until it settles; a rejection, or an answer other than
 * "recorded", is a failed mark like a throw, and the engine sends nothing after it.
 */
function dispatchMark(journal, joined, failed, sent) {
  return () => {
    let answer;
    try {
      answer = journal();
    } catch (e) {
      failed(e);
      throw e;
    }
    if (!joined) {
      sent();
      return undefined;
    }
    const recorded = (value) => {
      if (value === undefined) {
        sent();
        return undefined;
      }
      const e = refused(`the dispatch journal answered ${value === null ? 'null' : typeof value}, not "recorded"`);
      failed(e);
      throw e;
    };
    let then;
    // One read of `then`, latched as the journal's own throw is: a getter that throws is a failed mark, never a send.
    try {
      then = answer !== null && (typeof answer === 'object' || typeof answer === 'function') ? answer.then : undefined;
    } catch (e) {
      failed(e);
      throw e;
    }
    if (typeof then !== 'function') return recorded(answer);
    // That very function is waited on, as the engine's join does.
    return new Promise((ok, fail) => { Reflect.apply(then, answer, [ok, fail]); }).then(recorded, (e) => { failed(e); throw e; });
  };
}

module.exports = { sendWindowOf, commitThenEnd, sendPermitOf, dispatchMark };
