'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The engine services (engine/services.js): what an operation needs beyond its input and its ports — the host's URL parser and the
// running plugin's version — given once, at construction, and declared by each operation that needs them.
//
//   - a run that needs a service the host did not give is refused at admission, by name (SERVICE_UNAVAILABLE), before anything is
//     dispatched: a spec is never told it is wrong because the host could not judge it;
//   - an operation, or a view of one, that needs no service runs without any;
//   - describe() does not offer an operation whose own services are missing, and says which views of one need a missing service;
//   - a service is checked when the engine is made: a version the contract cannot read is the host's defect, not a run's finding;
//   - the context an operation is handed is frozen and holds only what its descriptor declares.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine, CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { planFiles } = require('./helpers/plan-files.js');

const url = Object.freeze({ parse: nodeUrlFacts });
const SERVICES = Object.freeze({ url, facts: { pluginVersion: '2.25.0' } });
const spec = (over = {}) => ({
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  ...over,
});

const NEEDING = [
  ['spec.validate', { spec: spec() }],
  ['spec.lint', { spec: spec() }],
  ['spec.render', { spec: spec(), view: 'form' }],
];

test('a run that needs a missing engine service is refused at admission, by name, under both profiles and both diagnostics', async () => {
  const cases = [
    ['no services', undefined, 'url'],
    ['no parser', { facts: { pluginVersion: '2.25.0' } }, 'url'],
    ['no version', { url }, 'facts'],
    ['an unreadable version', { url, facts: { pluginVersion: null } }, 'facts'],
  ];
  for (const [label, services, missing] of cases) {
    for (const [profile, diagnostics] of [['local', 'full'], ['local', 'safe'], ['hosting', 'safe']]) {
      for (const [op, input] of NEEDING) {
        const what = `${label} ${profile}/${diagnostics} ${op}`;
        const envelope = await createEngine({}, { profile, diagnostics, services }).run({ op, input });
        assert.equal(envelope.ok, false, what);
        assert.equal(envelope.result, null, what);
        assert.equal(envelope.error.code, CODES.SERVICE_UNAVAILABLE, `${what}: ${JSON.stringify(envelope.error)}`);
        assert.equal(envelope.error.message, `operation '${op}' needs the '${missing}' engine service, which this host did not supply`, what);
        assert.deepEqual(envelope.error.details, { operation: op, service: missing }, what);
        assert.equal(envelope.error.outcome, 'nothing', what);
        assert.equal(envelope.error.retry, false, what);
      }
    }
  }
});

test('the refusal comes after the profile and before dispatch: a refused variant wins, and no port is read', async () => {
  const reads = [];
  const ports = new Proxy({}, { get(t, key) { reads.push(String(key)); return undefined; } });
  const hosted = await createEngine(ports, { profile: 'hosting', capabilities: ['files'] }).run({ op: 'spec.lint', input: { spec: spec(), appDir: 'app' } });
  assert.equal(hosted.error.code, CODES.NOT_ENABLED_IN_PROFILE, 'the profile decides first');
  const local = await createEngine(ports, { profile: 'local', capabilities: ['files'] }).run({ op: 'spec.lint', input: { spec: spec(), appDir: 'app' } });
  assert.equal(local.error.code, CODES.SERVICE_UNAVAILABLE);
  // Each engine took the host's redactor as it was made; neither refusal read a port.
  assert.deepEqual(reads, ['redact', 'redact'], 'refused before any port (the files binding) is read');
});

test('a view that needs no service runs without any: the app preview and the design document', async () => {
  for (const profile of ['local', 'hosting']) {
    for (const view of ['app', 'doc']) {
      const envelope = await createEngine({}, { profile }).run({ op: 'spec.render', input: { spec: spec(), view } });
      assert.equal(envelope.ok, true, `${profile} ${view}: ${JSON.stringify(envelope.error)}`);
      assert.equal(envelope.result.view, view);
    }
  }
});

