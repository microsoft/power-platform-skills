'use strict';
// THE VENDOR BUILD NAMES THE SDK FROM THE SDK'S OWN CHECKOUT (scripts/_vendor-build/sdk-package.js).
//
// The build bundles an SDK that lives in another repository, and this repository is public. So the build's own files do not write
// that repository's names down: the SDK package's name (and with it the scope of its sibling packages) is read from the checkout's
// package.json when the build runs, the checkout is found through a variable named for what it is, and the banner the build writes
// into a bundle says what the file is without the package's name. These tests hold each of those, and that the names the build
// makes from a scope are the ones it would have matched had the scope been written out.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BUILD_DIR = path.resolve(__dirname, '..', '_vendor-build');
const { SDK_FOLDER, SCOPED_STUBS, THIRD_PARTY_STUBS, readSdkPackage, stubFilter, hostedRedirectFilter } = require('../_vendor-build/sdk-package.js');

// A folder laid out like an SDK checkout: the package's package.json and, when asked, the two built entries build.js looks for.
function checkout(packageJson, { entries = false } = {}) {
  const root = makeTempDir('vendor-build-names-');
  const pkg = path.join(root, ...SDK_FOLDER.split('/'));
  fs.mkdirSync(path.join(pkg, 'lib', 'node'), { recursive: true });
  if (packageJson !== undefined) fs.writeFileSync(path.join(pkg, 'package.json'), typeof packageJson === 'string' ? packageJson : JSON.stringify(packageJson));
  if (entries) for (const entry of ['index.js', 'node/index.js']) fs.writeFileSync(path.join(pkg, 'lib', ...entry.split('/')), 'module.exports = {};\n');
  return root;
}

// The build's own sources: what a maintainer edits. The lock file is npm's record of the public registry and node_modules is not committed.
const sources = () => fs.readdirSync(BUILD_DIR, { withFileTypes: true })
  .filter((entry) => entry.isFile() && (entry.name.endsWith('.js') || entry.name === 'package.json'))
  .map((entry) => ({ name: entry.name, text: fs.readFileSync(path.join(BUILD_DIR, entry.name), 'utf8') }));

test('the SDK package is named by the checkout: its name and scope are read from its package.json', () => {
  const root = checkout({ name: '@contoso/maker-sdk', version: '1.0.0' });
  const read = readSdkPackage(root);
  assert.deepEqual(read, { name: '@contoso/maker-sdk', scope: '@contoso', dir: path.join(root, ...SDK_FOLDER.split('/')) });
});

test('a checkout whose package has no scoped name is refused, naming the file and never guessing a scope', () => {
  const cases = {
    'no package.json': undefined,
    'not JSON': '{ name: ',
    'JSON null': 'null',
    'no name': { version: '1.0.0' },
    'a name that is not text': { name: 7 },
    'an unscoped name': { name: 'maker-sdk' },
    'a scope alone': { name: '@contoso/' },
    'a path under the name': { name: '@contoso/maker-sdk/node' },
    'an upper-case scope': { name: '@Contoso/maker-sdk' },
  };
  for (const [label, packageJson] of Object.entries(cases)) {
    const root = checkout(packageJson);
    assert.throws(() => readSdkPackage(root), (error) => error instanceof Error && error.message.includes(path.join(root, ...SDK_FOLDER.split('/'), 'package.json')), label);
  }
});

test('the stub filter is the SDK scope joined to each stubbed sibling, plus the third-party stubs, whole names and their subpaths only', () => {
  const filter = stubFilter('@contoso');
  for (const name of SCOPED_STUBS) {
    assert.ok(filter.test(`@contoso/${name}`), name);
    assert.ok(filter.test(`@contoso/${name}/lib/index.js`), `${name} subpath`);
    assert.ok(!filter.test(`@contoso/${name}-more`), `${name} is a whole name`);
    assert.ok(!filter.test(`@fabrikam/${name}`), `${name} under another scope`);
    assert.ok(!filter.test(name), `${name} without a scope`);
  }
  for (const name of THIRD_PARTY_STUBS) {
    assert.ok(filter.test(name), name);
    assert.ok(filter.test(`${name}/sub`), `${name} subpath`);
    assert.ok(!filter.test(`${name}-more`), `${name} is a whole name`);
  }
  // A telemetry API package of the scope is stubbed whatever its one-word prefix; nothing else is caught by that rule.
  assert.ok(filter.test('@contoso/any-telemetry-api'));
  assert.ok(filter.test('@contoso/any-telemetry-api/lib/x'));
  assert.ok(!filter.test('@contoso/telemetry-api'));
  assert.ok(!filter.test('@contoso/two-words-telemetry-api'));
  assert.ok(!filter.test('@contoso/any-telemetry-api-client'));
  // What the headless path uses is bundled for real.
  for (const kept of ['@contoso/maker-sdk', '@contoso/designer-models', 'lodash', 'axios', '@xmldom/xmldom']) assert.ok(!filter.test(kept), kept);
});

