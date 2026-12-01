'use strict';
// The run-scope contract (engine/context/request-scope.js) for the seven library gates that also keep, for today's local
// route, an ambient store (scripts/host/ambient-context.js): which of the two decides a request, and how long a facet a
// run's view carries stays authority.
//
// Strict precedence, never mixed. A request that carries a scope (sent through a run's scoped view) is judged ONLY by that
// scope: by its own facet, or as one outside the facet when the scope does not name it (an explicit null included). The
// ambient store is read only for a request that carries no scope at all, which is every request of today's local route, so
// that route reads exactly what it always read. So one run's ambient state (a publish permit, a create receipt, a sealed
// theme scope) never decides a request of a run that sends through its own view, and a view never borrows the ambient run
// its await happens to sit in.
//
// Lifetime. A facet that is authority is opened live by the operation that makes it and ended by that operation, on success
// and on throw: the boundary an ambient store's run() gave it. A request whose facet has ended, or whose facet another gate
// instance made, is refused before it is sent: a view kept past its operation, or handed to another gate, turns into
// neither authority nor an unguarded send.

const { scopeOf } = require('../../engine/context/request-scope.js');

// The stamping idiom of engine/context/request-scope.js: the mark is a private field on the facet (or view) object itself,
// so this module keeps no table (the engine's no-module-state rule) and reflection or a spread cannot copy it: a copy of a
// live facet is not live.
class Stamp {
  constructor(target) { return target; }
}
class Lifetime extends Stamp {
  #ended = false;
  static open(facet) { new Lifetime(facet); return facet; }
  static end(facet) { if (Lifetime.marked(facet)) facet.#ended = true; }
  static ended(facet) { return Lifetime.marked(facet) && facet.#ended; }
  static marked(facet) { return facet !== null && typeof facet === 'object' && #ended in facet; }
}
// A view (a maker made with withTransport) -> the live facet it was made for, so an operation re-entered on that view reuses it.
class ViewMark extends Stamp {
  #facet;
  constructor(view, facet) { super(view); this.#facet = facet; }
  static read(view) { return view !== null && typeof view === 'object' && #facet in view ? view.#facet : undefined; }
}

const coded = (code, message) => Object.assign(new Error(message), { code });

/**
 * One gate's facet for a request, under strict precedence. `scope` is the request's explicit scope (null or undefined when it
 * carries none: the client hands a screen `scopeOf(options)`); `ambientValue` is what the gate's own store held, read by the
 * gate in its own module where it always read it (a store's census names the file that asked: scripts/tests/helpers/als-census.js). Answers
 * `{ scoped, value }`: `value` is undefined when a scoped request does not name the facet, or names it null; the ambient value
 * is used only by a request that carries no scope.
 */
function gateFacet(scope, name, ambientValue) {
  if (scope !== null && scope !== undefined) {
    const value = typeof scope === 'object' && Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : undefined;
    return { scoped: true, value: value === null ? undefined : value };
  }
  return { scoped: false, value: ambientValue };
}

/** gateFacet for a request's options object, or a raw request the client stamped (scopeOf reads either). */
const requestFacet = (carrier, name, ambientValue) => gateFacet(carrier !== null && typeof carrier === 'object' ? scopeOf(carrier) : null, name, ambientValue);

/**
 * Throws, before the send, for a scoped facet this gate may not honour: ended (RUN_SCOPE_ENDED), or not made by this gate
 * instance (`mine(value)` false: RUN_SCOPE_FOREIGN). `what` names the request in the message.
 */
function refuseUnusable(value, mine, what) {
  const why = unusable(value, mine);
  if (why) throw coded(why.code, `${what} was not sent: ${why.reason}`);
}

// refuseUnusable's verdict without the throw, for a gate that refuses with a local answer (a transport wrapper: a thrown
// error there could read as a lost connection the client sends again). Null when the facet may be honoured.
function unusable(value, mine) {
  if (Lifetime.ended(value)) return { code: 'RUN_SCOPE_ENDED', reason: 'the operation its run scope was made for has ended' };
  if (!mine(value)) return { code: 'RUN_SCOPE_FOREIGN', reason: 'its run scope was made by another gate, which this one does not honour' };
  return null;
}

/**
 * Run `work(...args)` with an operation's facets open, and end them when it settles, on success and on throw: `handle` is
 * what a facet builder answered, `{ end }`. `end()` may throw (a receipt store's error): it then replaces the work's own
 * outcome, as the ambient form's rethrow after `fn` did.
 */
async function runScoped(handle, work, ...args) {
  try {
    return await work(...args);
  } finally {
    handle.end();
  }
}

module.exports = { Lifetime, ViewMark, gateFacet, requestFacet, refuseUnusable, unusable, runScoped, coded };
