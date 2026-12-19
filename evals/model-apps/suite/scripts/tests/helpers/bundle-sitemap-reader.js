'use strict';
// The vendored SDK's OWN reader of an app's sitemap, run on any document: the app delete (`deleteAppCascade`) reads the app's sitemap
// and takes the generative pages it RETAINS from it - every SubArea's GenPageId at any depth, through the xmldom the bundle imports - or
// refuses the whole delete when the document is not one it can read. That reader is not exported, so this drives the real bundle
// through the delete over a fake Dataverse holding one app and one sitemap whose xml is the document, and answers what it decided:
//   { ok: true, any: [ids] }    the delete went ahead; `any` is what it retained (sorted, lower case)
//   { ok: false, why }          the delete was refused before anything was deleted, because of the document
// Any other outcome (a delete refused for another reason, a refusal after a delete was sent) is thrown: the fake is then wrong, not
// the document.
//
// The fake answers the reads the delete makes, as app-delete-real-bundle.test.js models them:
//   GET  /appmodules(<id>)?$select=...                                 the app, with its ETag
//   GET  appmodules/RetrieveUnpublishedMultiple(), appmodulecomponents  the current layer and its type-62 sitemap component
//   GET  /sitemaps/...RetrieveUnpublishedMultiple...                     the sitemap row: { sitemapid, sitemapnameunique, sitemapxml }
//   GET  /sitemaps(<id>)?$select=sitemapid                               its ROW token
//   POST $batch                                                          the atomic delete of both rows, answered 204 each
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { appSitemapLinkRows } = require('./app-sitemap-link-rows.js');

const BUNDLE = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js');
const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE_ID = '22222222-2222-2222-2222-222222222222';
const SITEMAP_ID = '33333333-3333-3333-3333-333333333333';
const APP_UNIQUE = 'co_oracle';
const ETAG = 'W/"1"';

// The refusals the bundle's sitemap reader makes, as its messages say them:
//   The app sitemap xml could not be parsed cleanly, so its generative-page children cannot be determined (<first problem>)
//   ... GenPageId ... (a GenPageId that is not a GUID, from the bundle's GUID check)
// and the one exception xmldom itself throws out of the parse rather than reporting it, on a CDATA section outside the root element:
//   Hierarchy request error: Unexpected node type 4 for parent node type 9
// It reaches the caller unwrapped, before any delete; the replaced build threw it on exactly the same documents.
const READER_REFUSAL = /could not be parsed cleanly|GenPageId|^Hierarchy request error: /;

// A multipart answer to the delete's change set, one 204 per Content-ID it sent (see app-delete-real-bundle.test.js, batchResponseFor).
function batchAnswer(body) {
  const ids = [...String(body).matchAll(/^Content-ID:\s*(\S+)/gim)].map((m) => m[1]);
  const lines = ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', ''];
  for (const id of ids) lines.push('--changesetresponse_x', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '', 'HTTP/1.1 204 No Content', '');
  lines.push('--changesetresponse_x--', '--batchresponse_x--', '');
  return lines.join('\r\n');
}

/**
 * One real SDK over the fake; `read(xml)` runs the delete on that document. `dispose()` removes its workspace folder.
 * `pluginRoot` is the model-apps plugin folder whose bundle reads (default: this checkout's); another build's folder is how the
 * documents that build refused are recorded (strict-xml-oracle.test.js, STRICT_XML_ORACLE_RECORD).
 */
async function bundleSitemapReader(pluginRoot) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(pluginRoot ? path.resolve(pluginRoot, 'scripts', 'host', 'sdk-bundle.js') : BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitemap-reader-'));
  let xml = '';
  let deletes = 0;
  const app = { appmoduleid: APP_ID, appmoduleidunique: APP_UNIQUE_ID, componentstate: 0, uniquename: APP_UNIQUE, name: 'Oracle', '@odata.etag': ETAG };
  const httpClient = {
    get: async (url) => {
      const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
      if (meta) return { status: 200, headers: {}, body: { LogicalName: meta[1], EntitySetName: `${meta[1]}s` } };
      const linked = appSitemapLinkRows(url, { apps: [app], components: [{ _appmoduleidunique_value: APP_UNIQUE_ID, objectid: SITEMAP_ID, componenttype: 62 }] });
      if (linked !== undefined) return { status: 200, headers: {}, body: { value: linked } };
      if (/\/appmodules\([^)]+\)/.test(url)) return { status: 200, headers: {}, body: app };
      if (/\/sitemaps\([^)]+\)/.test(url)) return { status: 200, headers: { etag: ETAG }, body: { '@odata.etag': ETAG, sitemapid: SITEMAP_ID } };
      if (url.includes('/sitemaps')) return { status: 200, headers: {}, body: { value: [{ '@odata.etag': ETAG, sitemapid: SITEMAP_ID, sitemapnameunique: APP_UNIQUE, sitemapxml: xml }] } };
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async () => ({ status: 204, headers: {}, body: {} }),
    patch: async () => ({ status: 204, headers: {}, body: {} }),
    delete: async () => { deletes += 1; return { status: 204, headers: {}, body: {} }; },
    put: async () => ({ status: 204, headers: {}, body: {} }),
    postRaw: async (url, body) => { deletes += 1; return { status: 200, headers: {}, body: batchAnswer(body) }; },
  };
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
  await sdk.initWorkspace();
  return {
    async read(document) {
      xml = document;
      const before = deletes;
      let result;
      try {
        result = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
      } catch (e) {
        if (deletes !== before) throw new Error(`the delete was refused after it sent a delete: ${e.message}`);
        if (!READER_REFUSAL.test(String(e && e.message))) throw new Error(`the delete was refused for another reason than the document: ${e && e.message}`);
        return { ok: false, why: String(e.message).split('\n')[0] };
      }
      if (!result || result.success !== true || !Array.isArray(result.retained)) throw new Error(`the delete answered ${JSON.stringify(result)}`);
      return { ok: true, any: [...new Set(result.retained.map((r) => String(r.id).toLowerCase()))].sort() };
    },
    dispose() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

module.exports = { bundleSitemapReader };
