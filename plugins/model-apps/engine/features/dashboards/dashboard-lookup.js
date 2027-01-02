'use strict';
// Which dashboards an environment holds for a spec: by solution membership, by name, and by a pinned id.
// Shared by build, verify and teardown, so all three bind the same dashboard. kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { odataLit } = require('../../contract/odata.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { FORM_GUID_RE } = require('../../contract/app-spec.js');
const { refusal } = require('../../support/refusal.js');
const { serviceFailure } = require('../../transport/retry-policy.js');
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// Which of `ids` (dashboard systemform ids) are components of the solution `solutionUniqueName`.
//
// A dashboard's only identity in an App Spec is its name, and Dataverse neither keeps names unique nor
// compares them exactly (it ignores case, most accents and trailing spaces), so a lookup by name can
// return other apps' dashboards too. Every dashboard the build creates is added to the app's solution
// (the dashboards phase below) - which makes membership the evidence of ownership that the name alone
// cannot give. Used by the build (which of several matches to reuse) and by teardown (which to delete).
//
// Returns a Set of bare lower-case ids, or null when there is no solution to ask: none named, a
// built-in container (it holds every unmanaged customization, so it proves nothing), or one that no
// longer exists. Throws when a read fails; each caller decides how to fail closed.
async function dashboardsInSolution(sdk, solutionUniqueName, ids) {
  if (!solutionUniqueName || isRestrictedSolution(solutionUniqueName)) return null;
  const bare = (g) => String(g == null ? '' : g).replace(/[{}]/g, '').toLowerCase();
  const sols = await familiesOf(sdk).records.queryRecords('solution', { select: ['solutionid'], filter: `uniquename eq '${odataLit(solutionUniqueName)}'`, top: 1 });
  const solId = sols && sols[0] && sols[0].solutionid;
  if (!solId) return null;
  const { odataGuid } = require('../../contract/odata-guid.js');
  const solutionId = odataGuid(solId).toLowerCase();
  const wanted = [...new Set((ids || []).filter((id) => id != null && id !== '').map((id) => odataGuid(id).toLowerCase()))];
  const members = new Set();
  // In chunks, so the OR-list - and the URL - stays bounded however many name matches there are
  // (findDashboardsByName reads them all). A component appears once per solution, so a chunk of 25
  // ids answers at most 25 rows and `top: 50` never truncates.
  for (let i = 0; i < wanted.length; i += 25) {
    const chunk = wanted.slice(i, i + 25);
    const rows = await familiesOf(sdk).records.queryRecords('solutioncomponent', {
      select: ['objectid'],
      filter: `_solutionid_value eq ${odataGuid(solutionId)} and componenttype eq ${COMPONENT_TYPE.dashboard} and (${chunk.map((id) => `objectid eq ${odataGuid(id)}`).join(' or ')})`,
      top: 50,
    });
    for (const r of rows || []) {
      const id = bare(r && r.objectid);
      if (id) members.add(id);
    }
  }
  return members;
}

// Every dashboard whose name matches `name` (Dataverse's comparison: case, most accents and trailing
// spaces ignored), as `[{ id, name }]`. The vendored `resolveArtifact('dashboard', { name })` reads ONE
// page - `top: 10` with no `$orderby`, so the server picks which ten - and with more matches than that
// the app's own dashboard can sort beyond it, leaving every ownership decision (reuse, check, delete)
// made without it. So a full page is re-read in full. A reader without resolveArtifact (verify's)
// always reads in full. This shared identity lookup can find a type-0 dashboard before its first publish (live-verified).
const DASHBOARD_LOOKUP_PAGE = 10;
async function findDashboardsByName(sdk, name) {
  if (typeof familiesOf(sdk).discovery.resolveArtifact === 'function') {
    const page = (await familiesOf(sdk).discovery.resolveArtifact('dashboard', { name })) || [];
    if (page.length < DASHBOARD_LOOKUP_PAGE) return page;
  }
  const rows = (await familiesOf(sdk).records.queryRecords('systemform', { select: ['formid', 'name'], filter: `type eq 0 and name eq '${odataLit(name)}'`, paginate: true })) || [];
  return rows.map((r) => ({ id: String(r.formid), name: String(r.name) }));
}

