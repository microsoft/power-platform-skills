'use strict';
// Measures what an engine operation actually EXECUTES outside the engine: every first-party module it calls an exported function
// of (or first loads) while it runs, as opposed to what its script merely requires. The static require closure of a script is far
// larger (its command-line host, the sign-in, the printing), and only the runtime closure has to become engine code for the
// operation to run without Node. read-closure.js measures app.read through this recorder; the per-operation ratchets
// (op-closure.test.js) measure app.plan, app.build, app.verify, app.teardown.plan, app.teardown, data.plan and data.add.
//
// How a call is attributed, and why:
//   - The exports of every first-party module are wrapped as the module is required, so a call to an exported function is seen.
//     A call between two functions of ONE module is not (it never crosses an export); the optional coverage of
//     op-closure-driver.js measures within a module.
//   - Each underlying function is wrapped ONCE: a module that re-exports another's function hands out the same wrapper, so identity
//     checks (`a.f === b.f`), `name`, `length`, own properties, `prototype` and `instanceof` behave as without the recorder. A call
//     through a re-export is therefore counted for the module that defines the function, not for the one that re-exports it.
//   - The operation's entry functions are wrapped by adding one statement to the end of an early line of their file as it is compiled
//     (`'use strict';`, or the first single-line top-level require), so the line count — and every line number a stack trace or golden
//     prints — stays the same. A script calls its own local binding, so wrapping the export alone would miss the script's own calls.
//     The entry wrapper is itself what the module exports, so a call through the export is counted once, for the entry's operation.
//   - An AsyncLocalStorage store says, for the code running now, which operation it is part of and whether it is the operation's own
//     work ('core') or the work of something it was HANDED ('injected': the SDK, the page backend, the injected readers, the logger). The
//     handed side is the host's half of the seam the engine reaches through ports, so it is recorded apart. A function the operation
//     passes INTO a handed one (a callback) runs as 'core' again.
//   - Operations nest as a stack and the INNERMOST owns a call: a build's inline verification is app.verify's, and its sample-data
//     phase is data.add's (`data.add.phase`), not app.build's as well. Which operation ran inside which is recorded apart (`nests`),
//     so an outer operation's dependence on an inner one stays visible without its closure swallowing the inner's.
//   - An entry of ANOTHER operation reached from inside an operation is handed its arguments as a top-level entry is: what the outer
//     operation gives the inner (a reader, a client) is the inner's injected work. An entry of the SAME operation nested in it
//     (runBuildCommand → buildModelApp) is the operation's own wiring and is not handed. An object an entry returns (`madeHere`: the
//     reader readerFor makes) is its operation's own code, so handing it to the next entry of that operation does not make it injected.
//   - A host factory (the SDK, the HTTP client, the page backend, the socket) is the host making a port: its call is recorded as host
//     work, and the methods of what it returns are treated as handed.
//   - A port maker (`portMakers`: the Node ports) is the host making a port too, and nothing more is excused for it. Its own call, and
//     each call of an adapter constructor it is listed as wrapping that the MAKER'S OWN MODULE makes (the calling frame's file) while
//     the maker runs, are recorded apart (`made`, or `madeInjected` when the maker itself runs inside injected work — a host factory's
//     call — so its modules stay out of the operation's constants scan). The make window closes when the maker returns: a callback it
//     queued, run later, is counted. Everything else that runs while it makes the port — another export, a module it loads, an
//     accessor or callback its caller handed it, even one that calls the listed constructor — is counted as it would be without the
//     maker, and what it returns is not touched: a call the operation then makes on the port that crosses an export is the
//     operation's, however the port's members are defined (frozen or not, own or inherited, on a nested object).
//
// What is handed is NOT replaced by a Proxy: its methods are shadowed on the object itself, because a guard keyed by the object's
// identity (a WeakSet of SDKs made for theme reads) must still recognise it, or the code would take another branch while measured.
// A shadowed or bag-copied FUNCTION keeps its name, length, own properties and prototype, but not its identity.
// An SDK's families (engine/support/sdk-families.js: the same members by the family the SDK places each in, under a symbol) are
// shadowed with it, as a copy whose members carry the labels of the same members by name, so a read through a family is counted as
// the same read by its retired name was.
//
// What this cannot see, and says so:
//   - A function member that is frozen (non-configurable and non-writable) cannot be wrapped: a Proxy must return it unchanged. Such a
//     member is listed under `blind`; one outside engine/ makes the measurement incomplete (the baselines refuse to lower on it).
//   - A module that matters to an operation only through NON-FUNCTION exports (a table, a regular expression) is never called: the
//     ratchets list those from a static scan (`constants` in op-closure-baseline.js), which reads one require syntax and is a hint.
//   - A module's TOP-LEVEL initialisation runs when it is first loaded — usually before any operation starts — and is counted only for
//     the operation (if any) that first loads it.
//   - A `require` of a module ALREADY loaded (before the operation, or by an operation the driver ran earlier) returns Node's cached
//     exports and is not seen: an operation that newly requires such a module and calls none of its functions moves no baseline. The
//     import-graph ratchet (architecture-baselines/import-graph.json, helpers/architecture.js) sees the new edge only through what it
//     holds: a new cycle, a new kind of hard I/O in a module's closure, or a larger closure of one of the two modules it watches the
//     size of (host/app-spec.js, engine/contract/spec-lint.js). A new edge from any other module to one that adds none of these passes it.
//     Counting such requires here was tried and dropped: the cached modules an operation requires are mostly pass-throughs whose
//     calls are already counted where the function is defined (a re-export of engine code; the SDK factory module), so they would
//     list modules the measurement leaves out on purpose.
//
// Test-only: nothing in product code knows this exists. Two recorders never share a process: each replaces Module._load.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const url = require('node:url');
const { AsyncLocalStorage } = require('node:async_hooks');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const INSTALLED = Symbol.for('model-apps.closure-recorder-installed');
const OPS_KEY = Symbol.for('model-apps.op-closure');

