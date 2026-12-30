'use strict';
// How the `solution.settings` operation sends the platform's three long-running solution actions - ExportSolution, StageSolution and
// ImportSolution - and the one answer for which an import is sent again (sendImport): the refusals that prove an import did not start,
// the request the client is handed (longActionHandlers), and what the SDK's refusals mean for pac (templateRefusal, importRefusal).
// Pure: the send, the clock, the wait, a new job id, the read of an import job and the URL parser are the host's, handed in as
// functions (scripts/host/solution-settings-node.js binds them to Node); nothing here reads the world itself.
const { retryAfterMs } = require('../../transport/http-client.js');
const { scrubBearer } = require('../../support/token-scrub.js');
const { proveRefusedImport } = require('./import-job-proof.js');
// How long ExportSolution, StageSolution and ImportSolution may stay silent. They are the platform's long-running actions: an import of a
// real solution takes minutes, and the HTTP client's usual five-minute limit would end the wait - and, were they not sent once (solutionHttpClient), SEND IT
// AGAIN: a second import of the same job id, or a second staging copy left behind. pac's own longest wait for an import is 60 minutes (`--max-async-wait-time`).
const ACTION_TIMEOUT_MS = 60 * 60 * 1000;
const LONG_ACTION = /\/(ExportSolution|StageSolution|ImportSolution)$/;

// The ONE exception to "sent exactly once" (solutionHttpClient): an ImportSolution that the platform REFUSED TO START is sent again, under a new import job id. The refusal is HTTP 429 with one of
// these Dataverse error codes - matched as the code the Web API gives, never as English text. The answer has the Web API's error shape; this is the DOCUMENTED form for an import sent during a
// publish (measured on a Public-cloud environment, the platform answered such an import with 0x80071151 instead - see below):
//   { "error": { "code": "0x8004F064", "message": "Cannot start the requested operation [Import] because there is another [Publish] running at this moment. Use Solution History for more details." } }
// The codes are the customization-lock codes of the platform's error reference whose DOCUMENTED text says the operation could not be STARTED - "Cannot start ..." - so that what the code means is what the platform
// says it means, and not what a run of live answers suggests (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes):
//   0x8004F061  CustomizationLockEx_BothUnknown       "Cannot start the requested operation because there is a customization running at this moment. Use Solution History for more details."
//   0x8004F062  CustomizationLockEx_BlockedUnknown    "Cannot start the requested operation because there is another [{0}] running at this moment. Use Solution History for more details."
//   0x8004F063  CustomizationLockEx_BothKnownSame     "Cannot start another [{0}] because there is a previous [{1}] running at this moment. Use Solution History for more details."
//   0x8004F064  CustomizationLockEx_BothKnownDifferent "Cannot start the requested operation [{0}] because there is another [{1}] running at this moment. Use Solution History for more details."
//   0x8004F067  CustomizationLockEx_BlockingUnknown   "Cannot start the requested operation [{0}] because there is a customization running at this moment. Use Solution History for more details."
// Left out of the list on purpose - an answer with one of these is sent once, and reported as every answer to an import was before this retry existed - the first of them with ONE exception (concurrencyRefusalOf):
//   0x80071151  SolutionConcurrencyFailure  "The solution installation or removal failed due to the installation or removal of another solution at the same time. Please try again later." An operation that
//               failed is not one the platform says it refused to start, so the code alone sends nothing again. Measured on a Public-cloud environment, though, this is the code an import that meets another import
//               or a publish is refused with, and its message begins "Cannot start another [Import] because there is a previous [Import] running at this moment" (a publish: "Cannot start the requested operation
//               [Import] because there is another [Publish] running"): an answer with this code AND those words is looked into - the refused send's job is read once, at once, and sent again when it proves that
//               nothing was applied (engine/features/solution/import-job-proof.js has the rule and the measurements: a job that never existed, or one whose log says the import was refused at the lock before it processed anything).
//               The words alone prove nothing; the job does. Any other words under this code are sent once.
//   0x80071154  ConcurrentOperationFailure  "The current {0} operation failed due to another concurrent operation running at the same time": an operation that failed had started.
//   0x8004F077, 0x80090412 (the customization lock of other services) and the service protection limits 0x80072321, 0x80072322, 0x80072326: a 429 of another kind, with another remedy.
// A code in this list says the import was refused; it is the job that proves it (importJobIsAbsent), because a refusal is what the platform SAYS and a gateway can say a good deal.
const LOCK_REFUSAL_CODES = Object.freeze(['0x8004F061', '0x8004F062', '0x8004F063', '0x8004F064', '0x8004F067']);
// How many times one import is sent in all - the first send and up to four more - and how long the run waits before each of those: 10 s, 20 s, 40 s and 60 s, or the platform's `Retry-After` when that is longer
// (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations), WHOLE: a send before the time the platform asked for is a send it has said it will refuse.
const IMPORT_MAX_SENDS = 5;
const IMPORT_RESEND_WAITS_MS = Object.freeze([10 * 1000, 20 * 1000, 40 * 1000, 60 * 1000]);
// And one budget of elapsed time for the whole retry: from the moment the first refusal arrives to the moment the last send leaves - every wait and every read of a refused send's job in between - not a
// second more than five minutes. Before each wait the run asks whether it fits in what is left; when it does not (a `Retry-After` of ten minutes, say) the retry ENDS there and the platform's refusal is the
// failure - the import is never sent early to make it fit. And it asks again when the wait is over, before the send: what a timer is asked for is the least it takes (a busy machine, a laptop that was suspended
// resumes it later), so a wait that fitted can still end past the five minutes, and a send then is one the budget does not allow. What is not in the budget is the time an import that the platform ACCEPTED
// takes: it runs for as long as it runs (ACTION_TIMEOUT_MS), and a send the
// platform refuses is answered in moments. A publish of all customizations, the usual holder of the lock, is over in a minute or two; an import that holds it can run much longer, and the run then ends as it
// always did, with the platform's refusal. The same sends, waits and budget serve both kinds of refusal (a lock code, and 0x80071151 with its job read at once): they are one lock, and the measured holders are
// short - a publish of six tables took 3-12 s, an import of a package of six tables 48-127 s - against the 130 s the four waits add up to; the budget is never the limit of the default schedule, only of a
// `Retry-After`. At most four reads of a refused send's job are made for the retry, one for each refusal that is not the last.
const IMPORT_RETRY_BUDGET_MS = 5 * 60 * 1000;

