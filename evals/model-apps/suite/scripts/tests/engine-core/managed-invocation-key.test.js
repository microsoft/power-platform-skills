'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The owner continuity witness (host/managed-epoch-hold.js) is held per store handle and owned by a key the claiming invocation
// mints (engine/build/managed-lifecycle.js). Two invocations of one group share the build's latched handle, so only a key of each
// invocation's own tells a stale invocation's write from the claiming one's: a key shared by the lease (or the module) would let
// a stale facet's write keep the new claimant's witness, and a send it should refuse would be granted. Every claim (a reclaim
// of a refused activation included) relies on this, so it is pinned here at the lifecycle, with no network and no lease.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManagedLifecycle } = require('../../../../../../plugins/model-apps/engine/build/managed-lifecycle.js');

test('every managed invocation on one lease carries a key of its own; a stale invocation\'s facet keeps its own', async () => {
  const writes = [];
  const latched = Object.freeze({
    markSending: (token, expected, o, key) => { writes.push(key); return { epoch: 1 }; },
    noteSaved: (token, note, key) => { writes.push(key); },
  });
  const nop = () => {};
  const facets = [];
  const lc = createManagedLifecycle({
    publication: nop, takeOwner: nop, workspaces: () => ({ register: nop, close: nop }), ordinary: nop, retire: nop,
    store: () => latched, live: () => true, bases: { provision: {}, sdk: {} }, operation: 'build',
    runManagedFeature: async (args) => { facets.push(args.store); args.store.markSending('t', {}, {}); args.store.noteSaved('t', {}); return null; },
  });
  for (const base of ['sdk', 'sdk', 'provision']) await lc.managed(base)({ family: 'rule', key: 'account/hide' });
  assert.equal(writes.length, 6);
  const keys = [0, 2, 4].map((i) => writes[i]);
  for (const [i, k] of keys.entries()) {
    assert.ok(k !== null && typeof k === 'object', `invocation ${i} writes with a key`);
    assert.equal(writes[2 * i + 1], k, `invocation ${i}'s claim and saved note carry one key`);
  }
  assert.equal(new Set(keys).size, 3, 'no two invocations on the lease share a key');
  facets[0].noteSaved('t', {});
  assert.equal(writes.at(-1), keys[0], 'the earlier invocation\'s facet still writes with its own key');
  assert.notEqual(writes.at(-1), keys[1]);
});
