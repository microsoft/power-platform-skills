'use strict'; // @test area=hosts layer=unit kind=behaviour
// The request policy (engine/contract/request-policy.js): for a mode profile and a request, whether the request may run, or the
// named refusal it gets. It holds the coarse switches a profile carries (the operation, each App Spec feature, a rollout flag),
// the finer rules a profile switches (a solution name, no restyling of an existing table, inline web resource content, keyed and
// bounded sample rows) and the per-call check of the kinds a server enabled. Every switch is in the profile's one schema, at its
// top level. The rule codes are the ones a hosted builder answers with today, so a host can switch to this module without
// changing what a caller sees for them.

const test = require('node:test');
const assert = require('node:assert/strict');
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
const { decideRequest, REQUEST_OPERATIONS, OPERATION_VARIANTS, RULES, KINDS } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const { featuresUsedBy } = require('../../../../../plugins/model-apps/engine/contract/spec-features.js');

const featureKeys = (s) => featuresUsedBy(s).map((f) => f.key);
const { loadBare } = require('./helpers/bare-vm.js');
const { createEngine, CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planFiles } = require('./helpers/plan-files.js');
const { findOperation } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const { registeredEngine, hostingWith, DEPLOYMENT } = require('./helpers/registered-engine.js');

function spec(over = {}) {
  return {
    solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
    app: { name: 'Task Tracker' },
    entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    ...over,
  };
}
const codes = (decision) => (decision.refusals || []).map((r) => r.code);
const decide = (profile, operation, s, extra = {}) => decideRequest(PROFILES[profile], { operation, spec: s, ...extra });
// The registered hosting profile has the deployment operations 'later' (engine/tests/hosted-scope.test.js), so a hosted plan or build is
// refused by its operation cell before any rule. The hosted rules, kinds and feature cells are what such a request gets once those
// cells are on: they are decided, and run through the engine, over HOSTING_OPEN — the registered profile with exactly those cells on.
const HOSTING_OPEN = hostingWith(DEPLOYMENT);
const UNDER = { local: PROFILES.local, hosting: HOSTING_OPEN };
const deploy = (profile, operation, s, extra = {}) => decideRequest(UNDER[profile], { operation, spec: s, ...extra });
// The sample-data insert's hosting cell is off (no hosted host hands it its rows yet), but the hosted rules for its rows — bounded,
// keyed, encodable — are the policy a host gets once the cell is on: they are proved over a copy of the hosting profile that turns it on.
const HOSTING_ADD = { ...PROFILES.hosting, operations: { ...PROFILES.hosting.operations, 'data.add': 'on' } };
const hostingAdd = (s, extra = {}) => decideRequest(HOSTING_ADD, { operation: 'data.add', spec: s, ...extra });
const clone = (v) => JSON.parse(JSON.stringify(v));
// A made-up profile: hosting (deployment open) with one rule switched. decideRequest is pure, so it decides any profile; no host can run one.
const withRule = (rule, value) => { const p = clone(HOSTING_OPEN); p.rules[rule] = value; return p; };


// The general Web API request takes any method, so the registered hosting profile does not offer it: its cell is off ([pro-dev]), and a
// hosted request is refused by that name before any port, whatever the host hands; a hosted engine describes no such operation. A
// read-only request is what a hosted host gets instead, once there is one. The hosted path the request had — the `environment` member
// (its bound origin, `origin()`, and its one-attempt Web API transport, `request(request, { tokens })`) and the `url` service turn it
// on, and its hosted limits are the ones it always had — is held over a copy whose hosting cell is on (helpers/registered-engine.js
// hostingOn), each guard class once (engine/tests/dataverse-request-guards.test.js holds each guard in depth).
test('hosting refuses dataverse.request by its cell before any port; with the cell on, it runs within the hosted limits', async () => {
  assert.equal(PROFILES.hosting.operations['dataverse.request'], 'off');
  assert.match(PROFILES.hosting.reasons['dataverse.request'], /^\[pro-dev\] /);
  assert.equal(PROFILES.local.operations['dataverse.request'], 'on');
  assert.deepEqual(codes(decide('hosting', 'dataverse.request', spec())), ['NOT_ENABLED_IN_PROFILE']);
  const ENV = 'https://contoso.crm.dynamics.com';
  const input = { env: ENV, method: 'GET', path: 'WhoAmI' };
  const untouched = () => new Proxy({}, { get: (_, key) => { throw new Error(`a port was read: ${String(key)}`); } });
  const registered = createEngine({ profile: 'hosting', environment: untouched(), tokens: untouched(), url: SERVICES.url });
  assert.ok(!registered.describe().operations.some((o) => o.id === 'dataverse.request'));
  for (const method of ['GET', 'POST']) {
    const refused = await registered.run({ op: 'dataverse.request', input: { ...input, method } });
    assert.equal(refused.error.code, CODES.NOT_ENABLED_IN_PROFILE, method);
    assert.equal(refused.error.details.operation, 'dataverse.request', method);
    assert.equal(refused.error.outcome, 'nothing', method);
  }

  const opened = registeredEngine({ hostingOn: ['dataverse.request'] }).engine;
  const noEnvironment = await opened.createEngine({ profile: 'hosting', url: SERVICES.url }).run({ op: 'dataverse.request', input });
  assert.equal(noEnvironment.error.code, CODES.CAPABILITY_UNAVAILABLE);
  assert.deepEqual(noEnvironment.error.details, { operation: 'dataverse.request', capability: 'environment' });
  const noUrl = await opened.createEngine({ profile: 'hosting', environment: untouched() }).run({ op: 'dataverse.request', input });
  assert.equal(noUrl.error.code, CODES.SERVICE_UNAVAILABLE);
  assert.deepEqual(noUrl.error.details, { operation: 'dataverse.request', service: 'url' });

  // The environment port as a host writes it (engine/tests/helpers/memory-environment.js has the same shape), and a token source.
  const sent = [];
  const TOKEN = 'hosted-request-token-0123456789abcdef';
  const environment = {
    origin: () => ENV,
    request: async (request, { tokens } = {}) => {
      sent.push({ ...request, token: tokens ? tokens.get(ENV) : null });
      return { status: request.method === 'POST' ? 204 : 200, data: request.method === 'POST' ? null : { UserId: 'user-1' }, ...(request.includeHeaders ? { headers: {} } : {}) };
    },
  };
  const tokens = { read: () => ({ token: TOKEN, expiresOn: null }), now: () => 0, identity: () => 'maker' };
  const hosted = opened.createEngine({ profile: 'hosting', environment, tokens, redact: (text) => text, url: SERVICES.url });
  assert.ok(hosted.describe().operations.some((o) => o.id === 'dataverse.request'));

  const read = await hosted.run({ op: 'dataverse.request', input });
  assert.equal(read.ok, true, JSON.stringify(read.error));
  assert.deepEqual(read.result, { status: 200, data: { UserId: 'user-1' } });
  const write = await hosted.run({ op: 'dataverse.request', input: { ...input, method: 'POST', path: 'accounts', body: { name: 'Contoso' } } });
  assert.equal(write.ok, true, JSON.stringify(write.error));
  assert.equal(write.result.status, 204);
  assert.deepEqual(sent, [
    { method: 'GET', url: `${ENV}/api/data/v9.2/WhoAmI`, body: null, includeHeaders: false, timeout: undefined, token: TOKEN },
    { method: 'POST', url: `${ENV}/api/data/v9.2/accounts`, body: { name: 'Contoso' }, includeHeaders: false, timeout: undefined, token: TOKEN },
  ], 'each passing call reaches the port once, with the final URL under the bound origin\'s Web API root and the run\'s token');
  sent.length = 0;
  for (const [refusedInput, field, why] of [
    [{ ...input, path: 'https://elsewhere.example/api/data/v9.2/WhoAmI' }, 'path', 'a foreign absolute URL'],
    [{ ...input, env: 'https://fabrikam.crm.dynamics.com' }, 'env', 'another environment than the bound one'],
    [{ ...input, path: 'api/data/v9.1/WhoAmI' }, 'path', 'a path outside the Web API root'],
    [{ ...input, path: '../../v9.1/WhoAmI' }, 'path', 'a path that climbs out of the Web API root'],
    // The input has no headers field: a caller header is an unknown property, which the safe answer reports without echoing its key.
    [{ ...input, headers: { Authorization: 'Bearer x' } }, '*', 'a caller header'],
    [{ ...input, method: 'DELETE', path: 'accounts(0f8fad5b-d9cb-469f-a165-70867728950e)' }, 'confirm', 'a DELETE without confirm'],
    [{ ...input, method: 'POST', path: 'accounts', body: { blob: 'x'.repeat(1024 * 1024) } }, 'body', 'a body over 1 MiB'],
    [{ ...input, method: 'FETCH' }, 'method', 'a method outside GET, POST, PATCH, PUT and DELETE'],
  ]) {
    const answer = await hosted.run({ op: 'dataverse.request', input: refusedInput });
    assert.equal(answer.ok, false, why);
    assert.equal(answer.error.code, CODES.INVALID_INPUT, why);
    assert.equal(answer.error.details.findings[0].path[0], field, why);
  }
  assert.deepEqual(sent, [], 'a refused request sends nothing');
});

