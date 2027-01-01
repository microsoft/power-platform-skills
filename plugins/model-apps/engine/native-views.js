'use strict';
// What a NATIVE operation (one whose work runs in the engine, `native: true` in its descriptor) is handed instead of a legacy port:
// the host's invocation ports, composed once, and the narrow views over them its run uses. Split from create-with-profile.js, which
// decides WHEN these are made; this file decides WHAT they are.
//
// The invocation is the host's, per call, beside the request (run()'s second argument, `hooks.invocation`) - never request data:
//   { ports, target, deadlineMs, maxResponseBytes, app, reading? }
//     ports             the host's ports (engine/ports/*): sources over the output folder, sdk, http (engine credentials, the
//                       'dataverse' audience; or HOST-SIGNED READS, transport/host-signed-run.js), clock, entropy, cancel, url,
//                       storage, staging, and compiler where it has one;
//     target            the environment URL the run is pinned to;
//     deadlineMs        the invocation's one absolute deadline, in the clock port's domain (transport/run-transport.js);
//     maxResponseBytes  the most one Dataverse answer may hold;
//     app               the host's selection, `{ uniqueName, appId? }`: the app it opened the run for (read/app-selection.js);
//     reading           a LOCAL host only: how its older socket was read (transport/legacy-request.js takeReading), so the run's
//                       client reads, waits and resends as the command line's did;
//     managed           a LOCAL host only: the explicit managed download's restore, `{ restore(args) }` (read/app-selection.js).
// Each member is read once, as an own data property. A missing or misshapen invocation is no ports: the run is refused by the
// first need nothing offers.
//
// admitNative (admission, before any port is called): the ports composed ONCE (ports/capabilities.js composeHost reads each port's
// declarations and method shapes and calls nothing), and the operation's admission needs (ports/requirements.js) met by what that
// composition offers - else the first unmet need, by name. The cancel signal and the URL parser are no capability a requirement
// names, but every native run needs both, so either missing is refused the same way; and so is a missing or misshapen selection,
// as the capability 'selection' where its row's rule requires one (NATIVE_RUNS `selection`).
//
// openNative (dispatch, the run admitted): the composition the admission judged, and nothing read again. The run is handed only the
// members its descriptor's `views` declare (contract/native-views.js), each group frozen with no prototype; what there is to declare -
//   tokens    the run's tokens (tokens.js), over the http port's tokens and the invocation's clock (ports/credentials.js), each noted
//             in the run's redaction scope, so the engine answers IDENTITY_CHANGED as for any credentialed run;
//   session   `read(use, { prepare })`: the session root (gates/session-root.js) over the run transport (transport/run-transport.js)
//             and the decorated SDK factory, bound to the declaration the ENGINE computes from the input - never one the
//             operation writes. `use` gets a third argument, `bindApp({ appId?, uniqueName? })`: the run's binding to the selection;
//             it answers false once a part names another app. A run that reads records, or whose answer names the environment it
//             read (NATIVE_RUNS `origin`), gets a fourth, the run's canonical origin (transport/run-transport.js `origin`);
//   prior     `capture()`: the earlier app-spec.json, captured once through the sources port (read/prior-snapshot.js);
//   staging   `open()`, a staging publication (read/staging-publish.js) over the taken staging port, its commit bounded by the
//             invocation's cancel signal and refused (APP_NOT_BOUND) unless the read was bound to the selection;
//   compiler  `ensure()` loads the page compiler only once a read needs it, and only when the operation's later need for it
//             (requirements.js LATER, point 'metadata') is met; `parser()` answers it once loaded, else throws the code a page
//             reader takes for "no parser" (PAGE_PARSER_UNAVAILABLE);
//   records   `list(prefix)` and `read(name)`: the page-ownership records a build kept (contract/page-ownership-names.js), READ-ONLY,
//             over whatever records port the host offers (a read-only one, or a full store of which only read and list are ever
//             called) - see recordsView below;
//   managed   `offered()` whether this run's session was made for a managed restore (the input asks for one and the local host
//             handed one: gates/session-root.js `managed`), and `restore(args)` the host's restore, called inside that session.
// WHAT EACH OPERATION IS HANDED is its own row of NATIVE_RUNS, looked up by the operation's id (an operation with no row is the
// engine's defect, refused before anything is read): its input fact for admission, its scratch storage (the host's, or a private
// in-memory one the host never sees - no disk, no temp folder), the views it may be offered, its session declaration's family, and
// whether it reads records. A view an operation declares that its row does not offer is refused when its views are made.
// Beside the views, openNative answers `published()`: what the run's staging publication is known to have done, read from the
// publication the view opened - evidence the INVOCATION owns, never the operation's answer - as publicationFacts, null while
// nothing was published. The engine settles every answer of the run with it (withPublication): once a commit was dispatched, no
// failure, refusal or fallback says the run changed nothing, and each carries the facts as `error.publication`; a success is read
// once into an owned plain copy, must name exactly that publication, and is delivered as that copy with the publication rebuilt
// from the evidence (ownedSuccess), or it is settled as a failure with the facts. It answers `fault()` too:
// the read session's first fault (gates/session-fault.js), which the engine asks once the operation returned or threw - a faulted
// run is a failure with that fault (faultFailure), whatever the operation answered.

