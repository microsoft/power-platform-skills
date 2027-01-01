'use strict';
// The reads a teardown makes before its first step (engine/teardown/preflight.js), answered for a stand-in SDK of a test about something else: no managed
// app or solution, every table with a prefix a custom one, no process flow with a table, no main form on a table that stays. The product has no way
// round these reads: with no answer it deletes nothing. A test of the preflight itself answers them on its own (teardown-preflight-real-bundle.test.js).
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

function answerOf(path) {
  const list = (value) => ({ status: 200, headers: {}, body: { value } });
  if (/^\/(?:solutions|appmodules)(?:\/[^?]*)?\?\$select=[a-z,]*\bismanaged&/.test(path)) return list([]);
  if (/^\/workflows\?\$select=workflowid,uniquename,statecode&/.test(path)) return list([]);
  const table = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,IsCustomEntity,IsManaged$/.exec(path);
  if (table) return { status: 200, headers: {}, body: { LogicalName: table[1], IsCustomEntity: table[1].includes('_'), IsManaged: false } };
  if (/^\/systemforms\?\$select=formid(?:,objecttypecode,type,name)?&\$filter=[^ ]*$/.test(path)) return list([]);
  return null;
}

/** `sdk` with those reads answered, every other request its own; an SDK that sends requests of its own (a facade of the product) is handed back as it is. */
function withPreflightAnswers(sdk) {
  if (sdk === null || typeof sdk !== 'object' || sdk[REQUEST_PORT] !== undefined) return sdk;
  const own = sdk.dataverse;
  const client = {
    ...(own && typeof own === 'object' ? own : {}),
    // Not async: a request of the stand-in's own keeps its promise turns (teardown-apply-schedule.test.js counts them).
    get(path, ...rest) {
      const answer = answerOf(path);
      if (answer) return Promise.resolve(answer);
      if (!own || typeof own.get !== 'function') return Promise.reject(new Error('this stand-in SDK has no request client'));
      return own.get(path, ...rest);
    },
  };
  return new Proxy(sdk, { get: (target, key) => (key === 'dataverse' ? client : Reflect.get(target, key, target)) });
}
/** A runner (runTeardown, teardownModelApp) whose stand-in SDK answers them. */
// `sdk` is read when the runner reads it, never before (teardown-helper-reads.test.js counts on that).
const answeringPreflight = (run) => (spec, opts, deps) => run(spec, opts, deps && new Proxy(deps, { get: (target, key) => (key === 'sdk' ? withPreflightAnswers(target.sdk) : Reflect.get(target, key, target)) }));

module.exports = { withPreflightAnswers, answeringPreflight };
