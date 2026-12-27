'use strict';
// The ten operations of an unnamed `apps.js create`, each described once: what it sends (from the create's own manifest, never from what was
// submitted), whether a request at the client boundary is that send, what answer proves it, what a later run reads to find its effect, and
// which dispositions it may settle in. engine/features/app/create-reconcile.js folds a journal of them and decides the next step; the code that
// persists and carries out those steps constructs no request of its own.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state.
//
// The healthy create's requests are the SDK's, observed at the client boundary - the HttpClient the SDK calls, `client.post(url, body, options)` -
// in a run of the real bundle (the service root elided):
//   POST /appmodules                       {"name":"Account Metrics","uniquename":"account_metrics_d6b69259","clienttype":4,"formfactor":1,"navigationtype":0,
//                                           "webresourceid":"953b9fac-...","appmoduleid":"9737a4fb-..."}        (+ "description" when one was given)
//   POST /sitemaps?$select=sitemapid       {"sitemapid":"1d5e...","sitemapnameunique":"account_metrics_d6b69259","sitemapxml":"<SiteMap ...>","sitemapname":"account_metrics_d6b69259"}
//                                          options { headers: { Prefer: 'return=representation' } }
//   POST /AddAppComponents                 {"AppId":"9737...","Components":[{"@odata.type":"Microsoft.Dynamics.CRM.sitemap","sitemapid":"1d5e..."},
//                                           {"@odata.type":"Microsoft.Dynamics.CRM.savedquery","savedqueryid":"aaaa..."}]}
//   POST /appmodules(<app>)/appmoduleroles_association/$ref     {"@odata.id":"<service>/roles(<role>)"}
//   POST /appsettings                      {"parentappmoduleid@odata.bind":"/appmodules(<app>)","settingdefinitionid@odata.bind":"/settingdefinitions(<def>)","value":"2"}
//   PATCH /appsettings(<row>)              {"value":"2"}
//   POST /AddSolutionComponent             {"ComponentId":"<id>","ComponentType":80|62|<page type>,"SolutionUniqueName":"ContosoCore","AddRequiredComponents":false|true}
//   POST /PublishXml                       {"ParameterXml":"<importexportxml><appmodules><appmodule><app></appmodule></appmodules></importexportxml>"}
//   DELETE /appmodules(<app>)              the SDK's rollback of an app whose navigation was refused
//   POST /$batch                           the SDK's rollback change set (`client.postRaw(url, text, options)`): DELETE appmodules(<app>), then DELETE
//                                          sitemaps(<sitemap>) with If-Match: <the sitemap's ETag>; options { headers: { 'Content-Type': 'multipart/mixed;boundary=batch_<uuid>' } }
// Every other call passes options {}. The body is the object the SDK hands the client (text only on the raw change set). The client itself adds the token,
// Accept, the OData version headers and the JSON Content-Type to every request (engine/transport/http-client.js), so those are not the SDK's to vary and
// are not compared here: what the SDK supplies - the method, the address, the body and the headers in `options` - is.
const C = require('./create-canonical.js');

const { Stop } = C;
const ROLE_TEMPLATE = '627090ff-40a3-4053-8790-584edc5be201'; // System Administrator (https://learn.microsoft.com/power-platform/admin/database-security)
const SETTING_NAME = 'HeaderAndNavigationRefresh';
const SETTING_VALUE = '2';
const APP_TYPE = 80;
const SITEMAP_TYPE = 62;
const VIEW_TYPE = 26;

// ---- the operation list ---------------------------------------------------------------------------------------------------------------
/** The ordered operations of `manifest`: rollback is the exceptional branch, never in the list; a system solution has no adds; a draft no publish. */
function operationsOf(manifest) {
  const ops = ['app', 'sitemap', 'attach', 'role', 'setting'];
  if (!manifest.solution.system) ops.push('member/app', 'member/sitemap', ...manifest.pages.map((p, i) => `member/page/${i}`));
  if (manifest.publish) ops.push('publish');
  return ops.map((key, ordinal) => ({ ordinal, key, family: familyOf(key) }));
}
const familyOf = (key) => (key.startsWith('member/page/') ? 'member/page' : key);
const pageIndexOf = (key) => Number(key.slice('member/page/'.length));

