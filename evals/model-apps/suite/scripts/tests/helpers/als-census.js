'use strict';
// A census of the ambient gate stores: which AsyncLocalStorage store each operation enters, reads with a value, reads
// empty, and holds while a send is screened. ambient-reach.test.js pins what it finds, so an operation that starts to
// enter a store it did not enter before fails a test, and the change has to be reviewed.
//
// Seven stores in scripts/lib once carried a gate's context ambiently; none is left (no product module requires
// `node:async_hooks`, run-scope-ambient-gates.test.js), so the census names no gate store: any store made in scripts/ or
// engine/ is `other:<module>`, which the test refuses — a new ambient store is a finding.
//
// How it works, and why:
//   - `AsyncLocalStorage.prototype.run`, `enterWith` and `getStore` are wrapped while the census is installed, and put
//     back by `uninstall()`. Wrapping the prototype reaches every store, also one made before the census was installed.
//   - A store is named by the module that constructed it. The modules take the class from `node:async_hooks` as they
//     load (`const { AsyncLocalStorage } = require('node:async_hooks')`), so the census puts a subclass in its place
//     that records where `new` ran. The property is a getter Node defines; it is redefined while installed and its own
//     descriptor is restored after.
//   - Each store INSTANCE has an identity of its own: the store id, the `file:line` where it was constructed and its
//     ordinal (`P@scripts/host/publication-barrier.js:83#1`). The report lists every instance per store and each cell the
//     instances it touched, so a second store made in the same module — beside the one a test knows — is seen, not
//     folded into the first.
//   - A store whose construction the census did not see (made before the install) cannot be named by its creator, and
//     is never named by where it is first used: it is `unattributed`, with its first use as the only evidence, and a
//     test refuses it. That is why a measurement runs in a process of its own with the census installed before
//     anything loads (child mode, below): a module loaded while the census is installed also keeps the census's class
//     after `uninstall()` — its later stores are plain ones, but its class is not the built-in — so a process that was
//     measured is not reused for anything else.
//   - Nothing else is wrapped. An earlier version of this probe wrapped the scripts' exports to name the operation, and
//     that moved modules between the operations' closures that op-closure.test.js measures. The operation is read
//     instead from a store a recorder already keeps: op-closure.js's recorder holds `{ ops: [op], kind }` for the code
//     running now (the innermost operation owns it). The census keeps, for each such store, the path of operations it
//     ran inside, so a build's inline verification is `app.build>app.verify`, not `app.verify` alone. A test that runs
//     no recorder names its work with `operation(name, fn)`.
//   - A read is `read-active` when the store had a value, `read-empty` when it had none. It is `enforcing` when it
//     was active AND made while the transport was deciding about or handing off a request (a frame of
//     engine/transport/send-hooks.js or engine/transport/http-client.js on the stack): the gate held a context at the
//     moment it screened a send. A store that is only read by reconcile code is never `enforcing`.
//   - An entry is `nested` when the store already had a value, and `concurrent` when another entry of the same store
//     instance was alive at that moment and was not one the current code runs inside (an entry stays alive until the
//     function it ran returns, or the promise it returned settles). A read whose own entry has already ended is `late`:
//     work the entry spawned outlived it.
//   - Sites are `file:line` of the first frame in the store's own module and of the first caller outside it (and
//     outside tests); the census reports them for a reader and asserts nothing about line numbers.
//
// Run as a script, it installs itself and then runs another script in the same process:
//   node als-census.js --out <report.json> <script.js> [args...]
// and writes its report to <report.json> when the process exits. That is how a test measures: every drive runs in a
// disposable child that loads nothing before the census, so every store in it is seen constructed, and the measured
// process is thrown away after. The script reaches the installed census through activeCensus().
//
// Test-only: nothing in product code knows this exists.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const hooks = require('node:async_hooks');
const { syncBuiltinESMExports } = require('node:module');

const PLUGIN = path.resolve(PLUGIN_ROOT);
// The gate stores the census tells apart, by id: none now (they were C configuration-transport, W workflow-effect-context,
// T app-theme-reads, R creates-stable-build, M managed-create-transport, D managed-feature-contract, P publication-barrier).
const STORES = Object.freeze({});
const STORE_OF_MODULE = new Map(Object.entries(STORES).map(([id, rel]) => [rel, id]));
// The recorder whose stores name the operation running now.
const LABEL_MODULE = 'scripts/tests/helpers/op-closure.js';
const SEND_FRAMES = ['engine/transport/send-hooks.js', 'engine/transport/http-client.js'];
const SELF = __filename;

const INSTALLED = Symbol.for('model-apps.als-census-installed');

