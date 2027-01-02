'use strict';
// HttpClient adapter that satisfies @maker-studio/cds-maker-sdk's HttpClient interface
// (get/post/patch/delete/put -> { status, headers, body }): the engine's policy for one Dataverse org - which requests are sent
// again and when, the token on each, and what is taken out of an answer before a caller sees it. Auth is caller-injected into
// the SDK; this is that injection.
//
// It is the engine's, so it touches no host: the socket (`request`), the token (`getToken`), the clock (`now`, `sleep`),
// randomness (`random`), the URL parser (`url`, the port engine/ports/url.js defines) and the HTTP-date reader (`parseDate`)
// are all handed in by whoever makes the client - on the command line, scripts/host/sdk-http-client.js, with Node's own. See
// createHttpClient for the whole list.
//
// The SDK's DataverseClient passes a FULL request URL (instanceUrl + /api/data/v9.x/...) and
// supplies per-call headers (MSCRM.SolutionUniqueName, If-Match etag, Prefer, ...) via options.
// We must NOT throw on non-2xx - the SDK inspects { status, body } and raises its own typed
// errors (ensureSuccess / VersionConflictError on 412). We throw only when we cannot obtain a token
// (ensureToken) or when the underlying transport itself fails - a network/timeout error (res.error)
// after exhausting retries, or at once for a write that must not be re-sent (see `call`) and for a failure
// a resend cannot cure, such as a certificate that does not verify (isTransientTransportFailure). We never
// throw purely on a non-2xx HTTP status. An answer that is not a success comes back with the access
// token taken out of it, and so does a transport failure's text (see "The access token, taken out of what a
// service says"): the SDK quotes such a body in the message a script prints. A success is returned untouched.
const { scrub, scrubAnswer, scrubOwnKeys, scrubBearer, MIN_SCRUBBED_TOKEN_LENGTH } = require('../support/token-scrub.js');
const { isBytes, bytesView } = require('../support/bytes.js');
const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../support/utf8.js');
const { takeUrlAnswer } = require('../ports/url.js');
// The explicit request scope (engine/context/request-scope.js): a caller that sends through a scoped client puts its scope in
// `options`, and this client hands it to the send-once predicate, the gate and the low-level `request`.
const { withRequestScope } = require('../context/request-scope.js');
// The decisions a caller may inject (send-once, the workflow effect gate, the explicit admission): engine/transport/send-hooks.js.
const { createSendHooks, dispatching, leaving, answered, refuseDisagreeingSpellings, told, answerClass, governCapture, firstTokenFailed, dueOf, sendKeys } = require('./send-hooks.js');
const { mayResend, mayResendSafeRead, isRowCreate, isBulkCreate, provedNotDispatched, markRowCreateFailure, markBulkCreateFailure, markWriteAnswerLost, markWriteNotSent, SERVICE_PROTECTION_CODES, isServiceProtectionRefusal, writesOnce, refusedUnstarted } = require('./answer-evidence.js');
const [OWN_JSON_PARSE, callWith] = [JSON.parse, Reflect.apply]; // the language's own parser, as this module loaded: see parseBody

// The facts of `url` by the host's parser (the `url` port: eleven facts, or null where the URL Standard says parsing fails), read
// through the port's own check, so an answer whose facts do not agree is no URL either. Null for both.
function urlFactsOf(urlPort, url) {
  const taken = takeUrlAnswer(urlPort.parse(String(url)));
  return taken.problems.length === 0 ? taken.value : null;
}

// The key under which a failure's body carries the history of the sends that led to it (`{ sends, earlierAmbiguous }`, see `ambiguousSends` in createHttpClient).
// Symbol.for, so a module that reads it need not load this client, and the copy of this file in another plugin agrees with it.
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');

// The key under which a failure's body carries the wait its answer's `Retry-After` asked (`{ askedMs, notBefore }`: the whole ask, not capped as this client caps its own waits,
// and the moment on this client's clock before which nothing should be sent). Recorded on the body for the same reason as the history above: the SDK keeps that body as the
// `cause` of the error it raises and drops the headers, so without it the ask is lost on the way to the build. The build reads it for a publish the customization lock refused
// (host/retry-policy.js, publishLockRefusalOf), and waits for it before its next run. Not enumerable, so the body prints, serializes and compares as it did.
const HTTP_RETRY_AFTER = Symbol.for('power-platform-skills.http-retry-after');

// The most distinct ambiguous writes one client remembers (see `ambiguousSends`). A build sends a few hundred writes at most, so this is far above any real use; it
// exists only so the ledger's memory has a hard bound, not to be reached.
const MAX_AMBIGUOUS_SENDS = 1000;
// How Dataverse reports that SQL Server chose a request's transaction as a deadlock VICTIM and rolled it back. Two live captures, both HTTP 500 (a process-flow delete during a teardown, and PublishXml):
//   HTTP 500 from .../api/data/v9.0/workflows(<id>):  Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205
//   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
// Only the SQL number identifies it; the code and message text are shared with every other SQL error. (The build's own retry, host/retry-policy.js, reads this same marker - and only in an answer that also carries that code.)
// The number that counts is the LAST one the answer gives. The platform writes its diagnostic (`CRM ErrorCode: ... Sql ErrorCode: ... Sql Number: <n>`) at the END of a SQL error's message, after the SQL text, and the SQL text can quote what a
// maker named: a duplicate-key error quotes the value that collided, so a name spelled `Sql Number: 1205` is in the answer to a unique-key violation, which no re-send changes:
//   Sql error: Violation of UNIQUE KEY constraint 'ndx_name'. Cannot insert duplicate key. The duplicate key value is (Sql Number: 1205). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627
// So the signature is `Sql Number: 1205` with no other `Sql Number: <digits>` after it: the number at the end decides, and a name in front of it decides nothing, whether it quotes the deadlock's number or another one. It is one pattern
// for everything that reads the marker (the build's retry and the text fallback of its words included). `(?:(?!...)[\s\S])*$` reads on to the end of the text for as long as no further number starts - each candidate is read only as far
// as the next number, so a message that repeats the marker tens of thousands of times is read in linear time, not quadratic.
// This client is the ONE layer that re-sends a deadlock victim. The vendored SDK re-sends one too - reads, an app, form, view and publisher create, PublishXml, an opted-in workflow delete and each delete of a
// row-summary removal - unless its connection is made with `deadlockResend: false`, which model-apps sets when it opens an SDK session: the SDK then sends each of those once and hands the answer back as it came, so
// two layers never multiply on one deadlock. Both judge one by the LAST `Sql Number:` the answer gives (above). What this client re-sends of it:
//   - a read or a create (any request that is not a record delete, a $batch or a publish): every 5xx, six attempts in all (TRANSIENT, below);
//   - a record DELETE: a 500 whose last SQL number is 1205, or a 400 that is a plugin's wrapping of the same deadlock (isDeleteDeadlockVictim), three re-sends 1 s / 2 s / 4 s apart - the SDK's own schedule;
//   - a conditional-delete $batch whose every operation lost the deadlock (isBatchDeadlockVictim), on the same schedule;
//   - the delete of an APP (its row, or the $batch of the app and its sitemap) and a PUBLISH, three re-sends 3 s / 6 s / 12 s apart. Every other failure of a publish is sent once (`publishOnce` in `call`, and why).
// MEASURED on a test environment (2027-01-01), for those last two: after 35 such answers the app was whole each time, and 23 of 29 re-sends deleted it; 16 of 18 re-sends of a publish succeeded, and nothing was doubled.
// The answer came 1.4 to 26 s after the request, never with a Retry-After; no re-send sooner than 3 s was tried. After a publish answered so, a form of one of 19 tables read back published all the same: so it is safe to
// send again, and NO proof that nothing was published (governed-answer.js deadlocked). Both are re-sent for a typed SDK too, which marks each write to be sent once (answer-evidence.js writesOnce); its other writes are not
// measured, and go back to it as they came.
// The SDK still re-sends an app delete for a different answer - the platform's search-index race (HTTP 400, SQL 547) - which this client never re-sends, so the two never act on the same one. All of it is pinned against
// the real bundle in sdk-resend-layers.test.js. The one other `$batch` this client sends again is a change set that only CREATES columns (a new table's ordinary columns, see isColumnCreateBatch), and only after a 429: the platform refused to start it, so nothing in it
// committed (a change set is atomic) and it goes out again on the throttle schedule. After any other answer, a deadlock included, it is sent once, because a change set can commit behind a lost or failed answer; the SDK has
// no re-send of its own for it, so the layers never multiply here either. Pinned through the real client and bundle in table-columns-in-create.test.js and in sdk-http-client.test.js.
const SQL_DEADLOCK_VICTIM = /\bSql Number:\s*1205\b(?:(?!\bSql Number:\s*\d)[\s\S])*$/i;
// The same deadlock in another form, HTTP 500 with no SQL number, as 7 of 9 builds met it on a publish beside app creates. By its own words the publish may have been COMMITTED, so only a publish is sent again for it. The code without these words is anything:
//   {"error":{"code":"0x80040255","message":"The transaction of the SQL command has already been rolled back or committed; this is usually caused by a swallowed SQL deadlock exception."}}
const SWALLOWED = /^\s*The transaction of the SQL command has already been rolled back or committed; this is usually caused by a swallowed SQL deadlock exception\.?\s*$/i;
const swallowedDeadlock = (error) => !!error && String(error.code).toLowerCase() === '0x80040255' && SWALLOWED.test(String(error.message));
// At most this many re-sends of a deadlock victim, 1 s / 2 s / 4 s apart - the SDK's own schedule.
const DEADLOCK_RESENDS = 3;
// The waits before each re-send of a publish and of an app delete (one app's row: .../api/data/v9.0/appmodules(<id>)), 21 s for one request, and what one client waits so in all, however many publishes lose a deadlock. A
// run that is cancelled, or at its deadline, ends the wait and sends nothing more.
const DEADLOCK_WAITS_MS = Object.freeze([3000, 6000, 12000]), DEADLOCK_WAIT_IN_ALL_MS = 60000, APP_ROW_URL = /\/appmodules\([^)]*\)$/i;

// A publish, addressed by the action's name as the last segment of the path, bare or with its namespace - an unbound action of the Web API:
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml                             { "ParameterXml": "<importexportxml>...</importexportxml>" }
//   POST https://contoso.crm.dynamics.com/api/data/v9.2/Microsoft.Dynamics.CRM.PublishAllXml   {}
// A custom action whose name merely ends the same way (`new_PublishXml`) is another segment, and not a publish.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/publishxml and .../reference/publishallxml
const PUBLISH_ACTION = /\/(?:Microsoft\.Dynamics\.CRM\.)?Publish(?:All)?Xml$/i;
// The URL is read by the host's parser (`url`, the port): a text it does not read as a URL is not a publish.
const isPublishRequest = (method, url, urlPort) => {
  if (method !== 'POST') return false;
  const facts = urlFactsOf(urlPort, url);
  return facts !== null && PUBLISH_ACTION.test(facts.pathname);
};

// The 429s of Dataverse's service protection limits, the only ones the platform documents as a refusal to START a request (SERVICE_PROTECTION_CODES,
// isServiceProtectionRefusal: by the answer's `error.code`, never its words), are read in answer-evidence.js, where the build reads a create's 429 by the same rule.
// The longest `Retry-After` honoured in full. Dataverse's service protection limits answer 429 with
// `Retry-After` in seconds and ask the caller to wait that long; a request sent sooner is refused again
// and spends one of the few attempts. The cap keeps a large value from stalling a build or a teardown
// for minutes per attempt. A client given a run's throttle budget (`throttle`) does not use it for a throttled answer: the budget
// bounds all of its waits together, and what the service asked is waited whole when it fits and not at all when it does not.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
const RETRY_AFTER_CAP_MS = 60000;

