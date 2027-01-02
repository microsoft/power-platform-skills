'use strict'; // @test area=architecture layer=unit kind=guard
// The leaf-alias ratchet. A leaf alias is a scripts/lib module whose whole body re-exports an engine module
//   'use strict';
//   // Moved to engine/contract/odata.js. This path keeps working for existing callers.
//   module.exports = require('../../engine/contract/odata.js');
// left at the old path of a module that moved into the engine. The ratchet records, per alias, which first-party
// module that is not a test (in this plugin, in PCF, and in their evaluation code) uses which exported member, and the
// list may only shrink. A host wrapper left at the old path of a moved module (more than the re-export, because it adds
// what only Node has) is named in the baseline with its reason, and its importers are recorded the same way. These
// fixtures break each rule once; architecture-ratchets.test.js holds the real tree to its baseline.
const { makeTempDir } = require('../helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('../helpers/architecture');

const ALIAS = "'use strict';\n// Moved to engine/contract/a.js. This path keeps working for existing callers.\nmodule.exports = require('../../engine/contract/a.js');\n";

// A repository with the plugin at plugins/model-apps, PCF beside it and the evaluation code at evals/; returns the
// plugin root.
function repo(files) {
  const top = makeTempDir('leaf-aliases-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(top, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return path.join(top, 'plugins', 'model-apps');
}

const BASE = {
  'plugins/model-apps/engine/contract/a.js': 'module.exports = { x: 1, y: 2, z: 3 };',
  'plugins/model-apps/scripts/lib/a.js': ALIAS,
  'plugins/model-apps/scripts/lib/u1.js': "const { x, y: why } = require('./a');\nmodule.exports = () => x + why;",
  'plugins/model-apps/scripts/lib/u2.js': "const a = require('./a.js');\nfunction f() { return a.z + a?.x + a['y']; }\nmodule.exports = f;",
  'plugins/model-apps/scripts/u3.js': "console.log(require('./lib/a').y);",
  'plugins/model-apps/hooks/h.js': "module.exports = require('../scripts/lib/a');",
  'plugins/model-apps/scripts/lib/u4.js': "const { x, ...rest } = require('./a');\nmodule.exports = { x, rest };",
  'plugins/model-apps/scripts/lib/quiet.js': "// require('./a') in a comment is not a use\nmodule.exports = \"require('./a')\";",
  'plugins/pcf/scripts/lib/p.js': "const { x } = require('../../../model-apps/scripts/lib/a');\nmodule.exports = x;",
  'evals/model-apps/lib/e.js': "const a = require('../../../plugins/model-apps/scripts/lib/a');\nmodule.exports = a.y;",
  'plugins/model-apps/scripts/tests/t.test.js': "require('../lib/a').z;",
  'plugins/pcf/scripts/tests/t.test.js': "require('../../../model-apps/scripts/lib/a').z;",
  'evals/model-apps/tests/t.test.js': "require('../../../plugins/model-apps/scripts/lib/a').z;",
};

const uses = (root, baseline) => Object.keys(arch.measures['leaf-aliases'](root, { baseline }).groups.uses).sort();

// Every ratchet's baseline, as --lower reads them all; the leaf-alias one with the declarations given.
function baselineFor(root, extra = {}) {
  const dir = makeTempDir('leaf-aliases-baselines-');
  for (const name of Object.keys(arch.measures)) {
    const declared = name === 'leaf-aliases' ? extra : {};
    const groups = arch.measures[name](root, { baseline: declared }).groups;
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ ...declared, groups }));
  }
  return dir;
}
const failure = (root, baselineDir) => arch.ratchetFailure('leaf-aliases', { root, baselineDir });
const write = (root, rel, text) => {
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};

test('an alias is found, with every importer that is not a test in both plugins and their evaluation code, and each member it uses', () => {
  const root = repo(BASE);
  const measured = arch.measures['leaf-aliases'](root);
  assert.deepEqual(Object.keys(measured.groups.aliases), ['scripts/lib/a.js -> engine/contract/a.js']);
  assert.deepEqual(uses(root), [
    'scripts/lib/a.js <- evals/model-apps/lib/e.js :: y',
    'scripts/lib/a.js <- hooks/h.js :: *',
    'scripts/lib/a.js <- plugins/pcf/scripts/lib/p.js :: x',
    'scripts/lib/a.js <- scripts/lib/u1.js :: x',
    'scripts/lib/a.js <- scripts/lib/u1.js :: y',
    'scripts/lib/a.js <- scripts/lib/u2.js :: x',
    'scripts/lib/a.js <- scripts/lib/u2.js :: y',
    'scripts/lib/a.js <- scripts/lib/u2.js :: z',
    'scripts/lib/a.js <- scripts/lib/u4.js :: *',
    'scripts/lib/a.js <- scripts/lib/u4.js :: x',
    'scripts/lib/a.js <- scripts/u3.js :: y',
  ]);
});

