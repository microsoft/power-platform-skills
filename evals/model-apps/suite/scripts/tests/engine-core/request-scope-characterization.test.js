'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The request scopes of the scenarios through the real HTTP client (host/sdk-http-client.js), as the library's own views
// carry them: withConfigurationWriteView and withWorkflowEffectView hand the operation a view of the shared client whose
// requests carry the run's facet. These scenarios once characterized the ambient (AsyncLocalStorage) scopes; the gates no
// longer keep one, and every trail the ambient scope gave is the view's too (engine/tests/request-scope-explicit.test.js
// asserts the same trails over the engine's scoped clients), except a write scheduled to run after its operation settled:
// the ambient scope followed the timer and let it leave, a view ends with its operation and the write is never sent.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { withConfigurationWriteView, configurationSendOnce } = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { runWithWorkflowEffect, withWorkflowEffectView, createWorkflowEffectGate, currentWorkflowEffect, currentWorkflowContext } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const S = require('../helpers/request-scope-scenarios.js');

const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');

const viewConfiguration = {
  sendOnce: configurationSendOnce,
  // One shared client: authority reaches the operation's SDK only through the view it is handed.
  inScope: (client, fn) => withConfigurationWriteView((view) => fn(S.fakeSdk(view(client)))),
  sharedSdk: (client) => S.fakeSdk(client),
};

const viewWorkflow = {
  gate: (store) => createWorkflowEffectGate({ store }),
  inEffect: (client, effect, fn) => withWorkflowEffectView(effect, (view) => fn(S.fakeSdk(view(client)))),
  sharedSdk: (client) => S.fakeSdk(client),
};

// What the view route answers where the ambient scope answered otherwise (S.*_EXPECTED.afterScope): nothing leaves.
const AFTER_SCOPE = {
  configuration: { trail: [], outcomes: ['scheduled', 'error a request was not sent: the operation its run scope was made for has ended'] },
  workflow: { trail: [], outcomes: ['scheduled', 'error a PATCH of a workflow was not sent: the operation its run scope was made for has ended'], marks: [] },
};

for (const [name, run] of Object.entries(S.CONFIGURATION_SCENARIOS)) {
  test(`configuration scope over a view: ${name}`, async () => {
    assert.deepEqual(await run(viewConfiguration), name === 'afterScope' ? AFTER_SCOPE.configuration : S.CONFIGURATION_EXPECTED[name]);
  });
}

for (const [name, run] of Object.entries(S.WORKFLOW_SCENARIOS)) {
  test(`workflow effect context over a view: ${name}`, async () => {
    assert.deepEqual(await run(viewWorkflow, sha256Of), name === 'afterScope' ? AFTER_SCOPE.workflow : S.WORKFLOW_EXPECTED[name]);
  });
}

test('a shared SDK queue flushed by a timer carries no scope: only a request sent through the view is sent once', async () => {
  // A batching queue on ONE SDK instance: the first enqueue arms a timer, and the timer flushes everything queued through
  // the shared client. The ambient scope attributed the flush to whoever armed the timer (A), so B's write left under A's
  // scope; nothing follows the scheduler now: both leave as ordinary writes, retried after the 503, and A's operation,
  // which sent nothing through its view, settles with them.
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
  const a = withConfigurationWriteView(() => enqueue('customapis'));
  const b = enqueue('accounts');
  const got = await Promise.all([a, b]);
  assert.notDeepEqual(h.trail, ['POST customapis #1', 'POST accounts #1'], 'the ambient scope sent both once');
  assert.deepEqual([got, h.trail], [['ok', 'ok'], ['POST customapis #1', 'POST customapis #2', 'POST accounts #1', 'POST accounts #2']]);
});
test('a naive mutable "current scope" slot is not a substitute for a view — it lends authority to an interleaved caller', async () => {
  // What a hand-rolled replacement without ALS tends to look like: set a slot before awaiting, clear it after.
  let current = null;
  const slotSendOnce = (method) => !!current && method !== 'GET';
  const withSlot = async (fn) => { current = { configurationWrite: true }; try { return await fn(); } finally { current = null; } };
  const naive = { sendOnce: slotSendOnce, inScope: (client, fn) => withSlot(() => fn(S.fakeSdk(client))), sharedSdk: (client) => S.fakeSdk(client) };
  const got = await S.CONFIGURATION_SCENARIOS.interleaved(naive);
  // B, which holds no scope, is judged by A's slot and sent once: not what a view does.
  assert.notDeepEqual(got, S.CONFIGURATION_EXPECTED.interleaved);
  assert.deepEqual(got.trail, ['POST accounts #1', 'POST environmentvariabledefinitions #1']);
});

test('no ambient context: an effect is never current, and opening one around a call refuses before the call runs', async () => {
  assert.equal(currentWorkflowEffect(), null);
  assert.equal(currentWorkflowContext(), undefined);
  const f = S.fakeEffectStore(sha256Of);
  let ran = false;
  const refused = (thunk) => Promise.resolve().then(thunk).then(() => 'ok', (e) => e.code);
  assert.equal(await refused(() => runWithWorkflowEffect(f.effect, () => { ran = true; })), 'RUN_SCOPE_MISSING');
  assert.equal(ran, false);
  // Inside a view the effect rides on the requests, not on the call: still nothing is current.
  await withWorkflowEffectView(f.effect, async () => { await S.tick(); assert.equal(currentWorkflowEffect(), null); });
});