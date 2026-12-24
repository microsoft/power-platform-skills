'use strict';
// The recorder's virtual clock (cli-differential-preload.js, "THE RECORDER'S CLOCK"): Date reads a time the recorder controls, so every
// time a recorded command writes or prints is the same in every run of a tree and is compared exactly.
//
// Two uses. cli-differential-preload.js installs it in the recorded process and moves it by the waits that process fires. And every child
// process that process starts loads THIS file alone (the preload adds `--require <this file>` to the child's NODE_OPTIONS and sets
// CLI_DIFFERENTIAL_CLOCK_AT to its own time at the spawn): the child's clock starts at its parent's time and moves only by the child's
// own timers. Without it a child — the detached telemetry dispatcher stamps each event it mirrors with `new Date().toISOString()`
// (scripts/lib/telemetry/lib/emit-dispatcher.js) — would write the machine's time, which differs every run and could only be blanked.
// A child writes no tape: what it sends and writes is seen by the fake service and by the run's files, as before.

// Node runs a delay that is not a number from 1 to 2^31 - 1 after 1 ms.
function effective(ms) {
  const delay = Number(ms);
  return Number.isFinite(delay) && delay >= 1 && delay <= 0x7fffffff ? Math.floor(delay) : 1;
}

// A Date called without arguments is now(); with arguments it is that date, as Node makes it. `new.target` keeps a subclass's prototype.
// Called as a function (no `new`) Date answers a string, as the real one does. Answers the real Date.
function installVirtualDate(now) {
  const RealDate = Date;
  function VirtualDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  VirtualDate.prototype = RealDate.prototype;
  VirtualDate.now = now;
  VirtualDate.parse = RealDate.parse;
  VirtualDate.UTC = RealDate.UTC;
  Object.setPrototypeOf(VirtualDate, RealDate);
  globalThis.Date = VirtualDate;
  return RealDate;
}

// A child's clock: it starts at CLI_DIFFERENTIAL_CLOCK_AT (an integer of milliseconds) and moves to the time a timer of its own was
// armed plus its delay when that timer fires. Nothing else changes in the child.
// The recorded process itself loads this file through cli-differential-preload.js, which marks itself first (RECORDER), so it is never
// taken for a child. A grandchild inherits the variables and starts at its parent's start.
const RECORDER = Symbol.for('cli-differential.recorder');
const CHILD_AT = process.env.CLI_DIFFERENTIAL_CLOCK_AT;
if (!globalThis[RECORDER] && /^\d+$/.test(String(CHILD_AT || ''))) {
  let at = Number(CHILD_AT);
  installVirtualDate(() => at);
  const timers = require('node:timers');
  const realTimeout = globalThis.setTimeout;
  const wrapped = function setTimeout(callback, ms, ...rest) {
    if (typeof callback !== 'function') return realTimeout.call(this, callback, ms, ...rest);
    const armedAt = at;
    return realTimeout.call(this, function fired(...args) {
      at = Math.max(at, armedAt + effective(ms));
      return callback.apply(this, args);
    }, ms, ...rest);
  };
  const { promisify } = require('node:util');
  wrapped[promisify.custom] = realTimeout[promisify.custom];
  globalThis.setTimeout = wrapped;
  timers.setTimeout = wrapped;
}

module.exports = { effective, installVirtualDate, RECORDER };