test('a variable holding the alias that is passed on whole counts as every member', () => {
  const root = repo({ ...BASE, 'plugins/model-apps/scripts/lib/u2.js': "const a = require('./a');\nmodule.exports = { a, z: a.z };" });
  assert.deepEqual(uses(root).filter((k) => k.includes('u2.js')), ['scripts/lib/a.js <- scripts/lib/u2.js :: *', 'scripts/lib/a.js <- scripts/lib/u2.js :: z']);
});

test('the recorded uses pass; a new importer or a new member fails and names it', () => {
  const root = repo(BASE);
  const baselineDir = baselineFor(root);
  assert.equal(failure(root, baselineDir), null);
  write(root, 'scripts/lib/u5.js', "module.exports = require('./a').x;");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*uses › scripts\/lib\/a\.js <- scripts\/lib\/u5\.js :: x/);
  fs.rmSync(path.join(root, 'scripts', 'lib', 'u5.js'));
  write(root, 'scripts/lib/u1.js', "const { x, y, z } = require('./a');\nmodule.exports = () => x + y + z;");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*uses › scripts\/lib\/a\.js <- scripts\/lib\/u1\.js :: z/);
  write(root, '../pcf/scripts/lib/p2.js', "module.exports = require('../../../model-apps/scripts/lib/a').y;");
  assert.match(failure(root, baselineDir), /uses › scripts\/lib\/a\.js <- plugins\/pcf\/scripts\/lib\/p2\.js :: y/);
});

test('planted: a literal module.require of an alias is a use like require; another object\'s .require is not', () => {
  const root = repo(BASE);
  const baselineDir = baselineFor(root);
  write(root, 'scripts/lib/u5.js', "module.exports = module.require('./a').x;");
  write(root, 'scripts/lib/u6.js', "const { z } = module.require('./a');\nconst a = module.require('./a.js');\nmodule.exports = [z, a.y];");
  write(root, 'scripts/lib/u7.js', "module.exports = loader.require('./a').x + x.module.require('./a').y;");
  assert.deepEqual(uses(root).filter((k) => /u[567]\.js/.test(k)), [
    'scripts/lib/a.js <- scripts/lib/u5.js :: x',
    'scripts/lib/a.js <- scripts/lib/u6.js :: y',
    'scripts/lib/a.js <- scripts/lib/u6.js :: z',
  ]);
  assert.match(failure(root, baselineDir), /got worse[\s\S]*uses › scripts\/lib\/a\.js <- scripts\/lib\/u5\.js :: x/);
});

test('an alias that holds anything but the re-export fails, and so does one with no comment saying why it remains', () => {
  const root = repo(BASE);
  const baselineDir = baselineFor(root);
  write(root, 'scripts/lib/a.js', `${ALIAS}module.exports.extra = 1;\n`);
  assert.match(failure(root, baselineDir), /got worse[\s\S]*impure › scripts\/lib\/a\.js/);
  write(root, 'scripts/lib/a.js', "'use strict';\nmodule.exports = require('../../engine/contract/a.js');\n");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*impure › scripts\/lib\/a\.js[\s\S]*no comment/);
});

test('a new alias fails until a move records it', () => {
  const root = repo({ ...BASE, 'plugins/model-apps/engine/contract/b.js': 'module.exports = {};' });
  const baselineDir = baselineFor(root);
  write(root, 'scripts/lib/b.js', ALIAS.replace(/a\.js/g, 'b.js'));
  write(root, 'scripts/lib/ub.js', "require('./b');");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*aliases › scripts\/lib\/b\.js -> engine\/contract\/b\.js/);
});

test('planted: the old path of a module moved to scripts/host/ is an alias recorded like one; one of a host adapter is not', () => {
  const root = repo({ ...BASE, 'plugins/model-apps/scripts/host/compose.js': 'module.exports = {};', 'plugins/model-apps/scripts/host/node/http.js': '' });
  const baselineDir = baselineFor(root);
  write(root, 'scripts/lib/compose.js', "'use strict';\n// Moved to scripts/host/compose.js. This path keeps working for existing callers.\nmodule.exports = require('../host/compose.js');\n");
  write(root, 'scripts/lib/uc.js', "require('./compose').x;");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*aliases › scripts\/lib\/compose\.js -> scripts\/host\/compose\.js/);
  write(root, 'scripts/lib/http.js', "'use strict';\n// Moved.\nmodule.exports = require('../host/node/http.js');\n");
  assert.deepEqual(Object.keys(arch.measures['leaf-aliases'](root).groups.aliases).filter((k) => k.includes('http')), []);
});

