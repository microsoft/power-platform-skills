'use strict'; // @test area=hosts layer=root kind=behaviour
// The engine's tokens and redaction belong to the engine INSTANCE and to the run, not to the process (engine/tokens.js,
// engine/redaction.js, host/node/engine-node-tokens.js). These runs go through the Node host and the REAL legacy HTTP client
// (host/sdk-http-client.js createAzHttpClient) with a fake transport, so the Authorization header each environment receives is what
// is asserted; the Azure CLI is a fake `exec`, its profile file a fake `readFile`, and the clock a number the test moves.
//
// The per-process rules these keep are pinned in auth-token-characterization.test.js.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { createNodeEngine } = require('../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
const { createAzTokenSource, legacyTokenGetter } = require('../../../../../plugins/model-apps/scripts/host/node/engine-node-tokens.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const auth = require('../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { DEFAULT_REFRESH_BEFORE_MS } = require('../../../../../plugins/model-apps/engine/tokens.js');
const { memoryVerifyEnvironment } = require('../../engine/tests/helpers/verify-environment.js');

const SAMPLE = require('../../../../../plugins/model-apps/samples/app-spec.project-tracker.json');
const CONTOSO = 'https://contoso.crm.dynamics.com';
const FABRIKAM = 'https://fabrikam.crm.dynamics.com';
const T0 = Date.UTC(2030, 0, 1);

const jwt = (label, expMs) => [
  Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ aud: 'synthetic', exp: Math.floor(expMs / 1000), test: label })).toString('base64url'),
  `synthetic-signature-${label}-not-a-credential`,
].join('.');

