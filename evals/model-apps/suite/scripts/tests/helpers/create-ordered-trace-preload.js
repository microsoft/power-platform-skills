'use strict';
// A `node --require` preload that writes ONE ordered trace of what a command line asked of its process and its machine, so that two trees can be
// held to the same run event by event (helpers/create-ordered-comparison.js). Where helpers/cli-differential.js compares normalised summaries
// (requests, file effects, outputs), this keeps the ORDER of everything in one list: a load, a read or a draw that moved is a difference at the
// place it moved to, not a reordered entry in a list compared as a set.
//
// It is loaded FIRST (before the harness) into a process whose environment names ORDERED_TRACE, the trace file. Each event is one JSON line,
// written synchronously, so a run killed mid-request has a whole trace up to the kill:
//   [seq, thread, kind, ...facts, attribution?]
// `thread` is 0 for the main thread and the worker's threadId otherwise; `attribution` is present (the string 'record') only when the event
// was caused by a module ORDERED_TRACE_ATTRIBUTE names (see ATTRIBUTION below).
//
// EVENTS, in the order they happened:
//   load      a module loaded for the first time: `node:<name>` for a builtin, the resolved file otherwise (and the file that asked for it).
//   env       a read of process.env: `get <name>`, `has <name>`, `keys`.
//   fs        a call of node:fs (sync, callback and promise forms), the OUTERMOST only (fs.rmSync's own lstat is its work): its name, the
//             paths it was handed, an open's flags and mode, a write's byte count and SHA-256, and how a sync call ended (`ok` or the error
//             code). A descriptor call (write, read, fstat, fsync, close, ...) names the path its descriptor was opened on, and so does a
//             FileHandle method. A call Node makes from its own code (the module loader's realpath) is that code's work and is not listed.
//   clock     a read of the clock (Date.now, new Date(), Date(), performance.now, process.hrtime) and the value answered.
//   draw      a random draw (Math.random, crypto.randomUUID / randomBytes / randomFillSync / randomInt / getRandomValues, Web Crypto's
//             randomUUID / getRandomValues) and the value answered.
//   timer     a timer armed (setTimeout, setInterval, setImmediate, node:timers/promises setTimeout) and its delay.
//   spawn     a process started (spawn, spawnSync, execFile, execFileSync, exec, execSync, fork): its function, file and arguments.
//   worker    a worker thread started: its file and its threadId (whose own events carry that id).
//   process   a read of process.pid (answered with ORDERED_TRACE_PID, so what a run names by its id is the same on every run).
//   dispatch / answer   written by the harness (globalThis[TRACE].event) where its transport sees a request: before it is handed on, and
//             with what came back.
//
// DETERMINISM. Two runs of a tree must be the same, so what differs between runs is fixed at its source, never renamed afterwards:
//   * Math.random is seeded (mulberry32 of ORDERED_TRACE_SEED); randomBytes / randomFillSync / getRandomValues answer bytes derived from the
//     seed and the draw's place (block i of draw n is SHA-256 of `<seed>:bytes:<n>:<i>`); randomUUID answers an id derived the same way, made
//     a version-4 id. A process run with another seed draws other values - a rerun is a new process with new ids.
//   * The clock is virtual: it starts at ORDERED_TRACE_CLOCK (an ISO instant) and moves only when a timer fires, to the time the timer was
//     armed plus its delay, so a wait the run asked for is visible in the times it writes, and nothing else is.
//   * Asynchronous file calls are answered in the order they were made, one per turn of the event loop (see inCallOrder below): two calls
//     in flight together would otherwise be heard back in the disk's order.
// Nothing else is changed: no request, file call or process is delayed, reordered, added or refused here.
//
// MACHINE ROOTS. ORDERED_TRACE_ROOTS is a JSON list of [token, folder] pairs (the plugin tree under test, the case's own folder): each spelling
// of each folder (helpers/run-folder.js) is written as its token, with forward slashes after it. Nothing else is replaced.
//
// ATTRIBUTION. ORDERED_TRACE_ATTRIBUTE is a JSON list of path endings ('/scripts/host/create-intent-store.js', ...): an event is marked
// 'record' when a frame of its stack is in one of those files, when it loads one of them, or when the module that loads it is one of them;
// a worker started that way marks all of its thread's events. The comparison allows marked events where, and only where, its scenario says
// a record may be kept; everywhere else a marked event is a difference like any other.
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const timers = require('node:timers');
const timersPromises = require('node:timers/promises');
const { isMainThread, threadId } = require('node:worker_threads');
const workerThreads = require('node:worker_threads');
const { runFolderNormaliser } = require('./run-folder.js');