// How long a failed import waits for its job's log before reporting without it: the log only explains a failure that is already known.
const JOB_LOG_TIMEOUT_MS = 20 * 1000;

const refusalOf = (error) => ({ code: error.code, message: String(error.message) });

// What the SDK throws for a package it cannot read in this environment (the vendored SDK bundle):
//   SOLUTION_STAGING_FAILED      StageSolution answered that the package did not pass here (missing dependencies, validation): pac, which reads
//                                the zip itself, can still make the template. An import is not retried: the platform has said it cannot go in.
//   SOLUTION_STAGING_UNREADABLE  StageSolution's reply was of a shape the SDK will not guess at.
function templateRefusal(error) {
  return error && (error.code === 'SOLUTION_STAGING_FAILED' || error.code === 'SOLUTION_STAGING_UNREADABLE') ? refusalOf(error) : null;
}

// The features of pac's settings file that the SDK does not apply (UNAPPLIED_LISTS and readOverrides in the vendored SDK bundle). It accepts `Workflows`, `CanvasApps` and
// `CopilotAgents` only as EMPTY lists - which is what pac itself writes into a template, so an ordinary file passes - and refuses a `ConnectionInstance`
// in a connection reference. A file that holds one is one pac can import and the SDK cannot, and the SDK finds it before it sends anything ("Nothing was imported").
const PAC_LIST_FEATURES = ['Workflows', 'CanvasApps', 'CopilotAgents'];
const FEATURE_LIST_PROBLEM = 'is a pac feature this SDK does not apply: only an empty list is accepted';
const FEATURE_INSTANCE_PROBLEM = "is pac's connection-instance feature, which this SDK does not apply";
const featureSentence = (where, problem) => `importSolution: deploymentSettings is not a deployment-settings file this SDK applies \u2014 deploymentSettings.${where} ${problem}. Nothing was imported.`;

/**
 * The sentences the SDK refuses `settings` with, one for each feature of pac's that the FILE holds - a non-empty list under `Workflows`, `CanvasApps` or
 * `CopilotAgents`, or a `ConnectionInstance` in a connection reference - and none for any other fault of a file. Built here, from the file and the SDK's own
 * wording, so that what decides whether pac is asked is the file's content, and an error is taken for this refusal only when it IS this sentence: input can put a
 * phrase into a message (a settings key or a name the SDK quotes in another complaint) but cannot make that complaint read as this one.
 */