// ---- requests -------------------------------------------------------------------------------------------------------------------------
const jsonRequest = (method, path, body, headers = {}) => ({ method, path, headers, body });

function appBody(m) {
  const a = m.app;
  return { name: a.name, uniquename: a.uniqueName, ...(a.description ? { description: a.description } : {}), clienttype: a.clientType, formfactor: a.formFactor,
    navigationtype: a.navigationType, webresourceid: a.icon, appmoduleid: a.id };
}

/** The request operation `key` sends, from the manifest and the facts bound before it (`b`: this operation's bindings). */
function expectedRequest(m, key, b = {}) {
  switch (familyOf(key)) {
    case 'app': return jsonRequest('POST', '/appmodules', appBody(m));
    case 'sitemap': return jsonRequest('POST', '/sitemaps?$select=sitemapid', { sitemapid: m.sitemap.id, sitemapnameunique: m.sitemap.uniqueName, sitemapxml: m.sitemap.xml, sitemapname: m.sitemap.name },
      { Prefer: 'return=representation' });
    case 'attach': return jsonRequest('POST', '/AddAppComponents', { AppId: m.app.id, Components: attachGroup(m) });
    case 'role':
      if (!b.roleId) throw new Stop('the role to associate was never bound', 'role');
      return jsonRequest('POST', `/appmodules(${m.app.id})/appmoduleroles_association/$ref`, { '@odata.id': `${m.service}/roles(${b.roleId})` });
    case 'setting':
      if (!b.definitionId) throw new Stop('the setting definition was never bound', 'setting');
      if (b.method === 'PATCH') {
        if (!b.rowId) throw new Stop('the setting row to update was never bound', 'setting');
        return jsonRequest('PATCH', `/appsettings(${b.rowId})`, { value: SETTING_VALUE });
      }
      return jsonRequest('POST', '/appsettings', { 'parentappmoduleid@odata.bind': `/appmodules(${m.app.id})`, 'settingdefinitionid@odata.bind': `/settingdefinitions(${b.definitionId})`, value: SETTING_VALUE });
    case 'member/app': return addRequest(m, m.app.id, APP_TYPE, false);
    case 'member/sitemap': return addRequest(m, m.sitemap.id, SITEMAP_TYPE, false);
    case 'member/page': { const p = m.pages[pageIndexOf(key)]; return addRequest(m, p.id, p.type, true); }
    case 'publish': return jsonRequest('POST', '/PublishXml', { ParameterXml: `<importexportxml><appmodules><appmodule>${m.app.id}</appmodule></appmodules></importexportxml>` });
    default: throw new Stop(`'${key}' is not an operation of this create`);
  }
}
const addRequest = (m, id, type, required) => jsonRequest('POST', '/AddSolutionComponent', { ComponentId: id, ComponentType: type, SolutionUniqueName: m.solution.uniqueName, AddRequiredComponents: required });
// The attachment group comes from the manifest: the navigation, then each pinned view, in order, never from the submitted components, so a rerun attaches exactly what the create recorded.
const attachGroup = (m) => [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: m.sitemap.id },
  ...m.views.map((id) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: id }))];

// The identity positions of each body (item 1 of create-canonical.js's list); every other value compares exactly.
const BODY_IDS = {
  app: ['appmoduleid', 'webresourceid'], sitemap: ['sitemapid'], attach: ['AppId', 'Components.*.sitemapid', 'Components.*.savedqueryid'],
  role: [], setting: [], 'member/app': ['ComponentId'], 'member/sitemap': ['ComponentId'], 'member/page': ['ComponentId'], publish: [],
};

