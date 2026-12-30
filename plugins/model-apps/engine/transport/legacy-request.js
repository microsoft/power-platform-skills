'use strict';
// The `request(opts)` the HTTP client policy (http-client.js) sends through, made over the engine's `http` port: one port send per
// request, its outcome given back in the answer shape the policy has always read - that of the plugin's older socket helper
// (host/dataverse-auth.js makeRequest):
//   { statusCode, headers, body }                              an answer, complete;
//   { error, code?, incompleteResponse?: true, statusCode? }   no complete answer: `incompleteResponse` and `statusCode` once the
//                                                              status had arrived (the port's 'during-body'), so a POST is not
//                                                              sent again blindly.
// The policy decides everything above one attempt (retries, the token, what is taken out of an answer), so this adds nothing of
// its own: no retry, no redirect, no decoding beyond what makeRequest did (UTF-8 text, or the bytes when `binary` is asked).
//
// What goes on the wire is what makeRequest put there, but for the body's framing, which the port's host derives from the bytes
// it was handed, so a body always goes out with a Content-Length:
//   - a body makeRequest let Node send chunked (any text, and bytes the caller gave no Content-Length for) is length-framed;
//   - a Content-Length the caller placed among its own headers is written after them, where the host writes it, instead of at
//     the caller's place (same value, same bytes; only the line's position among differently named fields changes).
// The
// caller's headers are given to the port as Node's own request client would have written them from the same object:
//   - one line per name in the order the names first appear; a name given twice in different letter case (`Accept`, then
//     `accept`) is ONE header, at the first one's place, spelled and valued as the last one - Node's setHeader on each key;
//   - a number is its decimal text, an array is one line per value (an empty array is no line);
//   - Content-Length is not passed on, whatever its case: the host sets it from the bytes it sends.
// See https://nodejs.org/api/http.html#requestsetheadername-value
//
// The answer's headers are Node's merged `res.headers`, made from the port's separate values the way Node merges them
// (mergedHeaders, below), once the singleton headers are read as the port contract reads them (engine/ports/http.js
// SINGLETON_HEADERS): one of them repeated with values that differ is an answer that cannot be read - a failure after the status,
// never re-sent - and one repeated with equal values is that one value. Node's merged form keeps the first ETag, Content-Type and
// Retry-After and joins the OData-EntityIds, and the command line has always read that: it asks for it (`singletons:
// 'as-node-merged'`, scripts/host/node-transport.js), so what it reads of a reply is unchanged. A host whose older socket saw
// fewer header lines than the port's outcome carries (Node's request client kept the first 1000) gives that view through
// `answerHeaderView(outcome)`, and a reply is read by it: a header past the view - a late ETag or Retry-After - is not seen, as it
// was not. A host whose older socket's merged object differs from mergedHeaders for some names (Node assigns each name to a plain
// object, so a `__proto__` line is dropped there) gives its own merge as `mergeAnswerHeaders(headers)`, and the answer's headers
// are what it makes. The words of a failure are never in a port outcome (it carries a closed cause, no free text); a host
// that kept the words its socket gave the failure hands them back through `describeFailure(outcome)`, called with the outcome
// object the port answered. Without it, or when it has none for that outcome, the words are the fixed ones of GENERIC_WORDS -
// nothing a socket said can then reach the answer.
//
// Every failure answer also carries, out of reach of reflection, what the port's outcome proves about its dispatch, and whether
// its words are the socket's own (answer-evidence.js): the policy's retry loops read it, so a failure the port decided alone is
// not re-sent as if Node had reported it.

const { takeHttp, takeHttpOutcome, answerLimits, SINGLETON_HEADERS, readSingletonHeader, takeBoundRead, takeBoundOutcome } = require('../ports/http.js');
const { createCancelController } = require('../ports/cancel.js');
const { isBytes, bytesView } = require('../support/bytes.js');
const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../support/utf8.js');
const { stampAnswerEvidence, stampRetryAfter, rawPostCapture, RAW_ANSWER } = require('./answer-evidence.js');
const { requestHeaders, requestTarget } = require('./request-form.js');

