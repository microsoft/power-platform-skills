'use strict';
// Where the model-apps test suite and the plugin it tests live, so no test has to know how far apart they are.
//
// A marketplace install copies the whole plugins/model-apps folder to every maker, so the suite (tests, helpers, fixtures and
// scripts/run-tests.js) is kept outside it, under evals/model-apps/suite, laid out as a mirror of the plugin (the engine's
// recorded evidence is beside it, in evals/model-apps/engine/recordings):
//   evals/model-apps/suite/scripts/tests/<x>   tested   plugins/model-apps/scripts/<...>
//   evals/model-apps/suite/engine/tests/<x>    tested   plugins/model-apps/engine/<...>
// A test reaches the product through PLUGIN_ROOT (paths) or the '#model-apps/*' alias in the repository's package.json (modules),
// and reaches another test file relatively, as before.
//
// TESTS_ROOT  the folder holding scripts/tests and engine/tests (the runner's working folder; test names are relative to it)
// REPO_ROOT   the repository root: the nearest folder above TESTS_ROOT that holds plugins/model-apps/.plugin/plugin.json, never
//             past a repository boundary (a folder holding .git, as a directory or as a worktree's file)
// PLUGIN_ROOT plugins/model-apps under REPO_ROOT
// Walking up instead of counting '..' keeps this file right wherever the suite folder sits (it also served the tests while they
// were still inside the plugin folder, where TESTS_ROOT and PLUGIN_ROOT were the same folder).
const fs = require('node:fs');
const path = require('node:path');

const TESTS_ROOT = path.resolve(__dirname, '..', '..', '..');

// A suite copied into another checkout (a sparse one, or a scratch tree a test builds inside this one) must fail here, not climb
// out of its own repository into an enclosing one and test that one's product: the walk stops at the first .git it meets.
function findRepoRoot(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'plugins', 'model-apps', '.plugin', 'plugin.json'))) return dir;
    if (fs.existsSync(path.join(dir, '.git'))) {
      throw new Error(`the repository at ${dir} (above ${start}) holds no plugins/model-apps/.plugin/plugin.json`);
    }
    if (path.dirname(dir) === dir) throw new Error(`no folder above ${start} holds plugins/model-apps/.plugin/plugin.json`);
  }
}

const REPO_ROOT = findRepoRoot(TESTS_ROOT);
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugins', 'model-apps');

// A plugin-relative name ('scripts/tests/x.test.js', 'engine/contract/spec-shape.js') as the suite and its ledgers write it:
// the test folders and the runner are under TESTS_ROOT, everything else is the product.
const TEST_DIRS = ['scripts/tests', 'engine/tests'];
const isTestPath = (rel) => rel === 'scripts/run-tests.js' || TEST_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));
const resolveNamed = (rel) => path.join(isTestPath(rel) ? TESTS_ROOT : PLUGIN_ROOT, ...rel.split('/'));

// The file a require specifier in `fromFile` names, for the loaders that evaluate a test helper in a realm of their own and so
// never go through Node's resolution (engine/tests/helpers/hosted-realm.js, bare-vm.js): '#model-apps/engine/x.js' (the alias in
// the repository's package.json) is the product's file, any other specifier is relative to `fromFile`.
const ALIAS = '#model-apps/';
const specifierPath = (fromFile, spec) => (spec.startsWith(ALIAS)
  ? path.join(PLUGIN_ROOT, ...spec.slice(ALIAS.length).split('/'))
  : path.resolve(path.dirname(fromFile), spec));

module.exports = { TESTS_ROOT, REPO_ROOT, PLUGIN_ROOT, TEST_DIRS, isTestPath, resolveNamed, specifierPath, findRepoRoot };
