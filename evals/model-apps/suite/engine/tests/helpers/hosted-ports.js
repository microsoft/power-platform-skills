'use strict';
// In-memory ports a WRITE needs, written so they load in a hosted realm (helpers/hosted-realm.js: the hosting worker's globals and
// nothing of Node's): they require only engine
// modules by relative path and use no Node global — no Buffer, no TextEncoder, no setImmediate, no Date.now, no Math.random.
// A hosted proof builds them INSIDE that realm, so the engine and its ports share one realm and nothing in the proof
// leans on Node to work.
//
// helpers/memory-host.js is the strict reference host for every port (event log, misuse log, every injection the conformance
// suite knows); it is Node-realm (node:crypto, Buffer, setImmediate) and stays that way. These are the lean bare-loadable
// equivalents, held to the same conformance modules (engine/tests/hosted-ports-conformance.test.js) for what they offer:
//   createHostedClock     the clock port, driven by hand: advance(ms) fires every timer due, in order, flushing between them;
//   createHostedEntropy   the entropy port from a seeded counter generator (deterministic ids, as the recordings' f0e0… ids are);
//   createHostedRecords   a 'cas' records port: compare-and-swap versions that never repeat, leases by LEASE_TABLE over in-memory
//                         lock names, planted holders (including a TERM that expires on the clock), and namespaced views for the
//                         run's holds and dispatch evidence;
//   createHostedCompiler  a stub compiler port that never compiles: a write proof that reaches it has gone too far.
// Workspace storage is engine/transport/memory-storage-port.js, already bare-loadable. There is no scope port: a run's scope rides
// its requests (engine/context/request-scope.js), see engine/tests/hosted-run-scope.test.js.

const { uuidV4FromBytes } = require('../../../../../../plugins/model-apps/engine/ports/entropy.js');
const { PINNED_COMPILER } = require('../../../../../../plugins/model-apps/engine/ports/compiler.js');
const { readableBytes } = require('../../../../../../plugins/model-apps/engine/ports/shape.js');
const {
  LEASE_FAMILIES, LEASE_TABLE, lockNames, leaseNameProblem, recordRule, takeLeaseOptions, exclusiveCreateProblem,
} = require('../../../../../../plugins/model-apps/engine/ports/records.js');

// ---- clock ---------------------------------------------------------------------------------------------------------------
// A microtask flush that needs no host timer: enough turns of the job queue for a chain of awaits to settle. A Node-realm
// test may pass its own (one setImmediate turn) to `advance`; inside a bare host this is all there is.
async function microtaskFlush(turns = 64) {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

/**
 * @param {{ start?: number, flush?: () => Promise<void> }} [options]
 */
function createHostedClock({ start = 1_700_000_000_000, flush = microtaskFlush } = {}) {
  let now = start;
  let nextId = 1;
  const timers = new Map(); // id → { at, fn }
  const setTimeout = (fn, ms) => {
    if (typeof fn !== 'function') throw new TypeError('hosted clock: setTimeout needs a function');
    const id = nextId;
    nextId += 1;
    timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, id });
    return id;
  };
  const clearTimeout = (id) => { timers.delete(id); };
  // Every timer due by the target fires, earliest first (ties in arming order), with the clock set to ITS time, and the job
  // queue flushed after each — so work a timer starts can arm the next timer before time moves on, as on a real clock.
  async function advance(ms) {
    // Time never runs backwards: a negative or non-finite step would move `now` behind timers already armed.
    if (!(typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) throw new TypeError('hosted clock: advance(ms) needs a finite number of milliseconds, 0 or more');
    const target = now + ms;
    await flush();
    for (;;) {
      let due = null;
      for (const timer of timers.values()) if (timer.at <= target && (due === null || timer.at < due.at)) due = timer;
      if (due === null) break;
      timers.delete(due.id);
      now = Math.max(now, due.at);
      due.fn();
      await flush();
    }
    now = target;
    await flush();
  }
  const port = Object.freeze({
    now: () => now,
    sleep(ms, { cancel } = {}) {
      if (cancel && cancel.isCancelled()) return Promise.resolve({ kind: 'cancelled' });
      return new Promise((resolve) => {
        let unsubscribe = null;
        const id = setTimeout(() => { if (unsubscribe) unsubscribe(); resolve({ kind: 'elapsed' }); }, ms);
        if (cancel) unsubscribe = cancel.subscribe(() => { clearTimeout(id); resolve({ kind: 'cancelled' }); });
      });
    },
  });
  return { port, now: () => now, setTimeout, clearTimeout, advance, pendingTimers: () => timers.size };
}

