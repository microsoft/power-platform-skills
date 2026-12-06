'use strict';
// A bare V8 realm for a test: a `vm` context with NOTHING of Node in it — no `require`, `process`, `Buffer`, `TextDecoder`, timers or `console` — and a
// CommonJS loader written in plain JavaScript that runs INSIDE that realm, over module texts the host (this file, in Node) hands it. That is what a
// hosted service that runs bare V8 has: the language, and whatever its embedder passes in.
//
// What the realm can reach is exactly:
//   - the ECMAScript built-ins a fresh context has (Object, JSON, Map, RegExp, Function, Uint8Array, …);
//   - the module texts given to `load` (by plugin-relative path, e.g. 'scripts/host/prepare-genpage.js'), required by relative paths;
//   - the globals given in `globals` — each one recorded in `injected`, so a test can list every capability the realm was handed.
// A `require` of anything else (a Node built-in, a file not handed in) throws in the realm and is recorded in `refused`, so a test sees a path that
// reached for Node even when the caller swallowed the error.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.resolve(PLUGIN_ROOT);

// The loader, as source: it is evaluated in the realm, so the functions it makes are the realm's own, and nothing of the host's leaks in through it.
const LOADER = `(function (texts, builtins) {
  var sources = Object.create(null);
  for (var key of Object.keys(texts)) sources[key] = String(texts[key]);
  var builtinSources = Object.create(null);
  for (var key of Object.keys(builtins)) builtinSources[key] = String(builtins[key]);
  var cache = Object.create(null);
  var refused = [];
  var reached = [];
  function normalize(parts) {
    var out = [];
    for (var part of parts) {
      if (part === '' || part === '.') continue;
      if (part === '..') out.pop(); else out.push(part);
    }
    return out.join('/');
  }
  function resolve(from, id) {
    if (!(id.startsWith('./') || id.startsWith('../'))) return null;
    var dir = from.split('/').slice(0, -1);
    var base = normalize(dir.concat(id.split('/')));
    for (var candidate of [base, base + '.js', base + '.json', base + '/index.js']) if (candidate in sources) return candidate;
    return null;
  }
  function load(name) {
    if (cache[name]) return cache[name].exports;
    var module = { exports: {} };
    cache[name] = module;
    if (name.endsWith('.json')) { module.exports = JSON.parse(sources[name]); return module.exports; }
    var fn = Function('module', 'exports', 'require', sources[name] + '\\n//# sourceURL=bare:' + name);
    fn.call(module.exports, module, module.exports, function require(id) {
      if (id in builtinSources) {
        if (reached.indexOf(id) < 0) reached.push(id);
        if (!cache['builtin:' + id]) {
          var shim = { exports: {} };
          cache['builtin:' + id] = shim;
          Function('module', 'exports', builtinSources[id] + '\\n//# sourceURL=bare-builtin:' + id)(shim, shim.exports);
        }
        return cache['builtin:' + id].exports;
      }
      var target = resolve(name, id);
      if (target === null) {
        refused.push(name + ' -> ' + id);
        throw new Error('bare realm: ' + name + ' cannot require ' + JSON.stringify(id) + ' (not handed in)');
      }
      return load(target);
    });
    return module.exports;
  }
  return { require: function (name) { if (!(name in sources)) throw new Error('bare realm: no module ' + name); return load(name); }, refused: refused, reached: reached };
})`;

/**
 * Every module `roots` reach by a literal relative `require`, as plugin-relative paths with their text: what a host would bundle. Requires of Node built-ins
 * are not followed (the realm has none); a lazy `require` that is never reached costs nothing but its text.
 * @param {string[]} roots plugin-relative module paths
 * @param {{ exclude?: string[] }} [options] modules not to hand in, so a path that reaches one fails loudly
 */
function moduleTexts(roots, { exclude = [] } = {}) {
  const texts = {};
  const queue = [...roots];
  while (queue.length) {
    const rel = queue.shift();
    if (rel in texts || exclude.includes(rel)) continue;
    const text = fs.readFileSync(path.join(PLUGIN, rel), 'utf8');
    texts[rel] = text;
    if (rel.endsWith('.json')) continue;
    for (const m of text.matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (!/\.(js|json|cjs)$/.test(target)) target += '.js';
      if (fs.existsSync(path.join(PLUGIN, target))) queue.push(target);
    }
  }
  return texts;
}

/**
 * @param {{ texts: Record<string,string>, globals?: Record<string, unknown>, builtins?: Record<string,string>, bootstrap?: string }} spec
 *   `globals`: host values put on the realm's global object (each one a capability handed in). `builtins`: module ids a bare `require` may name
 *   (`'fs'`), each as module SOURCE evaluated in the realm — a stand-in written in the language, not the host's module. `bootstrap`: a script run
 *   in the realm before any module (a stand-in global, written in the language).
 * @returns {{ context: object, require: (name: string) => any, refused: string[], reached: string[], injected: string[], builtins: string[], run: (code: string) => any }}
 */
function createBareRealm({ texts, globals = {}, builtins = {}, bootstrap = '' }) {
  const context = vm.createContext({});
  // A fresh context's global object holds only the ECMAScript built-ins; the test asserts it, so nothing of Node is in it by accident.
  for (const [name, value] of Object.entries(globals)) context[name] = value;
  if (bootstrap) vm.runInContext(bootstrap, context, { filename: 'bare-bootstrap.js' });
  const loader = vm.runInContext(LOADER, context, { filename: 'bare-loader.js' })(texts, builtins);
  return {
    context,
    require: loader.require,
    refused: loader.refused,
    reached: loader.reached,
    injected: Object.keys(globals),
    builtins: Object.keys(builtins),
    run: (code) => vm.runInContext(code, context),
  };
}

module.exports = { createBareRealm, moduleTexts, PLUGIN };
