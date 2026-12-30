'use strict';
// The `cancel` port: the invocation's cancellation, handed to work that can be cancelled.
//   isCancelled() -> boolean, synchronous;
//   subscribe(fn) -> unsubscribe, a function. Race-free: subscribing to a handle that is ALREADY cancelled calls `fn` at once,
//                   before subscribe returns, so no caller can miss a cancellation that happened between its check and its
//                   subscription. `fn` is called at most once.
// What cancelling means for the hosts that honour it: it interrupts the socket or the body read and a sleep - not only the promise
// that waits on them - and it stops NEW dispatches. It never stops the drain of what is in flight, a release, a staging abort,
// or the recording of an outcome that is held or unknown.

const { PORT_PROBLEMS, problem, portObject, takeMethod, taking, takingPort, bindMethod } = require('./shape.js');

// The longest delay one JavaScript timer is armed with: setTimeout takes it as a signed 32-bit number, and a longer one fires at once
// (Node also warns, TimeoutOverflowWarning). The waits a cancellation ends - a host's sleep, a socket's idle bound, the poll of a
// deadline - are such timers, so a host arms a longer one as a chain of shorter ones, or clamps it. Pure data, kept here so a host's
// clock and http adapters (scripts/host/node/clock.js, http.js) share one value without either taking data from the other.
// See: https://nodejs.org/api/timers.html#settimeoutcallback-delay-args
// See: https://html.spec.whatwg.org/multipage/timers-and-user-prompts.html#timers
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The `cancel` port.
 * @typedef {object} CancelPort
 * @property {() => boolean} isCancelled synchronous
 * @property {(fn: () => void) => (() => void)} subscribe calls `fn` at once when already cancelled; `fn` runs at most once;
 *   answers the function that unsubscribes
 */

/**
 * Check a `cancel` port's shape. Calls nothing.
 * @param {unknown} port
 * @param {string} [at]
 */
function checkCancel(port, at = 'cancel') {
  return takeCancel(port, at).problems;
}

/**
 * Check a `cancel` port and, when it passes, take it: each method is read ONCE, here, and the answer calls those captured
 * functions on the port (with Reflect.apply), so a port whose `isCancelled` property is replaced after the check, or answers a
 * different function on a second read, cannot have one function checked and another called. Calls neither method.
 * @param {unknown} port
 * @param {string} [at]
 * @returns {Readonly<{ problems: ReadonlyArray<{ code: string, at: string }>, port: Readonly<CancelPort> | null }>}
 */
function takeCancel(port, at = 'cancel') {
  return takingPort(at, (problems) => {
    if (!portObject(port, at, problems)) return null;
    const isCancelled = takeMethod(port, 'isCancelled', at, problems);
    const subscribe = takeMethod(port, 'subscribe', at, problems);
    return Object.freeze({ isCancelled: () => isCancelled(), subscribe: (fn) => subscribe(fn) });
  });
}

/** Take what `isCancelled()` answered: a boolean. */
function takeCancelState(value) {
  return taking('cancelled', (problems) => {
    if (typeof value !== 'boolean') problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'cancelled'));
    return value;
  });
}

/** Check what `isCancelled()` answered. */
const checkCancelState = (value) => takeCancelState(value).problems;

/** Take what `subscribe(fn)` answered: the function that unsubscribes, bound to be called with no receiver. */
function takeUnsubscribe(value) {
  return taking('unsubscribe', (problems) => {
    if (typeof value !== 'function') {
      problems.push(problem(PORT_PROBLEMS.NOT_A_FUNCTION, 'unsubscribe'));
      return null;
    }
    return bindMethod(value, undefined);
  });
}

/** Check what `subscribe(fn)` answered. */
const checkUnsubscribe = (value) => takeUnsubscribe(value).problems;

/**
 * A cancellation source in plain JavaScript (no timers, no host API): `signal` is the port, `cancel()` cancels it. Every
 * subscriber is called once, in the order it subscribed; one that throws does not keep the others from being told - the errors
 * are thrown together, as an AggregateError, after all of them ran.
 * @returns {{ signal: { isCancelled(): boolean, subscribe(fn: () => void): () => void }, cancel(): void }}
 */
function createCancelController() {
  const state = { cancelled: false };
  const listeners = new Set();
  const signal = Object.freeze({
    isCancelled: () => state.cancelled,
    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('cancel.subscribe: the listener is a function');
      if (state.cancelled) {
        fn();
        return () => {};
      }
      // A wrapper of its own per subscription, so one function subscribed twice is two subscriptions, each removed by its own
      // unsubscribe.
      const entry = () => fn();
      listeners.add(entry);
      return () => { listeners.delete(entry); };
    },
  });
  function cancel() {
    if (state.cancelled) return;
    state.cancelled = true;
    const errors = [];
    const pending = [...listeners];
    listeners.clear();
    for (const entry of pending) {
      try {
        entry();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'a cancellation listener threw');
  }
  return Object.freeze({ signal, cancel });
}

module.exports = { checkCancel, takeCancel, checkCancelState, takeCancelState, checkUnsubscribe, takeUnsubscribe, createCancelController, MAX_TIMER_MS };
