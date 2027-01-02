'use strict';
// The HTTP client's backoff waits in a route-parity run: what each route ASKS to wait, recorded where both routes ask it, and on
// the engine route a logical clock that lets the wait elapse without the wall-clock time.
//
// THE BOUNDARY. Both routes send through one client, engine/transport/http-client.js createHttpClient (today's through
// host/sdk-http-client.js, the engine's through engine/transport/run-transport.js clientOver), and every backoff of that client —
// a throttle's Retry-After, a 5xx, a reset connection, a deadlock victim — is one call of its host's `sleep(ms)`. Each such call is
// recorded before the wait starts, in order: `{ owner: 'http', op: 'METHOD /path', call, attempt, ms }`, `op` being the request the
// wait retries (each client call runs in its own async context, so a sibling in flight never lends it its request), `call` which
// request of that op it is in the order first sent, and `attempt` how many times it had been handed over. The whole-build loop's
// waits (build-model-app.js `sleep`, a setTimeout) are taken too, `{ owner: 'build', ms }`, told by the frame that set the timer.
//
// THE JITTER. Each wait's random part is a draw: the client's `random()` (today's Math.random, the engine's entropy.bytes(4) read
// as a 32-bit fraction), and the whole build's Math.random in backoffMs / lockWaitMs. Each is observed as it is drawn, keyed by the
// request and attempt (or the build function and its n-th draw). Given another run's draws (`supply`), a draw with the same key is
// that one, made at its source: the engine's four entropy bytes, the build's Math.random — each source's own draw still taken, so
// no other draw of the run moves. A draw no supplied one has the key of is marked `unsupplied`, one the source did not take
// `notAtSource`; both then differ from the run they were to equal.
//
// THE LOGICAL CLOCK (engine route only). The route oracle freezes Date.now (fixRun), so the engine's node clock
// (host/node/clock.js), which re-arms until `now()` passes the wait's end, would wait forever. Only a wait the client's host.sleep
// starts is made logical: the wrapped host.sleep raises a flag for the synchronous call it makes, and the node clock's sleep takes
// the flag; any other wait of that clock (a deadline, a bounded wait) is the real one. A logical wait keeps the clock's contract —
// the same argument checks (delegated), `{ kind: 'elapsed' | 'cancelled' }`, a cancel that ends it at once without advancing the
// clock — and the waits share one timeline that starts at the fixture's epoch: each elapses at its due time, earliest first, a
// turn of the event loop apart, so two waits that overlap take the longer one's time, not the sum.
//
// A CLIENT WITH ITS OWN TIMER. The command line's client (host/sdk-http-client.js) waits on a plain setTimeout, not on that clock. Its
// back-off of a second then ran against the other requests of the run: where the disk was slow enough, the retry left before an answer it
// is recorded after. With `settle` (a function that answers once the run has nothing else under way: route-oracle-recorder.js) the timer
// the client's host.sleep sets is a wait of the same timeline, and a wait elapses only when the run is settled: a back-off is longer than
// anything a run does beside it, however slow the machine is. The client's own sleep is still what runs; only its timer is taken.
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const SLEEPS = 'route-sleeps.json';
const HTTP_CLIENT = 'engine/transport/http-client.js';
const NODE_CLOCK = 'scripts/host/node/clock.js';
const NODE_ENTROPY = 'scripts/host/node/entropy.js';
const PORTS_ENTROPY = 'engine/ports/entropy.js';
const RUN_TRANSPORT = 'engine/transport/run-transport.js';
const BUILD = 'scripts/build-model-app.js';
const BUILD_DRAWS = Object.freeze(['backoffMs', 'lockWaitMs']);
const UINT32 = 0x100000000;

function timeline(epoch, settle = null) {
  let logical = epoch;
  let seq = 0;
  let pumping = false;
  const pending = [];
  const pump = () => {
    pumping = false;
    if (!pending.length) return;
    pending.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const next = pending.shift();
    logical = Math.max(logical, next.due);
    next.finish('elapsed');
    if (pending.length) schedule();
  };
  const schedule = () => { if (!pumping) { pumping = true; if (settle) settle().then(pump); else setImmediate(pump); } };
  return {
    now: () => logical,
    wait(ms, cancel) {
      return new Promise((resolve) => {
        const entry = { due: logical + ms, seq: seq++, done: false, unsubscribe: null };
        entry.finish = (kind) => {
          if (entry.done) return;
          entry.done = true;
          const at = pending.indexOf(entry);
          if (at >= 0) pending.splice(at, 1);
          if (entry.unsubscribe) entry.unsubscribe();
          resolve({ kind });
        };
        pending.push(entry);
        entry.unsubscribe = cancel.subscribe(() => entry.finish('cancelled'));
        if (entry.done && entry.unsubscribe) entry.unsubscribe();
        schedule();
      });
    },
  };
}

