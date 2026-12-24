'use strict';
// The `http` port: ONE attempt at one request, and nothing more. The engine's transport layer owns every policy above it -
// retries, throttling, pacing, the send-once rule for writes - so a host that retried, followed a redirect or answered an auth
// challenge by itself would make those decisions twice, and could send a write the engine believes it sent once.
//
// send({ method, url, headers, body?, audience, deadlineMs, idleMs?, maxResponseBytes, cancel, freshCredential? }) resolves exactly one of
//   { kind: 'not-sent', cause }
//       Nothing left the host: the URL was refused, the call was cancelled or past its deadline before dispatch, there was no
//       credential. A host NEVER answers this once a dispatch was possible - after that, it does not know.
//   { kind: 'no-answer', cause, phase, status?, headers? }
//       The request may have been dispatched, and no complete answer came back. `phase` says how far it got: 'before-headers'
//       (nothing of the answer was read: no status, no header) or 'during-body' (the status line was read, and is given here;
//       the headers are given too when they could be represented whole; the body did not complete). A partial body is never
//       handed back. This is NEVER by itself grounds to send a write again: it may have been applied.
//       A header block too large to represent - more names than MAX_ANSWER_HEADERS, more values of one name than
//       MAX_ANSWER_HEADER_VALUES (or the wider limits the host answers under: answerLimits), or more lines than the host's
//       parser could read without dropping some - is reported as
//       { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status } with NO `headers`: never a partial set made
//       from the lines that fitted, which would let a dropped header (an ETag, a Retry-After) read as absent.
//   { kind: 'reply', status, headers, body }
//       A complete answer: `headers` maps each lower-cased name to the list of its values, kept SEPARATE as they arrived (a
//       repeated header is several entries, never one joined string); `body` is the exact bytes as a Uint8Array (zero length
//       is an empty body, which is not an absent one). Only the engine decodes JSON, text or multipart.
// The `cause` of the first two is from the closed list HTTP_CAUSES - never free text. A deadline that expires is 'timeout'; the
// owner cancelling is 'cancelled'; 'other' is never retryable.
//
// What the host must do inside that one attempt, because only it can:
//   - `deadlineMs` is an ABSOLUTE deadline in epoch milliseconds, in the domain of the clock port's now(), not a duration;
//   - `idleMs`, when given, is ADVISORY: the longest the host should wait with no progress on THIS attempt's connection before it
//     gives up with 'timeout'. A host that honours it declares `idleTimeout: true`; a host that declares false (or nothing)
//     ignores it, and every other outcome is the same either way. Exactly:
//       - the timer starts when the attempt is given its connection (a new one, whose connect and handshake then count as
//         waiting, or one reused or handed over from a queue); time waiting for a connection, or for the signer, is bounded by
//         the deadline alone;
//       - progress resets it: answer bytes arriving, and request bytes handed to the connection - a body large enough to fill
//         the connection's buffers goes in pieces, each one progress. Bytes the operating system has taken but not yet sent are
//         not observable, so a peer that stops reading is inactive once those buffers are full. On a connection several
//         attempts share, only this attempt's bytes count;
//       - running out ends the attempt as 'timeout': not-sent before the request was handed to the connection, no-answer
//         after (before-headers, or during-body with the status and headers seen);
//       - absent, the attempt has NO inactivity bound: whatever timer the host's connection pool keeps of its own does not
//         apply to it. It never extends `deadlineMs`: whichever comes first ends the attempt;
//   - cancellation and the deadline are judged before each piece of a body the host hands over in pieces, and before the end of
//     it: a hand-over that resumes once the connection has taken the last piece (which may be long after) hands nothing after
//     either, and the attempt ends as no-answer (a piece may have gone), never not-sent;
//   - a complete answer that arrives while the body is still being handed over is the reply; the rest of the body is not
//     handed over, and the connection, which its peer can no longer read a next request on, is closed, never reused;
//   - cancellation interrupts the socket and the body read, not only the promise that waits for them;
//   - `maxResponseBytes` is enforced while the body is read, before it is buffered (over it: no-answer 'too-large'), and the
//     separate values of a repeated header are collected as they are read - a client that has already buffered the body or
//     merged the headers cannot give either afterwards;
//   - the URL is resolved with a conformant URL parser, and an origin not allow-listed for `audience` is refused (on every
//     continuation link too: each one is a send of its own);
//   - a credential or impersonation header the caller put in `headers` is refused (see FORBIDDEN_REQUEST_HEADERS and
//     forbiddenHeaders below), and so is a framing or authority header: the host derives Content-Length, Host and the
//     framing from the bytes and the URL it checked (FRAMING_REQUEST_HEADERS);
//   - what the host checked is what it sends: it takes one owned snapshot of the call (takeSendCall) before its first
//     suspension, and a change the caller makes afterwards - to a body byte, a header list, a field - reaches nothing;
//   - no redirect is followed, no auth challenge is answered by sending again, and nothing is sent twice.
//
// `credentials` says who signs (see credentials.js): 'host' - the host signs every send for the binding the invocation pinned,
// and JavaScript never sees a signing credential; 'engine' - the engine reads tokens from its `tokens` port and the request
// carries them. `freshCredential: true` exists only in the 'host' shape: the engine's retry policy sets it on a new attempt after
// a 401, for the same audience and the same pinned binding, and the host never sets it for itself.

