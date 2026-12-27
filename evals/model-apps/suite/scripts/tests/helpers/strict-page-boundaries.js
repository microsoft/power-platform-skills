'use strict';
// The second of the strict page observer's two `--require` files, loaded AFTER helpers/create-ordered-trace-preload.js (helpers/strict-page-boot.js
// says how the three are ordered). Its `install` runs when its own `--require` comes through, so everything here sees the process as the preload
// leaves it. It writes into the thread's observer sequence (strict-page-boot.js), never into the trace:
//   ["o","install", {...}]            the taps were taken, the trace's descriptor is known, the preload is in place: no observation without it
//   ["o","edge", <parent>, <module>]  the first time a module of the plugin tree asks for a module (a builtin, or a file of any tree) - whether or
//                                     not it was loaded already, so a module the harness loaded first is not lost (the trace writes a load once)
//   ["o","b", <site>, <what>, ...]    the page boundaries, with each value's shape (`shape` below):
//       sdk         genpage-sdk.js makeGenpageSdk, called (the backend it answers becomes the `backend` site)
//       backend     each member looked up (`get`), each call (`call`, its receiver and arguments), what it answered or threw; each function
//                   handed to it in its arguments, when it is called back (`callback`)
//       upload      page-upload-node.js backendPort and filesPort, called (their answers become the `port` and `files` sites)
//       port, files, marker, environment   the same as `backend` for the upload port, the files port, the base-marker store and the dispatcher's
//                   environment port; `record` the record's watched view of the backend (page-create-record.js watchedBackend)
//       dispatcher  page-operations-node.js runPageLine, called
//   ["o","probe", ...]                in runPageLine, the lexical `ports` it makes: its entry arguments and its four members, wrapped in place
//                                     before the engine is made, through node:inspector breakpoints found in the loaded tree's own source text
//   ["o","launch", call, ...] / ["o","launched", call, ...]   each process or worker the code asks for, as asked - before the preload changes anything - and
//                                     what the call answered at once
// STRICT_OBSERVE_MODE: full (everything), noprobe (no node:inspector session; the pilots hold its observations to `full`'s), silent (nothing
// written; strict-page-boot.js). STRICT_PERTURB: one deliberate change of the run (helpers/strict-page-perturb.js), for the controls.
const path = require('node:path');
const util = require('node:util');
const Module = require('node:module');

const RECORD_FILES = ['scripts/host/page-create-record.js', 'scripts/host/create-intent-store.js'];
const PERTURB = path.join(__dirname, 'strict-page-perturb.js');
const FAKE_SERVICE = path.join(__dirname, 'fake-genpage-server.js');
const RUN_CHILD = path.join(__dirname, 'page-upload-rerun-child.js');
let done = false;

