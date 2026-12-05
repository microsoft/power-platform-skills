'use strict'; // @test area=architecture layer=unit kind=guard
// The folder graph of plugins/model-apps/engine/: every engine module sits in a tier, and requires go down only —
//   operations -> families (build, verify, read, teardown, data) -> features -> state | gates -> transport -> context
//   -> contract | codec | support | ports
// The folders outside that list (profiles, compat, pages) and each file at the engine root have a written rule
// of their own. The check rejects an upward require, a module that reaches what its folder may not require through any
// chain of requires, a cycle between engine modules, a require between two families, between state and gates or
// between two folders of the lowest tier (other than contract, codec or ports requiring support, the leaf) unless that
// one require is enumerated, and a folder or root file it has no rule for. These fixtures break each rule once; architecture-ratchets.test.js holds the real tree to its baseline.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./helpers/architecture');

function tree(files) {
  const root = makeTempDir('engine-graph-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

const found = (root, options) => arch.checkEngineGraph(root, options).map((v) => `${v.group} ${v.key}`);

// One module per tier, each requiring the tier below it, and each side folder used where its rule allows: the shape
// the rule is for.
const CLEAN = {
  'engine/index.js': "require('./operations/run'); require('./profiles'); require('./errors'); require('./compat/sdk');",
  'engine/errors.js': '',
  'engine/operations/run.js': "require('../build/b'); require('../pages/q');",
  'engine/build/b.js': "require('../features/forms/f'); require('../pages/p');",
  'engine/features/forms/f.js': "require('../../state/s'); require('../../gates/g');",
  'engine/state/s.js': "require('../transport/t');",
  'engine/gates/g.js': "require('../transport/t');",
  'engine/transport/t.js': "require('../context/c');",
  'engine/context/c.js': "require('../contract/k'); require('../codec/z'); require('../support/u'); require('../ports/p');",
  'engine/contract/k.js': "require('./k2');",
  'engine/contract/k2.js': '',
  'engine/codec/z.js': '',
  'engine/support/u.js': '',
  'engine/ports/p.js': '',
  'engine/pages/p.js': "require('../support/u');",
  'engine/pages/q.js': "require('../support/u');",
  'engine/profiles/index.js': "require('./local.json');",
  'engine/profiles/local.json': '{}',
  'engine/compat/sdk.js': '',
  'engine/tests/t.test.js': "require('../operations/run'); require('node:fs');",
};

test('a clean tiered engine passes, and so do an absent and an empty engine folder', () => {
  assert.deepEqual(found(tree(CLEAN)), []);
  assert.deepEqual(found(tree({ 'scripts/x.js': '' })), []);
  const root = tree({ 'scripts/x.js': '' });
  fs.mkdirSync(path.join(root, 'engine'));
  assert.deepEqual(found(root), []);
});

test('planted: an upward require is rejected, from any tier to any higher one and into a root file', () => {
  const root = tree({
    ...CLEAN,
    'engine/context/c2.js': "require('../transport/t2');",
    'engine/transport/t2.js': '',
    'engine/features/forms/f2.js': "require('../../operations/other');",
    'engine/operations/other.js': '',
    'engine/support/up.js': "require('../errors');",
  });
  assert.deepEqual(found(root), [
    'upward engine/context/c2.js -> engine/transport/t2.js',
    'upward engine/features/forms/f2.js -> engine/operations/other.js',
    'upward engine/support/up.js -> engine/errors.js',
  ]);
});

test('planted: a module that reaches upward through a chain of requires is rejected, naming the chain', () => {
  // support -> transport is the one upward edge. Every module that requires support/u.js and may not reach the
  // transport tier is reported too: once an upward edge exists, a new importer of the module holding it would spread
  // the reach unseen. The build family may reach transport, so build/b.js (through pages/p.js) is not reported.
  const root = tree({
    ...CLEAN,
    'engine/transport/t.js': '',
    'engine/support/u.js': "require('../transport/t');",
    'engine/context/c.js': "require('../support/u');",
  });
  const violations = arch.checkEngineGraph(root);
  assert.deepEqual(violations.map((v) => `${v.group} ${v.key}`), [
    'reaches engine/context/c.js -> engine/transport/t.js',
    'reaches engine/pages/p.js -> engine/transport/t.js',
    'reaches engine/pages/q.js -> engine/transport/t.js',
    'upward engine/support/u.js -> engine/transport/t.js',
  ]);
  assert.match(violations[0].message, /engine\/context\/c\.js -> engine\/support\/u\.js -> engine\/transport\/t\.js/);
});

test('planted: a reach through a side folder is rejected as well', () => {
  const root = tree({ ...CLEAN, 'engine/pages/p.js': "require('../profiles');" });
  assert.deepEqual(found(root), [
    'forbidden engine/pages/p.js -> engine/profiles/index.js',
    'reaches engine/build/b.js -> engine/profiles/index.js',
    'reaches engine/operations/run.js -> engine/profiles/index.js',
  ]);
});

test('planted: a cycle between engine modules is rejected, inside one folder too, and a self-require counts', () => {
  const root = tree({
    ...CLEAN,
    'engine/contract/k2.js': "require('./k');",
    'engine/codec/z.js': "require('./z');",
  });
  assert.deepEqual(found(root), [
    'cycles engine/codec/z.js -> engine/codec/z.js',
    'cycles engine/contract/k.js -> engine/contract/k2.js',
    'cycles engine/contract/k2.js -> engine/contract/k.js',
  ]);
  assert.match(arch.checkEngineGraph(root)[1].message, /cycle between engine modules: engine\/contract\/k\.js, engine\/contract\/k2\.js/);
});

test('planted: a require between two families, between state and gates, or between lowest-tier folders other than into support is lateral', () => {
  const root = tree({
    ...CLEAN,
    'engine/build/b.js': "require('../verify/v');",
    'engine/verify/v.js': '',
    'engine/state/s.js': "require('../gates/g');",
    'engine/ports/p.js': "require('../contract/k');",
    'engine/contract/k3.js': "require('../codec/z');",
    'engine/codec/z2.js': "require('../ports/p2');",
    'engine/ports/p2.js': '',
    'engine/support/u2.js': "require('../contract/k2');",
  });
  assert.deepEqual(found(root), [
    'lateral engine/build/b.js -> engine/verify/v.js',
    'lateral engine/codec/z2.js -> engine/ports/p2.js',
    'lateral engine/contract/k3.js -> engine/codec/z.js',
    'lateral engine/ports/p.js -> engine/contract/k.js',
    'lateral engine/state/s.js -> engine/gates/g.js',
    'lateral engine/support/u2.js -> engine/contract/k2.js',
  ]);
});

test('in the lowest tier, contract, codec and ports may require support, and support requires only support', () => {
  // support is the true leaf: the hashes, encodings and text helpers the other lowest folders build on. A require into
  // it from contract, codec or ports passes, and so does every reach through one (context and pages reach support).
  const root = tree({
    ...CLEAN,
    'engine/contract/k2.js': "require('../support/u');",
    'engine/codec/z.js': "require('../support/u');",
    'engine/ports/p.js': "require('../support/u');",
  });
  assert.deepEqual(found(root), []);
  const up = tree({ ...CLEAN, 'engine/support/u3.js': "require('../codec/z'); require('../ports/p');" });
  assert.deepEqual(found(up), [
    'lateral engine/support/u3.js -> engine/codec/z.js',
    'lateral engine/support/u3.js -> engine/ports/p.js',
  ]);
});

test('a lateral require passes only when that one require is enumerated, with its reason', () => {
  const files = { ...CLEAN, 'engine/state/s.js': "require('../gates/g'); require('../gates/g2');", 'engine/gates/g2.js': '' };
  const sameTier = [{ from: 'engine/state/s.js', to: 'engine/gates/g.js', why: 'fixture: the state reads the gate decision' }];
  assert.deepEqual(found(tree(files), { sameTier }), ['lateral engine/state/s.js -> engine/gates/g2.js']);
  // Each enumerated require is one that exists today and names the move that retires it.
  for (const entry of arch.ENGINE_SAME_TIER_ALLOWED) assert.match(entry.why, /moves? to engine\//, `${entry.from} -> ${entry.to} says which move retires it`);
  assert.throws(() => arch.checkEngineGraph(tree(files), { sameTier: [{ from: 'engine/state/s.js', to: 'engine/gates/g.js' }] }), /why/);
});

test('feature kinds: a kind requires only the kinds before it in FEATURE_KINDS, and a new kind has no rule until placed', () => {
  const kinds = arch.FEATURE_KINDS;
  assert.ok(kinds.indexOf('tables') < kinds.indexOf('forms') && kinds.indexOf('forms') < kinds.indexOf('app'));
  const root = tree({
    ...CLEAN,
    'engine/features/app/a.js': "require('../forms/f'); require('../tables/t');",
    'engine/features/forms/f.js': "require('../app/a2');",
    'engine/features/app/a2.js': '',
    'engine/features/tables/t.js': '',
    'engine/features/wizards/w.js': '',
    'engine/managed/m.js': "require('../state/s');",
    'engine/state/s.js': "require('../managed/m2');",
    'engine/managed/m2.js': '',
  });
  assert.deepEqual(found(root), [
    'lateral engine/features/forms/f.js -> engine/features/app/a2.js',
    'unruled engine/features/wizards/',
    'upward engine/state/s.js -> engine/managed/m2.js',
  ]);
  assert.equal(arch.engineUnitOf('engine/features/forms/x.js'), 'features/forms');
  assert.equal(arch.engineUnitAllows('features/forms', 'managed', []), true, 'managed sits below every kind');
});

test('planted: a folder or a root file with no rule fails, and so does a require into engine/tests', () => {
  const root = tree({
    ...CLEAN,
    'engine/mystery/m.js': 'module.exports = 1;',
    'engine/hosts/h.js': '',
    'engine/new-root.js': '',
    'engine/support/w.js': "require('../tests/helper');",
    'engine/tests/helper.js': '',
  });
  assert.deepEqual(found(root), [
    'forbidden engine/support/w.js -> engine/tests/helper.js',
    'unruled engine/hosts/',
    'unruled engine/mystery/',
    'unruled engine/new-root.js',
  ]);
});

test('the side folders and root files hold to their written rules', () => {
  const root = tree({
    ...CLEAN,
    'engine/features/forms/f3.js': "require('../../profiles'); require('../../compat/sdk');",
    'engine/state/s3.js': "require('../pages/q');",
    'engine/pages/p3.js': "require('../transport/t');",
    'engine/profiles/index.js': "require('../support/u');",
    'engine/policy.js': "require('./errors'); require('./index');",
  });
  assert.deepEqual(found(root), [
    'forbidden engine/features/forms/f3.js -> engine/compat/sdk.js',
    'forbidden engine/features/forms/f3.js -> engine/profiles/index.js',
    'forbidden engine/pages/p3.js -> engine/transport/t.js',
    'forbidden engine/policy.js -> engine/index.js',
    'forbidden engine/profiles/index.js -> engine/support/u.js',
    'forbidden engine/state/s3.js -> engine/pages/q.js',
  ]);
});

test('every folder and root file the real engine has today has a rule, and every rule says why', () => {
  const engineRoot = path.join(arch.PLUGIN_ROOT, 'engine');
  for (const entry of fs.readdirSync(engineRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name === 'tests') continue;
    if (!entry.isDirectory() && !/\.(?:js|cjs|json)$/.test(entry.name)) continue;
    const rule = arch.ENGINE_GRAPH_RULES[entry.name];
    assert.ok(rule, `engine/${entry.name} has no rule in ENGINE_GRAPH_RULES`);
    assert.ok(typeof rule.why === 'string' && rule.why.length > 20, `the rule for engine/${entry.name} says why`);
  }
});

test('engine-graph ratchet: a recorded edge passes, a new reach through it fails, and a gone one asks for --lower', () => {
  const root = tree({ ...CLEAN, 'engine/support/u.js': "require('../transport/t');", 'engine/transport/t.js': '' });
  const baselineDir = makeTempDir('engine-graph-baselines-');
  fs.writeFileSync(path.join(baselineDir, 'engine-graph.json'), JSON.stringify({ groups: arch.measures['engine-graph'](root).groups }));
  assert.equal(arch.ratchetFailure('engine-graph', { root, baselineDir }), null);
  fs.writeFileSync(path.join(root, 'engine', 'context', 'c2.js'), "require('../support/u');");
  assert.match(arch.ratchetFailure('engine-graph', { root, baselineDir }), /got worse[\s\S]*reaches › engine\/context\/c2\.js -> engine\/transport\/t\.js/);
  fs.rmSync(path.join(root, 'engine', 'context', 'c2.js'));
  fs.writeFileSync(path.join(root, 'engine', 'support', 'u.js'), '');
  assert.match(arch.ratchetFailure('engine-graph', { root, baselineDir }), /improved[\s\S]*upward › engine\/support\/u\.js -> engine\/transport\/t\.js: gone/);
});

// Every ratchet's baseline, as --lower reads them all.
function baselinesOf(root) {
  const dir = makeTempDir('engine-graph-baselines-');
  for (const name of Object.keys(arch.measures)) fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ groups: arch.measures[name](root, { baseline: {} }).groups }));
  return dir;
}

