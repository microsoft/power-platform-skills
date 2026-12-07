'use strict';
// Conformance cases for a `storage` port (engine/ports/storage.js), for any host. Register them with a fixture factory:
//
//   registerStorageConformance('memory host', async () => fixture)
//
// A fixture is made fresh for every case:
//   port                  the storage port under test;
//   allocated?()          how many temporary workspaces the host holds now (the failed-open case runs only with it);
//   inject?(target, s)    'storage.open' { fail: true }: the next open allocates, fails and must clean up after itself;
//   finish({ misuse })    the host's own end-of-case checks; `misuse` is how many calls the case made that the contract
//                         refuses on purpose, so a host that records refused calls can expect exactly that many.
//
// What this suite does NOT certify, because it needs the SDK's real session around the storage: that a session is drained and
// disposed before its storage is released, and that a child view releases nothing an owner still holds (the owner / child
// release order). Those belong to an integration fixture over the real SDK session; a host passing this suite has not shown
// them. Nor does it show persistence across a restart, or quota and zero-size bounds.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkStorage, checkStorageOpened } = require('../../../../../../plugins/model-apps/engine/ports/storage.js');

const TEMPORARY = Object.freeze(['preview', 'isolated-read', 'scratch']);
// WorkspaceStorage keys are arrays of path segments, as the SDK passes them.
const KEPT = Object.freeze(['conformance', 'kept.json']);
const TEMP = Object.freeze(['conformance', 'temp.json']);
const READER = Object.freeze(['conformance', 'reader.json']);
const roleFor = (purpose) => (purpose === 'apply' ? 'provision' : 'scratch');
// A temporary purpose is opened under either role: verify opens isolated readers in a scratch session, and a dry run opens its
// provision preview under the provision role.
const ROLES = Object.freeze(['provision', 'scratch']);
const WORKSPACE_CALLS = Object.freeze([['readText', [TEMP]], ['writeTextAtomic', [TEMP, 'late']], ['deleteFile', [TEMP]], ['deleteByPrefix', [['conformance']]]]);

function registerStorageConformance(label, makeFixture) {
  const run = (name, body, { when, misuse = 0 } = {}) => test(`${label}: storage: ${name}`, async (t) => {
    const fixture = await makeFixture();
    const why = when ? when(fixture) : null;
    if (why) { t.skip(why); await fixture.finish({ misuse: 0 }); return; }
    await body(fixture);
    await fixture.finish({ misuse: typeof misuse === 'function' ? misuse(fixture) : misuse });
  });
  const open = async (port, purpose) => {
    const opened = await port.open({ role: roleFor(purpose), purpose });
    assert.deepEqual(checkStorageOpened(opened), []);
    return opened;
  };
  const serves = (purpose) => (f) => (f.port.purposes.includes(purpose) ? null : `the port does not serve ${purpose}`);

  run('the port has the contract\'s shape; every declared purpose opens a WorkspaceStorage and releases', async ({ port }) => {
    assert.deepEqual(checkStorage(port), []);
    for (const purpose of port.purposes) {
      const opened = await open(port, purpose);
      await opened.release();
    }
  });

  run('apply is one persistent workspace: what one session wrote, the next one reads', async ({ port }) => {
    const first = await open(port, 'apply');
    await first.storage.writeTextAtomic(KEPT, '{"kept":true}');
    await first.release();
    const second = await open(port, 'apply');
    assert.equal(await second.storage.readText(KEPT), '{"kept":true}');
    await second.storage.deleteFile(KEPT);
    await second.release();
  }, { when: serves('apply') });

  run('a temporary workspace is fresh every time, under either role, and never writes the persistent one', async ({ port }) => {
    for (const purpose of TEMPORARY.filter((p) => port.purposes.includes(p))) {
      for (const role of ROLES) {
        const first = await port.open({ role, purpose });
        assert.deepEqual(checkStorageOpened(first), []);
        await first.storage.writeTextAtomic(TEMP, `${purpose} ${role}`);
        await first.release();
        const second = await port.open({ role, purpose });
        assert.equal(await second.storage.readText(TEMP), null, `${purpose} under ${role} kept what an earlier session wrote`);
        await second.release();
        if (port.purposes.includes('apply')) {
          const persistent = await open(port, 'apply');
          assert.equal(await persistent.storage.readText(TEMP), null, `${purpose} under ${role} wrote the persistent workspace`);
          await persistent.release();
        }
      }
    }
  });

  run('the storage an open handed out refuses every call once it was released, for every purpose', async ({ port }) => {
    for (const purpose of port.purposes) {
      const opened = await open(port, purpose);
      const { storage } = opened;
      await opened.release();
      for (const [method, args] of WORKSPACE_CALLS) {
        await assert.rejects(async () => storage[method](...args), `${purpose}: ${method} after release`);
      }
    }
    if (port.purposes.includes('apply')) {
      const persistent = await open(port, 'apply');
      assert.equal(await persistent.storage.readText(TEMP), null, 'a refused late write reached the persistent workspace');
      await persistent.release();
    }
  }, { misuse: (f) => f.port.purposes.length * WORKSPACE_CALLS.length });

  run('isolated-read opens are independent while both are open', async ({ port }) => {
    const one = await open(port, 'isolated-read');
    const two = await open(port, 'isolated-read');
    await one.storage.writeTextAtomic(READER, 'one');
    assert.equal(await two.storage.readText(READER), null);
    await one.release();
    await two.release();
  }, { when: serves('isolated-read') });

  run('apply under any role but provision is refused', async ({ port }) => {
    await assert.rejects(async () => port.open({ role: 'scratch', purpose: 'apply' }));
  }, { when: serves('apply'), misuse: 1 });

  run('an open that fails cleans up its own allocation', async ({ port, allocated, inject }) => {
    const purpose = TEMPORARY.find((p) => port.purposes.includes(p));
    const before = allocated();
    inject('storage.open', { fail: true });
    await assert.rejects(port.open({ role: roleFor(purpose), purpose }));
    assert.equal(allocated(), before);
  }, { when: (f) => (!f.inject || !f.allocated ? 'the host cannot fail an open on purpose and count its allocations' : TEMPORARY.some((p) => f.port.purposes.includes(p)) ? null : 'the port serves no temporary purpose') });

  run('release is safe to call again, and frees the allocation once', async ({ port, allocated }) => {
    const purpose = TEMPORARY.find((p) => port.purposes.includes(p)) || 'apply';
    const before = allocated ? allocated() : 0;
    const opened = await open(port, purpose);
    await opened.release();
    await opened.release();
    if (allocated) assert.equal(allocated(), before);
  });
}

module.exports = { registerStorageConformance };
