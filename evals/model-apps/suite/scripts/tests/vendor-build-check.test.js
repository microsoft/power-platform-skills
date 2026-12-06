'use strict'; // @test area=architecture layer=root kind=guard
// THE VENDOR BUILD'S CHECK MODES (scripts/_vendor-build): rebuilding a given SDK commit and comparing it with what is committed.
//
// `build.js --from-src --commit <sha> --check` and `sdk-codes.js --check --commit <sha>` must answer "do the committed files
// come from this commit?" without a second installed checkout and without touching the checkout they read: the commit's own files
// are taken out of git (sdk-at-commit.js) into a scratch folder, and the comparison names every file, the commit and every code
// that differs. These cases hold the parts that run without esbuild: the materialisation, the comparison and the refusals.

const { PLUGIN_ROOT, REPO_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs');

const BUILD_DIR = path.join(PLUGIN_ROOT, 'scripts', '_vendor-build');
const { resolveCommit, materialise, materialiseSdk } = require('../../../../../plugins/model-apps/scripts/_vendor-build/sdk-at-commit.js');
const { checkDifferences, bodyRecord } = require('../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js');
const { codeTableDifferences } = require('../../../../../plugins/model-apps/scripts/_vendor-build/sdk-codes.js');
const { readSdkTsconfig } = require('../../../../../plugins/model-apps/scripts/_vendor-build/build-dts.js');

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

const TABLE = [
  'export interface Row { readonly message: string; readonly thrown: boolean; }',
  'export const TABLE: { readonly [code: string]: Row } = {',
  "  A_CODE: { message: 'First.', thrown: true },",
  "  B_CODE: { message: 'Second.', thrown: false },",
  '};',
  '',
].join('\n');
const CATALOG = [
  "import { registry } from './entry';",
  "const core = registry('core');",
  'export const ERRORS = [',
  "  core.error('A_CODE', ['SdkError'], 'refusal', 'First.'),",
  "  core.reported('B_CODE', 'warning', 'Second.'),",
  '];',
  '',
].join('\n');

// A monorepo shaped like the SDK's: a rush.json project list (JSON with comments), the SDK package with a workspace dependency, a
// peer dependency, a tsconfig that extends a base file from another project through its node_modules, and a project nothing uses.
// Commit 1 is the one materialised; commit 2 and an uncommitted edit change the same file, so a copy of either is caught.
function monorepo() {
  const root = makeTempDir('vendor-check-repo-');
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'maker@contoso.com');
  git(root, 'config', 'user.name', 'maker');
  git(root, 'config', 'core.autocrlf', 'false');
  const project = (name, folder) => ({ packageName: name, projectFolder: folder });
  write(root, 'rush.json', `// the project list\n${JSON.stringify({ projects: [
    project('@contoso/maker-sdk', 'packages/cds-maker-sdk'),
    project('@contoso/models', 'packages/models'),
    project('@contoso/peer', 'libs/peer'),
    project('@contoso/build-config', 'tools/build-config'),
    project('@contoso/unrelated', 'packages/unrelated'),
  ] }, null, 2)}\n`);
  write(root, 'packages/cds-maker-sdk/package.json', JSON.stringify({
    name: '@contoso/maker-sdk', dependencies: { '@contoso/models': '1', lodash: '4' }, peerDependencies: { '@contoso/peer': '1' },
    devDependencies: { '@contoso/build-config': '1' },
  }));
  write(root, 'packages/cds-maker-sdk/tsconfig.json', '{\n  // the base\n  "extends": "./node_modules/@contoso/build-config/tsconfig.base.json"\n}\n');
  write(root, 'packages/cds-maker-sdk/src/index.ts', "export const version = 'one';\n");
  write(root, 'packages/cds-maker-sdk/src/errors/table.ts', TABLE);
  write(root, 'packages/cds-maker-sdk/src/catalog/entry.ts', 'export function registry(area: string) { return { error: () => 0, both: () => 0, reported: () => 0 }; }\n');
  write(root, 'packages/cds-maker-sdk/src/catalog/core.ts', CATALOG);
  write(root, 'packages/models/package.json', JSON.stringify({ name: '@contoso/models' }));
  write(root, 'packages/models/src/index.ts', 'export const model = 1;\n');
  write(root, 'libs/peer/package.json', JSON.stringify({ name: '@contoso/peer' }));
  write(root, 'libs/peer/src/index.ts', 'export const peer = 1;\n');
  write(root, 'tools/build-config/package.json', JSON.stringify({ name: '@contoso/build-config' }));
  write(root, 'tools/build-config/tsconfig.base.json', '{ "extends": "./strict.json", "compilerOptions": { "target": "es2019" } }\n');
  write(root, 'tools/build-config/strict.json', '{ "compilerOptions": { "strict": true } }\n');
  write(root, 'packages/unrelated/package.json', JSON.stringify({ name: '@contoso/unrelated' }));
  write(root, 'packages/unrelated/src/index.ts', 'export const unrelated = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  const first = git(root, 'rev-parse', 'HEAD');
  write(root, 'packages/cds-maker-sdk/src/index.ts', "export const version = 'two';\n");
  git(root, 'commit', '-q', '-am', 'two');
  write(root, 'packages/cds-maker-sdk/src/index.ts', "export const version = 'uncommitted';\n");
  return { root, first, second: git(root, 'rev-parse', 'HEAD') };
}

test('materialiseSdk takes the commit\'s own files, the SDK\'s workspace closure and its tsconfig base, and leaves the checkout as it was', () => {
  const { root, first } = monorepo();
  const status = git(root, 'status', '--porcelain');
  const dest = makeTempDir('vendor-check-at-');
  const got = materialiseSdk({ root, rev: first.slice(0, 10), dest });
  assert.equal(got.commit, first);
  assert.deepEqual([...got.projects].sort(), ['@contoso/maker-sdk', '@contoso/models', '@contoso/peer']);
  const read = (file) => fs.readFileSync(path.join(dest, file), 'utf8');
  assert.equal(read('packages/cds-maker-sdk/src/index.ts'), "export const version = 'one';\n");
  assert.equal(read('packages/models/src/index.ts'), 'export const model = 1;\n');
  assert.equal(read('libs/peer/src/index.ts'), 'export const peer = 1;\n');
  assert.ok(read('rush.json').includes('@contoso/unrelated'), 'the project list is whole');
  assert.equal(fs.existsSync(path.join(dest, 'packages', 'unrelated')), false, 'a project outside the closure is not taken');
  // The base the SDK's tsconfig extends sits where the extends path points, and so does the file it extends in turn.
  const base = path.join(dest, 'packages', 'cds-maker-sdk', 'node_modules', '@contoso', 'build-config');
  assert.ok(fs.readFileSync(path.join(base, 'tsconfig.base.json'), 'utf8').includes('es2019'));
  assert.ok(fs.readFileSync(path.join(base, 'strict.json'), 'utf8').includes('strict'));
  assert.equal(git(root, 'status', '--porcelain'), status, 'the checkout is unchanged');
});

test('materialise takes only the paths it is given, at the commit; an unknown commit is refused by name', () => {
  const { root, first, second } = monorepo();
  const dest = makeTempDir('vendor-check-paths-');
  assert.equal(resolveCommit(root, 'HEAD'), second);
  const got = materialise({ root, rev: first, dest, paths: ['packages/cds-maker-sdk/src/errors/table.ts', 'packages/cds-maker-sdk/src/catalog'] });
  assert.equal(got.commit, first);
  assert.ok(fs.existsSync(path.join(dest, 'packages', 'cds-maker-sdk', 'src', 'catalog', 'core.ts')));
  assert.equal(fs.existsSync(path.join(dest, 'packages', 'cds-maker-sdk', 'src', 'index.ts')), false);
  assert.throws(() => resolveCommit(root, 'f'.repeat(40)), /not a commit of .*: f{40}/);
  assert.throws(() => resolveCommit(root, '--output=x'), /not a commit/);
});

test('checkDifferences names the commit, every differing file — saying whether it differs past its banner — and every changed code', () => {
  const rec = (sha, bytes) => ({ sha256: sha, bytes });
  const recorded = {
    provenance: { commit: 'aaa', files: { 'core.cjs': rec('1', 10), 'node.cjs': rec('2', 20), 'x.d.ts': rec('3', 30) } },
    bodies: { 'core.cjs': rec('b1', 8), 'node.cjs': rec('b2', 18), 'x.d.ts': rec('3', 30) },
    codes: { sdkCommit: 'aaa', codes: { A_CODE: { message: 'First.', thrown: true }, B_CODE: { message: 'Second.', thrown: false } } },
  };
  const same = JSON.parse(JSON.stringify(recorded));
  assert.deepEqual(checkDifferences(recorded, same), []);
  const built = JSON.parse(JSON.stringify(recorded));
  built.provenance.commit = 'bbb';
  built.provenance.files['core.cjs'] = rec('9', 11);
  built.provenance.files['node.cjs'] = rec('8', 21);
  built.bodies['node.cjs'] = rec('b8', 19);
  built.codes = { sdkCommit: 'bbb', codes: { A_CODE: { message: 'First!', thrown: true }, C_CODE: { message: 'Third.', thrown: true } } };
  assert.deepEqual(checkDifferences(recorded, built), [
    'commit: recorded aaa, built bbb',
    'core.cjs: recorded 1 (10 bytes), built 9 (11 bytes); the same without the leading banner comment',
    'node.cjs: recorded 2 (20 bytes), built 8 (21 bytes); it differs past the leading banner comment too',
    'codes: sdkCommit: recorded aaa, built bbb',
    'codes: A_CODE: the row differs',
    'codes: B_CODE: recorded, not built',
    'codes: C_CODE: built, not recorded',
  ]);
  assert.deepEqual(codeTableDifferences(recorded.codes, built.codes), checkDifferences(recorded, built).filter((l) => l.startsWith('codes: ')).map((l) => l.slice(7)));
  // The committed files themselves are held to their PROVENANCE record too: a vendored file edited (or missing) without a rebuild
  // is a difference even when the rebuild matches the record.
  const edited = { ...JSON.parse(JSON.stringify(recorded)), onDisk: { 'core.cjs': rec('1', 10), 'node.cjs': rec('7', 20) } };
  assert.deepEqual(checkDifferences(edited, same), [
    'node.cjs: the committed file is 7 (20 bytes), cds-maker-sdk.provenance.json records 2 (20 bytes)',
    'x.d.ts: the committed file is nothing, cds-maker-sdk.provenance.json records 3 (30 bytes)',
  ]);
});

test('bodyRecord drops only the leading /*! … */ banner, so a banner-only change is told apart from a change to the code', () => {
  const a = bodyRecord('/*!\n * one\n */\nvar x=1;\r\n');
  assert.deepEqual(bodyRecord('/*!\n * two, longer\n */\nvar x=1;\n'), a);
  assert.notDeepEqual(bodyRecord('/*!\n * one\n */\nvar x=2;\n'), a);
  assert.notDeepEqual(bodyRecord('var x=1;\n'), bodyRecord('/* plain */var x=1;\n'));
});

const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 60000 });

