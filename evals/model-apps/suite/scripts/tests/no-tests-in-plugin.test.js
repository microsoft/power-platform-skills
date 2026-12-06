'use strict'; // @test area=architecture layer=unit kind=guard
// The plugin carries no tests. A marketplace install copies the whole plugins/model-apps folder onto every maker's machine,
// so the suite — its tests, helpers, fixtures, goldens and runner — lives beside it in evals/model-apps/suite and reaches it
// through the root package.json's `#model-apps/*` import alias. These checks keep it that way:
//   - no tracked file under plugins/model-apps is a test, a test folder's file or the runner;
//   - no module of the plugin requires through the alias or into evals/: an installed plugin has neither the repository's
//     package.json nor the evals folder, so such a require would work in the repository and fail on every maker's machine;
//   - the root package.json holds the alias and nothing else, so the repository root does not become a package by accident;
//   - the evaluation job's test globs do not reach into the suite, which runs in its own job (the suite is ~20,000 tests);
//   - the roots helper never climbs past a repository boundary into an enclosing checkout.
// `git ls-files`, not a directory walk: other tests create transient folders while the suite runs, and only tracked files are
// what an install copies.
const { REPO_ROOT, findRepoRoot } = require('./helpers/plugin-root.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PLUGIN = 'plugins/model-apps';
// A folder named as a test folder anywhere in the plugin (the suite's own folder names among them: architecture-baselines,
// port-conformance), a test file by its suffix, or the runner under any of Node's module extensions.
const TEST_DIR = 'tests?|fixtures?|goldens?|__tests__|__fixtures__|__mocks__|__snapshots__|snapshots|testdata|test-fixtures|test-helpers'
  + '|architecture-baselines|port-conformance';
const TEST_PATH = new RegExp(`(?:^|/)(?:${TEST_DIR})/|\\.(?:test|spec)\\.[cm]?[jt]sx?$|(?:^|/)run-tests\\.[cm]?js$`, 'i');
// A module specifier that leaves an installed plugin: the alias, or a path into evals/. Matched across the whole file, so a call
// split over lines is caught too, in require(), require.resolve(), import(), a static `import … from` / `export … from` and a
// side-effect `import '…'`, e.g.
//   require('#model-apps/engine/x.js')      require.resolve(<newline> "../../../evals/model-apps/suite/x.js")
//   import('#model-apps/x.js')              import {<newline> y,<newline> } from '../evals/z.js'      import '#model-apps/x.js';
const LEAVING = /(?:\brequire(?:\.resolve)?\s*\(\s*|\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)(['"`])(?:#model-apps\/|[^'"`\n]*?(?<![\w.-])evals\/)/g;

function tracked(t) {
  try {
    return execFileSync('git', ['ls-files', '-z', '--', PLUGIN], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch {
    t.skip('not a git checkout: there is nothing to enumerate');
    return null;
  }
}

// Each specifier that leaves, as '<line>: <that line>', the line being the one the specifier starts on.
function leavingLines(text) {
  const lines = text.split(/\r?\n/);
  return [...text.matchAll(LEAVING)].map((m) => {
    const at = text.slice(0, m.index + m[0].length).split('\n').length;
    return `${at}: ${lines[at - 1].trim()}`;
  });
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
  for (const planted of ['scripts/tests/a.test.js', 'engine/tests/helpers/h.js', 'scripts/run-tests.js', 'engine/x.test.cjs', 'scripts/fixtures/a.json',
    'docs/golden/g.json', 'docs/goldens/g.json', 'scripts/architecture-baselines/b.json', 'engine/port-conformance/c.js', 'engine/__fixtures__/f.json',
    'engine/__mocks__/m.js', 'engine/__snapshots__/s.snap', 'scripts/snapshots/s.json', 'scripts/testdata/d.json', 'scripts/test-fixtures/f.json',
    'scripts/test-helpers/h.js', 'scripts/run-tests.cjs', 'scripts/run-tests.mjs']) {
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
    "import '#model-apps/side-effect.js';",
    "import '../../../evals/model-apps/suite/setup.js';",
  ];
  assert.equal(leavingLines(planted.join('\n')).length, planted.length);
  // Split over lines: each is reported on the line its specifier starts on.
  const split = ['const x = require(', "  '#model-apps/engine/x.js');", 'import {', '  y,', "} from '../evals/z.js';", 'const r = require.resolve(', '  "../evals/r.js",', ');'];
  assert.deepEqual(leavingLines(split.join('\r\n')), ["2: '#model-apps/engine/x.js');", "5: } from '../evals/z.js';", '7: "../evals/r.js",']);
  const kept = [
    "const x = require('../../engine/contract/odata.js');",
    '// the suite lives in evals/model-apps/suite',
    "const s = 'evals/model-apps/suite';",
  ];
  assert.deepEqual(leavingLines(kept.join('\r\n')), []);
});

// A workflow glob as the shell expands it: '*' within one folder, '**' across folders.
const globRe = (glob) => new RegExp(`^${glob.split(/(\*\*\/?|\*)/).map((part) => {
  if (part.startsWith('**')) return '(?:.*/)?';
  return part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}).join('')}$`);

test('the evaluation job\'s test globs reach no file of the suite, and do reach the evaluations\' own tests', (t) => {
  const files = execFileSync('git', ['ls-files', '-z', '--', 'evals/model-apps'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  if (!files.length) return t.skip('not a git checkout');
  const workflow = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'model-apps-script-tests.yml'), 'utf8').split(/\r?\n/);
  const start = workflow.findIndex((line) => /^\s*test-model-apps-evals:\s*$/.test(line));
  assert.ok(start >= 0, 'the workflow has a test-model-apps-evals job');
  const indent = workflow[start].search(/\S/);
  const end = workflow.findIndex((line, i) => i > start && line.trim() && line.search(/\S/) <= indent);
  const job = workflow.slice(start, end < 0 ? undefined : end).filter((line) => !line.trim().startsWith('#'));
  const globs = job.flatMap((line) => line.match(/evals\/model-apps\/[^\s'"]*\*[^\s'"]*/g) || []);
  assert.ok(globs.length >= 3, `the job's test globs were not found (${globs.length})`);
  const suite = files.filter((file) => file.startsWith('evals/model-apps/suite/'));
  assert.ok(suite.length > 1000, `${suite.length} suite files listed`);
  assert.deepEqual(globs.flatMap((glob) => suite.filter((file) => globRe(glob).test(file)).slice(0, 3).map((file) => `${glob} -> ${file}`)), [],
    'the suite runs in its own job: keep the evaluation job\'s globs out of evals/model-apps/suite');
  assert.ok(files.some((file) => globs.some((glob) => globRe(glob).test(file))), 'the globs match none of the evaluations\' tests');
  // The check bites: a recursive glob would take the suite in.
  assert.ok(suite.some((file) => globRe('evals/model-apps/**/*.test.js').test(file)));
});

test('the roots helper stops at a repository boundary instead of climbing into an enclosing checkout', () => {
  const outer = makeTempDir('roots-boundary-');
  // An enclosing checkout that holds the plugin, and inside it a second repository (its own .git) whose suite has no plugin.
  fs.mkdirSync(path.join(outer, 'plugins', 'model-apps', '.plugin'), { recursive: true });
  fs.writeFileSync(path.join(outer, 'plugins', 'model-apps', '.plugin', 'plugin.json'), '{}');
  const inner = path.join(outer, 'scratch', 'repo');
  const suite = path.join(inner, 'evals', 'model-apps', 'suite');
  fs.mkdirSync(suite, { recursive: true });
  fs.writeFileSync(path.join(inner, '.git'), 'gitdir: elsewhere\n');
  assert.throws(() => findRepoRoot(suite), /holds no plugins\/model-apps\/\.plugin\/plugin\.json/, 'a worktree\'s .git file is a boundary');
  fs.rmSync(path.join(inner, '.git'));
  assert.equal(findRepoRoot(suite), outer, 'with no boundary between them, the walk finds the enclosing plugin');
  fs.mkdirSync(path.join(inner, '.git'));
  assert.throws(() => findRepoRoot(suite), /holds no plugins/, 'a .git folder is a boundary too');
});

test('the root package.json holds the suite\'s #model-apps alias and nothing else', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(manifest, { private: true, imports: { '#model-apps/*': './plugins/model-apps/*' } });
});
