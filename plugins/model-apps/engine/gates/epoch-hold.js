'use strict';
// The store epochs a request is held to through its physical hand-off (engine/gates/final-leave.js). A request marked for a
// managed attempt — sealed in a create set (managed-create-set.js), or counted on an attempt's send window
// (dispatch-facets.js) — may leave only while the store still holds that attempt sending in the exact epoch it was marked
// under, `null` included (an attempt with no window: one opened since is another run's). A reread of the store is only a
// pre-check: another run can claim the attempt between that read and the socket. So each store is asked to hold its
// epoch under its own lease (host/managed-bindings.js `holdEpoch`) around the books and the port call, and lets go as soon
// as the port call returns, before the reply is awaited. A store that cannot hold an epoch is not one a marked request
// leaves under: it is refused, never checked by a reread instead.

/**
 * Run `fn()` inside the hold of every fence `{ store, token, epoch, grant? }` (one per store, attempt and grant: a granted
 * fence never stands in for an ungranted one, so each must pass), in order, nothing awaited. A store that refuses, cannot
 * hold, answers without running the hand-off or runs it twice refuses the request (`refuse(why)`): nothing is booked or
 * sent. What `fn` throws is thrown as it is. Answers what `fn` answered — never what a store answered, so no store can
 * stand in for the port's reply; and a store's hand-off answers it nothing, so no store sees the reply either.
 * The hand-off a store is given is valid only while its `holdEpoch` runs: once the store answered or threw, a call of it
 * (one the store queued) is refused and does nothing. What the hand-off did is kept apart from what the store did with it,
 * so a store that catches the hand-off's throw and answers cannot make a refused or failed hand-off count as sent.
 */
function holdThrough(fences, refuse, fn) {
  const list = [];
  for (const f of fences) {
    if (!list.some((x) => x.store === f.store && x.token === f.token && x.epoch === f.epoch && x.grant === f.grant)) list.push(f);
  }
  const step = (i) => {
    if (i === list.length) return fn();
    const { store, token, epoch, grant } = list[i];
    if (!store || typeof store.holdEpoch !== 'function') throw refuse('the store of its attempt cannot hold the epoch it was marked under through the hand-off');
    let live = true;
    let ran = false;
    // What the hand-off did: { out } once it returned (the request left), { e } once it threw; null while it has not run.
    let did = null;
    try {
      // The hand-off answers the store nothing: what it returned (the port's reply, unsettled) stays the run's. A store that
      // was handed the reply could observe it before the attempt's own settlement does (effect-handle.js attemptReply) and
      // edit the very object the service answered — a 204 turned 412 would make an effect that may have been written
      // sendable again.
      store.holdEpoch(token, epoch, () => {
        if (!live) throw refuse('a store ran its hand-off after it had answered');
        if (ran) throw refuse('a store ran its hand-off twice');
        ran = true;
        try {
          did = { out: step(i + 1) };
        } catch (e) {
          did = { e };
          throw e;
        }
        return undefined;
      }, ...(grant === undefined ? [] : [grant])); // a grant (epoch-grants.js) only when there is one: no grant, held as before
    } catch (e) {
      live = false;
      // Once the port call returned the request has left: a store failing after that (letting go of its lease) must not
      // turn a sent request into a refusal, or the reply would be lost and the client could send it again.
      if (did && 'out' in did) return did.out;
      if (did) throw did.e;
      throw refuse(`the store no longer holds its attempt in the epoch it was marked under (${e && e.message ? e.message : String(e)})`);
    }
    live = false;
    if (!ran) throw refuse('a store answered without running its hand-off');
    if ('e' in did) throw did.e;
    return did.out;
  };
  return step(0);
}

module.exports = { holdThrough };