// An OData raw-value read - `.../uxagentprojectfiles(<id>)/filecontent/$value`, or any other `$value` - answers the stored bytes
// themselves, so the client hands them back untouched (createHttpClient's `get`).
const RAW_VALUE = /\/\$value(?:\?|$)/;

/**
 * The wait a response asks for in `Retry-After`, in milliseconds, capped at `cap` (RETRY_AFTER_CAP_MS unless a caller says otherwise); 0 when
 * the header is absent or unreadable. RFC 9110 allows two forms, delay-seconds and an HTTP date:
 *   Retry-After: 20
 *   Retry-After: Wed, 30 Sep 2026 10:00:20 GMT
 * Node lowercases response header names; a test double may not, so the name is matched case-insensitively.
 * The cap is for this client's own retries, which must not stall a build for minutes per attempt. A caller that has a bound of its own on the whole of what it waits passes `Infinity` and gets the
 * service's request as it is, to decide for itself whether it fits: solution-settings.js, when it sends a refused import again, inside one budget for the whole retry; the page backend, which spends a
 * run's throttle budget (engine/transport/throttle-budget.js); and this client itself when it was given that budget, for the throttled answers it waits out (waitOutThrottle).
 * See: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after
 * `now` is the caller's clock reading, and `parseDate(text)` the host's reader of an HTTP date, answering epoch milliseconds or NaN (on the command line
 * Date.parse, which is what this has always read the date form with): the engine has neither a clock nor a date parser it may call on any text.
 */
function retryAfterMs(headers, now, cap = RETRY_AFTER_CAP_MS, parseDate) {
  if (!headers || typeof headers !== 'object') return 0;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'retry-after');
  if (key === undefined) return 0;
  const raw = String(Array.isArray(headers[key]) ? headers[key][0] : headers[key]).trim();
  let ms = 0;
  if (/^\d+$/.test(raw)) ms = Number(raw) * 1000;
  else if (raw) {
    const at = parseDate(raw);
    if (Number.isFinite(at)) ms = at - now;
  }
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, cap) : 0;
}

/**
 * The wait before send number `attempt` + 1 of a throttled request, in milliseconds: capped exponential backoff with jitter. Metadata customizations serialize on a per-entity lock; when several
 * artifacts (forms/views/charts) for the same table retry concurrently, a fixed schedule wakes them in lockstep so they re-collide forever. Jitter de-syncs them.
 * The BASE is capped at 8000 ms (1 s, 2 s, 4 s, 8 s, 8 s); the returned delay then adds up to +25% jitter on top, so the actual sleep can exceed 8000 ms (e.g. ~9000 ms). The cap is on the base, not the final sleep -
 * jitter is intentionally allowed to push past it to de-sync lockstep collisions.
 * It is exported because the page backend waits out a throttled page write on this same schedule (scripts/host/genpage-sdk.js): a page's change set is not re-sent by this client (see `call`), so the wait is the backend's,
 * and it is the one every other throttled request gets. `random` is the caller's source of numbers in [0, 1) (on the command line Math.random).
 */
function throttleBackoffMs(attempt, random) {
  const base = Math.min(1000 * 2 ** attempt, 8000);
  return base + Math.floor(random() * base * 0.25);
}

/** True when a raw transport response says SQL rolled this request back as a deadlock victim. */
function isSqlDeadlockVictim(res) {
  if (!res || res.statusCode !== 500 || res.body === undefined || res.body === null) return false;
  return SQL_DEADLOCK_VICTIM.test(typeof res.body === 'string' ? res.body : JSON.stringify(res.body));
}

/**
 * True when a DELETE's answer says SQL rolled it back as a deadlock victim - the platform's own 500 (isSqlDeadlockVictim), or a 400
 * that a plugin on the row wrapped it in. Measured live on an `aiskillconfigs` delete of a row-summary removal:
 *   HTTP 400  Exception output:: System.Data.SqlClient.SqlException ... was deadlocked on lock resources with another process and has
 *             been chosen as the deadlock victim. Rerun the transaction.
 * An answer that gives a SQL number is judged by its LAST one, as a 500 is (SQL_DEADLOCK_VICTIM); only an answer with none is read
 * for SQL Server's own words. The SDK's row-summary delete judges it the same way, so the layers agree on what one is.
 */
function isDeleteDeadlockVictim(res) {
  if (isSqlDeadlockVictim(res)) return true;
  if (!res || res.statusCode !== 400 || res.body === undefined || res.body === null) return false;
  const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
  return /\bSql Number:\s*\d/i.test(text) ? SQL_DEADLOCK_VICTIM.test(text) : /chosen as the deadlock victim/i.test(text);
}

/**
 * The operations a `$batch` REQUEST carries, as `{ method, url, ifMatch }` in the order sent, read from the request lines
 * (`<METHOD> <url> HTTP/1.1`) the SDK renders - see isConditionalDeleteBatch and isColumnCreateBatch for the shapes. `ifMatch` is the
 * operation's own `If-Match` header when it has one. A body that is not text carries none.
 */
function batchOperations(body) {
  if (typeof body !== 'string') return [];
  const lines = body.split(/\r?\n/);
  const ops = [];
  for (let i = 0; i < lines.length; i += 1) {
    const request = /^([A-Z]+) (\S+) HTTP\/1\.1$/.exec(lines[i]);
    if (!request) continue;
    let ifMatch;
    for (let j = i + 1; j < lines.length && lines[j] !== ''; j += 1) {
      const m = /^If-Match:\s*(\S.*?)\s*$/i.exec(lines[j]);
      if (m) ifMatch = m[1];
    }
    ops.push({ method: request[1], url: request[2], ifMatch });
  }
  return ops;
}

/**
 * True when a `$batch` REQUEST may be sent again after a proven rollback: every operation in it is a
 * DELETE conditioned on the exact row version its caller read. That is the vendored SDK's atomic app
 * delete, the app and its sitemap in one change set (abridged):
 *   --batch_<id>
 *   Content-Type: multipart/mixed;boundary=changeset_<id>
 *
 *   --changeset_<id>
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   DELETE https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(<id>) HTTP/1.1
 *   If-Match: W/"1001"
 *
 *   --changeset_<id>--
 *   --batch_<id>--
 * A second send of such a batch meets the rows exactly as the first did, or is refused with 412: it cannot
 * remove anything its caller did not read. No other batch qualifies, bar the column creates of
 * isColumnCreateBatch (after a 429 only). Notably the SDK updates a generative
 * page's files in a batch of `If-Match: *` writes after checking their versions itself; sent again after
 * a backoff, that batch would skip the check and overwrite another maker's edit. An unconditional DELETE
 * does not qualify either (the SDK's create rollback sends those; it is sent once, as before).
 */
function isConditionalDeleteBatch(body) {
  const ops = batchOperations(body);
  return ops.length > 0 && ops.every((op) => op.method === 'DELETE' && op.ifMatch && op.ifMatch !== '*');
}

// The collection a column is created in: `.../EntityDefinitions(LogicalName='new_ticket')/Attributes`.
const COLUMN_COLLECTION_URL = /\/EntityDefinitions\([^)]*\)\/Attributes$/;

/**
 * True when a `$batch` REQUEST only CREATES columns: every operation is a POST to a table's `Attributes` collection. That is the
 * vendored SDK's createColumns, the ordinary columns of a new table in one change set (abridged):
 *   --batch_<id>
 *   Content-Type: multipart/mixed;boundary=changeset_<id>
 *
 *   --changeset_<id>
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   POST https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='new_ticket')/Attributes HTTP/1.1
 *   Content-Type: application/json;type=entry
 *   MSCRM.SolutionUniqueName: <solution>
 *
 *   {"@odata.type":"Microsoft.Dynamics.CRM.StringAttributeMetadata",...}
 *   --changeset_<id>--
 *   --batch_<id>--
 * It carries no delete and no write conditioned on a row version, so - unlike every other batch - a second send after an answer that
 * proves nothing in it committed (HTTP 429, see isBatchThrottled; a change set is atomic) cannot remove or overwrite anything. The worst a second send can meet is
 * a column that is already there, which the platform refuses whole ("already exists", 0x80060304); the caller falls back to one
 * request per column, where an existing column is skipped. Sent once after any other answer, as before: a change set can commit
 * behind a lost answer.
 */
function isColumnCreateBatch(body) {
  const ops = batchOperations(body);
  return ops.length > 0 && ops.every((op) => op.method === 'POST' && COLUMN_COLLECTION_URL.test(op.url));
}

/**
 * True when a `$batch` ANSWER proves nothing in it committed, because SQL rolled every operation back as a
 * deadlock victim. A change set is atomic: when an operation in it fails, the whole set is rolled back and
 * only the failing operation is answered. Captured live on a teardown's app delete (HTTP 500 for the
 * batch, abridged):
 *   --batchresponse_<id>
 *   Content-Type: multipart/mixed; boundary=changesetresponse_<id>
 *
 *   --changesetresponse_<id>
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   HTTP/1.1 500 Internal Server Error
 *   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. ... Sql Number: 1205"}}
 *   --changesetresponse_<id>--
 *   --batchresponse_<id>--
 * The answer is read part by part (batchResults), and it proves the rollback only when it is a complete, well-formed envelope (its outer boundary closed, every change set in it declared, opened and closed, every part a complete response with a
 * status line and no transfer coding, and no part with no response in it), it answers at least one operation, and EVERY operation's own part is a 500 whose answer ends in the deadlock marker (SQL_DEADLOCK_VICTIM: the LAST SQL number it gives is
 * 1205). Anything else (one success, another failure, an operation whose part does not name the deadlock itself, a truncated answer, an answer that closes its outer boundary and is incomplete inside) is returned as it came.
 */
function isBatchDeadlockVictim(res) {
  const results = batchResults(res);
  return !!results && results.length > 0 && results.every((r) => r.status === '500' && SQL_DEADLOCK_VICTIM.test(r.text));
}

