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
const { grantsOnce, markRawPostCapture, stampRetryAfter, answerRetryAfter, RAW_REQUEST } = require('./answer-evidence.js');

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

// The class of an unsuccessful answer to a GOVERNED publish (transport/governed-answer.js), asked by the client before it decides whether
// to send it again (http-client.js `classed`): the session hands, with each write it watches (sdk-session.js `guarded`), a callback under
// this unregistered symbol, an own enumerable data property of the options marked in place - as WRITE_ONCE is (answer-evidence.js), so
// the request scope and ticket stamped on that same object are kept, and a layer that hands on a spread copy keeps the callback. The
// callback loads the classifier when it is first asked, so this file loads nothing for it and a publish answered 2xx loads nothing new.
// Null for options without one - every request but a governed publish - and the client's own publish rule decides, as it always did. A
// callback that throws, or answers nothing a class, is the unknown answer's class: what the client cannot read proves nothing.
const GOVERNED_ANSWER = Symbol('governed publish answer');
function answerClass(options, res, history, now) {
  let rule = null;
  try {
    const own = options !== null && typeof options === 'object' ? Object.getOwnPropertyDescriptor(options, GOVERNED_ANSWER) : undefined;
    rule = own && typeof own.value === 'function' ? own.value : null;
  } catch { rule = null; }
  if (rule === null) return null;
  try { const classed = rule(res, history, now); return typeof classed === 'string' ? classed : 'unknown'; } catch { return 'unknown'; }
}

