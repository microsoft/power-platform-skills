'use strict';
// The WriterPorts: what the build's writer (scripts/lib/build-writer, engine/build/writer) may reach outside itself, handed to it as ONE
// frozen object for an attempt (`run.ports`, the same object as `callInputs.ports`), never replaced while the attempt runs.
//
//   clock        { now(), sleep(ms, { cancel }) }                engine/ports/clock.js
//   entropy      { uuid(), bytes(n) }                            engine/ports/entropy.js
//   url          { parse(text, base?) }                          engine/ports/url.js (a relative `text` is resolved against `base`)
//   hash         { sha256Hex(data) }
//   utf8         { decodeFatal(bytes) }                          OPTIONAL: the host's fatal UTF-8 decoder (one leading BOM dropped, null for
//                bytes that are not UTF-8; on Node scripts/host/node/ports/utf8.js), with which the pages phase decodes a page's bytes
//                (engine/features/pages/content.js sourceText); taken only when whole, never refused, and the engine's decoder is used
//                where a host hands none
//   files        { join, resolve, readBytes, appSource, readText }   the subset of the state modules' `files` port the writer may call;
//                readText(file) is a file's text as Node's fs.readFileSync(file, 'utf8') answers it - synchronously, its byte order mark
//                and line ends kept, each ill-formed UTF-8 subpart one U+FFFD; a file not there fails coded ENOENT and a folder coded
//                EISDIR, with Node's own messages (engine/tests/port-conformance/writer-files.js)
//   diagnostics  { line(text) }                                  one line the maker should see (keep-primary's report)
//   lag          { now(), sleep(ms), random() }                  the table provisioning's waits for a table just made (engine/features/tables/
//                entity-provision.js provisionDataModel): a plain wait with no cancel, its own clock reading and its own jitter draws - not
//                clock and entropy, whose sleep is cancellable and whose draws are another stream (scripts/host/sdk-build.js says why)
//   leases       { workspaceOf, withBuild, acquirePages, isBuildActive }   the build's locks
//   pageViews    { guessedPageViews(src, options?) }             engine/ports/page-views.js: what a page's source names as views; its plain
//                `parser` marker, when a boolean, is kept on what is taken (takeWriterPorts), so the writer's entry can refuse a reader
//                with no parser before its first request
//   makerSdk     { load() }                                      the maker SDK module (createMakerSdk, createNodeWorkspaceStorage, SdkError,
//                ...), loaded when load() is CALLED and not before: a build that never asks loads no SDK bundle (creates-port.test.js)
//   scratch      { make(prefix), remove(dir) }                   a throwaway folder for a run that keeps nothing (the Node host's
//                scripts/host/node/scratch.js: make answers a fresh folder whose name starts with `prefix`, remove takes it and all it
//                holds, a folder already gone being no error)
//   stores       { pageOwnership, pagePublish, webResources, dashboardCreations, defaultViewHolds }   the workspace records the writer
//                keeps, each the shape its engine/state (or engine/features/views) factory makes; and three host stores, each the
//                shape its host's store half has (two with no engine factory yet; the managed binding store's rules are the engine's):
//                  viewContinuations { readRecord(dir, file), amendRecord(dir, file, change), holdsDraftFile(dir, id) }   the record
//                  of an ordinary view create that stopped with its outcome unknown (host/ordinary-view-continuation.js):
//                    readRecord      the record `file` of workspace `dir`, or null when there is none; throws for one it cannot trust
//                    amendRecord     run change(current) under the record's lease and make what it answers so (null: nothing, false:
//                                    remove, an object: write), read back; throws when the lease is not taken, change throws, or the
//                                    result does not read back as asked
//                    holdsDraftFile  whether the workspace holds a plain file views/<id>.json (false when it cannot be read)
//                  managedBindings   { workspaceRoot, fingerprint, join, inspect, readText, writeAtomic, withLease, epochHold,
//                  sha256Hex, uuid, now, parseUrl, redact }   the FILE side of the binding store of record, whose rules the engine holds
//                  (engine/managed/managed-bindings.js createManagedBindings(store)); each member's contract is engine/ports/managed-bindings-store.js
//                  refusedViewCreates { placeOf(store, token), readAt(at), underLease(at, change), fileOf(at) }   the companion record of
//                  a stable view create that service protection limits refused before it ran (host/stable-view-refusal.js):
//                    placeOf     where attempt `token`'s companion of binding store `store` lives ({ root, base, name, storeSha256 },
//                                beside the store's `file`), or null for a store kept nowhere or no token
//                    readAt      the companion at `at`, or null when there is none; throws for one it cannot trust
//                    underLease  run change(current) under the companion's lease and make what it answers so (null: nothing, false:
//                                remove, an object: write), read back; throws when the lease is not taken, change throws, or the
//                                result does not read back as asked
//                    fileOf      the companion's file, as a message names it
//
// Members the writer's parts do not all use yet are in the contract all the same (pageViews, makerSdk, scratch, the host stores):
// every composition hands them, so a part that comes to use one takes it with the rest. One that loads a module the default build
// must not load (makerSdk, scratch, viewContinuations, defaultViewHolds, refusedViewCreates) is handed as functions that load it when called.
//
// Every member is taken, with each method the writer calls, BEFORE the writer reads its spec or options (takeWriterPorts): a host
// that composes the writer wrongly is refused by name, with nothing read, sent or written, and the writer keeps only what was taken -
// each member, each store and each method read once, every method bound to its own port, all frozen. It never reads the host's object
// again: a set backed by getters, or one that changes after it was read, would otherwise pass the check and then fail after the build
// sent something, or in a cleanup (engine/support/required-ports.js takePorts). The Node composition is scripts/host/sdk-build.js
// nodeWriterPorts; the in-memory one, scripts/tests/helpers/memory-writer-ports.js.
//
// The writer's latches that outlive one attempt and end with the invocation (`run.invocation`) are not ports: they are made by the
// entry that runs the attempts (engine/build/entry-pair.js) and taken here too (takeWriterInvocation).
//
// Nor are the makers of what an attempt uses when its options hand none (WRITER_DEFAULTS, takeWriterDefaults): the publication barrier
// (`opts.publicationBarrier`) and the command states' publication observer (`opts.commandStateObserver`). The composition hands them
// (scripts/host/sdk-build.js nodeWriterDefaults: host/publication-barrier.js createPublicationBarrier and host/command-state-run.js
// createCommandStatePublicationObserver), and the attempt calls one exactly where it made its own before - so the object is the same
// and is made at the same moment - and the writer requires neither module. Two more are handed the same way and called only where
// they are used: the genpage SDK of a pages part handed none (`opts.genpage`: host/genpage-sdk.js makeGenpageSdk, called by the pages
// phase with the part's arguments) and the ambient route's theme run (host/app-theme-reads.js ambientThemeRunFor, called by run-notes).

