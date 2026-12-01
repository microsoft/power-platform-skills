'use strict';
// The build's retry policy: when a failure is worth running the whole build again for.
//
// This is the policy with nothing of Node in it, bound for engine/transport/retry-policy.js: the one reader that parses a URL
// (publishLockRefusalOf) takes the engine's `url` port (engine/ports/url.js) as its second argument. scripts/lib/retry-policy.js is
// its Node binding and hands it Node's parser, so every caller keeps the one-argument function it had.
//
// buildModelApp (build-model-app.js) runs every phase again — up to three more times, after a back-off — when a halt looks transient. The build is idempotent, so that is
// safe, but it is not free, and it blames the service in the log. So it must be decided from what the SERVICE said, never from what the maker named: a halt's message quotes
// views, roles, personas, flows, pages, source files and workspace folders, and "SQL Timeout Reader" is a legal name for any of them. Matching the text of a halt used to be the
// whole decision, and a deterministic refusal that happened to quote such a name was run four times.
//
// THE RULE, in the order it is applied (`judgeFailure`). The failure is the halt and the chain of `cause`s behind it, outermost first:
//   1. NEVER. Any error in the chain that says `transient: false`, however deep: a refusal a run again cannot change, an outcome that must not be sent again, a prerequisite.
//      It wins over everything below, a 503 included. So does an SDK error whose code says a write's outcome is unknown (OUTCOME_UNKNOWN_CODES).
//   2. STATUS. The HTTP status the service answered — 429 (throttled) and 502, 503, 504 (the gateway or the service is down or behind) — on any error of the chain. The SDK's own
//      ConnectionError carries it as `statusCode`, and 0 for a failure of the transport. See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits
//      and https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors
//   3. CODE. A condition the service names by the `error.code` of its answer — the OData error the SDK keeps, as the cause of its ConnectionError, or the one the engine's own failure records of an answer
//      it read with a request of its own (serviceFailure's `answered`) — is run again on any status: a customization or
//      solution lock, SQL giving up waiting, a concurrent request on the same record (TRANSIENT_SERVICE_CODES), the lag of a column the build has only just created (the spec says which are its), and a SQL
//      deadlock victim (isDeadlockVictimAnswer: the generic SQL error code AND, in the service's own answer, the platform's deadlock signature). Never the words beside a code on their own: see 5.
//   4. TRANSPORT. A timeout or a reset of the connection. The HTTP client puts Node's own `code` on the error it throws for a request that failed, and the SDK keeps that error as the cause of its ConnectionError of status 0: when the
//      failure carries a code, THE CODE DECIDES — one of TRANSPORT_CODES is a blip, and any other (a certificate that does not verify: ERR_TLS_CERT_ALTNAME_INVALID, UNABLE_TO_VERIFY_LEAF_SIGNATURE, …; an unknown host) is not,
//      whatever words come beside it: a certificate quotes the host and the names it carries, and a name can spell a reset. Only a failure with no code (a transport that reports none; the sentence an SDK error wraps around a
//      failed publish) is read by its words, and there a certificate's own phrases (CERTIFICATE_WORDS) are read first. A transport failure for another reason is not a blip.
//   5. A PERMANENT STATUS. Any other HTTP status in the chain — a 400, 401, 403, 404, 409, 412, a 500, and the 200 of an answer the SDK could not use — is a verdict, and nothing in the answer's WORDS
//      can undo it: a service echoes what the maker named (the table in "does not contain the attribute", the privilege derived from it in "missing prvRead…", the segment of a url), and a table's
//      logical name is one word that can be any word — `contoso_customizationlockexception` is a valid one — so a rule that finds a transient-sounding word anywhere in an answer runs a build four times
//      for a 403. A failure that carries such a status is never run again, whatever its message says.
//   6. TYPE. An error the SDK or the plugin types — a string `code` that is not CONNECTION_ERROR and not a transport code: VALIDATION_ERROR, VERSION_CONFLICT, ARTIFACT_NOT_FOUND,
//      APP_SOURCE_PATH, a file system error (ENOENT, EACCES) — is a refusal, whatever its message quotes, and no text is read from the chain. (A typed error that also carries a
//      throttle status is still the service's answer: 2 comes first. And an SDK error that only WRAPS a failed publish — WRAPPED_SERVICE_CODES — is not a refusal: what it embeds is read as the failure it came
//      from — its status — and nothing of the sentence around it: see there.)
//   7. WORDS. Only for a failure that carries NO HTTP status at all — a plain error, or the words a helper reported by value — the service's own words: what an error DECLARES as such
//      (`retryText`, outermost declaration), or else the message of each error in the chain that is not a BuildHalt — a halt's message is the plugin's own, and is never read. The words themselves
//      are build-model-app.js's (isTransientHalt). They are the fallback for what has no structure, never a second opinion on what has.
//
// WHAT RAISES A POLICY, where a failure is raised:
//   - a halt is raised with `retry: RETRY.NEVER` (a refusal of the spec, an identity or ownership conflict, an approval, a prerequisite, a local file) or with a policy decided from the failure
//     it wraps (`retry: retryPolicyFor(error)` / `...retryFrom(error)`), which is NEVER for a failure that says so or is typed, and SERVICE otherwise. `recoverable` is not a retry decision:
//     it says a re-run of the phase can continue, not that the service will have recovered.
//   - an error the build's engine raises itself is made by `refusal(message)` (deterministic: the spec, the environment's state, a local file) or `serviceFailure(message, …)` (the plugin's
//     words around a failure of the service — and, for an answer the engine read with a request of its own, that answer's OData error, `answered`, which rule 3 reads as it reads the SDK's).
//     tests/halt-retry-policy.test.js enumerates every halt in the sources and holds each to a table, so a halt added without a policy fails there.
// An error that carries none of this — an SDK or transport error that reaches the build as it is — is read by the rule above, as it always was.
// The platform's signature of a SQL deadlock victim, the one the HTTP client already sends requests again on (engine/transport/http-client.js): `Sql Number: 1205`.
// Taken from the engine's policy itself, not its Node wrapper (lib/sdk-http-client.js): the policy reads nothing of a socket or a
// token, so neither is loaded for it. Its publish test reads a URL with the parser it is handed (the `url` port).
const { SQL_DEADLOCK_VICTIM, HTTP_RETRY_AFTER, isPublishRequest } = require('../../../engine/transport/http-client.js');
// The policies themselves are the engine's (an engine feature raises failures that carry one); this is the same frozen object.
const { RETRY } = require('../../../engine/support/retry.js');
// An error that says a run again cannot change it (`refusal` makes one; `neverRetry` marks one that exists): engine/support/refusal.js, re-exported below.
const { refusal, neverRetry } = require('../../../engine/support/refusal.js');
const { requirePorts } = require('../../../engine/support/required-ports.js');

