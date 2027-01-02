'use strict';
// What every SDK this plugin makes is given on top of what its caller names: the decorations of one SDK session, with no host API.
// The host (scripts/host/maker-sdk.js on Node) injects what only it has - the error type, the compiler, the url port, the token redaction,
// the lister of a workspace's leftover files, where a warning goes - and gets back `decorate(create)`: `create` with every decoration
// applied, in the order below. No decoration adds or changes a request; each looks at one kind of request or write and leaves
// every other one as it is.
//
// The compiler. The SDK compiles a page's source whenever a push changes it, and refuses the push without a compiler. It is handed the
// host's, lazily (only a page compile loads it), behind guardPageNesting (engine/support/page-nesting.js): a page nested too deeply to
// compile is refused with a code (PAGE_NESTING_TOO_DEEP), not a bare RangeError. A `typescript` the caller names wins.
//
// The `httpClient` the caller names, innermost first:
//   theme reads   only for a caller that asks (`themeReads`, app.theme, Preview): the strict theme read policy, which the host supplies
//                 (scripts/host/app-theme-reads.js on Node, scoped by each request's view), innermost so it judges an answer exactly as the
//                 service sent it. The SDK made over it is marked, and the theme operations run only on a marked SDK. Every other SDK neither
//                 loads that policy nor sends a read through it.
//   table lists   engine/transport/collection-answers.js: the read of the environment's table list must answer a list. The SDK's findTables()
//                 used to read a 2xx with no `value` list - a sign-in or proxy page, `{}`, `null` - as "no tables", and every caller turns "no
//                 tables" into a conclusion (a table is missing, create it; nothing clashes; delete it). The bundled SDK now refuses such an answer
//                 itself, but as a ConnectionError with no word of what to do; this answers first with TABLES_UNREADABLE and its remedy. Beside it (nameRowTables): a form, view or chart that reads back with no table is handed on under the one the run knows, and a PublishXml of no table is not sent.
//   app header    engine/transport/app-header-writes.js: a PATCH of an app module row whose name or description is not a string - through `patch`,
//                 `patchRaw`, or in a change set sent raw - is refused before it is sent (APP_HEADER_NOT_PLAIN_TEXT). The SDK's push of an app writes
//                 every text its copy holds whenever its own comparison read cannot be made, so the request is the last place to stop one.
// Each refusal is the host's SDK error type, which the bundle rethrows as it is; every other member of the client runs on the client itself.
//
// The `workspaceStorage` the caller names:
//   stored text   engine/transport/stored-text-scrub.js: every text the storage is asked to write has the host's access tokens taken out of it
//                 (the SDK writes each workspace file through `writeTextAtomic` and nothing else, so a token a service repeated in an answer
//                 cannot land in a file).
//   configuration engine/transport/sensitive-configuration.js, outermost, so a sensitive copy never reaches the token scrub's write: the SDK's
//                 copies of environment variables and connection references stay in this session's memory and never reach the storage
//                 (#846/#847). A copy an earlier plugin version left there is never deleted or hidden: one the SDK's own metadata proves clean is
//                 left in place and never used, anything else is refused (WORKSPACE_LEGACY_CONFIGURATION_COPY) at the SDK's first touch of it.
//   The caller's storage stays the wrapper's prototype, so `instanceof` and the SDK's own look for a file-system storage still hold.
//   The folders still holding such leftovers are named in ONE warning per workspace folder per decorator (the host keeps one decorator per
//   process): a build makes several SDKs over one folder, and the maker needs the warning once.
//
// `connectivity: true` asks for the host's Power Apps service client (`powerAppsServiceClient`), made only then; one the caller names wins.
// `themeReads` is the host's client guard (scoped by each request's theme read view), which the build and verify use. The download captures
// a theme through the explicit scope instead - the gate run's `themeRead` facet (engine/gates/gate-run.js), composed for it by
// engine/gates/theme-read-session.js - and so does not ask for `themeReads`. The rules of both are engine/gates/theme-read.js.
//
// THE SDK SESSION ITSELF (openSdkSession, below the decorator): what this plugin adds to the SDK bundle on every session, whoever makes it.
// The bundle splits a session into a connection, solution views of it, ten API families and an authoring session that must be disposed;
// openSdkSession composes them over the host's HttpClient with the raw `dataverse` client the plugin reads through (dataverse-shim.js: its URLs, its
// metadata and solution headers, its same-origin check on a next-page link, its wording of a transport failure, its typed gate refusal,
// its refusal of a missing verb), ONE lifetime for everything it hands out, the remembered collection names, the label language fill,
// the settings, the request port, the guarded-delete mark and the transport views. engine/transport/sdk-facade.js lays these pieces out
// as the retired SDK's one object; the decorator above decorates that object's factory.

const { guardPageNesting } = require('../support/page-nesting.js');
const { guardTableLists, nameRowTables } = require('./collection-answers.js');
const { guardAppHeaderWrites } = require('./app-header-writes.js');
const { scrubStoredText } = require('./stored-text-scrub.js');
const { keepSensitiveConfigurationInMemory, legacyCopyWarning, holdAppRecords, HOLD_APP_RECORD, APP_SENT_RECORD } = require('./sensitive-configuration.js');
const { createPushResultAdapter, markGuardedDeletes, sendsWritesOnce } = require('./push-result.js');
const { REQUEST_PORT, createRequestPort } = require('./request-port.js');
const { FAMILIES, FAMILY_NAMES } = require('../support/sdk-families.js');
const { DISPATCH_RECEIPT, GOVERNED_ANSWER, GOVERNED_EVIDENCE, governedAttempts, closeAttempt, attemptProved, ownRefusal, armPreflight, disarmPreflight, seatWrite, fillSeats, unsentAccount, viewOfCall, publishCallOf, governedOptions } = require('./send-hooks.js');
const {
  createDataverseShim, wordedClient, gateRefusal, GATE_VIEW, isMetadataPath, PLACEMENT, labelledFor, LABELLED_OPERATIONS, assertSessionDeps, KNOWN_SET_NAMES,
} = require('./dataverse-shim.js');
// The write permission's names (write-outcome.js), which dataverse-shim.js has loaded by now.
const { refusedWrite, holdsWritePermission, writeAuthorized, INSTALL_WRITE_PERMISSION, AUTHORIZED_VIEW } = require('./write-outcome.js');

