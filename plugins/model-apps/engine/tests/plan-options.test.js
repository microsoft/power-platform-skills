'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.plan never applies. Its `options` has a closed shape — every option the command line's dry run passes, each with its type —
// and `apply` is accepted only when absent or the Boolean false. Whatever the caller sent, the delegate is handed an engine-owned
// `apply: false`; an unknown option or a wrong type is INVALID_INPUT before anything is delegated.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine, CAPABILITIES, CODES } = require('../index.js');
const { PLAN_OPTIONS } = require('../operations/app-plan.js');

const ENV = 'https://contoso.crm.dynamics.com';
const spec = () => ({ solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' }, entities: [] });

// A plan-only delegate: it fails the test if it is ever asked to apply, and records the options it was handed.
function planOnly() {
  const handed = [];
  const planBuild = (command) => {
    if (command.opts.apply !== false) assert.fail(`the delegate was asked to apply (apply: ${JSON.stringify(command.opts.apply)})`);
    handed.push(command.opts);
    return { ok: true, payload: { planned: true } };
  };
  return { ports: { legacy: { planBuild }, files: {}, environment: {} }, handed };
}
const run = (profile, options) => {
  const { ports, handed } = planOnly();
  const engine = createEngine(ports, { profile, capabilities: [...CAPABILITIES, 'legacy'] });
  return engine.run({ op: 'app.plan', input: { spec: spec(), env: ENV, workspaceDir: 'w', options } }).then((envelope) => ({ envelope, handed }));
};

test('a plan refuses every apply value but absent and false, and hands the delegate an engine-owned apply: false', async () => {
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
    assert.equal(handed[0].profile, name);
  }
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

test("the command line's dry-run options pass, and reach the delegate with their Sets and Maps rebuilt", async () => {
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
  assert.equal(Object.isFrozen(opts), false, 'the delegate gets options of its own, which it may change');
  for (const key of Object.keys(opts)) assert.ok(Object.prototype.hasOwnProperty.call(PLAN_OPTIONS, key), key);
});