// ---- entropy -------------------------------------------------------------------------------------------------------------
// xorshift32 over a seed: deterministic, so a proof's ids are stable from run to run. NOT random — a test port only.
function createHostedEntropy({ seed = 0x9e3779b9 } = {}) {
  let state = (seed >>> 0) || 1;
  const nextByte = () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state & 0xff;
  };
  const bytes = (n) => {
    if (!(Number.isInteger(n) && n >= 0)) throw new TypeError('hosted entropy: bytes(n) needs a whole number');
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) out[i] = nextByte();
    return out;
  };
  return { port: Object.freeze({ uuid: () => uuidV4FromBytes(bytes(16)), bytes }) };
}

// ---- compiler ------------------------------------------------------------------------------------------------------------
// A write proof compiles nothing (the page sources are built before the write phase), so the stub's identity is the pinned
// line's shape and load() refuses and counts: a proof whose write path reached the compiler shows it in `loads`. The sha256
// names no real bytes — an approval that hashed it approves nothing a real host would evaluate.
function createHostedCompiler({ version = '5.8.0' } = {}) {
  if (!PINNED_COMPILER.version.test(version)) throw new TypeError('hosted compiler: the identity names the pinned 5.8 line');
  let loads = 0;
  const port = Object.freeze({
    identity: Object.freeze({ name: PINNED_COMPILER.name, version, sha256: '0'.repeat(64) }),
    load() {
      loads += 1;
      return Promise.reject(Object.assign(new Error('hosted compiler: a stub — this proof compiles nothing'), { code: 'HOSTED_COMPILER_STUB' }));
    },
  });
  return { port, loads: () => loads };
}

// ---- records -------------------------------------------------------------------------------------------------------------
const copyBytes = (bytes) => { const out = new Uint8Array(bytes.length); for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i]; return out; };

/**
 * A 'cas' records store over one Map: linearizable (one realm, each call complete before its promise settles), versions that
 * never repeat. Coordination 'process' — the honest domain of an in-memory store.
 * @param {{ clock: ReturnType<typeof createHostedClock>, listMax?: number, waitMs?: number, families?: Record<string, string> }} options
 */