const REQUIRED = ['makeError', 'loadCompiler', 'parseUrl', 'redact', 'listLegacyCopies', 'warn'];

// The key of a recorder's tap (dataverse-requests.js openRecorder); a registered symbol, so this module imports nothing more for it.
const WRITE_TAP = Symbol.for('power-platform-skills.model-apps.write-recorder');
// The key of a view's governed raw publish (`governing`, below): registered, so the build reads it without requiring this module.
const GOVERNED_PUBLISH = Symbol.for('power-platform-skills.model-apps.governed-publish'), REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes'); // the second: the build's reply handler for writes refused because of new metadata (build/writer/steps.js)
// The transport of ONE metadata create (hearing), over the transport `base` its connection already sends through: a Proxy over an empty object of its own, so it holds nothing of `base`
// and no Proxy invariant ties the two. While the SDK checks it (`withTransport` asks for get, post, patch and delete as functions, and put, postRaw, patchRaw as absent or functions) it
// answers the four as forwarders and nothing else, so the check reads nothing of `base`. Once `open`, each member is read from `base` when the SDK reads it - one read, in the order the
// SDK makes it, as on the connection's own transport - and called on `base`. Each write takes a slot of the call's recorder when it is dispatched (`dispatch(exact)`, `exact` for a
// `postRaw` of a `$batch`) and completes it once, with its own response or rejection (dataverse-requests.js openRecorder) and, for an exact one, what the plugin's HTTP client told the
// receipt it carried in a copy of its options (send-hooks.js told). The receipt is carried only when `granted`: the session holds the write permission of a stock apply composition
// (write-outcome.js), so every layer between this transport and the plugin's own client is one that composition chose itself. Without it nothing is carried, so nothing a caller's
// client, wrapper or recorder does or says reaches the recorder as the plugin's account of the send. Only this call's requests go through it, so nothing is matched by contents. A tap
// whose dispatch has a `halted` (insert-outcome.js openIdentityTap) is asked it before each request: the error it answers is that request's failure, and the request is not sent.
const WRITE_VERBS = new Set(['post', 'put', 'patch', 'delete', 'postRaw', 'patchRaw']);
// Where a metadata create takes its tap: after the SDK's own arguments (hearing).
const CREATE_TAP_AT = Object.freeze({ __proto__: null, createTable: 1, createColumn: 2, createColumns: 2, createCustomerColumn: 2, createRelationship: 1 });
// Where a publish takes a recorder's tap: after the SDK's own arguments (watching, in openCheckedSession). A deferred default-view reset takes
// the teardown's tap there too (engine/teardown/reset-publishes.js resetTap), which keeps the definition each view write of the reset carried.
const PUBLISH_TAP_AT = Object.freeze({ __proto__: null, publishArtifacts: 2, publishArtifact: 3, enrichDefaultViews: 3 });
function ownTransport(base, dispatch, granted) {
  let live = false;
  const view = new Proxy({}, {
    get(_, key) {
      if (!live) return ['get', 'post', 'patch', 'delete'].includes(key) ? (...args) => view[key](...args) : undefined;
      const value = Reflect.get(base, key, base);
      if (typeof value !== 'function') return value;
      const refused = () => (dispatch.halted ? dispatch.halted() : null);
      if (!WRITE_VERBS.has(key)) return (...args) => { const e = refused(); return e ? Promise.reject(e) : Reflect.apply(value, base, args); };
      return (...args) => {
        const e = refused(); if (e) return Promise.reject(e);
        const exact = key === 'postRaw' && /\/\$batch$/.test(String(args[0]));
        const done = dispatch(exact);
        // This dispatch's own receipt: how many times it was told, and the last thing it was told - kept for this call alone.
        const heard = { count: 0, last: null };
        if (exact && granted) args[2] = { ...args[2], [DISPATCH_RECEIPT]: (said) => { heard.count += 1; heard.last = said; } };
        const told = () => Object.freeze({ ...heard });
        let out;
        try { out = Reflect.apply(value, base, args); } catch (e) { done('thrown', e, told()); throw e; }
        Promise.resolve(out).then((res) => done('res', res, told()), (e) => done('thrown', e, told()));
        // The answer is judged first (above, registered before this); a tap with an `answer` then says what of it the SDK is handed.
        return dispatch.answer ? Promise.resolve(out).then(dispatch.answer) : out;
      };
    },
    has: (_, key) => live && Reflect.has(base, key),
  });
  return { view, open: () => { live = true; } };
}

/**
 * @param {object} host
 *   makeError(code, message)  the SDK's error for a refusal
 *   loadCompiler()            the TypeScript compiler (called only when a page is compiled)
 *   parseUrl(text, base?)     the url port (engine/ports/url.js)
 *   redact(text)              `text` with the access tokens this process obtained taken out
 *   listLegacyCopies(storage) the sensitive folders of `storage` still holding files an earlier version wrote (names only)
 *   warn(text)                where the maker is told
 *   loadThemeReads()          { guardAppThemeReads(client, makeError), markThemeReadGuarded(sdk, client) }; only for `themeReads`
 *   createServiceClient()     the Power Apps service client; only for `connectivity`
 * @returns {{ decorate: (create: Function) => Function }}
 */