// The shape of the cycle the real engine holds: app-spec requires four contract modules, and each requires it back lazily.
const CYCLE = {
  ...CLEAN,
  'engine/contract/app-spec.js': "require('./configuration-artifacts.js');\nrequire('./command-state-contract.js');\nrequire('./rule-settlement.js');\nrequire('./form-page-embeds.js');",
  'engine/contract/command-state-contract.js': "const appSpec = () => require('./app-spec.js');",
  'engine/contract/configuration-artifacts.js': "const appSpec = () => require('./app-spec.js');",
  'engine/contract/form-page-embeds.js': "const appSpec = () => require('./app-spec.js');",
  'engine/contract/rule-settlement.js': "const appSpec = () => require('./app-spec.js');",
  'scripts/run.js': '', // --lower measures every ratchet, and the entry-script one reads scripts/
};

test('a recorded cycle is held require by require: a new require between its members fails though the members are the same', () => {
  const root = tree(CYCLE);
  const violations = arch.checkEngineGraph(root);
  assert.deepEqual(violations.map((v) => `${v.group} ${v.key} :${v.line}`), [
    'cycles engine/contract/app-spec.js -> engine/contract/command-state-contract.js :2',
    'cycles engine/contract/app-spec.js -> engine/contract/configuration-artifacts.js :1',
    'cycles engine/contract/app-spec.js -> engine/contract/form-page-embeds.js :4',
    'cycles engine/contract/app-spec.js -> engine/contract/rule-settlement.js :3',
    'cycles engine/contract/command-state-contract.js -> engine/contract/app-spec.js :1',
    'cycles engine/contract/configuration-artifacts.js -> engine/contract/app-spec.js :1',
    'cycles engine/contract/form-page-embeds.js -> engine/contract/app-spec.js :1',
    'cycles engine/contract/rule-settlement.js -> engine/contract/app-spec.js :1',
  ]);
  const baselineDir = baselinesOf(root);
  assert.equal(arch.ratchetFailure('engine-graph', { root, baselineDir }), null);
  // The same five modules and the same number of requires inside them, but one require the recorded cycle does not hold.
  fs.writeFileSync(path.join(root, 'engine', 'contract', 'app-spec.js'), CYCLE['engine/contract/app-spec.js'].replace("'./configuration-artifacts.js'", "'./command-state-contract.js'"));
  fs.writeFileSync(path.join(root, 'engine', 'contract', 'command-state-contract.js'), "const appSpec = () => require('./app-spec.js');\nrequire('./configuration-artifacts.js');");
  const failure = arch.ratchetFailure('engine-graph', { root, baselineDir });
  assert.match(failure, /got worse[\s\S]*cycles › engine\/contract\/command-state-contract\.js -> engine\/contract\/configuration-artifacts\.js/);
  assert.match(failure, /improved[\s\S]*cycles › engine\/contract\/app-spec\.js -> engine\/contract\/configuration-artifacts\.js: gone/);
  // --lower drops the require that was cut and never records the new one.
  const report = arch.lowerBaselines({ root, baselineDir });
  assert.ok(report.some((line) => /engine-graph: cycles › engine\/contract\/command-state-contract\.js -> engine\/contract\/configuration-artifacts\.js NOT added/.test(line)), report.join('\n'));
  const lowered = JSON.parse(fs.readFileSync(path.join(baselineDir, 'engine-graph.json'), 'utf8')).groups.cycles;
  assert.ok(!('engine/contract/app-spec.js -> engine/contract/configuration-artifacts.js' in lowered));
  assert.ok(!('engine/contract/command-state-contract.js -> engine/contract/configuration-artifacts.js' in lowered));
  assert.equal(Object.keys(lowered).length, 7);
});

