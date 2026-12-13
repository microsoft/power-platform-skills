'use strict';
// A command line's `{ request, getToken, sleep }` transport (the seam createAzHttpClient takes: // `request({ url, method, headers, body })`
// answering `{ statusCode, headers, body }`, as host/dataverse-auth.js makeRequest does) seen as the engine's `http` port
// (engine/ports/http.js), in the 'engine' credential shape: the run signs each send with the token `getToken` gives. The rest of
// how the old client read that transport - the words of each failure, its `sleep` for a backoff wait, Date.parse - is
// requestReading, below, which the download hands the run as its `reading` (engine/transport/run-transport.js).
//
// Used where a caller hands the download a transport of its own (download-model-app.js `deps.transport`: the lifecycle harness's fake
// environment and the schedule recordings over it), so the download's engine run sends every request through that same transport, as
// the old route's client did. Not a host for anything else: a Node socket is node-transport.js nodeEngineHttp.
//
// The request it hands on is the old client's: the URL, the method, the headers as one object (each value as the run gave it; the
// engine puts the Authorization it signed among them) and the body as text - a read sends JSON or a batch, never bytes that are not
// UTF-8. The answer's headers become the port's lists, under lower-cased names; its body the bytes of the text or Buffer answered.
// An answer that did not come is the port's no-answer, with the cause the Node adapter gives the same Node code (node/http-failures.js
// causeOfNodeError - the closed causes of the port, HTTP_CAUSES, never free text). It reaches here as makeRequest reports it - an
// answer object naming the failure, { error, code? }, or { error, code?, incompleteResponse: true, statusCode } when the status
// line had arrived - or as a request that throws:
//   { error: 'read ECONNRESET', code: 'ECONNRESET' }                          no-answer, reset, before-headers
//   { error: 'Request timed out' }                                            no-answer, timeout, before-headers (makeRequest's own words: no code)
//   { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: 200 }   no-answer, other, during-body, status 200
//   a thrown Error with code ECONNRESET                                       no-answer, reset, before-headers (its words kept without the code: not sent again)
//   a thrown Error with the words 'read ECONNRESET' and no code              its words kept: the run reads them as a reset and sends it again,
//                                                                             where the older read sent it once. A difference declared and
//                                                                             approved for this GET-only test seam alone: only the download's
//                                                                             read-only engine route reaches this module, and its session refuses
//                                                                             every non-GET before a transport is asked (download-retry-parity.test.js).

const asBytes = (body) => {
  if (body === undefined || body === null) return new Uint8Array(0);
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : String(body), 'utf8');
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
};

function headerLists(headers) {
  const lists = {};
  for (const [name, value] of Object.entries(headers || {})) {
    if (value === undefined || value === null) continue;
    const key = name.toLowerCase();
    lists[key] = [...(lists[key] || []), ...[].concat(value).map(String)];
  }
  return lists;
}

const { causeOfNodeError } = require('./node/http-failures.js');

// The words the caller's transport gave each failure it answered or threw, kept by outcome as the Node adapter keeps its own
// (node/http-failures.js failureWords) and never inside the outcome: the run's answer then carries them, as the old client's did.
const WORDS = new WeakMap();
const keepWords = (outcome, message, code) => {
  WORDS.set(outcome, Object.freeze({ message: String(message), ...(typeof code === 'string' && code ? { code } : {}) }));
  return outcome;
};
const asBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

// makeRequest's timeouts carry its own words and no code (host/dataverse-auth.js): 'Request timed out', and '... before the response completed'.
const causeOf = (failure) => (!failure.code && /^Request timed out\b/.test(String(failure.error)) ? 'timeout' : causeOfNodeError(failure));
const failedAnswer = (answer) => answer !== null && typeof answer === 'object' && typeof answer.error === 'string';

/**
 * @param {{ request: (opts: object) => Promise<{ statusCode: number, headers?: object, body?: string | Buffer }>, getToken?: (origin: string, options: { fresh?: boolean }) => string | null }} transport
 * @param {{ tokens?: object }} [options] `tokens`: a tokens port (engine/tokens.js) to sign with instead of the transport's
 *   getToken - tests only, for a run whose sign-in is the Azure CLI's (host/node/engine-node-tokens.js) over a caller's transport
 * @returns {object} the engine's http port
 */
