'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.plan never applies. Its `options` has a closed shape — every option the command line's dry run passes, each with its type —
// and `apply` is accepted only when absent or the Boolean false. Whatever the caller sent, the build's phases run with an engine-owned
// `apply: false`; an unknown option or a wrong type is INVALID_INPUT before any phase runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const { CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
// The plan options are proved under hosting through app.plan or app.verify, which the registered hosting profile has 'later' (engine/tests/
// hosted-scope.test.js pins that refusal): here `profile: 'hosting'` names that profile with those cells on (helpers/registered-engine.js).
const createEngine = require('./helpers/registered-engine.js').deploymentEngine();
const { planFiles, planSpec } = require('./helpers/plan-files.js');
const { SERVICES } = require('./helpers/node-url-facts.js');

const ENV = 'https://contoso.crm.dynamics.com';
const spec = planSpec;

// Plan-only phases: they fail the test if they are ever asked to apply, and record the options they ran with.
function planOnly() {
  const handed = [];
  const build = (command) => {
    if (command.opts.apply !== false) assert.fail(`the phases were asked to apply (apply: ${JSON.stringify(command.opts.apply)})`);
    handed.push(command.opts);
    return { ok: true, planned: true };
  };
  return { ports: { files: planFiles({ build }), environment: {} }, handed };
}
const run = (profile, options) => {
  const { ports, handed } = planOnly();
  const engine = createEngine(ports, { profile, capabilities: [...CAPABILITIES], services: SERVICES });
  return engine.run({ op: 'app.plan', input: { spec: spec(), env: ENV, workspaceDir: 'w', options } }).then((envelope) => ({ envelope, handed }));
};

test('a plan refuses every apply value but absent and false, and runs the phases with an engine-owned apply: false', async () => {
  for (const profile of ['local', 'hosting']) {
    for (const apply of [true, 'yes', 'true', 1, 0, '', null, [], {}, 'false']) {
      const { envelope, handed } = await run(profile, { apply });
      assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, `${profile} apply ${JSON.stringify(apply)}`);
      assert.equal(handed.length, 0);
    }
    for (const options of [{}, { apply: false }, { livePlan: false }]) {
      const { envelope, handed } = await run(profile, options);
      assert.equal(envelope.ok, true, `${profile} ${JSON.stringify(options)}: ${JSON.stringify(envelope.error)}`);
      assert.equal(handed[0].apply, false);
    }
  }
});

test('the plan takes every validation profile the build validates with, structural included, as the command line did', async () => {
  for (const name of ['design', 'plan', 'deploy', 'structural']) {
    const { envelope, handed } = await run('local', { livePlan: false, profile: name });
    assert.equal(envelope.ok, true, `${name}: ${JSON.stringify(envelope.error)}`);
    assert.equal(handed.length, 1, name);
  }
  // The profile named is the one the spec is checked with: a web resource whose source path leaves the app folder is an error for
  // every profile but structural, so each answer is the validator's own for that profile, and the answers differ.
  const { validateAppSpec } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
  const leaving = { ...spec(), webResources: [{ name: 'contoso_/scripts/x.js', displayName: 'X', type: 'js', contentPath: '../outside.js' }] };
  const verdicts = new Set();
  for (const name of ['design', 'plan', 'deploy', 'structural']) {
    const engine = createEngine(planOnly().ports, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES });
    const envelope = await engine.run({ op: 'app.plan', input: { spec: leaving, env: ENV, workspaceDir: 'w', options: { livePlan: false, profile: name } } });
    const expected = validateAppSpec(leaving, { profile: name });
    verdicts.add(expected.ok);
    assert.equal(envelope.ok, expected.ok, name);
    if (!expected.ok) assert.deepEqual([envelope.error.code, envelope.error.details.count], [CODES.PLAN_REFUSED, expected.errors.length], name);
  }
  assert.deepEqual([...verdicts].sort(), [false, true], 'the spec tells the profiles apart');
});

test('plan options are a closed allow-list with types: an unknown key or a wrong type is invalid input', async () => {
  const refused = [
    { applyNow: true },
    { phases: 'forms' },
    { phases: [1] },
    { livePlan: 'no' },
    { profile: 'everything' },
    { authorizedDestructive: 'all' },
    { authorizedDestructive: [1] },
    { commandStateApprovals: { rows: ['a'] } },
    { commandStateApprovals: { rows: ['a'], tables: [], extra: [] } },
    { configurationBindings: { environmentVariables: [['x', { value: 1 }]], connectionReferences: [], errors: [] } },
    { configurationBindings: { environmentVariables: [], connectionReferences: [['x', { connectionId: 'c', more: 1 }]], errors: [] } },
    { buildLease: {} },
  ];
  for (const options of refused) {
    const { envelope, handed } = await run('local', options);
    assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, JSON.stringify(options));
    assert.equal(handed.length, 0, JSON.stringify(options));
  }
});

test("the command line's dry-run options pass, and reach the phases with their Sets and Maps rebuilt", async () => {
  // What createNodeEngine sends for the options build-model-app.js makes (its Sets and Maps as lists, undefined left out).
  const options = {
    apply: false, sampleData: false, publish: false, livePlan: true, verify: false, phases: ['forms', 'views'], profile: 'plan',
    allowDestructive: false, authorizedDestructive: ['delete:view:contoso_task/open'], authorizedAdoption: ['adopt:x'],
    configurationBindings: { environmentVariables: [['contoso_x', { value: 'v' }], ['contoso_y', { value: null }]], connectionReferences: [['contoso_c', { connectionId: 'id' }]], errors: [] },
    commandStateApprovals: { rows: ['r'], tables: ['t'] },
    nonInteractive: true, languageCode: 1033, appDir: 'app', env: ENV, workspaceDir: 'w', previewPush: true,
  };
  const { envelope, handed } = await run('local', options);
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  const opts = handed[0];
  assert.ok(opts.authorizedDestructive instanceof Set && opts.authorizedDestructive.has('delete:view:contoso_task/open'));
  assert.ok(opts.authorizedAdoption instanceof Set);
  assert.ok(opts.commandStateApprovals.rows instanceof Set && opts.commandStateApprovals.tables.has('t'));
  assert.ok(opts.configurationBindings.environmentVariables instanceof Map);
  assert.deepEqual(opts.configurationBindings.environmentVariables.get('contoso_y'), { value: null });
  assert.equal(opts.configurationBindings.connectionReferences.get('contoso_c').connectionId, 'id');
  assert.deepEqual(opts.phases, ['forms', 'views']);
  assert.equal(Object.isFrozen(opts), false, 'the phases get options of their own, which they may change');
  assert.equal(opts.env, ENV);
  assert.equal(opts.languageCode, 1033);
  assert.equal(opts.previewPush, true);
});
