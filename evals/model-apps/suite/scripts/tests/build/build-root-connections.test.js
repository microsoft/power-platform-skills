'use strict'; // @test area=build layer=root kind=behaviour
// The production `connections` part (scripts/host/engine-build-parts.js) composed into a build root: the connection read the
// command makes before a build, through the root and inside a pre-build lease's task. Pinned here:
//   - over a Public-cloud org the SDK answers through the root: the org read with the Dataverse credential, the Power Apps reads
//     through the lease's GET-only client with the Power Apps one, and the rows are the ones list-connections.js makes of the
//     same read; no Azure CLI token is read and pac is not started;
//   - pac runs only as the registered task `connections-pac`, and an end begun while it runs waits for it;
//   - a lease cancelled while the SDK reads never starts pac, and the part's task sees `cancelled()` true.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { sdkFirst, connectivity } = require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js');
const { connectionRowFromSdk } = require('../../../../../../plugins/model-apps/scripts/list-connections.js');
const { createPowerAppsServiceClient } = require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js');
const { createGetOnly, LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createBuildHostForTest } = require('../../../engine/tests/helpers/build-host-for-test.js');
const { connectionsPart } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { createCloud, connectionRow, ORG, ENVIRONMENT_ID, DATAVERSE_TOKEN, POWER_APPS_TOKEN } = require('../helpers/fake-power-platform.js');
const { evidencedRoot, evidencedBuildRoot, loopbackAgent } = require('../helpers/write-root-probe.js');
const { witness, DEFAULTS, failure, SPEC, TERMINAL } = require('../helpers/build-root-witness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { signal, arrives, tick } = require('../helpers/arrival.js');

// An org the SDK has no route for (Government cloud): the cloud check refuses it before an SDK is made, so pac is asked at once.
const GCC_ORG = 'https://contoso.crm9.dynamics.com';
const ROWS = Object.freeze([Object.freeze({ id: 'c1', displayName: 'from pac' })]);

// A pac read that records each start and, when `held`, waits until the test lets it finish.
function fakePac({ held = false } = {}) {
  const starts = [];
  const started = signal();
  let release;
  const gate = held ? new Promise((resolve) => { release = resolve; }) : null;
  const ended = { at: null };
  const pacRead = async (env, why) => {
    starts.push([env, why && why.code]);
    started.arrive();
    if (gate) await gate;
    ended.at = ended.at || 'pac';
    return ROWS;
  };
  return { starts, started: started.arrived, pacRead, release: () => release(), ended };
}

// The part as composed, with the task runner it is handed watched: which tasks it registers, and the task context it runs in.
function watched(part) {
  const seen = { tasks: [], ctx: null };
  const connections = (t, task) => {
    seen.ctx = t;
    return part(t, (name, fn) => { seen.tasks.push(name); return task(name, fn); });
  };
  return { connections, seen };
}

// The Azure CLI's token reads: on this route the credentials are the root's, so the part must read neither.
function watchTokens(t) {
  const calls = [];
  const original = { getAuthTokenAsync: auth.getAuthTokenAsync, getPowerAppsTokenAsync: auth.getPowerAppsTokenAsync };
  auth.getAuthTokenAsync = async () => { calls.push('dataverse'); return null; };
  auth.getPowerAppsTokenAsync = async () => { calls.push('powerapps'); return null; };
  t.after(() => Object.assign(auth, original));
  return calls;
}

// The fake platform behind a loopback https server and a build host over it whose write root is pinned to the Public-cloud ORG.
// `powerapps.answer` answers the BAP read instead of the platform; `powerapps.hold` parks each Power Apps GET until released.
async function platformHost(connections) {
  const cloud = createCloud({ connections: [connectionRow({ id: '0'.repeat(31) + '1', apiId: '/providers/Microsoft.PowerApps/apis/shared_sql', displayName: 'Contoso SQL' })] });
  const certificate = makeTestCertificate();
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', async () => {
      const a = await cloud.request({ url: ORG + req.url, method: req.method, headers: { Authorization: req.headers.authorization } });
      const body = Buffer.from(a.body || '');
      res.writeHead(a.statusCode, { ...a.headers, 'content-length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const agent = loopbackAgent(server.address().port, certificate);
  const service = createPowerAppsServiceClient({ getToken: () => POWER_APPS_TOKEN, request: cloud.request });
  const held = [];
  const parked = signal();
  const close = () => new Promise((resolve) => { for (const release of held.splice(0)) release(); agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  const powerapps = {
    audience: 'powerapps',
    answer: null,
    hold: false,
    get: (href) => {
      const go = () => (powerapps.answer && /api\.bap\.microsoft\.com/.test(href) ? Promise.resolve(powerapps.answer) : service.get(href));
      if (!powerapps.hold) return go();
      return new Promise((resolve) => { held.push(() => resolve(go())); parked.arrive(); });
    },
  };
  const sources = { dataverse: { audience: 'dataverse', getToken: () => DATAVERSE_TOKEN }, powerapps };
  // No SDK of the build is read by the connection read, so the bases are inert stand-ins: SDK-shaped, because the root builds each
  // lease's plain port over its provision SDK when the lease is made, but with no member that answers.
  const unread = () => { throw new Error('the connection read reads no SDK of the build'); };
  const inert = { withTransport: () => ({ dataverse: { get: unread, getAbsolute: unread, apiUrl: unread }, createWebResource: unread, updateWebResource: unread }) };
  // A composition or a make that fails closes the server and its agent first, so the failure fails its test rather than leaving the
  // run waiting on an open socket.
  let built;
  try {
    const host = createBuildHostForTest({
      makers: DEFAULTS,
      writeRoot: () => evidencedBuildRoot(ORG, sources, { overrides: { agents: { https: agent } } }).parts,
      bases: async () => Object.freeze({ sdk: inert, provisionSdk: inert, release: () => {} }),
      terminal: TERMINAL,
      connections,
    });
    built = await host.make({
      route: 'engine', env: ORG, spec: SPEC, workspaceDir: makeTempDir('ma-build-root-connections-'), authoringLanguageCode: 1033,
      throttle: Object.freeze({}), persistent: true, apply: true, previewPush: false,
      roles: { commandState: false, translationExport: false, connectivity: true }, workflow: 'off', managed: false,
      seal: () => Object.freeze({}),
      bootstrap: Object.freeze({ whoAmI: async () => ({ status: 200, data: {} }), provisionedLanguages: async () => null }),
    });
  } catch (error) {
    await close();
    throw error;
  }
  const signed = () => cloud.requests.map((r) => `${r.method} ${r.host}${r.path.replace(/\?.*$/, '')} ${r.authorization === `Bearer ${DATAVERSE_TOKEN}` ? 'dataverse' : r.authorization === `Bearer ${POWER_APPS_TOKEN}` ? 'powerapps' : r.authorization}`);
  // The same read made outside the build, as list-connections.js makes it of the SDK's answer, over its own root on the same server.
  const expected = async () => {
    const root = evidencedRoot(ORG, sources, { agents: { https: agent } });
    const session = root.connect('dataverse');
    const getOnly = createGetOnly(root.connect('compat'));
    const top = root.views((_c, bind) => ({ client: bind(session, 'dataverse') }));
    const out = await sdkFirst(ORG, {
      ...connectivity,
      preflight: async () => null,
      sdkOptions: { ...connectivity.sdkOptions, powerAppsServiceClient: getOnly.client },
      fromSdk: async (sdk) => (await sdk.listConnections()).map(connectionRowFromSdk),
      fromPac: async () => { throw new Error('pac is not asked'); },
    }, { httpClient: top.client });
    await root.end();
    return out.value;
  };
  return { built, powerapps, held, parked: parked.arrived, signed, expected, close };
}

test('over a Public-cloud org the SDK answers through the root: the org read with the Dataverse credential, the Power Apps reads through the lease\'s GET-only client, the rows list-connections.js makes of the same read; no Azure CLI token is read and pac is not started', async (t) => {
  const tokens = watchTokens(t);
  const pac = fakePac();
  const { connections, seen } = watched(connectionsPart(ORG, { pacRead: pac.pacRead }));
  const p = await platformHost(connections);
  try {
    const rows = await p.built.connections();
    assert.deepEqual(p.signed(), [
      'GET contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1) dataverse',
      `GET api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT_ID} powerapps`,
      'GET unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections powerapps',
    ]);
    assert.deepEqual(rows, await p.expected());
    assert.equal(rows.length, 1);
    assert.deepEqual(tokens, [], 'no Azure CLI token was read');
    assert.deepEqual(pac.starts, []);
    assert.deepEqual(seen.tasks, []);
  } finally {
    await p.built.settle({ r: { ok: true }, thrown: null });
    await p.close();
  }
});

test('pac runs only as the registered task `connections-pac`, and an end begun while it runs waits for it; the rows are pac\'s', async (t) => {
  watchTokens(t);
  const pac = fakePac({ held: true });
  const { connections, seen } = watched(connectionsPart(GCC_ORG, { pacRead: pac.pacRead }));
  const w = await witness({ connections, roles: { connectivity: true } });
  try {
    const reading = w.built.connections();
    await arrives(pac.started, reading, 'the pac read');
    assert.deepEqual(seen.tasks, ['connections-pac']);
    assert.deepEqual(pac.starts, [[GCC_ORG, 'CONNECTIVITY_CLOUD_UNSUPPORTED']]);
    const ending = w.built.settle({ r: { ok: true }, thrown: null }).then(() => { pac.ended.at = pac.ended.at || 'end'; });
    for (let i = 0; i < 5; i += 1) await tick();
    assert.equal(pac.ended.at, null, 'the end has not completed while pac runs');
    pac.release();
    await ending;
    assert.equal(pac.ended.at, 'pac', 'pac finished before the end did');
    assert.deepEqual(await reading, ROWS, 'the read answers with pac\'s rows');
  } finally {
    await w.server.close();
  }
});

test('a lease cancelled while the SDK reads never starts pac: the SDK then refuses its route, the part\'s task sees cancelled() true, and the read fails', async (t) => {
  watchTokens(t);
  const pac = fakePac();
  const { connections, seen } = watched(connectionsPart(ORG, { pacRead: pac.pacRead }));
  const p = await platformHost(connections);
  try {
    p.powerapps.answer = { status: 401, headers: {}, body: {} };
    p.powerapps.hold = true;
    const reading = failure(p.built.connections());
    await arrives(p.parked, reading, 'the Power Apps read');
    const ending = p.built.settle({ r: { ok: true }, thrown: null });
    assert.equal(seen.ctx.cancelled(), true);
    p.held.shift()();
    assert.notEqual(await reading, null, 'the read failed');
    await ending;
    assert.deepEqual(pac.starts, [], 'pac was not started after the cancel');
  } finally {
    await p.close();
  }
});

test('the pre-build read opens one pre lease of its own only when no other lease is open or failed: busy while one opens, works, finishes or is a post lease; failed after a failed lease; closed once the root ends', async (t) => {
  watchTokens(t);
  const code = async (p) => { const e = await failure(p); return e && e.code; };
  const pac = fakePac();
  const { connections } = watched(connectionsPart(GCC_ORG, { pacRead: pac.pacRead }));
  const w = await witness({ connections, roles: { connectivity: true } });
  const kinds = () => w.counts.sealed.map((s) => s.ref.kind);
  const settled = { r: { ok: true }, thrown: null };
  try {
    assert.deepEqual(await w.built.connections(), ROWS, 'idle: pac\'s rows');
    assert.deepEqual([kinds(), pac.starts.length], [['pre'], 1], 'idle: one pre lease, one read');
    await w.built.withAttempt('attempt', async () => {});
    assert.deepEqual(await w.built.connections(), ROWS, 'after an attempt retired cleanly');
    assert.deepEqual([kinds(), pac.starts.length], [['pre', 'attempt', 'pre'], 2]);
    const opening = w.built.withAttempt('attempt', async () => {});
    assert.equal(await code(w.built.connections()), LEASE_CODES.BUSY, 'while an attempt opens');
    await opening;
    assert.equal(await w.built.withAttempt('attempt', () => code(w.built.connections())), LEASE_CODES.BUSY, 'while an attempt works');
    assert.equal(await w.built.withAttempt('post', () => code(w.built.connections())), LEASE_CODES.BUSY, 'while a post lease works');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let asked;
    const finishing = new Promise((resolve) => { asked = resolve; });
    const leased = w.built.withAttempt('attempt', (lease) => { lease.task('held', () => held); asked(tick().then(() => code(w.built.connections()))); });
    assert.equal(await finishing, LEASE_CODES.BUSY, 'while an attempt finishes, its task held');
    release();
    await leased;
    assert.equal(pac.starts.length, 2, 'no refused read started pac');
    const ending = w.built.settle(settled);
    assert.equal(await code(w.built.connections()), LEASE_CODES.CLOSED, 'while the root ends');
    await ending;
    assert.equal(await code(w.built.connections()), LEASE_CODES.CLOSED, 'once the root has ended');
    assert.equal(pac.starts.length, 2);
  } finally {
    await w.built.settle(settled);
    await w.server.close();
  }
});

test('the pre-build read is refused as failed once a lease failed to open, and starts no pac', async (t) => {
  watchTokens(t);
  const pac = fakePac();
  const { connections } = watched(connectionsPart(GCC_ORG, { pacRead: pac.pacRead }));
  const w = await witness({ connections, roles: { connectivity: true }, sealThrows: true });
  try {
    assert.notEqual(await failure(w.built.withAttempt('attempt', async () => {})), null, 'the attempt failed to open');
    const refusal = await failure(w.built.connections());
    assert.equal(refusal && refusal.code, LEASE_CODES.FAILED);
    assert.deepEqual(pac.starts, []);
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});