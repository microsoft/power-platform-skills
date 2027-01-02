'use strict';
// TEST CODE: the decision controls' engine. After a change set that creates a new table's ordinary columns fails, the build may create
// the columns one at a time, read the table's columns once, or send the change set again while the table settles - but only in an
// invocation that holds a write permission, which only a stock apply composition mints (plugins/model-apps/engine/transport/
// write-outcome.js). A test that drives a phase, the library module or a session directly holds none, so it sees every failure
// settled by key. To still pin WHAT the build decides once it may fall back, such a test runs its body here: over a fresh copy of the
// plugin (and of this suite's helpers, which bind plugin modules as they load) in which the one verdict `writeAuthorized` answers yes.
//
// Nothing else is replaced: the evidence a send leaves, the receipt a session hands, the reading of the answer, the reconciliation and
// the decision are the plugin's own code, loaded afresh. Nothing in the plugin can reach this: it adds no export, option, environment
// variable or seam, and it changes only this process's module cache, only while a body runs, and puts back exactly what was there.
// A test of the stock routes, of the unauthorized outcome, or of the architecture loads the plugin as it is and never comes here
// (pinned by scripts/tests/architecture/write-authority-graph.test.js).
const path = require('node:path');
const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');

const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const PLUGIN = fold(path.resolve(PLUGIN_ROOT) + path.sep);
const SUITE = fold(path.resolve(TESTS_ROOT) + path.sep);
const SELF = fold(__filename);
const VERDICT = path.join(path.resolve(PLUGIN_ROOT), 'engine', 'transport', 'write-outcome.js');
// The plugin and this suite's helpers are the graph's own; a test file is not (it is loaded once, by the runner).
const owned = (file) => { const f = fold(file); return f !== SELF && !f.endsWith('.test.js') && (f.startsWith(PLUGIN) || f.startsWith(SUITE)); };

// The verdict, as write-outcome.js spells it: the one line the bundled copy of the engine (a hosted realm, bare V8) is edited at.
const VERDICT_LINE = 'const writeAuthorized = (value) => WritePermission.holds(value);';

/**
 * One fresh, isolated graph per test file. `run(body)` swaps the module cache to the graph's own for the body's whole duration
 * (tests of one file run one at a time) and back after it, whatever the body did; `body(load)` gets a `require` of absolute paths.
 */
function authorizedDecisionGraph() {
  const graph = new Map();
  let open = false;
  function enter() {
    const outside = new Map();
    for (const key of Object.keys(require.cache)) if (owned(key)) { outside.set(key, require.cache[key]); delete require.cache[key]; }
    const before = new Set(Object.keys(require.cache));
    for (const [key, mod] of graph) require.cache[key] = mod;
    if (graph.size === 0) {
      // Loaded first, so every module of the graph that requires it is handed the substituted verdict.
      const real = require(VERDICT);
      require.cache[require.resolve(VERDICT)].exports = Object.freeze({ ...real, writeAuthorized: () => true });
    }
    return () => {
      for (const key of Object.keys(require.cache)) {
        if (owned(key) || !before.has(key)) { graph.set(key, require.cache[key]); delete require.cache[key]; }
      }
      for (const [key, mod] of outside) require.cache[key] = mod;
    };
  }
  async function run(body) {
    if (open) throw new Error('authorized decision graph: one body at a time');
    open = true;
    const leave = enter();
    try {
      return await body((file) => require(file));
    } finally {
      leave();
      open = false;
    }
  }
  return Object.freeze({ run });
}

// The same verdict in a bundled copy of the engine (engine/tests/helpers/hosted-realm.js `mutate`): the bundle is already a graph of
// its own, so only its text is edited, at the verdict's one line.
function authorizedBundle(code) {
  const at = code.split(VERDICT_LINE).length - 1;
  if (at !== 1) throw new Error(`authorized decision graph: the bundle holds the verdict ${at} times, not once`);
  return code.replace(VERDICT_LINE, () => 'const writeAuthorized = (value) => true;');
}

module.exports = { authorizedDecisionGraph, authorizedBundle };
