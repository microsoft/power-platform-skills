'use strict'; // @test area=build layer=root kind=behaviour
// REAL-BUNDLE tests for rewriting an existing app's sitemap (AB#6726727).
//
// Reported: an unrelated edit to an app rebuilt its designer-made dashboard entry
//   <SubArea Id="ops_dashboard" Url="/workplace/home_dashboards.aspx" DefaultDashboard="…" Client="All,Web" AvailableOffline="false">
// as a brand-new one
//   <SubArea Id="sub_0_0_0" DefaultDashboard="…" ResourceId="SitemapDesigner.NewSubArea" Client="All,Outlook,…" Sku="…" AvailableOffline="true" PassParams="false">
// and the dashboard's icon became a placeholder. The runtime shows the dashboard glyph only for a
// subarea whose Url is the dashboard launcher, and the SDK serializes a node that arrives without its
// fetched `bag` from scratch — which is what every existing-app build handed it.
//
// These drive the real `appDef`, the real `adoptLiveSitemap` and the real vendored SDK over a fake
// Dataverse, and read the sitemap XML the SDK actually writes.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { appDef } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { adoptLiveSitemap, chromeByTargetKey, describeSitemapNotes } = require('../../../../../../plugins/model-apps/engine/features/app/sitemap-merge.js');
const { subareaDashboardHasLauncher, subareaHasDashboard } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const { deployedIdsFor } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');

const BUNDLE = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js');
const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE = 'new_eventcenter';
const APP_IDUNIQUE = '33333333-3333-3333-3333-333333333333';
const TABLE_METADATA_ID = '22222222-2222-2222-2222-222222222222';
const SITEMAP_ID = '55555555-5555-5555-5555-555555555555';
const DASH = '280948ec-7bbb-5279-b106-2bdd09451a3a';
const PAGE_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

// The designer-made entry, with the formatting Dataverse really uses: a braced upper-case GUID and a
// second-language title the App Spec cannot express.
const LEGACY_DASHBOARD_TAG = `<SubArea Id="ops_dashboard" Url="/workplace/home_dashboards.aspx" DefaultDashboard="{${DASH.toUpperCase()}}" Client="All,Web" AvailableOffline="false">`;
const deployedXml = ({ dashTitle = 'Event operations', dashTag = LEGACY_DASHBOARD_TAG } = {}) =>
  '<SiteMap IntroducedVersion="7.0.0.0">'
  + '<Area Id="area_ops" ShowGroups="true" ResourceId="Contoso.AreaRes"><Titles><Title LCID="1033" Title="Operations" /><Title LCID="1036" Title="Opérations" /></Titles>'
  + '<Group Id="grp_main" ResourceId="Contoso.GroupRes" IsProfile="false"><Titles><Title LCID="1033" Title="Main" /></Titles>'
  + `${dashTag}<Titles><Title LCID="1033" Title="${dashTitle}" /><Title LCID="1036" Title="Opérations (FR)" /></Titles></SubArea>`
  + '<SubArea Id="feedback_sub" Entity="new_feedback" Client="All,Web" AvailableOffline="false" ResourceId="Contoso.FeedbackRes"><Titles><Title LCID="1033" Title="Feedback" /></Titles></SubArea>'
  + '</Group></Area></SiteMap>';

const tempDirs = [];
test.after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

