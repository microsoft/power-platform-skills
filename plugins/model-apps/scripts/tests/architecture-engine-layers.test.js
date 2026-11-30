'use strict'; // @test area=architecture layer=unit kind=guard
// The file rule for plugins/model-apps/engine/: engine code runs on any JavaScript host, so it gets no
// ambient authority (no Node built-ins, no `process`, no clock, no module state). Which folder may require
// which has one owner, the folder graph check (ENGINE_GRAPH_RULES; its own tests are in
// architecture-engine-graph.test.js). The folder fixtures here are checked through it, and the file rule is
// shown to report none of them. The rule passes today whether engine/ exists or not, and the fixtures below
// prove each part of it bites.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkEngineLayers, checkEngineGraph, checkHostNodeImports, measures } = require('./helpers/architecture');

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
    'scripts/vendor/cds-maker-sdk.v2.core.cjs': '',
    'engine/index.js': "module.exports = require('./hosts/run');",
    'engine/contract/schema.js': "const LIMIT = 3; module.exports = { LIMIT };",
    'engine/contract/index.js': "module.exports = require('./schema');",
    'engine/planning/plan.js': "const c = require('../contract'); module.exports = (ctx) => ctx.now() + c.LIMIT;",
    'engine/features/forms.js': "require('../planning/plan'); require('../contract/schema'); require('../../scripts/vendor/cds-maker-sdk.v2.core.cjs');",
    'engine/operations/apply.js': "require('../features/forms');",
    'engine/hosts/run.js': "require('../operations/apply');",
    'engine/tests/plan.test.js': "const fs = require('node:fs'); let n = 0; process.exitCode = Date.now() ? 0 : 1;",
  });
  assert.deepEqual(rulesOf(root), []);
});

test('each violation of the file rule is reported with its file, line and rule, and each folder require the fixture plants is the folder graph\'s', () => {
  const root = tree({
    'scripts/vendor/cds-maker-sdk.v2.core.cjs': '',
    'scripts/lib/helper.js': '',
    'engine/contract/a.js': [
      "const fs = require('node:fs');",
      "const path = require('path');",
      "const lodash = require('lodash');",
      "const helper = require('../../scripts/lib/helper');",
      "const plan = require('../planning/p');",
      "const sdk = require('../../scripts/vendor/cds-maker-sdk.v2.core.cjs');",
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

test('engine/support/ is a lowest layer: it requires only its own modules, and a building block may require it', () => {
  const root = tree({
    'engine/support/sha.js': "require('./bytes');",
    'engine/support/bytes.js': '',
    'engine/support/up.js': "require('../contract/c'); require('../codec/z'); require('../pages/p');",
    'engine/contract/c.js': '',
    'engine/codec/z.js': '',
    'engine/pages/p.js': "require('../support/sha');",
    'engine/ports/q.js': "require('../support/sha');",
  });
  assert.deepEqual(graphOf(root), ['forbidden engine/support/up.js:1', 'lateral engine/support/up.js:1', 'lateral engine/support/up.js:1']);
  assert.deepEqual(rulesOf(root), []);
});

test('the folders of the tiered layout pass the folder graph check going down, and fail it going up', () => {
  const root = tree({
    'engine/build/b.js': "require('../features/f'); require('../state/s'); require('../gates/g');",
    'engine/verify/v.js': "require('../transport/t');",
    'engine/read/r.js': "require('../context/c');",
    'engine/teardown/d.js': "require('../support/u');",
    'engine/data/x.js': "require('../contract/k');",
    'engine/features/f.js': '',
    'engine/state/s.js': "require('../transport/t');",
    'engine/gates/g.js': "require('../transport/t');",
    'engine/transport/t.js': "require('../context/c');",
    'engine/context/c.js': '',
    'engine/support/u.js': '',
    'engine/contract/k.js': '',
  });
  assert.deepEqual(graphOf(root), []);
  assert.deepEqual(rulesOf(root), []);
  const up = tree({ 'engine/transport/t.js': "require('../operations/o');", 'engine/operations/o.js': '' });
  assert.deepEqual(graphOf(up), ['upward engine/transport/t.js:1']);
  assert.deepEqual(rulesOf(up), []);
});

test('engine/ports/ is a leaf: it requires only its own modules and engine/support/', () => {
  const root = tree({
    'engine/ports/http.js': "require('./shape'); require('../support/bytes');",
    'engine/ports/shape.js': '',
    'engine/ports/up.js': "require('../contract/c'); require('../codec/z'); require('../pages/p'); require('..');",
    'engine/support/bytes.js': '',
    'engine/contract/c.js': '',
    'engine/codec/z.js': '',
    'engine/pages/p.js': "require('../support/bytes');",
    'engine/index.js': '',
  });
  // ports -> pages is outside its rule, ports -> contract and ports -> codec are lateral, and the engine root is above it.
  assert.deepEqual(graphOf(root), ['forbidden engine/ports/up.js:1', 'lateral engine/ports/up.js:1', 'lateral engine/ports/up.js:1', 'upward engine/ports/up.js:1']);
  assert.deepEqual(rulesOf(root), []);
});

test('the messages say what to do instead', () => {
  const root = tree({ 'engine/contract/a.js': "const os = require('os');\nlet x;" });
  const messages = checkEngineLayers(root).map((v) => v.message).join('\n');
  assert.match(messages, /port in its per-call context/);
  assert.match(messages, /use a const, or keep the state in the per-call context/);
});

test('contract, codec and ports may require support; support and the three stay apart otherwise, and only the folder graph says so', () => {
  const root = tree({
    'engine/support/sha.js': '',
    'engine/contract/c.js': "require('../support/sha');",
    'engine/codec/z.js': "require('../support/sha');",
    'engine/ports/p.js': "require('../support/sha');",
  });
  assert.deepEqual(graphOf(root), []);
  assert.deepEqual(rulesOf(root), []);
  const apart = tree({
    'engine/support/sha.js': '',
    'engine/contract/c.js': "require('../codec/z');",
    'engine/codec/z.js': "require('../ports/p');",
    'engine/ports/p.js': "require('../contract/c');",
  });
  assert.deepEqual(graphOf(apart), [
    'cycles engine/codec/z.js:1',
    'cycles engine/contract/c.js:1',
    'cycles engine/ports/p.js:1',
    'lateral engine/codec/z.js:1',
    'lateral engine/contract/c.js:1',
    'lateral engine/ports/p.js:1',
  ]);
  assert.deepEqual(rulesOf(apart), []);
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
