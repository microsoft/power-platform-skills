'use strict';
// THE ANSWER OF A GOVERNED PUBLISH: the one reading, made once per answer, of what an unsuccessful answer to one of the build's own
// publishes proves - whether it may be sent again, and what the build may then do. A governed publish is one the session watches while
// it runs (transport/sdk-session.js `watching`, and its GOVERNED_PUBLISH member for the raw ones): the tables before the app, the app,
// a page, the plugin's app publish after its tables are pinned, the teardown's default-view resets and `app create --publish`. Every
// other publish - `dataverse.request`, a provision, a direct `publishArtifact(s)` without the build's tap, the pcf plugin's - is not
// governed and is read by the HTTP client's own publish rule exactly as before.
//
// Loaded only once such an answer has come back: the session hands the HTTP client a lazy callback (send-hooks.js GOVERNED_ANSWER) that
// requires this module when the client first asks, so a publish answered 2xx loads nothing new. The HTTP client asks it at each
// unsuccessful answer, BEFORE it decides whether to send again (http-client.js `classed`), and the class it answers is kept on the send's
// history (the object the client attaches to the failure's body, HTTP_SEND_HISTORY), where the build's stop reads it back (classOf). So
// the decision to send again and the decision what the stop says are the same decision.
//
// The answer is read as the service's JSON error envelope and nothing else:
//   { "error": { "code": "0x80071151", "message": "Cannot start the requested operation [Publish] because ..." } }
// the envelope under `error` or `Error` (an answer with BOTH is not one envelope, and proves nothing), and only its direct `code` and
// `message`, each a string. Never the body's other text, a nested `innererror`, or the words of an error an SDK made of the answer.
//
//   class        answer                                                      sends / waits         the build then
//   lock         429 + a customization lock code (send-hooks.js               1 / 0, whatever its   stops owed (publish-owed), with
//                CUSTOMIZATION_LOCK_CODES)                                     Retry-After says      LOCK_ADVICE
//   victim       500 + 0x80044150 + a message ENDING in the SQL deadlock      raw: up to 3 more,    takes the path a rolled-back
//                victim's diagnostic (VICTIM_TRAILER), no earlier send in      1 s, 2 s, 4 s;        publish always took (its targets
//                doubt                                                         typed SDK: 1 / 0      published again on their own)
//   protection   429 + a service protection code + a valid positive delay     the client's own      the client's throttle handling;
//                (whole seconds > 0, or an HTTP-date still ahead) + no         bounded throttle      a wait the run's budget declines
//                earlier send in doubt                                         resend                takes the caller's refused path
//   unknown      408; any other 429 (a missing, zero, negative, fractional,   1 / 0                 stops owed, or reconciles the
//                malformed, conflicting or past delay included); any other                           intended content where it can
//                5xx; a 401 after a send in doubt
//   definitive   a 401 with no earlier send in doubt (the client refreshes    as the client always  the path it always took
//                its token and sends again, up to six sends in all) and        did
//                every other 4xx
// Service protection: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits
// The deadlock victim, as observed on a real publish (HTTP 500):
//   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
// The number must END the message (only whitespace after it), after the two codes the platform writes before it: the same words quoted
// inside an entity name, an echoed request or a longer sentence are not the diagnostic.
// Retry-After: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after (delay-seconds, or an IMF-fixdate such as
// `Sun, 06 Nov 1994 08:49:37 GMT`; the two obsolete date forms are not read, so they leave the answer unknown).

const { isBytes } = require('../support/bytes.js');
const { UTF8_MODES, decodeUtf8 } = require('../support/utf8.js');
const { CUSTOMIZATION_LOCK_CODES, GOVERNED_EVIDENCE, refusedFor, notDispatchedFor } = require('./send-hooks.js');
const { answerRetryAfter, RAW_REQUEST } = require('./answer-evidence.js');

const CLASSED = Symbol('the class of a governed publish answer');
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const DEADLOCK_CODE = '0x80044150';
const VICTIM_TRAILER = /(?:^|\s)CRM ErrorCode:\s*-?\d+\s+Sql ErrorCode:\s*-2146232060\s+Sql Number:\s*1205\s*$/i;
const PROTECTION_CODES = Object.freeze(new Set(['0x80072321', '0x80072322', '0x80072326']));
const IMF_FIXDATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} (\d{2}):(\d{2}):(\d{2}) GMT$/;
const LOCK_ADVICE = 'The customization lock was held. Check the saved changes once the other customization has ended, then publish them.';