// The characters RFC 2046 allows in a multipart boundary: a line that opens with two dashes and goes on with anything else (an HTML comment's `-->`, `--- end of trace ---`) is TEXT, never a delimiter. This says only that a line LOOKS
// like the delimiter of some boundary; whose delimiter it is, is decided by the part that declares the boundary (headersOf, partsOf).
// See: https://www.rfc-editor.org/rfc/rfc2046#section-5.1.1
const DELIMITER_LIKE_LINE = /^--[0-9A-Za-z'()+_,./:=?-]+$/;
// A line of a part's own MIME header block (`Content-Type: application/http`, `Content-ID: 1`), and a header folded onto the line before it (a line that starts with white space). A header name is an RFC 9110 token; a status
// line (`HTTP/1.1 204 No Content`) is not one - it has a slash before any colon - so it starts the response and ends the headers even when no blank line separates them.
const MIME_HEADER_LINE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:/;
const FOLDED_HEADER_LINE = /^[ \t]+\S/;
const STATUS_LINE = /^HTTP\/1\.1 (\d{3})\b/;
// A status line of ANY HTTP version: a second one inside a response is the next response, swallowed into this one's body (readResponse).
const ANY_STATUS_LINE = /^HTTP\/\d(?:\.\d)? \d{3}\b/;
const isBlank = (line) => line.trim() === '';

/**
 * An answer as `{ lines, breaks }`: its lines, and the line break that ENDS each (`\r\n`, `\n`, or nothing after the last line). A `Content-Length` counts the bytes of a body, the line breaks inside it included, so a body is
 * measured from the breaks the answer really has (textOf) and not from a guess that they are all CRLF. A byte order mark in front of the first line is not part of it.
 */
function linesOf(text) {
  // 'a\r\nb\n' splits into ['a', '\r\n', 'b', '\n', '']: a line, the break that ends it, a line, its break, and the empty line after the last break.
  const pieces = text.replace(/^\uFEFF/, '').split(/(\r?\n)/);
  const lines = [];
  const breaks = [];
  for (let i = 0; i < pieces.length; i += 2) {
    lines.push(pieces[i]);
    breaks.push(pieces[i + 1] || '');
  }
  return { lines, breaks };
}

// The text of the lines `from` up to `to`, with the breaks the answer has between them. The break after the last of them is not part of it: in front of a delimiter, that break belongs to the delimiter's line (RFC 2046, 5.1.1).
function textOf(doc, from, to) {
  let text = '';
  for (let i = from; i < to; i += 1) text += i < to - 1 ? doc.lines[i] + doc.breaks[i] : doc.lines[i];
  return text;
}

/**
 * The parts of a multipart body - the lines `from` up to `to` - as `[start, end)` ranges of lines, or null when the body is not what its `boundary` says. A part is what lies between two delimiters:
 *   <blank lines>
 *   --<boundary>            opens the first part; nothing but blank lines may come before it
 *   <part>
 *   --<boundary>            ends that part and opens the next
 *   <part>
 *   --<boundary>--          ends the last part and the body; nothing but blank lines may come after it
 * A body that is never opened, never closed, closed before it is opened, or has text outside its delimiters is null: a part with a delimiter missing on either side was not delivered whole. A delimiter is its whole line, but for the
 * white space that may pad it (RFC 2046, 5.1.1). A body whose opening delimiter is followed at once by its closing one holds one part with no line in it - what an operation that nobody answered looks like.
 */
function partsOf(doc, from, to, boundary) {
  const open = `--${boundary}`;
  const close = `${open}--`;
  const parts = [];
  let start = -1;
  for (let i = from; i < to; i += 1) {
    const text = doc.lines[i].trimEnd();
    if (text !== open && text !== close) {
      if (start < 0 && text !== '') return null;
      continue;
    }
    if (start >= 0) parts.push([start, i]);
    else if (text === close) return null;
    if (text === close) return doc.lines.slice(i + 1, to).every(isBlank) ? parts : null;
    start = i + 1;
  }
  return null;
}

/**
 * The MIME headers a part starts with, and where the rest of it begins (`bodyFrom`, the line after the last header): the media type of its first `Content-Type`, lowercased, and that header's `boundary` parameter - each null when
 * the part does not say. A header can be folded onto the lines after it:
 *   Content-Type: multipart/mixed;
 *    boundary="changesetresponse_<id>"
 * A part that has no header starts with a blank line or, directly, with the status line of its response.
 */
function headersOf(doc, from, to) {
  let at = from;
  let type = null;
  let boundary = null;
  while (at < to && MIME_HEADER_LINE.test(doc.lines[at])) {
    let header = doc.lines[at];
    at += 1;
    while (at < to && FOLDED_HEADER_LINE.test(doc.lines[at])) {
      header += ` ${doc.lines[at].trim()}`;
      at += 1;
    }
    const declared = /^content-type:\s*([^;\s]+)(.*)$/i.exec(header);
    if (declared && type === null) {
      type = declared[1].toLowerCase();
      // `boundary=changesetresponse_1`, or quoted: `boundary="changesetresponse_1"`. The parameter's name is not case-sensitive, its value is.
      const parameter = /;\s*boundary\s*=\s*(?:"([^"]*)"|([^\s;"]+))/i.exec(declared[2]);
      boundary = (parameter && (parameter[1] || parameter[2])) || null;
    }
  }
  return { type, boundary, bodyFrom: at };
}

/**
 * Reads the response an operation's part holds - the lines `bodyFrom` (after the part's own MIME headers) up to `to` - and adds it to `results`, with `text` the part's lines from `from`. False unless the part holds exactly one
 * COMPLETE response (abridged, with the part's MIME headers above the blank line):
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   HTTP/1.1 403 Forbidden
 *   Content-Type: application/json; odata.metadata=minimal
 *   Content-Length: 27
 *
 *   {"error":{"message":"No."}}
 * A response is complete when:
 *   - It has a status line, `HTTP/1.1 <3 digits>`, as its first line after the blank ones. A part with none - blank, only headers, or cut off in the status line (`HTTP/1.1 20`) - is an operation that nobody answered; the
 *     refusal in the part beside it says nothing about that one.
 *   - It is ONE response. A line that looks like a delimiter (`--changesetresponse_<id>`, or half of one) or a second status line, after the first, is the next part swallowed into this one's body by a delimiter that was damaged: no
 *     ordinary body has one (it is JSON). Without this a damaged delimiter between two operations left the first part to speak for both.
 *   - Its body is as long as it says. `Content-Length: <n>` (more than one, only when they agree) counts the bytes after the blank line that ends the headers: fewer bytes are a body cut off, and more than blank ones are
 *     not the body that was counted. A response with no such blank line (its headers are its last lines) has no body, and a response that does not count its body is not held to a length.
 *   - Its body has no transfer coding. `Transfer-Encoding: chunked` (or any other) frames a body in a way the delimiters around the part say nothing about - whether the chunk stream is whole (a terminal `0` chunk, each chunk the size it
 *     announces, a trailer that ends) is not something this reader checks, and a stream cut off inside a part whose boundaries all close would be taken for a complete response (abridged; no terminal chunk follows the `{}`):
 *       HTTP/1.1 429 Too Many Requests
 *       Retry-After: 7
 *       Transfer-Encoding: chunked
 *
 *       2
 *       {}
 *     So a part that declares one is not read at all, whole stream or not: it never certifies a refusal or a deadlock victim. The service's own batch answers carry neither this header nor a `Content-Length` on a part, as far as its
 *     documented samples show (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#batch-responses), so no answer it is known to give is lost. The `Content-Transfer-Encoding:
 *     binary` every part names in its MIME headers is not a transfer coding of the response, and a line of the BODY spelled like one is a body.
 * What the response's headers say is otherwise not read: it is the status line that makes a response, and the real service's shape after it (one blank line or two) is not something to turn an answer away for.
 */
function readResponse(doc, from, bodyFrom, to, results) {
  let at = bodyFrom;
  while (at < to && isBlank(doc.lines[at])) at += 1;
  const status = at < to ? STATUS_LINE.exec(doc.lines[at]) : null;
  if (!status) return false;
  let headersEnd = -1;
  const lengths = [];
  for (let i = at + 1; i < to; i += 1) {
    const text = doc.lines[i].trimEnd();
    if (DELIMITER_LIKE_LINE.test(text) || ANY_STATUS_LINE.test(text)) return false;
    if (headersEnd >= 0) continue;
    if (text === '') {
      headersEnd = i;
      continue;
    }
    // Matched with or without white space before the colon, as the length is: a server that is loose about the syntax is still declaring one, and a declaration is all that is looked for.
    if (/^transfer-encoding[ \t]*:/i.test(text)) return false;
    const length = /^content-length[ \t]*:[ \t]*(.*)$/i.exec(text);
    if (length) lengths.push(length[1]);
  }
  if (lengths.length > 0) {
    if (!/^\d+$/.test(lengths[0]) || lengths.some((value) => value !== lengths[0])) return false;
    // The counted bytes are the UTF-8 of the text, as the service counted them; what follows them is read back in the replacing mode, which is what a decoder
    // that met a character cut in two does (the test below only asks whether anything but white space is left).
    const body = encodeUtf8(headersEnd < 0 ? '' : textOf(doc, headersEnd + 1, to), UTF8_MODES.REPLACE);
    const counted = Number(lengths[0]);
    if (body.length < counted || decodeUtf8(body.subarray(counted), UTF8_MODES.REPLACE).trim() !== '') return false;
  }
  results.push({ status: status[1], text: doc.lines.slice(from, to).join('\n') });
  return true;
}

/**
 * Reads one part of an answer - the lines `from` up to `to` - and adds the operation it holds to `results`. True when the part is a change set whose every part reads, or one COMPLETE operation; false for anything else.
 *   - A change set is a part that declares a multipart body (`Content-Type: multipart/mixed; boundary=<change set>`) and then HAS one: it opens with `--<change set>` and closes with `--<change set>--`, and nothing but blank lines
 *     lies outside those two delimiters (partsOf). It must say its boundary, or the delimiters inside it cannot be told from text; one that is declared and never opened, opened and never closed, delimited by another boundary, or found
 *     inside another change set (`depth`) is not one the answer contains.
 *   - An operation is a part of `Content-Type: application/http` - or of no type - that holds one complete response (readResponse).
 *   - Nothing else is a part: another type, or no line at all, is not an operation that was answered.
 */
function readPart(doc, from, to, depth, results) {
  const head = headersOf(doc, from, to);
  if (head.type !== null && head.type.startsWith('multipart/')) {
    if (depth > 0 || head.boundary === null) return false;
    const parts = partsOf(doc, head.bodyFrom, to, head.boundary);
    return parts !== null && parts.every(([start, end]) => readPart(doc, start, end, depth + 1, results));
  }
  if (head.type !== null && head.type !== 'application/http') return false;
  return readResponse(doc, from, head.bodyFrom, to, results);
}

/**
 * The operations a complete, well-formed multipart `$batch` answer reports, as `{ status, text }` per operation (`text` is every line of its part, headers included), or null when the answer is anything else. Every
 * operation is a part of a change set, which is itself a part of the answer - the shape the service answers with (abridged; the live capture quoted at isBatchDeadlockVictim is of the same shape):
 *   --batchresponse_<id>
 *   Content-Type: multipart/mixed; boundary=changesetresponse_<id>
 *
 *   --changesetresponse_<id>
 *   Content-Type: application/http
 *   Content-Transfer-Encoding: binary
 *   Content-ID: 1
 *
 *   HTTP/1.1 204 No Content
 *   OData-Version: 4.0
 *
 *   --changesetresponse_<id>--
 *   --batchresponse_<id>--
 * The callers prove something about EVERY operation from this - that a change set was refused, or rolled back as a deadlock victim, as a whole (isBatchThrottled, isBatchDeadlockVictim, completeBatchStatus) - so the answer
 * is read only when ALL of it holds, what its parts hold as well as how they are delimited:
 *   - it is the multipart body of the boundary on its first line (partsOf): that outer delimiter `--<boundary>` opens it, the closing `--<boundary>--` ends it, and nothing but blank lines lies outside them;
 *   - a part that declares a multipart body is a change set (readPart): it names its boundary, and opens and closes exactly that boundary before the outer boundary goes on or closes. A change set the answer declares and never
 *     contains, one it opens and never closes, one whose delimiters are another boundary's, and one inside another change set are all out;
 *   - every other part is ONE COMPLETE operation (readResponse): a response that starts with a status line, whose body is as long as its `Content-Length` says and has no transfer coding (a part that declares a `Transfer-Encoding`, whole
 *     stream or not, is not read: whether a chunk stream is finished is not what the delimiters around it say). A part with no response in it is an operation nobody answered.
 * Anything missing or malformed - a change set left open or declared and absent, a part with no response at all, one with no status line or one cut off (`HTTP/1.1 20`), a body shorter than its `Content-Length`, a part that declares a
 * transfer coding, a part of another kind, text after a closing delimiter - makes the WHOLE answer null: a part that cannot be read is not one that can be left out, it may be the operation that succeeded. (Parts without a status line
 * used to be dropped, so an answer that closed its OUTER boundary proved the one part in it that happened to read; and a part with no response in it, or a change set declared and never opened, was let through the same way.)
 * See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api (the format is the OData batch's, 11.7 of
 * http://docs.oasis-open.org/odata/odata/v4.0/errata03/os/complete/part1-protocol/odata-v4.0-errata03-os-part1-protocol-complete.html)
 */
