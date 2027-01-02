'use strict';
// The build's read-only preflight (scripts/build-model-app.js checkCollisions and discoverOpDiffState), pure: the two OData queries
// a collision check makes and how their answers read, and what the op-diff gate is told - the deployed explicit-layout forms, each
// looked up as the data-model step looks its table up, and the deployed app's site-map targets. Every read goes through the
// `provision` client its caller hands; nothing is written. The Node entry re-exports both by identity.
//
// Made over a host (createOpDiffDiscovery); the text below is the entry's as it was, kept at its indent inside the factory. Each
// takes the members it calls first, before it reads its arguments (portsOnUse), each the Node entry's own binding:
// appUniqueName(spec), compileFormIntent(spec, form, options), resolveExistingFormId(provision, def, options), isDeclaredForm(form),
// findExistingTable(provision, logicalName, options) and entityHasLocalizedLabels(entity); and, only for an app whose workspace copy holds an edit an
// earlier run could not save, stuckCopies(where), which puts it aside (engine/features/app/save-conflict.js). The site-map reader is this engine's
// (engine/features/app/op-diff.js), loaded at its first use.

const { portsOnUse } = require('../support/required-ports.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js');
const { navigationHolds } = require('../contract/app-navigation.js');
const { declaredFeatureOn } = require('../contract/declared-features.js');
const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them

const HOST = Object.freeze({ appUniqueName: null, compileFormIntent: null, resolveExistingFormId: null, isDeclaredForm: null, findExistingTable: null, entityHasLocalizedLabels: null, stuckCopies: null });