// The teardown apply is a registered engine operation that changes the environment (it deletes), and hosting does not offer it: its
// cell is off, so a hosted request is refused by name before any port. The apply has not been verified against a live environment
// through a hosted transport, and turning the cell on is its own reviewed change.
test('hosting does not offer the teardown apply: it is a registered mutating operation whose hosting cell is off', () => {
  assert.equal(PROFILES.hosting.operations['app.teardown'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['app.teardown'], 'string');
  assert.deepEqual(codes(decide('hosting', 'app.teardown', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['app.teardown'], 'on');
  assert.equal(findOperation('app.teardown').mutates, true);
});

// The data fix is a registered engine operation that writes existing rows and keeps its plan and approval as private files in the app
// folder, under the app's build lease. Hosting does not offer it: a hosted request is refused by name before any port.
test('hosting does not offer the data fix: it is a registered mutating operation whose hosting cell is off', () => {
  assert.equal(PROFILES.hosting.operations['data.fix'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['data.fix'], 'string');
  assert.deepEqual(codes(decide('hosting', 'data.fix', {})), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['data.fix'], 'on');
  assert.equal(findOperation('data.fix').mutates, true);
});

// The sample-data insert hands the engine its rows by reference through the host's own port (environment.sampleRows), which no hosted host
// supplies, and WRITES rows: hosting does not offer it, and a hosted request is refused by name before any port. The plan of them is on:
// a hosted engine's reads the environment and writes nothing, and its rows are in the spec the policy judges.
test('hosting plans sample data and does not insert it: data.add is a registered mutating operation, and its cell is off', () => {
  assert.equal(PROFILES.hosting.operations['data.add'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['data.add'], 'string');
  assert.deepEqual(codes(decide('hosting', 'data.add', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.hosting.operations['data.plan'], 'on');
  assert.equal(decide('hosting', 'data.plan', spec()).allowed, true);
  for (const id of ['data.plan', 'data.add']) assert.equal(PROFILES.local.operations[id], 'on', id);
  assert.equal(findOperation('data.add').mutates, true);
  assert.equal(findOperation('data.plan').mutates, false);
});

// The solution settings operation imports a solution (it changes an environment) and its environment and files ports are the
// command line's own — pac, an az token, the package and settings file on the local disk, work folders removed when the process
// ends. No host supplies ports of that kind, so its hosting cell is off and a hosted request is refused by name before any port.
test('hosting does not offer the solution settings operation: it is a registered mutating operation whose hosting cell is off', () => {
  assert.equal(PROFILES.hosting.operations['solution.settings'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['solution.settings'], 'string');
  assert.deepEqual(codes(decide('hosting', 'solution.settings', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['solution.settings'], 'on');
  assert.equal(findOperation('solution.settings').mutates, true);
});

// The refusals are the profile's own cells: every operation hosting has 'later' or 'off' (engine/tests/hosted-scope.test.js pins each).
test('a plain spec is allowed for every request operation under every shipped profile, except one its profile does not have on', () => {
  for (const name of Object.keys(PROFILES)) {
    for (const operation of REQUEST_OPERATIONS) {
      const decision = decide(name, operation, spec());
      const off = PROFILES[name].operations[operation] !== 'on';
      assert.deepEqual({ name, operation, allowed: decision.allowed, refusals: codes(decision) }, { name, operation, allowed: !off, refusals: off ? ['NOT_ENABLED_IN_PROFILE'] : [] });
    }
  }
});

// One case per rule, and the rule that refuses it.
const RULE_CASES = [
  ['solutionRequired', 'HOSTED_SOLUTION_REQUIRED', spec({ solution: { publisherPrefix: 'contoso' } })],
  ['existingTableUnchanged', 'HOSTED_EXISTING_TABLE_MUTATION', spec({ entities: [{ schemaName: 'account', existing: true, vectorIcon: 'contoso_/icons/account.svg' }] })],
  ['existingTableUnchanged', 'HOSTED_EXISTING_TABLE_MUTATION', spec({ entities: [{ schemaName: 'account', existing: true, enrichDefaultViews: true }] })],
  ['existingTableUnchanged', 'HOSTED_EXISTING_TABLE_MUTATION', spec({ entities: [{ schemaName: 'account', existing: true, columns: [{ schemaName: 'contoso_score', visualization: 'Rating' }] }] })],
  // A style sheet: a type whose content no browser runs, so the case uses no webResources.script (a type a browser can run is that
  // feature, which hosting has `later`; the test below shows such a case is refused twice).
  ['inlineContent', 'HOSTED_INLINE_CONTENT_REQUIRED', spec({ webResources: [{ name: 'contoso_/styles/task.css', type: 'css', contentPath: 'task.css' }] })],
  ['sampleDataKeyed', 'HOSTED_SAMPLE_DATA_UNKEYED', spec({ sampleData: { contoso_task: [{ contoso_name: 'A' }, { contoso_notes: 'no name' }] } })],
  ['sampleDataBounded', 'HOSTED_SAMPLE_DATA_TOO_LARGE', spec({ sampleData: { contoso_task: Array.from({ length: 201 }, (_, i) => ({ contoso_name: `Task ${i}` })) } })],
  ['noAssignment', 'HOSTED_ASSIGNMENT_UNSUPPORTED', spec({ personas: [{ name: 'Coordinator', assignTo: { teams: [], users: [] } }] })],
  ['chartMeasurePrimaryCount', 'HOSTED_CHART_MEASURE_UNSUPPORTED', spec({ charts: [{ entity: 'contoso_task', name: 'Tasks by owner', measure: 'sum' }] })],
];

test('each finer rule refuses with its own code under hosting, and local refuses none of them', () => {
  assert.deepEqual([...new Set(RULE_CASES.map(([rule]) => rule))].sort(), [...RULES].sort(), 'a case for every rule');
  for (const [rule, code, s] of RULE_CASES) {
    const decision = deploy('hosting', 'app.build', s);
    assert.equal(decision.allowed, false, code);
    assert.equal(decision.code, code, code);
    assert.deepEqual(decision.refusals.map((r) => r.rule), [rule]);
    assert.ok(decision.refusals.every((r) => typeof r.message === 'string' && r.message.length > 0));
    assert.ok(!codes(decide('local', 'app.build', s)).includes(code), `local must not refuse ${code}`);
  }
});

test('a web resource a browser can run, given by its path, is refused twice under hosting: the inline-content rule first, then its feature', () => {
  // ruleRefusals run before the feature cells are read (request-policy.js decideRequest), so the order is fixed. A web resource with
  // no type is a script (the build reads a missing type as `js`); an SVG can carry a script too.
  for (const resource of [{ name: 'contoso_/scripts/task.js', contentPath: 'task.js' }, { name: 'contoso_/icons/task.svg', type: 'svg', contentPath: 'task.svg' }]) {
    const decision = deploy('hosting', 'app.build', spec({ webResources: [resource] }));
    assert.equal(decision.allowed, false);
    assert.deepEqual(decision.refusals.map((r) => [r.code, r.rule || r.details.feature]), [
      ['HOSTED_INLINE_CONTENT_REQUIRED', 'inlineContent'],
      ['NOT_ENABLED_IN_PROFILE', 'webResources.script'],
    ], JSON.stringify(resource));
    assert.deepEqual(codes(decide('local', 'app.build', spec({ webResources: [resource] }))), [], 'local refuses neither');
  }
});

test('each rule is switched by its own cell: off, it refuses nothing; on, it refuses only its own case', () => {
  for (const [rule, code, s] of RULE_CASES) {
    assert.equal(decideRequest(withRule(rule, 'off'), { operation: 'app.build', spec: s }).allowed, true, `${rule} off`);
    const onlyThis = clone(PROFILES.local);
    onlyThis.rules[rule] = 'on';
    assert.deepEqual(codes(decideRequest(onlyThis, { operation: 'app.build', spec: s })), [code], `${rule} alone`);
  }
  // A rule name the policy does not have switches nothing (and engine/policy.js refuses the profile that carries it).
  const unknown = clone(PROFILES.local);
  unknown.rules.pagesUnsupported = 'on';
  assert.equal(decideRequest(unknown, { operation: 'app.build', spec: spec({ pages: [{ key: 'home' }] }) }).allowed, true);
});

test('an AI row summary is refused only on an existing table the build selects, and the policy selects it from the spec itself', () => {
  const existing = (over = {}) => ({ schemaName: 'account', existing: true, ...over });
  const optIn = { summaries: { tables: { account: { enabled: true } } } };
  // The build's selection (contract/ai-candidates.js): an explicit opt-in, or a descriptive column under the default.
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing()], ai: optIn })).code, 'HOSTED_EXISTING_TABLE_MUTATION');
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing({ columns: [{ schemaName: 'contoso_notes' }] })], ai: {} })).code, 'HOSTED_EXISTING_TABLE_MUTATION');
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing()], ai: { summaries: { default: 'on' } } })).allowed, true, 'no descriptive column, not selected');
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing({ columns: [{ schemaName: 'contoso_notes' }] })], ai: { summaries: { tables: { account: { enabled: false } } } } })).allowed, true);
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing({ columns: [{ schemaName: 'contoso_notes' }] })] })).allowed, true, 'no ai section: nothing is selected');
  // A list a host supplies is no longer a fact the policy reads: it can neither hide a selected table nor add one.
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing()], ai: optIn }), { summaryTables: [] }).code, 'HOSTED_EXISTING_TABLE_MUTATION');
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existing()], ai: { summaries: { default: 'on' } } }), { summaryTables: ['account'] }).allowed, true);
  assert.equal(decide('local', 'app.plan', spec({ entities: [existing()], ai: optIn })).allowed, true, 'local holds no rule');
});