// Runs `call` with the timers it sets itself taken by `time`: what a plain `new Promise((resolve) => setTimeout(resolve, ms))` sets.
const NEVER = Object.freeze({ isCancelled: () => false, subscribe: () => () => {} });
function onTimeline(time, call) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => { time.wait(ms, NEVER).then(() => fn(...args)); return { ref() { return this; }, unref() { return this; } }; };
  try { return call(); } finally { globalThis.setTimeout = real; }
}

const requestOf = (opts) => {
  const o = opts || {};
  let target = String(o.url || o.path || '');
  try { target = new URL(target).pathname; } catch { target = target.split('?')[0]; }
  return `${String(o.method || 'GET').toUpperCase()} ${target}`;
};

// The frame that called `fn` (the wrapper itself excluded), as V8 prints it: `    at name (file:line:col)` or `    at file:line:col`.
function callerOf(fn) {
  const limit = Error.stackTraceLimit;
  const holder = {};
  try { Error.stackTraceLimit = 1; Error.captureStackTrace(holder, fn); } finally { Error.stackTraceLimit = limit; }
  const line = String(holder.stack || '').split('\n')[1] || '';
  const named = /at (?:async )?(\S+) \((.*):\d+:\d+\)\s*$/.exec(line);
  if (named) return { file: named[2], name: named[1].split('.').pop() };
  const bare = /at (?:async )?(.*):\d+:\d+\s*$/.exec(line);
  return { file: bare ? bare[1] : '', name: '' };
}

// A draw's key: what made it, and for which request or build attempt. A supplied draw is looked up by exactly this key.
const keyOfDraw = (d) => (d.owner === 'http' ? `http ${d.op}#${d.call}#${d.attempt}#${d.k}` : `build ${d.fn}#${d.n}`);
const bytesOf = (u32) => Uint8Array.of((u32 >>> 24) & 255, (u32 >>> 16) & 255, (u32 >>> 8) & 255, u32 & 255);

/**
 * Installs the observer (and, with `logical`, the engine's logical clock) in this process, before the entry loads, and writes
 * `<work>/route-sleeps.json` at exit (no `workDir`: none): `{ logical, elapsed, sleeps: [...] }`, `elapsed` being how far the logical clock
 * moved (null without it). `epoch` is the fixture's fixed time.
 *
 * With `globals` (a run's globalThis) the whole build's draws and waits are taken as well, and with `evidence` (the recorder's sidecar
 * writer) every draw and wait is also written to the sidecar as it happens, so a run a signal cut still has them. `supply` (the draws
 * another run wrote, as its sidecar has them) makes each draw of this run with the same key the supplied one, at its source.
 */