/**
 * Whether `req`, the SDK's call as the client is about to carry it out, is the send operation `key` is authorized for. `req` is
 * { method, url, body (the object the SDK passed), options }. Method, address and query, the options (none, {}, or exactly the headers this
 * operation supplies, by name once each) and the whole body must be the expected ones; an added, missing or duplicated field stops before dispatch.
 * A navigation whose XML is not the recorded one stops with `navigation: true` on the Stop, so the caller records the conflict and no rerun writes over a navigation it cannot vouch for.
 */
function authorizeOutgoing(m, key, b, req) {
  const want = expectedRequest(m, key, b);
  const where = `the ${key} request`;
  if (req.method !== want.method) throw new Stop(`${req.method} is not the ${want.method} this create sends`, where);
  if (pathOf(m, req.url, where) !== want.path) throw new Stop(`${req.url} is not the address this create sends to`, where);
  optionsMatch(want.headers, req.options, where);
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw new Stop(`its body is ${C.describe(req.body)}, not the object this create sends`, where);
  const { body } = req;
  const family = familyOf(key);
  const sitemapXml = family === 'sitemap' && body && typeof body === 'object' ? body.sitemapxml : undefined;
  const d = C.firstDifference(family === 'sitemap' ? { ...want.body, sitemapxml: null } : want.body,
    family === 'sitemap' ? { ...C.objectOf(body, where), sitemapxml: null } : body,
    { ids: BODY_IDS[family], emptyDescription: family === 'app' && !m.app.description });
  if (d) throw new Stop(`its ${d} is not what this create sends`, where);
  if (family === 'sitemap' && C.canonicalXml(sitemapXml, where) !== C.canonicalXml(want.body.sitemapxml, 'the recorded navigation')) {
    throw Object.assign(new Stop('its navigation is not the navigation this create recorded before it wrote the app', where), { navigation: true });
  }
  if (family === 'role') {
    const id = C.keyOf(body['@odata.id'], 'roles', where, { base: m.service });
    if (id !== b.roleId) throw new Stop(`it names role ${id}, not ${b.roleId}`, where);
  }
}

/** The path and query of `url` below the service root the create recorded; another origin or API version stops (item 2: the caller passes the root). */
function pathOf(m, url, where) {
  const text = C.textOf(url, where);
  if (!text.startsWith(`${m.service}/`)) throw new Stop(`${text} is not addressed to ${m.service}`, where);
  return text.slice(m.service.length);
}

// The options of a call: none, {}, or { headers } and nothing else - an option this create does not pass (a timeout, a signal, a raw flag) changes
// what is sent or how its answer is read, so it stops.
function optionsMatch(want, options, where) {
  if (options === undefined) return headersMatch(want, {}, where);
  const o = C.objectOf(options, where);
  const extra = Object.keys(o).filter((k) => k !== 'headers');
  if (extra.length) throw new Stop(`the option ${extra[0]} is not one this create passes`, where);
  return headersMatch(want, o.headers === undefined ? {} : o.headers, where);
}

function headersMatch(want, got, where) {
  const given = Object.entries(C.objectOf(got, where));
  const names = new Map();
  for (const [name, value] of given) {
    const lower = name.toLowerCase();
    if (names.has(lower)) throw new Stop(`the header ${name} is given twice`, where);
    if (typeof value !== 'string') throw new Stop(`the header ${name} is ${C.describe(value)}`, where);
    names.set(lower, value);
  }
  const expected = new Map(Object.entries(want).map(([k, v]) => [k.toLowerCase(), v]));
  for (const [name, value] of names) {
    if (!expected.has(name)) throw new Stop(`the header ${name} is not one this create sends`, where);
    if (expected.get(name) !== value) throw new Stop(`the header ${name} is '${value}', not '${expected.get(name)}'`, where);
  }
  for (const name of expected.keys()) if (!names.has(name)) throw new Stop(`the header ${name} is missing`, where);
}

