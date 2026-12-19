'use strict';
// The build's plan: what a run would do, read against the live environment for a dry run, and the preview items.
// Moved from host/sdk-build.js unchanged.

// normalizePageSource: read the page source from the discriminated `source` field (v2) or the
// legacy top-level `codeFile` (pre-migration). PHASES: canonical ordered phase list - imported
// here so the engine and the stage layer can never drift.
const { describeRelationship, describeIncomplete, readExact, compareRelationship, findRelationshipHolder } = require('../../features/tables/relationship-metadata.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const {
  sampleRecordsFor,
  relationshipSchemaName,
  manyToManySchemaName,
  quickCreateEnabledFor,
  askedPrimaryNameLength,
  keyWaitsForNameLength,
  FORM_GUID_RE,
  BPF_ROLE_ACCESS,
  labelText,
  lookupLabelFor,
  lookupParentNeedsEnvironment,
} = require('../../contract/app-spec.js');
const { entityByLogical } = require('../../contract/_graph.js');
const {
  isDeclaredFormOn,
  formOrderForms,
  isMainForm,
  ordersByHand,
} = require('../../contract/form-order.js');
const {
  findExistingTable,
  findExistingColumns,
  relationshipExists,
  localizedLabelLcidsInSpec,
  lookupsWithDefaultLabel,
  relationshipsInCreateOrder,
} = require('../../features/tables/entity-provision.js');
const { hasLabelUses, checkViewFilterLabelsBeforeBuild, describeProblem } = require('../../features/tables/filter-labels.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { compileFormIntent } = require('../../features/forms/artifact-intent.js');
const { hasFormPageEmbeds } = require('../../contract/form-page-embeds.js');
const { selectSummaryTables } = require('../../contract/ai-candidates.js');
const { specOptsIntoAi } = require('../../contract/ai-app-settings.js');
const { uniqueKeys } = require('../../support/unique-keys.js');
const { declaredTableFlags } = require('../../features/tables/schema-feature-contract.js');
const { isDeclaredView } = require('../../managed/view-reconcile.js');
const { isDeclaredChart } = require('../../managed/chart-reconcile.js');
// The configuration kinds (environment variables, connection references, Custom APIs, duplicate rules) and the solution's version:
// the helper plans, applies and reads them back; the runtime closes over what only the build has (its create port, BuildHalt and
// retry policy, the --authorize keys) so this file calls three methods and keeps no configuration state of its own.
const { configurationPlanItems } = require('../../contract/configuration-artifacts.js');
const { commandsByEntity } = require('../../features/commands/commands-by-entity.js');
const { viewDef } = require('../../features/views/view-def.js');
const { enrichesDefaultViews } = require('../../features/views/default-view-enrichment.js');
const { resolveExistingFormId } = require('../../features/forms/form-lookup.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { NOTES_CLASS_ID, SDK_COLUMN_TYPE } = require('./common.js');
const { SEED_SECURITY_STEP, deferredAssignmentsLabel, fieldSecurityAssignmentsLabel, fieldSecurityProfileLabel, profilesWithAssignments, seededSecuredTables } = require('./field-security-steps.js');
const { artifactIdentityQuery, chartDef, existingViewLabelNote, viewLabelReaders, viewReconcileEdits } = require('./view-defs.js');
const { appHasCrossPageNav } = require('./page-checks.js');
const { roleGrantLabel } = require('./security.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// --- the ordered plan (dry-run + totals) -----------------------------------------------
function planFor(spec, opts) {
  const has = (p) => !opts.phases || opts.phases.includes(p);
  const items = [];
  const sol = spec.solution;
  if (has('solution')) items.push({ phase: 'solution', label: `solution ${sol.uniqueName} (publisher ${sol.publisherPrefix})` });
  // ONE item for the solution's version when the spec states one; its label is the step's (runSdkBuildPhases, the version step).
  if (has('solution')) items.push(...configurationPlanItems(spec).filter((item) => item.phase === 'solution'));
  if (has('data-model')) {
    // The relationship probe identity must match the one the APPLY path uses, or an existing
    // relationship reads as `create`. `provisionDataModel` queries the REFERENCED (parent) entity's
    // OneToManyRelationships - the child's collection does not contain it - and builds the schema
    // name WITH the publisher prefix. Getting either wrong is invisible for a self-referencing
    // relationship (referenced === referencing), which is exactly the shape this was first tested on.
    const relPrefix = spec.solution && spec.solution.publisherPrefix;
    for (const gc of spec.globalChoices || []) items.push({ phase: 'data-model', label: `global choice ${gc.name}` });
    for (const e of spec.entities) {
      // `labelText` returns "" for an absent displayName, or for a localized map with nothing usable
      // - which rendered a dry-run line as `table new_order ("")`, an empty quoted string the reader
      // has to decode. Fall back to the schema name, which is what the CREATE itself falls back to
      // (`displayName || schemaName`), so the plan says what the build will actually do.
      const shown = labelText(e.displayName, spec && spec.languageCode) || e.schemaName;
      items.push({ phase: 'data-model', label: `table ${e.schemaName} ("${shown}")`, key: { kind: 'table', entity: e.schemaName } });
      if (quickCreateEnabledFor(spec, e)) items.push({ phase: 'data-model', label: `enable quick create on ${e.schemaName.toLowerCase()}` });
      for (const c of e.columns || []) {
        if (SDK_COLUMN_TYPE[c.type || 'Text'] || c.type === 'Customer') items.push({ phase: 'data-model', label: `column ${e.schemaName}.${c.schemaName} (${c.type || 'Text'})`, key: { kind: 'column', entity: e.schemaName, name: c.schemaName } });
      }
      const buildable = (e.columns || []).filter((c) => SDK_COLUMN_TYPE[c.type || 'Text'] || c.type === 'Customer');
      for (const c of [e.primaryAttribute, ...buildable]) {
        if (c && c.schemaName && Object.prototype.hasOwnProperty.call(c, 'required')) {
          items.push({ phase: 'data-model', label: `required ${e.schemaName}.${c.schemaName}` });
        }
      }
      for (const c of buildable) {
        if (c.type !== 'Customer' && (
          c.defaultValue !== undefined || c.integerFormat !== undefined
          || c.isValidForCreate !== undefined || c.isValidForUpdate !== undefined || c.isValidForRead !== undefined
        )) {
          items.push({ phase: 'data-model', label: `column capabilities ${e.schemaName}.${c.schemaName}` });
        }
      }
      for (const c of e.columns || []) {
        if (c && c.schemaName && c.visualization !== undefined) {
          items.push({ phase: 'data-model', label: `visualization ${e.schemaName}.${c.schemaName} (${c.visualization})` });
        }
      }
      for (const sr of e.statusReasons || []) items.push({ phase: 'data-model', label: `status reason ${e.schemaName}: ${sr.label}` });
      for (const k of e.alternateKeys || []) {
        if (!keyWaitsForNameLength(e, k)) items.push({ phase: 'data-model', label: `alt key ${e.schemaName}.${k.schemaName}` });
      }
    }
    // The relationships in the order the data-model phase creates them (relationshipsInCreateOrder): localized
    // lookups first. The plan lists what the build does, in the order it does it.
    for (const r of relationshipsInCreateOrder(spec)) {
      if (r.type === 'OneToMany') items.push({ phase: 'data-model', label: `relationship 1:N ${r.referenced}->${r.referencing}`, key: { kind: 'relationship', entity: r.referenced, name: relationshipSchemaName(r, relPrefix), relType: 'OneToMany', declared: r } });
      else if (r.type === 'ManyToMany') items.push({ phase: 'data-model', label: `relationship N:N ${r.entity1}<->${r.entity2}`, key: { kind: 'relationship', entity: r.entity1, name: manyToManySchemaName(r, relPrefix), relType: 'ManyToMany', declared: r } });
    }
    // ADO 6691205: one step per lookup whose label the build owns (the spec sets none). On a rebuild it
    // repairs a column an older build labelled with its old default; on a fresh build it is a skip. The
    // predicate is the one the data-model phase emits by, so [n/total] holds.
    for (const r of lookupsWithDefaultLabel(spec)) {
      const { label, source } = lookupLabelFor(spec, r);
      const parent = String(r.referenced).toLowerCase();
      const humanized = `"${labelText(label, spec && spec.languageCode)}"`;
      let shown = humanized;
      if (source === 'derived') {
        // A parent whose name the spec cannot give (a table it does not declare, or an `existing: true` one it
        // declares without a displayName) is named by the environment at build time; the spec cannot say how.
        if (lookupParentNeedsEnvironment(spec, r)) shown = `the display name of ${parent}`;
        // A declared table with no displayName that is not flagged: the build creates it, or finds it already
        // there and takes its label from the environment - which the plan cannot know, so it says both.
        else if (entityByLogical(spec, r.referenced)) shown = `${humanized}, or the label from the environment if ${parent} is already there`;
      }
      items.push({ phase: 'data-model', label: `lookup label ${String(r.referencing).toLowerCase()}.${r.lookup.schemaName} (default ${shown})` });
    }
    // Present exactly when the spec gives a name column a length: provisionDataModel narrates one step for it either way (run, or
    // skipped with the reason), so the count holds. Listed after the relationships and the lookup labels because that is where the build sets the
    // length of a table it creates: once every labelled create and repair of the phase is done.
    for (const e of spec.entities) {
      if (askedPrimaryNameLength(e) !== undefined) items.push({ phase: 'data-model', label: `primary column length ${e.schemaName}.${e.primaryAttribute.schemaName}` });
    }
    // Then the alternate keys over a name column whose length is set: the build makes such a key once that length is right
    // (keyWaitsForNameLength, which depends on what the key's label is sent as and not on the language the build writes in, so the plan and the
    // apply cannot disagree about it). The plan lists it
    // where a table the build creates has it; a table that already exists is not written to, and
    // its keys are made with the table - the same steps, in another place, so the count holds. The same goes for a key labelled in several
    // languages that the environment made the name column too long to fit beside (keyMustWaitForShorterNameColumn, host/entity-provision.js):
    // only the environment can say, so the plan lists such a key with its table, and the apply makes it after the length step.
    for (const e of spec.entities) {
      for (const k of e.alternateKeys || []) {
        if (keyWaitsForNameLength(e, k)) items.push({ phase: 'data-model', label: `alt key ${e.schemaName}.${k.schemaName}` });
      }
    }
    // The table flags last (provisionDataModel's step 2d): exactly one step for a table that declares one - run, or skipped as already
    // declared - so it is countable from the spec. Then each field security profile, after its columns are secured and before any sample
    // data; the preview names who the profile will be given to, or says that no one is named.
    for (const e of spec.entities) if (Object.keys(declaredTableFlags(e)).length) items.push({ phase: 'data-model', label: `table flags ${e.schemaName}` });
    for (const p of spec.fieldSecurityProfiles || []) items.push({ phase: 'data-model', label: fieldSecurityProfileLabel(p) });
    if (!has('security')) for (const p of profilesWithAssignments(spec)) items.push({ phase: 'data-model', label: deferredAssignmentsLabel(p) });
    // ONE item for every configuration declaration together, whatever their number: the step runs them as one unit, in dependency order.
    items.push(...configurationPlanItems(spec).filter((item) => item.phase === 'data-model'));
  }
  if (has('sample-data') && opts.sampleData) {
    if (!has('data-model') && seededSecuredTables(spec).size) items.push({ phase: 'sample-data', label: SEED_SECURITY_STEP });
    for (const e of spec.entities) { const n = sampleRecordsFor(spec, e).length; if (n) items.push({ phase: 'sample-data', label: `${n} sample record(s) -> ${e.schemaName}` }); }
  }
  if (has('web-resources')) for (const wr of spec.webResources || []) items.push({ phase: 'web-resources', label: `web resource ${wr.name} (${wr.type || 'js'})` });
  if (has('web-resources')) for (const e of spec.entities || []) if (e.icon || e.vectorIcon) items.push({ phase: 'web-resources', label: `table icon for ${e.schemaName.toLowerCase()}` });
  if (has('views')) for (const v of spec.views || []) items.push({ phase: 'views', label: `view "${v.name}" for ${v.entity}`, key: { kind: 'view', entity: v.entity, name: v.name, declared: v } });
  if (has('views')) for (const e of spec.entities || []) if (enrichesDefaultViews(spec, e)) items.push({ phase: 'views', label: `enrich default views for ${e.schemaName.toLowerCase()}` });
  if (has('views')) for (const e of spec.entities || []) if (e && e.quickFind) items.push({ phase: 'views', label: `Quick Find for ${e.schemaName.toLowerCase()}` });
  if (has('charts')) for (const c of spec.charts || []) items.push({ phase: 'charts', label: `chart "${c.name}" (${c.chartType}) for ${c.entity}`, key: { kind: 'chart', entity: c.entity, name: c.name } });
  if (has('forms')) for (const f of spec.forms || []) {
    const ft = f.formType || 'Main';
    const subs = (f.subgrids || []).map((s) => s.childEntity).join(', ');
    // The form's Dataverse NAME is whatever compileFormIntent derives (the author may omit `name`),
    // and that is the name the reuse lookup keys on - so derive it the same way rather than guessing.
    // Wrapped because planFor must stay total: a spec shape compileFormIntent rejects should still
    // produce a plan LINE (it just cannot be probed live), never crash the dry run.
    let formKey;
    try {
      const def = compileFormIntent(spec, f, { notesClassId: NOTES_CLASS_ID });
      formKey = { kind: 'form', entity: def.entityLogicalName, name: def.name, formType: ft, formId: f.formId };
    } catch { formKey = undefined; }
    items.push({ phase: 'forms', label: `${ft === 'Main' ? 'form' : `${ft} form`} for ${f.entity}${subs ? ` (sub-grids: ${subs})` : ''}`, ...(formKey ? { key: formKey } : {}) });
    // A declared form's handlers and quick views are part of its one managed write (engine/features/forms/form-layout-reconcile.js), not steps of their own.
    if (isDeclaredFormOn(f)) continue;
    if ((f.events || []).length) items.push({ phase: 'forms', label: `wire ${f.events.length} event handler(s) on ${f.entity}` });
    if ((f.quickViews || []).length) items.push({ phase: 'forms', label: `place ${f.quickViews.length} quick-view(s) on ${f.entity}` });
  }
  // AB#6736948: one step per table with Main forms, after all of them exist - it sets the table's Main
  // Form Set order, or keeps it (a form new on a table the spec orders nothing on goes after the others).
  // None where the author orders the forms by hand (`securityRoles.order`).
  if (has('forms')) {
    const orderSteps = new Set();
    for (const f of formOrderForms(spec).filter(isMainForm)) {
      const key = String(f.entity || '').toLowerCase();
      if (!key || orderSteps.has(key)) continue;
      orderSteps.add(key);
      if (!ordersByHand(spec, key)) items.push({ phase: 'forms', label: `form order for ${f.entity}` });
    }
  }
  if (has('business-rules')) for (const r of spec.businessRules || []) items.push({ phase: 'business-rules', label: `business rule "${r.name}" on ${r.entity}` });
  if (has('business-process-flows')) for (const p of spec.businessProcessFlows || []) {
    const stages = (p.stages || []).length;
    items.push({ phase: 'business-process-flows', label: `business process flow "${p.name}" on ${p.entity} (${stages} stage${stages === 1 ? '' : 's'})` });
  }
  if (has('commands')) for (const [entity, cmds] of Object.entries(commandsByEntity(spec))) items.push({ phase: 'commands', label: `command bar for ${entity} (${cmds.length} button(s))` });
  if (has('dashboards')) for (const d of spec.dashboards || []) items.push({ phase: 'dashboards', label: `dashboard "${d.name}" (${(d.tiles || []).length} tile(s))` });
  if (has('app-shell')) items.push({ phase: 'app-shell', label: `app module "${spec.app.name}" + sitemap`, key: { kind: 'app', uniqueName: appUniqueName(spec) } });
  if (has('app-shell') && !(spec.app && spec.app.icon)) items.push({ phase: 'app-shell', label: `app icon (generated) ${appUniqueName(spec)}_icon` });
  // app.theme (Preview): one step, only when the spec declares a theme (ensureThemeApplied in runSdkBuildPhases).
  if (has('app-shell') && spec.app && spec.app.theme !== undefined) items.push({ phase: 'app-shell', label: 'app theme (Preview)' });
  if (has('pages')) for (const p of spec.pages || []) items.push({ phase: 'pages', label: `page "${p.name}"` });
  if (has('pages') && (spec.pages || []).length && appHasCrossPageNav(spec)) items.push({ phase: 'pages', label: 'resolve cross-page navigation' });
  if (has('pages') && (spec.pages || []).length) items.push({ phase: 'pages', label: `page manifest ${appUniqueName(spec)}_pagemanifest` });
  // Budgeted whenever the pages phase runs, NOT only when the spec has page subareas. The runtime
  // finalizes on `appHasPageSubareas(spec) || appWasExisting`, and `appWasExisting` is a LIVE fact
  // planFor cannot see - so gating the plan on the spec alone under-counted every rebuild against an
  // app that already existed, and the run overran its own denominator ([37/36], live-reproduced on a
  // page-less spec). The runner's total is fixed at construction from plan.length, so the only way to
  // stay in step is to budget the step and have the runtime emit an explicit `skip` when it does not
  // fire - the same shape as the existing-column "applied on create" skips.
  if (has('pages')) items.push({ phase: 'pages', label: 'finalize sitemap (genpage subareas)' });
  // Budgeted only for a spec that embeds a page on a form; the runtime then runs it, or emits an explicit skip (a content-only re-upload).
  if (has('pages') && hasFormPageEmbeds(spec)) items.push({ phase: 'pages', label: 'embed generative pages on forms' });
  if (has('ai-features') && specOptsIntoAi(spec)) {
    items.push({ phase: 'ai-features', label: 'enable app AI features' });
    // Do NOT short-circuit on `summaries.default === 'off'`. `selectSummaryTables` already implements
    // the documented semantics - `default` is the app-level DEFAULT and `tables[x].enabled: true` is
    // a per-table OVERRIDE that wins over it - and bailing here made that opt-in branch unreachable,
    // silently dropping a summary the author explicitly asked for.
    for (const logical of selectSummaryTables(spec)) {
      items.push({ phase: 'ai-features', label: `row summary for ${logical}` });
    }
  }
  if (has('security')) for (const p of spec.personas || []) {
    const n = (p.jobs || []).length;
    items.push({ phase: 'security', label: `security role "${p.persona}" (${n} job${n === 1 ? '' : 's'})` });
  }
  // Role grants are planned after personas because they run after them (a grant on a role this spec
  // also authors is rejected at validation, but the ORDER still matters for reading the plan).
  if (has('security')) for (const g of spec.roleGrants || []) {
    const n = (g.privileges || []).length;
    items.push({ phase: 'security', label: `grant privileges on ${n} table${n === 1 ? '' : 's'} to existing role ${roleGrantLabel(g)}` });
  }
  // Form role assignment is planned under `security` (not `forms`) because it can only run once the
  // roles exist - see the 7b block in the engine for why.
  if (has('security')) for (const f of spec.forms || []) {
    if (f && f.securityRoles) items.push({ phase: 'security', label: `form roles for ${f.name || f.formType || 'Main'} on ${f.entity}` });
  }
  // Flow role grants are planned under `security` for the same reason form ones are: they target the
  // backing table ACTIVATION creates, and they need persona roles that do not exist until this phase. The line names the accesses and
  // the flow, not the table: its name is the one activation gives it, which only the apply reads back.
  if (has('security')) for (const f of spec.businessProcessFlows || []) {
    if (f && f.securityRoles) items.push({ phase: 'security', label: `flow roles for ${f.name}: adds ${BPF_ROLE_ACCESS.slice(0, -1).join(', ')} and ${BPF_ROLE_ACCESS[BPF_ROLE_ACCESS.length - 1]} access at organization depth to the backing table of business process flow "${f.name}"` });
  }
  // Field security profiles are given to the users and teams the spec names last, once every role exists. Each line names them.
  if (has('security')) for (const p of profilesWithAssignments(spec)) items.push({ phase: 'security', label: fieldSecurityAssignmentsLabel(p) });
  if (has('publish') && opts.publish) items.push({ phase: 'publish', label: 'publish customizations' });
  return items;
}

// --- push preview (build-model-app.js --preview-push) ---------------------------------------
//
// The id a dry run's probe found for a REUSED artifact, kept on the plan item as `liveId` so the push
// preview can name it. Only a canonical GUID, and only on `reuse`: an unknown or a create has no live
// row to name, and a hand-made reader's row may carry no id at all. Costs no read.
function keepLiveId(item, present) {
  if (item.state !== 'reuse' || !present || typeof present !== 'object') return;
  const id = present.id == null ? '' : String(present.id);
  if (FORM_GUID_RE.test(id)) item.liveId = id.toLowerCase();
}

// The SDK artifact a plan item's push would touch, WITH the change the build would make to it, or null
// when the build cannot state that change without running (the preview then lists the item as
// `noTypedTarget`). Never the live artifact alone for an item the build may edit: an unedited fetch
// previews as noChange/ready, which would answer for a different push from the one the apply sends.
//   - a REUSED view: its live id and the build's own reconcile edits (viewReconcileEdits - the spec
//     columns it lacks and the description), computed over the copy the preview fetches. Its columns
//     and description come from the spec alone; the live label resolution `viewDef` takes is for
//     filters, which an existing view does not reapply;
//   - a chart the build would CREATE: chartDef is the definition the build sends, built from the spec
//     alone.
// Null for the rest: an existing form or app is reconciled through reads and edits made only while the
// build runs (form intent, header, sitemap, components); an existing chart is never pushed by the build
// (its description is a direct column write); a command bar's edits are made only while it runs; a
// view the build would create needs the live label resolution, and a form is created through its shell.
// A DECLARED view or chart (`reconcile: "declared"`) is null too, reused or new: the build plans it with its
// own reconciler (engine/managed/view-reconcile.js, engine/managed/chart-reconcile.js), which replaces the filter and sort, sets
// the column widths and the title, and may refuse it. viewReconcileEdits and chartDef state none of that, so
// a declared filter edit would preview as noChange while the apply writes it.
function previewTargetOf(item, spec) {
  const k = item && item.key;
  if (!k) return null;
  if (item.state === 'reuse' && k.kind === 'view' && item.liveId) {
    const entity = String(k.entity || '').toLowerCase();
    const view = k.declared || ((spec && spec.views) || []).find((v) => v && v.name === k.name && String(v.entity || '').toLowerCase() === entity);
    if (!view || isDeclaredView(view)) return null;
    const def = viewDef(spec, view);
    return { type: 'view', id: item.liveId, liveEdits: (current) => viewReconcileEdits(current, def) };
  }
  if (item.state === 'create' && k.kind === 'chart') {
    const entity = String(k.entity || '').toLowerCase();
    const chart = ((spec && spec.charts) || []).find((c) => c && c.name === k.name && String(c.entity || '').toLowerCase() === entity);
    return chart && !isDeclaredChart(chart) ? { type: 'chart', create: chartDef(spec, chart) } : null;
  }
  return null;
}

// The preview items of a plan, with unique keys (engine/support/unique-keys.js): two plan steps can share a kind,
// table and name (a main and a quick-create form of one name), and the preview refuses a repeated key for
// the whole run.
function previewItemsForPlan(plan, spec, previewItemsFromPlan) {
  return uniqueKeys(previewItemsFromPlan(plan, (item) => previewTargetOf(item, spec)));
}

// Decide, against the LIVE environment, whether each planned item would be created or reused. #559.
//
// The dry run used to print `planFor`'s static, spec-derived listing and exit before any discovery,
// so the identical plan appeared for a spec whose every artifact already exists and for one that
// would create everything from nothing. A caller could not tell CREATE from REUSE - which is the one
// question a dry run exists to answer before a production apply.
//
// This deliberately reuses the BUILD'S OWN discovery - `findExistingTable`, `findExistingColumns`,
// `relationshipExists` and the shared `artifactIdentityQuery` - rather than re-implementing a
// parallel "does it exist?" pass. A second implementation would drift from the one that actually
// decides at apply time, and a dry run that confidently disagrees with the apply is worse than one
// that says nothing.
//
// Read-only: every call here is a GET/query. Nothing is created, updated or published.
//
// Three states, because two would have to lie:
//   create   - probed, not present: the apply will create it.
//   reuse    - probed, present: the apply will discover and skip/reconcile it.
//   unknown  - probed and the read FAILED. Never collapsed into create or reuse: guessing "create"
//              overstates the work and guessing "reuse" understates it, and both read as certainty.
// An item with no `key` is left unprobed (`state` absent) - the plan line still prints.
async function annotateLivePlan(plan, { spec, provision, warn, grants } = {}) {
  // Localization is decided PER ITEM, because that is how the apply path decides it (per entity in
  // entity-provision.js, per relationship lookup label). A spec-wide flag would push a plain-label
  // table down the fail-closed path because some unrelated table is localized, and the plan would
  // then contradict the apply it exists to predict.
  //
  // The entity map is built here rather than carried on the key so it cannot depend on probe ORDER:
  // `tableCache` is keyed by table alone, and a form/view item naming the same table must not be
  // able to seed the cache with a different localization answer than the table item would.
  //
  // The previous spec-wide read also called `localizedLabelLcidsInSpec` without importing it. It
  // lives in entity-provision.js, not app-spec.js, so the identifier was undeclared and the
  // `typeof ... === 'function'` guard silently evaluated to false on every run - the flag was never
  // once true.
  const localizedByEntity = new Map();
  for (const e of (spec && spec.entities) || []) {
    localizedByEntity.set(String(e.schemaName || '').toLowerCase(), localizedLabelLcidsInSpec({ entities: [e] }).length > 0);
  }
  const tableCache = new Map();   // entity logical -> { found: bool|null }
  const columnCache = new Map();  // entity logical -> Set<logicalName> | null
  // Relationship collection reads for this plan, keyed `<table>|<kind>`. The typed probe and the
  // case-insensitive fallback share it, so a second relationship on the same tables does not re-read.
  const relationshipReads = new Map();

  // `findExistingColumns` answers `[]` and calls `warn` when it could not read the table's columns.
  // Apply stops on an unusable inventory. Plan retains the warning and treats the inventory as
  // unknown: a dry run has no create to absorb a duplicate, so the same `[]` would print `+ create`
  // for columns that exist. The helper calls `warn` exactly when it is returning that fallback, so
  // the warning is the signal that the answer was not conclusive.
  const columnsOf = async (logical) => {
    if (!columnCache.has(logical)) {
      let readFailed = false;
      try {
        const cols = await findExistingColumns(provision, logical, (msg) => {
          readFailed = true;
          if (typeof warn === 'function') warn(msg);
        });
        columnCache.set(logical, readFailed ? null : new Set((cols || []).map((c) => String(c.logicalName || '').toLowerCase())));
      } catch { columnCache.set(logical, null); }
    }
    return columnCache.get(logical);
  };

  // `relationshipExists` falls back to the BROAD `fetchEntityMetadata` read when the narrow one is
  // inconclusive. Two reasons not to take that fallback here: the vendored implementation WRITES the
  // fetched metadata into the on-disk workspace, which a read-only dry run must not do (it would
  // change cached state a later apply reads); and the apply path deliberately treats its `null` as
  // "absent" because the create absorbs the race, which a dry run must not copy. Handing it a
  // reader with no `fetchEntityMetadata` makes an inconclusive probe return `null`, which becomes
  // `unknown` below.
  const relReader = { dataverse: provision && requestClientOf(provision) };

  // ADO 6691114: a view the build would CREATE writes its filter labels as option values, so say now when
  // one cannot be resolved - the apply would halt on it. A dry run writes nothing, so it is asked exactly what the
  // build's pre-flight is asked (engine/features/tables/filter-labels.js `checkViewFilterLabelsBeforeBuild`): only a DEFINITE
  // answer is reported, and a label that depends on something the build is about to create (a status reason it
  // inserts, a table it makes) is not. It only HALTS for a view that is `create`: an existing view's filters are
  // never reapplied, so for one the apply only says (see below). One reader, one read per table. The reader writes
  // nothing, which is why it is not `fetchEntityMetadata`.
  const labelReaders = viewLabelReaders(spec, provision);
  // `wouldHalt` marks the answer as DEFINITE - the environment was asked and the label matches no option - so the
  // dry run's summary does not count it among the items it "could not read". The mark stays `? unknown`: the
  // view's state is still not `create`, since the apply would stop before writing it.
  //
  // A label the build would bind to the spec's own number instead (a maker renamed the option) leaves the view
  // `create`, and the build WARNS about it in the views phase. A dry run has no such phase, so it says the same
  // here, once however many views name the label.
  //
  // An EXISTING view is judged too, for what the apply will SAY about it: the views phase resolves every label the
  // spec filters on, so it gives the same warning whether or not the view is already there, and for a label that
  // names no option it says the view's filters are left as they are and verify will report it. The view stays
  // `reuse` - the apply does not stop on it - so only the words differ from a view it would create.
  const saidViewLabels = new Set();
  const sayOnce = (message) => {
    if (saidViewLabels.has(message)) return;
    saidViewLabels.add(message);
    if (typeof warn === 'function') warn(message);
  };
  const judgeViewLabels = async (item, key) => {
    if (key.kind !== 'view' || (item.state !== 'create' && item.state !== 'reuse') || !key.declared || !hasLabelUses(spec, key.declared)) return;
    const { problems, notes } = await checkViewFilterLabelsBeforeBuild(spec, [key.declared], labelReaders);
    if (item.state === 'create') {
      if (problems.length) { item.state = 'unknown'; item.stateWhy = problems.map(describeProblem).join(' '); item.wouldHalt = true; }
    } else {
      for (const p of problems) sayOnce(existingViewLabelNote(p));
    }
    for (const note of notes) sayOnce(note);
  };

  const tableState = async (logical) => {
    if (!tableCache.has(logical)) {
      try {
        const hit = await findExistingTable(provision, logical, { hasLocalizedLabels: localizedByEntity.get(logical) === true });
        tableCache.set(logical, { found: !!hit });
      } catch (err) {
        // Includes the BuildHalt findExistingTable raises for a LOCALIZED spec whose probe is
        // inconclusive - which is precisely an "unknown", not an absence.
        //
        // `why` is kept SHORT because it is printed once per plan line, and every column, view and
        // form on the table inherits it: the BuildHalt text is a ~390-character remediation
        // paragraph, so a 20-column table would emit ~8 KB of the same prose. The full text is kept
        // on `whyLong` for the table's own line, where it is worth reading once.
        const full = String((err && err.message) || err);
        tableCache.set(logical, { found: null, why: 'the table existence probe was inconclusive', whyLong: full });
      }
    }
    return tableCache.get(logical);
  };

  // Resolve view/chart/form/app the way the BUILD resolves them, so the plan cannot claim a state
  // the apply then contradicts:
  //   - forms go through `resolveExistingFormId`, which validates a pinned `formId` (a stale or
  //     foreign pin makes the apply HALT - reporting that as create/reuse would hide it) and throws
  //     on two same-(entity,type,name) forms;
  //   - views/charts go through `provision.findArtifact`, which raises on an ambiguous identity;
  //   - the app is keyed by its deterministic unique name.
  // Anything thrown becomes `unknown` with the resolver's own message, which is the actionable one.
  //
  // Answers `{ id }` when present (the id the probe already read: a form's formid, a view's or chart's
  // id, the app's appmoduleid - absent from a hand-made reader's row), `false` when absent, and `null`
  // when the kind has no identity query. The id is kept as the item's `liveId` (keepLiveId) for
  // `--preview-push`, at no extra read.
  const artifactPresent = async (kind, def) => {
    if (kind === 'form') {
      // The table was read present before this is asked, so a MetadataCache answer here is the table's lag, not its absence (#796):
      // it is thrown, and the item is `unknown` with the service's words rather than a confident `create`.
      const id = await resolveExistingFormId(provision, def, { tableNotInCache: 'fail' });
      return id ? { id } : false;
    }
    if ((kind === 'view' || kind === 'chart') && typeof familiesOf(provision).discovery.findArtifact === 'function') {
      const id = await familiesOf(provision).discovery.findArtifact(kind, { name: def.name, entity: def.entityLogicalName });
      return id ? { id } : false;
    }
    const q = artifactIdentityQuery(kind, def);
    if (!q) return null;
    const rows = await familiesOf(provision).records.queryRecords(q.set, { select: [q.idField], filter: q.filter, top: 1 });
    return rows && rows.length ? { id: rows[0] && rows[0][q.idField] } : false;
  };

  for (const item of plan) {
    const k = item.key;
    if (!k) continue;
    try {
      if (k.kind === 'table') {
        const t = await tableState(String(k.entity).toLowerCase());
        item.state = t.found === null ? 'unknown' : (t.found ? 'reuse' : 'create');
        // The table's own line carries the FULL reason (the halt text names the remediation); every
        // other item on the same table gets the short form, so the paragraph is printed once.
        if (t.found === null) item.stateWhy = t.whyLong || t.why;
      } else if (k.kind === 'column') {
        const logical = String(k.entity).toLowerCase();
        const t = await tableState(logical);
        // A column on a table that does not exist is unambiguously a create - and asking Dataverse
        // for the attributes of a non-existent table only produces a metadata-cache error.
        if (t.found === false) { item.state = 'create'; continue; }
        if (t.found === null) { item.state = 'unknown'; item.stateWhy = t.why; continue; }
        const cols = await columnsOf(logical);
        if (!cols) { item.state = 'unknown'; item.stateWhy = 'the table\'s attributes could not be read'; continue; }
        item.state = cols.has(String(k.name).toLowerCase()) ? 'reuse' : 'create';
      } else if (k.kind === 'relationship') {
        // Tri-state: `null` means the probe could not tell. The apply path treats that as absent
        // (its create absorbs the race); a plan has nothing to absorb it, so it must say so.
        // The localized-label flag is deliberately NOT threaded here. Its only effect inside
        // `relationshipExists` is to suppress the `fetchEntityMetadata` fallback - and `relReader`
        // has no `fetchEntityMetadata` at all (see above), so an inconclusive probe already returns
        // `null` either way. Passing it would be inert code that reads as though it decides
        // something.
        // declared lets a same-name row with different endpoints come back as { mismatch }, which
        // a name-only probe reported as reuse. 'unknown' is the rendered non-reuse state: the plan
        // printer names only that state's reason, and a reader must not see '= reuse'.
        const present = await relationshipExists(relReader, String(k.entity).toLowerCase(), k.name, k.relType, { declared: k.declared, cache: relationshipReads });
        if (present && present.mismatch) {
          item.state = 'unknown';
          item.stateWhy = `schema name '${k.name}' is already used by ${describeRelationship(present.holder)}, not the declared relationship`;
        } else if (present === false) {
          // The typed collection of this end cannot see a holder of the other type (an N:N name
          // held by a 1:N). One exact-name read, no collection scan - the plan stays cheap.
          const exact = await readExact(provision && requestClientOf(provision), k.name);
          const declared = Object.assign({}, k.declared, { schemaName: (k.declared && k.declared.schemaName) || k.name });
          // A holder that exists is reused only when it states its whole identity. Otherwise the item is unknown, and the reason says
          // whether the name belongs to another relationship or the environment's answer left a part out (compareRelationship).
          const judgeHolder = (heldBy) => {
            const verdict = compareRelationship(declared, heldBy);
            if (verdict.state === 'same') { item.state = 'reuse'; return; }
            item.state = 'unknown';
            item.stateWhy = verdict.state === 'incomplete'
              ? `schema name '${k.name}' exists, but ${describeIncomplete(verdict.missing)}, so it cannot be told from the declared relationship`
              : `schema name '${k.name}' is already used by ${describeRelationship(heldBy)}, not the declared relationship`;
          };
          if (exact.found === true) judgeHolder(exact.holder);
          else if (exact.found === false) {
            // The SchemaName key is case-sensitive. A differently-cased holder 404s here and would
            // otherwise be planned as create. The collection scan is case-insensitive; skipExact
            // because this read already 404'd that spelling.
            const ends = k.declared
              ? (k.relType === 'ManyToMany' ? [k.declared.entity1, k.declared.entity2] : [k.declared.referenced, k.declared.referencing])
              : [k.entity];
            const holder = await findRelationshipHolder(provision && requestClientOf(provision), k.name, { candidates: ends, cache: relationshipReads, skipExact: true });
            if (holder.found === true) judgeHolder(holder.holder);
            else if (holder.found === false) item.state = 'create';
            else {
              item.state = 'unknown';
              item.stateWhy = 'the relationship metadata read was inconclusive';
            }
          }
          else {
            item.state = 'unknown';
            item.stateWhy = 'the relationship metadata read was inconclusive';
          }
        } else {
          item.state = present === null || present === undefined ? 'unknown' : 'reuse';
          if (item.state === 'unknown') item.stateWhy = 'the relationship metadata read was inconclusive';
        }
      } else if (k.kind === 'app') {
        const present = await artifactPresent('app', { uniqueName: k.uniqueName });
        item.state = present ? 'reuse' : 'create';
        keepLiveId(item, present);
      } else if (k.kind === 'view' || k.kind === 'chart' || k.kind === 'form') {
        // A form/view/chart on a table that does not exist yet cannot exist either, and the filter
        // would 400 on the metadata cache - so answer from the table, as the build's own lookup does.
        const t = await tableState(String(k.entity).toLowerCase());
        if (t.found === false) { item.state = 'create'; await judgeViewLabels(item, k); continue; }
        // ...and if the TABLE probe was inconclusive, nothing about its artifacts is knowable either.
        // Without this the plan contradicts itself in adjacent lines - `? unknown` for the table and
        // a confident `+ create` for every view and form on it - and the apply never gets that far:
        // findExistingTable raises BuildHalt for exactly this state, outside any runner.run, so the
        // build aborts in `data-model`. The form arm is the worst of the three, because
        // resolveExistingFormId by default swallows the MetadataCache 400 and returns null, which
        // would then flatten into a confident "absent" (artifactPresent asks it not to).
        if (t.found === null) { item.state = 'unknown'; item.stateWhy = t.why; continue; }
        const present = await artifactPresent(k.kind, { name: k.name, entityLogicalName: String(k.entity).toLowerCase(), formType: k.formType, formId: k.formId, uniqueName: k.uniqueName });
        item.state = present === null ? 'unknown' : (present ? 'reuse' : 'create');
        await judgeViewLabels(item, k);
        keepLiveId(item, present);
      }
    } catch (err) {
      item.state = 'unknown';
      item.stateWhy = String((err && err.message) || err);
    }
  }
  // The grant lines last (engine/build/grant-plan.js): `grants.items` hold their offline text until this relabels them.
  if (grants && grants.items.length) await require('../grant-plan.js').labelGrantPlan(grants.items, spec, { provision, approved: grants.approved });
  return plan;
}

module.exports = { annotateLivePlan, planFor, previewItemsForPlan, previewTargetOf };