function batchResults(res) {
  if (!res || typeof res.body !== 'string') return null;
  const doc = linesOf(res.body);
  const first = doc.lines.findIndex((line) => !isBlank(line));
  const outer = first < 0 ? null : /^--(\S+)$/.exec(doc.lines[first].trim());
  if (!outer) return null;
  const parts = partsOf(doc, 0, doc.lines.length, outer[1]);
  const results = [];
  return parts !== null && parts.every(([start, end]) => readPart(doc, start, end, 0, results)) ? results : null;
}

/**
 * True when a `$batch` ANSWER proves the server refused it (HTTP 429), so nothing in it committed. A plain 429 means no operation
 * was even read; in a change set, which is atomic, an operation refused with a 429 takes the operations before it with it.
 * Two shapes qualify:
 *   - the whole request refused before any operation was read: a plain error answer with status 429, not
 *     a multipart one - service protection limits answer this way, e.g.
 *       HTTP 429  {"error":{"code":"0x80072322","message":"Number of requests exceeded the limit of 6000 over time window of 300 seconds."}}
 *   - a complete, well-formed multipart answer (batchResults) in which EVERY operation it answers is a 429 (read part by part, as
 *     isBatchDeadlockVictim reads a deadlock).
 * An answer that starts as a multipart envelope but is cut short, or is incomplete inside (a change set never closed, or declared and never opened; a part with no response in it, or with no status line; a body shorter than its response says;
 * a part that declares a transfer coding), proves nothing and is returned as it came.
 * See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits
 */
function isBatchThrottled(res) {
  if (!res) return false;
  const body = typeof res.body === 'string' ? res.body : '';
  const first = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  if (!/^--\S/.test(first)) return res.statusCode === 429;
  const results = batchResults(res);
  return !!results && results.length > 0 && results.every((r) => r.status === '429');
}

/**
 * The longest `Retry-After` the throttled operations of a multipart `$batch` answer carry in their OWN
 * headers, in milliseconds (capped as retryAfterMs caps it, at `cap`); 0 when none does. An operation refused
 * inside a batch is answered with its own status line and headers, which the outer response need not
 * repeat:
 *   HTTP/1.1 429 Too Many Requests
 *   Retry-After: 30
 *   Content-Type: application/json; odata.metadata=minimal
 */
function batchRetryAfterMs(res, now, cap = RETRY_AFTER_CAP_MS, parseDate) {
  const results = batchResults(res);
  if (!results) return 0;
  let longest = 0;
  for (const r of results) {
    if (r.status !== '429') continue;
    const m = /^Retry-After:[ \t]*(\S.*?)[ \t]*$/im.exec(r.text);
    if (m) longest = Math.max(longest, retryAfterMs({ 'retry-after': m[1] }, now, cap, parseDate));
  }
  return longest;
}

/**
 * The one HTTP status a COMPLETE multipart `$batch` answer reports for every operation it answers - 0 when the answer is not a complete, well-formed envelope (read as isBatchThrottled reads one, by batchResults: closed at its outer
 * boundary, every change set in it declared, opened and closed, every part a complete response with a status line and no transfer coding), has no operation, or its operations do not all say the same. A change set the service refuses AS A WHOLE is answered HTTP 200 with
 * the single part that failed (abridged):
 *   --batchresponse_<id>
 *   Content-Type: multipart/mixed; boundary=changesetresponse_<id>
 *
 *   --changesetresponse_<id>
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   HTTP/1.1 403 Forbidden
 *   Content-Type: application/json; odata.metadata=minimal
 *   --changesetresponse_<id>--
 *   --batchresponse_<id>--
 * so what the SDK sees - one result for twelve operations - is an answer it cannot account for, and the status the part carries is what says why. Which statuses a caller is looking for is its own business:
 * a change set that succeeded is uniform too (every part 204).
 */
function completeBatchStatus(res) {
  const results = batchResults(res);
  if (!results || results.length === 0) return 0;
  return results.every((r) => r.status === results[0].status) ? Number(results[0].status) : 0;
}

// ---- Which failures of the transport are worth sending a request again for ----------------------------------------------------------------
// `res` is what makeRequest (host/dataverse-auth.js) reports when the request itself failed: Node's own message for the error and - when Node gave one - its CODE, which the message spells only by chance:
//   { error: 'read ECONNRESET', code: 'ECONNRESET' }       { error: 'write EPIPE', code: 'EPIPE' }       { error: 'connect ETIMEDOUT 10.0.0.1:443', code: 'ETIMEDOUT' }       { error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }
//   { error: 'socket hang up', code: 'ECONNRESET' }       { error: 'Client network socket disconnected before secure TLS connection was established', code: 'ECONNRESET' }        (a reset in the middle of the TLS handshake)
//   { error: 'Request timed out' }       { error: 'Response aborted before it completed' }       { error: 'Response failed before it completed: aborted' }       { error: 'Connection closed before the response completed' }       (this module's own words: no code)
// A reset, a timeout, an answer cut off and a TEMPORARY failure of name resolution (EAI_AGAIN) can be gone on the next send, and are what this client sends again, on the throttle schedule. Nothing else is:
// a failure to VERIFY the server's certificate is a fact about this machine's trust store and the server, the same on every send, and sending the request six times only waited 23 s for the same refusal -
//   unable to verify the first certificate  (UNABLE_TO_VERIFY_LEAF_SIGNATURE)     certificate has expired  (CERT_HAS_EXPIRED)     self-signed certificate  (DEPTH_ZERO_SELF_SIGNED_CERT)
//   self-signed certificate in certificate chain  (SELF_SIGNED_CERT_IN_CHAIN)     Hostname/IP does not match certificate's altnames: ...  (ERR_TLS_CERT_ALTNAME_INVALID)     ...certificate verify failed
// - and neither is a host that does not exist (ENOTFOUND), a refused connection (ECONNREFUSED) or a message nobody recognises. So it is a list of what IS worth another send, and the rest returns at once.
// WHAT DECIDES is Node's code, when the failure came with one: a code in TRANSIENT_TRANSPORT_CODES is sent again and any other code is final, whatever the words beside it say. A certificate that does not verify quotes the host and the
// names the certificate carries, a name can spell anything (`DNS:ECONNRESET.example.com` is a valid alternative name), and a transient word found ANYWHERE in such a message sent the request six times. Only a failure with NO code - one this
// module words itself, or a transport that reports none - is read by its words, and there the phrases of a certificate that does not verify (CERTIFICATE_FAILURE) are read first, so a name quoted in them is not a reset either.
// Both are the same list host/retry-policy.js uses to tell the build a failure is a blip (TRANSPORT_CODES, TRANSPORT_WORDS, CERTIFICATE_WORDS), kept equal by a test: this file is copied into the pcf plugin, which has no policy.
// See https://nodejs.org/api/errors.html#common-system-errors, https://nodejs.org/api/tls.html#x509-certificate-error-codes and https://docs.openssl.org/3.0/man1/openssl-verification-flags/
const TRANSIENT_TRANSPORT_CODES = Object.freeze(new Set(['ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN']));
const TRANSIENT_TRANSPORT_FAILURE = /\b(?:ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN)\b|socket hang up|timed out|Connection closed before the response completed|Response (?:aborted|failed) before it completed|Client network socket disconnected before secure TLS connection was established/i;
// What Node and OpenSSL say when a certificate does not verify. Each phrase has a space or a slash in it, which no host name has, so a name that a transient message quotes cannot spell one; and each is the text of a code of Node's own list.
const CERTIFICATE_FAILURE = new RegExp([
  'unable to verify the (?:first|leaf) certificate', // UNABLE_TO_VERIFY_LEAF_SIGNATURE
  'unable to get (?:local )?issuer certificate', // UNABLE_TO_GET_ISSUER_CERT, UNABLE_TO_GET_ISSUER_CERT_LOCALLY
  'self[- ]signed certificate', // DEPTH_ZERO_SELF_SIGNED_CERT, SELF_SIGNED_CERT_IN_CHAIN
  'certificate (?:has expired|is not yet valid|revoked|not trusted|rejected|signature failure|chain too long|verify failed)', // CERT_HAS_EXPIRED, CERT_NOT_YET_VALID, CERT_REVOKED, CERT_UNTRUSTED, CERT_REJECTED, ... and OpenSSL 3's own
  'invalid CA certificate', // INVALID_CA
  "does not match certificate's altnames", // ERR_TLS_CERT_ALTNAME_INVALID: "Hostname/IP does not match certificate's altnames: Host: <host>. is not in the cert's altnames: DNS:<name>, ..."
].join('|'), 'i');
function isTransientTransportFailure(error, code) {
  if (typeof code === 'string' && code) return TRANSIENT_TRANSPORT_CODES.has(code);
  const words = String(error);
  return !CERTIFICATE_FAILURE.test(words) && TRANSIENT_TRANSPORT_FAILURE.test(words);
}
// The error thrown for a request that failed: the same message as ever - the caller has taken the access token out of it (scrubText, below) - with Node's code on it when Node gave one, which is Node's
// own name for the failure (`ECONNRESET`), never the request's or the service's words, so there is nothing in it to take out. The SDK wraps whatever this client throws in a ConnectionError of status 0 and keeps it as that error's `cause`, and the
// build's retry decision (host/retry-policy.js) reads the code there - so a certificate that does not verify is not run again because a name in its message spells a reset.
function transportError(res, message) {
  return Object.assign(new Error(message), typeof res.code === 'string' && res.code ? { code: res.code } : {});
}

// ---- The access token, taken out of what a service says -----------------------------------------------------------------------------
// An answer that is not a success comes back from this client with every token it sent taken out of it, and so does a transport failure's text, by the one scrubber in engine/support/token-scrub.js. Its names are
// exported from here too, for the callers that take them from this client (scripts/host/power-apps-service-client.js, scripts/solution-settings.js).
// The host capabilities a client cannot do without, each a function: the socket, the token, the clock, randomness, the waiting, the
// reader of an HTTP date, and the check of an environment URL. `url` is a port object (engine/ports/url.js).
const REQUIRED_HOST = Object.freeze(['request', 'getToken', 'now', 'random', 'sleep', 'parseDate', 'dataverseOrigin']);

