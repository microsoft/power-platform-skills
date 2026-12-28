'use strict';
// Moved to engine/transport/http-client.js, the engine's HTTP client policy (what is sent again and when, the token on each request,
// what is taken out of an answer). This path keeps working for its callers: it makes that client with what Node supplies, so every
// request goes out and every answer comes back exactly as before -
//   the socket and the Azure CLI token of host/dataverse-auth.js (`makeRequest`, `getAuthToken`), the redaction note of
//   host/output-redaction.js, Node's URL parser (contract-host.js parseUrlFacts), Date.now, Math.random, setTimeout and Date.parse;
//   and a Buffer wherever the engine hands out bytes, so a caller that reads one with Buffer methods reads it as it did.
// A caller's own `deps` (a test's `request`, a run's `throttle`, a gate) win over these defaults, as they always did. The pure
// helpers that take the clock, randomness or the URL parser get Node's here when a caller leaves them out.
const engine = require('../../engine/transport/http-client.js');
const { dataverseOrigin, getAuthToken, makeRequest, tokenFailureMessage } = require('./dataverse-auth.js');
const { noteToken } = require('./output-redaction.js');
const { parseUrlFacts } = require('./contract-host.js');

const nodeUrl = Object.freeze({ parse: parseUrlFacts });
const nodeSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The same memory, viewed as a Buffer: a request body of bytes, and an answer whose bytes the client rewrote to take the token out.
const toBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

/**
 * Build an HttpClient bound to one Dataverse org (engine/transport/http-client.js createHttpClient, which describes it), over Node.
 * @param {string} orgUrl - e.g. https://contoso.crm.dynamics.com
 * @param {object} [deps] - test seam: { getToken(orgUrl)->string|null, request(opts)->Promise, sleep, random, now }, and what a caller
 *   may set: `sendOnce`, `throttle`, `workflowEffectGate`, `admitScope` (and beside it `noteIssued`), `noteToken` (told after the redaction's), `judgeAnswer`, `judgeFailure` (see createHttpClient).
 * @param {{ beginSignIn?: () => void }} [options] - `beginSignIn`: called once when the client has been made, for a caller whose token read
 *   (host/node/engine-node-tokens.js signInAhead) starts then. Apart from `deps`, which are read exactly as they always were.
 */
function createAzHttpClient(orgUrl, deps = {}, options = null) {
  const host = {
    request: deps.request || makeRequest,
    getToken: deps.getToken || ((u, options) => getAuthToken(u, options)),
    now: deps.now || Date.now,
    random: deps.random || Math.random,
    sleep: deps.sleep || nodeSleep,
    url: nodeUrl,
    parseDate: Date.parse,
    dataverseOrigin,
    tokenFailureMessage,
    // A caller's own note of each token is told after the redaction's, with the one argument it always had.
    noteToken: typeof deps.noteToken === 'function' ? (token) => { noteToken(token); deps.noteToken(token); } : noteToken,
    toHostBytes: toBuffer,
    sendOnce: deps.sendOnce,
    workflowEffectGate: deps.workflowEffectGate,
    admitScope: deps.admitScope,
    judgeAnswer: deps.judgeAnswer,
    judgeFailure: deps.judgeFailure,
    throttle: deps.throttle,
  };
  // A gate's note of each attempt's credential (engine/gates/gate-run.js `decisions`) is looked up only beside its admission,
  // after every other lookup: the deps of an ungated caller are read exactly as they always were.
  if (typeof host.admitScope === 'function') host.noteIssued = deps.noteIssued;
  const client = engine.createHttpClient(orgUrl, host);
  if (options && typeof options.beginSignIn === 'function') options.beginSignIn();
  return client;
}

const { createHttpClient, REQUIRED_HOST, ...policy } = engine;

module.exports = {
  ...policy,
  createAzHttpClient,
  retryAfterMs: (headers, now = Date.now(), cap = engine.RETRY_AFTER_CAP_MS) => engine.retryAfterMs(headers, now, cap, Date.parse),
  batchRetryAfterMs: (res, now = Date.now(), cap = engine.RETRY_AFTER_CAP_MS) => engine.batchRetryAfterMs(res, now, cap, Date.parse),
  throttleBackoffMs: (attempt, random = Math.random) => engine.throttleBackoffMs(attempt, random),
  isPublishRequest: (method, url) => engine.isPublishRequest(method, url, nodeUrl),
};
