'use strict';
// A virtual clock for a process whose run spends most of its time waiting on timers — a build that waits out a throttled service's
// backoff (1, 2, 4 and 8 s, or what Retry-After asks). Every timer is still a real one, armed for its real delay; but when the
// process has nothing else to do, the clock moves its time forward to the earliest timer and fires that one at once. What the run
// observes is unchanged: the same callbacks in the same order, and Date.now() and new Date() advanced by exactly the wait, so a
// budget or a deadline that reads the clock sees the time it would have seen. Only the idle stretch in between is skipped.
//
// "Nothing else to do" is judged by the caller's `busy()` (a reply this process still waits for, such as an IPC request to the
// process that holds the organisation) and by Node's list of what keeps this process alive (process.getActiveResourcesInfo:
// e.g. [ 'PipeWrap', 'FSReqCallback', 'Timeout' ]): only when no resource beyond the ones there at install time is active, other
// than timers, for SETTLE checks in a row, is the clock moved. A request in flight or a file being read therefore holds the clock,
// so a 60 s answer deadline armed beside a request is never fired while that request can still be answered.
// https://nodejs.org/api/process.html#processgetactiveresourcesinfo
//
// One kind of work is missing from that list: since Node 26, readFile, writeFile and appendFile, each with a callback or a promise, do the open, and all of a small file, in one job
// of the thread pool (ReadFileJob in Node's lib/internal/fs/promises.js), which getActiveResourcesInfo does not name; no other call of node:fs was found to (26.13, 26.15). A run that
// reads one small file after another looked idle, and the clock moved to a lease's 60 s heartbeat. So those six are counted here while they run (`filesOpen`). Jobs of node:crypto and node:zlib are in no Node's list
// and are not counted; a run that waits on those alone says so by `busy`.
// https://github.com/nodejs/node/blob/v26.x/lib/internal/fs/promises.js
//
// Waits made through node:timers/promises or a synchronous Atomics.wait are not seen and stay real.
//
// `maxSkippedMs`: the most time the process may skip in all. Waited out, a back-off that grew from 8 s to an hour, or a retry that never
// stops, ran into its test's timeout; skipped, it passes in no time. So a caller says how much waiting its run is known to take, and past
// that the clock drops every timer still armed (none may keep the process alive) and throws, which fails the test that waits.
const fs = require('node:fs');

const SETTLE = 3;
const POLL_MS = 1;
// The waits worth reporting: a throttle's backoff is a second or more, while the product's short pauses (a 100 ms lock retry, the
// 0 ms hand-offs of a stream) are not what a test pins.
const REPORTED_MS = 500;

