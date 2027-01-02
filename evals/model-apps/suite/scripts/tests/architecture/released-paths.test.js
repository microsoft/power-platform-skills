'use strict'; // @test area=architecture layer=unit kind=pin
// The files kept at paths released versions told makers and agents to run or read (helpers/released-paths.js): each is there, is no more
// than `module.exports = require(<its module>)` — so there is one implementation and ONE export object — and gives an importer, CommonJS
// or ES module, exactly that module's exports. Released, these paths were the modules themselves, so a caller that replaced a member
// through one (a preload stubbing a gate, say) changed what the plugin's own scripts ran; it still does. The guard itself goes red on a
// missing file, a file that grew logic or copies the export object, and a wrong module.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { KEPT_FOR_RELEASED, keptFindings } = require('../helpers/released-paths.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);

test('every file kept for a released path is there and holds nothing but a re-export of its module', () => {
  assert.ok(KEPT_FOR_RELEASED.length > 0);
  assert.deepEqual(keptFindings(PLUGIN_ROOT), []);
});

const named = (ns) => Object.keys(ns).filter((n) => n !== 'default' && n !== 'module.exports').sort();

test('a kept file IS its module\'s export object, to require and to an ES module import', async () => {
  for (const k of KEPT_FOR_RELEASED) {
    const keptFile = path.join(PLUGIN_ROOT, ...k.path.split('/'));
    const moduleFile = path.join(PLUGIN_ROOT, ...k.module.split('/'));
    assert.equal(require(keptFile), require(moduleFile), `${k.path} is not the export object of ${k.module}`);
    const keptNs = await import(pathToFileURL(keptFile).href);
    const moduleNs = await import(pathToFileURL(moduleFile).href);
    assert.equal(keptNs.default, require(moduleFile), `${k.path} (import default)`);
    assert.deepEqual(named(keptNs), named(moduleNs), `${k.path} (import names)`);
  }
});

// A fresh process, so nothing this test file loaded is shared: a member replaced through the OLD path is what the plugin's own command
// line runs. list-dataverse-operations.js takes exitIfDataverseOperationsDisabled from scripts/host/feature-flags.js; released, the same
// preload through scripts/lib/feature-flags.js printed its marker and exited 23 with the flag off, and so it must now. Then the same for
// every kept path: a member set through it is seen through its module, in that order and the other.
test('a member replaced through a kept path is the member the plugin\'s own code runs, in a fresh process', () => {
  const dir = makeTempDir('released-paths-witness-');
  const preload = path.join(dir, 'probe.cjs');
  fs.writeFileSync(preload, [
    `require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'lib', 'feature-flags.js'))})`,
    '  .exitIfDataverseOperationsDisabled = () => {',
    "    process.stdout.write('observed released import\\n');",
    '    process.exit(23);',
    '  };',
    '',
  ].join('\n'));
  const env = { ...process.env, GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '0' };
  const run = spawnSync(process.execPath, ['-r', preload, path.join('scripts', 'list-dataverse-operations.js')], { cwd: PLUGIN_ROOT, env, encoding: 'utf8' });
  assert.deepEqual({ status: run.status, stdout: run.stdout, stderr: run.stderr }, { status: 23, stdout: 'observed released import\n', stderr: '' });

  const pairs = KEPT_FOR_RELEASED.map((k) => [path.join(PLUGIN_ROOT, ...k.path.split('/')), path.join(PLUGIN_ROOT, ...k.module.split('/'))]);
  const probe = spawnSync(process.execPath, ['-e', [
    'const pairs = JSON.parse(process.argv[1]);',
    'const seen = pairs.map(([kept, mod]) => {',
    "  require(kept).__keptProbe = 'old'; const a = require(mod).__keptProbe;",
    "  require(mod).__keptProbe = 'new'; const b = require(kept).__keptProbe;",
    '  return [a, b];',
    '});',
    'process.stdout.write(JSON.stringify(seen));',
  ].join('\n'), JSON.stringify(pairs)], { cwd: PLUGIN_ROOT, env: process.env, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout), pairs.map(() => ['old', 'new']));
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
  const thin = "#!/usr/bin/env node\n'use strict';\n// why\nmodule.exports = require('../host/x.js');\n";

  assert.match(keptFindings(root, list).join('\n'), /scripts\/lib\/x\.js: missing/);
  write('scripts/lib/x.js', thin);
  assert.deepEqual(keptFindings(root, list), []);
  write('scripts/lib/x.js', thin.replace('module.exports', "if (process.argv[2]) console.log('x');\nmodule.exports"));
  assert.match(keptFindings(root, list).join('\n'), /holds code beyond/);
  // A copy of the export object — spread, or the names written out — is a second object a replaced member does not reach.
  write('scripts/lib/x.js', thin.replace("module.exports = require('../host/x.js');", "module.exports = { ...require('../host/x.js') };"));
  assert.match(keptFindings(root, list).join('\n'), /holds code beyond/);
  write('scripts/lib/x.js', thin.replace("module.exports = require('../host/x.js');", "const { a, b } = require('../host/x.js');\nmodule.exports = { a, b };"));
  assert.match(keptFindings(root, list).join('\n'), /holds code beyond/);
  write('scripts/lib/x.js', thin.replace('../host/x.js', '../host/y.js'));
  assert.match(keptFindings(root, list).join('\n'), /requires \.\.\/host\/y\.js, not scripts\/host\/x\.js/);
});
