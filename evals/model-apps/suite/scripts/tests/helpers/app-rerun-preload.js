'use strict';
// A `node --require` preload for the unnamed `apps.js create` rerun tests (helpers/app-rerun-harness.js). One layer, so that it can be
// pointed at ANY plugin tree (APP_RERUN_PLUGIN_ROOT: this checkout's by default, or an extracted earlier commit's, to show a case red there):
// the tree's az-token client is handed a request function that
//   1. appends every request it is handed, whole (method, URL, the caller's headers, the body as text), to APP_RERUN_ATTEMPTS, synchronously,
//      BEFORE any fault - what the run attempted, a request it was killed during included;
//   2. applies the case's fault rule, if one matches (APP_RERUN_FAULTS);
//   3. hands the rest to a fake Dataverse (helpers/fake-apps-org.js) with the ids a rerun must meet again fixed, and the rows the base fake
//      does not keep (role associations, setting rows by a stable id, PATCH of a setting, view links, solution membership reads) kept here.
// What the fake APPLIED that is not a read is appended to APP_RERUN_JOURNAL, and replayed into the next run's fresh fake before its first
// request, so a rerun meets the environment the earlier run left (as helpers/write-pin-faults-preload.js does; that preload is bound to this
// checkout's tree, which is why this one is separate). APP_RERUN_STATE receives the fake's state as the process ends, and before a kill.
//
//   APP_RERUN_ORG     JSON options of createFakeAppsOrg, plus
//                       roles: [{ roleid, _parentrootroleid_value }]   what the role-template read answers (default: one root role, ROLE)
//                       settingDefinitions: [{ settingdefinitionid, uniquename }]   (default: HeaderAndNavigationRefresh = SETTING)
//                       appSettings: [{ appsettingid, parentappmoduleid, settingdefinitionid, value }]   rows already there
//                       draftRolesHidden: true   a draft app's role association collection answers 404, as the platform's does
//                       autoSetting: '<value>'   an app's header setting row is made with the app, holding that value
//                       settingRows: 'replace' | 'drop' | 'duplicate' | { value }   the app's setting rows changed since the earlier run (below)
//                       appRow: { <column>: value }   each app row the earlier runs made changed so since then (e.g. { formfactor: 2 })
//   APP_RERUN_FAULTS  JSON [ { method?, path, nth?, answer } ]: `path` a regular expression over the path below /api/data/v9.x (query
//                     included); `nth` the nth matching request only. `answer`:
//                       { status, code?, message?, retryAfter? }   that status with a Dataverse error body; `code: null` sends none
//                       { status, headers, body }                    exactly that answer (body text)
//                       'html'          a 200 whose body is an HTML page
//                       'unsent' | 'drop' | 'lost' | 'cut' | 'broken'   as helpers/write-pin-faults-preload.js documents them
//                       { rows: { before?, after?, set?, unset? } }  a collection read answered as usual, then each row given the
//                                       columns of `set` and stripped of those named in `unset`, with the rows of `before` put ahead of the
//                                       answer's rows and those of `after` behind them: an answer the platform shapes otherwise than the fake
//                       'kill-before'   the process is killed before the request is sent: nothing was applied
//                       'kill-after'    the fake applies the request, then the process is killed before the answer is read
//                       'a-point'       the request is answered as usual; the process is killed right after the next write it makes in the
//                                       record folder (below). arm: true beside any other answer does the same after that answer
//                     eio: true beside any answer: once that answer was given, the next flush (fsync) of a record in the folder fails with
//                     EIO - the line was written but could not be made durable - and the run goes on
//   APP_RERUN_KILL_AT_RETIRE  '1': the process is killed as it is about to remove a file in the app-create record folder
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PLUGIN_ROOT: HERE } = require('./plugin-root.js');

