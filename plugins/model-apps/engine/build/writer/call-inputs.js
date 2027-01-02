'use strict';
// What one call of the build is given, read once from its options. Moved from host/sdk-build.js unchanged.

const { PHASES } = require('../../support/stages.js');
const { typedOutcomesOf } = require('../../contract/typed-outcomes.js');
const { lazyFunctions } = require('../../support/lazy-functions.js'); const { familiesOf } = lazyFunctions(() => require('../../support/sdk-families.js')); // the SDK's members where the SDK places them; loaded at the first read, which an offline plan never makes

// One call of runSdkBuild is one attempt: a caller that retries a halted build (build-model-app.js buildModelApp) calls it again
// with a new options bag for each attempt. Nothing in this file outlives the call. What the attempts of one invocation share is
// the caller's: the objects it makes once and hands every attempt by reference (the publication barrier, the binding groups, the
// set of tables the build created, the fresh-read retry, the command-state observer, the SDK clients and the throttle budget), so
// each attempt reads them from its own options, where they are the same objects as the attempt before saw.
//
// The call inputs of runSdkBuildPhases: what is read from the options before the plan, made fresh for this call, first. An option
// only an apply needs is not read here, so a dry run never reads one.
/**
 * @typedef {object} CallInputs
 * @property {object} spec the app spec being built
 * @property {object} opts the options of runSdkBuild, as the caller passed them for this call
 * @property {object} sdk the SDK client that sends the solution header (metadata and records)
 * @property {boolean} apply false for a dry run
 * @property {boolean} sampleData whether the sample-data phase writes rows
 * @property {boolean} publish whether the publish phase publishes
 * @property {Function} emit the progress sink of the runner
 * @property {object} provision the header-less SDK client for solution lifecycle and artifact pushes (opts.provisionSdk, else sdk)
 * @property {string[]} phases the phases selected (opts.phases, else PHASES): the caller's list, asked each time a step decides
 * @property {Function} has whether a phase is selected, asked of the list as it is when asked
 * @property {number} concurrency how many artifacts a phase sends at once
 * @property {object} ports the writer's ports (engine/ports/writer.js): the same frozen object as `run.ports`
 * @property {object} defaults the makers of what a part uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS): the
 *   frozen copy the entry took, the same object as `run.defaults`; a part calls one where it made its own before, so the object it
 *   makes is the same and is made at the same moment
 */
/** @returns {CallInputs} and `bound`, only when the engine root carries it (its sealer's private record): never on today's route */
function createCallInputs(spec, opts, bound, barrier, ports, defaults) {
  const { sdk, apply = false, sampleData = false, publish = false } = opts;
  const emit = opts.emit || (() => undefined);
  // Header-less client for solution lifecycle + artifact pushes (Dataverse rejects the
  // MSCRM.SolutionUniqueName header on createSolution and on savedquery/systemform/appmodule
  // creates); metadata + records keep the header-ful `sdk`. Reads (find*/fetch*) ignore the
  // header, so either client works for discovery. A typed SDK's pushes are read at one choke point: a final outcome vetoes the run (final-outcome-veto.js); its barrier first takes the workspace's default-view holds (ports.stores.defaultViewHolds).
  const provision = ((given) => (typedOutcomesOf(given) ? require('../../managed/final-outcome-veto.js').vetoFinalPushes(given, barrier && ports.stores.defaultViewHolds.holdPersistedDefaultViews(barrier, { workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env })) : given))(opts.provisionSdk || sdk);
  const phases = opts.phases || PHASES;
  const has = (p) => phases.includes(p);
  const concurrency = opts.concurrency || 4;
  return { spec, opts, sdk, apply, sampleData, publish, emit, provision, phases, has, concurrency, ports, defaults, ...(bound ? { bound } : {}) };
}

// ---- What a plan and an apply run alike ------------------------------------------------------------------------------------------
//
// Below are the parts of the writer every plan runs too: how a run treats the spec's command states (commandStatesOver), the body behind
// the engine entry pair (buildEntryOver), and an attempt's start with a dry run's answer (attemptOver). command-states.js, entry.js and
// run.js make them over the modules a build holds; the command line's offline plan (scripts/host/build-plan-ports.js offlineEntries)
// makes the same three without the parts that build. So what they call is handed in, not required here, but for the two rules in
// common.js. Their text is those files' as it was, kept at its indent.

