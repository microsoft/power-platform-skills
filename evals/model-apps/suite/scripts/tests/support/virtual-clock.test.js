'use strict'; // @test area=support layer=unit kind=behaviour
// The virtual clock the slow retry tests run their builds on (helpers/virtual-clock.js): an idle process's timers fire at once, in
// their order, with Date advanced by the wait; a process that still waits for an answer keeps real time, so a deadline armed beside a
// request is never fired early.
const { test } = require('node:test');
const assert = require('node:assert');
const { installVirtualClock } = require('../helpers/virtual-clock.js');

const realNow = Date.now;
const RealDate = Date;

async function withClock(options, fn) {
  const clock = installVirtualClock(options);
  try {
    return await fn(clock);
  } finally {
    clock.uninstall();
  }
}

test('an idle process skips its waits: the timers fire in their order, the clock reads the time they waited, and each wait is reported', async () => {
  const started = realNow();
  const seen = await withClock({}, async (clock) => {
    const before = Date.now();
    const order = [];
    await new Promise((resolve) => {
      setTimeout(() => { order.push(['5 s', Date.now() - before]); resolve(); }, 5000);
      setTimeout(() => order.push(['1 s', Date.now() - before]), 1000);
    });
    return { order, waits: clock.waits(), date: new Date().getTime() - before, skipped: clock.skippedMs() };
  });
  assert.deepStrictEqual(seen.order.map(([name]) => name), ['1 s', '5 s']);
  assert.ok(seen.order[0][1] >= 1000 && seen.order[1][1] >= 5000, JSON.stringify(seen.order));
  assert.ok(seen.date >= 5000, `new Date() reads the virtual time: ${seen.date}`);
  assert.deepStrictEqual(seen.waits, [{ ms: 1000, skipped: true }, { ms: 5000, skipped: true }]);
  assert.ok(seen.skipped >= 4000, `${seen.skipped}`);
  assert.ok(realNow() - started < 3000, `the waits took no real time: ${realNow() - started} ms`);
});

test('a process that waits for an answer keeps real time: its deadline is cleared by the answer and never fires', async () => {
  let waiting = true;
  const seen = await withClock({ busy: () => waiting }, async (clock) => {
    let fired = false;
    const deadline = setTimeout(() => { fired = true; }, 60000);
    // The answer, 150 ms of real time later, clears the deadline; then a 2 s backoff is skipped once nothing is waited for.
    await new Promise((resolve) => setTimeout(resolve, 150));
    waiting = false;
    clearTimeout(deadline);
    const at = realNow();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return { fired, waits: clock.waits(), backoffRealMs: realNow() - at };
  });
  assert.strictEqual(seen.fired, false);
  assert.deepStrictEqual(seen.waits, [{ ms: 2000, skipped: true }]);
  assert.ok(seen.backoffRealMs < 1000, `${seen.backoffRealMs} ms`);
});

test('an interval keeps firing on the virtual clock, and uninstall gives back the real timers and Date', async () => {
  const ticks = await withClock({}, async () => {
    const at = Date.now();
    const out = [];
    await new Promise((resolve) => {
      const every = setInterval(() => { out.push(Date.now() - at); if (out.length === 3) { clearInterval(every); resolve(); } }, 10000);
    });
    return out;
  });
  assert.deepStrictEqual(ticks.map((t) => Math.floor(t / 10000)), [1, 2, 3]);
  assert.strictEqual(Date, RealDate);
  assert.strictEqual(Date.now, realNow);
});
