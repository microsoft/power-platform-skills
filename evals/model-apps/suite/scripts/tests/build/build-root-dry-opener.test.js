'use strict'; // @test area=build layer=root kind=behaviour
// The build root's dry create (engine/build/dry-opener.js) at the real root over a loopback Dataverse: the JSON body the push of a
// view or chart would send, worked out over a throwaway workspace of the lease's own and never sent. A view's or chart's is reached
// only through the lease's creation port (engine/build/create-port.js), whose pin works it out after the draft check. Pinned here: who
// is handed that port and for which kinds; its refusals, each before the draft is read, a workspace is made or a GET is sent; its lifetime (a task
// of the lease, cleaned up once whichever way it ends, refused once its lease is not the one being worked); and its cost — its
// metadata read is an ordinary read of the lease, and the create it works out reaches no socket, attempt or barrier.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const throwaway = require('../../../../../../plugins/model-apps/scripts/host/throwaway-sdk.js');

const ORIGINAL = throwaway.withThrowawaySdk;
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { LEASE_CODES, TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { createDryOpener } = require('../../../../../../plugins/model-apps/engine/build/dry-opener.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { evidencedBuildRoot, loopbackAgent } = require('../helpers/write-root-probe.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { secureBuildRoot } = require('../helpers/secure-build-root.js');
const { createEngineEntry, openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { witness, DEFAULTS, FAMILIES, SPEC, TERMINAL, failure, answer: emptyAnswer } = require('../helpers/build-root-witness.js');

const VIEW_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CHART_ID = 'b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2';
const ENTITIES = { contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } } };
const METADATA = /EntityDefinitions\(LogicalName='contoso_item'\)/;
const ORG = 'https://contoso.crm.dynamics.com';
const STORE = Object.freeze({ snapshot: () => ({}) });
const ended = { r: { ok: true }, thrown: null };
// The production readers part: its dry create is the one recipe over a throwaway workspace (engine-build-parts.js).
const READERS = engineBuildParts(ORG).readers;
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// A view and a chart draft as the build's own createArtifact makes them, over a fake org of their own.
async function drafts() {
  const org = createFakeBuildOrg({ entities: ENTITIES });
  const sdk = makerSdk.createMakerSdk({ workspaceStorage: makerSdk.createNodeWorkspaceStorage(makeTempDir('dry-root-drafts-')), instanceUrl: org.origin, httpClient: org.httpClient, languageCode: 1033 });
  await sdk.initWorkspace();
  const view = await sdk.createArtifact('view', { id: VIEW_ID, name: 'Declared Items', entityLogicalName: 'contoso_item', columns: [{ name: 'contoso_name', width: 150 }] });
  return { view };
}

// The throwaway opener, watched: each folder it makes, each SDK made in it, and (when asked) a pause inside its run before the
// recipe asks for its SDK — the allocation a cancel may land in. `fail` makes the SDK's construction throw.
function watchThrowaway(t, { pause = null, fail = null } = {}) {
  const seen = { calls: 0, folders: [], made: 0, options: [] };
  const saved = throwaway.withThrowawaySdk;
  const deps = { makerSdk: {
    createNodeWorkspaceStorage: (dir) => { seen.folders.push(dir); return makerSdk.createNodeWorkspaceStorage(dir); },
    createMakerSdk: (options) => { seen.made += 1; seen.options.push(options); if (fail) throw fail; return makerSdk.createMakerSdk(options); },
  } };
  throwaway.withThrowawaySdk = (options, run) => {
    seen.calls += 1;
    return ORIGINAL({ ...options, deps }, async (make) => { if (pause) await pause(); return run(make); });
  };
  t.after(() => { throwaway.withThrowawaySdk = ORIGINAL; });
  return seen;
}

// A draft that records every trap run on it: a refusal must leave it unread.
function trappedDraft() {
  const traps = [];
  const draft = new Proxy({}, Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf'].map((trap) => [trap, (...args) => { traps.push(trap); return Reflect[trap](...args); }])));
  return { draft, traps };
}

// The run's publication barrier, counting each thing it is asked by name.
function countingBarrier() {
  const asked = [];
  const real = createPublicationBarrier();
  const barrier = new Proxy(real, { get: (target, key) => {
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? (...args) => { asked.push(String(key)); return Reflect.apply(value, target, args); } : value;
  } });
  return { barrier, asked };
}

// The production readers part with a draft check that finds every draft pending, so a create's pin goes on to its dry create (the
// draft check itself is pinned in build-root-view-chart-port.test.js); each body its dry create answers is kept in `bodies`.
function pendingReaders(base = READERS) {
  const bodies = [];
  const dryCreate = (...made) => { const dry = base.dryCreate(...made); return async (...args) => { const body = await dry(...args); bodies.push(body); return body; }; };
  return { bodies, readers: { ...base, localDraft: async () => true, dryCreate } };
}
// A view or chart dry create as the root reaches it: the lease's creation port pins the draft, which works the body out. The pin
// answers no body: a case that reads it reads what the readers part answered.
const viaPort = (input, kind, id, artifact) => input.runCreate({ kind, key: 'declared', id }, (face) => face.materialised({ kind, id, artifact }));

// The witness root over a loopback Dataverse, with the managed maker's input kept and the readers part (pending drafts, or `readers`). Its http origin is never one a create is
// worked out for (see secureRoot): the cases over it are refused, or fail, before the push's write.
async function rooted({ readers = pendingReaders().readers } = {}) {
  const inputs = [];
  const w = await witness({ ...(readers ? { readers } : {}), writeRootExtra: { barrier: createPublicationBarrier() }, makers: { managed: (input) => { inputs.push(input); return DEFAULTS.managed(input); } } });
  return { w, inputs, close: async () => { try { await w.built.settle(ended); } finally { await w.server.close(); } } };
}

// The same root pinned to a Dataverse-shaped https origin, its every connection going to a loopback TLS server (as
// build-root-connections.test.js composes it): the recipe keeps a create only when it goes to the SDK's own API root directly on
// the pinned https origin, which a loopback http origin with a port is not. The server is closed if the root cannot be made.
async function secureRoot({ barrier = countingBarrier().barrier, hold = null, extra = {}, readers = pendingReaders().readers } = {}) {
  const certificate = makeTestCertificate();
  const seen = [];
  const bodies = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const request = { method: req.method, path: decodeURIComponent(req.url) };
      seen.push(request);
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      if (hold && METADATA.test(request.path)) { hold.reached.resolve(); await hold.gate.promise; }
      const a = METADATA.test(request.path) ? { status: 200, body: { ObjectTypeCode: 10042 } } : emptyAnswer(request);
      const body = Buffer.from(JSON.stringify(a.body));
      res.writeHead(a.status, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const agent = loopbackAgent(server.address().port, certificate);
  const close = () => new Promise((resolve) => { if (hold) hold.gate.resolve(); agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  const inputs = [];
  let parts;
  try {
    const host = createBuildHostForTest({
      makers: { ...DEFAULTS, managed: (input) => { inputs.push(input); return DEFAULTS.managed(input); } },
      writeRoot: () => {
        ({ parts } = evidencedBuildRoot(ORG, { dataverse: { audience: 'dataverse', getToken: () => 'token' } }, { overrides: { agents: { https: agent } }, extra: { barrier, ...extra } }));
        return parts;
      },
      bases: makeBuildBases,
      terminal: TERMINAL,
      readers,
    });
    const built = await host.make({
      route: 'engine', env: ORG, spec: SPEC, workspaceDir: makeTempDir('dry-root-secure-'), authoringLanguageCode: 1033, throttle: Object.freeze({}),
      persistent: true, apply: true, previewPush: false, roles: { commandState: false, translationExport: false, connectivity: false }, workflow: 'off', managed: false,
      seal: () => Object.freeze({}),
      bootstrap: Object.freeze({ whoAmI: async () => ({ status: 200, data: {} }), provisionedLanguages: async () => null }),
    });
    return { built, inputs, seen, bodies, attempts: () => parts.evidence.attempts(), close: async () => { try { await built.settle(ended); } finally { await close(); } } };
  } catch (error) {
    await close();
    throw error;
  }
}

test('only the managed maker is handed the lease\'s view and chart dry creates, behind its creation port: a dashboard or another kind, a row that is no id, or no latched store is refused before the draft is read, a workspace made or anything sent', async (t) => {
  const seen = watchThrowaway(t);
  const r = await rooted();
  try {
    const { draft, traps } = trappedDraft();
    const outcomes = [];
    await r.w.built.withAttempt('attempt', async () => {
      const [input] = r.inputs;
      assert.deepEqual(Reflect.ownKeys(input), ['runSet', 'runCreate'], 'no raw dry create beside the port');
      assert.equal(typeof input.runCreate, 'function');
      assert.ok(Object.isFrozen(input.runCreate), 'a frozen function');
      assert.deepEqual(Reflect.ownKeys(input.runCreate).filter((k) => k !== 'length' && k !== 'name'), [], 'with no member of its own');
      for (const family of ['configuration', 'workflow', 'publication', 'theme', 'plain']) {
        for (const name of ['dry', 'runCreate']) assert.equal(Object.hasOwn(r.w.counts.inputs[family][0], name), false, `the ${family} maker is handed no ${name}`);
      }
      // No store latched: refused first, whatever the kind.
      for (const kind of ['view', 'dashboard']) outcomes.push(['unlatched', kind, (await failure(viaPort(input, kind, VIEW_ID, draft))).code]);
      r.w.built.latchBindingGroups({ store: STORE });
      for (const [kind, id] of [['dashboard', VIEW_ID], ['form', VIEW_ID], [{ toString: () => 'view' }, VIEW_ID], ['view', 'not-a-row'], ['view', { toString: () => VIEW_ID }]]) {
        outcomes.push(['latched', typeof kind === 'string' ? kind : 'object', (await failure(viaPort(input, kind, id, draft))).code]);
      }
    });
    assert.deepEqual(outcomes, [
      ['unlatched', 'view', TERMINAL_CODES.STORE_MISSING], ['unlatched', 'dashboard', TERMINAL_CODES.STORE_MISSING],
      ['latched', 'dashboard', TERMINAL_CODES.REFUSED], ['latched', 'form', TERMINAL_CODES.REFUSED], ['latched', 'object', TERMINAL_CODES.REFUSED],
      ['latched', 'view', TERMINAL_CODES.REFUSED], ['latched', 'view', TERMINAL_CODES.REFUSED],
    ], 'the port refuses each before its pin is asked');
    assert.deepEqual(traps, [], 'the draft was never read');
    assert.equal(seen.calls, 0, 'no workspace was made');
    assert.deepEqual(r.w.server.seen, [], 'nothing was sent');
  } finally { await r.close(); }
});

test('a recipient bound to one row works out only that row: another row or a malformed id is refused before its task or capture; the same GUID in upper case is that row', async () => {
  const tasks = [];
  const captures = [];
  const dry = createDryOpener({
    env: ORG, closed: () => null, store: () => STORE,
    task: (name) => { tasks.push(name); return Promise.resolve('ran'); },
    capture: (...a) => { captures.push(a); return Promise.resolve({}); },
  });
  const bound = dry.dryFor({ kinds: ['dashboard'], sdk: {}, id: VIEW_ID });
  for (const id of [CHART_ID, 'not-a-row', `${VIEW_ID}0`, '']) {
    assert.equal((await failure(bound('dashboard', id, {}))).code, 'dry-create-refused', id);
  }
  assert.deepEqual([tasks, captures], [[], []], 'no task was asked and nothing was captured');
  assert.equal(await bound('dashboard', VIEW_ID.toUpperCase(), {}), 'ran');
  assert.deepEqual(tasks, ['dry-create']);
});

test('the root asks its readers part for each lease\'s dry create, over the lease\'s GET-only read and the pinned environment, and works out nothing of its own; with no readers part a call is refused after its other checks, nothing made or sent', async (t) => {
  const seen = watchThrowaway(t);
  const handed = [];
  const asked = [];
  const answered = Object.freeze({ savedqueryid: VIEW_ID });
  const readers = { ...pendingReaders().readers, dryCreate: (...args) => { handed.push(args); return async (...call) => { asked.push(call); return answered; }; } };
  const r = await rooted({ readers });
  let get;
  try {
    r.w.built.latchBindingGroups({ store: STORE });
    const { draft, traps } = trappedDraft();
    let body;
    await r.w.built.withAttempt('attempt', async () => {
      assert.equal(handed.length, 1, 'made once as the lease is minted');
      assert.deepEqual(r.w.server.seen, [], 'which sends nothing');
      body = await viaPort(r.inputs[0], 'view', VIEW_ID, draft);
    });
    const [[readGet, env, ...rest]] = handed;
    get = readGet;
    assert.equal(typeof get, 'function', 'a read function only, not a client');
    assert.deepEqual([env, rest], [r.w.server.origin, []]);
    assert.equal(body, undefined, 'the body the part worked out is pinned, never handed back');
    assert.equal(asked.length, 1);
    const [predicted, kind, id, artifact] = asked[0];
    assert.deepEqual([kind, id, artifact === draft], ['view', VIEW_ID, true]);
    assert.ok(Object.isFrozen(predicted) && Object.getPrototypeOf(predicted) === Object.prototype, 'what the SDK is made with is plain data');
    assert.deepEqual(Object.keys(predicted).filter((k) => !['languageCode', 'solutionUniqueName'].includes(k)), []);
    assert.deepEqual(traps, [], 'the root reads nothing of the draft');
    // The read is the lease's own: once its lease has ended it is refused there, unsent.
    const after = await failure(get(r.w.server.origin + '/api/data/v9.2/solutions'));
    assert.equal(after.code, LEASE_CODES.FINISHED);
    await r.w.built.withAttempt('attempt', async () => {});
    assert.equal(handed.length, 2, 'and once for the next lease');
    assert.equal(seen.calls, 0, 'the root made no workspace of its own');
    assert.deepEqual(r.w.server.seen, [], 'nothing was sent');
  } finally { await r.close(); }
  const bare = await rooted({ readers: null });
  try {
    bare.w.built.latchBindingGroups({ store: STORE });
    const { draft, traps } = trappedDraft();
    const outcomes = [];
    await bare.w.built.withAttempt('attempt', async () => {
      for (const kind of ['view', 'chart']) outcomes.push((await failure(viaPort(bare.inputs[0], kind, VIEW_ID, draft))).code);
    });
    // With no readers part there is no draft check either, so the pin refuses before a dry create is asked for.
    assert.deepEqual(outcomes, ['create-local-draft-changed', 'create-local-draft-changed']);
    assert.deepEqual(traps, []);
    assert.equal(seen.calls, 0);
    assert.deepEqual(bare.w.server.seen, []);
  } finally { await bare.close(); }
});

test('a view\'s dry create at the real root: its body, worked out over a throwaway workspace removed once; its metadata read is an ordinary read of the lease and its create reaches no socket, attempt or barrier beyond its pin\'s one screen', async (t) => {
  const seen = watchThrowaway(t);
  const { view } = await drafts();
  const { barrier, asked } = countingBarrier();
  const pending = pendingReaders();
  const r = await secureRoot({ barrier, readers: pending.readers });
  try {
    r.built.latchBindingGroups({ store: STORE });
    let body;
    // What each read costs is measured around the call alone: opening a lease asks the barrier things of its own.
    const cost = async (work) => { const at = { asked: asked.length, attempts: r.attempts().length }; const out = await work(); return { out, asked: asked.slice(at.asked), attempts: r.attempts().length - at.attempts }; };
    let dryCost;
    await r.built.withAttempt('attempt', async () => { dryCost = await cost(() => viaPort(r.inputs[0], 'view', VIEW_ID, view)); [body] = pending.bodies; });
    assert.equal(dryCost.out, undefined, 'the port hands no body back');
    assert.equal(body.savedqueryid, VIEW_ID);
    assert.match(body.fetchxml, /contoso_name/);
    assert.equal(Object.getPrototypeOf(body), Object.prototype, 'a plain object of its own');
    const sent = r.seen.map((s) => `${s.method} ${s.path}`);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^GET \/api\/data\/v9\.\d\/EntityDefinitions\(LogicalName='contoso_item'\)/);
    assert.equal(dryCost.attempts, 1, 'the read is an attempt of the run');
    assert.equal(seen.calls, 1);
    assert.equal(seen.made, 1, 'one SDK, in one workspace');
    const { instanceUrl, languageCode, solutionUniqueName } = seen.options[0];
    assert.deepEqual({ instanceUrl, languageCode, solutionUniqueName }, { instanceUrl: ORG, languageCode: 1033, solutionUniqueName: undefined }, 'made as the provision SDK is: its language, and no solution header');
    assert.deepEqual(seen.folders.filter((dir) => fs.existsSync(dir)), [], 'and the workspace is gone');
    // The same read, made as an ordinary task read of the next lease, costs exactly what the dry create cost.
    let readCost;
    await r.built.withAttempt('attempt', async (lease) => { readCost = await cost(() => lease.task('read', (task) => task.client.get(ORG + r.seen[0].path))); });
    assert.deepEqual(r.seen.map((s) => `${s.method} ${s.path}`), [sent[0], sent[0]]);
    assert.equal(readCost.attempts, dryCost.attempts, 'one attempt each');
    // The port's pin screens the create once against the publication barrier before the dry create is asked for; the dry create
    // itself asks the barrier what an ordinary read asks.
    assert.deepEqual(dryCost.asked, [...readCost.asked, 'pinCreate'], 'the barrier asked the same of each, and the pin its one screen');
  } finally { await r.close(); }
});

// What the run is asked to count, around one call: each send its sessions admit (by verb), each refusal of its gate run, each
// note to the latched store (a window's dispatch mark or not-started, its send epoch, a receipt's dispatch and answer), each thing
// the barrier is asked, each physical attempt and each request at the socket.
function runCounters() {
  const admitted = [];
  const refusals = [];
  const notes = [];
  const store = Object.freeze({
    snapshot: () => ({}),
    ...D.fakeStore(notes),
    holdEpoch: (token, epoch, handOff) => { notes.push(`epoch ${token} ${epoch}`); return handOff(); },
  });
  const extra = { dispatch: D.D_KIT, admitSend: (scope, prepared) => { admitted.push(prepared.method); }, onRefused: (error) => { refusals.push(error.code); } };
  return { admitted, refusals, notes, store, extra };
}

test('at the real root, with its write root and dispatch, the create a dry create works out adds nothing to what the run counts — no admission, gate refusal, dispatch mark, send epoch, receipt, attempt or barrier ask beyond its pin\'s one screen — its metadata read is one ordinary evidenced read, and the real create after it is counted as a create', async (t) => {
  watchThrowaway(t);
  const { view } = await drafts();
  const { barrier, asked } = countingBarrier();
  const c = runCounters();
  const pending = pendingReaders();
  const r = await secureRoot({ barrier, extra: c.extra, readers: pending.readers });
  try {
    r.built.latchBindingGroups({ store: c.store });
    const at = () => ({ admitted: [...c.admitted], refusals: [...c.refusals], notes: [...c.notes], asked: [...asked], attempts: r.attempts().length, seen: r.seen.map((s) => s.method) });
    const delta = (before, after) => Object.fromEntries(Object.keys(before).map((k) => [k, typeof before[k] === 'number' ? after[k] - before[k] : after[k].slice(before[k].length)]));
    let dry;
    let read;
    let created;
    let body;
    await r.built.withAttempt('attempt', async (lease) => {
      const before = at();
      await viaPort(r.inputs[0], 'view', VIEW_ID, view);
      [body] = pending.bodies;
      const after = at();
      dry = delta(before, after);
      // The same metadata read, made as an ordinary read of the lease.
      const path = r.seen[r.seen.length - 1].path;
      await lease.task('read', (task) => task.client.get(ORG + path));
      read = delta(after, at());
      // The real create of the body worked out: an ordinary write of the lease.
      const beforeCreate = at();
      await lease.task('create', (task) => task.client.post(`${ORG}/api/data/v9.2/savedqueries`, body));
      created = delta(beforeCreate, at());
    });
    assert.equal(body.savedqueryid, VIEW_ID);
    assert.deepEqual(dry, { admitted: ['GET'], refusals: [], notes: [], asked: [...read.asked, 'pinCreate'], attempts: 1, seen: ['GET'] }, 'the dry create cost one ordinary read and its pin\'s screen, nothing else');
    assert.deepEqual(read, { admitted: ['GET'], refusals: [], notes: [], asked: [], attempts: 1, seen: ['GET'] }, 'which costs what an ordinary read costs');
    // The send policy is asked of a write as it is prepared and again at its final word, so the create is admitted as a POST,
    // however many times the policy is asked of it.
    assert.ok(created.admitted.length > 0 && created.admitted.every((m) => m === 'POST'), 'the real create is admitted');
    assert.deepEqual([created.refusals, created.attempts, created.seen], [[], 1, ['POST']], 'and attempted and sent once');
    assert.deepEqual(created.asked, [], 'a create that is no publish asks the barrier nothing, as the dry create asked nothing');
    assert.deepEqual(JSON.parse(r.bodies[r.bodies.length - 1]), body, 'with the body the dry create worked out');
  } finally { await r.close(); }
});

// A real create in an owner's window: a stable chart built through the engine entry on a root composed of the production managed
// maker and the real managed feature contract. Once the attempt is prepared, its creation port's pin works the body out (the dry
// create) before anything is marked, and the push then leaves once, under one dispatch mark and one send epoch noted to the latched store. The chart's
// solution membership after it is a send of its own, with its own mark and epoch, and is told apart by its hold's grant.
const STABLE_CHART = Object.freeze({
  solution: { uniqueName: 'ContosoStable', displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
  app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' },
  createIdentity: 'stable-v1',
  entities: [{ schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});
// Dataverse for the build: a system table's set name (the SDK reads it before it reads that table), and a chart read by its id,
// answered with what its create sent once it is made, else as Dataverse answers a row that does not exist (404, its OData error).
function stableOrg() {
  const made = new Map();
  return (request) => {
    const table = /EntityDefinitions\(LogicalName='([a-z]+)'\)\?\$select=EntitySetName$/.exec(request.path);
    const sets = { savedqueryvisualization: 'savedqueryvisualizations', solution: 'solutions', solutioncomponent: 'solutioncomponents' };
    if (table && sets[table[1]]) return { status: 200, body: { EntitySetName: sets[table[1]], LogicalName: table[1] } };
    if (request.method === 'POST' && /\/savedqueryvisualizations\b/.test(request.path)) { const body = JSON.parse(request.body); made.set(body.savedqueryvisualizationid, body); return null; }
    const row = request.method === 'GET' && /\/savedqueryvisualizations\(([0-9a-f-]{36})\)/i.exec(request.path);
    if (row) return made.has(row[1]) ? { status: 200, body: made.get(row[1]) } : { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
    return null;
  };
}
test('at the real root, a windowed real create after a dry create notes exactly one dispatch mark and one send epoch, and leaves once', async () => {
  const trace = [];
  const pair = createEngineEntry();
  const readers = { ...READERS, dryCreate: (...made) => { const dry = READERS.dryCreate(...made); return async (...args) => { const body = await dry(...args); trace.push(`dry ${args[1]}`); return body; }; } };
  const terminal = Object.freeze({ ...TERMINAL, runManagedFeature, protectedConfigurationFor: engineBuildParts(ORG).terminal.protectedConfigurationFor });
  const configuration = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
  const r = await secureBuildRoot({ answer: stableOrg(), extra: { dispatch: D.D_KIT, managedCreate: MC_KIT }, configuration, seal: pair.seal, readers, terminal, spec: STABLE_CHART });
  const errors = [];
  try {
    const dir = makeTempDir('dry-root-windowed-');
    const groups = openBuildBindingGroups(STABLE_CHART, { apply: true, env: ORG, workspaceDir: dir, appDir: dir });
    // Each note of the window, as the lease's managed lifecycle makes it to the latched store: the store is the build's own, so its
    // methods are watched in place (a copy would not be the store the run is bound to).
    for (const name of ['prepareAttempt', 'noteAttemptDispatch', 'holdEpoch', 'noteSaved']) {
      const real = groups.store[name];
      groups.store[name] = function watched(...args) {
        trace.push(name === 'holdEpoch' ? `epoch ${args[1]}${args.length > 3 && args[3] ? ` ${args[3].kind}` : ''}` : name === 'noteAttemptDispatch' ? `dispatch ${args[1]}` : name);
        return Reflect.apply(real, this, args);
      };
    }
    r.built.latchBindingGroups(groups);
    await r.built.withAttempt('attempt', (lease) => pair.run(STABLE_CHART, {
      apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORG, bindingGroups: groups, phases: ['charts'], genpage: Object.freeze({ dispose: async () => ({}) }), warn: () => {},
    }, lease.ops)).catch((e) => { errors.push(e); });
  } finally { await r.close(); }
  assert.deepEqual(errors, []);
  const created = trace.indexOf('noteSaved');
  assert.deepEqual(trace.slice(0, created + 1), ['prepareAttempt', 'dry chart', 'dispatch 1', 'epoch 1', 'noteSaved'], 'the attempt, its dry create, then one window: one dispatch mark and one send epoch before the create is saved');
  assert.deepEqual(trace.slice(created + 1), ['dispatch 1', 'epoch 1 membership'], 'the membership after it is a send of its own');
  assert.deepEqual(r.posts().map((p) => p.path.replace(/\?.*$/, '')).filter((p) => /savedqueryvisualizations$/.test(p)), ['/api/data/v9.0/savedqueryvisualizations'], 'and the create left once');
});

test('a dry create cancelled while its workspace is being made, or while its metadata read is in flight, is joined by its lease, answers no body and leaves no workspace', async (t) => {
  const { view } = await drafts();
  for (const where of ['allocation', 'read']) {
    const paused = { reached: deferred(), gate: deferred() };
    const seen = watchThrowaway(t, where === 'allocation' ? { pause: () => { paused.reached.resolve(); return paused.gate.promise; } } : {});
    const r = await secureRoot(where === 'read' ? { hold: paused } : {});
    try {
      r.built.latchBindingGroups({ store: STORE });
      const order = [];
      let working;
      // The work does not wait for the dry create once the cancel has landed: only the lease's own join can hold its end for it.
      const workDone = deferred();
      const leased = r.built.withAttempt('attempt', async () => {
        working = viaPort(r.inputs[0], 'view', VIEW_ID, view).finally(() => order.push('dry settled'));
        working.catch(() => {});
        await Promise.race([workDone.promise, failure(working)]);
      }).then(() => order.push('lease ended'), () => order.push('lease ended'));
      // A lease that ends without reaching the pause fails the asserts below rather than leaving the test waiting.
      await Promise.race([paused.reached.promise, leased]);
      r.built.cancel('stop');
      workDone.resolve();
      // Held for a while: a lease that joins the dry create cannot end while it is held; one that does not would end now.
      await Promise.race([leased, new Promise((resolve) => setTimeout(resolve, 200))]);
      paused.gate.resolve();
      await leased;
      const refusal = await failure(working);
      assert.ok(refusal, `${where}: no body`);
      assert.equal(refusal.code, LEASE_CODES.FINISHING, `${where}: refused by its finishing lease`);
      assert.deepEqual(order, ['dry settled', 'lease ended'], `${where}: joined before the lease ended`);
      assert.equal(seen.calls, 1, `${where}: one workspace`);
      assert.deepEqual(seen.folders.filter((dir) => fs.existsSync(dir)), [], `${where}: removed`);
      assert.deepEqual(r.seen.filter((s) => s.method !== 'GET'), [], `${where}: nothing but reads was sent`);
      assert.equal(r.seen.length, where === 'read' ? 1 : 0, `${where}: the admitted read only`);
    } finally { paused.gate.resolve(); await r.close(); }
  }
});

test('a dry create whose workspace SDK cannot be made fails with that failure and removes its workspace; one kept past its lease is refused in the next lease and after the root ends', async (t) => {
  const { view } = await drafts();
  const broken = new Error('no SDK here');
  const seen = watchThrowaway(t, { fail: broken });
  const r = await rooted();
  try {
    r.w.built.latchBindingGroups({ store: STORE });
    let kept;
    let failed;
    await r.w.built.withAttempt('attempt', async () => { kept = { runCreate: r.inputs[0].runCreate }; failed = await failure(viaPort(kept, 'view', VIEW_ID, view)); });
    assert.equal(failed, broken);
    assert.equal(seen.calls, 1);
    assert.deepEqual(seen.folders.filter((dir) => fs.existsSync(dir)), [], 'its workspace removed');
    // Refused by its lease first, before its kind or row is looked at: a dashboard is refused as the view is. The port answers
    // for the lease it was made in, so once the root has ended too it is still that lease's refusal.
    const later = [];
    const tryBoth = async () => { for (const kind of ['view', 'dashboard']) later.push((await failure(viaPort(kept, kind, VIEW_ID, view))).code); };
    await tryBoth();
    await r.w.built.withAttempt('attempt', tryBoth);
    await r.w.built.settle(ended);
    await tryBoth();
    assert.deepEqual(later, Array(6).fill(LEASE_CODES.FINISHED));
    assert.equal(seen.calls, 1, 'no workspace made for a refused call');
    assert.deepEqual(r.w.server.seen, [], 'nothing sent');
  } finally { await r.w.server.close(); }
});

const OTHER_ID = 'e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4';
test('the publication port answers a declared dashboard\'s receipt selection five members: its dry is the lease\'s own, over the readers part, for that dashboard only; the bag and every other face keep their keys', async () => {
  const DASH_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
  const asked = [];
  const answered = Object.freeze({ formid: DASH_ID });
  const readers = { ...READERS, dryCreate: () => async (...call) => { asked.push(call); return answered; } };
  const r = await rooted({ readers });
  try {
    r.w.built.latchBindingGroups({ store: STORE });
    const { draft, traps } = trappedDraft();
    await r.w.built.withAttempt('attempt', async (lease) => {
      const { ref, ops } = r.w.counts.sealed.at(-1);
      assert.deepEqual(Reflect.ownKeys(ops), [...FAMILIES], 'the bag keeps its six families');
      const declared = Object.freeze(Object.create(null));
      const scope = ref.bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH_ID });
      scope.register(declared, lease.provisionSdk);
      const face = ops.publication(declared);
      assert.deepEqual(Reflect.ownKeys(face).sort(), ['dry', 'permit', 'ready', 'receipt', 'receiptReady']);
      assert.equal(await face.dry('dashboard', DASH_ID, draft), answered);
      assert.equal((await failure(face.dry('view', DASH_ID, draft))).code, 'dry-create-refused', 'a dashboard\'s face works out no view');
      assert.equal((await failure(face.dry('dashboard', OTHER_ID, draft))).code, 'dry-create-refused', 'nor another row');
      // The isolated workspace the scope registers next is the SDK its face predicts the push of, not the lease's base.
      const isolate = Object.freeze(Object.create(null));
      scope.register(isolate, Object.freeze({ languageCode: 1036, dataverse: Object.freeze({ instanceUrl: r.w.server.origin, solutionUniqueName: 'contoso_app' }) }));
      assert.equal(await ops.publication(isolate).dry('dashboard', DASH_ID, draft), answered);
      const plain = Object.freeze(Object.create(null));
      ref.bound.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' }).register(plain, lease.provisionSdk);
      assert.deepEqual(Reflect.ownKeys(ops.publication(plain)).sort(), ['permit', 'ready', 'receipt', 'receiptReady'], 'a scope naming no target keeps four');
    });
    assert.deepEqual(asked.map(([, kind, id, artifact]) => [kind, id, artifact === draft]), [['dashboard', DASH_ID, true], ['dashboard', DASH_ID, true]]);
    assert.notEqual(asked[0][0].languageCode, 1036, 'the source predicts the provision SDK\'s push');
    assert.deepEqual(asked[1][0], { languageCode: 1036, solutionUniqueName: 'contoso_app' }, 'the isolate predicts its own');
    assert.deepEqual(traps, [], 'the root reads nothing of the draft');
    assert.deepEqual(r.w.server.seen, [], 'nothing was sent');
  } finally { await r.close(); }
});

test('a declared dashboard face\'s dry answers its lease\'s own refusal first, as the lease\'s dry creates do: finishing once cancelled (a body worked out meanwhile is not handed on), finished after its lease and in the next, the root\'s close after its end; one revoked in a live lease is refused as unregistered; no draft read, nothing sent', async () => {
  const DASH_ID = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
  const asked = [];
  let during = null;
  const readers = { ...READERS, dryCreate: () => async (...call) => { asked.push(call); if (during) during(); return Object.freeze({ formid: DASH_ID }); } };
  const r = await rooted({ readers });
  try {
    r.w.built.latchBindingGroups({ store: STORE });
    const { draft, traps } = trappedDraft();
    const codes = [];
    const tryDry = async (dry) => { const refusal = await failure(dry('dashboard', DASH_ID, draft)); codes.push(refusal ? refusal.code : 'worked out'); };
    const declare = (lease) => {
      const { ref, ops } = r.w.counts.sealed.at(-1);
      const sel = Object.freeze(Object.create(null));
      const scope = ref.bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH_ID });
      scope.register(sel, lease.provisionSdk);
      return { scope, dry: ops.publication(sel).dry };
    };
    let kept;
    await r.w.built.withAttempt('attempt', async (lease) => {
      const { scope, dry } = declare(lease);
      kept = dry;
      scope.close();
      await tryDry(kept);
    });
    await tryDry(kept);
    await r.w.built.withAttempt('attempt', () => tryDry(kept));
    await r.w.built.withAttempt('attempt', async (lease) => {
      const { dry } = declare(lease);
      during = () => r.w.built.cancel('stop');
      await tryDry(dry);
      during = null;
      await tryDry(dry);
    }).catch(() => {});
    await r.w.built.settle(ended).catch(() => {});
    await tryDry(kept);
    assert.deepEqual(codes, [TERMINAL_CODES.REFUSED, LEASE_CODES.FINISHED, LEASE_CODES.FINISHED, LEASE_CODES.FINISHING, LEASE_CODES.FINISHING, LEASE_CODES.CLOSED]);
    assert.equal(asked.length, 1, 'worked out once, by the call the cancel landed in');
    assert.deepEqual(traps, [], 'the root reads nothing of the draft');
    assert.deepEqual(r.w.server.seen, [], 'nothing was sent');
  } finally { await r.w.server.close(); }
});