function createOpDiffDiscovery(host) {
const take = portsOnUse('createOpDiffDiscovery', host, HOST);
const { sitemapTargets } = lazyFunctions(() => require('../features/app/op-diff.js'));
const { unconfirmedApps, prepareUnsyncedReads } = lazyFunctions(() => require('../support/unsynced-edits.js'));

// Pre-flight collision check: does an app (by deterministic unique name) or the solution already
// exist? A match is NOT an error - the build idempotently UPDATES it - but the user should know they
// are editing an existing app, not creating a fresh one. Best-effort (reads only). `provision` is
// the header-less SDK client. Returns { appExists, solutionExists, appUnique, solutionName }; `unfinished`, beside `appExists: false`, is an app that is live
// and still as this build's create of it left it, which the build finishes unasked.
async function checkCollisions(spec, provision) {
  const { appUniqueName } = take('appUniqueName');
  const odataLit = (v) => String(v == null ? '' : v).replace(/'/g, "''");
  const solutionName = spec.solution && spec.solution.uniqueName;
  const appUnique = appUniqueName(spec);
  const [sol, app] = await Promise.all([
    solutionName
      ? familiesOf(provision).records.queryRecords('solution', { select: ['solutionid'], filter: `uniquename eq '${odataLit(solutionName)}'`, top: 1 })
      : Promise.resolve([]),
    familiesOf(provision).records.queryRecords('appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 }),
  ]);
  const live = (app && app[0] && app[0].appmoduleid) || null;
  // An app this build created and did not publish is not found by that read, and one whose first publish took effect with its answer lost is. As its create
  // left it, it is no app to ask about: the build finishes it. Changed since, it is an app that exists (`changed`: features/app/unfinished-app.js). Read only
  // when the workspace holds a create not confirmed, of this very app when it is live.
  const unsent = await unconfirmedApps(provision, live);
  const own = unsent.size ? await require('../features/app/unfinished-app.js').unfinishedApp(provision, appUnique, unsent, undefined, false, spec) : null;
  // One the build will not finish whatever is approved is left to the stop that says so; a live one of these is an app that exists, as any other.
  const ours = own && !own.foreign && !own.shared.length ? own : null;
  const changed = ours && ours.changes.length ? ours : null;
  const unfinished = live && ours && !changed ? ours : null;
  return {
    appExists: (!!live && !unfinished) || !!changed, appId: String(live || (own && own.id) || '').toLowerCase() || null,
    ...(changed ? { changed } : {}), ...(unfinished ? { unfinished } : {}),
    solutionExists: !!(sol && sol[0] && sol[0].solutionid),
    appUnique,
    solutionName,
  };
}

// Read-only discovery for the op-diff safety gate. Gathers ONLY what classifyOps needs - the collision
// result, deployed EXPLICIT-layout forms (an auto layout never prunes, so it can't be destructive), and
// the deployed app's sitemap targets - using read-only SDK calls (queryRecords via checkCollisions, then
// findArtifact/fetchArtifact + getArtifact). No writes. `provision` is the header-less SDK client.
// Returns the `discovered` shape classifyOps consumes. `where`, when the caller has a
// workspace, is it and the environment ({ workspaceDir, environment }).
async function discoverOpDiffState(spec, provision, where = null) {
  // appUniqueName is taken here too, though only checkCollisions calls it: a missing member of the six is named with the others, before
  // any is read. Taking a binding does not call it, so the entry's lazy group still loads at the same call as before.
  const { compileFormIntent, resolveExistingFormId, isDeclaredForm, findExistingTable, entityHasLocalizedLabels } = take('appUniqueName', 'compileFormIntent', 'resolveExistingFormId', 'isDeclaredForm', 'findExistingTable', 'entityHasLocalizedLabels');
  // An earlier run's save was refused and its edit is still in the copy: put aside, so that what is live can be read. The save of this run is held to
  // it (build/writer/run-save-conflicts.js).
  const putAside = async (error, type, id, about) => !!error && error.code === 'LOCAL_EDITS_WOULD_BE_LOST' && !!where && !!where.workspaceDir && take('stuckCopies').stuckCopies(where).takeCopy(provision, type, id, about);
  const found = await checkCollisions(spec, provision);
  // An entry of the live app's navigation this spec no longer has would be taken from an app people may use by now: asked about, as of any app that exists.
  const collision = found.unfinished && navigationHolds(spec).declared && await require('../features/app/unfinished-app.js').dropsEntry(provision, found.unfinished.map, spec) ? { ...found, appExists: true } : found;
  // Explicit-layout forms only. compileFormIntent needs no notesClassId here - that id only affects the
  // non-field notes cell, never the field-logical set formRemovals compares (artifact-intent.js).
  const forms = [];
  for (const f of spec.forms || []) {
    // A declared form never reaches this gate: its build keeps a control it does not declare and never deletes one
    // (engine/features/forms/form-layout-reconcile.js), and validation refuses `prune` on it, so a field found only on the deployed
    // form is not a removal and must not be refused as one.
    if (declaredFeatureOn('forms') && isDeclaredForm(f)) continue;
    const def = compileFormIntent(spec, f, {});
    if (!def.__explicitLayout || def.__prune === false) continue;
    // Resolve by (entity, name, TYPE) - NOT name alone. A table routinely has same-named Main / Quick View
    // / Card forms, so a name-only lookup matched multiple rows and the SDK's AmbiguousArtifactError halted
    // this preflight (fail-closed), blocking the edit. Type-scoped resolution targets the requested form.
    // The lookup's MetadataCache answer is also the lag of a table created moments ago (#796), so it says "no form" only when the
    // table itself reads absent; a table that is there keeps the failure, and the gate stops rather than miss a form it would check.
    // The table is asked about exactly as the data-model step asks (host/entity-provision.js findExistingTable): this read runs BEFORE
    // that step creates the table, so for a table whose labels are localized an inconclusive narrow read is read again and, if it stays
    // inconclusive, stops the gate - never settled by the broad, label-bearing table list, which ahead of a localized create makes
    // Dataverse keep only the base-language label. A table the spec does not declare is never created by the build, so it has no such hazard.
    const declared = (spec.entities || []).find((e) => String(e && e.schemaName).toLowerCase() === def.entityLogicalName);
    const hasLocalizedLabels = !!declared && entityHasLocalizedLabels(declared);
    const tableAbsent = async () => (await findExistingTable(provision, def.entityLogicalName, { hasLocalizedLabels })) === null;
    const id = await resolveExistingFormId(provision, def, { tableNotInCache: tableAbsent });
    if (!id) continue; // not deployed yet -> nothing to prune
    try { await familiesOf(provision).session.fetchArtifact('form', id); } catch (error) { if (!(await putAside(error, 'form', id, { name: def.name, table: def.entityLogicalName }))) throw error; } // seed the workspace copy so getArtifact can read it
    const form = { formId: id, label: `form "${f.name || f.entity}" (${String(f.entity).toLowerCase()})`, deployedForm: await familiesOf(provision).session.getArtifact('form', id) || {}, def };
    // Asked only when the gate refuses to take fields off it (apply-preflight.js).
    if (where && where.workspaceDir) Object.defineProperty(form, 'addedMeanwhile', { value: (fields) => take('stuckCopies').stuckCopies(where).addedMeanwhile(id, fields) });
    forms.push(form);
  }
  // Sitemap removals only make sense when the app already exists (a fresh app has no deployed sitemap) and the build will write a navigation. A spec
  // whose appShell has no `areas` array is refused by the navigation check before anything is written (engine/contract/app-navigation.js: `appDef` has nothing to
  // build a sitemap from), so listing every live entry as dropped would ask the maker to authorize a removal the build is then going to refuse.
  let sitemap = null;
  const mine = collision.changed || collision.unfinished; // judged by what was read of it, so that the workspace keeps its record: a maker who undoes the change is not asked again
  if (navigationHolds(spec).declared && collision.appExists && mine) sitemap = { deployedTargets: sitemapTargets(require('../features/app/unfinished-app.js').navigationOf(mine.map)), wantTargets: sitemapTargets(spec.appShell) };
  else if (navigationHolds(spec).declared && collision.appExists) {
    const appId = await familiesOf(provision).discovery.findArtifact('app', { uniqueName: collision.appUnique });
    if (appId) {
      // The workspace's copy may be the create of this very app, never confirmed (one change: the whole app, added): it holds no edit, only what was
      // sent. The live app replaces it, so its own navigation is judged; a plain fetch would keep that copy, and the build refuse it as unsent edits.
      const onlyCreated = (await unconfirmedApps(provision, appId)).size > 0;
      try {
        await familiesOf(provision).session.fetchArtifact('app', appId, ...(onlyCreated ? [{ overwrite: true }] : []));
      } catch (error) {
        if (!(await putAside(error, 'app', appId, { name: spec.app && spec.app.name }))) throw error;
      }
      const deployed = await familiesOf(provision).session.getArtifact('app', appId) || {};
      sitemap = { deployedTargets: sitemapTargets(deployed.siteMap || {}), wantTargets: sitemapTargets(spec.appShell) };
    }
  }
  return { collision, forms, sitemap };
}

// The collision check loads the selector it takes lazily when a caller takes it off the factory's answer, so its first call loads nothing
// (engine/support/lazy-functions.js PREPARE); the function taken is the check itself.
return Object.freeze({ get checkCollisions() { loadFamilies(); prepareUnsyncedReads(); return checkCollisions; }, discoverOpDiffState });
}

module.exports = { createOpDiffDiscovery };
