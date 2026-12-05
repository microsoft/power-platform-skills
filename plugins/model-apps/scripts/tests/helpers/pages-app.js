'use strict';
// The app the page tests read: an app whose navigation names generative pages, served through the stand-in SDK the other
// runDownload tests use. Its own file, apart from page-swap.js, so an engine test can take it without reaching the command line.
const { currentReadSdk } = require('./app-membership-sdk.js');

// An app with the given pages in its navigation, served through the stand-in SDK the other runDownload tests use. `urls` adds a URL
// subarea for each text, in the app read and in its sitemap XML alike (an attribute value escaped as XML writes it).
function pagesApp(pageIds, { urls = [] } = {}) {
  const attr = (text) => text.replace(/[&<>"\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
  const APP_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
  const LAYER = 'c0ffee00-0000-4000-8000-00000000dddd';
  const xml = `<SiteMap><Area><Group>${pageIds.map((id, i) => `<SubArea GenPageId="${id}" Title="Title ${i}"/>`).join('')}<SubArea Entity="contoso_item"/>${urls.map((url, i) => `<SubArea Url="${attr(url)}" Title="Link ${i}"/>`).join('')}</Group></Area></SiteMap>`;
  const sdk = {
    fetchArtifact: async () => ({
      name: 'Pages App', description: '',
      siteMap: { areas: [{ title: 'M', groups: [{ title: 'G', subAreas: [
        ...pageIds.map((id, i) => ({ type: 'GenPage', genPageId: id, title: `Title ${i}` })),
        { type: 'Entity', entity: 'contoso_item' },
        ...urls.map((url, i) => ({ type: 'URL', url, title: `Link ${i}` })),
      ] }] }] },
    }),
    queryRecords: async (logical, opts) => {
      const filter = (opts && opts.filter) || '';
      if (logical === 'appmodule') {
        const m = filter.match(/uniquename eq '([^']+)'/);
        if (m) return m[1] === 'test_pages' ? [{ appmoduleid: APP_ID, appmoduleidunique: LAYER }] : [];
        return [{ appmoduleid: APP_ID, appmoduleidunique: LAYER, uniquename: 'test_pages' }];
      }
      if (logical === 'appmodulecomponent') return [{ objectid: '5111e0f2-0000-4000-8000-0000000000aa', componenttype: 62 }];
      if (logical === 'sitemap') return [{ sitemapxml: xml }];
      return [];
    },
    fetchEntityMetadata: async (logical) => ({ schemaName: logical, displayName: 'Item', primaryNameAttribute: `${String(logical).split('_')[0]}_name` }),
  };
  return { sdk: currentReadSdk(sdk, { appId: APP_ID, layerId: LAYER, sitemapXml: xml }), appId: APP_ID, appUnique: 'test_pages' };
}

module.exports = { pagesApp };
