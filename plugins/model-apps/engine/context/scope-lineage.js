'use strict';
// Explicit scopes bound to the run that opened them: the handle that names one facet of write authority, the lineage a
// scope opens (a child of the view it was opened from), and the per-call ticket a request carries.
//
// request-scope.js makes a request's authority private (a private field, invisible to reflection and to a spread) but not
// bound: whoever holds a stamped object can read its scope (`scopeOf`) and stamp it on another request
// (`withRequestScope`), and `scopedClient` merges a scope already on the caller's options over its own. This module adds
// the binding the gates need before any caller is switched to explicit scopes:
//   - a HANDLE is minted by a run (engine/gates/gate-run.js) for one facet and one value, is spent by the first scope that
//     opens it, and is refused by any other run: authority cannot be manufactured from outside a run, nor opened twice;
//   - a LINEAGE is immutable: a child is its parent's facets with one facet added (the same facet shadows, a different
//     one composes), so two sibling scopes never see each other's facets and there is no run-wide stack to restore.
//     Closing a lineage revokes it and — because liveness is read through the parent link every time — every scope
//     opened beneath it, and nothing else;
//   - a VIEW of a lineage stamps each request with a fresh TICKET: the facets (as the plain scope object the client's
//     decisions read: `configurationWrite`, `workflowEffect`, ...) plus, in a private field, the lineage and the role of
//     the client it was sent through. A plain request-scope.js stamp the caller's options carry is dropped, never merged; a
//     TICKET they carry is kept when it was issued in the view's lineage or beneath it (a scope's request reaching an outer
//     view, under an SDK made over a scope's transport view, stays the scope's) and rides on the very options object its
//     own view handed on (its carrier) while its own call's invocation hands it on (the ticket's private minted ->
//     forwarded -> settled, advanced by that invocation alone) and its call holds its claim, and refused otherwise. It is
//     handed DOWN one edge at a time — each view or front that passes it on arms the edge for the one receiver it names below
//     it: a front (or the checked GET) it hands the carrier to, through any adapter between them, takes it, and no other front;
//     a client's admission takes it only when no front is named — so a layer below that hands the carrier back into a view or
//     front it already passed through, into another front, or past its front to the client is refused there, and the call
//     leaves once, from its own path. A front hands the carrier on WITH the request it was asked for (its method and the
//     target's text, read once, that its checks read and that it forwards), and the admission is held to it: an adapter below a front cannot send another method or
//     target under the call's ticket. Two invocations of the same client with IDENTICAL facts while the one edge is armed (a
//     same-client re-entry) are told apart by the client: the first to enter it with the carrier owns the admission, and a
//     call made from inside that one's reading is refused (engine/transport/send-hooks.js `enter`). A client made without
//     that hook cannot tell them apart, so either may take the one admission there — never a second send on it, nor a
//     request that skipped a check. (A raw client's own internal callbacks are not layers of the run.) The run's
//     admission (injected into the client) spends the ticket once, for that run and that role, on its carrier only, so a
//     ticket lifted from one request and attached to another — a copy of its options, a sibling, another role or another
//     run — is refused. A request with no ticket is refused too: every request of a run is sent through one of its views,
//     so one without a ticket has lost it (an options object copied without it) and must not pass as a root request;
//   - a lineage keeps the first FAILURE of a mark or an answer note made under it (and passes it to every lineage above
//     it; an answer note's failure that a later proof of its effect superseded is passed over), so a failure the scope's
//     own function swallowed is still the scope's outcome, and the run's.
// Every class here keeps its state in private fields (see request-scope.js for why), and the module keeps no state of
// its own (the engine's no-module-state rule).

const { scopeOf, withRequestScope } = require('./request-scope.js');
const { gateAnswering } = require('./gate-view.js');
const { settledOnce } = require('./settled-once.js');
// The client methods a view carries, and the argument index of each one's `options`: the table request-scope.js
// `scopedClient` wraps (engine/tests/scope-lineage.test.js checks the two agree).
const METHODS = Object.freeze(['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']);
const OPTIONS_AT = Object.freeze({ get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 });
// The HTTP method each of them sends (the client's `call`, upper-cased): what a front records it was asked for.
const VERB_OF = Object.freeze({ get: 'GET', delete: 'DELETE', post: 'POST', patch: 'PATCH', put: 'PUT', postRaw: 'POST', patchRaw: 'PATCH' });
const SCOPE_REFUSED = 'gate-scope-refused';
const refused = (message) => Object.assign(new Error(message), { code: SCOPE_REFUSED });
// The key a view carries its call entry under (bindView), and a front (frontClient, read-only-session.js): a client of a run
// that the compat SDK made over it asks for its entry through `callEntryOf`, which only the run's composition hands that SDK
// (engine/compat/sdk-v1-over-v2.js), so an ordinary client is never asked for this key. Registered (Symbol.for), as before, so
// separately bundled copies of this module (one per bundled entry) name the same key.
const CALL_ENTRY = Symbol.for('power-platform-skills.model-apps.call-entry');
/** The call entry `client` carries, or undefined: the reader a gate run's composition hands the compat SDK as `callEntryOf`. */
const callEntryOf = (client) => ((client !== null && (typeof client === 'object' || typeof client === 'function')) ? client[CALL_ENTRY] : undefined);

