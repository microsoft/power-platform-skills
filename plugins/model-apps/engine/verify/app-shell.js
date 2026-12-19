'use strict';
// Readers of the app's SiteMap XML and app shell: whether a subarea, dashboard or page is there.

const { liveNavEntries } = require('../features/app/sitemap-pages.js');
const { isDashboardLauncherUrl, subAreaTargetKey } = require('../features/app/sitemap-merge.js');

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
// True when the sitemap XML contains a `<tag ...>` start-tag whose attributes include every
// name="value" pair in `attrs` (order-independent, scoped to a single element). Used so icon/entity
// checks match on the intended element type rather than anywhere in the document.
function hasElement(xml, tag, attrs) {
  const re = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  const pairs = Object.entries(attrs);
  let m;
  while ((m = re.exec(xml)) !== null) {
    const startTag = m[0];
    if (pairs.every(([name, val]) => new RegExp(`\\b${escapeRe(name)}="${escapeRe(String(val))}"`, 'i').test(startTag))) return true;
  }
  return false;
}
// True when some `<SubArea ... DefaultDashboard="...">` in the sitemap points at `dashId`. Dataverse
// may store the GUID with braces and/or upper-cased, so compare normalized (braces stripped, lower).
function subareaHasDashboard(xml, dashId) {
  const norm = (s) => String(s).replace(/[{}]/g, '').toLowerCase();
  const target = norm(dashId);
  const re = /<SubArea\b[^>]*\bDefaultDashboard="([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) if (norm(m[1]) === target) return true;
  return false;
}
// The live nav entries pointing at dashboard `dashId`, read by the nav-entry walk (liveNavEntries below):
// only a `SubArea` element directly under SiteMap/Area/Group counts, never one in a comment, a CDATA
// section, a processing instruction or elsewhere in the document. None when the walk cannot account for
// the sitemap (fail-closed), so nothing unreadable can vouch for an entry.
function dashboardNavEntries(xml, dashId) {
  const live = liveNavEntries(xml);
  return (live && live.get(subAreaTargetKey({ type: 'DashBoard', dashboardId: dashId }))) || [];
}
// True when a nav entry pointing at `dashId` also carries the dashboard launcher Url, e.g.
//   <SubArea Id="ops" Url="/workplace/home_dashboards.aspx" DefaultDashboard="{280948EC-...}" ...>
// Read through the walk rather than by matching `<SubArea ...>` start tags in the raw text, which would take
// a decoy in a comment or outside navigation carrying the Url as the entry. The Url is compared
// XML-decoded, as the runtime and the designer read it (isDashboardLauncherUrl, sitemap-merge.js).
function subareaDashboardHasLauncher(xml, dashId) {
  return dashboardNavEntries(xml, dashId).some((e) => isDashboardLauncherUrl(e.url));
}
// True when some sitemap `<SubArea GenPageId="<id>">` in the XML binds this page id. Generative-page
// subareas store the id in the GenPageId attribute SPECIFICALLY (the vendored core reads that attribute; the retired v1
// bundle parsed /GenPageId="([0-9a-fA-F-]{36})"/), so match THAT attribute only - a decoy id elsewhere on the
// SubArea start-tag (e.g. Url, Id) must NOT satisfy the check. Braces stripped, case-insensitive.
function subareaHasGenPage(xml, genPageId) {
  const norm = (s) => String(s).replace(/[{}]/g, '').toLowerCase();
  const target = norm(genPageId);
  const re = /<SubArea\b[^>]*\bGenPageId="([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) if (norm(m[1]) === target) return true;
  return false;
}
// True when any appShell subarea targets this page key (via `s.page === key`), indicating the sitemap
// MUST carry a `<SubArea GenPageId="...">` binding for this page. An unreferenced (headless) page has
// no sitemap entry to verify, so the page-subarea check is only emitted when this returns true.
function appShellReferencesPage(spec, key) {
  for (const a of (spec.appShell && spec.appShell.areas) || [])
    for (const g of a.groups || [])
      for (const s of g.subAreas || []) if (s && s.page === key) return true;
  return false;
}

module.exports = { hasElement, subareaHasDashboard, dashboardNavEntries, subareaDashboardHasLauncher, subareaHasGenPage, appShellReferencesPage };
