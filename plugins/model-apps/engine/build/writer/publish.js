'use strict';
// The publish phase. Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { formIdentityKey } = require('../../contract/app-spec.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { savedArtifacts } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../managed/named-artifacts.js'));
const { isDeclaredChart } = require('../../managed/chart-reconcile.js');
const { noteAppPublishLock } = require('../../features/app/app-publication-policy.js');
const { lockRefusalText } = require('../../transport/retry-policy.js');

// The publish phase.
async function publishPhase(callInputs, attemptState) {
  const { spec, publish } = callInputs;
  const { sol } = attemptState;
  const { owed, runner, result, managedTables, tablePublication, publishTablesBeforeApp, appPublication, markIncomplete, savedOnTable, viewAsksForTable, chartsToPublish } = attemptState;

  // 8. Publish (opt-in). Publish ONE artifact per entity (covers that entity's customizations)
  //    + the app - far fewer PublishXml round-trips than publishing every artifact. Every reconcile
  //    publish deferred to this phase (`publishInPhase8`) names its table in `owed.tables`, read below.
  {
    await runner.run('publish', 'publish customizations', async () => {
      const seen = new Set(owed.barrier.blockedTables());
      // Routed tables: what the plain path asked for, and every table a committed group still owes, are published by the managed publisher before the app; none of them is in the envelope below.
      // A declared view this run proved unchanged is no reason to ask for its table (viewAsksForTable): its store debt, if it has one, is in owedTables. With an app to publish, the request
      // before it (below) sends this ask with its own, once, as its last step before the app: nothing written in between goes unpublished, and a table both ask for is sent once. Without one, here.
      let managedOut = { published: [], withheld: [] }, coalesced = null;
      if (managedTables) {
        const ask = [...owed.barrier.routedWanted(), ...managedTables.owedTables()];
        for (const k of owed.barrier.routedTables()) {
          if (seen.has(k)) continue;
          seen.add(k);
          const asked = (spec.forms || []).some((f) => f.entity.toLowerCase() === k) || (spec.views || []).some((v) => v.entity.toLowerCase() === k && viewAsksForTable(v)) || chartsToPublish.has(k) || owed.tables.has(k);
          if (asked) ask.push(k);
        }
        if (result.created.app) coalesced = { tables: ask, taken: false, out: null }; else managedOut = await tablePublication.managed(ask, { phase: 'publish', path: 'publish customizations', observed: 'managed-publish-phase' });
      }
      const perEntity = []; // [type, id, names?] - first artifact found per entity
      // The table's target carries the names of what its one publish ships: what was deferred onto it (its reconciled views
      // and forms, its enriched default views - oweTablePublish), then what this run created or wrote there (savedOnTable,
      // sorted because artifacts are created concurrently), each name once. A failure of THIS publish then says which saved
      // changes are not live - a first build's included - instead of naming only the artifact that carries the request.
      const tableOfTarget = new Map(); // a phase-8 target array -> its table's logical name
      const forTable = (k, [type, id]) => {
        const names = [...new Set([...((owed.tables.get(k) || [])[2] || []), ...[...(savedOnTable.get(k) || [])].sort()])];
        const target = names.length ? [type, id, names] : [type, id];
        tableOfTarget.set(target, k);
        return target;
      };
      for (const f of spec.forms || []) {
        const k = f.entity.toLowerCase();
        // Prefer the entity's Main form (what `created.forms` holds), but fall back to THIS form's
        // own id. A `securityRoles` assignment lands on the UNPUBLISHED layer - live-measured: the
        // published row still read `<Everyone />` until PublishXml ran - so an entity whose only
        // annotated form is, say, a QuickCreate would otherwise never be published and the
        // restriction would silently not take effect. Publishing is per-ENTITY, so any one of its
        // forms covers the rest.
        const id = result.created.forms[k] || result.created.formIds[formIdentityKey(f)];
        if (id && !seen.has(k)) { seen.add(k); perEntity.push(forTable(k, ['form', id])); }
      }
      for (const v of spec.views || []) { const k = v.entity.toLowerCase(); const vid = result.created.views[`${k}|${v.name}`]; if (vid && !seen.has(k)) { seen.add(k); perEntity.push(forTable(k, ['view', vid])); } }
      // Charts too - but ONLY the ones this run created or fetched. `publishArtifact` requires the
      // artifact to be workspace-resident (readRaw -> readLocal throws ArtifactNotFoundError rather
      // than lazily fetching), and `findArtifact` does not populate the workspace. Deriving the id
      // from `result.created.charts` would therefore hand publish an id it cannot resolve for an
      // existing chart with no description to reconcile, and the throw escapes publishArtifact and
      // halts the phase. `chartsToPublish` is populated at exactly the two points that put a chart in
      // the workspace, and keyed by entity because publishing is per-entity.
      for (const [k, cid] of chartsToPublish) { if (cid && !seen.has(k)) { seen.add(k); perEntity.push(forTable(k, ['chart', cid])); } }
      // Tables whose publish was deferred to this phase - the enriched default views (4b) and the existing
      // views and forms the reconcile paths touched - when nothing above names them.
      for (const [k, target] of owed.tables) { if (!seen.has(k)) { seen.add(k); perEntity.push(forTable(k, target)); } }
      const appTarget = result.created.app ? ['app', result.created.app, `app ${(spec.app && spec.app.name) || result.created.app}`] : null;
      // The app is published in the same envelope as the tables the build has artifacts of, so it is not ahead of them. It also ships the forms of tables the build did not touch, which the
      // request before the app publishes - and a run can reach this phase without the app step having made it (a run that does not write the app but publishes it): a publish alone adds no form.
      // An app that holds, or whose write adds, a form of a table whose publish is withheld (owed.barrier) is not published: it is
      // reported as incomplete and the phase publishes the rest without it (and, when the check stopped it before the coalesced ask was handed on, that ask on its own).
      let appWithheld = false;
      if (appTarget) {
        try {
          await publishTablesBeforeApp(result.created.app, coalesced ? { publishPhaseAsk: coalesced } : undefined); if (coalesced) managedOut = coalesced.out;
        } catch (err) {
          if (!(err && err.code === 'publication-withheld') || (coalesced && coalesced.taken && !coalesced.out)) throw err;
          appWithheld = true; markIncomplete({ phase: 'publish', code: err.code, message: err.message });
          if (coalesced) managedOut = coalesced.out || await tablePublication.managed(coalesced.tables, { phase: 'publish', path: 'publish customizations', observed: 'managed-publish-phase' });
        }
      }
      // A throw may come after the app's PublishXml reached the server (a lost answer): the app's exact proof is void.
      // A throw from a table publish before the app's was sent un-proves it too - conservative: the re-run proves it again.
      // commandStates: each table this publish proved published, by a request that named it, is told to the observer (createTablePublication).
      const publishedTargets = await tablePublication.sdk(perEntity, appWithheld ? null : appTarget, { tableOf: (target) => tableOfTarget.get(target) || null, observed: 'sdk-publish-phase' }).catch(async (error) => {
        if (appTarget && !appWithheld) await appPublication.noteAppPublication(result.created.app, { error });
        throw error;
      });
      attemptState.appPublishedByPublishPhase = publishedTargets.appPublished;
      // A refused app publish (warned above; the build goes on) leaves the old copy served, so verify must not take a published nav
      // icon as one this build kept (verify-spec.js keptByBuild). On `skipped`, verify's `environmentSkipped`; not enumerable, not printed.
      const appAnswer = publishedTargets.appResult;
      if (appAnswer && appAnswer.publish && appAnswer.publish.kind === 'failed') Object.defineProperty(result.skipped, 'appPublishRefused', { value: true, enumerable: false, configurable: true });
      // One the customization lock refused also leaves the build incomplete (end of the build): it is not sent again, since a lock's 429 is not proven unsent
      // (engine/transport/http-client.js), and the runtime serves the old copy. Every app publish is read so (app-shell, pages, ai-features); only one the service took clears it.
      noteAppPublishLock(result.skipped, appAnswer);
      // publishTargets answers { appPublished, appResult, failed: [{ target, error }] }, `target` being the same array forTable made, listed only when the table's publish (and its one retry) was
      // refused. Every table the port deferred is in perEntity (oweTablePublish put it in owed.tables), so a deferred one not in `failed` was published; any other one the lock refused is incomplete, as the app is.
      const refusedTables = new Map(publishedTargets.failed.map(({ target, error }) => [tableOfTarget.get(target), error])); const deferredTables = appPublication.deferred('table');
      for (const [logical, error] of refusedTables) if (logical && !deferredTables.includes(logical) && lockRefusalText(error)) markIncomplete({ phase: 'publish', code: 'TABLE_PUBLISH_LOCKED', message: `table ${logical}: its publish was refused${lockRefusalText(error)}; the change is saved and the runtime still serves the previously published copy; re-run the build to publish it` });
      for (const logical of deferredTables) {
        // A table whose publish is withheld (owed.barrier) was left out of perEntity: it was not published.
        const withheld = owed.barrier.blocks(logical) || managedOut.withheld.includes(logical) ? { code: 'publication-withheld', message: `the publish of table ${logical} is withheld in this run` } : null;
        appPublication.noteScopePublished('table', logical, withheld ? { error: withheld } : refusedTables.has(logical) ? { error: refusedTables.get(logical) } : {});
      }
      // A chart's description this publish made live is owed no more (named-artifacts.js): by an answer that proves its table published, never by the lack of a refusal.
      const provedTables = new Set([...publishedTargets.publishedTargets.map((target) => tableOfTarget.get(target)), ...managedOut.published]);
      for (const c of spec.charts || []) {
        const k = String(c.entity).toLowerCase();
        if (chartsToPublish.has(k) && !isDeclaredChart(c) && provedTables.has(k)) savedArtifacts(callInputs, { app: appUniqueName(spec), solution: sol.uniqueName }).described('chart', { name: c.name, entityLogicalName: k });
      }
      // Every answer, not only a confirmed one: a failed-by-value publish (e.g. CONNECTION_ERROR after the server ran it)
      // un-proves an exact app; only a WITHHELD / CONFLICT refusal keeps its proof (features/app/app-publication-policy.js).
      if (appTarget && !appWithheld) await appPublication.noteAppPublication(result.created.app, { answer: publishedTargets.appResult });
    });
    // Paid. A target that failed to publish was reported above, and the build is idempotent, so its
    // re-run publishes it; a halt from here on owes nothing more, nor does an earlier attempt's.
    owed.paid = true;
    owed.tables.clear();
  }
}

module.exports = { publishPhase };
