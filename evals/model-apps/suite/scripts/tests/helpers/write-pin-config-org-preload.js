'use strict';
// A `node --require` preload for the write-script pins (write-scripts-pinned.test.js): it swaps the az-token HTTP client
// (host/sdk-http-client.js) for one over the strict fake configuration org (fake-config-org.js), so a pinned case reaches the
// requests a script sends after sign-in — the success path, and a refused write — and not only the "no Azure CLI" stop.
//   WRITE_PIN_ORG = JSON {
//     solution?: options.solution for createConfigOrg (default ContosoSol 1.0.0.0, prefix contoso),
//     refuse?: { method, path, status, message }  answers that method on that path (below /api/data/v9.x, query left off) with
//              the status and a Dataverse error body, e.g. { "error": { "code": "0x80040203", "message": "<message>" } }
//   }
// Same shape as fake-connection-reference-preload.js, which refuses only connection references; this one is for any path.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const http = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createConfigOrg } = require(path.join(__dirname, 'fake-config-org.js'));

const scenario = JSON.parse(process.env.WRITE_PIN_ORG || '{}');
// The fake registers `publisher` only through options.tables (its EntitySetName defaults to `publishers`), and the SDK reads that
// entity set name before it queries publishers, so it is registered here.
const solution = scenario.solution || { uniqueName: 'ContosoSol', version: '1.0.0.0', prefix: 'contoso' };
const org = createConfigOrg({
  solution,
  tables: [{ logicalName: 'publisher', objectTypeCode: 7101, duplicateDetectionEnabled: false }],
});

const realCreate = http.createAzHttpClient;
http.createAzHttpClient = (env, deps = {}) => realCreate(env, {
  ...deps,
  getToken: () => 'test-token-0123456789abcdef',
  sleep: async () => {},
  request: async (req) => {
    const where = new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d/, '');
    const r = scenario.refuse;
    if (r && String(req.method).toUpperCase() === r.method && where === r.path) {
      return { statusCode: r.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: r.message } }) };
    }
    // Two answers the strict fake does not model, given here the way Dataverse gives them, so provision-solution reaches its
    // write: the "first customizable publisher" fallback (publishers filtered on `isreadonly`), and the solution create itself
    // (204 with the new row's address in OData-EntityId). See:
    // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api
    const method = String(req.method).toUpperCase();
    if (method === 'GET' && where === '/publishers' && /isreadonly/.test(req.url)) {
      const pub = [...org.sets.get('publishers').values()][0];
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [{ publisherid: pub.publisherid, uniquename: pub.uniquename, customizationprefix: pub.customizationprefix }] }) };
    }
    if (method === 'POST' && where === '/solutions') {
      // A solution whose unique name is already taken is refused, as Dataverse refuses a duplicate key on create: 412 with the
      // DuplicateRecord code. See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
      const taken = String(solution.uniqueName).toLowerCase();
      const asked = String((JSON.parse(String(req.body || '{}')).uniquename) || '').toLowerCase();
      if (asked === taken) {
        return { statusCode: 412, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040237', message: 'A record with matching key values already exists.' } }) };
      }
      return { statusCode: 204, headers: { 'odata-entityid': `${org.origin}/api/data/v9.0/solutions(5a1e0000-0000-4000-8000-000000000001)` }, body: '' };
    }
    return org.request(req);
  },
});
