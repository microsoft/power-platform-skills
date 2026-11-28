'use strict';
// Today's (ambient) route, held where the engine route wires its managed table publication and its configuration runtime: the build makes
// its managed table publisher (lib/sdk-build.js, createManagedTablePublisher) and its configuration runtime (lib/configuration-build.js,
// createConfigurationRuntime) with exactly the argument list, the option reads and the microtask turns it always has, so the engine
// route's wiring adds nothing on this route.
//
// Driven over committed route recordings (a replay through the real ambient entry, checked against its recording), with a preload that
// wraps the two factories and the build entry in place when each module first loads, records every property access on the build's
// options, its spec and the factories' own arguments, and counts the microtasks run between consecutive events (a bounded ticker, so
// an added `await` anywhere between two events shows). The publisher's `flush` is timed from its call to its settle, with the
// barrier's and store's reads inside it noted. Rows go through an event emitter so a node: frame does the fs write.

require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, runner } = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const skip = recordingsSkip('route-oracle');
const PLUGIN = path.resolve(__dirname, '..', '..');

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
  'scripts/lib/sdk-build.js': (e) => { const run = e.runSdkBuild; e.runSdkBuild = function lockedRunSdkBuild(spec, opts, ...rest) { note({ ev: 'build', n: arguments.length }); return run.call(this, rec('spec', spec), rec('opts', opts), ...rest); }; },
  'scripts/lib/managed-scope-publisher.js': (e) => { const make = e.createManagedTablePublisher; e.createManagedTablePublisher = function lockedPublisher(...args) { note({ ev: 'publisher', n: args.length, keys: Reflect.ownKeys(Object(args[0])).map(String) }); return rec('publisherObj', timed(make.call(this, rec('publisherArgs', watching(args[0])), ...args.slice(1)))); }; },
  'scripts/lib/configuration-build.js': (e) => { const make = e.createConfigurationRuntime; e.createConfigurationRuntime = function lockedRuntime(...args) { note({ ev: 'runtime', n: args.length, keys: Reflect.ownKeys(Object(args[0])).map(String) }); return rec('runtimeObj', make.call(this, rec('parts', args[0]), ...args.slice(1))); }; },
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
const at = (rows, ev) => {
  const i = rows.findIndex((r) => r.ev === ev);
  assert.ok(i > 0, `the build made its ${ev}`);
  assert.equal(rows.filter((r) => r.ev === ev).length, 1, `one ${ev}`);
  return i;
};
const own = (rows, on) => rows.filter((r) => r.on === on).map(({ ev, k, v, t }) => [ev, k, v, t]);

test('today\'s route makes its managed table publisher with its one argument, the one option read and no added turn, and uses it as before', { skip }, (t) => {
  const rows = replay(t, 'form-declared-published');
  const i = at(rows, 'publisher');
  assert.deepEqual(rows.slice(i - 2, i + 1), [
    { ev: 'load', file: 'scripts/lib/managed-scope-publisher.js', t: 0 },
    { ev: 'get', on: 'opts', k: 'publicationSettle', v: 'undefined', t: 0 },
    { ev: 'publisher', n: 1, keys: ['store', 'barrier', 'client', 'halt', 'settle'], t: 0 },
  ], 'the factory call: loaded, the one option read, called, all in the same turn');
  assert.deepEqual(rows.slice(i + 1, i + 7).map(({ ev, on, k, t: turns }) => [ev, on, k, turns]), [
    ['get', 'publisherArgs', 'store', 0], ['get', 'publisherArgs', 'barrier', 0], ['get', 'publisherArgs', 'client', 0],
    ['get', 'publisherArgs', 'halt', 0], ['get', 'publisherArgs', 'settle', 0], ['get', 'opts', 'warn', 0],
  ], 'the factory reads its five members once, in order, and the build goes on in the same turn');
  assert.deepEqual(own(rows, 'publisherArgs').length, 5, 'nothing else is read from its argument');
  assert.ok(own(rows, 'publisherObj').some(([ev, k]) => ev === 'get' && k === 'flush'), 'the build flushes its publishes through it');
  assert.ok(!rows.some((r) => r.on === 'opts' && /^(publication|workspaces)$/.test(r.k)), 'no engine wiring member is read on today\'s route');
});

