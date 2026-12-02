'use strict';
// Conformance cases for the writer's `stores.managedBindings` port (engine/ports/writer.js: the binding store of record), for any host.
//
//   registerManagedBindingsConformance(label, async () => ({ port, workspace(), missing(), plantUnreadable(scope) }))
//     workspace() answers a fresh, empty workspace; missing() one that was never made; plantUnreadable(scope) leaves, for that
//     { workspaceDir, environment, appUniqueName, solutionUniqueName }, a store the host cannot trust.
//
// Only what a host must answer alike is held here: discovery reads and never writes, a store that is not there is absent and installs
// nothing, a scope with no app or solution is refused (`managed-not-settled`), an unreadable store is refused
// (`managed-binding-store-unreadable`), and a handle already open is answered as it is. What a store holds, and the debt it installs
// on a barrier, are the library binding's own tests' (scripts/tests/managed-bindings*.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const ENV = 'https://contoso.crm.dynamics.com';
const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return (e && e.code) || e; } };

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

  run('a handle already open is answered as it is, with nothing read', async ({ port }) => {
    const existing = Object.freeze({ store: 'the CLI\'s own handle' });
    assert.equal(port.open({ existing }), existing);
  });
}

module.exports = { registerManagedBindingsConformance };
