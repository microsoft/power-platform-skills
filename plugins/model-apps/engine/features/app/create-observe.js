'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// What a rerun of an interrupted unnamed `apps.js create` reads to find each operation's effect, and what each read proves: the observation
// create-reconcile.js `decide` takes, one per operation, plus the app's layer and the target solution. Every read is declared here, addressed by
// the ids the create recorded (never by a name alone), and each answer is projected through the canonical decoders of create-canonical.js:
// a read that fails, answers part of a collection, or holds a row that is not exactly this create's is `stop`, never `absent`.
//
// Pure: no Node built-in, no ambient read. Its one port is `read(path)`, a GET below the recorded service root that resolves with the client's
// answer { status, body (parsed) } and throws when no answer came back.
const C = require('./create-canonical.js');
const K = require('./create-contract.js');
const odataFilterLiteral = (v, options) => require('../../contract/odata.js').odataFilterLiteral(v, options);

const { Stop } = C;
// The SDK percent-encodes the spaces of its filters; the reads here are spelled the same way.
const q = (text) => text.replace(/ /g, '%20');

/** The reads, by what they find. Each is the shape the platform's Web API answers (and the shape the SDK's own reads use). */
const READS = {
  app: (m) => q(`/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,appmoduleidunique,name,uniquename,description,componentstate,clienttype,formfactor,navigationtype,webresourceid&$filter=appmoduleid eq ${odataGuid(m.app.id)}`),
  sitemap: (m) => q(`/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapid,sitemapnameunique,sitemapname,sitemapxml&$filter=sitemapid eq ${odataGuid(m.sitemap.id)}`),
  components: (layer, type) => q(`/appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ${odataGuid(layer)} and componenttype eq ${type}`),
  roles: () => q(`/roles?$select=roleid,_parentrootroleid_value&$filter=_roletemplateid_value eq ${K.ROLE_TEMPLATE}`),
  association: (m) => q(`/appmodules(${m.app.id})/appmoduleroles_association?$select=roleid`),
  definitions: () => q(`/settingdefinitions?$select=settingdefinitionid,uniquename&$filter=uniquename eq '${K.SETTING_NAME}'`),
  settings: (m, definitionId) => q(`/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid,value,_settingdefinitionid_value,_parentappmoduleid_value&$filter=_parentappmoduleid_value eq ${odataGuid(m.app.id)} and _settingdefinitionid_value eq ${odataGuid(definitionId)}`),
  member: (m, type, id) => q(`/solutioncomponents?$select=solutioncomponentid,componenttype,objectid&$filter=_solutionid_value eq ${odataGuid(m.solution.id)} and componenttype eq ${type} and objectid eq ${odataGuid(id)}`),
  solution: (m) => q(`/solutions?$select=solutionid,uniquename,ismanaged&$filter=uniquename eq ${odataFilterLiteral(m.solution.uniqueName, { preserveSpelling: true })}`),
  pageType: () => '/EntityDefinitions(LogicalName=\'uxagentproject\')?$select=ObjectTypeCode',
};

// One read: the rows of a complete 200 collection (or the record of a 200 single read), else a Stop naming what was read.
async function rowsOf(read, path, where, { single = false, missingIs = null } = {}) {
  let answer;
  try { answer = await read(path); } catch (e) { throw new Stop(`it could not be read (${(e && e.message) || e})`, where); }
  if (!answer || !Number.isInteger(answer.status)) throw new Stop('the read has no answer', where);
  if (missingIs !== null && answer.status === 404) return missingIs;
  if (answer.status !== 200) throw new Stop(`the read answered HTTP ${answer.status}`, where);
  return single ? C.objectOf(answer.body, where) : C.collectionOf(answer.body, where);
}

const stopOf = (e) => { if (e instanceof Stop) return { state: 'stop', why: e.message }; throw e; };
const guard = async (fn) => { try { return await fn(); } catch (e) { return stopOf(e); } };