/**
 * The call recovery makes for `key`: the SDK's own call, addressed to the recorded service root - { method, call ('post' | 'patch': the client
 * method), url, body, options } - carried out as `client[call](url, body, options)`, so the client adds what it adds to the SDK's.
 */
function buildRecoveryRequest(m, key, b) {
  const want = expectedRequest(m, key, b);
  return { method: want.method, call: want.method.toLowerCase(), url: `${m.service}${want.path}`, body: want.body,
    options: Object.keys(want.headers).length ? { headers: { ...want.headers } } : {} };
}

// ---- the rollback ---------------------------------------------------------------------------------------------------------------------
/**
 * Whether `req` ({ method, url, body, options }, as authorizeOutgoing) is the SDK's own rollback of this attempt, and which of the app and
 * navigation it removes. Only the SDK starts one; recovery never
 * invents one, since it cannot know what an attempt it did not run created. The single DELETE removes the app; the change set removes the app (Content-ID 1) and then the navigation (Content-ID 2) under
 * the navigation's ETag `etag`, bound when its create was answered:
 *   --batch_<uuid>\r\nContent-Type: multipart/mixed;boundary=changeset_<uuid>\r\n\r\n
 *   --changeset_<uuid>\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nDELETE <service>/appmodules(<app>) HTTP/1.1\r\n\r\n
 *   --changeset_<uuid>\r\n...Content-ID: 2\r\n\r\nDELETE <service>/sitemaps(<sitemap>) HTTP/1.1\r\nIf-Match: W/"2001"\r\n\r\n
 *   --changeset_<uuid>--\r\n--batch_<uuid>--\r\n
 */
function authorizeRollback(m, req, { etag } = {}) {
  const where = 'the rollback request';
  const path = pathOf(m, req.url, where);
  if (req.method === 'DELETE') {
    if (path !== `/appmodules(${m.app.id})`) throw new Stop(`${req.url} is not this create's app`, where);
    optionsMatch({}, req.options, where);
    if (req.body !== undefined) throw new Stop('a DELETE with a body', where);
    return { kind: 'delete', targets: ['app'] };
  }
  if (req.method !== 'POST' || path !== '/$batch') throw new Stop(`${req.method} ${req.url} is not a rollback this create's SDK sends`, where);
  const given = req.options && typeof req.options === 'object' && req.options.headers && typeof req.options.headers === 'object' ? req.options.headers : {};
  const type = (Object.entries(given).find(([k]) => k.toLowerCase() === 'content-type') || [])[1];
  const bm = /^multipart\/mixed;boundary=(batch_[0-9a-f-]{36})$/.exec(String(type));
  if (!bm) throw new Stop(`the change set's Content-Type '${type}' is not the SDK's`, where);
  optionsMatch({ 'Content-Type': type }, req.options, where);
  const body = C.textOf(req.body, where);
  const cm = /^--batch_[0-9a-f-]{36}\r\nContent-Type: multipart\/mixed;boundary=(changeset_[0-9a-f-]{36})\r\n\r\n/.exec(body);
  if (!cm) throw new Stop('the change set does not open as the SDK opens one', where);
  if (!etag) throw new Stop('the navigation\'s ETag was never bound', where);
  const [batch, change] = [bm[1], cm[1]];
  const part = (id, target, extra) => `--${change}\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: ${id}\r\n\r\nDELETE ${m.service}${target} HTTP/1.1\r\n${extra}\r\n`;
  const want = `--${batch}\r\nContent-Type: multipart/mixed;boundary=${change}\r\n\r\n${part(1, `/appmodules(${m.app.id})`, '')}${part(2, `/sitemaps(${m.sitemap.id})`, `If-Match: ${etag}\r\n`)}--${change}--\r\n--${batch}--\r\n`;
  if (body !== want) throw new Stop('the change set is not the SDK\'s removal of this create\'s app and navigation', where);
  return { kind: 'batch', targets: ['app', 'sitemap'], batch, change };
}

