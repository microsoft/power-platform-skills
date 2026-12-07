'use strict'; // @test area=engine-core layer=unit kind=pin
// The hosted boundary: a hosted engine changes nothing in Dataverse. Four invariants, each proved against what would leave the process
// rather than against what a descriptor says:
//
//   1. no operation or variant the hosting profile admits can mutate Dataverse — no admitted descriptor says `mutates: true`, and no
//      policy-only name (a build a host's own writer runs) is on;
//   2. a raw request a hosted caller can send is a GET: every admitted operation that takes an HTTP method is driven with each write
//      method and must send nothing (today none is admitted: dataverse.request takes any method, so its hosting cell is off);
//   3. a hosted session sends GETs only: a read session composed as a host composes it (the session root over the run transport, the
//      SDK made over the session's checked client) refuses every write method, a `$batch` even when it is a GET, and a request off
//      its origin, before anything is sent;
//   4. a write root refuses a host that signs its own requests (`credentials: 'host'`), before anything is made or sent.
//
// The physical-send recorder is the strict in-memory host (helpers/memory-host.js): its http port is the bottom of the native stack (below
// the run transport, the request client and the SDK), so its log is every request that would leave the process. An operation on the
// legacy path calls the host's `environment` port instead, so that port is a recorder too. Staging commits are the host's own storage,
// not Dataverse, and are counted apart: one per successful app.read, none for anything else.
//
// The engine under test is the SHIPPED one (engine/index.js and the profiles beside it), and the first test fails when its generated
// lists have drifted from the catalogue, so a cell reopened in hosting.json alone is caught as itself. The last test plants a
// violation — an engine copy with dataverse.request reopened under hosting — and shows the same checks catch it, so a check that
// silently stopped looking would fail here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const catalog = require('../../scripts/tests/helpers/operations-catalog.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const { createWriteRoot, createBuildWriteRoot } = require('../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createRunTransport, HOST_SIGNING_UNSUPPORTED } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { READ_MODEL_APP_SURFACE } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
const WRITE_METHODS = ['POST', 'PATCH', 'PUT', 'DELETE'];
// A DELETE addresses one row; the others may address the set.
const pathFor = (method) => (method === 'DELETE' ? 'accounts(00000000-0000-0000-0000-000000000001)' : 'accounts');
const sample = () => JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.project-tracker.json'), 'utf8'));

// The requests that drive each operation or variant a hosting profile may admit. An admitted id with no entry fails the test by name:
// opening a hosted cell means saying here how it is driven, so the boundary is proved for it in the same change.
const DRIVE = {
  'spec.validate': () => [{ spec: sample() }, { spec: sample(), profile: 'deploy' }],
  'spec.lint': () => [{ spec: sample() }],
  'spec.render': () => [{ view: 'app', spec: sample() }, { view: 'form', spec: sample() }, { view: 'doc', spec: sample() }],
  // Only reachable in the planted test below: the general request, with every method.
  'dataverse.request': () => ['GET', ...WRITE_METHODS].map((method) => ({ env: ORIGIN, method, path: pathFor(method), ...(method === 'GET' ? {} : method === 'DELETE' ? { confirm: true } : { body: { name: 'Contoso' } }) })),
};

// One recorder per run: the memory host (native ports; its log is the physical sends and the staging commits) and an `environment`
// port that records each request a legacy operation hands it, as the host's own transport would send it.
function recorder() {
  const host = createMemoryHost({ credentials: 'engine', staging: {}, sources: { form: 'files', files: {} } });
  const legacy = [];
  const environment = {
    origin: () => ORIGIN,
    request: async (request) => {
      legacy.push({ method: request.method, url: request.url });
      return { status: request.method === 'GET' ? 200 : 204, data: request.method === 'GET' ? { value: [] } : null, headers: {} };
    },
  };
  const tokens = { read: () => ({ token: 'hosted-boundary-token-0123456789abcdef', expiresOn: null }), now: () => 0, identity: () => 'maker' };
  return {
    host,
    ports: { environment, tokens, files: {}, external: {}, browser: {}, compiler: {}, journal: {} },
    invocation: () => ({ ports: host.ports, target: ORIGIN, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024 }),
    sends: () => [
      ...host.events.filter((e) => e.port === 'http' && e.op === 'send').map((e) => ({ method: e.method, url: e.url })),
      ...legacy,
    ],
    commits: () => host.events.filter((e) => e.port === 'staging' && e.op === 'commit').length,
  };
}

