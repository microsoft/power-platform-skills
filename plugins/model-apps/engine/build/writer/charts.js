'use strict';
// The charts phase. Moved from host/sdk-build.js unchanged.

// From the engine half directly: host/entity-provision.js re-exports it unchanged.
const { requireSuccessfulPush } = require('../../features/tables/entity-provision.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { savedArtifacts, readingSaved, madeByDataModel } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../managed/named-artifacts.js'));
const { approvalKey } = require('../../contract/declared-reconcile.js');
const { isDeclaredChart, declaredChartKey, planChartReconcile, applyChartReconcile } = require('../../managed/chart-reconcile.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { chartDef } = require('./view-defs.js');
const { causeChain, outcomeLeftOpen } = require('../../transport/write-outcome.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// Whether the service answered that it did not take the write: a 4xx that leaves nothing open. 408, 425 and 429 can follow an earlier send.
const refusedWrite = (err) => {
  const chain = causeChain(err);
  return !chain.some(outcomeLeftOpen) && chain.some((e) => e.statusCode >= 400 && e.statusCode < 500 && ![408, 425, 429].includes(e.statusCode));
};

// The charts phase.
async function chartsPhase(callInputs, attemptState) {
  const { spec, opts, provision, concurrency, bound, publish } = callInputs;
  const { sol, runner, result, featureCtx, resetUnsettledCopy, refuseUnsentCopy, warnUnadopted, managedStop, stable, stableCtx, settleStableResult, planStable, ensureInSolution, commitSettledPublishes, noteSaved, noteDescribed, readFresh, planFresh, throwFreshLag, chartsToPublish } = attemptState;
  {
    const charts = spec.charts || [];
    const savedIds = () => savedArtifacts(callInputs, { app: appUniqueName(spec), solution: sol.uniqueName });
    const ids = await (bound && stable && stable.lane ? stable.lane.over(runner) : runner).mapLimit(charts, concurrency, async (c) => {
      const def = chartDef(spec, c);
      if (isDeclaredChart(c)) {
        return runner.run('charts', `chart "${def.name}"`, async () => {
          const planArgs = { chart: c, sdk: provision, chartArtifact: def };
          const stableKey = declaredChartKey(c);
          const planChart = () => planStable(stableKey, () => planFresh(def.entityLogicalName, () => planChartReconcile(planArgs, stableCtx)));
          if (stable && stable.settle && stable.protects('chart', stableKey)) {
            // As for a declared view: one managed group, membership before the commit.
            const out = await stable.settle({
              kind: 'chart', key: stableKey, phase: 'charts', label: `chart ${stableKey}`, halt: managedStop, client: requestClientOf(provision),
              sendObserver: opts.sendObserver || null, authorizedAdoption: featureCtx.authorizedAdoption,
              planOnce: async () => {
                const first = await planChart();
                return refuseUnsentCopy('chart', 'chart', approvalKey('chart', first.key), first.chartId, first, planChart);
              },
              applyPlan: (p, creates) => applyChartReconcile(p, { sdk: provision }, creates ? { ...stableCtx, creates } : stableCtx),
              onUnsettled: (p, res) => resetUnsettledCopy('chart', p.chartId, p, res),
              ensureMember: (id, createdNow, membership) => (membership ? (createdNow ? membership.addSolutionComponent({ componentId: id, componentType: COMPONENT_TYPE.chart, solutionUniqueName: sol.uniqueName }) : ensureSolutionComponent(membership, attemptState.solutionMembers, { componentId: id, componentType: COMPONENT_TYPE.chart, solutionUniqueName: sol.uniqueName }, { table: def.entityLogicalName })) : createdNow // as for a view: a handed sender carries the add
                ? provision.addSolutionComponent({ componentId: id, componentType: COMPONENT_TYPE.chart, solutionUniqueName: sol.uniqueName })
                : ensureInSolution(id, COMPONENT_TYPE.chart, def.entityLogicalName)),
            });
            throwFreshLag(def.entityLogicalName, out.r);
            const { ok } = settleStableResult('charts', `chart ${out.plan.key}`, out.r);
            if (!out.managed) await resetUnsettledCopy('chart', out.plan.chartId, out.plan, out.r);
            if (!ok) return null;
            if (!out.managed) warnUnadopted('chart', out.plan.chartId, out.plan, out.r);
            const made = out.r.saved.find((s) => s.created);
            if (made) noteSaved(def.entityLogicalName, `chart ${def.name}`);
            await commitSettledPublishes({ charts: chartsToPublish });
            return made ? made.id : out.plan.chartId;
          }
          const firstPlan = await planChart();
          const plan = await refuseUnsentCopy('chart', 'chart', approvalKey('chart', firstPlan.key), firstPlan.chartId, firstPlan, planChart);
          const r = await applyChartReconcile(plan, { sdk: provision }, stableCtx);
          throwFreshLag(def.entityLogicalName, r);
          const { ok } = settleStableResult('charts', `chart ${plan.key}`, r);
          await resetUnsettledCopy('chart', plan.chartId, plan, r);
          const created = r.saved.find((s) => s.created);
          // As for a declared view: a created row joins the solution even when the result is not clean.
          if (created) await provision.addSolutionComponent({ componentId: created.id, componentType: COMPONENT_TYPE.chart, solutionUniqueName: sol.uniqueName });
          if (!ok) return null;
          if (created) noteSaved(def.entityLogicalName, `chart ${def.name}`);
          await commitSettledPublishes({ charts: chartsToPublish });
          return created ? created.id : plan.chartId;
        });
      }
      // Read through readFresh: this lookup runs outside runner.run, so its failure reaches the build's retry check as it is.
      let existingId = await readFresh(def.entityLogicalName, () => familiesOf(provision).discovery.findArtifact('chart', { name: def.name, entity: def.entityLogicalName }));
      // Not found by its name: the chart an earlier run of this build created there and no publish made visible, by the id it recorded. A
      // table this run made holds nothing an earlier run saved.
      const recorded = !existingId && !madeByDataModel(attemptState.dataModel, def.entityLogicalName) ? savedIds().find('chart', def) : null;
      if (recorded) existingId = await recorded;
      const unpublished = Boolean(recorded && existingId);
      const maker = readingSaved(provision, 'chart', existingId, unpublished);
      if (existingId) {
        // The chart DEFINITION is still not reconciled - but its description is (#496), because a
        // description is the one thing an AI agent inspecting this app later reads, and it reached
        // Dataverse only on create.
        //
        // Written with a direct column PATCH rather than fetch -> updateElement -> pushArtifact,
        // which is what views use. The difference is deliberate: `reconcileView` already pushes an
        // existing view (for columns), so that round trip is proven in production, whereas the chart
        // phase has NEVER pushed an existing chart. A push regenerates `datadescription` and
        // `presentationdescription` from the deserialized model, so it would newly expose every
        // maker-customized chart to a serialize round trip - the same class of risk as #478. A
        // single-column PATCH cannot disturb the chart definition at all.
        //
        // Same two guards as views: only when the spec EXPLICITLY sets a description (chartDef emits
        // `|| ''`, and writing that would blank a maker's text), and only when it DIFFERS.
        const wantDescription = typeof def.description === 'string' ? def.description.trim() : '';
        let reconciled = false;
        let owed = unpublished || (publish && savedIds().owesDescription('chart', def, existingId));
        let takeBack = null;
        if (wantDescription && typeof provision.updateRecord === 'function') {
          try {
            // Read through the SDK's artifact surface, NOT `queryRecords`. Measured live: a chart
            // description PATCH lands on the UNPUBLISHED layer, while a plain/filtered GET returns
            // the PUBLISHED row. Reading the published value would compare across layers - the guard
            // would see a difference on every rebuild and re-issue the identical PATCH forever, which
            // is non-convergence, not a blank. `chartApi.get` uses
            // `Microsoft.Dynamics.CRM.RetrieveUnpublished()`, which is exactly the layer the PATCH
            // writes to. Verified on a live org:
            //   PATCH description -> plain GET: old value | RetrieveUnpublished(): new value
            // fetchArtifact only READS (it populates the local workspace); the chart is still never
            // pushed, so its definition is not exposed to a serialize round trip.
            await familiesOf(maker).session.fetchArtifact('chart', existingId);
            const current = await familiesOf(maker).session.getArtifact('chart', existingId) || {};
            if (String(current.description || '') !== wantDescription) {
              takeBack = savedIds().note('chart', def, existingId, 'description');
              await provision.updateRecord('savedqueryvisualization', existingId, { description: wantDescription });
              reconciled = true;
              // The PATCH writes the UNPUBLISHED layer, so the entity must be published for the new
              // text to be served. Safe to queue only here: the fetch above has put the chart in the
              // workspace, which publishArtifact requires.
              chartsToPublish.set(String(def.entityLogicalName || '').toLowerCase(), existingId);
              noteSaved(def.entityLogicalName, `chart ${def.name}`);
              noteDescribed(def.entityLogicalName, def.name);
            }
          } catch (err) {
            // A write the service clearly refused saved nothing, so it owes no publish: only what an earlier run left still does. One whose
            // outcome is open may be saved.
            if (takeBack && refusedWrite(err)) takeBack(); else if (takeBack) owed = true;
            // Best-effort - a description is an inspection aid and must not fail a build. But it must
            // not be SILENT either: the skip line below says "chart edits aren't applied on rebuild",
            // so an operator whose write was rejected would read that as expected and never look.
            // Silence here would recreate the exact non-convergence #496 exists to remove, one layer
            // down.
            if (typeof opts.warn === 'function') {
              opts.warn(`chart "${def.name}": could not reconcile its description (${(err && err.message) || err}); the deployed chart keeps its previous description.`);
            }
          }
        }
        // A chart an earlier run saved whose table's publish never came - its create, or a description it wrote - still owes that publish,
        // though nothing about it changed now; the fetch puts it in the workspace, as publishArtifact requires.
        if (publish && !reconciled && owed) {
          await familiesOf(maker).session.fetchArtifact('chart', existingId);
          chartsToPublish.set(String(def.entityLogicalName || '').toLowerCase(), existingId);
          noteSaved(def.entityLogicalName, `chart ${def.name}`);
        }
        // The label reports what actually happened, so "description written" and "nothing to do" are
        // not the same line.
        runner.skip('charts', `chart "${def.name}" (exists \u2014 ${reconciled ? 'description reconciled; other ' : ''}chart edits aren't applied on rebuild; recreate to change)`);
        // An existing chart the spec claims is still a component of this solution - otherwise it is
        // absent from the exported solution. (It was always visible to TEARDOWN, which resolves
        // charts by name from `spec.charts` rather than by solution membership.) Previously this
        // branch returned without adding it; the create path below and reconcileView both add theirs.
        try {
          await ensureInSolution(existingId, COMPONENT_TYPE.chart, def.entityLogicalName);
        } catch { /* already a component, or not ours to add - never fail a build over it */ }
        return existingId;
      }
      return runner.run('charts', `chart "${def.name}"`, async () => {
        const art = await provision.createArtifact('chart', def);
        savedIds().note('chart', def, art.id);
        const pushed = requireSuccessfulPush(await provision.pushArtifact('chart', art.id), `chart ${def.name}`, opts.warn);
        await provision.addSolutionComponent({ componentId: pushed.id, componentType: COMPONENT_TYPE.chart, solutionUniqueName: sol.uniqueName });
        // Created here, so it IS workspace-resident and publishable.
        chartsToPublish.set(String(def.entityLogicalName || '').toLowerCase(), pushed.id);
        noteSaved(def.entityLogicalName, `chart ${def.name}`);
        return pushed.id;
      });
    });
    charts.forEach((c, i) => { result.created.charts[`${String(c.entity).toLowerCase()}|${c.name}`] = ids[i]; });
  }
}

module.exports = { chartsPhase };
