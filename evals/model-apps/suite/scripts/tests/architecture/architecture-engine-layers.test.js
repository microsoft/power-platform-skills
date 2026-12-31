'use strict'; // @test area=architecture layer=unit kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The file rule for plugins/model-apps/engine/: engine code runs on any JavaScript host, so it gets no
// ambient authority (no Node built-ins, no `process`, no clock, no module state). Which folder may require
// which has one owner, the folder graph check (ENGINE_GRAPH_RULES; its own tests are in
// architecture-engine-graph.test.js). The folder fixtures here are checked through it, and the file rule is
// shown to report none of them. The rule passes today whether engine/ exists or not, and the fixtures below
// prove each part of it bites.
const { PLUGIN_ROOT, TESTS_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkEngineLayers, checkEngineGraph, checkHostNodeImports, internalFactoryRequires, suiteSources, SUITE_TEST_TREES, nodePortsFactoryShape, measures } = require('../helpers/architecture');

function tree(files) {
  const root = makeTempDir('engine-layers-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

const rulesOf = (root) => checkEngineLayers(root).map((v) => `${v.file}:${v.line} ${v.rule}`);
const graphOf = (root) => checkEngineGraph(root).map((v) => `${v.group} ${v.file}:${v.line}`);

test('the plugin engine/ folder follows the file rule (passes while it is absent or empty)', () => {
  const violations = checkEngineLayers();
  assert.deepEqual(violations, [], violations.map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`).join('\n'));
});

test('only engine code and engine/tests may require the internal factory; a require from anywhere else is reported', () => {
  const root = tree({
    'engine/create-with-profile.js': 'module.exports = {};',
    'engine/index.js': "module.exports = require('./create-with-profile.js');",
    'engine/tests/made-up.test.js': "require('../create-with-profile');",
    'scripts/lib/host.js': "const engine = require('../../engine/index.js');",
    'scripts/lib/sneaky.js': "// uses create-with-profile\nconst { createEngineWithProfile } = require('../../engine/create-with-profile.js');",
    'scripts/tests/sneaky.test.js': "\n\nrequire('../../engine/create-with-profile');",
    'hooks/also.js': "require('../engine/create-with-profile.js');",
    'scripts/lib/mentions.js': "// create-with-profile is named here, but not required",
    'scripts/vendor/bundle.js': "require('../../engine/create-with-profile.js');",
  });
  assert.deepEqual(rulesOf(root).sort(), [
    'hooks/also.js:1 internal-factory',
    'scripts/lib/sneaky.js:2 internal-factory',
    'scripts/tests/sneaky.test.js:3 internal-factory',
  ]);
});

// The command line's host is the one module outside the engine that loads the factory, because it hands the factory what the public
// entry does not accept: the command line's own reading of what a run hands back. Every other host is read by the engine's own rule.
test('the command line host is the only module that loads the factory from outside the engine, and the only one that hands it a reading', () => {
  const { INTERNAL_FACTORY_HOSTS } = require('../helpers/architecture.js');
  assert.deepEqual([...INTERNAL_FACTORY_HOSTS], ['scripts/host/engine-node-core.js']);
  const root = tree({
    'engine/create-with-profile.js': 'module.exports = {};',
    'engine/index.js': "module.exports = require('./create-with-profile.js');",
    'scripts/host/engine-node-core.js': "require('../../engine/create-with-profile.js');",
    'scripts/host/another-host.js': "require('../../engine/create-with-profile.js');",
  });
  assert.deepEqual(rulesOf(root).sort(), ['scripts/host/another-host.js:1 internal-factory']);
  // In the plugin: who names the command line's reading, and where a reading is handed to the factory at all.
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const sources = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'vendor' || entry.name === 'node_modules' ? [] : sources(full);
    return /\.(c?js|mjs)$/.test(entry.name) ? [full] : [];
  });
  const named = (pattern) => ['engine', 'scripts', 'hooks'].filter((dir) => fs.existsSync(path.join(PLUGIN_ROOT, dir)))
    .flatMap((dir) => sources(path.join(PLUGIN_ROOT, dir)))
    .filter((file) => pattern.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(PLUGIN_ROOT, file).split(path.sep).join('/')).sort();
  assert.deepEqual(named(/require\((['"])[^'"]*command-line-redaction(?:\.js)?\1\)/), ['scripts/host/engine-node-core.js']);
  assert.deepEqual(named(/\bopenCommandLineReading\b/), ['scripts/host/command-line-redaction.js', 'scripts/host/engine-node-core.js'], 'the reading is made in one module and handed to the factory in one other');
  // The engine's side: the public entry passes the factory a fourth argument of its own only — EMBEDDING, a fixed module constant
  // whose members are the maker of the SDK's host functions, the early check of an App Spec, the operations with a hosted file, the reads
  // of the hosted sample-data plan and the words of a hosted finding, none of which the command line may load — never a reading, and never anything a host hands it.
  const entry = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'index.js'), 'utf8');
  assert.deepEqual(entry.match(/createEngineWithProfile\([^)]*\)/g), ['createEngineWithProfile(taken.ports, taken.profile, taken.options, EMBEDDING)', 'createEngineWithProfile(host, profile, rest, EMBEDDING)']);
  assert.deepEqual(entry.match(/^const EMBEDDING = .*$/gm), ["const EMBEDDING = Object.freeze({ sdkHost: (views) => require('./transport/sdk-host.js').sdkHostFunctions(views), earlyCheck: () => require('./contract/unsupported-items.js'), hosted: () => require('./hosted-operations.js'), planReads: () => require('./transport/data-plan-reads.js'), findings: () => require('./contract/finding-rules.js') });"]);
});

test('the factory rule reads ES-module loads too, and a first-party consumer in a sibling plugin is reported', () => {
  const root = tree({
    'plugins/model-apps/engine/create-with-profile.js': 'module.exports = {};',
    'plugins/model-apps/engine/index.js': "module.exports = require('./create-with-profile.js');",
    'plugins/model-apps/scripts/lib/esm.mjs': "import { createEngineWithProfile } from '../../engine/create-with-profile.js';",
    'plugins/model-apps/scripts/lib/side.mjs': "\nimport '../../engine/create-with-profile.js';",
    'plugins/model-apps/scripts/lib/reexport.mjs': "export * from '../../engine/create-with-profile';",
    'plugins/model-apps/scripts/lib/lazy.js': "const load = () => import('../../engine/create-with-profile.js');",
    'plugins/model-apps/scripts/lib/resolved.js': "const where = require.resolve(`../../engine/create-with-profile.js`);",
    'plugins/model-apps/scripts/lib/fine.mjs': "import { createEngine } from '../../engine/index.js';\n// create-with-profile is named, not loaded",
    'plugins/pcf/scripts/lib/borrow.js': "require('../../../model-apps/engine/create-with-profile.js');",
    'plugins/pcf/engine/tests/borrow.test.mjs': "import x from '../../../model-apps/engine/create-with-profile.js';",
    'plugins/pcf/engine/create-with-profile.js': 'module.exports = {};',
    'plugins/pcf/engine/index.js': "module.exports = require('./create-with-profile.js');",
    'plugins/pcf/node_modules/dep/index.js': "require('../../../../model-apps/engine/create-with-profile.js');",
  });
  const violations = checkEngineLayers(path.join(root, 'plugins', 'model-apps'));
  assert.deepEqual(violations.map((v) => `${v.file}:${v.line} ${v.rule}`).sort(), [
    '../pcf/engine/tests/borrow.test.mjs:1 internal-factory',
    '../pcf/scripts/lib/borrow.js:1 internal-factory',
    'scripts/lib/esm.mjs:1 internal-factory',
    'scripts/lib/lazy.js:1 internal-factory',
    'scripts/lib/reexport.mjs:1 internal-factory',
    'scripts/lib/resolved.js:1 internal-factory',
    'scripts/lib/side.mjs:2 internal-factory',
  ]);
});

test('the factory rule reads a literal module.require, and on a file system that ignores case a path differing only in case', () => {
  const root = tree({
    'engine/create-with-profile.js': 'module.exports = {};',
    'engine/index.js': "module.exports = require('./create-with-profile.js');",
    'scripts/lib/module-require.js': "const f = module.require('../../engine/create-with-profile.js');",
    'scripts/lib/cased.js': "\nconst f = require('../../Engine/Create-With-Profile.js');",
    'scripts/lib/other-require.js': "const f = loader.require('../../engine/create-with-profile.js');",
  });
  // The probe the rule makes: does the factory answer to a name that differs only in case?
  const factory = path.join(root, 'engine', 'create-with-profile.js');
  const caseless = fs.existsSync(factory.replace('create-with-profile', 'CREATE-WITH-PROFILE'));
  const expected = ['scripts/lib/module-require.js:1 internal-factory', ...(caseless ? ['scripts/lib/cased.js:2 internal-factory'] : [])];
  assert.deepEqual(rulesOf(root).sort(), expected.sort());
});

test('an absent engine folder and an empty one both pass', () => {
  assert.deepEqual(checkEngineLayers(tree({ 'scripts/x.js': '' })), []);
  const root = tree({ 'scripts/x.js': '' });
  fs.mkdirSync(path.join(root, 'engine'));
  assert.deepEqual(checkEngineLayers(root), []);
});

test('a clean engine passes: downward requires, the vendored SDK from features, constants, and Node in engine/tests', () => {
  const root = tree({
    'scripts/vendor/cds-maker-sdk.core.cjs': '',
    'engine/index.js': "module.exports = require('./hosts/run');",
    'engine/contract/schema.js': "const LIMIT = 3; module.exports = { LIMIT };",
    'engine/contract/index.js': "module.exports = require('./schema');",
    'engine/planning/plan.js': "const c = require('../contract'); module.exports = (ctx) => ctx.now() + c.LIMIT;",
    'engine/features/forms.js': "require('../planning/plan'); require('../contract/schema'); require('../../scripts/vendor/cds-maker-sdk.core.cjs');",
    'engine/operations/apply.js': "require('../features/forms');",
    'engine/hosts/run.js': "require('../operations/apply');",
    'engine/tests/plan.test.js': "const fs = require('node:fs'); let n = 0; process.exitCode = Date.now() ? 0 : 1;",
  });
  assert.deepEqual(rulesOf(root), []);
});

test('each violation of the file rule is reported with its file, line and rule, and each folder require the fixture plants is the folder graph\'s', () => {
  const root = tree({
    'scripts/vendor/cds-maker-sdk.core.cjs': '',
    'scripts/lib/helper.js': '',
    'engine/contract/a.js': [
      "const fs = require('node:fs');",
      "const path = require('path');",
      "const lodash = require('lodash');",
      "const helper = require('../../scripts/lib/helper');",
      "const plan = require('../planning/p');",
      "const sdk = require('../../scripts/vendor/cds-maker-sdk.core.cjs');",
    ].join('\n'),
    'engine/planning/p.js': [
      "require('../features/f');",
      "require('..');",
      'require(name);',
      'const env = process.env.X;',
      "const { AsyncLocalStorage } = require('node:async_hooks');",
      'const t = Date.now() + Math.random();',
      'let cache = new Map();',
      'var count = 0;',
      'const cache = new Map();',
      'const TABLE = new Set([1, 2]);',
      'const bytes = Buffer.from(text); const u = new URL(text); setTimeout(run, 1);',
      "const run = new Function('return 1'); const later = import('./p.js');",
    ].join('\n'),
    'engine/pages/typescript-script.js': "module.exports = (text) => new Function('exports', text);",
    'engine/context/c.js': "require('../operations/o'); require('../contract/a');",
    'engine/mystery/m.js': "module.exports = 1;",
    'engine/features/f.js': "require('../operations/o'); require('../hosts/h');",
    'engine/operations/o.js': "require('../hosts/h');",
    'engine/hosts/h.js': '',
    'engine/index.js': '',
  });
  assert.deepEqual(rulesOf(root), [
    'engine/contract/a.js:1 node-builtin',
    'engine/contract/a.js:2 node-builtin',
    'engine/contract/a.js:3 package',
    'engine/contract/a.js:4 outside-engine',
    'engine/contract/a.js:6 vendored-sdk',
    'engine/planning/p.js:5 node-builtin',
    'engine/planning/p.js:3 dynamic-require',
    'engine/planning/p.js:4 process',
    'engine/planning/p.js:5 async-context',
    'engine/planning/p.js:6 clock-or-random',
    'engine/planning/p.js:6 clock-or-random',
    'engine/planning/p.js:7 module-state',
    'engine/planning/p.js:8 module-state',
    'engine/planning/p.js:9 module-state',
    'engine/planning/p.js:11 host-api',
    'engine/planning/p.js:11 host-api',
    'engine/planning/p.js:11 host-api',
    'engine/planning/p.js:12 dynamic-code',
    'engine/planning/p.js:12 dynamic-code',
  ]);
  // The folder requires: context and features reach up to operations, a folder with no rule (planning, hosts, mystery)
  // is refused whole, and every require into one is refused where it is written, so neither contract -> planning nor
  // anything planning requires can pass.
  assert.deepEqual(graphOf(root), [
    'forbidden engine/contract/a.js:5',
    'forbidden engine/features/f.js:1',
    'forbidden engine/operations/o.js:1',
    'unruled engine/hosts/h.js:1',
    'unruled engine/mystery/m.js:1',
    'unruled engine/planning/p.js:1',
    'upward engine/context/c.js:1',
    'upward engine/features/f.js:1',
  ]);
});

test('the messages say what to do instead', () => {
  const root = tree({ 'engine/contract/a.js': "const os = require('os');\nlet x;" });
  const messages = checkEngineLayers(root).map((v) => v.message).join('\n');
  assert.match(messages, /port in its per-call context/);
  assert.match(messages, /use a const, or keep the state in the per-call context/);
});

// The Node host adapters are the outermost ring: the code that composes a host may use them, nothing the engine or the
// libraries run may, or a hosted runtime without Node would inherit them.
test('the plugin reaches scripts/host/node/ only from scripts/host/, entry scripts and tests, directly or through another module', () => {
  const violations = checkHostNodeImports();
  assert.deepEqual(violations, [], violations.map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`).join('\n'));
});

test('a require of scripts/host/node/ from engine/ (tests included), scripts/lib/ or hooks/ is reported', () => {
  const root = tree({
    'scripts/host/node/http.js': "require('./clock');",
    'scripts/host/node/clock.js': '',
    'scripts/host/compose.js': "require('./node/http');",
    'scripts/run-thing.js': "require('./host/node/http');",
    'scripts/tests/http.test.js': "require('../host/node/http');",
    'scripts/tests/helpers/h.js': "require('../../host/node/clock.js');",
    'scripts/lib/transport.js': "const ok = require('./other');\nconst { createNodeHttp } = require('../host/node/http');",
    'scripts/lib/other.js': '',
    'scripts/lib/deep/x.js': "require('../../host/node');",
    'hooks/h.js': "require('../scripts/host/node/clock');",
    'engine/features/f.js': "require('../../scripts/host/node/http.js');",
    'engine/tests/t.test.js': "require('../../scripts/host/node/clock');",
  });
  assert.deepEqual(checkHostNodeImports(root).map((v) => `${v.file}:${v.line} ${v.rule}`), [
    'engine/features/f.js:1 host-node',
    'engine/tests/t.test.js:1 host-node',
    'hooks/h.js:1 host-node',
    'scripts/lib/deep/x.js:1 host-node',
    'scripts/lib/transport.js:2 host-node',
  ]);
  assert.match(checkHostNodeImports(root)[0].message, /take the port from the host that composes it/);
});

// Only the hosts compose the Node ports: a scripts/lib file, a hook or an engine file that requires the shared factory or any other
// file of scripts/host/node/ is reported, and so is an engine test that reaches one through a test helper.
test('no scripts/lib file, hook or engine file requires scripts/host/node/, directly or through a test helper', () => {
  const root = tree({
    'scripts/host/node/ports.js': "require('./clock');",
    'scripts/host/node/clock.js': '',
    'scripts/lib/binding.js': "require('../host/node/ports.js');",
    'scripts/lib/other.js': "require('../host/node/clock.js');",
    'scripts/lib/caller.js': "require('./binding.js');",
    'hooks/h.js': "require('../scripts/host/node/ports.js');",
    'engine/state/s.js': "require('../../scripts/host/node/ports.js');",
    'scripts/tests/helpers/h.js': "require('../../lib/binding.js');",
    'engine/tests/t.test.js': "require('../../scripts/tests/helpers/h.js');",
  });
  const found = checkHostNodeImports(root).map((v) => `${v.file}:${v.line}`);
  assert.deepEqual(found, ['engine/state/s.js:1', 'engine/tests/t.test.js:1', 'hooks/h.js:1', 'scripts/lib/binding.js:1', 'scripts/lib/other.js:1']);
});

// A key module of the factory (scripts/host/node/ports/<key>.js) is held to the same rule as the factory itself.
test('a scripts/lib file, hook or engine file that requires one key module of the factory is reported', () => {
  const root = tree({
    'scripts/host/node/ports.js': "require('./ports/clock.js');",
    'scripts/host/node/ports/clock.js': "require('../clock.js');",
    'scripts/host/node/ports/deep/x.js': '',
    'scripts/host/node/clock.js': '',
    'scripts/lib/binding.js': "require('../host/node/ports/clock.js');",
    'scripts/lib/deeper.js': "require('../host/node/ports/deep/x.js');",
    'hooks/h.js': "require('../scripts/host/node/ports/clock.js');",
    'engine/state/s.js': "require('../../scripts/host/node/ports/clock.js');",
  });
  const found = checkHostNodeImports(root).map((v) => `${v.file}:${v.line}`);
  assert.deepEqual(found, ['engine/state/s.js:1', 'hooks/h.js:1', 'scripts/lib/binding.js:1', 'scripts/lib/deeper.js:1']);
});

test('no engine test of the plugin reaches the Node ports', () => {
  const found = checkHostNodeImports().filter((v) => v.file.startsWith('engine/tests/'));
  assert.deepEqual(found.map((v) => `${v.file}:${v.line} ${v.rule}`), []);
});

// The tests live outside the plugin folder (evals/model-apps/suite) and reach the product with relative requires that leave the
// suite, so the rule walks the suite's test trees under the names they had in the plugin and follows those requires into the
// product, directly and through a helper. The tree is laid out as the repository is, so each spelling below is the one a real test
// writes at that depth.
test('a suite test that reaches scripts/host/node/ by a relative path out of the suite is reported under its plugin name', () => {
  const root = tree({
    'plugins/model-apps/scripts/host/node/clock.js': '',
    'plugins/model-apps/scripts/host/node/ports.js': "require('./clock.js');",
    'plugins/model-apps/scripts/lib/binding.js': "require('../host/node/ports.js');",
    'evals/model-apps/suite/engine/tests/probe.test.js': "require('../../../../../plugins/model-apps/scripts/host/node/clock.js');",
    'evals/model-apps/suite/engine/tests/via-helper.test.js': "\nrequire('../../scripts/tests/helpers/h.js');",
    'evals/model-apps/suite/engine/tests/fine.test.js': "require('../../../../../plugins/model-apps/engine/index.js');",
    'evals/model-apps/suite/scripts/tests/helpers/h.js': "require('../../../../../../plugins/model-apps/scripts/lib/binding.js');",
    'evals/model-apps/suite/scripts/tests/allowed.test.js': "require('../../../../../plugins/model-apps/scripts/host/node/clock.js');",
    'evals/model-apps/suite/scripts/run-tests.js': "require('../../../../plugins/model-apps/scripts/host/node/clock.js');",
  });
  const found = checkHostNodeImports(path.join(root, 'plugins', 'model-apps'), path.join(root, 'evals', 'model-apps', 'suite')).map((v) => `${v.file}:${v.line} ${v.rule}`);
  assert.deepEqual(found, ['engine/tests/probe.test.js:1 host-node', 'engine/tests/via-helper.test.js:2 host-node', 'scripts/lib/binding.js:1 host-node']);
  // The real scan has the suite's trees in its scope: losing them would make the checks above pass on nothing.
  const suite = suiteSources(PLUGIN_ROOT, TESTS_ROOT, SUITE_TEST_TREES, new Set());
  assert.ok(suite.filter((f) => f.includes(`${path.sep}engine${path.sep}tests${path.sep}`)).length > 100 && suite.some((f) => f.endsWith('run-tests.js')), 'the suite\'s engine tests and runner are scanned');
});

test('a suite script test that loads the internal factory by a relative path out of the suite is reported, as it was inside the plugin', () => {
  const root = tree({
    'plugins/model-apps/engine/create-with-profile.js': 'module.exports = {};',
    'plugins/model-apps/engine/index.js': "module.exports = require('./create-with-profile.js');",
    'evals/model-apps/suite/scripts/tests/sneaky.test.js': "\nrequire('../../../../../plugins/model-apps/engine/create-with-profile.js');",
    'evals/model-apps/suite/scripts/run-tests.js': "require('../../../../plugins/model-apps/engine/create-with-profile');",
    'evals/model-apps/suite/engine/tests/made-up.test.js': "require('../../../../../plugins/model-apps/engine/create-with-profile.js');",
  });
  const found = internalFactoryRequires(path.join(root, 'plugins', 'model-apps'), path.join(root, 'evals', 'model-apps', 'suite')).map((v) => `${v.file}:${v.line} ${v.rule}`).sort();
  assert.deepEqual(found, ['scripts/run-tests.js:1 internal-factory', 'scripts/tests/sneaky.test.js:2 internal-factory']);
});

test('a sibling plugin\'s load of the internal factory is reported however the relative path is spelled', () => {
  const root = tree({
    'plugins/model-apps/engine/create-with-profile.js': 'module.exports = {};',
    'plugins/model-apps/engine/index.js': "module.exports = require('./create-with-profile.js');",
    'plugins/pcf/scripts/tests/roundabout.test.js': "require('./../../../model-apps/scripts/../engine/create-with-profile');",
    'plugins/pcf/scripts/tests/relative.test.js': "\nrequire('../../../model-apps/engine/create-with-profile.js');",
    'plugins/pcf/scripts/tests/public.test.js': "require('../../../model-apps/engine/index.js');",
  });
  const found = internalFactoryRequires(path.join(root, 'plugins', 'model-apps'), path.join(root, 'evals', 'model-apps', 'suite')).map((v) => `${v.file}:${v.line} ${v.rule}`).sort();
  assert.deepEqual(found, ['../pcf/scripts/tests/relative.test.js:2 internal-factory', '../pcf/scripts/tests/roundabout.test.js:1 internal-factory']);
});

// Every host binds the engine through this one factory, so its shape is what they share: one export, and a fresh frozen set of
// ports per call, one property per port. Which ports it holds is not pinned: a change that needs one adds it.
test('the shared Node ports factory is plain: one export, nodePorts, answering a fresh frozen object of ports', () => {
  const ports = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
  assert.deepEqual(Object.keys(ports), ['nodePorts']);
  const a = ports.nodePorts();
  const b = ports.nodePorts();
  assert.ok(Object.isFrozen(a) && a !== b, 'each call makes its own set');
  assert.ok(Object.keys(a).length > 0);
  for (const [name, port] of Object.entries(a)) assert.equal(typeof port, 'object', `${name} is a port object`);
});

// The factory's key modules share one shape too, so a binding takes a key the same way whichever it is: ports/<key>.js exports one
// function, `<key>Port`, answering a frozen port object; a key the factory composes is the same port it hands out. Both directions:
// every key module has that shape, and every key nodePorts hands out is a line of its tables with its own module (nodePortsFactoryShape),
// so a key written inline in ports.js, lazily or on request, fails here.
test('each key module of the factory exports one function, <key>Port, answering a frozen port; a composed key is the factory\'s', () => {
  const dir = path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'ports');
  const keys = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
  assert.ok(keys.length > 0);
  // What a key present only on request needs (ports.js GIVEN); every other key ignores it.
  const options = { languageReads: { load: () => ({}), request: async () => null } };
  const composed = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js').nodePorts(options);
  const shape = nodePortsFactoryShape(path.join(PLUGIN_ROOT));
  assert.deepEqual(shape.findings, []);
  for (const key of Object.keys(composed)) {
    assert.ok(shape.keys.includes(key) && keys.includes(key), `nodePorts hands out ${key}: it must be a KEYS or GIVEN line with its module ports/${key}.js`);
  }
  for (const key of keys) {
    const mod = require(path.join(dir, `${key}.js`));
    assert.deepEqual(Object.keys(mod).filter((n) => n.endsWith('Port')), [`${key}Port`], key);
    const port = mod[`${key}Port`](options);
    assert.ok(port && typeof port === 'object' && Object.isFrozen(port), `${key}Port answers a frozen port object`);
    if (key in composed) assert.deepEqual(Object.keys(port), Object.keys(composed[key]), `${key}: the factory's port has the same members`);
  }
});

