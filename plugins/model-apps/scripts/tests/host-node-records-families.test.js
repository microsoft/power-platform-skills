'use strict';
// The record families written whole under their own record lease — the journals of lib/journal-node-files.js (a JSON journal and
// the web-resource record as a journal family), the dashboard creation and unconfirmed web-resource records through today's own
// writers, and the lease protocol the managed-bindings and journal records share — through today's modules and through the Node
// records adapter (scripts/host/node/records.js, with the journal's cells over it in
// scripts/host/node/records-journal.js). The adapter is not wired; these tests hold it to today's files before any caller is.
//   PARITY   twin folders, one change each way: the steps that changed the folder in order, every lock's contents after each
//            write, the folder after and the outcome — by value, with only origin fields set aside (helpers/records-trace.js).
//   MIXED    today's module and the adapter on ONE folder, in this process and from another process.
//   KILLED   a process killed after each step of a change: each side finds what the change's commit point says, before and after
//            a restart, and the next writer of either kind takes the dead writer's lock.
const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { treeOf } = require('./helpers/records-trace.js');
const harness = require('./helpers/records-harness.js');
const patterns = require('./helpers/records-patterns.js');
const { FAMILIES } = require('./helpers/records-journal-patterns.js');
const kinds = require('./helpers/records-kind-patterns.js');
const { createNodeRecords } = require('../host/node/records.js');
const { createNodeClock } = require('../host/node/clock.js');
const { ownerStamp } = require('../lib/process-owner.js');
const { deadPid } = require('./helpers/kill-target-client.js');

const BASE = makeTempDir('node-records-families-');
const SCOPE = 'https://contoso.crm.dynamics.com';
const HEX = 'cd'.repeat(32);
const VALUES = {
  json: [{ step: 'one', n: 1 }, { step: 'two', n: 2 }],
  web: [[{ name: 'contoso_/a.js', id: '11111111-1111-4111-8111-111111111111' }],
    [{ name: 'contoso_/a.js', id: '11111111-1111-4111-8111-111111111111', rev: '0123456789abcdef' }, { name: 'contoso_/B.js', id: '22222222-2222-4222-8222-222222222222' }]],
};
const fileOf = (family) => FAMILIES[family].fileName(SCOPE);
const folder = harness.folders(BASE);
const { child } = harness;
const plant = (root, file, content) => fs.writeFileSync(path.join(root, file), content);
const legacyBegin = (root, family, value) => patterns.legacy['journal-begin'](root, { family, scope: SCOPE, value });

const runBoth = (scenario) => harness.runBoth(folder, scenario);
const runOne = (side, root, pattern, arg) => harness.runOne(side, root, pattern, arg);

