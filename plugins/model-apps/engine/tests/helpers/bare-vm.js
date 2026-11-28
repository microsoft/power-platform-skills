'use strict';
// Load engine modules into a bare V8 context: no `require` of Node built-ins, no `process`, `Buffer`, `URL`, timers or
// `async_hooks`. A module may require only other files under engine/. This is how the proof shows the engine runs where
// AsyncLocalStorage does not exist.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ENGINE_ROOT = path.resolve(__dirname, '..', '..');

function loadBare(entries) {
  const context = vm.createContext({});
  const cache = new Map();
  function load(abs) {
    if (cache.has(abs)) return cache.get(abs).exports;
    const rel = path.relative(ENGINE_ROOT, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`bare engine: ${abs} is outside engine/`);
    const module = { exports: {} };
    cache.set(abs, module);
    const wrapper = vm.runInContext(`(function (module, exports, require) {${fs.readFileSync(abs, 'utf8')}\n})`, context, { filename: abs });
    wrapper(module, module.exports, (spec) => {
      if (!spec.startsWith('.')) throw new Error(`bare engine: require('${spec}') is not available`);
      return load(path.resolve(path.dirname(abs), spec));
    });
    return module.exports;
  }
  const exports = Object.fromEntries(Object.entries(entries).map(([k, rel]) => [k, load(path.join(ENGINE_ROOT, rel))]));
  return { exports, context };
}

module.exports = { loadBare, ENGINE_ROOT };