const { takePorts, portMissing, PORT_MISSING } = require('../support/required-ports.js');
const { LEASE_METHODS } = require('./leases.js');
const { PAGE_VIEWS_METHODS } = require('./page-views.js');
const { MANAGED_BINDINGS_STORE_METHODS, takePortsWithStore } = require('./managed-bindings-store.js');

const WRITER_PORTS = Object.freeze({
  clock: Object.freeze(['now', 'sleep']),
  entropy: Object.freeze(['uuid', 'bytes']),
  url: Object.freeze(['parse']),
  hash: Object.freeze(['sha256Hex']),
  files: Object.freeze(['join', 'resolve', 'readBytes', 'appSource', 'readText']),
  diagnostics: Object.freeze(['line']),
  lag: Object.freeze(['now', 'sleep', 'random']),
  leases: LEASE_METHODS,
  pageViews: PAGE_VIEWS_METHODS,
  makerSdk: Object.freeze(['load']),
  scratch: Object.freeze(['make', 'remove']),
  // Each store with the methods the writer calls on it (not every method its factory makes): a host's store may make more.
  'stores.pageOwnership': Object.freeze(['readPageOwnership', 'recordPageCreation', 'recordPagePending', 'recordPageVerdict', 'readPendingCreations', 'completePendingCreations', 'creationIds']),
  'stores.pagePublish': Object.freeze(['readPublishedPages', 'writePublishedPages', 'sameFileVersions']),
  'stores.webResources': Object.freeze(['openUnconfirmedWebResources']),
  'stores.dashboardCreations': Object.freeze(['openDashboardCreations']),
  'stores.defaultViewHolds': Object.freeze(['defaultViewHolds', 'holdPersistedDefaultViews']),
  'stores.viewContinuations': Object.freeze(['readRecord', 'amendRecord', 'holdsDraftFile']),
  'stores.managedBindings': MANAGED_BINDINGS_STORE_METHODS,
  'stores.refusedViewCreates': Object.freeze(['placeOf', 'readAt', 'underLease', 'fileOf']),
});