const { CODES, engineError, SESSION_FAULT_CODES } = require('./errors.js');
const { clonePlain } = require('./support/clone.js');
const { composeHost } = require('./ports/capabilities.js');
const { missingAtAdmission, missingLaterAt } = require('./ports/requirements.js');
const { composeTokenSource } = require('./ports/credentials.js');
const { createTokenCache, tokensForCall } = require('./tokens.js');
const { createSessionDecorator } = require('./transport/sdk-session.js');
const { createMakerSdkFactory } = require('./transport/sdk-facade.js');
const { answersTypedOutcomes } = require('./transport/push-result.js');
const { createRunTransport } = require('./transport/run-transport.js');
const { createSessionRoot } = require('./gates/session-root.js');
const { dataverseOrigin } = require('./contract/dataverse-origin.js');
const { openStagingPublish, failureOutcome, publicationFacts } = require('./read/staging-publish.js');
const { capturePriorSpec, LOCAL_PRIOR_SPEC_MAX_BYTES } = require('./read/prior-snapshot.js');
const { selectionByRule, createAppBinding, boundPublish, own, recordLimitsOf, recordFolderOf, managedPortOf, restoredIdsOf } = require('./read/app-selection.js');
const { NATIVE_VIEWS } = require('./contract/native-views.js');
const { recordChecks } = require('./gates/record-checks.js');
const { createMemoryStoragePort } = require('./transport/memory-storage-port.js');
const { SESSION_CLOSED } = require('./transport/read-only-session.js');
// The run views, the selection and every capability a native refusal may name, as data an engine reads when it is built.
const { RUN_VIEWS, SELECTION, NATIVE_CAPABILITY_NAMES } = require('./support/capability-names.js');
const HOSTED_KEYS = Object.freeze(['ports', 'target', 'deadlineMs', 'maxResponseBytes', 'app']); // what a hosting host hands; the rest is a local one's
const INVOCATION_KEYS = Object.freeze([...HOSTED_KEYS, 'reading', 'recordLimits', 'recordFolder', 'managed']);
// How long the session root waits, per wait, for work to drain once a run is closed or cancelled.
const DRAIN_MS = 30000;

function deepFreeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}
// Each native operation's row (see the header). `input` is the admission fact (requirements.js): app.read reads the earlier spec
// from the output folder; the teardown preview is handed its spec inline. `scratch` 'host' takes the host's storage port; 'memory'
// a private in-memory one, made per run. `theme` says whether the session's family reads the theme, from the input. `session: 'once'`
// seals the run's read session after its first entry: a second `session.read` - while the first runs, or after it - is refused
// (SESSION_CLOSED, kept as the run's fault) and opens nothing, so a captured entry point can never reopen reads the run has closed.
// app.read's row has no such member and its session entry is exactly what it was.
// `selection`: what the run is bound to (read/app-selection.js selectionByRule) - 'invocation', the host's `app`; or 'none', with
// `namedApp(input)`. app.teardown.plan binds its run by the selection (`boundApp`, `bindApp`), so it cannot take none until its binding
// comes from its input. app.list looks for an app, so it takes none, and a host that hands one is refused: it is handed a read session
// alone, whose `bindApp` binds nothing, and never a publication.
// `ownReads`: its session is held to reads made for the one run (transport/hosted-reads.js), not to a list of the operation's.
// `data.plan` and `app.list` are a hosted engine's only (operations/catalog `hostedModule`): the command line's are no native runs. Both forms of
// `app.teardown.plan` are native, so its hosted one, which reads no page-ownership record, has a row of its own (HOSTED_TEARDOWN_PLAN).
const NATIVE_RUNS = deepFreeze(Object.assign(Object.create(null), {
  'app.read': {
    input: 'folder', scratch: 'host', records: false, selection: 'invocation',
    views: ['session.read', 'prior.capture', 'staging.open', 'compiler.offered', 'compiler.ensure', 'compiler.parser', 'managed.offered', 'managed.restore'],
    theme: (input) => input.includeCapabilities === true,
  },
  'app.teardown.plan': {
    input: 'inline', scratch: 'memory', records: true, session: 'once', selection: 'invocation',
    views: ['session.read', 'records.list', 'records.read'],
    theme: () => false,
  },
  'data.plan': {
    input: 'inline', scratch: 'memory', records: false, origin: true, selection: 'invocation',
    views: ['session.read'],
    theme: () => false, ownReads: true,
  },
  'app.list': {
    input: 'inline', scratch: 'memory', records: false, selection: 'none',
    views: ['session.read'],
    theme: () => false, ownReads: true,
  },
}));
const HOSTED_TEARDOWN_PLAN = deepFreeze({ input: 'inline', scratch: 'memory', records: false, session: 'once', origin: true, selection: 'invocation', views: ['session.read'], theme: () => false, ownReads: true });
// The row of a native operation: an own member only, so nothing inherited or unlisted is ever a row. `hosted`: a hosted engine's
// run, of an operation's hosted form when it has one. The two rows of app.teardown.plan are admitted alike (admitNative).
function nativeRun(id, hosted = false) {
  if (id === 'app.teardown.plan' && hosted) return HOSTED_TEARDOWN_PLAN;
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(NATIVE_RUNS, id)) throw new TypeError(`no native run for operation ${JSON.stringify(id)}`);
  return NATIVE_RUNS[id];
}

/**
 * What a hosting host is told of a native operation's row (NATIVE_RUNS), for the schema it reads (.github/hosting-package/engine-schema.js):
 * how the operation takes its input, whether its scratch storage is the host's or the engine's own, whether it is bound to an app, and the
 * members of its invocation.
 */
const hostedRun = (id) => { const { input, scratch, selection } = nativeRun(id); return Object.freeze({ input, scratch, selection, invocation: HOSTED_KEYS }); };

// A row's selection rule over the invocation's `app` (`given`, read once as own data) and the operation's `input`: { selection }
// (null for a run that takes none), { refusal } for a missing capability, or { invalid } (read/app-selection.js selectionByRule).
function selectionRefusal(row, given, input) {
  const namedApp = own(row, 'namedApp');
  const chosen = selectionByRule(own(row, 'selection'), given, () => (typeof namedApp === 'function' ? namedApp(input) : null));
  return chosen.missing ? { refusal: { capability: SELECTION, why: 'which this host did not supply' } } : chosen;
}

/**
 * Admit a native run: compose the invocation's ports once and judge the operation's admission needs against them.
 * @param {{ id: string }} op
 * @param {unknown} invocation the host's `hooks.invocation`, already read once
 * @param {'local' | 'hosting'} profile
 * @param {unknown} [input] the admitted input, read only by an operation that takes no selection (NATIVE_RUNS `selection: 'none'`)
 * @returns {{ refusal: { capability: string, why: string } } | { invalid: string } | { native: object }}
 */
function admitNative(op, invocation, profile, input) {
  const row = nativeRun(op.id);
  const read = Object.freeze(Object.fromEntries(INVOCATION_KEYS.map((key) => [key, own(invocation, key)])));
  const host = composeHost(read.ports);
  // A private scratch replaces the host's: its offer is the only storage offer the admission and the session root see, and the
  // host's storage port, though taken, is never called.
  let composed = host;
  if (row.scratch === 'memory') {
    const memory = composeHost({ storage: createMemoryStoragePort({ purposes: ['scratch'] }).port });
    composed = Object.freeze({
      offers: Object.freeze([...host.offers.filter((o) => o.capability !== 'storage'), ...memory.offers]),
      views: Object.freeze({ ...host.views, storage: memory.views.storage }),
    });
  }
  const facts = Object.freeze({ input: row.input, profile, localRecordFeatures: false });
  const need = missingAtAdmission(op.id, facts, composed.offers);
  if (need) {
    const qualified = [need.audience, need.purpose].filter((part) => part !== undefined).map((part) => ` '${part}'`).join('');
    return { refusal: { capability: need.capability, why: `which this host did not offer${qualified ? ` (for${qualified})` : ''}` } };
  }
  const absent = RUN_VIEWS.find((name) => !composed.views[name]);
  if (absent) return { refusal: { capability: absent, why: 'which this host did not supply' } };
  const selected = selectionRefusal(row, read.app, input);
  if (selected.refusal || selected.invalid) return selected;
  return { native: Object.freeze({ operation: op.id, invocation: read, composed, facts, selection: selected.selection }) };
}

