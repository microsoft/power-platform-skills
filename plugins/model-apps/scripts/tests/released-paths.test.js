'use strict'; // @test area=architecture layer=unit kind=pin
// The files kept at paths released versions told makers and agents to run or read (helpers/released-paths.js): each is there, is no more
// than a re-export of its one module — so there is one implementation and one module instance — and gives an importer, CommonJS or ES
// module, exactly that module's exports. The guard itself goes red on a missing file, a file that grew logic, and a wrong module.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { KEPT_FOR_RELEASED, keptFindings } = require('./helpers/released-paths.js');

const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

test('every file kept for a released path is there and holds nothing but a re-export of its module', () => {
  assert.ok(KEPT_FOR_RELEASED.length > 0);
  assert.deepEqual(keptFindings(PLUGIN_ROOT), []);
});

test('a kept file gives the module\'s own exports to require and to an ES module import', async () => {
  for (const k of KEPT_FOR_RELEASED) {
    const kept = require(path.join(PLUGIN_ROOT, ...k.path.split('/')));
    const real = require(path.join(PLUGIN_ROOT, ...k.module.split('/')));
    assert.deepEqual(Object.keys(kept), Object.keys(real), k.path);
    for (const name of Object.keys(real)) assert.equal(kept[name], real[name], `${k.path} ${name}`);
    const ns = await import(pathToFileURL(path.join(PLUGIN_ROOT, ...k.path.split('/'))).href);
    assert.deepEqual(Object.keys(ns).filter((n) => n !== 'default' && n !== 'module.exports').sort(), Object.keys(real).sort(), `${k.path} (import)`);
  }
});

test('the guard goes red on a missing kept file, one that grew logic, and one that re-exports another module', () => {
  const root = makeTempDir('released-paths-');
  const write = (rel, text) => {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  };
  write('scripts/host/x.js', 'module.exports = { a: 1, b: 2 };\n');
  write('scripts/host/y.js', 'module.exports = { a: 1, b: 2 };\n');
  const list = [{ path: 'scripts/lib/x.js', module: 'scripts/host/x.js', use: 'run', where: 'README.md' }];
  const thin = "#!/usr/bin/env node\n'use strict';\n// why\nconst { a, b } = require('../host/x.js');\n\nmodule.exports = {\n  a,\n  b,\n};\n";

  assert.match(keptFindings(root, list).join('\n'), /scripts\/lib\/x\.js: missing/);
  write('scripts/lib/x.js', thin);
  assert.deepEqual(keptFindings(root, list), []);
  write('scripts/lib/x.js', thin.replace('module.exports', "if (process.argv[2]) console.log('x');\nmodule.exports"));
  assert.match(keptFindings(root, list).join('\n'), /holds code beyond/);
  write('scripts/lib/x.js', thin.replace('module.exports = {\n  a,\n  b,\n};', 'module.exports = { ...require(\'../host/x.js\') };'));
  assert.match(keptFindings(root, list).join('\n'), /holds code beyond/);
  write('scripts/lib/x.js', thin.replace('../host/x.js', '../host/y.js'));
  assert.match(keptFindings(root, list).join('\n'), /requires \.\.\/host\/y\.js, not scripts\/host\/x\.js/);
  write('scripts/lib/x.js', thin.replace('  b,\n};', '};'));
  assert.match(keptFindings(root, list).join('\n'), /exports other names/);
});