test('a scope is matched as text: a character that means something in a pattern is not a wildcard', () => {
  assert.ok(stubFilter('@a.b').test(`@a.b/${SCOPED_STUBS[0]}`));
  assert.ok(!stubFilter('@a.b').test(`@axb/${SCOPED_STUBS[0]}`));
  assert.ok(hostedRedirectFilter('@a.b').test('@a.b/shell-telemetry'));
  assert.ok(!hostedRedirectFilter('@a.b').test('@axb/shell-telemetry'));
});

test('the hosted redirect matches the one redirected package of the scope and its subpaths', () => {
  const filter = hostedRedirectFilter('@contoso');
  assert.ok(filter.test('@contoso/shell-telemetry'));
  assert.ok(filter.test('@contoso/shell-telemetry/lib/ErrorHandler'));
  assert.ok(!filter.test('@contoso/shell-telemetry-more'));
  assert.ok(!filter.test('@fabrikam/shell-telemetry'));
  assert.ok(!filter.test('x@contoso/shell-telemetry'));
});

// A scoped name in the build's sources is one the build installs or stubs from outside the SDK's scope, or the placeholder a comment
// uses for the shape. The SDK's own scope never appears: it is read from the checkout. A new entry here is a deliberate one.
const SCOPED_NAMES_ALLOWED = new Set(['@types/node', '@xmldom/xmldom', '@tanstack/react-query', '@tanstack/query-core', '@skype/ecsclient', '@scope/name']);

test('the build sources write down no scoped package name but the listed ones: the SDK scope comes from the checkout', () => {
  const found = [];
  for (const { name, text } of sources()) {
    for (const match of text.matchAll(/@[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*/g)) {
      if (!SCOPED_NAMES_ALLOWED.has(match[0])) found.push(`${name}: ${match[0]}`);
    }
  }
  assert.deepEqual(found, []);
});

// NOSTUB turns the stub plugin off for a local experiment (recorded in the provenance); MAKER_SDK_ROOT is where the checkout is.
test('the build reads two environment variables and no other, and the one for the checkout is named for what it holds', () => {
  const read = new Set();
  for (const { text } of sources()) for (const match of text.matchAll(/\bprocess\.env\.([A-Za-z0-9_]+)|\bprocess\.env\[['"]([^'"]+)['"]\]/g)) read.add(match[1] || match[2]);
  assert.deepEqual([...read].sort(), ['MAKER_SDK_ROOT', 'NOSTUB']);
});

const runBuild = (args, env) => spawnSync(process.execPath, [path.join(BUILD_DIR, 'build.js'), ...args], {
  encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
});

test('build.js finds the checkout through --sdk or MAKER_SDK_ROOT, --sdk first, and says how when neither is given', () => {
  const none = runBuild([], {});
  assert.equal(none.status, 2);
  assert.match(none.stderr, /--sdk <path-to-sdk-repo>/);
  assert.match(none.stderr, /MAKER_SDK_ROOT=<path-to-sdk-repo>/);

  // An empty folder has no SDK entry: the refusal names the folder the variable gave, which shows the variable was read.
  const fromEnv = makeTempDir('vendor-build-env-');
  const viaEnv = runBuild([], { MAKER_SDK_ROOT: fromEnv });
  assert.equal(viaEnv.status, 2);
  assert.ok(viaEnv.stderr.includes(`SDK entry not found: ${path.join(fromEnv, 'packages')}`), viaEnv.stderr);

  const fromFlag = makeTempDir('vendor-build-flag-');
  const viaFlag = runBuild(['--sdk', fromFlag], { MAKER_SDK_ROOT: fromEnv });
  assert.equal(viaFlag.status, 2);
  assert.ok(viaFlag.stderr.includes(`SDK entry not found: ${path.join(fromFlag, 'packages')}`), viaFlag.stderr);
});

test('build.js refuses a checkout whose package has no scoped name before it bundles anything', () => {
  const root = checkout({ name: 'maker-sdk' }, { entries: true });
  const run = runBuild(['--sdk', root], {});
  assert.equal(run.status, 2, run.stderr);
  assert.ok(run.stderr.includes(path.join(root, ...SDK_FOLDER.split('/'), 'package.json')), run.stderr);
  assert.match(run.stderr, /scoped/);
});

test('the banners the build writes into a bundle say what the file is, with no package name', () => {
  for (const file of ['build.js', 'build-v2.js']) {
    const text = fs.readFileSync(path.join(BUILD_DIR, file), 'utf8');
    const banners = [...text.matchAll(/\/\*!\r?\n \* Copyright \(C\) Microsoft Corporation\. All rights reserved\.\r?\n \* (.*)\r?\n \* (.*)\r?\n \*\//g)];
    assert.equal(banners.length, 1, `${file} has one banner`);
    assert.match(banners[0][1], /^Vendored(, headless)? build of the Maker SDK( \(v2\))?\. Generated — do not edit by hand;$/, file);
    assert.match(banners[0][2], /^rebuild via scripts\/_vendor-build\/build\.js( --v2)?\.$/, file);
  }
});