const sortedObject = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort()]));
const bucket = (map, key) => { if (!map.has(key)) map.set(key, new Map()); return map.get(key); };
// The file of the nearest frame outside this recorder: who called the export whose wrapper is running. V8's structured stack (the
// CallSite API: https://v8.dev/docs/stack-trace-api) is used rather than parsing `stack` text, whose spelling varies; it is the same on
// every Node the plugin supports. Frames with no file (a builtin such as `Array.prototype.map`, Reflect) and Node's own (`node:`) are
// skipped, so a constructor handed to a builtin by the maker is still the maker's call. An ESM frame names a `file:` URL.
// Costs one stack capture, and runs only for a listed adapter constructor called inside an open make window.
function callerFile() {
  const { prepareStackTrace, stackTraceLimit } = Error;
  try {
    Error.prepareStackTrace = (_, frames) => frames;
    Error.stackTraceLimit = 32;
    const holder = {};
    Error.captureStackTrace(holder, callerFile);
    for (const frame of holder.stack) {
      const name = frame.getFileName();
      if (!name || name.startsWith('node:') || name === __filename) continue;
      return name.startsWith('file:') ? url.fileURLToPath(name) : name;
    }
    return null;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
    Error.stackTraceLimit = stackTraceLimit;
  }
}
const add = (map, key, value) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(value); };
const isThenable = (v) => !!v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';

/**
 * One recorder, installed for the life of the process.
 * @param {object} profile
 * @param {symbol} profile.key - the global the injected statements reach the recorder through
 * @param {{ file: string, name: string, op: (args: any[]) => string|null, hand?: Function, madeHere?: boolean }[]} profile.entries
 * @param {string} [profile.root] - the folder whose modules are first-party (default: the plugin); a fixture names its own
 * @param {string[]} [profile.subjects] - files whose own exports are not wrapped (the read's script is the subject, not a dependency)
 * @param {boolean} [profile.restore] - put shadowed methods back when the last entry run ends (the read); otherwise shadowing is kept
 * @param {boolean} [profile.noteEntries] - record each entry function itself as executed
 * @param {Record<string, string[]>} [profile.factories] - module -> export names that make a port (host work)
 * @param {Record<string, Record<string, string[]>>} [profile.portMakers] - module -> export name of a port maker -> the adapter
 *   constructors ('module#export') it wraps: the maker's call and its own calls to those are the host's, nothing else (see above)
 * @param {string} [profile.outEnv] - environment variable naming a folder each process writes what it saw to as it exits
 * @param {boolean} [profile.keepSources] - keep the compiled text of first-party files, so coverage offsets can be mapped to lines
 */
