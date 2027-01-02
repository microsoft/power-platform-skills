'use strict'; // @test area=teardown layer=unit kind=behaviour
// Teardown engine coverage: the pure plan (order + omissions), dry-run purity, and the
// resolve→delete execution against a stateful mock SDK — happy path, not-found skips, the
// table not-found tolerance, appaction cascade 404s, and best-effort continue-on-error.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { planTeardown, runTeardown: engineTeardown, deleteStep, odataStr, KIND_HANDLERS } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-teardown.js'));
const runTeardown = (spec, opts, deps) => engineTeardown(spec, { env: 'https://contoso.crm.dynamics.com', ...opts }, deps);
const { appUniqueName } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-build.js'));
const { SDK_ROLE_MARKER } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { isFormScan, noFormRows } = require('../helpers/form-scan.js');
const pageWorkspaces = [];
function pageWorkspace() {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'contoso-page-teardown-'));
  pageWorkspaces.push(dir);
  return dir;
}
test.after(() => { for (const dir of pageWorkspaces) fs.rmSync(dir, { recursive: true, force: true }); });

const desk = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));

// A spec exercising every teardown kind (app, dashboards, commands, web resources, tables, solution).
function fullSpec() {
  const s = JSON.parse(JSON.stringify(desk));
  s.webResources = [{ name: 'new_ticket.js', type: 'js', content: '' }];
  s.commands = [{ entity: 'new_ticket', label: 'Escalate', library: 'new_ticket.js', function: 'Ticket.escalate' }];
  s.dashboards = [{ name: 'Operations', tiles: [] }];
  return s;
}

// A stateful mock SDK: preload the artifacts that "exist", answer resolveArtifact by kind/identity,
// and mutate on delete. Records every call for order assertions.
function mockSdk(state = {}) {
  const db = {
    appmodules: state.appmodules || {},        // uniquename -> { appmoduleid, name, appModuleIdUnique? }
    dashboards: state.dashboards || {},        // name -> { formid, name }
    appactions: state.appactions || {},        // entity -> [{ appactionid, buttonlabeltext }]
    forms: state.forms || {},                  // `${entity}:${name}` -> { formid, name }
    charts: state.charts || {},                // `${entity}:${name}` -> { savedqueryvisualizationid, name }
    views: state.views || {},                  // `${entity}:${name}` -> { savedqueryid, name }
    relationships: new Set(state.relationships || []), // schemaNames
    webresources: state.webresources || {},    // name -> { webresourceid, name }
    tables: new Set(state.tables || []),       // logical names (custom — created by a build)
    systemTables: new Set(state.systemTables || []), // logical names (non-custom / reused)
    solutions: state.solutions || {},          // uniquename -> { solutionid, uniquename }
    globalchoices: new Set(state.globalchoices || []), // option set names
  };
  const calls = [];

  const resolveArtifact = async (kind, identity) => {
    calls.push({ method: 'resolveArtifact', kind, identity });
    if (kind === 'app') {
      const row = db.appmodules[identity.uniqueName];
      return row ? [{ id: row.appmoduleid, name: row.name, appModuleIdUnique: row.appModuleIdUnique || row.appmoduleidunique }] : [];
    }
    if (kind === 'dashboard') {
      const row = db.dashboards[identity.name];
      return row ? [{ id: row.formid, name: row.name }] : [];
    }
    if (kind === 'command') {
      const acts = db.appactions[identity.entity];
      return (acts && acts.length) ? [{ id: identity.entity, entity: identity.entity }] : [];
    }
    if (kind === 'form') {
      const key = `${identity.entity}:${identity.name}`;
      const row = db.forms[key];
      return row ? [{ id: row.formid, name: row.name }] : [];
    }
    if (kind === 'chart') {
      const key = `${identity.entity}:${identity.name}`;
      const row = db.charts[key];
      return row ? [{ id: row.savedqueryvisualizationid, name: row.name }] : [];
    }
    if (kind === 'view') {
      const key = `${identity.entity}:${identity.name}`;
      const row = db.views[key];
      return row ? [{ id: row.savedqueryid, name: row.name }] : [];
    }
    if (kind === 'webResource') {
      const row = db.webresources[identity.name];
      return row ? [{ id: row.webresourceid, name: row.name }] : [];
    }
    if (kind === 'solution') {
      const row = db.solutions[identity.uniqueName];
      return row ? [{ id: row.solutionid, name: row.uniquename }] : [];
    }
    return [];
  };

  const deleteAppCascade = async (appModuleId, appModuleIdUnique) => {
    calls.push({ method: 'deleteAppCascade', appModuleId, appModuleIdUnique });
    for (const k of Object.keys(db.appmodules)) {
      if (db.appmodules[k].appmoduleid === appModuleId) {
        delete db.appmodules[k];
        return;
      }
    }
  };

  const deleteRemoteArtifact = async (type, id) => {
    calls.push({ method: 'deleteRemoteArtifact', type, id });
    if (type === 'dashboard') {
      for (const k of Object.keys(db.dashboards)) {
        if (db.dashboards[k].formid === id) {
          delete db.dashboards[k];
          return;
        }
      }
    }
    if (type === 'command') {
      // The command api's delete is keyed by ENTITY logical name — it removes every appaction
      // for that entity's command bar in one call (id === entity logical name).
      delete db.appactions[id];
    }
    if (type === 'form') {
      for (const k of Object.keys(db.forms)) {
        if (db.forms[k].formid === id) {
          delete db.forms[k];
          return;
        }
      }
    }
    if (type === 'chart') {
      for (const k of Object.keys(db.charts)) {
        if (db.charts[k].savedqueryvisualizationid === id) {
          delete db.charts[k];
          return;
        }
      }
    }
    if (type === 'view') {
      for (const k of Object.keys(db.views)) {
        if (db.views[k].savedqueryid === id) {
          delete db.views[k];
          return;
        }
      }
    }
  };

  // As the real SDK's deleteRelationship: it looks the relationship up by its schema name first and, finding none, throws its
  // InvalidArgumentError (`code: 'INVALID_ARGUMENT'`, no HTTP status) without sending a delete.
  const deleteRelationship = async (schemaName) => {
    calls.push({ method: 'deleteRelationship', schemaName });
    if (!db.relationships.has(schemaName)) {
      throw Object.assign(new Error(`relationship '${schemaName}' not found`), { code: 'INVALID_ARGUMENT' });
    }
    db.relationships.delete(schemaName);
  };

  const deleteWebResource = async (id) => {
    calls.push({ method: 'deleteWebResource', id });
    for (const k of Object.keys(db.webresources)) {
      if (db.webresources[k].webresourceid === id) {
        delete db.webresources[k];
        return;
      }
    }
  };

  const findTables = async (query, _opts) => {
    calls.push({ method: 'findTables', query });
    const q = String(query).toLowerCase();
    const out = [];
    if (db.tables.has(q)) out.push({ logicalName: q, schemaName: q, entitySetName: `${q}s`, isCustom: true });
    if (db.systemTables.has(q)) out.push({ logicalName: q, schemaName: q, entitySetName: `${q}s`, isCustom: false });
    return out;
  };

  const deleteTable = async (logical) => {
    calls.push({ method: 'deleteTable', logical });
    if (!db.tables.has(logical)) {
      const err = new Error(`Could not find an entity with the specified logical name: ${logical}`);
      err.statusCode = 404;
      throw err;
    }
    db.tables.delete(logical);
    // SDK deleteTable throws a not-found error even on success (cosmetic 404)
    const err = new Error('Could not find an entity with specified id');
    err.statusCode = 404;
    throw err;
  };

  const deleteSolution = async (id) => {
    calls.push({ method: 'deleteSolution', id });
    for (const k of Object.keys(db.solutions)) {
      if (db.solutions[k].solutionid === id) {
        delete db.solutions[k];
        return;
      }
    }
  };

  const deleteGlobalOptionSet = async (name) => {
    calls.push({ method: 'deleteGlobalOptionSet', name });
    if (!db.globalchoices.has(name)) {
      const err = new Error(`Could not find global option set: ${name}`);
      err.statusCode = 404;
      throw err;
    }
    db.globalchoices.delete(name);
  };

  // Form resolution now runs through resolveExistingFormId (type-scoped systemform query), not
  // resolveArtifact. Model it: a `formid eq <id>` lookup echoes the row; an (objecttypecode, name[, type])
  // lookup finds the single form in db.forms. Test forms are all Main (type 2), so type isn't tracked.
  const queryRecords = async (entitySet, opts) => {
    calls.push({ method: 'queryRecords', entitySet });
    const filter = (opts && opts.filter) || '';
    // The app's solution, and which dashboards it holds (componenttype 60). Every dashboard the build
    // creates is added to the app's solution, so each seeded dashboard is a member unless listed in
    // state.foreignDashboards.
    if (entitySet === 'solution') {
      const m = filter.match(/uniquename eq '([^']*)'/);
      const row = m && db.solutions[m[1]];
      return row ? [{ solutionid: row.solutionid }] : [];
    }
    if (entitySet === 'solutioncomponent' && /componenttype eq 60/.test(filter)) {
      return Object.values(db.dashboards).map((d) => d.formid)
        .filter((id) => filter.includes(`objectid eq ${String(id).toLowerCase()}`) && !(state.foreignDashboards || []).includes(id))
        .map((objectid) => ({ objectid }));
    }
    if (entitySet === 'systemform') {
      const idm = filter.match(/formid eq (\S+)/);
      if (idm) {
        for (const k of Object.keys(db.forms)) {
          if (db.forms[k].formid === idm[1]) { const [ent, nm] = k.split(':'); return [{ formid: db.forms[k].formid, objecttypecode: ent, type: 2, name: db.forms[k].name || nm }]; }
        }
        return [];
      }
      const ent = (filter.match(/objecttypecode eq '([^']*)'/) || [])[1];
      const nm = (filter.match(/name eq '([^']*)'/) || [])[1];
      if (ent && nm != null) { const row = db.forms[`${ent}:${nm}`]; return row ? [{ formid: row.formid }] : []; }
    }
    return [];
  };

  return { resolveArtifact, queryRecords, deleteAppCascade, deleteRemoteArtifact, deleteRelationship, deleteWebResource, deleteTable, findTables, deleteSolution, deleteGlobalOptionSet, calls, db };
}

// --- planTeardown (pure) ----------------------------------------------------------------

test('plan is ordered app -> dashboards -> commands -> forms -> charts -> views -> resetDefaultViews -> relationships -> tables -> web-resources -> solution', () => {
  const steps = planTeardown(fullSpec());
  const kinds = steps.map((s) => s.kind);
  // Gap 6: resetDefaultViews steps (drop parent lookups from un-deletable default views) precede the
  // relationships. fullSpec's ticket + comment are 1:N children, so both get a reset step.
  assert.deepStrictEqual(kinds, ['app', 'genpage', 'dashboard', 'commands', 'form', 'form', 'form', 'chart', 'chart', 'view', 'view', 'view', 'resetDefaultViews', 'resetDefaultViews', 'relationship', 'relationship', 'table', 'table', 'table', 'webResource', 'webResource', 'webResource', 'solution']);
});

