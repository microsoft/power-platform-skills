'use strict';
// The vendored SDK core (scripts/vendor/cds-maker-sdk.v2.core.cjs, with the compatibility entry engine/transport/sdk-facade.js as host/sdk-bundle.js runs it) in a bare V8 realm (helpers/bare-commonjs.js), set up with the least that makes it load
// and compile a generative page. Each piece below was found by running the bundle in the realm without it and reading what failed: the bundle
// reaches for these at LOAD time, or on the page compile-and-push path.
//
// Written in the language and evaluated IN the realm (stand-ins — no host capability behind them):
//   process      `{ env: {} }`. The bundle reads `process.env.SETTINGS_FALLBACK_REGION` from a settings module evaluated at load.
//   console      no-op methods.
//   window, navigator  the headless `window` the core expects a host to install before load (listeners, `location`,
//                animation frames, `navigator`). Under Node the adapters file (cds-maker-sdk.node.cjs) installs it; the realm has no adapters.
//   crypto       the Web Crypto global's `randomUUID` and `getRandomValues`, over a fixed linear congruential stream: the SDK mints the ids of the rows
//                a page push creates with `globalThis.crypto.randomUUID()`. A real host must supply ENTROPY here (an embedder of V8 for the web has
//                `crypto.getRandomValues`); this stand-in is deterministic, which a comparison wants.
//   workspace storage  in memory (MEMORY_STORAGE below), for `createMakerSdk({ workspaceStorage })`.
// The core requires no module at all (the Node file store and the compiler loader are in the adapters file), so the realm offers none.
// Handed in by the host (each a capability, listed by the realm as `injected`):
//   setTimeout, clearTimeout, setInterval, clearInterval — the SDK's waits use them.
//   URL — the SDK parses each connection's instance URL with the host's WHATWG URL (a global the core expects its host to supply).
//   The HTTP client and the TypeScript compiler are passed to createMakerSdk as arguments (ports), not globals.
// Not reached: require('util') (lodash's probe is behind a check that fails closed without a Node module object), require('typescript') (the SDK
// asks for its compiler through `typescript`), Buffer / TextEncoder / atob / btoa (the bundle falls back to its own UTF-8 and base64 code).
const fs = require('node:fs');
const path = require('node:path');
const { createBareRealm, PLUGIN } = require('./bare-commonjs.js');

const BUNDLE = 'scripts/vendor/cds-maker-sdk.v2.core.cjs';
const COMPAT = 'engine/transport/sdk-facade.js';
// The modules the compat entry requires (the push result it hands back, in the shape the plugin reads, and its reader).
const PUSH_RESULT = 'engine/transport/push-result.js';
const PUSH_RESULT_READING = 'engine/transport/push-result-reading.js';
// The typed-outcome mark the push result sets on each SDK it makes, whose home is the contract (one symbol for every reader).
const TYPED_OUTCOMES = 'engine/contract/typed-outcomes.js';
// And the request scope (a run's write authority on a request's options), which it keeps on each copy of a request's options it makes.
const REQUEST_SCOPE = 'engine/context/request-scope.js';
// And the request port it attaches to each SDK (the engine's own requests sent with the SDK's request call).
const REQUEST_PORT = 'engine/transport/request-port.js';
// And the write-outcome reader it binds to each failure it raises (the SDK's typed outcome), with the lost-answer mark it reads.
const WRITE_OUTCOME = 'engine/transport/write-outcome.js';
const ANSWER_EVIDENCE = 'engine/transport/answer-evidence.js';
// And the families it groups each view's members by (the SDK's own placement of each member), which it and the session require at load.
const SDK_FAMILIES = 'engine/support/sdk-families.js';
// And the SDK session (the raw client, the worded transport, the lifetime and the views it lays out), which it requires at the first SDK
// made, with every module the session requires: the decorations it also holds, and theirs.
const SESSION = [
  'engine/transport/sdk-session.js', 'engine/transport/dataverse-shim.js', 'engine/support/page-nesting.js', 'engine/transport/collection-answers.js', 'engine/transport/app-header-writes.js',
  'engine/transport/stored-text-scrub.js', 'engine/transport/sensitive-configuration.js', 'engine/support/errors.js', 'engine/support/bytes.js',
  'engine/support/utf8.js', 'engine/codec/batch.js',
];
// What host/sdk-bundle.js does in Node, written for the realm: the retired SDK's call shape over the SDK core, with the realm's URL (handed in
// below: the SDK parses every connection's instance URL with the host's WHATWG URL) as the compat entry's parser.
const SHAPED = 'scripts/lib/sdk-bundle.bare.js';
const SHAPED_SDK = `
var core = require('../vendor/cds-maker-sdk.v2.core.cjs');
var compat = require('../../engine/transport/sdk-facade.js');
var parseUrl = function (text) { return new URL(text); };
module.exports = Object.assign({}, core, { createMakerSdk: compat.createMakerSdkFactory(core, { parseUrl: parseUrl }) });
`;

