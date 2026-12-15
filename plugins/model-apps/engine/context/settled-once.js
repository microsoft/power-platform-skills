'use strict';

/** `done` (a gate run's track answer, scope-lineage.js bindView) told at most once, and never throwing back into the view. */
function settledOnce(done) {
  let told = false;
  return (sent) => {
    if (told || typeof done !== 'function') return;
    told = true;
    try { done(sent); } catch { /* the run's own bookkeeping settles exception-safe (gate-run.js track) */ }
  };
}

module.exports = { settledOnce };
