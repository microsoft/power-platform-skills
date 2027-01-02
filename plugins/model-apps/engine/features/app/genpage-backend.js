'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// Generative pages through the bundled SDK: the plugin's one page backend (it replaced the `pac model genpage` wrapper).
//
//   const genpage = makeGenpageSdk(env, deps);
//   genpage.enumerateEnv()                  every page of the environment, drafts included  -> { ok, ids, pages: [{ pageId, name }], error }
//   genpage.enumeratePages(appId, options)  the pages an app's navigation names             -> { ok, pages: [{ pageId, name }], empty, error }
//   genpage.read(pageId)                    one page as the SDK projects it                  -> { id, name, source, dataSources, model, ... }
//   genpage.create(args)                    mint an id (or take one), write, publish, prove  -> { pageId, name, publish, fingerprint, runtimeSha256?, warnings }
//   genpage.update(pageId, args)            write only what differs, publish, prove          -> { pageId, unchanged?, publish, fingerprint, runtimeSha256?, warnings }
//   genpage.placeInApp(appId, options)      pages into an app's navigation + their tables' default views into its components (and nothing else of the app's components)
//   genpage.removeFromApp(appId, pageId, options)  a page's sub-area out of an app's navigation (the page itself stays; no component of the app is added)
//   genpage.describe(pageId)                one page's identity and size, without needing a source -> { pageId, name, editable, dataSources, fileRows, conversationMessages }
//   genpage.delete(pageId)                  delete a page and its conversation history - refused while any app's navigation names it
//   genpage.runtimeTypes(dataSources, options)  the RuntimeTypes text a page is authored against   -> a string
//   genpage.defaultViews(tables)            the default public view of each table                  -> { views: [{ table, viewId }], warnings }
//   genpage.baseLanguage()                  the environment's base language (an LCID)
//   genpage.solutionTarget(uniqueName)      the solution a page is to join, read before the page is written -> { uniqueName, systemSolution, componentType? }
//   genpage.addToSolution(pageId, target)   the page (and its file rows) into that solution                 -> { added }
//   genpage.fileVersions(pageIds)           the versionnumber of every file row of each page, from one plain read -> { ok, versions: Map<pageId, Map<fileRowId, version> | null>, error }
//   genpage.projectVersions(pageIds)        the versionnumber of each page's own row, from one plain read          -> { ok, versions: Map<pageId, version | null>, error }
//   genpage.publishedDiffers(pageId, args, expected)  what a page's PUBLISHED copy differs from `args` (and its compiled output from `expected.runtimeSha256`) in, read back with plain reads -> { ok, differing: [field...], fingerprint, error }
//   genpage.dispose({ waitMs })             close the backend and remove its throwaway workspaces -> a promise of { left } (await it before the process ends)
//   genpage.discardWorkspaces({ waitMs })   the same for the workspaces made so far, leaving the backend open for the next operation
//
// The SDK is made through host/maker-sdk.js - which carries the vendored page compiler - on a THROWAWAY workspace folder that dispose()
// removes: a page is read from the server at the start of every operation (`fetchArtifact(..., { overwrite: true })`), so nothing in
// a workspace could answer it, and a copy left holding an unpushed edit by an operation that failed could only get in the way of the
// next. `deps.sdk` is a seam: a caller that already holds an SDK on its own throwaway workspace (verify, download) lends it, and
// dispose() then removes nothing; tests lend a fake.
//
// WHY the write paths settle an unknown outcome by READING THE PAGE (create and update below): a page is written as ONE atomic
// change set (project, rows and conversation turn commit together or not at all), so an answer that never arrived - a reset, a
// timeout - leaves exactly two states, "landed" and "nothing written", and the page itself says which. That was measured on a live
// org: one create's `$batch` got ECONNRESET after the server had committed it. pac wrote a page in steps under a server-minted id,
// which is why it needed an environment-wide id diff, candidates and advice to look for the page; here the id is minted by the
// caller, so reading it is the whole answer - but only about the send that was read for. A send that got no usable answer is still in
// flight as far as anything here can tell, and can land after a read that found nothing, so an operation says "nothing was written"
// only when every send it made is accounted for (see `open` in create and the loop in update).
// This file is the backend's logic with nothing of the host in it: no Node built-in, no Buffer, timer, clock or random source of its
// own, and no state shared by two backends. What it reaches outside itself is handed in once, by the host that makes it
// (scripts/host/genpage-sdk.js on Node), and taken with takePorts when the backend is made:
//   library   the Node bindings it took when it loaded: the app component limit, the throwaway workspace folder, the page turn intent
//             and its compiler identity, the binding lists' merge, `withCause`, and isDeepStrictEqual
//   pageView  the server reads of a page (engine/read/genpage-view.js, which a feature module may not require)
//   compiler  `vendoredCompiler()`: the identity of the vendored compiler, read from the committed provenance files when the backend is made
//   modules   the Node modules an operation loads when it first needs them (the maker SDK, the HTTP client, the CLI failure words, the
//             app components), each loaded at the call, as the backend always loaded them
//   ambient   what the base read from Node's globals at the moment it used them: a UUID, the clock and random source a backend is made
//             with, the timers, structuredClone, the folder removal, the bytes of a read file and their strict UTF-8 decode
// The host decides each moment and receiver; the Node binding keeps every one the backend had (fixtures/genpage-backend-captures.json).
const { genPageSubArea, genPageSubAreaId } = require('./genpage-subarea.js');
const { guardWorkspaceStorage } = require('../../transport/workspace-storage-guard.js');
const { disposeSdk } = require('../../transport/sdk-lifetime.js');
const { sha256, checkedSha256 } = require('../../support/hash.js');
// A page's content as the write normalizes and hashes it, and the error every page write raises: engine/features/pages/content.js, which needs no file system, so the injected
// preparation path (prepare-genpage.js) hashes a page exactly as create and update do.
const { genpageError, sourceText, dataSourcesOf, bindingOf, contentFingerprint, contentFieldsOf } = require('../pages/content.js');
const { unescapePacName, promptTranscript, configJson, pageFolderFiles } = require('../pages/page-folder.js');
// The helpers that need nothing of the host (a blank provenance value, a missing table, the pages and tables of a navigation, whether a page holds what a create sent):
// engine/features/app/genpage-sdk.js, where the build writer takes them from too.
const { suppliedButBlank, missingTableOf, holdsWhatWasSent, describeDivergence, genPagesOfSiteMap, entityTablesOfSiteMap, turnRecorded, turnHeldIn, describeOf, projectionOf, firstUserMessage } = require('./genpage-sdk.js');
const { makeThrottleBudget, waitDoesNotFit, spentNote } = require('../../transport/throttle-budget.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { readTargetSolution, readPageComponentType, pageComponent } = require('../pages/solution.js');
const { asPageNestingRefusal, guardPageNesting } = require('../../support/page-nesting.js');
const { typedPushMark, finalPushError, refusedToStart } = require('../pages/typed-push.js');
const { resolveTypescriptProvider } = require('../pages/typescript-provider.js');
const { assertPageDeletionSafe } = require('../forms/page-reference-guard.js');
const { GUID_RE } = require('../../contract/operation-inputs.js');
const { takePorts } = require('../../support/required-ports.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { createdByBind } = require('../pages/page-turn-store.js'); // whether a bind of the turn store this plugin makes wrote the record it answered (said there)
const PORTS = Object.freeze({
  library: ['makeAppComponentScope', 'makeTempWorkspace', 'withCause', 'mergeBindings', 'normalizeTurnId', 'normalizeTurnRequest', 'hashEffectiveInputs', 'makeTurnRecord', 'validateTurnRecord', 'turnDifference', 'retiredCompilerRecord', 'isDeepStrictEqual'],
  pageView: ['enumerateGenPages', 'readServerPage', 'presentServerPage', 'readGenPage'],
  compiler: ['vendoredCompiler'],
  modules: ['makerSdk', 'httpClient', 'cliFailure', 'appComponents'],
  ambient: ['randomUUID', 'currentDateNow', 'currentMathRandom', 'setTimer', 'clearTimer', 'cloneStructured', 'currentRmSync', 'bytesOf', 'decodeUtf8Fatal'],
});

// One page backend: its operations and the state they share (the refusals that prove nothing was written, the turns a create continues).
// The Node binding makes one when it loads, so every caller of the old path shares one, as they shared the module before.
const finishingPage = () => require('./finishing-page.js'); // loaded by a run that publishes something again, and by one whose publish failed
function createGenpageBackend(host) {
  const { library, pageView, compiler, modules, ambient, hash } = takePorts('createGenpageBackend', host, PORTS, { hash: ['sha256Hex'] }); // `hash`, optional: see sha256Of
  const {
    makeAppComponentScope, makeTempWorkspace, withCause, mergeBindings, normalizeTurnId, normalizeTurnRequest, hashEffectiveInputs, makeTurnRecord, validateTurnRecord,
    turnDifference, retiredCompilerRecord, isDeepStrictEqual,
  } = library;
  const { enumerateGenPages, readServerPage, presentServerPage, readGenPage } = pageView;


  // How many pages one read of their files' versions asks for: the pages are named in the query's filter, so this keeps the request line short however many pages an app has.
  const PAGE_VERSION_CHUNK = 50;

  // The provenance texts a page's first turn carries when the caller supplied none - the ones this plugin has always recorded.
  const DEFAULT_AGENT_MESSAGE = 'Authored by app-builder';

  // The error of a write the service REFUSED with a throttle every time it was sent, or whose next wait did not fit what is left of the run's budget - the one page-write error that does not say `transient: false`. Nothing was
  // written: a request the service declines to start commits nothing, and the page's id (a create) and the turn's identity (an update) were fixed before the first send, so a run again sends the same page, never a second one.
  // What refused it is the service's load, which a run again a little later may find lifted, so the build is left to read the failure itself - the status 429 it carries, and the SDK's own error kept as the cause
  // (host/retry-policy.js) - and run the phase again, as it does for every failure that is the service's to say. What the last answer ASKED travels with it - `retryAfterMs`, and `retryNotBefore`, the moment on the backend's
  // clock before which nothing may be sent - so the layer that runs the build again waits for that and not for its own, shorter, backoff (build-model-app.js, via throttleAskOf).
  function throttledError(message, props = {}) {
    const { cause, ...rest } = props;
    return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), rest);
  }

  const messageOf = (error) => String((error && error.message) || error);

  // The SDK's own code of a failure, for a result that reports the failure by value: the listings never throw, and a caller that prints the failure says which kind it was.
  const codeOf = (error) => (error && typeof error.code === 'string' && error.code ? { code: error.code } : {});

  // The typed SdkErrors a page push raises BEFORE it sends a write request - the only errors that PROVE a failed send wrote nothing. Read in the
  // vendored SDK bundle (scripts/vendor/cds-maker-sdk.core.cjs: `prepareArtifactUnlocked`, the page API's `create` / `update` ahead of their
  // change set, the page adapter's `toApiPayload` and its compile step):
  //   VALIDATION_ERROR                  the page failed the adapter's checks or its compile: a syntax error, a data source that does not
  //                                     resolve, a module that does not satisfy the page contract
  //   GENPAGE_COMPILER_UNAVAILABLE / _VERSION / _INVALID, GENPAGE_RUNTIME_TYPES_INVALID
  //                                     no usable TypeScript compiler, or the page's RuntimeTypes could not be built
  //   PAGE_NESTING_TOO_DEEP             the page's elements nest so deeply that the compiler ran out of stack space (engine/support/page-nesting.js raises it from the
  //                                     compiler the SDK is given; the SDK compiles ahead of every write, so a push that raises it wrote nothing to the
  //                                     service, though its metadata reads may already have been made)
  //   GENPAGE_COMPILE_DEPTH_EXCEEDED    the SDK's own refusal of the same page, from a stage of its compile the guard above does not wrap; pushOnce reports it
  //                                     as PAGE_NESTING_TOO_DEEP (engine/support/page-nesting.js, asPageNestingRefusal), and it is listed here so the proof never depends on that
  //   GENPAGE_CONTENT_WRITE_UNSUPPORTED, GENPAGE_TURN_NOT_ATOMIC
  //                                     the transport cannot write this page as one change set (assertContentWritable / assertTurnWritable)
  //   GENPAGE_TURN_CONFLICT             the pending turn's id is already recorded as a different message (`unrecordedTurn`, a read)
  //   GENPAGE_RETAIN_ON_CREATE, GENPAGE_RETAINED_ROW_MISSING, GENPAGE_CONTENT_NOT_TEXT, GENPAGE_WRITE_UNKNOWN
  //                                     the write plan could not be made (`planWrites`, `changeSetOp`)
  //   ARTIFACT_NOT_FOUND, ARTIFACT_LANGUAGE_MISMATCH, ARTIFACT_PROJECTION_STALE
  //                                     the workspace copy cannot be pushed (prepare)
  // A code that is not here is NOT proof. Filesystem errors have string codes too (`ENOSPC`, `EACCES`), and the SDK raises one when it
  // persists its workspace AFTER the server committed the change set - so "has a string code" never means "wrote nothing"; the code has to
  // be one of these, on an SdkError.
  const PRE_WRITE_REFUSALS = new Set([
    'VALIDATION_ERROR',
    'GENPAGE_COMPILER_UNAVAILABLE', 'GENPAGE_COMPILER_VERSION', 'GENPAGE_COMPILER_INVALID', 'GENPAGE_RUNTIME_TYPES_INVALID', 'PAGE_NESTING_TOO_DEEP', 'GENPAGE_COMPILE_DEPTH_EXCEEDED',
    'GENPAGE_CONTENT_WRITE_UNSUPPORTED', 'GENPAGE_TURN_NOT_ATOMIC', 'GENPAGE_TURN_CONFLICT',
    'GENPAGE_RETAIN_ON_CREATE', 'GENPAGE_RETAINED_ROW_MISSING', 'GENPAGE_CONTENT_NOT_TEXT', 'GENPAGE_WRITE_UNKNOWN',
    'ARTIFACT_NOT_FOUND', 'ARTIFACT_LANGUAGE_MISMATCH', 'ARTIFACT_PROJECTION_STALE',
  ]);

  // A typed error of the SDK itself. The class is the bundle's own (through host/maker-sdk.js, which every script makes its SDK by), loaded
  // when the first error is classified so a caller that never has one never parses the bundle for it.
  function isSdkError(error) {
    const { SdkError } = modules.makerSdk();
    return error instanceof SdkError;
  }

  // What a failed SDK send says it did to the page - about THIS send only. What the operation as a whole did also depends on the sends
  // before it (see `earlier` in create and update): a refused resend proves nothing about an earlier send that is still in flight.
  //   'nothing'  this send cannot have committed: the SDK refused before it sent a write request (PRE_WRITE_REFUSALS), or the server
  //              answered it with a 4xx - a client error means the request was rejected, and a change set is atomic, so a rejected one
  //              leaves nothing behind.
  //   'unknown'  it may have committed: the connection failed (`CONNECTION_ERROR`, statusCode 0 - the plugin's HTTP client never re-sends
  //              a `$batch`), the answer was a 5xx from something between us and the service (502/503/504 are written by the
  //              intermediary, not by the service), the SDK could not read the answer (statusCode 200 from a `$batch` whose parts it
  //              could not account for: "cannot be confirmed"), or the error is anything else at or after the send - a local failure
  //              after the server answered (the workspace is persisted once the change set has committed), a token that could not be had.
  function writeOutcome(error) {
    if (!isSdkError(error)) return 'unknown';
    if (error.code === 'CONNECTION_ERROR') {
      const status = error.statusCode;
      return Number.isInteger(status) && status >= 400 && status < 500 ? 'nothing' : 'unknown';
    }
    return PRE_WRITE_REFUSALS.has(error.code) ? 'nothing' : 'unknown';
  }

  // A push's failure as the maker is told it: the SDK's own refusal of a page too deep to compile is the plugin's PAGE_NESTING_TOO_DEEP, with the plugin's instruction
  // ("split the page into components"), so the maker sees one refusal whichever layer caught the overflow (engine/support/page-nesting.js). Only the SDK's typed error is translated.
  function nestingRefusalOf(error) {
    if (!isSdkError(error)) return error;
    const { SdkError } = modules.makerSdk();
    return asPageNestingRefusal(error, (code, message) => new SdkError(code, message));
  }

  // A send the service refused with a throttle: the SDK's typed `ConnectionError` with status 429, read from its structure and never from its words. Dataverse's service protection limits answer a request they will not
  // START this way (HTTP 429, with a `Retry-After`), so no part of the change set ran.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
  function isThrottle(error) {
    return isSdkError(error) && error.code === 'CONNECTION_ERROR' && error.statusCode === 429;
  }

  // How many times a first send the service refused with a throttle is sent AGAIN: five, so six sends in all - the attempts the HTTP client gives every other throttled request (sdk-http-client.js `maxAttempts`), and on the
  // same schedule (throttleBackoffMs: 1 s, 2 s, 4 s, 8 s, 8 s, plus jitter), or longer when the answer's `Retry-After` asks for it: that wait is taken WHOLE, as long as it fits the run's throttle budget
  // (pushThroughThrottle, engine/transport/throttle-budget.js). RETRY_AFTER_CAP_MS, a minute, caps the HTTP client's own retries and the wait before the read that settles an unknown outcome (pauseForRead), not this one.
  const THROTTLE_RESENDS = 5;

  // The statuses a change set the service refuses AS A WHOLE can prove, when every part of its answer carries one of them (watchThrottles): a 400, 403 or 404 - a request the service rejected, which no send can change - and a 429, which
  // a later send can. NOT here, on purpose: a 409 or a 412 (the ids of an earlier send, which landed after its answer was lost, collide with the ones this send carries: that is the case the read after an unknown outcome exists
  // for), a 500, and anything else. Those stay what they were, an outcome nobody knows.
  const PROVEN_REFUSALS = Object.freeze(new Set([400, 403, 404, 429]));

  // Wraps the HTTP client the SDK is given so the backend can learn what the SDK's errors do not carry. The SDK reports a refused request as a typed error that carries the status and the body of the answer but NOT its
  // headers, so the wait the service asked for would be lost on the way up; and a change set the service refuses AS A WHOLE is answered HTTP 200 with the single part that failed, which the SDK can only report as an answer it
  // cannot account for (a ConnectionError of status 200, "cannot be confirmed": one result for twelve operations), whatever the part says. The wrapper sees the answer first. Only the one request that writes a page is listened to -
  // the `$batch`, `postRaw`:
  //   - An answer that asks a caller to try again later - a 429, and the 5xx of a gateway (RFC 9110 defines `Retry-After` for a 503, and a 502 or 504 that carries one asks the same) - hands `record(ms)` whatever it asks, in its own
  //     headers or in the headers of a refused operation inside it, as the HTTP client reads both (retryAfterMs, batchRetryAfterMs). It is the service's request WHOLE: the HTTP client's cap is for that client's own retries, and
  //     what fits is the run's throttle budget's to judge (engine/transport/throttle-budget.js).
  //   - An answer of 2xx that is a COMPLETE, well-formed multipart envelope whose every part carries one of PROVEN_REFUSALS - read with the HTTP client's own strict parser (isBatchThrottled, completeBatchStatus), which takes anything missing or
  //     malformed (a change set never closed, a part with no status line or one cut off) as proving nothing - is the change set the
  //     service refused, and `refused({ status, outer, url })` says so. An answer that is cut off or incomplete inside, mixes statuses or carries any other status proves nothing about the change set and is not heard.
  // The answer itself is returned as it came, and every other request is the client's own. A client that has no `postRaw` is returned as it is: the SDK refuses to write a page through it anyway.
  // The wrapper is a delegating Proxy over an empty target, as the app-component scope that goes over it (host/app-component-scope.js) and the table-list and app header guards the SDK factory puts
  // over both (engine/transport/collection-answers.js, engine/transport/app-header-writes.js) are: `postRaw` is the watch's, and every other member is read from the CLIENT at the moment it is read, a method bound to the
  // client. So a client whose methods keep private state (a class with `#fields`) runs them on itself, a getter reads with the client as its receiver, a method the SDK holds detached from its
  // receiver still reaches the client, and a frozen client is never written to. (An `Object.create(client)` with `postRaw` assigned on it ran every other method with the wrapper as `this` -
  // "Cannot read private member #... from an object whose class did not declare it" - and could not be made over a frozen client's own `postRaw`: "Cannot assign to read only property".)
  // See: https://www.rfc-editor.org/rfc/rfc9110#field.retry-after and https://www.rfc-editor.org/rfc/rfc6585#section-4 (429)
  function watchThrottles(client, record, now = ambient.currentDateNow(), refused) {
    if (!client || typeof client.postRaw !== 'function') return client;
    const { retryAfterMs, batchRetryAfterMs, isBatchThrottled, completeBatchStatus } = modules.httpClient();
    const postRaw = async (...args) => {
      const answer = await client.postRaw(...args);
      if (answer && (answer.status === 429 || answer.status >= 500)) {
        const asked = Math.max(retryAfterMs(answer.headers, now(), Infinity), batchRetryAfterMs({ body: answer.body }, now(), Infinity));
        if (asked > 0) record(asked);
      } else if (answer && answer.status >= 200 && answer.status < 300) {
        const status = isBatchThrottled({ statusCode: answer.status, body: answer.body }) ? 429 : completeBatchStatus({ body: answer.body });
        if (PROVEN_REFUSALS.has(status)) {
          if (status === 429) {
            const asked = batchRetryAfterMs({ body: answer.body }, now(), Infinity);
            if (asked > 0) record(asked);
          }
          if (typeof refused === 'function') refused({ status, outer: answer.status, url: args[0] });
        }
      }
      return answer;
    };
    return new Proxy({}, {
      get: (_, key) => {
        if (key === 'postRaw') return postRaw;
        const value = client[key];
        return typeof value === 'function' ? value.bind(client) : value;
      },
      has: (_, key) => key in client,
    });
  }

  function turnOf(args, name) {
    const prompt = args.prompt && String(args.prompt).trim() ? String(args.prompt) : `Generative page ${name || ''}`.trim();
    // The default applies only when NO agent message was supplied; a supplied empty one records no reply.
    const reply = args.agentMessage === undefined || args.agentMessage === null ? DEFAULT_AGENT_MESSAGE : String(args.agentMessage);
    return { prompt, ...(reply ? { agentMessage: reply } : {}) };
  }

  // A DRAFT (`publish: false`; default true): the page or the app's navigation is saved and NOT published - no PublishXml is sent - so a maker can review it before it goes live. Only
  // `true`, `false` or nothing is taken: anything else is refused before anything is read, so a string "false" never publishes by accident. A draft's `publish` is `skipped` with
  // `reason: 'draft'`, which is not proof of an earlier publish either way, and a draft's content hash is `draftFingerprint`, never `fingerprint` - a caller that keeps the
  // hash of what it saw published (`publishedFingerprint`) must not advance it from a draft.
  function draftOf(options) {
    const value = options && options.publish;
    if (value === undefined || value === true) return false;
    if (value === false) return true;
    throw genpageError(`publish must be true or false (got ${JSON.stringify(value)}). Nothing was changed.`, { code: 'GENPAGE_ARGUMENT_INVALID', outcome: 'nothing' });
  }
  const draftPublish = () => ({ kind: 'skipped', reason: 'draft', detail: 'saved as a draft and not published, as asked \u2014 this says nothing about whether an earlier content was published' });

  // -- A turn id the CALLER holds (`turnId`) --
  // One id per complete intended edit, kept by the caller before it sends and given again when the same request is retried: the SDK derives the ids of the turn's two message
  // rows from it, so a send a later run repeats addresses the same rows, and the conversation holds the turn once. The id is BOUND, before anything is sent under it, to the
  // complete request (host/page-turn-intent.js) in a store the caller owns (`deps.turnBindings`: host/page-turn-store.js, or a host's adapter of the same shape), and every later
  // use of it - by this backend, another process, or a run after a crash - that asks for anything else is refused with nothing written (GENPAGE_TURN_ID_REUSED). The store is
  // read before the SDK is made and before anything is sent. A create retried under a recorded id resumes the create its record names (it reads that page before sending).
  // Without a turn id NOTHING here runs: an update mints its own identity per call (newTurnId) as it always did, and no store is needed.
  // The record is not a lock and not a compare-and-set on the page: the page's version tokens still protect it from other writers.
  const turnRequested = (args) => args.turnId !== undefined
    || (args.turnIntent !== undefined && args.turnIntent !== null)
    || (args.turnContext !== undefined && args.turnContext !== null)
    || args[TURN_CONTINUATION] !== undefined;
  // An update a create makes under its own turn - the create found its page holding an earlier create's content and brings it to what it asks for - is the SAME request, already
  // bound by the create, so it is not bound again. Only a create of this module can say so: the token is a module-private symbol whose value must be one this module made.
  const TURN_CONTINUATION = Symbol('page turn continued from a create');
  const continuations = new WeakSet();
  function continuationOf(fields) {
    const token = Object.freeze({ ...fields });
    continuations.add(token);
    return token;
  }
  // What compiles a page is part of what a turn binds: the vendored compiler's identity (the SDK core and adapters, and TypeScript) is read from the committed
  // provenance at run time, and a record bound when the retired v1 SDK compiled pages is recognised and refused with advice (host/genpage-compiler-identity.js, handed in by the binding).
  const { bundledCompilerIdentity, boundUnderOtherCompiler } = compiler.vendoredCompiler();

  // This attempt changed nothing, but an earlier one under the same id may be a create whose page only the turn's record names: run without the id, or under a new one, the
  // request could make that page a second time. So the way on is the record (made reachable again) or the earlier attempt (resolved) - never dropping the id to get past this.
  const turnUnavailable = (turnId, message, cause) => genpageError(`${message}. Nothing was changed by this attempt, but an earlier attempt under turn ${turnId} may still be unresolved \u2014 a create whose page only the turn's record names. Do not run it without its turn id or under a new one: that could make the page a second time. Make the same turn record reachable again (the same app folder and its turn store, the same compiler) and run the same request again, or first look for the page an earlier attempt may have made and resolve it; a new, separately approved edit gets a new turn id.`, { code: 'GENPAGE_TURN_STATE_UNAVAILABLE', outcome: 'nothing', turnId, ...(cause ? { cause } : {}) });
  // A turn's record, read by a caller that must know it before it decides what its run is - an upload retried with the page id its unfinished create returned is still that
  // create, and only the record says so (genpage-upload.js). Answers the record, or null when the turn has none; a record that cannot establish the request is refused as the
  // store refuses it (GENPAGE_TURN_STATE_INCOMPLETE), and a store that cannot be read with the same words as a write would be (GENPAGE_TURN_STATE_UNAVAILABLE).
  async function readTurnRecord(store, turnId) {
    const id = normalizeTurnId(turnId);
    if (id === undefined) throw genpageError('a turn record was asked for without a turn id. Nothing was changed.', { code: 'GENPAGE_TURN_ID_INVALID', outcome: 'nothing' });
    if (!store || typeof store.get !== 'function') throw turnUnavailable(id, `turn ${id} cannot be read here: no turn record store was given`);
    let read;
    try {
      read = await store.get(id);
    } catch (error) {
      if (error && error.code === 'GENPAGE_TURN_STATE_INCOMPLETE') throw error;
      throw turnUnavailable(id, `the record of turn ${id} could not be read (${messageOf(error)})`, error);
    }
    return read === null ? null : validateTurnRecord(read, id);
  }

  // What an update has to write for `page` to hold `fields` - [{ key, value }], in the order they are applied; empty when it already does. A field left `undefined` is the
  // page's own and is never an edit. The one definition of "this page already holds that content": an update plans its writes with it, and a create that finds a page
  // under its id asks it whether that page holds all of what the create asked for.
  // `specBindings`: the binding lists given are an App Spec's. A spec states an entry by the properties it can carry and not by the ones it cannot (a connection id, a credential, a property a later runtime adds),
  // so a list it states is read against the page's own entry by entry (mergeBindings): the page "holds" the list when every entry reads the same, and an edit's value is the list as the page will hold it, each entry
  // still carrying what the spec could not state. For any other caller a list given is the page's list, as it always was.
  function planEdits(fields, page, { specBindings = false } = {}) {
    const edits = [];
    if (fields.source !== page.source) edits.push({ key: 'source', value: fields.source });
    if (fields.name !== undefined && fields.name !== page.name) edits.push({ key: 'name', value: fields.name });
    if (fields.dataSources !== undefined && !isDeepStrictEqual(fields.dataSources, page.dataSources === undefined ? [] : page.dataSources)) edits.push({ key: 'dataSources', value: fields.dataSources });
    if (fields.model !== undefined && fields.model !== page.model) edits.push({ key: 'model', value: fields.model });
    for (const key of ['connectorBindings', 'actionBindings']) {
      if (fields[key] === undefined) continue;
      const wanted = specBindings ? mergeBindings(key, fields[key], page[key]) : fields[key];
      if (!isDeepStrictEqual(wanted, page[key])) edits.push({ key, value: wanted });
    }
    return edits;
  }

  // The hashes a record of a publish holds for `fields` when it was made before one or more of the binding lists `fields` states were stated: the content with each such set of lists left out - three for a caller
  // that states both lists (without the connector bindings, without the Custom API bindings, without either), one for a caller that states one, none for a caller that states none. `update` takes a record that is
  // one of them for this content only once it has read the published copy and found the lists there too.
  function fingerprintsBeforeListsWereStated(fields) {
    const stated = ['connectorBindings', 'actionBindings'].filter((key) => fields[key] !== undefined);
    const hashes = [];
    for (let leftOut = 1; leftOut < (1 << stated.length); leftOut += 1) {
      const earlier = { ...fields };
      stated.forEach((key, at) => { if (leftOut & (1 << at)) earlier[key] = undefined; });
      hashes.push(fingerprintOf(earlier));
    }
    return hashes;
  }

  // The filetype of the rows that hold a page's TEXT: its source and its settings (`config.json`). The compiled output is the type after it. This is the layout the maker portal and the SDK write, and the one the SDK's
  // page adapter reads (GenPageAdapter `fromApiResponse`): the source is the one text row whose name holds `page.tsx`, the settings the text row named `config.json`.
  const TEXT_ROW_TYPE = 200000000;

  // The page as its PUBLISHED layer holds it, in the shape `planEdits` compares - { name, source, dataSources, model, connectorBindings, actionBindings } - or null for a page that has no published copy. The published layer is
  // what a plain read (no `MSCRM.IncludeUnpublished`) is served: the copy a publish writes and a draft does not touch. They are the plain reads the SDK's own check of a publish makes (it does not hand back what it
  // read), made one after another - so a caller that needs them as ONE state brackets them with `fileVersions`, as the build does:
  //   GET /uxagentprojects(<id>)?$select=uxagentprojectid,name                       { "uxagentprojectid": "...", "name": "Overview" }
  //   GET /uxagentprojectfiles?$select=uxagentprojectfileid,filename,filetype&$filter=_uxagentprojectid_value eq <id>
  //                                                                                  { "value": [ { "uxagentprojectfileid": "...", "filename": "src/pages/page.tsx", "filetype": 200000000 }, ... ] }
  //   GET /uxagentprojectfiles(<file id>)/filecontent/$value                         the file's bytes: the source row, and `config.json` when the page has one
  // The settings are read as the SDK reads them: a JSON object (one leading byte order mark is ignored), `dataSources` a list of names, `model` a text, the two bindings as they are, every other key left alone.
  // A page laid out otherwise - no source row or two, a file that is not UTF-8, settings that are not those - is one this reads no content from. It throws, and what a caller takes from that is "cannot be told".
  async function readPublishedPage(sdk, id, { runtime = false } = {}) {
    const client = requestClientOf(sdk);
    if (!client || typeof client.get !== 'function') throw genpageError('the SDK has no Dataverse client to read the published layer with', { code: 'GENPAGE_PUBLISHED_UNREADABLE' });
    const get = async (path, what) => {
      const response = await client.get(path);
      if (!response || (response.status !== 404 && (response.status < 200 || response.status >= 300))) {
        throw genpageError(`${what}: HTTP ${response && response.status}`, { code: 'GENPAGE_PUBLISHED_UNREADABLE' });
      }
      return response;
    };
    const project = await get(`/uxagentprojects(${id})?$select=uxagentprojectid,name`, 'the page\'s row');
    if (project.status === 404) return null;
    const rows = await familiesOf(sdk).records.queryRecords('uxagentprojectfile', { select: ['uxagentprojectfileid', 'filename', 'filetype'], filter: `_uxagentprojectid_value eq ${odataGuid(id)}`, paginate: true });
    const textRows = (rows || []).filter((row) => row && Number(row.filetype) === TEXT_ROW_TYPE && typeof row.filename === 'string');
    const sources = textRows.filter((row) => row.filename.includes('page.tsx'));
    const settings = textRows.filter((row) => row.filename === 'config.json');
    if (sources.length !== 1 || settings.length > 1) {
      throw genpageError(`its published files are not laid out as a page is (${sources.length} source rows, ${settings.length} settings rows)`, { code: 'GENPAGE_PUBLISHED_LAYOUT' });
    }
    const textOf = async (row, what) => {
      const fileId = String(row.uxagentprojectfileid || '').replace(/[{}]/g, '').toLowerCase();
      if (!GUID_RE.test(fileId)) throw genpageError(`${what} has no file id`, { code: 'GENPAGE_PUBLISHED_LAYOUT' });
      const content = await get(`/uxagentprojectfiles(${fileId})/filecontent/$value`, what);
      const bytes = content.status === 404 ? null : ambient.bytesOf(content.body);
      if (!bytes) throw genpageError(`${what} has no readable content`, { code: 'GENPAGE_PUBLISHED_UNREADABLE' });
      // `fatal`: a byte that is not UTF-8 is an error, not U+FFFD; `ignoreBOM`: a mark at the start is content, as the SDK's own read of the row keeps it.
      return ambient.decodeUtf8Fatal(bytes);
    };
    const page = { name: String((project.body && project.body.name) ?? ''), source: await textOf(sources[0], 'the source row') };
    if (settings.length) {
      const config = JSON.parse((await textOf(settings[0], 'config.json')).replace(/^\uFEFF/, ''));
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw genpageError('config.json is not a JSON object', { code: 'GENPAGE_PUBLISHED_LAYOUT' });
      if ('dataSources' in config) {
        if (!Array.isArray(config.dataSources) || !config.dataSources.every((name) => typeof name === 'string')) throw genpageError('config.json holds dataSources that are not a list of names', { code: 'GENPAGE_PUBLISHED_LAYOUT' });
        page.dataSources = config.dataSources;
      }
      if ('model' in config) {
        if (typeof config.model !== 'string') throw genpageError('config.json holds a model that is not a text', { code: 'GENPAGE_PUBLISHED_LAYOUT' });
        page.model = config.model;
      }
      for (const key of ['connectorBindings', 'actionBindings']) if (key in config) page[key] = config[key];
    }
    // `runtime`: the hash of the same copy's compiled output too (`runtimeSha256`, null for a copy that has none), from the listing of rows just read - a caller that compares the copy with evidence of what was published asks for it.
    if (runtime) page.runtimeSha256 = await compiledOutputSha256(sdk, id, { rows: rows || [] });
    return page;
  }

  // Whether the PUBLISHED copy of page `id` holds `fields` (planEdits, on the published layer): read only, and false for a page that has no published copy or whose copy cannot be read - "cannot be told" is never "holds it".
  async function publishedCopyHolds(sdk, id, fields, options) {
    try {
      const page = await readPublishedPage(sdk, id);
      return page !== null && planEdits(fields, page, options).length === 0;
    } catch {
      return false;
    }
  }

  // The filetype of a page's COMPILED output row: the one after the text rows (TEXT_ROW_TYPE) - the bytes the runtime serves. The SDK writes it with the source, and a publish copies it to the published layer.
  const COMPILED_ROW_TYPE = TEXT_ROW_TYPE + 1;

  // The hash of the bytes of a page's compiled-output row as one layer serves them - the DRAFT (`unpublished`: the header `MSCRM.IncludeUnpublished`, which is what makes a read answer the draft) or the PUBLISHED layer
  // (a plain read) - or null when the page has no such row, or it has no readable content. What the build certifies is a RUNTIME, and the source and the settings do not say what runs: another writer that published other
  // compiled bytes under the SAME source, and put the original back as a draft, left a page whose draft, source and file versions all agreed with the file while the page that ran was theirs. Two plain reads:
  //   GET /uxagentprojectfiles?$select=uxagentprojectfileid,filename,filetype&$filter=_uxagentprojectid_value eq <id>     { "value": [ { "uxagentprojectfileid": "...", "filename": "src/pages/page.compiled", "filetype": 200000001 }, ... ] }
  //   GET /uxagentprojectfiles(<file id>)/filecontent/$value                                                               the bytes (a 404 is a row with no content)
  // A read that fails throws, which a caller takes as "cannot be told" - never as "there is none". `rows` are the rows of the page's files when the caller has just listed them (the published copy's read does): the listing is then not made again.
  async function compiledOutputSha256(sdk, id, { unpublished = false, rows: listed } = {}) {
    const client = requestClientOf(sdk);
    if (!client || typeof client.get !== 'function') throw genpageError('the SDK has no Dataverse client to read the compiled output with', { code: 'GENPAGE_PUBLISHED_UNREADABLE' });
    const options = unpublished ? { headers: { 'MSCRM.IncludeUnpublished': 'true' } } : undefined;
    const get = async (path, what) => {
      const response = options ? await client.get(path, options) : await client.get(path);
      if (!response || (response.status !== 404 && (response.status < 200 || response.status >= 300))) {
        throw genpageError(`${what}: HTTP ${response && response.status}`, { code: 'GENPAGE_PUBLISHED_UNREADABLE' });
      }
      return response;
    };
    const rows = listed || (await get(`/uxagentprojectfiles?$select=uxagentprojectfileid,filename,filetype&$filter=_uxagentprojectid_value eq ${odataGuid(id)}`, 'the page\'s files')).body?.value;
    const compiled = (Array.isArray(rows) ? rows : []).filter((row) => row && Number(row.filetype) === COMPILED_ROW_TYPE && typeof row.filename === 'string' && row.filename.includes('page.compiled'));
    if (compiled.length !== 1) return null;
    const fileId = String(compiled[0].uxagentprojectfileid || '').replace(/[{}]/g, '').toLowerCase();
    if (!GUID_RE.test(fileId)) return null;
    const content = await get(`/uxagentprojectfiles(${fileId})/filecontent/$value`, 'the compiled output');
    const bytes = content.status === 404 ? null : ambient.bytesOf(content.body);
    return bytes ? sha256Of(bytes) : null;
  }

  // The unique name of an app's PUBLISHED form (its appmodule row), or null when it has none - never published, or not there. It throws what the SDK's read throws.
  async function publishedFormOf(sdk, appId) {
    const rows = await familiesOf(sdk).records.queryRecords('appmodule', { select: ['uniquename'], filter: `appmoduleid eq ${odataGuid(appId).toLowerCase()}`, top: 1 });
    return (rows && rows[0] && rows[0].uniquename) || null;
  }

  // The pages the PUBLISHED navigation of an app names - what runs: appmodule -> its sitemap component -> the sitemap XML, as the build and verify read it - as
  // { ok: true, pages: [{ pageId, name }] }, `name` the navigation title. `{ ok: false, error, reason }` when it cannot be read - `reason` the part of `error` that says why, for a caller that words it
  // itself - and `neverPublished: true` when the app has no published form at all: that is a fact (nothing runs from it, so no published navigation names anything) and not a read that failed, and it says so
  // rather than answering as if the app were empty. It throws what the SDK's reads throw.
  async function publishedNavigationOf(sdk, appId) {
    const { fetchSitemap, sitemapGenPages } = require('./sitemap-pages.js');
    const unique = await publishedFormOf(sdk, appId);
    if (!unique) return { ok: false, neverPublished: true, error: `app ${appId} has no published form \u2014 it was never published, or does not exist`, reason: 'no published form' };
    const sitemap = await fetchSitemap(sdk, String(unique));
    if (!sitemap.ok) {
      const reason = `${sitemap.reason}${sitemap.detail ? `: ${sitemap.detail}` : ''}`;
      return { ok: false, error: `could not read the published navigation of app ${appId} (${reason})`, reason };
    }
    return { ok: true, pages: sitemapGenPages(sitemap.xml).map((p) => ({ pageId: p.pageId, name: p.title })) };
  }

  // `publishedNavigationOf` that never throws: `{ ok: true, pages }`, or `{ ok: false, error, reason }` for an app that has no published navigation (`neverPublished`), for a navigation that cannot be read
  // although the app has a published form, and - `lookupFailed: true` - for a read the SDK failed before it could even tell which of those it is. A caller that PROVES a publish by reading what runs reads through
  // this, because an answer it could not get means "not proven" - a fact it reports - and not a failure of the work it had just done.
  async function publishedPagesOf(sdk, appId) {
    try {
      return await publishedNavigationOf(sdk, appId);
    } catch (error) {
      return { ok: false, lookupFailed: true, error: `could not read the published navigation of app ${appId}: ${messageOf(error)}`, reason: messageOf(error) };
    }
  }

  // One app push, which the SDK may REPORT as not saved instead of throwing it. Its notes go to `warnings`.
  // The push is limited to the components the edit owns - the views it pins, `owned.views` - and to the sitemap: the SDK (the bundle's `appApi.update`) follows its sitemap write with an AddAppComponents of
  // everything it derives from the app's Entity sub-areas (every active Main form, public view and chart of each table), which puts back what the app's maker took out of it. See host/app-component-scope.js.
  async function pushApp(sdk, appId, warnings, scope, owned) {
    const pushed = await scope.limit(appId, owned, () => sdk.pushArtifact('app', appId));
    if (!pushed || pushed.saved !== true) {
      throw genpageError(`app ${appId} was not changed: ${messageOf((pushed && pushed.error) || 'the push was not saved')}`, { code: pushed && pushed.error && pushed.error.code, cause: pushed && pushed.error });
    }
    warnings.push(...(pushed.warnings || []));
  }

  // An id as the page verbs take it: a GUID however it is spelled, lower-cased - and a typed error, before any request, for anything else. (`read`, `update` and `placeInApp` check theirs where they use it.)
  function guidOf(value, what) {
    if (!GUID_RE.test(String(value || ''))) throw genpageError(`'${value}' is not ${what === 'app' ? 'an app' : 'a page'} id`, { code: 'GENPAGE_ID_INVALID', outcome: 'nothing' });
    return String(value).toLowerCase();
  }

  function makeGenpageSdk(env, deps = {}) {
    const newId = deps.newId || (() => ambient.randomUUID());
    // The identity of an update's turn (see update): minted once per update, and kept across the settling reads of that update.
    const newTurnId = deps.newTurnId || (() => ambient.randomUUID());
    // Where a caller's turn ids are bound before a send (see turnRequestOf); needed only when a caller gives one.
    const turnBindings = deps.turnBindings;
    // The workspace folders made here, each with the guard its SDK works through (workspace-storage-guard.js), removed by release().
    const made = [];
    const byLanguage = new Map();
    // What a page edit of an app may add to the app's components, held at the transport of every SDK this backend makes (host/app-component-scope.js).
    const appScope = makeAppComponentScope();
    // The SDKs whose transport is `appScope`'s: those this backend made. A lent SDK (`deps.sdk`, or one `deps.createSdk` makes) has a transport of its own, so a push through it is not limited.
    const madeHere = new WeakSet();
    // Set by dispose(): no operation starts after it.
    let closed = false;
    // The operations in flight. An SDK that was lent to this backend (deps.sdk, or one a test makes) keeps its workspace somewhere this
    // backend cannot close, so for those release() waits for the operations instead.
    const running = new Set();
    const closedError = () => genpageError('the page backend was disposed, or its workspace was discarded: an operation that was under way is cut short, and none can start on a backend that was disposed', { code: 'GENPAGE_BACKEND_CLOSED' });

    // -- Waiting out a throttle --
    // The wait the last refused answer of a page write asked for (its `Retry-After`, as watchThrottles heard it): pushOnce clears it before a push and hands it to the caller in the push's own answer.
    let asked = 0;
    // What the answer to this push proved when it was a change set the service refused AS A WHOLE ({ status, outer, url }, as watchThrottles heard it): cleared with `asked`, and read only through provenRefusal.
    let refusal = null;
    // The marks of what the page holds after this write (state/page-content-marks.js), for the caller's own record of it: read from the SDK's copy of THIS page, which a push
    // leaves as what it sent, the compiled output included. Not enumerable, and local: nothing is sent. `made`: whether this call compiled that output (false: it kept the page's; undefined: not known).
    const withHeld = (answer, sdk, made) => Object.defineProperty(Object.defineProperty(answer, 'made', { enumerable: false, value: made }), 'held', { enumerable: false, value: async () => finishingPage().contentMarks(await familiesOf(sdk).session.getArtifact('genPage', answer.pageId), sha256Of) });
    const random = deps.random || ambient.currentMathRandom();
    // The clock `retryNotBefore` is stamped on: the moment before which nothing may be sent, for the layer that runs the build again. A test seam, with `sleep` and `random`.
    const clock = deps.now || ambient.currentDateNow();
    // The waits in progress. release() ends them, and an operation that wakes to a backend that was closed, or whose workspace was discarded, sends nothing more: `generation` is what release() moves.
    let generation = 0;
    const sleepers = new Set();
    // `deps.sleep` is a test seam (the waits are recorded, not taken). Either way a wait is one release() can end - a build that is told to stop must not go on to send a write after a pause it was woken from.
    function pause(ms) {
      return new Promise((resolve) => {
        let timer;
        const wake = () => { ambient.clearTimer(timer); sleepers.delete(wake); resolve(); };
        sleepers.add(wake);
        if (deps.sleep) Promise.resolve().then(() => deps.sleep(ms)).then(wake, wake);
        else timer = ambient.setTimer(wake, ms);
      });
    }
    async function pauseFor(ms) {
      if (!(ms > 0)) return;
      const epoch = generation;
      await pause(ms);
      if (closed || epoch !== generation) throw closedError();
    }

    // -- Binding a caller's turn id (see turnRequested above) --
    // The compiler a turn binds. A backend lent an SDK or a compiler (`deps.sdk`, `deps.createSdk`, `deps.typescript`) cannot see which compiler that is, so its owner names it
    // (`deps.turnCompilerIdentity`, text); without a name, a turn id is refused rather than bound to a compiler nobody named.
    function turnCompilerOf(turnId) {
      if (deps.sdk || deps.createSdk || deps.typescript) {
        const named = deps.turnCompilerIdentity;
        if (typeof named !== 'string' || !named.trim()) throw turnUnavailable(turnId, `turn ${turnId} cannot be bound here: this backend was lent its SDK or its compiler, and was not told which compiler that is (turnCompilerIdentity)`);
        return { kind: 'host', value: named };
      }
      try {
        return bundledCompilerIdentity();
      } catch (error) {
        throw turnUnavailable(turnId, `turn ${turnId} cannot be bound here: the vendored compiler's provenance could not be read (${messageOf(error)})`, error);
      }
    }
    // A store call: a failure the store reports as an incomplete record is the store's verdict and passes as it is; any other is "the record could not be reached".
    async function turnStoreCall(turnId, what, call) {
      try {
        return await call();
      } catch (error) {
        if (error && error.code === 'GENPAGE_TURN_STATE_INCOMPLETE') throw error;
        throw turnUnavailable(turnId, `the record of turn ${turnId} could not be ${what} (${messageOf(error)})`, error);
      }
    }
    const turnReused = (turnId, why, boundPageId, saved) => genpageError(`turn ${turnId} is bound to another request \u2014 ${why} \u2014 and a turn id names one intended edit only. ${saved ? 'The turn record was saved, but the page was not changed' : 'Nothing was changed'}. Give the same request again to retry it; a new approved edit gets a new turn id.`, { code: 'GENPAGE_TURN_ID_REUSED', outcome: saved ? 'partial' : 'nothing', turnId, ...(boundPageId ? { boundPageId } : {}) });
    // The caller's request under its turn id, normalized once (the write goes on with `args`, the very values that were hashed), and held to the record its id already has -
    // compared here, before anything is read from the service, by what is known before a read: the operation, the environment, the request and the page it names. What is only
    // known once the page is read (an update's default prompt is made from the page's name) is compared by `bind`, which records the id when it has no record yet. `pageId`:
    // an update's page; a create's explicit one is in `args.pageId`.
    async function turnRequestOf(operation, pageId, args) {
      const turnId = normalizeTurnId(args.turnId);
      if (turnId === undefined) {
        throw genpageError('a turn intent or turn context was given without the turn id it belongs to. Nothing was changed.', { code: 'GENPAGE_TURN_ID_INVALID', outcome: 'nothing' });
      }
      const kept = args.turnIntent === undefined || args.turnIntent === null ? undefined : String(args.turnIntent).toLowerCase();
      if (kept !== undefined && !/^[0-9a-f]{64}$/.test(kept)) {
        throw genpageError(`the turn intent of turn ${turnId} is not one a result gave (a SHA-256 in hex). Nothing was changed.`, { code: 'GENPAGE_ARGUMENT_INVALID', outcome: 'nothing', turnId });
      }
      const vendored = !(deps.sdk || deps.createSdk || deps.typescript);
      let request = normalizeTurnRequest({ operation, environment: env, args, compilerIdentity: turnCompilerOf(turnId) });
      const store = turnBindings;
      if (!store || typeof store.get !== 'function' || typeof store.bind !== 'function') {
        throw turnUnavailable(turnId, `turn ${turnId} cannot be held to one request here: no turn record store was given, and a turn id that is not recorded before the send could later carry another edit`);
      }
      const read = await turnStoreCall(turnId, 'read', () => store.get(turnId));
      // Only null is "no record" (the store contract, host/page-turn-store.js); anything else - undefined included - is a record, and is held to be a complete one.
      const held = read === null ? null : validateTurnRecord(read, turnId);
      const wanted = operation === 'update' ? pageId : request.explicitPageId && request.explicitPageId.toLowerCase();
      // A record of this request bound under a compiler this build no longer is - the retired v1 SDK, or an earlier build of the vendored core - is refused with
      // the advice to look first, never as "another request" whose advice is to retry, or goes on under its own request (compiler-identity.js boundUnderOtherCompiler).
      const underOtherCompiler = (record, requestSha256, retired) => (vendored ? boundUnderOtherCompiler(record, { requestSha256, operation: request.operation,
        environmentFingerprint: request.environmentFingerprint, wanted, input: { operation, environment: env, args }, retired }) : null);
      if (held) {
        request = underOtherCompiler(held, request.requestSha256, retiredCompilerRecord) || request;
        const why = held.operation !== request.operation ? `it was bound to a page ${held.operation}, and this is a page ${request.operation}`
          : held.environmentFingerprint !== request.environmentFingerprint ? 'it was bound in another environment'
            : held.requestSha256 !== request.requestSha256 ? 'it was bound to other content, binding mode, messages, publication, receipt, compiler or effects'
              : wanted !== undefined && held.pageId !== wanted ? `it was bound to page ${held.pageId}` : '';
        if (why) throw turnReused(turnId, why, held.pageId);
      }
      // Record the id for `boundPageId` (or check the record it has) once the turn's messages are known: `turn` is what the SDK is handed ({ prompt, agentMessage? }). `saved`: this call's bind made the record, which only the store this plugin makes can tell (createdByBind; finding one, or calling bind, is no proof - a racing run of the same request writes the same bytes), so a kept intent refused after it is partial: the turn is now bound to this request. A caller's own store is called with the contract's two arguments only and keeps the refusal at nothing.
      const bind = async (boundPageId, turn) => {
        const effectiveInputsSha256 = hashEffectiveInputs({ turn, context: request.context });
        let mine = makeTurnRecord({ turnId, operation: request.operation, environmentFingerprint: request.environmentFingerprint, pageId: boundPageId, requestSha256: request.requestSha256, effectiveInputsSha256 });
        let final = held, saved = false;
        if (!final) {
          const won = await turnStoreCall(turnId, 'written', () => store.bind(turnId, mine));
          final = validateTurnRecord(won, turnId), saved = createdByBind(store, won);
          // Another run won the bind under an earlier build of the SDK core: held to that build's alias as a held record is, before anything is sent.
          const prior = underOtherCompiler(final, mine.requestSha256, null);
          if (prior) mine = makeTurnRecord({ turnId, operation: prior.operation, environmentFingerprint: prior.environmentFingerprint, pageId: boundPageId, requestSha256: prior.requestSha256, effectiveInputsSha256 });
        }
        const why = turnDifference(final, mine);
        // A create racing another run of the same request under the same id, with no page of its own to name, takes the page the record that won names: it is the same request,
        // and that page is where it was (or will be) sent. Anything else that differs is another request.
        const samePageless = operation === 'create' && wanted === undefined && final.operation === mine.operation && final.environmentFingerprint === mine.environmentFingerprint
          && final.requestSha256 === mine.requestSha256 && final.effectiveInputsSha256 === mine.effectiveInputsSha256;
        if (why && !samePageless) throw turnReused(turnId, why, final.pageId);
        if (kept !== undefined && kept !== final.intentSha256) throw turnReused(turnId, 'the turn intent given with it is that of another request', final.pageId, saved && !why);
        return { pageId: final.pageId, turn: { id: turnId, intent: final.intentSha256, formatVersion: final.formatVersion } };
      };
      return { turnId, held, bind, request, args: thawedTurnArgs(request.args) };
    }
    // An update a create continues under its own turn (TURN_CONTINUATION): bound by the create already, and held to what the create bound - the same turn, page, content,
    // binding mode and publication - rather than bound again.
    function continuedTurnOf(pageId, args, token) {
      const turnId = normalizeTurnId(args.turnId);
      if (!continuations.has(token) || turnId !== token.turnId || pageId !== token.pageId) {
        throw genpageError('this update names a turn continuation it was not handed by a create. Nothing was changed.', { code: 'GENPAGE_ARGUMENT_INVALID', outcome: 'nothing' });
      }
      const request = normalizeTurnRequest({ operation: 'update', environment: env, args: { ...args, turnContext: undefined }, compilerIdentity: turnCompilerOf(turnId) });
      if (request.contentSha256 !== token.contentSha256 || request.request.bindingMode !== token.bindingMode || request.request.publication !== token.publication) {
        throw genpageError(`turn ${turnId} continued from a create asks for other content than the create bound. Nothing was changed.`, { code: 'GENPAGE_TURN_ID_REUSED', outcome: 'nothing', turnId });
      }
      return { turnId, held: null, bind: async () => ({ pageId, turn: token.out }), request, args: thawedTurnArgs(request.args) };
    }
    // The normalized arguments as the write takes them. The binding lists were deep-copied and frozen for the hash; the write is handed copies of those copies, so nothing the SDK
    // does with a list it is given can reach what was bound, and nothing the caller does with its own objects can reach what is sent.
    function thawedTurnArgs(args) {
      const out = { ...args };
      for (const key of ['connectorBindings', 'actionBindings', 'dataSources']) if (Array.isArray(out[key])) out[key] = ambient.cloneStructured(out[key]);
      return out;
    }
    // The arguments that make the update a create hands its page to the same turn (see continuedTurnOf).
    const continuedTurnArgs = (turnReq, pageId, out) => ({
      turnId: turnReq.turnId,
      specBindings: turnReq.request.specBindings,
      [TURN_CONTINUATION]: continuationOf({ turnId: turnReq.turnId, pageId, contentSha256: turnReq.request.contentSha256, bindingMode: turnReq.request.request.bindingMode, publication: turnReq.request.request.publication, out }),
    });

    // The SDK, made on first use. `languageCode` only matters to an app edit (a sitemap title is written in it) and is the SDK's
    // construction-time option, so one SDK per language.
    async function getSdk(languageCode) {
      if (closed) throw closedError();
      if (deps.sdk) return deps.sdk;
      const key = languageCode || 'default';
      if (!byLanguage.has(key)) {
        byLanguage.set(key, (async () => {
          const create = deps.createSdk || (async (options) => {
            const { createMakerSdk, createNodeWorkspaceStorage, SdkError } = modules.makerSdk();
            const { createAzHttpClient } = modules.httpClient();
            // The folder is made through the plugin's one maker of them (host/temp-workspace.js): it goes in the plugin's own temp folder with a record of whose it is,
            // so a run that is killed - and cannot remove it, here, in dispose() - has it removed by the next run (the folder holds the source of every page this run reads).
            const dir = makeTempWorkspace('genpage-', { mkdtempSync: deps.mkdtempSync });
            // The SDK reaches the disk only through its storage, so closing this one (dispose) is closing the workspace: a read or an
            // initialization that is still running when the folder is removed can neither write into it nor put it back.
            const guard = guardWorkspaceStorage((deps.createStorage || createNodeWorkspaceStorage)(dir), closedError);
            // Recorded before the SDK exists, so a failure to make it still leaves dispose() the folder to remove.
            const record = { dir, guard };
            made.push(record);
            const sdk = createMakerSdk({
              workspaceStorage: guard.storage,
              instanceUrl: env,
              // The SDK's transport, limited for a page edit of an app (see appScope above and `pushApp`), and watched, so a refused page write's Retry-After reaches this backend, and so does what a change set
              // refused as a whole proved (watchThrottles): the SDK's error for either carries no headers and no part. The watch is the inner layer, next to the transport, so what it hears is what the service
              // answered: a post the limit answers itself (an AddAppComponents left with nothing to add) never reached the service.
              // `deps.publicationBarrier` (host/managed-standalone-fence.js): the managed debt of the app's workspace, checked at every publish request this transport sends, as a build's is.
              // `deps.request`: the socket the client sends on, which an entry script composes (host/node-transport.js); absent, the client's own default. `deps.getToken`: the caller's signer (an operation's own tokens); absent, the client's own sign-in.
              httpClient: appScope.wrap(watchThrottles(deps.httpClient || (deps.createHttpClient || createAzHttpClient)(env, { throttle: deps.throttle, ...(deps.publicationBarrier ? { request: deps.publicationBarrier.gateRequest(deps.request) } : deps.request ? { request: deps.request } : {}), ...(deps.getToken ? { getToken: deps.getToken } : {}) }), (ms) => { asked = Math.max(asked, ms); }, deps.now, (found) => { refusal = found; })),
              // A page's file downloads overlap (four at a time): a read of a page is its rows' bytes, one request each.
              readConcurrency: 4,
              ...(options.languageCode ? { languageCode: options.languageCode } : {}),
              // A caller's compiler (`deps.typescript`, in the SDK's shape: engine/features/pages/typescript-provider.js), the one it prepared the page with (engine/features/pages/prepare-genpage.js), behind the
              // same nesting guard the vendored one is given (host/maker-sdk.js): the SDK would otherwise be handed it bare, and a page nested too deeply would surface as a
              // RangeError. Given none, host/maker-sdk.js gives the vendored compiler, as before.
              ...(deps.typescript ? { typescript: () => guardPageNesting(resolveTypescriptProvider(deps.typescript), (code, message) => new SdkError(code, message)) } : {}),
              ...(deps.hostHash !== undefined ? { hostHash: deps.hostHash } : {}), // a caller's opt-in to a host digest for the baselines this SDK stores (transport/sdk-facade.js `hostHash`, which refuses all but the hash port; the same bytes either way): only an apply's page backend opts in (host/engine-build-parts.js `genpage`)
            });
            // Ended when its workspace is retired (retire, below; engine/transport/sdk-lifetime.js).
            record.sdk = sdk;
            madeHere.add(sdk);
            await sdk.initWorkspace();
            return sdk;
          });
          return create({ languageCode });
        })());
      }
      try {
        return await byLanguage.get(key);
      } catch (error) {
        byLanguage.delete(key);
        throw error;
      }
    }

    // The page as the server holds it now (readServerPage, engine/read/genpage-view.js): { kind: 'present', page } | { kind: 'absent' } | { kind: 'unreadable', error }.
    const readServer = readServerPage;

    // A workspace's own copy of a page - its file and the version it was read at - dropped, so that a page staged next under the id is sent as a new page and not as a change to
    // the copy. Local only: nothing is sent. A lent SDK that cannot list or drop its copies has none this backend made.
    async function dropLocalCopy(sdk, id) {
      if (typeof familiesOf(sdk).session.listArtifacts !== 'function' || typeof sdk.deleteArtifact !== 'function') return;
      const local = await familiesOf(sdk).session.listArtifacts('genPage');
      if ((local || []).some((a) => a && String(a.id).toLowerCase() === id)) await sdk.deleteArtifact('genPage', id);
    }

    // `readServer`'s answer as the page or the typed error a caller reads, for the operations that cannot go on without it: `GENPAGE_NOT_FOUND` / `GENPAGE_UNREADABLE` (presentServerPage).
    // Not `async`: it hands on presentServerPage's own promise, so a page read settles on the same promise turn it did before the read
    // moved to engine/read (an `async` wrapper returning a promise adds turns, which reorders a run's concurrent reads).
    function presentPage(sdk, id) {
      const declinedBefore = declinedCount();
      // A throttle the budget had no room to wait for is the service's to say, and a later run may find it ready: it is not the final "this page cannot be read".
      return presentServerPage(sdk, id, (message, error) => (isThrottle(error) && declinedCount() > declinedBefore
        ? refusedReadError(message, error, {})
        : genpageError(message, { code: 'GENPAGE_UNREADABLE', cause: error })));
    }

    // One push, its answer sorted by what it says about the page. The SDK REPORTS some failures instead of throwing them
    // (`saved: false` with an `error`): an id that already exists, and a version conflict.
    //   { saved: true, result }
    //   { saved: false, outcome: 'nothing' | 'unknown' | 'exists' | 'conflict', error, asked, throttled?, refusedWith?, final?, zeroWrite? }
    // `asked` is the wait, in milliseconds, that the answer to this push asked for in its `Retry-After` (watchThrottles; 0 when it asked for none). `throttled` is there when a 'nothing' was the service's throttle (HTTP 429).
    // `refusedWith` is there when the answer was a change set the service refused AS A WHOLE and the parts of its answer prove which status (see provenRefusal).
    // A create whose ids already exist - an earlier request that carried them landed - comes back one of two ways, and neither is ever "nothing was
    // written": the SDK reports the service's 412 as `ARTIFACT_ALREADY_EXISTS` ('exists'), and a change set the service rolled back for it is an answer the
    // SDK cannot account for (a CONNECTION_ERROR with status 200, "cannot be confirmed": 'unknown'). Both end in a read of the id.
    // `final` and `zeroWrite` come only from an SDK that answers typed outcomes (engine/features/pages/typed-push.js says what each means).
    async function pushOnce(sdk, id) {
      asked = 0;
      refusal = null;
      // What the answer to THIS push proved, when the SDK could not account for it. A change set the service refuses as a whole is answered HTTP 200 with the one part that failed, which the SDK reports as a ConnectionError of
      // status 200 on the `$batch` ("cannot be confirmed": one result for N operations) - so by its status that error is an unknown outcome, like any answer the SDK cannot read. The parts say more: when watchThrottles read every
      // part of this push's `$batch` answer, and every part was the same 400, 403, 404 or 429, the change set was refused - nothing in it committed (it is atomic) - and for a 429 it is a throttle, waited out like any other.
      // The error must be that answer's: the SDK's own ConnectionError, of the status that answer had, at the `$batch` url (a second request of the push, or any other error, is not the proof's). Anything the parts do not
      // prove stays what writeOutcome says.
      const provenRefusal = (error) => {
        if (!refusal || !isSdkError(error) || error.code !== 'CONNECTION_ERROR') return 0;
        return error.statusCode === refusal.outer && /\/\$batch$/.test(String(error.url)) && /\/\$batch$/.test(String(refusal.url)) ? refusal.status : 0;
      };
      // `asked` and the proof are read as the push ends, before anything else can answer.
      const unsaved = (outcome, error) => {
        const proven = provenRefusal(error);
        const settled = proven ? 'nothing' : outcome;
        return { saved: false, outcome: settled, error, asked, ...(proven ? { refusedWith: proven } : {}), ...(settled === 'nothing' && (proven === 429 || isThrottle(error)) ? { throttled: true } : {}) };
      };
      let result;
      try {
        result = await sdk.pushArtifact('genPage', id);
      } catch (thrown) {
        const started = refusedToStart(thrown, asked); const error = nestingRefusalOf(started);
        if (typedPushMark(started) === 'final') return { ...unsaved('unknown', error), final: true };
        return unsaved(writeOutcome(error), error);
      }
      if (result && result.saved === true) return { saved: true, result };
      const error = nestingRefusalOf(result && result.error);
      const mark = typedPushMark(result);
      if (mark === 'final') return { ...unsaved('unknown', error), final: true };
      if (error && error.code === 'ARTIFACT_ALREADY_EXISTS') return unsaved('exists', error);
      if (error && error.code === 'VERSION_CONFLICT') return { ...unsaved('conflict', error), ...(mark === 'zeroWrite' ? { zeroWrite: true } : {}) };
      return unsaved(error ? writeOutcome(error) : 'unknown', error || new Error('the SDK did not report the page as saved'));
    }

    // A first send the service REFUSED with a throttle (HTTP 429) - as a whole request, or as the one failing part of a change set it answered with HTTP 200 - waited out and sent again - at most THROTTLE_RESENDS times, six sends in
    // all - and the answer of the last one. The wait is the HTTP client's schedule for every other throttled request (throttleBackoffMs), or what the answer's Retry-After asks when that is longer, WHOLE (watchThrottles): what
    // fits is the budget's to say. Every wait comes out of the run's throttle budget (engine/transport/throttle-budget.js), the same one the build's own waits and the HTTP client's come out of; the wait that does not fit is not taken, nothing more is sent, and the
    // answer comes back marked `stopped` for the caller to say so. Why a send that follows a 429 is safe, and why it is made here and not by the HTTP client re-sending the request (as it does for a conditional delete):
    //  - A 429 is the service declining to START the request: the change set is atomic, so nothing in it committed. The page is as unsent as it was.
    //  - And even a request that had been processed could not write a page twice. A create's ids - the page's, and those of its rows - are minted before the first send, so a second send meets the first and is rolled back whole (the
    //    property the resend after an unknown outcome rests on, too). An update's turn carries an identity from which the SDK derives the ids of its messages, so a second send addresses the same two rows and collides the same way.
    //  - The SDK compares the version tokens of the page's rows with the ones this operation read, on EVERY push: an update sent again after the wait is refused (`VERSION_CONFLICT`, reported by value and judged by the caller as any
    //    first send's) when anyone changed the page meanwhile, and is never sent over what they saved. The update's writes carry `If-Match: *`, so a request replayed by the HTTP client after the wait would skip that check -
    //    which is why that client leaves a page's change set to this backend (sdk-http-client.js, `isConditionalDeleteBatch`).
    //  - It is bounded (the sends, and each wait), and cut short by dispose() (pauseFor).
    // A refusal that is not a throttle, and a send that got no usable answer, are not waited out: they are settled as they always were by the caller.
    async function pushThroughThrottle(sdk, id, first, waited, budget, who) {
      let pushed = first;
      for (let resend = 0; !pushed.saved && pushed.throttled && resend < THROTTLE_RESENDS; resend += 1) {
        const { throttleBackoffMs } = modules.httpClient();
        const wait = Math.max(throttleBackoffMs(resend, random), pushed.asked);
        if (!budget.fits(wait)) return { ...pushed, stopped: { askedMs: pushed.asked, waitMs: wait } };
        budget.spend(wait);
        budget.announce(`${who}: the service throttled the write (HTTP 429); waiting ${Math.ceil(wait / 1000)} s before sending it again (${spentNote(budget)})`, wait);
        await pauseFor(wait);
        waited.push(wait);
        pushed = await pushOnce(sdk, id);
      }
      return pushed;
    }
    // The wait before the read that settles an unknown outcome, when the answer that left it unknown (a gateway's 503) asked to wait: a request still on its way has had that time to land. It is a wait the service asked for, so it
    // is counted - at most the client's own cap of a minute (the longest it ever was), and at most what is left of the budget - and it never stops the write: the page is read for, and settled, either way.
    async function pauseForRead(askedMs, budget, who) {
      const { RETRY_AFTER_CAP_MS } = modules.httpClient();
      const wait = Math.min(askedMs, RETRY_AFTER_CAP_MS, budget.remainingMs());
      if (!(wait > 0)) return;
      budget.spend(wait);
      budget.announce(`${who}: the service asked to wait ${Math.ceil(wait / 1000)} s before the page is read to see whether the write landed; waiting (${spentNote(budget)})`, wait);
      await pauseFor(wait);
    }
    // What the error of a throttle that outlasted the sends - or that did not fit the budget - carries on top of what every page-write error does: the status, so the build reads the throttle from the error itself (a refusal
    // proven by the parts of an HTTP 200 has no 429 anywhere else), and what the last answer asked, for the layer that runs the build again (throttleAskOf).
    const throttledProps = (pushed, failure) => ({ ...failure, statusCode: 429, ...(pushed.asked > 0 ? { retryAfterMs: pushed.asked, retryNotBefore: clock() + pushed.asked } : {}) });
    // The words an error of a page write uses for a failed send: the SDK's own, and - when the parts of the answer proved a refusal of the whole change set - what they proved, which the SDK's error ("cannot be confirmed") does not say.
    const refusalWords = (pushed) => (pushed.refusedWith
      ? `the service refused the change set with HTTP ${pushed.refusedWith} (inside its HTTP 200 answer: ${messageOf(pushed.error)})`
      : messageOf(pushed.error));
    // What an operation says of a write that was throttled and then taken: why it was slow, and that the page was written once. `waited` is what pushThroughThrottle recorded.
    const throttleNote = (what, waited) => `the service throttled the write of ${what} (HTTP 429) ${waited.length === 1 ? 'once' : `${waited.length} times`}: a refused request writes nothing, so it was sent again after waiting ${waited.map((ms) => `${Math.round(ms / 100) / 10} s`).join(', ')}, and written once`;
    // The budget an operation spends its waits from: the run's, which the build hands to every page write (`args.throttle`); else the one the backend was handed (`deps.throttle`: the upload script's, which hands it to its backend because it is a
    // run of one write, and which the backend's own HTTP client draws from as well); else - for a caller that has none - one of its own for this write.
    const budgetOf = (args) => (args && args.throttle && typeof args.throttle.fits === 'function' ? args.throttle : deps.throttle && typeof deps.throttle.fits === 'function' ? deps.throttle : makeThrottleBudget({ warn: deps.warn }));

    // The waits the HTTP client has refused for want of room in a budget (`declined`, engine/transport/throttle-budget.js), counted over the budgets this backend draws on: the one a call was handed and the backend's own, which the client it makes draws from. A read the
    // client hands back as a throttle (HTTP 429) is the BUDGET's refusal when this count grew while it was read - the SDK's error says nothing of that, nor of what the service asked - so a caller takes the count before the read and compares after.
    const budgetsOf = (args) => [...new Set([args && args.throttle, deps.throttle].filter((b) => b && typeof b.declined === 'function'))];
    const declinedCount = (args) => budgetsOf(args).reduce((total, b) => total + b.declined().count, 0);
    // The error of a read before a write that the budget refused to wait for. It is the throttle's own (`throttledError`): not `transient: false`, because nothing was changed and the service's load is not the page's, and it carries what the service
    // asked - which the SDK's error does not - so that the build's retry loop stops with the budget's halt (build-model-app.js). The code and the fields are those the same read gives when it fails for another reason.
    const refusedReadError = (message, cause, props, args) => {
      const askedMs = Math.max(0, ...budgetsOf(args).map((b) => b.declined().askedMs));
      return throttledError(message, { code: 'GENPAGE_UNREADABLE', cause, ...props, statusCode: 429, ...(askedMs > 0 ? { retryAfterMs: askedMs, retryNotBefore: clock() + askedMs } : {}) });
    };

    // Keep the failure as a non-enumerable cause. A contradictory answer leaves publication owed, not refused.
    // `through` can send in place of this session, or wrap its publish to give the maker notice.
    async function publish(sdk, type, id, options, through) {
      try {
        const outcome = await (through ? through(() => sdk.publishArtifact(type, id, options)) : sdk.publishArtifact(type, id, options));
        const state = (outcome && outcome.publish) || {};
        const proved = state.kind === 'verified' || state.kind === 'submitted' || require('../../managed/publish-answer.js').publishAnswerProvesPublication(outcome);
        const owed = state.kind === 'unknown' || state.error?.code === 'publish-owed';
        return withCause({ kind: proved ? state.kind : 'failed', detail: state.reason || (state.error && messageOf(state.error)) || (proved || state.kind === 'failed' ? '' : 'its answer does not say whether it was published'), ...(owed ? { code: 'publish-owed' } : {}) }, state.error);
      } catch (error) {
        return withCause({ kind: 'failed', detail: messageOf(error) }, error);
      }
    }

    const ALREADY_LIVE = 'the published copy, read first, is what the page holds';
    const alreadyLive = async (sdk, id, page) => finishingPage().publishedAlready(await finishingPage().publishedCopy(() => readPublishedPage(sdk, id, { runtime: true }), id), page, sha256Of);
    const label = (name, id) => (name ? `"${name}" (${id})` : String(id));
    // The hash of the compiled output the page's DRAFT holds right now - read just BEFORE the publish, so it is what the publish copies - for a caller that asked (`runtimeEvidence: true`) because it keeps a record of what it
    // published and certifies the RUNTIME in it (host/page-publish-records.js; `publishedDiffers` compares the published copy with it). It is evidence and nothing more: a read that fails, or a page with no compiled row, answers
    // `undefined`, and the caller then has nothing to certify with.
    async function runtimeEvidenceOf(sdk, id, args) {
      if (!args || args.runtimeEvidence !== true) return undefined;
      try {
        return (await compiledOutputSha256(sdk, id, { unpublished: true })) || undefined;
      } catch {
        return undefined;
      }
    }
    // The warnings a finished write carries: the SDK's own, and what a publish that could not be proven says.
    const warningsOf = (pushed, published, who) => [
      ...((pushed && pushed.result && pushed.result.warnings) || []),
      ...(published.kind === 'unverifiable' ? [`${who} was saved and published, but the published copy could not be read back to confirm it (${published.detail}) \u2014 treat it as live only once it is seen to be`] : []),
    ];

    const api = {
      // Every page of the environment - drafts included, and with the name the page's own row holds (which, for a page an earlier
      // release created, has pac's `\"` in it: unescapePacName). One SDK list (paged); a listing that cannot be read is `ok: false`,
      // never an empty environment - a caller that decides between creating a page and reusing one stops on it.
      // `ids` are lower-cased, for case-insensitive set membership.
      // Not `async`, as presentPage: the moved read's own promise, on the turn it settled on before.
      enumerateEnv() {
        return enumerateGenPages(() => getSdk());
      },

      // The pages the navigation of an app names. `name` is the navigation TITLE, not the page's own name (a rename of the page
      // leaves the title as it was), so a listed name is never evidence of what the page is called.
      // `includeUnpublished` reads the app's SAVED navigation (what the designer holds, the latest the maker made); without it the
      // PUBLISHED one (appmodule -> sitemap, as the build and verify read it). An app that was never published has no published
      // navigation, and says so rather than answering as if it were empty. `languageCode` is the language the titles are read in: the SDK gives an entry its title in ONE language (its own default, 1033, when told nothing) and none for an entry titled only in another, so a caller that compares titles names the base language.
      async enumeratePages(appId, options = {}) {
        if (!GUID_RE.test(String(appId || ''))) return { ok: false, pages: [], error: `'${appId}' is not an app id` };
        try {
          const sdk = await getSdk(options && options.languageCode);
          let pages;
          if (options && options.includeUnpublished === true) {
            pages = genPagesOfSiteMap((await familiesOf(sdk).session.fetchArtifact('app', appId, { overwrite: true })).siteMap);
          } else {
            const published = await publishedNavigationOf(sdk, appId);
            if (!published.ok) return { ok: false, pages: [], error: published.error };
            pages = published.pages;
          }
          return { ok: true, pages, empty: pages.length === 0 };
        } catch (error) {
          return { ok: false, pages: [], error: `could not read the navigation of app ${appId}: ${messageOf(error)}`, ...codeOf(error) };
        }
      },

      // One page as the SDK projects it: { id, name, source, dataSources, model, firstPrompt, firstAgentMessage, conversation,
      // connectorBindings, actionBindings, bag }. It throws - with a `code` - for a page that is not there (`GENPAGE_NOT_FOUND`),
      // one that cannot be read (`GENPAGE_UNREADABLE`), and one the SDK cannot project semantically (`GENPAGE_NO_SOURCE`): a page
      // whose rows are not laid out as the maker lays them out is held as raw files, with no `source`, and is reported - never
      // answered as a page with an empty source, which a caller would check, compare and overwrite as if it were one.
      read(pageId) { return readGenPage(pageId, () => getSdk(), presentPage); },
      // Whether the published copy of `page`, as `read` answers it, is what it holds, the compiled output included. It throws when that copy cannot be read (finishing-page.js cannotTell).
      async isLive(page) { return alreadyLive(await getSdk(), String(page.id).toLowerCase(), page); },

      // CREATE: mint the page's id here, write it as one atomic change set, publish it, and prove the published copy.
      //   args: { name, source, dataSources, model, prompt, agentMessage, connectorBindings, actionBindings, pageId, sentBefore, caller, beforeSend, runtimeEvidence, throttle }
      //   `throttle` is the budget the waits of a throttled write are spent from (engine/transport/throttle-budget.js): the run's, which the build hands every page write, so what the service asked is waited for once for the whole run; a caller
      //   that gives none (the upload script) gets one of its own for this write. A wait that does not fit it stops the write: nothing more is sent, and the error says what the service asked.
      //   `runtimeEvidence: true` makes the result carry `runtimeSha256`, the hash of the compiled output the draft held when the page was published (read just before the publish), for a caller that records what it published
      //   and wants the record to certify the runtime that was published and not only its source (`publishedDiffers`'s `expected`). Without it nothing more is read.
      //   `source` is the text the caller checked (sourceText turns the bytes of a file into it, once); bytes given here are decoded the
      //   same way, a string is used exactly as it is.
      //   `pageId` is an id to create the page under instead of a new one - a caller RESUMING a create that did not finish passes the id it
      //   minted then, and the creates it sent under it as `sentBefore`: [{ name, sourceSha256 }], the name and the SHA-256 of the source of each.
      //   A create given an id is a resumed one, and a request an earlier call sent under that id, whose outcome it never learned, is OPEN from the start
      //   (below): it can reach the service after anything this call reads or is told, so nothing this call's own send answers settles it.
      //   `beforeSend(pageId, { name, sourceSha256 })` is awaited after the id is known and before anything is sent: a caller that has to
      //   remember the id in case this call never answers records it there, with what is being sent under it. If it throws, nothing was sent.
      // The id is minted BEFORE anything is sent, so what the write did can always be found out by reading it:
      //   saved                       -> publish
      //   a known failure             -> reported with the SDK's own code and message, and not sent again: the SDK refused it before
      //                                  writing, or the server answered the change set with a 4xx (atomic: nothing was written). It is
      //                                  a known failure of the page only while no earlier send is still open.
      //   a throttle (HTTP 429)       -> the service declined to start the request, so nothing was written; with no earlier send open it is waited out - the HTTP
      //                                  client's schedule, or what the answer's Retry-After asks - and sent again under the same id, six sends in all
      //                                  (pushThroughThrottle says why that is safe). One that outlasts them is reported as nothing written and, alone among
      //                                  the errors a page write raises, is not marked `transient: false`: the build may run again.
      //   an UNKNOWN outcome          -> read the id. Present: it landed (see "a page found" below). Absent: nothing was written YET, so the
      //                                  create is sent ONCE more under the SAME id: a first send that lands late collides on the id
      //                                  - no second page can exist - and that collision, like a second unknown, is settled by reading
      //                                  the id again.
      // A send that got no usable answer may still reach the service after anything this call has read or been told, so it is kept open:
      // every later failure - a second unknown, a refused resend, a read that finds nothing - ends as `outcome: 'unknown'` with the page's
      // id, never as "nothing was written", because that is only known when no send is open. A resumed create has an open send before it sends
      // anything, so even a refusal before its send (a page that does not compile) is `unknown`, with the id.
      // A page found under the id is THIS create's or an earlier one's only if it holds what one of the creates under that id sent - its name and its
      // source (holdsWhatWasSent). Any other page is not ours - it was named or written by someone else after the id was known, or edited since - and is
      // neither adopted nor published (`GENPAGE_CREATE_DIVERGED`). One that is ours may still hold less than THIS create asks for: an earlier create under
      // the same id sent another model, other data sources or bindings. It is then brought to what this create asks for through the ordinary update, which
      // publishes it - never published as it is, and never reported as if this create's content had been stored when it had not. (A prompt is
      // provenance, not content: an update records one only when it changes the page, so a page that differs from this create in nothing but its first
      // prompt is adopted with a warning that says so.)
      // A page that was written but not published is NOT an error here: `publish.kind === 'failed'` says so, and the page's id is in
      // the result, because the caller must still record that the page exists.
      async create(args = {}) {
        // A caller's turn id: the request is normalized and held to the id's record before anything else (turnRequestOf), and the create goes on with the normalized values.
        const { compiledSent } = args; // the hash of the compiled output an earlier run of this create sent, from the caller's record of it: evidence, taken here because it is no part of the turn's request
        const turnReq = turnRequested(args) ? await turnRequestOf('create', undefined, args) : null;
        if (turnReq) args = turnReq.args;
        const name = args.name === undefined || args.name === null || !String(args.name).trim() ? 'Generative page' : String(args.name);
        const source = sourceText(args.source);
        const dataSources = dataSourcesOf(args.dataSources) || [];
        const connectorBindings = bindingOf(args.connectorBindings, 'connectorBindings');
        const actionBindings = bindingOf(args.actionBindings, 'actionBindings');
        const draft = draftOf(args);
        const turn = { ...turnOf(args, name), ...(turnReq ? { id: turnReq.turnId } : {}) };
        let given = args.pageId === undefined || args.pageId === null ? undefined : String(args.pageId);
        if (given !== undefined && !GUID_RE.test(given)) throw genpageError(`'${given}' is not a page id`, { code: 'GENPAGE_ID_INVALID', outcome: 'nothing' });
        // A turn id already recorded names the page its create was sent under: a retry that lost the first answer - and with it the id that was made for it - resumes THAT
        // create (it reads the page before sending again) instead of making a second page under a new id. The id is bound before the SDK is made, so a create whose record
        // is written and whose SDK then fails is resumed the same way: by reading the page first.
        let turnOut = {};
        let id;
        if (turnReq) {
          if (turnReq.held) given = turnReq.held.pageId;
          id = (given === undefined ? String(newId()) : given).toLowerCase();
          const bound = await turnReq.bind(id, turn);
          if (bound.pageId !== id) given = id = bound.pageId;
          turnOut = { turn: bound.turn };
        }
        const sdk = await getSdk();
        if (!turnReq) id = (given === undefined ? String(newId()) : given).toLowerCase();
        const who = JSON.stringify(name);
        const model = args.model ? String(args.model) : undefined;
        // What is sent under the id, by which a page found there is recognised (holdsWhatWasSent): this create's, and those of the creates an earlier call sent under it. An earlier create the SDK answered FINAL (`final: true`, page-ownership-records.js recordPageVerdict: not known whether it was applied, or saved and not recorded) is never sent again by whoever resumes it - only reading the page back and reviewing it settles that (a build that finds the page holding what was sent adopts it before it gets here).
        const sentNow = { name, sourceSha256: sha256Of(source) };
        const sent = [sentNow, ...(given !== undefined && Array.isArray(args.sentBefore) ? args.sentBefore : [])]; if (given !== undefined && sent.some((s) => s && s.final === true)) throw genpageError(`generative page ${who}: a create an earlier build sent under id ${id} ended with an outcome the SDK will not send again, so nothing was sent this time and nothing was published. Read page ${id} back from the environment and reconcile it; once it is reviewed, remove the pending record of that create and build again.`, { code: 'GENPAGE_CREATE_FINAL', outcome: 'unknown', pageId: id });
        // The content this create asks for, in the shape an update plans against - and as one hash, for the caller that keeps what it published (contentFingerprint).
        const fields = { source, name, dataSources, model, connectorBindings, actionBindings };
        const fingerprint = fingerprintOf(fields);
        // The errors of the sends whose outcome is not known (see the comment above). A resumed create starts with one: the earlier call's.
        const open = given === undefined ? [] : [genpageError(`a create an earlier build sent under id ${id}, whose outcome was never learned`)];
        // A refusal BEFORE this call sent anything. For a new create that is the whole story - nothing was written. For a resumed one an earlier call's request may still
        // land, so it is not known that nothing was written, and the error says where to look.
        const notSent = (error) => (given === undefined
          ? genpageError(`generative page ${who} was not created (nothing was written): ${messageOf(error)}`, { code: error && error.code, cause: error, outcome: 'nothing' })
          : genpageError(`generative page ${who} was not sent this time (${messageOf(error)}), but a create an earlier build sent under id ${id} was never accounted for and can still land, so whether page ${id} exists is not known. Look for page ${id} before creating it again.`, { code: error && error.code, cause: error, outcome: 'unknown', pageId: id }));
        // A page found under the id, after a send (the loop below) or, under a turn, before anything was staged (below). Answers the result when the page was brought to this create
        // by an update, and nothing when the page holds what this create asks for and goes on to be published as it is. `said`: what the open sends said, for a warning.
        // The caller's gate before anything is sent (`beforeSend` above): awaited once per create, and a throw stops the create with nothing sent by this call.
        const gate = async () => {
          if (typeof args.beforeSend !== 'function') return;
          try {
            await args.beforeSend(id, { ...sentNow });
          } catch (error) {
            throw notSent(error);
          }
        };
        // `gateFirst`: the page was found before this call sent anything (the turn pre-read below), so the caller's gate has not run yet - it runs after the page is known
        // to be ours and before the update or the publish that takes it over.
        const takeOver = async (page, said, warnings, budget, gateFirst) => {
          // A send landed - this create's, or one an earlier build made under the same id - and only its answer was lost. Whose page this is, and whether it holds all of
          // what this create asks for, are decided here, never assumed: an atomic create cannot be partial, so a page that holds neither a name nor a source anyone sent under
          // the id was changed after it was made, or is somebody else's page that came to hold an id nobody else knew.
          if (!holdsWhatWasSent(sent, page)) { // below, `renamed`: the source is this create's and the name alone is not, so the upload says how to keep it or put it back (page-upload-ways.js changedPageWays); `codeChanged`: the page's history holds this very turn, so it is this create's page, whose code someone changed since
            throw genpageError(`generative page ${who} (${id}) exists, but it is not a page any create under this id sent: ${describeDivergence(sent, page)}. It was not adopted, not sent again and not published; read the page before going on.`, { code: 'GENPAGE_CREATE_DIVERGED', outcome: 'unknown', pageId: id, ...(page.source === source ? { renamed: true, differing: ['name'], conflicts: ['name'], sent: { ...finishingPage().contentMarks(fields, sha256Of), runtime: compiledSent || null } } : turnReq && turnReq.held && turnHeldIn(page.conversation, turn) ? { codeChanged: page, sent: { ...finishingPage().contentMarks(fields, sha256Of), runtime: compiledSent || null } } : {}) });
          }
          // A turn binds whether the binding lists are merged into the page's entries or replace them, and that holds here too: an App Spec's lists (spec-merge) are read
          // against the page's entries, so an entry keeps what the spec could not state. Without a turn id, a create plans as it always did.
          const edits = turnReq ? planEdits(fields, page, { specBindings: turnReq.request.specBindings }) : planEdits(fields, page);
          // The page's conversation holds this very turn: the create was applied, so a field that differs is someone's change since, which is not put back (finishing-page.js).
          // The compiled output is held to what the caller recorded. A page this attempt itself made is never met here: the SDK's answer to a send it cannot account for is final.
          const applied = turnReq && turnReq.held && turnHeldIn(page.conversation, turn);
          if (applied || compiledSent) { // the second without a turn too: only a turn that was applied has binding lists of its own to merge
            const own = applied && turnReq.request.specBindings ? { connectorBindings: page.connectorBindings, actionBindings: page.actionBindings } : {};
            const wanted = applied ? { ...fields, ...own, ...Object.fromEntries(edits.map((e) => [e.key, e.value])) } : page;
            warnings.push(...await finishingPage().changedAndNotLive({ sent: { ...finishingPage().contentMarks(wanted, sha256Of), runtime: compiledSent || null } }, page, id, sha256Of, !edits.length && !draft, () => alreadyLive(sdk, id, page)));
          }
          if (gateFirst) await gate();
          if (edits.length) {
            // Ours, but it holds what an earlier create under the id sent (another model, other data sources or bindings, or a name this one does not): brought to what this
            // create asks for by the ordinary update, which reads it again, writes only what differs, records this create's turn, publishes it and proves the publish. Publishing
            // it as it is would put the earlier content live under this create's name.
            // The update is one more write of this run, so it spends THIS create's budget - the run's, or the one this create made for itself when it was given none - and not a new one: a
            // budget the update made would give it five more minutes, and what the run (or this create's own pause before its read) already spent would not be there to refuse a wait that does not fit.
            const differing = edits.map((e) => e.key);
            let updated;
            try {
              updated = await api.update(id, { name, source, dataSources, model, connectorBindings, actionBindings, prompt: args.prompt, agentMessage: args.agentMessage, caller: args.caller, appId: args.appId, sourceFile: args.sourceFile, runtimeEvidence: args.runtimeEvidence, throttle: budget, ...(draft ? { publish: false } : {}), ...(turnReq ? continuedTurnArgs(turnReq, id, turnOut.turn) : {}) });
            } catch (error) {
              // The page exists and is not what this create asks for: whatever the update's own outcome was, this create is not "nothing" - the page is there.
              throw genpageError(`generative page ${who} (${id}) was written by a create under this id, but it holds the ${differing.join(', ')} of an earlier one, and bringing it to what this create asks for failed: ${messageOf(error)}. It was not published as it is.`, { code: error && error.code, cause: error, outcome: 'unknown', pageId: id });
            }
            return {
              pageId: id, name, publish: updated.publish, ...(draft ? { saved: true, pendingPublish: true, draftFingerprint: fingerprint } : { fingerprint }), ...(updated.runtimeSha256 ? { runtimeSha256: updated.runtimeSha256 } : {}), ...turnOut,
              warnings: [...warnings, `${gateFirst ? `page ${who} (${id}) was there already, from an earlier create under this id,` : `the answer to creating page ${who} was lost (${said}), but reading the id it was created under (${id}) showed a page that an earlier create under this id had written,`} differing from this create in ${differing.join(', ')} \u2014 so it was not sent again, and was updated to what this create asks for instead of being published as it was`, ...(updated.warnings || [])],
            };
          }
          if (!gateFirst) warnings.push(`the answer to creating page ${who} was lost (${said}), but reading the id it was created under (${id}) showed that it had been written \u2014 so it was not sent again`);
          const firstPrompt = firstUserMessage(page);
          if (firstPrompt !== undefined && firstPrompt !== turn.prompt) {
            warnings.push(`page ${who} holds what this create asks for, but its first recorded prompt is that of an earlier create under this id: an update records a prompt only when it changes the page, so this create's prompt is not recorded`);
          }
          return null;
        };
        // The end of a create whose page is written: a draft is left unpublished; any other is published and the publish proven. `pushed`: the send that wrote it, when this call made one.
        const finish = async (pushed, warnings) => {
          if (draft) {
            return withHeld({ pageId: id, name, publish: draftPublish(), saved: true, pendingPublish: true, draftFingerprint: fingerprint, ...turnOut, warnings: [...warnings, ...warningsOf(pushed, draftPublish(), `page ${label(name, id)}`)] }, sdk, Boolean(pushed));
          }
          const runtimeSha256 = await runtimeEvidenceOf(sdk, id, args);
          const published = await publish(sdk, 'genPage', id, { verify: true });
          return withHeld({ pageId: id, name, publish: published, fingerprint, ...turnOut, ...(runtimeSha256 ? { runtimeSha256 } : {}), warnings: [...warnings, ...warningsOf(pushed, published, `page ${label(name, id)}`)] }, sdk, Boolean(pushed));
        };
        // Under a turn, a page already under the id is read BEFORE anything is staged. A workspace that knows the page (this backend wrote or read it before) sends a staged create
        // as a change to that page, which succeeds - so nothing would read the page, and the binding lists would replace its entries whatever mode the turn bound. Read first, a
        // page that is there goes on as one found after a lost answer (takeOver: planned in the turn's binding mode, and brought to this create by the update the turn continues
        // in); one that cannot be read is not sent to; one that is not there is staged as new, from a workspace that holds no copy of it (dropLocalCopy). Without a turn id, a
        // create stages and sends as it always did.
        if (turnReq && given !== undefined) {
          const warnings = [];
          const found = await readServer(sdk, id);
          if (found.kind === 'unreadable') {
            throw genpageError(`generative page ${who} was not sent: page ${id} could not be read first (${messageOf(found.error)}), and a create an earlier build sent under that id was never accounted for, so whether page ${id} exists is not known. Look for page ${id} before creating it again.`, { code: 'GENPAGE_UNREADABLE', cause: found.error, outcome: 'unknown', pageId: id });
          }
          if (found.kind === 'present') {
            const done = await takeOver(found.page, messageOf(open[0]), warnings, budgetOf(args), true);
            if (done) return done;
            // Nothing to write: THE RULE (finishing-page.js). This run sent no create, so it lost no answer, and of a page that is live, or saved as the draft it was to be, there is nothing to say.
            if (!draft && await alreadyLive(sdk, id, found.page)) return withHeld({ pageId: id, name, publish: { kind: 'skipped', detail: ALREADY_LIVE }, fingerprint, ...turnOut, warnings }, sdk, false);
            return finish(undefined, draft ? warnings : [...warnings, `page ${who} (${id}) was there already, from an earlier create under this id, and was not live \u2014 so it was not sent again, only published`]);
          }
          try {
            await dropLocalCopy(sdk, id);
          } catch (error) {
            throw notSent(error);
          }
        }
        try {
          await sdk.createArtifact('genPage', {
            id, name, source, dataSources,
            ...(model ? { model } : {}),
            ...(connectorBindings !== undefined ? { connectorBindings } : {}),
            ...(actionBindings !== undefined ? { actionBindings } : {}),
            newTurn: turn,
          });
        } catch (error) {
          throw notSent(error);
        }
        await gate();

        const warnings = [];
        const budget = budgetOf(args);
        let pushed = await pushOnce(sdk, id);
        // A first send the service refused with a throttle wrote nothing, and is waited out and sent again under the same id (pushThroughThrottle). Not when a send is already open - a resumed create: what the refusal says is then
        // about this send alone, and the request an earlier call gave up on can still land, so the refusal is judged below, by reading the page, as it always was.
        const waited = [];
        if (!open.length) pushed = await pushThroughThrottle(sdk, id, pushed, waited, budget, `generative page ${who}`);
        if (waited.length) warnings.push(throttleNote(`generative page ${who}`, waited));
        for (let send = 1; !pushed.saved; send += 1) {
          if (pushed.final) throw finalPushError(pushed.error, `generative page ${who}`, id, 'creating it');
          const refused = pushed.outcome === 'nothing' || pushed.zeroWrite === true;
          // Settled: there has been no other send, and this one is known to have written nothing.
          if (refused && !open.length) {
            const failure = { code: pushed.error && pushed.error.code, cause: pushed.error, outcome: 'nothing' };
            // A throttle that outlasted every wait - or whose next wait did not fit the budget - is the one refusal a run again can change.
            throw pushed.throttled
              ? throttledError(`generative page ${who} was not created (nothing was written): ${pushed.stopped ? waitDoesNotFit(budget, pushed.stopped) : `the service throttled all ${THROTTLE_RESENDS + 1} sends, waiting between them (${refusalWords(pushed)})`}`, throttledProps(pushed, failure))
              : genpageError(`generative page ${who} was not created (nothing was written): ${refusalWords(pushed)}`, failure);
          }
          if (!refused) open.push(pushed.error);
          // What the sends said, for a message: a refused send is named as such, because it says nothing about the ones before it.
          const said = [...open.map(messageOf), ...(refused ? [`a later send was refused: ${messageOf(pushed.error)}`] : [])].join('; ');
          const code = (open[0] && open[0].code) || (pushed.error && pushed.error.code);
          // An answer that asked to wait (a gateway's 503 with a Retry-After) is waited for before the page is read: a request still on its way has had that time to land.
          await pauseForRead(pushed.asked, budget, `generative page ${who}`);
          const found = await readServer(sdk, id);
          if (found.kind === 'unreadable') {
            throw genpageError(`generative page ${who}: the outcome of creating it is unknown (${said}), and reading the page it would have (id ${id}) failed too (${messageOf(found.error)}). It was not sent again. Look for page ${id} before creating it again.`, { code, cause: open[0] || pushed.error, outcome: 'unknown', pageId: id });
          }
          if (found.kind === 'present') {
            const done = await takeOver(found.page, said, warnings, budget);
            if (done) return done;
            break;
          }
          // Absent: nothing has been written yet. A second send is safe under the same id; a third is not offered, and nothing is "known"
          // about a send that is still open.
          if (pushed.outcome === 'exists') {
            throw genpageError(`generative page ${who}: the service answered that page ${id} already exists, but no page ${id} can be read (${said}) \u2014 nothing is known to have been written, but a request that is still in flight can land. Look for a page with that name or id before creating it again.`, { code, cause: open[0] || pushed.error, outcome: 'unknown', pageId: id });
          }
          if (refused) {
            throw genpageError(`generative page ${who}: the outcome of creating it is unknown. A send got no usable answer (${open.map(messageOf).join('; ')}) and the send after it was refused (${messageOf(pushed.error)}), which says nothing about the first: it can still reach the service. No page ${id} can be read yet, and it was not sent again. Look for page ${id}, or a page with that name, before creating it again.`, { code, cause: open[0], outcome: 'unknown', pageId: id });
          }
          if (send >= 2) {
            throw genpageError(`generative page ${who}: creating it was sent twice and neither answer could be used (${said}), and no page ${id} can be read \u2014 nothing is known to have been written, but a request that is still in flight can land. Look for a page with that name or id before creating it again.`, { code, cause: open[0], outcome: 'unknown', pageId: id });
          }
          pushed = await pushOnce(sdk, id);
        }

        return finish(pushed, warnings);
      },

      // UPDATE: read the page, write only what differs from it, record the turn, publish, and prove the published copy.
      //   args: { name, source, dataSources, model, prompt, agentMessage, connectorBindings, actionBindings, specBindings, caller, appId, sourceFile, publishedFingerprint, runtimeEvidence, throttle, finishing } (`runtimeEvidence`, `throttle`: see create)
      //   `specBindings: true` says that the binding lists given are an App Spec's: it states each entry by the properties it can carry, so they are read against the page's entries and an entry keeps what the spec could
      //   not state (planEdits, mergeBindings). Without it a list given is the page's list.
      //   A field the caller leaves out (`undefined`) is left alone - an omitted data-source list, model, name or binding list is the
      //   page's own, not an instruction to clear it; `[]` clears a list. The page's FIRST prompt is kept and the new one is recorded
      //   as a turn of its conversation (pac overwrote the first prompt on every upload).
      //   A page that differs from the new content in nothing is not written and records no turn - a rebuild stops re-sending every page -
      //   and is published all the same, because the server holds nothing that says whether an earlier run's publish of it finished: a page saved by a run whose publish
      //   failed converges here. That is one PublishXml, several seconds, for every unchanged page of every rebuild, so a caller that KNOWS better says so: `publishedFingerprint`
      //   is the `fingerprint` (contentFingerprint) a result gave it for a publish it saw take effect, and a page that already holds content with that very fingerprint is not
      //   published again (`publish.kind: 'skipped'`). It is only ever a reason not to publish a page this update has just read as already holding the content: a page that
      //   differs is written and published whatever the caller recorded, and a fingerprint that is missing or is another content's leaves the publish as it always was.
      //   With `specBindings`, the hash of the same content WITHOUT one or both of the binding lists it states is the record of a publish made before those lists were stated: it is taken for them too only when the
      //   published copy is read and holds them, and the result then says `receiptUpgraded: true` - its `fingerprint` is the hash to keep from now on.
      // The result carries the `fingerprint` of the content the page holds now, for the caller that keeps one.
      // The #722 guarantee: an update that MAY have landed is never sent again blindly. After an unknown outcome the page is read:
      //   what was sent is there, turn included   -> it landed (publish)
      //   the page is as it was before            -> nothing was written: sent ONCE more (the SDK's preflight compares the page's
      //                                              version tokens, so a page anyone changed meanwhile is refused, not overwritten)
      //   anything else                           -> refused, with where to look first. `caller: 'build'` words that for the build,
      //                                              which keeps no base marker and reads every page again when it runs; otherwise the
      //                                              standalone upload's `genpage-base.js check` (`appId` and `sourceFile` name its arguments).
      // A first send the service refuses with a throttle (HTTP 429) wrote nothing: it is waited out and sent again (pushThroughThrottle), and the SDK's version check runs again on that send, so a page someone saved meanwhile
      // is refused (`VERSION_CONFLICT`), never written over. A throttle that outlasts the waits is reported as nothing written and is not marked `transient: false`, so the build may run again. So is the read of the page that comes before any send,
      // when the run's budget had no room to wait for its throttle: `GENPAGE_UNREADABLE` with status 429 and what the service asked, nothing changed - a read that failed any other way is final, as it always was.
      async update(pageId, args = {}) {
        if (!GUID_RE.test(String(pageId || ''))) throw genpageError(`'${pageId}' is not a page id`, { code: 'GENPAGE_ID_INVALID' });
        const id = String(pageId).toLowerCase();
        // A caller's turn id (see create): normalized and held to its record before the page is read, and bound once its turn is known - after the page is read, before
        // anything is planned or sent. An update a create continues under its own turn was bound by that create.
        const continued = args[TURN_CONTINUATION];
        // A run that finishes what an earlier upload left: what it holds the page to (finishing-page.js heldBy); `owed: true` when that was an update whose publish is owed: with something to write, this one is held to what it writes;
        // `replace: true` to write over whatever the page holds instead of stopping; and `onSend(marks)`, told what is about to be sent. `replaces`: the compiled outputs the caller's uploads left, for one told to replace the page: another is compiled again. Not part of a turn's request.
        const { finishing, known, replaces } = args;
        const turnReq = !turnRequested(args) ? null : continued !== undefined ? continuedTurnOf(id, args, continued) : await turnRequestOf('update', id, args);
        if (turnReq) args = turnReq.args;
        const fields = contentFieldsOf(args);
        const draft = draftOf(args);
        const sdk = await getSdk();
        const declinedBefore = declinedCount(args);
        const found = await readServer(sdk, id);
        if (found.kind === 'absent') throw genpageError(`page ${id} does not exist in this environment \u2014 nothing was changed`, { code: 'GENPAGE_NOT_FOUND', outcome: 'nothing', pageId: id });
        if (found.kind === 'unreadable') {
          const message = `could not read page ${id} before updating it (${messageOf(found.error)}) \u2014 nothing was changed`;
          // The read comes before any write, so a throttle the budget had no room to wait for changed nothing and is the service's to say: not final, and the build stops with the budget's halt (build-model-app.js).
          throw isThrottle(found.error) && declinedCount(args) > declinedBefore
            ? refusedReadError(message, found.error, { outcome: 'nothing', pageId: id }, args)
            : genpageError(message, { code: 'GENPAGE_UNREADABLE', cause: found.error, outcome: 'nothing', pageId: id });
        }
        let baseline = found.page;
        const who = () => label(baseline.name, id);
        if (typeof baseline.source !== 'string') {
          throw genpageError(`page ${who()} has no source this tool can edit: its rows are not laid out as the maker lays them out, so it is held as raw files. Nothing was changed \u2014 edit it in Maker.`, { code: 'GENPAGE_NO_SOURCE', outcome: 'nothing', pageId: id });
        }
        // The turn this update records carries its identity from here on. The SDK derives the ids of the turn's two messages from it, so a
        // send that is repeated - ours, or one still in flight from before - addresses the SAME message rows: the atomic change set that comes
        // second collides on them and is rolled back whole, and the conversation never holds the turn twice. The SDK mints an identity of its
        // own when it has none, but only in the copy it keeps of the page, and a read that settles an unknown outcome replaces that copy
        // with the server's (`fetchArtifact` with `overwrite`): the resend would then be a new turn, and both would land.
        // `newTurn.id` is documented as the SDK's to mint ("do not author it"); what the SDK checks, in the vendored GenPageAdapter's
        // `validate` and `normalize`, is only that it is a GUID - it keeps one it is given, and derives the message ids from its digits.
        const turn = { ...turnOf({ prompt: args.prompt, agentMessage: args.agentMessage }, fields.name || baseline.name), id: turnReq ? turnReq.turnId : String(newTurnId()).toLowerCase() };
        // The lists a caller gives as an App Spec's (see planEdits) are read against the page's entries; every other caller's replace them.
        const specBindings = args.specBindings === true, planFor = (page) => planEdits(fields, page, { specBindings });
        let edits = planFor(baseline);
        const retried = Boolean(turnReq && turnReq.held), applied = retried && turnHeldIn(baseline.conversation, turn) && (!edits.length || await finishingPage().turnOnRecord(sdk, id, turn)); // by its words alone while there is nothing to write: no answer changes then
        if (known && !applied) { finishingPage().heldToCompared(known, edits, baseline, id, sha256Of); finishingPage().heldToKnown(known, planEdits(fields, baseline), baseline, id, sha256Of, { ordinary: true, turnOpen: retried }); }
        // A caller's turn id is bound here - before the shortcuts below, so a retry of the same request that finds the page already holding its content answers with the same turn.
        const turnOut = turnReq ? { turn: (await turnReq.bind(id, turn)).turn } : {};
        const fingerprint = fingerprintOf(fields);
        const held = finishing && finishingPage().heldBy(finishing, fields, retried && !applied, sha256Of);
        // A draft with nothing to write neither writes nor publishes what someone changed.
        const warnings = held && !held.replace && (!held.owed || (!edits.length && !draft)) ? await finishingPage().changedAndNotLive(held, baseline, id, sha256Of, !edits.length && !draft, () => alreadyLive(sdk, id, baseline)) : [];
        // This very turn was applied (the page's conversation holds it): a field that differs is someone's change since, not this update's to write again.
        if (edits.length && applied) {
          finishingPage().changedSinceSent({ sent: finishingPage().contentMarks({ ...projectionOf(baseline), ...Object.fromEntries(edits.map((e) => [e.key, e.value])) }, sha256Of), applied: true }, baseline, id, sha256Of);
        }
        const recompile = held || (replaces && !applied) ? finishingPage().remakes(held || { replace: true, ours: replaces }, baseline, sha256Of) : false; // a turn that was applied is not sent a second time
        const made = Boolean(recompile) || edits.some(({ key }) => key === 'source' || key === 'dataSources') || (applied ? undefined : false);
        if (!edits.length && !recompile) {
          // A draft of a page that already holds the content saves nothing, and whether the content is live is not known here (see above): not published, and not said to be pending either.
          // It answers as a draft even when the caller also handed in a receipt of a publish - the receipt only ever stops a publish, a draft sends none, and a `fingerprint` in a draft's
          // answer would read as proof of a publish this call never saw.
          if (draft) return withHeld({ pageId: id, unchanged: true, publish: draftPublish(), saved: false, pendingPublish: null, draftFingerprint: fingerprint, ...turnOut, warnings: [] }, sdk, made);
          // Already published, by the caller's own record: nothing was written, so there is nothing to publish, and the page is not asked to publish again. A hash from another content,
          // or none, is the answer "not known", and the page is published (see above).
          if (typeof args.publishedFingerprint === 'string' && args.publishedFingerprint === fingerprint) {
            return { pageId: id, unchanged: true, publish: { kind: 'skipped', detail: 'the page already holds this content, and the caller recorded that this content was published' }, fingerprint, ...turnOut, warnings: [] };
          }
          // A record made before the caller stated a binding list is the hash of this content WITHOUT it - the build's record of every page it published before a download wrote the lists into the spec (both lists),
          // or before a spec stated the second of them (one: a list a download could not state, or one the author took out of the spec to keep the page's own, stated again). The page holds them now (nothing is left
          // to write), and the caller's record says that nothing has touched the page since that publish, so the lists were published with it: but the record never named them, and it is only taken for them once the
          // PUBLISHED copy is read and found to hold them too (one read of the published layer, never a write). The answer says so (`receiptUpgraded`), so the caller keeps the hash it was given now, and a later
          // update finds it as it is. A copy that does not hold them - or cannot be read - leaves the page to be published, as it always was.
          if (specBindings && typeof args.publishedFingerprint === 'string' && fingerprintsBeforeListsWereStated(fields).includes(args.publishedFingerprint)
            && await publishedCopyHolds(sdk, id, fields, { specBindings })) {
            return { pageId: id, unchanged: true, publish: { kind: 'skipped', detail: 'the page already holds this content, the caller recorded that this content was published before its binding lists were stated, and the published copy holds them' }, fingerprint, receiptUpgraded: true, ...turnOut, warnings: [] };
          }
          // Undone by an earlier run, and nothing to write: THE RULE (finishing-page.js).
          if ((finishing || (known && known.arrived) || (turnReq && turnReq.held)) && await alreadyLive(sdk, id, baseline)) {
            return withHeld({ pageId: id, unchanged: true, publish: { kind: 'skipped', detail: ALREADY_LIVE }, fingerprint, ...turnOut, warnings }, sdk, made);
          }
          const runtimeSha256 = await runtimeEvidenceOf(sdk, id, args);
          const published = await publish(sdk, 'genPage', id, { verify: true });
          return withHeld({ pageId: id, unchanged: true, publish: published, fingerprint, ...(runtimeSha256 ? { runtimeSha256 } : {}), ...turnOut, warnings: warningsOf(null, published, `page ${who()}`) }, sdk, made);
        }

        // Where to look before an update that may have landed is run again.
        const lookFirst = () => {
          if (args.caller === 'build') {
            return 'Run the build again: it reads the page first, so an update that did land is not sent again and records nothing twice; one that did not is sent once more.';
          }
          const { commandArgOrPlaceholder } = modules.cliFailure();
          const file = commandArgOrPlaceholder(args.sourceFile || '<file>', '<file>');
          return `First see what is deployed: node scripts/genpage-base.js check --env ${env} --app-id ${args.appId || '<app-id>'} --page-id ${id} --file ${file.arg} ("contentSame": true means the update landed; "deployed": "unchanged" means it did not). ${file.note ? `${file.note} ` : ''}Then re-run the upload: its own checks decide whether it may go ahead.`;
        };

        const apply = async () => {
          if (recompile === 'changed') await sdk.removeElement('genPage', id, '/bag/output');
          for (const { key, value } of edits) {
            // `updateElement` replaces a value the page has; `addElement` adds the key a page does not carry yet (a model, a binding).
            if (key === 'source' || key === 'name' || baseline[key] !== undefined) await sdk.updateElement('genPage', id, `/${key}`, value);
            else await sdk.addElement('genPage', id, '', { [key]: value });
          }
          await sdk.addElement('genPage', id, '', { newTurn: turn });
        };
        const wanted = () => {
          const want = projectionOf(baseline);
          for (const { key, value } of edits) want[key] = value;
          return want;
        };

        try {
          await apply();
        } catch (error) {
          throw genpageError(`the update of generative page ${who()} was refused before anything was written: ${messageOf(error)}`, { code: error && error.code, cause: error, outcome: 'nothing', pageId: id });
        }
        if (held) await finishingPage().beforeSend(sdk, held, baseline, id, sha256Of, edits, (error) => genpageError(`the update of generative page ${who()} failed and wrote nothing: ${messageOf(nestingRefusalOf(error))}`, { code: nestingRefusalOf(error).code, cause: nestingRefusalOf(error), outcome: 'nothing', pageId: id }));
        // A first send the service refused with a throttle wrote nothing, and is waited out and sent again - the SDK's version check runs again on each push (pushThroughThrottle).
        const waited = [];
        const budget = budgetOf(args);
        let pushed = await pushThroughThrottle(sdk, id, await pushOnce(sdk, id), waited, budget, `generative page ${who()}`);
        if (waited.length) warnings.push(throttleNote(`generative page ${who()}`, waited));
        for (let send = 1; !pushed.saved; send += 1) {
          if (pushed.final) throw Object.assign(finalPushError(pushed.error, `generative page ${who()}`, id, 'updating it'), known && await finishingPage().outputSent(sdk, id, baseline, sha256Of));
          // The one outcome that is known: the first send is the only one so far, and it wrote nothing. A version conflict is that when it is the first -
          // the SDK compared the page's version tokens before it wrote anything and found them moved - and so is a refusal or a 4xx. Every later failure
          // is read first: a send whose answer was lost is still open, it can reach the service after this send, a refusal of the resend or a page
          // that reads as it was says nothing about it, and the tokens a version conflict names may be its own.
          if (send === 1 && pushed.outcome === 'conflict') {
            throw genpageError(`the update of generative page ${who()} was refused because the page was changed by someone else after it was read, and nothing was written (${messageOf(pushed.error)}). Read the page again and apply the change to what it holds now.`, { code: 'VERSION_CONFLICT', cause: pushed.error, outcome: 'nothing', pageId: id });
          }
          if (send === 1 && pushed.outcome === 'nothing') {
            const failure = { code: pushed.error && pushed.error.code, cause: pushed.error, outcome: 'nothing', pageId: id };
            // A throttle that outlasted every wait - or whose next wait did not fit the budget - is the one refusal a run again can change.
            throw pushed.throttled
              ? throttledError(`the update of generative page ${who()} failed and wrote nothing: ${pushed.stopped ? waitDoesNotFit(budget, pushed.stopped) : `the service throttled all ${THROTTLE_RESENDS + 1} sends, waiting between them (${refusalWords(pushed)})`}`, throttledProps(pushed, failure))
              : genpageError(`the update of generative page ${who()} failed and wrote nothing: ${refusalWords(pushed)}`, failure);
          }
          // An answer that asked to wait (a gateway's 503 with a Retry-After) is waited for before the page is read: a request still on its way has had that time to land.
          await pauseForRead(pushed.asked, budget, `generative page ${who()}`);
          const now = await readServer(sdk, id);
          if (now.kind !== 'present') {
            throw genpageError(`the update of generative page ${who()} MAY HAVE LANDED (${messageOf(pushed.error)}), and ${now.kind === 'absent' ? 'the page can no longer be read \u2014 it was deleted' : `reading it failed (${messageOf(now.error)})`}. It was NOT sent again. ${lookFirst()}`, { code: pushed.error && pushed.error.code, cause: pushed.error, outcome: 'unknown', pageId: id });
          }
          if (isDeepStrictEqual(projectionOf(now.page), wanted()) && turnRecorded(now.page.conversation, baseline.conversation, turn)) {
            warnings.push(`the answer to updating page ${who()} was lost (${messageOf(pushed.error)}), but reading it showed the update, and its turn, had been written \u2014 so it was not sent again`);
            break;
          }
          const asBefore = isDeepStrictEqual(projectionOf(now.page), projectionOf(baseline)) && (now.page.conversation || []).length === (baseline.conversation || []).length;
          if (!asBefore) {
            throw genpageError(`the update of generative page ${who()} MAY HAVE LANDED or been overtaken (${messageOf(pushed.error)}): the page now holds neither what this update sent nor what it held before \u2014 it was saved by someone else, or only part of it is there. It was NOT sent again: a second send would overwrite whatever was saved since. ${lookFirst()}`, { code: pushed.error && pushed.error.code, cause: pushed.error, outcome: 'unknown', pageId: id });
          }
          // The page is as it was: nothing has landed YET. Once more, from what the page holds now (its version tokens are the ones just read), with the SAME turn.
          // After two sends it is not "nothing was written" either: the page reading as it was is a snapshot, and a send whose answer was lost can still land.
          if (send >= 2) {
            throw genpageError(`the update of generative page ${who()} was sent twice and neither answer could be used (${messageOf(pushed.error)}); reading the page shows nothing was written yet, but a send whose answer was lost can still land. It was NOT sent a third time. ${lookFirst()}`, { code: pushed.error && pushed.error.code, cause: pushed.error, outcome: 'unknown', pageId: id });
          }
          baseline = now.page;
          edits = planFor(baseline);
          if (!edits.length && !recompile) break;
          try {
            await apply();
          } catch (error) {
            // The first send is still open, so "nothing was written" cannot be said about the update - only that this send was never made.
            throw genpageError(`the update of generative page ${who()} MAY HAVE LANDED (${messageOf(pushed.error)}), and sending it once more was refused before anything was sent (${messageOf(error)}). It was NOT sent again. ${lookFirst()}`, { code: error && error.code, cause: error, outcome: 'unknown', pageId: id });
          }
          pushed = await pushOnce(sdk, id);
        }

        if (draft) {
          return withHeld({ pageId: id, publish: draftPublish(), saved: true, pendingPublish: true, draftFingerprint: fingerprint, ...turnOut, warnings: [...warnings, ...warningsOf(pushed, draftPublish(), `page ${who()}`)] }, sdk, made);
        }
        const runtimeSha256 = await runtimeEvidenceOf(sdk, id, args);
        const published = await publish(sdk, 'genPage', id, { verify: true });
        return withHeld({ pageId: id, publish: published, fingerprint, ...(runtimeSha256 ? { runtimeSha256 } : {}), ...turnOut, warnings: [...warnings, ...warningsOf(pushed, published, `page ${who()}`)] }, sdk, made);
      },

      // Place pages into an app that exists, as the app designer does: each page becomes a sub-area of the app's navigation (the shape
      // genPageSubArea gives it), and the default public view of every table in `dataSources` joins the app's components so the
      // maker's "/" picker lists the table - pac's upload pinned those views, and the SDK's page write does not.
      //   options: { pages: [{ pageId, title }], dataSources: [table...], languageCode, finish, finishIfUnpublished, beforeAppWrite, viewsOnly }
      // One app edit at most: the app is read, the navigation and the components are edited, then it is pushed and published. A page the
      // navigation already names, and a view the app already holds, are left alone; when nothing is missing nothing is written.
      // The push changes the sitemap and adds the views pinned here - NOTHING else of the app's components. The SDK's own push would also add every
      // active Main form, public view and chart of each table the navigation opens (and each dashboard it names), which puts back what the app's
      // maker took out of the app and publishes it; the transport it is given limits its AddAppComponents to the views this edit owns (`appScope`,
      // host/app-component-scope.js). It is the same for the build's pin of its pages' tables, which is this call with no page.
      // The sub-area goes in the first group that already holds a page, else the first group of the first area (an app has at least
      // one: the SDK refuses a navigation without an area that holds a group). Sitemap titles are written in the SDK's language
      // (`languageCode`, default the SDK's own).
      // `finish` is for a caller COMPLETING a placement an earlier run began (an upload that created the page and could not place it). That run may
      // have saved the navigation and then failed to publish the app, and a saved placement is not a published one: the page shows in the app only
      // once the app is published. So with `finish` the app is published even when its saved navigation already names the page and nothing is left
      // to write - unless its published layer, read first, shows the page and the views already (THE RULE, finishing-page.js): that publish may have taken effect. The placement is not reported done while the app's PUBLISHED navigation can be read and does not name every page asked for
      // (`GENPAGE_APP_PUBLISH_UNPROVEN`); `provedPublished` says it was seen to. Without `finish`, a placement that has nothing to do touches nothing -
      // not even a publish.
      // `finishIfUnpublished` is the same completion for a caller that has no record of an earlier run to say one is owed - `add-to-app` - and asks the APP: a page this call adds is
      // published and proven, as with `finish`; for pages the saved navigation already names, the published navigation is read once, and the app is published, and proven, only when
      // it does not show every page asked for (an app that was never published shows none; one whose published navigation cannot be read stops the call, nothing changed). Pages both layers name are left exactly as they are. With no page to place it does the same for the views: when the saved layer holds them all, the published one is read, and the app is published when it lacks one (`viewsPublished: true`).
      // `viewsOnly`, for a call with no page to place (`add-to-app --views-only`), writes the app's components and never its navigation: the views are added by a request of their own
      // instead of the SDK's push, whose first write is the sitemap. The app is published only when one of them is seen in it, or an earlier saved one is not live; otherwise the call
      // fails with nothing published (unpublished-views.js addViewsAlone). An app whose saved views cannot be read stops it before the write.
      // `beforeAppWrite` is an async function the caller wants run, and awaited, once, right before this call first writes the app - its push, or its publish when there is nothing to push - and not at all
      // for a placement that writes and publishes nothing. The build uses it to publish the tables whose forms the app's publish would otherwise leave their saved labels out of (host/sdk-build.js
      // publishTablesBeforeApp): this call pushes and publishes the app by itself, so only it knows when that is about to happen, and what it is about to send. The edits are by then made in this
      // operation's workspace copy only, so a hook that throws leaves the app as it was, and the call throws what the hook threw.
      // The hook is told what the write is: `{ pushes, entityTables, mainFormsByTable }`. `pushes` says whether the app is pushed (false: it is only published, so nothing is added to it); `entityTables` are the
      // tables whose Main forms THIS push adds, and `mainFormsByTable` is the Main-form list the pushed app carries (a fetched app carries none), or undefined. The SDK expands the Entity entries of the
      // navigation it pushes - the one the server holds: this call fetches the app, adds the page entries and the views it was asked for, and pushes that - into their active Main forms, public views and
      // charts; but on the transport of an SDK this backend made, the push's AddAppComponents is cut down to the views this edit pins (`appScope`, `pushApp`), so it adds no Main form and
      // `entityTables` is empty. Only through a lent SDK, whose transport is its owner's, does the push add them all: then `entityTables` is the tables of those Entity entries (`entityTablesOfSiteMap`).
      // Returns { added: [pageId...], alreadyPlaced: [pageId...], pinnedViews: [viewId...], warnings: [...], appEdited, provedPublished? } - `pinnedViews` the views it asked for that the app is read back holding; once it has
      // published the app, the answer and any failure it throws carry what that publish answered as a non-enumerable `appPublish` ({ kind, detail }, see `publish`).
      // `publishApp` is an async function a caller that owns the app's publication hands over to make the app's publish in place of this backend's SDK; it answers as `publishArtifact` does
      // ({ publish: { kind, error } }), and a refusal it answers (an SDK withholding the publish) sends nothing and fails the placement as any refused publish does. It throws, with
      // the page unplaced, when the app cannot be read, the edit is refused, `beforeAppWrite` throws, or the app's publish fails - and with `finish`, when the published
      // navigation does not show the page after the app was published.
      async placeInApp(appId, options = {}) {
        if (!GUID_RE.test(String(appId || ''))) throw genpageError(`'${appId}' is not an app id`, { code: 'GENPAGE_ID_INVALID' });
        const draft = draftOf(options);
        // `finish` and `finishIfUnpublished` are for publishing a placement, and the build's `beforeAppWrite` publishes tables before the app's publish: none of them is a draft.
        if (draft && (options.finish === true || options.finishIfUnpublished === true || typeof options.beforeAppWrite === 'function')) {
          throw genpageError(`a draft placement saves app ${appId}'s navigation and publishes nothing, so it cannot also finish a placement or publish before the app's write. Nothing was changed.`, { code: 'GENPAGE_DRAFT_UNSUPPORTED', outcome: 'nothing', appId });
        }
        const sdk = await getSdk(options.languageCode || deps.languageCode);
        const warnings = [];
        let app;
        try {
          app = await familiesOf(sdk).session.fetchArtifact('app', appId, { overwrite: true });
        } catch (error) {
          throw genpageError(`cannot read app ${appId} to place pages in it: ${messageOf(error)}`, { code: error && error.code, cause: error });
        }
        const placed = new Set(genPagesOfSiteMap(app.siteMap).map((p) => p.pageId.toLowerCase()));
        const wantedPages = (options.pages || []).filter((p) => p && p.pageId);
        const finish = options.finish === true && wantedPages.length > 0;
        const unread = { code: finish ? 'publish-owed' : 'GENPAGE_APP_UNREADABLE', appId, ...(wantedPages.length === 1 ? { pageId: String(wantedPages[0].pageId) } : {}) };
        const alreadyPlaced = wantedPages.filter((p) => placed.has(String(p.pageId).toLowerCase())).map((p) => String(p.pageId));
        const added = wantedPages.filter((p) => !placed.has(String(p.pageId).toLowerCase()));
        let edited = false;

        if (added.length) {
          const entries = added.map((p) => genPageSubArea({ id: genPageSubAreaId(p.pageId), title: String(p.title || p.name || 'Generative page') }, String(p.pageId)));
          const areas = (app.siteMap && app.siteMap.areas) || [];
          let target = null;
          areas.forEach((area, a) => (area.groups || []).forEach((group, g) => {
            if (!target && (group.subAreas || []).some((s) => s && s.type === 'GenPage')) target = { a, g, group };
          }));
          if (!target && areas.length && (areas[0].groups || []).length) target = { a: 0, g: 0, group: areas[0].groups[0] };
          if (target) {
            const where = `/siteMap/areas/${target.a}/groups/${target.g}`;
            if (Array.isArray(target.group.subAreas)) await sdk.updateElement('app', appId, `${where}/subAreas`, [...target.group.subAreas, ...entries]);
            else await sdk.addElement('app', appId, where, { subAreas: entries });
          } else {
            // No navigation to join: the SDK needs a non-empty area with a non-empty group, so the pages make one.
            const area = { id: 'area_genpages', title: 'Pages', groups: [{ id: 'group_genpages', title: 'Pages', subAreas: entries }] };
            if (Array.isArray(areas) && app.siteMap) await sdk.updateElement('app', appId, '/siteMap/areas', [...areas, area]);
            else await sdk.addElement('app', appId, '', { siteMap: { areas: [area] } });
          }
          edited = true;
        }

        const { pin, held: heldViews, unread: viewsUnread } = await viewsToPin(sdk, appId, options.dataSources, warnings);
        const viewsOnly = options.viewsOnly === true && !wantedPages.length;
        if (viewsOnly && viewsUnread) throw genpageError(`the views app ${appId} has saved could not be read, so it is not known which it lacks. Nothing was changed. Run the same command again.`, { code: 'GENPAGE_APP_UNREADABLE', outcome: 'nothing', appId });
        if (pin.length && !viewsOnly) {
          const components = app.components;
          if (components === undefined) await sdk.addElement('app', appId, '', { components: { views: pin } });
          else if (components.views === undefined) await sdk.addElement('app', appId, '/components', { views: pin });
          else await sdk.updateElement('app', appId, '/components/views', [...components.views, ...pin]);
          edited = true;
        }
        // Nothing missing: an ordinary placement writes nothing. A completing one still has to see the app published (see `finish`, above): the earlier run may
        // have saved the navigation and failed to publish it, which leaves nothing to write and everything still to publish.
        // What this call has staged is published as any edit is; with nothing staged, what is published is read first (THE RULE, finishing-page.js).
        let finishing = finish && (edited || !finishingPage().appShows(wantedPages, await publishedPagesOf(sdk, appId), unread));
        const viewsLeft = () => require('./unpublished-views.js').viewsUnpublished(sdk, appId, heldViews, modules.appComponents().appComponentRows);
        const finishingViews = !edited && !wantedPages.length && options.finishIfUnpublished === true && await viewsLeft();
        if (finish && !finishing) {
          try {
            finishing = await viewsLeft();
          } catch (error) {
            throw finishingPage().cannotTell(`the views of the published app ${appId}`, messageOf(error.cause || error), { ...unread, cause: error });
          }
        } else if (!finishing && options.finishIfUnpublished === true && wantedPages.length > 0) {
          if (added.length) {
            finishing = true;
          } else {
            // An app that was never published shows none of them; nor, for a call that has views to publish anyway, does one that cannot be read.
            finishing = !finishingPage().appShows(wantedPages, await publishedPagesOf(sdk, appId), edited ? null : unread);
          }
        }
        // `pendingPublish` is true for what a draft saved, otherwise unknown: it might have been saved by an earlier run.
        const draftState = (saved) => (draft ? { published: !draft, pendingPublish: saved ? true : null, placementState: saved ? 'saved' : 'unchanged' } : {});
        if (!edited && !finishing && !finishingViews && !(viewsOnly && pin.length)) return { added: [], alreadyPlaced, pinnedViews: [], warnings, appEdited: false, ...draftState(false) };

        if (typeof options.beforeAppWrite === 'function') {
          const limited = madeHere.has(sdk);
          await options.beforeAppWrite({ pushes: edited, entityTables: limited ? [] : entityTablesOfSiteMap(app.siteMap), mainFormsByTable: app.components && app.components.mainFormsByTable });
        }
        if (edited) await pushApp(sdk, appId, warnings, appScope, { views: pin });
        // `pinnedViews` is what the app's current layer holds after the push, read back - not what was asked: the SDK reports a pin it could not make (a refusal, an answer it could not read) as a warning of the
        // push and saves the navigation all the same, so a view asked for is not a view added. One that is not there, or not seen to be, is said in a warning of its own.
        let pinnedViews = pin;
        let unconfirmed = false; // the push pinned views, and the app could not be read back
        if (viewsOnly && pin.length) {
          const { addViewsAlone } = require('./unpublished-views.js');
          const adding = await appScope.limit(appId, { views: pin }, () => addViewsAlone(requestClientOf(sdk), appId, pin, { heldNow: () => viewsHeldBy(sdk, appId, { strict: true }), othersWait: finishingViews }));
          pinnedViews = adding.added;
          warnings.push(...adding.warnings);
          edited = pinnedViews.length > 0;
        } else if (edited && pin.length) {
          let held = null;
          try {
            held = await viewsHeldBy(sdk, appId);
          } catch {
            // Unread: nothing is confirmed, and the warning below says so.
          }
          unconfirmed = !held;
          pinnedViews = held ? pin.filter((id) => held.has(id)) : [];
          const absent = pin.filter((id) => !pinnedViews.includes(id));
          if (absent.length) {
            const views = `the default view${absent.length === 1 ? '' : 's'} ${absent.join(', ')} of the tables the pages read`;
            warnings.push(held
              ? `${views} ${absent.length === 1 ? 'was' : 'were'} not added to app ${appId} \u2014 the maker's "/" picker may not list ${absent.length === 1 ? 'its table' : 'their tables'}; run the same command again to add ${absent.length === 1 ? 'it' : 'them'}`
              : `${views} could not be confirmed in app ${appId}: its components could not be read back \u2014 treat ${absent.length === 1 ? 'it' : 'them'} as added only once seen to be`);
          }
        }
        if (draft) {
          warnings.push(`app ${appId} was saved and not published, as asked: ${added.length ? 'the pages show in the app once it is published' : "the default views take effect once it is published"}`);
          return { added: added.map((p) => String(p.pageId)), alreadyPlaced, pinnedViews, warnings, appEdited: edited, ...draftState(true) };
        }
        const published = await publish(sdk, 'app', appId, undefined, typeof options.publishApp === 'function' ? options.publishApp : undefined);
        // What the app's publish answered ({ kind, detail }, its failure as `cause`) rides every answer and failure from here on as `appPublish`, not enumerable so that
        // no printed or compared result changes: a caller that keeps its own account of the app's publication (the build's, engine/features/app/app-publication-policy.js) judges this one too.
        const carry = (target) => Object.defineProperty(target, 'appPublish', { value: published, enumerable: false, configurable: true, writable: true });
        // The failures below name the app and the page(s) the caller asked for, as `removeFromApp`'s do, so a caller that prints one can go on from it.
        const asked = wantedPages.map((p) => String(p.pageId));
        const who = { appId, ...(asked.length === 1 ? { pageId: asked[0] } : asked.length > 1 ? { pageIds: asked } : {}) };
        if (published.kind === 'failed') {
          // What the failed publish left saved is what THIS call saved: the navigation when it added a page - or when it completes a placement an earlier run saved, which leaves nothing to edit - and the default views
          // of the tables when it pinned any and they were seen in the app. A call that only pinned views, for a page the navigation already names, has not touched the navigation.
          const saved = [...(finishingViews ? heldViews : []), ...pinnedViews];
          const navigation = added.length > 0 || (saved.length === 0 && (pin.length === 0 || finishing));
          throw carry(finishingPage().placementPublishFailure(published, { appId, navigation, views: saved, absent: pin.filter((id) => !pinnedViews.includes(id)), unconfirmed, placed: asked.length > 0, who }));
        }
        const result = { added: added.map((p) => String(p.pageId)), alreadyPlaced, pinnedViews, warnings, appEdited: edited, ...(finishingViews ? { viewsPublished: true } : {}) };
        if (!finishing) return carry(result);

        // The publish was accepted (a refused one threw above); what runs is the app's published navigation, so that is what confirms it. PublishXml is asynchronous
        // (the SDK reports an unconfirmed publish as unverifiable, never as failed), so a page that is not listed yet is not a failed publish - but it is not a finished
        // placement either, and the answer is to run the completion again. A published navigation that cannot be read at all contradicts nothing: the publish was
        // accepted, the placement is saved, and the page is shown once it is seen to be - it is said in a warning, not hidden.
        const shown = await publishedPagesOf(sdk, appId);
        if (!shown.ok) {
          warnings.push(`app ${appId} was published again, but its published navigation could not be read back to confirm that ${wantedPages.length === 1 ? 'the page shows' : 'the pages show'} (${shown.error}) \u2014 treat ${wantedPages.length === 1 ? 'it' : 'them'} as live only once seen to be`);
          return carry({ ...result, provedPublished: false });
        }
        const showing = new Set(shown.pages.map((p) => String(p.pageId).toLowerCase()));
        const missing = wantedPages.map((p) => String(p.pageId)).filter((id) => !showing.has(id.toLowerCase()));
        if (missing.length) {
          throw carry(genpageError(`app ${appId} was published, but its published navigation does not show ${missing.length === 1 ? 'page' : 'pages'} ${missing.join(', ')} yet (it is not listed) \u2014 the placement is saved in the app's navigation, and shows once the app's publish has taken effect. Run the same command again to check, or publish the app in Maker`, { code: 'GENPAGE_APP_PUBLISH_UNPROVEN', saved: true, ...who }));
        }
        return carry({ ...result, provedPublished: true });
      },

      // Take a page out of an app's navigation: every GenPage sub-area that names it goes, whichever area and group it sits in (the SDK refuses a second sub-area for one target in a sitemap it validates, so
      // one is what there normally is, but a sitemap edited elsewhere may hold two). Only the entry goes. The page stays, the views `placeInApp` pinned for its tables stay in the app's components (another
      // page or table of the app is as likely to need them, and nothing here can tell), and so does every other entry - an emptied group or area is left as it is, which the platform accepts.
      //   options: { allowEmpty, languageCode }
      // An EXISTING app accepts a navigation with no entry at all when it is updated (measured; the platform refuses one only when a sitemap is CREATED), so nothing but this check stops it, and it is a
      // judgement and not a rule of the platform: an app whose last entry is taken out opens on nothing, which is rarely what "remove this page" meant. So it is refused before anything is written
      // (`GENPAGE_NAVIGATION_WOULD_BE_EMPTY`) unless the caller says `allowEmpty`, a deliberate choice of the same kind as the build's `--allow-destructive` for a spec that empties a navigation.
      // One app edit at most, as for `placeInApp`: the app is read, the entries are taken out, it is pushed and published, and the PUBLISHED navigation is read back. Nothing is ADDED to the app's components: the SDK's push
      // would add every active Main form, public view and chart of each table the remaining navigation opens, which puts back what the app's maker took out of it, so the push is limited to the sitemap (`appScope`,
      // host/app-component-scope.js). The publish is not optional. The app's users see the page
      // until the app is published, so a removal that was saved and not published is not one - and the platform keeps an app's reference to a page until a sitemap without it is published (sdk-teardown.js records the
      // measurement), so the page cannot be deleted before that, which is what a removal is usually for. That holds for an app that was NEVER published as well: nothing runs from it, but the removal publishes it all the same -
      // everything the app has saved goes live - and a warning says so.
      // A page the SAVED navigation does not name has nothing to write, and what follows depends on what is KNOWN of the published layer. It names the page (a maker saved the removal and never published it, or an earlier run saved
      // it and its publish failed): the app is published, so that "removed" is true of what runs. It does not, or the app was never published: neither layer names the page - reported as not in the navigation
      // (`wasInNavigation: false`), nothing written or published. The app has a published form whose navigation cannot be read: the saved removal may be the one that was never published, and "not in the navigation" would be a
      // success the app that runs may contradict, so the call stops (`GENPAGE_APP_UNREADABLE`, nothing changed or published); a draft removal goes on, and says it is not known (`wasInNavigation: null`). A lookup the SDK failed before it could tell whether the app has a published form at all is `GENPAGE_APP_UNREADABLE`, with nothing changed: publishing on a guess could make a draft app live.
      // Returns { removed: [{ area, group, count }], wasInNavigation: true | false | null, appEdited, published, entriesLeft, provedPublished?, warnings } - `published` is whether this run published the app, `entriesLeft` how many entries of any
      // kind the saved navigation has once the page is out. It throws, with the page still in the app, when the app cannot be read, the edit is refused, or the check above fails - and with `saved: true` when the removal was saved
      // and the app's publish failed (`GENPAGE_APP_PUBLISH_FAILED`, or `publish-owed` when it may have taken effect) or its published navigation still names the page (`GENPAGE_APP_PUBLISH_UNPROVEN`).
      async removeFromApp(appId, pageId, options = {}) {
        const app = guidOf(appId, 'app');
        const page = guidOf(pageId, 'page');
        const draft = draftOf(options);
        const sdk = await getSdk(options.languageCode || deps.languageCode);
        const warnings = [];
        let current;
        try {
          current = await familiesOf(sdk).session.fetchArtifact('app', app, { overwrite: true });
        } catch (error) {
          throw genpageError(`cannot read app ${app} to take page ${page} out of it: ${messageOf(error)}`, { code: error && error.code, cause: error });
        }
        const edits = [];
        let left = 0;
        ((current.siteMap && current.siteMap.areas) || []).forEach((area, a) => (area.groups || []).forEach((group, g) => {
          const subAreas = Array.isArray(group.subAreas) ? group.subAreas : [];
          const kept = subAreas.filter((s) => !(s && s.type === 'GenPage' && String(s.genPageId || '').toLowerCase() === page));
          left += kept.length;
          if (kept.length !== subAreas.length) edits.push({ a, g, kept, area: area.title, group: group.title, count: subAreas.length - kept.length });
        }));
        const removed = edits.map(({ area, group, count }) => ({ area, group, count }));
        // `wasInNavigation` is true when a layer named the page, false when neither does - and that has to be KNOWN: a published navigation that could not be read does not "not name" the page - and null for a page
        // the saved navigation does not name while the published one could not be read. `published` is whether THIS run published the app.
        const answer = (wasInNavigation, published) => ({ removed, wasInNavigation, appEdited: edits.length > 0, published, entriesLeft: left, warnings });
        let wasInNavigation = true;
        // The published navigation as read for a page the saved one does not name; a draft removal reuses it rather than reading it twice.
        let shownBefore = null;

        if (!edits.length) {
          const shown = await publishedPagesOf(sdk, app);
          shownBefore = shown;
          // Neither layer names the page, and that is known: the published navigation was read and does not, or the app has none because it was never published (nothing runs from it).
          if (shown.ok ? !shown.pages.some((p) => String(p.pageId).toLowerCase() === page) : shown.neverPublished === true) {
            return draft ? { ...answer(false, false), pendingPublish: false, placementState: 'unchanged', liveState: shown.ok ? 'not-shown' : 'never-published' } : answer(false, false);
          }
          if (!shown.ok) {
            // What runs cannot be read, so "not in the navigation" would be a guess, and so would a publish: it puts live whatever the app has saved (THE RULE, finishing-page.js). A draft publishes nothing, and says it is not known.
            if (shown.lookupFailed) {
              throw genpageError(`${shown.error}, so it is not known whether page ${page} still shows in the app that runs. Nothing was changed; run the same command again once the app can be read`, { code: 'GENPAGE_APP_UNREADABLE', outcome: 'nothing', appId: app, pageId: page });
            }
            if (!draft) throw finishingPage().cannotTell(`the published navigation of app ${app}`, shown.reason, { code: 'GENPAGE_APP_UNREADABLE', appId: app, pageId: page });
            wasInNavigation = null;
          }
        }
        if (left === 0 && options.allowEmpty !== true) {
          throw genpageError(`taking page ${page} out of app ${app} would leave its navigation with no entry: the platform accepts that on an app that exists, but the app would open on nothing. Nothing was changed. Add the entry that should replace it first, or \u2014 if an app with an empty navigation is what is meant \u2014 ask for it explicitly (genpage.js remove-from-app --allow-empty-navigation)`, { code: 'GENPAGE_NAVIGATION_WOULD_BE_EMPTY', outcome: 'nothing', appId: app, pageId: page });
        }
        // A DRAFT removal saves the navigation without the page and publishes nothing. What the app that runs shows is READ from its published navigation, never assumed: a page that was only
        // ever placed as a draft never showed in it, and "it still shows until the app is published" would be false. When the published navigation names the page it keeps showing until the
        // app is published, and - because the platform keeps an app's reference to a page until a sitemap without it is published - the page cannot be deleted before then (`delete` reads the
        // published navigation and refuses). A navigation that cannot be read is said to be not known. The page itself is never touched here.
        //   liveState: 'shown' | 'not-shown' | 'never-published' | 'unknown' - what the published navigation says of the page, as read by this call
        if (draft) {
          for (const { a, g, kept } of edits) await sdk.updateElement('app', app, `/siteMap/areas/${a}/groups/${g}/subAreas`, kept);
          if (edits.length) await pushApp(sdk, app, warnings, appScope, { views: [] });
          const shown = shownBefore || await publishedPagesOf(sdk, app);
          const shows = shown.ok ? shown.pages.some((p) => String(p.pageId).toLowerCase() === page) : shown.neverPublished === true ? false : null;
          const liveState = shown.ok ? (shows ? 'shown' : 'not-shown') : shown.neverPublished === true ? 'never-published' : 'unknown';
          const live = shows === true
            ? 'it still shows in the app that runs until the app is published, and the page cannot be deleted before then'
            : shows === false
              ? (liveState === 'never-published' ? 'the app has never been published, so nothing that runs shows the page' : 'the app that runs does not show it either')
              : `whether the app that runs still shows it is not known (${shown.reason || shown.error || 'its published navigation could not be read'}): if it does, it keeps showing until the app is published, and the page cannot be deleted before then`;
          warnings.push(`page ${page} is ${edits.length ? 'taken out of' : 'already out of'} the saved navigation of app ${app}, and the app was not published, as asked: ${live}`);
          // A publish is pending when this call saved the removal, or when the app that runs still shows a page the saved navigation already left; when neither layer can be read it is not known.
          const pendingPublish = edits.length > 0 || shows === true ? true : null;
          return { ...answer(wasInNavigation, false), published: !draft, pendingPublish, placementState: edits.length ? 'saved' : 'unchanged', liveState };
        }
        // Whether the app has ever been published, asked BEFORE the publish (afterwards every app has): it is only for the note below, so a read that fails does not stop the removal.
        let neverPublished = false;
        if (edits.length) {
          try {
            neverPublished = (await publishedFormOf(sdk, app)) === null;
          } catch { /* the removal goes on without the note */ }
        }
        for (const { a, g, kept } of edits) await sdk.updateElement('app', app, `/siteMap/areas/${a}/groups/${g}/subAreas`, kept);
        if (edits.length) await pushApp(sdk, app, warnings, appScope, { views: [] });
        const published = await publish(sdk, 'app', app, undefined);
        if (published.kind === 'failed') {
          throw finishingPage().removalPublishFailure(published, `${edits.length ? 'taken' : 'already'} out of the saved navigation of app ${app}`, { appId: app, pageId: page });
        }
        const result = answer(wasInNavigation, true);
        if (neverPublished) {
          warnings.push(`app ${app} had never been published; taking the page out published it \u2014 the platform keeps its reference to the page until a sitemap without it is published, and publishing publishes everything the app has saved`);
        }
        // What runs is the published navigation, so that is what confirms the removal (see `placeInApp`: PublishXml is asynchronous, so a page still listed is not a failed publish, and not a finished removal either).
        const shown = await publishedPagesOf(sdk, app);
        if (!shown.ok) {
          warnings.push(`app ${app} was published, but its published navigation could not be read back to confirm that page ${page} no longer shows (${shown.error}) \u2014 treat it as gone only once seen to be`);
          return { ...result, provedPublished: false };
        }
        if (shown.pages.some((p) => String(p.pageId).toLowerCase() === page)) {
          throw genpageError(`app ${app} was published, but its published navigation still names page ${page} \u2014 the removal is saved in the app's navigation, and shows once the app's publish has taken effect. Run the same command again to check, or publish the app in Maker`, { code: 'GENPAGE_APP_PUBLISH_UNPROVEN', saved: true, appId: app, pageId: page });
        }
        return { ...result, provedPublished: true };
      },

      // One page's identity and size, for a caller that does not need its source (see `describeOf`). `read` refuses a page the SDK holds as raw files - it has no source to hand back - but such a page has a name,
      // can be placed in an app and can be deleted, so a caller that only places, lists or deletes reads it here, where it is `editable: false` and its `dataSources` are `null`. It throws `GENPAGE_NOT_FOUND`
      // for a page that is not there and `GENPAGE_UNREADABLE` for one that cannot be read.
      async describe(pageId) {
        const id = guidOf(pageId, 'page');
        return describeOf(await presentPage(await getSdk(), id), id);
      },

      // DELETE a page: the project row (its file rows go with it) and then the conversation messages that point at it - the SDK's own delete, which removes them in that order so that a page the platform refuses
      // loses nothing. What this adds is what the SDK cannot know:
      //   1. The page is read first (`GENPAGE_NOT_FOUND` when it is not there), and what it held is what is reported as deleted.
      //   2. No app's navigation may name it. Dataverse refuses to delete a page an app's sitemap still references (HTTP 400, "referenced by N other components"; see sdk-teardown.js), without saying WHICH app -
      //      and an app's saved navigation counts as much as its published one, as sdk-teardown.js measured - so the apps are looked up here with the scan the build uses for shared pages (every app's published AND saved navigation,
      //      apps that were never published included) and named, so the caller can take the page out of each with `removeFromApp` first (`GENPAGE_IN_APP`, nothing deleted). The scan fails closed:
      //      an app whose navigation cannot be read could be the one that holds the page (`GENPAGE_APPS_UNREADABLE`, nothing deleted).
      //   2b. No form may embed it (engine/features/forms/page-reference-guard.js): every form of every table, saved and published, is read and parsed, and a form that embeds the page - or holds a binding that could name
      //      any page, or cannot be read - refuses the delete (`GENPAGE_EMBEDDED_IN_FORM`, `GENPAGE_FORM_REFERENCES_UNREADABLE`, nothing deleted). A form left embedding a deleted page shows an error where the page was,
      //      and Dataverse does not refuse that delete. These reads are made only here, on the way to a delete; there is no flag that skips them.
      //   3. Nothing is deleted unless the caller says it means it: `options.allowDestructive` must be exactly `true` (the plugin's word for a destructive run, as in the build and teardown), or the answer is
      //      `GENPAGE_DELETE_NOT_CONFIRMED`, which says what a confirmed run would remove - the page, its file rows, its conversation messages. It comes AFTER 1 and 2, the reads that decide the delete, so it is only
      //      said of a delete that would otherwise have gone ahead, and the SDK (which deletes the moment it is asked) is not asked before.
      //   4. What the delete did is settled by reading the page again. A failure that is not the SDK's "history not fully removed" is judged by that read: the page still there means nothing was deleted
      //      (`outcome: 'nothing'`); the page gone means the delete landed and its answer was lost - the conversation messages are deleted AFTER the project, so those were not touched, and it is said;
      //      a page that cannot be read leaves it unknown (`outcome: 'unknown'`, with the id to look for).
      // Returns { pageId, name, deleted: true, fileRows, conversationMessages, historyRemoved, verified, warnings }: `historyRemoved` is false when some of the conversation messages remain (a warning names the SDK's
      // words), `verified` that the page was read back as gone.
      async delete(pageId, options = {}) {
        const id = guidOf(pageId, 'page');
        const sdk = await getSdk();
        const page = describeOf(await presentPage(sdk, id), id);
        const who = label(unescapePacName(page.name), id);
        const apps = await appsNaming(sdk, id);
        if (apps.length) {
          const text = apps.map((a) => `${a.name ? `${JSON.stringify(a.name)} (${a.uniqueName}${a.appId ? `, id ${a.appId}` : ''})` : a.uniqueName}${a.savedOnly ? ' [saved, not published]' : ''}`).join(', ');
          throw genpageError(`page ${who} was not deleted: ${apps.length === 1 ? 'the navigation of this app names it' : `the navigation of these ${apps.length} apps names it`} \u2014 ${text}. Dataverse refuses to delete a page an app still names, and an app left pointing at a deleted page shows an error where the page was. Take the page out of ${apps.length === 1 ? 'that app' : 'each of them'} first (genpage.js remove-from-app), then delete it.`, { code: 'GENPAGE_IN_APP', outcome: 'nothing', pageId: id, apps });
        }
        try {
          await assertPageDeletionSafe(requestClientOf(sdk), [id]);
        } catch (error) {
          throw genpageError(`page ${who} was not deleted: ${messageOf(error)}`, { code: error && error.code, cause: error, outcome: 'nothing', pageId: id, references: error && error.references, unknown: error && error.unknown });
        }
        if (!(options && options.allowDestructive === true)) {
          const rows = `${page.fileRows} file ${page.fileRows === 1 ? 'row' : 'rows'}`;
          const messages = `${page.conversationMessages} conversation ${page.conversationMessages === 1 ? 'message' : 'messages'}`;
          throw genpageError(`page ${who} was not deleted: deleting it removes the page, its ${rows} and its ${messages}. Nothing was changed; run the same command with --allow-destructive to delete them`, { code: 'GENPAGE_DELETE_NOT_CONFIRMED', outcome: 'nothing', pageId: id, fileRows: page.fileRows, conversationMessages: page.conversationMessages });
        }
        const warnings = [];
        let historyRemoved = true;
        try {
          await sdk.deleteRemoteArtifact('genPage', id);
        } catch (error) {
          if (error && error.code === 'GENPAGE_HISTORY_NOT_DELETED') {
            historyRemoved = false;
            warnings.push(`page ${who} was deleted, but its conversation history was not fully removed: ${messageOf(error)}`);
          } else {
            const now = await readServer(sdk, id);
            if (now.kind === 'present') throw genpageError(`page ${who} was not deleted: ${messageOf(error)}`, { code: error && error.code, cause: error, outcome: 'nothing', pageId: id });
            if (now.kind === 'unreadable') throw genpageError(`deleting page ${who} failed (${messageOf(error)}), and reading the page to see whether it is gone failed too (${messageOf(now.error)}) \u2014 it is not known whether it was deleted. Look for page ${id} before running this again.`, { code: error && error.code, cause: error, outcome: 'unknown', pageId: id });
            historyRemoved = false;
            warnings.push(`the answer to deleting page ${who} was lost (${messageOf(error)}), but the page is gone \u2014 the conversation messages are deleted after the page, so this call did not remove its ${page.conversationMessages} message(s), and they may remain`);
          }
        }
        // The delete is only reported once the page is read back as gone: "deleted" is the claim a caller acts on.
        const after = await readServer(sdk, id);
        if (after.kind === 'present') {
          throw genpageError(`the delete of page ${who} was accepted, but the page can still be read \u2014 it is not proven deleted. Look at page ${id} before running this again.`, { code: 'GENPAGE_DELETE_UNPROVEN', outcome: 'unknown', pageId: id });
        }
        if (after.kind === 'unreadable') warnings.push(`page ${who} was deleted, but reading it back to confirm failed (${messageOf(after.error)})`);
        return { pageId: id, name: page.name, deleted: true, fileRows: page.fileRows, conversationMessages: page.conversationMessages, historyRemoved, verified: after.kind === 'absent', warnings };
      },

      // The RuntimeTypes TypeScript a page is authored against, for these tables, read from the environment now (the SDK's `generateGenPageRuntimeTypes`: nothing is written, and no compiler is loaded). `options.detail`
      // is the SDK's own - 'None' (the default: exactly the text a compiled page's enums come from), 'ColorsDefaultsConstraints' or 'ColorsDefaultsConstraintsDescriptions' - and only adds comments. The tables are
      // made the way a page's `dataSources` are (trimmed, lower-cased, each once: a table named twice in a list typed by hand is the same table, where the SDK refuses a page that holds one twice), and a list with
      // none is refused: the SDK would answer the base declarations alone, which is not what asking for a table's types means.
      async runtimeTypes(dataSources, options = {}) {
        const tables = [...new Set(dataSourcesOf(dataSources) || [])];
        if (!tables.length) throw genpageError('runtimeTypes needs at least one table', { code: 'GENPAGE_DATA_SOURCES_REQUIRED', outcome: 'nothing' });
        const sdk = await getSdk();
        try {
          return await familiesOf(sdk).session.generateGenPageRuntimeTypes(tables, options && options.detail ? { detail: options.detail } : undefined);
        } catch (error) {
          const missing = missingTableOf(error, tables);
          if (missing === null) throw error;
          throw genpageError(`table '${missing}' does not exist in this environment, so no types were generated \u2014 a table is named by its logical name (e.g. 'account', or 'contoso_project' for a custom table with its publisher prefix), not by its display name`, { code: 'GENPAGE_TABLE_NOT_FOUND', table: missing, cause: error });
        }
      },

      // The default public view of each table, which `placeInApp` pins into an app and a script that creates an app around a page pins at the create - one definition (`defaultViewsOf`) for both.
      // { views: [{ table, viewId }], warnings }: a table with no default public view is named in a warning and left out, never refused.
      async defaultViews(tables) {
        const warnings = [];
        const views = await defaultViewsOf(await getSdk(), tables, warnings);
        return { views, warnings };
      },

      // The environment's base language (an LCID) - what the titles of an app's navigation are written in so they show: a title in a language the environment has not provisioned does not (apps.js).
      // The SDK's own read, which throws rather than answering an English default.
      async baseLanguage() {
        return (await familiesOf(await getSdk()).discovery.getEnvironmentLanguages()).baseLanguage;
      },

      // The unique name of an app, read from its SAVED layer (RetrieveUnpublishedMultiple), so an app that was never published is found too: what names the
      // app's pages lease (host/app-operation-lease.js) for a page edit made outside a build (host/standalone-page-lease.js). null when no app has that id.
      //   GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename&$filter=appmoduleid eq <id>
      //   -> { value: [{ appmoduleid: '<id>', uniquename: 'contoso_sales' }] }
      // Only the row whose id is the one asked for is read, so an answer that ignored the filter cannot name another app's lease.
      async appUniqueName(appId) {
        const id = guidOf(appId, 'app');
        return readAppUniqueName(await getSdk(), id);
      },

      // The OTHER apps whose navigation names a page, read before an edit of the page is uploaded: an upload replaces the page record itself, so the change reaches every app that shows it.
      // It is the scan the build makes for a page shared across apps (sitemap-pages.js `rescanWhileUnreadable`: every app's published AND saved navigation, apps never published included),
      // taken over every app but the one the edit was made from - which is `appId`, named by its unique name, because that is what the scan skips an app by. Fails closed, as `appsNaming` does:
      //   -> { pageId, appId, appUniqueName, apps: [{ uniqueName, savedOnly, appId?, name? }] }   `apps` is empty when no other app names the page
      // It throws `GENPAGE_APPS_UNREADABLE` (`outcome: 'nothing'`: this reads and writes nothing) when the app is not found, when the scan could not run, and when an app's navigation could not be read
      // after the scan was taken again - whether or not another app was found to name the page, since an app that could not be read may hold it too, so no answer can say the page is not shared
      // (`apps` and `unreadableApps` say what was found). `options.waits` is the scan's waits between its tries (default sitemap-pages.js UNREADABLE_RESCAN_WAITS_MS), a seam for tests.
      async sharedWith(pageId, appId, options = {}) {
        const id = guidOf(pageId, 'page');
        const app = guidOf(appId, 'app');
        const sdk = await getSdk();
        const selfUnique = await readAppUniqueName(sdk, app);
        if (!selfUnique) {
          throw genpageError(`could not look for the other apps whose navigation names page ${id}: app ${app} was not found, so it is not known which app is the one the edit is made from. Nothing was changed.`, { code: 'GENPAGE_APPS_UNREADABLE', outcome: 'nothing', pageId: id, appId: app });
        }
        const { rescanWhileUnreadable } = require('./sitemap-pages.js');
        const scan = await rescanWhileUnreadable(sdk, [id], { excludeAppUnique: selfUnique }, { ...(options.waits ? { waits: options.waits } : {}), sleep: (ms) => new Promise((resolve) => ambient.setTimer(resolve, ms)) });
        if (!scan.ok) {
          throw genpageError(`could not look for the other apps whose navigation names page ${id} (${scan.error}). Nothing was changed: an app that names it would be changed by the edit too. Run it again.`, { code: 'GENPAGE_APPS_UNREADABLE', outcome: 'nothing', pageId: id, appId: app });
        }
        const named = (scan.byId.get(id) || []).filter((unique) => String(unique).toLowerCase() !== selfUnique.toLowerCase());
        const apps = named.length ? await appDetails(sdk, named, new Set((scan.savedOnly && scan.savedOnly.get(id)) || [])) : [];
        if (scan.unreadable.length) {
          const who = scan.unreadable.length === 1 ? 'this app' : 'these apps';
          throw genpageError(`could not tell which other apps name page ${id}: the navigation of ${who} could not be read \u2014 ${scan.unreadable.join(', ')} \u2014 and an app that names it would be changed by the edit too. Nothing was changed. Fix or remove ${scan.unreadable.length === 1 ? 'it' : 'them'}, then run it again.`, { code: 'GENPAGE_APPS_UNREADABLE', outcome: 'nothing', pageId: id, appId: app, unreadableApps: scan.unreadable, apps });
        }
        return { pageId: id, appId: app, appUniqueName: selfUnique, apps };
      },

      // The solution a page is to join (`genpage-upload.js --solution`), read BEFORE the page is written, so a name that is no unmanaged solution - or a page table whose
      // component type the environment cannot say - refuses the upload with nothing made (engine/features/pages/solution.js: why a page is added explicitly, and how).
      //   -> { uniqueName, systemSolution: true }                    a system solution (Default, Active, Basic): it holds every component already, so nothing is read and nothing will be added
      //   -> { uniqueName, systemSolution: false, componentType }    the unmanaged solution, as the platform spells its name, and the page table's component type
      // It throws, with a code: SOLUTION_NOT_FOUND, SOLUTION_MANAGED, GENPAGE_COMPONENT_TYPE_UNRESOLVED, or the SDK's own for a read that failed.
      async solutionTarget(uniqueName) {
        const name = String(uniqueName === undefined || uniqueName === null ? '' : uniqueName).trim();
        if (!name) throw genpageError('a solution is named by its unique name, and none was given', { code: 'SOLUTION_NOT_FOUND', outcome: 'nothing' });
        if (isRestrictedSolution(name)) return { uniqueName: name, systemSolution: true };
        const sdk = await getSdk();
        const solution = await readTargetSolution(sdk, name);
        return { uniqueName: solution.uniqueName, systemSolution: false, componentType: await readPageComponentType(requestClientOf(sdk)) };
      },

      // Adds the page to the solution `target` names (solutionTarget's answer): the page's own row, and with it its file rows (AddRequiredComponents). A system solution
      // is not added to. A component the solution holds already is accepted by the platform, so adding a page twice changes nothing. -> { added: true | false }
      async addToSolution(pageId, target) {
        const id = guidOf(pageId, 'page');
        if (!target || target.systemSolution) return { added: false };
        if (!Number.isInteger(target.componentType) || target.componentType <= 0) {
          throw genpageError(`page ${id} cannot be added to solution ${target.uniqueName}: the page table's component type is not known`, { code: 'GENPAGE_COMPONENT_TYPE_UNRESOLVED', outcome: 'nothing', pageId: id });
        }
        await (await getSdk()).addSolutionComponent(pageComponent(id, target.componentType, target.uniqueName));
        return { added: true };
      },

      // The versionnumber of EVERY file row of each page - what the build's publish record compares (host/page-publish-records.js has the measured facts and why this read is the plain one). A page is a
      // `uxagentprojects` row and its `uxagentprojectfiles` rows; one plain query per PAGE_VERSION_CHUNK pages, followed to its last page:
      //   GET /uxagentprojectfiles?$select=uxagentprojectfileid,versionnumber,_uxagentprojectid_value&$filter=_uxagentprojectid_value eq <id> or _uxagentprojectid_value eq <id>
      //   { "value": [ { "uxagentprojectfileid": "...", "versionnumber": 1234567, "_uxagentprojectid_value": "..." }, ... ] }
      // The plain collection is the layer a publish moves AND a draft-only write moves, so a page changed by anyone since the versions were taken shows as a moved version; the SAME read must be used when the
      // versions are recorded and when they are checked, because the unpublished read answers other numbers for a draft and the two would never compare equal.
      //   -> { ok: true, versions: Map<page id (lower case), Map<file row id (lower case), version (digits)> | null> } | { ok: false, error }
      // A page whose rows cannot be taken as ONE consistent set is `null`, "not known": none came back (a page always has file rows), a row with no id, parent or version, a version that is no whole number or
      // too large to be one exactly, or a row listed twice. A read that fails is `ok: false`, never an empty answer.
      async fileVersions(pageIds) {
        const ids = [...new Set((pageIds || []).map((id) => String(id).toLowerCase()))];
        const bad = ids.find((id) => !GUID_RE.test(id));
        if (bad !== undefined) return { ok: false, error: `'${bad}' is not a page id` };
        const versions = new Map(ids.map((id) => [id, new Map()]));
        const unknown = new Set();
        try {
          const sdk = await getSdk();
          for (let at = 0; at < ids.length; at += PAGE_VERSION_CHUNK) {
            const chunk = ids.slice(at, at + PAGE_VERSION_CHUNK);
            const rows = await familiesOf(sdk).records.queryRecords('uxagentprojectfile', {
              select: ['uxagentprojectfileid', 'versionnumber', '_uxagentprojectid_value'],
              filter: chunk.map((id) => `_uxagentprojectid_value eq ${odataGuid(id)}`).join(' or '),
              paginate: true,
            });
            for (const row of rows || []) {
              const parent = row && typeof row._uxagentprojectid_value === 'string' ? row._uxagentprojectid_value.replace(/[{}]/g, '').toLowerCase() : '';
              if (!versions.has(parent)) continue;
              const id = row && typeof row.uxagentprojectfileid === 'string' ? row.uxagentprojectfileid.replace(/[{}]/g, '').toLowerCase() : '';
              const version = row && (typeof row.versionnumber === 'number' ? (Number.isSafeInteger(row.versionnumber) && row.versionnumber >= 0 ? String(row.versionnumber) : '') : row.versionnumber);
              if (!GUID_RE.test(id) || typeof version !== 'string' || !/^[0-9]{1,19}$/.test(version) || versions.get(parent).has(id)) unknown.add(parent);
              else versions.get(parent).set(id, version);
            }
          }
        } catch (error) {
          return { ok: false, error: `could not read the versions of the pages' files: ${messageOf(error)}`, ...codeOf(error) };
        }
        return { ok: true, versions: new Map([...versions].map(([id, files]) => [id, unknown.has(id) || !files.size ? null : files])) };
      },

      // The versionnumber of each page's OWN row (`uxagentprojects`), read as `fileVersions` reads the files' - one plain query per PAGE_VERSION_CHUNK pages, followed to its last page:
      //   GET /uxagentprojects?$select=uxagentprojectid,versionnumber&$filter=uxagentprojectid eq <id> or uxagentprojectid eq <id>
      //   { "value": [ { "uxagentprojectid": "...", "versionnumber": 1234500 }, ... ] }
      // A file row cannot show what the page's row holds - its NAME is there, not in a file - so a page renamed and published from elsewhere moves no file's version. The build's publish record keeps this version
      // beside the files' (host/page-publish-records.js): a write to the row moves it as a write to a file moves that file's, and the SAME plain read must be used when it is recorded and when it is checked.
      //   -> { ok: true, versions: Map<page id (lower case), version (digits) | null> } | { ok: false, error }
      // A page whose row cannot be taken as one known version is `null`, "not known": no row came back (a page that has no published copy has none in the plain read), a row listed twice, a version that is no whole
      // number or too large to be one exactly. A read that fails is `ok: false`, never an empty answer.
      async projectVersions(pageIds) {
        const ids = [...new Set((pageIds || []).map((id) => String(id).toLowerCase()))];
        const bad = ids.find((id) => !GUID_RE.test(id));
        if (bad !== undefined) return { ok: false, error: `'${bad}' is not a page id` };
        const versions = new Map(ids.map((id) => [id, null]));
        const seen = new Set();
        const unknown = new Set();
        try {
          const sdk = await getSdk();
          for (let at = 0; at < ids.length; at += PAGE_VERSION_CHUNK) {
            const chunk = ids.slice(at, at + PAGE_VERSION_CHUNK);
            const rows = await familiesOf(sdk).records.queryRecords('uxagentproject', {
              select: ['uxagentprojectid', 'versionnumber'],
              filter: chunk.map((id) => `uxagentprojectid eq ${odataGuid(id)}`).join(' or '),
              paginate: true,
            });
            for (const row of rows || []) {
              const id = row && typeof row.uxagentprojectid === 'string' ? row.uxagentprojectid.replace(/[{}]/g, '').toLowerCase() : '';
              if (!versions.has(id)) continue;
              const version = typeof row.versionnumber === 'number' ? (Number.isSafeInteger(row.versionnumber) && row.versionnumber >= 0 ? String(row.versionnumber) : '') : row.versionnumber;
              if (seen.has(id) || typeof version !== 'string' || !/^[0-9]{1,19}$/.test(version)) unknown.add(id);
              else versions.set(id, version);
              seen.add(id);
            }
          }
        } catch (error) {
          return { ok: false, error: `could not read the versions of the pages' rows: ${messageOf(error)}`, ...codeOf(error) };
        }
        return { ok: true, versions: new Map([...versions].map(([id, version]) => [id, unknown.has(id) ? null : version])) };
      },

      // What the PUBLISHED copy of a page differs from `args` in: the content a caller that keeps a record of what it published (the build: host/page-publish-records.js) needs to see held before it records a publish.
      //   args: what `update` takes - only the content fields count (the source, and the name, data sources, model and bindings given); an omitted one is the page's own and cannot differ. `specBindings: true`
      //   reads the binding lists as an App Spec's, as `update` does, so the published copy of a page that holds more than a spec states is not reported as differing from it
      //   expected: `{ runtimeSha256 }` - the hash of the compiled output the DRAFT held when it was published (what `create` and `update` answer with `runtimeEvidence: true`); the published copy's compiled output must hash to it
      //   -> { ok: true, differing: [key...], fingerprint, runtimeSha256? } | { ok: false, error }
      // `differing` names the fields whose published value is not the one asked for, in `planEdits`' own words - the one definition of "holds that content", made on the published layer where `update` makes it on the
      // draft - and, given `expected.runtimeSha256`, `compiled output` when the published copy's compiled bytes are not those (or it has none): the runtime is what a record certifies, and the source does not say what
      // runs. It is empty when the published copy holds the content. `fingerprint` is `contentFingerprint` of the content that was asked about, so the caller can hold the answer to the hash it keeps; and given evidence the
      // answer carries `runtimeSha256`, the hash of the compiled output of the published copy it read (null when it has none), so the caller can hold it to the evidence too. `ok: false` is
      // "cannot be told", and never "holds it": a page with no published copy, a read that fails, a page laid out otherwise (see readPublishedPage). The reads are one after another, not one state: a caller that needs
      // them as one reads `fileVersions` and `projectVersions` before and after, and takes the answer only when those agree.
      async publishedDiffers(pageId, args = {}, expected = {}) {
        if (!GUID_RE.test(String(pageId || ''))) return { ok: false, error: `'${pageId}' is not a page id` };
        const id = String(pageId).toLowerCase();
        let fields;
        try {
          fields = contentFieldsOf(args);
        } catch (error) {
          return { ok: false, error: messageOf(error), ...codeOf(error) };
        }
        try {
          const sdk = await getSdk();
          const wantsRuntime = !!expected && typeof expected.runtimeSha256 === 'string';
          const page = await readPublishedPage(sdk, id, { runtime: wantsRuntime });
          if (page === null) return { ok: false, error: `page ${id} has no published copy` };
          const differing = planEdits(fields, page, { specBindings: args.specBindings === true }).map((edit) => edit.key);
          if (wantsRuntime && page.runtimeSha256 !== expected.runtimeSha256) differing.push('compiled output');
          // Given evidence, the answer says which compiled output it read (`runtimeSha256`, null for a copy with none), so a caller can see that the comparison was made: an answer that does not carry it was not about the runtime.
          return { ok: true, differing, fingerprint: fingerprintOf(fields), ...(wantsRuntime ? { runtimeSha256: page.runtimeSha256 } : {}) };
        } catch (error) {
          return { ok: false, error: `could not read the published copy of page ${id}: ${messageOf(error)}`, ...codeOf(error) };
        }
      },

      // Closes the backend and removes the workspace folders it made. Idempotent; it never throws, and the promise it returns never rejects.
      //   - No operation starts after it (`GENPAGE_BACKEND_CLOSED`), and what is removed is what release() removes: the workspaces are
      //     closed first, so an initialization or a read that is still running can neither write into a folder that is about to go nor put
      //     one back after it went - the page source it was reading would be left in the temp directory, with nothing left to remove it.
      //   - The folders go once the storage calls that were already under way have settled. That is at once when there are none - the usual
      //     case, so a caller that does not wait still finds the folder gone - and otherwise when the returned promise settles, which a
      //     caller about to end the process must wait for (emitResult exits it).
      //   - It answers for EVERY workspace this backend made, the ones an earlier discardWorkspaces() started clearing included: it joins that
      //     cleanup instead of forgetting it. The answer is `{ left }`, the folders still on disk - empty once they are all gone. A folder
      //     that could not be removed stays in `left` (a later call tries it again). `waitMs` is the caller's bound: when it runs out
      //     before a cleanup has finished, dispose() answers anyway, with that workspace in `left` - never "done" while one is on disk - and the
      //     cleanup goes on. A caller that ends the process should pass one: a storage call that never settles would otherwise keep it waiting.
      dispose(options) {
        closed = true;
        return release(options && options.waitMs);
      },

      // Ends what the workspaces made so far were doing and removes them - exactly as dispose() does, and with the same answer - but leaves the
      // backend open: the next operation makes a new workspace. For a caller that stops needing the reads it started (a verification pass that
      // gave up on its page reads) and may still be used for another pass.
      discardWorkspaces(options) {
        return release(options && options.waitMs);
      },
    };

    // The workspaces whose cleanup has not finished - each waits for the storage calls that were under way when it was closed - and every workspace
    // this backend made, with whether its folder is gone. release() forgets a workspace the moment it closes it, so without these a later call
    // (dispose() after a discardWorkspaces() whose caller stopped waiting) would see nothing to wait for and answer while the folder, and the page
    // source in it, was still on disk.
    const draining = new Set();
    const retired = [];

    // Closes a workspace's storage and removes its folder once the calls under way have settled (at once when none were).
    function retire({ dir, guard, sdk }) {
      const workspace = { dir, removed: false, done: undefined };
      workspace.remove = () => {
        // The instance is ended before its folder goes (engine/transport/sdk-lifetime.js): by now the storage calls under way have settled.
        disposeSdk(sdk);
        // Windows answers EBUSY/EPERM for a moment while a handle that was just released lets go of a folder.
        try {
          (deps.rmSync || ambient.currentRmSync())(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          workspace.removed = true;
        } catch { /* a folder in the temp directory that cannot be removed is left, and is named in `left` */ }
      };
      retired.push(workspace);
      if (!guard.busy) {
        workspace.remove();
        return;
      }
      workspace.done = guard.settled().then(workspace.remove);
      draining.add(workspace);
      workspace.done.then(() => draining.delete(workspace));
    }

    // Closes the workspaces made so far and removes their folders; the backend itself is not closed (dispose() does that), so an operation that
    // starts afterwards makes a workspace of its own. Closing is what stops the work: the SDK reaches the disk only through its storage, so a
    // closed one rejects every later call - an operation that was under way fails at its next storage call instead of writing, and nothing it
    // does afterwards can put a folder back. The folders are removed once the storage calls that were under way have settled (at once when none
    // were), so a handle is never pulled out from under a write. What it answers is the cleanup of every workspace, not only these (see dispose).
    //   An SDK this backend was lent (deps.sdk) or got from a test seam (deps.createSdk) keeps its workspace somewhere that cannot be closed
    //   from here, so its owner - who removes the folder after this - is given the time the operations still running on it need to end, at
    //   most `deps.drainMs` (10 s, the time the page reads this replaced were given to let go of their folders).
    function release(waitMs) {
      // A throttle that is being waited out is ended: the operation wakes to a closed backend and sends nothing more.
      generation += 1;
      for (const wake of [...sleepers]) wake();
      const workspaces = made.splice(0);
      for (const { guard } of workspaces) guard.close();
      byLanguage.clear();
      // A folder an earlier call could not remove is tried again: what held it may have let go.
      for (const workspace of retired) if (!workspace.removed && !draining.has(workspace)) workspace.remove();
      for (const workspace of workspaces) retire(workspace);
      const waits = [
        ...[...draining].map((workspace) => workspace.done),
        ...((deps.sdk || deps.createSdk) && running.size ? [boundedWait(Promise.allSettled([...running]), deps.drainMs)] : []),
      ];
      const answer = () => ({ left: retired.filter((workspace) => !workspace.removed).map((workspace) => workspace.dir) });
      if (!waits.length) return Promise.resolve(answer());
      const all = Promise.allSettled(waits);
      return (Number.isInteger(waitMs) && waitMs >= 0 ? boundedWait(all, waitMs) : all).then(answer);
    }

    // The operations are counted while they run: what release() waits for on an SDK it does not own. A closed backend refuses them in getSdk,
    // which the two listings reach inside their own try - a listing never rejects (a listing that cannot be read is `{ ok: false, error }`, and a
    // caller decides between creating a page and reusing one on that), so on a closed backend it answers exactly that.
    for (const name of ['enumerateEnv', 'enumeratePages', 'read', 'create', 'update', 'placeInApp', 'removeFromApp', 'describe', 'delete', 'runtimeTypes', 'defaultViews', 'baseLanguage', 'solutionTarget', 'addToSolution', 'fileVersions', 'projectVersions', 'publishedDiffers']) {
      const operation = api[name];
      api[name] = (...args) => {
        const run = operation(...args);
        running.add(run);
        const done = () => running.delete(run);
        run.then(done, done);
        return run;
      };
    }
    return api;
  }

  // `work`, or the end of `ms` (default 10 s), whichever comes first; never rejects, and leaves no timer behind.
  function boundedWait(work, ms) {
    let timer;
    const limit = new Promise((resolve) => { timer = ambient.setTimer(resolve, Number.isInteger(ms) ? ms : 10000); });
    return Promise.race([work, limit]).finally(() => ambient.clearTimer(timer));
  }

  // The default public view of each table in `tables`, as [{ table, viewId }] in the order of the tables, each once - what pac's upload used to pin into an app so that the maker's "/" picker lists the
  // table: the `savedquery` row with `querytype eq 0 and isdefault eq true` (a public view that is the table's default). A table with no default public view is named in `warnings` and left out, never refused.
  // The one definition of "the view to pin", shared by the placement of a page in an app that exists (`viewsToPin`) and by a script that creates an app around a page (apps.js), which has no app yet to ask.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/savedquery
  async function defaultViewsOf(sdk, tables, warnings) {
    const wanted = dataSourcesOf(tables) || [];
    if (!wanted.length) return [];
    const { odataLit } = require('../../contract/odata.js');
    const views = [];
    for (const table of [...new Set(wanted)]) {
      const rows = await familiesOf(sdk).records.queryRecords('savedquery', {
        select: ['savedqueryid'],
        filter: `returnedtypecode eq '${odataLit(table)}' and querytype eq 0 and isdefault eq true`,
        top: 1,
      });
      const id = rows && rows[0] && rows[0].savedqueryid;
      if (id) views.push({ table, viewId: String(id).toLowerCase() });
      else warnings.push(`table ${table} has no default public view to pin into the app, so the maker's "/" picker may not list it`);
    }
    return views;
  }

  // The default public view of each table in `tables` that the app's CURRENT layer does not hold yet, as ids (`pin`), and those it was read to hold (`held`). The layer is the one
  // an edit now would change (a pending write makes a layer of its own, so a membership read of the published one proves nothing); a layer
  // that cannot be read leaves every view to pin - AddAppComponents is additive and re-adding a member is a no-op, so the worst case is
  // one push that changes nothing.
  async function viewsToPin(sdk, appId, tables, warnings) {
    const ids = (await defaultViewsOf(sdk, tables, warnings)).map((view) => view.viewId);
    if (!ids.length) return { pin: [], held: [] };
    const held = await viewsHeldBy(sdk, appId);
    return held ? { pin: ids.filter((id) => !held.has(id)), held: ids.filter((id) => held.has(id)) } : { pin: ids, held: [], unread: true };
  }

  // The ids of the views the app's CURRENT layer holds, or null when that layer cannot be read. The layer is the one an edit now would change, and the one an edit just made wrote.
  //   appmodulecomponent rows of type 26 (savedquery): [{ objectid: '<view id>', componenttype: 26 }]
  // `strict` refuses a list with a row it cannot place, for a caller that says a view is not there.
  async function viewsHeldBy(sdk, appId, { strict = false } = {}) {
    const { currentAppLayer, appComponentRows } = modules.appComponents();
    const layer = requestClientOf(sdk) ? await currentAppLayer(requestClientOf(sdk), appId) : { ok: false };
    if (!layer.ok) return null;
    return new Set((await appComponentRows(sdk, layer.appModuleIdUnique, 26, { strict })).map((row) => String(row.objectid).replace(/[{}]/g, '').toLowerCase()));
  }

  // The apps whose navigation names a page, in either layer: [{ uniqueName, savedOnly, appId?, name? }]. It is the scan the build makes for a page shared across apps (sitemap-pages.js `fetchAppsForPages`: every app's
  // published AND saved navigation, apps never published included), made over EVERY app. It fails closed, as a delete needs it to: a scan that could not run, or that could not read an app's navigation while none
  // that it could read names the page, says nothing about the page being free - an app it could not read may hold it - so that is `GENPAGE_APPS_UNREADABLE`, not an empty answer. An app that IS found to name the
  // page is reported even when others could not be read; the refusal then names those too.
  // The apps are scanned by unique name, which is not what a caller acts on, so each is looked up (best effort: the answer stands without it) for its id and display name - the current layer, so a draft app is found:
  //   GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename&$filter=uniquename eq 'contoso_sales' or ...
  async function appsNaming(sdk, pageId) {
    const { fetchAppsForPages } = require('./sitemap-pages.js');
    const scan = await fetchAppsForPages(sdk, [pageId]);
    if (!scan.ok) {
      throw genpageError(`could not look for the apps whose navigation names page ${pageId} (${scan.error}) \u2014 nothing was deleted: an app that names it would be left pointing at a page that is gone. Run it again.`, { code: 'GENPAGE_APPS_UNREADABLE', outcome: 'nothing', pageId });
    }
    const named = scan.byId.get(pageId) || [];
    if (!named.length) {
      if (scan.unreadable.length) {
        throw genpageError(`page ${pageId} was not deleted: no app that could be read names it, but the navigation of ${scan.unreadable.length === 1 ? 'this app' : 'these apps'} could not be read \u2014 ${scan.unreadable.join(', ')} \u2014 and an app that names it would be left pointing at a page that is gone. Fix or remove ${scan.unreadable.length === 1 ? 'it' : 'them'}, or delete the page in Maker.`, { code: 'GENPAGE_APPS_UNREADABLE', outcome: 'nothing', pageId, unreadableApps: scan.unreadable });
      }
      return [];
    }
    return appDetails(sdk, named, new Set((scan.savedOnly && scan.savedOnly.get(pageId)) || []));
  }

  // The unique name of the app with this id, from its saved layer, or null when no app has it (see `appUniqueName`).
  async function readAppUniqueName(sdk, id) {
    const { collectionRows } = modules.appComponents();
    const rows = await collectionRows(requestClientOf(sdk), `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename&$filter=appmoduleid eq ${odataGuid(id)}`, `app ${id}`);
    const row = (rows || []).find((r) => r && String(r.appmoduleid || '').replace(/[{}]/g, '').toLowerCase() === id && r.uniquename);
    return row ? String(row.uniquename) : null;
  }

  // The apps a scan found by unique name, with the id and display name each is acted on by (best effort: the unique names are the answer, and an id and a name are added when they can be read):
  // [{ uniqueName, savedOnly, appId?, name? }]. `savedOnly` is the set of unique names that hold the page only in the saved layer.
  async function appDetails(sdk, named, savedOnly) {
    const known = new Map();
    try {
      const { odataFilterLiteral } = require('../../contract/odata.js');
      const { collectionRows } = modules.appComponents();
      const filter = named.map((unique) => `uniquename eq ${odataFilterLiteral(unique, { preserveSpelling: true })}`).join(' or ');
      const rows = await collectionRows(requestClientOf(sdk), `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename&$filter=${filter}`, 'the apps that name the page');
      for (const row of rows) if (row && row.uniquename && row.appmoduleid) known.set(String(row.uniquename).toLowerCase(), { appId: String(row.appmoduleid).toLowerCase(), name: row.name });
    } catch { /* the unique names are the answer; an id and a name are added when they can be read */ }
    return named.map((uniqueName) => {
      const found = known.get(String(uniqueName).toLowerCase());
      return { uniqueName, savedOnly: savedOnly.has(uniqueName), ...(found ? { appId: found.appId, ...(typeof found.name === 'string' && found.name ? { name: found.name } : {}) } : {}) };
    });
  }

  // The SHA-256 a page's source, its compiled output and its content fingerprint are named with: the host's optional `hash` port where
  // it gave one (on Node, scripts/host/node/ports/hash.js: the native digest of exactly the bytes engine/support/hash.js reads, so the
  // same digest: over ten times faster on bytes, about twice on text, which is encoded first either way), the engine's own otherwise (a bare V8 isolate). The fingerprint keeps
  // content.js's own default when there is no port, as it always hashed. Declared here, below the operations, so no line above moves.
  // The port's answer is held to the check sha256With applies to a host digest (engine/support/hash.js checkedSha256): one that is not 64 lower-case hex digits, or
  // a promise, is refused. The digests are made at the sites they always were, so at these source/fingerprint sites, a bad answer throws `SUPPORT_BAD_OPTION`; an
  // earlier turn bind remains, and update has already read the page. No page mutation is sent by this invocation before that refusal. A well-formed digest of the
  // wrong bytes cannot be told from here: that stays the provider's responsibility.
  const hostSha256 = hash ? checkedSha256((data) => hash.sha256Hex(data)) : null;
  function sha256Of(data) {
    return hostSha256 ? hostSha256(data) : sha256(data);
  }
  function fingerprintOf(fields) {
    return hostSha256 ? contentFingerprint(fields, hostSha256) : contentFingerprint(fields);
  }

  return { makeGenpageSdk, writeOutcome, PRE_WRITE_REFUSALS, draftOf, readTurnRecord, watchThrottles };
}

module.exports = { createGenpageBackend };