// makeRequest's default idle limit, when a caller gives no `timeout`.
const DEFAULT_IDLE_MS = 60000;

// The fixed words of a failure whose own words are not known, by the port's cause, said the way makeRequest says the same
// event, so the policy's reading of them (http-client.js isTransientTransportFailure, by Node's code first and then by its words)
// treats each the same: a reset, a timeout and a temporary name failure are transient, the rest are not. `during` is the form for
// a failure after the status had arrived.
const GENERIC_WORDS = Object.freeze({
  timeout: Object.freeze({ error: 'Request timed out', during: 'Request timed out before the response completed' }),
  reset: Object.freeze({ error: 'socket hang up', code: 'ECONNRESET', during: 'Connection closed before the response completed' }),
  'dns-temporary': Object.freeze({ error: 'getaddrinfo EAI_AGAIN', code: 'EAI_AGAIN' }),
  'dns-permanent': Object.freeze({ error: 'getaddrinfo ENOTFOUND', code: 'ENOTFOUND' }),
  tls: Object.freeze({ error: 'The TLS connection could not be established' }),
  'too-large': Object.freeze({ error: 'The response is larger than this client accepts' }),
  cancelled: Object.freeze({ error: 'The request was cancelled' }),
  'refused-url': Object.freeze({ error: 'The request was refused: its URL is not one this client may send to' }),
  'no-credential': Object.freeze({ error: 'The request was not sent: no credential' }),
  'binding-mismatch': Object.freeze({ error: 'The request was not sent: the credential is not the one this run was admitted with' }),
  other: Object.freeze({ error: 'The request failed' }),
});
// A complete reply that repeats a singleton header with values that differ (see the header).
const UNREADABLE_WORDS = 'The response could not be read: a header that carries one value came with different values';
// How a reply's singleton headers are read: as the port contract reads them, or as Node's merged headers hold them.
const SINGLETON_READINGS = Object.freeze(['unreadable-on-conflict', 'as-node-merged']);

// The answer headers Node keeps ONE value of, the first, dropping a repeat (lib/_http_incoming.js matchKnownFields): a repeated
// one of these is malformed, and Node's merged headers hold what came first.
// See https://nodejs.org/api/http.html#messageheaders
const FIRST_VALUE_ONLY = Object.freeze(new Set([
  'content-type', 'content-length', 'user-agent', 'referer', 'host', 'authorization', 'proxy-authorization', 'if-modified-since',
  'if-unmodified-since', 'from', 'location', 'max-forwards', 'retry-after', 'etag', 'last-modified', 'server', 'age', 'expires',
]));

/**
 * Node's merged `res.headers` from the port's separate values: `set-cookie` stays a list, a FIRST_VALUE_ONLY name keeps its first
 * value, `cookie` joins with '; ' and every other name with ', '. Names are lower-cased already, in the order they arrived.
 * @param {Record<string, ReadonlyArray<string>>} headers
 * @returns {Record<string, string | string[]>}
 */
