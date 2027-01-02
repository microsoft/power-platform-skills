'use strict'; // @test area=architecture layer=unit kind=guard
// The plugin carries no tests. A marketplace install copies the whole plugins/model-apps folder onto every maker's machine,
// so the suite — its tests, helpers, fixtures, goldens and runner — lives beside it in evals/model-apps/suite and reaches it
// with plain relative requires (`require('../../../../../plugins/model-apps/engine/x.js')` from scripts/tests/). These checks keep
// it that way:
//   - no tracked file under plugins/model-apps is a test, a test folder's file or the runner;
//   - no module of the plugin requires into evals/: an installed plugin has no evals folder, so such a require would work in the
//     repository and fail on every maker's machine;
//   - no module of the plugin loads a path that climbs out of the plugin folder, even one that comes back in through the checkout
//     (`../../../plugins/model-apps/engine/index.js` from scripts/), or names an absolute path or a file: URL: it resolves in the
//     repository and fails in an installed copy;
//   - there is no package.json at the repository root. One there would make the whole checkout a package: npm would take the root
//     as the project for every folder without a manifest of its own, Node would read it for the module type of every other plugin's
//     scripts, and an `imports` alias in it would be visible to every plugin. The suite needs none of that;
//   - no code, configuration or contributor document names the import alias the suite once used instead of relative paths, so nothing
//     comes to depend on it again (recorded evidence, which is never rewritten, is not looked at);
//   - the evaluation job's node commands (their globs brace-expanded) do not reach into the suite, which runs in its own job (the
//     suite is ~20,000 tests);
//   - the roots helper never climbs past a repository boundary into an enclosing checkout.
// `git ls-files`, not a directory walk: other tests create transient folders while the suite runs, and only tracked files are
// what an install copies.
const { REPO_ROOT, findRepoRoot } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { moduleSpecifiers } = require('../helpers/architecture.js');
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
// A module specifier that leaves an installed plugin: a path into evals/. The file is read as code, through the suite's JavaScript
// tokenizer (helpers/architecture.js), not as lines of text: a comment that quotes an import is not a load, and a load is one with
// or without whitespace and line breaks between its parts. Every literal form is read — require(), module.require(),
// require.resolve(), import(), a static `import … from` / `export … from` and a side-effect import — e.g.
//   require('../../evals/x.js')      require.resolve(<newline> "../../../evals/model-apps/suite/x.js")
//   import('../evals/x.js')          import {<newline> y,<newline> } from '../evals/z.js'      import'../evals/x.js';
const leaves = (spec) => /(?:^|[^\w.-])evals\//.test(spec);
// The import alias the suite reached the product through while the repository root held a package.json, in its subpath form
// (`<alias>/engine/index.js`). With the slash, a Markdown heading anchor, a CSS id or a link fragment of the same name is not a
// mention. Built from parts so that this file, which must spell it to look for it, is not itself a mention.
const OLD_ALIAS = ['#', 'model-apps', '/'].join('');
// Where a mention of the alias would matter: code and configuration anywhere in the repository (a specifier fails with no
// package.json to define it), and the documents a contributor to this plugin or the repository reads. Not looked at: other plugins'
// prose; a changelog, which may record that the alias was removed; and recorded evidence (the engine's recordings, the suite's
// goldens, routing transcripts), which is kept as it was captured and never rewritten, so it must not be able to fail this check.
const ALIAS_SCOPE = ['*.js', '*.cjs', '*.mjs', '*.ts', '*.cts', '*.mts', '*.tsx', '*.json', '*.yml', '*.yaml', 'plugins/model-apps', 'evals/model-apps',
  'AGENTS.md', 'CONTRIBUTING.md', 'docs/development.md', '.npmrc', ':(exclude,glob)**/CHANGELOG.md', ':(exclude,glob)**/recordings/**',
  ':(exclude,glob)**/golden/**', ':(exclude,glob)**/goldens/**', ':(exclude,glob)**/transcripts/**'];