test('describe() offers no operation whose own services are missing, and names the views of one that need a missing service', () => {
  const ids = (engine) => engine.describe().operations.map((op) => op.id);
  for (const profile of ['local', 'hosting']) {
    const full = createEngine({}, { profile, capabilities: [...CAPABILITIES], services: SERVICES });
    assert.ok(['spec.validate', 'spec.lint', 'spec.render'].every((id) => ids(full).includes(id)), profile);
    assert.ok(full.describe().operations.every((op) => !('missingServices' in op)), `${profile}: nothing missing, nothing said`);
    const bare = createEngine({}, { profile, capabilities: [...CAPABILITIES] });
    assert.ok(!ids(bare).includes('spec.validate') && !ids(bare).includes('spec.lint'), `${profile}: ${ids(bare)}`);
    const render = bare.describe().operations.find((op) => op.id === 'spec.render');
    assert.deepEqual(render.missingServices, [{ service: 'url', when: 'view is form' }, { service: 'facts', when: 'view is form' }], profile);
    const versionOnly = createEngine({}, { profile, services: { facts: { pluginVersion: '2.25.0' } } }).describe();
    assert.deepEqual(versionOnly.operations.find((op) => op.id === 'spec.render').missingServices, [{ service: 'url', when: 'view is form' }]);
  }
});

test("the running version is checked when the engine is made, with the contract's own rule", () => {
  for (const pluginVersion of ['3oops', '', 'v2.1.0', '2..1', 3, true, {}]) {
    assert.throws(() => createEngine({}, { profile: 'local', services: { url, facts: { pluginVersion } } }), TypeError, JSON.stringify(pluginVersion));
  }
  for (const pluginVersion of ['2.25.0', '3', '2.8.0-beta.1', '1.0.0+build.7']) {
    assert.doesNotThrow(() => createEngine({}, { profile: 'local', services: { url, facts: { pluginVersion } } }), pluginVersion);
  }
});

test('the services are read as they always were: a key the engine does not name is never read, and a bad services value is refused with the same words', () => {
  for (const extra of [{ utf8: null }, { utf8: 3 }, { utf8: { decodeReplace: 'x' } }]) {
    assert.doesNotThrow(() => createEngine({}, { profile: 'local', services: { ...SERVICES, ...extra } }), JSON.stringify(extra));
  }
  let read = 0;
  const watched = Object.defineProperty({ ...SERVICES }, 'utf8', { enumerable: true, get() { read += 1; throw new Error('read'); } });
  assert.doesNotThrow(() => createEngine({}, { profile: 'local', services: watched }));
  assert.equal(read, 0, 'a key the engine does not name is never read');
  for (const services of [null, 3, 'x']) {
    assert.throws(() => createEngine({}, { profile: 'local', services }), { name: 'TypeError', message: 'createEngine: services must be an object ({ url, facts })' }, JSON.stringify(services));
  }
  const { readServices } = require('../../../../../plugins/model-apps/engine/services.js');
  assert.deepEqual(Object.keys(readServices(SERVICES).facts).sort(), ['parseUrl', 'pluginVersion']);
});

test("the command line host's own extras come only through its set of owned inputs, and change nothing an engine offers", async () => {
  const { LocalInputs } = require('../../../../../plugins/model-apps/engine/support/local-inputs.js');
  const { runFacts } = require('../../../../../plugins/model-apps/engine/snapshot.js');
  const facts = Object.freeze({ pluginVersion: '2.25.0' });
  const local = new LocalInputs({ decodeReplace: (bytes) => String(bytes.byteLength), readOnlyPorts: ['files.appSourceFileErrors'] });
  const given = runFacts(local, facts);
  assert.equal(given.decodeReplace(new Uint8Array(3)), '3');
  assert.deepEqual([...given.readOnlyPorts], ['files.appSourceFileErrors']);
  assert.ok(Object.isFrozen(given) && Object.isFrozen(given.readOnlyPorts));
  assert.throws(() => runFacts(new LocalInputs({ decodeReplace: () => 7 }), facts).decodeReplace(new Uint8Array(1)), TypeError);
  // Anything else hands nothing: a plain WeakSet, a look-alike, a Proxy of a LocalInputs, nothing at all.
  const lookAlike = Object.assign(new WeakSet(), { decodeReplace: () => 'x', readOnlyPorts: ['files.appSourceFileErrors'] });
  for (const other of [undefined, null, new WeakSet(), lookAlike, new Proxy(local, {})]) {
    assert.equal(runFacts(other, facts), facts);
  }
  for (const bad of [{ decodeReplace: 'x' }, { readOnlyPorts: 'files.appSourceFileErrors' }, { readOnlyPorts: ['files'] }]) {
    assert.throws(() => new LocalInputs(bad), TypeError, JSON.stringify(bad));
  }
  const without = createEngine({}, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES }).describe();
  const withExtras = createEngine({}, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, ownedInputs: local }).describe();
  assert.deepEqual(withExtras, without);
  assert.throws(() => createEngine({}, { profile: 'hosting', capabilities: [...CAPABILITIES], services: SERVICES, ownedInputs: local }), TypeError);
});

