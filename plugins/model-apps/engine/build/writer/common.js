'use strict';
// What every part of the build writer shares: the halt type, the SDK column types, the control class ids the form
// and plan code compare with, and whether a declared family's flag is on. Moved from host/sdk-build.js unchanged.
//
// It also holds the offline half of a plan: the lines a plan lists (planForOver), the marks its navigation and embed checks put on them
// (navigationRulesOver) and the field security and role labels. Every plan runs these; the command line's offline plan
// (scripts/host/build-plan-ports.js offlinePlan) runs them without the parts that read or write. So what they call is handed in, never
// required here: plan.js and page-checks.js make them over the modules a build holds. Their text is those files' as it was, at its indent.

const { BuildHalt: _BuildHalt } = require('../../transport/halt.js');
const { SDK_COLUMN_TYPE: _SDK_COLUMN_TYPE } = require('../../contract/column-types.js');
// Declared forms (forms[].reconcile "declared", engine/features/forms/form-layout-reconcile.js) are dispatched only while their enable flag is on
// (engine/contract/declared-features.js). With it off, no form is declared here - validation refuses `reconcile` on a form - so every form
// takes the build's own path and every spec sends the requests it always sent.
const { declaredFeatureOn } = require('../../contract/declared-features.js');
// Declared dashboards (dashboards[].reconcile "declared", host/dashboard-reconcile.js) the same way: only while their flag is on. With it
// off, validation refuses `reconcile` on a dashboard, and every dashboard takes the build's own create-or-reuse path below.
const isDeclaredDashboardOn = (d) => declaredFeatureOn('dashboards') && !!d && d.reconcile === 'declared';
// The create identity each retired declared key takes when it is declared again (managed-bindings.js incarnations()), handed to
// every declared family's create catalog: a key whose root was proved gone and retired is created again under a fresh id, never
// under the retired one. No store (a dry run, no app) has none.
const storeIncarnations = (store) => (store && typeof store.incarnations === 'function' ? store.incarnations() : []);
// Declared business rules (businessRules[].reconcile "declared", host/rule-settlement.js) the same way: only while their flag is on.
// The helper is required at first use, not here: it pulls in the stable-identity modules (creates-catalog.js), which a build with
// no declared rule must not load (tests/creates-port.test.js).
const isDeclaredRuleOn = (r) => declaredFeatureOn('rules') && !!r && r.reconcile === 'declared';
// Declared business process flows (businessProcessFlows[].reconcile "declared", host/bpf-settlement.js) likewise, and for the same
// reason the helper is required at first use.
const isDeclaredBpfOn = (f) => declaredFeatureOn('bpf') && !!f && f.reconcile === 'declared';

// Whether this run makes its process flows before it adds the sample rows, and not at their own place after the forms and rules. Dataverse gives a row its place in a flow (an instance: the stage bar on its form) only when
// the row is made while the flow is active (live-verified, with CreateMultiple too), and a flow needs nothing but its table's columns. The rows stay ahead of the business rules, which could change or refuse them.
// Only where it matters, so every other build keeps its order: an active flow of a table this run adds rows to. `unkeyed`, for a build, is what its first look decided of the rows without a key: a table whose rows are
// left as they are gets none (features/tables/unkeyed-sample-rows.js). A plan without that look goes by the spec alone.
const flowsComeFirst = (spec, run) => flowTablesWithRows(spec, run).length > 0;
// The tables that says it of, by their logical names.
function flowTablesWithRows(spec, { has, sampleData, unkeyed = null }) {
  if (!sampleData || !has('sample-data') || !has('business-process-flows')) return [];
  const flows = new Set((spec.businessProcessFlows || []).filter((flow) => flow && (flow.status || 'Active') === 'Active').map((flow) => String(flow.entity).toLowerCase()));
  return Object.entries((spec && spec.sampleData) || {}).filter(([, rows]) => Array.isArray(rows) && rows.length).map(([table]) => table.toLowerCase())
    .filter((table) => flows.has(table) && !['left', 'there'].includes(((unkeyed && typeof unkeyed.get === 'function' && unkeyed.get(table)) || {}).state));
}

// Re-export from entity-provision so the export surface stays unchanged
const BuildHalt = _BuildHalt;
const SDK_COLUMN_TYPE = _SDK_COLUMN_TYPE;

