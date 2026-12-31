'use strict';
// This internal factory accepts a profile object; the public entry (engine/index.js) takes only a registered name, so hosts cannot invent profiles.
// The architecture checks restrict this factory to engine code, tests and scripts/host/engine-node-core.js. The engine uses no Node built-ins or
// ambient state and reaches outside engine/ only for the vendored SDK; host effects and policy options are passed in.
// `describe()` lists what this host may do. `run({ op, input }, { onWarning, enabledKinds })` gives policy one host fact the spec
// cannot say: which kinds the server enabled. Everything the spec decides comes from the admitted snapshot (policy.js gate()).
//
// State that belongs to a caller is held by the engine INSTANCE or by one run, never by the module (one process hosts many engines):
//   - `ports.tokens` (optional; see tokens.js): the instance keeps one token cache, keyed by identity + resource, so a batch reads
//     each token once; each run sees it under the identity the host names when the run starts, and stops with IDENTITY_CHANGED
//     rather than use a token the host says was issued to someone else;
//   - each run has a reading (redaction.js): what the run hands back, and what it TELLS its host as it goes, is handed over through
//     it - the engine's rule (every token the run obtained, every credential known by its shape), the host's redactor (`ports.redact`,
//     taken as the engine is made), the rule again over the whole hand-over. Every answer of run() is one such hand-over, a refusal
//     before the operation ran too; a rejection is an error of the engine's making. What the run ASKS its host to do is not read.
//     (The command line's host hands the internal factory its own reading, `internal.redaction`, which the public entry cannot reach.)
//
// `ports` is a plain object. `ports.legacy` holds the implementation functions the operations delegate to while their logic still
// lives in scripts/ - a migration seam, not a capability, read only for an operation that lists the members it calls (`op.legacy`).
// Every other key is an optional capability (CAPABILITIES). Which of them - and, outside `local`, whether it binds `legacy` - a
// host supplies it says as inert metadata, the `capabilities` option (a list of their names), so neither construction nor admission
// reads a property of the ports: the first port read of a run happens once the run is admitted - the bindings the operation
// declared (bindings.js), and, only for a run that does credential work (an operation whose tokens go to a port this input needs),
// `ports.redact` and on the instance's first such run `ports.tokens` - and then the operation itself.
//
// The ENGINE SERVICES are the `services` option (services.js): `url`, the host's synchronous URL parser, and `facts.pluginVersion`,
// the running plugin's version - given once, at construction, checked there, and shared by every run of the instance. An operation
// declares the services it needs; a run that needs one the host did not give is refused at admission with SERVICE_UNAVAILABLE.
//
// Run order (every step before the last reads the request's snapshot, the profile, the options and the hooks - never a port):
//   1. the operation's name, the request's own data property `op` (no getter or trap is run), resolved: else OPERATION_NOT_CALLABLE (a
//      policy-only name) or UNKNOWN_OPERATION, whatever the input holds;
//   2. ONE owned, frozen, plain-data snapshot of the input (snapshot.js), in a request that is a plain object of data properties: an
//      accessor, a custom prototype or a value that is not plain data is INVALID_INPUT, and an inherited property never counts;
//   3. the input's shape (INVALID_INPUT; an array where an object is declared is the wrong type), then the operation's own option
//      schema and cross-field rules (app.plan's closed options, spec.render's options that do not apply to the chosen view) - pure
//      checks of the snapshot, so a misshapen request is INVALID_INPUT whatever the cell;
//   4. the profile's operation cell, then the cells of the variants this input takes - before any hook is read or the spec looked at;
//   5. the capabilities and engine services the input needs (CAPABILITY_UNAVAILABLE, SERVICE_UNAVAILABLE), before anything the host
//      handed with the run is read - an option getter is host code. A profile refusal the snapshot alone decides still wins, as before;
//   6. the per-call `enabledKinds` hook, read once and snapshotted - for an author (AUTHORING_ONLY), which no kind constrains, only
//      where the profile refuses part of a spec, for its early check; then the policy (policy.js gate()): rules, feature cells, flags;
//   7. the bindings the operation needs, each read once and checked (CAPABILITY_UNAVAILABLE; a read that throws is the operation's
//      own failure); then, the request admitted in full, the `onWarning` hook, read once; the run's redaction scope and, for a run that does credential work, its tokens; for a native operation, the views over the host's
//      invocation ports it was admitted on (native-views.js), its tokens among them; then the operation, handed a
//      frozen context of exactly the views it declares (bindings.js operationContext) and the frozen snapshot.
//
// What a run hands back depends on `diagnostics`:
//   'safe' (the default, and the only choice under a profile other than `local`): a newly built envelope (safe-envelope.js) - a
//     registered code, a fixed message, allow-listed details, a result assembled from its operation's result schema. Steps 1-7
//     and the settlement run inside one guarded boundary: whatever throws in it (a host's identity read, its redactor, a result's accessor) is answered with a fixed fallback
//     envelope built from literals, so run() never rejects and never hands back a raw error.
//   'full' (the command line, the caller's own machine): the envelope as the engine has always answered it - the thrown text as the
//     message and the thrown value as a non-enumerable cause, warnings delivered as they are given - so a CLI shim prints and rethrows
//     exactly what it did before. A throw outside an operation rejects run(), as before. That is the command line's own engine. A
//     host that embeds the engine and asks for 'full' is answered the same words, read (redaction.js): the cause only once the run
//     obtained a token (before that, the code the engine's own code gave the failure), and a rejection in the engine's fixed words.

