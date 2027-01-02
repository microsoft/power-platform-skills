'use strict'; // @test area=build layer=root kind=behaviour
// PROBES of an SDK-first read (scripts/host/sdk-first.js `sdkFirst`, the real function, its real connectivity plan) composed the
// way the build root will compose it: the throwaway SDK's Dataverse client is a view of the root (the org read goes through the
// gate, with the Dataverse credential, as a named send), and its Power Apps client is the lease's GET-only client over the root's
// compat connection (engine/gates/build-ports.js createGetOnly — the Power Apps credential, not in the attempts). pac is a fake
// that only counts its starts. Pinned here:
//   - both credentials, each on its own channel, and the SDK's answer as `source: 'sdk'`;
//   - a revoked lease's GET is refused unsent, before its URL is read, and that refusal is THROWN — never answered by pac;
//   - on a refusal the SDK raised about its route, the SDK is disposed while its throwaway workspace still exists, the workspace
//     is gone before pac starts, and pac is asked once with the SDK's own code;
//   - a task cancelled while the SDK was reading never starts pac (build-ports.js fallbackUnlessCancelled).

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const { sdkFirst, connectivity } = require('../../../../../../plugins/model-apps/scripts/host/sdk-first.js');
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createPowerAppsServiceClient } = require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js');
const { createGetOnly, fallbackUnlessCancelled } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { createCloud, connectionRow, ORG, ENVIRONMENT_ID, DATAVERSE_TOKEN, POWER_APPS_TOKEN } = require('../helpers/fake-power-platform.js');
const { evidencedRoot, loopbackAgent } = require('../helpers/write-root-probe.js');
const { signal, arrives } = require('../helpers/arrival.js');

const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);

