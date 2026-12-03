'use strict';

// The engine files the bare-V8 proofs of the protected configuration write modules swap (configuration-foldb-bare-v8*.test.js):
// the moved modules, and the configuration modules they call through their old paths, swapped too so the whole write path runs bare.
const MOVED = Object.freeze([
  ...['value-entrance', 'create-writer', 'create-guard', 'build', 'protected'].map((name) => `features/configuration/configuration-${name}.js`),
  'managed/declared-configuration-io.js',
]);
const MODULES = Object.freeze(['contract/cli-failure.js', ...['protected-sets', 'create-bindings', 'create-plan', 'artifacts']
  .map((name) => `features/configuration/configuration-${name}.js`), ...MOVED]);

module.exports = { MOVED, MODULES };
