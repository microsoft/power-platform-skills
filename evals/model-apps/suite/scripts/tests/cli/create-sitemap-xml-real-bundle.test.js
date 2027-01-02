'use strict'; // @test area=cli layer=root kind=behaviour
// The navigation an unnamed `apps.js create` records before its app is written (engine/features/app/create-sitemap-xml.js, profile
// `genpage-nav-1`) against the navigation the REAL vendored SDK writes for the same definition. The definition is the create's own
// (`appDefinition` in app-create.js) and the SDK pushes it over a fake Dataverse; what is compared is the UTF-8 of the `sitemapxml` the
// SDK puts in its `POST /sitemaps`, byte for byte. The healthy create checks the SDK's payload against the recorded XML and a rerun sends
// the recorded XML, so a bundle that serializes differently (a new default, another escape, another attribute order) fails here first.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { appDefinition } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'app-create.js'));
const { sitemapXml, SitemapProfileError, PROFILE, PROFILES } = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'app', 'create-sitemap-xml.js'));

const id = (n) => `${String(n).padStart(8, '0')}-d9cb-469f-a165-70867728950e`;
const SITEMAP_ID = '11111111-2222-3333-4444-555555555555';

// The `sitemapxml` of the SDK's `POST /sitemaps` for `def` in base language `lcid`, or undefined when the SDK wrote no navigation.
async function sdkNavigation(def, lcid) {
  const posts = [];
  const httpClient = {
    get: async (url) => {
      if (/uxagentprojects/.test(url)) return { status: 200, headers: {}, body: { value: def.siteMap.areas[0].groups[0].subAreas.map((s) => ({ uxagentprojectid: s.genPageId })) } };
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async (url, body) => {
      posts.push({ url, body });
      if (/\/sitemaps/.test(url)) return { status: 201, headers: {}, body: { sitemapid: body.sitemapid, '@odata.etag': 'W/"1"' } };
      return { status: 204, headers: { 'odata-entityid': `https://contoso.crm.dynamics.com/api/data/v9.2/appmodules(${body.appmoduleid})` }, body: {} };
    },
    patch: async () => ({ status: 204, headers: {}, body: {} }),
    delete: async () => ({ status: 204, headers: {}, body: {} }),
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('nav-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient, languageCode: lcid });
  await sdk.initWorkspace();
  const art = await sdk.createArtifact('app', def);
  // Only the navigation's POST matters; a later step of the push the fake does not model may fail.
  await sdk.pushArtifact('app', art.id).catch(() => {});
  // The navigation is POSTed to /sitemaps?$select=sitemapid (the SDK asks for the new row back).
  const nav = posts.find((p) => /\/sitemaps(\?|$)/.test(p.url));
  // The bytes as they leave: the body is JSON on the wire, so read the XML back out of its serialization.
  return nav && JSON.parse(JSON.stringify(nav.body)).sitemapxml;
}

const definition = (pages, viewIds = []) => appDefinition({ name: 'Account Metrics', description: '', uniqueName: 'account_metrics_d6b69259', pages, sitemapId: SITEMAP_ID, viewIds });
const same = (a, b) => Buffer.from(a, 'utf8').equals(Buffer.from(b, 'utf8'));

const CASES = {
  'markup, whitespace and CDATA-looking text are escaped as the SDK escapes them': [[{ id: id(1), title: 'It\'s "a" <b> & c\n\t\r ]]> &amp; &#x41;' }], 1033],
  'Unicode, a line separator and astral characters pass through as text': [[{ id: id(1), title: 'Café 日本語 \u2028 😀 Ωmega' }], 1041],
  'a page whose name could not be read is listed under its id, which is text and not an id': [[{ id: id(1), title: id(1) }, { id: id(2), title: `Report ${id(3).toUpperCase()}` }], 65535],
  'pages keep the order they were given, not their ids\' order': [[5, 3, 9, 1, 7].map((n) => ({ id: id(n), title: `Page ${n}` })), 1036],
  'spaces at either end are kept': [[{ id: id(1), title: '  spaced  ' }], 1],
  'an entry with no title has no titles': [[{ id: id(1), title: '' }, { id: id(2), title: 'Second' }], 3082],
  'the view pins are components, not navigation': [[{ id: id(1), title: 'Overview' }], 1033, [id(40)]],
};

for (const [name, [pages, lcid, viewIds]] of Object.entries(CASES)) {
  test(`genpage-nav-1 is the SDK's navigation: ${name} (LCID ${lcid})`, async () => {
    const def = definition(pages, viewIds);
    const sdk = await sdkNavigation(def, lcid);
    assert.equal(typeof sdk, 'string', 'the SDK wrote a navigation');
    const mine = sitemapXml(def.siteMap, lcid);
    assert.ok(same(sdk, mine), `bytes differ\nSDK : ${sdk}\nmine: ${mine}`);
    assert.deepEqual([...mine.matchAll(/GenPageId="([^"]+)"/g)].map((m) => m[1]), pages.map((p) => p.id), 'one entry per page, in order');
    assert.ok(mine.includes(`LCID="${lcid}"`) || pages.every((p) => p.title === ''), 'titled in the base language');
  });
}

test('a changed default is caught: the SDK writing another icon is not the profile, and the profile refuses such a definition', async () => {
  const def = definition([{ id: id(1), title: 'Overview' }]);
  const changed = JSON.parse(JSON.stringify(def));
  changed.siteMap.areas[0].groups[0].subAreas[0].vectorIcon = '/WebResources/contoso_icon.svg';
  const sdk = await sdkNavigation(changed, 1033);
  assert.equal(typeof sdk, 'string');
  assert.ok(!same(sdk, sitemapXml(def.siteMap, 1033)), 'the comparison sees one changed attribute');
  assert.throws(() => sitemapXml(changed.siteMap, 1033), SitemapProfileError, 'a key the profile does not serialize is refused, not dropped');
});

test('what XML cannot carry is refused before anything is written, and so is a language or profile the tool does not know', async () => {
  const def = definition([{ id: id(1), title: 'Bell \u0007' }]);
  assert.throws(() => sitemapXml(def.siteMap, 1033), /U\+0007/);
  assert.equal(await sdkNavigation(def, 1033), undefined, 'the SDK writes no navigation for it either');
  const ok = definition([{ id: id(1), title: 'Overview' }]).siteMap;
  for (const lcid of [0, -1, 65536, 1033.5, '1033', undefined]) assert.throws(() => sitemapXml(ok, lcid), SitemapProfileError, String(lcid));
  assert.deepEqual(PROFILES, [PROFILE]);
  assert.throws(() => sitemapXml(ok, 1033, 'genpage-nav-2'), SitemapProfileError);
});
