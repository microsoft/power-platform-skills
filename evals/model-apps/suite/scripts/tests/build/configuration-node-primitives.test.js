'use strict'; // @test area=build layer=unit kind=behaviour
// The create bindings' old path (host/configuration-create-bindings.js) reaches two Node globals, the URL constructor and
// structuredClone, exactly as the module always did: each global is read at its call, BEFORE the argument handed to it is
// evaluated, and the URL constructor gets the arguments the module always passed it — a next-page link alone (no base, not
// even an undefined one), a request's query against the one fixed base. A global replaced by the process (a preload, a
// polyfill) therefore sees the same calls in the same order as before. Each case swaps the global for the length of one call
// and puts the original descriptor back.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');

const SOL = 'ContosoSol';
const TYPES = { connectionreference: 10132, customapi: 10133, duplicaterule: 4414, customapirequestparameter: 10134, customapiresponseproperty: 10135, duplicaterulecondition: 4416 };
const LINK = 'https://contoso.crm.dynamics.com/api/data/v9.2/customapis?$select=customapiid&$skiptoken=page2';
const spec = (conditions = [{ key: 'e', column: 'emailaddress1', match: 'exact' }]) => ({
  minimumPluginVersion: '2.21.0', solution: { uniqueName: SOL, publisherPrefix: 'contoso' },
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', defaultValue: 'x' }],
  duplicateDetectionRules: [{ key: 'email', name: 'Same email', entity: 'contact', conditions }],
});
const planned = (s, kind, key) => B.planOf(s, { kind, key, bindings: A.readDeploymentBindings({}, s), solution: SOL, componentTypes: TYPES });

// Swap globalThis[name] for a getter over `make(original)` while `fn` runs, then restore the original descriptor.
async function withGlobal(name, make, fn) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  const replacement = make(original.value);
  Object.defineProperty(globalThis, name, { configurable: true, enumerable: original.enumerable, get: replacement.get, set() {} });
  try { return await fn(); } finally { Object.defineProperty(globalThis, name, original); }
}

test('a next-page link is parsed with the link alone: a URL that refuses an explicitly undefined base still reads both pages', async () => {
  const counts = [];
  const pages = { '/customapis?$select=customapiid': { status: 200, body: { value: [1], '@odata.nextLink': LINK } }, [LINK]: { status: 200, body: { value: [2] } } };
  const asked = [];
  const dataverse = { get: async (p) => { asked.push(p); return pages[p]; }, getAbsolute: async (u) => { asked.push(u); return pages[u]; } };
  const read = await withGlobal('URL', (Real) => {
    const strict = new Proxy(Real, {
      construct(target, args, newTarget) {
        counts.push(args.length);
        if (args.length > 1 && args[1] === undefined) throw new TypeError('an explicitly undefined base');
        return Reflect.construct(target, args, newTarget);
      },
    });
    return { get: () => strict };
  }, () => B.readAllPages(dataverse, '/customapis?$select=customapiid'));
  assert.deepEqual(read, { complete: true, rows: [1, 2] });
  assert.deepEqual(asked, ['/customapis?$select=customapiid', LINK]);
  assert.deepEqual(counts, [1]);
});

test("a request's query is parsed against the fixed base, the constructor read before its argument is made text", async () => {
  const rule = planned(spec(), 'duplicateRule', 'email');
  const id = rule.rows.find((r) => r.kind === 'duplicateRule').id;
  const log = [];
  const text = `https://contoso.crm.dynamics.com/api/data/v9.2/duplicaterules(${id})/Microsoft.Dynamics.CRM.PublishDuplicateRule`;
  const url = { toString() { log.push('stringify'); return text; } };
  const classify = B.createClassifier([{ token: 'r', planned: rule }]);
  const got = await withGlobal('URL', (Real) => {
    const counted = new Proxy(Real, {
      construct(target, args, newTarget) {
        log.push(`new(${args.map((a) => (a === undefined ? 'undefined' : typeof a === 'string' ? JSON.stringify(a) : typeof a)).join(', ')})`);
        return Reflect.construct(target, args, newTarget);
      },
    });
    return { get: () => { log.push('read URL'); return counted; } };
  }, () => classify({ method: 'POST', url, headers: {}, body: '{}' }));
  assert.deepEqual({ type: got.type, kind: got.kind, id: got.id }, { type: 'effect', kind: 'rule-state', id });
  // The first parse is the request path's (the workflow-effect kit's apiPath, which hands the object itself to the constructor
  // with the same base); the second is the query's.
  assert.deepEqual(log, [
    'read URL', 'new(object, "https://contoso.crm.dynamics.com")', 'stringify',
    'read URL', 'stringify', `new(${JSON.stringify(text)}, "https://contoso.crm.dynamics.com")`,
  ]);
});

// The clone global, logged when read ("take") and when called ("call"); the declared conditions' `find`, logged when read ("select").
function cloneLog(log) {
  return (Real) => {
    const counted = (value) => { log.push('call'); return Real(value); };
    return { get: () => { log.push('take'); return counted; } };
  };
}
function loggedConditions(log) {
  const conditions = [{ key: 'e', column: 'emailaddress1', match: 'exact' }];
  Object.defineProperty(conditions, 'find', { get() { log.push('select'); return Array.prototype.find; } });
  return conditions;
}

test("a duplicate rule's condition is cloned with the clone taken before the condition is selected, and a plan that clones nothing never takes it", async () => {
  const log = [];
  const s = spec(loggedConditions(log));
  const rule = await withGlobal('structuredClone', cloneLog(log), () => planned(s, 'duplicateRule', 'email'));
  assert.deepEqual(log, ['take', 'select', 'call']);
  assert.deepEqual(rule.rows.find((r) => r.kind === 'duplicateRuleCondition').declared, { key: 'e', column: 'emailaddress1', match: 'exact' });
  log.length = 0;
  await withGlobal('structuredClone', cloneLog(log), () => planned(s, 'environmentVariable', 'contoso_ApiBase'));
  assert.deepEqual(log, []);
});

test("an artifact is cloned with the clone taken before the plan is read: a value that is no plan is refused after the take", async () => {
  const log = [];
  const rule = planned(spec(), 'duplicateRule', 'email');
  const artifact = await withGlobal('structuredClone', cloneLog(log), () => B.artifactFor(rule));
  assert.deepEqual(log, ['take', 'call']);
  assert.ok(artifact && typeof artifact === 'object');
  log.length = 0;
  await withGlobal('structuredClone', cloneLog(log), () => assert.throws(() => B.artifactFor({ kind: 'duplicateRule' })));
  assert.deepEqual(log, ['take']);
});