/**
 * The run's views over an admitted composition (see the header). Throws when the composition cannot be made into a run - the host
 * signs its own requests, the target is not a Dataverse environment - before anything is sent.
 * @param {{ op: { id: string }, native: object, input: object, scope: object, parseUrl: Function, warn: Function, sdkHost?: Function | null, hostedReads?: Function | null }} parts - `sdkHost`, the maker of the SDK's host functions, comes only from an embedding host (engine/index.js); without it the command line's SDK keeps its own. `hostedReads`, from there too: the reads of a run whose row has its own
 * @returns {{ ports: object, tokens: object | null, published: () => object | null }}
 */
function openNative({ op, native, input, scope, parseUrl, warn, sdkHost = null, hostedReads = null }) {
  const { invocation, composed, facts, selection } = native;
  const row = nativeRun(op.id, hostedReads !== null && facts.profile !== 'local');
  if (native.operation !== op.id) throw new TypeError(`openNative: the composition was admitted for ${native.operation}, not ${op.id}`);
  // Without a selection there is no binding to hand the reads or a publication: opened only for a row that takes none (NATIVE_RUNS), else refused.
  if (selection === null && row.selection !== 'none') throw new TypeError(`openNative: ${op.id} takes no selection, and a native run without one cannot be opened yet`);
  const views = composed.views;
  const { core } = views.sdk;
  const makeError = (code, message) => new core.SdkError(code, message);
  // Asked before each effect the run's own views start and after each answer they await: a cancel that came while a port answered
  // starts nothing more.
  const stopIfCancelled = () => {
    if (views.cancel.isCancelled() === true) throw makeError('CANCELLED', 'The operation was cancelled.');
  };

  // A host that signs its own requests has no tokens port, and its run is handed no way to ask for one (transport/host-signed-run.js).
  const hostSigns = views.http.credentials === 'host';
  let tokens = null;
  if (views.http.credentials === 'engine') {
    const source = composeTokenSource({ tokens: views.http.tokens, clock: views.clock });
    const makeCache = () => createTokenCache({ read: (query) => source.read(query), now: () => source.now() });
    tokens = tokensForCall({ source, cache: makeCache(), makeCache, scope });
  }
  let transport = null;
  // The reading of an older socket is a LOCAL host's (legacy-request.js takeReading): a hosting host's run keeps the engine's own, and copies a failure's answer key by key as its own (`hosted`).
  if (invocation.reading !== undefined && facts.profile !== 'local') throw new TypeError('openNative: only a local host hands the run the reading of its socket');
  const recordLimits = recordLimitsOf(invocation.recordLimits, facts.profile);
  const recordFolder = recordFolderOf(invocation.recordFolder, facts.profile);
  const managedPort = managedPortOf(invocation.managed, facts.profile);
  // The run's session is made for a managed restore (read-policy.js MANAGED_READ_ADDITIONS) only when the input asks for one and the
  // local host hands one: a plain run, or one whose host offers no restore, reads exactly what it always has.
  const managedSession = op.id === 'app.read' && managedPort !== null && input !== null && typeof input === 'object' && input.includeManaged === true;
  const decorator = createSessionDecorator({
    makeError,
    // A read compiles nothing: the SDK's compiler hook is never the page parser, which `compiler` below loads for the reader.
    loadCompiler: () => { throw makeError('NO_COMPILER', 'A read compiles nothing.'); },
    parseUrl,
    redact: (text) => (transport ? transport.redact(text) : text),
    listLegacyCopies: () => [],
    warn,
  });
  const factory = decorator.decorate(createMakerSdkFactory(core, { parseUrl, ...(sdkHost ? { host: sdkHost({ url: views.url, clock: views.clock, entropy: views.entropy }) } : {}) }));
  // What a session's user is told of the SDK it reads with, beside the sessions: whether its remote deletes are guarded - the very
  // reading the compat SDK marks itself with (transport/push-result.js guardedDeletesOf, set when the bundle answers typed outcomes),
  // which a read-only facade does not carry. app.teardown.plan judges its plan by it, as the command line's dry run does.
  const sdkFacts = Object.freeze({ guardedDeletes: answersTypedOutcomes(core) });
  transport = createRunTransport({
    http: views.http,
    clock: views.clock,
    entropy: views.entropy,
    url: views.url,
    cancel: views.cancel,
    // A token issued to another account than the operation's is refused as it is acquired (engine/tokens.js IDENTITY_CHANGED): an
    // ENGINE refusal, so it faults the read session like any other (gates/session-fault.js), and it stops the session: every
    // further send is refused at the session's hand-off - the client that asked still holds the bearer it sent before and would
    // sign with it - and the publication is refused. `root` is made below; a token is only ever asked for once a session sends.
    // A run its host signs is given neither (undefined): it holds no token, so there is none to ask for or to fail.
    getToken: hostSigns ? undefined : (origin, { fresh = false } = {}) => {
      if (!tokens) return null;
      try {
        return tokens.get(origin, { fresh });
      } catch (error) {
        if (tokens.identityChanged()) root.refuse(error);
        throw error;
      }
    },
    tokenFailure: hostSigns ? undefined : (origin) => (tokens ? tokens.failure(origin) : null),
    dataverseOrigin,
    target: invocation.target,
    makeError,
    deadlineMs: invocation.deadlineMs,
    maxResponseBytes: invocation.maxResponseBytes,
    ...(invocation.reading !== undefined ? { reading: invocation.reading } : {}), ...(facts.profile !== 'local' ? { hosted: true } : {}),
    warn,
  });
  const root = createSessionRoot({
    storage: views.storage, transport, createSession: factory, cancel: views.cancel, clock: views.clock, makeError, drainMs: DRAIN_MS,
    profile: facts.profile, offers: composed.offers, operation: op.id, managed: managedSession,
    // Read only by a surface that measures a lookup of the bound app (the teardown preview's resolveArtifact), never by app.read's.
    boundApp: selection === null ? null : selection.uniqueName, ...(row.ownReads ? { reads: hostedReads()[op.id](input) } : {}),
  });
  const declaration = Object.freeze({
    operation: op.id,
    facts,
    families: Object.freeze([Object.freeze({ name: 'app', role: 'scratch', purpose: 'scratch', ...(row.theme(input) ? { theme: true } : {}) })]),
  });
  const records = row.records ? recordsView(views.records, { makeError, stopIfCancelled, isCancelled: () => views.cancel.isCancelled() === true, subscribe: (fn) => views.cancel.subscribe(fn), rootFault: root.fault, limits: recordLimits, folder: recordFolder }) : null;

  let parser = null;
  // Asked while the run is pending, so by the name the composition was admitted under (admitNative), never the descriptor's own.
  const parserNeed = () => missingLaterAt(native.operation, 'metadata', { ...facts, ambiguousPageNavigation: true }, composed.offers);
  const compiler = Object.freeze({
    offered: () => parserNeed() === null,
    async ensure() {
      if (parser) return true;
      if (parserNeed() !== null) return false;
      stopIfCancelled();
      const loaded = await views.compiler.load();
      stopIfCancelled();
      parser = loaded;
      return true;
    },
    parser() {
      if (!parser) throw Object.assign(new Error('the page compiler is not loaded'), { code: 'PAGE_PARSER_UNAVAILABLE' });
      return parser;
    },
  });

  const binding = selection === null ? Object.freeze({ bind: () => false, bound: () => false }) : createAppBinding(selection);
  const opened = [];
  const published = () => {
    for (const publication of opened) {
      const facts = publicationFacts(publication.publication());
      if (facts) return facts;
    }
    return null;
  };
  const offered = {
    'session.read': records
      ? async (use, options) => {
        // Sealed after the first entry (the row's `session: 'once'`): refused before anything is opened, and kept as the run's fault.
        if (row.session === 'once' && records.entered()) throw records.reentered();
        records.enter();
        try {
          return await root.run(declaration, (sessions, themes) => {
            records.open();
            return Promise.resolve().then(() => use(sessions, themes, binding.bind, transport.origin, sdkFacts)).finally(records.close);
          }, options);
        } finally {
          // The same close the use's end started (it is idempotent): the session answers only once every records call it left
          // outstanding has settled, or the invocation is cancelled.
          await records.close();
        }
      }
      : (use, options) => root.run(declaration, (sessions, themes) => use(sessions, themes, binding.bind, ...(row.origin === true ? [transport.origin] : [])), options),
    // A local host's earlier spec is bounded as the command line's own read of it was (prior-snapshot.js); a hosting host's keeps the port's.
    'prior.capture': () => capturePriorSpec(views.sources, { stopIfCancelled, ...(facts.profile === 'local' ? { maxBytes: LOCAL_PRIOR_SPEC_MAX_BYTES } : {}) }),
    'staging.open': async () => {
      stopIfCancelled();
      const publication = await openStagingPublish(views.staging, { beforeHandoff: stopIfCancelled });
      opened.push(publication);
      if (views.cancel.isCancelled() === true) {
        await publication.abort();
        stopIfCancelled();
      }
      return publishOnCancel(publication, views.cancel, binding, stopIfCancelled, root.fault);
    },
    'compiler.offered': compiler.offered,
    'compiler.ensure': compiler.ensure,
    'compiler.parser': compiler.parser,
    // The managed restore, offered only to a run whose session was made for it; called by the operation inside its read session.
    'managed.offered': () => managedSession,
    'managed.restore': async (args) => {
      if (!managedSession) throw makeError('MANAGED_RESTORE_UNAVAILABLE', 'This run was not opened for a managed restore.');
      stopIfCancelled();
      const answer = await managedPort.restore(args);
      stopIfCancelled();
      return restoredIdsOf(answer);
    },
    ...(records ? { 'records.list': records.list, 'records.read': records.read } : {}),
  };
  const offeredViews = row.views.filter((view) => view in offered);
  return { ports: declaredViews(op.views, offered, offeredViews), tokens, published, fault: records ? records.fault : root.fault };
}