// The adapter's own words for the same refusals: it names the record, not its path, and says its lease is busy.
const ADAPTER_BUSY = (family) => [['busy', 'JOURNAL_WRITE_FAILED', `the record ${fileOf(family)} was not changed: its lease is busy`]];
const ADAPTER_UNREADABLE = (family) => [['unreadable', null, `${fileOf(family)} is not a plain file of a record`]];
const SCENARIOS = [];
for (const family of ['json', 'web']) {
  const [one, two] = VALUES[family];
  const there = (root) => legacyBegin(root, family, one);
  const arg = (value) => ({ family, scope: SCOPE, value });
  SCENARIOS.push(
    { title: `${family}: a first record`, pattern: 'journal-begin', arg: arg(one), outcome: 'done' },
    { title: `${family}: a begin where the record is there`, setup: there, pattern: 'journal-begin', arg: arg(two), outcome: 'conflict' },
    { title: `${family}: a record replaced at its revision`, setup: there, pattern: 'journal-replace', arg: arg(two), outcome: 'done' },
    { title: `${family}: a record released at its revision`, setup: there, pattern: 'journal-release', arg: arg(), outcome: 'done' },
    { title: `${family}: a release with no record`, pattern: 'journal-release', arg: arg(), outcome: 'conflict' },
    {
      title: `${family}: a record whose lock a dead writer held`, pattern: 'journal-begin', arg: arg(one), outcome: 'done',
      setup: (root) => plant(root, `${fileOf(family)}.lock`, JSON.stringify(ownerStamp({ pid: deadPid() }))),
    },
    {
      title: `${family}: a record whose lock a live writer holds (waited for, then busy)`, pattern: 'journal-begin', arg: arg(one), outcome: 'busy',
      reasons: {
        legacy: [['busy', 'JOURNAL_WRITE_FAILED', /^the record .+ was not changed: its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age \d+ms\)\)$/]],
        adapter: ADAPTER_BUSY(family),
      },
      setup: (root) => plant(root, `${fileOf(family)}.lock`, JSON.stringify(ownerStamp())),
    },
    {
      title: `${family}: a record that is a folder is no record (an error, nothing changed)`, pattern: 'journal-replace', arg: arg(two),
      setup: (root) => fs.mkdirSync(path.join(root, fileOf(family))), outcome: 'unreadable',
      reasons: { legacy: [['unreadable', null, new RegExp(`[\\\\/]${fileOf(family)} is not a plain file of a record$`)]], adapter: ADAPTER_UNREADABLE(family) },
    },
  );
}
// Two kinds through today's own writers (helpers/records-kind-patterns.js): openDashboardCreations() and
// openUnconfirmedWebResources() against the adapter making the same change under the record's lease.
const ID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const dashboardsOf = (...list) => kinds.dashboardText(new Map(list.map(([name, id]) => [name.toLowerCase(), { name, id }])));
const unconfirmedOf = (...list) => kinds.unconfirmedText(new Map(list.map(([name, id, rev]) => [name.toLowerCase(), { name, id, ...(rev ? { rev } : {}) }])));
const LIVE_LOCK = (record) => (root) => plant(root, `${record}.lock`, JSON.stringify(ownerStamp()));
const DEAD_LOCK = (record) => (root) => plant(root, `${record}.lock`, JSON.stringify(ownerStamp({ pid: deadPid() })));
const KIND_BUSY = /could not be written \(its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age \d+ms\)\)\)/;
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
// The protocol the other kinds written whole under their own lease share (lib/record-lease.js + writeFileAtomic, unlink for an
// emptied record) — lib/managed-bindings.js (through its deps.writeFileAtomic) and the journal records. These drive that protocol,
// not those modules' writers: their records are only bytes here.
for (const prefix of ['managed-bindings', 'journal']) {
  const name = `${prefix}.${HEX}.json`;
  SCENARIOS.push(
    { title: `protocol, ${prefix} name: created`, pattern: 'record-write', arg: { name, text: '{"schemaVersion":1}\n' }, outcome: 'done' },
    { title: `protocol, ${prefix} name: replaced`, setup: (root) => plant(root, name, '{"schemaVersion":1}\n'), pattern: 'record-write', arg: { name, text: '{"schemaVersion":1,"n":2}\n' }, outcome: 'done' },
    { title: `protocol, ${prefix} name: removed with its last entry`, setup: (root) => plant(root, name, '{}\n'), pattern: 'record-remove', arg: { name }, outcome: 'done' },
    { title: `protocol, ${prefix} name: written over a dead writer's lock`, setup: DEAD_LOCK(name), pattern: 'record-write', arg: { name, text: '{}\n' }, outcome: 'done' },
    {
      title: `protocol, ${prefix} name: a live writer's lock (waited for, then busy)`, setup: LIVE_LOCK(name), pattern: 'record-write', arg: { name, text: '{}\n' }, outcome: 'busy',
      reasons: { legacy: [['busy', null, /^its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age \d+ms\)\)$/]] },
    },
  );
}

for (const scenario of SCENARIOS) test(`PARITY ${scenario.pattern} ${scenario.title}`, async () => { await runBoth(scenario); });

test('PARITY the comparison fails a wrong adapter: other bytes, or a release that empties the record instead of removing it', async () => {
  const [one, two] = VALUES.json;
  const arg = { family: 'json', scope: SCOPE, value: one };
  const wrongValue = (ctx) => patterns.adapter['journal-begin'](ctx, { ...arg, value: two });
  await assert.rejects(runBoth({ pattern: 'journal-begin', arg, outcome: 'done', adapterPattern: wrongValue }), /the folder after/);
  const emptied = async ({ port }) => {
    const r = await port.withLease(fileOf('json'), { family: 'record' }, async (lease) => (await port.replaceUnderLease(lease, fileOf('json'), new Uint8Array(0))).kind);
    return r.value;
  };
  await assert.rejects(runBoth({ setup: (root) => legacyBegin(root, 'json', one), pattern: 'journal-release', arg, outcome: 'done', adapterPattern: emptied }), /the steps/);
});

// ---- both on one folder ------------------------------------------------------------------------------------------------------
test('MIXED in-process: a journal begun by today\'s cells is replaced by the adapter\'s and released by today\'s, and each reads the other\'s', async () => {
  for (const family of ['json', 'web']) {
    const root = folder('mixed');
    const clock = createNodeClock();
    const port = createNodeRecords({ root, clock }).port;
    const [one, two] = VALUES[family];
    const arg = (value) => ({ family, scope: SCOPE, value });
    assert.equal(await patterns.legacy['journal-begin'](root, arg(one)), 'done');
    assert.equal(await patterns.adapter['journal-begin']({ port, clock }, arg(two)), 'conflict', 'the adapter sees today\'s record');
    assert.equal(await patterns.adapter['journal-replace']({ port, clock }, arg(two)), 'done');
    assert.equal(await patterns.legacy['journal-begin'](root, arg(one)), 'conflict', 'today\'s cells see the adapter\'s record');
    assert.equal(await patterns.legacy['journal-release'](root, arg()), 'done');
    assert.equal(await patterns.adapter['journal-release']({ port, clock }, arg()), 'conflict');
    assert.deepEqual(treeOf(root), []);
  }
});

