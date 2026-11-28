'use strict';
// The one declared view the create-one tests make, and the environment port over the stateful fake Dataverse
// (scripts/tests/helpers/fake-dataverse.js) that they run it against.
const crypto = require('node:crypto');

const BASE = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const ENTITY = 'contoso_project';
const KEY = 'view:contoso_project:open-projects';
const BODY = {
  name: 'Open projects',
  returnedtypecode: ENTITY,
  querytype: 0,
  fetchxml: `<fetch><entity name="${ENTITY}"><attribute name="contoso_name"/></entity></fetch>`,
  layoutxml: '<grid name="resultset" object="10001" jump="contoso_name" select="1" icon="1" preview="1"><row name="result" id="contoso_projectid"><cell name="contoso_name" width="300"/></row></grid>',
};
const sha256Hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
// A deterministic id per key, shaped as a GUID (the build's own is stable-v1; any deterministic function serves here).
const idOf = (key) => { const h = sha256Hex(key); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const ID = idOf(KEY);

// The environment port over the fake's HTTP client: answers that are not a success reject, as the transport does.
function environmentOver(dv) {
  const ok = (r, what) => { if (r.status >= 300) throw Object.assign(new Error(`${what}: ${r.status}`), { status: r.status }); return r; };
  return {
    async create(id, body) { ok(await dv.httpClient.post(`${BASE}/savedqueries`, { ...body, savedqueryid: id }, { headers: {} }), 'create'); },
    async readSaved(id) {
      const r = await dv.httpClient.get(`${BASE}/savedqueries(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=name,returnedtypecode,querytype,fetchxml,layoutxml`);
      return r.status === 404 ? null : ok(r, 'read').body;
    },
    async readPublished(id) {
      const r = await dv.httpClient.get(`${BASE}/savedqueries(${id})?$select=name,returnedtypecode,querytype,fetchxml,layoutxml`);
      return r.status === 404 ? null : ok(r, 'read published').body;
    },
    async publish(entity) {
      ok(await dv.httpClient.post(`${BASE}/PublishXml`, { ParameterXml: `<importexportxml><entities><entity>${entity}</entity></entities></importexportxml>` }), 'publish');
    },
  };
}

module.exports = { BASE, ENTITY, KEY, BODY, ID, sha256Hex, idOf, environmentOver };
