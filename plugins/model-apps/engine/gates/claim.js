'use strict';
// The provisional claim of one logical call of an explicit gate run (engine/gates/gate-run.js): minted at the call's first
// controlled ingress — the view that stamps its ticket (engine/context/scope-lineage.js bindView), before anything of the
// caller's runs (its options' getters, then whatever the client runs: the checked GET's policy, the URL port, the body's
// serializer, the composed policies) — and required where the run admits the request. What the run reserves for the call
// (the publish permit of its lineage, engine/gates/dispatch-facets.js) is reserved for its claim, so a call started from
// inside any of that code is another call, with a claim of its own, and finds the reservation the outer call's.
//
// Life cycle:
//   - minted once per call, from the view's own lineage and role and the run's current attempt; recognised only through the
//     ticket its call carries (a WeakMap keyed by the frozen scope the view stamped), so a re-send of the call (a retry, a
//     401 re-send) recognises it and a new call — a new ticket — never borrows it;
//   - live while its call has not settled, its lineage is open and the attempt it was minted in is the run's: a call that
//     settles (answered, refused by a URL check, its serializer or a policy, or failed), a scope that closes and a new
//     attempt each let the reservation lapse;
//   - HELD while it is live and either its ingress is still on the stack (`enter` .. `depart`: the view's synchronous call
//     into its client, or a compat SDK entry's body around it) or the run admitted it (`admit`). A call whose ingress
//     returned without an admission — its serializer threw, a policy refused it, its URL was refused, all of which the
//     client turns into a rejected promise settled a microtask later — holds nothing from the turn it returned in, so a
//     publish started in that same turn takes the permit (the claim settles with its promise later; it never holds again).
//     An admission is made only while the call is held, so a claim cannot be admitted after its ingress returned;
//   - what is released or kept beyond that (a permit spent by a dispatch mark is never refunded) is the reserving facet's.
// The claims are this run's alone: the maps live in the closure that `createCallClaims` makes, and a claim is a frozen empty
// object that grants nothing outside it. Both maps are weak (keyed by the ticket and the claim), so nothing here only grows.

const L = require('../context/scope-lineage.js');

/** The claims of one run. `currentAttempt()` answers the run's attempt. */
function createCallClaims({ currentAttempt }) {
  if (typeof currentAttempt !== 'function') throw new TypeError('createCallClaims: currentAttempt is required');
  // scope (the frozen ticket a view stamped) -> claim; claim -> { lineage, role, attempt, settled }.
  const byScope = new WeakMap();
  const states = new WeakMap();
  return Object.freeze({
    /** The claim of the call whose ticket is `scope`, minted at its ingress in `lineage` for the client of `role`. */
    mint(scope, lineage, role) {
      if (byScope.has(scope)) throw new TypeError('claim: a call is claimed once');
      const claim = Object.freeze({});
      states.set(claim, { lineage, role, attempt: currentAttempt(), settled: false, ingress: 0, admitted: false });
      byScope.set(scope, claim);
      return claim;
    },
    /** The claim the ticket `scope` carries, or null. */
    of: (scope) => (scope !== null && typeof scope === 'object' && byScope.get(scope)) || null,
    /** Told when the claim's call settled (more than once changes nothing). */
    settle(claim) {
      const s = states.get(claim);
      if (s) s.settled = true;
    },
    /** The call's ingress is on the stack (`enter`) or has returned (`depart`); they nest. */
    enter(claim) {
      const s = states.get(claim);
      if (s) s.ingress += 1;
    },
    depart(claim) {
      const s = states.get(claim);
      if (s && s.ingress > 0) s.ingress -= 1;
    },
    /** Whether the claim still holds what was reserved for it: its call unsettled, its lineage open, its attempt current. */
    live(claim) {
      const s = states.get(claim);
      return !!s && !s.settled && s.attempt === currentAttempt() && L.lineageLive(s.lineage);
    },
    /** Live, and its ingress on the stack or the call admitted (see the head of this module). */
    holds(claim) {
      const s = states.get(claim);
      return !!s && (s.ingress > 0 || s.admitted) && !s.settled && s.attempt === currentAttempt() && L.lineageLive(s.lineage);
    },
    /** The run admits the claim's call: it must hold, and is admitted once. */
    admit(claim) {
      const s = states.get(claim);
      if (!s || s.admitted || !(s.ingress > 0) || s.settled || s.attempt !== currentAttempt() || !L.lineageLive(s.lineage)) return false;
      s.admitted = true;
      return true;
    },
  });
}

module.exports = { createCallClaims };
