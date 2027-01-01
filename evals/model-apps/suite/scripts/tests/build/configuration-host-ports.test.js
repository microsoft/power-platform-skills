'use strict'; // @test area=build layer=unit kind=behaviour
// The configuration plan and create modules the engine holds (engine/features/configuration/: the artifacts, the create plan, the
// create bindings and the protected sets) take from their host exactly the members each operation uses, before its first effect:
// a host that hands only what the operations it runs need is never refused for a member it does not reach, and one missing a
// member an operation needs is refused, typed PORT_MISSING, with nothing read, sent or sealed. Members the module holds from its
// construction are taken there, so a host without them is refused before the module exists. The collections every old path exports
// are frozen all the way down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../helpers/configuration-fold-vectors.js');
const { libOrHost } = require('../helpers/lib-or-host.js');
const { createConfigurationArtifacts } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-artifacts.js');
const { createConfigurationCreateBindings } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-bindings.js');
const { createConfigurationCreatePlan } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-create-plan.js');
const { createConfigurationProtectedSets } = require('../../../../../../plugins/model-apps/engine/features/configuration/configuration-protected-sets.js');

// A host member whose every read throws: taking it is what the test sees.
const untouchable = (names, base = {}) => {
  const host = { ...base };
  for (const name of names) Object.defineProperty(host, name, { get() { throw new Error(`${name} was taken`); }, enumerable: true });
  return host;
};
const refused = (error) => (error && error.code === 'PORT_MISSING' ? [...error.ports] : `${error && (error.code || error.name)}: ${error && error.message}`);
const missing = (fn) => {
  try { fn(); } catch (e) { return refused(e); }
  return 'nothing refused';
};

// The artifacts' suppliers as the old path hands them: each answers the library module it names.
const SUPPLIERS = {
  createPlan: () => require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js'),
  createState: () => require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js'),
  writeTransport: () => require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js'),
  bodyCreates: () => require('../../../../../../plugins/model-apps/scripts/host/configuration-body-creates.js'),
  passthroughCreates: () => require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js'),
  copyMemory: () => require('../../../../../../plugins/model-apps/scripts/host/workspace-configuration-memory.js'),
  inventoryRefusals: () => require('../../../../../../plugins/model-apps/scripts/host/connection-inventory-refusals.js'),
};
const PLAN_ONLY = ['createPlan', 'createState', 'writeTransport', 'bodyCreates', 'inventoryRefusals'];
const without = (names) => Object.fromEntries(Object.entries(SUPPLIERS).filter(([name]) => !names.includes(name)));