test('planted: a require into an engine folder or root file with no rule is reported at the require, a folder holding only data included', () => {
  // The inventory of engine/ lists JavaScript files, so a folder that holds only a .json file has no `unruled` entry of its
  // own; the require that reaches it is what is reported.
  const root = tree({
    ...CLEAN,
    'engine/support/own-keys.js': "\nrequire('../new-data-folder/settings.json');",
    'engine/new-data-folder/settings.json': '{}',
    'engine/codec/z.js': "require('../extra.json');",
    'engine/extra.json': '{}',
  });
  const violations = arch.checkEngineGraph(root);
  assert.deepEqual(violations.map((v) => `${v.group} ${v.key} :${v.line}`), [
    'forbidden engine/codec/z.js -> engine/extra.json :1',
    'forbidden engine/support/own-keys.js -> engine/new-data-folder/settings.json :2',
  ]);
  assert.match(violations[1].message, /engine\/new-data-folder\/ has no rule in ENGINE_GRAPH_RULES/);
  // The data the engine requires today is reached through a written rule: a folder's own file, or a root file a rule names.
  const data = tree({
    ...CLEAN,
    'engine/contract/k2.js': "require('./kinds.json');",
    'engine/contract/kinds.json': '{}',
    'engine/safe-envelope.js': "require('./sdk-safe-codes.json'); require('./errors');",
    'engine/sdk-safe-codes.json': '{}',
  });
  assert.deepEqual(found(data), []);
});

