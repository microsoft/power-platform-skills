'use strict';
// A strict realm laid out as the hosting worker's V8 is: what a bare-V8 proof (helpers/hosted-write-host.js,
// engine/tests/hosted-ports-conformance.test.js) runs the engine and its in-memory ports in.
//
//   - The realm is helpers/strict-realm.js's, mode 'throw': every global outside the ECMAScript allow-list is gone, `eval`,
//     `Function` and code from text are refused, and `Date.now()`, `new Date()`, `Math.random()` and the host's locale and
//     time zone throw in the code that reached for them.
//   - The globals it offers are exactly the hosting worker's (WORKER_GLOBALS), made of the realm's OWN objects by a bootstrap
//     that runs before the strip, so no prototype chain from them leads to Node: `window` (a `location` and a frozen
//     `navigator`), `navigator`, a frozen `process` that holds an empty `env`, a silent `console`, `setTimeout` and
//     `clearTimeout` (integer handles, on the hosted clock once `attach`ed), `URL` and `URLSearchParams` (the names only: they
//     throw, since the engine parses URLs through its url port), and `crypto` (`randomUUID`, `getRandomValues`, on the hosted
//     entropy). The worker has no `setInterval`, `queueMicrotask`, `fetch`, `AbortController`, `structuredClone`,
//     `performance` or `TextEncoder`, and neither has this realm. A read of an offered global is recorded (kind 'installed');
//     `trespass()` lists every OTHER event the realm recorded, which a proof requires to be empty.
//   - The engine is ONE bundle (scripts/host/bundle-engine.js) of the entries a proof names, so a mark one module stamps is the
//     mark another reads. A test helper written to run in the realm (helpers/hosted-ports.js, …) is evaluated there as a
//     CommonJS module whose `require` is made in the realm too: it answers only the bundled engine modules and the helpers
//     loaded before it, by the relative path the helper names them with.
// Nothing made in this (Node) realm is handed to code in the realm: a value from the test crosses through
// helpers/realm-copy.js, which builds the realm's own values.

const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
const { createStrictRealm } = require('./strict-realm.js');

const ENGINE_ROOT = path.resolve(PLUGIN_ROOT, 'engine');
const WORKER_GLOBALS = Object.freeze(['window', 'navigator', 'process', 'console', 'setTimeout', 'clearTimeout', 'URL', 'URLSearchParams', 'crypto']);

const BOOT = `(function () {
  'use strict';
  const freeze = Object.freeze;
  const bound = { clock: null, entropy: null };
  const need = (what) => { if (bound[what] === null) throw new TypeError('hosted realm: no ' + what + ' is attached behind this global yet'); return bound[what]; };
  const noop = function () {};
  const nameOnly = (name) => function () { throw new TypeError(name + ': offered by name only — the engine parses a URL through its url port'); };
  const navigator = freeze({ userAgent: 'hosted-v8', language: 'en-US' });
  const globals = freeze({
    window: freeze({
      location: freeze({ href: 'https://hosted-v8.invalid/' }),
      navigator,
      requestAnimationFrame: function requestAnimationFrame() { throw new TypeError('requestAnimationFrame: a hosting worker draws no frames'); },
    }),
    navigator,
    process: freeze({ env: freeze({}) }),
    console: freeze({ log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop }),
    setTimeout: function setTimeout(fn, ms) { return need('clock').setTimeout(fn, ms); },
    clearTimeout: function clearTimeout(id) { need('clock').clearTimeout(id); },
    URL: nameOnly('URL'),
    URLSearchParams: nameOnly('URLSearchParams'),
    crypto: freeze({
      randomUUID: function randomUUID() { return need('entropy').uuid(); },
      getRandomValues: function getRandomValues(array) {
        const bytes = need('entropy').bytes(array.length);
        for (let i = 0; i < bytes.length; i += 1) array[i] = bytes[i];
        return array;
      },
    }),
  });
  return freeze({ globals, attach: function attach(clock, entropy) { bound.clock = clock; bound.entropy = entropy; } });
})()`;