// What breaks invariants 2 and 3 on the wire: a send that is not a GET, a `$batch` of any method (spelled or percent-encoded), or a
// request whose origin, resolved as a client resolves it against the bound one, is another — a network-path reference
// (`//other.example/...`) included, which a prefix check on '/' would take for a local path.
function violations(sends) {
  return sends.flatMap(({ method, url }) => {
    const found = [];
    if (method !== 'GET') found.push(`${method} ${url}`);
    if (/(?:\$|%24)batch/i.test(url)) found.push(`$batch ${url}`);
    let origin = null;
    try { origin = new URL(String(url), ORIGIN).origin; } catch { /* not a URL: off its origin */ }
    if (origin !== ORIGIN) found.push(`off-origin ${url}`);
    return found;
  });
}

// The ids a profile admits: each operation or variant whose cell is on, apart from a policy-only name (refused OPERATION_NOT_CALLABLE).
function admitted(engine, profile) {
  const policyOnly = engine.policyOnlyIn(profile.name);
  return Object.entries(profile.operations).filter(([id, cell]) => cell === 'on' && !policyOnly.includes(id)).map(([id]) => id);
}

// Invariant 1, on descriptors: an admitted operation that says it mutates, and a policy-only name that is on.
function mutating(engine, profile) {
  const found = admitted(engine, profile).filter((id) => {
    const op = engine.OPERATIONS.find((o) => o.id === id);
    return op ? op.mutates !== false : false;
  });
  for (const id of engine.policyOnlyIn(profile.name)) if (profile.operations[id] === 'on') found.push(id);
  return found;
}

// Drive every admitted operation and variant (a variant's requests are its operation's, taking that path), each request over a fresh
// recorder, and answer what was sent and committed, per request.
async function driveAdmitted(engine, profile) {
  const ids = admitted(engine, profile);
  const undriven = ids.filter((id) => !DRIVE[id]);
  assert.deepEqual(undriven, [], `add the requests that drive these hosted operations or variants to DRIVE: ${undriven.join(', ')}`);
  const runs = [];
  for (const id of ids) {
    const op = engine.OPERATION_VARIANTS.includes(id) ? id.split('.').slice(0, 2).join('.') : id;
    for (const input of DRIVE[id]()) {
      const rec = recorder();
      const hosted = engine.createEngine(rec.ports, { profile: 'hosting', capabilities: [...engine.CAPABILITIES], services: SERVICES });
      const answer = await hosted.run({ op, input }, { invocation: rec.invocation() });
      runs.push({ id, method: input.method, ok: answer.ok, code: answer.ok ? null : answer.error.code, sends: rec.sends(), commits: rec.commits() });
    }
  }
  return runs;
}

// The registered engine, with the names this file reads from its modules beside its public API.
function engineOf({ engineDir, engine }) {
  const policy = require(path.join(engineDir, 'contract', 'request-policy.js'));
  const { OPERATIONS } = require(path.join(engineDir, 'operations', 'registry.js'));
  return { ...engine, OPERATIONS, OPERATION_VARIANTS: policy.OPERATION_VARIANTS, policyOnlyIn: policy.policyOnlyIn };
}

// The engine as it ships: engine/index.js and its profiles, read where they are — never a copy regenerated from the catalogue, which
// would hide a cell changed in a profile alone. registeredEngine() is used only to plant a violation, below.
const ENGINE_DIR = path.join(PLUGIN_ROOT, 'engine');
const REGISTERED = engineOf({ engineDir: ENGINE_DIR, engine: require('../../../../../plugins/model-apps/engine/index.js') });

test('1. nothing the hosting profile admits can mutate Dataverse: no admitted descriptor mutates, and no policy-only build is on', () => {
  // The shipped lists are the catalogue's: a cell reopened in hosting.json (or any generated list edited) alone is drift, named here.
  assert.deepEqual(catalog.stale(PLUGIN_ROOT), [], 'regenerate with: node scripts/tests/helpers/operations-catalog.js --write');
  const hosting = REGISTERED.PROFILES.hosting;
  assert.deepEqual(mutating(REGISTERED, hosting), []);
  const described = REGISTERED.createEngine({}, { profile: 'hosting', capabilities: [...REGISTERED.CAPABILITIES], services: SERVICES }).describe();
  assert.deepEqual(described.operations.filter((o) => o.mutates !== false).map((o) => o.id), []);
  assert.deepEqual(described.policyOnly.filter((p) => p.cell === 'on').map((p) => p.id), []);
});