function commandStatesOver({ PHASES, commandStateMode, createCommandStateRun, createCommandStateTransport, takePorts, requestClientOf }) {
// How this run treats the spec's commandStates (engine/features/commands/command-state-run.js commandStateMode): the changed-only fast path is never a full apply.
function commandStateModeOf(spec, opts) {
  return commandStateMode(spec, { apply: !!opts.apply, publish: !!opts.publish, phases: opts.phases || PHASES, changedOnlyFast: !!(opts.changedOnly && opts.changedOnly.fastApply) });
}

// The command rows' reader and writer: the caller's own (a test), or one over the raw client build-model-app.js made for command rows alone (its
// row PATCH is never resent: commandStateSendOnce), rooted at the SDK's API root. Null when there is none: the run then stops before it reads.
// `ports` are the writer's (engine/ports/writer.js): the transport reads its API root with their `url`. The port is taken first and outside the
// catch below, so a host that hands none is refused by name (PORT_MISSING) rather than read as "no transport".
function commandStateTransportFor(opts, sdk, ports) {
  const { url } = takePorts('commandStateTransportFor', ports, { url: ['parse'] });
  if (opts.commandStateTransport) return opts.commandStateTransport;
  if (!opts.commandStateClient) return null;
  try {
    return createCommandStateTransport({ client: opts.commandStateClient, apiUrl: (path) => requestClientOf(sdk).apiUrl(path) }, { url });
  } catch {
    return null;
  }
}

// A dry run's command states: read-only, and only with the commands phase. A live plan reads every row and prints the exact approvals an apply
// would need; a plan asked not to read the environment (or with no reader) says the rows are unverified and prints no token. A row the live plan
// cannot plan stops the dry run (exit 1): an approval printed for a row that cannot be written would be a token for nothing.
// `ports` are the writer's, as commandStateTransportFor's; the run reads the environment's origin with their `url`, for the approval keys.
async function planCommandStatesForDryRun(spec, opts, sdk, has, ports) {
  if (commandStateModeOf(spec, opts).mode === 'off') return undefined;
  if (!has('commands')) return { status: 'skipped', reason: 'the commands phase is not selected: command states are neither read nor applied' };
  const { url } = takePorts('planCommandStatesForDryRun', ports, { url: ['parse'] });
  const transport = opts.livePlan === false ? null : commandStateTransportFor(opts, sdk, { url });
  if (!transport) return { status: 'unverified', reason: 'the rows were not read (offline plan), so no approval token is printed; run a live dry run for them' };
  const run = createCommandStateRun({ spec, transport, origin: opts.env, approvals: opts.commandStateApprovals, publish: true }, { url });
  return { status: 'planned', ...(await run.plan()) };
}

return Object.freeze({ commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun });
}

