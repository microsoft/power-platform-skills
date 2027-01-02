'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The plan host's own refusals (host/build-plan-host.js), driven through `planBuildHost.make` as the build command calls it
// (build-model-app.js runBuildCommand: the invocation's real engine entry pair, engine/build/entry-pair.js), over an in-memory socket
// (helpers/in-memory-https.js) handed in place of the process socket. What is replaced is only what a maker's machine supplies — the
// socket and the token — and the two readers of the workspace (host/build-root-bases.js makeBuildBases, host/workspace-binding.js
// probeWorkspaceBindingNote), which here hand back the session's client instead of making SDKs over it. The send policy, the session,
// the create port and the seal are the host's own. Each case counts what reached the socket: a refusal must leave it at nothing.
//   (a) the session admits a bodyless GET and nothing else: every write method of the client, and any other method or a GET with a
//       body handed to the session's policy, is refused PLAN_READ_ONLY and never sent;
//   (b) the lease's create port refuses: a body that asks it to create rejects PLAN_READ_ONLY;
//   (c) after `cleanup()` the session is closed: the lease is no longer ready and a send is not carried;
//   (d) an environment that is not a Dataverse origin is refused before a session is opened;
//   (e) a failure making the SDKs or probing the folder closes the session it opened.
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { inMemoryHttps } = require('../helpers/in-memory-https.js');

const ENV = 'https://contoso.crm.dynamics.com';
const READ = `${ENV}/api/data/v9.2/WhoAmI`;

// Patched before the host is loaded: it takes these by destructuring at load.
const nodeTransport = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const bases = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const binding = require('../../../../../../plugins/model-apps/scripts/host/workspace-binding.js');
const runTransport = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { createEngineEntry } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');

const wire = [];
const bearers = [];
const sessions = [];
const stage = { bases: null, probe: null };
let socket;
const originals = {
  processSocket: nodeTransport.processSocket, makeBuildBases: bases.makeBuildBases, probe: binding.probeWorkspaceBindingNote,
  createRunTransport: runTransport.createRunTransport, getAuthToken: auth.getAuthToken,
};

before(() => {
  socket = inMemoryHttps(async (req) => {
    wire.push(`${req.method} ${req.url}`);
    bearers.push(Object.entries(req.headers).filter(([name]) => name.toLowerCase() === 'authorization').map(([, value]) => value)[0]);
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"UserId":"00000000-0000-0000-0000-000000000001"}' };
  });
  nodeTransport.processSocket = () => Object.freeze({ agents: Object.freeze({ https: socket.agent }) });
  auth.getAuthToken = () => 'plan-host-test-token';
  // Each session the host opens, with the policy and the session it was handed: (a) asks that very policy about what the client has
  // no method to send (a HEAD, a GET with a body); (e) reads whether the session was closed.
  runTransport.createRunTransport = (options) => {
    const transport = originals.createRunTransport(options);
    return {
      ...transport,
      openSession: (opts, ...rest) => {
        const session = transport.openSession(opts, ...rest);
        sessions.push({ admitSend: opts.admitSend, session });
        return session;
      },
    };
  };
  bases.makeBuildBases = async (input, client) => {
    if (stage.bases) throw stage.bases;
    return Object.freeze({ sdk: { client }, provisionSdk: { client }, release: () => {} });
  };
  binding.probeWorkspaceBindingNote = async () => { if (stage.probe) throw stage.probe; return null; };
});

after(() => {
  nodeTransport.processSocket = originals.processSocket;
  bases.makeBuildBases = originals.makeBuildBases;
  binding.probeWorkspaceBindingNote = originals.probe;
  runTransport.createRunTransport = originals.createRunTransport;
  auth.getAuthToken = originals.getAuthToken;
  socket.close();
});

beforeEach(() => { wire.length = 0; bearers.length = 0; sessions.length = 0; stage.bases = null; stage.probe = null; });

const { planBuildHost, PLAN_READ_ONLY } = require('../../../../../../plugins/model-apps/scripts/host/build-plan-host.js');

// As build-model-app.js runBuildCommand makes the plan host: its own engine entry pair, its own throttle budget.
async function makePlan(overrides = {}) {
  const entry = createEngineEntry();
  return planBuildHost.make({
    route: 'plan', env: ENV, spec: { commandStates: [{}] }, workspaceDir: SORTED_TESTS_DIR, throttle: makeThrottleBudget({ warn: () => {} }),
    previewPush: false, seal: entry.seal, run: entry.run, ...overrides,
  });
}

// The session's client, as the host hands it to the command-state reads (`made.commandStateClient`, a spec with command states).
const clientOf = (built) => built.made.commandStateClient;

