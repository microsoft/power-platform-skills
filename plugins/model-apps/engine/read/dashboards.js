'use strict';
// The app download's dashboards: the system dashboards the app's sitemap and membership name, read through the SDK and written
// as dashboards[] entries, with what a dashboard holds that the spec cannot state reported rather than dropped silently.
const { withDescription } = require('../features/app/hydrate-spec.js');
const { dashboardNameKey } = require('../contract/app-spec.js');
const { hostsCustomControl } = require('../features/dashboards/tiles.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataGuid, [PREPARE]: loadGuid } = lazyFunctions(() => require('../contract/odata-guid.js'));

// Reconstruct the app's dashboards (declared as DashBoard sitemap subareas) into app-spec
// dashboards[] entries. Each tile is reconstructed with ID PASSTHROUGH - it carries the deployed
// view/chart ids (+ target entity) directly, so a rebuild recreates the dashboard against the
// EXISTING views/charts without needing views[]/charts[] declared (which would else duplicate them).
// `warn` is optional and injected so the CLI can report WHY a dashboard could not be reconstructed.
// Without it this function swallowed every per-dashboard failure (`catch { continue }`) and returned
// a short list, so the subarea silently dropped and download failed downstream with "could not be
// round-tripped" and no cause. That is a diagnosis dead-end: live, the real reason was an SDK
// deserialization bug several layers down, and nothing surfaced it.
async function readDashboards(sdk, app, warn) {
  const strip = (g) => String(g || '').replace(/[{}]/g, '') || undefined;
  const ids = new Map(); // dashboardId -> subarea title (fallback name)
  for (const a of (app.siteMap && app.siteMap.areas) || []) {
    for (const g of a.groups || []) {
      for (const sa of g.subAreas || []) {
        if (sa.type === 'DashBoard' && sa.dashboardId) ids.set(String(sa.dashboardId).toLowerCase(), sa.title);
      }
    }
  }
  const out = [];
  for (const [id, title] of ids) {
    odataGuid(id);
    let art;
    // Keep going on a single unreadable dashboard - one bad artifact must not sink the whole
    // download - but SAY SO. A dropped subarea with no stated cause is what made this untraceable.
    try { art = await familiesOf(sdk).session.fetchArtifact('dashboard', id); } catch (e) {
      if (typeof warn === 'function') warn(`dashboard '${title || id}' (${id}) could not be read: ${e && e.message}`);
      continue;
    }
    let name = null;
    let description;
    let nameError = null;
    try {
      const rows = await familiesOf(sdk).records.queryRecords('systemform', { select: ['name', 'description'], filter: `formid eq ${odataGuid(id)}`, top: 1 });
      if (rows && rows[0] && rows[0].name) name = rows[0].name;
      description = rows && rows[0] && rows[0].description;
    } catch (e) { nameError = e; }
    // An App Spec refers to a dashboard by NAME, and a rebuild finds the deployed one by that name. The
    // sitemap title is only the subarea's label: standing in for an unread name, it made a rebuild create
    // (or bind to) another dashboard, and hid a real name clash from the check below. So a dashboard whose
    // name cannot be read is withheld like an unreadable one - its subarea dropped, which trips the
    // lossy-download gate with this reason.
    if (!name) {
      if (typeof warn === 'function') {
        warn(`dashboard '${title || id}' (${id}): its name could not be read (${nameError ? (nameError.message || nameError) : 'no row for it'}), and an App Spec refers to a dashboard by name, so it is left out; its sitemap subarea will be dropped. Download again once it can be read.`);
      }
      continue;
    }
    const tiles = [];
    for (const c of art.components || []) {
      const p = c.parameters || {};
      const entity = p.TargetEntityType;
      const viewId = strip(p.ViewId);
      // The SDK already read each cell's dimensions. Keep only non-default spans: the build
      // creates a 1-column by 12-row tile when neither is stated, including for one-row tiles.
      const size = {};
      if (Number.isInteger(c.colspan) && c.colspan > 0 && c.colspan !== 1) size.colspan = c.colspan;
      if (Number.isInteger(c.rowspan) && c.rowspan > 0 && c.rowspan !== 12) size.rowspan = c.rowspan;
      // A grid or chart a custom control hosts reads exactly like a native one (engine/features/dashboards/tiles.js, which verify shares),
      // so it must be told apart BEFORE the branches below build a plain tile from its parameters. It is left out, and named -
      // never emitted as the plain tile that would replace the control when a rebuild creates the dashboard. A rebuild into
      // this environment is not touched either way: the spec pins the dashboard by its id, and the build reuses a
      // dashboard that exists without applying its tile edits (so it never replaces or removes a tile).
      if (hostsCustomControl(c)) {
        if (typeof warn === 'function') {
          warn(`dashboard '${name}' tile '${c.name || '(unnamed)'}' hosts a custom control, which the App Spec cannot express, so it is omitted from dashboards[]. `
            + 'A rebuild into this environment keeps the dashboard as it is, so the control stays; a rebuild into another environment creates it without this tile \u2014 add the tile there in Maker.');
        }
        continue;
      }
      if (c.type === 'chart' || c.type === 'list') {
        // The two id-passthrough tile shapes, gated together because they share their required
        // parameters. EVERY one of these ids is load-bearing: a chart renders a visualization OVER a
        // view, so it needs both ids, and `entity` is required by both spec gates for either shape.
        // Emitting a tile missing any of them hands back a spec that fails its own lint - the exact
        // #572 defect class - so name the missing parameter and omit the tile rather than shipping
        // one a rebuild cannot honour.
        //
        // Collected as a LIST rather than reported one-at-a-time so a component missing several
        // parameters says so once, and - the reason this is not an `&& viewId` guard - so a tile
        // with no ViewId is reported too. Falling through to the unsupported-type branch would have
        // dropped it with no stated cause, which is the untraceability this whole block exists to end.
        const visualizationId = c.type === 'chart' ? strip(p.VisualizationId) : undefined;
        const missing = [];
        if (!entity) missing.push('TargetEntityType');
        if (!viewId) missing.push('ViewId');
        if (c.type === 'chart' && !visualizationId) missing.push('VisualizationId');
        if (!missing.length) {
          tiles.push(c.type === 'chart'
            ? { type: 'chart', name: c.name, entity, viewId, visualizationId, ...size }
            : { type: 'list', name: c.name, entity, viewId, ...size });
        } else if (typeof warn === 'function') {
          warn(`dashboard '${name}' ${c.type} tile '${c.name || viewId || '(unnamed)'}' carries no ${missing.join(' or ')}, so it cannot be rebuilt; it is omitted from dashboards[].`);
        }
      }
      else if (c.type === 'iframe' && p.Url) tiles.push({ type: 'iframe', name: c.name, url: p.Url, ...size });
      else if (c.type === 'webresource' && p.WebResourceName) tiles.push({ type: 'webresource', name: c.name, webResource: p.WebResourceName, ...size });
      // Everything else a dashboard can hold. Reported for the same reason as the branches above: the
      // dashboard-level "no recognizable tiles" warning below only fires when NOTHING survives, so a
      // dashboard with one good tile would otherwise drop its siblings in silence.
      else if (typeof warn === 'function') {
        const missingParam = c.type === 'iframe' ? 'Url' : c.type === 'webresource' ? 'WebResourceName' : null;
        warn(`dashboard '${name}' tile '${c.name || '(unnamed)'}' of type '${c.type}' `
          + (missingParam
            ? `carries no ${missingParam}, so it cannot be rebuilt; it is omitted from dashboards[].`
            : `is not a tile type the App Spec can express, so it is omitted from dashboards[].`));
      }
    }
    // A dashboard that read cleanly but yielded no usable tile is ALSO a silent drop - the subarea
    // disappears with nothing said. Distinguish it from the unreadable case above.
    if (tiles.length) out.push(withDescription({ id, name, tiles }, description));
    else if (typeof warn === 'function') {
      warn(`dashboard '${name}' (${id}) read OK but produced no recognizable tiles `
        + `(${(art.components || []).length} component(s)); its sitemap subarea will be dropped.`);
    }
  }
  // Two DIFFERENT dashboards whose names compare equal cannot survive the round trip (#586 item 4):
  // the App Spec names a dashboard, its sitemap subarea points at it BY NAME, and the build finds an
  // existing one by name - so both subareas would resolve to whichever dashboard a rebuild found, and
  // the other would silently leave the nav. Every dashboard sharing its name is withheld instead,
  // which drops its subarea and trips the lossy-download gate with this reason as the cause.
  // Compared with the App Spec gate's own key, so a download can never emit a spec that gate rejects.
  // `ids` is keyed by lowercased id, so one dashboard behind two subareas is a single entry here and
  // can never be mistaken for a clash with itself.
  const byName = new Map();
  for (const d of out) byName.set(dashboardNameKey(d.name), (byName.get(dashboardNameKey(d.name)) || []).concat(d));
  const ambiguous = [...byName.values()].filter((same) => same.length > 1);
  for (const same of ambiguous) {
    if (typeof warn === 'function') {
      warn(`dashboards ${same.map((d) => `${d.id} ('${d.name}')`).join(', ')} share the name '${same[0].name}' as far as Dataverse is concerned (it compares names ignoring case, and in most languages accents), and an App Spec refers to a dashboard by name, so they cannot be told apart; rename one in Maker and download again`);
    }
  }
  return ambiguous.length ? out.filter((d) => byName.get(dashboardNameKey(d.name)).length === 1) : out;
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); loadGuid(); }

module.exports = { readDashboards, prepareReads };
