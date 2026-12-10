'use strict'; // @test area=architecture layer=unit kind=guard
// docs/architecture/current-structure.md is generated from the code by helpers/architecture-map.js. This test
// fails when the committed doc no longer says what the code measures: the prose and every exact number must
// match; a `~` line count may drift 10% before the doc must be regenerated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DOC, measureStructure, renderStructure } = require('./helpers/architecture-map');
const { PLUGIN_ROOT, tokenize } = require('./helpers/architecture');

const REGENERATE = 'Run `node scripts/tests/helpers/architecture-map.js --write` from evals/model-apps/suite and commit the doc.';
const APPROX = /~([\d,]+)/g;

test('docs/architecture/current-structure.md matches the code it describes', () => {
  const committed = fs.readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
  const fresh = renderStructure(measureStructure());
  const mask = (s) => s.replace(APPROX, '~N');
  assert.equal(mask(committed), mask(fresh), `the structure doc drifted from the code. ${REGENERATE}`);
  const nums = (s) => [...s.matchAll(APPROX)].map((m) => Number(m[1].replace(/,/g, '')));
  const was = nums(committed);
  const now = nums(fresh);
  const drifted = was.map((n, i) => [n, now[i]]).filter(([a, b]) => Math.abs(a - b) > Math.max(10, b * 0.1));
  assert.deepEqual(drifted, [], `line counts moved more than 10% (doc, code): ${JSON.stringify(drifted)}. ${REGENERATE}`);
});

test('every state location in the structure doc is still owned by the module it names', () => {
  const missing = measureStructure().state.filter((s) => !s.ok).map((s) => `${s.where} (${s.module})`);
  assert.deepEqual(missing, [], `fix the STATE table in helpers/architecture-map.js: ${missing.join('; ')}`);
});

// --- Every file under scripts/ sits in a place the structure doc classifies ---
// The doc's rows are measured from the places it knows (the entry scripts, scripts/lib, scripts/host, ...), so a file in a new
// folder is in no row, and regenerating the doc (or lowering the ratchets, which record it as a new key) does not notice it.
// This compares every file under scripts/ itself, tracked or new, with the classified places; it reads no generated file, so no
// regeneration can make it pass.
const { scriptFiles, unclassifiedScripts, SCRIPT_PLACES } = require('./helpers/architecture-map');

test('every file under scripts/ sits in a place the structure doc classifies', () => {
  const files = scriptFiles();
  assert.ok(files.includes('scripts/build-model-app.js') && files.includes('scripts/host/sdk-bundle.js'), 'the listing reads the plugin\'s scripts/');
  const stray = unclassifiedScripts(files);
  assert.deepEqual(stray.map((s) => s.file), [], stray.map((s) => s.message).join('\n'));
});

test('a file outside the classified places is named with what to do, whatever the generated files say', () => {
  // A test put back under the plugin's scripts/ is in no place: the tests live in evals/model-apps/suite.
  const planted = ['scripts/rv2-misc/rv2-stray.js', 'scripts/lib/stray.js', 'scripts/lib/telemetry-notes.js', 'scripts/notes.txt', 'scripts/host-extra/x.js',
    'scripts/tests/architecture-docs.test.js'];
  const kept = ['scripts/build-model-app.js', 'scripts/playwright-mcp-fullscreen.config.json', 'scripts/lib/telemetry/lib/index.js',
    'scripts/lib/feature-flags.js', 'scripts/host/sdk-bundle.js', 'scripts/vendor/cds-maker-sdk.v2.core.cjs',
    'scripts/_vendor-build/build.js'];
  const found = unclassifiedScripts([...kept, ...planted]);
  assert.deepEqual(found.map((s) => s.file), [...planted].sort());
  for (const { file, message } of found) {
    assert.match(message, new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is outside every classified place under scripts/`));
    assert.match(message, /scripts\/host\//);
    assert.match(message, /SCRIPT_PLACES in scripts\/tests\/helpers\/architecture-map\.js/);
  }
  // The rendered doc lists every place, so a reader sees the same classification the check holds.
  const doc = renderStructure(measureStructure());
  for (const place of SCRIPT_PLACES) assert.ok(doc.includes(`\`${place.where}\``), `the doc names ${place.where}`);
});

