'use strict';
// The Node adapter of the engine's `environment` port for the operations that send one Web API request at a time (solution.addPage,
// dataverse.request): `origin()`, the environment the host is bound to; `request(...)`, one request under that environment's Web API
// root; and `ensureOk`, the host's words for an answer that is not a success.
//
// It takes the send as a function rather than requiring lib/dataverse-auth.js itself, so this module reaches no I/O: the entry script
// that composes it already holds dataverseRequest and the socket it sends on (host/node-transport.js nodeTransport, or for
// dataverse-request.js the socket socketForBody picks), and says so where it is called. engine/tests/helpers/memory-environment.js is the
// in-memory implementation of the same port, and engine/tests/port-conformance/environment.js holds both to one behaviour.
//
// The answer is handed on as JSON, parsed back. The engine hands only plain data across (engine/support/redaction.js scrub), and
// the answer is lossless as JSON here: dataverseRequest's data is what JSON.parse gave, or the body text when it was not JSON, and its
// headers are strings or arrays of strings (Node's message headers). An undefined answer is passed on as it is.

/**
 * @param {{ origin: string, send: (method: string, path: string, body: any, opts: { includeHeaders: boolean, timeout?: number }) => Promise<any>,
 *   ensureOk?: Function }} parts `origin`: the environment URL the command line was given (the operation checks it); `send`: one
 *   request with the Azure CLI token and dataverseRequest's retries; `ensureOk`: lib/dataverse-auth.js ensureOk, for an operation
 *   that calls it
 */
function createNodeEnvironment({ origin, send, ensureOk }) {
  return Object.freeze({
    origin: () => origin,
    request: async ({ method, path, body = null, includeHeaders = false, timeout }) => {
      const res = await send(method, path, body, { includeHeaders, timeout });
      return res === undefined ? res : JSON.parse(JSON.stringify(res));
    },
    ...(ensureOk ? { ensureOk } : {}),
  });
}

module.exports = { createNodeEnvironment };
