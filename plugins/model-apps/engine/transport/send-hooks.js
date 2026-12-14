'use strict';
// The decisions a caller may inject into engine/transport/http-client.js, and how each request asks them. They are kept
// here, apart from the client's own policy (which requests are sent again, the token, the scrubbing), so that a gate
// adds its hook in this file and the client keeps calling the same few functions: the client is at its size budget, and
// the rule every hook follows - a client given none sends exactly as it always did, with no turn added - is easier to
// hold in one place than spread through its retry loop.
//
// The hooks, each optional (createHttpClient's `deps`):
//   `sendOnce(method, url, scope)` -> true for a request that must be sent exactly once, whatever answers it (see `once`
//   in the client's `call`).
//   `workflowEffectGate`, an object whose `screen({ method, url, body, headers, scope })` is asked before each request
//   (model-apps' scripts/host/workflow-effect-context.js): it throws to refuse the request unsent, answers null to let it pass as
//   any other, or answers a send handle - the request is then sent once (as `sendOnce`), `dispatching()` is called right
//   before the send (a throw or a rejection leaves it unsent) and `answered(res)` with the answer. Each may answer a
//   promise, which is waited for; a plain answer adds no turn (engine/context/mark-join.js). A client given none, which is
//   every client but a declared business rule's or process flow's, sends exactly as it always did.
//   `admitScope(scope, { method, url, body, headers, binary? }, options)` (`options` the very object the caller handed the
//   client, which the ticket of the request must ride on), ONE function, asked first for every request with the scope it
//   carries (null for none) and what it is - its method, its URL, the body as it will be sent, the caller's headers and,
//   for a request the client sends in its bytes mode, `binary: true` (the mode is the client's, so a gate owns it): it
//   throws to refuse the request unsent, and otherwise answers the headers the request carries, which the client then
//   sends it with - the caller's headers are not read again. The answer must be plain data, synchronously (see
//   `plainData`, each value one line of text or a list of them: `headerValue`): a promise, a thenable, an array, a class
//   instance, an object with an accessor or a header whose value is not text is refused, so a verdict
//   nobody waited for, or headers that answer differently each time they are read, never reach a send. The explicit gates
//   (engine/gates/gate-run.js) give one that admits only a scope bound to their run and to this client, answers the
//   caller's headers read once (one key per name), and keeps what it was admitted as, so that their socket hands off only
//   that request; a client given none judges any scope and reads the caller's headers as it always did.
//   Several checks are composed into that one function by `composeAdmission` below, never by the caller's ordering: the
//   order (read policies, then the gate's admission) is the engine's.
//   `noteIssued(token, scope)`, read ONLY beside an `admitScope` (a client given none never looks it up), told each attempt's
//   bearer with the scope of the request it signs, just after the host's `noteToken(token)` and before the attempt's headers
//   are built: the credential an explicit gate holds that attempt's Authorization to. The host's `noteToken` keeps its one
//   argument, so a host that checks its arity, or a strict object that serves only the keys it knows, sees no change.
//   `judgeAnswer(scope, { method, url, options }, response, { factsOf, nextPage })`, asked with the answer of every `get`
//   (the call's whole answer, after its retries), which the caller is then given instead - or its throw. `factsOf(url)` is
//   the client's url port (the eleven facts, or null), `nextPage(url, options)` the client's own `get`, which this hook is
//   not asked for. The gate run's `themeRead` facet gives one, for the clients it judges theme reads on; a client given
//   none hands every answer back as it always did, with no turn added: its `get` is the same function.
//   `judgeFailure(scope, { method, url, options }, error, { factsOf })`, told of every such `get` that failed with no answer
//   to judge (its promise rejected: a transport failure after the retries, a refusal, a cancellation), before its caller is
//   given that failure - which it is, unchanged: what the hook answers is ignored. Asked only beside a `judgeAnswer`.
//   `judgeUrls(factsOf)`, told once, when the client is made, the URL reader its `get` is judged with - so a judge that must place
//   a read the client never saw (a view refused it before it was sent) reads its URL as the client would. Asked only beside a
//   `judgeAnswer`; what it answers is ignored.