test('the scripts/ listing holds a new file before it is committed, and leaves ignored build output out', () => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'scripts-places-'));
  try {
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), text); };
    const git = (...args) => require('node:child_process').execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: tmp, stdio: 'pipe' });
    git('init', '-q');
    put('scripts/apps.js', 'module.exports = 1;\n');
    put('scripts/.gitignore', 'out/\n');
    put('scripts/out/built.js', 'module.exports = 1;\n');
    git('add', 'scripts/apps.js', 'scripts/.gitignore');
    put('scripts/rv2-misc/rv2-stray.js', 'module.exports=1;');
    const files = scriptFiles(tmp);
    assert.deepEqual(files, ['scripts/.gitignore', 'scripts/apps.js', 'scripts/rv2-misc/rv2-stray.js']);
    assert.deepEqual(unclassifiedScripts(files).map((s) => s.file), ['scripts/.gitignore', 'scripts/rv2-misc/rv2-stray.js']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- The generators keep a file's own line endings ---
// A Windows checkout with core.autocrlf=true holds the generated files as CRLF while the repository holds LF; a generator that
// wrote LF over an unchanged file would leave a clean checkout showing it modified. helpers/write-generated.js writes in the file's
// own convention and skips a write that changes no byte.
const { writeGenerated } = require('./helpers/write-generated');

test('a generated file is written in its own line endings, and not at all when nothing but line endings would change', () => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'write-generated-'));
  try {
    const file = path.join(tmp, 'sub', 'doc.md');
    assert.equal(writeGenerated(file, 'a\nb\n'), true, 'a new file is written');
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\nb\n', 'a new file is LF');
    assert.equal(writeGenerated(file, 'a\nb\n'), false, 'the same LF text is not written again');

    fs.writeFileSync(file, 'a\r\nb\r\n');
    fs.utimesSync(file, new Date(0), new Date(0));
    assert.equal(writeGenerated(file, 'a\nb\n'), false, 'LF text equal to a CRLF file but for line endings is not written');
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\r\nb\r\n');
    assert.equal(fs.statSync(file).mtimeMs, 0, 'the file was not touched');

    assert.equal(writeGenerated(file, 'a\nc\n'), true, 'a real change is written');
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\r\nc\r\n', 'in the CRLF file\'s own line endings');
    assert.equal(writeGenerated(file, 'a\r\nc\r\n'), false, 'CRLF text equal to the CRLF file is not written');

    fs.writeFileSync(file, 'a\nc\n');
    assert.equal(writeGenerated(file, 'a\r\nd\r\n'), true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'a\nd\n', 'an LF file stays LF');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// The relative links of every Markdown file under `dir` that resolve to nothing, as '<file relative to base> -> <link>'.
function brokenLinks(dir, base) {
  const broken = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.name.endsWith('.md')) continue;
      for (const m of fs.readFileSync(abs, 'utf8').matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^[a-z]+:/i.test(m[1])) continue;
        if (!fs.existsSync(path.resolve(path.dirname(abs), m[1]))) broken.push(`${path.relative(base, abs).split(path.sep).join('/')} -> ${m[1]}`);
      }
    }
  };
  walk(dir);
  return broken;
}

// The plugin's architecture docs, and the suite's docs/ (the generated test map, which moved there with the tests and links back
// into the plugin): each folder must hold Markdown, so a scan that lost a folder does not pass on nothing.
test('every relative link in the plugin\'s docs/architecture/ and the suite\'s docs/ resolves', () => {
  for (const dir of [path.join(PLUGIN_ROOT, 'docs', 'architecture'), path.join(TESTS_ROOT, 'docs')]) {
    assert.ok(fs.readdirSync(dir).some((name) => name.endsWith('.md')), `${dir} holds Markdown`);
    assert.deepEqual(brokenLinks(dir, REPO_ROOT), [], `a relative link in ${dir} resolves to nothing`);
  }
});