const ROOT = process.env.APP_RERUN_PLUGIN_ROOT || HERE;
const client = require(path.join(ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const { createFakeAppsOrg, json } = require('./fake-apps-org.js');

const ROLE = '3a6f1c2e-5b4d-4e8f-9a7b-1c2d3e4f5a6b';
const SETTING = '4b7e2d3f-6c5e-4f9a-8b8c-2d3e4f5a6b7c';
const GUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const lc = (v) => String(v || '').toLowerCase();
// An id derived from what names the row, so the same write replayed into a later run's fake gets the id the earlier run was answered.
const stableId = (...parts) => {
  const h = crypto.createHash('sha256').update(parts.map(lc).join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const noContent = (headers = {}) => ({ statusCode: 204, headers, body: '' });
const rows = (value) => json(200, { value });

const options = JSON.parse(process.env.APP_RERUN_ORG || '{}');
const rules = JSON.parse(process.env.APP_RERUN_FAULTS || '[]').map((rule) => ({ ...rule, pattern: new RegExp(rule.path), seen: 0 }));

let org = null;
const roles = options.roles || [{ roleid: ROLE, _parentrootroleid_value: ROLE }];
const extra = { appRoles: [], appSettings: [] };
const settingsOf = () => extra.appSettings;
const appById = (id) => org.state.apps.find((app) => lc(app.appmoduleid) === lc(id));

// The rows the base fake does not keep, answered here. `req.path` is decoded and below /api/data/v9.x, query included.
function answer(req) {
  const where = req.path;
  const method = req.method;
  if (method === 'GET' && /^\/roles\?/.test(where)) return rows(roles);
  // The page table's definition as the platform answers a `$select` of one column: that column and the table's MetadataId, which the
  // platform always returns - and which is the same on every read, unlike the base fake's fresh one.
  //   GET /EntityDefinitions(LogicalName='uxagentproject')?$select=ObjectTypeCode   ->   { "ObjectTypeCode": 10372, "MetadataId": "…" }
  if (method === 'GET' && /^\/EntityDefinitions\(LogicalName='uxagentproject'\)\?\$select=ObjectTypeCode$/.test(where)) {
    return json(200, { '@odata.context': 'https://contoso.crm.dynamics.com/api/data/v9.2/$metadata#EntityDefinitions(ObjectTypeCode)/$entity', ObjectTypeCode: options.pageType === undefined ? 10372 : options.pageType, MetadataId: stableId('entity', 'uxagentproject') });
  }
  // A role association by app: a draft's collection is hidden (404) on the platform; a published app's lists its roles.
  const assoc = new RegExp(`^/appmodules\\((${GUID})\\)/appmoduleroles_association(\\?|$)`).exec(where);
  if (method === 'GET' && assoc) {
    const app = appById(assoc[1]);
    if (!app) return json(404, { error: { code: '0x80040217', message: 'appmodule Does Not Exist' } });
    if (options.draftRolesHidden && app.componentstate !== 0) return json(404, { error: { code: '0x80040217', message: 'appmodule Does Not Exist' } });
    // `rolesLinked`: roles someone else associated with every app since the earlier run.
    return rows([...extra.appRoles.filter((l) => l.appmoduleid === lc(assoc[1])).map((l) => ({ roleid: l.roleid })), ...(options.rolesLinked || []).map((roleid) => ({ roleid }))]);
  }
  const ref = new RegExp(`^/appmodules\\((${GUID})\\)/appmoduleroles_association/\\$ref$`).exec(where);
  if (method === 'POST' && ref) {
    const role = (new RegExp(`roles\\((${GUID})\\)`).exec(String(req.body && req.body['@odata.id'])) || [])[1];
    if (!extra.appRoles.some((l) => l.appmoduleid === lc(ref[1]) && l.roleid === lc(role))) extra.appRoles.push({ appmoduleid: lc(ref[1]), roleid: lc(role) });
    return noContent();
  }
  if (method === 'POST' && /^\/appmodules(\?|$)/.test(where)) {
    const body = req.body || {};
    if (org.state.apps.some((app) => lc(app.uniquename) === lc(body.uniquename))) {
      return json(400, { error: { code: '0x80040237', message: `A record with the same unique name '${body.uniquename}' already exists.` } });
    }
    org.state.apps.push({ appmoduleid: body.appmoduleid, appmoduleidunique: stableId('layer', body.appmoduleid), name: body.name, uniquename: body.uniquename, description: body.description || null, componentstate: 1,
      clienttype: body.clienttype, formfactor: body.formfactor, navigationtype: body.navigationtype, webresourceid: body.webresourceid });
    // `autoSetting`: the platform made the header setting's row with the app, holding that value - the SDK then PATCHes it, or (at "2") writes nothing.
    if (options.autoSetting !== undefined) {
      settingsOf().push({ appsettingid: stableId('setting', body.appmoduleid, SETTING), parentappmoduleid: lc(body.appmoduleid), settingdefinitionid: SETTING, value: options.autoSetting, published: false });
    }
    return noContent({ 'odata-entityid': `${org.origin}/api/data/v9.0/appmodules(${body.appmoduleid})` });
  }
  // AddAppComponents files each component under the app's current layer: the sitemap as type 62, a view (savedquery) as type 26.
  if (method === 'POST' && /^\/AddAppComponents$/.test(where)) {
    const app = appById(req.body && req.body.AppId);
    for (const c of (app && req.body.Components) || []) {
      if (c && c.sitemapid) org.state.appComponents.push({ objectid: lc(c.sitemapid), componenttype: 62, _appmoduleidunique_value: app.appmoduleidunique });
      if (c && c.savedqueryid) org.state.appComponents.push({ objectid: lc(c.savedqueryid), componenttype: 26, _appmoduleidunique_value: app.appmoduleidunique });
    }
    return noContent();
  }
  if (method === 'POST' && /^\/appsettings(\?|$)/.test(where)) {
    const body = req.body || {};
    const bound = (key, set) => lc((new RegExp(`/${set}\\((.+)\\)`).exec(body[key] || '') || [])[1]);
    const row = { appsettingid: stableId('setting', bound('parentappmoduleid@odata.bind', 'appmodules'), bound('settingdefinitionid@odata.bind', 'settingdefinitions')),
      parentappmoduleid: bound('parentappmoduleid@odata.bind', 'appmodules'), settingdefinitionid: bound('settingdefinitionid@odata.bind', 'settingdefinitions'), value: body.value, published: false };
    settingsOf().push(row);
    return noContent({ 'odata-entityid': `${org.origin}/api/data/v9.0/appsettings(${row.appsettingid})` });
  }
  const patch = new RegExp(`^/appsettings\\((${GUID})\\)$`).exec(where);
  if (method === 'PATCH' && patch) {
    const row = settingsOf().find((s) => lc(s.appsettingid) === lc(patch[1]));
    if (!row) return json(404, { error: { code: '0x80040217', message: 'appsetting Does Not Exist' } });
    Object.assign(row, req.body || {});
    return noContent({ 'odata-entityid': `${org.origin}/api/data/v9.0/appsettings(${row.appsettingid})` });
  }
  if (method === 'GET' && /^\/appsettings(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?\?/.test(where)) {
    const unpublishedToo = /RetrieveUnpublishedMultiple/.test(where);
    const parents = [...where.matchAll(new RegExp(`_parentappmoduleid_value eq (${GUID})`, 'gi'))].map((m) => lc(m[1]));
    const defs = [...where.matchAll(new RegExp(`_settingdefinitionid_value eq (${GUID})`, 'gi'))].map((m) => lc(m[1]));
    return rows(settingsOf().filter((s) => (unpublishedToo || s.published) && (!parents.length || parents.includes(lc(s.parentappmoduleid))) && (!defs.length || defs.includes(lc(s.settingdefinitionid))))
      .map((s) => ({ appsettingid: s.appsettingid, value: s.value, _settingdefinitionid_value: s.settingdefinitionid, _parentappmoduleid_value: s.parentappmoduleid })));
  }
  if (method === 'POST' && /^\/PublishXml$/.test(where)) {
    for (const s of settingsOf()) if (String(req.body && req.body.ParameterXml).toLowerCase().includes(lc(s.parentappmoduleid))) s.published = true;
    return undefined; // the base fake publishes the app
  }
  // Solution membership, by the solution's id, the component's type and its id.
  if (method === 'GET' && /^\/solutioncomponents\?/.test(where)) {
    const solution = lc((new RegExp(`_solutionid_value eq (${GUID})`).exec(where) || [])[1]);
    const type = Number((/componenttype eq (\d+)/.exec(where) || [])[1]);
    const objects = [...where.matchAll(new RegExp(`objectid eq (${GUID})`, 'gi'))].map((m) => lc(m[1]));
    const named = org.state.solutions.find((s) => lc(s.solutionid) === solution);
    return rows(org.state.components
      .filter((c) => named && lc(c.solution) === lc(named.uniquename) && (!type || c.type === type) && (!objects.length || objects.includes(c.objectid)))
      .map((c) => ({ solutioncomponentid: stableId('member', solution, c.type, c.objectid), componenttype: c.type, objectid: c.objectid })));
  }
  // An app's components other than its navigation, by its layer and their type (the base fake answers type 62, the navigation).
  //   GET /appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq <layer> and componenttype eq 26
  const others = /^\/appmodulecomponents\?\$select=objectid,componenttype&\$filter=_appmoduleidunique_value eq ([0-9a-fA-F-]{36}) and componenttype eq (\d+)$/.exec(where);
  if (method === 'GET' && others && others[2] !== '62') {
    return rows(org.state.appComponents.filter((c) => lc(c._appmoduleidunique_value) === lc(others[1]) && c.componenttype === Number(others[2])).map((c) => ({ objectid: c.objectid, componenttype: c.componenttype })));
      }
      return undefined;
}

org = createFakeAppsOrg({ ...options, answer });
org.state.settingDefinitions = (options.settingDefinitions || [{ settingdefinitionid: SETTING, uniquename: 'HeaderAndNavigationRefresh' }])
  .map((d) => ({ displayname: d.uniquename, ...d }));
extra.appSettings.push(...(options.appSettings || []).map((s) => ({ published: false, ...s })));

const ATTEMPTS = process.env.APP_RERUN_ATTEMPTS;
const JOURNAL = process.env.APP_RERUN_JOURNAL;
const STATE = process.env.APP_RERUN_STATE;
const text = (body) => (body === undefined || body === null ? undefined : Buffer.isBuffer(body) ? body.toString('utf8') : String(body));
const below = (url) => {
  const u = new URL(url);
  return u.pathname.replace(/^\/api\/data\/v9\.\d/, '') + decodeURIComponent(u.search);
};
const writeState = () => {
  if (STATE) fs.writeFileSync(STATE, JSON.stringify({ ...org.state, appRoles: extra.appRoles, appSettings: extra.appSettings, unexpected: org.unexpected }));
};
const kill = () => {
  writeState();
  process.kill(process.pid, 'SIGKILL');
  return new Promise(() => {});
};
process.on('exit', writeState);

// Set once a rule's 'a-point' (or arm) answer is given: see the record folder's watch below.
let armed = false;
// Set once a rule's `eio` answer is given: the next flush of a record fails (the record folder's watch below).
let failNextFlush = false;

// What someone else did to the app's setting rows between two runs, made after the earlier runs' writes are replayed:
//   'replace'    each row deleted and made again under the same definition, holding the same value: a new row id
//   'drop'       each row deleted
//   'duplicate'  a second row beside each, under the same app and definition
//   { value }    each row's value changed
function changeSettingRows(change) {
  if (!change) return;
  const all = extra.appSettings;
  if (change === 'drop') { all.length = 0; return; }
  if (change === 'replace') { for (const s of all) s.appsettingid = stableId('replaced', s.appsettingid); return; }
  if (change === 'duplicate') { all.push(...all.map((s) => ({ ...s, appsettingid: stableId('duplicate', s.appsettingid) }))); return; }
  if (change.value !== undefined) for (const s of all) s.value = change.value;
}

let replayed = null;
const replay = () => {
  if (!replayed) {
    replayed = (async () => {
      if (!JOURNAL || !fs.existsSync(JOURNAL)) return;
      for (const line of fs.readFileSync(JOURNAL, 'utf8').split('\n').filter(Boolean)) await org.request(JSON.parse(line));
      org.requests.length = 0;
      changeSettingRows(options.settingRows);
      // `appRow`: someone else changed the saved app's columns since the earlier run (each app row the earlier runs made).
      if (options.appRow) for (const app of org.state.apps) Object.assign(app, options.appRow);
    })();
  }
  return replayed;
};
// The platform answers a `$select` with those columns only (and its `@odata` annotations); the base fake answers whole rows. A reader
// that refuses a column it did not ask for would refuse the base fake and not the platform, so a collection is cut to what was asked.
//   GET /settingdefinitions?$select=settingdefinitionid,uniquename&...   ->   { "value": [{ "settingdefinitionid": "…", "uniquename": "…" }] }
function projected(req, res) {
  if (req.method !== 'GET' || !res || res.statusCode !== 200) return res;
  const select = new URL(req.url).searchParams.get('$select');
  if (!select) return res;
  let body;
  try { body = JSON.parse(res.body); } catch { return res; }
  if (!body || !Array.isArray(body.value)) return res;
  const keep = new Set(select.split(','));
  body.value = body.value.map((row) => (row && typeof row === 'object' ? Object.fromEntries(Object.entries(row).filter(([k]) => keep.has(k) || k.startsWith('@'))) : row));
  return { ...res, body: JSON.stringify(body) };
}
const apply = async (req) => {
  const res = projected(req, await org.request(req));
  if (JOURNAL && req.method !== 'GET' && res && res.statusCode >= 200 && res.statusCode <= 299) {
    fs.appendFileSync(JOURNAL, `${JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: req.body })}\n`);
  }
  return res;
};
const hungUp = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

async function request(raw) {
  await replay();
  const req = { method: String(raw.method || 'GET').toUpperCase(), url: String(raw.url), headers: { ...(raw.headers || {}) }, body: text(raw.body) };
  if (ATTEMPTS) fs.appendFileSync(ATTEMPTS, `${JSON.stringify(req)}\n`);
  let fault = null;
  let matched = null;
  for (const rule of rules) {
    if ((rule.method && rule.method !== req.method) || !rule.pattern.test(below(req.url))) continue;
    rule.seen += 1;
    if (!rule.nth || rule.nth === rule.seen) { fault = rule.answer; matched = rule; break; }
  }
  if (fault === null) return apply(req);
  if (fault === 'a-point') { const res = await apply(req); armed = true; return res; }
  if (matched && matched.arm) { try { return await answerFault(req, fault); } finally { armed = true; } }
  if (matched && matched.eio) { try { return await answerFault(req, fault); } finally { failNextFlush = true; } }
  return answerFault(req, fault);
}

async function answerFault(req, fault) {
  if (fault === 'kill-before') return kill();
  if (fault === 'kill-after') { await apply(req); return kill(); }
  if (fault === 'drop') throw hungUp();
  if (fault === 'lost') { await apply(req); throw hungUp(); }
  if (fault === 'broken') return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[{"id":' };
  if (fault === 'html') return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>Sign in</body></html>' };
  if (fault === 'cut') {
    const res = await apply(req);
    return { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: res.statusCode };
  }
  if (fault === 'unsent') {
    const { stampAnswerEvidence } = require(path.join(ROOT, 'engine', 'transport', 'answer-evidence.js'));
    return stampAnswerEvidence({ error: `getaddrinfo EAI_AGAIN ${new URL(req.url).host}`, code: 'EAI_AGAIN' }, { kind: 'not-sent', cause: 'dns', diagnosed: false });
  }
  if (fault.rows) {
    // GET /settingdefinitions?$select=settingdefinitionid,uniquename&...  ->  { "value": [{ "settingdefinitionid": "…", "uniquename": "…" }] }
    const res = await apply(req);
    const body = JSON.parse(res.body);
    const { before = [], after = [], set = {}, unset = [] } = fault.rows;
    const shaped = body.value.map((row) => {
      const out = { ...row, ...set };
      for (const k of unset) delete out[k];
      return out;
    });
    return { ...res, body: JSON.stringify({ ...body, value: [...before, ...shaped, ...after] }) };
  }
  // `apply`: the write is carried out, and answered with what the rule says rather than what the service did.
  if (fault.apply) { await apply(req); return { statusCode: fault.status, headers: { ...fault.headers }, body: fault.body || '' }; }
  if (fault.body !== undefined) return { statusCode: fault.status, headers: { ...fault.headers }, body: fault.body };
  const headers = { 'content-type': 'application/json', ...(fault.retryAfter !== undefined ? { 'retry-after': String(fault.retryAfter) } : {}) };
  const error = { ...(fault.code === null ? {} : { code: fault.code || '0x80040216' }), message: fault.message || `Refused with ${fault.status}.` };
  return { statusCode: fault.status, headers, body: JSON.stringify({ error }) };
}

// The script destructures `createAzHttpClient` when it loads, after this preload, so the replaced export is the one it receives.
const real = client.createAzHttpClient;
client.createAzHttpClient = (origin) => real(origin, { getToken: () => 'test-token', request, sleep: async () => {} });

// The record folder's file operations, watched for two kill points that do not depend on how the product names or lays out its files:
//   retirement  (APP_RERUN_KILL_AT_RETIRE) the process is killed as it is about to remove or rename a record (`.json`) there
//   the A point (a fault rule's 'a-point', or `arm: true` beside another answer) once that answer was given, the process is killed just
//               AFTER the next write in the folder is on the disk - an fsync of a file other than an unfinished `.partial`, a second
//               name (link) or a rename into the folder - or just before a removal there: "immediately after the answer was recorded".
const folder = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR || '', 'model-apps', 'app-create');
const inFolder = (p) => typeof p === 'string' && path.resolve(p).toLowerCase().startsWith(folder.toLowerCase() + path.sep);
const killNow = () => { writeState(); process.kill(process.pid, 'SIGKILL'); };
const opened = new Map();
const realOpen = fs.openSync;
fs.openSync = function openSync(p, ...rest) {
  const fd = realOpen.call(this, p, ...rest);
  if (inFolder(String(p))) opened.set(fd, String(p));
  return fd;
};
const realClose = fs.closeSync;
fs.closeSync = function closeSync(fd, ...rest) {
  opened.delete(fd);
  return realClose.call(this, fd, ...rest);
};
const realFsync = fs.fsyncSync;
fs.fsyncSync = function fsyncSync(fd, ...rest) {
  if (failNextFlush && opened.has(fd) && !/\.partial$/i.test(opened.get(fd))) {
    failNextFlush = false;
    throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO', errno: -5, syscall: 'fsync' });
  }
  const out = realFsync.call(this, fd, ...rest);
  if (armed && opened.has(fd) && !/\.partial$/i.test(opened.get(fd))) killNow();
  return out;
};
for (const name of ['linkSync', 'renameSync']) {
  const realFn = fs[name];
  fs[name] = function named(from, to, ...rest) {
    if (process.env.APP_RERUN_KILL_AT_RETIRE === '1' && name === 'renameSync' && inFolder(String(from)) && /\.json$/i.test(String(from))) killNow();
    const out = realFn.call(this, from, to, ...rest);
    if (armed && inFolder(String(to))) killNow();
    return out;
  };
}
for (const name of ['unlinkSync', 'rmSync']) {
  const realFn = fs[name];
  fs[name] = function removal(p, ...rest) {
    if (inFolder(String(p)) && ((process.env.APP_RERUN_KILL_AT_RETIRE === '1' && /\.json$/i.test(String(p))) || (armed && !/\.partial$/i.test(String(p))))) killNow();
    return realFn.call(this, p, ...rest);
  };
}

module.exports = { ROLE, SETTING, stableId };
