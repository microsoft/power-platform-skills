'use strict';

// dataverse-request.js's run of the dataverse.request operation on this host: the environment port over the command line's
// transport, and the local engine that runs the operation with it. The request's guards — a Dataverse environment origin, a path that
// stays under the Web API root — are the operation's (engine/operations/dataverse-request.js), so every host that runs it keeps them.
//
// The transport is the entry script's `send(method, path, body, { includeHeaders, timeout })`: lib/dataverse-auth.js dataverseRequest
// as the script always called it (the Azure CLI token, the retries, every token scrubbed out of a failure, and its own origin and path
// checks again), on the socket the script composes (host/node-transport.js nodeTransport). It is handed in rather than required here so
// the script still says which socket it sends on, and this module constructs no client of its own. The script hands it the caller's
// environment URL as typed, as it always did: the operation has refused anything that is not a Dataverse origin before it is called.

const { createNodeEngine } = require('./engine-node-core.js');

// The answer is handed on as the JSON the command line prints, parsed back: the engine hands back plain data only (redaction.js
// scrub), and printing is a JSON.stringify of it anyway, so stdout is the same text — a value JSON leaves out (a function, an
// undefined field) is left out here too, and one it cannot write (a cycle, a bigint) throws here, ending in the same stderr line and
// exit 1 the print's throw did.
function nodeEnvironment(send) {
  return {
    request: async ({ method, path, body, includeHeaders, timeout }) => {
      const res = await send(method, path, body, { includeHeaders, timeout });
      return res === undefined ? res : JSON.parse(JSON.stringify(res));
    },
  };
}

// The operation's answer, or the error the script printed before it ran through the engine: a refusal's text, or what the transport
// threw (the local engine keeps a thrown error whole as the envelope's `cause`, and gives no token source, so no redaction scope
// rewrites either — host/engine-node-core.js). The script names the operation (`op`) itself, so what it serves is read from it.
async function runOnEnvironment(op, input, send) {
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: nodeEnvironment(send) });
  const answer = await engine.run({ op, input });
  if (answer.ok) return answer.result;
  throw ('cause' in answer.error ? answer.error.cause : new Error(answer.error.message));
}

module.exports = { nodeEnvironment, runOnEnvironment };