/**
 * Build an HttpClient bound to one Dataverse org.
 * @param {string} orgUrl - e.g. https://contoso.crm.dynamics.com
 * @param {object} deps - what the host supplies (all required unless said otherwise):
 *   `request(opts)` -> Promise of the answer, the shape of host/dataverse-auth.js makeRequest: `{ statusCode, headers, body }`, or `{ error, code?,
 *   incompleteResponse?, statusCode? }` for a request that failed. `opts` is `{ url, method, headers, body, includeHeaders: true, timeout, binary?,
 *   and the request's scope, if any (read it with request-scope.js scopeOf) }`: `timeout` is the socket's idle limit in milliseconds and `binary`
 *   asks for the body as bytes.
 *   `getToken(origin, { fresh? })` -> the bearer token for the origin, or null; called synchronously.
 *   `now()` -> epoch milliseconds; `random()` -> a number in [0, 1); `sleep(ms)` -> a promise that resolves after `ms`.
 *   `url` -> the URL port, `{ parse(text) }` (engine/ports/url.js); `parseDate(text)` -> epoch milliseconds or NaN (see retryAfterMs).
 *   `dataverseOrigin(text)` -> the canonical origin of a Dataverse environment URL, or null (host/dataverse-origin.js).
 *   Optional: `tokenFailureMessage(origin, fallback)` -> the words of a failed token request (the fallback when absent); `noteToken(token)`, told
 *   every token the client sends, for a host that keeps them out of everything it writes (host/output-redaction.js); `toHostBytes(bytes)`, the host's
 *   own form of bytes the client hands out - a request body of bytes and an answer whose bytes it rewrote (identity when absent).
 *   And what a caller may set: the hooks of engine/transport/send-hooks.js (`sendOnce`, `workflowEffectGate`, `admitScope` and, beside it, `noteIssued`), each
 *   asked as that module says - a client given none sends exactly as it always did - and
 *   `throttle`, the budget a run allows itself for waiting out a throttled service (engine/transport/throttle-budget.js: `fits`, `spend`, `announce`, `decline`, `note`), which every wait this client takes for a throttled answer (HTTP 429) is
 *   then drawn from - see `waitOutThrottle`. A client given none waits exactly as it always did, and the pcf plugin, which has none, never passes one.
 * @param {{ resendSafeReads: boolean, noteParsed?: (value: unknown) => void, ownKeyCopies?: boolean, hostSigned?: true }} [options] - what only the run transport passes, and only for a gated session whose read policy
 *   admits nothing but bodyless GETs (run-transport.js `openSession`): `resendSafeReads`, re-send such a GET the port failed after
 *   dispatch was possible, by its words (answer-evidence.js mayResendSafeRead), as the command line's socket did. It is kept apart
 *   from `deps` so that a client made without it looks up exactly what it always did on the host's object - an ungated caller's
 *   dependencies are never asked a new question. `noteParsed(value)`, read once and only as an own property: told each success body the language's own JSON.parse made here, before it is returned (a read session marks them, support/clone.js `markParsed`). `ownKeyCopies`, read once and only as an own property, on only when exactly true: a hosted run's session's failure answers are copied by token-scrub.js `scrubOwnKeys`, each key the copy's own. `hostSigned`, read once by its own descriptor (an accessor is refused unrun, as is a value not a boolean), on only when exactly true: a session its host signs (see `hostSigned` below) - no token is asked for or attached, and a 401 is not answered by signing again; `getToken` is then one that refuses (ports/credentials.js composeHostCredentials).
 * @returns {{get,post,patch,delete,put,postRaw,patchRaw}}
 */
