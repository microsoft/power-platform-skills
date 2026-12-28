'use strict'; // @test area=build layer=root kind=pin
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { commandDef, chartDef, runSdkBuild: runSdkBuildWithRealWaits, planFor, resolvePhases, compileFormIntent, formFieldLogicals, viewDef, appDef, defaultViewColumns, enrichesDefaultViews, artifactIdentityQuery, resolveExistingFormId, FORM_TYPE_CODE, dashboardTileOpts, PHASES, appUniqueName, personaRoleSpecFor } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { validateAppSpec } = require('../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { sampleRowId } = require('./helpers/sample-row-id.js');
const { createGatedDashboards } = require('./helpers/gated-dashboards.js');
const { withPageType } = require('./helpers/page-component-type.js');
const { RETRY } = require('../../../../../plugins/model-apps/scripts/host/retry-policy.js');
// The AI phase's proof after a publish waits 500 ms between reads of an override row that is not there yet, as --verify
// does. No test below is about that wait (it is pinned through `proofBudget`), and every one that leaves a row absent
// would otherwise sleep a second for it.
//
// The page backend a test hands the build (`genpageCli`) is written as a double of the CLI wrapper the pages phase used before pages
// went through the SDK: `{ enumerateEnv, upload(o) }`, `upload` answering a create (no `pageId`) or an update (the page it is sent
// to) with `{ pageId }`. The build takes a backend of host/genpage-sdk.js's shape (`genpage`: enumerateEnv, create, update), so the
// double is adapted here: each write reaches `upload` as `{ name, pageId?, model, dataSources, prompt, agentMessage, source }` and is
// answered as a page that was written and published.
function pageBackend(double) {
  const written = async (answer, o) => ({ name: o.name, publish: { kind: 'verified', detail: '' }, warnings: [], ...(await answer) });
  return {
    enumerateEnv: (...args) => double.enumerateEnv(...args),
    create: (o) => written(double.upload({ ...o, pageId: undefined }), o),
    update: (id, o) => written(double.upload({ ...o, pageId: id }), o),
  };
}
// A build that runs the pages phase opens its workspace in `<appDir>/.maker-workspace` — unless it is given a `workspaceDir` — and an `appDir` it is not given is the folder the tests run in, which is the
// plugin's own: every such build took its pages lock there and left `plugins/model-apps/.maker-workspace` behind, empty (scripts/run-tests.js fails a run that makes it). A call that names neither is given an
// app folder of this file's own, one for all of those calls — as the plugin's folder was — removed after the file's last test. It is only a place for the lock: none of these tests reads a file from it.
let defaultAppDir;
const appFolderOf = (opts) => (opts.appDir === undefined && opts.workspaceDir === undefined ? { appDir: defaultAppDir || (defaultAppDir = makeTempDir('sdkb-app-')) } : {});
const runSdkBuild = (spec, opts = {}) => runSdkBuildWithRealWaits(spec, { proofDelayMs: 0, ...opts, ...appFolderOf(opts), ...(opts.genpageCli ? { genpage: pageBackend(opts.genpageCli) } : {}) });

// Real GUIDs for the three-authority sitemap mock. SELF_* identify THIS app's appmodule + sitemap
// so fetchSitemap(appUnique) resolves to opts.liveSitemapXml; otherApps get synthetic ids. Ids that flow
// through the GenPageId/GUID extractors in a test MUST be real 36-char GUIDs.
const APP_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const SELF_UNIQUE_VALUE = 'c0ffee00-0000-4000-8000-00000000dddd';
const SELF_SITEMAP_ID = '5111e0f2-0000-4000-8000-0000000000aa';
// A never-published app (mockSdk opts.draftApps) has a layer key and a sitemap id of its own, both real GUIDs: the layer key goes into a Dataverse filter, so the scan refuses one that is not.
const draftLayerKey = (j) => `c0ffee00-0000-4000-8000-0000000000d${j}`;
const draftSitemapId = (j) => `5111e0f2-0000-4000-8000-0000000000d${j}`;
// A valid, page-less sitemap (passes sitemap-pages.isMalformed) — the default membership for a build that
// does not seed opts.liveSitemapXml.
const EMPTY_SITEMAP_XML = '<SiteMap><Area><Group></Group></Area></SiteMap>';

// Stage a fresh temp appDir with a minimal valid .tsx for each IMPLEMENTED page. The pages-phase
// scan READS canonical source from disk, so any pages-phase test must have real files (not a bare
// 'o.tsx' string). Optional `bodyByCodeFile` overrides a page's source (e.g. to inject navigation).
function stagePages(pages, bodyByCodeFile = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdkb-pages-'));
  for (const p of pages || []) {
    const cf = (p.source && p.source.codeFile) || p.codeFile;
    if (!cf) continue;
    const f = path.join(dir, cf);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bodyByCodeFile[cf] || 'export default function P(){ return null; }', 'utf8');
  }
  return dir;
}

test('appUniqueName prefers spec.app.uniqueName (real immutable identity) over the display-name derivation', () => {
  // A DOWNLOADED spec carries the real uniquename → used verbatim so a rebuild resolves the EXISTING app
  // even after a display-name rename (deriving from the mutable name would miss it and duplicate).
  assert.strictEqual(
    appUniqueName({ solution: { publisherPrefix: 'crba3' }, app: { name: 'Zava App 2', uniqueName: 'crba3_zavaapp' } }),
    'crba3_zavaapp', 'the real uniquename is used, NOT the derived crba3_zavaapp2');
  // An AUTHORED create-fresh spec has no uniqueName → derive from publisher prefix + display name (unchanged).
  assert.strictEqual(
    appUniqueName({ solution: { publisherPrefix: 'new' }, app: { name: 'Support Desk' } }),
    'new_supportdesk', 'a create-fresh spec still derives the uniquename from prefix + display name');
});

// Customer 1:N Tickets: a Choice column, sample data with $parent, a view, a Choice chart,
// and a parent form with a child sub-grid.
function makeSpec(extra = {}) {
  return Object.assign({
    solution: { uniqueName: 'ContosoSD', displayName: 'Contoso SD', publisherPrefix: 'new' },
    app: { name: 'Support Desk', description: 'Tickets' },
    entities: [
      { schemaName: 'new_customer', displayName: 'Customer', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' },
        columns: [{ schemaName: 'new_tier', displayName: 'Tier', type: 'Choice', options: ['Free', 'Pro'] }] },
      { schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
        columns: [{ schemaName: 'new_priority', displayName: 'Priority', type: 'Choice', options: ['Low', 'High'] }] },
    ],
    relationships: [{ type: 'OneToMany', referenced: 'new_customer', referencing: 'new_ticket', lookup: { schemaName: 'new_CustomerId', displayName: 'Customer' } }],
    views: [{ entity: 'new_ticket', name: 'Active Tickets', columns: ['new_subject', 'new_priority'] }],
    charts: [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count' }],
    forms: [{ entity: 'new_customer', name: 'Customer', layout: 'auto', subgrids: [{ childEntity: 'new_ticket', view: 'Active Tickets', label: 'Tickets' }] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_customer', title: 'Customers' }] }] }] },
    sampleData: {
      new_customer: [{ new_name: 'Acme', new_tier: 'Pro' }],
      new_ticket: [{ new_subject: 'Down', new_priority: 'High', $parent: { entity: 'new_customer', match: { new_name: 'Acme' } } }],
    },
  }, extra);
}

// --- Minimal JsonPointer + artifact-store helpers so the mock SDK can simulate the generic
// mutation surface (addElement/updateElement/removeElement/getArtifact) the engine now uses. Ids
// are NOT minted here (the engine/tests don't assert on minted layout ids — the real bundle mints
// them; see the real-bundle tests). This keeps the mock hermetic and fast.
function jpTokens(ptr) { return ptr === '' ? [] : ptr.split('/').slice(1).map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~')); }
function jpGet(obj, ptr) { let cur = obj; for (const t of jpTokens(ptr)) { if (cur == null) return undefined; cur = cur[t]; } return cur; }
function jpSet(obj, ptr, val) { const toks = jpTokens(ptr); const last = toks.pop(); let cur = obj; for (const t of toks) cur = cur[t]; cur[last] = val; }
function jpRemove(obj, ptr) { const toks = jpTokens(ptr); const last = toks.pop(); let cur = obj; for (const t of toks) cur = cur[t]; if (Array.isArray(cur)) cur.splice(Number(last), 1); else delete cur[last]; }
const clone = (v) => JSON.parse(JSON.stringify(v));
// A form with the given bound fields laid out in one tab/column/section (NEW SDK topology). Used to
// seed both a freshly-created form's default shell and a "fetched existing" form for reconcile tests.
function seedForm(id, fields) {
  return { id, tabs: [{ id: 'seedtab', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ sections: [{ id: 'seedsec', name: 'section_general', label: 'General', visible: true, showLabel: false, columns: 1,
      rows: (fields || []).map((fn) => ({ cells: [{ control: { fieldName: fn } }] })) }] }] }],
    bag: { a: [], c: [] } };
}

// `existingTables`: { logical: { entitySetName, columns:[logical...], relationships:[row...] } }, a relationship row being what the SDK's
// metadata projection lists for the table: { schemaName, type, relatedEntity, relatedAttribute } (a name alone does not identify one).
const MEMBER_SOLUTION_ID = '5011c0de-0000-4000-8000-000000000001'; // a GUID: the membership read interpolates it unquoted
function mockSdk(opts = {}) {
  const calls = [];
  let idc = 0;
  const ex = opts.existingTables || {};
  const store = {}; // `${type}:${id}` -> in-memory artifact (form/view/app), mutated by the generic surface
  // What the existing app's header holds on the server. A real fetched app always carries both texts (the adapter reads `description` as ''
  // when the row has none), and the defaults are makeSpec's own, so a rebuild of an existing app starts with a header that already matches
  // it; a test that needs a different deployed one sets existingAppName / existingAppDescription (a LOCALIZED value is an LCID map).
  const deployedHeader = {
    name: opts.existingAppName !== undefined ? opts.existingAppName : 'Support Desk',
    description: opts.existingAppDescription !== undefined ? opts.existingAppDescription : 'Tickets',
    aiDescription: opts.existingAppAiDescription,
  };
  const sdk = {
    queryRecords: async (e, o) => {
      calls.push({ name: 'queryRecords', args: [e, o] });
      const filter = (o && o.filter) || '';
      // The organization's base language: the build resolves it before any label is written and refuses when none is reported.
      if (e === 'organization') return [{ languagecode: 1033 }];
      if (e === 'solution') return opts.solutionMembers ? [{ solutionid: MEMBER_SOLUTION_ID }] : opts.solutionExists ? [{ solutionid: 's' }] : [];
      // The components the solution is proven to hold, `[componenttype, objectid]` pairs — the one
      // read the build makes (solution-membership.js) before it re-adds anything it reuses.
      // A row may carry a third element, the table's `rootcomponentbehavior` (0 Include Subcomponents).
      if (e === 'solutioncomponent' && opts.solutionMembers) return opts.solutionMembers.map(([componenttype, objectid, rootcomponentbehavior]) => ({ componenttype, objectid, ...(rootcomponentbehavior === undefined ? {} : { rootcomponentbehavior }) }));
      // Which dashboards the app's solution holds (componenttype 60 = systemform) — the ownership
      // evidence the build uses to pick among several same-named dashboards.
      if (e === 'solutioncomponent' && /componenttype eq 60/.test(filter)) {
        return (opts.dashboardsInSolution || []).filter((id) => filter.includes(`objectid eq ${id}`)).map((objectid) => ({ objectid }));
      }
      // The chart description reconcile (#496) reads the deployed value before deciding to write, so
      // it must only PATCH when the spec's description actually differs.
      if (e === 'savedqueryvisualization') {
        const m = /savedqueryvisualizationid eq ([^\s]+)/.exec(filter);
        return [{ savedqueryvisualizationid: m ? m[1] : 'chart-existing', description: opts.existingChartDescription }];
      }
      if (e === 'webresource') {
        if (/_pagemanifest'/.test(filter)) return opts.pageManifest ? [{ webresourceid: opts.manifestId || 'wr-manifest', content: opts.pageManifest }] : [];
        return opts.existingWebResource ? [{ webresourceid: 'wr-existing' }] : [];
      }
      if (e === 'uxagentproject') return (opts.pageRows || []).filter((r) => filter.includes(r.uxagentprojectid.toLowerCase()));
      // appmodule / appmodulecomponent / sitemap answer the fetchSitemap + fetchAppsForPages reads.
      // FILTERED appmodule (fetchSitemap for one app) echoes a resolvable row for ANY uniquename — self
      // resolves to SELF_SITEMAP_ID (→ opts.liveSitemapXml); a named otherApp resolves to its own sitemap.
      // UNFILTERED appmodule (fetchAppsForPages) lists self + otherApps; self is skipped by excludeAppUnique
      // (or, when opts.selfAppUnique is unset, by fetchAppsForPages's own falsy-uniquename guard).
      if (e === 'appmodule') {
        const m = filter.match(/uniquename eq '([^']+)'/);
        if (m) {
          const oi = (opts.otherApps || []).findIndex((a) => a.uniquename === m[1]);
          if (oi >= 0) return [{ appmoduleid: opts.otherApps[oi].appmoduleid || `app-${oi + 2}`, appmoduleidunique: `uv-${oi + 2}`, uniquename: m[1] }];
          return [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, uniquename: m[1], ...(opts.existingAppIconId ? { webresourceid: opts.existingAppIconId } : {}) }];
        }
        if (opts.failAppList) throw new Error('appmodule list failed'); // shared-check fail-closed
        const rows = [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, uniquename: opts.selfAppUnique }];
        (opts.otherApps || []).forEach((a, i) => rows.push({ appmoduleid: a.appmoduleid || `app-${i + 2}`, appmoduleidunique: `uv-${i + 2}`, uniquename: a.uniquename }));
        return rows;
      }
      if (e === 'appmodulecomponent') {
        if (opts.failSitemap) return []; // membership read failure → sitemap-component-not-found
        const uv = (filter.match(/_appmoduleidunique_value eq (\S+)/) || [])[1];
        if (uv === SELF_UNIQUE_VALUE) return [{ objectid: SELF_SITEMAP_ID, componenttype: 62 }];
        // A never-published app's sitemap component hangs off the layer key its draft row carries.
        const dj = (opts.draftApps || []).findIndex((_, j) => draftLayerKey(j) === uv);
        if (dj >= 0) {
          // `componentReadFails`: the read itself fails (a 5xx, a timeout), which proves nothing about the app — unlike an answer with no rows.
          if (opts.draftApps[dj].componentReadFails) throw new Error('component read failed');
          return opts.draftApps[dj].noSitemapComponent ? [] : [{ objectid: draftSitemapId(dj), componenttype: 62 }];
        }
        const idx = (opts.otherApps || []).findIndex((_, i) => `uv-${i + 2}` === uv);
        return [{ objectid: `sm-${idx + 2}`, componenttype: 62 }];
      }
      if (e === 'sitemap') {
        // ensureSitemapInSolution queries by sitemapnameunique → sitemapid; fetchSitemap queries by sitemapid → sitemapxml.
        if (/sitemapnameunique eq/.test(filter)) return [{ sitemapid: 'sm-1' }];
        const smId = (filter.match(/sitemapid eq (\S+)/) || [])[1];
        if (smId === SELF_SITEMAP_ID) return [{ sitemapxml: opts.liveSitemapXml || EMPTY_SITEMAP_XML }];
        const idx = Number(String(smId).replace('sm-', '')) - 2;
        // `readPlan`: what each of the app's published sitemap reads does, in order — 'ok' answers, 'fail' throws (a 5xx while another build changes the app), and a
        // function is called with the app (to change what it holds from then on) and throws. Reads past the plan answer.
        const planned = opts.otherApps && opts.otherApps[idx] && opts.otherApps[idx].readPlan;
        const step = planned && planned.shift();
        if (step === 'fail') throw new Error('sitemap read failed');
        if (typeof step === 'function') { step(opts.otherApps[idx]); throw new Error('sitemap read failed'); }
        return [{ sitemapxml: (opts.otherApps && opts.otherApps[idx] && opts.otherApps[idx].sitemapxml) || '<SiteMap/>' }];
      }
      // systemform queries come from THREE build paths, distinguished by their filter:
      //   1. resolveExistingFormId (id resolution): `objecttypecode … and name eq '…' and type eq <code>`
      //      → the ONE matching form (name+type is unique). Returns 'form-existing' when artifactsExist.
      //   2. resolveExistingFormId by pinned id: `formid eq <guid>` → that row (objecttypecode echoed back).
      //   3. promoteDefaultForm deactivation: `objecttypecode … and type eq 2` (NO name) → every Main form
      //      (our reconciled one + a blank stock "Information" form to deactivate).
      if (e === 'systemform') {
        if (/formid eq /.test(filter)) { const id = (filter.match(/formid eq (\S+)/) || [])[1]; return [{ formid: id, objecttypecode: opts.formIdEntity || 'new_ticket' }]; }
        if (/name eq '/.test(filter)) return opts.artifactsExist ? [{ formid: 'form-existing' }] : []; // (1) id resolution — single match
        return opts.artifactsExist ? [{ formid: 'form-existing', isdefault: true }, { formid: 'stock-info', isdefault: false }] : []; // (3) deactivation set
      }
      if (e === 'savedquery') {
        // Default-view / subgrid default lookup (filters by querytype): a default view exists.
        // Artifact idempotency (name eq filter) is now handled by findArtifact, not queryRecords.
        return [{ savedqueryid: `defview-${filter.match(/'([^']+)'/)?.[1] || 'x'}`, isdefault: true }];
      }
      // Sample-data idempotency lookup (entity-set query: [primary, <logical>id] + `<primary> eq '...'`).
      if (opts.sampleDataExists && ((o && o.select) || []).length === 2 && /id$/.test((o.select || [])[1]) && /eq '/.test(filter)) {
        const [primaryField, idField] = o.select;
        const names = [...filter.matchAll(/eq '([^']+)'/g)].map((m) => m[1]);
        return names.map((n, i) => ({ [primaryField]: n, [idField]: `${idField}-existing-${i}` }));
      }
      return opts.noPublisher ? [] : [{ publisherid: 'pub-1' }];
    },
    // Artifact idempotency: reuse existing view/chart/form/app when opts.artifactsExist is set.
    // listArtifacts mirrors the real SDK's dirty flag (a local copy holding unpushed edits); a test marks
    // the existing app's copy dirty with `dirtyApp`.
    listArtifacts: async (kind) => {
      calls.push({ name: 'listArtifacts', args: [kind] });
      return kind === 'app' && opts.artifactsExist ? [{ type: 'app', id: opts.appId || 'app-existing', isDirty: !!opts.dirtyApp }] : [];
    },
    findArtifact: async (kind, identity) => {
      calls.push({ name: 'findArtifact', args: [kind, identity] });
      if (!opts.artifactsExist) return null;
      if (kind === 'view') return 'view-existing';
      if (kind === 'chart') return 'chart-existing';
      if (kind === 'form') return 'form-existing';
      if (kind === 'app') return opts.appId || 'app-existing';
      return null;
    },
    // Discovery seam mirrored from the vendored bundle. The teardown engine — and now the additive
    // commands/dashboards reconcile — uses resolveArtifact for the `dashboard`/`command` kinds that
    // findArtifact does NOT support. Returns [{ id, name?/entity? }]. Honors seeded existing artifacts
    // (opts.existingDashboards / opts.existingCommands) AND anything created into `store` this run, so a
    // rebuild in the same test observes the first run's artifacts — proving the reconcile never duplicates.
    resolveArtifact: async (kind, identity) => {
      calls.push({ name: 'resolveArtifact', args: [kind, identity] });
      const out = [];
      if (kind === 'dashboard') {
        // An entry is a name (id derived from it) or `{ id, name }` when a test needs same-named
        // dashboards with DIFFERENT ids.
        for (const n of opts.existingDashboards || []) out.push(typeof n === 'string' ? { id: `dashboard-existing-${n}`, name: n } : n);
        for (const k of Object.keys(store)) if (k.startsWith('dashboard:') && store[k].name) out.push({ id: store[k].id, name: store[k].name });
        return identity && identity.name != null ? out.filter((o) => o.name === identity.name) : out;
      }
      if (kind === 'command') {
        for (const e of opts.existingCommands || []) out.push({ id: `command-existing-${e}`, entity: e });
        for (const k of Object.keys(store)) if (k.startsWith('command:') && store[k].entityLogicalName) out.push({ id: store[k].id, entity: store[k].entityLogicalName });
        return identity && identity.entity != null ? out.filter((o) => o.entity === identity.entity) : out;
      }
      return [];
    },
    createWebResource: async (o) => { calls.push({ name: 'createWebResource', args: [o] }); return { id: `wr-${++idc}`, name: o.name }; },
    updateWebResource: async (id, o) => { calls.push({ name: 'updateWebResource', args: [id, o] }); return {}; },
    fetchArtifact: async (t, id, o) => {
      calls.push({ name: 'fetchArtifact', args: o === undefined ? [t, id] : [t, id, o] });
      // `{ overwrite: true }` resets the local copy to the server's, as the real SDK does; a test can
      // make that reset fail with `failOverwriteFetch`.
      if (o && o.overwrite) {
        if (opts.failOverwriteFetch) throw new Error('fetch failed: network down');
        delete store[`${t}:${id}`];
      }
      // Seed the store to mimic a fetched, deployed artifact so reconcile can read + mutate it.
      if (!store[`${t}:${id}`]) {
        // `existingFormJson` overrides the single-tab default so a test can seed a deployed form
        // with real topology (several tabs/sections) — the shape a topology reconcile must converge
        // onto rather than flatten. Deep-cloned so a shared fixture object cannot leak mutations
        // from one build into the next.
        if (t === 'form') store[`${t}:${id}`] = opts.existingFormJson ? Object.assign(JSON.parse(JSON.stringify(opts.existingFormJson)), { id }) : seedForm(id, opts.existingFormFields || []);
        // `description` is seeded UNCONDITIONALLY (default '') because the real ViewAdapter always
        // emits `description: t.description ?? ''`. A view artifact with no `description` key is a
        // shape production never produces — and the real `updateElement` THROWS PathNotFoundError
        // when its pointer resolves to undefined, whereas this mock's jpSet would happily create the
        // key. Omitting it would let a test pass against an artifact the SDK would have rejected.
        else if (t === 'view') store[`${t}:${id}`] = { id, columns: (opts.existingViewColumns || []).slice(), description: opts.existingViewDescription !== undefined ? opts.existingViewDescription : '' };
        else if (t === 'app') store[`${t}:${id}`] = { id,
          // What a fetched app carries: its header text (see deployedHeader above).
          name: deployedHeader.name,
          description: deployedHeader.description,
          siteMap: opts.existingSitemap ? JSON.parse(JSON.stringify(opts.existingSitemap)) : { areas: [] }, ...(opts.existingAppAiDescription ? { aiDescription: opts.existingAppAiDescription } : {}) };
        // The chart description reconcile reads through fetchArtifact/getArtifact rather than
        // queryRecords, because a plain query returns the PUBLISHED row while the PATCH writes the
        // unpublished one (measured live). Seed `description` for the same reason as the view.
        else if (t === 'chart') store[`${t}:${id}`] = { id, description: opts.existingChartDescription !== undefined ? opts.existingChartDescription : '' };
        else store[`${t}:${id}`] = { id };
      }
      return store[`${t}:${id}`];
    },
    createPublisher: async (o) => { calls.push({ name: 'createPublisher', args: [o] }); return { id: 'pub-new' }; },
    createSolution: async (o) => { calls.push({ name: 'createSolution', args: [o] }); return { id: 'sol-1' }; },
    findTables: async (q, o) => { calls.push({ name: 'findTables', args: [q, o] }); const t = ex[String(q).toLowerCase()]; return t ? [{ logicalName: String(q).toLowerCase(), schemaName: q, displayName: q, entitySetName: t.entitySetName, isCustom: true }] : []; },
    findColumns: async (logical) => { calls.push({ name: 'findColumns', args: [logical] }); const t = ex[logical]; return ((t && t.columns) || []).map((c) => ({ logicalName: c, schemaName: c, displayName: c, attributeType: 'String', isCustom: true })); },
    fetchEntityMetadata: async (logical) => { calls.push({ name: 'fetchEntityMetadata', args: [logical] }); const t = ex[logical]; return { logicalName: logical, displayName: logical, entitySetName: (t && t.entitySetName) || `${logical}s`, attributes: ((t && t.columns) || []).map((c) => ({ logicalName: c })), relationships: (t && t.relationships) || [] }; },
    createTable: async (o) => { calls.push({ name: 'createTable', args: [o] }); if (opts.failTable === o.schemaName) throw new Error('boom'); return { logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s`, metadataId: `tbl-${o.schemaName}` }; },
    updateTable: async (l, o) => { calls.push({ name: 'updateTable', args: [l, o] }); return {}; },
    createColumn: async (e, o) => { calls.push({ name: 'createColumn', args: [e, o] }); return { logicalName: o.schemaName.toLowerCase(), metadataId: `col-${o.schemaName}` }; },
    createRelationship: async (o) => { calls.push({ name: 'createRelationship', args: [o] }); return { schemaName: o.schemaName, metadataId: `rel-${o.schemaName}` }; },
    createGlobalOptionSet: async (o) => { calls.push({ name: 'createGlobalOptionSet', args: [o] }); return { name: o.name, metadataId: `gc-${o.name}` }; },
    createCustomerColumn: async (e, o) => { calls.push({ name: 'createCustomerColumn', args: [e, o] }); return { logicalName: o.schemaName.toLowerCase(), metadataId: `col-${o.schemaName}` }; },
    insertStatusValue: async (e, o) => { calls.push({ name: 'insertStatusValue', args: [e, o] }); if (opts.statusExists) { const err = new Error('HTTP 400: a status value with this name already exists'); err.statusCode = 400; throw err; } return 100000001; },
    createAlternateKey: async (e, o) => {
      calls.push({ name: 'createAlternateKey', args: [e, o] });
      if (opts.altKeyExists) { const err = new Error(`HTTP 400 from /Keys: An attribute or relationship with the name '${o.schemaName}' already exists`); err.statusCode = 400; throw err; }
      if (opts.altKeyError) { const err = new Error('HTTP 400 from /Keys: key attribute is not valid'); err.statusCode = 400; throw err; }
      return { logicalName: o.schemaName.toLowerCase() };
    },
    createRecordsBulk: async (e, rows) => { calls.push({ name: 'createRecordsBulk', args: [e, rows] }); return rows.map((_, i) => `${e}-${i}`); },
    withTransport() { return this; }, // no transport to read: the sample-data phase seeds through it as it is
    seedRecordGraph: async (groups, opts) => {
      calls.push({ name: 'seedRecordGraph', args: [groups, opts] });
      const createdIds = {};
      for (const g of groups) createdIds[g.entityLogical] = g.records.map((_, i) => sampleRowId(g.entityLogical, i));
      return { createdIds };
    },
    enrichDefaultViews: async (logical, cols, o2) => { calls.push({ name: 'enrichDefaultViews', args: [logical, cols, o2] }); return { updated: [`defview-${logical}`] }; },
    createArtifact: (t, def) => {
      calls.push({ name: 'createArtifact', args: [t, def] });
      // `dashboardGuids`: a dashboard takes a GUID, as a real one does, for a build whose dashboard create goes through the gate (gatedDashboards).
      const id = t === 'dashboard' && opts.dashboardGuids ? `dd000000-0000-4000-8000-${String(++idc).padStart(12, '0')}` : `${t}-${++idc}`;
      let art;
      if (t === 'form') { art = seedForm(id, []); art.name = def.name; art.entityLogicalName = def.entityLogicalName; art.formType = def.formType; art.status = def.status; }
      else if (t === 'dashboard') art = Object.assign({ id, components: [] }, def);
      else art = Object.assign({ id }, def);
      art.id = id;
      store[`${t}:${id}`] = art;
      return clone(art);
    },
    getArtifact: async (t, id) => { await Promise.resolve();
      calls.push({ name: 'getArtifact', args: [t, id] });
      return store[`${t}:${id}`] || { id };
    },
    // Generic mutation surface (mirrors the SDK). The mock does NOT mint layout ids (tests don't
    // assert on them); it just maintains a coherent in-memory tree so getArtifact/firstSectionRowsPointer
    // and reconcile see the effects of adds/removes.
    addElement: async (t, id, ptr, el, opts) => { await Promise.resolve();
      calls.push({ name: 'addElement', args: [t, id, ptr, el, opts] });
      const art = store[`${t}:${id}`] || (store[`${t}:${id}`] = { id });
      const arr = jpGet(art, ptr);
      // Model the REAL SDK's position contract exactly, INCLUDING its failure mode. It resolves
      // `undefined | 'end' | 'start' | { index } | { before } | { after }` and tests
      // `'index' in position`, so a BARE NUMBER throws. A permissive mock that accepted a number
      // hid exactly that bug: the suite passed green while every real insertion failed with
      // "Cannot use 'in' operator to search for 'index' in 1".
      if (Array.isArray(arr)) {
        const pos = opts && opts.position;
        let at;
        if (pos === undefined || pos === 'end') at = arr.length;
        else if (pos === 'start') at = 0;
        else if (pos && typeof pos === 'object' && 'index' in pos) at = Math.max(0, Math.min(pos.index, arr.length));
        else if (pos && typeof pos === 'object' && 'before' in pos) {
          const n = arr.findIndex((x) => x && x.id === pos.before); at = n < 0 ? arr.length : n;
        } else if (pos && typeof pos === 'object' && 'after' in pos) {
          const n = arr.findIndex((x) => x && x.id === pos.after); at = n < 0 ? arr.length : n + 1;
        } else throw new TypeError(`Cannot use 'in' operator to search for 'index' in ${pos}`);
        arr.splice(at, 0, clone(el));
      } else if (arr !== null && typeof arr === 'object' && el !== null && typeof el === 'object' && !Array.isArray(el)) {
        // An OBJECT parent: the real SDK adds each property of `el` (refusing `id` and `position`),
        // which is how a key the fetched artifact lacks — the app's `aiDescription` — gets added.
        if (opts && opts.position !== undefined) throw new Error('position is not supported for an object parent');
        for (const k of Object.keys(el)) {
          if (k === 'id') throw new Error("refusing to write 'id' — that re-keys the node rather than adding a property");
          arr[k] = clone(el[k]);
        }
      }
      return clone(art);
    },
    updateElement: async (t, id, ptr, patch) => { await Promise.resolve();
      calls.push({ name: 'updateElement', args: [t, id, ptr, patch] });
      const art = store[`${t}:${id}`] || (store[`${t}:${id}`] = { id });
      // The real SDK THROWS PathNotFoundError when the pointer resolves to nothing. Modelled here for
      // the app's `aiDescription` — which a fetched app carries only when the row has one — because
      // the build's routing-description write depends on that failure to fall back to addElement.
      if (t === 'app' && ptr === '/aiDescription' && jpGet(art, ptr) === undefined) {
        const e = new Error(`Path ${ptr} not found in ${t}/${id}`);
        e.code = 'PATH_NOT_FOUND';
        throw e;
      }
      // The real SDK MERGES when the current value and the patch are BOTH plain objects, and
      // replaces otherwise:  `Xu(o) && Xu(i) ? {...o, ...i} : i`.
      // Measured against the vendored bundle: updateElement('/…/cells/0/control', {isReadOnly:true})
      // returns {"fieldName":"aaa","id":"…","isReadOnly":true} — the identity survives.
      // The mock used to REPLACE unconditionally, which is strictly more destructive than production:
      // a partial control patch would have looked like it wiped fieldName here while working fine on
      // a real org, so a test written against the old mock measured the wrong thing.
      // Arrays are NOT plain objects, so '/columns' and '/siteMap' still replace wholesale.
      const cur = jpGet(art, ptr);
      const mergeable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
      jpSet(art, ptr, mergeable(cur) && mergeable(patch) ? Object.assign({}, cur, clone(patch)) : clone(patch));
      return clone(art);
    },
    moveElement: async (t, id, fromPtr, toPtr, o) => { await Promise.resolve();
      calls.push({ name: 'moveElement', args: [t, id, fromPtr, toPtr, o] });
      const art = store[`${t}:${id}`] || (store[`${t}:${id}`] = { id });
      const el = jpGet(art, fromPtr);
      const target = jpGet(art, toPtr);
      if (el === undefined || !Array.isArray(target)) return clone(art);
      // Mirrors the bundle's order exactly — resolve the target array, REMOVE the source, THEN
      // splice. So when both live in the same array the index is interpreted against the
      // POST-removal array. Verified against the real bundle: moving index 0 to index 1 in
      // [aaa,bbb,ccc,ddd] yields [bbb,aaa,ccc,ddd].
      jpRemove(art, fromPtr);
      const idx = (o && o.index !== undefined) ? o.index : target.length;
      target.splice(Math.max(0, Math.min(idx, target.length)), 0, el);
      return clone(art);
    },
    removeElement: async (t, id, ptr) => { await Promise.resolve();
      calls.push({ name: 'removeElement', args: [t, id, ptr] });
      const art = store[`${t}:${id}`];
      if (art) jpRemove(art, ptr);
      return clone(art || { id });
    },
    updateRecord: async (e, id, data) => { calls.push({ name: 'updateRecord', args: [e, id, data] }); },
    // `appPushResult` lets a test answer an APP push the way the real SDK answers a 412: it RESOLVES with
    // `saved:false` and a VERSION_CONFLICT error rather than throwing. `appPushThrows` is the other shape:
    // refusals the SDK THROWS (a never-published app's header, a sitemap target that no longer exists).
    // `draftHeader` models the one refusal that depends on the push's content: the app was NEVER published, so Dataverse refuses a write to its
    // header (name, description, routing description) — and the SDK, which writes the header only when the artifact holds one that differs
    // from the row's, throws APP_DRAFT_HEADER_NOT_WRITABLE before it writes anything ("Nothing was modified by this call"). A push whose
    // header matches the row's goes through, as the real one does (the sitemap alone needs no header write).
    pushArtifact: async (t, id) => {
      calls.push({ name: 'pushArtifact', args: [t, id] });
      if (t === 'app' && opts.appPushThrows) throw Object.assign(new Error(`push refused: ${opts.appPushThrows}`), { code: opts.appPushThrows });
      if (t === 'app' && opts.draftHeader) {
        const held = store[`${t}:${id}`] || {};
        const differs = (key) => held[key] !== undefined && JSON.stringify(held[key]) !== JSON.stringify(deployedHeader[key]);
        if (differs('name') || differs('description') || differs('aiDescription')) {
          throw Object.assign(new Error(`Refusing to update app '${id}': its appmodule row is UNPUBLISHED, and Dataverse cannot resolve version numbers for a draft appmodule (HTTP 400). Publish the app first, then push the header edit. Nothing was modified by this call.`), { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' });
        }
      }
      if (t === 'app' && opts.appPushResult) return { type: t, id, ...opts.appPushResult };
      return { type: t, id, saved: true, shipped: false, publish: { kind: 'notRequested' } };
    },
    addSolutionComponent: async (o) => { calls.push({ name: 'addSolutionComponent', args: [o] }); },
    publishArtifact: async (t, id) => {
      calls.push({ name: 'publishArtifact', args: [t, id] });
      // The REAL publishArtifact goes readRaw -> readLocal, which THROWS ArtifactNotFoundError for an
      // artifact that is not workspace-resident — it does NOT lazily fetch. `findArtifact` does not
      // populate the workspace, so publishing a merely-discovered artifact is a hard failure that
      // escapes publishArtifact and halts the phase. A recorder that ignores the store cannot model
      // that, and hid exactly this bug once already.
      if (!store[`${t}:${id}`]) {
        const err = new Error(`Artifact ${t}/${id} not found in workspace`);
        err.name = 'ArtifactNotFoundError';
        throw err;
      }
      return { type: t, id, shipped: true, publish: { kind: 'verified' } };
    },
    setEntityIcon: async (logical, icons) => { calls.push({ name: 'setEntityIcon', args: [logical, icons] }); return { id: logical }; },
    getAiReadiness: async (opts) => { calls.push({ name: 'getAiReadiness', args: [opts] }); return { enabled: true }; },
    // The real SDK writes every requested value (Off included) and lists each one it proves; the
    // build encodes flags to setting values first, so no feature arrives here as a falsy boolean.
    setAppAiFeatures: async (appUnique, flags, opts) => { calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] }); return { applied: Object.keys(flags), skipped: [] }; },
    configureRowSummary: async (promptSpec, opts) => { calls.push({ name: 'configureRowSummary', args: [promptSpec, opts] }); return { modelId: 'model-' + promptSpec.entityLogicalName, aiSkillConfigId: 'skill-' + promptSpec.entityLogicalName }; },
    // Security authoring. createPersonaRole echoes a RoleResult; opts.roleConflict simulates the SEC-1
    // fail-closed (a hand-built same-name role) so the security phase's BuildHalt is testable. opts.rolesExist
    // marks the reused path. associateRecords records the app<->role link; opts.associateDuplicate simulates a
    // re-run's duplicate-$ref rejection so ensureAppAvailableToRole's idempotent swallow is testable.
    createPersonaRole: async (spec) => {
      calls.push({ name: 'createPersonaRole', args: [spec] });
      if (opts.roleConflict) throw new Error(`A role named '${spec.persona}' already exists in this business unit and was not created by the SDK`);
      if (opts.roleError) throw opts.roleError(spec);
      const privs = [...(spec.jobs || []).flatMap((j) => j.privileges || []), ...(spec.additionalPrivileges || [])];
      return { roleId: `role-${spec.persona}`, name: spec.persona, reused: !!opts.rolesExist, appliedPrivileges: privs.map((p) => ({ entity: p.entity, privilegeName: `prv-${p.entity}`, privilegeType: (p.access || [])[0] || 'Read', scope: p.scope || 'user' })), assignedTeams: (spec.assignTo && spec.assignTo.teams) || [], assignedUsers: (spec.assignTo && spec.assignTo.users) || [] };
    },
    associateRecords: async (e, id, o) => { calls.push({ name: 'associateRecords', args: [e, id, o] }); if (opts.associateDuplicate) { const err = new Error('HTTP 400 from /appmodules(x)/appmoduleroles_association/$ref: A record with matching key values already exists.'); err.statusCode = 400; err.cause = { error: { code: '0x80060891', message: 'duplicate' } }; throw err; } if (opts.associateFail) { const err = new Error('HTTP 400 from ...: bad request'); err.statusCode = 400; err.cause = { error: { code: '0x80040203', message: 'invalid argument' } }; throw err; } },
    disassociateRecords: async (e, id, rel, targetId) => { calls.push({ name: 'disassociateRecords', args: [e, id, rel, targetId] }); if (opts.dissociateGone) { const err = new Error('HTTP 404 from ...: does not exist'); err.statusCode = 404; throw err; } },
    deleteSecurityRole: async (id) => { calls.push({ name: 'deleteSecurityRole', args: [id] }); },
  };
  // The other apps' navigation, read through the SDK's Dataverse client (fetchAppsForPages). Attached for a build that has an app identity to scan from (`selfAppUnique`) or other
  // apps to find: the scan lists the apps that were never published (one RetrieveUnpublishedMultiple read on the `appmodule` collection) even when there is no other app, as the real
  // SDK always has a client to read it with. A build without one keeps no client, so the table-reuse and relationship probes — which also look for it — read as they always did.
  //   apps list      self and every other app have their published row (componentstate 0); `draftApps` ([{ uniquename, savedSitemapXml }]) were NEVER published, so they have
  //                  no published row and one draft row (componentstate 1) with a layer key of its own. opts.draftAppsError makes this read fail.
  //   saved sitemaps every sitemap's current layer, in one read; every row carries its sitemap's `sitemapnameunique`, which is its app's unique name (the SDK names an app's sitemap after the
  //                  app). An app with no `savedSitemapXml` has nothing pending: the one row is its published sitemap; with one, the platform
  //                  answers with both layers. opts.savedNavigationError makes the read fail as a whole; an app's `savedRows` replaces its rows (e.g. to leave them out). A draft app's
  //                  one row is its saved sitemap; it may set `noSitemapComponent` (its layer has no sitemap component to find), `componentReadFails` (the read of its components fails) or
  //                  `sitemapName` (the unique name its sitemap carries, when it is not the app's own).
  //   page type      the page table's solution component type, which the pages phase reads to add the pages to the spec's solution (helpers/page-component-type.js);
  //                  answered in front of the rest, and not recorded among the calls.
  if (opts.selfAppUnique !== undefined || (opts.otherApps || []).length || (opts.draftApps || []).length) sdk.dataverse = {
    get: withPageType(async (url) => {
      calls.push({ name: 'dataverse.get', args: [url] });
      if (/^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(url)) {
        if (opts.draftAppsError) return { status: 503, body: null };
        const value = [{ appmoduleid: APP_ID, appmoduleidunique: SELF_UNIQUE_VALUE, uniquename: opts.selfAppUnique, componentstate: 0 }];
        (opts.otherApps || []).forEach((a, i) => value.push({ appmoduleid: a.appmoduleid || `app-${i + 2}`, appmoduleidunique: `uv-${i + 2}`, uniquename: a.uniquename, componentstate: 0 }));
        (opts.draftApps || []).forEach((d, j) => value.push({ appmoduleid: d.appmoduleid || `draft-${j}`, appmoduleidunique: draftLayerKey(j), uniquename: d.uniquename, componentstate: 1 }));
        return { status: 200, body: { value } };
      }
      if (!/^\/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(url)) return { status: 404, body: null };
      if (opts.savedNavigationError) return { status: 503, body: null };
      const value = [];
      (opts.otherApps || []).forEach((a, i) => {
        const sitemapid = `sm-${i + 2}`;
        const sitemapnameunique = a.uniquename;
        if (a.savedRows) value.push(...a.savedRows.map((r) => ({ sitemapid, sitemapnameunique, ...r })));
        else if (a.savedSitemapXml !== undefined) value.push({ sitemapid, sitemapnameunique, sitemapxml: a.sitemapxml, componentstate: 0 }, { sitemapid, sitemapnameunique, sitemapxml: a.savedSitemapXml, componentstate: 1 });
        else value.push({ sitemapid, sitemapnameunique, sitemapxml: a.sitemapxml, componentstate: 0 });
      });
      (opts.draftApps || []).forEach((d, j) => {
        const sitemapnameunique = d.sitemapName === undefined ? d.uniquename : d.sitemapName;
        if (d.savedRows) value.push(...d.savedRows.map((r) => ({ sitemapid: draftSitemapId(j), sitemapnameunique, ...r })));
        else value.push({ sitemapid: draftSitemapId(j), sitemapnameunique, sitemapxml: d.savedSitemapXml, componentstate: 1 });
      });
      return { status: 200, body: { value } };
    }),
  };
  return { sdk, calls };
}
const find = (calls, name) => calls.filter((c) => c.name === name);
const has = (calls, name) => calls.some((c) => c.name === name);
function assertRowsWrite(calls, expected, pointer = '/tabs/0/columns/0/sections/0/rows') {
  const writes = find(calls, 'updateElement').filter((c) => c.args[0] === 'form' && c.args[2] === pointer);
  assert.strictEqual(writes.length, 1, `one atomic rows replacement at ${pointer}`);
  assert.ok(Array.isArray(writes[0].args[3]), 'the complete rows array is replaced');
  assert.deepStrictEqual(writes[0].args[3].map((r) => r.cells.map((c) => c.control && c.control.fieldName)), expected);
  assert.deepStrictEqual(find(calls, 'moveElement'), [], 'positions are not persisted as intermediate moves');
  return writes[0].args[3];
}
// Flatten cells from an addElement 4th-arg value, which is either { cells:[...] } (a field/quick-view
// row add) or a whole section { rows:[{cells:[...]}] } (a #5 sub-grid section). Sub-grid extractions
// use this so they find the control regardless of whether it was added as a bare cell or a section.
const cellsFromAdd = (v) => {
  if (!v) return [];
  if (Array.isArray(v.cells)) return v.cells;
  if (Array.isArray(v.rows)) return v.rows.flatMap((r) => r.cells || []);
  return [];
};

// Every mutating SDK call the engine can make. A dry run must issue NONE of them — but it now does
// issue READS (#559), so "wrote nothing" can no longer be spelled `calls.length === 0`.
const MUTATING_CALLS = new Set([
  'createPublisher', 'createSolution', 'createTable', 'updateTable', 'createColumn', 'createRelationship',
  'createGlobalOptionSet', 'createCustomerColumn', 'insertStatusValue', 'createAlternateKey',
  'createRecordsBulk', 'seedRecordGraph', 'enrichDefaultViews', 'createArtifact', 'createWebResource',
  'pushArtifact', 'publishArtifact', 'addElement', 'updateElement', 'removeElement', 'updateRecord',
  'addSolutionComponent', 'associateRecords', 'disassociateRecords', 'deleteAppCascade',
  'setColumnVisualization', 'setAppAiFeatures', 'configureRowSummary', 'createSecurityRole',
  'createPersonaRole', 'addEntityPrivilegesToRole', 'deleteSecurityRole',
]);

test('dry-run emits a plan and writes nothing', async () => {
  const { sdk, calls } = mockSdk();
  const events = [];
  const r = await runSdkBuild(makeSpec(), { sdk, apply: false, sampleData: true, publish: true, emit: (e) => events.push(e) });
  assert.strictEqual(r.dryRun, true);
  const wrote = calls.filter((c) => MUTATING_CALLS.has(c.name));
  assert.deepStrictEqual(wrote.map((c) => c.name), [], 'a dry run must not mutate the environment');
  assert.ok(r.plan.some((l) => l.includes('solution ContosoSD')));
  assert.ok(events.every((e) => e.status === 'skip' || e.status === 'warn'));
});

// #559: the dry run used to print planFor's static listing and exit before any discovery, so the
// SAME plan appeared for a spec whose artifacts all exist and for one that would create everything.
test('#559 dry-run resolves create vs reuse against the live environment', async () => {
  // new_customer exists and already has new_tier; new_ticket does not exist at all.
  const { sdk } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier'] } } });
  const r = await runSdkBuild(makeSpec(), { sdk, apply: false, emit: () => {} });
  assert.strictEqual(r.livePlan, true, 'the plan was resolved live');
  const find = (frag) => r.planItems.find((p) => p.label.includes(frag));

  assert.strictEqual(find('table new_customer').state, 'reuse', 'an existing table reads as reuse');
  assert.strictEqual(find('table new_ticket').state, 'create', 'a missing table reads as create');
  assert.strictEqual(find('column new_customer.new_tier').state, 'reuse', 'an existing column reads as reuse');
  // A column on a table that does not exist is unambiguously a create, with no metadata read needed.
  assert.strictEqual(find('column new_ticket.new_priority').state, 'create');
  // The distinction the issue is about: the two tables must NOT report the same thing.
  assert.notStrictEqual(find('table new_customer').state, find('table new_ticket').state);
});

test('#559 the plan labels carry the state so a printed plan is readable', async () => {
  const { sdk } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name'] } } });
  const r = await runSdkBuild(makeSpec(), { sdk, apply: false, emit: () => {} });
  assert.ok(r.plan.some((l) => /table new_customer .*\[reuse\]/.test(l)), JSON.stringify(r.plan.slice(0, 6)));
  assert.ok(r.plan.some((l) => /table new_ticket .*\[create\]/.test(l)), JSON.stringify(r.plan.slice(0, 6)));
});

test('#559 livePlan:false keeps the offline, spec-only listing', async () => {
  const { sdk, calls } = mockSdk();
  const r = await runSdkBuild(makeSpec(), { sdk, apply: false, livePlan: false, emit: () => {} });
  assert.strictEqual(r.livePlan, false);
  assert.ok(r.plan.every((l) => !/\[(create|reuse|unknown)\]/.test(l)), 'no states without a live probe');
  assert.deepStrictEqual(calls.map((c) => c.name), [], 'and no calls of any kind');
});

// A read that FAILS must not be reported as either create or reuse: guessing "create" overstates the
// work and "reuse" understates it, and both read as certainty the run does not have.
test('#559 a failed probe reports unknown, never a guess', async () => {
  const { sdk } = mockSdk();
  sdk.findTables = async () => { throw new Error('metadata service unavailable'); };
  sdk.dataverse = { get: async () => { throw new Error('metadata service unavailable'); } };
  const r = await runSdkBuild(makeSpec(), { sdk, apply: false, emit: () => {} });
  const tbl = r.planItems.find((p) => p.label.includes('table new_customer'));
  assert.strictEqual(tbl.state, 'unknown');
  assert.match(tbl.stateWhy, /metadata service unavailable/);
});

test('fresh build runs phases in order and creates everything', async () => {
  const { sdk, calls } = mockSdk();
  const events = [];
  await runSdkBuild(makeSpec(), { sdk, apply: true, sampleData: true, publish: true, emit: (e) => events.push(e) });
  // phase order: first appearance of each phase follows PHASES order
  const firstIdx = {};
  events.forEach((e, i) => { if (firstIdx[e.phase] === undefined) firstIdx[e.phase] = i; });
  const seen = PHASES.filter((p) => firstIdx[p] !== undefined);
  const sortedByAppearance = seen.slice().sort((a, b) => firstIdx[a] - firstIdx[b]);
  assert.deepStrictEqual(seen, sortedByAppearance, 'phases appear in canonical order');
  // key writes present
  assert.ok(has(calls, 'createSolution'));
  assert.strictEqual(find(calls, 'createTable').length, 2);
  assert.strictEqual(find(calls, 'createRelationship').length, 1);
  assert.strictEqual(find(calls, 'seedRecordGraph').length, 2);
  assert.ok(find(calls, 'createArtifact').length >= 4); // 1 view + 1 chart + 1 form + 1 app
});

test('Choice column passes value/label option pairs', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  const tier = find(calls, 'createColumn').find((c) => c.args[1].schemaName === 'new_tier');
  assert.strictEqual(tier.args[1].type, 'choice');
  assert.deepStrictEqual(tier.args[1].options, [{ value: 100000000, label: 'Free' }, { value: 100000001, label: 'Pro' }]);
});

test('relationship schema name differs from the lookup column name', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  const rel = find(calls, 'createRelationship')[0].args[0];
  assert.strictEqual(rel.referencedEntity, 'new_customer');
  assert.strictEqual(rel.referencingEntity, 'new_ticket');
  assert.strictEqual(rel.lookupSchemaName, 'new_CustomerId');
  assert.strictEqual(rel.schemaName, 'new_customer_new_ticket');
});

test('sample data translates $parent into a lookup bind (entity-set resolved via the SDK)', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, sampleData: true });
  const call = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_ticket');
  const rec = call.args[0][0].records[0];
  assert.deepStrictEqual(rec.binds, [{ navProperty: 'new_CustomerId', parentEntity: 'new_customer', parentIndex: 0 }]);
  assert.strictEqual(rec.body['new_CustomerId@odata.bind'], undefined, 'the bind URL is formed by the SDK, not baked into the body');
  assert.strictEqual(rec.body.$parent, undefined);
  assert.strictEqual(rec.body.new_priority, 100000001);
  assert.strictEqual(await call.args[1].entitySetFor('new_customer'), 'new_customers');
});

test('form sub-grid references the child view id and relationship name', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  // Sub-grid is now a control cell added via addElement (generic SDK surface)
  const SUBGRID_CLS = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const normCls = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const subCtrls = find(calls, 'addElement')
    .flatMap((c) => cellsFromAdd(c.args[3]))
    .map((cell) => cell.control)
    .filter((ctrl) => ctrl && normCls(ctrl.classId) === SUBGRID_CLS);
  const sub = subCtrls.find((ctrl) => ctrl.parameters.TargetEntityType === 'new_ticket');
  assert.ok(sub, 'sub-grid control found');
  assert.strictEqual(sub.parameters.TargetEntityType, 'new_ticket');
  assert.strictEqual(sub.parameters.RelationshipName, 'new_customer_new_ticket');
  assert.strictEqual(sub.parameters.ViewId, 'view-1');
});

test('idempotent: an existing table is reused — no createTable, and only missing columns added', async () => {
  const { sdk, calls } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier'], relationships: [] } } });
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  const tablesCreated = find(calls, 'createTable').map((c) => c.args[0].schemaName);
  assert.ok(!tablesCreated.includes('new_customer'), 'existing table not re-created');
  assert.ok(tablesCreated.includes('new_ticket'), 'missing table still created');
  // new_customer's columns already exist -> no createColumn for new_tier
  assert.ok(!find(calls, 'createColumn').some((c) => c.args[0] === 'new_customer'), 'existing columns not re-added');
});

test('idempotent: an existing relationship is skipped', async () => {
  // The table already has the spec's columns: a table that took a new column would first have its Date and Time behaviours read, which this double cannot answer.
  const { sdk, calls } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier'], relationships: [{ schemaName: 'new_customer_new_ticket', type: 'OneToMany', relatedEntity: 'new_ticket', relatedAttribute: 'new_customerid' }] } } });
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  assert.strictEqual(find(calls, 'createRelationship').length, 0, 'existing relationship not re-created');
});

// A run that seeds without the data-model phase never secured the spec's columns, so it reads, before the first row, whether each column
// the spec declares isSecured: true on a seeded table is secured now — and writes no row when one is not, or when the read cannot say.
function seedOnlySecured(answer) {
  const base = makeSpec();
  const spec = makeSpec({
    entities: [{ ...base.entities[0], columns: [...base.entities[0].columns, { schemaName: 'new_secret', displayName: 'Secret', type: 'Text', isSecured: true }] }, base.entities[1]],
    sampleData: { ...base.sampleData, new_customer: [{ new_name: 'Acme', new_tier: 'Pro', new_secret: 'x' }] },
  });
  const { sdk, calls } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier', 'new_secret'], relationships: [] } } });
  const reads = [];
  sdk.dataverse = { get: async (url) => { reads.push(url); return answer(url); } };
  return { spec, sdk, calls, reads };
}
const IS_SECURED = /\/EntityDefinitions\(LogicalName='new_customer'\)\/Attributes\?\$select=LogicalName,IsSecured$/;

test('seed only: a declared secured column that is not secured stops the run before any sample record is written', async () => {
  const run = seedOnlySecured(() => ({ status: 200, body: { value: [{ LogicalName: 'new_name', IsSecured: false }, { LogicalName: 'new_secret', IsSecured: false }] } }));
  await assert.rejects(runSdkBuild(run.spec, { sdk: run.sdk, apply: true, sampleData: true, phases: ['sample-data'] }),
    (e) => e.code === 'COLUMN_NOT_SECURED' && /new_customer\.new_secret/.test(e.message) && e.phase === 'sample-data');
  assert.strictEqual(find(run.calls, 'seedRecordGraph').length, 0, 'no record written');
  assert.strictEqual(run.reads.filter((u) => IS_SECURED.test(u)).length, 1, 'one read of the seeded table');
});

test('seed only: an unreadable security state stops the run before any sample record is written', async () => {
  const run = seedOnlySecured(() => ({ status: 503, body: {} }));
  await assert.rejects(runSdkBuild(run.spec, { sdk: run.sdk, apply: true, sampleData: true, phases: ['sample-data'] }), (e) => e.code === 'COLUMN_SECURITY_UNREAD');
  assert.strictEqual(find(run.calls, 'seedRecordGraph').length, 0);
});

test('seed only: a secured column seeds as before; a spec that secures no column reads nothing new', async () => {
  const secured = seedOnlySecured(() => ({ status: 200, body: { value: [{ LogicalName: 'new_secret', IsSecured: true }] } }));
  await runSdkBuild(secured.spec, { sdk: secured.sdk, apply: true, sampleData: true, phases: ['sample-data'] });
  assert.ok(find(secured.calls, 'seedRecordGraph').length > 0, 'records seeded');
  const { sdk, calls } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier'], relationships: [] } } });
  const reads = [];
  sdk.dataverse = { get: async (url) => { reads.push(url); return { status: 404, body: {} }; } };
  await runSdkBuild(makeSpec(), { sdk, apply: true, sampleData: true, phases: ['sample-data'] });
  assert.ok(find(calls, 'seedRecordGraph').length > 0);
  assert.deepStrictEqual(reads.filter((u) => /IsSecured/.test(u)), []);
});

// Field security profiles through the build: created through the create port in the data-model phase, after the columns are secured and
// before any sample row; given to the users and teams the spec names in the security phase, only once the profile is proven as declared.
const FSP_ID = '11111111-1111-4111-8111-111111111111';
const FSP_USER = '33333333-3333-4333-8333-333333333333';
const FSP_TEAM = '44444444-4444-4444-8444-444444444444';
function fieldSecuritySpec(assignTo = { users: [FSP_USER], teams: [FSP_TEAM] }) {
  const base = makeSpec();
  return makeSpec({
    entities: [{ ...base.entities[0], columns: [...base.entities[0].columns, { schemaName: 'new_secret', displayName: 'Secret', type: 'Text', isSecured: true }] }, base.entities[1]],
    sampleData: { ...base.sampleData, new_customer: [{ new_name: 'Acme', new_tier: 'Pro', new_secret: 'x' }] },
    fieldSecurityProfiles: [{ key: 'hr', name: 'HR', permissions: [{ table: 'new_customer', column: 'new_secret', read: true }], ...(assignTo ? { assignTo } : {}) }],
  });
}
// `found`: the profile exists (the name finds FSP_ID); `held` lists the permissions the server holds for it (default: as declared);
// `pushed`: the SDK push's answer; `head`: the status of the profile read.
function fieldSecurityRun({ found = false, held, pushed = { saved: true }, head = 200, port = true } = {}) {
  const { sdk, calls } = mockSdk();
  const find = sdk.findArtifact;
  const create = sdk.createArtifact;
  const push = sdk.pushArtifact;
  sdk.findArtifact = async (kind, q) => (kind === 'fieldSecurityProfile' ? (calls.push({ name: 'findProfile', args: [q] }), found ? FSP_ID : null) : find(kind, q));
  sdk.createArtifact = (kind, a) => (kind === 'fieldSecurityProfile' ? (calls.push({ name: 'createProfile', args: [a] }), a) : create(kind, a));
  sdk.pushArtifact = async (kind, id, ...rest) => (kind === 'fieldSecurityProfile' ? (calls.push({ name: 'pushProfile', args: [id] }), pushed) : push(kind, id, ...rest));
  const rows = held || [{ fieldpermissionid: '22222220-2222-4222-8222-222222222222', entityname: 'new_customer', attributelogicalname: 'new_secret', canread: 4, cancreate: 0, canupdate: 0, canreadunmasked: 0 }];
  sdk.dataverse = {
    get: async (url) => {
      calls.push({ name: 'dataverse.get', args: [url] });
      if (url.startsWith(`/fieldsecurityprofiles(${FSP_ID})?`)) return { status: head, body: head === 200 ? { name: 'HR', description: null } : {} };
      if (url.startsWith('/fieldpermissions?')) return { status: 200, body: { value: rows } };
      if (/\/(systemuserprofiles_association|teamprofiles_association)\?/.test(url)) return { status: 200, body: { value: [] } };
      return { status: 404, body: {} };
    },
  };
  const creates = {
    runs: [],
    run: async (desc, fn) => {
      creates.runs.push(desc);
      const childIds = Object.fromEntries(desc.childKeys.map((k, i) => [k, `2222222${i}-2222-4222-8222-222222222222`]));
      await fn({ id: FSP_ID, childIds });
      return { outcome: 'created', id: FSP_ID, childIds };
    },
  };
  const events = [];
  const go = (spec, opts) => runSdkBuild(spec, { sdk, apply: true, ...(port ? { creates } : {}), emit: (e) => events.push(e), ...opts });
  return { sdk, calls, creates, events, go };
}
const DATA_STAGE = ['solution', 'data-model', 'sample-data'];

test('field security: the plan names who each profile is given to, says when no one is named, and adds nothing for a spec without one', () => {
  const labels = planFor(fieldSecuritySpec(), {}).map((i) => `${i.phase}: ${i.label}`);
  assert.ok(labels.includes(`data-model: field security profile "HR" (1 permission; to be given to user ${FSP_USER}, team ${FSP_TEAM})`), labels.join('\n'));
  assert.ok(labels.includes(`security: give field security profile "HR" to user ${FSP_USER}, team ${FSP_TEAM}`));
  const seeded = planFor(fieldSecuritySpec(), { sampleData: true }).map((i) => `${i.phase}: ${i.label}`);
  const firstSeed = seeded.findIndex((l) => /^sample-data:/.test(l));
  assert.ok(firstSeed > 0 && seeded.indexOf(`data-model: field security profile "HR" (1 permission; to be given to user ${FSP_USER}, team ${FSP_TEAM})`) < firstSeed, seeded.join('\n'));
  const none = planFor(fieldSecuritySpec(null), {}).map((i) => i.label);
  assert.ok(none.includes('field security profile "HR" (1 permission; no assignment requested)'));
  assert.ok(!none.some((l) => /^give field security profile/.test(l)));
  // A data-only run plans the assignment as deferred work, not as security it will do.
  const data = planFor(fieldSecuritySpec(), { phases: DATA_STAGE, sampleData: true }).map((i) => `${i.phase}: ${i.label}`);
  assert.ok(data.includes(`data-model: give field security profile "HR" to user ${FSP_USER}, team ${FSP_TEAM} (deferred: this run does not include the security phase)`), data.join('\n'));
  assert.ok(!data.some((l) => /^security:/.test(l)));
  // A table that declares a flag has exactly one step, run or skipped.
  const flagged = makeSpec();
  flagged.entities[1] = { ...flagged.entities[1], duplicateDetectionEnabled: true };
  assert.deepStrictEqual(planFor(flagged, {}).filter((i) => /^table flags /.test(i.label)).map((i) => i.label), ['table flags new_ticket']);
  // An existing spec plans exactly what it did.
  assert.deepStrictEqual(planFor(makeSpec(), {}).filter((i) => /field security|table flags/.test(i.label)), []);
});

test('field security: a full build creates the profile through the create port before any sample row, adds it to the solution, then gives it to the named users and teams', async () => {
  const run = fieldSecurityRun();
  const r = await run.go(fieldSecuritySpec(), { sampleData: true });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(run.creates.runs, [{ kind: 'fieldSecurityProfile', key: 'hr', identity: { name: 'HR' }, childKeys: ['new_customer.new_secret'] }]);
  const names = run.calls.map((c) => c.name);
  assert.ok(names.indexOf('createProfile') >= 0 && names.indexOf('createProfile') < names.indexOf('seedRecordGraph'), 'the profile exists before the first sample row');
  assert.deepStrictEqual(find(run.calls, 'addSolutionComponent').filter((c) => c.args[0].componentType === 70).map((c) => c.args[0]), [{ componentId: FSP_ID, componentType: 70, solutionUniqueName: 'ContosoSD' }]);
  assert.deepStrictEqual(find(run.calls, 'associateRecords').map((c) => [c.args[0], c.args[1], c.args[2].targetEntity, c.args[2].targetId]), [
    ['fieldsecurityprofile', FSP_ID, 'systemuser', FSP_USER], ['fieldsecurityprofile', FSP_ID, 'team', FSP_TEAM],
  ]);
  assert.deepStrictEqual(r.created.fieldSecurityProfiles, { hr: { id: FSP_ID, origin: 'created' } });
  assert.ok(run.events.some((e) => e.status === 'ok' && e.label === `give field security profile "HR" to user ${FSP_USER}, team ${FSP_TEAM}`));
  const total = run.events[0].total;
  assert.ok(run.events.every((e) => e.n <= total), 'the field security steps are in the plan the progress counts');
});

test('field security: a data-only run creates the profile and reports its assignment deferred, not done', async () => {
  const run = fieldSecurityRun();
  const r = await run.go(fieldSecuritySpec(), { phases: DATA_STAGE });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(run.creates.runs.length, 1);
  assert.deepStrictEqual(find(run.calls, 'associateRecords'), []);
  assert.deepStrictEqual(r.skipped.fieldSecurityAssignments, [{ profile: 'hr', principals: [`user ${FSP_USER}`, `team ${FSP_TEAM}`], deferredTo: 'security' }]);
  assert.ok(run.events.some((e) => e.status === 'skip' && /\(deferred: this run does not include the security phase\)$/.test(e.label)));
});

test('field security: a security-only run gives a profile the environment holds as declared, and refuses one it does not', async () => {
  const held = fieldSecurityRun({ found: true });
  const r = await held.go(fieldSecuritySpec(), { phases: ['security'] });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(held.creates.runs, [], 'nothing is created in the security phase');
  assert.strictEqual(find(held.calls, 'associateRecords').length, 2);
  const missing = fieldSecurityRun({ found: false });
  await assert.rejects(missing.go(fieldSecuritySpec(), { phases: ['security'] }), (e) => e.code === 'FIELD_SECURITY_PROFILE_UNRESOLVED' && e.phase === 'security' && /run the data-model phase first/.test(e.message));
  assert.deepStrictEqual(find(missing.calls, 'associateRecords'), []);
  const differs = fieldSecurityRun({ found: true, held: [{ fieldpermissionid: '22222220-2222-4222-8222-222222222222', entityname: 'new_customer', attributelogicalname: 'new_secret', canread: 4, cancreate: 0, canupdate: 4, canreadunmasked: 0 }] });
  await assert.rejects(differs.go(fieldSecuritySpec(), { phases: ['security'] }), (e) => e.code === 'FIELD_SECURITY_PROFILE_DIFFERS');
  assert.deepStrictEqual(find(differs.calls, 'associateRecords'), []);
});

test('field security: a created profile whose content is not proven stops the build before any sample row and is given to no one', async () => {
  const run = fieldSecurityRun({ pushed: { saved: true, warnings: ['the answer did not echo every permission'] }, head: 503 });
  await assert.rejects(run.go(fieldSecuritySpec(), { sampleData: true }), (e) => e.code === 'FIELD_SECURITY_PROFILE_UNREAD' && e.phase === 'data-model');
  assert.deepStrictEqual(find(run.calls, 'seedRecordGraph'), []);
  assert.deepStrictEqual(find(run.calls, 'associateRecords'), []);
  // A build with no create port creates nothing.
  const noPort = fieldSecurityRun({ port: false });
  await assert.rejects(noPort.go(fieldSecuritySpec(), { phases: DATA_STAGE }), (e) => e.code === 'FIELD_SECURITY_PROFILE_UNKNOWN');
  assert.deepStrictEqual(find(noPort.calls, 'createProfile'), []);
});

test('field security: through the pass-through create port the profile carries the ids the port minted, and a lost create answer halts the build', async () => {
  const { createPassthroughCreates } = require('../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
  const MINTED = '55555555-5555-4555-8555-555555555555';
  const ids = [MINTED, '66666666-6666-4666-8666-666666666666'];
  const run = fieldSecurityRun({ port: false });
  const r = await run.go(fieldSecuritySpec(), { sampleData: true, creates: createPassthroughCreates({ newId: () => ids.shift() }) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  const [created] = find(run.calls, 'createProfile').map((c) => c.args[0]);
  assert.deepStrictEqual([created.id, created.permissions.map((p) => p.id)], [MINTED, ['66666666-6666-4666-8666-666666666666']]);
  assert.deepStrictEqual(r.created.fieldSecurityProfiles, { hr: { id: MINTED, origin: 'created' } });
  assert.deepStrictEqual(find(run.calls, 'associateRecords').map((c) => c.args[1]), [MINTED, MINTED]);
  // The port neither swallows nor re-sends: a create whose answer was lost reaches the build's halt once, before any sample row.
  const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  const failing = fieldSecurityRun({ port: false });
  const push = failing.sdk.pushArtifact;
  failing.sdk.pushArtifact = async (kind, ...rest) => (kind === 'fieldSecurityProfile' ? (failing.calls.push({ name: 'pushProfile', args: rest }), Promise.reject(lost)) : push(kind, ...rest));
  await assert.rejects(failing.go(fieldSecuritySpec(), { sampleData: true, creates: createPassthroughCreates() }), (e) => e.phase === 'data-model');
  assert.strictEqual(find(failing.calls, 'createProfile').length, 1);
  assert.deepStrictEqual(find(failing.calls, 'seedRecordGraph'), []);
  assert.deepStrictEqual(find(failing.calls, 'associateRecords'), []);
});

test('existing-table entity-set name comes from findTables (sample-data binding works)', async () => {
  const { sdk, calls } = mockSdk({ existingTables: { new_customer: { entitySetName: 'new_customerset', columns: ['new_name', 'new_tier'], relationships: [] } } });
  await runSdkBuild(makeSpec(), { sdk, apply: true, sampleData: true });
  const call = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_ticket');
  assert.strictEqual(await call.args[1].entitySetFor('new_customer'), 'new_customerset', 'existing-table entity-set resolved for the SDK bind');
});

test('artifacts added to the solution by component type (view 26 / chart 59 / form 60 / generated app-icon WR 61 / sitemap 62 / app 80)', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  const types = find(calls, 'addSolutionComponent').map((c) => c.args[0].componentType).sort((a, b) => a - b);
  // 61 = the generated default app-icon web resource; 62 = the app's sitemap (added explicitly so
  // export from the app's own solution is complete).
  assert.deepStrictEqual(types, [26, 59, 60, 61, 62, 80]);
});

test('app icon: a default SVG icon is generated in-solution and set as the app tile icon', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'web-resources', 'app-shell'] });
  // The generated icon web resource is created (name <appUniqueName>_icon, type svg) ...
  const wr = find(calls, 'createWebResource').find((c) => /_icon$/.test(c.args[0].name));
  assert.ok(wr, 'a default app-icon web resource is created');
  assert.strictEqual(wr.args[0].type, 'svg');
  // ... and the app is created carrying that icon's id as iconWebResourceId.
  const appCreate = find(calls, 'createArtifact').find((c) => c.args[0] === 'app');
  assert.ok(appCreate.args[1].iconWebResourceId, 'app def carries an iconWebResourceId');
});

test('app icon: an explicit spec.app.icon (declared web resource) is used instead of generating one', async () => {
  const spec = makeSpec({
    app: { name: 'Support Desk', description: 'Tickets', icon: 'new_appicon' },
    webResources: [{ name: 'new_appicon', type: 'png', contentBase64: 'AAAA' }],
  });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'web-resources', 'app-shell'] });
  // No generated <appUniqueName>_icon web resource is created (the author's icon is reused).
  assert.ok(!find(calls, 'createWebResource').some((c) => /_icon$/.test(c.args[0].name)), 'no generated icon when app.icon is set');
  const appCreate = find(calls, 'createArtifact').find((c) => c.args[0] === 'app');
  assert.ok(appCreate.args[1].iconWebResourceId, 'app def carries the explicit icon id');
});

test('app create: the def leaves `published` unset, so the SDK publishes the new app (a draft is invisible to the build\'s own probes)', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'web-resources', 'app-shell'] });
  const appCreate = find(calls, 'createArtifact').find((c) => c.args[0] === 'app');
  assert.ok(appCreate, 'the app is created');
  assert.ok(!('published' in appCreate.args[1]), `published must stay unset; def keys: ${Object.keys(appCreate.args[1]).join(', ')}`);
});

test('sitemap: the app sitemap is added to the solution (componenttype 62)', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'app-shell'] });
  assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 62 && c.args[0].componentId === 'sm-1'), 'sitemap added to solution as component 62');
});

test('sitemap: an existing (edit) app also gets its sitemap added to the solution', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true }); // findArtifact('app') -> existing
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'app-shell'] });
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'app'), 'no duplicate app created on the edit path');
  assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 62 && c.args[0].componentId === 'sm-1'), 'sitemap added to solution on the edit path too');
});

// #583: the routing description (`app.aiDescription` → appmodule.aiappdescription). Written at create;
// on an existing app only when the spec sets one that differs from the FETCHED artifact; never blanked
// and never written when the spec omits it (the platform can author this text itself).
const ROUTING = 'Dispatch work: assigning and rescheduling tickets. Prefer My Work for your own assigned items.';
const appShellPhases = ['solution', 'data-model', 'app-shell'];
const appCalls = (calls, name, pred = () => true) => find(calls, name).filter((c) => c.args[0] === 'app' && pred(c));

// AB#6726727: an existing app's sitemap is written ONTO its live nodes. Handing the SDK appDef's bag-less
// tree rebuilt every live node from scratch (new ids, designer defaults for a NEW node), which is how an
// unrelated edit turned a designer-made dashboard entry into a placeholder-icon one.
const LIVE_SITEMAP = () => ({
  areas: [{ id: 'area_live', title: 'Main', bag: { a: [['Id', 'area_live'], ['ResourceId', 'Contoso.Area']], c: [{ i: 0, node: { n: 'Titles', a: [], c: [{ n: 'Title', a: [['LCID', '1033'], ['Title', 'Main']], c: [] }] } }] },
    groups: [{ id: 'grp_live', title: 'Records', bag: { a: [['Id', 'grp_live'], ['IsProfile', 'false']], c: [{ i: 0, node: { n: 'Titles', a: [], c: [{ n: 'Title', a: [['LCID', '1033'], ['Title', 'Records']], c: [] }] } }] },
      subAreas: [{ id: 'cust_live', type: 'Entity', entity: 'new_customer', title: 'Our customers',
        bag: { a: [['Id', 'cust_live'], ['Entity', 'new_customer'], ['Client', 'All,Web'], ['AvailableOffline', 'false']], c: [{ i: 0, node: { n: 'Titles', a: [], c: [{ n: 'Title', a: [['LCID', '1033'], ['Title', 'Our customers']], c: [] }] } }] } }] }] }],
});
const siteMapWrite = (calls) => appCalls(calls, 'updateElement', (c) => c.args[2] === '/siteMap')[0];

test('app-shell: an existing app\u2019s sitemap is written onto its live nodes, not in place of them', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: LIVE_SITEMAP() });
  const warnings = [];
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  const written = siteMapWrite(calls).args[3];
  const [area] = written.areas;
  const [group] = area.groups;
  const [sub] = group.subAreas;
  assert.deepStrictEqual([area.id, group.id, sub.id], ['area_live', 'grp_live', 'cust_live'], 'live ids kept');
  assert.deepStrictEqual(sub.bag, LIVE_SITEMAP().areas[0].groups[0].subAreas[0].bag, 'everything the spec cannot describe rides along');
  assert.deepStrictEqual(area.bag, LIVE_SITEMAP().areas[0].bag);
  assert.strictEqual(sub.title, 'Customers', 'the spec still sets what it describes');
  // With no baseline the spec wins — and the build says so instead of doing it silently.
  assert.ok(warnings.some((w) => /nav entry "Our customers": title changes from 'Our customers' to the spec's 'Customers'/.test(w)), JSON.stringify(warnings));
});

test('app-shell: with a baseline, a nav title renamed in the designer since is kept, and reported', async () => {
  // The baseline (last applied / downloaded) said 'Customers'; the spec still does; the designer has
  // since renamed the entry to 'Our customers'. The spec is stale for that field, not asking for a change.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: LIVE_SITEMAP() });
  const warnings = [];
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases, baselineSpec: makeSpec(), warn: (m) => warnings.push(m) });
  assert.strictEqual(siteMapWrite(calls).args[3].areas[0].groups[0].subAreas[0].title, 'Our customers');
  assert.ok(warnings.some((w) => /kept the environment's title 'Our customers'/.test(w)), JSON.stringify(warnings));
  // A title the SPEC changed since the baseline is applied, without a word.
  const { sdk: sdk2, calls: calls2 } = mockSdk({ artifactsExist: true, existingSitemap: LIVE_SITEMAP() });
  const edited = makeSpec();
  edited.appShell.areas[0].groups[0].subAreas[0].title = 'Clients';
  const quiet = [];
  await runSdkBuild(edited, { sdk: sdk2, apply: true, phases: appShellPhases, baselineSpec: makeSpec(), warn: (m) => quiet.push(m) });
  assert.strictEqual(siteMapWrite(calls2).args[3].areas[0].groups[0].subAreas[0].title, 'Clients');
  assert.ok(!quiet.some((w) => /nav entry/.test(w)), JSON.stringify(quiet));
});

test('app-shell: a dashboard entry is written with the designer\u2019s launcher Url', () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets' }] }];
  spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: 'Ops', title: 'Operations' });
  const sub = appDef(spec, { dashboards: { Ops: 'dash-1' } }).siteMap.areas[0].groups[0].subAreas[1];
  assert.deepStrictEqual(sub, { id: 'sub_0_0_1', title: 'Operations', type: 'DashBoard', dashboardId: 'dash-1', dashboardUrl: '/workplace/home_dashboards.aspx' });
});

test('#583 appDef carries app.aiDescription only when the spec sets one', () => {
  const built = { forms: {}, views: {}, charts: {}, dashboards: {} };
  assert.ok(!('aiDescription' in appDef(makeSpec(), built)));
  assert.strictEqual(appDef(makeSpec({ app: { name: 'Support Desk', aiDescription: ROUTING } }), built).aiDescription, ROUTING);
});

test('#583 a new app is created with its routing description', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases });
  assert.strictEqual(appCalls(calls, 'createArtifact')[0].args[1].aiDescription, ROUTING);
});

test('#583 an existing app without one gets it added, on the same push as its sitemap', async () => {
  // The mock's updateElement THROWS PATH_NOT_FOUND for an absent `/aiDescription`, as the real SDK does,
  // so this also proves the key is added rather than "updated" onto a path that is not there.
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases });
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/aiDescription').length, 0);
  const added = appCalls(calls, 'addElement', (c) => c.args[2] === '');
  assert.deepStrictEqual(added.map((c) => c.args[3]), [{ aiDescription: ROUTING }], 'added at the artifact root');
  // One push: the sitemap rewrite carries the new field. A second push from the same fetch would race
  // the first on the row's If-Match.
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1);
  const addAt = calls.indexOf(added[0]);
  assert.ok(addAt < calls.indexOf(appCalls(calls, 'pushArtifact')[0]), 'added before the push that writes it');
  assert.ok(calls.indexOf(appCalls(calls, 'fetchArtifact')[0]) < calls.indexOf(appCalls(calls, 'getArtifact')[0]), 'compared against the FETCHED artifact');
});

test('#583 an existing app with a different routing description is updated in place', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppAiDescription: 'Old routing text.' });
  await runSdkBuild(makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/aiDescription').map((c) => c.args[3]), [ROUTING]);
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 0);
});

test('#583 an existing app whose routing description already matches is left alone', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppAiDescription: ROUTING });
  await runSdkBuild(makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases });
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/aiDescription').length, 0);
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 0);
});

test('#583 a spec with no routing description never reads or writes one', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppAiDescription: 'Written by the platform.' });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases });
  // Two reads, both of the fetched copy: the live sitemap the rewrite re-attaches to (AB#6726727) and the header text the run
  // compares with the spec's (name, description). The routing description is never looked at: applyAppAiDescription returns before
  // reading when the spec sets none.
  assert.strictEqual(appCalls(calls, 'getArtifact').length, 2, 'read for the sitemap and for the header text');
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/aiDescription').length, 0);
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 0);
});

// The app's NAME and DESCRIPTION were set when the app was created and never touched again: a rebuild with an edited
// description reported the app step as done and left the old text (the same in 2.13.0). The SDK's header push carries `name`,
// `description` and the routing description — whichever of them the artifact holds differently from the row (pinned against the
// real bundle in app-header-text-real-bundle.test.js) — so the build edits the FETCHED artifact, as it does for the routing
// description, and the change rides the push that already writes the app. Like a view's or a chart's description, only a
// non-blank text is written and only when it differs: a spec that leaves the description out, or carries the "" a download writes,
// never blanks one a maker typed.
const DESCRIBED = 'Track tickets, orders and escalations in one place.';
const describedSpec = (app = {}) => makeSpec({ app: { name: 'Support Desk', description: DESCRIBED, ...app } });
const headerEdits = (calls) => appCalls(calls, 'updateElement', (c) => c.args[2] === '/name' || c.args[2] === '/description').map((c) => [c.args[2], c.args[3]]);

test('app header: a rebuild applies an edited description to the existing app, on the push that already writes its sitemap', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true }); // deployed: 'Tickets'
  await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED]], 'the description is edited, and nothing else of the header');
  const pushes = appCalls(calls, 'pushArtifact');
  assert.strictEqual(pushes.length, 1, 'one push carries the sitemap and the description (a second from the same fetch would race the first on its If-Match)');
  const edit = appCalls(calls, 'updateElement', (c) => c.args[2] === '/description')[0];
  assert.ok(calls.indexOf(appCalls(calls, 'fetchArtifact')[0]) < calls.indexOf(edit) && calls.indexOf(edit) < calls.indexOf(pushes[0]), 'edited on the fetched copy, before the push');
  assert.strictEqual(appCalls(calls, 'publishArtifact').length, 1, 'and published, as the sitemap write is');
});

test('app header: with the pages phase the description rides the finalizer\u2019s push — app-shell pushes nothing', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(describedSpec(), { sdk, apply: true, phases: fullPhases, genpageCli: noPages });
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one app push in the whole run');
  const fetches = appCalls(calls, 'fetchArtifact');
  const pushes = appCalls(calls, 'pushArtifact');
  const edit = appCalls(calls, 'updateElement', (c) => c.args[2] === '/description')[0];
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/description').length, 1);
  assert.ok(calls.indexOf(fetches[1]) < calls.indexOf(edit) && calls.indexOf(edit) < calls.indexOf(pushes[0]), 'applied after the finalizer\u2019s fetch, before its push');
});

test('app header: a renamed app (its unique name pinned) gets its new display name — the unique name is its identity and never changes', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  const spec = makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: 'Tickets' } });
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(headerEdits(calls), [['/name', 'Help Desk']]);
  assert.deepStrictEqual(find(calls, 'findArtifact').filter((c) => c.args[0] === 'app').map((c) => c.args[1]), [{ uniqueName: 'new_supportdesk' }], 'found by its unique name, not by the display name');
  assert.ok(!appCalls(calls, 'updateElement').some((c) => /uniqueName/i.test(String(c.args[2]))), 'no write ever touches the unique name');
  assert.ok(!appCalls(calls, 'createArtifact').length, 'renamed, not recreated');
});

test('app header: the name and the description are edited together, and with the routing description on one push', async () => {
  const spec = makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: DESCRIBED, aiDescription: ROUTING } });
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(headerEdits(calls), [['/name', 'Help Desk'], ['/description', DESCRIBED]]);
  assert.deepStrictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').map((c) => c.args[3]), [{ aiDescription: ROUTING }]);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one push for the whole header');
});

test('app header: when only the routing description keeps the sitemap write off the app, the description rides that push', async () => {
  // A page subarea defers the existing app's sitemap write to the pages finalizer, which an app-shell-only build does not run: the
  // routing description gets a push of its own, and a changed description is written with it, not by a second one.
  const spec = describedSpec({ aiDescription: ROUTING });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED]]);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1);
});

test('app header: nothing is written for a header that already matches, and a blank or absent description never blanks one', async () => {
  // Pins: the neighbours of the fix stay as they were.
  const same = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk: same.sdk, apply: true, phases: appShellPhases });
  assert.deepStrictEqual(headerEdits(same.calls), [], 'equal text is not rewritten');
  for (const [what, app] of [['an empty description (what a download writes)', { name: 'Support Desk', description: '' }], ['a blank one', { name: 'Support Desk', description: '   ' }], ['none', { name: 'Support Desk' }]]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppDescription: 'Typed in the maker.' });
    await runSdkBuild(makeSpec({ app }), { sdk, apply: true, phases: appShellPhases });
    assert.deepStrictEqual(headerEdits(calls), [], `${what} leaves the deployed description alone`);
    assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, `${what}: the sitemap push is as before`);
  }
});

test('app header: a NEW app is created with its name and description as before, and edits nothing', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases });
  const def = appCalls(calls, 'createArtifact')[0].args[1];
  assert.strictEqual(def.name, 'Support Desk');
  assert.strictEqual(def.description, DESCRIBED);
  assert.deepStrictEqual(headerEdits(calls), []);
});

// A never-published app takes no write to its header — name, description or routing description — until it is published, and the SDK
// THROWS APP_DRAFT_HEADER_NOT_WRITABLE before it writes anything (its message: "Nothing was modified by this call"); it writes the header
// only when the artifact holds one that differs from the row's, so a push whose header matches goes through. The routing description is
// an explicit request the build cannot honour, so it halts, as it always did. The app's name and description are different: a rebuild
// applies them because it can, and a refusal of THEM alone must not stop the navigation and everything after it. The build says they
// were not applied, puts the fetched header back so the push no longer carries a header write, and goes on.
const NEVER_PUBLISHED = /the app was never published; publish it in Power Apps and re-run/;
const notAppliedWarnings = (warnings) => warnings.filter((w) => NEVER_PUBLISHED.test(w));

test('app header: a text edit on a never-published app is NOT applied — the build warns, puts the fetched header back, and carries on with the navigation', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true }); // deployed: 'Tickets'
  const warnings = [];
  const events = [];
  const result = await runSdkBuild(describedSpec(), { sdk, apply: true, publish: true, phases: [...appShellPhases, 'publish'], warn: (m) => warnings.push(m), emit: (e) => events.push(e) });
  assert.strictEqual(result.ok, true, 'the build succeeds');
  assert.strictEqual(notAppliedWarnings(warnings).length, 1, JSON.stringify(warnings));
  assert.match(notAppliedWarnings(warnings)[0], /^app "Support Desk": its description was not applied: the app was never published; publish it in Power Apps and re-run\./);
  // The edit was made, refused, and put back — the second push carries no header write.
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED], ['/description', 'Tickets']]);
  const pushes = appCalls(calls, 'pushArtifact');
  assert.strictEqual(pushes.length, 2, 'the refused push, then the push that writes the navigation');
  const siteMapEdits = appCalls(calls, 'updateElement', (c) => c.args[2] === '/siteMap');
  assert.strictEqual(siteMapEdits.length, 1, 'the sitemap rewrite is made once and rides the second push');
  assert.ok(calls.indexOf(siteMapEdits[0]) < calls.indexOf(pushes[0]), 'made before the first push');
  const held = await sdk.getArtifact('app', pushes[0].args[1]);
  assert.strictEqual(held.description, 'Tickets', 'the artifact holds the deployed header again');
  assert.ok(appCalls(calls, 'publishArtifact').length >= 1, 'the app is published');
  assert.ok(calls.indexOf(appCalls(calls, 'publishArtifact')[0]) > calls.indexOf(pushes[1]), 'after the push that saved');
  assert.ok(!events.some((e) => e.status === 'error'), JSON.stringify(events.filter((e) => e.status === 'error')));
  assert.ok(events.some((e) => e.phase === 'app-shell' && e.status === 'ok'), 'the app step is reported as done');
  assert.ok(events.some((e) => e.phase === 'publish'), 'and the phases after it still run');
});

test('app header: with the pages phase the same refusal is not applied and the finalizer goes on, then so does the pages phase', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true });
  const warnings = [];
  const events = [];
  const result = await runSdkBuild(describedSpec(), { sdk, apply: true, phases: fullPhases, genpageCli: noPages, warn: (m) => warnings.push(m), emit: (e) => events.push(e) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(notAppliedWarnings(warnings).length, 1, JSON.stringify(warnings));
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 2, 'the finalizer\u2019s refused push and its second');
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED], ['/description', 'Tickets']]);
  assert.ok(events.some((e) => e.phase === 'pages' && e.status === 'ok' && /finalize sitemap/.test(e.label)), 'the finalizer step is reported as done');
  assert.ok(!events.some((e) => e.status === 'error'), JSON.stringify(events.filter((e) => e.status === 'error')));
  assert.strictEqual(appCalls(calls, 'publishArtifact').length, 1, 'and the app is published once');
});

test('app header: a rename and a description edit that are both refused are both put back, and the warning names both', async () => {
  const spec = makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: DESCRIBED } });
  const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), [['/name', 'Help Desk'], ['/description', DESCRIBED], ['/name', 'Support Desk'], ['/description', 'Tickets']]);
  assert.strictEqual(notAppliedWarnings(warnings).length, 1);
  assert.match(notAppliedWarnings(warnings)[0], /^app "Help Desk": its name and description were not applied: the app was never published; publish it in Power Apps and re-run\./);
  const held = await sdk.getArtifact('app', appCalls(calls, 'pushArtifact')[0].args[1]);
  assert.deepStrictEqual([held.name, held.description], ['Support Desk', 'Tickets']);
});

test('app header: a never-published app that takes a rebuild with no text edit builds exactly as before — one push, no warning', async () => {
  // Pins the neighbour: the refusal is met only by an EDIT of the header.
  const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true });
  const warnings = [];
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), []);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1);
  assert.deepStrictEqual(warnings.filter((w) => /^app "/.test(w)), [], 'nothing is said about the app');
});

test('app header: the routing description on a never-published app still halts with the precise refusal — whether or not the text changed too', async () => {
  // An explicit request the build cannot honour is never skipped, and a push carrying it is not retried without it.
  for (const [what, spec] of [['the routing description alone', routingSpec()], ['with a text edit beside it', makeSpec({ app: { name: 'Support Desk', description: DESCRIBED, aiDescription: ROUTING } })]]) {
    for (const phases of [appShellPhases, fullPhases]) {
      const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true });
      const warnings = [];
      await assert.rejects(runSdkBuild(spec, { sdk, apply: true, phases, genpageCli: noPages, warn: (m) => warnings.push(m) }), (e) => {
        assert.strictEqual(e.code, 'app-header-unpublished', `${what}, ${phases.join(',')}: ${e.message}`);
        assert.match(e.message, /name, description or routing description/);
        return true;
      });
      assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, `${what}: the refused push is the only one`);
      assert.deepStrictEqual(headerEdits(calls).filter(([, value]) => value === 'Tickets'), [], `${what}: no header is put back`);
      assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, `${what}: the copy is reset`);
      assert.deepStrictEqual(notAppliedWarnings(warnings), [], `${what}: no \u201cnot applied\u201d is claimed over a halt`);
    }
  }
});

test('app header: when the never-published app refuses even the push with the header put back, the build halts with the precise refusal', async () => {
  // The recovery is one retry, on the SDK's own promise that the refused call wrote nothing; a second refusal is not looped on.
  const { sdk, calls } = mockSdk({ artifactsExist: true, appPushThrows: 'APP_DRAFT_HEADER_NOT_WRITABLE' });
  await assert.rejects(runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => {
    assert.strictEqual(e.code, 'app-header-unpublished', e.message);
    assert.match(e.message, /name, description or routing description/);
    return true;
  });
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 2, 'the refused push and one retry, never more');
  assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, 'the copy is reset before the halt');
});

test('app header: the refusal is recovered from whether the SDK throws it or returns it', async () => {
  // The vendored SDK throws; the older shape resolved `saved:false` (or `success:false`) with the same code. Both mean "nothing was written".
  for (const result of [{ saved: false }, { success: false }]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true });
    const push = sdk.pushArtifact;
    let refused = false;
    sdk.pushArtifact = async (t, id) => {
      if (t !== 'app' || refused) return push(t, id);
      refused = true;
      calls.push({ name: 'pushArtifact', args: [t, id] });
      return { type: t, id, ...result, error: Object.assign(new Error('The retrieval of version numbers failed.'), { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' }) };
    };
    const warnings = [];
    const built = await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
    assert.strictEqual(built.ok, true, JSON.stringify(result));
    assert.strictEqual(notAppliedWarnings(warnings).length, 1, JSON.stringify(result));
    assert.strictEqual(appCalls(calls, 'pushArtifact').length, 2, JSON.stringify(result));
  }
});

test('app header: a 412 on a push that carried a text edit is a concurrent edit — never skipped, never retried, and the copy is kept', async () => {
  for (const phases of [appShellPhases, fullPhases]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: HEADER_412 });
    const warnings = [];
    await assert.rejects(runSdkBuild(describedSpec(), { sdk, apply: true, phases, genpageCli: noPages, warn: (m) => warnings.push(m) }), (e) => {
      assert.strictEqual(e.code, 'version-conflict', `${phases.join(',')}: ${e.message}`);
      return true;
    });
    assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one attempt');
    assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED]], 'the edit is not put back');
    assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 0, 'the copy is kept as the fence');
    assert.deepStrictEqual(notAppliedWarnings(warnings), []);
  }
});

test('app header: a push that fails for any other reason propagates unchanged and is not retried, a text edit or not', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, appPushThrows: 'SITEMAP_TARGET_NOT_FOUND' });
  await assert.rejects(runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'SITEMAP_TARGET_NOT_FOUND');
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1);
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED]]);
});

test('app header: if the fetched header cannot be put back the build halts rather than push an edit it could not take out', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, draftHeader: true });
  const update = sdk.updateElement;
  sdk.updateElement = async (t, id, ptr, patch) => {
    if (t === 'app' && ptr === '/description' && patch === 'Tickets') { calls.push({ name: 'updateElement', args: [t, id, ptr, patch] }); throw new Error('workspace write failed'); }
    return update(t, id, ptr, patch);
  };
  await assert.rejects(runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'app-header-unpublished');
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'no second push of a copy still holding the edit');
});

// Both columns are localizable (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule), and whether
// a plain write of the base-language text keeps the translations beside it has not been measured against an environment. Until it has, a
// header text that is not plain — a localized one, held as one text per language — is never replaced by a
// scalar: its own edit is left unapplied, with a warning, and nothing else about the push changes. The text is taken off the copy right before
// the push (`removeElement`), so the SDK — which writes every text the copy holds when its own comparison read of the header fails — has none of it to write.
const localized = (english, french) => ({ '1033': english, '1036': french });
const headerRemovals = (calls) => appCalls(calls, 'removeElement', (c) => c.args[2] === '/name' || c.args[2] === '/description').map((c) => c.args[2]);
const beforeTheFirstPush = (calls, call) => calls.indexOf(call) < calls.indexOf(appCalls(calls, 'pushArtifact')[0]);

test('app header: a localized name and description are never replaced by a scalar — they are taken off the copy before the push, and the build says the edit was not applied', async () => {
  const name = localized('Support Desk', 'Bureau d\u2019assistance');
  const description = localized('Tickets', 'Billets');
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppName: name, existingAppDescription: description });
  const warnings = [];
  const result = await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(headerEdits(calls), [], 'no write to the header text at all');
  assert.deepStrictEqual(headerRemovals(calls), ['/name', '/description'], 'both texts are taken off the copy');
  assert.ok(appCalls(calls, 'removeElement').every((c) => beforeTheFirstPush(calls, c)), 'before the push that would otherwise offer them to the SDK');
  const held = await sdk.getArtifact('app', appCalls(calls, 'pushArtifact')[0].args[1]);
  assert.deepStrictEqual([held.name, held.description], [undefined, undefined], 'neither is on the copy any more, and neither was ever replaced by a scalar');
  const notApplied = warnings.filter((w) => /was not applied/.test(w));
  assert.strictEqual(notApplied.length, 1, JSON.stringify(warnings));
  assert.match(notApplied[0], /^app "Support Desk": its description was not applied: it is localized \(2 languages: 1033, 1036\)/);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'the sitemap push is as it always is');
});

test('app header: a localized name and a localized description the spec changes are each left as they are, and the build says so for each', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppName: localized('Support Desk', 'Bureau d\u2019assistance'), existingAppDescription: localized('Tickets', 'Billets') });
  const warnings = [];
  await runSdkBuild(makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: DESCRIBED } }), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), []);
  assert.strictEqual(warnings.filter((w) => /was not applied/.test(w)).length, 2, JSON.stringify(warnings));
  assert.ok(warnings.some((w) => /^app "Help Desk": its name was not applied: it is localized/.test(w)));
  assert.ok(warnings.some((w) => /^app "Help Desk": its description was not applied: it is localized/.test(w)));
  assert.deepStrictEqual(headerRemovals(calls), ['/name', '/description']);
});

// The SDK's header push writes only the texts that changed, and neither compares nor writes a text removed from the copy (pinned against the real bundle in
// app-header-text-real-bundle.test.js, which also shows what goes over the wire). So a text that is not plain is taken off the copy and holds back its OWN edit
// only: the plain text beside it, and a routing description, are applied as usual and written alone.
const NOT_APPLIED = /was not applied/;
const notAppliedOf = (warnings) => warnings.filter((w) => NOT_APPLIED.test(w));

test('app header: a plain-text name beside a localized description IS applied, on its own — only the localized description\u2019s edit is left, and it is taken off the copy', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppDescription: localized('Tickets', 'Billets') });
  const warnings = [];
  const result = await runSdkBuild(makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: DESCRIBED } }), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(headerEdits(calls), [['/name', 'Help Desk']], 'the plain name is written; the localized description is not');
  const notApplied = notAppliedOf(warnings);
  assert.strictEqual(notApplied.length, 1, JSON.stringify(warnings));
  assert.match(notApplied[0], /^app "Help Desk": its description was not applied: it is localized \(2 languages: 1033, 1036\)/);
  assert.deepStrictEqual(headerRemovals(calls), ['/description']);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one push carries the name and the navigation');
  const held = await sdk.getArtifact('app', appCalls(calls, 'pushArtifact')[0].args[1]);
  assert.deepStrictEqual([held.name, held.description], ['Help Desk', undefined], 'the copy that push carries holds the new name and none of the localized description');
});

test('app header: a localized name the spec leaves as it is, beside a description it changes — the description is applied, and the name is not mentioned', async () => {
  const name = localized('Support Desk', 'Bureau d\u2019assistance');
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppName: name });
  const warnings = [];
  await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), [['/description', DESCRIBED]]);
  assert.deepStrictEqual(notAppliedOf(warnings), []);
  assert.deepStrictEqual(headerRemovals(calls), ['/name']);
  const held = await sdk.getArtifact('app', appCalls(calls, 'pushArtifact')[0].args[1]);
  assert.deepStrictEqual([held.name, held.description], [undefined, DESCRIBED]);
});

test('app header: a header text of ANY shape that is not plain holds back its own edit only — the other text is applied', async () => {
  const unreadable = [['an array', ['Support Desk']], ['a number', 42], ['null', null], ['a localized text', localized('Support Desk', 'Bureau d\u2019assistance')]];
  for (const [what, shape] of unreadable) {
    // …in the name, beside a changed plain description: the description is written. The name's own edit is the spec's name, which an array, a number or a null does not hold — said once;
    // the localized text holds it (it is one of its entries), so it needs no word.
    const inName = mockSdk({ artifactsExist: true, existingAppName: shape });
    const nameWarnings = [];
    await runSdkBuild(describedSpec(), { sdk: inName.sdk, apply: true, phases: appShellPhases, warn: (m) => nameWarnings.push(m) });
    assert.deepStrictEqual(headerEdits(inName.calls), [['/description', DESCRIBED]], `${what} in the name`);
    assert.deepStrictEqual(headerRemovals(inName.calls), ['/name'], `${what} in the name`);
    const ownName = notAppliedOf(nameWarnings);
    assert.strictEqual(ownName.length, what === 'a localized text' ? 0 : 1, `${what} in the name: ${JSON.stringify(nameWarnings)}`);
    for (const w of ownName) assert.match(w, /^app "Support Desk": its name was not applied: the app's name could not be read as plain text \(it came back as /);
    // …and in the description, beside a changed plain name: the name is written, and the description's own edit is said once.
    const inDescription = mockSdk({ artifactsExist: true, existingAppDescription: shape });
    const descriptionWarnings = [];
    await runSdkBuild(makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: 'Tickets' } }), { sdk: inDescription.sdk, apply: true, phases: appShellPhases, warn: (m) => descriptionWarnings.push(m) });
    assert.deepStrictEqual(headerEdits(inDescription.calls), [['/name', 'Help Desk']], `${what} in the description`);
    assert.deepStrictEqual(headerRemovals(inDescription.calls), ['/description'], `${what} in the description`);
    assert.strictEqual(notAppliedOf(descriptionWarnings).filter((w) => /^app "Help Desk": its description was not applied: (it is localized|the app's description could not be read as plain text)/.test(w)).length, 1, `${what} in the description: ${JSON.stringify(descriptionWarnings)}`);
    assert.strictEqual(appCalls(inDescription.calls, 'pushArtifact').length, 1, `${what}: the navigation is still pushed`);
  }
});

test('app header: a routing description is applied beside a text that is not plain — written alone, nothing warned, and the text taken off the copy', async () => {
  // The SDK writes the routing description by itself when only it changed, so the localized name is neither in the request nor a reason to hold the routing description back.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppName: localized('Support Desk', 'Bureau d\u2019assistance') });
  const warnings = [];
  const result = await runSdkBuild(makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').map((c) => c.args[3]), [{ aiDescription: ROUTING }], 'added at the artifact root, as for a plain header');
  assert.deepStrictEqual(headerEdits(calls), []);
  assert.deepStrictEqual(headerRemovals(calls), ['/name']);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one push carries the routing description and the navigation');
  assert.deepStrictEqual(notAppliedOf(warnings), []);
  // …and a routing description the app already has, or none in the spec, writes nothing, as for a plain header.
  const quiet = [];
  for (const [app, over] of [[{ name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING }, { existingAppAiDescription: ROUTING }], [{ name: 'Support Desk', description: 'Tickets' }, {}]]) {
    const m = mockSdk({ artifactsExist: true, existingAppName: localized('Support Desk', 'Bureau d\u2019assistance'), ...over });
    await runSdkBuild(makeSpec({ app }), { sdk: m.sdk, apply: true, phases: appShellPhases, warn: (w) => quiet.push(w) });
    assert.strictEqual(appCalls(m.calls, 'updateElement', (c) => c.args[2] === '/aiDescription').length + appCalls(m.calls, 'addElement', (c) => c.args[2] === '').length, 0);
  }
  assert.deepStrictEqual(notAppliedOf(quiet), []);
});

test('app header: with the pages phase the finalizer applies the header the same way, and an app-shell-only run pushes a routing description beside a text that is not plain', async () => {
  const held = { existingAppDescription: localized('Tickets', 'Billets') };
  // The finalizer is the sole existing-app writer when the pages phase runs.
  const withPages = mockSdk({ artifactsExist: true, ...held });
  const warnings = [];
  await runSdkBuild(describedSpec({ aiDescription: ROUTING }), { sdk: withPages.sdk, apply: true, phases: fullPhases, genpageCli: noPages, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(withPages.calls), [], 'the localized description is not replaced');
  assert.deepStrictEqual(appCalls(withPages.calls, 'addElement', (c) => c.args[2] === '').map((c) => c.args[3]), [{ aiDescription: ROUTING }], 'but the routing description is applied');
  assert.deepStrictEqual(headerRemovals(withPages.calls), ['/description']);
  assert.strictEqual(appCalls(withPages.calls, 'pushArtifact').length, 1, 'the finalizer\u2019s sitemap push, as ever');
  assert.strictEqual(notAppliedOf(warnings).length, 1, JSON.stringify(warnings));
  assert.match(notAppliedOf(warnings)[0], /^app "Support Desk": its description was not applied: it is localized/);
  // Without the pages phase, a page subarea defers the sitemap write, so the routing description is the ONLY reason to push the app — and it is one, with the text taken off the copy.
  const spec = describedSpec({ aiDescription: ROUTING });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const alone = mockSdk({ artifactsExist: true, ...held });
  const aloneWarnings = [];
  await runSdkBuild(spec, { sdk: alone.sdk, apply: true, phases: appShellPhases, warn: (m) => aloneWarnings.push(m) });
  assert.strictEqual(appCalls(alone.calls, 'pushArtifact').length, 1, 'the routing description rides a push of its own, as it does for a plain header');
  assert.deepStrictEqual(headerEdits(alone.calls), []);
  assert.deepStrictEqual(headerRemovals(alone.calls), ['/description']);
  assert.strictEqual(notAppliedOf(aloneWarnings).length, 1, JSON.stringify(aloneWarnings));
});

test('app header: a text that is not plain is taken off the copy only when a push follows — a run that pushes nothing leaves the copy as the fetch read it', async () => {
  // The same shape, with a routing description the app already has: nothing is edited, so no push is made, and an edit left on the copy would be refused by the next run (refuseUnpushedAppCopy).
  const spec = describedSpec({ aiDescription: ROUTING });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppDescription: localized('Tickets', 'Billets'), existingAppAiDescription: ROUTING });
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases, warn: () => {} });
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 0, 'nothing to push');
  assert.deepStrictEqual(headerRemovals(calls), [], 'so nothing is taken off the copy');
  assert.deepStrictEqual(headerEdits(calls), []);
});

test('app header: a plain header is still edited whole — the guard changes nothing when no text is held', async () => {
  // The neighbour of the guard, pinned: a plain name and description take their edits together with the routing description, on one push.
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  const warnings = [];
  await runSdkBuild(makeSpec({ app: { name: 'Help Desk', uniqueName: 'new_supportdesk', description: DESCRIBED, aiDescription: ROUTING } }), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), [['/name', 'Help Desk'], ['/description', DESCRIBED]]);
  assert.deepStrictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').map((c) => c.args[3]), [{ aiDescription: ROUTING }]);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1);
  assert.deepStrictEqual(notAppliedOf(warnings), []);
});

test('app header: a header of an unknown shape is left as it is and reported, the same as a localized one', async () => {
  for (const [what, value] of [['an array', ['Tickets']], ['a number', 42], ['null', null]]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppDescription: value });
    const warnings = [];
    await runSdkBuild(describedSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
    assert.deepStrictEqual(headerEdits(calls), [], what);
    assert.strictEqual(warnings.filter((w) => /^app "Support Desk": its description was not applied: .* could not be read as plain text/.test(w)).length, 1, `${what}: ${JSON.stringify(warnings)}`);
  }
});

test('app header: a localized header the spec says nothing new about is left alone without a word', async () => {
  // The spec's name and description are the app's English texts, and a spec with no description says nothing: nothing to apply, nothing to warn.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingAppName: localized('Support Desk', 'Bureau d\u2019assistance'), existingAppDescription: localized('Tickets', 'Billets') });
  const warnings = [];
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  const quiet = mockSdk({ artifactsExist: true, existingAppDescription: localized('Tickets', 'Billets') });
  await runSdkBuild(makeSpec({ app: { name: 'Support Desk' } }), { sdk: quiet.sdk, apply: true, phases: appShellPhases, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(headerEdits(calls), []);
  assert.deepStrictEqual(headerEdits(quiet.calls), []);
  assert.deepStrictEqual(warnings.filter((w) => /^app "/.test(w)), []);
});

test('app header: the icon is set at create only — a spec icon the app does not have is reported as NOT applied, never silently dropped', async () => {
  // `webresourceid` is effectively write-once and the SDK's header push does not carry it, so a rebuild cannot change an app's
  // icon. When the spec NAMES an icon that is not the app's, the build says so instead of reporting the app step as done over it.
  const iconSpec = makeSpec({ app: { name: 'Support Desk', description: 'Tickets', icon: 'new_appicon' }, webResources: [{ name: 'new_appicon', type: 'png', contentBase64: 'AAAA' }] });
  const phases = ['solution', 'data-model', 'web-resources', 'app-shell'];
  const different = mockSdk({ artifactsExist: true, existingWebResource: true, existingAppIconId: 'wr-maker-chose-this' });
  const warnings = [];
  await runSdkBuild(iconSpec, { sdk: different.sdk, apply: true, phases, warn: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => /app "Support Desk": its icon was NOT changed — the spec's app\.icon \('new_appicon'\) is not the icon the app has\. An app's icon is set when the app is created and a rebuild does not replace it: change it in the app designer, or point app\.icon at the web resource the app already uses\./.test(w)), JSON.stringify(warnings));
  assert.deepStrictEqual(headerEdits(different.calls), [], 'and nothing is written for it');
  // The same icon: nothing to say.
  const same = mockSdk({ artifactsExist: true, existingWebResource: true, existingAppIconId: 'wr-existing' });
  const quiet = [];
  await runSdkBuild(iconSpec, { sdk: same.sdk, apply: true, phases, warn: (m) => quiet.push(m) });
  assert.ok(!quiet.some((w) => /icon/.test(w)), JSON.stringify(quiet));
  // A spec with no icon of its own gets the generated default at create and leaves a maker's choice alone afterwards: no read, no word.
  const generated = mockSdk({ artifactsExist: true, existingAppIconId: 'wr-maker-chose-this' });
  const silent = [];
  await runSdkBuild(makeSpec(), { sdk: generated.sdk, apply: true, phases: appShellPhases, warn: (m) => silent.push(m) });
  assert.ok(!silent.some((w) => /icon/.test(w)), JSON.stringify(silent));
  assert.ok(!find(generated.calls, 'queryRecords').some((c) => c.args[0] === 'appmodule' && (c.args[1].select || []).includes('webresourceid')), 'the deployed icon is not read when the spec names none');
  // A read that fails proves nothing: no warning, and the build goes on.
  const unreadable = mockSdk({ artifactsExist: true, existingWebResource: true });
  const failing = unreadable.sdk.queryRecords;
  unreadable.sdk.queryRecords = async (e, o) => { if (e === 'appmodule' && (o.select || []).includes('webresourceid')) throw new Error('read failed'); return failing(e, o); };
  const none = [];
  await runSdkBuild(iconSpec, { sdk: unreadable.sdk, apply: true, phases, warn: (m) => none.push(m) });
  assert.ok(!none.some((w) => /icon/.test(w)), JSON.stringify(none));
});

test('#583 when the sitemap write is deferred, the routing description is pushed on its own', async () => {
  // A page subarea defers the existing app's sitemap write to the pages finalizer, which does not run
  // in an app-shell-only build, so the routing description needs its own push or it never lands.
  const spec = makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases });
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/siteMap').length, 0, 'the sitemap write is deferred');
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 1);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 1, 'one push carries the routing description');
  assert.strictEqual(appCalls(calls, 'publishArtifact').length, 1);
});

// That push re-sends the workspace copy's sitemap, which is the live one only while the copy is clean: a
// plain fetch returns a copy holding an earlier run's unpushed sitemap rewrite unchanged, and pushing it
// replayed the rewrite — detaching live pages with no gate. A dirty copy is refused before anything is
// applied; a spec with no routing description never looks.
test('#583 the deferred routing-description push refuses a copy holding an earlier run\u2019s unpushed edits', async () => {
  const spec = makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const { sdk, calls } = mockSdk({ artifactsExist: true, dirtyApp: true });
  await assert.rejects(runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases }), (e) => {
    assert.strictEqual(e.code, 'app-copy-unpushed-edits', e.message);
    assert.match(e.message, /holds edits an earlier run did not push/);
    assert.match(e.message, /To reset it, stop any other build or teardown using the \.maker-workspace directory \(or the --workspace one\), then delete everything in it except last-applied\.json, destructive-approval\.json, web-resource-unconfirmed\.\*\.json \(the durable ids needed to recover unconfirmed web-resource writes\), dashboard-creation\.\*\.json \(the ids of the dashboards an interrupted build created before they joined the solution\) and the page-ownership\.\*\.json records \(the receipts and pending records of the pages the app created: nothing else can find them\), and the ordinary-view-create\.\*\.json records together with the view draft each names \(views\/<id>\.json: a view create stopped with its outcome unknown, which the next build sends once at that same ID, or confirms by reads\), and re-run\./, 'the baseline, the approval record, the page and resource records and the kept view creates are kept');
    return true;
  });
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 0, 'nothing applied');
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 0, 'nothing pushed');
  // …even when the copy already carries the wanted routing description: that may be the very edit the
  // earlier run failed to push, so "unchanged" against the copy is no proof the server has it.
  const same = mockSdk({ artifactsExist: true, dirtyApp: true, existingAppAiDescription: ROUTING });
  await assert.rejects(runSdkBuild(spec, { sdk: same.sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'app-copy-unpushed-edits');
  assert.strictEqual(appCalls(same.calls, 'pushArtifact').length, 0, 'nothing pushed');
  const noRouting = makeSpec();
  noRouting.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const quiet = mockSdk({ artifactsExist: true, dirtyApp: true });
  await runSdkBuild(noRouting, { sdk: quiet.sdk, apply: true, phases: appShellPhases });
  assert.strictEqual(find(quiet.calls, 'listArtifacts').length, 0, 'without a routing description there is nothing to push');
});

// #583: a 412 on the app push is a concurrent edit wherever it lands. With cds-maker-sdk 8930278f the header
// write carries the appmodule's ROW token, so an unpublished header change no longer refuses it (pinned in
// app-ai-description-real-bundle.test.js); only a never-published app's header is "publish first". The
// error is shaped as the real bundle returns it: `detail` names the refused request, and the message
// carries it too.
const conflictOn = (row) => {
  const detail = `Version conflict (412) from https://contoso.crm.dynamics.com/api/data/v9.2/${row}`;
  return { saved: false, shipped: false, publish: { kind: 'notRequested' }, error: Object.assign(new Error(`Version conflict for app/x: local=W/"2", server=(none). Re-fetch and reapply changes. ${detail}`), { code: 'VERSION_CONFLICT', detail }) };
};
const HEADER_412 = conflictOn('appmodules(x)');
// The SDK writes the header first, then the sitemap: a 412 on the SITEMAP comes after this push's own
// header write committed, and so over the very unpublished layer the header state is proven by.
const SITEMAP_412 = conflictOn('sitemaps(y)');
// Models ONLY the app draft read. The data-model phase's narrow metadata reads also go through
// `dataverse.get`; a failed read is the input each of them already tolerates (they fall back to
// findTables/findColumns/fetchEntityMetadata), so they are handed one rather than a fake draft row.
const draftReader = (answer, seen = []) => ({ get: async (url) => {
  if (!/^\/appmodules\//.test(url)) throw new Error(`not modelled by this test: ${url}`);
  seen.push(url);
  if (answer instanceof Error) throw answer;
  return answer;
} });
const routingSpec = () => makeSpec({ app: { name: 'Support Desk', description: 'Tickets', aiDescription: ROUTING } });

test('#583 a 412 on the appmodule row is a concurrent edit, over a pending draft too: the generic halt, and the copy is kept', async () => {
  // Whatever the draft holds — pending (in either order), settled, nothing — none of it is read.
  const drafts = [[{ componentstate: 1 }], [{ componentstate: 0 }, { componentstate: 1 }], [{ componentstate: 0 }], []];
  for (const [what, deferred, phases] of [['app-shell', false, appShellPhases], ['app-shell, deferred', true, appShellPhases], ['finalizer', false, fullPhases]]) {
    for (const value of drafts) {
      const spec = routingSpec();
      if (deferred) spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
      const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: HEADER_412 });
      const seen = [];
      sdk.dataverse = draftReader({ status: 200, body: { value } }, seen);
      await assert.rejects(runSdkBuild(spec, { sdk, apply: true, phases, genpageCli: noPages }), (e) => {
        assert.strictEqual(e.code, 'version-conflict', `${what}, rows ${JSON.stringify(value)}: ${e.message}`);
        return true;
      });
      assert.strictEqual(seen.length, 0, `${what}: no draft read`);
      assert.strictEqual(appCalls(calls, 'publishArtifact').length, 0, `${what}: nothing is published after the refused push`);
      assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 0, `${what}: the copy is kept as the fence`);
    }
  }
});

test('#583 when the workspace copy cannot be reset, the halt names the workspace to delete', async () => {
  const { sdk } = mockSdk({ artifactsExist: true, appPushThrows: 'APP_DRAFT_HEADER_NOT_WRITABLE', failOverwriteFetch: true });
  await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => {
    assert.strictEqual(e.code, 'app-header-unpublished', e.message);
    assert.match(e.message, /then re-run the build\. First reset the workspace, which still holds this run's unpushed copy of the app \(a re-run would refuse to overwrite it\): stop any other build or teardown using the \.maker-workspace directory \(or the --workspace one\), then delete everything in it except last-applied\.json, destructive-approval\.json, web-resource-unconfirmed\.\*\.json \(the durable ids needed to recover unconfirmed web-resource writes\), dashboard-creation\.\*\.json \(the ids of the dashboards an interrupted build created before they joined the solution\) and the page-ownership\.\*\.json records \(the receipts and pending records of the pages the app created: nothing else can find them\), and the ordinary-view-create\.\*\.json records together with the view draft each names \(views\/<id>\.json: a view create stopped with its outcome unknown, which the next build sends once at that same ID, or confirms by reads\)\./);
    return true;
  });
});

test('#583 a push refused for another reason keeps its own halt, even over a pending draft', async () => {
  const refused = { ...HEADER_412, error: Object.assign(new Error('a row already exists at that id'), { code: 'ARTIFACT_ALREADY_EXISTS' }) };
  const { sdk } = mockSdk({ artifactsExist: true, appPushResult: refused });
  const seen = [];
  sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 1 }] } }, seen);
  await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'already-exists');
  assert.strictEqual(seen.length, 0, 'only a VERSION_CONFLICT is re-diagnosed');
});

// The halt reads a push result the way requireSuccessfulPush does: `saved`, then the older SDK spelling
// `success`. Reading `saved` alone sent a legacy-shaped refusal to the generic conflict remedy.
test('#583 the never-published halt reads the older `success` result shape as well', async () => {
  const legacy = { success: false, error: Object.assign(new Error('The retrieval of version numbers failed.'), { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' }) };
  const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: legacy });
  await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => {
    assert.strictEqual(e.code, 'app-header-unpublished', e.message);
    return true;
  });
  assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, 'and resets the copy');
});

// A sitemap 412 is a concurrent sitemap edit too, over the unpublished layer this very push's header write
// just left — re-explaining it as "publish, then re-run" would reset the copy and then overwrite the other
// edit. So is a conflict that names no request at all.
test('#583 a 412 that is not the appmodule row\u2019s keeps the generic halt and the copy, over a pending draft too', async () => {
  const unnamed = { ...HEADER_412, error: Object.assign(new Error('Version conflict for app/x: local=W/"2", server=W/"3". Re-fetch and reapply changes.'), { code: 'VERSION_CONFLICT' }) };
  for (const [what, result] of [['a sitemap 412', SITEMAP_412], ['a conflict naming no request', unnamed]]) {
    for (const phases of [appShellPhases, fullPhases]) {
      const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: result });
      const seen = [];
      sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 1 }] } }, seen);
      await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases, genpageCli: noPages }), (e) => {
        assert.strictEqual(e.code, 'version-conflict', `${what}, ${phases.join(',')}: ${e.message}`);
        return true;
      });
      assert.strictEqual(seen.length, 0, `${what}: not re-diagnosed, so no draft read`);
      assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 0, `${what}: the copy is kept as the fence`);
    }
  }
});

// With the pages phase in the run — every CLI apply — the finalizer is the only existing-app sitemap
// writer, so the routing description must ride ITS push. An app-shell push would re-send the live
// sitemap, which the SDK validates reference by reference: a subarea whose page was deleted in Maker
// would halt the run before the pages phase could drop it.
const fullPhases = ['solution', 'data-model', 'app-shell', 'pages'];
const noPages = { enumerateEnv: async () => ({ ok: true, ids: [] }) };

test('#583 with the pages phase, the routing description rides the finalizer push — app-shell pushes nothing', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(routingSpec(), { sdk, apply: true, phases: fullPhases, genpageCli: noPages });
  const pushes = appCalls(calls, 'pushArtifact');
  const fetches = appCalls(calls, 'fetchArtifact');
  assert.strictEqual(pushes.length, 1, 'one app push in the whole run');
  assert.strictEqual(fetches.length, 2, 'app-shell fetches, the finalizer re-fetches');
  const added = appCalls(calls, 'addElement', (c) => c.args[2] === '');
  assert.deepStrictEqual(added.map((c) => c.args[3]), [{ aiDescription: ROUTING }]);
  const at = (c) => calls.indexOf(c);
  assert.ok(at(fetches[1]) < at(added[0]) && at(added[0]) < at(pushes[0]), 'applied after the finalizer fetch, before its push');
  assert.ok(at(pushes[0]) > at(appCalls(calls, 'updateElement', (c) => c.args[2] === '/siteMap')[0]), 'on the same push as the finalized sitemap');
});

// #583 review: a copy an earlier run left holding unpushed edits went out with the next push of the app, whatever
// that run asked for — a routing description the spec left out was overwritten with the earlier run's, and a
// wanted one read as already set. Every run that pushes the app refuses such a copy before it applies anything.
test('#583 a build that pushes the app refuses a copy holding an earlier run\u2019s unpushed edits, before applying anything', async () => {
  for (const spec of [makeSpec(), routingSpec()]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, dirtyApp: true });
    await assert.rejects(runSdkBuild(spec, { sdk, apply: true, phases: fullPhases, genpageCli: noPages }), (e) => {
      assert.strictEqual(e.code, 'app-copy-unpushed-edits', e.message);
      assert.match(e.message, /holds edits an earlier run did not push/);
      return true;
    });
    assert.strictEqual(appCalls(calls, 'pushArtifact').length, 0, 'nothing pushed');
    assert.strictEqual(appCalls(calls, 'updateElement').length + appCalls(calls, 'addElement').length, 0, 'nothing applied');
  }
  // …and so does an app-shell run of a page-less app, whose sitemap push would carry them.
  const pageLess = mockSdk({ artifactsExist: true, dirtyApp: true });
  await assert.rejects(runSdkBuild(makeSpec(), { sdk: pageLess.sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'app-copy-unpushed-edits');
  assert.strictEqual(appCalls(pageLess.calls, 'updateElement', (c) => c.args[2] === '/siteMap').length, 0);
  // CONTROL: a clean copy builds, with the one finalizer push.
  const clean = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk: clean.sdk, apply: true, phases: fullPhases, genpageCli: noPages });
  assert.strictEqual(appCalls(clean.calls, 'pushArtifact').length, 1);
});

// A failed push of the app resets the copy even when it carried no header change: the edits are projected from
// the spec and the re-run re-applies them, so a failure no longer leaves a copy the next run must refuse. A
// concurrent edit keeps it — that copy is what stops a blind re-run from overwriting the other edit.
test('#583 a failed app push resets the workspace copy, header change or not — except a concurrent edit', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, appPushThrows: 'ECONNRESET' });
  await assert.rejects(runSdkBuild(makeSpec(), { sdk, apply: true, phases: fullPhases, genpageCli: noPages }));
  assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, 'the copy is reset');
  // …and a failure the SDK RETURNS by value, with a code that is no concurrent edit.
  const returned = mockSdk({ artifactsExist: true, appPushResult: { saved: false, error: Object.assign(new Error('sitemap target not found'), { code: 'SITEMAP_TARGET_NOT_FOUND' }) } });
  await assert.rejects(runSdkBuild(makeSpec(), { sdk: returned.sdk, apply: true, phases: fullPhases, genpageCli: noPages }));
  assert.strictEqual(appCalls(returned.calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, 'a returned failure resets it too');
  const conflict = mockSdk({ artifactsExist: true, appPushResult: SITEMAP_412 });
  await assert.rejects(runSdkBuild(makeSpec(), { sdk: conflict.sdk, apply: true, phases: fullPhases, genpageCli: noPages }));
  assert.strictEqual(appCalls(conflict.calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 0, 'a concurrent edit keeps it');
});

test('#583 a never-published app\u2019s THROWN refusal halts the same way, after resetting the copy', async () => {
  for (const phases of [appShellPhases, fullPhases]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, appPushThrows: 'APP_DRAFT_HEADER_NOT_WRITABLE' });
    const seen = [];
    sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 1 }] } }, seen);
    await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases, genpageCli: noPages }), (e) => {
      assert.strictEqual(e.code, 'app-header-unpublished', `${phases.join(',')}: ${e.message}`);
      assert.match(e.message, /the app has never been published, and Dataverse refuses a write to its name, description or routing description until it is\. .*: publish the app in Power Apps, then re-run the build\.$/);
      return true;
    });
    assert.strictEqual(seen.length, 0, 'the SDK\u2019s own code proves the state; no draft read');
    assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1, 'the copy is reset');
  }
});

// A push that carried the routing change and failed for any reason but a concurrent edit left that change
// unrecorded in the workspace copy — where the re-run's plain fetch refuses it once the server moves, and
// where applyAppAiDescription (which reads the copy) mistakes it for "already set". So the copy is reset
// before the error propagates — unchanged. Without a routing change it is reset too: the sitemap edit it holds
// is projected from the spec as well, and a copy left holding it would be refused by the next run that pushes
// the app (refuseUnpushedAppCopy).
test('#583 any other thrown push error propagates unchanged, and resets the copy, routing change or not', async () => {
  for (const [what, spec, resets] of [['with a routing change', routingSpec(), 1], ['without one', makeSpec(), 1]]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, appPushThrows: 'SITEMAP_TARGET_NOT_FOUND' });
    sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 1 }] } });
    await assert.rejects(runSdkBuild(spec, { sdk, apply: true, phases: appShellPhases }), (e) => {
      assert.strictEqual(e.code, 'SITEMAP_TARGET_NOT_FOUND', `${what}: ${e.message}`);
      return true;
    });
    const overwrite = appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true);
    assert.strictEqual(overwrite.length, resets, `${what}: ${resets ? 'the copy is reset' : 'no reset'}`);
    if (resets) assert.ok(calls.indexOf(overwrite[0]) > calls.indexOf(appCalls(calls, 'pushArtifact')[0]), 'after the failed push');
  }
  // A reset that itself fails leaves the error exactly as it was.
  const { sdk } = mockSdk({ artifactsExist: true, appPushThrows: 'SITEMAP_TARGET_NOT_FOUND', failOverwriteFetch: true });
  await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'SITEMAP_TARGET_NOT_FOUND');
  // A THROWN failure with no code (the connection dropped mid-push) resets too: the code-less 412 that
  // keeps the copy is one the SDK RETURNS by value.
  const dropped = mockSdk({ artifactsExist: true });
  const push = dropped.sdk.pushArtifact;
  dropped.sdk.pushArtifact = async (t, id) => {
    if (t !== 'app') return push(t, id);
    dropped.calls.push({ name: 'pushArtifact', args: [t, id] });
    throw new Error('socket hang up');
  };
  await assert.rejects(runSdkBuild(routingSpec(), { sdk: dropped.sdk, apply: true, phases: appShellPhases }), (e) => /socket hang up/.test(e.message));
  assert.strictEqual(appCalls(dropped.calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1);
});

// The vendored SDK refuses to push a copy an earlier plugin version projected and an interrupted build
// left holding unpushed edits (workspace-projection-real-bundle.test.js pins the real refusal). From a real
// build the halt names the manual reset, which starts by stopping every other run on the workspace: the
// build does not overwrite the copy itself, because another build on the same workspace may hold newer edits.
test('a push refused for an earlier version\u2019s workspace copy halts with the manual reset', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (t, id) => {
    if (t !== 'app') return push(t, id);
    calls.push({ name: 'pushArtifact', args: [t, id] });
    throw Object.assign(new Error(`Refusing to push app '${id}': its workspace copy was produced by projection version 3, but this SDK produces version 5.`), { code: 'ARTIFACT_PROJECTION_STALE' });
  };
  await assert.rejects(runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => {
    assert.strictEqual(e.code, 'ARTIFACT_PROJECTION_STALE', e.message);
    assert.match(e.message, /To reset it, stop any other build or teardown using the \.maker-workspace directory \(or the --workspace one\), then delete everything in it except last-applied\.json, destructive-approval\.json, web-resource-unconfirmed\.\*\.json \(the durable ids needed to recover unconfirmed web-resource writes\), dashboard-creation\.\*\.json \(the ids of the dashboards an interrupted build created before they joined the solution\) and the page-ownership\.\*\.json records \(the receipts and pending records of the pages the app created: nothing else can find them\), and the ordinary-view-create\.\*\.json records together with the view draft each names \(views\/<id>\.json: a view create stopped with its outcome unknown, which the next build sends once at that same ID, or confirms by reads\), and re-run/);
    return true;
  });
});

test('#583 a returned push failure resets the copy, but a concurrent edit keeps it as the fence', async () => {
  const withCode = (code, message) => ({ saved: false, shipped: false, publish: { kind: 'notRequested' }, error: Object.assign(new Error(message), code ? { code } : {}) });
  for (const [what, result, haltCode, resets] of [
    ['a failure with its own code', withCode('SITEMAP_REFERENCE_UNRESOLVED', 'subarea target missing'), 'SITEMAP_REFERENCE_UNRESOLVED', 1],
    // requireSuccessfulPush asks for a fresh download on these; the unrecorded copy is what stops a blind
    // re-run from overwriting the other edit.
    ['a VERSION_CONFLICT on a settled row', HEADER_412, 'version-conflict', 0],
    ['a code-less 412', withCode(null, 'version conflict (412)'), 'version-conflict', 0],
  ]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: result });
    sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 0 }] } });
    await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => {
      assert.strictEqual(e.code, haltCode, `${what}: ${e.message}`);
      return true;
    });
    assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, resets, what);
  }
  // `success` (the older SDK spelling) is read the same way as `saved`.
  const legacy = { success: false, error: Object.assign(new Error('subarea target missing'), { code: 'SITEMAP_REFERENCE_UNRESOLVED' }) };
  const { sdk, calls } = mockSdk({ artifactsExist: true, appPushResult: legacy });
  await assert.rejects(runSdkBuild(routingSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'SITEMAP_REFERENCE_UNRESOLVED');
  assert.strictEqual(appCalls(calls, 'fetchArtifact', (c) => c.args[2] && c.args[2].overwrite === true).length, 1);
});

// Without the pages phase the live-page gate guards the page-less sitemap write. The routing description
// used to be applied BEFORE it, so a gate that halted left the edit unrecorded in the workspace copy.
test('#583 without the pages phase, a live-page gate that halts leaves no routing edit behind', async () => {
  const spec = routingSpec();
  const appUnique = appUniqueName(spec);
  const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/></Group></Area></SiteMap>`; // the live app HAS a genpage
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP, selfAppUnique: appUnique, liveSitemapXml: sm });
  await assert.rejects(runSdkBuild(spec, { sdk, apply: true, env: 'https://x', phases: appShellPhases }), (e) => e && e.phase === 'app-shell' && e.code === 'pages-removed');
  assert.strictEqual(appCalls(calls, 'getArtifact').length, 0, 'not even compared');
  assert.strictEqual(appCalls(calls, 'addElement', (c) => c.args[2] === '').length, 0);
  assert.strictEqual(appCalls(calls, 'updateElement', (c) => c.args[2] === '/aiDescription').length, 0);
  assert.strictEqual(appCalls(calls, 'pushArtifact').length, 0);
});

test('#583 a 412 on a push that carries no routing change is never re-diagnosed', async () => {
  const { sdk } = mockSdk({ artifactsExist: true, appPushResult: HEADER_412 });
  const seen = [];
  sdk.dataverse = draftReader({ status: 200, body: { value: [{ componentstate: 1 }] } }, seen);
  await assert.rejects(runSdkBuild(makeSpec(), { sdk, apply: true, phases: appShellPhases }), (e) => e.code === 'version-conflict');
  assert.strictEqual(seen.length, 0, 'the draft is not even read');
});

test('Tier 1 data model: global choices, rich column types, customer, status, alt keys, N:N', async () => {
  const spec = makeSpec();
  spec.globalChoices = [{ name: 'new_severity', displayName: 'Severity', options: ['Low', 'High'] }];
  spec.entities[0].columns.push(
    { schemaName: 'new_ref', displayName: 'Ref', type: 'AutoNumber', autoNumberFormat: 'C-{SEQNUM:5}' },
    { schemaName: 'new_sev', displayName: 'Severity', type: 'Choice', globalChoice: 'new_severity' },
    { schemaName: 'new_owner', displayName: 'Owner', type: 'Customer' },
    { schemaName: 'new_photo', displayName: 'Photo', type: 'Image', maxSizeKb: 5120 },
    { schemaName: 'new_score', displayName: 'Score', type: 'Decimal', minValue: 0, maxValue: 100, precision: 2 }
  );
  spec.entities[0].statusReasons = [{ label: 'In Review', state: 'Active' }];
  spec.entities[0].alternateKeys = [{ schemaName: 'new_namekey', displayName: 'Name Key', columns: ['new_name'] }];
  spec.relationships.push({ type: 'ManyToMany', entity1: 'new_customer', entity2: 'new_ticket' });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });

  assert.strictEqual(find(calls, 'createGlobalOptionSet')[0].args[0].name, 'new_severity');
  const col = (n) => find(calls, 'createColumn').find((c) => c.args[1].schemaName === n).args[1];
  assert.strictEqual(col('new_sev').globalChoiceMetadataId, 'gc-new_severity', 'choice binds the global set');
  assert.strictEqual(col('new_ref').autoNumberFormat, 'C-{SEQNUM:5}');
  assert.strictEqual(col('new_photo').maxSizeKb, 5120);
  assert.deepStrictEqual([col('new_score').minValue, col('new_score').maxValue, col('new_score').precision], [0, 100, 2]);
  assert.strictEqual(find(calls, 'createCustomerColumn')[0].args[1].schemaName, 'new_owner', 'customer via createCustomerColumn');
  assert.strictEqual(find(calls, 'insertStatusValue')[0].args[1].label, 'In Review');
  assert.strictEqual(find(calls, 'createAlternateKey')[0].args[1].schemaName, 'new_namekey');
  const nn = find(calls, 'createRelationship').find((c) => c.args[0].type === 'ManyToMany');
  assert.strictEqual(nn.args[0].entity1, 'new_customer');
  assert.strictEqual(nn.args[0].entity2, 'new_ticket');
});

// --- Tier 2: UI + logic (web resources + form event handlers) --------------------------
function specWithFormJs() {
  const spec = makeSpec();
  spec.webResources = [
    { name: 'new_ticket.js', displayName: 'Ticket Scripts', type: 'js', content: 'var Ticket={onLoad:function(){},onPriority:function(){}};' },
  ];
  // wire handlers onto the customer form (makeSpec's only form)
  spec.forms[0].events = [
    { event: 'onload', library: 'new_ticket.js', function: 'Ticket.onLoad' },
    { event: 'onchange', attribute: 'new_tier', library: 'new_ticket.js', function: 'Ticket.onPriority', enabled: true },
  ];
  return spec;
}

test('Tier 2: web resource is created, added to the solution (type 61), and its id captured', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(specWithFormJs(), { sdk, apply: true });
  const wr = find(calls, 'createWebResource')[0].args[0];
  assert.strictEqual(wr.name, 'new_ticket.js');
  assert.strictEqual(wr.type, 'js');
  assert.ok(wr.content.includes('onLoad'));
  const comps = find(calls, 'addSolutionComponent').map((c) => c.args[0].componentType);
  assert.ok(comps.includes(61), 'web resource added to solution as component type 61');
});

test('Tier 2: idempotent — an existing web resource is reused (no createWebResource)', async () => {
  const { sdk, calls } = mockSdk({ existingWebResource: true });
  const events = [];
  await runSdkBuild(specWithFormJs(), { sdk, apply: true, emit: (e) => events.push(e) });
  assert.strictEqual(find(calls, 'createWebResource').length, 0, 'existing web resource not re-created');
  assert.ok(events.some((e) => e.status === 'skip' && /web resource new_ticket\.js \(exists/.test(e.label)));
});

test('table icon: an entity vectorIcon/icon sets the table icon via setEntityIcon after web resources', async () => {
  const spec = makeSpec({
    webResources: [
      { name: 'new_widgeticon', type: 'svg', content: '<svg/>' },
      { name: 'new_widgeticon_png', type: 'png', contentBase64: 'AAAA' },
    ],
    entities: [
      { schemaName: 'new_widget', displayName: 'Widget', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' },
        vectorIcon: 'new_widgeticon', icon: 'new_widgeticon_png' },
    ],
    relationships: [], views: [], charts: [], forms: [], sampleData: {},
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_widget', title: 'Widgets' }] }] }] },
  });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'web-resources'] });
  const icon = find(calls, 'setEntityIcon');
  assert.strictEqual(icon.length, 1, 'setEntityIcon called once');
  assert.strictEqual(icon[0].args[0], 'new_widget');
  assert.strictEqual(icon[0].args[1].vector, 'new_widgeticon');
  assert.strictEqual(icon[0].args[1].medium, 'new_widgeticon_png');
  // Ordering: the web resource must be created BEFORE the table icon points at it.
  const wrIdx = calls.findIndex((c) => c.name === 'createWebResource');
  const iconIdx = calls.findIndex((c) => c.name === 'setEntityIcon');
  assert.ok(wrIdx >= 0 && wrIdx < iconIdx, 'web resource created before setEntityIcon');
});

test('table icon: skipped (not failed) when the table is not built this run', async () => {
  const spec = makeSpec({
    webResources: [{ name: 'new_widgeticon', type: 'svg', content: '<svg/>' }],
    entities: [{ schemaName: 'new_widget', displayName: 'Widget', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, vectorIcon: 'new_widgeticon' }],
    relationships: [], views: [], charts: [], forms: [], sampleData: {},
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_widget', title: 'Widgets' }] }] }] },
  });
  const { sdk, calls } = mockSdk();
  const events = [];
  // Only run web-resources (no data-model) — the table isn't built this run.
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'web-resources'], emit: (e) => events.push(e) });
  assert.strictEqual(find(calls, 'setEntityIcon').length, 0, 'setEntityIcon not called');
  assert.ok(events.some((e) => e.status === 'skip' && /table icon for new_widget \(table not built/.test(e.label)), 'icon step skipped with a clear reason');
});

test('Tier 2: form events are wired (fetch -> addFormEventHandler -> push -> publish) with mapped opts', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(specWithFormJs(), { sdk, apply: true });
  const formId = find(calls, 'createArtifact').find((c) => c.args[0] === 'form').args; // ['form', def]
  assert.ok(has(calls, 'fetchArtifact'), 'form fetched before wiring handlers');
  // Form events are now wired by adding an <events> region to /bag/c (generic SDK surface)
  const attrOf = (node, key) => ((node.a || []).find((a) => a[0] === key) || [])[1];
  const evRegionCall = find(calls, 'addElement').find((c) =>
    c.args[0] === 'form' && c.args[2] === '/bag/c' && c.args[3] && c.args[3].node && c.args[3].node.n === 'events'
  );
  assert.ok(evRegionCall, 'events region added to /bag/c');
  const evNodes = evRegionCall.args[3].node.c;
  assert.strictEqual(evNodes.length, 2, '2 event nodes');
  const onloadNode = evNodes.find((e) => attrOf(e, 'name') === 'onload');
  const onchangeNode = evNodes.find((e) => attrOf(e, 'name') === 'onchange');
  assert.ok(onloadNode, 'onload event node found');
  assert.strictEqual(attrOf(onloadNode.c[0].c[0], 'libraryName'), 'new_ticket.js');
  assert.strictEqual(attrOf(onloadNode.c[0].c[0], 'functionName'), 'Ticket.onLoad');
  assert.strictEqual(attrOf(onloadNode.c[0].c[0], 'passExecutionContext'), 'true');
  assert.ok(onchangeNode, 'onchange event node found');
  assert.strictEqual(attrOf(onchangeNode, 'attribute'), 'new_tier', 'onchange attribute lower-cased');
  // a form with events publishes itself after the re-push
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'form'), 'form published after wiring');
  assert.ok(formId, 'form artifact created');
});

test('Tier 2: planFor and totals account for web resources and event wiring', async () => {
  const labels = planFor(specWithFormJs(), { phases: PHASES }).map((p) => p.label);
  assert.ok(labels.some((l) => /web resource new_ticket\.js/.test(l)));
  assert.ok(labels.some((l) => /wire 2 event handler\(s\) on new_customer/.test(l)));
  // web-resources phase only runs when selected
  const onlyWr = planFor(specWithFormJs(), { phases: ['web-resources'] }).map((p) => p.phase);
  assert.ok(onlyWr.length && onlyWr.every((p) => p === 'web-resources'));
});

test('apply progress total includes existing-column reconciliation steps', async () => {
  const spec = makeSpec();
  spec.entities[0].columns[0].required = true;
  spec.entities[0].columns.push({
    schemaName: 'new_score',
    displayName: 'Score',
    type: 'Integer',
    visualization: 'StarRating',
  });
  const { sdk } = mockSdk({
    existingTables: {
      new_customer: {
        entitySetName: 'new_customers',
        columns: ['new_name', 'new_tier', 'new_score'],
        relationships: [{ schemaName: 'new_customer_new_ticket', type: 'OneToMany', relatedEntity: 'new_ticket', relatedAttribute: 'new_customerid' }],
      },
      new_ticket: {
        entitySetName: 'new_tickets',
        columns: ['new_subject', 'new_priority'],
      },
    },
  });
  sdk.setColumnVisualization = async () => ({});
  const events = [];

  await runSdkBuild(spec, { sdk, apply: true, phases: ['data-model'], emit: (event) => events.push(event) });

  const terminal = events.filter((event) => ['ok', 'skip', 'error'].includes(event.status));
  assert.ok(terminal.length > 0);
  assert.ok(terminal.every((event) => event.n <= event.total), 'a step index must never exceed its advertised total');
  assert.equal(terminal.at(-1).n, terminal.at(-1).total, 'the final step index must equal the advertised total');
});

// Live-reproduced on a real environment: a page-LESS spec rebuilt against an app that already
// exists ran `finalize sitemap (genpage subareas)` and overran its own denominator ([37/36]).
// The runtime finalizes whenever `appHasPageSubareas(spec) || appWasExisting`, but the plan only
// counted the step when the SPEC had page subareas — so the `appWasExisting` branch, which is a
// live fact planFor cannot see, was never budgeted for. Same family as the [75/62] overrun, and
// invisible on a create run because that path ends exactly on total.
test('apply progress total covers the existing-app sitemap finalize on a page-less spec', async () => {
  const spec = makeSpec();
  assert.equal((spec.pages || []).length, 0, 'this case is specifically the page-LESS spec');
  const { sdk } = mockSdk({ artifactsExist: true }); // findArtifact('app') -> existing, so appWasExisting
  const events = [];

  await runSdkBuild(spec, {
    sdk,
    apply: true,
    phases: ['app-shell', 'pages'],
    genpageCli: { enumerateEnv: async () => ({ ok: true, ids: [] }) },
    emit: (event) => events.push(event),
  });

  const terminal = events.filter((event) => ['ok', 'skip', 'error'].includes(event.status));
  assert.ok(terminal.length > 0);
  assert.ok(
    terminal.every((event) => event.n <= event.total),
    `a step index must never exceed its advertised total: ${terminal.map((e) => `${e.n}/${e.total} ${e.label}`).join(' | ')}`
  );
  assert.equal(terminal.at(-1).n, terminal.at(-1).total, 'the final step index must equal the advertised total');
});

// Live-measured: once a table's EXISTING form is saved, a PublishXml that names only the app, sent before the table's
// own publish, leaves the form's label changes unpublished for good (publishReconciledTables in sdk-build.js). With
// --publish a reconcile defers its table's publish to phase 8, so every table it deferred must be published before the
// first write that can publish the app: an existing app's sitemap finalize or app-shell publish, and a new app's create
// push. Order is what these pin; the label loss itself is a platform behaviour no mock reproduces.
const RECONCILE_PHASES = ['views', 'charts', 'forms', 'app-shell', 'pages', 'publish'];
function firstAppWrite(calls) {
  return calls.findIndex((c) => (c.name === 'createArtifact' || c.name === 'pushArtifact' || c.name === 'publishArtifact') && c.args[0] === 'app');
}
// The publishes in a slice of the call log, one `type id` per artifact: a per-target publish, or each target of an envelope.
const publishesIn = (slice) => slice.flatMap((c) => (c.name === 'publishArtifact' ? [`${c.args[0]} ${c.args[1]}`]
  : c.name === 'publishArtifacts' ? c.args[0].map((t) => `${t.type} ${t.id}`) : []));
function assertReconciledPublishedBeforeApp(calls) {
  const boundary = firstAppWrite(calls);
  assert.ok(boundary > 0, 'the build writes the app');
  const before = publishesIn(calls.slice(0, boundary));
  assert.ok(before.includes('form form-existing'), `the reconciled Customer form's table is published before the app: ${before.join(', ') || 'nothing'}`);
  assert.ok(before.includes('view view-existing'), `the reconciled Active Tickets view's table is published before the app: ${before.join(', ') || 'nothing'}`);
  const after = publishesIn(calls.slice(boundary));
  assert.ok(after.includes('form form-existing'), `phase 8 still publishes the table with everything else: ${after.join(', ')}`);
}

test('with --publish, the tables a rebuild reconciled are published before the sitemap finalize publishes the app', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  assertReconciledPublishedBeforeApp(calls);
});

test('with --publish and no pages phase, the tables a rebuild reconciled are published before the app-shell publishes the app', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES.filter((p) => p !== 'pages') });
  assertReconciledPublishedBeforeApp(calls);
});

test('with --publish, the tables a first build reconciled are published before the new app is created, whose push publishes it', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  // The forms and views exist (a spec over tables another build left), the app does not.
  const find = sdk.findArtifact;
  sdk.findArtifact = async (kind, identity) => (kind === 'app' ? (calls.push({ name: 'findArtifact', args: [kind, identity] }), null) : find(kind, identity));
  const list = sdk.listArtifacts;
  sdk.listArtifacts = async (kind) => (kind === 'app' ? [] : list(kind));
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  assert.ok(calls.some((c) => c.name === 'createArtifact' && c.args[0] === 'app'), 'the app is created');
  assertReconciledPublishedBeforeApp(calls);
});

test('without --publish the reconciles publish their own tables as before, and the app step publishes nothing extra', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: false, phases: RECONCILE_PHASES, genpageCli: noPages });
  const boundary = firstAppWrite(calls);
  const before = calls.slice(0, boundary).filter((c) => c.name === 'publishArtifact').map((c) => `${c.args[0]} ${c.args[1]}`);
  assert.deepEqual(before.filter((p) => p === 'form form-existing').length, 1, `the form reconcile's own publish, once: ${before.join(', ')}`);
  assert.deepEqual(before.filter((p) => p === 'view view-existing').length, 1, `the view reconcile's own publish, once: ${before.join(', ')}`);
});

// The SDK the build uses, with an envelope publish (`publishArtifacts`) when `envelope` is set: `outcome(type, id)` answers
// both the envelope's targets and a per-target publish; it defaults to a verified publish.
function publishingSdk({ envelope = false, outcome, appId } = {}) {
  const mock = mockSdk({ artifactsExist: true, ...(appId ? { appId } : {}) });
  const { sdk, calls } = mock;
  const single = sdk.publishArtifact;
  const answer = (type, id) => (outcome && outcome(type, id)) || { type, id, shipped: true, publish: { kind: 'verified' } };
  sdk.publishArtifact = async (type, id) => {
    const own = outcome && outcome(type, id);
    if (!own) return single(type, id);
    calls.push({ name: 'publishArtifact', args: [type, id] });
    return own;
  };
  if (envelope) sdk.publishArtifacts = async (targets) => { calls.push({ name: 'publishArtifacts', args: [targets] }); return targets.map(({ type, id }) => answer(type, id)); };
  return mock;
}
// Refused by a 400: an answer that proves nothing was applied, so the build may publish the target again on its own.
const refusedPublish = (type, id) => ({ type, id, shipped: false, publish: { kind: 'failed', error: Object.assign(new Error('PublishXml refused (test)'), { statusCode: 400 }) } });

for (const envelope of [false, true]) {
  const how = envelope ? 'in one envelope' : 'one table at a time';
  test(`with --publish, the app step waits until the tables a rebuild reconciled are published (${how})`, async () => {
    const { sdk, calls } = publishingSdk({ envelope });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let held = 0;
    for (const name of ['publishArtifact', 'publishArtifacts']) {
      const inner = sdk[name];
      if (typeof inner !== 'function') continue;
      sdk[name] = async (...args) => {
        if (release && !(name === 'publishArtifact' && args[0] === 'app')) { held += 1; await gate; }
        return inner(...args);
      };
    }
    const run = runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
    for (let i = 0; i < 2000 && held === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(held > 0, 'the reconciled tables are being published');
    for (let i = 0; i < 200; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(firstAppWrite(calls), -1, 'nothing creates, pushes or publishes the app while that publish is outstanding');
    const open = release;
    release = null;
    open();
    await run;
    assertReconciledPublishedBeforeApp(calls);
  });
}

test('with --publish, a reconciled table whose early publish is refused stops the build before anything writes the app', async () => {
  const { sdk, calls } = publishingSdk({ outcome: (type, id) => (type === 'form' ? refusedPublish(type, id) : null) });
  const warnings = [];
  const halt = await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) }).then(() => null, (e) => e);
  assert.ok(halt, 'the build halts');
  assert.equal(halt.code, 'reconciled-publish-failed', halt.message);
  assert.equal(halt.phase, 'app-shell');
  assert.match(halt.message, /publish form Customer FAILED before the app was written: PublishXml refused \(test\)/);
  assert.equal(firstAppWrite(calls), -1, 'the app is neither created, pushed nor published');
  assert.ok(warnings.some((w) => /publish form Customer FAILED/.test(w)), warnings.join(' | '));
  assert.ok(Array.isArray(halt.owedPublishes) && halt.owedPublishes.some(([type, id]) => type === 'form' && id === 'form-existing'),
    'the halt carries the table it owes, for the CLI to publish without the app once no retry follows');
});

test('with --publish, a reconciled table the envelope and then its own publish both refuse stops the build before the app', async () => {
  const { sdk, calls } = publishingSdk({ envelope: true, outcome: (type, id) => (type === 'form' ? refusedPublish(type, id) : null) });
  const halt = await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: () => {} }).then(() => null, (e) => e);
  assert.ok(halt, 'the build halts');
  assert.equal(halt.code, 'reconciled-publish-failed', halt.message);
  assert.equal(firstAppWrite(calls), -1);
  assert.deepEqual(publishesIn(calls).filter((p) => p === 'form form-existing').length, 2, 'the envelope, then the form on its own');
});

test('with --publish, a reconciled table the envelope refuses but its own publish then takes does not stop the build', async () => {
  let envelopeSeen = false;
  const { sdk, calls } = publishingSdk({ envelope: true });
  const envelope = sdk.publishArtifacts;
  sdk.publishArtifacts = async (targets) => {
    const results = await envelope(targets);
    if (envelopeSeen) return results;
    envelopeSeen = true;
    return results.map((r) => (r.type === 'form' ? refusedPublish(r.type, r.id) : r));
  };
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: () => {} });
  assertReconciledPublishedBeforeApp(calls);
});

// The runner wraps the halt once more, and the CLI's retry check reads a status only on the halt it is given and on that
// halt's cause: the refusal's status must reach it, or a publish rolled back as a deadlock victim is never re-run. A publish answered
// 503, or a 429 with no proof that nothing was sent before it, may have run: the build stops with it owed and is never run again,
// since a run again would send it a second time.
test('with --publish, an early publish a deadlock rolled back halts as transient; a 503 or a 429 stops owed; a 400, or a refusal marked never-retry, is final', async () => {
  const { isTransientHalt } = require(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));
  const { ConnectionError } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const haltFor = async (statusCode, extra = {}, made) => {
    const error = made || Object.assign(new Error(`HTTP ${statusCode} from PublishXml (test)`), { statusCode }, extra);
    const { sdk, calls } = publishingSdk({ outcome: (type, id) => (type === 'form' ? { type, id, shipped: false, publish: { kind: 'failed', error } } : null) });
    const halt = await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: () => {} }).then(() => null, (e) => e);
    return Object.assign(halt, { formPublishes: publishesIn(calls).filter((p) => p === 'form form-existing').length });
  };
  const words = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
  // The victim as the engine's client hands it on, with its account of the sends; the same answer with no account (a client that is not the
  // engine's, so none can show that no earlier send is in doubt) proves nothing and is owed.
  const { asTheEngineClientAnswers } = require('./helpers/observed-publish-answers.js');
  const victim = await haltFor(500, {}, new ConnectionError('https://x/api/data/v9.2/PublishXml', 500, words, asTheEngineClientAnswers(500, { error: { code: '0x80044150', message: words } })));
  assert.equal(victim.code, 'reconciled-publish-failed');
  assert.equal(isTransientHalt(victim), true, 'a deadlock victim: the build is run again at once');
  const unaccounted = await haltFor(500, {}, new ConnectionError('https://x/api/data/v9.2/PublishXml', 500, words, { error: { code: '0x80044150', message: words } }));
  assert.deepEqual([unaccounted.code, isTransientHalt(unaccounted), unaccounted.formPublishes], ['publish-owed', false, 1], unaccounted.message);
  for (const status of [429, 503]) {
    const halt = await haltFor(status);
    assert.equal(halt.code, 'publish-owed', `${status}: ${halt.message}`);
    assert.equal(isTransientHalt(halt), false, `${status}: never run again`);
    assert.equal(halt.formPublishes, 1, `${status}: published once`);
  }
  assert.equal(isTransientHalt(await haltFor(400)), false, 'a refusal a re-run cannot change is final');
  assert.equal(isTransientHalt(await haltFor(400, { transient: false })), false, 'an explicit never-retry still wins');
});

// --- The tables the build changed, and the ones the app is proven to hold, are published before the app -----------------------------
//
// The reason publishReconciledTables exists (measured live): a PublishXml that names only the app, sent after a form's label change was
// saved and before its table's own publish, leaves that label unpublished for good. It protected the tables whose views and forms the
// build reconciled. A label a maker saved on a table the build does not change was still exposed if the app holds a form of that table:
// the app's publish ships the forms it holds, and an existing app gets that publish on every rebuild, a new app when it is created. So with
// --publish the build publishes, before anything writes or publishes the app, in ONE PublishXml, the tables it reconciled (the same ones
// the SDK's publish covered), the tables of the charts it wrote, and the tables whose forms or charts the app's component list on the
// server proves it holds. A rebuild sends the publishes it always did, and a first build one more. A table the app is not proven to hold a
// form or chart of — declared only, a lookup column's target, only read by a page, only in the navigation — is not named: a table's
// publish ships everything saved on it, whoever saved it. These tests record what reaches the platform in ONE ordered log.

// The build's own PublishXml requests — the ones it sends through the raw client rather than the SDK's artifact publish — recorded in the
// same log as the SDK's calls, so their order against the app's writes can be asserted. `answer(body)` makes the platform refuse one.
// `holds` is what the app already holds on the server, as the build reads it: `forms` and `charts` are the tables of the form and chart
// components its component list names. Without it the app's components cannot be read (every read answers 404).
const HELD_APP_ID = 'a1b2c3d4-0000-4000-8000-0000000000aa';
const HELD_LAYER_ID = 'a1b2c3d4-0000-4000-8000-0000000000bb';
function withRawPublish(mock, { answer, holds } = {}) {
  const component = (type, n) => `f${type}00000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const held = holds && { 60: (holds.forms || []).map((table, i) => [component(60, i + 1), table]), 59: (holds.charts || []).map((table, i) => [component(59, i + 1), table]) };
  // The table of each form and chart component is looked up in the SAVED layer (RetrieveUnpublishedMultiple, which answers a record that was never published):
  //   GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,objecttypecode&$filter=formid eq <id> or …
  const asset = { systemforms: [60, 'formid', 'objecttypecode'], savedqueryvisualizations: [59, 'savedqueryvisualizationid', 'primaryentitytypecode'] };
  mock.sdk.dataverse = {
    get: async (url) => {
      mock.calls.push({ name: 'dataverse.get', args: [url] });
      if (holds && url.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) {
        return { status: 200, body: { value: [{ appmoduleid: HELD_APP_ID, appmoduleidunique: HELD_LAYER_ID, componentstate: 1 }] } };
      }
      const saved = holds && /^\/(systemforms|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=[^&]+&\$filter=(.*)$/.exec(url);
      if (saved) {
        const [type, idField, tableField] = asset[saved[1]];
        mock.calls.push({ name: 'readComponentTables', args: [saved[1]] });
        return { status: 200, body: { value: held[type].filter(([id]) => saved[2].includes(id)).map(([id, table]) => ({ [idField]: id, [tableField]: table })) } };
      }
      return { status: 404, body: null };
    },
    post: async (url, body) => {
      mock.calls.push({ name: 'dataverse.post', args: [url, body] });
      return answer ? answer(body) : { status: 204, body: null };
    },
  };
  if (holds) {
    const query = mock.sdk.queryRecords;
    mock.sdk.queryRecords = async (set, options) => {
      const filter = (options && options.filter) || '';
      if (set === 'appmodulecomponent' && filter.includes(HELD_LAYER_ID)) {
        const type = Number(/componenttype eq (\d+)/.exec(filter)[1]);
        mock.calls.push({ name: 'readComponents', args: [type] });
        return (held[type] || []).map(([objectid]) => ({ objectid, componenttype: type }));
      }
      return query(set, options);
    };
  }
  return mock;
}
// A rebuild of an existing app whose id is a GUID, as a real one's is, and whose components the build can read.
const rebuildOf = (holds, { answer, outcome } = {}) => withRawPublish(publishingSdk({ envelope: true, appId: HELD_APP_ID, outcome }), { answer, holds });
// `<entity>x</entity>` names of a PublishXml body, in the order sent: { ParameterXml: '<importexportxml><entities><entity>new_a</entity>…' }.
const entitiesIn = (body) => [...String((body && body.ParameterXml) || '').matchAll(/<entity>([^<]+)<\/entity>/g)].map((m) => m[1]);
// Every publish request, in the order it reaches the platform: an envelope of artifacts, a one-artifact publish, or a table PublishXml.
function publishRequests(calls) {
  return calls.flatMap((c) => {
    if (c.name === 'publishArtifacts') return [`envelope ${c.args[0].map((t) => `${t.type} ${t.id}`).join(', ')}`];
    if (c.name === 'publishArtifact') return [`one ${c.args[0]} ${c.args[1]}`];
    if (c.name === 'dataverse.post' && c.args[0] === '/PublishXml') return [`tables ${entitiesIn(c.args[1]).join(', ')}`];
    return [];
  });
}
const tablePublishes = (calls) => calls.filter((c) => c.name === 'dataverse.post' && c.args[0] === '/PublishXml').map((c) => entitiesIn(c.args[1]));
const beforeApp = (calls) => publishRequests(calls.slice(0, firstAppWrite(calls)));
// A write of a chart's description (the charts phase does it with a PATCH of the saved row), which the double records.
const writesChartDescriptions = (mock) => {
  mock.sdk.updateRecord = async (entity, id, data) => { mock.calls.push({ name: 'updateRecord', args: [entity, id, data] }); };
  return mock;
};
const readsOfAppComponents = (calls) => calls.filter((c) => c.name === 'readComponents'
  || (c.name === 'dataverse.get' && c.args[0].startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'))).length;

// Customer (a form, in the navigation) and Ticket (a view and a chart) are tables whose existing artifacts the reconcile publishes. Note only
// has a chart, whose description the build writes. Hub is only in the navigation: the SDK's write of the app adds its active Main forms, so it is
// published before the app is written, though the build saves nothing there and the app holds nothing of it yet. Region is only declared (the target
// of a lookup, say): the build saves nothing on it, the app holds no form or chart of it, and nothing adds one.
function publishSpec() {
  const base = makeSpec();
  const table = (schemaName, displayName, extra) => ({ schemaName, displayName, primaryAttribute: { schemaName: 'new_title', displayName: 'Title' }, columns: [], ...extra });
  return makeSpec({
    entities: [
      ...base.entities,
      table('new_note', 'Note', { columns: [{ schemaName: 'new_kind', displayName: 'Kind', type: 'Choice', options: ['Call', 'Mail'] }] }),
      table('new_hub', 'Hub', { existing: true }),
      table('new_region', 'Region', { existing: true }),
    ],
    charts: [...base.charts, { entity: 'new_note', name: 'Notes By Kind', chartType: 'Pie', groupBy: 'new_kind', measure: 'count', description: 'Notes per kind.' }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_customer', title: 'Customers' }, { entity: 'new_hub', title: 'Hub' }] }] }] },
  });
}
// What the build itself changed on a rebuild of publishSpec: Customer and Ticket (reconciled) and Note (a chart description). A first build changes
// only what it creates a chart on: Ticket and Note.
const CHANGED = ['new_customer', 'new_note', 'new_ticket'];
// What the build's write of the app adds the Main forms of: the navigation's tables.
const ADDED = ['new_customer', 'new_hub'];
// Everything the request names when the build writes the app and the app holds nothing else: what it changed, and what its write adds.
const NAMED = ['new_customer', 'new_hub', 'new_note', 'new_ticket'];

test('a first build publishes, in one request before the new app is created, the tables of the charts it wrote and the navigation\u2019s tables, whose Main forms the creation adds: the app does not exist, so nothing on the server is proven', async () => {
  // The forms, views and charts do not exist yet, and neither does the app: the new app is created holding what the spec authors.
  const mock = withRawPublish(mockSdk());
  mock.sdk.publishArtifacts = async (targets) => { mock.calls.push({ name: 'publishArtifacts', args: [targets] }); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  const { calls } = mock;
  const boundary = calls.findIndex((c) => c.name === 'createArtifact' && c.args[0] === 'app');
  assert.ok(boundary > 0, 'the app is created');
  assert.deepStrictEqual(publishRequests(calls.slice(0, boundary)), [`tables ${NAMED.join(', ')}`], 'one request, in name order: the charts\u2019 tables and the navigation\u2019s, and not the declared Region');
  assert.deepStrictEqual(tablePublishes(calls), [NAMED], 'and no other request names a table');
  assert.strictEqual(readsOfAppComponents(calls.slice(0, boundary)), 0, 'there is no app to read the components of');
});

test('the tables of a page\u2019s data sources are not published: a table only a page reads is not proven to be held, declared or not', async () => {
  const mock = withRawPublish(mockSdk());
  mock.sdk.publishArtifacts = async (targets) => targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } }));
  const spec = publishSpec();
  spec.pages = [{ key: 'insights', name: 'Insights', dataSources: ['new_page_ds', 'new_region'], source: { kind: 'tsx', codeFile: 'Insights.tsx' } }];
  await runSdkBuild(spec, { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES.filter((p) => p !== 'pages'), genpageCli: noPages });
  assert.deepStrictEqual(tablePublishes(mock.calls), [NAMED], 'neither the undeclared source nor the declared one: no form or chart of either is in the app');
});

test('with --publish, one PublishXml names the tables a rebuild reconciled, the charts it wrote, the navigation\u2019s tables its write of the app adds forms of, and the tables whose forms or charts the app holds \u2014 whatever the spec names \u2014 before the app is written', async () => {
  // The app holds a form of Customer (reconciled) and of Elsewhere (a table the spec never names), and a chart of Ticket and of Note. It holds nothing
  // of Hub yet, which the navigation lists and whose Main forms the build's write adds, or of Region, which only a lookup column names.
  const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer', 'new_elsewhere'], charts: ['new_ticket', 'new_note'] }));
  const warnings = [];
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
  const { calls } = mock;
  const named = ['new_customer', 'new_elsewhere', 'new_hub', 'new_note', 'new_ticket'];
  assert.ok(firstAppWrite(calls) > 0, 'the build writes the app');
  assert.deepStrictEqual(beforeApp(calls), [`tables ${named.join(', ')}`], 'one request before the first write that can publish the app, in name order');
  assert.deepStrictEqual(tablePublishes(calls), [named], 'the app is never named in it, and neither is Region (only a lookup\u2019s target)');
  assert.deepStrictEqual(readsOfAppComponents(calls), 3, 'the app\u2019s layer, its form components and its chart components: nothing else is read of it');
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), []);
});

// The forms the write adds are only those of a build that WRITES the app through the SDK. A build that publishes an existing app and leaves its
// sitemap alone (a changed-only re-upload of pages) adds none, so the navigation's tables are named only for what the app holds.
test('a build that does not write the existing app\u2019s sitemap adds no form to it, so the navigation\u2019s tables are named only when the app is proven to hold a form or chart of them', async () => {
  const quiet = writesChartDescriptions(rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] }));
  await runSdkBuild(publishSpec(), { sdk: quiet.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, changedOnly: { skipSitemapFinalize: true } });
  assert.deepStrictEqual(tablePublishes(quiet.calls), [CHANGED], 'Hub is not named: the app holds nothing of it and this build adds nothing');
  const writing = writesChartDescriptions(rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] }));
  await runSdkBuild(publishSpec(), { sdk: writing.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  assert.deepStrictEqual(tablePublishes(writing.calls), [NAMED], 'the same app and spec, with the sitemap written: Hub is named');
});

// The chart's description is a PATCH of the saved layer (the build never pushes an existing chart), and it was published only with the
// other changes at the end, after the app's own publish. Its table is published before the app now, whether or not the app holds it.
test('a chart description a rebuild writes is published with its table before the app, even when nothing else on that table changed and the app holds nothing of it', async () => {
  const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] }));
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  const { calls } = mock;
  const written = calls.findIndex((c) => c.name === 'updateRecord' && c.args[0] === 'savedqueryvisualization' && c.args[2].description === 'Notes per kind.');
  const published = calls.findIndex((c) => c.name === 'dataverse.post' && entitiesIn(c.args[1]).includes('new_note'));
  assert.ok(written >= 0, 'the description is written');
  assert.ok(published > written, 'and published afterwards');
  assert.ok(published < firstAppWrite(calls), 'before anything writes or publishes the app');
});

test('a chart description written on a table the reconcile also publishes goes out in that one request, and the table is not published twice', async () => {
  const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] }));
  const spec = publishSpec();
  spec.charts[0].description = 'Tickets by priority.'; // Ticket's view is reconciled, so its table is one the reconcile publishes
  await runSdkBuild(spec, { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  assert.ok(mock.calls.some((c) => c.name === 'updateRecord' && c.args[2].description === 'Tickets by priority.'), 'the description is written');
  assert.deepStrictEqual(beforeApp(mock.calls), [`tables ${NAMED.join(', ')}`]);
  assert.deepStrictEqual(tablePublishes(mock.calls), [NAMED]);
});

test('a build that does not write the existing app\u2019s sitemap and cannot read what the app holds says it published only what it changed, and claims nothing of the navigation', async () => {
  const mock = writesChartDescriptions(withRawPublish(publishingSdk({ envelope: true, appId: HELD_APP_ID })));
  const warnings = [];
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, changedOnly: { skipSitemapFinalize: true }, warn: (w) => warnings.push(String(w)) });
  assert.deepStrictEqual(tablePublishes(mock.calls), [CHANGED], 'what it changed, and no navigation table: nothing adds a form');
  const unread = warnings.filter((w) => /could not tell which tables/.test(w));
  assert.strictEqual(unread.length, 1, warnings.join('\n'));
  assert.match(unread[0], /so before the app's own publish it published only the tables this build changed\. Any other table/);
  assert.ok(!/navigation/.test(unread[0]));
});

// The count and the order are part of the contract: the 3 publishes of an unchanged rebuild are the tables, the app's finalize, and
// phase 8's envelope. Naming the tables the app holds must not add one when a rebuild already publishes the reconciled ones.
test('an unchanged rebuild sends the same three publishes as before, in the same order, the first now one request for the tables', async () => {
  const mock = rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] });
  const warnings = [];
  await runSdkBuild(makeSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
  assert.deepStrictEqual(publishRequests(mock.calls), [
    'tables new_customer, new_ticket',
    `one app ${HELD_APP_ID}`,
    `envelope form form-existing, view view-existing, app ${HELD_APP_ID}`,
  ]);
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), [], 'the app\u2019s components were read: there is nothing to say');
});

test('a rebuild with tables the reconcile does not publish sends the same number of publishes: the one before the app names them too', async () => {
  const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer', 'new_elsewhere'], charts: ['new_ticket'] }));
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  const requests = publishRequests(mock.calls);
  assert.strictEqual(requests.length, 3, requests.join(' | '));
  assert.strictEqual(requests[0], 'tables new_customer, new_elsewhere, new_hub, new_note, new_ticket');
  assert.match(requests[1], /^one app /, 'the app\u2019s own publish follows');
  assert.match(requests[2], new RegExp(`^envelope .* app ${HELD_APP_ID}$`), 'and phase 8 publishes the app last');
});

// What the app holds is a proof, not a guess: when it cannot be read, or not all of it can be identified, the request names what the build changed
// and what its write of the app adds — which no read is needed to know — and the build says which proof failed.
for (const [what, holds, said] of [
  ['cannot be read at all', undefined, /current layer of app '[0-9a-f-]+': HTTP 404/],
  ['cannot be fully identified', { forms: ['new_elsewhere'], charts: ['new_ticket'], hide: true }, /could not be fully identified \(no systemform record answered for/],
  ['cannot be told apart (one form answered with two tables)', { forms: ['new_elsewhere'], charts: ['new_ticket'], conflict: true }, /could not be fully identified \(the systemform answer for f6000000-0000-4000-8000-000000000001 names more than one table\)/],
]) {
  test(`a rebuild whose app's forms and charts ${what} publishes what it changed and what its write adds, once, and says which proof failed`, async () => {
    const mock = writesChartDescriptions(withRawPublish(publishingSdk({ envelope: true, appId: HELD_APP_ID }), { holds: holds && { forms: holds.forms, charts: holds.charts } }));
    if (holds && (holds.hide || holds.conflict)) {
      const get = mock.sdk.dataverse.get;
      mock.sdk.dataverse.get = async (url) => {
        const answered = await get(url);
        if (!url.startsWith('/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) return answered;
        return { ...answered, body: { value: holds.hide ? [] : [...answered.body.value, { formid: answered.body.value[0].formid, objecttypecode: 'new_other' }] } };
      };
    }
    const warnings = [];
    await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
    assert.deepStrictEqual(tablePublishes(mock.calls), [NAMED], 'the reconciled tables, the chart\u2019s and the navigation\u2019s, and no table the build cannot prove the app holds');
    assert.strictEqual(publishRequests(mock.calls).length, 3, 'the count does not change');
    const unread = warnings.filter((w) => /could not tell which tables/.test(w));
    assert.strictEqual(unread.length, 1, warnings.join('\n'));
    assert.match(unread[0], said);
    assert.match(unread[0], /so before the app's own publish it published only the tables this build changed and the navigation's tables, whose Main forms its own write of the app adds/);
    assert.ok(!/new_elsewhere|new_hub|new_region/.test(unread[0]), 'no table is named, so none can be taken for a recommendation');
    assert.ok(!/Publish (that|those|the)[^.]* in Power Apps/i.test(unread[0]));
  });
}

test('without --publish no table is published ahead of the app: the reconciles publish their own artifacts, as before, and the app\u2019s components are not read', async () => {
  const mock = rebuildOf({ forms: ['new_customer', 'new_elsewhere'], charts: ['new_ticket'] });
  await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: false, phases: RECONCILE_PHASES, genpageCli: noPages });
  assert.deepStrictEqual(tablePublishes(mock.calls), []);
  assert.strictEqual(mock.calls.filter((c) => c.name === 'publishArtifacts').length, 0, 'nothing is batched');
  assert.strictEqual(readsOfAppComponents(mock.calls), 0);
});

test('the app step waits until the tables are published: nothing writes or publishes the app while that request is outstanding', async () => {
  const mock = rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] });
  const post = mock.sdk.dataverse.post;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let held = 0;
  mock.sdk.dataverse.post = async (...args) => { held += 1; await gate; return post(...args); };
  const run = runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages });
  for (let i = 0; i < 2000 && held === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(held > 0, 'the tables are being published');
  for (let i = 0; i < 200; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(firstAppWrite(mock.calls), -1, 'nothing creates, pushes or publishes the app while that publish is outstanding');
  release();
  await run;
  assert.ok(firstAppWrite(mock.calls) > 0);
});

// What the build saved on the reconciled tables is owed to phase 8 until a publish phase pays it, whichever way the tables went out:
// a build that halts after them still hands those tables to its caller, which publishes them again once no retry follows.
test('a build that halts after the tables were published by name still owes the reconciled tables', async () => {
  const mock = withRawPublish(publishingSdk({ envelope: true }));
  const find = mock.sdk.findArtifact;
  mock.sdk.findArtifact = async (kind, identity) => (kind === 'app' ? null : find(kind, identity));
  mock.sdk.listArtifacts = async () => [];
  const create = mock.sdk.createArtifact;
  mock.sdk.createArtifact = (type, def) => { if (type === 'app') throw new Error('app create refused'); return create(type, def); };
  const halt = await runSdkBuild(makeSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages }).then(() => null, (e) => e);
  assert.ok(halt && halt.phase === 'app-shell', String(halt));
  assert.deepStrictEqual(tablePublishes(mock.calls), [['new_customer', 'new_ticket']], 'they were published before the app was attempted');
  assert.deepStrictEqual(halt.owedPublishes.map(([type, id]) => `${type} ${id}`).sort(), ['form form-existing', 'view view-existing']);
});

// If that request is refused nothing is assumed published. The reconciled tables go through the SDK as before, so a refusal of THEIRS
// still stops the build before the app. The others carry no such guarantee, so the build says plainly that its protection did not apply
// and what that leaves open — what THIS build saved on them, and the risk to a form the app holds there, each when it applies — and goes
// on: it must never fail a build that passed before.
for (const [how, answer, said] of [
  ['refused with a 400', () => ({ status: 400, body: null }), 'PublishXml answered HTTP 400'],
  ['refused with a 403', () => ({ status: 403, body: { error: { message: 'denied' } } }), 'PublishXml answered HTTP 403: denied'],
]) {
  test(`a PublishXml of the tables ${how}: the reconciled tables are published through the SDK, the others are warned about, and the build goes on`, async () => {
    const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer', 'new_hub'], charts: ['new_ticket', 'new_note'] }, { answer }));
    const warnings = [];
    const result = await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(beforeApp(mock.calls), ['tables new_customer, new_hub, new_note, new_ticket', 'envelope view view-existing, form form-existing'], 'the SDK publishes what the build reconciled');
    const line = warnings.find((w) => /could not publish tables new_hub, new_note before the app/.test(w));
    assert.ok(line, warnings.join('\n'));
    assert.ok(line.includes(`(${said})`), line);
    assert.match(line, /the protection the build gives what is saved on them did not apply/, 'it says plainly that the protection failed');
    // What this build wrote is named, and is not presented as a form someone else saved.
    assert.match(line, /This build saved the description of chart Notes By Kind on new_note; it goes out with the build's final publish, after the app's\./);
    assert.match(line, /Whether the app's publish holds back a chart's description saved before it has not been measured\./);
    // The table whose form the app holds carries the label risk, with the measured part and a hedge for the rest.
    assert.match(line, /The app holds forms of new_hub: a label someone saved on a form there and did not publish may stay unpublished once the app is published/);
    assert.match(line, /a later publish of the table does not release it/);
    assert.match(line, /may have to be saved again and then published with its table before the app\./);
    assert.ok(!/forms of [^:]*new_note/.test(line), 'a table the app holds a chart of and no form is not described as holding a form');
    assert.ok(!/run the build again\.$/.test(line), 'no promise that a later run repairs what the app\u2019s publish left out');
    assert.match(line, /or run the build again once the cause is cleared: it sends this request first again\.$/);
  });
}

// A PublishXml of the tables answered 500, or lost, may have run: the build stops there with it owed, and sends none of those tables
// again, through the SDK or in the final publish.
for (const [how, answer, why] of [
  ['answered 500', () => ({ status: 500, body: { error: { message: 'internal error' } } }), 'PublishXml answered HTTP 500'],
  ['lost to the network', () => { throw new Error('socket hang up'); }, 'PublishXml got no usable answer'],
]) {
  test(`a PublishXml of the tables ${how} stops the build owed before the app, and is not sent again`, async () => {
    const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer', 'new_hub'], charts: ['new_ticket', 'new_note'] }, { answer }));
    const halt = await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: () => {} }).then(() => null, (e) => e);
    assert.strictEqual(halt && halt.code, 'publish-owed', halt && halt.message);
    assert.strictEqual(halt.retry, 'never');
    assert.ok(halt.message.includes(`was sent and ${why}`), halt.message);
    assert.deepStrictEqual(tablePublishes(mock.calls), [['new_customer', 'new_hub', 'new_note', 'new_ticket']], 'the tables are published once');
    assert.deepStrictEqual(publishesIn(mock.calls), [], 'nothing else is published');
    assert.strictEqual(firstAppWrite(mock.calls), -1, 'the app is neither created, pushed nor published');
  });
}

test('a PublishXml of the tables that is refused names the navigation\u2019s tables its write of the app adds forms of, in the label risk, even when the app holds none of them yet', async () => {
  // Hub is only in the navigation and the app holds nothing of it: the build's write of the app is about to add its Main forms, and the request that
  // would have published them first was refused, so a label saved on one is exposed exactly as it is on a form the app already holds.
  const mock = writesChartDescriptions(rebuildOf({ forms: ['new_customer'], charts: ['new_ticket', 'new_note'] }, { answer: () => ({ status: 400, body: { error: { message: 'bad request' } } }) }));
  const warnings = [];
  const result = await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
  assert.strictEqual(result.ok, true);
  const line = warnings.find((w) => /could not publish tables new_hub, new_note before the app/.test(w));
  assert.ok(line, warnings.join('\n'));
  assert.match(line, /The app holds, or this build's write of it adds, forms of new_hub: a label someone saved on a form there and did not publish may stay unpublished once the app is published/);
  assert.ok(!/forms of [^:]*new_note/.test(line), 'a table the app holds a chart of and the build adds no form to is not described as holding one');
});

test('a PublishXml of the tables that is refused, and a refusal by the SDK of the reconciled tables too, stop the build before the app', async () => {
  const mock = rebuildOf({ forms: ['new_customer'], charts: ['new_ticket'] }, { answer: () => ({ status: 400, body: null }), outcome: (type, id) => (type === 'form' ? refusedPublish(type, id) : null) });
  const warnings = [];
  const halt = await runSdkBuild(publishSpec(), { sdk: mock.sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) }).then(() => null, (e) => e);
  assert.strictEqual(halt && halt.code, 'reconciled-publish-failed');
  assert.strictEqual(firstAppWrite(mock.calls), -1, 'the app is neither created, pushed nor published');
  assert.deepStrictEqual(warnings.filter((w) => /could not publish tables/.test(w)), [], 'the halt is what is reported');
});

test('an SDK with no raw client publishes the reconciled tables as it always did, sends no table publish, reads nothing of the app, and says nothing about it', async () => {
  const { sdk, calls } = publishingSdk({ envelope: true });
  const warnings = [];
  await runSdkBuild(publishSpec(), { sdk, apply: true, publish: true, phases: RECONCILE_PHASES, genpageCli: noPages, warn: (w) => warnings.push(String(w)) });
  assert.deepStrictEqual(publishRequests(calls.slice(0, firstAppWrite(calls))), ['envelope view view-existing, form form-existing']);
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), []);
});

// --- Tier 2.x: SDK fix uptake (AutoNumber primary, N:N sub-grids) + folded build steps ----
test('AutoNumber primary column flows to createTable.primaryColumnAutoNumberFormat', async () => {
  const spec = makeSpec();
  spec.entities[1].primaryAttribute.autoNumberFormat = 'WO-{SEQNUM:5}';
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const ct = find(calls, 'createTable').find((c) => c.args[0].schemaName === 'new_ticket');
  assert.strictEqual(ct.args[0].primaryColumnAutoNumberFormat, 'WO-{SEQNUM:5}');
  // a table without the format doesn't carry the option
  const other = find(calls, 'createTable').find((c) => c.args[0].schemaName === 'new_customer');
  assert.strictEqual(other.args[0].primaryColumnAutoNumberFormat, undefined);
});

test('formDef forces single-column sections for a field-heavy QuickCreate form', () => {
  const spec = makeSpec();
  const cust = spec.entities.find((e) => e.schemaName === 'new_customer');
  cust.columns = Array.from({ length: 8 }, (_, i) => ({ schemaName: `new_c${i}`, displayName: `C${i}`, type: 'Text' }));
  const main = compileFormIntent(spec, { entity: 'new_customer', name: 'M', formType: 'Main', layout: 'auto' });
  const qc = compileFormIntent(spec, { entity: 'new_customer', name: 'QC', formType: 'QuickCreate', layout: 'auto' });
  // New topology: tab → columns[0] → sections[0]
  assert.strictEqual(main.tabs[0].columns[0].sections[0].columns, 2, 'Main form is 2-column when field-heavy (>6 fields)');
  assert.strictEqual(qc.tabs[0].columns[0].sections[0].columns, 1, 'QuickCreate form is forced to a single column');
});

// Dataverse refuses a multi-column section on a Quick View form exactly as it does on a Quick Create one —
// live: "HTTP 400 … systemforms: Columns in a section must be set to '1'. Found '11'." for a Quick View whose
// auto layout went to two columns past six fields, which failed the build mid-run.
test('formDef forces single-column sections for a field-heavy QuickView form, auto and explicit', () => {
  const { sectionGridWidth } = require('../../../../../plugins/model-apps/engine/features/forms/artifact-intent.js');
  const spec = makeSpec();
  const cust = spec.entities.find((e) => e.schemaName === 'new_customer');
  cust.columns = Array.from({ length: 8 }, (_, i) => ({ schemaName: `new_c${i}`, displayName: `C${i}`, type: 'Text' }));
  const auto = compileFormIntent(spec, { entity: 'new_customer', name: 'Card', formType: 'QuickView', layout: 'auto' });
  const autoSection = auto.tabs[0].columns[0].sections[0];
  assert.strictEqual(autoSection.columns, 1, 'a field-heavy QuickView auto layout stays single-column');
  assert.ok(autoSection.rows.every((r) => r.cells.length === 1), 'one cell per row in a single-column section');
  const explicit = compileFormIntent(spec, { entity: 'new_customer', name: 'Card', formType: 'QuickView',
    tabs: [{ label: 'G', sections: [{ label: 'S', columns: 2, fields: ['new_name', 'new_c0', 'new_c1'] }] }] });
  assert.strictEqual(explicit.tabs[0].columns[0].sections[0].columns, 1, 'an authored two-column QuickView section is clamped to 1');
  assert.strictEqual(sectionGridWidth({ columns: 2 }, 'QuickView'), 1, 'verify judges a QuickView section by the same width');
  assert.strictEqual(sectionGridWidth({ columns: 2 }, 'Main'), 2, 'a Main form keeps its authored width');
});

test('formDef clamps an explicitly authored multi-column section to 1 for QuickCreate', () => {
  const spec = makeSpec();
  const qc = compileFormIntent(spec, { entity: 'new_customer', name: 'QC', formType: 'QuickCreate',
    tabs: [{ label: 'G', sections: [{ label: 'S', columns: 3, fields: ['new_name', 'new_tier'] }] }] });
  // New topology: tab → columns[0] → sections[0]
  assert.strictEqual(qc.tabs[0].columns[0].sections[0].columns, 1, 'authored 3-column section clamped to 1 on a QuickCreate form');
});

// --- Gap 3: auto-derive 1:N parent lookups into forms + default views ------------------------
// Walk the new topology (tab → columns[] → sections[]) to extract bound field names.
function autoFormFields(def) {
  return def.tabs.flatMap((t) => (t.columns || []).flatMap((col) =>
    col.sections.flatMap((s) => s.rows.flatMap((r) => r.cells.map((c) => c.control && c.control.fieldName).filter(Boolean)))));
}
const lookupSpec = () => ({
  solution: { uniqueName: 'S', publisherPrefix: 'new' },
  app: { name: 'A' },
  entities: [
    { schemaName: 'new_project', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] },
    { schemaName: 'new_task', primaryAttribute: { schemaName: 'new_name', displayName: 'Title' }, columns: [{ schemaName: 'new_priority', displayName: 'Priority', type: 'Text' }] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'new_project', referencing: 'new_task', lookup: { schemaName: 'new_ProjectId', displayName: 'Project' } },
  ],
});

test('formDef auto-layout places the 1:N parent lookup on the child form (lookups come from relationships[], not columns[])', () => {
  const def = compileFormIntent(lookupSpec(), { entity: 'new_task', name: 'Task', layout: 'auto' });
  assert.ok(autoFormFields(def).includes('new_projectid'), 'parent lookup new_projectid is auto-placed on the child form');
});

test('formDef auto-layout does NOT add a lookup on the parent side (parent has no lookup column)', () => {
  const def = compileFormIntent(lookupSpec(), { entity: 'new_project', name: 'Project', layout: 'auto' });
  assert.ok(!autoFormFields(def).includes('new_projectid'), 'the parent form has no child lookup');
});

test('defaultViewColumns includes the 1:N parent lookup (Gap 6); includeLookups:false gives the teardown reset set', () => {
  const spec = lookupSpec();
  const task = spec.entities.find((e) => e.schemaName === 'new_task');
  const cols = defaultViewColumns(spec, task).map((c) => c.name);
  assert.ok(cols.includes('new_projectid'), 'the parent lookup is surfaced on the built-in default views');
  assert.ok(cols.includes('new_priority'), 'scalar columns are still included');
  const scalar = defaultViewColumns(spec, task, { includeLookups: false }).map((c) => c.name);
  assert.ok(!scalar.includes('new_projectid'), 'includeLookups:false drops the lookup (what teardown resets the default views to)');
});

test('#2 defaultViewColumns never truncates a parent lookup even when scalars would fill the cap', () => {
  // A lookup-heavy table: 8 scalar columns + 1 parent lookup. Before #2, scalars filled the 6-extra cap
  // and the parent lookup was dropped. Now the lookup is guaranteed to land (scalars yield a slot).
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    entities: [
      { schemaName: 'new_project', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
      { schemaName: 'new_task', primaryAttribute: { schemaName: 'new_name' }, columns: [
        { schemaName: 'new_a', type: 'Text' }, { schemaName: 'new_b', type: 'Text' },
        { schemaName: 'new_c', type: 'Text' }, { schemaName: 'new_d', type: 'Text' },
        { schemaName: 'new_e', type: 'Text' }, { schemaName: 'new_f', type: 'Text' },
        { schemaName: 'new_g', type: 'Text' }, { schemaName: 'new_h', type: 'Text' },
      ] },
    ],
    relationships: [
      { type: 'OneToMany', referenced: 'new_project', referencing: 'new_task', lookup: { schemaName: 'new_ProjectId' } },
    ],
  };
  const task = spec.entities.find((e) => e.schemaName === 'new_task');
  const cols = defaultViewColumns(spec, task).map((c) => c.name);
  assert.ok(cols.includes('new_projectid'), 'the parent lookup is included despite 8 scalar columns');
  // still bounded (primary + up to DEFAULT_VIEW_MAX_EXTRA), and the lookup occupies one of the extra slots.
  assert.ok(cols.length <= 7, `stays within the cap (got ${cols.length})`);
  assert.strictEqual(cols[0], 'new_name', 'primary first');
});

test('an N:N sub-grid uses the ManyToMany relationship schema name', async () => {
  const spec = makeSpec();
  spec.entities.push({ schemaName: 'new_tag', displayName: 'Tag', primaryAttribute: { schemaName: 'new_label', displayName: 'Label' }, columns: [] });
  spec.relationships.push({ type: 'ManyToMany', entity1: 'new_customer', entity2: 'new_tag' });
  spec.views.push({ entity: 'new_tag', name: 'All Tags', columns: ['new_label'] });
  spec.forms[0].subgrids.push({ childEntity: 'new_tag', view: 'All Tags', label: 'Tags' });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  // Sub-grid is now a control cell added via addElement (generic SDK surface)
  const SUBGRID_CLS28 = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const normCls28 = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const subCtrls28 = find(calls, 'addElement')
    .flatMap((c) => cellsFromAdd(c.args[3]))
    .map((cell) => cell.control)
    .filter((ctrl) => ctrl && normCls28(ctrl.classId) === SUBGRID_CLS28);
  const sub = subCtrls28.find((ctrl) => ctrl.parameters.TargetEntityType === 'new_tag');
  assert.ok(sub, 'N:N sub-grid is placed on the form');
  assert.strictEqual(sub.parameters.RelationshipName, 'new_customer_new_tag');
});

test('a sub-grid with no explicit or built view falls back to the child default public view', async () => {
  const spec = makeSpec();
  // A child entity with NO custom view (common for a plain N:N target).
  spec.entities.push({ schemaName: 'new_tag', displayName: 'Tag', primaryAttribute: { schemaName: 'new_label', displayName: 'Label' }, columns: [] });
  spec.relationships.push({ type: 'ManyToMany', entity1: 'new_customer', entity2: 'new_tag' });
  spec.forms[0].subgrids.push({ childEntity: 'new_tag', label: 'Tags' }); // no `view`
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  // Sub-grid is now a control cell added via addElement (generic SDK surface)
  const SUBGRID_CLS29 = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const normCls29 = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const subCtrls29 = find(calls, 'addElement')
    .flatMap((c) => cellsFromAdd(c.args[3]))
    .map((cell) => cell.control)
    .filter((ctrl) => ctrl && normCls29(ctrl.classId) === SUBGRID_CLS29);
  const sub = subCtrls29.find((ctrl) => ctrl.parameters.TargetEntityType === 'new_tag');
  assert.ok(sub, 'sub-grid still placed (not skipped)');
  assert.ok(sub.parameters.ViewId, 'a view id was resolved from the default public view');
  assert.ok(has(calls, 'queryRecords'), 'the child default view was looked up');
});

test('a sub-grid whose child has no resolvable view at all is skipped, not fatal', async () => {
  const spec = makeSpec();
  spec.entities.push({ schemaName: 'new_tag', displayName: 'Tag', primaryAttribute: { schemaName: 'new_label', displayName: 'Label' }, columns: [] });
  spec.relationships.push({ type: 'ManyToMany', entity1: 'new_customer', entity2: 'new_tag' });
  spec.forms[0].subgrids.push({ childEntity: 'new_tag', label: 'Tags' });
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : []); // no default view exists
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, emit: (e) => events.push(e) });
  const sub = find(calls, 'addSubGrid').map((c) => c.args[1]).find((s) => s.targetEntity === 'new_tag');
  assert.strictEqual(sub, undefined, 'unresolvable sub-grid is dropped');
  assert.ok(events.some((e) => e.status === 'skip' && /sub-grid Tags/.test(e.label)), 'a skip was emitted for it');
});

test('#5 a sub-grid is placed in its OWN full-width (1-column) section, titled with the child display name', async () => {
  const spec = makeSpec();
  spec.entities.find((e) => e.schemaName === 'new_ticket').pluralName = 'Tickets';
  spec.forms[0].subgrids = [{ childEntity: 'new_ticket', view: 'Active Tickets' }]; // no explicit label
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const SUBGRID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const norm = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  // The sub-grid is added as a whole SECTION appended to a column's /sections array (not a cell
  // spliced into an existing field section's rows).
  const gridSection = find(calls, 'addElement')
    .filter((c) => /\/sections$/.test(c.args[2]))
    .map((c) => c.args[3])
    .find((sec) => sec && (sec.rows || []).some((r) => (r.cells || []).some((cell) => cell.control && norm(cell.control.classId) === SUBGRID)));
  assert.ok(gridSection, 'sub-grid is placed in its own section (appended to /sections)');
  assert.strictEqual(gridSection.columns, 1, 'the sub-grid section is full-width (1 column)');
  const ctrl = gridSection.rows[0].cells[0].control;
  assert.strictEqual(ctrl.parameters.TargetEntityType, 'new_ticket');
  assert.strictEqual(gridSection.label, 'Tickets', 'section title is the child plural display name, not the logical name');
  assert.strictEqual(ctrl.label, 'Tickets', 'control label is the display name too');
});

test('#5 subgrid label falls back to displayName when no pluralName, and an explicit label still wins', async () => {
  const SUBGRID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const norm = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const gridSectionFor = (calls) => find(calls, 'addElement')
    .filter((c) => /\/sections$/.test(c.args[2]))
    .map((c) => c.args[3])
    .find((sec) => sec && (sec.rows || []).some((r) => (r.cells || []).some((cell) => cell.control && norm(cell.control.classId) === SUBGRID)));

  // No pluralName -> singular displayName ('Ticket').
  const s1 = makeSpec();
  s1.forms[0].subgrids = [{ childEntity: 'new_ticket', view: 'Active Tickets' }];
  const m1 = mockSdk();
  await runSdkBuild(s1, { sdk: m1.sdk, apply: true });
  assert.strictEqual(gridSectionFor(m1.calls).label, 'Ticket', 'falls back to the singular display name');

  // Explicit label overrides everything.
  const s2 = makeSpec();
  s2.entities.find((e) => e.schemaName === 'new_ticket').pluralName = 'Tickets';
  s2.forms[0].subgrids = [{ childEntity: 'new_ticket', view: 'Active Tickets', label: 'Open Work' }];
  const m2 = mockSdk();
  await runSdkBuild(s2, { sdk: m2.sdk, apply: true });
  assert.strictEqual(gridSectionFor(m2.calls).label, 'Open Work', 'explicit label wins');
});

test('Gap 7: forms[].autoSubgrids adds a sub-grid for each child relationship not already declared', async () => {
  const spec = makeSpec();
  const custForm = spec.forms.find((f) => f.entity === 'new_customer');
  custForm.autoSubgrids = true;
  custForm.subgrids = []; // no explicit sub-grids — the auto pass supplies them
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  // Sub-grid is now a control cell added via addElement (generic SDK surface)
  const SUBGRID_CLS31 = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
  const normCls31 = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const subCtrls31 = find(calls, 'addElement')
    .flatMap((c) => cellsFromAdd(c.args[3]))
    .map((cell) => cell.control)
    .filter((ctrl) => ctrl && normCls31(ctrl.classId) === SUBGRID_CLS31);
  const sub = subCtrls31.find((ctrl) => ctrl.parameters.TargetEntityType === 'new_ticket');
  assert.ok(sub, 'a sub-grid for the child (new_ticket) was auto-added to the parent form');
  assert.strictEqual(sub.parameters.RelationshipName, 'new_customer_new_ticket');
});

test('a junction sample row binds multiple parents via $parents', async () => {
  const spec = {
    solution: { uniqueName: 'J', displayName: 'J', publisherPrefix: 'new' }, app: { name: 'J', description: '' },
    entities: [
      { schemaName: 'new_wo', displayName: 'WO', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'new_tech', displayName: 'Tech', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'new_assign', displayName: 'Assign', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] },
    ],
    relationships: [
      { type: 'OneToMany', referenced: 'new_wo', referencing: 'new_assign', lookup: { schemaName: 'new_woid', displayName: 'WO' } },
      { type: 'OneToMany', referenced: 'new_tech', referencing: 'new_assign', lookup: { schemaName: 'new_techid', displayName: 'Tech' } },
    ],
    views: [], charts: [], forms: [], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'new_wo', title: 'Work orders' }] }] }] },
    sampleData: {
      new_wo: [{ new_name: 'WO1' }], new_tech: [{ new_name: 'T1' }],
      new_assign: [{ new_name: 'A1', $parents: [{ entity: 'new_wo', match: { new_name: 'WO1' } }, { entity: 'new_tech', match: { new_name: 'T1' } }] }],
    },
  };
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true });
  const call = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_assign');
  const rec = call.args[0][0].records[0];
  assert.deepStrictEqual(rec.binds, [
    { navProperty: 'new_woid', parentEntity: 'new_wo', parentIndex: 0 },
    { navProperty: 'new_techid', parentEntity: 'new_tech', parentIndex: 0 },
  ]);
  assert.strictEqual(rec.body.$parents, undefined);
});

test('a sample row sets a custom status reason (statecode + captured statuscode value)', async () => {
  const spec = makeSpec();
  spec.entities[1].statusReasons = [{ label: 'Escalated', state: 'Active' }];
  spec.sampleData.new_ticket[0].statusReason = 'Escalated';
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true });
  const rec = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_ticket').args[0][0].records[0];
  assert.strictEqual(rec.body.statuscode, 100000001, 'value captured from insertStatusValue');
  assert.strictEqual(rec.body.statecode, 0, 'Active state');
  assert.strictEqual(rec.body.statusReason, undefined, 'sentinel stripped from the body');
});

// --- Live-build hardening: global-choice sample labels, alt-key idempotency, status guard ---

test('a global-choice sample value is resolved from its label to the option int', async () => {
  const spec = makeSpec();
  spec.globalChoices = [{ name: 'new_tierset', displayName: 'Tier', options: ['Platinum', 'Gold', 'Silver', 'Bronze'] }];
  // make new_customer.new_tier a GLOBAL choice (makeSpec ships it inline) and set a label.
  spec.entities[0].columns[0] = { schemaName: 'new_tier', displayName: 'Tier', type: 'Choice', globalChoice: 'new_tierset' };
  spec.sampleData.new_customer[0].new_tier = 'Silver';
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true });
  const rec = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_customer').args[0][0].records[0];
  assert.strictEqual(rec.body.new_tier, 100000002, 'global-choice label resolved to 100000000+index');
});

test('alt-key creation is idempotent: an already-exists error is a skip, not a halt', async () => {
  const spec = makeSpec();
  spec.entities[0].alternateKeys = [{ schemaName: 'new_namekey', displayName: 'Name Key', columns: ['new_name'] }];
  const { sdk, calls } = mockSdk({ altKeyExists: true });
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, emit: (e) => events.push(e) }); // must NOT throw
  assert.ok(has(calls, 'createAlternateKey'), 'createAlternateKey was attempted');
  assert.ok(events.some((e) => e.status === 'skip' && /alt key new_customer\.new_namekey \(exists\)/.test(e.label)), 'duplicate alt key emits a skip');
  assert.ok(has(calls, 'createArtifact'), 'the build continued past the duplicate alt key');
});

test('status reasons are idempotent: an already-exists insert is skipped (no halt), value still captured', async () => {
  const spec = makeSpec();
  spec.entities[1].statusReasons = [{ label: 'Escalated', state: 'Active' }];
  spec.sampleData.new_ticket[0].statusReason = 'Escalated';
  const { sdk, calls } = mockSdk({ statusExists: true });
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true, emit: (e) => events.push(e) }); // must NOT throw
  assert.ok(events.some((e) => e.status === 'skip' && /status reason new_ticket: Escalated \(exists\)/.test(e.label)), 'duplicate status reason emits a skip');
  const rec = find(calls, 'seedRecordGraph').find((c) => c.args[0][0].entityLogical === 'new_ticket').args[0][0].records[0];
  assert.strictEqual(rec.body.statuscode, 100000000, 'pinned value captured even when the insert was skipped');
  assert.strictEqual(rec.body.statecode, 0);
});

test('status reasons pin a deterministic value (passed explicitly so re-runs are idempotent)', async () => {
  const spec = makeSpec();
  spec.entities[1].statusReasons = [{ label: 'Escalated', state: 'Active' }, { label: 'On Hold', state: 'Active' }];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const vals = find(calls, 'insertStatusValue').map((c) => c.args[1].value);
  assert.deepStrictEqual(vals, [100000000, 100000001], 'explicit publisher-range values, indexed per entity');
});

test('quick-create / quick-view forms build with their formType; Notes stays on Main only', async () => {
  const spec = makeSpec();
  spec.entities[1].hasNotes = true; // new_ticket
  spec.forms.push(
    { entity: 'new_ticket', name: 'Ticket', formType: 'Main', layout: 'auto' },
    { entity: 'new_ticket', name: 'Ticket Quick Create', formType: 'QuickCreate', layout: 'auto' },
    { entity: 'new_ticket', name: 'Ticket Card', formType: 'QuickView', layout: 'auto' }
  );
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const formDefs = find(calls, 'createArtifact').filter((c) => c.args[0] === 'form').map((c) => c.args[1]);
  const byName = (n) => formDefs.find((d) => d.name === n);
  assert.strictEqual(byName('Customer').formType, 'Main', 'default form type is Main');
  assert.strictEqual(byName('Ticket Quick Create').formType, 'QuickCreate');
  assert.strictEqual(byName('Ticket Card').formType, 'QuickView');
  // Notes check: map form name → form id (idc increments per createArtifact + createWebResource in mock)
  // then look at addElement('/tabs', tab) calls to find the Notes section in the new topology.
  let idcCount = 0;
  const formIdByName = {};
  for (const c of calls) {
    if (c.name === 'createArtifact') { idcCount++; if (c.args[0] === 'form') formIdByName[c.args[1].name] = `form-${idcCount}`; }
    else if (c.name === 'createWebResource') idcCount++;
  }
  const formHasNotes = (name) => {
    const fid = formIdByName[name];
    return find(calls, 'addElement').some((c) =>
      c.args[0] === 'form' && c.args[1] === fid && c.args[2] === '/tabs' &&
      (c.args[3].columns || []).some((col) => (col.sections || []).some((s) => s.name === 'section_notes'))
    );
  };
  assert.ok(formHasNotes('Ticket'), 'Main form carries the Notes section');
  assert.ok(!formHasNotes('Ticket Quick Create'), 'QuickCreate form has no Notes section');
  assert.ok(!formHasNotes('Ticket Card'), 'QuickView form has no Notes section');
});

test('commands: a functional button is built with a JS on-click action + static visibility', async () => {
  const spec = makeSpec();
  spec.webResources = [{ name: 'new_ticket.js', type: 'js', content: 'var T={escalate:function(){}};' }];
  spec.commands = [
    { entity: 'new_ticket', label: 'Escalate', location: 'MainTab', library: 'new_ticket.js', function: 'T.escalate', disabled: true },
  ];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const cmd = find(calls, 'createArtifact').find((c) => c.args[0] === 'command');
  assert.ok(cmd, 'command artifact created');
  const def = cmd.args[1];
  assert.strictEqual(def.entityLogicalName, 'new_ticket');
  const ctrl = def.commandBars[0].groups[0].controls[0];
  assert.strictEqual(def.commandBars[0].location, 'MainTab');
  assert.strictEqual(def.commandBars[0].groups[0].title, '', 'loose-controls group (empty title) — no parentless group row');
  assert.strictEqual(def.commandBars[0].groups[0].id, '', 'loose group carries an empty id (emitted as loose controls)');
  assert.strictEqual(ctrl.label, 'Escalate');
  assert.strictEqual(ctrl.command, ctrl.id, 'command references its own appactionid');
  assert.strictEqual(ctrl.action.type, 'javascript');
  assert.strictEqual(ctrl.action.functionName, 'T.escalate');
  assert.ok(ctrl.action.webResourceId, 'on-click resolved to the created web-resource id');
  assert.strictEqual(ctrl.disabled, true);
  assert.ok(find(calls, 'pushArtifact').some((c) => c.args[0] === 'command'), 'command pushed');
});

// The seam every build the CLI runs has for a dashboard's create (helpers/gated-dashboards.js): a build over the mock SDK without it sends
// no dashboard create (a test below pins that). `rows`: formid → { saved, published }; a later build over the same organisation and
// workspace is given the same `rows` and `appDir`.
function gatedDashboards(mockOpts = {}, { appDir = makeTempDir('sdkb-dash-'), rows = new Map() } = {}) {
  const run = mockSdk({ ...mockOpts, dashboardGuids: true });
  const seam = createGatedDashboards({ rows });
  seam.install(run.sdk, (t, id) => run.calls.push({ name: 'pushArtifact', args: [t, id] }));
  return { ...run, rows, runOpts: { ...seam.runOpts, appDir } };
}

test('dashboards: chart + list tiles resolve the created view/visualization ids', async () => {
  const spec = makeSpec(); // has view "Active Tickets" + chart "By Priority" on new_ticket
  spec.dashboards = [
    { name: 'Ops', tiles: [
      { type: 'chart', chart: 'By Priority', view: 'Active Tickets' },
      { type: 'list', view: 'Active Tickets', name: 'Recent' },
    ] },
  ];
  const { sdk, calls, runOpts } = gatedDashboards();
  await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  const dash = find(calls, 'createArtifact').find((c) => c.args[0] === 'dashboard');
  assert.ok(dash && dash.args[1].name === 'Ops', 'dashboard artifact created');
  // Dashboard tiles are now added via addElement('/components', dashboardComponent(...))
  const tileComps = find(calls, 'addElement')
    .filter((c) => c.args[0] === 'dashboard' && c.args[2] === '/components')
    .map((c) => c.args[3]);
  assert.strictEqual(tileComps.length, 2);
  const chart = tileComps.find((t) => t.type === 'chart');
  assert.strictEqual(chart.parameters.TargetEntityType, 'new_ticket', 'entity derived from the view');
  assert.ok(chart.parameters.ViewId, 'view id resolved');
  // `VisualizationId`, NOT `ChartId`. This assertion previously named the wrong parameter, so the
  // suite agreed with a bug that failed the whole dashboards phase on a real environment with a
  // 400: "The element 'parameters' has invalid child element 'ChartId'". A mock cannot validate
  // FormXML against the platform schema, so the wire NAME has to be pinned explicitly here.
  assert.ok(chart.parameters.VisualizationId, 'chart visualization id resolved');
  assert.strictEqual(chart.parameters.ChartId, undefined,
    'the rejected `ChartId` spelling is not emitted (it is not a legal <parameters> child)');
  const list = tileComps.find((t) => t.type === 'list');
  assert.strictEqual(list.name, 'Recent');
  assert.ok(list.parameters.ViewId);
  // added to the solution as a systemform (60) and pushed
  assert.ok(find(calls, 'pushArtifact').some((c) => c.args[0] === 'dashboard'));
  assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 60));
});

// A tile's height is its rowspan, and the app draws a one-row tile as its title bar alone, so a tile the spec does not
// size is built 12 rows tall whatever its kind, and a size the spec states reaches the payload as written. The cells the
// real bundle writes are read in dashboard-roundtrip.test.js; this drives the dashboards phase itself.
test('dashboards: a tile the spec does not size is built 12 rows by 1 column, and an authored size is kept', async () => {
  const spec = makeSpec();
  spec.dashboards = [
    { name: 'Ops', tiles: [
      { type: 'chart', chart: 'By Priority', view: 'Active Tickets' },
      { type: 'list', view: 'Active Tickets', name: 'Recent' },
      { type: 'iframe', url: 'https://contoso.com/map', name: 'Map' },
      { type: 'list', view: 'Active Tickets', name: 'Wide', colspan: 2, rowspan: 6 },
      { type: 'list', view: 'Active Tickets', name: 'Strip', rowspan: 1 },
    ] },
  ];
  const { sdk, calls, runOpts } = gatedDashboards();
  await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  const sizes = find(calls, 'addElement')
    .filter((c) => c.args[0] === 'dashboard' && c.args[2] === '/components')
    .map((c) => [c.args[3].name, c.args[3].rowspan, c.args[3].colspan]);
  assert.deepStrictEqual(sizes, [['By Priority', 12, 1], ['Recent', 12, 1], ['Map', 12, 1], ['Wide', 6, 2], ['Strip', 1, 1]]);
});

test('app-shell: a live sitemap target absent from the gate approval halts before the app push', async () => {
  const spec = makeSpec();
  const existingSitemap = { areas: [{ groups: [{ subAreas: [
    { entity: 'new_customer', title: 'Customers' },
    { entity: 'new_ticket', title: 'Tickets' },
    { entity: 'new_late', title: 'Late table' },
  ] }] }] };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap });
  await assert.rejects(
    runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'app-shell'], authorizedSitemapRemovals: new Set(['entity:new_ticket']) }),
    (err) => err && /entity:new_late/.test(err.message) && /appeared after the run's approval/.test(err.message)
  );
  assert.ok(!find(calls, 'pushArtifact').some((c) => c.args[0] === 'app'), 'the app is not pushed after an unapproved sitemap removal appears');
});

// Descriptions must survive the BUILD, not just the def builder. A def-builder unit test cannot see
// a phase that constructs its own createArtifact payload inline and forgets to forward the field —
// which is exactly what both of these did before they were wired.
test('descriptions: a form and a dashboard are CREATED with the authored description', async () => {
  const spec = makeSpec();
  spec.forms[0].description = 'Primary intake form for support agents.';
  spec.dashboards = [{ name: 'Ops', description: 'At-a-glance queue health.', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk, calls, runOpts } = gatedDashboards();
  await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  const form = find(calls, 'createArtifact').find((c) => c.args[0] === 'form');
  assert.strictEqual(form.args[1].description, 'Primary intake form for support agents.');
  const dash = find(calls, 'createArtifact').find((c) => c.args[0] === 'dashboard');
  assert.strictEqual(dash.args[1].description, 'At-a-glance queue health.');
});

test('descriptions: a form and a dashboard with none OMIT the key (a rebuild must never blank one)', async () => {
  // Sending `description: ''` would erase whatever a maker typed in the UI on the next rebuild.
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk, calls, runOpts } = gatedDashboards();
  await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  const form = find(calls, 'createArtifact').find((c) => c.args[0] === 'form');
  assert.ok(!('description' in form.args[1]), 'form payload omits description');
  const dash = find(calls, 'createArtifact').find((c) => c.args[0] === 'dashboard');
  assert.ok(!('description' in dash.args[1]), 'dashboard payload omits description');
});

test('dashboards: an existing dashboard is reused (no duplicate) and reported in result.created', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk, calls } = mockSdk({ existingDashboards: ['Ops'] });
  const result = await runSdkBuild(spec, { sdk, apply: true });
  // The old code create-duplicated every run; the reconcile must NOT create when one already exists.
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'no duplicate dashboard created');
  // The existing id is still threaded into result.created so downstream references resolve.
  assert.strictEqual(result.created.dashboards.Ops, 'dashboard-existing-Ops');
  assert.ok(find(calls, 'resolveArtifact').some((c) => c.args[0] === 'dashboard' && c.args[1].name === 'Ops'), 'discovered via resolveArtifact');
});

// AB#6726727: a downloaded dashboard carries the id it was read from (dashboards[].dashboardId), and the
// build binds it by that id first. Renamed in the designer since, the spec's name finds nothing — and the
// name path would then create a SECOND dashboard under the old name and point the nav entry at it.
const PINNED_DASH = '280948ec-7bbb-5279-b106-2bdd09451a3a';
const answerPinned = (sdk, rows) => {
  const base = sdk.queryRecords;
  sdk.queryRecords = async (entity, o) => {
    const m = entity === 'systemform' && /^formid eq ([0-9a-f-]{36})$/.exec((o && o.filter) || '');
    if (m) return rows[m[1]] ? [rows[m[1]]] : [];
    return base(entity, o);
  };
  return sdk;
};
const pinnedSpec = (pin = PINNED_DASH) => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Command Center - Event operations', dashboardId: pin, tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  return spec;
};

test('dashboards: a pinned dashboardId is reused after a rename, and the name difference is reported', async () => {
  const { sdk, calls } = mockSdk();
  answerPinned(sdk, { [PINNED_DASH]: { formid: PINNED_DASH, name: 'Event operations', type: 0 } });
  const warnings = [];
  const result = await runSdkBuild(pinnedSpec(`{${PINNED_DASH.toUpperCase()}}`), { sdk, apply: true, warn: (m) => warnings.push(m) });
  assert.strictEqual(result.created.dashboards['Command Center - Event operations'], PINNED_DASH);
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'no second, stale-named dashboard');
  assert.ok(!find(calls, 'resolveArtifact').some((c) => c.args[0] === 'dashboard'), 'bound by id — the name is not looked up');
  assert.ok(warnings.some((w) => /is now named 'Event operations'.*set the spec's name to 'Event operations'/.test(w)), JSON.stringify(warnings));
  // Same name: nothing to report.
  const quiet = [];
  const { sdk: sdk2 } = mockSdk();
  answerPinned(sdk2, { [PINNED_DASH]: { formid: PINNED_DASH, name: 'COMMAND CENTER - EVENT OPERATIONS ', type: 0 } });
  await runSdkBuild(pinnedSpec(), { sdk: sdk2, apply: true, warn: (m) => quiet.push(m) });
  assert.ok(!quiet.some((w) => /is now named/.test(w)), 'a name Dataverse compares equal is the same name');
});

test('dashboards: a pin this environment does not have falls back to the name (a spec downloaded elsewhere)', async () => {
  const spec = pinnedSpec();
  spec.dashboards[0].name = 'Ops';
  const { sdk, calls } = mockSdk({ existingDashboards: ['Ops'] });
  answerPinned(sdk, {});
  const result = await runSdkBuild(spec, { sdk, apply: true });
  assert.strictEqual(result.created.dashboards.Ops, 'dashboard-existing-Ops');
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'));
});

test('dashboards: a pin that names a form, not a dashboard, halts instead of wiring the nav entry to it', async () => {
  const { sdk, calls } = mockSdk();
  answerPinned(sdk, { [PINNED_DASH]: { formid: PINNED_DASH, name: 'Account', type: 2 } });
  await assert.rejects(runSdkBuild(pinnedSpec(), { sdk, apply: true }), /dashboardId 280948ec-7bbb-5279-b106-2bdd09451a3a is a type-2 form, not a dashboard/);
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'));
});

// The build never applies tile edits to a dashboard that exists — it reuses the dashboard as it is — so a dashboard an
// earlier version built keeps its one-row tiles when the default tile height changes. A rebuild adds no tile and pushes
// nothing, whether it finds the dashboard by name or by the id a download recorded.
test('dashboards: a rebuild does not resize the tiles of a dashboard that already exists', async () => {
  const touched = (calls) => ['addElement', 'updateElement', 'removeElement', 'pushArtifact']
    .flatMap((name) => find(calls, name))
    .filter((c) => c.args[0] === 'dashboard');
  const byName = makeSpec();
  byName.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const named = mockSdk({ existingDashboards: ['Ops'] });
  await runSdkBuild(byName, { sdk: named.sdk, apply: true });
  assert.deepStrictEqual(touched(named.calls), [], 'a dashboard found by name is reused as it is');
  const pinned = mockSdk();
  answerPinned(pinned.sdk, { [PINNED_DASH]: { formid: PINNED_DASH, name: 'Command Center - Event operations', type: 0 } });
  await runSdkBuild(pinnedSpec(), { sdk: pinned.sdk, apply: true });
  assert.deepStrictEqual(touched(pinned.calls), [], 'a dashboard found by its pinned id is reused as it is');
});

// Names are neither unique nor compared exactly, so the lookup can return several dashboards. Reusing
// the first one returned silently bound the app to an arbitrary one — possibly another app's. The app's
// own is the one its solution holds; when that does not single one out the build halts, creating nothing.
test('dashboards: several dashboards matching the name halt the build unless the solution singles one out', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const halts = [
    ['no solution to ask', { existingDashboards: ['Ops', 'Ops'] }, /cannot say which is its own/],
    ['none in the solution', { existingDashboards: [{ id: 'd-1', name: 'Ops' }, { id: 'd-2', name: 'Ops' }], solutionExists: true, dashboardsInSolution: [] }, /none of them is in this app's solution/],
    ['two in the solution', { existingDashboards: [{ id: 'd-1', name: 'Ops' }, { id: 'd-2', name: 'Ops' }], solutionExists: true, dashboardsInSolution: ['d-1', 'd-2'] }, /2 of them are in this app's solution/],
  ];
  for (const [what, opts, why] of halts) {
    const { sdk, calls } = mockSdk(opts);
    await assert.rejects(runSdkBuild(spec, { sdk, apply: true }), (err) => /2 dashboards in this environment match the name 'Ops'/.test(err.message) && why.test(err.message) && /Rename or delete the extra ones/.test(err.message), what);
    assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), `${what}: no dashboard is created beside them`);
  }
});

test('dashboards: among several same-named dashboards the build reuses the one its solution holds', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  // The foreign one is returned FIRST, so the old "reuse existing[0]" would have adopted it.
  const { sdk, calls } = mockSdk({ existingDashboards: [{ id: 'd-foreign', name: 'Ops' }, { id: 'd-ours', name: 'Ops' }], solutionExists: true, dashboardsInSolution: ['d-ours'] });
  const result = await runSdkBuild(spec, { sdk, apply: true });
  assert.strictEqual(result.created.dashboards.Ops, 'd-ours');
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'reused, not duplicated');
});

// A LONE match is still reused: a downloaded app's dashboard may never have joined the solution the
// download recovered. But when the solution does not hold it, nothing proves it is this app's rather than
// another app's namesake, so the build says so — never when the solution holds it, when there is no real
// solution to ask, or when the read fails.
test('dashboards: a lone same-named dashboard outside the solution is reused, with a warning', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const lone = [{ id: 'd-1', name: 'Ops' }];
  for (const [what, opts, warned, failRead] of [
    ['outside the solution', { existingDashboards: lone, solutionExists: true, dashboardsInSolution: [] }, true],
    ['in the solution', { existingDashboards: lone, solutionExists: true, dashboardsInSolution: ['d-1'] }, false],
    ['no solution to ask', { existingDashboards: lone }, false],
    ['a membership read that fails', { existingDashboards: lone, solutionExists: true, dashboardsInSolution: [] }, false, true],
  ]) {
    const { sdk, calls } = mockSdk(opts);
    if (failRead) {
      const query = sdk.queryRecords;
      sdk.queryRecords = async (set, q) => { if (set === 'solutioncomponent') throw new Error('read refused'); return query(set, q); };
    }
    const warnings = [];
    const result = await runSdkBuild(spec, { sdk, apply: true, warn: (m) => warnings.push(m) });
    assert.strictEqual(result.created.dashboards.Ops, 'd-1', `${what}: reused`);
    assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), `${what}: not duplicated`);
    assert.strictEqual(warnings.some((w) => /dashboard "Ops": the one dashboard with this name is not in this app's solution/.test(w)), warned, `${what}: ${JSON.stringify(warnings)}`);
  }
});

// The vendored name lookup reads one page of ten, in no defined order, so with more matches the app's
// own dashboard can sort beyond it — and reuse, verify and teardown would all decide without it. A full
// page is re-read in full, and membership is then asked in bounded chunks.
test('dashboards: a full lookup page is re-read in full, so the app\'s own cannot hide beyond it', async () => {
  const { findDashboardsByName, dashboardsInSolution } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const foreign = Array.from({ length: 10 }, (_, i) => ({ id: `d-foreign-${i}`, name: 'Ops' }));
  const all = [...foreign, { id: 'd-ours', name: 'Ops' }];
  const asRows = () => all.map((d) => ({ formid: d.id, name: d.name }));
  const reads = [];
  const sdkWith = (page) => ({
    resolveArtifact: async () => page,
    queryRecords: async (set, q) => { reads.push(q); return set === 'systemform' ? asRows() : []; },
  });
  assert.deepStrictEqual(await findDashboardsByName(sdkWith(foreign.slice(0, 3)), 'Ops'), foreign.slice(0, 3), 'a short page is the whole set');
  assert.strictEqual(reads.length, 0, 'and needs no second read');
  assert.deepStrictEqual((await findDashboardsByName(sdkWith(foreign), 'Ops')).map((d) => d.id), all.map((d) => d.id), 'a full page is re-read in full');
  assert.strictEqual(reads.length, 1);
  assert.strictEqual(reads[0].paginate, true);
  assert.strictEqual(reads[0].top, undefined, 'uncapped');
  assert.strictEqual(reads[0].filter, "type eq 0 and name eq 'Ops'");
  reads.length = 0;
  await findDashboardsByName({ queryRecords: sdkWith([]).queryRecords }, 'Ops');
  assert.strictEqual(reads.length, 1, 'a reader without resolveArtifact (verify\'s) always reads in full');

  const ids = Array.from({ length: 30 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
  const chunks = [];
  const members = await dashboardsInSolution({
    queryRecords: async (set, q) => {
      if (set === 'solution') return [{ solutionid: 'sol-1' }];
      chunks.push((q.filter.match(/objectid eq /g) || []).length);
      return [ids[3], ids[27]].filter((id) => q.filter.includes(`objectid eq ${id}`)).map((objectid) => ({ objectid }));
    },
  }, 'ContosoSln', ids);
  assert.deepStrictEqual(chunks, [25, 5], 'membership is asked in bounded chunks');
  assert.deepStrictEqual([...members].sort(), [ids[3], ids[27]].sort(), 'and members from every chunk are kept');

  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk } = mockSdk({ existingDashboards: foreign, solutionExists: true, dashboardsInSolution: ['d-ours'] });
  const query = sdk.queryRecords;
  sdk.queryRecords = async (set, q) => (set === 'systemform' && q && q.paginate ? asRows() : query(set, q));
  const result = await runSdkBuild(spec, { sdk, apply: true });
  assert.strictEqual(result.created.dashboards.Ops, 'd-ours', 'the build reuses its own from beyond the first page');
});

test('dashboards: a new dashboard is still created + pushed + added to the solution', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk, calls, rows, runOpts } = gatedDashboards(); // nothing pre-exists
  const result = await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  assert.ok(find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'dashboard created when absent');
  assert.ok(find(calls, 'pushArtifact').some((c) => c.args[0] === 'dashboard'), 'dashboard pushed');
  assert.ok(result.created.dashboards.Ops, 'created id recorded');
  assert.ok(rows.get(result.created.dashboards.Ops).published, 'and published');
  assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 60 && c.args[0].componentId === result.created.dashboards.Ops), 'and added to the solution');
});

// A build over an SDK whose requests do not pass the publication barrier (a direct caller's own client) cannot write the record entry
// that must be read back before a create leaves, so the create is not sent: the artifact is made locally, nothing is pushed or added.
test('dashboards: a build whose client the publication barrier does not gate sends no dashboard create, and says so', async () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const { sdk, calls } = mockSdk();
  let error = null;
  await runSdkBuild(spec, { sdk, apply: true }).catch((e) => { error = e; });
  assert.match(String(error && error.message), /The create for dashboard "Ops" was not sent: this build cannot record it before it is sent \(its requests do not pass the publication barrier\)\./);
  assert.ok(find(calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'the local artifact is made');
  assert.ok(!find(calls, 'pushArtifact').some((c) => c.args[0] === 'dashboard'), 'nothing is pushed');
  assert.ok(!find(calls, 'addSolutionComponent').some((c) => /^dashboard-/.test(c.args[0].componentId)), 'nothing is added');
});

// Solution membership is the only later proof that a dashboard is this app's. A dashboard whose add to the solution failed was once
// deleted again; no build deletes a dashboard now (host/dashboard-plain-publication.js). The row stays, published, and so does its record
// entry, which notes the add as uncertain: the next build reads membership and adds it, under the same id, without a second create.
test('dashboards: a dashboard the build cannot add to its solution is kept with its record, and the next build adds it', async () => {
  const { isTransientHalt } = require(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  const appDir = makeTempDir('sdkb-dash-');
  const rows = new Map();
  // The solution exists and does not hold the dashboard: the add that failed did not land.
  const org = { solutionExists: true, dashboardsInSolution: [] };
  const first = gatedDashboards(org, { appDir, rows });
  const add = first.sdk.addSolutionComponent;
  const busy = Object.assign(new Error('HTTP 503 Service Unavailable'), { statusCode: 503 });
  first.sdk.addSolutionComponent = async (o) => { if (o.componentType === 60 && rows.has(o.componentId)) throw busy; return add(o); };
  first.sdk.deleteRemoteArtifact = async (t, id) => { first.calls.push({ name: 'deleteRemoteArtifact', args: [t, id] }); };
  let error = null;
  await runSdkBuild(spec, { sdk: first.sdk, apply: true, ...first.runOpts }).catch((e) => { error = e; });
  const [id] = [...rows.keys()];
  assert.ok(error && id, 'the build halts after the create');
  assert.match(error.message, new RegExp(`dashboard "Ops" was created \\(${id}\\) but could not be added to solution '[^']+' \\(HTTP 503 Service Unavailable\\)\\. It was not removed: its record is kept, and the next build checks whether it is in the solution and adds it if not\\.`));
  assert.deepStrictEqual(find(first.calls, 'deleteRemoteArtifact'), [], 'nothing is deleted');
  assert.ok(rows.get(id).published, 'it was published before the add');
  // Was auto-retried while the undo left nothing behind; now a dashboard outside the solution is left, so the halt is the maker's (a refusal).
  assert.strictEqual(isTransientHalt(error), false, 'a dashboard left outside the solution is not re-run on its own');

  const second = gatedDashboards(org, { appDir, rows });
  const result = await runSdkBuild(spec, { sdk: second.sdk, apply: true, ...second.runOpts });
  assert.strictEqual(result.created.dashboards.Ops, id, 'the same dashboard');
  assert.ok(!find(second.calls, 'createArtifact').some((c) => c.args[0] === 'dashboard'), 'not created again');
  assert.strictEqual(find(second.calls, 'addSolutionComponent').filter((c) => c.args[0].componentId === id).length, 1, 'added once');
  assert.strictEqual(rows.size, 1, 'one dashboard in the organisation');
});
test('commands: an existing command bar is reused (no duplicate) and reported in result.created', async () => {
  const spec = makeSpec();
  spec.webResources = [{ name: 'new_ticket.js', type: 'js', content: 'var T={a:function(){}};' }];
  spec.commands = [{ entity: 'new_ticket', label: 'A', library: 'new_ticket.js', function: 'T.a' }];
  const { sdk, calls } = mockSdk({ existingCommands: ['new_ticket'] });
  const result = await runSdkBuild(spec, { sdk, apply: true });
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'command'), 'no duplicate command created');
  assert.strictEqual(result.created.commands.new_ticket, 'command-existing-new_ticket');
  assert.ok(find(calls, 'resolveArtifact').some((c) => c.args[0] === 'command' && c.args[1].entity === 'new_ticket'), 'discovered via resolveArtifact');
});

test('commands: a new command bar is still created + pushed', async () => {
  const spec = makeSpec();
  spec.webResources = [{ name: 'new_ticket.js', type: 'js', content: 'var T={a:function(){}};' }];
  spec.commands = [{ entity: 'new_ticket', label: 'A', library: 'new_ticket.js', function: 'T.a' }];
  const { sdk, calls } = mockSdk();
  const result = await runSdkBuild(spec, { sdk, apply: true });
  assert.ok(find(calls, 'createArtifact').some((c) => c.args[0] === 'command'), 'command created when absent');
  assert.strictEqual(typeof result.created.commands.new_ticket, 'string');
});

test('commands: planFor lists a command bar per entity', () => {
  const spec = makeSpec();
  spec.webResources = [{ name: 'new_ticket.js', type: 'js', content: 'x' }];
  spec.commands = [
    { entity: 'new_ticket', label: 'A', library: 'new_ticket.js', function: 'X.a' },
    { entity: 'new_ticket', label: 'B', library: 'new_ticket.js', function: 'X.b' },
  ];
  const labels = planFor(spec, { phases: PHASES }).map((p) => p.label);
  assert.ok(labels.some((l) => /command bar for new_ticket \(2 button\(s\)\)/.test(l)));
});

test('quick-view placement: a QuickView form is embedded on a host form via a lookup (addQuickViewControl)', async () => {
  const spec = makeSpec();
  spec.forms = [
    { entity: 'new_ticket', name: 'Ticket', formType: 'Main', layout: 'auto',
      quickViews: [{ lookup: 'new_CustomerId', targetEntity: 'new_customer', form: 'Customer QV', label: 'Customer' }] },
    { entity: 'new_customer', name: 'Customer QV', formType: 'QuickView', layout: 'auto' },
  ];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  // Quick-view is now a control cell added via addElement (generic SDK surface)
  const QUICKVIEW_CLS = '5C5600E0-1D6E-4205-A272-BE80DA87FD42';
  const normClsQV = (c) => String(c || '').replace(/[{}]/g, '').toUpperCase();
  const qvCall = find(calls, 'addElement').find((c) =>
    c.args[0] === 'form' && (c.args[3] && c.args[3].cells || []).some((cell) => cell.control && normClsQV(cell.control.classId) === QUICKVIEW_CLS)
  );
  assert.ok(qvCall, 'one quick-view control placed');
  const qvCtrl = (qvCall.args[3].cells || []).find((cell) => cell.control && normClsQV(cell.control.classId) === QUICKVIEW_CLS).control;
  const hostId = qvCall.args[1];
  assert.strictEqual(qvCtrl.fieldName, 'new_customerid', 'lookup lower-cased');
  // targetEntity is encoded in the QuickForms XML (entityname attribute)
  assert.ok(qvCtrl.parameters.QuickForms.includes('entityname="new_customer"'), 'target entity in QuickForms XML');
  // quickViewFormId is in the QuickForms XML; must not equal the host form's id
  const qvFormIdMatch = qvCtrl.parameters.QuickForms.match(/<QuickFormId[^>]*>([^<]+)<\/QuickFormId>/);
  const quickViewFormId = qvFormIdMatch && qvFormIdMatch[1];
  assert.ok(quickViewFormId && quickViewFormId !== hostId, 'resolved to the QuickView form id (not the host)');
  assert.ok(find(calls, 'fetchArtifact').some((c) => c.args[0] === 'form'), 'host form fetched before placement');
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'form'), 'host form published after placement');
  assert.ok(planFor(spec, { phases: PHASES }).some((p) => /place 1 quick-view\(s\) on new_ticket/.test(p.label)), 'plan lists the placement step');
});

test('quick-view placement halts clearly when the referenced form was not built', async () => {
  const spec = makeSpec();
  spec.forms = [
    { entity: 'new_ticket', name: 'Ticket', formType: 'Main', layout: 'auto',
      quickViews: [{ lookup: 'new_CustomerId', targetEntity: 'new_customer', form: 'Nope' }] },
  ];
  const { sdk } = mockSdk();
  await assert.rejects(runSdkBuild(spec, { sdk, apply: true }), /quick-view references form 'Nope' on 'new_customer' which wasn't built/);
});

// Quick views went into the first section of the first form-column — which is a sub-grid's section once the grid is
// placed in front of the form's own. It is the first FIELD section they belong in, as a field with no section of
// its own is put.
test('quick-view placement: the quick view goes into the first field section, not a sub-grid section placed ahead of it', async () => {
  const spec = makeSpec();
  spec.forms = [
    { entity: 'new_customer', name: 'Customer', formType: 'Main', layout: 'auto',
      subgrids: [{ childEntity: 'new_ticket', before: 'section_general' }],
      quickViews: [{ lookup: 'new_primaryticket', targetEntity: 'new_ticket', form: 'Ticket QV', label: 'Ticket' }] },
    { entity: 'new_ticket', name: 'Ticket QV', formType: 'QuickView', layout: 'auto' },
  ];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const QUICKVIEW_CLS = '5C5600E0-1D6E-4205-A272-BE80DA87FD42';
  const qvCall = find(calls, 'addElement').find((c) => c.args[0] === 'form' && (c.args[3] && c.args[3].cells || [])
    .some((cell) => cell.control && String(cell.control.classId).replace(/[{}]/g, '').toUpperCase() === QUICKVIEW_CLS));
  assert.ok(qvCall, 'one quick-view control placed');
  const host = await sdk.getArtifact('form', qvCall.args[1]);
  const sections = host.tabs[0].columns[0].sections;
  assert.deepStrictEqual(sections.map((s) => s.name), ['section_grid_new_customer_new_ticket', 'section_general'], 'the premise: the grid section comes first');
  assert.strictEqual(qvCall.args[2], '/tabs/0/columns/0/sections/1/rows', 'the quick view is added to the field section');
  assert.strictEqual(sections[0].rows.length, 1, 'the grid section still holds only its grid');
  assert.ok(sections[1].rows.some((r) => r.cells.some((c) => c.control && c.control.fieldName === 'new_primaryticket')), 'the quick view sits in section_general');
});

test('commands: loose buttons + a flyout with children build to the right shape (one loose group)', async () => {
  const spec = makeSpec();
  spec.webResources = [{ name: 'new_ticket.js', type: 'js', content: 'x' }];
  spec.commands = [
    { entity: 'new_ticket', label: 'Loose', library: 'new_ticket.js', function: 'T.loose' },
    { entity: 'new_ticket', label: 'More', type: 'FlyoutAnchor', children: [
      { label: 'Child A', library: 'new_ticket.js', function: 'T.a' },
      { label: 'Child B', library: 'new_ticket.js', function: 'T.b' },
    ] },
  ];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true });
  const def = find(calls, 'createArtifact').find((c) => c.args[0] === 'command').args[1];
  const groups = def.commandBars[0].groups;
  assert.strictEqual(groups.length, 1, 'one loose group per location (no parentless titled groups)');
  assert.strictEqual(groups[0].title, '', 'loose group: empty title');
  assert.strictEqual(groups[0].id, '', 'loose group: empty id');
  const flyout = groups[0].controls.find((c) => c.type === 'FlyoutAnchor');
  assert.ok(flyout, 'flyout control built');
  assert.strictEqual(flyout.children.length, 2, 'flyout carries its child buttons (adapter synthesizes the intervening group)');
  assert.ok(!flyout.action, 'flyout container has no on-click of its own');
  assert.strictEqual(flyout.children[0].action.functionName, 'T.a', 'child button carries the JS on-click');
  assert.strictEqual(flyout.children[0].command, flyout.children[0].id, 'child references its own appactionid');
});

test('app-shell: a DashBoard subarea references a built dashboard (the SDK auto-pins it as a component)', () => {
  const spec = makeSpec();
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'list', view: 'Active Tickets', name: 'Recent' }] }];
  spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: 'Ops', title: 'Overview' });
  const def = appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: { Ops: 'dash-123' } });
  const subs = def.siteMap.areas[0].groups[0].subAreas;
  const dash = subs.find((s) => s.type === 'DashBoard');
  assert.ok(dash, 'DashBoard subarea emitted');
  assert.strictEqual(dash.dashboardId, 'dash-123', 'resolved to the built dashboard id');
  assert.strictEqual(subs.find((s) => s.type === 'Entity').entity, 'new_customer', 'entity subarea still works alongside');
});

test('app-shell: a DashBoard subarea for an unbuilt dashboard throws a clear error', () => {
  const spec = makeSpec();
  spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: 'Missing', title: 'X' });
  assert.throws(() => appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: {} }), /references dashboard 'Missing' which wasn't built/);
});

test('app-shell: entity-subarea icons round-trip — a BARE token vectorIcon is dropped, a VALID platform (path/$webresource) vectorIcon is emitted, and an OOB icon path is preserved VERBATIM (case-sensitive)', () => {
  const spec = makeSpec();
  spec.appShell.areas[0].icon = 'New_AreaIcon.png';
  spec.appShell.areas[0].vectorIcon = 'Home';
  // Entity subarea 0: a bare Fluent token vectorIcon (breaks the designer) → dropped; a bare-name icon → lowercased.
  spec.appShell.areas[0].groups[0].subAreas[0].icon = 'New_SubIcon.png';
  spec.appShell.areas[0].groups[0].subAreas[0].vectorIcon = 'Grid';
  // Entity subarea 1: a VALID platform vectorIcon (svg path) + an OOB icon path (mixed case) — both must round-trip.
  const OOB = '/WebResources/msdyn_OmnichannelBase/_imgs/SitemapIcon/CDSEntity';
  const SVG = '/WebResources/crba3_/icons/approval.svg';
  spec.appShell.areas[0].groups[0].subAreas.push({ entity: spec.entities[0].schemaName, title: 'Custom', icon: OOB, vectorIcon: SVG });
  spec.appShell.areas[0].groups[0].subAreas.push({ url: 'https://x', title: 'Help', vectorIcon: '/_imgs/x.svg' });
  const def = appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: {} });
  const area = def.siteMap.areas[0];
  const sub0 = area.groups[0].subAreas[0];
  const custom = area.groups[0].subAreas.find((s) => s.title === 'Custom');
  const urlSub = area.groups[0].subAreas.find((s) => s.type === 'URL');
  assert.strictEqual(area.icon, 'new_areaicon.png');
  assert.strictEqual(area.vectorIcon, 'Home', 'area vectorIcon is kept (areas are out of the reported bug scope)');
  // Area OOB/platform icon path must ALSO be preserved verbatim (not lower-cased) — same rule as subareas.
  const areaOob = appDef((() => { const s = makeSpec(); s.appShell.areas[0].icon = OOB; return s; })(), { forms: {}, views: {}, charts: {}, dashboards: {} }).siteMap.areas[0];
  assert.strictEqual(areaOob.icon, OOB, 'an OOB AREA icon path is preserved VERBATIM (case-sensitive), not lower-cased');
  assert.strictEqual(sub0.icon, 'new_subicon.png', 'a bare-name icon is lowercased (web-resource names are case-insensitive)');
  assert.strictEqual(sub0.vectorIcon, undefined, 'a BARE-TOKEN entity vectorIcon is dropped (would break the designer)');
  assert.strictEqual(custom.vectorIcon, SVG, 'a VALID platform vectorIcon on an entity subarea is now EMITTED (Symptom A fix)');
  assert.strictEqual(custom.icon, OOB, 'an OOB icon PATH is preserved VERBATIM — never lower-cased (case-sensitive path)');
  assert.strictEqual(urlSub.vectorIcon, '/_imgs/x.svg', 'a non-entity (url) subarea keeps vectorIcon (an SVG path is valid there)');
});

test('app-shell: a page subarea resolves to a GenPage subarea with the built genPageId', () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const def = appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: {}, pages: { Overview: 'gp-1' } });
  const sub = def.siteMap.areas[0].groups[0].subAreas.find((s) => s.type === 'GenPage');
  assert.ok(sub, 'GenPage subarea emitted');
  assert.strictEqual(sub.genPageId, 'gp-1');
});

// A page placed on its own (host/genpage-sdk.js placeInApp, and apps.js around a first page) is a sub-area of the same shape the build writes for a page of an App Spec: both come from
// genPageSubArea (engine/features/app/genpage-subarea.js), so a navigation holds one shape of GenPage entry whoever put the page there.
test('app-shell: the GenPage subarea the build writes is the one genPageSubArea builds — a page placed on its own has the same shape', () => {
  const { genPageSubArea, genPageSubAreaId } = require('../../../../../plugins/model-apps/engine/features/app/genpage-subarea.js');
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const sub = appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: {}, pages: { Overview: 'gp-1' } }).siteMap.areas[0].groups[0].subAreas.find((s) => s.type === 'GenPage');
  assert.deepStrictEqual(sub, genPageSubArea({ id: sub.id, title: 'Overview' }, 'gp-1'));
  assert.deepStrictEqual(Object.keys(sub).sort(), ['genPageId', 'id', 'title', 'type']);
  // The shape, spelled out: nothing but the target is added to what every sub-area has — the SDK writes the designer defaults itself.
  assert.deepStrictEqual(genPageSubArea({ id: genPageSubAreaId('11111111-0000-4000-8000-000000000001'), title: 'T', icon: 'i.png' }, '11111111-0000-4000-8000-000000000001'),
    { id: 'genpage_11111111000040008000000000000001', title: 'T', icon: 'i.png', type: 'GenPage', genPageId: '11111111-0000-4000-8000-000000000001' });
});

test('app-shell: a page subarea for an unbuilt page throws a clear error', () => {
  const spec = makeSpec();
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Missing', title: 'X' });
  assert.throws(() => appDef(spec, { forms: {}, views: {}, charts: {}, dashboards: {}, pages: {} }), /references page 'Missing' which wasn't built/);
});

test('pages phase writes each page (it is placed by the sitemap finalize, not by the write) then finalizes the sitemap with GenPage subareas', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx', prompt: 'kpis', dataSources: ['new_customer'] }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async (o) => { uploads.push(o); return { pageId: 'gp-1' }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(uploads.length, 1, 'one page uploaded');
    const setDef = find(calls, 'updateElement').find((c) => c.args[2] === '/siteMap');
    assert.ok(setDef.args[3].areas[0].groups[0].subAreas.some((s) => s.type === 'GenPage' && s.genPageId === 'gp-1'), 'GenPage subarea in the finalized sitemap');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('app-shell creates the app WITHOUT unbuilt page subareas (app_early ordering)', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const appCreate = find(calls, 'createArtifact').find((c) => c.args[0] === 'app');
    assert.ok(!appCreate.args[1].siteMap.areas[0].groups[0].subAreas.some((s) => s.type === 'GenPage'), 'no GenPage subarea at app-create time');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase reuses an existing page by MANIFEST+EXISTENCE (not by name) — UPDATE in place, no duplicate', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const REUSE = '9a1c2b3d-4e5f-4061-8072-0839455a6b7c';
    // The manifest maps overview -> REUSE; REUSE exists env-wide AND is a member of THIS app's sitemap →
    // reconcile reuses it (an UPDATE). Display names are no longer an identity source (the old name match).
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: REUSE }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${REUSE}" Title="Overview"/></Group></Area></SiteMap>`;
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [REUSE], pages: [{ pageId: REUSE, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || REUSE }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(uploads.length, 1, 'one upload');
    assert.strictEqual(uploads[0].pageId, REUSE, 'existing page UPDATEd via its manifest id, not duplicated');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The page's model is stored as sent, and a write that omits one leaves the page's own (the SDK writes only what differs). The build sends
// the spec's `pages[].model` on every write — the create, and the in-place update of an existing page — and nothing
// for a page without one.
test('pages phase sends each page\'s model on create and on update, and none for a page without one', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [
    { key: 'overview', name: 'Overview', model: 'gpt-4.1', source: { kind: 'tsx', codeFile: 'o.tsx' } },
    { key: 'detail', name: 'Detail', model: 'claude-3-5-sonnet@20240620', source: { kind: 'tsx', codeFile: 'd.tsx' } },
    { key: 'about', name: 'About', source: { kind: 'tsx', codeFile: 'a.tsx' } },
  ];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' }, { page: 'detail', title: 'Detail' }, { page: 'about', title: 'About' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    // overview exists (manifest + env + this app's sitemap) → an UPDATE; detail and about are new → CREATEs.
    const REUSE = '9a1c2b3d-4e5f-4061-8072-0839455a6b7c';
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: REUSE }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${REUSE}" Title="Overview"/></Group></Area></SiteMap>`;
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [REUSE], pages: [{ pageId: REUSE, name: 'Overview' }] }),
      upload: async (o) => { uploads.push(o); return { pageId: o.pageId || `gp-${o.name.toLowerCase()}` }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const byName = Object.fromEntries(uploads.map((u) => [u.name, u]));
    assert.deepStrictEqual([byName.Overview.pageId, byName.Overview.model], [REUSE, 'gpt-4.1'], 'the update sends the model');
    assert.deepStrictEqual([byName.Detail.pageId, byName.Detail.model], [undefined, 'claude-3-5-sonnet@20240620'], 'the create sends it');
    assert.strictEqual(byName.About.model, undefined, 'no model, nothing sent');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A page another page navigates to is created FIRST when it does not exist yet ("pre-minted"), so the navigation can
// carry its id. That create is an upload like any other and sends the model too.
test('pages phase sends the model when it pre-mints a navigation target', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [
    { key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' }, navigatesTo: [{ targetKey: 'detail' }] },
    { key: 'detail', name: 'Detail', model: 'gpt-4.1', source: { kind: 'tsx', codeFile: 'd.tsx' } },
  ];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' }, { page: 'detail', title: 'Detail' });
  const appDir = stagePages(spec.pages, {
    'o.tsx': 'export function go(){ Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_detail" }); }\nexport default function P(){ return null; }',
  });
  try {
    const { sdk } = mockSdk();
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }),
      upload: async (o) => { uploads.push(o); return { pageId: o.pageId || (o.name === 'Detail' ? 'gp-detail' : 'gp-overview') }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const first = uploads[0];
    assert.deepStrictEqual([first && first.name, first && first.pageId, first && first.model], ['Detail', undefined, 'gpt-4.1'], 'the pre-minted target is created first, with its model');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('defaultViewColumns: primary first (wide) + declared columns, capped at 7, skipping wide types', () => {
  const entity = {
    schemaName: 'new_ticket',
    primaryAttribute: { schemaName: 'new_subject', displayName: 'Subject' },
    columns: [
      { schemaName: 'new_priority', type: 'Choice' },
      { schemaName: 'new_notes', type: 'Memo' },
      { schemaName: 'new_a', type: 'Text' }, { schemaName: 'new_b', type: 'Text' },
      { schemaName: 'new_c', type: 'Text' }, { schemaName: 'new_d', type: 'Text' },
      { schemaName: 'new_e', type: 'Text' }, { schemaName: 'new_f', type: 'Text' },
    ],
  };
  const cols = defaultViewColumns({}, entity);
  assert.strictEqual(cols[0].name, 'new_subject');
  assert.strictEqual(cols[0].width, 300);
  assert.ok(!cols.some((c) => c.name === 'new_notes'), 'Memo skipped');
  assert.ok(cols.length <= 7, 'capped at 7 total');
  assert.deepStrictEqual(cols.map((c) => c.order), cols.map((_, i) => i));
});

test('enrichesDefaultViews: needs a non-primary column and honors the opt-out', () => {
  const bare = { schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] };
  assert.strictEqual(enrichesDefaultViews({}, bare), false);
  const rich = { schemaName: 'new_y', primaryAttribute: { schemaName: 'new_name' }, columns: [{ schemaName: 'new_p', type: 'Choice' }] };
  assert.strictEqual(enrichesDefaultViews({}, rich), true);
  assert.strictEqual(enrichesDefaultViews({}, { ...rich, enrichDefaultViews: false }), false);
});

test('views phase enriches default views via the SDK (one call per enrichable entity)', async () => {
  const spec = makeSpec();
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  const enrichCalls = find(calls, 'enrichDefaultViews');
  assert.ok(enrichCalls.length >= 2, 'a default view enriched per entity');
  const custCall = enrichCalls.find((c) => c.args[0] === 'new_customer');
  assert.ok(custCall, 'customer default views enriched');
  assert.strictEqual(custCall.args[1][0].name, 'new_name', 'columns start with the primary column');
  assert.ok(custCall.args[1].some((col) => col.name === 'new_tier'), 'includes the declared column');
});

test('views phase skips default-view enrichment when opted out (enrichDefaultViews:false)', async () => {
  const spec = makeSpec();
  spec.entities.forEach((e) => { e.enrichDefaultViews = false; });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  assert.strictEqual(find(calls, 'enrichDefaultViews').length, 0, 'no enrichment when opted out');
});

test('artifactIdentityQuery: view/chart/form use (entity, name); form scopes by TYPE when known; others null', () => {
  assert.match(artifactIdentityQuery('view', { name: 'V', entityLogicalName: 'new_t' }).filter, /returnedtypecode eq 'new_t' and name eq 'V'/);
  assert.strictEqual(artifactIdentityQuery('view', { name: 'V', entityLogicalName: 'new_t' }).set, 'savedquery');
  assert.match(artifactIdentityQuery('chart', { name: 'C', entityLogicalName: 'new_t' }).filter, /primaryentitytypecode eq 'new_t' and name eq 'C'/);
  assert.match(artifactIdentityQuery('form', { name: "O'Brien", entityLogicalName: 'new_t' }).filter, /name eq 'O''Brien'/);
  // A known formType adds `type eq <code>` so a Main identity never collides with a same-named Quick View.
  assert.match(artifactIdentityQuery('form', { name: 'Information', entityLogicalName: 'new_t', formType: 'Main' }).filter, /name eq 'Information' and type eq 2$/);
  assert.match(artifactIdentityQuery('form', { name: 'Information', entityLogicalName: 'new_t', formType: 'QuickView' }).filter, /type eq 6$/);
  // No formType → name-only (back-compat), no `type eq`.
  assert.doesNotMatch(artifactIdentityQuery('form', { name: 'Information', entityLogicalName: 'new_t' }).filter, /type eq/);
  assert.match(artifactIdentityQuery('app', { name: 'A', uniqueName: 'new_a' }).filter, /uniquename eq 'new_a'/);
  assert.strictEqual(artifactIdentityQuery('command', { name: 'X' }), null);
});

// ── resolveExistingFormId: disambiguate a form by (entity, name, TYPE) — Dataverse form names are unique
// only per (entity, type), so a table's same-named Main / Quick View / Card forms must not collide. ──
test('resolveExistingFormId scopes by TYPE so a Main edit matches ONLY the Main form among same-named siblings', async () => {
  const seen = [];
  const provision = { queryRecords: async (e, o) => { seen.push(o.filter); return e === 'systemform' ? [{ formid: 'main-1' }] : []; } };
  const id = await resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main' });
  assert.strictEqual(id, 'main-1');
  assert.match(seen[0], /objecttypecode eq 'zava_javavendor' and name eq 'Information' and type eq 2/, 'query scopes by objecttypecode + name + type eq 2 (Main)');
});

test('resolveExistingFormId maps every authored formType to its systemform.type code', async () => {
  const codeFor = async (formType) => {
    let captured;
    const provision = { queryRecords: async (e, o) => { captured = o.filter; return []; } };
    await resolveExistingFormId(provision, { entityLogicalName: 't', name: 'n', formType });
    return (captured.match(/type eq (\d+)/) || [])[1];
  };
  assert.strictEqual(await codeFor('Main'), '2');
  assert.strictEqual(await codeFor('QuickView'), '6');
  assert.strictEqual(await codeFor('QuickCreate'), '7');
  assert.deepStrictEqual(FORM_TYPE_CODE, { Main: 2, QuickView: 6, QuickCreate: 7, Card: 11 });
});

test('resolveExistingFormId returns null when the form is not deployed yet (→ a fresh create)', async () => {
  const provision = { queryRecords: async () => [] };
  assert.strictEqual(await resolveExistingFormId(provision, { entityLogicalName: 't', name: 'n', formType: 'Main' }), null);
});

test('resolveExistingFormId treats a "not found in the MetadataCache" 400 (brand-new table) as NOT FOUND, not a hard error', async () => {
  // A fresh build queries systemform for a table that does not exist yet → Dataverse 400. A form on a
  // non-existent table definitionally does not exist, so return null (build creates it; the fail-closed
  // preflight must NOT halt on this) — mirroring the SDK findArtifact this replaced.
  const provision = { queryRecords: async () => { const e = new Error("The entity with a name = 'ftx_widget' was not found in the MetadataCache"); e.statusCode = 400; throw e; } };
  assert.strictEqual(await resolveExistingFormId(provision, { entityLogicalName: 'ftx_widget', name: 'Information', formType: 'Main' }), null);
});

test('resolveExistingFormId (#796): the same answer is also the lag of a table created moments ago, so a caller that would create on a miss gets the failure back', async () => {
  // Live, a table that exists answered the form lookup with
  //   HTTP 400 {"error":{"code":"0x80041102","message":"The entity with a name = 'contoso_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075"}}
  // and the build read that as "no form" and created a second form of the same name.
  const lag = () => Object.assign(new Error("The entity with a name = 'contoso_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache"), { statusCode: 400, code: '0x80041102' });
  const def = { entityLogicalName: 'contoso_ticket', name: 'Information', formType: 'Main' };
  const lagging = { queryRecords: async () => { throw lag(); } };
  await assert.rejects(() => resolveExistingFormId(lagging, def, { tableNotInCache: 'fail' }), /not found in the MetadataCache/);
  const proofs = [];
  await assert.rejects(() => resolveExistingFormId(lagging, def, { tableNotInCache: async (err) => { proofs.push(err.code); return false; } }), /not found in the MetadataCache/, 'the table is not proved absent');
  assert.strictEqual(await resolveExistingFormId(lagging, def, { tableNotInCache: async (err) => { proofs.push(err.code); return true; } }), null, 'the table is proved absent');
  assert.deepStrictEqual(proofs, ['0x80041102', '0x80041102']);
  assert.strictEqual(await resolveExistingFormId(lagging, def), null, 'a read-only caller keeps "not found"');
  // A successful read with no row is "not found" for every caller, and any other failure stays a failure.
  assert.strictEqual(await resolveExistingFormId({ queryRecords: async () => [] }, def, { tableNotInCache: 'fail' }), null);
  await assert.rejects(() => resolveExistingFormId({ queryRecords: async () => { throw Object.assign(new Error('503 Service Unavailable'), { statusCode: 503 }); } }, def, { tableNotInCache: async () => true }), /503/);
});

test('resolveExistingFormId RE-THROWS a non-metadata error (a transient failure must still fail closed)', async () => {
  const provision = { queryRecords: async () => { const e = new Error('429 Too Many Requests'); e.statusCode = 429; throw e; } };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 't', name: 'n', formType: 'Main' }),
    /429/);
});

test('resolveExistingFormId throws an ACTIONABLE error on the residual same-(entity,type,name) collision (suggests forms[].formId)', async () => {
  // Two forms share entity+type+name — type scoping can't disambiguate; refuse to guess (fail-closed).
  const provision = { queryRecords: async () => [{ formid: 'a-1' }, { formid: 'a-2' }] };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main' }),
    (err) => /forms\[\]\.formId/.test(err.message) && /a-1/.test(err.message));
});

test('resolveExistingFormId honors a pinned forms[].formId — resolves by id and verifies the entity + type', async () => {
  const provision = { queryRecords: async (e, o) => {
    assert.match(o.filter, /formid eq 3024db08-9559-4d89-be11-d5cefa01a21f/, 'resolves by id (unquoted Edm.Guid)');
    return [{ formid: '3024db08-9559-4d89-be11-d5cefa01a21f', objecttypecode: 'zava_javavendor', type: 2, name: 'Information' }];
  } };
  const id = await resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main', formId: '3024db08-9559-4d89-be11-d5cefa01a21f' });
  assert.strictEqual(id, '3024db08-9559-4d89-be11-d5cefa01a21f');
});

test('resolveExistingFormId rejects a pinned formId of the WRONG type (a Quick View id under formType:"Main")', async () => {
  const provision = { queryRecords: async () => [{ formid: 'f-1', objecttypecode: 'zava_javavendor', type: 6, name: 'Information' }] }; // type 6 = Quick View
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main', formId: '3024db08-9559-4d89-be11-d5cefa01a21f' }),
    (err) => /type-6 form/.test(err.message) && /formType "Main"/.test(err.message));
});

test('resolveExistingFormId rejects a pinned formId whose NAME differs from the spec (never reconcile an unrelated form)', async () => {
  const provision = { queryRecords: async () => [{ formid: 'f-1', objecttypecode: 'zava_javavendor', type: 2, name: 'Some Other Form' }] };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main', formId: '3024db08-9559-4d89-be11-d5cefa01a21f' }),
    (err) => /is named 'Some Other Form'/.test(err.message) && /not 'Information'/.test(err.message));
});

test('resolveExistingFormId rejects a formId that belongs to a DIFFERENT table (never reconcile the wrong form)', async () => {
  const provision = { queryRecords: async () => [{ formid: 'f-1', objecttypecode: 'other_table', type: 2, name: 'Information' }] };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 'zava_javavendor', name: 'Information', formType: 'Main', formId: '3024db08-9559-4d89-be11-d5cefa01a21f' }),
    /belongs to table 'other_table'/);
});

test('resolveExistingFormId rejects a malformed formId (guards the unquoted OData Guid interpolation)', async () => {
  const provision = { queryRecords: async () => { throw new Error('should not query on a bad id'); } };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 't', name: 'n', formType: 'Main', formId: "not-a-guid' or 1 eq 1" }),
    /is not a valid GUID/);
});

test('resolveExistingFormId THROWS (does not create) when a pinned formId is absent — a stale pin must not mint a duplicate every rerun', async () => {
  const provision = { queryRecords: async () => [] };
  await assert.rejects(
    () => resolveExistingFormId(provision, { entityLogicalName: 't', name: 'n', formType: 'Main', formId: '3024db08-9559-4d89-be11-d5cefa01a21f' }),
    (err) => /pinned formId .* does not exist/.test(err.message));
});

test('idempotency: existing view/chart/form/app are reused, not re-created (no duplicates on re-run)', async () => {
  const spec = makeSpec();
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms', 'app-shell'] });
  const created = find(calls, 'createArtifact').map((c) => c.args[0]);
  assert.ok(!created.includes('view'), 'existing view reused (no createArtifact view)');
  assert.ok(!created.includes('chart'), 'existing chart reused');
  assert.ok(!created.includes('form'), 'existing form reused');
  assert.ok(!created.includes('app'), 'existing app reused');
});

// --- Gap 1/2: update-in-place (reconcile) for forms + views; stock-form reuse -----------------

// REBUILD IDEMPOTENCE — the highest-value regression net for the reconcile path, and the one the
// suite was missing. Every other reconcile test starts from an EMPTY deployed form, so "re-add
// everything" and "add only what's missing" produce identical call logs and no test can tell them
// apart. Running the build twice against the SAME mock store makes the second pass observe the
// first pass's artifacts, so a reconcile that has stopped reading the deployed form correctly
// shows up as duplicate work.
//
// Concretely, this is the test that fails when a `provision.getArtifact(...)` in reconcileForm or
// addSubgrids loses its `await`: the un-awaited Promise makes `formFieldLogicals` return `[]` and
// `hasSubgrid` return false, so the second build re-adds every field and splices a second
// sub-grid — on a real org, a visibly corrupted form behind a 2xx and a green build.
test('REBUILD idempotency: a second build over the same deployed form re-adds no field and no duplicate sub-grid', async () => {
  const spec = makeSpec();
  // artifactsExist makes both passes reconcile the SAME 'form-existing' row; the deployed form
  // starts empty, so pass 1 populates it and pass 2 must find its own work already done.
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  const phases = ['solution', 'data-model', 'views', 'charts', 'forms'];

  await runSdkBuild(spec, { sdk, apply: true, phases });
  const firstPass = find(calls, 'addElement');
  assert.ok(firstPass.length > 0, 'pass 1 populated the deployed form (otherwise pass 2 proves nothing)');

  calls.length = 0; // same array the mock pushes into — measure ONLY the second pass
  await runSdkBuild(spec, { sdk, apply: true, phases });

  const readded = find(calls, 'addElement')
    .flatMap((c) => (c.args[3] && c.args[3].cells) || [])
    .filter((cell) => cell && cell.control && cell.control.fieldName)
    .map((cell) => cell.control.fieldName);
  assert.deepStrictEqual(readded, [],
    `pass 2 re-added field(s) already on the deployed form: ${JSON.stringify(readded)} — the `
    + 'reconcile is not reading the deployed form (check that every getArtifact is awaited)');

  // A sub-grid is spliced as a whole SECTION, not a field cell, so it needs its own assertion.
  const sections = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.deepStrictEqual(sections.map((c) => c.args[2]), [],
    'pass 2 spliced another sub-grid section — hasSubgrid did not see the one pass 1 added');
});

test('form update-in-place: missing fields are reconciled atomically, not recreated', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms'] });
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'form'), 'no new form created on edit');
  const fieldCells = find(calls, 'updateElement').filter((c) => c.args[0] === 'form' && /\/rows$/.test(c.args[2]))
    .flatMap((c) => c.args[3]).flatMap((r) => r.cells)
    .filter((cell) => cell.control && cell.control.fieldName && !cell.control.classId);
  assert.deepStrictEqual(fieldCells.map((c) => c.control.fieldName), ['new_name', 'new_tier'],
    'all missing field intents are persisted together');
  assert.ok(find(calls, 'fetchArtifact').some((c) => c.args[0] === 'form' && c.args[1] === 'form-existing'), 'form fetched before reconcile');
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'form'), 'form published so the edit goes live');
});

test('form reconcile: an explicit-layout edit REMOVES a field dropped from the spec (add-only reconcile kept stale fields)', async () => {
  const spec = makeSpec();
  // Author controls the exact field set via explicit tabs, listing only name + tier.
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name', 'new_tier'] }] }] }];
  // The deployed form still carries an extra field the edited spec no longer lists.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_obsolete'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  // Fields are removed via removeElement (retired removeField); pointer encodes field position
  const removals = find(calls, 'removeElement');
  // The cell goes, then the row it left holding nothing (a blank <row/> would otherwise stay behind).
  assert.deepStrictEqual(removals.map((c) => c.args[2]), ['/tabs/0/columns/0/sections/0/rows/2/cells/0', '/tabs/0/columns/0/sections/0/rows/2'], 'only new_obsolete (row 2) and the row it emptied are removed');
});

test('form reconcile: an AUTO layout is additive — a deployed field not in the spec is NOT pruned (Maker adds survive)', async () => {
  // makeSpec's new_customer form is layout:auto; a manual Maker field must not be stripped.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_manual'] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'removeElement').length, 0, 'auto layout never removes fields');
});

// ---------------------------------------------------------------------------
// Explicit-layout TOPOLOGY reconcile (#575).
//
// The reconcile used to flatten an explicit layout: every field was appended to the first section
// of the first tab and no tab/section was ever created or reshaped — while declaring explicit tabs
// simultaneously switched PRUNING on. An author reorganizing a deployed form therefore got the old
// layout, minus the fields they had not re-declared, and a green build.
// ---------------------------------------------------------------------------

// A deployed form with real topology: two tabs, the first holding two sections.
function twoTabForm() {
  const cell = (fn) => ({ cells: [{ control: { fieldName: fn } }] });
  return { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
      columns: [{ width: '100%', sections: [
        { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: false, columns: 1, rows: [cell('new_name'), cell('new_tier')] },
        { id: 's1', name: 'section_more', label: 'More', visible: true, showLabel: true, columns: 1, rows: [cell('new_obsolete')] },
      ] }] },
    { id: 't1', name: 'tab_extra', label: 'Extra', expanded: true, visible: true,
      columns: [{ width: '100%', sections: [{ id: 's2', name: 'section_extra', label: 'Extra', visible: true, showLabel: true, columns: 1, rows: [] }] }] },
  ], bag: { a: [], c: [] } };
}

const explicitForm = (tabs) => [{ entity: 'new_customer', name: 'Customer', layout: 'explicit', tabs }];

test('form topology: a section the deployed form lacks is CREATED, not flattened into the first one', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name'] },
    { name: 'section_brandnew', label: 'Brand New', columns: 2, fields: ['new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const added = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.strictEqual(added.length, 1, `exactly one section added; saw ${added.map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(added[0].args[3].name, 'section_brandnew');
  assert.deepStrictEqual(added[0].args[3].rows, [], 'a new section is created EMPTY — the field pass places controls, so a field already on the form is moved rather than duplicated');
});

// --- container identity: two wants must never converge on one live container -------------------

// `addSubgrids` appends a sub-grid host section to tabs[0].columns[0].sections on EVERY layout, so
// it sits in the same array as the author's own sections, just after them. The positional fallback
// has no notion of "this is not a field section", so the moment an explicit layout declares as many
// sections as the sub-grid's index, it claimed the sub-grid: relabelled it to the author's title and
// injected bound controls into the row holding the grid. The author's section was never created and
// the build was green — and because it converges on the same wrong shape, a rebuild and --verify
// both agree with it.
function formWithSubgrid() {
  const cell = (fn) => ({ cells: [{ control: { fieldName: fn } }] });
  return { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
      columns: [{ width: '100%', sections: [
        { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: false, columns: 1, rows: [cell('new_name')] },
        { id: 's1', name: 'section_grid_tickets', label: 'Tickets', visible: true, showLabel: true, columns: 1,
          rows: [{ cells: [{ control: { parameters: { RelationshipName: 'new_customer_new_ticket' } } }] }] },
      ] }] },
  ], bag: { a: [], c: [] } };
}

test('form topology: an engine-owned sub-grid section is not seized by the positional fallback', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] },
    { name: 'section_brandnew', label: 'Brand New', columns: 1, fields: ['new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formWithSubgrid() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const added = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.strictEqual(added.length, 1, `the author's section must be CREATED, not taken from the sub-grid; saw ${added.map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(added[0].args[3].name, 'section_brandnew');
  const relabelled = find(calls, 'updateElement').filter((c) => c.args[2] === '/tabs/0/columns/0/sections/1' && c.args[3] && c.args[3].label !== undefined);
  assert.deepStrictEqual(relabelled, [], 'the sub-grid section must keep its own label');
});

// The compiler substitutes a DEFAULT label for an unlabeled container — 'General' for a tab,
// 'Details' for a section (artifact-intent.js). So an author who labels nothing produces several
// wants carrying the same label, and a label pass with no memory of what an earlier want already
// took returns index 0 for every one of them.
test('form topology: two unlabeled sections do not collapse onto the same live section', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ sections: [
    { fields: ['new_name'] },
    { fields: ['new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const added = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.strictEqual(added.length, 1, 'the second unlabeled section must be created, not merged into the first');
  assert.strictEqual(added[0].args[3].name, 'section_0_1');
});

test('form topology: two unlabeled tabs do not collapse onto the same live tab', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([
    { sections: [{ fields: ['new_name'] }] },
    { sections: [{ fields: ['new_tier'] }] },
  ]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const addedTabs = find(calls, 'addElement').filter((c) => c.args[2] === '/tabs');
  assert.strictEqual(addedTabs.length, 1, 'the second unlabeled tab must be created, not merged into the first');
  assert.strictEqual(addedTabs[0].args[3].name, 'tab_1');
});

// The field pass places only BOUND fields. A notes/timeline section holds one non-field control, so
// creating it with `rows: []` like an ordinary section deployed a visible "Notes" header promising a
// timeline that nothing ever adds — and the build was green.
// A form-wide NAME hit resolves a section that may sit anywhere on the form. If its index is not
// claimed, a LATER want in the same column can match that very section by label or position, so two
// authored sections converge on one and fields are routed to the wrong target.
test('form topology: a section matched globally by name claims its index, so a later section cannot reuse it', async () => {
  const spec = makeSpec();
  // Two sections: the first names the deployed section explicitly (a form-wide name hit), the second
  // is unlabeled/unnamed and would otherwise fall through to the same index positionally.
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'Details', columns: 1, fields: ['new_name'] },
    { columns: 1, fields: ['new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const added = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.strictEqual(added.length, 1, `the second section must be CREATED, not resolved onto the globally named one; saw ${added.map((c) => JSON.stringify(c.args[3] && c.args[3].name)).join(', ')}`);
});

test('form topology: a created notes section keeps its timeline row instead of deploying empty', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] },
  ] }]);
  spec.forms[0].notes = true;
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const notes = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])) && c.args[3] && c.args[3].name === 'section_notes');
  assert.strictEqual(notes.length, 1, 'the notes section must be created');
  assert.ok((notes[0].args[3].rows || []).length >= 1, 'the notes section must carry its timeline row, not be created empty');
});

// The clamp has to reach the emitted cell. Packing a `colspan: 4` cell as width 2 while still
// serializing colspan="4" produces the overrunning cell the clamp exists to prevent, and contradicts
// the documented behaviour ("a cell wider than its section is clamped to it").
test('form topology: a colspan wider than the section is clamped in the EMITTED cell, not just in row packing', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 4 }, 'new_tier'] },
  ] }]);
  const intent = compileFormIntent(spec, spec.forms[0], {});
  const rows = intent.tabs[0].columns[0].sections[0].rows;
  assert.strictEqual(rows[0].cells[0].colspan, 2, `a colspan of 4 in a 2-column section must serialize as 2; got ${JSON.stringify(rows)}`);
});

// `colspan`/`rowspan` used to be create-only on an existing form: an author who widened a field on a
// deployed form got a green build and an unchanged cell.
test('form topology: an authored colspan converges on a field already in the right section', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 2 }, 'new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const spanPatch = find(calls, 'updateElement').filter((c) => /\/cells\/\d+$/.test(String(c.args[2])) && c.args[3] && c.args[3].colspan === 2);
  assert.strictEqual(spanPatch.length, 1, `the authored colspan must be written to the deployed cell; saw ${JSON.stringify(find(calls, 'updateElement').map((c) => [c.args[2], c.args[3]]))}`);
});

// A span the author did NOT declare must never be written, or a rebuild would flatten a cell a maker
// widened by hand — the same rule that keeps `isReadOnly: false` from ever being sent.
test('form topology: a field with no authored span leaves the deployed cell alone', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const spanPatch = find(calls, 'updateElement').filter((c) => c.args[3] && (c.args[3].colspan !== undefined || c.args[3].rowspan !== undefined));
  assert.deepStrictEqual(spanPatch, [], 'no span may be written when the author declared none');
});

// A build that could not set `isdefault` must not report a default form it did not set.
test('default form: a failed promotion is not recorded in result.created.defaultForms', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', formType: 'Main', layout: 'auto' }];
  const { sdk } = mockSdk({ artifactsExist: false });
  const original = sdk.updateRecord;
  sdk.updateRecord = async (entity, id, data) => {
    if (entity === 'systemform' && data && data.isdefault === true) throw new Error('privilege denied');
    return original(entity, id, data);
  };
  const warnings = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(result.created.defaultForms, undefined, 'a failed promotion must not be reported as a set default form');
  assert.ok(warnings.some((w) => /could not make form the default/i.test(w)), `the failure must be warned; got ${JSON.stringify(warnings)}`);
});

test('form topology: a section column count is converged on an EXISTING section (1 -> 2 columns)', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patch = find(calls, 'updateElement').find((c) => String(c.args[2]) === '/tabs/0/columns/0/sections/0');
  assert.ok(patch, `no section patch issued; updateElement pointers: ${find(calls, 'updateElement').map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(patch.args[3].columns, 2, 'the section is widened to two columns in place');
});

test('form topology: a field is added to its DECLARED section, not the first section', async () => {
  const spec = makeSpec();
  // new_extra is absent from the deployed form and declared in the SECOND tab's section.
  spec.entities[0].columns.push({ schemaName: 'new_extra', displayName: 'Extra', type: 'Text' });
  spec.forms = explicitForm([
    { name: 'tab_general', label: 'General', sections: [{ name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier'] }] },
    { name: 'tab_extra', label: 'Extra', sections: [{ name: 'section_extra', label: 'Extra', columns: 1, fields: ['new_extra'] }] },
  ]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assertRowsWrite(calls, [['new_extra']], '/tabs/1/columns/0/sections/0/rows');
  const form = await sdk.getArtifact('form', 'form-existing');
  assert.deepStrictEqual(form.tabs[1].columns[0].sections[0].rows.map((r) => r.cells.map((c) => c.control.fieldName)), [['new_extra']]);
});

test('form topology: a field sitting in the wrong section is MOVED, never duplicated', async () => {
  const spec = makeSpec();
  // new_tier is deployed in section_general but the spec now declares it in section_more.
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] },
    { name: 'section_more', label: 'More', columns: 1, fields: ['new_tier'] },
  ] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const moves = find(calls, 'moveElement');
  assert.strictEqual(moves.length, 1, `exactly one move; saw ${moves.map((c) => `${c.args[2]} -> ${c.args[3]}`).join(', ')}`);
  // Row 1, not row 0. `section_more` is a ONE-column section whose row 0 already holds
  // `new_obsolete`, so packing the relocated cell onto it would produce a two-cell row in a
  // one-column section — a shape `rowsFromCells` never emits on the create path. The reconcile now
  // uses that same packing rule, so it opens a new row instead.
  assert.strictEqual(moves[0].args[3], '/tabs/0/columns/0/sections/1/rows/1/cells', 'moved INTO section_more, in a row that has space');
  const seededRow = find(calls, 'addElement').find((c) => String(c.args[2]) === '/tabs/0/columns/0/sections/1/rows' && Array.isArray(c.args[3].cells) && c.args[3].cells.length === 0);
  assert.ok(seededRow, 'and the row it moves into was seeded empty rather than overfilling row 0');
  const dupAdds = find(calls, 'addElement').filter((c) => /\/rows$/.test(String(c.args[2])) && ((c.args[3].cells || [])[0] || {}).control && c.args[3].cells[0].control.fieldName === 'new_tier');
  assert.strictEqual(dupAdds.length, 0, 'a relocated field must never be re-added as a second control');
});

test('form topology: an auto->explicit migration converges onto the deployed tab instead of appending a duplicate', async () => {
  // THE regression this guards: the auto layout emits `tab_general`/`section_general`, but an
  // explicit layout with no authored names emits `tab_0`/`section_0_0`. Matching on name alone
  // appended a second tab to every form this plugin had already built, on every rebuild.
  const spec = makeSpec();
  spec.forms = explicitForm([{ label: 'General', sections: [{ label: 'Details', columns: 2, fields: ['new_name', 'new_tier'] }] }]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const tabAdds = find(calls, 'addElement').filter((c) => String(c.args[2]) === '/tabs');
  assert.strictEqual(tabAdds.length, 0, `no tab may be appended to an existing form here; saw ${tabAdds.length}`);
  const secAdds = find(calls, 'addElement').filter((c) => /\/sections$/.test(String(c.args[2])));
  assert.strictEqual(secAdds.length, 0, 'the deployed section is matched positionally, not duplicated');
  const patch = find(calls, 'updateElement').find((c) => String(c.args[2]) === '/tabs/0/columns/0/sections/0');
  assert.strictEqual(patch && patch.args[3].columns, 2, 'and it is still widened to two columns');
});

test('form topology: a rebuild that changes nothing issues no topology writes (idempotent)', async () => {
  const spec = makeSpec();
  // Declare EXACTLY what twoTabForm already deploys, so every container already matches.
  spec.forms = explicitForm([
    { name: 'tab_general', label: 'General', sections: [
      { name: 'section_general', label: 'General', showLabel: false, columns: 1, fields: ['new_name', 'new_tier'] },
    ] },
  ]);
  spec.forms[0].prune = false; // isolate the topology pass from the pruning pass
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'addElement').filter((c) => /\/(tabs|sections|rows)$/.test(String(c.args[2]))).length, 0, 'nothing is created');
  assert.strictEqual(find(calls, 'moveElement').length, 0, 'nothing is moved');
  const structural = find(calls, 'updateElement').filter((c) => /\/(tabs\/\d+|sections\/\d+)$/.test(String(c.args[2])));
  assert.deepStrictEqual(structural.map((c) => c.args[2]), [], 'and no container is patched');
});

test('form topology: an AUTO layout never reshapes a deployed form', async () => {
  // makeSpec's form is layout:auto. Auto has one section and no authored structure to honor, so a
  // form a maker reorganized by hand must come back untouched.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  // Sub-grids are excluded deliberately: `addSubgrids` gives each related list its own full-width
  // section on EVERY layout, auto included. That is a separate, pre-existing mechanism — the claim
  // under test is that auto never reshapes the FIELD topology.
  const isSubgridSection = (el) => (((el || {}).rows || [])[0] || {}).cells &&
    el.rows[0].cells.some((c) => c.control && c.control.parameters && c.control.parameters.RelationshipName);
  const containerAdds = find(calls, 'addElement')
    .filter((c) => /\/(tabs|sections)$/.test(String(c.args[2])))
    .filter((c) => !isSubgridSection(c.args[3]));
  assert.strictEqual(containerAdds.length, 0, `auto creates no field containers; saw ${JSON.stringify(containerAdds.map((c) => ({ ptr: c.args[2], name: c.args[3] && c.args[3].name })))}`);
  assert.strictEqual(find(calls, 'moveElement').length, 0, 'auto moves no fields between sections');
});

test('form topology: a tab the deployed form lacks is CREATED with empty sections', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_extra', displayName: 'Extra', type: 'Text' });
  spec.forms = explicitForm([
    { name: 'tab_general', label: 'General', sections: [{ name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier'] }] },
    { name: 'tab_audit', label: 'Audit', sections: [{ name: 'section_audit', label: 'Audit', columns: 1, fields: ['new_extra'] }] },
  ]);
  // The deployed form has ONE tab, so the second has no name, label or position to match.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const tabAdds = find(calls, 'addElement').filter((c) => String(c.args[2]) === '/tabs');
  assert.strictEqual(tabAdds.length, 1, `exactly one tab added; saw ${tabAdds.length}`);
  assert.strictEqual(tabAdds[0].args[3].name, 'tab_audit');
  // The tab arrives with its form-columns but no sections: each section then goes through the same
  // per-section pass as an existing tab's, so one already on the form elsewhere would be MOVED in.
  assert.deepStrictEqual(tabAdds[0].args[3].columns[0].sections, [], 'the new tab arrives without sections');
  const sectionAdd = find(calls, 'addElement').find((c) => String(c.args[2]) === '/tabs/1/columns/0/sections');
  assert.ok(sectionAdd && sectionAdd.args[3].name === 'section_audit', 'its genuinely new section is then created in it');
  assert.deepStrictEqual(sectionAdd.args[3].rows, [], 'EMPTY, so the field pass owns every control');
  // And the field it declares still lands inside the new tab rather than back in the first section.
  assertRowsWrite(calls, [['new_extra']], '/tabs/1/columns/0/sections/0/rows');
});

test('form topology: a tab that gains a second form-column has the column ADDED (multi-column layout)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit', tabs: [{
    name: 'tab_general', label: 'General',
    columns: [
      { width: '60%', sections: [{ name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] }] },
      { width: '40%', sections: [{ name: 'section_side', label: 'Side', columns: 1, fields: ['new_tier'] }] },
    ],
  }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const colAdds = find(calls, 'addElement').filter((c) => /\/columns$/.test(String(c.args[2])));
  assert.strictEqual(colAdds.length, 1, `exactly one form-column added; saw ${colAdds.map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(colAdds[0].args[2], '/tabs/0/columns');
  assert.strictEqual(colAdds[0].args[3].width, '40%', 'the authored width is carried onto the new column');
  assert.deepStrictEqual(colAdds[0].args[3].sections, [], 'the new column arrives without sections');
  const sectionAdd = find(calls, 'addElement').find((c) => String(c.args[2]) === '/tabs/0/columns/1/sections');
  assert.ok(sectionAdd && sectionAdd.args[3].name === 'section_side', 'its new section is then created in it');
  assert.deepStrictEqual(sectionAdd.args[3].rows, [], 'and arrives empty');
});

test('form topology: a field moving into an EMPTY section gets a row seeded for it first', async () => {
  const spec = makeSpec();
  // twoTabForm's section_extra is deployed with rows: [] — there is nothing to move a cell into.
  spec.forms = explicitForm([
    { name: 'tab_general', label: 'General', sections: [{ name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] }] },
    { name: 'tab_extra', label: 'Extra', sections: [{ name: 'section_extra', label: 'Extra', columns: 1, fields: ['new_tier'] }] },
  ]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const seeded = find(calls, 'addElement').find((c) => String(c.args[2]) === '/tabs/1/columns/0/sections/0/rows' && Array.isArray(c.args[3].cells) && c.args[3].cells.length === 0);
  assert.ok(seeded, `an empty row must be seeded in the empty target section; row adds: ${find(calls, 'addElement').filter((c) => /\/rows$/.test(String(c.args[2]))).map((c) => c.args[2]).join(', ')}`);
  const moves = find(calls, 'moveElement');
  assert.strictEqual(moves.length, 1, 'and the field is then moved into it');
  assert.strictEqual(moves[0].args[3], '/tabs/1/columns/0/sections/0/rows/0/cells');
});

test('form topology: a tab renamed in the spec is matched by LABEL, not by position', async () => {
  const spec = makeSpec();
  // Deployed: tab0 = tab_general/"General", tab1 = tab_extra/"Extra".
  // The spec's ONLY tab carries an unknown name but the label of the SECOND tab, so a name match
  // misses and a positional match would wrongly seize tab 0.
  spec.forms = explicitForm([{ name: 'tab_renamed', label: 'Extra', sections: [
    { name: 'section_extra', label: 'Extra Details', columns: 1, fields: ['new_name'] },
  ] }]);
  spec.forms[0].prune = false;
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: twoTabForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'addElement').filter((c) => String(c.args[2]) === '/tabs').length, 0, 'a label hit must not create a second tab');
  // The decisive assertion: sections are matched by name across the WHOLE form, so section_extra
  // resolves under tab 1 no matter which tab matched. Only the TAB patch distinguishes a label hit
  // from a positional one — a positional match would seize tab 0 and relabel "General" to "Extra".
  const tabZeroPatch = find(calls, 'updateElement').find((c) => String(c.args[2]) === '/tabs/0');
  assert.ok(!tabZeroPatch, `tab 0 must not be seized by a positional match; got patch ${JSON.stringify(tabZeroPatch && tabZeroPatch.args[3])}`);
  const secPatch = find(calls, 'updateElement').find((c) => String(c.args[2]) === '/tabs/1/columns/0/sections/0');
  assert.ok(secPatch, `section_extra (under tab 1) should be patched; updateElement pointers: ${find(calls, 'updateElement').map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(secPatch.args[3].label, 'Extra Details');
});


// ---------------------------------------------------------------------------
// Per-field control options on a DEPLOYED form (ADO 6648516 / 6651241 / 6651439 / 6651696).
//
// These live here rather than in form-field-options.test.js because the compile-level tests cannot
// see this code path: reconcileForm builds its own updateElement/moveElement payloads inline, so a
// def-builder assertion would pass while the engine wrote nothing. Same gap that hid the dashboard
// and form description phases until build-level tests were added.
// ---------------------------------------------------------------------------

test('form reconcile: readOnly is applied to an EXISTING field via updateElement on the CONTROL', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patch = find(calls, 'updateElement').find((c) => /\/control$/.test(String(c.args[2])));
  assert.ok(patch, `no control patch issued; updateElement pointers: ${find(calls, 'updateElement').map((c) => c.args[2]).join(', ')}`);
  assert.deepStrictEqual(patch.args[3], { isReadOnly: true });
  // Row 1 is new_tier in the seeded form — proves the RIGHT field was targeted, not just any.
  assert.strictEqual(patch.args[2], '/tabs/0/columns/0/sections/0/rows/1/cells/0/control');
});

test('form reconcile: hidden is applied to an EXISTING field via updateElement on the CELL', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { hidden: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patch = find(calls, 'updateElement').find((c) => /\/cells\/\d+$/.test(String(c.args[2])));
  assert.ok(patch, 'no cell patch issued');
  assert.deepStrictEqual(patch.args[3], { visible: false });
  assert.strictEqual(patch.args[2], '/tabs/0/columns/0/sections/0/rows/1/cells/0');
});

test('form reconcile: a partial control patch PRESERVES fieldName (updateElement merges, it does not replace)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true } } }];
  const { sdk } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  // Read the mutated artifact back: if the patch had REPLACED the control, fieldName would be gone
  // and the field would silently vanish from the form on the next push.
  const form = await sdk.getArtifact('form', 'form-existing');
  const control = form.tabs[0].columns[0].sections[0].rows[1].cells[0].control;
  assert.strictEqual(control.fieldName, 'new_tier', 'the control lost its binding');
  assert.strictEqual(control.isReadOnly, true);
});

// A deployed form can hold a field more than once — a maker places it in a second section — and a spec, which
// places each field once, still declares the state of THE FIELD: a read-only or hidden field is read-only or hidden
// wherever the form shows it. The assertion used to visit the first cell only, so the second stayed editable or
// visible, exactly as the lookup-label repair once left a second cell's label (lookup-cell-labels.js, which visits all).
// `section_more` is a maker's own section: it is neither in the auto layout nor pruned (auto layouts are additive).
function formHoldingTierTwice() {
  const cell = (fn) => ({ cells: [{ control: { fieldName: fn } }] });
  return { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
      columns: [{ width: '100%', sections: [
        { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: false, columns: 1, rows: [cell('new_name'), cell('new_tier')] },
        { id: 's1', name: 'section_more', label: 'More', visible: true, showLabel: true, columns: 1, rows: [cell('new_notes'), cell('new_tier')] },
      ] }] },
  ], bag: { a: [], c: [] } };
}
const FIRST_TIER = '/tabs/0/columns/0/sections/0/rows/1/cells/0';
const SECOND_TIER = '/tabs/0/columns/0/sections/1/rows/1/cells/0';
const controlPatches = (calls) => find(calls, 'updateElement').filter((c) => c.args[0] === 'form' && /\/control$/.test(String(c.args[2])));
const cellPatches = (calls) => find(calls, 'updateElement').filter((c) => c.args[0] === 'form' && /\/cells\/\d+$/.test(String(c.args[2])));

test('form reconcile: readOnly is applied to EVERY cell a deployed form holds the field in', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(controlPatches(calls).map((c) => [c.args[2], c.args[3]]), [
    [`${FIRST_TIER}/control`, { isReadOnly: true }],
    [`${SECOND_TIER}/control`, { isReadOnly: true }],
  ], 'both placements of the field are locked, each patched at its own pointer');
  // Read the mutated artifact back: each cell keeps its binding (updateElement merges) and carries the flag.
  const form = await sdk.getArtifact('form', 'form-existing');
  for (const where of [form.tabs[0].columns[0].sections[0].rows[1], form.tabs[0].columns[0].sections[1].rows[1]]) {
    assert.strictEqual(where.cells[0].control.fieldName, 'new_tier');
    assert.strictEqual(where.cells[0].control.isReadOnly, true);
  }
  assert.ok(!('isReadOnly' in form.tabs[0].columns[0].sections[0].rows[0].cells[0].control), 'a field the spec did not flag stays as it was');
});

test('form reconcile: hidden is applied to EVERY cell a deployed form holds the field in', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { hidden: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(cellPatches(calls).map((c) => [c.args[2], c.args[3]]), [
    [FIRST_TIER, { visible: false }],
    [SECOND_TIER, { visible: false }],
  ], 'both placements of the field are hidden');
});

test('form reconcile: a field that is both readOnly and hidden gets both flags on each of its cells', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true, hidden: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(find(calls, 'updateElement').filter((c) => /\/(control|cells\/\d+)$/.test(String(c.args[2]))).map((c) => [c.args[2], c.args[3]]), [
    [`${FIRST_TIER}/control`, { isReadOnly: true }],
    [FIRST_TIER, { visible: false }],
    [`${SECOND_TIER}/control`, { isReadOnly: true }],
    [SECOND_TIER, { visible: false }],
  ]);
});

test('form reconcile: a flag set on an EXPLICIT layout\'s inline field entry reaches every cell of that field too', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit', prune: false, tabs: [{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', { name: 'new_tier', readOnly: true }] },
  ] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(controlPatches(calls).map((c) => c.args[2]), [`${FIRST_TIER}/control`, `${SECOND_TIER}/control`]);
});

test('form reconcile: a field held ONCE is patched ONCE, and nothing else is touched (the single-placement path is unchanged)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(controlPatches(calls).map((c) => [c.args[2], c.args[3]]), [['/tabs/0/columns/0/sections/0/rows/1/cells/0/control', { isReadOnly: true }]]);
  assert.deepStrictEqual(cellPatches(calls), [], 'no visibility write when the spec asks for none');
});

test('form reconcile: a second cell of a field the spec does NOT flag is left exactly as it is', async () => {
  // The flag is asserted for the field the spec names, never for a neighbour that merely shares a section — and a field the
  // spec says nothing about keeps both cells as they were (a maker's lock or hide survives, as with one cell).
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { readOnly: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual(controlPatches(calls).map((c) => c.args[2]), ['/tabs/0/columns/0/sections/0/rows/0/cells/0/control'], 'only the one cell of new_name');
  const none = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(makeSpec(), { sdk: none.sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.deepStrictEqual([...controlPatches(none.calls), ...cellPatches(none.calls)], [], 'a spec that flags nothing writes no per-control attribute, however many cells a field has');
});

test('form reconcile: the flags are written after each cell is re-read, so a cell the write moved is not patched at a stale pointer', async () => {
  // Each updateElement rewrites the artifact, so every cell is located again just before its own write (as the label repair
  // does). A double that re-sorts the tree on every write would otherwise send the second write to a stale index.
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { readOnly: true } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: formHoldingTierTwice() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const order = calls.filter((c) => (c.name === 'getArtifact' && c.args[0] === 'form') || (c.name === 'updateElement' && /\/control$/.test(String(c.args[2]))))
    .map((c) => (c.name === 'getArtifact' ? 'read' : 'write'));
  const firstWrite = order.indexOf('write');
  assert.strictEqual(order[firstWrite + 1], 'read', 'a read separates the first control write from the second');
  assert.strictEqual(order.filter((x) => x === 'write').length, 2);
});

// A Main form's HEADER and FOOTER hold cells too, and a maker can put a field there as well as in a section. The SDK does not model them: it
// keeps their XML in the form's bag — raw nodes `{ n, a: [[name, value], …], c: [children] }` — and writes it back as it read it. A field the
// spec makes read-only or hidden is so wherever the form shows it, so those cells get the flags too, by an edit of the one attribute (the
// control's `disabled`, the cell's `visible`) that leaves every other attribute and child of the node as it is.
const rawNode = (n, attrs = {}, c = []) => ({ n, a: Object.entries(attrs), c });
const TEXT_CLASS = '{4273EDBD-AC1D-40D3-9FB2-095C621B552D}';
const outerCellNode = (part, field, { cell = {}, control = {}, classid = TEXT_CLASS } = {}) => rawNode('cell', { id: `${part}-cell-${field}`, ...cell },
  [rawNode('labels', {}, [rawNode('label', { description: field, languagecode: '1033' })]), rawNode('control', { id: `${part}_${field}`, classid, datafieldname: field, ...control }), rawNode('extra', { keep: '1' })]);
const outerPart = (part, cells) => ({ node: rawNode(part, { id: `${part}-id`, columns: '1' }, [rawNode('rows', {}, [rawNode('row', {}, cells)])]) });
const withBag = (form, parts) => Object.assign(form, { bag: { a: [], c: parts.map((p, i) => ({ i: i + 1, ...p })) } });
const HEADER_CELL = '/bag/c/0/node/c/0/c/0/c/0';
const FOOTER_CELL = '/bag/c/1/node/c/0/c/0/c/0';
const attrPatches = (calls) => calls.filter((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form' && /^\/bag\//.test(String(c.args[2])))
  .map((c) => [c.name === 'updateElement' ? 'update' : 'add', c.args[2], c.args[3]]);
// header: the control carries `disabled` and the cell `visible`; footer: neither (an absent attribute is added).
const tierInHeaderAndFooter = () => withBag(seedForm('f1', ['new_name', 'new_tier']), [
  outerPart('header', [outerCellNode('header', 'new_tier', { cell: { visible: 'true' }, control: { disabled: 'false' } })]),
  outerPart('footer', [outerCellNode('footer', 'new_tier')]),
]);
const flagSpec = (options) => { const spec = makeSpec(); spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: options } }]; return spec; };
const buildForms = async (spec, form) => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: form });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  return { sdk, calls, after: await sdk.getArtifact('form', 'form-existing') };
};

test('form reconcile: readOnly reaches the field\u2019s cell in the form HEADER and in the FOOTER, by an edit of the control\u2019s one attribute', async () => {
  const { calls, after } = await buildForms(flagSpec({ readOnly: true }), tierInHeaderAndFooter());
  const before = tierInHeaderAndFooter();
  assert.deepStrictEqual(attrPatches(calls), [
    ['update', `${HEADER_CELL}/c/1/a/3`, ['disabled', 'true']],
    ['add', `${FOOTER_CELL}/c/1/a`, ['disabled', 'true']],
  ], 'the header\u2019s attribute is replaced where it stands, the footer\u2019s absent one is appended');
  // …and nothing else of either part changed: every other attribute and child (the label, the unmodeled `extra` node, the
  // cell\u2019s own attributes) is exactly what the form held.
  const expected = JSON.parse(JSON.stringify(before.bag));
  expected.c[0].node.c[0].c[0].c[0].c[1].a[3] = ['disabled', 'true'];
  expected.c[1].node.c[0].c[0].c[0].c[1].a.push(['disabled', 'true']);
  assert.deepStrictEqual(after.bag, expected);
  assert.strictEqual(controlPatches(calls).length, 1, 'the body cell is still patched, once');
});

test('form reconcile: hidden reaches the field\u2019s cell in the header and the footer, by an edit of the cell\u2019s `visible` attribute', async () => {
  const { calls, after } = await buildForms(flagSpec({ hidden: true }), tierInHeaderAndFooter());
  assert.deepStrictEqual(attrPatches(calls), [
    ['update', `${HEADER_CELL}/a/1`, ['visible', 'false']],
    ['add', `${FOOTER_CELL}/a`, ['visible', 'false']],
  ]);
  assert.deepStrictEqual(after.bag.c[0].node.c[0].c[0].c[0].a, [['id', 'header-cell-new_tier'], ['visible', 'false']]);
  assert.deepStrictEqual(after.bag.c[1].node.c[0].c[0].c[0].a, [['id', 'footer-cell-new_tier'], ['visible', 'false']]);
  assert.strictEqual(cellPatches(calls).length, 1, 'the body cell is still hidden, once');
});

test('form reconcile: a field that is both readOnly and hidden gets both flags on every body, header and footer cell', async () => {
  const { calls } = await buildForms(flagSpec({ readOnly: true, hidden: true }), tierInHeaderAndFooter());
  assert.strictEqual(controlPatches(calls).length + cellPatches(calls).length, 2);
  assert.deepStrictEqual(attrPatches(calls).map(([, pointer]) => pointer), [`${HEADER_CELL}/c/1/a/3`, `${HEADER_CELL}/a/1`, `${FOOTER_CELL}/c/1/a`, `${FOOTER_CELL}/a`]);
});

test('form reconcile: a header or footer cell already carrying the flag is not written again, and one of another field is never touched', async () => {
  const flagged = withBag(seedForm('f1', ['new_name', 'new_tier']), [
    outerPart('header', [outerCellNode('header', 'new_tier', { cell: { visible: '0' }, control: { disabled: 'TRUE' } }), outerCellNode('header', 'new_owner')]),
    outerPart('footer', [outerCellNode('footer', 'new_tier', { cell: { visible: 'false' }, control: { disabled: '1' } })]),
  ]);
  const { calls, after } = await buildForms(flagSpec({ readOnly: true, hidden: true }), flagged);
  assert.deepStrictEqual(attrPatches(calls), [], 'xs:boolean spellings of the wanted state are the wanted state: nothing to write');
  assert.deepStrictEqual(after.bag, flagged.bag);
  // A field the spec does not flag keeps its header cell as it is, even when it shares the part with one that is flagged.
  const owner = withBag(seedForm('f1', ['new_name', 'new_tier']), [outerPart('header', [outerCellNode('header', 'new_owner', { control: { disabled: 'false' } })])]);
  assert.deepStrictEqual(attrPatches((await buildForms(flagSpec({ readOnly: true }), owner)).calls), []);
});

test('form reconcile: a header or footer control that is not the field itself (a quick view bound to the lookup) is skipped', async () => {
  const QUICK_VIEW = '{5C5600E0-1D6E-4205-A272-BE80DA87FD42}';
  const form = withBag(seedForm('f1', ['new_name', 'new_tier']), [outerPart('header', [outerCellNode('header', 'new_tier', { classid: QUICK_VIEW, control: { disabled: 'false' } })])]);
  assert.deepStrictEqual(attrPatches((await buildForms(flagSpec({ readOnly: true }), form)).calls), []);
});

test('form reconcile: a field held twice in the header and once in the footer is flagged in all three, each located again after the last write', async () => {
  const form = withBag(seedForm('f1', ['new_name', 'new_tier']), [
    outerPart('header', [outerCellNode('header', 'new_tier', { control: { disabled: 'false' } }), outerCellNode('header', 'new_tier', { control: { disabled: 'false' } })]),
    outerPart('footer', [outerCellNode('footer', 'new_tier', { control: { disabled: 'false' } })]),
  ]);
  const { calls, after } = await buildForms(flagSpec({ readOnly: true }), form);
  assert.strictEqual(attrPatches(calls).length, 3);
  for (const cell of [after.bag.c[0].node.c[0].c[0].c[0], after.bag.c[0].node.c[0].c[0].c[1], after.bag.c[1].node.c[0].c[0].c[0]]) {
    assert.deepStrictEqual(cell.c[1].a.find(([name]) => name === 'disabled'), ['disabled', 'true']);
  }
  const reads = calls.filter((c) => (c.name === 'getArtifact' && c.args[0] === 'form') || (c.name === 'updateElement' && /^\/bag\//.test(String(c.args[2]))) || (c.name === 'addElement' && /^\/bag\//.test(String(c.args[2]))))
    .map((c) => (c.name === 'getArtifact' ? 'read' : 'write')).join(',');
  assert.match(reads, /write,read,write,read,write/, 'a read separates each outer write from the next');
});

test('form reconcile: a form with no header or footer is flagged as before, with no extra write and no read it did not make', async () => {
  const withoutOuter = await buildForms(flagSpec({ readOnly: true, hidden: true }), seedForm('f1', ['new_name', 'new_tier']));
  assert.deepStrictEqual(attrPatches(withoutOuter.calls), []);
  assert.strictEqual(controlPatches(withoutOuter.calls).length, 1);
  assert.strictEqual(cellPatches(withoutOuter.calls).length, 1);
});

test('form reconcile: no header or footer cell is written when the spec asserts neither flag', async () => {
  const { calls } = await buildForms(makeSpec(), tierInHeaderAndFooter());
  assert.deepStrictEqual(attrPatches(calls), []);
});

test('form reconcile: no control/cell patch is issued when the spec asserts neither flag', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patches = find(calls, 'updateElement').filter((c) => /\/(control|cells\/\d+)$/.test(String(c.args[2])));
  assert.deepStrictEqual(patches.map((c) => c.args[2]), [],
    'an ordinary rebuild must not rewrite control attributes — that would clobber maker-applied locks/hides');
});

test('form reconcile: an anchored row is atomically placed after its anchor with same-array compensation', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { after: 'new_tier' } } }];
  // Seeded order: new_name (row 0), new_tier (row 1). Moving new_name after new_tier.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assertRowsWrite(calls, [['new_tier'], ['new_name']]);
  const form = await sdk.getArtifact('form', 'form-existing');
  const order = form.tabs[0].columns[0].sections[0].rows.map((r) => r.cells[0].control.fieldName);
  assert.deepStrictEqual(order, ['new_tier', 'new_name'], 'the deployed form ends up in the authored order');
});

test('form reconcile: repositioning is idempotent — a second build issues no further move', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { after: 'new_tier' } } }];
  // Already in the anchored order, so the reconcile must recognise it and do nothing.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_tier', 'new_name'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'moveElement').length, 0, 'a converged form was reshuffled anyway');
});

test('form reconcile: a shared-row field is atomically placed with the same index compensation', async () => {
  // The seeded form puts every field in its own row, so build a 2-cell row by hand to exercise the
  // other branch. Without this, the cell-move path (and its off-by-one guard) is never executed.
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { after: 'new_tier' } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: [] });
  // Pre-seed the deployed form with one row holding [new_name, new_tier, new_other].
  await sdk.fetchArtifact('form', 'form-existing');
  const seeded = await sdk.getArtifact('form', 'form-existing');
  seeded.tabs[0].columns[0].sections[0].rows = [{ cells: [
    { control: { fieldName: 'new_name' } },
    { control: { fieldName: 'new_tier' } },
    { control: { fieldName: 'new_other' } },
  ] }];
  seeded.tabs[0].columns[0].sections[0].columns = 3;
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assertRowsWrite(calls, [['new_tier', 'new_name', 'new_other']]);
  const form = await sdk.getArtifact('form', 'form-existing');
  const order = form.tabs[0].columns[0].sections[0].rows[0].cells.map((c) => c.control.fieldName);
  assert.deepStrictEqual(order, ['new_tier', 'new_name', 'new_other'], 'cell landed one slot too far right');
});

test('form reconcile: a lone-row field anchored to a non-last cell atomically splits the row', async () => {
  // The row move inserts a row after the ANCHOR'S ROW, i.e. after the last cell of that row. That is
  // flat-adjacent only when the anchor IS the last cell. With a left-column anchor the row move
  // overshoots, the flat check never reports converged, and a no-op move is re-issued forever.
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_late: { after: 'new_tier' } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: [] });
  await sdk.fetchArtifact('form', 'form-existing');
  const seeded = await sdk.getArtifact('form', 'form-existing');
  // A 2-column shape: new_tier is the LEFT cell of row 0; new_late is alone in its own row.
  seeded.tabs[0].columns[0].sections[0].columns = 2;
  seeded.tabs[0].columns[0].sections[0].rows = [
    { cells: [{ control: { fieldName: 'new_tier' } }, { control: { fieldName: 'new_name' } }] },
    { cells: [{ control: { fieldName: 'new_late' } }] },
  ];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  assertRowsWrite(calls, [['new_tier', 'new_late'], ['new_name']]);

  const form = await sdk.getArtifact('form', 'form-existing');
  const rows = form.tabs[0].columns[0].sections[0].rows;
  assert.deepStrictEqual(rows.map((r) => r.cells.map((c) => c.control.fieldName)), [['new_tier', 'new_late'], ['new_name']],
    'the trailing cell needs a new row, and the emptied source row must be removed');
});

test('form reconcile: a lone-row field anchored to a last cell keeps its row in the atomic plan', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_late: { after: 'new_tier' } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: [] });
  await sdk.fetchArtifact('form', 'form-existing');
  const seeded = await sdk.getArtifact('form', 'form-existing');
  // new_tier is now the LAST cell of its row, so inserting the row after it IS flat-adjacent.
  seeded.tabs[0].columns[0].sections[0].columns = 2;
  seeded.tabs[0].columns[0].sections[0].rows = [
    { cells: [{ control: { fieldName: 'new_name' } }, { control: { fieldName: 'new_tier' } }] },
    { cells: [{ control: { fieldName: 'new_other' } }] },
    { cells: [{ control: { fieldName: 'new_late' } }] },
  ];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assertRowsWrite(calls, [['new_name', 'new_tier'], ['new_late'], ['new_other']]);
  const form = await sdk.getArtifact('form', 'form-existing');
  assert.deepStrictEqual(
    form.tabs[0].columns[0].sections[0].rows.map((r) => r.cells.map((c) => c.control.fieldName)),
    [['new_name', 'new_tier'], ['new_late'], ['new_other']],
    'the moved row must land directly after the anchor row'
  );
});

const placementCell = (logical, extra = {}) => ({
  id: `cell-${logical}`, control: { id: `control-${logical}`, fieldName: logical }, ...extra,
});
const placementSection = (rows, columns = 2, name = 'fields') => ({
  id: `section-${name}`, name, label: 'Details', visible: true, showLabel: true, columns, rows,
});
const placementForm = (rows, columns = 2, extraSections = []) => ({
  id: 'form-existing', name: 'Placement', tabs: [{
    name: 'main', label: 'General', visible: true, expanded: true, columns: [{
      width: '100%', sections: [placementSection(rows, columns), ...extraSections],
    }],
  }], bag: { a: [], c: [] },
});
const placementSpec = (fields = ['new_count', 'new_name'], fieldOptions = { new_code: { after: 'new_count' } }, columns = 2) => ({
  solution: { uniqueName: 'ContosoPlacement', publisherPrefix: 'new' },
  app: { name: 'Contoso Placement' },
  entities: [{
    schemaName: 'new_item', displayName: 'Item',
    primaryAttribute: { schemaName: 'new_name', displayName: 'Name' },
    columns: ['new_count', 'new_code', 'new_other', 'new_tail', 'new_span', 'new_extra', 'new_area', 'new_notes'].map((schemaName) => ({
      schemaName, type: schemaName === 'new_count' ? 'Integer' : 'Text',
    })),
  }],
  forms: [{
    entity: 'new_item', name: 'Placement', prune: false,
    tabs: [{ name: 'main', sections: [{ name: 'fields', columns, fields }] }], fieldOptions,
  }],
});
const placementNames = (section) => section.rows.map((r) => r.cells.map((c) => c.control && c.control.fieldName));
const placementWrites = (calls) => calls.filter((c) => c.args[0] === 'form'
  && ['addElement', 'updateElement', 'moveElement', 'removeElement'].includes(c.name));
async function assertPlacementSettled(spec, sdk, calls) {
  const before = clone(await sdk.getArtifact('form', 'form-existing'));
  const start = calls.length;
  const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] });
  assert.strictEqual(built.ok, true, 'the second apply succeeds');
  assert.deepStrictEqual(await sdk.getArtifact('form', 'form-existing'), before, 'the second apply leaves the layout unchanged');
  assert.deepStrictEqual(placementWrites(calls.slice(start)), [], 'the second apply issues no layout mutations');
}
function assertPlacementFits(form) {
  const { rowOccupancy } = require('../../../../../plugins/model-apps/engine/contract/form-occupancy.js');
  for (const tab of form.tabs) for (const column of tab.columns) for (const section of column.sections) {
    assert.ok(rowOccupancy(section.rows).every((row) => row.used <= section.columns),
      `${section.name} must not overflow: ${JSON.stringify(rowOccupancy(section.rows))}`);
  }
}

for (const reversed of [false, true]) {
  test(`after chain: new middle insertion is stable with ${reversed ? 'dependent-first' : 'anchor-first'} options`, async () => {
    const fieldOptions = reversed
      ? { new_notes: { after: 'new_code' }, new_code: { after: 'new_area' } }
      : { new_code: { after: 'new_area' }, new_notes: { after: 'new_code' } };
    const spec = placementSpec(['new_area', 'new_extra', 'new_name'], fieldOptions);
    assert.strictEqual(validateAppSpec(spec).ok, true);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
      { cells: [placementCell('new_area'), placementCell('new_code')] },
      { cells: [placementCell('new_notes'), placementCell('new_name')] },
    ]) });
    const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] });
    assert.strictEqual(built.ok, true);
    assert.deepStrictEqual(built.skipped.layout, [], 'all anchors are satisfiable');
    const form = await sdk.getArtifact('form', 'form-existing');
    assertPlacementFits(form);
    assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]),
      [['new_area', 'new_code'], ['new_notes'], ['new_extra'], ['new_name']]);
    await assertPlacementSettled(spec, sdk, calls);
  });
}

test('after chain: an unvalidated cycle is skipped with a warning and no layout mutations', async () => {
  const spec = placementSpec(['new_area', 'new_name'], {
    new_notes: { after: 'new_code' }, new_code: { after: 'new_notes' },
  });
  assert.ok(validateAppSpec(spec).errors.some((e) => /cycle/.test(e)), 'normal authoring rejects the cycle');
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_area'), placementCell('new_code')] },
    { cells: [placementCell('new_notes'), placementCell('new_name')] },
  ]) });
  const warnings = [];
  const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'], warn: (m) => warnings.push(m) });
  assert.strictEqual(built.ok, true, 'a direct library caller cannot make a cyclic layout nicety fail a build');
  assert.deepStrictEqual(placementWrites(calls), []);
  assert.ok(built.skipped.layout.some((m) => /cycle.*new_(code|notes)|new_(code|notes).*cycle/.test(m)));
  assert.ok(built.skipped.layout.every((m) => warnings.includes(m)));
  await assertPlacementSettled(spec, sdk, calls);
});

test('after chain: a final adjacency check warns when an unvalidated conflicting request remains unsatisfied', async () => {
  const spec = placementSpec(['new_area', 'new_name'], {
    new_code: { after: 'new_area' }, new_notes: { after: 'new_area' },
  });
  assert.ok(validateAppSpec(spec).errors.some((e) => /both anchored/.test(e)));
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_area'), placementCell('new_code')] },
    { cells: [placementCell('new_notes'), placementCell('new_name')] },
  ]) });
  const warnings = [];
  const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'], warn: (m) => warnings.push(m) });
  assert.strictEqual(built.ok, true);
  assert.ok(built.skipped.layout.some((m) => /new_code.*after.*new_area.*(unsatisfied|not adjacent|could not.*satisf)/i.test(m)),
    `accepted but broken adjacency must be visible: ${JSON.stringify(built.skipped.layout)}`);
  assert.ok(built.skipped.layout.every((m) => warnings.includes(m)));
});

test('after placement: a full two-column row splits without losing flat adjacency on either apply', async () => {
  const { rowOccupancy } = require('../../../../../plugins/model-apps/engine/contract/form-occupancy.js');
  const spec = placementSpec();
  // The unlisted field is deliberately kept by prune:false: [count|name] [code] must become
  // [count|code] [name], not the old overflowing [count|code|name].
  const deployed = placementForm([
    { cells: [placementCell('new_count'), placementCell('new_name')] }, { cells: [placementCell('new_code')] },
  ]);
  assert.strictEqual(validateAppSpec(spec).ok, true, 'the counterexample must satisfy the real spec gate');
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  for (let apply = 0; apply < 2; apply += 1) {
    const start = calls.length;
    const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] });
    assert.strictEqual(built.ok, true, `apply ${apply + 1}`);
    const section = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
    assert.ok(rowOccupancy(section.rows).every((row) => row.used <= section.columns),
      `apply ${apply + 1} must not overflow: ${JSON.stringify(rowOccupancy(section.rows))}`);
    assert.deepStrictEqual(section.rows.map((r) => r.cells.map((c) => c.control.fieldName)),
      [['new_count', 'new_code'], ['new_name']], 'the new row keeps the original trailing cell in reading order');
    const code = section.rows[0].cells[1];
    assert.strictEqual(code.id, 'cell-new_code', 'positioning must keep the cell identity');
    assert.strictEqual(code.control.id, 'control-new_code', 'positioning must keep the control identity');
    if (apply) assert.strictEqual(find(calls.slice(start), 'moveElement').length, 0, 'a second apply must not move any field');
  }
});

test('after placement: a shared-row source after the last anchor gets its own safe row', async () => {
  const spec = placementSpec(undefined, { new_code: { after: 'new_name' } });
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count'), placementCell('new_name')] },
    { cells: [placementCell('new_other'), placementCell('new_code')] },
  ]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]),
    [['new_count', 'new_name'], ['new_code'], ['new_other']]);
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: an already-adjacent stored overflow is repaired once without moving the field', async () => {
  const spec = placementSpec();
  // Earlier builds could persist [count|code|name]. Flat adjacency alone must not bless that grid.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count'), placementCell('new_code'), placementCell('new_name')] },
  ]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), [['new_count', 'new_code'], ['new_name']]);
  assert.deepStrictEqual(find(calls, 'moveElement'), [], 'only the overfull row is repacked; the field is already adjacent');
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: an anchor row containing a colspan-2 cell splits by occupied width', async () => {
  const spec = placementSpec(undefined, undefined, 3);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count', { colspan: 2 }), placementCell('new_name')] },
    { cells: [placementCell('new_code')] },
  ], 3) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  const section = form.tabs[0].columns[0].sections[0];
  assert.deepStrictEqual(placementNames(section), [['new_count', 'new_code'], ['new_name']]);
  assert.strictEqual(section.rows[0].cells[0].colspan, 2, 'the maker-set anchor span is not narrowed');
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: a full-width anchor puts the moved cell in a new row before later content', async () => {
  const spec = placementSpec();
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count', { colspan: 2 })] },
    { cells: [placementCell('new_name')] },
    { cells: [placementCell('new_code'), placementCell('new_other')] },
  ]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]),
    [['new_count'], ['new_code'], ['new_name'], ['new_other']]);
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: crossing sections into a full row preserves spans and control state', async () => {
  const spec = placementSpec();
  const code = placementCell('new_code', { colspan: 2, visible: false });
  code.control.isReadOnly = true;
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count'), placementCell('new_name')] },
  ], 2, [placementSection([{ cells: [code, placementCell('new_other')] }], 4, 'source')]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  const [target, source] = form.tabs[0].columns[0].sections;
  assert.deepStrictEqual(placementNames(target), [['new_count'], ['new_code'], ['new_name']]);
  assert.deepStrictEqual(target.rows[1].cells[0], code, 'the existing cell and maker-set state travel intact');
  assert.deepStrictEqual(placementNames(source), [['new_other']]);
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: a cross-section lone-row move narrows an omitted span to the destination grid', async () => {
  const spec = placementSpec(undefined, undefined, 1);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count')] }, { cells: [placementCell('new_name')] },
  ], 1, [placementSection([
    { cells: [placementCell('new_code', { colspan: 2 })] }, { cells: [placementCell('new_other')] },
  ], 2, 'source')]) });
  const warnings = [];
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'], warn: (m) => warnings.push(m) })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  const target = form.tabs[0].columns[0].sections[0];
  assert.deepStrictEqual(placementNames(target), [['new_count'], ['new_code'], ['new_name']]);
  assert.strictEqual(target.rows[1].cells[0].colspan, 1);
  assert.ok(warnings.some((w) => /new_code.*spanned 2 columns.*1-column section 'fields'.*now spans 1/.test(w)),
    `the narrowing is reported: ${JSON.stringify(warnings)}`);
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: one-column row moves remain flat-adjacent and idempotent', async () => {
  const spec = placementSpec(undefined, undefined, 1);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count')] }, { cells: [placementCell('new_name')] }, { cells: [placementCell('new_code')] },
  ], 1) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), [['new_count'], ['new_code'], ['new_name']]);
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: a source row reserved from above stays in place when its field moves', async () => {
  const spec = placementSpec(['new_span', 'new_count', 'new_name']);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_span', { rowspan: 2 })] },
    { cells: [placementCell('new_code')] },
    { cells: [placementCell('new_count')] },
    { cells: [placementCell('new_name')] },
  ]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]),
    [['new_span'], [], ['new_count', 'new_code'], ['new_name']], 'the carried reservation must not pull count into the spanning row');
  await assertPlacementSettled(spec, sdk, calls);
});

test('after placement: carried occupancy with spare capacity permits a safe cell move', async () => {
  const spec = placementSpec(['new_span', 'new_count', 'new_name'], undefined, 3);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_span', { rowspan: 2 })] },
    { cells: [placementCell('new_count')] },
    { cells: [placementCell('new_name'), placementCell('new_code'), placementCell('new_other')] },
  ], 3) });
  const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] });
  assert.strictEqual(built.ok, true);
  assert.deepStrictEqual(built.skipped.layout, [], 'rowspans do not forbid a move that fits without a split');
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]),
    [['new_span'], ['new_count', 'new_code'], ['new_name', 'new_other']]);
  await assertPlacementSettled(spec, sdk, calls);
});

for (const [what, columns, rows] of [
  ['split under carried occupancy', 3, [
    { cells: [placementCell('new_span', { rowspan: 3 })] },
    { cells: [placementCell('new_count'), placementCell('new_name')] },
    { cells: [placementCell('new_other')] },
    { cells: [placementCell('new_code')] },
  ]],
  ['full-width row move under carried occupancy', 2, [
    { cells: [placementCell('new_span', { rowspan: 3 })] },
    { cells: [placementCell('new_count')] },
    { cells: [placementCell('new_name')] },
    { cells: [placementCell('new_code', { colspan: 2 })] },
  ]],
  ['split beside an anchor rowspan', 2, [
    { cells: [placementCell('new_count', { rowspan: 2 }), placementCell('new_name')] },
    { cells: [placementCell('new_other')] },
    { cells: [placementCell('new_code')] },
  ]],
  ['moved rowspan would overflow a later row', 2, [
    { cells: [placementCell('new_count')] },
    { cells: [placementCell('new_name'), placementCell('new_other')] },
    { cells: [placementCell('new_code', { rowspan: 2 })] },
    { cells: [] },
  ]],
]) {
  test(`after placement: ${what} skips with a named warning instead of overflowing`, async () => {
    const spec = placementSpec(what.includes('anchor') || what.includes('later')
      ? ['new_count', 'new_name'] : ['new_span', 'new_count', 'new_name'], undefined, columns);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm(rows, columns) });
    const warnings = [];
    for (let apply = 0; apply < 2; apply += 1) {
      const start = calls.length;
      const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'], warn: (m) => warnings.push(m) });
      assert.strictEqual(built.ok, true, 'positioning is a nicety, never a build failure');
      const form = await sdk.getArtifact('form', 'form-existing');
      assertPlacementFits(form);
      assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), placementNames({ rows }), 'the unsafe move is not half-applied');
      assert.deepStrictEqual(placementWrites(calls.slice(start)), [], 'an unsafe positioning attempt writes nothing');
      assert.strictEqual(built.skipped.layout.length, 1, 'the refusal is machine-readable too');
      assert.match(built.skipped.layout[0], /new_code.*after.*new_count.*(row-spanning|rowspan|reservation)/i);
      assert.ok(warnings.includes(built.skipped.layout[0]), 'the recorded refusal is emitted as a warning');
    }
  });
}

for (const [where, fields, expected] of [
  ['first', ['new_code', 'new_count', 'new_name'], [['new_code', 'new_count'], ['new_name']]],
  ['middle', ['new_count', 'new_code', 'new_name'], [['new_count', 'new_code'], ['new_name']]],
  ['last', ['new_count', 'new_name', 'new_code'], [['new_count', 'new_name'], ['new_code']]],
  ['leading run', ['new_code', 'new_extra', 'new_count', 'new_name'], [['new_code', 'new_extra'], ['new_count'], ['new_name']]],
  ['middle run', ['new_count', 'new_code', 'new_extra', 'new_name'], [['new_count', 'new_code'], ['new_extra'], ['new_name']]],
]) {
  test(`new field placement: explicit ${where} insertion is safe and unchanged on a second apply`, async () => {
    const spec = placementSpec(fields, {});
    assert.strictEqual(validateAppSpec(spec).ok, true);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
      { cells: [placementCell('new_count'), placementCell('new_name')] },
    ]) });
    assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
    const form = await sdk.getArtifact('form', 'form-existing');
    assertPlacementFits(form);
    const section = form.tabs[0].columns[0].sections[0];
    assert.deepStrictEqual(placementNames(section), expected, 'the new field is not merely appended');
    const oldCells = section.rows.flatMap((r) => r.cells).filter((c) => ['new_count', 'new_name'].includes(c.control.fieldName));
    assert.deepStrictEqual(oldCells, [placementCell('new_count'), placementCell('new_name')], 'existing identities, state and relative order survive');
    await assertPlacementSettled(spec, sdk, calls);
  });
}

test('new field placement: first insertion before a full-width successor keeps its maker-set colspan', async () => {
  const spec = placementSpec(['new_code', 'new_count', 'new_name'], {});
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
    { cells: [placementCell('new_count', { colspan: 2 })] }, { cells: [placementCell('new_name')] },
  ]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  const section = form.tabs[0].columns[0].sections[0];
  assert.deepStrictEqual(placementNames(section), [['new_code'], ['new_count'], ['new_name']]);
  assert.strictEqual(section.rows[1].cells[0].colspan, 2);
  await assertPlacementSettled(spec, sdk, calls);
});

test('new field placement: all-new section keeps the compiled order without corrective moves', async () => {
  const spec = placementSpec(['new_count', 'new_code', 'new_name'], {});
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([]) });
  assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
  const form = await sdk.getArtifact('form', 'form-existing');
  assertPlacementFits(form);
  assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), [['new_count', 'new_code'], ['new_name']]);
  assert.deepStrictEqual(find(calls, 'moveElement'), [], 'adding in order already satisfies the list');
  await assertPlacementSettled(spec, sdk, calls);
});

for (const [fields, expected] of [
  [['new_name', 'new_count'], [['new_count', 'new_name']]],
  [['new_count', 'new_code', 'new_name'], [['new_name', 'new_count'], ['new_code']]],
]) {
  test(`field order contract: existing fields are not reordered for ${fields.join(', ')}`, async () => {
    const spec = placementSpec(fields, {});
    const existing = fields.includes('new_code') ? ['new_name', 'new_count'] : ['new_count', 'new_name'];
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm([
      { cells: existing.map((logical) => placementCell(logical)) },
    ]) });
    assert.strictEqual((await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'] })).ok, true);
    const form = await sdk.getArtifact('form', 'form-existing');
    assertPlacementFits(form);
    assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), expected,
      'new placement is relative to its predecessor, not a promise to reorder existing fields');
    assert.deepStrictEqual(find(calls, 'moveElement'), [], 'existing relative order is deliberately not converged');
    await assertPlacementSettled(spec, sdk, calls);
  });
}

for (const [where, columns, fields, rows, expected, anchor] of [
  ['middle under carried occupancy', 3, ['new_span', 'new_count', 'new_code', 'new_name'], [
    { cells: [placementCell('new_span', { rowspan: 3 })] },
    { cells: [placementCell('new_count'), placementCell('new_name')] },
    { cells: [placementCell('new_other')] },
  ], [['new_span'], ['new_count', 'new_name'], ['new_other', 'new_code']], 'after.*new_count'],
  ['first beside a rowspan', 2, ['new_code', 'new_count', 'new_name'], [
    { cells: [placementCell('new_count', { rowspan: 2 }), placementCell('new_name')] },
    { cells: [placementCell('new_other')] },
  ], [['new_count', 'new_name'], ['new_other'], ['new_code']], 'before.*new_count'],
]) {
  test(`new field placement: unsafe ${where} keeps the safe append and warns`, async () => {
    const spec = placementSpec(fields, {}, columns);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: placementForm(rows, columns) });
    const warnings = [];
    const built = await runSdkBuild(spec, { sdk, apply: true, phases: ['forms'], warn: (m) => warnings.push(m) });
    assert.strictEqual(built.ok, true);
    const form = await sdk.getArtifact('form', 'form-existing');
    assertPlacementFits(form);
    assert.deepStrictEqual(placementNames(form.tabs[0].columns[0].sections[0]), expected);
    assert.deepStrictEqual(find(calls, 'moveElement'), [], 'only the safe add happens, never half of an unsafe placement');
    assert.strictEqual(built.skipped.layout.length, 1);
    assert.match(built.skipped.layout[0], new RegExp(`new_code.*${anchor}.*(row-spanning|rowspan|reservation)`, 'i'));
    assert.ok(warnings.includes(built.skipped.layout[0]));
    await assertPlacementSettled(spec, sdk, calls);
  });
}

test('form reconcile: a second build over an anchored 2-column form issues NO move (it converges)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_late: { after: 'new_tier' } } }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: [] });
  await sdk.fetchArtifact('form', 'form-existing');
  const seeded = await sdk.getArtifact('form', 'form-existing');
  // Already correct: new_late is flat-adjacent after new_tier, across a row boundary.
  seeded.tabs[0].columns[0].sections[0].columns = 2;
  seeded.tabs[0].columns[0].sections[0].rows = [
    { cells: [{ control: { fieldName: 'new_name' } }, { control: { fieldName: 'new_tier' } }] },
    { cells: [{ control: { fieldName: 'new_late' } }] },
  ];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'moveElement').length, 0, 'a converged 2-column form was shuffled anyway');
});

// ---------------------------------------------------------------------------
// #496 — an EXISTING view/chart never got its description reconciled.
//
// The reported case is the platform's auto-generated "Active <Plural>" view: it already exists when
// the views phase runs, so the build reconciles onto it and the authored description was only ever
// written on CREATE. Charts are the same class, via a different mechanic (see the test comments).
// ---------------------------------------------------------------------------

test('view reconcile: an authored description is written to an EXISTING view', async () => {
  const spec = makeSpec();
  spec.views = [{ entity: 'new_ticket', name: 'Active Tickets', description: 'Open work, newest first.', columns: ['new_subject'] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingViewColumns: [{ name: 'new_subject', width: 100, order: 0 }] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  const patch = find(calls, 'updateElement').find((c) => c.args[0] === 'view' && c.args[2] === '/description');
  assert.ok(patch, `no description write; updateElement pointers: ${find(calls, 'updateElement').map((c) => c.args[2]).join(', ')}`);
  assert.strictEqual(patch.args[3], 'Open work, newest first.');
  // ORDER is the whole mechanic: the local artifact mutation reaches Dataverse ONLY via the push, so
  // a description write placed after `pushArtifact` would be a no-op that still looks correct.
  // Asserting "a push happened" does not catch that — assert the sequence.
  const push = find(calls, 'pushArtifact').find((c) => c.args[0] === 'view');
  assert.ok(push, 'the view must still be pushed');
  assert.ok(calls.indexOf(patch) < calls.indexOf(push),
    'the description must be written BEFORE the push, or it never reaches Dataverse');
});

test('view reconcile: an UNSET description never blanks the deployed one', async () => {
  const spec = makeSpec();
  // viewDef emits `description: v.description || ''`, so an unset description is '' — writing that
  // would wipe text a maker typed in the UI. The deployed view MUST carry a description here, or the
  // guard is untested: with both sides empty the write is skipped either way.
  spec.views = [{ entity: 'new_ticket', name: 'Active Tickets', columns: ['new_subject'] }];
  const { sdk, calls } = mockSdk({
    artifactsExist: true,
    existingViewColumns: [{ name: 'new_subject', width: 100, order: 0 }],
    existingViewDescription: 'Text a maker typed in the UI.',
  });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  assert.strictEqual(find(calls, 'updateElement').filter((c) => c.args[2] === '/description').length, 0,
    'an unset description must not be written at all');
  const view = await sdk.getArtifact('view', 'view-existing');
  assert.strictEqual(view.description, 'Text a maker typed in the UI.', 'the deployed description was blanked');
});

test('view reconcile: a description that already matches is not rewritten', async () => {
  const spec = makeSpec();
  spec.views = [{ entity: 'new_ticket', name: 'Active Tickets', description: 'Already correct.', columns: ['new_subject'] }];
  const { sdk, calls } = mockSdk({
    artifactsExist: true,
    existingViewColumns: [{ name: 'new_subject', width: 100, order: 0 }],
    existingViewDescription: 'Already correct.',
  });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  assert.strictEqual(find(calls, 'updateElement').filter((c) => c.args[2] === '/description').length, 0,
    'an ordinary rebuild must issue no extra write');
});

test('chart reconcile: an authored description is PATCHed on an existing chart, without pushing the chart', async () => {
  const spec = makeSpec();
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: 'Ticket mix by priority.' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingChartDescription: 'stale text' });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'charts'] });
  const upd = find(calls, 'updateRecord').find((c) => c.args[0] === 'savedqueryvisualization');
  assert.ok(upd, `no chart description PATCH; updateRecord targets: ${find(calls, 'updateRecord').map((c) => c.args[0]).join(', ')}`);
  assert.deepStrictEqual(upd.args[2], { description: 'Ticket mix by priority.' });
  // Pushing an existing chart would regenerate datadescription/presentationdescription from the
  // deserialized model — a serialize round trip this phase has never subjected maker charts to.
  assert.ok(!find(calls, 'pushArtifact').some((c) => c.args[0] === 'chart'), 'an existing chart must NOT be pushed');
});

test('chart reconcile: an unset or already-matching description issues no write', async () => {
  const unset = makeSpec();
  unset.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count' }];
  let h = mockSdk({ artifactsExist: true, existingChartDescription: 'maker text' });
  await runSdkBuild(unset, { sdk: h.sdk, apply: true, phases: ['solution', 'data-model', 'charts'] });
  assert.strictEqual(find(h.calls, 'updateRecord').filter((c) => c.args[0] === 'savedqueryvisualization').length, 0,
    'an unset description must not blank the deployed one');

  const same = makeSpec();
  same.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: 'maker text' }];
  h = mockSdk({ artifactsExist: true, existingChartDescription: 'maker text' });
  await runSdkBuild(same, { sdk: h.sdk, apply: true, phases: ['solution', 'data-model', 'charts'] });
  assert.strictEqual(find(h.calls, 'updateRecord').filter((c) => c.args[0] === 'savedqueryvisualization').length, 0,
    'a matching description must not be rewritten');
});

test('view reconcile: a description with surrounding whitespace converges in ONE build, not two', async () => {
  // validateDescription only rejects a FULLY blank description, so "  text  " is legal. The reconcile
  // compares and writes `.trim()`, so if the CREATE path stored the untrimmed value the two would
  // disagree and every first rebuild would issue one spurious write before settling. Both paths trim.
  const spec = makeSpec();
  spec.views = [{ entity: 'new_ticket', name: 'Active Tickets', description: '  Open work, newest first.  ', columns: ['new_subject'] }];
  const { sdk, calls } = mockSdk({
    artifactsExist: true,
    existingViewColumns: [{ name: 'new_subject', width: 100, order: 0 }],
    // What the CREATE path would have stored for that same spec value.
    existingViewDescription: 'Open work, newest first.',
  });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  assert.strictEqual(find(calls, 'updateElement').filter((c) => c.args[2] === '/description').length, 0,
    'an untrimmed spec value must match what create stored, or every rebuild rewrites it');
});

test('viewDef/chartDef trim the description they store, matching what the reconcile compares against', () => {
  const spec = makeSpec();
  assert.strictEqual(viewDef(spec, { entity: 'new_ticket', name: 'V', description: '  padded  ', columns: ['new_subject'] }).description, 'padded');
  assert.strictEqual(chartDef(spec, { entity: 'new_ticket', name: 'C', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: '  padded  ' }).description, 'padded');
  // An absent description is still '' (not undefined) — the def shape the SDK requires.
  assert.strictEqual(viewDef(spec, { entity: 'new_ticket', name: 'V', columns: ['new_subject'] }).description, '');
});

test('chart reconcile: the CURRENT description is read from the UNPUBLISHED layer, not a plain query', async () => {
  // Measured on a live org: a chart description PATCH lands on the UNPUBLISHED layer, while a plain
  // or filtered GET returns the PUBLISHED row:
  //   PATCH description -> plain GET: old value | RetrieveUnpublished(): new value
  // Reading the published value would compare across layers, so the guard would see a difference on
  // every rebuild and re-issue the identical PATCH forever. `chartApi.get` (behind fetchArtifact)
  // uses RetrieveUnpublished, which is the layer the PATCH writes to.
  const spec = makeSpec();
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: 'Ticket mix by priority.' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingChartDescription: 'Ticket mix by priority.' });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'charts'] });
  assert.ok(find(calls, 'fetchArtifact').some((c) => c.args[0] === 'chart'),
    'the current description must be read through the artifact surface (RetrieveUnpublished)');
  assert.strictEqual(find(calls, 'queryRecords').filter((c) => c.args[0] === 'savedqueryvisualization').length, 0,
    'a plain query reads the PUBLISHED row and would never converge');
  assert.strictEqual(find(calls, 'updateRecord').filter((c) => c.args[0] === 'savedqueryvisualization').length, 0,
    'an already-matching description must not be rewritten');
  assert.ok(!find(calls, 'pushArtifact').some((c) => c.args[0] === 'chart'), 'reading must not push the chart');
});

test('publish: an EXISTING chart with no description to reconcile is never published (it is not in the workspace)', async () => {
  // publishArtifact requires the artifact to be workspace-resident — readRaw -> readLocal THROWS
  // ArtifactNotFoundError rather than lazily fetching — and `findArtifact` does not populate the
  // workspace. Handing publish a merely-discovered id therefore halts the phase. Nothing was
  // changed on this chart, so there is nothing to publish either: correctness and semantics agree.
  const spec = makeSpec();
  spec.forms = [];
  spec.views = [];
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingChartDescription: 'maker text' });
  const res = await runSdkBuild(spec, { sdk, apply: true, publish: true, phases: ['solution', 'data-model', 'charts', 'publish'] });
  assert.strictEqual(res.ok, true, `the build must not halt: ${JSON.stringify(res.errors)}`);
  assert.ok(!find(calls, 'publishArtifact').some((c) => c.args[0] === 'chart'),
    'an untouched, unfetched chart must not be handed to publish');
});

test('publish: an existing chart whose description WAS reconciled is published (the write needs it)', async () => {
  // The PATCH lands on the unpublished layer, so the entity must be published for the new text to be
  // served — and the reconcile fetched the chart, so it IS workspace-resident and publishable.
  const spec = makeSpec();
  spec.forms = [];
  spec.views = [];
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: 'New text.' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingChartDescription: 'stale text' });
  const res = await runSdkBuild(spec, { sdk, apply: true, publish: true, phases: ['solution', 'data-model', 'charts', 'publish'] });
  assert.strictEqual(res.ok, true, JSON.stringify(res.errors));
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'chart'),
    'a reconciled description must be published or it stays on the unpublished layer');
});

test('publish: an entity carrying ONLY charts is still published', async () => {
  // perEntity was built from forms and views only, so a chart-only entity was never published by any
  // path — leaving a reconciled description written to the unpublished layer and invisible.
  const spec = makeSpec();
  spec.forms = [];
  spec.views = [];
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count' }];
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, publish: true, phases: ['solution', 'data-model', 'charts', 'publish'] });
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'chart'),
    `a chart-only entity was not published; published: ${JSON.stringify(find(calls, 'publishArtifact').map((c) => c.args[0]))}`);
});

test('chart reconcile: a FAILED description write is warned about and reflected in the skip line', async () => {
  const spec = makeSpec();
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', description: 'Ticket mix by priority.' }];
  const { sdk } = mockSdk({ artifactsExist: true, existingChartDescription: 'stale text' });
  const base = sdk.updateRecord;
  sdk.updateRecord = async (e, id, data) => {
    if (e === 'savedqueryvisualization') throw new Error('403 write rejected');
    return base(e, id, data);
  };
  const warnings = [];
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'charts'], warn: (m) => warnings.push(m), emit: (e) => events.push(e) });
  // Silence here would be the worst outcome: the skip line says "chart edits aren't applied on
  // rebuild", so an operator whose write was rejected would read that as expected and never look.
  assert.ok(warnings.some((w) => /By Priority/.test(w) && /description/.test(w)),
    `a rejected description write must warn; warnings: ${JSON.stringify(warnings)}`);
  // The title claims the skip line reflects it, so assert that too rather than leaving `events`
  // collected and unchecked. A REJECTED write must NOT claim it reconciled anything.
  const skip = events.find((e) => e.status === 'skip' && /By Priority/.test(e.label || ''));
  assert.ok(skip, 'the chart still emits a skip event');
  assert.doesNotMatch(skip.label, /description reconciled/,
    'a failed write must not report a reconciled description');
});

test('chart reconcile: the skip line distinguishes "description reconciled" from "nothing to do"', async () => {
  const mk = async (existing, description) => {
    const spec = makeSpec();
    spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count', ...(description ? { description } : {}) }];
    const { sdk } = mockSdk({ artifactsExist: true, existingChartDescription: existing });
    const events = [];
    await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'charts'], emit: (e) => events.push(e) });
    return (events.find((e) => e.status === 'skip' && /By Priority/.test(e.label || '')) || {}).label || '';
  };
  assert.match(await mk('stale text', 'Ticket mix by priority.'), /description reconciled/);
  assert.doesNotMatch(await mk('already right', 'already right'), /description reconciled/);
  assert.doesNotMatch(await mk('maker text', null), /description reconciled/);
});

test('chart reconcile: an EXISTING chart is still added to the solution', async () => {
  // The branch used to return without adding it, so a chart the spec claims was absent from the
  // exported solution — and invisible to teardown. It is no longer a pure skip: it now mutates the
  // chart, so it must also own it.
  const spec = makeSpec();
  spec.charts = [{ entity: 'new_ticket', name: 'By Priority', chartType: 'Pie', groupBy: 'new_priority', measure: 'count' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingChartDescription: 'x' });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'charts'] });
  assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0] && c.args[0].componentType === 59),
    `existing chart not added to the solution; components: ${JSON.stringify(find(calls, 'addSolutionComponent').map((c) => c.args[0].componentType))} (chart is 59)`);
});

test('form reconcile: an explicit layout with prune:false keeps fields it does not list', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit', prune: false,
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_manual'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.strictEqual(find(calls, 'removeElement').length, 0,
    'prune:false must let an author restyle/reorder a subset without re-declaring the whole form');
});

test('form reconcile: an explicit layout still prunes BY DEFAULT (prune:false is opt-in, not the new default)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_manual'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.ok(find(calls, 'removeElement').length > 0, 'default explicit-layout pruning regressed');
});

test('form reconcile: authorized removals prune only fields approved when the run started', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_manual'] });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], authorizedFormRemovals: new Map([['form-existing', new Set(['new_tier'])]]), warn: (m) => warnings.push(m) });
  // new_tier's cell, then the row it left empty; new_manual's cell and row stay.
  assert.deepStrictEqual(find(calls, 'removeElement').map((c) => c.args[2]), ['/tabs/0/columns/0/sections/0/rows/1/cells/0', '/tabs/0/columns/0/sections/0/rows/1']);
  assert.ok(warnings.some((w) => /new_manual/.test(w) && /not among the removals authorized when this run started/.test(w)), 'the kept field is reported');
});

test('form reconcile: authorized-removal form ids are normalized before fencing', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_manual'] });
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], authorizedFormRemovals: new Map([['{FORM-EXISTING}', new Set(['new_tier'])]]) });
  assert.deepStrictEqual(find(calls, 'removeElement').map((c) => c.args[2]), ['/tabs/0/columns/0/sections/0/rows/1/cells/0', '/tabs/0/columns/0/sections/0/rows/1']);
  assert.deepStrictEqual(result.skipped.unauthorizedRemovals, [{ formId: 'form-existing', form: 'Customer', field: 'new_manual' }]);
});

test('form reconcile: an empty authorized set keeps mid-run fields on a form seen by the gate', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_manual'] });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], authorizedFormRemovals: new Map([['form-existing', new Set()]]), warn: (m) => warnings.push(m) });
  assert.strictEqual(find(calls, 'removeElement').length, 0, 'newly appeared field is fenced off');
  assert.ok(warnings.some((w) => /new_manual/.test(w)), 'kept field is reported');
});

test('form reconcile: a supplied authorized-removals map fences forms absent from it', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], authorizedFormRemovals: new Map() });
  assert.strictEqual(find(calls, 'removeElement').length, 0, 'forms outside a supplied map are fenced with an empty approval set');
});

test('form reconcile: a supplied map fences a form id absent from the gate snapshot', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_late'] });
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], authorizedFormRemovals: new Map() });
  assert.strictEqual(find(calls, 'removeElement').length, 0, 'a form absent from the gate-time map is fenced with an empty set');
  assert.deepStrictEqual(result.skipped.unauthorizedRemovals, [{ formId: 'form-existing', form: 'Customer', field: 'new_late' }]);
});

test('form reconcile: no authorized-removals map prunes as before', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_name'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  assert.ok(find(calls, 'removeElement').length > 0, 'legacy behavior remains when the gate did not supply a fence');
});

test('form build: a BigInt column is never added to a form by the auto layout', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_tracking', displayName: 'Tracking', type: 'BigInt' });
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const added = formFieldLogicals(await sdk.getArtifact('form', 'form-existing'));
  assert.ok(!added.includes('new_tracking'),
    `BigInt reached the form: ${added.filter(Boolean).join(', ')} — UCI cannot render it ("Error loading control")`);
  assert.ok(added.includes('new_tier'), 'the BigInt skip must not suppress ordinary columns');
});

test('form reconcile: the entity primary field is never pruned, even when an explicit layout omits it', async () => {
  const spec = makeSpec();
  // Explicit layout omits the primary (new_name) — authors often rely on the header primary field.
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit',
    tabs: [{ label: 'General', sections: [{ label: 'Details', columns: 1, fields: ['new_tier'] }] }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormFields: ['new_name', 'new_tier', 'new_extra'] });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  // Fields removed via removeElement; pointer row index identifies the field
  const removedPtrs = find(calls, 'removeElement').map((c) => c.args[2]);
  assert.ok(!removedPtrs.some((ptr) => /\/rows\/0\//.test(ptr)), 'the primary field (row 0, new_name) is protected from pruning');
  assert.ok(removedPtrs.some((ptr) => /\/rows\/2\//.test(ptr)), 'a genuinely dropped field (row 2, new_extra) is still removed');
});

test('Gap 2: our (custom) main form is promoted to the entity default (isdefault) and NOTHING is deactivated', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const upd = find(calls, 'updateRecord').filter((c) => c.args[0] === 'systemform');
  assert.ok(upd.some((c) => c.args[2] && c.args[2].isdefault === true), 'our main form is marked isdefault=true');
  // Deactivation is destructive (disables sibling/role-based + env-wide OOB forms), so it must NOT happen.
  assert.ok(!upd.some((c) => c.args[2] && Object.prototype.hasOwnProperty.call(c.args[2], 'formactivationstate')), 'no form is deactivated');
  assert.ok(
    find(calls, 'queryRecords').some((c) => c.args[0] === 'systemform' && /name eq '/.test((c.args[1] || {}).filter || '') && /type eq 2/.test((c.args[1] || {}).filter || '')),
    'form resolved by (entity, name, TYPE) — the type-scoped query targets our Main form, not a same-named Quick View / Card sibling'
  );
});

test('#6 opt-in: forms[].deactivateOtherMainForms deactivates OTHER active main forms on our custom table', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'auto', deactivateOtherMainForms: true }];
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const upd = find(calls, 'updateRecord').filter((c) => c.args[0] === 'systemform');
  assert.ok(upd.some((c) => c.args[2] && c.args[2].isdefault === true), 'our form is still promoted default');
  // The OTHER main form (the mock's stock-info) is deactivated (formactivationstate 0); ours is not.
  const deacts = upd.filter((c) => c.args[2] && c.args[2].formactivationstate === 0);
  assert.ok(deacts.some((c) => c.args[1] === 'stock-info'), 'the stock Information form is deactivated');
  assert.ok(!deacts.some((c) => c.args[1] === 'form-existing'), 'our own form is never deactivated');
  assert.ok(
    find(calls, 'queryRecords').some((c) => c.args[0] === 'systemform' && /type eq 2/.test((c.args[1] || {}).filter || '')),
    'queried the entity main forms (type 2) to find the ones to deactivate'
  );
});

test('#6 deactivation NEVER runs on a reused/system table even when the form flags it', async () => {
  const spec = makeSpec();
  spec.entities[0].existing = true; // mark new_customer as reused/system
  spec.forms = [{ entity: spec.entities[0].schemaName, name: 'Reused', layout: 'auto', deactivateOtherMainForms: true }];
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const upd = find(calls, 'updateRecord').filter((c) => c.args[0] === 'systemform');
  assert.ok(!upd.some((c) => c.args[2] && c.args[2].formactivationstate === 0), 'no deactivation on a reused/system table even when flagged');
  assert.ok(!upd.some((c) => c.args[2] && c.args[2].isdefault === true), 'and the reused table default is never re-pointed');
});

test('#6 (hardening) if the isdefault promote FAILS, the other forms are NOT deactivated (no bricked default)', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'auto', deactivateOtherMainForms: true }];
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  // Make ONLY the isdefault promote fail; other systemform writes (a deactivation) would still record.
  const realUpdate = sdk.updateRecord;
  sdk.updateRecord = async (e, id, data) => {
    if (e === 'systemform' && data && data.isdefault === true) throw new Error('promote failed');
    return realUpdate(e, id, data);
  };
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const upd = find(calls, 'updateRecord').filter((c) => c.args[0] === 'systemform');
  assert.ok(!upd.some((c) => c.args[2] && c.args[2].formactivationstate === 0),
    'a failed promote must skip deactivation so the entity is not left with a deactivated default and no active default');
});

test('Gap 2: a Main form on a reused/system table is NOT promoted (never re-points a shared table default form)', async () => {
  // A system table (not prefixed with the solution publisher prefix, or flagged existing) must never
  // have its default form touched — that is an environment-wide side effect on shared data.
  const spec = makeSpec();
  spec.entities[0].existing = true; // mark the first entity as reused
  const reusedEntity = spec.entities[0].schemaName.toLowerCase();
  spec.forms = [{ entity: spec.entities[0].schemaName, type: 'main', name: 'Reused Form', layout: 'auto' }];
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const promotedReused = find(calls, 'updateRecord').some((c) => c.args[0] === 'systemform' && c.args[2] && c.args[2].isdefault === true);
  assert.ok(!promotedReused, `no isdefault write for the reused table ${reusedEntity}`);
});

test('view update-in-place: an existing view has its columns reconciled (existing UNION spec) via setViewColumns', async () => {
  // Seed the deployed view with a manually-added column that a union must preserve.
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingViewColumns: [{ name: 'new_manual', width: 100, order: 0 }] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views'] });
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'view'), 'no new view created on edit');
  // View columns are now reconciled via updateElement('/columns') (setViewColumns was retired)
  const setCols = find(calls, 'updateElement').filter((c) => c.args[2] === '/columns');
  assert.ok(setCols.length > 0, 'view columns reconciled via updateElement(/columns)');
  assert.ok(setCols[0].args[3].map((c) => c.name).includes('new_manual'), 'a manually-added column is preserved (union, not replace)');
});

test('chart update-in-place is unsupported: an existing chart is skipped with a reason, not silently rebuilt', async () => {
  const events = [];
  const { sdk, calls } = mockSdk({ artifactsExist: true });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'charts'], emit: (e) => events.push(e) });
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'chart'), 'existing chart not recreated');
  assert.ok(events.some((e) => e.phase === 'charts' && e.status === 'skip' && /aren't applied on rebuild/.test(e.label)), 'existing chart skipped with a clear reason');
});

test('formFieldLogicals extracts bound field names (excludes the notes control), deduped + lowercased', () => {
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' },
    entities: [{ schemaName: 'new_task', primaryAttribute: { schemaName: 'new_name', displayName: 'T' }, columns: [{ schemaName: 'new_priority', displayName: 'P', type: 'Text' }], hasNotes: true }],
    relationships: [{ type: 'OneToMany', referenced: 'new_project', referencing: 'new_task', lookup: { schemaName: 'new_ProjectId', displayName: 'Project' } }],
  };
  const def = compileFormIntent(spec, { entity: 'new_task', name: 'T', layout: 'auto', notes: true }, { notesClassId: 'notes-classid' });
  assert.deepStrictEqual(formFieldLogicals(def), ['new_name', 'new_priority', 'new_projectid']);
});

test('edit flow: an existing (page-less) app has its sitemap rewritten so subarea edits land', async () => {
  // Re-running the build against an app that already exists must not silently drop requested
  // subarea add/rename/reorder edits (the sitemap was previously write-once on create).
  const spec = makeSpec();
  const { sdk, calls } = mockSdk({ artifactsExist: true }); // findArtifact('app') -> 'app-existing'
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms', 'app-shell'] });
  // No duplicate app is created...
  assert.ok(!find(calls, 'createArtifact').some((c) => c.args[0] === 'app'), 'no duplicate app created');
  // ...but the sitemap + components are rewritten from the current spec.
  // Sitemap is now updated via updateElement('app', id, '/siteMap', siteMap) (setAppDefinition retired)
  const setDef = find(calls, 'updateElement').find((c) => c.args[1] === 'app-existing' && c.args[2] === '/siteMap');
  assert.ok(setDef, 'existing app sitemap rewritten via updateElement(/siteMap)');
  const subs = setDef.args[3].areas[0].groups[0].subAreas;
  assert.ok(subs.some((s) => s.type === 'Entity' && s.entity === 'new_customer'), 'entity subarea present in rewritten sitemap');
  // Fetched into this session's workspace before push (also fixes cross-session publish), then
  // pushed + published so the nav change actually goes live.
  assert.ok(find(calls, 'fetchArtifact').some((c) => c.args[0] === 'app' && c.args[1] === 'app-existing'), 'app fetched (workspace hydration) before push');
  assert.ok(find(calls, 'pushArtifact').some((c) => c.args[0] === 'app' && c.args[1] === 'app-existing'), 'app pushed');
  assert.ok(find(calls, 'publishArtifact').some((c) => c.args[0] === 'app' && c.args[1] === 'app-existing'), 'page-less app published so the nav updates');
});

test('idempotency: absent artifacts are created as normal', async () => {
  const spec = makeSpec();
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms'] });
  const created = find(calls, 'createArtifact').map((c) => c.args[0]);
  assert.ok(created.includes('view') && created.includes('chart') && created.includes('form'), 'artifacts created when absent');
});

test('sample-data seeding is delegated to the SDK record-graph seeder', async () => {
  const spec = makeSpec();
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true, phases: ['solution', 'data-model', 'sample-data'] });
  const seeded = find(calls, 'seedRecordGraph');
  const totalRecords = seeded.reduce((n, c) => n + c.args[0].reduce((m, g) => m + g.records.length, 0), 0);
  assert.strictEqual(totalRecords, 2, 'both sample rows handed to seedRecordGraph');
  // Resolve-by-name idempotency (reuse of existing rows) is enforced inside the SDK
  // (cds-maker-sdk RecordGraphApi.test.ts), not in the plugin.
});

test('sample-data groups are seeded parents-before-children (topological order)', async () => {
  const spec = makeSpec();
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, sampleData: true, phases: ['solution', 'data-model', 'sample-data'] });
  const order = find(calls, 'seedRecordGraph').map((c) => c.args[0][0].entityLogical);
  assert.ok(order.indexOf('new_customer') < order.indexOf('new_ticket'), 'parent seeded before child');
});

test('alt-key creation still halts on a genuine (non-duplicate) error', async () => {
  const spec = makeSpec();
  spec.entities[0].alternateKeys = [{ schemaName: 'new_namekey', displayName: 'Name Key', columns: ['new_name'] }];
  const { sdk } = mockSdk({ altKeyError: true });
  await assert.rejects(runSdkBuild(spec, { sdk, apply: true }), /data-model failed/);
});

test('statusReason without the data-model phase halts loudly (no silent default status)', async () => {
  const spec = makeSpec();
  spec.entities[1].statusReasons = [{ label: 'Escalated', state: 'Active' }];
  spec.sampleData.new_ticket[0].statusReason = 'Escalated';
  const { sdk } = mockSdk();
  // skip data-model -> the status value is never captured; the guard must halt.
  await assert.rejects(
    runSdkBuild(spec, { sdk, apply: true, sampleData: true, phases: resolvePhases({ skip: ['data-model'] }) }),
    /status value wasn't captured/
  );
});

test('view filters: no-value ops, in/not-in groups, and Choice-label resolution', () => {
  const spec = makeSpec();
  const def = viewDef(spec, { entity: 'new_ticket', name: 'My Open', columns: ['new_subject'], activeOnly: true,
    filters: [
      { attr: 'ownerid', op: 'eq-userid' },
      { attr: 'new_priority', op: 'not-in', values: ['Low'] },
      { attr: 'modifiedon', op: 'this-week' },
    ] });
  const conds = def.filters.conditions;
  assert.ok(conds.some((c) => c.attribute === 'statecode' && c.value === '0'), 'activeOnly retained');
  const owner = conds.find((c) => c.attribute === 'ownerid');
  assert.strictEqual(owner.operator, 'eq-userid');
  assert.strictEqual(owner.value, undefined, 'no-value operator omits value');
  assert.ok(conds.some((c) => c.attribute === 'modifiedon' && c.operator === 'this-week' && c.value === undefined));
  const grp = def.filters.groups.find((g) => g.type === 'and');
  assert.ok(grp, 'not-in becomes a nested AND group');
  assert.strictEqual(grp.conditions[0].operator, 'ne');
  assert.strictEqual(grp.conditions[0].value, '100000000', "'Low' resolved to its option int");
});

test('formDef honors explicit tabs/sections/columns', () => {
  const def = compileFormIntent(makeSpec(), { entity: 'new_customer', name: 'C', tabs: [{ label: 'Main', sections: [{ label: 'Details', columns: 2, fields: ['new_name', 'new_tier'] }] }] }, {});
  const sec = def.tabs[0].columns[0].sections[0];
  assert.strictEqual(sec.label, 'Details');
  assert.strictEqual(sec.columns, 2);
  assert.strictEqual(sec.rows[0].cells.length, 2, '2-column section packs 2 cells per row');
  assert.strictEqual(sec.rows[0].cells[0].control.fieldName, 'new_name');
});

test('data-model + sample-data emit a stable phase/label sequence (parity anchor)', async () => {
  const { sdk } = mockSdk();
  const events = [];
  const desk = makeSpec();
  await runSdkBuild(desk, { sdk, apply: true, sampleData: true, emit: (e) => events.push(e) });
  const terminal = events.filter((e) => e.status !== 'start');
  // one monotonic counter across all phases
  const ns = terminal.map((e) => e.n);
  assert.deepStrictEqual(ns, [...ns].sort((a, b) => a - b));
  assert.strictEqual(new Set(ns).size, ns.length);
  // data-model creates the three tables + their columns; sample-data creates 3 record steps
  assert.ok(terminal.some((e) => e.phase === 'data-model' && /table new_ticket/.test(e.label)));
  assert.ok(terminal.filter((e) => e.phase === 'sample-data').length >= 1);
});

test('formDef auto lays out primary + columns; adds Notes when the entity has notes', () => {
  const spec = makeSpec();
  spec.entities[0].hasNotes = true;
  const def = compileFormIntent(spec, { entity: 'new_customer', name: 'C', layout: 'auto' }, { notesClassId: 'notes-classid' });
  const fields = def.tabs[0].columns[0].sections[0].rows.flatMap((r) => r.cells).map((c) => c.control.fieldName);
  assert.deepStrictEqual(fields, ['new_name', 'new_tier']);
  assert.ok(def.tabs[0].columns[0].sections.some((s) => s.name === 'section_notes'), 'a Notes section is added');
});

test('publish (opt-in) publishes one artifact per entity + the app', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, publish: true });
  const pubs = find(calls, 'publishArtifact').map((c) => c.args[0]);
  assert.ok(pubs.includes('app'));
  assert.ok(pubs.includes('form') || pubs.includes('view'), 'entity customizations published');
});

// --- Security personas / roles ------------------------------------------------
const personaSpec = () => makeSpec({
  personas: [
    { persona: 'Ticket Agent', jobs: [
      { name: 'Work tickets', privileges: [{ entity: 'New_Ticket', access: ['read', 'write', 'create'], scope: 'businessUnit' }] },
      { name: 'See customers', privileges: [{ entity: 'new_customer', access: ['read'] }] },
    ] },
    { persona: 'Dispatcher', appAccess: false, jobs: [
      { name: 'Assign', privileges: [{ entity: 'new_ticket', access: ['read', 'assign'], scope: 'organization' }] },
    ] },
  ],
});

// The security phase grants privileges, so a test of what it sends runs over the route a maker's apply takes
// (helpers/direct-writer-route.js): the real SDK over the fake environment, admitted first, read on the wire and in the fake's rows.
// The persona tables are made in the same run, so a first build needs no key; a rebuild grants on tables an earlier run made, so it
// passes the keys the refusal prints for them. `state.refuse(req)` answers one request in the environment's place (null passes it on).
const { directWriterRoute } = require('./helpers/direct-writer-route.js');
const PERSONA_PHASES = ['solution', 'data-model', 'app-shell', 'security'];
const PERSONA_KEYS = [
  'grant:role:ticket%20agent@root/new_ticket/read=businessUnit,create=businessUnit,write=businessUnit',
  'grant:role:ticket%20agent@root/new_customer/read=user',
  'grant:role:dispatcher@root/new_ticket/read=organization,assign=organization',
];
const answer = (statusCode, message, code = '0x80040203') => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message } }) });
function personaRoute() {
  const state = { refuse: null, sentRoles: false };
  const route = directWriterRoute({ transport: (request) => async (req) => {
    if (req.method === 'POST' && /\/roles$/.test(new URL(req.url).pathname)) state.sentRoles = true;
    return (state.refuse && state.refuse(req)) || request(req);
  } });
  return { ...route, state, build: (opts = {}) => route.apply(personaSpec(), { phases: PERSONA_PHASES, emit: () => {}, warn: () => {}, ...opts }) };
}
// The security phase's writes: from its first role write on.
function securityWrites(sent) {
  const i = sent.findIndex((r) => r.method !== 'GET' && /^\/roles/.test(r.path));
  return i < 0 ? [] : sent.slice(i).filter((r) => r.method !== 'GET');
}
const roleIdOf = (org, name) => org.find('roles', (r) => r.name === name)[0].roleid;
const roleAddsOf = (sent) => securityWrites(sent).filter((r) => r.path === '/AddSolutionComponent' && r.body.ComponentType === 20).map((r) => r.body.ComponentId);
const roleLinksOf = (sent) => securityWrites(sent).filter((r) => r.method === 'POST' && /\/appmoduleroles_association\/\$ref$/.test(r.path));
const isRoleLink = (req) => req.method === 'POST' && /\/appmoduleroles_association\/\$ref$/.test(new URL(req.url).pathname);
function dropRoleMembership(org, roleId) {
  const rows = org.rowsOf('solutioncomponents');
  for (const [key, row] of [...rows]) if (row.data.componenttype === 20 && row.data.objectid === roleId) rows.delete(key);
}

test('personaRoleSpecFor maps jobs + lower-cases entities + injects an organization-scoped appmodule read', () => {
  const spec = personaSpec();
  const mapped = personaRoleSpecFor(spec.personas[0]);
  assert.strictEqual(mapped.persona, 'Ticket Agent');
  assert.strictEqual(mapped.jobs[0].privileges[0].entity, 'new_ticket', 'entity lower-cased to a logical name');
  const app = (mapped.additionalPrivileges || []).find((p) => p.entity === 'appmodule');
  assert.ok(app && app.access.includes('read') && app.scope === 'organization', 'appmodule read injected at org scope');
});

test('personaRoleSpecFor honors appAccess:false — no appmodule read injected', () => {
  const spec = personaSpec();
  const mapped = personaRoleSpecFor(spec.personas[1]); // Dispatcher: appAccess:false
  assert.ok(!(mapped.additionalPrivileges || []).some((p) => p.entity === 'appmodule'), 'no appmodule read for an opted-out persona');
});

test('personaRoleSpecFor trims the persona name (canonical identity matches the SDK + teardown/verify)', () => {
  const mapped = personaRoleSpecFor({ persona: '  Ticket Agent  ', jobs: [{ name: 'w', privileges: [{ entity: 'New_Ticket', access: ['read'] }] }] });
  assert.strictEqual(mapped.persona, 'Ticket Agent');
  assert.strictEqual(mapped.jobs[0].privileges[0].entity, 'new_ticket');
});

test('security phase: appAccess:false DISSOCIATES the app from the role (converges away app access)', async () => {
  const route = personaRoute();
  const run = await route.build();
  assert.ok(run.result, run.error && run.error.message);
  // Ticket Agent (app-access) → associate; Dispatcher (appAccess:false) → dissociate.
  const links = roleLinksOf(run.sent);
  assert.strictEqual(links.length, 1, 'only the app-access persona is associated');
  assert.match(links[0].body['@odata.id'], new RegExp(`/roles\\(${roleIdOf(route.org, 'Ticket Agent')}\\)$`));
  const unlinks = securityWrites(run.sent).filter((r) => r.method === 'DELETE');
  assert.strictEqual(unlinks.length, 1, 'the opted-out persona is dissociated');
  assert.match(unlinks[0].path, new RegExp(`^/appmodules\\([^)]+\\)/appmoduleroles_association\\(${roleIdOf(route.org, 'Dispatcher')}\\)/\\$ref$`));
});

test('security phase: a role solution-membership failure FAILS the build (not silently swallowed)', async () => {
  // A role missing from the solution silently breaks export/import, so the phase must fail-closed.
  const route = personaRoute();
  route.state.refuse = (req) => (req.method === 'POST' && /\/AddSolutionComponent$/.test(new URL(req.url).pathname) && JSON.parse(req.body).ComponentType === 20 ? answer(400, 'solution add failed') : null);
  const run = await route.build();
  assert.ok(run.error, 'the build halts');
  assert.match(run.error.message, /solution add failed/);
});

test('security phase: a REUSED role is STILL added to the solution (idempotent re-add repairs membership)', async () => {
  const route = personaRoute();
  assert.ok((await route.build()).result);
  // Both roles missed their add (created, add failed, then reused): the rebuild — whose grants now need the keys — repairs it.
  const ids = ['Ticket Agent', 'Dispatcher'].map((n) => roleIdOf(route.org, n));
  ids.forEach((id) => dropRoleMembership(route.org, id));
  const run = await route.build({ authorize: PERSONA_KEYS });
  assert.ok(run.result, run.error && run.error.message);
  assert.deepStrictEqual(roleAddsOf(run.sent).sort(), ids.sort(), 'both reused roles re-ensured in the solution');
});

// --- rebuild writes: what a rebuild REUSES joins the solution only when the solution is not proven to hold it ------
//
// A reused component is re-added on every run so one that missed its add (or came from a build of a different
// solution) is repaired. One read of the solution's members (solution-membership.js) lets the build skip the adds
// that are provably unnecessary; anything the read does not prove present is added exactly as before. The wire-level
// behaviour is pinned against the real bundle in rebuild-writes-real-bundle.test.js — these pin each reuse site.

const addsOf = (calls, type) => find(calls, 'addSolutionComponent').filter((c) => c.args[0].componentType === type).map((c) => c.args[0].componentId);

test('rebuild writes: a reused role the solution already holds is not added again — one it lacks still is', async () => {
  const route = personaRoute();
  assert.ok((await route.build()).result);
  dropRoleMembership(route.org, roleIdOf(route.org, 'Dispatcher'));
  const run = await route.build({ authorize: PERSONA_KEYS });
  assert.ok(run.result, run.error && run.error.message);
  assert.deepStrictEqual(roleAddsOf(run.sent), [roleIdOf(route.org, 'Dispatcher')]);
});

test('rebuild writes: a role the SDK just created is always added — it cannot be a member yet', async () => {
  const route = personaRoute();
  const run = await route.build();
  assert.ok(run.result, run.error && run.error.message);
  assert.deepStrictEqual(roleAddsOf(run.sent).sort(), ['Dispatcher', 'Ticket Agent'].map((n) => roleIdOf(route.org, n)).sort());
  assert.strictEqual(run.sent.filter((r) => r.method === 'GET' && /^\/solutioncomponents/.test(r.path)).length, 0, 'nothing reused, so nothing read');
});

test('rebuild writes: a reused view, chart and form the solution already holds are not added again', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, solutionMembers: [[26, 'view-existing'], [59, 'chart-existing'], [60, 'form-existing']] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms'] });
  assert.deepStrictEqual(find(calls, 'addSolutionComponent'), []);
  assert.strictEqual(find(calls, 'queryRecords').filter((c) => c.args[0] === 'solutioncomponent').length, 1, 'one membership read for all of them');
});

test('rebuild writes: a reused view, chart or form the solution lacks is added again, and only that one', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, solutionMembers: [[26, 'view-existing']] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms'] });
  assert.deepStrictEqual(find(calls, 'addSolutionComponent').map((c) => `${c.args[0].componentType}:${c.args[0].componentId}`).sort(), ['59:chart-existing', '60:form-existing']);
});

// A table the solution holds with ALL its subcomponents (`rootcomponentbehavior` 0) carries its views, charts and forms,
// which then have no row of their own. The table row's `objectid` is the table's MetadataId, so the build resolves each
// table through the raw client (the same read the app's table pins use) before it can match one.
const TICKET_TABLE = '7a1b1c1d-0000-4000-8000-0000000000a1';
const CUSTOMER_TABLE = '7a1b1c1d-0000-4000-8000-0000000000a2';
function withTableMetadata(sdk, { fails = false } = {}) {
  const urls = [];
  sdk.dataverse = {
    get: async (url) => {
      urls.push(url);
      if (fails) throw new Error('metadata service unavailable');
      const logical = /LogicalName='([^']+)'/.exec(url)[1];
      return { status: 200, body: { LogicalName: logical, MetadataId: logical === 'new_ticket' ? TICKET_TABLE : CUSTOMER_TABLE, EntitySetName: `${logical}s` } };
    },
  };
  return urls;
}

test('rebuild writes: a reused view, chart and form whose tables the solution holds with all their subcomponents are not added again', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, solutionMembers: [[1, TICKET_TABLE, 0], [1, CUSTOMER_TABLE, 0]] });
  const urls = withTableMetadata(sdk);
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['views', 'charts', 'forms'] });
  assert.deepStrictEqual(find(calls, 'addSolutionComponent'), []);
  assert.deepStrictEqual(urls.filter((u) => /MetadataId/.test(u)).sort(), [
    "/EntityDefinitions(LogicalName='new_customer')?$select=MetadataId,EntitySetName",
    "/EntityDefinitions(LogicalName='new_ticket')?$select=MetadataId,EntitySetName",
  ], 'each table is resolved once, not once per component');
  assert.strictEqual(find(calls, 'queryRecords').filter((c) => c.args[0] === 'solutioncomponent').length, 1, 'still one membership read');
});

test('rebuild writes: a table held in part, another table\'s row, or a table that cannot be resolved vouches for nothing', async () => {
  // The ticket table is held at 2 (shell only) and the customer table at 0: the view and chart (ticket) are added, the form (customer) is not.
  const mixed = mockSdk({ artifactsExist: true, solutionMembers: [[1, TICKET_TABLE, 2], [1, CUSTOMER_TABLE, 0]] });
  withTableMetadata(mixed.sdk);
  await runSdkBuild(makeSpec(), { sdk: mixed.sdk, apply: true, phases: ['views', 'charts', 'forms'] });
  assert.deepStrictEqual(find(mixed.calls, 'addSolutionComponent').map((c) => `${c.args[0].componentType}:${c.args[0].componentId}`).sort(), ['26:view-existing', '59:chart-existing']);

  // Both tables whole, but their metadata cannot be read: nothing is proven, everything is added, the build still succeeds.
  const unreadable = mockSdk({ artifactsExist: true, solutionMembers: [[1, TICKET_TABLE, 0], [1, CUSTOMER_TABLE, 0]] });
  withTableMetadata(unreadable.sdk, { fails: true });
  const res = await runSdkBuild(makeSpec(), { sdk: unreadable.sdk, apply: true, phases: ['views', 'charts', 'forms'] });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(find(unreadable.calls, 'addSolutionComponent').length, 3, 'view, chart and form are added as before');

  // No raw client at all (a double without one): the same.
  const bare = mockSdk({ artifactsExist: true, solutionMembers: [[1, TICKET_TABLE, 0], [1, CUSTOMER_TABLE, 0]] });
  await runSdkBuild(makeSpec(), { sdk: bare.sdk, apply: true, phases: ['views', 'charts', 'forms'] });
  assert.strictEqual(find(bare.calls, 'addSolutionComponent').length, 3);
});

test('rebuild writes: an existing app and its sitemap the solution already holds are not added again', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingWebResource: true, solutionMembers: [[26, 'view-existing'], [59, 'chart-existing'], [60, 'form-existing'], [80, 'app-existing'], [62, 'sm-1']] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms', 'app-shell'] });
  assert.deepStrictEqual(find(calls, 'addSolutionComponent'), []);
});

test('rebuild writes: an existing app, or its sitemap, the solution lacks is added again', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingWebResource: true, solutionMembers: [[26, 'view-existing'], [59, 'chart-existing'], [60, 'form-existing'], [62, 'sm-1']] });
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms', 'app-shell'] });
  assert.deepStrictEqual(find(calls, 'addSolutionComponent').map((c) => `${c.args[0].componentType}:${c.args[0].componentId}`), ['80:app-existing']);
  const missingSitemap = mockSdk({ artifactsExist: true, existingWebResource: true, solutionMembers: [[26, 'view-existing'], [59, 'chart-existing'], [60, 'form-existing'], [80, 'app-existing']] });
  await runSdkBuild(makeSpec(), { sdk: missingSitemap.sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms', 'app-shell'] });
  assert.deepStrictEqual(find(missingSitemap.calls, 'addSolutionComponent').map((c) => `${c.args[0].componentType}:${c.args[0].componentId}`), ['62:sm-1']);
});

test('rebuild writes: a membership read that fails leaves every re-assert in place, and the build still succeeds', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, solutionMembers: [[26, 'view-existing'], [59, 'chart-existing'], [60, 'form-existing']] });
  const read = sdk.queryRecords;
  sdk.queryRecords = async (e, o) => { if (e === 'solutioncomponent') throw new Error('membership unreadable'); return read(e, o); };
  const res = await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'views', 'charts', 'forms'] });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(find(calls, 'addSolutionComponent').length, 3, 'view, chart and form are added as before');
});

test('security phase: a duplicate app<->role association (realistic 400 + 0x80060891) is swallowed', async () => {
  const route = personaRoute();
  const refused = [];
  route.state.refuse = (req) => (route.state.sentRoles && isRoleLink(req) && refused.push(req) ? answer(400, 'A record with matching key values already exists.', '0x80060891') : null);
  const run = await route.build(); // must NOT halt
  assert.ok(run.result, run.error && run.error.message);
  assert.ok(run.result.created.roles['Ticket Agent']);
  assert.ok(refused.length >= 1, 'the association was sent, and refused');
});

test('security phase: a NON-duplicate association failure HALTS the build (not mistaken for idempotency)', async () => {
  const route = personaRoute();
  route.state.refuse = (req) => (route.state.sentRoles && isRoleLink(req) ? answer(400, 'invalid argument') : null);
  const run = await route.build();
  assert.ok(run.error, 'the build halts');
  assert.match(run.error.message, /bad request|invalid argument/);
});

test('security phase: authors one role per persona, adds each to the solution, associates the app for app-access personas', async () => {
  const route = personaRoute();
  const run = await route.build();
  assert.ok(run.result, run.error && run.error.message);
  assert.strictEqual(securityWrites(run.sent).filter((r) => r.method === 'POST' && r.path === '/roles').length, 2, 'one role created per persona');
  assert.ok(run.result.created.roles['Ticket Agent'] && run.result.created.roles['Dispatcher'], 'RoleResult captured per persona');
  // Each role is added to the app's solution (componentType 20 = Role).
  assert.strictEqual(roleAddsOf(run.sent).length, 2);
  // Only the app-access persona (Ticket Agent) is associated to the app module (Dispatcher opted out), through appmoduleroles_association.
  const links = roleLinksOf(run.sent);
  assert.strictEqual(links.length, 1, 'only the app-access persona is linked to the app');
  assert.match(links[0].path, /^\/appmodules\([^)]+\)\/appmoduleroles_association\/\$ref$/);
  assert.match(links[0].body['@odata.id'], /\/roles\([0-9a-f-]+\)$/);
});

test('security phase: a same-name role the tooling did not make stops the build before anything is sent', async () => {
  const route = personaRoute();
  const other = '99999999-0000-4000-8000-000000000009';
  route.org.seedRow('roles', { roleid: 'cccccccc-0000-4000-8000-00000000000c', name: 'Ticket Agent', description: null, _businessunitid_value: route.org.IDS.businessUnit, ismanaged: false, _createdby_value: other, _modifiedby_value: other });
  const run = await route.build();
  assert.ok(run.refusal, 'refused before the build ran');
  assert.strictEqual(run.refusal.code, 'security-role-failed');
  assert.match(run.refusal.message, /could not be authored/);
  assert.deepStrictEqual(run.sent.filter((r) => r.method !== 'GET'), [], 'nothing was sent');
});

test('security phase: a role another identity changed stops the build in plain words; any other answer keeps the SDK\'s', async () => {
  const words = "A role named 'Ticket Agent' in this business unit carries the SDK marker but was last modified by another identity; refusing to modify or assign it. Check the role and its members, then delete or rename it.";
  const route = personaRoute();
  route.org.seedRow('roles', { roleid: 'cccccccc-0000-4000-8000-00000000000c', name: 'Ticket Agent', description: 'Authored by @maker-studio/cds-maker-sdk (persona/security role).', _businessunitid_value: route.org.IDS.businessUnit, ismanaged: false, _createdby_value: route.org.IDS.user, _modifiedby_value: '99999999-0000-4000-8000-000000000009' });
  const run = await route.build();
  assert.ok(run.refusal, 'refused before the build ran');
  assert.strictEqual(run.refusal.code, 'security-role-failed');
  assert.match(run.refusal.message, /security role "Ticket Agent" could not be authored: someone else \(an administrator, say\) changed security role "Ticket Agent" after this tooling made it, so the build will not change the role or give it to anyone: check the role and who holds it, then delete or rename it, and run the build again/);
  assert.doesNotMatch(run.refusal.message, /SDK marker|refusing/);
  // A 403 that quotes the same words is not the SDK's own refusal (that one sends nothing): its message stays the SDK's.
  const denied = personaRoute();
  denied.state.refuse = (req) => (req.method === 'POST' && /\/roles$/.test(new URL(req.url).pathname) ? answer(403, words) : null);
  const halted = await denied.build();
  assert.ok(halted.error, 'the build halts');
  // Sent and rejected by the service: reported as rejected, quoting the service's words, and never rewritten into the plain words above.
  assert.match(halted.error.message, /Persona role 'Ticket Agent': the role create did not complete: A role named 'Ticket Agent' .*refusing to modify/);
  assert.match(halted.error.message, /The request was sent and the service rejected it \(HTTP 403\)\. Earlier changes may remain; remaining operations were withheld; the run is incomplete\./);
  assert.doesNotMatch(halted.error.message, /someone else \(an administrator, say\)/);
  const { roleRefusalWords } = require('../../../../../plugins/model-apps/engine/features/security/role-refusal-words.js');
  assert.match(roleRefusalWords('R', Object.assign(new Error("A role named 'R' in this business unit carries the SDK marker but was created by another identity; refusing to modify or assign it."), { code: 'INVALID_ARGUMENT' })), /^security role "R" was made by another sign-in/);
  assert.match(roleRefusalWords('R', new Error('wrapped', { cause: Object.assign(new Error('412'), { code: 'VERSION_CONFLICT', statusCode: 412 }) })), /changed on the server while the build was updating it/);
  assert.strictEqual(roleRefusalWords('R', Object.assign(new Error('An entity does not support Append'), { code: 'INVALID_ARGUMENT' })), null);
});

test('security phase: a duplicate app<->role association on re-run is swallowed as idempotent success', async () => {
  const route = personaRoute();
  assert.ok((await route.build()).result);
  const refused = [];
  route.state.refuse = (req) => (isRoleLink(req) && refused.push(req) ? answer(400, 'A record with matching key values already exists.', '0x80060891') : null);
  const run = await route.build({ authorize: PERSONA_KEYS }); // must NOT halt
  assert.ok(run.result, run.error && run.error.message);
  assert.ok(run.result.created.roles['Ticket Agent'], 'role still authored despite the duplicate-association rejection');
  assert.ok(refused.length >= 1, 'the association was sent, and refused');
});

test('security phase: planFor lists one role item per persona', () => {
  const items = planFor(personaSpec(), {}).filter((i) => i.phase === 'security');
  assert.strictEqual(items.length, 2);
  assert.ok(items.some((i) => i.label.includes('security role "Ticket Agent" (2 jobs)')));
  assert.ok(items.some((i) => i.label.includes('security role "Dispatcher" (1 job)')));
});

test('security phase: a spec with no personas makes no security calls', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true });
  assert.strictEqual(find(calls, 'createPersonaRole').length, 0);
  assert.strictEqual(find(calls, 'associateRecords').length, 0);
});

test('resolvePhases honors only/skip/from/to', () => {
  assert.deepStrictEqual(resolvePhases({ only: ['views', 'charts'] }), ['views', 'charts']);
  assert.deepStrictEqual(resolvePhases({ skip: ['data-model', 'sample-data', 'publish'] }), ['solution', 'web-resources', 'views', 'charts', 'forms', 'business-rules', 'business-process-flows', 'commands', 'dashboards', 'app-shell', 'pages', 'ai-features', 'security']);
  assert.deepStrictEqual(resolvePhases({ from: 'views' }), ['views', 'charts', 'forms', 'business-rules', 'business-process-flows', 'commands', 'dashboards', 'app-shell', 'pages', 'ai-features', 'security', 'publish']);
  assert.deepStrictEqual(resolvePhases({ to: 'data-model' }), ['solution', 'data-model']);
});

test('phase selection: --only views,charts,forms,app-shell skips the data model', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: resolvePhases({ only: ['views', 'charts', 'forms', 'app-shell'] }) });
  assert.strictEqual(find(calls, 'createTable').length, 0);
  assert.strictEqual(find(calls, 'createSolution').length, 0);
  assert.ok(find(calls, 'createArtifact').length >= 4, 'artifacts still built');
});

test('an SDK failure halts with a BuildHalt carrying the phase', async () => {
  const { sdk } = mockSdk({ failTable: 'new_customer' });
  await assert.rejects(
    () => runSdkBuild(makeSpec(), { sdk, apply: true }),
    (err) => { assert.strictEqual(err.name, 'BuildHalt'); assert.strictEqual(err.phase, 'data-model'); return true; }
  );
});

test('planFor reflects the selected phases', () => {
  const labels = planFor(makeSpec(), { sampleData: true, publish: true, phases: PHASES }).map((p) => p.label);
  assert.ok(labels.some((l) => l.includes('table new_customer')));
  assert.ok(labels.some((l) => l.includes('form for new_customer (sub-grids: new_ticket)')));
  const onlyViews = planFor(makeSpec(), { phases: ['views'] }).map((p) => p.phase);
  assert.ok(onlyViews.every((p) => p === 'views'));
});

test('planFor lists the generated app-icon step by default, but omits it when app.icon is set', () => {
  const gen = planFor(makeSpec(), { phases: PHASES }).map((p) => p.label);
  assert.ok(gen.some((l) => /app icon \(generated\)/.test(l)), 'default plan generates an app icon');
  const withIcon = planFor(makeSpec({ app: { name: 'Support Desk', description: 'x', icon: 'new_appicon' }, webResources: [{ name: 'new_appicon', type: 'png', contentBase64: 'AAAA' }] }), { phases: PHASES }).map((p) => p.label);
  assert.ok(!withIcon.some((l) => /app icon \(generated\)/.test(l)), 'no generated icon step when app.icon is supplied');
});

test('ai-features phase enables app features and configures summaries for candidate tables', async () => {
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'auto' } } });
  const { sdk, calls } = mockSdk();
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'setAppAiFeatures called once');
  assert.ok(find(calls, 'configureRowSummary').length >= 1, 'configureRowSummary called for candidate table(s)');
  const featureCall = find(calls, 'setAppAiFeatures')[0];
  assert.ok(featureCall.args[0].includes('support'), 'app unique name derived from spec (contains app name slug)');
  // Encoded by the build, not left to the SDK's boolean mapping (AB#6714731): On is '2' for every
  // feature, and m365 stays at its platform default '0' unless the spec asks.
  assert.deepStrictEqual(featureCall.args[1], { formFill: '2', nlSearch: '2', nlChart: '2', m365: '0' }, 'formFill flag merged from spec.ai.appFeatures, all encoded');
  assert.ok(result.created.ai && result.created.ai.appFeatures, 'appFeatures populated on result');
  assert.ok(result.created.ai.summaries && Object.keys(result.created.ai.summaries).length >= 1, 'summaries populated on result');
});

test('ai-features phase: summaries.default=off skips all row-summary calls', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'app features still enabled');
  assert.strictEqual(find(calls, 'configureRowSummary').length, 0, 'no row summaries when default is off');
});

// `default` is the app-level DEFAULT; `tables[x]` is a per-table OVERRIDE that beats it. The build
// used to short-circuit on `default === 'off'` BEFORE calling `selectSummaryTables`, which made that
// helper's own `override.enabled === true` branch unreachable and silently dropped a summary the
// author had explicitly asked for. Live-found: a build reported success with `summaries: {}`.
test('ai-features phase: summaries.default=off still honours an explicit per-table opt-in', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true, instruction: 'Summarise the ticket.' } } } } });
  const { sdk, calls } = mockSdk();
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  const summaryCalls = find(calls, 'configureRowSummary');
  assert.strictEqual(summaryCalls.length, 1, 'exactly the opted-in table gets a summary');
  assert.strictEqual(summaryCalls[0].args[0].entityLogicalName, 'new_ticket', 'and it is the right table');
  assert.ok(result.created.ai.summaries.new_ticket, 'the opted-in summary is reported on the result');
});

// Row summaries are AI-Builder LICENSED, gated independently of the `EnableFormInsights` org setting:
// an environment can report the feature on and still answer the publish with
//   HTTP 403 ... {"error":{"code":"ModelNotSupported","message":"This scenario is not supported in this environment."}}
// Halting there abandons a build that already created everything else, for a reason no spec change
// can fix — so it degrades like business rules and `app.newLook` do. Live-observed; without this the
// opt-in fix above would turn a previously-succeeding build into a failing one on unlicensed orgs.
const modelNotSupported = () => {
  const err = new Error('HTTP 403 from https://example.crm.dynamics.com/api/data/v9.0/AIModelPublish: {"operationStatus":"Error","error":{"type":"Error","code":"ModelNotSupported","message":"This scenario is not supported in this environment."}}');
  err.statusCode = 403;
  return err;
};

test('ai-features phase: an unlicensed row-summary environment SKIPS the summary and keeps building', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  sdk.configureRowSummary = async () => { throw modelNotSupported(); };
  const warnings = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (m) => warnings.push(m) });
  assert.ok(result.ok, 'the build must not fail for an environment gate');
  assert.deepStrictEqual(result.skipped.aiSummaries, ['new_ticket'], 'the skip is recorded, not silent');
  assert.ok(!result.created.ai.summaries.new_ticket, 'nothing is reported as created');
  assert.ok(warnings.some((w) => /row summaries were NOT created/i.test(w)), `expected a specific warning; got ${JSON.stringify(warnings)}`);
});

test('ai-features phase: the unlicensed warning is emitted ONCE even for several tables', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true }, new_customer: { enabled: true } } } } });
  const { sdk } = mockSdk();
  sdk.configureRowSummary = async () => { throw modelNotSupported(); };
  const warnings = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (m) => warnings.push(m) });
  assert.strictEqual(result.skipped.aiSummaries.length, 2, 'both tables recorded as skipped');
  assert.strictEqual(warnings.filter((w) => /row summaries were NOT created/i.test(w)).length, 1, 'but only one warning');
});

test('ai-features phase: an UNRELATED row-summary failure still halts — the skip is narrow', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  // A plain privilege failure is also a 403; it must NOT be swallowed as an environment gate.
  sdk.configureRowSummary = async () => { const e = new Error('HTTP 403 from .../AIModelPublish: principal does not have Create privilege'); e.statusCode = 403; throw e; };
  await assert.rejects(
    () => runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: () => {} }),
    /privilege/i,
    'a non-gate failure must still surface',
  );
});

// A failed SDK call returns no new model id. Same-name models may predate this attempt, so they
// are reported and kept rather than deleted by name.
test('ai-features phase: a skipped summary keeps and reports same-name AI models', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk, calls } = mockSdk();
  sdk.configureRowSummary = async () => { throw modelNotSupported(); };
  // The mock HONOURS `filter` and `top` on purpose. `msdyn_aimodel` is a shared system table that
  // other features also write, so an unfiltered page-scan would miss the orphan on any real org
  // holding more rows than the cap — and a mock that ignored query options would happily pass a
  // fetch-and-scan implementation that is broken in production. So: many decoy rows, a cap smaller
  // than the decoy count, and the orphan deliberately placed LAST.
  const decoys = Array.from({ length: 60 }, (_, i) => ({ msdyn_aimodelid: `decoy-${i}`, msdyn_name: `unrelated model ${i}` }));
  const table = [...decoys, { msdyn_aimodelid: 'orphan-1', msdyn_name: 'new_ticket row summary' }];
  const queries = [];
  sdk.queryRecords = async (entity, opts = {}) => {
    if (entity !== 'msdyn_aimodel') return [];
    queries.push(opts);
    // Model the server: apply $filter first, then $top — the order Dataverse uses.
    const m = /msdyn_name eq '(.*)'/.exec(opts.filter || '');
    const rows = m ? table.filter((r) => r.msdyn_name === m[1]) : table;
    return rows.slice(0, opts.top || rows.length);
  };
  sdk.deleteRecord = async (entity, id) => { calls.push({ name: 'deleteRecord', args: [entity, id] }); };
  const warnings = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (w) => warnings.push(w) });
  assert.ok(result.ok, 'still a successful build');
  const deletes = find(calls, 'deleteRecord').filter((c) => c.args[0] === 'msdyn_aimodel');
  assert.deepStrictEqual(deletes, []);
  assert.ok(warnings.some((w) => /kept same-name AI model orphan-1/.test(w)));
  assert.ok(queries.length && queries[0].filter, 'the read-only report filters server-side');
  assert.strictEqual(queries[0].paginate, true);
});

test('ai-features phase: DuplicateRecordKey also skips and keeps the existing model', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  const warnings = [];
  sdk.configureRowSummary = async () => {
    const e = new Error('HTTP 400 from .../AIModelPublish: {"error":{"code":"DuplicateRecordKey","message":"Cannot insert duplicate key row in object \'dbo.msdyn_AIModelBase\' with unique index \'ndx_Uniquename\'."}}');
    e.statusCode = 400;
    throw e;
  };
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (m) => warnings.push(m) });
  assert.ok(result.ok, 'a rebuild against a gated org must not fail where the first build passed');
  assert.deepStrictEqual(result.skipped.aiSummaries, ['new_ticket']);
  // A leftover row is NOT a licensing problem. Telling the operator their environment is unlicensed
  // sends them to the Admin Center rather than to the reported existing-model match.
  assert.ok(warnings.some((w) => /already exists/i.test(w)), `expected a duplicate-specific warning; got ${JSON.stringify(warnings)}`);
  assert.ok(!warnings.some((w) => /does not license/i.test(w)), 'must NOT claim the environment is unlicensed');
});

// The org's language decides whether the platform's `code` reaches us via `message` or only via the
// parsed body on `cause`. A fixture that embeds the code in BOTH cannot tell the two apart, so this
// one puts it ONLY on `cause` — which is what a non-English tenant actually produces.
test('ai-features phase: the gate is recognised from err.cause alone (localized message)', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  sdk.configureRowSummary = async () => {
    const e = new Error('Ce scenario n est pas pris en charge dans cet environnement.');
    e.statusCode = 403;
    e.cause = { error: { code: 'ModelNotSupported', message: 'Ce scenario n est pas pris en charge dans cet environnement.' } };
    throw e;
  };
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: () => {} });
  assert.ok(result.ok, 'a localized gate error must still be recognised');
  assert.deepStrictEqual(result.skipped.aiSummaries, ['new_ticket']);
});

test('ai-features phase: a failed same-name model inventory is reported without turning the skip into a halt', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  sdk.configureRowSummary = async () => { throw modelNotSupported(); };
  sdk.queryRecords = async () => { throw new Error('no read access to msdyn_aimodel'); };
  const warnings = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (w) => warnings.push(w) });
  assert.ok(result.ok, 'cleanup is best-effort and must stay non-fatal');
  assert.deepStrictEqual(result.skipped.aiSummaries, ['new_ticket']);
  assert.ok(warnings.some((w) => /no read access to msdyn_aimodel/.test(w)));
});

test('ai-features phase: an unproven model is kept without even attempting its delete', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_ticket: { enabled: true } } } } });
  const { sdk } = mockSdk();
  sdk.configureRowSummary = async () => { throw modelNotSupported(); };
  sdk.queryRecords = async (entity) => (entity === 'msdyn_aimodel' ? [{ msdyn_aimodelid: 'orphan-1' }] : []);
  let deletes = 0;
  sdk.deleteRecord = async () => { deletes++; throw new Error('HTTP 403: no delete privilege on msdyn_aimodel'); };
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: () => {} });
  assert.ok(result.ok, 'an undeletable orphan must not fail the build');
  assert.deepStrictEqual(result.skipped.aiSummaries, ['new_ticket']);
  assert.strictEqual(deletes, 0);
});

// A later failure must not hide the read-only report for an earlier skipped table.
test('ai-features phase: same-name models queued before a LATER fatal error are still reported and kept', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { new_customer: { enabled: true }, new_ticket: { enabled: true } } } } });
  const { sdk, calls } = mockSdk();
  const seen = [];
  sdk.configureRowSummary = async (promptSpec) => {
    seen.push(promptSpec.entityLogicalName);
    // The first table queues a report; the second fails for another reason.
    if (seen.length === 1) throw modelNotSupported();
    throw new Error('HTTP 500 from .../AIModelPublish: internal server error');
  };
  sdk.queryRecords = async (entity) => (entity === 'msdyn_aimodel' ? [{ msdyn_aimodelid: 'orphan-1' }] : []);
  sdk.deleteRecord = async (entity, id) => { calls.push({ name: 'deleteRecord', args: [entity, id] }); };
  const warnings = [];
  await assert.rejects(
    () => runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'], warn: (w) => warnings.push(w) }),
    /internal server error/,
    'the unrelated failure must still surface',
  );
  const deletes = find(calls, 'deleteRecord').filter((c) => c.args[0] === 'msdyn_aimodel');
  assert.strictEqual(deletes.length, 0);
  assert.ok(warnings.some((w) => /kept same-name AI model orphan-1/.test(w)));
});

// `tables` keys are documented as case-insensitive, and `selectSummaryTables` honours that when
// choosing what to build. Looking the override back up by exact key selected the table but dropped
// the author's `instruction`/`columns`, silently substituting the generated default prompt.
test('ai-features phase: a differently-cased tables[] key keeps its instruction', async () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off', tables: { NEW_Ticket: { enabled: true, instruction: 'Summarise the ticket in two sentences.' } } } } });
  const { sdk, calls } = mockSdk();
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  assert.ok(result.ok);
  const summaryCalls = find(calls, 'configureRowSummary');
  assert.strictEqual(summaryCalls.length, 1, 'the case-insensitive key still selects the table');
  assert.match(String(summaryCalls[0].args[0].instruction || ''), /two sentences/, 'the AUTHORED instruction must reach the SDK, not the generated default');
});

test('ai-features phase: spec without spec.ai is a no-op', async () => {
  const { sdk, calls } = mockSdk();
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['ai-features'] });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 0, 'setAppAiFeatures not called without spec.ai');
  assert.strictEqual(find(calls, 'configureRowSummary').length, 0, 'configureRowSummary not called without spec.ai');
});

// ── AI app-feature non-success buckets (ADO 6603383) ───────────────────────────────────────────
// `setAppAiFeatures` reports FIVE buckets and `applied` is the ONLY success one. The build must
// surface every non-success bucket: silently dropping one reproduces the false PASS this fix exists
// to remove (a feature the platform never stored being reported as a clean build). `unverified` and
// `failed` were added by a later SDK revision, so this pins that they are surfaced too — not just
// the original `notPersisted`.
const aiProblemSpec = () => makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
const withAiResult = (result) => {
  const { sdk, calls } = mockSdk();
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => { calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] }); return result; };
  return { sdk, calls };
};

test('ai-features phase: notPersisted / unverified / failed are each surfaced as a warning event', async () => {
  const { sdk } = withAiResult({
    applied: ['nlChart'], skipped: ['m365'],
    notPersisted: ['formFill'], unverified: ['nlSearch'], failed: ['other'],
    outcomes: [],
  });
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip');
  assert.ok(warnings.some((e) => /NOT PERSISTED: formFill/.test(e.label)), 'notPersisted surfaced');
  assert.ok(warnings.some((e) => /UNVERIFIED: nlSearch/.test(e.label)), 'unverified surfaced');
  assert.ok(warnings.some((e) => /FAILED: other/.test(e.label)), 'failed surfaced');
});

test('ai-features phase: an all-applied result emits no warning events', async () => {
  const { sdk } = withAiResult({ applied: ['formFill'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [] });
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').length, 0);
});

test('ai-features phase: a result missing the newer buckets does not throw (older SDK shape)', async () => {
  // The vendored bundle and the plugin are versioned together, but a partial result must degrade to
  // "nothing to warn about" rather than crash the whole build on a missing array.
  const { sdk } = withAiResult({ applied: ['formFill'], skipped: [] });
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'error').length, 0, 'no error events');
});

// ── AB#6688904: `skipped` is now a RETRYABLE outcome, not a final one ─────────────────────────
// The SDK used to pre-empt a write when an org readiness gate read off, so `skipped` meant "never
// attempted" and no retry could change it — correctly excluded from the post-publish re-issue. Since
// AB#6688904 the write IS attempted and `skipped` means "attempted, absent, and a gate explains it".
// That matters because NO app-scope write persists before the app is published, so on a fresh app
// the gate diagnosis fires for every gate-bearing feature (`nlSearch`, `nlChart`,
// `formFillSmartPaste`) and abandoning them leaves `--verify` failing on override rows the build
// declined to write a second time.
//
// Driven through the mock rather than the real bundle deliberately: the bundle's own behaviour is
// pinned by ai-app-features-real-bundle.test.js, whereas what is under test here is the ENGINE's
// choice of which buckets to defer — which no bundle-level test can see.
const aiRetrySpec = () => makeSpec({ ai: { appFeatures: { nlSearch: true }, summaries: { default: 'off' } } });
const withAiResults = (results) => {
  const { sdk, calls } = mockSdk();
  let n = 0;
  // A fresh copy per call, like the SDK's own: the build moves features between a result's buckets, and a result
  // handed out twice would carry the first call's moves into the second.
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    return clone(results[Math.min(n++, results.length - 1)]);
  };
  return { sdk, calls };
};
const skippedResult = () => ({
  applied: [], skipped: ['nlSearch'], notPersisted: [], unverified: [], failed: [],
  outcomes: [{ feature: 'nlSearch', setting: 'NLGridSearchSetting', status: 'skipped', appOverrideExists: false, reason: "the org readiness gate 'EnableNLGridSearch' reads 'false'" }],
});

test('ai-features phase: a `skipped` feature is RE-ISSUED after publish and reported applied', async () => {
  const { sdk, calls } = withAiResults([
    skippedResult(),
    { applied: ['nlSearch'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [{ feature: 'nlSearch', status: 'applied' }] },
  ]);
  const events = [];
  const r = await runSdkBuild(aiRetrySpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });

  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 2, 'the gate-explained failure must be re-issued after publish');
  const af = r.created.ai.appFeatures;
  assert.ok(af.applied.includes('nlSearch'), `expected nlSearch applied, got ${JSON.stringify(af.applied)}`);
  assert.ok(!af.skipped.includes('nlSearch'),
    'it must also be REMOVED from `skipped`, or created.ai.appFeatures contradicts itself for a --json consumer');
  const outcome = (af.outcomes || []).find((o) => o.feature === 'nlSearch');
  assert.strictEqual(outcome.status, 'applied');
  assert.strictEqual(outcome.appOverrideExists, true);
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').length, 0,
    'a recovered feature must not also be reported as a problem');
});

test('ai-features phase: a `skipped` feature the re-issue cannot recover is reported as ADMIN GATE OFF', async () => {
  // The honest other half: when the gate really is blocking, the re-issue changes nothing and the
  // operator gets an actionable message rather than a silent success — and the SDK's own per-feature
  // reason (which names the gate and its value) is preferred over the canned bucket text.
  const { sdk, calls } = withAiResults([skippedResult()]);
  const events = [];
  const r = await runSdkBuild(aiRetrySpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });

  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 2, 'it is still re-issued — only the outcome differs');
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip');
  assert.ok(warnings.some((e) => /ADMIN GATE OFF: nlSearch/.test(e.label)),
    `expected an ADMIN GATE OFF warning, got ${JSON.stringify(warnings.map((e) => e.label))}`);
  assert.ok(warnings.some((e) => /EnableNLGridSearch/.test(e.label)),
    'the SDK reason names the gate, which is the actionable part');
  assert.ok(!r.created.ai.appFeatures.applied.includes('nlSearch'), 'and it is NOT claimed as applied');
});

test('ai-features phase: both writes hand the SDK each setting\u2019s value, never a boolean (AB#6714731)', async () => {
  // The vendored SDK maps a boolean through a codec that knows only the form-fill family, so `true`
  // reached NL grid search and M365 as '1' (Off) and NL charts as '1' (Auto). The build encodes
  // every flag itself, and the SDK writes an explicit value verbatim — including on the
  // post-publish re-issue, which is the write that actually lands on a new app.
  const { sdk, calls } = withAiResults([
    { applied: ['formFill'], skipped: [], notPersisted: ['nlSearch', 'nlChart', 'm365'], unverified: [], failed: [], outcomes: [] },
    { applied: ['nlSearch', 'nlChart', 'm365'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [] },
  ]);
  const spec = makeSpec({ ai: { appFeatures: { nlSearch: true, nlChart: false, m365: false }, summaries: { default: 'off' } } });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  const writes = find(calls, 'setAppAiFeatures');
  assert.strictEqual(writes.length, 2);
  assert.deepStrictEqual(writes[0].args[1], { formFill: '2', nlSearch: '2', nlChart: '0', m365: '1' });
  assert.deepStrictEqual(writes[1].args[1], { nlSearch: '2', nlChart: '0', m365: '1' }, 'the re-issue is encoded too');
  // An explicit integer is the caller's own setting value and passes through untouched.
  const { sdk: sdk2, calls: calls2 } = withAiResults([{ applied: ['formFill', 'nlSearch', 'nlChart', 'm365'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [] }]);
  await runSdkBuild(makeSpec({ ai: { appFeatures: { nlChart: 1, m365: 2 }, summaries: { default: 'off' } } }), { sdk: sdk2, apply: true, phases: ['app-shell', 'ai-features'] });
  assert.deepStrictEqual(find(calls2, 'setAppAiFeatures')[0].args[1], { formFill: '2', nlSearch: '2', nlChart: '1', m365: '2' });
});

test('ai-features phase: an OFF write that did not persist is NOT PERSISTED, not ADMIN GATE OFF', async () => {
  // The SDK labels any non-zero request as enabling, so grid search Off ('1') with its org gate off
  // came back `skipped`, and the build told the operator an admin must enable the feature — for a
  // request to turn it off.
  const sdkSkip = {
    applied: [], skipped: ['nlSearch'], notPersisted: [], unverified: [], failed: [],
    outcomes: [{ feature: 'nlSearch', setting: 'NLGridSearchSetting', requestedValue: '1', status: 'skipped', appOverrideExists: false,
      reason: "the org readiness gate 'EnableNLGridSearch' reads 'false', so an environment admin must enable it before this app can turn the feature on" }],
  };
  const { sdk, calls } = withAiResults([sdkSkip, { applied: [], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [] }]);
  const events = [];
  const r = await runSdkBuild(makeSpec({ ai: { appFeatures: { nlSearch: false }, summaries: { default: 'off' } } }), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 2, 'still re-issued after publish');
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').map((e) => e.label);
  assert.ok(warnings.some((l) => /NOT PERSISTED: nlSearch/.test(l)), JSON.stringify(warnings));
  assert.ok(!warnings.some((l) => /ADMIN GATE OFF|must enable/.test(l)), JSON.stringify(warnings));
  const af = r.created.ai.appFeatures;
  assert.deepStrictEqual([af.skipped, af.notPersisted], [[], ['nlSearch']], 'the --json result agrees with the report');
});

test('ai-features phase: passes a raised verify budget so a fresh app module is not falsely reported', async () => {
  // Regression guard for a live false `notPersisted`: this phase runs moments after app-shell CREATED
  // the app module, and the SDK's default budget (4 attempts / 500ms linear ~= 3s) expired before the
  // appsettings override row became queryable -- a build of a brand-new app reported notPersisted for
  // every feature while the rows demonstrably existed seconds later.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  const opts = find(calls, 'setAppAiFeatures')[0].args[2];
  assert.ok(opts.verifyAttempts > 4, `expected a raised attempt budget, got ${opts.verifyAttempts}`);
  assert.ok(opts.verifyDelayMs >= 1000, `expected a raised backoff, got ${opts.verifyDelayMs}`);
  // The solution scope must survive alongside the new knobs.
  assert.ok(opts.solutionUniqueName, 'solutionUniqueName still passed');
});

test('ai-features phase: passes the appmoduleid it just created so the write is provable PRE-publish', async () => {
  // A freshly created appmodule is not readable until it is PUBLISHED, so the SDK's by-NAME lookup
  // (the only piece of verification that needs it) fails here and every feature lands `unverified`.
  // The build already holds the id from app-shell, so it must hand it over rather than make the SDK
  // guess. Run BOTH phases so app-shell populates result.created.app first.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  const opts = find(calls, 'setAppAiFeatures')[0].args[2];
  assert.ok(result.created.app, 'app-shell produced an app id');
  assert.strictEqual(opts.appModuleId, result.created.app, 'the created app id must be passed through');
});

test('ai-features phase: omits appModuleId when the app was not created in this run', async () => {
  // A partial run (--from ai-features) has no app id. Passing `null` would be rejected by the SDK's
  // GUID validation and fail the whole phase, so it must be omitted and the SDK left to resolve by
  // name — which works, because an app that predates this run is published and therefore readable.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  await runSdkBuild(spec, { sdk, apply: true, phases: ['ai-features'] });
  const opts = find(calls, 'setAppAiFeatures')[0].args[2];
  assert.strictEqual(opts.appModuleId, undefined, 'no app id in this run means the option is absent, not null');
});

test('ai-features phase: the post-publish retry FETCHES and PUBLISHES the app before re-writing', async () => {
  // The exact sequence measured to work live, in order. Publishing without first fetching the app,
  // or writing without publishing, both left the override rows absent — so the ordering is the fix,
  // not an incidental detail.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  let call = 0;
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    call += 1;
    return call === 1
      ? { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [] }
      : { applied: ['formFill'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [] };
  };
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  const idxOf = (pred) => calls.findIndex(pred);
  const firstWrite = idxOf((c) => c.name === 'setAppAiFeatures');
  const fetchIdx = calls.findIndex((c, i) => i > firstWrite && c.name === 'fetchArtifact' && c.args[0] === 'app');
  const pubIdx = calls.findIndex((c, i) => i > firstWrite && c.name === 'publishArtifact' && c.args[0] === 'app');
  const retryIdx = calls.findIndex((c, i) => i > firstWrite && c.name === 'setAppAiFeatures');
  assert.ok(fetchIdx > -1, 'the app is re-fetched before the retry');
  assert.ok(pubIdx > fetchIdx, 'the publish follows the fetch');
  assert.ok(retryIdx > pubIdx, 'the retry write follows the publish');
  assert.strictEqual(calls[pubIdx].args[1], result.created.app, 'the app built in this run is the one published');
});

test('ai-features phase: a failing post-publish retry leaves the original verdict standing', async () => {
  // Best-effort: a throw during the fetch/publish/retry must not fail the build. The original
  // non-success verdict simply stands and is reported.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    return { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [] };
  };
  // The publish throws before it sends anything (the session tells its tap so): the build goes on.
  sdk.publishArtifact = async (type, id, options, tap) => {
    calls.push({ name: 'publishArtifact', args: [type, id] });
    if (tap) tap[Symbol.for('power-platform-skills.model-apps.write-recorder')](null);
    throw new Error('publish is throttled');
  };
  const events = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  assert.ok(result.ok, 'the build still completes');
  assert.ok(
    events.some((e) => e.phase === 'ai-features' && e.status === 'skip' && /NOT PERSISTED: formFill/.test(e.label)),
    'the unapplied feature is still reported'
  );
  // A publish that throws with nothing to show it was never sent may have run: the build stops with it owed and sends it no second time.
  const lost = mockSdk();
  lost.sdk.setAppAiFeatures = sdk.setAppAiFeatures;
  lost.sdk.publishArtifact = async (type, id) => { lost.calls.push({ name: 'publishArtifact', args: [type, id] }); throw new Error('publish is throttled'); };
  const halt = await runSdkBuild(spec, { sdk: lost.sdk, apply: true, phases: ['app-shell', 'ai-features'] }).then(() => null, (e) => e);
  assert.strictEqual(halt && halt.code, 'publish-owed', halt && halt.message);
  assert.strictEqual(find(lost.calls, 'publishArtifact').length, 1, 'published once');
});

test('ai-features phase: RE-ISSUES the write after publish for anything that did not apply', async () => {
  // LIVE-MEASURED, on two different apps, changing only this variable: a write issued while the app
  // is freshly created returns `notPersisted` and a direct `appsettings` query shows NO override row
  // at all — the write itself is a no-op, not a slow read. Fetching + publishing that same app and
  // re-issuing the IDENTICAL call produced all four `applied` and four real rows. Merely re-PROVING
  // after publish therefore cannot fix it (there is nothing to find); the write must be re-issued.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  let call = 0;
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    // First (pre-publish) write no-ops the way the platform does; the retry after publish lands.
    call += 1;
    return call === 1
      ? { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted', reason: 'no override observed' }] }
      : { applied: ['formFill'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'applied', appOverrideExists: true }] };
  };
  const events = [];
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  const writes = find(calls, 'setAppAiFeatures');
  assert.strictEqual(writes.length, 2, `expected a post-publish retry write, got ${writes.length}`);
  // The retry must be scoped to the features that did NOT apply — re-writing an applied feature is
  // needless churn against a rate-limited settings API.
  assert.deepStrictEqual(Object.keys(writes[1].args[1]), ['formFill'], 'the retry targets only the unapplied features');
  const af = result.created.ai.appFeatures;
  assert.deepStrictEqual(af.applied, ['formFill'], 'the corrected verdict is reflected in the result');
  assert.deepStrictEqual(af.notPersisted, [], 'the stale non-success bucket is cleared');
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').length, 0, 'no warning once the retry succeeds');
});

test('ai-features phase: a retry that still fails is reported honestly, not swallowed', async () => {
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    return { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted', reason: 'no override observed' }] };
  };
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip');
  assert.ok(warnings.some((e) => /NOT PERSISTED: formFill/.test(e.label)), 'a genuinely failing feature still warns');
});

test('ai-features phase: the recovery reason names the path that actually recovered the feature', async () => {
  // Two recovery paths land in the same bucket: the post-publish RE-ISSUE, and the override-row
  // PROOF. Reporting "applied by the re-issue" for something the proof merely found would be the
  // same report-what-you-did-not-verify failure this phase exists to remove.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  // The retry never applies anything, so recovery can only come from the proof path.
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    return { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted' }] };
  };
  // ...but the override row IS present, so the proof recovers it.
  sdk.queryRecords = async (logical) => {
    if (logical === 'appmodule') return [{ appmoduleid: 'app-guid' }];
    if (logical === 'settingdefinition') return [{ settingdefinitionid: 'def-guid' }];
    // '2' is ENABLED for the form-fill family ('1' is DISABLED, '0' the platform default), so this
    // is what a successful `formFill: true` actually writes.
    if (logical === 'appsetting') return [{ value: '2' }];
    return [];
  };
  const result = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  const outcome = (result.created.ai.appFeatures.outcomes || []).find((o) => o.feature === 'formFill');
  assert.strictEqual(outcome.status, 'applied');
  assert.match(outcome.reason, /override-row proof/, `the proof path must not claim the re-issue applied it: ${outcome.reason}`);
});

test('ai-features phase: a not-persisted warning carries a real sequential step index, not `total`', async () => {
  // Regression guard for a reviewed defect: this warning was once emitted by hand with
  // `n: runner.total`, so the CLI printed `[total/total]` for it and the progress counter jumped.
  // `runner.skip` shares the same monotonic counter as `runner.run`, which is why the warning must
  // go through it rather than a bespoke emit.
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'off' } } });
  const { sdk, calls } = mockSdk();
  sdk.setAppAiFeatures = async (appUnique, flags, opts) => {
    calls.push({ name: 'setAppAiFeatures', args: [appUnique, flags, opts] });
    return { applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [] };
  };
  const events = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  const warn = events.find((e) => e.phase === 'ai-features' && e.status === 'skip' && /NOT PERSISTED/.test(e.label));
  assert.ok(warn, 'the warning is emitted');
  assert.ok(Number.isInteger(warn.n) && warn.n > 0, `step index must be a real number, got ${warn.n}`);
  // Every terminal event shares one counter, so the warning's index must be strictly greater than
  // the step before it — the exact property a hard-coded `total` destroys.
  const terminal = events.filter((e) => e.status === 'ok' || e.status === 'skip' || e.status === 'error');
  const idx = terminal.indexOf(warn);
  assert.ok(idx > 0, 'the warning is not the first terminal event');
  assert.strictEqual(warn.n, terminal[idx - 1].n + 1, `expected a sequential index, got ${terminal[idx - 1].n} -> ${warn.n}`);
});

test('ai-features phase: a bucket the plugin does not know about is still reported, not dropped', async () => {
  // The buckets are derived from the RESULT, not a fixed list: a non-success bucket added by a
  // future SDK revision must surface verbatim rather than vanish, which is the very bug class this
  // phase exists to remove. (A fixed three-key table silently dropped anything new.)
  const { sdk } = withAiResult({ applied: [], skipped: [], notPersisted: [], unverified: [], failed: [], rejected: ['formFill'], outcomes: [] });
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip');
  assert.ok(warnings.some((e) => /REJECTED: formFill/.test(e.label)), `unknown bucket not surfaced: ${JSON.stringify(warnings.map((w) => w.label))}`);
});

test('ai-features phase: a feature the SDK mis-reports is RE-PROVEN against the override row', async () => {
  // Live-driven: the SDK's build-time proof returns `notPersisted` with appOverrideExists:false for
  // a fresh build while `appsettings` demonstrably holds every requested value (re-running it
  // out-of-band reports all four applied). Printing that as NOT PERSISTED is a false alarm that
  // also contradicts --verify, which proves the same rows and passes. So anything not in `applied`
  // is re-proved here against the identical oracle the verifier uses.
  const { sdk } = withAiResult({ applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted', reason: 'no override observed' }] });
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    if (set === 'appsetting') return [{ value: '2' }]; // the row IS there, holding ENABLED for this family
    return [];
  };
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').length, 0, 'no false NOT PERSISTED warning');
  assert.ok(r.ok, 'build still succeeds');
});

test('ai-features phase: re-proving does NOT mask a feature that genuinely did not persist', async () => {
  // The re-confirmation must only ever UPGRADE a proven feature. When the override row really is
  // absent the warning has to survive, or the fix would reinstate the false PASS.
  const { sdk } = withAiResult({ applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted', reason: 'no override observed for FormFillBarUXEnabled' }] });
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    return []; // no override row
  };
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  const warn = events.find((e) => e.phase === 'ai-features' && e.status === 'skip');
  assert.ok(warn, 'a genuinely unpersisted feature must still warn');
  // ...and it must carry the SDK's OWN reason, not a canned bucket description.
  assert.match(warn.label, /no override observed for FormFillBarUXEnabled/);
});

test('ai-features phase: an override holding the WRONG value is not treated as proven', async () => {
  const { sdk } = withAiResult({ applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [] });
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    if (set === 'appsetting') return [{ value: '0' }]; // requested true -> '1'
    return [];
  };
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['ai-features'], emit: (e) => events.push(e) });
  assert.ok(events.some((e) => e.phase === 'ai-features' && e.status === 'skip'), 'a wrong-valued override must still warn');
});

// ── `pendingPublish`: an override the SDK now PROVES while it is still unpublished ──────────────────
// An app-scope setting write lands in the app's unpublished layer, which the published `appsettings`
// projection the SDK used to prove against cannot show: on a freshly created app the first write read
// back `notPersisted`, and the build's post-publish re-issue (fetch, publish, write again) is what
// put the rows in force. The SDK now proves the row where it is, and reports it `applied` with
// `pendingPublish: true` — saved, taking effect when the app is published. That is NOT "applied" for the
// build's purposes unless a publish follows: without `--publish` nothing else publishes the app after
// this write, and `--verify` reads the published layer.
const pendingOutcome = (feature) => ({ feature, setting: `S_${feature}`, requestedValue: '2', status: 'applied', appOverrideExists: true, pendingPublish: true });
const pendingResult = (features) => ({ applied: [...features], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: features.map(pendingOutcome) });
const inForceResult = (features) => ({ applied: [...features], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: features.map((feature) => ({ feature, status: 'applied', appOverrideExists: true })) });
const withOverrideRow = (sdk, rows) => {
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    if (set === 'appsetting') return rows;
    return [];
  };
};

// What the app's publish answers, in order (the last answer repeats). The SDK reports a publish that did not succeed
// BY VALUE — `failed` and `unverifiable` RESOLVE, they do not throw — so that is what these hand back. Only the
// app's publish is scripted: every other target publishes cleanly. `failed` is refused by a 400, which proves nothing was applied: a
// publish whose answer leaves that open stops the build owed instead (publish-once-build.test.js).
const failedPublish = () => ({ kind: 'failed', error: Object.assign(new Error('PublishXml was refused'), { statusCode: 400 }) });
const unverifiablePublish = () => ({ kind: 'unverifiable', reason: 'the published copy could not be read back' });
const verifiedPublish = () => ({ kind: 'verified' });
const withAppPublishes = (sdk, calls, answers) => {
  let n = 0;
  sdk.publishArtifact = async (type, id) => {
    calls.push({ name: 'publishArtifact', args: [type, id] });
    const publish = type === 'app' ? answers[Math.min(n++, answers.length - 1)]() : verifiedPublish();
    return { type, id, shipped: publish.kind === 'verified', publish };
  };
};
const notPersistedResult = (features) => ({ applied: [], skipped: [], notPersisted: [...features], unverified: [], failed: [], outcomes: features.map((feature) => ({ feature, status: 'notPersisted', appOverrideExists: false, reason: 'no override observed' })) });
const aiWarnings = (events) => events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').map((e) => e.label);
const appPublishCalls = (calls) => find(calls, 'publishArtifact').filter((c) => c.args[0] === 'app');
const aiOutcome = (r, feature) => r.created.ai.appFeatures.outcomes.find((o) => o.feature === feature);

test('ai-features phase: a feature saved but not yet published is published once and PROVED — not written again', async () => {
  // Its row is already in the app's unpublished layer, so a second write would only save it again: the publish is what
  // puts it in force, and the proof reads the row where the runtime does.
  const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, [{ value: '2' }]); // in force once the app is published
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });

  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'no second write');
  const firstWrite = calls.findIndex((c) => c.name === 'setAppAiFeatures');
  const fetchIdx = calls.findIndex((c, i) => i > firstWrite && c.name === 'fetchArtifact' && c.args[0] === 'app');
  const pubIdx = calls.findIndex((c, i) => i > firstWrite && c.name === 'publishArtifact' && c.args[0] === 'app');
  assert.ok(fetchIdx > firstWrite && pubIdx > fetchIdx, 'without --publish nothing else publishes the app, so it is fetched and published after the write');
  assert.strictEqual(appPublishCalls(calls).length, 1);

  const af = r.created.ai.appFeatures;
  assert.deepStrictEqual(af.applied, ['formFill'], 'reported once, not twice');
  assert.ok(!(af.pendingPublish || []).length, 'the bucket is emptied once the feature is in force');
  const outcome = aiOutcome(r, 'formFill');
  assert.strictEqual(outcome.status, 'applied');
  assert.strictEqual(outcome.pendingPublish, undefined, 'no longer pending');
  assert.match(outcome.reason, /override-row proof/, 'what was claimed is what was proved, not a write that never happened');
  assert.strictEqual(aiWarnings(events).length, 0, 'a recovered feature is not reported as a problem');
});

test('ai-features phase: when the publish that should put a saved override in force FAILS, it is NOT YET PUBLISHED — never applied', async () => {
  const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, []); // the published layer holds nothing: the publish did not happen
  withAppPublishes(sdk, calls, [failedPublish]);
  const events = [];
  const warnings = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e), warn: (w) => warnings.push(w) });

  assert.ok(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(aiWarnings(events)));
  assert.ok(warnings.some((w) => /publish app .*FAILED: PublishXml was refused/.test(w)), `the failed publish is reported too: ${JSON.stringify(warnings)}`);
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'a second write could not put it in force either');
  const af = r.created.ai.appFeatures;
  assert.ok(!af.applied.includes('formFill'), 'nothing is in force, so nothing is claimed');
  assert.deepStrictEqual(af.pendingPublish, ['formFill'], 'and a --json consumer sees it as what it is');
  assert.strictEqual(aiOutcome(r, 'formFill').status, 'pendingPublish');
});

for (const [label, answer] of [['UNVERIFIABLE', unverifiablePublish], ['verified', verifiedPublish]]) {
  test(`ai-features phase: after a ${label} publish, what is claimed is what the override-row proof reads`, async () => {
    // `unverifiable` means PublishXml answered 2xx and only the SDK's own read-back was not possible, so the proof —
    // the same read --verify makes — decides, in both directions.
    for (const [rows, applied] of [[[{ value: '2' }], true], [[], false]]) {
      const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
      withOverrideRow(sdk, rows);
      withAppPublishes(sdk, calls, [answer]);
      const events = [];
      const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
      assert.strictEqual(r.created.ai.appFeatures.applied.includes('formFill'), applied, `${label}, ${rows.length ? 'row present' : 'row absent'}`);
      assert.strictEqual(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), !applied);
      assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1);
    }
  });
}

for (const [label, answer] of [['FAILED', failedPublish], ['UNVERIFIABLE', unverifiablePublish]]) {
  test(`ai-features phase: a re-issue that only reaches the unpublished layer after a ${label} publish is NOT YET PUBLISHED, never applied`, async () => {
    // The first write saved nothing, so it IS written again after the publish. When that publish did not put the app in
    // force the SDK proves the row where the write put it — the unpublished layer — and answers `applied` with
    // `pendingPublish`. Counting that `applied` reported a feature nothing serves.
    const { sdk, calls } = withAiResults([notPersistedResult(['formFill']), pendingResult(['formFill'])]);
    withOverrideRow(sdk, []);
    withAppPublishes(sdk, calls, [answer]);
    const events = [];
    const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });

    assert.strictEqual(find(calls, 'setAppAiFeatures').length, 2, 'it was not saved at first, so it is written again after the publish');
    assert.ok(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(aiWarnings(events)));
    assert.ok(!aiWarnings(events).some((l) => /NOT PERSISTED/.test(l)), 'the first write\u2019s verdict is superseded: the row IS saved');
    const af = r.created.ai.appFeatures;
    assert.deepStrictEqual(af.applied, [], 'nothing is in force');
    assert.deepStrictEqual([af.pendingPublish, af.notPersisted], [['formFill'], []], 'the --json result agrees with the report');
    assert.strictEqual(aiOutcome(r, 'formFill').status, 'pendingPublish');
  });
}

test('ai-features phase: a re-issue the SDK proves in force is applied, whatever the publish before it answered', async () => {
  const { sdk, calls } = withAiResults([notPersistedResult(['formFill']), inForceResult(['formFill'])]);
  withAppPublishes(sdk, calls, [unverifiablePublish]);
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  assert.deepStrictEqual(r.created.ai.appFeatures.applied, ['formFill']);
  assert.strictEqual(aiWarnings(events).length, 0);
});

for (const [label, answer] of [['FAILED', failedPublish], ['UNVERIFIABLE', unverifiablePublish]]) {
  test(`ai-features phase: with --publish, a re-issue that only reaches the unpublished layer after a ${label} post-publish publish is NOT YET PUBLISHED`, async () => {
    // The publish phase published the app (its answer is the first), but the feature was not saved by the first write, so
    // the post-publish pass publishes once more (its answer is the second) and writes it again.
    const { sdk, calls } = withAiResults([notPersistedResult(['formFill']), pendingResult(['formFill'])]);
    withOverrideRow(sdk, []);
    withAppPublishes(sdk, calls, [verifiedPublish, answer]);
    const events = [];
    const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });
    assert.strictEqual(appPublishCalls(calls).length, 2);
    assert.strictEqual(find(calls, 'setAppAiFeatures').length, 2);
    assert.ok(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(aiWarnings(events)));
    assert.deepStrictEqual([r.created.ai.appFeatures.applied, r.created.ai.appFeatures.pendingPublish], [[], ['formFill']]);
  });
}

test('ai-features phase: when the build\u2019s own publish follows, a saved-but-unpublished feature is only CONFIRMED — no second publish, no second write', async () => {
  // The publish phase publishes the app in its one envelope, which carries the saved override. Re-issuing the
  // write after it (a fetch, another PublishXml and a second write with its own proof) would pay again for
  // what is already in force.
  const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, [{ value: '2' }]); // in force once published, holding ENABLED for this family
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });

  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'no re-issue: the publish phase already put the row in force');
  const appPublishes = find(calls, 'publishArtifact').filter((c) => c.args[0] === 'app');
  assert.strictEqual(appPublishes.length, 1, 'the app is published once, by the publish phase');
  const firstWrite = calls.findIndex((c) => c.name === 'setAppAiFeatures');
  assert.ok(!calls.some((c, i) => i > firstWrite && c.name === 'fetchArtifact' && c.args[0] === 'app'), 'and not re-fetched for a retry');

  const af = r.created.ai.appFeatures;
  assert.deepStrictEqual(af.applied, ['formFill']);
  const outcome = af.outcomes.find((o) => o.feature === 'formFill');
  assert.strictEqual(outcome.status, 'applied');
  assert.strictEqual(outcome.pendingPublish, undefined);
  assert.match(outcome.reason, /override-row proof/, 'the claim is the proof it is: the row was read where the runtime reads it');
  assert.strictEqual(events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').length, 0);
});

test('ai-features phase: after the publish the override is read back, and one still not visible is reported, not claimed', async () => {
  const { sdk } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, []); // the publish did not carry it
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });
  const warnings = events.filter((e) => e.phase === 'ai-features' && e.status === 'skip').map((e) => e.label);
  assert.ok(warnings.some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(warnings));
  const af = r.created.ai.appFeatures;
  assert.ok(!af.applied.includes('formFill'), 'not claimed as in force');
  assert.deepStrictEqual(af.pendingPublish, ['formFill'], 'and visible to a --json consumer as what it is');
});

// ── the proof after a publish: the budget --verify has, and a read that failed said plainly ─────────────────────────
// A publish can answer before the published `appsettings` row is readable. `--verify` reads the row three times, 500 ms
// apart, to ride that out; the build's proof after its publish read once, so a row that appeared a moment late was reported
// NOT YET PUBLISHED (and left out of `applied`) by a run whose own --verify passed.

// An override row that becomes readable on the `visibleOn`th read of it (never, when omitted); `reads.count` is how often it was read.
const withLateOverrideRow = (sdk, reads, visibleOn = Infinity) => {
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    if (set === 'appsetting') { reads.count += 1; return reads.count >= visibleOn ? [{ value: '2' }] : []; }
    return [];
  };
};

for (const withPublishPhase of [false, true]) {
  test(`ai-features phase: a published row that appears a moment after the publish is found by the proof, not reported NOT YET PUBLISHED (${withPublishPhase ? 'with' : 'without'} --publish)`, async () => {
    const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
    const reads = { count: 0 };
    withLateOverrideRow(sdk, reads, 3); // readable on the third read
    const events = [];
    const r = await runSdkBuild(aiProblemSpec(), {
      sdk, apply: true, publish: withPublishPhase,
      phases: ['app-shell', 'ai-features', ...(withPublishPhase ? ['publish'] : [])],
      emit: (e) => events.push(e),
    });
    assert.strictEqual(reads.count, 3, 'it read until the row was there, and no longer');
    assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'no second write: the row was saved all along');
    assert.deepStrictEqual(r.created.ai.appFeatures.applied, ['formFill']);
    assert.strictEqual(aiWarnings(events).length, 0, JSON.stringify(aiWarnings(events)));
    assert.match(aiOutcome(r, 'formFill').reason, /override-row proof/);
  });
}

test('ai-features phase: a row still absent after the same three reads --verify makes is reported NOT YET PUBLISHED, not claimed', async () => {
  const { sdk } = withAiResults([pendingResult(['formFill'])]);
  const reads = { count: 0 };
  withLateOverrideRow(sdk, reads); // never readable
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  assert.strictEqual(reads.count, 3, 'three reads: the budget --verify has');
  assert.ok(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(aiWarnings(events)));
  assert.ok(!aiWarnings(events).some((l) => /could not run/.test(l)), 'the check ran and found nothing: it is not reported as unable to run');
  assert.deepStrictEqual(r.created.ai.appFeatures.pendingPublish, ['formFill']);
  assert.ok(!r.created.ai.appFeatures.applied.includes('formFill'));
});

test('the override proof budget is one value for the build and --verify, with the one pair of test seams both take', () => {
  const { AI_PROOF_BUDGET, proofBudget } = require('../../../../../plugins/model-apps/scripts/host/ai-app-settings.js');
  assert.deepStrictEqual({ ...AI_PROOF_BUDGET }, { attempts: 3, delayMs: 500 });
  assert.ok(Object.isFrozen(AI_PROOF_BUDGET), 'neither caller can change what the other waits for');
  assert.deepStrictEqual(proofBudget(), { attempts: 3, delayMs: 500 });
  assert.deepStrictEqual(proofBudget({}), { attempts: 3, delayMs: 500 });
  assert.deepStrictEqual(proofBudget({ proofAttempts: 1, proofDelayMs: 0 }), { attempts: 1, delayMs: 0 });
  assert.deepStrictEqual(proofBudget({ proofAttempts: 5 }), { attempts: 5, delayMs: 500 });
});

// A check that could not run leaves the verdict from before it standing. The warning has to say it did not look: a reader who sees
// only that verdict takes the check for having found nothing.
const READ_FAILURES = [
  ['the override row cannot be read', (set) => { if (set === 'appsetting') throw new Error('429 Too Many Requests'); }, 'the app-scope override row could not be read: 429 Too Many Requests'],
  ['the app module cannot be read', (set) => { if (set === 'appmodule') throw new Error('503 Service Unavailable'); }, 'the app module could not be read: 503 Service Unavailable'],
  ['the setting definition cannot be read', (set) => { if (set === 'settingdefinition') throw new Error('403 Forbidden'); }, 'the setting definition could not be read: 403 Forbidden'],
];
for (const [what, fail, readError] of READ_FAILURES) {
  test(`ai-features phase: when ${what}, the warning says the check could not run — ahead of what the SDK said`, async () => {
    const sdkSaid = 'no override observed for FormFillBarUXEnabled';
    const { sdk } = withAiResults([{ applied: [], skipped: [], notPersisted: ['formFill'], unverified: [], failed: [], outcomes: [{ feature: 'formFill', status: 'notPersisted', reason: sdkSaid }] }]);
    sdk.queryRecords = async (set) => {
      fail(set);
      if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
      if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
      return [];
    };
    const events = [];
    await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
    const [warning] = aiWarnings(events);
    assert.match(warning, /^NOT PERSISTED: formFill \u2014 /, 'the verdict that stands is the first write\u2019s');
    const couldNotRun = warning.indexOf(`the check after the publish could not run: ${readError}`);
    assert.ok(couldNotRun > 0, warning);
    assert.ok(warning.indexOf(sdkSaid) > couldNotRun, `what the SDK said comes after it, and is not lost: ${warning}`);
  });
}

test('ai-features phase: the same holds for a feature the re-issue saved but could not put in force', async () => {
  // The reason that rides along is the one the build files a saved-but-unpublished override under.
  const { sdk, calls } = withAiResults([notPersistedResult(['formFill']), pendingResult(['formFill'])]);
  withAppPublishes(sdk, calls, [failedPublish]);
  sdk.queryRecords = async (set) => {
    if (set === 'appmodule') return [{ appmoduleid: 'APPID' }];
    if (set === 'settingdefinition') return [{ settingdefinitionid: 'DEFID' }];
    if (set === 'appsetting') throw new Error('429 Too Many Requests'); // the override row cannot be read
    return [];
  };
  const events = [];
  await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  const [warning] = aiWarnings(events);
  assert.match(warning, /^NOT YET PUBLISHED: formFill \u2014 the check after the publish could not run: the app-scope override row could not be read: 429 Too Many Requests \u2014 saved in the app's unpublished layer/, warning);
});

test('ai-features phase: a publish phase whose app publish FAILED does not count — the app is published again and the override proved, with no second write', async () => {
  const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, [{ value: '2' }]);
  withAppPublishes(sdk, calls, [failedPublish, verifiedPublish]);
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });
  assert.strictEqual(appPublishCalls(calls).length, 2, 'an unpublished app has not put the override in force, so it is published once more');
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'the override was saved by the first write; publishing is all it needed');
  assert.deepStrictEqual(r.created.ai.appFeatures.applied, ['formFill']);
  assert.strictEqual(aiWarnings(events).length, 0);
});

test('ai-features phase: with --publish, an app publish that FAILS twice leaves the saved override NOT YET PUBLISHED', async () => {
  const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
  withOverrideRow(sdk, []);
  withAppPublishes(sdk, calls, [failedPublish]); // the publish phase's and the post-publish pass's, alike
  const events = [];
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });
  assert.strictEqual(appPublishCalls(calls).length, 2);
  assert.ok(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), JSON.stringify(aiWarnings(events)));
  assert.ok(!r.created.ai.appFeatures.applied.includes('formFill'));
  assert.deepStrictEqual(r.created.ai.appFeatures.pendingPublish, ['formFill']);
});

// The SDK's ConnectionError for an app publish the customization lock refused:
//   HTTP 429 from https://x/api/data/v9.2/PublishXml: Cannot start the requested operation [PublishXml] because there is another [EntityCustomization] running at this moment.
const lockedPublish = () => ({ kind: 'failed', error: new (require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js').ConnectionError)('https://x/api/data/v9.2/PublishXml', 429, 'Cannot start the requested operation [PublishXml] because there is another [EntityCustomization] running at this moment.', { error: { code: '0x80071151', message: 'Cannot start the requested operation [PublishXml] because there is another [EntityCustomization] running at this moment.' } }) });
// A publish the customization lock refused is not proven unsent (a lock's 429 is not the service protection refusal), so it may still
// take effect: the build stops there with it owed, names the lock, and sends it no second time - not by a later step, not by the publish
// phase. A publish refused otherwise (a 400) proves nothing was applied and goes on as it always did.
const LOCK_HELD = /was sent and was refused by the customization lock \(HTTP 429\), so it may still take effect; it was not sent again[\s\S]* The customization lock was held\. Check the saved changes once the other customization has ended, then publish them\./;
const lockedOwed = async (spec, opts, calls) => {
  const halt = await runSdkBuild(spec, { warn: () => undefined, ...opts }).then(() => null, (e) => e);
  return { halt, owed: !!halt && halt.code === 'publish-owed' && halt.retry === 'never' && LOCK_HELD.test(halt.message), appPublishes: appPublishCalls(calls).length };
};
test('publish phase: an app publish the customization lock refused stops the build owed and names the lock; any other refusal does not', async () => {
  for (const [label, answers, owed, sent] of [['locked', [lockedPublish], true, 1], ['refused otherwise', [failedPublish], false, 2], ['locked, and never sent again by a later pass', [lockedPublish, verifiedPublish], true, 1]]) {
    const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
    withOverrideRow(sdk, [{ value: '2' }]);
    withAppPublishes(sdk, calls, answers);
    const out = await lockedOwed(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'] }, calls);
    assert.strictEqual(out.owed, owed, `${label}: ${out.halt && out.halt.message}`);
    if (owed) assert.strictEqual(out.appPublishes, sent, `${label}: the app is published once`);
    else assert.ok(!out.halt || out.halt.code !== 'publish-owed', `${label}: ${out.halt && out.halt.message}`);
  }
});

// Every publish of the app is read the same way, whichever step sent it: the lock's refusal stops the build owed, and no later step
// publishes the app again.
test('app publish: the lock refusal stops the app-shell, pages and ai-features publishes owed too, and no later step sends it again', async () => {
  for (const [label, answers] of [['app-shell', [lockedPublish]], ['app-shell, then a publish phase', [lockedPublish, verifiedPublish]]]) {
    const { sdk, calls } = mockSdk({ artifactsExist: true });
    withAppPublishes(sdk, calls, answers);
    const phases = label === 'app-shell' ? appShellPhases : [...appShellPhases, 'publish'];
    const out = await lockedOwed(makeSpec(), { sdk, apply: true, publish: phases.includes('publish'), phases }, calls);
    assert.deepStrictEqual([out.owed, out.appPublishes], [true, 1], `${label}: ${out.halt && out.halt.message}`);
  }
  for (const [label, answers, sent] of [['ai-features alone', [lockedPublish], 1], ['refused otherwise, then locked by the ai-features pass', [failedPublish, lockedPublish], 2], ['locked, then answered with no publish kind', [lockedPublish, () => ({ kind: 'notRequested' })], 1]]) {
    const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
    withOverrideRow(sdk, [{ value: '2' }]);
    withAppPublishes(sdk, calls, answers);
    const phases = label === 'ai-features alone' ? ['app-shell', 'ai-features'] : ['app-shell', 'ai-features', 'publish'];
    const out = await lockedOwed(aiProblemSpec(), { sdk, apply: true, publish: phases.includes('publish'), phases }, calls);
    assert.deepStrictEqual([out.owed, out.appPublishes], [true, sent], `${label}: ${out.halt && out.halt.message}`);
  }
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx', prompt: 'kpis', dataSources: ['new_customer'] }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'Overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    withAppPublishes(sdk, calls, [lockedPublish]);
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    const out = await lockedOwed(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }, calls);
    assert.deepStrictEqual([out.owed, out.appPublishes], [true, 1], `pages: ${out.halt && out.halt.message}`);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A table publish the lock refused is read like the app's: in the publish phase the build stops owed, names the lock, and publishes neither
// that table again nor the app after it; before the app is written, a reconciled table's halt names the lock.
test('table publish: a refusal by the customization lock names the lock, and in the publish phase stops the build owed', async () => {
  const { sdk, calls } = mockSdk();
  sdk.publishArtifact = async (type, id) => { calls.push({ name: 'publishArtifact', args: [type, id] }); return { type, id, shipped: type === 'app', publish: type === 'app' ? verifiedPublish() : lockedPublish() }; };
  const out = await lockedOwed(makeSpec(), { sdk, apply: true, publish: true }, calls);
  assert.ok(out.owed, out.halt ? out.halt.message : 'the build ended as done');
  const sent = find(calls, 'publishArtifact').map((c) => `${c.args[0]} ${c.args[1]}`);
  assert.strictEqual(new Set(sent).size, sent.length, `each target is published at most once: ${sent.join(', ')}`);
  const before = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js').reconciledPublishHalt([{ target: ['form', 'form-1', 'form Customer'], error: lockedPublish().error }]);
  assert.match(before.message, /^publish form Customer FAILED before the app was written: .* \(the customization lock was held: HTTP 429 0x80071151, another \[EntityCustomization\] was running\) — the build stopped there/);
});

test('ai-features phase: with --publish, an UNVERIFIABLE app publish counts as published: the override is only proved, in either direction', async () => {
  // PublishXml answered 2xx; only the SDK's read-back was not possible. A second publish would add nothing, and the
  // proof — which reads the row where the runtime does — settles the verdict.
  for (const [rows, applied] of [[[{ value: '2' }], true], [[], false]]) {
    const { sdk, calls } = withAiResults([pendingResult(['formFill'])]);
    withOverrideRow(sdk, rows);
    withAppPublishes(sdk, calls, [unverifiablePublish]);
    const events = [];
    const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, publish: true, phases: ['app-shell', 'ai-features', 'publish'], emit: (e) => events.push(e) });
    assert.strictEqual(appPublishCalls(calls).length, 1, 'published once, by the publish phase');
    assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1);
    assert.strictEqual(r.created.ai.appFeatures.applied.includes('formFill'), applied, rows.length ? 'row present' : 'row absent');
    assert.strictEqual(aiWarnings(events).some((l) => /NOT YET PUBLISHED: formFill/.test(l)), !applied);
  }
});

test('ai-features phase: features that need a write and features that need only the publish share one fetch and one publish', async () => {
  const spec = makeSpec({ ai: { appFeatures: { formFill: true, nlSearch: true }, summaries: { default: 'off' } } });
  const first = {
    applied: ['formFill'], skipped: [], notPersisted: ['nlSearch'], unverified: [], failed: [],
    outcomes: [pendingOutcome('formFill'), { feature: 'nlSearch', status: 'notPersisted', reason: 'no override observed' }],
  };
  const { sdk, calls } = withAiResults([first, inForceResult(['nlSearch'])]);
  withOverrideRow(sdk, [{ value: '2' }]); // formFill's saved row, in force once published
  const events = [];
  const r = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'], emit: (e) => events.push(e) });
  const writes = find(calls, 'setAppAiFeatures');
  assert.strictEqual(writes.length, 2);
  assert.deepStrictEqual(Object.keys(writes[1].args[1]), ['nlSearch'], 'only the feature that was not saved is written again');
  const firstWrite = calls.findIndex((c) => c.name === 'setAppAiFeatures');
  assert.strictEqual(calls.filter((c, i) => i > firstWrite && c.name === 'fetchArtifact' && c.args[0] === 'app').length, 1);
  assert.strictEqual(appPublishCalls(calls).length, 1, 'one publish serves both');
  assert.deepStrictEqual([...r.created.ai.appFeatures.applied].sort(), ['formFill', 'nlSearch']);
  assert.strictEqual(aiWarnings(events).length, 0);
});

test('ai-features phase: a feature already in force is applied at once, and only the pending one waits for the publish', async () => {
  const spec = makeSpec({ ai: { appFeatures: { formFill: true, nlSearch: true }, summaries: { default: 'off' } } });
  const mixed = { applied: ['formFill', 'nlSearch'], skipped: [], notPersisted: [], unverified: [], failed: [], outcomes: [
    { feature: 'formFill', status: 'applied', appOverrideExists: true },
    pendingOutcome('nlSearch'),
  ] };
  const { sdk, calls } = withAiResults([mixed]);
  withOverrideRow(sdk, [{ value: '2' }]);
  const r = await runSdkBuild(spec, { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'nothing is written twice');
  assert.strictEqual(appPublishCalls(calls).length, 1);
  assert.deepStrictEqual([...r.created.ai.appFeatures.applied].sort(), ['formFill', 'nlSearch']);
});

test('ai-features phase: an SDK result with no pending outcome is handled exactly as before', async () => {
  const { sdk, calls } = withAiResults([inForceResult(['formFill'])]);
  const r = await runSdkBuild(aiProblemSpec(), { sdk, apply: true, phases: ['app-shell', 'ai-features'] });
  assert.strictEqual(find(calls, 'setAppAiFeatures').length, 1, 'an override already in force needs no second write');
  assert.strictEqual(find(calls, 'publishArtifact').length, 0, 'and no publish');
  assert.deepStrictEqual(r.created.ai.appFeatures.applied, ['formFill']);
});

test('ai-features planFor: spec.ai adds enable + per-table summary plan entries', () => {
  const spec = makeSpec({ ai: { appFeatures: { formFill: true }, summaries: { default: 'auto' } } });
  const items = planFor(spec, { phases: ['ai-features'] });
  assert.ok(items.some((i) => i.phase === 'ai-features' && i.label === 'enable app AI features'));
  assert.ok(items.some((i) => i.phase === 'ai-features' && /row summary for/.test(i.label)));
});

test('ai-features planFor: summaries.default=off suppresses per-table summary plan entries', () => {
  const spec = makeSpec({ ai: { summaries: { default: 'off' } } });
  const items = planFor(spec, { phases: ['ai-features'] });
  assert.ok(items.some((i) => i.label === 'enable app AI features'));
  assert.ok(!items.some((i) => /row summary for/.test(i.label)));
});

test('dashboardTileOpts id-passthrough: a tile carrying viewId/visualizationId + entity binds to existing ids (round-tripped dashboard)', () => {
  const spec = { views: [], charts: [] };
  const result = { created: { views: {}, charts: {} } };
  const chart = dashboardTileOpts(spec, { type: 'chart', name: 'By Status', entity: 'New_OhProject', viewId: 'v-1', visualizationId: 'c-1' }, result);
  assert.strictEqual(chart.type, 'chart');
  assert.strictEqual(chart.targetEntity, 'new_ohproject');
  assert.strictEqual(chart.viewId, 'v-1');
  assert.strictEqual(chart.visualizationId, 'c-1');
  const list = dashboardTileOpts(spec, { type: 'list', name: 'Active', entity: 'new_ohproject', viewId: 'v-1' }, result);
  assert.strictEqual(list.type, 'list');
  assert.strictEqual(list.viewId, 'v-1');
});

test('dashboardTileOpts name-based still resolves from result.created (author-declared dashboard)', () => {
  const spec = { views: [{ name: 'V', entity: 'new_ohproject' }], charts: [{ name: 'C', entity: 'new_ohproject' }] };
  const result = { created: { views: { 'new_ohproject|V': 'view-id' }, charts: { 'new_ohproject|C': 'chart-id' } } };
  const chart = dashboardTileOpts(spec, { type: 'chart', chart: 'C', view: 'V' }, result);
  assert.strictEqual(chart.viewId, 'view-id');
  assert.strictEqual(chart.visualizationId, 'chart-id');
  assert.strictEqual(chart.targetEntity, 'new_ohproject');
});

test('dashboardTileOpts keys created.views by entity|name so same-named views across entities do not cross-wire', () => {
  // Two entities each own a view named "Active" — a name-only key would bind BOTH tiles to whichever
  // view id was created last. With entity|name keying each tile binds its own entity's view.
  const spec = { views: [{ name: 'Active', entity: 'new_a' }, { name: 'Active', entity: 'new_b' }], charts: [] };
  const result = { created: { views: { 'new_a|Active': 'view-a', 'new_b|Active': 'view-b' }, charts: {} } };
  const listA = dashboardTileOpts(spec, { type: 'list', view: 'Active', entity: 'new_a' }, result);
  assert.strictEqual(listA.viewId, 'view-a', 'new_a tile binds the new_a Active view');
  const listB = dashboardTileOpts(spec, { type: 'list', view: 'Active', entity: 'new_b' }, result);
  assert.strictEqual(listB.viewId, 'view-b', 'new_b tile binds the new_b Active view');
});

// #586 item 3, found live: two charts with the same NAME on different tables and a dashboard tile on
// one of them. Charts were keyed by name alone, so the tile took whichever chart was built last — a
// tile whose view is one table's and whose visualization is another's. The platform accepts and
// publishes that, and `--verify` passed it.
test('dashboards: same-named charts on different tables do not cross-wire a tile', async () => {
  const spec = makeSpec(); // new_ticket: view "Active Tickets", chart "By Priority"
  spec.views.push({ entity: 'new_customer', name: 'All Customers', columns: ['new_name', 'new_tier'] });
  // Declared LAST, so a name-only key ends on this one.
  spec.charts.push({ entity: 'new_customer', name: 'By Priority', chartType: 'Pie', groupBy: 'new_tier', measure: 'count' });
  spec.dashboards = [{ name: 'Ops', tiles: [{ type: 'chart', chart: 'By Priority', view: 'Active Tickets' }] }];
  const { sdk, calls, runOpts } = gatedDashboards();
  const chartIdByEntity = {};
  const create = sdk.createArtifact;
  const record = (t, def, art) => { if (t === 'chart' && art) chartIdByEntity[String(def.entityLogicalName).toLowerCase()] = art.id; return art; };
  sdk.createArtifact = (t, def) => {
    const art = create(t, def);
    return art && typeof art.then === 'function' ? art.then((a) => record(t, def, a)) : record(t, def, art);
  };
  await runSdkBuild(spec, { sdk, apply: true, ...runOpts });
  assert.ok(chartIdByEntity.new_ticket && chartIdByEntity.new_customer, `both charts are built: ${JSON.stringify(chartIdByEntity)}`);
  const tile = find(calls, 'addElement').find((c) => c.args[0] === 'dashboard' && c.args[2] === '/components').args[3];
  assert.strictEqual(tile.parameters.TargetEntityType, 'new_ticket');
  assert.strictEqual(tile.parameters.VisualizationId, chartIdByEntity.new_ticket,
    `the tile must show the new_ticket chart; charts built: ${JSON.stringify(chartIdByEntity)}`);
});

test('pages phase (v2, page key != name): result.created.pages is keyed by KEY so the sitemap finalize resolves', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const setDef = find(calls, 'updateElement').find((c) => c.args[2] === '/siteMap');
    assert.ok(setDef.args[3].areas[0].groups[0].subAreas.some((s) => s.type === 'GenPage' && s.genPageId === 'gp-1'), 'GenPage subarea resolved by KEY (was unresolved when keyed by name)');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase persists the manifest on a SINGLE-page first build (one create, type js, add-to-solution, ZERO update)', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const created = find(calls, 'createWebResource').map((c) => c.args[0]).find((o) => /_pagemanifest$/.test(o.name));
    assert.strictEqual(created.type, 'js');
    assert.deepStrictEqual(JSON.parse(created.content).pages[0], { key: 'Overview', name: 'Overview', pageId: 'gp-1' });
    assert.strictEqual(find(calls, 'updateWebResource').length, 0, 'one create writes the final content; the final persist is deduped → ZERO updates');
    assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 61), 'manifest added to the solution');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase persists the manifest per-create on a MULTI-page first build (one create + one update)', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }, { name: 'Detail', codeFile: 'd.tsx' }];
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk();
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async (o) => ({ pageId: o.name === 'Detail' ? 'gp-d' : 'gp-o' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(find(calls, 'createWebResource').filter((c) => /_pagemanifest$/.test(c.args[0].name)).length, 1, 'manifest created once (first mint)');
    assert.strictEqual(find(calls, 'updateWebResource').length, 1, 'the second mint UPDATES the manifest in place (immediate persist-after-each-create)');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase updates the manifest IN PLACE on a rebuild whose page ids changed (no dup create)', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }, { key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } }];
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const OV = 'a11c9d20-0000-4000-8000-0000000000a1';
    // overview is manifested + live (env + this app's sitemap) → UPDATE; detail is new (absent → CREATE).
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: OV }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${OV}"/></Group></Area></SiteMap>`;
    const { sdk, calls } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [OV], pages: [{ pageId: OV, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || 'a22c9d20-0000-4000-8000-0000000000d2' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.ok(!find(calls, 'createWebResource').some((c) => /_pagemanifest$/.test(c.args[0].name)), 'manifest not re-created on rebuild');
    assert.ok(find(calls, 'updateWebResource').some((c) => c.args[0] === 'wr-manifest'), 'manifest updated in place');
    assert.ok(find(calls, 'addSolutionComponent').some((c) => c.args[0].componentType === 61), 'solution membership re-asserted every run');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('rebuild writes: a rebuild whose manifest the solution already holds updates it in place and does not add it again', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }, { key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } }];
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const OV = 'a11c9d20-0000-4000-8000-0000000000a1';
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: OV }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${OV}"/></Group></Area></SiteMap>`;
    const { sdk, calls } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm, existingWebResource: true, solutionMembers: [[61, 'wr-manifest']] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [OV], pages: [{ pageId: OV, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || 'a22c9d20-0000-4000-8000-0000000000d2' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.ok(find(calls, 'updateWebResource').some((c) => c.args[0] === 'wr-manifest'), 'the manifest content is still written');
    assert.deepStrictEqual(addsOf(calls, 61), [], 'it is already a member');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('rebuild writes: a multi-page first build adds the manifest to the solution once, not once per page', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }, { name: 'Detail', codeFile: 'd.tsx' }];
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk({ existingWebResource: true, solutionMembers: [] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async (o) => ({ pageId: o.name === 'Detail' ? 'gp-d' : 'gp-o' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(find(calls, 'updateWebResource').length, 1, 'the manifest is still persisted after every create');
    assert.strictEqual(addsOf(calls, 61).length, 1, 'but the add the first persist made is not repeated');
    // The manifest is the one component a first build asks about — it is persisted through the membership check even
    // when it was just created — so a build that deploys pages makes the read, once, and still adds what is missing.
    assert.strictEqual(find(calls, 'queryRecords').filter((c) => c.args[0] === 'solutioncomponent').length, 1, 'one membership read, shared by every persist');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase HALTS fail-closed when EXISTENCE enumeration fails — never treats it as empty, uploads nothing', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  const appDir = stagePages(spec.pages);
  try {
    const { sdk } = mockSdk();
    let uploaded = 0;
    // enumerateEnv is env-wide EXISTENCE. A failed listing must HALT — never collapse to "no pages".
    const genpageCli = { enumerateEnv: async () => ({ ok: false, ids: [], error: 'auth expired' }), upload: async () => { uploaded += 1; return { pageId: 'gp-1' }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-existence-failed'
    );
    assert.strictEqual(uploaded, 0);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages phase HALTS when the app id is absent (recovery guard — do NOT resume from --from pages)', async () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }];
  const appDir = stagePages(spec.pages);
  try {
    const { sdk } = mockSdk();
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-requires-app'
    );
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('planFor emits one step per page + a manifest step (alignment)', () => {
  const spec = makeSpec();
  spec.pages = [{ name: 'Overview', codeFile: 'o.tsx' }, { name: 'Detail', codeFile: 'd.tsx' }];
  const labels = planFor(spec, { phases: PHASES }).map((p) => p.label);
  assert.strictEqual(labels.filter((l) => /^page "/.test(l)).length, 2, 'one step per page');
  assert.ok(labels.includes(`page manifest ${appUniqueName(spec)}_pagemanifest`), 'plan lists the manifest step');
});

// A prior deployed sitemap that ALREADY carries a GenPage subarea (the previous good deployment).
const PRIOR_SITEMAP = { areas: [{ title: 'Main', groups: [{ title: 'Pages', subAreas: [{ type: 'GenPage', genPageId: 'gp-prev', title: 'Overview' }] }] }] };
const hasGenPage = (sm, id) => (sm.areas || []).some((a) => (a.groups || []).some((g) => (g.subAreas || []).some((s) => s.type === 'GenPage' && s.genPageId === id)));

test('an EXISTING page-backed app does NOT push its sitemap in app-shell — an enumeration failure PRESERVES the prior sitemap', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP });
    const genpageCli = { enumerateEnv: async () => ({ ok: false, ids: [], error: 'boom' }), upload: async () => ({ pageId: 'gp-1' }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.code === 'pages-existence-failed'
    );
    assert.ok(!find(calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'NO sitemap write in app-shell (deferred) and the finalizer was never reached');
    const deployed = await sdk.fetchArtifact('app', 'app-existing');
    assert.ok(hasGenPage(deployed.siteMap, 'gp-prev'), 'the PRIOR deployed sitemap (gp-prev) is intact — nav was not stripped');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('an EXISTING page-backed app writes its sitemap ONCE, in the finalizer, with GenPage subareas resolved', async () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => ({ pageId: 'gp-1' }) };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const sitemapWrites = find(calls, 'updateElement').filter((c) => c.args[2] === '/siteMap');
    assert.strictEqual(sitemapWrites.length, 1, 'exactly one sitemap write — the finalizer');
    assert.ok(sitemapWrites[0].args[3].areas[0].groups[0].subAreas.some((s) => s.type === 'GenPage' && s.genPageId === 'gp-1'));
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('an EXISTING app with NO page subareas still pushes its sitemap in app-shell (unchanged behavior)', async () => {
  const spec = makeSpec(); // entity subarea only, no pages
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP });
  // The build opens its workspace in `<appDir>/.maker-workspace` when it is given none, so the app folder is one of the test's own, removed after it: never `process.cwd()`, which is the plugin's own folder.
  const appDir = stagePages([]);
  try {
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, phases: ['solution', 'data-model', 'app-shell'] });
    assert.ok(find(calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'a no-page existing app keeps pushing its sitemap in app-shell');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// ── Three-authority safety gates: existence-driven crash-safety, discriminated reads,
//    destructive-removal and cross-app shared-page HALTs. Real GUIDs. ─────────────
const GP_O = '13ecbc57-a3a4-4132-b0a2-a6c6b12691e8';
const GP_D = '5c0a4889-45fd-46ea-91a8-ff876914d644';
const overviewSpec = () => {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'o.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  return spec;
};

test('pages: crash-after-create convergence — a manifest id in EXISTENCE but NOT in the sitemap is UPDATED, never re-created', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  const workspaceDir = path.join(appDir, '.maker-workspace');
  require('../../../../../plugins/model-apps/scripts/host/page-ownership-records.js').recordPageCreation(workspaceDir, appUnique, 'overview', GP_O, 'Overview', 'https://x');
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    // EXISTENCE has GP_O (created + manifested); the SITEMAP is empty (the finalizer died before the subarea).
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: EMPTY_SITEMAP_XML, pageRows: [{ uxagentprojectid: GP_O, name: 'Overview' }] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, workspaceDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(uploads.length, 1, 'exactly one upload');
    assert.strictEqual(uploads[0].pageId, GP_O, 'UPDATE in place by the existing id, never a duplicate CREATE');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a MEMBERSHIP (sitemap) read failure HALTS pages-sitemap-read-failed, uploads nothing', async () => {
  const spec = overviewSpec();
  const appDir = stagePages(spec.pages);
  try {
    const { sdk } = mockSdk({ failSitemap: true }); // fetchSitemap returns ok:false (component not found)
    let uploaded = 0;
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }), upload: async () => { uploaded += 1; return { pageId: GP_O }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-sitemap-read-failed'
    );
    assert.strictEqual(uploaded, 0);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a PRESENT but corrupt page manifest HALTS pages-manifest-corrupt (never reconciles as no-identity)', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const garbage = Buffer.from('this is not manifest json { pages', 'utf8').toString('base64'); // present + unparseable
    const { sdk } = mockSdk({ pageManifest: garbage, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: EMPTY_SITEMAP_XML });
    let uploaded = 0;
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async () => { uploaded += 1; return { pageId: GP_O }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-manifest-corrupt'
    );
    assert.strictEqual(uploaded, 0, 'a corrupt manifest halts before any upload — does not recreate existing pages');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a spec pageId that disagrees with a live manifest id HALTS pages-identity-conflict', async () => {
  const spec = overviewSpec();
  const GP_A = '7f1e2d3c-4b5a-4968-8071-2c3d4e5f6a7b';
  spec.pages[0].pageId = GP_A; // spec claims GP_A; the manifest maps overview -> GP_O; both live, they DISAGREE
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: EMPTY_SITEMAP_XML });
    let uploaded = 0;
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_A], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_A, name: 'Other' }] }), upload: async () => { uploaded += 1; return { pageId: GP_A }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-identity-conflict'
    );
    assert.strictEqual(uploaded, 0);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a live page the spec dropped HALTS pages-removed with ZERO sitemap writes; --allow-destructive detaches (no delete)', async () => {
  const spec = overviewSpec(); // keeps overview, DROPS order-detail (still live in manifest + sitemap)
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'order-detail', name: 'Order Detail', pageId: GP_D }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/><SubArea GenPageId="${GP_D}"/></Group></Area></SiteMap>`;
    const mkOpts = () => ({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const cli = () => ({ enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Order Detail' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) });
    const m1 = mockSdk(mkOpts());
    await assert.rejects(
      runSdkBuild(spec, { sdk: m1.sdk, apply: true, env: 'https://x', appDir, genpageCli: cli(), phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-removed'
    );
    assert.ok(!find(m1.calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'ZERO sitemap writes on the removal HALT (no strip before the gate)');
    // --allow-destructive: the build proceeds and DETACHES order-detail (finalize omits its SubArea); no delete.
    const m2 = mockSdk(mkOpts());
    await runSdkBuild(spec, { sdk: m2.sdk, apply: true, allowDestructive: true, env: 'https://x', appDir, genpageCli: cli(), phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const finalize = find(m2.calls, 'updateElement').find((c) => c.args[2] === '/siteMap');
    assert.ok(finalize, 'finalize wrote the detached sitemap');
    const genIds = (finalize.args[3].areas || []).flatMap((a) => (a.groups || []).flatMap((g) => (g.subAreas || []).map((s) => s.genPageId)));
    assert.ok(!genIds.includes(GP_D), 'the dropped page GP_D is detached from the sitemap');
    assert.ok(!m2.calls.some((c) => /delete/i.test(c.name)), 'detach-only: no page-record delete call');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: spec.pages=[] on an EXISTING app that still has live pages HALTS pages-removed (empty pages does NOT bypass the gate)', async () => {
  const spec = makeSpec(); spec.schemaVersion = 2; // no spec.pages, no page subareas
  const appUnique = appUniqueName(spec);
  const appDir = stagePages([]);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/></Group></Area></SiteMap>`;
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP, pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-removed'
    );
    assert.ok(!find(calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'no sitemap write before the removal gate (existing-app write deferred)');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: spec.pages=[] with --allow-destructive DETACHES all live pages (page-less sitemap via finalizer, no throw, no delete)', async () => {
  const spec = makeSpec(); spec.schemaVersion = 2; // no spec.pages, no page subareas
  const appUnique = appUniqueName(spec);
  const appDir = stagePages([]);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/></Group></Area></SiteMap>`;
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP, pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) };
    await runSdkBuild(spec, { sdk, apply: true, allowDestructive: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    const finalize = find(calls, 'updateElement').find((c) => c.args[2] === '/siteMap');
    assert.ok(finalize, 'the page-less sitemap was finalized (existing-app write via the finalizer)');
    const genIds = (finalize.args[3].areas || []).flatMap((a) => (a.groups || []).flatMap((g) => (g.subAreas || []).map((s) => s.genPageId).filter(Boolean)));
    assert.strictEqual(genIds.length, 0, 'all GenPage subareas detached — no genpages remain in the sitemap');
    assert.ok(!calls.some((c) => /delete/i.test(c.name)), 'detach-only: no page-record delete');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: app-shell-only run (pages EXCLUDED) HALTS rather than orphan live genpages via a page-less sitemap', async () => {
  const spec = makeSpec(); spec.schemaVersion = 2; // page-less spec, no page subareas
  const appUnique = appUniqueName(spec);
  const appDir = stagePages([]);
  try {
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/></Group></Area></SiteMap>`; // live app HAS a genpage
    const mk = () => mockSdk({ artifactsExist: true, existingSitemap: PRIOR_SITEMAP, selfAppUnique: appUnique, liveSitemapXml: sm });
    // pages phase EXCLUDED — the removal gate cannot run; the app-shell guard must fail-closed.
    await assert.rejects(
      runSdkBuild(spec, { sdk: mk().sdk, apply: true, env: 'https://x', appDir, phases: ['solution', 'data-model', 'app-shell'] }),
      (e) => e && e.phase === 'app-shell' && e.code === 'pages-removed',
      'a page-less app-shell-only rewrite over an app with live genpages must HALT without --allow-destructive',
    );
    // With --allow-destructive it proceeds (detaches by writing the page-less sitemap).
    const { sdk, calls } = await mk();
    await runSdkBuild(spec, { sdk, apply: true, allowDestructive: true, env: 'https://x', appDir, phases: ['solution', 'data-model', 'app-shell'] });
    assert.ok(find(calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'with --allow-destructive the page-less sitemap is written (detach)');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a page shared across TWO app sitemaps HALTS pages-shared-across-apps — --allow-destructive does NOT bypass', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    // THIS app reuses GP_O; contoso_secondapp's sitemap ALSO references GP_O → shared → HALT (never auto-modify).
    const mk = () => mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: sitemapWithO }] });
    const cli = () => ({ enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) });
    await assert.rejects(
      runSdkBuild(spec, { sdk: mk().sdk, apply: true, env: 'https://x', appDir, genpageCli: cli(), phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-shared-across-apps'
    );
    // The shared HALT has no escape by design — --allow-destructive must NOT authorize cross-app mutation.
    await assert.rejects(
      runSdkBuild(spec, { sdk: mk().sdk, apply: true, allowDestructive: true, env: 'https://x', appDir, genpageCli: cli(), phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.code === 'pages-shared-across-apps'
    );
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The halt says what to run: `genpage.js remove-from-app` takes the page out of the OTHER app's navigation and publishes that app, so the page is no longer shared. The scan already holds each app's id (the rows it lists the
// apps from), so the command is ready to run — against the environment the build runs in; an app whose id is not one the command takes is named by its unique name in the id's place. Changing another app is not the
// build's to do, so the text says to ask first.
const OTHER_APP_ID = 'a1111111-1111-4111-8111-111111111111';
const detachCommand = (env, appId, pageId) => `node scripts/genpage.js remove-from-app --env ${env} --app-id ${appId} --page-id ${pageId}`;
test('pages: the shared-across-apps halt prints the command that takes the page out of EACH other app that holds it — the id from the scan, the environment from the build — and still offers to give this app its own page', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    const empty = '<SiteMap><Area><Group/></Area></SiteMap>';
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [
      { uniquename: 'contoso_secondapp', appmoduleid: OTHER_APP_ID, sitemapxml: sitemapWithO },
      // Holds the page in its SAVED navigation only, and its id in this fixture is not a GUID (`app-3`): the command names the app instead of printing an id it would refuse.
      { uniquename: 'contoso_thirdapp', sitemapxml: empty, savedSitemapXml: sitemapWithO },
    ] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://contoso.crm.dynamics.com', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => {
        assert.strictEqual(e.code, 'pages-shared-across-apps');
        assert.match(e.message, new RegExp(`${GP_O} \\(also in contoso_secondapp, contoso_thirdapp \\[saved, not published\\]\\)`), 'what was said before is still said');
        assert.match(e.message, /Detach it from the other app — ask the user first, since this changes another app: /);
        assert.ok(e.message.includes(detachCommand('https://contoso.crm.dynamics.com', OTHER_APP_ID, GP_O)), e.message);
        assert.ok(e.message.includes(detachCommand('https://contoso.crm.dynamics.com', '<id of app contoso_thirdapp>', GP_O)), e.message);
        assert.ok(e.message.endsWith(" (each takes the page out of that app's navigation and publishes that app, which publishes everything that app has saved; the page itself stays) — or detach it in Maker, or give this app its own page."), e.message);
        return true;
      });
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The shared-page scan is a snapshot: another maker can take a page into another app's navigation while the build runs. So the build scans
// again right before the first page is written in place, and once more after the last. A page that became shared while a navigation target
// was being created halts the build there, before any page is updated in place.
const overviewToDetailSpec = () => {
  const spec = overviewSpec();
  spec.pages[0].navigatesTo = [{ targetKey: 'detail' }];
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  return spec;
};
const NAV_TO_DETAIL = 'export function go(){ Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_detail" }); }\nexport default function P(){ return null; }';

test('pages: a page another app takes in while a navigation target is created HALTS before any page it began with is updated in place', async () => {
  const spec = overviewToDetailSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages, { 'o.tsx': NAV_TO_DETAIL });
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    const other = { uniquename: 'contoso_secondapp', sitemapxml: '<SiteMap><Area><Group/></Area></SiteMap>' };
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [other] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }),
      upload: async (o) => {
        uploads.push([o.name, o.pageId]);
        // While Detail is created, another maker saves Overview into contoso_secondapp's navigation.
        if (!o.pageId) other.savedSitemapXml = sitemapWithO;
        return { pageId: o.pageId || GP_D };
      } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => {
        assert.strictEqual(e.phase, 'pages');
        assert.strictEqual(e.code, 'pages-shared-across-apps');
        assert.match(e.message, /^generative page\(s\) became shared across apps while this build ran: /, 'raised ahead of the page step, so the runner does not wrap it');
        assert.match(e.message, new RegExp(`${GP_O} \\(also in contoso_secondapp \\[saved, not published\\]\\)`));
        assert.match(e.message, /no page this build began with has been updated in place/);
        assert.ok(e.message.includes(`${detachCommand('https://x', '<id of app contoso_secondapp>', GP_O)} (each takes the page out`), 'the command that detaches it is printed here too');
        assert.match(e.message, /— or detach it in Maker, or give this app its own page\.$/);
        assert.strictEqual(require('../../../../../plugins/model-apps/scripts/build-model-app.js').isTransientHalt(e), false, 'another app still holds the page, so a re-run of the halt would only halt again');
        // Marked outright, not left to the text: the message quotes other apps' names, and no transient pattern may ever make the build re-run it.
        assert.strictEqual(e.transient, false, 'the halt carries transient: false itself');
        return true;
      });
    assert.deepStrictEqual(uploads, [['Detail', undefined]], 'Detail was created; Overview was never written in place');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// What lands while the pages upload cannot be refused: the page is written by then, and no write can be made conditional on another app's
// navigation. So the scan after the last upload REPORTS it, naming the page and the app that now shows the new content.
test('pages: a page another app takes in while the pages upload is REPORTED after the uploads, naming the page and the app', async () => {
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }] }), 'utf8').toString('base64');
    const both = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/><SubArea GenPageId="${GP_D}" Title="Detail"/></Group></Area></SiteMap>`;
    const other = { uniquename: 'contoso_secondapp', sitemapxml: '<SiteMap><Area><Group/></Area></SiteMap>' };
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: both, otherApps: [other] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Detail' }] }),
      upload: async (o) => {
        uploads.push([o.name, o.pageId]);
        // While Overview uploads, another maker saves Detail into contoso_secondapp's navigation: Detail is next, past the last check before a write.
        if (o.pageId === GP_O) other.savedSitemapXml = `<SiteMap><Area><Group><SubArea GenPageId="${GP_D}" Title="Detail"/></Group></Area></SiteMap>`;
        return { pageId: o.pageId };
      } };
    const warnings = [];
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], warn: (m) => warnings.push(String(m)) });
    assert.deepStrictEqual(uploads, [['Overview', GP_O], ['Detail', GP_D]], 'both pages were written in place');
    const reported = warnings.filter((w) => /was taken into another app's navigation while this build was updating it/.test(w));
    assert.strictEqual(reported.length, 1, `one report: ${JSON.stringify(warnings)}`);
    assert.match(reported[0], new RegExp(`^generative page "Detail" ${GP_D} \\(also in contoso_secondapp \\[saved, not published\\]\\) was taken into another app's navigation`));
    assert.match(reported[0], /so its new content will show there once that app is published\./, 'an app that only SAVED the page shows it once published');
    assert.ok(reported[0].includes(`Detach it from the other app — ask the user first, since this changes another app: ${detachCommand('https://x', '<id of app contoso_secondapp>', GP_D)} (each takes the page out`), reported[0]);
    assert.ok(reported[0].endsWith('or detach it in Maker, or give this app its own page.'), reported[0]);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The pages are written by the time of the last scan, so a scan that fails there is reported rather than halting the build.
test('pages: a failed scan after the uploads is REPORTED, and the build completes', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    const options = { pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: '<SiteMap/>' }] };
    const { sdk } = mockSdk(options);
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }),
      upload: async (o) => { options.failAppList = true; return { pageId: o.pageId }; } };
    const warnings = [];
    const result = await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], warn: (m) => warnings.push(String(m)) });
    assert.ok(result, 'the build completes');
    const said = warnings.filter((w) => /^could not check again, once they were written, that the 1 page\(s\) this build updated in place are not shared with another app: /.test(w));
    assert.strictEqual(said.length, 1, JSON.stringify(warnings));
    assert.doesNotMatch(said[0], /refusing to UPDATE|Re-run to retry|then rebuild/, 'the pages are written: no halt advice in the report');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

const pagesSitemap = (...ids) => `<SiteMap><Area><Group>${ids.map((id) => `<SubArea GenPageId="${id}" Title="x"/>`).join('')}</Group></Area></SiteMap>`;
const pagesManifest = (pages) => Buffer.from(JSON.stringify({ schemaVersion: 1, pages }), 'utf8').toString('base64');
const NO_PAGES_SITEMAP = '<SiteMap><Area><Group/></Area></SiteMap>';
const NAV_TO_OVERVIEW = 'export function back(){ Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_overview" }); }\nexport default function P(){ return null; }';
const backLinkSpec = () => {
  const spec = overviewToDetailSpec();
  spec.pages[1].navigatesTo = [{ targetKey: 'overview' }];
  return spec;
};

// The check right before the first in-place write is taken there, inside the loop: a page the loop CREATES before it (a new page first in the
// spec) leaves the window open until then, and a page another app takes in during that create halts the build before it is written.
test('pages: a page another app takes in while the loop creates an earlier page HALTS before it is written in place', async () => {
  const spec = overviewSpec();
  spec.pages.unshift({ key: 'intro', name: 'Intro', source: { kind: 'tsx', codeFile: 'i.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'intro', title: 'Intro' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O), otherApps: [other] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }),
      upload: async (o) => { uploads.push([o.name, o.pageId || null]); if (!o.pageId) other.savedSitemapXml = pagesSitemap(GP_O); return { pageId: o.pageId || GP_D }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e.code === 'pages-shared-across-apps' && /became shared across apps while this build ran/.test(e.message) && /no page this build began with has been updated in place/.test(e.message));
    assert.deepStrictEqual(uploads, [['Intro', null]], 'Intro was created; Overview was never written in place');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The check covers EVERY page the loop will write in place, not only the one it is about to write: one taken in after the first scan halts the
// build before the first of them is written.
test('pages: the check before the first in-place write covers every page the loop will write in place', async () => {
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O, GP_D), otherApps: [other] });
    const realGet = sdk.dataverse.get;
    let savedReads = 0;
    sdk.dataverse.get = async (url) => {
      const r = await realGet(url);
      // Once the first scan has read the saved layer, another maker saves Detail — the SECOND page written — into contoso_secondapp's navigation.
      if (url.startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') && (savedReads += 1) === 1) other.savedSitemapXml = pagesSitemap(GP_D);
      return r;
    };
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Detail' }] }),
      upload: async (o) => { uploads.push([o.name, o.pageId]); return { pageId: o.pageId }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e.code === 'pages-shared-across-apps' && e.message.includes(GP_D) && /while this build ran/.test(e.message));
    assert.deepStrictEqual(uploads, [], 'nothing was written in place, Overview included');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The check is taken once, before the first in-place write — not before every page: a build that updates three pages in place scans three
// times in all (the first scan, that check, and the last).
test('pages: a build that updates three pages in place takes the shared-page scan three times, not once per page', async () => {
  const GP_X = '2d7b3e4f-5a6c-4d8e-8f9a-0b1c2d3e4f5a';
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } }, { key: 'extra', name: 'Extra', source: { kind: 'tsx', codeFile: 'x.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' }, { page: 'extra', title: 'Extra' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const { sdk, calls } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }, { key: 'extra', name: 'Extra', pageId: GP_X }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O, GP_D, GP_X), otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP }] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D, GP_X], pages: [] }), upload: async (o) => { uploads.push(o.pageId); return { pageId: o.pageId }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.deepStrictEqual(uploads, [GP_O, GP_D, GP_X]);
    assert.strictEqual(scanReads(calls).filter((u) => u === APPS_LIST_URL).length, 3, 'the first scan, the check before the first in-place write, and the last scan');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The check is taken ahead of the page's step, so a scan that fails there halts as the first scan's does — recoverable, in its own words —
// rather than wrapped as a failed step.
test('pages: a scan that fails at the check before the first in-place write halts as the first scan does: recoverable, unwrapped', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const options = { pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O), otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP }] };
    const { sdk } = mockSdk(options);
    const realGet = sdk.dataverse.get;
    let savedReads = 0;
    // The app list fails from the second scan on: the first scan passes, the check before the first in-place write cannot read.
    sdk.dataverse.get = async (url) => { const r = await realGet(url); if (url.startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') && (savedReads += 1) === 1) options.failAppList = true; return r; };
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [] }), upload: async (o) => { uploads.push(o.pageId); return { pageId: o.pageId }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => {
        assert.strictEqual(e.code, 'pages-shared-check-failed');
        assert.strictEqual(e.recoverable, true);
        assert.match(e.message, /^could not scan the environment for pages shared across apps/);
        return true;
      });
    assert.deepStrictEqual(uploads, [], 'nothing was written');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A page this run created, first in the spec, is written again (its link resolved) before the loop reaches the first page the build began
// with — where the check halts. So the halt says no page the build BEGAN WITH was updated in place, which stays true.
test('pages: a halt after the loop wrote again a page this run created says no page the build began with was updated in place', async () => {
  const spec = backLinkSpec();
  spec.pages.reverse(); // Detail (created this run, links back to Overview) first
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages, { 'o.tsx': NAV_TO_DETAIL, 'd.tsx': NAV_TO_OVERVIEW });
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O), otherApps: [other] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }),
      upload: async (o) => { uploads.push([o.name, o.pageId || null]); if (!o.pageId) other.savedSitemapXml = pagesSitemap(GP_O); return { pageId: o.pageId || GP_D }; } };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e.code === 'pages-shared-across-apps' && /no page this build began with has been updated in place/.test(e.message));
    assert.deepStrictEqual(uploads, [['Detail', null], ['Detail', GP_D]], 'Detail, which this run created, was written again; Overview was not written');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A page this run created was not there to share when the build began, so neither later scan covers it: a fresh app whose pages link both
// ways (each a navigation target the build creates first, then writes again with the other's id) makes no scan at all, and an unrelated
// app whose navigation cannot be read does not stop it.
test('pages: a fresh app whose pages link both ways makes no shared-page scan, even beside an app whose navigation cannot be read', async () => {
  const spec = backLinkSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages, { 'o.tsx': NAV_TO_DETAIL, 'd.tsx': NAV_TO_OVERVIEW });
  try {
    const { sdk, calls } = mockSdk({ selfAppUnique: appUnique, otherApps: [{ uniquename: 'contoso_fine', sitemapxml: NO_PAGES_SITEMAP }, { uniquename: 'contoso_broken', sitemapxml: '<SiteMap><Area' }] });
    const uploads = [];
    const fresh = [GP_O, GP_D];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [], pages: [] }),
      upload: async (o) => { uploads.push([o.name, o.pageId || null]); return { pageId: o.pageId || fresh.shift() }; } };
    const warnings = [];
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], warn: (m) => warnings.push(String(m)) });
    assert.ok(uploads.some(([, id]) => id !== null), `a page this run created is written again with its link resolved: ${JSON.stringify(uploads)}`);
    assert.deepStrictEqual(scanReads(calls), [], 'no shared-page scan');
    assert.ok(find(calls, 'updateElement').some((c) => c.args[2] === '/siteMap'), 'the sitemap is written');
    assert.deepStrictEqual(warnings.filter((w) => /another app/.test(w)), []);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A non-navigation page created in step 2 is never written again in place, so another app taking it in at once halts nothing.
test('pages: a navigation target created in step 2 and taken in by another app at once does not halt the build', async () => {
  const spec = overviewToDetailSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages, { 'o.tsx': NAV_TO_DETAIL });
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O), otherApps: [other] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }),
      upload: async (o) => { uploads.push([o.name, o.pageId || null]); if (!o.pageId) other.savedSitemapXml = pagesSitemap(GP_D); return { pageId: o.pageId || GP_D }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.deepStrictEqual(uploads, [['Detail', null], ['Overview', GP_O]]);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// A changed-only run writes only its selected pages, so the checks cover only those: an unselected page another app takes in after the
// first scan halts nothing.
test('pages: in a changed-only run, a page it does not write that another app takes in does not halt it', async () => {
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O, GP_D), otherApps: [other] });
    const realGet = sdk.dataverse.get;
    let savedReads = 0;
    sdk.dataverse.get = async (url) => {
      const r = await realGet(url);
      // Once the first scan has read the saved layer, another maker saves Detail into contoso_secondapp's navigation.
      if (url.startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()') && (savedReads += 1) === 1) other.savedSitemapXml = pagesSitemap(GP_D);
      return r;
    };
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Detail' }] }),
      upload: async (o) => { uploads.push([o.name, o.pageId]); return { pageId: o.pageId }; } };
    const warnings = [];
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], changedOnly: { selectedKeys: ['overview'], skipSitemapFinalize: true }, warn: (m) => warnings.push(String(m)) });
    assert.deepStrictEqual(uploads, [['Overview', GP_O]], 'only the selected page is written');
    assert.deepStrictEqual(warnings.filter((w) => /another app/.test(w)), [], 'Detail was not written, so there is nothing to report');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// What the loop wrote before it stopped is written, so the last scan runs when a later page's upload fails too — and the failure still
// reaches the caller as it was.
test('pages: a page another app takes in is REPORTED when a later upload then fails, and the failure stands', async () => {
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O, GP_D), otherApps: [other] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Detail' }] }),
      upload: async (o) => {
        if (o.pageId === GP_O) { other.savedSitemapXml = pagesSitemap(GP_O); return { pageId: GP_O }; } // Overview is taken in while it uploads…
        throw new Error('pac genpage upload failed: the request timed out'); // …and Detail's upload then fails.
      } };
    const warnings = [];
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], warn: (m) => warnings.push(String(m)) }),
      (e) => /the request timed out/.test(e.message), 'the upload failure is what the build reports');
    const reported = warnings.filter((w) => /was taken into another app's navigation while this build was updating it/.test(w));
    assert.strictEqual(reported.length, 1, JSON.stringify(warnings));
    assert.match(reported[0], new RegExp(`^generative page "Overview" ${GP_O} `));
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// An app that has PUBLISHED the page shows the new content at once, and the report says so.
test('pages: a page another app takes into its PUBLISHED navigation while the pages upload is reported as showing there', async () => {
  const spec = overviewSpec();
  spec.pages.push({ key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'd.tsx' } });
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'detail', title: 'Detail' });
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const other = { uniquename: 'contoso_secondapp', sitemapxml: NO_PAGES_SITEMAP };
    const { sdk } = mockSdk({ pageManifest: pagesManifest([{ key: 'overview', name: 'Overview', pageId: GP_O }, { key: 'detail', name: 'Detail', pageId: GP_D }]), manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: pagesSitemap(GP_O, GP_D), otherApps: [other] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O, GP_D], pages: [{ pageId: GP_O, name: 'Overview' }, { pageId: GP_D, name: 'Detail' }] }),
      upload: async (o) => { if (o.pageId === GP_O) other.sitemapxml = pagesSitemap(GP_D); return { pageId: o.pageId }; } }; // published, with Detail in it
    const warnings = [];
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], warn: (m) => warnings.push(String(m)) });
    const reported = warnings.filter((w) => /was taken into another app's navigation while this build was updating it/.test(w));
    assert.strictEqual(reported.length, 1, JSON.stringify(warnings));
    assert.match(reported[0], new RegExp(`^generative page "Detail" ${GP_D} \\(also in contoso_secondapp\\) was taken into another app's navigation while this build was updating it, so its new content shows there too\\.`));
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: an UNREADABLE other-app sitemap HALTS pages-shared-check-failed (fail-closed — cannot prove non-sharing)', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    // The other app's sitemap XML is truncated (fails isMalformed) → fetchSitemap ok:false → unreadable.
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: `<SiteMap><SubArea GenPageId="${GP_O}"/></SiteMap>`, pageRows: [{ uxagentprojectid: GP_O, name: 'Overview' }], otherApps: [{ uniquename: 'contoso_badapp', sitemapxml: '<SiteMap><Area' }] });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-shared-check-failed'
    );
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: an env app-list failure HALTS pages-shared-check-failed (fail-closed on the shared scan)', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    // failAppList: the UNFILTERED appmodule list (fetchAppsForPages) throws; the FILTERED read (membership) still works.
    const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: `<SiteMap><SubArea GenPageId="${GP_O}"/></SiteMap>`, pageRows: [{ uxagentprojectid: GP_O, name: 'Overview' }], failAppList: true });
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => ({ pageId: o.pageId || GP_O }) };
    await assert.rejects(
      runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
      (e) => e && e.phase === 'pages' && e.code === 'pages-shared-check-failed'
    );
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// The build reads other things through the client too; the shared-page scan's own read is the sitemap collection's.
const SAVED_URL = '/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapid,sitemapxml,componentstate,sitemapnameunique';
const savedLayerReads = (calls) => find(calls, 'dataverse.get').filter((c) => c.args[0].startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()'));

test('pages: a page shared with another app\'s SAVED (unpublished) navigation HALTS pages-shared-across-apps and names where it is saved', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    // contoso_secondapp's PUBLISHED navigation does not have the page; its maker has saved the page into the draft, and not published it.
    // The published scan alone read this as "not shared" and the build rewrote the page.
    const mk = () => mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: '<SiteMap><Area><Group/></Area></SiteMap>', savedSitemapXml: sitemapWithO }] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
    for (const allowDestructive of [false, true]) {
      const { sdk, calls } = mk();
      await assert.rejects(
        runSdkBuild(spec, { sdk, apply: true, allowDestructive, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] }),
        (e) => {
          assert.strictEqual(e.phase, 'pages');
          assert.strictEqual(e.code, 'pages-shared-across-apps');
          assert.match(e.message, new RegExp(`${GP_O} \\(also in contoso_secondapp \\[saved, not published\\]\\)`));
          return true;
        },
        `allowDestructive=${allowDestructive}: cross-app mutation has no escape`
      );
      assert.strictEqual(savedLayerReads(calls).length, 1, 'the saved layer of every other app is one read');
    }
    assert.deepStrictEqual(uploads, [], 'the shared page was never uploaded');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: another app\'s saved navigation that cannot be read HALTS pages-shared-check-failed (fail-closed — cannot prove non-sharing)', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    const empty = '<SiteMap><Area><Group/></Area></SiteMap>';
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
    const cases = {
      // The whole read fails: no app's draft is known.
      'the saved read fails': [{ savedNavigationError: true, otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: empty }] }, /could not scan the environment[\s\S]*saved \(unpublished\) navigation/],
      // The read works, but the app's own saved row did not come back: that app's draft cannot be ruled out.
      'one app\'s saved row is missing': [{ otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: empty, savedRows: [] }] }, /1 app\(s\) had an unreadable sitemap \(contoso_secondapp\)/],
      'one app\'s saved XML is cut short': [{ otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: empty, savedRows: [{ sitemapxml: '<SiteMap><Area', componentstate: 1 }] }] }, /1 app\(s\) had an unreadable sitemap \(contoso_secondapp\)/],
    };
    for (const [what, [extra, message]] of Object.entries(cases)) {
      const { sdk } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, ...extra });
      await assert.rejects(
        // The waits before the scans again of an unreadable app are not taken here (`sleep`): what is read again is pinned by the tests after the never-published ones.
        runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], sleep: async () => {} }),
        (e) => {
          assert.strictEqual(e.phase, 'pages', what);
          assert.strictEqual(e.code, 'pages-shared-check-failed', what);
          assert.match(e.message, message, what);
          return true;
        },
        what
      );
    }
    assert.deepStrictEqual(uploads, [], 'nothing was uploaded while sharing could not be ruled out');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: other apps that do not hold the page — in either layer — pass the check, with one saved-layer read per scan', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
    const other = '<SiteMap><Area><Group><SubArea GenPageId="00000000-0000-4000-8000-0000000000aa" Title="Other"/></Group></Area></SiteMap>';
    const { sdk, calls } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sitemapWithO, otherApps: [
      { uniquename: 'contoso_secondapp', sitemapxml: other },
      { uniquename: 'contoso_thirdapp', sitemapxml: other, savedSitemapXml: other },
      { uniquename: 'contoso_fourthapp', sitemapxml: other },
    ] });
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(uploads.length, 1);
    assert.strictEqual(uploads[0].pageId, GP_O, 'reused (UPDATE): nobody else holds the page');
    assert.strictEqual(savedLayerReads(calls).length, 3, 'three other apps, one saved-layer read per scan — and three scans, as the build writes a page in place');
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

test('pages: a single-app env passes the shared-page check (reads no other sitemaps) and reuses the page', async () => {
  const spec = overviewSpec();
  const appUnique = appUniqueName(spec);
  const appDir = stagePages(spec.pages);
  try {
    const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
    const sm = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}"/></Group></Area></SiteMap>`;
    const { sdk, calls } = mockSdk({ pageManifest: existing, manifestId: 'wr-manifest', selfAppUnique: appUnique, liveSitemapXml: sm }); // no otherApps
    const uploads = [];
    const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
    await runSdkBuild(spec, { sdk, apply: true, env: 'https://x', appDir, genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'] });
    assert.strictEqual(uploads.length, 1);
    assert.strictEqual(uploads[0].pageId, GP_O, 'reused (UPDATE); a single-app env has no other app to share with');
    // The cost of knowing there is no draft app: ONE small read of the list of apps that were never published, and no sitemap — saved or published — of any other app.
    // The scan is taken three times when the build writes a page in place (before any write, right before the first one, and after the last: the
    // others are the build's own guard against another maker taking a page in while it runs), so that is three such reads in all.
    assert.deepStrictEqual(scanReads(calls), [APPS_LIST_URL, APPS_LIST_URL, APPS_LIST_URL], 'one request per scan, three scans');
    assert.strictEqual(savedLayerReads(calls).length, 0);
  } finally { fs.rmSync(appDir, { recursive: true, force: true }); }
});

// An app saved in the maker and never published has no row in the published app list, so the scan read nothing of it: a page it holds was updated without a halt, and the draft
// then showed a rewritten page when its maker published it. The scan lists such apps (one request) and reads their saved sitemap from the saved-layer read.
// The shared-page scan's own reads through the client (the build makes others — entity definitions, say): the list of never-published apps, and the sitemaps' saved layer.
const scanReads = (calls) => find(calls, 'dataverse.get').map((c) => c.args[0]).filter((url) => url.startsWith('/appmodules/') || url.startsWith('/sitemaps/'));
const APPS_LIST_URL = '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,appmoduleidunique,uniquename,componentstate';
const stageUpdate = () => {
  const spec = overviewSpec();
  const sitemapWithO = `<SiteMap><Area><Group><SubArea GenPageId="${GP_O}" Title="Overview"/></Group></Area></SiteMap>`;
  const existing = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_O }] }), 'utf8').toString('base64');
  const uploads = [];
  const genpageCli = { enumerateEnv: async () => ({ ok: true, ids: [GP_O], pages: [{ pageId: GP_O, name: 'Overview' }] }), upload: async (o) => { uploads.push(o); return { pageId: o.pageId || GP_O }; } };
  return { spec, appUnique: appUniqueName(spec), appDir: stagePages(spec.pages), sitemapWithO, existing, uploads, genpageCli };
};
const runPagesUpdate = (s, sdk, extra = {}) => runSdkBuild(s.spec, { sdk, apply: true, env: 'https://x', appDir: s.appDir, genpageCli: s.genpageCli, phases: ['solution', 'data-model', 'app-shell', 'pages'], ...extra });

test('pages: a page shared with a NEVER-PUBLISHED app\'s saved navigation HALTS pages-shared-across-apps and names where it is saved', async () => {
  const s = stageUpdate();
  try {
    // The only other app has never been published: the published list has no row for it. The published scan alone read this environment as having no other app.
    for (const allowDestructive of [false, true]) {
      const { sdk, calls } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [{ uniquename: 'contoso_draftapp', appmoduleid: OTHER_APP_ID, savedSitemapXml: s.sitemapWithO }] });
      await assert.rejects(
        runPagesUpdate(s, sdk, { allowDestructive }),
        (e) => {
          assert.strictEqual(e.phase, 'pages');
          assert.strictEqual(e.code, 'pages-shared-across-apps');
          assert.match(e.message, new RegExp(`${GP_O} \\(also in contoso_draftapp \\[saved, not published\\]\\)`));
          assert.ok(e.message.includes(detachCommand('https://x', OTHER_APP_ID, GP_O)), 'the id of a never-published app comes from the list of such apps');
          return true;
        },
        `allowDestructive=${allowDestructive}: cross-app mutation has no escape`
      );
      assert.deepStrictEqual(scanReads(calls), [APPS_LIST_URL, SAVED_URL], 'the list of apps, then the one saved-layer read');
    }
    assert.deepStrictEqual(s.uploads, [], 'the shared page was never uploaded');
    // Control: the same environment whose draft app holds some other page passes, and the page is updated.
    const other = '<SiteMap><Area><Group><SubArea GenPageId="00000000-0000-4000-8000-0000000000aa" Title="Other"/></Group></Area></SiteMap>';
    const { sdk } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [{ uniquename: 'contoso_draftapp', savedSitemapXml: other }] });
    await runPagesUpdate(s, sdk);
    assert.strictEqual(s.uploads.length, 1);
    assert.strictEqual(s.uploads[0].pageId, GP_O);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('pages: the list of never-published apps that cannot be read HALTS pages-shared-check-failed, in a single-app environment too', async () => {
  const s = stageUpdate();
  try {
    const { sdk } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftAppsError: true });
    await assert.rejects(
      runPagesUpdate(s, sdk),
      (e) => {
        assert.strictEqual(e.phase, 'pages');
        assert.strictEqual(e.code, 'pages-shared-check-failed');
        assert.match(e.message, /could not scan the environment[\s\S]*could not list the apps that have never been published/);
        return true;
      }
    );
    assert.deepStrictEqual(s.uploads, [], 'nothing was uploaded while it could not be told whether a draft app holds the page');
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

// An app saved in the maker with nothing but a name has no sitemap component, and no sitemap of its name: it has no navigation and holds no page. A read that SUCCEEDS and finds no component,
// with no sitemap of the app's name in the saved layer, shows that, and one such app must not stop every page update in the environment; a read that FAILS proves nothing and still halts
// (the next test, and the unit tests of fetchAppsForPages).
test('pages: a never-published app with no sitemap component and no sitemap of its name holds no page, so the update goes ahead — for the list of apps and one saved-layer read per scan', async () => {
  const s = stageUpdate();
  try {
    // Another app's sitemap that names the page is nothing to do with it: no row carries this app's name.
    const bare = { uniquename: 'contoso_bareapp', savedRows: [], noSitemapComponent: true };
    const alone = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [bare] });
    await runPagesUpdate(s, alone.sdk);
    assert.strictEqual(s.uploads.length, 1);
    assert.strictEqual(s.uploads[0].pageId, GP_O, 'the page is updated in place');
    assert.deepStrictEqual(scanReads(alone.calls), [APPS_LIST_URL, SAVED_URL, APPS_LIST_URL, SAVED_URL, APPS_LIST_URL, SAVED_URL],
      'the saved layer is read once per scan, which is how the app is shown to have no sitemap (three scans: the build writes a page in place)');
    // Beside a draft app that does hold the page the build still halts, and names only that app.
    s.uploads.length = 0;
    const mixed = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [bare, { uniquename: 'contoso_draftapp', savedSitemapXml: s.sitemapWithO }] });
    await assert.rejects(
      runPagesUpdate(s, mixed.sdk),
      (e) => e.code === 'pages-shared-across-apps' && new RegExp(`${GP_O} \\(also in contoso_draftapp \\[saved, not published\\]\\)`).test(e.message) && !/contoso_bareapp/.test(e.message)
    );
    assert.deepStrictEqual(s.uploads, []);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

// The SDK links an app to its sitemap by the sitemap's unique name, whatever its component rows say, so an app whose layer has no sitemap component can still hold a sitemap — and
// the page in it. The scan finds it through the saved-layer read it makes anyway, and the update halts like any other shared page.
test('pages: a never-published app with no sitemap component whose sitemap is linked to it by name HALTS the update, naming the app — a sitemap of another name does not', async () => {
  const s = stageUpdate();
  try {
    const linked = { uniquename: 'contoso_linkedapp', savedSitemapXml: s.sitemapWithO, noSitemapComponent: true };
    const { sdk, calls } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [linked] });
    await assert.rejects(
      runPagesUpdate(s, sdk),
      (e) => e.phase === 'pages' && e.code === 'pages-shared-across-apps' && new RegExp(`${GP_O} \\(also in contoso_linkedapp \\[saved, not published\\]\\)`).test(e.message)
    );
    assert.deepStrictEqual(scanReads(calls), [APPS_LIST_URL, SAVED_URL], 'no request beyond the ones a draft app costs anyway');
    assert.deepStrictEqual(s.uploads, [], 'the shared page was never uploaded');
    // Control: the same sitemap under another app's name is not this app's, so the update goes ahead.
    const { sdk: other } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [{ ...linked, sitemapName: 'contoso_someoneelse' }] });
    await runPagesUpdate(s, other);
    assert.strictEqual(s.uploads.length, 1);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('pages: a never-published app whose navigation cannot be read HALTS pages-shared-check-failed and names it', async () => {
  const s = stageUpdate();
  try {
    const cases = {
      'its sitemap component read fails': { uniquename: 'contoso_draftapp', savedSitemapXml: s.sitemapWithO, componentReadFails: true },
      'its saved row did not come back': { uniquename: 'contoso_draftapp', savedRows: [] },
      'its saved XML is cut short': { uniquename: 'contoso_draftapp', savedRows: [{ sitemapxml: '<SiteMap><Area', componentstate: 1 }] },
    };
    // The scan is taken again three times before each halt (`waits`), except the cut-short XML: a stored sitemap that is malformed only changes when someone edits that app.
    const waits = { 'its sitemap component read fails': [5000, 10000, 20000], 'its saved row did not come back': [5000, 10000, 20000], 'its saved XML is cut short': [] };
    for (const [what, draft] of Object.entries(cases)) {
      const { sdk } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, draftApps: [draft] });
      const sleeps = [];
      await assert.rejects(
        runPagesUpdate(s, sdk, { sleep: async (ms) => { sleeps.push(ms); } }),
        (e) => {
          assert.strictEqual(e.code, 'pages-shared-check-failed', what);
          assert.match(e.message, /1 app\(s\) had an unreadable sitemap \(contoso_draftapp\)/, what);
          return true;
        },
        what
      );
      assert.deepStrictEqual(sleeps, waits[what], what);
    }
    assert.deepStrictEqual(s.uploads, []);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

// Another app's navigation that cannot be read for a moment — while another build or maker changes that app — halted the build, and the same build run minutes later passed.
// The scan that halts is taken again WHOLE — every app read afresh — after 5 s, 10 s and 20 s; one still unreadable halts as before, and one that is read and holds the page halts as shared.
const OTHER_PAGE_SITEMAP = '<SiteMap><Area><Group><SubArea GenPageId="00000000-0000-4000-8000-0000000000aa" Title="Other"/></Group></Area></SiteMap>';
const UNREADABLE_HALT = 'cannot verify pages are not shared across apps — 1 app(s) had an unreadable sitemap (contoso_secondapp); one of them could share a page we are about to UPDATE. Fix or remove the unreadable app(s), then rebuild.';
// What `more` has that `base` has not, by request, as a multiset; and asserts `base` has nothing `more` has not.
const extraRequests = (more, base) => {
  // The navigation's id in a new app's create is drawn anew by each run.
  const key = (c) => JSON.stringify([c.name, c.args], (name, value) => (name === 'sitemapId' ? '(drawn)' : value));
  const left = more.map(key);
  for (const k of base.map(key)) {
    const i = left.indexOf(k);
    assert.ok(i >= 0, `a request of the steady run was not sent: ${k}`);
    left.splice(i, 1);
  }
  return left.map((k) => JSON.parse(k));
};
const shortRequest = ([name, [first, o]]) => (name === 'queryRecords' ? `${first} ${(o && o.filter) || '(all)'}` : first);
// `onSleep` is what happens in the environment during each wait: another maker or build at work on another app.
const updateWithOtherApps = async (s, otherApps, { onSleep = () => {} } = {}) => {
  const sleeps = [];
  const { sdk, calls } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO, otherApps });
  let halt = null;
  try { await runPagesUpdate(s, sdk, { sleep: async (ms) => { sleeps.push(ms); onSleep(sleeps.length); } }); } catch (e) { halt = e; }
  return { calls, sleeps, halt };
};

test('pages: another app whose sitemap read fails for a moment makes the scan run again WHOLE — every app afresh — and the update goes ahead; the requests are today\'s plus one whole scan', async () => {
  const s = stageUpdate();
  try {
    const apps = (readPlan) => [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan }, { uniquename: 'contoso_thirdapp', sitemapxml: OTHER_PAGE_SITEMAP }];
    const steady = await updateWithOtherApps(s, apps([]));
    assert.strictEqual(steady.halt, null);
    assert.deepStrictEqual(steady.sleeps, [], 'nothing unreadable: no wait');
    const flaky = await updateWithOtherApps(s, apps(['fail']));
    assert.strictEqual(flaky.halt, null, `the build goes ahead: ${flaky.halt && flaky.halt.message}`);
    assert.deepStrictEqual(flaky.sleeps, [5000], 'one wait, then the scan again, which reads every app');
    assert.deepStrictEqual(s.uploads.map((u) => u.pageId), [GP_O, GP_O], 'the page is updated in place in both builds');
    // The scan again is the WHOLE scan: the two lists the apps are found in, EVERY other app's three reads (the one read before the wait too), and the saved layer.
    assert.deepStrictEqual(extraRequests(flaky.calls, steady.calls).map(shortRequest).sort(), [
      APPS_LIST_URL,
      SAVED_URL,
      'appmodule (all)',
      'appmodule uniquename eq \'contoso_secondapp\'',
      'appmodulecomponent _appmoduleidunique_value eq uv-2 and componenttype eq 62',
      'sitemap sitemapid eq sm-2',
      'appmodule uniquename eq \'contoso_thirdapp\'',
      'appmodulecomponent _appmoduleidunique_value eq uv-3 and componenttype eq 62',
      'sitemap sitemapid eq sm-3',
    ].sort());
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('pages: another app whose sitemap read fails every time makes the scan run again three times, then HALTS pages-shared-check-failed exactly as before; a malformed one is not waited for', async () => {
  const s = stageUpdate();
  try {
    const cases = {
      'every read fails': [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan: ['fail', 'fail', 'fail', 'fail', 'ok'] }, [5000, 10000, 20000]],
      'its stored sitemap is malformed': [{ uniquename: 'contoso_secondapp', sitemapxml: '<SiteMap><Area' }, []],
    };
    for (const [what, [app, waits]] of Object.entries(cases)) {
      const { sleeps, halt } = await updateWithOtherApps(s, [app]);
      assert.ok(halt, what);
      assert.deepStrictEqual({ phase: halt.phase, code: halt.code, recoverable: halt.recoverable, retry: halt.retry, message: halt.message },
        { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, retry: RETRY.NEVER, message: UNREADABLE_HALT }, what);
      assert.deepStrictEqual(sleeps, waits, what);
      if (app.readPlan) assert.deepStrictEqual(app.readPlan, ['ok'], `${what}: the first scan and three more, no more`);
    }
    assert.deepStrictEqual(s.uploads, [], 'nothing was uploaded while sharing could not be ruled out');
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('pages: another app read on a scan again that HOLDS the page halts pages-shared-across-apps — before any write, and right before the first write in place', async () => {
  const s = stageUpdate();
  try {
    // Before any write: its first read fails, and the scan again finds the page.
    const before = await updateWithOtherApps(s, [{ uniquename: 'contoso_secondapp', sitemapxml: s.sitemapWithO, readPlan: ['fail'] }]);
    assert.ok(before.halt);
    assert.strictEqual(before.halt.code, 'pages-shared-across-apps');
    assert.match(before.halt.message, new RegExp(`^generative page\\(s\\) shared across apps: ${GP_O} \\(also in contoso_secondapp\\)`));
    assert.deepStrictEqual(before.sleeps, [5000]);
    // The scan right before the first write in place: the first scan reads the app, the second cannot, and by the scan again the app holds the page.
    const during = await updateWithOtherApps(s, [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan: ['ok', (app) => { app.sitemapxml = s.sitemapWithO; }] }]);
    assert.ok(during.halt);
    assert.strictEqual(during.halt.code, 'pages-shared-across-apps');
    assert.match(during.halt.message, new RegExp(`^generative page\\(s\\) became shared across apps while this build ran: ${GP_O} \\(also in contoso_secondapp\\)`));
    assert.deepStrictEqual(during.sleeps, [5000]);
    assert.deepStrictEqual(s.uploads, [], 'the shared page was never uploaded');
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('pages: the scan right before the first write in place runs again too — the build goes ahead when the app is read, and halts exactly as before when it never is', async () => {
  const s = stageUpdate();
  try {
    const passes = await updateWithOtherApps(s, [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan: ['ok', 'fail'] }]);
    assert.strictEqual(passes.halt, null, `the build goes ahead: ${passes.halt && passes.halt.message}`);
    assert.deepStrictEqual(passes.sleeps, [5000]);
    assert.deepStrictEqual(s.uploads.map((u) => u.pageId), [GP_O]);
    s.uploads.length = 0;
    const app = { uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan: ['ok', 'fail', 'fail', 'fail', 'fail', 'ok'] };
    const halts = await updateWithOtherApps(s, [app]);
    assert.ok(halts.halt);
    assert.deepStrictEqual({ phase: halts.halt.phase, code: halts.halt.code, recoverable: halts.halt.recoverable, retry: halts.halt.retry, message: halts.halt.message },
      { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, retry: RETRY.NEVER, message: UNREADABLE_HALT });
    assert.deepStrictEqual(halts.sleeps, [5000, 10000, 20000]);
    assert.deepStrictEqual(app.readPlan, ['ok'], 'the read of each scan and three scans again, no more');
    assert.deepStrictEqual(s.uploads, []);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

// An app the scan COULD read before a wait may take the page in during it. Merging the apps read again into the answers from before the wait let the scan right before the
// first write in place pass on a stale answer for that app, and the page was written though another app now held it. The scan again reads every app, so it halts.
test('pages: another app that was readable and takes the page in DURING the wait for an unreadable one halts pages-shared-across-apps — before any write, and right before the first write in place; nothing is uploaded', async () => {
  const s = stageUpdate();
  try {
    const takesThePage = (apps) => () => { Object.assign(apps[1], { sitemapxml: s.sitemapWithO, savedSitemapXml: s.sitemapWithO }); };
    const cases = {
      'before any write': [['fail'], /^generative page\(s\) shared across apps: /],
      'right before the first write in place': [['ok', 'fail'], /^generative page\(s\) became shared across apps while this build ran: /],
    };
    for (const [what, [readPlan, words]] of Object.entries(cases)) {
      const apps = [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan }, { uniquename: 'contoso_thirdapp', sitemapxml: OTHER_PAGE_SITEMAP }];
      const out = await updateWithOtherApps(s, apps, { onSleep: takesThePage(apps) });
      assert.ok(out.halt, `${what}: the build must not go ahead`);
      assert.strictEqual(out.halt.code, 'pages-shared-across-apps', `${what}: ${out.halt.message}`);
      assert.match(out.halt.message, words, what);
      assert.match(out.halt.message, new RegExp(`${GP_O} \\(also in contoso_thirdapp\\)`), what);
      assert.deepStrictEqual(out.sleeps, [5000], what);
      assert.deepStrictEqual(s.uploads, [], `${what}: the page another app now holds is never uploaded`);
    }
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

// A scan that fails AS A WHOLE after a wait is not an answer: it is waited out like an unreadable app, and the last one halts as a failed scan (retried by its cause, as a
// first scan that fails is) — never on the answers of an older scan.
test('pages: a scan again that fails as a whole is waited out; the last one halts pages-shared-check-failed as a failed scan, and nothing is uploaded', async () => {
  const s = stageUpdate();
  try {
    const failingLists = (from) => {
      const { sdk } = mockSdk({ pageManifest: s.existing, manifestId: 'wr-manifest', selfAppUnique: s.appUnique, liveSitemapXml: s.sitemapWithO,
        otherApps: [{ uniquename: 'contoso_secondapp', sitemapxml: OTHER_PAGE_SITEMAP, readPlan: ['fail'] }] });
      const query = sdk.queryRecords;
      let lists = 0;
      sdk.queryRecords = async (entity, o) => {
        if (entity === 'appmodule' && !(o && o.filter) && ++lists >= from) throw new Error('appmodule list failed');
        return query.call(sdk, entity, o);
      };
      return { sdk };
    };
    // The lists fail from the first scan again on: three waits, and the halt of a scan that failed.
    const { sdk } = failingLists(2);
    const sleeps = [];
    let halt = null;
    try { await runPagesUpdate(s, sdk, { sleep: async (ms) => { sleeps.push(ms); } }); } catch (e) { halt = e; }
    assert.ok(halt);
    assert.strictEqual(halt.code, 'pages-shared-check-failed');
    assert.match(halt.message, /^could not scan the environment for pages shared across apps \(appmodule list failed\)/);
    assert.deepStrictEqual(sleeps, [5000, 10000, 20000]);
    assert.deepStrictEqual(s.uploads, []);
  } finally { fs.rmSync(s.appDir, { recursive: true, force: true }); }
});

test('a by-value publish failure reaches the warn channel through the whole build', async () => {
  // The unit tests pin reportPartialPush; this pins that the ENGINE is wired to it. Before the fix a
  // build in which every publish failed reported ok:true with zero warnings and zero error events —
  // proven by probe — because all nine call sites discarded the result. A wiring break would restore
  // exactly that, and no unit test can see it.
  const { sdk, calls } = mockSdk();
  sdk.publishArtifact = async (type, id) => {
    calls.push({ name: 'publishArtifact', args: [type, id] });
    return { type, id, shipped: false, publish: { kind: 'failed', error: Object.assign(new Error('PublishXml 400'), { statusCode: 400 }) } };
  };
  const warnings = [];
  const spec = makeSpec();
  const result = await runSdkBuild(spec, { sdk, apply: true, publish: true, warn: (m) => warnings.push(m) });

  assert.ok(result.ok, 'a failed publish does not fail the build — the writes committed');
  assert.ok(calls.some((c) => c.name === 'publishArtifact'), 'the publish phase actually ran');
  assert.ok(
    warnings.some((w) => /publish .* FAILED/.test(w) && /PublishXml 400/.test(w)),
    'the failure must surface with its cause; got: ' + JSON.stringify(warnings)
  );
});

test('app.newLook writes the NewLookAlwaysOn app setting, scoped to the app and solution', async () => {
  const { sdk, calls } = mockSdk();
  const saved = [];
  sdk.saveSettingValue = async (name, value, opts) => { saved.push({ name, value, opts }); };
  const spec = makeSpec();
  spec.app.newLook = true;

  const r = await runSdkBuild(spec, { sdk, apply: true });
  assert.ok(r.ok, JSON.stringify(r.errors || []));
  assert.strictEqual(saved.length, 1, 'exactly one setting write: ' + JSON.stringify(saved));
  assert.strictEqual(saved[0].name, 'NewLookAlwaysOn');
  assert.strictEqual(saved[0].value, 'true', 'the value is a STRING — Dataverse setting values are strings');
  assert.ok(saved[0].opts.appUniqueName, 'scoped to the app, not the org');
  assert.ok(saved[0].opts.solutionUniqueName, 'attributed to the solution so it travels on export/import');
  assert.strictEqual(r.created.newLook, true);
  void calls;
});

test('the new look is OPT-IN — absent or false writes nothing', async () => {
  for (const value of [undefined, false]) {
    const { sdk } = mockSdk();
    const saved = [];
    sdk.saveSettingValue = async (n, v, o) => { saved.push({ n, v, o }); };
    const spec = makeSpec();
    if (value !== undefined) spec.app.newLook = value;
    const r = await runSdkBuild(spec, { sdk, apply: true });
    assert.ok(r.ok);
    assert.deepStrictEqual(saved, [], `newLook=${value} must write no setting`);
  }
});

test('a failed new-look write does not fail the build, but is never reported as success', async () => {
  // The definition is a platform feature that rolls out by tenant; a tenant without it must still get
  // a working app on the classic shell rather than a failed build. But a silent success would be
  // worse than the failure — the caller must be able to tell the difference.
  const { sdk } = mockSdk();
  sdk.saveSettingValue = async () => { throw new Error('setting definition not found'); };
  const spec = makeSpec();
  spec.app.newLook = true;
  const warnings = [];
  const r = await runSdkBuild(spec, { sdk, apply: true, warn: (m) => warnings.push(m) });

  assert.ok(r.ok, 'the build still succeeds — the app is fully functional');
  assert.strictEqual(r.created.newLook, false, 'and the result says plainly that it was NOT applied');
  assert.ok(
    warnings.some((w) => /new look/i.test(w) && /setting definition not found/.test(w)),
    'the cause is surfaced: ' + JSON.stringify(warnings)
  );
});

// The Wave 2 header/navigation refresh. Written through the SDK's dedicated
// `setHeaderAndNavigationRefresh` rather than a raw setting write, because the encoding is a trap:
// it is a `datatype = 0` (Number) TRI-STATE where ON is '2', not '1', and writing '1' is ACCEPTED by
// the API and then silently fails to enable the feature. Delegating means the plugin cannot get that
// wrong, and these tests pin the delegation rather than re-encoding the value here.
test('app.headerNavigationRefresh delegates to the SDK API with the created app id', async () => {
  const { sdk } = mockSdk();
  const calls = [];
  sdk.setHeaderAndNavigationRefresh = async (appId, enabled) => { calls.push({ appId, enabled }); return 'created'; };
  const spec = makeSpec();
  spec.app.headerNavigationRefresh = true;

  const r = await runSdkBuild(spec, { sdk, apply: true });
  assert.ok(r.ok, JSON.stringify(r.errors || []));
  assert.strictEqual(calls.length, 1, 'exactly one call: ' + JSON.stringify(calls));
  assert.strictEqual(calls[0].enabled, true);
  assert.strictEqual(calls[0].appId, r.created.app, 'the APP MODULE id, not the unique name — the setting row is keyed by parentappmoduleid');
  assert.strictEqual(r.created.headerNavigationRefresh, true);
  assert.strictEqual(r.created.headerNavigationRefreshOutcome, 'created', 'the outcome is recorded verbatim so a caller can tell a fresh enable from a no-op re-run');
});

test('the header/navigation refresh is a DIFFERENT setting from the new look', async () => {
  // Both are per-app settings and both can be on, but they are separate settingdefinition rows and
  // enabling one must not enable the other. Conflating them would silently under-deliver whichever
  // one the author actually asked for.
  const { sdk } = mockSdk();
  const saved = [];
  const hdr = [];
  sdk.saveSettingValue = async (name, value, opts) => { saved.push({ name, value, opts }); };
  sdk.setHeaderAndNavigationRefresh = async (appId, enabled) => { hdr.push({ appId, enabled }); return 'created'; };

  // newLook alone must not touch header/nav
  const a = makeSpec(); a.app.newLook = true;
  const ra = await runSdkBuild(a, { sdk, apply: true });
  assert.ok(ra.ok);
  assert.strictEqual(saved.length, 1, 'newLook wrote its own setting');
  assert.deepStrictEqual(hdr, [], 'newLook must NOT enable the header/navigation refresh');
  assert.strictEqual(ra.created.headerNavigationRefresh, undefined);

  // header/nav alone must not touch newLook
  saved.length = 0; hdr.length = 0;
  const b = makeSpec(); b.app.headerNavigationRefresh = true;
  const rb = await runSdkBuild(b, { sdk, apply: true });
  assert.ok(rb.ok);
  assert.strictEqual(hdr.length, 1, 'header/nav was written');
  assert.deepStrictEqual(saved, [], 'the header/navigation refresh must NOT enable the new look');
  assert.strictEqual(rb.created.newLook, undefined);

  // both together: two independent writes
  saved.length = 0; hdr.length = 0;
  const c = makeSpec(); c.app.newLook = true; c.app.headerNavigationRefresh = true;
  const rc = await runSdkBuild(c, { sdk, apply: true });
  assert.ok(rc.ok);
  assert.strictEqual(saved.length, 1, 'both set: new look written');
  assert.strictEqual(hdr.length, 1, 'both set: header/nav written');
  assert.strictEqual(rc.created.newLook, true);
  assert.strictEqual(rc.created.headerNavigationRefresh, true);
});

test('the header/navigation refresh honours BOTH values — false actively disables', async () => {
  // NOT symmetry for its own sake. Verified against the real vendored bundle (offline, by capturing
  // the writes a push issues): the SDK defaults the app artifact's
  // `headerAndNavigationRefresh` to TRUE and pushing a new app writes '2' (ON) unprompted, so the
  // platform default is ON. Treating `false` as "do nothing" would silently leave the feature ON for
  // an author who explicitly asked for it off — the exact silent-disagreement class this build keeps
  // having to fix. So `false` must be an ACTIVE write of the OFF value.
  for (const value of [true, false]) {
    const { sdk } = mockSdk();
    const calls = [];
    sdk.setHeaderAndNavigationRefresh = async (a, e) => { calls.push({ a, e }); return 'updated'; };
    const spec = makeSpec();
    spec.app.headerNavigationRefresh = value;
    const r = await runSdkBuild(spec, { sdk, apply: true });
    assert.ok(r.ok);
    assert.strictEqual(calls.length, 1, `headerNavigationRefresh=${value} must issue exactly one write`);
    assert.strictEqual(calls[0].e, value, `the requested value ${value} must be passed through, not coerced`);
    assert.strictEqual(r.created.headerNavigationRefresh, value);
  }
});

test('the header/navigation refresh is only touched when the author states a preference', async () => {
  // Absent means "no opinion" — leave the platform default alone rather than fighting it.
  const { sdk } = mockSdk();
  const calls = [];
  sdk.setHeaderAndNavigationRefresh = async (a, e) => { calls.push({ a, e }); return 'created'; };
  const spec = makeSpec();
  const r = await runSdkBuild(spec, { sdk, apply: true });
  assert.ok(r.ok);
  assert.deepStrictEqual(calls, [], 'an absent headerNavigationRefresh must make no call');
  assert.strictEqual(r.created.headerNavigationRefresh, undefined);
});

test('a failed header/navigation write does not fail the build, but is never reported as success', async () => {
  // Public preview, rolls out by tenant. The SDK throws a PLAIN Error (not an SdkError subclass)
  // when the environment lacks the setting definition, so the catch here is deliberately broad.
  const { sdk } = mockSdk();
  sdk.setHeaderAndNavigationRefresh = async () => { throw new Error("App setting 'HeaderAndNavigationRefresh' is not available in this environment"); };
  const spec = makeSpec();
  spec.app.headerNavigationRefresh = true;
  const warnings = [];

  const r = await runSdkBuild(spec, { sdk, apply: true, warn: (m) => warnings.push(m) });
  assert.ok(r.ok, 'a rolling-out preview setting must not fail an otherwise-good build');
  // 'unknown', NOT false. On failure the row keeps whatever the platform defaulted it to — which for
  // a new app is ON — so reporting `false` would be as wrong as reporting success.
  assert.strictEqual(r.created.headerNavigationRefresh, 'unknown',
    'a failed write reports the truth (unknown), not the value that was asked for and not its opposite');
  assert.ok(
    warnings.some((w) => /header and navigation refresh/i.test(w) && /not available in this environment/.test(w)),
    'the real cause reaches the caller; got: ' + JSON.stringify(warnings)
  );
});

test('app.headerNavigationRefresh must be a boolean', () => {
  // A string "false" is truthy in JS and would silently turn the feature ON for an author who meant
  // to disable it — the same trap the newLook validation exists to close.
  for (const bad of ['true', 'false', 1, 0, {}, []]) {
    const spec = makeSpec();
    spec.app.headerNavigationRefresh = bad;
    const v = validateAppSpec(spec);
    assert.ok(
      (v.errors || []).some((e) => /app.headerNavigationRefresh must be a boolean/.test(e)),
      `headerNavigationRefresh=${JSON.stringify(bad)} must be rejected`
    );
  }
  for (const good of [true, false, undefined]) {
    const spec = makeSpec();
    if (good !== undefined) spec.app.headerNavigationRefresh = good;
    const v = validateAppSpec(spec);
    assert.ok(!(v.errors || []).some((e) => /headerNavigationRefresh/.test(e)), `${good} must be accepted`);
  }
});

// --- command buttons must be HANDED the record (live-measured) ----------------------------------
//
// `onclickeventjavascriptparameters` null means the function is invoked with NO arguments, so the
// near-universal handler shape `function doThing(primaryControl) { primaryControl.getAttribute(…) }`
// throws on its first property access and the button silently does nothing. Reported by a user as
// "nothing happens when I press Escalate"; the build, the deployed rows and `--verify` all looked
// perfect, because the failure is client-side only.
//
// The codes come from the platform's own maker-authored commands on a live org:
//   form (location 0)    [{"type":5}]               PrimaryControl
//   grid (location 1)    [{"type":12},{"type":24}]  SelectedControl + SelectedControlSelectedItemIds
// commandDef draws its control ids from the entropy port it is handed: here the Node host's, as a caller outside the build hands it.
const NODE_ENTROPY = { entropy: require('../../../../../plugins/model-apps/scripts/host/node/entropy.js').createNodeEntropy() };
test('a JS command defaults to receiving the primary control', () => {
  const spec = {
    webResources: [{ name: 'x.js', type: 'js', content: '//' }],
    commands: [{ entity: 'new_t', label: 'Go', library: 'x.js', function: 'Ns.go' }],
  };
  const def = commandDef('new_t', spec.commands, { 'x.js': 'wr-1' }, NODE_ENTROPY);
  const control = def.commandBars[0].groups[0].controls[0];
  assert.strictEqual(control.action.parameters, '[{"type":5,"value":null}]',
    'without this the handler is called with no arguments and the button does nothing');
});

test('flyout CHILDREN also receive the primary control', () => {
  // The children are the actual buttons a user clicks; missing parameters there is the same bug.
  const cmds = [{
    entity: 'new_t', label: 'Set status', type: 'FlyoutAnchor',
    children: [{ label: 'Closed', library: 'x.js', function: 'Ns.close' }],
  }];
  const def = commandDef('new_t', cmds, { 'x.js': 'wr-1' }, NODE_ENTROPY);
  const child = def.commandBars[0].groups[0].controls[0].children[0];
  assert.strictEqual(child.action.parameters, '[{"type":5,"value":null}]');
});

test('a grid command gets the grid shape, not the form one', () => {
  const cmds = [{ entity: 'new_t', label: 'Bulk', location: 'HomeTab', library: 'x.js', function: 'Ns.bulk' }];
  const def = commandDef('new_t', cmds, { 'x.js': 'wr-1' }, NODE_ENTROPY);
  assert.strictEqual(def.commandBars[0].groups[0].controls[0].action.parameters,
    '[{"type":12,"value":null},{"type":24,"value":null}]');
});

test('an explicit parameters value always wins, including empty', () => {
  // An author with a genuinely argument-less function must be able to say so.
  const cmds = [
    { entity: 'new_t', label: 'A', library: 'x.js', function: 'Ns.a', parameters: '[{"type":99,"value":1}]' },
    { entity: 'new_t', label: 'B', library: 'x.js', function: 'Ns.b', parameters: '' },
  ];
  const def = commandDef('new_t', cmds, { 'x.js': 'wr-1' }, NODE_ENTROPY);
  const [a, b] = def.commandBars[0].groups[0].controls;
  assert.strictEqual(a.action.parameters, '[{"type":99,"value":1}]');
  assert.strictEqual(b.action.parameters, '');
});

test('a flyout ANCHOR has no action at all', () => {
  // The anchor only opens the menu; giving it parameters would imply a handler it does not have.
  const cmds = [{
    entity: 'new_t', label: 'Menu', type: 'FlyoutAnchor',
    children: [{ label: 'One', library: 'x.js', function: 'Ns.one' }],
  }];
  const def = commandDef('new_t', cmds, { 'x.js': 'wr-1' }, NODE_ENTROPY);
  assert.strictEqual(def.commandBars[0].groups[0].controls[0].action, undefined);
});

// --- silent no-ops are now REPORTED (#575 follow-on) ---

test('an existing view REPORTS that authored filters/sort are not reapplied', async () => {
  const spec = makeSpec();
  spec.views = [{ entity: 'new_customer', name: 'Active Customers', columns: ['new_name'], filters: [{ attr: 'new_tier', op: 'eq', value: 'Gold' }] }];
  const warnings = [];
  const { sdk } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'], warn: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => /Active Customers/.test(w) && /filters\/sort are NOT reapplied/.test(w)),
    `expected an unconverged-query warning; got ${JSON.stringify(warnings)}`);
});

test('a view with NO authored filters/sort stays quiet on rebuild', async () => {
  const spec = makeSpec();
  spec.views = [{ entity: 'new_customer', name: 'Active Customers', columns: ['new_name'] }];
  const warnings = [];
  const { sdk } = mockSdk({ artifactsExist: true });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'views'], warn: (m) => warnings.push(m) });
  // viewDef folds activeOnly's implicit `statecode eq 0` into the same conditions array, so a
  // naive non-empty check here would warn on every rebuild of every view.
  assert.deepStrictEqual(warnings.filter((w) => /filters\/sort are NOT reapplied/.test(w)), []);
});

test('a failed default-form promotion WARNS instead of reporting a silent success', async () => {
  const warnings = [];
  const { sdk } = mockSdk({ artifactsExist: true });
  const realUpdate = sdk.updateRecord;
  sdk.updateRecord = async (entity, id, patch) => {
    if (entity === 'systemform' && patch && patch.isdefault === true) throw new Error('privilege check failed');
    return realUpdate(entity, id, patch);
  };
  await runSdkBuild(makeSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(m) });
  assert.ok(warnings.some((w) => /could not make form the default/.test(w) && /privilege check failed/.test(w)),
    `expected a promotion-failure warning naming the reason; got ${JSON.stringify(warnings)}`);
});

// --- #581: field placement must pack to the section's grid width ---------------------------------
//
// The reconcile path ignored `section.columns` entirely: an ADDED field became its own single-cell
// row, and a MOVED field was appended to whatever row happened to be last. So the same spec produced
// a structurally different form depending only on whether the form already existed — a 2-column
// section that `rowsFromCells` would lay out as [[a,b],[c,d]] came out as one four-cell row on a
// rebuild, a shape the create path can never emit.

test('form topology: fields ADDED to a 2-column section pack two per row, like the create path', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier', 'new_note', 'new_extra'] },
  ] }]);
  // Deployed with ONLY new_name, so the other three are adds onto an existing form.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const sec = '/tabs/0/columns/0/sections/0';
  const rows = assertRowsWrite(calls, [['new_name', 'new_tier'], ['new_note', 'new_extra']], sec + '/rows');
  assert.deepStrictEqual(rows[0].cells[0], deployed.tabs[0].columns[0].sections[0].rows[0].cells[0],
    'the existing cell is copied, not recreated');
});

test('form topology: a 1-column section never packs two cells into one row', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 1,
        rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const sec = '/tabs/0/columns/0/sections/0';
  assertRowsWrite(calls, [['new_name'], ['new_tier']], sec + '/rows');
});

// A colspan is load-bearing for packing: a full-width title in a 2-column section consumes the whole
// row, so the next field must NOT be packed beside it even though the row holds only one cell.
test('form topology: packing counts colspan, not cell count', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 2 }, 'new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ colspan: 2, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const sec = '/tabs/0/columns/0/sections/0';
  const rows = assertRowsWrite(calls, [['new_name'], ['new_tier']], sec + '/rows');
  assert.strictEqual(rows[0].cells[0].colspan, 2, 'the full-width cell remains full width');
});

// A cell that spans rows keeps its column through the rows it covers. A full-width field ADDED after it cannot sit
// in any of them, so it lands below the reservation — on a row reached through empty rows, which carry the span.
test('form topology: a full-width field added below a row-spanning cell lands under the rows it reserves', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', { name: 'new_tier', colspan: 2 }] },
  ] }]);
  // A maker made new_name span three rows; the spec has no opinion on it, so it is kept.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ rowspan: 3, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const sec = '/tabs/0/columns/0/sections/0';
  const rows = assertRowsWrite(calls, [['new_name'], [], [], ['new_tier']], sec + '/rows');
  assert.strictEqual(rows[0].cells[0].rowspan, 3, 'the existing reservation is retained');
});

// --- #581 item 2: a section the layout VACATED is reclaimed, not left as an empty twin ----------
//
// A generated section name encodes POSITION (`section_<tab>[_<column>]_<index>`), so moving a
// section between form-columns or tabs under a generated name changes its identity: the topology
// pass creates a new section and never matches the old one again. The field pass then empties it,
// and the deployed form ends up with two sections headed the same thing, one blank — stable across
// rebuilds and permanently wrong. Reported in #581 as: two sections headed "B", one empty.

const vacateSpec = () => {
  const spec = makeSpec();
  // One tab, TWO form-columns. The authored section carrying new_tier now lives in column 1; the
  // deployed form has it in column 0 under the generated name column 0 would have produced.
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', columns: [
    { width: '60%', sections: [{ label: 'A', columns: 1, fields: ['new_name'] }] },
    { width: '40%', sections: [{ label: 'B', columns: 1, fields: ['new_tier'] }] },
  ] }]);
  return spec;
};
const vacatedForm = () => ({ id: 'f1', tabs: [
  { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [
    { width: '60%', sections: [
      { id: 's0', name: 'section_0_0', label: 'A', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
      // Deployed in column 0 under the name column 0 generates; the spec now wants it in column 1,
      // where the generated name is `section_0_1_0`. Different identity -> new section created.
      { id: 's1', name: 'section_0_1', label: 'B', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_tier' } }] }] },
    ] },
    { width: '40%', sections: [] },
  ] },
], bag: { a: [], c: [] } });

test('form topology: a section emptied by a layout move is removed, not left as a blank twin', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: vacatedForm() });
  const warnings = [];
  await runSdkBuild(vacateSpec(), { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(m) });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.strictEqual(removedSections.length, 1,
    `exactly one vacated section should be reclaimed; saw ${removedSections.map((c) => c.args[2]).join(', ')}`);
  assert.ok(warnings.some((w) => /removed the now-empty section/.test(w) && /section_0_1/.test(w)),
    `the removal must be reported and name the section; got ${JSON.stringify(warnings)}`);
  assert.ok(warnings.some((w) => /section_0_1/.test(w) && /Give a section an explicit `name`/.test(w)),
    'a GENERATED name lost its identity on the move, so the report says how to keep it');
});

// The sweep must never touch a section that still holds anything, nor one the engine owns.
test('form topology: the vacated-section sweep spares populated, claimed and engine-owned sections', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier'] },
  ] }]);
  // section_more still holds new_obsolete (pruned below), section_extra is EMPTY but engine-owned
  // via a control with no fieldName, and tab_extra's section carries a sub-grid.
  const deployed = { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
      { id: 's1', name: 'section_grid_x', label: 'Related', visible: true, showLabel: true, columns: 1,
        rows: [{ cells: [{ control: { parameters: { RelationshipName: 'r' } } }] }] },
    ] }] },
  ], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [],
    'an engine-owned sub-grid section, and the section the layout claims, must both survive');
});

// `prune: false` means "leave what I did not re-declare" — the sweep honours the same opt-out the
// field prune does, so a partial layout edit cannot silently delete containers.
test('form topology: prune:false leaves a vacated section alone', async () => {
  const spec = vacateSpec();
  spec.forms[0].prune = false;
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: vacatedForm() });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [], 'prune:false must not remove containers either');
});

// The zero-cells guard, exercised where it actually decides. The PRIMARY field is never pruned, so
// an unclaimed section holding it still has a cell when the sweep runs — and deleting that section
// would take the record's title off the form. (The earlier "spares populated" test does not reach
// this guard: its surviving sections are spared by the claimed-name and engine-owned checks first,
// which mutation testing exposed.)
test('form topology: an UNCLAIMED section that still holds a cell is never removed', async () => {
  const spec = makeSpec();
  // The layout claims only section_general/new_tier. new_name is the primary, so the field prune
  // leaves it where it is — in a section the layout does not claim.
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_tier' } }] }] },
      { id: 's1', name: 'section_leftover', label: 'Leftover', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
    ] }] },
  ], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [],
    'a section still holding the primary field must survive — removing it would take the record title off the form');
});

// "Zero cells" does not establish that THIS reconcile vacated the section. A
// maker-added section that was ALREADY empty — one a form script may show/hide by name — would be
// deleted by an otherwise no-op rebuild, and the destructive preflight cannot see it because that
// compares fields and sitemap targets, not containers.
test('form topology: a pre-existing EMPTY section the layout never touched is not deleted', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'A', columns: 1, fields: ['new_name'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'A', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
      // Added by a maker, deliberately empty, never mentioned by the spec. This reconcile does not
      // vacate it — it was already like this.
      { id: 's9', name: 'maker_script_target', label: 'Maker Panel', visible: true, showLabel: true, columns: 1, rows: [] },
    ] }] },
  ], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [],
    'only a section THIS run emptied may be reclaimed; a pre-existing empty section is the maker\'s, not ours');
});

// Same rule from the other side: a section named `__proto__` must still be claimable. `sectionTargets`
// is keyed by section name, and a plain object turns that assignment into a prototype mutation rather
// than an own property — so the claimed-set lookup missed it and the sweep deleted a section the
// layout explicitly asked for.
test('form topology: a section named __proto__ is claimed like any other', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'A', columns: 1, fields: ['new_name'] },
    { name: '__proto__', label: 'Odd', columns: 1, fields: [] },
  ] }]);
  const deployed = { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'A', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
      { id: 's1', name: '__proto__', label: 'Odd', visible: true, showLabel: true, columns: 1, rows: [] },
    ] }] },
  ], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [],
    'an explicitly authored section must be claimed whatever its name');
});

// The `__proto__` claim, exercised where it actually decides. The previous test passes even with a
// plain-object `sectionTargets`, because the vacated-set check spares the section first — a test
// that passes for the wrong reason. Here the section IS vacated (its field moves out), so the ONLY
// thing standing between it and deletion is whether the claimed-set saw it.
test('form topology: a vacated section named __proto__ is still claimed, not reclaimed', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'A', columns: 1, fields: ['new_name', 'new_tier'] },
    { name: '__proto__', label: 'Odd', columns: 1, fields: [] },
  ] }]);
  // new_tier is deployed inside `__proto__` and the spec moves it to section_general, so the sweep
  // sees `__proto__` vacated AND empty. It must survive because the layout still declares it.
  const deployed = { id: 'f1', tabs: [
    { id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true, columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'A', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_name' } }] }] },
      { id: 's1', name: '__proto__', label: 'Odd', visible: true, showLabel: true, columns: 1, rows: [{ cells: [{ control: { fieldName: 'new_tier' } }] }] },
    ] }] },
  ], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const removedSections = find(calls, 'removeElement').filter((c) => /\/sections\/\d+$/.test(String(c.args[2])));
  assert.deepStrictEqual(removedSections.map((c) => c.args[2]), [],
    'a section the layout claims must never be reclaimed, whatever its name');
});
// A RESET is what an author hits after widening a field and changing their mind: the declared span
// goes from 2 back to 1. Folding an explicit 1 into "no opinion" made that unrepresentable, so the
// deployed cell kept its old width across repeated applies — live-reproduced, twice, before the fix.
// The omission control above ("a field with no authored span leaves the deployed cell alone") is what
// still protects a maker's hand-widened cell; these two only cover a span the author DECLARED.
test('form topology: an authored span RESET to 1 converges on a deployed cell that is wider', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 1, rowspan: 1 }, 'new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ colspan: 2, rowspan: 3, control: { fieldName: 'new_name' } }] },
          { cells: [{ control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patches = find(calls, 'updateElement').filter((c) => /\/cells\/\d+$/.test(String(c.args[2]))
    && c.args[3] && (c.args[3].colspan !== undefined || c.args[3].rowspan !== undefined));
  assert.strictEqual(patches.length, 1,
    `the reset must reach the deployed cell; saw ${JSON.stringify(patches.map((c) => [c.args[2], c.args[3]]))}`);
  assert.strictEqual(patches[0].args[3].colspan, 1, 'colspan must be reset to 1, not left at 2');
  assert.strictEqual(patches[0].args[3].rowspan, 1, 'rowspan must be reset to 1, not left at 3');
});

// The same reset declared through the OTHER route. `fieldOptions` has its own span normalizer, so a
// fix applied only to inline entries leaves this path still dropping the reset.
test('form topology: a span RESET declared via fieldOptions converges too', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { colspan: 1 } } }];
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ colspan: 2, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patches = find(calls, 'updateElement').filter((c) => /\/cells\/\d+$/.test(String(c.args[2]))
    && c.args[3] && c.args[3].colspan !== undefined);
  assert.strictEqual(patches.length, 1,
    `the fieldOptions reset must reach the deployed cell; saw ${JSON.stringify(patches.map((c) => [c.args[2], c.args[3]]))}`);
  assert.strictEqual(patches[0].args[3].colspan, 1, 'colspan must be reset to 1 through the fieldOptions route as well');
});

// Converged state must be a fixed point: re-applying the same spec against the now-correct form must
// issue NO span write at all, or every rebuild churns the form and its audit history.
test('form topology: a span already at the authored value is not rewritten', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 1 }, 'new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ control: { fieldName: 'new_name' } }, { control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const patches = find(calls, 'updateElement').filter((c) => c.args[3]
    && (c.args[3].colspan !== undefined || c.args[3].rowspan !== undefined));
  assert.deepStrictEqual(patches, [],
    'an absent colspan already MEANS 1, so declaring 1 must not produce a write');
});

// --- widening a field on a DEPLOYED form must re-pack its row -------------------------------
// LIVE-REPRODUCED: widening an existing field left three columns of content in a two-column row.
// The span was patched in place, but the packing that the create path applies (`rowsFromCells`)
// never re-ran, so the row kept both its original cells and the newly widened one.
test('form topology: widening a field re-packs the row it overflows', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 2 }, 'new_tier'] },
  ] }]);
  // Deployed: two colspan-1 cells sharing one row of a 2-column section — occupancy 2, exactly full.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ id: 'c1', control: { fieldName: 'new_name' } }, { id: 'c2', control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const sec = '/tabs/0/columns/0/sections/0';
  // Assert the RESULTING form, not just that some calls were made: emptying either packed row left
  // the call-shape assertions passing while the primary field was deleted, or the displaced field
  // was recreated later and lost its cell id and control state.
  // The mock keys the store by the id the BUILD resolved, not the fixture's — take it from a call.
  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  assert.ok(formCall, 'the build must have written to the form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const rows = finalForm.tabs[0].columns[0].sections[0].rows || [];
  assert.strictEqual(rows.length, 2, `the row must split in two; got ${JSON.stringify(rows)}`);

  const names = rows.map((r) => (r.cells || []).map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(names, [['new_name'], ['new_tier']],
    `the widened field keeps its row and the displaced one moves DOWN; got ${JSON.stringify(names)}`);
  assert.strictEqual(rows[0].cells[0].colspan, 2, 'the widened cell keeps its span');
  // Identity must survive: a cell recreated instead of moved loses its id and any maker-edited state.
  assert.strictEqual(rows[0].cells[0].id, 'c1', 'the widened cell is the SAME cell, not a new one');
  assert.strictEqual(rows[1].cells[0].id, 'c2', 'the displaced cell is MOVED, not recreated');

  for (const r of rows) {
    const width = (r.cells || []).reduce((n, c) => n + (c.colspan || 1), 0);
    assert.ok(width <= 2, `no row may exceed the section's 2 columns; got ${JSON.stringify(r.cells)}`);
  }

  // The new row goes immediately BELOW the widened one, and carries the SDK's real position shape:
  // it resolves `'index' in position`, so a bare number throws at the SDK boundary.
  const inserted = find(calls, 'addElement').filter((c) => String(c.args[2]) === sec + '/rows');
  assert.strictEqual(inserted.length, 1, 'exactly one row is created');
  assert.deepStrictEqual(inserted[0].args[4] && inserted[0].args[4].position, { index: 1 },
    `position must be { index: n }; got ${JSON.stringify(inserted[0].args[4])}`);

  // Converged state is a fixed point: re-applying the same spec must write nothing more.
  const before = calls.length;
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const second = calls.slice(before);
  assert.deepStrictEqual(find(second, 'addElement').filter((c) => String(c.args[2]) === sec + '/rows'), [],
    'a second apply must not create another row');
  assert.deepStrictEqual(
    find(second, 'updateElement').filter((c) => /\/rows\/\d+$/.test(String(c.args[2])) && c.args[3] && Array.isArray(c.args[3].cells)),
    [], 'a second apply must not rewrite the rows it already packed');
});

// A span change that does NOT overflow must not churn the form.
test('form topology: widening a field that still fits re-packs nothing', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 4, fields: [{ name: 'new_name', colspan: 2 }, 'new_tier'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [{ id: 'c1', control: { fieldName: 'new_name' } }, { id: 'c2', control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const sec = '/tabs/0/columns/0/sections/0';
  // 2 + 1 = 3 <= 4, so the row still fits and must be left alone.
  assert.deepStrictEqual(find(calls, 'addElement').filter((c) => String(c.args[2]) === sec + '/rows'), [],
    'no row may be created when the widened cell still fits');
  assert.deepStrictEqual(
    find(calls, 'updateElement').filter((c) => /\/rows\/\d+$/.test(String(c.args[2])) && c.args[3] && Array.isArray(c.args[3].cells)),
    [], 'no row may be rewritten when nothing overflowed');
});

// A MIDDLE row is where the insertion index actually matters: appending would drop the displaced
// field below every later row instead of immediately beneath the field it was sharing a row with.
// With a single-row section, "insert at 1" and "append" are indistinguishable — so this is the case
// that holds the packer honest.
test('form topology: widening a field in a MIDDLE row inserts directly below it, not at the end', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push(
    { schemaName: 'new_alpha', displayName: 'Alpha', type: 'Text' },
    { schemaName: 'new_beta', displayName: 'Beta', type: 'Text' },
    { schemaName: 'new_gamma', displayName: 'Gamma', type: 'Text' },
  );
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2,
      fields: ['new_name', 'new_tier', { name: 'new_alpha', colspan: 2 }, 'new_beta', 'new_gamma'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [cell('c1', 'new_name'), cell('c2', 'new_tier')] },
          { cells: [cell('c3', 'new_alpha'), cell('c4', 'new_beta')] }, // new_alpha widens here
          { cells: [cell('c5', 'new_gamma')] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const names = (finalForm.tabs[0].columns[0].sections[0].rows || [])
    .map((r) => (r.cells || []).map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(names,
    [['new_name', 'new_tier'], ['new_alpha'], ['new_beta'], ['new_gamma']],
    `the displaced field goes DIRECTLY below, keeping author order; got ${JSON.stringify(names)}`);

  const sec = '/tabs/0/columns/0/sections/0';
  const inserted = find(calls, 'addElement').filter((c) => String(c.args[2]) === sec + '/rows');
  assert.strictEqual(inserted.length, 1, 'exactly one row is created');
  assert.deepStrictEqual(inserted[0].args[4] && inserted[0].args[4].position, { index: 2 },
    `the row goes immediately below row 1; got ${JSON.stringify(inserted[0].args[4])}`);
});

// A span must be clamped against the section the field is MOVING TO, not the one it is leaving.
// Converging before the relocation cut a `colspan: 4` down to the 2-column source's width and then
// moved the narrowed cell, so the destination showed 2 and only reached 4 on a second apply.
test('form topology: a relocated field is clamped against its DESTINATION, not its source', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'sec_narrow', label: 'Narrow', columns: 2, fields: ['new_tier'] },
    { name: 'sec_wide', label: 'Wide', columns: 4, fields: [{ name: 'new_name', colspan: 4 }] },
  ] }]);
  // Deployed: new_name sits in the 2-column section beside new_tier and must move to the 4-column one.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'sec_narrow', label: 'Narrow', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ id: 'c1', control: { fieldName: 'new_name' } }, { id: 'c2', control: { fieldName: 'new_tier' } }] }] },
      { id: 's1', name: 'sec_wide', label: 'Wide', visible: true, showLabel: true, columns: 4, rows: [] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const wide = finalForm.tabs[0].columns[0].sections[1];
  const moved = (wide.rows || []).flatMap((r) => r.cells || [])
    .find((c) => c.control && c.control.fieldName === 'new_name');
  assert.ok(moved, `new_name must land in the wide section; got ${JSON.stringify(wide.rows)}`);
  assert.strictEqual(moved.colspan, 4,
    'the authored span is clamped against the 4-column DESTINATION, not the 2-column source');
  assert.strictEqual(moved.id, 'c1', 'the cell is moved, not recreated');
});

// A span the spec does NOT declare stays the maker's — but a moved cell cannot keep a span wider than
// the grid it lands in. The row used to be chosen for the compiled cell (no span: "no opinion"), the
// existing colspan-2 cell was then moved into a ONE-column section, and it overflowed that section on
// every apply (live, on two applies; verify's occupancy check failed it). The move now sizes the row
// for the cell actually moving, clamps an undeclared too-wide colspan to the destination grid, and says so.
const movedCellForm = (destColumns, destRows = []) => ({ id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
  columns: [{ width: '100%', sections: [
    { id: 's0', name: 'sec_src', label: 'Source', visible: true, showLabel: true, columns: 2,
      rows: [{ cells: [{ id: 'c1', colspan: 2, control: { fieldName: 'new_name' } }] }, { cells: [{ id: 'c2', control: { fieldName: 'new_tier' } }] }] },
    { id: 's1', name: 'sec_dest', label: 'Destination', visible: true, showLabel: true, columns: destColumns, rows: destRows },
  ] }] }], bag: { a: [], c: [] } });
const destinationOf = (form) => form.tabs[0].columns[0].sections[1];
const movedCellOf = (form) => (destinationOf(form).rows || []).flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_name');
async function buildMove(destColumns, nameEntry, destRows) {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'sec_src', label: 'Source', columns: 2, fields: ['new_tier'] },
    { name: 'sec_dest', label: 'Destination', columns: destColumns, fields: [nameEntry] },
  ] }]);
  spec.forms[0].prune = false;
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: movedCellForm(destColumns, destRows) });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(String(m)) });
  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement' || c.name === 'moveElement') && c.args[0] === 'form');
  return { sdk, calls, warnings, form: await sdk.getArtifact('form', formCall.args[1]), spec };
}

test('form topology: a moved cell whose undeclared colspan is wider than its destination is narrowed to fit, and reported', async () => {
  const { form, warnings } = await buildMove(1, 'new_name');
  const moved = movedCellOf(form);
  assert.ok(moved, `new_name lands in the destination; got ${JSON.stringify(destinationOf(form).rows)}`);
  assert.strictEqual(moved.id, 'c1', 'the cell is moved, not recreated');
  assert.strictEqual(moved.colspan, 1, 'a one-column section cannot hold a colspan-2 cell');
  for (const row of destinationOf(form).rows) {
    assert.ok((row.cells || []).reduce((n, c) => n + (Number(c.colspan) || 1), 0) <= 1, `no row overflows the grid: ${JSON.stringify(row)}`);
  }
  const note = warnings.filter((w) => /new_name/.test(w) && /spanned 2 columns/.test(w));
  assert.strictEqual(note.length, 1, `the narrowing is reported once: ${JSON.stringify(warnings)}`);
  assert.match(note[0], /1-column section 'sec_dest'.*now spans 1\. Declare its colspan/);
});

test('form topology: a moved colspan-2 cell is not squeezed into a half-full row of a 2-column section', async () => {
  // The destination's last row has one free column: enough for the compiled cell (no span), not for the
  // colspan-2 cell that is actually moving. It must take a row of its own.
  const { form, warnings } = await buildMove(2, 'new_name', [{ cells: [{ id: 'c9', control: { fieldName: 'new_other' } }] }]);
  const rows = destinationOf(form).rows.map((r) => (r.cells || []).map((c) => [c.control && c.control.fieldName, Number(c.colspan) || 1]));
  assert.deepStrictEqual(rows, [[['new_other', 1]], [['new_name', 2]]], `got ${JSON.stringify(rows)}`);
  assert.deepStrictEqual(warnings.filter((w) => /spanned/.test(w)), [], 'nothing was narrowed');
});

test('form topology: a moved cell that fits its destination keeps the span the maker gave it', async () => {
  const { form, warnings } = await buildMove(4, 'new_name');
  assert.strictEqual(movedCellOf(form).colspan, 2, 'an undeclared span is still the maker\u2019s');
  assert.deepStrictEqual(warnings.filter((w) => /spanned/.test(w)), []);
});

test('form topology: a DECLARED colspan decides a moved cell\u2019s width, without a narrowing note', async () => {
  const { form, warnings } = await buildMove(1, { name: 'new_name', colspan: 1 });
  assert.strictEqual(movedCellOf(form).colspan, 1);
  assert.deepStrictEqual(warnings.filter((w) => /spanned/.test(w)), [], 'the author chose the width');
});

test('form topology: after a narrowing move, a second apply of the same spec changes nothing', async () => {
  const first = await buildMove(1, 'new_name');
  const after = JSON.parse(JSON.stringify(first.form));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: after });
  const warnings = [];
  await runSdkBuild(first.spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(String(m)) });
  const formWrites = calls.filter((c) => ['updateElement', 'addElement', 'moveElement', 'removeElement'].includes(c.name) && c.args[0] === 'form');
  assert.deepStrictEqual(formWrites.map((c) => [c.name, c.args[2]]), [], 'the layout already matches');
  assert.deepStrictEqual(warnings.filter((w) => /spanned/.test(w)), []);
});

// --- a span CLAMPED to 1 is still an explicit claim -----------------------------------------
// The clamp branch dropped the attribute when it reduced a span to 1, on the reasoning that "1 is
// the default". That recreates exactly the omission/value ambiguity the explicit-1 fix removed one
// layer up: reconcile reads the missing value as "no opinion" and LEAVES AN EXISTING WIDE CELL
// ALONE. Live-reproduced — a deployed colspan-2 cell, re-declared as colspan 4 in a ONE-column
// section, stayed at 2 across two applies instead of shrinking to the clamped 1.
test('form topology: a clamped span is an EXPLICIT 1 and shrinks an existing wide cell', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: [{ name: 'new_name', colspan: 4 }] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 1,
        rows: [{ cells: [{ id: 'c1', colspan: 2, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const cell = (finalForm.tabs[0].columns[0].sections[0].rows || [])
    .flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_name');
  assert.ok(cell, `the field must still be on the form; got ${JSON.stringify(finalForm.tabs[0].columns[0].sections[0].rows)}`);
  assert.strictEqual(cell.colspan, 1,
    'a colspan of 4 in a 1-column section clamps to 1, and that 1 must REACH the deployed cell');
});

// --- shrinking the GRID must repack the rows it now overflows -------------------------------
// The repack fires when a CELL span changes. A section whose width shrinks overflows without any
// cell changing: three unit-width cells sit legally in a 4-column row and illegally in a 1-column
// one. Live-reproduced: occupancy 3 in width 1, on both applies.
test('form topology: shrinking a section grid repacks the rows that no longer fit', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier', 'new_code'] },
  ] }]);
  // Deployed as a 4-column section holding all three in ONE row — legal at width 4, not at width 1.
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [cell('c1', 'new_name'), cell('c2', 'new_tier'), cell('c3', 'new_code')] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const sec = finalForm.tabs[0].columns[0].sections[0];
  for (const [ri, r] of (sec.rows || []).entries()) {
    const used = (r.cells || []).reduce((n, c) => n + (c.colspan || 1), 0);
    assert.ok(used <= 1, `row ${ri} carries ${used} columns of content in a 1-column section: ${JSON.stringify(r.cells)}`);
  }
  const names = (sec.rows || []).flatMap((r) => (r.cells || []).map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(names, ['new_name', 'new_tier', 'new_code'], 'no field may be lost by the reflow');
});

// --- review follow-up: clamp against the section actually WRITTEN INTO ---------------------------
// An AUTO layout compiles a synthetic ONE-column section, but reconcile deliberately keeps the
// DEPLOYED geometry. Applying the synthetic clamp narrowed a maker-widened cell: a live 4-column
// section holding a colspan-3 cell, with `fieldOptions: { new_name: { colspan: 4 } }`, was written
// down to 1. The authored span is now carried past compilation and re-clamped against the live
// section.
test('form topology: an auto layout clamps against the LIVE section, not the synthetic one-column intent', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_name: { colspan: 4 } } }];
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [{ id: 'c1', colspan: 3, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const cell = (finalForm.tabs[0].columns[0].sections[0].rows || [])
    .flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_name');
  assert.ok(cell, `the field must still be on the form; got ${JSON.stringify(finalForm.tabs[0].columns[0].sections[0].rows)}`);
  assert.strictEqual(cell.colspan, 4,
    'the live section is 4 columns wide, so the authored 4 needs no clamp at all');
});

// The counterpart, and the one that matters most: with NO authored span, a maker-widened cell must
// be left ALONE. This is the assertion whose absence let a mutant emit colspan 1 for every
// one-column layout cell and survive the whole suite.
test('form topology: an auto rebuild does not touch a maker-widened cell it was never told about', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer' }];
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [{ id: 'c1', colspan: 3, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const cell = (finalForm.tabs[0].columns[0].sections[0].rows || [])
    .flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_name');
  assert.strictEqual(cell.colspan, 3, 'an undeclared span is no opinion — the maker keeps their 3');
  assert.strictEqual(cell.id, 'c1', 'and it is the SAME cell, not a recreated one');
  // No span write may be issued at all.
  const spanWrites = find(calls, 'updateElement').filter((c) => c.args[3]
    && (c.args[3].colspan !== undefined || c.args[3].rowspan !== undefined));
  assert.deepStrictEqual(spanWrites, [],
    `no span may be written when none was authored; saw ${JSON.stringify(spanWrites.map((c) => [c.args[2], c.args[3]]))}`);
});

// --- review follow-up: narrowing must clamp a stale WIDE cell, not just reflow rows -------------
// `rowsFromCells` can change a cell SPAN without changing field names or row membership, and the
// no-op check compared only field-name arrays — so it discarded exactly that change. A section
// narrowed to 1 kept a colspan-4 cell, and a second apply issued no corrective write.
test('form topology: narrowing a grid clamps a stale wide cell, and converges on the second apply', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [{ id: 'c1', colspan: 4, control: { fieldName: 'new_name' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const sec = finalForm.tabs[0].columns[0].sections[0];
  assert.strictEqual(sec.columns, 1, 'the grid narrows');
  const cell = (sec.rows || []).flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_name');
  assert.strictEqual(cell.colspan, 1,
    `a stale colspan 4 cannot survive in a 1-column section; got ${JSON.stringify(sec.rows)}`);
  assert.strictEqual(cell.id, 'c1', 'the cell is clamped in place, not recreated');

  // Converged state is a fixed point.
  const before = calls.length;
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const second = calls.slice(before);
  const layoutWrites = find(second, 'updateElement').filter((c) => /\/(rows|cells)\/\d+$/.test(String(c.args[2]))
    && c.args[3] && (Array.isArray(c.args[3].cells) || c.args[3].colspan !== undefined));
  assert.deepStrictEqual(layoutWrites, [],
    `a second apply must issue no corrective layout write; saw ${JSON.stringify(layoutWrites.map((c) => [c.args[2], c.args[3]]))}`);
});

// --- review follow-up: WIDENING a grid must not reflow rows the author never touched ------------
// The narrowing predicate is deliberately `<`, not `!==`. A mutant that reflowed on WIDENING too
// survived the whole suite, because nothing asserted that a widened section is left alone.
test('form topology: WIDENING a section grid leaves its existing rows untouched', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 4, fields: ['new_name', 'new_tier', 'new_code'] },
  ] }]);
  // Deployed as a 2-column section: three cells across two rows. Widening to 4 COULD densify them
  // into one row, but the author asked for a width change, not a re-layout.
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [cell('c1', 'new_name'), cell('c2', 'new_tier')] }, { cells: [cell('c3', 'new_code')] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });

  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const sec = finalForm.tabs[0].columns[0].sections[0];
  assert.strictEqual(sec.columns, 4, 'the grid widens');
  const shape = (sec.rows || []).map((r) => (r.cells || []).map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(shape, [['new_name', 'new_tier'], ['new_code']],
    `widening must not reflow rows that already fitted; got ${JSON.stringify(shape)}`);
});

// --- review follow-up: a spacer under a rowspan has positional meaning --------------------------
// Reading-order flattening destroys a vertical reservation. Live shape, narrowed 4 -> 2:
//   [A rowspan=2] [spacer, B] [C, D]   became   [A rowspan=2, spacer] [B, C] [D]
// i.e. B took the slot the spacer was holding under A. `rowsFromCells` models WIDTH only, so it
// cannot express that reservation — and the authored-rowspan restriction does not help, because
// the span belongs to the fetched MAKER form, not to the spec. Refusing is the recoverable
// outcome; silently rearranging a maker's form is not.
test('form topology: a narrowing whose carried spacer would overflow keeps the old grid', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push(
    { schemaName: 'new_code', displayName: 'Code', type: 'Text' },
    { schemaName: 'new_note', displayName: 'Note', type: 'Text' },
  );
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier', 'new_code', 'new_note'] },
  ] }]);
  // Deployed 4-wide, with a vertical reservation: the spacer sits UNDER the row-spanning cell.
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [
          { cells: [{ id: 'cA', rowspan: 2, control: { fieldName: 'new_name' } }] },
          { cells: [{ id: 'cSpacer' }, cell('cB', 'new_tier')] },
          { cells: [cell('cC', 'new_code'), cell('cD', 'new_note')] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const warnings = [];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(String(m)) });

  assert.ok(!calls.some((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form'),
    `no form write may be issued; got ${JSON.stringify(calls.filter((c) => c.args && c.args[0] === 'form').map((c) => c.name))}`);
  const finalForm = await sdk.getArtifact('form', 'form-existing');
  const sec = finalForm.tabs[0].columns[0].sections[0];
  const shape = (sec.rows || []).map((r) => (r.cells || []).map((c) => (c.control && c.control.fieldName) || '(spacer)'));
  assert.deepStrictEqual(shape,
    [['new_name'], ['(spacer)', 'new_tier'], ['new_code', 'new_note']],
    `no cell may move when the narrowing is skipped; got ${JSON.stringify(shape)}`);
  assert.strictEqual(Number(sec.columns), 4, 'the old grid is kept because row 2 needs one reserved plus two own columns');
  assert.ok(res.skipped.layout.some((m) => /narrowing it/.test(m)), `the refusal must be recorded; got ${JSON.stringify(res.skipped.layout)}`);
});

// When the rows would NOT fit the narrower grid, the width must not be written either. Writing it
// and then refusing the reflow left rows overflowing for good: the next apply saw the width already
// applied and had nothing left to do. The decision is taken before the width is written.
test('form topology: a narrowing that would overflow reservation-dependent rows keeps the old grid', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push(
    { schemaName: 'new_code', displayName: 'Code', type: 'Text' },
    { schemaName: 'new_note', displayName: 'Note', type: 'Text' },
  );
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier', 'new_code', 'new_note'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [
          { cells: [{ id: 'cA', rowspan: 2, control: { fieldName: 'new_name' } }] },
          { cells: [{ id: 'cSpacer' }, cell('cB', 'new_tier'), cell('cC', 'new_code')] }, // 3 wide
          { cells: [cell('cD', 'new_note')] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const warnings = [];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(String(m)) });

  const finalForm = await sdk.getArtifact('form', 'form-existing');
  const sec = finalForm.tabs[0].columns[0].sections[0];
  const shape = (sec.rows || []).map((r) => (r.cells || []).map((c) => (c.control && c.control.fieldName) || '(spacer)'));
  assert.deepStrictEqual(shape, [['new_name'], ['(spacer)', 'new_tier', 'new_code'], ['new_note']],
    `the maker arrangement must be preserved intact; got ${JSON.stringify(shape)}`);
  assert.strictEqual(Number(sec.columns), 4, 'the grid must NOT be narrowed underneath rows that cannot follow it');
  assert.ok(res.skipped.layout.some((m) => /keeps its 4-column grid/.test(m)),
    `the refusal must be recorded on the result, not only printed; got ${JSON.stringify(res.skipped.layout)}`);
  assert.ok(warnings.some((w) => /row-spanning cell/.test(w)), 'and reported');
  assert.ok(!calls.some((c) => c.name === 'updateElement' && c.args[0] === 'form' && c.args[3] && c.args[3].columns !== undefined),
    'no write may carry the narrower width');
});

// Over-refusal fixed: when every row span is TRAILING (stock account/contact forms put `rowspan` on
// the last cell), nothing follows the span to land in its reservation, so the section reflows
// normally — refusing it left a stock form overflowing the grid it was narrowed to.
test('form topology: a section whose only rowspan is trailing reflows normally when narrowed', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier', 'new_code'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [cell('c1', 'new_name'), cell('c2', 'new_tier')] },
          { cells: [{ id: 'c3', rowspan: 2, control: { fieldName: 'new_code' } }] }, // trailing span
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  assert.strictEqual(Number(sec.columns), 1);
  for (const [ri, r] of (sec.rows || []).entries()) {
    const used = (r.cells || []).reduce((n, c) => n + (Number(c.colspan) || 1), 0);
    assert.ok(used <= 1, `row ${ri} must fit the 1-column grid; got ${JSON.stringify(r.cells)}`);
  }
  const order = (sec.rows || []).flatMap((r) => (r.cells || []).map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(order, ['new_name', 'new_tier', 'new_code'], 'reading order survives the reflow');
  assert.deepStrictEqual(res.skipped.layout, []);
});

// A narrowing repack can need FEWER rows than the section holds: a maker form often leaves one field
// per row in a wide section, and packing by width puts two of them side by side. The rows that repack
// empties must be removed — and removed from the END, because removing by index shifts every later
// index, so a front-to-back loop would delete a row that still holds a field.
test('form topology: a narrowing repack that needs fewer rows removes the rows it emptied', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' },
    { schemaName: 'new_zeta', displayName: 'Zeta', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', 'new_tier', 'new_code', 'new_zeta'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  // Two trailing rows to remove, so the removal ORDER is observable: front-to-back would skip one.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [cell('c1', 'new_name')] }, { cells: [cell('c2', 'new_tier')] }, { cells: [cell('c3', 'new_code')] }, { cells: [cell('c4', 'new_zeta')] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const shape = sec.rows.map((r) => r.cells.map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(shape, [['new_name', 'new_tier'], ['new_code', 'new_zeta']], `got ${JSON.stringify(shape)}`);
  assert.deepStrictEqual(res.skipped.layout, []);
});

// The repack's own reservation check is a BACKSTOP: its caller decides before writing the width, on
// the same rows, so today it can only fire if those rows change between that decision and the repack.
// Simulated by adding a row-spanning cell as the width is written. The contract: the rows are left
// exactly as they are (never re-flowed into the reservation) and the refusal is recorded.
test('form topology: the repack refuses rows that gained a reservation after the width decision', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier', 'new_code'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [cell('c1', 'new_name'), cell('c2', 'new_tier')] }, { cells: [cell('c3', 'new_code')] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const realUpdate = sdk.updateElement;
  sdk.updateElement = async (t, id, pointer, patch) => {
    const out = await realUpdate(t, id, pointer, patch);
    if (t === 'form' && patch && patch.columns !== undefined && /\/sections\/\d+$/.test(String(pointer))) {
      const section = (await sdk.getArtifact('form', id)).tabs[0].columns[0].sections[0];
      section.rows[0].cells[0].rowspan = 2; // new_tier now FOLLOWS a row-spanning cell
    }
    return out;
  };
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const shape = sec.rows.map((r) => r.cells.map((c) => c.control && c.control.fieldName));
  assert.deepStrictEqual(shape, [['new_name', 'new_tier'], ['new_code']], `the rows must not be re-flowed; got ${JSON.stringify(shape)}`);
  assert.ok(res.skipped.layout.some((m) => /rows were left as they are rather than re-flowed/.test(m)),
    `the refusal must be recorded; got ${JSON.stringify(res.skipped.layout)}`);
});

// The control: without a rowspan, the same narrowing DOES reflow — so the guard is specific to the
// vertical reservation rather than a blanket refusal.
test('form topology: the rowspan guard does not block an ordinary narrowing', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 1, fields: ['new_name', 'new_tier', 'new_code'] },
  ] }]);
  const cell = (id, f) => ({ id, control: { fieldName: f } });
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [cell('c1', 'new_name'), cell('c2', 'new_tier'), cell('c3', 'new_code')] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const sec = finalForm.tabs[0].columns[0].sections[0];
  for (const [ri, r] of (sec.rows || []).entries()) {
    const used = (r.cells || []).reduce((n, c) => n + (c.colspan || 1), 0);
    assert.ok(used <= 1, `row ${ri} must fit the 1-column grid; got ${JSON.stringify(r.cells)}`);
  }
});

// --- review follow-up: the OTHER repack route ---------------------------------------------------
// The section-level guard only covers a grid CHANGE. A span change takes a different route —
// `convergeCellSpans` -> `repackRowAt` — which re-lays a single row by reading order. On a maker
// form holding `[A rowspan=2, B]`, widening `B` overflows the row and the split places `B` in the
// row `A` reserves. The whole span change is skipped rather than half-applied: leaving an
// OVERFLOWING row is worse than a form that merely does not match the spec, and `--verify` reports
// the divergence either way.
test('form topology: widening a cell beside a rowspan is skipped, not half-applied', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', { name: 'new_tier', colspan: 2 }] },
  ] }]);
  // Deployed: `[A rowspan=2, B]` in a 2-column section — widening B to 2 makes the row 1 + 2 = 3.
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [{ id: 'cA', rowspan: 2, control: { fieldName: 'new_name' } }, { id: 'cB', control: { fieldName: 'new_tier' } }] },
          { cells: [{ id: 'cSpacer' }] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const warnings = [];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: (m) => warnings.push(String(m)) });

  // NOTE: with the change skipped there is NO form write at all, so the form is read by the mock's
  // own id rather than via a call the fix is expected to suppress.
  const finalForm = await sdk.getArtifact('form', 'form-existing');
  const sec = finalForm.tabs[0].columns[0].sections[0];
  const shape = (sec.rows || []).map((r) => (r.cells || []).map((c) => [(c.control && c.control.fieldName) || '(spacer)', Number(c.colspan) || 1]));
  assert.deepStrictEqual(shape,
    [[['new_name', 1], ['new_tier', 1]], [['(spacer)', 1]]],
    `the maker arrangement must be untouched — no widened span, no split row; got ${JSON.stringify(shape)}`);
  assert.ok(warnings.some((w) => /row-spanning cell/.test(w)),
    `the skip must be reported, not silent; saw ${JSON.stringify(warnings)}`);
  // And nothing at all was written to the form — a half-applied span is the failure mode here.
  assert.ok(!calls.some((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form'),
    `no form write may be issued; got ${JSON.stringify(calls.filter((c) => c.args && c.args[0] === 'form').map((c) => c.name))}`);
});

// The control: the SAME widening with no rowspan present does apply and does repack, so the guard
// is specific to the vertical reservation rather than a blanket refusal to change spans.
test('form topology: the rowspan guard does not block an ordinary widening', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', { name: 'new_tier', colspan: 2 }] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ id: 'cA', control: { fieldName: 'new_name' } }, { id: 'cB', control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const formCall = calls.find((c) => (c.name === 'updateElement' || c.name === 'addElement') && c.args[0] === 'form');
  const finalForm = await sdk.getArtifact('form', formCall.args[1]);
  const sec = finalForm.tabs[0].columns[0].sections[0];
  const tier = (sec.rows || []).flatMap((r) => r.cells || []).find((c) => c.control && c.control.fieldName === 'new_tier');
  assert.strictEqual(Number(tier.colspan) || 1, 2, 'the authored widening must still apply');
  for (const [ri, r] of (sec.rows || []).entries()) {
    const used = (r.cells || []).reduce((n, c) => n + (Number(c.colspan) || 1), 0);
    assert.ok(used <= 2, `row ${ri} must fit the 2-column grid; got ${JSON.stringify(r.cells)}`);
  }
});

// --- review follow-up: the ADD route spans against the live section too --------------------------
// The raw authored span reached only the existing-cell route. A field ADDED under an auto layout was
// appended with the compiler's clamp — a synthetic one-column section — so it arrived narrow, and a
// SECOND apply of the unchanged spec widened it and reflowed its row. The same spec must converge in
// one apply and then be a fixed point.
test('form topology: a field ADDED under an auto layout gets its authored span in the first apply', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', fieldOptions: { new_tier: { colspan: 4 } } }];
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 4,
        rows: [{ cells: [{ id: 'c1', control: { fieldName: 'new_name' } }] }] }, // new_tier not on the form yet
    ] }] }], bag: { a: [], c: [] } };
  const first = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk: first.sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const afterFirst = await first.sdk.getArtifact('form', 'form-existing');
  const tier = afterFirst.tabs[0].columns[0].sections[0].rows.flatMap((r) => r.cells || [])
    .find((c) => c.control && c.control.fieldName === 'new_tier');
  assert.ok(tier, 'the field must have been added');
  assert.strictEqual(Number(tier.colspan) || 1, 4, 'the live section is 4 wide, so the authored 4 needs no clamp');

  const second = mockSdk({ artifactsExist: true, existingFormJson: JSON.parse(JSON.stringify(afterFirst)) });
  await runSdkBuild(spec, { sdk: second.sdk, apply: true, phases: ['solution', 'data-model', 'forms'] });
  const cellWrites = second.calls.filter((c) => (c.name === 'updateElement' || c.name === 'addElement')
    && c.args[0] === 'form' && /\/rows/.test(String(c.args[2])));
  assert.deepStrictEqual(cellWrites, [], 'an unchanged spec on its own output must issue no cell writes');
});

// A patch that INTRODUCES a rowspan is judged on the rows as they will be. The spec may only put
// `rowspan` on a section's LAST field, but the maker's form can hold that field first: widening it
// to a 2x2 cell beside a field that follows it would overflow, and the reflow would drop the
// follower into the new reservation. Checking the section BEFORE the patch saw no rowspan at all.
test('form topology: a span patch whose rowspan would displace following cells applies only its colspan', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_tier', { name: 'new_name', colspan: 2, rowspan: 2 }] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [{ cells: [{ id: 'cA', control: { fieldName: 'new_name' } }, { id: 'cB', control: { fieldName: 'new_tier' } }] }] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const shape = sec.rows.map((r) => r.cells.map((c) => [c.control && c.control.fieldName, Number(c.colspan) || 1, Number(c.rowspan) || 1]));
  // The rowspan is withheld (new_tier follows the cell); without it the section holds no reservation,
  // so the widening converges and its row re-flows normally — nothing is left overflowing.
  assert.deepStrictEqual(shape, [[['new_name', 2, 1]], [['new_tier', 1, 1]]], `got ${JSON.stringify(shape)}`);
  assert.ok(res.skipped.layout.some((m) => /rowspan on 'new_name' was not applied/.test(m)),
    `the withheld rowspan must be recorded; got ${JSON.stringify(res.skipped.layout)}`);
});

// The reservation guard is judged on the rows the patch PRODUCES. A patch that REMOVES the cell's own
// rowspan while widening it leaves nothing to reserve, so the widening and its re-flow are safe —
// judging the rows as they were would refuse a change that removes the hazard.
test('form topology: a patch that removes a rowspan while widening is judged on the rows it produces', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: [{ name: 'new_name', colspan: 2, rowspan: 1 }, 'new_tier', 'new_code'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [{ id: 'cA', rowspan: 2, control: { fieldName: 'new_name' } }, { id: 'cB', control: { fieldName: 'new_tier' } }] },
          { cells: [{ id: 'cC', control: { fieldName: 'new_code' } }] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const shape = sec.rows.map((r) => r.cells.map((c) => [c.control && c.control.fieldName, Number(c.colspan) || 1, Number(c.rowspan) || 1]));
  assert.deepStrictEqual(shape, [[['new_name', 2, 1]], [['new_tier', 1, 1]], [['new_code', 1, 1]]], `got ${JSON.stringify(shape)}`);
  assert.deepStrictEqual(res.skipped.layout, []);
});

// A rowspan RAISED on a deployed cell that other cells follow displaces them past the covered slot,
// and a full row beneath then needs more columns than its grid has — even though the patched row
// itself still fits. The validator only guarantees the rowspan field is LAST in the spec's list;
// the reconcile keeps a staying cell where the maker put it, so the deployed order can differ.
test('form topology: a rowspan raised on a cell that other cells follow is skipped even when its row fits', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' },
    { schemaName: 'new_zeta', displayName: 'Zeta', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_tier', 'new_code', 'new_zeta', { name: 'new_name', rowspan: 2 }] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [{ id: 'cA', control: { fieldName: 'new_name' } }, { id: 'cB', control: { fieldName: 'new_tier' } }] },
          { cells: [{ id: 'cC', control: { fieldName: 'new_code' } }, { id: 'cD', control: { fieldName: 'new_zeta' } }] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const shape = sec.rows.map((r) => r.cells.map((c) => [c.control && c.control.fieldName, Number(c.colspan) || 1, Number(c.rowspan) || 1]));
  assert.deepStrictEqual(shape, [[['new_name', 1, 1], ['new_tier', 1, 1]], [['new_code', 1, 1], ['new_zeta', 1, 1]]],
    `the rowspan must not be written over the cells that follow it; got ${JSON.stringify(shape)}`);
  assert.ok(res.skipped.layout.some((m) => /rowspan on 'new_name' was not applied/.test(m)),
    `the skip must be recorded; got ${JSON.stringify(res.skipped.layout)}`);
});

test('form topology: a rowspan raised on the LAST cell of a deployed section is still applied', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_tier', 'new_code', { name: 'new_name', rowspan: 2 }] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [{ id: 'cB', control: { fieldName: 'new_tier' } }, { id: 'cC', control: { fieldName: 'new_code' } }] },
          { cells: [{ id: 'cA', control: { fieldName: 'new_name' } }] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const name = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0]
    .rows.flatMap((r) => r.cells).find((c) => c.control && c.control.fieldName === 'new_name');
  assert.strictEqual(Number(name.rowspan) || 1, 2, 'nothing follows the last cell, so its rowspan is written');
  assert.deepStrictEqual(res.skipped.layout, []);
});

// A NARROWING inside a row that already overflowed is strictly an improvement, so it is written —
// but, in a reservation-dependent section, not re-flowed. Skipping it with "would overflow the row"
// described a change that made the overflow smaller.
test('form topology: narrowing a cell in an already-overflowing reserved row is applied, not re-flowed', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_code', displayName: 'Code', type: 'Text' });
  spec.forms = explicitForm([{ name: 'tab_general', label: 'General', sections: [
    { name: 'section_general', label: 'General', columns: 2, fields: ['new_name', { name: 'new_tier', colspan: 1 }, 'new_code'] },
  ] }]);
  const deployed = { id: 'f1', tabs: [{ id: 't0', name: 'tab_general', label: 'General', expanded: true, visible: true,
    columns: [{ width: '100%', sections: [
      { id: 's0', name: 'section_general', label: 'General', visible: true, showLabel: true, columns: 2,
        rows: [
          { cells: [{ id: 'cA', rowspan: 2, control: { fieldName: 'new_name' } },
            { id: 'cB', colspan: 2, control: { fieldName: 'new_tier' } },
            { id: 'cC', control: { fieldName: 'new_code' } }] }, // 4 columns of content in a 2-wide grid
          { cells: [{ id: 'cSpacer' }] },
        ] },
    ] }] }], bag: { a: [], c: [] } };
  const { sdk } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const res = await runSdkBuild(spec, { sdk, apply: true, phases: ['solution', 'data-model', 'forms'], warn: () => {} });
  const sec = (await sdk.getArtifact('form', 'form-existing')).tabs[0].columns[0].sections[0];
  const tier = sec.rows.flatMap((r) => r.cells).find((c) => c.control && c.control.fieldName === 'new_tier');
  assert.strictEqual(Number(tier.colspan) || 1, 1, 'the narrowing is applied');
  assert.deepStrictEqual(sec.rows.map((r) => r.cells.map((c) => (c.control && c.control.fieldName) || '(spacer)')),
    [['new_name', 'new_tier', 'new_code'], ['(spacer)']], 'but no cell moves — the row is not re-flowed');
  assert.ok(res.skipped.layout.some((m) => /was applied, but its row still overflows/.test(m)),
    `the remaining overflow must be recorded; got ${JSON.stringify(res.skipped.layout)}`);
});

// --- A NAMED section the spec places in another tab or form-column is MOVED there ------------------
//
// It used to be reused in place: found by name anywhere on the form, its attributes patched, its
// location left alone. The build reported success with the section still in the old tab, and verify,
// which checks placement, then failed the form.
const tabsForm = (tabs) => ({ id: 'f1', bag: { a: [], c: [] }, tabs: tabs.map(([name, label, sections], ti) => ({
  id: `t${ti}`, name, label, expanded: true, visible: true,
  columns: [{ width: '100%', sections: sections.map(([id, sname, slabel, fields]) => ({
    id, ...(sname ? { name: sname } : {}), label: slabel, visible: true, showLabel: true, columns: 1,
    rows: fields.map((fn) => ({ cells: [{ control: { fieldName: fn } }] })) })) }] })) });
const formShape = async (sdk, calls) => {
  const form = await sdk.getArtifact('form', find(calls, 'fetchArtifact').find((c) => c.args[0] === 'form').args[1]);
  return form.tabs.map((t) => [t.name, t.columns.flatMap((c) => c.sections.map((s) =>
    [s.id || 'new', s.name || null, (s.rows || []).flatMap((r) => (r.cells || []).map((x) => x.control && x.control.fieldName))]))]);
};
const sectionMoves = (calls) => find(calls, 'moveElement')
  .filter((c) => c.args[0] === 'form' && /\/sections\/\d+$/.test(String(c.args[2])))
  .map((c) => [c.args[2], c.args[3], c.args[4] && c.args[4].index]);
const sectionAdds = (calls) => find(calls, 'addElement').filter((c) => c.args[0] === 'form' && /\/sections$/.test(String(c.args[2])));
const relocateSpec = () => {
  const spec = makeSpec();
  spec.forms = explicitForm([
    { name: 'tab_one', label: 'One', sections: [{ name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] }] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_wide', label: 'Wide', columns: 1, fields: ['new_tier'] }] },
  ]);
  return spec;
};
const formsOnly = ['solution', 'data-model', 'forms'];
const inOldTab = () => tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']]]], ['tab_two', 'Two', []]]);

test('form topology: a named section the spec moves to another tab is MOVED there — the same section, fields and all', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: inOldTab() });
  const warnings = [];
  await runSdkBuild(relocateSpec(), { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/1', '/tabs/1/columns/0/sections', 0]]);
  assert.ok(warnings.some((w) => w.includes("moved section 'sec_wide' from tab 'tab_one' (form-column 1) to tab 'tab_two' (form-column 1)")),
    `a move a maker may not expect is reported; got ${JSON.stringify(warnings)}`);
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']]]],
    ['tab_two', [['s1', 'sec_wide', ['new_tier']]]],
  ], 'the section keeps its id and its field, and nothing is left behind');
  assert.strictEqual(sectionAdds(calls).length, 0, 'no empty twin is created in the new tab');
});

test('form topology: a section relocation converges — a second build moves nothing', async () => {
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: inOldTab() });
  await runSdkBuild(relocateSpec(), { sdk, apply: true, phases: formsOnly });
  const first = calls.length;
  await runSdkBuild(relocateSpec(), { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls.slice(first)), []);
  assert.strictEqual(find(calls.slice(first), 'moveElement').length, 0, 'no cell moves either');
});

test('form topology: a moved section lands after the ones its new column already matched', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[1].sections.unshift({ name: 'sec_first', label: 'First', columns: 1, fields: [] });
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']]]],
    ['tab_two', 'Two', [['s5', 'sec_first', 'First', []], ['s6', 'sec_maker', 'Added in Maker', []]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/1', '/tabs/1/columns/0/sections', 1]]);
  assert.deepStrictEqual((await formShape(sdk, calls))[1][1].map((s) => s[1]), ['sec_first', 'sec_wide', 'sec_maker'],
    'after the authored section before it, ahead of a section the author never declared');
});

// Without the guard, sec_main claimed sec_wide by its LABEL, and sec_wide's own name hit then moved it
// to tab_two — carrying sec_main's field along and leaving sec_main nowhere.
test('form topology: a label or position match never takes a section another authored section claims by name', async () => {
  const deployed = tabsForm([['tab_one', 'One', [['s1', 'sec_wide', 'Main', ['new_name', 'new_tier']]]], ['tab_two', 'Two', []]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(relocateSpec(), { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionAdds(calls).map((c) => c.args[3].name), ['sec_main'], 'sec_main gets a section of its own');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['new', 'sec_main', ['new_name']]]],
    ['tab_two', [['s1', 'sec_wide', ['new_tier']]]],
  ]);
});

// The naming hint is for a GENERATED name, which loses its identity on a move. An author may NAME a section
// `section_1_0`, and a copy of that needs no advice to give it a name — while a copy of the same name
// generated from the section's position still gets it.
test('form topology: an emptied copy is given the naming hint only when its name was generated', async () => {
  for (const [what, named] of [['named by the author', true], ['generated from its position', false]]) {
    const spec = relocateSpec();
    if (named) spec.forms[0].tabs[1].sections[0].name = 'section_1_0';
    else delete spec.forms[0].tabs[1].sections[0].name;
    const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'section_1_0', 'Wide', ['new_tier']]]],
      ['tab_two', 'Two', [['s9', 'section_1_0', 'Wide', []]]]]);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    const warnings = [];
    await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
    const removal = warnings.find((w) => /removed the now-empty section 'section_1_0'/.test(w));
    assert.ok(removal, `${what}: the emptied copy is removed; got ${JSON.stringify(warnings)}`);
    assert.strictEqual(/Give a section an explicit `name`/.test(removal), !named, `${what}: ${removal}`);
    assert.deepStrictEqual((await formShape(sdk, calls))[1], ['tab_two', [['s9', 'section_1_0', ['new_tier']]]], what);
  }
});

// A GENERATED name encodes the section's place (`section_<tab>[_<column>]_<index>`), so it is no identity to
// look for across the form: a section of that name found elsewhere — dragged there in Maker, or another
// section that now carries it after a reorder — is not moved back. As documented for a generated section,
// it is created where the layout places it, its fields follow, and the original, emptied, is removed.
test('form topology: a section with a generated name found elsewhere is recreated in place, not moved', async () => {
  const spec = makeSpec();
  spec.forms = explicitForm([
    { name: 'tab_one', label: 'One', sections: [{ name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] }, { label: 'Wide', columns: 1, fields: ['new_tier'] }] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_two', label: 'Two', columns: 1, fields: [] }] },
  ]);
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]],
    ['tab_two', 'Two', [['s9', 'sec_two', 'Two', []], ['s1', 'section_0_1', 'Wide', ['new_tier']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(sectionMoves(calls), [], 'the dragged section is not moved back');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['new', 'section_0_1', ['new_tier']]]],
    ['tab_two', [['s9', 'sec_two', []]]],
  ]);
  assert.ok(warnings.some((w) => /removed the now-empty section 'section_0_1'/.test(w) && /Give a section an explicit `name`/.test(w)), JSON.stringify(warnings));
});

// A section the build CREATES lands where the layout places it — right after the sections already matched in
// its column — not at the end. Appended, it followed every section still to come — a new section declared
// mid-column, or a generated one recreated after a drag in Maker — and the next build then had to move it.
test('form topology: a section the build creates lands where the layout places it, not at the end', async () => {
  const layout = (middle) => explicitForm([
    { name: 'tab_one', label: 'One', sections: [{ name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] }, middle, { name: 'sec_after', label: 'After', columns: 1, fields: ['new_x'] }] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_two', label: 'Two', columns: 1, fields: [] }] },
  ]);
  for (const [what, middle, dragged] of [
    ['a new named section declared mid-column', { name: 'sec_new', label: 'New', columns: 1, fields: ['new_tier'] }, false],
    ['a generated section dragged away in Maker', { label: 'Wide', columns: 1, fields: ['new_tier'] }, true],
  ]) {
    const spec = makeSpec();
    spec.forms = layout(middle);
    const two = [['s9', 'sec_two', 'Two', []]].concat(dragged ? [['s1', 'section_0_1', 'Wide', ['new_tier']]] : []);
    const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s2', 'sec_after', 'After', ['new_x']]]], ['tab_two', 'Two', two]]);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
    const name = middle.name || 'section_0_1';
    const shape = [
      ['tab_one', [['s0', 'sec_main', ['new_name']], ['new', name, ['new_tier']], ['s2', 'sec_after', ['new_x']]]],
      ['tab_two', [['s9', 'sec_two', []]]],
    ];
    assert.deepStrictEqual(await formShape(sdk, calls), shape, what);
    const first = calls.length;
    await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
    const later = calls.slice(first);
    assert.deepStrictEqual(await formShape(sdk, calls), shape, `${what}: stable`);
    assert.deepStrictEqual([find(later, 'moveElement').length, sectionAdds(later).length, find(later, 'removeElement').length], [0, 0, 0], `${what}: the next build changes nothing`);
  }
});

// --- ORDER: the layout's tabs, and each form-column's sections, deploy in the layout's order -----------
//
// The build used to leave every existing container where it was: a reordered layout deployed in the old
// order, and verify, which checked no order, passed it. Only the RELATIVE order of the containers the
// layout names is the author's — a maker's own container, or an engine host, is never moved for its own
// sake — and the fewest containers move (planOrderMoves).
const orderSpec = (tabs) => { const spec = makeSpec(); spec.forms = explicitForm(tabs); return spec; };
const tabMoves = (calls) => find(calls, 'moveElement')
  .filter((c) => c.args[0] === 'form' && /^\/tabs\/\d+$/.test(String(c.args[2])))
  .map((c) => [c.args[2], c.args[3], c.args[4] && c.args[4].index]);
const settlesIn = async (spec, sdk, calls, shape, what) => {
  const first = calls.length;
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const later = calls.slice(first);
  assert.deepStrictEqual(await formShape(sdk, calls), shape, `${what}: stable`);
  assert.deepStrictEqual([find(later, 'moveElement').length, find(later, 'addElement').filter((c) => c.args[0] === 'form').length,
    find(later, 'removeElement').length], [0, 0, 0], `${what}: the next build changes nothing`);
};

test('form topology: sections an existing form holds in another order are moved into the layout\'s order', async () => {
  const spec = orderSpec([{ name: 'tab_one', label: 'One', sections: [
    { name: 'sec_a', label: 'A', columns: 1, fields: ['new_name'] },
    { name: 'sec_b', label: 'B', columns: 1, fields: ['new_tier'] },
    { name: 'sec_c', label: 'C', columns: 1, fields: ['new_code'] }] }]);
  const deployed = tabsForm([['tab_one', 'One', [['s2', 'sec_c', 'C', ['new_code']], ['s0', 'sec_a', 'A', ['new_name']], ['s1', 'sec_b', 'B', ['new_tier']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  const shape = [['tab_one', [['s0', 'sec_a', ['new_name']], ['s1', 'sec_b', ['new_tier']], ['s2', 'sec_c', ['new_code']]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape, 'the same sections, fields and all, in the layout\'s order');
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/0', '/tabs/0/columns/0/sections', 2]], 'one move: only the section out of order');
  assert.ok(warnings.some((w) => w.includes("moved 1 section(s) in tab 'tab_one' (form-column 1) to put them in the layout's order: sec_a, sec_b, sec_c")),
    `the reorder is reported; got ${JSON.stringify(warnings)}`);
  await settlesIn(spec, sdk, calls, shape, 'sections');
});

test('form topology: tabs an existing form holds in another order are moved into the layout\'s order', async () => {
  const spec = orderSpec([
    { name: 'tab_one', label: 'One', sections: [{ name: 'sec_a', label: 'A', columns: 1, fields: ['new_name'] }] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_b', label: 'B', columns: 1, fields: ['new_tier'] }] },
    { name: 'tab_three', label: 'Three', sections: [{ name: 'sec_c', label: 'C', columns: 1, fields: ['new_code'] }] }]);
  const deployed = tabsForm([['tab_two', 'Two', [['s1', 'sec_b', 'B', ['new_tier']]]], ['tab_three', 'Three', [['s2', 'sec_c', 'C', ['new_code']]]],
    ['tab_one', 'One', [['s0', 'sec_a', 'A', ['new_name']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const warnings = [];
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  const shape = [['tab_one', [['s0', 'sec_a', ['new_name']]]], ['tab_two', [['s1', 'sec_b', ['new_tier']]]], ['tab_three', [['s2', 'sec_c', ['new_code']]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape, 'each tab keeps its sections and fields');
  assert.deepStrictEqual(tabMoves(calls), [['/tabs/2', '/tabs', 0]], 'one move: the first tab goes before the two already in order');
  assert.ok(warnings.some((w) => w.includes("moved 1 tab(s) to put the tabs in the layout's order: tab_one, tab_two, tab_three")), JSON.stringify(warnings));
  await settlesIn(spec, sdk, calls, shape, 'tabs');
});

// A tab declared mid-layout is created in its place. It used to be appended — and before that, the
// position pass handed it the tab ALREADY at its index, whose own want then found its name taken and
// created a second tab of that name.
test('form topology: a new tab declared mid-layout is created in its place, not appended or taken by position', async () => {
  const spec = orderSpec([
    { name: 'tab_one', label: 'One', sections: [{ name: 'sec_a', label: 'A', columns: 1, fields: ['new_name'] }] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_b', label: 'B', columns: 1, fields: ['new_tier'] }] },
    { name: 'tab_three', label: 'Three', sections: [{ name: 'sec_c', label: 'C', columns: 1, fields: ['new_code'] }] }]);
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_a', 'A', ['new_name']]]], ['tab_three', 'Three', [['s2', 'sec_c', 'C', ['new_code']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const shape = [['tab_one', [['s0', 'sec_a', ['new_name']]]], ['tab_two', [['new', 'sec_b', ['new_tier']]]], ['tab_three', [['s2', 'sec_c', ['new_code']]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape, 'one tab of each name, in the layout\'s order');
  const tabAdds = find(calls, 'addElement').filter((c) => c.args[0] === 'form' && c.args[2] === '/tabs');
  assert.deepStrictEqual(tabAdds.map((c) => [c.args[3].name, c.args[4]]), [['tab_two', { position: { index: 1 } }]], 'created at its index');
  assert.deepStrictEqual(tabMoves(calls), [], 'so nothing has to move');
  await settlesIn(spec, sdk, calls, shape, 'new tab');
});

test('form topology: new tab with a reserved sibling label cannot steal that sibling', async () => {
  for (const [what, authoredName, deployedName, incomingLabel, deployedLabel] of [
    ['same spelling', 'tab_reserved', 'tab_reserved', 'Reserved', 'Reserved'],
    ['case variants', 'TaB_ReSeRvEd', 'TAB_RESERVED', 'rEsErVeD', 'RESERVED'],
  ]) {
    const spec = orderSpec([
      { name: 'tab_one', label: 'One', sections: [{ name: 'sec_a', label: 'A', columns: 1, fields: ['new_name'] }] },
      { name: 'tab_new', label: incomingLabel, sections: [{ name: 'sec_new', label: 'New', columns: 1, fields: ['new_tier'] }] },
      { name: authoredName, label: deployedLabel, sections: [{ name: 'sec_reserved', label: 'Reserved', columns: 1, fields: ['new_code'] }] },
    ]);
    const deployed = tabsForm([
      ['tab_one', 'One', [['s0', 'sec_a', 'A', ['new_name']]]],
      [deployedName, deployedLabel, [['s2', 'sec_reserved', 'Reserved', ['new_code']]]],
    ]);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
    const shape = [
      ['tab_one', [['s0', 'sec_a', ['new_name']]]],
      ['tab_new', [['new', 'sec_new', ['new_tier']]]],
      [deployedName, [['s2', 'sec_reserved', ['new_code']]]],
    ];
    assert.deepStrictEqual(await formShape(sdk, calls), shape, `${what}: distinct fields and containers, in authored order`);
    const formId = find(calls, 'fetchArtifact').find((c) => c.args[0] === 'form').args[1];
    const form = await sdk.getArtifact('form', formId);
    assert.strictEqual(form.tabs.length, 3, `${what}: exactly one new tab`);
    assert.strictEqual(form.tabs[2].id, deployed.tabs[1].id, `${what}: the reserved sibling keeps its deployed id`);
    assert.strictEqual(form.tabs[0].id, deployed.tabs[0].id, `${what}: the first tab also keeps its id`);
    const tabAdds = find(calls, 'addElement').filter((c) => c.args[0] === 'form' && c.args[2] === '/tabs');
    assert.deepStrictEqual(tabAdds.map((c) => [c.args[3].name, c.args[4]]),
      [['tab_new', { position: { index: 1 } }]], `${what}: the new tab is inserted, not a replacement for the sibling`);
    assert.deepStrictEqual(tabMoves(calls), [], `${what}: insertion needs no corrective reorder`);
    const first = calls.length;
    await settlesIn(spec, sdk, calls, shape, what);
    assert.deepStrictEqual(find(calls.slice(first), 'updateElement').filter((c) => c.args[0] === 'form'), [],
      `${what}: the second apply changes no form attributes either`);
    assert.strictEqual((await sdk.getArtifact('form', formId)).tabs[2].id, deployed.tabs[1].id,
      `${what}: the same reserved sibling survives the second apply`);
  }
});

// Only the layout's own sections are ordered: a maker's section (kept by `prune: false`) and an engine host
// (the notes timeline) are not moved for their own sake.
test('form topology: ordering moves only the layout\'s sections — a maker\'s own and an engine host keep their place', async () => {
  const spec = orderSpec([{ name: 'tab_one', label: 'One', sections: [
    { name: 'sec_a', label: 'A', columns: 1, fields: ['new_name'] },
    { name: 'sec_b', label: 'B', columns: 1, fields: ['new_tier'] }] }]);
  spec.forms[0].prune = false;
  const deployed = tabsForm([['tab_one', 'One', [['s1', 'sec_b', 'B', ['new_tier']], ['m1', 'maker_x', 'Maker', ['new_code']],
    ['s0', 'sec_a', 'A', ['new_name']], ['n1', 'section_notes', 'Notes', []]]]]);
  deployed.tabs[0].columns[0].sections[3].rows = [{ cells: [{ control: { classId: '{06375649-C143-495E-A496-C962E5B4488E}' } }] }];
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const shape = [['tab_one', [['m1', 'maker_x', ['new_code']], ['s0', 'sec_a', ['new_name']], ['s1', 'sec_b', ['new_tier']], ['n1', 'section_notes', [undefined]]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape, 'sec_b follows sec_a; the maker\'s section and the timeline host keep their places around them');
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/0', '/tabs/0/columns/0/sections', 2]]);
  await settlesIn(spec, sdk, calls, shape, 'mixed column');
});

// Tab order, a named section moved across tabs, and the order in its new column, in one build.
test('form topology: tab order, a cross-tab section move and section order converge together', async () => {
  const spec = orderSpec([
    { name: 'tab_a', label: 'A', sections: [{ name: 'sec_x', label: 'X', columns: 1, fields: ['new_name'] }, { name: 'sec_z', label: 'Z', columns: 1, fields: ['new_code'] }] },
    { name: 'tab_b', label: 'B', sections: [{ name: 'sec_y', label: 'Y', columns: 1, fields: ['new_tier'] }] }]);
  const deployed = tabsForm([['tab_b', 'B', [['s1', 'sec_y', 'Y', ['new_tier']], ['s0', 'sec_x', 'X', ['new_name']]]], ['tab_a', 'A', [['s2', 'sec_z', 'Z', ['new_code']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const shape = [['tab_a', [['s0', 'sec_x', ['new_name']], ['s2', 'sec_z', ['new_code']]]], ['tab_b', [['s1', 'sec_y', ['new_tier']]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape);
  assert.deepStrictEqual(tabMoves(calls), [['/tabs/0', '/tabs', 1]]);
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/1/columns/0/sections/1', '/tabs/0/columns/0/sections', 0]], 'the section is moved in ahead of sec_z, so no reorder follows');
  await settlesIn(spec, sdk, calls, shape, 'combined');
});

// Sections matched by LABEL carry no name of their own — the field pass finds them through the recorded
// POINTER, which the reorder shifts — and the next build must match them to the same wants again rather
// than trade them back.
test('form topology: sections matched by label are reordered, keep their fields, and stay put on the next build', async () => {
  const spec = orderSpec([{ name: 'tab_one', label: 'One', sections: [
    { label: 'Alpha', columns: 1, fields: ['new_name'] },
    { label: 'Beta', columns: 1, fields: ['new_tier'] }] }]);
  const deployed = tabsForm([['tab_one', 'One', [['s1', null, 'Beta', ['new_tier']], ['s0', null, 'Alpha', ['new_name']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const shape = [['tab_one', [['s0', null, ['new_name']], ['s1', null, ['new_tier']]]]];
  assert.deepStrictEqual(await formShape(sdk, calls), shape);
  assert.deepStrictEqual(find(calls, 'moveElement').length, 1, 'one section move, and no field had to follow it');
  await settlesIn(spec, sdk, calls, shape, 'label-matched');
});

// An older build could leave two sections of one name: the real one in the old tab and an empty twin
// in the new one. The twin already in place is used, so nothing is moved on top of it.
test('form topology: a same-named section already in the target column wins over one elsewhere', async () => {
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']]]],
    ['tab_two', 'Two', [['s9', 'sec_wide', 'Wide', []]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const warnings = [];
  await runSdkBuild(relocateSpec(), { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(sectionMoves(calls), [], 'no section is moved');
  const removal = warnings.find((w) => /removed the now-empty section 'sec_wide'/.test(w));
  assert.ok(removal && !/Give a section an explicit/.test(removal), `the copy is reported without a naming hint it does not need; got ${JSON.stringify(warnings)}`);
  const shape = await formShape(sdk, calls);
  assert.deepStrictEqual(shape[1], ['tab_two', [['s9', 'sec_wide', ['new_tier']]]], 'the field is moved into the twin in place');
  // The emptied original is not the section the layout claims, so the sweep reclaims it: claims are
  // judged by where each target resolves, never by a name the two share.
  assert.deepStrictEqual(shape[0], ['tab_one', [['s0', 'sec_main', ['new_name']]]], 'and the empty copy left behind is removed');
});

// A match made by label or position keeps the deployed section's own (here: absent) name, so the
// field pass finds it through the POINTER recorded when it matched — the pointer a later move shifts.
test('form topology: a section recorded by position still receives its field after a move shifts it', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_other', displayName: 'Other', type: 'Text' });
  spec.forms = explicitForm([
    { name: 'tab_one', label: 'One', sections: [
      { name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] },
      { name: 'sec_old', label: 'Old', columns: 1, fields: ['new_other'] },
    ] },
    { name: 'tab_two', label: 'Two', sections: [{ name: 'sec_wide', label: 'Wide', columns: 1, fields: ['new_tier'] }] },
  ]);
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']], ['s2', null, 'Old', []]]],
    ['tab_two', 'Two', []]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['s2', null, ['new_other']]]],
    ['tab_two', [['s1', 'sec_wide', ['new_tier']]]],
  ]);
});// The correction is scoped to the column the section LEFT. A position-recorded section in another
// column is untouched by the move, so correcting it too would send its field somewhere else.
test('form topology: a move corrects recorded pointers only in the column it left', async () => {
  const spec = makeSpec();
  spec.entities[0].columns.push({ schemaName: 'new_other', displayName: 'Other', type: 'Text' });
  spec.forms = explicitForm([
    { name: 'tab_a', label: 'A', sections: [
      { name: 'sec_a', label: 'Main', columns: 1, fields: ['new_name'] },
      { name: 'sec_old', label: 'Old', columns: 1, fields: ['new_other'] },
    ] },
    { name: 'tab_c', label: 'C', sections: [{ name: 'sec_wide', label: 'Wide', columns: 1, fields: ['new_tier'] }] },
  ]);
  const deployed = tabsForm([['tab_a', 'A', [['s0', 'sec_a', 'Main', ['new_name']], ['s2', null, 'Old', []]]],
    ['tab_b', 'B', [['s1', 'sec_wide', 'Wide', ['new_tier']]]], ['tab_c', 'C', []]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  const shape = await formShape(sdk, calls);
  assert.deepStrictEqual(shape[0], ['tab_a', [['s0', 'sec_a', ['new_name']], ['s2', null, ['new_other']]]]);
  assert.deepStrictEqual(shape[2], ['tab_c', [['s1', 'sec_wide', ['new_tier']]]]);
});// A section the spec moves into a tab or form-column the deployed form does not have yet is still
// MOVED: the new container arrives without sections, and each of its sections goes through the same
// per-section pass. Creating the container WITH its sections made a same-named copy, the field pass
// filled the copy, and the emptied original survived the sweep under its claimed name — while verify,
// which looks only at authored containers, passed the form.
test('form topology: a named section moved into a NEW tab is moved, not duplicated', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[1] = { name: 'tab_three', label: 'Three', sections: [{ name: 'sec_wide', label: 'Wide', columns: 1, fields: ['new_tier'] }] };
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/1', '/tabs/1/columns/0/sections', 0]]);
  assert.deepStrictEqual(sectionAdds(calls).map((c) => c.args[3].name), [], 'no copy is created');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']]]],
    ['tab_three', [['s1', 'sec_wide', ['new_tier']]]],
  ]);
});

test('form topology: a named section moved into a NEW form-column is moved, not duplicated', async () => {
  const spec = makeSpec();
  spec.forms = [{ entity: 'new_customer', name: 'Customer', layout: 'explicit', tabs: [{ name: 'tab_one', label: 'One', columns: [
    { width: '60%', sections: [{ name: 'sec_main', label: 'Main', columns: 1, fields: ['new_name'] }] },
    { width: '40%', sections: [{ name: 'sec_wide', label: 'Wide', columns: 1, fields: ['new_tier'] }] },
  ] }] }];
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  // Same tab, different form-columns: different arrays, so the index needs no compensation.
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/1', '/tabs/0/columns/1/sections', 0]]);
  assert.deepStrictEqual(sectionAdds(calls).length, 0, 'no copy is created');
  const form = await sdk.getArtifact('form', find(calls, 'fetchArtifact').find((c) => c.args[0] === 'form').args[1]);
  assert.deepStrictEqual(form.tabs[0].columns.map((c) => c.sections.map((s) => s.id)), [['s0'], ['s1']]);
});

// The notes/timeline section is appended by the COMPILER, not placed by the author, and nothing
// verifies where it sits — so a timeline a maker moved to another tab stays there.
test('form topology: an engine-owned section a maker moved is left where it is', async () => {
  const spec = relocateSpec();
  spec.forms[0].notes = true;
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  deployed.tabs[1].columns[0].sections.push({ id: 's7', name: 'section_notes', label: 'Notes', visible: true, showLabel: true, columns: 1,
    rows: [{ cells: [{ control: { classId: '{06375649-C143-495E-A496-C962E5B4488E}', fieldName: null } }] }] });
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [], 'the timeline is not dragged back to the first tab');
  assert.deepStrictEqual(sectionAdds(calls).length, 0, 'nor copied there');
  assert.ok((await formShape(sdk, calls))[1][1].some((s) => s[0] === 's7'), 'it stays in the tab the maker put it in');
});

// An AUTHORED section may legally carry the name the engine gives its own host — `section_notes` is a
// natural name for a section that holds a notes field — and the name lookups took the host: the move
// dragged the timeline into the author's tab and the field pass poured the author's fields into it.
// An engine-owned host is simply not a candidate for an authored want; the want is matched or created
// like any other authored section, and the host stays exactly as it was.
// The timeline's real control class id, as the SDK projects it (no braces, its original case).
const NOTES_CONTROL = '06375649-c143-495e-a496-c962e5b4488e';
const timelineHost = (id) => ({ id, name: 'section_notes', label: 'Notes', visible: true, showLabel: true, columns: 1,
  rows: [{ cells: [{ control: { classId: NOTES_CONTROL, fieldName: null } }] }] });
test('form topology: an authored section named like the timeline host never takes the host from another tab', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[1].sections[0] = { name: 'section_notes', label: 'Notes', columns: 1, fields: ['new_tier'] };
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', []]]);
  deployed.tabs[0].columns[0].sections.push(timelineHost('s7'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [], 'the timeline host is not moved into the author\u2019s tab');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['s7', 'section_notes', [null]]]],
    ['tab_two', [['new', 'section_notes', ['new_tier']]]],
  ], 'the author gets a section of their own, and the host keeps only its timeline');
});

test('form topology: an authored section named like the timeline host never takes the host in its own column', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[0].sections.push({ name: 'section_notes', label: 'Notes', columns: 1, fields: ['new_tier'] });
  spec.forms[0].tabs.pop();
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]]]);
  deployed.tabs[0].columns[0].sections.push(timelineHost('s7'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['new', 'section_notes', ['new_tier']], ['s7', 'section_notes', [null]]]],
  ], 'not by name, label or position: the host stays a timeline, and the authored section is created beside it, where the layout places it');
});

// With notes on, the COMPILER appends its own `section_notes` want after the author's sections in the
// first form-column, so an authored `section_notes` there shares its name. Recording the engine's want
// replaced the author's field target: the field pass poured the author's fields into the timeline, the
// sweep removed the emptied authored section, and verify still passed.
const notesOnSpec = () => {
  const spec = relocateSpec();
  spec.forms[0].notes = true;
  spec.forms[0].tabs[0].sections.push({ name: 'section_notes', label: 'Notes', columns: 1, fields: ['new_tier'] });
  spec.forms[0].tabs.pop();
  return spec;
};
test('form topology: with notes on, the compiled notes section never takes an authored section_notes\u2019 fields', async () => {
  // Deployed exactly as compiled: the author's section_notes, then the timeline host.
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s3', 'section_notes', 'Notes', ['new_tier']]]]]);
  deployed.tabs[0].columns[0].sections.push(timelineHost('s7'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  const warnings = [];
  await runSdkBuild(notesOnSpec(), { sdk, apply: true, phases: formsOnly, warn: (m) => warnings.push(m) });
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['s3', 'section_notes', ['new_tier']], ['s7', 'section_notes', [null]]]],
  ], 'an unchanged spec changes nothing');
  assert.ok(!warnings.some((w) => /removed the now-empty section/.test(w)), warnings.join('\n'));
  assert.deepStrictEqual([find(calls, 'moveElement').length, sectionAdds(calls).length], [0, 0]);
});

test('form topology: with notes on and the authored section_notes not deployed, it is created with its fields, and the builds settle', async () => {
  for (const [what, withHost] of [['only the timeline deployed', true], ['neither deployed', false]]) {
    const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]]]);
    if (withHost) deployed.tabs[0].columns[0].sections.push(timelineHost('s7'));
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    await runSdkBuild(notesOnSpec(), { sdk, apply: true, phases: formsOnly });
    const shape = [['tab_one', withHost
      ? [['s0', 'sec_main', ['new_name']], ['new', 'section_notes', ['new_tier']], ['s7', 'section_notes', [null]]]
      : [['s0', 'sec_main', ['new_name']], ['new', 'section_notes', ['new_tier']], ['new', 'section_notes', [null]]]]];
    assert.deepStrictEqual(await formShape(sdk, calls), shape, `${what}: the field lands in the authored section, not the timeline`);
    const first = calls.length;
    await runSdkBuild(notesOnSpec(), { sdk, apply: true, phases: formsOnly });
    const later = calls.slice(first);
    assert.deepStrictEqual(await formShape(sdk, calls), shape, what);
    assert.deepStrictEqual([find(later, 'moveElement').length, sectionAdds(later).length, find(later, 'removeElement').length], [0, 0, 0], `${what}: the next build changes nothing`);
  }
});

// The timeline's host is found form-wide (a maker may have moved it), and the author's own section_notes
// holding fields elsewhere is not it: taking that one meant the form never got its timeline.
test('form topology: with notes on, an authored section_notes in another tab is never taken for the timeline host', async () => {
  const spec = relocateSpec();
  spec.forms[0].notes = true;
  spec.forms[0].tabs[1].sections[0] = { name: 'section_notes', label: 'Notes', columns: 1, fields: ['new_tier'] };
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s3', 'section_notes', 'Notes', ['new_tier']]]]]);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), []);
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['new', 'section_notes', [null]]]],
    ['tab_two', [['s3', 'section_notes', ['new_tier']]]],
  ], 'the timeline is added to the first tab, and the author\u2019s section keeps its field');
});

// With no host to find, the notes section is CREATED. It has no label or position to go on, and taking the
// maker section at its index relabelled it "Notes" and re-flowed it to one column, with still no timeline,
// on every build.
test('form topology: with notes on and no timeline deployed, the maker section at its index is never taken for it', async () => {
  for (const [what, prune, extra] of [
    ['a maker section with fields, prune off', false, (s) => Object.assign(s, { columns: 2, rows: [{ cells: [{ control: { fieldName: 'new_x' } }, { control: { fieldName: 'new_y' } }] }] })],
    ['an empty maker section', true, (s) => s],
  ]) {
    const spec = notesOnSpec();
    if (!prune) spec.forms[0].prune = false;
    const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s3', 'section_notes', 'Notes', ['new_tier']], ['s9', 'sec_extra', 'Extra', []]]]]);
    extra(deployed.tabs[0].columns[0].sections[2]);
    const before = JSON.parse(JSON.stringify(deployed.tabs[0].columns[0].sections[2]));
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    for (const build of [1, 2]) {
      await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
      const form = await sdk.getArtifact('form', find(calls, 'fetchArtifact').find((c) => c.args[0] === 'form').args[1]);
      const sections = form.tabs[0].columns[0].sections;
      assert.deepStrictEqual(sections.find((s) => s.id === 's9'), before, `${what}, build ${build}: the maker's section is untouched`);
      assert.strictEqual(sections.filter((s) => s.name === 'section_notes' && s.rows.some((r) => r.cells.some((c) => c.control && !c.control.fieldName))).length, 1,
        `${what}, build ${build}: exactly one timeline, created on the first build`);
      assert.strictEqual(sections[sections.length - 1].name, 'section_notes', `${what}, build ${build}: added last, where the compiler places it`);
    }
  }
});

// The timeline's host holds the timeline's own control. An authored `section_notes` holding a field and a
// maker's web resource holds AN unbound control but not that one — taking it for the host meant the form
// never got its timeline, and the notes want re-patched the author's section on every build.
test('form topology: with notes on, a section_notes holding a field and a maker web resource is never the timeline host', async () => {
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']], ['s3', 'section_notes', 'Notes', ['new_tier']]]]]);
  deployed.tabs[0].columns[0].sections[1].rows.push({ cells: [{ control: { classId: 'webresource-class', fieldName: null } }] });
  const before = JSON.parse(JSON.stringify(deployed.tabs[0].columns[0].sections[1]));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  for (const build of [1, 2]) {
    await runSdkBuild(notesOnSpec(), { sdk, apply: true, phases: formsOnly });
    const form = await sdk.getArtifact('form', find(calls, 'fetchArtifact').find((c) => c.args[0] === 'form').args[1]);
    const sections = form.tabs[0].columns[0].sections;
    assert.deepStrictEqual(sections.find((s) => s.id === 's3'), before, `build ${build}: the author's section is untouched`);
    assert.strictEqual(sections.filter((s) => s.rows.some((r) => r.cells.some((c) => c.control && String(c.control.classId).toLowerCase() === NOTES_CONTROL))).length, 1,
      `build ${build}: exactly one timeline`);
  }
});

// …while a timeline host a maker put a field into still holds that control, so it is still found and no
// second timeline is added.
test('form topology: with notes on, a timeline host a maker added a field to is still the host', async () => {
  const spec = relocateSpec();
  spec.forms[0].notes = true;
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  const host = timelineHost('s7');
  host.rows.push({ cells: [{ control: { fieldName: 'new_x' } }] });
  deployed.tabs[0].columns[0].sections.push(host);
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionAdds(calls).map((c) => c.args[3].name), [], 'no second timeline section');
});

// A timeline or sub-grid host a maker added a bound field to is no longer engine-owned by STRUCTURE — not
// every cell is unbound — yet it is still the host: it holds the control the engine put it there for. An
// authored section sharing its name took it by name, so the build moved the host into the author's tab and
// poured the author's fields into it; and any authored want could take it by label or position.
const mixedHost = (host) => { host.rows.push({ cells: [{ control: { fieldName: 'new_x' } }] }); return host; };
const subgridHost = (id) => ({ id, name: 'section_grid_contacts', label: 'Contacts', visible: true, showLabel: true, columns: 1,
  rows: [{ cells: [{ control: { classId: 'E7A81278-8635-4D9E-8D4D-59480B391C5B', fieldName: null, parameters: { RelationshipName: 'new_customer_contacts' } } }] }] });
test('form topology: an engine host a maker added a field to is never taken by an authored section named like it', async () => {
  for (const [what, host] of [['timeline', mixedHost(timelineHost('s7'))], ['sub-grid', mixedHost(subgridHost('s7'))]]) {
    const spec = relocateSpec();
    spec.forms[0].prune = false;
    spec.forms[0].tabs[1].sections[0] = { name: host.name, label: host.label, columns: 1, fields: ['new_tier'] };
    const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', []]]);
    deployed.tabs[0].columns[0].sections.push(host);
    const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
    await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
    assert.deepStrictEqual(sectionMoves(calls), [], `${what}: the host is not moved into the author\u2019s tab`);
    assert.deepStrictEqual(await formShape(sdk, calls), [
      ['tab_one', [['s0', 'sec_main', ['new_name']], ['s7', host.name, [null, 'new_x']]]],
      ['tab_two', [['new', host.name, ['new_tier']]]],
    ], `${what}: the author gets a section of their own, and the host keeps its control and the maker's field`);
  }
});

// A host is known by the control ITS name exists for. A `section_notes` holding a sub-grid and a field is no
// timeline host, so it is the author's, and the spec moves it like any other named section.
test('form topology: a section named like the timeline host but holding a sub-grid is the author\u2019s', async () => {
  const spec = relocateSpec();
  spec.forms[0].prune = false;
  spec.forms[0].tabs[1].sections[0] = { name: 'section_notes', label: 'Notes', columns: 1, fields: ['new_tier'] };
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', []]]);
  deployed.tabs[0].columns[0].sections.push(mixedHost(Object.assign(subgridHost('s7'), { name: 'section_notes', label: 'Notes' })));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionAdds(calls).length, 0, 'no second section_notes');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']]]],
    ['tab_two', [['s7', 'section_notes', [null, 'new_x', 'new_tier']]]],
  ]);
});

test('form topology: a timeline host a maker added a field to is never taken by label or position', async () => {
  const spec = relocateSpec();
  spec.forms[0].notes = true;
  spec.forms[0].prune = false;
  spec.forms[0].tabs[0].sections.push({ name: 'sec_new', label: 'Notes', columns: 1, fields: ['new_tier'] });
  spec.forms[0].tabs.pop();
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]]]);
  deployed.tabs[0].columns[0].sections.push(mixedHost(timelineHost('s7')));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']], ['new', 'sec_new', ['new_tier']], ['s7', 'section_notes', [null, 'new_x']]]],
  ], 'the new section sits where its label and index point, but beside the host, not in it');
  assert.deepStrictEqual(sectionAdds(calls).map((c) => c.args[3].name), ['sec_new'], 'and the timeline is not added twice');
});

// A section is engine-owned by STRUCTURE (only unbound controls), which cannot say who laid it out: an
// authored section declared with no fields that a maker filled with a web resource looks the same. Skipping
// it by name created an empty duplicate beside it, and when the spec moved it, left the maker's control
// behind. Its authored name is the evidence it is the author's; only the engine's own names mark a host.
const makerFilled = (id, name) => ({ id, name, label: 'Related', visible: true, showLabel: true, columns: 1,
  rows: [{ cells: [{ control: { classId: 'webresource-class', fieldName: null } }] }] });
test('form topology: an authored section a maker filled with a control is still found by its name', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[0].sections.push({ name: 'sec_related', label: 'Related', columns: 1, fields: [] });
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  deployed.tabs[0].columns[0].sections.push(makerFilled('s4', 'sec_related'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.strictEqual(sectionAdds(calls).length, 0, 'no empty duplicate is created beside it');
  assert.deepStrictEqual((await formShape(sdk, calls))[0], ['tab_one', [['s0', 'sec_main', ['new_name']], ['s4', 'sec_related', [null]]]]);
});

test('form topology: an authored section a maker filled with a control moves WITH its control', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[1].sections.push({ name: 'sec_related', label: 'Related', columns: 1, fields: [] });
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  deployed.tabs[0].columns[0].sections.push(makerFilled('s4', 'sec_related'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [['/tabs/0/columns/0/sections/1', '/tabs/1/columns/0/sections', 1]]);
  assert.strictEqual(sectionAdds(calls).length, 0, 'no empty copy in the new tab');
  assert.deepStrictEqual(await formShape(sdk, calls), [
    ['tab_one', [['s0', 'sec_main', ['new_name']]]],
    ['tab_two', [['s1', 'sec_wide', ['new_tier']], ['s4', 'sec_related', [null]]]],
  ]);
});

// …while a host under the engine's OTHER name — a sub-grid's `section_grid_<relationship>` — is kept from
// an authored want of that name exactly like the timeline.
test('form topology: an authored section named like a sub-grid host never takes the host', async () => {
  const spec = relocateSpec();
  spec.forms[0].tabs[1].sections.push({ name: 'section_grid_new_ticket', label: 'Tickets', columns: 1, fields: [] });
  const deployed = tabsForm([['tab_one', 'One', [['s0', 'sec_main', 'Main', ['new_name']]]], ['tab_two', 'Two', [['s1', 'sec_wide', 'Wide', ['new_tier']]]]]);
  deployed.tabs[0].columns[0].sections.push(makerFilled('s8', 'section_grid_new_ticket'));
  const { sdk, calls } = mockSdk({ artifactsExist: true, existingFormJson: deployed });
  await runSdkBuild(spec, { sdk, apply: true, phases: formsOnly });
  assert.deepStrictEqual(sectionMoves(calls), [], 'the host stays where it is');
  assert.deepStrictEqual(sectionAdds(calls).map((c) => c.args[3].name), ['section_grid_new_ticket'], 'the authored section is created');
});

// --- --preview-push (build-model-app.js): the dry run hands host/push-preview.js the artifacts its live probe found ---
const PUSH_PREVIEW_PATH = require.resolve('../../../../../plugins/model-apps/scripts/host/push-preview.js');
// Stands a fake runPushPreview in for the real one for the length of `fn`; the dry run requires the module lazily, so
// it gets these exports. The real previewItemsFromPlan stays: the items the build makes are the ones it would send.
async function withPushPreviewStub(runPushPreview, fn) {
  require('../../../../../plugins/model-apps/scripts/host/push-preview.js');
  const mod = require.cache[PUSH_PREVIEW_PATH];
  const real = mod.exports;
  mod.exports = { ...real, runPushPreview };
  try { return await fn(); } finally { mod.exports = real; }
}
const PREVIEW_FORM_ID = '7a1c0de0-0000-4000-8000-0000000000f1';
const PREVIEW_VIEW_ID = '7a1c0de0-0000-4000-8000-0000000000f2';
// A live environment where both tables, the main form "Customer" and the view "Active Tickets" exist; the form read
// answers `formid`, the view lookup its id.
function previewEnvironment(formid = PREVIEW_FORM_ID.toUpperCase(), savedqueryid = PREVIEW_VIEW_ID.toUpperCase()) {
  const { sdk } = mockSdk({ existingTables: {
    new_customer: { entitySetName: 'new_customers', columns: ['new_name', 'new_tier'] },
    new_ticket: { entitySetName: 'new_tickets', columns: ['new_subject', 'new_priority', 'new_customerid'] },
  } });
  const query = sdk.queryRecords;
  sdk.queryRecords = async (e, o) => (e === 'systemform' ? [{ formid, objecttypecode: 'new_customer', type: 2, name: 'Customer' }] : query(e, o));
  // A view's probe is the build's own lookup (findArtifact), which answers the view's id.
  const find = sdk.findArtifact;
  sdk.findArtifact = async (type, q) => (type === 'view' && q && q.name === 'Active Tickets' ? savedqueryid : (find ? find(type, q) : null));
  return sdk;
}
const PREVIEW_OPTS = { apply: false, emit: () => {}, previewPush: true, env: 'https://contoso.crm.dynamics.com', httpClient: { get: async () => ({}) } };

test('--preview-push: a dry run previews a reused view by the id its live probe read WITH the build\'s reconcile, and lists a reused form as not evaluated', async () => {
  const sdk = previewEnvironment();
  const seen = [];
  const answer = { ok: true, previews: [], notPrepared: [], requiresSchema: [], notEvaluated: [], allEvaluated: true, summary: {}, writeAttempts: 0, disclaimer: 'x' };
  const r = await withPushPreviewStub(async (o) => { seen.push(o); return answer; }, () => runSdkBuild(makeSpec(), { sdk, ...PREVIEW_OPTS }));
  assert.strictEqual(seen.length, 1, 'the preview ran once');
  const view = seen[0].items.find((i) => i.type === 'view');
  assert.ok(view, JSON.stringify(seen[0].items));
  assert.strictEqual(view.id, PREVIEW_VIEW_ID, 'the id the probe read, in lower case');
  assert.strictEqual(view.key, 'view:new_ticket:Active Tickets');
  assert.deepStrictEqual(view.liveEdits({ columns: [{ name: 'new_subject', width: 150, order: 0 }] }),
    [{ op: 'update', pointer: '/columns', value: [{ name: 'new_subject', width: 150, order: 0 }, { name: 'new_priority', width: 100, order: 1 }] }],
    'the column the build would add, over the fetched copy');
  // An existing form is reconciled only while the build runs, so it has no typed change: never its unedited live copy.
  const form = seen[0].items.find((i) => /^form:/.test(i.key));
  assert.deepStrictEqual(form, { key: form.key, notEvaluated: 'noTypedTarget' });
  assert.ok(!seen[0].items.some((i) => i.type === 'form' || i.type === 'app'), JSON.stringify(seen[0].items));
  assert.strictEqual(seen[0].env, PREVIEW_OPTS.env);
  assert.strictEqual(seen[0].httpClient, PREVIEW_OPTS.httpClient, 'the client the CLI hands over (wrapped read-only there and again in the helper)');
  assert.strictEqual(seen[0].solutionUniqueName, 'ContosoSD');
  // Nothing is made up: what has no typed target is listed by its reason, never as an item to preview.
  assert.ok(seen[0].items.every((i) => i.type || i.notEvaluated || i.requiresSchema), JSON.stringify(seen[0].items));
  assert.ok(seen[0].items.some((i) => i.notEvaluated === 'noTypedTarget'), 'a plan step with no typed target is reported, not dropped');
  assert.strictEqual(new Set(seen[0].items.map((i) => i.key)).size, seen[0].items.length, 'every key is unique');
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(r.pushPreview, answer, 'the result carries the preview');
  assert.ok(r.planItems.every((p) => !('liveId' in p)), 'the plan items keep the fields they had');
});

test('--preview-push: a probe answer that is not a GUID names nothing — the reused view is not evaluated', async () => {
  const seen = [];
  await withPushPreviewStub(async (o) => { seen.push(o); return { ok: true }; }, () => runSdkBuild(makeSpec(), { sdk: previewEnvironment(undefined, 'view-existing'), ...PREVIEW_OPTS }));
  const view = seen[0].items.find((i) => /^view:/.test(i.key));
  assert.deepStrictEqual(view, { key: view.key, notEvaluated: 'noTypedTarget' });
});

test('--preview-push: a preview that fails is reported by its code and HTTP status, and the dry run stands', async () => {
  const SENTINEL = 'SENTINEL-record-value-7f3a';
  const r = await withPushPreviewStub(async () => {
    throw Object.assign(new Error(`HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.2/systemforms: ${SENTINEL}`), { statusCode: 403 });
  }, () => runSdkBuild(makeSpec(), { sdk: previewEnvironment(), ...PREVIEW_OPTS }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.dryRun, true);
  assert.strictEqual(r.pushPreview.ok, false);
  assert.strictEqual(r.pushPreview.allEvaluated, false);
  assert.strictEqual(r.pushPreview.error.statusCode, 403);
  assert.ok(r.pushPreview.error.code, JSON.stringify(r.pushPreview.error));
  assert.ok(!JSON.stringify(r).includes(SENTINEL), 'the service\'s words are not carried');
});

test('--preview-push: without the flag, or on a plan with no live probe, the preview is never loaded and the result has no preview', async () => {
  for (const opts of [{ apply: false, emit: () => {} }, { ...PREVIEW_OPTS, livePlan: false }]) {
    delete require.cache[PUSH_PREVIEW_PATH];
    const r = await runSdkBuild(makeSpec(), { sdk: previewEnvironment(), ...opts });
    assert.strictEqual(r.dryRun, true);
    assert.ok(!('pushPreview' in r), JSON.stringify(Object.keys(r)));
    assert.ok(!(PUSH_PREVIEW_PATH in require.cache), 'host/push-preview.js was not required');
  }
});

test('--preview-push: the target of each plan item — a reused view with the build\'s reconcile edits, a created chart by its definition, nothing else', () => {
  const { previewTargetOf } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const spec = makeSpec();
  const id = PREVIEW_FORM_ID;
  const viewKey = { kind: 'view', entity: 'new_ticket', name: 'Active Tickets' };
  const view = previewTargetOf({ key: viewKey, state: 'reuse', liveId: id }, spec);
  assert.deepStrictEqual(Object.keys(view).sort(), ['id', 'liveEdits', 'type']);
  assert.strictEqual(view.type, 'view');
  assert.strictEqual(view.id, id);
  // The same edits the apply makes (reconcileView): the fetched columns verbatim plus the spec's missing ones; the
  // description only when the spec sets one and it differs from the live text.
  const live = { columns: [{ name: 'new_subject', width: 120, order: 0 }, { name: 'new_priority', width: 80, order: 1 }], description: 'Theirs' };
  assert.deepStrictEqual(view.liveEdits(live), [{ op: 'update', pointer: '/columns', value: live.columns }], 'nothing to add: the copy stays equal to its snapshot');
  const described = makeSpec();
  described.views[0].description = 'Open work';
  described.views[0].columns.push('New_CustomerId');
  assert.deepStrictEqual(previewTargetOf({ key: viewKey, state: 'reuse', liveId: id }, described).liveEdits(live), [
    { op: 'update', pointer: '/columns', value: [...live.columns, { name: 'new_customerid', width: 100, order: 2 }] },
    { op: 'update', pointer: '/description', value: 'Open work' },
  ]);
  assert.deepStrictEqual(previewTargetOf({ key: viewKey, state: 'reuse', liveId: id }, described).liveEdits({ ...live, description: 'Open work' }).map((e) => e.pointer), ['/columns']);
  // An existing form, chart, app or command bar: the build makes its change only while it runs (or, for a chart, never
  // pushes it), so there is no typed target — never its live copy alone, which would preview as an unedited noChange.
  for (const kind of ['form', 'chart', 'app', 'command', 'dashboard', 'businessRule', 'bpf', 'fieldSecurityProfile']) {
    assert.strictEqual(previewTargetOf({ key: { kind, entity: 'new_ticket', name: 'By Priority' }, state: 'reuse', liveId: id }, spec), null, kind);
  }
  assert.strictEqual(previewTargetOf({ key: viewKey, state: 'reuse' }, spec), null, 'view: no live id, no target');
  assert.strictEqual(previewTargetOf({ key: { ...viewKey, name: 'Not in the spec' }, state: 'reuse', liveId: id }, spec), null, 'no spec view, no edits to state');
  assert.deepStrictEqual(previewTargetOf({ key: { kind: 'chart', entity: 'new_ticket', name: 'By Priority' }, state: 'create' }, spec),
    { type: 'chart', create: chartDef(spec, spec.charts[0]) });
  for (const item of [
    { key: viewKey, state: 'create' },
    { key: { kind: 'form', entity: 'new_customer', name: 'Customer' }, state: 'create' },
    { key: viewKey, state: 'unknown', liveId: id },
    { key: { kind: 'environmentVariable', name: 'x' }, state: 'reuse', liveId: id },
    { key: { kind: 'table', entity: 'new_ticket' }, state: 'reuse', liveId: id },
  ]) assert.strictEqual(previewTargetOf(item, spec), null, JSON.stringify(item));
});

test('--preview-push: repeated plan keys are made unique without taking a key another plan step carries, in either order', () => {
  const { previewItemsForPlan } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { previewItemsFromPlan, validatePreviewItems } = require('../../../../../plugins/model-apps/scripts/host/push-preview.js');
  const spec = makeSpec();
  const form = (name) => ({ key: { kind: 'form', entity: 'new_customer', name }, state: 'reuse', liveId: PREVIEW_FORM_ID });
  for (const [names, keys] of [
    [['Customer', 'Customer'], ['Customer', 'Customer#2']],
    [['Customer', 'Customer', 'Customer#2'], ['Customer', 'Customer#3', 'Customer#2']],
    [['Customer#2', 'Customer', 'Customer'], ['Customer#2', 'Customer', 'Customer#3']],
    [['Customer', 'Customer#2', 'Customer', 'Customer'], ['Customer', 'Customer#2', 'Customer#3', 'Customer#4']],
  ]) {
    const items = previewItemsForPlan(names.map(form), spec, previewItemsFromPlan);
    assert.deepStrictEqual(items.map((i) => i.key), keys.map((k) => `form:new_customer:${k}`), names.join(', '));
    assert.deepStrictEqual(validatePreviewItems(items).errors, [], 'the preview accepts the input');
  }
});

test('field security over the engine entry: the profile is created through the lease\'s own create port, under the ids it allocated; the command\'s port is never called', async () => {
  const { createEngineEntry } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { createPassthroughCreates } = require('../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
  const { configuration, configurationView } = require('./helpers/plain-configuration-lease.js');
  // The engine deps hand the body the command's options without the root's own: its create port among them.
  const { withoutRootOwned } = require('../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const MINTED = '55555555-5555-4555-8555-555555555555';
  const ids = [MINTED, '66666666-6666-4666-8666-666666666666'];
  const allocator = createPassthroughCreates({ newId: () => ids.shift() });
  const kinds = [];
  const leasePort = Object.freeze({ run: (desc, execute) => { kinds.push(desc.kind); return allocator.run(desc, execute); } });
  let callerPort = 0;
  const run = fieldSecurityRun({ port: false });
  const pair = createEngineEntry();
  const sealed = pair.seal(Object.freeze({ configuration }), { state: () => 'ready', sdk: run.sdk, provisionSdk: run.sdk, creates: leasePort, bound: { configurationView } });
  const command = { apply: true, phases: DATA_STAGE, ...appFolderOf({}), creates: Object.freeze({ run: () => { callerPort += 1; throw new Error('the command\'s create port was called'); } }) };
  const r = await pair.run(fieldSecuritySpec(), withoutRootOwned(command), sealed);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(kinds, ['fieldSecurityProfile'], 'one allocation, on the lease\'s port');
  const [created] = find(run.calls, 'createProfile').map((c) => c.args[0]);
  assert.deepStrictEqual([created.id, created.permissions.map((p) => p.id)], [MINTED, ['66666666-6666-4666-8666-666666666666']], 'the deep insert carries the ids the lease\'s port allocated');
  assert.deepStrictEqual(r.created.fieldSecurityProfiles, { hr: { id: MINTED, origin: 'created' } });
  assert.strictEqual(callerPort, 0, 'the command\'s port is never called');
});