function install(obs) {
  if (done || !obs) return;
  done = true;
  const TRACE = globalThis[Symbol.for('create-ordered-trace')];
  obs.state.installing = false;
  obs.restoreTaps();
  const fs = require('node:fs');
  const childProcess = require('node:child_process');
  const workerThreads = require('node:worker_threads');
  const { note, rawEnv, frames } = obs;
  const tokenise = TRACE ? TRACE.tokenise : (t) => t;
  const quietly = TRACE ? TRACE.quietly : (fn) => fn();
  const tree = path.resolve(rawEnv.STRICT_PLUGIN_TREE || '.');
  const perturb = rawEnv.STRICT_PERTURB ? JSON.parse(rawEnv.STRICT_PERTURB) : {};
  const mode = rawEnv.STRICT_OBSERVE_MODE || 'full';
  const fsTaps = { openSync: obs.state.handed.openSync, writeSync: obs.state.handed.writeSync };
  const plain = Object.getOwnPropertyDescriptor(fs, 'openSync');
  note('install', { traced: !!TRACE, taps: fsTaps, traceFd: obs.state.traceFd !== null, restored: !!(plain && 'value' in plain), mode, perturb: perturb.kind || '' });
  obs.perturb = perturb;
  // Filled in at the end of install: the hooks below call into it only once the product runs.
  let perturbations = {};

  // ---- shapes -------------------------------------------------------------------------------------------------------------------------
  // A value as the comparison holds it: typed primitives, objects and functions by an id given at first sight (the judge renumbers ids by
  // first occurrence in the sequence it compares, so an id says WHICH value - the same one met again, or a new one), own keys in order with
  // what kind of property each is. A getter is named, never called. The observer's own proxies and wrappers are seen through.
  const ids = new WeakMap();
  const unwrap = new WeakMap();
  let nextId = 0;
  const idOf = (v) => { if (!ids.has(v)) ids.set(v, (nextId += 1)); return ids.get(v); };
  const ctorOf = (v) => {
    const proto = Object.getPrototypeOf(v);
    if (proto === null) return 'null';
    const d = Object.getOwnPropertyDescriptor(proto, 'constructor');
    return d && typeof d.value === 'function' ? String(Object.getOwnPropertyDescriptor(d.value, 'name').value) : '?';
  };
  const keyName = (k) => (typeof k === 'symbol' ? `@@${k.description}` : k);
  const shape = (value, depth = 0) => {
    const v = unwrap.has(value) ? unwrap.get(value) : value;
    if (v === undefined) return ['u'];
    if (v === null) return ['z'];
    switch (typeof v) {
      case 'boolean': return ['b', v];
      case 'number': return ['n', String(v)];
      case 'bigint': return ['i', String(v)];
      case 'symbol': return ['y', String(v.description)];
      case 'string': return v.length > 160 ? ['S', v.length, require('node:crypto').createHash('sha256').update(tokenise(v)).digest('hex').slice(0, 16)] : ['s', tokenise(v)];
      case 'function': {
        const n = Object.getOwnPropertyDescriptor(v, 'name');
        return ['f', idOf(v), n && typeof n.value === 'string' ? n.value : '', v.length];
      }
      default: break;
    }
    if (util.types.isProxy(v)) return ['x', idOf(v)];
    if (Buffer.isBuffer(v)) return ['B', idOf(v), v.length, require('node:crypto').createHash('sha256').update(tokenise(v.toString('latin1'))).digest('hex').slice(0, 16)];
    if (util.types.isPromise(v)) return ['p', idOf(v)];
    if (Array.isArray(v)) return depth >= 2 ? ['a', idOf(v), v.length] : ['a', idOf(v), v.length, v.map((x) => shape(x, depth + 1))];
    const ctor = ctorOf(v);
    if (depth >= 2 || (ctor !== 'Object' && ctor !== 'null')) return ['o', idOf(v), ctor];
    const keys = Reflect.ownKeys(v).map((k) => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      if (!('value' in d)) return [keyName(k), d.get ? 'g' : '', d.set ? 's' : '', d.enumerable ? 1 : 0];
      return [keyName(k), 'v', shape(d.value, depth + 1), d.enumerable ? 1 : 0];
    });
    return ['o', idOf(v), ctor, keys];
  };
  obs.shape = shape;

  // ---- observed values ----------------------------------------------------------------------------------------------------------------
  const proxies = new WeakSet();
  const receiverOf = (self, proxy, target) => {
    if (self === proxy) return ['self'];
    if (self === target) return ['target'];
    if (self !== null && (typeof self === 'object' || typeof self === 'function') && Object.getPrototypeOf(self) === proxy) return ['derived', shape(self)];
    return ['other', shape(self)];
  };
  const settleNote = (site, key, out) => {
    if (util.types.isPromise(out)) {
      note('b', site, 'return', key, shape(out));
      out.then((value) => note('b', site, 'resolve', key, shape(out), shape(value)), (error) => note('b', site, 'reject', key, shape(out), shape(error && error.message)));
    } else note('b', site, 'return', key, shape(out));
    return out;
  };
  // A function handed to the backend in its arguments, called back: who called it with what, and what it answered.
  const callbacks = new WeakMap();
  const callback = (site, key, fn) => {
    if (callbacks.has(fn)) return callbacks.get(fn);
    const wrapper = function (...args) {
      if (perturb.kind === 'callback' && key === perturb.key) args = [...args, perturb.extra === undefined ? 'extra' : perturb.extra];
      note('b', site, 'callback', key, shape(fn), args.length, args.map((a) => shape(a)));
      let out;
      try { out = Reflect.apply(fn, this, args); } catch (e) { note('b', site, 'callback-throw', key, shape(e && e.message)); throw e; }
      return settleNote(site, `callback:${key}`, out);
    };
    Object.defineProperty(wrapper, 'name', { value: fn.name });
    Object.defineProperty(wrapper, 'length', { value: fn.length });
    unwrap.set(wrapper, fn);
    callbacks.set(fn, wrapper);
    return wrapper;
  };
  const withCallbacks = (site, args) => args.map((a, i) => {
    if (typeof a === 'function') return callback(site, `arg${i}`, a);
    if (!a || typeof a !== 'object' || util.types.isProxy(a) || ctorOf(a) !== 'Object') return a;
    const fns = Reflect.ownKeys(a).filter((k) => { const d = Object.getOwnPropertyDescriptor(a, k); return d && 'value' in d && typeof d.value === 'function'; });
    if (!fns.length) return a;
    const p = new Proxy(a, { get(t, k, r) { const v = Reflect.get(t, k, r === p ? t : r); return typeof v === 'function' && fns.includes(k) ? callback(site, keyName(k), v) : v; } });
    unwrap.set(p, a);
    return p;
  });
  // The perturbations of a call's arguments, at the place the product's call reaches the observer (the controls in strict-page-observation.test.js).
  const alter = (site, key, args) => {
    if (perturb.site !== site || perturb.key !== key || perturb.done) return args;
    // `at` names the argument an object change is made to (the backend port's second argument is its flags).
    const at = perturb.at || 0;
    // A call without that argument (the dispatcher asks the port once with the backend alone first) is left for the one that has it.
    if (perturb.kind !== 'arg-arity' && at >= args.length) return args;
    const first = args[at] && typeof args[at] === 'object' ? args[at] : {};
    const put = (value) => args.map((a, i) => (i === at ? value : a));
    switch (perturb.kind) {
      case 'arg-added': perturb.done = true; return put({ ...first, strictExtra: 1 });
      case 'arg-undefined': perturb.done = true; return put({ ...first, strictExtra: undefined });
      case 'arg-order': perturb.done = true; return put(Object.fromEntries(Object.entries(first).reverse()));
      // The same own properties, values and callback, in the reverse order: only the order the product handed them on differs.
      case 'arg-reverse': { perturb.done = true; const out = {}; for (const k of Reflect.ownKeys(first).reverse()) Object.defineProperty(out, k, Object.getOwnPropertyDescriptor(first, k)); return put(out); }
      case 'arg-arity': perturb.done = true; return [...args, undefined];
      case 'alias': perturb.done = true; return args.map((a, i) => {
        if (i !== perturb.at || typeof a !== 'function') return a;
        // Another function object of the same name and length: only its identity tells it from the one the product handed on.
        const other = (...x) => a(...x);
        Object.defineProperty(other, 'name', { value: a.name });
        Object.defineProperty(other, 'length', { value: a.length });
        return other;
      });
      default: return args;
    }
  };
  function observed(site, target, { callbacksOf = false } = {}) {
    if (!target || (typeof target !== 'object' && typeof target !== 'function') || proxies.has(target)) return target;
    const fnCache = new Map();
    let swapped = null;
    const proxy = new Proxy(target, {
      get(t, key, receiver) {
        let lookup = key;
        if (perturb.kind === 'swap-lookup' && perturb.site === site && !perturb.done && (key === perturb.a || key === perturb.b)) {
          // The two members looked up the other way round: the second is looked up (and kept) first, then the first; the kept one answers
          // the second's lookup when it comes, unobserved, so both are looked up once, in the swapped order.
          perturb.done = true;
          const other = key === perturb.a ? perturb.b : perturb.a;
          note('b', site, 'get', keyName(other), receiverOf(receiver, proxy, t));
          swapped = { key: other, value: Reflect.get(t, other, receiver === proxy ? t : receiver) };
        } else if (swapped && key === swapped.key) {
          const kept = swapped.value;
          swapped = null;
          return typeof kept === 'function' ? fnFor(key, kept) : kept;
        }
        note('b', site, 'get', keyName(lookup), receiverOf(receiver, proxy, t));
        if (perturb.kind === 'extra-getter' && perturb.site === site && perturb.key === key && !perturb.done) {
          perturb.done = true;
          note('b', site, 'get', keyName(perturb.extra), receiverOf(receiver, proxy, t));
          void Reflect.get(t, perturb.extra, receiver === proxy ? t : receiver);
        }
        const value = Reflect.get(t, lookup, receiver === proxy ? t : receiver);
        return typeof value === 'function' ? fnFor(key, value) : value;
      },
      ownKeys(t) { note('b', site, 'keys'); return Reflect.ownKeys(t); },
    });
    const fnFor = (key, value) => {
      if (fnCache.has(key) && fnCache.get(key).fn === value) return fnCache.get(key).wrapper;
      const wrapper = function (...given) {
        let args = alter(site, keyName(key), given);
        let self = this;
        if (perturb.kind === 'receiver' && perturb.site === site && perturb.key === key && !perturb.done) { perturb.done = true; self = undefined; }
        note('b', site, 'call', keyName(key), receiverOf(self, proxy, target), args.length, args.map((a) => shape(a)));
        if (callbacksOf) args = withCallbacks(site, args);
        let out;
        try { out = Reflect.apply(value, self === proxy ? target : self, args); } catch (e) { note('b', site, 'throw', keyName(key), shape(e && e.message)); throw e; }
        const answer = typeof hooks[`${site}.${keyName(key)}`] === 'function' ? hooks[`${site}.${keyName(key)}`](out) : out;
        return settleNote(site, keyName(key), answer);
      };
      Object.defineProperty(wrapper, 'name', { value: value.name });
      Object.defineProperty(wrapper, 'length', { value: value.length });
      unwrap.set(wrapper, value);
      fnCache.set(key, { fn: value, wrapper });
      return wrapper;
    };
    proxies.add(proxy);
    unwrap.set(proxy, target);
    return proxy;
  }
  // What a member's answer becomes before it is handed back (the files port's marker store is observed in its turn).
  const hooks = {
    'files.markerStore': (out) => observed('marker', out),
  };
  obs.observed = observed;

  // A module's export, called through the observer: its call, its arguments, its answer (the answer handed on through `then`).
  const wrapExport = (exportsObj, name, site, then) => {
    const original = exportsObj[name];
    if (typeof original !== 'function') return;
    const wrapper = function (...given) {
      const args = alter(site, name, given);
      note('b', site, 'call', name, receiverOf(this, exportsObj, exportsObj), args.length, args.map((a) => shape(a)));
      let out;
      try { out = Reflect.apply(original, this, args); } catch (e) { note('b', site, 'throw', name, shape(e && e.message)); throw e; }
      return settleNote(site, name, then ? then(out, args) : out);
    };
    Object.defineProperty(wrapper, 'name', { value: original.name });
    Object.defineProperty(wrapper, 'length', { value: original.length });
    unwrap.set(wrapper, original);
    exportsObj[name] = wrapper;
  };

  // ---- modules ------------------------------------------------------------------------------------------------------------------------
  const inTree = (file) => typeof file === 'string' && path.resolve(file).toLowerCase().startsWith(`${tree.toLowerCase()}${path.sep}`);
  const rel = (file) => path.relative(tree, file).replace(/\\/g, '/');
  const tok = (file) => tokenise(String(file)).replace(/\\/g, '/');
  const edges = new Set();
  const patched = new Set();
  const PATCH = {
    'scripts/host/genpage-sdk.js': (ex) => !(perturb.kind === 'no-sdk-capture') && wrapExport(ex, 'makeGenpageSdk', 'sdk', (out) => observed('backend', out, { callbacksOf: true })),
    'scripts/host/page-upload-node.js': (ex) => {
      wrapExport(ex, 'backendPort', 'upload', (out) => observed('port', out));
      wrapExport(ex, 'filesPort', 'upload', (out) => observed('files', out));
    },
    'scripts/host/page-operations-node.js': (ex) => { if (perturb.kind !== 'no-dispatch-capture') wrapExport(ex, 'runPageLine', 'dispatcher'); },
    'scripts/host/page-create-record.js': (ex) => wrapExport(ex, 'watchedBackend', 'record', (out, args) => (out === args[0] ? out : observed('record', out))),
  };
  obs.hooks.load = (realLoad, self, args) => {
    const [request, parent, isMain] = args;
    let file = null;
    try { file = Module.isBuiltin && Module.isBuiltin(request) ? `node:${String(request).replace(/^node:/, '')}` : Module._resolveFilename(request, parent, isMain); } catch { file = null; }
    if (file && parent && parent.filename && inTree(parent.filename)) {
      const key = `${parent.filename}>${file}`;
      if (!edges.has(key)) { edges.add(key); note('edge', tok(parent.filename), tok(file)); }
    }
    if (file && parent && parent.filename && inTree(parent.filename) && perturbations.beforeRequire) perturbations.beforeRequire(rel(parent.filename), inTree(file) ? rel(file) : file, parent);
    const out = realLoad.apply(self, args);
    // The harness child's own import of the fake service: matched exactly, outside the plugin-tree filter, and never written as an edge.
    if (file && parent && parent.filename && path.resolve(parent.filename) === RUN_CHILD && path.resolve(file) === FAKE_SERVICE && !patched.has(file)) { patched.add(file); keepWorld(out); }
    if (file && !patched.has(file) && inTree(file)) {
      patched.add(file);
      const r = rel(file);
      if (PATCH[r]) PATCH[r](out);
      if (perturbations.onLoad) perturbations.onLoad(r, out, Module._cache[file]);
    }
    if (file && parent && parent.filename && inTree(parent.filename) && perturbations.onRequire) perturbations.onRequire(rel(parent.filename), inTree(file) ? rel(file) : file, out, parent);
    return out;
  };

  // ---- launches -----------------------------------------------------------------------------------------------------------------------
  // Installed after the preload, so the code's own call reaches these first: what it asked for is written before anything is added to it.
  // An environment handed over is written as what it adds to, changes in, or removes from this process's own; the environment object itself
  // (the preload's proxy) is never enumerated here - that would be an event of the run.
  const envShape = (env) => {
    if (env === undefined) return ['inherit'];
    if (env === null || typeof env !== 'object') return ['value', shape(env)];
    if (util.types.isProxy(env)) return ['process.env'];
    const added = [];
    const changed = [];
    for (const k of Object.keys(env)) {
      if (!Object.prototype.hasOwnProperty.call(rawEnv, k)) added.push([k, tokenise(String(env[k]))]);
      else if (String(rawEnv[k]) !== String(env[k])) changed.push([k, tokenise(String(env[k]))]);
    }
    const removed = Object.keys(rawEnv).filter((k) => !Object.prototype.hasOwnProperty.call(env, k));
    return ['object', added, changed, removed];
  };
  const optionsShape = (options) => {
    if (!options || typeof options !== 'object') return shape(options);
    return Reflect.ownKeys(options).map((k) => [keyName(k), k === 'env' ? envShape(options.env) : shape(options[k], 1)]);
  };
  const SID = /S-1-\d+(?:-\d+)+/;
  // Every launch has a call id, set before the call is passed on, so the preload's own pass-through (strict-page-boot.js "beneath" and
  // "inject") and the answer are bound to the call that asked, never to the nearest launch in time:
  //   ["o","launch", call, api, file, args, options, frames]   as the code asked for it
  //   ["o","launched", call, api, "returned"|"threw", status|"started", signal, error, sid]   what the call answered at once
  //   ["o","thread", call, threadId] / ["o","ended", call, "exit"|"error"|"close", code, signal]   a worker's thread id; how a launch ended
  let launchSeq = 0;
  const omitted = obs.omitted || new Set();
  // A child process's pipes, seen through their own emit and write: what was written to it and what it printed, never a listener added
  // (a `data` listener would switch the stream to flowing mode for the product).
  const pipes = (call, child) => {
    if (!child || !child.stdin || typeof child.stdin.write !== 'function') return;
    const write = child.stdin.write;
    child.stdin.write = function (chunk, ...rest) { note('pipe', call, 'in', tokenise(String(chunk))); return write.call(this, chunk, ...rest); };
    if (child.stdout) {
      const emit = child.stdout.emit;
      child.stdout.emit = function (ev, ...args) {
        if (ev === 'data' || ev === 'end' || ev === 'close') note('pipe', call, 'out', ev, ev === 'data' ? tokenise(String(args[0])) : null);
        return emit.call(this, ev, ...args);
      };
    }
    const emit = child.emit;
    child.emit = function (ev, ...args) {
      if (ev === 'exit' || ev === 'error' || ev === 'close') note('ended', call, ev, ev === 'error' ? (args[0] && args[0].code) || 'error' : args[0] === undefined ? null : args[0], args[1] || null);
      return emit.call(this, ev, ...args);
    };
  };
  for (const api of obs.launchers) {
    const original = childProcess[api];
    childProcess[api] = function (file, args, ...rest) {
      let given = [file, args, ...rest];
      if (perturbations.onLaunch) given = perturbations.onLaunch(api, given);
      const options = given.slice(1).find((x) => x && typeof x === 'object' && !Array.isArray(x));
      launchSeq += 1;
      const call = `${obs.thread}:${launchSeq}`;
      note('launch', call, api, tok(given[0]), Array.isArray(given[1]) ? given[1].map((a) => tok(a)) : shape(given[1]), optionsShape(options), frames());
      const outer = obs.launchCall;
      obs.launchCall = call;
      let out;
      try {
        out = Reflect.apply(original, this, given);
      } catch (e) {
        note('launched', call, api, 'threw', null, null, (e && e.code) || 'error', null);
        throw e;
      } finally {
        obs.launchCall = outer;
      }
      if (/Sync$/.test(api) && out && typeof out === 'object' && !Buffer.isBuffer(out)) {
        const stdout = out.stdout === undefined || out.stdout === null ? '' : String(out.stdout);
        const sid = SID.exec(stdout);
        note('launched', call, api, 'returned', out.status === undefined ? null : out.status, out.signal || null, out.error ? out.error.code || 'error' : null, sid ? sid[0] : null);
      } else {
        note('launched', call, api, 'returned', out && typeof out.pid === 'number' ? 'started' : 'no-process', null, null, null);
        pipes(call, out);
      }
      return out;
    };
    Object.defineProperty(childProcess[api], 'name', { value: original.name });
  }
  {
    const Inner = workerThreads.Worker;
    workerThreads.Worker = class Worker extends Inner {
      constructor(file, options) {
        launchSeq += 1;
        const call = `${obs.thread}:${launchSeq}`;
        // Omitting the worker-options capture writes no options on either side: the field is then not there to compare.
        note('launch', call, 'Worker', tok(file instanceof URL ? file.pathname : file), [], omitted.has('worker-options') ? ['omitted'] : optionsShape(options), frames());
        super(file, options);
        note('launched', call, 'Worker', 'returned', 'started', null, null, null);
        // The thread id at once, before anything of the thread can be written: its boot is bound to this call by it.
        note('thread', call, this.threadId);
        const emit = this.emit;
        this.emit = function (ev, ...args) {
          if (ev === 'exit' || ev === 'error') note('ended', call, ev, ev === 'error' ? shape(args[0] && args[0].message) : args[0], null);
          return emit.call(this, ev, ...args);
        };
      }
    };
  }

  // ---- the PowerShell helper's messages (the Windows fallback; scripts/host/windows-access-helper*.js) -------------------------------------
  // Both ends of the transferred port, as each side hands a message on or takes one:
  //   ["o","port", "post", text|null]   the asking thread's request (null: the end)     ["o","port", "take", message]   what it took
  //   ["o","port", "answer", message]   the worker's answer       ["o","port", "given", keys, signalBytes, lineBytes, queued, scriptSha, envKeys]
  {
    const Channel = workerThreads.MessageChannel;
    workerThreads.MessageChannel = class MessageChannel extends Channel {
      constructor() {
        super();
        const post = this.port1.postMessage;
        this.port1.postMessage = function (message, ...rest) { note('port', 'post', message === null ? null : tokenise(String(message))); return post.call(this, message, ...rest); };
      }
    };
    const receive = workerThreads.receiveMessageOnPort;
    workerThreads.receiveMessageOnPort = function receiveMessageOnPort(port) {
      const got = receive(port);
      note('port', 'take', got === undefined ? null : shape(got.message));
      return got;
    };
    const data = workerThreads.workerData;
    if (!workerThreads.isMainThread && data && data.port && typeof data.port.postMessage === 'function') {
      const post = data.port.postMessage;
      data.port.postMessage = function (message, ...rest) { note('port', 'answer', shape(message)); return post.call(this, message, ...rest); };
      const hash = (v) => require('node:crypto').createHash('sha256').update(String(v)).digest('hex');
      note('port', 'given', Reflect.ownKeys(data).map(keyName), data.signal ? data.signal.byteLength : null, data.lineBytes, data.queued, data.script === undefined ? null : hash(data.script), data.env ? Object.keys(data.env) : null);
    }
  }

  // ---- the service the run talks to (helpers/fake-genpage-server.js, as the child makes it) --------------------------------------------
  // The world fakeWorld answers is kept, and each transport function is passed through with its own promise handed back unchanged; a
  // synchronous recorder on that promise (registered first, so it runs just before the child's own continuation, adding no turn between)
  // writes the raw answer before anything the child does with it (its digest, a kill, a lost answer):
  //   ["o","svc", "request", n, fn, url, headers, body]   ["o","svc", "answer", n, status, headers, body]   ["o","svc", "error", n, message]
  //   ["o","svc", "state", n|"start"|"exit", state]       the service's own state at dispatch, at the answer, and at exit
  // A body is {text}, {base64} or {json}, as the child's own receipt writes one; null when there is none.
  const crypto = require('node:crypto');
  const bodyOf = (b) => (b === undefined || b === null ? null : Buffer.isBuffer(b) ? { base64: b.toString('base64') } : typeof b === 'string' ? { text: tokenise(b) } : { json: tokenise(JSON.stringify(b)) });
  const digest = (b) => (b === undefined ? null : crypto.createHash('sha256').update(Buffer.isBuffer(b) ? b : String(b)).digest('hex').slice(0, 16));
  const stateOf = (world) => {
    const s = world.server.state;
    return tokenise(JSON.stringify({
      projects: [...s.projects.values()].map((p) => [p.id, p.name, p.version]),
      files: [...s.files.values()].map((x) => [x.id, x.projectId, x.filename, digest(x.content), x.version]),
      messages: [...s.messages.values()].map((m) => [m.id, m.regarding, digest(m.message), m.sender]),
      published: [...world.server.published],
      publishedPages: [...world.server.publishedPages.keys()],
      app: world.app ? { xml: world.app.state.xml, publishedXml: world.app.state.publishedXml, views: [...world.app.state.views], publishAttempts: world.app.state.publishAttempts, version: world.app.state.version } : null,
    }));
  };
  const keepWorld = (exportsObj) => {
    const fakeWorld = exportsObj.fakeWorld;
    exportsObj.fakeWorld = function (...args) {
      const world = fakeWorld.apply(this, args);
      if (omitted.has('svc-capture')) return world;
      let n = 0;
      note('svc', 'state', 'start', stateOf(world));
      for (const [name, fn] of Object.entries(world.http)) {
        if (typeof fn !== 'function') continue;
        world.http[name] = function (url, ...rest) {
          n += 1;
          const id = n;
          const bodyAt = name === 'get' || name === 'delete' ? -1 : 0;
          const options = rest[bodyAt < 0 ? 0 : 1];
          note('svc', 'request', id, name, tokenise(String(url)), tokenise(JSON.stringify((options && options.headers) || {})), bodyAt < 0 ? null : bodyOf(rest[bodyAt]));
          note('svc', 'state', id, stateOf(world));
          const out = fn.call(this, url, ...rest);
          if (out && typeof out.then === 'function') {
            out.then(
              (a) => { note('svc', 'answer', id, a && a.status, tokenise(JSON.stringify((a && a.headers) || {})), bodyOf(a && a.body)); note('svc', 'state', id, stateOf(world)); },
              (e) => { note('svc', 'error', id, tokenise(String(e && e.message))); note('svc', 'state', id, stateOf(world)); },
            );
          }
          return out;
        };
      }
      process.on('exit', () => note('svc', 'state', 'exit', stateOf(world)));
      return world;
    };
  };

  // ---- runPageLine's lexical ports, through node:inspector ----------------------------------------------------------------------------
  obs.probe = {
    entry: (op, input, env, onWarning, hands) => note('probe', 'entry', [op, input, env, onWarning, hands].map((v) => shape(v))),
    ports: (ports) => {
      note('probe', 'ports', shape(ports));
      ports.environment = observed('environment', ports.environment);
      ports.files = observed('files', ports.files);
      for (const name of ['early', 'settle']) {
        const fn = ports[name];
        ports[name] = function (...args) {
          note('b', 'ports', 'call', name, ['self'], args.length, args.map((a) => shape(a)));
          return settleNote('ports', name, Reflect.apply(fn, this, args));
        };
      }
    },
  };
  if (mode === 'full' && workerThreads.isMainThread) armProbe(obs, tree, perturb, note, quietly);

  // The controls' changes (helpers/strict-page-perturb.js), installed last and apart from every hook above, so omitting one protection of the
  // observer never removes the change it is there to catch.
  perturbations = require(PERTURB).install({ obs, perturb, tree, fs, childProcess, workerThreads });
  obs.beneath = perturbations.beneath;
  note('installed');
}

