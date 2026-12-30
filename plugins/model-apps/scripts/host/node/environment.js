'use strict';
// The Node adapter of the engine's `environment` port for the operations that send one Web API request at a time (solution.addPage,
// dataverse.request): `origin()`, the environment the host is bound to; `request(...)`, one request under that environment's Web API
// root; and `ensureOk`, the host's words for an answer that is not a success.
//
// It takes the send as a function rather than requiring host/dataverse-auth.js itself, so this module reaches no I/O: the entry script
// that composes it already holds dataverseRequest and the socket it sends on (host/node-transport.js nodeTransport, or for
// dataverse-request.js the socket socketForBody picks), and says so where it is called. engine/tests/helpers/memory-environment.js is the
// in-memory implementation of the same port, and engine/tests/port-conformance/environment.js holds both to one behaviour.
//
// The answer is handed on as JSON, parsed back. The engine hands only plain data across (engine/redaction.js scrub), and
// the answer is lossless as JSON here: dataverseRequest's data is what JSON.parse gave, or the body text when it was not JSON, and its
// headers are strings or arrays of strings (Node's message headers). An undefined answer is passed on as it is.

const { dataverseOrigin } = require('../../../engine/contract/dataverse-origin.js');

// The Web API root every request of these operations is under (host/dataverse-auth.js dataverseRequest joins it to the origin).
const WEB_API_ROOT = '/api/data/v9.2/';

/**
 * @param {{ origin: string, send: (method: string, path: string, body: any, opts: { includeHeaders: boolean, timeout?: number, getToken?: Function }) => Promise<any>,
 *   ensureOk?: Function }} parts `origin`: the environment URL the command line was given (the operation checks it); `send`: one
 *   request with the Azure CLI token and dataverseRequest's retries; `ensureOk`: host/dataverse-auth.js ensureOk, for an operation
 *   that calls it
 */
function createNodeEnvironment({ origin, send, ensureOk }) {
  return Object.freeze({
    origin: () => origin,
    // With the run's tokens (a host that gave the engine a token source), the bearer is the source's, asked for this origin and afresh
    // after a 401, so the engine knows every token sent and takes it out of what the run hands back. Without them dataverseRequest reads
    // the Azure CLI's token, as the command line always has.
    // A `url` is the one the operation built and checked: it is sent exactly as given, and only when it is under this environment's
    // Web API root. dataverseRequest joins the origin, the root and a path as text, so the path handed on is the rest of the URL,
    // and the URL it sends is the very text the operation checked. A `path` (solution.addPage) is joined the same way.
    // `once` (dataverse.read's) asks for one attempt: dataverseRequest then neither refreshes on a 401 nor waits out a 429 or 5xx nor
    // re-sends a failed connection. It is handed on only when set, so every other operation's send is as it was.
    request: async ({ method, path, url, body = null, includeHeaders = false, timeout }, { tokens, once } = {}) => {
      let rest = path;
      if (url !== undefined) {
        const root = `${dataverseOrigin(origin)}${WEB_API_ROOT}`;
        if (typeof url !== 'string' || !url.startsWith(root)) throw new Error(`'${url}' is not a URL under ${root}.`);
        rest = url.slice(root.length);
      }
      const fromSource = tokens ? { getToken: (resource, { fresh = false } = {}) => tokens.get(resource, { fresh }) } : {};
      const res = await send(method, rest, body, { includeHeaders, timeout, ...fromSource, ...(once === true ? { once: true } : {}) });
      return res === undefined ? res : JSON.parse(JSON.stringify(res));
    },
    ...(ensureOk ? { ensureOk } : {}),
  });
}

module.exports = { createNodeEnvironment };