// Regression (found by LIVE teardown of a self-referencing hierarchy): a 1:N whose referenced and
// referencing tables are the SAME table is removed by the table delete. Deleting it on its own first
// fails — its lookup sits on the same table that hosts the form still referencing it — so teardown
// printed `✗ relationship … referenced by 2 other components` and exited NON-ZERO on a run that then
// deleted the table and left the environment completely clean. Self-referencing hierarchies became a
// mainstream shape once sample data could seed them (#544), so this cry-wolf is now routine.
test('#544 a SELF-referencing relationship is deleted AFTER its table, not before', () => {
  const spec = {
    solution: { uniqueName: 'HierSln', publisherPrefix: 'new' },
    app: { name: 'Hier App' },
    entities: [{ schemaName: 'new_org', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    relationships: [{ type: 'OneToMany', referenced: 'new_org', referencing: 'new_org', lookup: { schemaName: 'new_ParentOrgId' } }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_org' }] }] }] },
  };
  const steps = planTeardown(spec);
  const kinds = steps.map((s) => s.kind);
  const relIdx = kinds.indexOf('relationship');
  const tblIdx = kinds.indexOf('table');
  assert.ok(relIdx !== -1, 'it is still planned — deferring, not skipping, is what keeps it safe');
  assert.ok(tblIdx !== -1 && tblIdx < relIdx, 'the table delete (which cascades it) comes first');
});

// If the table is RETAINED, the deferred delete is what stops the relationship leaking. The spec
// cannot tell a retained table from a deleted one (live discovery also skips non-custom tables),
// which is why this is an ordering change rather than a skip.
test('#544 a self-referencing relationship on an EXISTING (retained) table is still planned', () => {
  const spec = {
    solution: { uniqueName: 'HierSln', publisherPrefix: 'new' },
    app: { name: 'Hier App' },
    entities: [{ schemaName: 'new_org', primaryAttribute: { schemaName: 'new_name' }, columns: [], existing: true }],
    relationships: [{ type: 'OneToMany', referenced: 'new_org', referencing: 'new_org', lookup: { schemaName: 'new_ParentOrgId' } }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_org' }] }] }] },
  };
  assert.strictEqual(planTeardown(spec).filter((s) => s.kind === 'relationship').length, 1);
});

// The `relationship` kind already tolerates not-found, which is what makes the deferral safe when
// the table delete cascaded it away. Asserting it here so a future change to that flag is caught.
test('#544 the relationship kind tolerates not-found (what makes the deferral safe)', () => {
  assert.strictEqual(KIND_HANDLERS.relationship.tolerateNotFound, true);
});

// And a normal two-table relationship is untouched by the narrowing — still BEFORE the tables.
test('#544 a relationship between two DIFFERENT tables is still planned before the tables', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'A' },
    entities: [
      { schemaName: 'new_parent', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
      { schemaName: 'new_child', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'new_parent', referencing: 'new_child', lookup: { schemaName: 'new_ParentId' } }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_parent' }] }] }] },
  };
  const kinds = planTeardown(spec).map((s) => s.kind);
  assert.strictEqual(kinds.filter((k) => k === 'relationship').length, 1);
  assert.ok(kinds.indexOf('relationship') < kinds.indexOf('table'), 'unchanged ordering for a two-table relationship');
});

// Regression (found by live teardown): a table's icon web resource is referenced by the table, so
// it must be planned AFTER the table; and the build's generated default app icon web resource must
// be cleaned up or it leaks as an orphan the spec never declared.
test('a table-icon web resource is torn down AFTER its table, and the generated app icon is cleaned up', () => {
  const spec = {
    solution: { uniqueName: 'IconSln', publisherPrefix: 'new' },
    app: { name: 'Icon App' },
    entities: [{ schemaName: 'new_widget', primaryAttribute: { schemaName: 'new_name' }, columns: [], vectorIcon: 'new_widgeticon.svg' }],
    webResources: [{ name: 'new_widgeticon.svg', type: 'svg', content: '<svg/>' }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_widget' }] }] }] },
  };
  const steps = planTeardown(spec);
  const kinds = steps.map((s) => s.kind);
  const tableIdx = kinds.indexOf('table');
  const firstWrIdx = kinds.indexOf('webResource');
  assert.ok(tableIdx !== -1 && firstWrIdx !== -1, 'both a table and a web resource are planned');
  assert.ok(tableIdx < firstWrIdx, 'web resources are torn down after tables (the table-icon WR is referenced by the table)');
  const wrNames = steps.filter((s) => s.kind === 'webResource').map((s) => s.target.name);
  assert.ok(wrNames.includes('new_widgeticon.svg'), 'the declared table-icon web resource is torn down');
  assert.ok(wrNames.includes(`${appUniqueName(spec)}_icon`), 'the generated default app icon web resource is torn down (no orphan)');
});

// Regression (found by live teardown): a QuickView form referenced by another form's quickViews[]
// must be deleted AFTER its host form. The host embeds a quick-view CONTROL referencing the QV form,
// so deleting the QV form first makes Dataverse 400 ("referenced by 1 other component"); the later
// table cascade does not reliably clean it (a QV form on a surviving/reused table would leak).
test('a QuickView form referenced by another form is torn down AFTER its host form', () => {
  const spec = {
    solution: { uniqueName: 'QvSln', publisherPrefix: 'new' },
    app: { name: 'QV App' },
    entities: [
      { schemaName: 'new_customer', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
      { schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_subject' }, columns: [] },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'new_customer', referencing: 'new_ticket', lookup: { schemaName: 'new_CustomerId', displayName: 'Customer' } }],
    forms: [
      // The QV form is listed BEFORE its host in the spec array — the plan must still order it last.
      { entity: 'new_customer', name: 'Customer QV', formType: 'QuickView' },
      { entity: 'new_ticket', name: 'Ticket Main', formType: 'Main', quickViews: [{ lookup: 'new_customerid', targetEntity: 'new_customer', form: 'Customer QV', label: 'Customer' }] },
    ],
  };
  const formNames = planTeardown(spec).filter((s) => s.kind === 'form').map((s) => s.target.name);
  const hostIdx = formNames.indexOf('Ticket Main');
  const qvIdx = formNames.indexOf('Customer QV');
  assert.ok(hostIdx !== -1 && qvIdx !== -1, 'both forms are planned');
  assert.ok(hostIdx < qvIdx, 'the host form is torn down before the QuickView form it references');
});

test('the generated app-icon teardown step is skipped when the spec sets an explicit app.icon', () => {
  const spec = {
    solution: { uniqueName: 'IconSln2', publisherPrefix: 'new' },
    app: { name: 'Icon App 2', icon: 'new_appicon.png' },
    entities: [{ schemaName: 'new_widget2', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    webResources: [{ name: 'new_appicon.png', type: 'png', contentBase64: '' }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_widget2' }] }] }] },
  };
  const wrNames = planTeardown(spec).filter((s) => s.kind === 'webResource').map((s) => s.target.name);
  assert.ok(!wrNames.includes(`${appUniqueName(spec)}_icon`), 'no generated-icon step when app.icon is explicit');
  assert.ok(wrNames.includes('new_appicon.png'), 'the explicit app.icon WR is still torn down via webResources[]');
});

test('planTeardown SKIPS an external:true web resource (a re-declared shared/referenced nav icon must not be deleted)', () => {
  const spec = {
    solution: { uniqueName: 'IconSln3', publisherPrefix: 'new' },
    app: { name: 'Icon App 3' },
    entities: [{ schemaName: 'new_widget3', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    webResources: [
      { name: 'new_owned.js', type: 'js', content: 'x' },                                   // this app's own → deleted
      { name: 'new_navicon.svg', type: 'svg', contentBase64: 'PHN2Zz4=', external: true },  // re-declared reference → skipped
    ],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_widget3' }] }] }] },
  };
  const wrNames = planTeardown(spec).filter((s) => s.kind === 'webResource').map((s) => s.target.name);
  assert.ok(wrNames.includes('new_owned.js'), 'an owned (non-external) web resource is still torn down');
  assert.ok(!wrNames.includes('new_navicon.svg'), 'an external:true web resource is NOT deleted (fail-safe against a shared resource)');
});

test('planTeardown does NOT schedule the derived generated-app-icon delete when its name collides with an external declared WR (derived cleanup must honor the external skip)', () => {
  const spec = {
    solution: { uniqueName: 'IconSln4', publisherPrefix: 'new' },
    app: { name: 'IconApp4' }, // no app.icon → the generated-icon branch runs
    entities: [{ schemaName: 'new_widget4', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_widget4' }] }] }] },
  };
  const generatedIcon = `${appUniqueName(spec)}_icon`; // the derived generated-app-icon name
  // A shared nav icon happens to be re-declared under exactly the generated-icon name, flagged external.
  spec.webResources = [{ name: generatedIcon, type: 'svg', contentBase64: 'PHN2Zz4=', external: true }];
  const wrSteps = planTeardown(spec).filter((s) => s.kind === 'webResource' && s.target.name === generatedIcon);
  assert.strictEqual(wrSteps.length, 0, 'no delete step for a generated-icon name that is a declared external WR (the loop protected it; the derived branch must not clobber that)');
});

test('teardown computes the SAME publisher-prefixed relationship name as the build for a system-table rel', () => {
  // Build and teardown must agree on the schema name or teardown can't find the relationship. The
  // default name for a 1:N to a system table (systemuser) is auto-prefixed — planTeardown must
  // produce that identical prefixed name (threads spec.solution.publisherPrefix, like the build).
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'contoso' },
    entities: [
      { schemaName: 'systemuser', primaryAttribute: { schemaName: 'fullname' } },
      { schemaName: 'contoso_teammember', primaryAttribute: { schemaName: 'contoso_name' } },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'systemuser', referencing: 'contoso_teammember', lookup: { schemaName: 'contoso_LinkedUserId', displayName: 'Linked User' } }],
  };
  const relStep = planTeardown(spec).find((s) => s.kind === 'relationship');
  assert.ok(relStep, 'a relationship teardown step exists');
  assert.strictEqual(relStep.target.schemaName, 'contoso_systemuser_teammember');
});

test('plan places global choices after tables and before the solution container', () => {
  const s = fullSpec();
  s.globalChoices = [{ name: 'new_severity', displayName: 'Severity', options: ['Low', 'High'] }];
  const kinds = planTeardown(s).map((x) => x.kind);
  const lastTable = kinds.lastIndexOf('table');
  const gc = kinds.indexOf('globalChoice');
  const sol = kinds.indexOf('solution');
  assert.ok(gc > lastTable, 'global choice deleted after the last table (no column still binds it)');
  assert.ok(sol > gc, 'solution container removed after its global choices');
});

test('runTeardown deletes declared global choices by name (tolerating an already-gone one)', async () => {
  const s = { solution: { uniqueName: 'S' }, entities: [], relationships: [],
    globalChoices: [{ name: 'new_present', options: ['a'] }, { name: 'new_absent', options: ['b'] }] };
  const sdk = mockSdk({ solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } }, globalchoices: ['new_present'] });
  const res = await runTeardown(s, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, 'a missing global choice is tolerated (not a failure)');
  const gcCalls = sdk.calls.filter((c) => c.method === 'deleteGlobalOptionSet').map((c) => c.name);
  assert.deepStrictEqual(gcCalls, ['new_present', 'new_absent'], 'both declared choices attempted');
  assert.strictEqual(sdk.db.globalchoices.has('new_present'), false, 'present choice deleted');
  assert.deepStrictEqual(res.deleted.globalChoice, ['new_present'], 'only the choice that was there is counted as deleted');
  assert.ok(res.skipped.includes('global choice new_absent'), 'the absent one is a step that found nothing');
});

test('deleteStep skips a system view that cannot be deleted (best-effort, no throw)', async () => {
  const sdk = { deleteRemoteArtifact: async () => { const e = new Error('System-defined views cannot be deleted. SavedQuery Active X cannot be deleted.'); e.statusCode = 400; throw e; } };
  const { deletedIds, skippedIds } = await deleteStep(sdk, KIND_HANDLERS.view, [{ id: 'v1', name: 'Active X' }]);
  assert.deepStrictEqual(deletedIds, [], 'undeletable system view is not counted as deleted and does not throw');
  assert.deepStrictEqual(skippedIds, ['v1'], 'undeletable system view is recorded as skipped');
});

test('deleteStep tolerates a relationship already-gone 400 ("...but 0 were found") as deleted', async () => {
  const sdk = { deleteRelationship: async () => { const e = new Error('There should be one and only one relationship related to the entity relationship with id cb989759-967a-f111-9d0f-7ced8d711dbf, but 0 were found'); e.statusCode = 400; throw e; } };
  const { deletedIds, skippedIds } = await deleteStep(sdk, KIND_HANDLERS.relationship, [{ id: 'new_a_new_b', schemaName: 'new_a_new_b' }]);
  assert.deepStrictEqual(deletedIds, ['new_a_new_b'], 'an already-gone relationship (0 were found) is counted as deleted, not thrown');
  assert.deepStrictEqual(skippedIds, [], 'not recorded as undeletable');
});

test('deleteStep does NOT swallow a dependency block ("referenced by N components") — it surfaces', async () => {
  const sdk = { deleteWebResource: async () => { const e = new Error('The WebResource component cannot be deleted because it is referenced by 3 other components.'); e.statusCode = 400; throw e; } };
  await assert.rejects(
    () => deleteStep(sdk, KIND_HANDLERS.webResource, [{ id: 'wr1', name: 'x.js' }]),
    /referenced by 3 other components/,
    'a real dependency failure must not be silently tolerated as "undeletable"'
  );
});

// A blocked relationship delete must name what is holding it. Dataverse returns only a COUNT, which
// is a dead end on the retained-table path (`existing: true`), where the blocker is typically a form
// the build authored but the CURRENT spec no longer declares — so teardown cannot plan its deletion.
function dependencyBlockSdk({ dataverse } = {}) {
  return {
    deleteRelationship: async () => {
      const e = new Error('The EntityRelationship(cc5fe264-1fb1-f111-aaad-70a8a59c16bf) component cannot be deleted because it is referenced by 2 other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest.');
      e.statusCode = 400;
      throw e;
    },
    ...(dataverse ? { dataverse } : {}),
  };
}

test('a dependency-blocked relationship names the blocking components instead of just a count', async () => {
  // Mirrors the live shapes: RelationshipDefinitions resolves the MetadataId, the dependency read
  // returns componenttype 60 (SystemForm), and the form's name comes from `systemforms`.
  const seen = [];
  const dataverse = {
    get: async (p) => {
      seen.push(p);
      if (p.startsWith('/RelationshipDefinitions')) return { status: 200, body: { value: [{ MetadataId: 'cc5fe264-1fb1-f111-aaad-70a8a59c16bf' }] } };
      if (p.startsWith('/RetrieveDependenciesForDelete')) return { status: 200, body: { value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: '5bebe418-1cbd-47c9-91b3-c5a3a31edcb2' }] } };
      if (p.startsWith('/systemforms(')) return { status: 200, body: { name: 'Self Ref Acct Form' } };
      return { status: 404, body: null };
    },
  };
  await assert.rejects(
    () => deleteStep(dependencyBlockSdk({ dataverse }), KIND_HANDLERS.relationship, [{ id: 'pp668_account_account', schemaName: 'pp668_account_account' }]),
    (err) => {
      assert.match(err.message, /referenced by 2 other components/, 'keeps the platform text so isDependencyBlocked still matches');
      assert.match(err.message, /Still referenced by: form "Self Ref Acct Form" \(5bebe418-1cbd-47c9-91b3-c5a3a31edcb2\)/);
      assert.match(err.message, /re-run teardown/, 'tells the operator what to do next');
      return true;
    }
  );
  assert.ok(seen.some((p) => p.includes("SchemaName eq 'pp668_account_account'")), 'resolves the relationship by schema name');
  assert.ok(seen.some((p) => p.includes('ComponentType=10')), 'asks for EntityRelationship dependencies');
});

test('the dependency diagnostic is fail-quiet: without a raw client the platform error is unchanged', async () => {
  // Diagnostics layered on an already-failing delete must never replace a real error with a worse
  // one, so an SDK with no `dataverse` (older callers, unit-test doubles) rethrows verbatim.
  await assert.rejects(
    () => deleteStep(dependencyBlockSdk(), KIND_HANDLERS.relationship, [{ id: 'r1', schemaName: 'r1' }]),
    (err) => {
      assert.match(err.message, /referenced by 2 other components/);
      assert.ok(!/Still referenced by/.test(err.message), 'no half-built diagnostic is appended');
      return true;
    }
  );
});

test('the dependency diagnostic falls back to the raw error when the dependency read fails', async () => {
  const dataverse = { get: async () => { throw new Error('metadata read unavailable'); } };
  await assert.rejects(
    () => deleteStep(dependencyBlockSdk({ dataverse }), KIND_HANDLERS.relationship, [{ id: 'r1', schemaName: 'r1' }]),
    (err) => {
      assert.match(err.message, /referenced by 2 other components/);
      assert.ok(!/metadata read unavailable/.test(err.message), 'the diagnostic failure never masks the real one');
      return true;
    }
  );
});

test('KIND_HANDLERS.form resolve is type-scoped so teardown never deletes a same-named sibling of another type', async () => {
  const queries = [];
  const sdk = {
    queryRecords: async (e, o) => { if (e === 'systemform') { queries.push((o || {}).filter || ''); return [{ formid: 'main-1' }]; } return []; },
    deleteRemoteArtifact: async () => {}, updateRecord: async () => {},
  };
  const items = await KIND_HANDLERS.form.resolve(sdk, { name: 'Information', entity: 'zava_javavendor', formType: 'Main', isMain: true });
  assert.deepStrictEqual(items, [{ id: 'main-1', name: 'Information', entity: 'zava_javavendor', isMain: true }], 'resolves exactly ONE form (the Main), not every same-named row');
  assert.match(queries[0], /objecttypecode eq 'zava_javavendor' and name eq 'Information' and type eq 2/, 'the teardown lookup is type-scoped (Main=2) — a same-named Quick View / Card is never resolved for deletion');
});

test('runTeardown tolerates a 400 "entity not found in MetadataCache" when resolving forms for an uncreated table', async () => {
  const sdk = {
    // Form resolution now runs through resolveExistingFormId → queryRecords('systemform'); an uncreated
    // table's metadata read 400s there, which teardown must tolerate (skip the step), not fail on.
    queryRecords: async (entitySet) => { if (entitySet === 'systemform') { const e = new Error("The entity with a name = 'new_ghost' was not found in the MetadataCache"); e.statusCode = 400; throw e; } return []; },
    resolveArtifact: async (kind) => (kind === 'solution' ? [{ id: 'sol-1', name: 'S' }] : []),
    deleteSolution: async () => {},
    deleteTable: async () => { const e = new Error('Could not find an entity'); e.statusCode = 404; throw e; },
  };
  const spec = { solution: { uniqueName: 'S' },
    entities: [{ schemaName: 'new_ghost', displayName: 'Ghost', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    forms: [{ entity: 'new_ghost', name: 'Ghost Form' }], relationships: [] };
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, 'entity-not-found during resolve is tolerated, not a failure');
  assert.ok(res.skipped.includes('form "Ghost Form" (new_ghost)'), 'the form step was skipped');
});

test('tables are torn down children-first (reverse topological order)', () => {
  const steps = planTeardown(desk).filter((s) => s.kind === 'table').map((s) => s.target.logical);
  // relationships: customer -> ticket -> comment ; teardown deletes comment, ticket, then customer.
  assert.deepStrictEqual(steps, ['new_comment', 'new_ticket', 'new_customer']);
});

test('plan omits sections the spec does not declare', () => {
  const steps = planTeardown({ solution: { uniqueName: 'S', publisherPrefix: 'new' }, entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' } }] });
  assert.deepStrictEqual(steps.map((s) => s.kind), ['table', 'solution']);
});

test('app target uses the derived app uniquename, solution target the solution uniquename', () => {
  const steps = planTeardown(desk);
  const app = steps.find((s) => s.kind === 'app');
  const sol = steps.find((s) => s.kind === 'solution');
  assert.strictEqual(app.target.uniqueName, 'new_supportdesk'); // `${prefix}_${name}` sanitized+lowercased
  assert.strictEqual(sol.target.uniqueName, 'ContosoSupportDesk');
});

// --- app teardown (via resolveArtifact + deleteAppCascade) ------------------------------

test('app teardown resolves via resolveArtifact and delegates the full cascade to deleteAppCascade', async () => {
  const cascadeCalls = [];
  const sdk = {
    resolveArtifact: async (kind, identity) => {
      if (kind === 'app') return [{ id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }];
      return [];
    },
    deleteAppCascade: async (appModuleId, appModuleIdUnique) => { cascadeCalls.push({ appModuleId, appModuleIdUnique }); },
  };
  const h = KIND_HANDLERS.app;
  const items = await h.resolve(sdk, { uniqueName: 'new_a' });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].id, 'app-1');
  assert.strictEqual(items[0].appModuleIdUnique, 'u-1');
  await h.del(sdk, items[0]);
  assert.strictEqual(cascadeCalls.length, 1, 'deleteAppCascade called once');
  assert.strictEqual(cascadeCalls[0].appModuleId, 'app-1', 'app module id passed');
  assert.strictEqual(cascadeCalls[0].appModuleIdUnique, 'u-1', 'unique id passed (deleteAppCascade removes the sitemap; generative pages are a separate step)');
});

test('app teardown skips when app not found (resolve returns [])', async () => {
  const cascadeCalls = [];
  const sdk = {
    resolveArtifact: async () => [],
    deleteAppCascade: async (...args) => { cascadeCalls.push(args); },
  };
  const h = KIND_HANDLERS.app;
  const items = await h.resolve(sdk, { uniqueName: 'new_a' });
  assert.strictEqual(items.length, 0, 'empty resolve when app not found');
  assert.strictEqual(cascadeCalls.length, 0, 'no cascade when resolve returns []');
});

// deleteAppCascade now returns a structured { success, deleted, failures } result (older vendored
// bundles returned void). The app `del` handler must surface a GENUINE child-cleanup failure as a
// thrown error (so the teardown reports ok=false with the leftover), tolerate a not-found child
// failure (already cascaded away — not a leftover), and stay backward-compatible with a void return.
test('app teardown surfaces a genuine deleteAppCascade cascade failure (orphaned sitemap/genpage) as a thrown error', async () => {
  const sdk = {
    deleteAppCascade: async () => ({
      success: false,
      deleted: [{ type: 'app', id: 'app-1' }],
      failures: [{ operation: 'delete', type: 'sitemap', id: 'sm-1', error: new Error('server exploded') }],
    }),
  };
  await assert.rejects(
    () => KIND_HANDLERS.app.del(sdk, { id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }),
    /orphaned rows remain.*sitemap sm-1: server exploded/,
    'a real child-cleanup failure must be surfaced, not swallowed'
  );
});

test('app teardown tolerates a not-found deleteAppCascade child failure (already cascaded away)', async () => {
  const notFound = new Error('sitemap not found');
  notFound.statusCode = 404;
  const sdk = {
    deleteAppCascade: async () => ({
      success: false,
      deleted: [{ type: 'app', id: 'app-1' }],
      failures: [{ operation: 'delete', type: 'sitemap', id: 'sm-1', error: notFound }],
    }),
  };
  await assert.doesNotReject(
    () => KIND_HANDLERS.app.del(sdk, { id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }),
    'a not-found child (already gone) is not a leftover and must not fail the step'
  );
});

test('app teardown treats a clean deleteAppCascade result and a void return alike (no throw)', async () => {
  const cleanSdk = { deleteAppCascade: async () => ({ success: true, deleted: [{ type: 'app', id: 'app-1' }], failures: [] }) };
  const voidSdk = { deleteAppCascade: async () => undefined }; // older bundle contract
  await assert.doesNotReject(() => KIND_HANDLERS.app.del(cleanSdk, { id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }));
  await assert.doesNotReject(() => KIND_HANDLERS.app.del(voidSdk, { id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }));
});

test('runTeardown reports ok=false and records the app step when a deleteAppCascade child cleanup fails, but continues to later steps', async () => {
  const solutionDeletes = [];
  const sdk = {
    resolveArtifact: async (kind) => {
      if (kind === 'app') return [{ id: 'app-1', name: 'A', appModuleIdUnique: 'u-1' }];
      if (kind === 'solution') return [{ id: 'sol-1', name: 'ContosoApp' }];
      return [];
    },
    deleteAppCascade: async () => ({
      success: false,
      deleted: [{ type: 'app', id: 'app-1' }],
      failures: [{ operation: 'delete', type: 'genPage', id: 'gp-1', error: new Error('locked') }],
    }),
    deleteSolution: async (id) => { solutionDeletes.push(id); },
  };
  const spec = { app: { name: 'A' }, solution: { uniqueName: 'ContosoApp', publisherPrefix: 'new' } };
  const events = [];
  const r = await runTeardown(spec, { apply: true }, { sdk, emit: (e) => events.push(e) });
  assert.strictEqual(r.ok, false, 'a cascade child-cleanup failure makes the whole run not-ok');
  assert.ok(r.errors.some((e) => /app module "A"/.test(e.step || '') && /genPage gp-1: locked/.test(e.message)), 'the app step error names the orphaned genPage');
  assert.ok(events.some((e) => e.phase === 'app' && e.status === 'error'), 'the app step emits an error status');
  // Best-effort: the run carried on past the app failure to the solution step — which, after a failed
  // step, keeps the solution so a re-run can still tell the app's dashboards apart (see below).
  assert.ok(events.some((e) => e.phase === 'solution' && e.status === 'skip' && e.skip === 'kept'), 'the solution step was reached and deliberately kept');
  assert.deepStrictEqual(solutionDeletes, [], 'the solution survives for the re-run');
});

// A main form the build promoted to the entity default (Gap 2) can't be deleted until a stock form
// is restored as the active default. The form handler reverses that before deleting.
test('form teardown restores a stock main form (reactivate + re-default) BEFORE deleting a promoted main form', async () => {
  const calls = [];
  const sdk = {
    queryRecords: async (e) => { calls.push(['queryRecords', e]); return [{ formid: 'ours', formactivationstate: 1, isdefault: true }, { formid: 'stock', formactivationstate: 0, isdefault: false }]; },
    updateRecord: async (e, id, data) => { calls.push(['updateRecord', id, data]); },
    deleteRemoteArtifact: async (t, id) => { calls.push(['delete', id]); },
  };
  await KIND_HANDLERS.form.del(sdk, { id: 'ours', name: 'F', entity: 'new_x', isMain: true });
  assert.ok(calls.some((c) => c[0] === 'updateRecord' && c[1] === 'stock' && c[2].formactivationstate === 1), 'the deactivated stock form is reactivated');
  assert.ok(calls.some((c) => c[0] === 'updateRecord' && c[1] === 'stock' && c[2].isdefault === true), 'the stock form is re-defaulted (demoting ours)');
  const reIdx = calls.findIndex((c) => c[0] === 'updateRecord' && c[2].isdefault === true);
  const delIdx = calls.findIndex((c) => c[0] === 'delete');
  assert.ok(reIdx !== -1 && reIdx < delIdx, 'the stock form is restored before our form is deleted');
});

test('form teardown of a non-main form does not touch systemform default/activation', async () => {
  const calls = [];
  const sdk = {
    queryRecords: async () => { calls.push('q'); return []; },
    updateRecord: async () => { calls.push('u'); },
    deleteRemoteArtifact: async () => { calls.push('d'); },
  };
  await KIND_HANDLERS.form.del(sdk, { id: 'qc', name: 'QC', entity: 'new_x', isMain: false });
  assert.deepStrictEqual(calls, ['d'], 'only the delete runs for a non-main (quick-create/quick-view) form');
});

// Gap 6: before deleting a relationship, teardown resets the child entity's un-deletable default
// views to a lookup-free column set (they'd otherwise block the relationship delete).
test('resetDefaultViews resets an entity\'s default views to the given (lookup-free) column set via enrichDefaultViews', async () => {
  const calls = [];
  const sdk = { enrichDefaultViews: async (logical, cols) => { calls.push({ logical, cols }); return { updated: [] }; } };
  await KIND_HANDLERS.resetDefaultViews.del(sdk, { id: 'new_task', cols: [{ name: 'new_name', width: 300, order: 0 }] });
  assert.strictEqual(calls.length, 1, 'the default views are reset once');
  assert.strictEqual(calls[0].logical, 'new_task');
  assert.ok(!calls[0].cols.some((c) => c.name === 'new_projectid'), 'reset to a column set without the parent lookup');
});

test('planTeardown adds a resetDefaultViews step only for entities that have a 1:N parent lookup', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' },
    entities: [
      { schemaName: 'new_project', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
      { schemaName: 'new_task', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'new_project', referencing: 'new_task', lookup: { schemaName: 'new_ProjectId' } }],
  };
  const resets = planTeardown(spec).filter((s) => s.kind === 'resetDefaultViews').map((s) => s.target.entityLogical);
  assert.deepStrictEqual(resets, ['new_task'], 'only the child (referencing) entity needs its default views reset');
});

// The dashboard lookup is by NAME, so it can return other apps' dashboards. Deleting every match took
// those with it. Ownership now comes from the app's solution: only the dashboards it holds are deleted,
// and with no real solution to ask none is.
test('teardown deletes only the dashboards the app\'s solution holds, never another app\'s namesake', async () => {
  const spec = { solution: { uniqueName: 'ContosoSln', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [], dashboards: [{ name: 'Operations', tiles: [] }] };
  const run = async (ids, { inSolution, solutionExists = true, failRead = false, failLookup = false, sln, noSolution = false } = {}) => {
    const deleted = [];
    const events = [];
    const sdk = {
      resolveArtifact: async (kind) => {
        if (failLookup && kind === 'dashboard') throw new Error(failLookup);
        return kind === 'dashboard' ? ids.map((id) => ({ id, name: 'Operations' })) : kind === 'solution' ? [{ id: '00000000-0000-4000-8000-000000000100', name: 'ContosoSln' }] : [];
      },
      deleteRemoteArtifact: async (type, id) => { deleted.push(id); },
      deleteAppCascade: async () => {},
      deleteSolution: async (id) => { deleted.push(`solution ${id}`); },
      queryRecords: async (set, opts) => {
        if (failRead && set === 'solutioncomponent') throw new Error(failRead);
        if (set === 'solution') return solutionExists ? [{ solutionid: '00000000-0000-4000-8000-000000000100' }] : [];
        if (set === 'solutioncomponent') return (inSolution || []).filter((id) => opts.filter.includes(`objectid eq ${id}`)).map((objectid) => ({ objectid }));
        return [];
      },
    };
    const which = noSolution ? { app: spec.app, entities: [], dashboards: spec.dashboards } : sln ? { ...spec, solution: { ...spec.solution, uniqueName: sln } } : spec;
    const r = await runTeardown(which, { apply: true }, { sdk, emit: (e) => events.push(e) });
    const skip = events.find((e) => e.status === 'skip' && /^dashboard "Operations"/.test(e.label));
    return { deleted: deleted.filter((d) => !/^solution /.test(d)), skip, r, events, solutionDeleted: deleted.includes('solution 00000000-0000-4000-8000-000000000100') };
  };
  assert.deepStrictEqual((await run(['00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000102'], { inSolution: ['00000000-0000-4000-8000-000000000102'] })).deleted, ['00000000-0000-4000-8000-000000000102'], 'the namesake outside the solution survives');
  assert.deepStrictEqual((await run(['00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000104'], { inSolution: ['00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000104'] })).deleted, ['00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000104'], 'every one the solution holds is this app\'s');
  const foreign = await run(['00000000-0000-4000-8000-000000000101'], { inSolution: [] });
  assert.deepStrictEqual(foreign.deleted, [], 'a lone namesake the solution does not hold is not this build\'s');
  assert.ok(foreign.skip && /none is in this app's solution 'ContosoSln'/.test(foreign.skip.label) && foreign.skip.skip === 'kept', JSON.stringify(foreign.skip));
  // An unreadable solution proves nothing, so nothing is deleted — and it is a FAILED step, not a skip.
  // As a skip it left no error behind, so the solution step then deleted the one thing a re-run needs to
  // tell this app's dashboards from same-named ones. A read error that says "not found" (a proxy's 404)
  // must not slip through runTeardown's not-found shortcut either.
  for (const failRead of ['HTTP 503', 'HTTP 404 Not Found']) {
    const unreadable = await run(['00000000-0000-4000-8000-000000000102'], { inSolution: ['00000000-0000-4000-8000-000000000102'], failRead });
    assert.deepStrictEqual(unreadable.deleted, [], `${failRead}: nothing is deleted`);
    assert.strictEqual(unreadable.r.ok, false, `${failRead}: the step fails`);
    assert.ok(unreadable.r.errors.some((e) => /^dashboard "Operations"/.test(e.step) && e.message.includes(`could not read solution 'ContosoSln'`) && e.message.includes(failRead)), JSON.stringify(unreadable.r.errors));
    assert.strictEqual(unreadable.skip, undefined, `${failRead}: not reported as a skip`);
    assert.strictEqual(unreadable.solutionDeleted, false, `${failRead}: the solution survives for the re-run`);
    assert.ok(unreadable.events.some((e) => e.phase === 'solution' && e.status === 'skip' && e.skip === 'kept' && /kept — 1 earlier step\(s\) failed/.test(e.label)), JSON.stringify(unreadable.events.filter((e) => e.phase === 'solution')));
  }
  // …and so does a failed NAME lookup, which a "not found" in its message made look like an absent dashboard.
  const lookup = await run(['00000000-0000-4000-8000-000000000102'], { inSolution: ['00000000-0000-4000-8000-000000000102'], failLookup: 'HTTP 404 Not Found' });
  assert.deepStrictEqual(lookup.deleted, [], 'a failed lookup deletes nothing');
  assert.ok(lookup.r.errors.some((e) => /^dashboard "Operations"/.test(e.step) && e.message.includes("could not look up dashboards named 'Operations'")), JSON.stringify(lookup.r.errors));
  assert.strictEqual(lookup.solutionDeleted, false, 'and the solution survives for the re-run');
  assert.strictEqual((await run(['00000000-0000-4000-8000-000000000102'], { inSolution: ['00000000-0000-4000-8000-000000000102'] })).solutionDeleted, true, 'a readable solution is still deleted once every step succeeds');
  // The named solution is gone (e.g. a re-run after a completed teardown): a lone namesake can only
  // be somebody else's now, so it is kept — the name posture would have deleted it.
  const gone = await run(['00000000-0000-4000-8000-000000000101'], { solutionExists: false });
  assert.deepStrictEqual(gone.deleted, []);
  assert.match(gone.skip.label, /solution 'ContosoSln' no longer exists/);
  // No real solution to ask — the built-in container a download may leave in the spec holds every
  // dashboard, so it proves nothing. A lone match used to be deleted here, and a re-run after this
  // app's own was gone then deleted another app's namesake; now none is deleted, single or several.
  const lone = await run(['00000000-0000-4000-8000-000000000103'], { sln: 'Default' });
  assert.deepStrictEqual(lone.deleted, [], 'a lone match may be another app\'s namesake');
  assert.ok(lone.skip && lone.skip.skip === 'kept' && /solution 'Default' is a built-in container that holds every dashboard/.test(lone.skip.label), JSON.stringify(lone.skip));
  assert.deepStrictEqual((await run(['00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000104'], { sln: 'Default' })).deleted, [], 'several cannot be told apart either');
  const unnamed = await run(['00000000-0000-4000-8000-000000000103'], { noSolution: true });
  assert.deepStrictEqual(unnamed.deleted, []);
  assert.match(unnamed.skip.label, /this spec names no solution, so nothing proves a dashboard named 'Operations' is this app's/);
});

// AB#6726727: a downloaded spec pins the dashboard it was read from, and the build binds it by that id —
// so after a rename in the designer the spec's name finds nothing, but the dashboard is still this
// spec's. Teardown finds it by the pin too, as a CANDIDATE: the solution still decides.
test('teardown finds a pinned dashboard renamed since the download, and still asks the solution', async () => {
  const PIN = 'aaaa1111-2222-3333-4444-555566667777';
  const OTHER = 'bbbb1111-2222-3333-4444-555566667777';
  const spec = { solution: { uniqueName: 'ContosoSln', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [],
    dashboards: [{ name: 'Command Center - Event operations', dashboardId: PIN, tiles: [] }] };
  const run = async ({ inSolution, pinned = { formid: PIN, name: 'Event operations', type: 0 }, failPin = false, byName = [] }) => {
    const deleted = [];
    const sdk = {
      resolveArtifact: async (kind) => (kind === 'solution' ? [{ id: '00000000-0000-4000-8000-000000000100', name: 'ContosoSln' }] : kind === 'dashboard' ? byName : []),
      deleteRemoteArtifact: async (type, id) => { deleted.push(id); },
      deleteAppCascade: async () => {},
      deleteSolution: async () => {},
      queryRecords: async (set, opts) => {
        if (set === 'systemform' && opts.filter === `formid eq ${PIN}`) { if (failPin) throw new Error('HTTP 503'); return pinned ? [pinned] : []; }
        if (set === 'solution') return [{ solutionid: '00000000-0000-4000-8000-000000000100' }];
        if (set === 'solutioncomponent') return inSolution.filter((id) => opts.filter.includes(`objectid eq ${id}`)).map((objectid) => ({ objectid }));
        return [];
      },
    };
    const r = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
    return { deleted, r };
  };
  assert.deepStrictEqual((await run({ inSolution: [PIN] })).deleted, [PIN], 'found by its pin, deleted because the solution holds it');
  assert.deepStrictEqual((await run({ inSolution: [] })).deleted, [], 'a pin is not proof of ownership on its own');
  // A resolving pin is the ONLY candidate: another dashboard that has since been given the old name —
  // even one in the same solution — is not this spec's, and build and verify would not pick it either.
  const reused = await run({ inSolution: [PIN, OTHER], byName: [{ id: OTHER, name: 'Command Center - Event operations' }] });
  assert.deepStrictEqual(reused.deleted, [PIN]);
  // A pin this environment does not have: the name decides, as it does for the build.
  assert.deepStrictEqual((await run({ inSolution: [OTHER], pinned: null, byName: [{ id: OTHER, name: 'Command Center - Event operations' }] })).deleted, [OTHER]);
  assert.deepStrictEqual((await run({ inSolution: [PIN], pinned: null })).deleted, [], 'no pin row and no name match: nothing');
  const failed = await run({ inSolution: [PIN], failPin: true });
  assert.deepStrictEqual(failed.deleted, []);
  assert.ok(failed.r.errors.some((e) => /could not look up the dashboard pinned as 'Command Center - Event operations'/.test(e.message)), JSON.stringify(failed.r.errors));
});

// The solution is what a re-run asks to tell this app's dashboards from same-named ones. Deleted after
// a failed step, it left the retry nothing to prove them by: the retry kept them for good, and their
// tiles then blocked the chart and view deletes on every later run. So a teardown with a failed step
// keeps it; a clean one still deletes it.
test('teardown keeps the solution while an earlier step failed, so a re-run can still tell which dashboards are the app\'s', async () => {
  const spec = { solution: { uniqueName: 'ContosoSln', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [], dashboards: [{ name: 'Operations', tiles: [] }] };
  const run = async (failDashboard) => {
    const calls = [];
    const events = [];
    const sdk = {
      resolveArtifact: async (kind) => (kind === 'dashboard' ? [{ id: '00000000-0000-4000-8000-000000000102', name: 'Operations' }] : kind === 'solution' ? [{ id: '00000000-0000-4000-8000-000000000100', name: 'ContosoSln' }] : []),
      deleteRemoteArtifact: async (type, id) => { calls.push(`delete ${type} ${id}`); if (failDashboard) throw new Error('HTTP 429 Too Many Requests'); },
      deleteAppCascade: async () => {},
      deleteSolution: async (id) => { calls.push(`delete solution ${id}`); },
      queryRecords: async (set, opts) => {
        if (set === 'solution') return [{ solutionid: '00000000-0000-4000-8000-000000000100' }];
        if (set === 'solutioncomponent') return opts.filter.includes('objectid eq 00000000-0000-4000-8000-000000000102') ? [{ objectid: '00000000-0000-4000-8000-000000000102' }] : [];
        return [];
      },
    };
    const r = await runTeardown(spec, { apply: true }, { sdk, emit: (e) => events.push(e) });
    return { r, calls, solutionSkip: events.find((e) => e.status === 'skip' && /^solution ContosoSln/.test(e.label)) };
  };
  const failed = await run(true);
  assert.strictEqual(failed.r.ok, false);
  assert.ok(!failed.calls.includes('delete solution 00000000-0000-4000-8000-000000000100'), 'the solution survives a failed step');
  assert.ok(failed.solutionSkip && failed.solutionSkip.skip === 'kept' && /kept — 1 earlier step\(s\) failed/.test(failed.solutionSkip.label), JSON.stringify(failed.solutionSkip));
  const clean = await run(false);
  assert.strictEqual(clean.r.ok, true, JSON.stringify(clean.r.errors));
  assert.ok(clean.calls.includes('delete solution 00000000-0000-4000-8000-000000000100'), 'a clean teardown still deletes it');
});

// A built-in container is never deleted and proves nothing about ownership, so after a failed step it
// keeps its own skip reason — "kept for the re-run" would promise evidence it cannot give.
test('a built-in solution keeps its own skip after a failed step, never the "kept for a re-run" one', async () => {
  const sdk = mockSdk({ webresources: { 'new_ticket.js': { webresourceid: 'wr-1', name: 'new_ticket.js' } }, tables: ['new_customer', 'new_ticket', 'new_comment'] });
  sdk.deleteWebResource = async () => { throw new Error('boom'); };
  const spec = fullSpec();
  spec.solution = { ...spec.solution, uniqueName: 'Default' };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(r.skipped.includes('solution Default (restricted system solution)'), JSON.stringify(r.skipped));
  assert.ok(!r.skipped.some((s) => /re-run needs this solution/.test(s)));
});

// The name lookup reads one page of ten; the app's own dashboard can sort beyond it (see
// findDashboardsByName). Teardown must still find — and delete — it.
test('teardown deletes the app\'s dashboard even when it sorts beyond the first lookup page', async () => {
  const spec = { solution: { uniqueName: 'ContosoSln', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [], dashboards: [{ name: 'Operations', tiles: [] }] };
  const foreign = Array.from({ length: 10 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000020${i}`, name: 'Operations' }));
  const deleted = [];
  const sdk = {
    resolveArtifact: async (kind) => (kind === 'dashboard' ? foreign : []),
    deleteRemoteArtifact: async (type, id) => { deleted.push(id); },
    deleteAppCascade: async () => {},
    queryRecords: async (set, opts) => {
      if (set === 'systemform') return [...foreign, { id: '00000000-0000-4000-8000-000000000102' }].map((d) => ({ formid: d.id, name: 'Operations' }));
      if (set === 'solution') return [{ solutionid: '00000000-0000-4000-8000-000000000100' }];
      if (set === 'solutioncomponent') return opts.filter.includes('objectid eq 00000000-0000-4000-8000-000000000102') ? [{ objectid: '00000000-0000-4000-8000-000000000102' }] : [];
      return [];
    },
  };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.deepStrictEqual(deleted, ['00000000-0000-4000-8000-000000000102'], JSON.stringify(r.skipped));
});

// #587 item 6: `existing: true` is ONE ownership policy across tables, relationships and global
// choices. A download flags everything it recovers that way because it cannot prove this build created
// it — but only tables were protected, so tearing down a downloaded spec still deleted their
// relationships (removing the lookup column, and its data, from a table teardown RETAINS) and their
// possibly-shared global option sets.
const ownershipSpec = (flag) => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' },
  entities: [
    { schemaName: 'new_project', ...(flag ? { existing: true } : {}), primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_stage', displayName: 'Stage', type: 'Choice', globalChoice: 'new_stage' }] },
    { schemaName: 'new_task', ...(flag ? { existing: true } : {}), primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_due', displayName: 'Due', type: 'DateTime' }] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'new_project', referencing: 'new_task', lookup: { schemaName: 'new_ProjectId' }, ...(flag ? { existing: true } : {}) },
    { type: 'ManyToMany', entity1: 'new_project', entity2: 'new_task', ...(flag ? { existing: true } : {}) },
  ],
  globalChoices: [{ name: 'new_stage', options: ['Plan', 'Build'], ...(flag ? { existing: true } : {}) }],
});
const ownershipRun = async (flag) => {
  const sdk = mockSdk({ tables: ['new_project', 'new_task'], relationships: ['new_project_new_task', 'new_new_project_new_task'], globalchoices: ['new_stage'] });
  sdk.enrichDefaultViews = async (logical) => { sdk.calls.push({ method: 'enrichDefaultViews', logical }); return { updated: [] }; };
  const events = [];
  await runTeardown(ownershipSpec(flag), { apply: true }, { sdk, emit: (e) => events.push(e) });
  return { sdk, events };
};

test('teardown retains relationships and global choices flagged existing, exactly like tables (#587 item 6)', async () => {
  const { sdk, events } = await ownershipRun(true);
  const writes = sdk.calls.filter((c) => /^(delete|enrich)/.test(c.method)).map((c) => c.method);
  assert.deepStrictEqual(writes.filter((m) => m !== 'deleteAppCascade' && m !== 'deleteSolution'), [],
    'nothing the download recovered may be deleted — nor may a retained table\'s default views be rewritten');
  for (const prefix of ['relationship ', 'global choice ', 'table ']) {
    // Events carry the skip reason inside the label: `<label> (<reason>)`.
    const skips = events.filter((e) => e.status === 'skip' && String(e.label).startsWith(prefix));
    assert.ok(skips.length && skips.every((e) => /existing: true/.test(e.label)), `${prefix.trim()}: ${JSON.stringify(skips)}`);
  }
});

test('control: an author-built spec still tears down its own relationships and global choices (#587 item 6)', async () => {
  const { sdk } = await ownershipRun(false);
  const methods = sdk.calls.map((c) => c.method);
  assert.strictEqual(methods.filter((m) => m === 'deleteRelationship').length, 2, 'both relationships this build created are deleted');
  assert.ok(methods.includes('deleteGlobalOptionSet'), 'and its global choice');
  assert.ok(methods.includes('enrichDefaultViews'), 'and the child\'s default views are still reset first');
});

// The reset exists only to undo lookups the BUILD surfaced on a table's default views, ahead of that
// relationship's delete. So it follows the build's own enrichment decision (enrichesDefaultViews) and
// needs a relationship that will actually be deleted — otherwise it rewrites views nobody asked it to.
test('resetDefaultViews is planned only where the build enriched the views AND a deleted relationship puts a lookup there', () => {
  const resetsFor = (mutate) => {
    const s = ownershipSpec(false);
    mutate(s);
    return planTeardown(s).filter((st) => st.kind === 'resetDefaultViews').map((st) => st.target.entityLogical);
  };
  assert.deepStrictEqual(resetsFor(() => {}), ['new_task'], 'baseline: the child of a relationship this build deletes');
  assert.deepStrictEqual(resetsFor((s) => { s.entities[1].existing = true; }), [], 'a retained table the build never enriched is left alone');
  assert.deepStrictEqual(resetsFor((s) => { s.entities[1].existing = true; s.entities[1].enrichDefaultViews = true; }), ['new_task'],
    'unless the author opted it into enrichment — then the build did surface the lookup');
  assert.deepStrictEqual(resetsFor((s) => { s.entities[1].enrichDefaultViews = false; }), [], 'enrichment switched off: nothing to undo');
  assert.deepStrictEqual(resetsFor((s) => { s.relationships[0].existing = true; }), [], 'its relationship is retained: no delete to unblock');
});

// --- dry-run ----------------------------------------------------------------------------

test('dry-run emits the whole plan as skips and never calls SDK', async () => {
  const events = [];
  const throwingSdk = { queryRecords: () => { throw new Error('dry-run must not call SDK'); } };
  const r = await runTeardown(fullSpec(), { apply: false }, { sdk: throwingSdk, emit: (e) => events.push(e) });
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(r.plan.length, 23); // +1 genpage step, +1 generated app-icon WR, +1 page-manifest WR, +2 resetDefaultViews (ticket, comment)
  const terminal = events.filter((e) => e.status !== 'start');
  assert.ok(terminal.every((e) => e.status === 'skip'));
  assert.strictEqual(terminal.length, 23);
});

test('apply without an sdk throws', async () => {
  await assert.rejects(() => runTeardown(fullSpec(), { apply: true }, {}), /requires deps\.sdk/);
});

// --- apply (execution) ------------------------------------------------------------------

test('apply deletes every declared artifact in dependency order', async () => {
  const spec = fullSpec();
  const sdk = mockSdk({
    appmodules: { new_supportdesk: { appmoduleid: '00000000-0000-4000-8000-000000000120', name: 'Support Desk', appModuleIdUnique: '00000000-0000-4000-8000-000000000121' } },
    dashboards: { Operations: { formid: '00000000-0000-4000-8000-000000000122', name: 'Operations' } },
    appactions: { new_ticket: [{ appactionid: 'act-1', buttonlabeltext: 'Escalate' }, { appactionid: 'act-2', buttonlabeltext: 'Btn2' }] },
    forms: {
      'new_customer:Customer': { formid: 'form-1', name: 'Customer' },
      'new_ticket:Ticket': { formid: 'form-2', name: 'Ticket' },
      'new_comment:Comment': { formid: 'form-3', name: 'Comment' },
    },
    charts: {
      'new_ticket:Tickets by Priority': { savedqueryvisualizationid: 'chart-1', name: 'Tickets by Priority' },
      'new_ticket:Tickets by Status': { savedqueryvisualizationid: 'chart-2', name: 'Tickets by Status' },
    },
    views: {
      'new_customer:Active Customers': { savedqueryid: 'view-1', name: 'Active Customers' },
      'new_ticket:Active Tickets': { savedqueryid: 'view-2', name: 'Active Tickets' },
      'new_comment:Active Comments': { savedqueryid: 'view-3', name: 'Active Comments' },
    },
    relationships: ['new_customer_new_ticket', 'new_ticket_new_comment'],
    webresources: { 'new_ticket.js': { webresourceid: 'wr-1', name: 'new_ticket.js' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: '00000000-0000-4000-8000-000000000123', uniquename: 'ContosoSupportDesk' } },
  });
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.errors.length, 0);
  // every artifact removed from the mock db
  assert.deepStrictEqual(sdk.db.appmodules, {});
  assert.deepStrictEqual(sdk.db.dashboards, {});
  assert.strictEqual((sdk.db.appactions.new_ticket || []).length, 0);
  assert.deepStrictEqual(sdk.db.forms, {});
  assert.deepStrictEqual(sdk.db.charts, {});
  assert.deepStrictEqual(sdk.db.views, {});
  assert.strictEqual(sdk.db.relationships.size, 0);
  assert.deepStrictEqual(sdk.db.webresources, {});
  assert.strictEqual(sdk.db.tables.size, 0);
  assert.deepStrictEqual(sdk.db.solutions, {});
  // ordering: forms/charts/views/relationships before tables; deleteRemoteArtifact('command') calls precede deleteWebResource; deleteTable precedes deleteSolution
  const dels = sdk.calls.filter((c) => c.method !== 'resolveArtifact' && c.method !== 'queryRecords' && c.method !== 'findTables');
  const idx = (method, arg) => dels.findIndex((c) => c.method === method && (!arg || (c.type === arg || c.logical === arg || c.id === arg || c.schemaName === arg)));
  assert.ok(idx('deleteRemoteArtifact', 'command') < idx('deleteWebResource'), 'commands before web resource');
  assert.ok(idx('deleteAppCascade') < idx('deleteTable'), 'app before tables');
  assert.ok(idx('deleteRemoteArtifact', 'form') < idx('deleteTable'), 'forms before tables');
  assert.ok(idx('deleteRemoteArtifact', 'chart') < idx('deleteTable'), 'charts before tables');
  assert.ok(idx('deleteRemoteArtifact', 'view') < idx('deleteTable'), 'views before tables');
  assert.ok(idx('deleteRelationship') < idx('deleteTable'), 'relationships before tables');
  assert.ok(idx('deleteTable') < idx('deleteSolution'), 'tables before solution');
  // tables children-first
  const tableDels = dels.filter((c) => c.method === 'deleteTable').map((c) => c.logical);
  assert.ok(tableDels[0] === 'new_comment' && tableDels[2] === 'new_customer');
});

test('not-found artifacts are skipped, not errors, and issue no delete', async () => {
  const sdk = mockSdk(); // empty env — nothing exists
  const r = await runTeardown(fullSpec(), { apply: true }, { sdk });
  assert.strictEqual(r.ok, true);
  // Tables still send deleteTable (a synthetic item) and get not-found: the table read had listed none, so each is not found too.
  // Relationships are looked up by the SDK, which finds none and sends no delete: not found.
  // Other artifacts (app, dashboard, commands, forms, charts, views, webResource, solution) skip when resolve returns []
  assert.strictEqual(r.skipped.length, 21); // app, genpage, dashboard, commands, 3 forms, 2 charts, 3 views, 2 relationships, 3 tables, webResource, generated app-icon WR, page-manifest WR, solution
  assert.deepStrictEqual([r.deleted.table, r.deleted.relationship], [undefined, undefined], 'nothing was there, so no table or relationship is counted as deleted');
  // Only table/relationship deletes were attempted (synthetic items); other kinds skipped before delete
  const deletesDone = sdk.calls.filter((c) => c.method !== 'resolveArtifact' && c.method !== 'queryRecords' && c.method !== 'findTables');
  assert.ok(deletesDone.every((c) => c.method === 'deleteTable' || c.method === 'deleteRelationship'), 'only table/relationship deletes attempted');
});

test('table deleteTable not-found error counts as deleted (cosmetic 404)', async () => {
  const sdk = mockSdk({ tables: ['new_customer', 'new_ticket', 'new_comment'], solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } } });
  const r = await runTeardown(desk, { apply: true }, { sdk });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.strictEqual((r.deleted.table || []).length, 3);
  assert.strictEqual(sdk.db.tables.size, 0);
});

test('teardown skips a reused SYSTEM table (isCustom=false): no delete, no error', async () => {
  const sdk = mockSdk({ systemTables: ['account'], solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } } });
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, entities: [{ schemaName: 'account', primaryAttribute: { schemaName: 'name' } }] };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  assert.ok(!sdk.calls.some((c) => c.method === 'deleteTable'), 'no deleteTable attempted for a system table');
  assert.ok(r.skipped.some((s) => s.includes('table account') && /system table/.test(s)), 'system table recorded as a skip with reason');
});

test('teardown skips a table flagged existing:true (reused custom table): survives, no discovery', async () => {
  const sdk = mockSdk({ tables: ['new_shared'], solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } } });
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, entities: [{ schemaName: 'new_shared', existing: true, primaryAttribute: { schemaName: 'new_name' } }] };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(!sdk.calls.some((c) => c.method === 'deleteTable'), 'no deleteTable for an existing:true table');
  assert.ok(!sdk.calls.some((c) => c.method === 'findTables'), 'existing:true short-circuits before discovery');
  assert.ok(r.skipped.some((s) => s.includes('table new_shared') && /existing: true/.test(s)), 'flagged table recorded as a skip');
  assert.ok(sdk.db.tables.has('new_shared'), 'the reused table survives teardown');
});

test('teardown deletes a created custom table but skips a reused system table in the same spec', async () => {
  const sdk = mockSdk({ tables: ['new_order'], systemTables: ['account'], solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } } });
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, entities: [
    { schemaName: 'new_order', primaryAttribute: { schemaName: 'new_name' } },
    { schemaName: 'account', primaryAttribute: { schemaName: 'name' } },
  ] };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const tableDels = sdk.calls.filter((c) => c.method === 'deleteTable').map((c) => c.logical);
  assert.deepStrictEqual(tableDels, ['new_order'], 'only the created custom table is deleted');
  assert.ok(!sdk.db.tables.has('new_order'), 'created table deleted; system table left intact');
});

test('a table that does not exist is still sent its delete, and is reported not found', async () => {
  const sdk = mockSdk(); // no tables
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' } }] };
  const events = [];
  const r = await runTeardown(spec, { apply: true }, { sdk, emit: (e) => events.push(e) });
  assert.strictEqual(r.ok, true);
  // The table resolve returns a synthetic item and deleteTable is sent; its not-found answer, after a table read that listed no
  // such table, says the table was never there — not a deletion.
  assert.deepStrictEqual(sdk.calls.filter((c) => c.method === 'deleteTable').map((c) => c.logical), ['new_x']);
  assert.strictEqual(r.deleted.table, undefined);
  assert.ok(events.some((e) => e.status === 'skip' && e.skip === 'not-found' && e.label === 'table new_x (not found)'), JSON.stringify(events));
});

// A delete answered "not found" says one of two things: nothing was there when the step began, or the step's own delete removed it —
// a metadata delete that the client sent again after a timeout gets the second answer once the first send did the work. Each kind
// reports the one it can tell from what it already knows, and sends exactly the deletes it always sent.
test('a teardown of what is already gone says not found for every default-view reset, relationship, table and global choice, and still succeeds', async () => {
  const spec = fullSpec();
  spec.globalChoices = [{ name: 'new_severity', displayName: 'Severity', options: ['Low', 'High'] }];
  const sdk = mockSdk(); // nothing exists
  // The default-view reset as the real SDK runs it in a teardown (saved with publish: false, published once later): a table that is
  // gone has no default view to reset.
  sdk.enrichDefaultViews = async (logical, cols, opts) => { sdk.calls.push({ method: 'enrichDefaultViews', logical, opts }); return { updated: [], results: [], pendingPublish: [] }; };
  sdk.publishArtifact = async () => ({ publish: { kind: 'published' } });
  sdk.publishArtifacts = async (targets) => targets.map(() => ({ publish: { kind: 'published' } }));
  const events = [];
  const r = await runTeardown(spec, { apply: true }, { sdk, emit: (e) => events.push(e) });
  assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
  const steps = events.filter((e) => e.status !== 'start' && /^(reset default views|relationship|table|global choice) /.test(e.label));
  assert.deepStrictEqual(steps.map((e) => [e.status, e.skip, e.label]), [
    ['skip', 'not-found', 'reset default views for new_ticket (drop parent lookups) (not found)'],
    ['skip', 'not-found', 'reset default views for new_comment (drop parent lookups) (not found)'],
    ['skip', 'not-found', 'relationship new_customer_new_ticket (not found)'],
    ['skip', 'not-found', 'relationship new_ticket_new_comment (not found)'],
    ['skip', 'not-found', 'table new_comment (not found)'],
    ['skip', 'not-found', 'table new_ticket (not found)'],
    ['skip', 'not-found', 'table new_customer (not found)'],
    ['skip', 'not-found', 'global choice new_severity (not found)'],
  ]);
  assert.deepStrictEqual(r.deleted, {});
  // ...and what is sent is what was always sent: each reset, each relationship lookup, each table and global choice delete.
  const sent = (method) => sdk.calls.filter((c) => c.method === method).length;
  assert.deepStrictEqual([sent('enrichDefaultViews'), sent('deleteRelationship'), sent('deleteTable'), sent('deleteGlobalOptionSet')], [2, 2, 3, 1]);
});

test('a not-found answer to a delete is "not found" only where the step knows nothing was there; everywhere else it stays the deletion it was', async () => {
  const notFound = (props) => Object.assign(new Error('Could not find an entity with the specified logical name'), props);
  const outcome = async (sdk, kind, item) => {
    const { deletedIds, absentIds } = await deleteStep(sdk, KIND_HANDLERS[kind], [item]);
    return { deletedIds, absentIds };
  };
  // A table: the step's read listed no such table — not found; the read saw it — the not-found a re-sent delete gets once its first
  // send did the work, so a deletion; the read could not be made — unknown, a deletion as before.
  const table = { deleteTable: async () => { throw notFound({ statusCode: 404 }); } };
  assert.deepStrictEqual(await outcome(table, 'table', { id: 'new_x', logical: 'new_x', seen: false }), { deletedIds: [], absentIds: ['new_x'] });
  assert.deepStrictEqual(await outcome(table, 'table', { id: 'new_x', logical: 'new_x', seen: true }), { deletedIds: ['new_x'], absentIds: [] });
  assert.deepStrictEqual(await outcome(table, 'table', { id: 'new_x', logical: 'new_x' }), { deletedIds: ['new_x'], absentIds: [] });
  // A relationship: the SDK's own lookup found none and sent no delete (its error carries no HTTP status) — not found; the delete
  // itself answered 404, or 400 "…but 0 were found", after the lookup found it — a deletion, as before.
  const relationship = (err) => ({ deleteRelationship: async () => { throw err; } });
  assert.deepStrictEqual(await outcome(relationship(notFound({ message: "relationship 'new_a_new_b' not found", code: 'INVALID_ARGUMENT' })), 'relationship', { id: 'new_a_new_b', schemaName: 'new_a_new_b' }), { deletedIds: [], absentIds: ['new_a_new_b'] });
  assert.deepStrictEqual(await outcome(relationship(notFound({ statusCode: 404 })), 'relationship', { id: 'new_a_new_b', schemaName: 'new_a_new_b' }), { deletedIds: ['new_a_new_b'], absentIds: [] });
  assert.deepStrictEqual(await outcome(relationship(notFound({ message: 'There should be one and only one relationship related to the entity relationship with id cb989759-967a-f111-9d0f-7ced8d711dbf, but 0 were found', statusCode: 400 })), 'relationship', { id: 'new_a_new_b', schemaName: 'new_a_new_b' }), { deletedIds: ['new_a_new_b'], absentIds: [] });
  // A global choice: its delete is the step's only request, so its not-found is the platform saying there is no such choice.
  assert.deepStrictEqual(await outcome({ deleteGlobalOptionSet: async () => { throw notFound({ statusCode: 404 }); } }, 'globalChoice', { id: 'new_c', name: 'new_c' }), { deletedIds: [], absentIds: ['new_c'] });
  assert.deepStrictEqual(await outcome({ deleteGlobalOptionSet: async () => undefined }, 'globalChoice', { id: 'new_c', name: 'new_c' }), { deletedIds: ['new_c'], absentIds: [] });
  // Every other kind that tolerates a not-found found its artifact first, so a not-found from its delete stays a deletion.
  assert.deepStrictEqual(await outcome({ deleteSecurityRole: async () => { throw notFound({ statusCode: 404 }); } }, 'role', { id: 'r1', name: 'Planner' }), { deletedIds: ['r1'], absentIds: [] });
});

test('the table read says whether the table was there before its delete: seen, listed as absent, or not known', async () => {
  const resolveWith = (findTables) => KIND_HANDLERS.table.resolve({ findTables }, { logical: 'new_x', schemaName: 'new_X' });
  assert.deepStrictEqual(await resolveWith(async () => [{ logicalName: 'new_x', isCustom: true }]), [{ id: 'new_x', logical: 'new_x', seen: true }]);
  assert.deepStrictEqual(await resolveWith(async () => [{ logicalName: 'new_xy', isCustom: true }]), [{ id: 'new_x', logical: 'new_x', seen: false }]);
  assert.deepStrictEqual(await resolveWith(async () => []), [{ id: 'new_x', logical: 'new_x', seen: false }]);
  // A list cut at the 50 matches it asks for does not say the table is absent.
  const fifty = Array.from({ length: 50 }, (_, i) => ({ logicalName: `new_x${i}`, isCustom: true }));
  assert.deepStrictEqual(await resolveWith(async () => fifty), [{ id: 'new_x', logical: 'new_x' }]);
  // A read that failed says nothing about the table, so nothing is deleted on it: the step fails closed, with the reason and the error kept.
  const failed = new Error('HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions?$skiptoken=2: Service Unavailable');
  await assert.rejects(resolveWith(async () => { throw failed; }), (err) => {
    assert.strictEqual(err.failClosed, true);
    assert.strictEqual(err.cause, failed);
    assert.match(err.message, /^table 'new_x' was not deleted: the environment's tables could not be read, so whether it is there, and whether it is a system table, is unknown \(HTTP 503 from /);
    return true;
  });
});

test('a default-view reset that finds no default view says not found; one that finds views, or fails after finding them, reads as before', async () => {
  const PARTIAL = Symbol.for('cds-maker-sdk.partialDefaultViewEnrichment');
  const deferred = () => ({ deferPublish: true, owedByTable: new Map(), warnings: [] });
  const item = { id: 'new_task', cols: [{ name: 'new_name', width: 300, order: 0 }] };
  const outcome = async (enrichDefaultViews, ctx = deferred()) => {
    const { deletedIds, absentIds } = await deleteStep({ enrichDefaultViews }, KIND_HANDLERS.resetDefaultViews, [item], ctx);
    return { deletedIds, absentIds };
  };
  const absent = { deletedIds: [], absentIds: ['new_task'] };
  const asBefore = { deletedIds: ['new_task'], absentIds: [] };
  // The SDK found no default view of the table: it is gone.
  assert.deepStrictEqual(await outcome(async () => ({ updated: [], results: [], pendingPublish: [] })), absent);
  // The SDK's read of the table's default views answered not-found (no partial record: it failed before it found any view).
  assert.deepStrictEqual(await outcome(async () => { throw Object.assign(new Error("The entity with a name = 'new_task' was not found in the MetadataCache."), { statusCode: 400 }); }), absent);
  // Views found and saved, or found and already as the reset leaves them: as before.
  assert.deepStrictEqual(await outcome(async () => ({ updated: ['v1'], results: [{ saved: true }], pendingPublish: [{ artifacts: [{ type: 'view', id: 'v1' }] }] })), asBefore);
  assert.deepStrictEqual(await outcome(async () => ({ updated: [], results: [{ saved: false }], pendingPublish: [] })), asBefore);
  // A failure after the views were found (the SDK attaches what it had saved), even a not-found one, or any other failure: as before.
  assert.deepStrictEqual(await outcome(async () => { throw Object.assign(new Error('HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries(v1): Not found'), { statusCode: 404, [PARTIAL]: { updated: [], results: [], pendingPublish: [] } }); }), asBefore);
  assert.deepStrictEqual(await outcome(async () => { throw new Error('HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries: boom'); }), asBefore);
  // An SDK that cannot defer the publish answers only what it saved, which cannot tell "no view" from "nothing to change": as before.
  assert.deepStrictEqual(await outcome(async () => ({ updated: [] }), undefined), asBefore);
});

test('appaction delete not-found (cascade already removed it) is tolerated', async () => {
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' } }], commands: [{ entity: 'new_x', label: 'B', library: 'w.js', function: 'f' }] };
  const sdk = mockSdk({
    appactions: { new_x: [{ appactionid: 'a1', buttonlabeltext: 'B' }, { appactionid: 'a2', buttonlabeltext: 'B2' }] },
  });
  // Make deleteRemoteArtifact('command') throw not-found (cascade already gone)
  const base = sdk.deleteRemoteArtifact;
  sdk.deleteRemoteArtifact = async (type, id) => {
    if (type === 'command') {
      const err = new Error('Not found');
      err.statusCode = 404;
      throw err;
    }
    return base(type, id);
  };
  const r = await runTeardown(spec, { apply: true }, { sdk });
  const cmdErr = r.errors.filter((e) => /command bar/.test(e.step));
  assert.strictEqual(cmdErr.length, 0, 'cascade 404 on appaction should not error');
  assert.strictEqual((r.deleted.commands || []).length, 1); // one entity-keyed command delete (not per-appaction)
});

test('a failed step does not strand the rest (best-effort continue)', async () => {
  const sdk = mockSdk({ webresources: { 'new_ticket.js': { webresourceid: 'wr-1', name: 'new_ticket.js' } }, tables: ['new_customer', 'new_ticket', 'new_comment'], solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } } });
  const base = sdk.deleteWebResource;
  sdk.deleteWebResource = async (id) => {
    throw new Error('boom');
  };
  const r = await runTeardown(fullSpec(), { apply: true }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /web resource/.test(e.step)));
  // tables after the failing step were still torn down
  assert.strictEqual(sdk.db.tables.size, 0);
  // ...but not the solution container: a re-run needs it to tell the app's dashboards from namesakes
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['ContosoSupportDesk']);
  assert.ok(r.skipped.some((s) => /^solution ContosoSupportDesk \(kept — 1 earlier step\(s\) failed/.test(s)), JSON.stringify(r.skipped));
});

test('forms without names are skipped (cannot be resolved)', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'A' },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' } }],
    forms: [
      { entity: 'new_x', type: 'main', name: 'MyForm' }, // named, included
      { entity: 'new_x', type: 'main' }, // no name, skipped
    ],
  };
  const steps = planTeardown(spec);
  const formSteps = steps.filter((s) => s.kind === 'form');
  assert.strictEqual(formSteps.length, 1);
  assert.strictEqual(formSteps[0].label, 'form "MyForm" (new_x)');
});

function businessRuleTeardownSdk(rows, { refuseActivatedCopyOnce = false, refuseActivatedCopyAlways = false, staleGoneIds = [] } = {}) {
  const live = new Map(rows.map((r) => [String(r.workflowid), { ...r }]));
  const calls = [];
  const staleGone = new Set(staleGoneIds.map(String));
  const refused = new Set();
  return {
    calls,
    async resolveArtifact(kind) {
      calls.push({ method: 'resolveArtifact', kind });
      return [];
    },
    async queryRecords(entitySet, opts = {}) {
      calls.push({ method: 'queryRecords', entitySet, filter: String(opts.filter || '') });
      if (entitySet !== 'workflow') return [];
      const filter = String(opts.filter || '');
      const wantsType1 = /type eq 1/.test(filter);
      const wantsType2 = /type eq 2/.test(filter);
      return [...live.values()].filter((r) => {
        if (!/category eq 2/.test(filter) || !filter.includes(`name eq '${r.name}'`) || !filter.includes(`primaryentity eq '${r.primaryentity}'`)) return false;
        if (wantsType1 && wantsType2) return r.type === 1 || r.type === 2;
        if (wantsType1) return r.type === 1;
        if (wantsType2) return r.type === 2;
        return true;
      });
    },
    async updateRecord(entitySet, id, data) {
      calls.push({ method: 'updateRecord', entitySet, id, data });
      const row = live.get(String(id));
      // The real SDK routes updateRecord through `ensureSuccess`, so a PATCH against a row that no
      // longer exists THROWS 404. Silently no-op'ing here let a fallback that deactivated an
      // already-DELETED definition look like working defence-in-depth when it could never fire.
      if (!row) {
        const err = new Error(`workflow ${id} not found`);
        err.statusCode = 404;
        throw err;
      }
      Object.assign(row, data);
    },
    async deleteRecord(entitySet, id) {
      calls.push({ method: 'deleteRecord', entitySet, id });
      const row = live.get(String(id));
      if (staleGone.has(String(id)) && !row) {
        const err = new Error('workflow not found');
        err.statusCode = 404;
        throw err;
      }
      if ((refuseActivatedCopyAlways || refuseActivatedCopyOnce) && row && row.type === 2 && (refuseActivatedCopyAlways || !refused.has(String(id)))) {
        refused.add(String(id));
        const err = new Error('The requested action is not supported for activated business rules.');
        err.statusCode = 405;
        throw err;
      }
      if (!row) {
        const err = new Error('workflow not found');
        err.statusCode = 404;
        throw err;
      }
      live.delete(String(id));
    },
    async deleteTable(logical) {
      calls.push({ method: 'deleteTable', logical });
      const err = new Error('Could not find an entity with the specified logical name');
      err.statusCode = 404;
      throw err;
    },
  };
}

test('active business-rule teardown deletes the DEFINITION first, then the activated copy, then the table', async () => {
  const sdk = businessRuleTeardownSdk([
    { workflowid: 'def-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 1, statecode: 1 },
    { workflowid: 'active-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 2, statecode: 1, _parentworkflowid_value: 'def-1' },
  ]);
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
    businessRules: [{ entity: 'new_ticket', name: 'Gate' }],
  };
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.deepStrictEqual(res.deleted.businessRules, ['def-1', 'active-1'], 'both workflow rows are counted as this step\'s responsibility');
  const writes = sdk.calls.filter((c) => c.method === 'deleteRecord' || c.method === 'deleteTable');
  // Live-measured order. The definition holds a cascade-restrict reference to the activated copy via
  // `workflow_active_workflow`, so the copy CANNOT be deleted first:
  //   405 "Cascade Delete failed due to cascade restrict relation. Restricting entity Workflow has
  //        Id: <type-1> and is collected by Relationship with name: workflow_active_workflow."
  // Deleting the definition releases it, and the now-orphaned copy deletes cleanly — but ONLY while
  // its table still exists. After the table drop it is undeletable forever (400 0x80041102), which
  // is why both rows must precede the tables phase.
  assert.deepStrictEqual(writes.map((c) => c.method === 'deleteRecord' ? `${c.entitySet}:${c.id}` : `table:${c.logical}`), [
    'workflow:def-1',
    'workflow:active-1',
    'table:new_ticket',
  ]);
});

test('draft-only business-rule teardown keeps the existing definition-only behavior', async () => {
  const sdk = businessRuleTeardownSdk([
    { workflowid: 'def-1', name: 'Draft Gate', primaryentity: 'new_ticket', category: 2, type: 1, statecode: 0 },
  ]);
  const items = await KIND_HANDLERS.businessRules.resolve(sdk, { entity: 'new_ticket', name: 'Draft Gate' });
  assert.deepStrictEqual(items.map((i) => i.id), ['def-1']);
  await deleteStep(sdk, KIND_HANDLERS.businessRules, items);
  assert.deepStrictEqual(
    sdk.calls.filter((c) => c.method === 'updateRecord' || c.method === 'deleteRecord').map((c) => `${c.method}:${c.id}`),
    ['deleteRecord:def-1'],
    'a never-activated Draft rule is still just deleted directly'
  );
});

test('business-rule teardown makes ONE attempt at the activated copy — no retry that cannot succeed', async () => {
  const sdk = businessRuleTeardownSdk([
    { workflowid: 'def-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 1, statecode: 1 },
    { workflowid: 'active-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 2, statecode: 1, _parentworkflowid_value: 'def-1' },
  ], { refuseActivatedCopyAlways: true });
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
    businessRules: [{ entity: 'new_ticket', name: 'Gate' }],
  };
  await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  const writes = sdk.calls.filter((c) => c.method === 'deleteRecord' || c.method === 'updateRecord').map((c) => (
    c.method === 'updateRecord' ? `update:${c.id}` : `delete:${c.id}`
  ));
  // Definition first (deactivate -> delete), then exactly ONE attempt at the copy. An earlier
  // version deactivated `parentDefinitionId` and re-issued the same delete, which reads like
  // defence in depth but cannot work: the definition row is already gone by then, so the deactivate
  // 404s and the retry is byte-identical to the call that just failed. It only looked correct
  // because the mock silently no-op'd updateRecord on a missing row.
  assert.deepStrictEqual(writes, ['update:def-1', 'delete:def-1', 'delete:active-1'],
    `expected exactly one copy-delete attempt and no post-delete retry; got: ${writes.join(' | ')}`);
  assert.strictEqual(writes.filter((w) => w === 'delete:active-1').length, 1, 'the copy delete was retried');
});

test('business-rule teardown is idempotent when a resolved activated copy is already gone', async () => {
  const sdk = businessRuleTeardownSdk([
    { workflowid: 'def-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 1, statecode: 0 },
    { workflowid: 'active-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 2, statecode: 1, _parentworkflowid_value: 'def-1' },
  ]);
  const items = await KIND_HANDLERS.businessRules.resolve(sdk, { entity: 'new_ticket', name: 'Gate' });
  // Simulate a re-run race: the row existed at resolve time but another teardown already removed it.
  sdk.calls.length = 0;
  await sdk.deleteRecord('workflow', 'active-1');
  sdk.calls.length = 0;
  const r = await deleteStep(sdk, KIND_HANDLERS.businessRules, items);
  assert.deepStrictEqual(r.deletedIds, ['def-1', 'active-1'], 'already-gone rows count as removed rather than failing the run');
  assert.deepStrictEqual(r.skippedIds, []);
});

test('business-rule teardown reports a failure when the activated copy still cannot be removed', async () => {
  const sdk = businessRuleTeardownSdk([
    { workflowid: 'def-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 1, statecode: 1 },
    { workflowid: 'active-1', name: 'Gate', primaryentity: 'new_ticket', category: 2, type: 2, statecode: 1, _parentworkflowid_value: 'def-1' },
  ], { refuseActivatedCopyAlways: true });
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
    businessRules: [{ entity: 'new_ticket', name: 'Gate' }],
  };
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, false, 'an undeleted activated copy makes teardown report a failed step');
  assert.ok(res.errors.some((e) => /business rule "Gate"/.test(e.step) && /not supported/.test(e.message)), 'the failure names the business-rule step and platform reason');
});

// --- a business rule that could not be deleted keeps its table ------------------------------------
//
// LIVE-MEASURED: a rule definition's delete answered HTTP 500 "There is no active transaction.". Teardown
// recorded the failure and went on — it dropped the rule's table and everything else, and kept only the
// solution. The rule's activated copy (type 2) was then undeletable for good: once its table is gone the
// platform cannot resolve the entity the copy points at (400 0x80041102 "... ObjectTypeCode = N was not found
// in the MetadataCache"), and the re-run reported success because that answer reads as "not found". So a
// table whose rule step failed is KEPT, and the re-run deletes the rule first, then the table.
//
// The environment below is ONE state, so the assertions can be about what is LEFT when the run ends (no
// activated copy without its table), not only about which calls were made. It models just the platform facts
// the business-rule handler's own comments cite:
//   * the activated copy cannot be deleted while its definition exists (405, workflow_active_workflow);
//   * deleting the definition leaves the copy behind, unreferenced;
//   * a copy whose table is gone can never be deleted (400 0x80041102) — it is "stranded".
// `failNextDelete` lists the workflow ids whose next delete answers 500 and leaves the row as it was (a 500 does
// not prove the delete did not run; the engine must not depend on which, which is why it never sends one twice);
// `failQueryFor` lists the rule names whose rows cannot even be read.
function ruleEnvironment({ rules, failNextDelete = [], failQueryFor = [], ...state }) {
  const sdk = mockSdk({ solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } }, ...state });
  const rows = new Map(rules.map((r) => [r.workflowid, { category: 2, ...r }]));
  const failing = new Set(failNextDelete);
  const httpError = (statusCode, message) => Object.assign(new Error(`HTTP ${statusCode}: ${message}`), { statusCode });
  const readOtherTables = sdk.queryRecords;
  sdk.queryRecords = async (entitySet, opts = {}) => {
    if (entitySet !== 'workflow') return readOtherTables(entitySet, opts);
    const filter = String(opts.filter || '');
    sdk.calls.push({ method: 'queryRecords', entitySet, filter });
    if (failQueryFor.some((name) => filter.includes(`name eq '${name}'`))) throw httpError(500, 'There is no active transaction.');
    return [...rows.values()]
      .filter((r) => filter.includes(`category eq ${r.category} `) && filter.includes(`type eq ${r.type}`)
        && filter.includes(`name eq '${r.name}'`) && filter.includes(`primaryentity eq '${r.primaryentity}'`))
      .map((r) => ({ ...r }));
  };
  sdk.updateRecord = async (entitySet, id, data) => {
    sdk.calls.push({ method: 'updateRecord', entitySet, id, data });
    const row = rows.get(String(id));
    if (!row) throw httpError(404, `workflow ${id} not found`);
    Object.assign(row, data);
    // Deactivating a definition flips its activated copy to Draft with it (live-measured).
    for (const copy of rows.values()) if (copy._parentworkflowid_value === row.workflowid) Object.assign(copy, data);
  };
  sdk.deleteRecord = async (entitySet, id) => {
    sdk.calls.push({ method: 'deleteRecord', entitySet, id });
    const row = rows.get(String(id));
    if (failing.delete(String(id))) throw httpError(500, 'There is no active transaction.');
    if (!row) throw httpError(404, `workflow ${id} not found`);
    if (row.type === 2 && !sdk.db.tables.has(row.primaryentity)) {
      throw httpError(400, '0x80041102 The entity with ObjectTypeCode = 10001 was not found in the MetadataCache.');
    }
    if (row.type === 2 && rows.has(row._parentworkflowid_value)) {
      throw httpError(405, 'Cascade Delete failed due to cascade restrict relation. Restricting entity Workflow is collected by Relationship with name: workflow_active_workflow.');
    }
    rows.delete(String(id));
  };
  sdk.workflowIds = () => [...rows.keys()];
  // An activated copy whose table is gone: undeletable, so it is what a teardown must never leave behind.
  sdk.stranded = () => [...rows.values()].filter((r) => r.type === 2 && !sdk.db.tables.has(r.primaryentity)).map((r) => r.workflowid);
  return sdk;
}

const ruleRows = (name, entity, id) => [
  { workflowid: `${id}-def`, name, primaryentity: entity, type: 1, statecode: 1 },
  { workflowid: `${id}-copy`, name, primaryentity: entity, type: 2, statecode: 1, _parentworkflowid_value: `${id}-def` },
];
const ruleSpec = (over = {}) => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [
    { schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } },
    { schemaName: 'new_customer', primaryAttribute: { schemaName: 'new_name' } },
  ],
  views: [{ entity: 'new_ticket', name: 'Open tickets' }],
  webResources: [{ name: 'new_ticket.js', type: 'js', content: '' }],
  businessRules: [{ entity: 'new_ticket', name: 'Gate' }, { entity: 'new_customer', name: 'Lock' }],
  ...over,
});
const ruleWorld = (over = {}) => ruleEnvironment({
  tables: ['new_ticket', 'new_customer'],
  views: { 'new_ticket:Open tickets': { savedqueryid: 'view-1', name: 'Open tickets' } },
  webresources: { 'new_ticket.js': { webresourceid: 'wr-1', name: 'new_ticket.js' } },
  rules: [...ruleRows('Gate', 'new_ticket', 'gate'), ...ruleRows('Lock', 'new_customer', 'lock')],
  ...over,
});
const keptTableLabel = (table, ruleNames) => `table ${table} (kept — business rule(s) on it could not be deleted (${ruleNames.map((n) => JSON.stringify(n)).join(', ')}), and once the table is gone a rule's activated copy can never be deleted; a re-run deletes the rule(s) first, then the table)`;
// Every SDK call of a run as one line each, in order — the request sequence the assertions compare.
const ruleRequests = (sdk, from = 0) => sdk.calls.slice(from).map((c) => [c.method, c.entitySet, c.kind, c.type, c.query, c.logical, c.id, c.name, c.schemaName, c.data && JSON.stringify(c.data)].filter(Boolean).join(' '));
const ruleWrites = (sdk, from = 0) => ruleRequests(sdk, from).filter((line) => /^(updateRecord|deleteRecord|deleteTable|deleteSolution|deleteRemoteArtifact|deleteWebResource|deleteRelationship|deleteGlobalOptionSet) /.test(line));

test('a business rule whose definition cannot be deleted keeps ITS table (and the solution); everything else is deleted as before', async () => {
  const sdk = ruleWorld({ failNextDelete: ['gate-def'] });
  const events = [];
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: (e) => events.push(e) });

  // The failure is reported as it always was: one failed step, named, with the platform's own words.
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)']);
  assert.match(res.errors[0].message, /There is no active transaction/);

  // The table is kept, on purpose and said so — as a skip the summary counts as "kept", not as "not found".
  const label = keptTableLabel('new_ticket', ['Gate']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [label]);
  assert.ok(events.some((e) => e.phase === 'tables' && e.status === 'skip' && e.skip === 'kept' && e.label === label), JSON.stringify(events.filter((e) => e.phase === 'tables')));
  assert.ok(!events.some((e) => e.status === 'ok' && /^table new_ticket/.test(e.label)), 'the kept table is never reported as deleted');
  assert.deepStrictEqual(res.deleted.table, ['new_customer']);

  // What the environment holds afterwards: the rule and its table, together, so a re-run can still finish.
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket'], 'the other table goes as before; this one stays');
  assert.deepStrictEqual(sdk.workflowIds(), ['gate-def', 'gate-copy'], 'the failed delete changed nothing, and the other rule is gone');
  assert.deepStrictEqual(sdk.stranded(), [], 'no activated copy outlives its table');
  assert.deepStrictEqual(Object.keys(sdk.db.views), [], 'the table\'s view is deleted as before');
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), [], 'the web resource is deleted as before');
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['S'], 'the solution is kept, as for any earlier failure');
  assert.ok(res.skipped.some((s) => /^solution S \(kept — 1 earlier step\(s\) failed/.test(s)), JSON.stringify(res.skipped));

  // The failed delete was sent ONCE. A 500 does not prove it did not run, and nothing here re-sends it.
  assert.strictEqual(sdk.calls.filter((c) => c.method === 'deleteRecord' && c.id === 'gate-def').length, 1);
  assert.deepStrictEqual(ruleRequests(sdk), [
    'queryRecords workflow',
    'updateRecord workflow gate-def {"statecode":0,"statuscode":1}',
    'deleteRecord workflow gate-def',
    'queryRecords workflow',
    'updateRecord workflow lock-def {"statecode":0,"statuscode":1}',
    'deleteRecord workflow lock-def',
    'deleteRecord workflow lock-copy',
    'resolveArtifact view',
    'deleteRemoteArtifact view view-1',
    'findTables new_customer',
    'deleteTable new_customer',
    'findTables new_ticket',
    'resolveArtifact webResource',
    'deleteWebResource wr-1',
  ]);
});

test('the re-run after a failed rule delete removes the definition, then the copy, then the table, then the solution', async () => {
  const sdk = ruleWorld({ failNextDelete: ['gate-def'] });
  const failed = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(failed.ok, false);

  const from = sdk.calls.length;
  const again = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(again.ok, true, JSON.stringify(again.errors));
  assert.deepStrictEqual(again.skipped.filter((s) => /kept/.test(s)), [], 'nothing is kept once the rule is deletable');
  assert.deepStrictEqual(ruleWrites(sdk, from), [
    'deleteRecord workflow gate-def',
    'deleteRecord workflow gate-copy',
    'deleteTable new_customer', // gone already: the table delete's tolerated not-found
    'deleteTable new_ticket',
    'deleteSolution sol-1',
  ]);
  assert.deepStrictEqual([...sdk.db.tables], []);
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), []);
});

test('an activated copy that cannot be deleted (its definition already is) keeps the table too, and the re-run finishes the copy', async () => {
  const sdk = ruleWorld({ failNextDelete: ['gate-copy'] });
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [keptTableLabel('new_ticket', ['Gate'])]);
  assert.deepStrictEqual(sdk.workflowIds(), ['gate-copy'], 'the definition went; the copy is what is left');
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket']);
  assert.deepStrictEqual(sdk.stranded(), []);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['S']);

  const from = sdk.calls.length;
  const again = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(again.ok, true, JSON.stringify(again.errors));
  assert.deepStrictEqual(ruleWrites(sdk, from), [
    'deleteRecord workflow gate-copy',
    'deleteTable new_customer',
    'deleteTable new_ticket',
    'deleteSolution sol-1',
  ]);
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual([...sdk.db.tables], []);
});

test('a failed business rule keeps only ITS OWN table — a rule on another table does not hold this one', async () => {
  const sdk = ruleWorld({ failNextDelete: ['lock-def'] });
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Lock" (new_customer)']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [keptTableLabel('new_customer', ['Lock'])]);
  assert.deepStrictEqual(res.deleted.table, ['new_ticket']);
  assert.deepStrictEqual([...sdk.db.tables], ['new_customer']);
  assert.deepStrictEqual(sdk.workflowIds(), ['lock-def', 'lock-copy'], 'the other table\'s rule was deleted whole');
  assert.deepStrictEqual(sdk.stranded(), []);
});

test('the kept label names every rule that failed on the table, and only those', async () => {
  const sdk = ruleEnvironment({
    tables: ['new_ticket'],
    rules: [...ruleRows('Gate', 'new_ticket', 'gate'), ...ruleRows('Notify', 'new_ticket', 'notify'), ...ruleRows('Audit', 'new_ticket', 'audit')],
    failNextDelete: ['gate-def', 'notify-copy'],
  });
  const spec = ruleSpec({
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
    views: [],
    webResources: [],
    businessRules: ['Gate', 'Notify', 'Audit'].map((name) => ({ entity: 'new_ticket', name })),
  });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)', 'business rule "Notify" (new_ticket)']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [keptTableLabel('new_ticket', ['Gate', 'Notify'])]);
  assert.deepStrictEqual(sdk.workflowIds().sort(), ['gate-copy', 'gate-def', 'notify-copy'], 'the rule that went cleanly is gone');
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket']);
  assert.deepStrictEqual(sdk.stranded(), []);
});

test('the table is matched to its failed rule by logical name, in any letter case', async () => {
  const sdk = ruleEnvironment({
    tables: ['new_ticket'],
    rules: ruleRows('Gate', 'new_ticket', 'gate'),
    failNextDelete: ['gate-def'],
  });
  const spec = ruleSpec({
    entities: [{ schemaName: 'new_TICKET', primaryAttribute: { schemaName: 'new_name' } }],
    views: [],
    webResources: [],
    businessRules: [{ entity: 'New_Ticket', name: 'Gate' }],
  });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [keptTableLabel('new_TICKET', ['Gate'])]);
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket']);
  assert.deepStrictEqual(sdk.stranded(), []);
});

test('a rule whose rows cannot even be read keeps its table too (whether it has an activated copy is not known)', async () => {
  const sdk = ruleWorld({ failQueryFor: ['Gate'] });
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)']);
  assert.match(res.errors[0].message, /There is no active transaction/);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [keptTableLabel('new_ticket', ['Gate'])]);
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket']);
  assert.deepStrictEqual(sdk.stranded(), []);
});

test('a reused or system table keeps its OWN skip reason when a rule on it failed — it was never going to be deleted', async () => {
  const sdk = ruleEnvironment({
    tables: ['new_shared'],
    systemTables: ['account'],
    rules: [...ruleRows('Gate', 'new_shared', 'gate'), ...ruleRows('Lock', 'account', 'lock')],
    failNextDelete: ['gate-def', 'lock-def'],
  });
  const spec = ruleSpec({
    entities: [
      { schemaName: 'new_shared', existing: true, primaryAttribute: { schemaName: 'new_name' } },
      { schemaName: 'account', primaryAttribute: { schemaName: 'name' } },
    ],
    views: [],
    webResources: [],
    businessRules: [{ entity: 'new_shared', name: 'Gate' }, { entity: 'account', name: 'Lock' }],
  });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_shared)', 'business rule "Lock" (account)']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), [
    'table account (system table — not created by this build)',
    'table new_shared (reused table (existing: true) — not created by this build)',
  ]);
  assert.ok(!sdk.calls.some((c) => c.method === 'deleteTable'), 'neither table is deleted, with or without the failed rule');
});

// The control for all of the above: with no failed rule the request sequence is exactly what it was before
// the keep existed — every read and write, in order.
test('with no failed rule the whole run is unchanged: the same requests in the same order, nothing kept', async () => {
  const sdk = ruleWorld();
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.deepStrictEqual(res.skipped, []);
  assert.deepStrictEqual(res.deleted.table, ['new_customer', 'new_ticket']);
  assert.deepStrictEqual(ruleRequests(sdk), [
    'queryRecords workflow',
    'updateRecord workflow gate-def {"statecode":0,"statuscode":1}',
    'deleteRecord workflow gate-def',
    'deleteRecord workflow gate-copy',
    'queryRecords workflow',
    'updateRecord workflow lock-def {"statecode":0,"statuscode":1}',
    'deleteRecord workflow lock-def',
    'deleteRecord workflow lock-copy',
    'resolveArtifact view',
    'deleteRemoteArtifact view view-1',
    'findTables new_customer',
    'deleteTable new_customer',
    'findTables new_ticket',
    'deleteTable new_ticket',
    'resolveArtifact webResource',
    'deleteWebResource wr-1',
    'resolveArtifact solution',
    'deleteSolution sol-1',
  ]);
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual(sdk.stranded(), []);
});

test('a failure in a step that is NOT a business rule keeps no table — only the solution, as before', async () => {
  const sdk = ruleWorld();
  sdk.deleteRemoteArtifact = async () => { throw new Error('HTTP 500 view delete failed'); };
  const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['view "Open tickets" (new_ticket)']);
  assert.deepStrictEqual([...sdk.db.tables], [], 'the rules went cleanly, so nothing needs a table kept');
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), []);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['S']);
  assert.ok(res.skipped.some((s) => /^solution S \(kept — 1 earlier step\(s\) failed/.test(s)), JSON.stringify(res.skipped));
});