// The statuses a run again can ride out. 429 is the service's throttle; 502, 503 and 504 are the answers of a gateway or a service that is down or overloaded, never a verdict on the request.
const TRANSIENT_STATUSES = Object.freeze(new Set([429, 502, 503, 504]));
const isTransientStatus = (status) => TRANSIENT_STATUSES.has(status);

// The system errors of a connection that was reset or timed out, and undici's own, as Node reports them.
// See https://nodejs.org/api/errors.html#common-system-errors
const TRANSPORT_CODES = Object.freeze(new Set([
  'ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]));
// What the plugin's own HTTP layer and Node say when a request is reset or times out (lib/dataverse-auth.js makeRequest, lib/sdk-http-client.js):
//   Request failed: read ECONNRESET          Request failed: connect ETIMEDOUT 10.0.0.1:443        Request timed out        socket hang up
//   Connection closed before the response completed       Response aborted before it completed       Response failed before it completed: aborted
//   Client network socket disconnected before secure TLS connection was established       (a reset in the middle of the TLS handshake)
// The same list lib/sdk-http-client.js (TRANSIENT_TRANSPORT_FAILURE) sends a request again for — that file is copied into the pcf plugin, which has no policy, so the two are kept equal by a test
// (tests/sdk-http-client.test.js): the build and the client call the same failures a blip, and a certificate that does not verify, a host that does not exist and a refused connection are neither's.
const TRANSPORT_WORDS = /\b(?:ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN)\b|socket hang up|timed out|Connection closed before the response completed|Response (?:aborted|failed) before it completed|Client network socket disconnected before secure TLS connection was established/i;
// What Node and OpenSSL say when a certificate does not verify (lib/sdk-http-client.js, CERTIFICATE_FAILURE, which this equals): a failure with no code is read for these before it is read for a reset, because the names a certificate carries
// — and Node quotes — can be any text. Each phrase has a space or a slash in it, which no host name has.
const CERTIFICATE_WORDS = new RegExp([
  'unable to verify the (?:first|leaf) certificate',
  'unable to get (?:local )?issuer certificate',
  'self[- ]signed certificate',
  'certificate (?:has expired|is not yet valid|revoked|not trusted|rejected|signature failure|chain too long|verify failed)',
  'invalid CA certificate',
  "does not match certificate's altnames",
].join('|'), 'i');

// The SDK errors that are typed and are still the service's to explain: the SDK words a sentence of its own around the error it caught and puts that error's message inside it, without
// attaching it as a cause. `enrichDefaultViews` does so when the publish of the views it has saved fails (a build without --publish):
//   enrichDefaultViews: 2 view(s) on 'contoso_task' were saved but the publish FAILED, so none of them is live (HTTP 503 from https://<org>/api/data/v9.2/PublishXml: Service Unavailable). Re-publish the entity to make them visible; the saves themselves are unaffected.
// That is not a refusal: the answer inside says whether a run again can help (a 503, a customization lock), as it did when the build read the whole message. So rule 4 leaves these codes alone — but ONLY the answer
// inside is read, never the sentence around it: it names the maker's table, and a logical name has no space in it for a phrase to be read out of, yet it can be a word of the rule (`contoso_customizationlockexception`
// is a valid name, and the rule matches that word anywhere, in any case). So the sentence is taken apart, anchored at both ends on the SDK's own fixed words, and what is inside the parentheses is read exactly as the
// ConnectionError it came from is: `HTTP <status> from <url>: <the service's words>`, or `Transport failure reaching <url>: <the transport's words>` for status 0 (lib/maker-sdk.js, ConnectionError). The status decides
// first, then a reset, then the words after the url — never the table, never the url. A sentence that does not read this way (another wording, an answer that does not open as a ConnectionError does, a table or an url
// with a space in it, where nothing says where the answer starts) FAILS CLOSED: it is a typed refusal like any other, and nothing in it is read. A change of the sentence in a later SDK is caught by
// tests/halt-retry-policy.test.js, which has the real bundle build it.
const WRAPPED_SERVICE_CODES = Object.freeze(new Set(['ENRICH_DEFAULT_VIEWS_PUBLISH_FAILED']));
const WRAPPER_SENTENCE = /^enrichDefaultViews: \d+ view\(s\) on '[^'\s]*' were saved but the publish FAILED, so none of them is live \(([\s\S]+)\)\. Re-publish the entity to make them visible; the saves themselves are unaffected\.$/;
const EMBEDDED_ANSWER = /^(?:HTTP (\d{3}) from|Transport failure reaching) (\S+): ([\s\S]*)$/;

// The errors that are typed and WRAP a failure they carry as their `cause` — attached NOT enumerably (the SDK's attachCause, a native Error's `cause`), which
// causeChain reads all the same — so what decides is that failure, never the wrapper's code or its words (which name what the maker named). One today:
// WEB_RESOURCE_UNVERIFIED, the SDK's error for a web resource it wrote whose PUBLISHED content it could not confirm, and the build's own error around it
// (lib/sdk-build.js, unconfirmedWebResource). The row exists; a run again writes its content again by id (the page manifest: unless its published copy
// already holds that content, which it keeps). So:
//   - it carries a failure — its publish's, or that of the read-back of what was published: that failure is judged by the rule above, a lock refusal (429
//     `0x80071151`), a 503 or a reset is run again, a 400, 401, 403, 404, a 412 (the SDK's typed VERSION_CONFLICT) or another typed refusal is not;
//   - it carries none: the read-back answered content that is not what was written, or no content — the write did not apply, or whether it did is
//     unknown, and nothing in it is a verdict on the request. It is run again (`unconfirmed`, below).
const CAUSE_WRAPPER_CODES = Object.freeze(new Set(['WEB_RESOURCE_UNVERIFIED']));

// How far down the chain of causes the decision looks. Deeper than any failure the build raises (a halt, a step's wrapper, the SDK's error, the system error under it).
const MAX_CHAIN = 8;

// The SDK's errors for a write it SENT and whose answer it lost: the write may have committed, and the SDK never sends it again. Each keeps the
// failure the write met — a 503, a 429, a reset — as its `cause` (and a status of its own), which rule 2 or 4 would read as "run the build again":
// that is the re-send the SDK refuses to make, so these are NEVER, as an explicit `transient: false` is (rule 1). Typed by the bundled SDK:
//   UPSERT_OUTCOME_UNKNOWN       upsertRecord: "the row MAY have been written; never re-read or re-sent"
//   APP_UPDATE_OUTCOME_UNKNOWN   an app update whose change set's answer proves nothing
//   BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN / BPF_DEACTIVATE_OUTCOME_UNKNOWN / BPF_REACTIVATE_OUTCOME_UNKNOWN
//                                a process step whose effect could not be confirmed; inspect it, do not replay it
//   ARTIFACT_CREATE_OUTCOME_UNKNOWN
//                                a form or view create whose answer was lost (its cause the transport's reset): the row may exist at the
//                                id the create sent, so a rerun must compare that id first — a whole-build retry would mint a new one. The build
//                                raises the same code itself for an ordinary create answered 502/503/504 or ended by a timeout or a reset
//                                that the SDK cannot see as lost (lib/push-outcome.js unansweredCreateHalt; unansweredCreateOf below)
const OUTCOME_UNKNOWN_CODES = Object.freeze(new Set(['UPSERT_OUTCOME_UNKNOWN', 'APP_UPDATE_OUTCOME_UNKNOWN',
  'BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN', 'BPF_DEACTIVATE_OUTCOME_UNKNOWN', 'BPF_REACTIVATE_OUTCOME_UNKNOWN', 'ARTIFACT_CREATE_OUTCOME_UNKNOWN']));

// An error the plugin words around a failure of the service: `status` is the HTTP status the service answered, `words` its own words about it (the only text the decision reads of this
// error), `cause` the failure itself. What the message quotes of the maker's is the plugin's, and does not decide.
// `answered` is the OData `error` of the answer itself, for a failure of a request the plugin sent and read on its own (lib/entity-provision.js statusError): the answer
//   { "error": { "code": "0x80044151", "message": "SQL timeout expired." } }
// is recorded as its `code` and its `message` — the only two members the rule ever reads (answeredErrorOf, isDeadlockVictimAnswer), each kept only when it is a string — so the code decides here exactly as it
// does for the same answer reaching the build as the SDK's ConnectionError, which keeps the body as its cause. An `answered` that is not an object (a string, a list) records nothing, and a code that is only
// MENTIONED — in the message, in the plugin's sentence — is not the code. The record is not one of the error's enumerable properties, so the error prints, serializes and compares as it did.
const RECORDED_ANSWER = Symbol('the OData error of an answer the plugin read itself');
function serviceFailure(message, { status, words, cause, answered } = {}) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  if (Number.isInteger(status) && status > 0) error.statusCode = status;
  if (words !== undefined) error.retryText = String(words);
  if (isObject(answered) && !Array.isArray(answered)) {
    const recorded = {};
    if (typeof answered.code === 'string') recorded.code = answered.code;
    if (typeof answered.message === 'string') recorded.message = answered.message;
    Object.defineProperty(error, RECORDED_ANSWER, { value: Object.freeze(recorded), enumerable: false });
  }
  return error;
}
// What serviceFailure recorded of an answer, or null for any other error.
const recordedAnswerOf = (error) => (Object.prototype.hasOwnProperty.call(error, RECORDED_ANSWER) ? error[RECORDED_ANSWER] : null);

// A result that reports a failure by value carries the failure as a non-enumerable `cause` (withCause, engine/support/with-cause.js).
const { withCause } = require('../../../engine/support/with-cause.js');

const isHalt = (error) => !!error && error.name === 'BuildHalt';
const isObject = (value) => !!value && typeof value === 'object';
const isConnectionError = (error) => error.code === 'CONNECTION_ERROR';
const typedCode = (error) => (typeof error.code === 'string' && error.code ? error.code : null);
const messageOf = (error) => (typeof error.message === 'string' ? error.message : '');

// An SDK error that carries a failed request's answer in its message (WRAPPED_SERVICE_CODES) — the code alone says nothing of whether that answer can be read.
const wrapsServiceFailure = (error) => WRAPPED_SERVICE_CODES.has(typedCode(error));
// An error that carries the failure it is about as its cause (CAUSE_WRAPPER_CODES): judged by that cause, and by nothing of its own.
const wrapsCause = (error) => CAUSE_WRAPPER_CODES.has(typedCode(error));
// What such an error embeds, as { status, answer }: the status the service answered (0 for a failure of the transport) and the words after the url — or null when the sentence is not the one the SDK words (see
// WRAPPED_SERVICE_CODES), and then nothing of it is read.
function embeddedFailure(error) {
  const sentence = wrapsServiceFailure(error) ? WRAPPER_SENTENCE.exec(messageOf(error)) : null;
  const answer = sentence ? EMBEDDED_ANSWER.exec(sentence[1]) : null;
  return answer ? { status: answer[1] === undefined ? 0 : Number(answer[1]), answer: answer[3] } : null;
}
const embeddedStatus = (error) => (embeddedFailure(error) || { status: 0 }).status;

// The errors of a failure, outermost first: the error and its causes. A cause that is not an object (a response body held as a string) ends it; so does an SDK ConnectionError that
// carries an HTTP status, whose `cause` is the response body and not an error — and a body is never read as one.
function causeChain(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (isObject(current) && !seen.has(current) && chain.length < MAX_CHAIN) {
    seen.add(current);
    chain.push(current);
    current = isConnectionError(current) && current.statusCode > 0 ? null : current.cause;
  }
  return chain;
}

// The words an SDK ConnectionError opens with, cut off: only the service's answer is left. The lead is rebuilt from the error's own `statusCode` and `url` and cut only when the message
// really begins with it, as lib/solution-settings.js does; a message that does not is read whole, since nothing proves which part is the url.
//   HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.2/roles?$filter=name eq 'SQL Timeout Reader': Sql error: Generic SQL error. Sql Number: 1205
//   Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/$batch: Request failed: read ECONNRESET
function answerOf(error) {
  const embedded = embeddedFailure(error);
  if (embedded) return embedded.answer;
  let message = messageOf(error);
  if (isConnectionError(error) && typeof error.url === 'string' && Number.isInteger(error.statusCode)) {
    // The v2 SDK keeps a transport's own text out of the message — it can quote request details — and puts it, with the same lead,
    // in the non-enumerable `diagnosticMessage` (the transport's error stays the `cause`):
    //   message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/$batch.
    //   diagnosticMessage  Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.2/$batch: Request failed: read ECONNRESET
    // The words decide a failure with no code, so they are read from there, as they were read from the message before.
    if (error.statusCode <= 0 && message === `Transport failure reaching ${error.url}.` && typeof error.diagnosticMessage === 'string') message = error.diagnosticMessage;
    const lead = error.statusCode > 0 ? `HTTP ${error.statusCode} from ${error.url}: ` : `Transport failure reaching ${error.url}: `;
    if (message.startsWith(lead)) return message.slice(lead.length);
  }
  return message;
}

// A failure of the transport, as an SDK ConnectionError of status 0 reports it, or as an SDK error that wraps one embeds it: there are no service words in it, only the transport's.
const isTransportFailure = (error) => (isConnectionError(error) && error.statusCode === 0) || (embeddedFailure(error) || {}).status === 0;

// A timeout or a reset of the transport. When the error the transport raised carries Node's code, the code decides — on the error itself, or, for an SDK ConnectionError of status 0, which keeps what the HTTP client threw as its `cause`,
// on that cause: one of TRANSPORT_CODES is a blip and any other code is final, whatever words come beside it. The words are read only when there is no code, and a certificate's own phrases before a reset's.
function isTransportBlip(error) {
  const code = typedCode(error);
  if (code && TRANSPORT_CODES.has(code)) return true;
  if (!isTransportFailure(error)) return false;
  const raised = isObject(error.cause) ? typedCode(error.cause) : null;
  if (raised && raised !== 'CONNECTION_ERROR') return TRANSPORT_CODES.has(raised);
  const words = answerOf(error);
  return !CERTIFICATE_WORDS.test(words) && TRANSPORT_WORDS.test(words);
}

// An error the SDK or the plugin has typed: its code says what it is, and what it is is not a service hiccup. The one exception is an SDK error that wraps a failed publish in a sentence this code can take apart
// (embeddedFailure): it is the service's answer, and is judged as such. One it cannot take apart is a refusal like any other.
const isTypedRefusal = (error) => !isHalt(error) && typedCode(error) !== null && !isConnectionError(error) && !TRANSPORT_CODES.has(typedCode(error)) && embeddedFailure(error) === null && !wrapsCause(error);

// The OData `error.code` of the answer an SDK ConnectionError carries — its `cause` is the response body, `{ "error": { "code": "0x80044151", "message": "SQL timeout expired." } }` — lower-cased (the platform writes
// them with either case: 0x8004F064, 0x80071151), or null when the error has no such body. Only the SDK's own ConnectionError for an answer (a status above 0) is read, and only the `code` field of the body's `error`:
// a code that is merely MENTIONED — in the message, in a name — is not the code, and a body that is not an OData error (a string, an HTML page from a gateway) holds none. The same answer read by a request of
// the plugin's own reaches the build as the engine's error around it, which records that `error` (serviceFailure's `answered`): it is read the same way, so a lock or a SQL timeout answered to the engine's own
// read or write is what it is when the SDK reads it.
function answeredErrorOf(error) {
  const recorded = recordedAnswerOf(error);
  if (recorded) return recorded;
  const body = isConnectionError(error) && error.statusCode > 0 && isObject(error.cause) ? error.cause : null;
  return body && isObject(body.error) ? body.error : null;
}
function serviceCodeOf(error) {
  const answered = answeredErrorOf(error);
  return answered && typeof answered.code === 'string' && answered.code ? answered.code.toLowerCase() : null;
}

// The conditions the service names by the code of its answer, and that a run again can ride out whatever status carries them: another customization or solution operation holds the lock, SQL gave up waiting, a
// concurrent request holds the record. These are the conditions the build's retry was always written for, which it used to find by their words anywhere in an answer (`CustomizationLockException`, "another solution
// install", "try again later", "SQL timeout", "concurrent Delete") — words the maker's own names can hold. Each is a code the platform documents, with its name there:
//   https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
// The SDK recognises the first (a 429 with this code) to re-send a business process flow write, and the live capture of a refused solution delete in sdk-http-client.test.js carries it. To add a condition, add its
// documented code here and a row to the list in tests/retry-policy.test.js; a code the platform does not document for it is a guess. NOT in this table, on purpose: the SQL deadlock victim. It shares the generic SQL error
// code (`0x80044150`) with every other SQL failure — a constraint, a value too long, a timeout of another kind — so the code alone would run each of them again; only its SQL number tells it apart (isDeadlockVictimAnswer, below).
const TRANSIENT_SERVICE_CODES = Object.freeze(new Set([
  '0x80071151', // SolutionConcurrencyFailure: the installation or removal of another solution is running — "Please try again later."
  '0x80071154', // ConcurrentOperationFailure: another concurrent operation is running — "Please try again later."
  '0x80090412', // EntityCustomizationLockException: an entity customization is running
  '0x8004f061', // CustomizationLockEx_BothUnknown: "Cannot start the requested operation because there is a customization running at this moment."
  '0x8004f062', // CustomizationLockEx_BlockedUnknown
  '0x8004f063', // CustomizationLockEx_BothKnownSame
  '0x8004f064', // CustomizationLockEx_BothKnownDifferent: "Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment."
  '0x8004f067', // CustomizationLockEx_BlockingUnknown
  '0x8004f077', // RACCannotAcquireCustomizationLock: "Another metadata process is in progress. Please try again later."
  '0x80044151', // unManagedidssqltimeouterror: "SQL timeout expired."
  '0x80048105', // CascadeOperationConcurrentRequested: "More than one concurrent {0} requests detected for an Entity {1} and ObjectTypeCode {2}."
  '0x80048116', // POAOperationConcurrentRequested: the same, for a principal's access to the object
]));

// A SQL deadlock victim: SQL Server chose the request's transaction as the victim of a deadlock and rolled it back, so the idempotent build can run again — as it did when the build read the words of a failure, and as the HTTP
// client and the SDK already send a request again where that is safe (lib/sdk-http-client.js). Deadlocks do happen under concurrent metadata work. Live-captured, an HTTP 500 whose body is
//   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
// which the SDK words as `HTTP 500 from <url>: Sql error: Generic SQL error. CRM ErrorCode: … Sql Number: 1205`. Two things make it one, and neither does alone:
//   - the CODE is the generic SQL error's, `0x80044150`, read from the `error.code` of the body (serviceCodeOf), never from text. Every SQL failure carries it, so it says only that SQL failed;
//   - the service's own ANSWER — what follows the url in the SDK's message (answerOf), so the maker's names in the url are not read; for an answer the engine read itself, the `message` it recorded of it
//     (serviceFailure's `answered`), never the plugin's sentence around it, which goes on after the answer and can quote a name there — ends in the platform's deadlock signature (SQL_DEADLOCK_VICTIM, the HTTP client's): the LAST SQL
//     number it gives is 1205. The platform writes its diagnostic after the SQL text, and the SQL text can quote what a maker named — a duplicate key quotes the value that collided — so a name that spells `Sql Number: 1205` in front of
//     the platform's own 2627 is a unique-key violation and not a deadlock, and a name that quotes another number in front of the platform's 1205 does not hide one:
//       …The duplicate key value is (Sql Number: 1205). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627
// The signature without that code is text that can say anything — a display name that reads as one, or a url the SDK echoes — and the code beside another SQL number (547 is a constraint, 1222 a lock timeout, 2627 a unique key) is a failure
// a run again cannot change. Everything else about this code stays final.
// See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const GENERIC_SQL_ERROR_CODE = '0x80044150';
const serviceWordsOf = (error) => {
  const recorded = recordedAnswerOf(error);
  if (recorded) return typeof recorded.message === 'string' ? recorded.message : '';
  return answerOf(error);
};
const isDeadlockVictimAnswer = (error) => serviceCodeOf(error) === GENERIC_SQL_ERROR_CODE && SQL_DEADLOCK_VICTIM.test(serviceWordsOf(error));

// The lag of a column the build has only just created. A view pushed moments after the relationship that adds its lookup is refused with a 400 whose answer says the table has no such attribute, and a run again succeeds
// (live-captured, from a view pushed right after the build created the relationship):
//   HTTP 400 from https://<org>/api/data/v9.0/savedqueries?$select=savedqueryid: The column, fetchxml, has invalid fetch.  Error : 'contoso_task' entity doesn't contain attribute with Name = 'contoso_projectid' and NameMapping = 'Logical' (look up …
// The metadata change had not reached the server that validates the fetch yet. It is the service's answer, so the code names it — QueryBuilderNoAttribute, "The specified attribute does not exist on this entity" (`0x80041103`),
// or InvalidFetchXml (`0x80040303`), the code of the validation that wraps it — and what the build adds is the one thing a code cannot say: that the column is one the SPEC creates (the message names the table and the
// column; `declares(table, column)` asks the spec). A column nobody declared is an authoring error and halts at once instead of spending three backoffs. The code of the wrapper has not been captured live: both documented
// codes for this failure are taken, and the pair of names the spec must declare is what keeps either from reading a real authoring error as lag.
const MISSING_ATTRIBUTE_CODES = Object.freeze(new Set(['0x80041103', '0x80040303']));
// Group 1 is the table, group 2 the column (both logical). `doesn.t` also accepts a typographic apostrophe, so a localized or reformatted rendering still matches.
const MISSING_DECLARED_ATTRIBUTE = /'([^']+)' entity doesn.t contain attribute with Name\s*=\s*'([^']+)'/i;

// The [table, column] an answer says is missing — for an answer whose code is one of MISSING_ATTRIBUTE_CODES and whose own message names them — or null. The answer's own message is read for the two names and for nothing else.
function missingAttributeOf(error) {
  const code = serviceCodeOf(error);
  const answered = code !== null && MISSING_ATTRIBUTE_CODES.has(code) ? answeredErrorOf(error) : null;
  const named = answered && typeof answered.message === 'string' ? MISSING_DECLARED_ATTRIBUTE.exec(answered.message) : null;
  return named ? [named[1], named[2]] : null;
}

// The lag of a TABLE the build has only just created. A view saved before the server that validates it has the new table's metadata is refused because it cannot resolve the table — live-captured, for the PATCH of a
// default view of a table created moments before (the request names the table through `returnedtypecode`, so the lag shows up as the table not resolving, where a request that left it out got the missing-attribute
// answer above):
//   HTTP 400 from https://<org>/api/data/v9.0/savedqueries(<id>)?$select=savedqueryid: Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml          (code 0x80040203)
// and the reads that follow it say the table is not in the cache yet (code 0x80041102):
//   The entity with a name = 'contoso_task' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075
// Measured live, the first of the two is not always the server lagging behind a correct request: the lag also reaches the READ of the view, which answers `returnedtypecode: "none"`, and the SDK's copy of the
// view then names no table, so the save it sends really carries returnedTypeCode 0 — and a plain fetch keeps that copy once a save of it has failed, so a resend of it is refused however long the build waits.
// The build therefore never edits or sends such a copy and replaces it on its next fetch (the SDK's enrichDefaultViews, answered by sdk-build.js defaultViewStop); it stops instead with DEFAULT_VIEW_NO_TABLE_CODE, nothing sent, and that stop is the
// same lag. With the copy guarded, the 0x80040203 answer is left for a copy that named its table and was still refused, which a run again also rides out.
// None of them says the request is wrong; a run again, once the cache has the table, succeeds. But the same words also describe a request that really names no table, so they are lag ONLY for a table ANY attempt of this
// invocation created (build-model-app.js keeps one `createdTables` set across its attempts), which the caller marks on the failure it raises (`freshTable`, the logical name — markFreshTable): the first answer names no table, so the mark is what ties it to the one the step was saving; the
// second names its table, and it must be the marked one, and so must the table the plugin's own stop names. Anything else stays final.
const SAVED_QUERY_NO_TABLE_CODE = '0x80040203';
const SAVED_QUERY_NO_TABLE = /Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml/i;
const METADATA_CACHE_CODE = '0x80041102';
// Group 1 is the table's logical name.
const TABLE_NOT_IN_CACHE = /The entity with a name = '([^']+)' with namemapping = 'Logical' was not found in the MetadataCache/i;
// The plugin's own stop before a default view whose copy names no table is sent: an Error with this `code` and `table` (the logical name of the table whose view it is).
const DEFAULT_VIEW_NO_TABLE_CODE = 'default-view-table-unresolved';