function createRecorder(profile) {
  if (globalThis[INSTALLED]) throw new Error(`op-closure: a closure recorder (${globalThis[INSTALLED]}) is already installed in this process`);
  globalThis[INSTALLED] = profile.key.description;
  const ROOT = profile.root || PLUGIN;
  const TEST_DIRS = [path.join(ROOT, 'scripts', 'tests') + path.sep, path.join(ROOT, 'engine', 'tests') + path.sep];
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
  const abs = (key) => path.join(ROOT, ...key.split('/'));
  const keyName = profile.key.description;
  const entries = profile.entries.map((e) => ({ ...e, id: `${rel(e.file)}#${e.name}` }));
  const entriesById = new Map(entries.map((e) => [e.id, e]));
  const subjects = new Set(profile.subjects || []);
  const factories = new Map(Object.entries(profile.factories || {}).map(([k, names]) => [abs(k), new Set(names)]));
  const portMakers = new Map(Object.entries(profile.portMakers || {}).map(([k, byName]) => [abs(k), byName]));
  const restore = !!profile.restore;

  const als = new AsyncLocalStorage();
  const runs = new Map(); // op -> count of entry runs that started it
  const scoped = new Map(); // op -> count of scope() runs
  const calls = new Map(); // op -> module -> Set of export names, called as the op's own work
  const loaded = new Map(); // op -> Set of modules first loaded as the op's own work
  const injected = new Map(); // op -> module -> Set of export names, called by what the op was handed
  const handed = new Map(); // op -> Set of 'label.member' the op's own work called on what it was handed
  const host = new Map(); // op -> module -> Set of factory names called while the op ran
  const made = new Map(); // op -> module -> Set of port makers, and of the adapter constructors they wrap, called as the op's own work
  const madeInjected = new Map(); // the same, called inside work the op was handed (a host factory's call)
  const nests = new Map(); // outer op -> inner op -> count of the inner's entry runs inside the outer's own work
  const stats = new Map(); // `${op}|${entry id or 'scope'}` -> { entered, completed, failed }
  const blind = new Set(); // 'module#member': a frozen function member, whose calls cannot be seen
  const sources = new Map(); // file -> compiled text (keepSources)
  const switches = []; // listeners told, synchronously, when the innermost operation changes (coverage windows)

  const firstParty = (file) => typeof file === 'string' && file.startsWith(ROOT + path.sep) && !file.includes(`${path.sep}node_modules${path.sep}`) && !TEST_DIRS.some((d) => file.startsWith(d));
  const noteIn = (store, map, file, name) => { for (const op of store.ops) add(bucket(map, op), rel(file), name); };
  const note = (file, name) => {
    const store = als.getStore();
    if (!store) return;
    noteIn(store, store.kind === 'core' ? calls : injected, file, name);
  };
  const stat = (key) => { if (!stats.has(key)) stats.set(key, { entered: 0, completed: 0, failed: 0 }); return stats.get(key); };
  // Counts how a run ended without changing what it returns: a promise is observed through a branch of its own, which never rejects,
  // so the caller still gets the same promise and its rejection. (Observing a rejected promise marks it handled: a rejection the caller
  // never handles is no longer reported as unhandled while measured. Every driver awaits what it starts.)
  const settle = (value, counts, after) => {
    if (isThenable(value)) {
      Promise.resolve(value).then(() => { counts.completed += 1; after(); }, () => { counts.failed += 1; after(); });
      return value;
    }
    counts.completed += 1;
    after();
    return value;
  };
  const tell = (from, to) => { for (const listener of switches) listener(from, to); };

  // proxy -> target, so `this` is unwrapped before a wrapped method runs: a class instance with #private fields would refuse a Proxy.
  const targets = new WeakMap();
  const unwrap = (value) => (value && targets.has(value) ? targets.get(value) : value);
  // Every function this recorder hands out in place of another: never wrapped again, so a re-export is the same object as its source.
  const ours = new WeakSet();
  // The functions asInjected made: wrapped once. An export wrapper is not one, so a module's function handed to an operation is handed.
  const handedFns = new WeakSet();

  // --- exports of first-party modules -----------------------------------------------------------------------------------------
  const exportCache = new WeakMap();
  // A factory is named by the module the profile lists (maker-sdk.js) but may be defined elsewhere and re-exported (the vendored SDK's
  // createNodeWorkspaceStorage): with one wrapper per function, that wrapper is the defining module's, so the factory is known by the
  // function itself, registered as the listing module loads.
  const factoryOf = new WeakMap(); // underlying function -> { file, name }
  const makerOf = new WeakMap(); // underlying function -> { file, name, wraps: Set of 'module#export' }
  const registerFactories = (file, exported) => {
    if (!exported) return;
    for (const name of factories.get(file) || []) {
      const fn = unwrap(exported[name]);
      if (typeof fn === 'function') factoryOf.set(fn, { file, name });
    }
    for (const [name, wraps] of Object.entries(portMakers.get(file) || {})) {
      const fn = unwrap(exported[name]);
      if (typeof fn === 'function') makerOf.set(fn, { file, name, wraps: new Set(wraps) });
    }
  };
  // A call through an export. Inside a port maker's make window (callMaker) an adapter constructor the maker is listed as wrapping is
  // recorded as made only while the window is open (the maker has not returned) and only when the maker's own module calls it: the
  // nearest frame outside this file (callerFile) is the maker's file. The same constructor called from an accessor or callback the
  // caller handed the maker — synchronously during the make, or queued then and run later — is counted like any other export, as is
  // every other export. Either way the window closes for the callee: what the adapter or the other export calls in turn is counted.
  const callExport = (file, name, run) => {
    const store = als.getStore();
    if (!store || !store.making) { note(file, name); return run(); }
    const window = store.making;
    if (window.open && window.wraps.has(`${rel(file)}#${name}`) && callerFile() === window.file) {
      for (const op of store.ops) add(bucket(store.kind === 'core' ? made : madeInjected, op), rel(file), name);
    } else {
      noteIn(store, store.kind === 'core' ? calls : injected, file, name);
    }
    return als.run({ ops: store.ops, kind: store.kind }, run);
  };
  const wrapExport = (file, name, fn) => {
    const proxy = new Proxy(fn, {
      apply(target, self, args) {
        const factory = factoryOf.get(target);
        if (factory) return callFactory(factory.file, factory.name, () => Reflect.apply(target, unwrap(self), args));
        const maker = makerOf.get(target);
        if (maker) return callMaker(maker, () => Reflect.apply(target, unwrap(self), args));
        return callExport(file, name, () => Reflect.apply(target, unwrap(self), args));
      },
      construct(target, args, newTarget) { return callExport(file, name, () => Reflect.construct(target, args, newTarget === proxy ? target : newTarget)); },
      // A symbol member (Symbol.hasInstance, the one `instanceof` reads) is the language's, not the module's: handed out unchanged.
      get(target, prop) {
        const value = Reflect.get(target, prop);
        return typeof value === 'function' && typeof prop === 'string' && prop !== 'prototype' && !fixed(target, prop) ? memo(file, `${name}.${prop}`, value) : value;
      },
    });
    targets.set(proxy, fn);
    ours.add(proxy);
    return proxy;
  };
  // One wrapper per underlying function, whichever module hands it out first (the module that defines it: a module's own requires load,
  // and are wrapped, before it can re-export what they return). A value that is already one of ours is handed out as it is.
  const wrappers = new WeakMap();
  const memo = (file, name, fn) => {
    if (ours.has(fn)) return fn;
    if (!wrappers.has(fn)) wrappers.set(fn, wrapExport(file, name, fn));
    return wrappers.get(fn);
  };
  // A Proxy must hand back a frozen (non-configurable, non-writable) property unchanged, so such members are not counted.
  const fixed = (target, prop) => {
    const own = Object.getOwnPropertyDescriptor(target, prop);
    return !!own && own.configurable === false && own.writable === false;
  };
  const noteBlind = (file, holder) => {
    for (const prop of Object.getOwnPropertyNames(holder)) {
      if (prop === 'prototype') continue;
      const own = Object.getOwnPropertyDescriptor(holder, prop);
      if (own && 'value' in own && typeof own.value === 'function' && !ours.has(own.value) && fixed(holder, prop)) blind.add(`${rel(file)}#${prop}`);
    }
  };
  const wrapExports = (file, exported) => {
    registerFactories(file, exported);
    if (typeof exported === 'function') {
      if (!ours.has(exported)) noteBlind(file, exported);
      return memo(file, exported.name || 'default', exported);
    }
    if (!exported || typeof exported !== 'object' || exported instanceof RegExp) return exported;
    if (exportCache.has(exported)) return exportCache.get(exported);
    noteBlind(file, exported);
    const proxy = new Proxy(exported, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' && typeof prop === 'string' && !fixed(target, prop) ? memo(file, prop, value) : value;
      },
    });
    targets.set(proxy, exported);
    exportCache.set(exported, proxy);
    return proxy;
  };

  const realLoad = Module._load;
  Module._load = function loadWithClosure(request, parent, isMain) {
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* the real load reports it */ }
    const fresh = file && !Module._cache[file];
    const before = als.getStore();
    // A module first loaded inside a port maker's make window is loaded as without the window: its top level is not the maker's.
    const exported = before && before.making && fresh
      ? als.run({ ops: before.ops, kind: before.kind }, () => realLoad.apply(this, arguments))
      : realLoad.apply(this, arguments);
    if (!firstParty(file) || isMain) return exported;
    const store = als.getStore();
    if (fresh && store && store.kind === 'core') for (const op of store.ops) add(loaded, op, rel(file));
    return subjects.has(file) ? exported : wrapExports(file, exported);
  };

  // --- the entry functions --------------------------------------------------------------------------------------------------
  const byFile = new Map();
  for (const e of entries) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
  // The line the statement is added to: `'use strict';`, or the first single-line top-level require. Either ends in `;` and runs before
  // anything calls the entry; a function declaration is hoisted, so its binding already exists there.
  const INJECT_AT = [/^'use strict';\r?$/, /^const [\w${}\s,:]+ = require\('[^']+'\);\r?$/];
  const realCompile = Module.prototype._compile;
  Module.prototype._compile = function compileWithClosure(content, filename) {
    const here = byFile.get(filename);
    if (here) {
      const lines = content.split('\n');
      const entry = (e, fn) => `globalThis[Symbol.for('${keyName}')].entry('${e.id}', ${fn})`;
      const declared = here.filter((e) => !e.exported);
      if (declared.length) {
        const at = lines.slice(0, 60).findIndex((l) => INJECT_AT.some((re) => re.test(l)));
        if (at < 0) throw new Error(`op-closure: ${rel(filename)} has no 'use strict' or single-line require near its top to add the measurement to`);
        const statements = declared.map((e) => `${e.name} = ${entry(e, e.name)};`).join(' ');
        lines[at] = lines[at].replace(/;(\r?)$/, `; ${statements}$1`);
      }
      // An `exported` entry is a `const` the file takes from another module and exports (a binding over the engine), so there is no
      // declaration to rebind near the top: its export is wrapped instead, on the single-line `module.exports = { … };` itself, before
      // any requirer reads it. The file must not call the entry itself, which a binding does not.
      const exported = here.filter((e) => e.exported);
      if (exported.length) {
        const at = lines.findIndex((l) => /^module\.exports = \{[^]*\};\r?$/.test(l));
        if (at < 0) throw new Error(`op-closure: ${rel(filename)} has no single-line module.exports to add the measurement to`);
        const statements = exported.map((e) => `module.exports.${e.name} = ${entry(e, `module.exports.${e.name}`)};`).join(' ');
        lines[at] = lines[at].replace(/;(\r?)$/, `; ${statements}$1`);
      }
      content = lines.join('\n');
    }
    if (profile.keepSources && firstParty(filename)) sources.set(rel(filename), content);
    return realCompile.call(this, content, filename);
  };

  // --- what an operation is handed --------------------------------------------------------------------------------------------
  // What handed code passes back INTO the operation's callback is the host's as much as what was handed in: the download's theme
  // route runs `work(scope, sdk)` with an SDK view it made (`sdk.withTransport`), and the operation's calls through that view are
  // SDK and client work, not its own. So the objects a callback is given are shadowed as handed ones are.
  const asCore = (fn, ops) => function coreCallback(...args) {
    const seen = new WeakSet();
    args.forEach((a, i) => shadow(a, `callback(${i})`, 0, seen));
    return als.run({ ops, kind: 'core' }, () => Reflect.apply(fn, this, args));
  };
  // A Proxy rather than a new function, so what the callee sees keeps the handed function's name, length, own properties and prototype.
  const asInjected = (fn, label) => {
    if (handedFns.has(fn)) return fn;
    const enter = (args) => {
      const store = als.getStore();
      const ops = store ? store.ops : [];
      if (store && store.kind === 'core' && label) for (const op of ops) add(handed, op, label);
      return { ops, passed: args.map((a) => (typeof a === 'function' ? asCore(a, ops) : a)) };
    };
    const proxy = new Proxy(fn, {
      apply(target, self, args) {
        const { ops, passed } = enter(args);
        return als.run({ ops, kind: 'injected' }, () => Reflect.apply(target, self, passed));
      },
      // `new` on a shadowed constructor must still construct: a class called without it throws.
      construct(target, args, newTarget) {
        const { ops, passed } = enter(args);
        return als.run({ ops, kind: 'injected' }, () => Reflect.construct(target, passed, newTarget === proxy ? target : newTarget));
      },
    });
    ours.add(proxy); handedFns.add(proxy);
    return proxy;
  };
  // Objects an entry made and returned (`madeHere`: readerFor's reader): the operations' own code, so handing one to an entry (the reader
  // to verifySpec) leaves it core, while a reader a caller made elsewhere is handed and its calls are counted apart.
  const madeHere = new WeakSet();
  let active = 0;
  let undo = [];
  const kept = new WeakSet(); // shadowed for good (no restore): visited once
  // The registered symbol, not a require of sdk-families.js: this recorder loads before the hooks that count the engine's modules are in.
  const FAMILIES = Symbol.for('power-platform-skills.model-apps.sdk-families');
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) && !(v instanceof Map) && !(v instanceof Set) && !(v instanceof RegExp) && !(v instanceof Promise);
  const shadow = (obj, label, depth, seen) => {
    if (!plain(obj) || seen.has(obj) || depth > 3 || kept.has(obj) || madeHere.has(obj)) return;
    seen.add(obj);
    if (!restore) kept.add(obj);
    const names = new Set();
    for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const k of Object.getOwnPropertyNames(o)) if (k !== 'constructor' && !k.startsWith('__')) names.add(k);
    }
    for (const k of names) {
      let d;
      for (let o = obj; o && !d; o = Object.getPrototypeOf(o)) d = Object.getOwnPropertyDescriptor(o, k);
      if (!d || !('value' in d)) continue; // a getter is left alone: reading it could do work of its own
      const v = d.value;
      if (typeof v === 'function') {
        const own = Object.getOwnPropertyDescriptor(obj, k);
        if (handedFns.has(v) || (own && !own.configurable) || (!own && !Object.isExtensible(obj))) continue;
        Object.defineProperty(obj, k, { configurable: true, writable: true, enumerable: own ? own.enumerable : false, value: asInjected(v, `${label}.${k}`) });
        if (restore) undo.push(() => (own ? Object.defineProperty(obj, k, own) : delete obj[k]));
      } else {
        shadow(v, `${label}.${k}`, depth + 1, seen);
      }
    }
    const fam = Object.getOwnPropertyDescriptor(obj, FAMILIES);
    if (fam && 'value' in fam && plain(fam.value) && fam.configurable) {
      const copy = {};
      for (const [family, members] of Object.entries(fam.value)) {
        if (!plain(members)) { copy[family] = members; continue; }
        copy[family] = Object.freeze(Object.fromEntries(Object.entries(members)
          .map(([k, v]) => [k, typeof v === 'function' ? asInjected(v, `${label}.${k}`) : v])));
      }
      Object.defineProperty(obj, FAMILIES, { ...fam, value: Object.freeze(copy) });
      if (restore) undo.push(() => Object.defineProperty(obj, FAMILIES, fam));
    }
  };
  // A frozen port of plain functions in a deps bag (a theme reads port, helpers/download-theme-reads.js) cannot be shadowed
  // in place, so the bag's copy holds a frozen copy of it whose functions are handed. Nothing keys on such a port's identity: the
  // operation only calls its members (engine/features/app/app-theme.js createAppThemeRun keeps it as `run.reads`).
  const frozenPort = (v) => plain(v) && !Object.isExtensible(v) && Object.getPrototypeOf(v) === Object.prototype
    && Object.values(v).some((m) => typeof m === 'function') && Object.keys(v).every((name) => 'value' in Object.getOwnPropertyDescriptor(v, name));
  // What an entry's `hand` uses to treat its arguments as handed.
  const handing = () => {
    const seen = new WeakSet();
    return {
      object: (value, label) => { shadow(value, label, 0, seen); return value; },
      fn: (value, label) => (typeof value === 'function' ? asInjected(value, label) : value),
      // A copy of a deps bag: each function wrapped, each object shadowed in place.
      bag: (value, label) => {
        if (!value || typeof value !== 'object') return value;
        const copy = {};
        for (const [k, v] of Object.entries(value)) {
          if (typeof v === 'function') copy[k] = asInjected(v, `${label}.${k}`);
          else if (frozenPort(v)) copy[k] = Object.freeze(Object.fromEntries(Object.entries(v).map(([name, m]) => [name, typeof m === 'function' ? asInjected(m, `${label}.${k}.${name}`) : m])));
          else { shadow(v, `${label}.${k}`, 0, seen); copy[k] = v; }
        }
        return copy;
      },
    };
  };

  const callFactory = (file, name, run) => {
    const store = als.getStore();
    const ops = store ? store.ops : [];
    for (const op of ops) add(bucket(host, op), rel(file), name);
    const keep = (made) => { shadow(made, `${name}()`, 0, new WeakSet()); return made; };
    const made = als.run({ ops, kind: 'injected' }, run);
    return made && typeof made.then === 'function' ? made.then(keep) : keep(made);
  };
  // A port maker's call opens its make window: its own calls to the adapter constructors it is listed as wrapping are the host's
  // (callExport); the rest runs in the caller's store, so it is counted as it would be without the maker. What it returns is not
  // shadowed: the port's methods are not handed, so the exports they call while the operation runs are the operation's.
  // The window is an object the store holds, closed in `finally` when the maker returns: AsyncLocalStorage carries the store into
  // anything queued during the make (a microtask, a timer, a promise reaction), and that work runs after the maker is done, so it must
  // find the window closed. A maker run inside work the operation was handed (a host factory's call, `kind: 'injected'`) is recorded in
  // `madeInjected`, not `made`: op-closure-baseline.js scans the modules in `made` for constants the operation takes, and a port the
  // host made for itself is not the operation's.
  const callMaker = (maker, run) => {
    const store = als.getStore();
    if (!store) return run();
    for (const op of store.ops) add(bucket(store.kind === 'core' ? made : madeInjected, op), rel(maker.file), maker.name);
    const window = { file: maker.file, wraps: maker.wraps, open: true };
    try {
      return als.run({ ops: store.ops, kind: store.kind, making: window }, run);
    } finally {
      window.open = false;
    }
  };

  const end = () => {
    if (!restore) return;
    active -= 1;
    if (active === 0) { for (const step of undo.reverse()) step(); undo = []; }
  };
  // Runs `fn` in `store`, counting how it ended under `key` and calling `after` once it has (a promise: once it settles).
  const counted = (key, store, fn, after) => {
    const counts = stat(key);
    counts.entered += 1;
    let value;
    try { value = als.run(store, fn); } catch (error) { counts.failed += 1; after(); throw error; }
    return settle(value, counts, after);
  };
  // The entry function, in place of the module's own binding (and so of its export). A Proxy keeps its name, length and properties, and
  // being one of ours it is handed out unwrapped: a call through the export is the entry's run, counted for the entry's operation only.
  const entry = (id, fn) => {
    const spec = entriesById.get(id);
    if (!spec) throw new Error(`op-closure: no entry ${id}`);
    const proxy = new Proxy(fn, {
      apply(target, self, args) {
        const op = spec.op(args);
        if (!op) { note(spec.file, spec.name); return Reflect.apply(target, self, args); }
        const outer = als.getStore();
        const outerOp = outer && outer.kind === 'core' ? outer.ops[0] : null;
        // The innermost operation owns the call: inside another operation's own work, the entry's run is the inner operation's alone,
        // and what the outer one gives it is handed to it like anything a caller hands an operation. Inside a run of its own operation
        // (the command's body calling the build) the arguments were made by that same operation's code, and are not handed.
        const switched = !!outerOp && outerOp !== op;
        if (switched) { const inner = bucket(nests, outerOp); inner.set(op, (inner.get(op) || 0) + 1); }
        runs.set(op, (runs.get(op) || 0) + 1);
        if (restore) active += 1;
        let passed = args;
        try {
          if (spec.hand && outerOp !== op) passed = spec.hand(args, handing());
        } catch (error) { end(); throw error; }
        const store = { ops: [op], kind: 'core' };
        if (profile.noteEntries) noteIn(store, calls, spec.file, spec.name);
        if (switched) tell(outerOp, op);
        const after = () => { end(); if (switched) tell(op, outerOp); };
        const value = counted(`${op}|${id}`, store, () => Reflect.apply(target, self, passed), after);
        if (!spec.madeHere) return value;
        const keep = (made) => { if (made && typeof made === 'object') madeHere.add(made); return made; };
        return isThenable(value) ? value.then(keep) : keep(value);
      },
    });
    ours.add(proxy);
    return proxy;
  };

  // Runs `fn` as `op`'s own work: a driver wraps an engine call in it, so the engine modules the operation runs are counted for it.
  const scope = (op, fn) => {
    scoped.set(op, (scoped.get(op) || 0) + 1);
    return counted(`${op}|scope`, { ops: [op], kind: 'core' }, fn, () => {});
  };

  const opsSeen = () => [...new Set([...runs.keys(), ...scoped.keys(), ...calls.keys(), ...loaded.keys()])].sort();
  const snapshot = () => Object.fromEntries([...stats].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, { ...v }]));
  const collectedOps = () => ({
    runs: Object.fromEntries([...runs].sort()),
    scoped: Object.fromEntries([...scoped].sort()),
    nests: Object.fromEntries([...nests].sort().map(([outer, inner]) => [outer, Object.fromEntries([...inner].sort())])),
    stats: snapshot(),
    blind: [...blind].sort(),
    ops: Object.fromEntries(opsSeen().map((op) => [op, {
      calls: sortedObject(calls.get(op) || new Map()),
      loaded: [...(loaded.get(op) || [])].sort(),
      injected: sortedObject(injected.get(op) || new Map()),
      handed: [...(handed.get(op) || [])].sort(),
      host: sortedObject(host.get(op) || new Map()),
      made: sortedObject(made.get(op) || new Map()),
      madeInjected: sortedObject(madeInjected.get(op) || new Map()),
    }])),
  });
  const collected = profile.collect ? () => profile.collect(collectedOps()) : collectedOps;

  if (profile.outEnv && process.env[profile.outEnv]) {
    let n = 0;
    process.on('exit', () => {
      const seen = collected();
      const ran = typeof seen.runs === 'number' ? seen.runs : Object.keys(seen.runs).length;
      if (!ran) return;
      try {
        fs.mkdirSync(process.env[profile.outEnv], { recursive: true });
        fs.writeFileSync(path.join(process.env[profile.outEnv], `${process.pid}-${(n += 1)}.json`), JSON.stringify({ argv: process.argv.slice(1).map((a) => path.basename(a)), ...seen }));
      } catch { /* a measurement must never change how the process exits */ }
    });
  }

  // What a driver hands an engine run it scopes (the invocation's ports): a bag copy whose functions, and the functions of its frozen
  // ports, are handed — the host's half of the seam, recorded apart (`handed`, `injected`) as an entry's handed arguments are.
  const hand = (value, label) => handing().bag(value, label);

  return { entry, scope, hand, collected, stats: snapshot, onSwitch: (listener) => switches.push(listener), source: (key) => sources.get(key) };
}