const { CODES, engineError } = require('./errors.js');
const { inputIssues } = require('./input-shape.js');
const { assertProfileComplete, gate, capabilityRefusal, capabilityUnavailable, LEGACY, BY_PRESENCE, alwaysNeeded, declare, policyOnlyListing, notCallable } = require('./policy.js');
const { OPERATION_IDS, findChecked, loadImplementation, pathTokensOf } = require('./operations/registry.js');
const { SPEC_FEATURES } = require('./contract/spec-features.js');
const { REQUEST_OPERATIONS, policyOnlyIn, OPERATION_VARIANTS, AUTHORING_ONLY, NO_SPEC, RULES, decideOperation, decideVariants, refusesPart } = require('./contract/request-policy.js');
const { createTokenCache, tokensForCall, IDENTITY_CHANGED_MESSAGE } = require('./tokens.js');
const { snapshot, copyWithoutSnapshot, readOwnedInputs, takeOwned, runFacts, handOver, requestShell } = require('./snapshot.js');
const { createSafeProjector, fallbackWithPublication, ownData, DROPPED_WARNINGS, WITHHELD_WARNINGS } = require('./safe-envelope.js');
const { SERVICES, readServices, serviceRefusal, describeServices } = require('./services.js');
const { pinPorts, countedFacts, usesTokens, operationContext, resultSchema, answerSchema, hostedView, describedInput, inputOf } = require('./bindings.js');
const { lazyFunctions, PREPARE } = require('./support/lazy-functions.js');
const { admitNative, openNative, withPublication, ownedSuccess, faultFailure, [PREPARE]: prepareNativeRuns } = lazyFunctions(() => require('./native-views.js')); // prepared ahead of a run by scripts/host/engine-node-core.js prepareNodeRun
// Loaded at the first run of an engine that reads with it: a host that hands its own reading (below) loads none of it.
const { openReading, finish, createRedactionScope } = lazyFunctions(() => require('./redaction.js'));
const { NATIVE_CAPABILITY_NAMES } = require('./support/capability-names.js');
const PINNED = require('./sdk-safe-codes.json');
const CAPABILITIES = Object.freeze(['files', 'environment', 'external', 'browser', 'compiler', 'journal']);

// What every profile classifies. The operation ids are the policy's one list (contract/request-policy.js) and the variants it decides
// beside them; every registered operation must be in the first, and every variant an operation declares in the second, so a profile
// that decides the lists decides every path the engine can run. The first is checked here, on the ids; the second, with what else a
// descriptor declares, where the registry loads the descriptor (operations/registry.js checkDescriptor).
const KNOWN = Object.freeze({
  operations: Object.freeze([...REQUEST_OPERATIONS, ...OPERATION_VARIANTS]), features: Object.freeze(SPEC_FEATURES.map((f) => f.key)), rules: RULES,
});
const unlisted = OPERATION_IDS.filter((id) => !REQUEST_OPERATIONS.includes(id));
if (unlisted.length) throw new TypeError(`engine: registered operations missing from REQUEST_OPERATIONS in contract/request-policy.js: ${unlisted.join(', ')}`);
// THE check of a descriptor is the registry's lookup (operations/registry.js findChecked: it reads each member once into a record and checks its shape, every member of its input the engine reads,
// its result schema and its declarations); the engine goes by that record. Admission, an answer, index.js's confirmation and the catalogue's check ask it; the command line's batch preflight asks the registry itself (scripts/host/engine-node-host.js: findOperation, then loadImplementation).
const checkedOperation = (id, hosted = null) => { const found = findChecked(id, hosted); return found && found.record; };

// An operation answers a failure it recognises (an invalid spec, an input it cannot use) by returning this, rather than throwing:
// a throw means the implementation itself failed (OPERATION_FAILED).
const FAILURE = Symbol('engine.failure');
function failure(code, message, extra) {
  return { [FAILURE]: engineError(code, message, extra) };
}

const DIAGNOSTICS = Object.freeze(['safe', 'full']);
// An embedding run's guards on what it reads to settle (its scope, redaction.js A FAILURE); the command line's runs read as before.
const guards = (scope) => (scope ? { look: scope.look, unread: scope.unread } : { look: (read) => read(), unread: undefined });

/**
 * The safe answer to a throw from `op`'s implementation: the code, what is known about the target, and a message that names only
 * the operation - or, when the host handed in the maker SDK and the throw is one of its errors, the SDK's code and the message the
 * engine pins for it (sdk-safe-codes.json, generated from the SDK's own table and checked against it in the tests). Nothing is read
 * from the thrown value except through the SDK's projection, of which only own data properties of the documented primitive types are
 * read, and every step that could throw (an instanceof on a Proxy, a getter, a projection that fails) falls back to the generic
 * answer, so this never throws itself. A code the pin does not know is the generic answer too: the SDK's message is never used.
 * @param {{ id: string, mutates: boolean }} op
 * @param {unknown} cause
 * @param {{ SdkError: Function, toSafeError: Function } | null} sdk
 */
function projectFailure(op, cause, sdk, touch = () => {}, unread) {
  // A read-only operation that failed changed nothing; one that mutates may have changed some of it (run's conclude may still find
  // that this invocation touched nothing of its host, and so changed nothing).
  let outcome = op.mutates ? 'unknown' : 'nothing';
  const generic = () => engineError(CODES.OPERATION_FAILED,
    `operation '${op.id}' failed; ${outcome === 'nothing' ? 'it changed nothing' : 'whether it changed anything is not known'}`, { outcome });
  if (!sdk) return generic();
  // The SDK is the host's object: a read of it, an instanceof on its class and its projection all run code the engine does not own.
  touch();
  let safe;
  try {
    if (!(cause instanceof sdk.SdkError)) return generic();
    safe = sdk.toSafeError(cause);
  } catch { return generic(); }
  // An embedding run (`unread`, its reading's mark) looks up each member once, and a throw there is its reading's failure.
  const looked = new Map();
  const own = (key) => (!unread ? ownData(safe, key) : looked.has(key) ? looked.get(key) : looked.set(key, ownData(safe, key, unread)).get(key));
  const code = own('code');
  if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(PINNED, code)) return generic();
  const status = own('statusCode');
  const details = { sdkCode: code };
  if (Number.isSafeInteger(status) && status >= 100 && status <= 599) details.statusCode = status;
  if (PINNED[code].unknown === true || own('unknown') === true) details.unknown = true;
  for (const key of ['transient', 'recoverable']) if (typeof own(key) === 'boolean') details[key] = own(key);
  if (details.unknown === true) outcome = 'unknown';
  return engineError(CODES.OPERATION_FAILED, `operation '${op.id}' failed: ${PINNED[code].message}`, { outcome, details });
}