// Mark a failure raised while the build saved something of a table any attempt of this invocation created, so that the lag above is told from a real error. The mark is not enumerable: it rides along for the retry decision and never into
// a serialized error or the journal. Returns the error it was given.
function markFreshTable(error, tableLogical) {
  if (isObject(error) && typeof tableLogical === 'string' && tableLogical) {
    try {
      Object.defineProperty(error, 'freshTable', { value: tableLogical.toLowerCase(), enumerable: false, configurable: true, writable: true });
    } catch { /* a frozen error carries no mark, and its answer stays final */ }
  }
  return error;
}
const freshTableOf = (chain) => {
  const marked = chain.find((e) => typeof e.freshTable === 'string' && e.freshTable);
  return marked ? marked.freshTable : null;
};

// Whether the answer is the lag of the freshly created table `fresh` (see above): the code AND the platform's words, for the table the caller marked.
function isFreshTableLag(error, fresh) {
  if (!fresh) return false;
  const code = serviceCodeOf(error);
  const answered = code === SAVED_QUERY_NO_TABLE_CODE || code === METADATA_CACHE_CODE ? answeredErrorOf(error) : null;
  const words = answered && typeof answered.message === 'string' ? answered.message : '';
  if (code === SAVED_QUERY_NO_TABLE_CODE) return SAVED_QUERY_NO_TABLE.test(words);
  const named = code === METADATA_CACHE_CODE ? TABLE_NOT_IN_CACHE.exec(words) : null;
  return Boolean(named && named[1].toLowerCase() === fresh);
}

