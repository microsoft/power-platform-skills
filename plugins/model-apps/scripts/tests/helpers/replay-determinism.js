'use strict';
// The process-wide controls a schedule replay needs, so that two replays of one schedule are byte-identical:
//
//   - randomness: Math.random, crypto.randomUUID, crypto.randomBytes and the Web Crypto equivalents answer from seeded generators
//     (one stream each, so a new Math.random call does not shift every generated id after it);
//   - the clock: Date.now() and `new Date()` read a logical clock that starts at the moment the replay begins and moves only when the
//     replay says so (one millisecond per released completion, and to a timer's due time when the replay fires it);
//   - timers: setTimeout and setInterval (the globals and the `timers` module's) are virtual while a replay runs. Nothing fires by
//     itself; the replay fires the earliest one only when the code under test is waiting on nothing else (schedule-replay.js);
//   - the build's own file-system work through `fs.promises` (the SDK's workspace storage uses it) is carried out synchronously and
//     its promise settles on the next microtask, so local file work completes in the order it was issued. A real asynchronous file
//     operation completes on a libuv thread whenever the disk answers, which would make the order of two concurrent workers' local
//     steps differ between runs for the same answers from the environment.
//
// WHY this is installed before anything else is loaded: product modules take `randomUUID` out of node:crypto when they load
// (`const { randomUUID } = require('node:crypto')`), and the fake organization does the same, so a patch made later would not reach
// them. A test file that replays schedules requires this module FIRST. Outside a replay every patched function answers exactly as the
// original does, so the rest of the test file (and node:test itself) is unaffected.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const timers = require('node:timers');

// Process isolation. The controls are process-wide and stay installed for the life of the process, and product modules capture what
// they patch when they load, so this module is only sound when (a) it loads before any product module, and (b) the process belongs to
// one test file: node:test's default, which runs each test file in a process of its own. Running test files in one process
// (`--test-isolation=none`) would hand every other file in it these wrappers, and a product module another file loaded first would
// keep the originals. Both are refused here, when the file loads, rather than producing a replay that is silently not deterministic.
const PLUGIN = `${path.sep}plugins${path.sep}model-apps${path.sep}`;
const TESTS = `${PLUGIN}scripts${path.sep}tests${path.sep}`;
// Product code lives under scripts/ (entry points, lib/, host adapters) and engine/ (the moved modules).
const isProduct = (f) => (f.includes(`${PLUGIN}scripts${path.sep}`) || f.includes(`${PLUGIN}engine${path.sep}`)) && !f.includes(TESTS);
function assertIsolated({ cache = require.cache, execArgv = process.execArgv, nodeOptions = process.env.NODE_OPTIONS || '' } = {}) {
  // Both spellings Node accepts, on the command line and in NODE_OPTIONS: `--test-isolation=none` and `--test-isolation none` (and the
  // `--experimental-` forms).
  const args = [...execArgv, ...nodeOptions.split(/\s+/).filter(Boolean)];
  const shared = args.map((a, i) => {
    const m = /^--(?:experimental-)?test-isolation(?:=(.*))?$/.exec(a);
    if (!m) return null;
    const mode = m[1] !== undefined ? m[1] : args[i + 1];
    return mode === 'none' ? (m[1] !== undefined ? a : `${a} ${mode}`) : null;
  }).find(Boolean);
  if (shared) throw new Error(`replay-determinism: the process runs test files without isolation (${shared}); a schedule replay patches process-wide functions, so each test file that replays must run in a process of its own`);
  const loaded = Object.keys(cache).filter(isProduct);
  if (loaded.length) throw new Error(`replay-determinism: product modules were loaded before the replay controls, so they keep the functions the controls patch: ${loaded.slice(0, 3).map((f) => f.slice(f.indexOf(PLUGIN) + 1)).join(', ')}${loaded.length > 3 ? ', …' : ''}. Require the replay helpers first.`);
}
assertIsolated();