const isObject = (value) => value !== null && typeof value === 'object';
const own = (object, key) => (isObject(object) && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

// The direct `code` (lowercased) and `message` of the answer's one error envelope, or null when it has none: a body that is not JSON, is cut
// short, is not an object, or carries both `error` and `Error`.
function envelopeOf(body) {
  let parsed = body;
  try {
    if (typeof body === 'string') parsed = JSON.parse(body);
    else if (isBytes(body) || body instanceof ArrayBuffer) parsed = JSON.parse(decodeUtf8(isBytes(body) ? body : new Uint8Array(body), UTF8_MODES.FATAL_STRIP_BOM));
  } catch { return null; }
  if (!isObject(parsed) || Array.isArray(parsed)) return null;
  const lower = own(parsed, 'error');
  const upper = own(parsed, 'Error');
  if (lower !== undefined && upper !== undefined) return null;
  const error = lower !== undefined ? lower : upper;
  if (!isObject(error)) return null;
  const code = own(error, 'code');
  const message = own(error, 'message');
  return { code: typeof code === 'string' ? code.toLowerCase() : null, message: typeof message === 'string' ? message : null };
}

// Whether ONE Retry-After value is a valid positive delay: whole seconds above zero that still fit a safe count of milliseconds, or an
// IMF-fixdate (`Sun, 06 Nov 1994 08:49:37 GMT`) still ahead of the host's clock. Only spaces and tabs around it are trimmed. The date's hour
// must be 00-23 and its minute and second 00-59 - a leap second `60` is refused too, although the shared reading allows it at 23:59 - and
// then the shared reading (answer-evidence.js RAW_REQUEST.asksWait) holds it to a real calendar day on its own weekday and to `now()`, read
// once and only for such a date. The runtime's Date parser is never asked: it rolls `30 Feb` into March and `24:00:00` into the next day. A
// clock that throws or answers no finite time proves nothing ahead.
const MAX_DELAY_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
function validDelay(value, now) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 && value <= MAX_DELAY_SECONDS;
  if (typeof value !== 'string') return false;
  const text = value.replace(/^[ \t]+|[ \t]+$/g, '');
  if (/^[0-9]+$/.test(text)) return Number(text) > 0 && Number(text) <= MAX_DELAY_SECONDS;
  const date = IMF_FIXDATE.exec(text);
  if (!date || Number(date[1]) > 23 || Number(date[2]) > 59 || Number(date[3]) > 59) return false;
  return RAW_REQUEST.asksWait(text, () => { try { return typeof now === 'function' ? now() : NaN; } catch { return NaN; } });
}

// Whether the answer asks ONE valid positive delay. A real Node adapter stamps every Retry-After line the reply carried (answer-evidence.js
// answerRetryAfter; send-hooks.js governCapture): then exactly one line must be there and be valid, and the merged header view - which keeps
// the first of two lines - is never read instead. An answer no adapter stamped (a host's request function, a test double) is read from its
// headers: the name in any one spelling (two spellings conflict), a single value or a list of exactly one.
function asksPositiveWait(res, now) {
  const stamped = answerRetryAfter(res);
  if (stamped !== null) return stamped.length === 1 && validDelay(stamped[0], now);
  const headers = isObject(res) ? res.headers : undefined;
  const values = isObject(headers) ? Object.keys(headers).filter((name) => name.toLowerCase() === 'retry-after').map((name) => headers[name]) : [];
  if (values.length !== 1) return false;
  const value = Array.isArray(values[0]) ? (values[0].length === 1 ? values[0][0] : null) : values[0];
  return validDelay(value, now);
}