const { readUrlFacts } = require('../support/url-facts.js');
const { bytesView, ownedCopy } = require('../support/bytes.js');
const {
  PORT_PROBLEMS, problem, attempt, portObject, takeMethod, declared, ownData, ownArray, readableBytes, isText, nonEmptyText, total,
  readMember, taking, takingPort, checkUnique,
} = require('./shape.js');
const { CREDENTIAL_SHAPES, takeTokens, takeAttestation } = require('./credentials.js');
const { takeCancel } = require('./cancel.js');

/**
 * The `http` port.
 * @typedef {object} HttpPort
 * @property {'host' | 'engine'} credentials who signs (see credentials.js)
 * @property {ReadonlyArray<string>} [audiences] the audiences this port is configured to serve (an origin allow-list for each).
 *   Absent, it serves none, so it serves no target operation. Limits of this implementation: at most 16, each a non-empty text,
 *   unique ignoring letter case.
 * @property {object} [tokens] the tokens port, present exactly in the 'engine' shape
 * @property {boolean} [idleTimeout] whether the host honours a call's advisory `idleMs`; absent is false
 * @property {(call: SendCall) => Promise<HttpOutcome>} send one attempt; never rejects
 */
/**
 * What the engine hands `send`. Limits of this implementation: `method` is upper-case ASCII letters only (`/^[A-Z]+$/`); at most
 * 64 header names, each repeated at most 64 times; a URL of at most 32768 characters.
 * @typedef {object} SendCall
 * @property {string} method
 * @property {string} url absolute
 * @property {Record<string, string | string[]>} headers any letter case; no two names equal ignoring case; no credential,
 *   impersonation or framing header (FORBIDDEN_REQUEST_HEADERS, FRAMING_REQUEST_HEADERS; `authorization` only as the engine
 *   shape's one bearer value)
 * @property {Uint8Array} [body] exact bytes
 * @property {string} audience
 * @property {number} deadlineMs absolute, in epoch milliseconds of the clock port's now()
 * @property {number} [idleMs] advisory: a positive finite inactivity bound in milliseconds (see `idleTimeout`)
 * @property {number} maxResponseBytes a non-negative safe integer
 * @property {import('./cancel.js').CancelPort} cancel
 * @property {boolean} [freshCredential] 'host' shape only
 */
/**
 * What takeSendCall answers: the call as checked, owned by the host (frozen; the body a copy of the host's own).
 * @typedef {object} SendCallSnapshot
 * @property {string} method
 * @property {string} url
 * @property {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} headers lower-cased names with their values, in order
 * @property {ReadonlyArray<string>} headerNames the same names as the caller spelled them (letter case kept), in the same order:
 *   a host that writes header lines itself may keep the caller's spelling, which HTTP/1.1 peers may observe
 * @property {Uint8Array | undefined} body
 * @property {number} bodyLength
 * @property {string} audience
 * @property {number} deadlineMs
 * @property {number | undefined} idleMs
 * @property {number} maxResponseBytes
 * @property {import('./cancel.js').CancelPort} cancel the caller's two methods, captured once
 * @property {boolean} freshCredential
 */
/**
 * @typedef {{ kind: 'not-sent', cause: HttpCause }} HttpNotSent
 * @typedef {{ kind: 'no-answer', cause: HttpCause, phase: 'before-headers' }
 *   | { kind: 'no-answer', cause: HttpCause, phase: 'during-body', status?: number, headers?: Record<string, string[]> }} HttpNoAnswer
 *   `cause` is never one of NOT_SENT_ONLY_CAUSES; a header block too large to represent is 'too-large' 'during-body' with the
 *   status read and no `headers`
 * @typedef {{ kind: 'reply', status: number, headers: Record<string, string[]>, body: Uint8Array }} HttpReply
 *   `status` 100-599; header names lower-cased, each with 1 to 1024 values (HOSTED_ANSWER_LIMITS; a host may declare wider
 *   ones to the code that takes its outcomes: answerLimits)
 * @typedef {HttpNotSent | HttpNoAnswer | HttpReply} HttpOutcome
 * @typedef {'timeout' | 'reset' | 'tls' | 'dns-temporary' | 'dns-permanent' | 'too-large' | 'cancelled' | 'refused-url'
 *   | 'no-credential' | 'binding-mismatch' | 'other'} HttpCause
 */