// The keep is scoped to business rules, deliberately. A business process flow is a `workflow` row too, but its
// handler's own notes say the platform removes the flow's activated copy WITH the flow, and nothing measured
// says a flow becomes undeletable when its table is dropped — so a failed flow delete behaves as it always did.
test('a failed business PROCESS FLOW keeps no table — the keep is scoped to business rules', async () => {
  const sdk = ruleEnvironment({
    tables: ['new_ticket'],
    rules: [{ workflowid: 'flow-def', name: 'Flow', primaryentity: 'new_ticket', category: 4, type: 1, statecode: 0 }],
    failNextDelete: ['flow-def'],
  });
  const spec = ruleSpec({
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
    views: [],
    webResources: [],
    businessRules: [],
    businessProcessFlows: [{ entity: 'new_ticket', name: 'Flow' }],
  });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business process flow "Flow" (new_ticket)']);
  assert.deepStrictEqual(res.skipped.filter((s) => s.startsWith('table ')), []);
  assert.deepStrictEqual(res.deleted.table, ['new_ticket']);
  assert.deepStrictEqual([...sdk.db.tables], []);
});

// A flow's delete is answered HTTP 500 "There is no active transaction" by the platform now and then (seen live: the teardown then stopped at the flow, kept the table, the global
// choices and the solution, and a second run deleted everything). That one answer — by its code, or by its words when the body has no code — is sent again for the flow only, a few times.
const NO_TRANSACTION_WORDS = 'There is no active transaction. This error is usually caused by custom plug-ins that ignore errors from service calls and continue processing.';
const serviceAnswer = (status, error) => {
  const url = 'https://contoso.crm.dynamics.com/api/data/v9.0/workflows(flow-def)';
  const text = error && error.message ? error.message : 'An unexpected error occurred.';
  return Object.assign(new Error(`HTTP ${status} from ${url}: ${text}`), { code: 'CONNECTION_ERROR', statusCode: status, url, cause: { error } });
};
const noTransaction = (error = { code: '0x80040251', message: NO_TRANSACTION_WORDS }) => serviceAnswer(500, error);
const flowWorld = (answers) => {
  const sdk = ruleEnvironment({
    tables: ['new_ticket'],
    rules: [{ workflowid: 'flow-def', name: 'Flow', primaryentity: 'new_ticket', category: 4, type: 1, statecode: 0 }],
  });
  const delivered = sdk.deleteRecord;
  const queue = [...answers];
  sdk.deleteRecord = async (entitySet, id) => {
    if (id !== 'flow-def' || !queue.length) return delivered(entitySet, id);
    sdk.calls.push({ method: 'deleteRecord', entitySet, id });
    throw queue.shift();
  };
  sdk.flowDeletes = () => sdk.calls.filter((c) => c.method === 'deleteRecord' && c.id === 'flow-def').length;
  return sdk;
};
const flowSpec = () => ruleSpec({
  entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' } }],
  views: [],
  webResources: [],
  businessRules: [],
  businessProcessFlows: [{ entity: 'new_ticket', name: 'Flow' }],
});
// The waits between sends are real timers; none of these tests may sit through them.
async function runFlowTeardown(sdk) {
  const realDelay = global.setTimeout;
  const waits = [];
  global.setTimeout = (fn, ms) => { waits.push(ms); return realDelay(fn, 0); };
  try {
    return { res: await runTeardown(flowSpec(), { apply: true }, { sdk, emit: () => {} }), waits };
  } finally {
    global.setTimeout = realDelay;
  }
}

