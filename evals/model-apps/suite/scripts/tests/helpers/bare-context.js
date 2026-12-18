'use strict';

// Bare-V8 harness: load a fixed set of CommonJS files into a fresh `vm` context that has
// NO Node globals (no `process`, `Buffer`, `setTimeout`, `URL`, `TextEncoder`, no real
// `require`) and return their exports. Use it to prove that a module is pure — that it
// runs on any JavaScript host, not only on Node — by loading it here and calling it.
//
//   const { loadBare } = require('./helpers/bare-context');
//   const { exports } = loadBare({
//     files: ['/abs/engine/contract/a.js', '/abs/engine/contract/b.js'],
//     entry: '/abs/engine/contract/a.js',
//     globals: { },              // optional: inject exactly what the host would provide
//   });
//
// The loader resolves only relative requires ('./x', '../y/z') to files in `files`
// (with `.js`, `.cjs`, `.json` and `/index.js` probing). Any other require — a Node
// built-in, a package, or a file outside the set — throws `BareRequireError`, which is
// the point: a module that needs one of those is not portable.
//
// Caveats:
//  * V8 itself supplies `console` (and the ECMAScript built-ins such as `JSON`, `Map`,
//    `Promise`) inside every context; everything Node adds is absent.
//  * Objects created inside the context come from a different realm, so
//    `assert.deepStrictEqual(bareValue, localValue)` fails on prototype identity even
//    when the data is equal. Compare `JSON.parse(JSON.stringify(value))` or individual
//    fields instead, and use `instanceof context.Error`-style checks (or `.name`) for
//    errors thrown inside.
//  * `this` at module top level is `module.exports`, like Node.
//  * This is a portability probe, NOT a security sandbox: `require` itself is a function
//    from the outer realm, so hostile code could climb out through its constructor. Load
//    only this repository's own files.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

class BareRequireError extends Error {
  constructor(request, from) {
    super(`bare context: cannot require '${request}' from ${from} — only relative files in the loaded set are available`);
    this.name = 'BareRequireError';
    this.request = request;
    this.from = from;
  }
}

const PROBES = ['', '.js', '.cjs', '.json', `${path.sep}index.js`];

function resolveIn(set, fromFile, request) {
  if (!request.startsWith('./') && !request.startsWith('../')) return null;
  const base = path.resolve(path.dirname(fromFile), request);
  for (const suffix of PROBES) {
    const candidate = base + suffix;
    if (set.has(candidate)) return candidate;
  }
  return null;
}

/**
 * @param {object} options
 * @param {string[]} options.files  absolute paths of every file the entry may reach
 * @param {string} [options.entry]  file whose exports are returned (default: files[0])
 * @param {object} [options.globals] properties to define on the context's global object
 * @param {object} [options.context] an existing `vm` context to load into instead of a fresh one (e.g. a realm a test has
 *   already stripped and trapped); globals are still defined on it
 * @param {(file: string) => string} [options.readFile] source of a file's text (default: read it from disk) — lets a caller
 *   evaluate exactly the bytes it has already checked, not a second read of the file
 * @returns {{ exports: any, context: object, load: (file: string) => any }}
 */
function loadBare({ files, entry, globals = {}, context: given, readFile = (file) => fs.readFileSync(file, 'utf8') }) {
  if (!Array.isArray(files) || files.length === 0) throw new TypeError('loadBare: files must be a non-empty array');
  const set = new Set(files.map((f) => path.resolve(f)));
  const context = given || vm.createContext({});
  for (const [name, value] of Object.entries(globals)) context[name] = value;
  const cache = new Map();

  function load(file) {
    const abs = path.resolve(file);
    if (!set.has(abs)) throw new BareRequireError(file, '(caller)');
    if (cache.has(abs)) return cache.get(abs).exports;
    const source = readFile(abs);
    // The module object is created inside the context so the loaded code sees only
    // same-realm objects.
    const module = vm.runInContext('({ exports: {} })', context);
    cache.set(abs, module);
    if (abs.endsWith('.json')) {
      module.exports = vm.runInContext(`JSON.parse(${JSON.stringify(source)})`, context);
      return module.exports;
    }
    const localRequire = (request) => {
      const target = resolveIn(set, abs, String(request));
      if (!target) throw new BareRequireError(String(request), abs);
      return load(target);
    };
    // Strip a hashbang so entry-style files parse.
    const body = source.startsWith('#!') ? `//${source.slice(2)}` : source;
    const wrapper = vm.runInContext(
      `(function (exports, require, module, __filename, __dirname) {${body}\n})`,
      context,
      { filename: abs },
    );
    wrapper.call(module.exports, module.exports, localRequire, module, abs, path.dirname(abs));
    return module.exports;
  }

  const exports = load(entry || files[0]);
  return { exports, context, load };
}

module.exports = { loadBare, BareRequireError };