const HTTP_CAUSES = Object.freeze([
  'timeout', 'reset', 'tls', 'dns-temporary', 'dns-permanent', 'too-large', 'cancelled', 'refused-url', 'no-credential', 'binding-mismatch', 'other',
]);
// The causes that can only be known before anything was dispatched, so only ever a not-sent ('binding-mismatch': http-signed.js).
const NOT_SENT_ONLY_CAUSES = Object.freeze(['refused-url', 'no-credential', 'binding-mismatch']);
const HTTP_PHASES = Object.freeze(['before-headers', 'during-body']);
const HTTP_OUTCOME_KINDS = Object.freeze(['not-sent', 'no-answer', 'reply']);

// Header fields that carry one value. A repeated one whose values differ is an answer the engine cannot read: which ETag is the
// row's? It is never resolved by picking the first or the last. See https://www.rfc-editor.org/rfc/rfc9110#section-5.3
const SINGLETON_HEADERS = Object.freeze(['etag', 'odata-entityid', 'retry-after', 'content-type']);

// Request headers a caller may never set, in either credential shape: they would let JavaScript present a credential, or act as
// another user, that the trusted signer did not choose. MSCRMCallerID and CallerObjectId are Dataverse's impersonation headers
// (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/impersonate-another-user-web-api).
const FORBIDDEN_REQUEST_HEADERS = Object.freeze(['proxy-authorization', 'cookie', 'mscrmcallerid', 'callerobjectid']);

// Framing, authority and hop-by-hop request headers: the host derives them from the bytes and the URL it checked (Content-Length
// from the body it copied, Host from the allow-listed origin), and a caller's value for one could make the bytes on the wire
// differ from the bytes checked - a Content-Length shorter than the body, a Transfer-Encoding that reframes it, a Host naming
// another origin than the one allow-listed. They are refused in both credential shapes, as FORBIDDEN_HEADER.
// See https://www.rfc-editor.org/rfc/rfc9110#section-7.2, #section-8.6 and https://www.rfc-editor.org/rfc/rfc9112#section-6
const FRAMING_REQUEST_HEADERS = Object.freeze([
  'content-length', 'host', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer', 'expect',
]);

// This implementation's own limits on a call (not the protocol's): how many header names a request may carry, how many values
// one name may repeat, how long a URL may be, and, in an answer, how many values one header may repeat. A call past one is
// refused as not-sent 'other', an answer past one breaks the contract. A host may check calls under wider request limits
// (requestLimits) - the command line's Node host sends what its older socket sent, which had none - never narrower ones.
const MAX_REQUEST_HEADERS = 64;
const MAX_REQUEST_HEADER_VALUES = 64;
const MAX_ANSWER_HEADER_VALUES = 1024;
const MAX_URL_LENGTH = 32768;
const MAX_AUDIENCES = 16;

// A header name is an RFC 9110 token, here lower-cased; a value has no CR, LF or NUL (which would split or end a header line).
// See https://www.rfc-editor.org/rfc/rfc9110#section-5.1 and #section-5.5
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const HEADER_NAME_ANY_CASE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[^\r\n\0]*$/;
const METHOD = /^[A-Z]+$/;
// In the engine-signing shape the one authorization header the engine's token adapter sets: a bearer token.
const BEARER = /^Bearer [A-Za-z0-9\-._~+/]+=*$/;
// Method-override headers: a GET naming another method in one is that method to some services, so no read ever carries one.
const METHOD_OVERRIDE_HEADERS = Object.freeze(['x-http-method', 'x-http-method-override', 'x-method-override']);

/**
 * Take an `http` port: `send` read once and bound, the declared credential shape, and in the 'engine' shape the tokens port
 * taken the same way. Calls nothing.
 * @param {unknown} port
 * @returns {Readonly<{ problems: ReadonlyArray<{ code: string, at: string }>, port: Readonly<HttpPort> | null }>}
 */
function takeHttp(port) {
  return takingPort('http', (problems) => {
    if (!portObject(port, 'http', problems)) return null;
    const send = takeMethod(port, 'send', 'http', problems);
    const shape = declared(port, 'credentials', 'http', problems, CREDENTIAL_SHAPES);
    const audiences = takeAudiences(port, problems);
    const idleTimeout = takeIdleTimeout(port, problems);
    // The host-signing shape has no token port: `tokens` is never READ, its presence (`in`: own or inherited, no getter) refused.
    const tokens = shape === 'host' ? presence(port, 'tokens', problems) : readMember(port, 'tokens', 'http', problems);
    if (tokens.unreadable || audiences === null || idleTimeout === null) return null;
    const issuance = takeIssuanceMember(port, shape, problems);
    if (shape === 'host' && tokens.present) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'http.tokens'));
    if (shape === 'engine') {
      if (!tokens.present) problems.push(problem(PORT_PROBLEMS.MISSING, 'http.tokens'));
      else {
        const taken = takeTokens(tokens.value, 'http.tokens');
        problems.push(...taken.problems);
        return Object.freeze({ credentials: shape, audiences, idleTimeout, tokens: taken.port, send });
      }
    }
    return Object.freeze({ credentials: shape, audiences, ...(issuance ? { issuance } : {}), idleTimeout, send });
  });
}

