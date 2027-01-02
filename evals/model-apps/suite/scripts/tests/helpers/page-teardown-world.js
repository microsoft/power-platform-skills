'use strict';
// A stand-in environment for a teardown of an app with generative pages, preview or apply (host/sdk-teardown.js runTeardown,
// engine/teardown/preview.js previewTeardown): the app, its page manifest (a web resource), the pages in their saved layer, the
// app's navigation, an icon web resource and the solution. Every call the run makes is noted in `calls` (`<method>:<what>`), and
// handed to `mark` as it is made, so a test can place each send in the run's microtask schedule. Deletes change the state, so a
// run's own reads after a delete see it, as Dataverse's would.
//
// A page's delete answers what `pageDelete(id)` says: nothing is a delete; 'absent' is the 404 a page already gone answers (the page
// is removed first, so the read that confirms it finds none); an Error is thrown as it is.
const { isFormScan, noFormRows } = require('./form-scan.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP_UNIQUE = 'contoso_pages';
const MANIFEST = `${APP_UNIQUE}_pagemanifest`;
const ICON = `${APP_UNIQUE}_icon`;
const APP_ID = '33333333-3333-4333-8333-333333333333';
const LAYER = '44444444-4444-4444-8444-444444444444';
const SITEMAP = '55555555-5555-4555-8555-555555555555';
const PAGES_STEP = 'generative pages proven for this app';

const pageSpec = () => ({
  solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' },
  app: { name: 'Contoso Pages', uniqueName: APP_UNIQUE },
  pages: [{ key: 'overview', name: 'Overview' }, { key: 'detail', name: 'Detail' }],
});
const navigationXml = (ids) => `<SiteMap><Area><Group>${ids.map((id) => `<SubArea GenPageId="${id}" />`).join('')}</Group></Area></SiteMap>`;
const notFound = () => Object.assign(new Error('HTTP 404 Not Found: uxagentproject does not exist'), { statusCode: 404 });

/**
 * @param {{ pages?: Array<{ id: string, name: string }>, manifest?: Array<{ key: string, name: string, pageId: string }> | null,
 *   navigation?: string[], pageDelete?: (id: string) => (undefined | 'absent' | Error), mark?: (what: string) => void }} [options]
 */
function pageWorld({ pages = [], manifest = null, navigation = [], pageDelete = () => undefined, mark = () => undefined } = {}) {
  const state = {
    app: true,
    pages: new Map(pages.map((p) => [p.id.toLowerCase(), p])),
    resources: new Map([[ICON, 'wr-icon'], ...(manifest ? [[MANIFEST, 'wr-manifest']] : [])]),
    solution: true,
  };
  const calls = [];
  const note = (what) => { calls.push(what); mark(what); };
  const manifestContent = Buffer.from(JSON.stringify({ schemaVersion: 1, pages: manifest || [] }), 'utf8').toString('base64');
  const sdk = {
    resolveArtifact: async (kind, identity) => {
      note(`resolve:${kind}`);
      if (kind === 'app') return state.app ? [{ id: APP_ID, name: 'Contoso Pages', appModuleIdUnique: LAYER }] : [];
      if (kind === 'webResource') {
        const id = state.resources.get(String(identity.name).toLowerCase());
        return id ? [{ id, name: identity.name }] : [];
      }
      if (kind === 'solution') return state.solution ? [{ id: 'sol-1', name: 'ContosoPages' }] : [];
      return [];
    },
    deleteAppCascade: async () => { note('delete:app'); state.app = false; return { success: true, deleted: [], failures: [] }; },
    queryRecords: async (entity) => {
      note(`query:${entity}`);
      if (entity === 'webresource') return state.resources.has(MANIFEST) ? [{ webresourceid: 'wr-manifest', content: manifestContent }] : [];
      if (entity === 'appmodule') return state.app ? [{ appmoduleid: APP_ID, appmoduleidunique: LAYER, uniquename: APP_UNIQUE }] : [];
      if (entity === 'appmodulecomponent') return state.app ? [{ objectid: SITEMAP, componenttype: 62 }] : [];
      if (entity === 'sitemap') return state.app ? [{ sitemapxml: navigationXml(navigation) }] : [];
      return [];
    },
    dataverse: {
      get: async (url) => {
        note(`get:${url.split('?')[0]}`);
        if (isFormScan(url)) return noFormRows();
        if (url.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) {
          const asked = (url.match(/uxagentprojectid eq [0-9a-f-]{36}/gi) || []).map((c) => c.slice('uxagentprojectid eq '.length).toLowerCase());
          const rows = asked.filter((id) => state.pages.has(id)).map((id) => ({ uxagentprojectid: state.pages.get(id).id, name: state.pages.get(id).name, componentstate: 0 }));
          return { status: 200, body: { value: rows } };
        }
        if (url.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: state.app ? [{ appmoduleid: APP_ID, appmoduleidunique: LAYER, componentstate: 1 }] : [] } };
        if (url.startsWith('/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple')) return { status: 200, body: { value: state.app ? [{ sitemapid: SITEMAP, sitemapnameunique: APP_UNIQUE, sitemapxml: navigationXml(navigation), componentstate: 1 }] : [] } };
        throw new Error(`unexpected test read: ${url}`);
      },
    },
    deleteRemoteArtifact: async (type, id) => {
      note(`delete:${type}:${id}`);
      const answer = pageDelete(id);
      if (answer instanceof Error) throw answer;
      state.pages.delete(String(id).toLowerCase());
      if (answer === 'absent') throw notFound();
    },
    deleteWebResource: async (id) => {
      note(`delete:webresource:${id}`);
      for (const [name, rid] of state.resources) if (rid === id) state.resources.delete(name);
    },
    deleteSolution: async () => { note('delete:solution'); state.solution = false; },
  };
  return { sdk, state, calls };
}

// A ticker that queues itself once per microtask turn, so a mark says how many turns ran before it (scripts/tests/teardown/teardown-plan-schedule.test.js).
function ticking() {
  let ticks = 0;
  let running = true;
  const spin = () => { if (running) { ticks += 1; queueMicrotask(spin); } };
  queueMicrotask(spin);
  const marks = [];
  return { mark: (what) => marks.push(`${what}@${ticks}`), stop: () => { running = false; }, marks };
}

module.exports = { ENV, APP_UNIQUE, MANIFEST, PAGES_STEP, pageSpec, pageWorld, ticking };
