'use strict'; // @test area=hosts layer=root kind=behaviour
// PROBES of the write root's roles as they are today (engine/gates/roles.js, engine/gates/write-root.js `connect`), over the
// evidenced Node port: for each role, what it sends and with which credential, a request it refuses (nothing sent, no attempt),
// and what is left of it once the root ended; then the connectivity reads (the SDK's `listConnections`) composed over the root —
// which sends go through the gate, which through the compat client, and with which signer. Every server is on loopback: the https
// one behind a socket pool that connects nowhere else (helpers/write-root-probe.js `loopbackAgent`).

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { WRITE_ROOT_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { rolePolicy } = require('../../../../../../plugins/model-apps/engine/gates/roles.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createPowerAppsServiceClient } = require('../../../../../../plugins/model-apps/scripts/host/power-apps-service-client.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createCloud, connectionRow, ORG, ENVIRONMENT_ID, DATAVERSE_TOKEN, POWER_APPS_TOKEN } = require('../helpers/fake-power-platform.js');
const { evidencedRoot, serve, loopbackAgent, settle } = require('../helpers/write-root-probe.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.write-root-role-probe';
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
const ACTION = '/api/data/v9.2/appactions(33333333-3333-4333-8333-333333333333)';
const EXPORT = '/api/data/v9.2/solutions/Microsoft.Dynamics.CRM.ExportTranslation';
const IF_MATCH = { headers: { 'If-Match': 'W/"1"' } };
const status = (p) => settle(Promise.resolve(p).then((r) => r.status));

// Each Dataverse role: one request it sends, and the requests it refuses before a ticket is spent (roles.js `rolePolicy`).
const ROWS = [
  {
    role: 'dataverse',
    sends: (c, o) => c.delete(`${o}${ROW}`),
    sent: `DELETE ${ROW}`,
    // No resource rule: any path on the pinned origin under its Web API root (a path outside it is refused, below). Another
    // origin is refused by the session (no code: the transport's own words).
    refused: [[(c) => c.get('http://127.0.0.1:1/api/data/v9.2/WhoAmI'), /^Refusing to send the Dataverse token for http:\/\/127\.0\.0\.1:\d+ to a different origin/]],
  },
  {
    role: 'command-state',
    sends: (c, o) => c.patch(`${o}${ACTION}`, { hidden: true }, IF_MATCH),
    sent: `PATCH ${ACTION}`,
    refused: [
      [(c, o) => c.get(`${o}${ROW}`), C.TARGET_REFUSED],
      [(c, o) => c.post(`${o}${ACTION}`, { hidden: true }), C.METHOD_REFUSED],
      [(c, o) => c.patch(`${o}${ACTION}`, { hidden: true }), C.TARGET_REFUSED],
      [(c, o) => c.patch(`${o}${ACTION}`, { name: 'x' }, IF_MATCH), C.TARGET_REFUSED],
    ],
  },
  {
    role: 'translation-export',
    sends: (c, o) => c.post(`${o}${EXPORT}`, { SolutionName: 'contoso' }),
    sent: `POST ${EXPORT}`,
    refused: [
      [(c, o) => c.get(`${o}/api/data/v9.2/solutions`), C.METHOD_REFUSED],
      [(c, o) => c.post(`${o}${EXPORT}`, { SolutionName: 'contoso', More: 1 }), C.TARGET_REFUSED],
    ],
  },
];

for (const row of ROWS) {
  test(`role ${row.role}: sends its request with the Dataverse credential through the gate; refuses the others before any I/O; ended with the root`, async () => {
    const server = await serve(() => ({ status: 204 }));
    try {
      const root = evidencedRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
      root.connect(row.role);
      const client = root.views()[row.role];
      assert.equal(await status(row.sends(client, server.origin)), 204);
      assert.deepEqual(server.seen.map((s) => [`${s.method} ${s.path}`, s.auth]), [[row.sent, `Bearer ${TOKEN}`]]);
      for (const [refused, reason] of row.refused) {
        const got = await settle(refused(client, server.origin));
        if (reason instanceof RegExp) assert.match(got, reason); else assert.equal(got, reason);
      }
      assert.equal(server.seen.length, 1, 'nothing refused was sent');
      assert.equal(root.attempts().length, 1);
      assert.notEqual(root.attempts()[0].offer, null);
      assert.deepEqual(await root.end(), { status: 'ok', error: null, cleanup: [] });
      // After the end: the view's client is refused by the revoked scope, a new connection by the root.
      assert.equal(await status(row.sends(client, server.origin)), 'gate-scope-refused');
      assert.throws(() => root.connect('compat'), { code: C.CLOSED });
      assert.equal(server.seen.length, 1);
    } finally {
      await server.close();
    }
  });
}

// The main Dataverse role sends only under a Web API root this engine speaks (`/api/data/v9.0/`, `/api/data/v9.2/`), judged on the
// path as the URL parses (a dot segment that climbs out of the root is outside it), after the session's origin check: every
// method, a change set and a request of bytes included. Anything else on the origin is refused before a ticket is spent.
test('role dataverse: only the v9.0 and v9.2 Web API roots — another path on its origin is refused before any I/O, whatever the method; a change set and a request of bytes under the root are sent', async () => {
  const server = await serve(() => ({ status: 200, body: {} }));
  try {
    const root = evidencedRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
    root.connect('dataverse');
    const client = root.views().dataverse;
    const o = server.origin;
    const outside = ['/not-the-web-api', '/api/data/v9.1/WhoAmI', '/api/data/v9.2', '/api/data/v9.2/../../not-the-web-api', '/api/data/v9.2/%2e%2e/v9.1/WhoAmI', '/WebResources/contoso_x.js'];
    for (const p of outside) {
      assert.equal(await settle(client.get(`${o}${p}`)), C.TARGET_REFUSED, `GET ${p}`);
      assert.equal(await settle(client.post(`${o}${p}`, { name: 'a' })), C.TARGET_REFUSED, `POST ${p}`);
      assert.equal(await settle(client.patchRaw(`${o}${p}`, new Uint8Array([1, 2]))), C.TARGET_REFUSED, `PATCH bytes ${p}`);
    }
    assert.deepEqual([server.seen.length, root.attempts().length], [0, 0], 'nothing refused was sent or offered');
    const BATCH = '--batch_1\r\nContent-Type: application/http\r\n\r\nGET /api/data/v9.2/WhoAmI HTTP/1.1\r\n\r\n--batch_1--';
    assert.equal(await status(client.get(`${o}/api/data/v9.2/WhoAmI`)), 200);
    assert.equal(await status(client.get(`${o}/api/data/v9.0/WhoAmI`)), 200);
    assert.equal(await status(client.postRaw(`${o}/api/data/v9.2/$batch`, BATCH, { headers: { 'Content-Type': 'multipart/mixed;boundary=batch_1' } })), 200);
    assert.equal(await status(client.patchRaw(`${o}${ROW}/contoso_file`, new Uint8Array([1, 2]), { headers: { 'Content-Type': 'application/octet-stream' } })), 200);
    assert.deepEqual(server.seen.map((s) => `${s.method} ${s.path}`), [
      'GET /api/data/v9.2/WhoAmI', 'GET /api/data/v9.0/WhoAmI', 'POST /api/data/v9.2/$batch', `PATCH ${ROW}/contoso_file`,
    ]);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

test('the Web API root rule binds the main dataverse role only: the compat rule, asked directly, still admits its GET off the root', () => {
  const parse = (u) => { const x = new URL(u); return { host: x.host, pathname: x.pathname }; };
  const refuse = { method: (m) => Object.assign(new Error(m), { code: 'method' }), target: (m) => Object.assign(new Error(m), { code: 'target' }) };
  const CONNECTIONS = 'https://api.powerapps.com/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps/connections';
  assert.equal(rolePolicy('compat', refuse, parse)(null, { method: 'GET', url: CONNECTIONS }), undefined);
  assert.throws(() => rolePolicy('compat', refuse, parse)(null, { method: 'POST', url: CONNECTIONS }), { code: 'method' });
  assert.throws(() => rolePolicy('dataverse', refuse, parse)(null, { method: 'GET', url: CONNECTIONS }), { code: 'target' });
  assert.equal(rolePolicy('dataverse', refuse, parse)(null, { method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI' }), undefined);
});

test('roles: translation-export sends its POST once whatever answers it (a 503 is not re-sent); an unknown role, a second connection of a role and compat with no Power Apps source are refused', async () => {
  const server = await serve(() => ({ status: 503, body: { error: { message: 'busy' } } }));
  try {
    const root = evidencedRoot(server.origin, { dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
    root.connect('translation-export');
    assert.throws(() => root.connect('admin'), { code: C.ROLE_UNKNOWN });
    assert.throws(() => root.connect('toString'), { code: C.ROLE_UNKNOWN });
    assert.throws(() => root.connect('translation-export'), { code: C.ROLE_TAKEN });
    assert.throws(() => root.connect('compat'), { code: C.AUDIENCE_UNSERVED });
    assert.equal(await status(root.views()['translation-export'].post(`${server.origin}${EXPORT}`, { SolutionName: 'contoso' })), 503);
    assert.equal(server.seen.length, 1);
    assert.equal(root.attempts().length, 1);
    assert.equal((await root.end()).status, 'ok');
  } finally {
    await server.close();
  }
});

// ── Connectivity ──
// A root pinned to the fake platform's Dataverse origin (https://contoso.crm.dynamics.com, reached on loopback), its compat role
// served by the plugin's real Power Apps service client over the fake platform's own transport — the host's credential source,
// never the Dataverse one — and the SDK's `listConnections` over the two.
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
  const powerapps = { audience: 'powerapps', get: (href) => (powerapps.hold ? new Promise((resolve) => { held.push(() => resolve(service.get(href))); }) : service.get(href)) };
  const root = evidencedRoot(ORG, { dataverse: { audience: 'dataverse', getToken: () => DATAVERSE_TOKEN }, powerapps }, { agents: { https: agent } });
  const close = () => new Promise((resolve) => { agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  const signed = () => cloud.requests.map((r) => `${r.method} ${r.host}${r.path} ${r.authorization === `Bearer ${DATAVERSE_TOKEN}` ? 'dataverse' : r.authorization === `Bearer ${POWER_APPS_TOKEN}` ? 'powerapps' : r.authorization}`);
  return { cloud, root, powerapps, held, close, signed };
}
const sdkOn = (httpClient, powerAppsServiceClient) => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('ma-root-conn-')), instanceUrl: ORG, httpClient, powerAppsServiceClient, languageCode: 1033 });
const BAP = `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT_ID}?api-version=2021-04-01`;

test('connectivity over the root: the org read goes through the gate (Dataverse credential, a named send); the BAP and runtime reads go through the compat client (the Power Apps credential) and are not in the attempts', async () => {
  const p = await platform();
  try {
    const session = p.root.connect('dataverse');
    const compat = p.root.connect('compat');
    const top = p.root.views((_clients, bind) => ({ client: bind(session, 'dataverse') }));
    // The compat client is frozen; the SDK is handed a spread copy of it (see the next test for the client itself).
    const rows = await sdkOn(top.client, { ...compat }).listConnections();
    assert.deepEqual(rows.map((r) => r.displayName), ['Contoso SQL']);
    assert.deepEqual(p.signed(), [
      'GET contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1) dataverse',
      `GET api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT_ID} powerapps`,
      'GET unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections powerapps',
    ]);
    const attempts = p.root.attempts();
    assert.equal(attempts.length, 1);
    assert.match(attempts[0].request, /^GET \/api\/data\/v9\.0\/RetrieveCurrentOrganization\(AccessType=@p1\)\?/);
    assert.notEqual(attempts[0].offer, null);
    assert.deepEqual(await p.root.end(), { status: 'ok', error: null, cleanup: [] });
  } finally {
    await p.close();
  }
});

test('connectivity over the root: the FROZEN compat client given to the SDK constructs, but its first read fails inside the SDK (the shim\'s Proxy breaks the frozen get invariant) and the BAP host is never asked', async () => {
  const p = await platform();
  try {
    const session = p.root.connect('dataverse');
    const compat = p.root.connect('compat');
    assert.equal(Object.isFrozen(compat), true);
    const top = p.root.views((_clients, bind) => ({ client: bind(session, 'dataverse') }));
    const sdk = sdkOn(top.client, compat);
    await assert.rejects(sdk.listConnections(), (e) => e.code === 'CONNECTION_ERROR' && /^Transport failure reaching https:\/\/api\.bap\.microsoft\.com\//.test(e.message)
      && e.cause instanceof TypeError && /^'get' on proxy: property 'get' is a read-only and non-configurable data property/.test(e.cause.message));
    assert.deepEqual(p.signed(), ['GET contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1) dataverse']);
    assert.equal((await p.root.end()).status, 'ok');
  } finally {
    await p.close();
  }
});

test('the compat client: a completed 200 drains to a clean end; a read still in flight is waited for by the end; GET only, Power Apps hosts only, and closed after the end — none of it in the attempts', async () => {
  const p = await platform();
  try {
    const compat = p.root.connect('compat');
    assert.equal((await compat.get(BAP)).status, 200);
    assert.equal(await settle(compat.post('https://api.powerapps.com/providers/Microsoft.PowerApps/connections')), C.METHOD_REFUSED);
    assert.equal(await settle(compat.get(`${ORG}/api/data/v9.2/WhoAmI`)), C.TARGET_REFUSED);
    p.powerapps.hold = true;
    const inFlight = compat.get(BAP);
    const ending = p.root.end();
    let ended = false;
    ending.then(() => { ended = true; });
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(ended, false, 'the end waits for the compat read it tracked');
    assert.equal(p.held.length, 1);
    p.held[0]();
    assert.equal((await inFlight).status, 200);
    assert.deepEqual(await ending, { status: 'ok', error: null, cleanup: [] });
    assert.equal(await settle(compat.get(BAP)), C.CLOSED);
    assert.equal(p.cloud.requests.length, 2);
    assert.equal(p.root.attempts().length, 0);
  } finally {
    await p.close();
  }
});