test('sample rows are bounded per table by count and by the length of the query that matches them', () => {
  const rows = (n, name = (i) => `Task ${i}`) => Array.from({ length: n }, (_, i) => ({ contoso_name: name(i) }));
  assert.equal(hostingAdd(spec({ sampleData: { contoso_task: rows(200) } })).allowed, true);
  assert.equal(hostingAdd(spec({ sampleData: { contoso_task: rows(201) } })).code, 'HOSTED_SAMPLE_DATA_TOO_LARGE');
  const long = rows(120, (i) => `${'x'.repeat(200)} ${i}`);
  assert.equal(hostingAdd(spec({ sampleData: { contoso_task: long } })).code, 'HOSTED_SAMPLE_DATA_TOO_LARGE');
  // A single-column alternate key every row fills is a key, whatever the primary name holds — when the spec declares its column, so
  // its type is known (a key on an undeclared column is no key: its lookup could be sent as quoted text against a number).
  const keyed = spec({ sampleData: { contoso_task: [{ contoso_code: 'T1' }, { contoso_code: 'T2' }] } });
  keyed.entities[0].alternateKeys = [{ columns: ['contoso_code'] }];
  keyed.entities[0].columns = [{ schemaName: 'contoso_code', type: 'Text' }];
  assert.equal(hostingAdd(keyed).allowed, true);
});

test('kinds are checked only against the list a server supplies, and every present kind it leaves out is named', () => {
  const s = spec({ views: [{ entity: 'contoso_task', name: 'Open' }], sampleData: { contoso_task: [{ contoso_name: 'A' }] } });
  assert.equal(deploy('hosting', 'app.plan', s).allowed, true);
  const refused = deploy('hosting', 'app.plan', s, { enabledKinds: ['entities'] });
  assert.deepEqual(codes(refused), ['HOSTED_KIND_NOT_ENABLED', 'HOSTED_KIND_NOT_ENABLED']);
  assert.deepEqual(refused.refusals.map((r) => r.details.kind), ['views', 'sampleData']);
  assert.equal(deploy('hosting', 'app.plan', s, { enabledKinds: [...KINDS] }).allowed, true);
});

