'use strict'; // @test area=build layer=unit kind=behaviour
// The lane that serializes an engine build's stable creates (engine/managed/stable-create-lane.js), on its own: FIFO with one holder, the work
// called only when it reaches the head, the first failure kept and every item queued before it refused unstarted, no retry, and two
// lanes independent. The real build's use of it is pinned in build-root-stable-siblings.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStableCreateLane } = require('../../../../../../plugins/model-apps/engine/managed/stable-create-lane.js');

const gate = () => {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
};
const turns = async (n = 10) => { for (let i = 0; i < n; i += 1) await null; };
// A fan-out as the build's runner makes it (engine/support/map-limit.js through host/entity-provision.js makeRunner), recording how it was called.
const runnerOf = (calls) => ({
  mapLimit: (items, limit, fn, ...rest) => {
    calls.push({ items, limit, rest });
    return require('../../../../../../plugins/model-apps/engine/support/map-limit.js').mapLimit(items, limit, fn, ...rest);
  },
});

test('a lane: FIFO, one holder at a time, across tables, while the fan-out keeps its items and concurrency', async () => {
  const lane = createStableCreateLane();
  const calls = [];
  const started = [];
  const gates = {};
  let holding = 0;
  let most = 0;
  const items = [{ entity: 'contoso_item', name: 'A' }, { entity: 'contoso_other', name: 'B' }, { entity: 'contoso_item', name: 'C' }];
  for (const it of items) gates[it.name] = gate();
  const out = lane.over(runnerOf(calls)).mapLimit(items, 4, async (it, index) => {
    started.push(`${it.name}@${index}`);
    most = Math.max(most, (holding += 1));
    await gates[it.name].opened;
    holding -= 1;
    return it.name.toLowerCase();
  }, { firstInOrder: false });
  await turns();
  assert.deepEqual(started, ['A@0'], 'only the head holds the lane; B and C wait although the fan-out started them');
  gates.C.open();
  await turns();
  assert.deepEqual(started, ['A@0'], 'C may not pass B');
  gates.A.open();
  await turns();
  assert.deepEqual(started, ['A@0', 'B@1']);
  gates.B.open();
  assert.deepEqual(await out, ['a', 'b', 'c']);
  assert.deepEqual(started, ['A@0', 'B@1', 'C@2']);
  assert.equal(most, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].items, items);
  assert.equal(calls[0].limit, 4, 'the fan-out keeps its concurrency: the lane orders its workers, it does not narrow them');
  assert.deepEqual(calls[0].rest, [{ firstInOrder: false }]);
});

test('a lane calls queued work only when it reaches the head, so the checks the work starts with are made then', async () => {
  const lane = createStableCreateLane();
  let leaseOpen = true;
  const a = gate();
  const seen = [];
  const first = lane.run(async () => { await a.opened; });
  const second = lane.run(async () => { seen.push(leaseOpen ? 'open' : 'closed'); if (!leaseOpen) throw Object.assign(new Error('the lease is closing'), { code: 'closing' }); });
  await turns();
  assert.deepEqual(seen, [], 'nothing of the queued work runs at enqueue');
  leaseOpen = false;
  a.open();
  await first;
  await assert.rejects(second, { code: 'closing' });
  assert.deepEqual(seen, ['closed'], "the queued work's own check saw the lease as it was at dequeue");
});

test('a lane keeps the first failure, drains the holder and refuses every item queued before the failure unstarted, and never retries', async () => {
  const lane = createStableCreateLane();
  const primary = Object.assign(new Error('the membership handoff refused'), { code: 'primary' });
  const called = { A: 0, B: 0, C: 0, D: 0 };
  const a = gate();
  let aDone = false;
  const A = lane.run(async () => { called.A += 1; await a.opened; await turns(3); aDone = true; throw primary; });
  const B = lane.run(async () => { called.B += 1; });
  const C = lane.run(async () => { called.C += 1; throw new Error('a later failure'); });
  a.open();
  await assert.rejects(A, (e) => e === primary);
  assert.equal(aDone, true, 'the work holding the lane ran to its own end');
  await assert.rejects(B, (e) => e === primary, 'a queued item is refused with the primary error');
  await assert.rejects(C, (e) => e === primary, 'and so is the next: a refusal is not a failure of its own');
  assert.deepEqual(called, { A: 1, B: 0, C: 0, D: 0 }, 'no queued item started, and the failed one was not called again');
  // The lane does not refuse an item queued after the failure. On the build none is: the failure ends the phase's fan-out, and each
  // attempt, a retry included, makes a new coordinator and so a new lane.
  assert.equal(await lane.run(async () => { called.D += 1; return 'later'; }), 'later');
  assert.equal(called.D, 1);
});

test("a lane's fan-out stops at the first failure with that failure, once every item it started has settled", async () => {
  const lane = createStableCreateLane();
  const primary = Object.assign(new Error('stale epoch'), { code: 'primary' });
  const started = [];
  let running = 0;
  const out = lane.over(runnerOf([])).mapLimit(['A', 'B', 'C', 'D', 'E'], 3, async (name) => {
    started.push(name);
    running += 1;
    await turns(2);
    running -= 1;
    if (name === 'B') throw primary;
    return name;
  });
  await assert.rejects(out, (e) => e === primary);
  assert.equal(running, 0, 'nothing is still running when the phase reports its failure');
  assert.deepEqual(started, ['A', 'B'], 'the items queued behind B were refused before they started; none after them was started');
});

test('two lanes are independent: a held or failed lane neither waits for nor refuses the other', async () => {
  const one = createStableCreateLane();
  const two = createStableCreateLane();
  const held = gate();
  const failure = new Error('failed in one');
  const first = one.run(async () => { await held.opened; throw failure; });
  const meanwhile = await Promise.race([two.run(async () => 'two ran while one is held'), turns(30).then(() => 'two waited for one')]);
  assert.equal(meanwhile, 'two ran while one is held');
  held.open();
  await assert.rejects(first, (e) => e === failure);
  const queuedInOne = one.run(async () => 'x');
  assert.equal(await queuedInOne, 'x', 'queued after the failure');
  assert.equal(await two.run(async () => 'two after one failed'), 'two after one failed');
});