const BOOTSTRAP = `
delete globalThis.console;
var noop = function () {};
globalThis.process = { env: {} };
globalThis.console = { log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop };
globalThis.window = {
  addEventListener: noop,
  removeEventListener: noop,
  location: { href: 'https://host.local/', origin: 'https://host.local', search: '', pathname: '/' },
  requestAnimationFrame: function () { return 0; },
  cancelAnimationFrame: noop,
  navigator: { language: 'en-US', userAgent: 'bare-host' },
};
globalThis.navigator = globalThis.window.navigator;
(function () {
  var state = 1;
  function getRandomValues(bytes) {
    for (var i = 0; i < bytes.length; i += 1) { state = (Math.imul(state, 1103515245) + 12345) >>> 0; bytes[i] = state >>> 24; }
    return bytes;
  }
  function randomUUID() {
    var b = getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.from(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  globalThis.crypto = { getRandomValues: getRandomValues, randomUUID: randomUUID };
})();
`;

// The SDK's WorkspaceStorage, in memory: paths are arrays of segments; a "container" is a folder.
const MEMORY_STORAGE = `
module.exports = function memoryStorage(root) {
  var files = new Map();
  var dirs = new Set(['']);
  var key = function (parts) { return parts.join('/'); };
  var ensureParents = function (k) { var p = k.split('/'); for (var i = 0; i < p.length; i += 1) dirs.add(p.slice(0, i).join('/')); };
  return {
    getRoot: function () { return root; },
    readText: async function (parts) { var k = key(parts); return files.has(k) ? files.get(k) : null; },
    writeTextAtomic: async function (parts, text) { var k = key(parts); ensureParents(k); files.set(k, String(text)); },
    deleteFile: async function (parts) { files.delete(key(parts)); },
    deleteByPrefix: async function (parts) {
      var k = key(parts);
      for (var f of Array.from(files.keys())) if (f === k || f.startsWith(k + '/')) files.delete(f);
      for (var d of Array.from(dirs)) if (d === k || d.startsWith(k + '/')) dirs.delete(d);
    },
    ensureContainer: async function (parts) { var k = key(parts); ensureParents(k + '/x'); },
    exists: async function (parts) { var k = key(parts); return files.has(k) || dirs.has(k); },
  };
};
`;

/** The SDK bundle loaded in a fresh bare realm, with the stand-ins above, in the call shape the plugin runs it in (host/sdk-bundle.js). */
function bareSdkRealm() {
  const realm = createBareRealm({
    texts: {
      [BUNDLE]: fs.readFileSync(path.join(PLUGIN, BUNDLE), 'utf8'),
      [COMPAT]: fs.readFileSync(path.join(PLUGIN, COMPAT), 'utf8'),
      [PUSH_RESULT]: fs.readFileSync(path.join(PLUGIN, PUSH_RESULT), 'utf8'),
      [PUSH_RESULT_READING]: fs.readFileSync(path.join(PLUGIN, PUSH_RESULT_READING), 'utf8'),
      [TYPED_OUTCOMES]: fs.readFileSync(path.join(PLUGIN, TYPED_OUTCOMES), 'utf8'),
      [REQUEST_SCOPE]: fs.readFileSync(path.join(PLUGIN, REQUEST_SCOPE), 'utf8'),
      [REQUEST_PORT]: fs.readFileSync(path.join(PLUGIN, REQUEST_PORT), 'utf8'),
      [WRITE_OUTCOME]: fs.readFileSync(path.join(PLUGIN, WRITE_OUTCOME), 'utf8'),
      [ANSWER_EVIDENCE]: fs.readFileSync(path.join(PLUGIN, ANSWER_EVIDENCE), 'utf8'),
      [SDK_FAMILIES]: fs.readFileSync(path.join(PLUGIN, SDK_FAMILIES), 'utf8'),
      ...Object.fromEntries(SESSION.map((file) => [file, fs.readFileSync(path.join(PLUGIN, file), 'utf8')])),
      'memory-storage.js': MEMORY_STORAGE,
      [SHAPED]: SHAPED_SDK,
    },
    globals: { setTimeout, clearTimeout, setInterval, clearInterval, URL },
    builtins: {},
    bootstrap: BOOTSTRAP,
  });
  return { realm, sdk: realm.require(SHAPED), memoryStorage: realm.require('memory-storage.js') };
}

/** The same stand-ins, evaluated in Node's own realm — so Node and the bare realm run the same storage. */
function nodeMemoryStorage() {
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  Function('module', 'exports', MEMORY_STORAGE)(module, module.exports);
  return module.exports;
}

module.exports = { bareSdkRealm, nodeMemoryStorage, BUNDLE, COMPAT, BOOTSTRAP, MEMORY_STORAGE };