/** The Azure CLI as the host sees it: who is signed in (the profile file), the tokens `az` hands out, and the clock. */
function fakeAzure({ user = 'alice', tokens = [] } = {}) {
  const az = { user, clock: T0, tokens: [...tokens], spawns: [] };
  az.source = createAzTokenSource({
    env: { AZURE_CONFIG_DIR: path.join('fake', 'azure') },
    now: () => az.clock,
    readFile: () => {
      if (az.user === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return '\uFEFF' + JSON.stringify({ subscriptions: [{ isDefault: true, tenantId: 'tenant-1', user: { name: `${az.user}@contoso.com`, type: 'user' } }] });
    },
    exec: (cmd, args) => {
      az.spawns.push({ cmd, args, user: az.user });
      const next = az.tokens.shift();
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error('the fake az ran out of tokens');
      return `${next}\n`;
    },
  });
  return az;
}

/** A Dataverse that records the bearer of every request, answers 401 to a refused bearer, and can be held at a gate. */
function fakeDataverse() {
  const dv = { sent: [], refuse: new Set(), gate: null };
  dv.request = async ({ url, headers }) => {
    const bearer = headers.Authorization.replace(/^Bearer /, '');
    dv.sent.push({ url, bearer });
    if (dv.gate) await dv.gate;
    if (dv.refuse.has(bearer)) return { statusCode: 401, headers: {}, body: '{"error":{"message":"expired"}}' };
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' };
  };
  return dv;
}

/**
 * An engine on the Node host whose environment port reads through the real HTTP client with the run's tokens — the port the dispatcher
 * gets, with the fake transport in place of the network. `echo(token)` says what the read answers with (or throws), for the redaction
 * cases; by default it reads one URL and answers nothing. `reads` makes an operation read that many times, each with a client of its own.
 */
function engineFor(az, dv, { echo, reads = 1, secondEnv = null } = {}) {
  const environment = {
    readAppAccess: async (envUrl, spec, options) => {
      let token;
      for (let i = 0; i < reads; i += 1) {
        // `secondEnv`: the reads after the first go to another environment — a first request for a second resource, mid-operation.
        const url = i > 0 && secondEnv ? secondEnv : envUrl;
        const client = createAzHttpClient(url, { getToken: legacyTokenGetter(options.tokens), request: dv.request, sleep: async () => {} });
        await client.get(`${url}/api/data/v9.2/appmodules?$select=name`);
        // What happens on the machine between two reads of one operation (an `az login` in another window).
        if (i === 0 && typeof az.between === 'function') az.between();
        token = options.tokens.get(url);
      }
      if (echo) return echo(token);
      return null;
    },
  };
  // A verification over memory members that hand the run's token on: openClient reads it as the real client does, the page backend's
  // close leaves a file named by it (the run's one warning), and the report carries it back.
  let token;
  Object.assign(environment, memoryVerifyEnvironment({
    openClient: (env, auth) => { token = auth.tokens.get(env); return { env }; },
    openPageBackend: () => ({ dispose: async () => ({ left: [`verify saw ${token}`] }) }),
    verifySpec: async (spec, reader, { appDir }) => ({ ok: true, checks: [], missing: [], env: CONTOSO, echoed: token, appDir }),
  }));
  return createNodeEngine({ env: {}, defaults: true, tokens: az.source, environment });
}

const doc = (env) => ({ op: 'spec.render', input: { spec: SAMPLE, view: 'doc', envUrl: env } });

// Every run in this file must leave the process alone: an engine run that reached process.exit would end the whole batch.
let exits = 0;
const realExit = process.exit;
test.beforeEach(() => { process.exit = () => { exits += 1; throw new Error('process.exit reached from engine.run'); }; });
test.afterEach(() => { process.exit = realExit; assert.strictEqual(exits, 0); });

test('(b) a batch reads each token once, reads a fresh one before the old expires, and a 401 mid-operation is one refresh the operation survives', async () => {
  const az = fakeAzure({ tokens: [jwt('one', T0 + 3600e3), jwt('two', T0 + 7200e3), jwt('three', T0 + 7200e3)] });
  const dv = fakeDataverse();
  const engine = engineFor(az, dv);

  for (let i = 0; i < 3; i += 1) assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.strictEqual(az.spawns.length, 1, 'three operations, one environment, one identity: one read');
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), Array(3).fill(jwt('one', T0 + 3600e3)));

  // Inside the refresh margin of token one: the next operation reads token two and never sends token one again.
  az.clock = T0 + 3600e3 - DEFAULT_REFRESH_BEFORE_MS + 1;
  dv.sent.length = 0;
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.strictEqual(az.spawns.length, 2);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [jwt('two', T0 + 7200e3)]);

  // The service refuses token two (revoked, or expired early): the client asks for a fresh one once, the operation succeeds, and the
  // next operation reuses the replacement.
  dv.refuse.add(jwt('two', T0 + 7200e3));
  dv.sent.length = 0;
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.strictEqual(az.spawns.length, 3);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [jwt('two', T0 + 7200e3), jwt('three', T0 + 7200e3), jwt('three', T0 + 7200e3)]);
  // The per-process memo is not where any of this went: a CLI in the same process would read its own.
  assert.strictEqual(auth.peekAuthToken(CONTOSO), null);
});


test('(c) a change of signed-in account is seen by the next operation, never half-way through one; an unreadable profile means no reuse across operations', async () => {
  const az = fakeAzure({ tokens: [jwt('alice', T0 + 3600e3), jwt('bob', T0 + 3600e3), jwt('nobody-1', T0 + 3600e3), jwt('nobody-2', T0 + 3600e3)] });
  const dv = fakeDataverse();
  const engine = engineFor(az, dv, { reads: 2 });
  // Between the two reads of the first operation the account changes: that operation keeps the identity it started with.
  az.between = () => { az.user = 'bob'; az.between = null; };
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob'], 'one read per identity, the new one at the next operation');
  const alice = jwt('alice', T0 + 3600e3);
  const bob = jwt('bob', T0 + 3600e3);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [alice, alice, bob, bob]);

  // Back to the first account: its token is still good, and is what `az` would hand out again — no read.
  az.user = 'alice';
  dv.sent.length = 0;
  await engine.run(doc(CONTOSO));
  assert.strictEqual(az.spawns.length, 2);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [alice, alice]);

  // A profile that cannot be read names no one: each operation reads its own token (once, for all its reads), as a process would.
  az.user = null;
  dv.sent.length = 0;
  await engine.run(doc(CONTOSO));
  await engine.run(doc(CONTOSO));
  assert.deepStrictEqual(az.spawns.slice(2).map((s) => s.user), [null, null]);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [
    jwt('nobody-1', T0 + 3600e3), jwt('nobody-1', T0 + 3600e3), jwt('nobody-2', T0 + 3600e3), jwt('nobody-2', T0 + 3600e3),
  ]);
});

