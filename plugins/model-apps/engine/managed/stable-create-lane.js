'use strict';
// The lane an engine build's stable creates (declared views and charts under createIdentity "stable-v1") take one at a time.
//
// Why: on the engine route each stable create holds a managed window from its prepare and claim through its membership add, commit
// and immediate publication. With two windows open on one lease, the epoch hold carries one window's witness and dispatch checks a
// request against every open window's fence, so the membership handoff refused them: two creates in flight at once both stopped with
// nothing joined. The gates are right to refuse that; the fix is to stop sending two at once. So each worker of the views and charts
// fan-outs runs whole, from before its first prepare to after its own publication, while the fan-out itself (runner.mapLimit and its
// concurrency) is unchanged.
//
// host/creates-stable-build.js makes one lane per coordinator, and only for a coordinator made with a managed runner and a store,
// which today's route never hands it: there this module is never loaded and the workers overlap as before.
//
//   - FIFO with one holder, private to the instance: one lane spans both phases and every table (no module-level or per-table queue).
//   - The work is called only when it reaches the head, so the checks it starts with (the lease's ingress) are made then, against
//     the state left by the item before it, not when it was queued. Those checks do not see a window a failed create left open (its
//     attempt still sending after a lost answer): the lane's refusal below is what stops an item queued before that failure.
//   - It never retries. When an item's work fails, every item queued before that failure is refused with that first error before
//     it starts; the work holding the lane is never interrupted. The lane neither refuses an item queued after the failure nor checks
//     for a window the failure left open. On the build none is queued: a managed stable worker throws on failure, so the fan-out
//     (runner.mapLimit) starts nothing more and the phase ends; and each build attempt, a retry included, makes a new coordinator and
//     so a new lane.
function createStableCreateLane() {
  let tail = Promise.resolve();
  let queued = 0;
  // Each failure with the count of items queued when it happened: an item whose ticket is below that count was queued before it.
  const failures = [];
  const run = (work) => {
    const ticket = queued++;
    let refused = false;
    const turn = tail.then(() => {
      const failure = failures.find((f) => f.after > ticket);
      if (failure) { refused = true; throw failure.error; }
      return work();
    });
    tail = turn.then(() => undefined, (error) => { if (!refused) failures.push({ after: queued, error }); });
    return turn;
  };
  // A fan-out whose every worker takes the lane: the same items, limit and options reach the runner's own mapLimit.
  const over = (runner) => ({ mapLimit: (items, limit, fn, ...rest) => runner.mapLimit(items, limit, (item, index) => run(() => fn(item, index)), ...rest) });
  return Object.freeze({ run, over });
}

module.exports = { createStableCreateLane };