function createSessionDecorator(host) {
  for (const name of REQUIRED) {
    if (!host || typeof host[name] !== 'function') throw new TypeError(`createSessionDecorator: host.${name} is required`);
  }
  const { makeError, loadCompiler, parseUrl, redact, listLegacyCopies, warn, loadThemeReads, createServiceClient } = host;
  // Workspace folders already warned about by this decorator.
  const warned = new Set(), rowTables = new WeakMap(); // the second: the known table of each form, view and chart, by the caller's client (nameRowTables)

  // Telling the maker must never stop an SDK from being made, so a failure is ignored.
  function warnLegacyCopies(storage) {
    try {
      const root = typeof storage.getRoot === 'function' ? storage.getRoot() : null;
      if (typeof root !== 'string' || warned.has(root)) return;
      const folders = listLegacyCopies(storage);
      if (folders.length === 0) return;
      warned.add(root);
      warn(legacyCopyWarning(root, folders));
    } catch { /* the warning is advice; the SDK is made regardless */ }
  }

  function decorate(create) {
    return (options) => {
      const { connectivity, themeReads, ...forSdk } = options || {};
      const made = { typescript: () => guardPageNesting(loadCompiler(), makeError), ...forSdk };
      let themeGuard = null;
      let theme = null;
      if (themeReads && made.httpClient) {
        if (typeof loadThemeReads !== 'function') throw new TypeError('themeReads needs host.loadThemeReads');
        theme = loadThemeReads();
        made.httpClient = themeGuard = theme.guardAppThemeReads(made.httpClient, makeError);
      }
      if (made.httpClient) made.httpClient = guardTableLists(nameRowTables(made.httpClient, rowTables, forSdk.httpClient), makeError);
      if (made.httpClient) made.httpClient = guardAppHeaderWrites(made.httpClient, makeError, { parseUrl });
      if (made.workspaceStorage) {
        const own = made.workspaceStorage;
        made.workspaceStorage = keepSensitiveConfigurationInMemory(scrubStoredText(own, redact), { prototype: own, refuse: makeError });
        warnLegacyCopies(own);
      }
      if (connectivity && made.powerAppsServiceClient === undefined) {
        if (typeof createServiceClient !== 'function') throw new TypeError('connectivity needs host.createServiceClient');
        made.powerAppsServiceClient = createServiceClient();
      }
      const sdk = create(made);
      if (themeGuard) theme.markThemeReadGuarded(sdk, themeGuard);
      return sdk;
    };
  }

  return { decorate };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// EACH MEMBER AS IT IS CALLED. A view binds every member PLACEMENT (support/sdk-families.js) places, as the retired facade bound its methods:
// the family's member is read once when the view is made (a family without it has no such member) and again at each call, as the SDK's
// own callers read it; its label language is filled (labelledFor) or, for planPromotion, its source read through the connection a caller
// hands it; and it is answered as the retired facade answered it - the one synchronous member in the caller's turn, a typed push read back
// into the shape the plugin's callers know, every other one as an async function's promise.

// The retired SDK's `planPromotion(source, input)` took the SOURCE as another SDK made by createMakerSdk and read it through that SDK's connection;
// the SDK's takes the source connection itself. Each compat SDK records its connection here, so a compat SDK given as the source is read
// through its own connection. Anything else goes to the SDK as it is, which refuses a source that is not a connection (INVALID_ARGUMENT,
// nothing sent) as the retired SDK refused one that was not an SDK. The connection rides on the SDK under a symbol (non-enumerable, so a caller
// listing the SDK's members does not see it) rather than in a module-level table, as this file holds no module state.
const CONNECTION = Symbol('compat connection');
// The write permission of a view of the public `withTransport`: none (transportView).
const NONE_HELD = () => null;
const sourceConnection = (args) => [(args[0] && args[0][CONNECTION]) || args[0], ...args.slice(1)];

// The placed member the retired SDK ran synchronously, and still runs so (it validated and threw before any await); every other placed member was async there.
const SYNC_MEMBERS = new Set(['setHeaderAndNavigationRefresh']);
// Adapt typed outcomes (push-result.js): single pushes may throw, batches and enrichment receipts map item by item,
// and an unknown publish is a lost answer. Untyped sessions keep the plain async call.
const PUSH_RESULTS = {
  pushArtifact: { value: (adapter, result) => adapter.single(result, 'pushArtifact') },
  pushPrepared: { value: (adapter, result) => adapter.single(result, 'pushPrepared') },
  pushAll: { value: (adapter, results) => adapter.batch(results), error: (adapter, error) => adapter.batchError(error) },
  publishArtifact: { value: (adapter, result) => adapter.publication(result) },
  publishArtifacts: { value: (adapter, results) => adapter.publication(results) },
  enrichDefaultViews: {
    value: (adapter, answer, args) => adapter.enrichment(answer, args),
    error: (adapter, error) => adapter.enrichmentError(error),
  },
};
// A typed push member answers through ONE `then` on the SDK's own promise, not through an `await` in a second async function,
// which would add jobs before every answer. A synchronous throw still arrives as a rejection.
function settledPush(settle, adapter, live, args) {
  let answer;
  try {
    answer = live(...args);
  } catch (error) {
    return Promise.reject(settle.error ? settle.error(adapter, error) : error);
  }
  return Promise.resolve(answer).then(
    (value) => settle.value(adapter, value, args),
    settle.error ? (error) => { throw settle.error(adapter, error); } : undefined,
  );
}

// The retired facade reported 1033 as its `languageCode` when it was given none. This entry reports the language it was given, and
// nothing when it was given none: a reader that took the 1033 as the SDK's language would label (or read a label) in a language
// nobody resolved. The plugin's readers of the field take its absence as "no language" (a dry-run SDK is made with none, and a
// dashboard settle refuses before it sends anything: host/dashboard-reconcile.js dashboardAdapter).

// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * One SDK session over the SDK bundle, with every behaviour this plugin adds to it: the raw `dataverse` client (dataverse-shim.js), the connection
 * made with `deadlockResend: false` over the worded, write-once, name-remembering transport, ONE lifetime for everything it hands out,
 * each member as it is called, the settings, the request port, the guarded-delete mark, and the transport views. It answers the session's
 * pieces, not a call shape: engine/transport/sdk-facade.js lays them out as the retired SDK's one object, and a caller may take them
 * as they are. The session is its one owner: its families and the settings it was opened with stay inside it, and only the root's
 * `dispose` ends it.
 *
 * @param {object} core     the SDK bundle's exports (createDataverseConnection, withSolution, create*Api, createAuthoringSession, errors)
 * @param {object} deps     `{ parseUrl(text), pushResults, host }` - the host's WHATWG URL parser, which decides whether a next-page link is
 *                          same-origin; the reader of push results (push-result.js createPushResultAdapter, one of its own by default);
 *                          and, optionally, the SDK's host functions (transport/sdk-host.js sdkHostFunctions), handed to every connection
 *                          the session makes
 * @param {object} options  the retired SDK's options (instanceUrl, httpClient, solutionUniqueName, readConcurrency, workspaceStorage, ...)
 * @returns {object} the session's view: `settings` (the view's own copy), `dataverse`, `members` (each placed member as it is called),
 *   `withTransport(wrap)`, another view of the same session; `dispose()` on the session itself only; and, non-enumerable, the request
 *   port under REQUEST_PORT and the session's connection under CONNECTION
 */