// ---- answers --------------------------------------------------------------------------------------------------------------------------
// The statuses with which Dataverse refuses a write before it ran (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors).
// A candidate only: the answer must carry one well-formed OData error envelope, the transport must say no earlier send of the call was ambiguous,
// and nothing may say the answer was lost. A 429 counts only as a service-protection refusal that asked for a positive wait.
const REFUSAL_STATUSES = new Set([400, 401, 403, 404, 405, 409, 412, 413, 422]);

/**
 * The OData error envelope of a refusal, exactly one of `error` / `Error`, with a nonblank code and message:
 *   { "error": { "code": "0x80040237", "message": "A record with the same unique name ... already exists." } }
 */
function envelopeOf(text) {
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (has('error') === has('Error')) return null;
  const e = has('error') ? body.error : body.Error;
  const nonblank = (v) => typeof v === 'string' && v.trim() !== '';
  return e && typeof e === 'object' && nonblank(e.code) && nonblank(e.message) ? { code: e.code, message: e.message } : null;
}

const header = (answer, name) => {
  const hit = Object.entries(answer.headers || {}).filter(([k]) => k.toLowerCase() === name);
  if (hit.length > 1) throw new Stop(`the answer carries ${name} twice`);
  return hit.length ? hit[0][1] : undefined;
};

/**
 * What the answer to operation `key`'s send proves. `answer` is the ledger's account of it:
 *   { notSent: true }                                   the transport proved the request never left
 *   { lost: true }                                      it may have been carried out; no complete answer came back
 *   { status, headers, body, sends, earlierAmbiguous, askedMs, serviceProtection }   a complete answer, with the transport's send history
 * Returns { disposition: 'N' } (proved not sent), { disposition: 'A', facts } (acknowledged, with any server-issued fact to bind),
 * { disposition: 'W', refusal } (refused before it could take effect) or { disposition: 'U', reason } (not proved either way).
 */
function settleAnswer(m, key, b, answer) {
  if (!answer || answer.lost) return { disposition: 'U', reason: 'no complete answer came back' };
  if (answer.notSent) return { disposition: 'N' };
  const where = `the answer to the ${key} request`;
  const { status } = answer;
  if (!Number.isInteger(status)) return { disposition: 'U', reason: 'the answer has no status' };
  if (status >= 200 && status <= 299) {
    try { return { disposition: 'A', facts: acknowledged(m, key, b, answer, where) }; } catch (e) {
      if (e instanceof Stop) return { disposition: 'U', reason: e.message };
      throw e;
    }
  }
  const envelope = envelopeOf(answer.body);
  const clean = Number.isSafeInteger(answer.sends) && answer.sends >= 1 && answer.earlierAmbiguous === false;
  if (envelope && clean && (REFUSAL_STATUSES.has(status) || (status === 429 && answer.serviceProtection === true && answer.askedMs > 0))) {
    return { disposition: 'W', refusal: envelope };
  }
  return { disposition: 'U', reason: `HTTP ${status} does not prove the write was refused before it ran` };
}