let tmpRoot;
let restoreTimers;
test.before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-host-ports-'));
  restoreTimers = V.fastTimers();
});
test.after(() => {
  restoreTimers();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
async function harnessOver(C) {
  const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
  const norm = V.caseNormaliser([caseDir]);
  const h = await V.harness({ C, makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm });
  return { h, norm };
}

test('planning takes only the copy memory and the pass-through creates; applying without the write members is refused, nothing sent', async () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const spec = V.spec();
  const ref = await harnessOver(lib);
  const expected = await lib.planConfiguration(spec, { sdk: ref.h.sdk, creates: ref.h.creates });

  const C = createConfigurationArtifacts(untouchable(PLAN_ONLY, without(PLAN_ONLY)));
  const { h, norm } = await harnessOver(C);
  const ctx = { sdk: h.sdk, creates: h.creates };
  const plan = await C.planConfiguration(spec, ctx);
  assert.deepEqual(norm.value(plan), ref.norm.value(expected));
  const sent = h.org.requests.length;
  await assert.rejects(C.applyConfiguration(plan, ctx), (e) => {
    assert.deepEqual(refused(e), PLAN_ONLY);
    return true;
  });
  assert.equal(h.org.requests.length, sent, 'nothing sent');
  await assert.rejects(C.runConfigurationStep(spec, ctx), (e) => (assert.deepEqual(refused(e), PLAN_ONLY), true));
  assert.equal(h.org.requests.length, sent, 'nothing sent');
});

test('a host without the write transport alone is refused that member at apply, before any request', async () => {
  const C = createConfigurationArtifacts(without(['writeTransport']));
  const { h } = await harnessOver(C);
  const ctx = { sdk: h.sdk, creates: h.creates };
  const plan = await C.planConfiguration(V.spec(), ctx);
  const sent = h.org.requests.length;
  await assert.rejects(C.applyConfiguration(plan, ctx), (e) => (assert.deepEqual(refused(e), ['writeTransport']), true));
  assert.equal(h.org.requests.length, sent);
});

test('applying takes the write members and not the copy memory, which only planning and observing read', async () => {
  const C = createConfigurationArtifacts(untouchable(['copyMemory'], without(['copyMemory'])));
  for (const name of ['applyConfiguration', 'applyEnvironmentVariables', 'applyConnectionReferences', 'applyCustomApis', 'applyDuplicateRules', 'applySolutionVersion']) {
    assert.deepEqual(await C[name]({ operations: [], unknown: [] }, {}), await require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js')[name]({ operations: [], unknown: [] }, {}), name);
  }
  const { h } = await harnessOver(C);
  const before = h.org.requests.length;
  await assert.rejects(C.runConfigurationStep(V.spec(), { sdk: h.sdk, creates: h.creates }), (e) => (assert.deepEqual(refused(e), ['copyMemory']), true));
  assert.equal(h.org.requests.length, before, 'nothing sent');
});

test('observing takes the copy memory and the inventory refusals, and no write member', async () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const C = createConfigurationArtifacts(untouchable(['createPlan', 'createState', 'writeTransport', 'bodyCreates', 'passthroughCreates'], without(['createPlan', 'createState', 'writeTransport', 'bodyCreates', 'passthroughCreates'])));
  const ref = await harnessOver(lib);
  const { h, norm } = await harnessOver(C);
  const spec = V.spec();
  assert.deepEqual(norm.value(await C.observeConfiguration(spec, { sdk: h.sdk })), ref.norm.value(await lib.observeConfiguration(spec, { sdk: ref.h.sdk })));
  const bare = createConfigurationArtifacts({});
  const before = h.org.requests.length;
  await assert.rejects(bare.observeConfiguration(spec, { sdk: h.sdk }), (e) => (assert.deepEqual(refused(e), ['copyMemory', 'inventoryRefusals']), true));
  assert.equal(h.org.requests.length, before);
});

// The create bindings' host as the old path hands it.
function bindingsHost() {
  const { apiPath, headerValue } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
  const { sentProjection } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
  const { CODES, acceptSaved } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
  const { createIntentCatalog } = require('../../../../../../plugins/model-apps/scripts/host/creates-port.js');
  return {
    artifacts: require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js'),
    apiPath: (...args) => apiPath(...args),
    headerValue: (...args) => headerValue(...args),
    sentProjection: (...args) => sentProjection(...args),
    CODES,
    acceptSaved: (...args) => acceptSaved(...args),
    createIntentCatalog: (...args) => createIntentCatalog(...args),
    parseUrl(produce, base) { return arguments.length < 2 ? new URL(produce()) : new URL(produce(), base); },
    bytesText: (raw) => (Buffer.isBuffer(raw) ? raw.toString('utf8') : undefined),
    cloneStructured: (produce) => structuredClone(produce()),
  };
}

test('the create bindings take their held members when made, the URL parser at the first page read, before it is sent, and the clone before a plan is checked or an artifact read', async () => {
  for (const name of ['artifacts', 'apiPath', 'headerValue', 'sentProjection', 'CODES', 'acceptSaved', 'createIntentCatalog']) {
    const host = bindingsHost();
    delete host[name];
    assert.deepEqual(missing(() => createConfigurationCreateBindings(host)), [name], name);
  }
  const B = createConfigurationCreateBindings(untouchable(['parseUrl', 'bytesText', 'cloneStructured'], bindingsHost()));
  const asked = [];
  const dataverse = { get: async (p) => { asked.push(p); return { value: [] }; }, getAbsolute: async (u) => { asked.push(u); return { value: [] }; } };
  await assert.rejects(B.readAllPages(dataverse, 'customapis?$select=customapiid'), (e) => (assert.deepEqual(refused(e), ['parseUrl']), true));
  assert.deepEqual(asked, [], 'nothing read');
  const classifier = missing(() => B.createClassifier([]));
  assert.deepEqual(classifier, ['parseUrl', 'bytesText']);
  const input = untouchable(['kind', 'key', 'plan', 'rows', 'solution']);
  for (const name of ['observe', 'editShapeOf', 'readConfigurationConflicts', 'readMembers']) {
    await assert.rejects(B[name](dataverse, input), (e) => (assert.deepEqual(refused(e), ['parseUrl']), true), name);
  }
  assert.deepEqual(asked, [], 'nothing read');
  assert.deepEqual(missing(() => B.planOf(V.spec(), { kind: 'notAKind' })), ['cloneStructured']);
  const options = untouchable(['kind', 'key', 'bindings', 'solution', 'intentFor', 'boundIdOf', 'componentTypes', 'boundSlots', 'keptChildren', 'bases', 'baseGeneration', 'childIdOf', 'asIs']);
  assert.deepEqual(missing(() => B.planOf(V.spec(), options)), ['cloneStructured'], 'before its options are read');
  assert.deepEqual(missing(() => B.planOf(V.spec(), null)), ['cloneStructured'], 'before its options are destructured');
  assert.equal(B.planOf.length, 1);
  assert.deepEqual(missing(() => B.artifactFor(input)), ['cloneStructured']);
});

test('the create bindings hand the URL parser the arguments the module always passed: a page link alone, a query with its fixed base', async () => {
  const counts = [];
  const host = bindingsHost();
  const parse = host.parseUrl;
  host.parseUrl = function (...args) { counts.push(args.length); return parse(...args); };
  const B = createConfigurationCreateBindings(host);
  const link = 'https://contoso.crm.dynamics.com/api/data/v9.2/customapis?$skiptoken=2';
  const pages = { first: { status: 200, body: { value: [1], '@odata.nextLink': link } }, [link]: { status: 200, body: { value: [2] } } };
  const dataverse = { get: async () => pages.first, getAbsolute: async (u) => pages[u] };
  assert.deepEqual(await B.readAllPages(dataverse, '/customapis'), { complete: true, rows: [1, 2] });
  assert.deepEqual(counts, [1]);
  counts.length = 0;
  const A = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const s = V.spec();
  const rule = s.duplicateDetectionRules[0];
  const p = B.planOf(s, { kind: 'duplicateRule', key: rule.key, bindings: A.readDeploymentBindings({}, s), solution: s.solution.uniqueName, componentTypes: { duplicaterule: 4414, duplicaterulecondition: 4416 } });
  const id = p.rows.find((r) => r.kind === 'duplicateRule').id;
  const got = B.createClassifier([{ token: 'r', planned: p }])({ method: 'POST', url: `https://contoso.crm.dynamics.com/api/data/v9.2/duplicaterules(${id})/Microsoft.Dynamics.CRM.PublishDuplicateRule`, headers: {}, body: '{}' });
  assert.equal(got && got.kind, 'rule-state');
  assert.deepEqual(counts, [2]);
});

test('the create plan takes its members when made', () => {
  const lib = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
  const host = { artifacts: require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js'), bindings: require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js'), createIntentCatalog: () => ({}) };
  for (const name of Object.keys(host)) {
    const partial = { ...host };
    delete partial[name];
    assert.deepEqual(missing(() => createConfigurationCreatePlan(partial)), [name], name);
  }
  assert.deepEqual(Object.keys(createConfigurationCreatePlan(host)), Object.keys(lib));
});