/** Plugin-relative frames of the current stack, innermost first; node internals and this file are left out. */
function frames(skip) {
  const keep = Error.stackTraceLimit;
  Error.stackTraceLimit = 60;
  const holder = {};
  Error.captureStackTrace(holder, skip);
  Error.stackTraceLimit = keep;
  const out = [];
  // A V8 frame line, e.g.
  //   "    at Object.run (D:\\repo\\plugins\\model-apps\\scripts\\lib\\configuration-transport.js:39:16)"
  //   "    at async D:\\repo\\plugins\\model-apps\\scripts\\lib\\sdk-build.js:8421:7"
  //   "    at /home/u/repo/plugins/model-apps/engine/transport/http-client.js:949:23"
  // The location is the last `<path>:<line>:<column>`, with or without parentheses; a path may itself hold a colon
  // (a Windows drive), so the line and column are taken from the end.
  for (const line of String(holder.stack).split('\n').slice(1)) {
    const m = /\(?((?:[A-Za-z]:)?[\\/][^()]*?):(\d+):\d+\)?\s*$/.exec(line.trim());
    if (!m) continue;
    const abs = path.resolve(m[1]);
    if (abs === SELF || !abs.startsWith(PLUGIN + path.sep)) continue;
    out.push({ rel: path.relative(PLUGIN, abs).split(path.sep).join('/'), line: Number(m[2]) });
  }
  return out;
}

const isTestFile = (rel) => rel.startsWith('scripts/tests/') || rel.startsWith('engine/tests/');

/** Names a store by the module that made (or first used) it. */
function classify(rel) {
  if (!rel) return { id: 'external', kind: 'external' };
  if (rel === LABEL_MODULE) return { id: `label:${rel}`, kind: 'label' };
  if (STORE_OF_MODULE.has(rel)) return { id: STORE_OF_MODULE.get(rel), kind: 'gate' };
  if (isTestFile(rel)) return { id: `test:${rel}`, kind: 'test' };
  return { id: `other:${rel}`, kind: 'gate' };
}

/**
 * Installs the census in this process and answers its handle:
 *   operation(name, fn)  run `fn` as the operation `name` (for code no recorder names);
 *   report()             what was seen so far (plain JSON);
 *   uninstall()          put AsyncLocalStorage back as it was (idempotent). A second install while one is active is refused.
 */
