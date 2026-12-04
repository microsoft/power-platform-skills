'use strict';
// THE ENGINE'S DATAVERSE REQUESTS, AS THE SDK'S OWN REQUEST CALL.
//
// `requestClientOf(sdk)` answers the client the engine sends a plain Dataverse request through: the members the SDK's raw client had
// (get, getAbsolute, post, patch, put, delete, withoutSolution, apiUrl, instanceUrl, solutionUniqueName, readConcurrency, httpClient),
// each request made with the SDK's request call — `sendRequest(view, { method, path, body, headers })` on the SDK's request
// connection, the solution view of it for a client with a solution, the plain one after `withoutSolution()`. The request connection is
// the facade's own (engine/compat/sdk-v1-over-v2.js createRequestPort): over the same transport the raw client sent through, so what
// leaves is the same request — the same URL (`<instance>/api/data/v9.0<path>`), the caller's headers in their order, `Consistency:
// Strong` on a metadata read that names none, the solution header last on every write of a solution view, the same body handed to
// the same transport in the same turn, and the same errors. engine/tests/dataverse-request-wire.test.js holds the two to one trail.
//
// What the SDK's request call does not carry is carried here:
//   - a request scope (engine/context/request-scope.js) rides on the caller's options object, which the SDK copies: a request whose
//     options carry one, or carry an option other than `headers`, is sent through a transport view that hands the transport the
//     caller's options with the SDK's headers over them, in the caller's scope — what the raw client handed it;
//   - a next-page link is checked for the instance's origin by the raw client's own check first, so it is refused in the same words
//     and in the caller's turn (the SDK's check, which also refuses credentials or a port, runs after it);
//   - a client without `put` is refused in the caller's turn, as the raw client refused it;
//   - a path written without its leading '/' is given one, as the raw client's URL builder gave it.
// The calls the SDK's request call cannot carry stay on the raw client (`kept`): a $batch change set (postBatch: the SDK writes its
// own boundary and parts) and a binary PATCH (patchRaw: the request call takes a JSON body only). The workflow state PATCH is sent on
// the client's `httpClient` (the transport) to an absolute `/api/data/v9.2/` URL, which the request call never writes to and whose
// version it does not build (build/apply-lease-ports.js createLeaseWorkflow, features/process-flows/workflow-drive.js).
//
// A holder made without a request port — a test double, or a narrowed client a composition built — answers its own `dataverse`.
const { scopeOf, transferRequestScope } = require('../context/request-scope.js');

const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');
const OPTIONS_AT = Object.freeze({ get: 1, delete: 1, post: 2, patch: 2, put: 2, postRaw: 2, patchRaw: 2 });

/** The request client of `holder` (an SDK facade or view), its raw client when it has no request port, or undefined. */
function requestClientOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const port = holder[REQUEST_PORT];
  // One client per facade, as the raw client was one object per facade: a reader keyed on the client's identity (a theme run's
  // proof, app-theme-reads.js) finds what it proved through it again.
  return port === undefined ? holder.dataverse : port.remember(() => clientOver(port, true));
}

// A transport that hands each verb the caller's options under the SDK's (its headers over the caller's), in the caller's scope.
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

const ownsOptions = (options) => options !== null && typeof options === 'object'
  && (scopeOf(options) !== null || Object.keys(options).some((key) => key !== 'headers'));

function clientOver(port, withSolution) {
  const solutionUniqueName = withSolution ? port.solutionUniqueName : undefined;
  const send = (method, path, body, options) => {
    const headers = options !== null && typeof options === 'object' ? options.headers : undefined;
    const request = { method, path };
    if (body !== undefined) request.body = body;
    if (headers !== undefined) request.headers = headers;
    const view = port.view(withSolution);
    return port.send(ownsOptions(options) ? port.withTransport(view, (transport) => carrying(transport, options)) : view, request);
  };
  // (Not a template literal: a static reader of request paths (read-policy-inventory.test.js) would take it for a request path.)
  const relative = (path) => (path.startsWith('/') ? path : '/'.concat(path));
  const kept = () => (withSolution ? port.kept : port.kept.withoutSolution());
  let plain;
  const client = {
    instanceUrl: port.instanceUrl,
    solutionUniqueName,
    httpClient: port.httpClient,
    readConcurrency: port.readConcurrency,
    apiUrl: port.apiUrl,
    get solutionName() { return solutionUniqueName; },
    get supportsAtomicBatch() { return typeof port.httpClient.postRaw === 'function'; },
    get supportsPut() { return typeof port.httpClient.put === 'function'; },
    get supportsBinaryPatch() { return typeof port.httpClient.patchRaw === 'function'; },
    withoutSolution: () => (withSolution && port.solutionUniqueName ? (plain === undefined ? (plain = clientOver(port, false)) : plain) : client),
    get: (path, options) => send('GET', relative(path), undefined, options),
    getAbsolute: (url, options) => {
      port.sameOrigin(url);
      return send('GET', url, undefined, options);
    },
    post: (path, body, options) => send('POST', relative(path), body, options),
    patch: (path, body, options) => send('PATCH', relative(path), body, options),
    put: (path, body, options) => {
      if (typeof port.httpClient.put !== 'function') throw port.missing('put', 'for metadata replace operations (e.g. updateColumn)');
      return send('PUT', relative(path), body, options);
    },
    delete: (path, options) => send('DELETE', relative(path), undefined, options),
    postBatch: (...args) => kept().postBatch(...args),
    patchRaw: (...args) => kept().patchRaw(...args),
  };
  return Object.freeze(client);
}

module.exports = { requestClientOf };
