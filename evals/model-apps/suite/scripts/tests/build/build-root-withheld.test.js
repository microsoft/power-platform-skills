'use strict'; // @test area=build layer=root kind=behaviour
// What the run withheld, as the engine build root hands it back: on the engine route the record of withheld publication scopes
// stays in the run's publication barrier, which the root never hands out. The root answers `withheld()` instead: a frozen,
// data-only snapshot taken when the run ends (on success, on a halt and on a failed end alike), each item as the barrier reports it
// (`{table|dashboard, blockedBy, skipped}`, the shape the build's report describes), empty before the end and whenever nothing
// could be withheld. Driven over a real build root on a loopback Dataverse, its permits sent through the root's own producer.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { witness, failure, reachable } = require('../helpers/build-root-witness.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../helpers/gate-pairs-dispatch.js');

const bagOf = (w) => w.counts.sealed[w.counts.sealed.length - 1].ops;
// The lease's producer for a selection the test registers first, as the trusted workspace code does (presenting one registers nothing).
const producerOf = (w, lease) => {
  const sel = Object.freeze({});
  w.counts.sealed[w.counts.sealed.length - 1].ref.bound.workspaces({ purpose: 'base', operation: 'publish', base: 'provision' }).register(sel, lease.provisionSdk);
  return bagOf(w).publication(sel);
};
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);
const LABEL = 'a managed create of account ended unknown';

// One attempt that publishes two tables through the root's producer, one withheld by the barrier and one sent: answers the
// permits' callbacks and their answers.
async function publishTwo(w, barrier) {
  const journal = [];
  const store = Object.freeze({ ...D.fakeStore(journal), snapshot: () => ({}) });
  w.built.latchBindingGroups({ store });
  const answers = await w.built.withAttempt('attempt', async (lease) => {
    const port = producerOf(w, lease);
    barrier.block('account', LABEL);
    const publish = (table) => {
      const { role, ...args } = D.permitOf(journal, `permit-${table}`, { type: 'table', table });
      assert.equal(role, 'dataverse');
      return settled(port.permit(args, (p) => p.dataverse.post(`${w.server.origin}/api/data/v9.2/PublishXml`, D.publishOf([table]))));
    };
    return [await publish('account'), await publish('contact')];
  });
  return { journal, answers, store };
}

function assertSnapshot(list, barrier, store) {
  assert.ok(Array.isArray(list) && Object.isFrozen(list));
  assert.deepEqual(list.map((w) => w.table), ['account'], 'the withheld scope, once; the sent one is absent');
  const [item] = list;
  assert.deepEqual(Object.keys(item).sort(), ['blockedBy', 'skipped', 'table']);
  assert.deepEqual(item.blockedBy, [LABEL], 'the reason, as the barrier reports it');
  assert.deepEqual(list, barrier.withheld(), 'the barrier\'s own report, item for item');
  const values = reachable(list);
  for (const live of [barrier, store, ...Object.values(barrier)]) assert.equal(values.has(live), false, 'neither the barrier nor the store is reachable');
  // Data only: plain arrays and records of strings, each frozen, nothing else held by an own member.
  const own = [list];
  while (own.length) {
    const value = own.pop();
    assert.ok([Array.prototype, Object.prototype].includes(Object.getPrototypeOf(value)), 'a plain array or record');
    assert.ok(Object.isFrozen(value), 'frozen at every level');
    for (const member of Object.values(value)) {
      if (typeof member === 'string') continue;
      assert.equal(typeof member, 'object', 'data only');
      own.push(member);
    }
  }
}