// THE RECORDS VIEW of a run that reads page-ownership records: `list(prefix)` and `read(name)` over the host's records port (a
// read-only one, records-reader.js, or a full store, of which only `read` and `list` are called - a lease, a write, a grant or the
// owner service are never reachable from here), each answer checked by the port contract's own taker (ports/records.js
// takeRecordList with the view's bound, takeRecordRead), through the checks the teardown apply shares (gates/record-checks.js
// recordChecks). It is LIVE only while the run's session.read `use` runs: entered with it,
// revoked when the read settles, so a call before or after - and an answer that arrives after - is refused, and a call still
// outstanding when the read settles faults the run. What it refuses, it refuses as the read session does (gates/session-fault.js):
// the error is kept as the run's fault, first-wins with the session root's own, so a caller that catches it still fails the run:
//   SESSION_CLOSED              a call outside the live read, an answer after it, a call left outstanding at its end;
//   SESSION_ARGUMENT_UNAPPROVED a prefix other than the page-ownership one, a name that is not exactly a record's;
//   SESSION_RESULT_UNAPPROVED   an answer the port contract refuses (a listing longer than the view's bound counts), or a listed
//                               name outside the prefix (a name the host could not classify may differ from it in any way the
//                               receipts' one classifier folds away - contract/page-ownership-names.js underPrefix: its
//                               `problem: 'unknown'` is the reader's to refuse as ambiguous).
// A cancel is no fault: asked before each port call and after each answer, it throws CANCELLED as every view of the run does.
// The CLOSE is one, whatever calls it (the use's end, and the session's own end): it revokes the view at once, and answers one promise
// that settles once every call made through the view has settled - its late answer refused as above - or once the invocation is
// cancelled, whichever is first. The session answers only after it, so no records call of a run is still running when its answer is
// given; a port that never answers holds the run only until the invocation's cancellation (its deadline among them).
function recordsView(port, { makeError, stopIfCancelled, isCancelled, subscribe, rootFault, limits, folder }) {
  let live = false;
  let ended = false;
  let entered = false;
  let outstanding = 0;
  let first = null;
  let closing = null;
  const inflight = new Set();
  const raise = (error) => {
    let sealed = true;
    try { sealed = isCancelled(); } catch { sealed = false; }
    if (first === null && rootFault() === null && !sealed) first = error;
    return error;
  };
  const refuse = (code, message) => raise(makeError(code, message));
  const closed = () => refuse(SESSION_CLOSED, 'The records view is closed: it reads only while the run\'s read session runs.');
  const checks = recordChecks({ limits, folder, refuse });
  async function call(start, take) {
    if (!live) throw closed();
    stopIfCancelled();
    outstanding += 1;
    let answer;
    try {
      answer = await start();
    } finally {
      outstanding -= 1;
    }
    if (!live) throw closed();
    stopIfCancelled();
    return take(answer);
  }
  // Each call made through the view, until it settles, for the close to wait on.
  const tracked = (promise) => {
    inflight.add(promise);
    const settled = () => { inflight.delete(promise); };
    promise.then(settled, settled);
    return promise;
  };
  // Settles once every tracked call has, or once the invocation is cancelled. A cancel port that cannot be subscribed to (it threw,
  // or answered no unsubscribe) leaves the settlement alone to end the wait.
  function drained() {
    if (inflight.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      let unsubscribe = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (unsubscribe) { try { unsubscribe(); } catch { /* the wait is over either way */ } }
        resolve();
      };
      Promise.allSettled([...inflight]).then(finish);
      try {
        const off = subscribe(finish);
        if (typeof off === 'function') {
          unsubscribe = () => Reflect.apply(off, undefined, []);
          if (done) unsubscribe();
        }
      } catch {
        // No cancellation to wait for: the calls' settlement ends the wait.
      }
    });
  }
  return Object.freeze({
    entered: () => entered,
    enter() { entered = true; },
    reentered: () => refuse(SESSION_CLOSED, 'The run\'s read session is entered once: a second entry is refused and opens nothing.'),
    open() { if (!ended) live = true; },
    close() {
      if (closing) return closing;
      live = false;
      ended = true;
      if (outstanding > 0) refuse(SESSION_CLOSED, 'A records read was still outstanding when the run\'s read session ended.');
      closing = drained();
      return closing;
    },
    fault: () => first || rootFault(),
    list(prefix) {
      if (!live) return Promise.reject(closed());
      const refused = checks.listRefusal(prefix);
      if (refused) return Promise.reject(refused);
      return tracked(call(() => port.list(prefix), checks.listing));
    },
    read(name) {
      if (!live) return Promise.reject(closed());
      const refused = checks.readRefusal(name);
      if (refused) return Promise.reject(refused);
      return tracked(call(() => port.read(name), checks.record));
    },
  });
}