// Whether anywhere along its chain the error carries the lag above for the table it was marked with (markFreshTable): what a READ of a table this invocation created meets in the same window — a view or chart
// looked up by name, a process flow's or a rule's identity read, a form looked up by name (#796). The build reads such a read again IN PLACE, drawing on the one retry allowance of the invocation
// (build-model-app.js, retryFreshRead), so nothing it already saved or published is sent again. The classification is the one above: there is no second list of words. A read whose error the reader keeps by
// value (a planner's "could not be read" finding) is checked through this, so the stop it raises is told from a real refusal by the same rule.
function isFreshTableReadLag(error) {
  const chain = causeChain(error);
  const fresh = freshTableOf(chain);
  return Boolean(fresh) && chain.some((e) => isFreshTableLag(e, fresh));
}

// The service's answer behind that lag, as one line for the maker — the status, the code and the platform's words, e.g.
//   HTTP 400 0x80041102: The entity with a name = 'contoso_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075
// — or null when the chain carries no such lag. A stop that wraps the read in words of its own (a declared flow's or rule's create-identity-unverified) keeps the answer only in its cause chain, which the
// CLI does not print (dataverse-auth.js emitResult prints the message), so the stop quotes it from here. The words are the service's and are printed through the same redaction as any other output.
function freshTableLagAnswer(error) {
  const chain = causeChain(error);
  const fresh = freshTableOf(chain);
  const lag = fresh ? chain.find((e) => isFreshTableLag(e, fresh)) : null;
  if (!lag) return null;
  const answered = answeredErrorOf(lag) || {};
  const status = chain.flatMap(statusesOf)[0];
  const code = answered.code ? `${answered.code}: ` : '';
  return `${status ? `HTTP ${status} ` : ''}${code}${String(answered.message || lag.message || '').replace(/\s+/g, ' ').trim()}`;
}