test('an operation is handed a frozen context that holds only what its descriptor declares', async () => {
  // Each operation's run is watched by swapping it on its own (unfrozen) module export for the length of the test.
  const seen = {};
  const restore = OPERATIONS.map((op) => {
    const run = op.run;
    op.run = function watched(context) { seen[op.id] = context; return run.call(this, context); };
    return () => { op.run = run; };
  });
  try {
    const environment = { ...memoryVerifyEnvironment(), readAppAccess: async () => ({ roles: [] }) };
    const tokens = { read: () => ({ token: null }), now: () => 0, identity: () => 'maker' };
    const engine = createEngine({ files: planFiles(), environment, tokens }, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, diagnostics: 'full' });
    await engine.run({ op: 'spec.validate', input: { spec: spec() } });
    await engine.run({ op: 'spec.lint', input: { spec: spec() } });
    await engine.run({ op: 'app.plan', input: { spec: spec(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } });
    await engine.run({ op: 'app.verify', input: { spec: spec(), env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } });
    const keys = (id) => Object.keys(seen[id]).sort();
    await engine.run({ op: 'spec.render', input: { spec: spec(), view: 'app' } });
    assert.deepEqual(keys('spec.render'), ['CODES', 'copy', 'facts', 'failure', 'input', 'ports', 'safe'], 'no tokens for a view that reads no environment');
    await engine.run({ op: 'spec.render', input: { spec: spec(), view: 'doc', envUrl: 'https://contoso.crm.dynamics.com' } });
    assert.deepEqual(keys('spec.render'), ['CODES', 'copy', 'facts', 'failure', 'input', 'ports', 'safe', 'tokens'], 'the doc view that reads an environment');
    assert.deepEqual(keys('spec.validate'), ['copy', 'facts', 'input']);
    assert.deepEqual(keys('spec.lint'), ['copy', 'facts', 'input', 'ports']);
    assert.deepEqual(keys('app.plan'), ['copy', 'facts', 'input', 'ports', 'stockBuildCliPlan'], 'the plan validates the spec in the engine, so it is handed the facts');
    // The plan's own statement that its copy is the stock command line's: false on any public engine, and its own, never inherited.
    assert.equal(Object.getOwnPropertyDescriptor(seen['app.plan'], 'stockBuildCliPlan').value, false);
    assert.deepEqual(keys('app.verify'), ['CODES', 'copy', 'facts', 'failure', 'input', 'ports', 'tokens', 'warn'], 'verification judges the spec itself, so it is handed the facts');
    for (const id of Object.keys(seen)) assert.ok(Object.isFrozen(seen[id]), `${id}: the context is frozen`);
  } finally {
    for (const undo of restore) undo();
  }
});

test('the validation profiles are one frozen list, the contract\'s, which the operations take', () => {
  const contract = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
  assert.ok(Object.isFrozen(contract.VALIDATION_PROFILES));
  assert.equal(require('../../../../../plugins/model-apps/engine/operations/spec-validate.js').VALIDATION_PROFILES, contract.VALIDATION_PROFILES);
  assert.equal(require('../../../../../plugins/model-apps/engine/contract/index.js').VALIDATION_PROFILES, contract.VALIDATION_PROFILES);
});

