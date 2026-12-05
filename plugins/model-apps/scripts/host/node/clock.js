'use strict';
// The `clock` port for a Node host (engine/ports/clock.js defines it): now() is Date.now, and sleep(ms, { cancel }) is a Node
// timer that a cancellation clears — the wait itself ends, not only the promise that awaits it.

// Node fires a timer longer than 2^31 - 1 ms at once (with a TimeoutOverflowWarning), so a long sleep is a chain of shorter
// ones, each re-checking the time left. The value is the engine's (engine/ports/cancel.js), shared with host/node/http.js; it is
// exported here as well for the callers that took it from this module.
const { MAX_TIMER_MS } = require('../../../engine/ports/cancel.js');

/**
 * @param {{ now?: () => number }} [options] `now` for a host whose clock is not the system's
 */
function createNodeClock({ now = Date.now } = {}) {
  function sleep(ms, options) {
    if (!(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) return Promise.reject(new TypeError('clock.sleep: ms is a finite number, 0 or more'));
    const cancel = options && options.cancel;
    if (!cancel || typeof cancel.isCancelled !== 'function' || typeof cancel.subscribe !== 'function') {
      return Promise.reject(new TypeError('clock.sleep: { cancel } is a cancel port'));
    }
    if (cancel.isCancelled()) return Promise.resolve({ kind: 'cancelled' });
    const until = now() + ms;
    return new Promise((resolve) => {
      const state = { done: false, timer: null, unsubscribe: null };
      const finish = (kind) => {
        if (state.done) return;
        state.done = true;
        clearTimeout(state.timer);
        if (state.unsubscribe) state.unsubscribe();
        resolve({ kind });
      };
      const arm = () => {
        const left = until - now();
        if (left <= 0) { finish('elapsed'); return; }
        state.timer = setTimeout(arm, Math.min(left, MAX_TIMER_MS));
      };
      state.timer = setTimeout(arm, Math.min(ms, MAX_TIMER_MS));
      state.unsubscribe = cancel.subscribe(() => finish('cancelled'));
      // A signal that tells its subscriber synchronously may have finished the sleep inside subscribe, before the
      // unsubscribe existed to be called.
      if (state.done && state.unsubscribe) state.unsubscribe();
    });
  }
  return Object.freeze({ now, sleep });
}

module.exports = { createNodeClock, MAX_TIMER_MS };