// Whether the error is the plugin's own stop before a default view of the freshly created table `fresh` that names no table was sent (DEFAULT_VIEW_NO_TABLE_CODE, see above): the code AND the table it names.
function isUnsentFreshTableView(error, fresh) {
  return Boolean(fresh) && typedCode(error) === DEFAULT_VIEW_NO_TABLE_CODE && typeof error.table === 'string' && error.table.toLowerCase() === fresh;
}
// That stop (the SDK's enrichDefaultViews, answered by sdk-build.js defaultViewStop): `table` is the logical name of the table whose default view was not sent. Whether a run again may ride it out is decided here, by the table, and by nothing
// the message says: the lag of a table this invocation created (isUnsentFreshTableView, with the caller's markFreshTable), final for any other.
function unsentDefaultView(message, table) {
  return Object.assign(new Error(message), { code: DEFAULT_VIEW_NO_TABLE_CODE, table: String(table).toLowerCase() });
}

// Whether the answer this error carries is a condition the service names by its code as one a run again can ride out — see TRANSIENT_SERVICE_CODES — a SQL deadlock victim (isDeadlockVictimAnswer), the lag of a column the
// spec creates (`declares`), or the lag of a table any attempt of this invocation created (`fresh`, the table the caller marked).
function isTransientServiceAnswer(error, declares, fresh) {
  const code = serviceCodeOf(error);
  if (code === null) return false;
  if (TRANSIENT_SERVICE_CODES.has(code)) return true;
  if (isDeadlockVictimAnswer(error)) return true;
  if (isFreshTableLag(error, fresh)) return true;
  const missing = typeof declares === 'function' ? missingAttributeOf(error) : null;
  return Boolean(missing && declares(missing[0], missing[1]));
}

