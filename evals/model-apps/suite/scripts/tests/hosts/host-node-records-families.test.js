'use strict'; // @test area=hosts layer=unit kind=behaviour
// The record families written whole under their own record lease — the dashboard creation and unconfirmed web-resource records
// through today's own writers, and the lease protocol the managed-bindings and journal-named records share — through today's
// modules and through the Node records adapter (scripts/host/node/records.js). The adapter is not wired; these tests hold it to
// today's files before any caller is.
//   PARITY   twin folders, one change each way: the steps that changed the folder in order, every lock's contents after each
//            write, the folder after and the outcome — by value, with only origin fields set aside (helpers/records-trace.js).
//   MIXED    today's module and the adapter on ONE folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { treeOf } = require('../helpers/records-trace.js');
const harness = require('../helpers/records-harness.js');
const patterns = require('../helpers/records-patterns.js');
const kinds = require('../helpers/records-kind-patterns.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
const { deadPid } = require('../helpers/kill-target-client.js');

const BASE = makeTempDir('node-records-families-');
const HEX = 'cd'.repeat(32);
const folder = harness.folders(BASE);
const plant = (root, file, content) => fs.writeFileSync(path.join(root, file), content);

const runBoth = (scenario) => harness.runBoth(folder, scenario);

const SCENARIOS = [];
// Two kinds through today's own writers (helpers/records-kind-patterns.js): openDashboardCreations() and
// openUnconfirmedWebResources() against the adapter making the same change under the record's lease.
const ID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const dashboardsOf = (...list) => kinds.dashboardText(new Map(list.map(([name, id]) => [name.toLowerCase(), { name, id }])));
const unconfirmedOf = (...list) => kinds.unconfirmedText(new Map(list.map(([name, id, rev]) => [name.toLowerCase(), { name, id, ...(rev ? { rev } : {}) }])));
const LIVE_LOCK = (record) => (root) => plant(root, `${record}.lock`, JSON.stringify(ownerStamp()));
const DEAD_LOCK = (record) => (root) => plant(root, `${record}.lock`, JSON.stringify(ownerStamp({ pid: deadPid() })));
// A lease's age as the lease store prints it: whole for a token (`now() - at`), fractional for a lock with none (its mtime), and below
// zero when that time is ahead of the clock (a wall clock stepped back since the lock was written).
const KIND_BUSY = /could not be written \(its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age -?\d+(?:\.\d+)?ms\)\)\)/;
for (const [kind, record, recordOf] of [['dashboard', kinds.DASHBOARD_RECORD, dashboardsOf], ['unconfirmed', kinds.UNCONFIRMED_RECORD, unconfirmedOf]]) {
  const one = (root) => plant(root, record, recordOf(['Sales', ID[0]]));
  const two = (root) => plant(root, record, recordOf(['Sales', ID[0]], ['Accounts', ID[1]]));
  SCENARIOS.push(
    { title: `${record}: a first note creates the record`, pattern: `${kind}-note`, arg: { name: 'Sales', id: ID[0] }, outcome: 'done' },
    { title: `${record}: a note beside another entry`, setup: one, pattern: `${kind}-note`, arg: { name: 'Accounts', id: ID[1] }, outcome: 'done' },
    { title: `${record}: a clear of one of two entries rewrites it`, setup: two, pattern: `${kind}-clear`, arg: { name: 'Sales' }, outcome: 'done' },
    { title: `${record}: a clear of its last entry removes it`, setup: one, pattern: `${kind}-clear`, arg: { name: 'Sales' }, outcome: 'done' },
    { title: `${record}: a note whose lock a dead writer held`, setup: DEAD_LOCK(record), pattern: `${kind}-note`, arg: { name: 'Sales', id: ID[0] }, outcome: 'done' },
    {
      title: `${record}: a note whose lock a live writer holds (waited for, then busy)`, setup: LIVE_LOCK(record), pattern: `${kind}-note`, arg: { name: 'Sales', id: ID[0] }, outcome: 'busy',
      reasons: { legacy: [['busy', null, KIND_BUSY]], adapter: [['busy', null, 'its lease is busy']] },
    },
  );
}
SCENARIOS.push(
  { title: `${kinds.DASHBOARD_RECORD}: a note of the id it holds already writes nothing`, setup: (root) => plant(root, kinds.DASHBOARD_RECORD, dashboardsOf(['Sales', ID[0]])), pattern: 'dashboard-note', arg: { name: 'Sales', id: ID[0] }, outcome: 'done' },
  { title: `${kinds.UNCONFIRMED_RECORD}: a note of the id it holds already takes a revision of its own`, setup: (root) => plant(root, kinds.UNCONFIRMED_RECORD, unconfirmedOf(['Sales', ID[0], 'fedcba9876543210'])), pattern: 'unconfirmed-note', arg: { name: 'Sales', id: ID[0] }, outcome: 'done' },
);
// The protocol the other kinds written whole under their own lease share (host/record-lease.js + writeFileAtomic, unlink for an
// emptied record) — host/managed-bindings.js (through its deps.writeFileAtomic), and the `journal` name the records namespace still
// holds (engine/ports/records-namespace.js). These drive that protocol, not any module's writer: the records are only bytes here.
for (const prefix of ['managed-bindings', 'journal']) {
  const name = `${prefix}.${HEX}.json`;
  SCENARIOS.push(
    { title: `protocol, ${prefix} name: created`, pattern: 'record-write', arg: { name, text: '{"schemaVersion":1}\n' }, outcome: 'done' },
    { title: `protocol, ${prefix} name: replaced`, setup: (root) => plant(root, name, '{"schemaVersion":1}\n'), pattern: 'record-write', arg: { name, text: '{"schemaVersion":1,"n":2}\n' }, outcome: 'done' },
    { title: `protocol, ${prefix} name: removed with its last entry`, setup: (root) => plant(root, name, '{}\n'), pattern: 'record-remove', arg: { name }, outcome: 'done' },
    { title: `protocol, ${prefix} name: written over a dead writer's lock`, setup: DEAD_LOCK(name), pattern: 'record-write', arg: { name, text: '{}\n' }, outcome: 'done' },
    {
      title: `protocol, ${prefix} name: a live writer's lock (waited for, then busy)`, setup: LIVE_LOCK(name), pattern: 'record-write', arg: { name, text: '{}\n' }, outcome: 'busy',
      reasons: { legacy: [['busy', null, /^its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age -?\d+(?:\.\d+)?ms\)\)$/]] },
    },
  );
}