// --- the operations' profile -----------------------------------------------------------------------------------------------------
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');
const DATA_STAGE = ['solution', 'data-model', 'sample-data'];
const dataPhases = (opts) => !!opts && Array.isArray(opts.phases) && opts.phases.includes('sample-data') && opts.phases.every((p) => DATA_STAGE.includes(p));
// A build is an apply or a plan, and one whose phases are the sample-data phase and at most the data stage around it is data.add or
// data.plan: the data operations are the build's sample-data phase with its preflights. A dry run can take the phase alone
// (`--only sample-data`); an apply refuses a partial range other than `--stage data` (solution, data-model, sample-data), so that is
// the apply the command line has for adding sample data today.
const buildOp = (opts) => (dataPhases(opts) ? (opts.apply ? 'data.add' : 'data.plan') : (opts && opts.apply ? 'app.build' : 'app.plan'));

const OPS_PROFILE = {
  key: OPS_KEY,
  noteEntries: true,
  keepSources: process.env.OP_CLOSURE_COVERAGE === '1',
  outEnv: 'OP_CLOSURE_OUT',
  factories: {
    'scripts/host/maker-sdk.js': ['createMakerSdk', 'createNodeWorkspaceStorage'],
    'scripts/host/sdk-http-client.js': ['createAzHttpClient'],
    'scripts/host/genpage-sdk.js': ['makeGenpageSdk'],
    'scripts/host/node-transport.js': ['nodeTransport'],
  },
  // The Node ports, made by name (export, not folder): the one shared set (ports.js), each key's own maker (ports/<key>.js), and the
  // clock and url adapter makers that a host composition also calls directly. Making one is the host making a port wherever the
  // composition runs it — the door of the Node engine (engine-node-core.js composeNodeEngine), a binding the operation loads lazily
  // (sdk-teardown.js), the writer's `portsOf` hand-in (sdk-build.js nodeWriterPorts) — and only that is excused (createRecorder,
  // `portMakers`): the maker's call, and the adapter constructor listed beside it when the maker's own module calls it before the
  // maker returns. The composition is still counted; so is every export the operation then calls through a made port, anything else
  // that runs while a maker runs (a caller's accessor or callback included, whatever it calls), and anything a maker queued that runs
  // after it returned. A maker another maker calls (a key nodePorts makes) is made, not counted. Some makers load modules when made,
  // and what they load is counted, as it was before the makers were named:
  //   - managedBindingsPort requires managed-bindings-store.js (and, the first time, its requires) and answers the store it made;
  //   - receiptsPort requires safe-fs.js and apply-snapshot-store.js for the helpers it keeps;
  //   - locksPort({ leaseHelpersNow: true }) calls state-locks.js loadLeaseHelpers, and nodePorts({ leaseHelpersNow: true }) calls
  //     ports/locks.js leaseHelpersNow, which calls it: neither is an adapter constructor, so both calls are counted;
  //   - nodePorts({ languageReads }) makes its `languages` key in the call, loading ports/languages.js the first time.
  // architecture-engine-layers.test.js keeps this table and the files of scripts/host/node/ports/ in step, and each maker pure on every
  // branch of its options; it names the modules each of the cases above may load.
  portMakers: {
    'scripts/host/node/clock.js': { createNodeClock: [] },
    'scripts/host/node/url.js': { createNodeUrl: [] },
    'scripts/host/node/ports.js': { nodePorts: [] },
    'scripts/host/node/ports/clock.js': { clockPort: ['scripts/host/node/clock.js#createNodeClock'] },
    'scripts/host/node/ports/entropy.js': { entropyPort: [] },
    'scripts/host/node/ports/files.js': { filesPort: ['scripts/host/node/state-files.js#createNodeStateFiles'] },
    'scripts/host/node/ports/hash.js': { hashPort: [] },
    'scripts/host/node/ports/hostBytes.js': { hostBytesPort: [] },
    'scripts/host/node/ports/languages.js': { languagesPort: ['scripts/host/node/languages.js#createNodeLanguages'] },
    'scripts/host/node/ports/locks.js': { locksPort: ['scripts/host/node/state-locks.js#createNodeStateLocks', 'scripts/host/node/state-locks.js#createRefusedStateLocks'] },
    'scripts/host/node/ports/managedBindings.js': { managedBindingsPort: [] },
    'scripts/host/node/ports/operations.js': { operationsPort: [] },
    'scripts/host/node/ports/receipts.js': { receiptsPort: [] },
    'scripts/host/node/ports/redact.js': { redactPort: [] },
    'scripts/host/node/ports/scratch.js': { scratchPort: ['scripts/host/node/scratch.js#createNodeScratch'] },
    'scripts/host/node/ports/url.js': { urlPort: ['scripts/host/node/url.js#createNodeUrl'] },
    'scripts/host/node/ports/utf8.js': { utf8Port: [] },
    'scripts/host/node/ports/wait.js': { waitPort: [] },
  },
  entries: [
    // The command's body: the apply and the command line's dry run (the engine's app.plan plans over host/build-plan-ports.js). It makes its own SDK and socket.
    { file: path.join(SCRIPTS, 'build-model-app.js'), name: 'runBuildCommand', op: ([command]) => buildOp(command && command.opts) },
    { file: path.join(SCRIPTS, 'build-model-app.js'), name: 'buildModelApp', op: ([, opts]) => buildOp(opts), hand: ([spec, opts, deps], h) => [spec, opts, h.bag(deps, 'deps')] },
    // The sample-data phase itself, wherever a build runs it: part of data.add, reported apart so a full build's share is visible.
    // Its home is the writer module it was cut into (engine/build/writer/sample-data.js): the facade re-exports it, and a re-export is not
    // where the build's own calls go.
    { file: path.join(PLUGIN, 'engine', 'build', 'writer', 'sample-data.js'), name: 'sampleDataPhase', op: () => 'data.add.phase' },
    { file: path.join(SCRIPTS, 'verify-model-app.js'), name: 'verifyDeployment', op: () => 'app.verify', hand: ([input, deps], h) => [input, h.bag(deps, 'deps')] },
    {
      file: path.join(SCRIPTS, 'verify-model-app.js'), name: 'readerFor', op: () => 'app.verify', madeHere: true,
      hand: ([sdk, appUnique, opts], h) => [h.object(sdk, 'sdk'), appUnique, opts && typeof opts === 'object' ? h.bag(opts, 'opts') : opts],
    },
    // The comparison reads through the reader it is given: readerFor's (made here, so core), or one its caller made (handed). The file
    // is the pass's Node binding, which exports the engine's pass (engine/verify/verify-spec.js) as it made it: `exported`.
    { file: path.join(SCRIPTS, 'host', 'verify-spec.js'), name: 'verifySpec', exported: true, op: () => 'app.verify', hand: ([spec, read, opts], h) => [spec, h.object(read, 'reader'), opts] },
    {
      file: path.join(SCRIPTS, 'teardown-model-app.js'), name: 'teardownModelApp', op: ([, opts]) => (opts && opts.apply ? 'app.teardown' : 'app.teardown.plan'),
      hand: ([spec, opts, deps], h) => [spec, opts, h.bag(deps, 'deps')],
    },
    // The teardown's apply on the engine route — what the command line runs on --apply (main() hands runEntry the process socket) —
    // measured beside the shared body (teardownModelApp above), which a caller handing its own SDK runs: the entry from the parsed
    // command line to the emitted result. A preview is handed the socket too and ignores it (its plan is app.teardown.plan).
    { file: path.join(SCRIPTS, 'teardown-model-app.js'), name: 'runEntry', op: ([host]) => (host !== null && host !== undefined && process.argv.slice(2).includes('--apply') ? 'app.teardown.engine' : null) },
  ],
};

// The operations' recorder, installed on first use. Install it before the scripts load: the entries are wrapped as they compile.
const installOps = () => globalThis[OPS_KEY] || (globalThis[OPS_KEY] = createRecorder(OPS_PROFILE));

module.exports = { createRecorder, installOps, OPS_PROFILE, PLUGIN };
