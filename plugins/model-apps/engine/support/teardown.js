'use strict';
// Teardown as an ordered list of steps, run by ONE runner so that it is total by construction: a step that throws, rejects, answers
// anything but nothing, or whose own bookkeeping throws becomes a named entry in the report, and the runner goes on to the next step. Nothing a step does can stop the
// steps after it, and each step runs at most once (by key, across every run sharing one `ran` set) — a step skipped is not run.
//
// The runner never reads a step's answer. A clean-up step's contract is to answer nothing (`undefined`), or a native promise that
// fulfils with nothing: its outcome is then only "done" or "failed", and whatever the answer is, the runner neither returns nor
// resolves with it. The one thing it asks of an answer is whether it is a native promise to wait on (see isNativePromise); a value
// a promise fulfils with is compared with `undefined` — an identity comparison, which runs no accessor or trap — and dropped. An
// answer of anything else (an object, a thenable, a Proxy, a promise fulfilled with one) means the step's outcome is unknown, and
// unknown is failure: reported by name, and the step's `after(ok)` is told false. So every decision that follows from a step (was
// the SDK disposed, may its storage be released) is made from the engine's own record of the outcome, never from what a host
// answered, and no answer can be unreadable because none is read.
//
// Why it is not an async function: revoking is meant to take effect at once (from inside a cancel notification, say), so steps whose
// answers are not promises run back to back, synchronously, in the caller's turn. A native promise is waited on only through
// Promise.prototype.then applied by reference: a host's answer is never assimilated, since resolving with it would read its `then`
// (a getter that throws, or a function that never calls back) and run host code inside the engine's teardown.
//
// Pure and free of Node; holds no state between calls.

const CLEANUP_FAILED = 'SESSION_CLEANUP_FAILED';

// A native promise of this realm that can be waited on without reading anything off it: its prototype Promise.prototype and no own
// `then` or `constructor` (the two members Promise.prototype.then would otherwise look up on it). Own symbol keys are allowed: the
// runtime marks promises with its own when async hooks are on. On a real promise (never a Proxy) these reads run no host code; a
// Proxy's traps may run here, but whatever they answer the outcome is a failure — `false` (not waited on, so an unknown answer), or a
// `then` whose brand check refuses it — never a step known to have done its work.
function isNativePromise(value) {
  if (value === null || typeof value !== 'object') return false;
  try {
    return Object.getPrototypeOf(value) === Promise.prototype
      && !Object.getOwnPropertyDescriptor(value, 'then') && !Object.getOwnPropertyDescriptor(value, 'constructor');
  } catch {
    return false;
  }
}

// The code of a failure, for a report: read once, guarded, kept only when it is non-empty text — a failure is the host's object, and
// its `code` may be a getter that throws or a Proxy's trap.
function codeOf(failure, fallback) {
  try {
    const code = failure !== null && (typeof failure === 'object' || typeof failure === 'function') ? failure.code : undefined;
    return typeof code === 'string' && code ? code : fallback;
  } catch {
    return fallback;
  }
}

const UNKNOWN = Object.freeze({ ok: false, unknown: true });

/**
 * The outcome of a step's answer, without reading it: `{ ok: true }` when it is nothing, or a native promise (waited on through
 * Promise.prototype.then applied by reference) that fulfils with nothing; `{ ok: false, failure }` when that promise rejects;
 * `{ ok: false, unknown: true }` for any other answer, or a promise fulfilled with anything. Never hands the answer on.
 * @param {(settled: { ok: boolean, failure?: unknown, unknown?: boolean }) => void} done called once, synchronously when `value`
 *   is not a native promise
 * @returns {boolean} whether `done` was called synchronously
 */
function settle(value, done) {
  if (value === undefined) {
    done({ ok: true });
    return true;
  }
  if (!isNativePromise(value)) {
    done(UNKNOWN);
    return true;
  }
  try {
    Reflect.apply(Promise.prototype.then, value, [(fulfilled) => done(fulfilled === undefined ? { ok: true } : UNKNOWN), (failure) => done({ ok: false, failure })]);
  } catch {
    // Its brand check failed: not a real promise after all.
    done(UNKNOWN);
    return true;
  }
  return false;
}

/**
 * Run `steps` in order; never throws, and the promise it answers never rejects.
 * @param {ReadonlyArray<{ name: string, family?: string|null, key?: string, code: string, run: () => unknown,
 *   skip?: () => boolean, after?: (ok: boolean) => void, report?: (entry: object) => void, wait?: false }>} steps
 *   `run` the step, answering nothing or a native promise of nothing; `code` what its failure is reported as when the failure
 *   carries no code of its own; `skip` decided when the step's turn comes; `after(ok)` what follows from its outcome — `ok` is the
 *   runner's own record, true only when the step is known to have done its work; `report` where its failure goes instead of
 *   `options.report`;
 *   `wait: false` the next step starts without waiting for this one's promise, whose outcome is still reported (and `after`
 *   called) before the runner's promise settles — for steps that must all take effect at once
 * @param {{ report: (entry: { family: string|null, step: string, code: string, because?: string }) => void, ran?: Set<string> }} options
 * @returns {Promise<void>} settled once every step has run or been skipped
 */
function runTeardown(steps, { report, ran = new Set() }) {
  const list = [...steps];
  let at = 0;
  let walked = false;
  let pending = 0;
  return new Promise((resolve) => {
    const done = () => { if (walked && pending === 0) resolve(); };
    const track = { start: () => { pending += 1; }, end: () => { pending -= 1; done(); } };
    const next = () => {
      while (at < list.length) {
        const step = list[at];
        at += 1;
        if (!runStep(step, report, ran, next, track)) return;
      }
      walked = true;
      done();
    };
    next();
  });
}

// Runs one step; answers true when the runner may go on now (it finished synchronously, or it does not hold up the next), false
// when `next` will be called once it settles.
function runStep(step, report, ran, next, track) {
  const name = String(step.name);
  const family = step.family === undefined ? null : step.family;
  const fallback = typeof step.code === 'string' ? step.code : CLEANUP_FAILED;
  const file = (fields) => {
    const entry = Object.freeze({ family, step: name, code: fallback, ...fields });
    try {
      (step.report || report)(entry);
    } catch {
      // The report is the engine's own list; one that throws cannot be reported anywhere else.
    }
  };
  let ok = false;
  const finish = (settled) => {
    if (settled.ok) ok = true;
    else if (settled.unknown) file({ because: 'it answered something other than nothing, so whether it did its work is unknown' });
    else file({ code: codeOf(settled.failure, fallback), because: 'it failed' });
    if (step.after) {
      try {
        step.after(ok);
      } catch (failure) {
        file({ code: codeOf(failure, CLEANUP_FAILED), because: 'what follows from it failed' });
      }
    }
  };
  try {
    if (step.skip && step.skip()) return true;
  } catch (failure) {
    file({ code: codeOf(failure, CLEANUP_FAILED), because: 'whether it was due could not be decided' });
    return true;
  }
  const key = typeof step.key === 'string' ? step.key : `${family === null ? '' : family}:${name}`;
  if (ran.has(key)) return true;
  ran.add(key);
  let out;
  try {
    out = step.run();
  } catch (failure) {
    finish({ ok: false, failure });
    return true;
  }
  const detached = step.wait === false;
  let now = true;
  const settledNow = settle(out, (settled) => {
    finish(settled);
    if (now) return;
    if (detached) track.end();
    else next();
  });
  now = false;
  if (settledNow) return true;
  if (detached) track.start();
  return !!detached;
}

module.exports = { runTeardown, isNativePromise, codeOf, CLEANUP_FAILED };