// Dataverse control class ids. The vendored bundle does NOT export the SDK's ControlClassId enum, so
// these stable platform GUIDs are pinned here (matching the SDK's
// @maker-studio/cds-designer-models ControlClassIds) and passed as intent to the generic addElement
// surface - the SDK adapter derives a BOUND FIELD's classId from its attribute type, but a
// notes/subgrid/quick-view control's classId IS the intent, so the caller supplies it.
const NOTES_CLASS_ID = '06375649-C143-495E-A496-C962E5B4488E'; // ControlClassId.TimelineControl
const SUBGRID_CLASS_ID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B'; // ControlClassId.SubgridControl
const QUICK_VIEW_CLASS_ID = '5C5600E0-1D6E-4205-A272-BE80DA87FD42'; // ControlClassId.QuickViewControl

// Web-resource kinds (App Spec `type`) -> SDK createWebResource `type` token. The SDK maps
// the token to the Dataverse webresourcetype code (js=3, html=1, css=2, ...).
const WEB_RESOURCE_KINDS = new Set(['js', 'html', 'css', 'xml', 'png', 'jpg', 'gif', 'xsl', 'ico', 'svg', 'resx']);
// Form-event kinds the engine can wire (onload/onsave/onchange) via the /bag/c <events> region.
const FORM_EVENTS = new Set(['onload', 'onsave', 'onchange']);

// What the plan, the dry run and the progress call the field security work, by the name the spec gives each profile. The design asks the
// preview to name who will actually gain access to the secured columns, or to say that no one is named: a profile with no `assignTo`
// is created and bound to no one (who already holds it is left as it is), so it says so rather than imply access. The ids are the spec's
// own (users are systemuser ids, teams are team ids); a System Administrator reads every secured column whatever this says.
function fieldSecurityPrincipals(p) {
  const assignTo = (p && p.assignTo) || {};
  return [...(assignTo.users || []).map((id) => `user ${String(id).toLowerCase()}`), ...(assignTo.teams || []).map((id) => `team ${String(id).toLowerCase()}`)];
}
function profilesWithAssignments(spec) {
  return ((spec && spec.fieldSecurityProfiles) || []).filter((p) => fieldSecurityPrincipals(p).length);
}
function fieldSecurityProfileLabel(p) {
  const n = (p.permissions || []).length;
  const who = fieldSecurityPrincipals(p);
  return `field security profile "${p.name}" (${n} permission${n === 1 ? '' : 's'}; ${who.length ? `to be given to ${who.join(', ')}` : 'no assignment requested'})`;
}
function fieldSecurityAssignmentsLabel(p) {
  return `give field security profile "${p.name}" to ${fieldSecurityPrincipals(p).join(', ')}`;
}
// A run without the security phase (`--stage data`, `--phases data-model`) creates the profile and gives it to no one: the step says the
// assignment is still to do, and the result lists it under `skipped.fieldSecurityAssignments`, so it never reads as finished security.
function deferredAssignmentsLabel(p) {
  return `${fieldSecurityAssignmentsLabel(p)} (deferred: this run does not include the security phase)`;
}

// A stable, human-readable name for a `roleGrants[]` entry, used in plan lines, progress labels and
// errors. Prefers the display name the author wrote; falls back to the pinned id.
function roleGrantLabel(g) {
  const name = g && typeof g.role === 'string' ? g.role.trim() : '';
  return name ? `"${name}"` : `${(g && g.roleId) || '?'}`;
}

const SEED_SECURITY_STEP = 'secured columns before sample data';
// The tables a run would seed that declare a secured column (field-security-steps.js refuseSeedIntoUnsecuredColumns says why they matter).
function seededTablesOver(sampleRecordsFor) {
return function seededSecuredTables(spec) {
  const tables = new Set();
  for (const e of spec.entities || []) {
    if (!(e.columns || []).some((c) => c && c.isSecured === true && c.type !== 'Customer')) continue;
    if (sampleRecordsFor(spec, e).length) tables.add(e.schemaName.toLowerCase());
  }
  return tables;
};
}

