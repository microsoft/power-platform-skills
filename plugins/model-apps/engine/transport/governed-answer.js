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
//   victim       500 + 0x80044150 + a message ENDING in the SQL deadlock      up to 3 more,         takes the path a refused
//                victim's diagnostic (VICTIM_TRAILER), no earlier send in      3 s, 6 s, 12 s        publish always took (its targets
//                doubt                                                         (http-client.js)      published again on their own), and
//                                                                                                    never says that nothing was
//                                                                                                    published (deadlocked, below)
//                or 500 + 0x80040255 + the words of a swallowed deadlock
//                (http-client.js swallowedDeadlock), under the same rule
//   protection   429 + a service protection code + a valid positive delay     the client's own      the client's throttle handling;
//                (whole seconds > 0, or an HTTP date still ahead) + no         bounded throttle      a wait the run's budget declines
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
// Retry-After: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after (delay-seconds, or an HTTP date in any of its three
// forms: `Sun, 06 Nov 1994 08:49:37 GMT`, and the obsolete `Sunday, 06-Nov-94 08:49:37 GMT` and `Sun Nov  6 08:49:37 1994`).

const { isBytes } = require('../support/bytes.js');
const { UTF8_MODES, decodeUtf8 } = require('../support/utf8.js');
const { CUSTOMIZATION_LOCK_CODES, GOVERNED_EVIDENCE, refusedFor, notDispatchedFor } = require('./send-hooks.js');
const { answerRetryAfter, RAW_REQUEST } = require('./answer-evidence.js');
const { swallowedDeadlock } = require('./http-client.js');

const CLASSED = Symbol('the class of a governed publish answer');
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const DEADLOCK_CODE = '0x80044150';
const VICTIM_TRAILER = /(?:^|\s)CRM ErrorCode:\s*-?\d+\s+Sql ErrorCode:\s*-2146232060\s+Sql Number:\s*1205\s*$/i;
const PROTECTION_CODES = Object.freeze(new Set(['0x80072321', '0x80072322', '0x80072326']));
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

// Whether ONE Retry-After value is a valid positive delay: whole seconds above zero that still fit a safe count of milliseconds, or an HTTP
// date still ahead of the host's clock, in any of the three forms a recipient accepts (https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7):
//   Sun, 06 Nov 1994 08:49:37 GMT     Sunday, 06-Nov-94 08:49:37 GMT     Sun Nov  6 08:49:37 1994
// Only spaces and tabs around it are trimmed. A date is read by the shared parser (answer-evidence.js RAW_REQUEST.asksWait), by which the
// client also takes an obsolete one's wait (send-hooks.js dueOf): it holds the date to a real calendar day on its own weekday and to
// `now()`, read once and only for such a date. A leap second (`:60`) is refused here, although that parser allows it at 23:59. The runtime's
// Date parser is never asked: it rolls `30 Feb` into March and `24:00:00` into the next day. A clock that throws or answers no finite time
// proves nothing ahead.
const MAX_DELAY_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1000);
function validDelay(value, now) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 && value <= MAX_DELAY_SECONDS;
  if (typeof value !== 'string') return false;
  const text = value.replace(/^[ \t]+|[ \t]+$/g, '');
  if (/^[0-9]+$/.test(text)) return Number(text) > 0 && Number(text) <= MAX_DELAY_SECONDS;
  if (/:60\b/.test(text)) return false;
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
  if (status === 500) return envelope && envelope.message !== null && !doubted && ((envelope.code === DEADLOCK_CODE && VICTIM_TRAILER.test(envelope.message)) || swallowedDeadlock(envelope)) ? 'victim' : 'unknown';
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
  const { classed, answered } = answerIn(failure);
  if (answered && answered.refusedWhole) return classify(answered.status, answered.body, answered.res, null, () => NaN) === 'lock' ? 'lock' : 'definitive';
  return classed || (answered ? classify(answered.status, answered.body, answered.res, null, () => NaN) : 'unknown');
}
// WHAT PROVES A REFUSAL, stated here for every place that says a write was refused, was not applied or is not published, or that sends it again:
// a status and a body the service ANSWERED with, never a number found on something else. Five things are such an answer:
//   { status: 403, headers, body }                                                 a raw one, as the HTTP client or a host's port hands it over
//   { code: 'CONNECTION_ERROR', statusCode: 403, url, cause: <the parsed body> }   the SDK's error for one (an empty body leaves no `cause`)
//   { code: 'VERSION_CONFLICT' } or { code: 'APP_MAIN_FORM_PUBLISH_CONFLICT' }    the SDK's typed error for a 412, which holds no status: the request's own
//                                                                                  guard, or that of the change set an app's guarded publish is sent in
//   an error that carries a raw one under PUBLISH_RESPONSE                         the plugin's own, for a publish it sent itself
//   { code: 'CONNECTION_ERROR', statusCode: 500, url: '<...>/$batch', message }    the SDK's error for a change set the service answered whole and refused, where
//                                                                                  the status is the refused part's (ROLLED_BACK below)
// and these are not, whatever number they hold:
//   Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', statusCode: 403 })   a request that ended without a whole answer
//   { code: 'CONNECTION_ERROR', statusCode: 0, cause }                             the SDK's error for no answer (`cause`: the error above), or
//                                                                                  for a success that holds an error (`cause`: that body)
//   { error: { message: '...', status: 403 } }                                     a status written INSIDE an answer
// So below an answer, or an SDK error that says there was none, only the marks the client and the session put there are read.
// A change set is one transaction: a whole answer that refuses one part of it says that nothing of it was committed, WHATEVER that part's status - a 500 or a 429 proves
// nothing of a publish sent alone. An app that holds an exact Main-form list is published so (a guard on its version, then PublishXml). The SDK raises this error only for an
// answer it read whole, and leaves a 5xx AROUND the change set, a cut answer and no answer unknown (statusCode 0), in other words:
//   HTTP 500 from https://<org>/api/data/v9.0/$batch: The guarded publish of app '<id>' was refused and rolled back: POST /PublishXml answered HTTP 500 0x80040216: <words>. Nothing was ...
// Only the SDK's own part of the text is read, from its start. The customization lock inside one stays the lock.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#change-sets
const ROLLED_BACK = /^HTTP (\d{3}) from \S+\/\$batch: [A-Z][a-z ]+ of app '[^']+' was refused and rolled back: [A-Z]+ \S+ answered HTTP \1\b/;
const rolledBack = (item, status) => typeof item.url === 'string' && item.url.endsWith('/$batch') && (ROLLED_BACK.exec(String(item.message)) || [])[1] === String(status);
const ANSWERED_412 = new Set(['VERSION_CONFLICT', 'APP_MAIN_FORM_PUBLISH_CONFLICT']);
function wholeAnswerOf(item) {
  if (ANSWERED_412.has(item.code)) return { status: 412, body: undefined, res: item };
  const status = [item.statusCode, item.status].find((s) => Number.isInteger(s) && s > 0);
  if (item.code === 'CONNECTION_ERROR') return { status: status || 0, body: item.cause, res: item, refusedWhole: rolledBack(item, status) };
  return status && !(item instanceof Error) && 'body' in item ? { status, body: item.body, res: item } : null;
}
// What a failure holds of its answer, down its chain of causes and carried answers: the class it was given (`classed`), else the first
// answer (`answered`: `{ status, body, res }`, null for none) and the client's account of its sends (`history`, null for none).
function answerIn(failure) {
  const seen = new Set();
  const queue = [failure];
  let answered = null;
  let history = null;
  let ended = false;
  while (queue.length) {
    const item = queue.shift();
    if (!isObject(item) || seen.has(item)) continue;
    seen.add(item);
    const whole = ended ? null : wholeAnswerOf(item);
    if (whole) { ended = true; if (whole.status) answered = whole; }
    if (item[Symbol.for('power-platform-skills.model-apps.sdk-unknown-publish')] === true) return { classed: 'unknown', answered, history };
    const account = item[HTTP_SEND_HISTORY];
    if (isObject(account) && typeof account[CLASSED] === 'string') return { classed: account[CLASSED], answered, history, account };
    if (isObject(account) && history === null) history = account;
    // The session's own account of the one send that failed this publish (sdk-session.js `settled`), whatever its body was.
    const told = Object.getOwnPropertyDescriptor(item, GOVERNED_EVIDENCE);
    if (told && typeof told.value === 'string') return { classed: told.value, answered, history };
    for (const next of [item[PUBLISH_RESPONSE], item.cause, item.body, item.thrown, item.error]) if (isObject(next)) queue.push(next);
  }
  return { classed: null, answered, history };
}
/** The status the service answered this failure with, or 0 when it holds no answer (the rule above). */
const answeredStatusOf = (failure) => (answerIn(failure).answered || { status: 0 }).status;

