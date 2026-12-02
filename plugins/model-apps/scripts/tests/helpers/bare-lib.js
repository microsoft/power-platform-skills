'use strict';
// Loads a scripts/lib module and everything it reaches into a bare V8 realm (helpers/bare-context.js), for a test that shows a
// library gate's decision runs with no Node: no async context above all, since scripts/host/ambient-context.js still finds no
// `node:async_hooks` there (its require is left as it is, and the realm refuses it).
//
// The library modules are not engine-pure: their closures name Node built-ins for work no gate decision does (files, child
// processes, a token cache). So each such require is answered with a stub that loads but throws BARE_NODE_API on any use: a
// gate decision that touched one fails the test instead of passing on Node's back. `node:crypto` is the one exception, answered
// with the engine's own plain-JavaScript SHA-256 (engine/support/sha256.js, byte-identical to Node's) and a counter for
// randomUUID and randomBytes, because the gates hash the bodies they screen: a host offers a hash port, never Node's module.
//
//   const { exports, load } = loadLibBare(path.join(PLUGIN, 'scripts', 'lib', 'configuration-transport.js'));

const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('./bare-context.js');

const PLUGIN = path.join(__dirname, '..', '..', '..');
const SHIMS = path.join(__dirname, '__bare-node__');
const SHA256 = path.join(PLUGIN, 'engine', 'support', 'sha256.js');
const KEPT = new Set(['node:async_hooks']);

// The relative-require closure of `entry`: the files a bare realm must be handed (lazy requires inside functions included).
function closureOf(entry) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, req] of fs.readFileSync(file, 'utf8').matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
      const base = path.resolve(path.dirname(file), req);
      const hit = [base, `${base}.js`, path.join(base, 'index.js')].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
      if (hit) walk(hit);
    }
  };
  walk(entry);
  return [...seen];
}

const STUB = `
const stub = (name) => new Proxy(function () {}, {
  get: (t, p) => (p === 'then' || typeof p === 'symbol' ? undefined : stub(name + '.' + String(p))),
  apply: () => { throw Object.assign(new Error('bare realm: ' + name + ' is a Node API this host does not offer'), { code: 'BARE_NODE_API' }); },
  construct: () => { throw Object.assign(new Error('bare realm: ' + name + ' is a Node API this host does not offer'), { code: 'BARE_NODE_API' }); },
});
`;

const relative = (from, to) => {
  const r = path.relative(path.dirname(from), to).split(path.sep).join('/');
  return r.startsWith('.') ? r : `./${r}`;
};

function shimSource(file, name) {
  if (name !== 'crypto') return `'use strict';${STUB}module.exports = stub('node:${name}');\n`;
  return `'use strict';${STUB}
const { sha256Hex } = require('${relative(file, SHA256)}');
let uuids = 0;
let bytesDrawn = 0;
const own = {
  createHash(alg) {
    if (alg !== 'sha256') throw new Error('bare realm: only sha256 is offered');
    let text = '';
    const h = { update(d) { text += String(d); return h; }, digest(enc) { if (enc !== 'hex') throw new Error('bare realm: hex digests only'); return sha256Hex(text); } };
    return h;
  },
  randomUUID() { uuids += 1; return '00000000-0000-4000-8000-' + String(uuids).padStart(12, '0'); },
  // The library's workflow-effect kit mints its dispatch token from sixteen bytes (scripts/host/node/entropy.js): a counter's, so
  // two tokens differ, as the UUIDs above do.
  randomBytes(n) { bytesDrawn += 1; const out = new Uint8Array(n); for (let i = 0; i < n; i += 1) out[i] = (bytesDrawn >> (8 * (i % 4))) & 0xff; return out; },
};
// A host may offer its own hash port (globalThis.bareHostCrypto, see loadLibBare's host argument): every call then goes there.
module.exports = typeof bareHostCrypto === 'object' && bareHostCrypto ? bareHostCrypto : new Proxy(own, { get: (t, p) => (p in t ? t[p] : stub('node:crypto.' + String(p))) });
`;
}

// `host`: globals the realm is given (e.g. `{ Buffer, bareHostCrypto }` for a closure that hashes bytes at load); none by default.
function loadLibBare(entry, extra = [], host = {}) {
  const real = [...new Set([...closureOf(entry), ...closureOf(SHA256), ...extra.flatMap((f) => closureOf(f))])];
  const virtual = new Map();
  const shimOf = (request) => {
    const name = request.replace(/^node:/, '');
    const file = path.join(SHIMS, `${name}.js`);
    if (!virtual.has(file)) virtual.set(file, shimSource(file, name));
    return file;
  };
  const rewrite = (file, source) => source.replace(/require\(\s*'([^.'][^']*)'\s*\)/g, (whole, request) => (KEPT.has(request) ? whole : `require('${relative(file, shimOf(request))}')`));
  const sources = new Map(real.map((f) => [f, rewrite(f, fs.readFileSync(f, 'utf8'))]));
  for (const [file, text] of virtual) sources.set(file, text);
  return loadBare({ files: [...sources.keys()], entry, globals: host, readFile: (file) => sources.get(file) });
}

module.exports = { loadLibBare, closureOf, PLUGIN };