// The two places in runPageLine, found in the tree's own text (not by line number): the statement that makes `ports`, and the one that makes
// the engine over it. The breakpoints are set by the script's URL before it is loaded, and the paused handler runs synchronously on the paused
// frame, then resumes: the run goes on in the same turn. A pause the observer did not ask for is written and resumed (the judge stops on it).
function armProbe(obs, tree, perturb, note, quietly) {
  const file = path.join(tree, 'scripts', 'host', 'page-operations-node.js');
  let text;
  try { text = obs.raw.readFileSync(file, 'utf8'); } catch { note('probe', 'unreadable'); return; }
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^async function runPageLine\(/.test(l));
  const find = (pattern) => {
    if (perturb.kind === 'probe-silent') return -1;
    for (let i = start; i >= 0 && i < lines.length && i < start + 40; i += 1) if (pattern.test(lines[i])) return i;
    return -1;
  };
  const at = { entry: find(/^\s*const ports = pageOperationPorts\(/), ports: find(/^\s*envelope = await createNodeEngine\(/) };
  note('probe', 'located', start >= 0, at.entry >= 0, at.ports >= 0);
  const inspector = require('node:inspector');
  const session = new inspector.Session();
  session.connect();
  // node names a CommonJS script by its file URL (file:///D:/.../page-operations-node.js): each path segment escaped, either separator.
  const urlRegex = `^(?:file:///)?${file.split(/[\\/]/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]')}$`;
  const ids = {};
  const post = (method, params) => { let answer; let failure; session.post(method, params, (e, r) => { failure = e; answer = r; }); if (failure) throw failure; return answer; };
  post('Debugger.enable', {});
  for (const [name, line] of Object.entries(at)) {
    if (line < 0) continue;
    const column = lines[line].search(/\S/);
    const r = post('Debugger.setBreakpointByUrl', { urlRegex, lineNumber: line, columnNumber: column });
    ids[r.breakpointId] = name;
  }
  session.on('Debugger.paused', ({ params }) => {
    const name = (params.hitBreakpoints || []).map((b) => ids[b]).find(Boolean);
    try {
      if (!name) { note('probe', 'interference', params.reason); return; }
      const frame = params.callFrames[0].callFrameId;
      const expression = name === 'entry'
        ? 'globalThis[Symbol.for("strict-page-observer")].probe.entry(op, input, env, onWarning, hands)'
        : 'globalThis[Symbol.for("strict-page-observer")].probe.ports(ports)';
      const r = post('Debugger.evaluateOnCallFrame', { callFrameId: frame, expression, silent: true });
      note('probe', 'hit', name, r && r.exceptionDetails ? 'threw' : 'ok');
    } finally {
      post('Debugger.resume', {});
    }
  });
  obs.inspector = session;
}

module.exports = { install, RECORD_FILES };