// Every Retry-After line of a governed publish's 429, as the socket read it. The classifier holds a service protection refusal to ONE valid
// delay, and the header view a caller is handed merges two lines into the first (Node keeps the first Retry-After of two, lib/_http_incoming.js
// matchKnownFields), so it cannot see a second one that disagrees. `governCapture` marks a governed publish's attempt headers (http-client.js,
// on each attempt's fresh object) with this capture, privately (answer-evidence.js markRawPostCapture), and both Node adapters stamp the 429's
// lines on the answer (answer-evidence.js stampRetryAfter): engine/transport/legacy-request.js from its port's outcome, which reads every line,
// and scripts/host/dataverse-auth.js makeRequest through `open` / `finish` below. Those two do what host/raw-post-send.js RETRY_AFTER_CAPTURE
// does for a raw `dataverse.request` POST - read the reply with no line limit, and hand back the 1000-line view Node keeps by default
// (`maxHeadersCount << 1` raw entries) - written here rather than shared because that route loads raw-post-send.js and not this file, and this
// route the reverse: sharing would load a module on one of them. A reply read WITH the limit (a Node without the internal merge) that filled
// it may have lost a line, so its stamp carries one more, invalid, and proves no delay. A non-429 answer is handed back exactly as it was.
const unlimitedLines = (http) => typeof http.IncomingMessage.prototype._addHeaderLines === 'function';
const GOVERNED_CAPTURE = Object.freeze({
  open(req, http) { if (unlimitedLines(http)) req.maxHeadersCount = 0; },
  finish(result, res, includeHeaders, http) {
    const lines = res.rawHeaders;
    if (includeHeaders) {
      if (lines.length <= 2000 || !unlimitedLines(http)) result.headers = res.headers;
      else { const view = new http.IncomingMessage(null); view._addHeaderLines(lines, 2000); result.headers = view.headers; }
    }
    if (res.statusCode !== 429) return;
    const values = [];
    for (let i = 0; i + 1 < lines.length; i += 2) if (/^retry-after$/i.test(lines[i])) values.push(lines[i + 1]);
    stampRetryAfter(result, lines.length >= 2000 && !unlimitedLines(http) ? [...values, ''] : values);
  },
});
// One handoff of a governed publish to the client is ONE record (`dispatchRecord`), linked privately to the fresh classifier callback the
// session made for it (role 'rule') and to the options object it was handed with (role 'carrier'), by a private class field stamped on each,
// never a property (context/request-scope.js has the idiom and why): reflection, a spread, JSON and inspection see nothing, a copy carries
// nothing, and the module keeps no table (the engine's no-module-state rule). A private field installed twice throws (measured on Node 20, 22
// and 26, on ordinary, frozen and Proxy objects and frozen functions), so a value is linked once, after a check; a second registration or a
// conflicting binding breaks the record it meets instead. A link of the other role is no match. The owner settlement is held the same way.
class Stamp { constructor(target) { return target; } }
const linkable = (target) => target !== null && (typeof target === 'object' || typeof target === 'function');
class DispatchLink extends Stamp { // callback or options object -> frozen { role, record }
  #link; constructor(target, role, record) { super(target); this.#link = Object.freeze({ role, record }); }
  static linked(target) { return linkable(target) && #link in target; }
  static read(target, role) { return DispatchLink.linked(target) && target.#link.role === role ? target.#link.record : null; }
}
class OwnerSettlement extends Stamp { // invocation owner -> { proof, reused }, invalidated in place when settled again
  #box; constructor(target, proof) { super(target); this.#box = { proof, reused: false }; }
  static box(target) { return linkable(target) && #box in target ? target.#box : null; }
}
const dispatchRecord = (rule, sole, broken) => ({ rule, sole, armed: false, live: false, told: false, entered: false, broken, rejection: undefined, carrier: null, captureCarrier: null, attempts: 0, open: false, verdict: null });

// The attempts of the ONE governed publish a session watches alone (sdk-session.js `govern`; its record is `sole`): `governCapture` starts a
// numbered attempt each time the client is about to send it (http-client.js, before its one `request()` of each attempt), and the callback
// closes it (`closeAttempt`) when the classifier rules that attempt's answer. The options object the first attempt went out with is bound to
// the record (`captureCarrier`: a forwarding copy holding the callback binds as that carrier), and every later entry with those options first
// clears the ruling, before the callback is looked up again: a later attempt whose callback is lost, changed or unreadable leaves no earlier
// ruling standing. A start while one is still open, a second carrier, a different callback on the bound one or a ruling with no start breaks
// the record for good, and a broken record proves nothing (`attemptProved`). No property is read or written beyond the lookup the capture
// always made. A callback that is no function, or is linked already, is given a broken record no link reaches.
function governedAttempts(rule) {
  if (typeof rule === 'function' && !DispatchLink.linked(rule)) { const record = dispatchRecord(rule, true, false); new DispatchLink(rule, 'rule', record); return record; }
  const prior = DispatchLink.read(rule, 'rule');
  if (prior !== null) prior.broken = true;
  return dispatchRecord(null, false, true);
}
// Every entry marks the handoff it meets entered, by its carrier and by its callback, so neither can show afterwards that it was never sent;
// the headers are captured whenever a callback is found, eligible evidence or not.
function governCapture(options, headers) {
  const carrier = options !== null && typeof options === 'object' ? options : null;
  const held = DispatchLink.read(carrier, 'carrier');
  if (held !== null) { held.entered = true; if (held.captureCarrier === carrier) held.verdict = null; }
  let own;
  try { own = carrier !== null ? Object.getOwnPropertyDescriptor(carrier, GOVERNED_ANSWER) : undefined; } catch { own = undefined; }
  const rule = own && typeof own.value === 'function' ? own.value : null;
  const record = DispatchLink.read(rule, 'rule');
  if (record !== null) record.entered = true;
  if (record !== null && record.sole === true) {
    if (record.open || (DispatchLink.linked(carrier) && held !== record)) record.broken = true;
    else if (record.captureCarrier === null) { if (held === null) new DispatchLink(carrier, 'carrier', record); record.captureCarrier = carrier; }
    else if (record.captureCarrier !== carrier) record.broken = true;
    if (!record.broken) { record.attempts += 1; record.open = true; }
  }
  if (held !== null && held !== record && held.captureCarrier === carrier) held.broken = true;
  if (rule !== null) markRawPostCapture(headers, GOVERNED_CAPTURE);
}
// What the classifier ruled of the open attempt's answer, read from own data properties only (no getter runs): its status, whether the
// answer came whole (no `error`, no `incompleteResponse` - an accessor counts as one), the class, and the client's account of its sends.
const ownData = (object, key) => {
  const d = object !== null && typeof object === 'object' ? Object.getOwnPropertyDescriptor(object, key) : undefined;
  return d && 'value' in d ? { value: d.value } : d ? { accessor: true } : undefined;
};
function closeAttempt(rule, res, history, classed) {
  const record = DispatchLink.read(rule, 'rule');
  if (record === null || record.sole !== true) return;
  if (!record.open) { record.broken = true; return; }
  record.open = false;
  try {
    const flag = (key) => { const d = ownData(res, key); return d !== undefined && (d.accessor === true || Boolean(d.value)); };
    const value = (object, key) => { const d = ownData(object, key); return d && !d.accessor ? d.value : undefined; };
    record.verdict = { status: value(res, 'statusCode'), whole: res !== null && typeof res === 'object' && !flag('error') && !flag('incompleteResponse'),
      classed, sends: value(history, 'sends'), earlierAmbiguous: value(history, 'earlierAmbiguous'), attempt: record.attempts };
  } catch { record.broken = true; }
}
// Whether a sole publish's own record closed its LATEST attempt as a whole, definitive 401 after no send in doubt, and every send the client
// counted was one the record saw start. Never throws: anything else - a handoff watched with others included - is false.
function attemptProved(record) {
  try {
    if (record === null || typeof record !== 'object' || record.sole !== true || DispatchLink.read(record.rule, 'rule') !== record || record.broken || record.open) return false;
    const { verdict, attempts } = record;
    return verdict !== null && typeof verdict === 'object' && verdict.status === 401 && verdict.whole === true && verdict.classed === 'definitive'
      && verdict.earlierAmbiguous === false && Number.isInteger(attempts) && attempts >= 1 && verdict.sends === attempts && verdict.attempt === attempts;
  } catch { return false; }
}

// The refusal a governed publish was settled with, kept for the ONE invocation that made it, by its owner: the recorder's tap a witnessed
// publish was made with, or the `send` a raw publish ran (sdk-session.js `done`), frozen or not. Nothing is put on the failure: an error can be
// frozen, a primitive, or shared with another call, and a mark on it would show to its inspection. An owner settled twice proves nothing
// again, a first null proof included. `refusedFor` vouches only for the very failure the call settled with, or a failed entry of its result
// whose error is the rejection itself or the transport's wrapper of it (dataverse-shim.js: a status-0 error whose own `cause` is the rejection); some SDKs call that entry `unknown`.
function ownRefusal(owner, proof) {
  const box = OwnerSettlement.box(owner);
  if (box !== null) { box.proof = null; box.reused = true; } else if (linkable(owner)) new OwnerSettlement(owner, proof);
}
const receiptOf = (owner) => { const box = OwnerSettlement.box(owner);
  return box !== null && !box.reused && box.proof !== null && typeof box.proof === 'object' ? box.proof : null; };
function refusedFor(owner, failure) {
  const proof = receiptOf(owner);
  return proof !== null && !Array.isArray(proof.unsent) && settledWith(proof, failure, proof.rejection);
}
// Whether `failure` is what the invocation settled with when every write it observed was handed to the client and never sent (`unsentAccount`),
// and it carries exactly ONE of those writes' own credential failures: never a 401, a success or a grant to send again - only "not left open".
function notDispatchedFor(owner, failure) {
  const proof = receiptOf(owner);
  return proof !== null && Array.isArray(proof.unsent) && proof.unsent.filter((rejection) => settledWith(proof, failure, rejection)).length === 1;
}
function settledWith(proof, failure, rejection) {
  try {
    const value = (object, key) => { const d = ownData(object, key); return d && !d.accessor ? d : undefined; };
    const { outcome, failed } = proof;
    const carries = (x) => x !== null && typeof x === 'object' && (x === rejection
      || (value(x, 'cause') !== undefined && Object.is(value(x, 'cause').value, rejection) && value(x, 'statusCode')?.value === 0));
    if (failed) return failure === outcome && carries(failure);
    if (failure === outcome && carries(value(outcome, 'thrown')?.value)) return true;
    return [].concat(outcome).some((entry) => { const publish = value(entry, 'publish')?.value;
      return ['failed', 'unknown'].includes(value(publish, 'kind')?.value) && value(publish, 'error')?.value === failure && carries(failure); });
  } catch { return false; }
}

// A governed publish handed to the client and never sent, because its FIRST credential could not be had (http-client.js: `ensureToken`
// threw on the first attempt, before the attempt's capture, `leaving` or `request` - nothing is awaited before it). The session arms the
// handoff's record ONCE for each watched `post` whose callback it installed on that exact options object (sdk-session.js `govern`): the sole
// publish's own record, or one made here, which counts no attempt, for a post watched with others. It is live only for the synchronous
// handoff (`value.apply`) and closes for good when the handoff returns; the carrier keeps its link, so it is never armed again. The client
// tells the carrier on that one exception edge (`firstTokenFailed`), with the very value it rethrows; a capture of the carrier - or of a copy
// holding the same callback - at any time marks it entered, and nothing entered, broken, told twice, foreign or untold proves anything. Each
// watch keeps one position per write it observed (`seatWrite`); only an account whose every position is a told, unentered record shows that
// no write of that invocation left (`unsentAccount`), and only for the failure that carries exactly one of those rejections (`notDispatchedFor`).
const UNPROVED = Object.freeze({});
function armPreflight(carrier, rule, installed) {
  const unproved = dispatchRecord(null, false, true);
  if (carrier === null || typeof carrier !== 'object') return unproved;
  if (DispatchLink.linked(carrier)) { const prior = DispatchLink.read(carrier, 'carrier'); if (prior !== null && prior.live) prior.broken = true; return unproved; }
  if (installed !== true || typeof rule !== 'function') return unproved;
  let record = DispatchLink.read(rule, 'rule');
  if (record === null) { if (DispatchLink.linked(rule)) return unproved; new DispatchLink(rule, 'rule', record = dispatchRecord(rule, false, false)); }
  else if (record.armed || record.attempts !== 0 || record.open || record.entered || record.broken || record.captureCarrier !== null) { if (record.live) record.broken = true; return unproved; }
  new DispatchLink(carrier, 'carrier', record);
  return Object.assign(record, { armed: true, live: true, carrier });
}
// Closes the notice window only: the callback and the bound capture carrier stay, for the attempts that follow.
function disarmPreflight(slot) {
  if (slot !== null && typeof slot === 'object' && slot.live === true) { slot.live = false; slot.carrier = null; }
}
// Told by the client on the exception edge alone; it never throws, so the client rethrows its own failure unchanged. A carrier that is not
// the live armed one - closed, or bound by a capture only - is left as it is, and so is a handoff already entered: it can no longer show it
// was never sent, and its attempts are accounted on their own. The descriptor lookup can run a proxy's code, so the record is read again after it.
function firstTokenFailed(carrier, rejection) {
  let record = null;
  try {
    record = DispatchLink.read(carrier, 'carrier');
    if (record === null || !record.live || record.carrier !== carrier || record.entered) return;
    const own = Object.getOwnPropertyDescriptor(carrier, GOVERNED_ANSWER);
    if (!record.live || record.carrier !== carrier || !own || !('value' in own) || own.value !== record.rule || record.told || record.entered || record.broken) { record.broken = true; return; }
    Object.assign(record, { told: true, rejection });
  } catch { if (record !== null) record.broken = true; }
}
function seatWrite(watches) {
  const seats = [];
  for (const watch of watches) { watch.observed += 1; seats.push([watch, watch.slots.push(UNPROVED) - 1]); }
  return seats;
}
function fillSeats(seats, slot) {
  if (slot !== null && typeof slot === 'object') for (const [watch, at] of seats) watch.slots[at] = slot;
  return slot;
}
function unsentAccount(watch, outcome, failed) {
  const { observed, slots } = watch;
  if (!Number.isInteger(observed) || observed < 1 || !Array.isArray(slots) || slots.length !== observed) return null;
  const seen = new Set();
  for (let i = 0; i < observed; i += 1) {
    const slot = slots[i];
    if (slot === null || typeof slot !== 'object' || seen.has(slot) || DispatchLink.read(slot.rule, 'rule') !== slot
      || !slot.armed || !slot.told || slot.live || slot.entered || slot.broken) return null;
    seen.add(slot);
  }
  return { unsent: slots.map((slot) => slot.rejection), outcome, failed };
}
// The answer whose delay the client waits by, once the classifier has proved it: a delay stamped as the reply's one Retry-After line but
// past the view the caller is handed (a reply of more than 1000 header lines) is put in that view's place, so the wait is the one proved. So is an obsolete date's, in whole seconds from `now()`, by the parser that proved it: the host's reader, every other request's, takes asctime as local time.
function dueOf(res, now) {
  const stamped = answerRetryAfter(res), headers = res.headers !== null && typeof res.headers === 'object' ? res.headers : {};
  const name = Object.keys(headers).find((key) => key.toLowerCase() === 'retry-after');
  const due = name !== undefined ? String([].concat(headers[name])[0]).trim() : stamped !== null && stamped.length === 1 ? stamped[0] : null, ms = due === null ? null : RAW_REQUEST.obsoleteDateWait(due, now);
  return due === null || (name !== undefined && ms === null) ? res : { ...res, headers: { ...headers, [name || 'retry-after']: ms === null ? due : String(Math.ceil(ms / 1000)) } };
}

// What the session knows of a governed publish that failed, whatever its answer's body was (sdk-session.js `settled`): a non-enumerable
// property under this unregistered symbol on the failure the publish was handed back with, read by the classifier (governed-answer.js classOf).
const GOVERNED_EVIDENCE = Symbol('governed publish evidence');

// Whose publish a `post` is, told by the session's own transport of that one publish to the session's client (sdk-session.js): an own enumerable
// property under this unregistered symbol of a fresh copy of the options the SDK sends it with - as DISPATCH_RECEIPT is - so the engine's views
// between the two, which hand on a spread copy, keep it, and a post of any other call never has it.
const PUBLISH_CALL = Symbol('the publish a post belongs to');
// `view(wrap)` makes the SDK's view; while it does, the SDK's check of what `wrap` made is answered without reading the transport beneath.
function viewOfCall(view, call) {
  let live = false;
  const made = view((transport) => { const own = new Proxy({}, { has: (_, key) => live && Reflect.has(transport, key), get(_, key) {
    if (!live) return ['get', 'post', 'patch', 'delete'].includes(key) ? (...args) => own[key](...args) : undefined;
    const value = Reflect.get(transport, key, transport);
    return typeof value !== 'function' ? value : (...args) => { if (key === 'post') args[2] = { ...args[2], [PUBLISH_CALL]: call }; return value.apply(transport, args); };
  } }); return own; });
  live = true; return made;
}
const publishCallOf = (options) => (options !== null && typeof options === 'object' ? Object.getOwnPropertyDescriptor(options, PUBLISH_CALL) || {} : {}).value;
// The options object a governed publish is marked on: never the caller's, who may send another request with it. One a view stamped with its scope
// is that view's own fresh object, and its ticket is admitted on no other, so it is taken as it is; any other is copied, its properties unread.
function governedOptions(given) {
  if (given === undefined) return {};
  if (given === null || typeof given !== 'object') return given;
  const options = scopeOf(given) !== null ? given : Object.create(Object.getPrototypeOf(given), Object.getOwnPropertyDescriptors(given));
  Reflect.deleteProperty(options, PUBLISH_CALL);
  return options;
}

// What one send leaves in doubt when its answer does not say whether it ran (`leaves`), and what an earlier one must have left for this one to
// be doubted (`meets`): keys of the client's ledger (http-client.js `ambiguousSends`). A request is its verb and URL. A publish is what it
// publishes - every publish has one URL, and a lost publish of one table says nothing of another's - read from its body (`published`, the text
// sent, null for none; undefined for any other request), each target by its kind and name:
//   { "ParameterXml": "<importexportxml><entities><entity>contoso_task</entity></entities><appmodules><appmodule>{GUID}</appmodule></appmodules></importexportxml>" }
//   -> 'publish entity contoso_task', 'publish appmodule guid'
// so a publish is doubted when any target of it is. One not made of these groups of plainly written names alone (PublishAllXml by the request's `path`, whatever its body holds, no body, another element, an attribute, a target with no name, `&#116;` for a `t`) publishes everything: it is doubted by any publish left in doubt, and leaves every later one in doubt.
const PUBLISH_TARGETS = ' entities>entity appmodules>appmodule dashboards>dashboard webresources>webresource uxagentprojects>uxagentproject optionsets>optionset sitemaps>sitemap ';
function sendKeys(method, url, published, path) {
  if (published === undefined) { const key = `${method} ${url}`; return { meets: [key], leaves: [key] }; }
  const names = []; let xml = null; if (!/\/(?:Microsoft\.Dynamics\.CRM\.)?PublishAllXml$/i.test(path)) try { xml = /^\s*<importexportxml>([^]*)<\/importexportxml>\s*$/.exec(JSON.parse(published).ParameterXml); } catch { xml = null; }
  const rest = xml && xml[1].replace(/<([a-z]+)>\s*((?:<([a-z]+)>\s*[\w{}-]+\s*<\/\3>\s*)*)<\/\1>/g, (whole, group, items) => {
    const own = [...items.matchAll(/<([a-z]+)>\s*([\w{}-]+)/g)]; if (!PUBLISH_TARGETS.includes(` ${group}>`) || own.some(([, kind]) => !PUBLISH_TARGETS.includes(` ${group}>${kind} `))) return whole;
    names.push(...own.map(([, kind, name]) => `publish ${kind} ${name.replace(/[{}]/g, '')}`.toLowerCase())); return ''; }).trim();
  return rest === '' && names.length ? { meets: ['publish *', ...names], leaves: ['publish', ...names] } : { meets: ['publish'], leaves: ['publish', 'publish *'] };
}

// The codes that say the CUSTOMIZATION LOCK is held - another solution import or removal, another publish, another entity customization - and
// not that SQL or a single record was busy (the build's retry policy, retry-policy.js, and the governed publish's classifier, governed-answer.js,
// both read them; they live here, beside the classifier's callback, so that the classifier loads nothing the client has not). Each is documented at
//   https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const CUSTOMIZATION_LOCK_CODES = Object.freeze(new Set([
  '0x80071151', // SolutionConcurrencyFailure - measured live as the answer to a publish the lock refused
  '0x80090412', // EntityCustomizationLockException
  '0x8004f061', '0x8004f062', '0x8004f063', '0x8004f064', '0x8004f067', // CustomizationLockEx_*
  '0x8004f077', // RACCannotAcquireCustomizationLock
]));

module.exports = { createSendHooks, composeAdmission, dispatching, leaving, answered, refuseDisagreeingSpellings, DISPATCH_RECEIPT, told, GOVERNED_ANSWER, answerClass, governCapture, governedAttempts, closeAttempt, attemptProved, ownRefusal, refusedFor, notDispatchedFor, armPreflight, disarmPreflight, firstTokenFailed, seatWrite, fillSeats, unsentAccount, dueOf, viewOfCall, publishCallOf, governedOptions, sendKeys, GOVERNED_EVIDENCE, CUSTOMIZATION_LOCK_CODES };