// A port a host may hand or not (takePorts' optional ports: taken only when whole, never refused).
const WRITER_OPTIONAL_PORTS = Object.freeze({
  utf8: Object.freeze(['decodeFatal']),
  primaryLengths: Object.freeze(['open']),
  // open({ workspaceDir, environment, solution, app, solutionId?, create?, end? }) -> { note(table, { id, rows }), end(), read() }, or undefined where the workspace
  // keeps none and neither `create` nor `end` asks for one: the tables this app's first build made (engine/state/first-build-tables.js). A host without it asks.
  firstBuildTables: Object.freeze(['open']),
  // open({ workspaceDir, environment, solution, app, clear? }) -> { clear(), keep(rules), read() }, or undefined where `clear` finds no record to empty: the business rules this environment cannot host, for a later verify
  // (engine/state/unavailable-rules.js). A host without it keeps none.
  unavailableRules: Object.freeze(['open']),
  // any(workspaceDir) -> whether a save the service refused is written down there, thrown when that cannot be told; open({ workspaceDir, environment, approved, warn, flags }) -> { guard, takeCopy, settleDisplaced, waiting }
  // (engine/features/app/save-conflict.js). A host without it leaves the workspace copy of a refused save as it is, and the next run stops at it.
  saveConflicts: Object.freeze(['any', 'open']),
  // open({ workspaceDir, environment, solution, app, create? }) -> { read(), write(held), drop() }, or undefined where there is none and `create` does not ask for one: what
  // this workspace's builds of the app owe the solution's creation record (engine/state/creation-record-file.js). A host without it keeps none.
  creationRecordFile: Object.freeze(['open']),
});

// One invocation's latches: the protected configuration hookup of each managed create gate, kept across whole-build retries, and the
// configuration quarantine acknowledgments an attempt has already spent. Both held by identity, never serialized.
const WRITER_INVOCATION = Object.freeze({
  protectedHookups: Object.freeze(['get', 'set']),
  spentAcks: Object.freeze(['has', 'add']),
});
const WRITER_OPTIONAL_INVOCATION = Object.freeze({
  admitted: Object.freeze(['has']),
});

/**
 * Take the writer's ports once, or refuse a writer composed without one of them: a TypeError coded PORT_MISSING naming each missing
 * member and method (`stores.webResources.openUnconfirmedWebResources`). A store is a group (`stores`), read once for all its stores.
 * @param {string} where - the entry that takes them, for the message
 * @param {object} ports - the WriterPorts as the host composed them
 * @returns {Readonly<object>} what was read: the WriterPorts shape, each method bound to its port; the writer uses only this
 */
