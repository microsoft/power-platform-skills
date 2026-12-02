'use strict';
// The clean-up sequences of the two create facets (a create's pins released at its end, a set's requests counted at its
// close, a pin released at once for a create that ended while it was made), run by the engine's total clean-up runner
// (engine/support/teardown.js) instead of a loop: a release is a callback of the barrier's, and one that throws must not
// leave the pins after it set — a pin nobody releases stops every later write of its row with a 409 for the rest of the
// run. Every step runs exactly once whatever the steps before it did, and only then is the failure reported.
//
// The hand-off rule of the facets (re-validate before the next effect) does not apply between these steps: the next
// effect is the next release, which is wanted however the run was cancelled or rolled over meanwhile — a clean-up is
// never refused. scripts/tests/gate-managed-create.test.js runs each sequence with a throwing step first, in the middle
// and last.

const { runTeardown } = require('../support/teardown.js');

const CLEANUP_FAILED = 'gate-cleanup-failed';
const CLEANUP_ANSWERED = 'gate-cleanup-answered';

// The steps stay synchronous, as the ambient route calls a pin release (creates-stable-build.js releasePins calls
// `pin.release()` and goes on; the barrier's release answers nothing): a release must be in force before the scope's close
// returns, since the next write of its row may be the very next statement. So a step that answers anything but nothing is
// not waited on — it is a failed step, reported by name at once (the pin it was to end may still be held), and its answer
// is never read: no `then` of a thenable is called, no value a promise fulfils with is looked at.
//
// The one exception is a real promise's rejection, which would otherwise surface as the process's unhandled rejection:
// it is observed with no-op handlers through Promise.prototype.then applied by reference, whose brand check refuses
// anything that is not a promise before it reads a property (so a thenable or a Proxy runs nothing). A promise of another
// realm (a host's) passes the brand check, so the members `then` would look up are checked first to be the ordinary ones:
// no own `then` or `constructor`, and a data `constructor` on its prototype. The step is failed whatever this does.
function observeRejection(value) {
  try {
    if (Object.getOwnPropertyDescriptor(value, 'then') || Object.getOwnPropertyDescriptor(value, 'constructor')) return;
    const proto = Object.getPrototypeOf(value);
    const ctor = proto && Object.getOwnPropertyDescriptor(proto, 'constructor');
    if (!ctor || !('value' in ctor)) return;
    Reflect.apply(Promise.prototype.then, value, [() => {}, () => {}]);
  } catch {
    // Not a promise (the brand check), or a Proxy's trap threw: nothing to observe.
  }
}

function synchronous(run) {
  return () => {
    const out = run();
    if (out === undefined) return undefined;
    if (out !== null && typeof out === 'object') observeRejection(out);
    const err = new Error('it answered something other than nothing; a clean-up step must be done when it returns, so whether it did its work (a pin may still be held) is unknown');
    err.code = CLEANUP_ANSWERED;
    throw err;
  };
}

/**
 * Run `steps` ({ name, run }) in order, each once and synchronously; throws, once every step has run, an error coded
 * `gate-cleanup-failed` whose `failures` are the runner's report entries ({ step, code, because }) — `what` names the
 * sequence, and its message each failed step with its code. A step that answers anything but nothing is one of them
 * (`gate-cleanup-answered`, above), so by the time this returns every step's outcome is known.
 */
function runCleanup(what, steps) {
  const failures = [];
  runTeardown(steps.map(({ name, run }, i) => ({ key: String(i), name, code: CLEANUP_FAILED, run: synchronous(run) })), { report: (entry) => failures.push(entry) });
  if (failures.length === 0) return;
  const err = new Error(`${what}: ${failures.map((f) => `${f.step} (${f.code})`).join(', ')} failed; every other step of it ran`);
  err.code = CLEANUP_FAILED;
  err.failures = failures;
  throw err;
}

module.exports = { CLEANUP_FAILED, CLEANUP_ANSWERED, runCleanup };