test('sdk-codes --check rebuilds the code table at the commit and exits 1 naming every difference, 0 when identical', () => {
  const { root, first } = monorepo();
  const status = git(root, 'status', '--porcelain');
  const codesFile = path.join(makeTempDir('vendor-check-codes-'), 'codes.json');
  const check = () => node([path.join(BUILD_DIR, 'sdk-codes.js'), '--check', '--sdk', root, '--commit', first,
    '--table', 'packages/cds-maker-sdk/src/errors/table.ts', '--catalog', 'packages/cds-maker-sdk/src/catalog', '--codes', codesFile]);
  const codes = { A_CODE: { message: 'First.', thrown: true }, B_CODE: { message: 'Second.', thrown: false } };
  fs.writeFileSync(codesFile, `${JSON.stringify({ sdkCommit: first, codes }, null, 2)}\n`);
  const same = check();
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(same.stdout, /identical/);
  fs.writeFileSync(codesFile, JSON.stringify({ sdkCommit: first, codes: { ...codes, A_CODE: { message: 'Changed.', thrown: true } } }));
  const changed = check();
  assert.equal(changed.status, 1, changed.stdout + changed.stderr);
  assert.match(changed.stdout, /A_CODE: the row differs/);
  fs.writeFileSync(codesFile, JSON.stringify({ sdkCommit: 'f'.repeat(40), codes }));
  const otherCommit = check();
  assert.equal(otherCommit.status, 1);
  assert.match(otherCommit.stdout, /sdkCommit: recorded f{40}, built [0-9a-f]{40}/);
  assert.equal(git(root, 'status', '--porcelain'), status, 'the checkout is unchanged');
});

