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
//
// A second, wider table (`extended`) watches the dispatcher too (scripts/host/engine-node-host.js, whose verify makes the run's token
// getter) and the command's output, in one order:
//   <who> read <module>#<name> <moment>   as above, read by `command` (the two files above) or by the `dispatcher`;
//   call <module>#<name> <receiver> <argc>   a call of a function so read (the command's calls are in both tables);
//   <who> look <stream>.write             the command or the dispatcher looked up process.stdout's or process.stderr's `write`;
//   call <stream>.write <receiver> <argc>    a call of the function so looked up (`stream`: called on its stream).
// The first table is unchanged by the second: what the dispatcher reads is handed back with a spy of its own, never the command's.
// The probe writes { events, extended }.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// `plugin` is the plugin folder of the checkout the run is in (the recorder may run one of an older commit).
function install(out, plugin) {
  const PLUGIN = path.resolve(plugin);
  const SCRIPTS = path.join(PLUGIN, 'scripts');
  const OWN = new Set([path.join(SCRIPTS, 'verify-model-app.js'), path.join(SCRIPTS, 'host', 'verify-node.js')].map((f) => f.toLowerCase()));
  const DISPATCHER = path.join(SCRIPTS, 'host', 'engine-node-host.js').toLowerCase();
  const whoOf = (at) => (!at ? null : OWN.has(at.file.toLowerCase()) ? 'command' : at.file.toLowerCase() === DISPATCHER ? 'dispatcher' : null);
  const PASS_THROUGH = new Set([__filename, path.join(PLUGIN, 'engine', 'support', 'lazy-functions.js')].map((f) => f.toLowerCase()));
  const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');
  const events = [];
  const extended = [];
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
  const wrappedForDispatcher = new WeakMap();
  function witness(file, exportsObject) {
    return new Proxy(exportsObject, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver);
        if (typeof name !== 'string') return value;
        const at = caller();
        const who = whoOf(at);
        if (!who) return value;
        const key = `${rel(file)}#${name}`;
        const moment = /^Object\.<anonymous>$/.test(at.fn) ? 'load' : 'call';
        extended.push(`${who} read ${key} ${moment}`);
        if (who === 'dispatcher') return spied(wrappedForDispatcher, { value, target, receiver, name, key }, [extended]);
        events.push(`read ${key} ${moment}`);
        return spied(wrapped, { value, target, receiver, name, key }, [events, extended]);
      },
    });
  }

  // The function read, handed back as a spy that notes each of its calls in `tables`; anything else, and a class, as it is.
  function spied(cache, { value, target, receiver, name, key }, tables) {
    if (typeof value !== 'function' || /^class\b/.test(Function.prototype.toString.call(value))) return value;
    // A frozen member must be handed back as it is (the Proxy invariant): its read is recorded, its calls are not.
    const own = Object.getOwnPropertyDescriptor(target, name);
    if (own && own.configurable === false && own.writable === false) return value;
    if (!cache.has(value)) {
      const spy = function (...args) {
        const kind = this === undefined ? 'bare' : (this === receiver || this === target) ? 'module' : 'other';
        for (const table of tables) table.push(`call ${key} ${kind} ${args.length}`);
        return new.target ? Reflect.construct(value, args, new.target) : Reflect.apply(value, this, args);
      };
      Object.defineProperty(spy, 'length', { value: value.length });
      Object.defineProperty(spy, 'name', { value: value.name });
      cache.set(value, spy);
    }
    return cache.get(value);
  }

  // Each stream's `write`, as an own accessor over the one it has: a lookup by the command or the dispatcher answers a spy of what the
  // stream would have answered, which writes the same bytes through it; any other lookup answers that function itself. A `write` assigned
  // to the stream is kept, and answered from then on, as an assignment would have made it.
  for (const label of ['stdout', 'stderr']) {
    const stream = process[label];
    let current = stream.write;
    const spies = new WeakMap();
    Object.defineProperty(stream, 'write', {
      configurable: true,
      enumerable: false,
      get() {
        const who = whoOf(caller());
        if (!who) return current;
        extended.push(`${who} look ${label}.write`);
        const value = current;
        if (typeof value !== 'function') return value;
        if (!spies.has(value)) {
          spies.set(value, function write(...args) {
            extended.push(`call ${label}.write ${this === undefined ? 'bare' : this === stream ? 'stream' : 'other'} ${args.length}`);
            return Reflect.apply(value, this, args);
          });
        }
        return spies.get(value);
      },
      set(value) { current = value; },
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
    fs.writeFileSync(out, `${JSON.stringify({ events, extended })}\n`);
  });
}

module.exports = { install };