describe('the plan host sends reads only (a)', () => {
  test('a bodyless GET is carried: the control the refusals below are measured against', async () => {
    const built = await makePlan();
    try {
      await clientOf(built).get(READ);
      assert.deepEqual(wire, [`GET ${READ}`]);
    } finally { built.made.cleanup(); }
  });

  const writes = {
    POST: (c) => c.post(`${ENV}/api/data/v9.2/accounts`, { name: 'x' }),
    '$batch (postRaw)': (c) => c.postRaw(`${ENV}/api/data/v9.2/$batch`, '--b\r\n--b--\r\n', { headers: { 'Content-Type': 'multipart/mixed;boundary=b' } }),
    PATCH: (c) => c.patch(`${ENV}/api/data/v9.2/accounts(00000000-0000-0000-0000-000000000001)`, { name: 'x' }),
    patchRaw: (c) => c.patchRaw(`${ENV}/api/data/v9.2/annotations(00000000-0000-0000-0000-000000000001)/documentbody`, Buffer.from('x')),
    PUT: (c) => c.put(`${ENV}/api/data/v9.2/accounts(00000000-0000-0000-0000-000000000001)/name`, { value: 'x' }),
    DELETE: (c) => c.delete(`${ENV}/api/data/v9.2/accounts(00000000-0000-0000-0000-000000000001)`),
  };
  for (const [name, send] of Object.entries(writes)) {
    test(`the client's ${name} is refused ${PLAN_READ_ONLY} and never reaches the socket`, async () => {
      const built = await makePlan();
      try {
        await assert.rejects(send(clientOf(built)), (err) => err.code === PLAN_READ_ONLY);
        assert.deepEqual(wire, []);
      } finally { built.made.cleanup(); }
    });
  }

  // What the client has no method for is asked of the very policy the host handed its session.
  const others = {
    HEAD: { method: 'HEAD', body: undefined },
    OPTIONS: { method: 'OPTIONS', body: undefined },
    'a GET with an empty string body': { method: 'GET', body: '' },
    'a GET with a JSON body': { method: 'GET', body: '{}' },
    'a GET with an empty byte body': { method: 'GET', body: Buffer.alloc(0) },
  };
  for (const [name, facts] of Object.entries(others)) {
    test(`the session's policy refuses ${name}`, async () => {
      const built = await makePlan();
      try {
        assert.equal(sessions.length, 1);
        assert.throws(() => sessions[0].admitSend({}, { ...facts, url: READ, headers: {} }), (err) => err.code === PLAN_READ_ONLY);
        assert.doesNotThrow(() => sessions[0].admitSend({}, { method: 'GET', url: READ, headers: {}, body: undefined }));
        assert.deepEqual(wire, []);
      } finally { built.made.cleanup(); }
    });
  }
});

test('the lease\'s create port refuses: a body that creates rejects plan-read-only (b)', async () => {
  // The lease's record is private to the entry pair, so the port is read the only way a body can: `run` hands the body the lease's
  // create port as `opts.creates`. A pair over a body that only asks it to create (engine/build/entry-pair.js entriesOver, the same factory
  // the build's own pair comes from) keeps the seal and the run the host is handed.
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const seen = [];
  const pair = entriesOver(async (_spec, opts) => { seen.push(Object.isFrozen(opts.creates)); return opts.creates.run({ kind: 'table' }); }).createEngineEntry();
  const built = await makePlan({ seal: pair.seal, run: pair.run });
  try {
    await assert.rejects(built.runBuild({}, {}), (err) => err.code === PLAN_READ_ONLY);
    assert.deepEqual(seen, [true]);
    assert.deepEqual(wire, []);
  } finally { built.made.cleanup(); }
});
test('after cleanup() the lease is ended and a send is not carried (c)', async () => {
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const ran = [];
  const pair = entriesOver(async () => { ran.push('body'); return {}; }).createEngineEntry();
  const built = await makePlan({ seal: pair.seal, run: pair.run });
  const client = clientOf(built);
  await built.runBuild({}, {});
  assert.deepEqual(ran, ['body']);
  built.made.cleanup();
  await assert.rejects(built.runBuild({}, {}), /no longer ready/);
  assert.deepEqual(ran, ['body']);
  await assert.rejects(client.get(READ));
  assert.deepEqual(wire, []);
  assert.equal(sessions[0].session.isClosed(), true);
});

test('an environment that is not a Dataverse origin is refused before a session is opened (d)', async () => {
  await assert.rejects(makePlan({ env: 'https://contoso.crm.dynamics.com/main.aspx' }), /Invalid Dataverse org URL/);
  await assert.rejects(makePlan({ env: 'http://contoso.crm.dynamics.com' }), /Invalid Dataverse org URL/);
  assert.equal(sessions.length, 0);
  assert.deepEqual(wire, []);
});

describe('a failure while making the plan closes its session (e)', () => {
  test('making the SDKs failed', async () => {
    stage.bases = new Error('bases failed');
    await assert.rejects(makePlan(), /bases failed/);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].session.isClosed(), true);
    await assert.rejects(sessions[0].session.client.get(READ));
    assert.deepEqual(wire, []);
  });

  test('probing the folder failed', async () => {
    stage.probe = new Error('probe failed');
    await assert.rejects(makePlan(), /probe failed/);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].session.isClosed(), true);
    await assert.rejects(sessions[0].session.client.get(READ));
    assert.deepEqual(wire, []);
  });
});

test('a plan handed a token source signs with it, not with the process memo: a batch plan carries its own account (f)', async () => {
  const asked = [];
  const built = await makePlan({ getToken: (origin, options) => { asked.push(origin); return 'run-token'; } });
  try {
    await clientOf(built).get(READ);
    assert.deepEqual(bearers, ['Bearer run-token']);
    assert.ok(asked.length >= 1 && asked.every((o) => o === ENV), JSON.stringify(asked));
  } finally { built.made.cleanup(); }
  const standalone = await makePlan();
  try {
    await clientOf(standalone).get(READ);
    assert.deepEqual(bearers, ['Bearer run-token', 'Bearer plan-host-test-token'], 'without one, the standalone command keeps the process memo');
  } finally { standalone.made.cleanup(); }
});