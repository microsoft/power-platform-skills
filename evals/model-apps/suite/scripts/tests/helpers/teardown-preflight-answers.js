'use strict';
// The reads a teardown makes before its first step (engine/teardown/preflight.js), answered for a stand-in SDK of a test about something else: no managed
// app or solution, every table with a prefix a custom one, no process flow with a table, no main form on a table that stays. The product has no way
// round these reads: with no answer it deletes nothing. A test of the preflight itself answers them on its own (teardown-preflight-real-bundle.test.js).
// What a stand-in's app is, `(uniqueName) => rows` as its SDK's `resolveArtifact('app')` answers them, for a test that counts or lists that SDK's own calls: the
// teardown's look at the app is a request of its own, no call of the SDK, and must not read as one.
const APP_OF = Symbol('the app the first look of a teardown finds');
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

function answerOf(path) {
  const list = (value) => ({ status: 200, headers: {}, body: { value } });
  if (/^\/(?:solutions|appmodules)(?:\/[^?]*)?\?\$select=[a-z,]*\bismanaged&/.test(path)) return list([]);
  if (/^\/workflows\?\$select=workflowid,uniquename,statecode&/.test(path)) return list([]);
  const table = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,IsCustomEntity,IsManaged$/.exec(path);
  if (table) return { status: 200, headers: {}, body: { LogicalName: table[1], IsCustomEntity: table[1].includes('_'), IsManaged: false } };
  // What of a table is saved and not published, asked before its stock views are reset (engine/teardown/stock-view-lookup.js resetHolds): nothing.
  if (/\?\$select=\w+,name,componentstate&\$filter=\w+ eq '[^']+' and componentstate ne 0$/.test(path)) return list([]);
  if (/^\/systemforms\?\$select=formid(?:,objecttypecode,type,name)?&\$filter=[^ ]*$/.test(path)) return list([]);
  return null;
}

/** `sdk` with those reads answered, every other request its own; an SDK that sends requests of its own (a facade of the product) is handed back as it is. */
function withPreflightAnswers(sdk) {
  if (sdk === null || typeof sdk !== 'object' || sdk[REQUEST_PORT] !== undefined) return sdk;
  const own = sdk.dataverse;
  // The app the stand-in's SDK finds is an unmanaged one. It is asked for once: for the saved layer of the first look, and handed on to the app step's own find,
  // where a find that fails fails (the first look then has none).
  let app = null;
  const appRows = async (path) => {
    const first = path.includes('$select=appmoduleid,uniquename,');
    const uniqueName = /uniquename eq '([^']*)'/.exec(path)[1];
    uniqueNameSeen = uniqueName;
    const find = () => (typeof sdk[APP_OF] === 'function' ? sdk[APP_OF](uniqueName) : typeof sdk.resolveArtifact === 'function' ? sdk.resolveArtifact('app', { uniqueName }) : []);
    const asked = (!first && app) || Promise.resolve(find()).then((found) => ({ found: found || [] }), (error) => ({ error }));
    app = first ? asked : null;
    const { found = [], error } = await asked;
    if (error && !first) throw error;
    return { status: 200, headers: {}, body: { value: found.map((row) => ({ appmoduleid: row.id, uniquename: 'app', name: row.name, appmoduleidunique: row.appModuleIdUnique, ismanaged: false })) } };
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
      if (/^\/appmodules\/[^?]*\?\$select=[a-z,]*\bismanaged&/.test(path)) return appRows(path);
      const answer = answerOf(path);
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

module.exports = { withPreflightAnswers, answeringPreflight, APP_OF };
