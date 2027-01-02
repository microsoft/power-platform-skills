'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Dashboards: which deployed dashboard is the spec's, and its presence and tiles.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { dashboardsInSolution, findDashboardsByName, findPinnedDashboard, recordedElsewhere, withRecorded } = require('../features/dashboards/dashboard-lookup.js');
const { isDeclaredDashboard, dashboardKey } = require('../features/dashboards/dashboard-reconcile.js');
const { declaredFeatureOn } = require('../contract/declared-features.js');
const { hostsCustomControl } = require('../features/dashboards/tiles.js');
const { openBindingIn, notSettledDetail } = require('./binding-identity.js');

// The declared dashboards (dashboards[].reconcile "declared") the spec holds while the declared dashboard build is on
// (engine/contract/declared-features.js), by the key a committed dashboard group is stored under (dashboardKey: its `key`, else its name in
// lower case).
function declaredDashboardsByKey(spec) {
  const out = new Map();
  if (!declaredFeatureOn('dashboards')) return out;
  for (const d of (spec && Array.isArray(spec.dashboards) ? spec.dashboards : [])) if (isDeclaredDashboard(d)) out.set(dashboardKey(d), d);
  return out;
}

/**
 * Dashboards: which deployed dashboard is the spec's, and its presence and tiles.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerDashboards(ctx) {
  const { spec, read, opts, plan, recordedOf } = ctx;
  // DASHBOARDS - existence, then that every deployed chart tile is internally consistent (#586 item 3).
  // A chart tile names a table (`TargetEntityType`), a view and a chart. The platform accepts and
  // publishes a tile whose chart belongs to ANOTHER table, and two same-named charts on different
  // tables made the build produce exactly that - live, with the dashboard present and verify passing.
  // So a dashboard is proven only when each chart tile's view and chart both belong to its table.
  //
  // That is a check of the tiles the BUILD makes, so it holds native chart tiles only. A tile that is no native chart is skipped,
  // as it always was: the Assistant, an iframe, a web resource, and any custom control - a grid or a chart a custom control hosts
  // among them. The SDK types such a chart `chart`, as it does a native one (it used to type every custom-control tile as the
  // Assistant), but the App Spec cannot describe it and the build never writes or edits it, so the chart and view it carries are
  // not ones the spec declares: holding it to them failed a dashboard the build had left untouched. It is skipped, not listed
  // `unverified`, because that is for a check verify sets out to make and cannot decide, and this is one it never makes - the
  // same answer as before the SDK change. The classification is the download's (engine/features/dashboards/tiles.js), so the two agree.
  //
  // Existence is checked for every dashboard. The tile check needs `dashboardComponents` on the
  // reader (additive and reader-gated, like the other content checks); the CLI's reader supplies it.
  // Every read failure is reported as unverified, never as correct.
  const ownerTable = async (table, idColumn, entityColumn, id) => {
    if (!id) return undefined;
    try {
      const rows = await read.queryRecords(table, { select: [entityColumn], filter: `${idColumn} eq ${odataGuid(id)}`, top: 1 });
      return rows && rows[0] ? String(rows[0][entityColumn] || '').toLowerCase() : null; // null = no such row
    } catch { return undefined; } // undefined = could not look
  };
  // Tile parameters carry braced GUIDs (`{...}`); a filter needs the bare, unquoted form.
  const bareGuid = (g) => { const s = String(g || '').replace(/[{}]/g, '').trim().toLowerCase(); return /^[0-9a-f-]{36}$/.test(s) ? s : ''; };
  // The dashboard this spec builds, by name -> `{ id }`, or `{ id: null, detail }` when it is absent or
  // cannot be told apart. A name can also match another app's dashboard (names are not unique, and
  // Dataverse compares them ignoring case, most accents and trailing spaces), so with several matches
  // it is the one the app's solution holds - the one the build reuses (dashboardsInSolution,
  // dashboard-lookup.js). The dashboard check below and the sitemap subarea check both ask this, so the two
  // can never pick different dashboards: live, the subarea check took the first match, and a
  // same-named dashboard of another app sorted first and failed a correctly wired app. Memoized per
  // name, so each name is read once.
  const ownDashboards = new Map();
  // A downloaded dashboard's pinned id (dashboards[].dashboardId) is what the build binds first, so it
  // is what verify checks first - after a rename in the designer the name alone finds nothing.
  const pinByName = new Map((spec.dashboards || []).filter((d) => d && d.name && d.dashboardId).map((d) => [d.name, d.dashboardId]));
  const declaredPinNames = new Set([...declaredDashboardsByKey(spec).values()].filter((d) => d.name && d.dashboardId).map((d) => d.name));
  // A DECLARED dashboard (dashboards[].reconcile "declared", its build path on) that the managed bindings of this workspace
  // (`opts.managedManifest`) bind is identified by its binding, before its pin and its name: the build resolves it so
  // (committed root first), and keeps a maker's rename, so its spec name may find nothing, or a namesake made since. Every
  // check that asks ownDashboard (the dashboard check and its tile checks below, and the site map's dashboard subareas)
  // then reads the same row the managed check reads. A binding verify cannot use never falls back to the name: an
  // authored dashboardId that is not the bound row fails, and a group with an attempt still pending, a stored record
  // that is not usable, or a store that cannot be read at all (openBindingIn), is unverified (its managed listing says why).
  const boundByName = new Map();
  if (opts.managedManifest && Array.isArray(opts.managedManifest.groups)) {
    for (const [key, d] of declaredDashboardsByKey(spec)) {
      if (!d.name) continue;
      const open = openBindingIn(opts.managedManifest.pending, 'dashboard', key) || openBindingIn(opts.managedManifest.invalid, 'dashboard', key);
      if (open) {
        boundByName.set(d.name, { detail: notSettledDetail(key, open) });
        continue;
      }
      const g = opts.managedManifest.groups.find((x) => x && x.family === 'dashboard' && x.key === key);
      if (!g) continue;
      const bound = bareGuid(g.root && g.root.id);
      const pin = d.dashboardId === undefined ? '' : bareGuid(d.dashboardId);
      if (!bound) boundByName.set(d.name, { detail: `its managed binding (${key}) records no dashboard id \u2014 unverified, not proven correct` });
      else if (d.dashboardId !== undefined && pin !== bound) boundByName.set(d.name, { detail: `its dashboardId ${String(d.dashboardId)} is not the dashboard its managed binding (${key}) is bound to (${bound}); correct or remove the dashboardId` });
      else boundByName.set(d.name, { id: bound });
    }
  }
  const identifyDashboard = async (name) => {
    if (boundByName.has(name)) {
      const b = boundByName.get(name);
      if (!b.id) return { id: null, detail: b.detail };
      try {
        const row = await findPinnedDashboard(read, b.id);
        return row ? { id: row.id } : { id: null, detail: `the dashboard its managed binding is bound to (${b.id}) was not found` };
      } catch (e) {
        return { id: null, detail: `the dashboard its managed binding is bound to (${b.id}) could not be read (${(e && e.message) || e}) \u2014 unverified, not proven correct` };
      }
    }
    if (pinByName.has(name)) {
      try {
        const pinned = await findPinnedDashboard(read, pinByName.get(name));
        if (pinned) return { id: pinned.id };
      } catch (e) {
        return { id: null, detail: `its dashboardId could not be resolved (${(e && e.message) || e}) \u2014 unverified, not proven correct` };
      }
      // An unbound DECLARED dashboard is held to its dashboardId as the build holds it (the pin is resolved before any name
      // lookup there, and a pin that names no dashboard is refused, never replaced by a namesake). Its name is not evidence
      // that the pinned row exists: a downloaded declaration whose dashboard was deleted, with another made since under
      // its old name, would otherwise pass here. A legacy dashboard (or the build path off) keeps the name fallback.
      if (declaredPinNames.has(name)) {
        return { id: null, detail: `its dashboardId ${String(pinByName.get(name))} names no dashboard; a declared dashboard is held to its dashboardId and is never found by its name instead` };
      }
    }
    let rows = null;
    try {
      rows = await findDashboardsByName(read, name);
      const recorded = recordedOf('dashboard', { name });
      if (recordedElsewhere(recorded, rows)) rows = await withRecorded(read, name, recorded, rows); // findOwnDashboards, with no turn more where the name says it
    } catch (e) {
      return { id: null, detail: `could not be read (${(e && e.message) || e}) \u2014 unverified, not proven correct` };
    }
    if (!rows || !rows.length) return { id: null, detail: '' };
    if (rows.length === 1) return { id: rows[0].id };
    let ours = null;
    let why = '';
    try {
      const members = await dashboardsInSolution(read, spec.solution && spec.solution.uniqueName, rows.map((r) => r.id));
      ours = members ? rows.filter((r) => members.has(String(r.id).replace(/[{}]/g, '').toLowerCase())) : null;
    } catch (e) {
      why = ` (${(e && e.message) || e})`;
    }
    if (ours && ours.length === 1) return { id: ours[0].id };
    const reason = ours === null
      ? `this app's solution cannot say which is its own${why}`
      : `${ours.length ? `${ours.length} of them are` : 'none of them is'} in this app's solution`;
    return { id: null, detail: `${rows.length} dashboards share this name and ${reason}, so the one this spec builds cannot be identified` };
  };
  const ownDashboard = (name) => {
    if (!ownDashboards.has(name)) ownDashboards.set(name, identifyDashboard(name));
    return ownDashboards.get(name);
  };
  plan.each(spec.dashboards || [], async ({ add }, dashboards) => {
  for (const d of dashboards) {
    if (!d || !d.name) continue;
    const own = await ownDashboard(d.name);
    if (!own.id) { add('dashboard', d.name, false, own.detail); continue; }
    const dashboardId = own.id;
    if (typeof read.dashboardComponents !== 'function') { add('dashboard', d.name, true); continue; }
    const problems = [];
    let components = null;
    try { components = await read.dashboardComponents(dashboardId); } catch (e) {
      problems.push(`its tiles could not be read (${(e && e.message) || e}) \u2014 unverified, not proven correct${e && e.hint ? `. ${e.hint}` : ''}`);
    }
    for (const c of components || []) {
      if (!c || c.type !== 'chart' || hostsCustomControl(c)) continue;
      const p = c.parameters || {};
      const table = String(p.TargetEntityType || '').toLowerCase();
      const label = `chart tile '${c.name || '(unnamed)'}'`;
      const chartTable = await ownerTable('savedqueryvisualization', 'savedqueryvisualizationid', 'primaryentitytypecode', bareGuid(p.VisualizationId));
      const viewTable = await ownerTable('savedquery', 'savedqueryid', 'returnedtypecode', bareGuid(p.ViewId));
      if (chartTable === undefined || viewTable === undefined) {
        problems.push(`${label}: its chart or view could not be resolved \u2014 unverified, not proven correct`);
      } else if (chartTable !== table || viewTable !== table) {
        const wrong = [];
        if (chartTable !== table) wrong.push(`its chart ${chartTable ? `belongs to ${chartTable}` : 'does not exist'}`);
        if (viewTable !== table) wrong.push(`its view ${viewTable ? `belongs to ${viewTable}` : 'does not exist'}`);
        problems.push(`${label} shows ${table || '(no table)'}, but ${wrong.join(' and ')}`);
      }
    }
    add('dashboard', d.name, problems.length === 0, problems.join('; '));
  }
  });
  return { ownDashboard };
}

module.exports = { registerDashboards, declaredDashboardsByKey };
