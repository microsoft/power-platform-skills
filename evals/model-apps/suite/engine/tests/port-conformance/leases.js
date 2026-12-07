'use strict';
// Conformance cases for the `leases` port (engine/ports/leases.js), for any host.
//
//   registerLeasesConformance(label, async () => ({ port, workspace(), appDir() }))
//     workspace() answers a fresh workspace folder the port may lock in; appDir() a fresh app folder (for workspaceOf's default).

const test = require('node:test');
const assert = require('node:assert/strict');
const { LEASE_METHODS, LEASE_CODES, requireLeases } = require('../../../../../../plugins/model-apps/engine/ports/leases.js');

const codeOf = (fn) => { try { fn(); return 'ok'; } catch (e) { return (e && e.code) || e; } };
const rejectionOf = (p) => Promise.resolve(p).then(() => 'ok', (e) => (e && e.code) || e);

function registerLeasesConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: leases: ${name}`, async () => body(await makeFixture()));

  run('the port has the contract\'s methods', async ({ port }) => {
    assert.doesNotThrow(() => requireLeases('conformance', port));
    for (const m of LEASE_METHODS) assert.equal(typeof port[m], 'function', m);
  });

  run('workspaceOf answers the given workspace, else the app folder\'s .maker-workspace', async ({ port, workspace, appDir }) => {
    const ws = workspace();
    assert.equal(port.workspaceOf({ workspaceDir: ws, appDir: appDir() }), ws);
    const app = appDir();
    const derived = port.workspaceOf({ appDir: app });
    assert.equal(typeof derived, 'string');
    assert.ok(derived.endsWith('.maker-workspace'), derived);
    assert.ok(derived.startsWith(app.replace(/[\\/]+$/, '')) || derived.includes(app.replace(/^.*[\\/]/, '')), derived);
  });

  run('withBuild holds the app\'s lease for its operation only, and refuses a second build of the same app meanwhile', async ({ port, workspace }) => {
    const ws = workspace();
    let inside;
    const result = await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, async (capability) => {
      inside = capability;
      assert.equal(port.isBuildActive(capability, ws, 'contoso_app'), true, 'held while the operation runs');
      assert.equal(port.isBuildActive(capability, ws, 'contoso_other'), false, 'for its own app only');
      assert.equal(await rejectionOf(port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, () => 'second ran')), LEASE_CODES.BUILD_LOCKED);
      assert.equal(await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_other' }, () => 'other app'), 'other app', 'another app is not held');
      return 'done';
    });
    assert.equal(result, 'done', 'the operation\'s result');
    assert.ok(Object.isFrozen(inside));
    assert.equal(port.isBuildActive(inside, ws, 'contoso_app'), false, 'let go when the operation settled');
    assert.equal(await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, () => 'again'), 'again', 'free again');
  });

  run('withBuild lets the lease go when its operation fails, with the operation\'s own error', async ({ port, workspace }) => {
    const ws = workspace();
    const boom = new Error('the operation failed');
    let cap;
    await assert.rejects(port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, async (c) => { cap = c; throw boom; }), (e) => e === boom);
    assert.equal(port.isBuildActive(cap, ws, 'contoso_app'), false);
    assert.equal(await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, () => 'free'), 'free');
  });

  run('a borrowed lease runs the operation under the caller\'s capability; one not held is refused', async ({ port, workspace }) => {
    const ws = workspace();
    await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app' }, async (capability) => {
      let seen;
      await port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app', buildLease: capability }, (c) => { seen = c; });
      assert.equal(seen, capability, 'the same capability, nothing taken');
      assert.equal(port.isBuildActive(capability, ws, 'contoso_app'), true, 'the borrower does not let it go');
      assert.equal(await rejectionOf(port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_other', buildLease: capability }, () => 'ran')), LEASE_CODES.BUILD_LEASE_INVALID, 'another app\'s lease');
    });
    assert.equal(await rejectionOf(port.withBuild({ workspaceDir: ws, appUniqueName: 'contoso_app', buildLease: Object.freeze({}) }, () => 'ran')), LEASE_CODES.BUILD_LEASE_INVALID, 'a capability the port did not make');
  });

  run('isBuildActive answers false for anything that is not a held capability, and never throws', async ({ port, workspace }) => {
    const ws = workspace();
    for (const v of [undefined, null, {}, 'cap', 1]) assert.equal(port.isBuildActive(v, ws, 'contoso_app'), false);
  });

  run('acquirePages holds the app\'s pages lease until released, and refuses a second take meanwhile', async ({ port, workspace }) => {
    const ws = workspace();
    const lease = port.acquirePages(ws, 'contoso_app', {});
    assert.equal(typeof lease.release, 'function');
    assert.equal(codeOf(() => port.acquirePages(ws, 'contoso_app', {})), LEASE_CODES.PAGES_LOCKED);
    lease.release();
    const again = port.acquirePages(ws, 'contoso_app', {});
    again.release();
  });
}

module.exports = { registerLeasesConformance };