/** A real SDK over a fake Dataverse whose app carries `xml` as its sitemap. */
async function freshSdk(xml) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-adopt-'));
  tempDirs.push(dir);
  const written = [];
  const appRow = () => ({ appmoduleid: APP_ID, appmoduleidunique: APP_IDUNIQUE, name: 'Event Center', uniquename: APP_UNIQUE, description: '' });
  const sitemapRow = () => ({ sitemapid: SITEMAP_ID, sitemapnameunique: APP_UNIQUE, sitemapxml: xml, '@odata.etag': 'W/"1"' });
  const httpClient = {
    get: async (url) => {
      const m = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
      if (m) return { status: 200, headers: {}, body: { LogicalName: m[1], MetadataId: TABLE_METADATA_ID, EntitySetName: `${m[1]}s` } };
      if (/\/appmodulecomponents/.test(url)) {
        const wantsSitemap = /componenttype(%20| )eq(%20| )62/.test(url);
        return { status: 200, headers: {}, body: { value: wantsSitemap ? [{ objectid: SITEMAP_ID, componenttype: 62 }] : [{ objectid: TABLE_METADATA_ID, componenttype: 1 }] } };
      }
      if (/\/sitemaps/.test(url)) {
        const multi = /RetrieveUnpublishedMultiple/i.test(url) || /\/sitemaps\?/.test(url);
        return { status: 200, headers: { etag: 'W/"1"' }, body: multi ? { value: [sitemapRow()] } : sitemapRow() };
      }
      if (/\/appmodules/.test(url)) {
        const multi = /RetrieveUnpublishedMultiple/i.test(url) || /\/appmodules\?/.test(url);
        return { status: 200, headers: { etag: 'W/"1"' }, body: multi ? { value: [appRow()] } : appRow() };
      }
      if (/\/roles/.test(url)) return { status: 200, headers: {}, body: { value: [{ roleid: '66666666-6666-6666-6666-666666666666' }] } };
      // The SDK checks that every generative page a sitemap names exists before it pushes the app (`RetrieveUnpublishedMultiple` of the page rows): the one page these tests use does.
      if (/\/uxagentprojects\//.test(url)) return { status: 200, headers: {}, body: { value: [{ uxagentprojectid: PAGE_ID }] } };
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async (url, body) => {
      if (/\/sitemaps\b/.test(url) && body && body.sitemapxml) written.push(String(body.sitemapxml));
      // The SDK mints the app's appmoduleid and refuses an answer naming another one: the create is answered with the id it sent.
      return { status: 204, headers: { 'odata-entityid': `https://x/y(${(body && body.appmoduleid) || APP_ID})` }, body: {} };
    },
    patch: async (url, body) => {
      if (/\/sitemaps\(/.test(url) && body && body.sitemapxml) written.push(String(body.sitemapxml));
      return { status: 204, headers: {}, body: {} };
    },
    delete: async () => ({ status: 204, headers: {}, body: {} }),
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
  await sdk.initWorkspace();
  return { sdk, lastXml: () => written[written.length - 1] || '' };
}

// The downloaded spec's view of that app, with one unrelated edit: a vector icon on Feedback.
const specFor = ({ dashTitle = 'Event operations', feedbackIcon } = {}) => ({
  solution: { uniqueName: 'EventCenter', publisherPrefix: 'new' },
  app: { name: 'Event Center', uniqueName: APP_UNIQUE },
  appShell: { areas: [{ label: 'Operations', groups: [{ label: 'Main', subAreas: [
    { dashboard: 'Command Center - Event operations', title: dashTitle },
    { entity: 'new_feedback', title: 'Feedback', ...(feedbackIcon ? { vectorIcon: feedbackIcon } : {}) },
  ] }] }] },
});
const CREATED = { dashboards: { 'Command Center - Event operations': DASH } };

/** What the build does for an existing app: fetch, appDef, re-attach, write, push. */
async function rebuild(xml, spec, opts = {}, created = CREATED) {
  const { sdk, lastXml } = await freshSdk(xml);
  await sdk.fetchArtifact('app', APP_ID);
  const live = await sdk.getArtifact('app', APP_ID);
  const { siteMap, notes } = adoptLiveSitemap(appDef(spec, created).siteMap, live.siteMap, opts);
  await sdk.updateElement('app', APP_ID, '/siteMap', siteMap);
  await sdk.pushArtifact('app', APP_ID);
  return { xml: lastXml(), notes };
}
const tagOf = (xml, re) => ((xml.match(/<SubArea\b[^>]*>/g) || []).find((t) => re.test(t)) || '');

test('REAL BUNDLE: an unrelated edit leaves a designer-made dashboard entry byte-for-byte as it was', async () => {
  const { xml } = await rebuild(deployedXml(), specFor({ feedbackIcon: '$webresource:new_feedback.svg' }));
  assert.ok(xml, 'a sitemap was written');
  assert.ok(xml.includes(`${LEGACY_DASHBOARD_TAG}<Titles><Title LCID="1033" Title="Event operations" /><Title LCID="1036" Title="Opérations (FR)" /></Titles></SubArea>`),
    `the dashboard entry must round-trip unchanged:\n${xml}`);
  assert.doesNotMatch(xml, /SitemapDesigner\.NewSubArea|sub_0_0_0/, 'no node was rebuilt from scratch');
  // The edit itself landed, on the entry's own node, keeping everything else that node carried.
  const feedback = tagOf(xml, /Entity="new_feedback"/);
  assert.match(feedback, /Id="feedback_sub"/);
  assert.match(feedback, /VectorIcon="\$webresource:new_feedback\.svg"/);
  assert.match(feedback, /ResourceId="Contoso\.FeedbackRes"/);
  assert.match(feedback, /AvailableOffline="false"/);
  // Areas and groups keep their ids, attributes and other-language titles too.
  assert.match(xml, /<Area Id="area_ops" ShowGroups="true" ResourceId="Contoso\.AreaRes"><Titles><Title LCID="1033" Title="Operations" \/><Title LCID="1036" Title="Opérations" \/><\/Titles>/);
  assert.match(xml, /<Group Id="grp_main" ResourceId="Contoso\.GroupRes" IsProfile="false">/);
  assert.ok(subareaHasDashboard(xml, DASH) && subareaDashboardHasLauncher(xml, DASH), 'verify passes the entry');
});

test('REAL BUNDLE: an entry an earlier build wrote without the launcher Url gets it back', async () => {
  // The damaged shape from the report. Verify's new check fails it; a rebuild repairs it in place.
  const damaged = `<SubArea Id="sub_0_0_0" DefaultDashboard="${DASH}" ResourceId="SitemapDesigner.NewSubArea" Client="All,Outlook,OutlookLaptopClient,OutlookWorkstationClient,Web" Sku="All,OnPremise,Live,SPLA" AvailableOffline="true" PassParams="false">`;
  const before = deployedXml({ dashTag: damaged });
  assert.ok(subareaHasDashboard(before, DASH) && !subareaDashboardHasLauncher(before, DASH), 'precondition: verify now FAILS the damaged entry');
  const { xml } = await rebuild(before, specFor());
  const tag = tagOf(xml, /DefaultDashboard=/);
  assert.match(tag, /Id="sub_0_0_0"/, 'the same node, not a replacement');
  assert.match(tag, /Url="\/workplace\/home_dashboards\.aspx"/);
  assert.ok(subareaDashboardHasLauncher(xml, DASH));
});

test('REAL BUNDLE: a fresh app\u2019s dashboard entry is written the way the designer writes one', async () => {
  const { sdk, lastXml } = await freshSdk('<SiteMap></SiteMap>');
  const def = appDef(specFor(), CREATED, { iconWebResourceId: '77777777-7777-7777-7777-777777777777' });
  const art = await sdk.createArtifact('app', def);
  await sdk.pushArtifact('app', art.id);
  const xml = lastXml();
  assert.match(tagOf(xml, /DefaultDashboard=/), /Url="\/workplace\/home_dashboards\.aspx"/);
  assert.ok(subareaDashboardHasLauncher(xml, DASH));
});

test('REAL BUNDLE: a nav title renamed in the designer after the download is kept, not reverted', async () => {
  // Downloaded as 'Command Center - Event operations', renamed to 'Event operations' in the designer,
  // then an unrelated edit is built from the stale spec.
  const stale = specFor({ dashTitle: 'Command Center - Event operations', feedbackIcon: '$webresource:new_feedback.svg' });
  const baseline = specFor({ dashTitle: 'Command Center - Event operations' });
  const { xml, notes } = await rebuild(deployedXml({ dashTitle: 'Event operations' }), stale, { baseChrome: chromeByTargetKey(baseline, CREATED) });
  assert.match(xml, /<Title LCID="1033" Title="Event operations" \/>/, 'the designer rename survives');
  assert.doesNotMatch(xml, /Command Center - Event operations/);
  const lines = describeSitemapNotes(notes);
  assert.ok(lines.some((l) => /kept the environment's title 'Event operations'/.test(l)), JSON.stringify(lines));
  // Without a baseline the spec wins — and the build says so rather than doing it silently.
  const noBase = await rebuild(deployedXml({ dashTitle: 'Event operations' }), stale);
  assert.match(noBase.xml, /Title="Command Center - Event operations"/);
  assert.ok(describeSitemapNotes(noBase.notes).some((l) => /title changes from 'Event operations' to the spec's 'Command Center - Event operations'/.test(l)));
});

test('REAL BUNDLE: a title the spec itself changes is applied, with nothing to report', async () => {
  const baseline = specFor();
  const edited = specFor({ dashTitle: 'Live operations' });
  const { xml, notes } = await rebuild(deployedXml(), edited, { baseChrome: chromeByTargetKey(baseline, CREATED) });
  assert.match(xml, /<Title LCID="1033" Title="Live operations" \/><Title LCID="1036" Title="Opérations \(FR\)" \/>/, 'patched in place; the French title stays');
  assert.deepStrictEqual(describeSitemapNotes(notes), []);
});

// The SDK only PATCHES an existing <Titles> on a node that has a bag, and reads an empty typed title as
// "no edit" — so a title added to an entry that had none, or removed from one that had it, must be
// reconciled in the adopted bag, or it would silently not happen (it did happen on the bag-less path).
// A title is removed only when the spec's baseline shows the author took it out: a spec that merely
// says nothing about the title never clears one (nav-titles-base-language-real-bundle.test.js).
test('REAL BUNDLE: a title added to an entry that had none is written; one the baseline shows the author took out gives way to the name of what the entry opens, other languages kept', async () => {
  const untitled = '<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_ops" ResourceId="Contoso.AreaRes"><Titles><Title LCID="1033" Title="Operations" /></Titles>'
    + '<Group Id="grp_main"><Titles><Title LCID="1033" Title="Main" /></Titles>'
    + `${LEGACY_DASHBOARD_TAG}<Titles><Title LCID="1033" Title="Event operations" /></Titles></SubArea>`
    + '<SubArea Id="feedback_sub" Entity="new_feedback" Client="All,Web" /></Group></Area></SiteMap>';
  const added = await rebuild(untitled, specFor());
  assert.match(tagOf(added.xml, /Entity="new_feedback"/), /Id="feedback_sub"/);
  assert.match(added.xml, /<SubArea Id="feedback_sub" Entity="new_feedback" Client="All,Web"><Titles><Title LCID="1033" Title="Feedback" \/><\/Titles><\/SubArea>/, added.xml);

  const spec = specFor();
  delete spec.appShell.areas[0].groups[0].subAreas[0].title; // the dashboard entry's title removed
  const removed = await rebuild(deployedXml(), spec, { baseChrome: chromeByTargetKey(specFor(), CREATED) });
  const dash = removed.xml.slice(removed.xml.indexOf(LEGACY_DASHBOARD_TAG), removed.xml.indexOf('</SubArea>', removed.xml.indexOf(LEGACY_DASHBOARD_TAG)));
  assert.match(dash, /<Title LCID="1033" Title="Command Center - Event operations" \/>/, 'the title at the SDK\u2019s language is the name of the dashboard');
  assert.match(dash, /<Title LCID="1036" Title="Opérations \(FR\)" \/>/, 'another language\u2019s title is not the spec\u2019s to drop');

  // With no baseline nothing shows the spec ever stated the title: it says nothing about it, so it stays, with the other language beside it.
  const kept = await rebuild(deployedXml(), spec);
  const keptDash = kept.xml.slice(kept.xml.indexOf(LEGACY_DASHBOARD_TAG), kept.xml.indexOf('</SubArea>', kept.xml.indexOf(LEGACY_DASHBOARD_TAG)));
  assert.match(keptDash, /<Title LCID="1033" Title="Event operations" \/><Title LCID="1036" Title="Opérations \(FR\)" \/>/, keptDash);
  assert.ok(describeSitemapNotes(kept.notes).some((l) => /^nav entry "Event operations": kept the environment's title 'Event operations' \u2014 the spec has none for it/.test(l)), JSON.stringify(describeSitemapNotes(kept.notes)));
});

test('REAL BUNDLE: renaming the dashboard in the spec, as the build asks, keeps the baseline lined up', async () => {
  // Downloaded (pinned) as 'Command Center - Event operations'; renamed in the designer; the author then
  // follows the build's warning and renames it in the spec too. The baseline still names it by the old
  // name, so only the id the download recorded can line its nav entry up with the live one.
  const PINNED = (s) => { s.dashboards = [{ name: s.appShell.areas[0].groups[0].subAreas[0].dashboard, dashboardId: DASH, tiles: [{ type: 'list', entity: 'account', viewId: 'v1' }] }]; return s; };
  const downloaded = PINNED(specFor({ dashTitle: 'Command Center - Event operations' }));
  const baseline = { ...downloaded, __deployedIds: deployedIdsFor(downloaded, { fromSpec: true }) };
  const renamed = PINNED(specFor({ dashTitle: 'Command Center - Event operations' }));
  renamed.appShell.areas[0].groups[0].subAreas[0].dashboard = 'Event operations';
  renamed.dashboards[0].name = 'Event operations';
  const created = { dashboards: { 'Event operations': DASH } }; // what this build resolved (by the pin)
  const { sdk, lastXml } = await freshSdk(deployedXml({ dashTitle: 'Event operations' }));
  await sdk.fetchArtifact('app', APP_ID);
  const live = await sdk.getArtifact('app', APP_ID);
  const { siteMap } = adoptLiveSitemap(appDef(renamed, created).siteMap, live.siteMap, { baseChrome: chromeByTargetKey(baseline, created) });
  await sdk.updateElement('app', APP_ID, '/siteMap', siteMap);
  await sdk.pushArtifact('app', APP_ID);
  assert.match(lastXml(), /<Title LCID="1033" Title="Event operations" \/>/, 'the designer\u2019s nav title is kept');
  assert.doesNotMatch(lastXml(), /Command Center - Event operations/);
});

test('REAL BUNDLE: a spec downloaded from another environment lines up by the ids the build resolved HERE', async () => {
  // Its pin names the other environment's dashboard, which does not exist here, so the build fell back
  // to the name and resolved DASH — and the baseline it wrote records DASH, not the pin. Recording the
  // pin would line the entry up with nothing, and the next build would revert the designer's rename.
  const FOREIGN = 'ffffffff-1111-2222-3333-444444444444';
  const pinned = () => {
    const s = specFor({ dashTitle: 'Command Center - Event operations' });
    s.dashboards = [{ name: 'Command Center - Event operations', dashboardId: FOREIGN, tiles: [{ type: 'list', entity: 'account', viewId: 'v1' }] }];
    return s;
  };
  const applied = pinned();
  const baseline = { ...applied, __deployedIds: deployedIdsFor(applied, { created: CREATED }) };
  assert.deepStrictEqual(baseline.__deployedIds.dashboards, { 'Command Center - Event operations': DASH });
  const { xml, notes } = await rebuild(deployedXml({ dashTitle: 'Event operations' }), pinned(), { baseChrome: chromeByTargetKey(baseline, CREATED) });
  assert.match(xml, /<Title LCID="1033" Title="Event operations" \/>/, 'the designer\u2019s rename is kept');
  assert.ok(describeSitemapNotes(notes).some((l) => /kept the environment's title 'Event operations'/.test(l)));
});

test('REAL BUNDLE: a group the spec gives no label keeps its title, with its description still ahead of its entries', async () => {
  // A group an earlier build created (so it corresponds by its id) that the designer gave a description.
  // Its label is not in the spec: its title stays, and the title and the description stay before the
  // subareas, where the sitemap schema requires them.
  const xml = '<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ShowGroups="true"><Titles><Title LCID="1033" Title="Operations" /></Titles>'
    + '<Group Id="group_0_0"><Titles><Title LCID="1033" Title="Main" /></Titles><Descriptions><Description LCID="1033" Description="Day-to-day work" /></Descriptions>'
    + `${LEGACY_DASHBOARD_TAG}<Titles><Title LCID="1033" Title="Event operations" /></Titles></SubArea>`
    + '<SubArea Id="feedback_sub" Entity="new_feedback" Client="All,Web"><Titles><Title LCID="1033" Title="Feedback" /></Titles></SubArea>'
    + '</Group></Area></SiteMap>';
  const spec = specFor();
  delete spec.appShell.areas[0].groups[0].label;
  const out = await rebuild(xml, spec);
  const group = out.xml.slice(out.xml.indexOf('<Group'), out.xml.indexOf('</Group>'));
  assert.match(group, /^<Group Id="group_0_0"><Titles><Title LCID="1033" Title="Main" \/><\/Titles><Descriptions><Description LCID="1033" Description="Day-to-day work" \/><\/Descriptions><SubArea Id="ops_dashboard"/, group);
  assert.ok(describeSitemapNotes(out.notes).some((l) => /^group "Main": kept the environment's title 'Main' \u2014 the spec has none for it/.test(l)), JSON.stringify(describeSitemapNotes(out.notes)));
});

// A generative page entry the spec gives no icon holds the page icon the platform gives it — the SDK writes it, as the app designer does — so a rebuild finds an icon live that neither the spec nor its
// baseline named, and used to say, on every rebuild of every app with a page, that it had KEPT the environment's icon, "changed there after this spec was last applied". That is not a change made in the
// designer. These tests ask the real bundle which icon that is, and hold the rebuild to saying nothing for it and still saying so for an icon a maker chose.
const { GENPAGE_DEFAULT_VECTOR_ICON } = require('../../../../../../plugins/model-apps/engine/features/app/genpage-subarea.js');
const PAGE_DEFAULT_ICON = '/_imgs/TableIconsFluentV9/document_one_page_sparkle.svg';
const CREATED_PAGE = { pages: { home: PAGE_ID } };
const pageSpec = (icon) => ({
  solution: { uniqueName: 'EventCenter', publisherPrefix: 'new' },
  app: { name: 'Event Center', uniqueName: APP_UNIQUE },
  pages: [{ key: 'home', name: 'Home' }],
  appShell: { areas: [{ label: 'Operations', groups: [{ label: 'Main', subAreas: [{ page: 'home', title: 'Home', ...(icon ? { vectorIcon: icon } : {}) }] }] }] },
});
// What an app the build made holds for the page entry: written by the SDK from the spec, no icon in it.
async function appWithPageEntry() {
  const { sdk, lastXml } = await freshSdk('<SiteMap></SiteMap>');
  const art = await sdk.createArtifact('app', appDef(pageSpec(), CREATED_PAGE, { iconWebResourceId: '77777777-7777-7777-7777-777777777777' }));
  await sdk.pushArtifact('app', art.id);
  return lastXml();
}
const pageTag = (xml) => tagOf(xml, /GenPageId=/);

test('REAL BUNDLE: a rebuild says nothing about the icon the platform gave a page entry that names none', async () => {
  const written = await appWithPageEntry();
  assert.match(pageTag(written), /VectorIcon="\/_imgs\/TableIconsFluentV9\/document_one_page_sparkle\.svg"/, 'the SDK wrote the default page icon on an entry whose spec names none');
  // The build's next run: the spec still names no icon, and its baseline (the spec as last applied) never did.
  for (const [what, opts] of [['with the baseline of the last apply', { baseChrome: chromeByTargetKey(pageSpec(), CREATED_PAGE) }], ['with no baseline', {}]]) {
    const { xml, notes } = await rebuild(written, pageSpec(), opts, CREATED_PAGE);
    assert.deepStrictEqual(describeSitemapNotes(notes), [], `${what}: nothing is said about the page icon`);
    assert.deepStrictEqual(notes, [], what);
    assert.strictEqual(pageTag(xml), pageTag(written), `${what}: and the entry is written exactly as it was`);
  }
});

// The plugin has to know which icon is the platform's, and nothing in the SDK's public surface says: it is a constant inside the bundle. So the one the plugin knows is held to what the real bundle writes, and a
// bundle that changes its default fails here instead of printing the warning again.
test('REAL BUNDLE: the default page icon the plugin knows is the one the SDK writes for a page entry that names none', async () => {
  const written = await appWithPageEntry();
  assert.strictEqual(GENPAGE_DEFAULT_VECTOR_ICON, /VectorIcon="([^"]*)"/.exec(pageTag(written))[1]);
  assert.strictEqual(GENPAGE_DEFAULT_VECTOR_ICON, PAGE_DEFAULT_ICON);
});

test('REAL BUNDLE: an icon a maker gave the page entry is kept, and the rebuild says so — and the default is written over by an icon the spec names', async () => {
  const written = await appWithPageEntry();
  const custom = '$webresource:contoso_home.svg';
  const designed = written.replace(PAGE_DEFAULT_ICON, custom);
  assert.notStrictEqual(designed, written, 'precondition: the designer changed the icon');
  const kept = await rebuild(designed, pageSpec(), { baseChrome: chromeByTargetKey(pageSpec(), CREATED_PAGE) }, CREATED_PAGE);
  assert.match(pageTag(kept.xml), /VectorIcon="\$webresource:contoso_home\.svg"/, 'the maker\u2019s icon survives the rebuild');
  const lines = describeSitemapNotes(kept.notes);
  assert.strictEqual(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0], /^nav entry "Home": kept the environment's vectorIcon '\$webresource:contoso_home\.svg' — it changed there after this spec was last applied or downloaded, and the spec still has \(none\)\./);
  // The spec names an icon: it replaces the default, and the edit the author made is not repeated back.
  const named = await rebuild(written, pageSpec('$webresource:contoso_new.svg'), { baseChrome: chromeByTargetKey(pageSpec(), CREATED_PAGE) }, CREATED_PAGE);
  assert.match(pageTag(named.xml), /VectorIcon="\$webresource:contoso_new\.svg"/);
  assert.deepStrictEqual(describeSitemapNotes(named.notes), []);
});
