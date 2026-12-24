'use strict';
// The `clock` port. The engine reads no clock of its own: every time it does arithmetic on is this port's.
//   now() -> epoch milliseconds, a finite number, SYNCHRONOUS (the engine computes with time inside synchronous callbacks, so a
//           promise here would be a value it cannot use). The http port's `deadlineMs` is in this same domain.
//   sleep(ms, { cancel }) -> a promise of { kind: 'elapsed' } once `ms` have passed, or { kind: 'cancelled' } as soon as `cancel`
//           (the cancel port) is cancelled - already-cancelled included. Cancelling ends the wait itself (the timer is cleared),
//           not only the promise that waits on it. A sleep never rejects for a cancellation.

//
// A clock that jumps (a test clock advanced by hand, or a wall clock stepped) wakes no wait by itself: a sleep ends when its own
// timer does. Code that holds an ABSOLUTE deadline therefore re-reads now() when a wait ends and at each point it acts on the
// deadline (dispatch, delivery), and waits in bounded slices rather than one long sleep, so a jump forward is seen within a slice.

const { PORT_PROBLEMS, problem, portObject, takeMethod, ownData, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{ now(): number, sleep(ms: number, options: { cancel: object }): Promise<SleepOutcome> }} ClockPort
 * @typedef {{ kind: 'elapsed' } | { kind: 'cancelled' }} SleepOutcome
 */

const SLEEP_OUTCOMES = Object.freeze(['elapsed', 'cancelled']);

/**
 * Take a `clock` port: each method read once and bound to the port. Calls nothing.
 * @param {unknown} port
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<ClockPort> | null }>}
 */
function takeClock(port) {
  return takingPort('clock', (problems) => {
    if (!portObject(port, 'clock', problems)) return null;
    const now = takeMethod(port, 'now', 'clock', problems);
    const sleep = takeMethod(port, 'sleep', 'clock', problems);
    return Object.freeze({ now, sleep });
  });
}

/** Check a `clock` port's shape. Calls nothing. */
const checkClock = (port) => takeClock(port).problems;

/** Take what `now()` answered: finite epoch milliseconds. */
function takeNow(value) {
  return taking('now', (problems) => {
    if (!Number.isFinite(value)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'now'));
    return value;
  });
}

/** Check what `now()` answered. */
const checkNow = (value) => takeNow(value).problems;

/**
 * Take what `sleep()` resolved with.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SleepOutcome> | null }>}
 */
function takeSleepOutcome(value) {
  return taking('sleep', (problems) => {
    const fields = ownData(value, 'sleep', problems, { allowed: ['kind'], required: ['kind'] });
    if (fields && 'kind' in fields && !SLEEP_OUTCOMES.includes(fields.kind)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'sleep.kind'));
    return fields && Object.freeze({ kind: fields.kind });
  });
}

/** Check what `sleep()` resolved with. */
const checkSleepOutcome = (value) => takeSleepOutcome(value).problems;

module.exports = { SLEEP_OUTCOMES, checkClock, takeClock, checkNow, takeNow, checkSleepOutcome, takeSleepOutcome };