const { scopeOf, refuseEnded } = require('../context/request-scope.js');
const { joinMarks } = require('../context/mark-join.js');
const { grantsOnce } = require('./answer-evidence.js');

// A rejected promise refused here is never awaited by anyone, so it is marked handled: a refusal must not also surface
// later as an unhandled rejection. Promise.prototype.then only accepts a real promise (of any realm) and never runs a
// thenable's own `then`, so no caller code runs to mute it; anything else throws, which is ignored.
function mute(value) {
  try { Promise.prototype.then.call(value, undefined, () => {}); return true; } catch { return false; }
}

// A plain object's prototype in any realm: none, or a root prototype (an Object.prototype, whose own prototype is none).
// Compared by shape, not with this realm's Object.prototype, because an engine evaluated in a bare context is handed
// objects its host made.
const plainProto = (proto) => proto === null || Object.getPrototypeOf(proto) === null;

/**
 * `value` as plain data: a fresh frozen object with its own string-keyed properties, each read from its descriptor once -
 * or a TypeError, `what` named, saying why it is not (a primitive, an array, a promise or other class instance, a
 * thenable, a symbol key, an accessor, a property that is not enumerable). Values are copied from the descriptors, never
 * read through a getter, so what was checked is what is copied, even of a Proxy.
 */
function plainData(value, what, valueOf = (v) => v) {
  const refuse = (why) => { mute(value); return new TypeError(`${what} ${why}`); };
  if (value === null) throw refuse('is null');
  if (typeof value !== 'object') throw refuse(`is ${typeof value === 'function' ? 'a function' : typeof value === 'undefined' ? 'undefined' : `a ${typeof value}`}`);
  if (Array.isArray(value)) throw refuse('is an array');
  if (!plainProto(Object.getPrototypeOf(value))) throw refuse('is not a plain object (a promise, a class instance)');
  if (Object.getOwnPropertySymbols(value).length) throw refuse('has a symbol key');
  const out = {};
  for (const name of Object.getOwnPropertyNames(value)) {
    const d = Object.getOwnPropertyDescriptor(value, name);
    if (!d || !('value' in d)) throw refuse(`has an accessor (${name})`);
    if (!d.enumerable) throw refuse(`has a property that is not enumerable (${name})`);
    if (name === 'then' && typeof d.value === 'function') throw refuse('is a thenable');
    // defineProperty, not assignment: a header named __proto__ is a property here, never the copy's prototype.
    Object.defineProperty(out, name, { value: valueOf(d.value, name, refuse), enumerable: true, writable: false, configurable: false });
  }
  return Object.freeze(out);
}

// What one header carries on the wire (engine/ports/http.js `HEADER_VALUE`, `string | string[]`): one line of text - no
// CR, LF or NUL, which would end the header or the request early - or a non-empty list of such lines, each read from its
// descriptor and copied. Nothing else is a header value the engine sends: a promise or an object reaches a socket only as
// "[object Promise]" text, and a number only by the Node socket's coercion, which no caller of this client relies on (every
// header the plugin and its SDK set is text) and which the port and a read session's fence both refuse. So each is
// refused by name and the request is not sent; a promise among them is muted, never left unhandled.
const ONE_LINE = /^[^\r\n\0]*$/;
function headerValue(value, name, refuse) {
  const line = (v) => typeof v === 'string' && ONE_LINE.test(v);
  if (line(value)) return value;
  if (typeof value === 'string') throw refuse(`has a header value that is not one line of text (${name})`);
  if (Array.isArray(value)) {
    const lines = [];
    for (let i = 0; i < value.length; i += 1) {
      const d = Object.getOwnPropertyDescriptor(value, i);
      if (!d || !('value' in d) || !line(d.value)) { if (d && 'value' in d) mute(d.value); throw refuse(`has a header value that is not a list of lines of text (${name})`); }
      lines.push(d.value);
    }
    if (lines.length === 0) throw refuse(`has a header value that is an empty list (${name})`);
    return Object.freeze(lines);
  }
  const kind = value === null ? 'null' : value === undefined ? 'undefined' : typeof value === 'function' ? 'a function'
    : typeof value !== 'object' ? `a ${typeof value}` : mute(value) ? 'a promise' : 'an object';
  throw refuse(`has a header value that is not text (${name}: ${kind})`);
}
// Headers as plain data whose every value is a header value.
const headerData = (value, what) => plainData(value, what, headerValue);

