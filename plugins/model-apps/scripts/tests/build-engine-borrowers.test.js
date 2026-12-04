'use strict'; // @test area=build layer=unit kind=guard
// The modules that read back what a build wrote — verify, teardown, the settlement of declared rules and flows, and the restore of a
// downloaded persona — share readers and projections with the build (the dashboard, form and role lookups, the view projection, the
// business-rule and BPF filters, the BPF and persona-role mappings, mapLimit). They take them from the modules those live in, never
// from host/sdk-build.js: a reader that loads the build engine for a filter is tied to the whole build and sits in its require cycle.
// verify-spec does not load the table provisioning (host/entity-provision.js) either: the two answers it reads from there (whether a
// column's visualization is unsupported, and the language code) live in modules of their own.
// Held by the require graph of helpers/architecture.js, where every require counts: one inside a function like one at the top of a
// file, under any name, beside any other.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./helpers/architecture');

const BUILD = 'scripts/host/sdk-build.js';
// The table provisioning is its Node binding and the engine's half the binding hands its ports to.
const PROVISION = ['scripts/host/entity-provision.js', 'engine/features/tables/entity-provision.js'];

// The modules `start` requires directly through which `target` can be reached (`target` itself when it is required directly).
// Empty when `start` never reaches it, however indirectly.
function routesTo(nodes, start, target) {
  const node = nodes.get(start);
  assert.ok(node, `${start} is in the graph`);
  return [...node.edges].filter((hop) => hop === target || arch.closureOf(nodes, hop).has(target)).sort();
}

// The command-line entry scripts of a graph (scripts/*.js, the spec linter scripts/lint-app-spec.js among them): a reader that reaches
// one loads a whole command, its flag parsing and whatever that command runs.
const entryScripts = (nodes) => [...nodes.keys()].filter((key) => /^scripts\/[^/]+\.js$/.test(key)).sort();

// Every route from each of `starts` to each of `targets` (bar the start itself), as `start -> first hop -> target`, and every require
// that cannot be followed in ANY module a start reaches, itself included: one whose argument is not a literal, and one that resolves
// to no file. Neither can be shown not to be a route, wherever it sits. The one predicate of this file: the planted graph below and
// the plugin's own are judged by it alike.
function routesFrom(nodes, starts, targets) {
  const found = [];
  for (const start of starts) {
    for (const target of targets) {
      if (target === start) continue;
      for (const hop of routesTo(nodes, start, target)) found.push(`${start} -> ${hop} -> ${target}`);
    }
    for (const mod of [...arch.closureOf(nodes, start)].sort()) {
      const node = nodes.get(mod);
      for (const line of node.dynamicRequires || []) found.push(`${start} reaches ${mod}:${line}, a require the graph cannot follow`);
      for (const { spec, line } of node.missing || []) found.push(`${start} reaches ${mod}:${line}, '${spec}', a require that resolves to no file`);
    }
  }
  return found;
}