// What `diagnostics: 'full'` hands back for a throw: the error the engine returned before projections existed - the thrown text as
// the message and the thrown value itself as a non-enumerable cause, so a CLI shim prints and rethrows exactly what it always did.
// A message that cannot be read is an embedding run's reading's failure (`unread`: redaction.js A FAILURE).
function fullFailure(op, cause, sdk, touch, unread) {
  const safe = projectFailure(op, cause, sdk, touch, unread);
  let message = safe.message;
  try {
    message = cause && cause.message ? String(cause.message) : String(cause);
  } catch {
    // A value that cannot even be made text keeps the projection's message; the cause still carries the value itself.
    if (unread) unread();
  }
  return engineError(CODES.OPERATION_FAILED, message, { outcome: op.mutates ? 'unknown' : 'nothing', cause });
}

function readOptions(options, profile) {
  const diagnostics = options.diagnostics === undefined ? 'safe' : options.diagnostics;
  if (!DIAGNOSTICS.includes(diagnostics)) {
    throw new TypeError(`createEngine: diagnostics must be one of ${DIAGNOSTICS.join(', ')} (got ${JSON.stringify(typeof diagnostics === 'object' && diagnostics !== null ? '(an object)' : String(diagnostics))})`);
  }
  // Full diagnostics hand the thrown value, and every word of its text, to the caller: right for the maker's own command line, which
  // printed them before the engine existed, and never for a profile that answers callers who must not see a service's internals.
  if (diagnostics === 'full' && profile.name !== 'local') {
    throw new TypeError(`createEngine: diagnostics 'full' is a local-host choice only; the '${profile.name}' profile answers with safe projections`);
  }
  // The inputs the host made for a run and hands over, as a WeakSet only the host and this engine hold: one is frozen in place, not copied.
  const ownedInputs = readOwnedInputs(options.ownedInputs, profile.name);
  const { sdk } = options;
  if (sdk !== undefined && (!sdk || typeof sdk !== 'object' || typeof sdk.SdkError !== 'function' || typeof sdk.toSafeError !== 'function')) {
    throw new TypeError('createEngine: sdk must be the maker SDK (an object with SdkError and toSafeError functions)');
  }
  // The capabilities the host supplies, as names: inert metadata beside the ports, so presence is never looked up on the ports.
  const named = options.capabilities === undefined ? [] : options.capabilities;
  if (!Array.isArray(named) || !named.every((name) => typeof name === 'string' && (CAPABILITIES.includes(name) || name === LEGACY))) {
    throw new TypeError(`createEngine: capabilities must be a list of capability names (known: ${CAPABILITIES.join(', ')})`);
  }
  return { diagnostics, sdk: sdk || null, ownedInputs, ...declare(profile, named, CAPABILITIES, options[BY_PRESENCE] === true), services: readServices(options.services) };
}

/**
 * @param {object} ports
 * @param {import('./policy.js').Profile} profile
 * @param {{ capabilities?: string[], rollout?: Record<string, boolean>, diagnostics?: 'safe'|'full',
 *   sdk?: { SdkError: Function, toSafeError: Function } }} [options]
 */