test('the coarse switches refuse first: an operation or a feature the profile does not have on, and a rollout flag that is off', () => {
  const later = clone(HOSTING_OPEN);
  // app.build is on in HOSTING_OPEN, so this turns a cell off rather than restating one that is already off.
  later.operations['app.build'] = 'off';
  later.reasons['app.build'] = '[later] not offered here';
  const off = decideRequest(later, { operation: 'app.build', spec: spec({ solution: {} }) });
  assert.deepEqual({ code: off.code, refusals: codes(off) }, { code: 'NOT_ENABLED_IN_PROFILE', refusals: ['NOT_ENABLED_IN_PROFILE'] });
  assert.match(off.message, /not offered here/);

  const feature = deploy('hosting', 'app.build', spec({ environmentVariables: [{ schemaName: 'contoso_Region' }] }));
  assert.equal(feature.code, 'NOT_ENABLED_IN_PROFILE');
  assert.equal(feature.refusals[0].details.feature, 'environmentVariables');

  // A feature the profile has on behind a rollout flag (declared forms, on under local) is refused while its flag is off.
  const declaredForm = spec({ forms: [{ entity: 'contoso_task', name: 'Main', reconcile: 'declared' }] });
  const flag = decide('local', 'app.build', declaredForm, { rollout: {} });
  assert.equal(flag.code, 'FEATURE_DISABLED');
  assert.equal(decide('local', 'app.build', declaredForm, { rollout: { 'declared:forms': true } }).allowed, true);
});