// The success shapes each operation's answer has on the platform. A created row's identity must be named by its answer; a bodyless 204 is accepted
// where the operation answers so; an HTML page, a malformed body or a conflicting identity is not an acknowledgement.
function acknowledged(m, key, b, answer, where) {
  const body = answer.body === undefined || answer.body === null ? '' : String(answer.body);
  const entityId = header(answer, 'odata-entityid');
  const bodyless = () => { if (answer.status !== 204 || body !== '') throw new Stop(`HTTP ${answer.status} with a body is not this operation's answer`, where); };
  switch (familyOf(key)) {
    case 'app': {
      const named = [];
      if (entityId !== undefined) named.push(C.keyOf(entityId, 'appmodules', where, { base: m.service }));
      if (answer.status === 201) named.push(C.guidOf(C.objectOf(C.jsonOf(body, where), where).appmoduleid, `${where} appmoduleid`));
      else bodyless();
      if (!named.length || named.some((id) => id !== m.app.id)) throw new Stop('it does not name this create\'s app', where);
      return {};
    }
    case 'sitemap': {
      if (answer.status !== 201) throw new Stop(`HTTP ${answer.status} is not the representation this create asked for`, where);
      const row = C.objectOf(C.jsonOf(body, where), where);
      if (C.guidOf(row.sitemapid, `${where} sitemapid`) !== m.sitemap.id) throw new Stop('it does not name this create\'s navigation', where);
      if (entityId !== undefined && C.keyOf(entityId, 'sitemaps', where, { base: m.service }) !== m.sitemap.id) throw new Stop('its headers name another navigation', where);
      const etag = row['@odata.etag'];
      if (etag !== undefined && (typeof etag !== 'string' || !/^W\/"\d+"$/.test(etag))) throw new Stop(`its ETag ${C.describe(etag)} is not one the platform issues`, where);
      return etag === undefined ? {} : { etag };
    }
    case 'setting': {
      bodyless();
      if (entityId === undefined) return {}; // an acknowledged POST without a key stays unbound until one corroborated observation binds it, so no unproved row is taken as this create's
      const id = C.keyOf(entityId, 'appsettings', where, { base: m.service });
      if (b.method === 'PATCH' && id !== b.rowId) throw new Stop(`it names setting row ${id}, not the row this create updated`, where);
      return { rowId: id };
    }
    case 'member/app': case 'member/sitemap': case 'member/page': {
      if (answer.status !== 200) throw new Stop(`HTTP ${answer.status} is not AddSolutionComponent's answer`, where);
      C.guidOf(C.objectOf(C.jsonOf(body, where), where).id, `${where} id`);
      return {};
    }
    default: bodyless(); return {};
  }
}

/**
 * What the answer to the SDK's rollback proves: { disposition: 'A', removed } when every target is proved removed, 'N' when proved not sent or
 * refused, else 'U'. A change set's answer is a multipart body with one 204 part per DELETE, each bearing its own Content-ID once:
 *   --batchresponse_<uuid>\r\nContent-Type: multipart/mixed; boundary=changesetresponse_<uuid>\r\n\r\n
 *   --changesetresponse_<uuid>\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 204 No Content\r\n...\r\n
 */
function settleRollback(m, rollback, answer) {
  if (!answer || answer.lost) return { disposition: 'U', reason: 'no complete answer came back' };
  if (answer.notSent) return { disposition: 'N' };
  if (rollback.kind === 'delete') {
    if (answer.status === 204 && !answer.body) return { disposition: 'A', removed: ['app'] };
    const refused = settleAnswer(m, 'rollback', {}, { ...answer, status: answer.status >= 200 && answer.status <= 299 ? 0 : answer.status });
    return refused.disposition === 'W' ? { disposition: 'N', refusal: refused.refusal } : { disposition: 'U', reason: `HTTP ${answer.status} does not prove the app was removed` };
  }
  if (answer.status !== 200) {
    const refused = settleAnswer(m, 'rollback', {}, { ...answer, status: answer.status >= 200 && answer.status <= 299 ? 0 : answer.status });
    return refused.disposition === 'W' ? { disposition: 'N', refusal: refused.refusal } : { disposition: 'U', reason: `HTTP ${answer.status} is not a change set's answer` };
  }
  const type = String(header(answer, 'content-type') || '');
  const bm = /^multipart\/mixed;\s*boundary=(batchresponse_[0-9a-f-]{36})$/i.exec(type);
  if (!bm) return { disposition: 'U', reason: 'the change set\'s answer is not multipart' };
  const text = String(answer.body || '');
  const cm = new RegExp(`^--${bm[1]}\\r\\nContent-Type: multipart/mixed; ?boundary=(changesetresponse_[0-9a-f-]{36})\\r\\n\\r\\n`, 'i').exec(text);
  if (!cm || !text.trimEnd().endsWith(`--${cm[1]}--\r\n--${bm[1]}--`)) return { disposition: 'U', reason: 'the change set\'s answer is incomplete' };
  const parts = text.slice(cm[0].length).split(`--${cm[1]}`).slice(1, -1);
  const ids = parts.map((p) => (/\r\nContent-ID: (\d+)\r\n/i.exec(`\r\n${p}`) || [])[1]);
  const ok = parts.map((p) => /\r\nHTTP\/1\.1 204 No Content\r\n/.test(p));
  if (parts.length !== 2 || ids[0] !== '1' || ids[1] !== '2' || !ok.every(Boolean)) return { disposition: 'U', reason: 'the change set\'s parts do not each prove their removal' };
  return { disposition: 'A', removed: ['app', 'sitemap'] };
}