test('(c) a batch\'s live plans sign with their own run\'s tokens: a sign-in change between two plans reaches the second one', async () => {
  // The real wiring (the files port's openPlanHost, host/build-plan-ports.js); only the plan host behind it is replaced, by a stand-in
  // that reads one token the way the plan host's client does and answers a build with no phases. Before the plan carried the run's
  // tokens it read the process memo instead, which is keyed by resource alone, so the second plan would have signed as the first
  // plan's account.
  const build = require('../../../../../plugins/model-apps/scripts/host/build-plan-host.js');
  const real = build.planBuildHost;
  const seen = [];
  build.planBuildHost = {
    make: async ({ getToken }) => {
      seen.push(typeof getToken === 'function' ? await getToken(CONTOSO) : 'no run token');
      return { made: { cleanup() {} }, runBuild: async () => ({ ok: true }), settleOuter: ({ r, thrown }) => (thrown ? thrown.error : r) };
    },
  };
  try {
    const alice = jwt('alice', T0 + 3600e3);
    const bob = jwt('bob', T0 + 3600e3);
    const az = fakeAzure({ tokens: [alice, bob] });
    const engine = engineFor(az, fakeDataverse());
    const plan = { op: 'app.plan', input: { spec: SAMPLE, env: CONTOSO, workspaceDir: path.join('fake', 'workspace'), options: {} } };
    const first = await engine.run(plan);
    assert.strictEqual(first.ok, true, first.error && first.error.message);
    az.user = 'bob';
    const second = await engine.run(plan);
    assert.strictEqual(second.ok, true, second.error && second.error.message);
    assert.deepStrictEqual(seen, [alice, bob]);
    assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob']);

    // An offline plan reads nothing from the environment, so it does no credential work and is handed no token source.
    const offline = await engine.run({ op: 'app.plan', input: { ...plan.input, options: { livePlan: false } } });
    assert.strictEqual(offline.ok, true, offline.error && offline.error.message);
    assert.deepStrictEqual(seen.slice(2), ['no run token']);
    assert.strictEqual(az.spawns.length, 2);
  } finally {
    build.planBuildHost = real;
  }
});

test('(c) the account changes mid-operation and the service then refuses the token: the fresh token is the new account\'s, so it is neither sent nor kept, and the operation stops', async () => {
  const alice = jwt('alice', T0 + 3600e3);
  const bob = jwt('bob', T0 + 3600e3);
  const az = fakeAzure({ tokens: [alice, bob, jwt('bob-next', T0 + 3600e3), jwt('alice-next', T0 + 3600e3)] });
  const dv = fakeDataverse();
  const engine = engineFor(az, dv, { reads: 2 });
  // Between the two reads: another window signs in as bob, and the service stops accepting alice's token.
  az.between = () => { az.user = 'bob'; dv.refuse.add(alice); az.between = null; };

  const stopped = await engine.run(doc(CONTOSO));
  assert.strictEqual(stopped.ok, false);
  assert.deepStrictEqual(
    { code: stopped.error.code, retry: stopped.error.retry, outcome: stopped.error.outcome },
    { code: 'IDENTITY_CHANGED', retry: true, outcome: 'nothing' },
  );
  assert.match(stopped.error.message, /signed-in account changed/i);
  assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob'], 'the 401 asked the Azure CLI once, and it answered as bob');
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [alice, alice], 'bob\'s token was never sent for alice\'s operation');
  assert.ok(!JSON.stringify(stopped).includes(bob.split('.')[1]), 'nor handed back');

  // The next operation names bob, reads bob's own token (the one the stopped operation saw was kept under no one), and runs.
  dv.sent.length = 0;
  const next = await engine.run(doc(CONTOSO));
  assert.strictEqual(next.ok, true, JSON.stringify(next.error));
  assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob', 'bob']);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [jwt('bob-next', T0 + 3600e3), jwt('bob-next', T0 + 3600e3)]);

  // Back to alice: what her cache entry held was dropped before the refused refresh, and bob's token was never put in its place.
  az.user = 'alice';
  dv.sent.length = 0;
  assert.strictEqual((await engine.run(doc(CONTOSO))).ok, true);
  assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob', 'bob', 'alice']);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [jwt('alice-next', T0 + 3600e3), jwt('alice-next', T0 + 3600e3)]);
});

