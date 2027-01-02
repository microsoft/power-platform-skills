'use strict'; // @test area=teardown layer=unit kind=behaviour
// The teardown plan's Node host shim (scripts/host/app-teardown-plan.js) on what the spawned pairs cannot reach: a host that throws
// while it composes the run still answers a FAILED PREVIEW — never a rejected promise the command line would print bare, and never
// the older plan in its place — and an --env that is no Dataverse origin is refused as the older client refused it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planForTeardown, answerOf, WHOLE_PLAN } = require('../../../../../../plugins/model-apps/scripts/host/app-teardown-plan.js');
const { cliEmit } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const SPEC = { publisher: { prefix: 'contoso' }, app: { name: 'Kitchen Sink', uniqueName: 'contoso_kitchensink' } };

test('a host that throws while composing the run answers a failed preview, not a rejection', async () => {
  const lines = [];
  const source = { openRun() { throw new Error('the token source could not open'); } };
  const answered = await planForTeardown({ env: 'https://contoso.crm.dynamics.com', spec: SPEC, workspaceDir: '.', log: (l) => lines.push(l), cliEmit, source });
  assert.deepEqual(answered, [false, { ok: false, dryRun: true, errors: [{ step: WHOLE_PLAN, message: 'the token source could not open' }] }]);
  assert.deepEqual(lines, ['\n✗ the teardown preview failed: the token source could not open. Nothing was changed.']);
});

// The spec's name is blamed only when the run was refused because of it: a name the engine cannot be opened for does not hide a
// failure of another kind, which says what happened and what to do.
test('a spec whose app unique name no run can be opened for, and a host that throws: the throw is said, not the name', async () => {
  const lines = [];
  const source = { openRun() { throw new Error('the token source could not open'); } };
  const spec = { ...SPEC, app: { ...SPEC.app, uniqueName: 'x'.repeat(300) } };
  const answered = await planForTeardown({ env: 'https://contoso.crm.dynamics.com', spec, workspaceDir: '.', log: (l) => lines.push(l), cliEmit, source });
  assert.deepEqual(answered, [false, { ok: false, dryRun: true, errors: [{ step: WHOLE_PLAN, message: 'the token source could not open' }] }]);
});

test('an --env that is not a Dataverse origin is refused in the older client\'s words, before the token source is opened', async () => {
  const opened = [];
  const source = { openRun() { opened.push('openRun'); } };
  for (const env of ['contoso', 'https://contoso.crm.dynamics.com/path']) {
    let older;
    try {
      createAzHttpClient(env);
    } catch (err) {
      older = err.message;
    }
    assert.match(older, /^Invalid Dataverse org URL /);
    await assert.rejects(planForTeardown({ env, spec: SPEC, workspaceDir: '.', log: () => {}, cliEmit, source }), { message: older });
  }
  assert.deepEqual(opened, []);
});

test('a refusal is a failed preview with its code; a structural refusal keeps the command line\'s own answer', () => {
  const lines = [];
  const refused = answerOf({ ok: false, error: { code: 'IDENTITY_CHANGED', message: 'The account changed.' } }, { log: (l) => lines.push(l), cliEmit });
  assert.deepEqual(refused, [false, { ok: false, dryRun: true, code: 'IDENTITY_CHANGED', errors: [{ step: WHOLE_PLAN, message: 'The account changed.' }] }]);
  assert.deepEqual(lines, ['\n✗ the teardown preview failed: The account changed. Nothing was changed.']);
  const invalid = answerOf({ ok: false, error: { code: 'SPEC_INVALID', message: 'x', details: { errors: ['app.name is required'] } } }, { log: () => assert.fail('nothing said'), cliEmit });
  assert.deepEqual(invalid, [false, { ok: false, errors: ['app.name is required'] }]);
});
