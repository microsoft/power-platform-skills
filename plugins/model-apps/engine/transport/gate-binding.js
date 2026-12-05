'use strict';
// The private binding between a gate run's connection (gate-run.js `connection(role)`) and the one session that sends through
// it (run-transport.js `openSession({ gate })`). The connection a gate run hands out is a handle, not a capability a caller can
// imitate: the run issues it through the transport's issuer, with its own `decisions` and `handoffCheck` captured at issue, and a
// session of that transport takes it once.
//
//   issued         only an object issued through this binding is a gate: a look-alike with the same member names, a proxy over
//                  an issued one or a copy is refused. The lookup is by identity in a WeakMap, so nothing is read off the handed
//                  object (no getter, no proxy trap runs), and the functions the session calls are the run's own, never members
//                  read from it.
//   engine-issued  the issuer is claimed ONCE per transport, by the session root that composes it with its gate runs
//                  (gates/session-root.js, as it is made); a second claim throws, so nothing handed the transport afterwards can
//                  issue a look-alike.
//   run-bound      one binding per run transport, and so per run: a connection issued for one run's transport is refused by
//                  another's; and what a session is made with is the issuing gate run's own admission, screen and fence.
//   role-bound     a connection is issued for one client role; a session takes it only for its own role ('dataverse').
//   single-use     a connection is taken by one session: a second take is refused before anything of the second session is made.
//
// It lives with the transport, which takes the binding; the gate run (engine/gates) may use the transport, not the reverse. The
// state is the binding's, made per transport: nothing is kept at module level.

/** @returns {{ claimIssuer: Function, take: Function }} */
function createGateBinding() {
  const issued = new WeakMap();
  let claimed = false;
  /**
   * The one issuer: `issue(handle, { role, decisions, handoffCheck, front })` issues `handle` as the connection of `role`;
   * `front(client)` answers the session's client behind the run's entry check (gate-run.js `front`).
   * @returns {(handle: object, parts: { role: string, decisions: Function, handoffCheck: Function, front: Function }) => object}
   */
  function claimIssuer() {
    if (claimed) throw new Error('claimGateIssuer: a run transport\'s gate issuer is claimed once, by the root that composes it');
    claimed = true;
    return function issue(handle, { role, decisions, handoffCheck, front }) {
      if (typeof role !== 'string' || typeof decisions !== 'function' || typeof handoffCheck !== 'function' || typeof front !== 'function') {
        throw new TypeError('issue: a role, the decisions, the handoff check and the front are required');
      }
      issued.set(handle, { role, decisions, handoffCheck, front, taken: false });
      return handle;
    };
  }
  /**
   * Take an issued connection for a session of `role`, once.
   * @param {unknown} gate what the caller handed as the session's gate
   * @param {string} role the client role the session is
   * @returns {{ decisions: Function, handoffCheck: Function, front: Function }} the issuing run's own members (call the first two
   *   with the handle as `this`)
   */
  function take(gate, role) {
    const binding = gate !== null && (typeof gate === 'object' || typeof gate === 'function') ? issued.get(gate) : undefined;
    if (!binding) throw new TypeError('openSession: gate is not a connection issued for this run');
    if (binding.role !== role) throw new TypeError(`openSession: gate is a connection for the ${binding.role} client, not this session's role (${role})`);
    if (binding.taken) throw new TypeError('openSession: gate was taken by another session already; a connection serves one');
    binding.taken = true;
    return { decisions: binding.decisions, handoffCheck: binding.handoffCheck, front: binding.front };
  }
  return Object.freeze({ claimIssuer, take });
}

module.exports = { createGateBinding };