// An ATTEMPT is an opaque object a run replaces when it begins a new attempt (engine/gates/gate-run.js). A handle, a
// child lineage and a ticket keep the attempt they were issued in, and are refused in any other: authority issued for an
// attempt that is over is not carried into the next one. The root lineage belongs to no attempt (null): it is the run's.

class Handle {
  #owner;
  #facet;
  #value;
  #attempt;
  #spent = false;
  constructor(owner, facet, value, attempt) {
    this.#owner = owner;
    this.#facet = facet;
    this.#value = value;
    this.#attempt = attempt;
    Object.freeze(this);
  }
  static take(handle, owner, attempt) {
    if (!(handle !== null && typeof handle === 'object' && #owner in handle)) throw refused('a scope was not opened: it was given no scope handle');
    if (handle.#owner !== owner) throw refused(`a ${handle.#facet} scope was not opened: its handle belongs to another run`);
    if (handle.#attempt !== attempt) throw refused(`a ${handle.#facet} scope was not opened: its handle was minted in an attempt of the run that is over`);
    if (handle.#spent) throw refused(`a ${handle.#facet} scope was not opened: its handle was already used`);
    handle.#spent = true;
    return { facet: handle.#facet, value: handle.#value };
  }
}

class Lineage {
  #owner;
  #parent;
  #facets;
  #attempt;
  #closed = false;
  #failures = [];
  #fixed = false;
  // The run's forwarding stack (`Ticket.forwarding`): one array, made by the root and shared by every lineage beneath it.
  #forwarding;
  constructor(owner, parent, facets, attempt) {
    this.#owner = owner;
    this.#parent = parent;
    this.#forwarding = parent ? parent.#forwarding : [];
    this.#facets = Object.freeze({ ...facets });
    this.#attempt = attempt;
    Object.freeze(this);
  }
  static is(x) { return x !== null && typeof x === 'object' && #owner in x; }
  static owner(lineage) { return lineage.#owner; }
  static facets(lineage) { return lineage.#facets; }
  static forwarding(lineage) { return lineage.#forwarding; }
  static close(lineage) { lineage.#closed = true; }
  static live(lineage) {
    for (let at = lineage; at; at = at.#parent) if (at.#closed) return false;
    return true;
  }
  // A lineage of no attempt (the root) is current in every attempt; any other only in its own.
  static current(lineage, attempt) { return lineage.#attempt === null || lineage.#attempt === attempt; }
  static descends(lineage, ancestor) {
    for (let at = lineage; at; at = at.#parent) if (at === ancestor) return true;
    return false;
  }
  static ancestry(lineage) {
    const chain = [];
    for (let at = lineage; at; at = at.#parent) chain.push(at);
    return chain;
  }
  // Kept in order by `lineage` and each above it, up to one no proof supersedes; answered: the first not superseded (a throw supersedes nothing).
  static latch(lineage, failure, superseded) {
    for (let at = lineage; at; at = at.#parent) {
      if (!at.#fixed) { at.#failures.push({ failure, superseded }); at.#fixed = typeof superseded !== 'function'; }
    }
  }
  static failure(lineage) {
    const kept = lineage.#failures.find(({ superseded: s }) => { try { return !(typeof s === 'function' && s() === true); } catch { return true; } });
    return kept ? { failure: kept.failure } : null;
  }
  static child(parent, facet, value, attempt) {
    return new Lineage(parent.#owner, parent, { ...parent.#facets, [facet]: value }, attempt);
  }
}

// The stamping idiom of request-scope.js: a base constructor that returns another object makes `this` in the subclass
// constructor that object, so the subclass's private field is added to it.
// The identity a front (frontClient, the checked GET of read-only-session.js) is named by on an edge: a layer that must take the
// carrier itself, so the admission below it does not, and no other front does. Carried on the front under LAYER (registered,
// as CALL_ENTRY is), own, non-enumerable and fixed, so a spread copy of a front is not that front.
const LAYER = Symbol.for('power-platform-skills.model-apps.layer');
class Layer {
  #layer = true;
  static is(x) { return x !== null && typeof x === 'object' && #layer in x; }
}
/** A new front's identity (the checked GET's, read-only-session.js), to be carried under LAYER. */
const mintLayer = () => Object.freeze(new Layer());
// The receiver an edge handed to `client` names: the front's identity when `client` is one, else `client` itself (whose admission takes it).
function receiverOf(client) {
  if (client === null || (typeof client !== 'object' && typeof client !== 'function')) return client;
  const own = Object.getOwnPropertyDescriptor(client, LAYER);
  return own && 'value' in own && Layer.is(own.value) ? own.value : client;
}

class Stamp {
  constructor(target) { return target; }
}
class Ticket extends Stamp {
  #lineage;
  #role;
  #attempt;
  #spent = false;
  // The one options object the call's view handed its client with this ticket on it (see bindView): a copy of it, another
  // object stamped with the same scope, or the object kept and handed on again by anyone is not the call's carrier.
  #carrier = null;
  // The call's own transitions, minted -> forwarded -> settled, each made once and only by the invocation that minted the
  // ticket (it alone holds `#key`): forwarded when it hands the carrier to its client, settled when that call returned or threw.
  #state = 'minted';
  #key;
  // The EDGE the carrier is handed down right now: armed by the layer that passes it on (`handOn`: the view that minted the
  // ticket, a view or a front it passes through) for the one receiver it names (`#to`, receiverOf): a front's identity, which
  // that front alone takes (`take`), or a client, whose admission spends it (`admit`) — a view below takes it only on to the
  // same receiver — and dropped when that layer's synchronous call returns. `#path`: every layer it was handed on by, so a
  // layer below that hands the carrier back into one it already passed through (re-entry) is refused there instead of
  // sending the call from the inside — the outer call, its own, leaves once.
  #edge = false;
  #to = null;
  #path = [];
  // `{ method, url }` for each front that handed the carrier on: the method it was called as and the target's text its
  // checks read (taken once, forwarded as is). The admission below holds the request it is shown to every one of them
  // (`uncheckedFact`).
  #checked = [];
  constructor(target, lineage, role, attempt, key) {
    super(target);
    this.#lineage = lineage; this.#role = role; this.#attempt = attempt; this.#key = key;
  }
  static of(scope) { return scope !== null && typeof scope === 'object' && #lineage in scope ? scope : null; }
  static lineage(scope) { return scope.#lineage; }
  static role(scope) { return scope.#role; }
  static attempt(scope) { return scope.#attempt; }
  static spent(scope) { return scope.#spent; }
  static carrier(scope) { return scope.#carrier; }
  static carry(scope, options) { scope.#carrier = options; }
  static advance(scope, key, from, to) {
    if (scope.#key !== key || scope.#state !== from) return false;
    scope.#state = to;
    return true;
  }
  // The tickets of a run whose minting invocation is handing its call to its client right now, innermost last (a view's
  // synchronous call into its base; Lineage's `#forwarding`, one per run). A ticket is carried on — passed on by an outer
  // view, let through a front, admitted — only while it is on top: while the invocation that minted it is the innermost of
  // its run forwarding, so a call started inside that forwarding (its own view, its own ticket) cannot hand on the outer
  // call's carrier, and nothing can once the invocation returned.
  static forwarding(scope) {
    const stack = Lineage.forwarding(scope.#lineage);
    return scope.#state === 'forwarded' && stack[stack.length - 1] === scope;
  }
  static handOn(scope, layer, to, checked = null) { scope.#edge = true; scope.#to = to; scope.#path.push(layer); if (checked) scope.#checked.push(checked); }
  // The requests the fronts this carrier passed through were asked for and checked (`forwardFrom`), outermost first.
  static checked(scope) { return scope.#checked; }
  // Is the edge armed for `named` (a front's identity: `layer` itself; a view: the receiver it hands on to), at a layer the
  // carrier has not passed through yet?
  static open(scope, layer, named = layer) { return scope.#edge && scope.#to === named && !scope.#path.includes(layer); }
  static take(scope, layer, named = layer) {
    if (!Ticket.open(scope, layer, named)) return false;
    scope.#edge = false;
    return true;
  }
  // The admission's take: only an edge that names no front (a front named takes it itself, before anything below it runs).
  static admit(scope, owner) { return !Layer.is(scope.#to) && Ticket.take(scope, owner, scope.#to); }
  static drop(scope) { scope.#edge = false; }
  static spend(scope) {
    if (scope.#spent) return false;
    scope.#spent = true;
    return true;
  }
}

// The brand checks of this module are its classes' static functions: frozen, so nobody holding an instance can replace
// one through `instance.constructor`.
for (const c of [Handle, Lineage, Layer, Stamp, Ticket]) { Object.freeze(c); Object.freeze(c.prototype); }

/** A handle for `facet` with `value`, owned by `owner` (a run's private identity) and issued in `attempt`. */
function mintHandle(owner, facet, value, attempt = null) {
  if (typeof facet !== 'string' || !facet) throw new TypeError('mintHandle: a facet name is required');
  return new Handle(owner, facet, value, attempt);
}

/** The facet and value of `handle`, which is spent; throws when it is not `owner`'s, was minted in another attempt than `attempt`, or was spent before. */
function takeHandle(handle, owner, attempt = null) {
  return Handle.take(handle, owner, attempt);
}

/** The root lineage of a run: no facets, no attempt, closed only with the run. */
function rootLineage(owner) {
  return new Lineage(owner, null, {}, null);
}

/** A child of `parent`, opened in `attempt`, with `facet` set to `value` (shadowing the parent's value of the same facet). */
function childLineage(parent, facet, value, attempt = null) {
  if (!Lineage.is(parent)) throw new TypeError('childLineage: a lineage is required');
  return Lineage.child(parent, facet, value, attempt);
}

const closeLineage = (lineage) => Lineage.close(lineage);
/** Is `lineage` open, and every lineage above it? */
const lineageLive = (lineage) => Lineage.live(lineage);
/** Was `lineage` opened in `attempt` (or is it the root, of no attempt)? */
const lineageCurrent = (lineage, attempt) => Lineage.current(lineage, attempt);
/** Is `lineage` `ancestor`, or opened beneath it? */
const lineageDescends = (lineage, ancestor) => Lineage.descends(lineage, ancestor);
/** `lineage` and every lineage above it, nearest first; null for anything that is not a lineage. */
const lineageAncestry = (lineage) => (Lineage.is(lineage) ? Lineage.ancestry(lineage) : null);
/**
 * A failure as it is kept: a throw or a rejection of nothing (null, undefined) or of a value that reads false (false, 0, '')
 * is still a failure, kept as an Error of its own (the value its `cause`). The gate asks by presence (receiptFailed), but
 * `run.failure()` answers null for none, and a caller asking `if (run.failure())` must not read a failed mark as a clean run.
 */
const failureOf = (failure) => (failure ? failure : failure === null || failure === undefined
  ? new Error('a mark or a note failed without giving a reason: it threw or rejected with nothing')
  : new Error(`a mark or a note failed with a value that reads as no failure (${typeof failure === 'string' ? '""' : typeof failure === 'bigint' ? `${failure}n` : String(failure)}): it is kept as this Error`, { cause: failure }));
/** Keep `failure` (failureOf) on `lineage` and each lineage above it, passed over once `superseded()` answers true; answers it as kept. */
const latchFailure = (lineage, failure, superseded = null) => {
  const kept = failureOf(failure);
  Lineage.latch(lineage, kept, superseded);
  return kept;
};
/** `{ failure }` when a failure was latched on `lineage`, else null. */
const lineageFailure = (lineage) => Lineage.failure(lineage);
/** The facets of `lineage` (frozen): what each of its requests' tickets carries. */
const lineageFacets = (lineage) => Lineage.facets(lineage);

/**
 * A view of `base` (an HTTP client) in `lineage`, for the client of `role`. Methods `base` does not have stay absent,
 * so a caller's feature check ("has postRaw") answers as it would on `base`. A view of a closed lineage, or of a lineage
 * opened in an attempt that is over, sends nothing.
 *   - `attempt()`, when given, answers the run's current attempt: each ticket is stamped with it;
 *   - `track(scope, lineage, role, method, finalise)`, when given, is told every call once its ticket is stamped, before the caller's
 *     options are read and the view hands it to `base` — so the call is counted (and claimed, its ingress entered) while they
 *     run, through a handoff `base` makes in the same turn — and answers `done(sent)`, told once, when the view's synchronous
 *     call into `base` returned (what `base` answered) or threw (undefined): the ingress is left then, and the call settles
 *     with its answer. `done` is told exception-safe: an answer whose `then` cannot be read or throws settles the call at once.
 *     A door's call passes `finalise`, the door's end, for the run to tell when the door's scope closes first;
 *   - `holds(scope)`, when given, answers whether the call that ticket was stamped for still holds its claim: a ticket the
 *     options carry is passed on only for its own call (see below);
 *   - `receiver`, when given, is what the view's calls are to reach below `base` (the run's client of the role, which an adapter
 *     `base` hands them to): each edge it arms names it (or `base`, by default, and always when `base` is a front), so a front
 *     other than it cannot take the carrier;
 *   - `onRefusal(method, url, error)`, when given, is told every call the view itself refuses (its scope closed, its attempt over,
 *     another scope's ticket), in the turn it is refused, before the caller's promise rejects — so a call that never reached
 *     `base` is still a call that failed, for a facet that keeps such facts;
 *   - `typed`, set by a run that types its refusals (a build write root's), marks each answer of the view (context/gate-view.js).
 * With `track`, the view also carries CALL_ENTRY (an own enumerable symbol key, so a spread copy keeps it): `open(verb)` starts
 * one call of `verb` BEFORE the code that assembles it runs (a compat SDK's own entry: its solution header, its batch header,
 * its same-origin check) and answers a door — `send(fn)` runs `fn` (which must call the view's `verb` first thing) with the
 * call's ticket waiting for it, `close()` ends the entry — or, when the view would refuse the call, a refusal: `refuse(target)`
 * refuses it as the view does (told, rejected) before anything of the caller's is read; the entry's caller assembles nothing.
 */
function bindView(base, lineage, role, { track = null, attempt = null, onRefusal = null, holds = null, receiver = base, typed = false } = {}) {
  if (!base || typeof base.get !== 'function') throw new TypeError('bindView: a client is required');
  if (!Lineage.is(lineage)) throw new TypeError('bindView: a lineage is required');
  const view = {};
  // The receiver every edge this view arms names, read once, here (receiverOf): `base` itself when it is a front (nothing runs
  // between this view's hand-on and its take), else `receiver`.
  const own = receiverOf(base);
  const to = Layer.is(own) ? own : receiverOf(receiver);
  // A call the view refuses: told (`onRefusal`) in the turn it is refused, before its caller's promise rejects.
  const refuseCall = (m, url, message) => {
    const error = refused(message);
    if (onRefusal) onRefusal(m, url, error);
    return Promise.reject(error);
  };
  // The call a door opened, waiting for the view's own method `fn` runs first (one at a time: taken by that method, and
  // cleared when `fn` returns or throws, whether or not it was taken).
  let waiting = null;
  // The ticket of a new call of `m`, its call tracked (claimed, its ingress entered): { scope, done, key } — `key` the private
  // identity of the invocation that minted it, the only one that advances it. `finalise`, a door's end, is the run's to call.
  const stamp = (m, now, finalise = undefined) => {
    const scope = { ...Lineage.facets(lineage) };
    const key = Object.freeze({});
    new Ticket(scope, lineage, role, now, key);
    Object.freeze(scope);
    return { scope, key, done: track ? settledOnce(track(scope, lineage, role, m, finalise)) : null };
  };
  for (const m of METHODS) {
    if (typeof base[m] !== 'function') continue;
    const at = OPTIONS_AT[m];
    view[m] = gateAnswering(typed, (...args) => {
      const opened = waiting && waiting.method === m ? waiting : null;
      if (opened) waiting = null;
      const refuse = (message) => refuseCall(m, args[0], message);
      if (!Lineage.live(lineage)) return refuse(`a ${m.toUpperCase()} was not sent: its scope is closed`);
      const now = attempt ? attempt() : null;
      if (!Lineage.current(lineage, now)) return refuse(`a ${m.toUpperCase()} was not sent: its scope was opened in an attempt of the run that is over`);
      const options = args[at] && typeof args[at] === 'object' ? args[at] : {};
      // A ticket already on the options was stamped by a view beneath this one, or was lifted from another request. The
      // first is passed on as it is (the view it came through counted it), so its scope is never silently replaced by an
      // outer one — but only on the very options object that view handed on (the ticket's carrier), unspent, while its
      // call still holds its claim: a copy of those options, a new object stamped with the same scope (a policy handed the
      // scope), or the object kept and handed on again after its call failed or left is a borrowed ticket. Any other — a
      // sibling's, an outer scope's, another run's — is refused, never re-stamped as this view's.
      const carried = Ticket.of(scopeOf(options));
      if (carried) {
        if (!Lineage.descends(Ticket.lineage(carried), lineage)) return refuse(`a ${m.toUpperCase()} was not sent: it already carries another scope's ticket`);
        // Taken last (the edge is spent only by a carrier passed on), and only on to the receiver its edge names: a layer
        // below that hands it back into this view is refused here, as the view already handed it on.
        if (Ticket.carrier(carried) !== options || Ticket.spent(carried) || !Ticket.forwarding(carried) || (holds && !holds(carried)) || !Ticket.take(carried, view, to)) {
          return refuse(`a ${m.toUpperCase()} was not sent: it carries a ticket its own call did not hand on`);
        }
        Ticket.handOn(carried, view, to);
        try {
          return base[m](...args);
        } finally {
          Ticket.drop(carried);
        }
      }
      // Told before anything of the caller's is read — the options' getters just below, then whatever `base` runs — so the
      // call's claim is minted at its first controlled ingress (engine/gates/claim.js), and a call started from inside that
      // code finds this one's reservation. A getter that throws is a call that settled. A door's call was told when it opened.
      const { scope, done, key } = opened || stamp(m, now);
      let sent;
      const forwarding = Lineage.forwarding(lineage);
      const depth = forwarding.length;
      try {
        // withRequestScope copies the caller's own properties onto a fresh object, so a scope the options carried is dropped.
        const carrier = withRequestScope({ ...options }, scope);
        Ticket.carry(scope, carrier);
        args[at] = carrier;
        // Made once (a ticket that is not `minted` stays as it is, and nothing downstream takes it: see `Ticket.forwarding`).
        Ticket.advance(scope, key, 'minted', 'forwarded');
        forwarding.push(scope);
        Ticket.handOn(scope, view, to);
        sent = base[m](...args);
      } catch (e) {
        if (opened) opened.sent = { threw: true };
        else if (done) done(undefined);
        throw e;
      } finally {
        forwarding.length = depth;
        Ticket.drop(scope);
        Ticket.advance(scope, key, 'forwarded', 'settled');
      }
      if (opened) opened.sent = { value: sent };
      else if (done) done(sent);
      return sent;
    });
  }
  if (track) {
    const entry = Object.freeze({
      open(verb) {
        const no = (message) => Object.freeze({ refuse: (target) => refuseCall(verb, target, message) });
        const VERB = String(verb).toUpperCase();
        if (typeof view[verb] !== 'function') return no(`a ${VERB} was not sent: its client has no ${String(verb)}`);
        if (!Lineage.live(lineage)) return no(`a ${VERB} was not sent: its scope is closed`);
        const now = attempt ? attempt() : null;
        if (!Lineage.current(lineage, now)) return no(`a ${VERB} was not sent: its scope was opened in an attempt of the run that is over`);
        const call = { method: verb, sent: null };
        let used = false;
        let closed = false;
        const end = () => {
          if (closed) return;
          closed = true;
          call.done(call.sent && !call.sent.threw ? call.sent.value : undefined);
        };
        Object.assign(call, stamp(verb, now, end));
        // A door lives for the turn it was opened in (a compat SDK member opens, sends and closes it synchronously): one its
        // holder abandoned is ended by the view a microtask later, and by the run when its scope closes (track's `finalise`),
        // so neither its claim, its reservation nor a drain is left in the holder's hands.
        Promise.resolve().then(end);
        return Object.freeze({
          send(fn) {
            if (used || closed) return fn();
            used = true;
            waiting = call;
            try {
              return fn();
            } finally {
              if (waiting === call) waiting = null;
            }
          },
          close: end,
        });
      },
    });
    Object.defineProperty(view, CALL_ENTRY, { value: entry, enumerable: true });
  }
  return Object.freeze(view);
}

/** Moves the ticket `from` carries to `to`, when `from` is its call's carrier (a layer that copies the options it was handed, read-only-session.js). */
function recarry(from, to) {
  const ticket = Ticket.of(scopeOf(from));
  if (ticket && Ticket.carrier(ticket) === from && scopeOf(to) === ticket) Ticket.carry(ticket, to);
}

/**
 * Admit a request's scope for the client of `role` in the run `owner`, in its current `attempt`: the scope's lineage.
 * Refuses a request with no scope (see the head of this module), a scope that is not a ticket (an unbound request-scope.js
 * stamp), a ticket of another run, role or attempt, a ticket on options that are not its call's carrier (a copy, another
 * object stamped with its scope), a ticket already admitted once, and a ticket whose lineage is closed or was opened in an
 * attempt that is over.
 */
function admitTicket(scope, owner, role, attempt = null, carrier = undefined) {
  if (scope === null || scope === undefined) throw refused('a request was not sent: it carries no scope of this run');
  const ticket = Ticket.of(scope);
  if (!ticket) throw refused('a request was not sent: its scope is not bound to this run');
  const lineage = Ticket.lineage(ticket);
  if (Lineage.owner(lineage) !== owner) throw refused('a request was not sent: its scope belongs to another run');
  if (Ticket.role(ticket) !== role) throw refused(`a request was not sent: its scope was issued for the ${Ticket.role(ticket)} client, not the ${role} one`);
  if (Ticket.attempt(ticket) !== attempt) throw refused('a request was not sent: its scope was issued in an attempt of the run that is over');
  if (Ticket.carrier(ticket) === null || Ticket.carrier(ticket) !== carrier) throw refused('a request was not sent: its ticket is not on the options its own call handed on');
  if (Ticket.spent(ticket)) throw refused('a request was not sent: its scope was already used by another request');
  // Checked before it is spent: a ticket another invocation hands on is refused without spending its own call's admission.
  // ... and handed down to it along the edge a layer above armed, which this admission takes: a carrier no layer is handing
  // down right now (one a layer below took and dropped, then handed to the client again) is not sent.
  // An edge that names a front is the front's to take, not this admission's: a carrier handed past it is not sent.
  if (!Ticket.forwarding(ticket) || !Ticket.admit(ticket, owner)) throw refused('a request was not sent: its ticket is not being handed on by its own call');
  Ticket.spend(ticket);
  if (!Lineage.live(lineage)) throw refused('a request was not sent: its scope is closed');
  if (!Lineage.current(lineage, attempt)) throw refused('a request was not sent: its scope was opened in an attempt of the run that is over');
  return lineage;
}

/**
 * The lineage of the ticket a request carries to a physical handoff (engine/gates/gate-run.js checks the rest: its
 * admission, its attempt, that its lineage is open). Refuses a request that carries no ticket — at the handoff every
 * request of a run has one, the root's included — and a ticket of another run. It does not spend the ticket: the
 * admission did, once per call.
 */
function ticketLineage(scope, owner) {
  const ticket = Ticket.of(scope);
  if (!ticket) throw refused('a request was not handed off: it carries no ticket of this run');
  const lineage = Ticket.lineage(ticket);
  if (Lineage.owner(lineage) !== owner) throw refused('a request was not handed off: its scope belongs to another run');
  return lineage;
}

/**
 * Why a call handed `options` may not enter a client of the run `owner` that only views send through (a front: the checked
 * GET, a theme session's client), or null: its options carry a ticket of this run, on its own call's carrier, unspent, whose
 * call `holds(ticket)` its claim, handed down to it by the layer above along an edge that names `layer` (the identity of the
 * front asking: mintLayer), which it has not passed through already. On null the front has TAKEN the edge: nothing the front
 * runs before it hands the carrier on (`forwardFrom`) — its options' snapshot, a policy — can hand it on anywhere else, nor
 * back into the front. Asked before anything of the call's (its options, its URL, a policy) is read.
 */
function entryRefusal(options, owner, holds, layer) {
  const ticket = options !== null && typeof options === 'object' ? Ticket.of(scopeOf(options)) : null;
  if (!ticket || Lineage.owner(Ticket.lineage(ticket)) !== owner) return 'a request was not sent: it carries no ticket of this run';
  if (Ticket.carrier(ticket) !== options || Ticket.spent(ticket) || !Ticket.forwarding(ticket) || !holds(ticket) || !Layer.is(layer) || !Ticket.take(ticket, layer)) return 'a request was not sent: it carries a ticket its own call did not hand on';
  return null;
}

/**
 * Runs `send()`, the front `layer`'s synchronous call into `client`, with the carrier `options` handed on to it: the edge armed
 * for `client` (receiverOf) while it runs, and dropped when it returned or threw. A front calls it only after its entry check
 * took the edge (`entryRefusal`); options that are not a ticket's carrier have no edge to arm, and `client`'s admission refuses them.
 * `checked` ({ method, url }): the request the front was asked for — the method, and the target as the TEXT its checks read
 * (a front takes it once and forwards that text: frontClient; the checked GET's policy admits text alone) — which the
 * admission below holds the request it is shown to (`uncheckedFact`), so an adapter between them cannot send another target
 * or method under the call's ticket than the one the front judged. A target that is not text is a wiring fault: refused.
 */
function forwardFrom(layer, options, client, send, checked = null) {
  const ticket = options !== null && typeof options === 'object' ? Ticket.of(scopeOf(options)) : null;
  if (!ticket || Ticket.carrier(ticket) !== options) return send();
  if (checked && typeof checked.url !== 'string') throw refused('a request was not sent: its front was not handed its target as text');
  Ticket.handOn(ticket, layer, receiverOf(client), checked ? Object.freeze({ method: checked.method, url: checked.url }) : null);
  try {
    return send();
  } finally {
    Ticket.drop(ticket);
  }
}

/**
 * Why the request an admission is shown (`method`, the target value `url` as the client handed it, `text` that target as the
 * admission reads it) is not one every front its ticket passed through checked, or null. Each front checked text, so the
 * admission's own text of the target is compared with it: an object the front was never shown is held to that same text.
 */
function uncheckedFact(scope, method, url, text) {
  const ticket = Ticket.of(scope);
  for (const c of ticket ? Ticket.checked(ticket) : []) {
    if (c.method !== method) return 'its method';
    if (c.url !== text) return 'its target';
  }
  return null;
}

/**
 * `client` behind the run `owner`'s entry check (a front: a theme session's client, a gated session's client): a copy of it
 * whose every method refuses — `told(error)`, as a view's refusal is, then rejected — a call whose options carry no held ticket
 * of this run on their own call's carrier (`entryRefusal`), before the client reads anything of the call's (its URL port, its
 * policy, its serializer). It carries a refusing CALL_ENTRY (`refusingEntry`), so an SDK made over it opens no call either.
 */
function frontClient(client, owner, holds, told) {
  const fronted = { ...client };
  const layer = mintLayer();
  for (const m of METHODS) {
    if (typeof client[m] !== 'function') continue;
    const at = OPTIONS_AT[m];
    fronted[m] = (...args) => {
      // The front takes the edge named for it, then hands the carrier on to its client, as a view does.
      const why = entryRefusal(args[at], owner, holds, layer);
      if (why) return Promise.reject(told(refused(why)));
      // The target's text, taken ONCE (a URL object's code runs here and nowhere else), is what the front forwards and what
      // the admission below holds the request to: a caller's object changed after this read cannot change what leaves, and
      // the object itself handed on in its place is not this text. Every client below reads its target as String(url)
      // (http-client.js), so text in place of the object is the same request to it.
      let text;
      try {
        text = String(args[0]);
      } catch {
        return Promise.reject(told(refused('a request was not sent: its target cannot be read as text')));
      }
      const sent = args.slice();
      sent[0] = text;
      return forwardFrom(layer, args[at], client, () => Reflect.apply(client[m], client, sent), { method: VERB_OF[m], url: text });
    };
  }
  Object.defineProperty(fronted, LAYER, { value: layer });
  Object.defineProperty(fronted, CALL_ENTRY, { value: refusingEntry(fronted, told), enumerable: true });
  return fronted;
}

/**
 * The CALL_ENTRY of a client only a run's views may send through (`frontClient`, the checked GET of read-only-session.js): it
 * opens no call — a compat SDK made over the client unbound (engine/compat/sdk-v1-over-v2.js) has no ticket to give — and
 * answers each `open(verb)` a refusal: `refuse(target)` calls the client's own `verb` with the target alone, which its entry
 * check refuses (and tells) before anything is read; a verb the client lacks is refused as a view refuses it.
 */
function refusingEntry(client, told = (error) => error) {
  return Object.freeze({
    open: (verb) => Object.freeze({
      refuse: (target) => (typeof client[verb] === 'function'
        ? client[verb](target)
        : Promise.reject(told(refused(`a ${String(verb).toUpperCase()} was not sent: its client has no ${String(verb)}`)))),
    }),
  });
}

module.exports = {
  SCOPE_REFUSED, METHODS, OPTIONS_AT, CALL_ENTRY, callEntryOf, frontClient, refusingEntry, mintHandle, takeHandle, rootLineage, childLineage, closeLineage, lineageLive,
  lineageCurrent, lineageDescends, lineageAncestry, failureOf, latchFailure, lineageFailure, lineageFacets, bindView, admitTicket, recarry, entryRefusal, LAYER, mintLayer,
  forwardFrom, uncheckedFact, ticketLineage,
};