function createEngineWithProfile(ports, profile, options, internal) {
  if (!ports || typeof ports !== 'object') throw new TypeError('createEngine: ports must be an object');
  assertProfileComplete(profile, KNOWN);
  // Copied once: a host that mutates its flags object afterwards does not change this engine's answers half-way through.
  const rollout = Object.freeze({ ...((options && options.rollout) || {}) });
  const { diagnostics, sdk, ownedInputs, capabilities, declared, services } = readOptions(options || {}, profile);
  const full = diagnostics === 'full'; const hosted = profile.name !== 'local' && internal && typeof internal.hosted === 'function' ? internal.hosted() : null; // the operations that run from a file of their own here (index.js EMBEDDING; operations/registry.js findChecked)
  // How runs are read (redaction.js openReading), the SDK's host maker (transport/sdk-host.js; index.js only) and the stock build CLI plan grant (scripts/host/engine-node-core.js; read only with that host's own
  // reading, under the local profile, as an own data function asked once per app.plan admission). `internal` is a trusted internal composition interface, not a caller's: the repository's import and call-site checks keep its producers to engine/index.js (a fixed EMBEDDING) and the Node host; it is not authenticated at run time.
  const embedding = !(internal && typeof internal.redaction === 'function');
  const sdkHost = internal && typeof internal.sdkHost === 'function' ? internal.sdkHost : null; const hostedReads = internal && typeof internal.hostedReads === 'function' ? internal.hostedReads : null; const findings = profile.name !== 'local' && internal && typeof internal.findings === 'function' ? internal.findings : null; // what a finding says and where it is (contract/finding-rules.js)
  const planGrant = !embedding && profile.name === 'local' ? Object.getOwnPropertyDescriptor(internal, 'stockBuildCliPlan')?.value : undefined; const stockBuildCliPlan = typeof planGrant === 'function';
  const redaction = embedding ? openReading : internal.redaction;
  // An embedding host's redactor is the one its ports hold NOW: admission touches no port, and a host that changes its policy makes a new engine. It must be without effects: its calls are not contact ("What a failure says it changed").
  const redactorOf = embedding ? ((taken) => () => taken)(ports.redact) : () => ports.redact;
  // The projector names a missing capability or service from the closed list, which the host's own list by definition lacks.
  // What this profile can call: the registry less its policy-only names (request-policy.js policyOnlyIn), each as if never registered: not
  // described, refused as not callable, not a known name. Ids alone: the registry loads and checks a descriptor on the first run, description
  // or answer that asks for it, so construction, refusing an unknown name or running one operation loads no other operation's file.
  const policyOnly = policyOnlyIn(profile.name); const earlyCheck = internal && typeof internal.earlyCheck === 'function' && refusesPart(profile) ? internal.earlyCheck : null; // an author is told what a build would be refused for (index.js EMBEDDING): never on the command line, nor under `local`, which refuses nothing
  const callable = Object.freeze(OPERATION_IDS.filter((id) => !policyOnly.includes(id)));
  const projector = createSafeProjector({
    profile, capabilities: [...new Set([...CAPABILITIES, LEGACY, ...NATIVE_CAPABILITY_NAMES])], services: SERVICES,
    operations: Object.freeze({ ids: callable, find: (id) => checkedOperation(id, hosted) }), tokens: pathTokensOf(profile.name), findings, // the names a refusal may quote: generated data, so a refusal loads no descriptor
  });

  // One token cache per engine instance, made on the first admitted run when the host supplies a token source (`ports.tokens.now` is
  // the host's clock); deferred so that construction, describe() and every refusal read no port. The source, the cache and the mark
  // are written in one assignment, once the read and the cache both succeeded. A failed attempt fails that run with nothing
  // dispatched and leaves the engine as it was, so the next run reads the source afresh: no failed state to get stuck in, and a
  // broken source never quietly becomes an absent one. An absent source (no `ports.tokens`, or no `read`) stays absent.
  let tokenSource = null;
  const cacheFor = (source) => createTokenCache({ read: (q) => source.read(q), now: () => source.now(), refreshBeforeMs: source.refreshBeforeMs });
  const makeCache = () => cacheFor(tokenSource.source);
  function tokenPort() {
    if (!tokenSource) {
      const given = ports.tokens;
      const source = given && typeof given.read === 'function' ? given : null;
      const cache = source ? cacheFor(source) : null;
      tokenSource = { source, cache };
    }
    return tokenSource.cache;
  }

  const featureAllowed = (feature) => profile.features[feature.key] === 'on' && (!feature.rollout || rollout[feature.rollout] === true);

  function refusedVariants(op) {
    const refused = (op.variants || []).map((v) => ({ id: emitted(op.id, 'variant ids', v.id, 'string'), when: v.when })).filter(({ id }) => profile.operations[id] !== 'on')
      .map((v) => ({ ...v, cell: profile.operations[v.id], reason: profile.reasons[v.id] }));
    return refused.length ? { refusedVariants: rows(op.id, 'refusedVariants', refused) } : {};
  }

  // A description is built here from the registry's record (each member read once; its input a deep copy), never handed out of the registry. Each scalar it returns only as the primitive
  // it promises, else describe() throws: the registry checks what a run consumes, not every field a description returns. Capability names are checked before they decide (a hole throws).
  const emitted = (id, field, value, type) => { if (typeof value === type) return value; throw new TypeError(`engine: operation '${id}' describes ${field} only as a ${type}`); };
  const rows = (id, field, list) => list.map((row) => ({ ...row, when: emitted(id, `${field} when`, row.when, 'string') }));

  function describe() {
    return {
      profile: { name: profile.name, summary: profile.summary },
      capabilities: [...capabilities],
      // The profile's cell is decided on the id, before the descriptor is asked for: describing a profile loads only what it has on.
      operations: callable
        .filter((id) => profile.operations[id] === 'on')
        .map((id) => findChecked(id, hosted))
        .filter(({ record: op }) => [...op.capabilities, ...op.conditionalCapabilities.map((c) => c.capability)].every((name) => emitted(op.id, 'capabilities', name, 'string') === name)
          && alwaysNeeded(op).every((c) => declared.includes(c)) && describeServices(op, services.available))
        .map(({ op: descriptor, record: op }) => ({
          id: op.id, // the lookup key (registry.js readDescriptor)
          summary: emitted(op.id, 'summary', op.summary, 'string'),
          mutates: emitted(op.id, 'mutates', descriptor.mutates, 'boolean'), publishes: op.publishes === true, // mutates read once, here
          capabilities: [...op.capabilities],
          // Only the input-dependent capabilities this host has: an input that needs one it lacks is refused at run time.
          conditionalCapabilities: rows(op.id, 'conditionalCapabilities', op.conditionalCapabilities.filter((c) => capabilities.includes(c.capability)).map(({ capability, when }) => ({ capability, when }))),
          features: emitted(op.id, 'features', op.features, 'string'),
          // A native operation's capabilities are the host's ports for one call, given and judged with that call (native-views.js),
          // so construction cannot know them: it is listed as native, and a call without them is refused CAPABILITY_UNAVAILABLE.
          ...(op.native ? { native: true } : {}),
          // A variant the profile does not have on is part of the catalogue too: a caller sees that it would be refused, and why,
          // rather than finding out at run time. Listed only when there is one, so a profile that has every variant on is
          // described as it was before variants were shown.
          ...refusedVariants(op),
          // The engine services a view of it needs that this host lacks: listed only when one is missing (services.js).
          ...((listed) => (listed.missingServices ? { missingServices: rows(op.id, 'missingServices', listed.missingServices) } : listed))(describeServices(op, services.available)),
          input: describedInput(op, profile.name !== 'local'),
        })),
      features: SPEC_FEATURES.filter(featureAllowed).map(({ key, summary }) => ({ key, summary })), policyOnly: policyOnlyListing(profile),
    };
  }

  // The answer to a refusal before the run, with the engine's own error: run's conclude decides its outcome and, under 'safe', rebuilds it.
  const refuse = (id, error, { fullOp = id } = {}) => ({ ok: false, op: full ? fullOp : id, result: null, warnings: [], error });
  const invalid = (op, message, problems, findings) => engineError(CODES.INVALID_INPUT, message, { details: { problems }, safe: { findings } });

  // Steps 1-6 of the run order: the refusal, or what the run needs (the hooks object, whose listener step 7 reads).
  function admit(request, hooks, touch) {
    // The operation's name first: the request's own data property `op` (read without running a getter or a trap), resolved against
    // the registry. A policy-only (policy.js notCallable) or unknown name is the answer whatever the input holds: none of its input is read.
    const opId = request !== null && typeof request === 'object' ? ownData(request, 'op') : undefined;
    if (policyOnly.includes(opId)) return { refusal: refuse(opId, notCallable(opId, profile, callable)) };
    // The descriptor, read once and checked, before the request is looked at. One that cannot be loaded, or is defective, is this operation's failure with nothing done: under 'full' thrown -
    // the command line's host is handed its own error, as it always was, and an embedding run's hand-over (redaction.js finish) rejects with one of the engine's making; under 'safe' said so, by name (the fixed fallback is for a failure whose effects are not known).
    let found;
    try { found = typeof opId === 'string' ? findChecked(opId, hosted) : undefined; } catch (error) {
      if (full) throw error;
      return { refusal: refuse(opId, engineError(CODES.OPERATION_FAILED, `operation '${opId}' could not be loaded; nothing was done`, { outcome: 'nothing' })) };
    }
    const op = found && found.record; // what the registry read of the descriptor, once (registry.js readDescriptor)
    if (!op) {
      const known = callable.join(', ');
      const message = typeof opId === 'string' || opId === undefined ? `unknown operation ${JSON.stringify(opId)} (known: ${known})`
        : `unknown operation (an op that is not a string; known: ${known})`;
      return { refusal: refuse(null, engineError(CODES.UNKNOWN_OPERATION, message), { fullOp: typeof opId === 'string' ? opId : null }) };
    }
    // Then the input, for a known operation: the request must be a plain object whose own properties are data, and its `input` is
    // copied once into the frozen snapshot (snapshot.js) - before its shape, the operation cell or anything else looks at it.
    const notPlain = (code, path) => {
      const where = path.length ? path.join('/') : 'the top';
      return { refusal: refuse(opId, invalid(op, `invalid input: the request is not plain data (${code} at ${where})`, [`${code} at ${where}`], [{ code, path }])) };
    };
    const shell = requestShell(request);
    if (shell.refusal) return notPlain(shell.refusal, shell.path);
    const offered = shell.input;
    const asked = stockBuildCliPlan && opId === 'app.plan' ? Reflect.apply(planGrant, undefined, [offered]) : null; const grant = asked === 'owned' || asked === 'stock' ? asked : null; /* the host's plan grant, asked once: exactly 'stock' (stock validation) or 'owned' (that, and the adopted spec handed on as it is, snapshot.js); anything else is no grant */ const snap = offered === undefined ? { value: undefined, copy: copyWithoutSnapshot } : snapshot(offered, profile.limits, takeOwned(ownedInputs, offered), grant === 'owned');
    if (snap.refusal) return notPlain(snap.refusal.code, ['input', ...snap.refusal.path]);
    const input = snap.value;
    const issues = inputIssues(inputOf(op, profile.name !== 'local'), input);
    if (issues.length) {
      const problems = issues.map((i) => i.problem);
      return { refusal: refuse(opId, invalid(op, `invalid input for '${op.id}': ${problems.join('; ')}`, problems, issues.map((i) => i.finding))) };
    }
    // The operation's own option schema is part of the input's shape (pure: it reads only the snapshot), so it is checked with the
    // generic shape, before the operation cell: a misshapen request is INVALID_INPUT whatever the profile has for the operation.
    // op.admit answers a list of findings { code, path, problem } (worded generically here), or one refusal in the operation's own
    // words { message, findings: [{ code, path }], details? } - spec.render's, which its command line has always printed as they are;
    // `details` is what that command line printed for it (configuration.recover's printed object and stderr line).
    if (typeof op.admit === 'function') {
      const admitted = op.admit(input);
      if (!Array.isArray(admitted)) {
        return { refusal: refuse(opId, engineError(CODES.INVALID_INPUT, admitted.message, { safe: { findings: admitted.findings }, ...(admitted.details ? { details: admitted.details } : {}) })) };
      }
      if (admitted.length) {
        const problems = admitted.map((f) => f.problem);
        return { refusal: refuse(opId, invalid(op, `invalid input for '${op.id}': ${problems.join('; ')}`, problems, admitted.map(({ code, path }) => ({ code, path })))) };
      }
    }
    const cell = decideOperation(profile, op.id);
    if (cell) return { refusal: refuse(opId, engineError(cell.code, cell.message, { details: cell.details })) };
    // The variants this input takes are profile cells too, decided here from the snapshot alone, before any hook is read: a request
    // the profile refuses is refused whatever the host's hooks do.
    const variants = (op.variants || []).filter((v) => v.applies(input)).map((v) => v.id);
    const variant = decideVariants(profile, op.id, variants);
    if (variant) return { refusal: refuse(opId, engineError(variant.code, variant.message, { details: variant.details })) };
    // A capability or engine service the input needs and the host did not give is refused now, before any hook - host code - is read:
    // the policy is decided first without the hooks (an absent `enabledKinds` constrains nothing), so its own refusal still wins.
    const lacking = capabilityRefusal(op, input, declared) || serviceRefusal(op, input, services.available);
    if (lacking) return { refusal: refuse(opId, gate({ op, input, profile, rollout, capabilities: declared, variants }).error || lacking) };
    // The hooks are the host's, each read once. `enabledKinds` constrains what a build may create: an author reads it only for the early check, a NO_SPEC request never; it is snapshotted like the input.
    const given = hooks !== null && typeof hooks === 'object' ? hooks : {};
    const perCall = {};
    for (const name of (AUTHORING_ONLY.includes(op.id) && !earlyCheck) || NO_SPEC.includes(op.id) ? [] : ['enabledKinds']) {
      const value = given[name];
      if (value === undefined) continue;
      const held = snapshot(value, profile.limits);
      if (held.refusal) {
        const problem = `${name} is not plain data (${held.refusal.code})`;
        return { refusal: refuse(opId, invalid(op, `invalid input for '${op.id}': ${problem}`, [problem], [{ code: held.refusal.code, path: [name] }])) };
      }
      perCall[name] = held.value;
    }
    const decision = gate({ op, input, profile, rollout, capabilities: declared, variants, perCall });
    if (decision.error) return { refusal: refuse(opId, decision.error) };
    const missing = serviceRefusal(op, input, services.available);
    if (missing) return { refusal: refuse(opId, missing) };
    // A native operation's ports are the host's invocation (native-views.js), composed once and judged against its admission needs now,
    // so a host that lacks one is refused before anything is called.
    let native = null;
    if (op.native) {
      touch(); // the invocation is the host's ports (native-views.js): judging it reads them; an app it selects for an operation that takes none, naming another than the input, is invalid input, never ignored (NATIVE_RUNS `selection`; no native operation takes none yet)
      const judged = admitNative(op, ownData(given, 'invocation'), profile.name, input);
      if (judged.refusal || judged.invalid) return { refusal: refuse(opId, judged.refusal ? capabilityUnavailable(op, judged.refusal.capability, judged.refusal.why) : invalid(op, `invalid input for '${op.id}': ${judged.invalid}`, [judged.invalid], [{ code: 'not-applicable', path: ['app'] }])) };
      native = judged.native;
    }
    // The listener is not read here: the ports' method shapes are still to be checked (dispatch), and a hook that throws must not answer for a request admission refuses. What settles
    // the run is read now, once, never from the descriptor again (a pending run does not own it): `id`, the lookup key (findChecked verified the descriptor declares it); the refusal hook, under safe diagnostics only, read once BEFORE `mutates` (so a hook whose read turns `mutates` true is seen); `mutates`; `schema`, the record's.
    const refusal = full ? undefined : found.op.refusal;
    const early = earlyCheck && (op.uses || []).includes('unsupported') ? earlyCheck() : null;
    return { op, id: opId, mutates: found.op.mutates === true, refusalHook: typeof refusal === 'function' ? refusal : null, schema: answerSchema(resultSchema(op, profile.name !== 'local'), early), input, copy: snap.copy, hooks: given, notices: decision.notices, native, grant, unsupported: early ? () => early.unsupportedIn(profile, { operation: opId, spec: input.spec, rollout, enabledKinds: perCall.enabledKinds }) : null };
  }

  // Step 7 and the settlement. `evidence.published()` is what the run's staging publication is known to have done (native-views.js),
  // null until a native run opened one and while nothing was published; dispatch points it at the run's views once they are open.
  async function dispatch(admitted, evidence, touch) {
    const { op, id, mutates, refusalHook, schema, copy, hooks, notices, native, grant, unsupported } = admitted; // id, mutates and the hook settle the run (admit)
    loadImplementation(op, hosted); // first, before any host port is read: a load failure throws as it did at creation (registry.js), outside the operation
    const bindings = pinPorts(ports, op, admitted.input, profile.name !== 'local', touch);
    if (bindings.refusal) return refuse(id, bindings.refusal);
    // Admitted in full (shape, profile and variants, services, capabilities, bound methods): the warning listener is read once, now.
    const listener = hooks.onWarning;
    const onWarning = typeof listener === 'function' ? listener : null;
    // Only a run that does credential work reads the token source and names an identity (bindings.js usesTokens). What the run hands
    // back is read whatever it does (redaction.js): the reading is opened first.
    const credentialed = usesTokens(op, admitted.input);
    if (credentialed) touch();
    const reading = redaction({ redactor: redactorOf, credentialed, native: native !== null, full, onWarning, scope: evidence.scope });
    const scope = reading;
    const { look, unread } = guards(evidence.scope);
    evidence.reading = reading; if (findings) evidence.trace = findings().createFindingTrace();
    const cache = credentialed ? tokenPort() : null;
    let tokens = null;
    if (cache) {
      // What this run may use beyond the ports themselves: its tokens, under the identity the host names now (tokens.js). A host whose
      // identity read throws has had nothing sent: under 'safe' that is a failure that changed nothing, under 'full' the throw, as before.
      try {
        tokens = tokensForCall({ source: tokenSource.source, cache, makeCache, scope });
      } catch (thrown) {
        if (full) throw thrown;
        return { ok: false, op: id, result: null, warnings: [], error: projectFailure({ id, mutates: false }, thrown, sdk, touch, unread) };
      }
    }
    // The run's warnings, kept by its reading; one that is not plain data is not kept or passed on, and the answer then says so.
    const { warnings, warn } = reading;
    let wrote = false;
    // An answer the engine makes up says 'unknown' after a mutating operation, a write the run said it asked (`wrote`), or a publication.
    const untouched = () => (mutates || wrote || evidence.published() ? 'unknown' : 'nothing');
    const refuseNotPlain = (thrown, kept) => ({
      ok: false, op: id, result: null, warnings: kept, error: engineError(CODES.NOT_PLAIN_DATA, thrown.message, { outcome: untouched() }),
    });
    // The envelope, held to plain data and read (redaction.js settleFull): the warnings, the result and every field of the error (its
    // details too) must be plain data in every run, so an answer that is not is refused the same with or without a token.
    const settleFull = (envelope) => reading.settleFull(envelope, refuseNotPlain);
    // Under 'safe': a new envelope. A warning is free text an operation wrote, so neither answer carries one: a failed answer has the
    // fixed note DROPPED_WARNINGS, a successful one WITHHELD_WARNINGS (delivered to the host now, once). A successful answer is
    // assembled from its operation's declared result schema first (result-schema.js, through safe-envelope.js) - only declared fields,
    // read from data descriptors, diagnostic lists counted and cut before anything walks them - and only that small new value is then
    // scrubbed. A failure the answer reports in its own domain (an invalid spec, a verify report with missing checks) is findings, as
    // a thrown one's is; an engine value outside its registry is a broken contract, which the boundary answers with the fixed envelope.
    const settleSafe = (envelope) => {
      const fail = (error) => ({ ok: false, op: id, result: null, warnings: warnings.length || reading.refusedWarning() ? [DROPPED_WARNINGS] : [], error });
      if (!envelope.ok && !(embedding && reading.refusedWarning())) return fail(envelope.error);
      if (reading.refusedWarning()) return fail(engineError(CODES.NOT_PLAIN_DATA, 'a warning is not plain data', { outcome: untouched() }));
      const notPlain = () => fail(engineError(CODES.NOT_PLAIN_DATA, 'not plain data', { outcome: untouched() }));
      let result;
      try {
        // The projector reads data descriptors only, so a refusal out of it is its own (result-schema.js), known by its code. It is
        // handed the schema this run was admitted with and the run's mark, each by name: the descriptor is not asked again.
        result = projector.result(id, envelope.result, { schema, unread, trace: evidence.trace });
      } catch (thrown) {
        if (ownData(thrown, 'code') !== CODES.NOT_PLAIN_DATA) throw thrown;
        return notPlain();
      }
      try {
        result = reading.safeResult(result);
      } catch (thrown) {
        if (!reading.isRefusal(thrown)) throw thrown;
        return notPlain();
      }
      const answer = { ok: true, op: id, result, warnings: warnings.length ? [WITHHELD_WARNINGS] : [] };
      const rebuilt = projector.notices(notices);
      if (rebuilt.length) answer.policyNotices = rebuilt;
      if (warnings.length && onWarning) {
        try {
          if (embedding) reading.tell(onWarning, WITHHELD_WARNINGS); else onWarning(WITHHELD_WARNINGS);
        } catch {
          // The host's own listener failing changes nothing about the answer it is being told.
        }
      }
      return answer;
    };
    // A failure settled after the run's publication was dispatched says what it may have changed and carries its facts - on the way
    // in, so the safe projection words it so, and (run's conclude) on the way out, as the projection keeps only what its code defines.
    const settle = (envelope) => {
      // A reading that failed (redaction.js: the host's redactor failed, or a text is past the reader's bound) is the run's
      // answer, whatever the operation made of the throw it was handed: run() says it in its own words.
      const failedReading = typeof reading.failure === 'function' ? reading.failure() : null;
      if (failedReading) throw failedReading;
      const facts = evidence.published();
      const published = (answer) => (facts && !answer.ok ? { ...answer, error: withPublication(answer.error, facts, unread) } : answer);
      if (!full) return settleSafe(published(envelope));
      const settled = published(settleFull(published(envelope)));
      // The policy's notices are engine-owned text; a request with any (only a constrained one, never the command line's) carries them.
      if (settled.ok && notices.length) return { ...settled, policyNotices: notices.map((n) => ({ code: n.code, message: n.message, details: { ...n.details } })) };
      return settled;
    };
    // The answer `settle` makes for a value told that is not plain data, for the final hand-over (redaction.js finish) to make.
    evidence.notPlain = (words, kept, facts = evidence.published()) => {
      if (!full) return { ok: false, op: id, result: null, warnings: [DROPPED_WARNINGS], error: engineError(CODES.NOT_PLAIN_DATA, 'a warning is not plain data', { outcome: untouched() }) };
      const answer = refuseNotPlain({ message: words }, kept);
      return facts ? { ...answer, error: withPublication(answer.error, facts) } : answer;
    };
    // The account changed under the run (tokens.js): that, not whatever the implementation made of the refused token, is the answer.
    const identityChanged = () => (tokens && tokens.identityChanged()
      ? settle({ ok: false, op: id, result: null, warnings, error: engineError(CODES.IDENTITY_CHANGED, IDENTITY_CHANGED_MESSAGE, { retry: true, outcome: untouched() }) })
      : null);
    // A native run's read session that faulted (native-views.js faultFailure): asked once the operation returned or threw, after any
    // commit, so a refusal latched after an acknowledged commit fails the run with the publication's facts, never as a success.
    const faulted = () => {
      const fault = evidence.fault();
      return fault ? settle({ ok: false, op: id, result: null, warnings, error: faultFailure(fault, { full, outcome: untouched(), unread }) }) : null;
    };
    let answer;
    const failed = (cause, as = { id, mutates }) => (full ? fullFailure(as, cause, sdk, touch, unread) : projectFailure(as, cause, sdk, touch, unread));
    // A binding that failed to initialize (pinPorts) fails here, where the operation would have read it, through the same path; as
    // nothing was dispatched, it changed nothing even for an operation that mutates.
    const unstarted = { id, mutates: false };
    if (bindings.thrown) return settle({ ok: false, op: id, result: null, warnings, error: failed(bindings.thrown.cause, unstarted) });
    // A native run's views (native-views.js): opened only now, every check passed, so a request refused anywhere above made none. A
    // composition that cannot become a run (the host signs its own requests) sent nothing, so it changed nothing.
    let nativePorts = null;
    if (native) {
      touch();
      try {
        const opened = openNative({ op, native, input: admitted.input, scope, parseUrl: services.facts.parseUrl, warn, sdkHost, hostedReads });
        nativePorts = opened.ports;
        tokens = opened.tokens;
        evidence.published = opened.published;
        evidence.fault = opened.fault;
      } catch (cause) {
        return settle({ ok: false, op: id, result: null, warnings, error: failed(cause, unstarted) });
      }
    }
    try {
      answer = await op.run(operationContext(op, { input: handOver(admitted), copy, ports: nativePorts || reading.ports(bindings.ports), facts: countedFacts({ ...runFacts(ownedInputs, services.facts), ...(evidence.trace ? { trace: evidence.trace } : {}) }, touch), tokens: native ? null : tokens, warn, failure, CODES, safe: !full, wrote: () => { wrote = true; }, hosted: hostedView(profile.name !== 'local', tokenSource && tokenSource.source), unsupported, stockBuildCliPlan: grant !== null && id === 'app.plan' }));
    } catch (cause) {
      const changed = identityChanged() || faulted();
      if (changed) return changed;
      return settle({ ok: false, op: id, result: null, warnings, error: failed(cause, { id, mutates: mutates || wrote }) });
    }
    const changed = identityChanged() || faulted();
    if (changed) return changed;
    // An operation's own failure is its answer, so it keeps its message; a cause it attached is a diagnostic, kept only under 'full'.
    // An embedding run reads it once; the command line's, as before.
    const ownFailure = look(() => answer && answer[FAILURE]);
    if (ownFailure) return settle({ ok: false, op: id, result: null, warnings, error: embedding ? ownFailure : answer[FAILURE] });
    // An answer the operation says is a refusal (a legacy plan's { ok: false }) is, under 'safe', that refusal rather than a successful
    // answer carrying the build's own text; under 'full' the command line prints it itself, as before.
    const refusedAnswer = refusalHook ? refusalHook(answer, { engineError, CODES, look }) : null;
    if (refusedAnswer) return settle({ ok: false, op: id, result: null, warnings, error: refusedAnswer });
    // A native success says what its publication did from the invocation's evidence, as a failure does, and is delivered as the one
    // owned copy that was checked (native-views.js ownedSuccess): an answer that is not plain data, or names another publication
    // (none after an acknowledged commit, one never committed, an inconsistent none), is the operation's defect, settled with the facts.
    if (native) {
      const owned = ownedSuccess(answer, evidence.published(), unread);
      if (owned === null) {
        return settle({ ok: false, op: id, result: null, warnings, error: engineError(CODES.OPERATION_FAILED, 'the operation answered a result that is not plain data, or a publication its commit did not make', { outcome: untouched() }) });
      }
      return settle({ ok: true, op: id, result: owned, warnings });
    }
    return settle({ ok: true, op: id, result: answer, warnings });
  }

  // The one place a failed run's outcome is decided, after the last host code it runs (the SDK's projector included). A failure's own
  // 'nothing' or 'partial' stands; an 'unknown' (or none) is 'nothing' only when this invocation's record shows no contact: no member
  // read, no function called, of the host's ports, services, token source or SDK (hooks are the caller's code, as its request is).
  // Under 'safe' the error is rebuilt with it (docs/architecture/hosted-operations.md, "What a failure says it changed").
  function conclude(envelope, contact, facts, { scope, trace }) {
    if (envelope.ok) return envelope;
    const { look, unread } = guards(scope);
    const stated = ownData(envelope.error, 'outcome', unread);
    const outcome = stated === 'nothing' || stated === 'partial' ? stated : (contact ? 'unknown' : 'nothing');
    const own = { value: outcome, enumerable: true, writable: true, configurable: true };
    if (full) return outcome === stated || outcome !== 'nothing' ? envelope : { ...envelope, error: look(() => Object.defineProperty(envelope.error, 'outcome', own)) };
    const error = projector.error(envelope.error, envelope.op, outcome, unread, trace);
    return { ...envelope, error: facts ? withPublication(error, facts, unread) : error };
  }

  /**
   * @param {{ op: string, input: object }} request
   * @param {{ onWarning?: (message: string) => void, enabledKinds?: string[] }} [hooks]
   */
  async function run(request, hooks) {
    let opId = null;
    // An embedding run's one redaction scope (redaction.js): its reading, settlement and final hand-over all mark and ask it.
    const evidence = { published: () => null, fault: () => null, reading: null, notPlain: null, trace: null, scope: embedding ? createRedactionScope(redactorOf()) : null };
    let contact = false;
    const touch = () => { contact = true; };
    let outcome = null;
    let thrown;
    try {
      let admitted = admit(request, hooks, touch);
      request = null; // the snapshot is admitted's now, and admitted's is handed on (dispatch)
      if (admitted.refusal) {
        outcome = conclude(admitted.refusal, contact, null, evidence);
      } else {
        opId = admitted.id;
        const settled = dispatch(admitted, evidence, touch);
        admitted = null;
        outcome = conclude(await settled, contact, evidence.published(), evidence);
      }
    } catch (error) {
      thrown = error;
    }
    // The fixed envelope says the effect is not known, with the facts of a publication the run dispatched (staging-publish.js).
    const fallback = () => fallbackWithPublication(opId, () => evidence.published());
    // An embedding host is handed every answer - an operation's, a refusal before it ran, a full rejection (an error of the engine's
    // making, never what was thrown), a safe fallback - through ONE final hand-over (redaction.js finish), outside the try above so
    // its own rejection is not answered again. The command line's host reads its own answers, as it always did.
    if (embedding) {
      return finish(outcome, thrown, {
        reading: evidence.reading, scope: evidence.scope, redactor: redactorOf(), ownOp: opId !== null, full, fallback,
        notPlain: evidence.notPlain && ((words, kept) => conclude(evidence.notPlain(words, kept), contact, evidence.published(), evidence)),
      });
    }
    if (outcome !== null) return outcome;
    if (full) throw thrown;
    return fallback();
  }

  // run's parameters stay simple: a default or rest parameter keeps the argument as it was given, so the request - and the snapshot it
  // is adopted as - would stay live for as long as the operation runs. Its length is still the 1 that `hooks = {}` gave it.
  Object.defineProperty(run, 'length', { value: 1 });
  return Object.freeze({ describe, run });
}

module.exports = { createEngineWithProfile, projectFailure, CAPABILITIES, KNOWN, checkedOperation, prepareNativeRuns };
