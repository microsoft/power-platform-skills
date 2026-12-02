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

const { scopeOf, scopedClient, Lifetime } = require('./request-scope.js');

// The stamping idiom of engine/context/request-scope.js: the mark is a private field on the facet (or view) object itself,
// so this module keeps no table (the engine's no-module-state rule) and reflection or a spread cannot copy it: a copy of a
// live facet is not live. The facet's lifetime (`Lifetime`) is stamped by request-scope.js itself, where the HTTP client
// fences a facet opened `{ fenced: true }` on every attempt (refuseEnded); it is re-exported here for the gates.
class Stamp {
  constructor(target) { return target; }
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
 * `{ scoped, value, missing }`: `value` is undefined when a scoped request does not name the facet, or names it null; the
 * ambient value is used only by a request that carries no scope.
 *
 * `missing`: a scoped request that names no facet while it runs inside an ambient one of this gate. The ambient store follows
 * async ancestry, so such a request was started by an operation that holds this gate's authority, through a view that was not
 * given it (a writer half-moved to views, a view built without the facet). It is never judged by the ambient value (that would
 * let one run's state decide another's request) and never as an ordinary request (that would turn the operation's refusal into
 * a send): the gate refuses it unsent. The ambient value only ever refuses here, it never grants. A gate that keeps several
 * owners in one store (a guard's theme scope, a barrier's permit) narrows `missing` to its own owner.
 */
function gateFacet(scope, name, ambientValue) {
  if (scope !== null && scope !== undefined) {
    const own = typeof scope === 'object' && Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : undefined;
    const value = own === null ? undefined : own;
    return { scoped: true, value, missing: value === undefined && ambientValue !== undefined && ambientValue !== null };
  }
  return { scoped: false, value: ambientValue, missing: false };
}

// The refusal of a `missing` request (gateFacet): `what` names the request, `holder` what the ambient operation holds.
const missingScope = (what, holder) => coded('RUN_SCOPE_MISSING', `${what} was not sent: it carries a run scope without the ${holder} the operation it runs in holds, so it has no authority of its own and is not judged by that operation's`);

// The answer of every gate's ambient enter (withConfigurationWrite, runWithWorkflowEffect, runWithManagedCreateSet, a barrier's
// withSendPermit, withThemeReadScope, withDashboardCreateReceipt, the stable creates' `port.run`): no gate keeps a run's state
// anywhere but on the requests it is handed, so an enter has nothing to open and refuses before its operation runs, nothing
// sent, with the words a host without async context always answered (engine/build/run-settlements.js NO_SLOT says the same).
// A read of that state answers `undefined`, what a store that was never entered answered: the local route never entered one.
const noAmbientScope = () => coded('RUN_SCOPE_MISSING', 'run scope missing: this host has no async context, so a gate cannot open an ambient scope; the run must send through a scoped view that carries its facets');
// The same as a `{ read, run }` port, for a context that takes its ambient slot as one (managed/workflow-effect-context.js).
const NO_AMBIENT_SLOT = Object.freeze({ read: () => undefined, run: () => { throw noAmbientScope(); } });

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

/**
 * A dispatch mark `mark()` (a handle's `dispatching`) that checks, once it has been waited for, that the facet `value` is still
 * live: the operation may end while a write waits on its mark, and a write admitted before the end must not leave after it.
 * A mark that answers a plain value is joined in the turn the request leaves, so nothing can end in between and it is checked
 * at once. Throws RUN_SCOPE_ENDED before the send; the mark already taken stays a "may have been sent" debt, as for every
 * other stop after it (engine/transport/http-client.js).
 */
function liveAfterMark(mark, value, what) {
  const check = (answer) => { refuseUnusable(value, () => true, what); return answer; };
  const marked = mark();
  return marked && typeof marked.then === 'function' ? Promise.resolve(marked).then(check) : check(marked);
}

/**
 * A handle's `leaving()` (engine/transport/send-hooks.js `leaving`): the same liveness check as liveAfterMark's, asked by the
 * client in the turn it hands the request to the transport. liveAfterMark's check runs inside the mark's promise, and the client
 * resumes some turns after it, in which the operation can still end; this one leaves no turn between the check and the send.
 */
const liveAtLeave = (value, what) => () => refuseUnusable(value, () => true, what);

/**
 * A run's view of `target` that sends every request with `facets`: a client is wrapped (scopedClient), an SDK becomes its
 * child over that wrapped transport (`sdk.withTransport`). The child keeps the theme read guard's mark: it sends through the
 * same guarded client, and a theme operation handed the view must still accept it (lib/app-theme-reads.js SDK_GUARD, a
 * registered symbol, so this module need not load that one). It keeps the view mark too: a view of a theme operation's view
 * is still that operation's, so a theme operation opened on it is a nested step of the same scope (one lifetime, one count),
 * never a second root.
 */
const THEME_GUARD = Symbol.for('model-apps.app-theme-read-guarded-sdk');
function scopedView(target, facets) {
  if (!target || typeof target.withTransport !== 'function') return scopedClient(target, facets);
  const view = target.withTransport((t) => scopedClient(t, facets));
  if (target[THEME_GUARD]) Object.defineProperty(view, THEME_GUARD, { value: target[THEME_GUARD], configurable: false, enumerable: false, writable: false });
  const own = ViewMark.read(target);
  if (own !== undefined && ViewMark.read(view) === undefined) new ViewMark(view, own);
  return view;
}

module.exports = { Lifetime, ViewMark, gateFacet, requestFacet, refuseUnusable, unusable, runScoped, coded, missingScope, noAmbientScope, NO_AMBIENT_SLOT, liveAfterMark, liveAtLeave, scopedView };