// The app: absent, or its row - one current layer - holding exactly what this create wrote. Its layer is 'draft' while no published row exists.
async function observeApp(m, read) {
  const where = 'the app';
  const rows = await rowsOf(read, READS.app(m), where);
  if (!rows.length) return { state: 'absent' };
  const states = rows.map((r) => C.layerStateOf(r.componentstate, `${where} componentstate`));
  if (rows.length > 2 || (rows.length === 2 && states.sort().join() !== '0,1')) throw new Stop('the platform answered layers no app has', where);
  const current = rows.find((r) => r.componentstate === 1) || rows[0];
  for (const r of rows) if (C.guidOf(r.appmoduleid, `${where} id`) !== m.app.id) throw new Stop('a row of another app answered', where);
  const d = C.firstDifference({ name: m.app.name, uniquename: m.app.uniqueName, description: m.app.description },
    { name: current.name, uniquename: current.uniquename, description: current.description }, { emptyDescription: !m.app.description });
  if (d) throw new Stop(`its ${d} is not what this create wrote`, where);
  // The app's authored defaults, as the create's POST wrote them (create-contract.js): numbers compared exactly (4 is not "4"), the icon as an id.
  for (const [column, field] of [['clienttype', 'clientType'], ['formfactor', 'formFactor'], ['navigationtype', 'navigationType']]) {
    if (current[column] !== m.app[field]) throw new Stop(`its ${column} ${C.describe(current[column])} is not what this create wrote`, where);
  }
  if (C.guidOf(current.webresourceid, `${where} icon`) !== m.app.icon) throw new Stop('its icon is not the one this create wrote', where);
  const layerId = C.guidOf(current.appmoduleidunique, `${where} layer`);
  return { state: 'equal', layer: states.includes(0) ? 'published' : 'draft', layerId };
}

async function observeSitemap(m, read) {
  const where = 'the navigation';
  const rows = await rowsOf(read, READS.sitemap(m), where);
  if (!rows.length) return { state: 'absent' };
  if (rows.length > 1) throw new Stop('more than one row answered', where);
  const [row] = rows;
  if (C.guidOf(row.sitemapid, `${where} id`) !== m.sitemap.id) throw new Stop('a row of another navigation answered', where);
  const d = C.firstDifference({ sitemapnameunique: m.sitemap.uniqueName, sitemapname: m.sitemap.name }, { sitemapnameunique: row.sitemapnameunique, sitemapname: row.sitemapname });
  if (d) throw new Stop(`its ${d} is not what this create wrote`, where);
  if (C.canonicalXml(row.sitemapxml, where) !== C.canonicalXml(m.sitemap.xml, 'the recorded navigation')) throw new Stop('its XML is not the navigation this create recorded', where);
  return { state: 'equal' };
}

// The attachment: the navigation (type 62) and the pinned views (type 26) under the app's current layer - all of them, or none.
async function observeAttach(m, read, app) {
  const where = 'the app\'s components';
  // Each row is filed under the type asked for, and its type is selected: a row that names another type, or none, is not this attachment's.
  const ids = async (type) => new Set((await rowsOf(read, READS.components(app.layerId, type), where)).map((r) => {
    if (!r || typeof r !== 'object' || r.componenttype !== type) throw new Stop(`a component of type ${C.describe(r && r.componenttype)} answered for type ${type}`, where);
    return C.guidOf(r.objectid, `${where} objectid`);
  }));
  const [navs, views] = [await ids(K.SITEMAP_TYPE), m.views.length ? await ids(K.VIEW_TYPE) : new Set()];
  if (!navs.size && !views.size) return { state: 'absent' };
  const want = new Set(m.views);
  if (navs.size === 1 && navs.has(m.sitemap.id) && views.size === want.size && [...want].every((v) => views.has(v))) return { state: 'equal' };
  throw new Stop('the app holds components this create did not attach', where);
}