test('MIXED in-process: while the adapter holds a journal record\'s lease, today\'s cells wait their bound and are refused; after, both write', async () => {
  const root = folder('mixed');
  const clock = createNodeClock();
  const port = createNodeRecords({ root, clock }).port;
  const name = fileOf('json');
  const held = await port.withLease(name, { family: 'record' }, async () => legacyBegin(root, 'json', VALUES.json[0]));
  assert.deepEqual(held, { kind: 'held', value: 'busy' });
  assert.equal(await legacyBegin(root, 'json', VALUES.json[0]), 'done');
  assert.equal(await patterns.adapter['journal-begin']({ port, clock }, { family: 'json', scope: SCOPE, value: VALUES.json[1] }), 'conflict');
});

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

afterEach(harness.endAll);

test('MIXED across processes: a journal record\'s lease held by another process — today\'s or the adapter\'s — is waited for, then the change is made', async () => {
  for (const holder of ['legacy', 'adapter']) {
    for (const writer of ['legacy', 'adapter']) {
      const root = folder('process');
      const h = child(['hold', holder, 'record', root, fileOf('web'), '500']);
      await h.waitFor(/^held /m);
      const { outcome } = await runOne(writer, root, 'journal-begin', { family: 'web', scope: SCOPE, value: VALUES.web[0] });
      assert.equal(outcome, 'done', `a ${writer} begin behind a ${holder} holder`);
      await h.finish(/^released$/m);
    }
  }
});

// ---- killed in the middle --------------------------------------------------------------------------------------------------
// The commit point of each change: the rename of its staging file over the record (begin, replace), the removal of the record
// (release). Killed before it, the record is as it was; at or after it, it is the new one; the dead writer's lock may be left.
const KILLED = [
  { pattern: 'journal-begin', before: null, after: 0, commit: /^rename .+\.<tmp> [^ ]+\.json$/ },
  { pattern: 'journal-replace', before: 0, after: 1, commit: /^rename .+\.<tmp> [^ ]+\.json$/ },
  { pattern: 'journal-release', before: 0, after: null, commit: /^remove [^ ]+\.json$/ },
];
async function journalRead(side, root, family) {
  if (side === 'legacy') return require('../lib/journal-node-files.js').createNodeFilesJournal({ workspaceDir: root, family: FAMILIES[family] }).read(SCOPE);
  const { createJournal } = require('../../engine/journal/journal.js');
  const { createRecordsCells } = require('../host/node/records-journal.js');
  const port = createNodeRecords({ root, clock: createNodeClock() }).port;
  return createJournal({ codec: FAMILIES[family].codec, durable: true, cells: createRecordsCells({ port, family: FAMILIES[family] }) }).read(SCOPE);
}
for (const k of KILLED) {
  test(`KILLED ${k.pattern} after each step, by today's cells and by the adapter's: each side reads what the commit point says, and the next writer of either kind goes on`, async () => {
    for (const family of ['json', 'web']) {
      const values = VALUES[family];
      const expect = (index) => (index === null ? null : JSON.stringify(values[index]));
      const valueArg = k.pattern === 'journal-release' ? undefined : values[k.after];
      const arg = JSON.stringify({ family, scope: SCOPE, value: valueArg });
      // The steps of one whole run, to kill after each.
      const probe = folder('probe');
      if (k.before !== null) await legacyBegin(probe, family, values[k.before]);
      const whole = (await runOne('legacy', probe, k.pattern, JSON.parse(arg))).trace.steps;
      const commitAt = whole.findIndex((s) => k.commit.test(s)) + 1;
      assert.ok(commitAt > 0, `the commit point is a step of ${k.pattern}: ${whole.join(' | ')}`);
      for (const side of ['legacy', 'adapter']) {
        for (let n = 1; n < whole.length; n += 1) {
          const root = folder(`killed-${side}`);
          if (k.before !== null) await legacyBegin(root, family, values[k.before]);
          const c = child(['write', side, k.pattern, root, String(n), arg]);
          await c.waitFor(new RegExp(`^stopped ${n}$`, 'm'));
          await c.kill();
          const committed = n >= commitAt;
          const want = committed ? expect(k.after) : expect(k.before);
          for (const reader of ['legacy', 'adapter']) {
            const got = await journalRead(reader, root, family);
            assert.equal(got === null ? null : JSON.stringify(got.value), want, `${side} killed after step ${n} (${whole[n - 1]}), read by ${reader}`);
          }
          // The dead writer's lock is taken over by the next writer, of either kind.
          const next = n % 2 ? 'adapter' : 'legacy';
          const { outcome } = await runOne(next, root, 'journal-begin', { family, scope: SCOPE, value: values[0] });
          assert.equal(outcome, want === null ? 'done' : 'conflict', `the ${next} writer after the kill`);
          assert.ok(!treeOf(root).some(([file]) => file.endsWith('.lock')), 'no lock is left once the next writer is done');
        }
      }
    }
  });
}