test('sealing a protected port without the answer check is refused before anything is handed or sealed', () => {
  const sets = createConfigurationProtectedSets({});
  const port = {};
  const handed = [];
  const bodies = untouchable(['run', 'update', 'read']);
  assert.deepEqual(missing(() => sets.sealOperationSeam(port, {}, bodies, (open) => handed.push(open))), ['answeredBy']);
  assert.deepEqual(handed, []);
  assert.throws(() => sets.protectedOperationSeam(port), { name: 'TypeError', message: 'protectedOperationSeam needs a protected configuration port' });
  assert.equal(missing(() => sets.portValuePair({ claimed: {}, terminal: {} }, () => new Error('incomplete'))), 'nothing refused');
});

test('every collection the configuration modules export is frozen all the way down', () => {
  const unfrozen = [];
  const seen = new Set();
  const walk = (value, where) => {
    if (value === null || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (!Object.isFrozen(value)) unfrozen.push(where);
    for (const key of Reflect.ownKeys(value)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if ('value' in d) walk(d.value, `${where}.${String(key)}`);
    }
  };
  for (const name of ['artifacts', 'create-plan', 'create-bindings', 'protected-sets']) {
    const mod = require(libOrHost(`configuration-${name}`));
    for (const [key, value] of Object.entries(mod)) walk(value, `${name}:${key}`);
  }
  assert.deepEqual(unfrozen, []);
});
