'use strict';
// A `node --require` preload that FREEZES a command line's clock at FROZEN_CLOCK_AT (an ISO instant) and lets its retry waits pass at
// once, so a spawned command line can be shown a Retry-After date near "now" and the wait it chose read back to the millisecond:
//   - Date.now() answers the frozen instant, moved on only by the waits below (a date that is "20 s ahead" stays 20 s ahead however
//     long the process takes to get there);
//   - a timer set by a retry wait — the older client's (scripts/host/sdk-http-client.js nodeSleep) or the Node host's clock port
//     (scripts/host/node/clock.js), told apart by the stack that sets it — fires on the next turn, the clock moved on by its delay,
//     and its delay is noted; every other timer is left as it is;
//   - the backoff's jitter is fixed at one half on both routes: Math.random() (the older client's) answers 0.5, and four random bytes
//     (the Node host's entropy port, read as a number in [0, 1)) answer 0x80000000.
// FROZEN_CLOCK_LOG names a file the noted delays are written to, in order, as a JSON list, when the process exits. The time zone is the
// process's own (set TZ to see how a date without one is read).
const fs = require('node:fs');
const crypto = require('node:crypto');

const start = Date.parse(process.env.FROZEN_CLOCK_AT);
if (!Number.isFinite(start)) throw new Error(`frozen-clock-preload: FROZEN_CLOCK_AT is not an instant: ${process.env.FROZEN_CLOCK_AT}`);
let now = start;
const waits = [];
Date.now = () => now;
Math.random = () => 0.5;
const realRandomBytes = crypto.randomBytes;
crypto.randomBytes = function fixedJitter(size, ...rest) {
  if (size === 4 && rest.length === 0) return Buffer.from([0x80, 0, 0, 0]);
  return realRandomBytes.call(this, size, ...rest);
};

const WAITERS = ['/scripts/host/sdk-http-client.js', '/scripts/host/node/clock.js'];
const realSetTimeout = global.setTimeout;
global.setTimeout = function frozenSetTimeout(callback, delay, ...args) {
  const stack = String(new Error().stack).replace(/\\/g, '/');
  if (typeof callback !== 'function' || !WAITERS.some((file) => stack.includes(file))) return realSetTimeout(callback, delay, ...args);
  const ms = Number(delay) || 0;
  waits.push(ms);
  return realSetTimeout(() => { now += ms; callback(...args); }, 0);
};

process.on('exit', () => {
  if (process.env.FROZEN_CLOCK_LOG) fs.writeFileSync(process.env.FROZEN_CLOCK_LOG, JSON.stringify(waits));
});