function navigationRulesOver({ normalizePageSource, navigationHolds, navigationVerdict, pagesPhaseMissingForEmbeds }) {
// True when any sitemap subarea targets a generative page - the app must then be created first
// (app_early) and its sitemap rewritten after the pages phase resolves the genPageIds.
function appHasPageSubareas(spec) {  for (const a of (spec.appShell && spec.appShell.areas) || []) {
    for (const g of a.groups || []) {
      for (const s of g.subAreas || []) if (s && s.page) return true;
    }
  }
  return false;
}

// True when any page declares cross-page navigation. Deterministic from the spec, so planFor can plan
// the single "resolve cross-page navigation" step without runtime state.
function appHasCrossPageNav(spec) {
  return ((spec && spec.pages) || []).some((p) => (p.navigatesTo || []).length > 0);
}

// Whether this run writes the spec's navigation to an app that ALREADY exists - the question the navigation check
// (app-navigation.js) needs answered, because a navigation that is not written leaves the app as it is: nothing for the
// build to say of an empty one. It mirrors the two writers in runSdkBuildPhases, and the test that drives each of them
// pins that it does:
//   * with the pages phase in the run, the pages finalizer writes the whole navigation, page entries included (appDef
//     without `omitUnbuiltPages`) - except in a changed-only re-upload, which skips it;
//   * without it, the app step writes the navigation from the spec, but only for a spec with no page entry: that step has
//     no pages to point such an entry at, and writing the navigation without them would detach every live page, so for a
//     spec with one it writes no navigation at all.
function existingAppSitemapIsWritten(spec, phases, changedOnly) {
  if (phases.includes('pages')) return !(changedOnly && changedOnly.skipSitemapFinalize);
  return !appHasPageSubareas(spec);
}

// Whether this run creates a NEW app's pages BEFORE the app, so that the app's first navigation already holds its page entries - the one
// way a new app whose navigation holds only pages can be built, since Dataverse refuses to CREATE a sitemap with no entry (app-navigation.js).
// It mirrors what runSdkBuildPhases does for such an app, and the tests that drive the engine pin that it does:
//   * the app step and the pages phase are both in the run: the app step leaves the create to the pages phase, which makes the app once
//     the pages exist (`createAppWithPages`);
//   * it is not a changed-only re-upload (`skipSitemapFinalize`), which uploads the changed pages of an app that exists and creates no app;
//   * every page entry names a page of `pages[]` the run builds - a tsx source with a codeFile, the pages phase's `implemented` - because the
//     app's first navigation is made from the pages the run created. Validation's deploy profile, which `--apply` uses, already demands that
//     (a page entry names a declared page, and every page is implemented), so this guards a caller that did not validate.
// Returns { newAppPagesFirst: true }, or { newAppPagesFirst: false, whyNotPagesFirst } - the rule navigationVerdict takes, with the words of
// its refusal.
function pagesFirstRule(spec, phases, changedOnly) {
  if (!phases.includes('app-shell')) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run has no app step' };
  if (!phases.includes('pages')) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run does not have the pages phase, which would create them first' };
  if (changedOnly && changedOnly.skipSitemapFinalize) return { newAppPagesFirst: false, whyNotPagesFirst: 'this run only re-uploads changed pages, and creates no app' };
  const built = new Set((spec.pages || []).filter((p) => {
    const src = normalizePageSource(p);
    return src && src.kind === 'tsx' && src.codeFile;
  }).map((p) => p.key || p.name));
  const unbuilt = navigationHolds(spec).pages.filter((key) => !built.has(key));
  if (unbuilt.length) return { newAppPagesFirst: false, whyNotPagesFirst: `this run builds no page for ${unbuilt.map((key) => `'${key}'`).join(', ')} (a page of pages[] with source.kind 'tsx' and a codeFile)` };
  return { newAppPagesFirst: true };
}

// The dry run's share of the navigation check: say, on the app step's own line, that an apply would stop there, and why.
// The line is marked as a view the build would refuse is (annotateLivePlan): `? unknown` with the reason, and `wouldHalt` so
// the summary counts it among the steps that would stop the build and not among those it could not read. Whether the app
// exists is what the live plan found out on that same line; without a live plan, or when its read failed, it is unknown.
// A navigation the build goes on with but its author should hear of - an app of unknown existence it would refuse if new,
// or an existing app it leaves with no entries - is a warning, not a mark: nothing would stop the build.
function checkNavigationInPlan(plan, spec, { phases, changedOnly, warn }) {
  const item = plan.find((p) => p.key && p.key.kind === 'app');
  if (!item) return;
  const verdict = navigationVerdict(spec, {
    appExists: item.state === 'create' ? false : item.state === 'reuse' ? true : undefined,
    existingAppIsWritten: existingAppSitemapIsWritten(spec, phases, changedOnly),
    ...pagesFirstRule(spec, phases, changedOnly),
    whyUnknown: item.state === 'unknown' ? (item.stateWhy || 'the app could not be read') : 'this dry run did not read the environment',
  });
  if (verdict.outcome === 'refuse') {
    item.state = 'unknown';
    item.stateWhy = `the build would stop before writing anything: ${verdict.message}`;
    item.wouldHalt = true;
  } else if ((verdict.outcome === 'unknown' || verdict.outcome === 'warn') && typeof warn === 'function') {
    warn(`app "${spec.app.name}": ${verdict.message}`);
  }
}

// The dry run's share of the pages-phase rule for form embeds (form-page-embeds.js pagesPhaseMissingForEmbeds): a line after the last forms line,
// `? unknown` with the reason and `wouldHalt`, for a phase set the apply refuses. Any other plan is left as it is.
function checkEmbedsPhaseInPlan(plan, spec, phases) {
  const missing = pagesPhaseMissingForEmbeds(spec, phases);
  if (!missing) return;
  const at = plan.map((p) => p.phase).lastIndexOf('forms') + 1;
  plan.splice(at, 0, { phase: 'forms', label: 'embed generative pages on forms', state: 'unknown', wouldHalt: true,
    stateWhy: `the build would stop before writing anything: ${missing.why}; run it with the pages phase (a full build)` });
}

return Object.freeze({ appHasPageSubareas, appHasCrossPageNav, existingAppSitemapIsWritten, pagesFirstRule, checkNavigationInPlan, checkEmbedsPhaseInPlan });
}