// The dashboard a downloaded spec's `dashboards[].dashboardId` pins - the one it was read from - as
// `{ id, name }`, or null when this environment has no row with that id (a spec downloaded from another
// environment, or a dashboard deleted since). A row that exists but is not a dashboard (systemform
// `type` 0) is a wrong pin and throws: pointing a nav entry at a form would break it. Shared by build,
// verify and teardown, so all three bind the same dashboard.
async function findPinnedDashboard(sdk, pin) {
  const { odataGuid } = require('../../contract/odata-guid.js');
  const id = String(pin === undefined || pin === null ? '' : pin).trim().replace(/^\{|\}$/g, '').toLowerCase();
  if (!FORM_GUID_RE.test(id)) return null;
  const rows = await familiesOf(sdk).records.queryRecords('systemform', { select: ['formid', 'name', 'type'], filter: `formid eq ${odataGuid(id)}`, top: 1 });
  const row = rows && rows[0];
  if (!row) return null;
  if (row.type !== undefined && row.type !== null && Number(row.type) !== 0) {
    throw refusal(`dashboardId ${id} is a type-${row.type} form, not a dashboard \u2014 correct the id, or remove it to find the dashboard by name`);
  }
  return { id: String(row.formid), name: String(row.name === undefined || row.name === null ? '' : row.name) };
}

/**
 * The dashboards the entry `name` of a spec is, as `[{ id, name }]`: what has its name (findDashboardsByName), or the one the last build from this folder
 * recorded for it (`recorded`, state/deployed-baseline.js recordedFor). A name is one text per language and is compared in the signed-in user's, so a dashboard
 * somebody named in that language was not found, a second one was made, and the app's navigation moved to it.
 *   - Nothing has the name: the recorded one, whatever it is called now. A build does not rename a dashboard, so it is used under that name.
 *   - Another one has the name: the recorded one where it still has it in some language (features/stored-texts.js recordedRows), else that other one, as before.
 *   - One recorded for another entry of the spec is never this one.
 * In the usual case the name finds the recorded one alone, and nothing more is asked (`recordedElsewhere`). Shared by build, verify and teardown, so all three bind the same dashboard.
 */
async function findOwnDashboards(sdk, name, recorded) {
  const named = await findDashboardsByName(sdk, name);
  return recordedElsewhere(recorded, named) ? withRecorded(sdk, name, recorded, named) : named;
}
const bare = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
/** Whether what the name found (`named`) leaves open which dashboard the entry is: the recorded one is not among it, or another entry's is. */
const recordedElsewhere = (recorded, named) => !!recorded && ((!!recorded.id && !named.some((d) => bare(d.id) === bare(recorded.id))) || named.some((d) => recorded.others.some((o) => bare(o.id) === bare(d.id))));

/** findOwnDashboards where recordedElsewhere says so. */
async function withRecorded(sdk, name, recorded, named) {
  const found = named.filter((d) => !recorded.others.some((o) => bare(o.id) === bare(d.id)));
  if (!recorded.id || found.some((d) => bare(d.id) === bare(recorded.id))) return found;
  if (found.length) {
    const [id] = await require('../stored-texts.js').recordedRows(sdk, { kind: 'dashboard', name, type: 0 }, found.map((d) => d.id), { id: recorded.id, others: [] });
    return bare(id) === bare(recorded.id) ? [{ id: recorded.id, name }] : found;
  }
  const row = await findPinnedDashboard(sdk, recorded.id);
  return row ? [row] : [];
}

/**
 * The dashboards the live navigation of `app` (its unique name) opens that are none of `known` (ids) and have none of `names` in any language: `[{ id, name }]`.
 * The build writes the navigation from the spec alone, so a dashboard it then makes takes the place of such an entry. Throws when that cannot be told.
 */
async function unknownNavigationDashboards(sdk, { app, known, names }) {
  const { fetchSitemap, liveNavEntries } = require('../app/sitemap-pages.js');
  const map = await fetchSitemap(sdk, app);
  // No app, or one an interrupted build left without a navigation, opens nothing.
  if (!map.ok && (map.reason === 'app-not-found' || map.reason === 'sitemap-component-not-found')) return [];
  const entries = map.ok ? liveNavEntries(map.xml) : null;
  if (!entries) throw serviceFailure(`the navigation of the app '${app}' could not be read (${map.detail || map.reason || 'it is not well-formed'}), so which dashboards it opens is not known`, { cause: map.cause });
  const out = [];
  for (const key of entries.keys()) {
    const id = key.startsWith('DashBoard:') ? key.slice('DashBoard:'.length) : '';
    const row = id && !known.has(id) ? await findPinnedDashboard(sdk, id) : null;
    if (!row) continue;
    const texts = names.length ? Object.values(await require('../stored-texts.js').readTexts(requestClientOf(sdk), 'dashboard', id, 'name')).map((text) => text.toLowerCase()) : [];
    if (!names.some((name) => texts.includes(name.toLowerCase()))) out.push(row);
  }
  return out;
}

module.exports = { dashboardsInSolution, findDashboardsByName, findPinnedDashboard, findOwnDashboards, recordedElsewhere, withRecorded, unknownNavigationDashboards };