// The role: what the lookup finds now (a bound role must still be there under the same root; an F still finds none), and the app's
// association - hidden (404) on a draft, a list on a published app.
async function observeRole(s, read, app) {
  const { manifest: m } = s;
  const where = 'the app\'s role';
  const b = s.bindings.role || {};
  const d = disposition(s, 'role');
  // A bound role must still be the one found, whatever its answer was (an acknowledged association is to that role); an F must still find none.
  if (d !== 'L' && (b.roleId || d === 'F')) {
    const found = (await rowsOf(read, READS.roles(), `${where} lookup`)).map((r) => ({ id: C.guidOf(r.roleid, `${where} roleid`), root: r._parentrootroleid_value === null || r._parentrootroleid_value === undefined ? null : C.guidOf(r._parentrootroleid_value, `${where} root`) }));
    if (d === 'F' && found.length) throw new Stop('a System Administrator role exists now, where the create found none', where);
    if (b.roleId) {
      const now = found.find((r) => r.id === b.roleId);
      if (!now) throw new Stop(`role ${b.roleId} is no longer found`, where);
      if (b.roleRoot !== undefined && now.root !== b.roleRoot) throw new Stop(`role ${b.roleId} has another root role now`, where);
    }
  }
  if (app.state === 'absent') return { state: 'absent' };
  const rows = await rowsOf(read, READS.association(m), where, { missingIs: 'hidden' });
  if (rows === 'hidden') {
    if (app.layer !== 'draft') throw new Stop('a published app\'s associations cannot be read', where);
    return { state: 'hidden' };
  }
  const linked = new Set(rows.map((r) => C.guidOf(r.roleid, `${where} roleid`)));
  if (b.roleId && linked.has(b.roleId)) return { state: 'equal' };
  if (!linked.size) return { state: 'absent' };
  throw new Stop('the app is associated with a role this create did not associate', where);
}

// The setting: the definition (still the bound one), and the app's row of it - none, the bound row holding "2", or the bound row still holding
// its preimage.
async function observeSetting(s, read, app) {
  const { manifest: m } = s;
  const where = 'the app\'s header setting';
  const b = s.bindings.setting || {};
  const defs = (await rowsOf(read, READS.definitions(), `${where} definition`)).map((r) => {
    // The definition is asked for by name and its name is selected: a row that does not say it is the setting's is not its definition.
    if (!r || typeof r !== 'object' || r.uniquename !== K.SETTING_NAME) throw new Stop(`a definition named ${C.describe(r && r.uniquename)} answered`, where);
    return C.guidOf(r.settingdefinitionid, `${where} definition id`);
  });
  if (defs.length > 1) throw new Stop('the setting is defined twice', where);
  if (b.definitionId && defs[0] !== b.definitionId) throw new Stop(`the definition ${b.definitionId} is not the setting's definition now`, where);
  if (disposition(s, 'setting') === 'F' && defs.length) throw new Stop('the setting is defined now, where the create found no definition', where);
  if (app.state === 'absent' || !defs.length) return { state: 'absent' };
  const rows = await rowsOf(read, READS.settings(m, defs[0]), where);
  if (rows.length > 1) throw new Stop('the app holds the setting twice', where);
  if (!rows.length) {
    if (b.method === 'PATCH') throw new Stop(`the row ${b.rowId} this create updates is gone`, where);
    return { state: 'absent' };
  }
  const [row] = rows;
  const rowId = C.guidOf(row.appsettingid, `${where} row`);
  if (C.guidOf(row._parentappmoduleid_value, `${where} app`) !== m.app.id || C.guidOf(row._settingdefinitionid_value, `${where} definition`) !== defs[0]) throw new Stop('a row of another app answered', where);
  if (b.rowId && rowId !== b.rowId) throw new Stop(`the row is ${rowId}, not the row ${b.rowId} this create bound`, where);
  if (row.value === K.SETTING_VALUE) return { state: 'equal', facts: b.rowId ? {} : { rowId } };
  if (!b.method || (b.method === 'PATCH' && row.value === b.preimage)) return { state: 'preimage' };
  throw new Stop(`the row holds ${C.describe(row.value)}`, where);
}

