'use strict'; // @test area=build layer=root kind=pin
// The entry's own parts of the build root (scripts/host/engine-build-parts.js), composed into a real root over a loopback
// Dataverse: the readers are the host's page backend and verify's isolated reader, each over the client the root hands it and
// sending nothing when it is made; the terminal part is the configuration family's own value POST, removal code and value entrance,
// and the managed feature runner (host/managed-feature-contract.js) itself;
// and the production factory refuses a composition that leaves a part out, before anything is sent.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
// Before any part loads: the ambient route's Azure CLI session (host/sdk-http-client.js createAzHttpClient, the client an ambient
// makeSdk builds its SDKs over) and the ambient socket it sends on (host/dataverse-auth.js makeRequest) are counted, and the socket
// refuses, so a part that makes a session beside the root's is seen however it imports it and never reaches the network.
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const ambient = { sessions: 0, requests: 0 };
auth.makeRequest = async () => { ambient.requests += 1; throw new Error('the ambient socket was reached'); };
const sdkHttp = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const AMBIENT_CLIENT = sdkHttp.createAzHttpClient;
sdkHttp.createAzHttpClient = (...args) => { ambient.sessions += 1; return AMBIENT_CLIENT(...args); };
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createBuildHost } = require('../../../../../../plugins/model-apps/scripts/host/build-root.js');
const { engineBuildHost } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-host.js');
const { makeApplyBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { makers: PRODUCTION_MAKERS } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { FAMILIES } = require('../../../../../../plugins/model-apps/scripts/host/build-root-leases.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { loopbackAgent } = require('../helpers/write-root-probe.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const bindings = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
const entrance = require('../../../../../../plugins/model-apps/scripts/host/configuration-value-entrance.js');
const contract = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const context = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const protectedModule = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');
const { checkedRunOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-checked-run.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { witness, answer } = require('../helpers/build-root-witness.js');

const ENV = 'https://contoso.crm.dynamics.com';
const ended = { r: { ok: true }, thrown: null };

test('the parts made for one build are the connection read, the six readers and the frozen terminal of the configuration family\'s own members, the managed feature runner, unwrapped, the protected hookup maker, the plain creation port maker and the ordinary registration check', () => {
  const parts = engineBuildParts(ENV);
  assert.deepEqual(Object.keys(parts.readers).sort(), ['dryCreate', 'exactRow', 'genpage', 'isolatedReader', 'localDraft', 'workflowReclaim']);
  assert.ok(Object.isFrozen(parts.readers) && Object.isFrozen(parts.terminal));
  const { protectedConfigurationFor, plainCreates, consumeOrdinaryClaim, ...rest } = parts.terminal;
  assert.equal(typeof plainCreates, 'function');
  assert.equal(consumeOrdinaryClaim(Object.freeze({ dashboardId: '55555555-5555-4555-8555-555555555555', token: 'hold-1' }), {}), false, 'the ordinary registration check admits no claim it did not issue');
  assert.deepEqual(rest, {
    postValue: bindings.postPlannedVariableValue, deleteCode: bindings.DELETE_CODE,
    classifierFor: entrance.classifierFor, acceptValueResult: entrance.acceptValueResult,
    runManagedFeature: contract.runManagedFeature,
  });
  assert.equal(typeof protectedConfigurationFor, 'function');
  assert.notEqual(protectedConfigurationFor, context.protectedConfigurationFor, 'the hookup maker is the adapter that supplies the driver, never the bare factory');
});

// A loopback TLS server answering every GET for the org with the organization table's metadata and one row of it, and the socket a
// build host is handed for it.
async function secureOrg() {
  const certificate = makeTestCertificate();
  const seen = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push({ method: req.method, url: decodeURIComponent(req.url), host: req.headers.host, auth: req.headers.authorization || null });
      const body = Buffer.from(JSON.stringify({ EntitySetName: 'organizations', LogicalName: 'organization', PrimaryIdAttribute: 'organizationid', value: [{ languagecode: 1033 }] }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const agent = loopbackAgent(server.address().port, certificate);
  return { seen, agent, close: () => new Promise((resolve) => { agent.destroy(); server.closeAllConnections(); server.close(resolve); }) };
}

test('engineBuildParts lists the six parts and a production root composes over them', async (t) => {
  // The production engine host refuses an input it cannot take a fixed environment from, before it reads anything of it.
  const read = [];
  const trap = new Proxy({}, { get: (_target, key) => { read.push(String(key)); return undefined; } });
  await assert.rejects(engineBuildHost.make(trap), (e) => e.code === 'build-host-refused');
  assert.deepEqual(read, [], 'the engine build host read nothing of its input');

  const tokens = [];
  const getAuthToken = auth.getAuthToken;
  auth.getAuthToken = (origin, options) => { tokens.push({ origin, fresh: Boolean(options && options.fresh) }); return 'token'; };
  t.after(() => { auth.getAuthToken = getAuthToken; });
  const server = await secureOrg();
  try {
    const parts = engineBuildParts(ENV, { host: { agents: { https: server.agent } } });
    assert.deepEqual(Object.keys(parts).sort(), ['bases', 'connections', 'makers', 'readers', 'terminal', 'writeRoot']);
    assert.equal(parts.bases, makeApplyBases, 'the bases are the host\'s own apply bases, made over the root\'s one Dataverse session');
    assert.equal(parts.makers, PRODUCTION_MAKERS, 'the six production makers, none stood in');
    assert.deepEqual(Object.keys(parts.makers).sort(), [...FAMILIES].sort());
    // A stand-in for one family (here the publication maker's function in the plain slot) is refused before anything is made.
    assert.throws(() => createBuildHost({ ...parts, makers: { ...parts.makers, plain: parts.makers.publication } }), (e) => e.code === 'not-composed');
    const host = createBuildHost(parts);
    const sealed = [];
    const built = await host.make({
      route: 'engine', env: ENV, spec: { solution: { uniqueName: 'contoso_items' } }, workspaceDir: makeTempDir('ma-engine-build-parts-'), authoringLanguageCode: 1033,
      throttle: makeThrottleBudget(), persistent: true, apply: true, previewPush: false,
      roles: { commandState: false, translationExport: false, connectivity: false }, workflow: 'off', managed: false,
      seal: (ops, ref) => { const made = Object.freeze({}); sealed.push({ ops, ref }); return made; },
      bootstrap: Object.freeze({ whoAmI: async () => ({ status: 200, data: {} }), provisionedLanguages: async () => null }),
    });
    assert.equal(built.route, 'engine');
    assert.deepEqual([tokens, server.seen], [[], []], 'the root is made without a token read or a send');
    try {
      await built.withAttempt('attempt', async (lease) => {
        const [{ ops }] = sealed;
        assert.deepEqual(Object.keys(ops).sort(), [...FAMILIES].sort(), 'each family\'s port, made by its production maker');
        assert.deepEqual(Object.keys(ops.managed), ['set', 'creates']);
        assert.deepEqual(Object.keys(ops.workflow), ['effect', 'bindStore']);
        assert.deepEqual(Object.keys(ops.theme), ['open']);
        await lease.sdk.queryRecords('organization', { select: ['languagecode'], top: 1 });
      });
    } finally {
      await built.settle(ended);
    }
    assert.ok(server.seen.length > 0, 'the lease\'s read was sent');
    for (const s of server.seen) assert.deepEqual([s.method, s.host, s.auth], ['GET', 'contoso.crm.dynamics.com', 'Bearer token'], s.url);
    assert.deepEqual(tokens.map((x) => x.origin), [ENV], 'one Dataverse credential, read at the first send');
    assert.deepEqual(ambient, { sessions: 0, requests: 0 }, 'no ambient session was made and the ambient socket was never reached');
  } finally {
    await server.close();
  }
});

test('the hookup maker hands the factory today\'s driver and fresh sets of the carrier\'s tokens for each call, and a real call makes the eight-member hookup over a genuine managed create context', () => {
  const seen = [];
  const real = context.protectedConfigurationFor;
  context.protectedConfigurationFor = (...args) => { seen.push(args); return real(...args); };
  try {
    const { terminal } = engineBuildParts(ENV);
    const store = openManagedContext({ workspaceDir: makeTempDir('engine-parts-hookup-'), environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso', barrier: createPublicationBarrier() }).store;
    const gate = Object.freeze({ boundTo: () => true });
    const carrier = Object.freeze({ env: ENV, approvals: Object.freeze(['adopt:view:one']), retirements: Object.freeze(['retire:view:two@t']) });
    const first = terminal.protectedConfigurationFor(gate, store, carrier);
    const second = terminal.protectedConfigurationFor(gate, store, carrier);
    assert.equal(seen.length, 2);
    for (const [g, s, args, loadDriver] of seen) {
      assert.equal(g, gate);
      assert.equal(s, store);
      assert.deepEqual(Object.keys(args).sort(), ['approvals', 'env', 'retirements']);
      assert.equal(args.env, ENV);
      assert.ok(args.approvals instanceof Set && args.retirements instanceof Set);
      assert.deepEqual([...args.approvals], ['adopt:view:one']);
      assert.deepEqual([...args.retirements], ['retire:view:two@t']);
      assert.equal(typeof loadDriver, 'function', 'the driver is supplied');
      assert.deepEqual(loadDriver(), { notFoundCode: bindings.NOT_FOUND_CODE, createProtectedConfiguration: protectedModule.createProtectedConfiguration });
    }
    assert.notEqual(seen[0][2].approvals, seen[1][2].approvals, 'a fresh set for each call');
    assert.notEqual(seen[0][2].retirements, seen[1][2].retirements);
    for (const hookup of [first, second]) {
      assert.deepEqual(Object.keys(hookup).sort(), ['ctx', 'gate', 'obligations', 'port', 'preflight', 'publicationHint', 'store', 'sweep']);
      assert.equal(hookup.store, store);
      assert.equal(hookup.gate, gate);
      assert.equal(typeof checkedRunOf(hookup.ctx), 'function', 'a genuine managed create context');
    }
    assert.notEqual(first.ctx, second.ctx, 'each call is its own hookup: the root, not the maker, keeps one per build');
    for (const bad of [undefined, null, new Set(['a']), 'a', Object.freeze({ 0: 'a', length: 1 })]) {
      assert.throws(() => terminal.protectedConfigurationFor(gate, store, { ...carrier, approvals: bad }), /approvals are an array/);
      assert.throws(() => terminal.protectedConfigurationFor(gate, store, { ...carrier, retirements: bad }), /retirements are an array/);
    }
    assert.equal(seen.length, 2, 'a carrier without token arrays is refused before the factory is asked');
  } finally {
    context.protectedConfigurationFor = real;
  }
});

test('over a root, a lease\'s isolated reader and page backend are made over the lease\'s own session: nothing is sent when either is made, a session opened is the lease\'s to release, and no write is sent', async () => {
  const sent = [];
  const parts = engineBuildParts(ENV);
  const w = await witness({ readers: parts.readers, terminal: parts.terminal, writeRootExtra: { barrier: createPublicationBarrier() }, serverAnswer: (s) => { sent.push(s); return answer(s); } });
  try {
    assert.equal(w.error, null);
    const minted = sent.length;
    await w.built.withAttempt('attempt', async (lease) => {
      assert.equal(sent.length, minted, 'the lease\'s readers send nothing as they are made');
      const before = sent.length;
      const backend = await lease.genpage();
      assert.equal(sent.length, before, 'the page backend sends nothing as it is made');
      assert.equal(typeof backend.dispose, 'function');
      const session = await lease.isolatedReader({ themeReads: true });
      assert.equal(typeof session.sdk, 'object');
      assert.equal(typeof session.dispose, 'function');
      await session.dispose();
      await backend.dispose();
    });
    assert.deepEqual(sent.filter((s) => s.method !== 'GET').map((s) => `${s.method} ${s.path}`), []);
  } finally {
    try { await w.built.settle(ended); } finally { await w.server.close(); }
  }
});

test('each reader maker sends nothing as it is made, and what either reads goes through the client it was handed', async () => {
  const calls = [];
  const client = {};
  for (const m of ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
    client[m] = async (url) => { calls.push(`${m} ${url}`); return { status: 200, headers: {}, body: { value: [{ languagecode: 1033 }] } }; };
  }
  const { readers } = engineBuildParts(ENV);
  const open = readers.isolatedReader(client, ENV);
  const backend = await readers.genpage(client, ENV);
  const dry = readers.dryCreate(client.get, ENV);
  assert.equal(typeof dry, 'function');
  assert.deepEqual(calls, [], 'nothing is sent when a reader is made');
  try {
    // What the stand-in answers need not satisfy the read; that it reached the client handed in is what is checked.
    await backend.baseLanguage().catch(() => {});
    assert.ok(calls.length > 0 && calls.every((c) => c.startsWith(`get ${ENV}/`)), 'the page backend reads through the page client');
    calls.length = 0;
    const session = await open({ themeReads: true });
    try {
      await session.sdk.queryRecords('organization', { select: ['languagecode'], top: 1 }).catch(() => {});
    } finally { await session.dispose(); }
    assert.ok(calls.length > 0 && calls.every((c) => c.startsWith(`get ${ENV}/`)), 'the isolated reader reads through the Dataverse client');
  } finally { await backend.dispose(); }
});

test('each reader maker refuses a missing client as it is made, so neither can fall back to a session of its own', async () => {
  const { readers } = engineBuildParts(ENV);
  for (const missing of [undefined, null, false, 'client']) {
    assert.throws(() => readers.isolatedReader(missing, ENV), TypeError, `isolated reader: ${String(missing)}`);
    await assert.rejects(readers.genpage(missing, ENV), TypeError, `page backend: ${String(missing)}`);
    assert.throws(() => readers.dryCreate(missing, ENV), TypeError, `dry create: ${String(missing)}`);
  }
});

const ROW = '11111111-1111-4111-8111-111111111111';
const PARENT = '22222222-2222-4222-8222-222222222222';
// One answer per GET, recorded: what the exact-row reader asks and is answered.
const answering = (reply) => {
  const asked = [];
  return { asked, get: async (path) => { asked.push(path); return typeof reply === 'function' ? reply(path) : reply; } };
};

test('the exact-row reader answers 200 only for the decoded row at the id, 404 only for Dataverse\'s own absence, and refuses target-absent for anything else, with no row body', async () => {
  const { readers } = engineBuildParts(ENV);
  const present = answering({ status: 200, body: { environmentvariablevalueid: ROW, _environmentvariabledefinitionid_value: PARENT, value: 'private' } });
  assert.deepEqual(await readers.exactRow(present.get, 'environmentVariableValue', ROW), { status: 200 });
  assert.deepEqual(present.asked, [`/environmentvariablevalues(${ROW})?$select=environmentvariablevalueid,value,_environmentvariabledefinitionid_value`], 'one exact-id read');
  const absent = answering({ status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } });
  assert.deepEqual(await readers.exactRow(absent.get, 'environmentVariableValue', ROW), { status: 404 });
  assert.equal(absent.asked.length, 1);
  const refused = [
    ['another row', { status: 200, body: { environmentvariablevalueid: PARENT, _environmentvariabledefinitionid_value: PARENT } }],
    ['a 2xx without the selected parent column', { status: 200, body: { environmentvariablevalueid: ROW } }],
    ['a 2xx with no body', { status: 204, body: undefined }],
    ['a list answer', { status: 200, body: { value: [{ environmentvariablevalueid: ROW, _environmentvariabledefinitionid_value: PARENT }] } }],
    ['a 404 without Dataverse\'s code', { status: 404, body: '<html>not found</html>' }],
    ['a server failure', { status: 500, body: { error: { code: '0x80040216' } } }],
  ];
  for (const [what, reply] of refused) {
    const r = answering(reply);
    const e = await readers.exactRow(r.get, 'environmentVariableValue', ROW).then(() => null, (err) => err);
    assert.equal(e && e.code, 'target-absent', what);
    assert.equal(r.asked.length, 1, `${what}: one read`);
    assert.ok(!('row' in e) && !('body' in e) && !('decoded' in e), `${what}: no row leaves`);
  }
  const thrown = await readers.exactRow(async () => { throw new Error('socket reset'); }, 'environmentVariableValue', ROW).then(() => null, (err) => err);
  assert.equal(thrown.code, 'target-absent', 'a read that throws proves nothing');
  for (const [kind, id] of [['view', ROW], ['environmentVariableValue', 'not-a-guid'], [undefined, ROW]]) {
    const r = answering({ status: 200, body: {} });
    assert.equal((await readers.exactRow(r.get, kind, id).then(() => null, (err) => err)).code, 'target-absent', `${kind} ${id}`);
    assert.equal(r.asked.length, 0, `${kind} ${id}: nothing is read for a target that is not a configuration row`);
  }
  for (const missing of [undefined, null, {}, 'get']) {
    assert.equal((await readers.exactRow(missing, 'environmentVariableValue', ROW).then(() => null, (err) => err)).code, 'target-absent', `no read: ${String(missing)}`);
  }
});

// A provision workspace's two local reads (creates-local.js says what each answers), recorded.
const workspace = (listed, changes) => {
  const calls = [];
  return {
    calls,
    listArtifacts: async (type) => { calls.push(`list ${type}`); return listed; },
    diffArtifact: async (type, id) => { calls.push(`diff ${type} ${id}`); return { artifactType: type, artifactId: id, changes }; },
  };
};

test('the local draft check answers true only for a pending create whose draft hashes as the artifact does, reads the workspace once, and throws its read failure as it is', async () => {
  const { readers } = engineBuildParts(ENV);
  const artifact = { id: ROW, name: 'Active contacts', columns: ['fullname', 'emailaddress1'] };
  const reordered = { columns: ['fullname', 'emailaddress1'], name: 'Active contacts', id: ROW };
  const pending = (draft) => workspace([{ id: ROW, isDirty: true }], [{ pointer: '', type: 'added', newValue: draft }]);
  const same = pending(reordered);
  assert.equal(await readers.localDraft(same, 'view', ROW, artifact), true, 'the same draft, whatever its key order');
  assert.deepEqual(same.calls, [`list view`, `diff view ${ROW}`], 'one read of the workspace');
  for (const [what, local] of [
    ['a changed draft', pending({ ...artifact, name: 'Edited' })],
    ['a fresh workspace', workspace([], [])],
    ['a synced copy', workspace([{ id: ROW, isDirty: false }], [])],
    ['a synced copy with an edit', workspace([{ id: ROW, isDirty: true }], [{ pointer: '/name', type: 'changed', oldValue: 'A', newValue: 'B' }])],
  ]) assert.equal(await readers.localDraft(local, 'view', ROW, artifact), false, what);
  const unreadable = workspace([{ id: ROW }, { id: ROW }], []);
  const e = await readers.localDraft(unreadable, 'chart', ROW, artifact).then(() => null, (err) => err);
  assert.equal(e && e.code, 'create-completion-required', 'the workspace\'s own failure');
  const failing = { listArtifacts: async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); }, diffArtifact: async () => ({ changes: [] }) };
  assert.equal((await readers.localDraft(failing, 'view', ROW, artifact).then(() => null, (err) => err)).code, 'EIO', 'a read that throws is thrown as it is');
});
// The private reader of an engine-route activation reclaim (engine/features/process-flows/workflow-reclaim-workspace.js, composed here). Every SDK and storage
// it makes, and every disposal, is seen through the modules the part calls at each use; every file, socket and process call made
// while an operation runs is recorded, so a scratch SDK that touched a disk, opened its own transport or ran a process is caught.
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const memoryStorage = require('../../../../../../plugins/model-apps/engine/support/memory-storage.js');
const lifetime = require('../../../../../../plugins/model-apps/engine/transport/sdk-lifetime.js');
const { createWorkflowWire, ORIGIN: WF_ORIGIN } = require('../helpers/workflow-wire.js');
const { clientOver } = require('../helpers/managed-wire.js');
const { compileRuleIntent } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');

const WRITE_LIKE = /write|append|mkdir|mkdtemp|rm|unlink|rename|copy|cp$|truncate|symlink|link|utimes|chmod|chown|open/i;
async function trapped(work) {
  const seen = [];
  const undo = [];
  const watch = (mod, name, what) => {
    for (const key of Object.keys(mod)) {
      const fn = mod[key];
      if (typeof fn !== 'function' || /^[A-Z]/.test(key)) continue;
      mod[key] = function trap(...args) { seen.push(`${what}.${key} ${typeof args[0] === 'string' ? args[0] : ''}`); return Reflect.apply(fn, this, args); };
      undo.push(() => { mod[key] = fn; });
    }
  };
  watch(require('node:fs'), 'fs', 'fs');
  watch(require('node:fs').promises, 'fsp', 'fs.promises');
  for (const name of ['http', 'https', 'net', 'tls', 'child_process']) watch(require(`node:${name}`), name, name);
  try {
    return { out: await work().then((value) => ({ value }), (error) => ({ error })), seen };
  } finally {
    for (const u of undo.reverse()) u();
  }
}
function watchedFactories() {
  const made = { sdks: [], storages: [], disposed: [] };
  const was = { sdk: makerSdk.createMakerSdk, storage: memoryStorage.createMemoryStorage, dispose: lifetime.disposeSdk };
  makerSdk.createMakerSdk = (options) => { const sdk = was.sdk(options); made.sdks.push({ options, sdk }); return sdk; };
  memoryStorage.createMemoryStorage = (limits) => { made.storages.push(limits); return was.storage(limits); };
  lifetime.disposeSdk = (sdk) => { made.disposed.push(sdk); return was.dispose(sdk); };
  return { made, restore: () => { makerSdk.createMakerSdk = was.sdk; memoryStorage.createMemoryStorage = was.storage; lifetime.disposeSdk = was.dispose; } };
}
// A client over the workflow wire that hands on its GETs and refuses (and records) any other verb, as the lease's reader client does.
function getOnly(wire) {
  const inner = clientOver(wire);
  const calls = [];
  const client = { get: (...args) => { calls.push(`get ${args[0]}`); return inner.get(...args); } };
  for (const m of ['post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) client[m] = (...args) => { calls.push(`${m} ${args[0]}`); return Promise.reject(new Error(`a ${m} was attempted`)); };
  return { client, calls };
}

test('the workflow reclaim reader refuses a missing client before it makes anything, and its operations are made only when called', () => {
  const { readers } = engineBuildParts(WF_ORIGIN);
  const { made, restore } = watchedFactories();
  try {
    for (const missing of [undefined, null, 'client', () => {}]) assert.throws(() => readers.workflowReclaim(missing, WF_ORIGIN), TypeError);
    const ops = readers.workflowReclaim(getOnly(createWorkflowWire()).client, WF_ORIGIN, 1033);
    assert.ok(Object.isFrozen(ops));
    assert.deepEqual(Object.keys(ops).sort(), ['prepareDraft', 'readBody'], 'a body read and a draft preparation, and no SDK, storage or writer');
    assert.deepEqual(made, { sdks: [], storages: [], disposed: [] }, 'no SDK or storage is made before an operation is called');
  } finally { restore(); }
});

test('each reclaim operation is one fresh SDK over bounded memory storage and the client it was handed alone: GETs only, no file, socket or process, a detached answer, disposed before it settles', async () => {
  const { readers } = engineBuildParts(WF_ORIGIN);
  const wire = createWorkflowWire();
  const { client, calls } = getOnly(wire);
  const before = { ...ambient };
  const ops = readers.workflowReclaim(client, WF_ORIGIN, 1033);
  const { made, restore } = watchedFactories();
  try {
    const ROW_ID = '33a8c95b-2185-5944-b49e-a4140fb93535';
    const missing = await trapped(() => ops.readBody('rule', ROW_ID));
    const draft = { ...compileRuleIntent({ entity: 'new_ticket', name: 'Hide notes when closed', reconcile: 'declared',
      conditions: [{ key: 'closed', field: 'new_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
      actions: [{ key: 'hide-notes', type: 'SetVisibility', field: 'new_notes', visible: false }] }), status: 'Draft' };
    const prepared = await trapped(() => ops.prepareDraft('rule', ROW_ID, draft));
    assert.equal(prepared.out.error, undefined, prepared.out.error && prepared.out.error.stack);
    const projection = prepared.out.value;
    assert.deepEqual(JSON.parse(JSON.stringify(projection)), projection, 'plain JSON');
    assert.ok(!Object.isFrozen(projection) && Object.values(projection).every((v) => typeof v !== 'function'), 'a detached copy, with nothing callable');
    for (const [what, run] of [['the read', missing], ['the preparation', prepared]]) {
      assert.deepEqual(run.seen.filter((s) => !/^fs/.test(s) || WRITE_LIKE.test(s.split(' ')[0].split('.').pop())), [], `${what}: no socket, process or file write`);
      assert.deepEqual(run.seen.filter((s) => /^fs/.test(s) && !s.includes(require('node:path').join(PLUGIN_ROOT))), [], `${what}: no file outside the plugin's own code is read`);
    }
    assert.deepEqual(calls.map((c) => c.split(' ')[0]), calls.map(() => 'get'), 'GETs only');
    assert.ok(missing.out.error && /does not exist|not found|404/i.test(`${missing.out.error.code} ${missing.out.error.message}`), 'a missing row is the SDK\'s own failure, thrown as it is');
    assert.ok(calls.length >= 2 && calls.every((c) => c.startsWith(`get ${WF_ORIGIN}/`) || c.startsWith('get /')), `on the origin only: ${calls.join(', ')}`);
    assert.deepEqual(wire.writes(), [], 'nothing written on the wire');
    assert.equal(made.sdks.length, 2, 'one SDK per operation');
    assert.deepEqual(made.storages, [{ maxBytes: 8 * 1024 * 1024, maxEntries: 4096 }, { maxBytes: 8 * 1024 * 1024, maxEntries: 4096 }], 'each over fresh, bounded memory storage');
    for (const { options } of made.sdks) {
      assert.deepEqual(Object.keys(options).sort(), ['httpClient', 'instanceUrl', 'languageCode', 'workspaceStorage'], 'no solution header, recovery, call entry or service client');
      assert.equal(options.httpClient, client, 'the client handed, as it was handed');
      assert.equal(options.instanceUrl, WF_ORIGIN);
      assert.equal(options.languageCode, 1033);
    }
    assert.deepEqual(made.disposed, made.sdks.map((s) => s.sdk), 'each SDK disposed, the failed read\'s too');
    assert.deepEqual({ ...ambient }, before, 'no ambient session or socket');
  } finally { restore(); }
});

for (const left of ['readers', 'terminal', 'connections']) {
  test(`the production factory refuses a composition without its '${left}' part, unbuilt, and nothing is sent`, async () => {
    const sent = [];
    const parts = engineBuildParts(ENV);
    const factory = (given) => {
      const composed = { ...given, readers: parts.readers, terminal: parts.terminal, connections: parts.connections };
      delete composed[left];
      return createBuildHost(composed);
    };
    await assert.rejects(
      witness({ factory, writeRootExtra: { barrier: createPublicationBarrier() }, serverAnswer: (s) => { sent.push(s); return answer(s); } }),
      (e) => e.code === 'not-composed' && e.message.includes(`'${left}'`),
    );
    assert.equal(sent.length, 0);
  });
}
