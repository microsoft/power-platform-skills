'use strict';
// The views phase: undeclared views and charts recovered, views, quick find and the default views' enrichment.
// Moved from host/sdk-build.js unchanged.

const { requireSuccessfulPush } = require('../../features/tables/entity-provision.js');
const { createdViewIds } = require('../../managed/app-components.js');
const { enrichTableDefaultViews, leaveDefaultViews, columnsOfStoppedSaves } = require('../../features/views/default-view-enrich-step.js');
const { typedOutcomesOf } = require('../../contract/typed-outcomes.js');
const { markFreshTable } = require('../../transport/retry-policy.js');
const { columnsMade } = require('../../transport/write-outcome.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { approvalKey } = require('../../contract/declared-reconcile.js');
const { isDeclaredView, declaredViewKey } = require('../../managed/view-reconcile.js');
const { planQuickFind, applyQuickFind } = require('../../features/views/quick-find.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { viewDef, resolveFilterValue, primaryNameOf } = require('../../features/views/view-def.js');
const { defaultViewColumns, enrichesDefaultViews } = require('../../features/views/default-view-enrichment.js');
const { defaultViewStop, resolveViewLabelsOrHalt } = require('./view-defs.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// views or charts: the recovery of undeclared views and charts a stable build changed.
async function recoverUndeclaredViewsAndCharts(callInputs, attemptState) {
  const { opts, provision } = callInputs;
  const { featureCtx, managedStop, stable, managedTables, tablePublication, ensureInSolution } = attemptState;

  // 3z. The store's view and chart attempts whose declaration this spec no longer carries (creates-stable-build.js recoverUndeclared):
  // each is recovered against the expectation it recorded, never planned from this spec, before any view or chart of it is planned.
  // One that proves is committed and its table's owed publish paid here; any other keeps its hold, with a warning.
  {
    const tables = await stable.recoverUndeclared({
      phase: 'views', client: requestClientOf(provision), halt: managedStop, warn: opts.warn, authorizedAdoption: featureCtx.authorizedAdoption,
      ensureMember: (kind, id, table) => ensureInSolution(id, COMPONENT_TYPE[kind], table),
    });
    if (tables.length && managedTables) await tablePublication.managed(tables, { phase: 'views', path: 'recovered change of an undeclared view or chart', observed: 'managed-views-phase' });
  }
}

// The views phase.
async function viewsPhase(callInputs, attemptState) {
  const { spec, provision, concurrency, bound } = callInputs;
  const { runner, result, sayViewLabel, preflightResolved, buildArtifact } = attemptState;

  // 4. Views (independent -> parallel; a sealed engine build's stable creates take one at a time: engine/managed/stable-create-lane.js).
  {
    const labelResolution = await resolveViewLabelsOrHalt(spec, provision, sayViewLabel, preflightResolved);
    // A declared view's filter values resolve through the same labels (a joined filter's on its joined table).
    const resolveValue = (table, attr, value) => resolveFilterValue(spec, table, attr, value, labelResolution);
    const ids = await (bound && attemptState.stable && attemptState.stable.lane ? attemptState.stable.lane.over(runner) : runner).mapLimit(spec.views || [], concurrency, (v) => buildArtifact('view', viewDef(spec, v, labelResolution), isDeclaredView(v)
      ? { declared: true, specView: v, resolveValue, primaryName: primaryNameOf(spec, String(v.entity).toLowerCase()) }
      : { authoredQuery: !!((v.filters || []).length || (v.sort || []).length) }));
    // Key by `entity|name` (matching identityOf.view + the snapshot canonical id). View names are unique
    // only PER ENTITY, so a name-only key lets a same-named view on another entity OVERWRITE this id and
    // cross-wire dashboards / sub-grids / AI-summaries to the wrong entity's view.
    (spec.views || []).forEach((v, i) => { result.created.views[`${v.entity.toLowerCase()}|${v.name}`] = ids[i]; });
    // #845: two declared views may share one name on one table under two keys (views[].key), and the build makes both, but the
    // `entity|name` entry above holds only the last of them. Each other one is listed in `sameNamedViews` as { entity, name, key, id },
    // so the views this run made or reused are all recorded: the app's components and declared pins and the views the default-view
    // enrichment leaves alone read them through createdViewIds (host/app-components.js). A list of fields, not more `entity|name|key`
    // entries: a view may itself be named `Twin|v1`, and a joined key would take its entry. The `entity|name` entries are exactly as
    // before, so a lookup by name (a dashboard tile, a sub-grid, the per-table publish, the snapshot index) is unchanged, and a spec
    // without same-named declared views records exactly what it did (no `sameNamedViews`).
    const sameNamed = [];
    (spec.views || []).forEach((v, i) => {
      const entity = v.entity.toLowerCase();
      if (ids[i] && isDeclaredView(v) && result.created.views[`${entity}|${v.name}`] !== ids[i]) sameNamed.push({ entity, name: v.name, key: declaredViewKey(v), id: ids[i] });
    });
    if (sameNamed.length) result.created.sameNamedViews = sameNamed;
  }
}

// The views phase: Quick Find.
async function quickFindPhase(callInputs, attemptState) {
  const { spec, provision } = callInputs;
  const { runner, featureCtx, resetUnsettledCopy, refuseUnsentCopy, settleFeatureResult, commitSettledPublishes, planFresh, throwFreshLag } = attemptState;

  // 4a. Quick Find (entities[].quickFind, engine/features/views/quick-find.js): the columns the search box matches on are the table's Quick Find
  // view's find columns. A spec without quickFind sends nothing here.
  {
    for (const e of spec.entities || []) {
      if (!e || !e.quickFind) continue;
      const name = e.schemaName.toLowerCase();
      await runner.run('views', `Quick Find for ${name}`, async () => {
        const planArgs = { entity: name, quickFind: e.quickFind, sdk: provision };
        const planQf = () => planFresh(name, () => planQuickFind(planArgs, featureCtx));
        const firstPlan = await planQf();
        const plan = await refuseUnsentCopy('view', 'Quick Find view', approvalKey('quickfind', name), firstPlan.viewId, firstPlan, planQf);
        const r = await applyQuickFind(plan, { sdk: provision }, featureCtx);
        throwFreshLag(name, r);
        settleFeatureResult('views', `Quick Find on ${name}`, r);
        await resetUnsettledCopy('view', plan.viewId, plan, r);
        await commitSettledPublishes();
      });
    }
  }
}

// The views phase: the default views' enrichment.
async function defaultViewEnrichmentPhase(callInputs, attemptState) {
  const { spec, provision, opts } = callInputs;
  const { createdTables, owed, runner, result, tablePublication, isRouted, deferDefaultViewPublish, recordOwed, saveConflicts: conflicts } = attemptState;
  {
    const authorViewIds = createdViewIds(result.created);
    for (const e of spec.entities || []) {
      const logical = e.schemaName.toLowerCase();
      if (!enrichesDefaultViews(spec, e)) {
        if (conflicts.waitingViews(logical).length) await leaveDefaultViews(provision, logical, defaultViewColumns(spec, e), conflicts);
        continue;
      }
      const cols = defaultViewColumns(spec, e);
      const createdHere = createdTables.has(logical);
      // A table that was there before this run: only what the last build cannot have given its views is asked for (features/views/default-view-additions.js), and an unchanged spec asks nothing. Where an
      // edit waits for one of them, or a hold of one was let go (default-view-release.js), its views are looked at all the same: that save may still have to be published.
      const additions = createdHere ? null : require('../../features/views/default-view-additions.js');
      const last = opts.baselineSpec && opts.baselineSpec.defaultViews;
      if (additions && !additions.newColumns(last, logical, cols).length && !conflicts.waitingViews(logical).length) {
        runner.skip('views', `default views of ${logical} (nothing new in the App Spec for them)`);
        continue;
      }
      const holds = typedOutcomesOf(provision) ? callInputs.ports.stores.defaultViewHolds.defaultViewHolds({ workspaceDir: callInputs.ports.leases.workspaceOf(callInputs.opts), environment: callInputs.opts.env, apply: callInputs.apply }) : null;
      const plan = async () => {
        const found = await additions.defaultViewAdditions(requestClientOf(provision), { logical, cols, last, except: authorViewIds, unsaved: (id) => [...conflicts.unsavedColumns(id), ...(holds && holds.owed ? holds.owed(logical, id) : [])], stopped: async (ids) => (holds && holds.knows && holds.knows(logical) ? [] : columnsOfStoppedSaves(provision, ids)), made: (column) => columnsMade(createdTables).has(`${logical}|${column}`),
          reused: e.existing === true ? () => familiesOf(provision).discovery.findArtifact('app', { uniqueName: appUniqueName(spec) }) : null });
        if (found.left.length && typeof opts.warn === 'function') opts.warn(additions.leftWords(logical, found.left));
        const fresh = additions.newColumns(last, logical, cols);
        if (found.unknown && fresh.length && typeof opts.warn === 'function') opts.warn(additions.unknownWords(logical, fresh));
        return found;
      };
      // Only a table this BUILD created - by an acknowledged create, in this attempt or an earlier one of the same invocation (`createdTables`); a table found, or found after a create whose answer was lost, is not - is
      // marked: a view saved moments after the table was created can be refused because the server that validates it does not have the table yet, which a run again rides out (retry-policy.js, markFreshTable). For
      // any other table the same answer is a real refusal. The SDK's stops before a default view are the build's own (defaultViewStop, above): measured live, the
      // lag also reaches the READ of the view, whose copy then names no table, and the SDK keeps that copy from being edited or sent
      // and replaces it on the next fetch - a resend of such a copy would be refused however long the build waited.
      const marked = (err) => { const stopped = defaultViewStop(err, logical); return createdHere ? markFreshTable(stopped, logical) : stopped; };
      // The SDK call, how its answer is read and who publishes it: engine/features/views/default-view-enrich-step.js (typed SDK: always deferred and inspected).
      await runner.run('views', `enrich default views for ${logical}`, () => enrichTableDefaultViews(provision, logical, cols, {
        conflicts, warn: opts.warn, ...(createdHere ? {} : { plan }), authorViewIds, barrier: owed.barrier, defer: deferDefaultViewPublish, recordOwed, marked, requireSuccessfulPush, typed: typedOutcomesOf(provision), holds, publishOne: (type, id, label) => tablePublication.one(type, id, logical, label, { observed: 'sdk-views-phase' }),
        managed: isRouted(logical) ? () => tablePublication.managed([logical], { phase: 'views', path: `default views of ${logical}`, observed: 'managed-views-phase' }) : null,
      }));
    }
    conflicts.areDone('view');
    if (owed.heldBack.size) await tablePublication.sendHeldBack();
  }
}

module.exports = { defaultViewEnrichmentPhase, quickFindPhase, recoverUndeclaredViewsAndCharts, viewsPhase };