// The headers an `admitScope` answered, which the request is then sent with: plain data, or nothing is sent.
const admittedHeadersOf = (answer) => headerData(answer, 'createHttpClient: admitScope must answer the headers the request carries, synchronously, as plain data; its answer');

// What a read policy's answer says: nothing (undefined) admits; a throw (made by the caller of this) refuses. Anything
// else - true, false, null, a number, text, an object, a promise, a thenable - is refused by name: an answer that is not
// "nothing" is a policy that meant something else (`false` for "no", a promise for "later"), and it must never pass.
// Policies admit by answering nothing rather than an explicit `true` because that is the contract of the per-send check a
// read session's policy already has (engine/transport/read-policy.js `admitCall`, void or throw), which composes here
// unchanged; the stage is typed by where it is registered (`policies`), not by its answer.
function policyAnswered(answer, at) {
  if (answer === undefined) return;
  const kind = answer === null ? 'null' : typeof answer === 'boolean' ? String(answer) : typeof answer === 'function' ? 'a function'
    : typeof answer !== 'object' ? `a ${typeof answer}` : mute(answer) ? 'a promise' : Array.isArray(answer) ? 'an array' : 'an object';
  throw new TypeError(`composeAdmission: a request was not sent: read policy ${at} answered ${kind}; a policy admits by answering nothing (undefined) and refuses by throwing`);
}

/**
 * The one `admitScope` a client is given when several checks judge its requests: `policies` (each `(scope, request)`,
 * answering nothing to admit and throwing to refuse - engine/transport/read-policy.js `admitCall`), then `admission`
 * (the gate run's, engine/gates/gate-run.js: it spends the request's ticket and answers the headers it is sent with).
 * The order is fixed here, not by the caller: every policy judges a request before the admission spends a ticket for it,
 * so a request a policy refuses is never admitted, spends no ticket and is counted in no scope. The request's facts are
 * read once into one frozen request whose headers are plain data (`plainData`: a header object with an accessor, a symbol
 * or a hidden property is refused before any check is asked, so every check judges, and the request carries, the same
 * values - a policy's descriptor checks are not hidden by a normalized copy). A policy's answer is checked
 * (`policyAnswered`), and so is the admission's (`plainData`). Made at construction from a frozen copy of `policies`:
 * the caller's list changed later changes nothing; an empty list is the admission alone; a missing admission, a policy
 * that is not a function, or one function given twice (a stateful check run twice would act twice) is a TypeError.
 */
