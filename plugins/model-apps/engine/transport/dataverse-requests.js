'use strict';
// THE ENGINE'S DATAVERSE REQUESTS, AS THE SDK'S OWN REQUEST CALL.
//
// `requestClientOf(sdk)` answers the client the engine sends a plain Dataverse request through: the members the SDK's raw client had
// (get, getAbsolute, post, patch, put, delete, withoutSolution, apiUrl, instanceUrl, solutionUniqueName, readConcurrency, httpClient),
// each request made with the SDK's request call - `sendRequest(view, { method, path, body, headers })` on the SDK's request
// connection, the solution view of it for a client with a solution, the plain one after `withoutSolution()`. The request connection is
// the facade's own (engine/transport/sdk-session.js createRequestPort): over the same transport the raw client sent through, so what
// leaves is the same request - the same URL (`<instance>/api/data/v9.0<path>`), the caller's headers in their order, `Consistency:
// Strong` on a metadata read that names none, the solution header last on every write of a solution view, the same body handed to
// the same transport in the same turn, and the same errors. engine/tests/dataverse-request-wire.test.js holds the two to one trail.
//
// What the SDK's request call does not carry is carried here:
//   - a request scope (engine/context/request-scope.js) rides on the caller's options object, which the SDK copies: a request whose
//     options carry one, carry an option other than `headers`, or carry no `headers` (`{}`: the raw client handed the transport that
//     object where the request call hands it none), is sent through a transport view (the port's `carry`) that hands the transport the
//     caller's options with the SDK's headers over them, in the caller's scope - what the raw client handed it;
//   - a path written without its leading '/' is given one, as the raw client's URL builder gave it;
//   - a request the request call refuses before sending it (its own rules for a path, a header or a body are stricter than the
//     raw client's: a '#' or a line break in a path, '//', a '.' segment, a header it sets itself, a body that is not one JSON
//     value, a client without `put`) is sent by the raw client, with the caller's own arguments, as it was sent before (the
//     port's `send`, which tells such a refusal from a failure by whether the request reached the transport). The seam never
//     refuses or changes a request the raw client would have sent.
// The calls the SDK's request call does not make as the raw client made them stay on the raw client (the port's `keptCalls`): a
// next-page link (getAbsolute: the raw client's own same-origin check and words, and the link sent as written), a $batch change
// set (postBatch: the SDK writes its own boundary and parts) and a binary PATCH (patchRaw: the request call takes a JSON body
// only). The workflow
// state PATCH is sent on the client's `httpClient` (the transport) to an absolute `/api/data/v9.2/` URL, which the request call never writes to and whose
// version it does not build (build/apply-lease-ports.js createLeaseWorkflow, features/process-flows/workflow-drive.js).
//
// A holder made without a request port - a test double, or a narrowed client a composition built - answers its own `dataverse`.
const { scopeOf } = require('../context/request-scope.js');

const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

/** The request client of `holder` (an SDK facade or view), its raw client when it has no request port, or undefined. */
function requestClientOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const port = holder[REQUEST_PORT];
  // One client per facade, as the raw client was one object per facade: a reader keyed on the client's identity (a theme run's
  // proof, app-theme-reads.js) finds what it proved through it again.
  return port === undefined ? holder.dataverse : port.remember(() => clientOver(port, true));
}

/**
 * The request client of `holder` when it holds its OWN request port as a data property (every facade and view the compat factory
 * makes), else undefined. For a reader that takes what it is handed as own data only - a read-only session's facade, a port set
 * read once (read/lookup-metadata.js) - and falls back to the holder's own raw client itself: no getter and no inherited value is
 * read here. A read-only session binds its reader's `get`, `getAbsolute` and `apiUrl` from it: `get` sends a GET whichever way it
 * goes (the request call, or the raw client's `get` for a request that call refuses), `getAbsolute` is the raw client's own.
 */
function ownRequestClientOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(holder, REQUEST_PORT);
  const port = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  return port === null || typeof port !== 'object' ? undefined : port.remember(() => clientOver(port, true));
}

const ownsOptions = (options) => options !== null && typeof options === 'object'
  && (scopeOf(options) !== null || options.headers === undefined || Object.keys(options).some((key) => key !== 'headers'));

function clientOver(port, withSolution) {
  const solutionUniqueName = withSolution ? port.solutionUniqueName : undefined;
  // `verb` and `args` are the raw client's member and the caller's arguments, for the port to send the request on the raw client
  // if the request call refuses it before sending.
  const send = (verb, args, method, path, body, options) => {
    const headers = options !== null && typeof options === 'object' ? options.headers : undefined;
    const request = { method, path };
    if (body !== undefined) request.body = body;
    if (headers !== undefined) request.headers = headers;
    const view = port.view(withSolution);
    const answer = port.send(ownsOptions(options) ? port.withTransport(view, (transport) => port.carry(transport, options)) : view, request, withSolution, verb, args);
    // The raw client answered a promise of the engine's own realm (its members were async functions here). The request call answers
    // the SDK's promise, which is a promise of another realm when the SDK's core is loaded in its own (a strict host): adopted into
    // one of this realm, as the raw client's `await` did, so a reader that waits only on its own realm's promises (a read-only
    // session, transport/read-only-session.js) still waits on it. A promise of this realm is answered as it is (`Promise.resolve`
    // hands it back unchanged), so a host with one realm sees the same promise, in the same turns.
    return answer !== null && typeof answer === 'object' && typeof answer.then === 'function' ? Promise.resolve(answer) : answer;
  };
  // (Not a template literal: a static reader of request paths (read-policy-inventory.test.js) would take it for a request path.)
  // A path that is not a string is handed on as it is: the request call refuses it before sending, and the raw client sends it.
  const relative = (path) => (typeof path !== 'string' || path.startsWith('/') ? path : '/'.concat(path));
  const { getAbsolute, postBatch, patchRaw } = port.keptCalls(withSolution);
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
    // As the raw client: any configured name but `undefined` (an empty one included) answers a client whose name is `undefined`.
    withoutSolution: () => (withSolution && port.solutionUniqueName !== undefined ? (plain === undefined ? (plain = clientOver(port, false)) : plain) : client),
    get: (...args) => send('get', args, 'GET', relative(args[0]), undefined, args[1]),
    getAbsolute,
    post: (...args) => send('post', args, 'POST', relative(args[0]), args[1], args[2]),
    patch: (...args) => send('patch', args, 'PATCH', relative(args[0]), args[1], args[2]),
    put: (...args) => send('put', args, 'PUT', relative(args[0]), args[1], args[2]),
    delete: (...args) => send('delete', args, 'DELETE', relative(args[0]), undefined, args[1]),
    postBatch,
    patchRaw,
  };
  return Object.freeze(client);
}

module.exports = { requestClientOf, ownRequestClientOf };