// `--v2` once chose the split build over a single-file bundle that is no longer vendored, and was then required. It is still accepted
// (the committed adapters' banner names it) and changes nothing: every answer is the same with it and without it.
test('build.js answers the same with and without the old --v2 flag, refuses a commit without --from-src, and a code-table path outside the checkout', () => {
  const sdk = makeTempDir('vendor-check-flags-');
  const run = (...args) => node([path.join(BUILD_DIR, 'build.js'), '--sdk', sdk, ...args]);
  // `sdk` is an empty folder, so the build goes no further than looking for the SDK's entry (or refusing the arguments first).
  const noEntry = /^SDK entry not found: .*index\.js\r?\n$/;
  for (const [args, message] of [
    [[], noEntry],
    [['--check'], noEntry],
    [['--out', sdk], noEntry],
    [['--from-src', '--commit', 'HEAD', '--deps', sdk], /^REFUSING: not a commit of /],
    [['--commit', 'HEAD'], /--commit builds from the commit's sources/],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '', args.join(' '));
    const alias = run('--v2', ...args);
    assert.deepEqual([alias.status, alias.stdout, alias.stderr], [r.status, r.stdout, r.stderr], `--v2 ${args.join(' ')}`);
  }
  assert.deepEqual(fs.readdirSync(sdk), [], 'nothing is written');
  // With --commit the code-table paths are paths in the checkout, read from the commit: one outside it is refused.
  const { root, first } = monorepo();
  const outside = node([path.join(BUILD_DIR, 'build.js'), '--sdk', root, '--from-src', '--commit', first, '--codes-table', path.join(sdk, 'table.ts')]);
  assert.equal(outside.status, 2, outside.stderr);
  assert.match(outside.stderr, /with --commit, .*table\.ts must be a path in the checkout/);
  // A relative path that climbs out through `..` is outside too, however it starts.
  const climbs = node([path.join(BUILD_DIR, 'build.js'), '--sdk', root, '--from-src', '--commit', first, '--codes-table', 'packages/../../outside.ts']);
  assert.equal(climbs.status, 2, climbs.stderr);
  assert.match(climbs.stderr, /with --commit, packages\/\.\.\/\.\.\/outside\.ts must be a path in the checkout/);
});

// A check compares the build with the committed files; one written over them first would compare the candidate with itself, so a
// drifted bundle would read "identical". The committed folders are refused by identity, not by spelling: a path that climbs back
// into them, or a link (a junction on Windows, which needs no privilege) that points at them, is the same folder.
test('build.js --check refuses an --out folder that is the committed vendor folder or the code table\'s, under any alias', (t) => {
  const sdk = makeTempDir('vendor-check-out-');
  const vendor = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
  const codes = path.dirname(require('../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js').CODES_TABLE);
  const link = path.join(sdk, 'alias');
  fs.symlinkSync(vendor, link, 'junction');
  // Remove the link itself before the scratch folder goes, so no cleanup can ever reach through it into the committed folder.
  t.after(() => fs.unlinkSync(link));
  const before = fs.readdirSync(vendor).map((n) => [n, fs.statSync(path.join(vendor, n)).mtimeMs]);
  for (const out of [vendor, path.join(vendor, '..', 'vendor'), link, codes]) {
    const r = node([path.join(BUILD_DIR, 'build.js'), '--sdk', sdk, '--check', '--out', out]);
    assert.equal(r.status, 2, `${out}: ${r.stderr}`);
    assert.match(r.stderr, /REFUSING: --out .* holds the committed files of .*; name a folder of its own/, out);
  }
  assert.deepEqual(fs.readdirSync(vendor).map((n) => [n, fs.statSync(path.join(vendor, n)).mtimeMs]), before, 'nothing committed was written');
});

// The PCF plugin carries byte copies of the core and its provenance (plugins/pcf/scripts/vendor): a build's destination as much as
// the plugin's own vendor folder. It is refused by name before the SDK is even looked at, so no build can reach it, check or not.
test('build.js refuses an --out folder that holds the PCF vendor copies, with or without --check, before reading the SDK', () => {
  const sdk = makeTempDir('vendor-check-pcf-');
  const pcfVendor = path.join(REPO_ROOT, 'plugins', 'pcf', 'scripts', 'vendor');
  const before = fs.readdirSync(pcfVendor).map((n) => [n, fs.statSync(path.join(pcfVendor, n)).mtimeMs]);
  for (const extra of [['--check'], []]) {
    const r = node([path.join(BUILD_DIR, 'build.js'), '--sdk', sdk, ...extra, '--out', pcfVendor]);
    assert.equal(r.status, 2, `${extra.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /REFUSING: --out .* holds the committed files of .*pcf.*; name a folder of its own/);
    assert.doesNotMatch(r.stderr, /SDK entry not found/);
  }
  assert.deepEqual(fs.readdirSync(pcfVendor).map((n) => [n, fs.statSync(path.join(pcfVendor, n)).mtimeMs]), before, 'nothing committed was written');
});

// A folder that is not a reference may still hold a NAME that is one: a hard link, or a symlink, to a committed file. Writing the
// build's file of that name in place would write the reference. These cases use stand-in reference folders under their own
// temporary folder, so no committed file is ever linked to or written.
test('the --out guard refuses a destination that is, or links to, a reference file, and a publish never writes through a link', (t) => {
  const { outRefusal, publishOut } = require('../../../../../plugins/model-apps/scripts/_vendor-build/out-folder.js');
  const root = makeTempDir('vendor-out-guard-');
  const ref = path.join(root, 'ref');
  const other = path.join(root, 'other');
  const built = path.join(root, 'built');
  for (const dir of [ref, other, built]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(ref, 'cds-maker-sdk.provenance.json'), 'committed\n');
  fs.writeFileSync(path.join(built, 'cds-maker-sdk.provenance.json'), 'rebuilt\n');
  fs.writeFileSync(path.join(built, 'core.cjs'), 'core\n');
  const refs = [ref];
  const committed = () => fs.readFileSync(path.join(ref, 'cds-maker-sdk.provenance.json'), 'utf8');

  // The reference folder itself, and the same folder through a junction (no privilege needed on Windows).
  assert.match(outRefusal(ref, refs), /holds the committed files of/);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(ref, alias, 'junction');
  t.after(() => fs.unlinkSync(alias));
  assert.match(outRefusal(alias, refs), /holds the committed files of/);
  assert.throws(() => publishOut(built, alias, refs), /holds the committed files of/);

  // A hard link to the reference file, in an otherwise ordinary folder.
  const hard = path.join(root, 'hard');
  fs.mkdirSync(hard);
  fs.linkSync(path.join(ref, 'cds-maker-sdk.provenance.json'), path.join(hard, 'cds-maker-sdk.provenance.json'));
  assert.match(outRefusal(hard, refs), /cds-maker-sdk\.provenance\.json .* is the committed file/);
  assert.throws(() => publishOut(built, hard, refs), /is the committed file/);
  assert.equal(committed(), 'committed\n');

  // A symlink to it, where this host lets an unprivileged process make one (not every Windows host does).
  const soft = path.join(root, 'soft');
  fs.mkdirSync(soft);
  let linked = true;
  try { fs.symlinkSync(path.join(ref, 'cds-maker-sdk.provenance.json'), path.join(soft, 'cds-maker-sdk.provenance.json'), 'file'); } catch { linked = false; }
  if (linked) {
    assert.match(outRefusal(soft, refs), /cds-maker-sdk\.provenance\.json .* is the committed file/);
    assert.throws(() => publishOut(built, soft, refs), /is the committed file/);
    assert.equal(committed(), 'committed\n');
  }

  // An ordinary folder, or one that does not exist yet, is accepted; a stale file there is replaced, not written in place.
  assert.equal(outRefusal(path.join(root, 'new'), refs), null);
  fs.writeFileSync(path.join(other, 'core.cjs'), 'stale\n');
  publishOut(built, other, refs);
  assert.equal(fs.readFileSync(path.join(other, 'core.cjs'), 'utf8'), 'core\n');
  assert.equal(fs.readFileSync(path.join(other, 'cds-maker-sdk.provenance.json'), 'utf8'), 'rebuilt\n');
  publishOut(built, path.join(root, 'new'), refs);
  assert.equal(fs.readFileSync(path.join(root, 'new', 'core.cjs'), 'utf8'), 'core\n');
  assert.equal(committed(), 'committed\n');
});

// The guard's real reference folders: the plugin's vendor folder, the evals tree's code table folder and the PCF copies.
test('the --out guard names the three folders that hold committed SDK artifacts', () => {
  const { REFERENCE_DIRS } = require('../../../../../plugins/model-apps/scripts/_vendor-build/out-folder.js');
  const plugins = path.join(REPO_ROOT, 'plugins');
  const expected = [
    path.join(plugins, 'model-apps', 'scripts', 'vendor'),
    path.dirname(require('../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js').CODES_TABLE),
    path.join(plugins, 'pcf', 'scripts', 'vendor'),
  ].map((d) => fs.realpathSync(d));
  assert.deepEqual(REFERENCE_DIRS.map((d) => fs.realpathSync(d)).sort(), expected.sort());
});

test('sdk-codes --check refuses a table or catalog path outside the checkout before taking anything out of git', () => {
  const { root, first } = monorepo();
  for (const [flag, value] of [['--table', '../outside.ts'], ['--catalog', 'packages/../../outside'], ['--table', path.join(path.dirname(root), 'x.ts')]]) {
    const args = { '--table': 'packages/cds-maker-sdk/src/errors/table.ts', '--catalog': 'packages/cds-maker-sdk/src/catalog', [flag]: value };
    const r = node([path.join(BUILD_DIR, 'sdk-codes.js'), '--check', '--sdk', root, '--commit', first, ...Object.entries(args).flat()]);
    assert.equal(r.status, 2, `${flag} ${value}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(`${value} must be a path in the checkout`), r.stderr);
  }
});

test('a tsconfig extends chain that would write or read outside the materialised commit is refused, and nothing is written outside', () => {
  const { root } = monorepo();
  write(root, 'tools/escaped.json', '{}');
  // [extends, the build-config project's folder, the check that refuses it]. The mirror of a node_modules link sits deeper than the
  // project it links to, so only a project folder deeper than the mirror reads inside the repository while writing outside dest.
  for (const [ext, folder, refusal] of [
    ['../../../escaped.json', 'tools/build-config', /outside the repository/],
    ['./node_modules/@contoso/build-config/../../../escaped.json', 'tools/build-config', /outside the repository/],
    ['./node_modules/@contoso/build-config/../../../../../../escaped.json', 'tools/a/b/c/d/e/build-config', /outside the materialised commit/],
  ]) {
    write(root, 'packages/cds-maker-sdk/tsconfig.json', JSON.stringify({ extends: ext }));
    const rush = fs.readFileSync(path.join(root, 'rush.json'), 'utf8').replace(/"tools\/[^"]*build-config"/, JSON.stringify(folder));
    write(root, 'rush.json', rush);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', `extends ${ext}`);
    const parent = makeTempDir('vendor-check-escape-');
    const dest = path.join(parent, 'a', 'b', 'c');
    assert.throws(() => materialiseSdk({ root, rev: 'HEAD', dest }), refusal, ext);
    assert.deepEqual(fs.readdirSync(parent, { recursive: true }).filter((name) => String(name).endsWith('escaped.json')), [], ext);
  }
});

// The declaration build reads the SDK's own tsconfig. One whose `extends` cannot be resolved (a checkout without its packages
// installed) parses with a TS5083 error and every inherited option missing — strictNullChecks silently off, which changes the
// emitted types. That is refused, by name, instead of building other types.
test('the declaration build refuses a tsconfig it cannot read whole, and reads one that resolves', () => {
  const ts = require('../../../../../plugins/model-apps/scripts/host/typescript-compiler.js').loadVendoredTypeScript();
  // The vendored compiler has no ts.sys: a host reading the real files, listing no folder (the build names its own entries).
  const host = {
    useCaseSensitiveFileNames: process.platform !== 'win32', getCurrentDirectory: () => process.cwd(), readDirectory: () => [],
    fileExists: (f) => fs.existsSync(f), readFile: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined),
  };
  const dir = makeTempDir('vendor-check-tsconfig-');
  write(dir, 'pkg/tsconfig.json', JSON.stringify({ extends: './node_modules/@contoso/build-config/tsconfig.base.json', include: ['src'] }));
  assert.throws(() => readSdkTsconfig(ts, path.join(dir, 'pkg', 'tsconfig.json'), host), (error) => {
    assert.match(error.message, /REFUSING the SDK's tsconfig .*tsconfig\.json/);
    assert.match(error.message, /TS5083/);
    assert.match(error.message, /install the checkout's packages, or build with --commit/);
    return true;
  });
  write(dir, 'pkg/node_modules/@contoso/build-config/tsconfig.base.json', JSON.stringify({ compilerOptions: { strict: true } }));
  // No source files is not an error of the tsconfig: the build names its own entries.
  assert.equal(readSdkTsconfig(ts, path.join(dir, 'pkg', 'tsconfig.json'), host).options.strict, true);
});