for (const scenario of SCENARIOS) test(`PARITY ${scenario.pattern} ${scenario.title}`, async () => { await runBoth(scenario); });

test('PARITY the comparison fails a wrong adapter: other bytes, or a clear that empties the record instead of removing it', async () => {
  const arg = { name: 'Sales', id: ID[0] };
  const wrongValue = (ctx) => patterns.adapter['dashboard-note'](ctx, { ...arg, id: ID[1] });
  await assert.rejects(runBoth({ pattern: 'dashboard-note', arg, outcome: 'done', adapterPattern: wrongValue }), /the folder after/);
  const record = kinds.DASHBOARD_RECORD;
  const emptied = async ({ port }) => {
    const r = await port.withLease(record, { family: 'record' }, async (lease) => (await port.replaceUnderLease(lease, record, new Uint8Array(0))).kind);
    return r.value;
  };
  await assert.rejects(runBoth({ setup: (root) => plant(root, record, dashboardsOf(['Sales', ID[0]])), pattern: 'dashboard-clear', arg: { name: 'Sales' }, outcome: 'done', adapterPattern: emptied }), /the steps/);
});

// ---- both on one folder ------------------------------------------------------------------------------------------------------
test('MIXED in-process: a dashboard creation and an unconfirmed web resource noted by today\'s writer and by the adapter, each cleared by the other', async () => {
  for (const kind of ['dashboard', 'unconfirmed']) {
    const root = folder('mixed');
    const ctx = { port: createNodeRecords({ root, clock: createNodeClock() }).port };
    assert.equal(patterns.legacy[`${kind}-note`](root, { name: 'Sales', id: ID[0] }), 'done');
    assert.equal(await patterns.adapter[`${kind}-note`](ctx, { name: 'Accounts', id: ID[1] }), 'done');
    assert.equal(patterns.legacy[`${kind}-clear`](root, { name: 'Accounts' }), 'done', 'today\'s writer reads and clears the adapter\'s entry');
    assert.equal(await patterns.adapter[`${kind}-clear`](ctx, { name: 'Sales' }), 'done');
    assert.deepEqual(treeOf(root), [], `${kind}: the record went with its last entry`);
  }
});
