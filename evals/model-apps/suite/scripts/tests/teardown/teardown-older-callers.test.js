'use strict'; // @test area=teardown layer=root kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// No test reaches the teardown's shared body silently. The command line's --apply runs on the engine route only; the body under it
// stays exported for callers that hand their own SDK, and a test that drives it measures the body, not the route a maker runs. Each
// test file that reaches it in process must be classified, either by a direct entry or by an import of a classified helper.
// Direct entries and helper rationales stay in helpers/teardown-older-callers.js; importer names are derived.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { OLDER_CALLERS, markersOf, importsHelper, reachers, deriveImporters, audit } = require('../helpers/teardown-older-callers.js');

const TESTS = SORTED_TESTS_DIR;
// This file and the list name every marker on purpose.
const SELF = new Set([path.relative(SORTED_TESTS_DIR, __filename).split(path.sep).join('/'), 'helpers/teardown-older-callers.js']);

// Every script under scripts/tests, as a path relative to it with '/' separators. The recordings and other fixtures are data.
function scripts(dir = TESTS) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'fixtures' || entry.name === 'node_modules' ? [] : scripts(file);
    return /\.(c|m)?js$/.test(entry.name) ? [path.relative(TESTS, file).split(path.sep).join('/')] : [];
  });
}

const tree = () => Object.fromEntries(scripts().filter((file) => !SELF.has(file)).map((file) => [file, fs.readFileSync(path.join(TESTS, file), 'utf8')]));
const clean = { unlisted: [], twice: [], stale: [], misplaced: [] };

// An in-memory tree: a harness that runs the older body, and the files a test adds beside it.
const HARNESS = "const { teardownModelApp } = require('../../teardown-model-app.js');\nmodule.exports = { createLifecycleHarness };\n";
const fakeTree = (extra) => ({ 'helpers/lifecycle-harness.js': HARNESS, 'harness.test.js': "require('./helpers/lifecycle-harness.js');\n", ...extra });
const fakeLists = {
  callers: { 'helpers/lifecycle-harness.js': { kind: 'older', reason: 'x' } },
  importers: { 'helpers/lifecycle-harness.js': { kind: 'imports', reason: 'x', files: ['harness.test.js'] } },
};

test('the markers are found in code and not in comments', () => {
  assert.deepEqual(markersOf("const { teardownModelApp } = require('../teardown-model-app.js');\n"), ['teardownModelApp']);
  assert.deepEqual(markersOf('  run: (exported) => exported.teardownModelApp(spec),\n'), ['teardownModelApp']);
  assert.deepEqual(markersOf('// teardownModelApp named in a comment\n * teardownModelApp(spec)\n'), []);
});

test('a helper is imported by require, resolve or its file named to run it, not by a message that mentions it', () => {
  const imports = (code) => importsHelper(code, 'helpers/lifecycle-harness.js');
  assert.ok(imports("const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');"));
  assert.ok(imports("const h = require('./lifecycle-harness');"));
  assert.ok(imports("const file = require.resolve('./helpers/lifecycle-harness.js');"));
  assert.ok(imports("spawn(process.execPath, [path.join(__dirname, 'helpers', 'lifecycle-harness.js')]);"));
  assert.ok(!imports("throw new Error('see helpers/lifecycle-harness.js for the commands');"));
  assert.ok(!imports("require('./helpers/old-lifecycle-harness.js');"));
});

test('a file that calls the harness teardown under another name is still caught', () => {
  const texts = fakeTree({ 'alias.test.js': "const { createLifecycleHarness } = require('./helpers/lifecycle-harness.js');\nconst { teardown: exec } = createLifecycleHarness(org, root);\nawait exec(spec);\n" });
  assert.deepEqual(audit(reachers(texts, fakeLists.callers), fakeLists.callers, fakeLists.importers), { ...clean, unlisted: ['alias.test.js'] });
});

test('a helper that re-exports the harness under its own name is caught, and so is every file that imports it', () => {
  const texts = fakeTree({
    'helpers/kit.js': "const { createLifecycleHarness: makeWorld } = require('./lifecycle-harness.js');\nmodule.exports = { makeWorld };\n",
    'kit.test.js': "const { makeWorld } = require('./helpers/kit.js');\nawait makeWorld(org).teardown(spec);\n",
  });
  const reached = reachers(texts, fakeLists.callers);
  assert.deepEqual(reached.get('kit.test.js'), { via: ['helpers/kit.js'] });
  assert.deepEqual(audit(reached, fakeLists.callers, fakeLists.importers), { ...clean, unlisted: ['helpers/kit.js', 'kit.test.js'] });
});