test('1–3. driven over the physical-send recorder, every admitted hosted operation sends no write, no $batch, nothing off its origin, and commits nothing', async () => {
  const runs = await driveAdmitted(REGISTERED, REGISTERED.PROFILES.hosting);
  assert.ok(runs.length > 0);
  for (const run of runs) {
    assert.ok(run.ok, `${run.id}: ${run.code}`);
    assert.deepEqual(violations(run.sends), [], run.id);
    assert.equal(run.commits, run.id === 'app.read' && run.ok ? 1 : 0, `${run.id}: staging commits`);
  }
  // Today's hosted operations are pure: nothing reaches the wire at all.
  assert.deepEqual(runs.flatMap((r) => r.sends), []);
});

test('2. a hosted caller has no raw request that takes a write method', async () => {
  const hosting = REGISTERED.PROFILES.hosting;
  const raw = admitted(REGISTERED, hosting).filter((id) => {
    const op = REGISTERED.OPERATIONS.find((o) => o.id === id);
    return op && op.input && op.input.properties && 'method' in op.input.properties;
  });
  assert.deepEqual(raw, [], 'an admitted raw request is GET only: drive it with each write method in DRIVE and add it to the GET-only check');
  assert.notEqual(hosting.operations['dataverse.request'], 'on');
  // Refused by its cell, whatever the method, before any port is read.
  const rec = recorder();
  const hosted = REGISTERED.createEngine(rec.ports, { profile: 'hosting', capabilities: [...REGISTERED.CAPABILITIES], services: SERVICES });
  for (const input of DRIVE['dataverse.request']()) {
    const answer = await hosted.run({ op: 'dataverse.request', input }, { invocation: rec.invocation() });
    assert.equal(answer.error.code, REGISTERED.CODES.NOT_ENABLED_IN_PROFILE, input.method);
  }
  assert.deepEqual(rec.sends(), []);
});

// A read session composed as a host composes one (engine/native-views.js openNative): the session root over the run transport, both
// over the recorder's own ports, for app.read under hosting. The SDK is a stand-in with the approved read surface, made over the
// session's checked client — the client every request of a real SDK goes through — and it hands that client back to the case.
function readSessionOver(host) {
  const refusal = (code, message) => Object.assign(new Error(message), { code });
  const transport = createRunTransport({
    http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => 'hosted-boundary-token-0123456789abcdef', dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  });
  const clients = [];
  const createSession = async ({ httpClient, instanceUrl }) => {
    clients.push(httpClient);
    const read = async () => ({});
    const build = (client) => ({
      ...Object.fromEntries(READ_MODEL_APP_SURFACE.members.map((name) => [name, read])),
      dataverse: { get: (p) => client.get(`${instanceUrl}${p}`), getAbsolute: (url) => client.get(url), apiUrl: (p) => `${instanceUrl}/api/data/v9.2/${p}` },
      initWorkspace: async () => {},
    });
    // As the SDK's own: a view over the same SDK, every request of which goes through `wrap(httpClient)`.
    return { ...build(httpClient), withTransport: (wrap) => build(wrap(httpClient)), dispose: () => undefined };
  };
  const root = createSessionRoot({
    storage: host.ports.storage, transport, createSession, cancel: host.ports.cancel, clock: host.ports.clock, makeError: refusal,
    drainMs: 1000, profile: 'hosting', operation: 'app.read', offers: [...composeHost(host.ports).offers, { capability: 'sdk' }],
  });
  const declaration = { operation: 'app.read', facts: { input: 'none', profile: 'hosting', localRecordFeatures: false }, families: [{ name: 'app', role: 'scratch', purpose: 'scratch' }] };
  return { run: (use) => root.run(declaration, (sessions) => use(clients[0], sessions)) };
}