test('a run that withheld a scope hands back that scope and its reason once its end has run, on a success and on a final halt', async () => {
  for (const [what, outcome] of [
    ['success', { r: { ok: true }, thrown: null }],
    ['final halt', { r: undefined, thrown: { error: Object.assign(new Error('the build halted'), { code: 'halted' }) } }],
  ]) {
    const barrier = createPublicationBarrier();
    const w = await witness({ writeRootExtra: { barrier } });
    try {
      const { answers, journal, store } = await publishTwo(w, barrier);
      assert.equal(answers[1], 200, `${what}: contact sent`);
      assert.notEqual(answers[0], 200, `${what}: account not sent`);
      assert.deepEqual(journal.filter((t) => t.startsWith('permit')), ['permit withheld', 'permit dispatch'], `${what}: account withheld, contact sent`);
      assert.deepEqual(w.built.withheld(), [], `${what}: nothing is handed back before the end`);
      await w.built.settle(outcome);
      const list = w.built.withheld();
      assertSnapshot(list, barrier, store);
      assert.notEqual(list, barrier);
      assert.equal(w.built.withheld(), list, `${what}: one snapshot, read as often as asked`);
      barrier.block('contact', 'blocked after the end');
      assert.deepEqual(w.built.withheld().map((x) => x.table), ['account'], `${what}: taken at the end, not a live view`);
    } finally { await w.server.close(); }
  }
});

test('a failed end still hands back what the run withheld', async () => {
  const barrier = createPublicationBarrier();
  const w = await witness({ writeRootExtra: { barrier } });
  try {
    const { store } = await publishTwo(w, barrier);
    const end = await w.built.settle({ r: { ok: true }, thrown: null }, async () => { throw new Error('the certification read failed'); });
    assert.equal(end.status, 'failed');
    assertSnapshot(w.built.withheld(), barrier, store);
  } finally { await w.server.close(); }
});

test('with nothing that could be withheld the list is empty: no lease opened, a refused lease, no latched store, no barrier', async () => {
  const cases = [
    ['no lease opened', { writeRootExtra: { barrier: createPublicationBarrier() } }, async () => {}],
    ['a refused lease', { writeRootExtra: { barrier: createPublicationBarrier() }, makers: { plain: () => { throw new Error('no plain port'); } } },
      async (w) => { assert.ok(await failure(w.built.withAttempt('attempt', async () => {}))); }],
    ['no latched store', { writeRootExtra: { barrier: createPublicationBarrier() } }, async (w) => {
      await w.built.withAttempt('attempt', async (lease) => {
        const { role, ...args } = D.permitOf([], 'permit-1', { type: 'table', table: 'account' });
        assert.equal(role, 'dataverse');
        assert.equal(await settled(producerOf(w, lease).permit(args, () => 'unsent')), 'protected-store-missing');
      });
    }],
    ['no barrier', {}, async (w) => { await w.built.withAttempt('attempt', async () => {}); }],
  ];
  for (const [what, options, run] of cases) {
    const w = await witness(options);
    try {
      await run(w);
      await w.built.settle({ r: { ok: true }, thrown: null });
      const list = w.built.withheld();
      assert.deepEqual(list, [], what);
      assert.ok(Object.isFrozen(list), what);
      assert.equal(w.server.seen.filter((s) => s.method !== 'GET').length, 0, `${what}: nothing sent`);
    } finally { await w.server.close(); }
  }
});

test('a withheld list that cannot be read is carried as a failed clean-up step of the end, never in place of it, and the list is empty', async () => {
  const readError = new Error('the item cannot be read');
  const reports = {
    'an item that throws on read': () => [Object.defineProperty({}, 'dashboard', { enumerable: true, get() { throw readError; } })],
    'a report that throws': () => { throw readError; },
  };
  for (const [what, report] of Object.entries(reports)) {
    for (const [how, outcome, primary] of [
      ['success', { r: { ok: true }, thrown: null }, null],
      ['final halt', { r: undefined, thrown: { error: Object.assign(new Error('the build halted'), { code: 'halted' }) } }, 'halted'],
    ]) {
      const barrier = Object.freeze({ ...createPublicationBarrier(), withheld: report });
      const w = await witness({ writeRootExtra: { barrier } });
      try {
        await w.built.withAttempt('attempt', async () => {});
        const end = await w.built.settle(outcome);
        const label = `${what}, ${how}`;
        assert.equal(end.status, 'failed', label);
        assert.equal(end.error, primary ? outcome.thrown.error : readError, `${label}: the end's own failure stands first`);
        assert.deepEqual(end.cleanup.map((c) => c.step), ['withheld'], label);
        assert.equal(end.cleanup[0].error, readError, label);
        const list = w.built.withheld();
        assert.deepEqual(list, [], label);
        assert.ok(Object.isFrozen(list), label);
      } finally { await w.server.close(); }
    }
  }
});