// `refusedCode()` answers the entry pair's refusal code; `requireAdmission`, `refuseParserlessBuild` and `opensStore` load their module only
// for the build that needs it; `isDeclaredFormOn()` answers the rule (engine/contract/form-order.js), as each `declaredOn` test below does.
function buildEntryOver({
  takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults, takeStoreMembers, storeAsksNothing, PHASES, commandStateSpecHalt, appUniqueName,
  commandStateModeOf, settleHaltDebts, runSdkBuildPhases, managesTables, reachesViews, callsConfigurationRuntime, callsProtectedHookup, requestClientOf, requireAdmission,
  refusedCode, refuseParserlessBuild, opensStore, isDeclaredFormOn,
}) {
// The entry every caller enters by. An APPLY holds the app's build lease for the whole of it (host/app-operation-lease.js): one taken here when the
// caller holds none, or the caller's own (`opts.buildLease`, which buildModelApp hands to each attempt), borrowed and left to the caller to let go. A
// second apply of the same app in the same workspace is refused before anything is read or written, so two builds cannot both find the app's icon,
// the app or a page missing and both create it. A dry run reads only, and takes no lease. Exported only behind engine/build/entry-pair.js's prologues.
// `pageCheck`: 'streaming' only from the pair the plugin's command line composes for itself (engine/build/entry-pair.js, its private
// third parameter); its pages phase checks each page as it reads it (pages-create.js streamedPageNeedingParser).
async function runSdkBuild(spec, opts = {}, ops, bound, givenPorts, givenInvocation, givenDefaults, pageCheck) {
  // Its ports and its invocation's latches first, before the spec or an option is read: a host that composed the writer without one is
  // refused by name, with nothing read, sent or written, and the attempt keeps only what was taken here (engine/ports/writer.js): it is
  // `run.ports` and `callInputs.ports` for the whole attempt, and the host's own objects are never read again.
  let ports = takeWriterPorts('runSdkBuild', givenPorts);
  const invocation = takeWriterInvocation('runSdkBuild', givenInvocation);
  // The makers of what the attempt uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS): its publication barrier, the
  // command states' observer, the pages part's page backend and the ambient route's theme run - the composition's, called where the
  // attempt made its own before, so each is the same object made at the same moment. The last two a host may leave out (below).
  const defaults = takeWriterDefaults('runSdkBuild', givenDefaults);
  // On the engine route the body reads and sends only through what the lease hands it, so it refuses before anything is read: a command
  // rows' reader of the caller's own (the root puts the lease's client in `commandStateClient`; today's route still takes one, tests inject
  // a fake), or an apply that may work pages with no page backend (pagesPhase would make one over the environment, even to remove pages).
  // Declared business rules and process flows pass: their workflow effects are sent through the lease's workflow port and their managed
  // lifecycles run on the runner the lease binds for them (host/workflow-drive.js workflowLifecycleRunner).
  const may = (phase) => opts.apply && (opts.phases || PHASES).includes(phase);
  const engineRefusal = ops === undefined ? undefined : opts.commandStateTransport !== undefined ? '`commandStateTransport` is not an option on the engine route; the command rows are read only with the lease\'s client' : may('pages') && !opts.genpage ? 'the lease handed no page backend for the page work'
    : undefined;
  if (engineRefusal) throw Object.assign(new TypeError(`the build was not run: ${engineRefusal}`), { code: refusedCode() });
  // commandStates (host/command-state-run.js commandStateSpecHalt): checked here, at the engine's public entry, before the lease, the mode
  // choice or any request, so a direct caller gets the same refusal as the CLI and a bad value is never read as absent.
  const commandStateSpecError = commandStateSpecHalt(spec);
  if (commandStateSpecError) throw commandStateSpecError;
  // Grant admission's backstop (engine/build/grant-admission.js requireAdmission): an apply that grants runs only on the verdict the read-only
  // admission minted, checked here before the lease, the attempt's setup or any request.
  requireAdmission(spec, opts, 'runSdkBuild', invocation);
  spec = refuseWhatTheBuildWillCall(spec, opts, ops !== undefined, ports, defaults);
  // A host whose page readers say they have no parser (engine/ports/page-views.js `parser` false), with a page the pages phase cannot read
  // without one: refused here, typed as the phase refuses it (pages-parser-unavailable), before the lease and before any request - not
  // after earlier phases have sent and written. Loaded only for such a host, so the command line (whose reader has its parser) loads
  // nothing it did not load before, in the order it did. Such a host's attempt runs on what the check answers: its ports, with each page
  // source answering the bytes that were checked (a source saved again after this read is not the one built).
  if (ports.pageViews.parser === false && may('pages')) ports = refuseParserlessBuild(ports, spec, opts, opts.phases || PHASES);
  if (!opts.apply) return runSdkBuildAttempt(spec, opts, undefined, ops, bound, ports, invocation, defaults, pageCheck);
  return ports.leases.withBuild({ workspaceDir: ports.leases.workspaceOf(opts), appUniqueName: appUniqueName(spec), buildLease: opts.buildLease, warn: opts.warn }, (buildLease) => {
    // #807: the configuration create receipt guard at the engine's own entry, under the lease and before the attempt sends anything, so a
    // direct caller (a test harness, the changed-only flow, another script) cannot pass an open unit, an unreadable receipt or an
    // unacknowledged quarantine that the command would have stopped. Local only: a workspace with no receipt adds no request.
    // A quarantine acknowledgment lets ONE attempt do configuration work; once spent it is dropped, so an automatic re-run asks again.
    const ack = opts.configurationQuarantineAcknowledgment;
    const attemptOpts = ack && typeof ack === 'object' && invocation.spentAcks.has(ack) ? { ...opts, configurationQuarantineAcknowledgment: undefined } : opts;
    // The guard reads the workspace's receipt files, so it is the host's (engine/ports/writer.js WRITER_DEFAULTS configuration).
    const cleared = defaults.configuration.assertCreatesClear(ports.leases.workspaceOf(opts), {
      spec, env: opts.env, languageCode: opts.preResolvedLanguageCode, phases: opts.phases,
      quarantineAcknowledgment: attemptOpts.configurationQuarantineAcknowledgment,
    });
    if (cleared.acknowledged) invocation.spentAcks.add(ack);
    // The lease goes beside the options, not into a copy of them: a copy would read every option at a point no apply ever read them.
    return runSdkBuildAttempt(spec, attemptOpts, buildLease, ops, bound, ports, invocation, defaults, pageCheck); // the dashboard record writes only under this lease
  });
}

// What the build will call of the members its host left out, refused (PORT_MISSING, never retried) before anything is read or sent:
// the body's own check, before its lease (runSdkBuild), and the engine entry's, at the start of the invocation (checkSdkBuild). Answers
// the spec the build then reads (the view the check read it through, or the spec itself when the check read none of it).
// `engineRoute`: the build runs on the engine route, whose theme comes from the lease, never from the defaults.
// `atInvocationStart`: the check runs before the root has handed the build its page backend (`opts.genpage`), so the default maker of
// one is not asked for: the body's own check asks for it, once the options show whether the root handed one. And the invocation's apply
// opens the managed binding store through its own opener and hands it to the build (engine/build/apply-body.js `bindingGroups`), so the
// store's members are not checked here: that opener takes them, and refuses one the host left out, when it opens the store - after the
// sign-in check, as before this check existed.
function refuseWhatTheBuildWillCall(spec, opts, engineRoute, ports, defaults, { atInvocationStart = false } = {}) {
  const may = (phase) => opts.apply && (opts.phases || PHASES).includes(phase);
  // A composition that handed no page backend maker or no theme run (engine/ports/writer.js WRITER_DEFAULTS_WHEN_USED), for a build that
  // will call it, is refused here, typed as the member refuses (PORT_MISSING, never retried), before the lease and before any request -
  // not in the step that calls it, after the solution, the tables and the app were written. What the build will call is read from the
  // spec and the options as the steps read them: the pages phase makes a backend for declared pages unless `opts.genpage` hands one
  // (engine/build/writer/steps.js pagesStep), and the app step asks the theme run for a declared theme on the ambient route only (the engine
  // route asks its lease's theme port; engine/build/writer/run-notes.js). A dry run calls neither. An existing app whose spec dropped
  // every page still has its backend made, which the spec cannot show: there the member's own refusal, where it is called, stands.
  // Asked only of a member the host did not hand: the command line hands them all, so nothing more of its spec or options is read.
  const declares = (read) => { try { return Boolean(read()); } catch { return false; } };
  // ONE view of the declarations for the check and the phases: each top-level key of the spec the check reads is read once, and the
  // phases are handed what was checked - every later read of that key answers it (or throws what it threw) - so a family that answered
  // nothing here is built as nothing, never refused after the build's first writes because a later read answered entries. A key the
  // check did not read, and everything inside a value, is read by the phases as it always was. Only a host that left a member out is
  // checked, so the command line's spec is never wrapped.
  const checked = new Map();
  const view = spec !== null && typeof spec === 'object' ? new Proxy(spec, {
    get(target, key, receiver) {
      const got = checked.get(key);
      if (got === undefined) return Reflect.get(target, key, receiver);
      if (got.threw) throw got.error;
      return got.value;
    },
  }) : spec;
  const declared = new Proxy({}, {
    get(_, key) {
      if (!checked.has(key)) {
        try {
          checked.set(key, { value: spec[key] });
        } catch (error) {
          checked.set(key, { threw: true, error });
        }
      }
      return view[key];
    },
  });
  // The managed settlements (WRITER_DEFAULTS managedContract ... stableCreates) are used by an apply only (a dry run returns its plan
  // before any part settles), each as its part uses it. The contract's group: by the run's managed table publisher, made when the apply
  // has a binding store and its provisioning client a dataverse client (engine/build/writer/run-form-retirement.js), and by the
  // dashboards phase's confirmation of a stored dashboard's uncertain publish, which needs a store too. Whether a store opens is the
  // opener's own rule (engine/build/writer/binding-groups.js opensStore), or the caller's handed groups; whether it has a file the
  // entry cannot see before the lease, so a store that may open counts. Each other group only for what the spec declares, read as its
  // part reads it. Their tests are loaded only when asked, for a host that did not hand the group.
  const declaredOn = (list, test) => declares(() => (list() || []).some(test()));
  const mayStore = () => (opts.bindingGroups ? declares(() => opts.bindingGroups.store)
    : declares(() => opensStore(ports, declared, opts)));
  const willCall = {
    genpageSdk: () => !atInvocationStart && may('pages') && !opts.genpage && declares(() => (declared.pages || []).length),
    themeRun: () => !engineRoute && may('app-shell') && declares(() => declared.app && declared.app.theme !== undefined),
    managedContract: () => Boolean(opts.apply) && (declares(() => requestClientOf(opts.provisionSdk || opts.sdk)) || may('dashboards')) && mayStore(),
    formSettlement: () => may('forms') && declaredOn(() => declared.forms, isDeclaredFormOn),
    workflowSettlement: () => (may('business-rules') && declaredOn(() => declared.businessRules, () => require('./common.js').isDeclaredRuleOn))
      || (may('business-process-flows') && declaredOn(() => declared.businessProcessFlows, () => require('./common.js').isDeclaredBpfOn)),
    dashboardSettlement: () => may('dashboards'),
    stableCreates: () => Boolean(opts.apply) && declares(() => declared.createIdentity !== undefined),
    // Every apply runs the receipt guard (below), the sweep of an earlier attempt's debt where it makes no runtime, and on the engine
    // route the lease's carrier (run.js), before its first write, a spec that declares no configuration included. The runtime and the
    // protected hookup are asked by their own rule (engine/build/writer/when-used.js), as their parts ask it.
    configuration: () => Boolean(opts.apply),
    'configuration.createConfigurationRuntime': () => Boolean(opts.apply) && declares(() => callsConfigurationRuntime(declared)),
    'configuration.protectedConfigurationFor': () => Boolean(opts.apply) && declares(() => callsProtectedHookup(opts, mayStore())),
    provisioning: () => may('solution'),
    // Asked by an apply whose managed table publisher (a store and a dataverse client) has a stored publish that may have been sent, and
    // only where it runs a phase from `views` onward (run.js).
    viewRecovery: () => Boolean(opts.apply) && reachesViews(may) && declares(() => managesTables(mayStore(), requestClientOf(opts.provisionSdk || opts.sdk))),
  };
  refuseUnhandedDefaults('runSdkBuild', defaults, (name) => willCall[name]());
  // The managed binding store's members (engine/ports/managed-bindings-store.js), taken here - read, once, and kept for every later
  // attempt of this entry by the port's holder, or their refusal kept - only by an apply that opens its own store (the opener's rule,
  // mayStore, as the defaults' check asks it): a store that lacks one is refused typed (PORT_MISSING), before the lease and any request.
  // Every other build reads none of them, as before the store had thirteen: a getter's side effect does not run, and nothing is kept
  // from a build that did not use the store, so a dry run before an apply on the same sealed pair leaves that apply's take to the apply.
  // Asked first, by property descriptor and running no getter (storeAsksNothing): a store whose thirteen members are plain functions
  // cannot be refused, so nothing more of the spec or the options is read for it (the command line's store, whose spec is never
  // wrapped) - the openers take its members themselves, before they read anything, when the build opens it.
  if (!atInvocationStart && !storeAsksNothing(ports.stores.managedBindings) && opts.apply && !opts.bindingGroups && mayStore()) takeStoreMembers('runSdkBuild', ports.stores.managedBindings);
  return checked.size > 0 ? view : spec;
}

/**
 * The engine entry's check at the start of an invocation (engine/build/entry-pair.js check; engine/build/apply-run.js calls it before
 * the sign-in check, the first read or request, the journal and the snapshot's invalidation): the writer's ports whole, the default
 * makers every build calls, and each member the build will call by what the spec and the options say then - the solution's
 * provisioning for an apply with the solution phase, a settlement for the parts the spec declares - refused by name if the host left it
 * out. What only the root hands later (the SDK, the page backend, the store's groups) is not known yet: the body's own check, before its
 * lease, still refuses what it shows, and the store's opener its members. An earlier refusal, not one that says nothing changed.
 */
function checkSdkBuild(spec, opts, givenPorts, givenDefaults) {
  const ports = takeWriterPorts('runSdkBuild', givenPorts);
  const defaults = takeWriterDefaults('runSdkBuild', givenDefaults);
  refuseWhatTheBuildWillCall(spec, opts, true, ports, defaults, { atInvocationStart: true });
}

// The workspace's held default views, to be let go or to stop the build before its first phase (features/views/default-view-release.js);
// null, with nothing more loaded, when there is none.
function heldViewsOf(spec, opts, ports) {
  const provision = opts.provisionSdk || opts.sdk;
  if (!opts.apply || !opts.env || !(opts.phases || PHASES).includes('views') || !typedOutcomesOf(provision)) return null;
  require('../../managed/final-outcome-veto.js'); // the run loads both of these next, in this order (createCallInputs, which blocks the tables that are still held then)
  const holds = ports.stores.defaultViewHolds.defaultViewHolds({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, apply: true });
  const views = typeof holds.held === 'function' ? holds.held() : [];
  if (!views.length) return null;
  return () => {
    const run = { spec, opts, provision, ports };
    require('./run-save-conflicts.js').setupSaveConflicts(run);
    return require('../../features/views/default-view-release.js').releaseHeldViews(provision, views, {
      environment: String(opts.env), approved: opts.authorizedOverwrite, sha256Hex: ports.hash.sha256Hex, flags: opts.allowDestructive === true ? '--allow-destructive ' : '', conflicts: run.saveConflicts, release: holds.release,
      saves: (logical) => (spec.entities || []).some((entity) => String(entity.schemaName).toLowerCase() === logical && require('../../features/views/default-view-enrichment.js').enrichesDefaultViews(spec, entity)),
    });
  };
}

// The tables one of whose views or forms waits to be settled (run-save-conflicts.js tablesWaiting), asked when a build has stopped; none, with nothing more loaded,
// when the folder holds no conflict.
function tablesWaitingOf(opts, ports, passed) {
  const port = opts.apply && opts.env ? ports.saveConflicts : undefined;
  if (!port) return [];
  try {
    const workspaceDir = ports.leases.workspaceOf(opts);
    return workspaceDir && port.any(workspaceDir) ? require('./run-save-conflicts.js').tablesWaiting(port, workspaceDir, opts, passed) : [];
  } catch { return []; } // a folder that can not be read is the build's own stop
}

// One attempt; the phases run in runSdkBuildPhases. This wrapper only carries what an attempt
// still owes out of a halt, for the caller that retries:
//  - the deferred publishes (default-view enrichment, reconciled views and forms): `owedPublishes`, and
//    `owedPaid` when this run's publish phase completed - which pays what an earlier attempt of the same
//    build owed too, since every attempt saves the same tables (see settleOwedPublishes);
//  - the primary name column lengths of the tables it created and did not finish setting: `owedLengths`, the
//    records the data-model phase keeps (provisionDataModel) - each with the MetadataId of the table the attempt
//    created, which tells it from another that comes to answer to the same name - which the caller hands to the
//    next attempt as `opts.owedLengths` and which that attempt pays at the end of its own data-model phase, to the
//    table it was recorded for. What is on the halt is everything still owed: what the attempt was handed and did
//    not pay, and what it created.
async function runSdkBuildAttempt(spec, opts, buildLease, ops, bound, ports, invocation, defaults, pageCheck) {
  // tables: entity logical -> [type, id, names] of a saved view or form that owes its publish, and the names of
  // what is deferred onto that table: its reconciled views and forms, and its enriched default views
  // (oweTablePublish). lengths: table logical -> { table, column, asked, tried, tableId, columnId? } of a name column whose
  // length is owed.
  const owed = { tables: new Map(), paid: false, lengths: new Map(), barrier: opts.publicationBarrier || defaults.publicationBarrier(), buildLease, debtsSettled: false };
  // heldBack: the tables whose publish waits for a view or a form of theirs (publication.js). passed: the views and forms this attempt checked against a change somebody made; tablesWaiting: the tables one of which still waits to be (run-save-conflicts.js).
  // dashboardsWaiting: the same for the tables a declared dashboard shows (run-save-conflicts.js).
  Object.assign(owed, { heldBack: new Map(), passed: new Set(), dashboardsWaiting: () => [], tablesWaiting: () => [...tablesWaitingOf(opts, ports, owed.passed), ...owed.dashboardsWaiting()] });
  // commandStates (host/command-state-run.js): whether this invocation's table publication covered each table a command row was written on is
  // recorded by one observer for the whole invocation - build-model-app.js hands every attempt the same one; a direct caller's attempt has one made by the composition's maker.
  owed.commandStateObserver = commandStateModeOf(spec, opts).mode === 'apply' ? (opts.commandStateObserver || defaults.commandStateObserver()) : null;
  // A record this attempt was handed is a debt it has not tried to pay yet, whatever an earlier attempt did with it.
  owed.carriedIn = 0;
  for (const debt of Array.isArray(opts.owedLengths) ? opts.owedLengths : []) {
    if (!debt || typeof debt !== 'object' || typeof debt.table !== 'string' || !debt.table) continue;
    owed.lengths.set(debt.table.toLowerCase(), { ...debt, table: debt.table.toLowerCase(), tried: false });
    owed.carriedIn += 1;
  }
  try {
    const held = heldViewsOf(spec, opts, ports);
    if (held) await held();
    return await runSdkBuildPhases(spec, opts, owed, ops, bound, ports, invocation, defaults, pageCheck === 'streaming');
  } catch (err) {
    // A step's failure had its debts settled by the driver (driveBuildSteps) once that step's promise settled, and keeps them; a failure
    // outside the steps (the prologue, the preflights, what runs after the last step) is settled here.
    settleHaltDebts(err, owed);
    // What the halt leaves of the command states: the rows' results and, while a declared table is not seen published, why (not enumerable).
    if (owed.commandStateObserver) owed.commandStateObserver.attachFailure(err);
    throw err;
  }
}

return Object.freeze({ body: runSdkBuild, check: checkSdkBuild });
}

// startAttempt makes the attempt's shared state (`run`, `callInputs`) and its plan; dryRun answers a run without --apply from them. What only
// a live plan calls (annotateLivePlan, checkPageBindingsInPlan, previewItemsForPlan, previewCore) is called only when the spec's
// environment may be read.
function attemptOver({
  createCallInputs, planFor, grantsInBuild, appUniqueName, checkNavigationInPlan, checkEmbedsPhaseInPlan, checkPageBindingsInPlan, annotateLivePlan,
  previewItemsForPlan, planCommandStatesForDryRun, grantPlanLines, exactMainFormsRemovals, previewCore, previewFinding,
}) {
function startAttempt(spec, opts, owed, ops, bound, ports, invocation, defaults, streamingPageCheck) {
  const run = { spec, opts, owed, ops, bound, ports, invocation, defaults };
  const callInputs = createCallInputs(spec, opts, bound, owed.barrier, ports, defaults);
  // Only the plugin's command line asks for this (entry.js runSdkBuild): its pages phase checks each page as it reads it
  // (pages-create.js streamedPageNeedingParser).
  if (streamingPageCheck) callInputs.pageCheck = 'streaming';
  const { sampleData, publish, provision, phases, has, concurrency } = callInputs;
  run.concurrency = concurrency;
  run.has = has;
  run.provision = provision;
  run.publish = publish;
  const plan = planFor(spec, { sampleData, publish, phases });
  return { run, callInputs, plan };
}

async function dryRun(spec, opts, { run, callInputs, plan }) {
  const { emit, provision, phases, has } = callInputs;
  // The grants' approval keys (features/security/grant-approval.js grantPlanLines), a dry run only, so an apply's runner total is
  // unchanged. Made before the live annotation, which relabels them with what it reads (build/grant-plan.js); they are placed after
  // the plan's own lines below. Each key is printed whole, to be passed exactly as printed once the maker approves it.
  const grantItems = has('security') && grantsInBuild(spec) ? grantPlanLines(spec).map((label) => ({ phase: 'security', label })) : [];
  // #559: resolve create-vs-reuse against the live environment before printing the plan. Opt out
  // with `livePlan: false` for an offline/spec-only listing (the old behaviour). Probing is
  // skipped silently when the caller supplied no reader - a dry run must still work without one.
  const canProbe = opts.livePlan !== false && provision && typeof familiesOf(provision).records.queryRecords === 'function';
  if (canProbe) {
    try {
      await annotateLivePlan(plan, { spec, provision, warn: opts.warn, grants: { items: grantItems, approved: opts.authorizedRoleGrants, firstBuild: grantItems.length ? require('../grant-first-build.js').firstBuildRecord(callInputs.ports, { spec, environment: opts.env, workspaceDir: opts.workspaceDir }) : undefined } });
    } catch (err) {
      // The plan itself is still worth printing; say the states are missing rather than implying
      // every item is a create.
      emit({ phase: 'plan', status: 'warn', label: `live plan unavailable (${(err && err.message) || err}) \u2014 showing the spec-derived plan only`, n: 0, total: plan.length });
    }
  }
  const appSeen = { reuse: true, create: false }[(plan.find((p) => p.key && p.key.kind === 'app') || {}).state]; if (has('app-shell')) checkNavigationInPlan(plan, spec, { phases, changedOnly: opts.changedOnly, warn: opts.warn }); // read before the check can mark the app line
  // A spec that embeds pages on forms, run with the forms phase but not the pages phase, is refused by the apply before anything is written
  // (requirePagesPhaseForEmbeds). The dry run says so on a line of its own after the forms, marked as checkNavigationInPlan marks a refused app.
  checkEmbedsPhaseInPlan(plan, spec, phases);
  // What the environment has for the names the pages' bindings state (checkPageBindingsInPlan): it reads, so it is a part of the live plan and is left out of one that is asked not to read the environment.
  if (canProbe && has('pages')) {
    try {
      await checkPageBindingsInPlan(plan, spec, { provision, phases, changedOnly: opts.changedOnly, warn: opts.warn });
    } catch (err) {
      if (typeof opts.warn === 'function') opts.warn(`could not check the bindings of the pages against this environment (${(err && err.message) || err})`);
    }
  }
  // "exact" takes the other Main forms of each listed table out of an app that exists (op-diff.js 'app-main-forms-removal'), which an apply
  // refuses without --allow-destructive; the dry run lists it per table first, with the app publication that makes it live. Whether the app
  // exists is what the live plan read for the app step: an app it found absent is new and loses nothing; one it found, or did not probe, is listed as a removal.
  if (has('app-shell')) {
    const appItem = plan.find((p) => p.key && p.key.kind === 'app');
    const appIsNew = !!appItem && appItem.state === 'create';
    for (const op of exactMainFormsRemovals(spec)) {
      plan.push({
        phase: 'app-shell',
        label: appIsNew
          ? `${op.label} (exact): the app is new, so no Main form is taken out`
          : `${op.label} (exact): ${op.detail}${appItem && appItem.state === 'reuse' ? '' : ', if the app exists'} \u2014 needs --allow-destructive`,
        op: op.kind,
        destructive: !appIsNew,
        description: op.detail,
        publication: { kind: 'app', app: appUniqueName(spec) },
      });
    }
  }
  plan.push(...grantItems);
  plan.forEach((p, i) => emit({ phase: p.phase, status: p.state === 'reuse' ? 'skip' : 'skip', label: p.label, state: p.state, stateWhy: p.stateWhy, n: i + 1, total: plan.length }));
  // --preview-push: what a push of each planned artifact would do, read-only (host/push-preview.js). Only on a
  // live plan - it names the artifacts the probe found - and only when asked: a dry run without it loads
  // neither module and sends nothing more.
  let preview;
  if (opts.previewPush === true && canProbe) {
    // The host's preview where it hands one (WRITER_DEFAULTS_OPTIONAL pushPreview: on Node host/push-preview.js, looked up here, its two
    // functions as they stand now, called bare, as the run took them before it moved), else one over the writer's scratch folder and
    // maker SDK ports.
    const { runPushPreview, previewItemsFromPlan } = run.defaults.pushPreview ? run.defaults.pushPreview() : (() => {
      const core = previewCore();
      return { runPushPreview: core.createPushPreview({ scratch: run.ports.scratch, loadMakerSdk: run.ports.makerSdk.load }).runPushPreview, previewItemsFromPlan: core.previewItemsFromPlan };
    })();
    const findingOf = previewFinding();
    // A preview failure never fails the dry run: it is reported, and the plan stands. It is reported by its code,
    // HTTP status and fixed words only - a service's or the SDK's own text can quote a record value.
    try {
      const items = previewItemsForPlan(plan, spec, previewItemsFromPlan);
      preview = await runPushPreview({ env: opts.env, httpClient: opts.httpClient, items,
        solutionUniqueName: spec.solution && spec.solution.uniqueName, languageCode: opts.preResolvedLanguageCode || opts.languageCode });
    } catch (err) {
      preview = { ok: false, allEvaluated: false, error: findingOf(err, 'PREVIEW_FAILED') };
    }
  }
  const commandStatePlan = await planCommandStatesForDryRun(spec, opts, provision, has, run.ports), app = await appForDryRun(appSeen, (plan.find((p) => p.key && p.key.kind === 'app') || {}).liveId, { spec, provision, ask: opts.probeAppExistence === true && canProbe && !has('app-shell') });
  return Object.defineProperties({ // appExists and appId are for the closing line only, never printed with the result
    ok: true,
    dryRun: true,
    livePlan: canProbe,
    plan: plan.map((p) => (p.state ? `${p.label} [${p.state}]` : p.label)),
    planItems: plan.map((p) => ({ phase: p.phase, label: p.label, ...(p.state ? { state: p.state } : {}), ...(p.stateWhy ? { stateWhy: p.stateWhy } : {}), ...(p.wouldHalt ? { wouldHalt: true } : {}),
      ...(p.op ? { op: p.op, destructive: p.destructive, description: p.description, publication: p.publication } : {}) })),
    ...(preview ? { pushPreview: preview } : {}),
    ...(commandStatePlan ? { commandStatePlan } : {}),
  }, { appExists: { value: app.exists, enumerable: false }, appId: { value: app.id, enumerable: false } });
}

// Whether a dry run's app exists, and its id: its app line says so; a run without the app step (--stage data) reads it only when the collision gate will ask (unattended).
async function appForDryRun(seen, seenId, { spec, provision, ask }) {
  if (seen !== undefined || !ask) return { exists: seen, id: seenId };
  try { const id = await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appUniqueName(spec) }); return { exists: !!id, id }; } catch { return { exists: undefined, id: undefined }; }
}

return Object.freeze({ startAttempt, dryRun });
}

module.exports = { createCallInputs, commandStatesOver, buildEntryOver, attemptOver };
