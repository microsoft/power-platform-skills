'use strict';
// The destructive-operation classifier is the engine's, engine/features/app/op-diff.js, re-exported here unchanged
// except for teardown mode: the teardown plan it classifies is built by the Node teardown (sdk-teardown.js planTeardown),
// so this wrapper builds it and hands the steps in.
const engine = require('../../engine/features/app/op-diff.js');
const { planTeardown } = require('./sdk-teardown.js');

// The caller's options are read as the classifier read them before it moved: `teardown` once, as a plain property read (an inherited,
// non-enumerable or getter-backed flag counts), and nothing else. A copy of them would drop the first two and call every other getter,
// so the engine gets a record of its own instead.
function classifyOps(spec, discovered = {}, opts = {}) {
  return engine.classifyOps(spec, discovered, opts.teardown ? { teardown: true, teardownPlan: planTeardown(spec) } : { teardown: false });
}

module.exports = { ...engine, classifyOps };
