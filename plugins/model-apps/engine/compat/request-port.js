'use strict';
// THE REQUEST PORT OF A v1-SHAPED SDK OVER THE v2 SDK (engine/compat/sdk-v1-over-v2.js), and the pieces of the raw `dataverse`
// client it shares with it: the URL builder, the same-origin check of a next-page link and the refusal of a missing verb.
// Engine rules: no Node API and no module state; the v2 bundle, the URL parser and the transport wording are injected.
const { transferRequestScope } = require('../context/request-scope.js');

const API_PATH = 'api/data/v9.0';
const HTTP_VERBS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const OPTIONS_AT = Object.freeze({ get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 });
// The raw client's refusal of a next-page link that leaves the instance, in its own words (the SDK's own check refuses more, in
// other words: a link with credentials or a port). Shared by the raw client and the request port, so a caller that moved from one
// to the other is refused exactly as it was.
function sameOriginCheck(v2, parseUrl, instanceUrl) {
  return (absoluteUrl) => {
    let target;
    let base;
    try {
      target = parseUrl(absoluteUrl);
      base = parseUrl(instanceUrl);
    } catch {
      throw new v2.InvalidArgumentError(`Refusing to follow a malformed absolute URL: '${absoluteUrl}'`);
    }
    if (target.protocol !== base.protocol || target.host !== base.host) {
      throw new v2.InvalidArgumentError(`Refusing to follow a cross-origin link ('${target.origin}' is not the configured instance '${base.origin}'); server-driven pagination must stay on-instance.`);
    }
  };
}
const missingVerb = (v2) => (method, why) => new v2.InvalidArgumentError(`The injected HttpClient does not implement ${method}(), required ${why}`);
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
// `kept` is the raw client itself, for the calls the SDK's request call cannot carry (a $batch change set's own bytes, a binary PATCH).
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');
// `worded(client)` is the compat entry's v1WordedClient over the v2 bundle.
function createRequestPort(v2, { instanceUrl, httpClient, solutionUniqueName, readConcurrency, parseUrl, callEntryOf, kept, worded }) {
  let base;
  let solutionView;
  let remembered;
  const connection = () => {
    if (base === undefined) {
      const entry = callEntryOf ? callEntryOf(httpClient) : undefined;
      const transport = worded(entry !== undefined ? gatedTransport(entry, httpClient) : httpClient);
      base = v2.createDataverseConnection({ instanceUrl, httpClient: transport, deadlockResend: false, readConcurrency });
    }
    return base;
  };
  const view = (withSolution) => {
    if (!withSolution || !solutionUniqueName) return connection();
    if (solutionView === undefined) solutionView = v2.withSolution(connection(), solutionUniqueName);
    return solutionView;
  };
  return Object.freeze({
    instanceUrl, solutionUniqueName, readConcurrency, httpClient, kept,
    apiUrl: rawApiUrl(instanceUrl),
    sameOrigin: sameOriginCheck(v2, parseUrl, instanceUrl),
    missing: missingVerb(v2),
    view,
    // The engine's request client of this facade, made once by the seam: one object per facade, as its raw client was, so a
    // reader that keys what it proved on the client's identity finds it again.
    remember: (make) => (remembered === undefined ? (remembered = make()) : remembered),
    send: v2.sendRequest,
    withTransport: v2.withTransport,
    carry: carrying,
    // The calls the SDK's request call cannot carry, on the raw client (the solution-less view of it for a client without the
    // solution): a $batch change set (the SDK writes its own boundary and parts) and a binary PATCH (the request call takes a JSON
    // body only). They are made here, by the port the facade attaches, and not in the seam: a read-only operation's static send walk
    // (scripts/tests/teardown-plan-read-inventory.test.js) follows the seam, and a write it reaches there is a write the preview could send.
    keptWrites: (withSolution) => {
      const raw = () => (withSolution ? kept : kept.withoutSolution());
      return Object.freeze({ postBatch: (...args) => raw().postBatch(...args), patchRaw: (...args) => raw().patchRaw(...args) });
    },
  });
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

// The host client's verbs, each opened at a call entry (see gatedMembers below for the door's contract). An optional verb the client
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