function tracked(t, dir = PLUGIN) {
  try {
    return execFileSync('git', ['ls-files', '-z', '--', dir], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch {
    t.skip('not a git checkout: there is nothing to enumerate');
    return null;
  }
}

// Each load that leaves, as '<line>: <that line>', the line being the one its require / import / from keyword is on.
function leavingLines(text) {
  // Only a file that spells evals/ can load from it with a literal, so the rest (the vendored bundles) are not tokenized.
  if (!text.includes('evals/')) return [];
  const lines = text.split(/\r?\n/);
  return moduleSpecifiers(text).filter(({ spec }) => leaves(spec)).map(({ line }) => `${line}: ${lines[line - 1].trim()}`);
}

test('no test, test helper, fixture, golden or runner is tracked under plugins/model-apps', (t) => {
  const files = tracked(t);
  if (!files) return;
  assert.ok(files.length > 100, `git listed ${files.length} files under ${PLUGIN}; the scan is not looking at the plugin`);
  assert.deepEqual(files.filter((file) => TEST_PATH.test(file.slice(PLUGIN.length + 1))), [],
    'the plugin ships to every maker: put tests, their helpers, fixtures and goldens in evals/model-apps/suite (the same path inside it)');
});

// Where a module specifier leads once the plugin folder is copied somewhere on its own, as an install does: it is resolved against a
// stand-in root that shares no folder name with the checkout (an install may name the plugin's folder anything, so climbing out and
// back in by the folder's own name is a load from outside too). A specifier that climbs out of the plugin and back in through the checkout
// (`../../../plugins/model-apps/engine/index.js` from scripts/x.js) lands outside the stand-in; one that stays inside
// (`../engine/index.js`) lands in it. An absolute specifier names a place on this machine, so it leaves too, and so does a file: URL
// (`import('file:///C:/repo/plugins/model-apps/engine/index.js')`): every file: URL is absolute (WHATWG URL parsing reads
// `file:../x` as `file:///x`). A backslash is read as a separator, as Windows reads it. Other bare names (`node:fs`, a package) are
// not paths into the checkout and are left out.
const INSTALLED = '/elsewhere/a-copy-of-the-plugin';
function leavesInstall(rel, spec) {
  const posix = spec.replace(/\\/g, '/');
  if (/^file:/i.test(spec) || path.win32.isAbsolute(spec) || posix.startsWith('/')) return true;
  if (posix !== '.' && posix !== '..' && !posix.startsWith('./') && !posix.startsWith('../')) return false;
  const at = path.posix.resolve(INSTALLED, path.posix.dirname(rel), posix);
  return at !== INSTALLED && !at.startsWith(`${INSTALLED}/`);
}

// Each load of the module at `rel` (relative to the plugin folder) that leaves an installed copy, as '<line>: <that line>'.
function climbingLines(text, rel) {
  const lines = text.split(/\r?\n/);
  return moduleSpecifiers(text).filter(({ spec }) => leavesInstall(rel, spec)).map(({ line }) => `${line}: ${lines[line - 1].trim()}`);
}

test('no module of the plugin requires into evals/', (t) => {
  const files = tracked(t);
  if (!files) return;
  const modules = files.filter((file) => /\.[cm]?js$/.test(file));
  assert.ok(modules.length > 100, `${modules.length} modules under ${PLUGIN}`);
  const found = modules.flatMap((file) => leavingLines(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')).map((hit) => `${file}:${hit}`));
  assert.deepEqual(found, [], 'an installed plugin has no evals/: keep what the plugin runs inside plugins/model-apps');
});

test('no module of the plugin loads a path that climbs out of the plugin folder', (t) => {
  const files = tracked(t);
  if (!files) return;
  const modules = files.filter((file) => /\.[cm]?js$/.test(file));
  assert.ok(modules.length > 100, `${modules.length} modules under ${PLUGIN}`);
  const found = modules.flatMap((file) => {
    const rel = file.slice(PLUGIN.length + 1);
    return climbingLines(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'), rel).map((hit) => `${file}:${hit}`);
  });
  assert.deepEqual(found, [], 'an installed copy of the plugin has nothing around it: name another module of the plugin from where the loading one stands (../engine/index.js from scripts/)');
});

test('the climbing scan bites: a load that leaves an installed copy is caught, one that stays inside it is not', () => {
  const at = (rel, specs) => climbingLines(specs.join('\n'), rel).map((hit) => Number(hit.split(':')[0]));
  assert.deepEqual(at('scripts/entry.js', [
    "const a = require('../../../plugins/model-apps/engine/index.js');",
    "const b = require('../engine/index.js');",
    "const c = import('..\\\\..\\\\..\\\\plugins\\\\model-apps\\\\engine\\\\index.js');",
    "const d = require('/opt/model-apps/engine/index.js');",
    "const e = require('C:/plugins/model-apps/engine/index.js');",
    "const f = require('node:fs');",
    "const g = require('ajv');",
    "const h = require('./host/x.js');",
    "const i = require.resolve('../../evals/model-apps/suite/x.js');",
    "import { j } from '../engine/contract/odata.js';",
    "export { k } from '../../model-apps/engine/index.js';",
  ]), [1, 3, 4, 5, 9, 11]);
  assert.deepEqual(at('engine/contract/a.js', [
    "const a = require('../../scripts/lib/x.js');",
    "const b = require('../../../model-apps/engine/index.js');",
    "const c = require('./b.js');",
    "const d = require('../..');",
    "const e = require('../../..');",
  ]), [2, 5]);
  assert.deepEqual(at('index.js', ["const a = require('.');", "const b = require('..');", "const c = require('./engine');"]), [2]);
  // A file: URL is absolute however it is spelled; a name that only contains file, a node: built-in and a URL quoted in a string are not.
  assert.deepEqual(at('scripts/entry.js', [
    "const a = import('file:///C:/repo/plugins/model-apps/engine/index.js');",
    "import { b } from 'FILE:///opt/model-apps/engine/index.js';",
    "const c = import('file:../engine/index.js');",
    "const d = import('./file-urls.js');",
    "const e = import('node:url');",
    "const f = 'file:///C:/repo/plugins/model-apps/engine/index.js';",
  ]), [1, 2, 3]);
  // A comment or a string that only quotes such a path is not a load.
  assert.deepEqual(at('scripts/entry.js', [
    "// require('../../../plugins/model-apps/engine/index.js') is what the plugin must not write",
    "const doc = \"require('../../../plugins/model-apps/engine/index.js')\";",
  ]), []);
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
    "const x = require('../../../evals/model-apps/engine/x.js');",
    'const p = require.resolve("../../../evals/model-apps/suite/x.js");',
    "const m = await import('../evals/x.js');",
    "import { y } from '../evals/z.js';",
    'const z = require(`evals/model-apps/x.js`);',
    "import '../evals/side-effect.js';",
    "import '../../../evals/model-apps/suite/setup.js';",
    "import'../../evals/model-apps/index.js';",
    "const e = require('../../evals/model-apps/index.js')",
    "export{a}from'../evals/a.js';",
    "const q = module.require('../evals/q.js');",
  ];
  assert.deepEqual(leavingLines(planted.join('\n')).map((hit) => Number(hit.split(':')[0])), planted.map((_, i) => i + 1));
  // Split over lines: each is reported on the line its keyword is on.
  const split = ['const x = require(', "  '../../evals/x.js');", 'import {', '  y,', "} from '../evals/z.js';", 'const r = require.resolve(', '  "../evals/r.js",', ');'];
  assert.deepEqual(leavingLines(split.join('\r\n')), ['1: const x = require(', "5: } from '../evals/z.js';", '6: const r = require.resolve(']);
  const kept = [
    "const x = require('../../engine/contract/odata.js');",
    '// the suite lives in evals/model-apps/suite',
    "const s = 'evals/model-apps/suite';",
    "// require('../../evals/x.js') is what a plugin module must not write",
    "/* import '../evals/x.js'; */",
    '/**',
    " * e.g. `import { y } from '../evals/z.js'`",
    ' */',
    "const doc = \"require('../evals/x.js')\";",
    "const prevalsed = require('./prevals/x.js');",
  ];
  assert.deepEqual(leavingLines(kept.join('\r\n')), []);
});

// A workflow glob as the shell expands it: '*' within one folder, '**' across folders (as a quoted pattern node --test expands itself).
const globRe = (glob) => new RegExp(`^${glob.split(/(\*\*\/?|\*)/).map((part) => {
  if (part.startsWith('**')) return '(?:.*/)?';
  return part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}).join('')}$`);

// A pattern's brace expansion, as bash does it: `a/{b,c/d}/*.js` -> `a/b/*.js`, `a/c/d/*.js`, nested braces too. A brace this does
// not expand the way the shell would (a range `{1..3}`, a single word `{x}`, one left open) is refused, as is any other glob
// character ('?', '[…]', an extglob, a variable): a check that guessed at a pattern could pass one that reaches the suite.
function expandPattern(pattern) {
  const open = pattern.indexOf('{');
  if (open < 0) {
    if (!/^[\w./*-]+$/.test(pattern)) throw new Error(`a pattern this check does not understand: ${pattern}`);
    return [pattern];
  }
  const parts = [];
  let depth = 0;
  let from = open + 1;
  let close = -1;
  for (let i = open + 1; i < pattern.length && close < 0; i++) {
    if (pattern[i] === '{') depth++;
    else if (pattern[i] === '}' && depth > 0) depth--;
    else if (pattern[i] === '}') { parts.push(pattern.slice(from, i)); close = i; } else if (pattern[i] === ',' && depth === 0) { parts.push(pattern.slice(from, i)); from = i + 1; }
  }
  if (close < 0 || parts.length < 2) throw new Error(`a pattern this check does not understand: ${pattern}`);
  return parts.flatMap((part) => expandPattern(pattern.slice(0, open) + part + pattern.slice(close + 1)));
}

// The `node` commands a job runs, each as { test, operands }: every `run:` value of the job (inline, or a `|` / `>` block), its lines
// joined where one ends in '\', split at `&&`, `||`, ';' and '|', with the operands unquoted and the options left out, e.g.
//   run: node --test evals/model-apps/tests/*.test.js evals/model-apps/engine/tests/*.test.js
//   run: |
//       node evals/model-apps/genpage/run-layer-1.js
function jobNodeCommands(workflowText, jobName) {
  const lines = workflowText.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `${jobName}:`);
  if (start < 0) throw new Error(`the workflow has no ${jobName} job`);
  const indent = lines[start].search(/\S/);
  const end = lines.findIndex((line, i) => i > start && line.trim() && !line.trim().startsWith('#') && line.search(/\S/) <= indent);
  const job = lines.slice(start + 1, end < 0 ? undefined : end);
  const scripts = [];
  for (let i = 0; i < job.length; i++) {
    const m = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(job[i]);
    if (!m) continue;
    if (!/^[|>][-+]?$/.test(m[2])) { scripts.push(m[2]); continue; }
    const block = [];
    for (let k = i + 1; k < job.length && (!job[k].trim() || job[k].search(/\S/) > m[1].length); k++) block.push(job[k]);
    scripts.push(block.join('\n'));
  }
  const commands = [];
  for (const script of scripts) {
    for (const segment of script.replace(/\\\r?\n/g, ' ').split(/\n|&&|\|\||;|\|/)) {
      const words = segment.trim().split(/\s+/).filter(Boolean);
      if (words[0] !== 'node') continue;
      commands.push({ test: words.includes('--test'), operands: words.slice(1).filter((w) => !w.startsWith('-')).map((w) => w.replace(/^(['"])(.*)\1$/, '$2')) });
    }
  }
  return commands;
}

// Each operand of the job's node commands (brace-expanded) that reaches a file of the suite, as '<operand> -> <file>'.
function suiteReach(commands, files) {
  const suite = files.filter((file) => file.startsWith('evals/model-apps/suite/'));
  return commands.flatMap((c) => c.operands).flatMap((operand) => expandPattern(operand)
    .flatMap((glob) => suite.filter((file) => globRe(glob).test(file)).slice(0, 3).map((file) => `${operand} -> ${file}`)));
}

test('the evaluation job\'s test globs reach no file of the suite, and do reach the evaluations\' own tests', (t) => {
  const files = tracked(t, 'evals/model-apps');
  if (!files) return;
  const commands = jobNodeCommands(fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'model-apps-script-tests.yml'), 'utf8'), 'test-model-apps-evals');
  const globs = commands.filter((c) => c.test).flatMap((c) => c.operands);
  assert.ok(globs.length >= 3, `the job's test globs were not found (${globs.length})`);
  assert.ok(files.filter((file) => file.startsWith('evals/model-apps/suite/')).length > 1000, 'the suite\'s files are listed');
  assert.deepEqual(suiteReach(commands, files), [], 'the suite runs in its own job: keep the evaluation job\'s commands out of evals/model-apps/suite');
  assert.ok(files.some((file) => globs.flatMap(expandPattern).some((glob) => globRe(glob).test(file))), 'the globs match none of the evaluations\' tests');
});

test('the workflow check expands braces, follows continued lines, and refuses a pattern it does not understand', () => {
  const files = ['evals/model-apps/tests/a.test.js', 'evals/model-apps/suite/scripts/tests/b.test.js', 'evals/model-apps/suite/engine/tests/c.test.js',
    'evals/model-apps/suite/scripts/run-tests.js'];
  const job = (run) => `jobs:\n    other:\n        steps:\n            - run: node --test evals/model-apps/suite/**/*.test.js\n    test-model-apps-evals:\n        name: x (node \${{ matrix.node }})\n        steps:\n            - name: t\n              run: ${run}\n    after:\n        steps: []\n`;
  const reach = (run) => suiteReach(jobNodeCommands(job(run), 'test-model-apps-evals'), files);
  assert.deepEqual(reach('node --test evals/model-apps/tests/*.test.js'), [], 'another job\'s command is not this job\'s');
  assert.deepEqual(reach('node --test evals/model-apps/{suite/scripts/tests,tests}/*.test.js'),
    ['evals/model-apps/{suite/scripts/tests,tests}/*.test.js -> evals/model-apps/suite/scripts/tests/b.test.js']);
  assert.deepEqual(reach('node --test "evals/model-apps/**/*.test.js"').length, 2, 'a recursive glob takes the suite in');
  assert.deepEqual(reach('|\n                  node evals/model-apps/genpage/run.js\n                  node --test evals/model-apps/tests/*.test.js \\\n                    evals/model-apps/suite/engine/tests/*.test.js'),
    ['evals/model-apps/suite/engine/tests/*.test.js -> evals/model-apps/suite/engine/tests/c.test.js']);
  assert.deepEqual(reach('cd x && node evals/model-apps/suite/scripts/run-tests.js; true'),
    ['evals/model-apps/suite/scripts/run-tests.js -> evals/model-apps/suite/scripts/run-tests.js'], 'any node command of the job, not only a test run');
  for (const unknown of ['evals/model-apps/[st]*/b.test.js', 'evals/model-apps/s?ite/**/*.test.js', 'evals/model-apps/{1..3}/*.test.js',
    'evals/model-apps/{suite}/**/*.test.js', 'evals/model-apps/{suite,tests/*.test.js', '$DIR/*.test.js']) {
    assert.throws(() => reach(`node --test ${unknown}`), /a pattern this check does not understand/, unknown);
  }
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

test('there is no package.json at the repository root', (t) => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'package.json')), false,
    'the repository root is not a package: reach the product from the suite by a relative path, and give a tool that needs a manifest one in its own folder');
  const files = tracked(t, 'package.json');
  if (!files) return;
  assert.deepEqual(files, [], 'no package.json is tracked at the repository root');
});

// Every tracked file in ALIAS_SCOPE that names the old alias, as '<file>:<line>:<text>' (git grep, so binary files and untracked scratch
// are left out). Code or prose: a specifier would fail with no package.json to define it, and a contributor document that still
// teaches it sends the next contributor looking for a file that is gone.
function aliasMentions(t, cwd = REPO_ROOT) {
  try {
    return execFileSync('git', ['grep', '-n', '-I', '-F', '-e', OLD_ALIAS, '--', ...ALIAS_SCOPE], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n').filter(Boolean);
  } catch (error) {
    // git grep exits 1 when nothing matches; anything else (no git, not a checkout) leaves nothing to enumerate.
    if (error.status === 1) return [];
    t.skip('not a git checkout: there is nothing to enumerate');
    return null;
  }
}

test('no code, configuration or contributor document names the import alias the suite once reached the product through', (t) => {
  const found = aliasMentions(t);
  if (!found) return;
  assert.deepEqual(found, [], 'require the product from the suite by its relative path (../../../../../plugins/model-apps/<path> from scripts/tests/)');
});

test('the alias scan bites: a planted specifier and a planted contributor note are found; an anchor, a CSS id, a changelog line, recorded evidence and a relative path are not', (t) => {
  const repo = makeTempDir('alias-scan-');
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
  } catch {
    t.skip('git is not available');
    return;
  }
  // The same name without the alias's slash: what a heading anchor, a CSS id or a link fragment looks like. Spelled on its own, not
  // derived from OLD_ALIAS, so a scan that dropped the slash would find these plants.
  const anchor = ['#', 'model-apps'].join('');
  const plant = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  plant('a.test.js', `const x = require('../plugins/model-apps/engine/x.js');\nconst y = require('${OLD_ALIAS}engine/y.js');\n`);
  plant('AGENTS.md', `The suite reaches the plugin through \`${OLD_ALIAS}*\`.\n`);
  plant('plugins/model-apps/docs/guide.md', `Load it as ${OLD_ALIAS}engine/index.js.\n`);
  plant('README.md', `See [Model apps](${anchor}) and [its install](${anchor}-install).\n`);
  plant('site/style.css', `${anchor} { color: red; }\n`);
  plant('site/app.js', `location.hash = '${anchor}';\n`);
  plant('plugins/model-apps/CHANGELOG.md', `- The suite no longer uses the \`${OLD_ALIAS}*\` import alias.\n`);
  plant('lib/a.cts', `import engine = require('${OLD_ALIAS}engine/index.js');\n`);
  plant('lib/b.mts', `import '${OLD_ALIAS}engine/index.js';\n`);
  plant('CONTRIBUTING.md', `Tests reach the plugin through \`${OLD_ALIAS}*\`.\n`);
  plant('plugins/other/CONTRIBUTING.md', `Model apps once used \`${OLD_ALIAS}*\`.\n`);
  // Recorded evidence keeps what was captured, alias and all, even under a scoped folder and with a scoped extension.
  plant('evals/model-apps/engine/recordings/run.json', `{ "loaded": "${OLD_ALIAS}engine/index.js" }\n`);
  plant('evals/model-apps/suite/scripts/tests/golden/run.json', `{ "loaded": "${OLD_ALIAS}engine/index.js" }\n`);
  plant('evals/model-apps/routing/tests/transcripts/run.md', `loaded ${OLD_ALIAS}engine/index.js\n`);
  // A file named like evidence outside an evidence folder is code like any other.
  plant('evals/model-apps/suite/scripts/recordings.js', `require('${OLD_ALIAS}engine/index.js');\n`);
  plant('plugins/other/README.md', `Unlike model-apps, which once used \`${OLD_ALIAS}*\`, this plugin has no suite.\n`);
  plant('clean.js', "require('../../../../../plugins/model-apps/engine/index.js');\n");
  execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'ignore' });
  assert.deepEqual(aliasMentions(t, repo).map((hit) => hit.split(':').slice(0, 2).join(':')).sort(),
    ['AGENTS.md:1', 'CONTRIBUTING.md:1', 'a.test.js:2', 'evals/model-apps/suite/scripts/recordings.js:1', 'lib/a.cts:1', 'lib/b.mts:1',
      'plugins/model-apps/docs/guide.md:1']);
});