test('a flow delete answered "There is no active transaction" once is sent again, and the table and the solution are then deleted in the same run', async () => {
  const sdk = flowWorld([noTransaction()]);
  const { res, waits } = await runFlowTeardown(sdk);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.strictEqual(sdk.flowDeletes(), 2);
  assert.deepStrictEqual(waits.filter((ms) => ms >= 1000), [1000], 'a short wait before the one re-send');
  assert.deepStrictEqual(res.deleted.table, ['new_ticket']);
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual([...sdk.db.tables], []);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), [], 'the solution is not kept: no step failed');
});

test('a flow delete answered that twice is sent a third time, on a growing wait', async () => {
  const sdk = flowWorld([noTransaction(), noTransaction()]);
  const { res, waits } = await runFlowTeardown(sdk);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.strictEqual(sdk.flowDeletes(), 3);
  assert.deepStrictEqual(waits.filter((ms) => ms >= 1000), [1000, 2000]);
});

test('a body with no code is matched by its words', async () => {
  const sdk = flowWorld([noTransaction({ message: NO_TRANSACTION_WORDS })]);
  const { res } = await runFlowTeardown(sdk);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.strictEqual(sdk.flowDeletes(), 2);
});

test('the answer past the bound is the error it always was: the step fails, and the table and the solution are kept as before', async () => {
  const sdk = flowWorld([noTransaction(), noTransaction(), noTransaction(), noTransaction(), noTransaction()]);
  const { res } = await runFlowTeardown(sdk);
  assert.strictEqual(sdk.flowDeletes(), 4, 'one send and three re-sends');
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business process flow "Flow" (new_ticket)']);
  assert.match(res.errors[0].message, /HTTP 500 .*There is no active transaction/);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['S']);
  assert.ok(res.skipped.some((s) => /^solution S \(kept — 1 earlier step\(s\) failed/.test(s)), JSON.stringify(res.skipped));
});

