'use strict'; // @test area=engine-core layer=unit kind=transition
// Characterization of the ambient (AsyncLocalStorage) request scopes as they behave today, through the real HTTP client
// (lib/sdk-http-client.js). Uses only the modules' long-standing exports, so it passes on the code before the explicit
// scope existed; engine/tests/request-scope-explicit.test.js runs the same scenarios with explicit scoped clients and
// asserts the same trails.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { withConfigurationWrite, configurationSendOnce } = require('../lib/configuration-transport.js');
const { runWithWorkflowEffect, createWorkflowEffectGate, currentWorkflowEffect } = require('../lib/workflow-effect-context.js');
const { canonicalJson } = require('../../engine/contract/declared-reconcile.js');
const S = require('./helpers/request-scope-scenarios.js');

const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');

const ambientConfiguration = {
  sendOnce: configurationSendOnce,
  // One SDK over the shared client: authority reaches it only through the ambient scope.
  inScope: (client, fn) => withConfigurationWrite(() => fn(S.fakeSdk(client))),
  sharedSdk: (client) => S.fakeSdk(client),
};

const ambientWorkflow = {
  gate: (store) => createWorkflowEffectGate({ store }),
  inEffect: (client, effect, fn) => runWithWorkflowEffect(effect, () => fn(S.fakeSdk(client))),
  sharedSdk: (client) => S.fakeSdk(client),
};

for (const [name, run] of Object.entries(S.CONFIGURATION_SCENARIOS)) {
  test(`ambient configuration scope: ${name}`, async () => {
    assert.deepEqual(await run(ambientConfiguration), S.CONFIGURATION_EXPECTED[name]);
  });
}

for (const [name, run] of Object.entries(S.WORKFLOW_SCENARIOS)) {
  test(`ambient workflow effect context: ${name}`, async () => {
    assert.deepEqual(await run(ambientWorkflow, sha256Of), S.WORKFLOW_EXPECTED[name]);
  });
}

test('ambient: the scope follows the scheduler, so a shared SDK queue flushed from a scoped call carries the scope', async () => {
  // A batching queue on ONE SDK instance: the first enqueue arms a timer, and the timer flushes everything queued.
  // B enqueues outside any scope, but A arms the timer inside its scope, so B's write leaves under A's scope and is
  // sent once. ALS attributes deferred work to whoever scheduled it, not to whoever asked for it.
  const h = S.harness({ sendOnce: configurationSendOnce });
  const queue = [];
  let armed = null;
  const enqueue = (path) => new Promise((resolve) => {
    queue.push({ path, resolve });
    if (!armed) {
      armed = setTimeout(async () => {
        const items = queue.splice(0);
        armed = null;
        for (const it of items) it.resolve(await S.settle(h.client.post(`${S.API}/${it.path}`, { x: 1 })));
      }, 5);
    }
  });
  const a = withConfigurationWrite(() => enqueue('customapis'));
  const b = enqueue('accounts');
  assert.deepEqual(await Promise.all([a, b]), ['status 503', 'status 503']);
  assert.deepEqual(h.trail, ['POST customapis #1', 'POST accounts #1']);
});

test('ambient: a naive mutable "current scope" slot is not a substitute — it lends authority to an interleaved caller', async () => {
  // What a hand-rolled replacement without ALS tends to look like: set a slot before awaiting, clear it after.
  let current = null;
  const slotSendOnce = (method) => !!current && method !== 'GET';
  const withSlot = async (fn) => { current = { configurationWrite: true }; try { return await fn(); } finally { current = null; } };
  const naive = { sendOnce: slotSendOnce, inScope: (client, fn) => withSlot(() => fn(S.fakeSdk(client))), sharedSdk: (client) => S.fakeSdk(client) };
  const got = await S.CONFIGURATION_SCENARIOS.interleaved(naive);
  // B, which holds no scope, is judged by A's slot and sent once: not what ALS does.
  assert.notDeepEqual(got, S.CONFIGURATION_EXPECTED.interleaved);
  assert.deepEqual(got.trail, ['POST accounts #1', 'POST environmentvariabledefinitions #1']);
});

test('ambient: currentWorkflowEffect is visible only inside the context', async () => {
  const f = S.fakeEffectStore(sha256Of);
  assert.equal(currentWorkflowEffect(), null);
  await runWithWorkflowEffect(f.effect, async () => {
    await S.tick();
    assert.equal(currentWorkflowEffect().token, 'effect-1');
  });
  assert.equal(currentWorkflowEffect(), null);
});