function installAlsCensus() {
  if (globalThis[INSTALLED]) throw new Error('als-census: already installed in this process');
  const Base = hooks.AsyncLocalStorage;
  const proto = Base.prototype;
  const orig = { run: proto.run, getStore: proto.getStore, enterWith: proto.enterWith };
  const classDescriptor = Object.getOwnPropertyDescriptor(hooks, 'AsyncLocalStorage');
  // The census's own context: the operation a test named and, per store instance, the entries the code runs inside.
  // Made from the base class before anything is wrapped, and recognised by identity, so it never counts itself.
  const own = new Base();
  const info = new WeakMap(); // store instance -> { uid, id, kind, rel, constructed, under }
  const live = new Map(); // uid -> Set of live entry tokens
  const labelPaths = new WeakMap(); // a recorder's store value -> the path of operations it runs inside
  const stores = new Map(); // id -> { module, constructed, under }
  const cells = new Map(); // `${op}\u0000${id}` -> counters and sites
  let uid = 0;
  let seq = 0;
  let quiet = false;
  let active = true;
  let internal = null; // the store whose own `run` is entering it now (see run below)

  // `at`: the frame where the instance was constructed, or (unattributed) where it was first used.
  const noteStore = (inst, at, constructed) => {
    const rel = at ? at.rel : null;
    const c = constructed ? classify(rel) : { id: 'unattributed', kind: 'gate' };
    const site = at ? `${at.rel}:${at.line}` : '?';
    const known = stores.get(c.id) || { module: constructed ? rel : null, instances: [] };
    stores.set(c.id, known);
    const instance = `${c.id}@${site}#${known.instances.length + 1}`;
    const meta = { uid: (uid += 1), ...c, rel: constructed ? rel : null, instance };
    info.set(inst, meta);
    if (c.kind === 'gate') known.instances.push({ instance, site, constructed: constructed ? 'seen' : 'unattributed', under: currentOp() });
    else stores.delete(c.id);
    return meta;
  };
  const metaOf = (inst, skip) => info.get(inst) || noteStore(inst, frames(skip)[0] || null, false);

  // The operation path of the code running now: the recorder's (op-closure.js) when one runs, else the test's own name.
  function currentOp() {
    for (const [inst, meta] of labelStores) {
      if (meta.kind !== 'label') continue;
      const value = orig.getStore.call(inst);
      if (value !== undefined) return labelPaths.get(value) || 'none';
    }
    const mine = orig.getStore.call(own);
    return (mine && mine.label) || 'none';
  }
  const labelStores = new Map(); // recorder store instances, checked in currentOp

  const cell = (op, id) => {
    const key = `${op}\u0000${id}`;
    let c = cells.get(key);
    if (!c) {
      c = { op, store: id, entered: 0, readActive: 0, readEmpty: 0, enforcing: 0, nested: 0, concurrent: 0, late: 0, instances: new Set(), entrySites: new Set(), readSites: new Set(), enforcingSites: new Set() };
      cells.set(key, c);
    }
    return c;
  };
  const sitesOf = (meta, fr) => {
    const direct = fr.find((f) => f.rel === meta.rel) || fr[0];
    const outer = fr.find((f) => f.rel !== meta.rel && !isTestFile(f.rel));
    const test = fr.find((f) => isTestFile(f.rel));
    const at = direct ? `${direct.rel}:${direct.line}` : '?';
    return `${at} <- ${outer ? `${outer.rel}:${outer.line}` : test ? `test ${test.rel}:${test.line}` : '-'}`;
  };

  class CensusAsyncLocalStorage extends Base {
    constructor(...args) {
      super(...args);
      // A module that took the class while the census was installed keeps it after: its later stores are plain ones.
      if (!active) return;
      const meta = noteStore(this, frames(CensusAsyncLocalStorage)[0] || null, true);
      if (meta.kind === 'label') labelStores.set(this, meta);
    }
  }

  proto.run = function run(store, fn, ...args) {
    if (this === own || quiet) return orig.run.call(this, store, fn, ...args);
    const meta = metaOf(this, run);
    if (meta.kind === 'label') {
      labelStores.set(this, meta);
      // The recorder's store for an operation's own work, or for work it was handed: the path is the one it runs in,
      // with this store's operation added when it is another one (`app.build>app.verify`).
      if (store && Array.isArray(store.ops)) {
        const outer = orig.getStore.call(this);
        const outerPath = outer !== undefined ? labelPaths.get(outer) : null;
        const op = store.ops[0];
        const last = outerPath ? outerPath.split('>').pop() : null;
        labelPaths.set(store, !op ? (outerPath || 'none') : !outerPath ? op : last === op ? outerPath : `${outerPath}>${op}`);
      }
      return orig.run.call(this, store, fn, ...args);
    }
    if (meta.kind !== 'gate') return orig.run.call(this, store, fn, ...args);

    const fr = frames(run);
    const mine = orig.getStore.call(own) || { label: null, chain: {} };
    const chain = mine.chain[meta.uid] || [];
    const c = cell(currentOp(), meta.id);
    c.entered += 1;
    c.instances.add(meta.instance);
    c.entrySites.add(sitesOf(meta, fr));
    if (orig.getStore.call(this) !== undefined) c.nested += 1;
    const lives = live.get(meta.uid) || new Set();
    live.set(meta.uid, lives);
    if ([...lives].some((t) => !chain.includes(t))) c.concurrent += 1;
    const token = (seq += 1);
    lives.add(token);
    const next = { label: mine.label, chain: { ...mine.chain, [meta.uid]: [...chain, token] } };
    const self = this;
    let sync = true;
    // Node's own `run` reads the store and enters it through `this.enterWith` before it calls `fn`, and enters the prior
    // value again through `this.enterWith` after `fn` returns: those calls are the entry being counted here, not a read
    // or another entry, so they are passed through while `fn` is not running.
    const body = (...a) => {
      internal = null;
      try { return fn(...a); } finally { internal = self; }
    };
    try {
      const value = orig.run.call(own, next, () => {
        internal = self;
        try { return orig.run.call(self, store, body, ...args); } finally { internal = null; }
      });
      if (value && typeof value.then === 'function') {
        sync = false;
        Promise.resolve(value).then(() => lives.delete(token), () => lives.delete(token));
      }
      return value;
    } finally {
      if (sync) lives.delete(token);
    }
  };

  proto.enterWith = function enterWith(store) {
    if (this === own || this === internal || quiet) return orig.enterWith.call(this, store);
    const meta = metaOf(this, enterWith);
    if (meta.kind === 'gate') {
      const c = cell(currentOp(), meta.id);
      c.entered += 1;
      c.instances.add(meta.instance);
      c.entrySites.add(`${sitesOf(meta, frames(enterWith))} (enterWith)`);
    }
    return orig.enterWith.call(this, store);
  };

  proto.getStore = function getStore() {
    if (this === own || this === internal || quiet) return orig.getStore.call(this);
    const meta = info.get(this) || metaOf(this, getStore);
    if (meta.kind !== 'gate') return orig.getStore.call(this);
    const value = orig.getStore.call(this);
    const fr = frames(getStore);
    const c = cell(currentOp(), meta.id);
    c.instances.add(meta.instance);
    const site = sitesOf(meta, fr);
    if (value === undefined) {
      c.readEmpty += 1;
    } else {
      c.readActive += 1;
      const mine = orig.getStore.call(own);
      const chain = (mine && mine.chain[meta.uid]) || [];
      const lives = live.get(meta.uid);
      if (chain.length && !(lives && lives.has(chain[chain.length - 1]))) c.late += 1;
      if (fr.some((f) => SEND_FRAMES.includes(f.rel))) {
        c.enforcing += 1;
        c.enforcingSites.add(site);
      }
    }
    c.readSites.add(`${site} (${value === undefined ? 'empty' : 'active'})`);
    return value;
  };

  Object.defineProperty(hooks, 'AsyncLocalStorage', { value: CensusAsyncLocalStorage, configurable: true, enumerable: true, writable: true });
  // Every way of loading node:async_hooks reaches the census's class: `require` and `process.getBuiltinModule` answer this
  // same module object, and an ES-module importer (`import { AsyncLocalStorage } from 'node:async_hooks'`, `import()`) reads
  // Node's ES-module view of it, which follows the object only when synced. The prototype wrapping above sees every store's
  // use however its class was loaded; the sync is what lets its construction be seen, and so named, too.
  syncBuiltinESMExports();

  const sorted = (set) => [...set].sort();
  const wrapped = { run: proto.run, getStore: proto.getStore, enterWith: proto.enterWith };
  const handle = {
    STORES,
    operation(name, fn) {
      const mine = orig.getStore.call(own) || { chain: {} };
      return orig.run.call(own, { ...mine, label: name }, fn);
    },
    report() {
      quiet = true;
      try {
        const ops = {};
        for (const c of [...cells.values()].sort((a, b) => (a.op === b.op ? (a.store < b.store ? -1 : 1) : a.op < b.op ? -1 : 1))) {
          (ops[c.op] || (ops[c.op] = {}))[c.store] = {
            entered: c.entered, readActive: c.readActive, readEmpty: c.readEmpty, enforcing: c.enforcing,
            nested: c.nested, concurrent: c.concurrent, late: c.late, instances: sorted(c.instances),
            entrySites: sorted(c.entrySites), readSites: sorted(c.readSites), enforcingSites: sorted(c.enforcingSites),
          };
        }
        return { stores: Object.fromEntries([...stores].sort(([a], [b]) => (a < b ? -1 : 1))), ops };
      } finally {
        quiet = false;
      }
    },
    // Idempotent, and only ever undoes this install: a second call, or a call after another install took over, puts
    // back nothing it does not own (a method someone wrapped over the census's is left as it is).
    uninstall() {
      if (!active) return false;
      active = false;
      for (const name of Object.keys(orig)) if (proto[name] === wrapped[name]) proto[name] = orig[name];
      const now = Object.getOwnPropertyDescriptor(hooks, 'AsyncLocalStorage');
      if (now && now.value === CensusAsyncLocalStorage) Object.defineProperty(hooks, 'AsyncLocalStorage', classDescriptor);
      syncBuiltinESMExports();
      if (globalThis[INSTALLED] === handle) delete globalThis[INSTALLED];
      return true;
    },
  };
  globalThis[INSTALLED] = handle;
  return handle;
}