// engine/compat is what is left of the older call shape: the push outcome adapter the SDK facade reads each push result
// through, until typed outcomes replace it. The transport may require it only by the requires enumerated in its rule,
// and the folder holds only the files the rule lists, so neither side can grow unseen and the allowance goes when the
// last enumerated require does.
const COMPAT = {
  ...CLEAN,
  'engine/index.js': "require('./operations/run'); require('./profiles'); require('./errors');",
  'engine/compat/push-result.js': "require('./push-result-reading.js');",
  'engine/compat/push-result-reading.js': '',
  'engine/transport/sdk-facade.js': "require('../compat/push-result.js');",
};
delete COMPAT['engine/compat/sdk.js'];

test('the transport requires engine/compat only by the enumerated requires, and each one still exists', () => {
  const rule = arch.ENGINE_GRAPH_RULES.compat;
  assert.deepEqual(rule.requiredBy, [], 'no folder may require compat as a whole');
  assert.deepEqual(rule.requiredByEdges.map((e) => `${e.from} -> ${e.to}`), ['engine/transport/sdk-facade.js -> engine/compat/push-result.js']);
  for (const e of rule.requiredByEdges) assert.ok(typeof e.why === 'string' && e.why.length > 20, `${e.from} -> ${e.to} says why`);
  assert.deepEqual(rule.files, ['push-result-reading.js', 'push-result.js']);
  assert.deepEqual(arch.compatEdgeFindings(), [], 'the real engine holds exactly the enumerated requires and files');
  assert.deepEqual(found(tree(COMPAT)), []);
  assert.deepEqual(arch.compatEdgeFindings(tree(COMPAT)), []);
});