// Whether a 401 came cut short: an own `incompleteResponse` or `error` that is set, or that only a getter would tell (none is run). Both stock
// adapters pair a cut with an error, which the client never classes; a 401 marked cut alone is no whole refusal either.
function cutShort(res) {
  try {
    return ['incompleteResponse', 'error'].some((key) => { const d = isObject(res) ? Object.getOwnPropertyDescriptor(res, key) : undefined; return d !== undefined && (!('value' in d) || Boolean(d.value)); });
  } catch { return true; }
}
function classify(status, body, res, history, now) {
  const doubted = !isObject(history) || history.earlierAmbiguous !== false;
  if (status === 401) return doubted || cutShort(res) ? 'unknown' : 'definitive';
  if (status === 408) return 'unknown';
  const envelope = status === 429 || status === 500 ? envelopeOf(body) : null;
  if (status === 429) {
    if (envelope && CUSTOMIZATION_LOCK_CODES.has(envelope.code)) return 'lock';
    return envelope && PROTECTION_CODES.has(envelope.code) && !doubted && asksPositiveWait(res, now) ? 'protection' : 'unknown';
  }
  if (status === 500) return envelope && envelope.code === DEADLOCK_CODE && envelope.message !== null && VICTIM_TRAILER.test(envelope.message) && !doubted ? 'victim' : 'unknown';
  return status >= 500 || !(status >= 400) ? 'unknown' : 'definitive';
}

/**
 * The HTTP client's question (http-client.js `classed`), asked of each unsuccessful answer to a governed publish: `res` the port's answer
 * (`statusCode`, `headers`, `body` as it came), `history` the client's account of the sends so far (`earlierAmbiguous`), `now` the host's
 * clock (the client's own `now`, never this process's). Answers the class, and keeps it on `history` for the build's stop to read (classOf).
 */
function rule(res, history, now) {
  const classed = classify(res.statusCode, res.body, res, history, now);
  if (isObject(history) && Object.isExtensible(history)) Object.defineProperty(history, CLASSED, { value: classed, enumerable: false });
  return classed;
}

/**
 * The class the client gave the last answer of a governed publish that failed, read back from what the build was handed: an SDK error
 * (its chain of causes, whose body carries the send's history), a raw publish's answer, or an error that carries one under
 * PUBLISH_RESPONSE; where the body could not carry the history (empty, or not JSON), the session's own account of that send, kept on the
 * error whatever its body (GOVERNED_EVIDENCE). Where nothing it holds carries either - a publish the session did not govern (a page's) -
 * the first answer found in it is classed here as one whose earlier sends are not
 * known: the lock stays the lock, a 4xx other than 401, 408 and 429 stays definitive, and nothing is a deadlock victim or service
 * protection, which only the client's account of its sends can show. No answer at all (a transport failure) is 'unknown'.
 */
const PUBLISH_RESPONSE = Symbol.for('power-platform-skills.model-apps.publish-response');
function classOf(failure, owner) {
  // The invocation that made the publish kept, privately, that this very failure was its 401 refused before it ran (send-hooks.js refusedFor).
  if (owner !== undefined && refusedFor(owner, failure)) return 'definitive';
  const seen = new Set();
  const queue = [failure];
  let answered = null;
  while (queue.length) {
    const item = queue.shift();
    if (!isObject(item) || seen.has(item)) continue;
    seen.add(item);
    const history = item[HTTP_SEND_HISTORY];
    if (isObject(history) && typeof history[CLASSED] === 'string') return history[CLASSED];
    // The session's own account of the one send that failed this publish (sdk-session.js `settled`), whatever its body was.
    const told = Object.getOwnPropertyDescriptor(item, GOVERNED_EVIDENCE);
    if (told && typeof told.value === 'string') return told.value;
    // A raw answer is `{ status, headers, body }`; the SDK's ConnectionError holds the status and, as its `cause`, the parsed body.
    const status = [item.statusCode, item.status].find((s) => Number.isInteger(s) && s > 0);
    if (!answered && status) answered = { status, body: item.body !== undefined ? item.body : item.cause, res: item };
    for (const next of [item[PUBLISH_RESPONSE], item.cause, item.body, item.thrown, item.error]) if (isObject(next)) queue.push(next);
  }
  return answered ? classify(answered.status, answered.body, answered.res, null, () => NaN) : 'unknown';
}

// Whether a governed publish that failed with `failure` may still have been applied, and so is owed: the customization lock's refusal and
// every answer that proves nothing. A deadlock victim, a service protection refusal and a definitive refusal take the path they always took.
const leftOpen = (failure, owner) => !notDispatchedFor(owner, failure) && ['lock', 'unknown'].includes(classOf(failure, owner));
const lockHeld = (failure, owner) => classOf(failure, owner) === 'lock';

module.exports = { rule, classOf, leftOpen, lockHeld, envelopeOf, LOCK_ADVICE, PUBLISH_RESPONSE, VICTIM_TRAILER };
