'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The ambient-store probe (helpers/reach-store-probe.js) in checkouts whose path a stack TEXT cannot be split on: a folder with
// spaces, and one with parentheses, as Windows makes them ("New folder (2)", "C:\Users\First Last\..."). A copy of the probe is put
// under such a folder next to a minimal scripts/lib store module, and must count that module's store exactly as it counts the
// plugin's own; a store declared by any other file must not be counted.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { REPO_ROOT } = require('../helpers/plugin-root.js');

const PROBE = path.join(SORTED_TESTS_DIR, 'helpers', 'reach-store-probe.js');

// A store module the probe names `configuration` (host/configuration-transport.js), reduced to one run and one read.
const STORE_MODULE = `'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const scope = new AsyncLocalStorage();
module.exports = { within: (fn) => scope.run('in', fn), current: () => scope.getStore() };
`;
// The same calls from a lib file that is not one of the seven store modules.
const OTHER_MODULE = STORE_MODULE;
// The gates' facet readers the probe wraps to count a scoped run (engine/context/run-scope-gates.js gateFacet, requestFacet), reduced to
// an unscoped answer: this checkout's store module reads no facet.
const GATES_MODULE = `'use strict';
module.exports = { gateFacet: () => ({ scoped: false }), requestFacet: () => ({ scoped: false }) };
`;

for (const folder of ['path with spaces', 'copy (2)', 'a (b) c']) {
  test(`the probe counts a lib store under a checkout folder named "${folder}"`, () => {
    // The checkout is laid out as the repository is: the plugin, and the probe where the suite's helpers sit (helpers/plugin-root.js,
    // which finds the plugin by its .plugin/plugin.json), so the probe's relative requires out of the suite land on this plugin.
    const repo = path.join(makeTempDir('reach-probe-'), folder);
    const root = path.join(repo, 'plugins', 'model-apps', 'scripts');
    const helpers = path.join(repo, path.relative(REPO_ROOT, path.dirname(PROBE)));
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(root, '..', '.plugin'), { recursive: true });
    fs.writeFileSync(path.join(root, '..', '.plugin', 'plugin.json'), '{}');
    fs.mkdirSync(helpers, { recursive: true });
    fs.copyFileSync(PROBE, path.join(helpers, 'reach-store-probe.js'));
    fs.copyFileSync(path.join(SORTED_TESTS_DIR, 'helpers', 'plugin-root.js'), path.join(helpers, 'plugin-root.js'));
    fs.writeFileSync(path.join(root, 'lib', 'configuration-transport.js'), STORE_MODULE);
    fs.writeFileSync(path.join(root, 'lib', 'not-a-store.js'), OTHER_MODULE);
    fs.mkdirSync(path.join(root, '..', 'engine', 'context'), { recursive: true });
    fs.writeFileSync(path.join(root, '..', 'engine', 'context', 'run-scope-gates.js'), GATES_MODULE);

    const { installStoreProbe, touched } = require(path.join(helpers, 'reach-store-probe.js'));
    const probe = installStoreProbe();
    try {
      const store = require(path.join(root, 'lib', 'configuration-transport.js'));
      const other = require(path.join(root, 'lib', 'not-a-store.js'));
      const before = probe.snapshot();
      assert.equal(store.current(), undefined);
      assert.equal(store.within(() => store.current()), 'in');
      assert.equal(other.within(() => other.current()), 'in');
      const after = probe.snapshot();
      assert.deepEqual(after.configuration, { entered: before.configuration.entered + 1, readValue: before.configuration.readValue + 1, readEmpty: before.configuration.readEmpty + 1, carried: before.configuration.carried });
      // Only the store module's instance was counted.
      const delta = Object.fromEntries(Object.keys(after).map((name) => [name, {
        entered: after[name].entered - before[name].entered,
        readValue: after[name].readValue - before[name].readValue,
        readEmpty: after[name].readEmpty - before[name].readEmpty,
      }]));
      assert.deepEqual(touched(delta), ['configuration 1/1/1']);
    } finally {
      probe.restore();
    }
  });
}