test('every other answer to the flow delete is sent once: another 500, the same words under another code, a 503, the code on another status', async () => {
  for (const [what, answer] of [
    ['another 500', serviceAnswer(500, { code: '0x80040216', message: 'An unexpected error occurred.' })],
    ['the words under another code', noTransaction({ code: '0x80044150', message: NO_TRANSACTION_WORDS })],
    ['a body with no OData error', serviceAnswer(500, undefined)],
    ['a 503', serviceAnswer(503, { code: '0x80040251', message: NO_TRANSACTION_WORDS })],
    ['an error that is no answer', Object.assign(new Error(`HTTP 500: ${NO_TRANSACTION_WORDS}`), { statusCode: 500 })],
  ]) {
    const sdk = flowWorld([answer]);
    const { res } = await runFlowTeardown(sdk);
    assert.strictEqual(sdk.flowDeletes(), 1, what);
    assert.deepStrictEqual(res.errors.map((e) => e.step), ['business process flow "Flow" (new_ticket)'], what);
  }
});

// A business rule's delete is sent again too, once the rule is read unchanged (teardown-rule-resend.test.js); an SDK that cannot be asked for that read sends it once.
test('the same answer on any other step is not sent again', async () => {
  const sdk = ruleWorld();
  const deleted = sdk.deleteRecord;
  const sends = { rule: 0, view: 0 };
  sdk.deleteRecord = async (entitySet, id) => {
    if (id !== 'gate-def') return deleted(entitySet, id);
    sends.rule++;
    throw noTransaction();
  };
  sdk.deleteRemoteArtifact = async (kind) => { sends[kind]++; throw noTransaction(); };
  const realDelay = global.setTimeout;
  global.setTimeout = (fn) => realDelay(fn, 0);
  try {
    const res = await runTeardown(ruleSpec(), { apply: true }, { sdk, emit: () => {} });
    assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)', 'view "Open tickets" (new_ticket)']);
  } finally {
    global.setTimeout = realDelay;
  }
  assert.deepStrictEqual(sends, { rule: 1, view: 1 });
});

test('a re-send answered 404 means the first delete had committed: the flow is gone and the run goes on', async () => {
  const gone = Object.assign(new Error('HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.0/workflows(flow-def): Does Not Exist'), { code: 'CONNECTION_ERROR', statusCode: 404, cause: { error: { code: '0x80040217', message: 'Does Not Exist' } } });
  const sdk = flowWorld([noTransaction(), gone]);
  const { res } = await runFlowTeardown(sdk);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.strictEqual(sdk.flowDeletes(), 2);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), []);
});

test('a dry run is unchanged: the same plan, nothing read or written, nothing kept', async () => {
  const sdk = ruleWorld({ failNextDelete: ['gate-def'] });
  const res = await runTeardown(ruleSpec(), { apply: false }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res, {
    ok: true,
    dryRun: true,
    plan: [
      'business rule "Gate" (new_ticket)',
      'business rule "Lock" (new_customer)',
      'view "Open tickets" (new_ticket)',
      'table new_customer',
      'table new_ticket',
      'web resource new_ticket.js',
      'solution S',
    ],
  });
  assert.deepStrictEqual(sdk.calls, []);
});

// --- what only a kept table's existence blocks is kept with it ------------------------------------
//
// A table kept for a failed rule (above) goes on existing, and the platform refuses to delete three things for as long as it does
// (HTTP 400 "... cannot be deleted because it is referenced by N other components"): the table's ICON web resource, a GLOBAL CHOICE
// that one of its columns binds, and a relationship from the table to ITSELF (the plan defers that one behind the tables: its lookup
// sits on the table, so it goes with the table and never before it). Teardown used to send those deletes anyway and report each
// refusal as one more failed step next to the one real failure — the rule — until a re-run. They are now kept with the table: a
// `(kept — …)` skip that names it, and the re-run deletes them once the table goes. The run still ends as a failure, with the
// solution kept.
//
// `icons`, `bound` and `selfRef` are what the ENVIRONMENT holds: the web resources each table is the icon of, the global choices its
// columns bind, and the table a relationship to itself hangs on. Each is refused only while that table exists, and a table's delete
// takes its own relationship to itself with it (the plan relies on that: the deferred delete then reads "not found").
function dependentsEnvironment({ icons = {}, bound = {}, selfRef = {}, ...state }) {
  const sdk = ruleEnvironment(state);
  const exists = (table) => sdk.db.tables.has(table);
  const refused = (what, id, by) => Object.assign(new Error(`HTTP 400: The ${what}(${id}) component cannot be deleted because it is referenced by ${by} other components.`), { statusCode: 400 });
  const deleteWebResource = sdk.deleteWebResource;
  sdk.deleteWebResource = async (id) => {
    const row = Object.values(sdk.db.webresources).find((w) => w.webresourceid === id);
    if (row && Object.entries(icons).some(([table, names]) => exists(table) && names.includes(row.name))) {
      sdk.calls.push({ method: 'deleteWebResource', id });
      throw refused('WebResource', id, 1);
    }
    return deleteWebResource(id);
  };
  const deleteGlobalOptionSet = sdk.deleteGlobalOptionSet;
  sdk.deleteGlobalOptionSet = async (name) => {
    if (Object.entries(bound).some(([table, names]) => exists(table) && names.includes(name))) {
      sdk.calls.push({ method: 'deleteGlobalOptionSet', name });
      throw refused('OptionSet', name, 1);
    }
    return deleteGlobalOptionSet(name);
  };
  const deleteRelationship = sdk.deleteRelationship;
  sdk.deleteRelationship = async (schemaName) => {
    if (sdk.db.relationships.has(schemaName) && selfRef[schemaName] && exists(selfRef[schemaName])) {
      sdk.calls.push({ method: 'deleteRelationship', schemaName });
      throw refused('EntityRelationship', schemaName, 2);
    }
    return deleteRelationship(schemaName);
  };
  const deleteTable = sdk.deleteTable;
  sdk.deleteTable = async (logical) => {
    try {
      return await deleteTable(logical);
    } finally {
      for (const [schemaName, table] of Object.entries(selfRef)) if (table === logical && !exists(table)) sdk.db.relationships.delete(schemaName);
    }
  };
  return sdk;
}

// Two tables: `new_ticket` carries the rule that fails and `new_customer` is deleted as ever. Each has an icon, a column that binds a
// global choice and a relationship to itself; the script is a web resource that is nobody's icon, and one more relationship joins the
// two tables (it goes before any table, so a table kept later does not hold it).
const dependentsSpec = (over = {}) => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [
    { schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' }, vectorIcon: 'new_ticket.svg', columns: [{ schemaName: 'new_priority', type: 'Choice', globalChoice: 'new_priority' }] },
    { schemaName: 'new_customer', primaryAttribute: { schemaName: 'new_name' }, vectorIcon: 'new_customer.svg', columns: [{ schemaName: 'new_tier', type: 'Choice', globalChoice: 'new_tier' }] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'new_customer', referencing: 'new_ticket', lookup: { schemaName: 'new_CustomerId' } },
    { type: 'OneToMany', referenced: 'new_ticket', referencing: 'new_ticket', lookup: { schemaName: 'new_ParentTicketId' } },
    { type: 'OneToMany', referenced: 'new_customer', referencing: 'new_customer', lookup: { schemaName: 'new_ParentCustomerId' } },
  ],
  webResources: [
    { name: 'new_ticket.svg', type: 'svg', content: '<svg/>' },
    { name: 'new_customer.svg', type: 'svg', content: '<svg/>' },
    { name: 'new_ticket.js', type: 'js', content: '' },
  ],
  globalChoices: [
    { name: 'new_priority', displayName: 'Priority', options: ['Low', 'High'] },
    { name: 'new_tier', displayName: 'Tier', options: ['Gold', 'Silver'] },
  ],
  businessRules: [{ entity: 'new_ticket', name: 'Gate' }],
  ...over,
});
const dependentsWorld = (over = {}) => dependentsEnvironment({
  tables: ['new_ticket', 'new_customer'],
  relationships: ['new_customer_new_ticket', 'new_ticket_new_ticket', 'new_customer_new_customer'],
  webresources: {
    'new_ticket.svg': { webresourceid: 'wr-ticket', name: 'new_ticket.svg' },
    'new_customer.svg': { webresourceid: 'wr-customer', name: 'new_customer.svg' },
    'new_ticket.js': { webresourceid: 'wr-js', name: 'new_ticket.js' },
  },
  globalchoices: ['new_priority', 'new_tier'],
  rules: ruleRows('Gate', 'new_ticket', 'gate'),
  icons: { new_ticket: ['new_ticket.svg'], new_customer: ['new_customer.svg'] },
  bound: { new_ticket: ['new_priority'], new_customer: ['new_tier'] },
  selfRef: { new_ticket_new_ticket: 'new_ticket', new_customer_new_customer: 'new_customer' },
  ...over,
});
const keptWithTable = (label, how, tables = 1) => `${label} (kept — ${how}, and ${tables > 1 ? 'those tables are' : 'that table is'} kept because business rule(s) on ${tables > 1 ? 'them' : 'it'} could not be deleted; a re-run deletes it once ${tables > 1 ? 'they are' : 'the table is'} gone)`;
const solutionKept = /^solution S \(kept — 1 earlier step\(s\) failed/;

test('a table kept for a failed rule keeps its icon, the global choice its column binds and its relationship to itself too — one failure is reported, everything else goes as before', async () => {
  const sdk = dependentsWorld({ failNextDelete: ['gate-def'] });
  const events = [];
  const res = await runTeardown(dependentsSpec(), { apply: true }, { sdk, emit: (e) => events.push(e) });

  // The one real failure. Before, the platform's three refusals were reported next to it, as three more failed steps.
  assert.strictEqual(res.ok, false, 'the rule failed, so the run is a failure');
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)']);
  assert.deepStrictEqual(events.filter((e) => e.status === 'error').map((e) => e.label), ['business rule "Gate" (new_ticket)']);

  // What is kept, in the order the plan reaches it — each a `(kept — …)` skip that names the table, and the solution last. Between
  // them, the deleted table's relationship to itself, which went with its table: its step found nothing, and says so.
  assert.deepStrictEqual(res.skipped.slice(0, 5), [
    keptTableLabel('new_ticket', ['Gate']),
    keptWithTable('relationship new_ticket_new_ticket', 'it relates table new_ticket to itself'),
    'relationship new_customer_new_customer',
    keptWithTable('web resource new_ticket.svg', 'it is the icon of table new_ticket'),
    keptWithTable('global choice new_priority', 'a column of table new_ticket binds it'),
  ]);
  assert.strictEqual(res.skipped.length, 6, JSON.stringify(res.skipped));
  assert.match(res.skipped[5], solutionKept, 'the solution is kept for the re-run, as for any earlier failure');
  assert.deepStrictEqual(events.filter((e) => e.status === 'skip').map((e) => [e.phase, e.skip]), [
    ['tables', 'kept'], ['relationships', 'kept'], ['relationships', 'not-found'], ['web-resources', 'kept'], ['global-choices', 'kept'], ['solution', 'kept'],
  ], 'each is a kept skip, which the summary counts as kept');

  // What was deleted as before: the other table with everything it holds, the script, the relationship between the two tables.
  assert.deepStrictEqual(res.deleted.table, ['new_customer']);
  assert.deepStrictEqual(res.deleted.webResource, ['wr-customer', 'wr-js']);
  assert.deepStrictEqual(res.deleted.globalChoice, ['new_tier']);
  assert.deepStrictEqual(res.deleted.relationship, ['new_customer_new_ticket']);

  // What the environment holds afterwards: the table with the rule and everything that hangs on it, nothing the platform refused.
  assert.deepStrictEqual([...sdk.db.tables], ['new_ticket']);
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), ['new_ticket.svg']);
  assert.deepStrictEqual([...sdk.db.globalchoices], ['new_priority']);
  assert.deepStrictEqual([...sdk.db.relationships], ['new_ticket_new_ticket']);
  assert.deepStrictEqual(sdk.workflowIds(), ['gate-def', 'gate-copy']);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), ['S']);
  assert.deepStrictEqual(sdk.stranded(), []);

  // No delete the platform would refuse is sent, and the failed rule delete is still sent once.
  const sent = ruleWrites(sdk);
  for (const refusedDelete of ['deleteWebResource wr-ticket', 'deleteGlobalOptionSet new_priority', 'deleteRelationship new_ticket_new_ticket']) {
    assert.ok(!sent.includes(refusedDelete), `${refusedDelete} was sent: ${sent.join(' | ')}`);
  }
  assert.strictEqual(sent.filter((line) => line === 'deleteRecord workflow gate-def').length, 1);
});

test('the re-run, with the fault gone, deletes the rule, the table and everything that was kept with it', async () => {
  const sdk = dependentsWorld({ failNextDelete: ['gate-def'] });
  const failed = await runTeardown(dependentsSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(failed.ok, false);

  const from = sdk.calls.length;
  const again = await runTeardown(dependentsSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(again.ok, true, JSON.stringify(again.errors));
  assert.deepStrictEqual(again.skipped.filter((s) => /kept/.test(s)), [], 'nothing is kept once the rule is deletable');
  assert.deepStrictEqual(ruleWrites(sdk, from), [
    'deleteRecord workflow gate-def',
    'deleteRecord workflow gate-copy',
    'deleteRelationship new_customer_new_ticket', // gone in the first run: the tolerated not-found
    'deleteTable new_ticket',
    'deleteTable new_customer', // gone in the first run
    'deleteRelationship new_ticket_new_ticket', // went with its table: the tolerated not-found the plan counts on
    'deleteRelationship new_customer_new_customer',
    'deleteWebResource wr-ticket',
    'deleteGlobalOptionSet new_priority',
    'deleteGlobalOptionSet new_tier',
    'deleteSolution sol-1',
  ]);
  assert.deepStrictEqual([...sdk.db.tables], []);
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), []);
  assert.deepStrictEqual([...sdk.db.globalchoices], []);
  assert.deepStrictEqual([...sdk.db.relationships], []);
  assert.deepStrictEqual(sdk.workflowIds(), []);
  assert.deepStrictEqual(Object.keys(sdk.db.solutions), []);
});

// The control: with no failed rule nothing is kept, and every request goes out as it always did — in the same order, the same number.
test('with no failed rule the same spec is torn down exactly as before: the same requests in the same order, nothing kept', async () => {
  const sdk = dependentsWorld();
  const res = await runTeardown(dependentsSpec(), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  // Nothing kept: the only steps that skip are the two relationships to themselves, which went with their tables and so find nothing.
  assert.deepStrictEqual(res.skipped, ['relationship new_ticket_new_ticket', 'relationship new_customer_new_customer']);
  assert.deepStrictEqual(ruleRequests(sdk), [
    'queryRecords workflow',
    'updateRecord workflow gate-def {"statecode":0,"statuscode":1}',
    'deleteRecord workflow gate-def',
    'deleteRecord workflow gate-copy',
    'deleteRelationship new_customer_new_ticket',
    'findTables new_ticket',
    'deleteTable new_ticket',
    'findTables new_customer',
    'deleteTable new_customer',
    'deleteRelationship new_ticket_new_ticket',
    'deleteRelationship new_customer_new_customer',
    'resolveArtifact webResource',
    'deleteWebResource wr-ticket',
    'resolveArtifact webResource',
    'deleteWebResource wr-customer',
    'resolveArtifact webResource',
    'deleteWebResource wr-js',
    'deleteGlobalOptionSet new_priority',
    'deleteGlobalOptionSet new_tier',
    'resolveArtifact solution',
    'deleteSolution sol-1',
  ]);
  assert.deepStrictEqual([...sdk.db.tables], []);
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), []);
  assert.deepStrictEqual([...sdk.db.globalchoices], []);
  assert.deepStrictEqual([...sdk.db.relationships], []);
});

test('an icon and a global choice that the kept table and a deleted table share stay while the kept table needs them', async () => {
  const shared = (spec) => ({
    ...spec,
    entities: spec.entities.map((e) => ({ ...e, vectorIcon: 'shared.svg', columns: [{ schemaName: 'new_level', type: 'Choice', globalChoice: 'new_level' }] })),
    webResources: [{ name: 'shared.svg', type: 'svg', content: '<svg/>' }],
    globalChoices: [{ name: 'new_level', displayName: 'Level', options: ['Low', 'High'] }],
  });
  const sdk = dependentsWorld({
    failNextDelete: ['gate-def'],
    webresources: { 'shared.svg': { webresourceid: 'wr-shared', name: 'shared.svg' } },
    globalchoices: ['new_level'],
    icons: { new_ticket: ['shared.svg'], new_customer: ['shared.svg'] },
    bound: { new_ticket: ['new_level'], new_customer: ['new_level'] },
  });
  const res = await runTeardown(shared(dependentsSpec()), { apply: true }, { sdk, emit: () => {} });

  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)']);
  // Named by the table that is kept — the other table is deleted in this run and holds nothing.
  assert.ok(res.skipped.includes(keptWithTable('web resource shared.svg', 'it is the icon of table new_ticket')), JSON.stringify(res.skipped));
  assert.ok(res.skipped.includes(keptWithTable('global choice new_level', 'a column of table new_ticket binds it')), JSON.stringify(res.skipped));
  assert.deepStrictEqual(res.deleted.table, ['new_customer']);
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), ['shared.svg']);
  assert.deepStrictEqual([...sdk.db.globalchoices], ['new_level']);

  // Once the other table is deleted too (a later run, the rule deletable) both go with the last table that needed them.
  const again = await runTeardown(shared(dependentsSpec()), { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(again.ok, true, JSON.stringify(again.errors));
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), []);
  assert.deepStrictEqual([...sdk.db.globalchoices], []);
});

test('an icon shared by two kept tables names both, and a table the run deletes holds nothing', async () => {
  const sdk = dependentsWorld({
    failNextDelete: ['gate-def', 'lock-def'],
    rules: [...ruleRows('Gate', 'new_ticket', 'gate'), ...ruleRows('Lock', 'new_customer', 'lock')],
    webresources: { 'shared.svg': { webresourceid: 'wr-shared', name: 'shared.svg' } },
    icons: { new_ticket: ['shared.svg'], new_customer: ['shared.svg'] },
  });
  const spec = dependentsSpec({
    entities: dependentsSpec().entities.map((e) => ({ ...e, vectorIcon: 'shared.svg' })),
    webResources: [{ name: 'shared.svg', type: 'svg', content: '<svg/>' }],
    businessRules: [{ entity: 'new_ticket', name: 'Gate' }, { entity: 'new_customer', name: 'Lock' }],
  });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['business rule "Gate" (new_ticket)', 'business rule "Lock" (new_customer)']);
  assert.ok(res.skipped.includes(keptWithTable('web resource shared.svg', 'it is the icon of table new_ticket; it is the icon of table new_customer', 2)), JSON.stringify(res.skipped));
  assert.deepStrictEqual(Object.keys(sdk.db.webresources), ['shared.svg']);
  assert.deepStrictEqual([...sdk.db.tables].sort(), ['new_customer', 'new_ticket']);
});

test('a reused table that a failed rule is on is not a table this run keeps — what hangs on it is sent, and refused, exactly as before', async () => {
  const sdk = dependentsWorld({ failNextDelete: ['gate-def'] });
  const spec = dependentsSpec();
  spec.entities[0].existing = true;
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(res.errors.map((e) => e.step), [
    'business rule "Gate" (new_ticket)',
    'relationship new_ticket_new_ticket',
    'web resource new_ticket.svg',
    'global choice new_priority',
  ]);
  assert.ok(res.skipped.includes('table new_ticket (reused table (existing: true) — not created by this build)'), JSON.stringify(res.skipped));
  assert.ok(!res.skipped.some((s) => /^(relationship|web resource|global choice) .*kept — .*business rule/.test(s)), 'its own reason stands; nothing else is kept for a rule');
});

test('a kept table\'s icon that the environment no longer has reads "not found", as before — nothing is kept for what is not there', async () => {
  const sdk = dependentsWorld({ failNextDelete: ['gate-def'], webresources: { 'new_customer.svg': { webresourceid: 'wr-customer', name: 'new_customer.svg' } } });
  const events = [];
  const res = await runTeardown(dependentsSpec(), { apply: true }, { sdk, emit: (e) => events.push(e) });
  assert.ok(res.skipped.includes('web resource new_ticket.svg'), JSON.stringify(res.skipped));
  assert.ok(events.some((e) => e.phase === 'web-resources' && e.status === 'skip' && e.skip === 'not-found' && e.label === 'web resource new_ticket.svg (not found)'), JSON.stringify(events.filter((e) => e.phase === 'web-resources')));
});

test('the plan says which tables hold a web resource, a global choice and a relationship to itself — and the plan itself is as it was', () => {
  const steps = planTeardown(dependentsSpec());
  const heldBy = (kind, key) => (steps.find((s) => s.kind === kind && (s.target.name === key || s.target.schemaName === key)) || {}).heldBy;
  assert.deepStrictEqual(heldBy('webResource', 'new_ticket.svg'), [{ table: 'new_ticket', by: 'icon' }]);
  assert.deepStrictEqual(heldBy('webResource', 'new_customer.svg'), [{ table: 'new_customer', by: 'icon' }]);
  assert.strictEqual(heldBy('webResource', 'new_ticket.js'), undefined, 'a script is nobody\'s icon');
  assert.deepStrictEqual(heldBy('globalChoice', 'new_priority'), [{ table: 'new_ticket', by: 'column' }]);
  assert.deepStrictEqual(heldBy('relationship', 'new_ticket_new_ticket'), [{ table: 'new_ticket', by: 'itself' }]);
  assert.strictEqual(heldBy('relationship', 'new_customer_new_ticket'), undefined, 'a relationship between two tables goes before the tables, so no table holds it');
  // Same labels, same order — a dry run prints exactly this.
  assert.deepStrictEqual(steps.map((s) => s.label), [
    'business rule "Gate" (new_ticket)',
    'reset default views for new_ticket (drop parent lookups)',
    'reset default views for new_customer (drop parent lookups)',
    'relationship new_customer_new_ticket',
    'table new_ticket',
    'table new_customer',
    'relationship new_ticket_new_ticket',
    'relationship new_customer_new_customer',
    'web resource new_ticket.svg',
    'web resource new_customer.svg',
    'web resource new_ticket.js',
    'global choice new_priority',
    'global choice new_tier',
    'solution S',
  ]);
});

test('what a table holds follows how the build made it: an icon by its lower-cased name, a global choice by the exact name a Choice column asks for', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [{
      schemaName: 'new_Ticket',
      primaryAttribute: { schemaName: 'new_name' },
      vectorIcon: 'NEW_Glyph.svg',
      icon: 'new_photo.png',
      columns: [
        { schemaName: 'new_tags', type: 'MultiChoice', globalChoice: 'new_tags' },
        // The build binds a column by looking the name up exactly, so a reference in another letter case was never bound: the column got
        // inline options of its own instead, and the global choice has nothing to wait for.
        { schemaName: 'new_stage', type: 'Choice', globalChoice: 'NEW_STAGE' },
        // Only a Choice or MultiChoice column binds a global choice; on any other type the name is ignored.
        { schemaName: 'new_note', type: 'Text', globalChoice: 'new_note' },
      ],
    }],
    relationships: [
      { type: 'OneToMany', referenced: 'New_Ticket', referencing: 'new_ticket', lookup: { schemaName: 'new_ParentId' } },
      { type: 'ManyToMany', schemaName: 'new_ticket_related', entity1: 'new_ticket', entity2: 'new_ticket' },
    ],
    webResources: [{ name: 'new_glyph.svg', type: 'svg', content: '<svg/>' }, { name: 'new_photo.png', type: 'png', contentBase64: '' }],
    globalChoices: [{ name: 'new_tags', options: ['a'] }, { name: 'new_stage', options: ['a'] }, { name: 'new_note', options: ['a'] }],
  };
  const steps = planTeardown(spec);
  const heldBy = (kind, key) => (steps.find((s) => s.kind === kind && (s.target.name === key || s.target.schemaName === key)) || {}).heldBy;
  assert.deepStrictEqual(heldBy('webResource', 'new_glyph.svg'), [{ table: 'new_ticket', by: 'icon' }], 'a web resource name is not case-sensitive');
  assert.deepStrictEqual(heldBy('webResource', 'new_photo.png'), [{ table: 'new_ticket', by: 'icon' }], 'the raster icon holds its web resource too');
  assert.deepStrictEqual(heldBy('globalChoice', 'new_tags'), [{ table: 'new_ticket', by: 'column' }]);
  assert.strictEqual(heldBy('globalChoice', 'new_stage'), undefined);
  assert.strictEqual(heldBy('globalChoice', 'new_note'), undefined);
  const relationships = steps.filter((s) => s.kind === 'relationship');
  assert.deepStrictEqual(relationships.map((s) => [s.target.schemaName, s.heldBy]), [
    ['new_ticket_related', undefined], // the many-to-many, planned before the tables, as it always was
    ['new_ticket_new_ticket', [{ table: 'new_ticket', by: 'itself' }]],
  ]);
  assert.ok(steps.findIndex((s) => s === relationships[0]) < steps.findIndex((s) => s.kind === 'table'));
  assert.ok(steps.findIndex((s) => s === relationships[1]) > steps.findIndex((s) => s.kind === 'table'));
});