test('today\'s route makes its configuration runtime with its one argument, no view and no scope, its five parts read in the same turn', { skip }, (t) => {
  const rows = replay(t, 'configuration-create-401');
  const i = at(rows, 'runtime');
  assert.deepEqual(rows[i], { ev: 'runtime', n: 1, keys: ['spec', 'sdk', 'provision', 'opts', 'appUniqueName'], t: 0 }, 'one argument: no view, no scope');
  assert.deepEqual(rows.slice(i + 1, i + 6).map(({ ev, on, k, t: turns }) => [ev, on, k, turns]), [
    ['get', 'parts', 'spec', 0], ['get', 'parts', 'sdk', 0], ['get', 'parts', 'provision', 0], ['get', 'parts', 'opts', 0], ['get', 'parts', 'appUniqueName', 0],
  ], 'its parts read once, in order, in the same turn');
  assert.equal(own(rows, 'parts').length, 5, 'nothing else is read from its parts');
  let j = i - 1;
  while (j > 0 && rows[j].on !== 'opts') j -= 1;
  assert.deepEqual(rows.slice(j, i).map(({ ev, on, k, t: turns }) => [ev, on, k, turns]), [
    ['get', 'opts', 'warn', 0], ['get', 'spec', 'forms', 0], ['get', 'publisherObj', 'routeStored', 1], ['get', 'spec', 'environmentVariables', 0],
    ['get', 'spec', 'environmentVariables', 0], ['get', 'spec', 'app', 0], ['get', 'spec', 'app', 0], ['get', 'spec', 'app', 0],
  ], 'from the publisher\'s making to the runtime\'s: no option read, the same reads and turns');
});


// The publisher's `flush` has no added turn: each flush is timed from its call to its settle, and the first reads its body makes of
// the run's barrier (its routed tables) and store (the owed groups) are counted in microtasks from that call (a turn added before
// the table loop, or before a table's publish is handed to the coverage protocol, shows here; the settle alone cannot show the
// first, as the chain's own promise resolution overlaps it). After the store's reads the publish waits on the wire (64: capped).
// This build asks for its table twice, and each ask publishes; a flush with nothing routed is held by its own scenario below.
const flushesOf = (rows) => {
  const flushes = [];
  for (let i = rows.findIndex((r) => r.ev === 'flush'); i >= 0; i = rows.findIndex((r, j) => j > i && r.ev === 'flush')) {
    const end = rows.findIndex((r, j) => j > i && r.ev === 'flushed');
    assert.ok(end > i, 'each flush settles');
    flushes.push(rows.slice(i, end + 1).map(({ ev, on, k, t: turns }) => [ev, on, k, turns].filter((x) => x !== undefined)));
  }
  return flushes;
};
test('today\'s route flushes through its managed table publisher with no added turn: its body\'s first reads and its settle in the same microtasks', { skip }, (t) => {
  const publishing = [['flush', 0], ['inFlush', 'barrier', 'routedTables', 1], ...Array(5).fill(['inFlush', 'store', 'snapshot', 0]), ['flushed', 64]];
  assert.deepEqual(flushesOf(replay(t, 'form-declared-published')), [publishing, publishing], 'two flushes that each publish the table, turn for turn');
});

test('today\'s route settles a flush with no table routed in the same few microtasks, with no read of the barrier or the store', { skip }, (t) => {
  assert.deepEqual(flushesOf(replay(t, 'web-resource-new')), [[['flush', 0], ['flushed', 5]]], 'one flush with nothing routed, turn for turn');
});