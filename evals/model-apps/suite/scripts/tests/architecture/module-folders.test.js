'use strict'; // @test area=architecture layer=unit kind=guard
// Every folder of modules at the plugin's top level holds a small package.json that says "CommonJS, look no further".
// WHY, twice over. Node decides what a `.js` file is from the nearest package.json ABOVE it:
//   - A marketplace install lies below the maker's home folder. A home folder (or any folder above the install) with a
//     package.json of `"type": "module"` made every command and hook stop with "require is not defined in ES module scope".
//   - Node 22 walks up again for every module and does not remember where it found none, so an install ten folders deep
//     cost about 24,000 failed file lookups per build (seen on 22.24). Tracking: https://github.com/nodejs/node/issues/60397
// The files are in the folders, not in the plugin root: a host or npm may read a package.json there as the plugin's own.
// See https://nodejs.org/api/packages.html#determining-module-system
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXPECTED = { private: true, type: 'commonjs' };

const holdsModules = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((entry) => (entry.isDirectory()
  ? entry.name !== 'node_modules' && holdsModules(path.join(dir, entry.name))
  : /\.c?js$/.test(entry.name)));

test('every top folder with modules says that they are CommonJS, and the plugin root says nothing', () => {
  const top = fs.readdirSync(PLUGIN_ROOT, { withFileTypes: true });
  assert.deepEqual(top.filter((e) => e.isFile() && /^package\.json$|\.[cm]?js$/.test(e.name)).map((e) => e.name), [],
    'no module and no package.json lies in the plugin root itself');
  const folders = top.filter((e) => e.isDirectory() && holdsModules(path.join(PLUGIN_ROOT, e.name))).map((e) => e.name);
  for (const known of ['engine', 'hooks', 'scripts']) assert.ok(folders.includes(known), `${known}/ was looked at`);
  const wrong = folders.filter((name) => {
    try { assert.deepEqual(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, name, 'package.json'), 'utf8')), EXPECTED); return false; } catch { return true; }
  });
  assert.deepEqual(wrong, [], `these folders hold modules and need a package.json of exactly ${JSON.stringify(EXPECTED)}`);
  // The nearest one counts, so one further down must not say otherwise (scripts/_vendor-build has its own, without a type).
  const nested = fs.readdirSync(PLUGIN_ROOT, { recursive: true }).filter((file) => path.basename(file) === 'package.json' && !file.includes('node_modules'));
  assert.deepEqual(nested.filter((file) => JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8')).type === 'module'), [], 'no package.json below says "module"');
});