test('3. a hosted session sends GETs only: through the composed session, every write, every $batch and every other origin is refused, unsent', async () => {
  // [how it is sent, method, url, args, the code it is refused with]. A write goes through the SDK's own client: the facade an
  // operation holds has no writer at all. A GET goes through the facade's `dataverse.getAbsolute`, the path an operation's own
  // read takes, so it is the session's read policy that judges it; the same GET on the SDK's unbound client carries no gate
  // ticket and is refused at the gate's entry before the policy is asked.
  const W = READ_ONLY_SESSION_WRITE_REFUSED;
  const attempts = [
    ['sdk', 'post', `${API}/accounts`, [{}], W],
    ['sdk', 'patch', `${API}/accounts(00000000-0000-0000-0000-000000000001)`, [{}], W],
    ['sdk', 'delete', `${API}/accounts(00000000-0000-0000-0000-000000000001)`, [], W],
    ['sdk', 'post', `${API}/$batch`, [{}], W],
    ['sdk', 'get', `${API}/$batch`, [], 'gate-scope-refused'],
    ['facade', 'get', `${API}/$batch`, [], W],
    ['facade', 'get', `${API}/%24batch`, [], W],
    ['facade', 'get', '//other.example/api/data/v9.2/accounts', [], W],
    ['facade', 'get', 'https://other.example/api/data/v9.2/accounts', [], W],
  ];
  const refused = [];
  for (const [via, method, url, args] of attempts) {
    const host = createMemoryHost({ credentials: 'engine' });
    const outcome = await readSessionOver(host).run(async (client, sessions) => {
      // The SDK's own client has no method that could only write: put and the raw writers are absent, not merely refused.
      assert.deepEqual(['put', 'postRaw', 'patchRaw'].map((name) => typeof client[name]), ['undefined', 'undefined', 'undefined']);
      if (via === 'sdk') await client[method](url, ...args);
      else await sessions.app.dataverse.getAbsolute(url);
      return 'sent';
    });
    refused.push([via, method, url, outcome.status, outcome.error && outcome.error.code]);
    assert.deepEqual(host.events.filter((e) => e.port === 'http'), [], `${via} ${method} ${url}: nothing reached the host's http port`);
    host.assertDone();
  }
  assert.deepEqual(refused, attempts.map(([via, method, url, , code]) => [via, method, url, 'failed', code]));
});

// Invariant 4 at the root a write would be made through: each write root, over a host whose http port signs its own requests, is
// refused when it is made, and nothing reaches that port. The evidence and the effect store say yes to everything, so the refusal
// is the transport's, not a missing part's.
test('4. a write root refuses a host that signs its own requests, before anything is made or sent', () => {
  const makers = [
    ['createWriteRoot', (parts) => createWriteRoot({ ...parts, effects: { snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) } })],
    ['createBuildWriteRoot', (parts) => createBuildWriteRoot(parts)],
  ];
  for (const [name, make] of makers) {
    const host = createMemoryHost({ credentials: 'host' });
    let asked = 0;
    const parts = {
      transport: {
        http: host.ports.http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
        dataverseOrigin: (text) => (String(text).replace(/\/+$/, '') === ORIGIN ? ORIGIN : null), target: ORIGIN,
        makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
      },
      evidence: { covers: () => true, attempts: () => [], offers: () => {} },
      sources: { dataverse: { audience: 'dataverse', getToken: () => { asked += 1; return 'never-asked'; } } },
    };
    assert.throws(() => make(parts), (error) => error.code === HOST_SIGNING_UNSUPPORTED && /nothing was sent/.test(error.message), name);
    assert.equal(asked, 0, `${name}: no token was asked for`);
    assert.deepEqual(host.events.filter((e) => e.port === 'http'), [], name);
    host.assertDone();
  }
  assert.equal(HOST_SIGNING_UNSUPPORTED, 'SESSION_HOST_SIGNING_UNSUPPORTED');
});

// Planted: hosting with the general request reopened, as it was before. The same checks name it — its descriptor mutates, it is a raw
// request with a write method, and driven over the recorder its writes reach the wire. The wire check also names what a prefix test
// would miss: a network-path reference to another origin, and a percent-encoded batch.
test('planted: the general request reopened under hosting is caught by every check above', async () => {
  assert.deepEqual(violations([{ method: 'GET', url: '//other.example/api/data/v9.2/accounts' }, { method: 'GET', url: `${API}/%24batch` }, { method: 'GET', url: '/api/data/v9.2/accounts' }]),
    ['off-origin //other.example/api/data/v9.2/accounts', `$batch ${API}/%24batch`]);
  const opened = engineOf(registeredEngine({ hostingOn: ['dataverse.request'] }));
  const hosting = opened.PROFILES.hosting;
  assert.deepEqual(mutating(opened, hosting), ['dataverse.request']);
  const runs = (await driveAdmitted(opened, hosting)).filter((r) => r.id === 'dataverse.request');
  assert.deepEqual(runs.map((r) => [r.method, r.ok]), [['GET', true], ...WRITE_METHODS.map((m) => [m, true])]);
  assert.deepEqual(runs.flatMap((r) => violations(r.sends)), WRITE_METHODS.map((m) => `${m} ${API}/${pathFor(m)}`));
});
