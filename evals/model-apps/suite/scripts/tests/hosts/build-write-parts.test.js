'use strict'; // @test area=hosts layer=unit kind=behaviour
// The production `writeRoot` part (scripts/host/build-write-parts.js): the parts of one invocation's build write root, made for
// a socket a test injects in place of the network and composed by the root's own constructor (engine/gates/write-root.js
// createBuildWriteRoot), so what is counted is what reached a loopback TLS server answering for https://contoso.crm.dynamics.com.
// Pinned here: the parts read no token and touch no disk when made; a send is signed with the Dataverse credential only when it
// goes; each physical attempt has its evidence record; the end closes the root; and each invocation's parts are its own.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const MFC = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const MCT = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const MCB = require('../../../../../../plugins/model-apps/scripts/host/managed-create-batch.js');
const { apiPath } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
const { SIGN_IN, writeRootOver } = require('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js');
const { loopbackAgent } = require('../helpers/write-root-probe.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-write-parts';
const ROLES = Object.freeze({ commandState: false, translationExport: false, connectivity: false });
const outcome = (p) => Promise.resolve(p).then(() => 'ok', (e) => (e && e.code) || (e && e.message) || String(e));

// A loopback TLS server answering `answer(request, n)` for the org, and the injected socket that reaches it.
async function org(answer) {
  const certificate = makeTestCertificate();
  const seen = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', () => {
      const n = seen.push({ method: req.method, url: req.url, host: req.headers.host, auth: req.headers.authorization || null });
      const a = answer(seen[n - 1], n);
      const body = Buffer.from(JSON.stringify(a.body || {}));
      res.writeHead(a.status, { 'Content-Type': 'application/json', 'Content-Length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const agent = loopbackAgent(server.address().port, certificate);
  const close = () => new Promise((resolve) => { agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  return { seen, agent, close };
}

// The Dataverse token reads, watched where build-write-parts.js asks for them (through the module, at each call).
function watchTokens(t) {
  const calls = [];
  const original = auth.getAuthToken;
  auth.getAuthToken = (origin, options) => { calls.push({ origin, fresh: Boolean(options && options.fresh) }); return TOKEN; };
  t.after(() => { auth.getAuthToken = original; });
  return calls;
}

// A token (not a credential) issued to the user `oid` of one tenant, in the shape an Azure CLI token has.
const tokenOf = (oid, n) => [{ alg: 'none', typ: 'JWT' }, { aud: ORG, tid: '99999999-0000-4000-8000-000000000001', oid, n }].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).concat('synthetic').join('.');
const accounts = () => require('../../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js').ACCOUNTS;
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000001';
const BOB = 'bbbbbbbb-0000-4000-8000-000000000002';

// Every request a build sends is one account's. The answer to a 401 is a fresh token from the Azure CLI, which may have been signed in
// as someone else meanwhile: that token is not sent.
for (const [who, oid, sends, ends] of [
  ['the same account', ALICE, [1, 2], /^ok$/],
  ['another account', BOB, [1], /^The signed-in account changed while this operation was running/],
]) {
  test(`a refused token renewed as ${who}`, async (t) => {
    const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
    const env = `https://contoso-renewed${sends.length}.crm.dynamics.com`;
    t.mock.method(auth, 'getAuthToken', (origin, options) => (options && options.fresh ? tokenOf(oid, 2) : tokenOf(ALICE, 1)));
    const parts = writeRootOver({ agents: { https: https.globalAgent } })(inputOf({ env }));
    const sent = [];
    const client = createAzHttpClient(env, { getToken: parts.sources.dataverse.getToken, sleep: async () => {}, request: async (req) => {
      sent.push(req.headers.Authorization.split('.')[1]);
      return sent.length === 1 ? { statusCode: 401, headers: {}, body: '{}' } : { statusCode: 200, headers: {}, body: '{"value":[]}' };
    } });
    const said = await outcome(client.get(`${env}/api/data/v9.2/accounts`));
    assert.match(said, ends);
    assert.doesNotMatch(said, /aaaaaaaa|bbbbbbbb|99999999/, 'no claim of a token is said');
    assert.deepEqual(sent, sends.map((n) => tokenOf(ALICE, n).split('.')[1]));
  });
}

test('two runs of one process for one environment: each is held to the account it signed in as, whatever the other reads', (t) => {
  const { applyPortsOver } = require('../../../../../../plugins/model-apps/scripts/host/build-apply-ports.js');
  const applyTransport = applyPortsOver(() => ({ transport: () => ({}), signIn: () => SIGN_IN }), () => {}, () => {}).environment.transport;
  const env = 'https://contoso-before.crm.dynamics.com';
  let now = tokenOf(ALICE, 1);
  t.mock.method(auth, 'getAuthToken', () => now);
  const first = applyTransport(env);
  const rootOf = (transport) => writeRootOver({ agents: { https: https.globalAgent } })(inputOf({ env, getToken: transport.getToken })).sources.dataverse;
  assert.equal(first.getToken(env), tokenOf(ALICE, 1), 'its sign-in check');
  now = tokenOf(BOB, 1);
  const second = applyTransport(env);
  assert.equal(second.getToken(env), now);
  assert.equal(rootOf(second).getToken(env), now, 'the second run writes as the account it signed in as');
  assert.throws(() => rootOf(first).getToken(env), /signed-in account changed/, 'the first run writes nothing as that account');
  now = tokenOf(ALICE, 1);
  assert.throws(() => first.getToken(env), /signed-in account changed/, 'nor goes on once it has seen the change');
  assert.deepEqual([first.accountChanged() !== null, second.accountChanged()], [true, null]);
});

// A renewed token need not carry every id the first one did: only an id both have can tell two accounts apart.
test('a renewed token with fewer ids is held to the ids both have', () => {
  const { heldToOneAccount } = require('../../../../../../plugins/model-apps/scripts/host/build-apply-ports.js');
  const issued = (claims) => ['{}', JSON.stringify(claims)].map((p) => Buffer.from(p).toString('base64url')).concat('synthetic').join('.');
  const [tid, whole] = ['t1', issued({ tid: 't1', oid: ALICE, sub: 's1' })];
  for (const [then, ends] of [
    [[{ tid, sub: 's1' }], true],
    [[{ tid, sub: 's1' }, { tid, oid: ALICE }], true],
    [[{ tid, oid: ALICE, sub: 'of another client' }], true],
    [[{ tid, sub: 's2' }], false],
    [[{ tid, sub: 's1' }, { tid, oid: BOB }], false],
    [[{ tid: 't2', sub: 's1' }], false],
  ]) {
    const queue = [whole, ...then.map(issued)];
    const run = heldToOneAccount({ read: () => queue.shift(), accounts });
    const reads = () => { while (queue.length) run.getToken(ORG, { fresh: true }); };
    if (ends) assert.doesNotThrow(reads, JSON.stringify(then)); else assert.throws(reads, /signed-in account changed/, JSON.stringify(then));
  }
});

test('a renewed token that names no account is accepted, as it always was', (t) => {
  const env = 'https://contoso-unnamed.crm.dynamics.com';
  t.mock.method(auth, 'getAuthToken', (origin, options) => (options && options.fresh ? TOKEN : tokenOf(ALICE, 1)));
  const { getToken } = writeRootOver({ agents: { https: https.globalAgent } })(inputOf({ env })).sources.dataverse;
  assert.equal(getToken(env), tokenOf(ALICE, 1));
  assert.equal(getToken(env, { fresh: true }), TOKEN);
});

const inputOf = (over = {}) => ({ env: ORG, throttle: makeThrottleBudget(), roles: ROLES, workspaceDir: makeTempDir('ma-build-write-parts-'), ...over });

test('the production write root on an injected local socket acquires, sends with the dataverse audience, records one evidence record per attempt and cleans up', async (t) => {
  // The first GET is refused 401 once, so one logical send makes two physical attempts (the re-send after a fresh token).
  const server = await org((s, n) => (n === 1 ? { status: 401, body: { error: { code: '0x80040220', message: 'expired' } } } : { status: 200, body: { value: [] } }));
  try {
    const tokens = watchTokens(t);
    const input = inputOf();
    const parts = writeRootOver({ agents: { https: server.agent } })(input);
    assert.deepEqual(Reflect.ownKeys(parts), ['transport', 'evidence', 'sources', 'barrier', 'dispatch', 'managedCreate']);
    assert.deepEqual(Reflect.ownKeys(parts.sources), ['dataverse'], 'no Power Apps source without the compat role');
    assert.equal(parts.sources.dataverse.audience, 'dataverse');
    assert.equal(parts.transport.throttle, input.throttle, 'the input\'s shared throttle budget');
    const b = createBuildWriteRoot(parts);
    b.workflow.mode('off');
    b.root.connect('dataverse');
    const top = b.root.views();
    assert.deepEqual(tokens, [], 'no token is read before the first send');
    assert.deepEqual(fs.readdirSync(input.workspaceDir), [], 'nothing is opened in the workspace');

    const answered = await top.dataverse.get(`${ORG}/api/data/v9.2/accounts`);
    assert.equal(answered.status, 200);
    assert.deepEqual(tokens, [{ origin: ORG, fresh: false }, { origin: ORG, fresh: true }], 'the Dataverse credential, re-read once after the 401');
    assert.deepEqual(server.seen.map((s) => [s.method, s.url, s.host, s.auth]), [
      ['GET', '/api/data/v9.2/accounts', 'contoso.crm.dynamics.com', `Bearer ${TOKEN}`],
      ['GET', '/api/data/v9.2/accounts', 'contoso.crm.dynamics.com', `Bearer ${TOKEN}`],
    ]);
    await top.dataverse.get(`${ORG}/api/data/v9.2/contacts`);
    const attempts = parts.evidence.attempts();
    assert.deepEqual(attempts.map((a) => [a.attempt, a.request, a.accepted, a.delivery]), [
      [1, 'GET /api/data/v9.2/accounts', true, 'flushed'],
      [2, 'GET /api/data/v9.2/accounts', true, 'flushed'],
      [3, 'GET /api/data/v9.2/contacts', true, 'flushed'],
    ]);
    assert.ok(attempts[0].offer !== null && attempts[0].offer === attempts[1].offer, 'both attempts of one send carry its one logical send');
    assert.ok(attempts[2].offer !== null && attempts[2].offer !== attempts[0].offer, 'another send is another logical send');

    await b.root.end();
    assert.equal(await outcome(top.dataverse.get(`${ORG}/api/data/v9.2/accounts`)), 'gate-scope-refused', 'the ended root\'s views are revoked: nothing is sent');
    assert.equal(server.seen.length, 3);
    assert.equal(parts.evidence.attempts().length, 3);
    assert.deepEqual(fs.readdirSync(input.workspaceDir), [], 'nothing is left in the workspace');
  } finally {
    await server.close();
  }
});

test('each invocation\'s write parts are its own, carry the production kits and reserve the Power Apps source only for the compat role', async (t) => {
  const server = await org(() => ({ status: 200 }));
  try {
    const tokens = watchTokens(t);
    const writeRoot = writeRootOver({ agents: { https: server.agent } });
    const [one, two] = [writeRoot(inputOf()), writeRoot(inputOf({ roles: { ...ROLES, connectivity: true } }))];
    for (const key of ['transport', 'evidence', 'sources', 'barrier']) assert.notEqual(one[key], two[key], `a fresh ${key} per invocation`);
    assert.notEqual(one.transport.http, two.transport.http);
    assert.ok(one.evidence.covers(one.transport.http) && !one.evidence.covers(two.transport.http), 'each evidence covers its own port only');
    assert.deepEqual(Reflect.ownKeys(one.transport).sort(), ['cancel', 'clock', 'dataverseOrigin', 'deadlineMs', 'effectGates', 'entropy', 'http', 'makeError', 'maxResponseBytes', 'reading', 'target', 'throttle', 'tokenFailure', 'url']);
    assert.equal(one.transport.effectGates, two.transport.effectGates, 'the process\'s one workflow-effect kit, not one per invocation');
    assert.deepEqual(Reflect.ownKeys(two.sources), ['dataverse', 'powerapps']);
    assert.equal(two.sources.powerapps.audience, 'powerapps');
    assert.equal(typeof two.sources.powerapps.get, 'function');
    assert.equal(typeof one.barrier.withheld, 'function', 'a publication barrier');
    assert.deepEqual(Object.keys(one.dispatch).sort(), ['createAnswered', 'notStartedAnswer']);
    const expected = {
      apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
      constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
      notStartedAnswer: MFC.notStartedAnswer, dataverseErrorCode: MFC.dataverseErrorCode,
    };
    assert.deepEqual(Object.keys(one.managedCreate).sort(), Object.keys(expected).sort());
    for (const [key, value] of Object.entries(expected)) assert.equal(one.managedCreate[key], value, `managedCreate.${key} is the ambient transport's own`);
    assert.deepEqual(tokens, [], 'no token is read for either');
    assert.equal(server.seen.length, 0);
  } finally {
    await server.close();
  }
});

test('the write parts refuse a host with no socket of its own and an org that is not a Dataverse origin, reading no token', async (t) => {
  const tokens = watchTokens(t);
  assert.throws(() => writeRootOver({ agents: {} })(inputOf()), { name: 'TypeError', message: /socket handed to it/ });
  assert.throws(() => writeRootOver({ agents: { https: new https.Agent() } })(inputOf({ env: 'https://contoso.example.com' })), /Invalid Dataverse org URL/);
  assert.deepEqual(tokens, []);
});

test('the write parts load no teardown root, test kit or ambient build host', () => {
  // A fresh process, so what is loaded is what build-write-parts.js itself requires.
  const probe = `require(${JSON.stringify(require.resolve('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js'))});`
    + 'process.stdout.write(JSON.stringify(Object.keys(require.cache)));';
  const run = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const loaded = JSON.parse(run.stdout).map((file) => path.relative(path.resolve(PLUGIN_ROOT), file).split(path.sep).join('/'));
  const refused = loaded.filter((file) => /^(scripts|engine)\/tests\/|\/teardown-(apply|root)\.js$/.test(file));
  assert.deepEqual(refused, []);
});