test('(c) the account changes mid-operation and the operation then asks for a token for a second environment: the new account\'s token is neither sent nor kept', async () => {
  const alice = jwt('alice', T0 + 3600e3);
  const az = fakeAzure({ tokens: [alice, jwt('bob', T0 + 3600e3), jwt('bob-fabrikam', T0 + 3600e3)] });
  const dv = fakeDataverse();
  const engine = engineFor(az, dv, { reads: 2, secondEnv: FABRIKAM });
  az.between = () => { az.user = 'bob'; az.between = null; };

  const stopped = await engine.run(doc(CONTOSO));
  assert.strictEqual(stopped.ok, false);
  assert.strictEqual(stopped.error.code, 'IDENTITY_CHANGED');
  assert.deepStrictEqual(az.spawns.map((s) => [s.user, s.args[3]]), [['alice', CONTOSO], ['bob', FABRIKAM]]);
  assert.deepStrictEqual(dv.sent.map((s) => [s.url.startsWith(CONTOSO) ? CONTOSO : s.url, s.bearer]), [[CONTOSO, alice]], 'nothing reached the second environment');

  // The next operation runs as bob on the second environment and reads its own token: the one the stopped operation saw was not kept.
  dv.sent.length = 0;
  const next = await engine.run(doc(FABRIKAM));
  assert.strictEqual(next.ok, true, JSON.stringify(next.error));
  assert.deepStrictEqual(az.spawns.map((s) => s.user), ['alice', 'bob', 'bob']);
  assert.deepStrictEqual(dv.sent.map((s) => s.bearer), [jwt('bob-fabrikam', T0 + 3600e3), jwt('bob-fabrikam', T0 + 3600e3)]);
});

