'use strict';
// The seam every build the CLI runs has (build-model-app.js): one publication barrier, with the requests of the build's client through the
// transport it gates (gateRequest). A new dashboard's create is sent only through that gate — its record entry is written and read back before
// the create leaves (host/dashboard-plain-publication.js) — so a build over a mock SDK with no gated client sends none. This gives a mock SDK
// the same seam: its dashboard push is the create POST the real SDK sends, with the artifact's name and description, through the gated client
// the build also reads the row back, publishes it and asks membership with; and a stand-in for the systemforms answers as the service does:
//   POST /systemforms                                             → 204, OData-EntityId naming the id
//   GET  /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished() → 200 the saved row | 404 0x80040217
//   GET  /systemforms(<id>)                                       → 200 the published row | 404 0x80040217 (never published)
//   POST /PublishXml                                              → 204, the saved layer of every id it names becomes the published one
// The mock must give a dashboard a GUID, as a real one has (the record keeps only GUIDs).
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;

// `rows`: formid → { saved, published } — a later build over the same organisation is given the same map. `fallback(req)` answers every
// request that is not one of the above (none: a 404).
function createGatedDashboards({ rows = new Map(), fallback } = {}) {
  const barrier = createPublicationBarrier();
  const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const absent = () => json(404, { error: { code: '0x80040217', message: 'systemform does not exist' } });
  const transport = async (req) => {
    const url = new URL(req.url);
    const method = String(req.method).toUpperCase();
    const raw = req.body == null ? '' : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (method === 'POST' && /\/systemforms$/i.test(url.pathname)) {
      const body = JSON.parse(raw);
      rows.set(body.formid, { saved: { ...body, objecttypecode: 'none' }, published: null });
      return { statusCode: 204, headers: { 'odata-entityid': `${API}/systemforms(${body.formid})` }, body: '' };
    }
    if (method === 'POST' && /\/PublishXml$/i.test(url.pathname)) {
      for (const r of rows.values()) if (raw.includes(r.saved.formid)) r.published = r.saved;
      return { statusCode: 204, headers: {}, body: '' };
    }
    const m = method === 'GET' && /\/systemforms\(([^)]+)\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?$/i.exec(url.pathname);
    if (m) {
      const r = rows.get(m[1]);
      const row = r && (m[2] ? r.saved : r.published);
      return row ? json(200, row) : absent();
    }
    return fallback ? fallback(req) : absent();
  };
  const request = barrier.gateRequest(transport);
  const client = createAzHttpClient(ORG, { getToken: () => 'x'.repeat(40), request, sleep: async () => {} });
  // The SDK's Dataverse client takes paths under the Web API root, as the real one does.
  const dataverse = { get: (p, ...r) => client.get(API + p, ...r), post: (p, ...r) => client.post(API + p, ...r) };

  // Gives `sdk` the client and a dashboard push that is that POST; `onPush(type, id)` is told of each dashboard push (the push of every
  // other artifact is the mock's own).
  function install(sdk, onPush = () => {}) {
    sdk.dataverse = dataverse;
    const defs = new Map();
    const create = sdk.createArtifact;
    sdk.createArtifact = (t, def) => { const art = create(t, def); if (t === 'dashboard') defs.set(art.id, def); return art; };
    const push = sdk.pushArtifact;
    sdk.pushArtifact = async (t, id, ...rest) => {
      if (t !== 'dashboard') return push(t, id, ...rest);
      onPush(t, id);
      const def = defs.get(id);
      await dataverse.post('/systemforms', { formid: id, name: def.name, ...(def.description ? { description: def.description } : {}), formxml: `<form><tabs><tab><labels><label description="${def.name}" languagecode="1033" /></labels></tab></tabs></form>`, type: 0 });
      return { type: t, id, saved: true, shipped: false, publish: { kind: 'notRequested' } };
    };
    return sdk;
  }
  return { barrier, request, rows, install, runOpts: { publicationBarrier: barrier, env: ORG } };
}

module.exports = { createGatedDashboards };
