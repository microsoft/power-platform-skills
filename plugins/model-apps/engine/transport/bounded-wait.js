'use strict';
// A bounded wait whose own clean-up is total: waits for the engine's `promise` to settle, at most `ms` by the clock port, and
// answers whether it did. The sleep has a cancel of its own, cancelled once the wait is over either way — a teardown step
// (engine/support/teardown.js) — so the sleep never outlives the wait. A clock that fails (throws, rejects, answers something that
// is not a native promise, fulfils with anything but a sleep outcome of its contract, or whose listener throws when its timer is
// released) is reported as `<what>.clock` / `<what>.timer`, never swallowed: the wait then ends at once (the work is judged not
// settled), and a sleep whose timer could not be released is not waited on. Whether the work settled is the engine's own record
// (`done`, set by the engine's handlers on the engine's promise), never something the clock answered. Never throws; holds no state
// between calls.

const { createCancelController } = require('../ports/cancel.js');
const { runTeardown, isNativePromise, codeOf } = require('../support/teardown.js');
const { takeSleepOutcome } = require('../ports/clock.js');

/**
 * @param {{ clock: { sleep: Function }, promise: Promise<unknown>, ms: number, what: string, code: string,
 *   report: (entry: { family: null, step: string, code: string, because: string }) => void }} options
 * @returns {Promise<boolean>} whether `promise` settled within `ms`
 */
async function boundedWait({ clock, promise, ms, report, what, code }) {
  let done = false;
  const watched = Promise.resolve(promise).then(() => { done = true; }, () => { done = true; });
  if (ms === 0) {
    await Promise.race([watched, Promise.resolve()]);
    return done;
  }
  const own = createCancelController();
  const sleep = new Promise((resolve) => {
    const failed = (failure, because) => {
      report({ family: null, step: `${what}.clock`, code: codeOf(failure, code), because });
      resolve();
    };
    let out;
    try {
      out = clock.sleep(ms, { cancel: own.signal });
    } catch (failure) {
      failed(failure, 'the clock failed');
      return;
    }
    // Waited on only as a native promise: a host's thenable is never assimilated (its `then` would run inside the teardown).
    if (!isNativePromise(out)) {
      failed(undefined, 'the clock answered something that could not be waited on');
      return;
    }
    // What it fulfils with is taken by the clock port's own taker (ports/clock.js: own data `{ kind }` of the contract, read
    // guarded), so a value whose accessors or traps throw, or that is outside the contract, is a reported failure — not a sleep.
    const fulfilled = (value) => {
      if (takeSleepOutcome(value).problems.length) failed(undefined, 'the clock answered a sleep outcome outside its contract');
      else resolve();
    };
    try {
      Reflect.apply(Promise.prototype.then, out, [fulfilled, (failure) => failed(failure, 'the clock failed')]);
    } catch {
      failed(undefined, 'the clock answered something that could not be waited on');
    }
  });
  await Promise.race([watched, sleep]);
  let timerReleased = false;
  await runTeardown([{ family: null, name: `${what}.timer`, code, run: () => own.cancel(), after: (ok) => { timerReleased = ok; } }], { report });
  if (timerReleased) await sleep;
  return done;
}

module.exports = { boundedWait };
