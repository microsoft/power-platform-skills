'use strict';
// Explicit request scope: the write authority of one operation, carried by the object that sends its requests rather
// than by the async call stack.
//
// The gates (lib/configuration-transport.js, lib/workflow-effect-context.js, ...) read a request's facet here first and
// fall back to an ambient store only for callers that still enter one around a call on the shared SDK. That fallback
// follows every continuation of the wrapped call, but needs `node:async_hooks`, which a bare V8 host does not have, so
// it lives in scripts/host/ambient-context.js and refuses to enter where the host has none.
//
// The explicit form: the caller makes a scope object and wraps its client once, `scopedClient(client, scope)`. Every
// request sent through the wrapped client has the scope associated with its `options` object, in a field only this module
// reads, and the HTTP client reads it with `scopeOf` and hands it to `sendOnce(method, url, scope)` and `gate.screen({ ..., scope })`. Authority goes where the wrapped client
// goes and nowhere else: a request sent through the plain client has no scope, however it is interleaved.
//
// The consequence (the key finding of this proof of concept): a request the SDK sends is in scope only when the SDK
// sends it through the wrapped client. An SDK built over the shared client sees no scope. So the explicit form needs
// either an SDK view per scope, built over the wrapped client, or an SDK call that takes the client per call.
//
// Facets: a scope is a plain object of named facets (`configurationWrite`, `workflowEffect`, ...). A nested wrap merges
// facet by facet, the inner value winning, which is what a nested `als.run` of the same store does for that store and
// what separate stores do for different facets — except that an inner value that sets nothing (null, false, undefined)
// never unsets an outer facet (mergeScopes): a protected operation's descendants keep its authority.