// The HTTP statuses a failure carries along its chain: the `statusCode` of any error (the SDK's ConnectionError, a halt that declares one, a plugin error that records what the service answered) and the status an
// SDK error that wraps a failed publish embeds. Only a status above 0 is one: 0 is the SDK's way to say the request never got an answer.
const statusesOf = (error) => [error.statusCode, embeddedStatus(error)].filter((status) => Number.isInteger(status) && status > 0);

// What the rule above finds in a failure: { never, transient, transientStatus, transport, transientCode, text }. `transient` is the service saying a run again can help — a transient status, a timeout or a reset, or a
// condition it names by its code; `never` the explicit marker, a typed refusal and a permanent status, when nothing transient stands beside them; `text` is the service's own words, empty when none may be read.
// `declares(table, column)` is the caller's (it knows the spec): whether the build creates that column, for the lag of a column that is not visible yet.
function judgeFailure(error, { declares } = {}) {
  const chain = causeChain(error);
  const explicit = chain.some((e) => e.transient === false || OUTCOME_UNKNOWN_CODES.has(typedCode(e)));
  const statuses = chain.flatMap(statusesOf);
  const transientStatus = statuses.some(isTransientStatus);
  const transport = chain.some(isTransportBlip);
  const fresh = freshTableOf(chain);
  const transientCode = chain.some((e) => isTransientServiceAnswer(e, declares, fresh) || isUnsentFreshTableView(e, fresh));
  // A wrapper that carries no failure (CAUSE_WRAPPER_CODES): the write's outcome is not confirmed, and nothing says no.
  const unconfirmed = chain.some((e) => wrapsCause(e) && !isObject(e.cause));
  const transient = transientStatus || transport || transientCode || unconfirmed;
  const typed = chain.some(isTypedRefusal);
  // A status the service answered that is not transient is a verdict: no word in its answer can undo it (rule 5).
  const refused = statuses.length > 0 && !transientStatus;
  const found = { transient, transientStatus, transport, transientCode, unconfirmed };
  if (explicit || (!transient && typed)) return { never: true, ...found, text: '' };
  if (!transient && refused) {
    // The one verdict that depends on what only the CALLER knows: the answer that says a column is missing, which is the lag of a column the spec creates or an authoring error according to the spec (MISSING_ATTRIBUTE_CODES).
    // A caller that gave no `declares` — a halt raised where no spec is in reach — leaves it open, for the retry check that has the spec; no word of the answer is read either way.
    const open = chain.some((e) => missingAttributeOf(e) !== null);
    return { never: !open, ...found, text: '' };
  }
  if (typed) return { never: false, ...found, text: '' };
  const declared = chain.find((e) => typeof e.retryText === 'string');
  // A failure of the transport has no words to read (rule 4 decided it), a halt's own message is never read, and neither is a wrapper's: it names what the maker named.
  const words = declared ? declared.retryText : chain.filter((e) => !isHalt(e) && !isTransportFailure(e) && !wrapsCause(e)).map(answerOf).join(' ');
  return { never: false, ...found, text: words };
}

