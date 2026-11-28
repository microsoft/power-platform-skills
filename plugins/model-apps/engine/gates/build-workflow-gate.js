'use strict';
// The build's one workflow effect gate, made before the managed binding store it screens against is open and bound to that store
// once the build has opened it. Nothing requires this module yet: the build still runs on today's route (scripts/lib/
// deferred-workflow-gate.js), and this gate is composed into the build's run transport only when the build root is integrated.
// It is the shape the production gate takes in engine/context/workflow-effect-gate.js, held here as a double over the real
// gate run until that file may change.
//
// Why not today's stand-in: a gate run's connection takes only a gate that also rechecks at the handoff and reads an effect
// record (gate-run.js `decisions`), which that stand-in does not; and its unbound screen asks the AsyncLocalStorage context
// (`currentWorkflowEffect`), which no engine-route request may consult. This gate reads only the request's explicit scope.

const { MISMATCH, workflowEffectOf } = require('../context/workflow-effect-gate.js');

const WORKFLOW_CODES = Object.freeze({
  modeUnset: 'workflow-mode-unset',
  modeFixed: 'workflow-mode-fixed',
  notLatched: 'workflow-store-not-latched',
  latched: 'workflow-store-latched',
  binding: 'workflow-gate-binding',
});

function refusal(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * The build's workflow effect gate: ONE gate, handed to every Dataverse connection of the build's run.
 *
 * States: `off` passes every request, as a build with no gate does today; `unbound` passes every request but a mutation
 * inside an explicit workflow effect (refused, nothing read of any store — an effect runs only against a bound gate); `bound`
 * is exactly the store's gate, made once by `makeGate(store)`. A request admitted while unbound and handed off after the bind
 * is held again to the bound gate's universal rule, so a write of a row whose earlier change may have been sent leaves nothing.
 *
 * The latch is the owner's, never a producer's: `mode` once, before any request; `latch(groups)` once, with the build's
 * binding groups (its store); `bind()` binds to the latched store (true), or answers false when the mode is off. A bind with no
 * latched store is refused — a store the build opened outside the owner (sdk-build.js's own open) is never bound by a producer.
 *
 * @param {{ makeGate: (store: {snapshot: Function}) => {screen: Function, recheck: Function, effectRecord: Function} }} deps
 * @returns {Readonly<{ gate: Readonly<{screen: Function, recheck: Function, effectRecord: Function}>,
 *   latch: Readonly<{ mode: (m: 'off'|'deferred') => void, latch: (groups: {store: object}) => void, bind: () => boolean,
 *   state: () => 'unset'|'off'|'unbound'|'bound' }> }>}
 */
function createDeferredBuildGate({ makeGate } = {}) {
  if (typeof makeGate !== 'function') throw new TypeError('createDeferredBuildGate: makeGate(store) is required');
  let mode = null;
  let latched = null;
  let bound = null;
  // Held while the latch reads the groups it is handed, and while the bind makes its gate: a call re-entered from that read or
  // from `makeGate` finds the transition taken and is refused — the first store is kept and one gate is made.
  const LATCHING = Object.freeze({});
  let binding = false;

  // A request is screened only under a fixed mode, so none is screened under one mode and rechecked under another.
  const live = () => {
    if (mode === null) throw refusal(WORKFLOW_CODES.modeUnset, 'the build\'s workflow effect gate has no mode yet, so nothing is sent');
    return mode;
  };

  const gate = Object.freeze({
    screen(facts) {
      if (live() === 'off') return null;
      if (bound) return bound.screen(facts);
      const method = String((facts && facts.method) || 'GET').toUpperCase();
      // The explicit scope only: an ambient context is never asked here (see above).
      const explicit = workflowEffectOf(facts && facts.scope);
      if (explicit && explicit.effect && method !== 'GET' && method !== 'HEAD') {
        const e = explicit.effect;
        throw refusal(MISMATCH, `the ${e.effect} of ${e.family} "${e.key}" was not sent: the build's workflow effect gate is not bound to its managed binding store`);
      }
      return null;
    },
    // Rechecked at the handoff: by the bound gate whenever one is bound now, even for a request admitted before the bind.
    recheck(req, own) {
      if (live() === 'off' || !bound) return undefined;
      return bound.recheck(req, own);
    },
    effectRecord(token) {
      if (live() === 'off' || !bound) return null;
      return bound.effectRecord(token);
    },
  });

  const latch = Object.freeze({
    mode(next) {
      if (next !== 'off' && next !== 'deferred') throw new TypeError('the workflow mode is "off" or "deferred"');
      if (mode !== null) throw refusal(WORKFLOW_CODES.modeFixed, 'the build\'s workflow mode is fixed once, before any request');
      mode = next;
    },
    latch(groups) {
      if (latched) throw refusal(WORKFLOW_CODES.latched, 'the build\'s binding groups are latched once');
      latched = LATCHING;
      try {
        const store = groups && typeof groups === 'object' ? groups.store : undefined;
        if (!store || typeof store.snapshot !== 'function') throw new TypeError('the build latches binding groups that hold a managed binding store');
        latched = store;
      } catch (error) {
        latched = null;
        throw error;
      }
    },
    bind() {
      if (mode === null) throw refusal(WORKFLOW_CODES.modeUnset, 'the build\'s workflow effect gate has no mode yet');
      if (mode === 'off') return false;
      if (!latched || latched === LATCHING) throw refusal(WORKFLOW_CODES.notLatched, 'the build\'s workflow effect gate binds only to the store its owner latched');
      if (binding) throw refusal(WORKFLOW_CODES.binding, 'the build\'s workflow effect gate is being made: a bind from inside its making is refused');
      if (!bound) {
        binding = true;
        try {
          const made = makeGate(latched);
          if (!made || !['screen', 'recheck', 'effectRecord'].every((f) => typeof made[f] === 'function')) {
            throw new TypeError('makeGate: a gate that screens, rechecks and reads an effect record is required');
          }
          bound = made;
        } finally {
          binding = false;
        }
      }
      return true;
    },
    state: () => (mode === null ? 'unset' : mode === 'off' ? 'off' : bound ? 'bound' : 'unbound'),
  });

  return Object.freeze({ gate, latch });
}

module.exports = { createDeferredBuildGate, WORKFLOW_CODES };
