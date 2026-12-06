'use strict'; // @test area=architecture layer=unit kind=guard
// The plugin carries no tests. A marketplace install copies the whole plugins/model-apps folder onto every maker's machine,
// so the suite — its tests, helpers, fixtures, goldens and runner — lives beside it in evals/model-apps/suite and reaches it
// through the root package.json's `#model-apps/*` import alias. These checks keep it that way:
//   - no tracked file under plugins/model-apps is a test, a test folder's file or the runner;
//   - no module of the plugin requires through the alias or into evals/: an installed plugin has neither the repository's
//     package.json nor the evals folder, so such a require would work in the repository and fail on every maker's machine;
//   - the root package.json holds the alias and nothing else, so the repository root does not become a package by accident.
// `git ls-files`, not a directory walk: other tests create transient folders while the suite runs, and only tracked files are
// what an install copies.
const { REPO_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PLUGIN = 'plugins/model-apps';
// A folder named as a test folder anywhere in the plugin, a test file by its suffix, or the runner.
const TEST_PATH = /(?:^|\/)(?:tests?|fixtures?|golden|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)run-tests\.js$/i;
// A module specifier that leaves an installed plugin: the alias, or a path into evals/. Matched in require(), require.resolve(),
// import() and a static `import … from` / `export … from`, e.g.
//   require('#model-apps/engine/x.js')      require.resolve("../../../evals/model-apps/suite/x.js")
//   import('#model-apps/x.js')              import { y } from '../evals/z.js'
const LEAVING = /(?:\brequire(?:\.resolve)?\s*\(\s*|\bimport\s*\(\s*|\bfrom\s+)(['"`])(?:#model-apps\/|[^'"`\n]*?(?<![\w.-])evals\/)/;

function tracked(t) {
  try {
    return execFileSync('git', ['ls-files', '-z', '--', PLUGIN], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch {
    t.skip('not a git checkout: there is nothing to enumerate');
    return null;
  }
}

function leavingLines(text) {
  return text.split(/\r?\n/).flatMap((line, i) => (LEAVING.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
}

test('no test, test helper, fixture, golden or runner is tracked under plugins/model-apps', (t) => {
  const files = tracked(t);
  if (!files) return;
  assert.ok(files.length > 100, `git listed ${files.length} files under ${PLUGIN}; the scan is not looking at the plugin`);
  assert.deepEqual(files.filter((file) => TEST_PATH.test(file.slice(PLUGIN.length + 1))), [],
    'the plugin ships to every maker: put tests, their helpers, fixtures and goldens in evals/model-apps/suite (the same path inside it)');
});

test('no module of the plugin requires through the #model-apps alias or into evals/', (t) => {
  const files = tracked(t);
  if (!files) return;
  const modules = files.filter((file) => /\.[cm]?js$/.test(file));
  assert.ok(modules.length > 100, `${modules.length} modules under ${PLUGIN}`);
  const found = modules.flatMap((file) => leavingLines(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')).map((hit) => `${file}:${hit}`));
  assert.deepEqual(found, [], 'an installed plugin has neither the repository\'s package.json nor evals/: require the module by its relative path');
});

test('the scans bite: each planted path and specifier is caught, and the plugin\'s own forms are not', () => {
  for (const planted of ['scripts/tests/a.test.js', 'engine/tests/helpers/h.js', 'scripts/run-tests.js', 'engine/x.test.cjs', 'scripts/fixtures/a.json', 'docs/golden/g.json']) {
    assert.ok(TEST_PATH.test(planted), planted);
  }
  for (const kept of ['engine/contract/attestation.js', 'scripts/host/node/testing-ports.js', 'docs/architecture/guardrails.md']) {
    assert.ok(!TEST_PATH.test(kept), kept);
  }
  const planted = [
    "const x = require('#model-apps/engine/x.js');",
    'const p = require.resolve("../../../evals/model-apps/suite/x.js");',
    "const m = await import('#model-apps/x.js');",
    "import { y } from '../evals/z.js';",
    'const z = require(`evals/model-apps/x.js`);',
  ];
  assert.equal(leavingLines(planted.join('\n')).length, planted.length);
  const kept = [
    "const x = require('../../engine/contract/odata.js');",
    '// the suite lives in evals/model-apps/suite',
    "const s = 'evals/model-apps/suite';",
  ];
  assert.deepEqual(leavingLines(kept.join('\r\n')), []);
});

test('the root package.json holds the suite\'s #model-apps alias and nothing else', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(manifest, { private: true, imports: { '#model-apps/*': './plugins/model-apps/*' } });
});
