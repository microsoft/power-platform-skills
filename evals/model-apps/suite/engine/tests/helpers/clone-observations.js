'use strict';
// Everything a caller, or the value being copied, can see of engine/support/clone.js's copy, case by case over fresh hostile
// fixtures: the result (prototypes by identity, every own key in order with its descriptor flags, -0 / NaN / Infinity, which parts
// are copies of one another and which are the input itself, frozen state, bytes), or the throw (its code, message, path and
// identity); the ordered log of every Proxy trap, getter and replaced global the copy reached; how many times `unread` was told;
// how many exceptions were thrown, caught ones included (helpers/thrown-count.js); what the caller's `made` / `parsed` sets hold
// afterwards; and, where a case changes its input afterwards, the result again. support-clone-observations.test.js compares it
// with fixtures/support-clone-observations.golden.json, recorded from the copy before it was changed to allocate less: the walk
// must stay the same walk, over the cases here (support-clone-observations.test.js says where that stops). Record it again (only
// from code whose observations are known to be right) with
//   node evals/model-apps/suite/engine/tests/helpers/clone-observations.js --record
//
// The cases are made afresh for each observation (`make`), so two copies, or two versions of the module, see identical inputs.
// A V8 error's message is not recorded (it differs between Node versions); its constructor is.
const crypto = require('node:crypto');
const vm = require('node:vm');
const { thrownDuring } = require('./thrown-count.js');