const presence = (port, key, problems) => { const read = attempt(() => key in port); if (!read.ok) problems.push(problem(PORT_PROBLEMS.UNREADABLE, `http.${key}`)); return read.ok ? { present: read.value === true } : { unreadable: true }; };
// HOST-SIGNED READS: a port's own `issuance` DESCRIPTOR, read once; any is taken by http-signed.js (its header), loaded only then.
const takeIssuanceMember = (port, shape, problems) => { const read = attempt(() => Object.getOwnPropertyDescriptor(port, 'issuance')); return read.ok && read.value === undefined ? null : require('./http-signed.js').takePortIssuance(read, shape, problems); };

// Whether the host honours the advisory `idleMs`: a boolean when declared, false when absent, null when unreadable.
function takeIdleTimeout(port, problems) {
  const read = readMember(port, 'idleTimeout', 'http', problems);
  if (read.unreadable) return null;
  if (!read.present) return false;
  if (typeof read.value !== 'boolean') {
    problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'http.idleTimeout'));
    return false;
  }
  return read.value;
}

// The declared audiences, copied and frozen; absent is the empty list (a port that serves no audience). Null when unusable.
function takeAudiences(port, problems) {
  const read = readMember(port, 'audiences', 'http', problems);
  if (read.unreadable) return null;
  if (!read.present) return Object.freeze([]);
  const list = ownArray(read.value, 'http.audiences', problems, { max: MAX_AUDIENCES });
  if (!list) return null;
  list.forEach((audience, i) => { if (!nonEmptyText(audience)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `http.audiences[${i}]`)); });
  checkUnique(list.filter(nonEmptyText), 'http.audiences', problems);
  return Object.freeze(list);
}

/**
 * Check an `http` port's declared shape. Calls nothing.
 * @param {unknown} port
 * @returns {ReadonlyArray<{ code: string, at: string }>}
 */
const checkHttp = (port) => takeHttp(port).problems;

/**
 * The indexes of `names` (request header names, any case) that the caller may not set under `credentials`. In the 'host' shape
 * that includes `authorization`: the host signs. In the 'engine' shape the engine's own token adapter sets `authorization`, so
 * one bearer value is allowed there and nothing else under that name.
 * @param {string[]} names
 * @param {string[][]} values the values of each name, in the same order
 * @param {'host' | 'engine'} credentials
 * @returns {number[]}
 */
function forbiddenHeaders(names, values, credentials) {
  const out = [];
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i].toLowerCase();
    if (FORBIDDEN_REQUEST_HEADERS.includes(name) || FRAMING_REQUEST_HEADERS.includes(name)) out.push(i);
    else if (name === 'authorization' && (credentials !== 'engine' || values[i].length !== 1 || !BEARER.test(values[i][0]))) out.push(i);
  }
  return out;
}

function trustedCredentials(options, what) {
  // The options are the host's own, not the caller's: a wrong value is the host's programming error, so it throws here, outside
  // the total checker that answers the arbitrary first argument with problems.
  const credentials = options === null || typeof options !== 'object' ? undefined : options.credentials;
  if (!CREDENTIAL_SHAPES.includes(credentials)) throw new TypeError(`${what}: options.credentials is one of ${CREDENTIAL_SHAPES.join(', ')}`);
  return credentials;
}

/**
 * Check the call the engine makes, as a host receives it: what a host refuses (as not-sent 'other') instead of sending.
 * The request headers are { name: string | string[] } in any letter case; two names that differ only in case are refused as
 * ambiguous, as is any credential, impersonation or framing header (see forbiddenHeaders). This is the diagnostic form: a host
 * that goes on to send uses takeSendCall, so that what it checked is what it sends.
 * @param {unknown} call any value
 * @param {{ credentials: 'host' | 'engine', requestLimits?: object }} options TRUSTED: the host's own declaration and the
 *   limits it checks calls by (requestLimits), validated separately (a wrong one throws TypeError; never the caller's to choose)
 * @returns {ReadonlyArray<{ code: string, at: string }>}
 */
function checkSendCall(call, options) {
  const credentials = trustedCredentials(options, 'checkSendCall');
  const limits = requestLimits(options.requestLimits);
  return total('call', (problems) => { readSendCall(call, credentials, problems, limits); });
}

/**
 * Check the call and take an owned snapshot of it in the same, single read: the method, the URL text, the audience, the
 * deadline, the limit, `freshCredential`, the header lists copied (names lower-cased), the cancel port's two methods captured
 * once (see cancel.js takeCancel), and the body bytes COPIED - so a caller that changes a body byte, a header list or a field
 * after the call was made, while the host is still waiting on its signer, changes nothing the host sends.
 *
 * The body is copied only after `reserve(length)` answers true: a host with a byte budget reserves before it copies (and a body
 * the budget cannot hold is answered `{ ok: false, tooLarge: true }` without being copied). If the copy then fails - the body's
 * buffer was detached or shrunk after it was judged readable - `release(length)` gives the reservation back and the answer is a
 * `call.body` problem. Neither option is the caller's. Beyond a wrong trusted option (a TypeError), this never throws.
 * @param {unknown} call any value
 * @param {{ credentials: 'host' | 'engine', requestLimits?: object, reserve?: (length: number) => boolean,
 *   release?: (length: number) => void }} options
 *   TRUSTED (see checkSendCall)
 * @returns {{ ok: true, call: SendCallSnapshot } | { ok: false, problems: ReadonlyArray<{ code: string, at: string }> }
 *   | { ok: false, tooLarge: true, problems: ReadonlyArray<never> }}
 */
