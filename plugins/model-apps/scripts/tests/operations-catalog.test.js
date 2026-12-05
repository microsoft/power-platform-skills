'use strict'; // @test area=architecture layer=unit kind=guard
// The operation catalogue (engine/operations/catalog/<id>.json, helpers/operations-catalog.js): the registry's list, the policy's two
// operation lists and the profiles' operation rows are generated from one file per operation, so parallel units do not edit one list.
// The drift check is skipped while the fold is in progress (helpers/fold-switch.js): the integrator regenerates once per merge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const catalog = require('./helpers/operations-catalog.js');
const fold = require('./helpers/fold-switch.js');
const { OPERATIONS } = require('../../engine/operations/registry.js');
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, POLICY_ONLY_IN_PROFILE, OPERATION_VARIANTS } = require('../../engine/contract/request-policy.js');

test('the generated operation files are what the catalogue gives', { skip: fold.driftSkip() }, () => {
  assert.deepEqual(catalog.stale(), [], 'run `node scripts/tests/helpers/operations-catalog.js --write` from plugins/model-apps');
});

// Generated from the catalogue too, so it is compared only when the generated files are: a unit that adds a catalogue file does
// not run --write, and the integrator does. That the catalogue loads (its shapes and its hosting cells) is checked always, below.
test('the catalogue is the registry, the policy lists and the variants the engine loads', { skip: fold.driftSkip() }, () => {
  const entries = catalog.readCatalog();
  assert.deepEqual(entries.map((e) => e.id), [...REQUEST_OPERATIONS]);
  // `policyOnly` is `true` (no module: policy only under every profile) or a list of profiles (registered, but still policy only
  // under those): the generator writes the first kind to POLICY_ONLY_OPERATIONS and the second to POLICY_ONLY_IN_PROFILE.
  assert.deepEqual(entries.filter((e) => e.policyOnly === true).map((e) => e.id), [...POLICY_ONLY_OPERATIONS]);
  for (const [profile, ids] of Object.entries(POLICY_ONLY_IN_PROFILE)) {
    assert.deepEqual(entries.filter((e) => Array.isArray(e.policyOnly) && e.policyOnly.includes(profile)).map((e) => e.id), [...ids], profile);
  }
  assert.deepEqual(entries.flatMap((e) => (Array.isArray(e.policyOnly) ? e.policyOnly : [])).filter((p) => !Object.hasOwn(POLICY_ONLY_IN_PROFILE, p)), []);
  assert.deepEqual(entries.filter((e) => e.module).map((e) => e.id), OPERATIONS.map((op) => op.id));
  assert.deepEqual(entries.flatMap((e) => e.variants).sort(), [...OPERATION_VARIANTS].sort());
});

test('the catalogue loads: every file is well formed and no hosting cell is on unless HOSTING_NOT_OFF says so', () => {
  assert.ok(catalog.readCatalog().length > 0);
});

// A plugin-shaped folder with two operations: one registered, one policy only.
function plant() {
  const root = makeTempDir('operations-catalog-');
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  const entry = (id, order, module, extra = {}) => JSON.stringify({ id, order, module, policyOnly: module === null, variants: [], local: { [id]: 'on' }, hosting: { [id]: 'off' }, reasons: { local: {}, hosting: {} }, ...extra });
  write('engine/operations/a-run.js', 'module.exports = {};\n');
  write('engine/operations/catalog/a.run.json', entry('a.run', 10, 'a-run.js', { reasons: { local: {}, hosting: { 'a.run': 'new reason' } } }));
  write('engine/operations/catalog/b.only.json', entry('b.only', 20, null));
  const profile = (cell) => `${JSON.stringify({ name: 'p', operations: { 'b.only': cell }, features: {}, reasons: { feature: 'x', 'b.only': 'kept', rule: 'y' } }, null, 2)}\n`;
  write('engine/profiles/local.json', profile('on'));
  write('engine/profiles/hosting.json', profile('off'));
  return root;
}

