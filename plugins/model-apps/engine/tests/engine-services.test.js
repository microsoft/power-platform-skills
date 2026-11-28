'use strict';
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
const { createEngine, CAPABILITIES, CODES } = require('../index.js');
const { OPERATIONS } = require('../operations/registry.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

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
  assert.deepEqual(reads, [], 'refused before any port (the files binding) is read');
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

test('an operation is handed a frozen context that holds only what its descriptor declares', async () => {
  // Each operation's run is watched by swapping it on its own (unfrozen) module export for the length of the test.
  const seen = {};
  const restore = OPERATIONS.map((op) => {
    const run = op.run;
    op.run = function watched(context) { seen[op.id] = context; return run.call(this, context); };
    return () => { op.run = run; };
  });
  try {
    const legacy = { migrateAppSpec: (s) => s, validateForVerify: () => ({ errors: [], warnings: [] }), planBuild: () => ({ ok: true, payload: {} }) };
    const environment = { verifyDeployment: async () => ({ ok: true, checks: [] }), readAppAccess: async () => ({ roles: [] }) };
    const tokens = { read: () => ({ token: null }), now: () => 0, identity: () => 'maker' };
    const engine = createEngine({ legacy, files: {}, environment, tokens }, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, diagnostics: 'full' });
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
    assert.deepEqual(keys('app.plan'), ['copy', 'input', 'ports']);
    assert.deepEqual(keys('app.verify'), ['CODES', 'copy', 'failure', 'input', 'ports', 'tokens', 'warn']);
    for (const id of Object.keys(seen)) assert.ok(Object.isFrozen(seen[id]), `${id}: the context is frozen`);
  } finally {
    for (const undo of restore) undo();
  }
});

test('the validation profiles are one frozen list, the contract\'s, which the operations take', () => {
  const contract = require('../contract/app-spec.js');
  assert.ok(Object.isFrozen(contract.VALIDATION_PROFILES));
  assert.equal(require('../operations/spec-validate.js').VALIDATION_PROFILES, contract.VALIDATION_PROFILES);
  assert.equal(require('../contract/index.js').VALIDATION_PROFILES, contract.VALIDATION_PROFILES);
});
