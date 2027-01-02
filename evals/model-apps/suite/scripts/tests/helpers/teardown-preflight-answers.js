'use strict';
// The reads a teardown makes before its first step (engine/teardown/preflight.js), answered for a stand-in SDK of a test about something else: no managed
// app or solution, every table with a prefix a custom one that a build of this app made (the creation record has it) and nothing outside uses, no process flow with a table, no main
// form on a table that stays. The product has no way round these reads: with no answer it deletes nothing. A test of the preflight or of what it decides answers them on its own
// (teardown-preflight-real-bundle.test.js, teardown-ownership-real-bundle.test.js).
const { createHash } = require('node:crypto');
const { recordIdOf, newRecord } = require('../../../../../../plugins/model-apps/engine/contract/creation-record.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { encodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
const { encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
// One id for one name, in every run.
const idOf = (name) => { const hex = createHash('sha256').update(String(name).toLowerCase()).digest('hex'); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };
const MADE = '2026-10-01T00:00:00Z';
const PLACE = { organization: idOf('the organization'), solution: idOf('the solution') };
const GONE_APP = idOf('an app an earlier teardown deleted');
// What a stand-in's app is, `(uniqueName) => rows` as its SDK's `resolveArtifact('app')` answers them, for a test that counts or lists that SDK's own calls: the
// teardown's look at the app is a request of its own, no call of the SDK, and must not read as one.
const APP_OF = Symbol('the app the first look of a teardown finds');
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

// `made`: what was handed out as made by a build, which the record then has: { kind, id, name }.
function answerOf(path, made, appOf, place = PLACE) {
  const ok = (body) => ({ status: 200, headers: {}, body });
  const list = (value) => ok({ value });
  const give = (kind, name, id = idOf(`${kind} ${name}`)) => { if (!made.some((one) => one.id === id)) made.push({ kind, id, name }); return id; };
  const solution = /^\/solutions\?\$select=[a-z,]*\bismanaged&\$filter=uniquename eq '([^']*)'/.exec(path);
  if (solution) return list([{ solutionid: place.solution, uniquename: solution[1], ismanaged: false }]);
  const table = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,MetadataId/.exec(path);
  if (table) return ok({ LogicalName: table[1], MetadataId: give('table', table[1]), CreatedOn: MADE, IsCustomEntity: table[1].includes('_'), IsManaged: false, Attributes: [], ManyToOneRelationships: [], ManyToManyRelationships: [] });
  const lookup = /^\/RelationshipDefinitions\/Microsoft\.Dynamics\.CRM\.(OneToMany|ManyToMany)RelationshipMetadata\?.*SchemaName eq '([^']+)'/.exec(path);
  if (lookup) return list([{ MetadataId: give(lookup[1] === 'OneToMany' ? 'lookup' : 'many-to-many', lookup[2]), ReferencingEntity: 'contact', ReferencingAttribute: 'contoso_lookupid', IntersectEntityName: 'contoso_link', IsManaged: false }]);
  const relationship = /^\/RelationshipDefinitions\?\$select=MetadataId&\$filter=SchemaName eq '([^']+)'/.exec(path);
  if (relationship) return list(made.filter((one) => one.name === relationship[1]).map((one) => ({ MetadataId: one.id })));
  if (/^\/EntityDefinitions\(LogicalName='[^']+'\)\/Attributes\(LogicalName='[^']+'\)\?\$select=MetadataId,CreatedOn$/.test(path)) return ok({ MetadataId: idOf('a column'), CreatedOn: MADE });
  if (/^\/RetrieveDependenciesForDelete\(ObjectId=[^,]+,ComponentType=(?:1|10)\)$/.test(path)) return list([]);
  if (/^\/(?:savedqueries|systemforms|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=\w+,name,\w+[^&]*&\$filter=\(/.test(path) || /^\/workflows\?\$select=workflowid,name,primaryentity&/.test(path)) return list([]);
  if (path === '/WhoAmI()') return ok({ OrganizationId: PLACE.organization });
  if (path.startsWith(`/webresourceset(${recordIdOf(sha256Hex, place)})?`)) {
    const { id, name } = appOf();
    const entries = [...made, ...(id ? [{ kind: 'app', id, name }] : [])].map((one) => ({ ...one, at: MADE, answeredAt: MADE, run: idOf('the run'), appName: name, app: id || (name && GONE_APP) }));
    return ok({ webresourceid: recordIdOf(sha256Hex, place), ismanaged: false, content: encodeBase64(encodeUtf8(JSON.stringify({ ...newRecord(place), entries }))) });
  }
  if (path.startsWith(`/appmodules(${GONE_APP})/`)) return { status: 404, headers: {}, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
  // What of a table is saved and not published, asked before its stock views are reset (engine/teardown/stock-view-lookup.js resetHolds): nothing.
  if (/\?\$select=\w+,name,componentstate&\$filter=\w+ eq '[^']+' and componentstate ne 0$/.test(path)) return list([]);
  // The app's navigation, where no table of the app is in it: none.
  if (/^\/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=sitemapid,sitemapname,componentstate,modifiedon,_modifiedby_value&/.test(path)) return list([]);
  if (/^\/systemforms\?\$select=formid(?:,objecttypecode,type,name)?&\$filter=[^ ]*$/.test(path)) return list([]);
  return null;
}

// The app's rows with the time they were made, where the fake keeps none.
function whenMade(answer) {
  let body = null;
  try { body = JSON.parse(answer.body); } catch { return answer; }
  if (!body || !Array.isArray(body.value)) return answer;
  return { ...answer, body: JSON.stringify({ ...body, value: body.value.map((row) => (row && typeof row === 'object' && row.createdon === undefined ? { ...row, createdon: MADE } : row)) }) };
}

/**
 * The same for a test whose real SDK sends over a fake socket: `request` with what a teardown asks of its tables, who uses them and who made them answered, neither recorded nor counted by
 * the fake behind it. What it asks of the app and of the solution themselves stays the fake's. `solution` and `app` ({ id, name }, or what answers it): the ids the fake has for them;
 * without a `solution` it has none, and the look finds one.
 */
function answeringLook(request, { solution = null, app = { id: null, name: null } } = {}) {
  const made = [];
  const place = { ...PLACE, solution: String(solution || PLACE.solution).toLowerCase() };
  const appNow = () => { const { id, name } = typeof app === 'function' ? app() : app; return { id: id ? String(id).toLowerCase() : null, name: name || null }; };
  return async (req) => {
    const path = decodeURIComponent(String(req.url)).replace(/^https?:\/\/[^/]+\/api\/data\/v\d\.\d/, '');
    const own = (/^\/(?:solutions|appmodules)[/?(]/.test(path) && !(solution === null && /^\/solutions\?\$select=solutionid,uniquename,ismanaged&(?!.*\$top=)/.test(path))) || (/^\/systemforms\?\$select=formid/.test(path));
    const answer = req.method === 'GET' && !own ? answerOf(path, made, appNow, place) : null;
    if (answer) return { statusCode: answer.status, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(answer.body) };
    const theirs = request(req);
    return /^\/appmodules[^?]*\?\$select=appmoduleid,uniquename,ismanaged,createdon,modifiedon,_modifiedby_value&/.test(path) ? whenMade(await theirs) : theirs;
  };
}

/** `sdk` with those reads answered, every other request its own; an SDK that sends requests of its own (a facade of the product) is handed back as it is. */
function withPreflightAnswers(sdk) {
  if (sdk === null || typeof sdk !== 'object' || sdk[REQUEST_PORT] !== undefined) return sdk;
  const own = sdk.dataverse;
  // The app the stand-in's SDK finds is an unmanaged one. It is asked for once: for the saved layer of the first look, and handed on to the app step's own find,
  // where a find that fails fails (the first look then has none).
  let app = null;
  const made = [];
  let appSeen = null;
  const appRows = async (path) => {
    const first = path.includes('$select=appmoduleid,uniquename,');
    const uniqueName = /uniquename eq '([^']*)'/.exec(path)[1];
    uniqueNameSeen = uniqueName;
    const find = () => (typeof sdk[APP_OF] === 'function' ? sdk[APP_OF](uniqueName) : typeof sdk.resolveArtifact === 'function' ? sdk.resolveArtifact('app', { uniqueName }) : []);
    const asked = (!first && app) || Promise.resolve(find()).then((found) => ({ found: found || [] }), (error) => ({ error }));
    app = first ? asked : null;
    const { found = [], error } = await asked;
    if (found[0]) appSeen = String(found[0].id).toLowerCase();
    if (error && !first) throw error;
    return { status: 200, headers: {}, body: { value: found.map((row) => ({ appmoduleid: row.id, uniquename: 'app', name: row.name, appmoduleidunique: row.appModuleIdUnique, ismanaged: false, createdon: MADE })) } };
  };
  // The process flows of a step are the ones its SDK finds, each made by a build and without a table of its own.
  const flowRows = async (path) => {
    const filter = decodeURIComponent(/\$filter=(.*)$/.exec(path)[1]);
    const rows = typeof sdk.queryRecords === 'function' ? await sdk.queryRecords('workflow', { select: ['workflowid', 'statecode'], filter, top: 50 }) : [];
    for (const row of rows || []) made.push({ kind: 'flow', id: String(row.workflowid).toLowerCase(), name: 'flow' });
    return { status: 200, headers: {}, body: { value: (rows || []).map((row) => ({ workflowid: row.workflowid, uniquename: 'new_flow', statecode: 1, createdon: MADE })) } };
  };
  let uniqueNameSeen = null;
  const appById = async (id) => {
    const found = (await (typeof sdk[APP_OF] === 'function' ? sdk[APP_OF](uniqueNameSeen) : sdk.resolveArtifact('app', { uniqueName: uniqueNameSeen })) || []).find((row) => row.id === id);
    return found ? { status: 200, headers: {}, body: { appmoduleid: id, name: found.name, appmoduleidunique: found.appModuleIdUnique, ismanaged: false } } : { status: 404, headers: {}, body: { error: { code: '0x80040217', message: `appmodule With Id = ${id} Does Not Exist` } } };
  };
  const client = {
    ...(own && typeof own === 'object' ? own : {}),
    // Not async: a request of the stand-in's own keeps its promise turns (teardown-apply-schedule.test.js counts them).
    get(path, ...rest) {
      // The app by its id, asked for where a find by name has none and after a delete that failed: there as long as the stand-in's SDK finds it.
      const exact = /^\/appmodules\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=[a-z,]*\bismanaged$/.exec(path);
      if (exact) return appById(exact[1]);
      if (/^\/appmodules\/[^?]*\?\$select=[a-z,]*\bismanaged[,a-z_]*&/.test(path)) return appRows(path);
      if (/^\/workflows\?\$select=workflowid,uniquename,statecode,createdon&/.test(path)) return flowRows(path);
      const answer = answerOf(path, made, () => ({ id: appSeen, name: uniqueNameSeen }));
      if (answer) return Promise.resolve(answer);
      if (!own || typeof own.get !== 'function') return Promise.reject(new Error('this stand-in SDK has no request client'));
      return own.get(path, ...rest);
    },
    // A process flow is switched off and on through this client; a stand-in that has none takes it as the write of its SDK.
    async patch(path, body, ...rest) {
      if (own && typeof own.patch === 'function') return own.patch(path, body, ...rest);
      const [, id] = /^\/workflows\(([0-9a-f-]{36})\)/.exec(path);
      await sdk.updateRecord('workflow', id, body);
      return { status: 200, headers: {}, body: { '@odata.etag': 'W/"1"', workflowid: id } };
    },
  };
  // The solution step reads `ismanaged` with the solution (engine/teardown/apply.js): a stand-in that answers its SDK's find of it has an unmanaged one.
  // Not async, as above: every other query keeps its promise turns.
  const queryRecords = (table, options, ...rest) => {
    if (table === 'solution' && options && [].concat(options.select).includes('ismanaged') && typeof sdk.resolveArtifact === 'function') {
      const uniqueName = /^uniquename eq '(.*)'$/.exec(options.filter)[1].replace(/''/g, "'");
      return Promise.resolve(sdk.resolveArtifact('solution', { uniqueName })).then((found) => (found || []).map(({ id, name }) => ({ solutionid: id, uniquename: name, ismanaged: false })));
    }
    return typeof sdk.queryRecords === 'function' ? sdk.queryRecords(table, options, ...rest) : Promise.resolve([]);
  };
  return new Proxy(sdk, { get: (target, key) => (key === 'dataverse' ? client : key === 'queryRecords' && (sdk.queryRecords || sdk.resolveArtifact) ? queryRecords : Reflect.get(target, key, target)) });
}
/** A runner (runTeardown, teardownModelApp) whose stand-in SDK answers them. */
// `sdk` is read when the runner reads it, never before (teardown-helper-reads.test.js counts on that).
const answeringPreflight = (run) => (spec, opts, deps) => run(spec, opts, deps && new Proxy(deps, { get: (target, key) => (key === 'sdk' ? withPreflightAnswers(target.sdk) : Reflect.get(target, key, target)) }));

/** The same for a fake HTTP client of the SDK's own shape (`get(url)` answers { status, headers, body }); what is asked of a table that is `gone` stays the fake's. */
function clientAnsweringLook(client, { gone = () => false } = {}) {
  const made = [];
  return { ...client, get: async (url, ...rest) => {
    const path = decodeURIComponent(String(url).replace(/\+/g, ' ')).replace(/^.*?\/api\/data\/v\d\.\d/, '');
    const [, table] = /^\/EntityDefinitions\(LogicalName='([^']+)'\)/.exec(path) || [];
    return (!(table && gone(table)) && !/^\/systemforms\?\$select=formid|^\/solutions\?.*\$top=/.test(path) && answerOf(path, made, () => ({ id: null, name: null }))) || client.get(url, ...rest);
  } };
}

/** The answer to one such read, or null, for a service a test writes itself: `made` is that service's own list, empty at first; the ids are its solution's and its app's. */
const lookAnswer = (path, made, { solution, app }) => answerOf(path, made, () => app, { ...PLACE, solution });

module.exports = { MADE, lookAnswer, clientAnsweringLook, answeringLook, withPreflightAnswers, answeringPreflight, APP_OF };