test('generative pages are refused by their feature cell, by name, and only once', () => {
  const decision = deploy('hosting', 'app.plan', spec({ pages: [{ key: 'home' }] }));
  assert.deepEqual(codes(decision), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(decision.refusals[0].details.feature, 'pages');
  assert.match(decision.message, /'pages'.*'later' in the 'hosting' profile/);
});

test('validate, lint and render never refuse on features, rules or kinds, for any spec; reading an app back has no spec to refuse', () => {
  const s = spec({ solution: {}, pages: [{ key: 'home' }], webResources: [{ name: 'x', contentPath: 'x.js' }], customApis: [{ uniqueName: 'x' }] });
  for (const operation of ['spec.validate', 'spec.lint', 'spec.render']) {
    for (const value of [s, undefined, null, 'not a spec', [s]]) {
      const decision = decide('hosting', operation, value, { enabledKinds: [] });
      assert.equal(decision.allowed, true, `${operation} ${JSON.stringify(value)}`);
    }
  }
  assert.equal(decide('local', 'app.read', undefined).allowed, true);
  assert.deepEqual(codes(decide('hosting', 'app.read', undefined)), ['NOT_ENABLED_IN_PROFILE']);
});

test('a spec that is not an object is refused where there is something to read, and left to validation where there is not', () => {
  for (const value of [undefined, null, 'x', [spec()]]) {
    assert.equal(deploy('hosting', 'app.build', value).code, 'SPEC_NOT_OBJECT');
    assert.equal(decide('local', 'app.build', value, { enabledKinds: ['entities'] }).code, 'SPEC_NOT_OBJECT');
    assert.equal(decide('local', 'app.build', value).allowed, true);
  }
});

test('an unknown operation is refused by name, and a profile not in the one schema is a defect that names the fix', () => {
  assert.equal(decide('hosting', 'app.frobnicate', spec()).code, 'UNKNOWN_OPERATION');
  // The schema before there was one: the request policy's cells nested under a key nothing reads.
  const nested = { name: 'nested', operations: {}, features: {}, reasons: {}, requestPolicy: { operations: {}, rules: {} } };
  assert.throws(() => decideRequest(nested, { operation: 'app.plan', spec: spec() }), /no rules section.*top level/);
  for (const name of Object.keys(PROFILES)) {
    const profile = PROFILES[name];
    assert.deepEqual(Object.keys(profile.rules).sort(), [...RULES].sort(), name);
    assert.deepEqual(Object.keys(profile.operations).sort(), [...REQUEST_OPERATIONS, ...OPERATION_VARIANTS].sort(), name);
  }
});

test('rows into a table the app does not create are allowed with a warning that a teardown leaves them', () => {
  const s = spec({ entities: [{ schemaName: 'account', existing: true, primaryAttribute: { schemaName: 'name' } }], sampleData: { account: [{ name: 'Fabrikam' }] } });
  const decision = hostingAdd(s);
  assert.equal(decision.allowed, true);
  // A notice is engine-owned: a fixed message, and the table's position among the sampleData keys and the row count as typed details.
  assert.deepEqual(decision.notices.map((n) => [n.code, n.details]), [['TEARDOWN_LEAVES_ROWS', { section: 'sampleData', index: 0, rows: 1 }]]);
  assert.match(decision.warnings.join('\n'), /does not create, so tearing the app down leaves them/);
  assert.ok(!decision.warnings.join('\n').includes('account'), 'no caller value in the text');
});

test('the decision is pure: it leaves its inputs as they were and gives the same answer in a bare context', () => {
  const s = spec({ pages: [{ key: 'home' }], sampleData: { contoso_task: [{ contoso_notes: 'x' }] } });
  const before = JSON.stringify(s);
  const here = deploy('hosting', 'app.build', s, { enabledKinds: ['entities'] });
  assert.equal(JSON.stringify(s), before);
  const { exports } = loadBare({ policy: 'contract/request-policy.js' });
  const there = exports.policy.decideRequest(HOSTING_OPEN, { operation: 'app.build', spec: s, enabledKinds: ['entities'] });
  assert.deepEqual(JSON.parse(JSON.stringify(there)), JSON.parse(JSON.stringify(here)));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The same requests through the engine, as far as admission: createEngine(…, { services: SERVICES, profile: 'local' }).run(), and under
// hosting createEngineWithProfile(…, HOSTING_OPEN, { services: SERVICES }).run(). The ports record every
// touch and then throw, so a request admitted reaches its implementation (and fails there, OPERATION_FAILED, having touched a port),
// and a refused one touches nothing. Only app.plan of the deployment operations is registered, so the recorded requests run as it.

function recordingPorts() {
  const touched = [];
  const trap = (label) => new Proxy({}, { get(_, prop) { touched.push(`${label}.${String(prop)}`); throw new Error(`port touched: ${label}.${String(prop)}`); } });
  const ports = { legacy: trap('legacy') };
  for (const c of CAPABILITIES) ports[c] = trap(c);
  return { ports, touched };
}

async function admit(profile, request, perCall = {}) {
  const { ports, touched } = recordingPorts();
  const envelope = await createEngineWithProfile(ports, UNDER[profile], { services: SERVICES, capabilities: [...CAPABILITIES, 'legacy'] }).run(request, perCall);
  return { envelope, touched };
}
const plan = (s) => ({ op: 'app.plan', input: { spec: s, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } });
// The engine's code for a pure decision (policy.js gate() documents the mapping).
const engineCode = (decision) => {
  if (decision.allowed) return 'ADMITTED';
  if (['NOT_ENABLED_IN_PROFILE', 'FEATURE_DISABLED'].includes(decision.code)) return decision.code;
  if (['SPEC_NOT_OBJECT', 'SPEC_MALFORMED', 'REQUEST_MALFORMED'].includes(decision.code)) return CODES.INVALID_INPUT;
  return CODES.POLICY_REFUSED;
};

test('through run() under hosting, every recorded request gets the decision the pure function gives, refused before any port', async () => {
  // The feature cells these requests reach, each pinned as written: a planned feature 'later', a developer's one 'off'.
  // [cell, reason, the message the caller reads]
  const NOT_ENABLED_CELLS = {
    pages: ['later', '[later] generative pages need service support that is pending',
      "the App Spec uses 'pages' (generative pages), which is 'later' in the 'hosting' profile: [later] generative pages need service support that is pending"],
    customApis: ['off', '[pro-dev] a custom API is server logic a developer registers, not something a maker builds in the service',
      "the App Spec uses 'customApis' (Custom APIs (protected configuration)), which is 'off' in the 'hosting' profile: [pro-dev] a custom API is server logic a developer registers, not something a maker builds in the service"],
  };
  const recorded = [
    ['plain', spec(), {}],
    ...RULE_CASES.map(([rule, , s]) => [rule, s, {}]),
    ['pages', spec({ pages: [{ key: 'home', name: 'Home' }] }), {}],
    ['customApis', spec({ customApis: [{ uniqueName: 'contoso_Do' }] }), {}],
    ['pages and no solution name', spec({ solution: { publisherPrefix: 'contoso' }, pages: [{ key: 'home' }] }), {}],
    ['summary on an existing table', spec({ entities: [{ schemaName: 'account', existing: true }], ai: { summaries: { tables: { account: { enabled: true } } } } }), {}],
    ['summary on an existing table, a host list hiding it', spec({ entities: [{ schemaName: 'account', existing: true }], ai: { summaries: { tables: { account: { enabled: true } } } } }), { summaryTables: [] }],
    ['summary elsewhere', spec({ entities: [{ schemaName: 'account', existing: true }], ai: { summaries: { default: 'on' } } }), {}],
    ['kinds', spec({ views: [{ entity: 'contoso_task', name: 'Open' }], sampleData: { contoso_task: [{ contoso_name: 'A' }] } }), { enabledKinds: ['entities'] }],
    ['all kinds', spec({ views: [{ entity: 'contoso_task', name: 'Open' }] }), { enabledKinds: [...KINDS] }],
    ['existing-table rows', spec({ entities: [{ schemaName: 'account', existing: true, primaryAttribute: { schemaName: 'name' } }], sampleData: { account: [{ name: 'Fabrikam' }] } }), {}],
    ['not an object', 'not a spec', {}],
  ];
  const differ = [];
  const reached = new Set();
  for (const [label, s, perCall] of recorded) {
    const pure = deploy('hosting', 'app.plan', s, perCall);
    const { envelope, touched } = await admit('hosting', plan(s), perCall);
    const got = envelope.error.code === CODES.OPERATION_FAILED ? 'ADMITTED' : envelope.error.code;
    if (got !== engineCode(pure)) differ.push(`${label}: run ${got}, pure ${pure.code || 'allowed'}`);
    if (got === 'ADMITTED') {
      assert.ok(touched.length > 0, `${label} reached its implementation`);
      continue;
    }
    assert.deepEqual(touched, [], `${label} touched no port`);
    assert.equal(envelope.error.outcome, 'nothing', label);
    if (got === CODES.POLICY_REFUSED) {
      assert.deepEqual(envelope.error.details.refusals.map((r) => r.code), codes(pure), label);
      assert.equal(envelope.error.details.profile, 'hosting');
    }
    if (got === 'NOT_ENABLED_IN_PROFILE') {
      const feature = pure.refusals[0].details.feature;
      assert.ok(Object.hasOwn(NOT_ENABLED_CELLS, feature), `${label}: ${feature} has no pinned cell`);
      const [cell, reason, message] = NOT_ENABLED_CELLS[feature];
      reached.add(feature);
      assert.deepEqual([envelope.error.details.feature, envelope.error.details.cell, envelope.error.details.reason], [feature, cell, reason], label);
      assert.equal(envelope.error.message, message, label);
    }
  }
  assert.deepEqual(differ, []);
  assert.deepEqual([...reached].sort(), Object.keys(NOT_ENABLED_CELLS).sort());
});

test('through run(), the summary tables are selected from the admitted spec: a host list neither hides nor adds one', async () => {
  const s = spec({ entities: [{ schemaName: 'account', existing: true }], ai: { summaries: { tables: { account: { enabled: true } } } } });
  for (const perCall of [{}, { summaryTables: [] }, { summaryTables: 'not even a list' }]) {
    const { envelope, touched } = await admit('hosting', plan(s), perCall);
    assert.equal(envelope.error.code, CODES.POLICY_REFUSED, JSON.stringify(perCall));
    assert.deepEqual(envelope.error.details.refusals.map((r) => [r.code, r.details]),
      [['HOSTED_EXISTING_TABLE_MUTATION', { section: 'entities', index: 0, aspect: 'ai-summary' }]]);
    assert.deepEqual(touched, []);
  }
  const unselected = spec({ entities: [{ schemaName: 'account', existing: true }], ai: { summaries: { default: 'on' } } });
  assert.equal((await admit('hosting', plan(unselected), { summaryTables: ['account'] })).envelope.error.code, CODES.OPERATION_FAILED, 'admitted');
  assert.equal((await admit('local', plan(s))).envelope.error.code, CODES.OPERATION_FAILED, 'local holds no rule');
});

test('through run(), authoring operations never refuse on a deployment feature, a rule or a kind, under either profile', async () => {
  const s = spec({ solution: {}, pages: [{ key: 'home' }], customApis: [{ uniqueName: 'x' }], environmentVariables: [{ schemaName: 'contoso_X' }],
    webResources: [{ name: 'contoso_/x.js', contentPath: 'x.js' }], ai: { summaries: { default: 'on' } } });
  const requests = [
    { op: 'spec.validate', input: { spec: s } },
    { op: 'spec.lint', input: { spec: s, appDir: 'app' } },
    { op: 'spec.render', input: { view: 'app', spec: s } },
    { op: 'spec.validate', input: { spec: 'not a spec' } },
  ];
  // The three run in the engine itself, so reaching the implementation is an answer, not a port touched: validate and render answer,
  // and lint, given an app folder, asks the files port its one question under local (the recording port throws, so the run fails
  // there). Under hosting, the app-folder variant is a profile cell that is off: a refusal by name, not a rule, before any port.
  for (const profile of ['hosting', 'local']) {
    for (const request of requests) {
      const { envelope, touched } = await admit(profile, request, { enabledKinds: [] });
      if (request.op === 'spec.lint' && profile === 'hosting') {
        assert.equal(envelope.error.code, CODES.NOT_ENABLED_IN_PROFILE, `${profile} ${request.op}: ${envelope.error.message}`);
        assert.equal(envelope.error.details.variant, 'spec.lint.appDir');
        assert.deepEqual(touched, [], `${profile} ${request.op} reached no port`);
      } else if (request.op === 'spec.lint') {
        assert.equal(envelope.error.code, CODES.OPERATION_FAILED, `${profile} ${request.op}: ${envelope.error.message}`);
        assert.ok(touched.length > 0, `${profile} ${request.op} reached the files port`);
      } else {
        assert.equal(envelope.ok, true, `${profile} ${request.op}: ${envelope.error && envelope.error.message}`);
        assert.deepEqual(touched, [], `${profile} ${request.op} needs no port`);
      }
    }
  }
});

test('through run() under local, no rule refuses, and the kinds a host supplies are still checked', async () => {
  for (const [, , s] of RULE_CASES) assert.equal((await admit('local', plan(s))).envelope.error.code, CODES.OPERATION_FAILED);
  const s = spec({ views: [{ entity: 'contoso_task', name: 'Open' }] });
  const { envelope, touched } = await admit('local', plan(s), { enabledKinds: ['entities'] });
  assert.equal(envelope.error.code, CODES.POLICY_REFUSED);
  assert.deepEqual(envelope.error.details.refusals.map((r) => [r.rule, r.code]), [['enabledKinds', 'HOSTED_KIND_NOT_ENABLED']]);
  assert.deepEqual(touched, []);
});

// Sections of the wrong shape. Under hosting the policy holds them to the shape before it traverses them, so
// the answer is INVALID_INPUT with structured findings and no port touched — never a TypeError out of admission. Under local no rule
// is on, so the policy does not traverse the spec at all and the request reaches its implementation, which answers as it always did.
const MALFORMED_CASES = [
  ['webResources is an object', spec({ webResources: {} }), [{ code: 'section-malformed', path: ['spec', 'webResources'] }]],
  ['entities is an object and sampleData names a table', spec({ entities: {}, sampleData: { task: [] } }), [{ code: 'section-malformed', path: ['spec', 'entities'] }]],
  ['customApis is null', spec({ customApis: null }), [{ code: 'section-malformed', path: ['spec', 'customApis'] }]],
  ['pages is an object', spec({ pages: {} }), [{ code: 'section-malformed', path: ['spec', 'pages'] }]],
  ['a table of sample rows is not a list', spec({ sampleData: { contoso_task: {} } }), [{ code: 'section-malformed', path: ['spec', 'sampleData'] }]],
  ['solution.uniqueName is an object', spec({ solution: { uniqueName: { name: 'x' } } }), [{ code: 'wrong-type', path: ['spec', 'solution', 'uniqueName'] }]],
];

test('a section of the wrong shape is invalid input under hosting, before any port, and under local reaches the validator untouched', async () => {
  for (const [label, s, findings] of MALFORMED_CASES) {
    assert.equal(deploy('hosting', 'app.plan', s).code, 'SPEC_MALFORMED', label);
    const hosted = await admit('hosting', plan(s));
    assert.equal(hosted.envelope.error.code, CODES.INVALID_INPUT, `${label}: ${hosted.envelope.error.message}`);
    assert.deepEqual(hosted.envelope.error.details.findings, findings, label);
    assert.deepEqual(hosted.touched, [], label);

    const pure = decide('local', 'app.plan', s);
    assert.deepEqual([pure.allowed, pure.warnings, pure.notices], [true, [], []], `${label}: local decides nothing about the shape`);
    const local = await admit('local', plan(s));
    assert.equal(local.envelope.error.code, CODES.OPERATION_FAILED, `${label}: local reaches the build (${local.envelope.error.message})`);
    assert.ok(local.touched.length > 0, label);
  }
});

test('a sample key the seed query cannot encode (a lone surrogate) is a typed finding, never a throw, in decideRequest and run()', async () => {
  // JSON.parse('"\\ud800"') is a valid string with a lone UTF-16 surrogate, which encodeURIComponent refuses with a URIError.
  const lone = JSON.parse('"Task \\ud800"');
  const s = spec({ sampleData: { contoso_task: [{ contoso_name: 'Task 1' }, { contoso_name: lone }] } });
  const pure = hostingAdd(s);
  assert.equal(pure.code, 'SPEC_MALFORMED');
  assert.deepEqual(pure.refusals[0].details.findings, [{ code: 'unencodable', path: ['sampleData', 'contoso_task', 1] }]);
  const hosted = await admit('hosting', plan(s));
  assert.equal(hosted.envelope.error.code, CODES.INVALID_INPUT, hosted.envelope.error.message);
  assert.deepEqual(hosted.envelope.error.details.findings, [{ code: 'unencodable', path: ['spec', 'sampleData', '*', 1] }]);
  assert.deepEqual(hosted.touched, []);
  // A value that is not in the key column is not part of the query, and a well-formed pair is encoded as usual.
  assert.equal(hostingAdd(spec({ sampleData: { contoso_task: [{ contoso_name: 'Task 1', contoso_note: lone }] } })).allowed, true);
  assert.equal(hostingAdd(spec({ sampleData: { contoso_task: [{ contoso_name: 'Task \u{1F600}' }] } })).allowed, true);
  // Under local no rule is on: the policy does not read the rows at all.
  assert.equal(decide('local', 'data.add', s).allowed, true);
});

test('generated: every string the policy encodes or coerces, given a lone surrogate or a non-scalar, is a finding, never a throw', async () => {
  // The positions the sample-row rules put through String() or encodeURIComponent (request-policy.js seedQueryLength): the key
  // column's name — the primary name column, or a single-column alternate key — and each row's value in that column. Each is
  // given every hostile value; decideRequest must answer a typed finding and run() INVALID_INPUT, with nothing dispatched.
  const lone = JSON.parse('"x\\ud800"');
  let toStringCalls = 0;
  const hostile = [
    ['a lone surrogate', lone],
    ['a lone low surrogate', JSON.parse('"\\udc00y"')],
    ['an object', { a: 1 }],
    ['an array', ['Task 1']],
    ['an object with its own toString', { toString() { toStringCalls += 1; return 'Task 1'; } }],
    ['an object whose toString throws', { toString() { throw new Error('coerced'); } }],
  ];
  const keyed = (column) => ({ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name' }, columns: [{ schemaName: column, type: 'Text' }], alternateKeys: [{ columns: [column] }] });
  const positions = [
    // the value in the primary name column
    { name: 'the primary key value', build: (v) => spec({ sampleData: { contoso_task: [{ contoso_name: 'Task 1' }, { contoso_name: v }] } }), path: ['sampleData', 'contoso_task', 1], strings: true, values: true },
    // the value in a single-column alternate key
    { name: 'the alternate key value', build: (v) => spec({ entities: [keyed('contoso_code')], sampleData: { contoso_task: [{ contoso_code: 'A', contoso_name: 'n' }, { contoso_code: v, contoso_name: 'm' }] } }), path: ['sampleData', 'contoso_task', 1], strings: true, values: true },
    // the primary name column's own name, when it is the key
    { name: 'the primary column name', build: (v) => spec({ entities: [{ schemaName: 'contoso_task', primaryAttribute: { schemaName: v }, columns: [] }], sampleData: { contoso_task: [{ [String(v).toLowerCase()]: 'Task 1' }] } }), path: ['entities', 0, 'primaryAttribute'], strings: true },
    // an alternate key column's own name, when it is the key
    { name: 'the alternate key column name', build: (v) => spec({ entities: [keyed(v)], sampleData: { contoso_task: [{ [String(v).toLowerCase()]: 'A', contoso_name: 'n' }] } }), path: ['entities', 0, 'alternateKeys', 0], strings: true },
  ];
  for (const position of positions) {
    for (const [label, value] of hostile) {
      const isString = typeof value === 'string';
      if (isString ? !position.strings : !position.values) continue;
      const s = position.build(value);
      const what = `${position.name}: ${label}`;
      let pure;
      assert.doesNotThrow(() => { pure = hostingAdd(s); }, what);
      assert.equal(pure.code, 'SPEC_MALFORMED', what);
      assert.deepEqual(pure.refusals[0].details.findings, [{ code: isString ? 'unencodable' : 'wrong-type', path: position.path }], what);
      if (label.includes('toString')) continue; // a function is not plain data: run() refuses it at its snapshot, before the policy
      const hosted = await admit('hosting', plan(s));
      assert.equal(hosted.envelope.error.code, CODES.INVALID_INPUT, `${what}: ${hosted.envelope.error.message}`);
      assert.deepEqual(hosted.touched, [], what);
    }
  }
  assert.equal(toStringCalls, 0, 'the policy never coerced a caller\'s object');
  // Under local no rule is on: none of these is read.
  for (const position of positions) assert.equal(decide('local', 'data.add', position.build(lone)).allowed, true, position.name);
});

test('an authoring operation answers a malformed spec through its validator, under either profile', async () => {
  for (const profile of ['hosting', 'local']) {
    for (const [label, s] of MALFORMED_CASES) {
      const { envelope, touched } = await admit(profile, { op: 'spec.validate', input: { spec: s } });
      assert.equal(envelope.ok, true, `${profile} ${label}: ${envelope.error && envelope.error.message}`);
      assert.equal(envelope.result.ok, false, `${profile} ${label}: the validator finds it invalid`);
      assert.ok(envelope.result.errors.count > 0, `${profile} ${label} names what is wrong`);
      assert.deepEqual(touched, [], `${profile} ${label}`);
    }
  }
});

test('a whitespace solution name is no name, and a present ai section, even empty, is used', () => {
  assert.deepEqual(codes(deploy('hosting', 'app.plan', spec({ solution: { uniqueName: '   ' } }))), ['HOSTED_SOLUTION_REQUIRED']);
  // `ai: {}` turns the app's AI settings on, so it is a use of `ai`, and under hosting the build's table selection is checked for it.
  assert.ok(featureKeys(spec({ ai: {} })).includes('ai'));
  assert.ok(!featureKeys(spec({ ai: null })).includes('ai'));
  assert.equal(deploy('hosting', 'app.plan', spec({ ai: {} })).allowed, true, 'the one table is the app\'s own');
  const existingNotes = { schemaName: 'account', existing: true, columns: [{ schemaName: 'contoso_notes' }] };
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existingNotes], ai: {} })).code, 'HOSTED_EXISTING_TABLE_MUTATION');
  assert.equal(deploy('hosting', 'app.plan', spec({ entities: [existingNotes], ai: null })).allowed, true);
});