function takeSendCall(call, options) {
  const credentials = trustedCredentials(options, 'takeSendCall');
  const limits = requestLimits(options.requestLimits);
  const reserve = options.reserve === undefined ? () => true : options.reserve;
  if (typeof reserve !== 'function') throw new TypeError('takeSendCall: options.reserve is a function');
  const release = options.release === undefined ? () => {} : options.release;
  if (typeof release !== 'function') throw new TypeError('takeSendCall: options.release is a function');
  let read = null;
  const problems = total('call', (list) => { read = readSendCall(call, credentials, list, limits); });
  if (problems.length > 0 || read === null) return { ok: false, problems };
  const unreadableBody = () => ({ ok: false, problems: Object.freeze([problem(PORT_PROBLEMS.BAD_VALUE, 'call.body')]) });
  let body;
  if (read.body !== undefined) {
    // The body was judged readable when its field was read, but the cancel port's members are read after it, and a getter there
    // can detach or shrink the body's buffer. So the view is taken again here, after every caller-reachable read, and the copy
    // follows it with only the host's own `reserve` in between; a body that can no longer be read is a problem, never a throw.
    let length;
    try {
      length = bytesView(read.body, 'call.body').length;
    } catch {
      return unreadableBody();
    }
    if (reserve(length) !== true) return { ok: false, tooLarge: true, problems: Object.freeze([]) };
    try {
      body = ownedCopy(read.body);
      if (bytesView(body).length !== length) throw new RangeError('the body changed length while it was copied');
    } catch {
      release(length);
      return unreadableBody();
    }
  }
  return {
    ok: true,
    call: Object.freeze({
      method: read.method,
      url: read.url,
      headers: read.headers.entries,
      headerNames: read.headers.names,
      body,
      bodyLength: body === undefined ? 0 : bytesView(body).length,
      audience: read.audience,
      deadlineMs: read.deadlineMs,
      idleMs: read.idleMs,
      maxResponseBytes: read.maxResponseBytes,
      cancel: read.cancel,
      freshCredential: read.freshCredential === true,
    }),
  };
}

// The one read both forms share: every field is read once, by own descriptor, into the problems list and a plain copy.
function readSendCall(call, credentials, problems, limits) {
  const fields = ownData(call, 'call', problems, {
    allowed: ['method', 'url', 'headers', 'body', 'audience', 'deadlineMs', 'idleMs', 'maxResponseBytes', 'cancel', 'freshCredential'],
    required: ['method', 'url', 'headers', 'audience', 'deadlineMs', 'maxResponseBytes', 'cancel'],
  });
  if (!fields) return null;
  if ('method' in fields && !(isText(fields.method) && METHOD.test(fields.method))) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.method'));
  if ('url' in fields && !(nonEmptyText(fields.url) && fields.url.length <= limits.maxUrlLength)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.url'));
  if ('audience' in fields && !nonEmptyText(fields.audience)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.audience'));
  if ('deadlineMs' in fields && !Number.isFinite(fields.deadlineMs)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.deadlineMs'));
  if ('idleMs' in fields && fields.idleMs !== undefined && !(Number.isFinite(fields.idleMs) && fields.idleMs > 0)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.idleMs'));
  if ('maxResponseBytes' in fields && !(Number.isSafeInteger(fields.maxResponseBytes) && fields.maxResponseBytes >= 0)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.maxResponseBytes'));
  if ('body' in fields && fields.body !== undefined && !readableBytes(fields.body)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.body'));
  let cancel = null;
  if ('cancel' in fields) {
    const taken = takeCancel(fields.cancel, 'call.cancel');
    problems.push(...taken.problems);
    cancel = taken.port;
  }
  if ('freshCredential' in fields && fields.freshCredential !== undefined) {
    if (typeof fields.freshCredential !== 'boolean') problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.freshCredential'));
    else if (credentials !== 'host') problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'call.freshCredential'));
  }
  const headers = 'headers' in fields ? readRequestHeaders(fields.headers, credentials, problems, limits) : null;
  if (problems.length > 0) return null;
  return {
    method: fields.method, url: fields.url, headers, body: fields.body, audience: fields.audience, deadlineMs: fields.deadlineMs,
    idleMs: fields.idleMs, maxResponseBytes: fields.maxResponseBytes, cancel, freshCredential: fields.freshCredential,
  };
}

// The request headers: `entries`, frozen [lower-cased name, frozen copy of its values] in the order of the object's own keys, and
// `names`, the same names as spelled.
function readRequestHeaders(value, credentials, problems, limits) {
  const headers = ownData(value, 'call.headers', problems, { allowed: null, maxKeys: limits.maxHeaders });
  if (!headers) return null;
  const names = Object.keys(headers);
  const values = [];
  const seen = new Set();
  for (let i = 0; i < names.length; i += 1) {
    const at = `call.headers#${i}`;
    if (!HEADER_NAME_ANY_CASE.test(names[i])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, at));
    const folded = names[i].toLowerCase();
    if (seen.has(folded)) problems.push(problem(PORT_PROBLEMS.DUPLICATE, at));
    seen.add(folded);
    const raw = headers[names[i]];
    const list = isText(raw) ? [raw] : ownArray(raw, at, [], { max: limits.maxHeaderValues });
    if (!list || list.length === 0 || !list.every((v) => isText(v) && HEADER_VALUE.test(v))) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, at));
      values.push([]);
      continue;
    }
    values.push(list);
  }
  for (const i of forbiddenHeaders(names, values, credentials)) problems.push(problem(PORT_PROBLEMS.FORBIDDEN_HEADER, `call.headers#${i}`));
  return {
    entries: Object.freeze(names.map((name, i) => Object.freeze([name.toLowerCase(), Object.freeze([...values[i]])]))),
    names: Object.freeze([...names]),
  };
}