// app.verify migrates and judges the spec in the engine, with verification's own leniency, as the authoring operations judge theirs:
// it needs the engine services and no legacy port. A rule an earlier release did not enforce (here a view key the build now refuses)
// is a warning, streamed before the environment is asked; a spec verification still refuses is SPEC_INVALID, its warnings first.
test('app.verify judges the spec in the engine with verification\'s leniency, needing the services and no legacy port', async () => {
  const contract = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
  const op = require('../../../../../plugins/model-apps/engine/operations/app-verify.js');
  assert.equal(op.legacy, undefined);
  assert.deepEqual(op.services, ['url', 'facts']);
  const input = (over) => ({ spec: spec(over), env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' });
  const lenient = { views: [{ entity: 'contoso_task', name: 'Red tasks', filter: [{ attr: 'contoso_name', op: 'eq', value: 'x' }] }] };
  const strict = contract.validateAppSpec(spec(lenient), { profile: 'deploy' }, { ...SERVICES.facts, parseUrl: nodeUrlFacts });
  const refusal = strict.errors.filter((e) => /unknown key 'filter'/.test(e));
  assert.equal(refusal.length, 1, JSON.stringify(strict.errors));
  const handed = [];
  const environment = memoryVerifyEnvironment({ verifySpec: async (given) => { handed.push(given); return { ok: true, checks: [], missing: [] }; } });
  const engine = createEngine({ files: {}, environment }, { profile: 'local', capabilities: ['environment', 'files'], services: SERVICES, diagnostics: 'full' });
  const streamed = [];
  const passed = await engine.run({ op: 'app.verify', input: input(lenient) }, { onWarning: (w) => streamed.push(w) });
  assert.equal(passed.ok, true, JSON.stringify(passed.error));
  assert.ok(refusal.every((e) => passed.warnings.includes(e) && streamed.includes(e)), JSON.stringify(passed.warnings));
  assert.equal(handed.length, 1);
  const refused = await engine.run({ op: 'app.verify', input: input({ ...lenient, app: {} }) });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, CODES.SPEC_INVALID);
  assert.ok(refused.error.details.errors.some((e) => /app\.name/.test(e)), JSON.stringify(refused.error.details));
  assert.ok(refusal.every((e) => refused.warnings.includes(e)), 'the warnings of a refused spec are reported too');
  assert.equal(handed.length, 1, 'a refused spec never reaches the environment');
  const bare = await createEngine({ files: {}, environment }, { profile: 'local', capabilities: ['environment', 'files'] }).run({ op: 'app.verify', input: input() });
  assert.equal(bare.error.code, CODES.SERVICE_UNAVAILABLE);
});
// A check that passed with something to say keeps it on the check, which the result names; the command says it from there, once (verify-console.js).
test('app.verify answers what a passed check has to say on that check, and the command says it once and counts it', async () => {
  const check = { kind: 'business-rule', name: 'contoso_task.A rule', present: true, detail: '' };
  const checks = [{ ...check, warning: 'sets nothing' }, { ...check, name: 'contoso_task.Another' }];
  const environment = memoryVerifyEnvironment({ verifySpec: async () => ({ ok: true, checks, missing: [] }) });
  const engine = createEngine({ files: {}, environment }, { profile: 'local', capabilities: ['environment', 'files'], services: SERVICES, diagnostics: 'full' });
  const r = await engine.run({ op: 'app.verify', input: { spec: spec(), env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const { report } = JSON.parse(JSON.stringify(r.result));
  assert.deepEqual(report.checks, checks);
  const lines = [];
  const { result } = require('../../../../../plugins/model-apps/engine/verify/verify-console.js').renderVerification({ report, warnings: r.warnings || [] }, (line) => lines.push(line()));
  assert.deepEqual(result.warnings.filter((w) => w.includes('sets nothing')), ['business-rule:contoso_task.A rule (sets nothing)']);
  assert.equal(lines.filter((l) => l.includes('sets nothing')).length, 1, lines.join(''));
  assert.match(lines.join(''), /\u26a0 business-rule: contoso_task\.A rule \u2014 sets nothing\n[\s\S]*verify PASS \(2\/2 present, 1 warning\)/);
  assert.deepEqual([result.present, result.total], [2, 2]);
});
