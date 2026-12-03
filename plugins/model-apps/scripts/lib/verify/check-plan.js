'use strict';
// The verify pass as an ordered plan of check tasks, and the per-pass memo of a read.

const { mapLimit } = require('../../../engine/support/map-limit.js');

// How many verification reads may be in flight at once. A verify pass is nothing but reads, but each is a
// Dataverse request that already retries on its own 429s (lib/sdk-http-client.js), so the bound is small:
// enough to hide the per-request latency that made a pass cost the SUM of its reads, not so many that a
// large spec turns into a burst. `opts.concurrency` overrides it; 1 runs the checks one after another, in the
// order they are reported, which is the oracle the verify-parallel-checks tests compare the overlapped report with.
const VERIFY_CONCURRENCY = 4;
// The pass as an ordered list of tasks. Every check of a verify pass is a task that reads and then reports
// into ITS OWN buffer; the report is the buffers joined in task order, which is the order the checks have
// always been reported in, whatever order the reads answered in. The pool is mapLimit (engine/support/map-limit.js),
// the limiter every other bounded fan-out of this plugin uses, with its `firstInOrder` rule: tasks START in
// list order, nothing starts once one has failed, and the failure that is thrown is the one of the
// lowest-numbered task — the error a pass that ran them one after another would have met first.
//
// A task may wait for an EARLIER one (a promise `section`/`each` returned). That cannot deadlock: tasks start
// in order, so everything a task waits for has already started.
function makeCheckPlan(concurrency) {
  const tasks = [];
  // A section's promise -> its task, to find where in the report the section sits (`unlessFailed`).
  const taskOf = new Map();
  // Marks a promise as handled: its failure is the POOL's to report (as the failed task's error); only a
  // dependent task reads it, and one that never starts must not leave an unhandled rejection behind.
  const handled = (promise) => { promise.catch(() => {}); return promise; };
  // One check section: `fn` is handed the three places a check reports into. Resolves when it has run.
  const section = (fn) => {
    let settle;
    const done = handled(new Promise((resolve, reject) => { settle = { resolve, reject }; }));
    const task = async (buffers) => {
      try {
        await fn(buffers);
        settle.resolve();
      } catch (error) {
        settle.reject(error);
        throw error;
      }
    };
    tasks.push(task);
    taskOf.set(done, task);
    return done;
  };
  // A section whose items read independently of each other: one task per item, each handed `[item]` and the
  // item's index in the list, so the loop a section already has runs unchanged over its one item.
  const each = (items, fn) => handled(Promise.all(Array.from(items, (item, index) => section((buffers) => fn(buffers, [item], index)))));
  // A slow read that depends on no check's answer can be started WITH the pass instead of after the checks
  // listed before it. It is a task of its own, listed first, that reports nothing — so the report is
  // unchanged and it is one of the `concurrency` reads in flight like any other. `fn` must not throw: the
  // check that consumes its answer (`consumer`, the promise its `section` returned) throws it, in that check's own
  // place in the report. One read at a time there is nothing to overlap, so `fn` runs where its consumer first
  // asks — the original read order.
  //
  // It is also a read the pass stops waiting for once a check LISTED BEFORE ITS CONSUMER has failed (`unlessFailed`).
  // The pass throws the failure of the lowest-numbered task, so after that the consumer cannot change what is thrown
  // whatever it reports — and the read can be slow as far as this pass is concerned (it is a run of requests to the
  // environment, which the pass cannot cancel), so draining it would turn a failure that used to be immediate into a
  // hang. A check listed AFTER the consumer is another matter: the consumer's own failure outranks it, and the
  // pass must still throw that one, as it did when the checks ran one after another — so a failure there does not
  // end the wait. A read the pass gave up on is left to finish, or hang, on its own; `abandonedReads()` says there
  // was one, so that whoever started it can end it.
  let lowestFailure = Infinity;
  const watchers = new Set();
  let gaveUp = false;
  const abandoned = Symbol('abandoned');
  const positionOf = (consumer) => tasks.indexOf(taskOf.get(consumer));
  const notifyFailed = (position) => {
    if (position >= lowestFailure) return;
    lowestFailure = position;
    for (const check of [...watchers]) check();
  };
  // Answers `read`'s answer, or `abandoned` once a task listed before `consumer` has failed. A consumer that cannot
  // be found in the list is never given up on.
  const unlessFailed = (read, consumer) => new Promise((resolve, reject) => {
    const check = () => {
      const position = positionOf(consumer);
      if (position < 0 || lowestFailure >= position) return;
      watchers.delete(check);
      gaveUp = true;
      resolve(abandoned);
    };
    watchers.add(check);
    read.then((answer) => { watchers.delete(check); resolve(answer); }, (error) => { watchers.delete(check); reject(error); });
    check();
  });
  const early = (fn, consumer) => { if (concurrency > 1) tasks.unshift(async () => { await unlessFailed(fn(), consumer); }); };
  const run = async () => {
    const buffers = await mapLimit(tasks, concurrency, async (task, position) => {
      const b = { checks: [], environmentSkipped: [], phaseSkipped: [], unverified: [] };
      b.add = (kind, name, present, detail) => b.checks.push({ kind, name, present: !!present, detail: detail || '' });
      try {
        await task(b);
      } catch (error) {
        notifyFailed(position);
        throw error;
      }
      return b;
    }, { firstInOrder: true });
    return {
      checks: buffers.flatMap((b) => b.checks),
      environmentSkipped: buffers.flatMap((b) => b.environmentSkipped),
      phaseSkipped: buffers.flatMap((b) => b.phaseSkipped),
      unverified: buffers.flatMap((b) => b.unverified),
    };
  };
  return { section, each, early, unlessFailed, abandoned, abandonedReads: () => gaveUp, run };
}
// Memoizes an async read for ONE pass: every consumer, however many sections ask at once, awaits the single
// read in flight. (A Map of these is the same thing keyed.) The read starts on first use, never earlier.
const once = (read) => { let started; return () => (started || (started = Promise.resolve().then(read))); };

module.exports = { VERIFY_CONCURRENCY, makeCheckPlan, once };