function createHostedRecords({ clock, listMax = 1000, waitMs = 1000, families: given } = {}) {
  if (!clock || typeof clock.setTimeout !== 'function') throw new TypeError('hosted records: a hosted clock is required (leases wait and expire on it)');
  const families = Object.freeze({
    ...(given || Object.fromEntries(LEASE_FAMILIES.map((family) => [family, LEASE_TABLE[family].writes === 'none' ? 'none' : 'cas']))),
  });
  const store = new Map(); // name → { bytes, version } | { damaged }
  let lastVersion = 0;
  const locks = new Map(); // lock name → { lease } | { planted: { holder, at, until? } }
  const handles = new WeakMap();
  const misuses = [];
  const injections = { write: [], lock: [] };
  const waiters = new Set(); // record-family takes waiting their bound: each is tried again the moment a lock is released
  const misuse = (message) => { misuses.push(message); return Promise.reject(new TypeError(`hosted records: ${message}`)); };
  const validName = (name) => typeof name === 'string' && name.length > 0;

  // A planted holder is another writer's lease. A TERM ({ until }) is the hosted form of a lease with a lifetime: live until
  // the clock passes `until`, then proven dead (and so reclaimed) — the contract's own rule never ages a lease, so a term is
  // the one place time ends a holder, and it is the host's statement that the holder is gone, not the engine's guess.
  function holderOf(planted) {
    if (planted.until !== undefined) return clock.now() >= planted.until ? 'dead' : 'live';
    return planted.holder;
  }
  function judge(lockName, family) {
    const lock = locks.get(lockName);
    if (lock === undefined) return 'free';
    if (lock.lease) return 'busy';
    const holder = holderOf(lock.planted);
    if (holder === 'unreadable') {
      const rule = LEASE_TABLE[family].unreadable;
      return rule.agedAfterMs !== null && clock.now() - lock.planted.at > rule.agedAfterMs ? rule.aged : rule.fresh;
    }
    return LEASE_TABLE[family].holders[holder];
  }
  function acquire(lease) {
    // An injected lock-create failure ('transient'): this take fails once, as a create the volume refused for a moment does; a
    // family that does not wait answers busy, and the record family tries again within its bound.
    if (injections.lock.length) { injections.lock.shift(); return 'busy'; }
    const taken = [];
    for (const lockName of lease.locks) {
      const verdict = judge(lockName, lease.family);
      if (verdict === 'free' || verdict === 'reclaim') { locks.set(lockName, { lease }); taken.push(lockName); continue; }
      for (const back of taken.reverse()) locks.delete(back);
      return verdict;
    }
    return null;
  }
  async function runLease(lease, fn) {
    try {
      return { kind: 'held', value: await fn(lease.handle) };
    } finally {
      lease.closing = true;
      while (lease.borrows.size) await Promise.allSettled([...lease.borrows]);
      lease.active = false;
      for (const lockName of [...lease.locks].reverse()) if (locks.get(lockName) && locks.get(lockName).lease === lease) locks.delete(lockName);
      released();
    }
  }
  function released() { for (const retry of [...waiters]) retry(); }
  function withLease(name, leaseOptions, fn) {
    if (!validName(name)) return misuse('withLease: name is non-empty text');
    const taken = takeLeaseOptions(leaseOptions);
    if (taken.problems.length) return misuse('withLease: options are { family, borrow? }');
    if (typeof fn !== 'function') return misuse('withLease: the callback is a function');
    const { family, borrow } = taken.value;
    if (!Object.prototype.hasOwnProperty.call(families, family)) return misuse(`withLease: the family ${family} is not one this store gives`);
    const misplaced = leaseNameProblem(family, name);
    if (misplaced) return misuse(`withLease: ${misplaced}`);
    const names = lockNames(family, name);
    if (borrow !== undefined) {
      const lent = handles.get(borrow);
      const same = lent !== undefined && lent.family === family && lent.locks.length === names.length && lent.locks.every((lock, i) => lock === names[i]);
      if (!same || !lent.active || lent.closing) return misuse('withLease: only an active handle on the same resource may be borrowed, before its holder\'s callback settles');
      const running = Promise.resolve().then(() => fn(borrow));
      const settled = running.then(() => {}, () => {});
      lent.borrows.add(settled);
      settled.then(() => { lent.borrows.delete(settled); });
      return running.then((value) => ({ kind: 'held', value }));
    }
    const lease = { name, family, locks: names, handle: Object.freeze({}), active: true, closing: false, borrows: new Set() };
    handles.set(lease.handle, lease);
    const refused = acquire(lease);
    if (refused === null) return runLease(lease, fn);
    if (LEASE_TABLE[family].wait !== 'bounded') return Promise.resolve({ kind: refused });
    // The record family waits its bound on the hosted clock: it is tried again the moment any lock is released (a holder that
    // releases in time hands over at once) and a tenth of the bound at a time (a planted holder that dies, a lock create that
    // failed for a moment) — never blocking the holder, which must be able to release. At the bound it answers what it last met.
    return new Promise((resolve, reject) => {
      const deadline = clock.now() + waitMs;
      let last = refused;
      let timer = null;
      const finish = () => { waiters.delete(retry); if (timer !== null) clock.clearTimeout(timer); timer = null; };
      const retry = () => {
        const again = acquire(lease);
        if (again === null) { finish(); runLease(lease, fn).then(resolve, reject); return true; }
        last = again;
        return false;
      };
      const poll = () => {
        timer = null;
        if (retry()) return;
        if (clock.now() >= deadline) { finish(); resolve({ kind: last }); return; }
        timer = clock.setTimeout(poll, Math.max(1, Math.min(Math.floor(waitMs / 10), deadline - clock.now())));
      };
      waiters.add(retry);
      timer = clock.setTimeout(poll, Math.max(1, Math.floor(waitMs / 10)));
    });
  }

  function judgedWrite(name, { bytes, remove = false, expect }) {
    const early = injections.write.length && injections.write[0].kind !== 'uncertain' ? injections.write.shift() : null;
    if (early) return early.kind === 'unreadable' ? { kind: 'unreadable', unreadable: 'damaged' } : { kind: early.kind };
    const current = store.get(name);
    if (current && 'damaged' in current) return { kind: 'unreadable', unreadable: current.damaged };
    const matches = expect === null ? current === undefined : current !== undefined && current.version === expect;
    if (!matches) return { kind: 'conflict' };
    lastVersion += 1;
    const version = `v${lastVersion}`;
    const late = injections.write.length ? injections.write.shift() : null; // only 'uncertain' reaches here
    const commit = () => { if (remove) store.delete(name); else store.set(name, { bytes: copyBytes(bytes), version }); };
    if (late) { if (late.committed) commit(); return { kind: 'uncertain' }; }
    commit();
    return remove ? { kind: 'done' } : { kind: 'done', version };
  }
  // A family this store advertises 'none' (or does not give) writes nothing: what it says is what it does.
  const casRefused = (name) => {
    const { family } = recordRule(name);
    return families[family] === 'cas' ? null : `the ${family} family writes no record here`;
  };

  const port = {
    persistent: false,
    coordination: 'process',
    writes: 'cas',
    families,
    read(name) {
      if (!validName(name)) return misuse('read: name is non-empty text');
      const current = store.get(name);
      if (current === undefined) return Promise.resolve(null);
      if ('damaged' in current) return Promise.resolve({ unreadable: current.damaged });
      return Promise.resolve({ bytes: copyBytes(current.bytes), version: current.version });
    },
    probe(name) {
      if (!validName(name)) return misuse('probe: name is non-empty text');
      const current = store.get(name);
      if (current !== undefined && 'damaged' in current) return Promise.resolve({ unreadable: current.damaged });
      return Promise.resolve({ present: current !== undefined });
    },
    list(prefix) {
      if (typeof prefix !== 'string') return misuse('list: prefix is text');
      // One synchronous pass over the one Map: stable by construction, so complete from a single pass (records.js allows it).
      const names = [...store.keys()].filter((name) => name.startsWith(prefix)).sort();
      if (names.length > listMax) return Promise.resolve({ overflow: true });
      return Promise.resolve({
        entries: names.map((name) => { const c = store.get(name); return 'damaged' in c ? { name, problem: c.damaged } : { name, version: c.version }; }),
        complete: true,
      });
    },
    withLease,
    write(name, bytes, writeOptions) {
      if (!validName(name) || !readableBytes(bytes)) return misuse('write: (name, bytes, { ifVersion })');
      const ifVersion = writeOptions ? writeOptions.ifVersion : undefined;
      if (!(ifVersion === null || (typeof ifVersion === 'string' && ifVersion.length > 0))) return misuse('write: ifVersion is a version, or null for an exclusive create');
      const refused = casRefused(name);
      if (refused) return misuse(`write: ${refused}`);
      if (ifVersion === null) {
        const ineligible = exclusiveCreateProblem(name);
        if (ineligible) return misuse(`write: ${ineligible}`);
      }
      return Promise.resolve(judgedWrite(name, { bytes: copyBytes(bytes), expect: ifVersion }));
    },
    remove(name, removeOptions) {
      const ifVersion = removeOptions ? removeOptions.ifVersion : undefined;
      if (!validName(name) || !(typeof ifVersion === 'string' && ifVersion.length > 0)) return misuse('remove: (name, { ifVersion })');
      const refused = casRefused(name);
      if (refused) return misuse(`remove: ${refused}`);
      return Promise.resolve(judgedWrite(name, { remove: true, expect: ifVersion }));
    },
  };
  Object.freeze(port);

  // A namespaced view: the same store, every name under `<namespace>/`. The run's holds and its dispatch evidence each live in
  // one, so a proof reads them apart from the operation's own records. A view gives the record family alone (what it holds are
  // records), and judges each name as the store would judge it UNPREFIXED — the snapshot record and the names its state
  // record's lease covers are refused in a view as they are at the root, rather than passing as an ordinary `holds/…` name.
  function view(namespace) {
    if (!/^[a-z][a-z0-9-]*$/.test(namespace)) throw new TypeError('hosted records: a namespace is a lower-case word');
    const at = (name) => `${namespace}/${name}`;
    // The store's own name checks, applied to the name the CALLER gave, before it is prefixed: '' (or a non-text name) would
    // otherwise become '<namespace>/' and pass as a name, and a non-text prefix would be coerced into one.
    const named = (method, name, go) => (validName(name) ? go() : misuse(`${method}: name is non-empty text`));
    const viewFamilies = Object.freeze({ record: families.record });
    const leaseRefused = (name, options) => {
      const taken = takeLeaseOptions(options);
      if (taken.problems.length) return null; // the store refuses it, with its own message
      if (!Object.prototype.hasOwnProperty.call(viewFamilies, taken.value.family)) return `the family ${taken.value.family} is not one this view gives`;
      return validName(name) ? leaseNameProblem(taken.value.family, name) : null;
    };
    const writeRefused = (name, options) => {
      if (!validName(name)) return null;
      const refused = casRefused(name);
      if (refused) return refused;
      return options && options.ifVersion === null ? exclusiveCreateProblem(name) : null;
    };
    return Object.freeze({
      persistent: port.persistent,
      coordination: port.coordination,
      writes: port.writes,
      families: viewFamilies,
      read: (name) => named('read', name, () => port.read(at(name))),
      probe: (name) => named('probe', name, () => port.probe(at(name))),
      list: (prefix) => (typeof prefix !== 'string' ? misuse('list: prefix is text') : port.list(at(prefix)).then((answer) => (answer.entries
        ? { ...answer, entries: answer.entries.map((entry) => ({ ...entry, name: entry.name.slice(namespace.length + 1) })) }
        : answer))),
      withLease: (name, options, fn) => named('withLease', name, () => { const refused = leaseRefused(name, options); return refused ? misuse(`withLease: ${refused}`) : port.withLease(at(name), options, fn); }),
      write: (name, bytes, options) => named('write', name, () => { const refused = writeRefused(name, options); return refused ? misuse(`write: ${refused}`) : port.write(at(name), bytes, options); }),
      remove: (name, options) => named('remove', name, () => { const refused = writeRefused(name, options); return refused ? misuse(`remove: ${refused}`) : port.remove(at(name), options); }),
    });
  }
  function plantLease(name, family, holder, { until } = {}) {
    const at = clock.now();
    for (const lockName of lockNames(family, name)) locks.set(lockName, { planted: { holder, at, until } });
  }
  return {
    port,
    view,
    names: () => [...store.keys()].sort(),
    plantLease,
    // A hosted term: another writer's lease that ends when the clock reaches `until`. Not through `this`: a membrane may call
    // it with a copy as its receiver.
    plantTerm(name, family, until) { plantLease(name, family, 'live', { until }); },
    releasePlanted(name, family) {
      for (const lockName of lockNames(family, name)) if (locks.get(lockName) && locks.get(lockName).planted) locks.delete(lockName);
      released();
    },
    damage(name, kind = 'damaged') { store.set(name, { damaged: kind }); },
    inject(target, spec) {
      if (target === 'records.write') { injections.write.push({ ...spec }); return; }
      if (target === 'records.lock' && spec && spec.kind === 'transient') { injections.lock.push({ ...spec }); return; }
      throw new TypeError(`hosted records: no injection for ${target} ${spec && spec.kind}`);
    },
    takeMisuse() { return misuses.splice(0); },
    // The end of a proof: no lease still held, no planted holder the proof forgot (a term past its end is gone), no misuse.
    assertDone({ misuse: expected = 0 } = {}) {
      const taken = misuses.splice(0);
      const problems = [];
      if (taken.length !== expected) problems.push(`misuse: ${taken.length} (expected ${expected}): ${taken.join('; ')}`);
      for (const [lockName, lock] of locks) {
        if (lock.lease) problems.push(`a lease still held: ${lockName}`);
        // A planted holder the proof never let go: a term whose end the clock has not reached, or a plain planted holder (a
        // proof plants one to show the engine waits on it, and releases it, or the term runs out, before it ends).
        else if (lock.planted && !(lock.planted.until !== undefined && holderOf(lock.planted) === 'dead')) problems.push(`a planted holder still holds: ${lockName}`);
      }
      if (problems.length) throw new Error(`hosted records: ${problems.join('\n')}`);
    },
  };
}

module.exports = { microtaskFlush, createHostedClock, createHostedEntropy, createHostedCompiler, createHostedRecords };
