'use strict';
// One attempt's run state, part 3: solution membership, publishing reconciled tables, publishing tables before the app, the app
// writers and the app's publication. Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { entityTablesOfSiteMap } = require('../../features/app/genpage-sdk.js');
const { tableRefs, publishAppComponents, declaredAppPins } = require('../../managed/app-components.js');
const { reconcileUnconfirmedPin, pinWarningOf } = require('../../features/app/app-pin-recovery.js');
const { pushFailed, requireSuccessfulPush, reportPartialPush, pushWithPublishProof } = require('../../managed/push-outcome.js');
const { createAppPublication } = require('../../features/app/app-publication-policy.js');
const {
  appWriteTables,
  appPushTables,
  preAppTables,
  readAppFormChartTables,
  describePreAppRefusal,
  describeUnreadAppComponents,
} = require('../../managed/table-publish.js');
const { createSolutionMembership, ensureSolutionComponent } = require('../../managed/membership.js');
const { RETRY, causeChain, failureWords } = require('../../transport/retry-policy.js');
const { noteAppCreated } = require('../../transport/write-outcome.js');
const { describeWithheldApp, RUN_AGAIN } = require('../../support/publication-withheld-text.js'); const HOLD_APP_RECORD = Symbol.for('power-platform-skills.model-apps.hold-app-record'); // transport/sensitive-configuration.js
const { serviceAnswerText } = require('../../contract/command-state-contract.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { BuildHalt } = require('./common.js');
const { takePorts } = require('../../support/required-ports.js');
const { pushAppHeader } = require('./app-header.js');
const { reconciledPublishHalt } = require('./publication.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { diagnosticText } = require('../../contract/token-shapes.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupPublishAndApp(run) {
  const {
    spec,
    opts,
    owed,
    publish,
    provision,
    has,
    result,
    settledPublishes,
    settleFeatureResult,
    sol,
    managedStop,
    managedTables,
    tablePublication,
    pubRecovery,
    isRouted,
  } = run;
  run.commitSettledPublishes = commitSettledPublishes;

  // Solution membership of the components this run REUSES (solution-membership.js): read once, at first use,
  // and a component the solution is PROVEN to hold is not added again. A component this run creates is added
  // directly - a component made a moment ago cannot already be a member - with one exception: the page
  // manifest is persisted after every page create and once more at the end (persistPageManifest), so it always
  // goes through `ensureSolutionComponent`, and a build that deploys pages makes the read even when it is the
  // first. That costs a read and never an add: a manifest the solution lacks is still added.
  //
  // A reused view, chart or form is also proven by its TABLE: one the build created is held by the solution with
  // all its subcomponents, which the platform does not list one by one, so these three have no row of their own to
  // find. The membership asks for the table's MetadataId - the `objectid` of the table's row - only when it needs
  // it, once per table, through the raw client the build already uses for table metadata (`tableRefs`). A client
  // without `get`, a table that does not resolve, any failure at all: no proof, and the component is added.
  const resolveTableId = async (logical) => (await tableRefs(requestClientOf(provision), [logical])).get(String(logical).toLowerCase()).metadataId;
  const solutionMembers = createSolutionMembership({ read: provision, solutionUniqueName: sol && sol.uniqueName, componentTypes: Object.values(COMPONENT_TYPE), resolveTableId });
  run.solutionMembers = solutionMembers;
  const ensureInSolution = (componentId, componentType, table) => ensureSolutionComponent(provision, solutionMembers, { componentId, componentType, solutionUniqueName: sol.uniqueName }, { table });
  run.ensureInSolution = ensureInSolution;
  // The halt factory handed to the declared business-rule and process-flow helpers (host/rule-settlement.js, host/bpf-settlement.js),
  // which call it with { cause } only. Such a workflow is managed whole, so its stop is one finding labelled with its family and the
  // approval id the helper names (`<table>/<name>`): cliApproval reads that label to print the adoption flag.
  const declaredWorkflowStop = (family, approvalId) => (phase, label, code, { cause } = {}) => managedStop(phase, label, code, {
    cause,
    findings: [{ key: approvalId, label: `declared ${family} "${approvalId}"`, code, message: String((cause && cause.message) || code).replace(/\s+/g, ' ') }],
  });
  run.declaredWorkflowStop = declaredWorkflowStop;
  // Settle one declared artifact's result, in order:
  //   1. every publication target it carries is noted on the barrier (a web resource carries none);
  //   2. a clean result's rows join the app's solution: `memberIds` when the caller names them (a declared web resource
  //      claims every row its result holds, adopted rows included), else the rows THIS key created (saved `created`,
  //      unchanged `continued`). A failed add is an unknown (`managed-membership-failed`): the row is saved and possibly
  //      outside the solution, so its bindings are NOT recorded and the next run treats it as unbound;
  //   3. settleFeatureResult: blocks a failed result's scopes, reports each finding, records bindings;
  //   4. a result that is not ok halts (managedStop), as does a binding that could not be recorded.
  // Nothing that depends on the artifact (its output map, a later phase) runs unless this returns.
  const settleManagedResult = async (phase, label, r, { componentType, memberIds } = {}) => {
    for (const p of r.pendingPublish || []) {
      if (p && p.scope && p.scope.id) owed.barrier.noteTarget(p.scope.table, [p.scope.type, p.scope.id]);
    }
    let membershipError;
    if (!r.refused.length && !r.unknown.length) {
      const ids = Array.isArray(memberIds) ? memberIds : [...r.saved.filter((s) => s.created), ...r.unchanged.filter((s) => s.continued)].map((s) => s.id);
      for (const id of new Set(ids.filter(Boolean))) {
        try {
          await ensureInSolution(id, componentType);
        } catch (err) {
          membershipError = err;
          r.unknown.push({ key: label, code: 'managed-membership-failed', message: `${id} is saved but could not be added to solution '${sol.uniqueName}' (${diagnosticText((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200)})` });
          r.managedBindings = [];
          break;
        }
      }
    }
    let settled;
    try {
      settled = settleFeatureResult(phase, label, r);
    } catch (err) {
      throw managedStop(phase, label, 'managed-binding-write-failed', { cause: err, findings: [...r.refused, ...r.unknown] });
    }
    if (!settled.ok) {
      const findings = [...r.refused, ...r.unknown];
      throw managedStop(phase, label, (findings[0] && findings[0].code) || 'managed-not-settled', { cause: membershipError, findings });
    }
    return settled;
  };
  run.settleManagedResult = settleManagedResult;

  // With --publish, phase 8 publishes the table of every view and form the reconcile paths touch (an entity
  // PublishXml ships every pending customization on that table), so a reconcile's own publish would only
  // repeat it, one ~2.5 s PublishXml per artifact. It is deferred to phase 8 and recorded as owed - the same
  // record the default-view enrichment (4b) keeps - so a build that halts first still gets it published by its
  // caller (settleOwedPublishes); and the owed table is itself a phase 8 target, so deferring cannot leave an
  // entity out of it.
  //
  // One artifact publishes its whole table, so the record keeps the first artifact deferred onto the table as the
  // target and collects the NAMES of every one (`view Open Tickets`, `form Ticket events`, `default views of
  // new_ticket`, ...): when that publish fails - or cannot be confirmed - the line says which saved changes are not
  // live, as the per-artifact publish it replaces did, instead of naming whichever form happened to stand for the
  // table (publishTargets). The reconcile paths and the default-view enrichment (4b) both owe through this, so the
  // record is the same whichever of them reaches the table first.
  //
  // Without --publish nothing runs phase 8, so the reconcile publishes its own artifact so the change takes
  // effect, as it always did, and a table whose publish was refused then is owed (refusedTables). That includes a reconcile whose push was skipped as unchanged: a clean workspace
  // copy is the UNPUBLISHED layer, so it cannot show that an earlier run which pushed and then stopped ever
  // published (hasUnsyncedEdits).
  const publishInPhase8 = has('publish') && publish;
  run.publishInPhase8 = publishInPhase8;
  const oweTablePublish = (logical, type, id, name) => {
    if (!owed.barrier.allow(logical, name)) return;
    owed.barrier.noteTarget(logical, [type, id]);
    const target = owed.tables.get(logical);
    if (!target) owed.tables.set(logical, [type, id, [name]]);
    else if (!(target[2] || []).includes(name)) target[2] = [...(target[2] || []), name];
  };
  run.oweTablePublish = oweTablePublish;
  // The tables a reconcile deferred onto phase 8: publishTablesBeforeApp pays them before the app is published.
  const reconciledTables = new Set();
  // The tables whose own publish was refused in a run with no phase 8 to pay them: table -> `[type, id, names]`, as in owed.tables. The app's publish strands their saved labels whether or not the run
  // has --publish (publishReconciledTables), so the next write of the app sends them again first and stops when they are refused again, and the end of the run does where no app write follows
  // (settleRefusedTables). Not in owed.tables: what a halt hands the CLI to publish is what phase 8 was to pay, and the same command publishes these again (a reconcile does so for what it finds unchanged too).
  const refusedTables = new Map();
  const noteAnswer = (logical, type, id, name, answer, owing) => {
    const before = refusedTables.get(logical);
    if (answer && answer.publish && answer.publish.kind === 'failed') refusedTables.set(logical, before ? [before[0], before[1], [...new Set([...before[2], name])]] : [type, id, [name]]);
    // An accepted publish ships what was saved on its table before it was sent. Reconciles run beside each other, so it pays only what was already owed then.
    else if (before && before === owing) refusedTables.delete(logical);
  };
  const publishReconciled = async (type, id, entityLogical, label, { observed = 'sdk-reconcile' } = {}) => {
    const logical = String(entityLogical || '').toLowerCase();
    // A routed table: the managed publisher pays it - now, as this publish would have been, or with phase 8 (the plain
    // refusal below remembers it as wanted).
    if (logical && isRouted(logical)) {
      owed.barrier.allow(logical, label);
      if (!publishInPhase8) await tablePublication.managed([logical], { phase: 'publish', path: label, observed: 'managed-reconcile' });
      return;
    }
    if (logical && !owed.barrier.allow(logical, label)) return;
    if (publishInPhase8 && logical) {
      oweTablePublish(logical, type, id, label);
      reconciledTables.add(logical);
      return;
    }
    const owing = refusedTables.get(logical);
    const answer = await tablePublication.one(type, id, logical, label, { observed });
    if (logical) noteAnswer(logical, type, id, label, answer, owing);
  };
  run.publishReconciled = publishReconciled;
  // Drain what settlement scheduled onto the build's own queues. `charts` is the charts phase's chartsToPublish;
  // the views phase passes nothing (a chart scope cannot be settled there).
  async function commitSettledPublishes({ charts } = {}) {
    for (const { scope, label } of settledPublishes.splice(0)) {
      const table = String(scope.table || '').toLowerCase();
      if (!isRouted(table) && !owed.barrier.allow(table, label)) continue;
      if (scope.type === 'chart') charts.set(table, scope.id);
      else if (scope.type === 'view') await publishReconciled('view', scope.id, table, label);
    }
  }

  // ...but not past the app's own publish. Live-measured: when a table's EXISTING form is saved, a PublishXml that
  // names only the app (`<appmodules>`), sent before the table's own publish, leaves the form's LABEL changes
  // unpublished for good. The cell and section labels keep their published text through every later publish of
  // the table, alone or in one envelope with the app; the structure saved with them (a cell's showlabel) does go
  // live. The unpublished layer still holds the new text, so a re-run finds nothing to push and cannot repair it.
  // Publishing the table first, or in the same envelope as the app, leaves the labels live. So does a web resource's
  // or another table's publish in between.
  //
  // 2.13.0 published each reconciled view and form right after its push, so its app publishes always came after.
  // Deferring that publish to phase 8 put the app's own publishes in between: the sitemap finalize on every rebuild of
  // an existing app, the create of a new app (its push publishes it) and the hidden-table pin after that create. A
  // form relabel the reconcile makes (a lookup cell that showed its column's logical name, a section the spec
  // renames) was then saved, reported, and never shown. So the app step publishes these tables, in one envelope,
  // before it writes the app; a view description the reconcile writes is a label too and goes out with them. Every
  // reconcile has run by then, and nothing before that step publishes the app: the command and dashboard steps publish
  // nothing, and the app icon publishes only its web resource. Phase 8 still publishes these tables with everything
  // else. The default views the enrichment (4b) saved stay owed to phase 8 alone as far as THIS publish goes: it re-saves
  // their columns on every build, never a label, so their table waits for phase 8 (and is published earlier only if the app holds, or this build's
  // write of it adds, a form or chart of it: publishTablesBeforeApp), not here.
  // This is the SDK's publish of the reconciled tables: publishTablesBeforeApp sends them by name, with the other tables it publishes before the
  // app, when it can, and comes here when that request is refused and when there is no raw client.
  // In a run with no phase 8 the tables are those whose own publish was refused (refusedTables): one that is refused again stays there, so an app write that follows a caught halt stops too.
  // Answers `{ target, error }` for each table refused.
  const sendReconciledTables = async () => {
    const logicals = [...new Set([...reconciledTables, ...refusedTables.keys()])].filter((l) => owed.barrier.allow(l, 'tables published before the app'));
    const targetOf = (logical) => owed.tables.get(logical) || refusedTables.get(logical);
    const targets = logicals.map(targetOf).filter(Boolean);
    reconciledTables.clear();
    if (!targets.length) return [];
    // commandStates (host/command-state-run.js): a table this SDK publication proved published, by a request that named it, is a publication
    // of the table after its command-row writes (the commands phase sends them all before any app write, and a later write would undo the
    // confirmation: noteRowWrite), so createTablePublication tells the observer - the refused envelope that sent the table here recorded only
    // `failed`, and the table is not named again before the app (namedBeforeApp). A table it reports refused, or answered with a no-request
    // kind (`notApplicable`, `none`, `notRequested`), an unknown kind, nothing, or a publishScope that is not the table's, stays as it was.
    const tableOf = (target) => logicals.find((logical) => targetOf(logical) === target) || null;
    const { failed } = await tablePublication.sdk(targets, null, { tableOf, observed: 'sdk-before-app' });
    for (const logical of logicals) if (!failed.some(({ target }) => target === refusedTables.get(logical))) refusedTables.delete(logical);
    return failed;
  };
  const publishReconciledTables = async () => {
    const failed = await sendReconciledTables();
    if (!failed.length) return;
    // A table whose publish the SDK refused (by value: it never throws for one) still holds its saved labels
    // unpublished, and the app's publish below would strand them for good - so the build stops before it writes the
    // app. Nothing is lost: the halt carries every table this run owes (runSdkBuild), the CLI re-runs a transient
    // refusal at once, and once no retry follows it publishes them without the app (settleOwedPublishes).
    throw reconciledPublishHalt(failed, { checked: tablePublication.checked });
  };
  // The end of a run with no phase 8 (run.js): a table still refused, which no write of the app came after, is sent once more, and one refused again leaves the run unfinished.
  const settleRefusedTables = async () => {
    for (const { target, error } of await sendReconciledTables()) run.markIncomplete({ phase: 'publish', code: 'TABLE_PUBLISH_REFUSED', message: `table ${[...refusedTables.keys()].find((logical) => refusedTables.get(logical) === target)}: its publish was refused (${failureWords(error)}), so these changes are saved and not published: ${target[2].join(', ')}. ${RUN_AGAIN}.` });
  };
  run.settleRefusedTables = () => (refusedTables.size ? settleRefusedTables() : null); // null: nothing is owed, and the run waits for nothing

  // ...and the tables the app is PROVEN to hold a form or chart of, and the charts this run wrote. The measured strand follows from the order of the
  // publishes, not from who saved the label. The app's publish ships the forms it holds, so a label a maker saved in Maker and never published on one
  // of them can be held back the same way by the app's publish - the sitemap finalize of every rebuild of an existing app, the create of a new one, the
  // hidden-table pin. The chart is the case 2.13.0 left unmeasured: its description is a PATCH of the saved row, made in the charts phase, and was
  // published only with phase 8, after the app's own publish; whether the platform holds that text back as it holds a form's labels was not measured,
  // so the table of a chart this run wrote is published before the app too. So the app step publishes, in ONE PublishXml before it writes the app, the
  // tables the reconcile published, the tables of the charts this run wrote, and the tables whose forms or charts the app holds once this build has
  // written it: those its component list on the server proves it holds (readAppFormChartTables), whether or not the spec names the table, and those whose
  // Main forms the build's own write of the app adds (appPushTables: the tables of the Entity entries of the navigation that write SENDS, which the SDK expands when it writes the app) - the forms
  // of the second kind are not in the component list yet, so no read could prove them, and an existing form that is live with a label saved and not
  // published would be pinned and published by this very write: the same strand, inside one build (preAppTables).
  // Only a form or chart the app holds, or is about to hold, counts, because a table's publish ships everything saved on it, whoever saved it: naming a
  // table the app is not known to hold a form of would release a maker's unfinished work there, for a protection it does not need. So not a table that is
  // only declared, nor the target of a lookup column, nor one only a page reads (the pages phase pins its default VIEW, which is no form or chart), nor one
  // that only `app.tables` pins (a table component: the SDK expands no form of it). The components are read for an EXISTING app, on every build that
  // publishes: a new app has nothing on the server to read, and what it is created with are the forms and charts this build creates or reconciles,
  // which are covered above, and the Main forms its own write adds. The read is complete or it does not count - a component the lookup cannot place, or
  // places ambiguously, and a row of the component list that cannot be placed, make it unreadable - and then the request names what the build changed and what its write
  // of the app adds, and the build says which proof failed (describeUnreadAppComponents). A write adds Main forms only when it PUSHES the app through the SDK, and then those of the
  // tables of the navigation IT sends, which is not always the spec's, so each writer says which tables its write adds forms of (`addedTables`): the spec's navigation for the writers that write
  // the spec's app (the create, the app step's push and the pages finalizer's: appWriteTables); the navigation the SERVER holds for the placement of a default view the app lost, which fetches
  // the app and pushes what it fetched, and tells the hook what it sends (genpage-sdk.js placeInApp: only it knows, and a changed-only re-upload of a page rewrites no navigation, so a
  // maker's changes in the designer stand); and the workspace copy's, which is the server's, for the push that only carries the routing description. A write that only publishes the app adds
  // none. The spec's navigation is never used for a write that does not send it: it would publish, for nothing, a table a maker took out of the app, and leave to strand the form its push adds
  // of one the navigation now names.
  // That one request takes the place of the reconciled tables' envelope, so a build that reconciled something (every rebuild of an app whose
  // views or forms exist) sends the publishes it always did, and a build that reconciled nothing (a first build) sends one more (four one-table
  // publishes took 10-19 s, one envelope 3.6-3.8 s, as the SDK measured).
  //
  // EVERY write of the app asks for it (appWriters, below), and each asks for what ITS write needs: a build whose app step has made the request sends nothing more, because the
  // later writers add only the tables it did not name, which on a full build is none; a run that reaches the app by another writer first - the changed-only re-upload of a page
  // that has to pin a view the app lost has no app step at all - makes the request there, before that writer's first write. The tables a request named are remembered even when it
  // was refused: the refusal is said once, and a later writer does not send the same request again. Concurrent writers cannot interleave (`beforeApp` runs them one after the other).
  //
  // By name through the raw client rather than the SDK's artifact publish, which names a table only through a form, view or chart that
  // the SDK's workspace holds, and a table nothing in the spec saves has none (publishTablesXml; the lookup-label repair does the same).
  // It is the request the SDK's envelope sends for tables. What it does not do is re-baseline the workspace copies of the views and forms
  // it publishes (the SDK does, so that a push after a publish is not refused as stale): nothing pushes one again in this run, and the
  // next run fetches each one before it edits it. If the request is refused, nothing is assumed published: the reconciled tables go
  // through the SDK as before, so a refusal of THEIRS still stops the build before the app, and the others - what this build saved on them, and
  // what other people saved - only get a warning that says the protection did not apply and what that leaves open (describePreAppRefusal).
  // Stopping every build over a table it did not change would be out of proportion, and the client has already re-sent a throttled request.
  // Only with --publish: without it nothing here publishes a table the build did not change, as `--publish` gates the bulk publish; and an
  // SDK with no raw client (a test double) publishes the reconciled tables as before. The gate is the flag and not the publish phase: a run that does not have the
  // phase (the changed-only re-upload of a page) and still writes the app is protected when it was asked to publish. It is checked FIRST: what a write adds (`addedTables`, a function
  // for that reason) is worked out only once the request is going to be made, so a run that does not publish prepares nothing for it - and a writer that applies none of the spec's
  // `app.mainForms` list never looks its names up, which would fail a repair over a form renamed on the server that the repair has no use for.
  const namedBeforeApp = new Set();
  let appHolds; // what the app holds, read by the first writer that finds the app on the server: { tables, forms }, or {} when it could not be read or there was nothing to read
  let beforeApp = Promise.resolve();
  // The tables whose Main forms this run's writes of the app added: the app holds them from then on.
  const appAdded = new Set();
  const publishTablesBeforeApp = (existingAppId, { addedTables, publishPhaseAsk, carriesStepAsk } = {}) => {
    const tablesRun = beforeApp.then(async () => {
      const reconciled = new Set([...reconciledTables, ...refusedTables.keys()]);
      const client = requestClientOf(provision);
      let added;
      const readHoldings = async () => {
        if (added === undefined) added = (typeof addedTables === 'function' && await addedTables()) || [];
        if (!appHolds) {
          appHolds = {};
          if (existingAppId) {
            const read = await readAppFormChartTables(provision, existingAppId);
            if (read.ok) appHolds = { tables: read.tables, forms: read.forms };
            else {
              appHolds = { unread: true };
              if (typeof opts.warn === 'function') opts.warn(describeUnreadAppComponents({ reason: read.reason, added }));
            }
          }
        }
      };
      // An app write or publish puts live the saved forms the app holds, ahead of their table's publish - which, for a table whose publish is withheld in this run (owed.barrier), would leave the
      // forms' saved labels unpublished for good. So while a table is withheld, an app that holds, or whose write adds, a form of it is not written. A declared dashboard that did not settle or publish in
      // this run is withheld the same way (host/dashboard-reconcile.js): a new app pins every dashboard the build resolved (and names the ones its navigation shows), and its publish would put that
      // dashboard's saved layer live. Only a withheld id counts, so a build with no declared dashboard is checked as before; an existing app whose holdings are not read is held while any dashboard is withheld.
      const checkApp = async () => { if (owed.barrier.active) { await readHoldings();
        const verdict = owed.barrier.checkAppWrite({ added, held: appHolds.unread ? undefined : [...(appHolds.tables || []), ...appAdded], existingApp: !!existingAppId, addedDashboards: Object.values(result.created.dashboards || {}).filter(Boolean) });
        if (!verdict.ok) throw new BuildHalt(pubRecovery ? pubRecovery.app(verdict) : describeWithheldApp(verdict), { phase: 'app-shell', code: 'publication-withheld', recoverable: true, retry: RETRY.NEVER, cause: pubRecovery ? pubRecovery.cause() : undefined }); } };
      await checkApp();
      // commandStates (host/command-state-run.js): the observer only records what this path answers; it sends nothing and never throws.
      const commandStateObserver = owed.commandStateObserver;
      // The managed publisher's share of this envelope. It publishes one routed table at a time and throws on the first it cannot, so the tables it published before that
      // halt reach the observer through `onHalt` (managed-scope-publisher.js flush, via createTablePublication): a table it confirmed is reported confirmed and the failing one `failed`, never `halted-before-send`.
      // `publishPhaseAsk` (the publish phase's only) is that phase's managed publish. With a raw client it goes in ONE flush with this request's routed tables, so a table both ask for is sent once, after every save before it. Between the step's ask and that flush the step itself runs only pure
      // code; this request's prelude reads only (the app check, its holdings GET, the warning when they are unread, the barrier's list). Without one the SDK's publish comes next, so the ask goes alone before it. `taken`: handed on; a withheld table re-checks the app. `carriesStepAsk` (a new
      // app's create): the request also stands for the app step's identical ask. Only a DISCHARGED ask removes the other: a table the flush withheld before dispatch and the request still wants (never one paid, nor phase-only) is asked for once more, by its own path, between two checks of the
      // app. And every flush that withheld a table is followed by an app check even with nothing asked again: a table withheld for an attempt the store keeps pending is held from then on (publishManagedScope), so the app must not put its forms live first; one that withheld nothing adds none.
      const sendPhaseAsk = async (tables) => (publishPhaseAsk.taken = true) && (publishPhaseAsk.out = await tablePublication.managed(tables, { phase: 'publish', path: 'publish customizations', observed: 'managed-publish-phase' })).withheld.length && checkApp();
      const flushManaged = (tables) => tablePublication.managed(tables || owed.barrier.routedWanted(), { phase: 'app-shell', path: 'tables published before the app', observed: 'managed-before-app' });
      const askOnce = async (out) => { const again = out.withheld.filter((t) => owed.barrier.routedWanted().includes(t)); if (!again.length) return; await checkApp(); const more = await flushManaged(again);
        if (publishPhaseAsk) publishPhaseAsk.out = { published: [...out.published, ...more.published], withheld: out.withheld.filter((t) => !more.published.includes(t)) }; await checkApp(); };
      if (!publish || !client || typeof client.post !== 'function') {
        for (const logical of added || []) appAdded.add(logical);
        if (publishPhaseAsk) await sendPhaseAsk(publishPhaseAsk.tables);
        await publishReconciledTables();
        if (managedTables) { const out = await flushManaged(); if (carriesStepAsk) await askOnce(out); if (out.withheld.length) await checkApp(); }
        return undefined;
      }
      await readHoldings();
      for (const logical of added) appAdded.add(logical);
      const preApp = preAppTables({ reconciled, charted: [...run.chartsToPublish.keys()], added, held: appHolds.tables });
      // A table whose command row the build edits is published in the same envelope, before the app: its rows are served once it is.
      const askedBeforeApp = commandStateObserver ? [...new Set([...preApp, ...commandStateObserver.declaredTables()])].sort() : preApp;
      const wanted = owed.barrier.allowTables(askedBeforeApp, 'tables published before the app');
      // A routed table is left out of the request above and remembered as wanted: the managed publisher sends it first.
      if (managedTables) { const out = publishPhaseAsk ? (await sendPhaseAsk([...publishPhaseAsk.tables, ...owed.barrier.routedWanted()]), publishPhaseAsk.out) : await flushManaged(); if (publishPhaseAsk || carriesStepAsk) await askOnce(out); if (out.withheld.length) await checkApp(); }
      const tables = wanted.filter((logical) => !namedBeforeApp.has(logical));
      // With commandStates the failure is asked for its checked facts too (createTablePublication): its warning below must not quote the
      // platform's text. Only a non-empty list answered ok confirms, and only the names it carried (an empty list answers ok without a request).
      const outcome = await tablePublication.plain(client, tables, { observed: 'plain-before-app' });
      for (const logical of tables) namedBeforeApp.add(logical);
      if (outcome.ok) {
        reconciledTables.clear();
        for (const logical of tables) refusedTables.delete(logical);
        // One refused since an earlier request named its table is not in this one.
        if (refusedTables.size) await publishReconciledTables();
        return undefined;
      }
      await publishReconciledTables();
      const unprotected = tables.filter((logical) => !reconciled.has(logical));
      if (unprotected.length && typeof opts.warn === 'function') {
        // A build with commandStates says the refusal by its checked facts only (host/command-state-contract.js serviceAnswerText): the
        // platform's text can carry a row version or anything else, and this feature lets none of it into what the build prints.
        // Without commandStates the warning quotes the reason as it always did.
        const reason = commandStateObserver ? serviceAnswerText({ problem: 'publish-refused', ...(outcome.facts || {}) }) : outcome.reason;
        opts.warn(describePreAppRefusal({ reason, tables: unprotected, saved: run.savedOnTable, described: run.describedCharts, forms: appHolds.forms, added }));
      }
      return undefined;
    });
    // A failed request (a refused publish of the reconciled tables halts the build) must not poison the chain for the writer that comes after the halt is handled.
    beforeApp = tablesRun.catch(() => undefined);
    return tablesRun;
  };
  run.publishTablesBeforeApp = publishTablesBeforeApp;

  // The ONLY ways the build pushes or publishes the app. Each first awaits publishTablesBeforeApp, so no write of the app can come ahead of the tables whose forms and charts the
  // app's publish ships; a path that called the SDK for the app directly would skip it, which is why the engine makes no such call anywhere else (the contract test in
  // publish-scope-real-bundle.test.js reads this file and fails on one). Each says which tables' Main forms ITS write adds (`addedTables`), from the navigation it sends.
  // Only the create and the push write the spec's app, and so apply the spec's Main-form list (resolvedMainForms: the names are looked up, once); a publish and the placement apply none,
  // and look nothing up.
  // The publish phase publishes the app in the same envelope as the tables the build has artifacts of, and asks for the request too, because a run can reach that phase without the app step.
  // An app whose component pin the reconciler left unconfirmed (reconcileUnconfirmedPin's `incomplete`) stops the build at this push. Publishing the app,
  // or making any later write (settings, roles, privileges, the publish phase), would ship an app whose membership nobody could establish, and the
  // build's own words would then say every phase ran. So the push fails here, before its caller publishes the app.
  //  - A repair answered by value with a failure the push reader already calls final (never-resend facts, already-exists, a version conflict, a typed
  //    refusal: requireSuccessfulPush's RETRY.NEVER halts) keeps that halt, with its own code and remedy. A failure of the service it would retry
  //    (a 503 behind CONNECTION_ERROR: RETRY.SERVICE) is not let out to the retry loop: the first push's change set may have committed, and a re-run
  //    of the attempt would send it again unproven, so it ends as the pin halt below. Any other exception is not this halt's to change.
  //  - Otherwise the reconciler's own error is the halt (run.js finishes it at the step driver, by this identity on the attempt's own `run`). The
  //    callers' requireSuccessfulPush -> reportPartialPush is skipped by the throw, so the push's warnings are said here first, under the caller's
  //    label - except the reconciler's own line (its last, by its text before the message is replaced) and this app's APP_PIN_OUTCOME_UNKNOWN lines,
  //    which the halt says in its place.
  const pinUnconfirmedHalt = (settled, appId, name, resendsCopy) => {
    const label = has('pages') ? 'app sitemap finalize' : resendsCopy ? `app ${name} routing description` : `app ${name}`;
    if (pushFailed(settled.pushed)) {
      try {
        requireSuccessfulPush(settled.pushed, label, opts.warn);
      } catch (err) {
        if (!(err instanceof BuildHalt) || err.retry === RETRY.NEVER) throw err;
      }
    }
    const error = settled.error;
    const warnings = Array.isArray(settled.pushed && settled.pushed.warnings) ? [...settled.pushed.warnings] : [];
    const own = warnings.lastIndexOf(error.message);
    if (own !== -1) warnings.splice(own, 1);
    reportPartialPush({ warnings: warnings.filter((w) => !pinWarningOf({ warnings: [w] }, appId)) }, label, opts.warn);
    error.message = `App ${name}: the build could not confirm all intended app components. App publication and the remaining steps were withheld. Diagnosis: ${settled.diagnosis}. Earlier changes may remain. Keep this workspace and rerun the full build after checking the app and connection.`;
    error.transient = false;
    run.pinHaltSignal = error;
    run.markIncomplete({ phase: 'app-shell', code: error.code, message: error.message });
    throw error;
  };
  let unfinished = null; // the app this run took over, until its first own write of it (features/app/unfinished-app.js `guarded`)
  const pushNew = (view, id, name) => pushWithPublishProof(() => require('../../features/app/app-sent-record.js').notingSent(view, id).pushArtifact('app', id), (error) => tablePublication.owed(`app ${name}`, error, 'app-shell'), (kept) => require('../../features/app/unfinished-app.js').sayOfKept(kept, name, opts.warn), view[HOLD_APP_RECORD]);
  const appWriters = {
    // The SDK's create of a new app: it sends the spec's navigation, adds the active Main forms of its tables and publishes the app by the push that makes it. Answers the push.
    async create(def, carriesStepAsk) {
      await publishTablesBeforeApp(undefined, { addedTables: async () => appWriteTables(spec, await run.resolvedMainForms()), carriesStepAsk });
      // The navigation's id is chosen here, so that the workspace holds it before the create is sent, as it holds the app's: a run after a stop knows by it which navigation is this
      // app's (engine/features/app/unfinished-app.js). It is drawn when the SDK reads it, after the SDK drew the app's own, as the SDK drew it itself when it sent.
      let drawn = null;
      const art = await provision.createArtifact('app', { ...def, get sitemapId() { if (!drawn) { const { uuid } = takePorts('the app\u2019s create', run.ports, { entropy: ['uuid'] }).entropy; drawn = uuid(); } return drawn; } });
      if (art && art.id) appsCreatedByThisRun.add(String(art.id).toLowerCase());
      noteAppCreated(opts.createdTables, 'sent', art && art.id);
      try {
        const pushed = await pushNew(provision, art.id, def.name);
        noteAppCreated(opts.createdTables, 'live');
        return pushed;
      } catch (error) {
        const { nameTakenHalt, withoutRemovalAdvice } = require('../../features/app/unfinished-app.js');
        throw causeChain(error).some((e) => e && e.statusCode === 400) ? await nameTakenHalt(provision, def.uniqueName, withoutRemovalAdvice(error)) : withoutRemovalAdvice(error);
      }
    },
    // The app of the spec's unique name that an earlier run created and did not finish: finished here, by that run's own create, and its id answered; null when there is none. The
    // workspace says whether to look: it holds the app of a create that was not confirmed. This run may then do to it what it may do to an app it creates: one changed since comes this
    // far only once the guard let it be updated. `liveId`: the live app of that name, taken only when that record is of it; an update the guard let through has replaced it.
    async finishUnfinished(def, liveId, judged) {
      const unsent = judged && judged.sent ? new Set([judged.id]) : await require('../../support/unsynced-edits.js').unconfirmedApps(provision, liveId);
      if (!unsent.size) return null;
      noteAppCreated(opts.createdTables, 'sent');
      unfinished = await require('../../features/app/unfinished-app.js').finishUnfinishedApp(provision, def.uniqueName, unsent, {
        // The first is set by the guard for an app it met as one that exists (build/apply-preflight.js); the flag alone stands where the guard could not read it.
        judged, spec, approved: opts.authorizedSitemapRemovals instanceof Set || opts.allowDestructive === true,
        push: async (view, appId) => {
          await publishTablesBeforeApp(undefined, { addedTables: async () => appWriteTables(spec, await run.resolvedMainForms()) });
          requireSuccessfulPush(await pushNew(view, appId, def.name), `app ${def.name}`, opts.warn);
        },
      });
      if (!unfinished) return null;
      noteAppCreated(opts.createdTables, 'live');
      appsCreatedByThisRun.add(unfinished.id);
      return unfinished.id;
    },
    // A push of an existing app: the SDK adds the Main forms of the tables of the navigation it sends on every one, whatever it changes. The app step's and the finalizer's write the spec's
    // navigation into the workspace copy before they push it. The push that only carries the routing description writes none (`resendsCopy`): it re-sends the workspace copy's, which is the
    // server's, so the tables are those that navigation names, read when the push is about to be made. The spec's Main-form list is applied to either (pushAppHeader).
    // `mainFormsOnUpdate: "exact"` and `pinDeclaredArtifacts` ride every such push (the app step's and the finalizer's). A push whose component pin answered
    // APP_PIN_OUTCOME_UNKNOWN is reconciled once from a read of the app (engine/features/app/app-pin-recovery.js): confirmed with no write, repaired by ONE more push of
    // this writer (`repair`, which never reconciles again), or left unconfirmed, which stops the build right here (pinUnconfirmedHalt); a pin
    // that answered is never re-read.
    async push(appId, name, headerChanged, { resendsCopy = false, repair = false } = {}) {
      const mainFormsOnUpdate = spec.app && spec.app.mainFormsOnUpdate;
      // "exact" takes the other Main forms of each listed table OUT of an app that existed before this run: a removal from its membership (no form is
      // deleted), so it needs the same authority as the build's other removals. The CLI's preflight lists it (op-diff.js 'app-main-forms-removal') and
      // refuses it without --allow-destructive; this stops a caller that skipped that gate before the push writes anything of the app.
      if (mainFormsOnUpdate === 'exact' && opts.allowDestructive !== true && !appsCreatedByThisRun.has(String(appId).toLowerCase())) {
        const tables = Object.keys((spec.app && spec.app.mainForms) || {}).map((table) => table.toLowerCase()).join(', ');
        throw new BuildHalt(`app ${name}: "mainFormsOnUpdate": "exact" takes the other Main forms of ${tables} out of the existing app's membership (no form is deleted) \u2014 refusing without --allow-destructive`,
          { phase: 'app-shell', code: 'APP_MAIN_FORMS_EXACT_UNAUTHORIZED', retry: RETRY.NEVER });
      }
      const mainFormsByTable = await run.resolvedMainForms();
      await publishTablesBeforeApp(appId, {
        addedTables: async () => (resendsCopy
          ? appPushTables(entityTablesOfSiteMap(((await familiesOf(provision).session.getArtifact('app', appId)) || {}).siteMap), mainFormsByTable)
          : appWriteTables(spec, mainFormsByTable)),
      });
      const declared = spec.app && spec.app.pinDeclaredArtifacts === true ? declaredAppPins(result.created) : undefined;
      let intent;
      const send = () => pushAppHeader(provision, appId, name, headerChanged, mainFormsByTable, opts.warn,
        { mainFormsOnUpdate, declared, onIntent: (recorded) => { intent = recorded; } });
      const taken = unfinished; unfinished = null;
      const pushed = await (taken && taken.id === String(appId).toLowerCase() ? taken.guarded(send) : send());
      // The saved exact list is owed a publication until one is accepted (the caller's publishApp, or the final flush once
      // more when that one was withheld); recordExact pays it at once when the push itself published the proven layer.
      if (mainFormsOnUpdate === 'exact' && pushed && pushed.saved !== false) {
        appPublication.queue({ kind: 'app', id: appId, reason: 'exact Main forms' });
        appPublication.recordExact(appId, pushed, { name, mainFormsByTable });
      }
      // The repair push itself never reconciles again: one more push at most (no recursion, no whole-build retry).
      if (repair) return pushed;
      const settled = await reconcileUnconfirmedPin({
        provision, appId, intent, pushed,
        // The fresh copy is the server's: nothing of the spec's navigation is written into it, so it re-sends the copy's
        // own navigation (resendsCopy) and carries no header change.
        push: () => appWriters.push(appId, name, false, { resendsCopy: true, repair: true }),
      });
      if (settled.outcome === 'incomplete') pinUnconfirmedHalt(settled, appId, name, resendsCopy);
      return settled.pushed;
    },
    // The publish of an app: it ships the forms the app holds, whoever last saved them. It adds none.
    async publish(appId) {
      await publishTablesBeforeApp(appId);
      return tablePublication.app(`app ${(spec.app && spec.app.name) || appId}`, (tap) => provision.publishArtifact('app', appId, undefined, tap));
    },
    // The publish of the app that makes the table components pinned after its create live.
    async publishPinned(appId) {
      // A raw PublishXml skips the SDK's exact-membership guard: refused for an app that holds an exact obligation.
      appPublication.assertRawPublishAllowed(appId);
      await publishTablesBeforeApp(appId);
      return tablePublication.raw([`app ${(spec.app && spec.app.name) || appId}`], () => publishAppComponents(requestClientOf(provision), appId));
    },
    // The page backend's placement of default views: it reads the app, and pushes and publishes it by itself only when it finds a view to pin, so it is handed the request to await
    // right before its first write, and a placement that finds nothing to pin sends nothing and asks for nothing. It pushes the app as the server holds it, not the spec's navigation,
    // so it tells the request what it sends (`write`: whether it pushes, the tables whose Main forms that push adds and the Main-form list it carries), and a backend that
    // tells nothing is taken to add no form. The page backend's own push is limited to the views it pins (host/app-component-scope.js), so it adds no Main form and names no table.
    // The backend publishes the app with its own SDK, outside publishApp, so what that publish answered (`appPublish`, on its answer or its failure) is reported to the app's
    // publication like any other app publish: an accepted one must prove an exact Main-form list again, and a failed one leaves it unproven. A placement that sent no publish
    // reports nothing, and an app with no exact list has nothing the report changes.
    // An app that holds an exact Main-form obligation is not published by the backend's SDK at all: that SDK does not hold the obligation, so it would send the PublishXml this
    // build's SDK withholds. Its publish is handed back (`publishApp`) to appPublication.publishApp, which asks the build's SDK - sending nothing while it withholds - and reports the
    // answer itself, so it is not reported a second time. An app without one is published by the backend exactly as before.
    async placeViews(genpage, appId, options) {
      const guarded = appPublication.holdsExact(appId);
      const stopOf = (published) => (published && published.cause && published.cause.stopsServiceWrites === true ? published.cause : null);
      const report = async (published) => {
        if (published && !guarded) await appPublication.noteAppPublication(appId, { answer: { publish: { kind: published.kind, error: published.cause } } });
      };
      let placed;
      try {
        placed = await genpage.placeInApp(appId, {
          ...options,
          beforeAppWrite: async (write) => publishTablesBeforeApp(appId, { addedTables: () => (write && write.pushes ? appPushTables(write.entityTables, write.mainFormsByTable) : []) }),
          ...(guarded ? { publishApp: () => appPublication.publishApp(appId) } : {}),
        });
      } catch (error) {
        const published = error && error.appPublish;
        await report(published);
        // One that may have been applied is owed, not a view that could not be pinned: the publish phase would send the app's publish again.
        if (published && published.kind === 'failed' && !guarded) tablePublication.placed(`app ${(spec.app && spec.app.name) || appId}`, published.cause);
        throw stopOf(published) || error;
      }
      await report(placed && placed.appPublish);
      // The backend answers a publish that threw as a failed one; one the build stopped on (handed back through publishApp) stops it here.
      const stop = stopOf(placed && placed.appPublish);
      if (stop) throw stop;
      return placed;
    },
  };
  run.appWriters = appWriters;
  // The apps this run made (appWriters.create): "exact" on an app this run created removes nothing it did not just add, so it needs no authority.
  const appsCreatedByThisRun = new Set();

  // The ONE place an app's publication is owed and made (engine/features/app/app-publication-policy.js). Every app publish of the build
  // goes through appPublication.publishApp -> appWriters.publish: the SAME SDK instance that enforces an exact Main-form
  // obligation; `client` is that instance's DataverseClient, for the published-layer proof that settles the obligation.
  // A queued table (a feature's view/form change) is handed to the build's own table publication: owed to phase 8 when
  // phase 8 will publish and has not yet paid (the same rule as publishReconciled), otherwise published at the flush.
  // Handed to phase 8 it stays owed here until phase 8 reports its answer (noteScopePublished, below); `publish` must
  // return the SDK's PublishResult, which the port reads to decide whether the table was published.
  // With nothing queued and no exact list asked for, the port is a pass-through of appWriters.publish and its flush
  // sends nothing, so a build that uses neither makes exactly the requests it made before.
  const appPublication = createAppPublication({
    appWrite: appWriters,
    client: requestClientOf(provision),
    scopes: {
      table: {
        owe: (target) => {
          if (!publishInPhase8 || owed.paid || owed.barrier.blocks(target.id)) return false;
          oweTablePublish(String(target.id).toLowerCase(), target.artifact.type, target.artifact.id, target.reason);
          reconciledTables.add(String(target.id).toLowerCase());
          return true;
        },
        publish: async (target) => {
          const label = target.reasons.join(', ') || `table ${target.id}`;
          const logical = String(target.id).toLowerCase();
          // A routed table is published by the managed publisher; its answer is typed the same way.
          if (isRouted(logical)) {
            owed.barrier.allow(logical, label);
            const failed = (error) => ({ type: target.artifact.type, id: target.artifact.id, shipped: false, publish: { kind: 'failed', error } });
            try {
              const out = await tablePublication.managed([logical], { phase: 'publish', path: label, observed: 'managed-app-publication' });
              if (out.withheld.includes(logical)) return failed({ code: 'publication-withheld', message: `the publish of table ${target.id} is withheld in this run` });
              return { type: target.artifact.type, id: target.artifact.id, shipped: true, publish: { kind: 'submitted' } };
            } catch (err) {
              return failed({ code: (err && err.code) || 'managed-not-settled', message: String((err && err.message) || err) });
            }
          }
          // Withheld (owed.barrier): answered as a failed publish, which keeps it owed; the run reports the table once (below).
          if (!owed.barrier.allow(String(target.id).toLowerCase(), label)) {
            return { type: target.artifact.type, id: target.artifact.id, shipped: false, publish: { kind: 'failed', error: { code: 'publication-withheld', message: `the publish of table ${target.id} is withheld in this run` } } };
          }
          return tablePublication.one(target.artifact.type, target.artifact.id, logical, label, { observed: 'sdk-app-publication' });
        },
      },
    },
  });
  run.appPublication = appPublication;
}

// The halt of an app whose component pin stayed unconfirmed (pinUnconfirmedHalt, above), finished where the steps stop. Only the
// step runner's wrapper (entity-provision.js makeRunner) of that very error is changed: the signal is the error object this attempt's writer
// threw, kept on its own `run`, so no other failure - one that merely shares the code included - is read or touched. The wrapper object itself is
// kept, because the step driver has already put on it what the attempt owes (halt-debts.js settleHaltDebts) and the pages phase what its disposal
// left (keep-primary.js); only the words and the policy the runner gave it by default are replaced: the pin's phase and code, recoverable (a full
// re-run finishes it), never retried by this run (the change set may have committed, so sending it again is no repair), and the run's incomplete
// work, earlier entries included, as the end-of-build halt carries it. `stopsServiceWrites` makes the settlement after the halt send nothing
// (apply-body.js), so no deferred table publish or name column length is written after the build stopped short of the app's publish.
function finishPinHalt(run, err) {
  const signal = run.pinHaltSignal;
  if (!signal || !(err instanceof BuildHalt) || err.cause !== signal) return;
  err.phase = 'app-shell';
  err.code = signal.code;
  err.message = signal.message;
  err.recoverable = true;
  err.retry = RETRY.NEVER;
  err.transient = false;
  // Not enumerable, like owedPublishes: they ride along for the caller, never into a serialized error or the journal.
  Object.defineProperty(err, 'incomplete', { value: run.incomplete, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(err, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
}

module.exports = { setupPublishAndApp, finishPinHalt };
