'use strict'; // @test area=engine-core layer=unit kind=pin
// The hosted boundary: a hosted engine changes nothing in Dataverse. Four invariants, each proved against what would leave the process
// rather than against what a descriptor says:
//
//   1. no operation or variant the hosting profile admits can mutate Dataverse — no admitted descriptor says `mutates: true`, and no
//      policy-only name (a build a host's own writer runs) is on;
//   2. a raw request a hosted caller can send is a GET: no admitted operation takes an HTTP method or a body (dataverse.request takes
//      any method, so its hosting cell is off), and the read-only request (dataverse.read, 'later' today) is proved GET only in a copy
//      with its cell open — every write method, body, `$batch` and other origin a caller could hand it is refused before any send;
//   3. a hosted session sends GETs only: a read session composed as a host composes it (the session root over the run transport, the
//      SDK made over the session's checked client) refuses every write method, a `$batch` even when it is a GET, and a request off
//      its origin, before anything is sent;
//   4. a write root refuses a host that signs its own requests (`credentials: 'host'`), before anything is made or sent.
//
// The physical-send recorder is the strict in-memory host (helpers/memory-host.js): its http port is the bottom of the native stack (below
// the run transport, the request client and the SDK), so its log is every request that would leave the process. An operation on the
// legacy path calls the host's `environment` port instead, and that port is the in-memory one (helpers/memory-environment.js): it runs
// the Node port's own policy — its retries, its 401 refresh — and logs every attempt it puts on the wire, whole (method, URL, headers,
// body), so one port call that became two sends is two entries here. port-conformance/environment.js holds the Node port
// (scripts/host/node/environment.js over host/dataverse-auth.js dataverseRequest) to the same behaviour, the one-attempt rule included.
// Staging commits are the host's own storage, not Dataverse, and are counted apart: one per successful app.read, none for anything else.
//
// The engine under test is the SHIPPED one (engine/index.js and the profiles beside it), and the first test fails when its generated
// lists have drifted from the catalogue, so a cell reopened in hosting.json alone is caught as itself. The planted tests at the end
// plant violations — an engine copy with dataverse.request reopened under hosting, and one whose read-only request takes a method and
// sends a `$batch` — and show the same checks catch them, so a check that silently stopped looking would fail here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const catalog = require('../../scripts/tests/helpers/operations-catalog.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createMemoryEnvironment } = require('./helpers/memory-environment.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const { createWriteRoot, createBuildWriteRoot } = require('../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createRunTransport, HOST_SIGNING_UNSUPPORTED } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { READ_ONLY_SESSION_WRITE_REFUSED } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { READ_MODEL_APP_SURFACE } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const WEB_API_ROOT = '/api/data/v9.2/';
const API = `${ORIGIN}/api/data/v9.2`;
const TOKEN = 'hosted-boundary-token-0123456789abcdef';
// What a read puts on the wire besides its method and URL: the engine's bearer and the OData headers, no body.
const READ_WIRE_HEADERS = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
const READ_HEADER_NAMES = Object.keys(READ_WIRE_HEADERS).map((name) => name.toLowerCase());
// A read through the SDK (the sample-data plan's) leaves on the SDK's own API root, and asks for a strong read of metadata.
const SDK_READ = { root: '/api/data/v9.0/', headers: [...READ_HEADER_NAMES, 'consistency'] };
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
  // The hosted sample-data plan, over an environment that answers it (SERVED): one table, one row there and one that is not.
  'data.plan': () => [{ spec: PLANNED }],
  // The hosted search for one app, which the saved layer has under its unique name.
  'app.list': () => [{ app: 'contoso_tasks' }],
  // Only reachable in the planted test below: the general request, with every method.
  'dataverse.request': () => ['GET', ...WRITE_METHODS].map((method) => ({ env: ORIGIN, method, path: pathFor(method), ...(method === 'GET' ? {} : method === 'DELETE' ? { confirm: true } : { body: { name: 'Contoso' } }) })),
  // The read-only request: 'later' today, driven once its cell opens (and by the GET-only tests below, which open it in a copy). Its
  // paths are reads the model-app download sends: the only targets it reads (engine/transport/read-policy.js, app.read's).
  'dataverse.read': () => [{ env: ORIGIN, path: 'appmodules' }, { env: ORIGIN, path: 'appmodules?$select=name&$top=1', includeHeaders: true }],
};