function installRouteClock({ Module, pluginDir, workDir, logical = false, epoch, settle = null, globals = null, evidence = null, supply = null }) {
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const httpClient = fold(path.join(pluginDir, ...HTTP_CLIENT.split('/')));
  const nodeClock = fold(path.join(pluginDir, ...NODE_CLOCK.split('/')));
  const nodeEntropy = fold(path.join(pluginDir, ...NODE_ENTROPY.split('/')));
  const portsEntropy = fold(path.join(pluginDir, ...PORTS_ENTROPY.split('/')));
  const runTransport = fold(path.join(pluginDir, ...RUN_TRANSPORT.split('/')));
  const buildFile = fold(path.join(pluginDir, ...BUILD.split('/')));
  const sleeps = [];
  const draws = [];
  const time = logical ? timeline(epoch, settle) : null;
  const emit = (line) => { if (evidence) evidence(line); };
  const supplied = supply ? new Map(supply.filter((d) => d && d.ev === 'draw').map((d) => [keyOfDraw(d), d])) : null;
  let flagged = false;
  // The four bytes the next entropy.bytes(4) of the engine's jitter source answers with (set only around one host.random call).
  let pendingBytes = null;
  const wrapped = new Set();
  // Each call of a client runs in its own context, so a wait or a draw is the one of the request it retries even while sibling
  // requests of the same client are in flight; `call` numbers the requests of one METHOD /path in the order they were first sent.
  const calls = new Map();
  const als = new AsyncLocalStorage();
  const loose = { op: null, call: null, attempt: 0, k: 0 }; // a host used outside any client call (the fakes of the unit tests)
  const current = () => als.getStore() || loose;
  const sent = (ctx, opts) => {
    const op = requestOf(opts);
    if (ctx.op !== op) { ctx.op = op; ctx.call = (calls.get(op) || 0) + 1; calls.set(op, ctx.call); ctx.attempt = 0; }
    ctx.attempt += 1;
    ctx.k = 0;
  };
  const record = (line) => { emit(line); return line; };
  const load = Module._load;
  Module._load = function loadWithRouteClock(request, parent, isMain) {
    const exported = load.apply(this, arguments);
    if (!exported || typeof exported !== 'object') return exported;
    let resolved;
    try { resolved = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
    if (wrapped.has(resolved)) return exported;
    if (resolved === httpClient && typeof exported.createHttpClient === 'function') {
      wrapped.add(resolved);
      const create = exported.createHttpClient;
      exported.createHttpClient = function createObservedHttpClient(orgUrl, deps, ...rest) {
        if (!deps || typeof deps !== 'object' || typeof deps.sleep !== 'function' || typeof deps.request !== 'function') return Reflect.apply(create, this, [orgUrl, deps, ...rest]);
        const host = Object.assign(Object.create(Object.getPrototypeOf(deps)), deps, {
          request(opts, ...more) {
            sent(current(), opts);
            return Reflect.apply(deps.request, this, [opts, ...more]);
          },
          sleep(ms, ...more) {
            const ctx = current();
            const key = { owner: 'http', op: ctx.op, call: ctx.call, attempt: ctx.attempt };
            sleeps.push({ ...key, ms });
            record({ ev: 'sleep', ...key, ms });
            flagged = Boolean(time);
            let waited;
            const wait = () => Reflect.apply(deps.sleep, this, [ms, ...more]);
            try { waited = time && settle ? onTimeline(time, wait) : wait(); } finally { flagged = false; }
            // Observed beside the client's own await, never in its way: the client continues on the promise it was handed.
            if (waited && typeof waited.then === 'function') waited.then((v) => emit({ ev: 'slept', ...key, kind: (v && v.kind) || null }), () => emit({ ev: 'slept', ...key, kind: 'threw' }));
            return waited;
          },
        });
        if (typeof deps.random === 'function') {
          host.random = function observedRandom(...more) {
            const ctx = current();
            ctx.k += 1;
            const key = { owner: 'http', op: ctx.op, call: ctx.call, attempt: ctx.attempt, k: ctx.k };
            const given = supplied ? supplied.get(keyOfDraw(key)) : undefined;
            pendingBytes = given ? bytesOf(given.u32) : null;
            let r;
            let atSource = true;
            try { r = Reflect.apply(deps.random, this, more); } finally { atSource = pendingBytes === null; pendingBytes = null; }
            const line = { ev: 'draw', ...key, u32: Math.floor(r * UINT32) };
            if (supplied && !given) line.unsupplied = true;
            else if (given && !atSource) line.notAtSource = true;
            draws.push(record(line));
            return r;
          };
        }
        const client = Reflect.apply(create, this, [orgUrl, host, ...rest]);
        if (!client || typeof client !== 'object' || client === host) return client;
        const scoped = Object.create(Object.getPrototypeOf(client));
        for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(client))) {
          if (typeof d.value === 'function') {
            const fn = d.value;
            d.value = function scopedCall(...args) { return als.run({ op: null, call: null, attempt: 0, k: 0 }, () => Reflect.apply(fn, this, args)); };
          }
          Object.defineProperty(scoped, name, d);
        }
        return Object.isFrozen(client) ? Object.freeze(scoped) : scoped;
      };
    } else if (time && resolved === nodeClock && typeof exported.createNodeClock === 'function') {
      wrapped.add(resolved);
      const createClock = exported.createNodeClock;
      exported.createNodeClock = function createLogicalNodeClock(...args) {
        const clock = Reflect.apply(createClock, this, args);
        const sleep = (ms, options) => {
          const take = flagged;
          flagged = false;
          const cancel = options && options.cancel;
          const valid = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && cancel && typeof cancel.isCancelled === 'function' && typeof cancel.subscribe === 'function';
          if (!take || !valid) return clock.sleep(ms, options);
          if (cancel.isCancelled()) return Promise.resolve({ kind: 'cancelled' });
          return time.wait(ms, cancel);
        };
        return Object.freeze({ ...clock, sleep });
      };
    } else if (time && evidence && resolved === portsEntropy && typeof exported.uuidV4FromBytes === 'function') {
      wrapped.add(resolved);
      const mint = exported.uuidV4FromBytes;
      // THE DISPATCH-TOKEN MINT (engine route only). A workflow effect's dispatch token is drawn by run-transport.js `newToken`
      // (uuidV4FromBytes(entropy.bytes(16))), where today's route draws crypto.randomUUID, the recording's dec0de00-… counter. Each
      // value that call answers is witnessed, `{ ev: 'mint', role: 'dispatchToken', value }`, so the comparator renames exactly the
      // values the engine minted for that role and never a token another call formed or the inputs carried.
      // Run-transport takes the function by destructuring as it loads, so it is replaced here, before that load reads it; the value
      // and the draw under it are the function's own.
      exported.uuidV4FromBytes = function witnessedUuidV4FromBytes(...args) {
        const value = Reflect.apply(mint, this, args);
        const by = callerOf(witnessedUuidV4FromBytes);
        if (fold(by.file) === runTransport && by.name === 'newToken') emit({ ev: 'mint', role: 'dispatchToken', value });
        return value;
      };
    } else if (supplied && resolved === nodeEntropy && typeof exported.createNodeEntropy === 'function') {
      wrapped.add(resolved);
      const createEntropy = exported.createNodeEntropy;
      // The jitter source itself: the engine reads its backoff's number from entropy.bytes(4) (run-transport.js `random`). Its own
      // draw is still taken, so every other draw of the stream (ids, tokens) stays where it was; only those four bytes are replaced.
      exported.createNodeEntropy = function createSuppliedEntropy(...args) {
        const entropy = Reflect.apply(createEntropy, this, args);
        return Object.freeze({
          ...entropy,
          bytes(n) {
            const own = entropy.bytes(n);
            if (n !== 4 || pendingBytes === null) return own;
            const given = pendingBytes;
            pendingBytes = null;
            return new Uint8Array(given);
          },
        });
      };
    }
    return exported;
  };
  if (globals) {
    // The whole build's waits (build-model-app.js): its jitter is Math.random drawn by backoffMs or lockWaitMs, and its wait the
    // setTimeout of its `sleep` (build-model-app.js `deps.sleep || …setTimeout`), each told by the frame that called it.
    const counts = new Map();
    const random = globals.Math.random;
    globals.Math.random = function parityRandom() {
      const own = Reflect.apply(random, this, []);
      const by = callerOf(parityRandom);
      if (fold(by.file) !== buildFile || !BUILD_DRAWS.includes(by.name)) return own;
      counts.set(by.name, (counts.get(by.name) || 0) + 1);
      const key = { owner: 'build', fn: by.name, n: counts.get(by.name) };
      const given = supplied ? supplied.get(keyOfDraw(key)) : undefined;
      const line = { ev: 'draw', ...key, value: given ? given.value : own };
      if (supplied && !given) line.unsupplied = true;
      draws.push(record(line));
      return line.value;
    };
    const setTimer = globals.setTimeout;
    const timer = function paritySetTimeout(fn, ms, ...rest) {
      if (fold(callerOf(paritySetTimeout).file) === buildFile) {
        sleeps.push({ owner: 'build', ms });
        record({ ev: 'sleep', owner: 'build', ms });
      }
      return Reflect.apply(setTimer, this, [fn, ms, ...rest]);
    };
    for (const k of Reflect.ownKeys(setTimer)) if (!(k in timer) || typeof k === 'symbol') { try { Object.defineProperty(timer, k, Object.getOwnPropertyDescriptor(setTimer, k)); } catch { /* not copied */ } }
    globals.setTimeout = timer;
  }
  const elapsed = () => (time ? time.now() - epoch : null);
  if (workDir) process.on('exit', () => fs.writeFileSync(path.join(workDir, SLEEPS), JSON.stringify({ logical: Boolean(time), elapsed: elapsed(), sleeps })));
  return { sleeps, draws, elapsed };
}
const sleepsOf = (workDir) => {
  const file = path.join(workDir, SLEEPS);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};

module.exports = { SLEEPS, installRouteClock, sleepsOf, timeline, keyOfDraw };