function takeWriterPorts(where, ports) {
  if (ports === null || (typeof ports !== 'object' && typeof ports !== 'function')) return takePorts(where, ports, WRITER_PORTS);
  // The page readers' `parser` marker (engine/ports/page-views.js) is a plain value, not a method, so takePorts leaves it behind - and the
  // writer's entry, handed only what was taken, could not see a reader with no parser before its first request. So the port set is read
  // through a stand-in that reads each port from the host's set exactly as takePorts would (once, in the same order, a throw counting as
  // absent), keeping the page readers' object it was answered; its marker is read from that object once, after the take, and kept on the
  // taken readers only when it is a boolean (a getter that throws, or any other value, is unknown, and nothing is kept). A set taken
  // before (entry-pair's first take, handed the body) carries it on, so every later take sees the host's marker.
  let readers;
  const heads = [...new Set(Object.keys(WRITER_PORTS).map((name) => name.split('.')[0]))];
  const through = Object.create(null);
  for (const head of heads) {
    Object.defineProperty(through, head, {
      get: head === 'pageViews' ? () => (readers = ports[head]) : () => ports[head],
      enumerable: true,
    });
  }
  // The managed binding store is taken whole only where the build uses it (engine/ports/managed-bindings-store.js takePortsWithStore).
  const taken = takePortsWithStore(where, through, WRITER_PORTS);
  let parser;
  try {
    parser = readers.parser;
  } catch {
    parser = undefined;
  }
  // The optional decoder is read last, once, after every port above, so the host's set is read in the order it always was.
  const extra = takePorts(where, ports, {}, WRITER_OPTIONAL_PORTS);
  const withUtf8 = Object.keys(extra).length ? Object.freeze({ ...taken, ...extra }) : taken;
  if (typeof parser !== 'boolean') return withUtf8;
  return Object.freeze({ ...withUtf8, pageViews: Object.freeze({ ...taken.pageViews, parser }) });
}

/**
 * Take one invocation's latches once (the same refusal, naming `protectedHookups.get` and so on). What is answered holds the latches'
 * own methods bound to them, so every attempt that takes them shares the one WeakMap and the one WeakSet.
 * @param {string} where
 * @param {{ protectedHookups: WeakMap, spentAcks: WeakSet }} invocation
 * @returns {Readonly<{ protectedHookups: { get, set }, spentAcks: { has, add } }>}
 */
function takeWriterInvocation(where, invocation) {
  // `admitted` (engine/build/entry-pair.js createInvocation: the grant decisions this invocation's pair minted) is optional here: an
  // invocation without it admitted nothing, and the grant backstop (engine/build/grant-admission.js requireAdmission) then refuses every
  // apply that grants. It is read after the two latches, so an invocation's latches are read in the order they always were.
  const taken = takePorts(where, invocation, WRITER_INVOCATION);
  const { admitted } = takePorts(where, invocation, {}, WRITER_OPTIONAL_INVOCATION);
  return admitted === undefined ? taken : Object.freeze({ ...taken, admitted });
}

