'use strict';
// The mark on every answer the view of a gate run that types its refusals gives — only a build write root's run does
// (scope-lineage.js bindView `typed`, gates/refusal-count.js): the promise one of its members returned carries
// it, own and fixed. It is how the compat SDK knows that what a transport its `withTransport(wrap)` was given answered came
// through such a view, whose refusals it types at the view's exit (transport/sdk-session.js `guarded`, which reads the
// same registered key and requires nothing of the engine). It is on the answer, not the view, so that the SDK learns it
// without looking anything up on the wrapper it was handed: an ordinary wrapper is touched exactly as before and its answer,
// unmarked, is handed back in the same turn. A wrapper or a plain copy over a view hands the view's own answer on, mark and all.
const GATE_VIEW = Symbol.for('power-platform-skills.model-apps.gate-view');

/**
 * `member` (a view's own, fresh, member) with each promise it answers marked as a gate run's view's - when the run `typed` its
 * refusals (a build write root's run, gates/refusal-count.js); any other view's member is answered as it is, unmarked, so the
 * compat SDK hands its answer back untouched, in its own turn.
 */
function gateAnswering(typed, member) {
  if (!typed) return member;
  return (...args) => {
    const answer = member(...args);
    if (answer instanceof Promise && Object.isExtensible(answer)) Object.defineProperty(answer, GATE_VIEW, { value: true });
    return answer;
  };
}

module.exports = { GATE_VIEW, gateAnswering };