function composeAdmission({ policies = [], admission } = {}) {
  if (!Array.isArray(policies)) throw new TypeError('composeAdmission: policies must be a list of functions');
  const list = Object.freeze(policies.slice());
  list.forEach((p, i) => { if (typeof p !== 'function') throw new TypeError(`composeAdmission: read policy ${i} is not a function`); });
  if (typeof admission !== 'function') throw new TypeError('composeAdmission: an admission (the gate run\'s admitScope) is required');
  if (new Set([...list, admission]).size !== list.length + 1) throw new TypeError('composeAdmission: one check is given twice');
  // `carrier`, the options object the request's call handed the client, is passed to the admission alone (it judges that
  // the ticket rides on it); a policy is shown the request's facts only, a body of bytes as a copy of its own, so nothing a
  // policy keeps or changes reaches the bytes the admission snapshots. The client's bytes mode (`binary`) is the
  // admission's fact: a policy is not shown it.
  return function composedAdmission(scope, facts, carrier) {
    const f = facts || {};
    const headers = f.headers === undefined || f.headers === null ? Object.freeze({}) : headerData(f.headers, 'composeAdmission: a request was not sent: its headers');
    const body = ArrayBuffer.isView(f.body) ? new Uint8Array(f.body.buffer.slice(f.body.byteOffset, f.body.byteOffset + f.body.byteLength)) : f.body;
    const request = Object.freeze({ method: f.method, url: f.url, body, headers });
    for (let i = 0; i < list.length; i += 1) policyAnswered(list[i](scope, request), i);
    const admitted = request.body === f.body && f.binary !== true ? request : Object.freeze({ ...request, body: f.body, ...(f.binary === true ? { binary: true } : {}) });
    return headerData(admission(scope, admitted, carrier), 'composeAdmission: a request was not sent: its admission answered headers that');
  };
}