// Held in private class fields stamped on the object, never as a property: a property — even under a private symbol,
// even non-enumerable — is reachable by reflection (Object.getOwnPropertySymbols, Reflect.ownKeys) and copied by a spread,
// so any code a request passes through (an injected socket, an observer, a wrapper) could read the write authority and
// attach it to a request of its own. A private field is invisible to reflection and to a spread, and only this module's
// class can read it. So an options object is in scope only by its identity: a copy is a new request with no scope, unless
// a trusted rewrite hands the scope on (transferRequestScope). The field lives on the object, as the property did, so the
// module keeps no table of its own (the engine's no-module-state rule), and the client and the code that reads the scope
// back must load this same module — in one realm, one copy.
// This makes the scope private, not yet bound: withRequestScope and transferRequestScope still attach whatever scope they are
// given, so binding a scope to the live operation that may use it is a separate step.
//
// The stamping idiom: a base constructor that returns another object makes `this` in the subclass constructor that object,
// so the subclass's private field is added to it. Every object stamped here is a fresh copy this module made, so it is
// extensible.
class Stamp {
  constructor(target) { return target; }
}
// request options object -> frozen scope
class ScopeMark extends Stamp {
  #scope;
  constructor(target, scope) { super(target); this.#scope = scope; }
  static read(target) { return target !== null && typeof target === 'object' && #scope in target ? target.#scope : null; }
}
// scoped client -> frozen { client: the unscoped client underneath, scope }
class WrapperMark extends Stamp {
  #wrapped;
  constructor(target, wrapped) { super(target); this.#wrapped = wrapped; }
  static read(target) { return target !== null && typeof target === 'object' && #wrapped in target ? target.#wrapped : null; }
}
// A facet value that is authority only while the operation that made it runs (engine/context/run-scope-gates.js runScoped opens and
// ends it). Kept here, beside the scope it travels in, so the HTTP client can ask about it on every attempt
// (refuseEnded) without loading a library module. `fenced`: the facet's authority covers EVERY request of its view (a theme
// read scope counts each one, a configuration write makes each write send-once), so no attempt of any request carrying it may
// leave once it has ended — a retry scheduled inside the operation, or a view kept past it. A facet whose gate judges only
// some requests (a publish permit, a dashboard receipt) or fences its own sends (a workflow effect, a create set:
// send-hooks.js `leaving`) is not fenced here, so every other request of its view leaves as it always did.
class Lifetime extends Stamp {
  #ended = false;
  #fenced;
  constructor(facet, fenced) { super(facet); this.#fenced = fenced === true; }
  static open(facet, { fenced = false } = {}) { new Lifetime(facet, fenced); return facet; }
  static end(facet) { if (Lifetime.marked(facet)) facet.#ended = true; }
  static ended(facet) { return Lifetime.marked(facet) && facet.#ended; }
  static marked(facet) { return facet !== null && typeof facet === 'object' && #ended in facet; }
  static fencedEnded(facet) { return Lifetime.ended(facet) && facet.#fenced; }
}
// merged scope -> the fenced lifetimes of every scope it was merged from. A nested view composes with its parent: an inner
// facet that replaces an outer one of the same name (a nested operation) does not drop the outer's lifetime, so a request of
// the nested view stops when EITHER operation ends.
class Lives extends Stamp {
  #lives;
  constructor(scope, lives) { super(scope); this.#lives = lives; }
  static read(scope) { return scope !== null && typeof scope === 'object' && #lives in scope ? scope.#lives : []; }
}
const fencedOf = (scope) => (scope && typeof scope === 'object' ? [...Lives.read(scope), ...Object.values(scope).filter((v) => Lifetime.marked(v))] : []);
const METHODS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
// The argument index of `options` for each client method: (url, options) or (url, body, options).
const OPTIONS_AT = { get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 };

/** The scope a request was sent under, or null. */
function scopeOf(options) {
  return ScopeMark.read(options);
}

// A fresh copy of `options` (its own enumerable properties) in `scope`.
function attach(options, scope) {
  const out = { ...options };
  new ScopeMark(out, scope);
  return out;
}

// A facet is authority only when it is set: a gate reads a falsy facet (undefined, null, false, 0, '') as "outside the facet",
// which is the ordinary send path. So an inner scope may replace an outer facet with another value (a nested operation: the
// gate checks it as its own, refusing one that has ended or that another gate made), but never unset it: a child of a
// protected view, or a request it sends with a scope of its own, that names the facet null would otherwise be judged as
// ordinary traffic and leave the protection its operation holds behind. Nor may it replace a set outer facet with a value of
// another kind (`"true"` for the configuration write's `true`, a string for a facet object): no gate can judge that value as
// the authority it replaced, so the outer facet is kept. Each producer builds its facet with one fixed kind (the boolean
// constant, a stamped object), so a nested operation of an ordinary build always names the outer's kind and is unaffected.
// Nor may an object that is no operation's facet replace one that is: every gate that hands out an object facet opens it as
// an operation's lifetime (`Lifetime.open`), so a plain or foreign-made object of the same JavaScript type (`{}` for the theme
// scope) is no authority any gate could judge as the one it replaced, and the live outer facet is kept. An ordinary build
// never names such an object: each nested operation's facet is opened by its own gate, so it still replaces the outer's.
// A root scope is taken as it is given.
const unset = (value) => !value;
const keeps = (outer, inner) => !unset(outer) && (unset(inner) || typeof inner !== typeof outer || (Lifetime.marked(outer) && !Lifetime.marked(inner)));

function mergeScopes(outer, inner) {
  const merged = outer ? { ...outer, ...inner } : { ...inner };
  if (outer) for (const name of Object.keys(inner)) if (keeps(outer[name], inner[name])) merged[name] = outer[name];
  const lives = [...new Set([...fencedOf(outer), ...fencedOf(inner)])];
  if (lives.length) new Lives(merged, lives);
  return Object.freeze(merged);
}

/**
 * Throws RUN_SCOPE_ENDED when the operation of a fenced facet `scope` carries (or one it was merged from) has ended. The HTTP
 * client asks it in the turn each attempt is handed to the transport (send-hooks.js `leaving`), so nothing of a run's view
 * leaves after its operation: not a retry scheduled inside it, not a request of a view kept past it. A request that carries
 * no scope (every request of the command line's ambient route) is never stopped here.
 */
function refuseEnded(scope) {
  for (const facet of fencedOf(scope)) {
    if (Lifetime.fencedEnded(facet)) throw Object.assign(new Error('a request was not sent: the operation its run scope was made for has ended'), { code: 'RUN_SCOPE_ENDED' });
  }
}

/**
 * A client whose every request carries `scope`. Methods the client does not have stay absent, so the SDK's own
 * feature checks (e.g. "has postRaw") answer as they did. `withScope(next)` nests.
 * @param {object} client an HTTP client (get, post, patch, delete, put, postRaw?, patchRaw?)
 * @param {object} scope plain object of facets
 */
function scopedClient(client, scope) {
  if (!client || typeof client.get !== 'function') throw new TypeError('scopedClient: a client is required');
  if (!scope || typeof scope !== 'object') throw new TypeError('scopedClient: a scope object is required');
  const parent = WrapperMark.read(client);
  const base = parent ? parent.client : client;
  const merged = mergeScopes(parent ? parent.scope : null, scope);
  const wrapped = {};
  for (const m of METHODS) {
    if (typeof base[m] !== 'function') continue;
    const at = OPTIONS_AT[m];
    wrapped[m] = (...args) => {
      const options = args[at] && typeof args[at] === 'object' ? args[at] : {};
      const own = scopeOf(options);
      args[at] = attach(options, own ? mergeScopes(merged, own) : merged);
      return base[m](...args);
    };
  }
  wrapped.withScope = (next) => scopedClient(wrapped, next);
  new WrapperMark(wrapped, Object.freeze({ client: base, scope: merged }));
  return wrapped;
}

/** `options` with `scope` attached the way scopeOf reads it, or `options` itself when there is no scope. */
function withRequestScope(options, scope) {
  return scope ? attach(options, scope) : options;
}

/**
 * A rewrite of a request, in the scope of the request it rewrites: `to` (copied) carries `from`'s scope, or is `to` itself
 * when `from` has none. For a wrapper that sends a changed copy of the request it was handed (the publication barrier's
 * trimmed publish), so the copy is judged by the authority the original was.
 */
function transferRequestScope(from, to) {
  const scope = scopeOf(from);
  return scope ? attach(to, scope) : to;
}

/**
 * One facet of the scope `options` (a request's options, or a raw request the client stamped) was sent under: its value, or
 * `undefined` when the request carries no scope or the scope does not name the facet. For a reader that may find none: a
 * request outside every run is judged as one outside the facet, as it always was.
 */
function facetOf(options, name) {
  const scope = scopeOf(options);
  return scope !== null && Object.prototype.hasOwnProperty.call(scope, name) ? scope[name] : undefined;
}

/**
 * The facet `name` of the request's scope, for a reader that cannot judge a request without it: a request that carries none
 * (sent through the plain maker, or a copy of a stamped options object), or names it null, throws RUN_SCOPE_MISSING. A null
 * facet is no authority either: a reader that needs one must not be handed a value it cannot judge by. The reader runs before
 * the send, so the request is never sent — it is not given a default, and never a neighbour run's value.
 */
function requireFacet(options, name) {
  const value = facetOf(options, name);
  if (value === undefined || value === null) throw Object.assign(new Error(`run scope missing: the request carries no '${name}' facet, so it was not sent`), { code: 'RUN_SCOPE_MISSING', facet: name });
  return value;
}

module.exports = { scopeOf, scopedClient, withRequestScope, transferRequestScope, facetOf, requireFacet, Lifetime, refuseEnded };
