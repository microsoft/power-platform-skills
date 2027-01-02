'use strict'; // @test area=build layer=root kind=pin
// The build's managed table publisher (host/sdk-build.js, createManagedTablePublisher, host/managed-scope-publisher.js): a flush with no
// table routed settles in a few microtasks, with no read of the run's barrier or store. (The pins of the old route's factory calls
// went with its recordings: the route recordings are now the product route's.)
//
// Driven over committed route recordings (a replay through the build entry, checked against its recording), with a preload that
// wraps the two factories and the build entry in place when each module first loads, records every property access on the build's
// options, its spec and the factories' own arguments, and counts the microtasks run between consecutive events (a bounded ticker, so
// an added `await` anywhere between two events shows). The publisher's `flush` is timed from its call to its settle, with the
// barrier's and store's reads inside it noted. Rows go through an event emitter so a node: frame does the fs write.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, runner } = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const skip = recordingsSkip('route-oracle');
const PLUGIN = path.resolve(PLUGIN_ROOT);

const preloadSource = (out) => `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const OUT = ${JSON.stringify(out)};
const PLUGIN = ${JSON.stringify(PLUGIN)};
const fold = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
const bus = new (require('node:events'))();
bus.on('row', fs.appendFileSync);
let ticks = 0, gen = 0;
const restart = () => { const my = ++gen; ticks = 0; let n = 0; const step = () => { if (gen !== my || n >= 64) return; n++; ticks = n; queueMicrotask(step); }; queueMicrotask(step); };
const note = (row) => { row.t = ticks; bus.emit('row', OUT, JSON.stringify(row) + '\\n'); restart(); };
const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const rec = (on, target) => (target === null || typeof target !== 'object' ? target : new Proxy(target, {
  get(t, k, r) { const v = Reflect.get(t, k, r); note({ ev: 'get', on, k: String(k), v: kind(v) }); return v; },
  has(t, k) { note({ ev: 'has', on, k: String(k) }); return Reflect.has(t, k); },
  set(t, k, v, r) { note({ ev: 'set', on, k: String(k) }); return Reflect.set(t, k, v, r); },
  ownKeys(t) { note({ ev: 'ownKeys', on }); return Reflect.ownKeys(t); },
  getOwnPropertyDescriptor(t, k) { note({ ev: 'gopd', on, k: String(k) }); return Reflect.getOwnPropertyDescriptor(t, k); },
  defineProperty(t, k, d) { note({ ev: 'define', on, k: String(k) }); return Reflect.defineProperty(t, k, d); },
  deleteProperty(t, k) { note({ ev: 'delete', on, k: String(k) }); return Reflect.deleteProperty(t, k); },
  getPrototypeOf(t) { note({ ev: 'proto', on }); return Reflect.getPrototypeOf(t); },
}));
let inFlush = 0;
const watched = (on, target, keys) => (target === null || typeof target !== 'object' ? target : new Proxy(target, {
  get(t, k, r) { const v = Reflect.get(t, k, r); if (inFlush > 0 && keys.includes(k)) note({ ev: 'inFlush', on, k: String(k) }); return v; },
}));
const watching = (arg) => (arg === null || typeof arg !== 'object' ? arg : { ...arg, barrier: watched('barrier', arg.barrier, ['routedTables']), store: watched('store', arg.store, ['snapshot']) });
const timed = (publisher) => {
  if (publisher === null || typeof publisher !== 'object' || typeof publisher.flush !== 'function') return publisher;
  const flush = publisher.flush;
  publisher.flush = function lockedFlush(...args) {
    note({ ev: 'flush', n: args.length });
    inFlush += 1;
    const out = flush.apply(this, args);
    Promise.prototype.then.call(out, () => { inFlush -= 1; note({ ev: 'flushed', ok: true }); }, () => { inFlush -= 1; note({ ev: 'flushed', ok: false }); });
    return out;
  };
  return publisher;
};
const wraps = {
  'scripts/host/sdk-build.js': (e) => { const run = e.runSdkBuild; e.runSdkBuild = function lockedRunSdkBuild(spec, opts, ...rest) { note({ ev: 'build', n: arguments.length }); return run.call(this, rec('spec', spec), rec('opts', opts), ...rest); }; },
  'scripts/host/managed-scope-publisher.js': (e) => { const make = e.createManagedTablePublisher; e.createManagedTablePublisher = function lockedPublisher(...args) { note({ ev: 'publisher', n: args.length, keys: Reflect.ownKeys(Object(args[0])).map(String) }); return rec('publisherObj', timed(make.call(this, rec('publisherArgs', watching(args[0])), ...args.slice(1)))); }; },
  'scripts/host/configuration-build.js': (e) => { const make = e.createConfigurationRuntime; e.createConfigurationRuntime = function lockedRuntime(...args) { note({ ev: 'runtime', n: args.length, keys: Reflect.ownKeys(Object(args[0])).map(String) }); return rec('runtimeObj', make.call(this, rec('parts', args[0]), ...args.slice(1))); }; },
};
const done = new Set();
const load = Module._load;
Module._load = function loadLockingPublicationWiring(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  let file;
  try { file = fold(Module._resolveFilename(request, parent, isMain)); } catch { return exported; }
  for (const [rel, wrap] of Object.entries(wraps)) {
    if (done.has(rel) || file !== fold(path.join(PLUGIN, rel))) continue;
    done.add(rel);
    note({ ev: 'load', file: rel });
    wrap(exported);
  }
  return exported;
};
`;

function replay(t, scenario) {
  const work = tempDir(t, 'publication-wiring');
  const out = path.join(work, 'rows.jsonl');
  const preload = path.join(work, 'lock.js');
  fs.writeFileSync(preload, preloadSource(out));
  const { status, out: printed } = runner(['--check', '--operation', 'build', '--only', scenario, '--preload', preload], { work });
  assert.equal(status, 0, printed);
  assert.match(printed, /route oracle check: 1 ok, 0 failed/, 'the replay is unchanged by the preload');
  return fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
// The publisher's `flush` is timed from its call to its settle (a turn added before the table loop shows here). A flush with
// nothing routed reads neither the run's barrier nor its store.
const flushesOf = (rows) => {
  const flushes = [];
  for (let i = rows.findIndex((r) => r.ev === 'flush'); i >= 0; i = rows.findIndex((r, j) => j > i && r.ev === 'flush')) {
    const end = rows.findIndex((r, j) => j > i && r.ev === 'flushed');
    assert.ok(end > i, 'each flush settles');
    flushes.push(rows.slice(i, end + 1).map(({ ev, on, k, t: turns }) => [ev, on, k, turns].filter((x) => x !== undefined)));
  }
  return flushes;
};
test('the build settles a flush with no table routed in the same few microtasks, with no read of the barrier or the store', { skip }, (t) => {
  assert.deepEqual(flushesOf(replay(t, 'web-resource-new')), [[['flush', 0], ['flushed', 5]]], 'one flush with nothing routed, turn for turn');
});