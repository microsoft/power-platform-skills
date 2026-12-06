'use strict';
// The build route's three lazy entry edges, as they are taken at run time: the engine build host (scripts/host/engine-build-host.js) is
// loaded only by the `engine` callback the build command hands buildHostOf, while the selector is calling it; the root's production
// parts and the build root (scripts/host/engine-build-parts.js, scripts/host/build-root.js) only by the host's own `make`. Each is loaded
// at most once, and the parts and the root never before the host.
//
// The static lock (architecture.js checkBuildRouteEdges) reads the sources; this is its run-time counterpart, for what a reading cannot
// see — a load through an alias of `require`, `createRequire`, a dynamic `import()` or a computed path. `recordEdges` records the call
// stack at the moment each target module is compiled (Module.prototype._compile, which every one of those ways of loading a CommonJS
// file goes through), in a child that runs the build command line (helpers/engine-edge-witness-preload.js, and the route
// witness, helpers/engine-route-preload.js), and `edgeProblems` judges the records.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const Module = require('node:module');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const TARGETS = Object.freeze({
  host: 'scripts/host/engine-build-host.js',
  parts: 'scripts/host/engine-build-parts.js',
  root: 'scripts/host/build-root.js',
});
// The test instrumentation's own frames (a recorder's or a witness's `Module._load` / `_compile` wrapper, e.g.
// "Module.loadObservingGates" in helpers/route-oracle-recorder.js) sit between a require and the module it loads: pass-throughs, never
// the importer, so every frame in scripts/tests/ is skipped. A production module is the only importer an edge can name.
const isLoaderHook = (f) => f.file.startsWith('scripts/tests/');

// One V8 stack line, e.g.
//   "    at engine (D:\\repo\\plugins\\model-apps\\scripts\\build-model-app.js:2065:96)"
//   "    at Object.make (/repo/plugins/model-apps/scripts/host/engine-build-host.js:40:31)"
//   "    at node:internal/modules/cjs/loader:1730:14"            (no function name, no parentheses)
//   "    at async Promise.all (index 0)"                         (no file)
// as { fn, file } with `file` relative to the plugin (posix), or null for a frame outside it (Node's own, an anonymous eval).
function frameOf(line) {
  const m = /^\s*at (?:async )?(?:(.*?) \()?(.*?):\d+:\d+\)?$/.exec(line);
  if (!m) return null;
  const file = m[2].replace(/^file:\/\/\/?/, '');
  const rel = path.relative(PLUGIN, path.resolve(decodeURIComponent(file)));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return { fn: (m[1] || '').replace(/^Object\./, ''), file: rel.split(path.sep).join('/') };
}

// The plugin frames of a stack captured inside the compile hook, innermost first, without the test loader hooks'.
function framesOf(stack) {
  return String(stack).split('\n').slice(1).map(frameOf).filter((f) => f && !isLoaderHook(f));
}

/**
 * What is wrong with the recorded loads of the three targets: `records` is the witness's list of { target, frames } (target a TARGETS
 * key, frames from framesOf, innermost first). Empty when each was loaded at most once, through its own edge, and in order.
 */
function edgeProblems(records) {
  const problems = [];
  const seen = new Map();
  for (const { target, frames } of records) {
    seen.set(target, (seen.get(target) || 0) + 1);
    if (seen.get(target) > 1) problems.push(`${TARGETS[target]} was loaded ${seen.get(target)} times`);
    const [by, caller] = frames;
    const at = by ? `${by.fn || '<anonymous>'} in ${by.file}` : 'outside the plugin';
    if (target === 'host') {
      if (!by || by.fn !== 'engine' || by.file !== 'scripts/build-model-app.js') problems.push(`${TARGETS.host} was loaded by ${at}, not the build command's engine callback`);
      else if (!caller || caller.fn !== 'buildHostOf' || caller.file !== 'engine/build/host-select.js') problems.push(`${TARGETS.host} was loaded by the engine callback outside the selection (${caller ? `${caller.fn} in ${caller.file}` : 'no caller'})`);
    } else {
      if (!by || by.fn !== 'make' || by.file !== TARGETS.host) problems.push(`${TARGETS[target]} was loaded by ${at}, not the engine host's make`);
      if (!seen.has('host')) problems.push(`${TARGETS[target]} was loaded before the engine host`);
    }
  }
  return problems;
}

// Installs the compile hook in this process and answers the list it appends to, one { target, frames } per compile of a target, e.g.
//   [{ "target": "host", "frames": [{ "fn": "engine", "file": "scripts/build-model-app.js" }, { "fn": "buildHostOf", … }, …] }]
// It is passive: each module is compiled exactly as Node would, and nothing the run sees changes.
function recordEdges() {
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const byFile = new Map(Object.entries(TARGETS).map(([key, rel]) => [fold(path.join(PLUGIN, rel)), key]));
  const records = [];
  const compile = Module.prototype._compile;
  Module.prototype._compile = function witnessedCompile(content, filename) {
    const target = byFile.get(fold(filename));
    if (target) {
      const limit = Error.stackTraceLimit;
      Error.stackTraceLimit = 100;
      const stack = new Error().stack;
      Error.stackTraceLimit = limit;
      records.push({ target, frames: framesOf(stack) });
    }
    return compile.apply(this, arguments);
  };
  return records;
}

module.exports = { PLUGIN, TARGETS, framesOf, edgeProblems, recordEdges };