test('an alias with no importer left fails unless the baseline keeps it with the reason, and a stale keep is lowered', () => {
  const root = repo({
    'plugins/model-apps/engine/contract/a.js': 'module.exports = {};',
    'plugins/model-apps/scripts/lib/a.js': ALIAS,
    'plugins/model-apps/scripts/tests/t.test.js': "require('../lib/a');",
  });
  assert.match(failure(root, baselineFor(root)), /got worse[\s\S]*scripts\/lib\/a\.js has no importer left/);
  assert.equal(failure(root, baselineFor(root, { keep: { 'scripts/lib/a.js': 'PCF copies this path byte for byte' } })), null);
  assert.match(failure(root, baselineFor(root, { keep: { 'scripts/lib/a.js': ' ' } })), /got worse[\s\S]*keep › scripts\/lib\/a\.js[\s\S]*reason/);
  const baselineDir = baselineFor(root, { keep: { 'scripts/lib/a.js': 'a documented script path' } });
  write(root, 'scripts/lib/u.js', "require('./a').x;");
  const message = failure(root, baselineDir);
  assert.match(message, /got worse[\s\S]*uses › scripts\/lib\/a\.js <- scripts\/lib\/u\.js :: x/);
  assert.match(message, /improved[\s\S]*keep › scripts\/lib\/a\.js/);
  fs.rmSync(path.join(root, 'scripts', 'lib', 'u.js'));
  fs.rmSync(path.join(root, 'scripts', 'lib', 'a.js'));
  assert.match(failure(root, baselineDir), /improved[\s\S]*aliases › scripts\/lib\/a\.js -> engine\/contract\/a\.js: gone[\s\S]*keep › scripts\/lib\/a\.js/);
  arch.lowerBaselines({ root, baselineDir });
  const lowered = JSON.parse(fs.readFileSync(path.join(baselineDir, 'leaf-aliases.json'), 'utf8'));
  assert.deepEqual(lowered.keep, {});
  assert.deepEqual(lowered.groups.aliases, {});
});

test('a wrapper the baseline names has its importers recorded the same way; an unnamed one is not an alias', () => {
  const files = {
    ...BASE,
    'plugins/model-apps/scripts/lib/w.js': "const c = require('../../engine/contract/a.js');\nmodule.exports = { ...c, x: () => c.x };",
    'plugins/model-apps/scripts/lib/uw.js': "const { x } = require('./w');\nmodule.exports = x;",
  };
  const root = repo(files);
  assert.deepEqual(arch.measures['leaf-aliases'](root).groups.wrappers, {});
  assert.ok(!uses(root).some((k) => k.startsWith('scripts/lib/w.js')));
  const declared = { wrappers: { 'scripts/lib/w.js': 'adds the host URL parser to the contract it wraps' } };
  const measured = arch.measures['leaf-aliases'](root, { baseline: declared });
  assert.deepEqual(Object.keys(measured.groups.wrappers), ['scripts/lib/w.js -> engine/contract/a.js']);
  assert.ok(uses(root, declared).includes('scripts/lib/w.js <- scripts/lib/uw.js :: x'));
  const baselineDir = baselineFor(root, declared);
  assert.equal(failure(root, baselineDir), null);
  write(root, 'scripts/u6.js', "require('./lib/w').y;");
  assert.match(failure(root, baselineDir), /got worse[\s\S]*uses › scripts\/lib\/w\.js <- scripts\/u6\.js :: y/);
  assert.match(failure(root, baselineFor(root, { wrappers: { 'scripts/lib/w.js': '' } })), /got worse[\s\S]*wrappers › scripts\/lib\/w\.js[\s\S]*reason/);
});

test('--lower drops a use that is gone, keeps the named wrappers and kept aliases, and never records a new use', () => {
  const root = repo(BASE);
  const declared = { keep: {}, wrappers: {} };
  const baselineDir = baselineFor(root, declared);
  fs.rmSync(path.join(root, 'hooks', 'h.js'));
  write(root, 'scripts/lib/u5.js', "require('./a').x;");
  assert.match(failure(root, baselineDir), /improved[\s\S]*uses › scripts\/lib\/a\.js <- hooks\/h\.js :: \*: gone/);
  const report = arch.lowerBaselines({ root, baselineDir });
  assert.ok(report.some((line) => /leaf-aliases: uses › scripts\/lib\/a\.js <- scripts\/lib\/u5\.js :: x NOT added/.test(line)), report.join('\n'));
  const lowered = JSON.parse(fs.readFileSync(path.join(baselineDir, 'leaf-aliases.json'), 'utf8'));
  assert.ok(!('scripts/lib/a.js <- hooks/h.js :: *' in lowered.groups.uses));
  assert.ok(!('scripts/lib/a.js <- scripts/lib/u5.js :: x' in lowered.groups.uses));
  assert.deepEqual([lowered.keep, lowered.wrappers], [{}, {}]);
});

test('outside a repository laid out as plugins/<name>, only the plugin itself is read', () => {
  const top = makeTempDir('leaf-aliases-flat-');
  for (const [rel, text] of Object.entries({ 'engine/contract/a.js': '', 'scripts/lib/a.js': ALIAS, 'scripts/u.js': "require('./lib/a').x;" })) {
    fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
    fs.writeFileSync(path.join(top, rel), text);
  }
  assert.deepEqual(uses(top), ['scripts/lib/a.js <- scripts/u.js :: x']);
});
