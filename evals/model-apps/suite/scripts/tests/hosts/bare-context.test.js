'use strict'; // @test area=hosts layer=unit kind=behaviour
// helpers/bare-context.js loads CommonJS files into a V8 context with no Node globals. These tests prove the
// harness is honest in both directions: a pure module runs (with its relative requires and JSON), and a
// module that reaches for Node — a built-in, `process`, `Buffer` — fails instead of quietly working.
const { makeTempDir } = require('../helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBare, BareRequireError } = require('../helpers/bare-context');

function files(map) {
  const root = makeTempDir('bare-context-');
  const out = {};
  for (const [rel, text] of Object.entries(map)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    out[rel] = abs;
  }
  return out;
}

test('a pure module runs, with its relative requires, a folder index and JSON', () => {
  const f = files({
    'pure/index.js': "const { add } = require('./math'); const limits = require('./limits.json'); const s = require('./sub'); const self = this === exports; module.exports = (x) => ({ sum: add(x, limits.step), tag: s.tag, self });",
    'pure/math.js': 'exports.add = (a, b) => a + b;',
    'pure/limits.json': '{ "step": 2 }',
    'pure/sub/index.js': "module.exports = { tag: 'sub' };",
  });
  const { exports } = loadBare({ files: Object.values(f), entry: f['pure/index.js'] });
  // The result was built in another realm: compare its data, not its prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(exports(40))), { sum: 42, tag: 'sub', self: true });
});

test('a module that requires a Node built-in, or a file outside the set, fails', () => {
  const f = files({ 'a.js': "module.exports = require('fs').readFileSync;", 'b.js': "require('./c');", 'c.js': '' });
  assert.throws(() => loadBare({ files: [f['a.js']] }), (e) => e instanceof BareRequireError && e.request === 'fs');
  assert.throws(() => loadBare({ files: [f['b.js']] }), (e) => e instanceof BareRequireError && e.request === './c');
});

test('process, Buffer, timers and URL are absent unless the caller injects them', () => {
  const f = files({
    'p.js': 'module.exports = () => process.env.HOME;',
    'b.js': "module.exports = () => Buffer.from('x');",
    'g.js': 'module.exports = () => [typeof process, typeof Buffer, typeof setTimeout, typeof URL, typeof TextEncoder, typeof globalThis.require, typeof globalThis.module].join();',
  });
  assert.throws(() => loadBare({ files: [f['p.js']] }).exports(), (e) => e.name === 'ReferenceError' && /process/.test(e.message));
  assert.throws(() => loadBare({ files: [f['b.js']] }).exports(), (e) => e.name === 'ReferenceError' && /Buffer/.test(e.message));
  assert.equal(loadBare({ files: [f['g.js']] }).exports(), 'undefined,undefined,undefined,undefined,undefined,undefined,undefined');
  const injected = loadBare({ files: [f['p.js']], globals: { process: { env: { HOME: '/h' } } } });
  assert.equal(injected.exports(), '/h');
});

test('each module is evaluated once, so a shared dependency is the same object to both requirers', () => {
  const f = files({
    'main.js': "module.exports = require('./x') === require('./y').x;",
    'x.js': 'module.exports = {};',
    'y.js': "exports.x = require('./x');",
  });
  assert.equal(loadBare({ files: Object.values(f), entry: f['main.js'] }).exports, true);
});