// The fake platform behind one loopback https server; the root's Dataverse credential and its compat source (the plugin's real
// Power Apps service client over the platform's own transport). `powerapps.answer`, when set, answers the BAP read instead of the
// platform (a 401 there is the SDK's CONNECTIVITY_UNAUTHORIZED, one of the route refusals sdkFirst sends to pac); `powerapps.hold`
// parks each compat GET until the test releases it.
async function platform() {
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
  const root = evidencedRoot(ORG, { dataverse: { audience: 'dataverse', getToken: () => DATAVERSE_TOKEN }, powerapps }, { agents: { https: agent } });
  // A read still parked when the test ends (it failed before releasing it) is let go, so nothing waits on the closed server.
  const close = () => new Promise((resolve) => { for (const release of held.splice(0)) release(); agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  const signed = () => cloud.requests.map((r) => `${r.method} ${r.host}${r.path} ${r.authorization === `Bearer ${DATAVERSE_TOKEN}` ? 'dataverse' : r.authorization === `Bearer ${POWER_APPS_TOKEN}` ? 'powerapps' : r.authorization}`);
  const session = root.connect('dataverse');
  const compat = root.connect('compat');
  const top = root.views((_c, bind) => ({ client: bind(session, 'dataverse') }));
  return { cloud, root, powerapps, held, parked: parked.arrived, close, signed, compat, top };
}

// The real SDK module, watched: which workspace folder the throwaway SDK was made on, and whether that folder still existed when
// the SDK was disposed (sdk-first.js disposes it in `finally`, before it removes the folder).
function watchedSdkModule() {
  const seen = { dirs: [], disposedWhileDirExisted: [] };
  const sdkModule = {
    ...makerSdk,
    createNodeWorkspaceStorage: (dir) => { seen.dirs.push(dir); return makerSdk.createNodeWorkspaceStorage(dir); },
    createMakerSdk: (options) => {
      const sdk = makerSdk.createMakerSdk(options);
      const dir = seen.dirs[seen.dirs.length - 1];
      const dispose = sdk.dispose.bind(sdk);
      return new Proxy(sdk, { get: (t, k) => (k === 'dispose' ? () => { seen.disposedWhileDirExisted.push(fs.existsSync(dir)); return dispose(); } : Reflect.get(t, k)) });
    },
  };
  return { sdkModule, seen };
}

// The real connectivity plan (cloud check, then the two token reads — faked here), its SDK option, and the lease's GET-only client.
const plan = (getOnly, fromPac) => ({
  ...connectivity,
  sdkOptions: { ...connectivity.sdkOptions, powerAppsServiceClient: getOnly.client },
  fromSdk: (sdk) => sdk.listConnections(),
  fromPac,
});
const tokens = { getAuthTokenAsync: async () => DATAVERSE_TOKEN, getPowerAppsTokenAsync: async () => POWER_APPS_TOKEN };

function fakePac() {
  const starts = [];
  return { starts, fromPac: async (why) => { starts.push(why && why.code); return [{ displayName: 'from pac' }]; } };
}

test('sdkFirst over the root: the org read through the gate with the Dataverse credential, the BAP and runtime reads through the lease\'s GET-only client with the Power Apps one; the SDK answers, pac is not started, the throwaway SDK is disposed before its folder is removed', async () => {
  const p = await platform();
  try {
    const getOnly = createGetOnly(p.compat);
    const pac = fakePac();
    const { sdkModule, seen } = watchedSdkModule();
    const out = await sdkFirst(ORG, plan(getOnly, pac.fromPac), { ...tokens, httpClient: p.top.client, sdkModule });
    assert.equal(out.source, 'sdk');
    assert.deepEqual(out.value.map((r) => r.displayName), ['Contoso SQL']);
    assert.deepEqual(pac.starts, []);
    assert.deepEqual(p.signed().map((s) => s.replace(/\?.*? /, ' ')), [
      'GET contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1) dataverse',
      `GET api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT_ID} powerapps`,
      'GET unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections powerapps',
    ]);
    assert.equal(p.root.attempts().length, 1, 'only the Dataverse read is a named send');
    assert.notEqual(p.root.attempts()[0].offer, null);
    assert.deepEqual(seen.disposedWhileDirExisted, [true]);
    assert.equal(fs.existsSync(seen.dirs[0]), false, 'the throwaway workspace is removed');
    assert.deepEqual(await p.root.end(), { status: 'ok', error: null, cleanup: [] });
  } finally {
    await p.close();
  }
});

test('a revoked lease: its GET is refused unsent before the URL is read, the SDK\'s read fails with that refusal as its cause, and sdkFirst THROWS it — pac is never asked (a revocation is not a route refusal)', async () => {
  const p = await platform();
  try {
    const getOnly = createGetOnly(p.compat);
    let hrefRead = 0;
    getOnly.revoke('lease-finished');
    const direct = await failure(getOnly.client.get({ toString() { hrefRead += 1; return 'https://api.bap.microsoft.com/'; } }));
    assert.equal(direct.code, 'lease-finished');
    assert.equal(hrefRead, 0, 'nothing of the call is read');
    const pac = fakePac();
    const out = await failure(sdkFirst(ORG, plan(getOnly, pac.fromPac), { ...tokens, httpClient: p.top.client }));
    assert.equal(out.code, 'CONNECTION_ERROR');
    assert.equal(out.cause && out.cause.code, 'lease-finished');
    assert.deepEqual(pac.starts, [], 'pac is not asked');
    assert.deepEqual(p.signed().map((s) => s.split(' ').pop()), ['dataverse'], 'the Power Apps host was never reached');
    assert.equal((await failure(getOnly.client.post('https://api.powerapps.com/x'))).code, 'method-refused');
    assert.equal((await p.root.end()).status, 'ok');
  } finally {
    await p.close();
  }
});

test('revoked while a read is in flight: the read already handed to the compat connection completes, the next GET of the same SDK read is refused unsent, and pac is not asked', async () => {
  const p = await platform();
  try {
    const getOnly = createGetOnly(p.compat);
    const pac = fakePac();
    p.powerapps.hold = true;
    const reading = failure(sdkFirst(ORG, plan(getOnly, pac.fromPac), { ...tokens, httpClient: p.top.client }));
    await arrives(p.parked, reading, 'the compat read');
    getOnly.revoke('lease-finishing');
    p.powerapps.hold = false;
    p.held.shift()();
    const out = await reading;
    assert.equal(out.cause && out.cause.code, 'lease-finishing');
    assert.deepEqual(pac.starts, []);
    assert.deepEqual(p.signed().map((s) => s.split(' ').pop()), ['dataverse', 'powerapps'], 'the BAP read left; the runtime read did not');
    assert.equal((await p.root.end()).status, 'ok');
  } finally {
    await p.close();
  }
});

test('a route refusal (the Power Apps host answers 401): the SDK is disposed while its workspace exists, the workspace is gone before pac starts, and pac is asked once with the SDK\'s own code', async () => {
  const p = await platform();
  try {
    p.powerapps.answer = { status: 401, headers: {}, body: { error: { code: 'Unauthorized' } } };
    const getOnly = createGetOnly(p.compat);
    const { sdkModule, seen } = watchedSdkModule();
    const atStart = [];
    const pac = fakePac();
    const fromPac = (why) => { atStart.push(fs.existsSync(seen.dirs[0])); return pac.fromPac(why); };
    const out = await sdkFirst(ORG, plan(getOnly, fromPac), { ...tokens, httpClient: p.top.client, sdkModule });
    assert.equal(out.source, 'pac');
    assert.equal(out.fallback.code, 'CONNECTIVITY_UNAUTHORIZED');
    assert.deepEqual(pac.starts, ['CONNECTIVITY_UNAUTHORIZED']);
    assert.deepEqual(seen.disposedWhileDirExisted, [true], 'disposed before the folder was removed');
    assert.deepEqual(atStart, [false], 'the throwaway workspace was gone when pac started');
    assert.equal((await p.root.end()).status, 'ok');
  } finally {
    await p.close();
  }
});

test('stale during the fallback: the task is cancelled while the SDK reads; the SDK then refuses its route, and pac is NOT started — the read fails `task-cancelled`', async () => {
  const p = await platform();
  try {
    p.powerapps.answer = { status: 401, headers: {}, body: {} };
    p.powerapps.hold = true;
    const getOnly = createGetOnly(p.compat);
    let cancelled = false;
    const pac = fakePac();
    const reading = failure(sdkFirst(ORG, plan(getOnly, fallbackUnlessCancelled(() => cancelled, pac.fromPac)), { ...tokens, httpClient: p.top.client }));
    await arrives(p.parked, reading, 'the compat read');
    cancelled = true;
    p.held.shift()();
    const out = await reading;
    assert.equal(out.code, 'task-cancelled');
    assert.deepEqual(pac.starts, [], 'pac was not started after the cancel');
    assert.equal((await p.root.end()).status, 'ok');
  } finally {
    await p.close();
  }
});
