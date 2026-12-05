'use strict';
// THE REQUEST PORT OF A v1-SHAPED SDK OVER THE v2 SDK (engine/transport/sdk-facade.js), and the pieces of the raw `dataverse`
// client it shares with it: the URL builder, the same-origin check of a next-page link and the refusal of a missing verb.
// Engine rules: no Node API and no module state; the v2 bundle, the URL parser and the transport wording are injected.
const { transferRequestScope } = require('../context/request-scope.js');

const API_PATH = 'api/data/v9.0';
const HTTP_VERBS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const OPTIONS_AT = Object.freeze({ get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 });
// The raw client's refusal of a next-page link that leaves the instance, in its own words (the SDK's own check refuses more, in
// other words: a link with credentials or a port). Shared by the raw client and the request port, so a caller that moved from one
// to the other is refused exactly as it was.
function sameOriginCheck(core, parseUrl, instanceUrl) {
  return (absoluteUrl) => {
    let target;
    let base;
    try {
      target = parseUrl(absoluteUrl);
      base = parseUrl(instanceUrl);
    } catch {
      throw new core.InvalidArgumentError(`Refusing to follow a malformed absolute URL: '${absoluteUrl}'`);
    }
    if (target.protocol !== base.protocol || target.host !== base.host) {
      throw new core.InvalidArgumentError(`Refusing to follow a cross-origin link ('${target.origin}' is not the configured instance '${base.origin}'); server-driven pagination must stay on-instance.`);
    }
  };
}
const missingVerb = (core) => (method, why) => new core.InvalidArgumentError(`The injected HttpClient does not implement ${method}(), required ${why}`);
const rawApiUrl = (instanceUrl) => (relativePath) => `${instanceUrl.replace(/\/+$/, '')}/${API_PATH}${relativePath.startsWith('/') ? relativePath : `/${relativePath}`}`;

// THE REQUEST PORT: what the engine's request seam (engine/transport/dataverse-requests.js) sends the raw client's requests through
// once they are the SDK's own request call (`sendRequest`). It rides on every facade and view under the registered key below.
//
// Its connection is the facade's OWN, made on first use and kept for the facade's life: a v2 connection over the very transport the
// raw client sends through (`httpClient`: the guarded host client, or a view's wrapped one), worded as the raw client words a transport
// failure, without a re-send of its own (`deadlockResend: false`, as the session's), and with the solution as a view of it. It is NOT
// the session's connection (`over`), whose transport would change the wire: it marks every write send-once (push-result.js
// sendsWritesOnce, so the host's client would stop re-sending a write on a transient 5xx), memoises each table's collection-name read,
// and tells the session's owner of every write and publication (its caches would drop and read again).
// A client with a call entry (a gate run's, `callEntryOf`) is opened at that entry inside each transport call, as the raw client's
// gated members open it: the door's `send` runs the client's verb, `close` ends it, `refuse(url)` answers a refused call.
// `kept` is the raw client itself, for the calls the SDK's request call does not make as it made them (a next-page link, a $batch
// change set's own bytes, a binary PATCH) and for a request the request call refuses before sending it.
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');
// `worded(client)` is the facade's wordedClient over the SDK bundle.
//
// A request the SDK's request call REFUSES before it reaches the transport (its own validation of a path, a header or a body,
// stricter than the raw client's) is sent by the raw client instead, as the raw client sent it before there was a request call:
// the request call is a new way to send the same requests, never a new rule about which ones are sent. Whether a request reached
// the transport is known by construction, not by reading the SDK's rules or its error: the request call hands a request to its
// transport synchronously, inside the call (no view of this connection has a `beforeSend`, the one await before a send), so the
// port's own transport (`noting`, below) marks the call that is open while it is handed one. A call that returns unmarked was
// refused before sending and can never send later; a marked one has reached the transport, and whatever it answers — a failure
// included — is its answer, never sent again. So a request is sent once: by the request call, or else by the raw client.
function createRequestPort(core, { instanceUrl, httpClient, solutionUniqueName, readConcurrency, callEntryOf, kept, worded }) {
  let base;
  let solutionView;
  let remembered;
  // The request call that is being made now, between its start and its return (synchronous; null between calls).
  let open = null;
  const connection = () => {
    if (base === undefined) {
      const entry = callEntryOf ? callEntryOf(httpClient) : undefined;
      const transport = worded(entry !== undefined ? gatedTransport(entry, httpClient) : httpClient);
      base = core.createDataverseConnection({ instanceUrl, httpClient: noting(transport, () => { if (open !== null) open.reached = true; }), deadlockResend: false, readConcurrency });
    }
    return base;
  };
  const raw = (withSolution) => (withSolution ? kept : kept.withoutSolution());
  // `request` is what the request call sends on `target`; `verb` and `args` are the raw client's member and the caller's own
  // arguments, for the raw client to send them as it did if the request call refuses the request before sending it.
  const send = (target, request, withSolution, verb, args) => {
    const call = { reached: false };
    const outer = open;
    open = call;
    let answer;
    let threw = false;
    let error;
    try {
      answer = core.sendRequest(target, request);
    } catch (err) {
      threw = true;
      error = err;
    } finally {
      open = outer;
    }
    if (call.reached) {
      if (threw) throw error;
      return answer;
    }
    // Refused before sending: its rejection is not the caller's answer (the raw client's is), so it is observed here, not left
    // unhandled.
    if (!threw && answer !== null && typeof answer === 'object' && typeof answer.then === 'function') answer.then(undefined, () => undefined);
    const client = raw(withSolution);
    return client[verb](...args);
  };
  const view = (withSolution) => {
    if (!withSolution || !solutionUniqueName) return connection();
    if (solutionView === undefined) solutionView = core.withSolution(connection(), solutionUniqueName);
    return solutionView;
  };
  return Object.freeze({
    instanceUrl, solutionUniqueName, readConcurrency, httpClient, kept,
    apiUrl: rawApiUrl(instanceUrl),
    view,
    // The engine's request client of this facade, made once by the seam: one object per facade, as its raw client was, so a
    // reader that keys what it proved on the client's identity finds it again.
    remember: (make) => (remembered === undefined ? (remembered = make()) : remembered),
    send,
    withTransport: core.withTransport,
    carry: carrying,
    // The calls the raw client keeps (the solution-less view of it for a client without the solution): a $batch change set (the
    // SDK writes its own boundary and parts), a binary PATCH (the request call takes a JSON body only) and a next-page link the
    // service handed back (`getAbsolute`: the raw client's own same-origin check and words, and the link sent as written — a
    // default port written out, a fragment, a trailing space, a path outside the Web API root — where the request call checks a
    // link more strictly). They are made here, by the port the facade attaches, and not in the seam: a read-only operation's static
    // send walk (scripts/tests/teardown-plan-read-inventory.test.js) follows the seam, and a send of a value it cannot trace, or a
    // write, that it reaches there fails it.
    keptCalls: (withSolution) => Object.freeze({
      getAbsolute: (...args) => raw(withSolution).getAbsolute(...args),
      postBatch: (...args) => raw(withSolution).postBatch(...args),
      patchRaw: (...args) => raw(withSolution).patchRaw(...args),
    }),
  });
}