// The failed answer of a run whose read session faulted, whatever the operation answered - a success included, even one whose commit
// was acknowledged (its settlement then carries the publication's facts: withPublication): the first fault, by its code
// (`details.faultCode`, one of the closed SESSION_FAULT_CODES, which the safe projection keeps), and under full diagnostics its words.
// `unread` is told when the fault cannot be read (an embedding run's reading, redaction.js A FAILURE).
function faultFailure(fault, { full, outcome, unread }) {
  let code = null;
  let message = null;
  try {
    code = fault.code;
    message = String(fault.message);
  } catch {
    // An error that cannot be read keeps the fixed code and words.
    if (typeof unread === 'function') unread();
  }
  const faultCode = typeof code === 'string' && SESSION_FAULT_CODES.includes(code) ? code : 'SESSION_FAULTED';
  return engineError(CODES.OPERATION_FAILED, full && message ? message : `the read session refused a read (${faultCode})`, { outcome, details: { faultCode }, ...(full ? { cause: fault } : {}) });
}

// A failed answer settled with the run's publication facts (`published()` above): a new error with every member of the given one
// (a cause or the safe projection's hidden fields too), its outcome raised from 'nothing' to what the publication may have changed,
// and the facts as `publication`. Reading the given error is one look: a throw there is told to `unread`, then thrown as it was.
function withPublication(error, facts, unread) {
  let settled;
  let stated;
  try {
    settled = Object.defineProperties({}, Object.getOwnPropertyDescriptors(error));
    stated = settled.outcome;
  } catch (thrown) {
    if (typeof unread === 'function') unread();
    throw thrown;
  }
  const outcome = stated === 'nothing' ? failureOutcome(facts) : stated;
  Object.defineProperty(settled, 'outcome', { value: outcome, enumerable: true, writable: true, configurable: true });
  Object.defineProperty(settled, 'publication', { value: { ...facts }, enumerable: true, writable: true, configurable: true });
  return settled;
}