function pacOnlyFeatureMessages(settings) {
  const sentences = [];
  if (settings === null || typeof settings !== 'object') return sentences;
  for (const key of PAC_LIST_FEATURES) {
    if (Array.isArray(settings[key]) && settings[key].length > 0) sentences.push(featureSentence(key, FEATURE_LIST_PROBLEM));
  }
  const references = Array.isArray(settings.ConnectionReferences) ? settings.ConnectionReferences : [];
  references.forEach((entry, index) => {
    if (entry !== null && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'ConnectionInstance')) {
      sentences.push(featureSentence(`ConnectionReferences[${index}].ConnectionInstance`, FEATURE_INSTANCE_PROBLEM));
    }
  });
  return sentences;
}

// Why `error` is not the end of an import: `{ code, message }` when the SDK could not read the package's staging reply (SOLUTION_STAGING_UNREADABLE), or refused a
// feature that the `settings` file holds and pac applies. Anything else - the package did not pass staging (the platform said it cannot go in there, and pac would
// not import it either), a settings file that is merely wrong, a failed request - is a failure of the import.
// The wording is pinned against the real bundle in tests/solution-settings-real-bundle.test.js, so a re-vendored SDK that rephrases it fails there.
function importRefusal(error, settings) {
  if (!error) return null;
  if (error.code === 'SOLUTION_STAGING_UNREADABLE') return refusalOf(error);
  if (error.code === 'INVALID_ARGUMENT' && pacOnlyFeatureMessages(settings).includes(String(error.message))) return refusalOf(error);
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The org's HttpClient for the long-running solution actions
// ---------------------------------------------------------------------------------------------------------------------

// The sentence that sends a reader to the one place that says what became of an import whose answer was lost or not trustworthy.
const lookUpJob = (id) => ` Look up import job ${id} (importjobs(${id}) in the Web API, or the solution history in Maker) before importing again.`;

// The errors whose message the plugin composed itself, from text that was already looked at: a pac failure's message (importThroughPac) and the "got no answer" error of the long-action client
// (solutionHttpClient). `importFailure` does not give such a message to the sanitizer again: see there. The mark is on the error itself
// (a non-enumerable symbol property, so it is in no printed or serialised form of the error), not in a table this module keeps: a
// module-level collection would be state shared by every caller of one engine.
const COMPOSED = Symbol('composed message');
const COMPOSED_MESSAGE = Object.freeze({
  add: (error) => { Object.defineProperty(error, COMPOSED, { value: true }); },
  has: (error) => error !== null && (typeof error === 'object' || typeof error === 'function') && error[COMPOSED] === true,
});

// The Dataverse error code of the generic solution-concurrency failure (`SolutionConcurrencyFailure`). It is what the platform was MEASURED to answer an import that meets another import or a publish - never one of
// LOCK_REFUSAL_CODES - with "Cannot start ..." words; see concurrencyRefusalOf for why the words matter and engine/features/solution/import-job-proof.js for what decides.
const CONCURRENCY_REFUSAL_CODE = '0x80071151';
// How the message of such a refusal begins: "Cannot start another [Import] because there is a previous [Import] running at this moment. ...", or "Cannot start the requested operation [Import] because there is
// another [Publish] running ...". The documented text of the code alone ("The solution installation or removal failed due to ...") does not begin so.
const CANNOT_START = /^\s*Cannot start\b/i;

/**
 * The Dataverse error of a raw transport answer that is an HTTP 429 - `{ "error": { "code": "0x80071151", "message": "..." } }` - as `{ code, message }`, each the text the body gives or null when it gives
 * none; null for any other answer (another status, a body that is not JSON, a transport failure).
 */
function errorOf429(res) {
  if (!res || res.error || res.statusCode !== 429) return null;
  let body = res.body;
  try {
    if (typeof body === 'string') body = JSON.parse(body);
  } catch {
    return null;
  }
  const error = body && body.error;
  return { code: error && typeof error.code === 'string' ? error.code : null, message: error && typeof error.message === 'string' ? error.message : null };
}

/**
 * The platform's refusal to START an import, from a raw transport answer: `{ status: 429, code }` - the code spelled as the error reference spells it - when the answer is HTTP 429 and its Dataverse
 * error body (`{ "error": { "code": "0x8004F064", "message": "..." } }`) carries one of LOCK_REFUSAL_CODES, in either case of its hex digits; else null. Anything that does not say so - another status,
 * another code, a body that is not JSON or has no `error.code` text, the lock's English words under another code - is not a refusal to start, and the import is not sent again.
 */
function lockRefusalOf(res) {
  const error = errorOf429(res);
  const known = error && error.code !== null ? LOCK_REFUSAL_CODES.find((candidate) => candidate.toLowerCase() === error.code.toLowerCase()) : undefined;
  return known ? { status: 429, code: known } : null;
}

/**
 * The other refusal that can be a refusal to start: `{ status: 429, code: '0x80071151' }` when the answer is HTTP 429, the code is SolutionConcurrencyFailure (in either case of its hex digits) AND the message
 * begins "Cannot start". The code alone says only that an installation or removal FAILED because another ran at the same time, which an operation that had started can say too, so the platform's own
 * words are required as well - but they are not what proves anything: the refused send's job does (readRefusedImportJob, engine/features/solution/import-job-proof.js), and an answer whose words are another language's, or
 * whose message is missing, is sent once as every answer to an import was.
 */
function concurrencyRefusalOf(res) {
  const error = errorOf429(res);
  return error && error.code !== null && error.code.toLowerCase() === CONCURRENCY_REFUSAL_CODE && error.message !== null && CANNOT_START.test(error.message)
    ? { status: 429, code: CONCURRENCY_REFUSAL_CODE }
    : null;
}

// The job id an ImportSolution request carries, and the same request under another one. The body is the SDK's JSON text, and the package - a base64 string, up to ~170 MB - is nearly all of it, so the id is
// found and swapped as TEXT: parsing that body and writing it again would hold it twice more in memory. Every other byte stays what it was. The key appears once - the package is base64, and every other
// string in the body has its quotes escaped, so no text can spell `"ImportJobId":"` - and a body that has it any other number of times has no id, and so is never sent again.
const IMPORT_JOB_ID = /"ImportJobId":"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"/g;
function importJobIdOf(body) {
  if (typeof body !== 'string') return null;
  const found = [...body.matchAll(IMPORT_JOB_ID)];
  return found.length === 1 ? found[0][1] : null;
}
const withImportJobId = (body, from, to) => body.replace(`"ImportJobId":"${from}"`, () => `"ImportJobId":"${to}"`);

/**
 * Whether the platform has NO import job with this id: `GET importjobs(<id>)` answered 404. "The ID of the import job that will be created to perform the import" is what the action's parameter is
 * (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/importsolution), so an import that started has a job under the id it carried, and one that was refused has none.
 * ANY other answer is not proof and is `false`: the job exists, the read was refused (401, 403), it failed (5xx), it was throttled, it got no answer, no token could be had.
 * `readJob(id, select)` is the host's ONE read of `importjobs(<id>)?$select=<select>` (`sendOnce`: a read that fails is not read again).
 */
async function importJobIsAbsent(readJob, importJobId) {
  try {
    const answer = await readJob(importJobId, 'importjobid');
    return answer.status === 404;
  } catch {
    return false;
  }
}

/**
 * What the job of a send refused with SolutionConcurrencyFailure proves - `{ proven: true, proof }` or `{ proven: false, why, reason }` (engine/features/solution/import-job-proof.js has the rule, with what it rests on). One read, `sendOnce`,
 * of the three columns the rule looks at and no others: `progress` is the same for a running import and a refused one, and `solutionid` names a solution that was never made. A read that fails, answers
 * anything that is neither the job nor a 404, or gets no answer (a transport failure, no token) proves nothing: `answer` is then null.
 */
async function readRefusedImportJob(readJob, importJobId) {
  let answer = null;
  try {
    answer = await readJob(importJobId, 'importjobid,completedon,data');
  } catch {
    // No answer: the verdict says so.
  }
  return proveRefusedImport(answer);
}

/**
 * Sends one ImportSolution request - and sends it AGAIN, under a NEW import job id, only while the platform's answer PROVES the import did not apply anything. An import the platform may have accepted is
 * never sent twice (a gateway answers 502, 504 or 401 for an import it accepted and is running: the rule of solutionHttpClient); what is sent again is an answer that says the platform refused to
 * start it because another operation holds the environment's customization lock, in one of two forms:
 *   - one of LOCK_REFUSAL_CODES (lockRefusalOf - the status and the Dataverse error code, not words), together with the import job the refused send carried not existing (importJobIsAbsent), read AFTER the wait, so
 *     that it is the latest evidence before a second copy leaves;
 *   - SolutionConcurrencyFailure with "Cannot start ..." words (concurrencyRefusalOf), which is what the platform was measured to answer an import that meets another import or a publish. Its job is read ONCE and AT
 *     ONCE (readRefusedImportJob) - the row of a refused send is final when the answer is in hand - and the rule of engine/features/solution/import-job-proof.js decides: the job does not exist, or it is finished and its log says
 *     the import failed with that error before it processed the solution or any component. A job that proves nothing ends the retry there (`onUnproven`), without a wait: the platform's refusal is the failure.
 * Then, for at most IMPORT_MAX_SENDS sends and inside IMPORT_RETRY_BUDGET_MS of elapsed time from the first refusal (the read of the job counts in it):
 *   [read the job - SolutionConcurrencyFailure]  ->  wait the step of IMPORT_RESEND_WAITS_MS, or the platform's `Retry-After` when that asks for longer - WHOLE, uncapped  ->  [read the job - a lock code]  ->
 *   tell the listener  ->  send again with a job id that was never used.
 * A wait that does not fit in what is left of the budget ends the retry BEFORE it is waited; one that ENDS past the budget - a timer resumes later than it was asked to, on a busy machine or a laptop that was
 * suspended - ends it after the wait, before the send, for either refusal, and so does a read of the job that leaves nothing of it. The refusal that was last answered is returned as it came and the import is not
 * sent again - never early, to make it fit. `onStopped({ importJobId, waitMs, spentMs })` says so (`waitMs` is the wait that did not fit, or null when the budget ran out during the wait or the read after it).
 * `onUnproven({ importJobId, status, code, why, reason })` says that the job of a refusal with SolutionConcurrencyFailure proves nothing, and in what words. The refusal of the LAST send (the fifth) is not looked into: it is
 * the sends running out, and `onExhausted({ importJobId, status, code })` says which refusal that was - of either kind - so that the failure can end with the advice that fits it (exhaustedSentence): for
 * SolutionConcurrencyFailure nothing proves that this send applied nothing, whatever the four before it proved of their own jobs.
 * Whatever else answers - any other status, a 429 of another kind, a gateway's 5xx, no answer, a job that exists or cannot be read - is returned as it came, and the send is the last.
 * Returns `{ res, sent }`: the last answer, and the request that got it, whose job id is the one to look up.
 * The host's: `now()` (ms), `parseDate(text)` (Date.parse), `sleep(ms)`, `newId()` (a random UUID) and `readJob(id, select)` (importJobIsAbsent).
 */
async function sendImport(send, options, { now, parseDate, sleep, newId, readJob, onRefused, onStopped, onUnproven, onExhausted }) {
  // The same clock reads the HTTP-date form of Retry-After, and the budget: a test moves both at once.
  const clock = now;
  let sent = options;
  let firstRefusedAt = null;
  for (let sends = 1; ; sends += 1) {
    const res = await send({ ...sent, timeout: ACTION_TIMEOUT_MS });
    const lockRefusal = lockRefusalOf(res);
    const concurrencyRefusal = lockRefusal ? null : concurrencyRefusalOf(res);
    const refusal = lockRefusal || concurrencyRefusal;
    const refusedId = refusal && importJobIdOf(sent.body);
    if (!refusedId) return { res, sent };
    if (sends === IMPORT_MAX_SENDS) {
      // The sends have run out, so this refusal is the failure and its job is not read (the reads are for the refusals that can still be sent again): nothing proves that this send applied nothing, whatever the
      // four before it proved of their own jobs. The listener is told which refusal it was, so that the failure ends with the advice that fits it (exhaustedSentence) - for SolutionConcurrencyFailure, never a
      // manual retry that nothing has shown to be safe.
      onExhausted({ importJobId: refusedId, status: refusal.status, code: refusal.code });
      return { res, sent };
    }
    if (firstRefusedAt === null) firstRefusedAt = clock();
    // The job of a refusal with SolutionConcurrencyFailure is read now, before the wait: it is the proof, and a job that proves nothing makes the wait pointless. Its row does not change while the run waits.
    let proof;
    if (concurrencyRefusal) {
      const verdict = await readRefusedImportJob(readJob, refusedId);
      if (!verdict.proven) {
        onUnproven({ importJobId: refusedId, status: refusal.status, code: refusal.code, why: verdict.why, reason: verdict.reason });
        return { res, sent };
      }
      proof = verdict.proof;
    }
    // `Infinity`: the client's own retries cap a Retry-After at a minute (RETRY_AFTER_CAP_MS) so that a throttled build is not stalled for minutes per attempt; here the platform's request is taken as it is, and
    // the budget below decides whether it can be waited. A cap would turn "wait 180 s" into a send after 60, which the platform has said it will refuse.
    const waitMs = Math.max(IMPORT_RESEND_WAITS_MS[sends - 1], retryAfterMs(res.headers, clock(), Infinity, parseDate));
    const spentMs = clock() - firstRefusedAt;
    if (spentMs + waitMs > IMPORT_RETRY_BUDGET_MS) {
      onStopped({ importJobId: refusedId, waitMs, spentMs });
      return { res, sent };
    }
    await sleep(waitMs);
    if (lockRefusal && !(await importJobIsAbsent(readJob, refusedId))) return { res, sent };
    // The budget is asked again AFTER the wait, for either refusal: the length a wait was asked for is the least it takes - a delayed timer, a busy machine, a laptop that was suspended resumes it later - and the check
    // before the wait cannot know that. For a lock code the read of its job (its own timeout is a minute) has been made by now and took time too; for 0x80071151 the job was read before the wait and says nothing
    // of the time the wait took. A send is not made after the five minutes.
    const spentAfterMs = clock() - firstRefusedAt;
    if (spentAfterMs > IMPORT_RETRY_BUDGET_MS) {
      onStopped({ importJobId: refusedId, waitMs: null, spentMs: spentAfterMs });
      return { res, sent };
    }
    const nextImportJobId = newId();
    // `proof` is told only for the refusals that were proven by their job's read AT ONCE; a lock code's is the 404 after the wait, as it always was.
    onRefused({ importJobId: refusedId, status: refusal.status, code: refusal.code, waitedMs: waitMs, nextImportJobId, ...(proof ? { proof } : {}) });
    sent = { ...sent, body: withImportJobId(sent.body, refusedId, nextImportJobId) };
  }
}

/**
 * The az-token client of `env`, with the three solution actions given an hour to answer and sent EXACTLY ONCE - but for the one answer that proves an import did not start (below).
 * The plain client re-sends a POST that got no answer after five minutes, and one whose answer was a 401 or a transient status (429, 500, 502, 503, 504).
 * For these actions every one of those is wrong (see ACTION_TIMEOUT_MS): a gateway answers 504 or 502 for an import the platform has accepted and is still
 * running, and a second send is a second import of the same job, a second staging copy left behind, or a refusal that hides what the first one did. So the
 * policy sits where the client decides to send again (`sendOnce`): the first answer is the SDK's - its status and its code survive - and an import whose
 * outcome is unknown is looked up, not repeated. A request that never got an answer is thrown here, naming the import job when there is one.
 * `observe.onStageReply(body)` is told the raw text of a StageSolution answer that arrived, before the SDK reads it: the package's own definitions (what type each environment
 * variable is) are in it, and an import needs them to know what is a secret (secrecyOf). It only listens - the answer goes on to the SDK untouched.
 * `observe.sanitize(text, what)` is given the transport's own words in the error of a request that got no answer ("Request timed out", a socket error): they are another party's text, so they are
 * looked at where they are read, and the sentence the plugin puts around them is its own and is marked as composed (COMPOSED_MESSAGE) so that it is not looked at again.
 * `observe.onImportRefused({ importJobId, status, code, waitedMs, nextImportJobId[, proof] })` is what turns the one exception on, and the only caller that gives it is the import, which reports what it hears:
 * an ImportSolution the platform REFUSED TO START - HTTP 429 with a lock code (LOCK_REFUSAL_CODES), or with SolutionConcurrencyFailure and "Cannot start ..." words - is sent again when the import job its refused
 * send carried proves that nothing was applied (sendImport), and the listener is told of each such send before it is made - with `proof` (engine/features/solution/import-job-proof.js: PROOF_ABSENT or PROOF_LOG) for the refusals
 * that were proven by the read of the job at once. Every other answer to ImportSolution, and every answer to the other two actions, is the first and the last send.
 * `observe.onImportRetryStopped({ importJobId, waitMs, spentMs })` is told when that retry ends for want of time, with the refusal it ends on (IMPORT_RETRY_BUDGET_MS, see sendImport).
 * `observe.onImportRetryUnproven({ importJobId, status, code, why, reason })` is told when it ends because the job of a refusal with SolutionConcurrencyFailure does not prove that nothing was applied.
 * `observe.onImportRetryExhausted({ importJobId, status, code })` is told when the sends run out on a refusal - the fifth send's, of either kind - whose job is not read: the failure then ends with the advice for that
 * kind (exhaustedSentence; for SolutionConcurrencyFailure, what the job must show before the import is run again).
 * This is the policy alone: `{ sendOnce, request }`, the two members the host's client takes them as (scripts/host/solution-settings-node.js
 * solutionHttpClient lays them over its az-token client). `host` is what it reads the world through: `send(options)` the transport,
 * `pathname(url)` the URL parser's path (it throws for what is not a URL, as `new URL` did), and sendImport's `now`, `parseDate`, `sleep`,
 * `newId` and `readJob`.
 */
function longActionHandlers(host, observe = {}) {
  const { send, pathname, sleep } = host;
  return {
    sendOnce: (method, url) => method === 'POST' && LONG_ACTION.test(pathname(url)),
    request: async (options) => {
      const action = LONG_ACTION.exec(pathname(options.url));
      if (!action) return send(options);
      const { res, sent } = action[1] === 'ImportSolution' && typeof observe.onImportRefused === 'function'
        ? await sendImport(send, options, { now: host.now, parseDate: host.parseDate, sleep, newId: host.newId, readJob: host.readJob, onRefused: observe.onImportRefused, onStopped: observe.onImportRetryStopped || (() => {}), onUnproven: observe.onImportRetryUnproven || (() => {}), onExhausted: observe.onImportRetryExhausted || (() => {}) })
        : { res: await send({ ...options, timeout: ACTION_TIMEOUT_MS }), sent: options };
      if (!res.error) {
        if (action[1] === 'StageSolution' && observe.onStageReply) observe.onStageReply(res.body);
        return res;
      }
      let job = '';
      try {
        // The job of the send that got no answer: after a refusal sent again, that is not the first one's.
        const id = action[1] === 'ImportSolution' ? JSON.parse(sent.body).ImportJobId : undefined;
        job = id ? lookUpJob(id) : '';
      } catch {
        // The body is the SDK's own JSON; had it not parsed there would be no id to name.
      }
      // The transport's words (`res.error`: "Request timed out", a socket error) are another party's text and are looked at here, where they are read; the sentence around them is the plugin's own.
      // They may repeat the request that failed - a socket error that holds its `Authorization` header - so the access token is taken out first, as the client does for a failure it handles itself:
      // this function throws for the client, so what the client scrubs never reaches it.
      // The SDK wraps what a client throws and keeps it as the `cause` of its own error, which is how importFailure knows this message again (isComposed) without reading it.
      const words = scrubBearer(String(res.error), sent.headers);
      const transport = observe.sanitize ? observe.sanitize(words, 'transport text') : words;
      const error = new Error(`${action[1]} got no answer (${transport}). It was not sent again: the environment may still be working on it, or may have finished.${job}`);
      COMPOSED_MESSAGE.add(error);
      throw error;
    },
  };
}

module.exports = {
  ACTION_TIMEOUT_MS,
  LONG_ACTION,
  LOCK_REFUSAL_CODES,
  IMPORT_MAX_SENDS,
  IMPORT_RESEND_WAITS_MS,
  IMPORT_RETRY_BUDGET_MS,
  JOB_LOG_TIMEOUT_MS,
  CONCURRENCY_REFUSAL_CODE,
  COMPOSED_MESSAGE,
  refusalOf,
  templateRefusal,
  importRefusal,
  pacOnlyFeatureMessages,
  lookUpJob,
  lockRefusalOf,
  concurrencyRefusalOf,
  sendImport,
  longActionHandlers,
};