'use strict';
// The send permit records of lib/publication-barrier.js (withSendPermit, sendPermitFacets) and which permit a request is
// sent under. Kept apart from the barrier so its file stays within its size budget; the ambient permit carrier itself
// stays in the barrier, which reads it through the closure it hands here.

const { refusedAnswer, permitOwn } = require('../../engine/gates/publication-answers.js');
const { Lifetime, requestFacet, unusable } = require('../../engine/context/run-scope-gates.js');

// The facet a run's view carries its permit in.
const PERMIT_FACET = 'publicationSendPermit';

// A fresh permit of `barrier` for one managed publication, its arguments checked as `who` always checked them. `needs` is
// the tail of the refusal's words and `ok` the caller's own extra check (withSendPermit's publish to run).
function permitRecord(barrier, { token, scope, onDispatch, onWithheld, onRefused } = {}, who, needs, ok = true) {
  if (!token || !scope || typeof onDispatch !== 'function' || !ok) throw new TypeError(`${who}: a token, a scope${needs} required`);
  const own = permitOwn(scope);
  if (!own) throw new TypeError(`${who}: the scope names no table or dashboard`);
  return { barrier, token, own, onDispatch, onWithheld, onRefused, dispatched: false, refused: false };
}

/**
 * The permit `req` is sent under, for the gate of `barrier`, under strict precedence (engine/context/run-scope-gates.js): a request
 * that carries a scope by its own permit only, one that carries none by the ambient permit (`ambientPermit`, read by the gate in its own module). A permit of
 * another barrier, or a request that is not a publish (`isPublish`), is none: screened as any request, as always.
 * Answers `{ permit }`, or `{ answer }`: the local refusal of a publish under a permit whose publication has ended.
 */
function permitFor(req, barrier, ambientPermit, isPublish) {
  const { scoped, value } = requestFacet(req, PERMIT_FACET, ambientPermit);
  // Missing authority is a refusal on a scoped request (engine/context/run-scope-gates.js `missing`), checked before the ordinary rule
  // that a permit of another barrier is none: a scoped publish whose permit has ended (of any barrier: the publication it was
  // made for is over), or that carries no permit of this barrier while it runs inside this barrier's ambient permit, is
  // answered unsent. The ambient permit only refuses here, it never grants. Without an ambient permit of this barrier a
  // scoped request with none is screened as any request, as a stacked barrier's foreign permit always was.
  if (scoped && isPublish(req)) {
    const ended = value && Lifetime.ended(value) ? unusable(value, () => true) : null;
    if (ended) return { answer: refusedAnswer(`a publish request under the managed publication of ${value.own} was not sent: ${ended.reason} (${ended.code})`) };
    if ((!value || value.barrier !== barrier) && ambientPermit && ambientPermit.barrier === barrier) {
      return { answer: refusedAnswer(`a publish request was not sent: it carries a run scope without the send permit of the managed publication of ${ambientPermit.own} it runs in (RUN_SCOPE_MISSING)`) };
    }
  }
  if (!value || value.barrier !== barrier || !isPublish(req)) return { permit: null };
  const why = scoped ? unusable(value, () => true) : null;
  if (!why) return { permit: value };
  return { answer: refusedAnswer(`a publish request under the managed publication of ${value.own} was not sent: ${why.reason} (${why.code})`) };
}

/**
 * The explicit form of withSendPermit: `facets` a run builds its view with (`maker.withTransport((t) => scopedClient(t,
 * facets))`, engine/context/request-scope.js), so the publish sent through that view runs under this permit exactly as one
 * sent inside withSendPermit's `fn` does, and `end()`, called when that publication settles, by value or by throw
 * (engine/context/run-scope-gates.js runScoped): a publish sent later through the view is refused unsent, never sent on a permit whose
 * publication is over.
 */
function permitFacets(barrier, args) {
  const permit = Lifetime.open(permitRecord(barrier, args, 'sendPermitFacets', ' and onDispatch are'));
  return Object.freeze({ facets: Object.freeze({ [PERMIT_FACET]: permit }), end: () => Lifetime.end(permit) });
}

module.exports = { permitRecord, permitFor, permitFacets };