// --- helpers ----------------------------------------------------------------------------

test('odataStr doubles single quotes (OData literal escaping)', () => {
  assert.strictEqual(odataStr("O'Brien"), "O''Brien");
  assert.strictEqual(odataStr(null), '');
});

test('the page manifest web resource is ALWAYS torn down (even when the spec no longer declares pages)', () => {
  const base = { solution: { uniqueName: 'PgSln', publisherPrefix: 'new' }, app: { name: 'Pages App' },
    entities: [{ schemaName: 'new_widget', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ entity: 'new_widget' }] }] }] } };
  const manifest = `${appUniqueName(base)}_pagemanifest`;
  assert.ok(planTeardown({ ...base, pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }] }).some((s) => s.kind === 'webResource' && s.target.name === manifest), 'with pages');
  assert.ok(planTeardown(base).some((s) => s.kind === 'webResource' && s.target.name === manifest), 'without pages — the derived manifest is still cleaned up');
});

test('deleteStep tolerates a not-found error for non-tolerateNotFound kinds', async () => {
  const sdk = {
    deleteWebResource: async (id) => {
      const err = new Error('Not found');
      err.statusCode = 404;
      throw err;
    },
  };
  const { deletedIds } = await deleteStep(sdk, KIND_HANDLERS.webResource, [{ id: 'wr-1' }]);
  assert.deepStrictEqual(deletedIds, ['wr-1']);
});

// --- aiSummary teardown --------------------------------------------------------

test('teardown plans an ai-summaries step (before tables) for each candidate and calls removeRowSummary', async () => {
  // Spec with one content entity (has a Memo col) + spec.ai.summaries = { default:'auto' }
  const spec = {
    solution: { uniqueName: 'AiTest', publisherPrefix: 'new' },
    app: { name: 'AiApp' },
    entities: [
      {
        schemaName: 'new_memo',
        displayName: 'Memo',
        primaryAttribute: { schemaName: 'new_name' },
        columns: [{ schemaName: 'new_body', displayName: 'Body', type: 'Memo' }],
      },
    ],
    relationships: [],
    ai: { summaries: { default: 'auto' } },
  };

  const plan = planTeardown(spec);
  const aiIdx = plan.findIndex((s) => s.kind === 'aiSummary');
  const tableIdx = plan.findIndex((s) => s.kind === 'table');
  assert.ok(aiIdx !== -1, 'aiSummary step present');
  assert.ok(tableIdx === -1 || aiIdx < tableIdx, 'aiSummary step precedes table steps');
  assert.strictEqual(plan[aiIdx].phase, 'ai-summaries');
  assert.strictEqual(plan[aiIdx].target.entityLogicalName, 'new_memo');

  // Run with a mock sdk that records removeRowSummary calls. The SDK looks the row summary up itself and answers { removed: true } for the one the environment holds.
  const removeCalls = [];
  const sdk = {
    resolveArtifact: async (kind, identity) => {
      if (kind === 'app') return [];
      if (kind === 'solution') return [{ id: 'sol-1', name: 'AiTest' }];
      return [];
    },
    removeRowSummary: async (args) => { removeCalls.push(args); return { removed: true }; },
    deleteTable: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
    deleteSolution: async () => {},
  };
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.ok(removeCalls.some((c) => c.entityLogicalName === 'new_memo'), 'removeRowSummary called for the candidate table');
  assert.deepStrictEqual(res.deleted.aiSummary, ['new_memo'], 'and its answer is a deletion');
});

test('planTeardown omits ai-summaries steps when the spec has no `ai` block at all', () => {
  const steps = planTeardown(fullSpec()); // no spec.ai
  assert.ok(!steps.some((s) => s.kind === 'aiSummary'), 'no aiSummary steps when the spec opts out of ai entirely');
});

// The regression this section now guards, found by a LIVE teardown rather than by review.
//
// The build calls `selectSummaryTables` UNCONDITIONALLY whenever `spec.ai` exists, so a spec that
// carries only `ai.appFeatures` still gets a row summary per eligible table. Teardown used to plan
// its removal only `if (spec.ai && spec.ai.summaries)`, so for exactly that spec it planned nothing —
// and the orphaned `msdyn_aimodel` references the table, so Dataverse then REFUSED the table delete:
//   ✗ table new_uptakeorder — HTTP 400 … referenced by 1 other components
// Teardown finished "with errors" having left the table and everything in it behind.
//
// Asserted as build/teardown SYMMETRY rather than as "an aiSummary step exists": the two must plan
// over the identical set, which is the property that was violated, and a one-off existence check
// would not catch the next divergence (`default: 'off'` plus a per-table opt-in, say).
test('teardown plans a row-summary removal for a spec with ai.appFeatures and NO summaries block', () => {
  const { selectSummaryTables } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'ai-candidates.js'));
  const spec = {
    solution: { uniqueName: 'AiTest', publisherPrefix: 'new' },
    app: { name: 'AiApp' },
    entities: [
      { schemaName: 'new_memo', displayName: 'Memo', primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_body', displayName: 'Body', type: 'Memo' }] },
    ],
    relationships: [],
    ai: { appFeatures: { formFill: true } }, // no `summaries` — the shape that regressed
  };

  const built = selectSummaryTables(spec).map((s) => String(s).toLowerCase());
  assert.deepStrictEqual(built, ['new_memo'], 'precondition: the BUILD would create a summary here');

  const plan = planTeardown(spec);
  const planned = plan.filter((s) => s.kind === 'aiSummary').map((s) => s.target.entityLogicalName);
  assert.deepStrictEqual(planned, built, 'teardown must plan exactly the set the build creates');

  const aiIdx = plan.findIndex((s) => s.kind === 'aiSummary');
  const tableIdx = plan.findIndex((s) => s.kind === 'table');
  assert.ok(tableIdx === -1 || aiIdx < tableIdx,
    'the summary must be removed BEFORE the table, or Dataverse refuses the table delete');
});

test('planTeardown omits ai-summaries steps when default is off and no overrides', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_body', type: 'Memo' }] }],
    relationships: [],
    ai: { summaries: { default: 'off' } },
  };
  const steps = planTeardown(spec);
  assert.ok(!steps.some((s) => s.kind === 'aiSummary'), 'no aiSummary when default is off');
});

// ── Restricted-solution skip (found by live teardown of a DOWNLOADED spec): a downloaded spec whose
// real solution wasn't recovered defaults its solution to the built-in 'Default', which Dataverse
// refuses to delete ("Attempting to delete a restricted solution Default", HTTP 400). Teardown must
// SKIP restricted system solutions (Active/Default/Basic) with an auditable reason — not error. ──
test('teardown SKIPS a restricted system solution (uniquename Default) without erroring', async () => {
  const spec = { app: { name: 'X' }, solution: { uniqueName: 'Default', publisherPrefix: 'new' }, entities: [] };
  // Default exists in the org (as it always does); teardown must not attempt to delete it.
  const sdk = mockSdk({ solutions: { Default: { solutionid: 'sol-def', uniquename: 'Default' } } });
  const res = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(res.ok, true, 'a restricted solution is skipped, not an error');
  assert.ok(
    res.skipped.some((s) => /solution/i.test(s) && /restricted/i.test(s)),
    `expected a restricted-solution skip reason, got ${JSON.stringify(res.skipped)}`
  );
  assert.ok(!sdk.calls.some((c) => c.method === 'deleteSolution'), 'must NOT attempt to delete the restricted solution');
});

test('teardown still deletes a real (non-restricted) solution — regression', async () => {
  const spec = { app: { name: 'X' }, solution: { uniqueName: 'NucleoLive2', publisherPrefix: 'new' }, entities: [] };
  const sdk = mockSdk({ solutions: { NucleoLive2: { solutionid: 'sol-real', uniquename: 'NucleoLive2' } } });
  const res = await runTeardown(spec, { apply: true }, { sdk });
  assert.strictEqual(res.ok, true);
  assert.ok(
    sdk.calls.some((c) => c.method === 'deleteSolution' && c.id === 'sol-real'),
    'the real solution must still be deleted'
  );
  assert.ok(res.deleted.solution && res.deleted.solution.includes('sol-real'));
});

// --- Security persona roles ---------------------------------------------------

test('planTeardown orders persona roles AFTER forms and before the data model', () => {
  const spec = Object.assign(fullSpec(), { personas: [
    { persona: 'Agent', jobs: [{ name: 'w', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] },
    { persona: 'Lead', jobs: [{ name: 'm', privileges: [{ entity: 'new_ticket', access: ['read', 'write'] }] }] },
  ] });
  const kinds = planTeardown(spec).map((s) => s.kind);
  assert.strictEqual(kinds[0], 'app');
  // Generative pages are torn down immediately after the app (the SDK no longer cascades them).
  assert.strictEqual(kinds[1], 'genpage');

  // Roles come AFTER forms. `forms[].securityRoles` writes the role id into the form's formxml as a
  // `<DisplayConditions>` entry, and the platform treats that as a real dependency.
  // MEASURED live: deleting the role first answered
  //   HTTP 400 ... The Role(<id>) component cannot be deleted because it is referenced by 1 other
  //   components
  // and the identical delete returned 204 with zero reported dependencies once the forms were gone.
  assert.ok(kinds.indexOf('role') > kinds.lastIndexOf('form'),
    `roles must be deleted after every form; order was ${JSON.stringify(kinds)}`);

  // And still BEFORE any relationship/table delete — the original reason they were early. A role
  // holding a table's privileges can block that table's delete, so this constraint has to survive
  // the move rather than be traded away for the one above.
  assert.ok(kinds.lastIndexOf('role') < kinds.indexOf('relationship'), 'roles before relationships/tables');
  assert.strictEqual(kinds.filter((k) => k === 'role').length, 2, 'both personas are still planned');
});

test('role handler resolves ONLY SDK-authored (marker) unmanaged roles — never a foreign same-name role', async () => {
  const rows = [
    { roleid: '6f3c1b2a-0000-4000-8000-0000000000b1', name: 'Agent', description: SDK_ROLE_MARKER, ismanaged: false }, // ours → delete
    { roleid: '6f3c1b2a-0000-4000-8000-0000000000b2', name: 'Agent', description: 'hand-built by an admin', ismanaged: false }, // foreign → skip (SEC-1)
    { roleid: '6f3c1b2a-0000-4000-8000-0000000000b3', name: 'Agent', description: SDK_ROLE_MARKER, ismanaged: true }, // managed → skip
  ];
  const sdk = { queryRecords: async (entity) => (entity === 'businessunit' ? [{ businessunitid: '00000000-0000-0000-0000-000000000001' }] : entity === 'appmodule' ? [] : rows), deleteSecurityRole: async () => {} };
  const items = await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent' });
  assert.deepStrictEqual(items, [{ id: '6f3c1b2a-0000-4000-8000-0000000000b1', name: 'Agent' }]);
});

test('role handler SKIPS a role still associated with another app (never breaks a shared persona role)', async () => {
  // Teardown deletes the app first, so a remaining app association means another app shares this role.
  const sdk = {
    queryRecords: async (entity) => {
      if (entity === 'businessunit') return [{ businessunitid: '00000000-0000-0000-0000-000000000001' }];
      if (entity === 'appmodule') return [{ appmoduleid: 'other-app' }]; // still used by another app
      return [{ roleid: '11111111-1111-1111-1111-111111111111', name: 'Agent', description: SDK_ROLE_MARKER, ismanaged: false }];
    },
    deleteSecurityRole: async () => {},
  };
  assert.deepStrictEqual(await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent' }), [], 'a role another app still uses must not be deleted');
});

test('role handler FAILS CLOSED when the business unit cannot be resolved (deletes nothing — no cross-BU risk)', async () => {
  // A destructive op must never fall back to a name-only match; an unresolvable BU → delete nothing.
  const sdk = { queryRecords: async (entity) => (entity === 'businessunit' ? [] : [{ roleid: 'r1', description: SDK_ROLE_MARKER, ismanaged: false }]), deleteSecurityRole: async () => {} };
  assert.deepStrictEqual(await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent' }), []);
});

test('role handler del() deletes by role id via deleteSecurityRole', async () => {
  const deleted = [];
  const sdk = { deleteSecurityRole: async (id) => deleted.push(id) };
  await KIND_HANDLERS.role.del(sdk, { id: 'r1', name: 'Agent' });
  assert.deepStrictEqual(deleted, ['r1']);
});

test('role handler resolves nothing (deletes nothing) when the bundle lacks role support — fail-safe', async () => {
  assert.deepStrictEqual(await KIND_HANDLERS.role.resolve({}, { name: 'Agent' }), []);
});

test('role handler swallows a query failure by resolving nothing (never deletes an unproven role)', async () => {
  const sdk = { queryRecords: async () => { throw new Error('no role table'); }, deleteSecurityRole: async () => {} };
  assert.deepStrictEqual(await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent' }), []);
});

test('role handler scopes the role query to the resolved root business unit (prevents cross-BU over-delete)', async () => {
  const BU = '00000000-0000-0000-0000-000000000042';
  const queries = [];
  const sdk = {
    queryRecords: async (entity, opts) => {
      queries.push({ entity, filter: opts.filter });
      if (entity === 'businessunit') return [{ businessunitid: BU }]; // root BU (no explicit persona BU)
      if (entity === 'appmodule') return []; // no app still uses it
      return [{ roleid: '6f3c1b2a-0000-4000-8000-0000000000b1', name: 'Agent', description: SDK_ROLE_MARKER, ismanaged: false }];
    },
    deleteSecurityRole: async () => {},
  };
  const items = await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent' });
  assert.deepStrictEqual(items, [{ id: '6f3c1b2a-0000-4000-8000-0000000000b1', name: 'Agent' }]);
  const roleQ = queries.find((q) => q.entity === 'role');
  assert.ok(roleQ.filter.includes(`_businessunitid_value eq ${BU}`), `role query must be BU-scoped: ${roleQ.filter}`);
});

test('role handler uses an explicit persona businessUnitId (no root-BU lookup needed)', async () => {
  const BU = '00000000-0000-0000-0000-0000000000ab';
  const queries = [];
  const sdk = {
    queryRecords: async (entity, opts) => { queries.push({ entity, filter: opts.filter }); return entity === 'role' ? [{ roleid: '6f3c1b2a-0000-4000-8000-0000000000b1', description: SDK_ROLE_MARKER, ismanaged: false }] : []; },
    deleteSecurityRole: async () => {},
  };
  await KIND_HANDLERS.role.resolve(sdk, { name: 'Agent', businessUnitId: BU });
  assert.ok(!queries.some((q) => q.entity === 'businessunit'), 'an explicit BU skips the root-BU lookup');
  assert.ok(queries.find((q) => q.entity === 'role').filter.includes(`_businessunitid_value eq ${BU}`));
});

test('planTeardown trims the persona name in the role step (matches the SDK-created name)', () => {
  const spec = Object.assign(fullSpec(), { personas: [{ persona: '  Agent  ', jobs: [{ name: 'w', privileges: [{ entity: 'new_ticket', access: ['read'] }] }] }] });
  const roleStep = planTeardown(spec).find((s) => s.kind === 'role');
  assert.strictEqual(roleStep.target.name, 'Agent');
});


// ---------------------------------------------------------------------------------------------
// Generative pages: the SDK's deleteAppCascade no longer removes them, so teardown
// owns that decision for the pages IT authored. These pin who deletes what, and when it backs off.
// ---------------------------------------------------------------------------------------------

// A minimal SDK stand-in for the genpage handler: the page manifest (in a web resource) that says
// which pages this build authored, and the live pages (their rows in the SAVED layer, which is what
// teardown reads) used to skip ones already gone. The `uxagentprojectfile` branch exists ONLY so tests
// can prove the handler never touches it — deleting the project cascades to its files, and deleting
// them ourselves would gut a page the platform is about to refuse to delete.
function genpageSdk({ manifestPages = [], livePages = [], files = {} } = {}) {
  const deleted = [];
  const queried = [];
  const manifestJson = JSON.stringify({ schemaVersion: 1, pages: manifestPages });
  const sdk = {
    async queryRecords(entity, opts = {}) {
      queried.push(entity);
      const filter = String(opts.filter || '');
      if (entity === 'webresource') {
        return [{ content: Buffer.from(manifestJson, 'utf8').toString('base64') }];
      }
      if (entity === 'uxagentprojectfile') {
        const owner = (/_uxagentprojectid_value eq ([0-9a-f-]+)/i.exec(filter) || [])[1] || '';
        return (files[owner.toLowerCase()] || []).map((id) => ({ uxagentprojectfileid: id }));
      }
      return [];
    },
    // The saved layer of the page table: { value: [{ uxagentprojectid, name, componentstate }] }. Any other read is refused, as it is when no Dataverse client is there.
    dataverse: {
      async get(url) {
        if (isFormScan(url)) return noFormRows();
        if (!url.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) throw new Error(`unexpected read ${url}`);
        queried.push('uxagentproject (saved layer)');
        const asked = (url.match(/uxagentprojectid eq [0-9a-f-]{36}/gi) || []).map((clause) => clause.slice('uxagentprojectid eq '.length).toLowerCase());
        return { status: 200, body: { value: livePages.filter((id) => asked.includes(id.toLowerCase())).map((id) => ({ uxagentprojectid: id, name: id === PAGE_1 ? 'Overview' : 'Contoso Other', componentstate: 0 })) } };
      },
    },
    async deleteRemoteArtifact(type, id) {
      deleted.push(`${type}:${id}`);
    },
  };
  return { sdk, deleted, queried };
}
const PAGE_1 = '11111111-1111-4111-8111-111111111111';
const PAGE_2 = '22222222-2222-4222-8222-222222222222';

test('genpage resolve keeps a matching-name manifest candidate without navigation or a local receipt', async () => {
  const { sdk } = genpageSdk({
    manifestPages: [{ key: 'overview', name: 'Overview', pageId: PAGE_1 }],
    livePages: [PAGE_1, PAGE_2], // PAGE_2 exists but is not ours
  });
  const { items, kept } = await KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest', appUnique: 'new_app', pageNames: ['Overview'] });
  assert.deepStrictEqual(items, []);
  assert.deepStrictEqual(kept.map((i) => i.id), [PAGE_1]);
});

// Deleting the project cascades to its files (the uxagentproject -> uxagentprojectfile
// relationship is CascadeConfiguration Delete=Cascade), so ONE delete is both necessary and
// sufficient. Deleting files ourselves first would be destructive — see the skip test below.
// The delete is the SDK's own (`deleteRemoteArtifact('genPage')`): it removes the project row and then the conversation
// messages that point at the page, which a raw row delete left behind.
test('genpage del goes through the SDK\'s own page delete and never touches the page\'s files itself', async () => {
  const { sdk, deleted, queried } = genpageSdk({ files: { [PAGE_1.toLowerCase()]: ['f1', 'f2'] } });
  await KIND_HANDLERS.genpage.del(sdk, { id: PAGE_1, name: 'Overview' });
  assert.deepStrictEqual(deleted, [`genPage:${PAGE_1}`]);
  assert.ok(!queried.includes('uxagentprojectfile'), 'must not enumerate the page files');
});

// The SDK deletes the page FIRST and its conversation history after it. When only the history could not be fully removed, the page is
// gone and nothing points at those rows any more — a re-run finds no page and cannot retry them — so it is a warning that names them,
// not a failed step (which would keep the manifest and the solution for a re-run with nothing left to do).
test('genpage del: a page deleted whose conversation history was not fully removed is a WARNING, and the page counts as deleted', async () => {
  const history = Object.assign(new Error(`Generative page '${PAGE_1}' was deleted, but its conversation history was not fully removed — 1 of 2 message(s) could not be (m1)`), { code: 'GENPAGE_HISTORY_NOT_DELETED' });
  const sdk = { async deleteRemoteArtifact() { throw history; } };
  const ctx = { warnings: [], warn: (m) => ctx.heard.push(m), heard: [] };
  const r = await deleteStep(sdk, KIND_HANDLERS.genpage, [{ id: PAGE_1, name: 'Overview' }], ctx);
  assert.deepStrictEqual(r.deletedIds, [PAGE_1], 'the page is gone');
  assert.deepStrictEqual(r.skippedIds, []);
  assert.strictEqual(ctx.warnings.length, 1);
  assert.match(ctx.warnings[0], new RegExp(`page ${PAGE_1} was deleted, but its conversation history was not fully removed: .*m1`));
  assert.deepStrictEqual(ctx.heard, ctx.warnings, 'and the caller hears it');
  // Any other failure of the delete is still a failure.
  const refused = { async deleteRemoteArtifact() { throw Object.assign(new Error('HTTP 500'), { code: 'CONNECTION_ERROR', statusCode: 500 }); } };
  await assert.rejects(() => deleteStep(refused, KIND_HANDLERS.genpage, [{ id: PAGE_1, name: 'Overview' }], ctx), /HTTP 500/);
});

// Dataverse is the authority on whether a page is still in use: saving an app that surfaces a page
// creates a real dependency, and the DELETE then fails with "cannot be deleted because it is
// referenced by N other components" (live-measured, published or not). The delete IS the check —
// there is no pre-flight scan to go stale. (The stronger form of this — asserting the files survive
// — is below; this one pins the deleted/skipped bookkeeping.)
test('genpage records a still-referenced page as SKIPPED, not a failure', async () => {
  const err = new Error('The uxagentproject(11111111) component cannot be deleted because it is referenced by 1 other components.');
  const sdk = {
    async queryRecords() { return []; },
    async deleteRemoteArtifact() { throw err; },
  };
  const r = await deleteStep(sdk, KIND_HANDLERS.genpage, [{ id: PAGE_1, name: 'Overview' }]);
  assert.deepStrictEqual(r.deletedIds, []);
  assert.deepStrictEqual(r.skippedIds, [PAGE_1]);
});

// A referenced page is a normal outcome, so the run must say so in the operator's words. Reporting
// it as "undeletable" — the wording reserved for system/managed artifacts — would send someone
// hunting a platform problem that does not exist.
test('a dependency block reports as "still referenced", never "undeletable"', async () => {
  const err = new Error('The uxagentproject(11111111) component cannot be deleted because it is referenced by 1 other components.');
  const sdk = {
    async queryRecords() { return []; },
    async deleteRemoteArtifact() { throw err; },
  };
  const r = await deleteStep(sdk, KIND_HANDLERS.genpage, [{ id: PAGE_1, name: 'Overview' }]);
  assert.deepStrictEqual(r.skipped, [{ id: PAGE_1, reason: 'referenced' }]);
  assert.deepStrictEqual(r.skippedIds, [PAGE_1], 'union list still populated for count-only callers');
});

test('a system/managed artifact still reports as "undeletable", not "referenced"', async () => {
  const sdk = { deleteRemoteArtifact: async () => { const e = new Error('System-defined views cannot be deleted. SavedQuery Active X cannot be deleted.'); e.statusCode = 400; throw e; } };
  const r = await deleteStep(sdk, KIND_HANDLERS.view, [{ id: 'v1', name: 'Active X' }]);
  assert.deepStrictEqual(r.skipped, [{ id: 'v1', reason: 'undeletable' }]);
});

test('a dependency block is still a FAILURE for kinds that did not opt in', async () => {
  const err = new Error('The savedquery(x) component cannot be deleted because it is referenced by 1 other components.');
  const handler = { del: async () => { throw err; } };
  await assert.rejects(() => deleteStep({}, handler, [{ id: 'v1' }]), /referenced by/);
});

// THE regression this ordering exists for. Dataverse tracks a dependency on the page ROW
// (component type 10372) but NOT on its files (10373): measured on pages an app sitemap
// references, the project reports 1 dependent and its DELETE is refused, while every one of its
// files reports ZERO dependents and would delete cleanly. So if the handler deleted files first,
// a skipped page would be left as an empty shell for the app that still references it.
test('a still-referenced page is SKIPPED with its files left completely intact', async () => {
  const err = new Error('The uxagentproject(11111111) component cannot be deleted because it is referenced by 1 other components.');
  const deleted = [];
  const sdk = {
    // The page HAS files — a handler that enumerated and deleted them first would destroy the
    // content of a page the platform then refuses to delete.
    async queryRecords(entity) {
      return entity === 'uxagentprojectfile'
        ? [{ uxagentprojectfileid: 'f1' }, { uxagentprojectfileid: 'f2' }]
        : [];
    },
    async deleteRemoteArtifact(type, id) {
      deleted.push(`${type}:${id}`);
      if (type === 'genPage') throw err;
    },
  };
  const r = await deleteStep(sdk, KIND_HANDLERS.genpage, [{ id: PAGE_1, name: 'Overview' }]);
  assert.deepStrictEqual(r.skippedIds, [PAGE_1]);
  assert.deepStrictEqual(r.deletedIds, []);
  assert.deepStrictEqual(
    deleted,
    [`genPage:${PAGE_1}`],
    'the page delete must be the ONLY write attempted — its files must survive the skip'
  );
});

test('genpage resolve ignores live pages the manifest does not claim', async () => {
  const { sdk } = genpageSdk({
    manifestPages: [{ key: 'overview', name: 'Overview', pageId: PAGE_1 }],
    livePages: [PAGE_1, PAGE_2],
  });
  const { items, kept } = await KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest', appUnique: 'new_app', pageNames: ['Overview'] });
  assert.deepStrictEqual([...items, ...kept].map((i) => i.id), [PAGE_1]);
});

test('genpage deletes nothing when the live-existence query fails, and FAILS the step (cannot prove what is ours)', async () => {
  const sdk = {
    async queryRecords(entity) {
      if (entity === 'webresource') return [{ content: Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: PAGE_1 }] }), 'utf8').toString('base64') }];
      throw new Error('uxagentproject query failed');
    },
    dataverse: { async get() { throw new Error('uxagentproject query failed'); } },
    async deleteRemoteArtifact() { throw new Error('nothing may be deleted'); },
  };
  // Not an empty resolution: "none of them" would let the same run delete the manifest naming them.
  await assert.rejects(() => KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest' }), (err) => {
    assert.match(err.message, /could not check which of the 1 page\(s\) in 'new_app_pagemanifest' still exist \(uxagentproject query failed\) — no page is deleted/);
    assert.strictEqual(err.failClosed, true, 'a "not found" in the read error must not read as "no pages"');
    return true;
  });
});