function createHttpClient(orgUrl, deps, options) {
  const host = deps && typeof deps === 'object' ? deps : {};
  const missing = REQUIRED_HOST.filter((name) => typeof host[name] !== 'function');
  if (!host.url || typeof host.url.parse !== 'function') missing.push('url');
  if (missing.length > 0) throw new TypeError(`createHttpClient: the host must supply ${missing.join(', ')}`);
  // Fail closed: an options object that does not say exactly true or false is a caller's mistake, refused rather than read as off.
  if (options !== undefined && (options === null || typeof options !== 'object' || typeof options.resendSafeReads !== 'boolean')) {
    throw new TypeError('createHttpClient: options are { resendSafeReads: boolean }');
  }
  // Read ONCE, as the options' own property only: the value checked is the one called, and nothing inherited is ever told a body.
  const noteParsed = options !== undefined && Object.hasOwn(options, 'noteParsed') ? options.noteParsed : undefined;
  if (noteParsed !== undefined && typeof noteParsed !== 'function') throw new TypeError('createHttpClient: options.noteParsed is a function when given');
  const { dataverseOrigin, parseDate, url: urlPort } = host;
  const tokenFailureMessage = typeof host.tokenFailureMessage === 'function' ? host.tokenFailureMessage : (_origin, fallback) => fallback;
  const noteToken = typeof host.noteToken === 'function' ? host.noteToken : () => {};
  const toHostBytes = typeof host.toHostBytes === 'function' ? host.toHostBytes : (bytes) => bytes;
  // A session whose read policy admits only bodyless GETs may re-send one the port failed after dispatch was possible, by its words
  // (answer-evidence.js mayResendSafeRead) - so its reads retry as the command line's did. Off unless the session says so; `ownKeyCopies` (an own `true` only) as well.
  const hostSignedOwn = options !== undefined ? Object.getOwnPropertyDescriptor(options, 'hostSigned') : undefined;
  if (hostSignedOwn !== undefined && !('value' in hostSignedOwn && typeof hostSignedOwn.value === 'boolean')) throw new TypeError('createHttpClient: options.hostSigned is true when given');
  const resendSafeReads = options !== undefined && options.resendSafeReads === true, ownKeyCopies = options !== undefined && Object.hasOwn(options, 'ownKeyCopies') && options.ownKeyCopies === true, hostSigned = hostSignedOwn !== undefined && hostSignedOwn.value === true;
  // Same-origin guard: this client attaches an Azure bearer token for the org, and the SDK always calls back with a FULL URL under that org (instanceUrl +
  // /api/data/v9.x/...). To keep the credential boundary fail-closed, construction requires a Dataverse environment ORIGIN (the same check every token request
  // makes, see `dataverseOrigin`), the token is requested for that validated origin rather than the caller's text, and any request to a different origin is refused.
  const expectedOrigin = dataverseOrigin(String(orgUrl));
  if (!expectedOrigin) {
    throw new Error(`Invalid Dataverse org URL "${orgUrl}": expected the environment's https:// origin only (e.g. https://contoso.crm.dynamics.com).`);
  }
  const clean = expectedOrigin;
  function assertSameOrigin(url) {
    const target = urlFactsOf(urlPort, url);
    if (target === null) throw new Error(`Refusing to send the Dataverse token to a non-absolute URL: ${url}`);
    if (target.origin !== expectedOrigin) {
      throw new Error(`Refusing to send the Dataverse token for ${expectedOrigin} to a different origin (${target.origin}); the request URL must be under the --env org URL.`);
    }
    return target;
  }
  const getToken = host.getToken;
  const request = host.request;
  const hooks = createSendHooks(host);
  const sleep = host.sleep;
  const random = host.random;
  const now = host.now;
  // Transient HTTP statuses worth retrying with backoff - throttling, gateway hiccups, and
  // SQL deadlocks (Dataverse surfaces deadlock 1205 as a 500 under load). A publish is the exception (`publishOnce`, in `call`).
  //
  // \u26a0 502/503/504 come from an INTERMEDIARY, so the write behind them may have COMMITTED - and this
  // retry then re-sends it. For a CONDITIONAL write (every SDK form, view, chart, dashboard and app
  // update carries `If-Match`) or a KEYED create (a client-minted id, such as a business process
  // flow), the re-send meets the row the first attempt already created or bumped, so the outcome
  // comes back as a definitive-looking 412 - a version conflict, or "already exists" - for a write
  // that succeeded. That is a spurious FAILURE, never a lost write, and it halts the build with the
  // remedy for that code (`requireSuccessfulPush`, host/entity-provision.js). Note "already exists" is
  // NOT cleared by simply re-running: the workspace keeps the copy it never recorded as pushed, which
  // is why that halt names a workspace reset. Without the retry the same commit would still fail (as
  // a bare 502), while an attempt that genuinely did not commit would no longer recover. So the
  // policy stays.
  // It is NOT safe for a write whose failure path must know whether the first attempt landed: the
  // SDK's business-process-flow `update`/`delete` settle an ambiguous deactivate by re-reading the
  // row, and this retry pre-empts that. The plugin reaches neither cycle: its stage edits of a flow it
  // reuses (applyBpfStages, scripts/host/sdk-build.js) are the SDK's in-place writes - an Active flow's ONE
  // `$batch` change set of PATCHes on `/workflows(<id>)` under `If-Match`, which this client sends once
  // (a `$batch`, below) and the SDK re-sends itself while the customization lock refuses it, bound by
  // the same `If-Match`; a Draft flow's one PATCH under `If-Match` - and teardown deactivates and deletes a
  // flow's row through the record surface (host/sdk-teardown.js). Exempt such writes from the retry before anything issues them.
  const TRANSIENT = new Set([429, 500, 502, 503, 504]);
  // How long to wait for an answer before giving up. A WRITE gets far longer than a read, because a
  // write we stop waiting for is not a failed write - the server may still be executing it, so its
  // outcome becomes UNKNOWN, and every recovery from an unknown outcome is worse than waiting. A
  // read is safe to abandon and re-issue.
  // MEASURED live: activating a business process flow on a table created seconds earlier ran past
  // 60 s (the platform creates the flow's backing table inside that request). At the old 60 s limit
  // the activation committed after the client gave up; the re-send was refused with a 412 against
  // the version the first attempt had produced, and the flow's create rolled itself back on that
  // false "concurrent edit" - a build that failed over a write that had succeeded.
  const READ_TIMEOUT_MS = 60000;
  const WRITE_TIMEOUT_MS = 300000;
  // Jittered, capped exponential backoff (throttleBackoffMs, which says why).
  const backoffMs = (attempt) => throttleBackoffMs(attempt, random);
  // The wait before re-sending an answered request: the backoff above, or longer when the answer asks
  // for longer in `Retry-After` (retryAfterMs, capped).
  const retryWaitMs = (res, attempt) => Math.max(backoffMs(attempt), retryAfterMs(res.headers, now(), RETRY_AFTER_CAP_MS, parseDate));

  // The run's budget for waiting out a throttle (engine/transport/throttle-budget.js), when the caller gave one - and it must have everything this client calls on it, or it is no budget. This file is copied into the pcf plugin, which has no
  // budget and no such module, so the budget is something a caller hands in and never something this file loads: a client made without one waits exactly as it always did.
  const throttle = ['fits', 'spend', 'announce', 'decline', 'note'].every((name) => host.throttle && typeof host.throttle[name] === 'function') ? host.throttle : null;
  // What THROTTLING is here: the service refusing a request because of its limits - HTTP 429, alone or as every operation of a `$batch`. A 5xx is not: a customization lock or a SQL deadlock victim is a 500, and a gateway's hiccup a 502, 503
  // or 504, each is re-sent on its own schedule (with the Retry-After it carries, capped at a minute), and neither is a reset connection. None of those waits is the budget's.
  //
  // The wait before a throttled request is sent again, for a client that has a budget: the schedule's wait or what the service asked in `Retry-After`, whichever is longer - and the ask WHOLE, not capped at a minute. The cap keeps a large value
  // from stalling a run for minutes on every attempt, which the budget now does for all the attempts together, and a request sent before the service is ready is refused again and spends one of its six attempts. The wait is drawn from the budget,
  // placed on the clock (`at`: the requests this client sends at once are throttled alike and wake together, and what the run waited is the time it spent waiting, not the sum of their waits), and announced when it is long.
  // Resolves true when the wait was taken. It resolves false when the wait does not fit: nothing is waited for, and the caller hands the throttled answer back as it came - as it does when the sends run out - so what the SDK reports is the 429 it is, a
  // refusal that started nothing. That answer says nothing of what the service asked (the SDK's error holds no headers) or of why no more was sent, so the budget is told (`decline`), and the build, which owns the halt, says it.
  // See https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations for what a service protection limit asks of the caller.
  async function waitOutThrottle({ res, attempt, method, url, batch }) {
    const at = now();
    // `batch`: an operation refused inside a `$batch` answer carries its own Retry-After, which the outer response need not repeat.
    const asked = Math.max(retryAfterMs(res.headers, at, Infinity, parseDate), batch ? batchRetryAfterMs(res, at, Infinity, parseDate) : 0);
    const wait = Math.max(backoffMs(attempt), asked);
    if (!throttle.fits(wait, at)) {
      throttle.decline({ askedMs: asked, waitMs: wait });
      return false;
    }
    const added = throttle.spend(wait, at);
    throttle.announce(`the service throttled ${method} ${urlFactsOf(urlPort, url).pathname} (HTTP 429); waiting ${Math.ceil(wait / 1000)} s before sending it again (${throttle.note()})`, added);
    await sleep(wait);
    return true;
  }

  // Every access token this client has sent - the one a 401 refresh replaced as well as the one that replaced it, because a service may repeat either - for taking it out of an answer that is not a success
  // and out of a transport failure's text (the scrubber above). A success is never given to these.
  const tokensSent = new Set();

  // The sends of a write that may have run, whatever answered them: `POST <url>`, or what a publish publishes (send-hooks.js sendKeys), once a send of it got no answer, was cut off, or was answered by the
  // service being down, late or throttling (5xx; a 408; a 429 that is not the service protection limits). Such a send can have been applied; an answer to a LATER send of the
  // same request - a re-send of this client's loop, or the SDK's own re-call - says nothing about it. A failure delivered afterwards says so (HTTP_SEND_HISTORY),
  // so a caller that reads the later answer as a definitive refusal (the business-rule gate in scripts/host/sdk-build.js) can tell it is not. Kept for the client's life and
  // never cleared: it only ever turns a caller's skip into the halt it always was.
  // Bounded at MAX_AMBIGUOUS_SENDS keys, and never by forgetting one: forgetting an ambiguous send would let a later refusal of that request read as definitive, which
  // is the false skip this ledger exists to prevent. Past the bound the client keeps no more keys and answers "an earlier send was ambiguous" for EVERY request from
  // then on (`ambiguityOverflowed`, sticky) - the only consumer, the business-rule gate, then halts instead of skipping, which is the safe side.
  const ambiguousSends = new Set();
  let deadlockWaitedMs = 0;
  let ambiguityOverflowed = false;
  const earlierSendAmbiguous = ({ meets }) => ambiguityOverflowed || meets.some((key) => ambiguousSends.has(key));
  const rememberAmbiguousSend = ({ leaves }) => {
    if (ambiguityOverflowed) return;
    for (const key of leaves) ambiguousSends.add(key);
    if (ambiguousSends.size > MAX_AMBIGUOUS_SENDS) {
      ambiguityOverflowed = true;
      ambiguousSends.clear();
    }
  };
  const isAmbiguousAnswer = (res) => Boolean(res.error) || res.statusCode >= 500 || res.statusCode === 408 || (res.statusCode === 429 && !isServiceProtectionRefusal(res));
  const scrubText = (text) => [...tokensSent].reduce((out, sent) => scrub(out, sent), String(text));
  const scrubValue = (value) => [...tokensSent].reduce((out, sent) => (ownKeyCopies ? scrubOwnKeys : scrubAnswer)(out, sent), value);
  // Bytes are returned as they are unless they hold the token as text: bytes that are not text, or hold no token, are never decoded into something else.
  // They are read as UTF-8 in the replacing mode, which keeps a byte order mark, and written back as UTF-8 only when a token came out of them.
  const scrubBytes = (bytes) => {
    if (!isBytes(bytes) || bytes.length === 0 || tokensSent.size === 0) return bytes;
    const text = decodeUtf8(bytes, UTF8_MODES.REPLACE);
    const clean = scrubText(text);
    return clean === text ? bytes : toHostBytes(encodeUtf8(clean, UTF8_MODES.REPLACE));
  };

  let token = null;
  function ensureToken(options = {}) {
    if (!token) {
      token = getToken(clean, options);
      if (!token) {
        throw new Error(tokenFailureMessage(clean, `Failed to get Azure CLI token for ${clean}. Run 'az login' first.`));
      }
    }
    return token;
  }

  // `note` (a success's `noteParsed`) is told only what the parser this module loaded with made: JSON and its parse are read once a
  // body, and one installed since parses as before, untold. Told outside the try (its throw is no 'not JSON'); a non-text body never is.
  function parseBody(raw, note = null) {
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (typeof raw !== 'string') return raw;
    let parser;
    let parsed;
    try { const json = JSON; parsed = callWith((parser = json.parse), json, [raw]); } catch { return raw; }
    if (note !== null && parser === OWN_JSON_PARSE) note(parsed);
    return parsed;
  }

  /**
   * @param {object} [ctl] - transport controls, independent of the OData semantics:
   *   `rawBody` returns the response body as the decoded string it arrived as, skipping parseBody;
   *   `bytes` returns the response body as the bytes it arrived as - never decoded - and sends a Uint8Array request body
   *   verbatim, with its Content-Length and the caller's Content-Type (a file's content, which is bytes, not JSON or text); `entered` the call's token (send-hooks.js `enter`) when its method asked for it before reading the URL.
   */
  async function call(method, url, body, options, ctl = {}) {
    const entered = 'entered' in ctl ? ctl.entered : hooks.enter(options); const target = assertSameOrigin(url); // never attach the org's bearer token to a foreign origin
    const hasBody = body !== undefined && body !== null;
    const bodyOut = !hasBody ? null
      : ctl.bytes ? toHostBytes(bytesView(body, 'a request body of bytes').view)
        : (typeof body === 'string' ? body : JSON.stringify(body));
    // DELETE retry policy splits by endpoint, because the two kinds fail oppositely:
    //  - METADATA deletes (EntityDefinitions / RelationshipDefinitions / GlobalOptionSetDefinitions)
    //    are async-idempotent: a slow one client-times-out while completing server-side, and a retry
    //    just gets the cosmetic 404 (tolerated as deleted). These KEEP retry - otherwise a slow
    //    table/relationship delete surfaces a false "timed out" failure.
    //  - RECORD deletes (webresourceset, appmodule, savedquery, appaction, solutions, ...) must NOT
    //    retry: Dataverse's "More than one concurrent Delete requests detected" guard PERMANENTLY
    //    wedges the record when a retry races the still-in-flight first delete (web-resource deletes
    //    SQL-time-out under load and trip exactly this). One delete keeps the failure re-runnable -
    //    unless the server ANSWERS that it did not run it (see the re-sends below).
    //  - A `$batch` change set is a POST, but it CARRIES record deletes (the SDK deletes an app and its sitemap in one atomic change set), so it inherits the record-delete hazard above. It is also ambiguous on failure: the
    //    server may have committed while the response was lost, so a blind re-issue is exactly the racing retry that wedges the row. Issue it once and let the SDK surface the unknown outcome to the caller - unless its answer
    //    proves no operation in it ran, and it is a batch of conditional deletes or, for a 429 only, one of column creates (see the re-sends below).
    const method_ = String(method).toUpperCase();
    const isMetadataDelete = /\/(EntityDefinitions|RelationshipDefinitions|GlobalOptionSetDefinitions)\b/i.test(url);
    const isBatch = method_ === 'POST' && /\/\$batch(\?|$)/i.test(url);
    const recordDelete = method_ === 'DELETE' && !isMetadataDelete;
    // A request the CALLER says is sent once, whatever answers it (`sendOnce`): one whose repeat would do the work twice, or fail in a way that
    // hides what the first send did - a solution import, which the platform runs to its end and which a gateway can answer 504 after it started.
    // Every way the loop below sends a request again is closed for it: a transport failure, a transient status (429, 5xx), the 401 token refresh, and the two
    // answers on which a record DELETE or a `$batch` is re-sent in spite of its own rule (a 429 and a SQL deadlock victim, below), each of which the server may
    // answer AFTER it accepted the request. The first answer is handed to the SDK as it came, so its status and its code survive, and what happened to the work is
    // the caller's to look up. The exceptions of a record DELETE and a `$batch` stay what they were for every request the caller does not name.
    // A business rule's or process flow's workflow write, under a persisted effect (`workflowEffectGate`, see createHttpClient): refused unsent when it
    // does not match that effect, and otherwise sent exactly once, because a repeat of a write that may have run is what the effect record exists to stop.
    // A gate answers null for every other request, so the request is sent below exactly as it would be without one.
    // The request's explicit scope, the headers an explicit admission answered, the workflow gate's send handle and the
    // send-once rule (engine/transport/send-hooks.js decide). With an admission, the conditional test and every send below
    // use the headers it answered and never read the caller's object again, so what is screened is what leaves. Without
    // one - every client the build makes today, on the ambient route - the caller's headers are read at each look.
    const { scope, admitted, effectSend, once } = hooks.decide(method_, url, bodyOut, options, ctl.bytes === true, entered);
    const noRetry = recordDelete || isBatch || once;
    // A typed SDK's write (answer-evidence.js writesOnce): sent once, but for the service protection refusal that asked for a wait, a 401 and a send proved never to have left.
    const writeOnce = !once && method_ !== 'GET' && method_ !== 'HEAD' && writesOnce(options);
    // A PUBLISH (`POST .../PublishXml`, `.../PublishAllXml`) is sent ONCE on a 5xx, on a transport failure and on a 429 - but for the two answers that prove
    // the platform never started it: a 401 (refused before it ran: the token is refreshed and the publish sent again, as any request is) and a 429 of the
    // service protection limits (isServiceProtectionRefusal: waited out like any throttled request, inside the run's budget when the client has one).
    // MEASURED on a test environment (four probe runs, 2026-10-20, the customization lock held by six concurrent business-process-flow activations): a
    // publish the lock refused - HTTP 429 `0x80071151` "Cannot start the requested operation [Publish] because there is another [WorkflowSetState] running...",
    // answered after 33-66 s - is NOT shown to change nothing. Of 7 web-resource writes whose publish it refused at least once, a later ACCEPTED publish
    // published the OLD content in 4; an accepted re-send answered 204 while publishing the old content; and an app was seen published right after its
    // publish was refused. So a re-send turns a loud refusal into a quiet stale publish - which the SDK reads back for a web resource (WEB_RESOURCE_UNVERIFIED)
    // and for an app, form, view or dashboard nothing does - and it is the SDK's rule that a publish is never re-sent but as a SQL deadlock victim, which
    // this client's re-send underneath it defeated. A deadlock victim is re-sent HERE, below, and by no other layer: see SQL_DEADLOCK_VICTIM. A 5xx from a
    // gateway (502, 503, 504) may sit in front of a publish that ran, and a transport failure in front of one that is still running: neither is re-sent.
    // In 15 live builds, no-op rebuilds and teardowns of the release before this one, the plugin sent 30 publishes and none was answered 429 or 5xx: this
    // bites only under real contention.
    const publishOnce = !once && isPublishRequest(method_, url, urlPort);
    const keysOfSend = () => sendKeys(method_, url, publishOnce || (once && isPublishRequest(method_, url, urlPort)) ? bodyOut : undefined, target.pathname);
    const isWrite = method_ !== 'GET' && method_ !== 'HEAD'; // A HEAD changes nothing, as a GET does not (RFC 9110 section 9.2.1); none is sent yet.
    // A CONDITIONAL write that got NO answer (a timeout or a dropped connection) is never re-sent.
    // It may still commit - and if it does, the re-send carries a token the first attempt already
    // superseded, so it can only be refused with a 412 that reads exactly like somebody else's edit.
    // The SDK acts on that: a business process flow create rolls itself back on a version conflict
    // in its activation step, which is how one committed-but-slow activation failed a whole build.
    // Surfacing the unknown outcome instead lets the caller report what really happened, and the
    // idempotent rebuild then adopts whatever did land. A conditional write that got an ANSWER
    // (429, 5xx) keeps the status retry above; that trade-off is unchanged.
    const headerNames = isWrite ? Object.keys(admitted || (options && options.headers) || {}) : [], conditional = headerNames.some((h) => h.toLowerCase() === 'if-match'), rowCreate = method_ === 'POST' && isRowCreate(method_, target.pathname, headerNames);
    // CreateMultiple keeps the row create's send rule regardless of writeOnce or condition headers: replay inserts every row again.
    const bulkCreate = method_ === 'POST' && !rowCreate && isBulkCreate(method_, target.pathname), createOnce = rowCreate || bulkCreate;
    // A create's transport Error, marked by what its answer proves (a lost row-create answer for the SDK, a send proved never dispatched for the build).
    // Any write's transport Error whose answer was lost is marked for the caller that can read it back (answer-evidence.js markWriteAnswerLost); another write's, proved never dispatched, as not sent (markWriteNotSent).
    const markCreate = (error, res) => markWriteNotSent(markWriteAnswerLost(bulkCreate ? markBulkCreateFailure(error, res) : markRowCreateFailure(error, rowCreate && res), isWrite && res), isWrite && !createOnce && res);

    // What the caller is given for an answer that is not sent again - the last the loop got, or a throttled one a budgeted client did not wait for. An answer that is not a success is what an SDK makes an error message of (it quotes the body, and the
    // scripts print that message), so the token is taken out of it first - the body in whatever mode it is read in, and the headers. A success is the caller's data and is returned exactly as it came.
    const deliver = (res, history, due = res) => { // `due`: the answer whose delay a governed publish waits by (send-hooks.js dueOf), so what is told of it is that wait
      if (ctl.tell) ctl.tell({ res, history });
      if (!(res.statusCode >= 200 && res.statusCode < 300)) {
        const text = (value) => (typeof value === 'string' ? scrubText(value) : value);
        const answer = {
          status: res.statusCode,
          headers: scrubValue(res.headers || {}),
          body: ctl.bytes || isBytes(res.body) ? scrubBytes(res.body) : ctl.rawBody ? text(res.body) : scrubValue(parseBody(text(res.body))),
        };
        // The SDK keeps a failure's body as the `cause` of the error it raises, the same object, so this reaches the caller of the SDK. A raw answer's text
        // carries nothing, so its history goes on the answer itself (a raw success's too, below), for a caller that sees it (transport/sdk-session.js hearing).
        const bodyHolds = answer.body && typeof answer.body === 'object' && !isBytes(answer.body);
        if (history && (bodyHolds || ctl.rawBody)) Object.defineProperty(bodyHolds ? answer.body : answer, HTTP_SEND_HISTORY, { value: history, enumerable: false });
        // A Retry-After the answer gave, uncapped (the build bounds what it waits by its own budget): only for a body that is an object, the one the SDK keeps.
        const at = now();
        const askedMs = retryAfterMs(due.headers, at, Infinity, parseDate);
        if (askedMs > 0 && answer.body && typeof answer.body === 'object' && !isBytes(answer.body)) {
          Object.defineProperty(answer.body, HTTP_RETRY_AFTER, { value: Object.freeze({ askedMs, notBefore: at + askedMs }), enumerable: false });
        }
        return answer;
      }
      const ok = { status: res.statusCode, headers: res.headers || {}, body: ctl.rawBody || ctl.bytes ? res.body : parseBody(res.body, noteParsed) };
      return history && ctl.rawBody ? Object.defineProperty(ok, HTTP_SEND_HISTORY, { value: history, enumerable: false }) : ok;
    };

    // Retry: on a 401, refresh the token and send again (no backoff) while attempts remain; back off on transient 5xx/429.
    // 6 attempts with capped jittered backoff rides out a per-entity customization lock that
    // can stay held for ~20s while a prior metadata op or publish settles.
    const maxAttempts = 6;
    let publishDeadlocked = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const last = attempt === maxAttempts - 1;
      let bearer = null; if (!hostSigned) try { bearer = ensureToken(); } catch (e) { if (attempt === 0 && publishOnce && !ctl.rawBody && !ctl.bytes && typeof url === 'string' && !earlierSendAmbiguous(keysOfSend())) firstTokenFailed(options, e); throw e; } // a governed publish's first credential: never sent (send-hooks.js)
      if (bearer !== null && bearer.length >= MIN_SCRUBBED_TOKEN_LENGTH) tokensSent.add(bearer);
      // Told to the host (`noteToken`), which on the command line notes it for everything the process writes, not only for this client's answers: a service may repeat a token it was sent by any client, in an answer that is a success (host/output-redaction.js).
      if (bearer !== null) noteToken(bearer);
      // An explicit admission's gate is told it too, with the scope of the request it signs (send-hooks.js `issued`): it holds
      // this attempt's Authorization to the credential issued for ITS request. Nothing for a client given no admission.
      hooks.issued(bearer, scope);
      const headers = {
        ...(bearer !== null ? { Authorization: `Bearer ${bearer}` } : {}),
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        ...(admitted || (options && options.headers) || {}),
      };
      refuseDisagreeingSpellings(headers); if (publishOnce) governCapture(options, headers); // a governed publish's 429 keeps every Retry-After line (send-hooks.js)
      if (ctl.bytes) {
        // A file's content: the bytes as they are. `$value` answers the content, not JSON, so it is asked for as any type.
        if (!(admitted ? Object.keys(admitted).some((h) => h.toLowerCase() === 'accept') : options && options.headers && Object.keys(options.headers).some((h) => h.toLowerCase() === 'accept'))) headers.Accept = '*/*';
        if (bodyOut) {
          if (!headers['Content-Type']) headers['Content-Type'] = 'application/octet-stream';
          headers['Content-Length'] = String(bodyOut.length);
        }
      } else if (bodyOut && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
      }

      // The effect is durably marked as possibly sent before the request leaves; a failed mark leaves it unsent. A mark that answers a promise
      // is waited for; one that answers a plain value (every store today) is joined in this turn, so the send leaves exactly when it did before.
      // The marks made here - a managed create set's seals (managed-create-set.js: `sealRowDispatch` for one row and for a batch, `markRowEffectDispatch` for a completion
      // effect) and a workflow effect's dispatching mark (workflow-effect-gate.js `markEffectDispatching`) - come BEFORE `request`, so before every decision below it (a
      // gated session's policy, its dispatch observers, the gate's create pins and last checks), any of which can still stop it unsent: each is a debt of "may have been sent",
      // never "sent", unknown until a handed-off request's reply is read (pinned by a row-seal test, not proven for every handle). Not moved after that final decision: it and the port are one turn with nothing awaited (final-leave.js `commit`), a mark may answer a promise, and this order is the ungated route's too.
      const marked = dispatching(effectSend);
      if (marked) await marked;
      // Nothing is awaited from here to the hand-over: the handle's last check and the scope's lifetime fence (send-hooks.js `leaving`), on every attempt, run in this turn.
      leaving(effectSend, scope);
      let res;
      try {
        // The scope goes to `request` too, so a wrapper of it (the publication barrier's gateRequest, an observer) reads the authority this request was judged by.
        res = await request(withRequestScope({ url, method, headers, body: bodyOut, includeHeaders: true, timeout: isWrite ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS, ...(ctl.bytes ? { binary: true } : {}) }, scope));
      } catch (e) {
        if (isWrite && !(e && e.code === 'gate-scope-refused')) rememberAmbiguousSend(keysOfSend()); // no answer: it may have been handed off, unless a gate refused it (context/scope-lineage.js)
        if (effectSend) { const noted = answered(effectSend, { error: String((e && e.message) || e) }); if (noted) await noted; }
        throw e;
      }
      if (isBatch && /\nTransfer-Encoding:/i.test(res.body)) res = require('./grouped-answer.js').readableRefusal(res, bodyOut); // A change set's whole refusal that came in chunks: read without them from here on, by the SDK too.
      const noted = answered(effectSend, res);
      if (noted) await noted;
      // Read before this answer is recorded: what matters to a caller is whether an EARLIER send was ambiguous.
      const sendKey = keysOfSend();
      const history = { sends: attempt + 1, earlierAmbiguous: earlierSendAmbiguous(sendKey) }, classed = publishOnce && !res.error && !(res.statusCode >= 200 && res.statusCode < 300) ? answerClass(options, res, history, now) : null;
      // A publish that ended as a deadlock victim may be sent again, here and by the build, so it is no send in doubt; the history says that there was one, for what is said of the published copy.
      const publishVictim = publishOnce && !res.error && (classed ? classed === 'victim' : isSqlDeadlockVictim(res) || (res.statusCode === 500 && swallowedDeadlock((parseBody(res.body) || {}).error)));
      if (publishVictim || publishDeadlocked) publishDeadlocked = history.deadlocked = true;
      if (isWrite && (classed ? classed === 'lock' || classed === 'unknown' : !publishVictim && isAmbiguousAnswer(res))) rememberAmbiguousSend(sendKey);
      if (res.error) {
        if (conditional) {
          throw markWriteAnswerLost(transportError(res, `Request failed: ${scrubText(res.error)} \u2014 this conditional ${method_} was not re-sent, because it may still commit and a re-send could only be refused as a false version conflict`), res);
        }
        // The server ANSWERED (status and headers arrived) and the body was then cut off. A POST may
        // already have been applied - re-sending a create here made a second row - so it is reported
        // as an uncertain outcome rather than replayed. The idempotent rebuild adopts whatever landed.
        // Reads, PATCH/PUT and metadata deletes keep the retry below.
        if (res.incompleteResponse && method_ === 'POST') {
          throw markCreate(transportError(res, `Request failed: ${scrubText(res.error)} \u2014 the server had already answered ${res.statusCode}, so this POST may have been applied; it was not re-sent. Re-run to reconcile.`), res);
        }
        // A failure the port decided alone once the request may have been dispatched is never re-sent, whatever its words say (answer-evidence.js): the older socket never gave it, so the transient rule was not made for it. Nor a row create (answer-evidence.js isRowCreate, judged once per call, for a POST only, from the path the origin check read and the header names the conditional test above listed, so a failure parses nothing more and no request's headers are read or listed more often than before the rule existed) unless its evidence proves it never left: a reset cannot say the service did not apply it. Such a create whose answer was lost (createAnswerLost) is thrown marked for the SDK, here and above, so it stops with the sent id, and one proved never dispatched is marked for the build; neither mark is a licence to send again.
        const resendable = createOnce || writeOnce ? provedNotDispatched(res) : mayResend(res) || (resendSafeReads && method_ === 'GET' && bodyOut === null && mayResendSafeRead(res));
        if (last || noRetry || publishOnce || !resendable || !isTransientTransportFailure(res.error, res.code)) {
          if (ctl.tell && provedNotDispatched(res)) ctl.tell({ kind: 'unsent', history });
          throw markCreate(transportError(res, `Request failed: ${scrubText(res.error)}`), res);
        }
        await sleep(backoffMs(attempt));
        continue;
      }
      if (res.statusCode === 401 && classed !== 'unknown' && !last && !once && !hostSigned) {
        // The process-wide token memo is safe for ordinary repeats, but a 401 is the server telling us this token was rejected. The retry must bypass that
        // memo or it can only resend the same rejected bearer value and convert a refresh path into a guaranteed second 401. A 401 was refused before it
        // ran: when no fresh credential comes, that is told to the call's receipt (send-hooks.js told), as the reason it is not sent again.
        let fresh = null; try { fresh = getToken(clean, { fresh: true }); } finally { if (!fresh && ctl.tell) ctl.tell({ kind: 'unauthorized', history }); }
        token = fresh;
        if (!token) throw new Error(tokenFailureMessage(clean, `Failed to refresh Azure CLI token for ${clean}. Run 'az login' first.`));
        continue;
      }
      // A typed write (`writeOnce`) keeps the batch rule below: only a change set of conditional deletes or of column creates is re-sent here. Any other - a page's, whose update writes carry `If-Match: *` because the SDK compares the version tokens itself before each push - is handed back, so the caller that owns it sends it again through the SDK (genpage-sdk.js pushThroughThrottle) and a save another writer made during the wait is not written over.
      // A governed publish (`classed`: send-hooks.js answerClass, transport/governed-answer.js) is sent again here only for the service protection refusal its answer proves; the rule beside it is still read, so the clock is asked as it always was.
      const transient = TRANSIENT.has(res.statusCode) && !last && (writeOnce ? (!isBatch || isConditionalDeleteBatch(bodyOut) || isColumnCreateBatch(bodyOut)) && refusedUnstarted(res, retryAfterMs(res.headers, now(), Infinity, parseDate)) : !noRetry && (!(publishOnce || createOnce) || isServiceProtectionRefusal(res) || (!publishOnce && !bulkCreate && isSqlDeadlockVictim(res))));
      if (classed ? classed === 'protection' && !last : transient) {
        // A throttle (HTTP 429) is waited out inside the run's budget when the client has one, and handed back as it came when the wait does not fit (waitOutThrottle). What else is re-sent here - a customization lock or a deadlock victim (500), a gateway (502, 503, 504) - is not throttling, and keeps its own schedule.
        // A row create only on the two answers that prove it did not run (the service protection limits' 429, a deadlock victim rolled back); any other 429 or 5xx goes back as it came, unknown.
        // A bulk create (CreateMultiple) only on that 429, never on a 500. Its answer's text can quote the rows it carries - a SQL timeout that quotes a row:
        //   {"error":{"code":"0x80044151","message":"SQL timeout expired while processing sample row 'Sql Number: 1205'."}}
        // reads as a deadlock victim to isSqlDeadlockVictim - and the one deadlock body on record is another request's, a live capture (host/retry-policy.js):
        //   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
        // Neither it nor Microsoft Learn (web-service-error-codes; bulk-operations) fixes where this action's answer puts the trailer, so no 500 is proof that its
        // rows rolled back, and a second send writes every row again. The 500 goes up as it came, and the build stops on it as an unknown outcome (transport/insert-outcome.js).
        if (throttle && res.statusCode === 429) {
          if (await waitOutThrottle({ res: classed ? dueOf(res, now) : res, attempt, method: method_, url })) continue;
          return deliver(res, history, classed ? dueOf(res, now) : res);
        }
        await sleep(retryWaitMs(classed ? dueOf(res, now) : res, attempt));
        continue;
      }
      // A record DELETE or a `$batch` is otherwise never re-sent (see noRetry). Two ANSWERS are the
      // exceptions, because in each the server says it did not run the request: nothing is still in
      // flight to race the concurrent-delete guard, and nothing was deleted.
      //  - HTTP 429: the server refused to START the request. Measured live, in two teardowns: the solution delete that ends a teardown, sent right after the teardown's own table delete, was refused with
      //      HTTP 429 ... solutions(<id>): Cannot start the requested operation [Uninstall] because there is
      //      another [EntityCustomization] running at this moment. ... Please try again later.
      //    and both teardowns finished with the solution left behind. It is re-sent on the schedule of any other throttled request, honouring `Retry-After`.
      //  - A SQL deadlock VICTIM: SQL rolled the request's transaction back. Measured live: a teardown's process-flow delete failed exactly this way, and so did a teardown's app delete - a change set -
      //    which stopped the whole teardown with nothing removed; both were clean on a re-run.
      // A batch is re-sent only when it is made of conditional deletes (isConditionalDeleteBatch) and its answer shows that no operation in it ran (isBatchThrottled, isBatchDeadlockVictim) - or when it only
      // creates columns (isColumnCreateBatch) and the answer is a 429 (isBatchThrottled). That change set
      // follows the create of its table, and a table's customization lock can stay held for ~20 s behind
      // that (see maxAttempts): one column's own POST rides it out on this schedule, so the change set that
      // replaces a column's POST gets the same treatment instead of a refusal the caller has to work around.
      const conditionalDeleteBatch = isBatch && isConditionalDeleteBatch(bodyOut);
      const columnCreateBatch = isBatch && isColumnCreateBatch(bodyOut);
      // `once` dominates both: a request the caller sent once is not sent again for a 429 or a deadlock either - the exceptions above are for the requests a caller
      // has not said that of.
      const throttled = !once && !writeOnce && ((recordDelete && res.statusCode === 429) || ((conditionalDeleteBatch || columnCreateBatch) && isBatchThrottled(res) && require('./grouped-answer.js').answersRequest(res, bodyOut)));
      if (throttled && !last) {
        if (throttle) {
          if (await waitOutThrottle({ res, attempt, method: method_, url, batch: isBatch })) continue;
          return deliver(res, history);
        }
        // A batch refused operation by operation may carry the wait in that operation's own headers.
        await sleep(Math.max(retryWaitMs(res, attempt), isBatch ? batchRetryAfterMs(res, now(), RETRY_AFTER_CAP_MS, parseDate) : 0));
        continue;
      }
      // A publish and an app delete are sent again for a typed SDK too (`writeOnce`), on waits of their own: DEADLOCK_WAITS_MS, and why.
      const appDelete = recordDelete ? APP_ROW_URL.test(target.pathname) : conditionalDeleteBatch && batchOperations(bodyOut).some((op) => APP_ROW_URL.test(op.url));
      const deadlocked = !once && (!writeOnce || publishOnce || appDelete) && (publishVictim || (recordDelete && isDeleteDeadlockVictim(res))
        || (conditionalDeleteBatch && isBatchDeadlockVictim(res) && require('./grouped-answer.js').answersRequest(res, bodyOut)));
      const measured = publishOnce || appDelete, deadlockWait = measured ? DEADLOCK_WAITS_MS[attempt] : 1000 * 2 ** attempt;
      if (deadlocked && attempt < DEADLOCK_RESENDS && (!measured || deadlockWaitedMs + deadlockWait <= DEADLOCK_WAIT_IN_ALL_MS)) {
        if (measured) deadlockWaitedMs += deadlockWait;
        await sleep(deadlockWait);
        continue;
      }
      return deliver(res, history, classed ? dueOf(res, now) : res);
    }
    /* istanbul ignore next */
    throw new Error('Unreachable retry loop');
  }

  const get = (url, options) => { const entered = hooks.enter(options); return call('GET', url, undefined, options, { entered, ...(RAW_VALUE.test(url) ? { bytes: true } : {}) }); };
  return {
    // A read of a file's CONTENT (`.../filecontent/$value`, any `$value`) answers the content itself, not JSON: a generative
    // page's rows, an image. It comes back as the bytes it arrived as. Parsed, a JSON row such as a page's `config.json`
    // became an object, and the SDK refused every page read (GENPAGE_CONTENT_UNREADABLE, measured live); decoded as text,
    // bytes that are not UTF-8 would be corrupted. The SDK takes bytes for content (cds-maker-sdk GenPageApi downloadContent).
    // Its answer judged by an injected `judgeAnswer` (engine/transport/send-hooks.js); without one, `get` itself.
    get: hooks.judgedGet(get, (url) => urlFactsOf(urlPort, url)),
    post: (url, body, options) => call('POST', url, body, options),
    patch: (url, body, options) => call('PATCH', url, body, options),
    delete: (url, options) => call('DELETE', url, undefined, options),
    put: (url, body, options) => call('PUT', url, body, options),
    // The SDK's atomic multi-row writes (OData `$batch` change sets) need a transport that does NOT touch the payload either way: the request is
    // a multipart/mixed envelope whose CRLF boundaries are significant, and the SDK scans the answer for each operation's `HTTP/1.1 <status>`
    // line (it rejects a non-string body with a ConnectionError). The boundary-bearing Content-Type comes from `options.headers` (call() only
    // defaults a JSON one when the caller supplied none). Contract: HttpClient.postRaw in scripts/vendor/cds-maker-sdk.d.ts; without it the SDK
    // refuses to delete an app that owns a sitemap (APP_DELETE_NOT_ATOMIC). A receipt in the options is told what this call did (send-hooks.js told).
    postRaw: (url, body, options) => told(options, (tell) => call('POST', url, body, options, { rawBody: true, tell })),
    // A PATCH whose body is a file's bytes, verbatim (HttpClient.patchRaw, cds-maker-sdk.d.ts): a File column's
    // content is not JSON and never rides in a JSON body. The SDK writes a page's rows in one `$batch` when every body is
    // exactly UTF-8, and through this otherwise (a page that carries an image); without it the SDK refuses such a write
    // rather than save a page whose content never uploaded. The caller's Content-Type passes through; Content-Length is
    // the byte count. The SDK sends `If-Match: *` only when it replaces the content of an EXISTING row, and such a PATCH that
    // got no answer is not re-sent (see `conditional` above). A new row's content PATCH has no If-Match: it writes the same
    // bytes to the same row, so it is idempotent and keeps the ordinary transport retry.
    patchRaw: (url, bytes, options) => call('PATCH', url, bytes, options, { bytes: true }),
  };
}

module.exports = { createHttpClient, REQUIRED_HOST, HTTP_SEND_HISTORY, MAX_AMBIGUOUS_SENDS, SQL_DEADLOCK_VICTIM, DEADLOCK_RESENDS, isSqlDeadlockVictim, swallowedDeadlock, isDeleteDeadlockVictim, isBatchDeadlockVictim, batchResults, isBatchThrottled, completeBatchStatus, batchRetryAfterMs, isConditionalDeleteBatch, isColumnCreateBatch, isTransientTransportFailure, TRANSIENT_TRANSPORT_CODES, SERVICE_PROTECTION_CODES, isServiceProtectionRefusal, retryAfterMs, throttleBackoffMs, RETRY_AFTER_CAP_MS, scrub, scrubAnswer, scrubBearer, MIN_SCRUBBED_TOKEN_LENGTH, HTTP_RETRY_AFTER, isPublishRequest };