test('planted: a new transport -> compat require, a new compat file and a gone enumerated require are each red', () => {
  // Another transport module requiring compat, and the facade reaching past push-result.js into the module it reads.
  const wider = tree({
    ...COMPAT,
    'engine/transport/other.js': "require('../compat/push-result.js');",
    'engine/transport/sdk-facade.js': "require('../compat/push-result.js'); require('../compat/push-result-reading.js');",
  });
  assert.deepEqual(found(wider), [
    'forbidden engine/transport/other.js -> engine/compat/push-result.js',
    'forbidden engine/transport/sdk-facade.js -> engine/compat/push-result-reading.js',
  ]);
  assert.match(arch.checkEngineGraph(wider)[0].message, /enumerated requires engine\/transport\/sdk-facade\.js -> engine\/compat\/push-result\.js/);
  assert.deepEqual(arch.compatEdgeFindings(wider).map((f) => f.key), [
    'engine/transport/other.js -> engine/compat/push-result.js',
    'engine/transport/sdk-facade.js -> engine/compat/push-result-reading.js',
  ]);
  // A new file in engine/compat, and a listed one gone.
  const grown = tree({ ...COMPAT, 'engine/compat/new-adapter.js': '' });
  assert.deepEqual(arch.compatEdgeFindings(grown).map((f) => f.key), ['engine/compat/new-adapter.js']);
  const shrunk = { ...COMPAT };
  delete shrunk['engine/compat/push-result-reading.js'];
  shrunk['engine/compat/push-result.js'] = '';
  assert.deepEqual(arch.compatEdgeFindings(tree(shrunk)).map((f) => f.key), ['engine/compat/push-result-reading.js']);
  // Nothing below the two files: a folder under engine/compat is red, and so is each file in it, even when the only
  // require into it comes from push-result.js (a same-unit require the folder graph allows), so the facade reaches it
  // through the one enumerated edge.
  const nested = tree({
    ...COMPAT,
    'engine/compat/push-result.js': "require('./push-result-reading.js'); require('./review-subdir/helper.js');",
    'engine/compat/review-subdir/helper.js': 'module.exports = () => true;',
  });
  assert.deepEqual(found(nested), []);
  assert.deepEqual(arch.compatEdgeFindings(nested).map((f) => f.key), ['engine/compat/review-subdir/', 'engine/compat/review-subdir/helper.js']);
  assert.match(arch.compatEdgeFindings(nested)[0].message, /no folder/);
  const deeper = tree({ ...COMPAT, 'engine/compat/a/b/c.json': '{}' });
  assert.deepEqual(arch.compatEdgeFindings(deeper).map((f) => f.key), ['engine/compat/a/', 'engine/compat/a/b/', 'engine/compat/a/b/c.json']);
  // The enumerated require cut (or its module gone): the allowance is stale and must go with it.
  const cut = tree({ ...COMPAT, 'engine/transport/sdk-facade.js': '' });
  assert.deepEqual(arch.compatEdgeFindings(cut).map((f) => f.key), ['engine/transport/sdk-facade.js -> engine/compat/push-result.js']);
  assert.match(arch.compatEdgeFindings(cut)[0].message, /no longer exists/);
  const gone = { ...COMPAT };
  delete gone['engine/transport/sdk-facade.js'];
  assert.deepEqual(arch.compatEdgeFindings(tree(gone)).map((f) => f.key), ['engine/transport/sdk-facade.js -> engine/compat/push-result.js']);
});

test('planted: a literal module.require is a require to the folder graph; another object\'s .require is not', () => {
  const root = tree({
    ...CLEAN,
    'engine/support/m.js': "module.require('../features/forms/f');",
    'engine/support/n.js': "loader.require('../features/forms/f'); x.module.require('../features/forms/f');",
  });
  assert.deepEqual(found(root), ['upward engine/support/m.js -> engine/features/forms/f.js']);
});