test('genpage skips a page the manifest claims but that no longer exists', async () => {
  const { sdk } = genpageSdk({
    manifestPages: [{ key: 'gone', name: 'Gone', pageId: PAGE_1 }],
    livePages: [], // already deleted by hand
  });
  const { items, candidates } = await KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest' });
  assert.deepStrictEqual(items, []);
  assert.deepStrictEqual(candidates, [{ id: PAGE_1, key: 'gone', name: 'Gone', absent: true }]);
});

test('genpage deletes nothing when the manifest is absent (the app never recorded a page)', async () => {
  const queried = [];
  const sdk = { async queryRecords(entity) { queried.push(entity); return []; }, async deleteRecord() {} };
  const items = await KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest' });
  assert.deepStrictEqual(items, []);
  assert.deepStrictEqual(queried, ['webresource'], 'no manifest means no page query at all');
});

test('genpage deletes nothing when the manifest cannot be read, and FAILS the step', async () => {
  const sdk = { async queryRecords() { throw new Error('HTTP 404 Not Found from a proxy'); }, async deleteRecord() {} };
  await assert.rejects(() => KIND_HANDLERS.genpage.resolve(sdk, { manifestName: 'new_app_pagemanifest' }), (err) => {
    assert.match(err.message, /could not read the page manifest 'new_app_pagemanifest' \(HTTP 404 Not Found from a proxy\) — no page is deleted; re-run the teardown/);
    assert.strictEqual(err.failClosed, true);
    return true;
  });
});

// The manifest is the ONLY record of which pages this app authored, and the web-resources phase deletes
// it well after the pages step. Deleting it after a failed pages step left the retry nothing to find
// the pages by: it resolved none, reported ok, and the pages stayed behind for good.
function pageTeardownRun({ pageDelete, manifestRead, liveQuery, declareManifest = false } = {}) {
  const workspaceDir = pageWorkspace();
  const spec = { solution: { uniqueName: 'PgSln', publisherPrefix: 'new' }, app: { name: 'Pages App' } };
  const manifestName = `${appUniqueName(spec)}_pagemanifest`;
  if (declareManifest) spec.webResources = [{ name: manifestName.toUpperCase(), type: 'Data' }];
  const state = {
    app: true,
    pages: new Set([PAGE_1]),
    resources: new Map([[manifestName.toLowerCase(), 'wr-manifest'], [`${appUniqueName(spec)}_icon`.toLowerCase(), 'wr-icon']]),
    solution: true,
    deletes: [],
  };
  const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: PAGE_1 }] }), 'utf8').toString('base64');
  const sdk = {
    resolveArtifact: async (kind, identity) => {
      if (kind === 'app') return state.app ? [{ id: '00000000-0000-4000-8000-000000000130', name: 'Pages App', appModuleIdUnique: '00000000-0000-4000-8000-000000000131' }] : [];
      if (kind === 'webResource') {
        const id = state.resources.get(String(identity.name).toLowerCase());
        return id ? [{ id, name: identity.name }] : [];
      }
      if (kind === 'solution') return state.solution ? [{ id: 'sol-1', name: 'PgSln' }] : [];
      return [];
    },
    deleteAppCascade: async () => { state.deletes.push('app'); state.app = false; return { success: true, deleted: [], failures: [] }; },
    queryRecords: async (entity) => {
      if (entity === 'webresource') {
        if (manifestRead) manifestRead();
        return state.resources.has(manifestName.toLowerCase()) ? [{ content: manifest }] : [];
      }
      if (entity === 'appmodule') return state.app ? [{ appmoduleid: '00000000-0000-4000-8000-000000000130', appmoduleidunique: '00000000-0000-4000-8000-000000000131' }] : [];
      if (entity === 'appmodulecomponent') return [{ objectid: '00000000-0000-4000-8000-000000000132', componenttype: 62 }];
      if (entity === 'sitemap') return [{ sitemapxml: `<SiteMap><Area><Group><SubArea GenPageId="${PAGE_1}" /></Group></Area></SiteMap>` }];
      return [];
    },
    // The pages in their saved layer, which is where teardown looks for them.
    dataverse: {
      get: async (url) => {
        if (isFormScan(url)) return noFormRows();
        if (!url.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) throw new Error(`unexpected read ${url}`);
        if (liveQuery) liveQuery();
        return { status: 200, body: { value: [...state.pages].map((id) => ({ uxagentprojectid: id, name: 'Overview', componentstate: 0 })) } };
      },
    },
    deleteRemoteArtifact: async (type, id) => {
      assert.strictEqual(type, 'genPage');
      if (pageDelete) pageDelete();
      state.deletes.push(`page:${id}`);
      state.pages.delete(id);
    },
    deleteWebResource: async (id) => {
      state.deletes.push(id);
      for (const [name, rid] of state.resources) if (rid === id) state.resources.delete(name);
    },
    deleteSolution: async () => { state.deletes.push('solution'); state.solution = false; },
  };
  return { spec, sdk, state, manifestName, workspaceDir };
}

test('page-less teardown retries a transient page delete without losing verified ownership', async (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-teardown-proof-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  let fails = true;
  const run = pageTeardownRun({ pageDelete: () => { if (fails) throw new Error('HTTP 503'); } });
  assert.strictEqual(run.spec.pages, undefined);
  const first = await runTeardown(run.spec, { apply: true, workspaceDir }, { sdk: run.sdk });
  assert.strictEqual(first.ok, false);
  assert.strictEqual(run.state.app, false);
  assert.ok(run.state.pages.has(PAGE_1));
  assert.ok(run.state.resources.has(run.manifestName.toLowerCase()));
  assert.ok(run.state.solution);
  assert.ok(fs.readdirSync(workspaceDir).some((name) => name.startsWith('page-ownership.teardown.')), 'pre-delete proof must be durable');
  fails = false;
  const retry = await runTeardown(run.spec, { apply: true, workspaceDir }, { sdk: run.sdk });
  assert.strictEqual(retry.ok, true);
  assert.deepStrictEqual(retry.deleted.genpage, [PAGE_1]);
  assert.strictEqual(run.state.pages.size, 0);
  assert.ok(!run.state.resources.has(run.manifestName.toLowerCase()));
  assert.strictEqual(run.state.solution, false);
  assert.ok(!fs.readdirSync(workspaceDir).some((name) => name.startsWith('page-ownership.')), 'only completed page deletions consume proof');
});

for (const [label, fault] of [
  ['the page delete fails', { pageDelete: () => { throw new Error('HTTP 503 Service Unavailable'); } }],
  ['the manifest read fails', { manifestRead: () => { const e = new Error('Resource not found (proxy)'); e.statusCode = 404; throw e; } }],
  ['the live-page read fails', { liveQuery: () => { throw new Error('HTTP 429 Too Many Requests'); } }],
  ['the live-page read answers a gateway 404', { liveQuery: () => { throw new Error('HTTP 404 Not Found (gateway)'); } }],
]) {
  test(`teardown keeps the page manifest (and the solution) when ${label}, and a clean re-run deletes the page`, async () => {
    const faults = { ...fault };
    const run = pageTeardownRun({
      pageDelete: () => faults.pageDelete && faults.pageDelete(),
      manifestRead: () => faults.manifestRead && faults.manifestRead(),
      liveQuery: () => faults.liveQuery && faults.liveQuery(),
    });
    const events = [];
    const failed = await runTeardown(run.spec, { apply: true, workspaceDir: run.workspaceDir }, { sdk: run.sdk, emit: (e) => events.push(e) });
    assert.strictEqual(failed.ok, false);
    assert.deepStrictEqual(failed.errors.map((e) => e.step), ['generative pages proven for this app']);
    assert.ok(run.state.pages.has(PAGE_1), 'the page is still there');
    assert.ok(run.state.resources.has(run.manifestName.toLowerCase()), 'the manifest naming the page survives for the re-run');
    assert.strictEqual(run.state.resources.has(`${appUniqueName(run.spec)}_icon`.toLowerCase()), !fault.pageDelete,
      'only a page DELETE failure follows app removal; unreadable proof leaves the whole app intact');
    assert.strictEqual(run.state.app, !fault.pageDelete);
    assert.ok(run.state.solution, 'the solution is kept while a step failed');
    const kept = events.find((e) => e.status === 'skip' && e.label.includes('(page manifest)'));
    assert.ok(kept, 'the kept manifest is reported as kept on purpose, not as not-found');
    assert.match(kept.label, /kept|not attempted/);
    assert.ok(failed.skipped.some((s) => s === kept.label));

    for (const k of Object.keys(faults)) faults[k] = null;
    run.state.deletes.length = 0;
    const retry = await runTeardown(run.spec, { apply: true, workspaceDir: run.workspaceDir }, { sdk: run.sdk, emit: () => {} });
    assert.strictEqual(retry.ok, true, JSON.stringify(retry.errors));
    assert.deepStrictEqual(retry.deleted.genpage, [PAGE_1]);
    assert.strictEqual(run.state.pages.size, 0, 'the retry finds the page through the kept manifest and deletes it');
    assert.deepStrictEqual(run.state.deletes.filter((id) => !['app', 'wr-icon'].includes(id)), [`page:${PAGE_1}`, 'wr-manifest', 'solution'], 'then the manifest, then the solution');
  });
}

test('teardown retains the page manifest and solution while a proven page is still referenced', async () => {
  const run = pageTeardownRun({ pageDelete: () => { throw new Error('The uxagentproject(x) component cannot be deleted because it is referenced by 1 other components.'); } });
  const r = await runTeardown(run.spec, { apply: true, workspaceDir: run.workspaceDir }, { sdk: run.sdk, emit: () => {} });
  assert.strictEqual(r.ok, false);
  assert.ok(run.state.pages.has(PAGE_1), 'a page another consumer holds is left to it');
  assert.ok(run.state.resources.has(run.manifestName.toLowerCase()), 'proven outstanding pages keep their inventory');
  assert.ok(run.state.solution);
  assert.match(JSON.stringify(r.errors), /proven pages remain undeleted/);
});

test('teardown keeps a DECLARED web resource that carries the page manifest name (any case) when the pages step fails', async () => {
  const run = pageTeardownRun({ declareManifest: true, pageDelete: () => { throw new Error('HTTP 500'); } });
  const plan = planTeardown(run.spec);
  assert.strictEqual(plan.filter((s) => s.kind === 'webResource' && s.target.name.toLowerCase() === run.manifestName.toLowerCase()).length, 1,
    'the declared entry replaces the derived manifest step');
  const r = await runTeardown(run.spec, { apply: true, workspaceDir: run.workspaceDir }, { sdk: run.sdk, emit: () => {} });
  assert.strictEqual(r.ok, false);
  assert.ok(run.state.resources.has(run.manifestName.toLowerCase()), 'the declared manifest-named resource is kept');
});

test('a failure in a step OTHER than the pages step still deletes the page manifest', async () => {
  const run = pageTeardownRun();
  const originalDelete = run.sdk.deleteWebResource;
  run.sdk.deleteWebResource = async (id) => {
    if (id === 'wr-icon') throw new Error('HTTP 500 icon delete failed');
    return originalDelete(id);
  };
  const r = await runTeardown(run.spec, { apply: true, workspaceDir: run.workspaceDir }, { sdk: run.sdk, emit: () => {} });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.errors.map((e) => e.step), [`web resource ${appUniqueName(run.spec)}_icon (generated app icon)`]);
  assert.strictEqual(run.state.pages.size, 0);
  assert.ok(!run.state.resources.has(run.manifestName.toLowerCase()), 'the pages were handled, so the manifest has nothing left to find');
});

// --- command teardown: delete order must respect the real hierarchy depth -----------------------
//
// A flyout is THREE levels: anchor (no parent) -> intervening group (parent = anchor) -> buttons
// (parent = group). `_parentappactionid_value` is set on the group AND on the leaves, so ordering by
// "has a parent" collapses them into one bucket and can delete the group while its buttons still
// hang off it — which Dataverse rejects. Seen for real while resetting a command bar by hand: a leaf
// answered 404 because its group had already gone, i.e. the platform cascaded rather than the order
// being right.
//
// Also: the individual rows must go BEFORE the bar. They are the ones holding the web-resource
// dependency that previously stranded a form-JS resource at teardown.
test('command teardown deletes deepest-first, rows before the bar', async () => {
  const ANCHOR = 'a-anchor';
  const GROUP = 'b-group';
  const LEAF1 = 'c-leaf1';
  const LEAF2 = 'd-leaf2';
  const TOP = 'e-top';
  const sdk = {
    resolveArtifact: async () => [{ id: 'bar-1', entity: 'new_ticket' }],
    queryRecords: async (entity) => {
      assert.strictEqual(entity, 'appaction');
      // Deliberately returned shallow-first, so a correct implementation must REORDER them.
      return [
        { appactionid: ANCHOR, _parentappactionid_value: null },
        { appactionid: TOP, _parentappactionid_value: null },
        { appactionid: GROUP, _parentappactionid_value: ANCHOR },
        { appactionid: LEAF1, _parentappactionid_value: GROUP },
        { appactionid: LEAF2, _parentappactionid_value: GROUP },
      ];
    },
  };
  const items = await KIND_HANDLERS.commands.resolve(sdk, { entity: 'new_ticket', ownsTable: true });
  const order = items.map((i) => i.id);

  const pos = (id) => order.indexOf(id);
  assert.ok(pos(LEAF1) < pos(GROUP), `leaf must precede its group: ${order.join(' -> ')}`);
  assert.ok(pos(LEAF2) < pos(GROUP), `leaf must precede its group: ${order.join(' -> ')}`);
  assert.ok(pos(GROUP) < pos(ANCHOR), `group must precede its anchor: ${order.join(' -> ')}`);
  assert.ok(pos(LEAF1) < pos(TOP), 'deeper rows come before unrelated top-level rows');
  assert.strictEqual(order[order.length - 1], 'bar-1', 'the bar is deleted LAST, after every row');
});

test('command teardown survives a self-referential parent pointer', async () => {
  // Depth is computed by walking parent pointers; a cycle must not spin forever. Bad data is not
  // hypothetical here — these rows are written by several different tools.
  const sdk = {
    resolveArtifact: async () => [],
    queryRecords: async () => [
      { appactionid: 'x', _parentappactionid_value: 'y' },
      { appactionid: 'y', _parentappactionid_value: 'x' },
    ],
  };
  const items = await KIND_HANDLERS.commands.resolve(sdk, { entity: 'new_ticket', ownsTable: true });
  assert.strictEqual(items.length, 2, 'both rows are still scheduled for deletion');
});

test('command teardown still refuses to touch a bar on a table the spec does not own', async () => {
  // The fail-closed rule that predates all of this: deleting the bar on an adopted table would
  // destroy another app's buttons.
  const sdk = {
    resolveArtifact: async () => { throw new Error('must not resolve'); },
    queryRecords: async () => { throw new Error('must not query'); },
  };
  const res = await KIND_HANDLERS.commands.resolve(sdk, { entity: 'account', ownsTable: false });
  assert.deepStrictEqual(res.items, []);
  assert.match(res.skipReason, /existing\/external table/);
});

test('command teardown proceeds with the bar when the row listing fails', async () => {
  // Best-effort: an unreadable appaction list must not block the bar delete, which is the
  // pre-existing behaviour.
  const sdk = {
    resolveArtifact: async () => [{ id: 'bar-1', entity: 'new_ticket' }],
    queryRecords: async () => { throw new Error('HTTP 401'); },
  };
  const items = await KIND_HANDLERS.commands.resolve(sdk, { entity: 'new_ticket', ownsTable: true });
  assert.deepStrictEqual(items.map((i) => i.id), ['bar-1']);
});

test('a column visualization on a RETAINED table is cleared at teardown', () => {
  // A visualization is a controlconfiguration row bound to the attribute, so it goes with the table
  // when the table is deleted. A table flagged `existing: true` is deliberately KEPT, and its
  // columns would otherwise keep a renderer this spec applied — residue on somebody else's table.
  const spec = fullSpec();
  spec.entities.push({
    schemaName: 'account', displayName: 'Account', pluralName: 'Accounts', existing: true,
    primaryAttribute: { schemaName: 'name', displayName: 'Name' },
    columns: [{ schemaName: 'new_score', displayName: 'Score', type: 'Integer', visualization: 'StarRating' }],
  });
  const steps = planTeardown(spec, {});
  const viz = steps.filter((s) => s.kind === 'columnVisualization');
  assert.strictEqual(viz.length, 1, `expected one clear step, got ${JSON.stringify(viz.map((v) => v.label))}`);
  assert.strictEqual(viz[0].target.entityLogical, 'account');
  assert.strictEqual(viz[0].target.columnLogical, 'new_score');
  // Before the tables phase: a table we DO own takes its configurations with it, so ordering the
  // clear after the delete would just 404.
  const tableIdx = steps.findIndex((s) => s.kind === 'table');
  assert.ok(steps.indexOf(viz[0]) < tableIdx, 'the clear must precede the tables phase');
});

test('a clear candidate is planned for every declared visualization, ownership decided at resolve', () => {
  // Planning cannot know whether a table survives: `existing: true` is one reason, but a SYSTEM table
  // is retained by live detection the plan has no access to, and such a spec need not carry the flag.
  // So a candidate is planned for each declared visualization and the resolver establishes ownership
  // — it reads the current value and skips unless it still matches what this spec authored.
  const spec = fullSpec();
  spec.entities[0].columns = [{ schemaName: 'new_score', displayName: 'Score', type: 'Integer', visualization: 'StarRating' }];
  const steps = planTeardown(spec, {}).filter((s) => s.kind === 'columnVisualization');
  assert.strictEqual(steps.length, 1);
  assert.strictEqual(steps[0].target.authored, 'StarRating', 'the authored value is what makes the clear safe');
});

test('teardown does NOT clear a visualization somebody else changed', async () => {
  // The configuration row is shared by every app showing the column, and the build PATCHes an
  // existing row rather than creating a private one. Blindly writing 'None' would erase a renderer
  // another maker set after this spec built.
  const calls = [];
  const sdk = {
    getColumnVisualization: async () => 'HeatMap',            // someone changed it
    setColumnVisualization: async (...a) => { calls.push(a); },
  };
  const res = await KIND_HANDLERS.columnVisualization.resolve(sdk, { entityLogical: 'account', columnLogical: 'new_score', authored: 'StarRating' });
  assert.deepStrictEqual(res.items, [], 'nothing to delete when the value is not ours');
  assert.match(res.skipReason, /someone else changed it/);
  assert.strictEqual(calls.length, 0, 'and nothing is written');
});

test('teardown clears a visualization that still matches what this spec authored', async () => {
  const sdk = { getColumnVisualization: async () => 'StarRating', setColumnVisualization: async () => {} };
  const items = await KIND_HANDLERS.columnVisualization.resolve(sdk, { entityLogical: 'account', columnLogical: 'new_score', authored: 'StarRating' });
  assert.strictEqual(items.length, 1);
});

test('teardown skips quietly where the visualization preview is not provisioned', async () => {
  const err = new Error("Resource not found for the segment 'controlconfigurations'.");
  err.statusCode = 404;
  const sdk = { getColumnVisualization: async () => { throw err; } };
  const res = await KIND_HANDLERS.columnVisualization.resolve(sdk, { entityLogical: 'account', columnLogical: 'new_score', authored: 'StarRating' });
  assert.deepStrictEqual(res.items, []);
  assert.match(res.skipReason, /not provisioned/);
});

test('an unreadable current value is left alone rather than cleared', async () => {
  // Fail closed: if ownership cannot be established, doing nothing is the safe outcome.
  const err = new Error('403 forbidden');
  err.statusCode = 403;
  const sdk = { getColumnVisualization: async () => { throw err; } };
  const res = await KIND_HANDLERS.columnVisualization.resolve(sdk, { entityLogical: 'account', columnLogical: 'new_score', authored: 'StarRating' });
  assert.deepStrictEqual(res.items, []);
  assert.match(res.skipReason, /could not read/);
});

test('clearing a visualization writes None through the SDK', async () => {
  const calls = [];
  const sdk = { setColumnVisualization: async (e, c, v) => { calls.push([e, c, v]); } };
  await KIND_HANDLERS.columnVisualization.del(sdk, { entityLogical: 'account', columnLogical: 'new_score' });
  assert.deepStrictEqual(calls, [['account', 'new_score', 'None']]);
});

// --- the teardown business-rule filter is built explicitly, not string-patched ------------------
//
// PR review: this filter used to be `businessRuleFilter(...).replace('type eq 1', '(type eq 1 or
// type eq 2)')`, which coupled teardown to the exact spelling of a function in another module. Any
// reordering or whitespace change there would silently stop the widening — the type-2 activated copy
// would survive the table delete, and #493's residue would return with every test still green.
//
// LIVE-VERIFIED that the widening matters: teardown of a genuinely activated rule reports
// "2 deleted" — the definition AND the platform's activated copy.

test('teardown resolves BOTH the definition and the activated copy (type 1 and type 2)', async () => {
  const queries = [];
  const sdk = {
    queryRecords: async (set, opts) => { queries.push({ set, opts }); return []; },
    updateRecord: async () => {},
    deleteRecord: async () => {},
  };
  await KIND_HANDLERS.businessRules.resolve(sdk, { name: "Lock O'Brien", entity: 'New_Ticket' });

  assert.strictEqual(queries.length, 1);
  const f = queries[0].opts.filter;
  assert.match(f, /\(type eq 1 or type eq 2\)/, 'both row types must be in scope for teardown');
  assert.match(f, /category eq 2/, 'business rules only — never a classic workflow');
  assert.match(f, /primaryentity eq 'new_ticket'/, 'the entity is lower-cased, and the rule is table-scoped');
  // An apostrophe must be OData-escaped by doubling, or the filter is malformed AND injectable.
  assert.match(f, /name eq 'Lock O''Brien'/, "a quote in the name must be escaped, not passed through");
});

test('the teardown filter does NOT depend on businessRuleFilter\'s spelling', async () => {
  // The specific brittleness that was reported. `businessRuleFilter` is the BUILD's definition-only
  // query; teardown must not derive from its text. Asserted on the source so a re-introduction of the
  // `.replace(...)` coupling fails here rather than silently in production.
  //
  // COMMENTS ARE STRIPPED FIRST. The fix's own comment quotes the old pattern verbatim to explain
  // what changed, and a naive source scan matched that prose — a test that fails on its own
  // documentation is worse than no test.
  // The runner is its Node host module and the pure half the host module hands the Node ports (engine/teardown/apply.js): both are read.
  const raw = [['scripts', 'host', 'sdk-teardown.js'], ['engine', 'teardown', 'apply.js']].map((file) => fs.readFileSync(path.join(PLUGIN_ROOT, ...file), 'utf8')).join('\n');
  const code = raw
    .split(/\r?\n/)
    // No `$` anchor: this file is CRLF, and in JS `.` does not match `\r`, so `.*$` never reached the
    // end of a line that still carried one — the strip silently did nothing and this test failed on
    // its own documentation.
    .map((l) => l.replace(/^\s*\/\/.*/, ''))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');           // block comments
  assert.doesNotMatch(code, /businessRuleFilter\([^)]*\)\s*\.replace\(/,
    'teardown must not string-patch businessRuleFilter output');
  // And it must not import the symbol at all, from any module and in any form (the comments are stripped above, so any mention
  // left is code), so the coupling cannot creep back in another form.
  assert.doesNotMatch(code, /\bbusinessRuleFilter\b/, 'teardown must not import or use businessRuleFilter');
});

// #587 item 7 — the role resolver read the appmodule<->role association to avoid deleting a role
// ANOTHER app still uses, but a failed read set `sharedWithAnotherApp = false`, i.e. "not shared",
// leaving the role eligible for deletion. That is the wrong direction for a destructive decision,
// and it was inconsistent with the very same function: a failure to resolve the business unit
// already returns [] and deletes nothing.
//
// Cost of being wrong each way: fail-closed leaves a role behind that an operator can delete by
// hand; fail-open silently strips permissions from a DIFFERENT app that shares the persona.
test('#587 a role whose sharing check cannot be read is retained, not deleted', async () => {
  const ROLE_ID = '11111111-2222-4333-8444-555555555555';
  const sdkWith = (appmodule) => ({
    deleteSecurityRole: async () => {},
    queryRecords: async (set) => {
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') return [{ roleid: ROLE_ID, name: 'Dispatcher', description: SDK_ROLE_MARKER, ismanaged: false }];
      if (set === 'appmodule') return appmodule();
      return [];
    },
  });

  // CONTROLS first, so a blanket "never delete anything" regression cannot pass this test.
  const deletable = await KIND_HANDLERS.role.resolve(sdkWith(() => []), { name: 'Dispatcher' });
  assert.deepStrictEqual(deletable, [{ id: ROLE_ID, name: 'Dispatcher' }],
    'a role no app still references must remain deletable');

  const shared = await KIND_HANDLERS.role.resolve(sdkWith(() => [{ appmoduleid: 'other-app' }]), { name: 'Dispatcher' });
  assert.deepStrictEqual(shared, [], 'a role another app still references must be retained');

  // The fix: an UNREADABLE sharing check must behave like "shared", not like "not shared".
  const unreadable = await KIND_HANDLERS.role.resolve(
    sdkWith(() => { throw new Error('403 read denied'); }), { name: 'Dispatcher' });
  assert.deepStrictEqual(unreadable, [],
    'an unreadable sharing check must fail CLOSED and retain the role');
});

// #587 item 5 — teardown continued after the APP delete failed. The app module is the dependency
// ROOT: tables, forms, views and charts are its components. Continuing past a failed app delete
// therefore strips a LIVE app of everything it renders, leaving a broken app in the environment —
// strictly worse than stopping and leaving a consistent one for the operator to retry.
//
// Continue-on-error is right for the steps AFTER the root is gone (one undeletable view should not
// strand the rest); it is wrong for the root itself.
test('#587 a failed app delete stops dependent teardown instead of stripping a live app', async () => {
  const seed = {
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  };
  const base = mockSdk(seed);
  const sdk = {
    ...base,
    deleteAppCascade: async () => { throw new Error('HTTP 400 app delete refused'); },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });

  assert.strictEqual(r.ok, false, 'a failed app delete must fail the run');
  const destructive = base.calls.filter((c) => /^delete/.test(c.method) && c.method !== 'deleteAppCascade');
  assert.deepStrictEqual(destructive.map((c) => c.method), [],
    'nothing dependent may be deleted once the app itself was not removed');
  assert.ok(r.errors.some((e) => /app delete refused/.test(e.message)), 'the real cause must be reported');
  assert.strictEqual(base.db.tables.size, 3, 'the tables the live app renders must still be there');
});

