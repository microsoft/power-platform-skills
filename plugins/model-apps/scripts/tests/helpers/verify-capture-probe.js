'use strict';
// A passive witness of what verify's command line takes from this plugin's Node modules, and when and how it calls it. Loaded with
// `--require` into a route-oracle replay of a verify scenario (helpers/record-verify-captures.js makes the one-line preload that
// calls install(out)), it changes no answer and no byte the run prints: it only records, in order,
//   read  <module>#<name> <moment>   a member of a module under scripts/ read by the command's own code;
//   call  <module>#<name> <receiver> <argc>   a call of a function so read.
// "The command's own code" is the entry (scripts/verify-model-app.js) and its Node adapter (scripts/host/verify-node.js), whichever
// holds the code now: the nearest frame of the reading stack that is neither this file nor engine/support/lazy-functions.js (a lazy
// group reads its members in that file, on behalf of the caller below it) must be one of the two. `moment` is `load` when that frame is
// the file's top level (`Object.<anonymous>`: a destructuring require as the file is evaluated) and `call` otherwise (a require in a
// function, a lazy group at its first use). `receiver` is `bare` (no `this`), `module` (`this` is the module's exports) or `other`
// (a member of an object the command built, as `deps.createAzHttpClient(…)` is called). Module paths are relative to the plugin, with
// forward slashes, so a table recorded on one platform reads the same on another.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// `plugin` is the plugin folder of the checkout the run is in (the recorder may run one of an older commit).
function install(out, plugin) {
  const PLUGIN = path.resolve(plugin);
  const SCRIPTS = path.join(PLUGIN, 'scripts');
  const OWN = new Set([path.join(SCRIPTS, 'verify-model-app.js'), path.join(SCRIPTS, 'host', 'verify-node.js')].map((f) => f.toLowerCase()));
  const PASS_THROUGH = new Set([__filename, path.join(PLUGIN, 'engine', 'support', 'lazy-functions.js')].map((f) => f.toLowerCase()));
  const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');
  const events = [];
  const tracked = (file) => file.toLowerCase().startsWith(SCRIPTS.toLowerCase() + path.sep)
    && !file.toLowerCase().startsWith(path.join(SCRIPTS, 'tests').toLowerCase() + path.sep)
    && !OWN.has(file.toLowerCase());

  // The nearest frame outside this probe and the lazy-group helper, as { file, fn }; null when there is none.
  //   at Object.<anonymous> (D:\…\scripts\verify-model-app.js:47:9)
  //   at verifyDeployment (D:\…\scripts\verify-model-app.js:756:20)
  //   at D:\…\scripts\verify-model-app.js:120:5          (an anonymous arrow: no function name, no parentheses)
  function caller() {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    const stack = new Error().stack.split('\n').slice(1);
    Error.stackTraceLimit = limit;
    for (const line of stack) {
      const m = /^\s*at (?:(.*?) \()?(.*?):\d+:\d+\)?$/.exec(line);
      if (!m) continue;
      const file = m[2];
      if (file.startsWith('node:') || PASS_THROUGH.has(file.toLowerCase())) continue;
      return { file, fn: m[1] || '' };
    }
    return null;
  }

  const wrapped = new WeakMap();
  function witness(file, exportsObject) {
    return new Proxy(exportsObject, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver);
        if (typeof name !== 'string') return value;
        const at = caller();
        if (!at || !OWN.has(at.file.toLowerCase())) return value;
        const key = `${rel(file)}#${name}`;
        events.push(`read ${key} ${/^Object\.<anonymous>$/.test(at.fn) ? 'load' : 'call'}`);
        if (typeof value !== 'function' || /^class\b/.test(Function.prototype.toString.call(value))) return value;
        // A frozen member must be handed back as it is (the Proxy invariant): its read is recorded, its calls are not.
        const own = Object.getOwnPropertyDescriptor(target, name);
        if (own && own.configurable === false && own.writable === false) return value;
        if (!wrapped.has(value)) {
          const spy = function (...args) {
            const kind = this === undefined ? 'bare' : (this === receiver || this === target) ? 'module' : 'other';
            events.push(`call ${key} ${kind} ${args.length}`);
            return new.target ? Reflect.construct(value, args, new.target) : Reflect.apply(value, this, args);
          };
          Object.defineProperty(spy, 'length', { value: value.length });
          Object.defineProperty(spy, 'name', { value: value.name });
          wrapped.set(value, spy);
        }
        return wrapped.get(value);
      },
    });
  }

  const load = Module._load;
  const seen = new Set();
  Module._load = function probeLoad(request, parent, isMain) {
    const exportsObject = load.apply(this, [request, parent, isMain]);
    let file;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { return exportsObject; }
    if (!tracked(file) || !exportsObject || typeof exportsObject !== 'object') return exportsObject;
    const cached = Module._cache[file];
    if (!cached || seen.has(file)) return cached ? cached.exports : exportsObject;
    // Only once the module has finished evaluating: one still loading (a cycle) is handed back as it is and witnessed at its next require.
    if (!cached.loaded) return exportsObject;
    seen.add(file);
    cached.exports = witness(file, exportsObject);
    return cached.exports;
  };

  process.on('exit', () => {
    fs.writeFileSync(out, `${JSON.stringify(events)}\n`);
  });
}

module.exports = { install };