function mergedHeaders(headers) {
  const out = {};
  for (const name of Object.keys(headers)) {
    const values = headers[name];
    const merged = name === 'set-cookie' ? [...values]
      : FIRST_VALUE_ONLY.has(name) ? values[0]
        : values.join(name === 'cookie' ? '; ' : ', ');
    // Defined, not assigned: a header named like an Object.prototype member ('__proto__') is a header. (Node assigns, so a
    // `__proto__` line never shows in its object; the command line's composition merges as Node does, mergeAnswerHeaders.)
    Object.defineProperty(out, name, { value: merged, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/**
 * Make `request(opts)` over an `http` port.
 * @param {object} host
 * @param {object} host.http the `http` port (engine/ports/http.js), serving `audience`
 * @param {number} host.deadlineMs the ONE absolute deadline of the invocation these requests belong to, in the clock port's
 *   domain: every send, retries and later requests included, is bound by it, never by a deadline renewed per send. The answer
 *    shape has no deadline of its own - makeRequest bounded a request only by its idle limit - so the command line sets one no clock
  *   reaches (scripts/host/node/http.js UNREACHABLE_DEADLINE_MS).
 * @param {object} [host.cancel] the invocation's one cancel signal (engine/ports/cancel.js), handed to every send; none when
 *   absent (the command line has nothing that cancels a request, and a process that stops ends its sockets)
 * @param {number} host.maxResponseBytes the largest answer body accepted
 * @param {(outcome: object) => ({ message: string, code?: string } | null)} [host.describeFailure] the words the host's socket gave
 *   a failure, kept beside the outcome object it answered
 * @param {(bytes: Uint8Array) => string} [host.decodeText] UTF-8 decoding that replaces what is not UTF-8 (engine/support/utf8.js
 *   REPLACE when absent; a host may give its native one, which must decode the same)
 * @param {(text: string) => Uint8Array} [host.encodeText] UTF-8 encoding of a text body (engine/support/utf8.js when absent)
 * @param {(bytes: Uint8Array) => Uint8Array} [host.toHostBytes] the host's own form of a `binary` answer's bytes (identity when absent)
 * @param {string} [host.audience='dataverse']
 * @param {object} [host.answerLimits] the limits the port answers under (engine/ports/http.js answerLimits; the hosted ones when
 *   absent): its outcomes are judged by them
 * @param {'unreadable-on-conflict' | 'as-node-merged'} [host.singletons='unreadable-on-conflict'] how a reply's singleton headers
 *   are read (see the header)
 * @param {(outcome: object) => (Record<string, string[]> | null)} [host.answerHeaderView] the headers a reply is read by, when the
 *   host's older socket saw fewer than the port's outcome carries (see the header); called with the outcome object the port
 *   answered, null for the outcome's own
 * @param {(headers: Record<string, string[]>) => Record<string, string | string[]>} [host.mergeAnswerHeaders] the reply's headers
 *   merged as the host's older socket merged them (see the header); mergedHeaders when absent, or when it gives no object
 * @param {(kind: 'binding-mismatch' | 'reauth', why: string) => Error} [host.signing] given exactly for a host-signing port that
 *   carries an issuance (see `signing` below): the maker of a host-signed read's typed refusals
 * @returns {(opts: { url: string, method?: string, headers?: object, body?: string | Uint8Array | null, includeHeaders?: boolean,
 *   timeout?: number, binary?: boolean }) => Promise<object>} with `prepare`, `sendPrepared` and `settledOf(outcome)`: how one
 *   port outcome settled as this request reads it - 'reply', 'not-sent' or 'unknown' (see `settledOf`)
 * @param {WeakMap<object, object>} [shared] where each attempt's one reading is kept, by its port call (see `readingOf`): a
 *   transport hands every request it makes the same one; this request's own when absent
 */
function createLegacyRequest(host, shared) {
  const taken = takeHttp(host && host.http);
  if (taken.port === null) throw new TypeError(`createLegacyRequest: the http port breaks its contract (${taken.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const port = taken.port;
  const { deadlineMs, maxResponseBytes } = host;
  if (!Number.isFinite(deadlineMs)) throw new TypeError('createLegacyRequest: deadlineMs is the invocation\'s absolute deadline, a finite number');
  if (!(Number.isSafeInteger(maxResponseBytes) && maxResponseBytes >= 0)) throw new TypeError('createLegacyRequest: maxResponseBytes is a whole number of bytes');
  const describeFailure = typeof host.describeFailure === 'function' ? host.describeFailure : () => null;
  const decodeText = typeof host.decodeText === 'function' ? host.decodeText : (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE);
  const encodeText = typeof host.encodeText === 'function' ? host.encodeText : (text) => encodeUtf8(text, UTF8_MODES.REPLACE);
  const toHostBytes = typeof host.toHostBytes === 'function' ? host.toHostBytes : (bytes) => bytes;
  const audience = host.audience === undefined ? 'dataverse' : host.audience;
  const limits = answerLimits(host.answerLimits);
  const cancel = host.cancel === undefined ? createCancelController().signal : host.cancel;
  if (!(cancel && typeof cancel.isCancelled === 'function' && typeof cancel.subscribe === 'function')) throw new TypeError('createLegacyRequest: cancel is a cancel signal');
  const singletons = host.singletons === undefined ? SINGLETON_READINGS[0] : host.singletons;
  if (!SINGLETON_READINGS.includes(singletons)) throw new TypeError(`createLegacyRequest: singletons is one of ${SINGLETON_READINGS.join(', ')}`);
  const answerHeaderView = typeof host.answerHeaderView === 'function' ? host.answerHeaderView : () => null;
  const mergeAnswerHeaders = typeof host.mergeAnswerHeaders === 'function' ? host.mergeAnswerHeaders : mergedHeaders;
  // Each attempt's one reading (readingOf), by its port call: the transport's own map when it hands one (run-transport.js, so
  // its drain reader and its sessions' requests share each attempt's reading), else this request's own.
  const readings = shared instanceof WeakMap ? shared : new WeakMap();
  const governedCalls = new WeakSet(); // the port calls whose headers are marked (portCall)
  // HOST-SIGNED READS (engine/ports/http.js, the header): a 'host' port that carries an issuance signs every read itself, outside
  // JavaScript. Such a request is made with `signing(kind, why)`, read once as an own data property, the run transport's maker of
  // its typed refusals - 'binding-mismatch' (the credential the host signed with, or would have, is not the issuance's) and
  // 'reauth' (a 401: terminal, never signed again) - and sends only PREPARED calls, each as the BOUND READ the port takes for an
  // issuance (ports/http-signed.js, loaded only for such a request). A request over any other port takes no `signing`, and is
  // exactly what it always was.
  const signingOwn = host !== null && typeof host === 'object' ? Object.getOwnPropertyDescriptor(host, 'signing') : undefined;
  const signed = port.credentials === 'host' && Object.hasOwn(port, 'issuance');
  if (signingOwn !== undefined && !('value' in signingOwn && typeof signingOwn.value === 'function')) throw new TypeError('createLegacyRequest: signing is a function');
  if ((signingOwn !== undefined) !== signed) throw new TypeError('createLegacyRequest: signing is given exactly for a host-signing port that carries an issuance');
  const refuse = signed ? signingOwn.value : null;

  // The reply's headers merged: the host's merge when it gives an object, else mergedHeaders.
  function merged(headers) {
    let out = null;
    try { out = mergeAnswerHeaders(headers); } catch { out = null; }
    return out !== null && typeof out === 'object' ? out : mergedHeaders(headers);
  }

  // The headers a reply is read by: the host's view of them for this outcome when it gives one (an object of lower-cased names,
  // each a list of values), else the outcome's own.
  function headerView(raw) {
    let view = null;
    try { view = answerHeaderView(raw); } catch { view = null; }
    return view !== null && typeof view === 'object' && Object.values(view).every((values) => Array.isArray(values) && values.length > 0) ? view : null;
  }

  // The reply's singleton headers as the port contract reads them: null when one is in conflict, else the single values.
  function typedSingletons(headers) {
    const single = {};
    for (const name of SINGLETON_HEADERS) {
      const read = readSingletonHeader(headers, name);
      if (read.kind === 'conflict') return null;
      if (read.kind === 'value') single[name] = read.value;
    }
    return single;
  }

  // The words of a failure: the host's own for this outcome when it kept them (diagnosed), else the fixed ones of its cause.
  function wordsOf(raw, outcome) {
    let kept = null;
    try { kept = describeFailure(raw); } catch { kept = null; }
    if (kept && typeof kept.message === 'string') {
      return { words: { error: kept.message, ...(typeof kept.code === 'string' && kept.code ? { code: kept.code } : {}) }, diagnosed: true };
    }
    const generic = GENERIC_WORDS[outcome.cause] || GENERIC_WORDS.other;
    const during = outcome.phase === 'during-body' && generic.during;
    return { words: { error: during || generic.error, ...(generic.code && !during ? { code: generic.code } : {}) }, diagnosed: false };
  }

  // The port call of one request, made from `options` with nothing sent: the body's bytes, the method, the target without its
  // fragment and the caller's headers in Node's form (requestHeaders), the deadline and the cancel signal. A body that is neither
  // text nor bytes throws here. Its reads of `options` are the ones, in the order, makeRequest made before its socket. A raw POST's or
  // governed publish's attempt (its headers privately marked, answer-evidence.js markRawPostCapture) is kept in `governedCalls`: a 429 to
  // such a call carries the Retry-After values of the port's outcome (answerOf).
  function portCall(options) {
    let body;
    let given;
    // makeRequest wrote a body only when it was truthy: '' and null are none; a text is its UTF-8 bytes; bytes are as they are.
    if (options.body) {
      if (typeof options.body === 'string') body = encodeText(options.body);
      else if (isBytes(options.body)) body = bytesView(options.body, 'a request body of bytes').view;
      else throw new TypeError('request: a body is a text or bytes');
    }
    const idle = options.timeout === undefined ? DEFAULT_IDLE_MS : options.timeout;
    const call = {
      method: String(options.method || 'GET').toUpperCase(),
      url: requestTarget(String(options.url)),
      headers: requestHeaders(given = options.headers),
      // An empty body of bytes is still a body: makeRequest wrote it (Node then framed the request), so it goes with a
      // Content-Length of 0 where the host puts that header, not where Node adds one to a request it was given no body for.
      ...(body !== undefined ? { body } : {}),
      audience,
      deadlineMs,
      // makeRequest's `timeout` was Node's socket idle limit; 0 turned it off. Passed on only to a port that honours it.
      ...(port.idleTimeout === true && Number.isFinite(idle) && idle > 0 ? { idleMs: idle } : {}),
      maxResponseBytes,
      cancel,
    };
    if (rawPostCapture(given)) governedCalls.add(call);
    return call;
  }

  // ONE reading of one attempt's outcome: the port contract's reading of it and, for a reply, the headers it is read by and its
  // singleton headers. Everything that reads the attempt - its request (`answerOf`) and a write root's drain (`settledOf`) -
  // reads this one result, kept by the attempt's port call (`readings`, shared by every request of one transport): a host
  // outcome that answers differently each time it is read (a proxy whose keys or descriptors change) cannot tell the request one
  // thing and the drain another. A reading is kept for the very outcome it read; a call is one attempt (portCall makes a fresh
  // one per send, a prepared one is sent once). A host-signed attempt's reading may be its `refusal` instead (signedReading).
  function readingOf(raw, call) {
    const kept = call !== null && typeof call === 'object' ? readings.get(call) : undefined;
    if (kept !== undefined && kept.raw === raw) return kept.reading;
    const reading = signed ? signedReading(raw) : plainReading(raw, takeHttpOutcome(raw, limits));
    if (call !== null && typeof call === 'object') readings.set(call, { raw, reading });
    return reading;
  }
  function plainReading(raw, read) {
    let reading = { outcome: read.value };
    if (read.value !== null && read.value.kind === 'reply') {
      const headers = headerView(raw) || read.value.headers;
      reading = { outcome: read.value, headers, single: singletons === 'as-node-merged' ? {} : typedSingletons(headers) };
    }
    return reading;
  }
  // A host-signed attempt's reading: the host's outcome is read ONCE, by ports/http-signed.js takeBoundOutcome alone - its envelope
  // captured and judged against the run's issuance before its headers or body are read, then its payload taken into an owned
  // snapshot the port contract's parser reads. Only that OWNED outcome is read from here on, by this request and by the host's
  // hooks (answerHeaderView here, describeFailure in answerOf: its `source`); `raw` is never handed to either again. A refusal is
  // `{ refusal }`: a mismatch, missing evidence or an outcome a bound read's port never answers ends the run
  // SIGNER_BINDING_MISMATCH, any 401 ends it REAUTH_REQUIRED (answerOf).
  function signedReading(raw) {
    const taken = takeBoundOutcome(raw, port.issuance, limits);
    if (taken.refusal !== undefined) return { refusal: taken.refusal };
    return { ...plainReading(taken.outcome, { value: taken.outcome }), source: taken.outcome };
  }

  // The answer to one port outcome, `flags` the request's `binary` and `includeHeaders` (read once the outcome is in, as
  // makeRequest read them).
  function answerOf(raw, flags, call) {
    const { outcome, headers, single, refusal, source = raw } = readingOf(raw, call);
    if (refusal !== undefined) throw refuse(refusal.kind, refusal.why);
    // An outcome that breaks the port's contract proves nothing about its dispatch: it is read as one decided after it.
    if (outcome === null) return stampAnswerEvidence({ error: GENERIC_WORDS.other.error }, { kind: 'no-answer', cause: 'other', phase: 'before-headers', diagnosed: false });
    if (outcome.kind === 'reply') {
      if (single === null) {
        return stampAnswerEvidence({ error: UNREADABLE_WORDS, incompleteResponse: true, statusCode: outcome.status },
          { kind: 'no-answer', cause: 'other', phase: 'during-body', status: outcome.status, diagnosed: false });
      }
      const answer = { statusCode: outcome.status, body: flags.binary ? toHostBytes(outcome.body) : decodeText(outcome.body) };
      if (flags.includeHeaders) answer.headers = { ...merged(headers), ...single };
      // A 429 to a call with marked headers gets the Retry-After values the port's outcome carries, past the view above (answer-evidence.js
      // stampRetryAfter): the raw request's send rule reads them there, and the caller's headers stay the view. One to a call with unmarked headers has none.
      if (outcome.status === 429 && governedCalls.has(call)) stampRetryAfter(answer, Object.prototype.hasOwnProperty.call(outcome.headers, 'retry-after') ? outcome.headers['retry-after'] : []);
      // A `$batch` POST's answer keeps, privately, its headers as the port received them - every line, a list per lower-cased name, before the
      // merge above, which keeps one Content-Type of two - and its bytes, for the one reader of a change set's answer (dataverse-requests.js toldOf).
      if (call && call.method === 'POST' && /\/\$batch(?:\?|$)/.test(call.url)) {
        const lines = Object.fromEntries(Object.entries(outcome.headers).map(([name, values]) => [name, Object.freeze([...values])]));
        if (!flags.binary && answer.body.includes('\uFFFD')) answer.body = require('./grouped-answer.js').groupedBody(toHostBytes(outcome.body), answer.body, lines);
        Object.defineProperty(answer, RAW_ANSWER, { value: Object.freeze({ headers: Object.freeze(lines), bytes: outcome.body }) });
      }
      // A replacement character can hide damaged PublishXml bytes from the SDK's strict reply check.
      if (call && call.method === 'POST' && /\/PublishXml(?:\?|$)/i.test(call.url) && !flags.binary && typeof answer.body === 'string' && answer.body.includes('\uFFFD')
        && decodeUtf8(outcome.body, UTF8_MODES.FATAL_KEEP_BOM) === null) answer.body = toHostBytes(outcome.body);
      return answer;
    }
    const { words, diagnosed } = wordsOf(source, outcome);
    const answer = outcome.phase === 'during-body'
      ? { ...words, incompleteResponse: true, ...(outcome.status !== undefined ? { statusCode: outcome.status } : {}) }
      : words;
    return stampAnswerEvidence(answer, { kind: outcome.kind, cause: outcome.cause, phase: outcome.phase, status: outcome.status, diagnosed });
  }

  // ONE attempt: the port is entered in the caller's turn (an async function runs to its first await), so nothing runs between
  // the caller's last word and the send.
  async function sendCall(call, flags) {
    // A host-signed send that REJECTS is ended by its run (host-signed-run.js `leave`), never read here.
    return answerOf(await port.send(call), flags, call);
  }

  // A PREPARED call (`request.prepare(opts)`, then `request.sendPrepared(view)`): the port call is made first - the body
  // encoded, the headers in Node's form, the fragment cut - so a gate can hold what will leave to what it decided, and then
  // send it with nothing left to do but the port's send. `prepare` answers a frozen VIEW of the call ({ method, url, headers,
  // body? }: its own frozen copies); the call itself stays here, out of reach, and is what `sendPrepared` hands the port, once:
  // a view already sent, or one this request did not prepare, is refused, so one decision is one attempt.
  const prepared = new WeakMap();
  function prepare(opts) {
    const options = opts || {};
    const call = portCall(options);
    // A body of bytes is a view of the caller's buffer (portCall keeps it as makeRequest wrote it): the prepared call takes its
    // own copy now, so the bytes held to the decision are the bytes that leave, whatever the buffer becomes before the send.
    if (call.body !== undefined) call.body = new Uint8Array(call.body);
    const headers = {};
    for (const name of Object.keys(call.headers)) {
      const value = call.headers[name];
      Object.defineProperty(headers, name, { value: Array.isArray(value) ? Object.freeze([...value]) : value, enumerable: true });
    }
    const view = Object.freeze({
      method: call.method, url: call.url, headers: Object.freeze(headers), ...(call.body !== undefined ? { body: new Uint8Array(call.body) } : {}),
    });
    prepared.set(view, { call, flags: Object.freeze({ binary: options.binary, includeHeaders: options.includeHeaders }), ...(signed ? { image: boundImage(imageOf(call)) } : {}) });
    return view;
  }
  // The BOUND READ a host-signed read hands its port (ports/http-signed.js, the header): the prepared call plus the issuance it is
  // sent for, its headers as frozen [name, value] pairs in Node's order (a list's values one pair each, in order). Made from the
  // call alone, never from a caller's object, then taken by the one taker of a bound read (`boundImage`): what is held, judged by
  // the session's read policy (read-policy.js `admitImage`) and handed to the port is that one owned snapshot. A body or a method
  // other than GET is carried into the image as it is, so the taker refuses it and the policy refuses the image as it stands,
  // rather than this file quietly dropping it.
  function imageOf(call) {
    const tuples = [];
    for (const name of Object.keys(call.headers)) {
      const value = call.headers[name];
      for (const line of Array.isArray(value) ? value : [value]) tuples.push(Object.freeze([name, line]));
    }
    return Object.freeze({
      issuanceId: port.issuance.issuanceId, method: call.method, url: call.url, headers: Object.freeze(tuples),
      ...(call.body !== undefined ? { body: new Uint8Array(call.body) } : {}),
      audience: call.audience, deadlineMs: call.deadlineMs, ...(call.idleMs !== undefined ? { idleMs: call.idleMs } : {}),
      maxResponseBytes: call.maxResponseBytes, cancel: call.cancel,
    });
  }
  const boundImage = (image) => { const taken = takeBoundRead(image, { issuanceId: port.issuance.issuanceId }); return taken.ok ? taken.read : image; };
  // The image a view stands for, for the session's judgement of it before the send (run-transport.js `judgeImage`); null for a
  // view this request did not prepare host-signed, or one already sent.
  function imageFor(view) {
    const held = prepared.get(view);
    return held !== undefined && held.image !== undefined ? held.image : null;
  }
  function sendPrepared(view) {
    const held = prepared.get(view);
    if (!held) return Promise.reject(new TypeError('sendPrepared: not a call this request prepared, or one already sent'));
    prepared.delete(view);
    // ONE sender for both: a host-signed read hands its port the bound read, every other the call (its outcome's envelope is judged
    // before anything else of it is read: signedReading).
    return sendCall(signed ? held.image : held.call, held.flags);
  }

  async function request(opts) {
    // A host-signed request is sent only as a prepared image, held by its session's gate and read policy first.
    if (signed) throw new TypeError('request: a host-signed read is sent only as a prepared call');
    const options = opts || {};
    const call = portCall(options);
    return answerOf(await port.send(call), options, call);
  }
  // How one port outcome settled, by the very reading `answerOf` gives it - the same one, for the attempt `call` sent
  // (`readingOf`): 'reply' for a reply it reads as an answer, 'not-sent' for a send the port proved never left, 'unknown' for
  // every other - no answer, a reply whose singleton headers it cannot read, an outcome that breaks the port's contract. A write
  // root's drain judges a send it found in flight by this (write-root.js).
  function settledOf(raw, call = null) {
    const { outcome, single, refusal } = readingOf(raw, call);
    if (refusal !== undefined || outcome === null) return 'unknown';
    if (outcome.kind === 'not-sent') return 'not-sent';
    if (outcome.kind !== 'reply') return 'unknown';
    return single !== null ? 'reply' : 'unknown';
  }
  Object.defineProperties(request, { prepare: { value: prepare }, sendPrepared: { value: sendPrepared }, settledOf: { value: settledOf }, imageFor: { value: imageFor } });
  return request;
}

// The run transport's `reading` (run-transport.js `parts.reading`): taken once, when the transport is made, and handed to each of
// its requests as their answer options (READING_ANSWER).
//
// What a LOCAL host hands the run so that its client reads, waits and resends as the client of the host's older socket did
// (scripts/host/node-transport.js NODE_SOCKET_READING, scripts/host/request-http.js requestReading): the answer shape's options
// (legacy-request.js: the words the socket gave a failure, the header view and merge, the singleton reading, the answer limits,
// the text and the bytes), the client's date reader for a Retry-After, `sleep(ms)`, the backoff wait of a caller's
// own transport, and `describeTokenFailure(origin, kind)`, the words that client said for a token it could not get, from the kind
// of failure the run's token source named (a slow Azure CLI, a missing one: host/node/engine-node-tokens.js tokenFailureText), or null
// for the client's own words. Every member is optional and read once, as own data; an unknown one is refused, so nothing is handed in unread.
// How a throttle is waited out is not the reading's: it is each session's gated setting (run-transport.js openSession), chosen per operation
// and profile by the read policy (read-policy.js SESSION_SETTINGS), so one mechanism decides it.
const READING_FUNCTIONS = Object.freeze(['describeFailure', 'answerHeaderView', 'mergeAnswerHeaders', 'decodeText', 'encodeText', 'toHostBytes', 'parseDate', 'sleep', 'describeTokenFailure']);
const READING_ANSWER = Object.freeze(['describeFailure', 'answerHeaderView', 'mergeAnswerHeaders', 'decodeText', 'encodeText', 'toHostBytes', 'singletons', 'answerLimits']);
const READING_KEYS = Object.freeze([...READING_FUNCTIONS, 'singletons', 'answerLimits']);
function takeReading(reading) {
  if (reading === undefined) return null;
  if (reading === null || typeof reading !== 'object' || Array.isArray(reading)) throw new TypeError('createRunTransport: reading is an object');
  const taken = {};
  for (const name of Reflect.ownKeys(reading)) {
    if (!READING_KEYS.includes(name)) throw new TypeError(`createRunTransport: reading has a member this transport does not know (${String(name)})`);
    const descriptor = Object.getOwnPropertyDescriptor(reading, name);
    if (!('value' in descriptor)) throw new TypeError(`createRunTransport: reading.${name} is not plain data`);
    if (READING_FUNCTIONS.includes(name) && typeof descriptor.value !== 'function') throw new TypeError(`createRunTransport: reading.${name} is a function`);
    taken[name] = descriptor.value;
  }
  return Object.freeze(taken);
}

module.exports = { createLegacyRequest, mergedHeaders, requestHeaders, takeReading, GENERIC_WORDS, DEFAULT_IDLE_MS, SINGLETON_READINGS, READING_ANSWER };