/** The hooks of `host` (createHttpClient's deps), each read once when the client is made. */
function createSendHooks(host) {
  const sendOnce = typeof host.sendOnce === 'function' ? host.sendOnce : () => false;
  const workflowEffectGate = host.workflowEffectGate && typeof host.workflowEffectGate.screen === 'function' ? host.workflowEffectGate : null;
  const admitScope = host.admitScope;
  // A configured admission that is not one function is refused when the client is made, never ignored: a check its
  // caller meant to run must not be skipped in silence. A list is refused too - its order would be the caller's.
  if (admitScope !== undefined && admitScope !== null && typeof admitScope !== 'function') {
    throw new TypeError('createHttpClient: admitScope must be one function (several checks are composed by composeAdmission)');
  }
  // Looked up only beside an admission: the host object of a client given none is read exactly as it always was.
  const noteIssued = typeof admitScope === 'function' && typeof host.noteIssued === 'function' ? host.noteIssued : null;
  // The one invocation of this client a scope's admission is for: the FIRST to enter the client with it (`enter`, asked before
  // the client reads anything of its caller's). A call of the same client made while that one is still being read - from the
  // url port, a URL's or a body's conversion, any code its reading runs - with the same carrier is refused at the admission,
  // even with identical facts, and never takes the admission of the call the carrier was handed to. Released once that call
  // is judged - its admission answered or refused, after the caller's headers were read and every composed policy asked,
  // since either can run code that re-enters the client - so a later use of the scope is judged by the admission as it
  // always was. Kept only beside an admission.
  // Its refusal carries the gates' own code (engine/context/scope-lineage.js SCOPE_REFUSED), named here rather than required:
  // this module is bundled where the gates are not.
  const entries = typeof admitScope === 'function' ? new WeakMap() : null;
  const judgeAnswer = typeof host.judgeAnswer === 'function' ? host.judgeAnswer : null;
  const judgeFailure = typeof host.judgeFailure === 'function' ? host.judgeFailure : null;
  const judgeUrls = typeof host.judgeUrls === 'function' ? host.judgeUrls : null;
  return Object.freeze({
    /**
     * What the hooks decide for one request (`binary`: sent in the client's bytes mode), in the turn the client asks
     * (nothing here is awaited): `{ scope, admitted,
     * effectSend, once }`. `scope` is the request's explicit scope (engine/context/request-scope.js), when its caller sent
     * it through a scoped client, else null; `admitted` the headers the admission answered (null without one); `effectSend`
     * the workflow gate's send handle (null for every request it lets pass as any other); `once` whether it is sent once.
     * With the explicit gates the caller's headers are read ONCE, by the admission, and the screen is given that answer;
     * without them the caller's headers are read at each look, exactly as they always were.
     */
    decide(method, url, body, options, binary = false, invocation = null) {
      const scope = scopeOf(options);
      const bound = entries !== null && entries.has(scope);
      if (bound && entries.get(scope) !== invocation) throw Object.assign(new Error('a request was not sent: its scope is being sent by another call of this client'), { code: 'gate-scope-refused' });
      // The caller's headers are read here only for an admission: a client given none reads them at each look, as it always did.
      let admitted = null;
      try {
        admitted = admitScope ? admittedHeadersOf(admitScope(scope, { method, url, body, headers: (options && options.headers) || {}, ...(binary === true ? { binary: true } : {}) }, options)) : null;
      } finally {
        if (bound) entries.delete(scope);
      }
      const effectSend = workflowEffectGate ? workflowEffectGate.screen({ method, url, body, headers: admitted || (options && options.headers) || {}, scope }) : null;
      // A grant write the grant boundary checked (its mark, answer-evidence.js grantsOnce) is sent once: what was checked is one
      // dispatch, and no resend, token refresh or wait may send it again.
      const once = sendOnce(method, url, scope) === true || grantsOnce(options) || !!effectSend;
      return { scope, admitted, effectSend, once };
    },
    /**
     * The token of one call of the client, asked first thing in it with the options its caller handed it, and handed back to
     * `decide`: the first call to enter with a scope binds that scope's admission to itself. Null without an admission, or
     * for options that carry no scope.
     */
    enter(options) {
      const scope = entries ? scopeOf(options) : null;
      if (scope === null || typeof scope !== 'object') return null;
      const invocation = Object.freeze({});
      if (!entries.has(scope)) entries.set(scope, invocation);
      return invocation;
    },
    /** Each attempt's bearer, with its request's scope, told to the admission's `noteIssued`; nothing without one. */
    issued(token, scope) {
      if (noteIssued) noteIssued(token, scope);
    },
    /**
     * The client's `get` (`get(url, options)`, the call with its retries), its answer judged by `judgeAnswer` and its failure
     * told to `judgeFailure`; `get` itself when no `judgeAnswer` is injected. `factsOf(url)` reads a URL with the client's url port.
     */
    judgedGet(get, factsOf) {
      if (!judgeAnswer) return get;
      if (judgeUrls) judgeUrls(factsOf);
      return async (url, options) => {
        // Read before the send, from the options the caller sent: the scope the request was admitted with.
        const scope = scopeOf(options);
        const request = { method: 'GET', url, options };
        let response;
        try {
          response = await get(url, options);
        } catch (error) {
          if (judgeFailure) judgeFailure(scope, request, error, { factsOf });
          throw error;
        }
        return judgeAnswer(scope, request, response, { factsOf, nextPage: get });
      };
    },
  });
}

// The effect's marks, joined (engine/context/mark-join.js): a promise to wait for, or null when there is nothing to wait
// for - no effect, or a mark that answered a plain value (every store today), so the send leaves in the turn it always did.
const dispatching = (effectSend) => (effectSend ? joinMarks([() => effectSend.dispatching()]) : null);
const answered = (effectSend, res) => (effectSend ? joinMarks([() => effectSend.answered(res)]) : null);
// The handle's last word, asked synchronously after the joined mark was waited for and right before the request is handed to
// the transport, with nothing awaited in between: a handle whose authority can end while its write waits at the mark (a run's
// own facet, engine/context/run-scope-gates.js liveAtLeave) throws here to leave it unsent, since a check made inside the mark's promise
// still leaves turns before the hand-over in which the operation can end. A handle without one (every ambient handle, every
// engine handle) adds nothing, so the request leaves exactly as it did. Then the request's own scope (`scope`, asked on EVERY
// attempt, a retry's included): a fenced facet whose operation has ended stops it unsent (request-scope.js refuseEnded). A
// request with no scope, or none of whose facets is fenced, leaves as it always did.
const leaving = (effectSend, scope = null) => { if (effectSend && typeof effectSend.leaving === 'function') effectSend.leaving(); refuseEnded(scope); };