// Each a function that makes a new one: publicationBarrier() -> the attempt's publication barrier, commandStateObserver() -> the command
// states' publication observer of an attempt that applies command states, genpageSdk(...args) -> the genpage SDK of a pages part, made
// from the arguments host/genpage-sdk.js makeGenpageSdk takes. themeRun(sdk) answers the ambient route's theme run of that SDK (on Node
// host/app-theme-reads.js ambientThemeRunFor: one run per SDK, so a whole-build retry with the same SDK keeps what the theme proved); the
// engine route asks its lease's theme port instead, and never this.
// A member is a function (null here) or a group of functions (the list of the methods the writer calls on it, as WRITER_PORTS names a
// port's), taken as takePorts takes a port: read once, each function bound to what held it, all frozen as handed.
//
// The managed settlements of the feature parts are groups made over ONE managed feature contract (engine/managed/
// managed-feature-contract.js), the one a host keeps for all its runs: its halt-once memory and its confirmation table are that
// instance's, so every group a host hands is made over the same one (on Node the library bindings' single instances, each looked up
// when called; scripts/host/sdk-build.js nodeWriterDefaults).
//   managedContract     confirmUncertainPublication(options): the contract's read-only confirmation of an uncertain publish
//                       (the dashboards part, for a stored dashboard the spec no longer declares); createManagedTablePublisher(args,
//                       wiring?): the run's managed table publisher over that contract (engine/managed/managed-scope-publisher.js)
//   formSettlement      reconcileDeclaredForm(args, runner?) (engine/features/forms/form-layout-reconcile.js)
//   workflowSettlement  settleDeclaredRule(args), settleDeclaredBpf(args) (engine/features/process-flows/rule-settlement.js and
//                       bpf-settlement.js)
//   dashboardSettlement openPlainDashboardPublication(args), withDashboardWorkspaceScope(args, fn), boundCoordinator(bound, scope),
//                       settleDeclaredDashboard(args), publishDeclaredDashboard(args) (engine/features/dashboards: the plain
//                       publication, the recovery workspace and the reconcile, each made once over the contract)
//   stableCreates       createStableCreates(args, runner?, creationPort?): the stable create identities (host/creates-stable-build.js)
//   configuration       the configuration kinds' host half: assertCreatesClear(workspaceDir, { spec, env, languageCode, phases,
//                       quarantineAcknowledgment }) -> { quarantineIds, acknowledged, deferredUnits }, the create receipt guard an apply
//                       runs under its build lease before the attempt sends anything (it reads the workspace's receipt files);
//                       protectedConfigurationFor, called with (gate, store, { env, approvals, retirements }) -> the protected hookup
//                       over a deferred managed-create gate and its binding store, made with the host's not-found code and protected
//                       maker; createConfigurationRuntime(args, view?, scope?), sweepPendingConfiguration(spec, opts) and
//                       carriedConfiguration(bound, ops) (host/configuration-build.js: the runtime of the configuration kinds, the
//                       sweep of an earlier build's unfinished attempt, and the view and scope an engine lease carries)
//   provisioning        provisionSolution({ sdk, provision, runner, solution }): the solution step's create-or-reuse of the solution
//                       (engine/features/tables/entity-provision.js); on Node the library binding's export as the writer loaded
//   viewRecovery()      answers the view publication recovery's visit(options) (engine/managed/view-publication-recovery.js), made over
//                       the same managed feature contract; asked only by an apply whose binding store holds a publish that may have been sent
// And two a host may hand or not (WRITER_DEFAULTS_OPTIONAL): where it hands none the engine's own is used, so no host must.
//   pushPreview()       answers { runPushPreview, previewItemsFromPlan } for a dry run's push preview (engine/build/push-preview.js);
//                       else one over the writer's scratch and maker SDK ports
//   workflowDrive()     answers a module whose bindWorkflowPort(workflowPort) the engine route's run calls on it
//                       (engine/features/process-flows/workflow-drive.js); else that module
const WRITER_DEFAULTS = Object.freeze({
  publicationBarrier: null,
  commandStateObserver: null,
  genpageSdk: null,
  themeRun: null,
  managedContract: Object.freeze(['confirmUncertainPublication', 'createManagedTablePublisher']),
  formSettlement: Object.freeze(['reconcileDeclaredForm']),
  workflowSettlement: Object.freeze(['settleDeclaredRule', 'settleDeclaredBpf']),
  dashboardSettlement: Object.freeze(['openPlainDashboardPublication', 'withDashboardWorkspaceScope', 'boundCoordinator', 'settleDeclaredDashboard', 'publishDeclaredDashboard']),
  stableCreates: Object.freeze(['createStableCreates']),
  configuration: Object.freeze(['assertCreatesClear', 'protectedConfigurationFor', 'createConfigurationRuntime', 'sweepPendingConfiguration', 'carriedConfiguration']),
  provisioning: Object.freeze(['provisionSolution']),
  viewRecovery: null,
});

