'use strict'; // @test area=features layer=root kind=behaviour
// How a dashboard workspace scope's selections (host/dashboard-recovery-workspace.js) reach the lease's publication
// (engine/build/apply-lease-ports.js): only by registration, made by the scope itself through the coordinator the build hands it.
// The scope registers its source workspace when it opens, the isolated workspace only once that workspace is made and
// initialized (the lease then revokes the source), and closes the coordinator when it ends, however it ends. A selection the
// lease was never told of, or one whose scope has ended, is refused by the lease's selector. Without a coordinator (today's route)
// the scope registers nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const { withDashboardWorkspaceScope } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');

const H = (c) => c.repeat(64);
const ID = '00000000-0000-4000-8000-000000000001';
const SOURCE = Object.freeze({ dataverse: Object.freeze({ instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: Object.freeze({}) }) });
const BASES = Object.freeze({ provision: SOURCE, sdk: Object.freeze({}) });
const REFUSED = { code: TERMINAL_CODES.REFUSED };
// The isolated workspace's SDK, made without a folder of its own being read; `init` is its initialization.
const makerSdk = (made, init = async () => undefined) => ({
  createNodeWorkspaceStorage: () => ({}),
  createMakerSdk: () => { const sdk = { initWorkspace: init, dispose: () => { made.disposed += 1; } }; made.sdk = sdk; return sdk; },
});

// The lease's coordinator for one dashboard scope, each call recorded; `refuse` names a registration (by its index) to refuse.
function recorded(lp, { refuse = -1 } = {}) {
  const real = lp.workspaces({ purpose: 'dashboard', operation: 'build', base: 'provision' });
  const calls = [];
  const coordinator = Object.freeze({
    register: (sel, workspace) => {
      calls.push(['register', sel, workspace]);
      if (calls.filter((c) => c[0] === 'register').length - 1 === refuse) throw Object.assign(new Error('refused'), { code: TERMINAL_CODES.REFUSED });
      return real.register(sel, workspace);
    },
    close: () => { calls.push(['close']); return real.close(); },
  });
  return { calls, coordinator };
}
const names = (calls) => calls.map((c) => c[0]);

test('a scope registers its source when it opens and its isolate only once that is made, then closes what it registered', async () => {
  await inLeasePublication(async ({ lp }) => {
    const { calls, coordinator } = recorded(lp);
    const made = { disposed: 0 };
    const seen = {};
    await withDashboardWorkspaceScope({ sourceSdk: SOURCE, coordinator, deps: { makerSdk: makerSdk(made) } }, async (scope) => {
      seen.source = scope.selection;
      assert.deepEqual(calls, [['register', seen.source, SOURCE]], 'the source, by the scope itself, before its callback does anything');
      assert.equal(lp.publication(seen.source).ready(), true);
      const isolated = await scope.activateIsolated({ id: ID, draftSha256: H('a') });
      seen.isolate = scope.selection;
      assert.notEqual(seen.isolate, seen.source);
      assert.deepEqual(calls.slice(1), [['register', seen.isolate, isolated]], 'the isolate, with the workspace made for it');
      assert.equal(lp.publication(seen.isolate).ready(), true);
      assert.throws(() => lp.publication(seen.source), REFUSED, 'the source it replaced answers no more');
      await scope.activateIsolated({ id: ID, draftSha256: H('a') });
      assert.equal(calls.length, 2, 'a scope isolates once: asking again registers nothing');
    });
    assert.deepEqual(names(calls), ['register', 'register', 'close']);
    for (const sel of [seen.source, seen.isolate]) assert.throws(() => lp.publication(sel), REFUSED, 'nothing of an ended scope answers');
  }, { bases: BASES });
});