function requestHttp(transport, { tokens: given } = {}) {
  if (!transport || typeof transport.request !== 'function') throw new TypeError('requestHttp: the transport has a request function');
  const getToken = typeof transport.getToken === 'function' ? transport.getToken : () => null;
  // The old client asked `getToken(origin, {})` for a token and `getToken(origin, { fresh: true })` after a 401 (http-client.js
  // ensureToken), and a caller's transport may answer the two differently. The run's token cache (engine/tokens.js) asks this port
  // again for a resource it holds a token for only when it wants a fresh one: these answers carry no expiry, so a held token never
  // goes stale, and a failed read is not held. So a read after a successful one IS the refresh, and is asked as the old client asked
  // it. The cache is one run's, and so is this port: the download makes one for each run it opens.
  const held = new Set();
  const tokens = given || Object.freeze({
    identity: () => null,
    read: ({ resource }) => {
      const token = getToken(resource, held.has(resource) ? { fresh: true } : {});
      if (typeof token === 'string' && token) {
        held.add(resource);
        return { token };
      }
      held.delete(resource);
      return { token: null, failure: 'failed' };
    },
  });
  async function send(call) {
    let answer;
    try {
      answer = await transport.request({
        url: call.url,
        method: call.method,
        headers: { ...call.headers },
        ...(call.body === undefined ? {} : { body: Buffer.from(call.body.buffer, call.body.byteOffset, call.body.byteLength).toString('utf8') }),
      });
    } catch (error) {
      // A request that throws is not one makeRequest makes (it answers each failure it meets), and the old client never sent it again:
      // it went up as it was thrown. Its words are kept without its code, so the run does not take it for a transient failure either.
      return keepWords({ kind: 'no-answer', cause: causeOfNodeError(error), phase: 'before-headers' }, error && error.message);
    }
    if (failedAnswer(answer)) {
      return keepWords(answer.incompleteResponse === true && Number.isInteger(answer.statusCode)
        ? { kind: 'no-answer', cause: causeOf(answer), phase: 'during-body', status: answer.statusCode }
        : { kind: 'no-answer', cause: causeOf(answer), phase: 'before-headers' }, answer.error, answer.code);
    }
    return { kind: 'reply', status: answer.statusCode, headers: headerLists(answer.headers), body: asBytes(answer.body) };
  }
  return Object.freeze({ credentials: 'engine', audiences: Object.freeze(['dataverse']), tokens, send });
}

/**
 * How the old client read this transport (host/sdk-http-client.js createAzHttpClient over it), as the run's `reading`
 * (engine/transport/legacy-request.js takeReading): the words each failure came with, so a reset or a timeout is diagnosed and sent
 * again as before; Date.parse; Buffers; a repeated singleton header read as Node merged it; the answer limits
 * the caller gives (the command line's, node-transport.js LOCAL_ANSWER_LIMITS - passed in, so this port reaches no socket module);
 * and the transport's own `sleep` for each backoff wait, when it has one, as the old client took it.
 * @param {{ sleep?: (ms: number) => Promise<unknown> }} transport
 * @param {{ answerLimits: object }} limits
 */
function requestReading(transport, { answerLimits }) {
  const sleep = transport && typeof transport.sleep === 'function' ? transport.sleep : null;
  return Object.freeze({
    describeFailure: (outcome) => (outcome && typeof outcome === 'object' && WORDS.get(outcome)) || null,
    answerLimits,
    singletons: 'as-node-merged',
    decodeText: (bytes) => asBuffer(bytes).toString('utf8'),
    encodeText: (text) => Buffer.from(text, 'utf8'),
    toHostBytes: asBuffer,
    parseDate: Date.parse,
    ...(sleep ? { sleep: (ms) => sleep(ms) } : {}),
  });
}

module.exports = { requestHttp, requestReading };
