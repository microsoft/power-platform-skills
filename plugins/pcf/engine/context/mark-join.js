'use strict';
// The one way a send joins the durable marks it must make before (and the notes it must make after) its request leaves.
//
// A mark is a call into a store that records "this write may have been sent" (a workflow effect set dispatching, a
// managed row claimed, a publish permit spent). Today every store marks synchronously (host/managed-bindings.js writes
// under its lease with sync fs), but a store over a remote records port answers a promise. A send must not leave before
// its marks are durable, and must not leave at all when one fails, so the client waits for them — and only when there
// is something to wait for, because an `await` of a plain value still adds a turn, and a turn is a point where another
// operation's request can overtake this one: every recorded schedule of the build would move.
//
// So there is ONE path, and its behaviour for plain values is by construction the synchronous limit of its behaviour for
// promises: marks start in order, each only after the one before it has settled successfully; a mark that answers a
// plain value has settled at once, so the next starts in the same turn, and when every mark answers a plain value the
// whole join has finished before `joinMarks` returns (it returns undefined). A mark that answers a thenable suspends the
// loop at exactly that point and the rest continues from its settlement (`joinMarks` returns a promise). It never
// starts a mark before the one it follows has settled, so an early failure — a synchronous throw or a rejection —
// starts no later mark, every mark that did start has settled when the join settles (no fail-fast `Promise.all`, which
// abandons the marks still running), and the first failure is the one the join answers.
//
// `marks` is a list of functions, called in order with no argument. Each answers undefined (or a promise of undefined)
// once its change is recorded. Any other answer — a flag, a result object, a promise of one — is one the client cannot
// read as "recorded" (a store that answers whether it committed would be read as success whatever it said), so it fails
// the join as a throw would, and starts no later mark.
// Returns undefined when every mark answered a plain value; otherwise a promise of undefined. Throws (or rejects with)
// the first failure.
//
// `untilSuspended` (the explicit gate's pass, engine/gates/leave-loop.js joinPass): the join ends at the first mark that
// awaited, and starts none after it — the next pass prepares them again on the state as it is then. Whether a mark awaited
// is then decided by ONE read of its answer's `then`, and that very function is what the join waits on: a `then` that is
// no function at one read and is one at the next (a getter) would let the read that decides "it did not wait" and the
// read that waits disagree, and a later mark start after a wait nobody counted. Without the option every read is the one
// Promise.resolve makes, as it always was, so the ambient route's turns do not move.
function joinMarks(marks, { untilSuspended = false } = {}) {
  let next = 0;
  const recorded = (answer) => {
    if (answer !== undefined) throw new TypeError(`a mark answered ${answer === null ? 'null' : typeof answer}, not "recorded": a mark answers nothing once its change is recorded`);
  };
  const step = () => {
    while (next < marks.length) {
      const answer = marks[next++]();
      if (untilSuspended) {
        const then = answer !== null && (typeof answer === 'object' || typeof answer === 'function') ? answer.then : undefined;
        if (typeof then === 'function') return new Promise((ok, fail) => { Reflect.apply(then, answer, [ok, fail]); }).then(recorded);
      } else if (answer !== null && (typeof answer === 'object' || typeof answer === 'function') && typeof answer.then === 'function') {
        return Promise.resolve(answer).then((value) => { recorded(value); return step(); });
      }
      recorded(answer);
    }
    return undefined;
  };
  return step();
}

module.exports = { joinMarks };