test('a failed isolation leaves the source registered alone: a workspace that did not initialize, or that the lease refused', async () => {
  for (const failure of ['init', 'register']) {
    await inLeasePublication(async ({ lp }) => {
      const { calls, coordinator } = recorded(lp, { refuse: failure === 'register' ? 1 : -1 });
      const made = { disposed: 0 };
      const init = failure === 'init' ? async () => { throw new Error('init failed'); } : async () => undefined;
      await withDashboardWorkspaceScope({ sourceSdk: SOURCE, coordinator, deps: { makerSdk: makerSdk(made, init) } }, async (scope) => {
        const source = scope.selection;
        await assert.rejects(scope.activateIsolated({ id: ID, draftSha256: H('a') }), failure === 'init' ? /init failed/ : REFUSED);
        assert.equal(scope.isolated, false, failure);
        assert.equal(scope.selection, source, failure);
        assert.equal(scope.currentSdk, SOURCE, failure);
        assert.equal(made.disposed, 1, `${failure}: the workspace made for it is ended`);
        assert.equal(lp.publication(source).ready(), true, `${failure}: the source still answers`);
        assert.equal(calls.filter((c) => c[0] === 'register').length, failure === 'init' ? 1 : 2, failure);
      });
      assert.equal(names(calls).at(-1), 'close');
    }, { bases: BASES });
  }
});

test('a scope that ends by a failure still closes its coordinator, and keeps the failure', async () => {
  await inLeasePublication(async ({ lp }) => {
    const { calls, coordinator } = recorded(lp);
    let source;
    const failure = new Error('settle failed');
    await assert.rejects(withDashboardWorkspaceScope({ sourceSdk: SOURCE, coordinator }, async (scope) => { source = scope.selection; throw failure; }), (e) => e === failure);
    assert.deepEqual(names(calls), ['register', 'close']);
    assert.throws(() => lp.publication(source), REFUSED);
  }, { bases: BASES });
});

// A coordinator whose close throws (the lease's own cannot; a composition's stand-in could) must neither hide how the scope ended
// nor keep the isolated workspace: the isolate is ended and its folder removed either way. A failed scope surfaces its own
// failure, the close failure attached to it second (the failure is what the maker acts on). A scope that finished surfaces the
// close failure: selections that may still answer at the lease mean the scope did not end cleanly, so the build must not go on
// as if it had (what the scope did is already recorded by the settle).
test('a coordinator close that throws neither hides how the scope ended nor keeps its isolated workspace', async () => {
  const fs = require('node:fs');
  const removed = [];
  const rm = fs.rmSync;
  fs.rmSync = (p, ...rest) => { if (String(p).includes('dashboard-recover-')) removed.push(p); return rm.call(fs, p, ...rest); };
  try {
    const made = { disposed: 0 };
    const closeFailure = new Error('close failed');
    const coordinator = Object.freeze({ register: () => undefined, close: () => { throw closeFailure; } });
    const open = (body) => withDashboardWorkspaceScope({ sourceSdk: SOURCE, coordinator, deps: { makerSdk: makerSdk(made) } }, async (scope) => {
      await scope.activateIsolated({ id: ID, draftSha256: H('a') });
      return body();
    });
    const failure = new Error('settle failed');
    await assert.rejects(open(async () => { throw failure; }), (e) => e === failure && e.closeError === closeFailure, 'the scope\'s failure, the close failure attached');
    assert.deepEqual([made.disposed, removed.length], [1, 1], 'the isolate ended and its folder removed');
    await assert.rejects(open(async () => 'settled'), (e) => e === closeFailure, 'a finished scope whose close failed surfaces the close failure');
    assert.deepEqual([made.disposed, removed.length], [2, 2], 'the isolate ended and its folder removed');
  } finally {
    fs.rmSync = rm;
  }
});

test('without a coordinator a scope registers nothing: its selections answer nothing at the lease', async () => {
  await inLeasePublication(async ({ lp }) => {
    const made = { disposed: 0 };
    await withDashboardWorkspaceScope({ sourceSdk: SOURCE, deps: { makerSdk: makerSdk(made) } }, async (scope) => {
      assert.throws(() => lp.publication(scope.selection), REFUSED);
      await scope.activateIsolated({ id: ID, draftSha256: H('a') });
      assert.throws(() => lp.publication(scope.selection), REFUSED);
    });
  }, { bases: BASES });
});
