'use strict';
// Conformance cases for the writer's `stores.managedBindings` port (engine/ports/writer.js: the binding store of record), for any host.
//
//   registerManagedBindingsConformance(label, async () => ({ port, workspace(), missing(), plantUnreadable(scope), plant(scope, envelope) }))
//     workspace() answers a fresh, empty workspace; missing() one that was never made; plantUnreadable(scope) leaves, for that
//     { workspaceDir, environment, appUniqueName, solutionUniqueName }, a store the host cannot trust; plant(scope, envelope) leaves that
//     store holding `envelope`, as the library binding writes it.
//
// What a host must answer alike: discovery reads and never writes, a store that is not there is absent and installs nothing, a scope
// with no app or solution is refused (`managed-not-settled`), an unreadable store is refused (`managed-binding-store-unreadable`), and a
// handle already open is answered as it is; the store of one environment is found by any spelling of its origin; what a store holds is
// discovered as its units and its debt, and opening installs that debt on the barrier it is handed — a pending attempt held under its
// token, a group the store cannot vouch for quarantined — in the same calls, with the same labels; the handle answers the reads the
// writer makes (snapshot, refresh, readGroup, observeRetirement), refuses a barrier call when it was opened without one, and its
// writes reach the store. Every rule of the store's records is the library binding's own tests' (scripts/tests/managed-bindings*.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const ENV = 'https://contoso.crm.dynamics.com';
const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return (e && e.code) || e; } };
// The store names its environment by the SHA-256 of its lowercased origin (lib/page-ownership-records.js environmentFingerprint).
const FINGERPRINT = 'e18dcb8d70cd77ed3905a49454684aaf8edc4648e1861d5a311caa9937e07c15';
const TOKEN = '11111111-2222-4333-8444-555555555555';
const ROOT = '22222222-3333-4444-8555-666666666666';
const KEY = 'contoso_project/main';

// A store of one environment, app and solution, holding one pending form attempt (prepared, never sent): its debt is a hold under the
// attempt's token. `phase` 'bogus' makes the attempt one the store cannot vouch for: its debt is a quarantine.
function storeHolding(fingerprint, { phase = 'prepared' } = {}) {
  return {
    schemaVersion: 1, environmentFingerprint: fingerprint, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', revision: 3,
    groups: [], workflowEffects: [],
    attempts: [{
      family: 'form', key: KEY, token: TOKEN, baseGeneration: null, phase, root: { kind: 'form', key: KEY, id: ROOT },
      knownScopes: [{ type: 'table', table: 'contoso_project' }], declarationSha256: 'c'.repeat(64), expected: null, acknowledgedRoot: false,
      savedObservation: null, publication: null, completionReserve: { bytes: 262144, used: 0 },
    }],
  };
}

// A barrier that records each call it is given (lib/publication-barrier.js has these methods).
function recordingBarrier() {
  const calls = [];
  const barrier = {};
  for (const name of ['registerKnown', 'hold', 'release', 'quarantine', 'allowScope', 'blockScope']) barrier[name] = (...args) => { calls.push([name, ...args]); };
  return { barrier, calls };
}

function registerManagedBindingsConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: managedBindings: ${name}`, async () => body(await makeFixture()));
  const scopeIn = (workspaceDir) => ({ workspaceDir, environment: ENV, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution' });

  run('the store has open and discover', async ({ port }) => {
    for (const method of ['open', 'discover']) assert.equal(typeof port[method], 'function', method);
  });

  run('with no store, discovery answers absent, and opening answers an empty debt over a handle', async ({ port, workspace, missing }) => {
    for (const ws of [workspace(), missing()]) {
      assert.deepEqual(port.discover(scopeIn(ws)), { absent: true });
      const opened = port.open(scopeIn(ws));
      assert.deepEqual([opened.debt, opened.absent], [[], true]);
      assert.ok(opened.store !== null && typeof opened.store === 'object', 'a handle');
      assert.deepEqual(port.discover(scopeIn(ws)), { absent: true }, 'opening wrote nothing');
    }
  });

  run('a scope with no app or no solution is refused, by discovery and by opening', async ({ port, workspace }) => {
    const ws = workspace();
    for (const scope of [{ ...scopeIn(ws), appUniqueName: '' }, { ...scopeIn(ws), solutionUniqueName: undefined }]) {
      assert.equal(codeOf(() => port.discover(scope)), 'managed-not-settled');
      assert.equal(codeOf(() => port.open(scope)), 'managed-not-settled');
    }
  });

  run('a store it cannot trust is refused, by discovery and by opening', async ({ port, workspace, plantUnreadable }) => {
    const scope = scopeIn(workspace());
    plantUnreadable(scope);
    assert.equal(codeOf(() => port.discover(scope)), 'managed-binding-store-unreadable');
    assert.equal(codeOf(() => port.open(scope)), 'managed-binding-store-unreadable');
    assert.deepEqual(port.discover(scopeIn(workspace())), { absent: true }, 'another workspace is apart');
  });

  run('the store of one environment is found by any spelling of its origin, and its app and solution names as written', async ({ port, workspace, plant }) => {
    const ws = workspace();
    plant(scopeIn(ws), storeHolding(FINGERPRINT));
    for (const environment of [ENV, 'HTTPS://Contoso.CRM.Dynamics.com/', 'https://contoso.crm.dynamics.com:443/main.aspx?appid=1']) {
      const found = port.discover({ ...scopeIn(ws), environment });
      assert.equal(found.loaded.revision, 3, environment);
    }
    assert.deepEqual(port.discover({ ...scopeIn(ws), environment: 'https://fabrikam.crm.dynamics.com' }), { absent: true }, 'another environment is apart');
    assert.throws(() => port.discover({ ...scopeIn(ws), environment: 'http://contoso.crm.dynamics.com' }), /HTTPS environment origin/);
  });

  run('a pending attempt is discovered as a unit and a hold, and opening holds it on the barrier under its token', async ({ port, workspace, plant }) => {
    const scope = scopeIn(workspace());
    plant(scope, storeHolding(FINGERPRINT));
    const found = port.discover(scope);
    assert.deepEqual(found.loaded.units().map((u) => [u.family, u.key, u.attempt && u.attempt.token, u.invalid]), [['form', KEY, TOKEN, null]]);
    assert.deepEqual(found.debt, [{ family: 'form', key: KEY, kind: 'hold', targets: { scopes: [{ type: 'table', table: 'contoso_project' }], ids: [ROOT] }, token: TOKEN }]);
    const { barrier, calls } = recordingBarrier();
    const opened = port.open({ ...scope, barrier });
    assert.deepEqual([opened.debt, opened.absent], [found.debt, false]);
    assert.deepEqual(calls, [
      ['registerKnown', [{ type: 'table', table: 'contoso_project' }], [ROOT]],
      ['hold', TOKEN, [{ type: 'table', table: 'contoso_project' }], [ROOT], `managed form "${KEY}" (an earlier change is not yet proved)`],
    ]);
    const { store } = opened;
    assert.equal(store.snapshot().revision, 3);
    assert.equal(store.readGroup('form', KEY).pending.token, TOKEN);
    assert.match(store.observeRetirement({ family: 'form', key: KEY }).observation, /^retirement-v1:[0-9a-f]{64}$/);
    // A write reaches the store: the attempt, never sent, is retired, its hold released after the write.
    assert.deepEqual(store.retireUnsentAttempt({ token: TOKEN, baseGeneration: null }), { retired: true, effects: 0 });
    assert.deepEqual(calls.at(-1), ['release', TOKEN]);
    const after = port.discover(scope);
    assert.deepEqual([after.loaded.revision, after.debt, after.loaded.units()], [4, [], []]);
    assert.equal(store.refresh().revision, 4);
  });

  run('a group the store cannot vouch for is discovered as corrupt, and opening quarantines it; reading it is refused', async ({ port, workspace, plant }) => {
    const scope = scopeIn(workspace());
    plant(scope, storeHolding(FINGERPRINT, { phase: 'bogus' }));
    const found = port.discover(scope);
    assert.deepEqual(found.debt.map((d) => [d.family, d.key, d.kind]), [['form', KEY, 'corrupt']]);
    assert.deepEqual(found.loaded.units().map((u) => u.invalid), ['attempts[0]: has an unknown phase']);
    const { barrier, calls } = recordingBarrier();
    const { store } = port.open({ ...scope, barrier });
    assert.deepEqual(calls, [
      ['registerKnown', [{ type: 'table', table: 'contoso_project' }], [ROOT]],
      ['quarantine', [{ type: 'table', table: 'contoso_project' }], [ROOT], `managed form "${KEY}" (its stored record is not usable)`],
    ]);
    assert.equal(codeOf(() => store.readGroup('form', KEY)), 'managed-binding-group-invalid');
  });

  run('an empty store opens to a handle with nothing in it, which refuses a barrier call without a barrier and forwards one with it', async ({ port, workspace }) => {
    const scope = scopeIn(workspace());
    const bare = port.open(scope).store;
    assert.deepEqual([bare.snapshot().revision, bare.snapshot().units(), bare.readGroup('form', KEY)], [0, [], { committed: null, pending: null, effects: [] }]);
    assert.equal(codeOf(() => bare.hold(TOKEN, [], [], 'x')), 'managed-not-settled');
    const { barrier, calls } = recordingBarrier();
    port.open({ ...scope, barrier }).store.release(TOKEN);
    assert.deepEqual(calls, [['release', TOKEN]]);
    assert.equal(codeOf(() => bare.observeRetirement({ family: 'form', key: KEY })), 'managed-not-settled');
  });

  run('a handle already open is answered as it is, with nothing read', async ({ port }) => {
    const existing = Object.freeze({ store: 'the CLI\'s own handle' });
    assert.equal(port.open({ existing }), existing);
  });
}

module.exports = { registerManagedBindingsConformance };
