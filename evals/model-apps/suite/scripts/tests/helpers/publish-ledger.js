'use strict';
// What a run saved and what of it a later PublishXml made live, read from the requests the organisation applied (publish-completeness-real-bundle.test.js).
// A saved change is a SCOPE, named as the PublishXml that publishes it names it:
//   table:<logical name>    a change of a table's definition or columns, and its views, forms and charts      <entities><entity>
//   dashboard:<id>          an unbound dashboard                                                             <dashboards><dashboard>
//   webresource:<id>        a web resource                                                                   <webresources><webresource>
//   page:<id>               a generative page                                                                <uxagentprojects><uxagentproject>
//   app:<id>                an app and its components                                                        <appmodules><appmodule>
//   sitemap:<id>            an app's navigation, published with the app that holds it                        <appmodules><appmodule>
// `pending` holds each scope with the saves no publish has followed: a save adds its scope, and an applied publish that names the scope takes it
// out. A new table, column, relationship or key is live as it is created, and a deleted one is gone, so neither is a scope:
// https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/publish-customizations#when-to-publish-customizations
// The order is what counts, so a publish sent before the save it should cover proves nothing. It reads requests, never what a build says.
const lc = (value) => String(value).toLowerCase();
const bare = (id) => lc(id).replace(/[{}]/g, '');
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const { ofCreationRecord } = require('./creation-record-requests.js');
const LISTS = { entity: 'table', dashboard: 'dashboard', webresource: 'webresource', uxagentproject: 'page', appmodule: 'app' };
const TABLE_OF = { savedqueries: 'returnedtypecode', systemforms: 'objecttypecode', savedqueryvisualizations: 'primaryentitytypecode' };

// {"ParameterXml":"<importexportxml><entities><entity>contoso_task</entity></entities></importexportxml>"} -> ['table:contoso_task']
function publishedScopes(body) {
  const xml = JSON.parse(body).ParameterXml || '';
  return Object.entries(LISTS).flatMap(([tag, kind]) => [...xml.matchAll(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'g'))].map((m) => `${kind}:${bare(m[1].trim())}`));
}

// The operations of a change set, each `METHOD <url> HTTP/1.1`, its headers, a blank line and its JSON body.
const operationsOf = (body) => String(body).split(/\r?\n--changeset_[^\r\n]*/).map((part) => {
  const line = /^(POST|PATCH|PUT|DELETE) (\S+) HTTP\/1\.1\r?$/m.exec(part);
  return line ? { method: line[1], url: line[2], body: part.slice(line.index).split(/\r?\n\r?\n/).slice(1).join('\n\n') } : null;
}).filter(Boolean);
const pathOf = (url) => decodeURIComponent(new URL(url, 'https://x').pathname).replace(/^\/api\/data\/v\d+\.\d+/, '');
const json = (text) => { try { return JSON.parse(text); } catch { return {}; } };