test('a present, empty environmentVariables list is nothing to build: hosting allows it, and refuses the section once it has an entry', async () => {
  // The build activates a list section by its entries (sdk-build.js iterates them); [] declares none, so nothing protected is made.
  assert.ok(!featureKeys(spec({ environmentVariables: [] })).includes('environmentVariables'));
  assert.equal(deploy('hosting', 'app.build', spec({ environmentVariables: [] })).allowed, true);
  const { envelope } = await admit('hosting', plan(spec({ environmentVariables: [] })));
  assert.notEqual(envelope.error && envelope.error.code, CODES.NOT_ENABLED_IN_PROFILE);
  assert.equal(deploy('hosting', 'app.build', spec({ environmentVariables: [{ schemaName: 'contoso_X' }] })).code, 'NOT_ENABLED_IN_PROFILE');
  assert.equal(deploy('hosting', 'app.build', spec({ environmentVariables: {} })).code, 'SPEC_MALFORMED', 'a present value of the wrong type');
});

test('per-call facts of the wrong shape are a malformed request, named by the fact', async () => {
  for (const [extra, path] of [[{ enabledKinds: 'entities' }, 'enabledKinds'], [{ enabledKinds: [1] }, 'enabledKinds']]) {
    const pure = deploy('hosting', 'app.plan', spec(), extra);
    assert.equal(pure.code, 'REQUEST_MALFORMED');
    assert.deepEqual(pure.refusals[0].details.findings, [{ code: 'wrong-type', path: [path] }]);
    const { envelope, touched } = await admit('hosting', plan(spec()), extra);
    assert.equal(envelope.error.code, CODES.INVALID_INPUT);
    assert.deepEqual(touched, []);
  }
});

