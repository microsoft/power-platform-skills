'use strict';
// The dashboards phase and a dashboard's tiles. Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { dashboardNameKey, normalizeLanguageCode } = require('../../contract/app-spec.js');
const { requireSuccessfulPush, localizedLabelLcidsInSpec } = require('../../features/tables/entity-provision.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { recoverRecordedDashboard } = require('../../features/dashboards/dashboard-plain-publication.js');
const { refusal } = require('../../transport/retry-policy.js');
const { declaredScope, publisherOf } = require('../../features/dashboards/dashboard-recovery-workspace.js');
const { dashboardKey: declaredDashboardKey, owesInAnotherLanguage } = require('../../features/dashboards/dashboard-reconcile.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { dashboardsInSolution, findDashboardsByName, findOwnDashboards, findPinnedDashboard, recordedElsewhere, unknownNavigationDashboards, withRecorded } = require('../../features/dashboards/dashboard-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { isDeclaredDashboardOn, storeIncarnations } = require('./common.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
// Whether another language can be in play beside the one the build writes: only then can an earlier build have refused a dashboard over a caption
// the service added in another language (dashboard-plain-publication.js `otherLanguages`, asked only for an entry it refused or that was kept).
// It is when the build writes another one than 1033, or the spec states a label in one. An English build cannot tell from its spec (the base
// language may be German, or a reader's may), so it asks which are installed, once; unread, what was decided about the entry stands.
function otherLanguagesIn(spec, opts) {
  const named = () => [normalizeLanguageCode(opts.preResolvedLanguageCode || opts.languageCode || spec.languageCode), ...localizedLabelLcidsInSpec(spec).map(({ lcid }) => lcid)];
  let installed = null;
  const several = async () => {
    try { return new Set(await opts.provisionedLanguages()).size > 1; } catch { return false; }
  };
  return () => named().some((lcid) => lcid && Number(lcid) !== 1033) || (installed = installed || several());
}

// Dashboard tile control class ids (DashboardAdapter TILE_CLASS_ID). chart and list share the grid
// control id; ChartGridMode (Chart vs Grid) disambiguates them.
const TILE_CLASS_ID = {
  chart: 'E7A81278-8635-4D9E-8D4D-59480B391C5B',
  list: 'E7A81278-8635-4D9E-8D4D-59480B391C5B',
  iframe: 'FD2A7985-3187-444E-908D-6624B21F69C0',
  webresource: '9FDF5F91-88B1-47F4-AD53-C11EFC01A01D',
};

// Map a dashboard tile (App Spec) to the SDK's AddDashboardTileOptions. chart/list tiles resolve
// the underlying view (savedqueryid) - and the chart its visualization id - from what the build
// already created; the target entity is derived from the referenced view. iframe/webresource tiles
// carry a url / web-resource name.
//
// Views AND charts are keyed `entity|name`, and a tile resolves both on its OWN target entity. A chart
// keyed by name alone let two same-named charts on different tables collide, so a tile took whichever
// was built last - one table's view with another table's chart, which the platform accepts and
// publishes (live-measured). Validation guarantees the named chart exists on the tile's table.
function dashboardTileOpts(spec, tile, result) {
  const viewEntity = (name) => { const v = (spec.views || []).find((x) => x.name === name); return v && v.entity.toLowerCase(); };
  const span = (o) => { if (tile.colspan) o.colspan = tile.colspan; if (tile.rowspan) o.rowspan = tile.rowspan; return o; };
  // ID passthrough (round-tripped dashboards): a tile may carry the deployed view/chart ids + entity
  // directly, so it binds to the EXISTING views/charts without re-declaring them in views[]/charts[].
  const targetEntity = tile.entity ? tile.entity.toLowerCase() : viewEntity(tile.view);
  if (tile.type === 'chart') {
    return span({ type: 'chart', name: tile.name || tile.chart, targetEntity,
      viewId: tile.viewId || result.created.views[`${targetEntity}|${tile.view}`], visualizationId: tile.visualizationId || result.created.charts[`${targetEntity}|${tile.chart}`] });
  }
  if (tile.type === 'list') {
    return span({ type: 'list', name: tile.name || tile.view, targetEntity, viewId: tile.viewId || result.created.views[`${targetEntity}|${tile.view}`] });
  }
  if (tile.type === 'iframe') return span({ type: 'iframe', name: tile.name, url: tile.url });
  return span({ type: 'webresource', name: tile.name, webResourceName: tile.webResource });
}

// Map a resolved dashboard tile (dashboardTileOpts output) to a canonical DashboardComponent for
// addElement('dashboard', id, '/components', ...). The adapter mints the cell/control ids and lays the
// tiles out in the first section: a grid two columns wide, filled in tile order from left to right,
// where a tile too wide for what is left of a row starts the next one and a `colspan` wider than the
// grid is narrowed to it (measured on the bundled SDK; `dashboard-roundtrip.test.js` pins it). The
// caller supplies the classId (chart/list share the grid control id - ChartGridMode disambiguates),
// the `<parameters>` map, and the size. Param keys match the Dataverse control XML; note that a chart
// tile keys its visualization as `VisualizationId`, NOT `ChartId` - see the comment on that line,
// and `lcid-real-bundle.test.js`, which pushes this exact payload through the real bundle.
//
// A tile's height is its rowspan, in rows of the dashboard grid, and the app draws a one-row tile as
// its title bar alone: no chart, no list. The platform's own dashboards give chart and list tiles 9 to
// 24 rows, most often 12, so a tile the spec does not size gets that common height. The default used
// to be 1, which rendered every tile of a generated dashboard as a bare title bar. The width stays 1
// column, so two unsized tiles share a row. An authored `rowspan` or `colspan` wins, a `rowspan` of 1
// included. Only a dashboard the build CREATES gets this: an existing one is reused as it is.
const DEFAULT_TILE_ROWSPAN = 12;
function dashboardComponent(t, index) {
  const parameters = {};
  if (t.type === 'chart') {
    // `VisualizationId`, NOT `ChartId`. The platform validates dashboard FormXML against a schema
    // that enumerates the legal children of `<parameters>`, and `ChartId` is not one of them:
    //   The element 'parameters' has invalid child element 'ChartId'. List of possible elements
    //   expected: 'ViewId, IsUserView, ... VisualizationId, ...'
    // A chart tile therefore failed the whole dashboards phase with a 400. Caught by a live build;
    // the mock-based test had asserted the wrong name, so the suite agreed with the bug.
    // `download-model-app.js` already reads `VisualizationId`, so this also makes a dashboard
    // round-trip through download -> rebuild instead of losing its chart binding.
    parameters.TargetEntityType = t.targetEntity; parameters.ViewId = t.viewId;
    parameters.VisualizationId = t.visualizationId; parameters.ChartGridMode = 'Chart';
  } else if (t.type === 'list') {
    parameters.TargetEntityType = t.targetEntity; parameters.ViewId = t.viewId;
    parameters.IsUserView = 'false'; parameters.ChartGridMode = 'Grid'; parameters.RecordsPerPage = '10';
  } else if (t.type === 'iframe') {
    parameters.Url = t.url;
  } else {
    parameters.WebResourceName = t.webResourceName;
  }
  return {
    type: t.type, name: t.name || '', classId: TILE_CLASS_ID[t.type] || TILE_CLASS_ID.webresource,
    position: { tabIndex: 0, columnIndex: 0, sectionIndex: 0, rowIndex: index, cellIndex: 0 },
    colspan: t.colspan || 1, rowspan: t.rowspan || DEFAULT_TILE_ROWSPAN, parameters,
  };
}

// The dashboards phase.
async function dashboardsPhase(callInputs, attemptState) {
  const { spec, opts, provision, defaults: { dashboardSettlement: { openPlainDashboardPublication, withDashboardWorkspaceScope, boundCoordinator, settleDeclaredDashboard, publishDeclaredDashboard }, managedContract } } = callInputs;
  // The workspace, the build lease and the dashboard creation records come from the writer's ports; the dashboard settlements and the managed contract from its defaults (engine/ports/writer.js).
  const { leases, stores } = callInputs.ports;
  const { sol, owed, runner, result, featureCtx, bindingGroups, managedStop, ensureInSolution, markIncomplete, publication, tablePublication } = attemptState;

  // 6c. Dashboards. createArtifact('dashboard') seeds a dashboard; each chart/list/iframe/webresource
  //     tile is added as a canonical component via addElement('/components') (referencing the
  //     views/charts already built), then push + add to the solution (systemform, component type 60).
  //     Global (no entity); placement in the app sitemap is manual for now.
  {
    // The dashboards an earlier run of this build created and did not see join the solution (host/dashboard-creation-records.js), read at first use. One
    // per run of the phases, so the build's own re-run of a halt reads what the attempt before it recorded. Bound to this app and solution as the spec
    // names them: a new app has no id yet, and its unique name is the spec's.
    const creations = stores.dashboardCreations.openDashboardCreations({ workspaceDir: opts.workspaceDir, environment: opts.env, appUniqueName: spec.app ? appUniqueName(spec) : '', solutionUniqueName: sol && sol.uniqueName, warn: opts.warn });
    // The create, publication and solution add of the plain dashboards this build creates, licensed only by the record entry its create pin writes
    // and reads back before the create leaves, under the build lease (host/dashboard-plain-publication.js, host/dashboard-create-journal.js).
    const plainPub = openPlainDashboardPublication({ workspaceDir: leases.workspaceOf(opts), environment: opts.env, appUniqueName: spec.app ? appUniqueName(spec) : '', solutionUniqueName: sol && sol.uniqueName, barrier: owed.barrier, dataverse: requestClientOf(provision), warn: opts.warn, markIncomplete, settle: opts.publicationSettle, buildLease: owed.buildLease, leaseOk: () => leases.isBuildActive(owed.buildLease, leases.workspaceOf(opts), appUniqueName(spec)), creations, otherLanguages: otherLanguagesIn(spec, opts), members: (ids) => dashboardsInSolution(provision, sol.uniqueName, ids), add: (id) => provision.addSolutionComponent({ componentId: id, componentType: COMPONENT_TYPE.dashboard, solutionUniqueName: sol.uniqueName }), ...(callInputs.bound ? { ordinary: callInputs.bound.ordinary ? callInputs.bound.ordinary() : null, retained: (id, name) => (spec.dashboards || []).some((d) => isDeclaredDashboardOn(d) && dashboardNameKey(d.name) === dashboardNameKey(name)) || (bindingGroups && bindingGroups.store ? bindingGroups.store.snapshot().units() : []).some((u) => u.family === 'dashboard' && ([u.group && u.group.root && u.group.root.id, u.attempt && u.attempt.root && u.attempt.root.id, u.attempt && u.attempt.expected && u.attempt.expected.rootId].some((x) => x && String(x).replace(/[{}]/g, '').toLowerCase() === String(id).toLowerCase()) || [u.group && u.group.originalDeclaration && u.group.originalDeclaration.name, u.attempt && u.attempt.declaration && u.attempt.declaration.name].some((n) => typeof n === 'string' && n && dashboardNameKey(n) === dashboardNameKey(name)))) } : {}) });
    // What the last build from this folder recorded for a dashboard, by which it is found where its name is another one in the account's language.
    const recordedOf = (dash) => (opts.baselineSpec ? require('../../state/deployed-baseline.js').recordedFor(opts.baselineSpec, 'dashboard', dash, spec) : undefined);
    // Before a dashboard is made for an app that exists: where the app has it already, under a name this account's language does not show and with no record of it
    // in this folder, the new one would take its place in the navigation. So a navigation that opens a dashboard nobody here knows stops the build. One this folder
    // recorded is known, also where the spec has renamed or dropped it since: that is the author's change. With one language a name is the same for everybody.
    const appMayBeThere = () => {
      const judged = typeof opts.provisionedLanguages === 'function' && !!spec.app && require('../../transport/write-outcome.js').appJudged(opts.createdTables);
      return judged === null || !!(judged && judged.id);
    };
    const refuseToReplace = async (dash, ids = []) => {
      if (await require('../../features/stored-texts.js').oneLanguageIn(opts.provisionedLanguages)) return;
      const others = (spec.dashboards || []).filter((d) => d !== dash);
      const units = bindingGroups && bindingGroups.store ? bindingGroups.store.snapshot().units() : [];
      const held = units.map((u) => u.family === 'dashboard' && u.group && u.group.root && u.group.root.id);
      const known = new Set([...ids, ...Object.values(result.created.dashboards), ...others.map((d) => d.dashboardId), ...held].filter(Boolean).map((id) => String(id).replace(/[{}]/g, '').toLowerCase())
        .concat(require('../../state/deployed-baseline.js').recordedDashboards(opts.baselineSpec)));
      const strangers = await unknownNavigationDashboards(provision, { app: appUniqueName(spec), known, names: others.map((d) => d.name).filter(Boolean) });
      if (!strangers.length) return;
      throw refusal(`dashboard "${dash.name}": no dashboard has this name in the language this account reads, and this folder has no record of one. The app's navigation opens ${strangers.map((d) => `'${d.name}' (${d.id})`).join(', ')}, which the spec does not name, and a new dashboard would take its place there. So none was made. If ${strangers.length > 1 ? 'one of them' : 'it'} is this dashboard, set its id as "dashboardId" of the dashboard in the spec and run the build again. If not, take that entry out of the app's navigation in Power Apps, publish the app and run the build again.`);
    };
    // A declared dashboard (dashboards[].reconcile "declared", its flag on) is one managed group, settled and then published through
    // its own scope (host/dashboard-reconcile.js) on every run, a run that changes nothing included: the publish step is also where
    // an earlier run's owed or uncertain publication of it is paid or confirmed. One create catalog for the run's declared
    // dashboards, so a new one takes the same id on every plan; required at first use, not at the top: the catalog pulls in the
    // stable-identity modules, which a build with no declared dashboard must not load (tests/creates-port.test.js).
    let dashboardCatalog = null;
    // The helper calls the halt factory with { cause } only. Its refusals name the dashboard (`<key>`) or one tile
    // (`<key>/<tile>`), each with its own approval, so each is a finding labelled for cliApproval.
    // What helps where a publish of texts in another language than English stays unconfirmed: the published read answers the texts of the account's own language,
    // and may leave out the ones that were sent. Another build, approval or publish by the same account ends the same way.
    const unseenLanguage = (key, code) => {
      if (code !== 'managed-publication-unconfirmed' || !bindingGroups || !bindingGroups.store) return '';
      const { dashboardProofLanguage } = require('../../managed/systemform-published.js');
      let language;
      try { language = dashboardProofLanguage(bindingGroups.store.readGroup('dashboard', key).committed); } catch { return ''; } // the stop itself is said either way
      return language === null || language === 1033 ? '' : ` This publish ships texts in language ${language}. An account that reads another language may not be shown them, and then cannot see that they are live. What helps: run the build once as a user who reads language ${language}, or set your own language to ${language} in the Power Apps settings for that one run. Then run it again as before.`;
    };
    const declaredDashboardStop = (phase, label, code, { cause } = {}) => {
      const refusals = cause && Array.isArray(cause.refusals) ? cause.refusals.filter((r) => r && r.code) : [];
      return managedStop(phase, label, code, {
        cause,
        findings: refusals.length
          ? refusals.map((r) => ({ key: r.key, label: `declared dashboard "${r.key}"`, code: r.code, message: String(r.message || r.code).replace(/\s+/g, ' ') }))
          : [{ key: label, code, message: String((cause && cause.message) || code).replace(/\s+/g, ' ') + unseenLanguage(/"(.*)"$/.exec(label)[1], code) }],
      });
    };
    const settleDeclaredDashboardOf = (dash) => {
      const key = declaredDashboardKey(dash);
      const label = `declared dashboard "${key}"`;
      return runner.run('dashboards', label, async () => {
        if (!dashboardCatalog) {
          const { createIntentCatalog } = require('../../contract/creates-catalog.js');
          dashboardCatalog = createIntentCatalog((spec.dashboards || []).filter(isDeclaredDashboardOn).map((d) => ({
            catalogKind: 'dashboard',
            key: declaredDashboardKey(d),
            scope: { kind: 'solution', solution: sol && sol.uniqueName },
            declaration: { scopeType: 'Standard', name: d.name, ...(d.key !== undefined ? { key: d.key } : {}) },
          })), { incarnations: storeIncarnations(bindingGroups && bindingGroups.store) });
        }
        // Which row the dashboard is, in this order: the committed binding, then the pending attempt's root (a create or an
        // adoption an earlier run started and did not settle), then the spec's explicit `dashboardId`, and only then its name.
        // The first three are identities the helper resolves itself (a pin that differs from the binding is refused there,
        // dashboard-binding-mismatch), so the name is not looked up for them: a maker rename, or a namesake made since,
        // neither stops nor redirects them. Only a declaration with none of the three is looked for by name: the one match,
        // narrowed to this app's solution when the name answers several (the same rule, and the same refusal, as the
        // build's own dashboards below). A match is never consent to manage it: only `dashboard:<key>` adoption approval
        // binds a dashboard this build did not create.
        const store = bindingGroups && bindingGroups.store;
        let bound = null;
        try { bound = store ? store.readGroup('dashboard', key) : null; } catch { bound = null; /* the helper reads it again, and refuses an unreadable group */ }
        let resolvedId = null;
        if (!(bound && (bound.committed || bound.pending)) && !dash.dashboardId) {
          const existing = await findOwnDashboards(provision, dash.name, recordedOf(dash));
          if (!existing.length && !(creations.idsOf(dash.name) || []).length && appMayBeThere()) await refuseToReplace(dash, [dashboardCatalog.identityFor('dashboard', key).derivedId]);
          if (existing.length === 1) resolvedId = existing[0].id;
          if (existing.length > 1) {
            let ours = null;
            let unreadable = '';
            try {
              const members = await dashboardsInSolution(provision, sol.uniqueName, existing.map((e) => e.id));
              ours = members ? existing.filter((e) => members.has(String(e.id).replace(/[{}]/g, '').toLowerCase())) : null;
            } catch (err) {
              unreadable = ` (${(err && err.message) || err})`;
            }
            if (ours && ours.length === 1) resolvedId = ours[0].id;
            else {
              // Stopped before the helper runs, so its own belt never sees these ids: every row this dashboard may be (each
              // namesake) is withheld from any publish of this run, the app's included. A group with an attempt never gets here.
              const ids = existing.map((e) => e.id).filter(Boolean).map((x) => String(x).replace(/[{}]/g, '').toLowerCase());
              const unique = [...new Set(ids)];
              try { owed.barrier.quarantine(unique.map((x) => ({ type: 'dashboard', id: x })), unique, `${label} (its name matches several dashboards)`); } catch { /* the halt below still stops the build */ }
              const reason = ours === null
                ? `and this app's solution cannot say which is its own${unreadable}`
                : `and ${ours.length ? `${ours.length} of them are` : 'none of them is'} in this app's solution '${sol.uniqueName}'`;
              throw refusal(`${existing.length} dashboards in this environment match the name '${dash.name}' (Dataverse compares names ignoring case, most accents and trailing spaces) ${reason}, so the build cannot tell which one to manage. Rename or delete the extra ones in Maker, or give this dashboard a different name.`);
            }
          }
        }
        // The settle and its publish share one dashboard workspace scope (dashboard-recovery-workspace.js): when the
        // workspace copy is exactly this build's own acknowledged create draft, both work in an isolated workspace over the
        // same connection and the copy is left as it is. Otherwise `scope.currentSdk` is `provision` itself.
        await withDashboardWorkspaceScope({ sourceSdk: provision, coordinator: callInputs.bound ? boundCoordinator(callInputs.bound, declaredScope({ purpose: 'dashboard', operation: 'build', base: 'provision' }, { group: bound, pinned: dash.dashboardId, found: resolvedId, catalog: dashboardCatalog, key }), publication) : undefined }, async (workspaceScope) => {
          // The publish the dashboard's group owes, if any. Answers whether it was withheld, and so is still owed.
          const payOwed = async (id) => {
            let pub;
            try {
              // opts.publicationSettle paces the read-back after the publish (publishManagedScope `settle`); only a test sets it.
              pub = await publishDeclaredDashboard({ store, barrier: owed.barrier, sdk: workspaceScope.currentSdk, key, id, settle: opts.publicationSettle,
                publication: publication ? publisherOf(publication(workspaceScope.selection)) : undefined });
            } catch (err) {
              if (require('../../transport/retry-policy.js').causeChain(err).some((cause) => cause.code === 'publish-owed')) tablePublication.owed(label, err, 'dashboards');
              // The refusal keeps its cause: a blocked uncertain publication carries its dispatch as data there (build-model-app.js
              // blockedPublicationOf reads err.cause), never in the message.
              const code = (err && err.code) || 'managed-publication-failed';
              throw managedStop('dashboards', label, code, { cause: err, findings: [{ key, code, message: String((err && err.message) || err).replace(/\s+/g, ' ') + unseenLanguage(key, code) }] });
            }
            if (pub && pub.withheld) {
              markIncomplete({
                phase: 'dashboards',
                code: pub.held ? 'managed-publication-unverified' : 'managed-publication-owed',
                message: pub.held
                  ? `${label}: its saved and published layers could not be read, so it was not published in this run; the change is saved, re-run the build to publish it`
                  : `${label}: its publish is owed to the managed binding store and was not sent in this run; the change is saved, re-run the build to publish it`,
              });
            }
            return !!(pub && pub.withheld);
          };
          // Owed in another language than this build's: paid first, in the language it was proved in, and while it is owed nothing of the dashboard is settled.
          const payFirst = async () => await require('../../features/dashboards/owed-dashboard.js').savedAsLastProved(requestClientOf(workspaceScope.currentSdk), bound.committed) && payOwed(bound.committed.root.id);
          if (bound && !bound.pending && owesInAnotherLanguage(bound.committed, provision.languageCode) && await payFirst()) {
            result.created.dashboards[dash.name] = bound.committed.root.id;
            return;
          }
          const settle = () => settleDeclaredDashboard({
            dashboard: dash,
            catalog: dashboardCatalog,
            sdk: provision,
            workspaceScope,
            store,
            barrier: owed.barrier,
            halt: declaredDashboardStop,
            resolveTile: (tile) => dashboardTileOpts(spec, tile, result),
            toComponent: dashboardComponent,
            // Read only to finish a change an earlier release planned, whose new tiles were captioned in every language of the organization.
            provisionedLanguages: opts.provisionedLanguages,
            retainedCreationIds: creations.idsOf(dash.name) || [],
            resolvedId,
            // The run's typed approvals: only `dashboard:<key>` (and `dashboard:<key>/<tile>` for one tile's overwrite) approve
            // this dashboard; --allow-destructive is what clears its description.
            approvals: { adopt: featureCtx.authorizedAdoption, overwrite: featureCtx.authorizedOverwrite, destructive: featureCtx.authorizedDestructive },
            // Solution membership of the bound dashboard, an adopted one included: read once per run (solutionMembers) and added unless proved; a sender the lifecycle hands carries the add.
            ensureMembership: async ({ root }, membership) => { if (root && root.id) await (membership ? ensureSolutionComponent(membership, attemptState.solutionMembers, { componentId: root.id, componentType: COMPONENT_TYPE.dashboard, solutionUniqueName: sol.uniqueName }) : ensureInSolution(root.id, COMPONENT_TYPE.dashboard)); },
            sendObserver: opts.sendObserver || null,
            // The records are written for the app and environment the store is bound to (as the forms helper writes them), so
            // the identity the store checks each record against is the one it holds, never a caller's copy.
            ctx: (() => {
              const envelope = store && typeof store.snapshot === 'function' ? store.snapshot().envelope : null;
              return envelope ? { appUniqueName: envelope.appUniqueName, environmentFingerprint: envelope.environmentFingerprint } : {};
            })(),
          });
          let out = await settle();
          // An earlier release's publish of several languages: paid as that release left it, and the dashboard settled once it is.
          if (out.payFirst) {
            result.created.dashboards[dash.name] = out.id;
            if (await payOwed(out.id)) return;
            out = await settle();
          }
          // A read-only inspection (a match nobody approved adopting, already as declared) binds nothing and owes nothing; the
          // publish below then has no group to pay. The app still names the row it found.
          const id = out.id || resolvedId;
          await payOwed(id);
          if (id) result.created.dashboards[dash.name] = id;
        });
      });
    };
    // Stored dashboard groups this run does not settle (the spec no longer declares them, or declares them with the build path
    // off) and whose last change is not settled: a publish that may have been sent and is not confirmed ('dispatching' or
    // 'unconfirmed'), a publish still owed ('owed': saved and definitely not sent), or an attempt an earlier run started. Read
    // here, BEFORE any plain dashboard below is built: a plain lookup can find a never-published type-0 dashboard, but it
    // knows nothing of this managed declaration's unfinished attempts or publication debt. The guard below stops the plain
    // path from bypassing that managed state.
    //  - An uncertain publish is confirmed read-only by the registered layer readers when a fresh read proves what the send
    //    shipped is live (confirmUncertainPublication). Nothing is replayed, nothing is bound, and the scope stays quarantined
    //    for this run (openManagedContext's block is never cleared), so the next run is the clean one. One it cannot confirm
    //    stops the build at the end of this phase, after this run's own declared dashboards (each its own scope), with its
    //    dispatch as data on the cause ({ dispatchToken, approval, remedy }, managed-bindings.js blockedPublication), which
    //    build-model-app.js offerPublicationRisk reads; never from the message.
    //  - An owed publish is not paid here (no declaration of this run authorizes that content), and it is not left open: the
    //    run-long block installed when the store was opened (above, after openBuildBindingGroups) withholds its scope from every
    //    app write and publish of this run.
    //  - Each stays the identity it was: the plain branch refuses its id (dashboardId) or its declared name before discovery
    //    (retainedDashboards), so a mode change does not cause this branch to bind to it or create a replacement.
    const removedDashboardStops = [];
    const retainedDashboards = [];
    const dashboardStore = bindingGroups && bindingGroups.store;
    if (dashboardStore) {
      const declaredKeys = new Set((spec.dashboards || []).filter(isDeclaredDashboardOn).map(declaredDashboardKey));
      const uncertain = (pub) => !!pub && (pub.state === 'dispatching' || pub.state === 'unconfirmed') && !!pub.scope && pub.scope.type === 'dashboard';
      const bareId = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
      for (const unit of dashboardStore.snapshot().units()) {
        if (unit.invalid || unit.family !== 'dashboard' || declaredKeys.has(unit.key)) continue;
        const group = unit.group;
        const attempt = unit.attempt;
        const publication = group && group.publication;
        const state = attempt ? 'pending' : publication && publication.state === 'owed' ? 'owed' : uncertain(publication) ? 'uncertain' : null;
        if (!state) continue;
        const label = `declared dashboard "${unit.key}"`;
        let stop;
        if (state === 'uncertain') {
          let unconfirmed = [publication];
          if (requestClientOf(provision)) {
            const { confirmUncertainPublication } = managedContract;
            unconfirmed = await runner.run('dashboards', `${label} (its last publish, by a fresh read)`, async () => (await confirmUncertainPublication({ store: dashboardStore, barrier: owed.barrier, scope: publication.scope, client: requestClientOf(provision) })).unconfirmed);
            if (!unconfirmed.length) continue;
          }
          const { blockedPublication } = require('../../managed/binding-facts.js');
          const now = dashboardStore.readGroup('dashboard', unit.key).committed;
          const pub = (now && now.publication) || publication;
          const message = `${label} is no longer declared, and a publish of it may have been sent and is not confirmed by a fresh read; it is not sent again, no dashboard is built in its place, and the build stopped before any app write`;
          stop = () => {
            const cause = refusal(message, { code: 'managed-publication-unconfirmed', ...(uncertain(pub) && typeof pub.dispatchToken === 'string' ? { ...blockedPublication(pub.scope, pub.dispatchToken), sent: pub.state === 'unconfirmed' } : {}) });
            return managedStop('dashboards', label, cause.code, { cause, findings: [{ key: unit.key, code: cause.code, message }] });
          };
          if (requestClientOf(provision)) removedDashboardStops.push({ label, stop });
        } else {
          const why = state === 'owed' ? 'its last change is saved and its publish is still owed' : 'a change an earlier build started on it is not finished';
          stop = (dash) => {
            const message = `dashboard "${dash.name}" is the dashboard the managed declaration "${unit.key}" holds, and ${why}; it is not built as a plain dashboard, which could make a second one in its place or publish that change unproved. Declare it again with reconcile: "declared" and its key "${unit.key}" so the build settles it; nothing was sent`;
            return managedStop('dashboards', label, 'managed-dashboard-unsettled', { cause: refusal(message, { code: 'managed-dashboard-unsettled' }), findings: [{ key: unit.key, code: 'managed-dashboard-unsettled', message }] });
          };
        }
        const decl = (group && group.originalDeclaration) || (attempt && attempt.declaration) || null;
        retainedDashboards.push({
          ids: new Set([group && group.root && group.root.id, attempt && attempt.root && attempt.root.id, attempt && attempt.expected && attempt.expected.rootId].filter(Boolean).map(bareId)),
          names: new Set([decl && decl.name, attempt && attempt.declaration && attempt.declaration.name].filter((n) => typeof n === 'string' && n).map(dashboardNameKey)),
          stop,
        });
      }
    }
    await plainPub.recover(spec.dashboards || [], isDeclaredDashboardOn);
    for (const dash of spec.dashboards || []) {
      if (isDeclaredDashboardOn(dash)) {
        await settleDeclaredDashboardOf(dash);
        continue;
      }
      const retained = retainedDashboards.find((r) => (dash.dashboardId && r.ids.has(String(dash.dashboardId).replace(/[{}]/g, '').toLowerCase())) || (dash.name && r.names.has(dashboardNameKey(dash.name))));
      if (retained) {
        await runner.run('dashboards', `dashboard "${dash.name}"`, async () => { throw retained.stop(dash); });
      }
      // The record's outcome for this name comes before the pin, the older record, a name lookup and the create: a hold, or the id it keeps.
      const recorded = plainPub.outcomeFor(dash);
      if (recorded && recorded.hold) { await runner.run('dashboards', `dashboard "${dash.name}"`, async () => { throw recorded.hold; }); continue; }
      if (recorded) { runner.skip('dashboards', `dashboard "${dash.name}" (exists \u2014 the one this build created)`); result.created.dashboards[dash.name] = recorded.use; continue; }
      // AB#6726727: a DOWNLOADED dashboard is bound by the id it was read from before anything is tried
      // by name. Renamed in the designer since, its spec name finds nothing - and the name path below
      // would then create a second dashboard under the old name and point the nav entry at that.
      const pinned = dash.dashboardId ? await findPinnedDashboard(provision, dash.dashboardId) : null;
      if (pinned) {
        if (dashboardNameKey(pinned.name) !== dashboardNameKey(dash.name) && typeof opts.warn === 'function') {
          opts.warn(`dashboard "${dash.name}": the dashboard this spec was downloaded from (${pinned.id}) is now named '${pinned.name}'. It is reused under that name \u2014 a build does not rename an existing dashboard \u2014 so set the spec's name to '${pinned.name}' to match.`);
        }
        runner.skip('dashboards', `dashboard "${dash.name}" (exists \u2014 reuse by its dashboardId; tile edits aren't applied on rebuild, recreate to change)`);
        result.created.dashboards[dash.name] = pinned.id;
        continue;
      }
      // Recover the id an interrupted build recorded BEFORE searching by name: a dashboard left outside the solution is visible even before
      // publish, but a name lookup alone can reuse it without adding it to the solution (recoverRecordedDashboard).
      // With nothing recorded for the name this costs nothing - no request.
      const recordedIds = (creations.idsOf(dash.name) || []).filter((id) => !plainPub.claimed(id));
      if (recordedIds.length) {
        const recovered = await recoverRecordedDashboard(provision, { dash, ids: recordedIds, sol, runner, creations, guard: (present) => plainPub.older(dash, recordedIds, present) });
        if (recovered) {
          result.created.dashboards[dash.name] = recovered;
          continue;
        }
      }
      // Additive discover-reconcile (design section 14): a dashboard is global (identity = name), so a rebuild
      // or retry must REUSE the existing one instead of createArtifact-ing a duplicate every run (the old
      // behavior). Discovery is `resolveArtifact('dashboard', { name })` - findArtifact does NOT support
      // the dashboard kind (only view/chart/form/app), but the vendored bundle's resolveArtifact does (it
      // is what the teardown engine uses to find dashboards, sdk-teardown.js). Like charts, dashboard TILE
      // EDITS are not reapplied on a rebuild - recreate the dashboard to change it. Never removes tiles.
      let existing = await findDashboardsByName(provision, dash.name);
      const last = recordedOf(dash);
      const recordedHere = last && last.id && plainPub.claimed(last.id) ? { ...last, id: undefined } : last;
      if (recordedElsewhere(recordedHere, existing)) existing = await withRecorded(provision, dash.name, recordedHere, existing);
      existing = existing.filter((d) => !plainPub.claimed(d.id));
      let existingId = existing[0] && existing[0].id;
      // A name lookup can return several dashboards - names are not unique, and the lookup ignores
      // case, most accents and trailing spaces - and reusing the first one returned bound this app to
      // an arbitrary one, possibly another app's. The app's own is the one its solution holds; when
      // that does not single one out, halt with the names to fix rather than guess.
      if (existing.length > 1) {
        let ours = null;
        let unreadable = '';
        try {
          const members = await dashboardsInSolution(provision, sol.uniqueName, existing.map((e) => e.id));
          ours = members ? existing.filter((e) => members.has(String(e.id).replace(/[{}]/g, '').toLowerCase())) : null;
        } catch (err) {
          unreadable = ` (${(err && err.message) || err})`;
        }
        if (ours && ours.length === 1) {
          existingId = ours[0].id;
        } else {
          const reason = ours === null
            ? `and this app's solution cannot say which is its own${unreadable}`
            : `and ${ours.length ? `${ours.length} of them are` : 'none of them is'} in this app's solution '${sol.uniqueName}'`;
          await runner.run('dashboards', `dashboard "${dash.name}"`, async () => {
            throw refusal(`${existing.length} dashboards in this environment match the name '${dash.name}' (Dataverse compares names ignoring case, most accents and trailing spaces) ${reason}, so the build cannot tell which one to reuse. Rename or delete the extra ones in Maker, or give this dashboard a different name.`);
          });
        }
      } else if (existing.length === 1 && typeof opts.warn === 'function') {
        // A LONE match is reused without that proof. A downloaded app's dashboard may never have joined
        // the solution the download recovered - the one holding the APP; a dashboard made in Maker outside
        // it stays in Default - and refusing or duplicating it would break that rebuild. It is not ADDED to
        // the solution either (only a dashboard the build creates is), so teardown, which deletes solution
        // members only, keeps it. But a lone match outside the solution may be another app's namesake, and
        // this app is then bound to it with nothing to tell - so the build says so. A read that fails
        // proves nothing either way and is no reason to fail the step: the reuse is today's behaviour.
        let members = null;
        try {
          members = await dashboardsInSolution(provision, sol.uniqueName, [existing[0].id]);
        } catch {
          members = null;
        }
        if (members && !members.has(String(existing[0].id).replace(/[{}]/g, '').toLowerCase())) {
          opts.warn(`dashboard "${dash.name}": the one dashboard with this name is not in this app's solution '${sol.uniqueName}', so nothing proves it is this app's. It is reused; teardown will keep it, and a solution export will leave it out. If it is this app's, add it to the solution in Maker; if it is another app's, give this dashboard a different name.`);
        }
      }
      if (existingId) {
        const named = existing.length === 1 && dashboardNameKey(existing[0].name) !== dashboardNameKey(dash.name) ? ` of the one the last build recorded, here named '${existing[0].name}'` : '';
        runner.skip('dashboards', `dashboard "${dash.name}" (exists \u2014 reuse${named}; tile edits aren't applied on rebuild, recreate to change)`);
        result.created.dashboards[dash.name] = existingId;
        continue;
      }
      await runner.run('dashboards', `dashboard "${dash.name}" (${(dash.tiles || []).length} tile(s))`, async () => {
        if (appMayBeThere()) await refuseToReplace(dash);
        const art = await provision.createArtifact('dashboard', { name: dash.name, ...(dash.description ? { description: dash.description } : {}) });
        // for..of, not forEach: addElement is async, and a forEach callback would fire the adds
        // without awaiting them - the push below could then race an unfinished tile insert.
        const tiles = dash.tiles || [];
        for (let ti = 0; ti < tiles.length; ti++) {
          await provision.addElement('dashboard', art.id, '/components', dashboardComponent(dashboardTileOpts(spec, tiles[ti], result), ti));
        }
        // The push is the one create the record licenses; its publication and solution add follow on proof, and a failed or unconfirmed add
        // keeps the dashboard and its record (nothing is deleted): the next build checks membership and adds it.
        result.created.dashboards[dash.name] = await plainPub.create(dash, art.id, async () => requireSuccessfulPush(await provision.pushArtifact('dashboard', art.id), `dashboard ${dash.name}`, opts.warn));
      });
    }
    // The halts the pre-pass above deferred: a stored publish a fresh read could not confirm, of a dashboard this run does not
    // declare. Raised only now, so the dashboards this run declares are settled first, each in its own scope, exactly as when
    // nothing was stored; nothing in between could have made a replacement for it (the legacy guard above refused that).
    for (const [label, held] of plainPub.leftover(spec.dashboards || [])) await runner.run('dashboards', label, async () => { throw held; });
    for (const { label, stop } of removedDashboardStops) {
      await runner.run('dashboards', label, async () => { throw stop(); });
    }
  }
}

module.exports = { dashboardComponent, dashboardTileOpts, dashboardsPhase };
