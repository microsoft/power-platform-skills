'use strict';
// The teardown plan: the ordered steps that reverse a build of an App Spec, read from the spec alone (no I/O). Each step names one
// artifact target that the runner (scripts/host/sdk-teardown.js runTeardown) or the engine's preview (engine/operations/app-teardown-plan.js)
// resolves live. Moved from scripts/host/sdk-teardown.js, which re-exports planTeardown unchanged; the order and its reasons are documented
// at the top of that module.
const { topoOrderEntities } = require('../contract/_graph.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { relationshipSchemaName, manyToManySchemaName, lookupColumnsFor, SDK_ROLE_MARKER, canonicalPersonaName } = require('../contract/app-spec.js');
const { selectSummaryTables } = require('../contract/ai-candidates.js');
const { specOptsIntoAi } = require('../contract/ai-app-settings.js');
const { commandsByEntity } = require('../features/commands/commands-by-entity.js');
const { defaultViewColumns, enrichesDefaultViews } = require('../features/views/default-view-enrichment.js');
const { manifestResourceName } = require('../features/pages/manifest.js');

// Which tables the SPEC says hold a web resource or a global choice. While one of them exists the platform refuses to delete either
// ("The <type>(<id>) component cannot be deleted because it is referenced by N other components" - a component is not deleted while
// another depends on it, https://learn.microsoft.com/en-us/power-platform/alm/dependency-tracking-solution-components). It matters only
// for a table this run KEEPS (runTeardownSteps, `keptTables`); a table that is deleted takes its references with it. Read the way the
// build acted on the spec, so that it names no more than the build made:
//   * an ICON: `entities[].vectorIcon` (an SVG web resource) and `entities[].icon` (a raster one), which the build sets on the table
//     with setEntityIcon once the web resource exists. It checks the name lower-cased (`builtWrNames`, sdk-build.js), as the spec
//     validator does - a web resource's name is not case-sensitive, so neither is this match.
//   * a GLOBAL CHOICE a column binds: only a Choice or MultiChoice column does, and the build looks the choice up by the EXACT name the
//     column gives (`globalChoiceIds[c.globalChoice]`, entity-provision.js columnOptions). A column that spells it in another letter
//     case was never bound - it got inline options of its own - so it holds nothing here.
// Only the spec is read: an icon or a binding made by hand in the environment is not in it, and nothing here can know of it.
// Returns { icons, choices }: lower-cased web resource name -> holders, global choice name -> holders, each holder `{ table, by }`
// with the table's lower-cased logical name, once per table.
function tablesHolding(spec) {
  const icons = new Map();
  const choices = new Map();
  const add = (holders, key, table, by) => {
    const held = holders.get(key) || [];
    if (!held.some((h) => h.table === table)) holders.set(key, [...held, { table, by }]);
  };
  for (const e of spec.entities || []) {
    const table = String(e.schemaName).toLowerCase();
    for (const icon of [e.vectorIcon, e.icon]) {
      if (typeof icon === 'string' && icon) add(icons, icon.toLowerCase(), table, 'icon');
    }
    for (const c of e.columns || []) {
      if (c && (c.type === 'Choice' || c.type === 'MultiChoice') && typeof c.globalChoice === 'string' && c.globalChoice) add(choices, c.globalChoice, table, 'column');
    }
  }
  return { icons, choices };
}

// How a step is held, for the `(kept - ...)` line of a step that waits for a table this run keeps. `table` is the name the table's own
// step reports.
const HELD_BY = Object.freeze({
  icon: (table) => `it is the icon of table ${table}`,
  column: (table) => `a column of table ${table} binds it`,
  itself: (table) => `it relates table ${table} to itself`,
});

// Build the ordered teardown plan from an App Spec. Pure - no I/O. Each step names exactly one
// artifact target (resolved live at execution time). Steps whose spec section is absent are
// simply omitted, so a partial spec tears down only what it declares.
function planTeardown(spec) {
  const steps = [];
  if (spec.app && spec.solution) {
    steps.push({ kind: 'app', phase: 'app', label: `app module "${spec.app.name}"`, target: { uniqueName: appUniqueName(spec) } });
    // Generative pages, AFTER the app. The SDK no longer deletes them - a page is
    // referenced by an app, not owned by one, so the SDK reports them and the owner decides. We are
    // the caller: only candidates proven by this app's sitemap or local records are deleted. Ordered after the
    // app so the app's own sitemap reference is already gone and any dependency the platform still
    // reports belongs to a GENUINE other consumer. Emitted for every app-bearing spec (not gated on
    // spec.pages) so a spec that dropped its pages still cleans up what it previously created;
    // resolve is a no-op when the manifest is absent or lists nothing.
    steps.push({
      kind: 'genpage',
      phase: 'pages',
      label: 'generative pages proven for this app',
      target: {
        manifestName: manifestResourceName(appUniqueName(spec)),
        appUnique: appUniqueName(spec),
        pageNames: (spec.pages || []).map((p) => p.name).filter((name) => typeof name === 'string' && name),
        pageEntries: (spec.pages || []).map((p) => ({ key: p.key || p.name, name: p.name })),
      },
    });
  }
  // Persona security roles were once deleted right here, immediately after the app. They are now
  // ordered AFTER the forms below, because `forms[].securityRoles` writes the role into the form's
  // `formxml` as a `<DisplayConditions>` entry - which the platform treats as a real dependency.
  // MEASURED live: deleting the role while its form still existed answered
  //   HTTP 400 ... The Role(<id>) component cannot be deleted because it is referenced by 1 other
  //   components
  // and the same delete succeeded (204, zero dependencies) the moment the forms were gone. The
  // original constraint that put roles early - a role holding a table's privileges can block that
  // table's delete - is still satisfied, because forms are themselves deleted well before tables.
  for (const d of spec.dashboards || []) {
    // The solution travels with the step so the resolver can tell this app's dashboards from other
    // apps' that share the name (see KIND_HANDLERS.dashboard in scripts/host/sdk-teardown.js).
    steps.push({ kind: 'dashboard', phase: 'dashboards', label: `dashboard "${d.name}"`, target: { name: d.name, solutionUniqueName: spec.solution && spec.solution.uniqueName, ...(d.dashboardId ? { dashboardId: d.dashboardId } : {}) } });
  }
  // Command bars: FAIL-CLOSED (data-loss guard, PR #229 review). Only tear down the bar for a table
  // THIS spec CREATES (existing !== true) - a brand-new table has no pre-existing foreign buttons, and
  // its own table delete cascades the bar anyway. A command on an EXISTING/external table is left alone,
  // because the SDK deletes the WHOLE entity command bar and cannot scope to this spec's buttons (see the
  // commands handler). Validation guarantees a command's entity is one of spec.entities, so the
  // `existing` flag cleanly distinguishes spec-created tables from adopted ones.
  const specCreatedTables = new Set((spec.entities || []).filter((e) => e.existing !== true).map((e) => String(e.schemaName).toLowerCase()));
  for (const entity of Object.keys(commandsByEntity(spec))) {
    steps.push({ kind: 'commands', phase: 'commands', label: `command bar for ${entity}`, target: { entity, ownsTable: specCreatedTables.has(String(entity).toLowerCase()) } });
  }
  // Business rules BEFORE forms and tables: a rule is a workflow row bound to the entity, and an
  // ACTIVE one blocks changes to what it references. It is also its own artifact rather than
  // something a table delete cascades away.
  for (const r of spec.businessRules || []) {
    const entity = String(r.entity).toLowerCase();
    steps.push({ kind: 'businessRules', phase: 'business-rules', label: `business rule "${r.name}" (${entity})`, target: { entity, name: r.name } });
  }
  // Business process flows, for the same reasons and in the same position: an activated BPF is a
  // workflow row bound to the entity (plus a platform-owned backing table), so it has to go before
  // the table it references and is not something a table delete cascades away.
  for (const p of spec.businessProcessFlows || []) {
    const entity = String(p.entity).toLowerCase();
    steps.push({ kind: 'businessProcessFlows', phase: 'business-process-flows', label: `business process flow "${p.name}" (${entity})`, target: { entity, name: p.name } });
  }
  // Delete forms so a QuickView form referenced by another form's `quickViews[]` is removed AFTER its
  // HOST form. The host embeds a quick-view CONTROL that references the QV form, so deleting the QV
  // form first makes Dataverse 400 ("cannot be deleted because it is referenced by 1 other
  // component"). Relying on the later table-delete cascade to clean the orphan is fragile (it does
  // not fire for a QV form on a REUSED/surviving table), so order the delete: hosts first, referenced
  // quick-view forms last.
  const referencedQv = new Set();
  for (const f of spec.forms || []) for (const qv of f.quickViews || []) if (qv && qv.form && qv.targetEntity) referencedQv.add(`${String(qv.targetEntity).toLowerCase()}|${qv.form}`);
  // A form is a "referenced quick-view" only if it is a QuickView whose (entity, name) a host embeds -
  // NOT merely a same NAME as some referenced QV (a same-named Main host must stay in the hosts-first
  // group, else it'd be ordered after its own QV and the QV delete would 400 on the host reference).
  const isReferencedQv = (f) => (f.formType || 'Main') === 'QuickView' && referencedQv.has(`${String(f.entity).toLowerCase()}|${f.name}`);
  const namedForms = (spec.forms || []).filter((f) => f.name);
  const orderedForms = [
    ...namedForms.filter((f) => !isReferencedQv(f)),
    ...namedForms.filter((f) => isReferencedQv(f)),
  ];
  for (const f of orderedForms) {
    // Main forms get promoted to the entity default at build time; teardown reverses that before
    // deleting (restoreStockMainForm), so flag them here.
    const isMain = String(f.formType || f.type || 'main').toLowerCase() === 'main';
    steps.push({ kind: 'form', phase: 'forms', label: `form "${f.name}" (${f.entity})`, target: { name: f.name, entity: String(f.entity).toLowerCase(), formType: f.formType, formId: f.formId, isMain } });
  }
  // Persona security roles - AFTER the forms, BEFORE the data model. See the note above the
  // dashboards loop for why this moved: a form that names a role in its `<DisplayConditions>` holds a
  // platform dependency on that role, so the role cannot be deleted until the form is. The role
  // handler is SEC-1 safe (marker-gated) and BU-scoped. Uses the TRIMMED (canonical) persona name so
  // it matches the name the SDK created.
  for (const p of spec.personas || []) {
    const name = canonicalPersonaName(p);
    if (!name) continue;
    steps.push({ kind: 'role', phase: 'security', label: `security role "${name}"`, target: { name, businessUnitId: p.businessUnitId } });
  }
  // `roleGrants[]` are deliberately NOT torn down. AB#6686429 asks for "safe teardown semantics that
  // do not remove pre-existing grants", and the safe semantics are to do nothing at all:
  //
  //   * the ROLE belongs to someone else - deleting it is out of the question, and the marker gate
  //     above already refuses (a foreign role carries no SDK_ROLE_MARKER), so no step is needed for that;
  //   * the PRIVILEGES cannot be revoked safely either. `AddPrivilegesRole` is additive and does not
  //     record who added what, so a teardown could not tell a privilege this spec granted from one the
  //     role already held - or one a second spec granted. Removing "what the spec declares" would strip
  //     access that predates us, which is precisely the outcome the bug asks to avoid, and is worse
  //     than leaving a stale grant (extra access on a role its owner still administers in Maker).
  //
  // Consequence, stated in references/app-spec-schema-advanced.md: a roleGrant is one-way. Revoke in Maker.
  for (const c of spec.charts || []) {
    steps.push({ kind: 'chart', phase: 'charts', label: `chart "${c.name}" (${c.entity})`, target: { name: c.name, entity: String(c.entity).toLowerCase() } });
  }
  for (const v of spec.views || []) {
    steps.push({ kind: 'view', phase: 'views', label: `view "${v.name}" (${v.entity})`, target: { name: v.name, entity: String(v.entity).toLowerCase() } });
  }
  // Gap 6: before deleting relationships, reset each child entity's built-in default views to a
  // lookup-free column set - the build surfaces parent lookups there, and a lookup column on an
  // un-deletable default view blocks the relationship's delete. Pure: defaultViewColumns(...,
  // {includeLookups:false}) computes the reset set.
  //
  // Only where there is something of THIS build's to undo (#587 item 6): the build enriched the
  // table's default views (`enrichesDefaultViews` - the build's own predicate, so the two cannot
  // disagree), AND a relationship teardown will actually delete puts its lookup on the table. The
  // reset REPLACES a view's column set, so running it anywhere else rewrites views nobody asked it
  // to touch - every retained table of a downloaded spec, whose relationships are retained too.
  for (const e of spec.entities || []) {
    const logical = e.schemaName.toLowerCase();
    if (!lookupColumnsFor(spec, logical).length) continue;
    if (!enrichesDefaultViews(spec, e)) continue;
    const deletesALookupHere = (spec.relationships || []).some((r) => r && r.type === 'OneToMany' && r.existing !== true
      && String(r.referencing || '').toLowerCase() === logical);
    if (!deletesALookupHere) continue;
    steps.push({ kind: 'resetDefaultViews', phase: 'views', label: `reset default views for ${logical} (drop parent lookups)`, target: { entityLogical: logical, cols: defaultViewColumns(spec, e, { includeLookups: false }) } });
  }
  const selfRefRelSteps = [];
  for (const r of spec.relationships || []) {
    const schema = r.type === 'ManyToMany' ? manyToManySchemaName(r, spec.solution && spec.solution.publisherPrefix) : relationshipSchemaName(r, spec.solution && spec.solution.publisherPrefix);
    const step = { kind: 'relationship', phase: 'relationships', label: `relationship ${schema}`, target: { schemaName: schema, existing: r.existing === true } };
    // A SELF-referencing 1:N (a hierarchy - `referenced === referencing`) is deleted AFTER its table
    // rather than before. Deleting it first fails:
    //   \u2717 relationship lph_org_lph_org - HTTP 400 ... cannot be deleted because it is referenced by
    //     2 other components.
    // Its lookup lives on the same table that also hosts the form referencing it, so unlike a
    // two-table relationship there is nothing left to unpick it from (Gap 6 above clears the default
    // view, but the table's own main form still holds the lookup). MEASURED live: teardown printed
    // that error and exited NON-ZERO on a run that then deleted the table and left the environment
    // completely clean - a cry-wolf failure on the one operation whose report must be trustworthy.
    // Self-referencing hierarchies became a mainstream shape once sample data could seed them (#544).
    //
    // DEFERRING rather than skipping is what keeps it safe for the table this build CREATED. If the
    // table was deleted, the delete already cascaded this away and the step resolves to "not found",
    // which this kind already tolerates (`tolerateNotFound: true`).
    //
    // If the table is RETAINED - `existing: true`, or one live discovery finds is not custom - the
    // delete still RUNS, but it is not guaranteed to SUCCEED, and the spec alone cannot tell the two
    // cases apart, which is why this is an ordering change and not a skip. Gap 6 above clears the
    // lookup from the default views, but a form is a separate dependency and teardown only plans the
    // forms the spec declares. LIVE-MEASURED: a retained `account` whose self-lookup was still on a
    // main form the build authored but the CURRENT spec no longer lists produced
    //   \u2717 relationship pp668_account_account - HTTP 400 ... referenced by 2 other components
    // and left the relationship and its lookup behind. That failure is now reported with the
    // identity of each blocking component (see describeBlockingDependencies) rather than a bare
    // count, because the remaining cleanup is the operator's: teardown deliberately does NOT delete
    // forms it cannot prove it authored - stripping a lookup out of somebody's main form is a worse
    // outcome than leaving a lookup on a table they already own.
    if (r.type === 'OneToMany' && String(r.referenced || '').toLowerCase() === String(r.referencing || '').toLowerCase()) {
      // Held by its own table for as long as that table exists - the reason it is deferred. A table this run KEEPS (see
      // `keptTables` in runTeardownSteps) keeps it too: the refused delete would be one more reported failure, not a deletion.
      step.heldBy = [{ table: String(r.referenced).toLowerCase(), by: 'itself' }];
      selfRefRelSteps.push(step);
      continue;
    }
    steps.push(step);
  }
  // AI row-summary records must be removed BEFORE tables: the summary record references the
  // table and would block its delete.
  //
  // Gated on the SHARED opt-in predicate, deliberately - NOT on `spec.ai.summaries`, and not on
  // `selectSummaryTables` alone. `selectSummaryTables` owns the default-vs-override decision but is a
  // CANDIDATE selector, not an opt-in test: handed a spec with no `ai` block at all it returns every
  // entity with a descriptive column. The BUILD creates a summary per eligible table whenever the
  // spec opts into `ai`, so a spec carrying only `ai.appFeatures` still gets one.
  // Short-circuiting on `spec.ai.summaries` here meant teardown planned NOTHING for exactly that
  // spec, and the orphaned `msdyn_aimodel` then blocked the table delete:
  //   \u2717 table new_uptakeorder - HTTP 400 ... cannot be deleted because it is referenced by 1 other
  //     components
  // MEASURED live on a spec with `ai.appFeatures` and no `summaries` block. The failure is worse
  // than a leaked record: teardown reports errors and leaves the TABLE - and any data in it -
  // behind, on the one operation whose job is to remove them.
  if (specOptsIntoAi(spec)) {
    for (const schema of selectSummaryTables(spec)) {
      const logical = String(schema).toLowerCase();
      steps.push({ kind: 'aiSummary', phase: 'ai-summaries', label: `row summary ${logical}`, target: { entityLogicalName: logical } });
    }
  }
  // Column visualizations on tables that SURVIVE teardown. A visualization is a
  // `controlconfiguration` row bound to the attribute, so it is removed with the column when the
  // table is deleted - but a retained table keeps whatever renderer this spec applied, which is
  // residue on somebody else's table.
  //
  // A table is retained when the spec flags it `existing: true` OR when it turns out to be a
  // system/non-custom table (the table handler detects that live and skips the delete). Planning only
  // on the flag missed the second case, so a spec that declares a visualization on `account` without
  // the flag left the renderer behind. Plan a candidate for EVERY declared visualization; the
  // resolver above establishes ownership and skips a table whose value we did not author, and a
  // table this spec really does delete simply reports nothing left to clear.
  for (const e of spec.entities || []) {
    const logical = String(e.schemaName).toLowerCase();
    for (const c of e.columns || []) {
      if (!c || !c.schemaName || c.visualization === undefined || c.visualization === 'None') continue;
      steps.push({
        kind: 'columnVisualization',
        phase: 'data-model',
        label: `column visualization ${logical}.${String(c.schemaName).toLowerCase()}`,
        // `authored` is what makes the clear safe: teardown only removes a value this spec set.
        target: { entityLogical: logical, columnLogical: String(c.schemaName).toLowerCase(), authored: c.visualization },
      });
    }
  }
  // Tables in REVERSE topological order: topoOrderEntities lists parents-before-children (build
  // order); teardown deletes children-before-parents so a still-referenced parent never blocks.
  for (const e of topoOrderEntities(spec).slice().reverse()) {
    steps.push({ kind: 'table', phase: 'tables', label: `table ${e.schemaName}`, target: { logical: e.schemaName.toLowerCase(), schemaName: e.schemaName, existing: e.existing === true } });
  }
  // Self-referencing relationships, deferred from the relationships phase above - see the reasoning
  // there. After the tables: gone with a deleted table (tolerated not-found), still deletable on a
  // table this run retained.
  for (const step of selfRefRelSteps) steps.push(step);
  // Web resources AFTER tables (see the order note in the file header): a form's JS is referenced
  // by its form (deleted in the forms phase), but a table's vector/raster ICON web resource is
  // referenced by the TABLE - Dataverse rejects the delete with "referenced by N other components"
  // while the table still exists, so it must come after the tables phase.
  const declaredWrNames = new Set(
    (spec.webResources || []).map((w) => w && w.name && String(w.name).toLowerCase()).filter(Boolean));
  // `heldBy` on a web resource or global choice step names the tables whose existence blocks its delete (see tablesHolding); a step
  // nothing holds carries none, so every other step is exactly what it was.
  const { icons: iconHolders, choices: choiceHolders } = tablesHolding(spec);
  for (const wr of spec.webResources || []) {
    // `external:true` marks a web resource this app merely REFERENCES (a re-declared path/`$webresource`
    // nav icon whose ownership can't be proven exclusive - see download-model-app iconWebResources). The
    // build creates-if-missing so the icon works, but teardown must NOT delete it: a WR another app shares
    // would break there (fail-safe - an orphan is recoverable, a deleted shared resource is not; same
    // posture as the `existing:true` protection on downloaded tables). Skip it.
    if (wr.external === true) continue;
    const heldBy = iconHolders.get(String(wr.name).toLowerCase());
    steps.push({ kind: 'webResource', phase: 'web-resources', label: `web resource ${wr.name}`, target: { name: wr.name }, ...(heldBy ? { heldBy } : {}) });
  }
  // The build generates a default app icon web resource (`<appUnique>_icon`) in the solution when
  // the spec sets no explicit app.icon; it is referenced by the app module (deleted first), so it
  // is safe to delete here. Without this step it leaks as an orphan the spec never declared (the
  // solution delete removes the container, not the underlying webresource row). Skipped when
  // app.icon is set - that image is a declared webResources[] entry handled by the loop above.
  // ALSO skipped when the derived name collides with a DECLARED webResources[] entry: if that entry is
  // `external:true` the loop deliberately protected it (a shared nav icon named `<appUnique>_icon`), so
  // this derived delete must not clobber the skip and delete a shared resource; if it
  // is a normal declared entry the loop already scheduled it, so skipping here just avoids a duplicate.
  if (spec.app && spec.solution && !spec.app.icon) {
    const generatedIcon = `${appUniqueName(spec)}_icon`;
    if (!declaredWrNames.has(generatedIcon.toLowerCase())) {
      steps.push({ kind: 'webResource', phase: 'web-resources', label: `web resource ${generatedIcon} (generated app icon)`, target: { name: generatedIcon } });
    }
  }
  // The build derives a `<appUnique>_pagemanifest` web resource for EVERY app-bearing spec (not just
  // those currently declaring pages). Always emit its teardown step so a spec that dropped its pages
  // still cleans up the derived manifest. The manifest is referenced only by the (already-deleted) app
  // module, so leaving it behind would orphan it in the solution. A not-found delete is idempotent -
  // an app that never had pages adds a harmless no-op step. NOT gated on spec.pages. Same
  // declared-name guard as the generated icon (protect an `external` collision; avoid a duplicate).
  if (spec.app && spec.solution) {
    const manifestName = manifestResourceName(appUniqueName(spec));
    if (!declaredWrNames.has(manifestName.toLowerCase())) {
      steps.push({ kind: 'webResource', phase: 'web-resources', label: `web resource ${manifestName} (page manifest)`, target: { name: manifestName } });
    }
  }
  // Global option sets last (before the solution container): every column that bound one lives
  // on a table deleted above, so the shared choice now has no dependents blocking its delete.
  // (A table this run keeps still has its columns - `heldBy`, see tablesHolding.)
  for (const gc of spec.globalChoices || []) {
    const heldBy = choiceHolders.get(gc.name);
    steps.push({ kind: 'globalChoice', phase: 'global-choices', label: `global choice ${gc.name}`, target: { name: gc.name, existing: gc.existing === true }, ...(heldBy ? { heldBy } : {}) });
  }
  if (spec.solution) {
    steps.push({ kind: 'solution', phase: 'solution', label: `solution ${spec.solution.uniqueName}`, target: { uniqueName: spec.solution.uniqueName } });
  }
  return steps;
}


module.exports = { planTeardown, tablesHolding, HELD_BY };