// A successful answer of a native run, held to the same evidence a failure is settled with (`published()` above): the `publication`
// its result names, in the contract's own terms (publicationFacts), must be what the invocation's staging publication did - none
// named, or exactly { state: 'none' }, when nothing was published. True when it is not: the operation's defect, which is then no
// success. 'none' with any other member (a baseline, `dispatched`) says two things at once, so it is inconsistent; so is a member
// the contract does not define, or one that is not a string.
const PUBLICATION_KEYS = Object.freeze(['state', 'confirmed', 'unknown', 'baseline']);
function publicationContradicted(result, facts) {
  if (result === null || typeof result !== 'object' || !Object.prototype.hasOwnProperty.call(result, 'publication')) return facts !== null;
  const named = result.publication;
  if (named === null || typeof named !== 'object' || Array.isArray(named)) return true;
  const keys = Object.keys(named);
  if (keys.some((key) => !PUBLICATION_KEYS.includes(key) || typeof named[key] !== 'string')) return true;
  if (named.state === 'none') return keys.length !== 1 || facts !== null;
  return JSON.stringify(publicationFacts(named)) !== JSON.stringify(facts);
}

// The success a native run delivers. The operation's answer is read ONCE, into an owned plain copy (support/clone.js: own data
// properties only - an accessor, a symbol, a class instance or a cycle is refused), and that copy is what is checked AND what is
// delivered, so nothing read later - a getter, a Proxy's trap - can answer the delivery differently from the check. The publication
// it names is then rebuilt from the evidence itself (exactly { state: 'none' } with none). null when the answer is not plain data or
// names a publication the commit did not make.
function ownedSuccess(result, facts, unread) {
  let owned;
  try {
    owned = clonePlain(result, unread ? { unread } : undefined);
  } catch {
    return null;
  }
  if (publicationContradicted(owned, facts)) return null;
  if (owned !== null && typeof owned === 'object' && Object.prototype.hasOwnProperty.call(owned, 'publication')) owned.publication = facts ? { ...facts } : { state: 'none' };
  return owned;
}