// Hosting has command bars themselves 'later' (their writer sends several requests per button), so there every command is refused by
// the commands cell, and a keyed one by its managed cell as well. The managed path is its own cell: over a copy with commands on, an
// unkeyed command is allowed and a keyed one is refused by the managed cell alone.
test('keyed commands take the managed path: on under local, later under hosting, where commands themselves are later', async () => {
  const commandsOn = clone(HOSTING_OPEN);
  commandsOn.features.commands = 'on';
  delete commandsOn.reasons.commands;
  const unkeyed = spec({ commands: [{ entity: 'contoso_task', label: 'Go', onClick: { library: 'contoso_/x.js', function: 'go' } }] });
  const keyed = spec({ commands: [{ entity: 'contoso_task', key: 'go', label: 'Go' }] });
  const nested = spec({ commands: [{ entity: 'contoso_task', label: 'More', children: [{ label: 'Go', key: 'go' }] }] });
  assert.ok(!featureKeys(unkeyed).includes('commands.managed'));
  for (const s of [keyed, nested]) {
    assert.ok(featureKeys(s).includes('commands.managed'));
    assert.equal(decide('local', 'app.plan', s).allowed, true);
    const pure = deploy('hosting', 'app.plan', s);
    assert.deepEqual(pure.refusals.map((r) => [r.code, r.details.feature]), [['NOT_ENABLED_IN_PROFILE', 'commands'], ['NOT_ENABLED_IN_PROFILE', 'commands.managed']]);
    const { envelope, touched } = await admit('hosting', plan(s));
    assert.equal(envelope.error.code, 'NOT_ENABLED_IN_PROFILE');
    assert.equal(envelope.error.details.feature, 'commands');
    assert.deepEqual(touched, []);
    const managed = decideRequest(commandsOn, { operation: 'app.plan', spec: s });
    assert.deepEqual(managed.refusals.map((r) => [r.code, r.details.feature, r.details.cell]), [['NOT_ENABLED_IN_PROFILE', 'commands.managed', 'later']]);
  }
  assert.deepEqual(deploy('hosting', 'app.plan', unkeyed).refusals.map((r) => [r.code, r.details.feature]), [['NOT_ENABLED_IN_PROFILE', 'commands']]);
  assert.equal(decideRequest(commandsOn, { operation: 'app.plan', spec: unkeyed }).allowed, true);
});