// The realm's module linker: a table per helper (a null-prototype realm object the test fills with realm values only) and a
// `require` made there, so a helper's `require.constructor` is the realm's refused Function, never Node's.
const LINK = `(function () {
  'use strict';
  const has = Object.prototype.hasOwnProperty;
  const apply = Reflect.apply;
  return Object.freeze({
    table: function table() { return Object.create(null); },
    link: function link(factory, table, name) {
      const module = { exports: {} };
      const require = function require(spec) {
        if (!apply(has, table, [spec])) throw new Error('hosted realm: ' + name + " cannot require '" + spec + "': only the bundled engine modules and the helpers loaded before it are here");
        return table[spec];
      };
      apply(factory, module.exports, [module.exports, require, module]);
      return module.exports;
    },
  });
})()`;

const bundles = new Map(); // JSON of the entries → bundleEngine's answer: bundling is most of a realm's cost, the realm is not
const requiresOf = (source) => [...new Set([...source.matchAll(/\brequire\('([^']+)'\)/g)].map((m) => m[1]))];
const line = (e) => `${e.kind} ${e.name} at ${e.file}:${e.line} (${e.owner})`;

/**
 * @param {{ entries?: Record<string, string> | null, helpers?: Record<string, string>, mutate?: ((code: string) => string) | null, root?: string }} options  `entries`: name → engine path
 *   (`'ports/cancel.js'`), bundled as one graph; `root`: the engine folder bundled (default the plugin's; a test that opens a
 *   hosting cell passes a copy from helpers/registered-engine.js); left out (null), the realm evaluates the hosted single script itself —
 *   `bundleEngine()` of engine/index.js, byte for byte what the worker is given — and `engine` is that script's completion value
 *   (the index's exports); `helpers`: name → a file in engine/tests/helpers, loaded in order.
 * @returns {{ realm: object, engine: Record<string, any>, bundle: { sha256: string, modules: object[] }, helpers: Record<string, any>,
 *   attach: (clock: object, entropy: object) => void, trespass: () => string[], globalsRead: () => string[] }}
 */
function createHostedRealm({ entries = null, helpers = {}, mutate = null, root = ENGINE_ROOT } = {}) {
  const realm = createStrictRealm({ mode: 'throw', bootstrap: BOOT });
  const key = JSON.stringify([root, entries]);
  if (!bundles.has(key)) bundles.set(key, entries === null ? bundleEngine({ root }) : bundleEngine({ root, entries }));
  // `mutate`: a negative control's edit of the bundled text (code → code), so a proof can show it catches a mutant; never cached.
  const bundle = mutate === null ? bundles.get(key) : { ...bundles.get(key), code: mutate(bundles.get(key).code) };
  const engine = realm.evaluate(bundle.code, { filename: 'hosted-engine.bundle.js', owner: 'engine', modules: bundle.modules });
  const linker = realm.evaluate(LINK, { filename: 'hosted-link.js', owner: 'harness' });
  const byFile = entries === null ? new Map([[path.join(root, 'index.js'), engine]])
    : new Map(Object.entries(entries).map(([name, rel]) => [path.join(root, ...rel.split('/')), engine[name]]));
  const loaded = {};
  for (const [name, file] of Object.entries(helpers)) {
    const abs = path.join(__dirname, file);
    const source = fs.readFileSync(abs, 'utf8');
    const table = linker.table();
    for (const spec of requiresOf(source)) {
      const target = byFile.get(path.resolve(path.dirname(abs), spec));
      if (target !== undefined) table[spec] = target;
    }
    // One line of wrapper before the source's first line, so a frame's line is the file's line.
    const factory = realm.evaluate(`(function (exports, require, module) {${source}\n})`, { filename: path.basename(abs), owner: 'harness' });
    loaded[name] = linker.link(factory, table, path.basename(abs));
    byFile.set(abs, loaded[name]);
  }
  return {
    realm,
    engine,
    bundle: { sha256: bundle.sha256, modules: bundle.modules },
    helpers: loaded,
    attach: (clock, entropy) => realm.boot.attach(clock, entropy),
    trespass: () => [...new Set(realm.events.filter((e) => e.kind !== 'installed').map(line)), ...realm.newGlobals().map((k) => `new global ${k}`)],
    globalsRead: () => [...new Set(realm.events.filter((e) => e.kind === 'installed').map((e) => e.name))].sort(),
  };
}

module.exports = { createHostedRealm, WORKER_GLOBALS, ENGINE_ROOT };