// The port's connection's transport: each verb of `transport`, read when the SDK reads it (an optional verb the transport lacks
// stays absent), that calls `reached()` as the SDK hands it a request and then hands the request on unchanged, with `transport`
// as its receiver.
function noting(transport, reached) {
  const out = {};
  for (const verb of HTTP_VERBS) {
    Object.defineProperty(out, verb, {
      get: () => {
        const fn = transport[verb];
        return typeof fn !== 'function' ? fn : (...args) => {
          reached();
          return Reflect.apply(fn, transport, args);
        };
      },
      enumerable: true,
    });
  }
  return out;
}

// A transport that hands each verb the caller's options under the SDK's (its headers over the caller's), in the caller's scope: the
// SDK's request call copies a request's options, and a request scope (engine/context/request-scope.js) rides on the caller's object.
function carrying(transport, options) {
  const out = {};
  for (const [verb, at] of Object.entries(OPTIONS_AT)) {
    if (typeof transport[verb] !== 'function') continue;
    out[verb] = (...args) => {
      args[at] = transferRequestScope(options, { ...options, ...args[at] });
      return transport[verb](...args);
    };
  }
  return out;
}

// The host client's verbs, each opened at a call entry (see gatedMembers in engine/transport/sdk-facade.js for the door's contract). An optional verb the client
// lacks stays absent, read when the SDK reads it.
function gatedTransport(entry, httpClient) {
  const gated = {};
  for (const verb of HTTP_VERBS) {
    const through = (url, ...rest) => {
      const door = entry !== null && typeof entry === 'object' && typeof entry.open === 'function' ? entry.open(verb) : null;
      if (!door || typeof door.send !== 'function' || typeof door.close !== 'function') {
        return door && typeof door.refuse === 'function'
          ? door.refuse(url)
          : Promise.reject(Object.assign(new Error(`a ${verb.toUpperCase()} was not sent: its client's call entry opened no call`), { code: 'gate-scope-refused' }));
      }
      try {
        return door.send(() => httpClient[verb](url, ...rest));
      } finally {
        door.close();
      }
    };
    Object.defineProperty(gated, verb, { get: () => (typeof httpClient[verb] === 'function' ? through : undefined), enumerable: true });
  }
  return gated;
}

module.exports = { REQUEST_PORT, createRequestPort, sameOriginCheck, missingVerb, rawApiUrl, HTTP_VERBS };