// The distinction that makes the rule safe. `app.del` ALSO throws when the app record WAS removed
// and only a cascade cleanup step failed — aborting there would strand MORE orphans, not fewer. So
// the abort is conditioned on the app not being proven deleted, not on "the app step threw".
test('#587 a cascade-cleanup failure still lets teardown continue — the app itself is gone', async () => {
  const seed = {
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  };
  const base = mockSdk(seed);
  const sdk = {
    ...base,
    deleteAppCascade: async (id, unique) => {
      await base.deleteAppCascade(id, unique); // the app row really is removed
      return { success: false, deleted: [], retained: [], failures: [{ operation: 'delete', type: 'sitemap', id: 's1', error: new Error('HTTP 500 cleanup failed') }] };
    },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });

  assert.strictEqual(r.ok, false, 'the cleanup failure is still a failure');
  assert.strictEqual(base.db.tables.size, 0,
    'the app is gone, so its dependents must still be torn down rather than left orphaned');
});

// The SDK's deleteAppCascade deletes remotely and THEN tidies its local workspace copy of the app, so a
// failure in that second, local step rejects the whole call after the app is already gone. Teardown read
// the rejection as "the app was not deleted" and abandoned every dependent step — leaving them all behind
// while reporting the app as still there.
test('an app delete that fails AFTER the app is gone still tears down its dependents, and says so', async () => {
  const seed = {
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  };
  const base = mockSdk(seed);
  const sdk = {
    ...base,
    deleteAppCascade: async (id, unique) => {
      await base.deleteAppCascade(id, unique); // the remote delete really happened
      const err = new Error("EPERM: operation not permitted, unlink 'workspace\\apps\\app-1.json'");
      err.code = 'EPERM';
      throw err;
    },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });

  assert.strictEqual(r.ok, false, 'something did fail, and the run must say so');
  assert.ok(r.errors.some((e) => /app "Support Desk" was deleted, but the delete call then failed: EPERM/.test(e.message)), JSON.stringify(r.errors));
  assert.strictEqual(base.db.tables.size, 0, 'the app is gone, so its dependents are torn down');
  assert.ok(!r.skipped.some((s) => /not attempted/.test(s)), 'nothing may be reported as abandoned for an app that was deleted');
});

// The app and its navigation go in one change set, and the SDK's error for a refused one holds the raw multipart answer. A maker is told what it says, and to run the
// command again where that can help.
const refusedBatch = (status, error) => ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', '', '--changesetresponse_x', 'Content-Type: application/http', 'Content-ID: 1', '', `HTTP/1.1 ${status} Refused`, 'OData-Version: 4.0', '', JSON.stringify({ error }), '--changesetresponse_x--', '--batchresponse_x--', ''].join('\r\n');
const SQL_1205 = { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' };
const DEADLOCKED = 'Dataverse ended the delete in a database deadlock (HTTP 500, error 0x80044150) each time it was sent';
for (const [what, text, gone, said] of [
  ['lost every deadlock', `HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: ${refusedBatch(500, SQL_1205)}`, false, `${DEADLOCKED}. Run the same command again`],
  ['lost every deadlock, without its navigation', `HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(app-1): ${SQL_1205.message}`, false, `${DEADLOCKED.replace(', error 0x80044150', '')}. Run the same command again`],
  ['lost every deadlock and is gone all the same', `HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: ${refusedBatch(500, SQL_1205)}`, true, `app "Support Desk" was deleted, but the delete call then failed: ${DEADLOCKED} \u2014 its dependents are torn down anyway`],
  ['was refused for good', `HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: ${refusedBatch(400, { code: '0x80048d21', message: 'It is referenced by another row.' })}`, false, 'Dataverse refused the delete (HTTP 400, error 0x80048d21): It is referenced by another row'],
  ['met a change somebody saved, or a delete of theirs, and is gone all the same', 'Version conflict (412) from https://contoso.crm.dynamics.com/api/data/v9.0/$batch', true, 'app "Support Desk" was deleted, but the delete call then failed: somebody saved or deleted it at the same moment (HTTP 412) \u2014 its dependents are torn down anyway'],
  ['was answered with a text cut short', 'HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: --batchresponse_x\r\nContent-Type: multi', false, 'Dataverse refused the delete (HTTP 503). Run the same command again'],
]) {
  test(`an app delete that ${what} is said in words, not as the raw answer`, async () => {
    const base = mockSdk({ appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } }, tables: ['new_customer', 'new_ticket', 'new_comment'], solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } } });
    const sdk = { ...base, deleteAppCascade: async (id, unique) => { if (gone) await base.deleteAppCascade(id, unique); throw Object.assign(new Error(text), { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: Number(/\d{3}/.exec(text)[0]) }); } };
    const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.errors[0].message, said);
    assert.strictEqual(base.db.tables.size, gone ? 0 : 3);
  });
}

// What Dataverse answers the delete of an app that is not there (measured), as the SDK hands it on: for the change set of the app and its
// sitemap the cause is the multipart text, for the app's own row the parsed body.
const APP_GONE = { error: { code: '0x80040216', message: 'There should be at least one entity returned for EntityName: AppModule, Id: 729160a1-8106-f211-b015-000d3a343dd7' } };
const GONE_PARTS = ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', '', '--changesetresponse_x', 'Content-Type: application/http', 'Content-ID: 1', '', 'HTTP/1.1 400 Bad Request', '', JSON.stringify(APP_GONE), '--changesetresponse_x--', '--batchresponse_x--', ''].join('\r\n');
for (const [what, url, cause, text] of [
  ['its change set', '$batch', GONE_PARTS, GONE_PARTS],
  ['its own row', 'appmodules(729160a1-8106-f211-b015-000d3a343dd7)', APP_GONE, APP_GONE.error.message],
]) {
  for (const gone of [true, false]) {
    test(`an app delete (${what}) answered "there should be at least one entity": ${gone ? 'the app is gone, so it is a clean delete' : 'the app is still there, so nothing else is deleted'}`, async () => {
      const base = mockSdk({
        appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
        tables: ['new_customer', 'new_ticket', 'new_comment'],
        solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
      });
      const sdk = {
        ...base,
        deleteAppCascade: async (id, unique) => {
          if (gone) await base.deleteAppCascade(id, unique); // by an earlier send, or by somebody else
          const where = `https://contoso.crm.dynamics.com/api/data/v9.0/${url}`;
          throw Object.assign(new Error(`HTTP 400 from ${where}: ${text}`), { code: 'CONNECTION_ERROR', statusCode: 400, url: where, cause });
        },
      };
      const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });
      assert.deepStrictEqual([r.ok, r.errors.length], gone ? [true, 0] : [false, 1], JSON.stringify(r.errors));
      assert.strictEqual(base.db.tables.size, gone ? 0 : 3);
    });
  }
}

// Control for the rule above: a 404 whose app is CONFIRMED gone is a clean delete, handled (and
// verified) by deleteStep — it must not be turned into the "failed after the delete" error.
test('a 404 from an app delete whose app is confirmed gone is still a clean delete', async () => {
  const seed = {
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  };
  const base = mockSdk(seed);
  const sdk = {
    ...base,
    deleteAppCascade: async (id, unique) => {
      await base.deleteAppCascade(id, unique);
      const err = new Error('appmodule not found');
      err.statusCode = 404;
      throw err;
    },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });
  assert.deepStrictEqual(r.errors, [], 'a confirmed-absent 404 is not a failure');
  assert.strictEqual(base.db.tables.size, 0);
  // The resolve, plus ONE confirming read by deleteStep — the handler leaves a 404 to it rather than
  // asking the platform the same question twice.
  assert.strictEqual(base.calls.filter((c) => c.method === 'resolveArtifact' && c.kind === 'app').length, 2);
});

// A 404 is not proof either. The abort added above is DOWNSTREAM of deleteStep, which treats any not-found error
// as a successful delete. But the SDK also throws 404 when an ATOMIC app+sitemap changeset is
// ROLLED BACK by the platform — the app is still there. That was recorded as a phantom delete, the
// abort never fired, and dependent teardown went on to strip a live app: `ok: true`, no errors.
//
// For the dependency ROOT, "not found" must be MEASURED, not inferred.
test('#587 a rolled-back atomic app delete is not mistaken for a successful one', async () => {
  const seed = {
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  };
  const base = mockSdk(seed);
  const sdk = {
    ...base,
    // The app row is deliberately LEFT IN PLACE: the changeset rolled back.
    deleteAppCascade: async (id, unique) => {
      base.calls.push({ method: 'deleteAppCascade', appModuleId: id, appModuleIdUnique: unique });
      const err = new Error('The atomic delete of app and sitemap was rolled back');
      err.statusCode = 404;
      throw err;
    },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });

  assert.strictEqual(r.ok, false, 'a rolled-back delete must not report success');
  assert.deepStrictEqual(r.deleted.app || [], [], 'and must not be recorded as a deleted app');
  const destructive = base.calls.filter((c) => /^delete/.test(c.method) && c.method !== 'deleteAppCascade');
  assert.deepStrictEqual(destructive.map((c) => c.method), [],
    'the app is still live, so nothing it renders may be deleted');
  assert.strictEqual(base.db.tables.size, 3, 'its tables must survive');
});

// The CONTROL that keeps the rule honest: an app genuinely already gone (a re-run of a completed
// teardown) must still be tolerated, or every second teardown would fail.
test('#587 an app that is genuinely absent is still tolerated as already deleted', async () => {
  const base = mockSdk({
    appmodules: { [appUniqueName(desk)]: { appmoduleid: 'app-1', name: 'Support Desk' } },
    tables: ['new_customer', 'new_ticket', 'new_comment'],
    solutions: { ContosoSupportDesk: { solutionid: 'sol-1', uniquename: 'ContosoSupportDesk' } },
  });
  const sdk = {
    ...base,
    deleteAppCascade: async (id, unique) => {
      // Remove the row (it really is gone), THEN report 404 — the shape a cascade race produces.
      await base.deleteAppCascade(id, unique);
      const err = new Error('Not Found');
      err.statusCode = 404;
      throw err;
    },
  };
  const r = await runTeardown(desk, { apply: true }, { sdk, emit: () => {} });
  assert.strictEqual(r.ok, true, `a genuinely-absent app is not a failure: ${JSON.stringify(r.errors)}`);
  assert.strictEqual(base.db.tables.size, 0, 'and its dependents are still torn down');
});

// A roleid that is not a GUID is a row the inventory did not answer whole: every Dataverse roleid is an Edm.Guid. Both teardown
// routes read the role inventory by one rule (delete-outcomes.js settleRoleRows), and the guarded route never could act on such an
// id, so this route stops on it too rather than deleting a role it could not have checked for an app association.
test('#587 a non-GUID role id stops the role step, as a malformed inventory row does on the guarded route', async () => {
  const sdk = {
    deleteSecurityRole: async () => {},
    queryRecords: async (set) => {
      if (set === 'businessunit') return [{ businessunitid: '44444444-4444-4444-4444-444444444444' }];
      if (set === 'role') return [{ roleid: 'r1', name: 'Dispatcher', description: SDK_ROLE_MARKER, ismanaged: false }];
      return [];
    },
  };
  await assert.rejects(KIND_HANDLERS.role.resolve(sdk, { name: 'Dispatcher' }), (error) => error.failClosed === true && /could not be read whole/.test(error.message));
});

// The only active Main form of a table the build created: the platform refuses the explicit form delete (HTTP 400, "You must have at least one active
// Main form"), and the table's own delete, a few steps later, removes the form with it. The refusal alone used to fail the run and keep the solution, so a
// second run was needed. Now the refusal waits for the tables step, and stands as a failure unless this run deleted the form's table AND a fresh read of
// the form's exact id shows it gone.
const MAIN_FORM_ID = 'f33a200d-0a76-4c52-b1d2-4d0a7c230991';
const LAST_MAIN_FORM_MESSAGE = 'This operation can’t be completed. You must have at least one active Main form.';
// FallbackFormDeactivation, https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes — the code alone names the refusal.
const LAST_MAIN_FORM_CODE = '0x8004F661';
const lastMainFormAnswer = (over = {}) => serviceAnswer(400, { code: LAST_MAIN_FORM_CODE, message: LAST_MAIN_FORM_MESSAGE, ...over });
const mainFormSpec = (entityOver = {}) => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' }, ...entityOver }],
  forms: [{ entity: 'new_ticket', name: 'Information', formType: 'Main' }],
});
// `refuse` is what the form delete answers; `read` is how the form's exact id answers after the run's table delete: 'gone' (404 with the missing-row
// code, in both layers), 'present' (the row), 'unreadable' (HTTP 500), or 'throws'. `tableDelete: 'fails'` makes the table's delete answer HTTP 500.
function mainFormWorld({ refuse = lastMainFormAnswer(), read = 'gone', tableDelete = 'works', extraForms = {} } = {}) {
  const sdk = mockSdk({
    solutions: { S: { solutionid: 'sol-1', uniquename: 'S' } },
    tables: ['new_ticket'],
    forms: { 'new_ticket:Information': { formid: MAIN_FORM_ID, name: 'Information' }, ...extraForms },
  });
  const realDeleteTable = sdk.deleteTable;
  sdk.deleteTable = async (logical) => {
    if (tableDelete === 'fails') { sdk.calls.push({ method: 'deleteTable', logical }); throw serviceAnswer(500, { message: 'Service Unavailable' }); }
    try { return await realDeleteTable(logical); } finally {
      // The table takes its forms with it, except when the run is set up to read the row as still there.
      if (read !== 'present') for (const key of Object.keys(sdk.db.forms)) if (key.startsWith(`${logical}:`)) delete sdk.db.forms[key];
    }
  };
  const realDelete = sdk.deleteRemoteArtifact;
  sdk.deleteRemoteArtifact = async (type, id) => {
    if (type === 'form' && refuse) { sdk.calls.push({ method: 'deleteRemoteArtifact', type, id }); throw refuse; }
    return realDelete(type, id);
  };
  sdk.formReads = [];
  sdk.dataverse = {
    async get(url) {
      sdk.formReads.push(url);
      if (read === 'throws') throw new Error('socket hang up');
      if (read === 'unreadable') return { status: 500, headers: {}, body: { error: { code: '0x80044150', message: 'Service Unavailable' } } };
      if (read === 'present') return { status: 200, headers: {}, body: { formid: MAIN_FORM_ID, name: 'Information', description: null, formxml: '<form />' } };
      return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: `systemform With Id = ${MAIN_FORM_ID} Does Not Exist` } } };
    },
  };
  return sdk;
}
async function runMainFormTeardown(sdk, spec = mainFormSpec()) {
  const events = [];
  const counts = { ok: 0, skip: 0, error: 0 };
  const lines = [];
  const logEmit = require(path.join(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js')).cliEmit((line) => lines.push(line), { apply: true, counts });
  const res = await runTeardown(spec, { apply: true }, { sdk, emit: (e) => { events.push(e); logEmit(e); } });
  return { res, events, counts, lines };
}
const solutionLeft = (sdk) => Object.keys(sdk.db.solutions);

test('the refusal of a table\'s only Main form is settled by the table delete: one run deletes the solution, reports the form removed with its table, and succeeds', async () => {
  const sdk = mainFormWorld();
  const { res, events, counts, lines } = await runMainFormTeardown(sdk);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.deepStrictEqual(res.errors, []);
  assert.deepStrictEqual(res.deleted.form, [MAIN_FORM_ID]);
  assert.deepStrictEqual(res.deleted.table, ['new_ticket']);
  assert.deepStrictEqual(solutionLeft(sdk), [], 'the solution is deleted in the same run');
  assert.deepStrictEqual(sdk.calls.filter((c) => /^delete/.test(c.method)).map((c) => `${c.method} ${c.type || c.logical || ''}`.trim()),
    ['deleteRemoteArtifact form', 'deleteTable new_ticket', 'deleteSolution'], 'the form delete is still sent first, and sent once');
  assert.strictEqual(events.filter((e) => e.status === 'error').length, 0, 'no failure is reported, not even for a moment');
  assert.deepStrictEqual(events.filter((e) => e.label && e.label.startsWith('form ')).map((e) => [e.status, e.label]),
    [['start', 'form "Information" (new_ticket)'], ['ok', 'form "Information" (new_ticket) (1 deleted — removed with its table new_ticket)']]);
  assert.deepStrictEqual(counts, { ok: 3, skip: 0, error: 0 }, 'form, table and solution are all deleted: the closing summary reads 3 deleted, 0 failed');
  assert.ok(lines.some((l) => l.includes('✓') && l.includes('form "Information"')), lines.join('\n'));
  assert.deepStrictEqual(sdk.formReads.length, 2, 'the exact id is read once per layer');
  assert.ok(sdk.formReads.every((u) => u.includes(`/systemforms(${MAIN_FORM_ID})`)));
});

test('the same refusal does not settle when the form\'s table is retained: the failure stands, nothing is sent to the form\'s id again, and the solution is kept', async () => {
  const sdk = mainFormWorld();
  const { res, counts } = await runMainFormTeardown(sdk, mainFormSpec({ existing: true }));
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.errors.length, 1);
  assert.match(res.errors[0].message, /You must have at least one active Main form/);
  assert.strictEqual(res.deleted.form, undefined);
  assert.strictEqual(sdk.calls.filter((c) => c.method === 'deleteTable').length, 0);
  assert.deepStrictEqual(sdk.formReads, [], 'no table was deleted, so there is nothing to confirm');
  assert.deepStrictEqual(solutionLeft(sdk), ['S']);
  assert.strictEqual(counts.error, 1);
});

test('the refusal stands when the table delete failed: the form is not read, the table and the solution are kept', async () => {
  const sdk = mainFormWorld({ tableDelete: 'fails' });
  const { res } = await runMainFormTeardown(sdk);
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['form "Information" (new_ticket)', 'table new_ticket']);
  assert.deepStrictEqual(sdk.formReads, []);
  assert.deepStrictEqual(solutionLeft(sdk), ['S']);
});

for (const [read, what] of [['present', 'still there (200)'], ['unreadable', 'unreadable (HTTP 500)'], ['throws', 'unreadable (the read throws)']]) {
  test(`the refusal stands when the table was deleted but the form's exact id is ${what}: exit 1 and the solution is kept`, async () => {
    const sdk = mainFormWorld({ read });
    const { res, events, counts } = await runMainFormTeardown(sdk);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].step, 'form "Information" (new_ticket)');
    assert.match(res.errors[0].message, /HTTP 400 from .*You must have at least one active Main form/);
    assert.strictEqual(res.deleted.form, undefined, 'not counted as removed');
    assert.deepStrictEqual(res.deleted.table, ['new_ticket']);
    assert.deepStrictEqual(solutionLeft(sdk), ['S']);
    const formEvents = events.filter((e) => e.label === 'form "Information" (new_ticket)').map((e) => e.status);
    assert.deepStrictEqual(formEvents, ['start', 'error']);
    assert.strictEqual(counts.error, 1);
  });
}

test('a form is read as gone only when BOTH layers answer the missing-row 404: a published 404 beside a saved row stands as a failure', async () => {
  const sdk = mainFormWorld();
  sdk.dataverse.get = async (url) => (/RetrieveUnpublished/.test(url)
    ? { status: 200, headers: {}, body: { formid: MAIN_FORM_ID, name: 'Information', description: null, formxml: '<form />' } }
    : { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } });
  const { res } = await runMainFormTeardown(sdk);
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(solutionLeft(sdk), ['S']);
});

test('the refusal is recognised by its code alone: a localized message, or the code in another case, settles with the table', async () => {
  for (const refuse of [
    lastMainFormAnswer({ message: 'Diese Operation kann nicht abgeschlossen werden. Es muss mindestens ein aktives Hauptformular vorhanden sein.' }),
    lastMainFormAnswer({ code: LAST_MAIN_FORM_CODE.toLowerCase(), message: 'Something else entirely' }),
  ]) {
    const sdk = mainFormWorld({ refuse });
    const { res, counts } = await runMainFormTeardown(sdk);
    assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
    assert.deepStrictEqual(res.deleted.form, [MAIN_FORM_ID]);
    assert.deepStrictEqual(solutionLeft(sdk), []);
    assert.deepStrictEqual(counts, { ok: 3, skip: 0, error: 0 });
  }
});

for (const [name, answer] of [
  ['another HTTP 400 of a form delete', () => serviceAnswer(400, { message: 'The form is referenced by 1 other component.' })],
  ['the same code and words under another status', () => serviceAnswer(403, { code: LAST_MAIN_FORM_CODE, message: LAST_MAIN_FORM_MESSAGE })],
  ['an error that is no answer of the platform', () => new Error(`You must have at least one active Main form`)],
  ['an unrelated coded HTTP 400 that quotes the words', () => serviceAnswer(400, { code: '0x80040265', message: 'Delete blocked by validation rule "You must have at least one active Main form": approval is required.' })],
  ['the right message with no code', () => serviceAnswer(400, { message: LAST_MAIN_FORM_MESSAGE })],
  ['the right message with an empty code', () => serviceAnswer(400, { code: '', message: LAST_MAIN_FORM_MESSAGE })],
  ['the related FallbackFormDeletion code (0x8004F654)', () => serviceAnswer(400, { code: '0x8004F654', message: LAST_MAIN_FORM_MESSAGE })],
]) {
  test(`${name} stays a failure exactly as before: reported at once, never read back, solution kept`, async () => {
    const sdk = mainFormWorld({ refuse: answer() });
    const { res, events } = await runMainFormTeardown(sdk);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.errors.length, 1);
    assert.strictEqual(res.errors[0].message, answer().message, 'the original error is kept');
    assert.deepStrictEqual(sdk.formReads, []);
    assert.deepStrictEqual(solutionLeft(sdk), ['S']);
    const formEvents = events.filter((e) => e.label === 'form "Information" (new_ticket)');
    assert.deepStrictEqual(formEvents.map((e) => e.status), ['start', 'error']);
    assert.deepStrictEqual(res.deleted.table, ['new_ticket'], 'the table step still runs, as before');
  });
}

test('a table with several Main forms is unchanged: every form is deleted explicitly, nothing is read back, and the request order is the old one', async () => {
  const second = '0a0b0c0d-0000-4000-8000-000000000002';
  const sdk = mainFormWorld({ refuse: null, extraForms: { 'new_ticket:Second': { formid: second, name: 'Second' } } });
  const spec = mainFormSpec();
  spec.forms.push({ entity: 'new_ticket', name: 'Second', formType: 'Main' });
  const { res, events } = await runMainFormTeardown(sdk, spec);
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.deepStrictEqual(res.deleted.form, [MAIN_FORM_ID, second]);
  assert.deepStrictEqual(sdk.formReads, []);
  assert.deepStrictEqual(sdk.calls.filter((c) => /^delete/.test(c.method)).map((c) => `${c.method} ${c.id || c.logical || ''}`.trim()),
    [`deleteRemoteArtifact ${MAIN_FORM_ID}`, `deleteRemoteArtifact ${second}`, 'deleteTable new_ticket', 'deleteSolution sol-1']);
  assert.ok(events.filter((e) => e.status === 'ok').every((e) => !/removed with its table/.test(e.label)));
});

// On an SDK whose deletes are guarded (engine/transport/push-result.js) the form is fetched, then sent one conditional delete, and the
// platform refuses that delete as it refuses today's: the refusal names a row that is certainly still there, not an answer whose
// meaning is unknown, so the run neither stops nor tells the maker to re-run (a re-run is refused the same way, for ever). It is
// settled by the table's delete exactly as today: the same result, the same lines, the same deletes — after one fetch.
test('on a guarded SDK the refusal of a table\'s only Main form settles with its table as today\'s does: one run, the same lines, no stop', async () => {
  const { markGuardedDeletes } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'push-result.js'));
  const guardedWorld = (opts) => {
    const sdk = mainFormWorld(opts);
    sdk.fetchArtifact = async (type, id) => { sdk.calls.push({ method: 'fetchArtifact', type, id }); return {}; };
    markGuardedDeletes(sdk, true);
    return sdk;
  };
  for (const spec of [mainFormSpec(), mainFormSpec({ existing: true })]) {
    const today = await runMainFormTeardown(mainFormWorld(), spec);
    const sdk = guardedWorld();
    const guarded = await runMainFormTeardown(sdk, spec);
    assert.strictEqual(guarded.res.survivors, undefined, 'no row is kept as protected or unresolved: nothing stops the run');
    assert.deepStrictEqual([guarded.res.ok, guarded.res.errors, guarded.res.deleted, guarded.res.skipped], [today.res.ok, today.res.errors, today.res.deleted, today.res.skipped]);
    assert.deepStrictEqual(guarded.events, today.events);
    assert.deepStrictEqual([guarded.lines, guarded.counts], [today.lines, today.counts]);
    assert.ok(guarded.lines.filter((l) => l.includes('form "Information"')).every((l) => !l.includes('re-run')), guarded.lines.join('\n'));
    const sent = sdk.calls.filter((c) => /^(delete|fetch)/.test(c.method)).map((c) => `${c.method} ${c.type || c.logical || ''}`.trim());
    assert.deepStrictEqual(sent.slice(0, 2), ['fetchArtifact form', 'deleteRemoteArtifact form'], 'fetched once, then one conditional delete');
  }
});

test('a refused last Main form of one table settles with its table while another form of the run fails for its own reason', async () => {
  const other = '0a0b0c0d-0000-4000-8000-000000000003';
  const sdk = mainFormWorld({ extraForms: { 'new_ticket:Quick': { formid: other, name: 'Quick' } } });
  const realDelete = sdk.deleteRemoteArtifact;
  sdk.deleteRemoteArtifact = async (type, id) => {
    if (type === 'form' && id === other) { sdk.calls.push({ method: 'deleteRemoteArtifact', type, id }); throw serviceAnswer(400, { message: 'The form is referenced by 1 other component.' }); }
    return realDelete(type, id);
  };
  const spec = mainFormSpec();
  spec.forms.push({ entity: 'new_ticket', name: 'Quick', formType: 'Main' });
  const { res } = await runMainFormTeardown(sdk, spec);
  assert.strictEqual(res.ok, false, 'the other form\'s failure is not cleared by the first form\'s settlement');
  assert.deepStrictEqual(res.errors.map((e) => e.step), ['form "Quick" (new_ticket)']);
  assert.deepStrictEqual(res.deleted.form, [MAIN_FORM_ID]);
  assert.deepStrictEqual(solutionLeft(sdk), ['S']);
});