async function observeMember(m, read, key) {
  const where = `the solution's ${key.slice('member/'.length)}`;
  const family = K.familyOf(key);
  const [type, id] = family === 'member/app' ? [K.APP_TYPE, m.app.id] : family === 'member/sitemap' ? [K.SITEMAP_TYPE, m.sitemap.id]
    : [m.pages[K.pageIndexOf(key)].type, m.pages[K.pageIndexOf(key)].id];
  const rows = await rowsOf(read, READS.member(m, type, id), where);
  if (rows.length > 1) throw new Stop('the solution holds it twice', where);
  if (rows.length && (C.guidOf(rows[0].objectid, `${where} objectid`) !== id || rows[0].componenttype !== type)) throw new Stop('another component answered', where);
  return { state: rows.length ? 'equal' : 'absent' };
}

// The target solution, as the create found it: there, unmanaged, under the same id and the unique name the create read from that row; and the
// page table's component type unchanged. A system solution is read too: its id is as fixed across attempts as any other's. A system solution
// needs no page type: it is not read.
async function observeSolution(m, read) {
  const where = 'the solution';
  const rows = await rowsOf(read, READS.solution(m), where);
  if (rows.length !== 1) throw new Stop(`${rows.length} solutions answered to ${m.solution.uniqueName}`, where);
  if (C.guidOf(rows[0].solutionid, `${where} id`) !== m.solution.id) throw new Stop('it is another solution now', where);
  if (rows[0].uniquename !== m.solution.uniqueName) throw new Stop(`its unique name is ${C.describe(rows[0].uniquename)} now`, where);
  if (rows[0].ismanaged !== false) throw new Stop('it is managed now', where);
  if (m.pages.length && m.pages[0].type !== null) {
    const def = await rowsOf(read, READS.pageType(), 'the page table', { single: true });
    if (m.pages.some((p) => p.type !== def.ObjectTypeCode)) throw new Stop(`the page table's component type is ${C.describe(def.ObjectTypeCode)} now`, 'the page table');
  }
  return { state: 'equal' };
}

const disposition = (s, key) => (s.pending === key ? 'U' : (s.ops.get(key) || {}).disposition || 'N');

/**
 * What the rerun observes of each operation of the folded state `s`, through `read`: { [key]: observation, solution? }, observation as
 * create-reconcile.js `decide` takes it. `obs.app` carries the app's `layer` and `layerId` when it is there. A closed rollback needs the app,
 * the navigation and the solution: the next attempt adds to the solution the first one found, so it is read before that attempt is begun.
 */
async function observe(s, read) {
  const { manifest: m } = s;
  const obs = {};
  obs.app = await guard(() => observeApp(m, read));
  obs.sitemap = await guard(() => observeSitemap(m, read));
  obs.solution = await guard(() => observeSolution(m, read));
  if (s.rollback && s.rollback.disposition === 'A') return obs;
  const app = obs.app.state === 'stop' ? null : obs.app;
  for (const key of s.order) {
    if (key === 'app' || key === 'sitemap') continue;
    if (!app) { obs[key] = { state: 'stop', why: 'the app could not be read' }; continue; }
    const family = K.familyOf(key);
    if (family === 'attach') obs[key] = app.state === 'absent' ? { state: 'absent' } : await guard(() => observeAttach(m, read, app));
    else if (family === 'role') obs[key] = await guard(() => observeRole(s, read, app));
    else if (family === 'setting') obs[key] = await guard(() => observeSetting(s, read, app));
    else if (family === 'publish') obs[key] = { state: app.state === 'equal' && app.layer === 'published' ? 'equal' : 'absent' };
    else obs[key] = await guard(() => observeMember(m, read, key));
  }
  return obs;
}

module.exports = { READS, observe };