function tree(files) {
  const root = makeTempDir('borrowers-fixture-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

test('the check bites: a lazy require, a direct one, an aliased one beside an allowed one, and one through another module are routes', () => {
  const root = tree({
    'scripts/host/sdk-build.js': "module.exports = { bpfFilter() {} };\n",
    // A made-up tree, not the plugin's: the key is assembled so the move tool, which repoints any
    // written-out path of a module that moved, leaves this fixture's file where the test needs it.
    [['scripts/lib', 'bpf-def.js'].join('/')]: "module.exports = { bpfFilter() {} };\n",
    'scripts/lib/helper.js': "const b = () => require('../host/sdk-build.js');\nmodule.exports = { f: () => b() };\n",
    'scripts/lib/clean.js': "const { bpfFilter } = require('./bpf-def.js');\nmodule.exports = { bpfFilter };\n",
    'scripts/lib/settles.js': "const { f } = require('./helper.js');\nrequire('./clean.js');\nmodule.exports = { f };\n",
    'scripts/lib/lazy.js': "const sdkBuild = () => require('../host/sdk-build.js');\nmodule.exports = (n) => sdkBuild().bpfFilter(n);\n",
    'scripts/lib/aliased.js': "const { bpfFilter } = require('./bpf-def.js');\nconst engine = require('../host/sdk-build');\nmodule.exports = { bpfFilter, engine };\n",
    'scripts/lib/renamed.js': "const { bpfFilter: filter } = require('./bpf-def.js');\nconst { bpfFilter: other } = require('../host/sdk-build.js');\nmodule.exports = { filter, other };\n",
    'scripts/lib/dynamic.js': "const name = '../host/sdk-build.js';\nmodule.exports = () => require(name);\n",
    'scripts/lint-app-spec.js': "module.exports = {};\n",
    'scripts/verify.js': "require('./lib/reads.js');\nmodule.exports = {};\n",
    'scripts/lib/reads.js': "const { review } = require('./review.js');\nconst { lint } = require('./lints.js');\nconst { gone } = require('./absent.js');\nmodule.exports = { review, lint, gone };\n",
    'scripts/lib/review.js': "exports.review = () => { const name = '../host/sdk-build.js'; return require(name); };\n",
    'scripts/lib/lints.js': "exports.lint = () => require('../lint-app-spec.js');\n",
    'scripts/lib/absent.js': "exports.gone = () => require('./no-such-module.js');\n",
  });
  const nodes = arch.buildGraph(root);
  const at = (file) => `scripts/lib/${file}`;
  assert.deepStrictEqual(routesFrom(nodes, [at('settles.js')], [BUILD]), [`${at('settles.js')} -> ${at('helper.js')} -> ${BUILD}`]);
  assert.deepStrictEqual(routesFrom(nodes, [at('lazy.js')], [BUILD]), [`${at('lazy.js')} -> ${BUILD} -> ${BUILD}`]);
  assert.deepStrictEqual(routesFrom(nodes, [at('aliased.js')], [BUILD]), [`${at('aliased.js')} -> ${BUILD} -> ${BUILD}`]);
  assert.deepStrictEqual(routesFrom(nodes, [at('renamed.js')], [BUILD]), [`${at('renamed.js')} -> ${BUILD} -> ${BUILD}`]);
  assert.deepStrictEqual(routesFrom(nodes, [at('dynamic.js')], [BUILD]), [`${at('dynamic.js')} reaches ${at('dynamic.js')}:2, a require the graph cannot follow`]);
  // Below an intermediate module, from an entry script: a computed require, a lazy require of the linter, and a require of no file.
  assert.deepStrictEqual(routesFrom(nodes, ['scripts/verify.js'], [BUILD, ...entryScripts(nodes)]), [
    `scripts/verify.js -> ${at('reads.js')} -> scripts/lint-app-spec.js`,
    `scripts/verify.js reaches ${at('absent.js')}:1, './no-such-module.js', a require that resolves to no file`,
    `scripts/verify.js reaches ${at('review.js')}:1, a require the graph cannot follow`,
  ]);
  assert.deepStrictEqual(routesFrom(nodes, [at('clean.js')], [BUILD]), []);
});

const READERS = [
  'scripts/host/verify-spec.js',
  'scripts/verify-model-app.js',
  'scripts/host/sdk-teardown.js',
  'scripts/host/rule-settlement.js',
  'scripts/host/bpf-settlement.js',
  'engine/features/app/persona-restore.js',
];

test('verify, teardown, the settlements of declared rules and flows and the persona restore never load the build, nor any other command-line or lint script', () => {
  const nodes = arch.buildGraph();
  assert.ok(entryScripts(nodes).includes('scripts/lint-app-spec.js') && entryScripts(nodes).includes('scripts/build-model-app.js'));
  assert.deepStrictEqual(routesFrom(nodes, READERS, [BUILD, ...entryScripts(nodes)]), []);
});

test('verify-spec never loads the table provisioning', () => {
  assert.deepStrictEqual(routesFrom(arch.buildGraph(), ['scripts/host/verify-spec.js'], PROVISION), []);
});