// The most header names an answer may carry: this implementation's bound on what a checker walks (an answer past it is refused).
const MAX_ANSWER_HEADERS = 256;

// The limits an answer is judged by: how many header names, how many values of one name, and the status range. A hosting host's
// answers are judged by HOSTED_ANSWER_LIMITS - the bounds above, and the status classes RFC 9110 defines (1xx to 5xx; see
// https://www.rfc-editor.org/rfc/rfc9110#section-15). A host that answers under wider limits says so to the code that takes its
// outcomes, which judges them by the same ones: the command line's Node host reads every answer Node's own parser accepts, as
// its older socket did (any three-digit status, 000 to 999, and a header block as large as Node lets through), so a reply that
// socket read is not refused. Limits are never narrower than the hosted ones.
const HOSTED_ANSWER_LIMITS = Object.freeze({ maxHeaders: MAX_ANSWER_HEADERS, maxHeaderValues: MAX_ANSWER_HEADER_VALUES, minStatus: 100, maxStatus: 599 });
const LIMIT_KEYS = Object.freeze(['maxHeaders', 'maxHeaderValues', 'minStatus', 'maxStatus']);

/**
 * Answer limits, checked: HOSTED_ANSWER_LIMITS when absent, else a frozen copy of whole numbers no narrower than those, the status
 * range within the three digits of a status line (0 to 999). Throws a TypeError otherwise (a host's construction mistake).
 * @param {unknown} limits
 * @returns {Readonly<{ maxHeaders: number, maxHeaderValues: number, minStatus: number, maxStatus: number }>}
 */
function answerLimits(limits) {
  if (limits === undefined || limits === HOSTED_ANSWER_LIMITS) return HOSTED_ANSWER_LIMITS;
  if (limits === null || typeof limits !== 'object' || Reflect.ownKeys(limits).some((key) => !LIMIT_KEYS.includes(key))) {
    throw new TypeError(`answerLimits: an object of ${LIMIT_KEYS.join(', ')}, nothing else`);
  }
  const read = {};
  for (const key of LIMIT_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(limits, key) ? limits[key] : undefined;
    if (!Number.isSafeInteger(value)) throw new TypeError(`answerLimits: ${key} is a whole number`);
    read[key] = value;
  }
  const h = HOSTED_ANSWER_LIMITS;
  if (read.maxHeaders < h.maxHeaders || read.maxHeaderValues < h.maxHeaderValues || read.minStatus > h.minStatus || read.maxStatus < h.maxStatus
    || read.minStatus < 0 || read.maxStatus > 999) {
    throw new TypeError('answerLimits: never narrower than HOSTED_ANSWER_LIMITS, and the status range within 0 to 999');
  }
  return Object.freeze(read);
}

// The limits a call is checked by: HOSTED_REQUEST_LIMITS, the bounds above, unless the host checks under wider ones.
const HOSTED_REQUEST_LIMITS = Object.freeze({ maxHeaders: MAX_REQUEST_HEADERS, maxHeaderValues: MAX_REQUEST_HEADER_VALUES, maxUrlLength: MAX_URL_LENGTH });
// This file's header rules for a bound read's pairs (http-signed.js takeBoundRead), handed in so that module never requires this one;
// none of its names repeats: no read either hosted operation sends repeats a field, so a repeat is refused, never joined or dropped.
const BOUND_READ_RULES = Object.freeze({ name: HEADER_NAME_ANY_CASE, value: HEADER_VALUE, limits: HOSTED_REQUEST_LIMITS, forbidden: Object.freeze([...FORBIDDEN_REQUEST_HEADERS, ...FRAMING_REQUEST_HEADERS, 'authorization', ...METHOD_OVERRIDE_HEADERS]), repeatable: Object.freeze([]) });

