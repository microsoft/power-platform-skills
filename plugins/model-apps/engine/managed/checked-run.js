'use strict';
// The checked run of each managed create context (managed-create-context.js seals it as it makes the context). It lives
// in its own module, apart from the context and from the configuration driver, so the generic context requires no
// configuration module. The run is that context's one set body over an executor its caller hands; it is no member of the
// context (`ctx.run` takes no executor), so only a module that holds this registry reaches it: the protected configuration
// step and the root's create drivers (pinned by a test). Every answer it gives is exactly the run's five fields, frozen,
// and remembered for its context, so the protected configuration's operation seam takes only a result that this
// context's own checked run produced - never a look-alike, a copy, or another context's.
//
// The registry is a brand, so it must be ONE per process: a context sealed in one registry is unknown to another. The engine
// holds no module state, so this module only makes a registry; the host makes the one its process shares and hands it on
// (scripts/host/managed-checked-run.js on Node).

/** createCheckedRuns() -> { sealCheckedRun, checkedRunOf, answeredBy }, over a registry of their own. */
function createCheckedRuns() {
  const CHECKED_RUNS = new WeakMap();
  const ANSWERS = new WeakMap();
  function sealCheckedRun(ctx, runWith) {
    if (CHECKED_RUNS.has(ctx)) throw new TypeError('a managed create context is sealed once');
    CHECKED_RUNS.set(ctx, runWith);
    return ctx;
  }
  /** checkedRunOf(ctx) -> (args, executeSet, fn): ctx's run of one set through executeSet(set, fn) (see managed-create-context.js run). */
  function checkedRunOf(ctx) {
    const runWith = ctx !== null && typeof ctx === 'object' ? CHECKED_RUNS.get(ctx) : undefined;
    if (!runWith) throw new TypeError('checkedRunOf needs a managed create context');
    return (args, executeSet, fn) => (typeof executeSet !== 'function' ? Promise.reject(new TypeError('runChecked needs the executor of the set'))
      : runWith(args, executeSet, fn).then((answer) => { ANSWERS.set(Object.freeze(answer), ctx); return answer; }));
  }
  const answeredBy = (ctx, answer) => answer !== null && typeof answer === 'object' && ANSWERS.get(answer) === ctx;
  return { sealCheckedRun, checkedRunOf, answeredBy };
}

module.exports = { createCheckedRuns };