// A request is refused unsent when the caller names one header in two casings with two values (`If-Match: W/"1"` and `if-match: *`).
// HTTP header names are case-insensitive (RFC 9110 section 5.1, https://www.rfc-editor.org/rfc/rfc9110#section-5.1) and the socket keeps
// ONE value for them - Node's `setHeader` keeps the last - so that PATCH reaches the service as an unconditional write, while every
// check that reads the first spelling (http-client.js's conditional test, a workflow effect's precondition) saw the guarded one. Spellings
// that agree leave as they were given (the ambient route sends the caller's headers as given; an admission already folds them into
// one key). The headers the client sets itself are not judged: a caller's own `accept` or `content-type` replaces the default, as before.
// http-client.js calls it on each attempt's built headers object: that object is read, never the caller's again, so a caller's header getter runs no more often than it did.
const CLIENT_HEADERS = new Set(['authorization', 'accept', 'odata-maxversion', 'odata-version', 'content-type', 'content-length']);
function refuseDisagreeingSpellings(headers) {
  const seen = new Map();
  for (const name of Object.keys(headers)) {
    const key = name.toLowerCase();
    if (CLIENT_HEADERS.has(key)) continue;
    const value = JSON.stringify(headers[name]);
    if (seen.has(key) && seen.get(key) !== value) throw Object.assign(new Error(`a request was not sent: it names the header ${name} more than once, in different casings with different values, and only one of them would leave`), { code: 'header-repeated' });
    seen.set(key, value);
  }
}

// The receipt of ONE physical dispatch, for a caller that must know what its own call of the client did (engine/transport/sdk-session.js
// ownTransport hands one with each change set; dataverse-requests.js reads it). A function under this registered symbol, an own ENUMERABLE data
// property of the options - as WRITE_ONCE is (answer-evidence.js), so the layers that hand on a spread copy keep it - is told, once, when the
// call settles, what the client itself saw of it: `{ kind: 'answer', answer, res, history }` (the value the call answered, the port's answer it
// was made of, and the client's account of its sends), `{ kind: 'unsent' | 'unauthorized', history }` for a call that failed on a send proved
// never dispatched, or on a 401 whose fresh credential could not be had (refused before it ran, and not sent again), else `{ kind: 'unproved' }`
// or `{ kind: 'thrown' }`. The session hands a receipt only inside a stock apply composition (write-outcome.js), where every layer between it
// and this client is the plugin's own: a caller's client could hand the receipt on for one of its sends and not another, or tell it itself.
// The key is an unregistered symbol the session takes from here, so no caller's code can spell it. Options without a receipt: `send` runs as
// it always did, with nothing added.
const DISPATCH_RECEIPT = Symbol('dispatch receipt');
function told(options, send) {
  let receipt = null;
  try {
    const own = options !== null && typeof options === 'object' ? Object.getOwnPropertyDescriptor(options, DISPATCH_RECEIPT) : undefined;
    receipt = own && typeof own.value === 'function' ? own.value : null;
  } catch { receipt = null; }
  if (receipt === null) return send(null);
  let fact = null;
  const out = send((f) => { fact = f; });
  const say = (said) => { try { receipt(Object.freeze(said)); } catch { /* the receipt is the caller's: its failure changes no send */ } };
  out.then((answer) => say(fact && fact.res ? { kind: 'answer', answer, res: fact.res, history: fact.history } : { kind: 'unproved' }),
    () => say(fact && !fact.res ? { kind: fact.kind, history: fact.history } : { kind: 'thrown' }));
  return out;
}

module.exports = { createSendHooks, composeAdmission, dispatching, leaving, answered, refuseDisagreeingSpellings, DISPATCH_RECEIPT, told };
