'use strict';
// The HttpClient the bundled SDK's connection and connector reads are given as `powerAppsServiceClient` (MakerSdkOptions): its logic —
// the host allowlist, the GET-only rule and the scrubbing of the token — is engine/transport/power-apps-service-client.js (bound for
// engine/transport/), whose header says what it refuses and why. This is its Node binding: the Azure CLI token for the Power Apps service,
// makeRequest as the transport, and Node's WHATWG URL parser as the `url` port, so a caller keeps the one-argument factory it had.
//
// The parser is lib/contract-host.js `parseUrlFacts` rather than the shared factory's (scripts/host/node/ports.js `url`): the two are the
// same function of the same facts, held to one corpus by tests/host-node-conformance.test.js, and loading the factory would add its lease
// helpers to every reach of host/maker-sdk.js, which loads this module lazily.
const { makeRequest, getPowerAppsToken, powerAppsTokenFailureMessage } = require('../lib/dataverse-auth.js');
const { parseUrlFacts } = require('../lib/contract-host.js');
const client = require('../../engine/transport/power-apps-service-client.js');

const NODE_PORTS = Object.freeze({ url: Object.freeze({ parse: parseUrlFacts }) });

/**
 * @param {object} [deps] - test seams; each one omitted is the Node default
 * @param {() => (string|null|Promise<string|null>)} [deps.getToken] - the Azure CLI token for the Power Apps service; null when there is none
 * @param {() => string} [deps.tokenFailureMessage] - what to say when it is null
 * @param {(options: object) => Promise<object>} [deps.request] - the transport (`makeRequest`'s contract)
 * @param {number} [deps.timeoutMs]
 */
function createPowerAppsServiceClient(deps = {}) {
  return client.createPowerAppsServiceClient({
    getToken: deps.getToken || (() => getPowerAppsToken()),
    tokenFailureMessage: deps.tokenFailureMessage || powerAppsTokenFailureMessage,
    // Called through this module, not handed over as it is: the request is sent on Node's own socket, and what is allowed to do that is
    // named by this file (architecture-baselines/builtin-socket.json; tests/helpers/socket-spy-preload.js reads it off the sending stack).
    request: deps.request || ((options) => makeRequest(options)),
    timeoutMs: deps.timeoutMs,
  }, NODE_PORTS);
}

module.exports = { ...client, createPowerAppsServiceClient };