/**
 * Request limits, checked: HOSTED_REQUEST_LIMITS when absent, else a frozen copy of whole numbers, each no narrower than the
 * hosted one. Throws a TypeError otherwise (a host's construction mistake; never the caller's to choose).
 * @param {unknown} limits
 * @returns {Readonly<{ maxHeaders: number, maxHeaderValues: number, maxUrlLength: number }>}
 */
function requestLimits(limits) {
  if (limits === undefined || limits === HOSTED_REQUEST_LIMITS) return HOSTED_REQUEST_LIMITS;
  const keys = Object.keys(HOSTED_REQUEST_LIMITS);
  if (limits === null || typeof limits !== 'object' || Reflect.ownKeys(limits).some((key) => !keys.includes(key))
    || keys.some((key) => !Object.prototype.hasOwnProperty.call(limits, key) || !Number.isSafeInteger(limits[key]) || limits[key] < HOSTED_REQUEST_LIMITS[key])) {
    throw new TypeError(`requestLimits: an object of ${keys.join(', ')}, whole numbers never narrower than HOSTED_REQUEST_LIMITS`);
  }
  return Object.freeze(Object.fromEntries(keys.map((key) => [key, limits[key]])));
}

/**
 * Read answer headers: an object whose own keys are lower-cased header names, each mapped to a non-empty array of values. Answers
 * a frozen null-prototype copy whose lists are frozen copies.
 */
function readAnswerHeaders(value, at, problems, limits) {
  const headers = ownData(value, at, problems, { allowed: null, maxKeys: limits.maxHeaders });
  if (!headers) return null;
  const names = Object.keys(headers);
  const copy = Object.create(null);
  for (let i = 0; i < names.length; i += 1) {
    const where = `${at}#${i}`;
    if (!HEADER_NAME.test(names[i])) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, where));
    const list = ownArray(headers[names[i]], where, problems, { max: limits.maxHeaderValues });
    if (list && (list.length === 0 || !list.every((v) => isText(v) && HEADER_VALUE.test(v)))) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, where));
    if (list) copy[names[i]] = Object.freeze(list);
  }
  return Object.freeze(copy);
}

/**
 * Take what a host's `send` resolved with. Total in `value`: any value in, the problems and, with none, an owned copy - the
 * body bytes copied, the headers a frozen null-prototype map of frozen lists.
 * @param {unknown} value
 * @param {object} [limits] the answer limits the host answers under (answerLimits; HOSTED_ANSWER_LIMITS when absent)
 * @param {{ attestation?: boolean }} [options] TRUSTED: `attestation: true` for a bound read's outcome, whose answers are attested (http-signed.js)
 * @returns {Readonly<{ problems: ReadonlyArray<{ code: string, at: string }>, value: Readonly<HttpOutcome> | null }>}
 */