test('known helper imports are derived, but direct references and new helper routes still need a classification', () => {
  const reached = reachers(fakeTree({
    'new.test.js': "require('./helpers/lifecycle-harness.js');",
    'direct.test.js': "require('./helpers/lifecycle-harness.js'); teardownModelApp(spec);",
    'helpers/kit.js': "require('./lifecycle-harness.js');",
    'via-kit.test.js': "require('./helpers/kit.js');",
  }), fakeLists.callers);
  const helper = 'helpers/lifecycle-harness.js';
  const importers = deriveImporters(reached, fakeLists.callers, { [helper]: 'uses the harness' });
  assert.deepEqual(importers[helper].files.sort(), ['harness.test.js', 'helpers/kit.js', 'new.test.js']);
  assert.deepEqual(audit(reached, fakeLists.callers, importers), { ...clean, unlisted: ['direct.test.js', 'via-kit.test.js'] });
});

test('a relative require is resolved from the file that makes it: a product module with the base name of a helper is not that helper', () => {
  const texts = fakeTree({
    'helpers/host.js': "const { announce } = require('../../host/node/lifecycle-harness.js');\nconst file = '../../host/node/lifecycle-harness.js';\nmodule.exports = { announce, file };\n",
    'host.test.js': "require('./helpers/host.js');\n",
  });
  assert.deepEqual(audit(reachers(texts, fakeLists.callers), fakeLists.callers, fakeLists.importers), clean);
  // The same module named by its path in the plugin, as a test that measures the plugin's modules names it; a helper named by its path in the suite is still the helper.
  const named = (file) => audit(reachers(fakeTree({ 'names.test.js': `const FILES = ['${file}'];\n` }), fakeLists.callers), fakeLists.callers, fakeLists.importers);
  for (const file of ['scripts/host/node/lifecycle-harness.js', 'engine/state/lifecycle-harness.js']) assert.deepEqual(named(file), clean, file);
  for (const file of ['scripts/tests/helpers/lifecycle-harness.js', 'helpers/lifecycle-harness.js']) assert.deepEqual(named(file), { ...clean, unlisted: ['names.test.js'] }, file);
});

test('a file that only names the body in a spawned case passes nothing on; a stale or misplaced entry is reported', () => {
  const callers = { ...fakeLists.callers, 'helpers/cases.js': { kind: 'shipped', reason: 'x' }, 'gone.test.js': { kind: 'older', reason: 'x' } };
  const texts = fakeTree({ 'helpers/cases.js': "module.exports = [{ name: 'teardownModelApp' }];\nconst teardownModelApp = 1;\n", 'cases.test.js': "require('./helpers/cases.js');\n" });
  const importers = { 'helpers/lifecycle-harness.js': { kind: 'imports', reason: 'x', files: ['harness.test.js', 'helpers/cases.js'] } };
  assert.deepEqual(audit(reachers(texts, callers), callers, importers), {
    unlisted: [], twice: ['helpers/cases.js'], stale: ['gone.test.js'], misplaced: ['helpers/cases.js (under helpers/lifecycle-harness.js)'],
  });
});

test('every test file that reaches the shared teardown body is classified, and every manual entry still applies', () => {
  const reached = reachers(tree());
  const importers = deriveImporters(reached);
  assert.deepEqual(audit(reached, OLDER_CALLERS, importers), clean, 'an unclassified test reaches the shared teardown body — classify a direct caller or its helper, or move it to the shipped route; remove stale entries');
  for (const [file, { kind, reason }] of Object.entries(OLDER_CALLERS)) {
    assert.ok(['older', 'both', 'shipped'].includes(kind), `${file}: kind ${kind}`);
    assert.ok(typeof reason === 'string' && reason.length > 20, `${file}: a reason`);
  }
  for (const [helper, { kind, reason }] of Object.entries(importers)) {
    assert.ok(kind === 'imports' && typeof reason === 'string' && reason.length > 20, `${helper}: a reason`);
    assert.ok(reached.has(helper), `${helper} no longer reaches the older route`);
    assert.ok([...reached.values()].some(({ via }) => via?.includes(helper)), `${helper} no longer has a caller to explain`);
  }
});