/** The census installed in this process (child mode installs one before the measured script loads), or null. */
function activeCensus() {
  return globalThis[INSTALLED] || null;
}

/**
 * What one store did in one operation, as the flags the reach table pins: E entered, A read with a value, e read
 * empty, X enforcing. `-` when the operation never touched it.
 */
function flagsOf(cellReport) {
  if (!cellReport) return '-';
  const f = `${cellReport.entered ? 'E' : ''}${cellReport.readActive ? 'A' : ''}${cellReport.readEmpty ? 'e' : ''}${cellReport.enforcing ? 'X' : ''}`;
  return f || '-';
}

module.exports = { installAlsCensus, activeCensus, flagsOf, STORES };

if (require.main === module) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  if (at < 0 || !args[at + 1] || !args[at + 2]) {
    process.stderr.write('usage: node als-census.js --out <report.json> <script.js> [args...]\n');
    process.exit(2);
  }
  const out = path.resolve(args[at + 1]);
  const script = path.resolve(args[at + 2]);
  const census = installAlsCensus();
  process.on('exit', () => {
    // A measurement must never change how the process exits.
    try { fs.writeFileSync(out, JSON.stringify(census.report())); } catch { /* the test reports a missing file */ }
  });
  process.argv = [process.argv[0], script, ...args.slice(at + 3)];
  require(script);
}
