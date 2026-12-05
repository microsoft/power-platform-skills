'use strict';
// THE TYPED-OUTCOME MARK OF AN SDK. One capability, read under two names: a compat SDK made over a bundle that answers typed push
// outcomes (engine/transport/push-result.js answersTypedOutcomes) deletes a view, chart, form, dashboard, generative page or command bar
// only on the version its workspace HOLDS (If-Match, or a refusal `ARTIFACT_DELETE_NO_ETAG` with nothing sent), so a teardown must fetch
// each row first and read each answer as a conditional delete's (host/sdk-teardown.js teardownHandlers) — `guardedDeletesOf`; and the
// same SDK answers typed push outcomes, which a caller that must inspect every write it answers reads — `typedOutcomesOf` (the build's
// default-view enrichment, engine/features/views/default-view-enrich-step.js, and its final-outcome veto, engine/managed/final-outcome-veto.js).
//
// The compat facade (engine/transport/sdk-facade.js) marks each SDK it makes, and so each `withTransport` view of it, under a
// non-enumerable symbol, set ONLY when its push adapter is typed: on today's bundle the SDK carries nothing new, so a caller's read
// answers undefined and today's route is unchanged. Anything that cannot answer — not an SDK, or an object whose read throws — is not
// guarded.
//
// Kept here, in the contract, so a module below the compat facade (the build writer, the managed layer) reads the mark without requiring
// the facade; engine/transport/push-result.js re-exports these same objects, so there is ONE symbol whichever path a caller names. The
// symbol is an identity brand only: it holds no data, and the mark lives on the SDK object it is set on.
const GUARDED_DELETES = Symbol('compat guarded deletes');
function markGuardedDeletes(sdk, typed) {
  if (typed === true) Object.defineProperty(sdk, GUARDED_DELETES, { value: true });
}
function guardedDeletesOf(sdk) {
  try {
    return (typeof sdk === 'object' || typeof sdk === 'function') && sdk !== null && sdk[GUARDED_DELETES] === true;
  } catch {
    return false;
  }
}
const typedOutcomesOf = guardedDeletesOf;

module.exports = { GUARDED_DELETES, markGuardedDeletes, guardedDeletesOf, typedOutcomesOf };
