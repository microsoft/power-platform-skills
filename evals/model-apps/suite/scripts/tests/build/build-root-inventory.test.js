'use strict'; // @test area=build layer=root kind=behaviour
// The connection inventory a build proves a connection reference's binding against (host/configuration-artifacts.js
// connectionInventory), read through `opts.connections`.
//
// Today's route (no build root): the caller hands the body its reader, read at most once per run, and a read that fails for any
// reason is no proof (binding 'unknown'), however its error is spelled. The recording of a cold apply that binds a reference pins
// where the read goes: right after the reference's own read, the organisation read on the Dataverse session, then the
// environment's platform row and its connections on the Power Apps service.

//
// The engine route (a build root): the root hands the body the reader of the asking attempt's own lease, which reads only when the
// body asks, as one task of that lease, and sends today's reads through the root's own socket. Only an attempt with the reserved
// connectivity role and the connections part reads; a reader kept past its lease is refused by that lease and follows no other.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { connectionInventory, readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { isInventoryRefusal } = require('../../../../../../plugins/model-apps/scripts/host/connection-inventory-refusals.js');
const { createEngineEntry, openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { connectionsPart } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { makers: PRODUCTION } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const org = require('../helpers/route-oracle-org.js');
const { FAKE_TOKEN } = require('../helpers/route-oracle-recorder.js');
const { connectionRow } = require('../helpers/fake-power-platform.js');
const { secureBuildRoot, ORG, fakeCli, alive } = require('../helpers/secure-build-root.js');
const maker = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { sdkFirst, connectivity } = require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js');
const { listConnectionsWithPac } = require('../../../../../../plugins/model-apps/scripts/list-connections.js');
const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
const { MC_KIT } = require('../helpers/gate-pairs.js');
const { signal, arrives, tick } = require('../helpers/arrival.js');
const { failure } = require('../helpers/build-root-witness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { linesOf, ORACLE } = require('../helpers/route-oracle-kit.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const SCENARIO = 'configuration-create-401';
const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const REFERENCES = /^GET https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0\/connectionreferences\?/;
const skip = recordingsSkip('route-oracle');
// Today's three reads, as the recording sends them and the engine route must: the organisation on the Dataverse session, then the
// environment's platform row and its connections on the Power Apps service.
const INVENTORY_READS = Object.freeze([
  'GET https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType\'Default\'',
  `GET https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT_ID}?api-version=2021-04-01`,
  `GET https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections?api-version=2016-11-01&$filter=environment%20eq%20%27${ENVIRONMENT_ID}%27`,
]);
const INVENTORY = /RetrieveCurrentOrganization|api\.bap\.microsoft\.com|api\.powerapps\.com/;
const SHAREPOINT = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
const CONNECTION = '0'.repeat(31) + '1';
const REFERENCE = Object.freeze({ logicalName: 'contoso_sp', connectorId: SHAREPOINT, name: 'SharePoint' });
const VARIABLE = Object.freeze({ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://default.contoso.example' });
const specWith = (connectionReferences) => org.spec({ minimumPluginVersion: '2.21.0', environmentVariables: [VARIABLE], connectionReferences });
const rowOf = (id) => connectionRow({ id, apiId: SHAREPOINT, displayName: 'SharePoint' });

// The route oracle's org (helpers/route-oracle-org.js) over the root's socket: each request as the oracle's answer reads it (its
// path after the API root, decoded, and a per-call count), its answer handed back as the socket sends it. `platform` is read on
// every request, so a test can change the environment's connections between attempts.
function orgAnswer(platform) {
  const answer = org.answerWith({ org: { configuration: true }, platform });
  const shared = {};
  const calls = new Map();
  return async (request) => {
    const op = `${request.method} ${request.url}`;
    const call = (calls.get(op) || 0) + 1;
    calls.set(op, call);
    const at = request.url.indexOf('/api/data/');
    const rest = at < 0 ? request.url : request.url.slice(request.url.indexOf('/', at + '/api/data/'.length));
    const a = await answer({ method: request.method, url: request.url, path: decodeURIComponent(rest), headers: { ...request.headers, Authorization: request.headers.authorization }, text: request.body, call, attempt: 1, op }, shared);
    return a ? { status: a.status, headers: Object.fromEntries(Object.entries(a.headers || {}).filter(([k]) => !/^content-length$/i.test(k))), text: a.body } : { status: 501, text: '' };
  };
}

// The production connections part with the task runner it is handed watched (the tasks it registers) and pac counted (`held`: each
// start waits until released; `pacFails`: what pac fails with).
function inventoryPart({ held = false, pacFails = null } = {}) {
  const seen = { reads: 0, tasks: [], pac: [] };
  const started = signal();
  let release;
  const gate = held ? new Promise((resolve) => { release = resolve; }) : null;
  const part = connectionsPart(ORG, { pacRead: async (env, why) => { seen.pac.push(why && why.code); started.arrive(); if (gate) await gate; if (pacFails) throw pacFails; return [{ id: 'from-pac' }]; } });
  const connections = (t, task) => { seen.reads += 1; return part(t, (name, fn) => { seen.tasks.push(name); return task(name, fn); }); };
  return { connections, seen, pacStarted: started.arrived, releasePac: () => release() };
}

// A root over the oracle's org on a loopback socket (helpers/secure-build-root.js) with the production configuration maker, the
// real build body sealed on each lease, and each lease's sealed record kept (`refs`; `handed(ref, refs)` is what the body is sealed with). `hold(request)` may park a request (a promise
// for its answer). The Power Apps token is the oracle's fake, the Dataverse one the helper's `token`: the two audiences differ. `rootToken`
// answers the root's own Power Apps reads instead (`(options) => token`); `null` leaves them to the real helper (host/dataverse-auth.js),
// over whatever Azure CLI is on PATH. `cancel` is the invocation's cancel port; `extra` more write parts, `reshape` as the witness takes it.
async function inventoryRoot(t, { spec = specWith([REFERENCE]), compat = true, connections, hold = () => null, platform = { connections: [rowOf(CONNECTION)] }, handed = (ref) => ref, rootToken: answerToken = () => Promise.resolve(FAKE_TOKEN), cancel, extra = {}, reshape } = {}) {
  // The root's Power Apps reads pass its own abort signal (host/build-write-parts.js) and are answered with the oracle's fake; a read
  // with none — the ambient preflight's shape (host/sdk-first.js) — goes on to whatever answered before (watchTokens' trap, say).
  // Restored only while it is still the module's: watchTokens' own `after` runs first and puts the real helper back, which must stay.
  if (answerToken) {
    const original = auth.getPowerAppsTokenAsync;
    let live = true;
    const rootToken = function rootToken(options, ...rest) {
      if (!live || !(options && options.signal)) return Reflect.apply(original, this, [options, ...rest]);
      return answerToken(options);
    };
    auth.getPowerAppsTokenAsync = rootToken;
    t.after(() => { live = false; if (auth.getPowerAppsTokenAsync === rootToken) auth.getPowerAppsTokenAsync = original; });
  }
  const pair = createEngineEntry();
  const refs = [];
  const answer = orgAnswer(platform);
  const root = await secureBuildRoot({
    managed: false, spec, compat, connections, seal: (ops, ref) => { refs.push(ref); return pair.seal(ops, handed(ref, refs)); },
    makers: { configuration: PRODUCTION.configuration }, extra: { dispatch: D_KIT, managedCreate: MC_KIT, ...extra },
    answer: async (request) => (await hold(request)) || answer(request), cancel, ...(reshape ? { reshape } : {}),
  });
  // One build's groups, latched once: a later attempt (a retry, or the pages of a build whose first attempt made the app) reuses them.
  const dir = makeTempDir('ma-build-root-inventory-');
  let bindingGroups = null;
  const build = (lease, over = {}) => {
    if (!bindingGroups) {
      bindingGroups = openBuildBindingGroups(spec, { apply: true, env: ORG, workspaceDir: dir, appDir: dir, barrier: root.built.publicationBarrier });
      root.built.latchBindingGroups(bindingGroups);
    }
    const configurationBindings = readDeploymentBindings({ EnvironmentVariables: [], ConnectionReferences: (spec.connectionReferences || []).map((r) => ({ LogicalName: r.logicalName, ConnectionId: CONNECTION, ConnectorId: r.connectorId })) }, spec);
    return pair.run(spec, { apply: true, workspaceDir: dir, appDir: dir, env: ORG, bindingGroups, configurationBindings, warn: () => {}, genpage: { dispose: async () => ({}) }, ...over }, lease.ops);
  };
  return { ...root, refs, build, run: pair.run, lastRef: () => refs[refs.length - 1] };
}

// The sends from the reference's own read to the next write, as `url` and headers by name.
const afterReferences = (seen) => {
  const at = seen.findIndex((s) => REFERENCES.test(`${s.method} ${s.url}`));
  const next = seen.findIndex((s, i) => i > at && s.method !== 'GET');
  return seen.slice(at + 1, next);
};
// The socket sees each URL as Node sends it; the recording as the client handed it: the organisation read's quotes are escaped.
const asSent = (url) => url.replace(/'/g, '%27');

// The recorded sends from the reference's read to the next write, e.g.:
//   {"ev":"send","method":"GET","url":"https://api.bap.microsoft.com/…","headers":[["Authorization","string","Bearer …"],…],…}
// Each header is [name, type, value], as the client handed it to its request function.
function todaysInventorySends() {
  const sends = linesOf(path.join(ORACLE, 'build'), SCENARIO).filter((l) => l.ev === 'send');
  const at = sends.findIndex((l) => REFERENCES.test(`${l.method} ${l.url}`));
  const next = sends.findIndex((l, i) => i > at && l.method !== 'GET');
  return sends.slice(at + 1, next + 1).map((l) => ({ method: l.method, url: l.url, headers: l.headers.map(([name, , value]) => [name, value]) }));
}

test('today\'s inventory: concurrent asks share one read, and the rows prove what they hold', async () => {
  let reads = 0;
  const ask = connectionInventory({ connections: async () => { reads += 1; return [{ connectionId: 'C1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sql' }, { id: 'c2' }]; } });
  const [a, b] = await Promise.all([ask(), ask()]);
  assert.equal(a, b);
  assert.deepEqual([...a], [['c1', 'shared_sql'], ['c2', null]]);
  assert.equal(await ask(), a);
  assert.equal(reads, 1);
  assert.equal(await connectionInventory({})(), null, 'without a reader there is no proof');
});

test('today\'s inventory: any failed read is no proof, an error spelled as an engine refusal or a thrown non-error included', async () => {
  const failures = [
    new Error('the service refused'),
    Object.assign(new Error('a call was not sent: its lease is still opening'), { code: 'lease-busy' }),
    Object.assign(new Error('a call was not sent: the build\'s root has ended'), { code: 'WRITE_ROOT_CLOSED' }),
    Object.assign(new TypeError('the build was not run'), { code: 'not-composed' }),
    'a string',
    undefined,
  ];
  for (const failure of failures) {
    assert.equal(await connectionInventory({ connections: async () => { throw failure; } })(), null, String(failure && failure.code));
    assert.equal(await connectionInventory({ connections: () => { throw failure; } })(), null, 'thrown synchronously');
  }
  assert.equal(await connectionInventory({ connections: async () => ({ value: [] }) })(), null, 'rows that are not a list are no proof');
});

test('today\'s entry: the caller\'s connections reader reaches the body as it was handed', async () => {
  const seen = [];
  const { runSdkBuild } = entriesOver(async (spec, opts) => { seen.push(opts.connections); return { ok: true }; });
  const connections = async () => [];
  await runSdkBuild({}, { connections });
  let read = 0;
  await runSdkBuild({}, Object.defineProperty({}, 'connections', { enumerable: true, get() { read += 1; return connections; } }));
  assert.deepEqual(seen, [connections, connections]);
  assert.equal(read, 1, 'only the body read it: the ambient entry reads no option of the caller\'s itself');
});

test('today\'s route reads the inventory right after the reference\'s own read: the organisation, then the environment\'s platform row and connections, before the next write', { skip }, () => {
  const sends = todaysInventorySends();
  // The recording is of the product route, so its URLs are as Node sent them: the organisation read's quotes escaped.
  assert.deepEqual(sends.map((s) => `${s.method} ${s.url}`), [...INVENTORY_READS.map(asSent), 'POST https://contoso.crm.dynamics.com/api/data/v9.0/environmentvariabledefinitions']);
  assert.deepEqual(sends.slice(0, 3).map((s) => s.headers.map(([name]) => name)), [
    ['Authorization', 'Accept', 'OData-MaxVersion', 'OData-Version'], ['Authorization', 'Accept'], ['Authorization', 'Accept'],
  ]);
});

// The Azure CLI's token reads: on the engine route the credentials are the root's, so the inventory reads neither.
function watchTokens(t) {
  const calls = [];
  const original = { getAuthTokenAsync: auth.getAuthTokenAsync, getPowerAppsTokenAsync: auth.getPowerAppsTokenAsync };
  auth.getAuthTokenAsync = async () => { calls.push('dataverse'); return null; };
  auth.getPowerAppsTokenAsync = async () => { calls.push('powerapps'); return null; };
  t.after(() => Object.assign(auth, original));
  return calls;
}
const end = { r: { ok: true }, thrown: null };

test('the engine route proves a reference\'s binding in the asking attempt: right after the reference\'s read, today\'s three reads over the root\'s socket, the organisation with the Dataverse credential and its evidence, the platform reads GET-only with the Power Apps one and none', async (t) => {
  const tokens = watchTokens(t);
  const part = inventoryPart();
  const r = await inventoryRoot(t, { connections: part.connections });
  let out;
  try {
    out = await r.built.withAttempt('attempt', (lease) => r.build(lease)).catch((error) => ({ halted: error.message }));
  } finally { await r.close(); }
  assert.equal(out.halted, undefined, 'the build was not halted: the binding was proven');
  assert.equal(out.ok, true);
  assert.deepEqual(out.configurationBlocking, [], 'the binding was proven: nothing blocks the configuration');
  const reference = r.seen.filter((s) => s.method === 'POST' && /\/connectionreferences$/.test(s.url)).map((s) => JSON.parse(s.body).connectionid);
  assert.deepEqual(reference, [CONNECTION], 'the reference was created bound to its connection');
  const reads = afterReferences(r.seen);
  assert.deepEqual(reads.map((s) => `${s.method} ${s.url}`), INVENTORY_READS.map(asSent));
  const headers = reads.map((s) => Object.fromEntries(Object.entries(s.headers).filter(([name]) => name !== 'host' && name !== 'connection')));
  assert.deepEqual(headers, [
    { authorization: 'Bearer token', accept: 'application/json', 'odata-maxversion': '4.0', 'odata-version': '4.0' },
    { authorization: `Bearer ${FAKE_TOKEN}`, accept: 'application/json' },
    { authorization: `Bearer ${FAKE_TOKEN}`, accept: 'application/json' },
  ], 'each read on its own audience, with today\'s headers');
  const evidenced = r.evidence.attempts().map((a) => a.request);
  assert.equal(evidenced.filter((q) => /RetrieveCurrentOrganization/.test(q)).length, 1, 'the organisation read is the Dataverse session\'s, with its evidence');
  assert.deepEqual(evidenced.filter((q) => /\/providers\//.test(q)), [], 'the GET-only compat reads have no evidence row');
  assert.deepEqual([part.seen.reads, part.seen.tasks, part.seen.pac], [1, [], []], 'read once, by the SDK: pac was not started');
  assert.deepEqual(tokens, [], 'no Azure CLI token was read');
});

test('the engine route reads no inventory for a spec that declares no connection reference', async (t) => {
  const part = inventoryPart();
  const r = await inventoryRoot(t, { spec: specWith([]), connections: part.connections });
  let out;
  try {
    out = await r.built.withAttempt('attempt', (lease) => r.build(lease));
  } finally { await r.close(); }
  assert.equal(out.ok, true);
  assert.equal(part.seen.reads, 0);
  assert.deepEqual(r.seen.filter((s) => INVENTORY.test(s.url)), []);
});

test('an attempt\'s concurrent asks read once; a later attempt reads afresh and sees the environment\'s changed connections', async (t) => {
  const part = inventoryPart();
  const platform = { connections: [rowOf(CONNECTION)] };
  const r = await inventoryRoot(t, { connections: part.connections, platform });
  const later = '0'.repeat(31) + '2';
  try {
    const first = await r.built.withAttempt('attempt', async () => {
      const ask = connectionInventory({ connections: r.lastRef().connections });
      const [a, b] = await Promise.all([ask(), ask()]);
      assert.equal(a, b);
      return [...a.keys()];
    });
    assert.deepEqual([first, part.seen.reads], [[CONNECTION], 1]);
    platform.connections = [rowOf(later)];
    const second = await r.built.withAttempt('attempt', async () => [...(await connectionInventory({ connections: r.lastRef().connections })()).keys()]);
    assert.deepEqual([second, part.seen.reads], [[later], 2]);
    assert.equal(r.seen.filter((s) => /api\.powerapps\.com/.test(s.url)).length, 2, 'each attempt sent its own read');
  } finally { await r.close(); }
});

test('an end begun while the inventory reads waits for it: a held Power Apps read, and pac once the SDK\'s route is refused, are the attempt\'s own tasks', async (t) => {
  for (const pacHeld of [false, true]) {
    const part = inventoryPart({ held: pacHeld });
    const parked = signal();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    // Unheld pac: the connections read is held. Held pac: the platform row is refused (401), so the SDK refuses its route.
    const hold = (request) => {
      if (!pacHeld && /api\.powerapps\.com/.test(request.url)) { parked.arrive(); return gate.then(() => null); }
      if (pacHeld && /api\.bap\.microsoft\.com/.test(request.url)) return { status: 401, text: '' };
      return null;
    };
    const r = await inventoryRoot(t, { connections: part.connections, hold });
    try {
      let reading;
      const leased = failure(r.built.withAttempt('attempt', () => { reading = r.lastRef().connections(); return reading; }));
      await arrives(pacHeld ? part.pacStarted : parked.arrived, leased, pacHeld ? 'the pac read' : 'the Power Apps read');
      let ended = false;
      const ending = r.built.settle(end).then(() => { ended = true; });
      for (let i = 0; i < 5; i += 1) await tick();
      assert.equal(ended, false, `the end waits for the ${pacHeld ? 'pac' : 'Power Apps'} read`);
      if (pacHeld) part.releasePac(); else release();
      await ending;
      await leased;
      if (pacHeld) assert.deepEqual((await reading).map((row) => row.id), ['from-pac'], 'pac, already running, was joined');
      assert.deepEqual([part.seen.tasks, r.seen.filter((s) => /api\.powerapps\.com/.test(s.url)).length], pacHeld ? [['connections-pac'], 0] : [[], 1]);
    } finally { release(); await r.close(); }
  }
});
test('a cancel while the Power Apps read is held starts no pac: the read fails and the attempt\'s end waits for it', async (t) => {
  const part = inventoryPart();
  const parked = signal();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const hold = (request) => (/api\.bap\.microsoft\.com/.test(request.url) ? (parked.arrive(), gate.then(() => ({ status: 401, text: '' }))) : null);
  const r = await inventoryRoot(t, { connections: part.connections, hold });
  try {
    let reading;
    const ending = r.built.withAttempt('attempt', async () => { reading = failure(r.lastRef().connections()); });
    await arrives(parked.arrived, ending, 'the platform read');
    r.built.cancel('stop');
    await tick();
    release();
    await failure(ending);
    assert.notEqual(await reading, null, 'the read failed');
    assert.deepEqual(part.seen.pac, [], 'pac was not started after the cancel');
  } finally { release(); await r.close(); }
});
test('the process ending while the root\'s Power Apps credential is read fails the read and starts no pac; a credential that cannot be had still falls back to pac', async (t) => {
  for (const ending of [true, false]) {
    const part = inventoryPart();
    const r = await inventoryRoot(t, { connections: part.connections });
    const below = auth.getPowerAppsTokenAsync;
    const asked = signal();
    let byWatchdog = false;
    // As host/dataverse-auth.js answers the root's read: null once aborted (the CLI's tree stopped), or null at once from a CLI that failed.
    // An independent watchdog answers a read nothing aborted after 5 s, so a regression that drops the process-end cleanup fails here in
    // bounded time instead of leaving the read held for ever.
    const held = (options, ...rest) => {
      if (!(options && options.signal)) return Reflect.apply(below, auth, [options, ...rest]);
      asked.arrive();
      if (!ending) return Promise.resolve(null);
      return new Promise((resolve) => {
        const watchdog = setTimeout(() => { byWatchdog = true; resolve(null); }, 5000);
        options.signal.addEventListener('abort', () => { clearTimeout(watchdog); resolve(null); }, { once: true });
      });
    };
    auth.getPowerAppsTokenAsync = held;
    // The program's own handler, so the cleanup leaves the process running (host/node/exit-cleanup.js).
    const own = () => {};
    process.on('SIGTERM', own);
    try {
      let reading;
      const attempt = r.built.withAttempt('attempt', async () => { reading = r.lastRef().connections(); return reading; });
      await arrives(asked.arrived, attempt, 'the Power Apps credential read');
      if (ending) process.emit('SIGTERM');
      const read = await Promise.resolve(reading).then((rows) => ({ rows }), (error) => ({ error }));
      await failure(attempt);
      if (ending) {
        assert.equal(byWatchdog, false, 'the process ending aborted the read; the watchdog did not have to end it');
        assert.ok(read.error, 'the read failed: no proof');
        assert.deepEqual(part.seen.pac, [], 'pac was not started for a read the process ending stopped');
      } else {
        assert.deepEqual((read.rows || []).map((row) => row.id), ['from-pac'], 'a credential that cannot be had is today\'s pac fallback');
        assert.equal(part.seen.pac.length, 1);
      }
      assert.equal(r.seen.filter((s) => /api\.(bap\.microsoft|powerapps)\.com/.test(s.url)).length, 0, 'nothing sent to the Power Apps service');
    } finally {
      process.removeListener('SIGTERM', own);
      if (auth.getPowerAppsTokenAsync === held) auth.getPowerAppsTokenAsync = below;
      await r.close();
    }
  }
});

test('a reader kept past its attempt is refused by its own lease, even while a later attempt is ready, and reads nothing', async (t) => {
  const part = inventoryPart();
  const r = await inventoryRoot(t, { connections: part.connections });
  try {
    await r.built.withAttempt('attempt', async () => {});
    const kept = r.lastRef().connections;
    const sent = r.seen.length;
    const refusal = await r.built.withAttempt('attempt', async () => {
      assert.notEqual(r.lastRef().connections, kept, 'each lease is sealed with its own reader');
      return failure(kept());
    });
    assert.equal(refusal && refusal.code, LEASE_CODES.FINISHED);
    assert.deepEqual([part.seen.reads, r.seen.length - sent], [0, 0]);
  } finally { await r.close(); }
});

test('only an attempt with the connectivity role and the connections part reads: a pre lease, a root without the role and one without the part refuse as not composed and read nothing', async (t) => {
  const cases = [['pre', true, true], ['attempt', false, true], ['attempt', true, false]];
  for (const [kind, compat, withPart] of cases) {
    const part = inventoryPart();
    const r = await inventoryRoot(t, { compat, connections: withPart ? part.connections : undefined });
    try {
      const refusal = await r.built.withAttempt(kind, async () => failure(r.lastRef().connections()));
      assert.equal(refusal && refusal.code, 'not-composed', `${kind}, role ${compat}, part ${withPart}`);
      assert.equal(part.seen.reads, 0);
      assert.deepEqual(r.seen.filter((s) => INVENTORY.test(s.url)), []);
    } finally { await r.close(); }
  }
});

test('the engine entry hands the body the reader its lease was sealed with; a caller\'s own is refused unread', async () => {
  const seen = [];
  const { createEngineEntry: pairOver } = entriesOver(async (spec, opts) => { seen.push(opts); return { ok: true }; });
  const pair = pairOver();
  const ops = Object.freeze({});
  const reader = async () => [];
  const lease = (over) => ({ state: () => 'ready', bound: Object.freeze({}), creates: Object.freeze({ run: () => {} }), ...over });
  await pair.run({}, {}, pair.seal(ops, lease({ connections: reader })));
  await pair.run({}, {}, pair.seal(ops, lease({})));
  assert.equal(seen[0].connections, reader);
  assert.equal('connections' in seen[1], false, 'a lease sealed without one hands none');
  let read = 0;
  assert.throws(() => pair.seal(ops, Object.defineProperty(lease({}), 'connections', { get() { read += 1; return reader; } })), /connection inventory/);
  const caller = Object.defineProperty({}, 'connections', { enumerable: true, get() { read += 1; return reader; } });
  await assert.rejects(pair.run({}, caller, pair.seal(ops, lease({ connections: reader }))), /connections is the root's/);
  assert.equal(read, 0, 'neither getter was run');
  assert.equal(seen.length, 2);
});
// What the build body made of its attempt: its result or its failure, and the writes it sent after the reference's own read.
async function outcomeOf(r, kind = 'attempt') {
  const out = await r.built.withAttempt(kind, (lease) => r.build(lease)).then((value) => ({ value }), (error) => ({ error }));
  const at = r.seen.findIndex((s) => REFERENCES.test(`${s.method} ${s.url}`));
  return { ...out, read: at >= 0, writes: r.seen.filter((s, i) => i > at && s.method !== 'GET').map((s) => `${s.method} ${s.url}`) };
}

test('the root\'s refusal of the asking attempt\'s own read fails the configuration step: no write follows it and no binding is left unknown', async (t) => {
  const kept = await (async () => {
    const r = await inventoryRoot(t, { connections: inventoryPart().connections });
    await r.built.withAttempt('attempt', async () => {});
    const reader = r.lastRef().connections;
    await r.close();
    return reader;
  })();
  const live = {};
  const cases = {
    // Asked while its lease was still opening (at the seal), the answer handed to the body.
    [LEASE_CODES.BUSY]: { handed: (ref) => { const early = ref.connections(); early.catch(() => {}); return { ...ref, connections: () => early }; } },
    // A reader of a root that has ended.
    [LEASE_CODES.CLOSED]: { handed: (ref) => ({ ...ref, connections: kept }) },
    // Cancelled just before it asks.
    [LEASE_CODES.FINISHING]: { handed: (ref) => ({ ...ref, connections: () => { live.r.built.cancel('stop'); return ref.connections(); } }) },
    'not-composed (no role)': { compat: false },
    'not-composed (no part)': { part: false },
  };
  for (const [name, { handed, compat = true, part: withPart = true }] of Object.entries(cases)) {
    const part = inventoryPart();
    const r = await inventoryRoot(t, { compat, connections: withPart ? part.connections : undefined, handed });
    live.r = r;
    let out;
    try { out = await outcomeOf(r); } finally { await r.close(); }
    assert.ok(out.error, `${name}: the build failed`);
    assert.equal(out.error.phase, 'data-model', `${name}: the configuration step failed`);
    assert.equal(isInventoryRefusal(out.error.cause), true, `${name}: on the root's own refusal`);
    assert.equal(out.error.cause.code, name.split(' ')[0], `${name}: its code`);
    assert.equal(out.read, true, `${name}: the reference was read`);
    assert.deepEqual(out.writes, [], `${name}: no configuration write followed the refusal`);
    assert.deepEqual([part.seen.reads, r.seen.filter((s) => INVENTORY.test(s.url)).length], [0, 0], `${name}: nothing was read`);
  }
});

test('a cancel while the inventory reads fails the step with the root\'s refusal, though the read itself failed on the service', async (t) => {
  const part = inventoryPart();
  const parked = signal();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const hold = (request) => (/api\.bap\.microsoft\.com/.test(request.url) ? (parked.arrive(), gate.then(() => ({ status: 401, text: '' }))) : null);
  const r = await inventoryRoot(t, { connections: part.connections, hold });
  try {
    const building = outcomeOf(r);
    await arrives(parked.arrived, building, 'the platform read');
    r.built.cancel('stop');
    await tick();
    release();
    const out = await building;
    assert.equal(isInventoryRefusal(out.error && out.error.cause), true, 'the step failed on the root\'s refusal');
    assert.deepEqual([out.writes, part.seen.pac], [[], []], 'no write followed, and pac was not started');
  } finally { release(); await r.close(); }
});

test('a read the service, the SDK or pac fails stays advisory: the binding is unverified, the step goes on, an error body spelling a lease\'s code included', async (t) => {
  const leaseLike = JSON.stringify({ error: { code: LEASE_CODES.BUSY, message: 'a call was not sent: its lease is still opening' } });
  const connections = (answer) => (request) => (/api\.powerapps\.com/.test(request.url) ? answer : null);
  const cases = {
    'connections 403, then pac failing': { hold: connections({ status: 403, text: '' }), pacFails: new Error('pac could not list the connections') },
    'connections 500': { hold: connections({ status: 500, text: '' }) },
    'connections 500 spelling a lease code': { hold: connections({ status: 500, headers: { 'content-type': 'application/json' }, text: leaseLike }) },
    'pac failing with a lease code': {
      hold: (request) => (/api\.bap\.microsoft\.com/.test(request.url) ? { status: 401, text: '' } : null),
      pacFails: Object.assign(new Error('a call was not sent: its lease is still opening'), { code: LEASE_CODES.BUSY }),
    },
  };
  for (const [name, { hold, pacFails = null }] of Object.entries(cases)) {
    const part = inventoryPart({ pacFails });
    const r = await inventoryRoot(t, { connections: part.connections, hold });
    let out;
    try { out = await outcomeOf(r); } finally { await r.close(); }
    const halted = out.error ? out.error.message : '';
    assert.match(halted, /CONNECTION_REFERENCE_BINDING_UNVERIFIED/, `${name}: the build halted on the unverified binding`);
    assert.equal(isInventoryRefusal(out.error && out.error.cause), false, `${name}: not on the root's refusal`);
    assert.ok(out.writes.some((w) => /\/connectionreferences$/.test(w)), `${name}: the step went on to write the reference`);
    assert.equal(part.seen.reads, 1, `${name}: read once`);
  }
});

// A page that names the reference, built by a second attempt that does not apply configuration (the app-shell and pages phases),
// so the pages' gate (configuration-build.js beforePages) reads the inventory itself; the first attempt made the table and the app.
// `second(ref, refs)` is what the second attempt's body is sealed with.
async function pagesAttempt(t, { second = (ref) => ref, hold = () => null, kept } = {}) {
  const fs = require('node:fs');
  const page = { key: 'orders', name: 'Orders', source: { kind: 'tsx', codeFile: 'orders.tsx' }, connectorBindings: [{ logicalName: REFERENCE.logicalName }] };
  const part = inventoryPart();
  let pages = false;
  const r = await inventoryRoot(t, {
    spec: { ...specWith([REFERENCE]), pages: [page] }, connections: part.connections,
    handed: (ref, refs) => (refs.length === 2 ? second(ref, kept) : ref), hold: (request) => (pages ? hold(request) : null),
  });
  const appDir = makeTempDir('ma-build-root-inventory-pages-');
  fs.writeFileSync(path.join(appDir, 'orders.tsx'), 'export default function Orders() { return null; }\n');
  const genpage = fakeGenpage();
  try {
    await r.built.withAttempt('attempt', (lease) => r.build(lease, { appDir, phases: ['solution', 'data-model', 'app-shell'], genpage: fakeGenpage() }));
    pages = true;
    const at = r.seen.length;
    const reads = part.seen.reads;
    const out = await r.built.withAttempt('attempt', (lease) => r.build(lease, { appDir, phases: ['app-shell', 'pages'], genpage })).then((value) => ({ value }), (error) => ({ error }));
    const sent = r.seen.slice(at);
    return { ...out, pagesWritten: genpage.of('create').length + genpage.of('update').length, inventoryReads: sent.filter((s) => INVENTORY.test(s.url)).length, reads: part.seen.reads - reads };
  } finally { await r.close(); }
}

test('a page naming a reference, in a run that does not apply configuration: the pages are written once the gate\'s own inventory read proves the binding', async (t) => {
  const out = await pagesAttempt(t);
  assert.equal(out.error, undefined, out.error && out.error.message);
  assert.deepEqual([out.pagesWritten, out.reads, out.inventoryReads], [1, 1, 3], 'the gate read the inventory once, today\'s three reads, then wrote the page');
});

test('the root\'s refusal of the pages gate\'s inventory read fails the build with that refusal: no page is written and no binding is left unknown', async (t) => {
  const kept = await (async () => {
    const r = await inventoryRoot(t, { connections: inventoryPart().connections });
    await r.built.withAttempt('attempt', async () => {});
    const reader = r.lastRef().connections;
    await r.close();
    return reader;
  })();
  const cases = {
    [LEASE_CODES.BUSY]: (ref) => { const early = ref.connections(); early.catch(() => {}); return { ...ref, connections: () => early }; },
    [LEASE_CODES.CLOSED]: (ref, reader) => ({ ...ref, connections: reader }),
  };
  for (const [code, second] of Object.entries(cases)) {
    const out = await pagesAttempt(t, { second, kept });
    assert.ok(out.error, `${code}: the build failed`);
    const refusal = isInventoryRefusal(out.error) ? out.error : out.error.cause;
    assert.equal(isInventoryRefusal(refusal), true, `${code}: on the root's own refusal (${out.error.message})`);
    assert.equal(refusal.code, code, `${code}: its code`);
    assert.doesNotMatch(out.error.message, /CONNECTION_REFERENCE_BINDING_UNVERIFIED/, `${code}: not as an unverified binding`);
    assert.deepEqual([out.pagesWritten, out.reads, out.inventoryReads], [0, 0, 0], `${code}: nothing was read and no page was written`);
  }
});

test('a pages gate\'s inventory read the service fails stays advisory: the page is held as unverified, not failed on a refusal', async (t) => {
  const out = await pagesAttempt(t, { hold: (request) => (/api\.powerapps\.com/.test(request.url) ? { status: 500, text: '' } : null) });
  assert.ok(out.error, 'the page was held');
  assert.equal(out.error.code, 'configuration-prerequisite-not-applied');
  assert.match(out.error.message, /page "orders" cannot be written: .*CONNECTION_REFERENCE_BINDING_UNVERIFIED/);
  assert.equal(isInventoryRefusal(out.error) || isInventoryRefusal(out.error.cause), false, 'not on the root\'s refusal');
  assert.deepEqual([out.pagesWritten, out.reads], [0, 1]);
});
// --- The availability check's binding (host/build-root.js) ----------------------------------------------------------------------
//
// The write parts carry, with the connectivity role only, a check of whether the invocation has a Power Apps credential
// (host/build-write-parts.js powerAppsAvailability). The root takes it off the parts it makes the write root with and hands the
// connections part a check of its own per read, which refuses once that read's lease is cancelled. A stand-in here: frozen, counted.
function standInCheck(answer = async () => 'available') {
  const calls = [];
  const check = Object.freeze(async function powerAppsAvailability(...given) { calls.push(given); return answer(); });
  return { check, calls };
}
// A connections part that keeps what the root hands it after the task client and runner, and what asking the check (`ask`) gave.
function bindingPart(ask = async () => undefined) {
  const seen = [];
  const connections = async (t, task, ...rest) => {
    const out = { handed: rest, asked: undefined };
    seen.push(out);
    out.asked = await Promise.resolve().then(() => ask(rest[0], t)).then((v) => ({ v }), (e) => ({ e }));
    return [];
  };
  return { connections, seen };
}

test('the root hands the connections part a check of its own for each read, over the write parts\' one: never that check, and never to the build or a lease', async (t) => {
  const stand = standInCheck();
  const part = bindingPart((availability) => availability('https://fabrikam.example.com'));
  const r = await inventoryRoot(t, { connections: part.connections, extra: { powerAppsAvailability: stand.check } });
  try {
    await r.built.withAttempt('attempt', async () => r.lastRef().connections());
    await r.built.connections();
    assert.equal(part.seen.length, 2, 'an attempt\'s read and the pre-build entrance\'s');
    for (const { handed, asked } of part.seen) {
      assert.deepEqual([handed.length, typeof handed[0], handed[0] === stand.check], [1, 'function', false]);
      assert.deepEqual(asked, { v: 'available' });
    }
    assert.notEqual(part.seen[0].handed[0], part.seen[1].handed[0], 'one per read');
    assert.deepEqual(stand.calls, [[], []], 'the write parts\' check asked once per ask, handed nothing');
    const carries = (o) => Reflect.ownKeys(o).some((k) => k === 'powerAppsAvailability' || o[k] === stand.check);
    assert.deepEqual([carries(r.built), carries(r.lastRef()), carries(r.lastRef().bound)], [false, false, false]);
  } finally { await r.close(); }
});

test('write parts whose check comes without the connectivity role, or is not a frozen function of their own, are refused as not composed before the root is made', async (t) => {
  const stand = standInCheck();
  const getter = (parts) => {
    const copy = { ...parts };
    delete copy.powerAppsAvailability;
    return Object.defineProperty(copy, 'powerAppsAvailability', { enumerable: true, get: () => stand.check });
  };
  const cases = {
    'without the role': { compat: false, extra: { powerAppsAvailability: stand.check } },
    'not frozen': { extra: { powerAppsAvailability: async () => 'available' } },
    'not a function': { extra: { powerAppsAvailability: Object.freeze({}) } },
    'null': { extra: { powerAppsAvailability: null } },
    'a getter': { reshape: getter },
  };
  for (const [name, over] of Object.entries(cases)) {
    const sent = [];
    const part = bindingPart();
    const made = await inventoryRoot(t, { connections: part.connections, hold: (request) => { sent.push(request.url); return null; }, ...over }).then((r) => ({ r }), (error) => ({ error }));
    if (made.r) await made.r.close();
    const { error } = made;
    assert.equal(error && error.code, 'not-composed', `${name}: ${error && error.message}`);
    assert.deepEqual([sent, stand.calls, part.seen], [[], [], []], `${name}: nothing sent or asked`);
  }
});

test('the root\'s check refuses as a cancellation once its read\'s lease is cancelled: before it asks, and when the answer comes after', async (t) => {
  let r;
  const before = standInCheck();
  const first = bindingPart((availability) => { r.built.cancel('stop'); return availability(); });
  r = await inventoryRoot(t, { connections: first.connections, extra: { powerAppsAvailability: before.check } });
  try { await failure(r.built.withAttempt('attempt', async () => failure(r.lastRef().connections()))); } finally { await r.close(); }
  assert.equal(first.seen[0].asked.e && first.seen[0].asked.e.code, 'CANCELLED', 'refused before it asks');
  assert.deepEqual(before.calls, [], 'the write parts\' check was not asked');

  const asked = signal();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const held = standInCheck(async () => { asked.arrive(); await gate; return Object.freeze({ code: 'POWER_APPS_TOKEN_UNAVAILABLE', message: 'none' }); });
  const second = bindingPart((availability) => availability());
  const r2 = await inventoryRoot(t, { connections: second.connections, extra: { powerAppsAvailability: held.check } });
  try {
    const ending = failure(r2.built.withAttempt('attempt', async () => failure(r2.lastRef().connections())));
    await arrives(asked.arrived, ending, 'the check');
    r2.built.cancel('stop');
    await tick();
    release();
    await ending;
  } finally { release(); await r2.close(); }
  assert.equal(held.calls.length, 1);
  assert.equal(second.seen[0].asked.e && second.seen[0].asked.e.code, 'CANCELLED', 'the answer that came after the cancel is not handed on');
});

test('a check kept past its read is refused as a cancellation and starts no Azure CLI: after its task settled, and after the root ended', async (t) => {
  const fake = fakeCli(t);
  fake.set({ mode: 'fail' });
  const kept = [];
  const refusals = async (when) => {
    for (const check of kept) {
      const error = await check().then(() => null, (e) => e);
      assert.equal(error && error.code, 'CANCELLED', `${when}: ${error && error.message}`);
    }
    assert.equal(fake.launches().length, 0, `${when}: no Azure CLI was started`);
  };
  // The write parts' own check over the real helper (host/dataverse-auth.js) and the stand-in Azure CLI, which has no credential.
  const r = await inventoryRoot(t, { rootToken: null, connections: async (_t, _task, availability) => { kept.push(availability); return []; } });
  try {
    await r.built.withAttempt('attempt', async () => r.lastRef().connections());
    await r.built.connections();
    assert.deepEqual(kept.map((check) => typeof check), ['function', 'function'], 'an attempt\'s read and the pre-build entrance\'s');
    await refusals('after its task settled');
  } finally { await r.close(); }
  await refusals('after the root ended');
});

// --- When the organisation's discovery fails for good (host/engine-build-parts.js connectionsPart) --------------------------------
//
// Today's route reads the Power Apps credential before the SDK is made (host/sdk-first.js preflight) and asks pac when there is none.
// The engine route reads it at its first compat GET, after the SDK has found the organisation; when that discovery answers 5xx for
// its whole retry window, the part asks the root's check once, and only then: no credential is today's token refusal, so pac reads
// the connections; a credential leaves the SDK's own failure as it was; a cancelled or failed check starts nothing.
const LOOKUP = `${ORG}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'`;
const UNAVAILABLE = Object.freeze({ code: 'POWER_APPS_TOKEN_UNAVAILABLE', message: 'Could not get an Azure CLI token for the Power Apps service. Run `az login` first.' });

// The production part over a task client whose every Dataverse GET fails with `error` (as the root's client hands the SDK a final
// failure), the check answering `answer` (a function: what it does), and pac counted. The task runner runs a task at once.
async function partRead(error, { answer = async () => 'available', availability } = {}) {
  const asked = [];
  const pac = [];
  const tasks = [];
  const part = connectionsPart(ORG, { pacRead: async (env, why) => { pac.push([env, why && why.code, why && why.message]); return [{ id: 'from-pac' }]; } });
  const t = {
    client: { get: async () => { throw error; } },
    getOnly: Object.freeze({ get: async () => { throw new Error('the Power Apps service was asked'); } }),
    cancelled: () => false,
  };
  const task = (name, fn) => { tasks.push(name); return fn({ cancelled: () => false }); };
  const check = availability === undefined ? Object.freeze(async (...given) => { asked.push(given); return answer(); }) : availability;
  const out = await part(t, task, ...(check === null ? [] : [check])).then((rows) => ({ rows }), (e) => ({ error: e }));
  return { ...out, asked, pac, tasks };
}
const lookupFailed = (status = 500, url = LOOKUP) => new maker.ConnectionError(url, status, `HTTP ${status}`);

test('each read of one part makes its own check: a second read never inherits the first\'s missing credential', async () => {
  const pac = [];
  const asked = [];
  const part = connectionsPart(ORG, { pacRead: async (env, why) => { pac.push(why && why.code); return [{ id: 'from-pac' }]; } });
  const read = (error, answer) => part(
    { client: { get: async () => { throw error; } }, getOnly: Object.freeze({ get: async () => { throw new Error('the Power Apps service was asked'); } }), cancelled: () => false },
    (name, fn) => fn({ cancelled: () => false }),
    Object.freeze(async () => { asked.push(answer); return answer; }),
  ).then((rows) => ({ rows }), (e) => ({ error: e }));
  assert.deepEqual((await read(lookupFailed(), UNAVAILABLE)).rows, [{ id: 'from-pac' }], 'the first read: no credential, pac');
  const available = lookupFailed(503);
  assert.equal((await read(available, 'available')).error, available, 'a credential now: the SDK\'s own failure');
  const other = lookupFailed(401);
  assert.equal((await read(other, UNAVAILABLE)).error, other, 'a failure that is no final discovery 5xx: its own failure');
  assert.deepEqual([asked, pac], [[UNAVAILABLE, 'available'], [UNAVAILABLE.code]], 'one check per qualifying read, pac only for the first');
});

test('the part asks the root\'s check once the SDK\'s organisation discovery failed with a final 5xx: no credential is today\'s token refusal, read by pac once as its own task', async () => {
  for (const [name, error] of [['500', lookupFailed()], ['599, quotes escaped', lookupFailed(599, LOOKUP.replace(/'/g, '%27'))]]) {
    const out = await partRead(error, { answer: async () => UNAVAILABLE });
    assert.equal(out.error, undefined, `${name}: ${out.error && out.error.message}`);
    assert.deepEqual(out.rows, [{ id: 'from-pac' }], name);
    assert.deepEqual([out.asked, out.tasks, out.pac], [[[]], ['connections-pac'], [[ORG, UNAVAILABLE.code, UNAVAILABLE.message]]], `${name}: asked once with nothing, pac once with today's refusal`);
  }
});

test('a check that finds a credential leaves the SDK\'s own failure as it was, and pac is not asked', async () => {
  const error = lookupFailed(503);
  const out = await partRead(error);
  assert.equal(out.error, error, 'the very error the SDK raised');
  assert.deepEqual([out.asked.length, out.tasks, out.pac], [1, [], []]);
});

test('a check that is cancelled, fails or answers anything else starts no pac; with no check the failure is the SDK\'s, as before', async () => {
  const cancelled = Object.assign(new Error('cancelled'), { code: 'CANCELLED' });
  const cases = {
    cancelled: { answer: async () => { throw cancelled; }, thrown: cancelled },
    'an unexpected failure (the SDK\'s own failure stands)': { answer: async () => { throw new TypeError('broken'); } },
    'an answer of another code': { answer: async () => ({ code: 'POWER_APPS_REQUEST_FAILED', message: 'no' }) },
    'an answer with no sentence': { answer: async () => ({ code: UNAVAILABLE.code }) },
    'no answer': { answer: async () => undefined },
    'no check': { availability: null },
  };
  for (const [name, { answer, availability, thrown }] of Object.entries(cases)) {
    const error = lookupFailed();
    const out = await partRead(error, { answer, availability });
    assert.equal(out.error, thrown || error, name);
    assert.deepEqual([out.tasks, out.pac], [[], []], `${name}: no pac`);
  }
});

test('near misses ask no check and start no pac: another org, path or alias, a status other than 5xx, a layer\'s own refusal, or an error only shaped like the SDK\'s', async () => {
  const at = (path) => `${ORG}/api/data/${path}`;
  const accessor = lookupFailed();
  Object.defineProperty(accessor, 'url', { get: () => LOOKUP });
  const shaped = Object.assign(new Error('HTTP 500'), { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 500, url: LOOKUP });
  const cases = {
    'another org': lookupFailed(500, LOOKUP.replace('contoso', 'fabrikam')),
    'a trailing slash on the org': lookupFailed(500, LOOKUP.replace('.com/api', '.com//api')),
    'another API version': lookupFailed(500, LOOKUP.replace('v9.0', 'v9.2')),
    'another path': lookupFailed(500, at('v9.0/WhoAmI')),
    'another alias': lookupFailed(500, LOOKUP.replace("'Default'", "'Internet'")),
    'more after the alias': lookupFailed(500, `${LOOKUP}&$select=x`),
    'a body spelling the lookup': new maker.ConnectionError(at('v9.0/solutions'), 500, `HTTP 500 ${LOOKUP}`, { error: { message: LOOKUP } }),
    401: lookupFailed(401),
    403: lookupFailed(403),
    429: lookupFailed(429),
    600: lookupFailed(600),
    'status 0 (a transport failure)': lookupFailed(0),
    'a status that is text': lookupFailed('500'),
    'a url read through a getter': accessor,
    'an error shaped like the SDK\'s': shaped,
    'a layer\'s own refusal': Object.assign(new Error('a call was not sent: its lease is still opening'), { code: LEASE_CODES.BUSY, status: 500, url: LOOKUP }),
    'another SDK error': new maker.SdkError('NOT_FOUND', `${LOOKUP} 500`),
  };
  for (const [name, error] of Object.entries(cases)) {
    const out = await partRead(error, { answer: async () => UNAVAILABLE });
    assert.ok(out.error, `${name}: the read failed`);
    assert.deepEqual([out.asked, out.tasks, out.pac], [[], [], []], `${name}: no check, no pac`);
  }
});

const ORG_LOOKUP = /\/RetrieveCurrentOrganization\(/;
const SERVICE = /api\.bap\.microsoft\.com|api\.powerapps\.com/;
const PAC_ARGV = JSON.stringify(['connection', 'list', '--environment', ORG]);
const NOT_PROVEN = 'CONNECTION_REFERENCE_BINDING_UNVERIFIED';
const pacRow = (connectorId = SHAREPOINT) => ({ connectionId: CONNECTION, connectorId, displayName: 'SharePoint' });

// A build over the production connections part, the real credential helper (host/dataverse-auth.js) and the stand-in Azure CLI and
// pac on PATH (helpers/secure-build-root.js fakeCli): `az` and `pac` configure them, `org(n)` may answer the n-th organisation
// lookup (500 by default, every time), `answer` any other request. `meanwhile(r, building)` runs while it builds; `after(r)` once it
// built, before the root ends. Measured: the Azure CLIs started, the root's credential reads, the lookups, pac's argv per launch,
// the Power Apps service reads sent, and what the build made of the binding.
async function discoveryBuild(t, { fake = fakeCli(t), az = { mode: 'fail', hold: 300 }, pac = { rows: [pacRow()] }, org = () => ({ status: 500, text: '' }), answer = () => null, cancel, meanwhile, after } = {}) {
  fake.set(az);
  fake.setPac(pac);
  const real = auth.getPowerAppsTokenAsync;
  const seen = { reads: 0, lookups: [] };
  const r = await inventoryRoot(t, {
    connections: connectionsPart(ORG), cancel,
    rootToken: (options) => { seen.reads += 1; return real.call(auth, options); },
    hold: (request) => {
      if (ORG_LOOKUP.test(request.url)) {
        seen.lookups.push(Date.now());
        const a = org(seen.lookups.length);
        if (a) return a;
      }
      return answer(request);
    },
  });
  let out;
  let measured;
  let later;
  try {
    const building = outcomeOf(r);
    if (meanwhile) await meanwhile(r, building);
    out = await building;
    // Measured before `after`, which may read again.
    const bound = r.seen.filter((s) => s.method === 'POST' && /\/connectionreferences$/.test(s.url)).map((s) => JSON.parse(s.body).connectionid);
    const named = out.error && /CONNECTION_REFERENCE_[A-Z_]+/.exec(String(out.error.message));
    const verdict = out.error
      ? (named ? named[0] : String(out.error.code || out.error.message))
      : (out.value.ok === true && out.value.configurationBlocking.length === 0 && bound.length === 1 && bound[0] === CONNECTION ? 'verified' : 'unproven');
    measured = { launches: fake.launches().length, reads: seen.reads, lookups: seen.lookups.length, pac: fake.pac(), service: r.seen.filter((s) => SERVICE.test(s.url)).length, verdict };
    if (after) later = await after(r);
  } finally { await r.close(); }
  return { measured, out, later, lookups: seen.lookups, launches: fake.launches(), r };
}

test('no credential and a discovery that fails for good: one Azure CLI after the last lookup, pac once for the bound org, no Power Apps read, and the binding proven as today\'s route proves it', async (t) => {
  const run = await discoveryBuild(t, { after: (r) => r.built.connections() });
  assert.deepEqual(run.measured, { launches: 1, reads: 1, lookups: 6, pac: [PAC_ARGV], service: 0, verdict: 'verified' });
  assert.ok(run.launches[0].start >= run.lookups[5], 'the check came after the discovery failed for good');
  // Today's route over the same machine: its preflight finds no credential, and pac answers the same rows.
  const today = await sdkFirst(ORG, { ...connectivity, fromSdk: async () => { throw new Error('the SDK is not made'); }, fromPac: (why) => listConnectionsWithPac(ORG, why) });
  assert.equal(today.source, 'pac');
  assert.equal(today.fallback.code, 'POWER_APPS_TOKEN_UNAVAILABLE');
  assert.deepEqual(run.later, today.value, 'the pre-build entrance reads what today\'s route reads');
});

test('no credential with a working discovery is as before: the compat GET finds none and pac reads, with no check after it', async (t) => {
  const run = await discoveryBuild(t, { org: () => null });
  assert.deepEqual(run.measured, { launches: 1, reads: 1, lookups: 1, pac: [PAC_ARGV], service: 0, verdict: 'verified' });
});

test('a cancel while the check reads: the invocation\'s stops the Azure CLI it started and the lease\'s refuses the answer; neither starts pac, proves the binding or leaves work behind', async (t) => {
  const invocation = createNodeCancel();
  const fake = fakeCli(t);
  const run = await discoveryBuild(t, {
    fake, az: { mode: 'fail', hold: 8000 }, cancel: invocation.signal,
    meanwhile: async (r, building) => {
      const [launch] = await fake.started(1);
      invocation.cancel();
      await building;
      await fake.gone(launch);
      assert.ok(Date.now() < launch.start + launch.hold && !alive(launch.pid) && !alive(launch.child), 'the Azure CLI was stopped before its own exit');
    },
  });
  assert.deepEqual([run.measured.launches, run.measured.lookups, run.measured.pac, run.measured.service], [1, 6, [], 0]);
  assert.notEqual(run.measured.verdict, 'verified');

  const leaseFake = fakeCli(t);
  const lease = await discoveryBuild(t, {
    fake: leaseFake, az: { mode: 'fail', hold: 600 },
    meanwhile: async (r, building) => { await leaseFake.started(1); r.built.cancel('stop'); await building; },
  });
  assert.deepEqual([lease.measured.launches, lease.measured.lookups, lease.measured.pac, lease.measured.service], [1, 6, [], 0]);
  assert.notEqual(lease.measured.verdict, 'verified');
  const sent = lease.r.seen.length;
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.deepEqual([leaseFake.launches().length, leaseFake.pac(), lease.r.seen.length], [1, [], sent], 'nothing started or sent after it ended');
});

test('near misses at the root: a Dataverse 401 or 403 on the lookup starts no check and no pac, and pac failing or answering another connector proves nothing', async (t) => {
  for (const status of [401, 403]) {
    const run = await discoveryBuild(t, { org: () => ({ status, text: '' }) });
    assert.deepEqual([run.measured.launches, run.measured.reads, run.measured.pac, run.measured.service], [0, 0, [], 0], `${status}`);
    assert.equal(run.measured.verdict, NOT_PROVEN, `${status}`);
  }
  const failing = await discoveryBuild(t, { pac: { rows: null } });
  assert.deepEqual(failing.measured, { launches: 1, reads: 1, lookups: 6, pac: [PAC_ARGV], service: 0, verdict: NOT_PROVEN }, 'pac failing');
  const other = await discoveryBuild(t, { pac: { rows: [pacRow('/providers/Microsoft.PowerApps/apis/shared_sql')] } });
  assert.deepEqual(other.measured, { launches: 1, reads: 1, lookups: 6, pac: [PAC_ARGV], service: 0, verdict: 'CONNECTION_REFERENCE_UNBOUND' }, 'another connector');
});

test('two roots at once, one whose invocation is already cancelled: only the other checks and reads pac, once', async (t) => {
  const fake = fakeCli(t);
  const cancelled = createNodeCancel();
  cancelled.cancel();
  const [gone, live] = await Promise.all([
    discoveryBuild(t, { fake, cancel: cancelled.signal }),
    discoveryBuild(t, { fake }),
  ]);
  assert.equal(gone.measured.verdict === 'verified', false, 'the cancelled root proved nothing');
  assert.equal(live.measured.verdict, 'verified');
  assert.deepEqual([fake.launches().length, fake.pac()], [1, [PAC_ARGV]], 'one Azure CLI, one pac, both the live root\'s');
});

// From here the stand-in Azure CLI answers a token, which the helper keeps for the rest of the process (it cannot be forgotten): the next test is the last that may find it cold.
test('a credential and a discovery that fails for good: one Azure CLI after the last lookup, no pac, and the binding unverified as before', async (t) => {
  const run = await discoveryBuild(t, { az: { hold: 300, token: FAKE_TOKEN } });
  assert.deepEqual(run.measured, { launches: 1, reads: 1, lookups: 6, pac: [], service: 0, verdict: NOT_PROVEN });
  assert.ok(run.launches[0].start >= run.lookups[5], 'the check came after the discovery failed for good');
});

test('one 5xx and then the organisation: the ordinary read, one credential read per compat GET and no check', async (t) => {
  const run = await discoveryBuild(t, { az: { token: FAKE_TOKEN }, org: (n) => (n === 1 ? { status: 500, text: '' } : null) });
  const { launches, ...rest } = run.measured;
  assert.deepEqual(rest, { reads: 2, lookups: 2, pac: [], service: 2, verdict: 'verified' }, 'one credential read per compat GET, none for a check');
});

test('a 5xx of the platform or the connections read, its body spelling the organisation lookup, asks no check and starts no pac', async (t) => {
  const body = JSON.stringify({ error: { code: 'InternalServerError', message: `${LOOKUP} failed` } });
  for (const [name, host] of [['platform', /api\.bap\.microsoft\.com/], ['connections', /api\.powerapps\.com/]]) {
    const run = await discoveryBuild(t, { az: { token: FAKE_TOKEN }, org: () => null, answer: (request) => (host.test(request.url) ? { status: 500, headers: { 'content-type': 'application/json' }, text: body } : null) });
    assert.deepEqual([run.measured.reads, run.measured.pac, run.measured.verdict], [run.measured.service, [], NOT_PROVEN], `${name}: a credential read per compat GET, none for a check`);
  }
});

test('a warm credential and a discovery that fails for good: the check answers from it, starting no Azure CLI and no pac', async (t) => {
  const fake = fakeCli(t);
  fake.set({ token: FAKE_TOKEN });
  assert.ok(await auth.getPowerAppsTokenAsync({ signal: new AbortController().signal }), 'the helper holds a credential');
  const warmed = fake.launches().length;
  const run = await discoveryBuild(t, { fake, az: { mode: 'fail' } });
  assert.deepEqual(run.measured, { launches: warmed, reads: 1, lookups: 6, pac: [], service: 0, verdict: NOT_PROVEN });
});