test('the link check reports a link that resolves to nothing, and passes one that resolves', () => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'doc-links-'));
  try {
    fs.mkdirSync(path.join(tmp, 'docs'));
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# A\n');
    fs.writeFileSync(path.join(tmp, 'docs', 'map.md'), '[up](../AGENTS.md#x), [gone](../no-such.md), [web](https://example.com/x.md)\n');
    assert.deepEqual(brokenLinks(path.join(tmp, 'docs'), tmp), ['docs/map.md -> ../no-such.md']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- Every path into this plugin's scripts/ and engine/ that another file names resolves ---
// When a module moves (a re-export under scripts/lib is folded into the engine), the requires that name it are repointed, but a
// path that is JOINED rather than written out escapes a search for the old name: the evaluation harness loaded the plugin through
// `function pluginLib(name) { return require(path.join(__dirname, ..., 'plugins', 'model-apps', 'scripts', 'lib', name)); }` and
// `pluginLib('spec-lint.js')`, and broke only when the evaluations ran. So this reads, across the repository:
//   * a path written out: `plugins/model-apps/scripts/host/app-spec.js` (either slash), and, in this plugin's own documents,
//     `${PLUGIN_ROOT}/scripts/build-model-app.js`;
//   * a path joined in JavaScript: `path.join(__dirname | <a constant this scan resolved>, '<literal>', ...)` (or path.resolve),
//     and, when its last argument is the parameter of the helper it sits in (`name`, `...parts`, `...rel.split('/')`), every call of
//     that helper with literal arguments.
// A joined path is checked as require would find it (with .js, .cjs, .mjs or .json added, or a folder). This plugin's own tests and
// the repository's script tests are not read: they build temporary trees and name missing paths on purpose, and a require of theirs
// that names a gone module fails when the suite loads it.
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
// The test trees only: the suite's runner and its test map (evals/model-apps/suite/scripts/run-tests.js, docs/test-map.md) are read.
const UNREAD = [/^evals\/model-apps\/suite\/(scripts|engine)\/tests\//, /^scripts\/tests\//, /(^|\/)node_modules\//];
// The plugin's tests moved to evals/model-apps/suite (a maker's install carries none of them). A COMMENT in the plugin's own
// JavaScript that names one by its old path is evidence text left as it was, so the shipped code did not change with the move: for
// such a comment only, a test path is looked for in the suite. Code is not evidence: a string, template or regular expression of
// the plugin's JavaScript that spells a moved path (`fs.readFileSync('plugins/model-apps/scripts/tests/…')`) names a file an
// install does not have, so it fails, and a comment that spells the same path as a literal of its file shares that literal's fate.
// No JSON field is designated as evidence (no product JSON names a moved path), so a JSON value that names one fails too. A
// document a maker or an agent reads (a skill, a reference, an agent, a command, AGENTS.md) is an instruction, not evidence: it
// must name the suite path itself, so it gets no exemption.
const { TESTS_ROOT } = require('./helpers/plugin-root.js');
const MOVED = /^(scripts|engine)\/tests\/|^scripts\/run-tests\.js$/;
const PRODUCT_CODE = /^plugins\/model-apps\/.*\.(c|m)?js$/;
const LITERAL_TOKENS = new Set(['string', 'template', 'template-head', 'regex']);
const TEXT = /\.(c|m)?js$|\.(json|md|ya?ml|txt|ps1|sh)$/i;
const FILE = String.raw`((?:[\w.-]+[\\/]+)*[\w.-]*\w\.(?:c|m)?js|(?:[\w.-]+[\\/]+)*[\w.-]*\w\.(?:json|md|txt|ps1|sh))(?![\w*\\/-]|\.\w)`;
const WRITTEN = new RegExp(String.raw`plugins[\\/]+model-apps[\\/]+(scripts|engine)[\\/]+` + FILE, 'g');
const ROOTED = new RegExp(String.raw`\$\{?(?:CLAUDE_)?PLUGIN_ROOT\}?[\\/]+(scripts|engine)[\\/]+` + FILE, 'g');
// A copy of the shared telemetry workflow (shared/skills/telemetry): its first command is Power Pages' own CLI, which this plugin
// does not ship; the next line runs the synced CLI it does.
const ROOTED_ELSEWHERE = { 'plugins/model-apps/skills/telemetry/telemetry-workflow.md': ['scripts/telemetry-config.js'] };
// A path read out of ANOTHER commit, where it exists: the workflow takes the released SDK bundle out of the release it compares with
// (`git cat-file blob FETCH_HEAD:<path>`, scripts/tests/helpers/previous-bundle.js), and that bundle is no longer in this tree.
const AT_ANOTHER_COMMIT = { '.github/workflows/model-apps-script-tests.yml': ['scripts/vendor/cds-maker-sdk.cjs'] };

// The arguments of the call whose '(' is at `open`, each a list of tokens, split at the commas of its own depth.
function callArgs(t, open) {
  const args = [];
  let cur = [];
  let depth = 0;
  for (let k = open + 1; k < t.length; k++) {
    const v = t[k];
    if (v.type === 'punct' && '([{'.includes(v.value)) depth++;
    if (v.type === 'punct' && ')]}'.includes(v.value)) { if (depth === 0) break; depth--; }
    if (depth === 0 && v.type === 'punct' && v.value === ',') { args.push(cur); cur = []; continue; }
    cur.push(v);
  }
  if (cur.length) args.push(cur);
  return args;
}

// A helper's parameter as the last argument of a join: `name`, `...parts` or `...rel.split('/')`.
function parameterTail(a) {
  if (a.length === 1 && a[0].type === 'name') return { mode: 'one', param: a[0].value };
  if (a.length === 2 && a[0].value === '...' && a[1].type === 'name') return { mode: 'rest', param: a[1].value };
  if (a.length === 7 && a[0].value === '...' && a[1].type === 'name' && a[3].value === 'split' && a[5].type === 'string' && a[5].value === '/') {
    return { mode: 'split', param: a[1].value };
  }
  return null;
}

// The helper a parameter belongs to, from the nearest place before the join it is declared:
// `function NAME(param)`, `NAME = (param) =>` or `NAME = param =>` (a rest `...param` too).
function helperOf(t, at, param) {
  for (let k = at - 1; k >= Math.max(0, at - 40); k--) {
    if (t[k].type !== 'name' || t[k].value !== param) continue;
    let s = k - 1;
    if (t[s] && t[s].value === '...') s--;
    if (t[s] && t[s].value === '(') {
      if (t[s - 2] && t[s - 2].value === 'function' && t[s - 1].type === 'name') return t[s - 1].value;
      if (t[s - 1] && t[s - 1].value === '=' && t[s - 2] && t[s - 2].type === 'name') return t[s - 2].value;
    }
    if (t[s] && t[s].value === '=' && t[s - 1] && t[s - 1].type === 'name') return t[s - 1].value;
  }
  return null;
}

// Every path the JavaScript source at `abs` joins from its own folder or from a constant so joined, as { line, abs }.
function joinedPaths(src, abs) {
  const t = tokenize(src);
  const consts = new Map([['__dirname', path.dirname(abs)]]);
  const found = [];
  const helpers = [];
  for (let i = 0; i < t.length; i++) {
    if (!(t[i].value === 'path' && t[i + 1] && t[i + 1].value === '.' && t[i + 2] && ['join', 'resolve'].includes(t[i + 2].value)
      && t[i + 3] && t[i + 3].value === '(')) continue;
    const a = callArgs(t, i + 3);
    if (!a.length || a[0].length !== 1 || !consts.has(a[0][0].value)) continue;
    const literals = [];
    let tail = null;
    let plain = true;
    for (let x = 1; x < a.length && plain; x++) {
      if (a[x].length === 1 && a[x][0].type === 'string') literals.push(a[x][0].value);
      else if (x === a.length - 1) plain = Boolean(tail = parameterTail(a[x]));
      else plain = false;
    }
    if (!plain) continue;
    const joined = path.join(consts.get(a[0][0].value), ...literals);
    if (!tail) {
      found.push({ line: t[i].line, abs: joined });
      if (t[i - 1] && t[i - 1].value === '=' && t[i - 2] && t[i - 2].type === 'name' && ['const', 'let', 'var'].includes(t[i - 3] && t[i - 3].value)) {
        consts.set(t[i - 2].value, joined);
      }
      continue;
    }
    const name = helperOf(t, i, tail.param);
    if (name) helpers.push({ name, base: joined, mode: tail.mode });
  }
  for (const h of helpers) {
    for (let i = 1; i < t.length; i++) {
      if (t[i].value !== h.name || !t[i + 1] || t[i + 1].value !== '(' || ['function', '.'].includes(t[i - 1].value)) continue;
      const a = callArgs(t, i + 1);
      if (!a.length || !a.every((x) => x.length === 1 && x[0].type === 'string')) continue;
      const s = a.map((x) => x[0].value);
      if (h.mode !== 'rest' && s.length !== 1) continue;
      found.push({ line: t[i].line, abs: path.join(h.base, ...(h.mode === 'split' ? s[0].split('/') : s)) });
    }
  }
  return found;
}

const requirable = (abs) => ['', '.js', '.cjs', '.mjs', '.json'].some((ext) => fs.existsSync(abs + ext));
const underPlugin = (abs) => {
  const rel = path.relative(PLUGIN_ROOT, abs).split(path.sep).join('/');
  // A package folder (the vendor build's node_modules) is installed by npm when that build runs, and the build's gitignored .work/
  // holds the scratch folders it makes (mkdtemp prefixes) while it runs; neither is ever committed.
  return /^(scripts|engine)(\/|$)/.test(rel) && !/(^|\/)(node_modules|\.work)(\/|$)/.test(rel) ? rel : null;
};
// A path joined into the suite's test trees (the evaluation harness loads the suite's SDK realms that way), as the suite names it.
const underSuite = (abs) => {
  const rel = path.relative(TESTS_ROOT, abs).split(path.sep).join('/');
  return MOVED.test(rel) || /^(scripts|engine)\/tests$/.test(rel) ? rel : null;
};

// Every path into scripts/ or engine/ that the file `rel` (repository-relative, '/') names and that does not exist.
function danglingPluginPaths(rel, text) {
  const out = [];
  const lineOf = (index) => text.slice(0, index).split('\n').length;
  // The literals of a product JavaScript file, read once and only when a moved path is spelled in it.
  let literals = null;
  const inLiteral = (spelled) => (literals ??= tokenize(text).filter((t) => LITERAL_TOKENS.has(t.type)).map((t) => t.value)).some((v) => v.includes(spelled));
  const writtenTarget = (target, spelled) => path.join(PRODUCT_CODE.test(rel) && MOVED.test(target) && !inLiteral(spelled) ? TESTS_ROOT : PLUGIN_ROOT, target);
  for (const m of text.matchAll(WRITTEN)) {
    const target = `${m[1]}/${m[2].replace(/[\\/]+/g, '/')}`;
    if ((AT_ANOTHER_COMMIT[rel] || []).includes(target)) continue;
    if (!fs.existsSync(writtenTarget(target, m[0]))) out.push(`${rel}:${lineOf(m.index)} names plugins/model-apps/${target}`);
  }
  if (rel.startsWith('plugins/model-apps/')) {
    for (const m of text.matchAll(ROOTED)) {
      const target = `${m[1]}/${m[2].replace(/[\\/]+/g, '/')}`;
      if ((ROOTED_ELSEWHERE[rel] || []).includes(target)) continue;
      if (!fs.existsSync(path.join(PLUGIN_ROOT, target))) out.push(`${rel}:${lineOf(m.index)} names \${PLUGIN_ROOT}/${target}`);
    }
  }
  if (/\.(c|m)?js$/.test(rel)) {
    for (const { line, abs } of joinedPaths(text, path.join(REPO_ROOT, rel))) {
      const target = underPlugin(abs);
      if (target && !requirable(abs)) out.push(`${rel}:${line} joins plugins/model-apps/${target}`);
      const inSuite = underSuite(abs);
      if (inSuite && !requirable(abs)) out.push(`${rel}:${line} joins evals/model-apps/suite/${inSuite}`);
    }
  }
  return out;
}

test('the scan for gone plugin paths finds a joined path, a helper\'s literal call, and a written-out path', () => {
  const at = 'evals/model-apps/app-builder/lib/example.js';
  // These fixtures must keep naming files that moved away. The folder is assembled rather than
  // spelled out next to the file name, so a search-and-replace of moved paths never "fixes" the fixture.
  const GONE_LIB = ['plugins/model-apps/scripts', 'lib'].join('/');
  const src = [
    "function pluginLib(name) { return require(path.join(__dirname, '..', '..', '..', '..', 'plugins', 'model-apps', 'scripts', 'lib', name)); }",
    "const PLUGIN = path.join(__dirname, '..', '..', '..', '..', 'plugins', 'model-apps');",
    'const pluginFile = (...parts) => path.join(PLUGIN, ...parts);',
    "function pluginEngine(rel) { return require(path.join(PLUGIN, 'engine', ...rel.split('/'))); }",
    "const { normalizeSpecShape } = pluginLib('spec-shape.js');",
    "const { isEnabled } = pluginLib('feature-flags.js');",
    "const gone = require(path.join(PLUGIN, 'scripts', 'lib', 'nearest-name.js'));",
    "pluginFile('scripts', 'tests', 'helpers', 'no-such-helper.js');",
    "pluginEngine('contract/spec-lint.js'); pluginEngine('contract/spec-lints.js');",
    `// see ${GONE_LIB}/form-order.js and plugins/model-apps/scripts/host/app-spec.js`,
  ].join('\n');
  assert.deepEqual(danglingPluginPaths(at, src), [
    `${at}:10 names ${GONE_LIB}/form-order.js`,
    `${at}:7 joins ${GONE_LIB}/nearest-name.js`,
    `${at}:5 joins ${GONE_LIB}/spec-shape.js`,
    `${at}:8 joins plugins/model-apps/scripts/tests/helpers/no-such-helper.js`,
    `${at}:9 joins plugins/model-apps/engine/contract/spec-lints.js`,
  ]);
  assert.deepEqual(danglingPluginPaths('plugins/model-apps/skills/s/SKILL.md', 'Run `node "${PLUGIN_ROOT}/scripts/no-such.js"`, then `node "${PLUGIN_ROOT}/scripts/build-model-app.js"`.'),
    ['plugins/model-apps/skills/s/SKILL.md:1 names ${PLUGIN_ROOT}/scripts/no-such.js']);
});

test('a moved test path is exempt only in a comment of the plugin\'s code, and a path joined into the suite is checked', () => {
  // Assembled, so a search-and-replace of moved paths never "fixes" the fixture.
  const OLD = ['plugins/model-apps/scripts', 'tests', 'run-tests.test.js'].join('/');
  const GONE = ['plugins/model-apps/scripts', 'tests', 'no-such.test.js'].join('/');
  const code = 'plugins/model-apps/scripts/lib/x.js';
  assert.deepEqual(danglingPluginPaths(code, `// pinned by ${OLD}`), []);
  assert.deepEqual(danglingPluginPaths(code, `/*\n * pinned by ${OLD}\n */\nmodule.exports = 1;`), []);
  assert.deepEqual(danglingPluginPaths(code, `// pinned by ${GONE}`), [`${code}:1 names ${GONE}`]);
  // Code that spells a moved path reads a file no install has: a string (with either slash), a template, and a comment that repeats
  // the literal of its own file.
  for (const src of [`const t = fs.readFileSync('${OLD}', 'utf8');`, `const t = fs.readFileSync(\`${OLD}\`);`,
    `const t = fs.readFileSync("${OLD.replace(/\//g, '\\\\')}");`, `// ${OLD}\nconst t = require('${OLD}');`]) {
    assert.ok(danglingPluginPaths(code, src).length > 0, src);
  }
  assert.deepEqual(danglingPluginPaths('plugins/model-apps/docs/x.json', `{ "see": "${OLD}" }`), [`plugins/model-apps/docs/x.json:1 names ${OLD}`]);
  for (const rel of ['plugins/model-apps/references/x.md', 'plugins/model-apps/skills/s/SKILL.md', 'plugins/model-apps/AGENTS.md', 'docs/x.md']) {
    assert.deepEqual(danglingPluginPaths(rel, `Run ${OLD}.`), [`${rel}:1 names ${OLD}`], rel);
  }
  const at = 'evals/model-apps/engine/lib/example.js';
  const src = [
    "const SUITE = path.join(__dirname, '..', '..', 'suite', 'engine', 'tests');",
    "require(path.join(SUITE, 'helpers', 'strict-realm.js'));",
    "require(path.join(SUITE, 'helpers', 'no-such-realm.js'));",
  ].join('\n');
  assert.deepEqual(danglingPluginPaths(at, src), [`${at}:3 joins evals/model-apps/suite/engine/tests/helpers/no-such-realm.js`]);
});

test('no file in the repository names a path into this plugin\'s scripts/ or engine/ that does not exist', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  const dangling = [];
  for (const rel of tracked) {
    if (!TEXT.test(rel) || UNREAD.some((re) => re.test(rel))) continue;
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    dangling.push(...danglingPluginPaths(rel, fs.readFileSync(abs, 'utf8')));
  }
  const stale = Object.entries(ROOTED_ELSEWHERE).filter(([rel, targets]) => targets.some((target) => {
    const text = fs.existsSync(path.join(REPO_ROOT, rel)) ? fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8') : '';
    return !text.includes(`/${target}`);
  }));
  assert.deepEqual(stale, [], 'an exception in ROOTED_ELSEWHERE no longer matches its file: remove it');
  const staleElsewhere = Object.entries(AT_ANOTHER_COMMIT).filter(([rel, targets]) => targets.some((target) => {
    const text = fs.existsSync(path.join(REPO_ROOT, rel)) ? fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8') : '';
    return !text.includes(`plugins/model-apps/${target}`) || fs.existsSync(path.join(PLUGIN_ROOT, target));
  }));
  assert.deepEqual(staleElsewhere, [], 'an exception in AT_ANOTHER_COMMIT no longer matches its file, or names a path that exists: remove it');
  assert.deepEqual(dangling, [], 'repoint each to where the module lives now (or remove the mention)');
});