function openSdkSession(core, deps = {}, options) {
  // What the facade's factory checks, checked here too and first, in its words: a session opened directly is opened on the same terms.
  // Each of `deps` is read once - the parser before the check, the reader of push results only once the check has passed - and the
  // session is opened with what was read: a getter cannot hand the check one parser and the session another.
  const parseUrl = deps.parseUrl;
  assertSessionDeps(core, parseUrl);
  const pushResults = deps.pushResults;
  const host = deps.host;
  return openCheckedSession(core, { parseUrl, pushResults, host }, options);
}

// openSdkSession without its check, for the facade's factory only (engine/transport/sdk-facade.js), which checked the same bundle and
// parser once, when it was made, as it always did: checking again on each session would read the bundle's constructors again, before
// the caller's options, which a factory never did.
function openCheckedSession(core, { parseUrl, pushResults, host } = {}, options) {
  const adapter = pushResults === undefined ? createPushResultAdapter(core) : pushResults;
  const { typed } = adapter;
  const {
    instanceUrl, httpClient, solutionUniqueName, readConcurrency, workspaceStorage, languageCode, cacheStalenessMs, createRecovery,
    genPageIteration, typescript, collectionLimits, powerAppsServiceClient, powerPlatformApiClient, connectorRuntimeClient, callEntryOf,
  } = options || {};
  // `callEntryOf(client)`: given only by a gate run's composition (engine/gates/session-root.js, theme-read-session.js), the
  // reader of the call entry of a client of that run (createDataverseShim) - for this session's own client and each view's.
  if (callEntryOf !== undefined && typeof callEntryOf !== 'function') throw new core.InvalidArgumentError('callEntryOf must be a function from a client to its call entry.');
  // ONE lifetime for everything this session hands out: the session, every family, the raw `dataverse` client and every view of
  // them. The SDK refuses a disposed session's own calls, but a family or a raw client holds only the transport, so without this a
  // view kept past `dispose` would still send. Families are refused on entry, and every transport (the Dataverse one and each
  // connectivity client) is guarded at the send, so a send the SDK defers or re-sends from a timer is refused too.
  let disposed = false;
  const disposedError = () => new core.SdkError('SESSION_DISPOSED', 'The authoring session was disposed; create a new session.');
  const assertLive = () => {
    if (disposed) throw disposedError();
  };
  // A Proxy rather than a copy of known methods: the client's optional members (postRaw, put, patchRaw) and any marker the host
  // put on it (a request scope) must stay visible exactly as they are, since the SDK and the shim decide what to send by them.
  // Guarding a view's transport (`withTransport`, `exit`) also makes it the transport's exit for an answer a gate run's view gave
  // (it carries GATE_VIEW, which only a build write root's views put on their answers): that view sits outside every worded client, so a
  // refusal it makes reaches the SDK here first - a marked one leaves typed (gateRefusal), or the SDK would word it as a lost answer. Only
  // such an answer is chained: the chain costs a turn of the event loop, and the mark is read on the answer, never on the
  // wrapper, so an ordinary wrapper is touched as it always was and its answer is the very promise it returned, in its turn.
  const gateAnswer = (sent) => { try { return sent instanceof Promise && Object.getOwnPropertyDescriptor(sent, GATE_VIEW)?.value === true; } catch { return false; } };
  const typedExit = (sent) => (gateAnswer(sent) ? sent.then(undefined, (err) => { throw gateRefusal(core, err) || err; }) : sent);
  // The publishes being watched (watching, below): while one is, each write the session's own client is handed takes a slot of its recorder,
  // and each `post` THAT PUBLISH made is governed (send-hooks.js GOVERNED_ANSWER): its options - a copy, never the caller's object
  // (governedOptions) - are marked with the lazy callback the HTTP client asks of an unsuccessful publish answer (transport/governed-answer.js
  // rule). A post is a watched publish's when it says so (publishCallOf: one the SDK makes for it, viewOfCall), or when it is made while a raw
  // publish's `send` is being called (`starting`: governing). Any other post made meanwhile - a direct publish of this session, another view's -
  // is sent and read as if nothing were watched; the watch only counts it, which can make a publish look started, never unstarted. The client
  // asks the callback only of a publish (http-client.js isPublishRequest) that was not answered 2xx, so every other write and every 2xx is
  // sent and read exactly as before, and the classifier is not loaded.
  const watches = new Set();
  let starting = null; const refusals = { retry: null, copyOf: (folder, id) => storage.readText([folder, `${id}.json`]) }; // REFUSED_WRITES; `copyOf`: the workspace's copy as it is on the disk, which waits for no call of the session
  const publishOf = (options) => { const call = publishCallOf(options) || starting; return watches.has(call) ? call : null; };
  const governAnswer = (...args) => require('./governed-answer.js').rule(...args);
  // `watch`: the one publish being watched, when it alone is: the callback then also keeps, on it, what the classifier answered last, and
  // closes the attempt send-hooks.js counts for it (governedAttempts: each start of a send of this post, each ruling of its answer). When
  // others are watched too, each post gets a callback of its own. The mark, once installed, arms a slot for this one handoff (send-hooks.js
  // armPreflight) that the client tells if the publish's first credential cannot be had; it closes as the handoff returns.
  const govern = (args, watch) => {
    const options = args[2] = governedOptions(args[2]);
    const rule = watch ? (res, history, now) => {
      const classed = governAnswer(res, history, now);
      watch.ruled = { status: res.statusCode, classed, history };
      closeAttempt(rule, res, history, classed);
      return classed;
    } : (...forwarded) => governAnswer(...forwarded);
    if (watch) watch.record = governedAttempts(rule);
    return armPreflight(options, rule, options !== null && typeof options === 'object' && Object.isExtensible(options) && Reflect.defineProperty(options, GOVERNED_ANSWER, { value: rule, enumerable: true }));
  };
  const guarded = (client, exit = false, watched = false) => ((client === null || typeof client !== 'object') ? client : new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (watched && WRITE_VERBS.has(key)) {
        return (...args) => {
          assertLive();
          // Each watch counts the writes made while it runs, a write made while another publish is watched as two: one write is its own.
          for (const watch of watches) { if (watch.dispatch) watch.dispatch(false, key, args); watch.writes += watches.size; }
          const publish = key === 'post' && watches.size ? publishOf(args[2]) : null, sole = publish && watches.size === 1 ? publish : null;
          const slot = fillSeats(seatWrite(watches), publish ? govern(args, sole) : null);
          let sent; try { sent = value.apply(target, args); } finally { disarmPreflight(slot); }
          if (sole) Promise.resolve(sent).then((answer) => { sole.final = answer; }, (rejection) => { sole.final = null; sole.rejected = { rejection }; });
          return refusedWrite(refusals, sent, key, args, () => (assertLive(), value.apply(target, args)));
        };
      }
      return exit ? (...args) => { const send = () => (assertLive(), typedExit(value.apply(target, args))); return refusedWrite(refusals, send(), key, args, send); } : (...args) => (assertLive(), value.apply(target, args));
    },
  }));
  const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined));
  // Each table's collection name, kept for this session and its views (one environment): the SDK caches it per client, but each family call makes
  // a fresh client not linked to the connection's caches, so a scan of the other apps asked once per app; remove once the SDK keeps it.
  // Only a settled 2xx naming a valid OData identifier is kept (a failed, lost or malformed lookup is asked again); one in flight is not
  // shared; a platform table's is known (KNOWN_SET_NAMES), so it is never asked. A view remembers ABOVE its wrap (`bare` hands the wrap the transport beneath), so its wrap never sees a lookup not sent.
  const setNames = new Map();
  const bare = new WeakMap();
  // A metadata create (CREATE_TAP_AT), e.g. `createColumns(table, options, tap)`, whose last argument is a tap (a frozen holder of WRITE_TAP, read once as own data:
  // dataverse-requests.js openRecorder, insert-outcome.js openIdentityTap) is made, without that argument, through a schema family of its own over the same connection `over` with a
  // transport of its own (ownTransport), so the writes the tap hears are this call's and no other's. It binds the tap once, and uses only what this view already read where it always
  // read it: `withTransport` as the request port holds it (request-port.js) and `createSchemaApi` as familiesOver read it - no second read of either export. A call without a tap, an
  // SDK without either, or a tap already bound is made as it always was, with the SDK's own arguments alone. `held()` is the write permission the view holds (`view`), read when the
  // call is made and handed to the tap when it is bound: what may be decided of a change set is decided by it.
  const hearing = (member, port, kept, adapt, over, args, direct, held) => {
    let bind;
    try { const own = Reflect.getOwnPropertyDescriptor(Object(args[CREATE_TAP_AT[member]]), WRITE_TAP); bind = own && own.value; } catch { bind = undefined; }
    if (typeof bind !== 'function') return direct(...args);
    const stripped = args.slice(0, CREATE_TAP_AT[member]);
    const authority = held();
    const dispatch = typeof port.withTransport === 'function' && typeof kept.schema === 'function' ? bind(authority) : null;
    if (typeof dispatch !== 'function') return direct(...stripped);
    let tap;
    const granted = writeAuthorized(authority);
    const own = port.withTransport(over, (transport) => (tap = ownTransport(transport, dispatch, granted)).view);
    const api = Reflect.apply(kept.schema, core, [own]);
    tap.open();
    return api[member](...(adapt ? adapt(stripped) : stripped));
  };
  // A `publishArtifacts(items, options, tap)` or `publishArtifact(type, id, options, tap)` whose last argument is a recorder's tap is made without it, while the tap's recorder hears
  // each write the session's own client is handed (`guarded`, `watched`): a slot that is never completed, so a write of another call made meanwhile is counted too - which can only make
  // a publish look started, never unstarted. The build asks it whether the publish was refused before anything was sent (write-outcome.js publishUnstarted). Each write is handed to the
  // tap's dispatch with its verb and arguments, which a reset's tap reads for the definitions it wrote. A view of the public `withTransport` binds nothing: its wrap is a caller's and
  // may send by another client, so nothing it does is heard as the session's. A call without a tap, or with one already bound, is made as it always was. The call itself is made through
  // a view of the session whose every `post` says whose it is (`over`: viewOfCall), so the client governs it alone.
  const watching = (at, args, direct, held, heard, over) => {
    let bind;
    try { const own = Reflect.getOwnPropertyDescriptor(Object(args[at]), WRITE_TAP); bind = own && own.value; } catch { bind = undefined; }
    if (typeof bind !== 'function') return heard && starting ? over(starting, args) : direct(...args);
    const stripped = args.slice(0, at);
    const dispatch = heard ? bind(held()) : null;
    if (typeof dispatch !== 'function') return direct(...stripped);
    const watch = { dispatch, owner: args[at] };
    return watchedWhile(watch, () => over(watch, stripped));
  };
  // A governed publish whose run made exactly ONE write - its own `post`, while no other publish was watched - and whose post the HTTP client
  // answered with a 401 the classifier found definitive (a refusal before it ran, after no send in doubt), is handed back failed with that
  // known (send-hooks.js GOVERNED_EVIDENCE): on the post's own answer - the object a raw publish returns or throws under PUBLISH_RESPONSE
  // (managed/table-publish.js, managed/app-components.js) - and on the failure it rejects with or each target's `publish.error` its result
  // carries. A body that is not a JSON object, or none, carries no send history (http-client.js `deliver` puts it on an object body), so
  // without this the build's stop could not tell that 401 from one that proves nothing. The post's own answer must be that 401: a later
  // success, a lost answer, a 401 after a send in doubt or any second write proves no refusal. Marked here, before the caller that awaits
  // the publish runs: this reaction was registered first. Nothing else of the failure changes; a success is not touched.
  const refusedBeforeItRan = (watch) => watch.writes === 1 && watch.final !== null && typeof watch.final === 'object' && watch.final.status === 401
    && watch.ruled !== undefined && watch.ruled.status === 401 && watch.ruled.classed === 'definitive' && watch.ruled.history !== null
    && typeof watch.ruled.history === 'object' && watch.ruled.history.earlierAmbiguous === false;
  const settled = (failure) => {
    if (failure === null || typeof failure !== 'object' || ![failure.status, failure.statusCode].includes(401) || !Object.isExtensible(failure)) return;
    if (!Object.prototype.hasOwnProperty.call(failure, GOVERNED_EVIDENCE)) Object.defineProperty(failure, GOVERNED_EVIDENCE, { value: 'definitive' });
  };
  const watchedWhile = (watch, run) => {
    Object.assign(watch, { writes: 0, observed: 0, slots: [] });
    watches.add(watch);
    const done = (outcome, failed) => {
      watches.delete(watch);
      const answered = refusedBeforeItRan(watch);
      // A 401 whose fresh credential could not be had (http-client.js: the 401 is classed, THEN the fresh credential asked for) rejects the
      // post with the credential's failure, not the 401: the refusal came before the publish ran, all the same. It is kept for this
      // invocation's owner alone, never on the failure, and only when the post was this run's one write, it rejected, and its latest attempt
      // closed as a whole, definitive 401 after no send in doubt (send-hooks.js attemptProved). Every invocation is told, so an owner handed
      // to a second one proves nothing.
      const proved = !answered && watch.writes === 1 && watch.final === null && watch.rejected !== undefined && attemptProved(watch.record);
      ownRefusal(watch.owner, proved ? { rejection: watch.rejected.rejection, outcome, failed } : unsentAccount(watch, outcome, failed));
      if (!answered) return;
      settled(watch.final);
      if (failed) settled(outcome);
      else for (const result of [].concat(outcome)) if (result !== null && typeof result === 'object' && result.publish) settled(result.publish.error);
    };
    let out;
    try { out = run(); } catch (e) { watches.delete(watch); ownRefusal(watch.owner, null); throw e; }
    Promise.resolve(out).then((value) => done(value, false), (error) => done(error, true));
    return out;
  };
  // The build's own RAW publishes (its tables before the app, its app after the tables are pinned: build/writer/run-publish-app.js), sent
  // through the request port rather than an SDK publish: what `send()` starts as it is called - a request, or an SDK publish - is governed,
  // with no recorder. A `send` that waits first makes its request through what it is handed, `own(() => <the request>)`, bound to this
  // publish: a post made later and not so is nobody's. A view of the public `withTransport` governs nothing: `send()` runs as it would without this.
  const started = (watch, send) => { const outer = starting; starting = watch; try { return send((post) => started(watch, post)); } finally { starting = outer; } };
  const governing = (heard) => (send) => { const watch = { dispatch: null, owner: send }; return heard ? watchedWhile(watch, () => started(watch, send)) : send((post) => post()); };
  const remembered = (transport) => {
    const view = new Proxy(transport, { get(target, key) {
      const value = Reflect.get(target, key, target);
      return key !== 'get' || typeof value !== 'function' ? value : (url, ...rest) => {
        const asked = /\/EntityDefinitions\(LogicalName='([^']*)'\)\?\$select=EntitySetName$/.exec(url); if (!asked) return value.call(target, url, ...rest);
        const name = Object.hasOwn(KNOWN_SET_NAMES, asked[1]) ? KNOWN_SET_NAMES[asked[1]] : setNames.get(url); if (name) return Promise.resolve({ status: 200, headers: {}, body: { EntitySetName: name } });
        const sent = value.call(target, url, ...rest);
        Promise.resolve(sent).then((a) => a?.status >= 200 && a.status < 300 && /^[A-Za-z_]\w*$/.test(a.body?.EntitySetName ?? '')
          && setNames.set(url, a.body.EntitySetName), () => {});
        return sent;
      };
    } });
    bare.set(view, transport);
    return view;
  };
  const liveClient = guarded(httpClient, false, true);
  // The connectivity family's clients, one per audience. Each is the host's own and never goes through the Dataverse transport.
  const auxiliary = Object.fromEntries(Object.entries(defined({ powerAppsServiceClient, powerPlatformApiClient, connectorRuntimeClient }))
    .map(([name, client]) => [name, guarded(client)]));
  // The retired SDK took every option on one object; the SDK refuses a connection binding with any key it does not know, so each option goes to the
  // one piece that owns it.
  // The connection's transport is the guarded client worded as the retired SDK worded a transport failure (`wordedClient`); the lifetime
  // guard's own refusal is an SdkError, which the wording passes through unchanged. A bundle that answers typed outcomes is handed a
  // client that sends each write once (push-result.js sendsWritesOnce); on any other the client is the same object.
  // `deadlockResend: false`: the host's transport is the one layer that re-sends a SQL deadlock victim (engine/transport/http-client.js), so
  // the SDK sends each request once and hands the answer back; with both on, a deadlock that never clears cost their product.
  // `host`: the SDK's host functions (transport/sdk-host.js sdkHostFunctions), so the SDK reads no global for a URL, an id, the time or a
  // wait. They are an embedding host's (engine/index.js). On the command line a session is handed a host of the digest alone only when
  // it opts in (transport/sdk-facade.js `hostHash`: an apply's two build bases and its page backend, scripts/host/build-root-bases.js); a
  // session opened with no host - every other command line session, its native runs, and a test's - leaves the SDK on its own
  // defaults, the globals and its own digest.
  const base = core.createDataverseConnection({ instanceUrl, httpClient: remembered(wordedClient(core, sendsWritesOnce(liveClient, typed))), deadlockResend: false, ...(readConcurrency !== undefined ? { readConcurrency } : {}), ...(host !== undefined ? { host } : {}) });
  const connection = solutionUniqueName ? core.withSolution(base, solutionUniqueName) : base;
  const { storage, hold, sent, release } = holdAppRecords(workspaceStorage);
  const session = core.createAuthoringSession(connection, defined({
    workspaceStorage: storage, languageCode, cacheStalenessMs, createRecovery, genPageIteration, typescript, collectionLimits,
  }));
  // The settings the session was opened with, its own: the raw client and the request port read them, and each view hands its caller a
  // copy, so a caller that changes what it was handed changes nothing else (as a change to the retired facade's field changed nothing).
  const settings = Object.freeze({
    // Read by the plugin from the retired facade's (TypeScript-private) fields.
    languageCode,
    readConcurrency: readConcurrency === undefined ? 1 : readConcurrency,
  });
  const labelled = labelledFor(languageCode);
  // Each connectivity client as the SDK is given it: worded as the retired SDK worded its transport failures, with only the verbs it has.
  const worded = (clients) => Object.fromEntries(Object.entries(clients)
    .map(([name, client]) => [name, wordedClient(core, client, { fillRequired: false })]));
  // `kept.schema`: the createSchemaApi this read, for a call of one view that needs a schema family of its own (hearing).
  const familiesOver = (over, clients, kept = {}) => ({
    schema: Reflect.apply(kept.schema = core.createSchemaApi, core, [over]),
    records: core.createRecordsApi(over),
    security: core.createSecurityApi(over),
    webResources: core.createWebResourcesApi(over),
    appSettings: core.createAppSettingsApi(over),
    solutions: core.createSolutionsApi(over),
    discovery: core.createDiscoveryApi(over),
    // The retired SDK built its connectivity router from the same options; the SDK takes the clients when the family is made. An absent client
    // fails the call that needs it, as in the retired SDK. A view passes its own wrapped clients here (see `transportView`).
    connectivity: core.createConnectivityApi(over, worded(clients)),
    // The retired SDK inspected in its languageCode; the SDK takes it from the family's options.
    inspection: core.createInspectionApi(over, defined({ languageCode })),
    // The retired SDK planned a promotion with its own service clients as the target's connectivity and its collection limits as the
    // read budget; one promotion family per session keeps the plans it issued on that session, as the retired SDK kept them on its facade.
    promotion: core.createPromotionApi(over, defined({
      targetConnectivity: worded(defined({ powerAppsServiceClient: clients.powerAppsServiceClient, powerPlatformApiClient: clients.powerPlatformApiClient })),
      collectionLimits,
    })),
  });
  // `held`: the write permission of the view (hearing) - the session's own for the session and every view the engine derives of it
  // (AUTHORIZED_VIEW), none for a view of the public `withTransport` (transportView). `heard`: whether a publish made through the view is
  // watched (watching) - false for a view of the public `withTransport` and every view derived of one.
  const view = (sessionLike, over, client, clients, held, heard) => {
    const kept = {};
    const families = { session: sessionLike, ...familiesOver(over, clients, kept) };
    const dataverse = createDataverseShim(core, { instanceUrl, httpClient: client, solutionUniqueName, readConcurrency: settings.readConcurrency, parseUrl, callEntryOf });
    const sessionView = {
      settings: { ...settings },
      dataverse,
      members: {},
      withTransport: (wrap) => transportView(sessionLike, over, client, clients, wrap, NONE_HELD, false),
    };
    Object.defineProperty(sessionView, AUTHORIZED_VIEW, { value: (wrap) => transportView(sessionLike, over, client, clients, wrap, held, heard) });
    const port = createRequestPort(core, { instanceUrl, httpClient: client, solutionUniqueName, readConcurrency: settings.readConcurrency, callEntryOf, host, kept: dataverse, worded: (transport) => wordedClient(core, transport) });
    Object.defineProperty(sessionView, REQUEST_PORT, { value: port });
    Object.defineProperties(sessionView, { [GOVERNED_PUBLISH]: { value: governing(heard) }, [HOLD_APP_RECORD]: { value: hold }, [APP_SENT_RECORD]: { value: sent }, [REFUSED_WRITES]: { value: refusals } });
    const familyMembers = Object.fromEntries(FAMILY_NAMES.map((family) => [family, {}]));
    for (const [family, members] of Object.entries(PLACEMENT)) {
      const api = families[family];
      for (const member of members) {
        if (typeof api[member] !== 'function') continue;
        const adapt = member === 'planPromotion' ? sourceConnection : labelled[member];
        const direct = adapt ? (...args) => api[member](...adapt(args)) : (...args) => api[member](...args);
        const call = CREATE_TAP_AT[member] ? (...args) => hearing(member, port, kept, adapt, over, args, direct, held)
          : PUBLISH_TAP_AT[member] ? (...args) => watching(PUBLISH_TAP_AT[member], args, direct, held, heard, (watch, own) => viewOfCall((wrap) => core.withSessionTransport(sessionLike, wrap), watch)[member](...own)) : direct;
        // The retired facade's methods were async functions, so a refused argument arrived as a REJECTED promise; several SDK families
        // check their arguments before they return one, and throw. A caller that chains `.catch` or collects promises would then
        // fail outside its handler, so the call is made inside an async function. The one retired member that threw synchronously
        // keeps doing so. The session refuses its own calls once disposed; every other family's member is refused the way it
        // would fail at the send: as a rejected promise.
        const live = (...args) => (family !== 'session' && disposed ? Promise.reject(disposedError()) : call(...args));
        const settle = typed ? PUSH_RESULTS[member] : undefined;
        sessionView.members[member] = SYNC_MEMBERS.has(member) ? live
          : settle ? (...args) => settledPush(settle, adapter, live, args)
            : async (...args) => live(...args);
        familyMembers[family][member] = sessionView.members[member];
      }
    }
    // The same bound members by the family the SDK places each in (engine/support/sdk-families.js familiesOf): a caller that reads a
    // member where the SDK places it calls the very function `members` holds, so it is refused, answered and filled in as it always was.
    // A member the bundle's family lacks is absent here too. Non-enumerable, as the connection is: a caller listing the view does not see it.
    // Configurable, unlike the connection: a Proxy over the view may answer only a non-configurable property's own value, and a wrapper
    // that answers its members differently (a lease's fence: engine/gates/build-ports.js) must answer families that hold its members.
    // Frozen, the map and each family: the families are the engine's own, so nothing a caller is handed can put a member in one or take
    // one out (a wrapper answers a member differently by publishing its own map: support/sdk-families.js).
    for (const family of FAMILY_NAMES) Object.freeze(familyMembers[family]);
    Object.freeze(familyMembers);
    Object.defineProperty(sessionView, FAMILIES, { value: familyMembers, configurable: true });
    Object.defineProperty(sessionView, CONNECTION, { value: over });
    markGuardedDeletes(sessionView, typed); // push-result.js guardedDeletesOf
    return sessionView;
  };
  // `withTransport(wrap)`: the same session, every request of which goes through `wrap(transport)` - the session's (the SDK's
  // `withSessionTransport`: same workspace, locks, caches and lifetime), every family's (the SDK's `withTransport`: same connection owner
  // and write notices), the `dataverse` client's and each connectivity client's. This is how a caller gives ONE operation a context, such as a write
  // permit, by holding the view rather than by ambient state: a request sent through the view carries it, one sent through the
  // session it came from does not, however the two interleave. `wrap` is called once per piece, so it must build a fresh wrapper each
  // time and keep no state of its own. A view has no `dispose`: it shares the lifetime of the session it came from, and is refused with
  // it. A view of `withTransport` holds no write permission, whatever its session holds: its `wrap` is a caller's, so a change set sent
  // through it passes a layer no stock composition chose (write-outcome.js). The engine derives a view of its own over one of its own
  // layers through AUTHORIZED_VIEW, which keeps the session's.
  const transportView = (sessionLike, over, client, clients, wrap, held, heard) => {
    assertLive();
    if (typeof core.withTransport !== 'function' || typeof core.withSessionTransport !== 'function') {
      throw new core.SdkError('SDK_NO_TRANSPORT_VIEW', 'withTransport needs an SDK bundle that exports withTransport and withSessionTransport.');
    }
    if (typeof wrap !== 'function') throw new core.InvalidArgumentError('withTransport needs a function from a transport to a transport.');
    // The lifetime guard goes OUTSIDE every wrapper too: a wrapper may unwrap what it is handed (`scopedClient` re-bases on the
    // client under a scope it finds), so a guard left only underneath it could be skipped.
    const guardedWrap = (transport) => guarded(wrap(bare.get(transport) || transport), true);
    const liveRemembered = (transport) => remembered(guardedWrap(transport));
    // The SDK checks what `wrap` returns for its own two pieces; the `dataverse` client's is checked here, before anything is sent.
    const wrapped = guardedWrap(client);
    if (!wrapped || typeof wrapped.get !== 'function' || typeof wrapped.post !== 'function') {
      throw new core.InvalidArgumentError('withTransport: wrap must return a transport (get, post, patch, delete).');
    }
    // Each connectivity client is wrapped on its own, never merged into one: each serves its own audience (and token), so a request
    // must still reach the client of the audience it was made for.
    const wrappedClients = {};
    for (const [name, auxClient] of Object.entries(clients)) {
      const own = guardedWrap(auxClient);
      if (!own || typeof own.get !== 'function') throw new core.InvalidArgumentError(`withTransport: wrap must return a transport for ${name}.`);
      wrappedClients[name] = own;
    }
    return view(core.withSessionTransport(sessionLike, liveRemembered), core.withTransport(over, liveRemembered), wrapped, wrappedClients, held, heard);
  };
  // The session's write permission: none until the stock composition that made the session installs the one it minted, once
  // (INSTALL_WRITE_PERMISSION, write-outcome.js); a session any other code makes never holds one.
  let permission = null;
  const root = view(session, connection, liveClient, auxiliary, () => permission, true);
  Object.defineProperty(root, INSTALL_WRITE_PERMISSION, { value: (minted) => {
    if (permission !== null || !holdsWritePermission(minted)) throw new TypeError('A session holds one write permission, installed by the composition that made it.');
    permission = minted;
  } });
  // The retired SDK had no lifecycle; an SDK session holds its storage until disposed (a second session on the same storage object is refused
  // with SESSION_STORAGE_IN_USE). A caller that drops a session without disposing keeps that storage object claimed.
  root.dispose = () => {
    disposed = true; session.dispose(); // refused while work of the session is under way (SESSION_IN_USE): it is not disposed then, and what it holds stays held
    release();
  };
  return root;
}

module.exports = { createSessionDecorator, openSdkSession, openCheckedSession, CONNECTION, LABELLED_OPERATIONS, isMetadataPath, INSTALL_WRITE_PERMISSION, AUTHORIZED_VIEW, GOVERNED_PUBLISH };
