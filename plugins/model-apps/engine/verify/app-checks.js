'use strict';
// The app shell: the sitemap, the app's table components, its main forms and its theme.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { sitemapEntityTables } = require('../contract/app-spec.js');
const { liveNavEntries } = require('../features/app/sitemap-pages.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { DASHBOARD_LAUNCHER_URL, specSubAreaTargetKey, specSubAreas, chromeByTargetKey, keepsLiveValue } = require('../features/app/sitemap-merge.js');
const { once } = require('./check-plan.js');
const { hasElement, subareaHasDashboard, dashboardNavEntries, subareaDashboardHasLauncher } = require('./app-shell.js');

// Recorded on an icon check the build's keep rule satisfies (keepsLiveValue, sitemap-merge.js).
const KEPT_BY_DESIGNER = 'kept as the environment has it: changed in the designer since the spec\u2019s baseline, which the spec still matches';

/**
 * The app shell: the sitemap, the app's table components, its main forms and its theme.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerAppShell(ctx) {
  const { spec, read, opts, plan, ownDashboard, seen } = ctx;

  // Sitemap subareas (+ icons). Scope every check to the specific element type (and, for a subarea
  // icon, the owning entity) so an icon/entity value reused elsewhere in the XML can't satisfy an
  // unrelated check (e.g. an Area icon must not make a missing SubArea icon look present).
  //
  // The sitemap is read once for the pass, by whichever check needs it first: this section always reads it
  // (as it always has), and the page checks read the same promise.
  const sitemapXml = once(async () => (await read.sitemapXml()) || '');
  plan.section(async ({ add }) => {
  const xml = await sitemapXml();
  seen.sitemap = xml;
  // AB#6726727: a rebuild KEEPS a nav entry's icon that changed in the designer since the spec's
  // baseline while the spec did not (sitemap-merge.js), and its own --verify must not fail on that.
  // Such a failing icon check is accepted only when the build's rule (keepsLiveValue) holds for the
  // LIVE entry the subarea targets - found by the target key the build matches on, resolved with the
  // dashboard and page ids this verify resolves, so an entry missing from the sitemap (or a sitemap
  // that could not be read) still fails. Resolved once, and only if an icon check fails.
  let keepContext = null;
  // The build merges into the SAVED sitemap and this check reads the PUBLISHED one, so the two meet only once the app is published:
  // after a build whose app publish was refused (sdk-build.js marks its `skipped`, handed here as `environmentSkipped`), a differing
  // published icon is the old copy still served, not one the build kept, and it fails.
  const keptByBuild = async (sa, field) => {
    if (!opts.baselineSpec || (opts.environmentSkipped && opts.environmentSkipped.appPublishRefused === true)) return false;
    if (!keepContext) keepContext = (async () => {
      const ids = { dashboards: {}, pages: {} };
      const dashboards = [];
      for (const s of specSubAreas(spec)) {
        if (!s.dashboard) continue;
        const own = await ownDashboard(s.dashboard);
        if (own.id) dashboards.push([s.dashboard, own.id]);
      }
      ids.dashboards = Object.fromEntries(dashboards);
      if (specSubAreas(spec).some((s) => s.page)) {
        // The same page identity the page checks below use: the spec's own pageId, then the manifest's.
        let man = null;
        try { man = typeof read.manifest === 'function' ? await read.manifest() : null; } catch { man = null; }
        const byKey = new Map(((man && man.pages) || []).filter((p) => p && p.key && p.pageId).map((p) => [p.key, p.pageId]));
        ids.pages = Object.fromEntries((spec.pages || []).filter((p) => p && (p.key || p.name))
          .map((p) => [p.key || p.name, p.pageId || byKey.get(p.key || p.name)]).filter(([, id]) => id));
      }
      return { ids, live: liveNavEntries(xml), base: chromeByTargetKey(opts.baselineSpec, ids) };
    })();
    const { ids, live, base } = await keepContext;
    const key = specSubAreaTargetKey(sa, ids);
    // An unreadable sitemap (liveNavEntries answered null) proves nothing was kept.
    const entries = key && live ? live.get(key) : undefined;
    if (!entries || entries.length !== 1) return false;
    return keepsLiveValue(field, sa[field], entries[0][field], base.get(key));
  };
  for (const a of (spec.appShell && spec.appShell.areas) || []) {
    if (a.icon) add('area-icon', a.label || '', hasElement(xml, 'Area', { Icon: a.icon }));
    if (a.vectorIcon) add('area-vectorIcon', a.label || '', hasElement(xml, 'Area', { VectorIcon: a.vectorIcon }));
    for (const g of a.groups || []) {
      for (const sa of g.subAreas || []) {
        if (sa.entity) add('subarea', sa.title || sa.entity, hasElement(xml, 'SubArea', { Entity: sa.entity }));
        if (sa.dashboard) {
          // Confirm the sitemap points a SubArea at the dashboard this spec builds - not just that
          // some dashboard subarea exists, and not at another app's same-named dashboard, which the
          // name lookup returns too (see ownDashboard above). Absent or unidentifiable => not present.
          const own = await ownDashboard(sa.dashboard);
          const wired = own.id ? subareaHasDashboard(xml, own.id) : false;
          add('subarea', sa.title || sa.dashboard, wired, own.id ? '' : own.detail);
          // AB#6726727: pointing at the dashboard is not enough. An entry without the launcher Url shows
          // a placeholder icon and is not a dashboard entry to the designer - the shape earlier builds
          // wrote over designer-made entries, which the check above passed.
          if (wired) {
            const launcher = subareaDashboardHasLauncher(xml, own.id);
            // Wired, but by a `<SubArea ...>` that is no nav entry (in a comment, outside
            // SiteMap/Area/Group), or in a sitemap the walk cannot read: there is no entry to fault
            // for a missing Url, so say what is actually wrong.
            const detail = launcher ? ''
              : dashboardNavEntries(xml, own.id).length
                ? `its nav entry has no Url="${DASHBOARD_LAUNCHER_URL}", so the app shows a placeholder icon for it and the designer does not treat it as a dashboard entry \u2014 a rebuild restores it`
                : 'no nav entry points at it: the SubArea that does is not directly under SiteMap/Area/Group (or is inside a comment), or the sitemap XML could not be read';
            add('subarea-dashboard-launcher', sa.title || sa.dashboard, launcher, detail);
          }
        }
        if (sa.icon) {
          // Prefer matching the icon on the SubArea that also declares this entity; fall back to any
          // SubArea carrying the icon when the subarea has no entity identity.
          const present = sa.entity ? hasElement(xml, 'SubArea', { Entity: sa.entity, Icon: sa.icon }) : hasElement(xml, 'SubArea', { Icon: sa.icon });
          // AB#6726727: an icon changed in the designer since the spec's baseline, which the spec has not
          // changed, is one the build deliberately KEEPS - accepted here in exactly that case, or the
          // build's own --verify would fail on it.
          const kept = !present && await keptByBuild(sa, 'icon');
          add('subarea-icon', sa.title || '', present || kept, kept ? KEPT_BY_DESIGNER : '');
        }
        if (sa.vectorIcon) {
          // VectorIcon serializes as its own sitemap attribute, so check it independently from the
          // raster Icon attribute while keeping the same SubArea scoping rules.
          const present = sa.entity ? hasElement(xml, 'SubArea', { Entity: sa.entity, VectorIcon: sa.vectorIcon }) : hasElement(xml, 'SubArea', { VectorIcon: sa.vectorIcon });
          const kept = !present && await keptByBuild(sa, 'vectorIcon');
          add('subarea-vectorIcon', sa.title || '', present || kept, kept ? KEPT_BY_DESIGNER : '');
        }
      }
    }
  }
  });

  // App-module TABLE membership (appmodulecomponent componenttype 1).
  //
  // The sitemap and the app's component list are SEPARATE facts, and they can disagree: an app can
  // show a table in navigation while omitting it from its Tables list. That is an internally
  // inconsistent app definition and it breaks consumers that read app-module membership - but every
  // check above passes, because the table EXISTS and the sitemap DOES name it. Verify reported PASS
  // on exactly that app, which is what made the divergence invisible.
  //
  // Navigation tables and explicit app.tables are membership instructions. A data-model-only entity
  // with neither is not: requiring every entities[] entry would incorrectly pin supporting tables.
  //
  // Optional capability: verify-spec is also driven by minimal readers, and an optional reader must
  // never become a TypeError for them (same rule as `columnVisualization`).
  const hiddenTables = Array.isArray(spec.app && spec.app.tables) ? spec.app.tables : [];
  plan.section(async ({ add }) => {
  if (typeof read.appEntityComponents === 'function' || hiddenTables.length) {
    const sitemapEntities = [...new Set([...sitemapEntityTables(spec), ...hiddenTables.map((name) => String(name).toLowerCase())])];
    if (sitemapEntities.length) {
      let res;
      try {
        res = typeof read.appEntityComponents === 'function' ? await read.appEntityComponents(sitemapEntities)
          : { ok: false, reason: 'app table membership reader is unavailable' };
      } catch (error) {
        res = { ok: false, reason: (error && error.message) || String(error) };
      }
      if (!res || res.ok !== true) {
        // Fail closed. "We could not look" must never read as "the app is fine" - that is the exact
        // shape of the bug this check exists to catch.
        add('app-table-component', 'app tables', false, `could not be read: ${(res && res.reason) || 'unknown'} \u2014 unverified, not proven correct`);
      } else {
        // Case-insensitive: Dataverse does not guarantee the casing of a resolved logical name.
        const present = new Set((res.present || []).map((n) => String(n).toLowerCase()));
        for (const [logical, on] of res.quickCreate || []) seen.quickCreate.set(logical, on);
        for (const logical of sitemapEntities) add('app-table-component', logical, present.has(logical));
        // The known corruption: a table pinned as an `entity` INSTANCE pins the `entity` METADATA
        // table itself, so the row points at no real table. Those rows are junk, they accumulate
        // across reconciliation attempts, and they are worth naming even when every declared table
        // is present.
        if (res.placeholder) {
          add('app-table-component', 'invalid `entity` placeholder component(s)', false,
            'the app module contains component(s) pointing at the `entity` metadata table rather than a real table \u2014 remove them.');
        }
      }
    }
  }
  });

  const mainForms = spec.app && spec.app.mainForms;
  // "exact" asks the app to offer ONLY the listed Main forms, so its proof reads the component list strictly: a row the
  // read cannot place fails the check instead of being left out (readMainFormMembership's `strict`).
  const exactMainForms = Boolean(spec.app && spec.app.mainFormsOnUpdate === 'exact');
  plan.section(async ({ add }) => {
  if (mainForms && Object.keys(mainForms).length) {
    let membership;
    try {
      membership = typeof read.appMainForms === 'function'
        ? await read.appMainForms(appUniqueName(spec), mainForms, exactMainForms ? { strict: true } : undefined)
        : { kind: 'inconclusive', reason: 'app Main-form membership reader is unavailable' };
    } catch (error) {
      membership = { kind: 'inconclusive', reason: (error && error.message) || String(error) };
    }
    for (const rawTable of Object.keys(mainForms)) {
      const table = rawTable.toLowerCase();
      const result = membership && membership.kind === 'read' && Array.isArray(membership.tables)
        && membership.tables.find((entry) => entry && String(entry.table).toLowerCase() === table);
      if (!result || !Array.isArray(result.extras) || !Array.isArray(result.missing)) {
        add('app-main-forms', table, false,
          `Main-form membership could not be read: ${(membership && membership.reason) || `no complete result for '${table}'`} \u2014 unverified, not proven correct`);
        continue;
      }
      const names = (ids) => ids.map((id) => `'${(membership.formNames && membership.formNames[id]) || id}'`).join(', ');
      const problems = [];
      if (result.missing.length) problems.push(`Main form(s) ${names(result.missing)} are missing; re-run the build`);
      if (result.extras.length) {
        problems.push(exactMainForms
          ? `Main form(s) ${names(result.extras)} are outside the list, which app.mainFormsOnUpdate "exact" takes out of the app \u2014 re-run the build with --allow-destructive`
          : `Main form(s) ${names(result.extras)} are outside the list; an existing app keeps forms it already offered \u2014 `
            + `remove them in Maker (app designer -> ${table} -> Forms) or list them`);
      }
      add('app-main-forms', table, problems.length === 0, problems.join('; '));
    }
  }
  });

  // app.theme (Preview): checked only when the spec declares it (an omitted theme is not managed, so nothing is read). `live`
  // is the saved and resolved API state with nothing pending publication - not proof of what a browser paints.
  if (spec.app && spec.app.theme !== undefined) {
    plan.section(async ({ add }) => {
      let states;
      try {
        if (typeof read.appTheme !== 'function') throw new Error('the app theme reader is unavailable');
        states = await read.appTheme(spec);
        if (!Array.isArray(states) || !states.length) throw new Error('the app theme reader returned no result');
      } catch (error) {
        add('app-theme', 'app.theme', false, `could not be read: ${(error && error.message) || error} \u2014 unverified, not proven correct`);
        return;
      }
      for (const entry of states) {
        const state = entry && entry.state;
        let detail;
        if (state === 'live') detail = 'saved and resolved (API state, not render proof)';
        else if (state === 'pendingPublish') detail = `saved but not published yet${entry.reasons && entry.reasons.length ? ` (${entry.reasons.join(', ')})` : ''} \u2014 publish the app, then verify`;
        else if (state === 'mismatch') detail = `the app's theme differs from the spec${entry.code ? ` (${entry.code})` : ''} \u2014 re-run the build`;
        else detail = `unknown${entry && entry.code ? ` (${entry.code})` : ''} \u2014 unverified, not proven correct`;
        add('app-theme', (entry && entry.key) || 'app.theme', Boolean(entry && entry.ok === true && state === 'live'), detail);
      }
    });
  }
  return { sitemapXml };
}

module.exports = { registerAppShell };
