'use strict'; // @test area=hosts layer=unit kind=behaviour
// A teardown's release of its fence (releaseTombstone in host/apply-snapshot-store.js) through today's module and through the Node
// records adapter (scripts/host/node/records.js), when it is NOT the last: today's drops the finishing teardown's id from the
// snapshot, tombstones it again and rotates its generation, so a build that read the old generation is fenced still; with `keep`
// (a teardown that failed) it does the same even when no other teardown is left, and the snapshot stays. The adapter is not
// wired; these tests hold it to today's files before any caller is.
//   PARITY      twin folders, one release each way, with the generation source made the same for both sides for the run, so the
//               snapshots compare byte for byte: remaining ids, generation, debt and markers.
//   TRANSCRIPT  two live teardowns released one after the other — the first by one side, the second by the other.
//   KILLED      a release killed after each step: each side reads the ids and generation the commit point says.
const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { treeOf } = require('../helpers/records-trace.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const harness = require('../helpers/records-harness.js');
const { writeFileAtomic, markDistrusted, readSnapshot } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { makeEnvelope, serializeEnvelope, tombstone, isTombstoned } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const { deadPid } = require('../helpers/kill-target-client.js');

const BASE = makeTempDir('node-records-teardown-');
const folder = harness.folders(BASE);
afterEach(harness.endAll);
const STARTED = Date.now();
const SNAPSHOT = 'apply-snapshot.json';

// A tombstoned snapshot with these teardowns in flight, and one distrust marker.
const fenced = (teardowns) => (root) => {
  const envelope = makeEnvelope({}, { generation: 'g-tomb' });
  tombstone(envelope);
  envelope.teardowns = teardowns.map(([id, pid, at]) => ({ id, pid, at: at === undefined ? STARTED : at }));
  writeFileAtomic(path.join(root, SNAPSHOT), serializeEnvelope(envelope));
  markDistrusted(root, { reason: 'torn down' });
};
const TWO_LIVE = fenced([['teardown-1', process.pid], ['teardown-2', process.pid]]);

// The generations a release mints come from crypto.randomUUID (newGeneration, host/apply-snapshot.js), read at each call; both sides
// start the run from the same sequence, so a rotated generation is the same value on both.
const realUUID = crypto.randomUUID;
let minted = 0;
const sameGenerations = () => { minted = 0; crypto.randomUUID = () => `00000000-0000-4000-8000-${String((minted += 1)).padStart(12, '0')}`; };
afterEach(() => { crypto.randomUUID = realUUID; });
const runBoth = (scenario) => harness.runBoth(folder, { before: sameGenerations, ...scenario });
const state = (root) => {
  const envelope = readSnapshot(root);
  return envelope && { ids: (envelope.teardowns || []).map((t) => t.id), generation: envelope.generation, tombstoned: isTombstoned(envelope) };
};
const markers = (root) => fs.readdirSync(root).filter((n) => n.startsWith('apply-snapshot.distrust.')).length;

const SCENARIOS = [
  { title: 'one of two live teardowns finishes: its id goes, the snapshot is tombstoned again and its generation rotated', setup: TWO_LIVE, arg: { teardownId: 'teardown-1' }, outcome: 'left', ids: ['teardown-2'] },
  { title: 'a failed teardown (keep) while another is live: the same, and it says another is left', setup: TWO_LIVE, arg: { teardownId: 'teardown-1', keep: true }, outcome: 'kept left', ids: ['teardown-2'] },
  { title: 'a failed teardown (keep) that is the last: the snapshot stays, tombstoned, with no teardown and a new generation', setup: fenced([['teardown-1', process.pid]]), arg: { teardownId: 'teardown-1', keep: true }, outcome: 'kept', ids: [] },
  { title: 'the other teardown\'s process is gone: it is not live, so this release is the last', setup: fenced([['teardown-1', process.pid], ['teardown-2', deadPid()]]), arg: { teardownId: 'teardown-1' }, outcome: 'done', ids: null },
  { title: 'the other teardown has not beaten for longer than the staleness window: it is not live either', setup: fenced([['teardown-1', process.pid], ['teardown-2', process.pid, STARTED - 24 * 60 * 60 * 1000]]), arg: { teardownId: 'teardown-1' }, outcome: 'done', ids: null },
  { title: 'a dead teardown is dropped from what a kept snapshot lists', setup: fenced([['teardown-1', process.pid], ['teardown-2', deadPid()], ['teardown-3', process.pid]]), arg: { teardownId: 'teardown-1', keep: true }, outcome: 'kept left', ids: ['teardown-3'] },
];
for (const s of SCENARIOS) {
  test(`PARITY tombstone-release ${s.title}`, async () => {
    const seen = await runBoth({ ...s, pattern: 'tombstone-release' });
    for (const side of ['legacy', 'adapter']) {
      const got = state(seen[side].root);
      if (s.ids === null) {
        assert.equal(got, null, `${side}: the snapshot is gone`);
        assert.equal(markers(seen[side].root), 0, `${side}: its markers went with it`);
      } else {
        assert.deepEqual(got.ids, s.ids, `${side}: the teardowns still listed`);
        assert.notEqual(got.generation, 'g-tomb', `${side}: the generation rotated`);
        assert.equal(got.tombstoned, true, `${side}: still a tombstone`);
        assert.equal(markers(seen[side].root), 1, `${side}: the marker stays while the fence does`);
      }
    }
  });
}

test('PARITY the comparison fails a release that leaves the snapshot as it was when another teardown is live', async () => {
  const untouched = async () => 'left';
  await assert.rejects(runBoth({ setup: TWO_LIVE, pattern: 'tombstone-release', arg: { teardownId: 'teardown-1' }, outcome: 'left', adapterPattern: untouched }), /the steps/);
});

test('TRANSCRIPT two live teardowns finish one after the other, each by either side: the first leaves the fence with the other\'s id and a new generation, the second takes it down', async () => {
  for (const [first, second] of [['legacy', 'adapter'], ['adapter', 'legacy'], ['legacy', 'legacy'], ['adapter', 'adapter']]) {
    const root = folder('transcript');
    TWO_LIVE(root);
    assert.equal((await harness.runOne(first, root, 'tombstone-release', { teardownId: 'teardown-1' })).outcome, 'left', `${first} first`);
    const after = state(root);
    assert.deepEqual(after.ids, ['teardown-2']);
    assert.notEqual(after.generation, 'g-tomb');
    assert.equal((await harness.runOne(second, root, 'tombstone-release', { teardownId: 'teardown-2' })).outcome, 'done', `${second} second`);
    assert.deepEqual(treeOf(root), [], `${first} then ${second}: the snapshot and its marker are gone`);
  }
});

// Killed after each step of a release that leaves the fence: the rename of the rewritten snapshot is the commit point. Before it,
// both ids and the old generation; at or after it, the other id and a new one. The next release of either kind goes on.
test('KILLED a release that leaves the fence, after each step, by either side: each side reads the ids and generation the commit point says', async () => {
  const probe = folder('probe');
  TWO_LIVE(probe);
  const whole = (await harness.runOne('legacy', probe, 'tombstone-release', { teardownId: 'teardown-1' })).trace.steps;
  const commitAt = whole.findIndex((s) => /^rename .+\.<tmp> apply-snapshot\.json$/.test(s)) + 1;
  assert.ok(commitAt > 0, `the commit point is a step: ${whole.join(' | ')}`);
  for (const side of ['legacy', 'adapter']) {
    for (let n = 1; n < whole.length; n += 1) {
      const root = folder(`killed-${side}`);
      TWO_LIVE(root);
      const c = harness.child(['write', side, 'tombstone-release', root, String(n), JSON.stringify({ teardownId: 'teardown-1' })]);
      await c.waitFor(new RegExp(`^stopped ${n}$`, 'm'));
      await c.kill();
      const got = state(root);
      if (n >= commitAt) {
        assert.deepEqual(got.ids, ['teardown-2'], `${side} killed after ${whole[n - 1]}`);
        assert.notEqual(got.generation, 'g-tomb');
      } else {
        assert.deepEqual(got, { ids: ['teardown-1', 'teardown-2'], generation: 'g-tomb', tombstoned: true }, `${side} killed after ${whole[n - 1]}`);
      }
      const next = n % 2 ? 'adapter' : 'legacy';
      pinDeadLeases(root, c.proc.pid);
      assert.equal((await harness.runOne(next, root, 'tombstone-release', { teardownId: 'teardown-1' })).outcome, 'left', `the ${next} release after the kill`);
      assert.deepEqual(state(root).ids, ['teardown-2']);
      assert.ok(!treeOf(root).some(([file]) => file.endsWith('.lock')), 'no lock is left once the next release is done');
    }
  }
});