// The operation closure excuses the host making a port (helpers/op-closure.js OPS_PROFILE.portMakers): the maker's call, and the
// adapter constructor listed beside it when the maker's own module calls it during the call. That is true only while making a port is
// just that, so each listed maker is made here in a fresh process (fixtures/port-maker-purity/probe.js), on every branch of its
// options, and must do no file, environment, clock, timer, random, os or child-process work in its call, load no module unless the
// case lists it below (and a module it loads must do none of that work when it loads), run every adapter constructor it is listed as
// wrapping in one of its cases, and answer a frozen plain object whose own members are functions (nodePorts: getters of such ports).
// The table and the files of scripts/host/node/ports/ must agree, so a new key is a decision, not a gap.
const PURITY_PROBE = path.join(SORTED_TESTS_DIR, 'fixtures', 'port-maker-purity', 'probe.js');
const probeMaker = (root, rel, name, options = 'none', wraps = []) => {
  const { spawnSync } = require('node:child_process');
  const run = spawnSync(process.execPath, [PURITY_PROBE, root, rel, name, options, wraps.join(',')], { encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, `${rel}#${name}: ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split('\n').pop());
};
// The makers that load modules when made, and WHICH modules each may load (in a fresh process: a module already loaded is not
// loaded again). What they load is counted against an operation that makes them (op-closure.js says so beside the table); a module
// outside its list is red, so is one that does file, environment, clock, timer, random, os or child-process work at its top level,
// and a case that loads nothing is stale.
//   - locksPort with `leaseHelpersNow` takes the lease helpers in the call (state-locks.js loadLeaseHelpers): apply-snapshot-store.js
//     and what it needs;
//   - nodePorts with `leaseHelpersNow` does the same through ports/locks.js leaseHelpersNow, loading that key module and state-locks.js
//     first (ports.js itself is the maker's module, loaded already);
//   - receiptsPort takes the safe-fs.js and apply-snapshot-store.js helpers when made;
//   - managedBindingsPort answers the store managed-bindings-store.js makes when it loads, which takes the files, url, redact, hash,
//     entropy and locks ports and the page-ownership and record-lease helpers;
//   - nodePorts with `languageReads` makes its `languages` key in the call (ports.js GIVEN), loading ports/languages.js.
const LEASE_HELPER_LOADS = [
  'scripts/host/apply-snapshot-store.js', 'scripts/host/apply-snapshot.js', 'engine/state/apply-snapshot.js', 'scripts/host/node/ports.js',
  'scripts/host/node/ports/entropy.js', 'scripts/host/process-owner.js', 'scripts/host/rename-retry.js', 'scripts/host/output-redaction.js',
  'engine/contract/output-redaction.js', 'engine/contract/token-shapes.js', 'engine/contract/token-spellings.js', 'engine/contract/token-bytes.js', 'engine/transport/stored-text-scrub.js',
  'engine/support/url-query.js', 'engine/support/token-scrub.js', 'engine/support/utf8.js', 'engine/support/errors.js', 'engine/support/bytes.js', 'engine/support/base64.js',
];
const LOADS_WHEN_MADE = {
  'scripts/host/node/ports/locks.js#locksPort lease': LEASE_HELPER_LOADS,
  'scripts/host/node/ports.js#nodePorts lease': ['scripts/host/node/ports/locks.js', 'scripts/host/node/state-locks.js', ...LEASE_HELPER_LOADS],
  'scripts/host/node/ports/receipts.js#receiptsPort none': ['scripts/host/safe-fs.js', ...LEASE_HELPER_LOADS],
  'scripts/host/node/ports/managedBindings.js#managedBindingsPort none': [
    ...LEASE_HELPER_LOADS, 'scripts/host/node/managed-bindings-store.js', 'scripts/host/page-ownership-records.js', 'engine/state/page-ownership-records.js',
    'engine/state/hashing.js', 'engine/support/sha256.js', 'engine/support/hash-blocks.js', 'engine/support/push-facts.js', 'engine/support/hash.js',
    'scripts/host/node/ports/files.js', 'scripts/host/node/state-files.js', 'scripts/host/node/ports/url.js', 'scripts/host/node/url.js',
    'scripts/host/node/ports/redact.js', 'scripts/host/node/ports/hash.js', 'scripts/host/node/ports/locks.js', 'scripts/host/node/state-locks.js',
    'scripts/host/record-lease.js', 'engine/state/record-lease.js',
  ],
  'scripts/host/node/ports.js#nodePorts languages': ['scripts/host/node/ports/languages.js', 'scripts/host/node/languages.js'],
};
// What is wrong with one probed making, given the modules the case may load (none unless it is listed above).
const purityFindings = (c, { touches, loads, loadTouches, problems }, allowed = LOADS_WHEN_MADE[c]) => [
  ...problems.map((p) => `${c}: ${p}`),
  ...touches.map((t) => `${c} does work when made: ${t}`),
  ...loadTouches.map((t) => `${c} loads a module that does work when it loads: ${t}`),
  ...loads.filter((m) => !(allowed || []).includes(m)).map((m) => `${c} loads ${m} when made`),
  ...(allowed && loads.length === 0 ? [`${c} no longer loads a module when made: drop its line`] : []),
];
test('each Node port maker the operation closure excuses is pure: it makes a frozen port, does no I/O and loads only what it is listed to', { timeout: 60000 }, () => {
  const { OPS_PROFILE } = require('../helpers/op-closure.js');
  const root = path.join(PLUGIN_ROOT);
  const keys = fs.readdirSync(path.join(root, 'scripts', 'host', 'node', 'ports')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
  const listed = Object.entries(OPS_PROFILE.portMakers).flatMap(([rel, makers]) => Object.keys(makers).map((name) => `${rel}#${name}`));
  const expected = ['scripts/host/node/ports.js#nodePorts', 'scripts/host/node/clock.js#createNodeClock', 'scripts/host/node/url.js#createNodeUrl',
    ...keys.map((k) => `scripts/host/node/ports/${k}.js#${k}Port`)];
  assert.deepEqual([...listed].sort(), [...expected].sort(), 'OPS_PROFILE.portMakers lists exactly the Node port makers: a new key needs its line there');
  for (const rel of Object.keys(OPS_PROFILE.portMakers)) assert.ok(!(rel in OPS_PROFILE.factories), `${rel}: a port maker is not a factory`);
  for (const [rel, makers] of Object.entries(OPS_PROFILE.portMakers)) {
    for (const [name, wraps] of Object.entries(makers)) {
      assert.equal(typeof require(path.join(root, rel))[name], 'function', `${rel}#${name}`);
      for (const wrap of wraps) {
        const [file, fn] = wrap.split('#');
        assert.equal(typeof require(path.join(root, file))[fn], 'function', `${rel}#${name} wraps ${wrap}`);
      }
    }
  }
  // Every branch a maker takes on its options, so each adapter constructor it is listed as wrapping is run by some case: locksPort
  // with `fs` makes the refused locks (createRefusedStateLocks), with lease helpers handed in or taken now the Node locks; filesPort
  // with `fs` makes the state files on the caller's fs; nodePorts with `fs` takes no lease helpers whatever else it is given.
  const cases = listed.map((maker) => `${maker} ${maker.endsWith('#languagesPort') ? 'languages' : 'none'}`).concat([
    'scripts/host/node/ports/locks.js#locksPort lease', 'scripts/host/node/ports/locks.js#locksPort fs', 'scripts/host/node/ports/locks.js#locksPort helpers',
    'scripts/host/node/ports/files.js#filesPort fs',
    'scripts/host/node/ports.js#nodePorts lease', 'scripts/host/node/ports.js#nodePorts languages', 'scripts/host/node/ports.js#nodePorts fs',
  ]);
  const findings = [];
  const run = new Set();
  for (const c of cases) {
    const [maker, options] = c.split(' ');
    const [rel, name] = maker.split('#');
    const result = probeMaker(root, rel, name, options, OPS_PROFILE.portMakers[rel][name]);
    findings.push(...purityFindings(c, result));
    for (const wrap of result.wraps) run.add(`${maker} wraps ${wrap}`);
  }
  assert.deepEqual(findings, []);
  for (const c of Object.keys(LOADS_WHEN_MADE)) assert.ok(cases.includes(c), `${c}: a listed load case is probed`);
  const wrapsListed = listed.flatMap((maker) => { const [rel, name] = maker.split('#'); return OPS_PROFILE.portMakers[rel][name].map((w) => `${maker} wraps ${w}`); });
  assert.deepEqual([...run].sort(), wrapsListed.sort(), 'every adapter constructor a maker is excused for wrapping is run by one of its cases');
});

test('planted: the purity probe reports each kind of work a maker does, a load in its call, and a port that is not frozen plain functions', { timeout: 60000 }, () => {
  const root = path.join(SORTED_TESTS_DIR, 'fixtures', 'port-maker-purity');
  const touched = (name, what) => assert.ok(probeMaker(root, 'impure.js', name).touches.includes(what), `${name}: ${what}`);
  // The APIs owned by a prototype or reached through another module, so a spy on the instance alone would miss them.
  touched('perfPort', 'performance.now');
  touched('perfHooksPort', 'performance.now');
  touched('hrtimePort', 'process.hrtime');
  touched('hrtimeBigintPort', 'process.hrtime.bigint');
  touched('webRandomPort', 'webcrypto.getRandomValues');
  touched('webUuidPort', 'webcrypto.randomUUID');
  touched('osPort', 'os.hostname');
  touched('cwdPort', 'process.cwd');
  touched('immediatePort', 'timer.setImmediate');
  touched('timersModulePort', 'timers.setTimeout');
  touched('microtaskPort', 'timer.queueMicrotask');
  touched('filePort', 'fs.existsSync');
  touched('takenFilePort', 'fs.readFileSync'); // a reference taken when the module loaded
  touched('envPort', 'env.PATH');
  touched('clockPort', 'Date.now');
  touched('datePort', 'new Date()');
  touched('timerPort', 'timer.setTimeout');
  touched('randomPort', 'Math.random');
  touched('cryptoPort', 'crypto.randomUUID');
  touched('childPort', 'child_process.execFileSync');
  assert.deepEqual(probeMaker(root, 'impure.js', 'loadingPort'), { touches: [], loads: ['loaded.js'], loadTouches: [], wraps: [], problems: [] });
  // A load is red unless the case lists the module, and a listed module that does work when it loads is red as well.
  const loading = probeMaker(root, 'impure.js', 'loadingPort');
  assert.deepEqual(purityFindings('loadingPort', loading), ['loadingPort loads loaded.js when made']);
  assert.deepEqual(purityFindings('loadingPort', loading, ['other.js']), ['loadingPort loads loaded.js when made']);
  assert.deepEqual(purityFindings('loadingPort', loading, ['loaded.js']), []);
  const topLevel = probeMaker(root, 'impure.js', 'topLevelPort');
  assert.deepEqual(topLevel.touches, []);
  assert.deepEqual(topLevel.loads, ['top-level.js']);
  for (const what of ['top-level.js: fs.readFileSync', 'top-level.js: Date.now', 'top-level.js: env.HOME']) assert.ok(topLevel.loadTouches.includes(what), what);
  assert.equal(purityFindings('topLevelPort', topLevel, ['top-level.js']).length, topLevel.loadTouches.length);
  assert.deepEqual(purityFindings('loadingPort', { ...loading, loads: [] }, ['loaded.js']), ['loadingPort no longer loads a module when made: drop its line']);
  // Which of the constructors a maker is listed as wrapping its call ran: an unexercised one shows as missing.
  assert.deepEqual(probeMaker(root, 'impure.js', 'wrappingPort', 'none', ['adapter.js#createA', 'adapter.js#createB']).wraps, ['adapter.js#createA']);
  assert.deepEqual(probeMaker(root, 'impure.js', 'openPort').problems, ['openPort is not frozen']);
  assert.deepEqual(probeMaker(root, 'impure.js', 'dataPort').problems, ['dataPort.limit is not a function']);
  assert.deepEqual(probeMaker(root, 'impure.js', 'inheritedPort').problems, ['inheritedPort inherits from a prototype of its own']);
  assert.deepEqual(probeMaker(root, 'impure.js', 'accessorPort').problems, ['accessorPort.read is an accessor']);
});

test('planted: a key written in the factory itself — an adapter required there, an inline port, a line without its module — is reported', () => {
  const factory = (keys, given = '', head = '') => `'use strict';\n${head}const KEYS = Object.freeze({\n${keys}});\n${given}module.exports = {};\n`;
  const good = "  clock: () => require('./ports/clock.js').clockPort(),\n  // a comment line\n\n";
  const shapeOf = (text, extra = {}) => nodePortsFactoryShape(tree({ 'scripts/host/node/ports.js': text, 'scripts/host/node/ports/clock.js': '', ...extra }));
  assert.deepEqual(shapeOf(factory(good)), { keys: ['clock'], findings: [] });
  const given = "const GIVEN = Object.freeze({\n  languages: (o) => (o.languageReads === undefined ? undefined : require('./ports/languages.js').languagesPort(o)),\n});\n";
  assert.deepEqual(shapeOf(factory(good, given), { 'scripts/host/node/ports/languages.js': '' }), { keys: ['clock', 'languages'], findings: [] });
  const planted = {
    'an adapter required at the top (the old shape)': [factory(good, '', "const { createNodeFoo } = require('./foo.js');\n"), /requires \.\/foo\.js/],
    'a lazy KEYS line over an adapter': [factory(`${good}  foo: () => require('./foo.js').createNodeFoo(),\n`), /requires \.\/foo\.js[\s\S]*KEYS\.foo does not make its port/],
    'an inline port with no require': [factory(`${good}  foo: () => Object.freeze({ now: () => Date.now() }),\n`), /KEYS\.foo does not make its port[\s\S]*KEYS\.foo has no module/],
    'a GIVEN line over an adapter': [factory(good, "const GIVEN = Object.freeze({\n  foo: (o) => (o.fooReads === undefined ? undefined : require('./foo.js').createNodeFoo(o.fooReads)),\n});\n"), /requires \.\/foo\.js[\s\S]*GIVEN\.foo does not make its port[\s\S]*GIVEN\.foo has no module/],
    'a key made from another key\'s module': [factory(`${good}  foo: () => require('./ports/clock.js').clockPort(),\n`), /KEYS\.foo does not make its port[\s\S]*KEYS\.foo has no module/],
    'a line that is not one key': [factory(`${good}  ...require('./ports/clock.js'),\n`), /is not one line of <key>/],
    'no KEYS table': ["'use strict';\nmodule.exports = { nodePorts: () => ({ clock: require('./ports/clock.js').clockPort() }) };\n", /has no KEYS table/],
  };
  for (const [what, [text, finding]] of Object.entries(planted)) assert.match(shapeOf(text).findings.join('\n'), finding, what);
});

test('planted: a literal module.require of scripts/host/node/ is reported like require; another object\'s .require is not', () => {
  const root = tree({
    'scripts/host/node/http.js': '',
    'scripts/host/compose.js': "require('./node/http');",
    'scripts/lib/m.js': "module.require('../host/node/http');",
    'scripts/lib/n.js': "\nconst c = module.require('../host/compose');",
    'scripts/lib/o.js': "loader.require('../host/node/http'); x.module.require('../host/node/http');",
  });
  assert.deepEqual(checkHostNodeImports(root).map((v) => `${v.file}:${v.line} ${v.rule}`), [
    'scripts/lib/m.js:1 host-node',
    'scripts/lib/n.js:2 host-node',
  ]);
  // The file rule reads it the same way: a computed module.require cannot be checked, like a computed require.
  assert.deepEqual(rulesOf(tree({ 'engine/support/x.js': "module.require(name);\nloader.require(name);" })), ['engine/support/x.js:1 dynamic-require']);
});

test('a route to scripts/host/node/ through a composition module or an entry script is reported where it leaves the allowed ring, and skill scripts are checked', () => {
  const root = tree({
    'scripts/host/node/http.js': '',
    'scripts/host/compose.js': "require('./node/http');",
    'scripts/host/plain.js': "require('./ports-only');",
    'scripts/host/ports-only.js': '',
    'scripts/run-thing.js': "require('./host/compose');",
    'scripts/lib/a.js': "require('./b');",
    'scripts/lib/b.js': "require('../host/compose');",
    'scripts/lib/c.js': "require('../run-thing');",
    'scripts/lib/d.js': "require('../host/plain');",
    'scripts/lib/cycle-1.js': "require('../host/loop-1');",
    'scripts/host/loop-1.js': "require('./loop-2');",
    'scripts/host/loop-2.js': "require('./loop-1');",
    'engine/tests/helpers/h.js': "require('../../../scripts/host/compose.js');",
    'skills/do-thing/scripts/run.js': "require('../../../scripts/host/node/http');",
    'skills/do-other/scripts/run.js': "require('../../../scripts/run-thing');",
  });
  const found = checkHostNodeImports(root);
  assert.deepEqual(found.map((v) => `${v.file}:${v.line} ${v.rule}`), [
    'engine/tests/helpers/h.js:1 host-node',
    'scripts/lib/b.js:1 host-node',
    'scripts/lib/c.js:1 host-node',
    'skills/do-other/scripts/run.js:1 host-node',
    'skills/do-thing/scripts/run.js:1 host-node',
  ]);
  assert.match(found.find((v) => v.file === 'scripts/lib/b.js').message, /scripts\/host\/compose\.js.*scripts\/host\/node\/http\.js/);
});

test('planted: the old scripts/lib path of a moved host module may re-export it, a caller of that path is reported, and so is an alias that holds code', () => {
  const alias = (target) => `'use strict';\n// Moved to ${target}. This path keeps working for existing callers.\nmodule.exports = require('../host/${target}');\n`;
  const root = tree({
    'scripts/host/node/http.js': '',
    'scripts/host/compose.js': "require('./node/http');",
    'scripts/lib/compose.js': alias('compose.js'),
    'scripts/lib/uses-old-path.js': "require('./compose');",
    'scripts/lib/not-an-alias.js': "'use strict';\n// Moved.\nconst c = require('../host/compose.js');\nmodule.exports = { ...c, extra: 1 };\n",
    'scripts/lib/no-comment.js': "'use strict';\nmodule.exports = require('../host/compose.js');\n",
    'scripts/lib/adapter-alias.js': "'use strict';\n// Moved.\nmodule.exports = require('../host/node/http.js');\n",
    'scripts/run-thing.js': "require('./lib/compose');",
  });
  assert.deepEqual(checkHostNodeImports(root).map((v) => `${v.file}:${v.line} ${v.rule}`), [
    'scripts/lib/adapter-alias.js:3 host-node',
    'scripts/lib/no-comment.js:2 host-node',
    'scripts/lib/not-an-alias.js:3 host-node',
    'scripts/lib/uses-old-path.js:1 host-node',
  ]);
});

// The leaf aliases into scripts/host/, each left by a module that really moved there from scripts/lib/ ('<old path> -> <new path>',
// as the leaf-aliases baseline spells it). None today: the modules that compose the Node host were made under scripts/host/ and never
// shipped under scripts/lib/, so no caller, inside the plugin or outside it, can hold an old path to them, and an alias would serve
// nobody and read as a compatibility promise. A module that does move may leave one (the planted test above; guardrails.md): the move
// adds its row here, so an alias into the host is always a recorded move and never a path that was simply written.
const HOST_ALIASES_LEFT_BY_A_MOVE = [];
test('the leaf aliases into scripts/host/ are the listed ones, each left by a real move: none today', () => {
  const toHost = Object.keys(measures['leaf-aliases']().groups.aliases).filter((key) => key.split(' -> ')[1].startsWith('scripts/host/'));
  assert.deepEqual(toHost.sort(), [...HOST_ALIASES_LEFT_BY_A_MOVE].sort());
});

// A require cycle inside the ring must not hide a route: each search is its own, so a module met on the way to another is not
// remembered as reaching nothing. Both callers are reported whichever of the two ring modules is searched first.
for (const order of ['a-first', 'b-first']) {
  test(`a route through a require cycle in the ring is reported for every caller (${order})`, () => {
    const files = {
      'scripts/host/node/http.js': '',
      'scripts/host/ring-a.js': "require('./ring-b');\nrequire('./node/http');",
      'scripts/host/ring-b.js': "require('./ring-a');",
    };
    if (order === 'a-first') {
      files['engine/aa.js'] = "require('../scripts/host/ring-a');";
      files['skills/zz/run.js'] = "require('../../scripts/host/ring-b');";
    } else {
      files['engine/aa.js'] = "require('../scripts/host/ring-b');";
      files['skills/zz/run.js'] = "require('../../scripts/host/ring-a');";
    }
    const found = checkHostNodeImports(tree(files));
    assert.deepEqual(found.map((v) => `${v.file}:${v.line} ${v.rule}`), ['engine/aa.js:1 host-node', 'skills/zz/run.js:1 host-node']);
  });
}