const real = {
  random: Math.random,
  randomUUID: crypto.randomUUID,
  randomBytes: crypto.randomBytes,
  webRandomUUID: globalThis.crypto && globalThis.crypto.randomUUID && globalThis.crypto.randomUUID.bind(globalThis.crypto),
  getRandomValues: globalThis.crypto && globalThis.crypto.getRandomValues && globalThis.crypto.getRandomValues.bind(globalThis.crypto),
  Date,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  fsp: { ...fs.promises },
};

let active = null;

// mulberry32: a small, well-known 32-bit generator; good enough to stand in for jitter and ids, and identical on every platform.
function generator(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bytesFrom = (next, n) => {
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.floor(next() * 256);
  return out;
};
// An RFC 4122 version-4 shaped id from the stream, so code that validates the shape accepts it.
const uuidFrom = (next) => {
  const b = bytesFrom(next, 16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

Math.random = function random() { return active ? active.random() : real.random(); };
// Every id a replay mints is remembered in order: the trace names it by when it was minted (<new3>), not by its value.
const mint = () => { const id = uuidFrom(active.uuid); active.minted.push(id); return id; };
crypto.randomUUID = function randomUUID(...args) { return active ? mint() : real.randomUUID.apply(crypto, args); };
crypto.randomBytes = function randomBytes(n, callback) {
  if (!active) return real.randomBytes.apply(crypto, arguments);
  const buf = bytesFrom(active.bytes, n);
  if (typeof callback === 'function') { process.nextTick(callback, null, buf); return undefined; }
  return buf;
};
if (globalThis.crypto) {
  if (real.webRandomUUID) globalThis.crypto.randomUUID = () => (active ? mint() : real.webRandomUUID());
  if (real.getRandomValues) {
    globalThis.crypto.getRandomValues = (array) => {
      if (!active) return real.getRandomValues(array);
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      view.set(bytesFrom(active.bytes, view.length));
      return array;
    };
  }
}

// The logical clock. `Date` stays the same prototype, so `instanceof Date` and every method still work; only a Date made without an
// argument, and Date.now(), read the replay's clock.
function FakeDate(...args) {
  if (!new.target) return new real.Date(FakeDate.now()).toString();
  return Reflect.construct(real.Date, args.length ? args : [FakeDate.now()], new.target);
}
FakeDate.prototype = real.Date.prototype;
FakeDate.now = () => (active ? active.clock : real.Date.now());
FakeDate.parse = real.Date.parse;
FakeDate.UTC = real.Date.UTC;
Object.defineProperty(FakeDate.prototype, 'constructor', { value: real.Date, writable: true, configurable: true });
globalThis.Date = FakeDate;

// Virtual timers. A handle answers what a Node Timeout does (ref/unref/hasRef/refresh/close and a numeric primitive), so code that
// unrefs a heartbeat or clears a timer by its number keeps working.
let timerSeq = 0;
class VirtualTimer {
  constructor(fn, ms, args, repeat) {
    this.id = ++timerSeq;
    this.fn = fn;
    this.ms = Math.max(1, Number(ms) || 0);
    this.args = args;
    this.repeat = repeat;
    this.due = active.clock + this.ms;
    this.cleared = false;
    this.referenced = true;
  }
  ref() { this.referenced = true; return this; }
  unref() { this.referenced = false; return this; }
  hasRef() { return this.referenced; }
  refresh() { if (active) this.due = active.clock + this.ms; return this; }
  close() { clear(this); return this; }
  [Symbol.toPrimitive]() { return this.id; }
}
function schedule(fn, ms, args, repeat) {
  const t = new VirtualTimer(fn, ms, args, repeat);
  active.timers.set(t.id, t);
  active.onActivity('timer-set', t);
  return t;
}
function clear(handle) {
  if (handle instanceof VirtualTimer) {
    handle.cleared = true;
    if (active) active.timers.delete(handle.id);
    return true;
  }
  if (active && typeof handle === 'number' && active.timers.has(handle)) {
    active.timers.get(handle).cleared = true;
    active.timers.delete(handle);
    return true;
  }
  return false;
}
const fakeSetTimeout = function setTimeout(fn, ms, ...args) { return active ? schedule(fn, ms, args, false) : real.setTimeout(fn, ms, ...args); };
const fakeSetInterval = function setInterval(fn, ms, ...args) { return active ? schedule(fn, ms, args, true) : real.setInterval(fn, ms, ...args); };
const fakeClearTimeout = function clearTimeout(handle) { if (!clear(handle)) real.clearTimeout(handle); };
const fakeClearInterval = function clearInterval(handle) { if (!clear(handle)) real.clearInterval(handle); };
for (const target of [globalThis, timers]) {
  target.setTimeout = fakeSetTimeout;
  target.setInterval = fakeSetInterval;
  target.clearTimeout = fakeClearTimeout;
  target.clearInterval = fakeClearInterval;
}

// `fs.promises`, carried out synchronously while a replay runs (see the header). Each answers what the promise API answers: the same
// value, or a rejection with the same error the synchronous call threw. `onFile` lets the replay observe the operation in program order.
const SYNC_OF = {
  readFile: (p, o) => fs.readFileSync(p, o),
  writeFile: (p, d, o) => fs.writeFileSync(p, d, o),
  appendFile: (p, d, o) => fs.appendFileSync(p, d, o),
  rename: (a, b) => fs.renameSync(a, b),
  unlink: (p) => fs.unlinkSync(p),
  mkdir: (p, o) => fs.mkdirSync(p, o),
  rmdir: (p, o) => fs.rmdirSync(p, o),
  rm: (p, o) => fs.rmSync(p, o),
  readdir: (p, o) => fs.readdirSync(p, o),
  lstat: (p, o) => fs.lstatSync(p, o),
  stat: (p, o) => fs.statSync(p, o),
  access: (p, m) => fs.accessSync(p, m),
  copyFile: (a, b, m) => fs.copyFileSync(a, b, m),
  realpath: (p, o) => fs.realpathSync(p, o),
};
for (const [name, sync] of Object.entries(SYNC_OF)) {
  if (typeof real.fsp[name] !== 'function') continue;
  fs.promises[name] = function promised(...args) {
    if (!active) return real.fsp[name].apply(fs.promises, args);
    return new Promise((resolve, reject) => {
      try { resolve(sync(...args)); } catch (e) { reject(e); }
    });
  };
}

// node:fs's callback API, counted while a replay runs, so the replay's drain knows a callback is still to come. Node lists most such
// operations among its active resources (process.getActiveResourcesInfo, which the drain also reads), but not all of them: measured
// on Node 26, the first step of fs.readFile (its open) is not listed while it is in flight, so a drain that relied on the list alone
// returned while the read was outstanding and reported a deadlock. The count is kept per replay; an operation started outside one is
// not counted. Code that took one of these functions out of node:fs before this module loaded is not counted either (the resource list
// still covers most of what it does).
const CALLBACK_FS = ['access', 'appendFile', 'chmod', 'close', 'copyFile', 'cp', 'exists', 'fdatasync', 'fstat', 'fsync', 'ftruncate', 'link',
  'lstat', 'mkdir', 'mkdtemp', 'open', 'opendir', 'read', 'readdir', 'readFile', 'readlink', 'readv', 'realpath', 'rename', 'rm', 'rmdir',
  'stat', 'statfs', 'symlink', 'truncate', 'unlink', 'utimes', 'write', 'writeFile', 'writev'];
for (const name of CALLBACK_FS) {
  const orig = fs[name];
  if (typeof orig !== 'function') continue;
  const counted = function counted(...args) {
    const callback = args[args.length - 1];
    const mine = active;
    if (!mine || typeof callback !== 'function') return orig.apply(this, args);
    let settled = false;
    const finish = () => { if (!settled) { settled = true; mine.inFlight -= 1; } };
    mine.inFlight += 1;
    args[args.length - 1] = function done(...results) {
      finish();
      if (active === mine) mine.onActivity('fs', name);
      return callback.apply(this, results);
    };
    try { return orig.apply(this, args); } catch (e) { finish(); throw e; }
  };
  // util.promisify.custom (fs.exists, fs.read …) and fs.realpath.native stay reachable through the wrapper.
  for (const key of Reflect.ownKeys(orig)) if (!['name', 'length', 'prototype'].includes(key)) counted[key] = orig[key];
  fs[name] = counted;
}

// Whether each control is still the one installed here (begin() refuses to start otherwise).
const mine = {
  random: Math.random, randomUUID: crypto.randomUUID, randomBytes: crypto.randomBytes, Date: globalThis.Date,
  setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, timersSetTimeout: timers.setTimeout, readFile: fs.promises.readFile,
};
const installed = () => ({
  'Math.random': Math.random === mine.random,
  'crypto.randomUUID': crypto.randomUUID === mine.randomUUID,
  'crypto.randomBytes': crypto.randomBytes === mine.randomBytes,
  Date: globalThis.Date === mine.Date,
  setTimeout: globalThis.setTimeout === mine.setTimeout,
  setInterval: globalThis.setInterval === mine.setInterval,
  'timers.setTimeout': timers.setTimeout === mine.timersSetTimeout,
  'fs.promises.readFile': fs.promises.readFile === mine.readFile,
});

/**
 * Turn the controls on for one replay. `seed` picks the random streams; the clock starts at the real time now (see below).
 * `onActivity(kind, detail)` is told about every timer set, so the replay's drain knows the code did something.
 * Answers the replay's handle: { clock, timers, advance(ms), pendingTimers(), fireEarliest(), inFlight(), end() }.
 *
 * The clock starts at the real time and not at a fixed date because the build compares it with the modification times the file system
 * gives its own lock files (a lease older than a few seconds is stale): a fixed date years away would turn those comparisons upside down.
 * The traces mask every time, so the starting point never reaches a recording; only the steps the replay takes do.
 */
function begin({ seed = 1, onActivity = () => {} } = {}) {
  if (active) throw new Error('replay-determinism: a replay is already running in this process');
  const replaced = Object.entries(installed()).filter(([, ok]) => !ok).map(([name]) => name);
  if (replaced.length) throw new Error(`replay-determinism: something replaced the replay controls after they were installed (${replaced.join(', ')}); the replay would not be deterministic`);
  const base = generator(seed);
  const streamSeed = () => Math.floor(base() * 4294967296);
  timerSeq = 0;
  active = {
    random: generator(streamSeed()),
    uuid: generator(streamSeed()),
    bytes: generator(streamSeed()),
    clock: real.Date.now(),
    timers: new Map(),
    inFlight: 0,
    minted: [],
    onActivity,
  };
  const handle = {
    get clock() { return active ? active.clock : null; },
    advance(ms) { if (active) active.clock += ms; },
    // How many node:fs callbacks started during this replay have not been called yet.
    inFlight() { return active ? active.inFlight : 0; },
    // The ids crypto.randomUUID (node:crypto or Web Crypto) answered during this replay, in the order it answered them.
    minted() { return active ? active.minted.slice() : []; },
    pendingTimers() { return active ? [...active.timers.values()].sort((a, b) => a.due - b.due || a.id - b.id) : []; },
    // Fire the earliest timer: move the clock to its due time, run it, and re-arm it if it repeats. Answers what fired, or null.
    fireEarliest() {
      const [t] = handle.pendingTimers();
      if (!t) return null;
      active.clock = Math.max(active.clock, t.due);
      if (t.repeat) t.due = active.clock + t.ms; else active.timers.delete(t.id);
      t.fn(...t.args);
      return { ms: t.ms, repeat: t.repeat, referenced: t.referenced };
    },
    end() {
      const left = handle.pendingTimers().map((t) => ({ ms: t.ms, repeat: t.repeat, referenced: t.referenced }));
      active = null;
      return left;
    },
  };
  return handle;
}

module.exports = { begin, real, isActive: () => !!active, assertIsolated };