// Whether a governed publish that failed with `failure` may still have been applied, and so is owed: the customization lock's refusal and
// every answer that proves nothing. A deadlock victim, a service protection refusal and a definitive refusal take the path they always took.
const leftOpen = (failure, owner) => !notDispatchedFor(owner, failure) && ['lock', 'unknown'].includes(classOf(failure, owner));
const lockHeld = (failure, owner) => classOf(failure, owner) === 'lock';

/**
 * Whether SQL chose a send of the publish that failed with `failure` as a deadlock victim. Such a publish may be made again (provedUnapplied, leftOpen), but it
 * is no proof that nothing was published: of 19 tables whose publish was answered so, one form read back published (http-client.js, MEASURED), and the other form of the answer says itself that it may have been committed. So a line about the
 * published copy never says that the old one is still served (retry-policy.js publishedCopy).
 */
function deadlocked(failure) {
  const { classed, history, account = history } = answerIn(failure);
  return classed === 'victim' || (account !== null && account.deadlocked === true);
}

/**
 * Whether the failure of a publish the session did NOT govern (a page's: features/app/genpage-backend.js) proves that nothing was applied - or, for a deadlock
 * victim, that it is safe to send again (deadlocked, above) - so the publish may be made again. Beside what classOf proves of it: a send the transport never dispatched, or a lease refused (write-outcome.js
 * rawUnstarted); and, by the client's own account of its sends - on the answer's body, with no class where nothing governed them - a deadlock
 * victim and a service protection refusal, whatever delay it named, neither after a send in doubt. A 401 needs no account: the client sends a
 * publish again after nothing but a refusal, so the send before a 401 was refused too. Everything else - no answer, a cut one, a 408, any other
 * 5xx or 429 - may sit in front of a publish that ran.
 */
function provedUnapplied(failure) {
  if (['definitive', 'victim', 'protection'].includes(classOf(failure)) || require('./write-outcome.js').rawUnstarted(failure)) return true;
  const { answered, history } = answerIn(failure);
  if (answered === null || (history !== null && history.earlierAmbiguous !== false)) return false;
  if (answered.status === 401) return !cutShort(answered.res);
  if (history === null) return false;
  const envelope = answered.status === 429 ? envelopeOf(answered.body) : null;
  return (envelope !== null && PROTECTION_CODES.has(envelope.code)) || classify(answered.status, answered.body, answered.res, history, () => NaN) === 'victim';
}

module.exports = { rule, classOf, answeredStatusOf, leftOpen, lockHeld, provedUnapplied, deadlocked, envelopeOf, LOCK_ADVICE, PUBLISH_RESPONSE, VICTIM_TRAILER };