// What came back for a CREATE the caller knows was sent once and may have been applied, when that answer says nothing of whether it ran: `{ status }` for a 408 (the
// responder had no complete request, which proves nothing of what it passed on), a 425 (an early-data refusal, RFC 8470 section 5.2), any 429 (a rate limit is not a
// rollback, RFC 6585 section 4: the HTTP client re-sends the service protection limits' own 429 itself, engine/transport/answer-evidence.js isServiceProtectionRefusal,
// and what it hands back is the last refusal, whose words lib/push-outcome.js takes from rateLimitedCreate there), or a gateway's or the service's 502, 503 or 504 —
// whatever code or Retry-After any of them carries: a lock or a transient code says the service is busy, not that this create did not run —, `{ timedOut: true }` for the
// client's own timeout, `{ timedOut: false }` for a reset once the request could have left — or null for every other failure, which keeps the rules above. Read only
// from the SDK's ConnectionError, by its status and its transport's code or words, never by a sentence of its own. NOT such an answer, because each proves the create
// did not run, or is not the transport's:
//   - a failure before the request could leave: a name that did not resolve (EAI_AGAIN), a connect that timed out or was reset, a TLS handshake that did not finish
//       Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com        Request failed: connect ECONNRESET 203.0.113.10:443
//       Request failed: Client network socket disconnected before secure TLS connection was established
//     or one the port's evidence proved never dispatched (engine/transport/answer-evidence.js createNotDispatched, on the transport's error, the ConnectionError's cause);
//   - a status that is not one of these (a 500, whose proved deadlock victim the client re-sends itself, any other refusal), and a status-0 failure that is not a reset
//     or a timeout (a certificate, a credential, a refused URL).
// The caller (lib/push-outcome.js) makes such a halt final as a TYPE: the whole-build retry drafts the artifact afresh under a new id, so a landed create is made twice.
const UNANSWERED_STATUSES = Object.freeze(new Set([408, 425, 429, 502, 503, 504]));
const PRE_CONNECT_CODES = Object.freeze(new Set(['EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']));
const PRE_CONNECT_WORDS = /\bEAI_AGAIN\b|before secure TLS connection was established|\bconnect E[A-Z]+\b/;
const TIMEOUT_CODES = Object.freeze(new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']));
const { createNotDispatched, createAnswerBegun } = require('../../../engine/transport/answer-evidence.js');
function unansweredCreateOf(error) {
  if (!isObject(error) || !isConnectionError(error)) return null;
  if (UNANSWERED_STATUSES.has(error.statusCode)) return { status: error.statusCode };
  if (error.statusCode !== 0 || !isTransportBlip(error) || createNotDispatched(error.cause)) return null;
  const raised = isObject(error.cause) ? typedCode(error.cause) : null;
  const words = answerOf(error);
  if (PRE_CONNECT_CODES.has(raised) || PRE_CONNECT_WORDS.test(words)) return null;
  return { timedOut: TIMEOUT_CODES.has(raised) || /timed out/i.test(words) };
}
// POSITIVE proof that a create's request never left, for a caller that sends a create again only on it (lib/sample-insert-outcome.js): a status-0 ConnectionError the port proved
// never dispatched (createNotDispatched), or one before the connection could carry it — "getaddrinfo EAI_AGAIN|ENOTFOUND <host>", "connect ECONNREFUSED 203.0.113.10:443", "… before
// secure TLS connection was established". Unlike unansweredCreateOf's null, a failure this does not recognise is NOT proof: a 200 cut off or too large to read, or a failure the
// transport could not name ("The request failed"), may each have followed an insert the service ran. And evidence of dispatch dominates: a failure after the answer's status
// arrived (createAnswerBegun — a 200 cut off, the port's no-answer during the body) is never proof, whatever code or words it carries ("getaddrinfo EAI_AGAIN" included).
const DNS_FAILURE = /\bgetaddrinfo (?:EAI_AGAIN|ENOTFOUND)\b/;
function createProvedUnsent(error) {
  if (!isObject(error) || !isConnectionError(error) || error.statusCode !== 0 || createAnswerBegun(error.cause)) return false;
  if (createNotDispatched(error.cause)) return true;
  const raised = isObject(error.cause) ? typedCode(error.cause) : null;
  const words = answerOf(error);
  return PRE_CONNECT_CODES.has(raised) || raised === 'ENOTFOUND' || PRE_CONNECT_WORDS.test(words) || DNS_FAILURE.test(words);
}

// The policy a halt (or any error) raised around `failure` is given: NEVER when the failure says so, is typed, or carries a status the service answered that no run again can change; SERVICE when it is the
// service's to say. No failure at all is NEVER: the halt is the plugin's own refusal.
function retryPolicyFor(failure) {
  if (!isObject(failure)) return RETRY.NEVER;
  return judgeFailure(failure).never ? RETRY.NEVER : RETRY.SERVICE;
}

// The retry options of a halt that wraps a failure — `new BuildHalt(message, { phase, code, recoverable, ...retryFrom(failure, words) })`: the failure itself as the cause, with the policy its
// structure gives; or, when all there is is the text of a failure a helper reported by value (`{ ok: false, error: '…' }`), that text as the service's words. Neither is NEVER: nothing of the
// service's to ask.
function retryFrom(failure, words) {
  if (isObject(failure)) return { cause: failure, retry: retryPolicyFor(failure) };
  if (typeof words === 'string' && words) return { retry: RETRY.SERVICE, retryText: words };
  return { retry: RETRY.NEVER };
}

// What a throttled failure asks of the NEXT send, read along its chain as the rest of the policy reads it: `throttled` (the service answered 429, or an error says what it asked), `askedMs` (the longest wait
// any error of the chain says the service asked: `retryAfterMs`) and `notBefore` (the latest moment, in milliseconds on the clock the error was made on, before which nothing may be sent: `retryNotBefore`).
// The page backend raises such an error when a throttled page write outlasts its sends (lib/genpage-sdk.js, `throttledError`) — the SDK's own error carries no headers, so the ask is what the backend heard where the
// answer passed — and the build's loop, which runs the pages phase again, waits for it instead of its own shorter backoff (build-model-app.js). Only a finite, positive number is an ask.
function throttleAskOf(error) {
  let throttled = false;
  let askedMs = 0;
  let notBefore = 0;
  const positive = (value) => Number.isFinite(value) && value > 0;
  for (const e of causeChain(error)) {
    if (e.statusCode === 429 || embeddedStatus(e) === 429) throttled = true;
    if (positive(e.retryNotBefore)) { throttled = true; notBefore = Math.max(notBefore, e.retryNotBefore); }
    if (positive(e.retryAfterMs)) askedMs = Math.max(askedMs, e.retryAfterMs);
  }
  return { throttled, askedMs, notBefore };
}

// The codes of TRANSIENT_SERVICE_CODES that say the CUSTOMIZATION LOCK is held — another solution import or removal, another publish, another entity customization —
// and not that SQL or a single record was busy. The lock is held for as long as that other operation runs, a minute and more for an import, so a publish it refused
// whose target the next run proves first (reconciledPublish, below) waits longer before the build runs again than the ordinary 3/6/12 s backoff (build-model-app.js, LOCK_WAITS_MS: #848). Each is documented at
//   https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const CUSTOMIZATION_LOCK_CODES = Object.freeze(new Set([
  '0x80071151', // SolutionConcurrencyFailure — measured live as the answer to a publish the lock refused (lib/sdk-http-client.js, publishOnce)
  '0x80090412', // EntityCustomizationLockException
  '0x8004f061', '0x8004f062', '0x8004f063', '0x8004f064', '0x8004f067', // CustomizationLockEx_*
  '0x8004f077', // RACCannotAcquireCustomizationLock
]));

// The answer to a publish one error of a chain carries, as { status, code, askedMs, notBefore }, or null when it carries none: an SDK ConnectionError for an answer to a
// request whose url is a publish (engine/transport/http-client.js isPublishRequest: `…/PublishXml`, `…/PublishAllXml`, bare or namespaced — never a custom action such as
// `contoso_PublishXml`). Its `cause` is the body, with the Retry-After the HTTP client recorded on it (HTTP_RETRY_AFTER).
function publishAnswerOf(error, url) {
  if (!isConnectionError(error) || !(error.statusCode > 0) || typeof error.url !== 'string') return null;
  let publish = false;
  try { publish = isPublishRequest('POST', error.url, url); } catch { publish = false; }
  if (!publish) return null;
  const ask = isObject(error.cause) && isObject(error.cause[HTTP_RETRY_AFTER]) ? error.cause[HTTP_RETRY_AFTER] : {};
  const positive = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  return { status: error.statusCode, code: serviceCodeOf(error), askedMs: positive(ask.askedMs), notBefore: positive(ask.notBefore) };
}