function takeHttpOutcome(value, limits, options = undefined) {
  const bounds = answerLimits(limits);
  const attested = options === undefined ? false : require('./http-signed.js').attestedOption(options);
  const isStatus = (status) => Number.isInteger(status) && status >= bounds.minStatus && status <= bounds.maxStatus;
  return taking('outcome', (problems) => {
    const fields = ownData(value, 'outcome', problems, { allowed: ['kind', 'cause', 'phase', 'status', 'headers', 'body', ...(attested ? ['attestation'] : [])], required: ['kind'] });
    if (!fields || !('kind' in fields)) return null;
    const { kind } = fields;
    if (!HTTP_OUTCOME_KINDS.includes(kind)) {
      problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.kind'));
      return null;
    }
    const present = (key) => key in fields;
    const refuse = (keys) => { for (const key of keys) if (present(key)) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `outcome.${key}`)); };
    const attestation = present('attestation') ? { attestation: takeAttestation(fields.attestation, 'outcome.attestation').value } : {};
    if (kind === 'not-sent') {
      refuse(['phase', 'status', 'headers', 'body', 'attestation']);
      if (!present('cause')) problems.push(problem(PORT_PROBLEMS.MISSING, 'outcome.cause'));
      else if (!HTTP_CAUSES.includes(fields.cause)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.cause'));
      return Object.freeze({ kind, cause: fields.cause });
    }
    if (kind === 'no-answer') {
      refuse(['body']);
      if (!present('cause')) problems.push(problem(PORT_PROBLEMS.MISSING, 'outcome.cause'));
      else if (!HTTP_CAUSES.includes(fields.cause) || NOT_SENT_ONLY_CAUSES.includes(fields.cause)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.cause'));
      if (!present('phase')) problems.push(problem(PORT_PROBLEMS.MISSING, 'outcome.phase'));
      else if (!HTTP_PHASES.includes(fields.phase)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.phase'));
      // Before the headers nothing of the answer was observed, so there is no status or header to report.
      if (fields.phase === 'before-headers') refuse(['status', 'headers']);
      if (present('status') && !isStatus(fields.status)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.status'));
      const headers = present('headers') ? readAnswerHeaders(fields.headers, 'outcome.headers', problems, bounds) : undefined;
      const out = { kind, cause: fields.cause, phase: fields.phase };
      if (present('status')) out.status = fields.status;
      if (headers !== undefined) out.headers = headers;
      return Object.freeze({ ...out, ...attestation });
    }
    refuse(['cause', 'phase']);
    for (const key of ['status', 'headers', 'body']) if (!present(key)) problems.push(problem(PORT_PROBLEMS.MISSING, `outcome.${key}`));
    if (present('status') && !isStatus(fields.status)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.status'));
    const headers = present('headers') ? readAnswerHeaders(fields.headers, 'outcome.headers', problems, bounds) : null;
    const bodyOk = present('body') && readableBytes(fields.body);
    if (present('body') && !bodyOk) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'outcome.body'));
    if (problems.length) return null;
    return Object.freeze({ kind, status: fields.status, headers, body: ownedCopy(fields.body), ...attestation });
  });
}

/**
 * Check what a host's `send` resolved with. Total in `value`: any value in, a problem list out.
 * @param {unknown} value
 * @param {object} [limits] as takeHttpOutcome
 * @returns {ReadonlyArray<{ code: string, at: string }>}
 */
const checkHttpOutcome = (value, limits) => takeHttpOutcome(value, limits).problems;

/**
 * The value of a singleton header in checked answer headers: absent, one value, or a conflict. Repeated values that are equal once
 * the optional whitespace around a field value is removed are one value (an intermediary may repeat a header); values that differ
 * are a conflict, and the answer is unreadable.
 * See https://www.rfc-editor.org/rfc/rfc9110#section-5.5 (leading and trailing whitespace is not part of a field value).
 * @param {Record<string, string[]>} headers answer headers that passed checkHttpOutcome
 * @param {string} name a lower-cased name
 * @returns {{ kind: 'absent' } | { kind: 'value', value: string } | { kind: 'conflict' }}
 */
function readSingletonHeader(headers, name) {
  const descriptor = Object.getOwnPropertyDescriptor(headers, name);
  const values = descriptor === undefined ? [] : descriptor.value;
  if (values.length === 0) return { kind: 'absent' };
  const first = values[0].replace(/^[ \t]+|[ \t]+$/g, '');
  for (let i = 1; i < values.length; i += 1) if (values[i].replace(/^[ \t]+|[ \t]+$/g, '') !== first) return { kind: 'conflict' };
  return { kind: 'value', value: first };
}

/**
 * Whether `url` may be sent to for `audience`: parsed with the host's conformant URL service (the engine never parses URLs by
 * hand), it names no user or password and no fragment, and its origin is exactly one of those allow-listed for the audience.
 * A parse that throws, answers facts that do not hold, or answers null refuses the URL.
 * @param {{ parse: (text: string, base?: string) => object | null, url: string, audience: string, allow: Record<string, readonly string[]> }} q
 * @returns {{ ok: true, facts: object } | { ok: false }}
 */
function allowedTarget({ parse, url, audience, allow }) {
  const read = attempt(() => readUrlFacts(parse, url));
  if (!read.ok || read.value === null) return { ok: false };
  const facts = read.value;
  if (facts.username !== '' || facts.password !== '' || facts.hash !== '' || url.includes('#')) return { ok: false };
  const origins = Object.prototype.hasOwnProperty.call(allow, audience) ? allow[audience] : null;
  if (!Array.isArray(origins) || !origins.includes(facts.origin)) return { ok: false };
  return { ok: true, facts };
}

module.exports = {
  HTTP_CAUSES, NOT_SENT_ONLY_CAUSES, HTTP_PHASES, HTTP_OUTCOME_KINDS, SINGLETON_HEADERS, FORBIDDEN_REQUEST_HEADERS, FRAMING_REQUEST_HEADERS,
  MAX_REQUEST_HEADERS, MAX_REQUEST_HEADER_VALUES, MAX_ANSWER_HEADERS, MAX_ANSWER_HEADER_VALUES, MAX_URL_LENGTH, HOSTED_ANSWER_LIMITS, answerLimits,
  HOSTED_REQUEST_LIMITS, requestLimits,
  checkHttp, takeHttp, checkSendCall, takeSendCall, checkHttpOutcome, takeHttpOutcome, forbiddenHeaders, readSingletonHeader,
  allowedTarget, METHOD_OVERRIDE_HEADERS, BOUND_READ_RULES, takeBoundRead: (image, expected) => require('./http-signed.js').takeBoundRead(image, expected, BOUND_READ_RULES), takeBoundOutcome: (raw, issuance, limits) => require('./http-signed.js').takeBoundOutcome(raw, issuance, answerLimits(limits), { takeHttpOutcome, HTTP_CAUSES, NOT_SENT_ONLY_CAUSES, HTTP_PHASES }),
};