test('generating writes the index, the policy lists and the profile rows, keeping every other part of a profile in place', () => {
  const root = plant();
  catalog.write(root);
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  assert.match(read('engine/operations/index.js'), /const OPERATIONS = Object\.freeze\(\[\n {2}require\('\.\/a-run\.js'\),\n\]\);\n(\/\/.*\n)*const IMPLEMENTATIONS = Object\.freeze\(\{\n {2}'a\.run': \(\) => \{\},\n\}\);\nmodule\.exports = \{ OPERATIONS, IMPLEMENTATIONS \};/);
  assert.match(read('engine/contract/request-operations.js'), /REQUEST_OPERATIONS = Object\.freeze\(\['a\.run', 'b\.only'\]\);\nconst POLICY_ONLY_OPERATIONS = Object\.freeze\(\['b\.only'\]\);/);
  const hosting = JSON.parse(read('engine/profiles/hosting.json'));
  assert.deepEqual(hosting.operations, { 'a.run': 'off', 'b.only': 'off' });
  // b.only's reason is dropped (its catalogue file gives none); a.run's new one goes after the last operation reason, before the rule.
  assert.deepEqual(Object.keys(hosting.reasons), ['feature', 'a.run', 'rule']);
  assert.deepEqual(catalog.stale(root), []);
});

test('an operation\'s implementation is the requires its file makes inside a function, with those of an operation file it uses', () => {
  const root = plant();
  const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
  write('engine/operations/a-run.js', [
    "const { R } = require('../contract/r.js');",
    "const lint = (...args) => require('../features/lint.js').lint(...args);",
    "// require('../features/in-a-comment.js')",
    "module.exports = { id: 'a.run', async run({ input }) { require('../features/in-run.js'); require('../features/lint.js'); return lint(input, R, 'require(\\'../x.js\\')'); } };",
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'engine/operations/catalog/c.use.json'), JSON.stringify({ id: 'c.use', order: 30, module: 'c-use.js', policyOnly: false, variants: [], local: { 'c.use': 'on' }, hosting: { 'c.use': 'off' }, reasons: { local: {}, hosting: {} } }));
  write('engine/operations/c-use.js', "const { lint } = require('./a-run.js');\nmodule.exports = { id: 'c.use', async run() { return require('../features/own.js'); } };\n");
  assert.deepEqual(catalog.implementationRequires(root), {
    'a.run': ['../features/lint.js', '../features/in-run.js'],
    'c.use': ['../features/own.js', '../features/lint.js', '../features/in-run.js'],
  });
  write('engine/operations/c-use.js', "module.exports = { id: 'c.use', async run({ input }) { return require(input.which); } };\n");
  assert.deepEqual(catalog.implementationRequires(root)['c.use'], []);
  write('engine/operations/c-use.js', "module.exports = { id: 'c.use', async run() { return require('node:fs'); } };\n");
  assert.throws(() => catalog.implementationRequires(root), /a lazy require of 'node:fs' is not a relative \.js file/);
});

test('a declaration whose module and policyOnly disagree, or that lacks a profile cell, is refused before anything is written', () => {
  const root = plant();
  const file = path.join(root, 'engine/operations/catalog/b.only.json');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...entry, policyOnly: false }));
  assert.throws(() => catalog.write(root), /policyOnly is true exactly when module is null/);
  fs.writeFileSync(file, JSON.stringify({ ...entry, hosting: {} }));
  assert.throws(() => catalog.write(root), /hosting\.b\.only has no cell/);
  assert.equal(fs.existsSync(path.join(root, 'engine/operations/index.js')), false);
});

test('a catalogue file cannot turn an operation on for hosting, nor write a path or a quote into the generated files', () => {
  const root = plant();
  const file = path.join(root, 'engine/operations/catalog/b.only.json');
  const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...entry, hosting: { 'b.only': 'on' } }));
  assert.throws(() => catalog.readCatalog(root), /hosting\.b\.only is 'on'; only HOSTING_NOT_OFF/);
  fs.writeFileSync(file, JSON.stringify({ ...entry, module: '../../hooks/x.js', policyOnly: false }));
  assert.throws(() => catalog.readCatalog(root), /must be a file name directly in engine\/operations/);
  fs.writeFileSync(path.join(root, "engine/operations/catalog/b'x.json"), JSON.stringify({ ...entry, id: "b'x", local: { "b'x": 'on' }, hosting: { "b'x": 'off' } }));
  fs.writeFileSync(file, JSON.stringify(entry));
  assert.throws(() => catalog.readCatalog(root), /is not an operation id/);
});