// The members only some builds use: the page backend's maker (a build whose pages part is handed `opts.genpage`, or runs no pages
// phase, never calls it) and the theme run (asked only where a declared theme is applied, on the ambient route). A host that hands
// none still builds what needs none, as it did when the composition handed only the makers it then called. A build that will need one
// the host did not hand is refused at the writer's entry, before any request (refuseUnhandedDefaults); the member itself refuses,
// typed as any other (PORT_MISSING, naming it), where it is called - the backstop for a need the entry cannot see from the spec.
// So are the managed settlements: only an apply settles, and each only for what its spec declares (engine/build/writer/entry.js). And the
// configuration kinds' host half: only an apply runs the receipt guard and the configuration runtime (a dry run returns its plan first).
// So are the solution's provisioning (an apply's solution step) and the view publication recovery (an apply with a binding store).
const WRITER_DEFAULTS_WHEN_USED = Object.freeze(['genpageSdk', 'themeRun', 'managedContract', 'formSettlement', 'workflowSettlement', 'dashboardSettlement', 'stableCreates', 'configuration', 'provisioning', 'viewRecovery']);
// The members of a group only some of its builds call, where every apply calls the group's others (engine/build/writer/when-used.js):
// the configuration runtime (a spec that uses configuration) and the protected hookup (an apply handed a managed-create gate), where every
// apply runs the receipt guard, the sweep and, on the engine route, the carrier. Each such member is taken alone, and one not handed is
// held as `group.member` and refused only by a build that will call it; any other member not handed refuses the whole group, as before.
const WRITER_DEFAULT_MEMBERS_WHEN_USED = Object.freeze({ configuration: Object.freeze(['protectedConfigurationFor', 'createConfigurationRuntime']) });
// The makers a host may leave out (above): taken where handed, absent from the taken copy where not.
const WRITER_DEFAULTS_OPTIONAL = Object.freeze({ pushPreview: null, workflowDrive: null });

// What a member handed wrongly is taken as: in its shape, each function throwing the take's refusal, made anew where it is called.
// `transient: false`: a whole-build retry cannot supply what the host did not hand (engine/transport/retry-policy.js, RETRY.NEVER).
// The when-used members a taken copy holds in place of what the host did not hand, kept on that copy under this module's own symbol,
// not enumerable: the copy's keys, a spread of it and a deep comparison stay as they were, and a copy taken again from it
// (engine/build/entry-pair.js hands the body the pair's copy, which the body takes again) keeps the list although its stand-ins are then
// the take's bound copies of them. A symbol and not a table by copy: a table filled per build would outlive the build in the module.
const UNHANDED = Symbol('when-used defaults not handed');

function carriedUnhanded(defaults) {
  if (defaults === null || (typeof defaults !== 'object' && typeof defaults !== 'function')) return [];
  try {
    const carried = defaults[UNHANDED];
    return Array.isArray(carried) ? [...carried] : [];
  } catch {
    return [];
  }
}

// `refusal.first` the port and member the take found first missing, where it said (a group's port name has a dot of its own); else
// portMissing reads them off the first name.
function refusedWhenUsed(refusal, shape) {
  const refuse = () => {
    throw portMissing(refusal.message, refusal.ports, refusal.first);
  };
  return shape === null ? refuse : Object.freeze(Object.fromEntries(shape.map((method) => [method, refuse])));
}

/**
 * Take the makers of an attempt's defaults once: every member read once, in WRITER_DEFAULTS order. One every build calls missing is
 * refused at once (the same refusal, naming `publicationBarrier` or `commandStateObserver`); one only some builds use
 * (WRITER_DEFAULTS_WHEN_USED) is refused when it is called.
 * @param {string} where
 * @param {{ publicationBarrier: () => object, commandStateObserver: () => object, genpageSdk?: (...args) => object, themeRun?: (sdk) => object, managedContract?: object, formSettlement?: object, workflowSettlement?: object, dashboardSettlement?: object, stableCreates?: object, configuration?: object, provisioning?: object, viewRecovery?: () => Function }} defaults
 * @returns {Readonly<{ publicationBarrier: () => object, commandStateObserver: () => object, genpageSdk: (...args) => object, themeRun: (sdk) => object, managedContract: object, formSettlement: object, workflowSettlement: object, dashboardSettlement: object, stableCreates: object, configuration: object, provisioning: object, viewRecovery: () => Function }>}
 */