function createPublishLedger(org) {
  const pending = new Map();
  const row = (set, id) => { const held = id && org.rowsOf(set).get(bare(id)); return held && held.data; };
  const tableOf = (path) => {
    const named = /LogicalName='([^']+)'/.exec(path);
    if (named) return lc(named[1]);
    const id = (GUID.exec(path) || [])[0];
    const table = [...org.metadata.tables.values()].find((t) => id && bare(t.MetadataId) === bare(id));
    return table && lc(table.LogicalName);
  };
  // The site maps an app holds: its components of type 62.
  const sitemapsOf = (appId) => {
    const app = row('appmodules', appId);
    return !app ? [] : [...org.rowsOf('appmodulecomponents').values()]
      .filter((c) => c.data.componenttype === 62 && bare(c.data._appmoduleidunique_value) === bare(app.appmoduleidunique)).map((c) => bare(c.data.objectid));
  };
  // The scope one applied operation saved, or null for one nothing publishes (a role, a data row, a solution member). `answer`: its response, whose
  // OData-EntityId header or returned row carries the id of what a POST made.
  function scopeOf({ method, url, body }, answer) {
    const path = pathOf(url);
    const sent = json(body);
    const set = (/^\/(\w+)/.exec(path) || [])[1];
    const header = Object.entries((answer && answer.headers) || {}).find(([name]) => /^odata-entityid$/i.test(name));
    const made = json(answer && answer.body);
    const id = (GUID.exec(path) || (header && GUID.exec(header[1])) || [])[0];
    if (set === 'EntityDefinitions' || set === 'RelationshipDefinitions') return method === 'PUT' && tableOf(path) ? `table:${tableOf(path)}` : null;
    if (TABLE_OF[set]) {
      const data = row(set, id || made.formid || made.savedqueryid || made.savedqueryvisualizationid) || sent;
      const table = data[TABLE_OF[set]];
      return table && table !== 'none' ? `table:${lc(table)}` : `dashboard:${bare(id || made.formid || sent.formid)}`;
    }
    // A web resource's create is in both layers at once (live-verified), so nothing is left to publish. Only the solution's creation record, which relies on that, is
    // held to it here; for every other one the build publishes what it made.
    if (method === 'POST' && ofCreationRecord({ url: path, body: sent })) return null;
    if (set === 'webresourceset') return `webresource:${bare(id || made.webresourceid || sent.webresourceid)}`;
    if (set === 'uxagentprojects') return `page:${bare(id || sent.uxagentprojectid || made.uxagentprojectid)}`;
    if (set === 'appmodules' && !/\/\w+_association\//.test(path)) return `app:${bare(id || made.appmoduleid || sent.appmoduleid)}`;
    if (set === 'AddAppComponents') return `app:${bare(sent.AppId)}`;
    if (set === 'sitemaps') return `sitemap:${bare(id || made.sitemapid || sent.sitemapid)}`;
    return null;
  }
  return {
    pending,
    /** One request the organisation applied: `req` as sent (`{ method, url }`), its body's text and its answer. A refused one saved nothing. */
    applied(req, body, answer) {
      if (req.method === 'GET' || !(answer.statusCode >= 200 && answer.statusCode < 300)) return;
      const path = pathOf(req.url);
      if (path === '/PublishXml') {
        for (const scope of publishedScopes(body)) {
          pending.delete(scope);
          if (scope.startsWith('app:')) for (const id of sitemapsOf(scope.slice(4))) pending.delete(`sitemap:${id}`);
        }
        return;
      }
      const batch = path === '/$batch';
      // A change set is applied whole or not at all, and says a refusal by one part with its own status.
      if (batch && /^HTTP\/1\.1 [45]\d\d/m.test(String(answer.body))) return;
      for (const operation of batch ? operationsOf(body) : [{ method: req.method, url: req.url, body }]) {
        const scope = scopeOf(operation, batch ? null : answer);
        // A deleted row of its own has nothing left to publish; one deleted from a table is a change of that table.
        if (scope && operation.method === 'DELETE' && !scope.startsWith('table:')) pending.delete(scope);
        else if (scope) pending.set(scope, [...(pending.get(scope) || []), `${operation.method} ${pathOf(operation.url)}`]);
      }
    },
    /** What a maker calls each pending scope: the names a build's output can carry for it. */
    names(scope) {
      const [kind, id] = scope.split(':');
      if (kind === 'table') {
        const rows = Object.entries(TABLE_OF).flatMap(([set, column]) => [...org.rowsOf(set).values()].filter((r) => lc(r.data[column]) === id).map((r) => r.data.name));
        return [id, ...rows];
      }
      if (kind === 'dashboard') return [id, (row('systemforms', id) || {}).name];
      if (kind === 'webresource') return [id, (row('webresourceset', id) || {}).name];
      if (kind === 'sitemap') return [id, ...[...org.rowsOf('appmodules').values()].filter((a) => sitemapsOf(a.data.appmoduleid).includes(id)).map((a) => a.data.name)];
      if (kind === 'app') return [id, (row('appmodules', id) || {}).name];
      return [id, (org.pageServer.state.projects.get(id) || {}).name];
    },
  };
}

module.exports = { createPublishLedger, publishedScopes, pathOf };