// The views a run is handed: exactly the members its descriptor declares (contract/native-views.js), grouped, each group and the whole
// frozen with no prototype, so nothing undeclared is reachable from them - not even through an inherited member. A declared view
// its run's row does not offer (`available`) is the operation's defect, refused before the run starts.
function declaredViews(declared, offered, available) {
  const groups = Object.create(null);
  for (const view of declared) {
    if (!NATIVE_VIEWS.includes(view)) throw new TypeError(`no native view '${view}'`);
    if (!available.includes(view)) throw new TypeError(`the native view '${view}' is not offered to this operation`);
    const [group, member] = view.split('.');
    groups[group] ||= Object.create(null);
    groups[group][member] = offered[view];
  }
  for (const group of Object.values(groups)) Object.freeze(group);
  return Object.freeze(groups);
}

// A staging publication whose commit is bounded by the run's cancel signal, so the operation never holds the signal itself, and is
// committed only for a read bound to the host's selection. Once the run is cancelled no write or read is handed over - asked when a
// view is entered and again in the turn of the port call itself (the publication's `beforeHandoff`, and its commit asks the signal
// there too) - and one whose
// answer arrives after the cancel throws rather than let the read start its next effect; what was staged is the abort's to discard.
// A run whose read session is faulted (gates/session-fault.js: a read the engine refused, whoever caught it) is never committed:
// its publish throws that fault, before the binding is asked and with the port never called - asked when publish is entered, once
// every write and read has settled, and again in the turn of the commit itself (staging-publish.js `faulted`), so a refusal latched
// while publish waits still leaves the commit unmade. One latched after the commit was acknowledged fails the run at its settlement
// (`faultFailure`).
function publishOnCancel(publication, cancel, binding, stopIfCancelled, faultOf) {
  const bound = boundPublish(binding, () => publication.publish({ cancel, faulted: faultOf }));
  const checked = (call) => async (...args) => {
    stopIfCancelled();
    const answered = await call(...args);
    stopIfCancelled();
    return answered;
  };
  return Object.freeze({
    write: checked(publication.write),
    read: checked(publication.read),
    abort: publication.abort,
    publication: publication.publication,
    publish: () => {
      const fault = faultOf();
      if (fault) throw fault;
      return bound();
    },
  });
}

module.exports = { NATIVE_CAPABILITY_NAMES, hostedRun, admitNative, openNative, selectionRefusal, withPublication, ownedSuccess, faultFailure };
