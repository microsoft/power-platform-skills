'use strict';
// One attempt's run state, part 2: the stable state, retiring forms the spec removed, and the table publication.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { isDeclaredFormOn } = require('../../contract/form-order.js');
const { refusal } = require('../../transport/retry-policy.js');
// Declared forms (forms[].reconcile "declared", host/form-layout-reconcile.js) are dispatched only while their enable flag is on
// (engine/contract/declared-features.js). With it off, no form is declared here - validation refuses `reconcile` on a form - so every form
// takes the build's own path and every spec sends the requests it always sent.
const { declaredFeatureOn } = require('../../contract/declared-features.js');
// isDeclaredFormOn, and the forms the build's default-form promotion and Main Form Set order may write (formOrderForms and
// formOrderSpecOf: the spec without its declared forms), come from engine/contract/form-order.js: verify reads the same rule.
const { formLayoutKey } = require('../../contract/form-layout-reconcile.js');
const { boundRunner } = require('../../managed/bound-runner.js');
const { readSystemFormRootPresence } = require('../../managed/systemform-published.js');
const { createTablePublication } = require('./publication.js');
const { managesTables } = require('./when-used.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// A default that loads what it forwards to only when it is first called (scripts/host/sdk-build.js nodeWriterDefaults stableCreates) throws
// a failure to LOAD it wrapped in a frozen carrier of its own (loadFailure), so the classifying `try` below takes it out and throws it
// as it is, as it did when this part loaded the module itself, before that `try`. The thrown error is never written to - a frozen one
// cannot be - and nothing is kept between calls: the carrier is the mark. Its key is a symbol of this module, so no other throw is one.
const LOAD_FAILED = Symbol('stable creates failed to load');
const loadFailure = (err) => Object.freeze({ [LOAD_FAILED]: err });
// The error a carrier holds, as { error }, or undefined for any other throw. A carrier is a plain frozen object; a Proxy whose trap
// throws is not one.
function loadFailed(thrown) {
  if (thrown === null || typeof thrown !== 'object') return undefined;
  try {
    const own = Object.getOwnPropertyDescriptor(thrown, LOAD_FAILED);
    return own && 'value' in own ? { error: own.value } : undefined;
  } catch {
    return undefined;
  }
}
// Not the making's own failure: a member the default could not take (PORT_MISSING, engine/support/required-ports.js).
const portMissing = (err) => Boolean(err !== null && (typeof err === 'object' || typeof err === 'function') && err.code === 'PORT_MISSING');

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormRetirement(run) {
  const {
    spec,
    opts,
    owed,
    ops,
    bound,
    provision,
    concurrency,
    runner,
    managedArtifacts,
    createPort,
    featureCtx,
    bindingGroups,
    managedStop,
    unconfirmedRetirements,
    // The stable creates and the run's managed table publisher are made by the settlements the entry handed (engine/ports/writer.js
    // WRITER_DEFAULTS), each called only where the build makes it.
    defaults: { stableCreates, managedContract },
  } = run;
  // Stable create identities (createIdentity: "stable-v1"; host/creates-stable-build.js), for declared views and charts only: their
  // two call sites below are handed `stableCtx` - the composite create port, a binding lookup by id, and a settlement that records
  // each settled view or chart in the store. A spec without the field loads none of it, and every other create keeps the build's
  // own port. The composite port's answer is not passed through `createPort`'s reading of the checked push: it already is one
  // (creates-port.js interpretCompositePush), and that reading would turn its 'matched' into 'unknown'. The engine route's creates are made only on its lease's creation port (`bound.creationPort`); a carrier without one hands none, so a create is refused at plan.
  // `keptDraft` (the kept draft of a proved refused view create, stable-view-refusal.js) rides beside `creates`, which the engine's
  // lease replaces per apply. Its creates run scoped (`runScoped`): each hands its own `materialised` and `push` to the reconciler's
  // create (declared-reconcile.js createThroughPort), so the pin scope travels with the call, not in an ambient store.
  run.stable = null;
  if (spec.createIdentity !== undefined) {
    const { createStableCreates } = stableCreates;
    try {
      run.stable = createStableCreates({ spec, sdk: provision, store: bindingGroups ? bindingGroups.store : null, barrier: owed.barrier, basePort: createPort, fallback: managedArtifacts }, ...(bound ? [boundRunner(bound, 'provision'), bound.creationPort && bound.creationPort()] : []));
    } catch (err) {
      // What the stable creates could not be made over - its module failing to load, or a member it could not take (PORT_MISSING) - is
      // not a refusal of the spec's createIdentity: it passes on as it is, as the part's own load of the module did before this `try`.
      const failedLoad = loadFailed(err);
      if (failedLoad) throw failedLoad.error;
      if (portMissing(err)) throw err;
      const code = typeof (err && err.code) === 'string' && /^create-identity-[a-z-]+$/.test(err.code) ? err.code : 'create-identity-invalid';
      throw refusal(`createIdentity: ${String((err && err.message) || err)}; the build stopped before writing anything`, { code });
    }
  }
  const stableCtx = run.stable ? { ...featureCtx, managed: run.stable.managed, creates: { ...run.stable.port, run: run.stable.port.runScoped }, keptDraft: run.stable.port.kept, ...(bound ? { managedPort: run.stable.managedPort } : {}) } : featureCtx;
  run.stableCtx = stableCtx;
  // A declared form the spec no longer declares, whose form a maker then deleted. Its committed group stays in the store,
  // so without this every run ends on it: an owed publish of its table reads the layers of every form on the table first,
  // a deleted one cannot be read, and the publish of the table (a sibling form's included) stops each time; and verify
  // checks the bound form by its id each time and fails. Declaring it again cannot help (its bound form is gone).
  // So, before the store's tables are routed, each such group whose form a FRESH read by its id shows gone from BOTH
  // layers (readSystemFormRootPresence: the missing-row 404, 0x80040217, in the saved and the published read) is retired
  // (managed-bindings.js retireAbsentGroup, at its committed generation and root), with a notice naming it. Only that
  // answer retires: a form present in either layer, a 403, a timeout or any other answer keeps the group, and the run
  // goes on as it would have. A group still declared (its bound form missing is form-layout-bound-row-missing, repaired
  // explicitly), one with a pending attempt, or one whose publish may have been sent (dispatching, unconfirmed, or owed
  // under a dispatch token) is never read here: such a publish could still land, so it is settled or accepted as a risk
  // (publication-risk:<scopeKey>/<dispatch>), never retired. Nothing is read when the store holds no such group, so every other
  // build sends what it always sent. With the forms flag off nothing is declared and nothing runs here: a kill switch
  // must not retire a group the spec still declares.
  //
  // The order is fixed: observe the group in the store (managed-bindings.js observeRetirement, which rereads the file and
  // fingerprints the group, its attempt and its effects as they are now), THEN read the service fresh, THEN retire
  // against that observation, so a managed write that lands on the group between the observation and the retirement
  // (another run's commit, a new attempt, a publish settled against a live layer) makes the store refuse the retirement
  // instead of retiring on a proof about an older state. An observation taken after the read proves nothing (the form
  // may have come back between the read and it), so a refusal is never retried here with a new one: the next build
  // observes and reads again. The observation and the store call live only in `observeRemovedForm` and
  // `retireObservedForm`. A pending attempt is never retired here (whatever its effect journal or send window shows):
  // the filter leaves out every group that has one.
  //
  // A retirement this run cannot confirm (the store could not be observed, the observed group is no longer one this
  // sweep may retire, or the store refused or failed the retirement) ends this invocation before its first service
  // write, whatever the group owed before: another run may have moved the group after this one read the store (a new
  // owed generation, a pending attempt, a carried publish marked dispatching, a create under another form), and a store
  // error after the file was replaced leaves the durable result unknown. This run's cached store shows none of that (a
  // refusal updates nothing), so no later step (the plain-form path, the routed table publisher, the app writer) can be
  // trusted to hold the form. Its table is quarantined, the key is noted in `unconfirmedRetirements`, and the build
  // stops right after this sweep (haltOnUnconfirmedRetirements); the next invocation rereads the store file.
  const retirableForm = (u, declared) => {
    if (u.family !== 'form' || u.invalid || u.attempt || !u.group || declared.has(u.key)) return false;
    const p = u.group.publication;
    return !p || p.state === 'not-needed' || p.state === 'confirmed' || (p.state === 'owed' && p.dispatchToken === null);
  };
  // The table a form group publishes in: its publication's scope, else the table its key names (`<table>/<type>/<name>`,
  // formLayoutKey).
  const formScopeOf = (u) => {
    const p = u && u.group && u.group.publication;
    return p && p.scope && p.scope.type === 'table' ? p.scope : { type: 'table', table: String(u.key).split('/')[0] };
  };
  const unconfirmedForm = (u, why) => {
    const scope = formScopeOf(u);
    const rootId = u.group && u.group.root && u.group.root.id;
    owed.barrier.quarantine([scope], rootId ? [rootId] : [], `managed form "${u.key}" (its retirement could not be confirmed: ${why}; this invocation stops before any write, and the next invocation rereads the durable result)`);
    unconfirmedRetirements.push({ family: 'form', key: u.key, why });
    if (typeof opts.warn === 'function') opts.warn(`declared form "${u.key}": its retirement could not be confirmed (${why}); this build stops before writing anything, and the next build reads it again.`);
  };
  // Step 1, taken just before the group's fresh read: the store's observation, and the generation and root it saw (from
  // the store as reread by observeRetirement). `{ unconfirmed }` when there is no longer a retirable group to observe.
  const observeRemovedForm = (key, declared) => {
    let observation;
    try {
      ({ observation } = bindingGroups.store.observeRetirement({ family: 'form', key }));
    } catch (err) {
      return { unconfirmed: `the binding store could not be observed (${(err && err.code) || 'error'}: ${String((err && err.message) || err)})` };
    }
    const u = bindingGroups.store.snapshot().units().find((x) => x.family === 'form' && x.key === key);
    return u && retirableForm(u, declared) ? { key, observation, generation: u.group.generation, rootId: u.group.root.id } : { unconfirmed: 'the binding store changed before its form was read' };
  };
  // Step 3: retire the observed group on its two-layer absence proof. The store rereads under its lease and refuses when
  // the group changed since the observation, is no longer at the observed generation and root, or now has an attempt or
  // a publish that could land.
  const retireObservedForm = (observed) => bindingGroups.store.retireAbsentGroup({
    family: 'form',
    key: observed.key,
    generation: observed.generation,
    rootId: observed.rootId,
    observation: observed.observation,
    evidence: { kind: 'root-absent', rootId: observed.rootId, saved: 'not-found', published: 'not-found' },
  });
  const retireAbsentRemovedForms = async () => {
    if (!declaredFeatureOn('forms') || !requestClientOf(provision)) return;
    const declared = new Set((spec.forms || []).filter(isDeclaredFormOn).map((f) => formLayoutKey(f)));
    const units = bindingGroups.store.snapshot().units().filter((u) => retirableForm(u, declared));
    for (const selected of units) {
      const { key } = selected;
      const observed = observeRemovedForm(key, declared);
      if (observed.unconfirmed) {
        unconfirmedForm(selected, observed.unconfirmed);
        continue;
      }
      const { rootId } = observed;
      let presence;
      try {
        presence = await readSystemFormRootPresence(requestClientOf(provision), rootId);
      } catch {
        continue; // not proved absent: kept, as before
      }
      if (presence !== 'absent') continue;
      try {
        retireObservedForm(observed);
      } catch (err) {
        // The store changed since the observation (another run's commit, a new attempt, a settled publish), refused the
        // write, or failed it after the replace: whether the group is retired is not confirmed in this run.
        unconfirmedForm(selected, `its form ${rootId} is gone, but the binding store did not confirm the retirement (${(err && err.code) || 'error'}: ${String((err && err.message) || err)})`);
        continue;
      }
      if (typeof opts.warn === 'function') opts.warn(`declared form "${key}": managed-root-retired \u2014 the spec no longer declares it and its form ${rootId} is gone (not found in the saved or the published layer), so its managed group was retired: it no longer holds or publishes its table, and verify no longer checks it. Nothing was written to the environment.`);
    }
  };
  run.retireAbsentRemovedForms = retireAbsentRemovedForms;
  // The publishes of every table a committed managed group publishes in (host/managed-scope-publisher.js): the store's tables
  // are routed now, a declared view's or chart's when it commits, and each is paid through the managed coverage protocol at
  // the points below where the build would have published it. With no store file nothing is routed, and every request is the
  // one the build always sent.
  // `sendLater`: a publish Dataverse refuses because it does not know yet what this build made (steps.js freshTableReadsStep puts it on the attempt's state after this).
  const sendLater = () => (run.attemptState && run.attemptState.publishLater) || null;
  const managedTables = bindingGroups && managesTables(bindingGroups.store, requestClientOf(provision))
    ? managedContract.createManagedTablePublisher({ store: bindingGroups.store, barrier: owed.barrier, client: requestClientOf(provision), halt: managedStop, settle: opts.publicationSettle, sendLater }, ...(ops === undefined ? [] : [{ publication: ops.publication, workspaces: bound && bound.workspaces, provision, barrier: opts.publicationBarrier }]))
    : null;
  run.managedTables = managedTables;
  // Every table publication of the build below goes through this (createTablePublication), so the commandStates observer hears of each.
  // `createdTables`, read when a publish stops the build owed (publication.js owedPublishHalt): the invocation's set, which the data model steps put on
  // the attempt's state after this (steps.js freshTableReadsStep).
  const refusals = run.refusals = { tables: null }; // the tables a run without the publish phase was refused (publication.js `one`)
  const tablePublication = createTablePublication({ refusals, sendLater, observer: owed.commandStateObserver, provision, runner, concurrency, managedTables, warn: opts.warn, createdTables: () => (run.attemptState && run.attemptState.createdTables) || opts.createdTables });
  run.tablePublication = tablePublication;
}

module.exports = { setupFormRetirement, loadFailure };
