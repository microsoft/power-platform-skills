'use strict'; // @test area=architecture layer=unit kind=guard
// The third-party notices of the vendored SDK (scripts/_vendor-build/notices.js). The SDK's files are minified without comments, so
// this file is the only place where the licenses of the packages inside them reach a maker's machine.
//
// What is in the bundle is known only to the bundler, so the build reads it from its own list of inputs and records it
// (`bundledPackages`); a rebuild with --check compares that record. Here the committed file is held to the record, and the reading of
// the inputs and its refusals are tested on packages made for it.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { packageRoots, bundledPackages, noticesText, noticesRecord } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/notices.js');

const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');

test('the committed notices give the license text of every package the build bundled, at the version it was built from', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8'));
  const text = fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.notices.txt'), 'utf8');
  // `<rule>\n<name> <version> (<license>)\n<rule>\n\n<text>`
  const sections = text.split(/^={80}\n(.+)\n={80}\n/m).slice(1);
  const found = {};
  for (let i = 0; i < sections.length; i += 2) {
    const [, name, version, license] = /^(\S+) (\S+) \((.+)\)$/.exec(sections[i]);
    found[`${name}@${version}`] = license;
    assert.match(sections[i + 1], /copyright/i, `${name}: a copyright line`);
    assert.match(sections[i + 1], license === 'MIT' ? /Permission is hereby granted[\s\S]*WITHOUT WARRANTY/ : /Redistributions? (?:and use )?[\s\S]*AS IS/i, `${name}: the terms`);
  }
  assert.ok(Object.keys(found).length > 0);
  assert.deepEqual(found, provenance.bundledPackages);
  const installed = Object.entries(provenance.thirdPartyPackages).map(([name, version]) => `${name}@${version}`);
  assert.deepEqual(Object.keys(found).filter((one) => !installed.includes(one)), [], 'each comes from the folder of packages the build was given');
});

function install(root, name, manifest, files) {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.2.3', license: 'MIT', ...manifest }));
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  return dir;
}
const metafile = (...inputs) => ({ inputs: Object.fromEntries(inputs.map((input) => [input, {}])) });

test('the packages are read from the bundler\'s inputs: scoped and nested ones, once each, and none for a stub or a workspace source', () => {
  const root = makeTempDir('vendor-notices-');
  const at = (...parts) => path.join(root, ...parts);
  assert.deepEqual(packageRoots([
    metafile('deps/node_modules/@scope/one/lib/a.js', 'deps/node_modules/@scope/one/lib/b.js', 'stub:react-is', 'packages/sdk/src/index.ts'),
    metafile('deps\\node_modules\\two\\index.js', 'deps/node_modules/two/node_modules/three/index.js'),
  ], root), [at('deps/node_modules/@scope/one'), at('deps/node_modules/two'), at('deps/node_modules/two/node_modules/three')]);
});

test('each package comes with every legal text it ships, and with nothing else', () => {
  const root = makeTempDir('vendor-notices-');
  install(root, 'zeta', { license: 'BSD-3-Clause' }, { 'LICENSE.md': '\ufeffTerms\r\nof zeta\r\n', NOTICE: 'Made by zeta\n', '_copyObject.js': 'code', 'license.js': 'code' });
  install(root, '@scope/alpha', {}, { license: 'Terms of alpha\n' });
  const packages = bundledPackages([metafile('node_modules/zeta/a.js', 'node_modules/@scope/alpha/a.js')], root);
  assert.deepEqual(noticesRecord(packages), { '@scope/alpha@1.2.3': 'MIT', 'zeta@1.2.3': 'BSD-3-Clause' });
  assert.deepEqual(packages.map((p) => p.texts), [['Terms of alpha'], ['Terms\nof zeta', 'Made by zeta']]);
  const text = noticesText(packages);
  assert.ok(text.indexOf('Terms of alpha') < text.indexOf('Terms\nof zeta\n\nMade by zeta\n') && !text.includes('code'));
});

test('a package without a license text, or under a license nobody has read, refuses the build by name', () => {
  for (const [what, manifest, files, said] of [
    ['no license file', {}, { NOTICE: 'a notice alone' }, /one@1\.2\.3: it ships no license text/],
    ['an empty license file', {}, { LICENSE: ' \n' }, /one@1\.2\.3: it ships no license text/],
    ['another license', { license: 'GPL-3.0' }, { LICENSE: 'Terms' }, /one@1\.2\.3: its license "GPL-3\.0" is not one a maintainer has read/],
    ['no license field', { license: undefined }, { LICENSE: 'Terms' }, /one@1\.2\.3: its license undefined is not one/],
    ['no version', { version: undefined }, { LICENSE: 'Terms' }, /names no package and version/],
  ]) {
    const root = makeTempDir('vendor-notices-');
    install(root, 'one', manifest, files);
    assert.throws(() => bundledPackages([metafile('node_modules/one/index.js')], root), said, what);
  }
});