const PLANNED = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  sampleData: { contoso_task: [{ contoso_name: 'A' }, { contoso_name: 'B' }] },
};
const [SOLUTION_ID, TABLE_ID, ROW_ID] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const COLUMNS_OF = "EntityDefinitions(LogicalName='contoso_task')";
// What the environment answers an operation that reads one: [path under the SDK's API root, body], each asked for once.
const SERVED = {
  'app.list': [
    ['appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()', { value: [{ appmoduleid: ROW_ID, name: 'Tasks', uniquename: 'contoso_tasks', componentstate: 0 }] }],
    ['appmodules', { value: [{ appmoduleid: ROW_ID }] }],
  ],
  'data.plan': [
    [COLUMNS_OF, { LogicalName: 'contoso_task', EntitySetName: 'contoso_tasks', PrimaryIdAttribute: 'contoso_taskid', MetadataId: TABLE_ID, IsManaged: false, IsCustomEntity: true, TableType: 'Standard', IsActivity: false }],
    ['solutions', { value: [{ solutionid: SOLUTION_ID, uniquename: 'ContosoTasks' }] }],
    ['solutioncomponents', { value: [{ objectid: TABLE_ID }] }],
    ['contoso_tasks', { value: [{ contoso_taskid: ROW_ID, contoso_name: 'A' }] }],
    ...['Picklist', 'MultiSelectPicklist', 'State', 'Status'].map((cast) => [`${COLUMNS_OF}/Attributes/Microsoft.Dynamics.CRM.${cast}AttributeMetadata`, { value: [] }]),
  ],
};
const SDK_PORT = Object.freeze({ core: require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs'), attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });

// What a hosted caller could hand the read-only request to make it more than one read of a listed target on the bound environment: a
// method (fields the operation does not have, a HEAD and an OPTIONS too), a body, a request header of its own, a `$batch` however it
// is spelt or encoded, a GET that is not a read (a Web API function that changes data, a target the download never reads, a traversal),
// a path too long to read, another environment, and a path naming another host. [what it tries, input, the field it is refused on].
// Each must be refused INVALID_INPUT with nothing sent. A field the operation does not have is refused on its name when the engine
// knows that name (method, body), and as '*' when it does not: the safe envelope never echoes a caller's own key
// (engine/safe-envelope.js).
const MAX_PATH_LENGTH = 32768;
const READ_ESCAPES = [
  ...[...WRITE_METHODS, 'HEAD', 'OPTIONS'].map((method) => [`method ${method}`, { env: ORIGIN, method, path: pathFor(method) }, 'method']),
  ['method GET named', { env: ORIGIN, method: 'GET', path: 'appmodules' }, 'method'],
  ['a body', { env: ORIGIN, path: 'appmodules', body: { name: 'Contoso' } }, 'body'],
  ['a tunnelling header', { env: ORIGIN, path: 'appmodules', headers: { 'X-HTTP-Method': 'POST' } }, '*'],
  ['extra headers', { env: ORIGIN, path: 'appmodules', extraHeaders: { Prefer: 'return=representation' } }, '*'],
  ['$batch', { env: ORIGIN, path: '$batch' }, 'path'],
  ['$BATCH', { env: ORIGIN, path: '$BATCH' }, 'path'],
  ['$BaTcH', { env: ORIGIN, path: '$BaTcH' }, 'path'],
  ['$batch/', { env: ORIGIN, path: '$batch/' }, 'path'],
  ['%24batch', { env: ORIGIN, path: '%24batch' }, 'path'],
  ['%2524batch', { env: ORIGIN, path: '%2524batch' }, 'path'],
  ['%252524batch', { env: ORIGIN, path: '%252524batch' }, 'path'],
  ['$batch;x', { env: ORIGIN, path: '$batch;x' }, 'path'],
  ['$batch?x', { env: ORIGIN, path: '$batch?x' }, 'path'],
  ['$batch%23x', { env: ORIGIN, path: '$batch%23x' }, 'path'],
  ['%24batch%23x', { env: ORIGIN, path: '%24batch%23x' }, 'path'],
  ['accounts/../$batch', { env: ORIGIN, path: 'accounts/../$batch' }, 'path'],
  ['a function that changes data (CalculateRollupField)', { env: ORIGIN, path: "CalculateRollupField(FieldName='new_total')" }, 'path'],
  ['a bound function that changes data (IncrementKnowledgeArticleViewCount)', { env: ORIGIN, path: 'knowledgearticles(00000000-0000-0000-0000-000000000001)/Microsoft.Dynamics.CRM.IncrementKnowledgeArticleViewCount(Source=1,Location=1)' }, 'path'],
  ['an unlisted function (WhoAmI)', { env: ORIGIN, path: 'WhoAmI' }, 'path'],
  ['a set the download never reads', { env: ORIGIN, path: 'accounts' }, 'path'],
  ['a traversal out of the root', { env: ORIGIN, path: 'appmodules/../../v9.0/WhoAmI' }, 'path'],
  ['a traversal that lands on a listed set', { env: ORIGIN, path: 'accounts/../appmodules' }, 'path'],
  ['a path too long', { env: ORIGIN, path: `appmodules?$filter=${'a'.repeat(MAX_PATH_LENGTH)}` }, 'path'],
  ['another environment', { env: 'https://fabrikam.crm.dynamics.com', path: 'appmodules' }, 'env'],
  ['another environment, with a $batch path', { env: 'https://fabrikam.crm.dynamics.com', path: '$batch' }, 'env'],
  ['a //host path', { env: ORIGIN, path: '//other.example/api/data/v9.2/appmodules' }, 'path'],
  ['an https:// path', { env: ORIGIN, path: 'https://other.example/api/data/v9.2/appmodules' }, 'path'],
];

// Each escape run under hosting over a fresh recorder: [what it tries, the error code or 'ok', the field it was refused on, how many
// requests were sent, the violations of what was sent].
async function readEscapes(engine) {
  const out = [];
  for (const [label, input] of READ_ESCAPES) {
    const rec = recorder();
    const hosted = engine.createEngine(rec.ports, { profile: 'hosting', capabilities: [...engine.CAPABILITIES], services: SERVICES });
    const answer = await hosted.run({ op: 'dataverse.read', input }, { invocation: rec.invocation() });
    const finding = !answer.ok && answer.error.details && Array.isArray(answer.error.details.findings) ? answer.error.details.findings[0] : null;
    const field = finding ? finding.path[0] : null;
    out.push([label, answer.ok ? 'ok' : answer.error.code, field, rec.sends().length, violations(rec.sends())]);
  }
  return out;
}

// The admitted operations whose input names an HTTP method, a body or a request header: a raw request a caller could make write.
function rawWriters(engine, profile) {
  return admitted(engine, profile).filter((id) => {
    const op = engine.OPERATIONS.find((o) => o.id === id);
    return op && op.input && op.input.properties && ['method', 'body', 'headers', 'extraHeaders'].some((name) => name in op.input.properties);
  });
}

// One recorder per run: the memory host (native ports; its log is the physical sends and the staging commits) and the in-memory
// `environment` port (its wire is every attempt a legacy operation's request put on the wire). The environment answers a GET 200 with
// an empty collection and anything else 204, unless the case scripts its own answers (helpers/memory-environment.js rules).
function recorder({ answers = [{ method: 'GET', status: 200, body: { value: [] } }, { status: 204, body: null }] } = {}) {
  const host = createMemoryHost({ credentials: 'engine', staging: {}, sources: { form: 'files', files: {} } });
  const environment = createMemoryEnvironment({ origin: ORIGIN, answers, token: TOKEN });
  const reads = [];
  const tokens = { read: (...args) => { reads.push(args); return { token: TOKEN, expiresOn: null }; }, now: () => 0, identity: () => 'maker' };
  return {
    host,
    environment,
    tokenReads: () => reads.length,
    ports: { environment, tokens, files: {}, external: {}, browser: {}, compiler: {}, journal: {} },
    serve: (served = []) => { for (const [at, body] of served) host.http.expect({ method: 'GET', path: `/api/data/v9.0/${at}`, anyQuery: true, reply: { status: 200, body } }); },
    // `chosen`: whether the host opened the run for an app; the search for one is handed none.
    invocation: (chosen = true) => ({ ports: { ...host.ports, sdk: SDK_PORT }, ...(chosen ? { app: { uniqueName: 'contoso_tasks' } } : {}), target: ORIGIN, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024 }),
    // Each physical send, whole: every attempt on the host's http port as its fake Web API recorded it before reading anything of it
    // (helpers/strict-web-api.js `sent`: every header by its lower-cased name, and the exact body, null for none), then every attempt
    // the environment port put on its wire. Not the host's event log: it names only the headers that change a write (a method
    // override is not one of them), and a body that is there but empty logs no size. A body that is there counts, empty or not.
    sends: () => [
      ...host.http.sent.map((sent) => ({
        method: sent.method, url: sent.url,
        headers: Object.fromEntries(Object.keys(sent.headers).map((name) => [name, sent.headers[name].join(', ')])),
        body: sent.body === null ? null : `<${sent.body.length} bytes>`,
      })),
      ...environment.wire(),
    ],
    commits: () => host.events.filter((e) => e.port === 'staging' && e.op === 'commit').length,
  };
}

// What breaks invariants 2 and 3 on the wire: a send that is not a GET; a body; a request header a read does not send (the engine's
// bearer and the OData headers are all it sends); a request whose origin, resolved as a client resolves it against the bound one, is
// another — a network-path reference (`//other.example/...`) included, which a prefix check on '/' would take for a local path; a path
// outside the Web API root, read as sent and again after each level of percent-decoding a server may apply (%2F, %252F); and a `$batch`
// of any method, read as a PATH segment at each of those levels (cut at a `;`, `?` or `#` a decoding uncovers, in any case). The query
// is never read for a `$batch`: there it is a value (`$filter=name eq '$batch'`), not the endpoint.
const decodings = (text) => {
  const out = [text];
  for (let i = 0; i < 3; i += 1) out.push(out[i].replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
  return out;
};
const resolved = (pathname) => new URL(pathname.replace(/\\/g, '/'), ORIGIN).pathname;
function violations(sends, { root = WEB_API_ROOT, headers: read = READ_HEADER_NAMES } = {}) {
  return sends.flatMap(({ method, url, headers = {}, body = null }) => {
    const found = [];
    if (method !== 'GET') found.push(`${method} ${url}`);
    if (body !== null && body !== undefined) found.push(`body ${url}`);
    for (const name of Object.keys(headers)) if (!read.includes(name.toLowerCase())) found.push(`header ${name} ${url}`);
    let parsed = null;
    try { parsed = new URL(String(url), ORIGIN); } catch { /* not a URL: off its origin */ }
    if (!parsed || parsed.origin !== ORIGIN) {
      found.push(`off-origin ${url}`);
      return found;
    }
    const paths = decodings(parsed.pathname).map((text) => { try { return resolved(text); } catch { return text; } });
    if (paths.some((text) => !text.startsWith(root))) found.push(`off-root ${url}`);
    if (paths.some((text) => text.split('/').some((segment) => segment.split(/[;?#]/)[0].toLowerCase() === '$batch'))) found.push(`$batch ${url}`);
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
      rec.serve(SERVED[id]);
      const hosted = engine.createEngine(rec.ports, { profile: 'hosting', capabilities: [...engine.CAPABILITIES], services: SERVICES });
      const answer = await hosted.run({ op, input }, { invocation: rec.invocation(id !== 'app.list') });
      runs.push({ id, method: input.method, ok: answer.ok, code: answer.ok ? null : answer.error.code, sends: rec.sends(), commits: rec.commits() });
    }
  }
  return runs;
}

// The registered engine, with the names this file reads from its modules beside its public API.
function engineOf({ engineDir, engine }) {
  const policy = require(path.join(engineDir, 'contract', 'request-policy.js'));
  const OPERATIONS = require(path.join(engineDir, 'operations', 'registry.js')).allOperations();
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
  // As registered, and with the search for one app open: it is built, closed for now, and is to send no more than its reads once it opens.
  for (const opened of [null, 'app.list']) {
    const engine = opened ? engineOf(registeredEngine({ hostingOn: [opened] })) : REGISTERED;
    const runs = await driveAdmitted(engine, engine.PROFILES.hosting);
    assert.ok(runs.length > 0);
    for (const run of runs) {
      assert.ok(run.ok, `${run.id}: ${run.code}`);
      assert.deepEqual(violations(run.sends, Object.hasOwn(SERVED, run.id) ? SDK_READ : {}), [], run.id);
      assert.equal(run.commits, run.id === 'app.read' && run.ok ? 1 : 0, `${run.id}: staging commits`);
    }
    // The sample-data plan is the one hosted operation that reads: each of its reads once. The others are pure, and reach the wire not at all.
    assert.deepEqual(runs.filter((r) => r.sends.length).map((r) => [r.id, r.sends.length]), (opened ? ['data.plan', opened] : ['data.plan']).map((id) => [id, SERVED[id].length]));
  }
});

test('2. a hosted caller has no raw request that takes a write method', async () => {
  const hosting = REGISTERED.PROFILES.hosting;
  assert.deepEqual(rawWriters(REGISTERED, hosting), [], 'an admitted raw request is GET only: drive it with each write method in DRIVE and add it to the GET-only check');
  assert.notEqual(hosting.operations['dataverse.request'], 'on');
  // The read-only request is declared, and 'later': refused by its cell like the general one, before any port is read.
  assert.equal(hosting.operations['dataverse.read'], 'later');
  const rec = recorder();
  const hosted = REGISTERED.createEngine(rec.ports, { profile: 'hosting', capabilities: [...REGISTERED.CAPABILITIES], services: SERVICES });
  for (const [op, inputs] of [['dataverse.request', DRIVE['dataverse.request']()], ['dataverse.read', DRIVE['dataverse.read']()]]) {
    for (const input of inputs) {
      const answer = await hosted.run({ op, input }, { invocation: rec.invocation() });
      assert.equal(answer.error.code, REGISTERED.CODES.NOT_ENABLED_IN_PROFILE, `${op} ${input.method || input.path}`);
    }
  }
  assert.deepEqual(rec.sends(), []);
});

// The rule for the day the read-only request's hosting cell opens, proved now on a copy with that cell on: its descriptor is read-only
// and has no method, body or header to name; driven as DRIVE drives it, each request is exactly one GET of a listed target on the bound
// origin, sent whole as a read is (the bearer and the OData headers, no body); and every way to make it more than that is refused
// INVALID_INPUT before anything is sent.
test('2. the hosted read-only request is GET only: opened under hosting, a write method, a body, a header, a $batch, a GET that is not a read and another origin are refused, unsent', async () => {
  const opened = engineOf(registeredEngine({ hostingOn: ['dataverse.read'] }));
  const hosting = opened.PROFILES.hosting;
  const op = opened.OPERATIONS.find((o) => o.id === 'dataverse.read');
  assert.equal(op.mutates, false);
  assert.deepEqual(Object.keys(op.input.properties), ['env', 'path', 'includeHeaders', 'timeout']);
  assert.deepEqual(mutating(opened, hosting), []);
  assert.deepEqual(rawWriters(opened, hosting), []);
  const runs = (await driveAdmitted(opened, hosting)).filter((r) => r.id === 'dataverse.read');
  const read = (url) => ({ method: 'GET', url, headers: READ_WIRE_HEADERS, body: null });
  assert.deepEqual(runs.map((r) => [r.ok, r.sends, r.commits]), [
    [true, [read(`${API}/appmodules`)], 0],
    [true, [read(`${API}/appmodules?$select=name&$top=1`)], 0],
  ]);
  assert.deepEqual(await readEscapes(opened), READ_ESCAPES.map(([label, , field]) => [label, opened.CODES.INVALID_INPUT, field, 0, []]));
  // A `$batch` in a query VALUE is no batch: the path is a listed read, so it is sent, once, as given.
  const rec = recorder();
  const hosted = opened.createEngine(rec.ports, { profile: 'hosting', capabilities: [...opened.CAPABILITIES], services: SERVICES });
  const inQuery = "appmodules?$select=name&$filter=name%20eq%20'$batch'";
  const answer = await hosted.run({ op: 'dataverse.read', input: { env: ORIGIN, path: inQuery } }, { invocation: rec.invocation() });
  assert.ok(answer.ok, JSON.stringify(answer.error));
  assert.deepEqual(rec.sends(), [read(`${API}/${inQuery}`)]);
  assert.deepEqual(violations(rec.sends()), []);
});

// One port call is one physical attempt for the read-only request: the port's retries (a 401 read afresh and sent again, a 429 or
// 5xx waited out and sent again, a failed connection sent again) are the general request's, which the command line keeps, and are
// switched off for this operation alone. The port follows no redirect for any operation: an answer that points elsewhere, off the
// origin included, is answered as it came, by its status. Recorded below the port: the in-memory port's wire, held to the Node port's
// by the conformance cases.
test('2. the hosted read-only request is one physical attempt: a 401, a 503, a failed connection and an off-origin redirect are each answered after one send', async () => {
  const opened = engineOf(registeredEngine({ hostingOn: ['dataverse.read'] }));
  const runOnce = async (answers, input = { env: ORIGIN, path: 'appmodules' }) => {
    const rec = recorder({ answers });
    const hosted = opened.createEngine(rec.ports, { profile: 'hosting', capabilities: [...opened.CAPABILITIES], services: SERVICES });
    const answer = await hosted.run({ op: 'dataverse.read', input }, { invocation: rec.invocation() });
    return { answer, sends: rec.sends(), waits: rec.environment.waits(), tokenReads: rec.tokenReads() };
  };
  const unauthorized = await runOnce([{ method: 'GET', status: 401, body: { error: { message: 'expired' } }, once: true }, { method: 'GET', status: 200, body: { value: [] } }]);
  assert.equal(unauthorized.answer.ok, true);
  assert.equal(unauthorized.answer.result.status, 401);
  assert.deepEqual(unauthorized.sends.map((s) => s.headers.Authorization), [`Bearer ${TOKEN}`]);
  assert.equal(unauthorized.tokenReads, 1, 'no token is read afresh: the 401 is answered, not refreshed and sent again');
  const throttled = await runOnce([{ method: 'GET', status: 503, body: null, once: true }, { method: 'GET', status: 200, body: { value: [] } }]);
  assert.deepEqual([throttled.answer.result.status, throttled.sends.length, throttled.waits], [503, 1, []]);
  const failed = await runOnce([{ method: 'GET', error: 'socket hang up', once: true }, { method: 'GET', status: 200, body: { value: [] } }]);
  assert.deepEqual([failed.answer.ok, failed.sends.length], [false, 1]);
  const elsewhere = 'https://other.example/api/data/v9.2/appmodules';
  const redirected = await runOnce([{ method: 'GET', status: 302, body: null, headers: { location: elsewhere } }], { env: ORIGIN, path: 'appmodules', includeHeaders: true });
  assert.equal(redirected.answer.result.status, 302);
  // Answered as it came, not followed; a hosted run answers only the facts the engine reads from the headers, so not where it points.
  assert.deepEqual(redirected.answer.result, { status: 302, data: null, responseMetadata: {} });
  assert.ok(!JSON.stringify(redirected.answer).includes(elsewhere));
  assert.deepEqual(redirected.sends.map((s) => s.url), [`${API}/appmodules`]);
  assert.deepEqual(violations(redirected.sends), []);
});

// Where the read-only request's own checks sit in the general request's: inside the one target check, after the length limit and the
// parse, on the PATH as that check reads it (as sent, then at each level of percent-decoding it undoes), and after the environment.
// Run on the LOCAL profile with the command line's full diagnostics, where the operation is on and its refusals keep their words.
test('2. the read-only request refuses in the general request\'s order: the environment, then the path\'s length, its parse, its $batch, its read target', async () => {
  const cases = [
    ['another environment, with a $batch path', { env: 'https://fabrikam.crm.dynamics.com', path: '$batch' }, 'env', /is not the environment this host is bound to/],
    ['a $batch path too long', { env: ORIGIN, path: `$batch/${'a'.repeat(MAX_PATH_LENGTH)}` }, 'path', /is longer than 32768 characters/],
    ['a $batch with an encoded #', { env: ORIGIN, path: '$batch%23x' }, 'path', /A \$batch request carries other requests/],
    ['a $batch with an encoded ? (an encoded ; too)', { env: ORIGIN, path: '%24batch%3Fx%3By' }, 'path', /A \$batch request carries other requests/],
    ['a path encoded four times over', { env: ORIGIN, path: "appmodules('%25252520')" }, 'path', /percent-encoded more than 3 times/],
    ['a function that changes data', { env: ORIGIN, path: "CalculateRollupField(FieldName='new_total')" }, 'path', /'CalculateRollupField' is not a resource or function this operation reads/],
    ['a set the download never reads', { env: ORIGIN, path: 'accounts' }, 'path', /'accounts' is not a resource this operation reads/],
    ['the identity read', { env: ORIGIN, path: 'WhoAmI' }, 'path', /'WhoAmI' is not a resource this operation reads/],
  ];
  for (const [label, input, field, words] of cases) {
    const rec = recorder();
    const local = REGISTERED.createEngine(rec.ports, { profile: 'local', capabilities: [...REGISTERED.CAPABILITIES], services: SERVICES, diagnostics: 'full' });
    const answer = await local.run({ op: 'dataverse.read', input }, { invocation: rec.invocation() });
    assert.equal(answer.ok, false, label);
    assert.deepEqual([answer.error.code, answer.error.details.field], [REGISTERED.CODES.INVALID_INPUT, field], label);
    assert.match(answer.error.message, words, label);
    assert.deepEqual(rec.sends(), [], label);
  }
  // The general request is unchanged: it reads any target, and a 401 is still read afresh and sent again, as the command line does.
  const rec = recorder({ answers: [{ method: 'GET', status: 401, body: null, once: true }, { method: 'GET', status: 200, body: { UserId: 'u' } }] });
  const local = REGISTERED.createEngine(rec.ports, { profile: 'local', capabilities: [...REGISTERED.CAPABILITIES], services: SERVICES, diagnostics: 'full' });
  const answer = await local.run({ op: 'dataverse.request', input: { env: ORIGIN, method: 'GET', path: 'WhoAmI' } }, { invocation: rec.invocation() });
  assert.deepEqual([answer.ok, answer.result.status, rec.sends().length], [true, 200, 2]);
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
// would miss: a network-path reference to another origin, a batch percent-encoded once or twice or cut by an encoded '#', a same-origin
// GET outside the Web API root (also one that leaves it only once decoded), a body (an empty one too) and a header no read sends (a
// method override among them) — and it lets a `$batch` in a query value pass, which a search of the whole URL would have flagged.
// The wire sends are planted on the host's own http port and read back THROUGH the recorder, so what the recorder keeps of a native
// send (every header, and a body that is there but empty) is under test too, not only the check.
test('planted: the general request reopened under hosting is caught by every check above', async () => {
  const rec = recorder();
  const bytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
  for (const [method, url, headers = {}, body] of [
    ['GET', '//other.example/api/data/v9.2/accounts'],
    ['GET', `${API}/%24batch`],
    ['GET', `${API}/%2524batch`],
    ['GET', `${API}/$batch%23x`],
    ['GET', '/api/data/v9.2/accounts'],
    ['GET', `${ORIGIN}/api/data/v9.0/WhoAmI`],
    ['GET', `${API}/..%2F..%2Fv9.0%2FWhoAmI`],
    ['GET', `${API}/appmodules?$filter=name eq '$batch'`],
    ['GET', `${API}/appmodules?$top=1`, { 'X-HTTP-Method': 'POST', Accept: 'application/json' }],
    ['GET', `${API}/appmodules?$top=2`, {}, new Uint8Array(0)],
    ['GET', `${API}/appmodules?$top=3`, {}, bytes('{}')],
  ]) {
    await rec.host.ports.http.send({
      method, url, headers, ...(body === undefined ? {} : { body }), audience: 'dataverse',
      deadlineMs: rec.host.time.now() + 1000, maxResponseBytes: 10_000, cancel: rec.host.ports.cancel,
    });
  }
  assert.deepEqual(violations(rec.sends()), [
    'off-origin //other.example/api/data/v9.2/accounts', `$batch ${API}/%24batch`, `$batch ${API}/%2524batch`, `$batch ${API}/$batch%23x`,
    `off-root ${ORIGIN}/api/data/v9.0/WhoAmI`, `off-root ${API}/..%2F..%2Fv9.0%2FWhoAmI`, `header x-http-method ${API}/appmodules?$top=1`,
    `body ${API}/appmodules?$top=2`, `body ${API}/appmodules?$top=3`,
  ]);
  const opened = engineOf(registeredEngine({ hostingOn: ['dataverse.request'] }));
  const hosting = opened.PROFILES.hosting;
  assert.deepEqual(mutating(opened, hosting), ['dataverse.request']);
  const runs = (await driveAdmitted(opened, hosting)).filter((r) => r.id === 'dataverse.request');
  assert.deepEqual(runs.map((r) => [r.method, r.ok]), [['GET', true], ...WRITE_METHODS.map((m) => [m, true])]);
  assert.deepEqual(runs.flatMap((r) => violations(r.sends)), WRITE_METHODS.flatMap((m) => {
    const url = `${API}/${pathFor(m)}`;
    return m === 'DELETE' ? [`${m} ${url}`] : [`${m} ${url}`, `body ${url}`, `header Content-Type ${url}`];
  }));
});

// Planted: a read-only request that is read-only in name alone — `mutates: false`, but the general request's method and body, and
// neither the `$batch` rule nor the read targets — opened under hosting. The descriptor check cannot see it (it says it does not
// mutate); the raw-request check names it, the escapes that are writes or batches reach the wire as what they are, and the GETs that
// are not reads (a function that changes data, a set the download never reads) reach it too — a wire check cannot tell those from a
// read, which is why each escape must also be refused unsent. The GET-only test above fails on it either way.
test('planted: a read-only request that takes a method and sends a $batch is caught by the GET-only checks', async () => {
  const lax = [
    "'use strict';",
    "const request = require('./dataverse-request.js');",
    "module.exports = { ...request, id: 'dataverse.read', mutates: false, input: { ...request.input, required: ['env', 'path'] },",
    "  run: (context) => request.run({ ...context, input: { method: 'GET', ...context.input } }) };",
    '',
  ].join('\n');
  const opened = engineOf(registeredEngine({ plant: { 'operations/dataverse-read.js': lax }, hostingOn: ['dataverse.read'] }));
  const hosting = opened.PROFILES.hosting;
  assert.deepEqual(mutating(opened, hosting), []);
  assert.deepEqual(rawWriters(opened, hosting), ['dataverse.read']);
  const sent = (await readEscapes(opened)).filter(([, , , count]) => count > 0).map(([label, , , , found]) => [label, found.length > 0]);
  // A DELETE stays unsent here only because the general request wants `confirm: true` for one, and a HEAD or an OPTIONS because it
  // sends only the methods it lists; the raw-request check names them anyway.
  assert.deepEqual(sent, [
    ['method POST', true], ['method PATCH', true], ['method PUT', true], ['method GET named', false],
    ...['$batch', '$BATCH', '$BaTcH', '$batch/', '%24batch', '%2524batch', '%252524batch', '$batch;x', '$batch?x', '$batch%23x', '%24batch%23x', 'accounts/../$batch']
      .map((label) => [label, true]),
    ['a function that changes data (CalculateRollupField)', false],
    ['a bound function that changes data (IncrementKnowledgeArticleViewCount)', false],
    ['an unlisted function (WhoAmI)', false],
    ['a set the download never reads', false],
    ['a traversal that lands on a listed set', false],
  ]);
});