// The ordered plan a dry run prints and an apply counts its steps against, over the App Spec rules it asks. `compileFormIntent` must already
// be loaded when it is handed in: the catch around its call is for a form it rejects, and would hide a compiler that failed to load.
function planForOver({
  sampleRecordsFor, sampleKeyNote, relationshipSchemaName, manyToManySchemaName, quickCreateEnabledFor, askedPrimaryNameLength, keyWaitsForNameLength, BPF_ROLE_ACCESS,
  labelText, lookupLabelFor, lookupParentNeedsEnvironment, entityByLogical, isDeclaredFormOn, formOrderForms, isMainForm, ordersByHand, lookupsWithDefaultLabel,
  relationshipsInCreateOrder, compileFormIntent, hasFormPageEmbeds, selectSummaryTables, specOptsIntoAi, declaredTableFlags, configurationPlanItems,
  commandsByEntity, enrichesDefaultViews, appUniqueName, seededSecuredTables, appHasCrossPageNav,
}) {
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
  // Listed where the build makes them (flowsComeFirst).
  const flowsFirst = flowsComeFirst(spec, { has, sampleData: opts.sampleData });
  const listFlows = () => {
    for (const p of spec.businessProcessFlows || []) {
      const stages = (p.stages || []).length;
      items.push({ phase: 'business-process-flows', label: `business process flow "${p.name}" on ${p.entity} (${stages} stage${stages === 1 ? '' : 's'})` });
    }
  };
  if (flowsFirst) listFlows();
  if (has('sample-data') && opts.sampleData) {
    if (!has('data-model') && seededSecuredTables(spec).size) items.push({ phase: 'sample-data', label: SEED_SECURITY_STEP });
    for (const e of spec.entities) { const rows = sampleRecordsFor(spec, e); if (rows.length) items.push({ phase: 'sample-data', label: `${rows.length} sample record(s) -> ${e.schemaName}${sampleKeyNote(e, rows, spec)}${require('../../features/tables/sample-row-ids.js').idTwiceNote(e, rows)}` }); }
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
  if (has('business-process-flows') && !flowsFirst) listFlows();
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

return planFor;
}
module.exports = {
  BuildHalt, FORM_EVENTS, NOTES_CLASS_ID, QUICK_VIEW_CLASS_ID, SDK_COLUMN_TYPE, SUBGRID_CLASS_ID, WEB_RESOURCE_KINDS, isDeclaredBpfOn, isDeclaredDashboardOn, isDeclaredRuleOn, flowsComeFirst, flowTablesWithRows, storeIncarnations,
  SEED_SECURITY_STEP, deferredAssignmentsLabel, fieldSecurityAssignmentsLabel, fieldSecurityPrincipals, fieldSecurityProfileLabel, profilesWithAssignments, seededTablesOver,
  roleGrantLabel, navigationRulesOver, planForOver,
};