function installVirtualClock({ busy = () => false, maxSkippedMs = Infinity } = {}) {
  const real = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, setInterval: global.setInterval, clearInterval: global.clearInterval, Date: global.Date };
  const RealDate = real.Date;
  const realNow = RealDate.now;
  let offset = 0;
  const now = () => realNow() + offset;
  // A process's stdout and stderr are opened the first time they are read, and stay among its active resources once open (a pipe
  // to the parent: 'PipeWrap'). Open them now, so the baseline holds them and a run's first line of output does not hold the clock.
  void process.stdout;
  void process.stderr;
  let filesOpen = 0;
  const realFiles = [fs, fs.promises].flatMap((on) => ['readFile', 'writeFile', 'appendFile'].map((name) => [on, name, on[name]]));
  for (const [on, name, run] of realFiles) on[name] = on === fs.promises ? countedPromise(run) : countedCallback(run);
  const baseline = counts();
  const pending = new Map();
  const waits = [];
  let poller = null;
  let idleChecks = 0;

  function counts() {
    const by = {};
    for (const type of process.getActiveResourcesInfo()) if (type !== 'Timeout') by[type] = (by[type] || 0) + 1;
    return by;
  }
  // The product gets what Node gives: the very promise, and the callback in its place. Only its end is watched.
  function countedPromise(run) {
    return function counted(...args) {
      const done = () => { filesOpen -= 1; };
      const promise = run.apply(this, args);
      filesOpen += 1;
      promise.then(done, done);
      return promise;
    };
  }
  function countedCallback(run) {
    return function counted(...args) {
      const callback = args[args.length - 1];
      if (typeof callback !== 'function') return run.apply(this, args); // refused by Node, in its own words
      args[args.length - 1] = function done(...answer) { filesOpen -= 1; return callback.apply(this, answer); };
      const answer = run.apply(this, args);
      filesOpen += 1;
      return answer;
    };
  }
  function idle() {
    if (filesOpen > 0 || busy()) return false;
    const by = counts();
    return Object.keys(by).every((type) => by[type] <= (baseline[type] || 0));
  }
  // Node runs a delay below 1 or above 2^31 - 1 ms as 1 ms (https://nodejs.org/api/timers.html#settimeoutcallback-delay-args).
  const delayOf = (ms) => { const d = Number(ms); return Number.isFinite(d) && d >= 1 && d <= 2 ** 31 - 1 ? Math.floor(d) : 1; };

  function fire(handle, skipped) {
    const entry = pending.get(handle);
    if (!entry) return;
    if (entry.every) {
      entry.due += entry.delay;
    } else {
      pending.delete(handle);
    }
    if (entry.delay >= REPORTED_MS) waits.push({ ms: entry.delay, skipped });
    watch();
    entry.fn(...entry.args);
  }
  function arm(fn, ms, args, every) {
    if (typeof fn !== 'function') return (every ? real.setInterval : real.setTimeout)(fn, ms, ...args);
    const delay = delayOf(ms);
    const entry = { due: now() + delay, delay, fn, args, every };
    const handle = every ? real.setInterval(() => fire(handle, false), delay) : real.setTimeout(() => fire(handle, false), delay);
    pending.set(handle, entry);
    watch();
    return handle;
  }
  // The earliest timer, first armed first among equals (a Map keeps insertion order).
  function jump() {
    let first = null;
    for (const [handle, entry] of pending) if (!first || entry.due < first[1].due) first = [handle, entry];
    if (!first) return;
    const [handle, entry] = first;
    const skip = Math.max(0, entry.due - now());
    if (offset + skip > maxSkippedMs) {
      for (const armed of [...pending.keys()]) global.clearTimeout(armed);
      throw new Error(`virtual-clock: a wait of ${entry.delay} ms would bring the time skipped to ${Math.round((offset + skip) / 1000)} s, over the ${maxSkippedMs / 1000} s this run is known to wait`);
    }
    offset += skip;
    if (!entry.every) real.clearTimeout(handle);
    fire(handle, true);
  }
  // The clock's own poll is a real timer outside `pending` and is unreferenced, so it never keeps the process alive by itself.
  function watch() {
    if (poller || pending.size === 0) return;
    poller = real.setTimeout(function check() {
      poller = null;
      if (pending.size === 0) { idleChecks = 0; return; }
      idleChecks = idle() ? idleChecks + 1 : 0;
      if (idleChecks >= SETTLE) { idleChecks = 0; jump(); }
      watch();
    }, POLL_MS);
    poller.unref();
  }

  function VirtualDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return args.length ? new RealDate(...args) : new RealDate(now());
  }
  VirtualDate.prototype = RealDate.prototype;
  VirtualDate.now = now;
  VirtualDate.parse = RealDate.parse;
  VirtualDate.UTC = RealDate.UTC;

  global.setTimeout = (fn, ms, ...args) => arm(fn, ms, args, false);
  global.setInterval = (fn, ms, ...args) => arm(fn, ms, args, true);
  global.clearTimeout = (handle) => { pending.delete(handle); real.clearTimeout(handle); };
  global.clearInterval = (handle) => { pending.delete(handle); real.clearInterval(handle); };
  global.Date = VirtualDate;

  return {
    now,
    /** The waits of REPORTED_MS or more that ended, in order: `ms` as armed, `skipped` when the clock moved to it rather than waited. */
    waits: () => waits.map((w) => ({ ...w })),
    /** The virtual time gone past the real time. */
    skippedMs: () => offset,
    uninstall() {
      Object.assign(global, real);
      for (const [on, name, run] of realFiles) on[name] = run;
      if (poller) real.clearTimeout(poller);
      poller = null;
    },
  };
}

module.exports = { installVirtualClock, REPORTED_MS };