const TRACE = Symbol.for('create-ordered-trace');
const OUT = process.env.ORDERED_TRACE;

if (OUT && !globalThis[TRACE]) {
  const real = {
    openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync,
    statSync: fs.statSync, existsSync: fs.existsSync, lstatSync: fs.lstatSync, writeFileSync: fs.writeFileSync, mkdirSync: fs.mkdirSync,
    setImmediate: globalThis.setImmediate,
  };
  const fd = real.openSync(OUT, 'a');
  const thread = isMainThread ? 0 : threadId;
  const seed = String(process.env.ORDERED_TRACE_SEED || 'ordered');
  const roots = JSON.parse(process.env.ORDERED_TRACE_ROOTS || '[]').map(([token, dir]) => [token, runFolderNormaliser(dir, token)]);
  const attributed = JSON.parse(process.env.ORDERED_TRACE_ATTRIBUTE || '[]').map((ending) => ending.replace(/\\/g, '/'));
  let quiet = 0;
  let seq = 0;

  const tokenise = (text) => {
    let out = String(text);
    for (const [token, replace] of roots) out = replace(out);
    // A path under a token written with forward slashes, however the platform separates it (raw and JSON-escaped).
    return out.replace(/<[A-Z]+>(?:\\\\|\\|\/|[\w.@$ -])*/g, (p) => p.replace(/\\\\|\\/g, '/'));
  };
  const isAttributedFile = (file) => typeof file === 'string' && attributed.some((ending) => file.replace(/\\/g, '/').endsWith(ending));
  const stackAttributed = () => {
    if (!attributed.length) return false;
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 200;
    const stack = String(new Error().stack).replace(/\\/g, '/');
    Error.stackTraceLimit = limit;
    return attributed.some((ending) => stack.includes(`${ending}:`));
  };
  const emit = (kind, facts, mark) => {
    if (quiet) return;
    const line = [seq += 1, thread, kind, ...facts.map((f) => (typeof f === 'string' ? tokenise(f) : f))];
    if (mark === true) line.push('record');
    real.writeSync(fd, `${JSON.stringify(line)}\n`);
  };
  const event = (kind, facts) => emit(kind, facts, stackAttributed());
  // The harness's own reads and writes (a record read back at a dispatch, its log) are not the run's: they are made with `quietly`.
  const quietly = (fn) => { quiet += 1; try { return fn(); } finally { quiet -= 1; } };
  globalThis[TRACE] = { event, quietly, real, tokenise, realPid: process.pid };

  // ---- the process id ------------------------------------------------------------------------------------------------------------------
  // Locks, stamps and temporary names carry the process id, which differs every run: it is fixed (ORDERED_TRACE_PID) and each read of it is an
  // event. The harness signals its own process by the real id (globalThis[TRACE].realPid).
  const pid = Number(process.env.ORDERED_TRACE_PID || 4242);
  Object.defineProperty(process, 'pid', { configurable: true, enumerable: true, get() { event('process', ['pid']); return pid; } });

  // ---- determinism: seeded draws, derived bytes and ids --------------------------------------------------------------------------------
  // A draw made by attributed code takes from a stream of its own, so a record that draws does not move the values every later draw of the
  // run answers: the run around the record draws what it drew without it.
  const digest = (text) => crypto.createHash('sha256').update(text).digest();
  const draws = { run: 0, record: 0 };
  const derived = (size, mark) => {
    const stream = mark ? 'record' : 'run';
    const n = (draws[stream] += 1);
    const out = Buffer.alloc(size);
    for (let i = 0, at = 0; at < size; i += 1, at += 32) digest(`${seed}:${stream}:bytes:${n}:${i}`).copy(out, at, 0, Math.min(32, size - at));
    return out;
  };
  const uuidOf = (mark) => {
    const b = derived(16, mark);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const states = { run: digest(`${seed}:random`).readUInt32LE(0), record: digest(`${seed}:record:random`).readUInt32LE(0) };
  const mulberry32 = (stream) => {
    states[stream] = (states[stream] + 0x6d2b79f5) | 0;
    let t = states[stream];
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = function random() {
    const mark = stackAttributed();
    const value = mulberry32(mark ? 'record' : 'run');
    emit('draw', ['Math.random', value], mark);
    return value;
  };
  const randomUUID = function randomUUID() {
    const mark = stackAttributed();
    const id = uuidOf(mark);
    emit('draw', ['randomUUID', id], mark);
    return id;
  };
  crypto.randomUUID = randomUUID;
  const randomBytes = function randomBytes(size, callback) {
    const mark = stackAttributed();
    const bytes = derived(Number(size) || 0, mark);
    emit('draw', ['randomBytes', bytes.length, bytes.toString('hex')], mark);
    if (typeof callback === 'function') { process.nextTick(callback, null, bytes); return undefined; }
    return bytes;
  };
  crypto.randomBytes = randomBytes;
  crypto.pseudoRandomBytes = randomBytes;
  const fill = (kind) => function filled(view, offset, size) {
    const mark = stackAttributed();
    const target = ArrayBuffer.isView(view) ? Buffer.from(view.buffer, view.byteOffset, view.byteLength) : Buffer.from(view);
    const start = Number(offset) || 0;
    const length = size === undefined || typeof size === 'function' ? target.length - start : Number(size);
    const bytes = derived(length, mark);
    bytes.copy(target, start);
    emit('draw', [kind, length, bytes.toString('hex')], mark);
    return view;
  };
  crypto.randomFillSync = fill('randomFillSync');
  const getRandomValues = fill('getRandomValues');
  // node:crypto's getRandomValues is a fixed getter that answers Web Crypto's own, and Web Crypto's draws are methods of its prototype: they are
  // replaced there, where every way of reaching them looks them up.
  const put = (holder, key, value) => Object.defineProperty(holder, key, { value, writable: true, configurable: true, enumerable: false });
  crypto.randomInt = function randomInt(min, max, callback) {
    const mark = stackAttributed();
    const [lo, hi] = max === undefined || typeof max === 'function' ? [0, Number(min)] : [Number(min), Number(max)];
    const value = lo + (derived(6, mark).readUIntBE(0, 6) % (hi - lo));
    emit('draw', ['randomInt', lo, hi, value], mark);
    const cb = typeof max === 'function' ? max : callback;
    if (typeof cb === 'function') { process.nextTick(cb, null, value); return undefined; }
    return value;
  };
  if (crypto.webcrypto) {
    const proto = Object.getPrototypeOf(crypto.webcrypto);
    put(proto, 'getRandomValues', getRandomValues);
    put(proto, 'randomUUID', randomUUID);
  }

  // ---- the virtual clock ---------------------------------------------------------------------------------------------------------------
  const T0 = Date.parse(process.env.ORDERED_TRACE_CLOCK || '2026-01-05T10:00:00.000Z');
  let at = T0;
  const RealDate = Date;
  function OrderedDate(...args) {
    if (!new.target) { event('clock', ['Date()', at]); return new RealDate(at).toString(); }
    if (!args.length) event('clock', ['new Date', at]);
    return Reflect.construct(RealDate, args.length ? args : [at], new.target);
  }
  OrderedDate.prototype = RealDate.prototype;
  OrderedDate.now = function now() { event('clock', ['Date.now', at]); return at; };
  OrderedDate.parse = RealDate.parse;
  OrderedDate.UTC = RealDate.UTC;
  Object.setPrototypeOf(OrderedDate, RealDate);
  globalThis.Date = OrderedDate;
  const { performance } = require('node:perf_hooks');
  performance.now = function now() { event('clock', ['performance.now', at - T0]); return at - T0; };
  const hrtime = function hrtime(prev) {
    event('clock', ['hrtime', at]);
    const ns = BigInt(at - T0) * 1000000n;
    const now = [Number(ns / 1000000000n), Number(ns % 1000000000n)];
    if (!Array.isArray(prev)) return now;
    let s = now[0] - prev[0];
    let n = now[1] - prev[1];
    if (n < 0) { s -= 1; n += 1e9; }
    return [s, n];
  };
  hrtime.bigint = function bigint() { event('clock', ['hrtime.bigint', at]); return BigInt(at - T0) * 1000000n; };
  process.hrtime = hrtime;

  // ---- timers --------------------------------------------------------------------------------------------------------------------------
  const effective = (ms) => { const d = Number(ms); return Number.isFinite(d) && d >= 1 && d <= 0x7fffffff ? Math.floor(d) : 1; };
  // A timer this file arms for itself (an answer handed back in call order) is not the run's. The wrapper's own frames are left out of the
  // stack looked at, so it is the CALLER's frame that decides.
  const fromHere = (wrapper) => {
    const holder = {};
    Error.captureStackTrace(holder, wrapper);
    return (String(holder.stack).split('\n')[1] || '').includes(__filename);
  };
  const timed = (name, original, delayed) => {
    const wrapped = function (callback, ms, ...rest) {
      if (typeof callback !== 'function' || fromHere(wrapped)) return original.call(this, callback, ms, ...rest);
      event('timer', delayed ? [name, Number(ms) || 0] : [name]);
      const armedAt = at;
      return original.call(this, function fired(...args) {
        if (delayed) at = Math.max(at, armedAt + effective(ms));
        return callback.apply(this, args);
      }, ms, ...rest);
    };
    Object.defineProperty(wrapped, 'name', { value: name });
    for (const key of Reflect.ownKeys(original)) if (!['length', 'name', 'prototype'].includes(key)) Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(original, key));
    return wrapped;
  };
  for (const [name, delayed] of [['setTimeout', true], ['setInterval', true], ['setImmediate', false]]) {
    const wrapped = timed(name, globalThis[name], delayed);
    globalThis[name] = wrapped;
    timers[name] = wrapped;
  }
  const promisedTimeout = timersPromises.setTimeout;
  timersPromises.setTimeout = function setTimeout(ms, ...rest) {
    event('timer', ['promises.setTimeout', Number(ms) || 0]);
    const armedAt = at;
    return promisedTimeout(ms, ...rest).then((value) => { at = Math.max(at, armedAt + effective(ms)); return value; });
  };

  // ---- process.env ---------------------------------------------------------------------------------------------------------------------
  const env = process.env;
  process.env = new Proxy(env, {
    get(target, key, receiver) {
      if (typeof key === 'string') event('env', ['get', key]);
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      if (typeof key === 'string') event('env', ['has', key]);
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      event('env', ['keys']);
      return Reflect.ownKeys(target);
    },
  });

  // ---- module loads --------------------------------------------------------------------------------------------------------------------
  const loaded = new Set();
  const realLoad = Module._load;
  Module._load = function _load(request, parent, isMain) {
    let file;
    try {
      file = Module.isBuiltin && Module.isBuiltin(request) ? `node:${String(request).replace(/^node:/, '')}` : Module._resolveFilename(request, parent, isMain);
    } catch {
      file = null;
    }
    if (file && !loaded.has(file) && !(file in Module._cache)) {
      loaded.add(file);
      const from = parent && parent.filename ? parent.filename : '';
      emit('load', [file, from], isAttributedFile(file) || isAttributedFile(from) || stackAttributed());
    }
    return realLoad.apply(this, arguments);
  };
  for (const name of Module.builtinModules) loaded.add(`node:${name.replace(/^node:/, '')}`);

  // ---- the file system -----------------------------------------------------------------------------------------------------------------
  const fdPath = new Map();
  const FLAG_NAMES = ['O_WRONLY', 'O_RDWR', 'O_CREAT', 'O_EXCL', 'O_TRUNC', 'O_APPEND'];
  const flagsOf = (flags) => (typeof flags === 'number' ? FLAG_NAMES.filter((n) => fs.constants[n] && (flags & fs.constants[n]) === fs.constants[n]).join('|') || 'O_RDONLY' : String(flags === undefined ? 'r' : flags));
  const DESCRIPTOR = /^(f(stat|sync|datasync|truncate|chmod|chown|utimes)|read|readv|write|writev|close)(Sync)?$/;
  const asPath = (value) => (typeof value === 'string' ? value : value instanceof URL ? value.pathname : Buffer.isBuffer(value) ? value.toString('utf8') : null);
  const bytesOf = (value, encoding) => (typeof value === 'string' ? Buffer.from(value, typeof encoding === 'string' ? encoding : 'utf8') : ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : null);
  const written = (bytes) => (bytes ? [bytes.length, crypto.createHash('sha256').update(tokenise(bytes.toString('latin1'))).digest('hex').slice(0, 16)] : []);
  const fromNode = (wrapper) => {
    const holder = {};
    Error.captureStackTrace(holder, wrapper);
    const first = String(holder.stack).split('\n')[1] || '';
    return /\(node:|at node:/.test(first);
  };
  let depth = 0;
  // Asynchronous file calls that are in flight together (two atomic writes under Promise.all) finish in whatever order the disk answers, and
  // the run's next calls follow that order: two runs of one tree would then differ by the machine's timing alone. Each such call is therefore
  // answered in the order it was MADE, one answer per turn of the event loop: the work itself is not delayed or reordered (every call reaches
  // the disk when the run makes it), only the moment its caller hears back. Both trees are run this way.
  let lastDelivery = Promise.resolve();
  const inCallOrder = (promise) => {
    const previous = lastDelivery;
    const delivered = new Promise((resolve) => {
      Promise.all([previous, promise.then(() => {}, () => {})]).then(() => real.setImmediate.call(globalThis, resolve));
    });
    lastDelivery = delivered;
    return delivered.then(() => promise);
  };
  // Returns what to call when the call itself throws before it starts: its turn is given up, so later answers are not held behind it.
  const callbackInCallOrder = (args) => {
    const last = args.length - 1;
    const callback = args[last];
    let answer;
    const answered = new Promise((resolve) => { answer = resolve; });
    args[last] = function answeredCallback(...results) { answer(results); };
    inCallOrder(answered).then((results) => { if (results) process.nextTick(() => callback(...results)); });
    return () => answer(null);
  };
  const describe = (name, args) => {
    const facts = [name];
    if (DESCRIPTOR.test(name) && typeof args[0] === 'number') facts.push(`fd:${fdPath.has(args[0]) ? fdPath.get(args[0]) : '?'}`);
    else for (const a of args.slice(0, /^(rename|link|symlink|copyFile|cp)(Sync)?$/.test(name) ? 2 : 1)) { const p = asPath(a); facts.push(p === null ? typeof a : p); }
    if (/^open(Sync)?$/.test(name)) facts.push(flagsOf(args[1]), typeof args[2] === 'number' ? args[2].toString(8) : '');
    if (/^(writeFileSync|writeFile|appendFileSync|appendFile)$/.test(name)) facts.push(...written(bytesOf(args[1], args[2] && args[2].encoding ? args[2].encoding : args[2])));
    if (/^writeSync$|^write$/.test(name)) facts.push(...written(bytesOf(args[1], typeof args[1] === 'string' ? args[3] : undefined)));
    if (/^(mkdir|chmod)(Sync)?$/.test(name)) facts.push(JSON.stringify(args[1] === undefined ? null : typeof args[1] === 'number' ? args[1].toString(8) : args[1]));
    return facts;
  };
  const wrapFs = (holder, name, prefix) => {
    const original = holder[name];
    if (typeof original !== 'function' || /^[A-Z]/.test(name) || name === 'promises') return;
    const label = `${prefix}${name}`;
    const wrapped = function (...args) {
      if (quiet || depth > 0 || fromNode(wrapped)) return original.apply(this, args);
      const facts = describe(label, args);
      const mark = stackAttributed();
      depth += 1;
      let abandon = null;
      try {
        if (!prefix && !/Sync$|^(watch|watchFile|unwatchFile|create\w+Stream|mkdtemp)$/.test(name) && typeof args[args.length - 1] === 'function') abandon = callbackInCallOrder(args);
        let out = original.apply(this, args);
        if (/^openSync$/.test(name) && typeof out === 'number') fdPath.set(out, tokenise(asPath(args[0]) || '?'));
        if (/Sync$/.test(name)) emit('fs', [...facts, 'ok'].map((f) => (typeof f === 'string' ? tokenise(f) : f)), mark);
        else emit('fs', facts.map((f) => (typeof f === 'string' ? tokenise(f) : f)), mark);
        if (prefix === 'promises.' && name === 'open' && out && typeof out.then === 'function') {
          out = out.then((handle) => { wrapHandle(handle, tokenise(asPath(args[0]) || '?')); return handle; });
        }
        if (prefix === 'promises.' && name !== 'watch' && name !== 'mkdtemp' && out && typeof out.then === 'function') out = inCallOrder(out);
        return out;
      } catch (e) {
        if (abandon) abandon();
        emit('fs', [...facts, (e && e.code) || 'error'].map((f) => (typeof f === 'string' ? tokenise(f) : f)), mark);
        throw e;
      } finally {
        depth -= 1;
      }
    };
    Object.defineProperty(wrapped, 'name', { value: original.name });
    Object.defineProperty(wrapped, 'length', { value: original.length });
    for (const key of Reflect.ownKeys(original)) if (!['length', 'name', 'prototype'].includes(key)) Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(original, key));
    holder[name] = wrapped;
  };
  const handles = new WeakMap();
  const wrappedProtos = new WeakSet();
  function wrapHandle(handle, label) {
    handles.set(handle, label);
    const proto = Object.getPrototypeOf(handle);
    if (wrappedProtos.has(proto)) return;
    wrappedProtos.add(proto);
    for (const name of Object.getOwnPropertyNames(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, name);
      if (name === 'constructor' || !d || typeof d.value !== 'function') continue;
      const original = d.value;
      proto[name] = function handleMethod(...args) {
        const ours = !quiet && handles.has(this) && !fromNode(handleMethod);
        if (ours) {
          const extra = name === 'write' || name === 'writeFile' || name === 'appendFile' ? written(bytesOf(args[0])) : [];
          emit('fs', [`handle.${name}`, `fd:${handles.get(this)}`, ...extra], stackAttributed());
        }
        const out = original.apply(this, args);
        return ours && out && typeof out.then === 'function' ? inCallOrder(out) : out;
      };
    }
  }
  // mkdtemp's six characters come from libuv's own random source, out of reach of the draws above: the folder is made here instead, its
  // suffix drawn like any other value (and written as a draw), so two runs name it alike.
  const SUFFIX = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const mkdtempSync = function mkdtempSync(prefix) {
    const mark = stackAttributed();
    for (;;) {
      const suffix = [...derived(6, mark)].map((b) => SUFFIX[b % SUFFIX.length]).join('');
      emit('draw', ['mkdtemp', suffix], mark);
      const dir = `${prefix}${suffix}`;
      try {
        real.mkdirSync(dir, 0o700);
        return dir;
      } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
      }
    }
  };
  fs.mkdtempSync = mkdtempSync;
  fs.mkdtemp = function mkdtemp(prefix, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    let dir;
    try { dir = mkdtempSync(prefix); } catch (e) { process.nextTick(cb, e); return; }
    process.nextTick(cb, null, dir);
  };
  fs.promises.mkdtemp = async function mkdtemp(prefix) { return mkdtempSync(prefix); };
  for (const name of Object.keys(fs)) wrapFs(fs, name, '');
  for (const name of Object.keys(fs.promises)) wrapFs(fs.promises, name, 'promises.');
  // A descriptor closed is forgotten, so a reused number names its new path.
  const closeSync = fs.closeSync;
  fs.closeSync = function closeSync_(fdNumber, ...rest) { try { return closeSync.call(this, fdNumber, ...rest); } finally { fdPath.delete(fdNumber); } };
  Object.defineProperty(fs.closeSync, 'name', { value: 'closeSync' });

  // ---- processes and threads -----------------------------------------------------------------------------------------------------------
  // A Node process the run starts (the telemetry dispatcher, detached) is run under this preload too, as it was started (its arguments and
  // environment are recorded as given) but with its own trace `<ORDERED_TRACE>.<n>`, its own seed and the clock as it stands, so what it
  // writes is fixed like the run's own. Its real process id is listed in `<ORDERED_TRACE>.pids`, so the comparison can wait for it to end
  // before it looks at the files: a detached process outlives the run that started it. What the run hands it on stdin is an event too.
  const children = { run: 0, record: 0 };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const original = childProcess[name];
    childProcess[name] = function (file, args, ...rest) {
      const mark = stackAttributed();
      emit('spawn', [name, String(file), JSON.stringify(Array.isArray(args) ? args : [])], mark);
      const node = name === 'fork' || String(file) === process.execPath;
      if (!node || !Array.isArray(args) || quiet) return original.call(this, file, args, ...rest);
      const stream = mark ? 'record' : 'run';
      const n = (children[stream] += 1);
      const options = rest[0] && typeof rest[0] === 'object' ? rest[0] : {};
      const childEnv = {
        ...(options.env || env),
        ORDERED_TRACE: `${OUT}.${stream}-${n}`, ORDERED_TRACE_SEED: `${seed}:${stream}-${n}`, ORDERED_TRACE_CLOCK: new RealDate(at).toISOString(),
        ORDERED_TRACE_ROOTS: env.ORDERED_TRACE_ROOTS || '[]', ORDERED_TRACE_ATTRIBUTE: env.ORDERED_TRACE_ATTRIBUTE || '[]', ORDERED_TRACE_PID: String(pid),
      };
      const childArgs = name === 'fork' ? args : ['--require', __filename, ...args];
      const forkOptions = name === 'fork' ? { ...options, env: childEnv, execArgv: ['--require', __filename, ...(options.execArgv || [])] } : { ...options, env: childEnv };
      const child = original.call(this, file, childArgs, forkOptions, ...rest.slice(1));
      if (child && child.pid) quietly(() => real.writeFileSync(`${OUT}.pids`, `${child.pid}\n`, { flag: 'a' }));
      if (child && child.stdin && typeof child.stdin.write === 'function') {
        const write = child.stdin.write;
        child.stdin.write = function stdinWrite(chunk, ...more) {
          emit('stdin', [`${stream}-${n}`, ...written(bytesOf(chunk))], mark);
          return write.call(this, chunk, ...more);
        };
      }
      return child;
    };
    Object.defineProperty(childProcess[name], 'name', { value: name });
  }
  // A worker's own events carry its threadId; the comparison marks them all when the worker was started by attributed code, and names
  // the other workers by the order they were started, so a marked worker started first does not renumber the rest.
  if (isMainThread) {
    const RealWorker = workerThreads.Worker;
    workerThreads.Worker = class Worker extends RealWorker {
      constructor(file, options) {
        const mark = stackAttributed();
        super(file, options);
        emit('worker', [String(file), this.threadId], mark);
      }
    };
  }
  // How the process ended, as its last event: a trace without it (or the harness's own kill or interrupt) was cut short.
  process.on('exit', (code) => emit('exit', [code]));
}
module.exports = { TRACE };