// The publishes the longer wait is for: those whose target the build's next run proves by id before it is published again. A publish the lock refused is not shown to
// have changed nothing (lib/sdk-http-client.js, publishOnce), and an import that held the lock may have replaced the target's saved layer, so a publish may follow the
// wait only when the next run has, by then, written the target again by id or read it by id and found it holding the content it is to publish. Only one kind is:
//   - a web resource written and not confirmed — `WEB_RESOURCE_UNVERIFIED` with the resource's id (lib/sdk-build.js): the next run writes a spec web resource or the
//     app icon again by id whatever was published, and only then publishes it (writeOwnedWebResource); it reads the page manifest's published copy (the recorded row,
//     assertUnconfirmedWebResourceIdentity), compares it whole, and writes it again by id where it differs — where it does not, it is not published again
//     (persistPageManifest).
// A generative page saved and not published (the halt `pages-publish-failed`) is NOT one: its next run reads the page by id and compares the source, name, data
// sources, model and bindings (lib/genpage-sdk.js, planEdits), but not the compiled runtime the service publishes, so a page whose compiled row an import replaced
// while the build waited would be published as it is. It keeps the ordinary wait, as in 2.27.0.
// Every other publish — a table's, a form's, a view's, a site map's, an app's, the bulk publish, the plugin's own app publish — keeps the ordinary wait too: its next
// run is not proven to have rewritten or read back the target first, so a longer wait would only make a blind re-publish of it likelier to land.
const reconciledPublish = (error) => error.code === 'WEB_RESOURCE_UNVERIFIED' && typeof error.id === 'string' && error.id.length > 0;

// A publish the customization lock refused, found along the failure's chain, as { code, askedMs, notBefore } — or null. All four must hold: the publish was one of
// those above (the refusal is found under the error that says so), the service answered 429 (a 500 or a 503 that carries a lock code is a failure of another kind, and
// keeps the ordinary wait), the code of its answer is a lock's (CUSTOMIZATION_LOCK_CODES; a service-protection 429 is waited out by the HTTP client, and words alone are
// not a code), and the request was a publish (read with `url`, the engine's url port: { parse(text) }). Only the wait before the build's next run reads it; whether the failure is run again at all is judgeFailure's, as for any other.
function publishLockRefusalOf(failure, url) {
  // Refused before the failure is read: without the url port no publish can be recognised, and answering null would drop the lock's wait.
  requirePorts('publishLockRefusalOf', { url }, { url: ['parse'] });
  if (!isObject(failure)) return null;
  let reconciled = false;
  for (const e of causeChain(failure)) {
    if (reconciledPublish(e)) { reconciled = true; continue; }
    const answer = reconciled ? publishAnswerOf(e, url) : null;
    if (answer && answer.status === 429 && answer.code && CUSTOMIZATION_LOCK_CODES.has(answer.code)) {
      return { code: answer.code, askedMs: answer.askedMs, notBefore: answer.notBefore };
    }
  }
  return null;
}

// The customization lock's refusal along a failure's chain, as a clause a stop appends — ' (the customization lock was held: …)', or '' when there is none: an SDK ConnectionError answered 429 whose body's code is a lock's
// (CUSTOMIZATION_LOCK_CODES). The operation that holds the lock is read from the service's words when they name one, e.g.
//   { "error": { "code": "0x80071151", "message": "Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment. …" } }
// Only what a stop SAYS reads it (managed-feature-contract.js, a managed publish left unconfirmed; sdk-build.js, the app's publish). It decides no re-send and no wait: a publish the lock refused is not
// proven to have changed nothing (engine/transport/http-client.js, publishOnce), so it stays as unconfirmed as any other failed publish.
// The answer is the SDK's ConnectionError, or the error lib/managed-scope-publisher.js throws for a refused publish of its own, which carries only words and is
// given the answer's status and code by withPublishAnswer (not enumerable: it prints, serializes, compares and is judged by judgeFailure exactly as before).
const PUBLISH_ANSWER = Symbol('the status and code of a refused publish the plugin sent itself');
function withPublishAnswer(error, facts) {
  if (isObject(error) && isObject(facts)) Object.defineProperty(error, PUBLISH_ANSWER, { value: Object.freeze({ status: facts.status, code: typeof facts.dataverseCode === 'string' ? facts.dataverseCode.toLowerCase() : null }), enumerable: false });
  return error;
}
function lockRefusalText(failure) {
  const lockOf = (link) => {
    const told = Object.prototype.hasOwnProperty.call(link, PUBLISH_ANSWER) ? link[PUBLISH_ANSWER] : { status: isConnectionError(link) ? link.statusCode : 0, code: serviceCodeOf(link) };
    return told.status === 429 && CUSTOMIZATION_LOCK_CODES.has(told.code) ? told.code : null;
  };
  const e = causeChain(failure).find(lockOf);
  if (!e) return '';
  const held = /because there is (?:another|a previous) \[([A-Za-z]+)\] running/.exec(answerOf(e));
  return ` (the customization lock was held: HTTP 429 ${lockOf(e)}${held ? `, another [${held[1]}] was running` : ''})`;
}

module.exports = {
  RETRY, TRANSIENT_STATUSES, TRANSIENT_SERVICE_CODES, TRANSPORT_CODES, isTransientStatus, refusal, neverRetry, serviceFailure, withCause, judgeFailure, retryPolicyFor, retryFrom, throttleAskOf, markFreshTable, isFreshTableReadLag, freshTableLagAnswer, causeChain,
  // A publish the customization lock refused: the codes, and the reader the build's wait is chosen by (#848).
  CUSTOMIZATION_LOCK_CODES, publishLockRefusalOf, lockRefusalText, withPublishAnswer,
  // The code of the build's stop before a default view whose copy names no table, and the error it stops with (the SDK's enrichDefaultViews, answered by sdk-build.js defaultViewStop).
  DEFAULT_VIEW_NO_TABLE_CODE, unsentDefaultView,
  // Also the reader of an answer's code for lib/entity-provision.js, which recognises an "already exists" refusal by it (isAlreadyExists).
  serviceCodeOf,
  // The answer of a create sent once that says nothing of whether it ran, for the halt that makes it final (lib/push-outcome.js unansweredCreateHalt).
  unansweredCreateOf, createProvedUnsent, // and the positive proof that one never left (lib/sample-insert-outcome.js)
  // And of its whole OData error ({ code, message }), for the teardown of a business process flow, which reads the message of the one answer it re-sends (lib/sdk-teardown.js).
  answeredErrorOf,
};
