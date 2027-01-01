'use strict'; // @test area=support layer=unit kind=behaviour
// The virtual clock the slow retry tests run their builds on (helpers/virtual-clock.js): an idle process's timers fire at once, in
// their order, with Date advanced by the wait; a process that still waits for an answer keeps real time, so a deadline armed beside a
// request is never fired early.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const { pbkdf2 } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { makeTempDir } = require('../helpers/temp-dirs.js');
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

// Node 26 opens a file, and reads or writes a small one whole, in one job of its thread pool that its list of active resources leaves out. Every thread of the pool is taken first, so that the
// file waits behind them, for a long time as the clock counts.
test('a file being read or written keeps real time, also where Node does not list it: a deadline armed beside it never fires', async () => {
  const file = path.join(makeTempDir('virtual-clock-'), 'a.txt');
  fs.writeFileSync(file, 'text');
  const ways = {
    'fs.promises.readFile': () => fs.promises.readFile(file, 'utf8'), 'fs.readFile': () => promisify(fs.readFile)(file, 'utf8'),
    'fs.promises.writeFile': () => fs.promises.writeFile(file, 'text'), 'fs.writeFile': () => promisify(fs.writeFile)(file, 'text'),
    'fs.promises.appendFile': () => fs.promises.appendFile(file, 'text'), 'fs.appendFile': () => promisify(fs.appendFile)(file, 'text'),
  };
  const missed = [];
  for (const [name, use] of Object.entries(ways)) {
    const fired = await withClock({}, async () => {
      let over = false;
      const deadline = setTimeout(() => { over = true; }, 60000);
      const others = Array.from({ length: Number(process.env.UV_THREADPOOL_SIZE) || 4 }, () => promisify(pbkdf2)('a', 'b', 400000, 32, 'sha256'));
      const text = await use();
      clearTimeout(deadline);
      await Promise.all(others);
      if (/read/.test(name)) assert.strictEqual(text, 'text', name);
      return over;
    });
    if (fired) missed.push(name);
  }
  assert.deepStrictEqual(missed, []);
  // A failure is an end too, and the clock goes on after it.
  await withClock({}, async (clock) => {
    await assert.rejects(fs.promises.readFile(`${file}.not-there`), { code: 'ENOENT' });
    await new Promise((resolve) => { fs.readFile(`${file}.not-there`, () => resolve()); });
    assert.throws(() => fs.readFile(file), { code: 'ERR_INVALID_ARG_TYPE' });
    await new Promise((resolve) => { setTimeout(resolve, 5000); });
    assert.deepStrictEqual(clock.waits(), [{ ms: 5000, skipped: true }]);
  });
  const { readFile } = fs.promises;
  await withClock({}, async () => assert.notStrictEqual(fs.promises.readFile, readFile));
  assert.strictEqual(fs.promises.readFile, readFile, 'uninstall gives it back');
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
// The bound is a failure of the process, so it is seen from outside: a wait inside it, one long wait past it, and a retry that never stops.
test('time skipped past the bound the caller set fails the process at once, whether one wait grew or a retry never stops', () => {
  const run = (body) => {
    const started = realNow();
    const child = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(require.resolve('../helpers/virtual-clock.js'))}).installVirtualClock({ maxSkippedMs: 30000 });\n${body}`], { encoding: 'utf8', timeout: 60000 });
    return { status: child.status, signal: child.signal, said: /^Error: virtual-clock: .*/m.exec(child.stderr)?.[0], seconds: (realNow() - started) / 1000 };
  };
  const within = run("setTimeout(() => setTimeout(() => console.log('done'), 8000), 20000);");
  assert.deepStrictEqual([within.status, within.said], [0, undefined]);
  for (const [what, body, said] of [
    ['one wait of an hour', 'setTimeout(() => {}, 3600000);', /a wait of 3600000 ms would bring the time skipped to 3600 s, over the 30 s/],
    ['a retry every 8 s that never stops', 'const again = () => setTimeout(again, 8000); again();', /a wait of 8000 ms would bring the time skipped to 32 s, over the 30 s/],
  ]) {
    const over = run(body);
    assert.notStrictEqual(over.status, 0, what);
    assert.strictEqual(over.signal, null, `${what} ends by itself`);
    assert.match(String(over.said), said, what);
    assert.ok(over.seconds < 20, `${what}: ${over.seconds} s`);
  }
});