function takeWriterDefaults(where, defaults) {
  const taken = {};
  const missing = [];
  const unhanded = carriedUnhanded(defaults);
  for (const [name, shape] of Object.entries(WRITER_DEFAULTS)) {
    if (Object.hasOwn(WRITER_DEFAULT_MEMBERS_WHEN_USED, name)) {
      takeMembers(where, defaults, name, shape, taken, unhanded);
      continue;
    }
    try {
      Object.assign(taken, takePorts(where, defaults, { [name]: shape }));
    } catch (error) {
      if (!error || error.code !== PORT_MISSING) throw error;
      if (WRITER_DEFAULTS_WHEN_USED.includes(name)) {
        taken[name] = refusedWhenUsed({ message: error.message, ports: error.ports, first: { port: error.port, member: error.member } }, shape);
        if (!unhanded.includes(name)) unhanded.push(name);
      }
      else missing.push(...error.ports);
    }
  }
  if (missing.length > 0) throw portMissing(`${where}: the host must supply ${missing.join(', ')}`, missing);
  for (const name of Object.keys(WRITER_DEFAULTS_OPTIONAL)) {
    let handed;
    try {
      handed = defaults[name];
    } catch {
      handed = undefined;
    }
    if (handed !== undefined && handed !== null) Object.assign(taken, takePorts(where, defaults, { [name]: null }));
  }
  if (unhanded.length > 0) Object.defineProperty(taken, UNHANDED, { value: Object.freeze(unhanded) });
  return Object.freeze(taken);
}

// A group with members only some builds call (WRITER_DEFAULT_MEMBERS_WHEN_USED): the group read once, each member read once, alone, and
// bound to the group as takePorts binds it. What is missing is listed in the group's order, as one take of the whole group lists it, so a
// group that lacks one of its every-apply members is refused whole, by the same words; one that lacks only members some builds call holds
// each as a stand-in of its own, named `group.member`.
function takeMembers(where, defaults, name, shape, taken, unhanded) {
  let group;
  try {
    group = defaults === null || defaults === undefined ? undefined : defaults[name];
  } catch {
    group = undefined;
  }
  const own = {};
  const missing = [];
  for (const method of shape) {
    try {
      own[method] = takePorts(where, { [name]: group }, { [name]: [method] })[name][method];
    } catch (error) {
      if (!error || error.code !== PORT_MISSING) throw error;
      missing.push(...error.ports);
    }
  }
  if (missing.length === 0) {
    taken[name] = Object.freeze(own);
    return;
  }
  const optional = WRITER_DEFAULT_MEMBERS_WHEN_USED[name];
  if (missing.some((port) => !optional.includes(port.slice(name.length + 1)))) {
    taken[name] = refusedWhenUsed({ message: `${where}: the host must supply ${missing.join(', ')}`, ports: missing }, shape);
    if (!unhanded.includes(name)) unhanded.push(name);
    return;
  }
  for (const port of missing) {
    own[port.slice(name.length + 1)] = refusedWhenUsed({ message: `${where}: the host must supply ${port}`, ports: [port] }, null);
    if (!unhanded.includes(port)) unhanded.push(port);
  }
  taken[name] = Object.freeze(Object.fromEntries(shape.map((method) => [method, own[method]])));
}

/**
 * Refuse, before the build sends anything, a build that will call a when-used member its host did not hand: `willCall(name)` answers
 * whether the build will call that member (engine/build/writer/entry.js, from the spec, the options and the route). It is asked only of a
 * member the host did not hand, so a host that handed them all (the command line) has nothing of its spec or options read here. The
 * refusal is the one the member would throw where it is called (PORT_MISSING, naming each such member in WRITER_DEFAULTS order, never
 * retried).
 * @param {string} where
 * @param {object} taken - what takeWriterDefaults answered
 * @param {(name: string) => boolean} willCall
 */
function refuseUnhandedDefaults(where, taken, willCall) {
  const unhanded = carriedUnhanded(taken);
  const names = Object.keys(WRITER_DEFAULTS).flatMap((name) => [name, ...(WRITER_DEFAULT_MEMBERS_WHEN_USED[name] || []).map((member) => `${name}.${member}`)])
    .filter((name) => unhanded.includes(name) && willCall(name));
  if (names.length > 0) throw portMissing(`${where}: the host must supply ${names.join(', ')}`, names);
}

module.exports = { WRITER_PORTS, WRITER_OPTIONAL_PORTS, WRITER_INVOCATION, WRITER_DEFAULTS, WRITER_DEFAULTS_WHEN_USED, WRITER_DEFAULT_MEMBERS_WHEN_USED, WRITER_DEFAULTS_OPTIONAL, takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults };
