'use strict';
// The build's body behind engine/build/entry-pair.js: the build lease around an apply, and one attempt.
// Moved from host/sdk-build.js unchanged.

// The build lease an apply holds is the lease port's (engine/ports/leases.js; on the local route host/app-operation-lease.js).
const { takeWriterPorts, takeWriterInvocation, takeWriterDefaults, refuseUnhandedDefaults } = require('../../ports/writer.js');
const { takeStoreMembers, storeAsksNothing } = require('../../ports/managed-bindings-store.js');
const { PHASES, grantsInBuild } = require('../../support/stages.js');
const { commandStateSpecHalt } = require('../../features/commands/command-state-run.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { commandStateModeOf } = require('./command-states.js');
const { settleHaltDebts } = require('./halt-debts.js');
const { runSdkBuildPhases } = require('./run.js');
const { managesTables, reachesViews, callsConfigurationRuntime, callsProtectedHookup } = require('./when-used.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
// Grant admission is loaded only for a build that grants (engine/support/stages.js grantsInBuild), so one that grants nothing loads exactly
// the modules it always did.
const requireAdmission = (spec, opts, where, invocation) => {
  if (opts && opts.apply && grantsInBuild(spec, opts.phases)) require('../grant-admission.js').requireAdmission(spec, opts, where, invocation);
};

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
  if (engineRefusal) throw Object.assign(new TypeError(`the build was not run: ${engineRefusal}`), { code: require('../entry-pair.js').BUILD_ENTRY_CODES.REFUSED });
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
  if (ports.pageViews.parser === false && may('pages')) ports = require('./pages-create.js').refuseParserlessBuild(ports, spec, opts, opts.phases || PHASES);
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
    : declares(() => require('./binding-groups.js').createBindingGroupOpeners(ports).opensStore(declared, opts)));
  const willCall = {
    genpageSdk: () => !atInvocationStart && may('pages') && !opts.genpage && declares(() => (declared.pages || []).length),
    themeRun: () => !engineRoute && may('app-shell') && declares(() => declared.app && declared.app.theme !== undefined),
    managedContract: () => Boolean(opts.apply) && (declares(() => requestClientOf(opts.provisionSdk || opts.sdk)) || may('dashboards')) && mayStore(),
    formSettlement: () => may('forms') && declaredOn(() => declared.forms, () => require('../../contract/form-order.js').isDeclaredFormOn),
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

module.exports = { runSdkBuild, checkSdkBuild };