test('the pure decision derives the features from the spec itself, as run() does: a caller cannot narrow them', async () => {
  const s = spec({ views: [{ entity: 'contoso_task', name: 'Open', reconcile: 'declared' }] });
  for (const extra of [{}, { featuresUsed: [] }, { featuresUsed: [{ key: 'app' }] }]) {
    const pure = deploy('hosting', 'app.plan', s, extra);
    assert.deepEqual(pure.refusals.map((r) => [r.code, r.details.feature]), [['NOT_ENABLED_IN_PROFILE', 'views.declared']], JSON.stringify(extra));
  }
  const ports = { files: planFiles({ build: async () => assert.fail('a refused plan was dispatched') }) };
  const envelope = await createEngineWithProfile(ports, HOSTING_OPEN, { services: SERVICES, capabilities: [...CAPABILITIES] }).run(plan(s));
  assert.equal(envelope.error.code, 'NOT_ENABLED_IN_PROFILE');
  assert.equal(envelope.error.details.feature, 'views.declared');
});

test('the warnings and notices run() returns are the ones the pure decision gives, rebuilt from their codes', async () => {
  // A files port whose build phases answer the plan, so an admitted run settles ok and carries the policy's notices.
  const cases = [
    ['plain', spec(), {}],
    ['existing-table rows', spec({ entities: [{ schemaName: 'account', existing: true, primaryAttribute: { schemaName: 'name' } }], sampleData: { account: [{ name: 'Fabrikam' }] } }), {}],
    ['declared view under local', spec({ views: [{ entity: 'contoso_task', name: 'Open', reconcile: 'declared' }] }), {}],
    ['createIdentity under local', spec({ createIdentity: 'stable-v1' }), {}],
  ];
  for (const profile of ['hosting', 'local']) {
    for (const [label, s, perCall] of cases) {
      const pure = deploy(profile, 'app.plan', s, perCall);
      // Every declared capability bound to an inert port: the engine checks a declared one is bound before it dispatches.
      const ports = { ...Object.fromEntries(CAPABILITIES.map((c) => [c, {}])), files: planFiles({ build: async () => ({ ok: true, phases: [] }) }) };
      const engine = createEngineWithProfile(ports, UNDER[profile], { services: SERVICES, capabilities: [...CAPABILITIES] });
      const envelope = await engine.run(plan(s), perCall);
      if (!pure.allowed) {
        assert.equal(envelope.ok, false, `${profile} ${label}`);
        assert.equal(engineCode(pure), envelope.error.code, `${profile} ${label}`);
        continue;
      }
      assert.equal(envelope.ok, true, `${profile} ${label}: ${envelope.error && envelope.error.message}`);
      assert.deepEqual((envelope.policyNotices || []).map((n) => [n.code, n.details]), pure.notices.map((n) => [n.code, n.details]), `${profile} ${label}`);
      // The policy's warnings are its notices' messages; the envelope returns them once, as the declared policyNotices field.
      assert.deepEqual((envelope.policyNotices || []).map((n) => n.message), pure.warnings, `${profile} ${label}`);
    }
  }
});

// The built-in operation listing asks the environment nothing, but it is offered only behind the dataverse-operations feature flag,
// which the command line reads from its own process environment; no host carries that switch, so its hosting cell is off and a hosted
// request is refused by name. It changes nothing.
test('hosting does not offer the built-in Dataverse operation listing: its hosting cell is off, and it is read-only', () => {
  assert.equal(PROFILES.hosting.operations['dataverseOperation.list'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['dataverseOperation.list'], 'string');
  assert.deepEqual(codes(decide('hosting', 'dataverseOperation.list', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['dataverseOperation.list'], 'on');
  assert.equal(findOperation('dataverseOperation.list').mutates, false);
});

// The create of a connection reference runs over an az token and a maker SDK workspace on the local disk, which no host binds, so its
// hosting cell is off and a hosted request is refused by name. It changes the environment.
test('hosting does not offer the create of a connection reference: its hosting cell is off, and it changes the environment', () => {
  assert.equal(PROFILES.hosting.operations['connectionReference.create'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['connectionReference.create'], 'string');
  assert.deepEqual(codes(decide('hosting', 'connectionReference.create', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['connectionReference.create'], 'on');
  assert.equal(findOperation('connectionReference.create').mutates, true);
});

// Configuration recovery runs over the maker's app workspace, its create receipt and build lease on the local disk and an az token, which
// no host binds, so its hosting cell is off and a hosted request is refused by name. It changes the workspace's receipt.
test('hosting does not offer configuration recovery: its hosting cell is off, and it changes the workspace', () => {
  assert.equal(PROFILES.hosting.operations['configuration.recover'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['configuration.recover'], 'string');
  assert.deepEqual(codes(decide('hosting', 'configuration.recover', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['configuration.recover'], 'on');
  assert.equal(findOperation('configuration.recover').mutates, true);
});

// Provisioning tables runs over an az token and two maker SDK workspaces on the local disk, which no host binds, so its hosting cell is
// off and a hosted request is refused by name. With `apply` it changes the environment.
test('hosting does not offer table provisioning: its hosting cell is off, and it changes the environment', () => {
  assert.equal(PROFILES.hosting.operations['entities.provision'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['entities.provision'], 'string');
  assert.deepEqual(codes(decide('hosting', 'entities.provision', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['entities.provision'], 'on');
  assert.equal(findOperation('entities.provision').mutates, true);
});

// Creating an app runs over an az token and maker SDK workspaces on the local disk (the app's and the page backend's), which no host
// binds, so its hosting cell is off and a hosted request is refused by name. It changes the environment.
test('hosting does not offer the create of an app: its hosting cell is off, and it changes the environment', () => {
  assert.equal(PROFILES.hosting.operations['app.create'], 'off');
  assert.equal(typeof PROFILES.hosting.reasons['app.create'], 'string');
  assert.deepEqual(codes(decide('hosting', 'app.create', spec())), ['NOT_ENABLED_IN_PROFILE']);
  assert.equal(PROFILES.local.operations['app.create'], 'on');
  assert.equal(findOperation('app.create').mutates, true);
});