const TRAPS = ['getPrototypeOf', 'setPrototypeOf', 'isExtensible', 'preventExtensions', 'getOwnPropertyDescriptor', 'defineProperty', 'has', 'get', 'set', 'deleteProperty', 'ownKeys', 'apply', 'construct'];
const KEYED = new Set(['getOwnPropertyDescriptor', 'defineProperty', 'has', 'get', 'set', 'deleteProperty']);
const realm = vm.runInNewContext('({ Object, Array, Uint8Array, make: (text) => JSON.parse(text) })');
const keyText = (key) => (typeof key === 'symbol' ? `@${key.description}` : String(key));
const short = (text) => (text.length <= 240 ? text : { length: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex').slice(0, 16) });

// Taken before any case plants anything: the observer's own reads must not reach what a case replaced.
const REFLECT = Object.fromEntries(TRAPS.map((trap) => [trap, Reflect[trap]]));
const { ownKeys } = Reflect;
const { getOwnPropertyDescriptor, defineProperty } = Object;
const mapSet = Map.prototype.set;
const DETAIL = 24;

function context() {
  // The log is a Map, not a list: a case can plant an index accessor on Array.prototype, which a list's first entry would reach.
  const entries = new Map();
  const ctx = { active: false, inside: false, unreads: 0, names: new Map(), sets: new Map(), pending: [], cleanups: [] };
  ctx.note = (entry) => {
    if (!ctx.active || ctx.inside) return;
    ctx.inside = true;
    try {
      Reflect.apply(mapSet, entries, [entries.size, typeof entry === 'function' ? entry() : entry]);
    } finally {
      ctx.inside = false;
    }
  };
  ctx.entries = () => [...entries.values()];
  ctx.named = (name, object) => { ctx.names.set(object, name); return object; };
  ctx.unread = () => { ctx.unreads += 1; ctx.note('unread'); };
  ctx.weakSet = (name) => { const set = new WeakSet(); ctx.sets.set(name, set); return set; };
  // A Proxy over `target` that logs every trap; `plan[trap](n, ...args)` answers the n-th call of that trap (from 1) instead.
  ctx.spy = (label, target, plan = {}) => {
    const counts = {};
    const handler = {};
    for (const trap of TRAPS) {
      handler[trap] = (...args) => {
        counts[trap] = (counts[trap] || 0) + 1;
        ctx.note(() => `${label}.${trap}${KEYED.has(trap) ? `(${keyText(args[1])})` : ''}`);
        return plan[trap] ? plan[trap](counts[trap], ...args) : Reflect.apply(REFLECT[trap], undefined, args);
      };
    }
    return ctx.named(label, new Proxy(target, handler));
  };
  ctx.fail = (label) => { throw ctx.named(label, new Error(label)); };
  ctx.getter = (label, value) => function get() { ctx.note(`get ${label}`); return value; };
  // Replaces `owner[key]` for the copy only: put in place just before it starts and taken out as soon as it ends, before the
  // observer reads anything or the exception counter stops.
  ctx.plant = (owner, key, descriptor) => { ctx.pending.push([owner, key, descriptor]); };
  ctx.apply = () => {
    for (const [owner, key, descriptor] of ctx.pending) {
      const before = getOwnPropertyDescriptor(owner, key);
      ctx.cleanups.push(() => (before ? defineProperty(owner, key, before) : delete owner[key]));
      defineProperty(owner, key, { configurable: true, ...descriptor });
    }
  };
  ctx.undo = () => {
    while (ctx.cleanups.length) ctx.cleanups.pop()();
  };
  // A global function replaced by one that logs each call's arguments as they are when it is called, then does what it did.
  ctx.wrap = (owner, key, label) => {
    const real = owner[key];
    ctx.plant(owner, key, { writable: true, value: function wrapped(...args) { ctx.note(() => `${label}(${args.map(shape).join(', ')})`); return Reflect.apply(real, this, args); } });
  };
  return ctx;
}

// What a logged argument looks like when the call is made: never its identity, which no observer can compare across two copies.
function shape(value) {
  if (value === null || typeof value !== 'object') return typeof value === 'symbol' ? keyText(value) : typeof value === 'function' ? 'fn' : JSON.stringify(value) ?? 'undefined';
  if (ArrayBuffer.isView(value)) return `bytes[${value.length}]`;
  try {
    const own = ownKeys(value).map((key) => {
      const d = getOwnPropertyDescriptor(value, key);
      return `${keyText(key)}:${'value' in d ? (d.value !== null && typeof d.value === 'object' ? 'obj' : String(d.value)) : 'accessor'}`;
    });
    return `${Array.isArray(value) ? 'array' : 'object'}{${own.join(',')}}`;
  } catch {
    return 'unreadable';
  }
}

function protoName(proto, ctx) {
  const known = [[null, 'null'], [Object.prototype, 'Object.prototype'], [Array.prototype, 'Array.prototype'], [Uint8Array.prototype, 'Uint8Array.prototype'],
    [Buffer.prototype, 'Buffer.prototype'], [realm.Object.prototype, 'other realm Object.prototype'], [realm.Array.prototype, 'other realm Array.prototype'],
    [realm.Uint8Array.prototype, 'other realm Uint8Array.prototype']];
  const found = known.find(([p]) => p === proto);
  return found ? found[1] : ctx.names.get(proto) || 'another prototype';
}

function primitive(value) {
  if (typeof value === 'number') return Object.is(value, -0) || !Number.isFinite(value) ? { number: Object.is(value, -0) ? '-0' : String(value) } : value;
  if (value === undefined) return { undefined: true };
  if (typeof value === 'bigint') return { bigint: String(value) };
  if (typeof value === 'symbol') return { symbol: keyText(value) };
  if (typeof value === 'function') return { function: true };
  return value;
}

// The result, structurally; an object met twice is `{ same: id }`, so an alias in the copy shows, and one that is a named input
// is said to be. A large result is summarised (`summary`) by its size and depth and a digest of its leaves, and so is any part
// nested deeper than DETAIL levels (the golden file must stay a JSON text that can be written and read back).
function describe(value, ctx, summary = false) {
  if (summary) return summarise(value, ctx);
  const ids = new Map();
  const membership = (object) => Object.fromEntries([...ctx.sets].map(([name, set]) => [name, set.has(object)]));
  const walk = (v, level = 1) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return primitive(v);
    if (level > DETAIL && typeof v === 'object') return { deeper: summarise(v, ctx) };
    if (typeof v === 'function') return { function: ctx.names.get(v) || true };
    if (ids.has(v)) return { same: ids.get(v) };
    ids.set(v, ids.size);
    const out = { id: ids.get(v), proto: protoName(Object.getPrototypeOf(v), ctx), frozen: Object.isFrozen(v), extensible: Object.isExtensible(v), ...membership(v) };
    if (ctx.names.has(v)) out.input = ctx.names.get(v);
    if (ArrayBuffer.isView(v)) return { ...out, bytes: [...v], byteOffset: v.byteOffset, bufferBytes: v.buffer.byteLength, inputBuffer: ctx.names.get(v.buffer) || false, keys: Reflect.ownKeys(v).map(keyText) };
    out.array = Array.isArray(v);
    out.keys = Reflect.ownKeys(v).map((key) => {
      const d = Object.getOwnPropertyDescriptor(v, key);
      const flags = `${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}${'value' in d ? (d.writable ? 'w' : '-') : 'a'}`;
      return [keyText(key), flags, 'value' in d ? walk(d.value, level + 1) : null];
    });
    return out;
  };
  return walk(value);
}

function summarise(value, ctx) {
  if (value === null || typeof value !== 'object') return primitive(value);
  const hash = crypto.createHash('sha256');
  // Leaves are hashed in chunks: one update per value is most of the time a five-million-value case takes.
  let chunk = '';
  const feed = (text) => {
    chunk += text;
    if (chunk.length > 65536) {
      hash.update(chunk);
      chunk = '';
    }
  };
  let nodes = 0;
  let depth = 0;
  const stack = [[value, 1]];
  while (stack.length) {
    const [v, level] = stack.pop();
    nodes += 1;
    depth = Math.max(depth, level);
    if (v === null || typeof v !== 'object') {
      feed(`${typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0) ? v : JSON.stringify(primitive(v))};`);
      continue;
    }
    feed(`${protoName(Object.getPrototypeOf(v), ctx)}:${Object.isFrozen(v)}:${Reflect.ownKeys(v).length}[`);
    for (const key of Object.keys(v)) stack.push([v[key], level + 1]);
  }
  hash.update(chunk);
  return { nodes, depth, frozen: Object.isFrozen(value), proto: protoName(Object.getPrototypeOf(value), ctx), digest: hash.digest('hex').slice(0, 16) };
}

function failure(thrown, ctx) {
  if (thrown === null || typeof thrown !== 'object') return { thrown: primitive(thrown) };
  const out = { ctor: thrown.constructor && thrown.constructor.name, input: ctx.names.get(thrown) || false };
  if (typeof thrown.code === 'string') {
    out.code = thrown.code;
    out.message = short(thrown.message);
    const at = thrown.details && thrown.details.path;
    if (at !== undefined) out.path = Array.isArray(at) ? short(JSON.stringify(at)) : at;
  } else if (out.input) {
    out.message = thrown.message;
  }
  return out;
}

// One observation: the case made afresh, the copy (or caller) run once with what the case plants in place, everything recorded.
async function observe(kase, modules) {
  const ctx = context();
  const made = kase.make(ctx, modules);
  const call = () => (kase.call ? kase.call(made, modules, ctx) : modules.clonePlain(made.value, made.options));
  const run = () => {
    ctx.apply();
    ctx.active = true;
    try {
      return { ok: true, value: call() };
    } catch (error) {
      return { ok: false, error };
    } finally {
      ctx.active = false;
      ctx.undo();
    }
  };
  let outcome;
  let thrown = null;
  if (kase.async) {
    ctx.active = true;
    try {
      outcome = { ok: true, value: await call() };
    } catch (error) {
      outcome = { ok: false, error };
    } finally {
      ctx.active = false;
    }
  } else if (kase.big) {
    outcome = run();
  } else {
    ({ value: outcome, thrown } = thrownDuring(run));
  }
  const record = outcome.ok ? { result: describe(outcome.value, ctx, kase.big) } : { error: failure(outcome.error, ctx) };
  if (outcome.ok && made.mutate) {
    made.mutate();
    record.afterMutation = describe(outcome.value, ctx, kase.big);
  }
  record.inputs = Object.fromEntries([...ctx.sets].map(([name, set]) => [name, [...ctx.names].filter(([object]) => set.has(object)).map(([, n]) => n)]));
  return { ...record, unread: ctx.unreads, thrown, log: ctx.entries() };
}

async function observeAll(modules, cases) {
  const out = {};
  for (const kase of cases) out[kase.name] = await observe(kase, modules);
  return out;
}

module.exports = { observe, observeAll, describe, realm };

if (require.main === module && process.argv.includes('--record')) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { CASES, pluginModules } = require('./clone-observation-cases.js');
  observeAll(pluginModules(), CASES).then((golden) => {
    fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'support-clone-observations.golden.json'), `${JSON.stringify(golden, null, 1)}\n`);
      }).catch((error) => {
        console.error(error);
        process.exitCode = 1;
  });
}