// Wait until `ready()` holds, letting other promises run (the interleaving below is driven by the fake transport's gate).
async function until(ready) {
  for (let i = 0; i < 200 && !ready(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(ready(), 'the interleaving never reached the point it waits for');
}

test('(d) two engines for two environments and identities, back to back and interleaved: neither ever sends the other\'s token', async () => {
  const tokA = jwt('alice-contoso', T0 + 3600e3);
  const tokB = jwt('bob-fabrikam', T0 + 3600e3);
  const azA = fakeAzure({ user: 'alice', tokens: [tokA] });
  const azB = fakeAzure({ user: 'bob', tokens: [tokB] });
  const dvA = fakeDataverse();
  const dvB = fakeDataverse();
  const a = engineFor(azA, dvA);
  const b = engineFor(azB, dvB);

  assert.strictEqual((await a.run(doc(CONTOSO))).ok, true);
  assert.strictEqual((await b.run(doc(FABRIKAM))).ok, true);

  // A is held with its request in flight; B runs start to finish inside it; then A is let go. And the other way round.
  for (const [held, heldEngine, heldEnv, other, otherEnv] of [[dvA, a, CONTOSO, b, FABRIKAM], [dvB, b, FABRIKAM, a, CONTOSO]]) {
    let release;
    held.gate = new Promise((resolve) => { release = resolve; });
    const before = held.sent.length;
    const pending = heldEngine.run(doc(heldEnv));
    await until(() => held.sent.length > before);
    assert.strictEqual((await other.run(doc(otherEnv))).ok, true);
    held.gate = null;
    release();
    assert.strictEqual((await pending).ok, true);
  }

  assert.deepStrictEqual([...new Set(dvA.sent.map((s) => s.bearer))], [tokA]);
  assert.deepStrictEqual([...new Set(dvB.sent.map((s) => s.bearer))], [tokB]);
  assert.ok(dvA.sent.every((s) => s.url.startsWith(CONTOSO)) && dvB.sent.every((s) => s.url.startsWith(FABRIKAM)));
  assert.strictEqual(azA.spawns.length, 1);
  assert.strictEqual(azB.spawns.length, 1);
});

test('(d) a failed token read of one engine does not fail the other, is not kept as an answer, and never reaches the per-process record', async () => {
  const timeout = Object.assign(new Error('spawnSync az ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const azA = fakeAzure({ user: 'alice', tokens: [timeout, jwt('alice-later', T0 + 3600e3)] });
  const azB = fakeAzure({ user: 'bob', tokens: [jwt('bob', T0 + 3600e3)] });
  const dvA = fakeDataverse();
  const dvB = fakeDataverse();
  const a = engineFor(azA, dvA);
  const b = engineFor(azB, dvB);

  const [failed, other] = await Promise.all([a.run(doc(CONTOSO)), b.run(doc(FABRIKAM))]);
  assert.strictEqual(failed.ok, false);
  // Worded as the per-process path words a slow Azure CLI (auth-token-characterization.test.js holds the two texts equal).
  assert.match(failed.error.message, /^Could not get an Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com: /);
  assert.strictEqual(other.ok, true);
  assert.strictEqual(auth.tokenFailureKind(CONTOSO), null);
  assert.strictEqual(auth.tokenFailureKind(FABRIKAM), null);
  // The next operation of A reads again — a failure is never an answer.
  assert.strictEqual((await a.run(doc(CONTOSO))).ok, true);
  assert.strictEqual(azA.spawns.length, 2);
  assert.deepStrictEqual(dvA.sent.map((s) => s.bearer), [jwt('alice-later', T0 + 3600e3)]);
});

test('(d) a token one run obtained is scrubbed from that run\'s envelope — result, warnings, error — and from no other run\'s', async () => {
  const tokA = jwt('alice-contoso', T0 + 3600e3);
  const tokB = jwt('bob-fabrikam', T0 + 3600e3);
  // The parts of a token that are its own: the header of every one of these synthetic tokens is the same, and is no secret.
  const ownParts = (token) => token.split('.').slice(1);
  const azA = fakeAzure({ user: 'alice', tokens: [tokA] });
  const azB = fakeAzure({ user: 'bob', tokens: [tokB] });
  // Each environment answers with text that quotes a token — a service echoing what it was sent, or an error that carries it.
  const a = engineFor(azA, fakeDataverse(), { echo: (token) => { throw new Error(`the service said: ${token}`); } });
  const b = engineFor(azB, fakeDataverse(), { echo: () => { throw new Error(`the service said: ${tokA} and ${tokB}`); } });

  const fromA = await a.run(doc(CONTOSO));
  const fromB = await b.run(doc(FABRIKAM));
  assert.strictEqual(fromA.ok, false);
  assert.strictEqual(fromB.ok, false);
  for (const part of ownParts(tokA)) assert.ok(!fromA.error.message.includes(part), 'A\'s own token is scrubbed from A\'s error');
  for (const part of ownParts(tokB)) assert.ok(!fromB.error.message.includes(part), 'B\'s own token is scrubbed from B\'s error');
  // B never obtained A's token, so B's scope does not hold it: B's answer is not scrubbed of it (nor does it learn it is a secret).
  for (const part of ownParts(tokA)) assert.ok(fromB.error.message.includes(part), 'A\'s token is not in B\'s registry');

  // Warnings and results, through app.verify: A's warning and result are scrubbed of A's token, as they are given to onWarning too.
  const heard = [];
  const verify = await a.run(
    { op: 'app.verify', input: { spec: SAMPLE, env: CONTOSO, specPath: path.join('fake', 'app-spec.json'), workspaceDir: path.join('fake', '.maker-workspace') } },
    { onWarning: (message) => heard.push(message) },
  );
  assert.strictEqual(verify.ok, true, JSON.stringify(verify.error));
  const seen = JSON.stringify([verify.result, verify.warnings, heard]);
  for (const part of ownParts(tokA)) assert.ok(!seen.includes(part));
  assert.strictEqual(verify.result.report.env, CONTOSO);
  assert.strictEqual(heard.length, 1, 'the run\'s warning reached onWarning');
  assert.strictEqual(azA.spawns.length, 1, 'the verify reused the token the doc run read');
});

test('(d) ONE engine serving two callers, interleaved on one environment: no token, failure record or redaction secret crosses', async () => {
  const tok = { alice: jwt('alice-contoso', T0 + 3600e3), bob: jwt('bob-contoso', T0 + 3600e3) };
  const ownParts = (token) => token.split('.').slice(1);
  // A host serving several callers through one engine. It names the caller whose request starts a run — engine.run snapshots that
  // before it first yields, so the host may name the next caller as soon as the call returns — and acquires each token with the
  // credential of the identity the engine asks for, which is what lets a refresh late in a run stay that run's caller's.
  const host = { caller: null, clock: T0, reads: [], plan: { 'caller-alice': [tok.alice], 'caller-bob': [{ token: null, failure: 'timeout' }, tok.bob] } };
  const tokens = {
    identity: () => host.caller,
    now: () => host.clock,
    read: ({ resource, identity }) => {
      host.reads.push([identity, resource]);
      const next = (host.plan[identity] || []).shift();
      return typeof next === 'string' ? { token: next, expiresOn: T0 + 3600e3, identity } : (next || { token: null, failure: 'failed' });
    },
  };
  const held = { alice: null };
  const sent = [];
  const request = async ({ headers }) => {
    const bearer = headers.Authorization.replace(/^Bearer /, '');
    sent.push(bearer);
    if (bearer === tok.alice && held.alice) await held.alice;
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' };
  };
  // Each run reads twice, then the service answers with text that quotes both callers' tokens.
  const environment = {
    readAppAccess: async (envUrl, spec, options) => {
      for (let i = 0; i < 2; i += 1) {
        const client = createAzHttpClient(envUrl, { getToken: legacyTokenGetter(options.tokens), request, sleep: async () => {} });
        await client.get(`${envUrl}/api/data/v9.2/appmodules?$select=name`);
      }
      throw new Error(`the service said: ${tok.alice} and ${tok.bob}`);
    },
  };
  const engine = createNodeEngine({ env: {}, defaults: true, tokens, environment });
  const start = (caller) => {
    host.caller = caller;
    const run = engine.run(doc(CONTOSO));
    host.caller = 'caller-nobody-asked-for';
    return run;
  };

  // Alice's first request is held in flight; bob's two runs go start to finish inside it (the first fails to get a token); then alice
  // is let go and reads again — through the same engine, on the same environment.
  let release;
  held.alice = new Promise((resolve) => { release = resolve; });
  const pendingAlice = start('caller-alice');
  await until(() => sent.length === 1);
  const bobFailed = await start('caller-bob');
  const bob = await start('caller-bob');
  held.alice = null;
  release();
  const alice = await pendingAlice;

  assert.match(bobFailed.error.message, /^Could not get an Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com: /);
  assert.deepStrictEqual(sent, [tok.alice, tok.bob, tok.bob, tok.alice], 'each run sent only its own caller\'s token');
  assert.deepStrictEqual(host.reads, [['caller-alice', CONTOSO], ['caller-bob', CONTOSO], ['caller-bob', CONTOSO]]);
  // Each run's error is scrubbed of its own caller's token, and of no other: neither scope learned the other caller's secret.
  for (const part of ownParts(tok.alice)) assert.ok(!alice.error.message.includes(part) && bob.error.message.includes(part));
  for (const part of ownParts(tok.bob)) assert.ok(!bob.error.message.includes(part) && alice.error.message.includes(part));

  // Failure records: bob's slow Azure CLI is not how alice's own failure is worded, and neither is kept as an answer.
  host.clock = T0 + 3600e3;
  host.plan['caller-bob'].push({ token: null, failure: 'timeout' }, jwt('bob-later', T0 + 7200e3));
  host.plan['caller-alice'].push({ token: null, failure: 'failed' });
  assert.match((await start('caller-bob')).error.message, /^Could not get an Azure CLI token/);
  const aliceFailed = await start('caller-alice');
  assert.match(aliceFailed.error.message, /^Failed to get Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com/);
  await start('caller-bob');
  assert.strictEqual(sent.at(-1), jwt('bob-later', T0 + 7200e3));
  assert.ok(!host.reads.some(([identity]) => identity === 'caller-nobody-asked-for'), 'a token is only ever read for the caller whose run asks');
});

test('(e) engine.run cannot reach the process: engine/ names no process exit, crash handler or output guard', () => {
  const fs = require('node:fs');
  const { TESTS_ROOT, specifierPath } = require('./helpers/plugin-root.js');
  // engine/ is the product's engine and, as before the tests left the plugin folder, its tests (the suite's engine/tests): both
  // are read, and each must contribute files, so neither root can drop out of the scan unnoticed.
  const dir = path.resolve(PLUGIN_ROOT, 'engine');
  const testsDir = path.resolve(TESTS_ROOT, 'engine', 'tests');
  const files = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(dir);
  const fromProduct = files.length;
  walk(testsDir);
  assert.ok(fromProduct > 5, 'the product engine/ is scanned');
  assert.ok(files.length - fromProduct > 5, 'the suite\'s engine/tests is scanned');
  const inside = (target) => [dir, testsDir].some((root) => target.startsWith(root + path.sep));
  for (const file of files) {
    // Code only: the comments of engine/ name these modules to say what the engine does instead of them.
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    assert.doesNotMatch(text, /\bemitResult\b|\bexit\s*\(|uncaughtException|installOutputGuard|guardFatalErrors|dataverse-auth/, file);
    // The redaction RULE lives in the engine (engine/contract/output-redaction.js: how a text is read for a token, with no
    // process in it), so the name alone is no longer a reach. What must stay out is the Node output guard, scripts/lib/
    // output-redaction.js: no code names it, and every require naming output-redaction must land inside engine/ (a test reaches
    // it through the '#model-apps/*' alias, which is resolved to the product file it names).
    assert.doesNotMatch(text, /lib[/\\]+output-redaction/, file);
    for (const [, spec] of text.matchAll(/require\(\s*['"`]([^'"`]*output-redaction[^'"`]*)['"`]\s*\)/g)) {
      const target = specifierPath(file, spec);
      assert.ok((spec.startsWith('.') || spec.startsWith('#model-apps/')) && inside(target), `${file} requires ${spec}, outside engine/`);
    }
  }
});
test('an inline author on the Node host does no credential work: the Azure CLI profile is not read and the CLI is not run', async () => {
  const counted = { readFile: 0, exec: 0 };
  const source = createAzTokenSource({
    env: { AZURE_CONFIG_DIR: path.join('fake', 'azure') },
    now: () => T0,
    readFile: () => { counted.readFile += 1; throw new Error('the profile file was read'); },
    exec: () => { counted.exec += 1; throw new Error('the Azure CLI was run'); },
  });
  const engine = createNodeEngine({ env: {}, defaults: true, tokens: source });
  for (const request of [
    { op: 'spec.validate', input: { spec: SAMPLE } },
    { op: 'spec.lint', input: { spec: SAMPLE } },
    { op: 'spec.render', input: { spec: SAMPLE, view: 'app' } },
    { op: 'spec.render', input: { spec: SAMPLE, view: 'form' } },
    { op: 'spec.render', input: { spec: SAMPLE, view: 'doc' } },
  ]) {
    const envelope = await engine.run(request);
    assert.strictEqual(envelope.ok, true, `${request.op} ${request.input.view || ''}: ${envelope.error && envelope.error.message}`);
  }
  assert.deepStrictEqual(counted, { readFile: 0, exec: 0 });
});

test('the dispatcher\'s own `az` token read is a TREE call: a timeout ends the Azure CLI\'s whole process tree, as the command line\'s read does', () => {
  // On Windows `az` is a batch shim run under cmd.exe: a plain timeout ends only that wrapper and leaves the CLI's Python process
  // running past the batch's operation. host/dataverse-auth.js readAzToken passes `{ tree: true }` for that reason.
  const calls = [];
  const source = createAzTokenSource({
    env: { AZURE_CONFIG_DIR: path.join('fake', 'azure') },
    now: () => T0,
    readFile: () => JSON.stringify({ subscriptions: [{ isDefault: true, tenantId: 'tenant-1', user: { name: 'alice@contoso.com', type: 'user' } }] }),
    exec: (cmd, args, options, runner) => { calls.push({ cmd, options, runner }); return `${jwt('tree', T0 + 3600e3)}\n`; },
  });
  assert.strictEqual(source.read({ resource: CONTOSO }).token, jwt('tree', T0 + 3600e3));
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].cmd, 'az');
  assert.deepStrictEqual(calls[0].runner, { tree: true });
  assert.ok(calls[0].options.timeout > 0, 'the read keeps its timeout');
});