// ---- dispositions ---------------------------------------------------------------------------------------------------------------------
// The dispositions each family may settle in, which decide what a rerun must prove: N not reached or proved not sent, U announced and unproved, A acknowledged or adopted,
// W a proved warning-only refusal, F a complete lookup found no target, L a failed optional lookup the SDK warned of (an outcome line: no write
// settles as L - one proved never sent settles N and ends the run), K the setting already held its value.
const DISPOSITIONS = {
  app: 'NUA', sitemap: 'NUA', attach: 'NUA', role: 'NUAWFL', setting: 'NUAWFLK', 'member/app': 'NUA', 'member/sitemap': 'NUA', 'member/page': 'NUA', publish: 'NUA', rollback: 'NUA',
};
const mayBe = (key, disposition) => (DISPOSITIONS[familyOf(key)] || '').includes(disposition);
// The SDK warns of a role or setting it could not apply, and the create carries on. Only these two are optional.
const OPTIONAL = new Set(['role', 'setting']);

// The SDK's words for an optional write it could not make (its own wording; the rerun repeats the first run's). The journal's lines carry them
// as written, so the run that writes a line (create-resume.js) and the fold that reads it back (create-reconcile.js) share these constructors.
const roleFailed = (why) => `App roles: could not associate the 'System Administrator' role with the app (${why}); it will not be visible or playable until a role is granted access to it.`;
const ROLE_ABSENT = `App roles: no 'System Administrator' role (template ${ROLE_TEMPLATE}) was found in this environment, so the SDK did not associate one with the app \u2014 it may not be visible or playable until a role is granted access to it.`;
const settingFailed = (why) => `App setting '${SETTING_NAME}' was not applied (${why}). The app was created; set it later with setAppSetting().`;
const SETTING_ABSENT = settingFailed(`the setting definition '${SETTING_NAME}' is not available in this environment`);
const warningOf = (key, why) => (familyOf(key) === 'role' ? roleFailed(why) : settingFailed(why));
/** Whether `text` is `warningOf(key, why)` for some text `why`: the constructor's fixed words around it, nothing else. */
function isWarningOf(key, text) {
  const [head, tail] = warningOf(key, '\u0000').split('\u0000');
  return typeof text === 'string' && text.length >= head.length + tail.length && text.startsWith(head) && text.endsWith(tail);
}

module.exports = {
  ROLE_TEMPLATE, SETTING_NAME, SETTING_VALUE, APP_TYPE, SITEMAP_TYPE, VIEW_TYPE, DISPOSITIONS, OPTIONAL, REFUSAL_STATUSES,
  ROLE_ABSENT, SETTING_ABSENT, warningOf, isWarningOf,
  operationsOf, familyOf, pageIndexOf, expectedRequest, attachGroup, authorizeOutgoing, buildRecoveryRequest, authorizeRollback, settleAnswer, settleRollback, envelopeOf, mayBe,
};
